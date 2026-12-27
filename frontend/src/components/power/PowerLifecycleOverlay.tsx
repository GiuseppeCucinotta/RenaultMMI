import { useCallback, useEffect, useRef } from "react";
import { AnimatePresence, motion } from "framer-motion";

import { useMaintenanceContext } from "@/context/maintenance";
import { useSettingsContext } from "@/context/settings";
import { useGoodbyeTripSummary } from "@/hooks/useGoodbyeTripSummary";
import {
  dispatchPowerEvent,
  getPowerState,
  usePowerLifecycle,
  useVehicleOdometerKm,
} from "@/hooks/usePowerLifecycle";
import { useVehicle } from "@/hooks/useVehicle";
import { DEFAULT_TANK_LITERS } from "@/lib/car/vehicle";
import { onDebugPower } from "@/lib/power/debug-link";
import { deriveVehiclePowerEvents } from "@/lib/power/lifecycle";
import type { ConsumptionUnit } from "@/types/trip";
import { GoodbyeScreen } from "./GoodbyeScreen";
import { StandbyScreen } from "./StandbyScreen";
import { WelcomeScreen } from "./WelcomeScreen";

interface PowerLifecycleOverlayProps {
  reducedMotion: boolean;
  /** Called when the system wakes so the underlying MMI resets cleanly to Home. */
  onWake?: () => void;
}

/**
 * Coordinates the global Welcome / Goodbye / Standby overlays above the MMI shell
 * (and below `SettingsSync`'s z-50 software dimmer).
 *
 * Keeps a single persistent `#000000` backdrop mounted for every non-`running` phase
 * so transitions like `goodbye -> standby` or `standby -> welcome` fade content
 * directly over solid black without ever flashing the Home UI underneath.
 */
export function PowerLifecycleOverlay({ reducedMotion, onWake }: PowerLifecycleOverlayProps) {
  const power = usePowerLifecycle();
  const vehicle = useVehicle();
  const liveOdometerKm = useVehicleOdometerKm();
  const { list: maintenanceList } = useMaintenanceContext();
  const { values: settingsValues } = useSettingsContext();

  // Receive simulated power lifecycle triggers from the Debug Panel.
  useEffect(() => onDebugPower((event) => dispatchPowerEvent(event)), []);

  // Observe rising-edge engine start (Welcome/Goodbye -> MMI) and driver door open (Goodbye -> Standby).
  const prevVehicleRef = useRef(vehicle);
  useEffect(() => {
    const prev = prevVehicleRef.current;
    prevVehicleRef.current = vehicle;
    if (prev === vehicle) return;

    const derived = deriveVehiclePowerEvents(prev, vehicle, getPowerState().phase);
    for (const event of derived) {
      dispatchPowerEvent(event);
    }
  }, [vehicle]);

  // Reset the underlying view to Home whenever a fresh Welcome sequence begins.
  const lastWakeSeqRef = useRef<number | null>(null);
  useEffect(() => {
    if (power.phase === "welcome" && lastWakeSeqRef.current !== power.sequenceId) {
      lastWakeSeqRef.current = power.sequenceId;
      onWake?.();
    }
  }, [power.phase, power.sequenceId, onWake]);

  const tripSummary = useGoodbyeTripSummary(power.phase === "goodbye", power.sequenceId);

  const handleUserTap = useCallback(() => {
    dispatchPowerEvent({ type: "user_tap" });
  }, []);

  const driverName =
    typeof settingsValues.system?.driverName === "string"
      ? settingsValues.system.driverName
      : "Giuseppe";
  const rawTankCapacity = Number(settingsValues.vehicle?.tankCapacityLiters);
  const tankCapacityLiters =
    Number.isFinite(rawTankCapacity) && rawTankCapacity > 0
      ? rawTankCapacity
      : DEFAULT_TANK_LITERS;
  const consumptionUnit: ConsumptionUnit =
    settingsValues.trip?.consumptionUnit === "km_per_l" ? "km_per_l" : "l_per_100km";
  const odometerKm = liveOdometerKm ?? maintenanceList?.odometerKm ?? null;

  const overlayActive = power.phase !== "running";
  const backdropFadeS = reducedMotion ? 0.25 : 0.65;

  return (
    <AnimatePresence initial={false}>
      {overlayActive ? (
        <motion.div
          key="power-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: backdropFadeS, ease: "easeInOut" } }}
          transition={{ duration: backdropFadeS, ease: "easeInOut" }}
          className="fixed inset-0 z-40 overflow-hidden bg-black"
        >
          <AnimatePresence mode="wait" initial={true}>
            {power.phase === "welcome" ? (
              <WelcomeScreen
                key={`welcome-${power.sequenceId}`}
                driverName={driverName}
                odometerKm={odometerKm}
                fuelLevelRaw={vehicle.fuelLevelRaw}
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
