import { useCallback, useMemo, useState } from "react";
import { motion } from "framer-motion";

import carWireframe from "@/assets/modus_wireframe.png";
import { useMaintenance } from "@/hooks/useMaintenance";
import { useVehicle } from "@/hooks/useVehicle";
import { useI18n } from "@/i18n";
import { overdueCount } from "@/lib/car/maintenance";
import { activeSection, sectionRail, shownOpen, stageTarget, type StageView } from "@/lib/car/sections";
import { issueParts, vehicleIssues, vehicleScene } from "@/lib/car/vehicle";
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
  const vehicle = useVehicle();
  const maintenance = useMaintenance();
  const [showing, setShowing] = useState<Showing>({ id: null, view: null });

  const section = activeSection(CAR_SECTIONS, showing.id);
  const rail = sectionRail(CAR_SECTIONS, showing.id, t);
  const spec = section?.stage ?? null;
  const Panel = section?.Panel;

  // A fresh `showing` (any tap on the rail, even on the section already up) is a fresh target, and
  // a fresh target flies the camera: tapping the current section is how a turned car goes back.
  const target = useMemo(() => (spec ? stageTarget(spec, showing.view) : null), [spec, showing]);
  const scene = useMemo(() => {
    const own = vehicleScene(vehicle);
    return { ...own, open: shownOpen(own.open, spec?.open ?? []) };
  }, [vehicle, spec]);
  const issues = useMemo(() => vehicleIssues(vehicle), [vehicle]);
  const problems = useMemo(() => issueParts(issues), [issues]);

  const select = useCallback((id: string) => setShowing({ id, view: null }), []);
  const setView = useCallback(
    (view: StageView | null) => setShowing((current) => ({ ...current, view })),
    [],
  );

  // What counts: something open while the car moves, and maintenance that is overdue. Counted, shown
  // (red parts on the model, red lines in Maintenance), never listed here.
  const count = issues.length + overdueCount(maintenance.list);
  const status =
    count === 0 ? t("car.status.ok") : count === 1 ? t("car.status.problem") : t("car.status.problems", { count });

  return (
    <div className="flex h-full w-full items-stretch gap-8">
      <CarRail label={t("car.title")} status={status} alert={count > 0} items={rail} onSelect={select} />

      <div className="relative h-full min-w-0 flex-1">
        <div className={cn("absolute inset-0", !spec && "hidden")} style={STAGE_FADE}>
          <CarStage
            target={target}
            scene={scene}
            problems={problems}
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
            <Panel vehicle={vehicle} maintenance={maintenance} setView={setView} />
          </motion.div>
        )}
      </div>
    </div>
  );
}
