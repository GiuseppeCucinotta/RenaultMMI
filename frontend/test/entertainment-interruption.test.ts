import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createHttpPlaybackPort,
  EntertainmentVolumeController,
  type PlaybackPort,
  type VolumeBackend,
} from "../electron/entertainment-audio.js";

function setup(options: { defaultSourceId?: string; initialVolume?: number } = {}) {
  const defaultSourceId = options.defaultSourceId ?? "jukebox";
  const playing = new Map<string, boolean>();
  const sends: Array<[string, "play" | "pause"]> = [];
  const steps: number[] = [];
  const applied: Array<{ sourceId: string; percent: number }> = [];
  const suspendCalls: Array<{ sourceId: string; suspended: boolean }> = [];
  const events: string[] = [];

  const makeBackend = (sourceId: string): VolumeBackend => ({
    apply: async (percent) => {
      applied.push({ sourceId, percent });
      events.push(`volume:${sourceId}:${percent}`);
    },
  });

  const playback: PlaybackPort = {
    isPlaying: async (id) => playing.get(id) ?? false,
    send: async (id, action) => {
      sends.push([id, action]);
      events.push(`playback:${id}:${action}`);
      if (action === "pause") playing.set(id, false);
      if (action === "play") playing.set(id, true);
    },
  };

  const controller = new EntertainmentVolumeController({
    jukeboxPort: 1,
    bluetoothPort: 1,
    defaultSourceId,
    initialVolume: options.initialVolume,
    setSourceSuspended: async (sourceId, suspended) => {
      suspendCalls.push({ sourceId, suspended });
      events.push(`suspend:${sourceId}:${suspended}`);
    },
    playback,
    stepCallVolume: async (delta) => {
      steps.push(delta);
    },
    sourceBackends: {
      jukebox: makeBackend("jukebox"),
      bluetooth: makeBackend("bluetooth"),
    },
  });

  return { controller, playing, sends, steps, applied, suspendCalls, events };
}

test("pauses a playing jukebox and resumes it after the call", async () => {
  const { controller, playing, sends } = setup();
  playing.set("jukebox", true);
  await controller.setInterrupted(true);
  assert.deepEqual(sends, [["jukebox", "pause"]]);
  assert.equal(controller.isInterrupted(), true);
  await controller.setInterrupted(false);
  assert.deepEqual(sends, [["jukebox", "pause"], ["jukebox", "play"]]);
  assert.equal(controller.isInterrupted(), false);
});

test("does not resume music that was not playing", async () => {
  const { controller, sends } = setup();
  await controller.setInterrupted(true);
  await controller.setInterrupted(false);
  assert.deepEqual(sends, []);
});

test("bluetooth source is never paused or resumed", async () => {
  const { controller, playing, sends } = setup({ defaultSourceId: "bluetooth" });
  playing.set("bluetooth", true);
  await controller.setInterrupted(true);
  await controller.setInterrupted(false);
  assert.deepEqual(sends, []);
});

test("repeated setInterrupted(true) pauses once", async () => {
  const { controller, playing, sends } = setup();
  playing.set("jukebox", true);
  await controller.setInterrupted(true);
  await controller.setInterrupted(true);
  assert.equal(sends.filter(([, a]) => a === "pause").length, 1);
  await controller.setInterrupted(false);
  assert.equal(sends.filter(([, a]) => a === "play").length, 1);
});

test("source switched during the call is not resumed", async () => {
  const { controller, playing, sends } = setup();
  playing.set("jukebox", true);
  await controller.setInterrupted(true);
  await controller.setActiveSource("cd");
  await controller.setInterrupted(false);
  assert.deepEqual(sends, [["jukebox", "pause"]]);
});

test("interruption ends when calls clear", async () => {
  const { controller, playing, sends } = setup();
  playing.set("jukebox", true);
  await controller.setInterrupted(true);
  await controller.setInterrupted(false);
  await controller.setInterrupted(false);
  assert.equal(sends.filter(([, a]) => a === "play").length, 1);
});

test("volume steps go to the call while interrupted, to entertainment otherwise", async () => {
  const { controller, steps } = setup();
  await controller.setInterrupted(true);
  await controller.stepVolume(1);
  assert.deepEqual(steps, [1]);
  assert.equal(controller.getState().volume, 25);
  await controller.setInterrupted(false);
  await controller.stepVolume(1);
  assert.deepEqual(steps, [1]);
  assert.equal(controller.getState().volume, 26);
});

test("without a playback port setInterrupted only tracks the flag", async () => {
  const applied: number[] = [];
  const controller = new EntertainmentVolumeController({
    jukeboxPort: 1,
    bluetoothPort: 1,
    defaultSourceId: "jukebox",
    setSourceSuspended: async () => undefined,
    sourceBackends: {
      jukebox: {
        apply: async (percent) => {
          applied.push(percent);
        },
      },
    },
  });
  await controller.setInterrupted(true);
  assert.equal(controller.isInterrupted(), true);
  await controller.setInterrupted(false);
  assert.equal(controller.isInterrupted(), false);
  assert.deepEqual(applied, [83]);
});

test("setDucking tracks ducked state and attenuation percentage without changing user-facing volume", async () => {
  const { controller, applied } = setup({ initialVolume: 30 });
  const initialVolume = controller.getState().volume;
  assert.equal(controller.isDucked(), false);
  assert.equal(controller.getDuckingAttenuationPct(), 0);

  await controller.setDucking(true, 85);
  assert.equal(controller.isDucked(), true);
  assert.equal(controller.getDuckingAttenuationPct(), 85);
  assert.equal(controller.getState().volume, initialVolume);
  assert.deepEqual(applied, [{ sourceId: "jukebox", percent: 15 }]);

  // Idempotent repeat + clamping
  await controller.setDucking(true, 140);
  assert.equal(controller.getDuckingAttenuationPct(), 100);
  assert.deepEqual(applied[applied.length - 1], { sourceId: "jukebox", percent: 0 });

  await controller.setDucking(false);
  assert.equal(controller.isDucked(), false);
  assert.equal(controller.getDuckingAttenuationPct(), 0);
  assert.equal(controller.getState().volume, initialVolume);
  assert.deepEqual(applied[applied.length - 1], { sourceId: "jukebox", percent: 100 });
});

test("unducking during an active call restores 100% volume BEFORE playback resumes on call end", async () => {
  const { controller, playing, events } = setup({ initialVolume: 30 });
  playing.set("jukebox", true);

  await controller.setDuckingSource("parking", true, 70);
  await controller.setInterrupted(true);
  await controller.setDuckingSource("parking", false);
  assert.equal(controller.isDucked(), false);
  assert.equal(controller.getDuckingAttenuationPct(), 0);

  await controller.setInterrupted(false);

  assert.deepEqual(events, [
    "volume:jukebox:30",
    "playback:jukebox:pause",
    "volume:jukebox:100",
    "playback:jukebox:play",
  ]);
});

test("remaining ducked at call end applies ducked volume BEFORE play", async () => {
  const { controller, playing, events } = setup({ initialVolume: 30 });
  playing.set("jukebox", true);

  await controller.setInterrupted(true);
  await controller.setDuckingSource("parking", true, 70);
  assert.deepEqual(events, ["playback:jukebox:pause"]);

  await controller.setInterrupted(false);

  assert.deepEqual(events, [
    "playback:jukebox:pause",
    "volume:jukebox:30",
    "playback:jukebox:play",
  ]);
});

test("multi-source ducking uses maximum attenuation and unwinds cleanly", async () => {
  const { controller, applied } = setup({ initialVolume: 30 });

  await controller.setDuckingSource("parking", true, 70);
  assert.equal(controller.isDucked(), true);
  assert.equal(controller.getDuckingAttenuationPct(), 70);
  assert.deepEqual(applied.map((item) => item.percent), [30]);

  await controller.setDuckingSource("navigation", true, 85);
  assert.equal(controller.isDucked(), true);
  assert.equal(controller.getDuckingAttenuationPct(), 85);
  assert.deepEqual(applied.map((item) => item.percent), [30, 15]);

  // A weaker requester must not lower effective attenuation or trigger a redundant write.
  await controller.setDuckingSource("chime", true, 40);
  assert.equal(controller.getDuckingAttenuationPct(), 85);
  assert.deepEqual(applied.map((item) => item.percent), [30, 15]);

  await controller.setDuckingSource("navigation", false);
  assert.equal(controller.isDucked(), true);
  assert.equal(controller.getDuckingAttenuationPct(), 70);
  assert.deepEqual(applied.map((item) => item.percent), [30, 15, 30]);

  await controller.setDuckingSource("chime", false);
  assert.equal(controller.isDucked(), true);
  assert.equal(controller.getDuckingAttenuationPct(), 70);
  assert.deepEqual(applied.map((item) => item.percent), [30, 15, 30]);

  await controller.setDuckingSource("parking", false);
  assert.equal(controller.isDucked(), false);
  assert.equal(controller.getDuckingAttenuationPct(), 0);
  assert.deepEqual(applied.map((item) => item.percent), [30, 15, 30, 100]);
});

test("changing volume while ducked applies scaled percentage without changing user-facing volume", async () => {
  const { controller, applied } = setup({ initialVolume: 30 });

  await controller.setDuckingSource("parking", true, 50);
  assert.deepEqual(applied.map((item) => item.percent), [50]);

  await controller.stepVolume(-15);
  assert.equal(controller.getState().volume, 15);
  assert.deepEqual(applied.map((item) => item.percent), [50, 25]);

  // setVolume serializes through the same queue and applies the scaled percentage.
  controller.setVolume(24);
  assert.equal(controller.getState().volume, 24);
  await controller.setDuckingSource("parking", false);
  assert.deepEqual(applied.map((item) => item.percent), [50, 25, 40, 80]);
});

test("setStandby pauses and suspends active playback without disturbing active HFP calls", async () => {
  const { controller, playing, events } = setup({ initialVolume: 30 });
  playing.set("jukebox", true);

  await controller.setStandby(true);
  assert.equal(controller.isStandby(), true);
  assert.deepEqual(events, ["playback:jukebox:pause", "suspend:jukebox:true"]);

  await controller.setStandby(false);
  assert.equal(controller.isStandby(), false);
  assert.deepEqual(events, [
    "playback:jukebox:pause",
    "suspend:jukebox:true",
    "suspend:jukebox:false",
    "volume:jukebox:100",
  ]);

  // Entering standby during an active call skips pausing/suspending until the call ends.
  events.length = 0;
  playing.set("jukebox", true);
  await controller.setInterrupted(true);
  await controller.setStandby(true);
  assert.deepEqual(events, ["playback:jukebox:pause"]);

  await controller.setInterrupted(false);
  assert.deepEqual(events, [
    "playback:jukebox:pause",
    "volume:jukebox:100",
    "suspend:jukebox:true",
  ]);
});

test("the HTTP playback port rejects a non-2xx pause, so the source is not resumed later", async () => {
  const requests: Array<{ sourceId: string; path: string; body: unknown }> = [];
  let status = 503;
  const port = createHttpPlaybackPort(async (sourceId, path, init) => {
    requests.push({ sourceId, path, body: init?.body ? JSON.parse(String(init.body)) : null });
    if (path === "/api/state") return new Response(JSON.stringify({ isPlaying: true }), { status: 200 });
    return new Response(JSON.stringify({ error: "mpv is gone" }), { status });
  });
  await assert.rejects(port.send("jukebox", "pause"), /HTTP 503/);

  const sends: string[] = [];
  const controller = new EntertainmentVolumeController({
    jukeboxPort: 1,
    bluetoothPort: 1,
    defaultSourceId: "jukebox",
    setSourceSuspended: async () => undefined,
    playback: {
      isPlaying: (id) => port.isPlaying(id),
      send: async (id, action) => {
        sends.push(action);
        await port.send(id, action);
      },
    },
    stepCallVolume: async () => undefined,
    sourceBackends: {
      jukebox: { apply: async () => undefined },
      bluetooth: { apply: async () => undefined },
    },
  });
  await controller.setInterrupted(true);
  await controller.setInterrupted(false);
  assert.deepEqual(sends, ["pause"], "a pause that failed is never answered with a play");

  status = 200;
  await port.send("jukebox", "pause");
  assert.deepEqual(requests[requests.length - 1], { sourceId: "jukebox", path: "/api/playback", body: { action: "pause" } });
});

test("the HTTP playback port reads isPlaying and treats errors as not playing", async () => {
  const playing = createHttpPlaybackPort(async () => new Response(JSON.stringify({ isPlaying: true }), { status: 200 }));
  assert.equal(await playing.isPlaying("cd"), true);
  const failing = createHttpPlaybackPort(async () => new Response("", { status: 500 }));
  assert.equal(await failing.isPlaying("cd"), false);
  const throwing = createHttpPlaybackPort(async () => {
    throw new Error("ECONNREFUSED");
  });
  assert.equal(await throwing.isPlaying("cd"), false);
});
