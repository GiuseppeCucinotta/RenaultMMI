# Renault Grand Modus — Original Multimedia CAN Bus Reference

Technical reference for the factory **Renault Update List** head unit and the **integrated digital instrument cluster** on the Renault Grand Modus, verified via live bus captures (`tools/*.log`) and documented in `backend/grand_modus_multimedia.dbc`.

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

*(Hardware note: the steering wheel satellite matrix converter only transmits `0x0A9` when the head unit is powered ON.)*

| Control | `TYPE` | Short Press | Hold / Long Press | Behavior in `AUX` Mode |
| :--- | :---: | :---: | :---: | :--- |
| **Source DOWN** | `0x00` | `0x01` | **`0x81`** (`+0x80`, single event) | Short switches source; **long press is ignored by radio** |
| **Source UP** | `0x00` | `0x02` | **`0x82`** (`+0x80`, single event) | Short switches source; **long press is ignored by radio** |
| **Volume +** | `0x00` | `0x03` | **`0x43`** (`+0x40`, 200 ms repeat) | Adjusts amplifier volume & shows `"VOLUME XX"` for ~2 s |
| **Volume −** | `0x00` | `0x04` | **`0x44`** (`+0x40`, 200 ms repeat) | Adjusts amplifier volume & shows `"VOLUME XX"` for ~2 s |
| **Mute** | `0x00` | `0x05` | **`0x85`** (`+0x80`, single event) | Short toggles `"PAUSE"`; **long press is ignored by radio** |
| **Scroll DOWN** | `0x01` | `0x01` | — | **Completely ignored by radio in `AUX`** |
| **Scroll UP** | `0x01` | `0x41` | — | **Completely ignored by radio in `AUX`** |

Because the factory head unit completely ignores **`01 01`**, **`01 41`**, **`00 81`**, **`00 82`**, and **`00 85`** while in `AUX`, all 5 inputs can be used directly by RenaultMMI with zero bus conflicts (no physical CAN bridge required).

---

## 5. Display Text, Icons & Internal Font (`0x121` ↔ `0x521`)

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
- **`<12-char long>`** (space-padded) is rendered on the dot-matrix cluster display (`0x00` and `0x10` are reserved delimiters). Verified internal font ranges from live `cantool.py glyphs` scan:
  - **`0x01..0x0F`, `0x11`, `0x16..0x1D`:** custom icons (tape/cassette symbols, directional arrows `0x07` ↓ / `0x08` ↑ / `0x09` → / `0x0A` ←, speakers, checkmark/tick, hollow & filled dots `○`/`●`).
  - **`0x81..0x90`, `0x99..0x9C`, `0xA1..0xA4`, `0xB1..0xBC`, `0xE1..0xE4`, `0xF9..0xFC`:** extended symbols and **lowercase letters**.
- **`PRESET`**: `0x60` = none, `0x71..0x76` = preset `1..6`.
- **`ICON_B1..B3`**: Default `55 55 FF` (or `59 55 FF` in AUX). `ICON_B1` controls RDS/status icons (`NEWS`, `AF`, `i-TRAFFIC`) via 2-bit pairs (`01` off, `10` on). `ICON_B3` bit 0 toggles single-line mode (`0xFF`) vs multi-row menu mode (`0xFE`).
- **Persistence:** The display holds the last received state indefinitely until overwritten or power-cycled.
- **Common head-unit source strings (`<12-char long>`):** `"AUX         "`, `"   PAUSE    "`, `"VOLUME 12   "`, `"RADIO FM    "`, `"MONO CD     "` (CD loading), `"CD   TR 01  "` (CD track playback), `"  ERROR CD  "`.

---

## 6. Native Multi-Row Menu Mode (`LOC = 0x80..0x91`)

The Micronas CDC 3207G firmware includes a built-in **5-slot multi-row menu renderer** triggered via `ICON_B3 = 0xFE` and `LOC`:

```text
LOC = 0x80 | (slot_index << 2) | (1 if selected else 0)   # slots 0..4 -> 0x80, 0x84, 0x88, 0x8C, 0x90
```

1. **Opening / populating a menu (all 5 slots required to commit):**
   - Send the **currently selected slot** first using the 28-byte packet: `7F 59 55 FE 60 [0x81 | (sel << 2)] <short> 0x10 <long> 0x00`.
   - Send the remaining **4 unselected slots** (`0..4`) using 25-byte packets: `76 60 [0x80 | (idx << 2)] <short> 0x10 <long> 0x00`.
   - **Commit rule:** The cluster buffers incoming rows invisibly and renders the menu window **only after slot 4 (`0x90`/`0x91`, bit `0x10` set) is acknowledged (`521: 74`)**. On direct CAN/SPI the full 5-item load takes ~40 ms.
2. **Moving the cursor:** Send a single 25-byte packet `7E 60 [0x81 | (new_sel << 2)] <short> 0x10 <long> 0x00` (~8 ms on CAN).
3. **Submenus:** Push a new 5-item list onto a navigation stack in software and re-run step 1; pop on `SOURCE_DOWN (LONG)` (`0x81`).
4. **Live row updates:**
   - Updating the **currently selected row** in place with `0x7E 60 [0x81|(sel<<2)]` (25-byte ISO-TP, identical to how the head unit updates `BASS`/`BALANCE`) is completely stable and keeps wheel scrolling responsive (~350–400 ms tick, `retries=0` on periodic ticks, ~400 ms cooldown after wheel input).
   - **Known CDC 3207G limitation:** Repeatedly sending **`0x76`** (unselected row update) while a menu is already open destabilizes the cluster's internal cursor state and eventually freezes scrolling. Use `0x76` **only** during initial menu population; for live telemetry on the cluster, update only the selected row via `0x7E` (or reload the menu only when needed).
5. **6-item menu note (`EXPERT`):** The factory `EXPERT` menu uses base `0xA0` (`A1, A4, A8, AC, B0, B4`, 6 items with `7F 55 55 FE 60 A1`), whereas custom injection on `0xA0` with `59 55 FE` did not commit on test — needs further verification before use in production (stick to the verified 5-slot `0x80..0x90` menu for now).
6. **Closing the menu:** Send `7F 59 55 FF 60 01 "AUX     " 0x10 "AUX         " 0x00` (`ICON_B3 = 0xFF`, `LOC = 0x01`) and verify `521: 74` ACK.
7. **Volume overlay recovery:** In `AUX`, pressing `VOL+/−` causes the radio to display `"VOLUME XX"` and then emit `"AUX"` (`10 19 76 60 01 41 55 58 ...`). Detecting that `"AUX"` frame and re-sending step 1 after ~180 ms seamlessly restores the active menu.

---

## 7. CLI Tooling (`tools/cantool.py`)

```bash
# Live human-readable decode (read-only)
python3 tools/cantool.py decode

# Interactive multi-level custom menu while radio is ON in AUX
python3 tools/cantool.py menu --no-handshake --seconds 0

# Live animated multi-row telemetry demo (RPM/VEL/CONS, round-robin + scroll cooldown)
python3 tools/cantool.py telemetry --no-handshake

# Interactive internal font / icon explorer (scroll with wheel, bookmark with any long press)
python3 tools/cantool.py glyphs --no-handshake --seconds 0

# Simulate head unit when radio is OFF (auto-scrolls if > 12 chars)
python3 tools/cantool.py display "RENAULT MMI - CUSTOM TEXT" --icons 5555FF --seconds 0
```
