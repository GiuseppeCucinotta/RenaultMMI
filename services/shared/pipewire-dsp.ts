/**
 * System-wide PipeWire Audio DSP controller.
 *
 * Hosts a standalone `pipewire -c <filter-chain.conf>` child process exposing a
 * virtual `Audio/Sink` (`renault_mmi_dsp`) built purely from PipeWire's
 * built-in `bq_peaking` and `mixer` DSP nodes (zero LADSPA dependencies).
 *
 * While running, it routes the default audio sink through `renault_mmi_dsp` so
 * **every** audio source — Bluetooth A2DP, Jukebox, system chimes — receives
 * live Tone / Loudness / 7-band EQ / Balance updates via `pw-cli set-param`
 * with zero dropouts. On `stop()`, the original default sink is restored and
 * the filter-chain process is terminated cleanly.
 */

import { execFile, spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildPipewireDspConfig,
  DEFAULT_AUDIO_DSP,
  formatPipewirePropsArg,
  PIPEWIRE_DSP_NODE_NAME,
  type AudioDspState,
} from "./audio-dsp.js";
import { errorMessage, type Logger } from "./logger.js";

const CMD_TIMEOUT_MS = 3_000;
const CMD_MAX_BUFFER = 32 * 1024 * 1024;
const NODE_DISCOVERY_POLL_MS = 150;
const NODE_DISCOVERY_TIMEOUT_MS = 5_000;

export type DspCommandRunner = (cmd: string, args: readonly string[]) => Promise<string>;

export interface DspChildProcess {
  readonly killed: boolean;
  kill(signal?: NodeJS.Signals | number): boolean;
  once(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): this;
  once(event: "error", listener: (error: Error) => void): this;
}

export type DspSpawnFn = (command: string, args: readonly string[]) => DspChildProcess;

export interface PipeWireDspOptions {
  logger?: Logger;
  nodeName?: string;
  configPath?: string;
  run?: DspCommandRunner;
  spawn?: DspSpawnFn;
  discoveryPollMs?: number;
  discoveryTimeoutMs?: number;
  /** Disable setting/restoring the system default sink (tests or opt-out). */
  manageDefaultSink?: boolean;
}

interface PwDumpNode {
  id?: unknown;
  type?: unknown;
  info?: { props?: Record<string, unknown> } | null;
}

/** Extracts the numeric PipeWire node id matching `nodeName` from `pw-dump` JSON. */
export function findPipewireNodeId(
  dumpJson: string,
  nodeName: string = PIPEWIRE_DSP_NODE_NAME,
): number | null {
  let objects: unknown;
  try {
    objects = JSON.parse(dumpJson);
  } catch {
    return null;
  }
  if (!Array.isArray(objects)) return null;
  for (const obj of objects as PwDumpNode[]) {
    if (obj?.type !== "PipeWire:Interface:Node" || typeof obj.id !== "number") continue;
    if (obj.info?.props?.["node.name"] === nodeName) return obj.id;
  }
  return null;
}

const defaultRun: DspCommandRunner = (cmd, args) =>
  new Promise((resolve, reject) => {
    execFile(
      cmd,
      [...args],
      { timeout: CMD_TIMEOUT_MS, maxBuffer: CMD_MAX_BUFFER },
      (error, stdout) => {
        if (error) reject(error);
        else resolve(stdout);
      },
    );
  });

const defaultSpawn: DspSpawnFn = (cmd, args) =>
  nodeSpawn(cmd, [...args], { stdio: "ignore" }) as unknown as ChildProcess;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref();
  });
}

export class PipeWireDspController {
  private readonly logger: Logger | undefined;
  private readonly nodeName: string;
  private readonly configPath: string;
  private readonly run: DspCommandRunner;
  private readonly spawnFn: DspSpawnFn;
  private readonly discoveryPollMs: number;
  private readonly discoveryTimeoutMs: number;
  private readonly manageDefaultSink: boolean;

  private child: DspChildProcess | null = null;
  private nodeId: number | null = null;
  private previousDefaultSink: string | null = null;
  private currentDsp: AudioDspState = { ...DEFAULT_AUDIO_DSP, bands: [...DEFAULT_AUDIO_DSP.bands] };
  private lastPropsArg = "";
  private active = false;
  private starting: Promise<boolean> | null = null;

  constructor(options: PipeWireDspOptions = {}) {
    this.logger = options.logger;
    this.nodeName = options.nodeName ?? PIPEWIRE_DSP_NODE_NAME;
    this.configPath =
      options.configPath ?? path.join(os.tmpdir(), `${this.nodeName}-filter-chain.conf`);
    this.run = options.run ?? defaultRun;
    this.spawnFn = options.spawn ?? defaultSpawn;
    this.discoveryPollMs = options.discoveryPollMs ?? NODE_DISCOVERY_POLL_MS;
    this.discoveryTimeoutMs = options.discoveryTimeoutMs ?? NODE_DISCOVERY_TIMEOUT_MS;
    this.manageDefaultSink = options.manageDefaultSink ?? true;
  }

  /** True once the PipeWire DSP sink is running and ready to accept live parameter updates. */
  isActive(): boolean {
    return this.active && this.nodeId !== null;
  }

  getNodeId(): number | null {
    return this.nodeId;
  }

  /**
   * Starts the standalone `pipewire -c <filter-chain.conf>` node, remembers the
   * current default sink, and switches the default sink to `renault_mmi_dsp`.
   * Gracefully returns `false` when PipeWire is unavailable.
   */
  start(initialDsp: AudioDspState = DEFAULT_AUDIO_DSP): Promise<boolean> {
    if (this.active) return Promise.resolve(true);
    if (this.starting) return this.starting;

    this.currentDsp = { ...initialDsp, bands: [...initialDsp.bands] };
    this.starting = this.doStart().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  private async doStart(): Promise<boolean> {
    // Capture the original default sink BEFORE switching so stop() restores it.
    if (this.manageDefaultSink) {
      try {
        const current = (await this.run("pactl", ["get-default-sink"])).trim();
        if (current && current !== this.nodeName) {
          this.previousDefaultSink = current;
        }
      } catch {
        this.previousDefaultSink = null;
      }
    }

    try {
      fs.writeFileSync(
        this.configPath,
        buildPipewireDspConfig(this.currentDsp, { targetSink: this.previousDefaultSink }),
        "utf8",
      );
    } catch (error) {
      this.logger?.warn(`pipewire DSP config write failed: ${errorMessage(error)}`);
      return false;
    }

    let child: DspChildProcess;
    try {
      child = this.spawnFn("pipewire", ["-c", this.configPath]);
    } catch (error) {
      this.logger?.warn(`pipewire DSP unavailable: ${errorMessage(error)}`);
      return false;
    }
    this.child = child;

    let exitedEarly = false;
    child.once("error", (error) => {
      exitedEarly = true;
      if (this.child === child) {
        this.child = null;
        this.nodeId = null;
        this.active = false;
      }
      this.logger?.warn(`pipewire DSP process error: ${error.message}`);
    });
    child.once("exit", () => {
      exitedEarly = true;
      if (this.child === child) {
        this.child = null;
        this.nodeId = null;
        this.active = false;
      }
    });

    const deadline = Date.now() + this.discoveryTimeoutMs;
    while (!exitedEarly && this.child === child && Date.now() < deadline) {
      const id = await this.discoverNodeId();
      if (id !== null) {
        this.nodeId = id;
        this.active = true;
        this.lastPropsArg = formatPipewirePropsArg(this.currentDsp);
        if (this.manageDefaultSink) {
          try {
            await this.run("pactl", ["set-default-sink", this.nodeName]);
          } catch (error) {
            this.logger?.warn(`could not switch default sink to ${this.nodeName}: ${errorMessage(error)}`);
          }
          this.logger?.log(
            `pipewire DSP active (node ${id}, sink ${this.nodeName} -> ${this.previousDefaultSink ?? "auto"})`,
          );
        } else {
          this.logger?.log(`pipewire DSP active (node ${id}, sink ${this.nodeName})`);
        }
        return true;
      }
      await sleep(this.discoveryPollMs);
    }

    this.logger?.warn(`pipewire DSP node ${this.nodeName} did not appear in time — disabling`);
    await this.stop();
    return false;
  }

  /**
   * Applies updated Tone / Loudness / EQ / Balance parameters live via `pw-cli`
   * without restarting the filter-chain or interrupting audio.
   */
  async apply(dsp: AudioDspState): Promise<boolean> {
    this.currentDsp = { ...dsp, bands: [...dsp.bands] };
    if (!this.active) return false;

    const propsArg = formatPipewirePropsArg(this.currentDsp);
    if (propsArg === this.lastPropsArg) return true;

    let id = this.nodeId;
    if (id === null) {
      id = await this.discoverNodeId();
      this.nodeId = id;
    }
    if (id === null) return false;

    try {
      await this.run("pw-cli", ["set-param", String(id), "Props", propsArg]);
      this.lastPropsArg = propsArg;
      return true;
    } catch (error) {
      // PipeWire may have restarted and assigned a new node id; retry once.
      const refreshed = await this.discoverNodeId();
      if (refreshed !== null && refreshed !== id) {
        this.nodeId = refreshed;
        try {
          await this.run("pw-cli", ["set-param", String(refreshed), "Props", propsArg]);
          this.lastPropsArg = propsArg;
          return true;
        } catch {
          // fall through
        }
      }
      this.logger?.warn(`pipewire DSP set-param failed: ${errorMessage(error)}`);
      return false;
    }
  }

  /** Restores the previous default sink and terminates the filter-chain child. */
  async stop(): Promise<void> {
    this.active = false;
    this.nodeId = null;

    if (this.manageDefaultSink && this.previousDefaultSink) {
      const target = this.previousDefaultSink;
      this.previousDefaultSink = null;
      try {
        await this.run("pactl", ["set-default-sink", target]);
      } catch {
        // best effort on shutdown
      }
    }

    const child = this.child;
    this.child = null;
    if (child && !child.killed) {
      try {
        child.kill("SIGTERM");
      } catch {
        // already exited
      }
    }

    try {
      fs.rmSync(this.configPath, { force: true });
    } catch {
      // ignore cleanup failures
    }
  }

  private async discoverNodeId(): Promise<number | null> {
    try {
      const dump = await this.run("pw-dump", []);
      return findPipewireNodeId(dump, this.nodeName);
    } catch {
      return null;
    }
  }
}
