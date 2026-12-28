/**
 * The debug panel's line to the main window for simulated power / ignition lifecycle events,
 * plus cross-window state sync in plain browser dev when Electron's `window.power` IPC bridge
 * is unavailable.
 */

import {
  parsePowerEvent,
  parsePowerLifecycleState,
  type PowerAPI,
  type PowerEvent,
  type PowerLifecycleState,
} from "./lifecycle";

const EVENT_CHANNEL = "debug-power";
const STATE_CHANNEL = "power-lifecycle-state";

type StateSyncMessage =
  | { kind: "state"; state: PowerLifecycleState }
  | { kind: "request" };

/** Returns Electron's authoritative `window.power` bridge when running inside the app. */
export function getWindowPowerApi(): PowerAPI | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as unknown as { power?: PowerAPI }).power;
}

/** Send a power lifecycle event from the Debug Panel to the authoritative power owner. */
export function sendDebugPower(event: PowerEvent): void {
  const powerApi = getWindowPowerApi();
  if (powerApi) {
    void powerApi.dispatch(event).catch(() => {});
    return;
  }
  if (typeof window !== "undefined" && window.ipcRenderer) {
    window.ipcRenderer.send(EVENT_CHANNEL, event);
    return;
  }
  if (typeof BroadcastChannel === "undefined") return;
  const channel = new BroadcastChannel(EVENT_CHANNEL);
  channel.postMessage(event);
  channel.close();
}

/**
 * Receive simulated power lifecycle events from the Debug Panel.
 * No-op when `window.power` is present, since the main-process PowerManager already
 * receives `dispatch()` directly and broadcasts state to all windows.
 */
export function onDebugPower(receive: (event: PowerEvent) => void): () => void {
  if (getWindowPowerApi()) return () => {};
  const ipc = typeof window !== "undefined" ? window.ipcRenderer : undefined;
  if (ipc) {
    const listener = (_event: unknown, payload: unknown) => {
      const parsed = parsePowerEvent(payload);
      if (parsed) receive(parsed);
    };
    ipc.on(EVENT_CHANNEL, listener);
    return () => ipc.off(EVENT_CHANNEL, listener);
  }
  if (typeof BroadcastChannel === "undefined") return () => {};
  const channel = new BroadcastChannel(EVENT_CHANNEL);
  channel.onmessage = (event: MessageEvent<unknown>) => {
    const parsed = parsePowerEvent(event.data);
    if (parsed) receive(parsed);
  };
  return () => channel.close();
}

/** Broadcasts the latest local power state to peer tabs (e.g. `#/debug`) in browser mode. */
export function broadcastPowerState(state: PowerLifecycleState): void {
  if (typeof window === "undefined" || typeof BroadcastChannel === "undefined") return;
  const channel = new BroadcastChannel(STATE_CHANNEL);
  const message: StateSyncMessage = { kind: "state", state };
  channel.postMessage(message);
  channel.close();
}

/** Requests the current power state from the main window tab in browser mode. */
export function requestPowerStateSync(): void {
  if (typeof window === "undefined" || typeof BroadcastChannel === "undefined") return;
  const channel = new BroadcastChannel(STATE_CHANNEL);
  const message: StateSyncMessage = { kind: "request" };
  channel.postMessage(message);
  channel.close();
}

/** Subscribes to cross-tab power state sync broadcasts when `window.power` is absent. */
export function onPowerStateSync(handlers: {
  onState: (state: PowerLifecycleState) => void;
  onRequest?: () => PowerLifecycleState | null;
}): () => void {
  if (typeof window === "undefined" || typeof BroadcastChannel === "undefined") {
    return () => {};
  }
  const channel = new BroadcastChannel(STATE_CHANNEL);
  channel.onmessage = (event: MessageEvent<unknown>) => {
    if (!event.data || typeof event.data !== "object") return;
    const raw = event.data as Record<string, unknown>;
    if (raw.kind === "state") {
      const parsed = parsePowerLifecycleState(raw.state);
      if (parsed) handlers.onState(parsed);
      return;
    }
    if (raw.kind === "request" && handlers.onRequest) {
      const current = handlers.onRequest();
      if (current) {
        const reply: StateSyncMessage = { kind: "state", state: current };
        channel.postMessage(reply);
      }
    }
  };
  return () => channel.close();
}
