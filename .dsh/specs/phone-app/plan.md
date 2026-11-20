# Phone App Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Hands-free calling (incl. multi-call, keypad, call volume), a per-phone contacts/recents
cache, auto-reconnect and a voice-assistant entry point in the bluetooth service, plus a redesigned
phone app, a global call pill (merged with the volume pill) and a Home phone indicator.

**Architecture:** Everything backend lives in `services/bluetooth-service/`. A `CallManager` owns
call state and rules over a `TelephonyPort` (PipeWire adapter + a scripted fake), a
`PhonebookManager` owns PBAP sync and the per-phone cache, and `AutoReconnect` owns start-up
reconnection. The renderer only renders what the state allows (`calls[].actions`, capability
flags); Electron main pauses music and routes volume steps during calls.

**Tech Stack:** TypeScript strict, Node `http` services on `BaseMediaService`, `dbus-next` (system
bus for BlueZ, session bus for PipeWire + obexd), React 18 + Tailwind v4 + framer-motion, native
`node:test` via tsx.

**Spec:** `.dsh/specs/phone-app/design.md` (read it first; section numbers below refer to it).
Target platform: `docs/raspberry-pi.md`.

## Global Constraints

- Definition of done per task: services → `pnpm --filter @renault-mmi/services test`, `… typecheck`,
  `… build`; frontend → `pnpm --filter modus-infotainment test`, `pnpm lint`,
  `pnpm --filter modus-infotainment typecheck`. Strict TS with `noUnusedLocals`/`noUnusedParameters`,
  lint `--max-warnings 0`.
- Tests: native `node:test` only, no new dependencies; services bind port `0`; tests never open a
  real D-Bus (bus factories return `null`, ports are fakes).
- All D-Bus code stays in adapter files (`bluez.ts`, `telephony/pipewire.ts`, `phonebook/pbap.ts`).
- Never touch system/master volume. Call volume is 0–30, default 20, mapped to HFP
  `round(v / 30 × 15)`.
- Touch-first: every overflowing list uses `overflow-y-auto touch-pan-y cursor-grab
  active:cursor-grabbing [scrollbar-width:none] [&::-webkit-scrollbar]:hidden` + `useDragToScroll`
  + a bounded height. No `wheel` / `auxclick` handlers anywhere.
- Amber palette + Chakra Petch; red only for reject/end and missed calls.
- Every new string goes in `src/i18n/locales/en.ts` **and** `it.ts`.
- Env vars: `BLUETOOTH_PHONEBOOK_DIR` (default `~/.config/renault-mmi/phonebook/`),
  `BLUETOOTH_DEV_TELEPHONY` (`1` = fake telephony + `POST /api/dev/telephony`).
- Auto-reconnect: last phone for 30 000 ms (attempt every 5 000 ms), then each other paired phone
  for 10 000 ms, one round only.
- Recents capped at 100, newest first. No contact photos. No SMS.
- Commit after every task with a conventional message ending in
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **The phone drops mid-call** (out of range, Bluetooth off): calls must clear, the pill vanish,
   music resume, mute reset. → Task 2 test `phone loss clears calls and resets mute`; Task 5 test
   `interruption ends when calls clear`.
2. **Number formats** — `333 123 4567`, `+39 333 1234567`, `0039…`, short codes (`112`, `*21#`) must
   resolve names correctly and short codes must never match a contact by suffix. → Task 6 tests.
3. **Messy vCards** — folded lines, quoted-printable with soft breaks, a contact with only an `ORG` or
   only a number. → Task 6 tests.
4. **The music source changes during a call, or the renderer reloads mid-call** — never resume the
   wrong source, never pause twice, never start music that was not playing. → Task 5 tests.
5. **Actions out of state** — `answer` on an active call, `dial` with two calls up, an unknown
   `callId`: a clear 409/404, never a silent success. → Task 3 tests.

---

## Phase 1 — Call backend

### Task 1: Call state types and the action model

**Files:**
- Create: `services/bluetooth-service/telephony/port.ts`, `services/bluetooth-service/telephony/model.ts`
- Modify: `services/bluetooth-service/types.ts` (calls slice, `IDLE_CALLS`), `services/bluetooth-service/calls.ts` (only the `CallAction` type moves to `types.ts`)
- Modify: `frontend/src/types/bluetooth.ts`, `frontend/src/data/bluetooth.mock.ts` (mirror + idle values)
- Test: `services/test/telephony-model.test.ts`

**Interfaces:**
- Produces (`telephony/port.ts`):
  ```ts
  export type TelephonyCallState = "incoming" | "waiting" | "dialing" | "alerting" | "active" | "held";
  export interface TelephonyCall { id: string; number: string | null; name: string | null; state: TelephonyCallState; multiparty: boolean }
  export type TelephonyCodec = "cvsd" | "msbc" | "lc3-swb";
  export interface TelephonyCapabilities { dtmf: boolean; multiparty: boolean; voiceRecognition: boolean; speakerVolume: boolean; codec: TelephonyCodec | null }
  export class UnsupportedError extends Error {}
  export interface TelephonyPort extends EventPort {           // emits "changed" on any change
    readonly name: string;
    start(): Promise<void>; stop(): Promise<void>;
    isAvailable(): boolean;                                     // an audio gateway (phone) is present
    capabilities(): TelephonyCapabilities;
    calls(): TelephonyCall[];
    transportActive(): boolean;                                 // SCO audio flowing
    voiceRecognitionActive(): boolean;
    dial(number: string): Promise<void>; answer(callId: string): Promise<void>;
    hangup(callId: string): Promise<void>; hangupAll(): Promise<void>;
    holdAndAnswer(): Promise<void>; releaseAndAnswer(): Promise<void>;
    swap(): Promise<void>; merge(): Promise<void>; sendTones(digits: string): Promise<void>;
    setSpeakerVolume(level: number): Promise<void>;            // 0..15
    setVoiceRecognition(on: boolean): Promise<void>;
  }
  export interface CallAudioPort { setMicrophoneMuted(muted: boolean): Promise<void> }
  ```
- Produces (`types.ts`, mirrored verbatim in `frontend/src/types/bluetooth.ts`):
  ```ts
  export type CallAction = "answer" | "reject" | "hangup" | "hold-and-answer" | "release-and-answer" | "swap" | "merge" | "dtmf";
  export type CallRequestAction = CallAction | "dial" | "mute" | "unmute" | "volume" | "hold" | "resume";
  export type BluetoothCallState = TelephonyCallState;  // same union, declared literally in the renderer
  export interface BluetoothCall { id; number; contactName; state; multiparty: boolean; startedAt: number | null; actions: CallAction[] }
  export interface BluetoothCalls { supported; capabilities: { dtmf; multiparty; voiceAssistant; hd }; muted; inBandRing; volume; activeCallId; canDial; calls; voiceAssistant: { active: boolean } }
  export interface CallActionRequest { action: CallRequestAction; callId?: string; number?: string; digits?: string; volume?: number; delta?: number }
  ```
  (`CallActionRequest` moves here from `calls.ts`, so the renderer mirror carries it too.)
  `IDLE_CALLS` = unsupported, all capabilities false, `muted:false`, `inBandRing:false`, `volume:20`,
  `activeCallId:null`, `canDial:false`, `calls:[]`, `voiceAssistant:{active:false}`. `recentNumbers`
  is deleted everywhere.
- Produces (`telephony/model.ts`):
  - `allowedActions(call: TelephonyCall, all: TelephonyCall[], caps: TelephonyCapabilities): CallAction[]`
  - `pickActiveCallId(all: TelephonyCall[]): string | null` — first `active` non-multiparty, else first `active`, else `dialing`/`alerting`, else `incoming`, else `null`
  - `canDial(all: TelephonyCall[], caps: TelephonyCapabilities): boolean` — `all.length === 0`, or exactly one call, `active`, and `caps.multiparty`

- [ ] **Step 1: Write the failing tests** in `services/test/telephony-model.test.ts`

```ts
const caps = { dtmf: true, multiparty: true, voiceRecognition: false, speakerVolume: true, codec: "msbc" as const };
const c = (id: string, state: TelephonyCallState, multiparty = false) => ({ id, number: "+39333", name: null, state, multiparty });

test("a lone incoming call can be answered or rejected", () => {
  assert.deepEqual(allowedActions(c("1", "incoming"), [c("1", "incoming")], caps), ["answer", "reject"]);
});
test("a waiting call offers hold-and-answer, release-and-answer and reject", () => {
  const all = [c("1", "active"), c("2", "waiting")];
  assert.deepEqual(allowedActions(all[1]!, all, caps), ["hold-and-answer", "release-and-answer", "reject"]);
});
test("dialing and alerting calls can only be hung up", () => {
  assert.deepEqual(allowedActions(c("1", "dialing"), [c("1", "dialing")], caps), ["hangup"]);
  assert.deepEqual(allowedActions(c("1", "alerting"), [c("1", "alerting")], caps), ["hangup"]);
});
test("active + held gives swap and merge on the active call", () => {
  const all = [c("1", "active"), c("2", "held")];
  assert.deepEqual(allowedActions(all[0]!, all, caps), ["hangup", "dtmf", "swap", "merge"]);
  assert.deepEqual(allowedActions(all[1]!, all, caps), ["hangup", "swap"]);
});
test("capabilities gate dtmf and merge", () => {
  const all = [c("1", "active"), c("2", "held")];
  assert.deepEqual(allowedActions(all[0]!, all, { ...caps, dtmf: false, multiparty: false }), ["hangup", "swap"]);
});
test("canDial: idle, or one active call with multiparty", () => {
  assert.equal(canDial([], caps), true);
  assert.equal(canDial([c("1", "active")], caps), true);
  assert.equal(canDial([c("1", "active")], { ...caps, multiparty: false }), false);
  assert.equal(canDial([c("1", "active"), c("2", "held")], caps), false);
  assert.equal(canDial([c("1", "incoming")], caps), false);
});
test("pickActiveCallId prefers the active call over incoming/held", () => {
  assert.equal(pickActiveCallId([c("2", "held"), c("1", "active")]), "1");
  assert.equal(pickActiveCallId([c("1", "incoming")]), "1");
  assert.equal(pickActiveCallId([]), null);
});
```

- [ ] **Step 2: Run** `pnpm --filter @renault-mmi/services exec node --import tsx --test test/telephony-model.test.ts` — expect FAIL (module not found).
- [ ] **Step 3: Implement** `port.ts` and `model.ts` as above; update `types.ts` + the renderer mirror + both idle states. Rule table for `allowedActions`: incoming (no other call) → `[answer, reject]`; incoming/waiting with another call → `[hold-and-answer, release-and-answer, reject]`; dialing/alerting → `[hangup]`; active → `hangup`, then `dtmf` if `caps.dtmf`, then `swap` if a held call exists, then `merge` if a held call exists and `caps.multiparty`; held → `[hangup, swap]`.
- [ ] **Step 4: Run** the test file — PASS; run services + frontend `typecheck` (the old `recentNumbers` readers must be gone).
- [ ] **Step 5: Commit** `feat(bluetooth): call state model and telephony port`

### Task 2: `CallManager` over the port, with the fake telephony

**Files:**
- Create: `services/bluetooth-service/telephony/fake.ts`
- Modify: `services/bluetooth-service/calls.ts` (rewrite)
- Test: `services/test/bluetooth-calls.test.ts`

**Interfaces:**
- Consumes: Task 1 types and `model.ts`.
- Produces (`telephony/fake.ts`): `class FakeTelephony extends EventEmitter implements TelephonyPort` with
  `name = "fake"`, a settable `caps: TelephonyCapabilities` (default: dtmf/multiparty/speakerVolume true, voiceRecognition **true**, codec `"msbc"`),
  `available = true`, `invocations: { verb: string; args: unknown[] }[]`, and helpers
  `simulateIncoming(number: string, name?: string): string` (returns call id; becomes `waiting` when another call exists),
  `remoteAnswer(callId)`, `remoteHangup(callId)`, `setTransportActive(on: boolean)`, `setAvailable(on: boolean)` (false clears all calls).
  Verbs behave like a phone: `dial` adds `dialing` (holding an existing active call), `answer` → active, `holdAndAnswer` → active held + waiting active, `releaseAndAnswer` → active removed + waiting active, `swap` flips active/held, `merge` marks all `multiparty` + active, `hangup` removes. Every verb records an invocation and emits `changed`.
- Produces (`calls.ts`):
  ```ts
  export interface CallManagerOptions {
    telephony: TelephonyPort | null; audio: CallAudioPort; settingsPath: string;
    clock?: () => number; resolveName?: (number: string) => string | null; logger?: Logger;
  }
  export class CallManager extends EventEmitter {   // emits "state", and "call-ended" when the call list becomes empty
    constructor(options: CallManagerOptions);
    start(): Promise<void>; stop(): Promise<void>;
    getState(): BluetoothCalls;
    isBusy(): boolean;                               // any call or voice session
    run(request: CallActionRequest): Promise<void>;
    setVoiceAssistant(on: boolean): Promise<void>;
    setNameResolver(fn: (number: string) => string | null): void;
  }
  ```
  `CallManager` throws `HttpError` itself: 501 when `!supported` (keeps today's message), 400 bad input, 404 unknown `callId`, 409 action not in the call's `actions` / `dial` while `!canDial`, 501 for `UnsupportedError`.
  `startedAt` is stamped from `clock()` the first time a call is seen `active`. `inBandRing` = some call `incoming` && `telephony.transportActive()`. Volume is loaded from / saved to `settingsPath` (`{ "volume": n }`, atomic tmp + rename, directory created) and applied with `setSpeakerVolume(round(v/30*15))` when `caps.speakerVolume`, on start and on every change. Mute calls `audio.setMicrophoneMuted`, and is reset to `false` (and the port told) when the call list empties.

- [ ] **Step 1: Write the failing tests** in `services/test/bluetooth-calls.test.ts` (temp dir via `fs.mkdtemp`, a `FakeAudio` recording `muted` calls, `clock` returning a mutable number):
  - `no telephony → unsupported and every action 501` — `new CallManager({ telephony: null, … })`; `getState().supported === false`; `run({action:"dial",number:"1"})` rejects with `status 501`.
  - `incoming call is published with actions and resolved name` — `resolveName: (n) => n === "+39333" ? "Mario" : null`; `simulateIncoming("+39333")` → `calls[0]` has `state "incoming"`, `contactName "Mario"`, `actions ["answer","reject"]`, `activeCallId` = its id, `canDial false`.
  - `answer stamps startedAt from the clock` — clock 1000, answer → `startedAt === 1000`; clock 5000 later changes nothing.
  - `answer on an active call is 409, unknown callId is 404`.
  - `dial validates the number` — `"abc"` → 400; `"+39 333 12"` → dials `"+3933312"` (spaces stripped; allowed chars `0-9 + * #`).
  - `dtmf requires digits 0-9*#` — `"12a"` → 400; `"1#"` → invocation `sendTones("1#")`.
  - `volume persists and maps to HFP` — `run({action:"volume",volume:30})` → invocation `setSpeakerVolume(15)`; a new manager on the same `settingsPath` reports `volume 30`; `delta:-40` clamps to 0.
  - `mute toggles the microphone and resets when calls end` — mute → `audio` saw `true`, `muted true`; remote hangup of the last call → `muted false`, `audio` saw `false`, `"call-ended"` emitted once.
  - `phone loss clears calls and resets mute` — `setAvailable(false)` → `supported false`, `calls []`, `muted false`.
  - `inBandRing follows the transport while ringing` — incoming + `setTransportActive(true)` → `true`; answered → `false`.
  - `hold and resume alias swap` — two calls (active + held) → `run({action:"hold"})` records `swap`.
  - `isBusy during a call and a voice session`.
- [ ] **Step 2: Run** `pnpm --filter @renault-mmi/services exec node --import tsx --test test/bluetooth-calls.test.ts` — FAIL.
- [ ] **Step 3: Implement** `fake.ts` and the new `CallManager` per the interface above.
- [ ] **Step 4: Run** the file — PASS.
- [ ] **Step 5: Commit** `feat(bluetooth): CallManager with persistent call volume and local mute`

### Task 3: Routes, wiring, voice assistant and the dev endpoint

**Files:**
- Modify: `services/bluetooth-service/config.ts`, `service.ts`, `phone.ts`
- Test: `services/test/bluetooth-calls-http.test.ts`

**Interfaces:**
- Consumes: `CallManager`, `FakeTelephony`.
- Produces:
  - `BluetoothConfig` gains `phonebookDir: string` (`BLUETOOTH_PHONEBOOK_DIR`, default `path.join(os.homedir(), ".config/renault-mmi/phonebook")`) and `devTelephony: boolean` (`BLUETOOTH_DEV_TELEPHONY === "1"`).
  - `PhoneManager` builds `new CallManager({ telephony, audio, settingsPath: path.join(config.phonebookDir, "call-settings.json") })` unless `options.calls` is given; new options `telephony?: TelephonyPort | null` and `callAudio?: CallAudioPort`. It subscribes to `calls` `"state"` → `publish()`, starts/stops it with itself, and `isBusy()` returns `media.isPlaying() || calls.isBusy()`. Suspend/resume do **not** touch telephony.
  - `PhoneManager.voiceAssistant(action: "activate" | "cancel"): Promise<void>` — 409 when no connected primary phone, 501 when `!calls.getState().capabilities.voiceAssistant`.
  - Routes: `POST /api/calls` body `{ action, callId?, number?, digits?, volume?, delta? }` → `200` + full `BluetoothState`; `POST /api/voice-assistant { action }`; `POST /api/dev/telephony { action: "incoming" | "waiting" | "remote-answer" | "remote-hangup", number?, name?, callId? }` mounted only when `config.devTelephony` (404 otherwise; 409 if the installed telephony is not a `FakeTelephony`).
  - Default telephony (when `options.telephony === undefined`), chosen inside `PhoneManager`:
    `config.devTelephony ? new FakeTelephony() : null` — Task 4 replaces `null` with the PipeWire
    adapter. Tests always inject.

- [ ] **Step 1: Write the failing tests** (start a `BluetoothService` on port 0 with `manager: new PhoneManager({ … bluez: FakeBluez, calls: new CallManager({ telephony: fake, … }) })`, `installProcessHandlers: false`, silent logger; use `apiPost`):
  - `POST /api/calls answer → 200 and the state shows the call active`.
  - `answer on an active call → 409; unknown callId → 404; bogus action → 400`.
  - `dial while two calls are up → 409`.
  - `voice assistant: 409 without a connected phone, 200 with one, 501 when the capability is false`.
  - `dev telephony route is 404 unless devTelephony` and `incoming via the dev route shows up in /api/state`.
  - `the service does not auto-suspend during a call` — settings `{ idleTimeoutMs: 50 }`, a call up, wait 150 ms, `GET /api/health` → `suspended false`.
- [ ] **Step 2: Run** `pnpm --filter @renault-mmi/services exec node --import tsx --test test/bluetooth-calls-http.test.ts` — FAIL.
- [ ] **Step 3: Implement** config, wiring and handlers (`throw new HttpError(...)` only; reuse `requireString`/`requireNumber`).
- [ ] **Step 4: Run** the file plus `test/bluetooth-phone.test.ts` (its harness config gains `phonebookDir: <tmp>` and `devTelephony: false`) — PASS.
- [ ] **Step 5: Commit** `feat(bluetooth): call, voice-assistant and dev telephony routes`

### Task 4: PipeWire telephony adapter and microphone mute

**Files:**
- Create: `services/bluetooth-service/telephony/pipewire.ts`, `services/bluetooth-service/telephony/pw-audio.ts`
- Modify: `services/bluetooth-service/phone.ts` (non-dev default: `new PipewireTelephony({ busFactory: createSessionTelephonyBus, address: () => this.bluez.getActiveDevice()?.address ?? null })` and `new PipewireCallAudio({ address: same })`)
- Test: `services/test/telephony-pipewire.test.ts`

**Interfaces:**
- Consumes: `TelephonyPort`, `CallAudioPort`.
- Produces:
  ```ts
  /** The slice of the session bus the adapter needs; dbus-next implements it in one small class here. */
  export interface TelephonyBus {
    getManagedObjects(): Promise<Record<string, Record<string, Record<string, unknown>>>>;  // plain values, variants unwrapped
    onInterfacesAdded(fn: (path: string, ifaces: Record<string, Record<string, unknown>>) => void): void;
    onInterfacesRemoved(fn: (path: string, ifaces: string[]) => void): void;
    onPropertiesChanged(fn: (path: string, iface: string, changed: Record<string, unknown>) => void): void;
    call(path: string, iface: string, method: string, ...args: unknown[]): Promise<void>;
    setByte(path: string, iface: string, prop: string, value: number): Promise<void>;
    close(): void;
  }
  export class PipewireTelephony extends EventEmitter implements TelephonyPort {
    constructor(options: { busFactory: () => TelephonyBus | null; address: () => string | null; logger?: Logger });
  }
  export class PipewireCallAudio implements CallAudioPort {
    constructor(options: { address: () => string | null; run?: (cmd: string, args: string[]) => Promise<string> });
  }
  ```
  Names (verified, design §6.2): service `org.pipewire.Telephony`, root `/org/pipewire/Telephony`,
  ifaces `org.pipewire.Telephony.AudioGateway1`, `…AudioGatewayTransport1`, `…Call1`. The adapter
  tracks only the gateway whose `Address` equals `address()` (the primary phone, uppercase compare).
  Codec byte: 1 → `cvsd`, 2 → `msbc`, 3 → `lc3-swb`. Capabilities: `dtmf`, `multiparty`,
  `speakerVolume` true while a gateway exists; `voiceRecognition` **false**; `setVoiceRecognition`
  throws `UnsupportedError`. `transportActive()` = transport `State === "active"`. Call states map
  1:1; `disconnected` removes the call. `answer`/`hangup` call `Call1` on the call path; the rest call
  `AudioGateway1`; `setSpeakerVolume` sets `SpeakerVolume` (y).
  `PipewireCallAudio` runs `pw-dump`, finds the `Audio/Sink` node whose `api.bluez5.address` equals
  the phone and whose `api.bluez5.profile` starts with `headset`/`hfp` (the car → phone direction),
  then `wpctl set-mute <id> 1|0`; with no node found it logs and resolves (mute stays in state so the
  UI is consistent). A missing `busFactory()` result means `isAvailable() === false`, never a throw.

- [ ] **Step 1: Write the failing tests** with a `FakeTelephonyBus` (in-memory object tree + emitters):
  - `gateway for the primary phone becomes available with msbc capabilities` — objects with `Address "AA:BB"`, `Codec 2` → `isAvailable()`, `capabilities().codec === "msbc"`, `voiceRecognition false`.
  - `a gateway for another phone is ignored`.
  - `Call1 objects map to calls and follow PropertiesChanged` — add `/…/ag1/call1` `{State:"incoming", LineIdentification:"+39333", Name:""}` → one call, `name null`; change `State:"active"` → state active; `disconnected` → removed; each emits `changed`.
  - `verbs hit the right interface` — `answer(id)` → `call(<callpath>, "org.pipewire.Telephony.Call1", "Answer")`; `sendTones("1")` → `AudioGateway1.SendTones("1")`; `setSpeakerVolume(15)` → `setByte(…, "SpeakerVolume", 15)`.
  - `setVoiceRecognition throws UnsupportedError`.
  - `no bus → unavailable, no throw`.
  - `PipewireCallAudio picks the bluez HFP sink of the phone` — `run` stub returns a `pw-dump` JSON with two nodes; assert the `wpctl` args `["set-mute", "<id>", "1"]`.
- [ ] **Step 2: Run** `pnpm --filter @renault-mmi/services exec node --import tsx --test test/telephony-pipewire.test.ts` — FAIL.
- [ ] **Step 3: Implement** both classes plus `createSessionTelephonyBus(): TelephonyBus | null` (dbus-next `sessionBus()`, `ObjectManager` + `Properties` signals; returns `null` when the session bus is unreachable); wire the defaults in `phone.ts`.
- [ ] **Step 4: Run** the file — PASS; then services `build` and start the service locally with a paired phone: `busctl --user tree org.pipewire.Telephony` shows `ag1`, a real incoming call appears in `curl -s 127.0.0.1:4200/api/state | jq .calls`. Record the outcome in the task report (manual; not blocking if no phone is at hand, but say so).
- [ ] **Step 5: Commit** `feat(bluetooth): PipeWire telephony adapter and local mic mute`

## Phase 2 — Electron: music interruption and volume routing

### Task 5: Interruption + volume step routing in `EntertainmentVolumeController`

**Files:**
- Modify: `frontend/electron/entertainment-audio.ts`, `frontend/electron/main.ts`, `frontend/electron/preload.ts`, `frontend/src/hooks/useEntertainmentVolume.ts` (`adjustVolume` → `stepVolume` IPC), renderer global typings for `window.entertainmentAudio`
- Test: `frontend/test/entertainment-interruption.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface PlaybackPort { isPlaying(sourceId: string): Promise<boolean>; send(sourceId: string, action: "play" | "pause"): Promise<void> }
  // new optional constructor options (existing callers keep compiling):
  playback?: PlaybackPort; stepCallVolume?: (delta: number) => Promise<void>;
  // new methods:
  setInterrupted(active: boolean): Promise<EntertainmentVolumeState>;   // queued like setActiveSource; idempotent
  stepVolume(delta: number): Promise<EntertainmentVolumeState>;          // interrupted → stepCallVolume(delta); else setVolume(volume + delta)
  isInterrupted(): boolean;
  ```
  Rule: on `true`, if not already interrupted and the active source is not `bluetooth` and `isPlaying` → `send(pause)` and remember `resumeSourceId`; on `false`, `send(play)` only if `resumeSourceId === activeSourceId`; clear either way.
  IPC: `entertainment:set-interrupted { active: boolean }`, `entertainment:step-volume { delta: number }`;
  preload: `window.entertainmentAudio.setInterrupted(active)`, `.stepVolume(delta)`. Main's
  `PlaybackPort`: `GET http://127.0.0.1:<port>/api/state` → `body.isPlaying === true` (jukebox and CD
  both expose it), `POST /api/playback { action }`. `stepCallVolume`: `POST <bluetooth>/api/calls { action: "volume", delta }`.

- [ ] **Step 1: Write the failing tests** with an in-memory `PlaybackPort` (records sends, `playing` map) and a recording `stepCallVolume`:
  - `pauses a playing jukebox and resumes it after the call`.
  - `does not resume music that was not playing`.
  - `bluetooth source is never paused or resumed`.
  - `repeated setInterrupted(true) pauses once` (renderer reload).
  - `source switched during the call is not resumed` — interrupt on jukebox, switch to cd, end → no `play` sent.
  - `interruption ends when calls clear` — `setInterrupted(false)` twice → one `play`.
  - `volume steps go to the call while interrupted, to entertainment otherwise` — `stepVolume(+1)` interrupted → `stepCallVolume(1)` and entertainment volume unchanged; not interrupted → volume 26.
- [ ] **Step 2: Run** `pnpm --filter modus-infotainment exec node --import tsx --test test/entertainment-interruption.test.ts` — FAIL.
- [ ] **Step 3: Implement** controller changes, IPC handlers, preload bridge and typings; `useEntertainmentVolume().adjustVolume(delta)` now calls `stepVolume`.
- [ ] **Step 4: Run** the new file and `test/entertainment-volume.test.ts` — PASS.
- [ ] **Step 5: Commit** `feat(electron): pause music during calls and route volume steps`

## Phase 3 — Phonebook

### Task 6: Number normalisation and vCard parsing (pure)

**Files:**
- Create: `services/bluetooth-service/phonebook/numbers.ts`, `services/bluetooth-service/phonebook/vcard.ts`
- Test: `services/test/phonebook-parse.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export function normalizeNumber(raw: string): string;          // keep leading "+", digits, "*", "#"; "00" prefix → "+"
  export function numbersMatch(a: string, b: string): boolean;   // equal normalised, or both ≥ 9 digits and last 9 digits equal
  export type NumberLabel = "mobile" | "home" | "work" | "other";
  export interface ParsedContact { uid: string | null; name: string; numbers: { number: string; label: NumberLabel }[] }
  export interface ParsedCallRecord { direction: "in" | "out" | "missed"; number: string; name: string | null; at: number }
  export function parseVCards(text: string): ParsedContact[];
  export function parseCallHistory(text: string): ParsedCallRecord[];
  export function contactKey(c: ParsedContact): string;          // uid ?? `${name.toLowerCase()}|${normalizeNumber(first number ?? "")}`
  ```
  vCard rules: unfold CRLF/LF + space/tab continuations; decode `ENCODING=QUOTED-PRINTABLE` (soft
  breaks `=\r\n`) as UTF-8; name = `FN` → else `N` (given + family) → else `ORG` → else first number;
  `TEL;TYPE=CELL` → mobile, `HOME` → home, `WORK` → work, else other (also vCard 2.1 bare params like
  `TEL;CELL:`); contacts with neither name nor number are dropped. Call history: `X-IRMC-CALL-DATETIME;MISSED|RECEIVED|DIALED:20261120T104200` (local time) → `missed`/`in`/`out`, `at` epoch ms.

- [ ] **Step 1: Write the failing tests:**
  - `normalizes national and international forms` — `normalizeNumber("+39 333 123-4567") === "+393331234567"`, `normalizeNumber("0039 333 1234567") === "+393331234567"`.
  - `matches national vs international on the last 9 digits` — `numbersMatch("3331234567", "+393331234567") === true`.
  - `short codes only match exactly` — `numbersMatch("112", "+39112") === false`, `numbersMatch("*21#", "*21#") === true`.
  - `parses a 3.0 card with folded lines and two numbers` — expect name, labels `["mobile","work"]`.
  - `parses a 2.1 quoted-printable card with a soft break and accents` — `FN;ENCODING=QUOTED-PRINTABLE;CHARSET=UTF-8:Nicol=C3=B2 =\r\nRossi` → `"Nicolò Rossi"`.
  - `falls back to ORG, then to the number, and drops empty cards`.
  - `contactKey prefers UID`.
  - `parses call history directions and timestamps`.
- [ ] **Step 2: Run** `pnpm --filter @renault-mmi/services exec node --import tsx --test test/phonebook-parse.test.ts` — FAIL.
- [ ] **Step 3: Implement** both modules.
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(bluetooth): vCard and phone-number parsing`

### Task 7: Phonebook store, sync policy and manager

**Files:**
- Create: `services/bluetooth-service/phonebook/port.ts`, `store.ts`, `sync.ts`, `manager.ts`
- Test: `services/test/phonebook-manager.test.ts`

**Interfaces:**
- Consumes: Task 6.
- Produces:
  ```ts
  // port.ts
  export interface PhonebookVersion { databaseId: string; primaryCounter: string }
  export interface PhonebookPort {
    pullVersion(address: string): Promise<PhonebookVersion | null>;   // null = phone has no PBAP 1.2 counters
    pullContacts(address: string): Promise<string>;                    // raw vCard text
    pullCallHistory(address: string): Promise<string>;
  }
  // store.ts — one file per phone: <dir>/<ADDRESS with ":" → "_">.json, plus <dir>/index.json
  export interface PhoneCache { version: PhonebookVersion | null; contacts: ParsedContact[]; recents: ParsedCallRecord[]; favorites: string[]; syncedAt: number | null }
  export class PhonebookStore {
    constructor(dir: string);
    load(address: string): Promise<PhoneCache>;                         // missing/corrupt → empty cache
    save(address: string, cache: PhoneCache): Promise<void>;            // atomic tmp + rename, serialised, mkdir -p
    recordConnected(address: string, at: number): Promise<void>;
    lastConnected(): Promise<Record<string, number>>;
  }
  // sync.ts
  export function shouldPullContacts(cached: PhonebookVersion | null, remote: PhonebookVersion | null, hasCache: boolean): boolean;
  // manager.ts — public shapes, also mirrored into types.ts + frontend/src/types/bluetooth.ts
  export interface Contact { key: string; name: string; initials: string; favorite: boolean; numbers: { number: string; label: NumberLabel }[] }
  export interface CallRecord { direction: "in" | "out" | "missed"; number: string; contactKey: string | null; name: string | null; at: number }
  export interface PhonebookSummary { status: "idle" | "syncing" | "ready" | "error" | "unsupported"; contacts: number; revision: number; error: string | null }
  export class PhonebookManager extends EventEmitter {   // emits "state"
    constructor(options: { store: PhonebookStore; port: PhonebookPort | null; clock?: () => number; logger?: Logger });
    setActivePhone(address: string | null): Promise<void>;   // publishes the cache first, then syncs in the background
    getSummary(): PhonebookSummary;
    getContacts(): Contact[];                                 // sorted by Intl.Collator(undefined, { sensitivity: "base" })
    getRecents(): CallRecord[];                               // newest first, max 100
    setFavorite(key: string, on: boolean): Promise<void>;     // 404-able: throws HttpError(404) for an unknown key
    forceSync(): Promise<void>;                               // full pull regardless of version
    refreshRecents(): Promise<void>;
    resolveName(number: string): string | null;               // via numbersMatch over the active phone's contacts
  }
  ```
  `revision` increments whenever contacts, recents or favorites change. `port === null` → status
  `unsupported`. A failed pull keeps the cache, sets `error` (the error message) and status `error`.
  `initials`: first letter of the first two words, uppercased; a number-only name → `"#"`.

- [ ] **Step 1: Write the failing tests** (temp dir, a `FakePhonebookPort` with settable version/text and a `fail` flag, controllable promises to observe "cache first"):
  - `shouldPullContacts truth table` — equal versions + cache → false; different → true; remote null → true; no cache → true.
  - `cache is published before the pull finishes` — seed the store, make `pullContacts` hang; after `setActivePhone` the contacts are the cached ones and status is `syncing`.
  - `matching versions skip the contacts pull but always pull call history`.
  - `a failed pull keeps the cache and reports the error`.
  - `favorites survive a resync and bump the revision`.
  - `recents are newest first and capped at 100`.
  - `resolveName uses suffix matching`.
  - `store survives a corrupt file and writes atomically (no *.tmp left)`.
  - `recordConnected / lastConnected round-trip`.
- [ ] **Step 2: Run** `pnpm --filter @renault-mmi/services exec node --import tsx --test test/phonebook-manager.test.ts` — FAIL.
- [ ] **Step 3: Implement** the four modules.
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(bluetooth): per-phone phonebook cache with versioned sync`

### Task 8: PBAP client, phonebook routes and wiring

**Files:**
- Create: `services/bluetooth-service/phonebook/pbap.ts`
- Modify: `services/bluetooth-service/phone.ts`, `service.ts`, `types.ts` (state gains `phonebook: PhonebookSummary`), `index.ts`, `frontend/src/types/bluetooth.ts`, `frontend/src/data/bluetooth.mock.ts` (idle `phonebook`)
- Test: `services/test/bluetooth-phonebook-http.test.ts`

**Interfaces:**
- Consumes: Task 7, `CallManager` (`"call-ended"`, `setNameResolver`).
- Produces:
  - `class PbapClient implements PhonebookPort` — `constructor(busFactory: ObexBusFactory)` (reuse the type from `artwork.ts`): `org.bluez.obex.Client1.CreateSession(address, { Target: "pbap" })`, `PhonebookAccess1.Select("int", "pb" | "cch")`, read `DatabaseIdentifier` + `PrimaryCounter` via `Properties.GetAll` (absent → `null`), `PullAll("", { Format: "vcard30", Fields: ["VERSION","FN","N","ORG","TEL","UID","X-IRMC-CALL-DATETIME"] })`, wait for `Transfer1.Status` `complete`/`error`, read and delete the file, `RemoveSession` in `finally`. Timeout 60 s per pull.
  - `PhoneManager`: owns a `PhonebookManager`; on primary change → `setActivePhone(address | null)` and `store.recordConnected(address, now)`; `calls.setNameResolver(n => phonebook.resolveName(n))`; on `"call-ended"` → `phonebook.refreshRecents()`; phonebook `"state"` → `publish()`. New verbs `getContacts()`, `getRecents()`, `setFavorite(key, on)`, `syncContacts()`.
  - Routes: `GET /api/contacts` → `{ revision, contacts }`; `GET /api/recents` → `{ revision, recents }`; `POST /api/favorites { action: "add" | "remove", contactKey }`; `POST /api/contacts/sync` (route key `contacts`, sub-path `ctx.parts[2] === "sync"`). No phone → contacts `[]`, recents `[]`.

- [ ] **Step 1: Write the failing tests** (service with FakeBluez + `FakePhonebookPort` injected through a new `PhoneManagerOptions.phonebookPort?: PhonebookPort | null`):
  - `connecting a phone syncs contacts and the state carries the summary`.
  - `GET /api/contacts and /api/recents return the lists with the revision`.
  - `favorites add/remove; unknown key → 404; bad action → 400`.
  - `an incoming call is named from the phonebook`.
  - `a finished call refreshes recents` — the port's call-history pull count increments after remote hangup.
  - `POST /api/contacts/sync forces a contacts pull even with matching versions`.
- [ ] **Step 2: Run** `pnpm --filter @renault-mmi/services exec node --import tsx --test test/bluetooth-phonebook-http.test.ts` — FAIL.
- [ ] **Step 3: Implement** `pbap.ts`, the wiring, the routes and the type mirrors.
- [ ] **Step 4: Run** the file plus all bluetooth suites — PASS. Manual (report outcome): with a real phone, `curl -s 127.0.0.1:4200/api/contacts | jq '.contacts | length'` > 0 after accepting the phone's contact-sharing prompt.
- [ ] **Step 5: Commit** `feat(bluetooth): PBAP contacts and call history with HTTP routes`

## Phase 4 — Auto-reconnect

### Task 9: `AutoReconnect`

**Files:**
- Create: `services/bluetooth-service/reconnect.ts`
- Modify: `services/bluetooth-service/phone.ts` (start it once in `start()`, stop in `stop()`), `types.ts` + renderer mirror + mock (state `reconnect: ReconnectState`)
- Test: `services/test/bluetooth-reconnect.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface ReconnectState { status: "idle" | "searching" | "done"; target: string | null }   // target = device name
  export class AutoReconnect extends EventEmitter {   // emits "state"
    constructor(options: {
      bluez: Pick<BluezDevicePort, "getDevices" | "connectDevice"> & EventPort;
      lastConnected: () => Promise<Record<string, number>>;
      primaryWindowMs?: number;    // 30_000
      retryEveryMs?: number;       // 5_000
      fallbackWindowMs?: number;   // 10_000
      logger?: Logger;
    });
    start(): Promise<void>; stop(): void; getState(): ReconnectState;
  }
  ```
  Candidates: paired + trusted devices, ordered by `lastConnected` (unknown last). Primary: attempt
  `connectDevice` immediately and every `retryEveryMs` until `primaryWindowMs` elapses; then each
  fallback gets one attempt plus retries within `fallbackWindowMs`. Stops (status `done`) on the
  first `device-connected` event from BlueZ, whoever caused it, or when the list is exhausted. A
  connect that throws just waits for the next retry. Already-connected phone at start → `done`
  immediately.

- [ ] **Step 1: Write the failing tests** with `t.mock.timers.enable({ apis: ["setTimeout"] })` and a FakeBluez whose `connectDevice` records calls:
  - `retries the last phone every 5 s for 30 s, then falls back in recency order`.
  - `stops as soon as any phone connects` — emit `device-connected` at 12 s → no further attempts, status `done`.
  - `one round only` — after all windows, no more attempts.
  - `a phone already connected at start means nothing to do`.
  - `untrusted or unpaired devices are never tried`.
- [ ] **Step 2: Run** `pnpm --filter @renault-mmi/services exec node --import tsx --test test/bluetooth-reconnect.test.ts` — FAIL.
- [ ] **Step 3: Implement** `reconnect.ts` and the `PhoneManager` wiring (state slice published on its `"state"`).
- [ ] **Step 4: Run** — PASS; full services `test`, `typecheck`, `build`.
- [ ] **Step 5: Commit** `feat(bluetooth): auto-reconnect to the last phone with fallback`

## Phase 5 — Frontend

### Task 10: Renderer client, hooks and pure phone logic

**Files:**
- Create: `frontend/src/lib/phone/search.ts`, `frontend/src/lib/phone/pill.ts`, `frontend/src/lib/phone/format.ts`, `frontend/src/lib/phone/mock-calls.ts`, `frontend/src/hooks/usePhonebook.ts`
- Modify: `frontend/src/services/bluetooth.ts`, `frontend/src/hooks/useBluetooth.ts`, `frontend/src/hooks/index.ts`, `frontend/src/data/bluetooth.mock.ts` (sample contacts/recents in `src/data/phone.mock.ts`)
- Test: `frontend/test/phone-logic.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // services/bluetooth.ts
  bluetoothCallAction(baseUrl: string, req: CallActionRequest): Promise<BluetoothState>;
  bluetoothVoiceAssistant(baseUrl: string, action: "activate" | "cancel"): Promise<void>;   // throws an Error with .status
  fetchContacts(baseUrl: string): Promise<{ revision: number; contacts: Contact[] }>;
  fetchRecents(baseUrl: string): Promise<{ revision: number; recents: CallRecord[] }>;
  setContactFavorite(baseUrl: string, contactKey: string, on: boolean): Promise<void>;
  syncContacts(baseUrl: string): Promise<void>;
  devTelephony(baseUrl: string, body: { action: string; number?: string; name?: string; callId?: string }): Promise<void>;
  // useBluetooth() result gains
  callAction(req: CallActionRequest): Promise<void>;
  activateVoiceAssistant(): Promise<"ok" | "unsupported" | "no-phone">;
  // usePhonebook()
  { status: PhonebookSummary["status"]; error: string | null; contacts: Contact[]; recents: CallRecord[]; favorites: Contact[]; toggleFavorite(key: string): Promise<void>; retry(): Promise<void> }
  // lib/phone/search.ts
  searchContacts(contacts: Contact[], query: string): Contact[];      // accent/case-insensitive word-prefix on name, digit substring on numbers; "" → all
  uniqueNumberMatch(contacts: Contact[], digits: string): Contact | null;   // ≥ 3 digits, exactly one contact whose number contains them
  // lib/phone/pill.ts
  type PillVariant = "incoming" | "waiting" | "outgoing" | "active";
  callPillVariant(calls: BluetoothCalls): PillVariant | null;         // incoming alone → incoming; any waiting → waiting; dialing/alerting → outgoing; active/held → active
  shouldShowCallPill(view: NavId, calls: BluetoothCalls): boolean;    // variant != null && view !== "phone"
  shouldPlayChime(calls: BluetoothCalls): boolean;                    // some call "incoming" && !calls.inBandRing
  isCallInProgress(calls: BluetoothCalls): boolean;                   // calls.length > 0 || voiceAssistant.active
  // lib/phone/format.ts
  formatCallDuration(ms: number): string;                             // "0:07", "3:12", "1:02:03"
  formatRecentTime(at: number, now: number, locale: string): string;  // today → "10:42"; yesterday → localized "yesterday"; else short date
  // lib/phone/mock-calls.ts
  reduceMockCalls(calls: BluetoothCalls, req: CallActionRequest | { action: "simulate-incoming"; number: string; name?: string }, now: number): BluetoothCalls;
  ```
  `reduceMockCalls` mirrors Task 2's fake semantics and fills `actions` with the same rule table
  (copy the table; the renderer must not import service code at runtime).

- [ ] **Step 1: Write the failing tests** in `frontend/test/phone-logic.test.ts`:
  - `search is accent and case insensitive on word prefixes` — `"nico"` finds `"Nicolò Rossi"`, `"ross"` finds it, `"olò"` does not.
  - `search matches digits inside numbers` — `"1234"` finds `+39 333 123 4567`.
  - `uniqueNumberMatch needs 3 digits and a single contact`.
  - `pill hidden in the phone app, shown elsewhere during a call`.
  - `pill variants` — incoming / waiting / outgoing / active cases.
  - `chime plays only while ringing without in-band audio`.
  - `formatCallDuration` and `formatRecentTime` cases (fixed `now`, `"en"`).
  - `mock calls: incoming → answer → hangup` ends with `calls []` and `startedAt` set while active.
- [ ] **Step 2: Run** `pnpm --filter modus-infotainment exec node --import tsx --test test/phone-logic.test.ts` — FAIL.
- [ ] **Step 3: Implement** libs, client functions and hooks (`usePhonebook` refetches when `state.phonebook.revision` changes; mock mode serves `phone.mock.ts`).
- [ ] **Step 4: Run** — PASS; frontend `typecheck` + `lint`.
- [ ] **Step 5: Commit** `feat(phone): renderer client, phonebook hook and phone logic`

### Task 11: Call pill (merged with volume), chime and music coordination

**Files:**
- Create: `frontend/src/components/phone/CallPill.tsx`, `frontend/src/components/phone/DialPad.tsx`, `frontend/src/components/phone/ContactAvatar.tsx`, `frontend/src/components/phone/CallCoordinator.tsx`, `frontend/src/assets/sounds/ring-fallback.ogg` (short, license-free tone generated with `ffmpeg -f lavfi -i "sine=frequency=880:duration=0.4"` ×2 with a gap, or equivalent)
- Modify: `frontend/src/App.tsx` (mount `CallPill` + `CallCoordinator`, pass `suppressed` to `VolumeIndicator`), `frontend/src/components/VolumeIndicator.tsx` (`suppressed?: boolean`), i18n files

**Interfaces:**
- Consumes: Task 10 (`callPillVariant`, `shouldShowCallPill`, `shouldPlayChime`, `isCallInProgress`, `formatCallDuration`), `useBluetoothContext()`, `window.entertainmentAudio.setInterrupted`.
- Produces: `<DialPad onDigit={(d: string) => void} size="pill" | "full" />` (3×4 keys `1-9 * 0 #`, large touch targets, also used in Task 12); `<ContactAvatar name: string; initials: string; size: "sm" | "md" | "lg" />`.
- Behaviour (design §7.1): bottom-centre, same container/spring as `VolumeIndicator`; tap on the body → `navigate("phone")`; incoming: `[reject] [answer]`; active: name, live timer from `startedAt`, `HD` when `capabilities.hd`, mute (only if call has `hangup`), keypad toggle (only if `actions` include `dtmf`), end; waiting: active row + caller + `hold-and-answer` / `release-and-answer` / `reject`. When `calls.volume` changes while visible, the controls swap for ~2 s to a `Call` volume bar (`VOLUME_OSD_HIDE_DELAY_MS`). `CallCoordinator` (main window only, i.e. not under `#/debug`) calls `setInterrupted(isCallInProgress(calls))` on change and plays/stops the chime (`HTMLAudioElement`, loop) per `shouldPlayChime`. `VolumeIndicator` is `suppressed` while `isCallInProgress`.

- [ ] **Step 1:** Implement the components and wiring.
- [ ] **Step 2: Verify** frontend `test`, `lint`, `typecheck` pass.
- [ ] **Step 3: Verify in the app** (`pnpm dev` with `BLUETOOTH_DEV_TELEPHONY=1` exported, or browser mock mode): simulate an incoming call → pill appears on Home with the chime; answer → timer runs, chime stops, jukebox pauses if it was playing; open the phone app → pill disappears; leave → it returns; volume ± in the debug panel → pill shows the Call bar and entertainment volume is unchanged; hang up → music resumes. Note anything that fails in the task report.
- [ ] **Step 4: Commit** `feat(phone): global call pill merged with the volume OSD`

### Task 12: Phone app redesign

**Files:**
- Create: `frontend/src/components/views/phone/PhoneHome.tsx` (column layout), `FavoritesColumn.tsx`, `RecentsColumn.tsx`, `ContactsColumn.tsx`, `ContactDetail.tsx`, `KeypadOverlay.tsx`, `StatusColumn.tsx`, `InCallScreen.tsx`, `CallControls.tsx`, `frontend/src/components/ui/virtual-keyboard.tsx`
- Modify: `frontend/src/components/views/PhoneView.tsx`, i18n files
- Delete: `frontend/src/components/views/phone/ConnectedPhoneScreen.tsx` (and its i18n keys that become unused)

**Interfaces:**
- Consumes: Task 10 hooks/libs, Task 11 `DialPad` + `ContactAvatar`, existing `DeviceListCard`, `PairingModal`, `useScanWindow`, `useDragToScroll`, `ui/slider`.
- Produces: `<VirtualKeyboard value: string; onChange(v: string): void; onClose(): void />` — QWERTY rows + `123` toggle (digits + `+*#`), backspace, space, close; Chakra Petch, keys ≥ 64 px tall, fits under the search field inside the 480 px stage. `<CallControls call: BluetoothCall; muted: boolean; canDial: boolean; onAction(req: CallActionRequest): void; onOpenKeypad(): void />` renders exactly `call.actions` (+ mute, + "Add call" when `canDial`).
- Behaviour (design §7.3):
  - `PhoneView`: no connected primary → existing connect screen, plus `phone.reconnect.searching` ("Looking for {name}…") while `state.reconnect.status === "searching"`; calls present → `InCallScreen`; else `PhoneHome`.
  - `PhoneHome` columns left→right: Favorites (tile grid, "+" tile opens search, empty hint), Recents (direction icon — missed in red —, name/number, `formatRecentTime`; tap redials), Contacts (search field + A–Z section headers; one number → dial, several → `ContactDetail` in the column with ★ and back), Status (alias, battery, signal, `HD`, Keypad button, Devices button opening `DeviceListCard`).
  - Search: tapping the field widens Contacts over Recents and opens `VirtualKeyboard` below it; results via `searchContacts`.
  - `KeypadOverlay`: slides in from the right over Recents + Contacts; shows the typed number, backspace, call (disabled unless `canDial`), the `uniqueNumberMatch` contact; ✕ closes.
  - `InCallScreen`: left = call list (avatar, name, state, timer), centre = name/number/timer/HD + `CallControls`, right = call-volume `Slider` (0–30, `callAction({action:"volume", volume})`) + red End.
  - Syncing/error states per §7.3 with a retry (`usePhonebook().retry`).
  - Every list: the touch-scroll classes + `useDragToScroll` + bounded height.
- [ ] **Step 1:** Implement the components; remove `ConnectedPhoneScreen`.
- [ ] **Step 2: Verify** frontend `test`, `lint`, `typecheck`.
- [ ] **Step 3: Verify in the app** (mock mode is enough): every list scrolls by finger-drag and mouse-drag; search finds `Nicolò` by typing `nico`; a single-number contact dials on tap, a multi-number one opens its numbers; keypad dials and shows the unique match; a favourite can be starred/unstarred; in-call screen shows swap/merge only with two calls; nothing overflows horizontally at 1920×480.
- [ ] **Step 4: Commit** `feat(phone): redesigned phone app with column layout and in-call screen`

### Task 13: Home indicator, debug Phone panel, docs

**Files:**
- Create: `frontend/src/components/debug/PhonePanel.tsx`
- Modify: `frontend/src/components/home/CarStatus.tsx` (indicator), `frontend/src/components/debug/DebugPanel.tsx`, i18n files, `AGENTS.md`, `docs/bluetooth.md`
**Interfaces:**
- Consumes: `useBluetoothContext()`, `devTelephony`, `activateVoiceAssistant`.
- Behaviour:
  - Home: lucide `Smartphone` + primary phone name, bottom-right of the car card, rendered only when `mode === "service"` and a device is `primary && connected`.
  - Debug `PhonePanel`: "Voice assistant (steering button)" → `activateVoiceAssistant()`, showing `unsupported` / `no-phone` results inline; "Simulate incoming", "Simulate waiting", "Remote hang-up" → `devTelephony(...)` (shows the 404 hint "start with BLUETOOTH_DEV_TELEPHONY=1" when the route is absent).
  - `AGENTS.md`: §5.3 route tables (calls, voice-assistant, contacts, recents, favorites, dev telephony), §5.4 phone-view paragraph, §5.6 music-interruption + call-volume routing rule, §5.7 new test files, §6 env vars, §9 rows for `docs/raspberry-pi.md` and `.dsh/specs/phone-app/design.md`, §7 gotchas (PipeWire has no BVRA; telephony lives on the **session** bus; mute is local via `wpctl`). `docs/bluetooth.md`: telephony + PBAP sections and the PipeWire setup from `docs/raspberry-pi.md`.
- [ ] **Step 1:** Implement indicator + panel; update both docs.
- [ ] **Step 2: Verify** root `pnpm test`, `pnpm lint`, `pnpm typecheck`, services `build`.
- [ ] **Step 3: Verify in the app:** indicator hidden in mock mode, visible with a real/dev-connected phone; the debug buttons drive the main window's pill.
- [ ] **Step 4: Commit** `feat(phone): home phone indicator, debug phone panel and docs`
