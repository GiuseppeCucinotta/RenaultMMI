/**
 * Lightweight HTTP poller that feeds live Audio DSP filter strings (`mpv` `af`)
 * from `settings-service` (`GET /api/values/audio`) to playback services
 * (`jukebox-service`, `cd-service`).
 *
 * Mirrors `trip-service/settings/client.ts` and `bluetooth-service/settings-client.ts`:
 * zero cross-service imports, tolerant of outages, and unref'd timers so it never
 * keeps a process or test runner alive.
 */

import { audioDspFromValues, buildMpvAudioFilter, type AudioDspState } from "./audio-dsp.js";
import type { Logger } from "./logger.js";

const DEFAULT_SETTINGS_PORT = 4400;
const DEFAULT_POLL_MS = 2_000;
const FETCH_TIMEOUT_MS = 1_500;

export function resolveAudioSettingsBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.SETTINGS_BASE_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, "");
  const port = Number(env.SETTINGS_PORT ?? DEFAULT_SETTINGS_PORT);
  const resolved = Number.isFinite(port) && port > 0 ? port : DEFAULT_SETTINGS_PORT;
  return `http://127.0.0.1:${resolved}`;
}

export interface AudioDspClientOptions {
  baseUrl?: string | null;
  pollIntervalMs?: number;
  logger?: Logger;
  onFilterChange: (filter: string, dsp: AudioDspState) => void;
}

export class AudioDspSettingsClient {
  private readonly baseUrl: string | null;
  private readonly pollIntervalMs: number;
  private readonly logger?: Logger;
  private readonly onFilterChange: (filter: string, dsp: AudioDspState) => void;
  private timer: NodeJS.Timeout | null = null;
  private lastFilter = "";
  private inFlight = false;

  constructor(options: AudioDspClientOptions) {
    this.baseUrl =
      options.baseUrl === undefined
        ? resolveAudioSettingsBaseUrl()
        : options.baseUrl?.replace(/\/+$/, "") ?? null;
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_MS;
    this.logger = options.logger;
    this.onFilterChange = options.onFilterChange;
  }

  start(): void {
    if (!this.baseUrl || this.timer) return;
    void this.poll();
    this.timer = setInterval(() => void this.poll(), this.pollIntervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async poll(): Promise<void> {
    if (!this.baseUrl || this.inFlight) return;
    this.inFlight = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    timeout.unref();
    try {
      const response = await fetch(`${this.baseUrl}/api/values/audio`, {
        signal: controller.signal,
      });
      if (!response.ok) return;
      const body = (await response.json()) as { values?: Record<string, unknown> };
      const dsp = audioDspFromValues(body?.values);
      const nextFilter = buildMpvAudioFilter(dsp);
      if (nextFilter !== this.lastFilter) {
        this.lastFilter = nextFilter;
        this.logger?.log(`audio DSP filter updated: ${nextFilter || "(flat)"}`);
        this.onFilterChange(nextFilter, dsp);
      }
    } catch {
      // settings-service offline or booting — keep current filter silently
    } finally {
      clearTimeout(timeout);
      this.inFlight = false;
    }
  }
}
