import type { ComponentType } from "react";

import type { MaintenanceFeed } from "@/hooks/useMaintenance";
import type { TranslationKey } from "@/i18n";
import type { CarSectionMeta, StageView } from "@/lib/car/sections";
import type { VehicleState } from "@/lib/car/vehicle";

/** What the shell hands every section's panel. */
export interface CarPanelProps {
  vehicle: VehicleState;
  /** The maintenance list and the ways to change it (the shell counts its overdue items too). */
  maintenance: MaintenanceFeed;
  /** Move the camera somewhere else while this section is up; `null` goes back to the section's own view. */
  setView: (view: StageView | null) => void;
}

/**
 * One section of the Car app: its name, how it wants the car shown (`stage: null` = no car, the
 * panel takes the whole screen) and the panel it draws. A section with a stage and no panel is
 * the car alone.
 */
export interface CarSection extends CarSectionMeta<TranslationKey> {
  Panel?: ComponentType<CarPanelProps>;
}
