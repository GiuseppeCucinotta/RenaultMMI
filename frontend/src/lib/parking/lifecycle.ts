/**
 * Pure state machine for Park Assist automatic & manual lifecycle.
 *
 * Rules:
 *  - Engaging `reverseGear` opens Park Assist automatically when `autoOpen`
 *    is enabled and the current reverse engagement has not been manually dismissed.
 *  - Disengaging reverse while opened automatically holds the view open for
 *    `REVERSE_HOLD_MS` (6 s) so multi-point maneuvers don't flicker, closing
 *    early once forward speed reaches `AUTO_DISMISS_SPEED_KMH` (15 km/h).
 *  - Opening manually stays open during low-speed forward maneuvers, upgrades
 *    to `"reverse"` lifecycle if reverse is subsequently engaged, and auto-dismisses
 *    at cruising speed (`MANUAL_DISMISS_SPEED_KMH`, 25 km/h).
 *  - Closing manually while still in reverse suppresses auto re-open until
 *    reverse is disengaged and engaged again.
 */

export const REVERSE_HOLD_MS = 6_000;
export const AUTO_DISMISS_SPEED_KMH = 15;
export const MANUAL_DISMISS_SPEED_KMH = 25;

export type ParkingOpenReason = "manual" | "reverse";

export interface ParkingLifecycleState {
  open: boolean;
  reason: ParkingOpenReason | null;
  /** Monotonic ms when an automatic reverse-triggered view should close, or `null`. */
  holdUntilMs: number | null;
  /** Prevents re-opening during the same reverse engagement after a manual close. */
  suppressedWhileReverse: boolean;
  /** Last observed reverse gear state for edge detection. */
  lastReverseGear: boolean;
}

export const INITIAL_PARKING_LIFECYCLE: ParkingLifecycleState = {
  open: false,
  reason: null,
  holdUntilMs: null,
  suppressedWhileReverse: false,
  lastReverseGear: false,
};

export interface ParkingVehicleInput {
  reverseGear: boolean;
  speedKmh: number;
  autoOpen: boolean;
  nowMs: number;
}

function withState(
  state: ParkingLifecycleState,
  next: ParkingLifecycleState,
): ParkingLifecycleState {
  if (
    state.open === next.open &&
    state.reason === next.reason &&
    state.holdUntilMs === next.holdUntilMs &&
    state.suppressedWhileReverse === next.suppressedWhileReverse &&
    state.lastReverseGear === next.lastReverseGear
  ) {
    return state;
  }
  return next;
}

/** Opens Park Assist manually (e.g. from the Home tile). */
export function openParkingManually(state: ParkingLifecycleState): ParkingLifecycleState {
  return withState(state, {
    ...state,
    open: true,
    reason: "manual",
    holdUntilMs: null,
    suppressedWhileReverse: false,
  });
}

/** Closes Park Assist manually (e.g. Home/Close button on the rail). */
export function closeParkingManually(state: ParkingLifecycleState): ParkingLifecycleState {
  return withState(state, {
    ...state,
    open: false,
    reason: null,
    holdUntilMs: null,
    suppressedWhileReverse: state.lastReverseGear,
  });
}

/** Reconciles the lifecycle against a new vehicle telemetry snapshot. */
export function reduceParkingVehicle(
  state: ParkingLifecycleState,
  input: ParkingVehicleInput,
): ParkingLifecycleState {
  const { reverseGear, speedKmh, autoOpen, nowMs } = input;
  const fallingReverse = !reverseGear && state.lastReverseGear;

  // Clearing reverse also clears the manual-dismiss suppression latch.
  const suppressedWhileReverse = reverseGear ? state.suppressedWhileReverse : false;

  if (reverseGear) {
    if (state.open) {
      // Cancel any pending exit hold and upgrade manual open to reverse lifecycle
      // once the driver shifts into reverse so exit hold & speed dismiss apply.
      return withState(state, {
        open: true,
        reason: "reverse",
        holdUntilMs: null,
        suppressedWhileReverse,
        lastReverseGear: true,
      });
    }
    if (autoOpen && !suppressedWhileReverse) {
      return withState(state, {
        open: true,
        reason: "reverse",
        holdUntilMs: null,
        suppressedWhileReverse: false,
        lastReverseGear: true,
      });
    }
    return withState(state, {
      ...state,
      suppressedWhileReverse,
      lastReverseGear: true,
    });
  }

  // Not in reverse gear
  if (state.open && state.reason === "reverse") {
    if (speedKmh >= AUTO_DISMISS_SPEED_KMH) {
      return withState(state, {
        open: false,
        reason: null,
        holdUntilMs: null,
        suppressedWhileReverse: false,
        lastReverseGear: false,
      });
    }
    if (fallingReverse && state.holdUntilMs === null) {
      return withState(state, {
        ...state,
        holdUntilMs: nowMs + REVERSE_HOLD_MS,
        suppressedWhileReverse: false,
        lastReverseGear: false,
      });
    }
    if (state.holdUntilMs !== null && nowMs >= state.holdUntilMs) {
      return withState(state, {
        open: false,
        reason: null,
        holdUntilMs: null,
        suppressedWhileReverse: false,
        lastReverseGear: false,
      });
    }
  } else if (state.open && state.reason === "manual" && speedKmh >= MANUAL_DISMISS_SPEED_KMH) {
    return withState(state, {
      open: false,
      reason: null,
      holdUntilMs: null,
      suppressedWhileReverse: false,
      lastReverseGear: false,
    });
  }

  return withState(state, {
    ...state,
    suppressedWhileReverse: false,
    lastReverseGear: false,
  });
}

/** Checks whether a scheduled hold timeout has expired. */
export function expireParkingHold(
  state: ParkingLifecycleState,
  nowMs: number,
): ParkingLifecycleState {
  if (!state.open || state.reason !== "reverse" || state.holdUntilMs === null) {
    return state;
  }
  if (nowMs < state.holdUntilMs) return state;
  return withState(state, {
    ...state,
    open: false,
    reason: null,
    holdUntilMs: null,
  });
}
