import { useCallback, useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion, useReducedMotion, type Target } from "framer-motion";

import { useSettingsContext } from "@/context/settings";
import { useSettingsNavigation } from "@/hooks/useSettingsNavigation";
import { planCategories } from "@/lib/settings-layout";
import {
  getBaseDeckVariants,
  getSettingsPanelVariants,
  getSettingsTransitionDirection,
  getSettingsTransitionDuration,
  getSubpageTransitionDuration,
  getSubpageTransitionVariants,
  SETTINGS_TRANSITION_TOKENS,
  type SettingsTransitionDirection,
} from "@/lib/settings-transitions";
import { useI18n, type TranslationKey } from "@/i18n";
import { cn } from "@/lib/utils";
import type { FieldValue, SettingsCategoryId } from "@/types/settings";
import { CategoryArtworkSlot } from "./CategoryArtworkSlot";
import { CategoryRail } from "./CategoryRail";
import { SettingsPanel } from "./SettingsPanel";
import "./subpages/register-all";
import { getSettingsSubpage } from "./subpages/registry";
import { SubpageHost } from "./subpages/SubpageHost";

interface ActiveSubpage {
  id: string;
  title: string;
}

/**
 * The Settings app: rail | layered stage (category list + 3D model, or BMW NBT Evo slide-over subpage).
 *
 * Uses a two-layer GPU-composited deck (`transform` + `opacity` only, zero layout reflow):
 * opening a subpage smoothly glides the fixed-width base layer (controls + 3D artwork) slightly left
 * and pauses the WebGL loop while the subpage slides in simultaneously from the right. Returning
 * restores the exact scroll position and warm WebGL context with zero flicker or layout jump.
 */
export function SettingsView() {
  const { t } = useI18n();
  const { categories, values, activeCategoryId, selectCategory, setValue } = useSettingsContext();
  const { containerRef } = useSettingsNavigation();
  const reducedMotion = Boolean(useReducedMotion());
  const [transitionDirection, setTransitionDirection] = useState<SettingsTransitionDirection>(0);
  const [scrollArtwork, setScrollArtwork] = useState<string | undefined>(undefined);
  const [activeSubpage, setActiveSubpage] = useState<ActiveSubpage | null>(null);

  const plan = useMemo(
    () =>
      planCategories(categories, activeCategoryId, values, (key) =>
        t(key as TranslationKey),
      ),
    [categories, activeCategoryId, values, t],
  );

  const railIds = useMemo(() => plan.rail.map((item) => item.id), [plan.rail]);
  const activePlanId = plan.active?.id ?? null;

  useEffect(() => {
    setActiveSubpage(null);
    setScrollArtwork(undefined);
  }, [activePlanId]);

  const panelVariants = useMemo(() => {
    const raw = getSettingsPanelVariants(reducedMotion);
    return {
      enter: (direction: SettingsTransitionDirection) => raw.enter(direction) as Target,
      center: raw.center as Target,
      exit: (direction: SettingsTransitionDirection) => raw.exit(direction) as Target,
    };
  }, [reducedMotion]);

  const subpageVariants = useMemo(() => {
    const raw = getSubpageTransitionVariants(reducedMotion);
    return {
      enter: raw.enter as Target,
      center: raw.center as Target,
      exit: raw.exit as Target,
    };
  }, [reducedMotion]);

  const baseDeckVariants = useMemo(() => {
    const raw = getBaseDeckVariants(reducedMotion);
    return {
      active: raw.active as Target,
      receded: raw.receded as Target,
    };
  }, [reducedMotion]);

  const handleFieldChange = useCallback(
    (fieldId: string, value: FieldValue) => {
      if (!activePlanId) return;
      void setValue(activePlanId, fieldId, value);
    },
    [activePlanId, setValue],
  );

  const handleSelect = useCallback(
    (categoryId: SettingsCategoryId) => {
      setActiveSubpage(null);
      setScrollArtwork(undefined);
      setTransitionDirection(
        getSettingsTransitionDirection(railIds, activePlanId, categoryId),
      );
      selectCategory(categoryId);
    },
    [railIds, activePlanId, selectCategory],
  );

  const handleOpenSubpage = useCallback((subpageId: string, label: string) => {
    setActiveSubpage({ id: subpageId, title: label });
  }, []);

  const handleCloseSubpage = useCallback(() => {
    setActiveSubpage(null);
  }, []);

  const activeSubpageEntry = activeSubpage ? getSettingsSubpage(activeSubpage.id) : undefined;
  const isWideSubpage =
    activeSubpage !== null && (activeSubpageEntry?.layout ?? "wide") === "wide";
  const isPanelSubpage = activeSubpage !== null && !isWideSubpage;
  const showDivider = Boolean(plan.active && (!plan.active.empty || activeSubpage !== null));
  const initialCategoryArtwork =
    plan.active?.groups.find((group) => group.artwork)?.artwork ?? plan.active?.artwork;
  const resolvedArtwork =
    activeSubpageEntry?.artwork ?? scrollArtwork ?? initialCategoryArtwork;

  const deckTransition = useMemo(
    () => ({
      duration: getSubpageTransitionDuration(reducedMotion),
      ease: SETTINGS_TRANSITION_TOKENS.ease,
    }),
    [reducedMotion],
  );

  return (
    <div ref={containerRef} className="flex h-full w-full items-start gap-8">
      <CategoryRail title={plan.title} items={plan.rail} onSelect={handleSelect} />
      {plan.active ? (
        <section className="flex min-h-0 min-w-0 flex-1 self-stretch">
          {showDivider && (
            <span aria-hidden="true" className="w-px shrink-0 self-stretch bg-white/10" />
          )}

          {/* Fixed-size GPU-composited stage: base deck and subpage deck never change width. */}
          <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
            {/* Base layer: category controls + 3D artwork stay fixed-width and recede smoothly together on wide subpages. */}
            <motion.div
              initial={false}
              animate={isWideSubpage ? "receded" : "active"}
              variants={baseDeckVariants}
              transition={deckTransition}
              style={{ willChange: "transform, opacity" }}
              aria-hidden={isWideSubpage}
              className={cn(
                "flex min-h-0 min-w-0 flex-1 items-start gap-8",
                isWideSubpage && "pointer-events-none",
              )}
            >
              <div className="relative flex h-full min-h-0 min-w-0 flex-1 overflow-hidden">
                <motion.div
                  initial={false}
                  animate={isPanelSubpage ? "receded" : "active"}
                  variants={baseDeckVariants}
                  transition={deckTransition}
                  style={{ willChange: "transform, opacity" }}
                  aria-hidden={isPanelSubpage}
                  className={cn(
                    "flex min-h-0 min-w-0 flex-1",
                    isPanelSubpage && "pointer-events-none",
                  )}
                >
                  <AnimatePresence mode="wait" initial={false} custom={transitionDirection}>
                    <motion.div
                      key={plan.active.id}
                      custom={transitionDirection}
                      initial="enter"
                      animate="center"
                      exit="exit"
                      variants={panelVariants}
                      transition={{
                        duration: getSettingsTransitionDuration(reducedMotion),
                        ease: SETTINGS_TRANSITION_TOKENS.ease,
                      }}
                      style={{ willChange: "transform, opacity" }}
                      className="flex min-h-0 min-w-0 flex-1"
                    >
                      <SettingsPanel
                        category={plan.active}
                        onFieldChange={handleFieldChange}
                        onOpenSubpage={handleOpenSubpage}
                        onActiveArtworkChange={setScrollArtwork}
                        emptyLabel={t("settings.empty")}
                      />
                    </motion.div>
                  </AnimatePresence>
                </motion.div>

                {/* Panel-layout subpage slides over the center column only, leaving the 3D artwork live. */}
                <AnimatePresence initial={false}>
                  {isPanelSubpage && activeSubpage && (
                    <motion.div
                      key={`panel-subpage:${activeSubpage.id}`}
                      initial="enter"
                      animate="center"
                      exit="exit"
                      variants={subpageVariants}
                      transition={deckTransition}
                      style={{ willChange: "transform, opacity" }}
                      className="absolute inset-0 flex min-h-0 min-w-0"
                    >
                      <SubpageHost
                        subpageId={activeSubpage.id}
                        title={activeSubpage.title}
                        onBack={handleCloseSubpage}
                      />
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>

              <div className="flex h-full shrink-0 items-center">
                <CategoryArtworkSlot
                  label={t("settings.placeholder")}
                  model={resolvedArtwork}
                  paused={isWideSubpage}
                />
              </div>
            </motion.div>

            {/* Wide-layout subpage slides smoothly in from the right over the entire stage without reflow. */}
            <AnimatePresence initial={false}>
              {isWideSubpage && activeSubpage && (
                <motion.div
                  key={`wide-subpage:${activeSubpage.id}`}
                  initial="enter"
                  animate="center"
                  exit="exit"
                  variants={subpageVariants}
                  transition={deckTransition}
                  style={{ willChange: "transform, opacity" }}
                  className="absolute inset-0 flex min-h-0 min-w-0"
                >
                  <SubpageHost
                    subpageId={activeSubpage.id}
                    title={activeSubpage.title}
                    onBack={handleCloseSubpage}
                  />
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </section>
      ) : (
        <div className="flex min-w-0 flex-1 items-center justify-center self-stretch">
          <p className="text-base text-warm-100/40">{t("settings.unavailable")}</p>
        </div>
      )}
    </div>
  );
}
