import { useCallback, useMemo, useState } from "react";
import { AnimatePresence, motion, useReducedMotion, type Target } from "framer-motion";

import { useSettingsContext } from "@/context/settings";
import { useSettingsNavigation } from "@/hooks/useSettingsNavigation";
import { planCategories } from "@/lib/settings-layout";
import {
  getSettingsPanelVariants,
  getSettingsTransitionDirection,
  getSettingsTransitionDuration,
  SETTINGS_TRANSITION_TOKENS,
  type SettingsTransitionDirection,
} from "@/lib/settings-transitions";
import { useI18n, type TranslationKey } from "@/i18n";
import type { FieldValue, SettingsCategoryId } from "@/types/settings";
import { CategoryArtworkSlot } from "./CategoryArtworkSlot";
import { CategoryRail } from "./CategoryRail";
import { SettingsPanel } from "./SettingsPanel";

/**
 * The Settings app: rail | controls | the category's model.
 *
 * This component contains no settings content. It reads the schema through the
 * context, hands it to the pure planner and renders the result, so a new setting
 * (or a whole new macrocategory) appears here with no change to this file.
 */
export function SettingsView() {
  const { t } = useI18n();
  const { categories, values, activeCategoryId, selectCategory, setValue } = useSettingsContext();
  const { containerRef } = useSettingsNavigation();
  const reducedMotion = Boolean(useReducedMotion());
  const [transitionDirection, setTransitionDirection] = useState<SettingsTransitionDirection>(0);

  const plan = useMemo(
    () =>
      planCategories(categories, activeCategoryId, values, (key) =>
        t(key as TranslationKey),
      ),
    [categories, activeCategoryId, values, t],
  );

  const railIds = useMemo(() => plan.rail.map((item) => item.id), [plan.rail]);
  const activePlanId = plan.active?.id ?? null;

  const panelVariants = useMemo(() => {
    const raw = getSettingsPanelVariants(reducedMotion);
    return {
      enter: (direction: SettingsTransitionDirection) => raw.enter(direction) as Target,
      center: raw.center as Target,
      exit: (direction: SettingsTransitionDirection) => raw.exit(direction) as Target,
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
      setTransitionDirection(
        getSettingsTransitionDirection(railIds, activePlanId, categoryId),
      );
      selectCategory(categoryId);
    },
    [railIds, activePlanId, selectCategory],
  );

  return (
    <div ref={containerRef} className="flex h-full w-full items-start gap-8">
      <CategoryRail title={plan.title} items={plan.rail} onSelect={handleSelect} />
      {plan.active ? (
        <section className="flex min-h-0 min-w-0 flex-1 self-stretch">
          {!plan.active.empty && (
            <span aria-hidden="true" className="w-px shrink-0 self-stretch bg-white/10" />
          )}
          <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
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
                className="flex min-h-0 min-w-0 flex-1"
              >
                <SettingsPanel
                  category={plan.active}
                  onFieldChange={handleFieldChange}
                  emptyLabel={t("settings.empty")}
                />
              </motion.div>
            </AnimatePresence>
          </div>
        </section>
      ) : (
        <div className="flex min-w-0 flex-1 items-center justify-center self-stretch">
          <p className="text-base text-warm-100/40">{t("settings.unavailable")}</p>
        </div>
      )}
      <div className="flex h-full items-center">
        <CategoryArtworkSlot label={t("settings.placeholder")} model={plan.active?.artwork} />
      </div>
    </div>
  );
}
