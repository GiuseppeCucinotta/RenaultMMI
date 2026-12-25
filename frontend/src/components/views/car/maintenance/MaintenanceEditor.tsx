import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft } from "lucide-react";

import { useI18n } from "@/i18n";
import {
  formatDate, shiftDate, shiftNumber, startValue,
  type DateUnit, type MaintenanceChange, type MaintenanceEntry, type MaintenancePatch, type NumberField,
} from "@/lib/car/maintenance";
import { cn } from "@/lib/utils";

import { Field, Stepper } from "./Stepper";
import { amountText, dueText, KIND_LABEL, kmText, STATUS_TONE } from "./wording";

/** A change is sent this long after the last step, so holding a button is one request, not fifty. */
const SAVE_AFTER_MS = 450;
const CONFIRM_FOR_MS = 3000;

export interface MaintenanceEditorProps {
  entry: MaintenanceEntry;
  today: string;
  odometerKm: number | null;
  change: (change: MaintenanceChange) => Promise<boolean>;
  onBack: () => void;
}

/**
 * One item, open: when it is due (a date, an odometer reading, or both), how often it comes round,
 * "Done" — which works out the next one — and "Remove". No keyboard: everything is stepped.
 */
export function MaintenanceEditor({ entry, today, odometerKm, change, onBack }: MaintenanceEditorProps) {
  const { t, locale } = useI18n();
  // What has been stepped and not saved yet, on top of what the service last said.
  const [draft, setDraft] = useState<MaintenancePatch>({});
  const pending = useRef<MaintenancePatch>({});
  pending.current = draft;
  const [confirming, setConfirming] = useState(false);

  const save = useCallback(async () => {
    const sent = pending.current;
    if (Object.keys(sent).length === 0) return;
    await change({ action: "update", id: entry.id, ...sent });
    setDraft((current) => (current === sent ? {} : current));     // refused or not, show what is stored again
  }, [change, entry.id]);

  useEffect(() => {
    if (Object.keys(draft).length === 0) return;
    const timer = window.setTimeout(() => void save(), SAVE_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [draft, save]);

  // Leaving with something still unsent sends it.
  useEffect(() => () => {
    if (Object.keys(pending.current).length > 0) void change({ action: "update", id: entry.id, ...pending.current });
  }, [change, entry.id]);

  useEffect(() => {
    if (!confirming) return;
    const timer = window.setTimeout(() => setConfirming(false), CONFIRM_FOR_MS);
    return () => window.clearTimeout(timer);
  }, [confirming]);

  const now = { ...entry, ...draft };
  const edit = (patch: MaintenancePatch) => setDraft((current) => ({ ...current, ...patch }));
  const stepDate = (unit: DateUnit, steps: number) => now.dueDate !== null && edit({ dueDate: shiftDate(now.dueDate, unit, steps) });
  const stepNumber = (field: NumberField, steps: number) => {
    const value = now[field];
    if (value !== null) edit({ [field]: shiftNumber(field, value, steps) });
  };
  const start = (field: "dueDate" | NumberField) => edit({ [field]: startValue(field, now, today, odometerKm) });

  const less = t("car.maintenance.editor.less");
  const more = t("car.maintenance.editor.more");
  const fieldLabels = { set: t("car.maintenance.editor.set"), clear: t("car.maintenance.editor.clear") };
  const [year, month, day] = (now.dueDate ?? today).split("-").map(Number);
  const monthName = new Intl.DateTimeFormat(locale, { month: "short", timeZone: "UTC" }).format(new Date(Date.UTC(year, month - 1, 1)));
  const unsaved = Object.keys(draft).length > 0;
  const lastDone = entry.lastDoneDate === null
    ? null
    : [formatDate(entry.lastDoneDate, locale), entry.lastDoneKm === null ? null : kmText(entry.lastDoneKm, t, locale)].filter(Boolean).join(" · ");

  return (
    <div className="flex h-full flex-col">
      <header className="flex h-14 shrink-0 items-center gap-3">
        <button
          type="button"
          aria-label={t("car.maintenance.editor.back")}
          onClick={onBack}
          className="-ml-2 flex h-11 w-11 items-center justify-center rounded-full text-warm-100/60 transition-colors hover:text-warm-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80"
        >
          <ChevronLeft className="h-7 w-7" strokeWidth={2} />
        </button>
        <h2 className="truncate text-3xl tracking-wide text-warm-50">{t(KIND_LABEL[entry.kind])}</h2>
        <span className={cn("ml-auto text-xl whitespace-nowrap transition-opacity", STATUS_TONE[entry.status], unsaved && "opacity-0")}>
          {dueText(entry, t, locale)}
        </span>
      </header>

      <div className="flex min-h-0 flex-1 flex-col justify-center gap-3">
        <section>
          <h3 className="text-sm uppercase tracking-[0.2em] text-warm-100/50">{t("car.maintenance.editor.due")}</h3>
          <Field on={now.dueDate !== null} labels={fieldLabels} onSet={() => start("dueDate")} onClear={() => edit({ dueDate: null })}>
            <Stepper value={String(day)} width="w-9" labels={{ less, more }} onStep={(steps) => stepDate("day", steps)} />
            <Stepper value={monthName} width="w-14" labels={{ less, more }} onStep={(steps) => stepDate("month", steps)} />
            <Stepper value={String(year)} width="w-16" labels={{ less, more }} onStep={(steps) => stepDate("year", steps)} />
          </Field>
          <Field on={now.dueKm !== null} labels={fieldLabels} onSet={() => start("dueKm")} onClear={() => edit({ dueKm: null })}>
            <Stepper
              value={now.dueKm === null ? "" : kmText(now.dueKm, t, locale)}
              width="w-36"
              labels={{ less, more }}
              onStep={(steps) => stepNumber("dueKm", steps)}
            />
          </Field>
        </section>

        <section>
          <h3 className="text-sm uppercase tracking-[0.2em] text-warm-100/50">{t("car.maintenance.editor.repeat")}</h3>
          <div className="flex items-center gap-8">
            <Field on={now.repeatMonths !== null} labels={fieldLabels} onSet={() => start("repeatMonths")} onClear={() => edit({ repeatMonths: null })}>
              <Stepper
                value={now.repeatMonths === null ? "" : amountText("month", now.repeatMonths, t)}
                width="w-32"
                labels={{ less, more }}
                onStep={(steps) => stepNumber("repeatMonths", steps)}
              />
            </Field>
            <Field on={now.repeatKm !== null} labels={fieldLabels} onSet={() => start("repeatKm")} onClear={() => edit({ repeatKm: null })}>
              <Stepper
                value={now.repeatKm === null ? "" : kmText(now.repeatKm, t, locale)}
                width="w-32"
                labels={{ less, more }}
                onStep={(steps) => stepNumber("repeatKm", steps)}
              />
            </Field>
          </div>
        </section>
      </div>

      <footer className="flex h-14 shrink-0 items-center gap-6">
        <button
          type="button"
          onClick={() => void save().then(() => change({ action: "done", id: entry.id }))}
          className="rounded-full bg-warm-500 px-7 py-2 text-xl font-medium text-black transition-colors hover:bg-warm-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-200"
        >
          {t("car.maintenance.editor.done")}
        </button>
        {lastDone && <span className="truncate text-base text-warm-100/40">{t("car.maintenance.editor.lastDone", { when: lastDone })}</span>}
        <button
          type="button"
          onClick={() => {
            if (!confirming) return setConfirming(true);
            pending.current = {};
            setDraft({});
            void change({ action: "remove", id: entry.id }).then((removed) => removed && onBack());
          }}
          className={cn(
            "ml-auto rounded-full px-4 py-2 text-xl transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80",
            confirming ? "text-red-400" : "text-warm-100/50 hover:text-warm-100",
          )}
        >
          {t(confirming ? "car.maintenance.editor.confirmRemove" : "car.maintenance.editor.remove")}
        </button>
      </footer>
    </div>
  );
}
