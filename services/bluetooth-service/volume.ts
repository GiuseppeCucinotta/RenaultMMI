import { spawn } from "node:child_process";

/**
 * The entertainment volume is applied ONLY to the Bluetooth phone's A2DP audio
 * path (never the system master), so it keeps working regardless of whether the
 * phone supports AVRCP absolute volume.
 *
 * When the Raspberry Pi acts as an A2DP **Sink** (phone streaming music into
 * the car), PipeWire exposes the phone's audio as a `bluez_input.<MAC>` stream
 * feeding a sink-input loopback (`pactl list sink-inputs` →
 * `pactl set-sink-input-volume`). If no matching sink-input exists (e.g. a
 * classic `bluez_output` / `bluez_sink` output sink), we fall back to
 * `pactl list sinks short` → `pactl set-sink-volume`.
 *
 * Requires an audio server exposing `pactl` (PulseAudio, or `pipewire-pulse`
 * which ships with PipeWire on Raspberry Pi OS).
 */

const PACTL_TIMEOUT_MS = 2000;

export interface PactlResult {
  ok: boolean;
  stdout: string;
}

export type PactlRunner = (args: string[]) => Promise<PactlResult>;

export interface SetBluetoothVolumeOptions {
  /** Injectable `pactl` runner (used by tests to avoid spawning a subprocess). */
  runPactl?: PactlRunner;
}

interface MacTokens {
  underscore: string;
  colon: string;
}

const SINK_INPUT_HEADER_RE = /^Sink Input #(\d+)\b/;
const PROPERTY_LINE_RE = /^\s*([A-Za-z0-9._-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|(.*?))\s*$/;
const MATCHING_PROPERTY_KEYS = new Set([
  "node.name",
  "media.name",
  "application.name",
  "device.string",
  "api.bluez5.address",
  "bluez_input",
]);

function normalizeMacTokens(address: string | null): MacTokens | null {
  if (!address) return null;
  const trimmed = address.trim().toUpperCase();
  if (!trimmed) return null;
  const underscore = trimmed.replace(/[:-]/g, "_");
  const colon = trimmed.replace(/[_-]/g, ":");
  return { underscore, colon };
}

function containsMac(value: string, mac: MacTokens): boolean {
  const upper = value.toUpperCase();
  return upper.includes(mac.underscore) || upper.includes(mac.colon);
}

function isHeadsetProfile(profile: string | undefined): boolean {
  if (!profile) return false;
  const lower = profile.toLowerCase();
  return lower.startsWith("headset") || lower.startsWith("hfp") || lower.startsWith("hsp");
}

/**
 * Parses `pactl list sink-inputs` output and returns the numeric IDs of every
 * A2DP sink-input stream matching `deviceAddress`. Never matches unrelated
 * Bluetooth devices or HFP/HSP telephony streams, and returns `[]` when no
 * phone address is known.
 */
export function findBluezSinkInputIds(output: string, deviceAddress: string | null): string[] {
  const mac = normalizeMacTokens(deviceAddress);
  if (!mac) return [];

  const matches: string[] = [];
  let currentId: string | null = null;
  let props = new Map<string, string>();

  const flush = (): void => {
    if (currentId === null) return;
    if (!isHeadsetProfile(props.get("api.bluez5.profile"))) {
      let matched = false;
      for (const [key, value] of props) {
        if (MATCHING_PROPERTY_KEYS.has(key) && containsMac(value, mac)) {
          matched = true;
          break;
        }
        if (value.toLowerCase().includes("bluez_input") && containsMac(value, mac)) {
          matched = true;
          break;
        }
      }
      if (matched) matches.push(currentId);
    }
    currentId = null;
    props = new Map<string, string>();
  };

  for (const line of output.split(/\r?\n/)) {
    const header = SINK_INPUT_HEADER_RE.exec(line);
    if (header) {
      flush();
      currentId = header[1] ?? null;
      continue;
    }
    if (currentId === null) continue;
    const prop = PROPERTY_LINE_RE.exec(line);
    if (prop) {
      const key = prop[1]?.toLowerCase();
      const value = prop[2] ?? prop[3] ?? "";
      if (key) props.set(key, value);
    }
  }
  flush();

  return matches;
}

/**
 * Parses `pactl list sinks short` output and returns the `bluez_output` /
 * `bluez_sink` name matching `deviceAddress`, or `null` if none matches or no
 * address is known.
 */
export function parseBluezSinkFromShortList(
  output: string,
  deviceAddress: string | null,
): string | null {
  const mac = normalizeMacTokens(deviceAddress);
  if (!mac) return null;

  for (const line of output.split(/\r?\n/)) {
    const lower = line.toLowerCase();
    if (
      (lower.includes("bluez_output") || lower.includes("bluez_sink")) &&
      containsMac(line, mac)
    ) {
      const name = line.trim().split(/\s+/)[1] ?? null;
      if (name) return name;
    }
  }
  return null;
}

/**
 * Executes `pactl` with a bounded timeout so a hung PipeWire/PulseAudio daemon
 * can never stall the Bluetooth service or Electron's volume queue.
 */
export function execPactl(args: string[], timeoutMs = PACTL_TIMEOUT_MS): Promise<PactlResult> {
  return new Promise((resolve) => {
    const child = spawn("pactl", args, { stdio: ["ignore", "pipe", "ignore"] });
    let stdout = "";
    let settled = false;

    const finish = (result: PactlResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const timer = setTimeout(() => {
      try {
        child.kill("SIGTERM");
      } catch {
        // Child already exited.
      }
      finish({ ok: false, stdout: "" });
    }, timeoutMs);
    timer.unref?.();

    child.stdout?.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.on("error", () => finish({ ok: false, stdout: "" }));
    child.on("close", (code) => finish({ ok: code === 0, stdout }));
  });
}

export async function setBluetoothVolume(
  percent: number,
  deviceAddress: string | null = null,
  options: SetBluetoothVolumeOptions = {},
): Promise<boolean> {
  // Never touch an unrelated Bluetooth output or stream (such as a developer's
  // headphones on a desktop PC) when no phone address is known.
  if (!normalizeMacTokens(deviceAddress)) return false;

  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  const run = options.runPactl ?? execPactl;

  // 1. Prefer PipeWire A2DP Sink loopback (`bluez_input.<MAC>` sink-input).
  const sinkInputsResult = await run(["list", "sink-inputs"]);
  if (sinkInputsResult.ok) {
    const inputIds = findBluezSinkInputIds(sinkInputsResult.stdout, deviceAddress);
    if (inputIds.length > 0) {
      let appliedAny = false;
      for (const id of inputIds) {
        const result = await run(["set-sink-input-volume", id, `${clamped}%`]);
        if (result.ok) appliedAny = true;
      }
      if (appliedAny) return true;
    }
  }

  // 2. Fall back to classic `bluez_output` / `bluez_sink` output sink.
  const sinksResult = await run(["list", "sinks", "short"]);
  if (!sinksResult.ok) return false;
  const sink = parseBluezSinkFromShortList(sinksResult.stdout, deviceAddress);
  if (!sink) return false;
  const applied = await run(["set-sink-volume", sink, `${clamped}%`]);
  return applied.ok;
}
