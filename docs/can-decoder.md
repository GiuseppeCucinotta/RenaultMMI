# CAN decoder

The CAN decoder (`can-decoder/`) is a C11 daemon that runs on the Raspberry Pi 5
and reads the Renault Grand Modus vehicle CAN bus. It decodes all 13 messages
defined in `grand_modus.dbc` into a packed 54-byte binary snapshot
(`VehiclePayloadV2`) and publishes it over loopback UDP for downstream services
(`vehicle-service`, `trip-service`, debug probe).

It does not transmit on the bus — it only observes frames and relays state.

## Architecture

The daemon is organised as a pipeline of cooperating threads:

```
CAN bus (vcan0 / can0)
   │  raw frames (struct can_frame, 200 ms SO_RCVTIMEO)
   ▼
receiver thread ──► ring buffer (4096 slots) ──► decoder threads (x4)
                                                        │
                                                        │  decoded fields
                                                        ▼
                                             VehicleState (mutex-guarded)
                                                        │
                                                        │  snapshot @ 1..60 Hz (default 20 Hz)
                                                        ▼
                                             UDP sender thread ──► 127.0.0.1:4000
```

### 1. Receiver thread (`receiver_can.c`)

Opens a raw `AF_CAN` socket bound to the configured interface (`vcan0` by
default) with a **200 ms** `SO_RCVTIMEO` receive timeout so an idle bus does not
spin the CPU, and pushes received `struct can_frame` entries into the ring
buffer.

### 2. Ring buffer (`ring_buffer.c`)

Implements a fixed-size, thread-safe circular buffer of 4096 raw frames
(`N_FRAMES`) guarded by a mutex and two condition variables (`not_full`,
`not_empty`).

### 3. Decoder threads (`can_decoder.c`)

Four worker threads (`WORKERS = 4`) drain the ring buffer and dispatch each
frame through `decoder_process_frame()`.

The 11-bit dispatch table (`can_table[2048]`) maps every known standard CAN ID
to its cantools-backed wrapper and exact expected DLC. Non-standard frames
(extended/RTR/ERR), unknown IDs, and frames with a mismatched DLC are rejected
without mutating state. Each successful decode updates `global_vehicle.state`
under `global_vehicle.mutex` and sets the corresponding bit in `valid_mask`.

### 4. UDP sender thread (`udp_sender.c`)

Takes a thread-safe snapshot via `decoder_snapshot()`, increments `frame_seq`
monotonically, and sends the 54-byte `VehiclePayloadV2` datagram to
`127.0.0.1:<port>` at the configured publish rate (default **20 Hz**, range
`1..60 Hz`). When `-v` is enabled, it prints a thread-safe summary line to
stdout at ~2 Hz.

## The 13 CAN messages

The unpack layer (`include/grand_modus.h`, `src/grand_modus.c`) is
auto-generated from `can-decoder/grand_modus.dbc` via **cantools 41.4.1**
(`can-decoder/.venv/`). Never hand-edit the generated files — regenerate them
whenever `grand_modus.dbc` changes:

```bash
cd can-decoder
./.venv/bin/cantools generate_c_source grand_modus.dbc
mv grand_modus.h include/ && mv grand_modus.c src/
```

| Message | CAN ID | DLC | `valid_mask` bit | Decoded signals |
| --- | --- | --- | --- | --- |
| `STEERING` | `0x0C2` | 6 | `b0` (`VALID_STEERING`) | `STEERING_ANGLE` (0.1° decideg, clamped `[-7200, 7200]`), `STEERING_VELOCITY` |
| `ENGINE` | `0x181` | 8 | `b1` (`VALID_ENGINE`) | `ENGINE_RPM` (raw, ×0.125 RPM), `THROTTLE_PEDAL`, `CLUTCH_PEDAL` |
| `GEARBOX` | `0x215` | 6 | `b2` (`VALID_GEARBOX`) | `REVERSE_GEAR` |
| `ABS_WHEELS_FRONT` | `0x284` | 8 | `b3` (`VALID_ABS_FRONT`) | `WHEEL_SPEED_FL`, `WHEEL_SPEED_FR` (raw, ×0.005 km/h; `0xFFFF` preserved) |
| `ABS_WHEELS_REAR` | `0x285` | 8 | `b4` (`VALID_ABS_REAR`) | `WHEEL_SPEED_RL`, `WHEEL_SPEED_RR` (raw, ×0.005 km/h; `0xFFFF` preserved) |
| `ABS_SPEED_BRAKE` | `0x354` | 8 | `b5` (`VALID_ABS_SPEED_BRAKE`) | `ABS_VEHICLE_SPEED` (raw, ×0.01 km/h; `0xFFFF` preserved), `DISTANCE_PULSES`, `BRAKE_PEDAL` |
| `CLIMATE` | `0x374` | 3 | `b6` (`VALID_CLIMATE`) | `AIR_CONDITIONING`, `REAR_DEFROSTER`, `FAN_ACTIVE` |
| `ENGINE_TEMP_FUEL` | `0x551` | 7 | `b7` (`VALID_ENGINE_TEMP_FUEL`) | `COOLANT_TEMP` (°C), `FUEL_CONSUMPTION_CNT` (80 mm³/tick) |
| `BRAKES` | `0x5C5` | 8 | `b8` (`VALID_BRAKES`) | `ODOMETER_KM` (24-bit), `FUEL_LEVEL_RAW`, `PARKING_BRAKE` |
| `LIGHTS_AND_DOORS` | `0x60D` | 8 | `b9` (`VALID_LIGHTS_DOORS`) | lights (7 bits), doors & tailgate (5 bits), `OUTSIDE_TEMP` (°C), `ENGINE_RUNNING`, `COOLANT_TEMP_MIRROR` (fallback only when `0x551` has not arrived) |
| `BATTERY_STATUS` | `0x625` | 6 | `b10` (`VALID_BATTERY`) | `BATTERY_VOLTAGE_RAW` |
| `DASH_ILLUMINATION` | `0x645` | 5 | `b11` (`VALID_DASH_DIMMER`) | `DASH_DIMMER_LEVEL` |
| `SAFETY` | `0x651` | 2 | `b12` (`VALID_SAFETY`) | `SEATBELT_UNFASTENED` |

## Wire format: `VehiclePayloadV2` (54 bytes)

Packed little-endian struct (`#pragma pack(push, 1)`), verified at compile time
with `_Static_assert(sizeof(VehiclePayloadV2) == 54, ...)` and mirrored
byte-for-byte in `services/shared/vehicle-types.ts`.

| Offset | Size | Type | Field | Notes |
| --- | --- | --- | --- | --- |
| `0..1` | 2 | `uint8[2]` | `magic` | `'R'` (`0x52`), `'M'` (`0x4D`) |
| `2` | 1 | `uint8` | `version` | `2` |
| `3` | 1 | `uint8` | `reserved` | `0` |
| `4..5` | 2 | `uint16` | `valid_mask` | Bits `0..12` (`VALID_STEERING`..`VALID_SAFETY`) |
| `6..7` | 2 | `int16` | `steering_angle_decideg` | `0.1°`, clamped `[-7200, 7200]` |
| `8..9` | 2 | `int16` | `steering_velocity` | `raw - 32767`, clamped to `int16` |
| `10..11` | 2 | `uint16` | `engine_rpm_raw` | Raw `0x181` value (`× 0.125` RPM) |
| `12` | 1 | `uint8` | `throttle_pedal_raw` | `0..255` |
| `13` | 1 | `uint8` | `clutch_pedal` | `0` / `1` |
| `14` | 1 | `uint8` | `reverse_gear` | `0` / `1` |
| `15..16` | 2 | `uint16` | `wheel_speed_fl_raw` | `× 0.005` km/h (`0xFFFF` = invalid) |
| `17..18` | 2 | `uint16` | `wheel_speed_fr_raw` | `× 0.005` km/h (`0xFFFF` = invalid) |
| `19..20` | 2 | `uint16` | `wheel_speed_rl_raw` | `× 0.005` km/h (`0xFFFF` = invalid) |
| `21..22` | 2 | `uint16` | `wheel_speed_rr_raw` | `× 0.005` km/h (`0xFFFF` = invalid) |
| `23..24` | 2 | `uint16` | `abs_vehicle_speed_raw` | `× 0.01` km/h (`0xFFFF` = invalid) |
| `25..26` | 2 | `uint16` | `distance_pulses` | 16-bit rolling counter |
| `27` | 1 | `uint8` | `brake_pedal` | `0` / `1` |
| `28` | 1 | `uint8` | `climate_flags` | `b0`=AC, `b1`=rear defroster, `b2`=fan |
| `29..30` | 2 | `int16` | `coolant_temp_c` | `raw - 40` °C |
| `31` | 1 | `uint8` | `fuel_consumption_cnt` | 8-bit wrapping counter (`80 mm³`/tick) |
| `32..35` | 4 | `uint32` | `odometer_km` | 24-bit odometer in km |
| `36` | 1 | `uint8` | `fuel_level_raw` | `0..255` |
| `37` | 1 | `uint8` | `parking_brake` | `0` / `1` |
| `38` | 1 | `uint8` | `lights_flags` | `b0`=pos, `b1`=low, `b2`=high, `b3`=fog F, `b4`=fog R, `b5`=ind L, `b6`=ind R |
| `39` | 1 | `uint8` | `doors_flags` | `b0`=FL, `b1`=FR, `b2`=RL, `b3`=RR, `b4`=tailgate |
| `40..41` | 2 | `int16` | `outside_temp_c` | `raw - 40` °C |
| `42` | 1 | `uint8` | `engine_running` | `0` / `1` |
| `43` | 1 | `uint8` | `battery_voltage_raw` | `0..255` |
| `44` | 1 | `uint8` | `dash_dimmer_level` | `0..255` |
| `45` | 1 | `uint8` | `seatbelt_unfastened` | `0` / `1` |
| `46..49` | 4 | `uint32` | `frame_seq` | Monotonic UDP packet counter |
| `50..53` | 4 | `uint32` | `reserved_pad` | `0` |

## Build & unit tests

Run from `can-decoder/` (compiles with `-Wall -Wextra -std=c11 -pthread`):

```bash
make           # build can-decoder
make test      # build and run build/test_decoder (wire layout + all 13 CAN IDs)
make clean     # remove build/ and can-decoder
```

`test/test_decoder.c` asserts `sizeof(VehiclePayloadV2) == 54`, every field's
exact byte offset against `services/shared/vehicle-types.ts`, decoding of all 13
CAN IDs using real frames from `VEHICLE_CAN.md` (including `0xFFFF` sentinels
and `0x60D` coolant mirror precedence), and rejection of wrong-DLC / unknown /
extended frames without state corruption.

## CLI options & running

```
./can-decoder [-i <iface>] [-p <port>] [-r <hz>] [-v] [-h]
```

| Flag | Default | Description |
| --- | --- | --- |
| `-i <iface>` | `vcan0` | SocketCAN interface name (e.g. `can0` on the car, `vcan0` in dev) |
| `-p <port>` | `4000` | Loopback UDP destination port (`1..65535`) |
| `-r <hz>` | `20` | UDP publish rate in Hz (`1..60`) |
| `-v` | off | Print decoded vehicle state summary to stdout (~2 Hz) |
| `-h` | — | Print usage and exit |

Both `SIGINT` and `SIGTERM` trigger a clean shutdown.

To test against a virtual CAN bus:

```bash
sudo ip link add name vcan0 type vcan
sudo ip link set up vcan0

./can-decoder -i vcan0 -p 4000 -r 20 -v
# in another shell:
canplayer -I test/urbano.log
```
