import { ipcRenderer, contextBridge } from "electron";
import type { SystemInfo } from "@shared/system-info";
import type { PowerEvent, PowerLifecycleState } from "../src/lib/power/lifecycle";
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
} from "../src/types/system-api";

interface IpcRendererLike {
  on(channel: string, listener: (event: Electron.IpcRendererEvent, ...args: unknown[]) => void): void;
  off(channel: string, listener: (...args: unknown[]) => void): void;
  send(channel: string, ...args: unknown[]): void;
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
  node: () => string;
  chrome: () => string;
  electron: () => string;
}

interface AppInfo {
  name: string;
  version: string;
}

interface LogMessage {
  timestamp: string;
  type: string;
  content: string;
}

interface EntertainmentVolumeState {
  volume: number;
  activeSourceId: string;
}

// --------- Expose some API to the Renderer process ---------
type IpcListener = (event: Electron.IpcRendererEvent, ...args: unknown[]) => void;
const ipcWrappedListeners = new Map<IpcListener, IpcListener>();

contextBridge.exposeInMainWorld("ipcRenderer", {
  on(channel: string, listener: IpcListener) {
    const wrapped: IpcListener = (event, ...args) => listener(event, ...args);
    ipcWrappedListeners.set(listener, wrapped);
    return ipcRenderer.on(channel, wrapped);
  },
  off(channel: string, listener: IpcListener) {
    const wrapped = ipcWrappedListeners.get(listener);
    ipcWrappedListeners.delete(listener);
    return ipcRenderer.off(channel, wrapped ?? listener);
  },
  send(channel: string, ...args: unknown[]) {
    return ipcRenderer.send(channel, ...args);
  },
  invoke(channel: string, ...args: unknown[]) {
    return ipcRenderer.invoke(channel, ...args);
  },
  node: () => process.versions.node,
  chrome: () => process.versions.chrome,
  electron: () => process.versions.electron,
} as IpcRendererLike);

contextBridge.exposeInMainWorld("jukebox", {
  getEndpoint: async (): Promise<{ baseUrl: string }> =>
    ipcRenderer.invoke("jukebox:get-endpoint") as Promise<{ baseUrl: string }>,
});

contextBridge.exposeInMainWorld("bluetooth", {
  getEndpoint: async (): Promise<{ baseUrl: string }> =>
    ipcRenderer.invoke("bluetooth:get-endpoint") as Promise<{ baseUrl: string }>,
});

contextBridge.exposeInMainWorld("settings", {
  getEndpoint: async (): Promise<{ baseUrl: string }> =>
    ipcRenderer.invoke("settings:get-endpoint") as Promise<{ baseUrl: string }>,
});

contextBridge.exposeInMainWorld("trip", {
  getEndpoint: async (): Promise<{ baseUrl: string }> =>
    ipcRenderer.invoke("trip:get-endpoint") as Promise<{ baseUrl: string }>,
});

contextBridge.exposeInMainWorld("vehicle", {
  getEndpoint: async (): Promise<{ baseUrl: string }> =>
    ipcRenderer.invoke("vehicle:get-endpoint") as Promise<{ baseUrl: string }>,
});

contextBridge.exposeInMainWorld("entertainmentAudio", {
  getState: (): Promise<EntertainmentVolumeState> =>
    ipcRenderer.invoke("entertainment:get-state") as Promise<EntertainmentVolumeState>,
  setVolume: (volume: number): Promise<EntertainmentVolumeState> =>
    ipcRenderer.invoke("entertainment:set-volume", { volume }) as Promise<EntertainmentVolumeState>,
  setActiveSource: (sourceId: string): Promise<EntertainmentVolumeState> =>
    ipcRenderer.invoke("entertainment:set-source", { sourceId }) as Promise<EntertainmentVolumeState>,
  setInterrupted: (active: boolean): Promise<EntertainmentVolumeState> =>
    ipcRenderer.invoke("entertainment:set-interrupted", { active }) as Promise<EntertainmentVolumeState>,
  setDucking: (active: boolean, attenuationPct?: number): Promise<EntertainmentVolumeState> =>
    ipcRenderer.invoke("entertainment:set-ducking", { active, attenuationPct }) as Promise<EntertainmentVolumeState>,
  setDuckingSource: (
    source: string,
    active: boolean,
    attenuationPct?: number,
  ): Promise<EntertainmentVolumeState> =>
    ipcRenderer.invoke("entertainment:set-ducking-source", {
      source,
      active,
      attenuationPct,
    }) as Promise<EntertainmentVolumeState>,
  stepVolume: (delta: number): Promise<EntertainmentVolumeState> =>
    ipcRenderer.invoke("entertainment:step-volume", { delta }) as Promise<EntertainmentVolumeState>,
  onStateChanged: (callback: (state: EntertainmentVolumeState) => void): (() => void) => {
    const listener = (_: Electron.IpcRendererEvent, state: unknown) => callback(state as EntertainmentVolumeState);
    ipcRenderer.on("entertainment:state-changed", listener);
    return () => ipcRenderer.removeListener("entertainment:state-changed", listener);
  },
});

contextBridge.exposeInMainWorld("power", {
  getState: (): Promise<PowerLifecycleState> =>
    ipcRenderer.invoke("power:get-state") as Promise<PowerLifecycleState>,
  dispatch: (event: PowerEvent): Promise<PowerLifecycleState> =>
    ipcRenderer.invoke("power:dispatch", event) as Promise<PowerLifecycleState>,
  onStateChanged: (callback: (state: PowerLifecycleState) => void): (() => void) => {
    const listener = (_: Electron.IpcRendererEvent, state: unknown) =>
      callback(state as PowerLifecycleState);
    ipcRenderer.on("power:state-changed", listener);
    return () => ipcRenderer.removeListener("power:state-changed", listener);
  },
});

contextBridge.exposeInMainWorld("parking", {
  getCameraUrl: (): Promise<string | null> =>
    ipcRenderer.invoke("parking:get-camera-url") as Promise<string | null>,
});

const systemAPI: SystemAPI = {
  getHardwareInfo: (): Promise<HardwareInfo> =>
    ipcRenderer.invoke("system:get-hardware-info") as Promise<HardwareInfo>,
  checkUpdates: (): Promise<GitUpdateStatus> =>
    ipcRenderer.invoke("system:check-updates") as Promise<GitUpdateStatus>,
  applyUpdate: (): Promise<GitApplyResult> =>
    ipcRenderer.invoke("system:apply-update") as Promise<GitApplyResult>,
  getWifiStatus: (): Promise<WifiStatus> =>
    ipcRenderer.invoke("system:wifi-status") as Promise<WifiStatus>,
  scanWifi: (): Promise<WifiNetwork[]> =>
    ipcRenderer.invoke("system:wifi-scan") as Promise<WifiNetwork[]>,
  connectWifi: (ssid: string, password?: string): Promise<WifiActionResult> =>
    ipcRenderer.invoke("system:wifi-connect", { ssid, password }) as Promise<WifiActionResult>,
  disconnectWifi: (): Promise<WifiActionResult> =>
    ipcRenderer.invoke("system:wifi-disconnect") as Promise<WifiActionResult>,
  setBrightness: (percent: number): Promise<BrightnessResult> =>
    ipcRenderer.invoke("system:set-brightness", { percent }) as Promise<BrightnessResult>,
  applyServiceLifecycle: (settings: ServiceLifecycleSettings): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke("system:apply-service-lifecycle", settings) as Promise<{ ok: boolean }>,
};

contextBridge.exposeInMainWorld("systemAPI", systemAPI);

contextBridge.exposeInMainWorld("debugAPI", {
  getSystemInfo: async (): Promise<SystemInfo> => {
    const cpu = typeof process.getCPUUsage === 'function' ? process.getCPUUsage() : { percentCPUUsage: 0 };
    const sysMem = typeof process.getSystemMemoryInfo === 'function' ? process.getSystemMemoryInfo() : null;
    const systemTotal = sysMem ? sysMem.total * 1024 : 0;

    let rss = 0;
    try {
      const procMem = await process.getProcessMemoryInfo();
      const workingSet = (procMem as { workingSetSize?: number }).workingSetSize ?? 0;
      rss = workingSet * 1024;
    } catch { /* memory info unavailable */ }

    const heap = typeof process.getHeapStatistics === 'function' ? process.getHeapStatistics() : null;

    return {
      node: process.versions.node,
      chrome: process.versions.chrome,
      electron: process.versions.electron,
      platform: process.platform,
      arch: process.arch,
      cpu: { percent: Math.max(0, Math.min(100, Math.round(cpu.percentCPUUsage))) },
      memory: {
        rss,
        heapUsed: heap?.usedHeapSize ?? 0,
        systemTotal,
        percent: systemTotal > 0 ? Math.round((rss / systemTotal) * 100) : 0,
      },
      uptime: Math.floor(process.uptime()),
    };
  },
  getAppInfo: (): Promise<AppInfo> => ipcRenderer.invoke('get-app-info'),
  getEnvVars: (): Record<string, string> => {
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env || {})) {
      if (key && value && !key.toLowerCase().includes('password') && !key.toLowerCase().includes('secret') && !key.toLowerCase().includes('token')) {
        result[key] = String(value);
      }
    }
    return result;
  },
  onLogMessage: (callback: (message: LogMessage) => void) => {
    const listener = (_: Electron.IpcRendererEvent, msg: unknown) => callback(msg as LogMessage);
    ipcRenderer.on('debug-log', listener);
  },
  sendTestMessage: (channel: string, data: Record<string, unknown>) => {
    ipcRenderer.send('test-message', { channel, data });
  },
  ipcChannels: {
    on: (callback: (channels: string[]) => void) => {
      ipcRenderer.on('debug-channels', (_, channels: string[]) => callback(channels));
    },
  },
});
