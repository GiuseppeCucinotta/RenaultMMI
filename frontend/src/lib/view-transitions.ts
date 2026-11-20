import type { NavId } from "@/types/navigation";

export type ViewTransitionDirection = "home-to-app" | "app-to-home" | "neutral";

export interface ViewTransitionMotion {
  opacity: number;
  x: number;
  scale: number;
}

export interface ViewTransitionVariants {
  enter: (direction: ViewTransitionDirection) => ViewTransitionMotion;
  center: ViewTransitionMotion;
  exit: (direction: ViewTransitionDirection) => ViewTransitionMotion;
}

export const VIEW_TRANSITION_TOKENS = {
  duration: 0.24,
  reducedDuration: 0.12,
  xOffset: 72,
  scale: 0.98,
  ease: [0.22, 1, 0.36, 1] as [number, number, number, number],
};

export function getViewTransitionDirection(from: NavId, to: NavId): ViewTransitionDirection | null {
  if (from === to) return null;
  if (from === "home") return "home-to-app";
  if (to === "home") return "app-to-home";
  return "neutral";
}

export function getViewTransitionDuration(reducedMotion: boolean): number {
  return reducedMotion ? VIEW_TRANSITION_TOKENS.reducedDuration : VIEW_TRANSITION_TOKENS.duration;
}

export function getViewTransitionVariants(reducedMotion: boolean): ViewTransitionVariants {
  if (reducedMotion) {
    const crossfade = { opacity: 0, x: 0, scale: 1 };
    return {
      enter: () => crossfade,
      center: { opacity: 1, x: 0, scale: 1 },
      exit: () => crossfade,
    };
  }

  return {
    enter: (direction) => {
      if (direction === "home-to-app") {
        return { opacity: 0, x: VIEW_TRANSITION_TOKENS.xOffset, scale: VIEW_TRANSITION_TOKENS.scale };
      }
      if (direction === "app-to-home") {
        return { opacity: 0, x: -VIEW_TRANSITION_TOKENS.xOffset, scale: VIEW_TRANSITION_TOKENS.scale };
      }
      return { opacity: 0, x: 0, scale: VIEW_TRANSITION_TOKENS.scale };
    },
    center: { opacity: 1, x: 0, scale: 1 },
    exit: (direction) => {
      if (direction === "home-to-app") {
        return { opacity: 0, x: -VIEW_TRANSITION_TOKENS.xOffset, scale: 1 };
      }
      if (direction === "app-to-home") {
        return { opacity: 0, x: VIEW_TRANSITION_TOKENS.xOffset, scale: 1 };
      }
      return { opacity: 0, x: 0, scale: 1.02 };
    },
  };
}
