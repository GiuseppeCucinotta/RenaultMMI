import { execFile } from "node:child_process";
import type { Logger } from "../../shared/logger.js";
import { logger as defaultLogger } from "../logger.js";
import type { CallAudioPort } from "./port.js";

const RUN_TIMEOUT_MS = 5000;
/** `pw-dump` prints the whole graph; a busy one is a few MB of JSON. */
const RUN_MAX_BUFFER = 32 * 1024 * 1024;

export type CommandRunner = (cmd: string, args: string[]) => Promise<string>;

export interface PipewireCallAudioOptions {
  /** Bluetooth address of the phone in the call. */
  address: () => string | null;
  /** Runs `pw-dump` / `wpctl`; tests inject a stub so nothing is spawned. */
  run?: CommandRunner;
  logger?: Logger;
}

interface PwObject {
  id?: unknown;
  type?: unknown;
  info?: { props?: Record<string, unknown> } | null;
}

const defaultRun: CommandRunner = (cmd, args) =>
  new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: RUN_TIMEOUT_MS, maxBuffer: RUN_MAX_BUFFER }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
  });

/**
 * Local microphone mute. HFP has no mute the PipeWire plugin exposes, so the
 * car mutes its own uplink instead: the bluez5 HFP `Audio/Sink` node of the
 * phone (the car → phone direction), toggled with `wpctl set-mute`. The mute
 * therefore never depends on the phone honouring anything.
 */
export class PipewireCallAudio implements CallAudioPort {
  private readonly address: () => string | null;
  private readonly run: CommandRunner;
  private readonly log: Logger;

  constructor(options: PipewireCallAudioOptions) {
    this.address = options.address;
    this.run = options.run ?? defaultRun;
    this.log = options.logger ?? defaultLogger;
  }

  async setMicrophoneMuted(muted: boolean): Promise<void> {
    const address = this.address()?.toUpperCase();
    if (!address) {
      this.log.warn(`microphone ${muted ? "mute" : "unmute"} skipped: no phone connected`);
      return;
    }
    const node = findUplinkNode(await this.run("pw-dump", []), address);
    if (node == null) {
      // The state still records the mute so the UI stays consistent; there is
      // simply no uplink node to act on (no SCO link yet, or it just closed).
      this.log.warn(`microphone ${muted ? "mute" : "unmute"}: no HFP sink node for ${address}`);
      return;
    }
    await this.run("wpctl", ["set-mute", String(node), muted ? "1" : "0"]);
    this.log.log(`microphone ${muted ? "muted" : "unmuted"} (node ${node})`);
  }
}

/** The bluez5 HFP/HSP `Audio/Sink` node of the phone, or `null`. */
function findUplinkNode(dump: string, address: string): number | null {
  const objects = JSON.parse(dump) as unknown;
  if (!Array.isArray(objects)) throw new Error("pw-dump did not return an array");
  for (const object of objects as PwObject[]) {
    if (object?.type !== "PipeWire:Interface:Node" || typeof object.id !== "number") continue;
    const props = object.info?.props ?? {};
    const nodeAddress = props["api.bluez5.address"];
    const profile = props["api.bluez5.profile"];
    if (props["media.class"] !== "Audio/Sink") continue;
    if (typeof nodeAddress !== "string" || nodeAddress.toUpperCase() !== address) continue;
    if (typeof profile !== "string" || !(profile.startsWith("headset") || profile.startsWith("hfp"))) continue;
    return object.id;
  }
  return null;
}
