import assert from "node:assert/strict";
import { test } from "node:test";

import {
  getViewTransitionDirection,
  getViewTransitionDuration,
  getViewTransitionVariants,
  VIEW_TRANSITION_TOKENS,
} from "@/lib/view-transitions";
import type { NavId } from "@/types/navigation";

const HOME_DESTINATIONS: NavId[] = [
  "phone",
  "media",
  "settings",
  "trip-computer",
  "trip-history",
  "eco",
  "car",
];
const NON_HOME_DESTINATIONS = HOME_DESTINATIONS;

test("every Home destination uses the forward app direction", () => {
  for (const destination of HOME_DESTINATIONS) {
    assert.equal(getViewTransitionDirection("home", destination), "home-to-app");
  }
});

test("every app returns to Home with the reverse direction", () => {
  for (const source of NON_HOME_DESTINATIONS) {
    assert.equal(getViewTransitionDirection(source, "home"), "app-to-home");
  }
});

test("same-view navigation is a no-op", () => {
  for (const view of ["home", ...HOME_DESTINATIONS] as NavId[]) {
    assert.equal(getViewTransitionDirection(view, view), null);
  }
});

test("non-Home app transitions are neutral", () => {
  for (const source of NON_HOME_DESTINATIONS) {
    for (const destination of NON_HOME_DESTINATIONS) {
      const direction = getViewTransitionDirection(source, destination);
      if (source === destination) {
        assert.equal(direction, null);
      } else {
        assert.equal(direction, "neutral");
      }
    }
  }
});

test("Home-to-app motion moves the outgoing page left and the incoming page right", () => {
  const variants = getViewTransitionVariants(false);
  assert.deepEqual(variants.exit("home-to-app"), {
    opacity: 0,
    x: -VIEW_TRANSITION_TOKENS.xOffset,
    scale: 1,
  });
  assert.deepEqual(variants.enter("home-to-app"), {
    opacity: 0,
    x: VIEW_TRANSITION_TOKENS.xOffset,
    scale: VIEW_TRANSITION_TOKENS.scale,
  });
});

test("app-to-Home motion moves the outgoing page right and the incoming page left", () => {
  const variants = getViewTransitionVariants(false);
  assert.deepEqual(variants.exit("app-to-home"), {
    opacity: 0,
    x: VIEW_TRANSITION_TOKENS.xOffset,
    scale: 1,
  });
  assert.deepEqual(variants.enter("app-to-home"), {
    opacity: 0,
    x: -VIEW_TRANSITION_TOKENS.xOffset,
    scale: VIEW_TRANSITION_TOKENS.scale,
  });
});

test("non-Home transitions use a neutral fade and scale", () => {
  const variants = getViewTransitionVariants(false);
  assert.deepEqual(variants.enter("neutral"), {
    opacity: 0,
    x: 0,
    scale: VIEW_TRANSITION_TOKENS.scale,
  });
  assert.deepEqual(variants.exit("neutral"), { opacity: 0, x: 0, scale: 1.02 });
});

test("reduced motion keeps only a short crossfade", () => {
  const variants = getViewTransitionVariants(true);
  const crossfade = { opacity: 0, x: 0, scale: 1 };

  assert.deepEqual(variants.enter("home-to-app"), crossfade);
  assert.deepEqual(variants.exit("home-to-app"), crossfade);
  assert.deepEqual(variants.enter("app-to-home"), crossfade);
  assert.deepEqual(variants.exit("app-to-home"), crossfade);
  assert.deepEqual(variants.enter("neutral"), crossfade);
  assert.deepEqual(variants.exit("neutral"), crossfade);
  assert.equal(getViewTransitionDuration(true), VIEW_TRANSITION_TOKENS.reducedDuration);
  assert.equal(getViewTransitionDuration(false), VIEW_TRANSITION_TOKENS.duration);
  assert.ok(VIEW_TRANSITION_TOKENS.duration >= 0.22 && VIEW_TRANSITION_TOKENS.duration <= 0.25);
});
