import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import type { Logger } from "../shared/logger.js";
import { HttpError } from "../shared/service-http.js";
import { logger as defaultLogger } from "./logger.js";
import { UnsupportedError, type CallAudioPort, type TelephonyPort } from "./telephony/port.js";
import { allowedActions, canDial, pickActiveCallId } from "./telephony/model.js";
import type { BluetoothCall, BluetoothCalls, CallAction, CallActionRequest } from "./types.js";

export interface CallManagerOptions {
  telephony: TelephonyPort | null;
  audio: CallAudioPort;
  settingsPath: string;
  clock?: () => number;
  resolveName?: (number: string) => string | null;
  logger?: Logger;
}

/** Used when no real microphone path exists. */
export const NOOP_CALL_AUDIO: CallAudioPort = {
  async setMicrophoneMuted() {},
};

const DEFAULT_VOLUME = 20;
const MAX_VOLUME = 30;
const NUMBER_PATTERN = /^[0-9+*#]+$/;
const DIGITS_PATTERN = /^[0-9*#]+$/;

const clampVolume = (value: number): number => Math.max(0, Math.min(MAX_VOLUME, Math.round(value)));

/**
 * Call state over a {@link TelephonyPort}: publishes calls with the actions the
 * UI may offer, owns the call volume (persisted) and the local microphone mute.
 * Emits `"state"` on any change and `"call-ended"` when the call list empties.
 */
export class CallManager extends EventEmitter {
  private readonly telephony: TelephonyPort | null;
  private readonly audio: CallAudioPort;
  private readonly settingsPath: string;
  private readonly clock: () => number;
  private resolveName: (number: string) => string | null;
  private readonly log: Logger;

  private volume = DEFAULT_VOLUME;
  private muted = false;
  private hadCalls = false;
  /** SCO transport state seen by the last refresh: its rising edge re-applies the mute. */
  private transportWasActive = false;
  /** Availability seen by the last refresh: a phone that (re)appears gets the call volume. */
  private supported = false;
  private readonly startedAt = new Map<string, number>();
  private started = false;
  private readonly onChanged = () => void this.refresh();

  constructor(options: CallManagerOptions) {
    super();
    this.telephony = options.telephony;
    this.audio = options.audio;
    this.settingsPath = options.settingsPath;
    this.clock = options.clock ?? Date.now;
    this.resolveName = options.resolveName ?? (() => null);
    this.log = options.logger ?? defaultLogger;
    this.volume = this.loadVolume();
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    const telephony = this.telephony;
    if (!telephony) return;
    telephony.on("changed", this.onChanged);
    await telephony.start();
    // Applies the persisted volume if a phone is already there (see refresh()).
    this.refresh();
  }

  async stop(): Promise<void> {
    if (!this.started) return;
    this.started = false;
    const telephony = this.telephony;
    if (!telephony) return;
    (telephony as Partial<NodeJS.EventEmitter>).off?.("changed", this.onChanged);
    this.supported = false;
    this.transportWasActive = false;
    await telephony.stop();
  }

  setNameResolver(fn: (number: string) => string | null): void {
    this.resolveName = fn;
    this.emit("state");
  }

  isBusy(): boolean {
    if (!this.isSupported()) return false;
    const telephony = this.telephony as TelephonyPort;
    return telephony.calls().length > 0 || telephony.voiceRecognitionActive();
  }

  getState(): BluetoothCalls {
    const telephony = this.telephony;
    if (!telephony || !telephony.isAvailable()) {
      return {
        supported: false,
        capabilities: { dtmf: false, multiparty: false, voiceAssistant: false, hd: false },
        muted: false,
        inBandRing: false,
        volume: this.volume,
        activeCallId: null,
        canDial: false,
        calls: [],
        voiceAssistant: { active: false },
      };
    }
    const caps = telephony.capabilities();
    const raw = telephony.calls();
    const calls: BluetoothCall[] = raw.map((call) => ({
      id: call.id,
      number: call.number,
      contactName: call.name ?? (call.number ? this.resolveName(call.number) : null),
      state: call.state,
      multiparty: call.multiparty,
      startedAt: this.startedAt.get(call.id) ?? null,
      actions: allowedActions(call, raw, caps),
    }));
    return {
      supported: true,
      capabilities: {
        dtmf: caps.dtmf,
        multiparty: caps.multiparty,
        voiceAssistant: caps.voiceRecognition,
        hd: caps.codec === "msbc" || caps.codec === "lc3-swb",
      },
      muted: this.muted,
      inBandRing: raw.some((call) => call.state === "incoming") && telephony.transportActive(),
      volume: this.volume,
      activeCallId: pickActiveCallId(raw),
      canDial: canDial(raw, caps),
      calls,
      voiceAssistant: { active: telephony.voiceRecognitionActive() },
    };
  }

  async run(request: CallActionRequest): Promise<void> {
    if (!this.isSupported()) {
      this.log.warn(`call action "${request.action}" ignored: no hands-free phone`);
      throw new HttpError(501, "Phone calling is not available on this system yet");
    }
    try {
      await this.dispatch(request);
    } catch (error) {
      if (error instanceof UnsupportedError) throw new HttpError(501, error.message || "Not supported by the phone");
      throw error;
    }
  }

  async setVoiceAssistant(on: boolean): Promise<void> {
    if (!this.isSupported()) throw new HttpError(501, "Phone calling is not available on this system yet");
    const telephony = this.telephony as TelephonyPort;
    if (!telephony.capabilities().voiceRecognition) {
      throw new HttpError(501, "The phone has no voice assistant");
    }
    try {
      await telephony.setVoiceRecognition(on);
    } catch (error) {
      if (error instanceof UnsupportedError) throw new HttpError(501, error.message || "Not supported by the phone");
      throw error;
    }
  }

  /* ------------------------------- internals ------------------------------ */

  private isSupported(): boolean {
    return this.telephony?.isAvailable() ?? false;
  }

  private async dispatch(request: CallActionRequest): Promise<void> {
    const telephony = this.telephony as TelephonyPort;
    const raw = telephony.calls();
    const caps = telephony.capabilities();

    switch (request.action) {
      case "dial": {
        const number = (request.number ?? "").replace(/\s+/g, "");
        if (!number || !NUMBER_PATTERN.test(number)) throw new HttpError(400, "Invalid phone number");
        if (!canDial(raw, caps)) throw new HttpError(409, "Cannot dial during the current call state");
        await telephony.dial(number);
        return;
      }
      case "mute":
      case "unmute": {
        if (raw.length === 0) throw new HttpError(409, "No call to mute");
        await this.setMuted(request.action === "mute");
        return;
      }
      case "volume": {
        let next: number;
        if (typeof request.volume === "number" && Number.isFinite(request.volume)) next = request.volume;
        else if (typeof request.delta === "number" && Number.isFinite(request.delta)) {
          next = this.volume + request.delta;
        } else throw new HttpError(400, "volume or delta is required");
        this.volume = clampVolume(next);
        this.saveVolume();
        await this.applyVolume();
        this.emit("state");
        return;
      }
      default:
        break;
    }

    const action: CallAction =
      request.action === "hold" || request.action === "resume" ? "swap" : (request.action as CallAction);
    const call = this.resolveTarget(action, request.callId, raw);
    if (!call) {
      if (request.callId) throw new HttpError(404, `Unknown call ${request.callId}`);
      throw new HttpError(409, `No call to ${request.action}`);
    }
    const allowed = allowedActions(call, raw, caps);
    if (!allowed.includes(action)) {
      throw new HttpError(409, `Action "${request.action}" is not available for this call`);
    }

    switch (action) {
      case "answer":
        await telephony.answer(call.id);
        return;
      case "reject":
      case "hangup":
        await telephony.hangup(call.id);
        return;
      case "hold-and-answer":
        await telephony.holdAndAnswer();
        return;
      case "release-and-answer":
        await telephony.releaseAndAnswer();
        return;
      case "swap":
        await telephony.swap();
        return;
      case "merge":
        await telephony.merge();
        return;
      case "dtmf": {
        const digits = request.digits ?? "";
        if (!digits || !DIGITS_PATTERN.test(digits)) throw new HttpError(400, "Invalid DTMF digits");
        await telephony.sendTones(digits);
        return;
      }
    }
  }

  private resolveTarget(action: CallAction, callId: string | undefined, raw: ReturnType<TelephonyPort["calls"]>) {
    if (callId) return raw.find((call) => call.id === callId);
    const ringing = () => raw.find((call) => call.state === "incoming" || call.state === "waiting");
    switch (action) {
      case "answer":
      case "reject":
      case "hold-and-answer":
      case "release-and-answer":
        return ringing();
      case "swap":
        return raw.find((call) => call.state === "active") ?? raw.find((call) => call.state === "held");
      default: {
        const id = pickActiveCallId(raw);
        return raw.find((call) => call.id === id);
      }
    }
  }

  private refresh(): void {
    const telephony = this.telephony;
    if (!telephony) return;
    const available = telephony.isAvailable();
    // The speaker gain lives on the phone, so a phone that appears after start
    // (the normal case: it connects later) must be told the persisted volume.
    const appeared = available && !this.supported;
    // Set before sending: a port may emit "changed" synchronously from the call.
    this.supported = available;
    if (appeared) {
      void this.applyVolume().catch((error) => this.log.warn(`could not apply the call volume: ${String(error)}`));
    }
    const raw = available ? telephony.calls() : [];
    const ids = new Set(raw.map((call) => call.id));
    for (const call of raw) {
      if (call.state === "active" && !this.startedAt.has(call.id)) this.startedAt.set(call.id, this.clock());
    }
    for (const id of [...this.startedAt.keys()]) if (!ids.has(id)) this.startedAt.delete(id);

    const ended = this.hadCalls && raw.length === 0;
    const callStarted = !this.hadCalls && raw.length > 0;
    this.hadCalls = raw.length > 0;
    const transport = available && telephony.transportActive();
    const transportUp = transport && !this.transportWasActive;
    this.transportWasActive = transport;
    if (ended || (raw.length === 0 && this.muted)) {
      if (this.muted) {
        this.muted = false;
        void this.audio.setMicrophoneMuted(false).catch((error) => this.log.warn(`unmute failed: ${String(error)}`));
      }
    } else if (raw.length > 0 && (callStarted || transportUp)) {
      // The uplink node only exists while SCO is up, and the mute port no-ops
      // without it: a mute pressed while dialing, or an unmute at the end of the
      // last call (node already torn down, WirePlumber may restore the route
      // mute), would otherwise never reach the microphone. Re-assert the
      // published state when a call starts and whenever the node (re)appears.
      const muted = this.muted;
      void this.audio
        .setMicrophoneMuted(muted)
        .catch((error) => this.log.warn(`re-applying the microphone ${muted ? "mute" : "unmute"} failed: ${String(error)}`));
    }
    this.emit("state");
    if (ended) this.emit("call-ended");
  }

  private async setMuted(muted: boolean): Promise<void> {
    await this.audio.setMicrophoneMuted(muted);
    this.muted = muted;
    this.emit("state");
  }

  private async applyVolume(): Promise<void> {
    const telephony = this.telephony;
    if (!telephony || !telephony.isAvailable() || !telephony.capabilities().speakerVolume) return;
    await telephony.setSpeakerVolume(Math.round((this.volume / MAX_VOLUME) * 15));
  }

  private loadVolume(): number {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.settingsPath, "utf8")) as { volume?: unknown };
      if (typeof parsed.volume === "number" && Number.isFinite(parsed.volume)) return clampVolume(parsed.volume);
    } catch {
      // missing or corrupt: fall through to the default
    }
    return DEFAULT_VOLUME;
  }

  private saveVolume(): void {
    try {
      fs.mkdirSync(path.dirname(this.settingsPath), { recursive: true });
      const tmp = `${this.settingsPath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ volume: this.volume }));
      fs.renameSync(tmp, this.settingsPath);
    } catch (error) {
      this.log.warn(`could not persist call volume: ${String(error)}`);
    }
  }
}
