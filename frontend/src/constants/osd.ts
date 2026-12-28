import { Z_OSD } from "@/constants/layers";

/**
 * The bottom-centre on-screen display shared by the volume overlay and the call
 * pill, so the two read as one control: same position, surface and spring.
 */
export const OSD_ANCHOR_CLASS = `pointer-events-none absolute inset-x-0 bottom-8 ${Z_OSD} flex justify-center`;

export const OSD_SURFACE_CLASS =
  "rounded-2xl border border-warm-500/25 bg-warm-950/85 shadow-[0_8px_32px_rgba(0,0,0,0.55)] backdrop-blur-md";

export const OSD_MOTION = {
  initial: { opacity: 0, y: 16, scale: 0.95 },
  animate: { opacity: 1, y: 0, scale: 1 },
  exit: { opacity: 0, y: 8, scale: 0.97 },
  transition: { type: "spring", stiffness: 320, damping: 26 },
} as const;
