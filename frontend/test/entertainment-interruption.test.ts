import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createHttpPlaybackPort,
  EntertainmentVolumeController,
  type PlaybackPort,
} from "../electron/entertainment-audio.js";

function setup(defaultSourceId = "jukebox") {
  const playing = new Map<string, boolean>();
  const sends: Array<[string, "play" | "pause"]> = [];
  const steps: number[] = [];
  const playback: PlaybackPort = {
    isPlaying: async (id) => playing.get(id) ?? false,
    send: async (id, action) => {
      sends.push([id, action]);
    },
  };
  const controller = new EntertainmentVolumeController({
    jukeboxPort: 1,
    bluetoothPort: 1,
    defaultSourceId,
    setSourceSuspended: async () => undefined,
    playback,
    stepCallVolume: async (delta) => {
      steps.push(delta);
    },
  });
  return { controller, playing, sends, steps };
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
  const { controller, playing, sends } = setup("bluetooth");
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
  const controller = new EntertainmentVolumeController({
    jukeboxPort: 1,
    bluetoothPort: 1,
    defaultSourceId: "jukebox",
    setSourceSuspended: async () => undefined,
  });
  await controller.setInterrupted(true);
  assert.equal(controller.isInterrupted(), true);
  await controller.setInterrupted(false);
  assert.equal(controller.isInterrupted(), false);
});

test("setDucking tracks ducked state and attenuation percentage without changing user-facing volume", async () => {
  const { controller } = setup();
  const initialVolume = controller.getState().volume;
  assert.equal(controller.isDucked(), false);
  assert.equal(controller.getDuckingAttenuationPct(), 70);

  await controller.setDucking(true, 85);
  assert.equal(controller.isDucked(), true);
  assert.equal(controller.getDuckingAttenuationPct(), 85);
  assert.equal(controller.getState().volume, initialVolume);

  // Idempotent repeat + clamping
  await controller.setDucking(true, 140);
  assert.equal(controller.getDuckingAttenuationPct(), 100);

  await controller.setDucking(false);
  assert.equal(controller.isDucked(), false);
  assert.equal(controller.getState().volume, initialVolume);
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
