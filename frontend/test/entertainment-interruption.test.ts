import assert from "node:assert/strict";
import { test } from "node:test";
import {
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
    cdPort: 1,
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
    cdPort: 1,
    defaultSourceId: "jukebox",
    setSourceSuspended: async () => undefined,
  });
  await controller.setInterrupted(true);
  assert.equal(controller.isInterrupted(), true);
  await controller.setInterrupted(false);
  assert.equal(controller.isInterrupted(), false);
});
