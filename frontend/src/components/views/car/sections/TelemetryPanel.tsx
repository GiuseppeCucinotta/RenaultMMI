import { Pager, type PagerPage } from "@/components/ui/pager";
import { useTelemetryRecorder } from "@/hooks/useTelemetryHistory";
import { useVehicle } from "@/hooks/useVehicle";
import { useI18n, type TranslationKey } from "@/i18n";
import { NO_READING, vehicleReadouts, type ReadoutId } from "@/lib/car/vehicle";
import { cn } from "@/lib/utils";

import { DynamicsPage } from "../telemetry/DynamicsPage";
import { ElectricalLoadsPage } from "../telemetry/ElectricalLoadsPage";
import { SportDisplaysPage } from "../telemetry/SportDisplaysPage";
import { ThermalHistoryPage } from "../telemetry/ThermalHistoryPage";

const READOUT_LABEL: Record<ReadoutId, TranslationKey> = {
  rpm: "car.telemetry.rpm",
  speed: "car.telemetry.speed",
  engineLoad: "car.telemetry.engineLoad",
  coolantTemp: "car.telemetry.coolantTemp",
  intakeTemp: "car.telemetry.intakeTemp",
  battery: "car.telemetry.battery",
};

/**
 * The car's live telemetry, paged across five views:
 * 1. Primary live readouts (RPM, speed, load, coolant, intake, battery)
 * 2. BMW M / F10 6WB-inspired Sport Displays (kW & Nm from CAN fuel flow / OBD load / throttle)
 * 3. Live 60s sparklines + Thermal & Engine Health (coolant, outside temp, intake, battery/alt)
 * 4. Electrical loads / EcoMeter (accessories + brake lights vs. live total engine fuel burn)
 * 5. Dynamics & Chassis (steering wheel angle, JR5 estimated gear, 3 pedals, 4 ABS wheel speeds)
 */
export function TelemetryPanel() {
  const { t } = useI18n();
  const vehicle = useVehicle();
  useTelemetryRecorder();
  const readouts = vehicleReadouts(vehicle);

  const pages: PagerPage[] = [
    {
      id: "live",
      label: t("car.telemetry.page.live"),
      content: (
        <dl className="grid h-full grid-cols-3 grid-rows-2 items-center gap-x-10">
          {readouts.map((readout) => (
            <div key={readout.id} className="flex min-w-0 flex-col gap-1">
              <dt className="truncate text-sm uppercase tracking-[0.2em] text-warm-100/50">
                {t(READOUT_LABEL[readout.id])}
              </dt>
              <dd className="flex items-baseline gap-2 whitespace-nowrap">
                <span
                  className={cn(
                    "text-6xl font-light tabular-nums tracking-tight",
                    readout.value === NO_READING ? "text-warm-100/30" : "text-warm-50",
                  )}
                >
                  {readout.value}
                </span>
                <span className="text-xl text-warm-100/50">{readout.unit}</span>
              </dd>
            </div>
          ))}
        </dl>
      ),
    },
    {
      id: "sport",
      label: t("car.telemetry.page.sport"),
      content: <SportDisplaysPage vehicle={vehicle} />,
    },
    {
      id: "thermal",
      label: t("car.telemetry.page.thermal"),
      content: <ThermalHistoryPage vehicle={vehicle} />,
    },
    {
      id: "electrical",
      label: t("car.telemetry.page.electrical"),
      content: <ElectricalLoadsPage vehicle={vehicle} />,
    },
    {
      id: "dynamics",
      label: t("car.telemetry.page.dynamics"),
      content: <DynamicsPage vehicle={vehicle} />,
    },
  ];

  return <Pager ariaLabel={t("car.telemetry.pagesLabel")} loop pages={pages} />;
}
