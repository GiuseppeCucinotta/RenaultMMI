import { EventEmitter } from "node:events";
import * as dbus from "dbus-next";
import type { MessageBus } from "dbus-next";
import type { Logger } from "../../shared/logger.js";
import { logger as defaultLogger } from "../logger.js";
import {
  UnsupportedError,
  type TelephonyCall,
  type TelephonyCallState,
  type TelephonyCapabilities,
  type TelephonyCodec,
  type TelephonyPort,
} from "./port.js";

/* Verified on PipeWire 1.6.9 (design §6.2). */
const SERVICE = "org.pipewire.Telephony";
const ROOT = "/org/pipewire/Telephony";
const AG_IFACE = "org.pipewire.Telephony.AudioGateway1";
const TRANSPORT_IFACE = "org.pipewire.Telephony.AudioGatewayTransport1";
const CALL_IFACE = "org.pipewire.Telephony.Call1";
const OBJECT_MANAGER_IFACE = "org.freedesktop.DBus.ObjectManager";
const PROPERTIES_IFACE = "org.freedesktop.DBus.Properties";
const DBUS_NAME = "org.freedesktop.DBus";

/** A dead session-bus socket never answers; nothing may wait on it forever. */
const CALL_TIMEOUT_MS = 5000;

const CODECS: Record<number, TelephonyCodec> = { 1: "cvsd", 2: "msbc", 3: "lc3-swb" };
const CALL_STATES = new Set<TelephonyCallState>(["incoming", "waiting", "dialing", "alerting", "active", "held"]);

type Props = Record<string, unknown>;
type Ifaces = Record<string, Props>;

/** The slice of the session bus the adapter needs; dbus-next implements it in one small class here. */
export interface TelephonyBus {
  getManagedObjects(): Promise<Record<string, Record<string, Record<string, unknown>>>>; // plain values, variants unwrapped
  onInterfacesAdded(fn: (path: string, ifaces: Record<string, Record<string, unknown>>) => void): void;
  onInterfacesRemoved(fn: (path: string, ifaces: string[]) => void): void;
  onPropertiesChanged(fn: (path: string, iface: string, changed: Record<string, unknown>) => void): void;
  /**
   * `NameOwnerChanged` for `org.pipewire.Telephony`: the new unique owner, or
   * `null` when the name lost its owner (PipeWire exited or crashed).
   */
  onServiceOwnerChanged(fn: (owner: string | null) => void): void;
  call(path: string, iface: string, method: string, ...args: unknown[]): Promise<void>;
  setByte(path: string, iface: string, prop: string, value: number): Promise<void>;
  close(): void;
}

export interface PipewireTelephonyOptions {
  /** Opens the session bus; `null` (or a throw) means "no telephony on this system". */
  busFactory: () => TelephonyBus | null;
  /** Bluetooth address of the primary phone; only its gateway is tracked. */
  address: () => string | null;
  logger?: Logger;
}

const NO_CAPABILITIES: TelephonyCapabilities = {
  dtmf: false,
  multiparty: false,
  voiceRecognition: false,
  speakerVolume: false,
  codec: null,
};

/**
 * Hands-free telephony through PipeWire's `org.pipewire.Telephony` (the
 * bluez5 HFP plugin, oFono-shaped). It mirrors the object tree and exposes the
 * audio gateway of the primary phone only; gateways of other phones are kept
 * in the mirror but never surface. Emits `"changed"` whenever the tracked
 * gateway, its transport or its calls change.
 *
 * The plugin has no voice recognition (`BVRA`) and no HFP mute, so
 * `voiceRecognition` is always false and mute lives in {@link CallAudioPort}.
 */
export class PipewireTelephony extends EventEmitter implements TelephonyPort {
  readonly name = "pipewire";
  private readonly busFactory: () => TelephonyBus | null;
  private readonly address: () => string | null;
  private readonly log: Logger;

  private bus: TelephonyBus | null = null;
  private objects = new Map<string, Ifaces>();
  private gatewayPath: string | null = null;
  /** Last HFP speaker level requested, re-sent when the tracked gateway switches phones. */
  private speakerLevel: number | null = null;
  private started = false;
  /** Bumped on every (re)load, so a stale GetManagedObjects reply is dropped. */
  private loadGeneration = 0;
  private warnedNoBus = false;
  private warnedNoService = false;

  constructor(options: PipewireTelephonyOptions) {
    super();
    this.busFactory = options.busFactory;
    this.address = options.address;
    this.log = options.logger ?? defaultLogger;
  }

  /* ------------------------------- lifecycle ------------------------------ */

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;

    let bus: TelephonyBus | null = null;
    try {
      bus = this.busFactory();
    } catch (error) {
      bus = null;
      if (!this.warnedNoBus) this.log.warn(`telephony: session bus unavailable: ${errorMessage(error)}`);
      this.warnedNoBus = true;
    }
    if (!bus) {
      if (!this.warnedNoBus) this.log.warn("telephony: no session bus, phone calls disabled");
      this.warnedNoBus = true;
      return;
    }
    this.bus = bus;

    // Subscribe before the first read so nothing that happens in between is lost.
    bus.onInterfacesAdded((path, ifaces) => {
      if (this.bus !== bus) return;
      this.objects.set(path, { ...(this.objects.get(path) ?? {}), ...ifaces });
      this.update(path);
    });
    bus.onInterfacesRemoved((path, ifaces) => {
      if (this.bus !== bus) return;
      const object = this.objects.get(path);
      if (!object) return;
      for (const iface of ifaces) delete object[iface];
      if (Object.keys(object).length === 0) {
        this.objects.delete(path);
        // A path that goes away takes its subtree with it: a gateway's calls
        // must never outlive it (and resurface when the path is reused).
        for (const child of [...this.objects.keys()]) {
          if (isChildOf(child, path)) this.objects.delete(child);
        }
      }
      this.update(path);
    });
    bus.onPropertiesChanged((path, iface, changed) => {
      if (this.bus !== bus) return;
      const object = this.objects.get(path) ?? {};
      object[iface] = { ...(object[iface] ?? {}), ...changed };
      this.objects.set(path, object);
      this.update(path);
    });
    // PipeWire restarting (or crashing) never sends InterfacesRemoved: the
    // name owner changing is the only signal. Whatever the old instance
    // exported is gone, so the mirror is dropped and, when a new owner is
    // there, read back from scratch.
    bus.onServiceOwnerChanged((owner) => {
      if (this.bus !== bus) return;
      this.loadGeneration += 1;
      this.objects.clear();
      this.update(null);
      if (owner) {
        this.log.log(`telephony: ${SERVICE} owner changed to ${owner}, re-reading the object tree`);
        void this.load(bus);
      } else {
        this.log.warn(`telephony: ${SERVICE} went away, all calls dropped`);
      }
    });

    await this.load(bus);
  }

  /** Merges `GetManagedObjects` into the mirror; a failure leaves the signals listening. */
  private async load(bus: TelephonyBus): Promise<void> {
    const generation = ++this.loadGeneration;
    try {
      const managed = await bus.getManagedObjects();
      if (this.bus !== bus || generation !== this.loadGeneration) return;
      for (const [path, ifaces] of Object.entries(managed)) {
        this.objects.set(path, { ...(this.objects.get(path) ?? {}), ...ifaces });
      }
      this.log.log(`telephony: PipeWire exposes ${this.objects.size} object(s)`);
    } catch (error) {
      if (this.bus !== bus || generation !== this.loadGeneration) return;
      // PipeWire not (yet) running: the signals still arrive once it is.
      if (!this.warnedNoService) this.log.warn(`telephony: ${SERVICE} unavailable: ${errorMessage(error)}`);
      this.warnedNoService = true;
    }
    this.update(null);
  }

  async stop(): Promise<void> {
    if (!this.started) return;
    this.started = false;
    const bus = this.bus;
    this.bus = null;
    this.objects.clear();
    if (bus) {
      try {
        bus.close();
      } catch (error) {
        this.log.warn(`telephony: closing the session bus failed: ${errorMessage(error)}`);
      }
    }
    this.update(null);
  }

  /** Re-evaluates which gateway is tracked; PhoneManager calls it when the primary phone changes. */
  refresh(): void {
    this.update(null);
  }

  /* --------------------------------- reads -------------------------------- */

  isAvailable(): boolean {
    return this.gatewayPath !== null;
  }

  capabilities(): TelephonyCapabilities {
    if (!this.gatewayPath) return { ...NO_CAPABILITIES };
    const codec = this.transport()?.Codec;
    return {
      dtmf: true,
      multiparty: true,
      voiceRecognition: false,
      speakerVolume: true,
      codec: typeof codec === "number" ? (CODECS[codec] ?? null) : null,
    };
  }

  calls(): TelephonyCall[] {
    const gateway = this.gatewayPath;
    if (!gateway) return [];
    const out: TelephonyCall[] = [];
    for (const [path, ifaces] of this.objects) {
      const props = ifaces[CALL_IFACE];
      if (!props || !isChildOf(path, gateway)) continue;
      const state = props.State;
      // `disconnected` (and anything unknown) is a call that is going away.
      if (typeof state !== "string" || !CALL_STATES.has(state as TelephonyCallState)) continue;
      out.push({
        id: path,
        number: nonEmpty(props.LineIdentification),
        name: nonEmpty(props.Name),
        state: state as TelephonyCallState,
        multiparty: props.Multiparty === true,
      });
    }
    return out.sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
  }

  transportActive(): boolean {
    return this.transport()?.State === "active";
  }

  voiceRecognitionActive(): boolean {
    return false;
  }

  /* --------------------------------- verbs -------------------------------- */

  dial(number: string): Promise<void> {
    return this.gatewayCall("Dial", number);
  }

  answer(callId: string): Promise<void> {
    return this.callCall(callId, "Answer");
  }

  hangup(callId: string): Promise<void> {
    return this.callCall(callId, "Hangup");
  }

  hangupAll(): Promise<void> {
    return this.gatewayCall("HangupAll");
  }

  holdAndAnswer(): Promise<void> {
    return this.gatewayCall("HoldAndAnswer");
  }

  releaseAndAnswer(): Promise<void> {
    return this.gatewayCall("ReleaseAndAnswer");
  }

  swap(): Promise<void> {
    return this.gatewayCall("SwapCalls");
  }

  merge(): Promise<void> {
    return this.gatewayCall("CreateMultiparty");
  }

  sendTones(digits: string): Promise<void> {
    return this.gatewayCall("SendTones", digits);
  }

  async setSpeakerVolume(level: number): Promise<void> {
    const { bus, gateway } = this.requireGateway();
    const value = Math.max(0, Math.min(15, Math.round(level)));
    this.speakerLevel = value;
    await bus.setByte(gateway, AG_IFACE, "SpeakerVolume", value);
  }

  async setVoiceRecognition(_on: boolean): Promise<void> {
    throw new UnsupportedError("Voice recognition is not supported by the PipeWire telephony backend");
  }

  /* ------------------------------- internals ------------------------------ */

  private requireGateway(): { bus: TelephonyBus; gateway: string } {
    const bus = this.bus;
    const gateway = this.gatewayPath;
    if (!bus || !gateway) throw new Error("No hands-free phone is connected");
    return { bus, gateway };
  }

  private async gatewayCall(method: string, ...args: unknown[]): Promise<void> {
    const { bus, gateway } = this.requireGateway();
    await bus.call(gateway, AG_IFACE, method, ...args);
  }

  private async callCall(callId: string, method: string): Promise<void> {
    const { bus, gateway } = this.requireGateway();
    if (!isChildOf(callId, gateway) || !this.objects.get(callId)?.[CALL_IFACE]) {
      throw new Error(`Unknown call ${callId}`);
    }
    await bus.call(callId, CALL_IFACE, method);
  }

  /** The transport sits on the gateway object; a child object is accepted too. */
  private transport(): Props | null {
    const gateway = this.gatewayPath;
    if (!gateway) return null;
    const own = this.objects.get(gateway)?.[TRANSPORT_IFACE];
    if (own) return own;
    for (const [path, ifaces] of this.objects) {
      if (ifaces[TRANSPORT_IFACE] && isChildOf(path, gateway)) return ifaces[TRANSPORT_IFACE];
    }
    return null;
  }

  private findGateway(): string | null {
    const address = this.address()?.toUpperCase();
    if (!address) return null;
    for (const [path, ifaces] of this.objects) {
      const props = ifaces[AG_IFACE];
      if (typeof props?.Address === "string" && props.Address.toUpperCase() === address) return path;
    }
    return null;
  }

  /**
   * Re-resolves the tracked gateway and emits `"changed"` when it moved or when
   * `touched` (an object that just changed) belongs to it.
   */
  private update(touched: string | null): void {
    const previous = this.gatewayPath;
    const next = this.findGateway();
    this.gatewayPath = next;
    if (previous !== next) {
      this.log.log(next ? `telephony: tracking audio gateway ${next}` : "telephony: no audio gateway for the phone");
      // A direct switch keeps isAvailable() true, so CallManager sees no new
      // phone; the new gateway inherits the gain here. (null → gateway is
      // CallManager's job: it applies the persisted volume on that edge.)
      if (previous && next && this.speakerLevel != null && this.bus) {
        const level = this.speakerLevel;
        void this.bus
          .setByte(next, AG_IFACE, "SpeakerVolume", level)
          .catch((error) => this.log.warn(`telephony: could not set the speaker volume: ${errorMessage(error)}`));
      }
      this.emit("changed");
      return;
    }
    if (next && touched && (touched === next || isChildOf(touched, next))) this.emit("changed");
  }
}

/* ---------------------------- the dbus-next bus ---------------------------- */

function unwrap(value: unknown): unknown {
  if (value instanceof dbus.Variant) return unwrap(value.value);
  if (Array.isArray(value)) return value.map((item) => unwrap(item));
  if (value !== null && typeof value === "object" && !Buffer.isBuffer(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) out[key] = unwrap(item);
    return out;
  }
  return value;
}

function signatureOf(value: unknown): string {
  if (typeof value === "string") return "s";
  if (typeof value === "boolean") return "b";
  throw new TypeError(`unsupported D-Bus argument ${typeof value}`);
}

/**
 * {@link TelephonyBus} over a dbus-next connection. Signals are taken from the
 * raw message stream with bus-side match rules, so one subscription covers
 * every object under the root instead of one proxy per gateway and call.
 */
class DbusTelephonyBus implements TelephonyBus {
  private readonly bus: MessageBus;
  private added: ((path: string, ifaces: Ifaces) => void)[] = [];
  private removed: ((path: string, ifaces: string[]) => void)[] = [];
  private changed: ((path: string, iface: string, changed: Props) => void)[] = [];
  private owners: ((owner: string | null) => void)[] = [];
  private readonly ready: Promise<void>;

  constructor(bus: MessageBus, log: Logger) {
    this.bus = bus;
    bus.on("error", (error: unknown) => log.error(`telephony dbus error: ${errorMessage(error)}`));
    bus.on("message", (message: dbus.Message) => this.dispatch(message));
    this.ready = Promise.all([
      this.addMatch(`type='signal',sender='${SERVICE}',interface='${OBJECT_MANAGER_IFACE}',path='${ROOT}'`),
      this.addMatch(
        `type='signal',sender='${SERVICE}',interface='${PROPERTIES_IFACE}',member='PropertiesChanged',path_namespace='${ROOT}'`,
      ),
      this.addMatch(
        `type='signal',sender='${DBUS_NAME}',interface='${DBUS_NAME}',member='NameOwnerChanged',arg0='${SERVICE}'`,
      ),
    ]).then(() => undefined);
    // A failed AddMatch surfaces through getManagedObjects, never as an unhandled rejection.
    this.ready.catch(() => undefined);
  }

  async getManagedObjects(): Promise<Record<string, Ifaces>> {
    await this.ready;
    const reply = await this.send(
      new dbus.Message({ destination: SERVICE, path: ROOT, interface: OBJECT_MANAGER_IFACE, member: "GetManagedObjects" }),
    );
    return (unwrap(reply?.body[0] ?? {}) as Record<string, Ifaces>) ?? {};
  }

  onInterfacesAdded(fn: (path: string, ifaces: Ifaces) => void): void {
    this.added.push(fn);
  }

  onInterfacesRemoved(fn: (path: string, ifaces: string[]) => void): void {
    this.removed.push(fn);
  }

  onPropertiesChanged(fn: (path: string, iface: string, changed: Props) => void): void {
    this.changed.push(fn);
  }

  onServiceOwnerChanged(fn: (owner: string | null) => void): void {
    this.owners.push(fn);
  }

  async call(path: string, iface: string, method: string, ...args: unknown[]): Promise<void> {
    await this.send(
      new dbus.Message({
        destination: SERVICE,
        path,
        interface: iface,
        member: method,
        signature: args.map(signatureOf).join(""),
        body: args,
      }),
    );
  }

  async setByte(path: string, iface: string, prop: string, value: number): Promise<void> {
    await this.send(
      new dbus.Message({
        destination: SERVICE,
        path,
        interface: PROPERTIES_IFACE,
        member: "Set",
        signature: "ssv",
        body: [iface, prop, new dbus.Variant("y", value)],
      }),
    );
  }

  close(): void {
    this.bus.disconnect();
  }

  private send(message: dbus.Message): Promise<dbus.Message | null> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error(`${message.interface}.${message.member} timed out`)),
        CALL_TIMEOUT_MS,
      );
      // Deliberately not unref()ed: a dead socket leaves nothing else to keep
      // the loop alive, and the timer is cleared as soon as the call settles.
    });
    return Promise.race([this.bus.call(message), timeout]).finally(() => clearTimeout(timer));
  }

  private addMatch(rule: string): Promise<unknown> {
    return this.send(
      new dbus.Message({
        destination: DBUS_NAME,
        path: "/org/freedesktop/DBus",
        interface: DBUS_NAME,
        member: "AddMatch",
        signature: "s",
        body: [rule],
      }),
    );
  }

  private dispatch(message: dbus.Message): void {
    if (message.type !== dbus.MessageType.SIGNAL) return;
    if (message.interface === DBUS_NAME && message.member === "NameOwnerChanged") {
      const [name, , newOwner] = message.body as [string, string, string];
      if (name !== SERVICE) return;
      for (const fn of this.owners) fn(newOwner ? newOwner : null);
      return;
    }
    const path = message.path;
    if (!path || (path !== ROOT && !isChildOf(path, ROOT))) return;
    const body = message.body as unknown[];
    if (message.interface === OBJECT_MANAGER_IFACE && message.member === "InterfacesAdded") {
      const [objectPath, ifaces] = body as [string, unknown];
      const plain = unwrap(ifaces) as Ifaces;
      for (const fn of this.added) fn(objectPath, plain);
    } else if (message.interface === OBJECT_MANAGER_IFACE && message.member === "InterfacesRemoved") {
      const [objectPath, ifaces] = body as [string, string[]];
      for (const fn of this.removed) fn(objectPath, ifaces);
    } else if (message.interface === PROPERTIES_IFACE && message.member === "PropertiesChanged") {
      const [iface, changed] = body as [string, unknown];
      const plain = unwrap(changed) as Props;
      for (const fn of this.changed) fn(path, iface, plain);
    }
  }
}

/** The production bus: dbus-next on the session bus, or `null` when there is none. */
export function createSessionTelephonyBus(log: Logger = defaultLogger): TelephonyBus | null {
  try {
    return new DbusTelephonyBus(dbus.sessionBus(), log);
  } catch (error) {
    log.warn(`telephony: no session bus: ${errorMessage(error)}`);
    return null;
  }
}

/* --------------------------------- helpers -------------------------------- */

function isChildOf(path: string, parent: string): boolean {
  return path.startsWith(`${parent}/`);
}

function nonEmpty(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
