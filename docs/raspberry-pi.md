# Raspberry Pi target — requirements

The target the car will run on. The board does not exist yet; this is the checklist it must be built
to. Items marked **verify** were researched but not yet tried on real hardware.

## Hardware

| Item | Requirement | Why |
| --- | --- | --- |
| Board | Raspberry Pi 5 (4 GB minimum, 8 GB recommended) | Electron + local Node services + mpv |
| Display | Waveshare 8.8" 1920×480 capacitive touch | The UI is designed for exactly this panel, touch-first |
| Storage | **NVMe via PCIe HAT (strongly recommended)** or high-endurance microSD, ≥ 64 GB | Music library, SQLite DBs (`trips.db`, `tiles.db`), offline Italy PMTiles (~1.5–2 GB) + optional local Valhalla/OSRM routing graphs; far better random-write endurance than microSD |
| CAN | A CAN interface exposed as a SocketCAN netdev (e.g. an MCP2515/MCP2518FD HAT) | `can-decoder` reads raw CAN frames |
| GNSS / GPS | USB GNSS dongle (e.g. u-blox 7/8 or VK-162, ~15–20 €) | `gpsd` feeds 1–5 Hz fixes for trip routes, Home Geofence, and offline UTC clock sync via `chrony` |
| Rear camera | USB UVC capture / rear-view camera | Low-latency WebRTC (WHEP via `mediamtx`) reverse view — see "Rear camera" below |
| Optical drive | USB CD/DVD drive | CD source (`/dev/srN`) |
| Microphone | A car-cabin microphone on a USB sound card (or a USB mic) | Hands-free calls; the Pi 5 has no analogue input |
| Audio out | USB DAC or a DAC HAT feeding the car amplifier | Entertainment + call audio |
| Bluetooth | Onboard controller first; a **USB Bluetooth dongle with SCO-over-HCI** as fallback | See "Bluetooth calls" below — **verify** |
| Power | Ignition-switched automotive DC-DC supply + **KL15/ACC GPIO sense** + hold-up delay | Lets a hardware `PowerManager` cleanly close active trips and checkpoint SQLite WAL before power cuts |

## Operating system

- **Raspberry Pi OS 64-bit based on Debian 13 "Trixie"** (or newer). Bookworm is *not* enough: its
  PipeWire is older than 1.4 and lacks the Telephony API the phone app needs.
- Desktop session with autologin for the car user: PipeWire, WirePlumber and the session D-Bus run
  in the user session, and the phone app talks to PipeWire over that session bus.

## Packages and versions

| Package | Version | Used by |
| --- | --- | --- |
| `bluez` | ≥ 5.79 | Bluetooth service: discovery, pairing, AVRCP 1.6 |
| `bluez-obexd` (`obexd`) | same as BlueZ | AVRCP cover art (BIP) **and** contacts / call history (PBAP) |
| `pipewire`, `wireplumber`, `libspa-0.2-bluetooth` | PipeWire ≥ 1.4 | A2DP sink, HFP hands-free audio, `org.pipewire.Telephony` call control |
| `mpv` (with cdda / libcdio-paranoia support) | recent | Jukebox and CD playback |
| `udisks2`, `udev` (`udevadm`) | distro | CD drive detection, data discs |
| `can-utils` | distro | Bringing up and debugging the CAN interface |
| `gpsd`, `gpsd-clients` | distro | GNSS daemon (`127.0.0.1:2947`) for live coordinates and time reference |
| `chrony` | distro | Offline UTC clock discipline from `gpsd` shared memory (`SHM 0`) |
| `mediamtx` (optional, for rear camera) | recent | Streams USB/CSI reverse camera as low-latency WebRTC (WHEP) instead of CPU-heavy MJPEG |
| `espeak-ng` (optional, for navigation TTS) | distro | Lightweight offline voice prompts when Chromium exposes no `speechSynthesis` voices |
| `build-essential` | distro | Building `can-decoder` on the device |

Node.js does **not** need to be installed on the car for runtime: Electron spawns the services with
`ELECTRON_RUN_AS_NODE`, using the Node built into Electron (which provides `node:sqlite`). Node ≥ 22 +
pnpm are only needed to build on the device.

## System configuration

### BlueZ

`bluetoothd` must run with `--experimental` (cover-art port on `MediaPlayer1`):

```bash
sudo tee /etc/systemd/system/bluetooth.service.d/override.conf >/dev/null <<'EOF'
[Service]
ExecStart=
ExecStart=/usr/lib/bluetooth/bluetoothd --experimental
EOF
sudo systemctl daemon-reload && sudo systemctl restart bluetooth
```

`obexd` must run in the car user's session (it is D-Bus activated on most distros).

### PipeWire / WirePlumber (hands-free calls)

Drop-in `~/.config/wireplumber/wireplumber.conf.d/80-car-bluetooth.conf` (**verify** against the
installed WirePlumber version):

```
monitor.bluez.properties = {
  bluez5.hfphsp-backend = "native"
  bluez5.roles = [ a2dp_sink hfp_hf ]
  bluez5.enable-msbc = true
}
```

- `hfp_hf` makes the car the hands-free unit for the phone; `a2dp_sink` receives music.
- The bluetooth service drives calls through `org.pipewire.Telephony` on the session bus and uses
  `pw-dump` + `wpctl` (from `pipewire-bin` / `wireplumber`) to mute the cabin microphone, which the
  Telephony API cannot do. Both tools must be on `PATH` for the car user.
- Known limitation (PipeWire ≤ 1.6.9): the Telephony API has **no voice-assistant (`BVRA`)
  command** and does not report in-band ringing. The app reports the voice assistant as not
  supported and plays its own chime for phones that do not ring through the car.
- **oFono must not be installed.** An unconfigured oFono hides PipeWire's HFP profiles.
- Noise reduction / echo cancellation: load `libpipewire-module-echo-cancel` on the cabin
  microphone (WebRTC AEC + noise suppression). This is system config only; the services do not
  manage it.

### Bluetooth calls on the Pi 5 controller (verify early)

Wideband speech (mSBC) needs the controller to deliver SCO audio over HCI. Older Pi models
(Zero / BCM43438) route SCO to PCM pins by default and need vendor HCI commands; reports suggest
the Pi 5 does not, but mSBC over SCO has a history of controller-specific bugs. **First test on
the hardware:** pair a phone, place a call, and check `pw-dump` / `wpctl status` for an HFP node
using the `msbc` codec. If calls fail or fall back to narrowband, use a USB dongle known to route
SCO over HCI.

### CAN

The decoder currently binds `vcan0` (development). On the car, the HAT's interface (e.g. `can0`)
must be brought up at boot at the vehicle bus bitrate, e.g. via a systemd-networkd `.network` file.
The decoder's interface name will need to be made configurable (open item).

### GPS (`gpsd`) & offline UTC sync (`chrony`)

Install `gpsd` and configure `/etc/default/gpsd` so the USB GNSS receiver starts automatically at boot:

```
START_DAEMON="true"
USBAUTO="true"
DEVICES="/dev/ttyACM0"
GPSD_OPTIONS="-n"
```

Then enable the socket and verify live `TPV` fixes:

```bash
sudo systemctl enable --now gpsd.socket gpsd.service
gpspipe -w -n 5
```

Because an offline car head unit can boot without NTP access (or with a drained RTC backup cell),
pair `gpsd` with **`chrony`** over shared memory (`SHM 0`) so trip timestamps, maintenance
deadlines, and TLS certificates always have accurate UTC time as soon as the GNSS receiver locks:

```bash
sudo tee /etc/chrony/conf.d/gpsd.conf >/dev/null <<'EOF'
# Discipline system clock from gpsd NMEA/UBX shared memory (SHM 0) when offline
refclock SHM 0 refid GPS precision 1e-1 offset 0.2
makestep 1.0 3
EOF
sudo systemctl enable --now chrony
chronyc sources -v
```

In packaged production builds, Electron launches `trip-service` with `TRIP_GPSD_HOST=127.0.0.1` by
default (connecting to `127.0.0.1:2947`). If the dongle is unplugged, `GpsdLocationSource` retries
silently in the background.

### Offline map tiles, OSM policy compliance & PMTiles

For mostly-offline driving, `trip-service` stores raster map tiles in a single SQLite WAL database
(`~/.config/renault-mmi/tile-cache/tiles.db`, `512 MB` cap, 90-day TTL, *stale-while-revalidate*,
true LRU eviction with `pinned` protection for Home Geofence tiles).

- **OSM Tile Usage Policy compliance:** the public `tile.openstreetmap.org` servers prohibit heavy
  bulk scraping. Both `TilePrefetcher` and `map:prefetch` enforce a ≥ 500 ms delay between requests
  on default OSM, send conditional `If-None-Match` / `If-Modified-Since` (`304`) revalidations, and
  abort immediately with long backoff on HTTP `429` (≥ 30 min) or `403` (6 h). Keep home pre-warm
  radii modest (`--radius-km 10`) on default OSM, or point `TRIP_MAP_TILE_URL` at a self-hosted
  tile server or commercial XYZ provider (supports `{s}`, `{z}`, `{x}`, `{y}`).
- **Recommended full-offline path (PMTiles):** for large regions and the planned turn-by-turn
  Navigation app (`docs/superpowers/plans/2026-12-27-navigation-app.md`), store an offline
  **PMTiles** vector extract (e.g. Italy ~1.5–2 GB) on NVMe and render locally with MapLibre GL JS
  — zero upstream requests, crisp Heading-Up labels, and full OSM policy compliance.

To pre-seed a modest home neighbourhood into `tiles.db` once over home Wi-Fi:

```bash
pnpm --filter @renault-mmi/services map:prefetch -- --lat 44.6471 --lon 10.9252 --radius-km 10
```

### Storage endurance (`noatime`, microSD vs NVMe)

- **Prefer NVMe over microSD:** a Pi 5 PCIe NVMe HAT eliminates SD card wear concerns and easily
  holds the music library, SQLite databases, offline Italy PMTiles (~1.5–2 GB), and future local
  Valhalla/OSRM routing graphs (~2–3 GB).
- **If booting from microSD:** mount the root/data partition with `noatime,commit=60` in
  `/etc/fstab` to avoid write amplification on every file read, configure `journald` with
  `Storage=volatile` (or cap `SystemMaxUse=32M`), and keep `tiles.db` in SQLite WAL mode (our tile
  cache already throttles `last_accessed_at` touches to once per hour to protect flash endurance).

### Rear camera (WebRTC WHEP via `mediamtx`)

Do **not** stream the reverse camera to Electron as raw HTTP MJPEG: high-frame-rate MJPEG burns CPU
decoding JPEGs in Chromium, adds frame jitter, and competes with Three.js / audio on the Pi 5.
Instead, run **`mediamtx`** locally as a systemd service to ingest the USB UVC / CSI camera
(H.264) and publish a loopback **WebRTC (WHEP)** endpoint (e.g. `http://127.0.0.1:8889/rear/whep`).
Electron plays it natively in a `<video>` element with hardware decode and < 150 ms glass-to-glass
latency.

### Ignition power & KL15 / ACC GPIO sense

Automotive power cuts cleanly only when the OS knows the key turned off before the 5 V rail drops:

- Wire the car's ignition-switched **KL15 / ACC** 12 V signal through an automotive-grade
  optocoupler (or protected resistor divider + TVS diode clamping load-dump transients) into a Pi 5
  GPIO input (e.g. `GPIO17`, active-low/high with debounce), paired with a DC-DC buck converter
  that holds 5 V on the Pi for 15–30 s after KL15 drops.
- A hardware `PowerManager` daemon watching that GPIO pin detects ignition-off, signals Electron /
  `trip-service` (`SIGTERM`) so the active driving stage is finalized and SQLite WAL files
  (`trips.db`, `tiles.db`) are cleanly checkpointed, and then runs `systemctl poweroff` before the
  buck converter cuts power.

### Paths and environment

All Electron processes, standalone Node services, and CLI utilities (`map:prefetch`) resolve
persistent data through one unified directory (`services/shared/paths.ts`):
`~/.config/renault-mmi` (overridable via `RENAULT_MMI_DATA_DIR` or `XDG_CONFIG_HOME`).

| Path / variable | Default | Notes |
| --- | --- | --- |
| `RENAULT_MMI_DATA_DIR` | `~/.config/renault-mmi` | Unified root for Electron, services, and CLIs |
| `JUKEBOX_MUSIC_ROOT` | `~/Music` | Music library |
| `SETTINGS_STORE_PATH` | `~/.config/renault-mmi/settings.json` | |
| `TRIP_DB_PATH` | `~/.config/renault-mmi/trips.db` | SQLite WAL trip & maintenance database |
| `TRIP_GPSD_HOST` / `TRIP_GPSD_PORT` | `127.0.0.1` (prod) / `2947` | Live GNSS fixes via `gpsd` TCP JSON |
| `TRIP_TILE_CACHE_DIR` | `~/.config/renault-mmi/tile-cache` | Holds persistent SQLite `tiles.db` |
| `TRIP_MAP_TILE_URL` | `https://tile.openstreetmap.org/{z}/{x}/{y}.png` | Custom XYZ template (`{s}`, `{z}`, `{x}`, `{y}`; `""` = cache-only offline) |
| `BLUETOOTH_PHONEBOOK_DIR` | `~/.config/renault-mmi/phonebook/` | Per-phone contacts cache + favorites (phone app) |

See `AGENTS.md` §6 for the full environment-variable table.

## Bring-up checklist

1. Flash the Trixie-based image (ideally onto NVMe; if on microSD, add `noatime,commit=60` in `/etc/fstab`), enable autologin to the desktop session.
2. Install the packages above; check `bluetoothctl --version` ≥ 5.79 and `pipewire --version` ≥ 1.4.
3. Apply the BlueZ override and the WirePlumber drop-in; make sure oFono is absent.
4. Pair a phone, play music (A2DP), then place a call and confirm the `msbc` codec.
5. During that call, confirm the audio is linked **both ways**: the caller is heard on the car
   speakers (phone → speakers) and hears the cabin microphone (cabin mic → phone). `pw-link -l`
   should show the bluez5 HFP source linked to the output and the mic linked to the HFP
   `Audio/Sink` uplink node.
6. Confirm the mute survives SCO churn: press Mute while dialing (before the call connects) and
   check the caller cannot hear the cabin once it does; end a muted call, then start a new one and
   check the microphone is live again (WirePlumber may restore a route mute; the service re-applies
   the published state when a call starts and whenever the SCO transport comes up).
7. On Android, count the PBAP permission prompts on first pairing ("allow access to contacts and
   call history"): it should be asked once and, once allowed, not again on reconnect. Record the
   count per phone model if it is more.
8. Bring up the CAN interface; replay `can-decoder/test/urbano.log` to check the decoder.
9. Plug in the USB GNSS receiver, confirm `gpspipe -w -n 5` emits `TPV` fixes with `mode >= 2`,
   verify `chronyc sources -v` locks onto `SHM 0 (GPS)` offline, and check `GET http://127.0.0.1:4500/api/status` reports `gpsConnected: true`.
10. Pre-warm the offline SQLite tile cache over home Wi-Fi (`pnpm --filter @renault-mmi/services map:prefetch -- --lat <homeLat> --lon <homeLon> --radius-km 10`).
11. Verify KL15 / ACC GPIO ignition-off triggers clean `SIGTERM` shutdown and SQLite WAL checkpoint before the hold-up timer cuts 5 V power.
12. Insert a CD and confirm `/dev/sr0` is detected.
13. Install the packaged app and enable it to start with the session.
