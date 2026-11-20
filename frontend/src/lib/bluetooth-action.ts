/** Where a failed Bluetooth action came from: a device row, or call control. */
export type BluetoothActionOrigin = "device" | "call";

export interface BluetoothActionError {
  /** The device row the error belongs to; `null` for actions without one. */
  deviceId: string | null;
  message: string;
  origin: BluetoothActionOrigin;
}

export interface RunBluetoothActionOptions {
  /** The resolved service endpoint; `null` while it is not known. */
  baseUrl: string | null;
  deviceId: string | null;
  origin: BluetoothActionOrigin;
  messages: { unreachable: string; fallback: string };
  call: (baseUrl: string) => Promise<void>;
}

/**
 * Runs one service request and returns the error the UI must show, or `null`.
 * Every action either takes effect or yields an error (design §4): an endpoint
 * that is not resolved yet is an error too, never a silent no-op.
 */
export async function runBluetoothAction(options: RunBluetoothActionOptions): Promise<BluetoothActionError | null> {
  const { baseUrl, deviceId, origin, messages } = options;
  if (!baseUrl) return { deviceId, message: messages.unreachable, origin };
  try {
    await options.call(baseUrl);
    return null;
  } catch (error) {
    return { deviceId, message: error instanceof Error ? error.message : messages.fallback, origin };
  }
}
