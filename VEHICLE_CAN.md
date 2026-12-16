# Renault Grand Modus — Vehicle CAN Bus (OBD-II) Reference

Technical reference for the primary **vehicle CAN bus (`can0`)** on the **Renault Grand Modus Phase 2 (`x77Ph2`)**, verified via live OBD-II captures (`tools/obd_*.log`) and defined in `can-decoder/grand_modus.dbc`.

*(For the separate radio/cluster multimedia bus, see `MULTIMEDIA_CAN.md` and `can-decoder/grand_modus_multimedia.dbc`.)*

---

## 1. Bus Architecture, Wiring & Safety

- **Bitrate:** `500 kbps` (11-bit standard CAN IDs; 24 active IDs observed at ~700 frames/s).
- **Physical tap (OBD-II):**
  - Pin 6: `CAN-H`
  - Pin 14: `CAN-L`
  - Pin 5 (or 4): `GND`
  - **Termination:** Leave any `120 Ω` jumper on the MCP2515 **open** (the vehicle bus is already terminated).
- **Safety invariant:** Never inject or replay broadcast frames on `can0`. On the Raspberry Pi, configure `can0` in hardware **`listen-only`** mode during normal driving:
  ```bash
  sudo ip link set can0 type can bitrate 500000 listen-only on
  ```
  Only switch out of `listen-only` if running standard OBD-II/UDS diagnostics (`0x7DF`/`0x7E0..0x7E7`) while stationary (`ABS_VEHICLE_SPEED == 0` and `PARKING_BRAKE == 1`).

---

## 2. Decoded Messages & Signals (`can-decoder/grand_modus.dbc`)

All signals in `grand_modus.dbc` use **Motorola big-endian (`@0+`)** bit numbering.

### `0x0C2` (`194`) — `STEERING` *(6 B, ~11 ms)*
Present even on vehicles **without ESP** (electric power steering / DAE `10716`).

| Signal | Bits | Formula / Unit | Notes |
| :--- | :--- | :--- | :--- |
| `STEERING_ANGLE` | `7\|16@0+` (B0..B1) | `(raw − 32767) × 0.1` `deg` | Centered at `0x7FFF` (`0.0°`). Verified `−533.9°` (left) to `+242.8°` (right). |
| `STEERING_VELOCITY` | `23\|16@0+` (B2..B3) | `raw − 32767` | Signed steering rotation rate. |

### `0x181` (`385`) — `ENGINE` *(8 B, ~10 ms)*

| Signal | Bits | Formula / Unit | Notes |
| :--- | :--- | :--- | :--- |
| `ENGINE_RPM` | `7\|16@0+` (B0..B1) | `raw × 0.125` `RPM` | Verified `0` (off), `800–870` (idle), up to `3569 RPM`. |
| `THROTTLE_PEDAL` | `31\|8@0+` (B3) | `0..255` raw | `0x10` at rest, rises smoothly with accelerator (`0x58` at 3569 RPM). Also mirrored in `0x161` B4. |
| `CLUTCH_PEDAL` | `40\|1@0+` (B5 b0) | `0` / `1` | `0x2C` released → `0x2D` pressed. |
| `VEHICLE_SPEED` *(legacy)* | `63\|8@0+` (B7) | `km/h` | **Caveat:** Remains `0` while driving on this Grand Modus Ph2. Use **`0x354` `ABS_VEHICLE_SPEED`** instead (kept in DBC for backwards compatibility with generated C code until regenerated). |

### `0x215` (`533`) — `GEARBOX` *(6 B, ~22 ms)*

| Signal | Bits | Formula / Unit | Notes |
| :--- | :--- | :--- | :--- |
| `REVERSE_GEAR` | `14\|1@0+` (B1 b6) | `0` / `1` | `1` when reverse gear is engaged. |

### `0x284` (`644`) & `0x285` (`645`) — `ABS_WHEELS_FRONT` / `ABS_WHEELS_REAR` *(8 B, ~25–65 ms)*

| Message / Signal | Bits | Formula / Unit | Notes |
| :--- | :--- | :--- | :--- |
| `0x284` `WHEEL_SPEED_FR` | `7\|16@0+` (B0..B1) | `raw × 0.005` `km/h` | Front wheel speed (`0xFFFF` = invalid during cranking). |
| `0x284` `WHEEL_SPEED_FL` | `23\|16@0+` (B2..B3) | `raw × 0.005` `km/h` | Front wheel speed (shows cornering differential). |
| `0x284` `VEHICLE_SPEED_ABS_284` | `39\|16@0+` (B4..B5) | `raw × 0.01` `km/h` | Matches `0x354` `ABS_VEHICLE_SPEED` identically. |
| `0x285` `WHEEL_SPEED_RR` | `7\|16@0+` (B0..B1) | `raw × 0.005` `km/h` | Rear wheel speed (`0xFFFF` = invalid during cranking). |
| `0x285` `WHEEL_SPEED_RL` | `23\|16@0+` (B2..B3) | `raw × 0.005` `km/h` | Rear wheel speed. |

### `0x354` (`852`) — `ABS_SPEED_BRAKE` *(8 B, ~43 ms)*
Primary source for **vehicle speed**, **fine distance**, and **brake pedal**.

| Signal | Bits | Formula / Unit | Notes |
| :--- | :--- | :--- | :--- |
| `ABS_VEHICLE_SPEED` | `7\|16@0+` (B0..B1) | `raw × 0.01` `km/h` | Verified `0.00` to `8.83 km/h` in maneuver. **Filter out `0xFFFF`** (`655.35 km/h`) emitted briefly during engine crank/ABS init. |
| `DISTANCE_PULSES` | `23\|16@0+` (B2..B3) | `0..65535` counter | High-resolution rolling distance counter for trip integration. |
| `BRAKE_PEDAL` | `52\|1@0+` (B6 b4) | `0` / `1` | `0x04` released → `0x14` pressed (mirrored in `0x35D` B4 b4). |

### `0x374` (`884`) — `CLIMATE` *(3 B, ~53 ms)*

| Signal | Bits | Formula / Unit | Notes |
| :--- | :--- | :--- | :--- |
| `REAR_DEFROSTER` | `11\|1@0+` (B1 b3) | `0` / `1` | Rear window defroster active. |
| `AIR_CONDITIONING` | `12\|1@0+` (B1 b4) | `0` / `1` | A/C compressor request/active. |
| `FAN_ACTIVE` | `13\|1@0+` (B1 b5) | `0` / `1` | Cabin blower fan active. |

*(On manual-climate models, temperature and air distribution knobs are mechanical cables and do not appear on CAN.)*

### `0x551` (`1361`) — `ENGINE_TEMP_FUEL` *(7 B, ~100 ms)*

| Signal | Bits | Formula / Unit | Notes |
| :--- | :--- | :--- | :--- |
| `COOLANT_TEMP` | `7\|8@0+` (B0) | `raw − 40` `°C` | Verified live warm-up `15 °C → 17 °C → 33 °C → 38 °C`. |
| `FUEL_CONSUMPTION_CNT` | `15\|8@0+` (B1) | `raw × 80` `mm³` | 8-bit wrapping cumulative fuel counter (`0..255`). Compute `delta = (cur - prev) & 0xFF`; each tick = `0.00008 L` (`80 mm³`). Verified ~`0.64 L/h` at idle and `10.7 mL` over a 60 s maneuver. |

### `0x5C5` (`1477`) — `BRAKES` *(8 B, ~100 ms)*

| Signal | Bits | Formula / Unit | Notes |
| :--- | :--- | :--- | :--- |
| `PARKING_BRAKE` | `2\|1@0+` (B0 b2) | `0` / `1` | Handbrake engaged. |
| `ODOMETER_KM` | `15\|24@0+` (B1..B3) | `km` | Total vehicle odometer (24-bit BE). Verified exact match (`0x02F2EB` = `193,259 km`; also broadcast every 3 s in `0x715` B0..B2). |
| `FUEL_LEVEL_RAW` | `63\|8@0+` (B7) | `0..255` raw | Candidate tank level (`0x1D..0x1E` = `29..30` at ~half tank + reserve on ~50 L tank). |

### `0x60D` (`1549`) — `LIGHTS_AND_DOORS` *(8 B, ~86 ms)*

| Signal | Bits | Formula / Unit | Notes |
| :--- | :--- | :--- | :--- |
| `LOW_BEAMS` | `1\|1@0+` (B0 b1) | `0` / `1` | Verified `0x06` with `PARKING_LIGHTS` ON. |
| `PARKING_LIGHTS` | `2\|1@0+` (B0 b2) | `0` / `1` | Side/position lights. |
| `DOOR_DRIVER` | `3\|1@0+` (B0 b3) | `0` / `1` | Verified live: `0x06` closed → `0x0E` open. |
| `DOOR_PASSENGER` | `4\|1@0+` (B0 b4) | `0` / `1` | Passenger door open. |
| `DOOR_REAR_LEFT` | `5\|1@0+` (B0 b5) | `0` / `1` | Rear left door open. |
| `DOOR_REAR_RIGHT` | `6\|1@0+` (B0 b6) | `0` / `1` | Rear right door open. |
| `TRUNK` | `7\|1@0+` (B0 b7) | `0` / `1` | Tailgate/trunk open. |
| `FRONT_FOG_LIGHTS` | `8\|1@0+` (B1 b0) | `0` / `1` | Front fog lamps. |
| `HIGH_BEAMS` | `11\|1@0+` (B1 b3) | `0` / `1` | High beams (`0x16 → 0x1E`). |
| `TURN_SIGNAL_LEFT` | `13\|1@0+` (B1 b5) | `0` / `1` | Left blinker. |
| `TURN_SIGNAL_RIGHT` | `14\|1@0+` (B1 b6) | `0` / `1` | Right blinker. |
| `REAR_FOG_LIGHT` | `18\|1@0+` (B2 b2) | `0` / `1` | Rear fog lamp. |
| `OUTSIDE_TEMP` | `39\|8@0+` (B4) | `raw − 40` `°C` | Verified exact match (`0x2F` = `47 − 40` = `7 °C`). |
| `COOLANT_TEMP_MIRROR` | `47\|8@0+` (B5) | `raw − 40` `°C` | Mirrors `0x551` `COOLANT_TEMP`. |
| `ENGINE_RUNNING` | `55\|1@0+` (B6 b7) | `0` / `1` | Verified live: `0x11` engine off → `0x91` engine running. |

### `0x625` (`1573`) — `BATTERY_STATUS` *(6 B, ~104 ms)*

| Signal | Bits | Formula / Unit | Notes |
| :--- | :--- | :--- | :--- |
| `BATTERY_VOLTAGE_RAW` | `23\|8@0+` (B2) | `0..255` raw | `0xB3` (~12.1 V ignition ON, engine off) → `0xEC..0xF2` (~14.0 V alternator charging). |

### `0x645` (`1605`) — `DASH_ILLUMINATION` *(5 B, ~104 ms)*

| Signal | Bits | Formula / Unit | Notes |
| :--- | :--- | :--- | :--- |
| `DASH_DIMMER_LEVEL` | `15\|8@0+` (B1) | `0..255` raw | `0xFF` (lights off / full day) → `0x4F` (lights on / night dimmer). Useful for automatic HMI brightness/theme switching. |

### `0x651` (`1617`) — `SAFETY` *(2 B, ~165 ms)*

| Signal | Bits | Formula / Unit | Notes |
| :--- | :--- | :--- | :--- |
| `SEATBELT_UNFASTENED` | `8\|1@0+` (B1 b0) | `0` / `1` | Driver seatbelt warning. |

---

## 3. Regenerating the C Decoder

`can-decoder/include/grand_modus.h` and `can-decoder/src/grand_modus.c` are auto-generated from `can-decoder/grand_modus.dbc` using **cantools**:

```bash
cd can-decoder
cantools generate_c_source grand_modus.dbc
mv grand_modus.h include/ && mv grand_modus.c src/
make
```
