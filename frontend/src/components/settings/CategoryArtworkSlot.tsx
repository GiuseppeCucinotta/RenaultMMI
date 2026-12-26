import { useMemo } from "react";
import { AnimatePresence, motion, useReducedMotion, type Target } from "framer-motion";

import { ModelStage } from "@/components/wireframe/ModelStage";
import {
  SETTINGS_ARTWORK_PLACEHOLDER,
  SETTINGS_ARTWORK_SIZE,
} from "@/constants/settings";
import {
  getSettingsArtworkVariants,
  getSettingsTransitionDuration,
  SETTINGS_TRANSITION_TOKENS,
} from "@/lib/settings-transitions";

export interface CategoryArtworkSlotProps {
  /** Resolved placeholder text, defaulting to the literal from the design. */
  label?: string;
  /** Id of the model the schema asks for in this slot; none, or one nobody knows, leaves the placeholder. */
  model?: string;
  /** Pause the underlying WebGL loop without unmounting (e.g. while a wide subpage covers it). */
  paused?: boolean;
}

/**
 * Right column: the per-category artwork, a small wireframe model idling in a fixed square.
 *
 * Which model is the schema's choice (`artwork` on the category), never this component's: it only
 * hands the id on. The square is sized from a constant so nothing reflows between categories, and a
 * category without a model (or a browser without WebGL) shows the text placeholder in the same box.
 *
 * Uses `AnimatePresence mode="wait"` so the outgoing WebGL context is disposed before the next
 * model mounts (keeping at most one active WebGL canvas on Pi 5).
 */
export function CategoryArtworkSlot({
  label = SETTINGS_ARTWORK_PLACEHOLDER,
  model,
  paused = false,
}: CategoryArtworkSlotProps) {
  const reducedMotion = Boolean(useReducedMotion());
  const variants = useMemo(() => {
    const raw = getSettingsArtworkVariants(reducedMotion);
    return {
      enter: raw.enter as Target,
      center: raw.center as Target,
      exit: raw.exit as Target,
    };
  }, [reducedMotion]);

  const placeholder = (
    <div
      role="img"
      aria-label={label}
      className="flex h-full w-full items-center justify-center rounded-3xl border border-white/5"
    >
      <span className="text-xl tracking-[0.3em] text-warm-100/30">{label}</span>
    </div>
  );

  return (
    <div
      style={{ width: SETTINGS_ARTWORK_SIZE, height: SETTINGS_ARTWORK_SIZE }}
      className="relative shrink-0 overflow-hidden"
    >
      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={model ?? "__placeholder__"}
          initial="enter"
          animate="center"
          exit="exit"
          variants={variants}
          transition={{
            duration: getSettingsTransitionDuration(reducedMotion),
            ease: SETTINGS_TRANSITION_TOKENS.ease,
          }}
          className="h-full w-full"
        >
          <ModelStage model={model} label={label} paused={paused} fallback={placeholder} className="h-full w-full" />
        </motion.div>
      </AnimatePresence>
    </div>
  );
}
