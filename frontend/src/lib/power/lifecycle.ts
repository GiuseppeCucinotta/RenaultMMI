/**
 * Pure vehicle power & start/stop screen lifecycle state machine.
 *
 * Intentionally decoupled from CAN/OBD/GPIO hardware: the renderer only reacts to
 * high-level lifecycle events (`ignition`, `wake`, `engine_start`, `goodbye`,
 * `driver_door_open`, `standby`, `user_tap`, `force_running`).
 */

import type { VehicleState } from "@shared/vehicle-types";

export const IGNITION_STATES = ["off", "accessory", "ignition"] as const;
export type IgnitionState = (typeof IGNITION_STATES)[number];

export const SYSTEM_PHASES = ["standby", "welcome", "running", "goodbye"] as const;
export type SystemPhase = (typeof SYSTEM_PHASES)[number];

export type BootMode = "running" | "welcome" | "standby";

export interface PowerLifecycleState {
  readonly phase: SystemPhase;
  readonly ignition: IgnitionState;
  /** Monotonic counter bumped on each fresh Welcome or Goodbye entry so animations replay cleanly. */
  readonly sequenceId: number;
}

export type PowerEvent =
  | { type: "ignition"; value: IgnitionState }
  | { type: "wake" }
  | { type: "engine_start" }
  | { type: "goodbye" }
  | { type: "driver_door_open" }
  | { type: "standby" }
  | { type: "user_tap" }
  | { type: "reverse_engaged" }
  | { type: "force_running" };

/** Renderer-facing IPC contract exposed via `window.power` in Electron. */
export interface PowerAPI {
  getState(): Promise<PowerLifecycleState>;
  dispatch(event: PowerEvent): Promise<PowerLifecycleState>;
  onStateChanged(listener: (state: PowerLifecycleState) => void): () => void;
}

export function createInitialPowerState(bootMode: BootMode = "running"): PowerLifecycleState {
  switch (bootMode) {
    case "welcome":
      return { phase: "welcome", ignition: "accessory", sequenceId: 1 };
    case "standby":
      return { phase: "standby", ignition: "off", sequenceId: 0 };
    case "running":
    default:
      return { phase: "running", ignition: "ignition", sequenceId: 0 };
  }
}

export function reducePowerLifecycle(
  state: PowerLifecycleState,
  event: PowerEvent,
): PowerLifecycleState {
  switch (event.type) {
    case "ignition": {
      const nextIgnition = event.value;

      if (nextIgnition === "off") {
        if (state.phase === "standby" && state.ignition === "off") return state;
        return { phase: "standby", ignition: "off", sequenceId: state.sequenceId };
      }

      if (nextIgnition === "accessory") {
        // Turning key back from Ignition → Accessory triggers the "See you later" trip summary.
        if (state.ignition === "ignition" && state.phase === "running") {
          return {
            phase: "goodbye",
            ignition: "accessory",
            sequenceId: state.sequenceId + 1,
          };
        }
        // Waking from Off / Standby into Accessory plays the Welcome animation.
        if (state.ignition === "off" || state.phase === "standby") {
          return {
            phase: "welcome",
            ignition: "accessory",
            sequenceId: state.sequenceId + 1,
          };
        }
        if (state.ignition === "accessory") return state;
        return { ...state, ignition: "accessory" };
      }

      // nextIgnition === "ignition"
      if (state.ignition === "off" || state.phase === "standby") {
        return {
          phase: "welcome",
          ignition: "ignition",
          sequenceId: state.sequenceId + 1,
        };
      }
      // Duplicate `ignition: "ignition"` while already at ignition (e.g. waking from standby
      // directly into ignition) is idempotent and must not skip Welcome.
      if (state.ignition === "ignition") return state;
      if (state.phase === "welcome" || state.phase === "goodbye") {
        // Key turned from Accessory -> Ignition while Welcome is holding (or engine restarted on Goodbye) -> enter MMI.
        return {
          phase: "running",
          ignition: "ignition",
          sequenceId: state.sequenceId,
        };
      }
      return { ...state, ignition: "ignition" };
    }

    case "wake":
      return {
        phase: "welcome",
        ignition: "accessory",
        sequenceId: state.sequenceId + 1,
      };

    case "engine_start":
      if (
        state.phase === "standby" ||
        state.phase === "welcome" ||
        state.phase === "goodbye"
      ) {
        return {
          phase: "running",
          ignition: "ignition",
          sequenceId: state.sequenceId,
        };
      }
      if (state.ignition === "ignition") return state;
      return { ...state, ignition: "ignition" };

    case "goodbye":
      return {
        phase: "goodbye",
        ignition: "accessory",
        sequenceId: state.sequenceId + 1,
      };

    case "driver_door_open":
      if (state.phase !== "goodbye") return state;
      return {
        phase: "standby",
        ignition: "off",
        sequenceId: state.sequenceId,
      };

    case "standby":
      if (state.phase === "standby" && state.ignition === "off") return state;
      return {
        phase: "standby",
        ignition: "off",
        sequenceId: state.sequenceId,
      };

    case "user_tap":
      if (state.phase === "welcome" || state.phase === "goodbye") {
        return { ...state, phase: "running" };
      }
      return state;

    case "reverse_engaged":
      if (state.phase === "welcome" || state.phase === "goodbye") {
        return {
          phase: "running",
          ignition: state.ignition === "off" ? "ignition" : state.ignition,
          sequenceId: state.sequenceId,
        };
      }
      return state;

    case "force_running":
      if (state.phase === "running" && state.ignition !== "off") return state;
      return {
        phase: "running",
        ignition: state.ignition === "off" ? "ignition" : state.ignition,
        sequenceId: state.sequenceId,
      };
  }
}

/**
 * Observes vehicle telemetry transitions that drive the power lifecycle:
 * - Engine starting (`engineRunning` rising edge) wakes Standby and dismisses Welcome / Goodbye into the MMI.
 * - Driver door opening (`door_fl` rising edge) during Goodbye transitions straight to Standby.
 * - Shifting into reverse (`reverseGear` rising edge) immediately dismisses Welcome so Park Assist is visible.
 */
export function deriveVehiclePowerEvents(
  previous: VehicleState,
  next: VehicleState,
  currentPhase: SystemPhase,
): PowerEvent[] {
  const events: PowerEvent[] = [];
  if (
    (currentPhase === "standby" || currentPhase === "welcome" || currentPhase === "goodbye") &&
    !previous.engineRunning &&
    next.engineRunning
  ) {
    events.push({ type: "engine_start" });
  }
  if (currentPhase === "goodbye" && !previous.open.door_fl && next.open.door_fl) {
    events.push({ type: "driver_door_open" });
  }
  if (currentPhase === "welcome" && !previous.reverseGear && next.reverseGear) {
    events.push({ type: "reverse_engaged" });
  }
  return events;
}

export function isIgnitionState(value: unknown): value is IgnitionState {
  return value === "off" || value === "accessory" || value === "ignition";
}

export function isSystemPhase(value: unknown): value is SystemPhase {
  return value === "standby" || value === "welcome" || value === "running" || value === "goodbye";
}

/** Validates an untrusted payload into a typed {@link PowerLifecycleState}. */
export function parsePowerLifecycleState(input: unknown): PowerLifecycleState | null {
  if (!input || typeof input !== "object") return null;
  const raw = input as Record<string, unknown>;
  if (
    !isSystemPhase(raw.phase) ||
    !isIgnitionState(raw.ignition) ||
    typeof raw.sequenceId !== "number" ||
    !Number.isInteger(raw.sequenceId) ||
    raw.sequenceId < 0
  ) {
    return null;
  }
  return {
    phase: raw.phase,
    ignition: raw.ignition,
    sequenceId: raw.sequenceId,
  };
}

/** Validates an incoming IPC / BroadcastChannel payload into a typed {@link PowerEvent}. */
export function parsePowerEvent(input: unknown): PowerEvent | null {
  if (!input || typeof input !== "object") return null;
  const raw = input as Record<string, unknown>;
  switch (raw.type) {
    case "ignition":
      return isIgnitionState(raw.value) ? { type: "ignition", value: raw.value } : null;
    case "wake":
    case "engine_start":
    case "goodbye":
    case "driver_door_open":
    case "standby":
    case "user_tap":
    case "reverse_engaged":
    case "force_running":
      return { type: raw.type };
    default:
      return null;
  }
}
