import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import {
  buildPipewireDspConfig,
  buildPipewireDspParams,
  computeBalanceGains,
  DEFAULT_AUDIO_DSP,
  formatPipewirePropsArg,
  PIPEWIRE_DSP_NODE_NAME,
} from "../shared/audio-dsp.js";
import { findPipewireNodeId, PipeWireDspController, type DspChildProcess } from "../shared/pipewire-dsp.js";

class FakeDspChild extends EventEmitter implements DspChildProcess {
  killed = false;
  signals: Array<NodeJS.Signals | number | undefined> = [];
  kill(signal?: NodeJS.Signals | number): boolean {
    this.killed = true;
    this.signals.push(signal);
    queueMicrotask(() => this.emit("exit", null, typeof signal === "string" ? signal : "SIGTERM"));
    return true;
  }
}

describe("PipeWire Audio DSP config and params", () => {
  test("computeBalanceGains maps -10..+10 cleanly to stereo linear gains", () => {
    assert.deepEqual(computeBalanceGains(0), { left: 1, right: 1 });
    assert.deepEqual(computeBalanceGains(-10), { left: 1, right: 0.05 });
    assert.deepEqual(computeBalanceGains(10), { left: 0.05, right: 1 });
    assert.deepEqual(computeBalanceGains(5), { left: 0.5, right: 1 });
  });

  test("buildPipewireDspConfig emits 7 stereo bq_peaking bands and 2 mixer balance nodes", () => {
    const conf = buildPipewireDspConfig({
      ...DEFAULT_AUDIO_DSP,
      toneBass: 3,
      balance: -4,
    });
    assert.ok(conf.includes("libpipewire-module-filter-chain"));
    assert.ok(conf.includes(`node.name   = "${PIPEWIRE_DSP_NODE_NAME}"`));
    assert.ok(conf.includes("label = bq_peaking"));
    assert.ok(conf.includes("label = mixer"));
    assert.ok(conf.includes('"Gain 1" = 1.00'));
    assert.ok(conf.includes('"Gain 1" = 0.60'));
    for (let i = 0; i < 7; i += 1) {
      assert.ok(conf.includes(`name  = eq_l_${i}`));
      assert.ok(conf.includes(`name  = eq_r_${i}`));
    }
  });

  test("buildPipewireDspParams and formatPipewirePropsArg emit all 16 live controls", () => {
    const params = buildPipewireDspParams({
      ...DEFAULT_AUDIO_DSP,
      bands: [4, 2, 0, -1, 1, 3, 5],
      balance: 5,
    });
    // 7 bands * 2 channels * 2 + 2 balance * 2 = 32 entries
    assert.equal(params.length, 32);
    const arg = formatPipewirePropsArg({
      ...DEFAULT_AUDIO_DSP,
      bands: [4, 2, 0, -1, 1, 3, 5],
      balance: 5,
    });
    assert.ok(arg.includes('"eq_l_0:Gain" 4.00'));
    assert.ok(arg.includes('"eq_r_6:Gain" 5.00'));
    assert.ok(arg.includes('"bal_l:Gain 1" 0.50'));
    assert.ok(arg.includes('"bal_r:Gain 1" 1.00'));
  });

  test("findPipewireNodeId finds the matching Audio/Sink node id", () => {
    const dump = JSON.stringify([
      { id: 12, type: "PipeWire:Interface:Client", info: { props: { "node.name": PIPEWIRE_DSP_NODE_NAME } } },
      { id: 45, type: "PipeWire:Interface:Node", info: { props: { "node.name": "other" } } },
      { id: 77, type: "PipeWire:Interface:Node", info: { props: { "node.name": PIPEWIRE_DSP_NODE_NAME } } },
    ]);
    assert.equal(findPipewireNodeId(dump), 77);
    assert.equal(findPipewireNodeId("not json"), null);
    assert.equal(findPipewireNodeId("[]"), null);
  });
});

describe("PipeWireDspController", () => {
  test("starts filter-chain, switches default sink, updates params live, and restores default sink on stop", async () => {
    const calls: Array<{ cmd: string; args: readonly string[] }> = [];
    const child = new FakeDspChild();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-dsp-test-"));
    const configPath = path.join(tmpDir, "dsp.conf");

    const controller = new PipeWireDspController({
      configPath,
      discoveryPollMs: 5,
      discoveryTimeoutMs: 200,
      spawn: () => child,
      run: async (cmd, args) => {
        calls.push({ cmd, args });
        if (cmd === "pactl" && args[0] === "get-default-sink") {
          return "alsa_output.usb-DAC\n";
        }
        if (cmd === "pw-dump") {
          return JSON.stringify([
            { id: 91, type: "PipeWire:Interface:Node", info: { props: { "node.name": PIPEWIRE_DSP_NODE_NAME } } },
          ]);
        }
        return "";
      },
    });

    const started = await controller.start(DEFAULT_AUDIO_DSP);
    assert.equal(started, true);
    assert.equal(controller.isActive(), true);
    assert.equal(controller.getNodeId(), 91);
    assert.ok(fs.existsSync(configPath));
    const writtenConfig = fs.readFileSync(configPath, "utf8");
    assert.ok(
      writtenConfig.includes('target.object = "alsa_output.usb-DAC"'),
      "DSP output pins target.object to the real hardware sink",
    );
    assert.ok(writtenConfig.includes("node.dont-reconnect = true"));
    assert.ok(
      calls.some((c) => c.cmd === "pactl" && c.args[0] === "set-default-sink" && c.args[1] === PIPEWIRE_DSP_NODE_NAME),
      "switches default sink to renault_mmi_dsp",
    );

    const updated = await controller.apply({
      ...DEFAULT_AUDIO_DSP,
      toneBass: 4,
      balance: -5,
    });
    assert.equal(updated, true);
    const setParamCall = calls.find((c) => c.cmd === "pw-cli" && c.args[0] === "set-param");
    assert.ok(setParamCall, "invoked pw-cli set-param");
    assert.equal(setParamCall.args[1], "91");
    assert.equal(setParamCall.args[2], "Props");
    assert.ok(setParamCall.args[3].includes('"bal_r:Gain 1" 0.50'));

    await controller.stop();
    assert.equal(controller.isActive(), false);
    assert.equal(child.killed, true);
    assert.ok(
      calls.some((c) => c.cmd === "pactl" && c.args[0] === "set-default-sink" && c.args[1] === "alsa_output.usb-DAC"),
      "restores the previous default sink on stop",
    );
    assert.equal(fs.existsSync(configPath), false);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
