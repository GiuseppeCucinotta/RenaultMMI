import { Pager, type PagerPage } from "@/components/ui/pager";
import { useTelemetryRecorder } from "@/hooks/useTelemetryHistory";
import { useI18n, type TranslationKey } from "@/i18n";
import { NO_READING, vehicleReadouts, type ReadoutId } from "@/lib/car/vehicle";
import { cn } from "@/lib/utils";

import { ElectricalLoadsPage } from "../telemetry/ElectricalLoadsPage";
import { SportDisplaysPage } from "../telemetry/SportDisplaysPage";
import { ThermalHistoryPage } from "../telemetry/ThermalHistoryPage";
import type { CarPanelProps } from "../types";

const READOUT_LABEL: Record<ReadoutId, TranslationKey> = {
  rpm: "car.telemetry.rpm",
  speed: "car.telemetry.speed",
  engineLoad: "car.telemetry.engineLoad",
  coolantTemp: "car.telemetry.coolantTemp",
  intakeTemp: "car.telemetry.intakeTemp",
  battery: "car.telemetry.battery",
};

/**
 * The car's live telemetry, paged across four views:
 * 1. Primary live readouts (RPM, speed, load, coolant, intake, battery)
 * 2. BMW M-inspired Sport Displays (kW & Nm, computed only while open)
 * 3. Live 60s sparklines + Thermal & Engine Health (1 Hz decoupled ring buffer)
 * 4. Electrical loads / EcoMeter (evaluated on demand while open)
 */
export function TelemetryPanel({ vehicle }: CarPanelProps) {
  const { t } = useI18n();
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
  ];

  return <Pager ariaLabel={t("car.telemetry.pagesLabel")} loop pages={pages} />;
}
