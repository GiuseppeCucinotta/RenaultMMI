/**
 * Pure transition rules for switching between categories inside SettingsView.
 *
 * Mirrors `view-transitions.ts`: GPU-accelerated properties only (`opacity`,
 * `y`, `scale`), direction derived from the rail order, and a fast
 * opacity-only crossfade under reduced motion.
 */

export type SettingsTransitionDirection = -1 | 0 | 1;

export interface SettingsPanelMotion {
  opacity: number;
  y: number;
}

export interface SettingsPanelVariants {
  enter: (direction: SettingsTransitionDirection) => SettingsPanelMotion;
  center: SettingsPanelMotion;
  exit: (direction: SettingsTransitionDirection) => SettingsPanelMotion;
}

export interface SettingsArtworkMotion {
  opacity: number;
  scale: number;
}

export interface SettingsArtworkVariants {
  enter: SettingsArtworkMotion;
  center: SettingsArtworkMotion;
  exit: SettingsArtworkMotion;
}

export interface SettingsSubpageMotion {
  opacity: number;
  x: number;
}

export interface SettingsSubpageVariants {
  enter: SettingsSubpageMotion;
  center: SettingsSubpageMotion;
  exit: SettingsSubpageMotion;
}

export interface SettingsBaseDeckMotion {
  opacity: number;
  x: number;
  scale: number;
}

export interface SettingsBaseDeckVariants {
  active: SettingsBaseDeckMotion;
  receded: SettingsBaseDeckMotion;
}

export const SETTINGS_TRANSITION_TOKENS = {
  duration: 0.18,
  subpageDuration: 0.24,
  reducedDuration: 0.1,
  yOffset: 20,
  subpageXOffset: 56,
  baseRecedeX: -36,
  baseRecedeScale: 0.985,
  artworkScale: 0.96,
  ease: [0.22, 1, 0.36, 1] as [number, number, number, number],
};

/**
 * Computes vertical travel direction from the rail order:
 * `1` when moving down the rail, `-1` when moving up, `0` otherwise.
 */
export function getSettingsTransitionDirection(
  railIds: readonly string[],
  fromId: string | null,
  toId: string | null,
): SettingsTransitionDirection {
  if (!fromId || !toId || fromId === toId) return 0;
  const fromIndex = railIds.indexOf(fromId);
  const toIndex = railIds.indexOf(toId);
  if (fromIndex === -1 || toIndex === -1) return 0;
  return toIndex > fromIndex ? 1 : -1;
}

export function getSettingsTransitionDuration(reducedMotion: boolean): number {
  return reducedMotion
    ? SETTINGS_TRANSITION_TOKENS.reducedDuration
    : SETTINGS_TRANSITION_TOKENS.duration;
}

export function getSubpageTransitionDuration(reducedMotion: boolean): number {
  return reducedMotion
    ? SETTINGS_TRANSITION_TOKENS.reducedDuration
    : SETTINGS_TRANSITION_TOKENS.subpageDuration;
}

export function getSettingsPanelVariants(reducedMotion: boolean): SettingsPanelVariants {
  if (reducedMotion) {
    const crossfade: SettingsPanelMotion = { opacity: 0, y: 0 };
    return {
      enter: () => crossfade,
      center: { opacity: 1, y: 0 },
      exit: () => crossfade,
    };
  }

  return {
    enter: (direction) => ({
      opacity: 0,
      y: direction * SETTINGS_TRANSITION_TOKENS.yOffset,
    }),
    center: { opacity: 1, y: 0 },
    exit: (direction) => ({
      opacity: 0,
      y: -direction * SETTINGS_TRANSITION_TOKENS.yOffset,
    }),
  };
}

export function getSettingsArtworkVariants(reducedMotion: boolean): SettingsArtworkVariants {
  if (reducedMotion) {
    return {
      enter: { opacity: 0, scale: 1 },
      center: { opacity: 1, scale: 1 },
      exit: { opacity: 0, scale: 1 },
    };
  }

  return {
    enter: { opacity: 0, scale: SETTINGS_TRANSITION_TOKENS.artworkScale },
    center: { opacity: 1, scale: 1 },
    exit: { opacity: 0, scale: SETTINGS_TRANSITION_TOKENS.artworkScale },
  };
}

export function getSubpageTransitionVariants(reducedMotion: boolean): SettingsSubpageVariants {
  if (reducedMotion) {
    return {
      enter: { opacity: 0, x: 0 },
      center: { opacity: 1, x: 0 },
      exit: { opacity: 0, x: 0 },
    };
  }

  return {
    enter: { opacity: 0, x: SETTINGS_TRANSITION_TOKENS.subpageXOffset },
    center: { opacity: 1, x: 0 },
    exit: { opacity: 0, x: SETTINGS_TRANSITION_TOKENS.subpageXOffset },
  };
}

/**
 * Motion states for the underlying category+artwork deck while a subpage slides
 * over it. Uses GPU-composited `transform` and `opacity` only (zero width/layout
 * reflow) so the transition stays smooth on Raspberry Pi 5.
 */
export function getBaseDeckVariants(reducedMotion: boolean): SettingsBaseDeckVariants {
  if (reducedMotion) {
    return {
      active: { opacity: 1, x: 0, scale: 1 },
      receded: { opacity: 0, x: 0, scale: 1 },
    };
  }

  return {
    active: { opacity: 1, x: 0, scale: 1 },
    receded: {
      opacity: 0,
      x: SETTINGS_TRANSITION_TOKENS.baseRecedeX,
      scale: SETTINGS_TRANSITION_TOKENS.baseRecedeScale,
    },
  };
}
