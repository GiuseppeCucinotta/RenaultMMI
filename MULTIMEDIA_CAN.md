# Renault Grand Modus — Original Multimedia CAN Bus Reference

Technical reference for the factory **Renault Update List** head unit and the **integrated digital instrument cluster** (driven by a **Micronas CDC 3207G** ARM7TDMI MCU) on the Renault Grand Modus, verified via live bus captures (`tools/*.log`) and documented in `backend/grand_modus_multimedia.dbc`.

*(Note: although the Grand Modus integrates the radio text area into the central instrument cluster rather than using a standalone AFFA2++ unit, the CDC 3207G firmware speaks the same Renault Update List multimedia CAN protocol.)*

---

## 1. Bus Architecture & Wiring

The multimedia CAN bus is **physically separate** from the vehicle CAN bus (`backend/grand_modus.dbc`, OBD-II pins 6/14).

- **Physical tap:** Yellow Mini-ISO connector behind the head unit (`CAN-H` pin 13, `CAN-L` pin 12, `GND` pin 4/5).
- **Nodes & padding convention:**
  - **Display / Vehicle side** frames are padded with `0xA3` (`0x0A9`, `0x1C1`, `0x3CF`, `0x521`, `0x5B1`).
  - **Radio side** frames are padded with `0x81` (`0x121`, `0x1B1`, `0x3DF`, `0x4A9`, `0x5C1`).
- **Audio:** Audio does **not** travel over CAN. External analog audio enters via the **green Mini-ISO AUX input** (`L`, `R`, `GND`).

---

## 2. CAN IDs Overview

| ID | Direction | Purpose |
| :--- | :--- | :--- |
| `0x3CF` | Display → Radio | Wake poll (`61 12 00`, 110 ms) & heartbeat (`69 00`, 500 ms) |
| `0x3DF` | Radio → Display | Wake/init (`7A 01`, `70 1A 12 00 00 00 00 01`) & heartbeat (`79 00`, 500 ms) |
| `0x1B1` / `0x5B1` | Radio ↔ Display | Display enable (`04 52 02 FF FF`) & ACK (`74`) |
| `0x1C1` / `0x5C1` | Display ↔ Radio | Display ready/status (`02 64 0F`) & ACK (`74`) |
| `0x0A9` / `0x4A9` | Display ↔ Radio | Steering wheel satellite controls & ACK (`74`) |
| `0x121` / `0x521` | Radio ↔ Display | ISO-TP display text/icons & Flow Control (`30 01 00`) / ACK (`74`) |

---

## 3. Boot Handshake & Keep-Alive

When ignition is ON, the display is powered (showing clock and outside temperature) and listens on CAN:

1. **Wake & sync:** Radio sends `3DF: 7A 01`, `3DF: 79 00`, and `3DF: 70 1A 12 00 00 00 00 01`.
2. **Channel SYN/ACK:** Each logical channel (`0A9`, `121`, `1B1`, `1C1`) synchronizes with `0x70` (SYN) and `0x74` (ACK) on its paired ID.
3. **Display enable:** Radio sends `1B1: 04 52 02 FF FF 81 81 81` → Display replies `5B1: 74` and `1C1: 02 64 0F` → Radio ACKs `5C1: 74`.
4. **Keep-alive:** Radio must send `3DF: 79 00 81 81 81 81 81 81` every **500 ms**. If `3DF` stops, the bus goes silent and the display returns to clock/temperature only.

*(Note: with ignition completely OFF, the display sleeps and cannot be woken over CAN alone; the factory head unit wakes it via a dedicated power/wake line.)*

---

## 4. Steering Wheel Controls (`0x0A9`)

Format: `03 89 [TYPE] [CODE] A3 A3 A3 A3` (ISO-TP single frame, 3 bytes). Radio must ACK with `4A9: 74 81 81 81 81 81 81 81`.

| Control | `TYPE` (Byte 2) | `CODE` (Byte 3) | Notes |
| :--- | :---: | :---: | :--- |
| **Source DOWN** | `0x00` | `0x01` | Switches audio source |
| **Source UP** | `0x00` | `0x02` | Switches audio source |
| **Volume +** | `0x00` | `0x03` | `+0x40` (`0x43`) on hold/release |
| **Volume −** | `0x00` | `0x04` | `+0x40` (`0x44`) on hold/release |
| **Mute** | `0x00` | `0x05` | Toggles mute/pause |
| **Scroll DOWN** | `0x01` | `0x01` | 1 wheel step down |
| **Scroll UP** | `0x01` | `0x41` | 1 wheel step up (bit 6 = direction) |

---

## 5. Display Text & Icons (`0x121` ↔ `0x521`)

Messages use **ISO-TP multi-frame** transport with strict single-frame Flow Control (`521: 30 01 00` after each frame, followed by `521: 74` ACK at completion).

Two payload formats are used:
- **Text only (25 bytes, FF `10 19`):**
  ```text
  [76|7E] [PRESET] [LOC] <8-char short> 0x10 <12-char long> 0x00
  ```
- **Icons + text (28 bytes, FF `10 1C`):**
  ```text
  [77|7F] [ICON_B1] [ICON_B2] [ICON_B3] [PRESET] [LOC] <8-char short> 0x10 <12-char long> 0x00
  ```

Field details:
- **`<12-char long>`** (ASCII, space-padded) is rendered on the dot-matrix display; `<8-char short>` is kept for legacy segment displays.
- **`PRESET`**: `0x60` = none, `0x71..0x76` = preset `1..6`.
- **`ICON_B1..B3`**: Default `55 55 FF` (all off). `ICON_B1` controls the native RDS/status icons (e.g. `NEWS`, `AF`, `i-TRAFFIC`) using 2-bit pairs (`01` off, `10` on).
- **Persistence:** The display holds the last received `0x121` text indefinitely until overwritten or power-cycled.

---

## 6. CLI Tooling (`tools/cantool.py`)

```bash
# Live human-readable decode (read-only)
python3 tools/cantool.py decode

# Offline decode of a captured log
python3 tools/cantool.py decode --replay tools/test3_fm.log

# Simulate head unit and write custom text (auto-scrolls if > 12 chars)
python3 tools/cantool.py display "RENAULT MMI - CUSTOM TEXT" --icons 5555FF --seconds 0
```
