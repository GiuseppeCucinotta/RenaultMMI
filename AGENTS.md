# RenaultMMI — Agent Guide

A pnpm workspace with three areas: a **C CAN decoder** (`can-decoder/`), the **Node.js service backends** (`services/`), and an **Electron + React infotainment UI** (`frontend/`).
Target hardware: Raspberry Pi 5 driving a Waveshare 8.8" **1920×480 portrait** display.

> **How to use this file:** skim §1–§3 for orientation, then jump to the section for the code you touch.
> Deep dives live in `docs/` — see §9.

---

## 1. Quick reference

| Goal | Command |
| --- | --- |
| Install (both workspaces) | `pnpm install` (repo root) |
| Build CAN decoder | `cd can-decoder && make` |
| Run CAN decoder | `cd can-decoder && ./can-decoder` (needs `vcan0`, see §4) |
| Build service bundles | `pnpm --filter @renault-mmi/services build` → `services/dist/<name>/index.js` |
| Dev app (services watch + renderer + Electron) | `pnpm dev` (repo root) |
| Typecheck + bundle + package | `pnpm --filter modus-infotainment build` |
| Lint | `pnpm lint` |
| Run all tests | `pnpm test` (native `node:test`, ~1.5s) |
| Run one workspace's tests | `pnpm --filter @renault-mmi/services test` / `pnpm --filter modus-infotainment test` |
| Run a TS script | `pnpm --filter modus-infotainment exec tsx <file>` (or `--filter @renault-mmi/services`) |
| Debug a service standalone | `pnpm --filter @renault-mmi/services bluetooth:debug` / `cd:debug` (jukebox has no script) |

**Definition of done.** For `frontend/` changes: `pnpm --filter modus-infotainment test`, `pnpm lint` *and* `pnpm --filter modus-infotainment typecheck` all pass. For `services/` changes: `pnpm --filter @renault-mmi/services test`, `pnpm --filter @renault-mmi/services typecheck` and `pnpm --filter @renault-mmi/services build` all pass. `tsc` runs with `strict` + `noUnusedLocals` + `noUnusedParameters`; lint is `--max-warnings 0`.

**Tests:** service suites live in `services/test/*.test.ts`, renderer/electron suites in `frontend/test/*.test.ts`, both on the native `node:test` runner (see §5.7). The CAN decoder has no tests at all.

---

## 2. Repo map

```
can-decoder/                C daemon — CAN bus in, UDP out (see §4)
tools/car-model/            builds the owner's Grand Modus model (README there): build.py → glb + generated manifest.ts
services/                   Node backends — built to services/dist, spawned by Electron
  package.json              @renault-mmi/services: service deps + build/watch/test scripts
  scripts/build.mjs         bundles the five services with vite-plugin-electron's build()
  tsconfig.json             strict, includes shared + the five services + test
  jukebox-service/          standalone Node service :4100 — mpv + music library
    service.ts              JukeboxService extends BaseMediaService (HTTP + routes)
    player.ts               mpv wrapper + suspend/resume snapshot
  bluetooth-service/        standalone Node service :4200 — BlueZ over D-Bus
    service.ts              BluetoothService extends BaseMediaService (routes only)
    phone.ts                PhoneManager: state + primary-phone policy (the deep module)
    bluez.ts agent.ts       D-Bus client / Agent1 pairing prompts
    pairing.ts devices.ts   pairing state machine / CoD classification + filter
    media.ts calls.ts       active-phone AVRCP read model / CallManager (calls, call volume, mute)
    telephony/              port.ts (TelephonyPort) · model.ts (pure action rules, also imported by
                            the renderer's mock) · pipewire.ts (org.pipewire.Telephony, session bus)
                            · pw-audio.ts (local mic mute via pw-dump/wpctl) · fake.ts (dev/tests)
    phonebook/              port.ts · pbap.ts (obexd PBAP, session bus) · vcard.ts numbers.ts (pure
                            parsing) · sync.ts (version check) · store.ts (per-phone JSON cache)
                            · manager.ts (contacts, recents, favorites)
    reconnect.ts            auto-reconnect on first BlueZ availability: last phone, then other trusted phones
    artwork.ts volume.ts ports.ts
  cd-service/               standalone Node service :4300 — optical drive + mpv
    service.ts              CdService extends BaseMediaService (drive orchestration)
    drive.ts                udev-event drive monitor
    disc.ts player.ts       disc identification / mpv wrapper
  settings-service/         standalone Node service :4400 — settings schema + JSON store
    service.ts              SettingsService extends BaseMediaService (routes only)
    registry.ts             CATEGORY_ORDER + schema validation (cross-category refs throw)
    fields.ts store.ts      field normalisation / per-category JSON persistence
    categories/*.ts         one CategoryDef per macrocategory — add a setting here only
  trip-service/             standalone Node service :4500 — trips, fuel, trajectories (SQLite)
    service.ts routes.ts    TripService + the HTTP surface (thin; no arithmetic)
    ports.ts                TelemetrySource / LocationSource / SettingsPort — the whole
                            hardware surface; no CAN and no GPS adapter exists yet
    trip/engine.ts          ingestion + the segmentation state machine
    trip/{consumption,cost,buckets,trajectory}.ts   pure calculation modules
    query.ts                the read model: windows, trends, buckets, trip lists, map payload
    store/{schema,store}.ts node:sqlite DDL + migrations, TripWriter, the read model
    telemetry/simulator.ts  deterministic dev drive generator (dev-only)
    maintenance/            the car's services and deadlines: model.ts (pure — the catalogue of kinds, where an
                            item stands, what "done" does; also imported by the renderer's mock) · store.ts
                            (two tables in the trip database, + the odometer) · routes.ts
  shared/                   imported by services + (types) the renderer
    service-http.ts         HTTP helpers, SSE hub + **BaseMediaService**
    logger.ts               createLogger(scope) — the one service logger
    mpv.ts                  MpvLike / MpvFactory — the injectable mpv contract
    jukebox-types.ts        library/playback types
    system-info.ts          SystemInfo type (debug panel)
  test/                     service node:test suites + doubles (see §5.7)
frontend/
  electron/                 Electron main process
    main.ts                 windows + ALL IPC handlers + service lifecycle
    preload.ts              contextBridge surface exposed to the renderer
    entertainment-audio.ts  EntertainmentVolumeController (0–30)
    udp-probe.ts            the only UDP listener (debug window only)
  src/                      React renderer
    main.tsx                renders provider stack → <App/>
    App.tsx                 view switch + directional route transition boundary + #/debug branch + hash routing
    components/
      home/ media-view/ views/ Navbar.tsx Background.tsx VolumeIndicator.tsx OsdVolumeBar.tsx
      phone/                CallPill + CallCoordinator (global, in App) · ContactAvatar · DialPad
      views/phone/          phone app: PhoneHome columns, InCallScreen, overlays, connect screen
      views/car/            Car app: CarView shell + CarRail (status + sections) + CarStage (the live model) + sections/ (the list and one panel each)
      debug/                DebugPanel + Resources/Udp/Volume/Language/MediaFeed/Phone/Vehicle/About
      settings/             SettingsView + category rail + field controls
      wireframe/            ModelStage: a wireframe model idling in a box (settings artwork, phone connect screen)
      ui/                   shadcn primitives (button, card, slider, tabs, switch, segmented)
    context/                provider + context pairs: jukebox, bluetooth, cd, settings
    hooks/                  use* data + input hooks (see §5.4)
    wireframe/              real-time car model (three.js), wireframe + solid styles: WireframeCar, transparent bloom, dev preview page;
                            props/ = the small idling models built in code (screen, speaker, phone, fuel pump, circuit, radio); stage.ts mounts any model by id
    services/               HTTP/SSE clients for the five local services
    data/                   static defaults + *.mock.ts browser fallbacks
    types/  constants/  lib/  styles/  i18n/  assets/  references/
  public/models/            grand_modus.glb (generated by tools/car-model build.py — do not hand-edit)
  wireframe-preview.html    dev-only preview of the wireframe (not a build input)
  props-preview.html        dev-only: every model a screen can show, side by side (not a build input)
  test/                     renderer/electron node:test suites (see §5.7)
  vite.config.ts            main + preload electron entries + alias + plugins
  tsconfig.json             strict, paths, include list
```

**Workspaces:** `pnpm-workspace.yaml` is the single source of truth for the layout — it lists `services` and `frontend` **and** carries every pnpm setting (`nodeLinker`, `strictDepBuilds`, `allowBuilds`), because pnpm reads config from there and only auth/registry settings from `.npmrc`. The root `package.json` keeps a mirrored `workspaces` field purely so tooling that still reads it (electron-builder) can see the monorepo. Run `pnpm install` once at the repo root. `pnpm dev` builds the services, then watches them alongside the frontend. Package names matter for `--filter`: `@renault-mmi/services` and `modus-infotainment`.
**Dependency build scripts** are never approved implicitly. `allowBuilds` in `pnpm-workspace.yaml` whitelists `electron` (downloads the binary — without it `require("electron")` points nowhere) and `esbuild` (native binary), and explicitly denies `usocket` (dbus-next optional, native unix sockets) and `electron-winstaller` (Windows-only packager). `pnpm approve-builds` maintains that map; a new package with a postinstall shows up in the install output as an ignored build until someone rules on it.
**Car model (drawn live by the Car app, §5.4.2, and as Settings artwork):** `frontend/wireframe-preview.html` is a dev-only page served by the Vite dev server (`pnpm --filter modus-infotainment dev`, then `/wireframe-preview.html`; URL state `?style=solid&open=door_fl,tailgate&view=rear34&lights=low_beam,brake&sensors=near&warn=wheel_fl&steer=0.3&labels=1&focus=tyres&quality=medium`). `src/wireframe/WireframeCar.ts` loads `public/models/grand_modus.glb` (contract v2 in `tools/car-model/README.md`; a different version is refused) and draws it in two styles on the same parts: **wireframe** (`LineSegments2` fat lines over depth-only occluders, a front-surface rim pass, a bloom that keeps the canvas transparent) and **solid** (one cheap studio shader, no bloom). A part is any node with `extras.kind`, at any depth: the mirrors are children of the front doors (so they open with them), the **bonnet is an opening** like the doors (it lifts on its rear edge over a sketched `engine_bay` — `tools/car-model/model/engine_bay.py`) and a `lamp` part (`repeater_l/r`) lights with the light its `extras.light` names. Its API is what the app will use: `setOpen`, `setLight(id, 0…1)`, `setHighlight(parts, tone)`, `setSensorBand(id, band)`, `setSteer(rad)`, `focus(subject)`, `project(anchor)` (CSS pixels for an HTML label), `setQuality(tier)`, `setRenderStyle`. It draws **on demand**: a frame is rendered only while something changes (`isIdle`), so a parked car costs nothing. Part, light, sensor, anchor and subject ids come from the **generated** `src/lib/wireframe/manifest.ts` (written by `tools/car-model/build.py` — never edit it); pure logic (openings, camera, style, state, quality, benchmark) lives in `src/lib/wireframe/` and is tested in `frontend/test/wireframe.test.ts`; `frontend/test/wireframe-asset.test.ts` checks the shipped glb against the manifest. `three` is the only 3D dependency; input is pointer-drag only (no `OrbitControls`, which binds `wheel`).
**Idling models (`ModelStage`).** `src/components/wireframe/ModelStage.tsx` shows a model by id in whatever box it is given: `mountModel` (`src/wireframe/stage.ts`) returns the car (`WireframeCar`, slowly turning) for `car` and a `PropStage` for the props — `screen`, `speaker`, `phone`, `fuel_pump`, `circuit`, `radio` (the car's own "Update List" head unit: the fascia, its keys and what is printed *on the keys* — the words printed on the fascia round them are left out on purpose; no screen uses it yet) — which are **built in code** (`src/wireframe/props/models.ts` on the `Kit` in `kit.ts`: bodies that hide what is behind them, edge lines, glowing patches), so they have no asset and no pipeline. Same line materials and bloom as the car, which is why props are modelled about two units across. Small pictures of thin lines alias badly, so a stage is **drawn larger than it is shown** (`stagePixelRatio`: twice over at the default `high` tier, capped at three canvas pixels a point; `medium` 1.5×, `low` none) while line widths stay in screen pixels — `WireframeCar.setSupersample` does the same for the car in a box. `mountModel`'s third argument is the step down if the Pi cannot hold `high`. A prop draws at 30 fps, holds still (one picture, then nothing) under reduced motion or on a hidden page, and is not interactive (`pointer-events-none`). An unknown id or a browser without WebGL renders the caller's `fallback`. The ids live in `src/lib/wireframe/props.ts` (`MODEL_IDS`, with the pure sway / framing / frame-rate logic); text on a model is drawn as strokes by `src/lib/wireframe/lettering.ts` (pure — it only has the characters the models use, and throws on any other; add a glyph there); adding a model is one builder in `models.ts` plus its id there. Used by the Settings artwork slot (§5.4.1) and the phone connect screen (`BluetoothArtwork`, whose old `phone.webp` render is now only the no-WebGL fallback).
**Import alias:** `@/* → src/*`. Declared in **both** `frontend/tsconfig.json` and `frontend/vite.config.ts` — keep them in sync.
**tsconfig includes:** `frontend/` = `src`, `electron`, `test`; `services/` = `shared`, the five `*-service/`, `test`. The renderer and `electron/preload.ts` type-import `services/shared/*` by relative path.
**Gitignored:** `node_modules/`, `build/`, `dist/`, `dist-electron/`, `release/`, `compile_commands.json`, `.cache/`, `.npm-cache/`.

---

## 3. Architecture

```
┌──────────────────────────────────────────────────────────┐
│ can-decoder/ (C11, pthreads, raw CAN socket) on vcan0     │
│ receiver → ring_buf(4096) → decoder(x4) → udp_sender      │
│ → UDP 127.0.0.1:4000 every 16666 µs (~60 Hz)              │
└───────────────────────────┬──────────────────────────────┘
                            │ UDP: VehiclePayloadState (packed, ~21 B)
                            ▼
┌──────────────────────────────────────────────────────────┐
│ Electron main (electron/main.ts)                          │
│  • main window 1920×480 frameless fullscreen              │
│  • debug window on Ctrl+Shift+D or #/debug → udp-probe    │
│  • spawns jukebox/bluetooth/cd/settings/trip services (ELECTRON_RUN_AS_NODE)
│  • owns entertainment volume                              │
└───────┬──────────────────────────────────────────────────┘
        │ IPC (contextBridge → window.*)
        ▼
┌──────────────────────────────────────────────────────────┐
│ React renderer (src/)                                     │
│  views: home|phone|media|settings        debug: #/debug   │
│  full-screen apps: settings, trip-computer, trip-history, car │
│  ← HTTP + SSE → 127.0.0.1:{4100 jukebox, 4200 bt,         │
│                    4300 cd, 4400 settings, 4500 trip}     │
└──────────────────────────────────────────────────────────┘
```

### Data-flow invariants

- The **CAN decoder is the only telemetry producer**; the renderer does **not** decode vehicle state yet. `VehiclePayloadState` is a `#pragma pack(1)` struct (~21 B). Global `VehicleState` is mutex-guarded: the UDP sender locks/copies/sends; decoder threads lock to update.
- `electron/udp-probe.ts` is the **only** UDP listener. It emits raw hex frames to the **debug window only**; the main UI has no vehicle data. Debug framing: "Raw frames — decoding pending (future consumer process)".
- Every service is **loopback-only** (`127.0.0.1`) and speaks the same shape: `GET /api/health`, `GET /api/state`, `GET /api/events` (SSE) and `GET`/`POST /api/settings`, plus its own routes (see §5.3).

---

## 4. CAN decoder (`can-decoder/`)

- Pipeline: `receiver_can.c` → `ring_buffer.c` → `can_decoder.c` (×4 threads) → `udp_sender.c`; `main.c` wires it up.
- **Auto-generated, do not hand-edit:** `include/grand_modus.h` + `src/grand_modus.c` come from `can-decoder/grand_modus.dbc` via **cantools 41.4.1** (`can-decoder/venv/`). Regenerate from the DBC, never patch the generated files.
- CAN IDs: ENGINE `0x181`, GEARBOX `0x215`, CLIMATE `0x374`, BRAKES `0x5C5`, LIGHTS_AND_DOORS `0x60D`, SAFETY `0x651`.
- `make` builds `can-decoder/can-decoder`; `make clean` removes `build/` and the binary. No run target, no unit tests.
- `test/` holds candump-format log simulators only: `modus_sim_city.py` → `urbano.log`, `modus_sim_highway.py` → `autostrada.log`.

**Binds `vcan0` and exits if the interface is missing:**

```bash
sudo ip link add name vcan0 type vcan && sudo ip link set up vcan0
canplayer -I test/urbano.log            # replay a simulator log
# or: cansend vcan0 181#1910000000000000
```

---

## 5. Frontend (`frontend/`)

React 18 + Electron 40 + Vite 7 + Tailwind v4 + shadcn/ui + framer-motion. TypeScript strict.

### 5.1 Process model — `electron/main.ts`

- Creates the main window (1920×480, frameless, non-resizable, fullscreen) and, lazily, the debug window.
- **Ctrl+Shift+D** is intercepted via `before-input-event` in the **main** window → `toggleDebugWindow()`. The debug window loads the renderer with hash `#/debug`.
- `app.whenReady` starts all five services; `will-quit` stops them.

**IPC surface** (handlers in `main.ts`, exposed by `preload.ts`):

| Channel | Direction | Purpose |
| --- | --- | --- |
| `jukebox:get-endpoint` / `bluetooth:get-endpoint` / `cd:get-endpoint` / `settings:get-endpoint` / `trip:get-endpoint` | invoke | `{ baseUrl }` for each service |
| `entertainment:get-state` / `:set-volume` / `:set-source` | invoke | volume + active source |
| `entertainment:set-interrupted` | invoke | `{ active }` — a call started/ended: pause/resume the music (§5.6) |
| `entertainment:step-volume` | invoke | `{ delta }` — a volume step, routed to the call or the entertainment volume (§5.6) |
| `entertainment:state-changed` | main → renderer | volume/source broadcast to both windows |
| `get-app-info` | invoke | name/version for the debug About panel |
| `udp-packet` | main → renderer | UDP hex frames → debug UDP panel |
| `debug-media-feed` / `debug-media-source` | renderer(main) → renderer(debug) relays | debug panel drives media state |
| `debug-vehicle` | renderer(debug) → main → renderer(main) relay | the debug panel's simulated car, shown by the Car app (§5.4.2) |
| `main-process-message` | main → renderer | logged in `src/main.tsx` |
| `debug-log`, `debug-channels`, `test-message` | renderer → main | wired in preload; not driven by main |

`window.entertainmentAudio` (incl. `setInterrupted(active)` / `stepVolume(delta)`), `window.jukebox`, `window.bluetooth`, `window.cd`, `window.settings`, `window.trip`, `window.debugAPI`, `window.ipcRenderer` are the renderer-facing globals (`electron/preload.ts`). `window.debugAPI.getSystemInfo/getEnvVars` are computed **in preload**, not over IPC.

### 5.2 vite.config.ts — the entry trap

The frontend builds only two electron entries: `main` (→ `dist-electron/main.js`) and `preload` (→ `dist-electron/preload.mjs`, CJS). The five service bundles are built by the **services workspace** (`pnpm --filter @renault-mmi/services build` → `services/dist/<name>/index.js`, ESM).

- `vite-plugin-electron` launches Electron from **whichever entry's `onstart` runs LAST**. Both entries route through the guarded `startOrReload` helper.
- **Never make an entry's `onstart` a no-op** — the app may then never open.
- `main.ts` resolves the children as `path.join(SERVICES_DIST, '<name>', 'index.js')`, where `SERVICES_DIST` is `../../services/dist` in dev and `resources/services` when packaged. Changing either output layout silently breaks service spawning.
- `services/scripts/build.mjs` writes `services/dist/package.json` (`{"type":"module"}`) so the bundles stay ESM after `extraResources` copies them out of the workspace.

**Dev restarts (`electron/dev-watch.ts`).** The services are rebuilt by their own watch process, but `vite-plugin-electron`'s `reload()` only refreshes the *renderer*, so the Electron main process and its service children would otherwise keep running the previous code — a stale main process could even keep an old behaviour alive for a whole session. In dev (`VITE_DEV_SERVER_URL` set) main watches the build outputs and closes the loop:

| Rebuilt artifact | Reaction |
| --- | --- |
| `services/dist/<service>/index.js` | that child process is killed and respawned (waiting for the old pid to exit, so it never races for the port) |
| `dist-electron/main.js` | the app relaunches (`app.relaunch()` + `app.quit()`), which stops the services through `will-quit` |
| `preload.mjs` / anything else | ignored — the plugin's renderer reload already covers it |

Bursts are debounced (300 ms). The root `pnpm dev` starts the services in watch mode alongside the frontend. The watcher is pure and its behaviour is unit-tested (`frontend/test/dev-watch.test.ts`).

### 5.3 The five local services

All five are plain Node (`http` module, no framework) and **extend `BaseMediaService`**
(`services/shared/service-http.ts`), which owns the server, routing, SSE fan-out, graceful shutdown, process
fault tolerance and the suspend/resume state machine. A service only implements `getState()`,
`createRoutes()` and the `onStart` / `onStop` / `onSuspend` / `onResume` hooks.

Electron main spawns them via
`spawn(process.execPath, [entry], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'ignore' })`;
the renderer reaches them through `window.<name>.getEndpoint()` + `src/services/<name>.ts`.

| Service | Dir | Port (env) | External deps | Notes |
| --- | --- | --- | --- | --- |
| Jukebox | `services/jukebox-service/` | 4100 (`JUKEBOX_PORT`) | **mpv** via `node-mpv` | scan: `fast-glob` + `music-metadata` + `p-limit` |
| Bluetooth | `services/bluetooth-service/` | 4200 (`BLUETOOTH_PORT`) | BlueZ ≥ 5.79 `--experimental` + `obexd`; PipeWire ≥ 1.4 (telephony) | `dbus-next`; discovery + pairing agent + A2DP/AVRCP, HFP calls, PBAP contacts, auto-reconnect; audio is system-side |
| CD | `services/cd-service/` | 4300 (`CD_PORT`) | **mpv** (`cdda://`, libcdio-paranoia); udisks2 for data discs | drive detection is udev-event driven |
| Settings | `services/settings-service/` | 4400 (`SETTINGS_PORT`) | none | schema registry + JSON store only; owns no hardware, so it is always safe to suspend |
| Trip | `services/trip-service/` | 4500 (`TRIP_PORT`) | none (SQLite via the **`node:sqlite` builtin**) | trip segmentation, fuel/cost, trajectory decimation; the only service with a persistent database. No CAN or GPS adapter exists yet — samples arrive through ports, and a dev-only simulator feeds them |

**Identical endpoints on every service** (provided by the base class):

| Path | Notes |
| --- | --- |
| `GET /api/health` | `{ ok, service, phase, suspended, uptimeSeconds, clients, ...healthDetails() }` |
| `GET /api/state` | service state; also the SSE initial frame |
| `GET /api/events` | SSE stream of state frames |
| `GET` / `POST /api/settings` | `{ autoSuspend?, idleTimeoutMs?, suspended? }` — **process lifecycle only** |

**Service-specific routes** (`createRoutes()`):

| Path | Jukebox | Bluetooth | CD | Settings |
| --- | --- | --- | --- | --- |
| `POST /api/playback` | ✓ `play`/`pause`/`toggle`/`next`/`previous`/`stop` | ✓ same set | ✓ same set | — |
| `POST /api/volume` | ✓ (`{volume: 0..100}`) | ✓ | ✓ | — |
| `POST /api/seek` | ✓ | — | ✓ | — |
| `POST /api/track` | ✓ (0-based) | — | ✓ (**1-based**) | — |
| `GET /api/library`, `POST /api/scan`, `POST /api/play` | ✓ (`{albumId, paused?}` — `paused` loads without playing) | — | — | — |
| `POST /api/scan` | — | ✓ (`start`/`stop`/`refresh` — inquiry + discoverability) | — | — |
| `POST /api/phone` | — | ✓ (`connect`/`disconnect`/`forget`/`trust`/`untrust`) | — | — |
| `POST /api/pairing` | — | ✓ (`pair`/`confirm`/`reject`/`cancel`/`submit`) | — | — |
| `POST /api/calls`, `/api/voice-assistant`, `/api/contacts`, `/api/recents`, `/api/favorites` | — | ✓ see *Bluetooth-specific routes* | — | — |
| `GET /api/artwork/:id` | ✓ `:albumId` | ✓ `:name.jpg` | — | — |
| `GET /api/categories` | — | — | — | ✓ schema only (no values) |
| `GET /api/values` | — | — | — | ✓ every category's values |
| `GET /api/values/:categoryId` | — | — | — | ✓ unknown id → 404 |
| `PATCH /api/values/:categoryId` | — | — | — | ✓ partial merge, returns the full normalised set |
| `POST /api/values/:categoryId/reset` | — | — | — | ✓ back to schema defaults |

**Trip-specific routes** (`services/trip-service/routes.ts`):

| Path | Notes |
| --- | --- |
| `GET /api/periods` | Period presets with their resolved `from`/`to` and labels |
| `GET /api/summary` | The four Trip Computer cards, each `{ value, unit, formatted, trend }` |
| `GET /api/series` | Graph buckets at a granularity the service picks for the window |
| `GET /api/trips`, `GET /api/trips/:id`, `GET /api/trips/:id/coordinates` | List, detail + stats, and the decimated map payload |
| `POST /api/trips/merge` | Adjacent trips only — a non-adjacent pair is a 400 with the reason |
| `POST /api/trips/:id/split` | That stage and later ones move to a new trip; both totals are recomputed |
| `GET`/`POST /api/fuel/events`, `GET /api/fuel/prices` | Detected refuels, price confirmation, price history |
| `GET /api/status` | Ingest liveness: last sample, counters, active trip/stage, simulation flag |
| `GET`/`POST /api/maintenance` | The car's services and deadlines, most urgent first: `{ today, odometerKm, items[], available[], summary{overdue, soon} }`, each item with its `daysLeft` / `kmLeft` / `status` (`overdue` \| `soon` \| `ok` \| `unset`). `POST { action: "add", kind }` (one item per kind — a second is a 409; an unknown kind a 400), `"update", id, dueDate?, dueKm?, repeatMonths?, repeatKm?` (`null` clears a field), `"done", id` (works out the next deadline from the item's intervals), `"remove", id` (unknown id → 404). Every `POST` answers the full list |
| `GET`/`POST /api/odometer` | `{ km }` — the reading the kilometre deadlines are measured against. Telemetry samples overwrite it; the `POST` is the way in until something reads the car's odometer |
| `POST /api/dev/simulation` | **dev only** (`TRIP_DEV`/`TRIP_DEV_SIMULATE`) — `start`/`stop`/`seed`; 404 otherwise |

**Bluetooth-specific routes** (telephony + phonebook, `services/bluetooth-service/service.ts`). Every
`POST` answers the full state unless noted; call ids are D-Bus object paths, so they only ever travel in
a JSON body, never in a URL.

| Path | Notes |
| --- | --- |
| `POST /api/calls` | `{ action, callId?, number?, digits?, volume?, delta? }`. `answer`/`reject`/`hangup`/`hold-and-answer`/`release-and-answer`/`swap`/`merge`/`dtmf` (`digits` `[0-9*#]`) act on `callId` (default: the ringing call for the answer family, else the active one) and must be in that call's `actions` (409 otherwise, 404 for an unknown `callId`); `hold`/`resume` alias `swap`; `dial` (`number`, spaces stripped, `[0-9+*#]`; 409 when `canDial` is false); `mute`/`unmute` (local microphone, 409 without a call); `volume` (absolute `volume` 0–30 or a `delta`, persisted, sent to the phone as `round(v / 30 × 15)`). **501** while no hands-free phone is available |
| `POST /api/voice-assistant` | `{ action: "activate" \| "cancel" }` — HFP `BVRA`; 409 without a connected phone, **501** when the capability is missing (always, on PipeWire today) |
| `GET /api/contacts` / `POST /api/contacts/sync` | `{ revision, contacts }` of the primary phone / force a full PBAP pull (answers `state.phonebook`; 502 when the pull fails) |
| `GET /api/recents` | `{ revision, recents }`, newest first, capped at 100 |
| `POST /api/favorites` | `{ action: "add" \| "remove", contactKey }` — stored per phone in the cache; unknown key → 404; answers `state.phonebook` |
| `POST /api/dev/telephony` | **dev only** (`BLUETOOTH_DEV_TELEPHONY=1`, 404 otherwise): `{ action: "incoming" \| "waiting", number, name? }` or `{ action: "remote-answer" \| "remote-hangup", callId? }` (default: the first call) — plays the phone's side against the fake telephony |

The bluetooth state gains three slices: `calls` (`supported`, `capabilities`, `calls[]` each with its
allowed `actions`, `activeCallId`, `canDial`, `muted`, `inBandRing`, `volume`, `voiceAssistant`),
`phonebook` (a summary only — `status`, `contacts`, `revision`, `error`; the renderer refetches the
lists when `revision` changes) and `reconnect` (`status`, `target` while auto-reconnect searches). The
renderer never works out call rules: buttons come from each call's `actions`.

**The Settings service deliberately does not overload `/api/settings`.** That route is taken by the base
class for process lifecycle; user-facing settings live under `/api/values/*`, which is what keeps the two
concerns from colliding. Its `PATCH` auto-resumes a suspended service like any other mutating request.

Handlers validate by **throwing `HttpError`** (400/404/405/…); the base router renders it, so no handler
writes an error body itself. Unknown route → 404, wrong method → 405, invalid JSON body → 400.

**Suspend / resume (RAM snapshots).** `phase` is the state machine:
`starting → running ⇄ suspended → stopping → stopped`.

| | `onSuspend()` | `onResume()` |
| --- | --- | --- |
| Jukebox | snapshot `{albumId, trackIndex, positionSeconds, wasPlaying}`, kill mpv | relaunch mpv, reload album, `jump` + `seek`, and **stay paused** |
| Bluetooth | stop the inquiry + AVRCP **pause** + stop the position tick; **BlueZ, the device list, the pairing agent, telephony and the phonebook stay live** — suspend never stops a call or an incoming ring | restart the tick; AVRCP play if it was playing **only on an explicit wake** (`/api/settings`, i.e. the source switched back) — a call/phonebook request waking it never restarts the phone's music |
| CD | snapshot `{discId, trackIndex, positionSeconds, wasPlaying}`, kill mpv | re-identify the physical disc: same id → reload + seek back; different or empty → reset and load what is there now |
| Trip | stop ingestion (sources + dev simulator) only; the SQLite handle and the **open trip stay open** | restart ingestion; the same stage continues instead of a new trip starting |

- Auto-suspend fires after `idleTimeoutMs` only when **no SSE client is attached and `isBusy()` is false**
  (playing audio blocks it; on bluetooth so does any call or an active voice-assistant session).
- `GET /api/health` and `/api/state` are **not** activity and never wake a service — the renderer polls
  health every 5 s, so counting it would keep everything awake forever.
- Any **mutating** request auto-resumes first: a "play" press on a sleeping source just works. A new SSE
  subscriber does *not* wake the service — it only cancels the idle timer while it stays attached.
- `onResume(reason)` receives a `ResumeReason`: `"settings"` (explicit `/api/settings` wake), `"request"`
  (a mutating request woke it) or `"manual"` (programmatic). Jukebox, CD and trip ignore it; bluetooth
  uses it so a request-triggered wake does not replay AVRCP.
- `POST /api/settings {suspended: true|false}` forces the transition (tests and manual control rely on it).
- All timers are `unref()`ed; a suspended service holds a handful of numbers, no audio buffers.
- **A Jukebox restore never auto-plays.** Coming back to the source puts the album, track and position back but holds playback; `wasPlaying` is recorded in the snapshot and deliberately *not* acted on (the listener presses play). mpv is launched with `--pause=yes` and is paused before the playlist loads, so no audio bleeds out. Do not "fix" this by resuming playback.
- `started` from mpv means *the file was loaded*, not that playback began — a held load fires it too. `JukeboxPlayer` therefore reads mpv's `pause` property instead of assuming playback, otherwise the UI reports "playing" for held audio.

**CD specifics:** drive detection is event-driven — `udevadm monitor --subsystem-match=block --udev` is
spawned and its stdout parsed for `add`/`remove`/`change` on `/dev/srN`, debounced 250 ms, then re-probed
from `/proc/sys/dev/cdrom/info` + `/sys/block/srN` + the udev database. If `udevadm` is missing the monitor
degrades to a 30 s poll instead of going blind. There is **no mpv health-watchdog timer**: crashes arrive
as mpv's `crashed` event and `onActivity()` re-checks liveness on demand.

**Jukebox artifacts:** library cache `$JUKEBOX_MUSIC_ROOT/library.json`, extracted covers
`$JUKEBOX_MUSIC_ROOT/.jukebox/artwork`. Discs autoplay on insertion; no disc → graceful "No disc"
placeholder and controls that are no-ops.

### 5.4 Renderer structure

- **Provider stack** (`src/main.tsx`, inside `React.StrictMode`): `I18nProvider > BluetoothProvider > JukeboxProvider > CdProvider > SettingsProvider > App`.
- **Views** (`src/App.tsx`): `home` → `HomeView`, `phone` → `PhoneView`, `media` → `MediaView`, `settings` → `SettingsView`, `trip-computer` → `TripComputerView`, `trip-history` → `TripHistoryView`, `car` → `CarView`. `App` owns the keyed `AnimatePresence mode="wait"` route boundary, direction rules, and reduced-motion handling; `NAV_ORDER` in `src/constants/navigation.ts` is the order the Navbar renders and deliberately stays three items: `settings` and both trip apps are full-screen views opened from a Home tile (`fuel`, `nav-history`, `settings`), and `car` from the Home car card (`CarStatus`, whose whole card is the hit area). See `docs/app-view-transitions.md` and `frontend/test/view-transitions.test.ts`.
- **`#/debug`**: if `window.location.hash` starts with `#/debug`, `App` renders `DebugPanel` instead of the shell. The debug window uses this; the main window can too. `body` hides its overflow (for the car screen), so `DebugPanel` is its **own scroll container** (`h-screen overflow-y-auto` + `useDragToScroll`) — a `min-h-screen` root there can never be scrolled.
- **Phone view** (`src/components/views/PhoneView.tsx` + `src/components/views/phone/`), three states (design `.dsh/specs/phone-app/design.md` §7.3):
  1. *No phone connected* → the connect screen (hero render + `DeviceListCard`, driven by `useBluetooth().scan/phoneAction`, plus "Looking for <phone>…" from `state.reconnect`). `useScanWindow` starts the inquiry while the screen is up and stops it on unmount; the pairing prompt is `PairingModal`, shown whenever `state.pairing.stage === "awaiting-confirmation"`.
  2. *Connected, no call* → `PhoneHome`: **columns side by side, no in-app menu** — Favorites | Recents | Contacts | Status (`StatusColumn`: phone, battery, Devices overlay, Keypad). Search widens Contacts over Recents with the on-screen `ui/virtual-keyboard`; `KeypadOverlay` slides over Recents + Contacts; `ContactDetail` picks a number and toggles the favourite.
  3. *Any call exists* → `InCallScreen` replaces the main screen: call list left, the focused call + `CallControls` centre, call volume + the red End (bound to the call *in use*, `callInUse`) right.
  `primary` decides who is connected. Every failed action surfaces as an inline notice; `dial` returns `false` when refused so the keypad keeps the number.
- **Calls are global, not part of the phone view.** `App` mounts `CallPill` (`src/components/phone/`) where `VolumeIndicator` sits — the two are merged: while a call is up the volume pill never shows and a call-volume step flashes a "Call" bar inside the pill. The pill is hidden while the phone view is active (`shouldShowCallPill`). A failed call action sent from the pill shows a transient **amber** error line on the pill itself (`pillActionError`; red stays reserved for reject/end/missed), cleared after 5 s and whenever the pill shows or hides so it never leaks into the phone app. `useBluetooth` tags errors with an `origin` (`"call"` / `"device"`) through the pure `src/lib/bluetooth-action.ts`, which also turns an unresolved service endpoint into an error instead of a silent no-op. `CallCoordinator` (renders nothing, main window only) tells Electron main a call is in progress (`setInterrupted`, §5.6) and plays the fallback ring (`lib/phone/chime.ts`, Web Audio, only on a running `AudioContext`) while ringing without `inBandRing`.
- **Home phone indicator:** `CarStatus` shows lucide `Smartphone` + the primary phone's name bottom-right of the car card, **only** in `service` mode with a `primary && connected` device — never from mock data.
- **Media view** (`src/components/media-view/MusicApp.tsx`): branches per `sourceFeed.selectedSourceId`. Jukebox has a two-mode flow (`library` CoverFlow ↔ `player` + queue drawer); `JukeboxProvider` keeps the selected mode in RAM across screen and source changes. The queue drawer remains local. Other sources render a single player.
- **The player view needs an album.** `inPlayer` requires `state.albumId`, so a jukebox that lost its state falls back to the library instead of rendering an empty player (no track/album/artist). `useJukebox` also keeps a recovery memory (`src/lib/lastPlayback.ts`, pure + unit-tested): returning to the Jukebox source with nothing loaded reloads the last album/track **paused** (same rule as a snapshot restore: it never starts audio). An explicit `stop()` clears that memory — that is the only case where the album must *not* come back.
- **Hooks** (`src/hooks/`): `useJukebox` / `useBluetooth` / `useCd` / `useSettings` / `useTripComputer` / `useTripHistory` (service-or-mock state), `useVehicle` (the car's state for the Car app, written only by the debug panel so far, §5.4.2), `usePhonebook` (the primary phone's contacts/recents/favourites, refetched when `state.phonebook.revision` changes, latest-wins via `lib/phone/latest-gate.ts`), `useNow` (a ticking wall clock for call timers and relative times), `useNowPlaying` (home hub), `useMediaSourceAdapters`, `useEntertainmentVolume`, `useCoverFlowNavigation`, `useSettingsNavigation`, `useDragToScroll` (finger/pressed-button scrolling, §5.6).
- **Bluetooth state is device-centric.** `state.devices` is the phone list and `state.media` is the *active* phone's media — the media view reads `state.media`, not a flat top-level player. See `docs/bluetooth.md`.
- **Phone logic is pure and lives in `src/lib/phone/`** (unit-tested): `pill.ts` (pill variant/visibility, `callInUse`, `isCallInProgress`, `shouldPlayChime`), `search.ts` (accent-insensitive contact search, unique number match), `format.ts`, `chime.ts`, `latest-gate.ts`, `arrow-focus.ts` and `mock-calls.ts` — the browser-mode call reducer. **`mock-calls.ts` imports the service's pure `services/bluetooth-service/telephony/model.ts` by relative path** (`allowedActions` / `canDial` / `pickActiveCallId`), so the action rule table has one home; that module must stay free of Node imports or the renderer build breaks.
- **Transport layer** (`src/services/{jukebox,bluetooth,cd,settings,trip,health}.ts`): thin `fetch` + `EventSource` wrappers; endpoint resolution falls back to the hard-coded default URL when the preload bridge is absent (`VITE_BLUETOOTH_BASE_URL` overrides it for browser dev).
- **Mock fallback:** each data hook probes `/api/health`; when the service is unreachable it switches to `src/data/*.mock.ts` (`mode: "service" | "mock" | "loading"`). Bluetooth/CD/settings/trip re-probe every 5 s; jukebox decides once on mount. This is what keeps a plain browser (`pnpm dev`, no Electron) usable. Bluetooth's transition is the pure `bluetoothProbeOutcome` (`src/lib/bluetooth-mode.ts`): a failed probe while still `loading` falls back to mock too. The bluetooth mock is an idle phone unless `VITE_BLUETOOTH_DEMO=1`; its calls run through `reduceMockCalls`, and the phone's side (ring, remote answer, remote hang-up) comes from the mock-only `simulateIncomingCall` / `simulateRemoteAnswer` / `simulateRemoteHangup` on the hook.
- **Debug "Phone" panel** (`src/components/debug/PhonePanel.tsx`): the virtual steering button (`activateVoiceAssistant`, result shown inline) plus simulate incoming / waiting / remote answer / remote hang-up. In `service` mode it drives `POST /api/dev/telephony` (a 404 shows the `BLUETOOTH_DEV_TELEPHONY=1` hint) and the main window sees the call over SSE; in mock mode it drives the mock helpers of its own window.

### 5.4.1 Settings app (the adaptive-layout deep module)

Two rules make "add a setting" a backend-only change; break either and the module loses its point.

1. **The renderer must never name a category, a field, a label or a control kind.** `SettingsView` hands
   the schema from `useSettings` to `planCategories` (`src/lib/settings-layout.ts`, pure and unit-tested)
   and renders the result. `planCategories` is the *only* place that resolves `showWhen` visibility,
   drops empty groups, orders the category list, resolves select-option labels and resolves i18n keys
   (with an id fallback: `…balance.label` → `balance`, `…demoTheme.dark` → `dark`).
2. **One `CategoryDef` per macrocategory**, in `services/settings-service/categories/*.ts`. Adding a setting means
   editing that one file plus the two locale files. `registry.ts` rejects a `showWhen` that points at
   another category, which is how cross-category coupling is stopped mechanically rather than by review.

- **One header, not per-category.** The left column prints the section title (`settings.title`) and then
  the categories as **plain text lines** — no icons, no pill, no container. The selected line is the
  only amber item. The center column prints **no heading at all**, so switching category never swaps a
  title. `CategoryDef.icon`/`titleKey` still travel in the schema but are not rendered; a test pins the
  rail entry's exact key set so an icon cannot creep back in.
- **Left column sizing.** Header `text-3xl`, category lines `text-2xl` (matches the reference: 24px
  against a measured 144px-wide "Connettività" on the 1920px stage), rail `w-[240px]`, labels
  `whitespace-nowrap`. The nav is `h-full` and `justify-around` inside a `flex-1` list so the categories
  spread over the available height. A longer label must not wrap — widen the rail instead.
- **Right column:** a fixed `420×420` box (`src/components/settings/CategoryArtworkSlot.tsx`) showing the
  category's **model**, idling (`ModelStage`, §2). Which model is the schema's choice: `CategoryDef.artwork`
  is a model id (`MODEL_IDS`), `planCategories` carries it to `plan.active.artwork`, and the slot only hands
  it on — so rule 1 holds: no `.tsx` names a category or a model for it. A category with no `artwork`, an
  id the renderer does not know, or a browser without WebGL shows the text `PLACEHOLDER` in the same box,
  so nothing reflows. `frontend/test/wireframe-props.test.ts` checks every shipped category names a real model.
- **Controls:** one dumb component per `kind` in `src/components/settings/fields.tsx`; `FieldRenderer`
  maps `kind` → component and renders a disabled row for an unknown kind. `ui/switch.tsx` (toggle) and
  `ui/segmented.tsx` (select) are the primitives; `ui/slider.tsx` is reused.
- **Wiring:** the Home tile (`DEFAULT_APPS` → `settings`) switches the view; `NAV_ORDER` deliberately stays
  three items. `SETTINGS_PORT` / `SETTINGS_STORE_PATH` are forwarded when main spawns the service.
- **Input:** touch only. A tap activates a row or a control, the controls own their own drag
  (`ui/slider` handles the pan), and `useSettingsNavigation` is *keyboard only*: arrows step
  `slider`/`stepper` rows through their `[data-settings-step]` button and move focus everywhere else,
  `Escape` returns to the rail. There is no wheel or middle-click handling anywhere — do not add it
  back, and never `preventDefault()` a gesture the user expects to scroll.

### 5.4.2 Car app (a list of sections over one live model)

`CarView` (`src/components/views/car/`) is a shell that knows no section: on the left `CarRail` — the car's **status
where an app title would be** ("All good" / "N problems", red when something is wrong) and the sections as plain text
lines — and to its right **one stage the car has to itself**, with the active section's panel lying over one half of it.

- **A section is one entry in `CAR_SECTIONS`** (`sections/index.ts`): `id`, `labelKey`, `stage`, `Panel`, `panelSide`.
  `stage` is how the section wants the car shown — `view` is a model subject (`{ subject }`), a stock view
  (`{ preset }`) or any camera pose (`{ pose }`); `highlight` the parts that stand out (left out, a subject brings its
  own; `[]` = none); `open` the openings the section holds open on the model whatever the car reports (Maintenance
  lifts the bonnet — `shownOpen`, the car's own state is not touched); `still: true` a composed picture a finger must
  not turn. **`stage: null` means no car**: the stage
  is hidden and the panel takes the whole screen. A section without a `Panel` is the car alone (Overview). Adding a
  section is a panel file, an entry in that list and its name in the two locale files — `CarView` and `App.tsx` are
  not touched. Panels live in their own files because lint (`react-refresh`) refuses a file that exports a component
  next to data.
- **The stage never changes size; the view puts the car beside the panel.** The canvas always fills the area right of
  the rail and the panel is laid over its left half (`panelSide: "right"` for the other one). A section that wants the
  car on the right, or cut by the edge of the screen (Telemetry), says so with its camera pose — aim the camera to the
  left of the car. Do not resize or move the canvas per section: that is what would make a section change jump instead
  of fly. The stage's right edge fades out (`STAGE_FADE`), because it stops 40 px short of the glass and a hard cut
  would show its box.
- **One model for the whole app.** `CarStage` mounts a single `WireframeCar` that stays alive while the app is open
  (hidden with `display: none` for a car-less section, never unmounted), so changing section **flies the camera**
  instead of reloading the glb. A new `target` object is a flight: `CarView` memoises it on purpose, and a tap on the
  section already up makes a fresh one — that is how a car turned by hand goes back. Dragging turns the car
  (pointer events, `touch-none`; no wheel). No WebGL → the old `modus_wireframe.png`.
- **The car is supersampled.** At one canvas pixel per screen pixel the section grid breaks into dashes and every line
  stair-steps — the owner called it "low quality". `CarStage` therefore draws at `stageSupersample` (twice over at
  `high`, the same rule `ModelStage` uses) while line widths stay in screen pixels. Its `quality` prop is the step down
  if the Pi cannot hold it; do not "optimise" the supersample away.
- **A panel can move the camera** with `setView(view | null)`; `null` returns to the section's own view. The rules for
  the camera and for what stands out are `stageTarget` / `partTones` (`src/lib/car/sections.ts`).
- **The vehicle state has one way in.** `useVehicle()` (`src/hooks/useVehicle.ts`) reads a module-level store of a
  `VehicleState` (`src/lib/car/vehicle.ts`: the fields of `VehiclePayloadState` keyed by the model's ids, plus the
  OBD-style readings, which are `null` until something reports them); `setVehicle(next)` replaces it. `vehicleScene`
  turns it into open doors and lit lamps, `vehicleIssues` into the problems the status line counts and `issueParts`
  into the parts drawn in the warning tone, in every section. **A problem is a door, the tailgate or the bonnet open
  while the car is moving — nothing else the car reports**: a parked car with everything open has none, and the belt,
  the handbrake and the lamps never count (the owner's call: an open door is a state, and the belt is the instrument
  cluster's business). The status line adds the **overdue maintenance items** to that count. The Car app **counts
  problems and shows them (red parts on the model, red lines in Maintenance); it never lists them** under the status.
  `vehicleReadouts` formats the Telemetry figures: a reading nobody reports is `--`, never `0`.
- **Maintenance is the trip service's, not the renderer's.** The items live in the trip database (§5.3:
  `/api/maintenance`, `/api/odometer`) because that is the one SQLite store and the service that will know the
  odometer. `useMaintenance()` (`src/hooks/useMaintenance.ts`) is the usual service-or-mock feed (5 s health probe,
  refetch when `state.maintenance.revision` moves on the SSE stream); `CarView` calls it once, counts
  `overdueCount(list)` into the status and hands the feed to every panel (`CarPanelProps.maintenance`). Where an item
  stands is **always the service's answer** — the renderer only words it (`maintenance/wording.ts`: "in 3 months ·
  in 4,200 km", "12 days late") and steps the editor's values (`src/lib/car/maintenance.ts`). The browser mock
  (`src/lib/car/maintenance-mock.ts`, kept in `localStorage`) runs the **same pure model**, imported by relative path
  from `services/trip-service/maintenance/model.ts` — which must therefore stay free of Node imports. The catalogue's
  default intervals are round figures to start from, not Renault's schedule: the owner sets each item on the screen.
- **The Maintenance screen has no keyboard.** `MaintenancePanel` is a list → one item (`MaintenanceEditor`) → the
  kinds still to add. Dates and distances are dialled with `−`/`+` buttons that repeat while held (`Stepper`, pointer
  events only); a change is sent 450 ms after the last step, and on leaving. "Done" asks the service for the next
  deadline; "Remove" needs a second tap.
- **Nothing real feeds it yet (§3).** The only writer is the debug panel's **Vehicle** panel
  (`src/components/debug/VehiclePanel.tsx`): presets, door / lamp / flag chips, reading sliders and a "Live drive" that
  sways the readings (`src/lib/car/simulate.ts`, deterministic). Its **Odometer** slider is the exception: it is not
  part of that state, it writes to the trip service (`POST /api/odometer`, or the browser mock). It sends the whole state on every change through
  `src/lib/car/debug-link.ts` — the `debug-vehicle` IPC relay in Electron, a `BroadcastChannel` between two browser
  tabs — and `App` hands what arrives to `setVehicle` after `normalizeVehicle`. There is no "simulated" label in the
  app: the owner asked for it gone.
- Pure logic (`src/lib/car/`) is tested in `frontend/test/car-sections.test.ts`, which also checks the shipped list
  (unique ids, a name in both languages, no empty screen), and in `frontend/test/car-maintenance.test.ts`.

### 5.5 Media sources are pluggable

1. Source ids are declared in `DEFAULT_SOURCES` (`src/data/media.ts`) — currently `bluetooth`, `cd`, `jukebox`. There is **no FM/radio source**: the radio was dropped, so nothing may reintroduce one.
2. A source becomes real by adding an entry to `SOURCE_ADAPTER_FACTORIES` in **`src/hooks/useMediaSourceAdapters.ts`** implementing `MediaSourceAdapter` (`src/types/media.ts`).
3. The home now-playing player and every other consumer pick it up automatically; unknown ids fall back to `EMPTY_ADAPTER`.

### 5.6 Entertainment volume & input

- **Volume:** `EntertainmentVolumeController` in `electron/entertainment-audio.ts` is the single source of truth: range **0–30**, default **25**, default source **`bluetooth`**. It maps to `round(volume / 30 × 100)` percent and POSTs it to the **active source's** `/api/volume` only (all three sources are wired; an unregistered id falls through to `NoopVolumeBackend`, which touches nothing).
- **Never touch system/master volume** — unrelated alerts (parking sensors, navigation) must keep independent levels.
- **Music is interrupted during calls.** `CallCoordinator` calls `setInterrupted(true|false)` whenever "a call or a voice-assistant session is in progress" changes — **from `service`-mode state only** (`interruptionCommand`, `src/lib/phone/interruption.ts`): `loading` and a transient `mock` fallback send nothing, so a renderer reload or one failed probe mid-call never resumes the music over a live call; the next service frame sends the truth. `EntertainmentVolumeController.setInterrupted` pauses the active source if it is playing and resumes it afterwards **only** if it paused it and the source is still the active one. **The `bluetooth` source is never paused or resumed by the car** — the phone itself switches its media off for a call.
- **Volume-step routing:** `stepVolume(delta)` (what `useEntertainmentVolume().adjustVolume` sends) goes to the **call volume** (`POST /api/calls {action:"volume", delta}`, 0–30, default 20) while interrupted, and to the entertainment volume otherwise. One rule, decided in main, so a steering-wheel adapter gets it for free.
- **Source switching** (`entertainment:set-source` in `main.ts`) delegates to `EntertainmentVolumeController`, which serializes source transitions and volume requests. It suspends the outgoing service and resumes the incoming service via `POST /api/settings`, preserving RAM snapshots and keeping service processes (including Bluetooth/BlueZ) alive. Explicit playback `stop` remains destructive.
- **A switch always commits.** Suspending the outgoing source is best effort (one attempt, errors logged); waking the incoming one is retried (4 × 250 ms) because a freshly spawned service may still be binding its port. A failure never rolls the source back: main and the renderer must agree on the active source, and a sleeping service is woken by its next mutating request. Never reintroduce a `playback: stop` on source change — that is what wiped the jukebox state (blank player) before.
- **There is no rotary encoder and no wheel input.** The car is driven by touching the screen. There is
  no `useRotaryNavigation` any more and there must be no `wheel` / `auxclick` / middle-click handler
  anywhere in the renderer: a wheel is a *scrolling* gesture, and the old hooks `preventDefault()`-ed it
  to turn it into focus movement, which is what made lists (the queue drawer, the device list) impossible
  to scroll on the target panel. Navigation is **tap**, **drag** and, as a convenience, **arrow keys /
  Enter / Space**. The two surviving hooks are therefore keyboard-only: `useCoverFlowNavigation`
  (CoverFlow: tap + horizontal drag + arrows) and `useSettingsNavigation` (arrows step the focused
  `slider`/`stepper`, `Escape` returns to the rail). Adding a new "rotary-style" focus-cycling hook is
  the regression to avoid.
- **Touch screen first: every component must scroll with a finger.** The target is a 1920×480 capacitive panel, not a desktop, so **any** element that can overflow is finger-scrollable — and draggable with a pressed button/cursor too, since some touch stacks report only pointer events. Rules:
  1. The scroll container carries `overflow-y-auto` + `touch-pan-y` (native panning), `cursor-grab active:cursor-grabbing`, and **no visible scrollbar**: `[scrollbar-width:none] [&::-webkit-scrollbar]:hidden`.
  2. Wrap it in the shared `useDragToScroll` (`src/hooks/useDragToScroll.ts`) as the fallback for stacks that do not pan natively; it also swallows the click that ends a drag so rows are not activated mid-scroll. A drag that starts on an `input` / `textarea` / `select` is left to that control (a range slider is dragged itself). Never hand-roll a second drag-to-scroll.
  3. Give it a real bounded height (`min-h-0` + `flex-1`/`max-h-*` up the ancestor chain) — an unconstrained flex child never overflows, so it silently becomes unscrollable.
  4. Verify by dragging with a finger *and* with the mouse held down. A list that only responds to the wheel is broken.
- **i18n:** `src/i18n/locales/en.ts` exports the `Messages` type; `it.ts` is typed against it, and `TranslationKey` is derived. Adding a key to `en.ts` without `it.ts` is a **type error** (`pnpm build` catches it). Use `t("...")` from `useI18n()`.

### 5.7 Tests (`pnpm test`)

Native `node:test` — no jest/vitest, no new dependency. The script is
`node --import tsx --test test/*.test.ts` per workspace (tsx is already a devDependency; it resolves the
`.js` ESM specifiers used across the services to their `.ts` sources). Service suites live in
`services/test/`, renderer/electron suites in `frontend/test/`; the root `pnpm test` runs both.

| File | Covers |
| --- | --- |
| `services/test/fake-mpv.ts` | `FakeMpv implements MpvLike`: records commands (`callsTo("seek")`, `lastCall("jump")`), mirrors mpv's `paused`/`resumed`/`stopped` events, stores properties |
| `services/test/support.ts` | `apiGet` / `apiPost`, `sleep`, `waitFor` |
| `services/test/base-media-service.test.ts` | shared routing, 404/405, `HttpError` mapping, settings validation, SSE frames, suspend/resume, idle auto-suspend, `stop()` releasing the port |
| `services/test/jukebox-suspend-resume.test.ts` | **the reference example**: mocking mpv + player-level snapshot/restore, then the same flow through `POST /api/settings` |
| `services/test/cd-suspend-resume.test.ts` | disc-id verification (same disc restores, swapped disc resets, empty drive resets) via a `ScriptedDriveMonitor` |
| `frontend/test/last-playback.test.ts` | the renderer recovery memory: a state without an album must not erase it, position ticks must not re-allocate it |
| `frontend/test/dev-watch.test.ts` | the dev restart watcher: bursts coalesce into one restart, filters and dispose are honoured, a failing watch does not drop the others |
| `frontend/test/view-transitions.test.ts` | pure route direction rules and motion variants: every Home destination, return, same-route no-op, neutral app transitions, and reduced-motion crossfade |
| `services/test/fake-bluez.ts` | `FakeBluez` / `FakeAgent`: structural doubles for `BlueZClient`/`PairingAgent` — record calls, drive `changed`/`device-connected`, raise agent prompts |
| `services/test/bluetooth-devices.test.ts` | Class-of-Device classification, the phone-candidate filter (paired always listed, CoD/UUID rules, `showAll` escape hatch, blocked devices), capabilities, adapter snapshot |
| `services/test/bluetooth-phone.test.ts` | `PhoneManager`: state mapping, media follows the primary phone, scan/phone/pairing actions, "last connected wins" (the previous phone is disconnected), pairing failure → error mapping, calls answering 501 with no telephony |
| `frontend/test/settings-layout.test.ts` | the pure planner: rail order + active fallback, `showWhen` semantics, hidden/empty groups, i18n key fallback, input immutability, and the adaptation proof (a synthetic category renders completely with no `.tsx` change) |
| `services/test/settings-service.test.ts` | registry rejection (duplicates, bad ranges, **cross-category `showWhen`**), the full PATCH validation matrix, partial merge, hidden-but-writable, reset, restart persistence, auto-resume on PATCH, the injected sixth fixture category |
| `services/test/settings-store.test.ts` | round-trip, per-category corruption isolation, malformed file → all defaults, removed-field drop, re-normalisation on load, atomic write (no `*.tmp`), serialised concurrent writes |
| `services/test/settings-fixture.ts` / `settings-support.ts` | the tests-only `test-fixture` category and the `apiPatch` + start/stop harness — never imported by production code |
| `services/test/jukebox-harness.ts` | shared jukebox fixture (`withJukeboxService`, `makeLibrary`) used by the service suite and the frontend entertainment-volume suite |
| `frontend/test/entertainment-volume.test.ts` | the Electron `EntertainmentVolumeController` driving a real jukebox service through source switches, suspend and resume |
| `services/test/trip-arithmetic.test.ts` | litres from a tank or a flow, odometer resets, cost attribution, `--` rendering |
| `services/test/trip-buckets.test.ts` | window/preset resolution, the comparison window being adjacent and equal, bucket boundaries, trend comparability |
| `services/test/trip-trajectory.test.ts` | decimation (including a parked car with a live receiver), RDP, bounds, projection degeneracies |
| `services/test/trip-engine.test.ts` | the segmentation state machine: idling, short stops, 4 h away → two legs, 4 h at home → two trips, > 18 h, odometer resets, refuel detection, power-loss recovery, no GPS |
| `services/test/trip-store.test.ts` | `node:sqlite` migrations, cascade deletes, atomic recompute, parity after merge/split, restart persistence |
| `services/test/trip-service.test.ts` | every trip route over HTTP, validation, merge/split refusals, refuel pricing, suspend/resume, dev-endpoint gating |
| `services/test/settings-trip-category.test.ts` | pins the `trip` settings **field ids**, which the trip service reads by name over HTTP |
| `frontend/test/trip-view.test.ts` | the renderer's own logic: wording a delta, arrow decisions, date/duration formatting |
| `frontend/test/trip-service-integration.test.ts` | the renderer's real client against a real trip service: cards, graph, road-trip legs, map payload, merge/split |
| `services/test/telephony-model.test.ts` | the pure call rule table: allowed actions per state, capability gating, `canDial`, `pickActiveCallId` |
| `services/test/bluetooth-calls.test.ts` | `CallManager` over `FakeTelephony`: 501 without telephony, 404/409 mapping, dial/DTMF validation, persisted volume (re-sent to a phone that appears later), local mute and its reset, `inBandRing`, `isBusy` |
| `services/test/bluetooth-calls-http.test.ts` | `/api/calls` and `/api/voice-assistant` over HTTP, the dev route gating, no auto-suspend during a call, a telephony start failure not blocking Bluetooth |
| `services/test/telephony-pipewire.test.ts` | the PipeWire adapter against a scripted `TelephonyBus`: gateway tracking per primary phone, codecs, Call1 mapping, verbs, no-bus/failure paths; `PipewireCallAudio` picking the HFP node with a stubbed `pw-dump`/`wpctl` |
| `services/test/phonebook-parse.test.ts` | vCard 2.1/3.0 parsing (folds, quoted-printable, name fallbacks, call history) and phone-number normalisation/matching |
| `services/test/phonebook-manager.test.ts` | `shouldPullContacts`, cache-first publishing, versioned sync, favourites, recents cap, phone-switch races, `PhonebookStore` atomic writes |
| `services/test/phonebook-pbap.test.ts` | `PbapClient` against a fake obexd: one session per pull and its cleanup, folder versions, failures, timeouts |
| `services/test/bluetooth-phonebook-http.test.ts` | contacts/recents/favorites/sync routes, naming an incoming call from the phonebook, recents refresh after a call |
| `services/test/bluetooth-reconnect.test.ts` | `AutoReconnect`: last phone first, then recency fallback, stop on any connection, one round only, stop-during-start races |
| `frontend/test/entertainment-interruption.test.ts` | `setInterrupted` pause/resume rules (bluetooth never touched, switched source not resumed) and `stepVolume` routing |
| `frontend/test/phone-logic.test.ts` | contact search, pill visibility/variants, chime rule, formatting, the mock call reducer (incl. remote answer/hang-up), the latest-wins gate, `interruptionCommand` (service-only, no duplicate sends) |
| `frontend/test/call-pill.test.ts` | which calls the pill shows, caller initials, the chime schedule |
| `frontend/test/phone-app.test.ts` | contact sections, the in-call focus rule, `callInUse` |
| `frontend/test/bluetooth-action.test.ts` | `runBluetoothAction` (unresolved endpoint → error, origin tagging) and `pillActionError` (only call errors without a device row, only while the pill is up) |
| `frontend/test/phonebook-mode.test.ts` | `usePhonebook`'s per-mode starting lists: demo contacts in mock mode only, cleared when leaving it |
| `frontend/test/wireframe.test.ts` | the car model's pure logic: eased openings that reverse mid-way, camera arcs and pitch clamp, grid density, line and solid looks, lamp / highlight / sensor-band looks per style, clamping, the idle rule, anchor projection, quality tiers and level of detail, benchmark statistics |
| `frontend/test/wireframe-asset.test.ts` | the shipped `grand_modus.glb` against the generated manifest: contract version, every id is a node and vice versa, hinges / directions / sensor bands present, known line roles and materials, the mirrors nested under the front doors with their repeaters |
| `frontend/test/wireframe-props.test.ts` | the idling models: ids, the 30 fps / draw-once rule, sway bounds, camera framing, the stroke lettering (every glyph inside its box, a line centred where it is put), every prop builds, animates and stays inside its frame, and every settings category (service and mock) names a model that exists |
| `frontend/test/car-sections.test.ts` | the Car app's pure logic: active section and its fallback, the rail, a view as subject / preset / pose, what stands out, `still`, problem tones over accents and their diffs, the supersample factor, what a section holds open, vehicle state → model scene, what counts as a problem (open while moving, nothing else), readout formatting (`--` for no reading), `normalizeVehicle` on junk, the debug presets and the deterministic drive, and the shipped section list (unique ids, both locales, no empty screen) |
| `frontend/test/car-maintenance.test.ts` | the Maintenance screen's own logic: how far away a deadline is and how it is worded in both languages, date / number steps and their limits, a switched-on field's starting value, and the browser mock (same rules and refusals as the service, storage parsing) |
| `services/test/maintenance-model.test.ts` | the pure maintenance model: calendar arithmetic, an item's status by date and by distance, the urgency order, patch validation, what "done" does for each kind of interval |
| `services/test/maintenance-service.test.ts` | `/api/maintenance` and `/api/odometer` over HTTP on a real trip service: add / update / done / remove, 400 / 404 / 409, the odometer following telemetry, the state slice and its revision, restart persistence |
| `frontend/test/bluetooth-mode.test.ts` | the bluetooth hook's probe → mode transition (mock fallback while still loading) |

Services take injected collaborators, so no hardware is needed: `createMpv`, `drive`, `identifyDisc`,
`settings`, `installProcessHandlers: false`, `logger: createSilentLogger()`. Tests bind port `0`
(ephemeral), never a fixed port. **No test may open a real D-Bus**: every `PhoneManager` built in a test
passes `telephony: null` (or a fake), `phonebookPort: null` and `autoReconnect: false` — the defaults
open the session bus (PipeWire, obexd) or start reconnect timers, and would hang `pnpm test`.

---

## 6. Environment variables

| Variable | Default | Used by |
| --- | --- | --- |
| `JUKEBOX_PORT` | `4100` | `electron/main.ts`, `services/jukebox-service/config.ts` |
| `JUKEBOX_MUSIC_ROOT` | `~/Music` | library root (+ `library.json`, `.jukebox/artwork`) |
| `JUKEBOX_MPV_BINARY` | `which mpv` → `/usr/bin/mpv` | jukebox playback |
| `BLUETOOTH_PORT` | `4200` | `electron/main.ts`, `services/bluetooth-service/config.ts` |
| `BLUETOOTH_ARTWORK_DIR` | `$TMPDIR/renault-mmi-artwork` | AVRCP/BIP cover-art cache |
| `BLUETOOTH_SHOW_ALL_DEVICES` | unset | `1` = list computers/headsets too (phone hiding its class) |
| `BLUETOOTH_PHONEBOOK_DIR` | `~/.config/renault-mmi/phonebook/` | per-phone contacts/recents/favourites cache, `index.json` (last connection per phone, used by auto-reconnect) and `call-settings.json` (call volume) |
| `BLUETOOTH_DEV_TELEPHONY` | unset | `1` = fake telephony instead of PipeWire + mounts `POST /api/dev/telephony` |
| `VITE_BLUETOOTH_DEMO` | unset | renderer only: `1` = the bluetooth mock shows a connected demo phone instead of an idle one |
| `VITE_BLUETOOTH_BASE_URL` | unset | renderer only: point browser dev at another bluetooth service or a fake |
| `CD_PORT` | `4300` | `electron/main.ts`, `services/cd-service/config.ts` |
| `CD_DEVICE` | auto-detect `/dev/sr*` | accepts `sr0` or `/dev/sr0` |
| `CD_MPV_BINARY` | `which mpv` → `/usr/bin/mpv` | CD playback |
| `SETTINGS_PORT` | `4400` | `electron/main.ts`, `services/settings-service/config.ts` |
| `SETTINGS_STORE_PATH` | `~/.config/renault-mmi/settings.json` | settings persistence (tests always pass a temp path) |
| `TRIP_PORT` | `4500` | `electron/main.ts`, `services/trip-service/config.ts` |
| `TRIP_DB_PATH` | `~/.config/renault-mmi/trips.db` | trip database (SQLite, WAL) |
| `TRIP_DEV` | unset | trip service: `1` mounts `POST /api/dev/simulation` |
| `TRIP_DEV_SIMULATE` | unset | trip service: `1` attaches the drive simulator as well |
| `SETTINGS_BASE_URL` | unset | trip service: where to read preferences; unset runs on defaults + its cached snapshot |
| `TRIP_DEFAULT_FUEL_PRICE` | `1.85` | trip service: price the dev seed uses on the refuels it generates |
| `SERVICE_AUTO_SUSPEND` | `1` (on) | every service: `0` disables idle auto-suspend |
| `SERVICE_IDLE_TIMEOUT_MS` | `60000` | every service: idle window before auto-suspend (`0` = never) |
| `VITE_DEV_SERVER_URL` | unset in build | set by vite-plugin-electron in dev |

---

## 7. Gotchas checklist

- **Unused code fails the build.** `noUnusedLocals`/`noUnusedParameters` + `--max-warnings 0`. Keep imports and params clean.
- **Don't break the electron entry `onstart`** (§5.2) — symptom is "dev server runs but no window opens".
- **Jukebox and CD need `mpv` on PATH**; audio CDs additionally need libcdio-paranoia. Bluetooth cover art needs BlueZ ≥ 5.79 with `bluetoothd --experimental` (adds MediaPlayer1 `ObexPort`) **and** a running `obexd`; otherwise the service stays idle and the UI shows placeholder art. Many Android phones need AVRCP 1.6 enabled in Developer Options; iOS 13+ works out of the box.
- **`electron-builder.json5` is a placeholder** (`YourAppID` / `YourAppName`) and `pnpm build` invokes electron-builder — update it before packaging for real.
- **No `tailwind.config.js`** — Tailwind v4 is configured CSS-first; theme tokens live in `src/styles/*.css` and `src/index.css`. `components.json` marks shadcn "new-york", icons lucide, alias `@/components/ui`.
- **Design system:** see `DESIGN.md` (repo root — *not* `frontend/`): Chakra Petch typeface (loaded via Google Fonts in `index.html`), amber-950 background / amber-500 accent (`warm-*` tokens are used throughout components), no horizontal overflow, touch input (tap/drag) with arrow keys as a convenience. `src/references/*.png` are design reference screenshots.
- **Every component must be usable on a touch screen (§5.6).** A list, drawer or panel that can overflow must scroll with a finger *and* with a pressed-button drag, with no visible scrollbar: `overflow-y-auto touch-pan-y cursor-grab active:cursor-grabbing [scrollbar-width:none] [&::-webkit-scrollbar]:hidden` plus the shared `useDragToScroll` (`src/hooks/useDragToScroll.ts`). A container also needs a real bounded height (`min-h-0` + `flex-1` up the chain) or it never overflows and the classes do nothing. Symptom of getting this wrong: the queue drawer, the device list or the trip list only moves with the rotary wheel — which no longer exists, so that is a dead gesture.
- **Never track SSE clients with `req.on("close")`.** In modern Node that fires as soon as the *request*
  stream is drained (immediately, for a bodyless GET). The SSE hub listens on the **response** `close`
  instead; changing it back silently drops every subscriber.
- **`services/shared/service-http.ts` is load-bearing for all five services.** Route handlers `throw` instead of
  writing responses; changing `dispatch` changes every endpoint contract at once. `services/test/base-media-service.test.ts`
  is the safety net. Its `CORS_HEADERS` allow-list must keep including `PATCH`: it is not a CORS-simple
  method, so in `pnpm dev` (renderer on Vite `:5173`, service on `:4xxx`) every settings write is
  preflighted, and a missing entry fails there while direct-`fetch` tests still pass.
- **The Settings renderer must not learn any settings names.** No category id, field id, label or control
  kind may appear in `src/components/**`; the schema drives everything through `planCategories`, which is
  also the only place `showWhen` and i18n fallback are resolved (`frontend/test/settings-layout.test.ts` guards it).
  Adding a setting is one file in `services/settings-service/categories/` plus the two locale files — if a change
  needs a `.tsx` edit, the schema is being bypassed.
- **Service handlers must stay injectable.** `createMpv` / `drive` / `identifyDisc` exist so the suite runs
  without mpv, udev or a CD drive. Add new hardware touchpoints the same way rather than importing a
  spawn at the call site. The bluetooth side does this with ports (`services/bluetooth-service/ports.ts`), an
  injected `bluez`/`agent`, and a bus factory for `ArtworkService` (`() => null` in tests) — a real
  session bus there would keep the event loop alive and hang `pnpm test`.
- **Docs drift:** `docs/music.md` still claims Bluetooth and CD are unimplemented — both now have real services. Verify against code, not that doc.
- **Build outputs are separate.** `dist-electron/` holds the Electron main/preload bundles; `services/dist/` holds the service bundles (packaged to `resources/services`). A running dev app after a service change needs the service bundle rebuilt — the root `pnpm dev` watch handles this automatically; running only `pnpm --filter modus-infotainment dev` does not.
- **`electron` is resolved explicitly in `frontend/vite.config.ts`.** `vite-plugin-electron` does not declare `electron` as a dependency or a peer — it resolves the binary from its own location with a bare require, which no package manager can wire up, and pnpm's isolated `node_modules` makes it impossible by construction (`ERR_MODULE_NOT_FOUND`). `startOrReload` resolves the package with `createRequire(<frontend>/package.json)` and hands the absolute entry to `startup()`; keep it that way instead of calling the plugin's bare `reload()` on first launch.
- **`x11` is aliased in the services build.** `dbus-next` does an unconditional `require('x11')` for the *session* bus path; the package is not installed and a bundler hoists it to a top-level ESM import, so the bluetooth service dies at load with `Cannot find package 'x11'`. `services/scripts/build.mjs` aliases it to `services/scripts/x11-stub.mjs` (default `null`), which restores dbus-next's intended fallback. Removing the alias re-breaks bluetooth startup.
- **A service is not wired by `frontend/vite.config.ts`.** Adding/renaming one means editing `services/scripts/build.mjs`, `frontend/electron/main.ts` (`SERVICES_DIST` child paths + dev-watch target), `preload.ts` and `src/services/*`.
- **The trip service has no telemetry adapter, on purpose.** `VehiclePayloadState` carries **no odometer, no fuel level and no flow rate** — only speed, RPM, gear, brake, climate, light, door and seatbelt flags. The trip domain is therefore written against an assumed odometer behind `TelemetrySource`, and a **dev-only** simulator is the only implementation. Do not "fix" this by reading the UDP frames: there is nothing in them to read. The same applies to GPS — `LocationSource` has no implementation, while the trajectory pipeline that consumes it is complete and tested.
- **The trip database directory is created by `TripStore`, not by `node:sqlite`.** `node:sqlite` creates the *file* but not the directory holding it, and the default location is `~/.config/renault-mmi/trips.db`. Without the explicit `mkdirSync` the service dies at boot with `unable to open database file` — and because Electron spawns services with `stdio: 'ignore'`, it dies **silently**: the four other services come up and only `:4500` is missing. Keep the `mkdirSync` in the `TripStore` constructor.
- **Services are spawned through `spawnService`, which waits out a dev build.** `app.whenReady()` runs while the services watch is still writing bundles, so an entry can be missing (or briefly absent while its output directory is emptied and rewritten). A child spawned against a missing `index.js` exits at once, and with `stdio: 'ignore'` nothing is printed — the only symptom is that one port never opens. Do not replace `spawnService` with a bare `spawn`.
- **`isDev` in `electron/main.ts` is declared with the other constants, above `startTripService`.** A `const` read from a function that runs during `app.whenReady()` is in its temporal dead zone if it is declared further down the file, so the spawn throws and is skipped — again silently.
- **`node:sqlite`, not `better-sqlite3`.** It is a Node builtin and was verified working in both the system Node and the Node Electron exposes to spawned children (`ELECTRON_RUN_AS_NODE=1`). A native module here would need externalising in `build.mjs` and shipping prebuilt per target. `services/test/trip-service.test.ts` and `trip-store.test.ts` are the safety net.
- **Trip money is derived at read time, never stored per trip.** A litre costs whatever price was in force when it burned, so a corrected price re-costs history. Storing a per-trip cost would leave stale totals behind after a price correction, which is why there is no `fuel_cost` column on `trip_stages`.
- **A trip only ends on the next ignition.** A car parked for the night keeps an open trip until it drives again (appending a leg) or the service restarts and boot recovery closes it. Do not "simplify" this by finalizing on the dwell timeout — that is exactly what turns a road trip into two trips.
- **`EventSource` is not a global in the service runtime.** Not in Node, and not in the Node Electron runs for spawned children. The trip service polls the settings service instead; do not reach for a stream there without checking `typeof EventSource` first.
- **Phone telephony lives on the *session* bus, BlueZ on the *system* bus.** Calls go through PipeWire's `org.pipewire.Telephony` (`telephony/pipewire.ts`) and contacts through obexd's PBAP (`phonebook/pbap.ts`), both on the car user's **session** D-Bus; BlueZ, pairing and AVRCP stay on the system bus. A service started outside the user session (no `DBUS_SESSION_BUS_ADDRESS`) keeps Bluetooth working but reports `calls.supported: false` and a phonebook error. Telephony is started without being awaited: a start failure (or a session bus that never answers) is logged and never blocks or delays Bluetooth booting. The auto-reconnect round starts on the **first BlueZ availability** (not at service start, when the device list may still be empty) and pages paired, trusted devices of kind `phone` only. A PipeWire restart is detected through `NameOwnerChanged` (`arg0='org.pipewire.Telephony'`): the object mirror is cleared and re-read, and a removed path drops its whole subtree — without that, a crashed PipeWire leaves ghost calls behind. Setup: `docs/raspberry-pi.md`.
- **PipeWire ≤ 1.6.9 has no `BVRA` and no in-band-ring report.** The voice assistant capability is therefore always `false` on real hardware (`POST /api/voice-assistant` → 501, the UI says "not supported"); a future backend that supports it lights it up with no renderer change. `calls.inBandRing` is a heuristic — an incoming call while the SCO transport is already active — and the renderer plays its own chime otherwise.
- **Microphone mute is local, not HFP.** The Telephony API cannot mute the uplink, so `telephony/pw-audio.ts` finds the phone's bluez5 HFP **`Audio/Sink` uplink node** (car → phone) in `pw-dump` and runs `wpctl set-mute`; `muted` is published only after that succeeds — or when no such node exists yet (dialing/alerting before SCO is up, or SCO already torn down), in which case the port no-ops. `CallManager` therefore re-applies the published state when a call starts (unmute, clearing a route mute WirePlumber may have restored) and on every SCO transport rising edge, so a mute pressed before the node existed reaches the microphone. Reset when the last call ends. `pw-dump` and `wpctl` must be on `PATH`.
- **Call ids are D-Bus object paths** (e.g. `/org/pipewire/Telephony/ag1/call1`). They travel in JSON bodies only (`{ callId }`), never in a URL segment — that is why there is no `/api/calls/:id`.
- **The dev telephony is a different backend, not a flag on the real one.** `BLUETOOTH_DEV_TELEPHONY=1` swaps PipeWire for `telephony/fake.ts` (no real calls at all); the dev route answers 409 if the fake is not installed and 404 when the flag is unset.
- **Custom opencode agents** live in `.opencode/agents/`: `infotainment-ux-architect` (UI components), `react-architect` (refactors), `electron-react-auditor` (review), `test-suite-architect` (tests, see §5.7).

---

## 8. Where to make common changes

| Change | Touch these |
| --- | --- |
| Add/modify a UI screen | `src/components/views/*` + `src/App.tsx` switch + `NAV_ORDER` |
| Add or change a Settings / phone-screen model | a builder in `src/wireframe/props/models.ts` + its id in `src/lib/wireframe/props.ts`; point a category at it with `artwork` in `services/settings-service/categories/*.ts` (and `src/data/settings.mock.ts`); look at it in `/props-preview.html` |
| Change the car model | geometry, parts, lights, sensors, anchors: `tools/car-model/model/*` (README there), then `blender -b --factory-startup --python build.py` + `python3 check_glb.py` — this regenerates the glb **and** `src/lib/wireframe/manifest.ts`; look: `src/lib/wireframe/style.ts` (+ `state.ts` for lit / highlighted parts); rendering: `src/wireframe/` |
| Add a full-screen app reachable from a Home tile | a `NavId` in `src/types/navigation.ts`, a target in the `targets` map in `src/App.tsx`, and the view component — leave `NAV_ORDER` alone |
| Add a section to the Car app | a panel in `src/components/views/car/sections/`, an entry in `CAR_SECTIONS` (`sections/index.ts`: `stage` = how the car is shown, `null` = no car), its name under `car.section` in both locale files |
| Feed the Car app real vehicle data | call `setVehicle` (`src/hooks/useVehicle.ts`) with a `VehicleState` from the real source, where `App` does it for the debug link today; the decode belongs in Electron main on top of `electron/udp-probe.ts` |
| Change what counts as a problem, or a Telemetry reading | `vehicleIssues` / `vehicleReadouts` in `src/lib/car/vehicle.ts` (a new reading also needs its label under `car.telemetry` and a slider in the debug `VehiclePanel`) |
| Simulate the car | the debug window's **Vehicle** panel; presets and the drive live in `src/lib/car/simulate.ts` |
| Add a kind of maintenance item, or change a default interval | `MAINTENANCE_KINDS` / `MAINTENANCE_CATALOGUE` in `services/trip-service/maintenance/model.ts`, its name under `car.maintenance.kind` in both locale files and in `KIND_LABEL` (`src/components/views/car/maintenance/wording.ts` — a missing one is a type error) |
| Change when something is "soon" or how "done" rolls a deadline | `SOON_DAYS` / `SOON_KM` / `completeItem` in the same `model.ts` — never in the renderer |
| Feed the real odometer | call the trip service's `observeOdometer` from the telemetry adapter (it already does for `TelemetrySource` samples); the debug slider and `POST /api/odometer` are the stand-in |
| Change what is under the bonnet | `tools/car-model/model/engine_bay.py`, then rebuild the model |
| Change trip segmentation / fuel / cost | `services/trip-service/trip/*.ts` (pure) + `engine.ts` for the state machine; keep the arithmetic out of `routes.ts` |
| Add a trip metric or graph series | `services/trip-service/query.ts` + `types.ts`, then render it — the renderer must not aggregate |
| Change how a drive is simulated | `services/trip-service/telemetry/simulator.ts` (deterministic; no `Math.random`, no wall clock inside the generator) |
| Add a media source | `src/data/media.ts` → `SOURCE_ADAPTER_FACTORIES` (§5.5); a service module if it needs a backend |
| Add a service | new `services/*-service/` class extending `BaseMediaService` + `createRoutes()` + entry in `services/scripts/build.mjs` + spawn/stop and dev-watch in `frontend/electron/main.ts` + preload global + `src/services/*` |
| Add an endpoint | a handler in that service's `createRoutes()`; `throw new HttpError(...)` for errors, `sendJson(res, …)` for success |
| Change bluetooth discovery/pairing | `services/bluetooth-service/pairing.ts` / `phone.ts` (policy) — keep `bluez.ts` the only D-Bus file |
| Change call rules (which buttons a call offers, when dialing is allowed) | `services/bluetooth-service/telephony/model.ts` only — the service and the renderer's mock both use it; the UI renders each call's `actions` |
| Add a telephony backend (oFono, a newer PipeWire with `BVRA`) | a new `TelephonyPort` (`telephony/port.ts`) wired in `PhoneManager`'s constructor; keep all its D-Bus code in that one adapter file, like `telephony/pipewire.ts` |
| Change contacts / recents sync | `services/bluetooth-service/phonebook/manager.ts` (policy), `sync.ts` (when to pull), `pbap.ts` (the only obexd file) |
| Change the phone app UI | `src/components/views/phone/*` + pure logic in `src/lib/phone/*` (tested); the global call UI is `src/components/phone/CallPill.tsx` |
| Change suspend/resume | the service's `onSuspend`/`onResume` + its player snapshot type; keep the base state machine untouched |
| Add a string | `src/i18n/locales/en.ts` **and** `it.ts` |
| Add vehicle telemetry to the UI | build on `electron/udp-probe.ts` (main-process decode → IPC) — the renderer has no CAN knowledge today |
| Add a CAN signal | regenerate from `can-decoder/grand_modus.dbc`; never edit generated C |

---

## 9. Reference docs

| File | Contents |
| --- | --- |
| `README.md` | project overview / requirements |
| `DESIGN.md` | typography, amber palette, layout rules |
| `REQUIRMENTS.MD`, `USEFUL_SOURCE.MD` | original requirements and references |
| `docs/can-decoder.md` | CAN decoder pipeline and threading detail |
| `docs/music.md` | media view design (**stale** on source status) |
| `docs/bluetooth.md` | bluetooth state model, pairing flow, AVRCP/BIP cover art, telephony (calls), PBAP contacts, auto-reconnect, BlueZ setup |
| `docs/app-view-transitions.md` | App-owned directional route transitions, motion tokens, clipping, reduced motion, and Home-app checklist |
| `docs/raspberry-pi.md` | target hardware, OS, packages, BlueZ / PipeWire / WirePlumber configuration and the bring-up checklist |
| `.dsh/specs/phone-app/design.md` | the phone app: telephony port, calls, PBAP contacts, auto-reconnect, call pill, music interruption, phone UI |
| `.dsh/specs/trip-service/spec.md` | trip backend: ports, segmentation, costing, windows, API, schema, env |
| `.dsh/specs/trip-computer/spec.md` / `.dsh/specs/trip-history/spec.md` | the two trip apps |

When you change architecture, ports, env vars, or an invariant above, update this file in the same change.
