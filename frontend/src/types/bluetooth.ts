/**
 * Mirror of the bluetooth service state (`bluetooth-service/types.ts`).
 *
 * The state is device-centric: `devices` is the phone list and `media` always
 * belongs to the active phone, which is the one flagged `primary`.
 */

export type BluetoothStatus = "none" | "stopped" | "playing" | "paused";

export interface BluetoothAdapter {
  path: string | null;
  name: string | null;
  address: string | null;
  powered: boolean;
  discoverable: boolean;
  pairable: boolean;
  discovering: boolean;
}

export interface BluetoothCapabilities {
  audio: boolean;
  remoteControl: boolean;
  handsFree: boolean;
  battery: boolean;
}

export type BluetoothDeviceKind = "phone" | "audio" | "computer" | "other";

export interface BluetoothDevice {
  /** BlueZ object path; the id every API call uses. */
  id: string;
  address: string;
  name: string;
  kind: BluetoothDeviceKind;
  paired: boolean;
  connected: boolean;
  trusted: boolean;
  /** True for the phone backing `state.media`. */
  primary: boolean;
  rssi: number | null;
  batteryPercent: number | null;
  capabilities: BluetoothCapabilities;
}

export type BluetoothPairingMethod =
  | "just-works"
  | "passkey-display"
  | "passkey-entry"
  | "confirm";

export type BluetoothPairingStage = "idle" | "pairing" | "awaiting-confirmation" | "failed";

export type BluetoothPairingError =
  | "failed"
  | "rejected"
  | "timeout"
  | "unknown-device"
  | "unavailable";

export interface BluetoothPairing {
  stage: BluetoothPairingStage;
  deviceId: string | null;
  deviceName: string | null;
  method: BluetoothPairingMethod | null;
  /** Code to compare/type, when the method involves one. */
  passkey: string | null;
  error: BluetoothPairingError | null;
}

export interface BluetoothTrack {
  title: string | null;
  artist: string | null;
  album: string | null;
  durationMs: number | null;
  /** Relative URL of the cover art, resolved against the service base URL. */
  artworkUrl: string | null;
  artworkState: "none" | "loading" | "ready";
}

export interface BluetoothMedia {
  deviceId: string | null;
  status: BluetoothStatus;
  track: BluetoothTrack | null;
  positionMs: number;
  durationMs: number | null;
}

export type CallAction =
  | "answer"
  | "reject"
  | "hangup"
  | "hold-and-answer"
  | "release-and-answer"
  | "swap"
  | "merge"
  | "dtmf";

export type CallRequestAction = CallAction | "dial" | "mute" | "unmute" | "volume" | "hold" | "resume";

export type BluetoothCallState = "incoming" | "waiting" | "dialing" | "alerting" | "active" | "held";

export interface BluetoothCall {
  id: string;
  number: string | null;
  contactName: string | null;
  state: BluetoothCallState;
  multiparty: boolean;
  startedAt: number | null;
  actions: CallAction[];
}

/** Hands-free telephony; `supported` is false until an audio gateway is present. */
export interface BluetoothCalls {
  supported: boolean;
  capabilities: { dtmf: boolean; multiparty: boolean; voiceAssistant: boolean; hd: boolean };
  muted: boolean;
  inBandRing: boolean;
  volume: number;
  activeCallId: string | null;
  canDial: boolean;
  calls: BluetoothCall[];
  voiceAssistant: { active: boolean };
}

export interface CallActionRequest {
  action: CallRequestAction;
  callId?: string;
  number?: string;
  digits?: string;
  volume?: number;
  delta?: number;
}

/* Phonebook — mirrors services/bluetooth-service/phonebook/manager.ts. */

export interface Contact {
  key: string;
  name: string;
  initials: string;
  favorite: boolean;
  numbers: { number: string; label: "mobile" | "home" | "work" | "other" }[];
}

export interface CallRecord {
  direction: "in" | "out" | "missed";
  number: string;
  contactKey: string | null;
  name: string | null;
  at: number;
}

export interface PhonebookSummary {
  status: "idle" | "syncing" | "ready" | "error" | "unsupported";
  contacts: number;
  revision: number;
  error: string | null;
}

export interface BluetoothState {
  available: boolean;
  adapter: BluetoothAdapter;
  discovering: boolean;
  devices: BluetoothDevice[];
  pairing: BluetoothPairing;
  media: BluetoothMedia;
  calls: BluetoothCalls;
  /** Summary only; fetch `/api/contacts` and `/api/recents` when `revision` changes. */
  phonebook: PhonebookSummary;
  /** Start-up auto-reconnect progress. */
  reconnect: ReconnectState;
}

/** Mirrors services/bluetooth-service/reconnect.ts. */
export interface ReconnectState {
  status: "idle" | "searching" | "done";
  target: string | null;
}

export interface BluetoothHealth {
  ok: boolean;
  bluezAvailable: boolean;
  connected: boolean;
  playerAvailable: boolean;
  adapterPowered: boolean;
  discovering: boolean;
  pairable: boolean;
  pairedDevices: number;
  visibleDevices: number;
  pairingStage: BluetoothPairingStage;
  callsSupported: boolean;
}

export type BluetoothPlaybackAction =
  | "play"
  | "pause"
  | "toggle"
  | "next"
  | "previous"
  | "stop";

/** `POST /api/scan`. */
export type BluetoothScanAction = "start" | "stop" | "refresh";

/** `POST /api/phone`. */
export type BluetoothPhoneAction = "connect" | "disconnect" | "forget" | "trust" | "untrust";

/** `POST /api/pairing`. `submit` carries a typed code in `value`. */
export type BluetoothPairingAction = "pair" | "confirm" | "reject" | "cancel" | "submit";

export type BluetoothMode = "loading" | "service" | "mock";
