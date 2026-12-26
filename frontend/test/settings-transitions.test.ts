import assert from "node:assert/strict";
import { test } from "node:test";
import {
  getBaseDeckVariants,
  getSettingsArtworkVariants,
  getSettingsPanelVariants,
  getSettingsTransitionDirection,
  getSettingsTransitionDuration,
  getSubpageTransitionDuration,
  getSubpageTransitionVariants,
  SETTINGS_TRANSITION_TOKENS,
} from "@/lib/settings-transitions";

const RAIL = ["vehicle", "trip", "audio", "connectivity", "display", "system"];

test("moving down the rail yields direction 1 and moving up yields -1", () => {
  assert.equal(getSettingsTransitionDirection(RAIL, "vehicle", "audio"), 1);
  assert.equal(getSettingsTransitionDirection(RAIL, "trip", "system"), 1);
  assert.equal(getSettingsTransitionDirection(RAIL, "system", "vehicle"), -1);
  assert.equal(getSettingsTransitionDirection(RAIL, "display", "audio"), -1);
});

test("same, missing, or unknown category ids yield neutral direction 0", () => {
  assert.equal(getSettingsTransitionDirection(RAIL, "audio", "audio"), 0);
  assert.equal(getSettingsTransitionDirection(RAIL, null, "audio"), 0);
  assert.equal(getSettingsTransitionDirection(RAIL, "audio", null), 0);
  assert.equal(getSettingsTransitionDirection(RAIL, "unknown", "audio"), 0);
  assert.equal(getSettingsTransitionDirection(RAIL, "audio", "unknown"), 0);
});

test("normal panel variants slide vertically according to direction", () => {
  const variants = getSettingsPanelVariants(false);
  assert.deepEqual(variants.enter(1), { opacity: 0, y: SETTINGS_TRANSITION_TOKENS.yOffset });
  assert.deepEqual(variants.exit(1), { opacity: 0, y: -SETTINGS_TRANSITION_TOKENS.yOffset });
  assert.deepEqual(variants.enter(-1), { opacity: 0, y: -SETTINGS_TRANSITION_TOKENS.yOffset });
  assert.deepEqual(variants.exit(-1), { opacity: 0, y: SETTINGS_TRANSITION_TOKENS.yOffset });
  assert.deepEqual(variants.enter(0), { opacity: 0, y: 0 });
  assert.deepEqual(variants.center, { opacity: 1, y: 0 });
});

test("reduced motion removes vertical translation and scale", () => {
  const panel = getSettingsPanelVariants(true);
  assert.deepEqual(panel.enter(1), { opacity: 0, y: 0 });
  assert.deepEqual(panel.exit(-1), { opacity: 0, y: 0 });

  const artwork = getSettingsArtworkVariants(true);
  assert.deepEqual(artwork.enter, { opacity: 0, scale: 1 });
  assert.deepEqual(artwork.exit, { opacity: 0, scale: 1 });

  assert.equal(getSettingsTransitionDuration(true), SETTINGS_TRANSITION_TOKENS.reducedDuration);
  assert.equal(getSettingsTransitionDuration(false), SETTINGS_TRANSITION_TOKENS.duration);
});

test("normal artwork variants apply subtle scale with opacity", () => {
  const artwork = getSettingsArtworkVariants(false);
  assert.deepEqual(artwork.enter, { opacity: 0, scale: SETTINGS_TRANSITION_TOKENS.artworkScale });
  assert.deepEqual(artwork.center, { opacity: 1, scale: 1 });
  assert.deepEqual(artwork.exit, { opacity: 0, scale: SETTINGS_TRANSITION_TOKENS.artworkScale });
});

test("subpage and base deck variants slide horizontally with GPU transforms and degrade to opacity-only under reduced motion", () => {
  const normal = getSubpageTransitionVariants(false);
  assert.deepEqual(normal.enter, { opacity: 0, x: SETTINGS_TRANSITION_TOKENS.subpageXOffset });
  assert.deepEqual(normal.center, { opacity: 1, x: 0 });
  assert.deepEqual(normal.exit, { opacity: 0, x: SETTINGS_TRANSITION_TOKENS.subpageXOffset });

  const reduced = getSubpageTransitionVariants(true);
  assert.deepEqual(reduced.enter, { opacity: 0, x: 0 });
  assert.deepEqual(reduced.center, { opacity: 1, x: 0 });
  assert.deepEqual(reduced.exit, { opacity: 0, x: 0 });

  const baseNormal = getBaseDeckVariants(false);
  assert.deepEqual(baseNormal.active, { opacity: 1, x: 0, scale: 1 });
  assert.deepEqual(baseNormal.receded, {
    opacity: 0,
    x: SETTINGS_TRANSITION_TOKENS.baseRecedeX,
    scale: SETTINGS_TRANSITION_TOKENS.baseRecedeScale,
  });

  const baseReduced = getBaseDeckVariants(true);
  assert.deepEqual(baseReduced.receded, { opacity: 0, x: 0, scale: 1 });
  assert.equal(getSubpageTransitionDuration(false), SETTINGS_TRANSITION_TOKENS.subpageDuration);
  assert.equal(getSubpageTransitionDuration(true), SETTINGS_TRANSITION_TOKENS.reducedDuration);
});
