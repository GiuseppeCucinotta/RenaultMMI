import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { WifiActionResult, WifiNetwork, WifiStatus } from "../src/types/system-api";

const execFileAsync = promisify(execFile);
const NMCLI_TIMEOUT_MS = 10_000;

/**
 * Splits a single `nmcli -t` (terse) output line on unescaped `:` separators,
 * unescaping `\:` and `\\` sequences within each field.
 */
function splitNmcliLine(line: string): string[] {
  const fields: string[] = [];
  let current = "";
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === "\\" && i + 1 < line.length) {
      current += line[i + 1];
      i += 1;
    } else if (ch === ":") {
      fields.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  fields.push(current);
  return fields;
}

function unescapeNmcliValue(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    if (raw[i] === "\\" && i + 1 < raw.length) {
      out += raw[i + 1];
      i += 1;
    } else {
      out += raw[i];
    }
  }
  return out;
}

function splitFirstUnescapedColon(line: string): [string, string] | null {
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] === "\\" && i + 1 < line.length) {
      i += 1;
      continue;
    }
    if (line[i] === ":") {
      return [line.slice(0, i), unescapeNmcliValue(line.slice(i + 1))];
    }
  }
  return null;
}

function parseFrequencyMHz(raw: string | undefined): number | null {
  if (!raw) return null;
  const match = raw.match(/(\d+)/);
  if (!match) return null;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

/**
 * Parses `nmcli -t -f IN-USE,SSID,SIGNAL,SECURITY,FREQ device wifi list`.
 *
 * Skips hidden/empty SSIDs, deduplicates multi-BSSID networks by SSID keeping
 * the strongest signal and preserving the `active` flag, and sorts active
 * networks first followed by descending signal strength.
 */
export function parseNmcliWifiList(stdout: string): WifiNetwork[] {
  const bySsid = new Map<string, WifiNetwork>();

  for (const rawLine of stdout.split(/\r?\n/)) {
    if (!rawLine) continue;
    const fields = splitNmcliLine(rawLine);
    if (fields.length < 4) continue;

    const active = fields[0].trim() === "*";
    const ssid = fields[1];
    if (!ssid || ssid.trim().length === 0) continue;

    const rawSignal = Number.parseInt(fields[2], 10);
    const signal = Number.isFinite(rawSignal) ? Math.max(0, Math.min(100, rawSignal)) : 0;

    const rawSecurity = (fields[3] ?? "").trim();
    const security = rawSecurity === "--" ? "" : rawSecurity;
    const secured = security.length > 0;
    const frequencyMHz = parseFrequencyMHz(fields[4]);

    const candidate: WifiNetwork = {
      ssid,
      signal,
      security,
      secured,
      active,
      frequencyMHz,
    };

    const existing = bySsid.get(ssid);
    if (!existing) {
      bySsid.set(ssid, candidate);
    } else {
      const best = candidate.signal > existing.signal ? candidate : existing;
      const mergedSecurity = best.security || existing.security || candidate.security;
      bySsid.set(ssid, {
        ...best,
        active: existing.active || candidate.active,
        security: mergedSecurity,
        secured: mergedSecurity.length > 0,
        frequencyMHz: best.frequencyMHz ?? existing.frequencyMHz ?? candidate.frequencyMHz,
      });
    }
  }

  return Array.from(bySsid.values()).sort((a, b) => {
    if (a.active !== b.active) return a.active ? -1 : 1;
    if (b.signal !== a.signal) return b.signal - a.signal;
    return a.ssid.localeCompare(b.ssid);
  });
}

export interface ActiveWifiInfo {
  connected: boolean;
  ssid: string | null;
  ipAddress: string | null;
}

/**
 * Parses `nmcli -t -f GENERAL.TYPE,GENERAL.STATE,GENERAL.CONNECTION,IP4.ADDRESS device show`.
 */
export function parseNmcliActiveWifi(stdout: string): ActiveWifiInfo {
  interface DeviceBlock {
    type?: string;
    state?: string;
    connection?: string;
    ipAddress?: string;
  }

  const blocks: DeviceBlock[] = [];
  let current: DeviceBlock = {};

  const flush = (): void => {
    if (Object.keys(current).length > 0) {
      blocks.push(current);
      current = {};
    }
  };

  for (const rawLine of stdout.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      flush();
      continue;
    }

    const pair = splitFirstUnescapedColon(rawLine);
    if (!pair) continue;
    const [key, value] = pair;

    if (key === "GENERAL.TYPE") {
      if (current.type !== undefined) flush();
      current.type = value.trim().toLowerCase();
    } else if (key === "GENERAL.STATE") {
      current.state = value.trim();
    } else if (key === "GENERAL.CONNECTION") {
      const conn = value.trim();
      current.connection = conn && conn !== "--" ? conn : undefined;
    } else if (key === "IP4.ADDRESS" || key.startsWith("IP4.ADDRESS[")) {
      if (!current.ipAddress) {
        const ip = value.trim().split("/")[0]?.trim();
        if (ip && ip !== "--") current.ipAddress = ip;
      }
    }
  }
  flush();

  for (const block of blocks) {
    if (block.type !== "wifi") continue;
    const state = block.state ?? "";
    const isConnected =
      state.startsWith("100") || (/\bconnected\b/i.test(state) && !/\bdisconnected\b/i.test(state));
    if (isConnected) {
      return {
        connected: true,
        ssid: block.connection ?? null,
        ipAddress: block.ipAddress ?? null,
      };
    }
  }

  return { connected: false, ssid: null, ipAddress: null };
}

function isEnoent(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}

function formatExecError(error: unknown): string {
  if (typeof error === "object" && error !== null) {
    const stderr = "stderr" in error ? String((error as { stderr?: unknown }).stderr ?? "").trim() : "";
    if (stderr) return stderr;
    if ("message" in error && typeof (error as { message?: unknown }).message === "string") {
      return (error as { message: string }).message;
    }
  }
  return String(error);
}

async function runNmcli(args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("nmcli", args, {
    timeout: NMCLI_TIMEOUT_MS,
    encoding: "utf8",
  });
  return stdout;
}

export async function getWifiStatus(): Promise<WifiStatus> {
  try {
    const showOut = await runNmcli([
      "-t",
      "-f",
      "GENERAL.TYPE,GENERAL.STATE,GENERAL.CONNECTION,IP4.ADDRESS",
      "device",
      "show",
    ]);
    const active = parseNmcliActiveWifi(showOut);

    let signal: number | null = null;
    if (active.connected) {
      try {
        const listOut = await runNmcli([
          "-t",
          "-f",
          "IN-USE,SSID,SIGNAL,SECURITY,FREQ",
          "device",
          "wifi",
          "list",
          "--rescan",
          "no",
        ]);
        const networks = parseNmcliWifiList(listOut);
        const match =
          networks.find((n) => n.active) ??
          (active.ssid ? networks.find((n) => n.ssid === active.ssid) : undefined);
        signal = match?.signal ?? null;
      } catch {
        // Signal lookup is best-effort
      }
    }

    return {
      available: true,
      connected: active.connected,
      ssid: active.ssid,
      ipAddress: active.ipAddress,
      signal,
    };
  } catch (error) {
    if (isEnoent(error)) {
      return {
        available: false,
        connected: false,
        ssid: null,
        ipAddress: null,
        signal: null,
        error: "nmcli not available",
      };
    }
    return {
      available: false,
      connected: false,
      ssid: null,
      ipAddress: null,
      signal: null,
      error: formatExecError(error),
    };
  }
}

export async function scanWifi(): Promise<WifiNetwork[]> {
  try {
    const stdout = await runNmcli([
      "-t",
      "-f",
      "IN-USE,SSID,SIGNAL,SECURITY,FREQ",
      "device",
      "wifi",
      "list",
      "--rescan",
      "yes",
    ]);
    return parseNmcliWifiList(stdout);
  } catch (error) {
    if (isEnoent(error)) return [];
    // Some environments disallow forced rescan without elevated polkit rules; fall back to cached list.
    try {
      const stdout = await runNmcli([
        "-t",
        "-f",
        "IN-USE,SSID,SIGNAL,SECURITY,FREQ",
        "device",
        "wifi",
        "list",
        "--rescan",
        "no",
      ]);
      return parseNmcliWifiList(stdout);
    } catch {
      return [];
    }
  }
}

export async function connectWifi(ssid: string, password?: string): Promise<WifiActionResult> {
  const trimmedSsid = ssid.trim();
  if (!trimmedSsid) {
    return { ok: false, message: "SSID is required" };
  }

  const args = ["device", "wifi", "connect", trimmedSsid];
  if (password && password.length > 0) {
    args.push("password", password);
  }

  try {
    const stdout = await runNmcli(args);
    return { ok: true, message: stdout.trim() || undefined };
  } catch (error) {
    if (isEnoent(error)) {
      return { ok: false, message: "nmcli not available" };
    }
    return { ok: false, message: formatExecError(error) };
  }
}

export async function disconnectWifi(): Promise<WifiActionResult> {
  try {
    const statusOut = await runNmcli(["-t", "-f", "DEVICE,TYPE,STATE", "device", "status"]);
    let wifiDevice: string | null = null;
    for (const rawLine of statusOut.split(/\r?\n/)) {
      if (!rawLine) continue;
      const [device, type, state] = splitNmcliLine(rawLine);
      if (type?.trim().toLowerCase() === "wifi" && state?.trim().toLowerCase() === "connected") {
        wifiDevice = device.trim();
        break;
      }
    }

    if (!wifiDevice) {
      return { ok: true, message: "No active Wi-Fi connection" };
    }

    const stdout = await runNmcli(["device", "disconnect", wifiDevice]);
    return { ok: true, message: stdout.trim() || undefined };
  } catch (error) {
    if (isEnoent(error)) {
      return { ok: false, message: "nmcli not available" };
    }
    return { ok: false, message: formatExecError(error) };
  }
}
