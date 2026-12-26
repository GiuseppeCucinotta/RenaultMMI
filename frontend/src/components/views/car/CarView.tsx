import { useCallback, useMemo, useState } from "react";
import { motion } from "framer-motion";

import carWireframe from "@/assets/modus_wireframe.png";
import { useMaintenanceContext } from "@/context/maintenance";
import { useSettingsContext } from "@/context/settings";
import { getVehicle, shallowEqual, useVehicleSelector } from "@/hooks/useVehicle";
import { useI18n } from "@/i18n";
import { overdueCount } from "@/lib/car/maintenance";
import { activeSection, sectionRail, shownOpen, stageTarget, type StageView } from "@/lib/car/sections";
import {
  issueParts,
  PARKED_VEHICLE,
  vehicleIssues,
  vehicleProblemSummary,
  vehicleScene,
  type VehicleState,
} from "@/lib/car/vehicle";
import { resolveCarQuality } from "@/lib/wireframe/quality";
import type { RenderStyle } from "@/lib/wireframe/style";
import { cn } from "@/lib/utils";

import { CarRail } from "./CarRail";
import { CarStage } from "./CarStage";
import { CAR_SECTIONS } from "./sections";

/**
 * A car cut by the right edge of the stage dissolves instead of ending on a straight line (the
 * stage stops short of the glass, so a hard cut would show where its box is).
 */
const STAGE_FADE = { maskImage: "linear-gradient(to right, #000 88%, transparent)" };

/** The section that is up, and the view its panel asked for instead of the section's own. */
interface Showing {
  id: string | null;
  view: StageView | null;
}

interface CarStageSlice {
  open: VehicleState["open"];
  lights: VehicleState["lights"];
  brake: boolean;
  reverseGear: boolean;
  steeringAngleDeg: number;
  moving: boolean;
}

function selectCarStage(state: VehicleState): CarStageSlice {
  return {
    open: state.open,
    lights: state.lights,
    brake: state.pedals.brake,
    reverseGear: state.reverseGear,
    steeringAngleDeg: state.steeringAngleDeg,
    moving: state.speedKmh > 0,
  };
}

function sameCarStage(a: CarStageSlice, b: CarStageSlice): boolean {
  return (
    a.brake === b.brake &&
    a.reverseGear === b.reverseGear &&
    a.steeringAngleDeg === b.steeringAngleDeg &&
    a.moving === b.moving &&
    shallowEqual(a.open, b.open) &&
    shallowEqual(a.lights, b.lights)
  );
}

/**
 * The Car app: the car's status and the sections on the left, and to their right one stage that
 * the car has to itself, with the active section's panel lying over one half of it.
 *
 * This shell knows no section. It reads the list (`CAR_SECTIONS`), keeps one live model of the car
 * for all of them and lets the active one say how the car is shown: from where, with which parts
 * standing out, or not at all — a section with `stage: null` hides the car and its panel takes the
 * screen. The stage never changes size and the car is never unmounted while the app is open, so
 * changing section only flies the camera: a section that wants the car on the right, or cut by the
 * edge of the screen, says so with its view.
 */
export function CarView() {
  const { t } = useI18n();
  const car = useVehicleSelector(selectCarStage, sameCarStage);
  const maintenance = useMaintenanceContext();
  const { values: settingsValues } = useSettingsContext();
  const [showing, setShowing] = useState<Showing>({ id: null, view: null });

  const renderStyle: RenderStyle =
    settingsValues.system?.carModelStyle === "solid" ? "solid" : "wireframe";
  const quality = resolveCarQuality(
    typeof settingsValues.system?.graphicsQuality === "string"
      ? settingsValues.system.graphicsQuality
      : import.meta.env.VITE_CAR_QUALITY,
  );

  const section = activeSection(CAR_SECTIONS, showing.id);
  const rail = sectionRail(CAR_SECTIONS, showing.id, t);
  const spec = section?.stage ?? null;
  const Panel = section?.Panel;

  const stageVehicle = useMemo<VehicleState>(
    () => ({
      ...PARKED_VEHICLE,
      open: car.open,
      lights: car.lights,
      pedals: { ...PARKED_VEHICLE.pedals, brake: car.brake },
      reverseGear: car.reverseGear,
      steeringAngleDeg: car.steeringAngleDeg,
      speedKmh: car.moving ? 1 : 0,
    }),
    [car],
  );

  // A fresh `showing` (any tap on the rail, even on the section already up) is a fresh target, and
  // a fresh target flies the camera: tapping the current section is how a turned car goes back.
  const target = useMemo(() => (spec ? stageTarget(spec, showing.view) : null), [spec, showing]);
  const scene = useMemo(() => {
    const own = vehicleScene(stageVehicle);
    return { ...own, open: shownOpen(own.open, spec?.open ?? []) };
  }, [stageVehicle, spec]);
  const issues = useMemo(() => vehicleIssues(stageVehicle), [stageVehicle]);
  const problems = useMemo(() => issueParts(issues), [issues]);

  const select = useCallback((id: string) => setShowing({ id, view: null }), []);
  const setView = useCallback(
    (view: StageView | null) => setShowing((current) => ({ ...current, view })),
    [],
  );

  // What counts: something open while the car moves, and maintenance that is overdue. Counted, shown
  // (red parts on the model, red lines in Maintenance), never listed here.
  const summary = vehicleProblemSummary(issues, overdueCount(maintenance.list));
  const status = t(summary.key, { count: summary.count });

  return (
    <div className="flex h-full w-full items-stretch gap-8">
      <CarRail label={t("car.title")} status={status} alert={summary.hasProblems} items={rail} onSelect={select} />

      <div className="relative h-full min-w-0 flex-1">
        <div className={cn("absolute inset-0", !spec && "hidden")} style={STAGE_FADE}>
          <CarStage
            target={target}
            scene={scene}
            problems={problems}
            quality={quality}
            renderStyle={renderStyle}
            paused={!spec}
            label={t("car.stageAlt")}
            className="h-full w-full"
            fallback={<img src={carWireframe} alt={t("car.wireframeAlt")} className="h-full w-full object-contain" />}
          />
        </div>

        {section && Panel && (
          <motion.div
            key={section.id}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.3 }}
            className={cn(
              "absolute inset-y-0 min-w-0",
              !spec ? "inset-x-0" : section.panelSide === "right" ? "right-0 w-1/2" : "left-0 w-1/2",
            )}
          >
            <Panel vehicle={getVehicle()} maintenance={maintenance} setView={setView} />
          </motion.div>
        )}
      </div>
    </div>
  );
}
