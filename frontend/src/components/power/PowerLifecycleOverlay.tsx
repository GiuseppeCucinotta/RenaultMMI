import {
  useCallback,
  useEffect,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { AnimatePresence, motion } from "framer-motion";

import { Z_POWER } from "@/constants/layers";
import { useMaintenanceContext } from "@/context/maintenance";
import { useSettingsContext } from "@/context/settings";
import { useGoodbyeTripSummary } from "@/hooks/useGoodbyeTripSummary";
import {
  dispatchPowerEvent,
  getPowerState,
  usePowerLifecycle,
} from "@/hooks/usePowerLifecycle";
import {
  shallowEqual,
  useVehicleOdometerKm,
  useVehicleSelector,
} from "@/hooks/useVehicle";
import { DEFAULT_TANK_LITERS, PARKED_VEHICLE, type VehicleState } from "@/lib/car/vehicle";
import { onDebugPower } from "@/lib/power/debug-link";
import { deriveVehiclePowerEvents } from "@/lib/power/lifecycle";
import { getWelcomeTimeline } from "@/lib/power/timeline";
import { cn } from "@/lib/utils";
import type { ConsumptionUnit } from "@/types/trip";
import { GoodbyeScreen } from "./GoodbyeScreen";
import { StandbyScreen } from "./StandbyScreen";
import { WelcomeScreen } from "./WelcomeScreen";

interface PowerLifecycleOverlayProps {
  reducedMotion: boolean;
  /** Called when the system wakes so the underlying MMI resets cleanly to Home. */
  onWake?: () => void;
}

interface PowerVehicleSlice {
  readonly engineRunning: boolean;
  readonly doorFl: boolean;
  readonly reverseGear: boolean;
  readonly fuelLevelRaw: number | null;
}

function toPowerVehicleSnapshot(slice: PowerVehicleSlice): VehicleState {
  return {
    ...PARKED_VEHICLE,
    engineRunning: slice.engineRunning,
    reverseGear: slice.reverseGear,
    fuelLevelRaw: slice.fuelLevelRaw,
    open: { ...PARKED_VEHICLE.open, door_fl: slice.doorFl },
  };
}

/**
 * Coordinates the global Welcome / Goodbye / Standby overlays above the MMI shell
 * (and below `SettingsSync`'s `Z_DIMMER` software dimmer).
 *
 * Keeps a single persistent `#000000` backdrop mounted for every non-`running` phase
 * so transitions like `goodbye -> standby` or `standby -> welcome` fade content
 * directly over solid black without ever flashing the Home UI underneath.
 */
export function PowerLifecycleOverlay({ reducedMotion, onWake }: PowerLifecycleOverlayProps) {
  const power = usePowerLifecycle();
  const vehicleSlice = useVehicleSelector(
    (v): PowerVehicleSlice => ({
      engineRunning: v.engineRunning,
      doorFl: v.open.door_fl,
      reverseGear: v.reverseGear,
      fuelLevelRaw: v.fuelLevelRaw,
    }),
    shallowEqual,
  );
  const liveOdometerKm = useVehicleOdometerKm();
  const { list: maintenanceList } = useMaintenanceContext();
  const { mode: settingsMode, values: settingsValues } = useSettingsContext();
  const overlayRef = useRef<HTMLDivElement>(null);

  // Receive simulated power lifecycle triggers from the Debug Panel (no-op when `window.power` is active).
  useEffect(() => onDebugPower((event) => dispatchPowerEvent(event)), []);

  // Observe rising-edge engine start, driver door open (Goodbye -> Standby), and reverse gear (Welcome -> MMI).
  const prevSliceRef = useRef<PowerVehicleSlice>(vehicleSlice);
  useEffect(() => {
    const prev = prevSliceRef.current;
    prevSliceRef.current = vehicleSlice;
    if (
      prev.engineRunning === vehicleSlice.engineRunning &&
      prev.doorFl === vehicleSlice.doorFl &&
      prev.reverseGear === vehicleSlice.reverseGear
    ) {
      return;
    }

    const derived = deriveVehiclePowerEvents(
      toPowerVehicleSnapshot(prev),
      toPowerVehicleSnapshot(vehicleSlice),
      getPowerState().phase,
    );
    for (const event of derived) {
      dispatchPowerEvent(event);
    }
  }, [vehicleSlice]);

  // Reset the underlying view to Home whenever a fresh Welcome sequence begins.
  const lastWakeSeqRef = useRef<number | null>(null);
  useEffect(() => {
    if (power.phase === "welcome" && lastWakeSeqRef.current !== power.sequenceId) {
      lastWakeSeqRef.current = power.sequenceId;
      onWake?.();
    }
  }, [power.phase, power.sequenceId, onWake]);

  const overlayActive = power.phase !== "running";

  // Move keyboard focus into the active overlay so Enter/Space can dismiss Welcome/Goodbye
  // and focus cannot remain trapped on hidden controls underneath.
  useEffect(() => {
    if (overlayActive) {
      overlayRef.current?.focus({ preventScroll: true });
    }
  }, [overlayActive, power.phase, power.sequenceId]);

  const tripSummary = useGoodbyeTripSummary(power.phase === "goodbye", power.sequenceId);

  const handleUserTap = useCallback(() => {
    dispatchPowerEvent({ type: "user_tap" });
  }, []);

  const handleKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const currentPhase = getPowerState().phase;
    if (currentPhase === "welcome" || currentPhase === "goodbye") {
      event.preventDefault();
      dispatchPowerEvent({ type: "user_tap" });
    }
  }, []);

  // Avoid flashing a hardcoded driver name while settings are still loading.
  const driverName =
    settingsMode !== "loading" && typeof settingsValues.system?.driverName === "string"
      ? settingsValues.system.driverName
      : "";
  const rawTankCapacity = Number(settingsValues.vehicle?.tankCapacityLiters);
  const tankCapacityLiters =
    Number.isFinite(rawTankCapacity) && rawTankCapacity > 0
      ? rawTankCapacity
      : DEFAULT_TANK_LITERS;
  const consumptionUnit: ConsumptionUnit =
    settingsValues.trip?.consumptionUnit === "km_per_l" ? "km_per_l" : "l_per_100km";
  const odometerKm =
    liveOdometerKm !== null ? liveOdometerKm : (maintenanceList?.odometerKm ?? null);

  // Reach solid black before Goodbye's heading starts fading in (250 ms) to prevent bleed-through,
  // and match Welcome's configured `exitDurationMs` when dissolving back into the MMI.
  const backdropEnterS = reducedMotion ? 0.12 : 0.22;
  const backdropExitS = getWelcomeTimeline(reducedMotion).exitDurationMs / 1000;

  return (
    <AnimatePresence initial={false}>
      {overlayActive ? (
        <motion.div
          key="power-backdrop"
          ref={overlayRef}
          tabIndex={0}
          onKeyDown={handleKeyDown}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: backdropExitS, ease: "easeInOut" } }}
          transition={{ duration: backdropEnterS, ease: "easeOut" }}
          className={cn(
            "fixed inset-0 overflow-hidden bg-black focus:outline-none",
            Z_POWER,
          )}
        >
          <AnimatePresence mode="wait" initial={true}>
            {power.phase === "welcome" ? (
              <WelcomeScreen
                key={`welcome-${power.sequenceId}`}
                driverName={driverName}
                odometerKm={odometerKm}
                fuelLevelRaw={vehicleSlice.fuelLevelRaw}
                tankCapacityLiters={tankCapacityLiters}
                reducedMotion={reducedMotion}
                onDismiss={handleUserTap}
              />
            ) : power.phase === "goodbye" ? (
              <GoodbyeScreen
                key={`goodbye-${power.sequenceId}`}
                tripSummary={tripSummary}
                consumptionUnit={consumptionUnit}
                reducedMotion={reducedMotion}
                onReturn={handleUserTap}
              />
            ) : (
              <StandbyScreen key="standby" />
            )}
          </AnimatePresence>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
