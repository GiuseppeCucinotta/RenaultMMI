#!/usr/bin/env python3
"""cantool.py — strumenti CAN da terminale per il progetto RenaultMMI.

Funziona con il firmware "canSniffer" già caricato sull'Arduino
(Adam Varga, 250000 baud, righe "ID,RTR,IDE,DATI\\n" in entrambe le direzioni).
Unica dipendenza: pyserial.

Comandi:
  ports                         elenca le porte seriali
  monitor                       tabella live per ID, byte cambiati evidenziati
  watch                         impara il "rumore", poi stampa solo ciò che cambia
  record FILE                   registra il traffico su file (formato candump)
  summary FILE                  statistiche per ID di una registrazione
  diff A B                      confronta gli ID di due registrazioni
  send ID DATI                  trasmette un frame (anche ripetuto)
  replay FILE --ids ...         ritrasmette frame registrati con i tempi originali

Esempi:
  python3 cantool.py monitor --changing
  python3 cantool.py watch --learn 5
  python3 cantool.py record radio_accesa.log
  python3 cantool.py diff radio_accesa.log radio_staccata.log
  python3 cantool.py replay radio_accesa.log --ids 121,1B1,3DF
  python3 cantool.py send 121 "10 1C 7F 55 55 3F 60 01"
"""
from __future__ import annotations

import argparse
import collections
import csv
import shutil
import sys
import time

BAUD_DEFAULT = 250000
PORT_HINTS = ("usbmodem", "usbserial", "wchusbserial", "SLAB_USBtoUART", "ttyACM", "ttyUSB")
FIRMWARE_BANNERS = ("CAN RX TX Started", "randomCAN Started")
FIRMWARE_FAILURE = "Starting CAN failed!"

Frame = collections.namedtuple("Frame", "ts can_id ext rtr data")


# --------------------------------------------------------------------------
# Formati
# --------------------------------------------------------------------------

def frame_key(frame):
    return (frame.ext, frame.can_id)


def fmt_key(key):
    ext, can_id = key
    return ("%08X" if ext else "%03X") % can_id


def fmt_data(data):
    return " ".join("%02X" % b for b in data)


def fmt_ascii(data):
    return "".join(chr(b) if 32 <= b < 127 else "." for b in data)


def parse_firmware_line(text, ts):
    """Riga del firmware: ID,RTR,IDE,DATI (tutto esadecimale)."""
    parts = text.split(",")
    if len(parts) != 4:
        return None
    try:
        can_id = int(parts[0], 16)
        rtr = int(parts[1], 16) != 0
        ext = int(parts[2], 16) != 0
        data = bytes.fromhex(parts[3])
    except ValueError:
        return None
    if len(data) > 8 or can_id > (0x1FFFFFFF if ext else 0x7FF):
        return None
    return Frame(ts, can_id, ext, rtr, data)


def format_firmware_line(frame):
    """Il firmware legge l'ID a coppie di cifre: 4 cifre (standard) o 8 (esteso)."""
    id_text = ("%08X" if frame.ext else "%04X") % frame.can_id
    return "%s,%02X,%02X,%s\n" % (
        id_text, 1 if frame.rtr else 0, 1 if frame.ext else 0, frame.data.hex().upper())


def format_log_line(frame):
    body = "R" if frame.rtr else frame.data.hex().upper()
    return "(%.6f) can0 %s#%s\n" % (frame.ts, fmt_key(frame_key(frame)), body)


def load_log(path):
    """Legge un log candump oppure un CSV salvato dalla vecchia GUI canSniffer."""
    with open(path, "r", encoding="utf-8", errors="replace", newline="") as handle:
        lines = handle.read().splitlines()
    first = next((ln.strip() for ln in lines if ln.strip()), "")
    frames = []

    if first.startswith("("):
        for line in lines:
            line = line.strip()
            if not line.startswith("("):
                continue
            try:
                ts_text, _iface, body = line.split()
                id_text, data_text = body.split("#", 1)
                rtr = data_text[:1].upper() == "R"
                frames.append(Frame(float(ts_text.strip("()")), int(id_text, 16),
                                    len(id_text) > 3, rtr,
                                    b"" if rtr else bytes.fromhex(data_text)))
            except ValueError:
                continue
        return frames

    # CSV della GUI: [tempo oppure etichetta], ID (etichetta), RTR, IDE, DLC, byte...
    timed = True
    for index, row in enumerate(csv.reader(lines)):
        if len(row) < 5:
            continue
        try:
            can_id = int(row[1].split()[0], 16)
            rtr = int(row[2], 16) != 0
            ext = int(row[3], 16) != 0
            dlc = int(row[4], 16)
            data = bytes(int(cell, 16) for cell in row[5:5 + dlc] if cell.strip())
        except (ValueError, IndexError):
            continue
        try:
            ts = float(row[0])
        except ValueError:
            ts, timed = index * 0.1, False
        frames.append(Frame(ts, can_id, ext, rtr, data))
    if timed:
        frames.sort(key=lambda f: f.ts)
    return frames


def parse_id_list(text):
    if not text:
        return None
    ids = set()
    for token in text.replace(",", " ").split():
        try:
            ids.add(int(token, 16))
        except ValueError:
            sys.exit("ID non valido: %r (usa esadecimale, es. 121,3CF)" % token)
    return ids


def make_filter(args):
    only = parse_id_list(getattr(args, "ids", None))
    hide = parse_id_list(getattr(args, "hide", None)) or set()

    def wanted(frame):
        if frame.can_id in hide:
            return False
        return only is None or frame.can_id in only
    return wanted


# --------------------------------------------------------------------------
# Collegamento seriale con l'Arduino
# --------------------------------------------------------------------------

def list_ports():
    try:
        from serial.tools import list_ports as lp
    except ImportError:
        sys.exit("Manca pyserial. Installa con:  python3 -m pip install pyserial")
    return sorted(lp.comports(), key=lambda p: p.device)


def pick_port(explicit):
    if explicit:
        return explicit
    candidates = [p.device for p in list_ports()
                  if any(hint in p.device for hint in PORT_HINTS)]
    if len(candidates) == 1:
        return candidates[0]
    if not candidates:
        sys.exit("Nessun Arduino trovato. Collega la USB oppure indica la porta con --port.")
    sys.exit("Più porte possibili, scegline una con --port:\n  " + "\n  ".join(candidates))


class Bus:
    """Legge e scrive frame attraverso il firmware canSniffer."""

    def __init__(self, ser, name="?"):
        self.ser = ser
        self.name = name
        self.buf = bytearray()
        self.bad_lines = 0
        self.sent = 0

    @classmethod
    def open(cls, args):
        try:
            import serial
        except ImportError:
            sys.exit("Manca pyserial. Installa con:  python3 -m pip install pyserial")
        port = pick_port(args.port)
        try:
            ser = serial.Serial(port, args.baud, timeout=0.02)
        except OSError as err:
            sys.exit("Non riesco ad aprire %s: %s" % (port, err))
        bus = cls(ser, port)
        bus._wait_ready()
        return bus

    def _wait_ready(self, timeout=4.0):
        """Aprendo la porta l'Arduino si riavvia: aspetta il messaggio di avvio."""
        sys.stderr.write("Collegato a %s, attendo l'Arduino...\n" % self.name)
        deadline = time.time() + timeout
        seen_frames = 0
        while time.time() < deadline:
            frames, messages = self._read()
            seen_frames += len(frames)
            for message in messages:
                if FIRMWARE_FAILURE in message:
                    sys.exit("L'Arduino dice: %s  (controlla il cablaggio dell'MCP2515)"
                             % message)
                if any(banner in message for banner in FIRMWARE_BANNERS):
                    sys.stderr.write("Arduino pronto: %s\n" % message)
                    self.bad_lines = 0
                    return
        self.bad_lines = 0
        if seen_frames:
            sys.stderr.write("Nessun messaggio di avvio, ma arrivano frame: proseguo.\n")
        else:
            sys.stderr.write("Attenzione: nessun messaggio di avvio dall'Arduino. "
                             "Porta giusta? Firmware canSniffer caricato?\n")

    def _read(self):
        try:
            chunk = self.ser.read(max(1, min(4096, self.ser.in_waiting)))
        except OSError:
            sys.exit("\nSeriale scollegata.")
        now = time.time()
        frames, messages = [], []
        if not chunk:
            return frames, messages
        self.buf.extend(chunk)
        while True:
            end = self.buf.find(b"\n")
            if end < 0:
                break
            text = bytes(self.buf[:end]).decode("ascii", "ignore").strip()
            del self.buf[:end + 1]
            if not text:
                continue
            frame = parse_firmware_line(text, now)
            if frame is not None:
                frames.append(frame)
            elif FIRMWARE_FAILURE in text or any(b in text for b in FIRMWARE_BANNERS):
                messages.append(text)
            else:
                self.bad_lines += 1
        if len(self.buf) > 8192:      # riga infinita: dati corrotti
            self.buf.clear()
            self.bad_lines += 1
        return frames, messages

    def poll(self, timeout=0.02):
        """Ritorna i frame arrivati, attendendo al massimo `timeout` secondi."""
        if self.ser.timeout != timeout:
            self.ser.timeout = timeout
        return self._read()[0]

    def send(self, frame):
        try:
            self.ser.write(format_firmware_line(frame).encode("ascii"))
        except OSError:
            sys.exit("\nSeriale scollegata.")
        self.sent += 1

    def close(self):
        try:
            self.ser.close()
        except OSError:
            pass


# --------------------------------------------------------------------------
# Comandi
# --------------------------------------------------------------------------

def cmd_ports(_args):
    ports = list_ports()
    if not ports:
        print("Nessuna porta seriale trovata.")
    for port in ports:
        mark = "*" if any(hint in port.device for hint in PORT_HINTS) else " "
        print("%s %-34s %s" % (mark, port.device, port.description or ""))
    return 0


class IdState:
    __slots__ = ("count", "first_ts", "last_ts", "data", "changed_at", "last_change")

    def __init__(self, frame):
        self.count = 0
        self.first_ts = frame.ts
        self.last_ts = frame.ts
        self.data = frame.data
        self.changed_at = [0.0] * 8
        self.last_change = 0.0

    def update(self, frame):
        if self.count and frame.data != self.data:
            width = max(len(frame.data), len(self.data))
            for i in range(width):
                old = self.data[i] if i < len(self.data) else None
                new = frame.data[i] if i < len(frame.data) else None
                if old != new:
                    self.changed_at[i] = frame.ts
            self.last_change = frame.ts
        self.data = frame.data
        self.last_ts = frame.ts
        self.count += 1

    def period_ms(self):
        if self.count < 2:
            return None
        return (self.last_ts - self.first_ts) / (self.count - 1) * 1000.0


def render_monitor(states, args, bus, started, total, rate, log_path, color=True):
    now = time.time()
    cols, rows = shutil.get_terminal_size((100, 30))
    header = "cantool monitor | %s | %d frame | %.0f/s | %d ID | righe corrotte %d" % (
        bus.name, total, rate, len(states), bus.bad_lines)
    if log_path:
        header += " | log: %s" % log_path
    lines = [header[:cols], "%-9s %-3s %-24s %-9s %8s %9s" % (
        "ID", "DLC", "DATI", "ASCII", "N", "PERIODO")]

    keys = sorted(states)
    if args.changing:
        keys = [k for k in keys if now - states[k].last_change <= args.window]
    room = max(1, rows - 4)
    for key in keys[:room]:
        st = states[key]
        cells = []
        for i, byte in enumerate(st.data):
            cell = "%02X" % byte
            if color and now - st.changed_at[i] <= 1.0:
                cell = "\x1b[7m%s\x1b[0m" % cell
            cells.append(cell)
        pad = " " * (24 - (len(st.data) * 3 - 1 if st.data else 0))
        period = st.period_ms()
        lines.append("%-9s %-3d %s%s %-9s %8d %9s" % (
            fmt_key(key), len(st.data), " ".join(cells), pad, fmt_ascii(st.data),
            st.count, "%.0f ms" % period if period is not None else "-"))
    if len(keys) > room:
        lines.append("... altri %d ID non mostrati (usa --ids, --hide o --changing)"
                     % (len(keys) - room))
    lines.append("Ctrl-C per uscire")
    return "\x1b[H" + "\x1b[K\n".join(lines) + "\x1b[K\x1b[J"


def cmd_monitor(args):
    wanted = make_filter(args)
    bus = Bus.open(args)
    log = open(args.log, "w", encoding="ascii") if args.log else None
    states = {}
    total = 0
    started = time.time()
    last_draw, last_total, rate = 0.0, 0, 0.0
    tty = sys.stdout.isatty()
    if tty:
        sys.stdout.write("\x1b[?1049h\x1b[?25l")
    try:
        while args.seconds is None or time.time() - started < args.seconds:
            for frame in bus.poll():
                if not wanted(frame):
                    continue
                total += 1
                key = frame_key(frame)
                state = states.get(key)
                if state is None:
                    state = states[key] = IdState(frame)
                state.update(frame)
                if log:
                    log.write(format_log_line(frame))
            now = time.time()
            if tty and now - last_draw >= 0.15:
                if last_draw:
                    rate = 0.7 * rate + 0.3 * (total - last_total) / (now - last_draw)
                last_draw, last_total = now, total
                sys.stdout.write(render_monitor(states, args, bus, started, total, rate, args.log))
                sys.stdout.flush()
    except KeyboardInterrupt:
        pass
    finally:
        if tty:
            sys.stdout.write("\x1b[?25h\x1b[?1049l")
        if log:
            log.close()
        bus.close()
    print("%d frame, %d ID, %d righe corrotte in %.1f s" % (
        total, len(states), bus.bad_lines, time.time() - started))
    if not tty:
        print(render_monitor(states, args, bus, started, total, rate, args.log, color=False)
              .replace("\x1b[H", "").replace("\x1b[K", "").replace("\x1b[J", ""))
    return 0


class ChangeWatcher:
    """Impara quali byte cambiano da soli, poi segnala solo le novità."""

    MUTE_EVENTS = 8      # oltre questo numero di cambi...
    MUTE_WINDOW = 2.0    # ...in questi secondi, il byte viene silenziato

    def __init__(self, learn_seconds):
        self.learn_seconds = learn_seconds
        self.start = None
        self.learning = learn_seconds > 0
        self.last = {}
        self.noisy = collections.defaultdict(set)
        self.recent = collections.defaultdict(collections.deque)

    def feed(self, frame):
        """Ritorna una lista di righe da stampare per questo frame."""
        if self.start is None:
            self.start = frame.ts
        out = []
        elapsed = frame.ts - self.start
        if self.learning and elapsed >= self.learn_seconds:
            self.learning = False
            masked = sum(len(v) for v in self.noisy.values())
            out.append("--- apprendimento finito: %d ID, %d byte rumorosi ignorati. "
                       "Ora agisci. ---" % (len(self.last), masked))

        key = frame_key(frame)
        previous = self.last.get(key)
        self.last[key] = frame.data
        if previous is None:
            if not self.learning:
                out.append("%9.3fs  %-8s NUOVO ID   %-23s  %s" % (
                    elapsed, fmt_key(key), fmt_data(frame.data), fmt_ascii(frame.data)))
            return out
        if previous == frame.data:
            return out

        changes = []
        for i in range(max(len(previous), len(frame.data))):
            old = previous[i] if i < len(previous) else None
            new = frame.data[i] if i < len(frame.data) else None
            if old == new:
                continue
            if self.learning:
                self.noisy[key].add(i)
                continue
            if i in self.noisy[key]:
                continue
            history = self.recent[(key, i)]
            history.append(frame.ts)
            while history and frame.ts - history[0] > self.MUTE_WINDOW:
                history.popleft()
            if len(history) > self.MUTE_EVENTS:
                self.noisy[key].add(i)
                out.append("%9.3fs  %-8s byte %d cambia di continuo: silenziato" % (
                    elapsed, fmt_key(key), i))
                continue
            changes.append("b%d %s>%s" % (
                i, "--" if old is None else "%02X" % old, "--" if new is None else "%02X" % new))
        if changes:
            out.append("%9.3fs  %-8s %-22s | %-23s  %s" % (
                elapsed, fmt_key(key), " ".join(changes), fmt_data(frame.data),
                fmt_ascii(frame.data)))
        return out


def cmd_watch(args):
    wanted = make_filter(args)
    watcher = ChangeWatcher(args.learn)
    log = open(args.log, "w", encoding="ascii") if args.log else None

    def handle(frame):
        if not wanted(frame):
            return
        if log:
            log.write(format_log_line(frame))
        for line in watcher.feed(frame):
            print(line, flush=True)

    if args.replay:
        for frame in load_log(args.replay):
            handle(frame)
        return 0

    bus = Bus.open(args)
    if args.learn > 0:
        print("--- apprendimento %g s: non toccare nulla... ---" % args.learn, flush=True)
    started = time.time()
    try:
        while args.seconds is None or time.time() - started < args.seconds:
            for frame in bus.poll():
                handle(frame)
    except KeyboardInterrupt:
        pass
    finally:
        if log:
            log.close()
        bus.close()
    print("righe corrotte: %d" % bus.bad_lines)
    return 0


def cmd_record(args):
    wanted = make_filter(args)
    bus = Bus.open(args)
    total, ids = 0, set()
    started = time.time()
    last_status = 0.0
    print("Registro su %s (Ctrl-C per fermare)" % args.file)
    try:
        with open(args.file, "w", encoding="ascii") as log:
            while args.seconds is None or time.time() - started < args.seconds:
                for frame in bus.poll():
                    if wanted(frame):
                        log.write(format_log_line(frame))
                        total += 1
                        ids.add(frame_key(frame))
                now = time.time()
                if now - last_status >= 0.5:
                    last_status = now
                    sys.stderr.write("\r%8d frame  %3d ID  %6.1f s  righe corrotte %d " % (
                        total, len(ids), now - started, bus.bad_lines))
                    sys.stderr.flush()
    except KeyboardInterrupt:
        pass
    finally:
        bus.close()
    sys.stderr.write("\n")
    print("Salvati %d frame (%d ID) in %s" % (total, len(ids), args.file))
    return 0


def summarize(frames):
    stats = collections.OrderedDict()
    for frame in frames:
        key = frame_key(frame)
        entry = stats.get(key)
        if entry is None:
            entry = stats[key] = {"count": 0, "first": frame.ts, "last": frame.ts,
                                  "payloads": collections.OrderedDict(), "varying": set(),
                                  "ref": frame.data}
        entry["count"] += 1
        entry["last"] = frame.ts
        entry["payloads"][frame.data] = entry["payloads"].get(frame.data, 0) + 1
        ref = entry["ref"]
        for i in range(max(len(ref), len(frame.data))):
            if (ref[i] if i < len(ref) else None) != (frame.data[i] if i < len(frame.data) else None):
                entry["varying"].add(i)
    return stats


def cmd_summary(args):
    wanted = make_filter(args)
    frames = [f for f in load_log(args.file) if wanted(f)]
    if not frames:
        print("Nessun frame leggibile in %s" % args.file)
        return 1
    stats = summarize(frames)
    span = frames[-1].ts - frames[0].ts
    print("%s: %d frame, %d ID, %.1f s" % (args.file, len(frames), len(stats), span))
    print("%-9s %7s %9s %8s  %-10s %-23s %s" % (
        "ID", "N", "PERIODO", "DIVERSI", "BYTE VAR.", "PRIMO PAYLOAD", "ASCII"))
    for key in sorted(stats):
        entry = stats[key]
        period = "-"
        if entry["count"] > 1 and entry["last"] > entry["first"]:
            period = "%.0f ms" % ((entry["last"] - entry["first"]) / (entry["count"] - 1) * 1000)
        varying = ",".join(str(i) for i in sorted(entry["varying"])) or "-"
        print("%-9s %7d %9s %8d  %-10s %-23s %s" % (
            fmt_key(key), entry["count"], period, len(entry["payloads"]), varying,
            fmt_data(entry["ref"]), fmt_ascii(entry["ref"])))
        if args.payloads:
            for payload, count in list(entry["payloads"].items())[:args.payloads]:
                print("            %6dx  %-23s %s" % (count, fmt_data(payload), fmt_ascii(payload)))
    return 0


def cmd_diff(args):
    a = summarize(load_log(args.a))
    b = summarize(load_log(args.b))
    only_a = sorted(set(a) - set(b))
    only_b = sorted(set(b) - set(a))
    changed = sorted(k for k in set(a) & set(b)
                     if set(a[k]["payloads"]) != set(b[k]["payloads"]))

    def show(title, keys, source):
        print("%s (%d)" % (title, len(keys)))
        for key in keys:
            entry = source[key]
            print("  %-9s %6dx  %-23s %s" % (
                fmt_key(key), entry["count"], fmt_data(entry["ref"]), fmt_ascii(entry["ref"])))

    show("Solo in %s" % args.a, only_a, a)
    show("Solo in %s" % args.b, only_b, b)
    print("In entrambi ma con payload diversi (%d)" % len(changed))
    for key in changed:
        new_in_a = len(set(a[key]["payloads"]) - set(b[key]["payloads"]))
        new_in_b = len(set(b[key]["payloads"]) - set(a[key]["payloads"]))
        print("  %-9s payload solo in A: %d, solo in B: %d" % (fmt_key(key), new_in_a, new_in_b))
    if only_a:
        print("\nPer ritrasmettere gli ID presenti solo in A:")
        print("  python3 cantool.py replay %s --ids %s" % (
            args.a, ",".join(fmt_key(k) for k in only_a)))
    return 0


class ResponsePrinter:
    """Stampa una sola volta ogni payload diverso ricevuto dal bus."""

    def __init__(self, show_ids, skip_keys, started):
        self.show_ids = show_ids
        self.skip_keys = skip_keys
        self.started = started
        self.seen = collections.Counter()

    def feed(self, frame):
        key = frame_key(frame)
        if key in self.skip_keys:
            return
        if self.show_ids is not None and frame.can_id not in self.show_ids:
            return
        token = (key, frame.data)
        self.seen[token] += 1
        if self.seen[token] == 1:
            print("  <- %8.3fs  %-8s %-23s  %s" % (
                frame.ts - self.started, fmt_key(key), fmt_data(frame.data),
                fmt_ascii(frame.data)), flush=True)


def parse_frame_args(id_text, data_tokens):
    try:
        can_id = int(id_text, 16)
        data = bytes.fromhex("".join(data_tokens).replace(",", "").replace(" ", ""))
    except ValueError:
        sys.exit("Frame non valido. Esempio:  send 121 \"10 1C 7F 55\"")
    if len(data) > 8:
        sys.exit("Un frame CAN porta al massimo 8 byte.")
    if can_id > 0x1FFFFFFF:
        sys.exit("ID troppo grande.")
    return Frame(0.0, can_id, can_id > 0x7FF, False, data)


def cmd_send(args):
    frame = parse_frame_args(args.id, args.data)
    bus = Bus.open(args)
    started = time.time()
    printer = ResponsePrinter(parse_id_list(args.show), set(), started)
    interval = args.every / 1000.0 if args.every else None
    count = args.count if args.count else (None if interval else 1)
    next_send = time.time()
    sent = 0
    end_listen = None
    print("-> %s  %s" % (fmt_key(frame_key(frame)), fmt_data(frame.data)))
    try:
        while True:
            now = time.time()
            if (count is None or sent < count) and now >= next_send:
                bus.send(frame)
                sent += 1
                next_send = now + (interval or 0)
                if count is not None and sent >= count:
                    end_listen = now + args.listen
            if end_listen is not None and now >= end_listen:
                break
            for received in bus.poll():
                printer.feed(received)
    except KeyboardInterrupt:
        pass
    finally:
        bus.close()
    print("Inviati %d frame, ricevuti %d payload diversi" % (sent, len(printer.seen)))
    return 0


def cmd_replay(args):
    only = parse_id_list(args.ids)
    if only is None and not args.all:
        sys.exit("Indica quali ID ritrasmettere con --ids (es. --ids 121,1B1). "
                 "Ritrasmettere tutto su un bus dell'auto è rischioso: "
                 "se lo vuoi davvero usa --all.")
    wanted = make_filter(args)
    frames = [f for f in load_log(args.file) if wanted(f)]
    if not frames:
        sys.exit("Nessun frame da ritrasmettere con questi filtri.")
    keys = sorted(set(frame_key(f) for f in frames))
    base = frames[0].ts
    schedule = [((f.ts - base) / args.speed, f) for f in frames]
    print("Ritrasmetto %d frame, ID: %s, durata %.1f s%s" % (
        len(frames), ",".join(fmt_key(k) for k in keys), schedule[-1][0],
        ", in ciclo" if args.loop else ""))
    if args.dry_run:
        for offset, frame in schedule[:args.dry_run]:
            print("  -> %8.3fs  %-8s %s" % (offset, fmt_key(frame_key(frame)), fmt_data(frame.data)))
        return 0

    bus = Bus.open(args)
    started = time.time()
    printer = ResponsePrinter(parse_id_list(args.show), set(keys), started)
    min_gap = args.min_gap / 1000.0
    try:
        while True:
            cycle_start = time.time()
            last_sent = 0.0
            for offset, frame in schedule:
                due = max(cycle_start + offset, last_sent + min_gap)
                while True:
                    remaining = due - time.time()
                    if remaining <= 0:
                        break
                    for received in bus.poll(min(0.02, max(0.0005, remaining))):
                        printer.feed(received)
                bus.send(frame)
                last_sent = time.time()
                if args.verbose:
                    print("  -> %8.3fs  %-8s %s" % (
                        last_sent - started, fmt_key(frame_key(frame)), fmt_data(frame.data)),
                        flush=True)
            if not args.loop:
                break
        end = time.time() + args.listen
        while time.time() < end:
            for received in bus.poll():
                printer.feed(received)
    except KeyboardInterrupt:
        pass
    finally:
        bus.close()
    print("Inviati %d frame. Dal bus: %d payload diversi su %d ID non ritrasmessi." % (
        bus.sent, len(printer.seen), len(set(k for k, _ in printer.seen))))
    return 0


# --------------------------------------------------------------------------
# Decoder multimedia Renault & simulatore display (Update List / CDC 3207G)
# --------------------------------------------------------------------------

SWC_BUTTONS = {
    (0x00, 0x00): "BOTTOM_MODE",
    (0x00, 0x01): "SOURCE_DOWN",
    (0x00, 0x02): "SOURCE_UP",
    (0x00, 0x03): "VOL+",
    (0x00, 0x04): "VOL-",
    (0x00, 0x05): "MUTE",
    (0x01, 0x01): "SCROLL_DOWN",
    (0x01, 0x41): "SCROLL_UP",
}


def decode_swc(data):
    if len(data) >= 4 and data[0] == 0x03 and data[1] == 0x89:
        kind, code = data[2], data[3]
        if (kind, code) in SWC_BUTTONS:
            return SWC_BUTTONS[(kind, code)]
        if kind == 0x00 and (code & 0x80):
            base = SWC_BUTTONS.get((0x00, code & 0x3F), "0x%02X" % (code & 0x3F))
            return "%s (LONG)" % base
        if kind == 0x00 and (code & 0x40):
            base = SWC_BUTTONS.get((0x00, code & 0x3F), "0x%02X" % (code & 0x3F))
            return "%s (REPEAT)" % base
        return "tipo=%02X codice=%02X" % (kind, code)
    if data[:1] == b"\x70":
        return "SYN"
    return fmt_data(data)


def cmd_decode(args):
    """Decodifica leggibile del bus multimedia (0A9 volante, 121 display ISO-TP)."""
    if args.replay:
        frames = load_log(args.replay)
        if not frames:
            sys.exit("File vuoto.")
        t0 = frames[0].ts
        _run_decode_stream(frames, t0, args.all)
        return 0

    bus = Bus.open(args)
    started = time.time()
    isotp_buf = bytearray()
    isotp_len = 0
    isotp_ts = 0.0
    print("Ascolto bus multimedia in sola lettura (Ctrl-C per uscire)...", flush=True)
    try:
        while True:
            if args.seconds and (time.time() - started) >= args.seconds:
                break
            for frame in bus.poll():
                isotp_buf, isotp_len, isotp_ts = _handle_decode_frame(
                    frame, started, isotp_buf, isotp_len, isotp_ts, args.all)
    except KeyboardInterrupt:
        pass
    finally:
        bus.close()
    return 0


def _run_decode_stream(frames, t0, show_all):
    isotp_buf = bytearray()
    isotp_len = 0
    isotp_ts = 0.0
    for frame in frames:
        isotp_buf, isotp_len, isotp_ts = _handle_decode_frame(
            frame, t0, isotp_buf, isotp_len, isotp_ts, show_all)


def _handle_decode_frame(frame, t0, isotp_buf, isotp_len, isotp_ts, show_all):
    dt = frame.ts - t0
    cid = frame.can_id
    d = frame.data
    if cid == 0x0A9:
        print("%7.2fs  VOLANTE  %s" % (dt, decode_swc(d)), flush=True)
    elif cid == 0x121:
        if not d:
            return isotp_buf, isotp_len, isotp_ts
        pci = d[0] >> 4
        if pci == 1 and len(d) >= 2:
            isotp_len = ((d[0] & 0x0F) << 8) | d[1]
            isotp_buf = bytearray(d[2:])
            isotp_ts = dt
        elif pci == 2 and isotp_len > 0:
            isotp_buf.extend(d[1:])
            if len(isotp_buf) >= isotp_len:
                msg = bytes(isotp_buf[:isotp_len])
                # Trova separatore 0x10 tra testo corto (8) e lungo (12)
                sep = msg.find(b"\x10")
                if sep >= 8:
                    short_t = msg[sep - 8:sep].decode("ascii", "replace")
                    long_t = msg[sep + 1:sep + 13].rstrip(b"\x00").decode("ascii", "replace")
                    hdr = fmt_data(msg[:sep - 8])
                    print('%7.2fs  DISPLAY  "%s"  |  "%s"  (hdr: %s)' % (
                        isotp_ts, short_t, long_t, hdr), flush=True)
                else:
                    print("%7.2fs  DISPLAY  %s  (%s)" % (
                        isotp_ts, fmt_data(msg), fmt_ascii(msg)), flush=True)
                isotp_len = 0
        elif d[0] == 0x70:
            print("%7.2fs  DISPLAY  SYN (121)" % dt, flush=True)
        elif show_all:
            print("%7.2fs  121      %s" % (dt, fmt_data(d)), flush=True)
    elif cid in (0x1B1, 0x1C1):
        label = "RADIO->DISP" if cid == 0x1B1 else "DISP->RADIO"
        print("%7.2fs  %03X %-11s %s" % (dt, cid, label, fmt_data(d)), flush=True)
    elif show_all:
        print("%7.2fs  %03X      %s" % (dt, cid, fmt_data(d)), flush=True)
    return isotp_buf, isotp_len, isotp_ts


def _make_frame(can_id, data):
    return Frame(time.time(), can_id, False, False, bytes(data))


def _send_isotp_121(bus, payload, rx_log, ack_swc=True, retries=2):
    """Invia un messaggio ISO-TP su 0x121 attendendo FC (30) e ACK (74) su 0x521, con retry."""
    for attempt in range(retries + 1):
        # Svuota eventuali 521 residui rimasti nel buffer seriale
        for rx in bus.poll(0.001):
            rx_log.append(rx)

        total = len(payload)
        ff = bytes([0x10 | ((total >> 8) & 0x0F), total & 0xFF]) + payload[:6]
        bus.send(_make_frame(0x121, ff))
        bus.ser.flush()
        last_tx = time.time()

        offset = 6
        seq = 1
        pending_fc = 0
        got_ack = False
        timed_out = False

        def process_rx(rx):
            nonlocal pending_fc, got_ack
            rx_log.append(rx)
            if rx.can_id == 0x521 and rx.data:
                if rx.data[0] == 0x30:
                    pending_fc += 1
                elif rx.data[0] == 0x74:
                    got_ack = True
            elif ack_swc and rx.can_id == 0x0A9:
                bus.send(_make_frame(0x4A9, b"\x74\x81\x81\x81\x81\x81\x81\x81"))
            elif ack_swc and rx.can_id == 0x1C1:
                bus.send(_make_frame(0x5C1, b"\x74\x81\x81\x81\x81\x81\x81\x81"))

        while offset < total:
            deadline = time.time() + 0.12
            while pending_fc == 0 and time.time() < deadline:
                for rx in bus.poll(0.001):
                    process_rx(rx)
            if pending_fc == 0:
                timed_out = True
                break
            pending_fc -= 1
            # Rispetta 2.5 ms minimi tra due TX seriali verso l'Arduino solo se non sono già trascorsi
            elapsed = time.time() - last_tx
            if elapsed < 0.0025:
                time.sleep(0.0025 - elapsed)
            chunk = payload[offset:offset + 7]
            cf = bytes([0x20 | (seq & 0x0F)]) + chunk + bytes([0x81] * (7 - len(chunk)))
            bus.send(_make_frame(0x121, cf))
            bus.ser.flush()
            last_tx = time.time()
            offset += 7
            seq = (seq + 1) & 0x0F

        if not timed_out:
            deadline = time.time() + 0.12
            while not got_ack and time.time() < deadline:
                for rx in bus.poll(0.001):
                    process_rx(rx)
            if got_ack:
                return True

        # Piccola pausa prima di ritentare il pacchetto
        time.sleep(0.008)
    return False


def _build_display_payload(short_s, long_s, icons=None, preset=0):
    short_b = short_s[:8].ljust(8).encode("ascii", "replace")
    long_b = long_s[:12].ljust(12).encode("ascii", "replace")
    ch = (0x70 | (preset & 0x0F)) if 1 <= preset <= 6 else 0x60
    if icons is not None:
        return b"\x77" + icons + bytes([ch, 0x01]) + short_b + b"\x10" + long_b + b"\x00"
    return bytes([0x76, ch, 0x01]) + short_b + b"\x10" + long_b + b"\x00"


def cmd_display(args):
    """Simula la radio Renault (handshake 3DF/1B1 + testo ISO-TP su 121, con scrolling)."""
    text = args.text.encode("ascii", "replace").decode("ascii")
    icons = bytes.fromhex(args.icons.replace(" ", ""))
    if len(icons) != 3:
        sys.exit("--icons richiede esattamente 3 byte esadecimali (es. 5555FF o 2555FF).")
    preset = args.preset
    scrolling = len(text) > 12
    scroll_buf = (text + "   ") if scrolling else text
    scroll_pos = 0

    def window_at(pos):
        if not scrolling:
            return (args.short if args.short else text)[:8], text[:12]
        doubled = scroll_buf + scroll_buf
        win = doubled[pos:pos + 12]
        return win[:8], win

    s0, l0 = window_at(0)
    # 28 byte init con 0x7F + icone
    init_payload = b"\x7F" + icons + bytes([(0x70 | preset) if 1 <= preset <= 6 else 0x60, 0x01]) \
        + s0.ljust(8).encode("ascii") + b"\x10" + l0.ljust(12).encode("ascii") + b"\x00"

    bus = Bus.open(args)
    rx_seen = collections.Counter()
    rx_log = []

    def pump(duration):
        end = time.time() + duration
        while time.time() < end:
            for rx in bus.poll(0.01):
                rx_seen[rx.can_id] += 1
                if rx.can_id == 0x0A9:
                    bus.send(_make_frame(0x4A9, b"\x74\x81\x81\x81\x81\x81\x81\x81"))
                    print("  <- VOLANTE: %s" % decode_swc(rx.data), flush=True)
                elif rx.can_id == 0x1C1:
                    bus.send(_make_frame(0x5C1, b"\x74\x81\x81\x81\x81\x81\x81\x81"))
                    print("  <- DISP 1C1: %s" % fmt_data(rx.data), flush=True)
                elif rx.can_id == 0x5B1:
                    print("  <- DISP ACK 5B1: %s" % fmt_data(rx.data), flush=True)

    print('Simulazione radio -> display: "%s"%s (icons=%s, preset=%d)' % (
        text, " [scrolling]" if scrolling else "", icons.hex().upper(), preset), flush=True)
    try:
        # 1. Wake / sync 3DF
        bus.send(_make_frame(0x3DF, b"\x7A\x01\x81\x81\x81\x81\x81\x81"))
        bus.send(_make_frame(0x3DF, b"\x79\x00\x81\x81\x81\x81\x81\x81"))
        pump(0.02)
        bus.send(_make_frame(0x3DF, b"\x70\x1A\x12\x00\x00\x00\x00\x01"))
        pump(0.04)
        bus.send(_make_frame(0x3DF, b"\x70\x1A\x12\x00\x00\x00\x00\x01"))
        pump(0.04)

        # 2. SYN canali 121 e 1B1
        bus.send(_make_frame(0x121, b"\x70\x81\x81\x81\x81\x81\x81\x81"))
        bus.send(_make_frame(0x1B1, b"\x70\x81\x81\x81\x81\x81\x81\x81"))
        pump(0.35)

        # 3. Abilita display (1B1)
        bus.send(_make_frame(0x1B1, b"\x04\x52\x02\xFF\xFF\x81\x81\x81"))
        pump(0.05)

        # 4. Primo invio testo (28 byte init + icone)
        acked = _send_isotp_121(bus, init_payload, rx_log)
        for rx in rx_log:
            rx_seen[rx.can_id] += 1
        rx_log.clear()
        print("-> Inviato testo init (ACK 521: %s)" % ("SI" if acked else "NO"), flush=True)

        # 5. Keep-alive 3DF ogni 500 ms + scrolling (se testo > 12 char)
        start = time.time()
        next_hb = start + 0.5
        scroll_step = args.scroll_ms / 1000.0
        next_scroll = start + (0.8 if scrolling else 1.0)
        refreshed = False
        while True:
            now = time.time()
            if args.seconds and (now - start) >= args.seconds:
                break
            if now >= next_hb:
                bus.send(_make_frame(0x3DF, b"\x79\x00\x81\x81\x81\x81\x81\x81"))
                next_hb = now + 0.5
            if scrolling and now >= next_scroll:
                scroll_pos = (scroll_pos + 1) % len(scroll_buf)
                sw, lw = window_at(scroll_pos)
                _send_isotp_121(bus, _build_display_payload(sw, lw, None, preset), rx_log)
                for rx in rx_log:
                    rx_seen[rx.can_id] += 1
                rx_log.clear()
                next_scroll = time.time() + scroll_step
            elif not scrolling and not refreshed and now >= next_scroll:
                acked2 = _send_isotp_121(bus, _build_display_payload(s0, l0, None, preset), rx_log)
                for rx in rx_log:
                    rx_seen[rx.can_id] += 1
                rx_log.clear()
                print("-> Refresh testo 25B (ACK 521: %s)" % ("SI" if acked2 else "NO"), flush=True)
                refreshed = True
            pump(0.03)
    except KeyboardInterrupt:
        pass
    finally:
        bus.close()

    summary = ", ".join("%03X:%d" % (k, v) for k, v in sorted(rx_seen.items()))
    print("Fine. Frame inviati: %d | Ricevuti dal display: %s" % (
        bus.sent, summary or "nessuno"))
    return 0


def _build_menu_item_payload(cmd_byte, index, selected, label, icons=None):
    loc = 0x80 | ((index & 0x0F) << 2) | (0x01 if selected else 0x00)
    short_b = label[:8].ljust(8).encode("ascii", "replace")
    long_b = label[:12].ljust(12).encode("ascii", "replace")
    if icons is not None:
        return bytes([cmd_byte]) + icons + bytes([0x60, loc]) + short_b + b"\x10" + long_b + b"\x00"
    return bytes([cmd_byte, 0x60, loc]) + short_b + b"\x10" + long_b + b"\x00"


def cmd_menu(args):
    """Mostra un menu multi-riga a più livelli sul display, navigabile dal volante (0x0A9)."""
    if args.items:
        root_items = [it.encode("ascii", "replace").decode("ascii") for it in args.items[:8]]
        submenus = {}
    else:
        root_items = ["SPOTIFY", "NAVIGATORE", "TELEFONO", "TELEMETRIA", "IMPOSTAZIONI"]
        submenus = {
            "SPOTIFY": ["PLAY / PAUSA", "BRANO SUCC.", "BRANO PREC.", "PLAYLIST", "< INDIETRO"],
            "NAVIGATORE": ["VERSO CASA", "VERSO LAVORO", " CERCA...", "STOP GUIDA", "< INDIETRO"],
            "TELEFONO": ["MAMMA", "MARCO", "UFFICIO", "ULTIME CHIAM", "< INDIETRO"],
            "TELEMETRIA": ["RPM     2450", "VEL   82 KMH", "ACQUA   89 C", "BATTERIA 14V", "< INDIETRO"],
            "IMPOSTAZIONI": ["LUMINOS  80%", "TEMA   NOTTE", "BT AUTO   ON", "INFO SISTEMA", "< INDIETRO"],
        }

    # Stack di navigazione: lista di [titolo_livello, lista_voci, indice_selezionato]
    stack = [["MAIN", root_items, 0]]

    def cur_level():
        return stack[-1]

    bus = Bus.open(args)
    rx_seen = collections.Counter()
    rx_log = []

    def send_menu_full(selected_idx=None):
        nonlocal menu_open
        lvl_name, cur_items, cur_sel = cur_level()
        if selected_idx is not None:
            cur_sel = selected_idx
            stack[-1][2] = cur_sel
        t_start = time.time()
        ack_swc = not args.no_handshake
        all_ok = True
        n0 = len(rx_log)
        init_pkt = _build_menu_item_payload(
            0x7F, cur_sel, True, cur_items[cur_sel], icons=b"\x59\x55\xFE")
        ok0 = _send_isotp_121(bus, init_pkt, rx_log, ack_swc=ack_swc)
        all_ok = all_ok and ok0
        fc0 = sum(1 for r in rx_log[n0:] if r.can_id == 0x521)
        print("  -> [%s] Voce [%d] %-12s (7F..FE 60 %02X, ACK: %s, 521:%d)" % (
            lvl_name, cur_sel, cur_items[cur_sel], 0x81 | (cur_sel << 2),
            "SI" if ok0 else "NO", fc0), flush=True)
        time.sleep(0.002)
        for idx, label in enumerate(cur_items):
            if idx == cur_sel:
                continue
            ni = len(rx_log)
            pkt = _build_menu_item_payload(0x76, idx, False, label)
            ok_i = _send_isotp_121(bus, pkt, rx_log, ack_swc=ack_swc)
            all_ok = all_ok and ok_i
            fci = sum(1 for r in rx_log[ni:] if r.can_id == 0x521)
            print("  -> [%s] Voce [%d] %-12s (76 60 %02X,     ACK: %s, 521:%d)" % (
                lvl_name, idx, label, 0x80 | (idx << 2), "SI" if ok_i else "NO", fci), flush=True)
            time.sleep(0.002)
        for rx in rx_log:
            rx_seen[rx.can_id] += 1
        rx_log.clear()
        dt_ms = (time.time() - t_start) * 1000.0
        if all_ok:
            menu_open = True
        print("  -> Menu [%s] caricato in %.0f ms (completo: %s)" % (
            lvl_name, dt_ms, "SI" if all_ok else "PARZIALE"), flush=True)
        return all_ok

    def select_item(selected_idx):
        lvl_name, cur_items, _ = cur_level()
        stack[-1][2] = selected_idx
        t_s = time.time()
        pkt = _build_menu_item_payload(0x7E, selected_idx, True, cur_items[selected_idx])
        acked = _send_isotp_121(bus, pkt, rx_log, ack_swc=(not args.no_handshake))
        for rx in rx_log:
            rx_seen[rx.can_id] += 1
        rx_log.clear()
        print("  -> [%s] Cursore su [%d] %-12s (%.0f ms, ACK: %s)" % (
            lvl_name, selected_idx, cur_items[selected_idx],
            (time.time() - t_s) * 1000.0, "SI" if acked else "NO"), flush=True)

    menu_open = False
    need_redraw_at = 0.0
    last_toggle_ts = 0.0

    def close_menu_to_aux(reason="manuale"):
        nonlocal menu_open
        pkt = b"\x7F\x59\x55\xFF\x60\x01" + b"AUX     " + b"\x10" + b"AUX         " + b"\x00"
        ok = _send_isotp_121(bus, pkt, rx_log, ack_swc=(not args.no_handshake), retries=3)
        for rx in rx_log:
            rx_seen[rx.can_id] += 1
        rx_log.clear()
        if ok:
            menu_open = False
            print("  -> Menu CHIUSO [%s] -> AUX (ACK: SI)" % reason, flush=True)
        else:
            print("  -> ATTENZIONE: chiusura menu [%s] non confermata (ACK: NO), resta aperto!" % reason,
                  flush=True)
        return ok

    def handle_rx(rx):
        nonlocal menu_open, need_redraw_at, last_toggle_ts
        rx_seen[rx.can_id] += 1
        # Rileva quando la radio riscrive "AUX" (sia formato 25B 10 19 ... AUX sia 28B 21 AUX ...)
        if args.no_handshake and menu_open and rx.can_id == 0x121 and len(rx.data) >= 8:
            is_aux_25 = (rx.data[:2] == b"\x10\x19" and rx.data[5:8] == b"AUX")
            is_aux_28 = (rx.data[0] == 0x21 and rx.data[1:4] == b"AUX")
            if is_aux_25 or is_aux_28:
                need_redraw_at = time.time() + 0.18
        if rx.can_id == 0x0A9:
            if not args.no_handshake:
                bus.send(_make_frame(0x4A9, b"\x74\x81\x81\x81\x81\x81\x81\x81"))
            if rx.data[:1] == b"\x70":
                print("  <- VOLANTE SYN (0A9: 70 -> ACK 4A9: 74)", flush=True)
                return
            btn = decode_swc(rx.data)
            print("  <- VOLANTE: %s" % btn, flush=True)
            if len(rx.data) >= 4 and rx.data[0] == 0x03 and rx.data[1] == 0x89:
                kind, code = rx.data[2], rx.data[3]
                now = time.time()
                if not menu_open:
                    if kind == 0x00 and code == 0x85 and (now - last_toggle_ts) > 0.4:
                        last_toggle_ts = now
                        send_menu_full()
                        print("  -> Menu RIAPERTO su [%s] %s" % (
                            cur_level()[0], cur_level()[1][cur_level()[2]]), flush=True)
                    return
                lvl_name, cur_items, cur_sel = cur_level()
                if (kind, code) == (0x01, 0x01):      # SCROLL_DOWN
                    select_item((cur_sel + 1) % len(cur_items))
                elif (kind, code) == (0x01, 0x41):    # SCROLL_UP
                    select_item((cur_sel - 1) % len(cur_items))
                elif (kind, code) == (0x00, 0x82) and (now - last_toggle_ts) > 0.3:  # SOURCE_UP LONG = OK / ENTRA
                    last_toggle_ts = now
                    chosen = cur_items[cur_sel]
                    if chosen == "< INDIETRO" and len(stack) > 1:
                        stack.pop()
                        send_menu_full()
                    elif chosen in submenus:
                        print("  >>> ENTRO IN SOTTOMENU: %s" % chosen, flush=True)
                        stack.append([chosen, submenus[chosen], 0])
                        send_menu_full(0)
                    else:
                        print("  *** AZIONE ESEGUITA: [%s] -> %s ***" % (lvl_name, chosen), flush=True)
                elif (kind, code) == (0x00, 0x81) and (now - last_toggle_ts) > 0.35:  # SOURCE_DOWN LONG = BACK
                    last_toggle_ts = now
                    if len(stack) > 1:
                        stack.pop()
                        print("  <<< TORNO A MENU: %s" % cur_level()[0], flush=True)
                        send_menu_full()
                    else:
                        close_menu_to_aux("back da root")
                elif (kind, code) == (0x00, 0x85) and (now - last_toggle_ts) > 0.4:   # MUTE LONG = CHIUDI TUTTO
                    last_toggle_ts = now
                    stack[:] = [stack[0]]
                    close_menu_to_aux("mute long")
        elif rx.can_id == 0x1C1:
            if not args.no_handshake:
                bus.send(_make_frame(0x5C1, b"\x74\x81\x81\x81\x81\x81\x81\x81"))

    def pump(duration):
        end = time.time() + duration
        while time.time() < end:
            for rx in bus.poll(0.01):
                handle_rx(rx)

    print("Menu custom multi-livello (%d voci root): %s" % (
        len(root_items), ", ".join(root_items)), flush=True)
    try:
        if not args.no_handshake:
            bus.send(_make_frame(0x3DF, b"\x7A\x01\x81\x81\x81\x81\x81\x81"))
            bus.send(_make_frame(0x3DF, b"\x79\x00\x81\x81\x81\x81\x81\x81"))
            pump(0.02)
            bus.send(_make_frame(0x3DF, b"\x70\x1A\x12\x00\x00\x00\x00\x01"))
            pump(0.04)
            bus.send(_make_frame(0x3DF, b"\x70\x1A\x12\x00\x00\x00\x00\x01"))
            pump(0.04)
            bus.send(_make_frame(0x121, b"\x70\x81\x81\x81\x81\x81\x81\x81"))
            bus.send(_make_frame(0x1B1, b"\x70\x81\x81\x81\x81\x81\x81\x81"))
            pump(0.35)
            bus.send(_make_frame(0x1B1, b"\x04\x52\x02\xFF\xFF\x81\x81\x81"))
            pump(0.05)
            boot_pkt = b"\x7F\x55\x55\xFF\x60\x01" + b"MMI     " + b"\x10" + b"MMI READY   " + b"\x00"
            ok_boot = _send_isotp_121(bus, boot_pkt, rx_log, ack_swc=True)
            print("-> Boot display 'MMI READY' (ACK: %s)" % ("SI" if ok_boot else "NO"), flush=True)
            pump(0.5)

        send_menu_full()
        print("-> Menu inviato! Voce attiva: [0] %s" % root_items[0], flush=True)

        start = time.time()
        next_hb = start + 0.5
        while True:
            now = time.time()
            if args.seconds and (now - start) >= args.seconds:
                break
            if not args.no_handshake and now >= next_hb:
                bus.send(_make_frame(0x3DF, b"\x79\x00\x81\x81\x81\x81\x81\x81"))
                next_hb = now + 0.5
            if need_redraw_at and now >= need_redraw_at:
                need_redraw_at = 0.0
                if menu_open:
                    print("  -> Ripristino menu dopo overlay volume...", flush=True)
                    send_menu_full()
            pump(0.03)
    except KeyboardInterrupt:
        pass
    finally:
        if menu_open and args.no_handshake:
            try:
                close_menu_to_aux("uscita script")
            except Exception:
                pass
        bus.close()

    summary = ", ".join("%03X:%d" % (k, v) for k, v in sorted(rx_seen.items()))
    print("Fine menu. Frame inviati: %d | Ricevuti: %s" % (bus.sent, summary or "nessuno"))
    return 0


def cmd_glyphs(args):
    """Esplora i caratteri/icone speciali del font interno usando la rotellina al volante."""
    # Tutti i byte non-ASCII stampabili (esclusi 0x00 terminatore e 0x10 separatore corto/lungo)
    codes = [c for c in list(range(0x01, 0x20)) + list(range(0x7F, 0x100)) if c != 0x10]
    pages = [codes[i:i + 4] for i in range(0, len(codes), 4)]
    page_idx = 0
    starred = []

    bus = Bus.open(args)
    rx_seen = collections.Counter()
    rx_log = []

    def show_page(idx, is_init=False):
        grp = pages[idx]
        # Formato 12 byte: "07-0A: " (7B) + 4 glifi (4B) + " " (1B) = 12 byte esatti
        prefix = ("%02X-%02X: " % (grp[0], grp[-1])).encode("ascii")
        glyph_bytes = bytes(grp).ljust(4, b" ")
        long_b = (prefix + glyph_bytes + b" ")[:12]
        short_b = ("%02X:" % grp[0]).encode("ascii") + glyph_bytes + b" "
        short_b = short_b[:8].ljust(8, b" ")
        if is_init:
            pkt = b"\x7F\x55\x55\xFF\x60\x01" + short_b + b"\x10" + long_b + b"\x00"
        else:
            pkt = b"\x7E\x60\x01" + short_b + b"\x10" + long_b + b"\x00"
        ok = _send_isotp_121(bus, pkt, rx_log, ack_swc=(not args.no_handshake))
        for rx in rx_log:
            rx_seen[rx.can_id] += 1
        rx_log.clear()
        hex_list = " ".join("0x%02X" % c for c in grp)
        print("  Pagina %2d/%d -> [%s]  (ACK: %s)" % (
            idx + 1, len(pages), hex_list, "SI" if ok else "NO"), flush=True)

    def handle_rx(rx):
        nonlocal page_idx
        rx_seen[rx.can_id] += 1
        if rx.can_id == 0x0A9:
            if not args.no_handshake:
                bus.send(_make_frame(0x4A9, b"\x74\x81\x81\x81\x81\x81\x81\x81"))
            if len(rx.data) >= 4 and rx.data[0] == 0x03 and rx.data[1] == 0x89:
                kind, code = rx.data[2], rx.data[3]
                if (kind, code) == (0x01, 0x01):      # SCROLL_DOWN = pagina avanti
                    page_idx = (page_idx + 1) % len(pages)
                    show_page(page_idx)
                elif (kind, code) == (0x01, 0x41):    # SCROLL_UP = pagina indietro
                    page_idx = (page_idx - 1) % len(pages)
                    show_page(page_idx)
                elif kind == 0x00 and (code & 0x80):  # Qualsiasi LONG press = segna preferita!
                    grp = pages[page_idx]
                    tag = " ".join("0x%02X" % c for c in grp)
                    starred.append(tag)
                    print("  *** SALVATA PAGINA %d: [%s] ***" % (page_idx + 1, tag), flush=True)
        elif rx.can_id == 0x1C1 and not args.no_handshake:
            bus.send(_make_frame(0x5C1, b"\x74\x81\x81\x81\x81\x81\x81\x81"))

    def pump(duration):
        end = time.time() + duration
        while time.time() < end:
            for rx in bus.poll(0.01):
                handle_rx(rx)

    print("Font Explorer: %d pagine da 4 simboli (rotellina = scorri, LONG press = segna pagina)"
          % len(pages), flush=True)
    try:
        if not args.no_handshake:
            bus.send(_make_frame(0x3DF, b"\x7A\x01\x81\x81\x81\x81\x81\x81"))
            bus.send(_make_frame(0x3DF, b"\x79\x00\x81\x81\x81\x81\x81\x81"))
            pump(0.02)
            bus.send(_make_frame(0x3DF, b"\x70\x1A\x12\x00\x00\x00\x00\x01"))
            pump(0.04)
            bus.send(_make_frame(0x3DF, b"\x70\x1A\x12\x00\x00\x00\x00\x01"))
            pump(0.04)
            bus.send(_make_frame(0x121, b"\x70\x81\x81\x81\x81\x81\x81\x81"))
            bus.send(_make_frame(0x1B1, b"\x70\x81\x81\x81\x81\x81\x81\x81"))
            pump(0.35)
            bus.send(_make_frame(0x1B1, b"\x04\x52\x02\xFF\xFF\x81\x81\x81"))
            pump(0.05)

        show_page(page_idx, is_init=True)
        start = time.time()
        next_hb = start + 0.5
        while True:
            now = time.time()
            if args.seconds and (now - start) >= args.seconds:
                break
            if not args.no_handshake and now >= next_hb:
                bus.send(_make_frame(0x3DF, b"\x79\x00\x81\x81\x81\x81\x81\x81"))
                next_hb = now + 0.5
            pump(0.03)
    except KeyboardInterrupt:
        pass
    finally:
        bus.close()

    if starred:
        print("Pagine segnate come interessanti:")
        for s in starred:
            print("  * %s" % s)
    return 0


def cmd_telemetry(args):
    """Demo cruscotto telemetria live multi-riga sul quadro strumenti (aggiorna RPM/VEL/CONS)."""
    import math

    bus = Bus.open(args)
    rx_log = []
    sel = 0
    menu_open = True
    need_redraw_at = 0.0

    def labels(t):
        r = int(900 + 3100 * (0.5 - 0.5 * math.cos(t * 0.9)))
        v = int(130 * (0.5 - 0.5 * math.cos(t * 0.55)))
        c = 4.1 + 4.2 * (0.5 - 0.5 * math.cos(t * 0.9))
        temp = 86 + int(6 * (0.5 - 0.5 * math.cos(t * 0.25)))
        return [
            "RPM   %4d  " % r,
            "VEL  %3d KMH" % v,
            "ACQUA  %2d C " % temp,
            "CONS  %3.1f L " % c,
            "BATT 14.2 V ",
        ]

    def send_full(t):
        ack_swc = not args.no_handshake
        lbls = labels(t)
        _send_isotp_121(
            bus, _build_menu_item_payload(0x7F, sel, True, lbls[sel], icons=b"\x59\x55\xFE"),
            rx_log, ack_swc=ack_swc)
        for i in range(5):
            if i == sel:
                continue
            time.sleep(0.002)
            _send_isotp_121(
                bus, _build_menu_item_payload(0x76, i, False, lbls[i]),
                rx_log, ack_swc=ack_swc)
        rx_log.clear()

    def close_to_aux():
        pkt_aux = b"\x7F\x59\x55\xFF\x60\x01" + b"AUX     " + b"\x10" + b"AUX         " + b"\x00"
        ok = _send_isotp_121(bus, pkt_aux, rx_log, ack_swc=(not args.no_handshake), retries=3)
        rx_log.clear()
        return ok

    print("Telemetria live sul quadro (rotellina = scorri, MUTE LONG o Ctrl-C = esci)", flush=True)
    updates = 0
    try:
        if not args.no_handshake:
            bus.send(_make_frame(0x3DF, b"\x7A\x01\x81\x81\x81\x81\x81\x81"))
            bus.send(_make_frame(0x3DF, b"\x79\x00\x81\x81\x81\x81\x81\x81"))
            time.sleep(0.02)
            bus.send(_make_frame(0x3DF, b"\x70\x1A\x12\x00\x00\x00\x00\x01"))
            time.sleep(0.08)
            bus.send(_make_frame(0x121, b"\x70\x81\x81\x81\x81\x81\x81\x81"))
            bus.send(_make_frame(0x1B1, b"\x70\x81\x81\x81\x81\x81\x81\x81"))
            time.sleep(0.35)
            bus.send(_make_frame(0x1B1, b"\x04\x52\x02\xFF\xFF\x81\x81\x81"))
            time.sleep(0.05)

        t0 = time.time()
        send_full(0.0)
        step = args.rate_ms / 1000.0
        next_upd = t0 + step
        next_hb = t0 + 0.5
        scroll_cooldown_until = 0.0

        def handle_swc_frames(frames, dt_now):
            nonlocal sel, menu_open, need_redraw_at, scroll_cooldown_until
            for rx in frames:
                if args.no_handshake and menu_open and rx.can_id == 0x121 and len(rx.data) >= 8:
                    if (rx.data[:2] == b"\x10\x19" and rx.data[5:8] == b"AUX") or (
                            rx.data[0] == 0x21 and rx.data[1:4] == b"AUX"):
                        need_redraw_at = time.time() + 0.18
                elif rx.can_id == 0x0A9 and len(rx.data) >= 4 and rx.data[0] == 0x03 and rx.data[1] == 0x89:
                    if not args.no_handshake:
                        bus.send(_make_frame(0x4A9, b"\x74\x81\x81\x81\x81\x81\x81\x81"))
                    k, c = rx.data[2], rx.data[3]
                    if (k, c) in ((0x01, 0x01), (0x01, 0x41)):
                        sel = (sel + (1 if c == 0x01 else -1)) % 5
                        lbls = labels(dt_now)
                        _send_isotp_121(
                            bus, _build_menu_item_payload(0x7E, sel, True, lbls[sel]),
                            rx_log, ack_swc=(not args.no_handshake))
                        scroll_cooldown_until = time.time() + 0.45
                    elif (k, c) == (0x00, 0x85):
                        menu_open = False

        while True:
            now = time.time()
            dt = now - t0
            if args.seconds and dt >= args.seconds:
                break
            if not args.no_handshake and now >= next_hb:
                bus.send(_make_frame(0x3DF, b"\x79\x00\x81\x81\x81\x81\x81\x81"))
                next_hb = now + 0.5
            batch = list(bus.poll(0.01))
            if rx_log:
                batch = list(rx_log) + batch
                rx_log.clear()
            handle_swc_frames(batch, dt)
            if not menu_open:
                break
            if need_redraw_at and now >= need_redraw_at:
                need_redraw_at = 0.0
                send_full(dt)
            if now >= next_upd and now >= scroll_cooldown_until:
                lbls = labels(dt)
                # Aggiorna solo la riga selezionata con 0x7E (mandare 0x76 a menu aperto può inchiodare il cursore)
                _send_isotp_121(
                    bus, _build_menu_item_payload(0x7E, sel, True, lbls[sel]),
                    rx_log, ack_swc=(not args.no_handshake), retries=0)
                updates += 1
                next_upd = time.time() + step
    except KeyboardInterrupt:
        pass
    finally:
        if args.no_handshake:
            try:
                ok = close_to_aux()
                print("Chiusura telemetria -> AUX (ACK: %s, cicli: %d)" % (
                    "SI" if ok else "NO", updates))
            except Exception:
                pass
        bus.close()
    return 0


# --------------------------------------------------------------------------
# Riga di comando
# --------------------------------------------------------------------------

def build_parser():
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--port", help="porta seriale (default: trova l'Arduino da solo)")
    common.add_argument("--baud", type=int, default=BAUD_DEFAULT,
                        help="baud della seriale (default %d)" % BAUD_DEFAULT)

    filters = argparse.ArgumentParser(add_help=False)
    filters.add_argument("--ids", help="solo questi ID, esadecimali separati da virgola")
    filters.add_argument("--hide", help="nascondi questi ID")

    parser = argparse.ArgumentParser(
        description="Strumenti CAN da terminale per il firmware canSniffer.")
    sub = parser.add_subparsers(dest="command")

    sub.add_parser("ports", help="elenca le porte seriali").set_defaults(func=cmd_ports)

    p = sub.add_parser("monitor", parents=[common, filters], help="tabella live per ID")
    p.add_argument("--changing", action="store_true",
                   help="mostra solo gli ID cambiati di recente")
    p.add_argument("--window", type=float, default=5.0,
                   help="secondi di memoria per --changing (default 5)")
    p.add_argument("--log", help="salva anche su file")
    p.add_argument("--seconds", type=float, help="esci dopo N secondi")
    p.set_defaults(func=cmd_monitor)

    p = sub.add_parser("watch", parents=[common, filters],
                       help="stampa solo i cambiamenti dopo una fase di apprendimento")
    p.add_argument("--learn", type=float, default=5.0,
                   help="secondi di apprendimento del rumore (default 5, 0 = nessuno)")
    p.add_argument("--log", help="salva anche su file")
    p.add_argument("--seconds", type=float, help="esci dopo N secondi")
    p.add_argument("--replay", metavar="FILE", help="analizza un file invece del bus")
    p.set_defaults(func=cmd_watch)

    p = sub.add_parser("record", parents=[common, filters], help="registra su file")
    p.add_argument("file")
    p.add_argument("--seconds", type=float, help="fermati dopo N secondi")
    p.set_defaults(func=cmd_record)

    p = sub.add_parser("summary", parents=[filters], help="statistiche di una registrazione")
    p.add_argument("file")
    p.add_argument("--payloads", type=int, default=0, metavar="N",
                   help="mostra anche i primi N payload diversi di ogni ID")
    p.set_defaults(func=cmd_summary)

    p = sub.add_parser("diff", help="confronta gli ID di due registrazioni")
    p.add_argument("a")
    p.add_argument("b")
    p.set_defaults(func=cmd_diff)

    p = sub.add_parser("send", parents=[common], help="trasmette un frame")
    p.add_argument("id", help="ID esadecimale, es. 121")
    p.add_argument("data", nargs="*", help="byte esadecimali, es. 10 1C 7F")
    p.add_argument("--every", type=float, metavar="MS", help="ripeti ogni MS millisecondi")
    p.add_argument("--count", type=int, help="numero di invii (default 1, infinito con --every)")
    p.add_argument("--listen", type=float, default=2.0,
                   help="secondi di ascolto dopo l'ultimo invio (default 2)")
    p.add_argument("--show", help="mostra solo le risposte con questi ID")
    p.set_defaults(func=cmd_send)

    p = sub.add_parser("replay", parents=[common, filters],
                       help="ritrasmette frame registrati con i tempi originali")
    p.add_argument("file")
    p.add_argument("--all", action="store_true", help="ritrasmetti tutti gli ID (rischioso)")
    p.add_argument("--speed", type=float, default=1.0, help="moltiplicatore di velocità")
    p.add_argument("--loop", action="store_true", help="ripeti finché non premi Ctrl-C")
    p.add_argument("--min-gap", type=float, default=3.0, metavar="MS",
                   help="pausa minima tra due invii (default 3 ms)")
    p.add_argument("--listen", type=float, default=2.0,
                   help="secondi di ascolto dopo l'ultimo invio (default 2)")
    p.add_argument("--show", help="mostra solo le risposte con questi ID")
    p.add_argument("--dry-run", type=int, nargs="?", const=20, default=0, metavar="N",
                   help="non trasmettere: stampa i primi N frame che verrebbero inviati")
    p.add_argument("-v", "--verbose", action="store_true", help="stampa ogni frame inviato")
    p.set_defaults(func=cmd_replay)

    p = sub.add_parser("decode", parents=[common],
                       help="decodifica leggibile del bus multimedia (0A9 volante, 121 display)")
    p.add_argument("--replay", metavar="FILE", help="decodifica un file .log invece del bus")
    p.add_argument("--seconds", type=float, help="fermati dopo N secondi")
    p.add_argument("--all", action="store_true", help="mostra anche heartbeat e ACK")
    p.set_defaults(func=cmd_decode)

    p = sub.add_parser("display", parents=[common],
                       help="simula la radio Renault e scrive testo custom sul display")
    p.add_argument("text", help="testo da mostrare (>12 caratteri = scrolling automatico)")
    p.add_argument("--short", help="testo corto opzionale (fino a 8 caratteri)")
    p.add_argument("--icons", default="5555FF",
                   help="3 byte esadecimali per le icone (default 5555FF, es. 2555FF o AAAAFF)")
    p.add_argument("--preset", type=int, default=0,
                   help="numero preset 1..6 da mostrare (default 0 = nessuno)")
    p.add_argument("--scroll-ms", type=int, default=350,
                   help="velocità scrolling in ms per carattere (default 350)")
    p.add_argument("--seconds", type=float, default=12.0,
                   help="secondi di mantenimento keep-alive (default 12, 0 = infinito)")
    p.set_defaults(func=cmd_display)

    p = sub.add_parser("menu", parents=[common],
                       help="mostra un menu multi-riga nativo sul display navigabile dal volante")
    p.add_argument("items", nargs="*",
                   help="voci del menu (default: SPOTIFY NAVIGATORE TELEFONO TELEMETRIA IMPOSTAZIONI)")
    p.add_argument("--no-handshake", action="store_true",
                   help="non simulare 3DF/1B1 (usa quando la radio è già accesa su AUX)")
    p.add_argument("--seconds", type=float, default=20.0,
                   help="durata in secondi (default 20, 0 = infinito)")
    p.set_defaults(func=cmd_menu)

    p = sub.add_parser("glyphs", parents=[common],
                       help="esplora tutte le icone/simboli del font interno con la rotellina")
    p.add_argument("--no-handshake", action="store_true",
                   help="usa con radio già accesa su AUX")
    p.add_argument("--seconds", type=float, default=45.0,
                   help="durata in secondi (default 45, 0 = infinito)")
    p.set_defaults(func=cmd_glyphs)

    p = sub.add_parser("telemetry", parents=[common],
                       help="demo cruscotto telemetria live multi-riga (RPM/VEL/CONS) sul display")
    p.add_argument("--no-handshake", action="store_true",
                   help="usa con radio già accesa su AUX")
    p.add_argument("--rate-ms", type=int, default=250,
                   help="intervallo aggiornamento in ms (default 250)")
    p.add_argument("--seconds", type=float, default=0.0,
                   help="durata in secondi (default 0 = infinito, Ctrl-C o MUTE LONG per uscire)")
    p.set_defaults(func=cmd_telemetry)

    return parser


def main(argv=None):
    parser = build_parser()
    args = parser.parse_args(argv)
    if not getattr(args, "func", None):
        parser.print_help()
        return 1
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
