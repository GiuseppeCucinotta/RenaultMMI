import assert from "node:assert/strict";
import { describe, test } from "node:test";

import * as THREE from "three";

import { MOCK_SETTINGS_STATE } from "@/data/settings.mock";
import { lettering, LETTERS, textWidth } from "@/lib/wireframe/lettering";
import {
  frameDue, framingDistance, idleSway, isModelId, loop, MODEL_IDS, pointAlong, PROP_FRAME_MS, PROP_IDS, pulse, stageBloomRes, stagePixelRatio,
} from "@/lib/wireframe/props";
import { PROPS } from "@/wireframe/props/models";

import { audioCategory } from "@services/settings-service/categories/audio";
import { connectivityCategory } from "@services/settings-service/categories/connectivity";
import { displayCategory } from "@services/settings-service/categories/display";
import { systemCategory } from "@services/settings-service/categories/system";
import { tripCategory } from "@services/settings-service/categories/trip";
import { vehicleCategory } from "@services/settings-service/categories/vehicle";

describe("the small models: pure logic", () => {
  test("a model id is a prop or the car, nothing else", () => {
    assert.deepEqual([...MODEL_IDS].sort(), [...PROP_IDS, "car"].sort());
    for (const id of MODEL_IDS) assert.ok(isModelId(id));
    for (const no of ["", "Phone", "tape", undefined, null, 3]) assert.equal(isModelId(no), false);
  });

  test("a stage draws once when stopped, and 30 times a second while it runs", () => {
    assert.equal(frameDue(0, false, false), true, "the first picture is always drawn");
    assert.equal(frameDue(10_000, false, true), false, "stopped: nothing more");
    assert.equal(frameDue(PROP_FRAME_MS, true, true), true);
    assert.equal(frameDue(PROP_FRAME_MS / 2, true, true), false, "a 60 Hz screen draws every other frame");
  });

  test("a small stage is drawn larger than it is shown, more so the higher the quality", () => {
    assert.equal(stagePixelRatio(1, "high"), 2, "twice over on an ordinary screen");
    assert.equal(stagePixelRatio(2, "high"), 3, "never more than three canvas pixels a point");
    assert.equal(stagePixelRatio(1, "medium"), 1.5);
    assert.equal(stagePixelRatio(2, "medium"), 2);
    assert.equal(stagePixelRatio(2, "low"), 1);
    assert.equal(stagePixelRatio(0.5, "high"), 2, "a zoomed-out page does not drop below the screen");
    assert.equal(stageBloomRes("high"), "half");
    assert.equal(stageBloomRes("low"), "quarter");
  });

  test("loop and pulse repeat, and stay between 0 and 1", () => {
    assert.equal(loop(0, 4), 0);
    assert.equal(loop(5, 4), 0.25);
    assert.equal(loop(-1, 4), 0.75);
    assert.ok(Math.abs(pulse(0, 2)) < 1e-12 && Math.abs(pulse(1, 2) - 1) < 1e-12 && Math.abs(pulse(2, 2)) < 1e-12);
    for (let t = 0; t < 30; t += 0.37) assert.ok(pulse(t, 2.6) >= 0 && pulse(t, 2.6) <= 1);
  });

  test("the idle sway is slight and never jumps", () => {
    let before = idleSway(0);
    for (let t = 1 / 30; t < 120; t += 1 / 30) {
      const now = idleSway(t);
      assert.ok(Math.abs(now.yaw) <= 0.31 && Math.abs(now.pitch) <= 0.06 && Math.abs(now.lift) <= 0.04);
      assert.ok(Math.abs(now.yaw - before.yaw) < 0.01, "no more than half a degree a frame");
      before = now;
    }
  });

  test("the camera stands back far enough for the narrower side of the picture", () => {
    const square = framingDistance(1, 30, 1, 1);
    assert.ok(Math.abs(square - 1 / Math.sin(Math.PI / 12)) < 1e-9);
    assert.equal(framingDistance(1, 30, 2, 1), square, "a wide picture is limited by its height");
    assert.ok(framingDistance(1, 30, 0.5, 1) > square, "a tall one by its width");
    assert.ok(framingDistance(2, 30, 1) > 2 * square, "and the margin keeps the model off the edge");
  });

  test("a point runs along a path by distance, and stops at its ends", () => {
    const path = [[0, 0, 0], [2, 0, 0], [2, 2, 0]] as const;
    assert.deepEqual(pointAlong(path, 0), [0, 0, 0]);
    assert.deepEqual(pointAlong(path, 0.25), [1, 0, 0]);
    assert.deepEqual(pointAlong(path, 0.75), [2, 1, 0]);
    assert.deepEqual(pointAlong(path, 1), [2, 2, 0]);
    assert.deepEqual(pointAlong(path, 7), [2, 2, 0]);
    assert.deepEqual(pointAlong(path, -1), [0, 0, 0]);
  });
});

describe("what is printed on a model", () => {
  test("every character is drawn inside its own box, and the radio's are all there", () => {
    for (const ch of "123456SRCMODE") assert.ok(LETTERS.includes(ch), `no drawing for ${ch}`);
    for (const ch of LETTERS) {
      const pairs = lettering(ch, 1, [0, 0, 0]);
      const half = textWidth(ch, 1) / 2;
      assert.ok(pairs.length >= 6 && pairs.length % 6 === 0, `${ch}: whole strokes`);
      for (let i = 0; i < pairs.length; i += 3) {
        assert.ok(Math.abs(pairs[i]) <= half + 1e-9 && Math.abs(pairs[i + 1]) <= 0.5 + 1e-9, `${ch} leaves its box`);
      }
    }
  });

  test("a line of text is centred where it is put, at the size asked for", () => {
    const pairs = lettering("MODE", 0.5, [2, -1, 0.3]);
    const xs = pairs.filter((_, i) => i % 3 === 0);
    const ys = pairs.filter((_, i) => i % 3 === 1);
    assert.ok(Math.abs((Math.min(...xs) + Math.max(...xs)) / 2 - 2) < 0.02);
    assert.ok(Math.abs(Math.min(...ys) + 1.25) < 1e-9 && Math.abs(Math.max(...ys) + 0.75) < 1e-9);
    assert.ok(pairs.every((v, i) => i % 3 !== 2 || v === 0.3), "all of it in the plane it was given");
    assert.equal(textWidth("MODE", 1), 2 * textWidth("MODE", 0.5));
    assert.throws(() => lettering("é", 1, [0, 0, 0]), /no drawing/);
  });
});

describe("the small models: every one builds, moves and stays in its frame", () => {
  for (const id of PROP_IDS) {
    test(id, () => {
      const prop = PROPS[id]();
      assert.ok(prop.lines.length > 0, "it is drawn with lines");
      let bodies = 0;
      prop.root.traverse((o) => {
        if ((o as THREE.Mesh).isMesh && ((o as THREE.Mesh).material as THREE.Material).colorWrite === false) bodies++;
      });
      assert.ok(bodies > 0, "it has a body that hides what is behind it");
      const box = new THREE.Box3();
      for (let t = 0; t < 12; t += 0.21) {
        prop.animate(t);
        prop.root.updateMatrixWorld(true);
        box.setFromObject(prop.root);
        const reach = Math.max(...box.min.toArray().map(Math.abs), ...box.max.toArray().map(Math.abs));
        assert.ok(Number.isFinite(reach) && reach <= prop.radius, `at ${t.toFixed(2)} s it reaches ${reach.toFixed(3)}, past its frame of ${prop.radius}`);
      }
      prop.dispose();
    });
  }
});

describe("the models the settings ask for", () => {
  test("every category and group of the service names a model the renderer has", () => {
    for (const category of [audioCategory, connectivityCategory, displayCategory, systemCategory, tripCategory, vehicleCategory]) {
      assert.ok(isModelId(category.artwork), `${category.id}: artwork "${String(category.artwork)}" is not a model`);
      for (const group of category.groups ?? []) {
        if (group.artwork !== undefined) {
          assert.ok(isModelId(group.artwork), `${category.id}.${group.id}: artwork "${String(group.artwork)}" is not a model`);
        }
      }
    }
  });

  test("so does every category and group of the browser mock", () => {
    for (const category of MOCK_SETTINGS_STATE.categories) {
      assert.ok(isModelId(category.artwork), category.id);
      for (const group of category.groups ?? []) {
        if (group.artwork !== undefined) {
          assert.ok(isModelId(group.artwork), `${category.id}.${group.id}`);
        }
      }
    }
  });
});
