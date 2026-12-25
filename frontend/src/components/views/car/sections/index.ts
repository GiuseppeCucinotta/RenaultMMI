import type { CameraPose } from "@/lib/wireframe/camera";

import type { CarSection } from "../types";
import { DiagnosticsPanel } from "./DiagnosticsPanel";
import { MaintenancePanel } from "./MaintenancePanel";
import { TelemetryPanel } from "./TelemetryPanel";

/** The whole car, low and from the front three-quarters, as large as the wide stage lets it be. */
const OVERVIEW_VIEW: CameraPose = { position: [3.7, 1.25, 2.28], target: [0, 0.7, 0] };
/** Front three-quarters beside the telemetry panel: unclipped vertically, fading past the right edge. */
const TELEMETRY_VIEW: CameraPose = { position: [3.85, 0.86, 2.7], target: [-1.58, 0.67, 2.25] };
/** Over the bonnet, the car on the right half of the stage. */
const MAINTENANCE_VIEW: CameraPose = { position: [0.20, 2.65, 4.33], target: [-1.04, 0.97, 2.18] };

/**
 * Every section of the Car app, in the order the rail lists them.
 *
 * `stage` is how the section wants the car shown: `view` is a subject of the model (`{ subject }`),
 * a stock view (`{ preset }`) or any camera pose (`{ pose }`); `highlight` the parts to make stand
 * out; `still` a composed picture a finger must not turn. `null` means no car: the panel takes the
 * whole screen. `Panel` is what the section draws, over the half of the stage `panelSide` names
 * (left unless said otherwise) — the car has the whole stage, so the view is what puts it beside
 * the panel. Without a `Panel` the section is the car alone.
 *
 * Adding a section is a panel in this folder, an entry here and its name in the two locale files.
 * The shell (`CarView`) is not touched.
 */
export const CAR_SECTIONS: readonly CarSection[] = [
  // the car alone: what is open and what is lit shows on the model, the status line says the rest
  { id: "overview", labelKey: "car.section.overview", stage: { view: { pose: OVERVIEW_VIEW }, highlight: [] } },
  // live readings on the left, half the nose on the right
  { id: "telemetry", labelKey: "car.section.telemetry", stage: { view: { pose: TELEMETRY_VIEW }, highlight: [], still: true }, Panel: TelemetryPanel },
  // services and deadlines, beside the open engine bay: the section holds the bonnet up whatever the car reports
  { id: "maintenance", labelKey: "car.section.maintenance", stage: { view: { pose: MAINTENANCE_VIEW }, highlight: [], open: ["bonnet"], still: true }, Panel: MaintenancePanel },
  // no car at all. Empty until the OBD work starts
  { id: "diagnostics", labelKey: "car.section.diagnostics", stage: null, Panel: DiagnosticsPanel },
];
