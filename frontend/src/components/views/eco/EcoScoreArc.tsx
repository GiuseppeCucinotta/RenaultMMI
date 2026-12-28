import { ecoToneForGrade, formatEcoScore } from "@/lib/eco-view";
import { cn } from "@/lib/utils";
import type { EcoGrade } from "@/types/eco";

export interface EcoScoreArcProps {
  score: number | null;
  grade: EcoGrade;
  size?: "lg" | "md";
  caption?: string;
  className?: string;
}

const ARC_SWEEP_DEG = 240;
const START_ANGLE_DEG = 150;

function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number) {
  const rad = (angleDeg * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  };
}

function describeArc(cx: number, cy: number, r: number, startAngle: number, endAngle: number): string {
  const start = polarToCartesian(cx, cy, r, startAngle);
  const end = polarToCartesian(cx, cy, r, endAngle);
  const largeArc = endAngle - startAngle > 180 ? 1 : 0;
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

/**
 * Instrument-cluster 240° EcoScore radial gauge.
 * Uses pure SVG arc geometry with semantic emerald/teal/warm/red stroke coloring.
 */
export function EcoScoreArc({
  score,
  grade,
  size = "lg",
  caption,
  className,
}: EcoScoreArcProps) {
  const tone = ecoToneForGrade(grade);
  const isLarge = size === "lg";
  const box = isLarge ? 196 : 156;
  const cx = box / 2;
  const cy = box / 2 + (isLarge ? 6 : 4);
  const radius = isLarge ? 78 : 60;
  const strokeWidth = isLarge ? 11 : 9;

  const trackPath = describeArc(cx, cy, radius, START_ANGLE_DEG, START_ANGLE_DEG + ARC_SWEEP_DEG);
  const ratio = score !== null && Number.isFinite(score) ? Math.min(1, Math.max(0, score / 100)) : 0;
  const totalArcLen = (ARC_SWEEP_DEG / 360) * 2 * Math.PI * radius;
  const dashOffset = totalArcLen * (1 - ratio);

  return (
    <div className={cn("relative flex flex-col items-center justify-center select-none", className)}>
      <div className="relative" style={{ width: box, height: box - (isLarge ? 18 : 14) }}>
        <svg
          width={box}
          height={box}
          viewBox={`0 0 ${box} ${box}`}
          className="overflow-visible"
          aria-hidden="true"
        >
          <path
            d={trackPath}
            fill="none"
            stroke="rgba(255, 244, 230, 0.11)"
            strokeWidth={strokeWidth}
            strokeLinecap="round"
          />
          {ratio > 0 ? (
            <path
              d={trackPath}
              fill="none"
              stroke={tone.stroke}
              strokeWidth={strokeWidth}
              strokeLinecap="round"
              strokeDasharray={totalArcLen}
              strokeDashoffset={dashOffset}
              className="transition-[stroke-dashoffset,stroke] duration-500 ease-out"
            />
          ) : null}
        </svg>

        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center pt-2">
          <span
            data-testid="eco-score-value"
            className={cn(
              "font-light leading-none tabular-nums tracking-tight",
              isLarge ? "text-6xl" : "text-5xl",
              tone.text,
              tone.glow,
            )}
          >
            {formatEcoScore(score)}
          </span>
          <span className="mt-1 text-xs uppercase tracking-[0.2em] text-warm-100/40">/ 100</span>
        </div>
      </div>

      {caption ? (
        <span className="mt-1 text-xs tabular-nums text-warm-100/50">{caption}</span>
      ) : null}
    </div>
  );
}
