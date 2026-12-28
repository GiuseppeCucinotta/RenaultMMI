/**
 * Renderer types for EcoTrainer².
 *
 * Wire shapes are imported from `services/shared/eco-types.ts` so backend and
 * frontend always speak the exact same contract.
 */

export type {
  EcoGrade,
  EcoImpactDetailUnit,
  EcoImpactFactor,
  EcoImpactFactorId,
  EcoImpactSeverity,
  EcoInstantState,
  EcoLiveResponse,
  EcoLiveSnapshot,
  EcoOverviewReport,
  EcoPillarId,
  EcoScoreBreakdown,
  EcoSessionReport,
  EcoStageCounters,
  EcoStageSummary,
  EcoStats,
  EcoTimelinePoint,
  EcoTip,
  EcoTipId,
  EcoTipPriority,
  EcoTrendPoint,
  EcoTripListEntry,
  EcoTripReport,
  TripEcoSseState,
} from "../../../services/shared/eco-types";

export type EcoSection = "session" | "trip" | "charts" | "coach";

export type EcoChartsMode = "telemetry" | "trend";

export type EcoCoachScope = "session" | "trip" | "period";

export type EcoPeriodPreset = "7d" | "30d" | "90d" | "all";
