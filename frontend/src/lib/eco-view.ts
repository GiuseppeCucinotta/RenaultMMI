/**
 * Pure presentation helpers for EcoTrainer².
 *
 * Keeps semantic color mappings (dark/warm MMI palette + emerald/amber/red eco accents)
 * and formatting deterministic and unit-tested outside React components.
 */

import type {
  EcoGrade,
  EcoImpactDetailUnit,
  EcoImpactSeverity,
  EcoInstantState,
} from "@/types/eco";

export interface EcoToneTokens {
  readonly text: string;
  readonly bar: string;
  readonly stroke: string;
  readonly pill: string;
  readonly glow: string;
}

const EXCELLENT_TONE: EcoToneTokens = {
  text: "text-emerald-400",
  bar: "bg-gradient-to-r from-emerald-500 to-emerald-300",
  stroke: "#34d399",
  pill: "border-emerald-400/40 bg-emerald-500/15 text-emerald-300",
  glow: "drop-shadow-[0_0_14px_rgba(52,211,153,0.4)]",
};

const GOOD_TONE: EcoToneTokens = {
  text: "text-teal-300",
  bar: "bg-gradient-to-r from-teal-500 to-emerald-400",
  stroke: "#2dd4bf",
  pill: "border-teal-400/35 bg-teal-500/12 text-teal-200",
  glow: "drop-shadow-[0_0_12px_rgba(45,212,191,0.35)]",
};

const FAIR_TONE: EcoToneTokens = {
  text: "text-warm-400",
  bar: "bg-gradient-to-r from-warm-500 to-warm-300",
  stroke: "#f59e0b",
  pill: "border-warm-400/40 bg-warm-500/15 text-warm-300",
  glow: "drop-shadow-[0_0_12px_rgba(245,158,11,0.35)]",
};

const POOR_TONE: EcoToneTokens = {
  text: "text-red-400",
  bar: "bg-gradient-to-r from-red-500 to-amber-500",
  stroke: "#f87171",
  pill: "border-red-400/40 bg-red-500/15 text-red-300",
  glow: "drop-shadow-[0_0_12px_rgba(248,113,113,0.35)]",
};

const INSUFFICIENT_TONE: EcoToneTokens = {
  text: "text-warm-100/45",
  bar: "bg-warm-100/20",
  stroke: "rgba(255,244,230,0.22)",
  pill: "border-warm-200/15 bg-warm-100/[0.04] text-warm-100/50",
  glow: "",
};

export function ecoToneForGrade(grade: EcoGrade | null | undefined): EcoToneTokens {
  switch (grade) {
    case "excellent":
      return EXCELLENT_TONE;
    case "good":
      return GOOD_TONE;
    case "fair":
      return FAIR_TONE;
    case "poor":
      return POOR_TONE;
    default:
      return INSUFFICIENT_TONE;
  }
}

export function ecoToneForScore(score: number | null | undefined): EcoToneTokens {
  if (score === null || score === undefined || !Number.isFinite(score)) {
    return INSUFFICIENT_TONE;
  }
  if (score >= 85) return EXCELLENT_TONE;
  if (score >= 70) return GOOD_TONE;
  if (score >= 50) return FAIR_TONE;
  return POOR_TONE;
}

export function instantStateTone(state: EcoInstantState): string {
  switch (state) {
    case "cutoff":
      return "border-emerald-400/55 bg-emerald-500/20 text-emerald-300 shadow-[0_0_16px_rgba(16,185,129,0.22)]";
    case "eco":
      return "border-teal-400/40 bg-teal-500/15 text-teal-200";
    case "moderate":
      return "border-warm-400/40 bg-warm-500/15 text-warm-300";
    case "heavy":
      return "border-red-400/45 bg-red-500/18 text-red-300";
    case "braking":
      return "border-amber-400/45 bg-amber-500/16 text-amber-200";
    case "idle":
      return "border-warm-200/20 bg-warm-100/[0.06] text-warm-100/65";
    case "off":
      return "border-warm-200/12 bg-warm-100/[0.03] text-warm-100/45";
  }
}

export function impactSeverityTone(severity: EcoImpactSeverity): {
  bar: string;
  badge: string;
} {
  switch (severity) {
    case "high":
      return {
        bar: "bg-gradient-to-r from-red-500 to-amber-500",
        badge: "border-red-400/40 bg-red-500/15 text-red-300",
      };
    case "medium":
      return {
        bar: "bg-gradient-to-r from-warm-500 to-warm-300",
        badge: "border-warm-400/40 bg-warm-500/15 text-warm-300",
      };
    case "low":
      return {
        bar: "bg-gradient-to-r from-teal-500/80 to-emerald-400/80",
        badge: "border-teal-400/30 bg-teal-500/10 text-teal-200",
      };
  }
}

export function formatEcoScore(score: number | null | undefined): string {
  if (score === null || score === undefined || !Number.isFinite(score)) return "--";
  return `${Math.round(score)}`;
}

export function formatEcoDelta(delta: number | null | undefined): string {
  if (delta === null || delta === undefined || !Number.isFinite(delta)) return "--";
  const rounded = Math.round(delta);
  if (rounded === 0) return "0";
  return rounded > 0 ? `+${rounded}` : `${rounded}`;
}

export function formatCutoffKm(km: number): string {
  if (!Number.isFinite(km) || km <= 0) return "0,0 km";
  return `${km.toFixed(1).replace(".", ",")} km`;
}

export function formatImpactMetric(
  value: number,
  unit: EcoImpactDetailUnit,
  labels: { events: string; min: string },
): string {
  switch (unit) {
    case "pct":
      return `${Math.round(value)}%`;
    case "km":
      return `${value.toFixed(1).replace(".", ",")} km`;
    case "min":
      return `${Math.max(1, Math.round(value))} ${labels.min}`;
    case "count":
      return `${Math.round(value)} ${labels.events}`;
  }
}
