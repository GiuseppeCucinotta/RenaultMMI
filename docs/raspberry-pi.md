# Raspberry Pi target — requirements

The target the car will run on. The board does not exist yet; this is the checklist it must be built
to. Items marked **verify** were researched but not yet tried on real hardware.

## Hardware

| Item | Requirement | Why |
| --- | --- | --- |
| Board | Raspberry Pi 5 (4 GB minimum, 8 GB recommended) | Electron + five Node services + mpv |
| Display | Waveshare 8.8" 1920×480 capacitive touch | The UI is designed for exactly this panel, touch-first |
| Storage | NVMe (via HAT) or a high-endurance microSD, ≥ 32 GB | Music library, SQLite trip DB, phonebook cache |
| CAN | A CAN interface exposed as a SocketCAN netdev (e.g. an MCP2515/MCP2518FD HAT) | `can-decoder` reads raw CAN frames |
| GNSS / GPS | USB GNSS dongle (e.g. u-blox 7/8 or VK-162, ~15–20 €) | `gpsd` feeds 1–5 Hz fixes into `trip-service` for routes and Home Geofence |
| Optical drive | USB CD/DVD drive | CD source (`/dev/srN`) |
| Microphone | A car-cabin microphone on a USB sound card (or a USB mic) | Hands-free calls; the Pi 5 has no analogue input |
| Audio out | USB DAC or a DAC HAT feeding the car amplifier | Entertainment + call audio |
| Bluetooth | Onboard controller first; a **USB Bluetooth dongle with SCO-over-HCI** as fallback | See "Bluetooth calls" below — **verify** |
| Power | Ignition-switched supply with a safe-shutdown signal | The trip service relies on clean shutdowns; a hard cut is survivable (boot recovery) but not ideal |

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
| `gpsd`, `gpsd-clients` | distro | GNSS daemon (`127.0.0.1:2947`) read by `trip-service`'s `GpsdLocationSource` |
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

### GPS (`gpsd`) & offline OpenStreetMap tile cache

Install `gpsd` and configure `/etc/default/gpsd` so the USB GNSS receiver is started automatically at boot:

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

In packaged production builds, Electron launches `trip-service` with `TRIP_GPSD_HOST=127.0.0.1` by default (connecting to `127.0.0.1:2947`). If the dongle is unplugged, `GpsdLocationSource` retries silently in the background.

For mostly-offline driving, `trip-service` caches dark OpenStreetMap tiles on disk (`512 MB` cap, 90-day TTL, *stale-while-offline*) and automatically downloads missing tiles for recorded trips + the Home Geofence area whenever the Pi connects to any Wi-Fi/hotspot. To pre-seed the home area once before installing the Pi in the car:

```bash
pnpm --filter @renault-mmi/services map:prefetch -- --lat 44.6471 --lon 10.9252 --radius-km 20
```

### Paths and environment

| Path / variable | Default | Notes |
| --- | --- | --- |
| `JUKEBOX_MUSIC_ROOT` | `~/Music` | Music library |
| `SETTINGS_STORE_PATH` | `~/.config/renault-mmi/settings.json` | |
| `TRIP_DB_PATH` | `~/.config/renault-mmi/trips.db` | |
| `TRIP_GPSD_HOST` / `TRIP_GPSD_PORT` | `127.0.0.1` (prod) / `2947` | Live GNSS fixes via `gpsd` TCP JSON |
| `TRIP_TILE_CACHE_DIR` | `~/.config/renault-mmi/tile-cache` | Persistent dark OSM tile cache |
| `TRIP_MAP_TILE_URL` | `https://tile.openstreetmap.org/{z}/{x}/{y}.png` | Custom XYZ template (`""` = cache-only offline) |
| `BLUETOOTH_PHONEBOOK_DIR` | `~/.config/renault-mmi/phonebook/` | Per-phone contacts cache + favorites (phone app) |

See `AGENTS.md` §6 for the full environment-variable table.

## Bring-up checklist

1. Flash the Trixie-based image, enable autologin to the desktop session.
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
9. Plug in the USB GNSS receiver, confirm `gpspipe -w -n 5` emits `TPV` fixes with `mode >= 2`, and verify `GET http://127.0.0.1:4500/api/status` reports `gpsConnected: true`.
10. Pre-warm the offline OSM tile cache over home Wi-Fi (`pnpm --filter @renault-mmi/services map:prefetch -- --lat <homeLat> --lon <homeLon> --radius-km 20`).
11. Insert a CD and confirm `/dev/sr0` is detected.
12. Install the packaged app and enable it to start with the session.
