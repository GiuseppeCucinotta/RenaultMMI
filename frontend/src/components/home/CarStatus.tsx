import { useMemo } from "react";
import { AlertTriangle, Check, CircleSlash2, Smartphone } from "lucide-react";
import { motion, useReducedMotion } from "framer-motion";

import FuelIcon from "@/assets/icons/homeIcons/fuelConsumptionIcon.svg";
import carWireframe from "@/assets/modus_wireframe.png";
import { Card, CardContent } from "@/components/ui/card";
import { CarStage } from "@/components/views/car/CarStage";
import { useBluetoothContext } from "@/context/bluetooth";
import { useMaintenanceContext } from "@/context/maintenance";
import { shallowEqual, useVehicleSelector } from "@/hooks/useVehicle";
import { useI18n } from "@/i18n";
import { overdueCount } from "@/lib/car/maintenance";
import type { StageTarget } from "@/lib/car/sections";
import {
  fuelLevelPercent,
  issueParts,
  NO_READING,
  PARKED_VEHICLE,
  vehicleIssues,
  vehicleProblemSummary,
  vehicleScene,
  type VehicleState,
} from "@/lib/car/vehicle";
import { cn } from "@/lib/utils";

export interface CarStatusProps {
  fuelLevel?: number | null;
  consumption?: number;
  vehicleStatus?: string;
  /** Opens the Car app; the whole card is the hit area. */
  onOpen?: () => void;
}

/** Placeholder average consumption until trip-service connects to the live CAN fuel counter. */
const PLACEHOLDER_CONSUMPTION = 4.1;

interface HomeCarSlice {
  open: VehicleState["open"];
  lights: VehicleState["lights"];
  brake: boolean;
  reverseGear: boolean;
  steeringAngleDeg: number;
  moving: boolean;
  fuelLevelRaw: number | null;
}

function selectHomeCar(state: VehicleState): HomeCarSlice {
  return {
    open: state.open,
    lights: state.lights,
    brake: state.pedals.brake,
    reverseGear: state.reverseGear,
    steeringAngleDeg: state.steeringAngleDeg,
    moving: state.speedKmh > 0,
    fuelLevelRaw: state.fuelLevelRaw,
  };
}

function sameHomeCar(a: HomeCarSlice, b: HomeCarSlice): boolean {
  return (
    a.brake === b.brake &&
    a.reverseGear === b.reverseGear &&
    a.steeringAngleDeg === b.steeringAngleDeg &&
    a.moving === b.moving &&
    a.fuelLevelRaw === b.fuelLevelRaw &&
    shallowEqual(a.open, b.open) &&
    shallowEqual(a.lights, b.lights)
  );
}

/**
 * Framed for the Home Car card (~511 × 400 px): the Grand Modus enters from the right beside the
 * stats column with clean vertical margins, live doors/lamps/steering, and zero idle GPU cost.
 */
const HOME_CARD_TARGET: StageTarget = {
  pose: { position: [2.68, 0.92, 3.98], target: [-1.62, 0.64, 1.09] },
  highlight: [],
  open: [],
  still: true,
};

export function CarStatus({
  fuelLevel,
  consumption = PLACEHOLDER_CONSUMPTION,
  vehicleStatus,
  onOpen,
}: CarStatusProps) {
  const reduceMotion = useReducedMotion();
  const { t } = useI18n();
  const car = useVehicleSelector(selectHomeCar, sameHomeCar);
  const maintenance = useMaintenanceContext();
  const { mode, state: bluetooth } = useBluetoothContext();

  const stageVehicle = useMemo<VehicleState>(
    () => ({
      ...PARKED_VEHICLE,
      open: car.open,
      lights: car.lights,
      pedals: { ...PARKED_VEHICLE.pedals, brake: car.brake },
      reverseGear: car.reverseGear,
      steeringAngleDeg: car.steeringAngleDeg,
      speedKmh: car.moving ? 1 : 0,
      fuelLevelRaw: car.fuelLevelRaw,
    }),
    [car],
  );
  const scene = useMemo(() => vehicleScene(stageVehicle), [stageVehicle]);
  const issues = useMemo(() => vehicleIssues(stageVehicle), [stageVehicle]);
  const problems = useMemo(() => issueParts(issues), [issues]);

  const fuelPct = fuelLevel !== undefined ? fuelLevel : fuelLevelPercent(car.fuelLevelRaw);
  const summary = vehicleProblemSummary(issues, overdueCount(maintenance.list));
  const hasProblems = vehicleStatus === undefined && summary.hasProblems;
  const status = vehicleStatus ?? t(summary.key, { count: summary.count });

  // Only a real, connected primary phone shows here, never the browser mock.
  const phone =
    mode === "service"
      ? (bluetooth.devices.find((device) => device.primary && device.connected) ?? null)
      : null;

  const statEntrance = (delay: number) => ({
    initial: reduceMotion ? { opacity: 0 } : { opacity: 0, x: -16 },
    animate: { opacity: 1, x: 0 },
    transition: { type: "spring" as const, stiffness: 280, damping: 24, delay },
  });

  return (
    <div className="flex-[0_0_30%] h-full min-w-75">
      <motion.div
        initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 40 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ type: "spring", stiffness: 240, damping: 26 }}
        className="h-full"
      >
        <Card className="relative h-full border border-white/10 rounded-[20px] bg-[#0a0a0a]/10 backdrop-blur-md overflow-hidden">
          {/* Live 3D Grand Modus filling the card behind the stats (right half visible) */}
          <div className="pointer-events-none absolute inset-0">
            <CarStage
              target={HOME_CARD_TARGET}
              scene={scene}
              problems={problems}
              label={t("car.stageAlt")}
              className="h-full w-full"
              fallback={
                <img
                  src={carWireframe}
                  alt={t("car.wireframeAlt")}
                  className="absolute bottom-0 right-0 h-full w-1/2 object-contain scale-[2.4]"
                />
              }
            />
          </div>

          <CardContent className="relative z-10 flex h-full p-6 gap-6 pointer-events-none">
            <div className="flex flex-col justify-between h-full w-3/5">
              {/* Stats */}
              <div className="flex flex-col gap-4">
                {/* Fuel (real CAN 0x5C5 FUEL_LEVEL_RAW, `--` when unreported) */}
                <motion.div {...statEntrance(0.1)} className="flex items-center gap-3">
                  <img
                    src={FuelIcon}
                    alt=""
                    className="w-9 h-9 text-warm-300 shrink-0"
                  />
                  <span
                    className={cn(
                      "text-2xl font-extrabold tabular-nums tracking-tight whitespace-nowrap",
                      fuelPct === null ? "text-warm-300/40" : "text-warm-300",
                    )}
                  >
                    {fuelPct === null ? NO_READING : `${fuelPct}%`}
                  </span>
                </motion.div>

                {/* Consumption (placeholder until trip-service integrates CAN fuel counter) */}
                <motion.div {...statEntrance(0.18)} className="flex items-center gap-3">
                  <CircleSlash2
                    className="w-9 h-9 text-warm-300 shrink-0"
                    strokeWidth={2}
                  />
                  <span className="text-2xl font-extrabold tabular-nums text-warm-300 tracking-tight whitespace-nowrap">
                    {consumption.toFixed(1)} l/100km
                  </span>
                </motion.div>

                {/* Status (real vehicle issues + overdue maintenance) */}
                <motion.div {...statEntrance(0.26)} className="flex items-center gap-3">
                  {hasProblems ? (
                    <AlertTriangle
                      className="w-9 h-9 text-red-400 shrink-0"
                      strokeWidth={2}
                    />
                  ) : (
                    <Check
                      className="w-9 h-9 text-warm-300 shrink-0"
                      strokeWidth={2}
                    />
                  )}
                  <span
                    className={cn(
                      "text-2xl font-extrabold tracking-tight whitespace-nowrap transition-colors duration-300",
                      hasProblems ? "text-red-400" : "text-warm-300",
                    )}
                  >
                    {status}
                  </span>
                </motion.div>
              </div>

              {/* Car title at bottom-left */}
              <motion.h2
                initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 14 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ type: "spring", stiffness: 280, damping: 24, delay: 0.32 }}
                className="text-5xl font-extrabold text-warm-300 tracking-wide"
              >
                {t("car.title")}
              </motion.h2>
            </div>
          </CardContent>

          {/* The ring is inset: the card clips its overflow, so an outside ring would be cut off. */}
          {onOpen && (
            <button
              type="button"
              onClick={onOpen}
              aria-label={t("car.openApp")}
              className="absolute inset-0 z-20 cursor-pointer rounded-[20px] focus-visible:outline-none focus-visible:inset-ring-2 focus-visible:inset-ring-warm-500/80"
            />
          )}

          {phone && (
            <div
              role="status"
              aria-label={t("car.phoneConnected", { name: phone.name })}
              className="pointer-events-none absolute bottom-4 right-5 z-30 flex max-w-[60%] items-center gap-2 rounded-full bg-warm-950/70 px-3 py-1.5 text-warm-300 backdrop-blur-sm"
            >
              <Smartphone className="size-5 shrink-0" strokeWidth={2} aria-hidden="true" />
              <span className="truncate text-base font-semibold tracking-tight">{phone.name}</span>
            </div>
          )}
        </Card>
      </motion.div>
    </div>
  );
}
