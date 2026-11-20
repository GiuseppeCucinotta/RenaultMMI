import os from "node:os";
import path from "node:path";

export interface BluetoothConfig {
  port: number;
  artworkDir: string;
  /** List computers/headsets too, for debugging a phone that hides its class. */
  showAllDevices: boolean;
  /** Where call settings (and later the phonebook cache) live. */
  phonebookDir: string;
  /** `1` = fake telephony + `POST /api/dev/telephony`. */
  devTelephony: boolean;
}

export function resolveConfig(env: NodeJS.ProcessEnv = process.env): BluetoothConfig {
  return {
    port: Number(env.BLUETOOTH_PORT ?? 4200),
    artworkDir: env.BLUETOOTH_ARTWORK_DIR ?? path.join(os.tmpdir(), "renault-mmi-artwork"),
    showAllDevices: env.BLUETOOTH_SHOW_ALL_DEVICES === "1",
    phonebookDir: env.BLUETOOTH_PHONEBOOK_DIR ?? path.join(os.homedir(), ".config/renault-mmi/phonebook"),
    devTelephony: env.BLUETOOTH_DEV_TELEPHONY === "1",
  };
}
