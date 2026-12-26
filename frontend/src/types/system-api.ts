export interface ServiceHealthSummary {
  id: string;
  ok: boolean;
  phase?: string;
  suspended?: boolean;
}

export interface HardwareInfo {
  hostname: string;
  platform: string;
  arch: string;
  osRelease: string;
  cpuModel: string;
  cpuCores: number;
  cpuTempC: number | null;
  memoryTotalBytes: number;
  memoryFreeBytes: number;
  diskTotalBytes: number | null;
  diskFreeBytes: number | null;
  uptimeSeconds: number;
  appVersion: string;
  electronVersion: string;
  nodeVersion: string;
  chromeVersion: string;
  gitBranch: string | null;
  gitCommit: string | null;
  services: ServiceHealthSummary[];
}

export interface GitCommitInfo {
  hash: string;
  subject: string;
  date: string;
}

export interface GitUpdateStatus {
  available: boolean;
  branch: string | null;
  currentCommit: string | null;
  remoteCommit: string | null;
  behindCount: number;
  dirty: boolean;
  commits: GitCommitInfo[];
  checkedAt: number;
  error?: string;
}

export interface GitApplyResult {
  ok: boolean;
  updated: boolean;
  message: string;
  previousCommit: string | null;
  currentCommit: string | null;
  needsRestart: boolean;
}

export interface WifiNetwork {
  ssid: string;
  signal: number;
  security: string;
  secured: boolean;
  active: boolean;
  frequencyMHz: number | null;
}

export interface WifiStatus {
  available: boolean;
  connected: boolean;
  ssid: string | null;
  ipAddress: string | null;
  signal: number | null;
  error?: string;
}

export interface WifiActionResult {
  ok: boolean;
  message?: string;
}

export interface BrightnessResult {
  hardware: boolean;
  appliedPercent: number;
}

export interface ServiceLifecycleSettings {
  autoSuspend: boolean;
  idleTimeoutMs: number;
}

export interface SystemAPI {
  getHardwareInfo: () => Promise<HardwareInfo>;
  checkUpdates: () => Promise<GitUpdateStatus>;
  applyUpdate: () => Promise<GitApplyResult>;
  getWifiStatus: () => Promise<WifiStatus>;
  scanWifi: () => Promise<WifiNetwork[]>;
  connectWifi: (ssid: string, password?: string) => Promise<WifiActionResult>;
  disconnectWifi: () => Promise<WifiActionResult>;
  setBrightness: (percent: number) => Promise<BrightnessResult>;
  applyServiceLifecycle: (settings: ServiceLifecycleSettings) => Promise<{ ok: boolean }>;
}
