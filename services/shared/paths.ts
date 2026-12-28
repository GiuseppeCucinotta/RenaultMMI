import os from "node:os";
import path from "node:path";

/**
 * Shared persistent storage directory for all RenaultMMI backends, Electron
 * main, and CLI utilities (`map:prefetch`, etc.).
 *
 * Using one canonical directory avoids mismatches between Electron's
 * `app.getPath("userData")` and standalone Node services / CLI tools.
 */
export function resolveDataDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.RENAULT_MMI_DATA_DIR?.trim();
  if (override) return override;
  const xdg = env.XDG_CONFIG_HOME?.trim();
  if (xdg) return path.join(xdg, "renault-mmi");
  return path.join(os.homedir(), ".config", "renault-mmi");
}

export function defaultTripDbPath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(resolveDataDir(env), "trips.db");
}

export function defaultTileCacheDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(resolveDataDir(env), "tile-cache");
}

export function defaultEntertainmentStorePath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(resolveDataDir(env), "entertainment.json");
}
