import { EventEmitter } from "node:events";
import {
  type TelephonyCall,
  type TelephonyCapabilities,
  type TelephonyPort,
} from "./port.js";

/**
 * In-memory hands-free phone. Used by the test suite and by the dev mode
 * (`BLUETOOTH_DEV_TELEPHONY=1`), so it must stay free of test-only imports.
 */
export class FakeTelephony extends EventEmitter implements TelephonyPort {
  readonly name = "fake";
  caps: TelephonyCapabilities = {
    dtmf: true,
    multiparty: true,
    voiceRecognition: true,
    speakerVolume: true,
    codec: "msbc",
  };
  available = true;
  invocations: { verb: string; args: unknown[] }[] = [];

  private list: TelephonyCall[] = [];
  private transport = false;
  private voice = false;
  private nextId = 1;

  async start(): Promise<void> {}
  async stop(): Promise<void> {}
  isAvailable(): boolean {
    return this.available;
  }
  capabilities(): TelephonyCapabilities {
    return { ...this.caps };
  }
  calls(): TelephonyCall[] {
    return this.list.map((call) => ({ ...call }));
  }
  transportActive(): boolean {
    return this.transport;
  }
  voiceRecognitionActive(): boolean {
    return this.voice;
  }

  /* ------------------------------ phone-side ------------------------------ */

  simulateIncoming(number: string, name?: string): string {
    const id = this.newId();
    const state = this.list.length > 0 ? "waiting" : "incoming";
    this.list.push({ id, number, name: name ?? null, state, multiparty: false });
    this.emit("changed");
    return id;
  }

  remoteAnswer(callId: string): void {
    const call = this.find(callId);
    if (call) call.state = "active";
    this.emit("changed");
  }

  remoteHangup(callId: string): void {
    this.list = this.list.filter((call) => call.id !== callId);
    this.emit("changed");
  }

  setTransportActive(on: boolean): void {
    this.transport = on;
    this.emit("changed");
  }

  setAvailable(on: boolean): void {
    this.available = on;
    if (!on) {
      this.list = [];
      this.transport = false;
      this.voice = false;
    }
    this.emit("changed");
  }

  /* ------------------------------- the verbs ------------------------------ */

  async dial(number: string): Promise<void> {
    this.record("dial", number);
    for (const call of this.list) if (call.state === "active") call.state = "held";
    this.list.push({ id: this.newId(), number, name: null, state: "dialing", multiparty: false });
    this.emit("changed");
  }

  async answer(callId: string): Promise<void> {
    this.record("answer", callId);
    const call = this.find(callId);
    if (call) call.state = "active";
    this.emit("changed");
  }

  async hangup(callId: string): Promise<void> {
    this.record("hangup", callId);
    this.list = this.list.filter((call) => call.id !== callId);
    this.emit("changed");
  }

  async hangupAll(): Promise<void> {
    this.record("hangupAll");
    this.list = [];
    this.emit("changed");
  }

  async holdAndAnswer(): Promise<void> {
    this.record("holdAndAnswer");
    for (const call of this.list) if (call.state === "active") call.state = "held";
    this.answerWaiting();
    this.emit("changed");
  }

  async releaseAndAnswer(): Promise<void> {
    this.record("releaseAndAnswer");
    this.list = this.list.filter((call) => call.state !== "active");
    this.answerWaiting();
    this.emit("changed");
  }

  async swap(): Promise<void> {
    this.record("swap");
    for (const call of this.list) {
      if (call.state === "active") call.state = "held";
      else if (call.state === "held") call.state = "active";
    }
    this.emit("changed");
  }

  async merge(): Promise<void> {
    this.record("merge");
    for (const call of this.list) {
      if (call.state === "active" || call.state === "held") {
        call.state = "active";
        call.multiparty = true;
      }
    }
    this.emit("changed");
  }

  async sendTones(digits: string): Promise<void> {
    this.record("sendTones", digits);
    this.emit("changed");
  }

  async setSpeakerVolume(level: number): Promise<void> {
    this.record("setSpeakerVolume", level);
    this.emit("changed");
  }

  async setVoiceRecognition(on: boolean): Promise<void> {
    this.record("setVoiceRecognition", on);
    this.voice = on;
    this.emit("changed");
  }

  /* ------------------------------- internals ------------------------------ */

  private answerWaiting(): void {
    const waiting = this.list.find((call) => call.state === "waiting" || call.state === "incoming");
    if (waiting) waiting.state = "active";
  }

  private find(callId: string): TelephonyCall | undefined {
    return this.list.find((call) => call.id === callId);
  }

  private newId(): string {
    return `call-${this.nextId++}`;
  }

  private record(verb: string, ...args: unknown[]): void {
    this.invocations.push({ verb, args });
  }
}
