import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  canStepPage,
  decideSwipeStep,
  dragAxisLock,
  effectiveDragOffset,
  jumpDirection,
  normalizePageIndex,
  PAGER_SWIPE,
  stepPage,
} from "@/lib/pager";

describe("pager: page index normalization and stepping", () => {
  test("empty page lists always normalize to 0 and never step", () => {
    assert.equal(normalizePageIndex(0, 0, true), 0);
    assert.equal(normalizePageIndex(3, 0, false), 0);
    assert.equal(canStepPage(0, 1, 0, true), false);
    assert.equal(stepPage(0, 1, 0, true), 0);
  });

  test("single-page lists cannot step in either direction even when loop is on", () => {
    assert.equal(canStepPage(0, 1, 1, true), false);
    assert.equal(canStepPage(0, -1, 1, true), false);
    assert.equal(stepPage(0, 1, 1, true), 0);
    assert.equal(stepPage(0, -1, 1, true), 0);
  });

  test("loop mode wraps both forward and backward, including multi-turn offsets", () => {
    assert.equal(normalizePageIndex(2, 2, true), 0);
    assert.equal(normalizePageIndex(-1, 2, true), 1);
    assert.equal(normalizePageIndex(-5, 3, true), 1);
    assert.equal(normalizePageIndex(7, 3, true), 1);

    // 2-page cyclic carousel: forward and backward from page 0 both reach page 1
    assert.equal(stepPage(0, 1, 2, true), 1);
    assert.equal(stepPage(0, -1, 2, true), 1);
    assert.equal(stepPage(1, 1, 2, true), 0);
    assert.equal(stepPage(1, -1, 2, true), 0);

    // 3-page cyclic carousel
    assert.equal(stepPage(2, 1, 3, true), 0);
    assert.equal(stepPage(0, -1, 3, true), 2);
  });

  test("non-loop mode clamps at the first and last pages", () => {
    assert.equal(normalizePageIndex(-2, 3, false), 0);
    assert.equal(normalizePageIndex(9, 3, false), 2);

    assert.equal(canStepPage(0, -1, 3, false), false);
    assert.equal(canStepPage(0, 1, 3, false), true);
    assert.equal(canStepPage(2, 1, 3, false), false);
    assert.equal(canStepPage(2, -1, 3, false), true);

    assert.equal(stepPage(0, -1, 3, false), 0);
    assert.equal(stepPage(2, 1, 3, false), 2);
    assert.equal(stepPage(1, 1, 3, false), 2);
  });
});

describe("pager: drag axis lock and rubber-band offset", () => {
  test("stays unlocked inside the deadzone and locks once travel exceeds it", () => {
    assert.equal(dragAxisLock(0, 0), null);
    assert.equal(dragAxisLock(5, 5), null); // hypot ≈ 7.07 < 8
    assert.equal(dragAxisLock(10, 3), "horizontal");
    assert.equal(dragAxisLock(-12, 4), "horizontal");
    assert.equal(dragAxisLock(4, 12), "vertical");
    assert.equal(dragAxisLock(8, 8), "vertical", "exact diagonal yields to vertical scrolling");
  });

  test("live drag follows 1:1 whenever a neighbour exists, and damps past non-loop edges", () => {
    assert.equal(effectiveDragOffset(-120, 0, 1, true), 0, "single page never moves");
    assert.equal(effectiveDragOffset(0, 0, 2, true), 0);

    // cyclic loop: always 1:1 in both directions
    assert.equal(effectiveDragOffset(-120, 0, 2, true), -120);
    assert.equal(effectiveDragOffset(120, 0, 2, true), 120);

    // non-loop: 1:1 toward an existing neighbour, damped past either end
    assert.equal(effectiveDragOffset(-100, 0, 3, false), -100);
    assert.equal(effectiveDragOffset(100, 0, 3, false), 100 * PAGER_SWIPE.edgeResistance);
    assert.equal(effectiveDragOffset(-100, 2, 3, false), -100 * PAGER_SWIPE.edgeResistance);
    assert.equal(effectiveDragOffset(100, 2, 3, false), 100);
  });
});

describe("pager: swipe commit decisions", () => {
  const base = { dtMs: 400, width: 700, current: 0, count: 2, loop: true };

  test("commits when drag distance crosses the viewport ratio threshold", () => {
    // 22% of 700 px = 154 px
    assert.equal(decideSwipeStep({ ...base, dx: -160 }), 1, "left drag advances");
    assert.equal(decideSwipeStep({ ...base, dx: 160 }), -1, "right drag steps back");
    assert.equal(decideSwipeStep({ ...base, dx: -120 }), 0, "slow drag under threshold snaps back");
  });

  test("enforces the minimum pixel floor on narrow viewports", () => {
    // 22% of 100 px = 22 px, but minDistancePx = 48 px
    assert.equal(decideSwipeStep({ ...base, width: 100, dx: -30 }), 0);
    assert.equal(decideSwipeStep({ ...base, width: 100, dx: -50 }), 1);
  });

  test("commits on a fast flick even below the distance threshold, unless it is micro-jitter", () => {
    // 40 px in 50 ms = 0.8 px/ms (>= 0.45) and >= 20 px
    assert.equal(decideSwipeStep({ ...base, dx: -40, dtMs: 50 }), 1);
    assert.equal(decideSwipeStep({ ...base, dx: 40, dtMs: 50 }), -1);
    // 12 px in 10 ms is fast, but below minFlickPx (20 px)
    assert.equal(decideSwipeStep({ ...base, dx: -12, dtMs: 10 }), 0);
  });

  test("blocks stepping past edges when loop is false, and never steps on a single page", () => {
    assert.equal(decideSwipeStep({ ...base, loop: false, current: 0, dx: 250 }), 0);
    assert.equal(decideSwipeStep({ ...base, loop: false, current: 1, dx: -250 }), 0);
    assert.equal(decideSwipeStep({ ...base, loop: false, current: 0, dx: -250 }), 1);
    assert.equal(decideSwipeStep({ ...base, count: 1, dx: -250 }), 0);
    assert.equal(decideSwipeStep({ ...base, dx: 0 }), 0);
  });

  test("direct jump direction matches visual order of the dot indicator", () => {
    assert.equal(jumpDirection(0, 1), 1);
    assert.equal(jumpDirection(0, 2), 1);
    assert.equal(jumpDirection(2, 0), -1);
    assert.equal(jumpDirection(1, 0), -1);
  });
});
