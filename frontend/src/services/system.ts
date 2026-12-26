import type {
  BrightnessResult,
  GitApplyResult,
  GitUpdateStatus,
  HardwareInfo,
  ServiceLifecycleSettings,
  SystemAPI,
  WifiActionResult,
  WifiNetwork,
  WifiStatus,
} from "@/types/system-api";

export type {
  BrightnessResult,
  GitApplyResult,
  GitCommitInfo,
  GitUpdateStatus,
  HardwareInfo,
  ServiceHealthSummary,
  ServiceLifecycleSettings,
  SystemAPI,
  WifiActionResult,
  WifiNetwork,
  WifiStatus,
} from "@/types/system-api";

const MOCK_GIB = 1024 * 1024 * 1024;
const mockStartedAt = Date.now();

let mockWifiSsid: string | null = "Modus-Hotspot";

const MOCK_NETWORKS: ReadonlyArray<Omit<WifiNetwork, "active">> = [
  { ssid: "Modus-Hotspot", signal: 86, security: "WPA2", secured: true, frequencyMHz: 5180 },
  { ssid: "Garage-5G", signal: 68, security: "WPA2 WPA3", secured: true, frequencyMHz: 5240 },
  { ssid: "Service-Guest", signal: 44, security: "", secured: false, frequencyMHz: 2437 },
];

function getBridge(): SystemAPI | undefined {
  return typeof window !== "undefined" ? window.systemAPI : undefined;
}

export function hasSystemApi(): boolean {
  return Boolean(getBridge());
}

export async function getHardwareInfo(): Promise<HardwareInfo> {
  const bridge = getBridge();
  if (bridge) return bridge.getHardwareInfo();

  return {
    hostname: "renault-mmi-dev",
    platform: "linux",
    arch: "arm64",
    osRelease: "6.6.51-rpi-v8",
    cpuModel: "ARM Cortex-A76 (Browser Preview)",
    cpuCores: 4,
    cpuTempC: 46.5,
    memoryTotalBytes: 8 * MOCK_GIB,
    memoryFreeBytes: Math.round(4.9 * MOCK_GIB),
    diskTotalBytes: 64 * MOCK_GIB,
    diskFreeBytes: 42 * MOCK_GIB,
    uptimeSeconds: Math.max(120, Math.floor((Date.now() - mockStartedAt) / 1000) + 120),
    appVersion: "0.0.0-dev",
    electronVersion: "browser",
    nodeVersion: "browser",
    chromeVersion: "browser",
    gitBranch: "feat/settings-refinement",
    gitCommit: "dev0000",
    services: [
      { id: "jukebox", ok: true, phase: "running", suspended: false },
      { id: "bluetooth", ok: true, phase: "running", suspended: false },
      { id: "cd", ok: true, phase: "suspended", suspended: true },
      { id: "settings", ok: true, phase: "running", suspended: false },
      { id: "trip", ok: true, phase: "running", suspended: false },
      { id: "vehicle", ok: true, phase: "running", suspended: false },
    ],
  };
}

export async function checkUpdates(): Promise<GitUpdateStatus> {
  const bridge = getBridge();
  if (bridge) return bridge.checkUpdates();

  return {
    available: false,
    branch: "feat/settings-refinement",
    currentCommit: "dev0000",
    remoteCommit: "dev0000",
    behindCount: 0,
    dirty: false,
    commits: [],
    checkedAt: Date.now(),
  };
}

export async function applyUpdate(): Promise<GitApplyResult> {
  const bridge = getBridge();
  if (bridge) return bridge.applyUpdate();

  return {
    ok: true,
    updated: false,
    message: "Already up to date (browser preview)",
    previousCommit: "dev0000",
    currentCommit: "dev0000",
    needsRestart: false,
  };
}

export async function getWifiStatus(): Promise<WifiStatus> {
  const bridge = getBridge();
  if (bridge) return bridge.getWifiStatus();

  if (!mockWifiSsid) {
    return {
      available: true,
      connected: false,
      ssid: null,
      ipAddress: null,
      signal: null,
    };
  }

  const matched = MOCK_NETWORKS.find((n) => n.ssid === mockWifiSsid);
  return {
    available: true,
    connected: true,
    ssid: mockWifiSsid,
    ipAddress: "192.168.43.12",
    signal: matched?.signal ?? 78,
  };
}

export async function scanWifi(): Promise<WifiNetwork[]> {
  const bridge = getBridge();
  if (bridge) return bridge.scanWifi();

  return MOCK_NETWORKS.map((net) => ({
    ...net,
    active: net.ssid === mockWifiSsid,
  })).sort((a, b) => {
    if (a.active !== b.active) return a.active ? -1 : 1;
    return b.signal - a.signal;
  });
}

export async function connectWifi(ssid: string, password?: string): Promise<WifiActionResult> {
  const bridge = getBridge();
  if (bridge) return bridge.connectWifi(ssid, password);

  const trimmed = ssid.trim();
  if (!trimmed) return { ok: false, message: "SSID is required" };
  mockWifiSsid = trimmed;
  return { ok: true, message: `Connected to ${trimmed} (browser preview)` };
}

export async function disconnectWifi(): Promise<WifiActionResult> {
  const bridge = getBridge();
  if (bridge) return bridge.disconnectWifi();

  mockWifiSsid = null;
  return { ok: true, message: "Disconnected (browser preview)" };
}

export async function setBrightness(percent: number): Promise<BrightnessResult> {
  const bridge = getBridge();
  if (bridge) return bridge.setBrightness(percent);

  const appliedPercent = Number.isFinite(percent)
    ? Math.max(15, Math.min(100, Math.round(percent)))
    : 100;
  return { hardware: false, appliedPercent };
}

export async function applyServiceLifecycle(
  settings: ServiceLifecycleSettings,
): Promise<{ ok: boolean }> {
  const bridge = getBridge();
  if (bridge) return bridge.applyServiceLifecycle(settings);

  return { ok: true };
}
