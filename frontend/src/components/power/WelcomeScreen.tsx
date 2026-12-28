import { useEffect } from "react";
import { motion } from "framer-motion";
import { Fuel } from "lucide-react";

import modusFrontOff from "@/assets/boot/modus-front-off.jpg";
import modusFrontOn from "@/assets/boot/modus-front-on.jpg";
import renaultLogo from "@/assets/boot/renault-logo.svg";
import { useI18n } from "@/i18n";
import {
  formatWelcomeFuel,
  formatWelcomeOdometer,
  getWelcomeTimeline,
  MODUS_BADGE_ANCHOR,
} from "@/lib/power/timeline";

interface WelcomeScreenProps {
  driverName?: string;
  odometerKm: number | null;
  fuelLevelRaw: number | null;
  tankCapacityLiters: number;
  reducedMotion: boolean;
  onDismiss: () => void;
}

const EASE_AUTOMOTIVE: [number, number, number, number] = [0.16, 1, 0.3, 1];
const EASE_LIGHTS: [number, number, number, number] = [0.22, 1, 0.36, 1];

/** Retains decoded HTMLImageElement refs so the Pi 5 GPU avoids a decode hitch at `carApproachDelayMs`. */
let preloadedBootImages: HTMLImageElement[] | null = null;

function preloadBootImages(): void {
  if (typeof Image === "undefined" || preloadedBootImages) return;
  preloadedBootImages = [modusFrontOff, modusFrontOn, renaultLogo].map((src) => {
    const img = new Image();
    img.decoding = "async";
    img.src = src;
    if (typeof img.decode === "function") {
      void img.decode().catch(() => {});
    }
    return img;
  });
}

preloadBootImages();

/**
 * MBUX-inspired wake sequence rendered over the persistent black power backdrop:
 *  0. Starts from pure black.
 *  1. Renault diamond emerges alone on black and holds briefly.
 *  2. Grand Modus front glides forward around the centered badge.
 *  3. Greeting & vehicle info (fuel level + odometer) fade in after the car appears.
 *  4. Headlights ignite smoothly and hold until the engine starts or the display is tapped.
 */
export function WelcomeScreen({
  driverName = "",
  odometerKm,
  fuelLevelRaw,
  tankCapacityLiters,
  reducedMotion,
  onDismiss,
}: WelcomeScreenProps) {
  const { locale, t } = useI18n();
  const timeline = getWelcomeTimeline(reducedMotion);

  useEffect(() => {
    preloadBootImages();
  }, []);

  const trimmedName = driverName.trim();
  const greeting = trimmedName
    ? t("power.welcome.greeting", { name: trimmedName })
    : t("power.welcome.greetingGeneric");

  const fuelReading = formatWelcomeFuel(fuelLevelRaw, tankCapacityLiters);
  const odometerFormatted = formatWelcomeOdometer(odometerKm, locale);

  const origin = `${MODUS_BADGE_ANCHOR.centerXPercent}% ${MODUS_BADGE_ANCHOR.centerYPercent}%`;
  const logoDelayS = timeline.logoDelayMs / 1000;
  const logoFadeS = timeline.logoFadeMs / 1000;
  const carDelayS = timeline.carApproachDelayMs / 1000;
  const carDurationS = timeline.carApproachDurationMs / 1000;
  const textDelayS = timeline.textDelayMs / 1000;
  const textDurationS = timeline.textDurationMs / 1000;
  const lightsDelayS = timeline.lightsOnDelayMs / 1000;
  const lightsDurationS = timeline.lightsOnDurationMs / 1000;
  const exitDurationS = timeline.exitDurationMs / 1000;

  // Keep the standalone SVG diamond scale mathematically locked to `modusFrontOff`
  // (`0.88 -> 1.0` over `[carDelayS, carDelayS + carDurationS]` with `EASE_AUTOMOTIVE`)
  // so there is zero double-badge ghosting, and hold full logo opacity until the car
  // photo has risen underneath before linearly fading the SVG out.
  const logoTotalS = Math.max(0.1, carDelayS + carDurationS - logoDelayS);
  const tLogoInEnd = Math.min(0.85, logoFadeS / logoTotalS);
  const tCarStart = Math.min(0.9, Math.max(tLogoInEnd, (carDelayS - logoDelayS) / logoTotalS));
  const tHandoffFadeStart = Math.min(
    0.94,
    Math.max(tCarStart, (carDelayS + carDurationS * 0.25 - logoDelayS) / logoTotalS),
  );
  const tHandoffFadeEnd = Math.min(
    0.99,
    Math.max(tHandoffFadeStart + 0.02, (carDelayS + carDurationS * 0.78 - logoDelayS) / logoTotalS),
  );

  return (
    <motion.div
      role="status"
      aria-label={greeting}
      initial={{ opacity: 1 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: { duration: exitDurationS, ease: "easeInOut" } }}
      onClick={onDismiss}
      className="relative flex h-full w-full cursor-pointer select-none items-center justify-center overflow-hidden"
    >
      {/* 4:1 stage locked to the 2000x500 Grand Modus assets so badge and bodywork stay pixel-aligned */}
      <div className="relative aspect-[4/1] max-h-full w-full overflow-hidden">
        {/* Step 2: Grand Modus front (headlights OFF) emerging & approaching around the badge */}
        <motion.img
          src={modusFrontOff}
          alt=""
          aria-hidden="true"
          decoding="async"
          loading="eager"
          initial={{
            opacity: 0,
            scale: reducedMotion ? 1 : 0.88,
          }}
          animate={{
            opacity: 1,
            scale: 1,
          }}
          transition={{
            delay: carDelayS,
            duration: carDurationS,
            ease: EASE_AUTOMOTIVE,
          }}
          style={{ transformOrigin: origin }}
          className="pointer-events-none absolute inset-0 h-full w-full object-contain will-change-transform"
        />

        {/* Step 4: Pixel-identical Grand Modus front (headlights ON) igniting smoothly */}
        <motion.img
          src={modusFrontOn}
          alt=""
          aria-hidden="true"
          decoding="async"
          loading="eager"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{
            delay: lightsDelayS,
            duration: lightsDurationS,
            ease: EASE_LIGHTS,
          }}
          style={{ transformOrigin: origin }}
          className="pointer-events-none absolute inset-0 h-full w-full object-contain"
        />

        {/* Subtle GPU-composited ambient glare bloom accentuating headlight ignition */}
        {!reducedMotion && (
          <motion.div
            aria-hidden="true"
            initial={{ opacity: 0 }}
            animate={{ opacity: [0, 0.28, 0.1] }}
            transition={{
              delay: lightsDelayS,
              duration: lightsDurationS * 1.4,
              times: [0, 0.45, 1],
              ease: "easeOut",
            }}
            className="pointer-events-none absolute inset-0 mix-blend-screen"
            style={{
              background:
                "radial-gradient(ellipse 38% 42% at 28% 50%, rgba(220,238,255,0.45), transparent 70%), radial-gradient(ellipse 38% 42% at 72% 50%, rgba(220,238,255,0.45), transparent 70%)",
            }}
          />
        )}

        {/* Step 1: Centered standalone Renault diamond emerging from pure black */}
        <motion.img
          src={renaultLogo}
          alt=""
          aria-hidden="true"
          decoding="async"
          loading="eager"
          initial={{
            opacity: 0,
            scale: reducedMotion ? 1 : 0.84,
          }}
          animate={{
            opacity: [0, 1, 1, 0, 0],
            scale: reducedMotion ? 1 : [0.84, 0.88, 0.88, 1],
          }}
          transition={{
            opacity: {
              delay: logoDelayS,
              duration: logoTotalS,
              times: [0, tLogoInEnd, tHandoffFadeStart, tHandoffFadeEnd, 1],
              ease: [EASE_AUTOMOTIVE, "linear", "linear", "linear"],
            },
            scale: {
              delay: logoDelayS,
              duration: logoTotalS,
              times: [0, tLogoInEnd, tCarStart, 1],
              ease: [EASE_AUTOMOTIVE, "linear", EASE_AUTOMOTIVE],
            },
          }}
          style={{
            left: `${MODUS_BADGE_ANCHOR.centerXPercent}%`,
            top: `${MODUS_BADGE_ANCHOR.centerYPercent}%`,
            height: `${MODUS_BADGE_ANCHOR.heightPercent}%`,
            transformOrigin: "center center",
          }}
          className="pointer-events-none absolute w-auto -translate-x-1/2 -translate-y-1/2 drop-shadow-[0_0_24px_rgba(255,255,255,0.28)]"
        />

        {/* Soft edge vignette so typography stays legible over the silver hood and lower bumper */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0"
          style={{
            background:
              "linear-gradient(to bottom, rgba(0,0,0,0.88) 0%, rgba(0,0,0,0.22) 22%, rgba(0,0,0,0) 45%, rgba(0,0,0,0.18) 72%, rgba(0,0,0,0.92) 100%)",
          }}
        />
      </div>

      {/* Step 3: Top greeting — fades in after the Modus has appeared */}
      <motion.h1
        initial={{ opacity: 0, y: reducedMotion ? 0 : -8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{
          delay: textDelayS,
          duration: textDurationS,
          ease: EASE_AUTOMOTIVE,
        }}
        className="pointer-events-none absolute inset-x-0 top-7 text-center text-[28px] font-normal italic tracking-wide text-white/95 drop-shadow-[0_2px_12px_rgba(0,0,0,0.95)]"
      >
        {greeting}
      </motion.h1>

      {/* Step 3: Bottom vehicle info — fuel level (left) & total odometer (right) */}
      <motion.div
        initial={{ opacity: 0, y: reducedMotion ? 0 : 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{
          delay: textDelayS + (reducedMotion ? 0 : 0.18),
          duration: textDurationS,
          ease: EASE_AUTOMOTIVE,
        }}
        className="pointer-events-none absolute inset-x-0 bottom-7 flex items-center justify-center gap-24 text-xl italic tracking-wide text-white/90 [font-variant-numeric:tabular-nums] drop-shadow-[0_2px_10px_rgba(0,0,0,0.95)]"
      >
        <div className="flex items-center gap-2.5" aria-label={t("power.welcome.fuel")}>
          <Fuel aria-hidden="true" className="size-4 text-white/75" strokeWidth={1.8} />
          <span>{fuelReading.formatted}</span>
        </div>
        <div aria-label={t("power.welcome.odometer")}>
          <span>{odometerFormatted}</span>
        </div>
      </motion.div>
    </motion.div>
  );
}
