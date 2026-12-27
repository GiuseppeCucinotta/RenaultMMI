import { useMemo } from "react";
import { AlertTriangle, CameraOff, Video } from "lucide-react";

import { useParkingCamera } from "@/hooks/useParkingCamera";
import { useI18n } from "@/i18n";
import type { ParkingSensorsSummary } from "@/lib/parking/sensors";
import { buildCameraGuidelines, pointsToSvgPath } from "@/lib/parking/trajectory";
import { cn } from "@/lib/utils";

export interface ParkingCameraPaneProps {
  active: boolean;
  steeringAngleDeg: number;
  sensors: ParkingSensorsSummary;
  showGuidelines: boolean;
  showZones: boolean;
  brightnessPct: number;
  contrastPct: number;
}

const CAM_SVG_W = 1180;
const CAM_SVG_H = 480;

const CROSSBAR_COLOR = {
  danger: "#ef4444",
  warn: "#f59e0b",
  safe: "#22c55e",
} as const;

/**
 * Full-height right panel: live rear camera stream (USB/V4L2 or MJPEG URL) with
 * dynamic Ackermann steering guidelines and obstacle proximity edge glow.
 * Falls back cleanly to a dark perspective horizon stage when no camera is attached.
 */
export function ParkingCameraPane({
  active,
  steeringAngleDeg,
  sensors,
  showGuidelines,
  showZones,
  brightnessPct,
  contrastPct,
}: ParkingCameraPaneProps) {
  const { t } = useI18n();
  const camera = useParkingCamera(active);

  const guidelines = useMemo(
    () => buildCameraGuidelines(steeringAngleDeg, { width: CAM_SVG_W, height: CAM_SVG_H }),
    [steeringAngleDeg],
  );

  const trackColor =
    showZones && sensors.closestBand === "near"
      ? "#ef4444"
      : showZones && sensors.closestBand === "mid"
        ? "#f97316"
        : "#22c55e";

  const videoFilter = `brightness(${brightnessPct}%) contrast(${contrastPct}%)`;
  const hasLiveFeed = camera.status === "live-video" || camera.status === "live-stream";

  return (
    <section
      aria-label={t("parking.camera.label")}
      className="relative flex min-w-0 flex-1 overflow-hidden bg-[#060709]"
    >
      {/* Live camera layer */}
      {camera.status === "live-stream" && camera.streamUrl ? (
        <img
          src={camera.streamUrl}
          alt={t("parking.camera.label")}
          className="h-full w-full object-cover"
          style={{ filter: videoFilter }}
        />
      ) : (
        <video
          ref={camera.videoRef}
          muted
          playsInline
          autoPlay
          className={cn(
            "h-full w-full object-cover transition-opacity duration-300",
            camera.status === "live-video" ? "opacity-100" : "opacity-0",
          )}
          style={{ filter: videoFilter }}
        />
      )}

      {/* Sleek perspective fallback when no physical camera is connected */}
      {!hasLiveFeed && (
        <div
          className="pointer-events-none absolute inset-0 flex flex-col items-center justify-between py-12"
          style={{
            background:
              "radial-gradient(ellipse 85% 65% at 50% 85%, rgba(245,158,11,0.10), rgba(9,10,14,0.92) 60%, #050608 100%)",
          }}
        >
          {/* Subtle horizon & perspective road grid */}
          <svg
            viewBox={`0 0 ${CAM_SVG_W} ${CAM_SVG_H}`}
            preserveAspectRatio="none"
            aria-hidden="true"
            className="absolute inset-0 h-full w-full opacity-25"
          >
            <line x1="0" y1="168" x2={CAM_SVG_W} y2="168" stroke="rgba(255,255,255,0.22)" strokeWidth="1" />
            {[210, 260, 325, 405].map((y) => (
              <line
                key={y}
                x1="0"
                y1={y}
                x2={CAM_SVG_W}
                y2={y}
                stroke="rgba(245,158,11,0.28)"
                strokeWidth="1"
                strokeDasharray="8 10"
              />
            ))}
            {[-480, -240, 0, 240, 480].map((dx) => (
              <line
                key={dx}
                x1={CAM_SVG_W / 2 + dx * 0.18}
                y1="168"
                x2={CAM_SVG_W / 2 + dx * 1.45}
                y2={CAM_SVG_H}
                stroke="rgba(255,255,255,0.16)"
                strokeWidth="1"
              />
            ))}
          </svg>

          <div className="relative z-10 mt-10 flex items-center gap-2.5 rounded-full border border-white/10 bg-black/55 px-4 py-2 text-xs tracking-wide text-warm-100/65 backdrop-blur-md">
            <CameraOff className="size-4 text-warm-400/80" />
            <span>
              {camera.status === "connecting"
                ? t("parking.camera.connecting")
                : t("parking.camera.offline")}
            </span>
          </div>
          <div />
        </div>
      )}

      {/* Dynamic Ackermann steering guidelines SVG */}
      {showGuidelines && (
        <svg
          viewBox={`0 0 ${CAM_SVG_W} ${CAM_SVG_H}`}
          preserveAspectRatio="xMidYMid slice"
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-10 h-full w-full"
        >
          <defs>
            <filter id="pdc-glow" x="-20%" y="-20%" width="140%" height="140%">
              <feGaussianBlur stdDeviation="3" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>

          {/* Corridor translucent fill */}
          <path
            d={`${pointsToSvgPath(guidelines.leftTrack)} ${guidelines.rightTrack
              .slice()
              .reverse()
              .map((p) => `L${p.x} ${p.y}`)
              .join(" ")} Z`}
            fill={trackColor}
            fillOpacity="0.06"
          />

          {/* Distance crossbars (0.55m red, 1.2m amber, 2.2m green) */}
          {guidelines.crossbars.map((bar) => {
            const color = CROSSBAR_COLOR[bar.tone];
            const midX = (bar.left.x + bar.right.x) / 2;
            const midY = (bar.left.y + bar.right.y) / 2;
            return (
              <g key={bar.distanceM}>
                <line
                  x1={bar.left.x}
                  y1={bar.left.y}
                  x2={bar.right.x}
                  y2={bar.right.y}
                  stroke={color}
                  strokeWidth={bar.tone === "danger" ? 4.5 : 3}
                  strokeLinecap="round"
                  strokeOpacity={bar.tone === "danger" ? 0.92 : 0.72}
                  strokeDasharray={bar.tone === "danger" ? undefined : "18 14"}
                />
                <text
                  x={midX}
                  y={midY - 8}
                  textAnchor="middle"
                  fill={color}
                  fillOpacity="0.88"
                  fontSize="14"
                  fontFamily="ui-monospace, monospace"
                  fontWeight="700"
                >
                  {bar.distanceM.toFixed(1)} m
                </text>
              </g>
            );
          })}

          {/* Centre spine */}
          <path
            d={pointsToSvgPath(guidelines.centerLine)}
            fill="none"
            stroke="#f59e0b"
            strokeWidth="2"
            strokeDasharray="10 12"
            strokeOpacity="0.55"
          />

          {/* Outer left & right dynamic wheel tracks */}
          <path
            d={pointsToSvgPath(guidelines.leftTrack)}
            fill="none"
            stroke={trackColor}
            strokeWidth="5"
            strokeLinecap="round"
            strokeLinejoin="round"
            filter="url(#pdc-glow)"
          />
          <path
            d={pointsToSvgPath(guidelines.rightTrack)}
            fill="none"
            stroke={trackColor}
            strokeWidth="5"
            strokeLinecap="round"
            strokeLinejoin="round"
            filter="url(#pdc-glow)"
          />
        </svg>
      )}

      {/* Critical proximity red edge glow */}
      {showZones && sensors.closestBand === "near" && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-10 animate-pulse"
          style={{
            boxShadow:
              sensors.closestSide === "left"
                ? "inset 28px 0 60px -12px rgba(239,68,68,0.55)"
                : sensors.closestSide === "right"
                  ? "inset -28px 0 60px -12px rgba(239,68,68,0.55)"
                  : "inset 0 -36px 70px -12px rgba(239,68,68,0.58)",
          }}
        />
      )}

      {/* Top BMW-inspired trapezoidal view pill */}
      <div className="pointer-events-none absolute left-1/2 top-0 z-20 -translate-x-1/2">
        <div className="flex items-center gap-2 rounded-b-2xl border-x border-b border-white/15 bg-[#09090B]/88 px-6 py-1.5 shadow-lg backdrop-blur-md">
          <span
            className={cn(
              "size-2 rounded-full",
              hasLiveFeed ? "bg-emerald-400 shadow-[0_0_8px_#34d399]" : "bg-warm-400/80",
            )}
          />
          <span className="text-xs font-semibold uppercase tracking-[0.24em] text-warm-50">
            {t("parking.camera.rearBadge")}
          </span>
          {hasLiveFeed && <Video className="size-3.5 text-emerald-400" />}
        </div>
      </div>

      {/* Subtle OEM safety disclaimer at the bottom edge */}
      <div className="pointer-events-none absolute bottom-3 left-1/2 z-20 -translate-x-1/2">
        <div className="flex items-center gap-1.5 whitespace-nowrap rounded-full border border-white/10 bg-[#09090B]/70 px-3.5 py-1 text-[11px] font-medium tracking-[0.1em] text-warm-100/70 backdrop-blur-sm">
          <AlertTriangle className="size-3 shrink-0 text-warm-400/80" />
          <span>{t("parking.disclaimer")}</span>
        </div>
      </div>
    </section>
  );
}
