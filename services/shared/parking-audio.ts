/**
 * Shared parking-assist & PDC audio settings contract.
 *
 * Imported by both `services/settings-service` and `frontend/` — MUST stay
 * strictly free of Node-only imports (`node:*`) so the browser bundle stays clean.
 */

export const PARKING_SOUND_IDS = [
  "oem_beep",
  "soft_chime",
  "piano",
  "guitar",
  "arcade",
] as const;

export type ParkingSoundId = (typeof PARKING_SOUND_IDS)[number];

export const PARKING_PITCH_MIN = -6;
export const PARKING_PITCH_MAX = 6;
export const PARKING_PITCH_DEFAULT = 0;

export const PARKING_VOLUME_MIN = 10;
export const PARKING_VOLUME_MAX = 100;
export const PARKING_VOLUME_DEFAULT = 70;

export const PARKING_DUCKING_MIN = 10;
export const PARKING_DUCKING_MAX = 100;
export const PARKING_DUCKING_DEFAULT = 70;

export const DEFAULT_PARKING_SOUND_ID: ParkingSoundId = "oem_beep";

export interface ParkingSettings {
  autoOpen: boolean;
  audioDucking: boolean;
  /** How much to attenuate entertainment audio during parking (`10 … 100 %`; `100` = mute). */
  audioDuckingPct: number;
  guidelinesDefault: boolean;
  soundEnabled: boolean;
  soundType: ParkingSoundId;
  /** Semitone offset applied to the synthesized PDC sound (`-6 … +6`). */
  soundPitchSemitones: number;
  /** Independent PDC volume (`10 … 100 %`), never coupled to entertainment/master volume. */
  soundVolumePct: number;
}

export const DEFAULT_PARKING_SETTINGS: ParkingSettings = {
  autoOpen: true,
  audioDucking: true,
  audioDuckingPct: PARKING_DUCKING_DEFAULT,
  guidelinesDefault: true,
  soundEnabled: true,
  soundType: DEFAULT_PARKING_SOUND_ID,
  soundPitchSemitones: PARKING_PITCH_DEFAULT,
  soundVolumePct: PARKING_VOLUME_DEFAULT,
};

export function isParkingSoundId(value: unknown): value is ParkingSoundId {
  return typeof value === "string" && (PARKING_SOUND_IDS as readonly string[]).includes(value);
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  if (
    typeof value === "boolean" ||
    value === null ||
    value === undefined ||
    (typeof value !== "number" && typeof value !== "string") ||
    (typeof value === "string" && value.trim() === "")
  ) {
    return fallback;
  }
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.round(Math.min(max, Math.max(min, num)));
}

function boolOr(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

/** Normalizes persisted `settings.vehicle` values into a complete {@link ParkingSettings} record. */
export function parkingSettingsFromValues(
  values: Record<string, unknown> | undefined | null,
): ParkingSettings {
  const src = values && typeof values === "object" ? values : {};
  return {
    autoOpen: boolOr(src.parkingAutoOpen, DEFAULT_PARKING_SETTINGS.autoOpen),
    audioDucking: boolOr(src.parkingAudioDucking, DEFAULT_PARKING_SETTINGS.audioDucking),
    audioDuckingPct: clampInt(
      src.parkingAudioDuckingPct,
      PARKING_DUCKING_MIN,
      PARKING_DUCKING_MAX,
      DEFAULT_PARKING_SETTINGS.audioDuckingPct,
    ),
    guidelinesDefault: boolOr(
      src.parkingGuidelinesDefault,
      DEFAULT_PARKING_SETTINGS.guidelinesDefault,
    ),
    soundEnabled: boolOr(src.parkingSoundEnabled, DEFAULT_PARKING_SETTINGS.soundEnabled),
    soundType: isParkingSoundId(src.parkingSoundType)
      ? src.parkingSoundType
      : DEFAULT_PARKING_SETTINGS.soundType,
    soundPitchSemitones: clampInt(
      src.parkingSoundPitch,
      PARKING_PITCH_MIN,
      PARKING_PITCH_MAX,
      DEFAULT_PARKING_SETTINGS.soundPitchSemitones,
    ),
    soundVolumePct: clampInt(
      src.parkingSoundVolume,
      PARKING_VOLUME_MIN,
      PARKING_VOLUME_MAX,
      DEFAULT_PARKING_SETTINGS.soundVolumePct,
    ),
  };
}

/** Patch that resets the subpage-scoped PDC audio fields to their defaults. */
export function parkingSoundResetPatch(): Record<string, boolean | number | string> {
  return {
    parkingSoundEnabled: DEFAULT_PARKING_SETTINGS.soundEnabled,
    parkingSoundType: DEFAULT_PARKING_SETTINGS.soundType,
    parkingSoundPitch: DEFAULT_PARKING_SETTINGS.soundPitchSemitones,
    parkingSoundVolume: DEFAULT_PARKING_SETTINGS.soundVolumePct,
  };
}
