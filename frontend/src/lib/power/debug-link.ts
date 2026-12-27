/**
 * The debug panel's line to the main window for simulated power / ignition lifecycle events.
 *
 * Mirrors `lib/car/debug-link.ts`: Electron IPC relay across windows in the desktop app,
 * `BroadcastChannel` between tabs in plain browser dev.
 */

import { parsePowerEvent, type PowerEvent } from "./lifecycle";

const CHANNEL = "debug-power";

/** Send a power lifecycle event from the Debug Panel to the main window. */
export function sendDebugPower(event: PowerEvent): void {
  if (window.ipcRenderer) {
    window.ipcRenderer.send(CHANNEL, event);
    return;
  }
  if (typeof BroadcastChannel === "undefined") return;
  const channel = new BroadcastChannel(CHANNEL);
  channel.postMessage(event);
  channel.close();
}

/** Receive simulated power lifecycle events from the Debug Panel. */
export function onDebugPower(receive: (event: PowerEvent) => void): () => void {
  const ipc = window.ipcRenderer;
  if (ipc) {
    const listener = (_event: unknown, payload: unknown) => {
      const parsed = parsePowerEvent(payload);
      if (parsed) receive(parsed);
    };
    ipc.on(CHANNEL, listener);
    return () => ipc.off(CHANNEL, listener);
  }
  if (typeof BroadcastChannel === "undefined") return () => {};
  const channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = (event: MessageEvent<unknown>) => {
    const parsed = parsePowerEvent(event.data);
    if (parsed) receive(parsed);
  };
  return () => channel.close();
}
