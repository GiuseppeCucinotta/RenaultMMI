# Bluetooth source

The Bluetooth service does four jobs for one phone: it plays the phone's audio
(A2DP + AVRCP), manages the phone connection itself (discovery, pairing,
forgetting, reconnecting at start), carries hands-free calls (HFP) and reads the
phone's contacts and call history (PBAP). BlueZ is driven over the **system**
D-Bus; calls (PipeWire's Telephony API) and contacts (obexd) live on the car
user's **session** D-Bus. The renderer talks to a small HTTP/SSE API and never
sees D-Bus.

```
Phone (A2DP source / AVRCP target / HFP audio gateway / PBAP server)
  │  music + call audio ───►  PipeWire / WirePlumber (system side, mic + speakers)
  ├─ AVRCP metadata ───────►  BlueZ (system bus, org.bluez.*)
  │    └ cover art (BIP) ──►  obexd (session bus, bip-avrcp)
  ├─ HFP call control ─────►  PipeWire org.pipewire.Telephony (session bus)
  └─ contacts, call history ►  obexd PhonebookAccess1 (session bus)
                                   ▲
Electron main process spawns the bluetooth service
  └─ bluetooth-service (Node, D-Bus via dbus-next)
       └─ HTTP + SSE API on http://127.0.0.1:4200 (BLUETOOTH_PORT)
            └─ renderer consumes it via src/services/bluetooth.ts + useBluetooth / usePhonebook
```

## The state model

One device-centric state tree, published on `/api/state` and over SSE. `devices`
is the phone list and `media` always belongs to the active phone.

```jsonc
{
  "available": true,
  "adapter": { "path", "name", "address", "powered", "discoverable", "pairable", "discovering" },
  "discovering": false,
  "devices": [
    {
      "id": "/org/bluez/hci0/dev_60_06_E3_15_F2_B7",  // BlueZ object path = API id
      "address": "60:06:E3:15:F2:B7",
      "name": "Giuseppe's iPhone 15 Pro",
      "kind": "phone",            // phone | audio | computer | other
      "paired": true, "connected": true, "trusted": true, "primary": true,
      "rssi": -48, "batteryPercent": 72,
      "capabilities": { "audio": true, "remoteControl": true, "handsFree": true, "battery": true }
    }
  ],
  "pairing": { "stage", "deviceId", "deviceName", "method", "passkey", "error" },
  "media": { "deviceId", "status", "track", "positionMs", "durationMs" },
  "calls": {
    "supported": true,            // a hands-free phone (audio gateway) is present
    "capabilities": { "dtmf": true, "multiparty": true, "voiceAssistant": false, "hd": true },
    "muted": false,               // local microphone mute
    "inBandRing": false,          // the phone rings through the car itself
    "volume": 20,                 // call volume 0-30, persisted
    "activeCallId": "/org/pipewire/Telephony/ag1/call1",
    "canDial": false,
    "calls": [
      {
        "id": "/org/pipewire/Telephony/ag1/call1",   // D-Bus path: JSON bodies only
        "number": "+393331234567", "contactName": "Mario Rossi",
        "state": "active",        // incoming | waiting | dialing | alerting | active | held
        "multiparty": false, "startedAt": 1763640000000,
        "actions": ["hangup", "dtmf"]   // what the UI may offer for this call now
      }
    ],
    "voiceAssistant": { "active": false }
  },
  "phonebook": { "status": "ready", "contacts": 214, "revision": 7, "error": null },
  "reconnect": { "status": "idle", "target": null }
}
```

- `primary` marks the phone that owns `media`, the calls and the phonebook.
- `media.deviceId` is never a disconnected phone, so a stale player cannot leak
  into the UI.
- `pairing.stage` drives the prompt: `idle → pairing → awaiting-confirmation`,
  or `failed` with a machine-readable `error`. The renderer maps `error` to a
  translated message and keeps the row tappable for a retry.
- `calls[].actions` is computed by the service from one rule table
  (`telephony/model.ts`); the renderer only renders those buttons and never
  works out call rules itself.
- `phonebook` is a summary (`status`: `idle | syncing | ready | error |
  unsupported`). The lists are fetched from `/api/contacts` and `/api/recents`
  whenever `revision` changes.
- `reconnect.status` is `idle | searching | done`: `searching` (with the phone
  being tried in `target`) while start-up auto-reconnect runs, so the connect
  screen can say "Looking for <phone>…", and `done` once the round is over.

## One phone at a time

BlueZ happily keeps several phones connected at once, so "last connected wins":
when a phone connects it becomes primary and the other connected phones are
disconnected. That keeps media and calls unambiguous without a settings screen.

## Service (`services/bluetooth-service/`)

| File | Responsibility |
| --- | --- |
| `index.ts` | Entry point. |
| `service.ts` | HTTP/SSE routes; maps them onto `PhoneManager` verbs. |
| `phone.ts` | **The deep module.** Owns the published state, the primary-phone policy and the lifecycle. |
| `bluez.ts` | The only file that talks to D-Bus (ObjectManager, Adapter1, Device1, MediaPlayer1, Battery1). |
| `agent.ts` | `org.bluez.Agent1` implementation: turns BlueZ pairing prompts into events the UI answers. |
| `pairing.ts` | The pairing state machine (pair, prompts, cancel, error mapping). |
| `devices.ts` | Pure helpers: Class-of-Device classification, phone filtering, capability mapping. |
| `media.ts` | AVRCP read model for the active phone + position interpolation. |
| `artwork.ts` | Cover art downloader (OBEX `bip-avrcp` client, see below). |
| `calls.ts` | `CallManager`: call state with allowed actions, persisted call volume, local mute, `isBusy`. |
| `telephony/port.ts` | `TelephonyPort` (the hands-free hardware surface) and `CallAudioPort` (the microphone). |
| `telephony/model.ts` | Pure call rules: `allowedActions`, `canDial`, `pickActiveCallId`. Also imported by the renderer's mock. |
| `telephony/pipewire.ts` | The real `TelephonyPort`: `org.pipewire.Telephony` on the session bus, tracking the primary phone's gateway. The only telephony D-Bus file. |
| `telephony/pw-audio.ts` | Local microphone mute: finds the phone's HFP node in `pw-dump`, runs `wpctl set-mute`. |
| `telephony/fake.ts` | In-memory `TelephonyPort` for tests and `BLUETOOTH_DEV_TELEPHONY=1`. |
| `phonebook/manager.ts` | Contacts, recents and favourites of the primary phone: cache first, background sync, name resolution. |
| `phonebook/pbap.ts` | `PbapClient`: PBAP over obexd (session bus). The only obexd phonebook file. |
| `phonebook/vcard.ts`, `numbers.ts` | Pure vCard 2.1/3.0 parsing and phone-number normalisation/matching. |
| `phonebook/sync.ts`, `store.ts`, `port.ts` | When to pull (folder versions), the per-phone JSON cache, the `PhonebookPort` seam. |
| `reconnect.ts` | `AutoReconnect`: one reconnect round on the first BlueZ availability (last phone, then the other trusted phones). |
| `volume.ts` | Applies volume to the BlueZ A2DP sink. |
| `ports.ts` | Structural port types so the managers are testable with fakes. |
| `config.ts` | Configuration and defaults. |

Configuration (environment variables):

| Variable | Default | Purpose |
| --- | --- | --- |
| `BLUETOOTH_PORT` | `4200` | HTTP/SSE port, bound to 127.0.0.1. |
| `BLUETOOTH_ARTWORK_DIR` | `$TMPDIR/renault-mmi-artwork` | Cover art cache folder. |
| `BLUETOOTH_SHOW_ALL_DEVICES` | unset | `1` lists computers/headsets too, for a phone that hides its class. |
| `BLUETOOTH_PHONEBOOK_DIR` | `~/.config/renault-mmi/phonebook/` | Per-phone cache (`<ADDRESS>.json`: contacts, recents, favourites, folder version), `index.json` (last connection per phone) and `call-settings.json` (call volume). Created if missing. |
| `BLUETOOTH_DEV_TELEPHONY` | unset | `1` installs the fake telephony instead of PipeWire and mounts `POST /api/dev/telephony`. |

### API

Base URL `http://127.0.0.1:4200`. Responses are JSON; CORS is open for the
renderer. Errors are `{ "error": "..." }` with 400/404/409/501/502.

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/health` | Service health + Bluetooth details (adapter, pairable, prompt availability, paired count). |
| GET | `/api/state` | The state tree above; also the initial SSE frame. |
| GET | `/api/events` | SSE stream of state frames. |
| GET | `/api/artwork/:handle.jpg` | Downloaded cover art image. |
| POST | `/api/scan` | `{ "action": "start" \| "stop" \| "refresh" }`. `start` makes the car discoverable and pairable; the service stops the inquiry itself after 60 s. |
| POST | `/api/phone` | `{ "action": "connect" \| "disconnect" \| "forget" \| "trust" \| "untrust", "deviceId" }`. `connect` pairs when the phone is not paired yet. |
| POST | `/api/pairing` | `{ "action": "pair" \| "confirm" \| "reject" \| "cancel" \| "submit", "deviceId?", "value?" }`. `confirm`/`reject` answer the prompt on screen; `submit` carries a typed passkey/PIN. |
| POST | `/api/playback` | `{ "action": "play" \| "pause" \| "toggle" \| "next" \| "previous" \| "stop" }`. |
| POST | `/api/volume` | `{ "volume": 0-100 }` - set the A2DP sink volume. |
| POST | `/api/calls` | `{ "action", "callId?", "number?", "digits?", "volume?", "delta?" }` — see "Phone calls". Answers the state; **501** with no hands-free phone. |
| POST | `/api/voice-assistant` | `{ "action": "activate" \| "cancel" }`. 409 without a connected phone, 501 when the capability is missing. |
| GET | `/api/contacts` | `{ "revision", "contacts": [{ "key", "name", "initials", "favorite", "numbers": [{ "number", "label" }] }] }` |
| POST | `/api/contacts/sync` | Forces a full PBAP pull; answers `state.phonebook` (502 when the pull fails). |
| GET | `/api/recents` | `{ "revision", "recents": [{ "direction": "in" \| "out" \| "missed", "number", "contactKey", "name", "at" }] }`, newest first, at most 100. |
| POST | `/api/favorites` | `{ "action": "add" \| "remove", "contactKey" }`; unknown key → 404. Answers `state.phonebook`. |
| POST | `/api/dev/telephony` | **Dev only** (`BLUETOOTH_DEV_TELEPHONY=1`, 404 otherwise). `{ "action": "incoming" \| "waiting", "number", "name?" }` or `{ "action": "remote-answer" \| "remote-hangup", "callId?" }` (default: the first call). |

`GET /api/health` and `/api/state` are not activity and never wake a suspended
service; every mutating request auto-resumes first. Suspending only pauses the
music (AVRCP) and stops the inquiry. The music the suspend paused is replayed only
when the source is switched back (the `/api/settings` wake): a call, phonebook or
call-volume request that wakes the service while jukebox or CD is the source leaves
the phone paused (`onResume` receives the `ResumeReason`). While suspended, BlueZ,
the pairing agent, telephony and the phonebook stay live, so a call can always ring. The service never auto-suspends
while a call or a voice-assistant session exists (`isBusy`).

### Pairing

`pairing.ts` registers an `org.bluez.Agent1` with **KeyboardDisplay**
capability. BlueZ blocks inside the agent while a phone is being paired, so each
request stores its D-Bus reply and emits a prompt; the renderer answers it
(`confirm`/`reject`/`submit`) and the stored reply is released. An unanswered
prompt is rejected after 25 s so a lost renderer cannot wedge pairing.

Prompts map to the UI like this:

| BlueZ request | `pairing.method` | UI |
| --- | --- | --- |
| `RequestConfirmation` | `confirm` | shows the 6-digit code, Confirm/Reject |
| `DisplayPasskey` | `confirm` | shows the code being typed on the phone |
| `RequestPasskey` / `RequestPinCode` | `passkey-entry` | numeric input, submitted with `value` |
| `RequestAuthorization` / `AuthorizeService` | `confirm` | Confirm/Reject |

The prompt is the only blocking part of pairing, so **answering it immediately
stops showing it**: the state moves from `awaiting-confirmation` to `pairing`
while `Pair()` runs to completion, and then to `idle` (success) or `failed`
(with a reason). A phone that finishes the pairing by itself — the user taps
"Pair" on the handset — connects without the car answering, which also clears a
prompt that is still on screen. Rejecting or cancelling publishes `idle`/`failed`
the same way, so the modal is never left hanging on a stale prompt.

The agent needs to own no particular bus name — BlueZ keys agents off the
sender's unique name — so a system-bus policy that refuses our well-known name
(`org.renaultmmi.btagent`) only costs introspection, not pairing.

## Cover art (AVRCP 1.6)

Cover art travels out-of-band from the rest of the metadata:

1. The phone advertises a BIP OBEX port (`ObexPort`) on its media player.
2. The service opens an OBEX session to that port (target `bip-avrcp`).
3. Every track then carries an image handle (`ImgHandle`); the service pulls
   the 200x200 JPEG thumbnail for each new handle and caches it on disk.
4. The renderer loads it from `/api/artwork/:handle.jpg`. While a download is
   in flight the UI shows a spinner; when the phone provides no art it falls
   back to a generated cover (music icon).

Works on both Android (12+, may need Developer Options -> AVRCP version ->
1.6) and iOS (13+). The phone must stay connected; the OBEX session is closed
when the device disconnects.

Cache: one JPEG per handle in the artwork dir, capped at 64 files (oldest
evicted first).

## Phone calls (HFP through PipeWire)

The car is the hands-free unit (`hfp_hf`); the phone is the audio gateway.
PipeWire's native HFP backend carries the SCO audio and exposes call control as
`org.pipewire.Telephony` on the **session** bus (PipeWire ≥ 1.4).
`telephony/pipewire.ts` is the only file that speaks it:

- It tracks the `AudioGateway1` object of the **primary** phone only (by
  address) and follows it when the primary phone changes; a gateway for another
  phone is ignored.
- `Call1` objects become `calls[]`; `PropertiesChanged` keeps them current.
- A PipeWire restart or crash sends no `InterfacesRemoved`, so the adapter also
  watches `NameOwnerChanged` for `org.pipewire.Telephony`: when the owner goes
  the whole mirror is dropped (no ghost call keeps ringing, music is not held
  paused, `isBusy` clears), and a new owner's tree is read back with
  `GetManagedObjects`. A removed object path takes every object below it along,
  so a gateway's calls never outlive it.
- `calls.capabilities.hd` is true for the `msbc` / `lc3-swb` codecs.
- A missing session bus or a PipeWire without the Telephony API leaves
  `calls.supported: false`; telephony is started without being awaited, so a
  start failure — or a dead session bus that never answers — is logged and never
  stops or delays Bluetooth (pairing, music) from booting.

`CallManager` (`calls.ts`) sits on the port:

| Action | Body | Rule |
| --- | --- | --- |
| `answer`, `reject`, `hangup`, `hold-and-answer`, `release-and-answer`, `swap`, `merge` | `callId?` | Must be in that call's `actions` (409 otherwise; unknown `callId` → 404). Without `callId`: the ringing call for the answer family, the active call otherwise. `hold` / `resume` are aliases of `swap`. |
| `dtmf` | `digits` (`[0-9*#]`) | Active call only, when the phone supports DTMF. |
| `dial` | `number` (spaces stripped, `[0-9+*#]`) | Only when `canDial`: no call, or one active call on a multiparty phone. |
| `mute`, `unmute` | — | The **local** microphone (see below); 409 without a call. Reset when the last call ends. |
| `volume` | `volume` (0–30) or `delta` | Persisted in `call-settings.json`, sent to the phone as `round(v / 30 × 15)`, and re-sent to a phone that appears later. |

Limits of PipeWire ≤ 1.6.9, and how the service lives with them:

- **No voice assistant.** The Telephony API has no `BVRA` command, so
  `capabilities.voiceAssistant` is `false` and `POST /api/voice-assistant`
  answers 501; the debug panel's steering button says "not supported". A future
  adapter that supports it turns it on with no renderer change.
- **No in-band ring report.** `inBandRing` is a heuristic: an incoming call
  while the SCO transport is already active. Otherwise the renderer plays its
  own chime.
- **No microphone mute.** `telephony/pw-audio.ts` finds the phone's bluez5 HFP
  `Audio/Sink` node (the uplink, car → phone) in `pw-dump` and runs
  `wpctl set-mute`; `muted` is published only after that succeeds. When there
  is no such node yet (dialing/alerting before SCO is up) or any more (SCO
  already torn down) the port does nothing and the state is still published, so
  `CallManager` re-applies the published mute when a call starts (an unmute,
  which also clears a route mute WirePlumber may have restored) and every time
  the SCO transport comes up. `pw-dump` and `wpctl` must be on `PATH`.

Call ids are D-Bus object paths, so they always travel in a JSON body
(`{ "callId": "/org/pipewire/Telephony/ag1/call1" }`), never in a URL.

In the car, a call **interrupts the music**: the renderer's `CallCoordinator`
tells Electron main, which pauses the active jukebox/CD source and resumes it
afterwards (the bluetooth source is left to the phone), and routes volume steps
to the call volume while the call lasts. See AGENTS.md §5.6.

## Contacts and call history (PBAP)

`phonebook/pbap.ts` pulls through obexd's `PhonebookAccess1` on the session
bus. Every pull opens its own `pbap` session and removes it (and the temporary
file) in `finally`, with a 60 s budget per pull. Folders: `pb` (contacts) and
`cch` (combined call history).

- **Cache first.** When a phone becomes primary its cache
  (`$BLUETOOTH_PHONEBOOK_DIR/<ADDRESS>.json`) is published at once, then a
  background sync runs. A slow phone A can never land its result on phone B.
- **Versioned sync.** With PBAP 1.2 folder counters the contacts are pulled
  only when `DatabaseIdentifier` or `PrimaryVersionCounter` changed; a phone
  without counters is always pulled. Call history is always pulled, and again
  after every call ends.
- **Favourites are local**, per phone, keyed by the contact key (vCard `UID`
  when present), and survive a resync.
- Incoming and outgoing calls are named from the phonebook (suffix matching on
  the number) when the phone does not name them.
- A failed pull (a phone that refuses PBAP included) keeps the cache and
  reports `status: "error"` with the reason; `unsupported` means no phonebook
  source is installed at all. `POST /api/contacts/sync` forces a full pull.

The phone may ask the user to allow contact access the first time.

## Auto-reconnect

Once per service start the service tries to reconnect a phone (`reconnect.ts`),
one round only. The round begins when BlueZ is **first available** — at start if
bluetoothd is already up, otherwise on the first `changed` after it comes up —
because before that the paired-device list is empty. Only devices whose Class of
Device says **phone** are candidates; a paired headset or laptop is never paged.

1. The phone connected most recently (`index.json`) is retried every 5 s for 30 s.
2. Then every other **paired and trusted** phone, most recent first, gets an
   attempt plus retries within 10 s.
3. The round ends on the first `device-connected` from BlueZ (whoever caused
   it) or when the list runs out. A phone already connected at start means
   there is nothing to do.

`state.reconnect` is `searching` with the `target` name while it runs.

## Audio setup (PipeWire / WirePlumber)

Calls need PipeWire ≥ 1.4 with the native HFP backend in the `hfp_hf` role,
mSBC enabled, **no oFono**, an echo-cancel / noise-suppression filter on the
cabin microphone, and `obexd` running in the car user's session for PBAP. The
exact drop-in, packages and bring-up checklist are in
[`docs/raspberry-pi.md`](raspberry-pi.md) — that file is the single source for
them.

## Requirements

- **BlueZ** (>= 5.79 if you want cover art) with a working controller.
- For cover art: `bluetoothd --experimental` (publishes `ObexPort`) **and** a
  running `obexd` (packaged separately on some distros, e.g. `bluez-obex`).
- `pactl` (PulseAudio or pipewire-pulse) for the A2DP sink volume.
- For calls: PipeWire ≥ 1.4 with the Telephony API, plus `pw-dump` and `wpctl`
  on `PATH` (microphone mute). For contacts: `obexd` (PBAP).
- The service must be able to use the **system** D-Bus (BlueZ) **and** the car
  user's **session** D-Bus (PipeWire telephony, obexd). If it runs as a
  non-root user, make sure the system bus policy allows talking to `org.bluez`
  and registering an agent; started outside the user session it still pairs
  and plays music but reports `calls.supported: false`.

Without a controller the service still starts and `/api/health` reports
`adapterPowered: false` / `visibleDevices: 0`; the UI shows "Bluetooth is turned
off on this system" instead of an empty list.

## Testing without hardware

- `pnpm --filter @renault-mmi/services test` runs the unit suites: device classification/filtering, the pairing
  state machine and error mapping, the primary-phone policy, state mapping,
  calls, the PipeWire adapter, PBAP, the phonebook, auto-reconnect and the
  service routes. They use `services/test/fake-bluez.ts` (a structural fake of
  `BlueZClient`), `telephony/fake.ts` and scripted buses, so no D-Bus and no
  phone are needed. Every test harness passes `telephony: null` (or a fake),
  `phonebookPort: null` and `autoReconnect: false`.
- **Calls without a phone:** start the service with `BLUETOOTH_DEV_TELEPHONY=1`
  and drive the phone's side from the debug window's **Phone** panel
  (Ctrl+Shift+D): simulate incoming / waiting, remote answer, remote hang-up.
  The main window follows over SSE. In a plain browser (no service) the same
  panel drives the renderer's mock calls instead.
- `node frontend/scripts/fake-bluetooth-service.mjs [port]` (from the repo root) serves a fake state (and
  SSE) for UI work, including a pairing prompt that resolves after a delay.
  Point the renderer at it with `VITE_BLUETOOTH_BASE_URL`:

  | Env | Effect |
  | --- | --- |
  | `NOPHONE=1` | start disconnected, so the connect screen is shown |
  | `PAIR_DELAY_MS=5000` | keep `pairing` running that long, to see the progress state |
  | `LOG_REQUESTS=1` | log every request the renderer makes |

  To view it in a browser without Electron, run Vite with a config that skips
  the electron plugin and proxies `/api` to the fake service (a browser blocks
  cross-origin calls to loopback).
