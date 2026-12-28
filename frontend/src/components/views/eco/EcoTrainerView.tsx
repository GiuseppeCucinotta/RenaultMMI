import { useCallback, useEffect, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { ChevronRight } from "lucide-react";

import { SectionRail, type SectionRailItem } from "@/components/ui/section-rail";
import { useEcoTrainer } from "@/hooks/useEcoTrainer";
import { useI18n } from "@/i18n";
import { isTripDataLoading } from "@/lib/trip-view";
import type { EcoCoachScope, EcoSection } from "@/types/eco";
import { TripLoadingPanel } from "../TripLoadingPanel";
import { EcoChartsPanel } from "./EcoChartsPanel";
import { EcoCoachPanel } from "./EcoCoachPanel";
import { EcoSessionPanel } from "./EcoSessionPanel";
import { EcoTripPanel } from "./EcoTripPanel";

export interface EcoTrainerViewProps {
  /** Optional trip id to focus immediately (when jumping from TripHistory). */
  initialTripId?: number | null;
  onOpenHistory?: () => void;
  onOpenComputer?: () => void;
}

const SECTION_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];

/**
 * EcoTrainer² full-screen app.
 *
 * Uses the shared Instrument-Cluster `SectionRail` + stage layout:
 *  - Sessione: live / most-recent single drive score, cut-off km, 4 pillars & session timeline
 *  - Viaggio: full-trip & period EcoScore dashboard with multi-leg session comparison
 *  - Analisi: ranked consumption impact drivers + actionable fuel-saving tips
 */
export function EcoTrainerView({
  initialTripId = null,
  onOpenHistory,
  onOpenComputer,
}: EcoTrainerViewProps) {
  const { t } = useI18n();
  const reducedMotion = Boolean(useReducedMotion());
  const [section, setSection] = useState<EcoSection>(initialTripId !== null ? "trip" : "session");
  const [coachScope, setCoachScope] = useState<EcoCoachScope>(
    initialTripId !== null ? "trip" : "session",
  );

  const {
    mode,
    isInitialLoading,
    preset,
    selectPreset,
    session,
    overview,
    selectedTripId,
    selectTrip,
    tripReport,
    loadingTrip,
    consumptionUnit,
    liveSnapshot,
    error,
  } = useEcoTrainer(initialTripId);

  // Switch straight to the Trip tab if a specific tripId is pushed from TripHistory.
  useEffect(() => {
    if (initialTripId !== null) {
      setSection("trip");
      setCoachScope("trip");
    }
  }, [initialTripId]);

  const loading = isTripDataLoading(mode, isInitialLoading);

  const openCoachForSession = useCallback(() => {
    setCoachScope("session");
    setSection("coach");
  }, []);

  const openCoachForTrip = useCallback(() => {
    setCoachScope("trip");
    setSection("coach");
  }, []);

  const openTripFromChart = useCallback(
    (tripId: number) => {
      selectTrip(tripId);
      setSection("trip");
    },
    [selectTrip],
  );

  const railItems: SectionRailItem[] = [
    {
      id: "session",
      label: t("eco.section.session"),
      active: section === "session",
    },
    {
      id: "trip",
      label: t("eco.section.trip"),
      active: section === "trip",
    },
    {
      id: "charts",
      label: t("eco.section.charts"),
      active: section === "charts",
    },
    {
      id: "coach",
      label: t("eco.section.coach"),
      active: section === "coach",
    },
  ];

  const subtitle = t("eco.subtitle");

  const sectionInitial = reducedMotion ? { opacity: 0 } : { opacity: 0, y: 10 };
  const sectionAnimate = reducedMotion ? { opacity: 1 } : { opacity: 1, y: 0 };
  const sectionExit = reducedMotion ? { opacity: 0 } : { opacity: 0, y: -10 };
  const sectionTransition = {
    duration: reducedMotion ? 0.1 : 0.2,
    ease: SECTION_EASE,
  };

  return (
    <div className="flex h-full w-full items-stretch gap-8" data-testid="eco-trainer">
      <SectionRail
        title={t("eco.title")}
        subtitle={subtitle}
        items={railItems}
        onSelect={(id) => setSection(id as EcoSection)}
        footer={
          onOpenHistory || onOpenComputer ? (
            <div className="flex flex-col gap-1">
              {onOpenHistory ? (
                <button
                  type="button"
                  onClick={onOpenHistory}
                  className="group -mx-2 flex items-center gap-1.5 rounded-md px-2 py-1 text-base tracking-wide text-warm-100/55 transition-colors hover:text-warm-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80"
                >
                  <span>{t("trip.computer.openHistory")}</span>
                  <ChevronRight
                    className="h-4 w-4 transition-transform duration-200 group-hover:translate-x-0.5"
                    strokeWidth={2}
                  />
                </button>
              ) : null}
              {onOpenComputer ? (
                <button
                  type="button"
                  onClick={onOpenComputer}
                  className="group -mx-2 flex items-center gap-1.5 rounded-md px-2 py-1 text-sm tracking-wide text-warm-100/40 transition-colors hover:text-warm-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warm-500/80"
                >
                  <span>{t("trip.history.openComputer")}</span>
                  <ChevronRight
                    className="h-3.5 w-3.5 transition-transform duration-200 group-hover:translate-x-0.5"
                    strokeWidth={2}
                  />
                </button>
              ) : null}
            </div>
          ) : undefined
        }
      />

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {error ? (
          <p className="mb-2 shrink-0 text-xs text-amber-400/85" role="status">
            {error}
          </p>
        ) : null}

        {loading ? (
          <TripLoadingPanel />
        ) : (
          <AnimatePresence mode="wait" initial={false}>
            {section === "session" ? (
              <motion.div
                key="session"
                initial={sectionInitial}
                animate={sectionAnimate}
                exit={sectionExit}
                transition={sectionTransition}
                className="flex h-full min-h-0 flex-1 flex-col"
              >
                <EcoSessionPanel
                  session={session}
                  liveSnapshot={liveSnapshot}
                  consumptionUnit={consumptionUnit}
                  onOpenCoach={openCoachForSession}
                />
              </motion.div>
            ) : section === "trip" ? (
              <motion.div
                key="trip"
                initial={sectionInitial}
                animate={sectionAnimate}
                exit={sectionExit}
                transition={sectionTransition}
                className="flex h-full min-h-0 flex-1 flex-col"
              >
                <EcoTripPanel
                  overview={overview}
                  preset={preset}
                  onSelectPreset={selectPreset}
                  selectedTripId={selectedTripId}
                  onSelectTrip={selectTrip}
                  tripReport={tripReport}
                  loadingTrip={loadingTrip}
                  consumptionUnit={consumptionUnit}
                  onOpenCoach={openCoachForTrip}
                  onOpenHistory={onOpenHistory}
                />
              </motion.div>
            ) : section === "charts" ? (
              <motion.div
                key="charts"
                initial={sectionInitial}
                animate={sectionAnimate}
                exit={sectionExit}
                transition={sectionTransition}
                className="flex h-full min-h-0 flex-1 flex-col"
              >
                <EcoChartsPanel
                  session={session}
                  tripReport={tripReport}
                  overview={overview}
                  preset={preset}
                  onSelectPreset={selectPreset}
                  consumptionUnit={consumptionUnit}
                  onSelectTrip={openTripFromChart}
                />
              </motion.div>
            ) : (
              <motion.div
                key="coach"
                initial={sectionInitial}
                animate={sectionAnimate}
                exit={sectionExit}
                transition={sectionTransition}
                className="flex h-full min-h-0 flex-1 flex-col"
              >
                <EcoCoachPanel
                  scope={coachScope}
                  onSelectScope={setCoachScope}
                  session={session}
                  tripReport={tripReport}
                  overview={overview}
                />
              </motion.div>
            )}
          </AnimatePresence>
        )}
      </div>
    </div>
  );
}
