import { readFile, statfs } from "node:fs/promises";
import os from "node:os";
import type { IpcMain } from "electron";
import type {
  HardwareInfo,
  ServiceHealthSummary,
  ServiceLifecycleSettings,
} from "../src/types/system-api";
import { setBacklightBrightness } from "./backlight";
import { applyGitUpdate, checkGitUpdates, getGitInfo } from "./git-updates";
import { connectWifi, disconnectWifi, getWifiStatus, scanWifi } from "./wifi-nmcli";

const HEALTH_TIMEOUT_MS = 800;
const LIFECYCLE_TIMEOUT_MS = 2_000;
const THERMAL_ZONE_PATH = "/sys/class/thermal/thermal_zone0/temp";

export interface ServicePortsMap {
  jukebox: number;
  bluetooth: number;
  cd: number;
  settings: number;
  trip: number;
  vehicle: number;
}

const SERVICE_IDS: ReadonlyArray<keyof ServicePortsMap> = [
  "jukebox",
  "bluetooth",
  "cd",
  "settings",
  "trip",
  "vehicle",
];

async function readCpuTempC(): Promise<number | null> {
  try {
    const raw = (await readFile(THERMAL_ZONE_PATH, "utf8")).trim();
    const parsed = Number.parseFloat(raw);
    if (!Number.isFinite(parsed)) return null;
    const celsius = parsed > 200 ? parsed / 1000 : parsed;
    return Math.round(celsius * 10) / 10;
  } catch {
    return null;
  }
}

async function readDiskUsage(): Promise<{ totalBytes: number | null; freeBytes: number | null }> {
  try {
    const stats = await statfs("/");
    const totalBytes = Number(stats.bsize) * Number(stats.blocks);
    const freeBytes = Number(stats.bsize) * Number(stats.bavail);
    return {
      totalBytes: Number.isFinite(totalBytes) ? totalBytes : null,
      freeBytes: Number.isFinite(freeBytes) ? freeBytes : null,
    };
  } catch {
    return { totalBytes: null, freeBytes: null };
  }
}

async function probeServiceHealth(id: string, port: number): Promise<ServiceHealthSummary> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HEALTH_TIMEOUT_MS);
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/health`, {
      signal: controller.signal,
    });
    if (!response.ok) return { id, ok: false };
    const body = (await response.json()) as {
      ok?: unknown;
      phase?: unknown;
      suspended?: unknown;
    };
    return {
      id,
      ok: body?.ok === true,
      phase: typeof body?.phase === "string" ? body.phase : undefined,
      suspended: typeof body?.suspended === "boolean" ? body.suspended : undefined,
    };
  } catch {
    return { id, ok: false };
  } finally {
    clearTimeout(timer);
  }
}

export async function getHardwareInfo(
  repoRoot: string,
  servicePorts: ServicePortsMap,
  appVersion = "0.0.0",
): Promise<HardwareInfo> {
  const cpus = os.cpus();
  const [cpuTempC, disk, git, services] = await Promise.all([
    readCpuTempC(),
    readDiskUsage(),
    getGitInfo(repoRoot),
    Promise.all(SERVICE_IDS.map((id) => probeServiceHealth(id, servicePorts[id]))),
  ]);

  return {
    hostname: os.hostname(),
    platform: process.platform,
    arch: process.arch,
    osRelease: os.release(),
    cpuModel: cpus[0]?.model?.trim() || "Unknown",
    cpuCores: cpus.length,
    cpuTempC,
    memoryTotalBytes: os.totalmem(),
    memoryFreeBytes: os.freemem(),
    diskTotalBytes: disk.totalBytes,
    diskFreeBytes: disk.freeBytes,
    uptimeSeconds: Math.floor(os.uptime()),
    appVersion,
    electronVersion: process.versions.electron ?? "",
    nodeVersion: process.versions.node ?? "",
    chromeVersion: process.versions.chrome ?? "",
    gitBranch: git.branch,
    gitCommit: git.commit,
    services,
  };
}

export async function applyServiceLifecycle(
  servicePorts: ServicePortsMap,
  settings: ServiceLifecycleSettings,
): Promise<{ ok: boolean }> {
  const payload = {
    autoSuspend: Boolean(settings.autoSuspend),
    idleTimeoutMs: Number.isFinite(settings.idleTimeoutMs)
      ? Math.max(0, Math.round(settings.idleTimeoutMs))
      : 60_000,
  };

  const results = await Promise.all(
    SERVICE_IDS.map(async (id) => {
      const port = servicePorts[id];
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), LIFECYCLE_TIMEOUT_MS);
      try {
        const response = await fetch(`http://127.0.0.1:${port}/api/settings`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
        await response.arrayBuffer().catch(() => undefined);
        return response.ok;
      } catch {
        return false;
      } finally {
        clearTimeout(timer);
      }
    }),
  );

  return { ok: results.some(Boolean) };
}

export interface RegisterSystemIpcOptions {
  repoRoot: string;
  servicePorts: ServicePortsMap;
  getAppVersion: () => string;
}

export function registerSystemIpc(ipcMain: IpcMain, options: RegisterSystemIpcOptions): void {
  ipcMain.handle("system:get-hardware-info", () =>
    getHardwareInfo(options.repoRoot, options.servicePorts, options.getAppVersion()),
  );

  ipcMain.handle("system:check-updates", () => checkGitUpdates(options.repoRoot));

  ipcMain.handle("system:apply-update", () => applyGitUpdate(options.repoRoot));

  ipcMain.handle("system:wifi-status", () => getWifiStatus());

  ipcMain.handle("system:wifi-scan", () => scanWifi());

  ipcMain.handle(
    "system:wifi-connect",
    (_event, payload: { ssid?: unknown; password?: unknown }) => {
      const ssid = typeof payload?.ssid === "string" ? payload.ssid : "";
      const password = typeof payload?.password === "string" ? payload.password : undefined;
      return connectWifi(ssid, password);
    },
  );

  ipcMain.handle("system:wifi-disconnect", () => disconnectWifi());

  ipcMain.handle("system:set-brightness", (_event, payload: { percent?: unknown }) =>
    setBacklightBrightness(Number(payload?.percent)),
  );

  ipcMain.handle(
    "system:apply-service-lifecycle",
    (_event, payload: { autoSuspend?: unknown; idleTimeoutMs?: unknown }) => {
      const autoSuspend = payload?.autoSuspend !== false;
      const rawTimeout = Number(payload?.idleTimeoutMs);
      const idleTimeoutMs = Number.isFinite(rawTimeout) ? Math.max(0, Math.round(rawTimeout)) : 60_000;
      return applyServiceLifecycle(options.servicePorts, { autoSuspend, idleTimeoutMs });
    },
  );
}
