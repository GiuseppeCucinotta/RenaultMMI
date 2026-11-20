# Phone app — design

Status: draft for approval · 2026-11-20 · source requirements: `spec.md` in this folder.

Items marked **(call)** are decisions made while writing this design, not ones the owner has
taken. They can be overridden.

---

## 1. Intent

The car's phone integration has to cover what a factory head unit does: take and make hands-free
calls, handle more than one call at a time, give quick access to contacts and recent calls,
reconnect to the driver's phone without being asked, and trigger the phone's voice assistant from a
(future) steering-wheel button. Today the phone screen is a placeholder and `POST /api/calls`
answers 501.

The overriding architectural rule from the owner: **simple interface, deep module.** The renderer
talks to one small, stable contract. Swapping the telephony stack (PipeWire ↔ oFono), changing the
contact-sync strategy or the reconnect policy must never change how the frontend talks to the
phone.

## 2. Goals

1. **Calls (HFP).** Incoming calls (answer / reject), outgoing calls (from a contact, a recent call
   or the keypad), hang up, mute the microphone, a call volume of its own.
2. **Multiple calls.** Call waiting, hold, swap, and merge into a conference.
3. **Keypad.** Dial a number when idle; send DTMF tones during a call.
4. **Contacts.** Downloaded from the phone on connect, cached per phone. Search with an on-screen
   keyboard, recent calls, favorites.
5. **Auto-reconnect** at system start: the last connected phone, then the other paired phones if it
   is not found within 30 s.
6. **Voice assistant** trigger behind one entry point. Driven for now by a virtual button in the
   debug panel; a steering-wheel adapter will call the same entry point later.
7. **A full redesign of the phone app**, plus a global call pill and a phone-status indicator on
   Home.
8. **Wideband speech** (mSBC, 16 kHz) whenever the phone supports it.

## 3. Non-goals

- SMS / messages. The placeholder card goes away and nothing replaces it in this round.
- An oFono adapter. The port is designed so that one can be added, but only the PipeWire adapter
  is built now (see §5).
- Noise reduction and echo cancellation in code. They are PipeWire filter configuration and
  are documented in `docs/bluetooth.md`; the services do not touch them.
- Contact photos **(call)**: the list uses initials avatars. Photos make the PBAP download many
  times larger and are not needed to find someone.
- Editing contacts on the phone. The phonebook is read-only; only favorites are local and writable.
- The steering-wheel adapter itself.

## 4. Anti-goals (would be a failure even if everything "works")

- The renderer branching on which telephony backend is installed, or on what the phone supports,
  by anything other than the capability flags in the state.
- A silent failure: a call action that does nothing. Every action either takes effect or returns an
  error that the UI shows.
- Touching system/master volume. Call volume and entertainment volume are separate, and neither one
  is the system volume (AGENTS.md §5.6).
- Music that keeps playing over a call, or does not come back afterwards.
- Any list that cannot be scrolled with a finger, any `wheel`/`auxclick` handler, any hand-rolled
  drag-to-scroll (AGENTS.md §5.6).
- Ringing that the driver cannot hear (see §6.4, ringtone fallback).

## 5. Approaches considered

Linux has no HFP stack in BlueZ itself: call control needs a telephony daemon, and audio over SCO
needs the sound server.

| | Approach | Trade-off |
|---|---|---|
| **A (picked)** | One call model in the bluetooth service over a small `TelephonyPort`; a **PipeWire adapter** (`org.pipewire.Telephony`, PipeWire ≥ 1.4) first, an oFono adapter later only if needed. Features an adapter lacks are reported as capability flags, so the UI hides those buttons. | A bit more structure today; immune to finding a missing feature halfway through. |
| B | oFono only (`bluez5.hfphsp-backend = ofono`). | Every feature is guaranteed by its API, but adds a daemon permanently and is known to hide PipeWire's HFP profiles when misconfigured. |
| C | PipeWire only, no port. | Least code, but DTMF and voice-recognition support in the PipeWire API are not confirmed; a gap would force a rework. |
| — | Talk HFP AT commands ourselves over an RFCOMM `Profile1`. | Rejected: SCO audio would still need PipeWire, and it duplicates a solved problem. |

The owner picked **A**.

**Target platform:** the Pi does not exist yet and will be built to `docs/raspberry-pi.md`
(Trixie-based Raspberry Pi OS, PipeWire ≥ 1.4, native HFP backend, no oFono). The PipeWire adapter
is therefore the first and only adapter in this round. Development and manual testing happen on a
desktop Linux with PipeWire ≥ 1.4 (the owner's machine runs 1.6.9) or against the dev fake (§6.8).

## 6. Backend (`services/bluetooth-service/`)

Everything stays in the bluetooth service: it already owns the phone, the pairing agent, obexd and
the "one phone at a time" rule, and the frontend already reaches it. No new service.

### 6.1 Module layout

```
bluetooth-service/
  calls.ts                 CallManager — the deep module for calls (state, rules, volume)
  telephony/
    port.ts                TelephonyPort + TelephonyEvent + TelephonyCapabilities
    model.ts               pure: port events → BluetoothCall[] + per-call allowed actions
    pipewire.ts            org.pipewire.Telephony adapter (session bus, dbus-next)
    fake.ts                scripted telephony: dev simulator + test double
  phonebook/
    port.ts                PhonebookPort (pull size/versions, pull contacts, pull call history)
    pbap.ts                obexd org.bluez.obex.PhonebookAccess1 client
    vcard.ts               pure vCard 2.1/3.0 parser → Contact / CallRecord
    numbers.ts             pure number normalisation + matching
    sync.ts                sync policy (§6.5)
    store.ts               per-phone cache + favorites (atomic JSON, like settings/store.ts)
    manager.ts             PhonebookManager — lists, search index, sync status
  reconnect.ts             AutoReconnect policy (injected clock + BlueZ port)
  voice.ts                 VoiceAssistant — thin, delegates to the telephony port
```

All D-Bus access stays in adapter files (`bluez.ts`, `pipewire.ts`, `pbap.ts`); every policy module
takes ports, so the suite runs with no bus (AGENTS.md §7, "service handlers must stay injectable").
The PipeWire adapter needs the **session** bus (PipeWire runs in the user session) and is built
through an injected bus factory, which is `() => null` in tests, the same pattern as
`ArtworkService`.

### 6.2 `TelephonyPort`

oFono-shaped, because both candidate backends are:

- events: `call-added`, `call-changed`, `call-removed`, `capabilities-changed`, `available-changed`
- reads: `isAvailable()`, `capabilities()`, `calls()`
- verbs: `dial(number)`, `answer(callId)`, `hangup(callId)`, `hangupAll()`,
  `holdAndAnswer()`, `releaseAndAnswer()`, `swap()`, `merge()`, `sendTones(digits)`,
  `setMuted(bool)`, `setSpeakerVolume(0..15)`, `setVoiceRecognition(bool)`
- `capabilities()` → `{ dtmf, multiparty, voiceRecognition, speakerVolume, codec }`; `codec` is
  `"msbc" | "cvsd" | null`.

A verb the adapter cannot perform throws a typed `UnsupportedError`, which the route turns into an
HTTP 501. The capability flag is what keeps the UI from ever sending that verb in normal use.

**Verified PipeWire API** (introspected on PipeWire 1.6.9, session bus, `org.pipewire.Telephony`):
`/org/pipewire/Telephony` (ObjectManager) → one `/…/agN` per phone with
`org.pipewire.Telephony.AudioGateway1` (`Dial(s)`, `HangupAll`, `HoldAndAnswer`, `ReleaseAndAnswer`,
`ReleaseAndSwap`, `SwapCalls`, `CreateMultiparty`, `SendTones(s)`; properties `Address`,
`SpeakerVolume: y`, `MicrophoneVolume: y`) and `…AudioGatewayTransport1` (`State: s`, `Codec: y`,
`Activate()`) → one `/…/agN/callN` per call with `org.pipewire.Telephony.Call1` (`Answer`, `Hangup`;
`LineIdentification`, `Name`, `Multiparty`, `State` ∈ oFono's set: incoming, waiting, dialing,
alerting, active, held, disconnected). Consequences for the PipeWire adapter:

- `speakerVolume`: **yes** (`SpeakerVolume`, HFP 0–15).
- `dtmf`, `multiparty`: **yes**.
- `codec`: from `Codec` (1 = CVSD, 2 = mSBC, 3 = LC3-SWB; ≥ 2 → `hd`).
- **Mute:** no HFP mute in the API. Mute is done locally: the adapter mutes the PipeWire node that
  carries the cabin microphone to the phone (found by device address in `pw-dump`, toggled with
  `wpctl set-mute`), behind an injected `CallAudioPort`. Mute therefore never depends on the phone.
- **Voice recognition: not supported** (no `BVRA` anywhere in the plugin). `voiceRecognition` is
  `false` with this adapter; see §6.7.
- **In-band ringing: not reported.** See §6.4 for the heuristic.

### 6.3 Call state (renderer contract)

The reserved `calls` slice of `BluetoothState` grows. This is the one deliberate breaking change,
made now so that later backend changes never need another one. `recentNumbers` is removed (replaced
by the phonebook's call history); its only readers are the type and the mock.

```ts
interface BluetoothCalls {
  supported: boolean;                    // a telephony adapter is up for the primary phone
  capabilities: { dtmf: boolean; multiparty: boolean; voiceAssistant: boolean; hd: boolean };
  muted: boolean;
  inBandRing: boolean;                   // the phone rings through the car; false → local chime
  volume: number;                        // 0..30, call volume (separate from entertainment)
  activeCallId: string | null;
  canDial: boolean;                      // no call, or one active call + multiparty ("Add call")
  calls: BluetoothCall[];
  voiceAssistant: { active: boolean };
}

interface BluetoothCall {
  id: string;
  number: string | null;
  contactName: string | null;            // resolved from the phonebook cache
  state: "incoming" | "waiting" | "dialing" | "alerting" | "active" | "held";
  multiparty: boolean;                   // part of the merged conference
  startedAt: number | null;              // epoch ms when it became active, for the timer
  actions: CallAction[];                 // what the UI may offer for this call, right now
}
```

**`actions` is the core of the contract.** `model.ts` derives it from the call list and the
capabilities: e.g. a `waiting` call gets `hold-and-answer`, `release-and-answer` and `reject`; two
calls, one held, give the active one `swap` and (if `multiparty`) `merge`. The renderer only renders
buttons for the actions present. It never works out multi-call rules itself.

### 6.4 Call behaviour

- **Routes** (all through `POST /api/calls`, body `{ action, callId?, number?, digits?, volume? }`):
  `dial`, `answer`, `reject`, `hangup`, `hold-and-answer`, `release-and-answer`, `swap`, `merge`,
  `mute`, `unmute`, `dtmf`, `volume`. `hold` / `resume` stay valid aliases of `swap` when one call
  is up **(call)**. Validation errors throw `HttpError(400)`.
- **Contact names** on calls: the number is normalised (`numbers.ts`: strip spaces and punctuation,
  `00` → `+`, compare on the last 9 significant digits **(call)**) and looked up in the primary
  phone's cache.
- **Call volume** 0–30, default 20 **(call)**, persisted per service (a small JSON next to the
  phonebook cache). It is mapped to the HFP speaker gain (`setSpeakerVolume`, 0–15) when the
  adapter supports it; otherwise it is applied to the PipeWire node that carries the call audio,
  never to the default sink or the master volume.
- **Mute** is a local microphone mute through `CallAudioPort` (see §6.2); it resets to unmuted
  when the last call ends.
- **Ringtone:** the phone's own, carried by HFP in-band ringing. If the phone does not use in-band
  ringing (some Androids don't), the renderer plays a short local fallback chime while a call is
  `incoming`, so that a call can never ring silently (owner-approved). PipeWire does not report
  in-band ringing, so the service derives `calls.inBandRing` from the transport: it is `true` while
  a call is `incoming` **and** the SCO transport `State` is active (the phone is sending ring audio).
  The renderer plays the chime while a call is incoming and `inBandRing` is false, and stops it the
  moment `inBandRing` turns true, so the driver never hears two ringtones.
- **Volume input during a call.** While a call exists, the volume input adjusts the **call** volume,
  not the entertainment volume. Electron main is the router: it already knows a call is in progress
  (the interruption flag below), so a volume step arriving over IPC goes to the bluetooth service's
  `POST /api/calls { action: "volume" }` instead of the entertainment controller. A future
  steering-wheel adapter therefore needs no knowledge of calls.
- **Music.** While any call exists (including `dialing` and a voice-assistant session), the active
  entertainment source is paused; when the last call ends it resumes **only if it was playing
  before**. This lives in Electron main's `EntertainmentVolumeController` as
  `setInterrupted(reason, on)`: it POSTs `pause`/`play` to the active source's `/api/playback`.
  The `bluetooth` source is skipped, because the phone pauses and resumes its own A2DP stream
  around a call. **(call)** The trigger is the main window's renderer, which sees the call state
  over SSE and invokes a new `entertainment:set-interrupted` IPC. Main itself has no `EventSource`
  (AGENTS.md §7), and the call is idempotent, so a renderer reload mid-call is harmless.
- **Suspend.** `isBusy()` is true while any call or voice session exists, so the bluetooth service
  never auto-suspends during a call. Telephony, like BlueZ and the agent, stays live while
  suspended, so an incoming call always gets through.

### 6.5 Contacts and call history (PBAP via obexd)

obexd is already required for cover art. The PBAP client uses `org.bluez.obex.Client1.CreateSession`
with target `pbap`, then `PhonebookAccess1.Select("int", "pb")` / `PullAll` for contacts and
`Select("int", "cch")` for combined call history.

**Sync policy** (the answer to the spec's "check the number of contacts" idea; a count alone misses
edits and same-count swaps):

1. On connect, the cached contacts and recents for that phone are published **immediately**.
2. If the phone exposes PBAP 1.2 folder versions (`DatabaseIdentifier` + `PrimaryCounter`) and they
   match the cached ones, contacts are not downloaded.
3. Otherwise contacts are pulled in full in the background and replace the cache atomically.
4. Call history is always pulled (it is small, and it changes with every call) and again after every
   call ends **(call)**.
5. A failed or refused pull (the phone shows a "share contacts?" prompt; iOS needs *Sync contacts*
   enabled) keeps the cache and sets `status: "error"` with a reason. The UI offers a retry.

**Cache:** one JSON per phone address under `BLUETOOTH_PHONEBOOK_DIR` (default
`~/.config/renault-mmi/phonebook/`), written atomically like `settings/store.ts`. The directory is
created by the store (the `TripStore` lesson in AGENTS.md §7). **Favorites** are local, per phone,
stored in the same file, and keyed by a stable contact key: the vCard `UID` when present, else
normalised name + first number **(call)**.

**State** carries only a summary, so SSE frames stay small:
`phonebook: { status: "idle" | "syncing" | "ready" | "error" | "unsupported", contacts: number, revision: number, error: string | null }`.
The lists are fetched on demand whenever `revision` changes:

| Route | Returns |
|---|---|
| `GET /api/contacts` | `{ revision, contacts: Contact[] }`, sorted by display name, locale-aware |
| `GET /api/recents` | `{ revision, recents: CallRecord[] }`, newest first, capped at 100 **(call)** |
| `POST /api/favorites` | `{ action: "add" \| "remove", contactKey }` |
| `POST /api/contacts/sync` | forces a full pull |

`Contact = { key, name, initials, favorite, numbers: { number, label }[] }`;
`CallRecord = { direction: "in" | "out" | "missed", number, contactKey | null, name | null, at }`.
Search runs in the renderer over the fetched list, through a pure, tested `searchContacts(list, q)`:
case- and accent-insensitive, matching any word prefix of the name and any digit substring of a
number. A few thousand contacts filter in well under a frame.

### 6.6 Auto-reconnect

`reconnect.ts`, started once when the service starts:

1. Order the paired, trusted phones by last connection. The service records `lastConnectedAt` per
   address in the phonebook store's index, because BlueZ does not expose it.
2. Try the most recent phone for **30 s** (repeated `Connect` attempts, ~5 s apart **(call)**).
3. If it is not connected by then, try the other paired phones in recency order, one attempt
   window each (10 s **(call)**), and stop at the first success.
4. Stop at once if any phone connects by other means (a trusted phone connecting on its own, or
   the user picking one). Never fight the user.
5. Exactly one round **(call)**: if nothing is found, stop; trusted phones can still connect by
   themselves later.

It is exposed in state as `reconnect: { status: "idle" | "searching" | "done", target: string | null }`
so the phone screen can say "Looking for <phone>…".

### 6.7 Voice assistant

`POST /api/voice-assistant { action: "activate" | "cancel" }` → `setVoiceRecognition` (HFP `BVRA`).
It is a plain HTTP route so any future adapter (Electron main, a CAN consumer) can call it without
knowing the renderer. It returns 501 when the capability is missing, and 409 when no phone is
connected. `calls.voiceAssistant.active` follows what the phone reports.

**With PipeWire (this round) the capability is `false`** (owner-approved, option 1): the entry
point, the route, the debug "steering button" and the state all exist and work end to end against
the dev fake, while on real hardware the button reports "not supported" (a short toast) instead of
doing nothing. A future adapter that supports `BVRA` (a newer PipeWire, or oFono) turns it on with
no frontend change.

### 6.8 Dev and debug

- `BLUETOOTH_DEV_TELEPHONY=1` installs `telephony/fake.ts` instead of the PipeWire adapter and mounts
  `POST /api/dev/telephony` (`incoming`, `waiting`, `remote-answer`, `remote-hangup`), the same
  pattern as the trip service's dev route; it answers 404 otherwise.
- The browser mock (`src/data/bluetooth.mock.ts`) gains a scripted call model, sample contacts and
  recents, so the whole app works in a plain browser.
- **Debug panel → new "Phone" panel:** a virtual steering button ("Voice assistant") that calls the
  same entry point the real button will, plus simulate-incoming / simulate-waiting / remote-hangup
  buttons that drive the dev route.

### 6.9 Audio configuration (docs, not code)

`docs/bluetooth.md` gains a section on the PipeWire/WirePlumber setup: native HFP backend with the
`hfp_hf` role, mSBC enabled (`bluez5.enable-msbc`), the Telephony API requirement (PipeWire ≥ 1.4),
an echo-cancel / noise-suppression filter for the microphone, and the obexd PBAP requirement.

## 7. Frontend

### 7.1 Call pill (global)

A new `CallPill`, mounted in `App.tsx` next to `VolumeIndicator`: same position (bottom centre),
same visual language (rounded-2xl, `warm-950/85`, blur, spring in/out).

- **Hidden while the phone app is the active view**; it reappears when the user leaves the app
  (owner's decision). The rule is a pure, tested `shouldShowCallPill(view, calls)`.
- **Merged with the volume pill** (owner-approved). While a call exists the separate
  `VolumeIndicator` never shows. A call-volume change briefly (~2 s) turns the call pill's controls
  area into a volume bar labelled "Call", then the controls return. Inside the phone app, where
  the pill is hidden, the in-call screen's volume slider moves instead, with no pop-up.
- Variants, chosen from the call list:

```
incoming   ┌────────────────────────────────────────────────────────────┐
           │ (MR)  Mario Rossi            +39 333 …     [ ✕ ]   [ ✆ ]   │
           └────────────────────────────────────────────────────────────┘
active     ┌────────────────────────────────────────────────────────────┐
           │ (MR)  Mario Rossi  03:12  HD    [ 🎤 ]  [ ⌗ ]   [ ✕ end ]  │
           └────────────────────────────────────────────────────────────┘
keypad     same pill grown upwards with a 3×4 DTMF grid (⌗ toggles it)
waiting    active row + "Luca B. is calling"  [hold & answer] [end & answer] [✕]
volume     │ (MR) Mario Rossi  03:12 HD    🔊 Call ━━━━━●━━ 18 │   (≈2 s, then back)
```

- Tapping the pill body opens the phone app (and so hides the pill).
- Reject/end uses a red accent, the only non-amber colour in the pill **(call)**. It is the one
  place where a wrong colour costs more than breaking the monochrome palette.

### 7.2 Home phone indicator

A small placeholder icon (lucide `Smartphone` + the phone's alias) in the **bottom-right corner of
the car card** (`CarStatus`). It is rendered **only** when the bluetooth hook is in `service` mode
and a primary phone is connected; it never shows in mock mode. Final artwork comes later.

### 7.3 Phone app redesign

`PhoneView` keeps its two top-level states and gains a third:

1. **No phone connected:** the existing connect screen (hero + `DeviceListCard` + `PairingModal`),
   plus a "Looking for <phone>…" line while auto-reconnect is searching.
2. **Connected, no call:** the new main screen.
3. **In a call:** the in-call screen replaces the main screen for as long as a call exists.

**Layout: everything visible at once, no in-app menu** (owner-approved, chosen over a top tab bar and
over a tiles-then-section flow). The panel is very wide and short, so a tab bar would spend scarce
height to hide sections the width can show. The columns run from fastest to slowest access:
favorites (one tap, no reading), recents (one tap), contacts (scroll or search). This follows the
Android Automotive dialer's sections and its two-level rule (list → contact detail), which keeps
every task within a short glance.

```
connected, no call
┌──────────────────────┬─────────────────────┬──────────────────────────┬─────────────┐
│ FAVORITES            │ RECENTS             │ [🔍 Search contacts    ] │ Pixel 8     │
│ ┌────┐┌────┐┌────┐   │ ↙ Anna B.     10:42 │ ── A ──────────────────  │ ▂▄▆ 82% HD  │
│ │ AB ││ MR ││ LB │   │ ↗ Mario R.    09:15 │ (AB) Anna Bianchi        │             │
│ └────┘└────┘└────┘   │ ✕ +39 333…   ieri  │ (AC) Andrea Conti        │ [ ⌗ Keypad ]│
│ ┌────┐┌────┐┌────┐   │ ↙ Luca B.     ieri  │ ── B ──────────────────  │             │
│ │ GV ││ PS ││ +  │   │  … (scroll)         │  … (scroll)              │ [ Devices ] │
└──────────────────────┴─────────────────────┴──────────────────────────┴─────────────┘

keypad     slides in from the right over the Recents + Contacts columns; ✕ or a call closes it
search     the Contacts column widens over Recents and an on-screen keyboard
           (`ui/virtual-keyboard.tsx`, QWERTY + a 123 toggle, large keys) opens under it;
           results filter as the user types
detail     a multi-number contact opens its numbers in the same column, with ★ and a back arrow
```

in a call
┌──────────────┬──────────────────────────────────────────────┬─────────────────────┐
│ (MR)         │   Mario Rossi                                │  Call volume        │
│ Mario Rossi  │   +39 333 123 4567       03:12   HD          │  ━━━━━━━●━━━  20    │
│ 03:12 active │                                              │                     │
│ (LB)         │   [ 🎤 Mute ] [ ⌗ Keypad ] [ ⇄ Swap ]        │                     │
│ Luca B. held │   [ ⊕ Merge ] [ + Add call ]                 │   [  ✕  End call ]  │
└──────────────┴──────────────────────────────────────────────┴─────────────────────┘
left column = the call list (multi-call), buttons = exactly the call's `actions`
```

- **Tapping a contact** with one number dials it. With several numbers, the contact's numbers open
  in the Contacts column and tapping one dials it (owner-approved): calling the wrong number of a
  multi-number contact is worse than one extra tap.
- **Recents:** direction icon (in / out / missed, missed in red **(call)**), name or number, relative
  time; tapping redials.
- **Favorites:** a grid of large tiles (initials + name), scrollable when there are more than fit;
  tapping dials the contact's first number **(call)**. The last tile is "+", which opens search to
  pick a contact; a contact is starred or unstarred from its detail. With no favorites the column
  shows a short hint and the "+" tile.
- **Keypad:** a large 3×4 dial pad with a number display, backspace and a call button; during a call
  the same component sends DTMF (shared with the pill). Typing digits also shows the matching
  contact when the number is unique, as the Android Automotive dialer does **(call)**.
- **Status column:** the phone's summary (alias, battery, signal, HD when wideband), the Keypad
  button, and a "Devices" button that opens the device list (switch phone / disconnect / forget,
  reusing `DeviceListCard`).
- **Empty / loading states:** while the first contact sync runs and no cache exists, Contacts and
  Recents show a syncing line; a sync error shows the reason and a retry button.
- **Components:** reuse `ui/card`, `ui/button`, `ui/slider` (call volume) and `useDragToScroll` on
  every list. New primitives: `ui/virtual-keyboard.tsx`,
  `phone/DialPad.tsx` (pill + app), `phone/ContactAvatar.tsx`, `phone/CallControls.tsx` (renders
  `actions`).
- **Data:** a `usePhonebook()` hook fetches `/api/contacts` and `/api/recents` when
  `phonebook.revision` changes (mock fallback like the other hooks); calls come from `useBluetooth()`.
  New client calls go in `src/services/bluetooth.ts`.
- All strings go in `en.ts` + `it.ts`. Keyboard convenience: arrows and Enter work inside lists and
  on the dial pad; no wheel handling anywhere.

## 8. Constraints

- Touch-first 1920×480 panel; every overflowing list follows AGENTS.md §5.6 exactly.
- Amber palette and Chakra Petch (`DESIGN.md`), apart from one red accent used only for reject/end
  (§7.1) and missed calls (§7.3).
- `docs/raspberry-pi.md` is the target-platform contract; `AGENTS.md` §9 gains a row for it.
- Strict TS, `noUnused*`, lint `--max-warnings 0`; native `node:test` only, ports `0` in tests.
- No new runtime dependencies are expected (dbus-next already handles both buses; vCard parsing is
  small enough to write and test).
- `AGENTS.md` and `docs/bluetooth.md` are updated in the same change: routes, state, env vars
  (`BLUETOOTH_PHONEBOOK_DIR`, `BLUETOOTH_DEV_TELEPHONY`), the music-interruption rule, and the
  PipeWire requirement.

## 9. Testing

Service suites with `FakeBluez` / `FakeTelephony` / a fake phonebook port:

- `model.ts`: the action matrix (incoming, waiting, held + active, merged, capability gating).
- `CallManager` over HTTP: every action, 400/409/501 mapping, volume persistence, `isBusy` during
  calls, telephony live while suspended.
- `vcard.ts` (2.1 quoted-printable + 3.0, multi-number, missing names), `numbers.ts` matching.
- `sync.ts`: cache first, version match skips the pull, version mismatch / no versions pulls,
  a failed pull keeps the cache.
- `reconnect.ts`: the 30 s window, fallback order, early stop when a phone connects on its own,
  single round.
- Renderer: `searchContacts`, `shouldShowCallPill`, the interruption rule in
  `EntertainmentVolumeController` (pause/resume only if it was playing, bluetooth skipped,
  idempotent).

## 10. Decisions log

Owner decisions: approach A; outgoing calls from contacts and keypad; pill hidden inside the phone
app; music paused during calls and resumed only if it was playing; separate call volume; the phone's
ringtone with a local fallback chime; contacts with several numbers open their numbers first; no
contact photos; local favorites; red for reject/end; bluetooth source not paused by the car;
single-round auto-reconnect; no SMS; volume pill merged into the call pill (volume input drives call
volume during a call); the column layout of §7.3; the Pi built to `docs/raspberry-pi.md`.

## 11. Left to the builder

Exact component composition and styling within the sketches above; vCard edge cases beyond the
tested ones; D-Bus method details of `org.pipewire.Telephony` (verify against the PipeWire source
for the installed version); retry/backoff constants not fixed above; the phasing order inside the
implementation plan (suggested: telephony port + model + CallManager → pill + in-call screen →
phonebook → app redesign → reconnect + voice assistant + debug panel).
