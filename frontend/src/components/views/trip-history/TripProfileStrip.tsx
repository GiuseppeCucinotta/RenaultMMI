import { memo, useId, useMemo, useRef, type PointerEvent } from "react";

import { SectionLabel } from "@/components/ui/telemetry-primitives";
import { useI18n } from "@/i18n";
import { buildSparklinePaths } from "@/lib/svg-geometry";
import { buildRouteProfileSeries, pointIndexAtRatio } from "@/lib/trip-view";
import { cn } from "@/lib/utils";
import type { RouteMapMode, TripCoordinate } from "@/types/trip";

export interface TripProfileStripProps {
  points: readonly TripCoordinate[];
  mapMode: RouteMapMode;
  scrubIndex: number | null;
  onScrubChange: (index: number | null) => void;
  className?: string;
}

const PROFILE_WIDTH = 640;
const PROFILE_HEIGHT = 44;

const ProfileSvg = memo(function ProfileSvg({
  values,
  min,
  max,
  ariaLabel,
}: {
  values: readonly (number | null)[];
  min: number;
  max: number;
  ariaLabel: string;
}) {
  const uid = useId();
  const gradId = `${uid}-grad`;

  const paths = useMemo(
    () =>
      buildSparklinePaths(values, {
        width: PROFILE_WIDTH,
        height: PROFILE_HEIGHT,
        min,
        max,
        align: "stretch",
      }),
    [values, min, max],
  );

  return (
    <svg
      viewBox={`0 -2 ${PROFILE_WIDTH} ${PROFILE_HEIGHT + 4}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={ariaLabel}
      className="h-full w-full overflow-visible"
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--warm-500)" stopOpacity={0.28} />
          <stop offset="100%" stopColor="var(--warm-500)" stopOpacity={0.02} />
        </linearGradient>
      </defs>

      {paths.fill ? <path d={paths.fill} fill={`url(#${gradId})`} stroke="none" /> : null}
      {paths.stroke ? (
        <>
          <path
            d={paths.stroke}
            fill="none"
            stroke="var(--warm-500)"
            strokeOpacity={0.2}
            strokeWidth={4.5}
            strokeLinecap="round"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
          <path
            d={paths.stroke}
            fill="none"
            stroke="var(--warm-400)"
            strokeWidth={1.8}
            strokeLinecap="round"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
        </>
      ) : null}
    </svg>
  );
});

/**
 * Touch-scrubbable speed or consumption profile strip synchronized with `RouteMap`.
 * Uses shared `buildSparklinePaths` (`@/lib/svg-geometry`) and Pointer Events capture;
 * cursor motion is strictly compositor-only (`transform: translateX`).
 */
export function TripProfileStrip({
  points,
  mapMode,
  scrubIndex,
  onScrubChange,
  className,
}: TripProfileStripProps) {
  const { t } = useI18n();
  const trackRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef<number | null>(null);

  const profile = useMemo(() => buildRouteProfileSeries(points, mapMode), [points, mapMode]);

  if (!profile.hasData) return null;

  const updateFromClientX = (clientX: number) => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const ratio = (clientX - rect.left) / rect.width;
    onScrubChange(pointIndexAtRatio(points.length, ratio));
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    draggingRef.current = event.pointerId;
    event.currentTarget.setPointerCapture(event.pointerId);
    updateFromClientX(event.clientX);
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (draggingRef.current !== event.pointerId) return;
    updateFromClientX(event.clientX);
  };

  const onPointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    if (draggingRef.current !== event.pointerId) return;
    draggingRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const scrubPct =
    scrubIndex !== null && points.length > 1 ? (scrubIndex / (points.length - 1)) * 100 : null;
  const label =
    mapMode === "consumption"
      ? t("trip.history.profile.consumption")
      : t("trip.history.profile.speed");

  return (
    <div
      className={cn(
        "flex h-[68px] shrink-0 flex-col gap-1 border-t border-warm-200/10 pt-1.5",
        className,
      )}
    >
      <div className="flex items-center justify-between text-[11px]">
        <SectionLabel className="text-[10px]">{label}</SectionLabel>
        <span className="text-warm-100/35">
          {scrubIndex !== null ? (
            <button
              type="button"
              onClick={() => onScrubChange(null)}
              className="text-warm-300/80 hover:text-warm-200"
            >
              {t("trip.history.profile.clearScrub")}
            </button>
          ) : (
            t("trip.history.profile.dragHint")
          )}
        </span>
      </div>

      <div
        ref={trackRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        className="relative min-h-0 flex-1 cursor-ew-resize touch-none select-none"
      >
        <ProfileSvg
          values={profile.values}
          min={profile.min}
          max={profile.max}
          ariaLabel={label}
        />

        {scrubPct !== null ? (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 left-0 w-full"
          >
            <div
              className="h-full w-px bg-warm-50 shadow-[0_0_6px_rgba(255,247,234,0.8)]"
              style={{ transform: `translateX(${scrubPct}%)`, width: "100%", background: "none" }}
            >
              <span className="block h-full w-[1.5px] bg-warm-50/90" />
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
