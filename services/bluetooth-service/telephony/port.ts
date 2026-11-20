import type { EventPort } from "../ports.js";

export type TelephonyCallState = "incoming" | "waiting" | "dialing" | "alerting" | "active" | "held";

export interface TelephonyCall {
  id: string;
  number: string | null;
  name: string | null;
  state: TelephonyCallState;
  multiparty: boolean;
}

export type TelephonyCodec = "cvsd" | "msbc" | "lc3-swb";

export interface TelephonyCapabilities {
  dtmf: boolean;
  multiparty: boolean;
  voiceRecognition: boolean;
  speakerVolume: boolean;
  codec: TelephonyCodec | null;
}

/** Thrown by a port when the phone or backend cannot perform an operation. */
export class UnsupportedError extends Error {}

/** Hands-free telephony hardware surface. Emits "changed" on any change. */
export interface TelephonyPort extends EventPort {
  readonly name: string;
  start(): Promise<void>;
  stop(): Promise<void>;
  /** An audio gateway (phone) is present. */
  isAvailable(): boolean;
  capabilities(): TelephonyCapabilities;
  calls(): TelephonyCall[];
  /** SCO audio flowing. */
  transportActive(): boolean;
  voiceRecognitionActive(): boolean;
  dial(number: string): Promise<void>;
  answer(callId: string): Promise<void>;
  hangup(callId: string): Promise<void>;
  hangupAll(): Promise<void>;
  holdAndAnswer(): Promise<void>;
  releaseAndAnswer(): Promise<void>;
  swap(): Promise<void>;
  merge(): Promise<void>;
  sendTones(digits: string): Promise<void>;
  /** 0..15 */
  setSpeakerVolume(level: number): Promise<void>;
  setVoiceRecognition(on: boolean): Promise<void>;
}

export interface CallAudioPort {
  setMicrophoneMuted(muted: boolean): Promise<void>;
}
