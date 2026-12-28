/// <reference types="vite/client" />

import type { SystemInfo } from "@shared/system-info";
import type { PowerAPI } from "@/lib/power/lifecycle";
import type { SystemAPI } from "@/types/system-api";

declare global {
  interface ImportMetaEnv {
    readonly VITE_CAR_QUALITY?: string;
    readonly VITE_REAR_CAMERA_URL?: string;
  }

  interface DebugAPI {
    getSystemInfo: () => Promise<SystemInfo>;
    getAppInfo: () => Promise<{ name: string; version: string }>;
    getEnvVars: () => Record<string, string>;
    onLogMessage: (callback: (message: { timestamp: string; type: string; content: string }) => void) => void;
    sendTestMessage: (channel: string, data: Record<string, unknown>) => void;
    ipcChannels: {
      on: (callback: (channels: string[]) => void) => void;
    };
  }

  interface IpcRenderer {
    on<T>(channel: string, listener: (event: Electron.IpcRendererEvent, payload: T) => void): void;
    off<T>(channel: string, listener: (event: Electron.IpcRendererEvent, payload: T) => void): void;
    send(channel: string, ...args: unknown[]): void;
    invoke(channel: string, ...args: unknown[]): Promise<unknown>;
    node: () => string;
    chrome: () => string;
    electron: () => string;
  }

  interface JukeboxApi {
    getEndpoint: () => Promise<{ baseUrl: string }>;
  }

  interface BluetoothApi {
    getEndpoint: () => Promise<{ baseUrl: string }>;
  }

  interface SettingsApi {
    getEndpoint: () => Promise<{ baseUrl: string }>;
  }

  interface TripApi {
    getEndpoint: () => Promise<{ baseUrl: string }>;
  }

  interface VehicleApi {
    getEndpoint: () => Promise<{ baseUrl: string }>;
  }

  interface EntertainmentVolumeState {
    volume: number;
    activeSourceId: string;
  }

  interface EntertainmentAudioApi {
    getState: () => Promise<EntertainmentVolumeState>;
    setVolume: (volume: number) => Promise<EntertainmentVolumeState>;
    setActiveSource: (sourceId: string) => Promise<EntertainmentVolumeState>;
    setInterrupted: (active: boolean) => Promise<EntertainmentVolumeState>;
    setDucking: (active: boolean, attenuationPct?: number) => Promise<EntertainmentVolumeState>;
    setDuckingSource?: (
      source: string,
      active: boolean,
      attenuationPct?: number,
    ) => Promise<EntertainmentVolumeState>;
    stepVolume: (delta: number) => Promise<EntertainmentVolumeState>;
    onStateChanged: (callback: (state: EntertainmentVolumeState) => void) => () => void;
  }

  interface ParkingApi {
    getCameraUrl: () => Promise<string | null>;
  }

  interface Window {
    ipcRenderer: IpcRenderer;
    debugAPI: DebugAPI;
    jukebox?: JukeboxApi;
    bluetooth?: BluetoothApi;
    settings?: SettingsApi;
    trip?: TripApi;
    vehicle?: VehicleApi;
    entertainmentAudio?: EntertainmentAudioApi;
    power?: PowerAPI;
    parking?: ParkingApi;
    systemAPI?: SystemAPI;
  }
}

export {};
