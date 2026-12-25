/**
 * The debug panel's line to the main window, for the vehicle state it simulates.
 *
 * In Electron the two are different windows, so the state goes through the main process (the
 * `debug-vehicle` relay, like the media feed). In a plain browser they are two tabs of one origin
 * and a `BroadcastChannel` does the same job. What arrives is not trusted to be well formed.
 */
import { normalizeVehicle, type VehicleState } from "./vehicle";

const CHANNEL = "debug-vehicle";

/** Send the simulated state to the main window. */
export function sendDebugVehicle(state: VehicleState): void {
  if (window.ipcRenderer) {
    window.ipcRenderer.send(CHANNEL, state);
    return;
  }
  if (typeof BroadcastChannel === "undefined") return;
  const channel = new BroadcastChannel(CHANNEL);
  channel.postMessage(state);
  channel.close();
}

/** Receive the states the debug panel sends. Returns the function that stops listening. */
export function onDebugVehicle(receive: (state: VehicleState) => void): () => void {
  const ipc = window.ipcRenderer;
  if (ipc) {
    const listener = (_event: unknown, state: unknown) => receive(normalizeVehicle(state));
    ipc.on(CHANNEL, listener);
    return () => ipc.off(CHANNEL, listener);
  }
  if (typeof BroadcastChannel === "undefined") return () => {};
  const channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = (event: MessageEvent<unknown>) => receive(normalizeVehicle(event.data));
  return () => channel.close();
}
