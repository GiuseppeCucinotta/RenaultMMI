/**
 * Shared pure Audio DSP model (Tone, 7-band Equalizer, Presets, Listening Position,
 * and `mpv` lavfi filter builder).
 *
 * Imported by both `services/` (`jukebox-service`, `cd-service`, `settings-service`)
 * and `frontend/` via `@shared/audio-dsp` — MUST stay strictly free of Node-only imports.
 */

export const EQ_BANDS = [
  { id: "eqBand63", freqHz: 63, label: "63 Hz" },
  { id: "eqBand160", freqHz: 160, label: "160 Hz" },
  { id: "eqBand400", freqHz: 400, label: "400 Hz" },
  { id: "eqBand1k", freqHz: 1000, label: "1 kHz" },
  { id: "eqBand2k5", freqHz: 2500, label: "2.5 kHz" },
  { id: "eqBand6k3", freqHz: 6300, label: "6.3 kHz" },
  { id: "eqBand16k", freqHz: 16000, label: "16 kHz" },
] as const;

export type EqBandId = (typeof EQ_BANDS)[number]["id"];
export type EqBandTuple = [number, number, number, number, number, number, number];

export const EQ_PRESET_IDS = ["flat", "vocal", "rock", "electronic", "jazz", "custom"] as const;
export type EqPresetId = (typeof EQ_PRESET_IDS)[number];
export type NamedEqPresetId = Exclude<EqPresetId, "custom">;

export const EQ_PRESETS: Record<NamedEqPresetId, readonly [number, number, number, number, number, number, number]> = {
  flat: [0, 0, 0, 0, 0, 0, 0],
  vocal: [-2, -1, 2, 4, 3, 1, -1],
  rock: [4, 3, 1, -1, 2, 3, 4],
  electronic: [5, 4, 2, 0, 1, 3, 4],
  jazz: [2, 1, 0, 2, 2, 1, 2],
};

export const TONE_MIN_DB = -6;
export const TONE_MAX_DB = 6;
export const EQ_MIN_DB = -10;
export const EQ_MAX_DB = 10;
export const STAGE_MIN = -10;
export const STAGE_MAX = 10;
const EFFECTIVE_GAIN_CAP_DB = 12;

export const SOUNDSTAGE_PRESETS = {
  all: { balance: 0, fader: 0 },
  driver: { balance: -5, fader: 5 },
  front: { balance: 0, fader: 6 },
  rear: { balance: 0, fader: -6 },
} as const;

export type SoundstagePresetId = keyof typeof SOUNDSTAGE_PRESETS;

export interface AudioDspState {
  toneBass: number;
  toneMid: number;
  toneTreble: number;
  loudness: boolean;
  eqPreset: EqPresetId;
  bands: EqBandTuple;
  /** Left (-10) to Right (+10). */
  balance: number;
  /** Rear (-10) to Front (+10). */
  fader: number;
}

export const DEFAULT_AUDIO_DSP: AudioDspState = {
  toneBass: 0,
  toneMid: 0,
  toneTreble: 0,
  loudness: false,
  eqPreset: "flat",
  bands: [0, 0, 0, 0, 0, 0, 0],
  balance: 0,
  fader: 0,
};

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

function asEqPreset(value: unknown): EqPresetId {
  if (typeof value === "string" && (EQ_PRESET_IDS as readonly string[]).includes(value)) {
    return value as EqPresetId;
  }
  return "flat";
}

/** Parses raw `audio` category values into a normalized {@link AudioDspState}. */
export function audioDspFromValues(values: Record<string, unknown> | undefined): AudioDspState {
  if (!values) {
    return { ...DEFAULT_AUDIO_DSP, bands: [...DEFAULT_AUDIO_DSP.bands] };
  }
  const bands: EqBandTuple = [
    clampInt(values.eqBand63, EQ_MIN_DB, EQ_MAX_DB, 0),
    clampInt(values.eqBand160, EQ_MIN_DB, EQ_MAX_DB, 0),
    clampInt(values.eqBand400, EQ_MIN_DB, EQ_MAX_DB, 0),
    clampInt(values.eqBand1k, EQ_MIN_DB, EQ_MAX_DB, 0),
    clampInt(values.eqBand2k5, EQ_MIN_DB, EQ_MAX_DB, 0),
    clampInt(values.eqBand6k3, EQ_MIN_DB, EQ_MAX_DB, 0),
    clampInt(values.eqBand16k, EQ_MIN_DB, EQ_MAX_DB, 0),
  ];
  return {
    toneBass: clampInt(values.toneBass, TONE_MIN_DB, TONE_MAX_DB, 0),
    toneMid: clampInt(values.toneMid, TONE_MIN_DB, TONE_MAX_DB, 0),
    toneTreble: clampInt(values.toneTreble, TONE_MIN_DB, TONE_MAX_DB, 0),
    loudness: values.loudness === true,
    eqPreset: asEqPreset(values.eqPreset),
    bands,
    balance: clampInt(values.balance, STAGE_MIN, STAGE_MAX, 0),
    fader: clampInt(values.fader, STAGE_MIN, STAGE_MAX, 0),
  };
}

/** Returns the named preset whose 7 bands match exactly, or `"custom"`. */
export function detectMatchingEqPreset(bands: readonly number[]): EqPresetId {
  for (const presetId of ["flat", "vocal", "rock", "electronic", "jazz"] as const) {
    const target = EQ_PRESETS[presetId];
    if (target.every((value, idx) => bands[idx] === value)) {
      return presetId;
    }
  }
  return "custom";
}

/** Builds a settings PATCH object applying a named EQ preset across all 7 bands + `eqPreset`. */
export function eqPresetPatch(presetId: NamedEqPresetId): Record<string, string | number> {
  const target = EQ_PRESETS[presetId];
  const patch: Record<string, string | number> = { eqPreset: presetId };
  EQ_BANDS.forEach((band, idx) => {
    patch[band.id] = target[idx];
  });
  return patch;
}

/**
 * Sums the 7-band EQ with independent Tone trims (Bass / Mid / Treble) and
 * Fletcher-Munson Loudness contour, clamped to ±12 dB to prevent clipping.
 */
const BASS_WEIGHTS = [1, 0.75, 0.2, 0, 0, 0, 0] as const;
const MID_WEIGHTS = [0, 0.2, 0.75, 1, 0.75, 0.15, 0] as const;
const TREBLE_WEIGHTS = [0, 0, 0, 0, 0.2, 0.75, 1] as const;
const LOUDNESS_CONTOUR = [3, 1.5, 0, 0, 0, 1.5, 2.5] as const;

export function computeEffectiveBandGains(dsp: AudioDspState): EqBandTuple {
  const result = EQ_BANDS.map((_, idx) => {
    const raw =
      dsp.bands[idx] +
      dsp.toneBass * BASS_WEIGHTS[idx] +
      dsp.toneMid * MID_WEIGHTS[idx] +
      dsp.toneTreble * TREBLE_WEIGHTS[idx] +
      (dsp.loudness ? LOUDNESS_CONTOUR[idx] : 0);
    const clamped = Math.min(EFFECTIVE_GAIN_CAP_DB, Math.max(-EFFECTIVE_GAIN_CAP_DB, raw));
    return Math.round(clamped * 10) / 10;
  });
  return result as EqBandTuple;
}

export interface SpeakerWeights {
  fl: number;
  fr: number;
  rl: number;
  rr: number;
}

/** Normalized `0..1` per-corner cabin weights used for visual feedback on the Grand Modus map. */
export function computeSpeakerWeights(balance: number, fader: number): SpeakerWeights {
  const b = Math.min(STAGE_MAX, Math.max(STAGE_MIN, balance)) / STAGE_MAX; // -1 (L) .. +1 (R)
  const f = Math.min(STAGE_MAX, Math.max(STAGE_MIN, fader)) / STAGE_MAX;   // -1 (Rear) .. +1 (Front)
  const left = b > 0 ? 1 - b : 1;
  const right = b < 0 ? 1 + b : 1;
  const front = f < 0 ? 1 + f : 1;
  const rear = f > 0 ? 1 - f : 1;
  const round2 = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 100) / 100;
  return {
    fl: round2(front * left),
    fr: round2(front * right),
    rl: round2(rear * left),
    rr: round2(rear * right),
  };
}

/** Maps normalized `0..1` cabin pad coordinates to integer `{ balance, fader }` (`-10..+10`). */
export function pointerToSoundstage(normX: number, normY: number): { balance: number; fader: number } {
  const x = Math.min(1, Math.max(0, normX));
  const y = Math.min(1, Math.max(0, normY));
  return {
    balance: Math.round((x * 2 - 1) * STAGE_MAX),
    fader: Math.round((1 - y * 2) * STAGE_MAX),
  };
}

/** Inverse mapping: `{ balance, fader }` (`-10..+10`) → `{ leftPct, topPct }` (`0..100`). */
export function soundstageToPercent(balance: number, fader: number): { leftPct: number; topPct: number } {
  const b = Math.min(STAGE_MAX, Math.max(STAGE_MIN, balance));
  const f = Math.min(STAGE_MAX, Math.max(STAGE_MIN, fader));
  return {
    leftPct: ((b / STAGE_MAX + 1) / 2) * 100,
    topPct: ((1 - f / STAGE_MAX) / 2) * 100,
  };
}

/**
 * Calibrated active seating bounds inside the upright 3:4 Grand Modus cabin
 * image (`audioPosition.jpeg`: front/dashboard at top, driver front-left, rear bench at bottom):
 * - X (balance Left → Right): `16%` .. `84%` (center `50%`, driver seat `~33%`, passenger `~67%`)
 * - Y (fader Front → Rear): `34%` .. `86%` (center `60%`, front seats `~47%`, rear bench `~76%`)
 */
const CABIN_X_MIN = 0.16;
const CABIN_X_MAX = 0.84;
const CABIN_Y_MIN = 0.34;
const CABIN_Y_MAX = 0.86;

/** Maps normalized `0..1` pointer coordinates on the upright Grand Modus cabin pad to `{ balance, fader }`. */
export function cabinPointerToSoundstage(
  normX: number,
  normY: number,
): { balance: number; fader: number } {
  const uX = Math.min(1, Math.max(0, (normX - CABIN_X_MIN) / (CABIN_X_MAX - CABIN_X_MIN)));
  const uY = Math.min(1, Math.max(0, (normY - CABIN_Y_MIN) / (CABIN_Y_MAX - CABIN_Y_MIN)));
  return {
    balance: Math.round((uX * 2 - 1) * STAGE_MAX),
    fader: Math.round((1 - uY * 2) * STAGE_MAX),
  };
}

/** Inverse mapping for the upright Grand Modus cabin pad (`leftPct`, `topPct` in `0..100`). */
export function cabinSoundstageToPercent(
  balance: number,
  fader: number,
): { leftPct: number; topPct: number } {
  const b = Math.min(STAGE_MAX, Math.max(STAGE_MIN, balance));
  const f = Math.min(STAGE_MAX, Math.max(STAGE_MIN, fader));
  const uX = (b / STAGE_MAX + 1) / 2;
  const uY = (1 - f / STAGE_MAX) / 2;
  return {
    leftPct: Math.round((CABIN_X_MIN + uX * (CABIN_X_MAX - CABIN_X_MIN)) * 10000) / 100,
    topPct: Math.round((CABIN_Y_MIN + uY * (CABIN_Y_MAX - CABIN_Y_MIN)) * 10000) / 100,
  };
}

/** Matches `{ balance, fader }` against {@link SOUNDSTAGE_PRESETS}, or returns `null`. */
export function detectSoundstagePreset(balance: number, fader: number): SoundstagePresetId | null {
  for (const id of ["all", "driver", "front", "rear"] as const) {
    const preset = SOUNDSTAGE_PRESETS[id];
    if (preset.balance === balance && preset.fader === fader) return id;
  }
  return null;
}

/** Formats signed decibels cleanly (`+3 dB`, `0 dB`, `-4 dB`). */
export function formatSignedDb(value: number, withUnit = true): string {
  const rounded = Math.round(value);
  const sign = rounded > 0 ? "+" : "";
  const num = `${sign}${rounded}`;
  return withUnit ? `${num} dB` : num;
}

export interface BalanceGains {
  left: number;
  right: number;
}

/** Stereo balance (`-10..+10`) mapped to linear L/R gains (`0.05..1.0`). */
export function computeBalanceGains(balance: number): BalanceGains {
  const clamped = Math.min(STAGE_MAX, Math.max(STAGE_MIN, Math.round(balance)));
  if (clamped === 0) return { left: 1, right: 1 };
  const ratio = clamped / STAGE_MAX;
  return {
    left: Math.round((ratio > 0 ? Math.max(0.05, 1 - ratio) : 1) * 100) / 100,
    right: Math.round((ratio < 0 ? Math.max(0.05, 1 + ratio) : 1) * 100) / 100,
  };
}

/**
 * Builds an `mpv` `af` lavfi filter string implementing the combined EQ + Tone + Loudness
 * curve and stereo Balance pan. Returns `""` when completely flat and centered so `mpv`
 * incurs zero filter overhead at defaults.
 */
export function buildMpvAudioFilter(dsp: AudioDspState): string {
  const filters: string[] = [];
  const gains = computeEffectiveBandGains(dsp);

  for (let i = 0; i < EQ_BANDS.length; i += 1) {
    const gain = gains[i];
    if (Math.abs(gain) < 0.05) continue;
    filters.push(`equalizer=f=${EQ_BANDS[i].freqHz}:t=q:w=1.4:g=${gain.toFixed(1)}`);
  }

  const clampedBalance = Math.min(STAGE_MAX, Math.max(STAGE_MIN, Math.round(dsp.balance)));
  if (clampedBalance !== 0) {
    const { left, right } = computeBalanceGains(clampedBalance);
    filters.push(`pan=stereo|c0=${left.toFixed(2)}*c0|c1=${right.toFixed(2)}*c1`);
  }

  if (filters.length === 0) return "";
  return `lavfi=[${filters.join(",")}]`;
}

/** Node name of the virtual PipeWire sink hosting the system-wide Audio DSP chain. */
export const PIPEWIRE_DSP_NODE_NAME = "renault_mmi_dsp";
export const PIPEWIRE_DSP_DESCRIPTION = "RenaultMMI Audio DSP";
const PIPEWIRE_EQ_Q = 1.4;

/**
 * Builds the `pw-cli set-param <id> Props '{ params = [ ... ] }'` flat key/value
 * list for live updates to the PipeWire `filter-chain` DSP node.
 */
export function buildPipewireDspParams(dsp: AudioDspState): Array<string | number> {
  const gains = computeEffectiveBandGains(dsp);
  const { left, right } = computeBalanceGains(dsp.balance);
  const params: Array<string | number> = [];

  for (let i = 0; i < EQ_BANDS.length; i += 1) {
    const gain = gains[i];
    params.push(`eq_l_${i}:Gain`, gain);
    params.push(`eq_r_${i}:Gain`, gain);
  }
  params.push("bal_l:Gain 1", left);
  params.push("bal_r:Gain 1", right);
  return params;
}

/**
 * Formats a {@link buildPipewireDspParams} list into the SPA JSON argument
 * accepted by `pw-cli set-param <nodeId> Props <arg>`.
 */
export function formatPipewirePropsArg(dsp: AudioDspState): string {
  const items = buildPipewireDspParams(dsp).map((entry) =>
    typeof entry === "string" ? JSON.stringify(entry) : Number(entry).toFixed(2),
  );
  return `{ params = [ ${items.join(" ")} ] }`;
}

function buildChannelNodes(channel: "l" | "r", gains: EqBandTuple, balanceGain: number): string {
  const eqNodes = EQ_BANDS.map(
    (band, i) => `            {
              type  = builtin
              name  = eq_${channel}_${i}
              label = bq_peaking
              control = { "Freq" = ${band.freqHz}.0 "Q" = ${PIPEWIRE_EQ_Q} "Gain" = ${gains[i].toFixed(1)} }
            }`,
  );
  const balNode = `            {
              type  = builtin
              name  = bal_${channel}
              label = mixer
              control = { "Gain 1" = ${balanceGain.toFixed(2)} }
            }`;
  return [...eqNodes, balNode].join("\n");
}

function buildChannelLinks(channel: "l" | "r"): string {
  const links: string[] = [];
  for (let i = 0; i < EQ_BANDS.length - 1; i += 1) {
    links.push(`            { output = "eq_${channel}_${i}:Out" input = "eq_${channel}_${i + 1}:In" }`);
  }
  links.push(
    `            { output = "eq_${channel}_${EQ_BANDS.length - 1}:Out" input = "bal_${channel}:In 1" }`,
  );
  return links.join("\n");
}

export interface PipewireDspConfigOptions {
  /**
   * PipeWire `node.name` of the real hardware sink (e.g. speakers / DAC / BT
   * headphones) that the DSP output feeds into. Setting this prevents
   * WirePlumber from routing `renault_mmi_dsp_out` back into the default sink
   * (`renault_mmi_dsp` itself), which would cause silence or a feedback loop.
   */
  targetSink?: string | null;
}

/**
 * Generates a standalone PipeWire `filter-chain` configuration runnable with
 * `pipewire -c <file>`. Routes audio through 7 stereo peaking EQ bands plus a
 * stereo balance mixer with zero external LADSPA plugin dependencies.
 */
export function buildPipewireDspConfig(
  dsp: AudioDspState = DEFAULT_AUDIO_DSP,
  options: PipewireDspConfigOptions = {},
): string {
  const gains = computeEffectiveBandGains(dsp);
  const { left, right } = computeBalanceGains(dsp.balance);
  const targetLine = options.targetSink
    ? `\n        target.object = ${JSON.stringify(options.targetSink)}`
    : "";

  return `context.properties = {
  log.level = 0
}

context.spa-libs = {
  audio.convert.* = audioconvert/libspa-audioconvert
  support.*       = support/libspa-support
}

context.modules = [
  { name = libpipewire-module-protocol-native }
  { name = libpipewire-module-client-node }
  { name = libpipewire-module-adapter }
  {
    name = libpipewire-module-filter-chain
    args = {
      node.description = "${PIPEWIRE_DSP_DESCRIPTION}"
      media.name       = "${PIPEWIRE_DSP_DESCRIPTION}"
      filter.graph = {
        nodes = [
${buildChannelNodes("l", gains, left)}
${buildChannelNodes("r", gains, right)}
        ]
        links = [
${buildChannelLinks("l")}
${buildChannelLinks("r")}
        ]
        inputs  = [ "eq_l_0:In" "eq_r_0:In" ]
        outputs = [ "bal_l:Out" "bal_r:Out" ]
      }
      capture.props = {
        node.name   = "${PIPEWIRE_DSP_NODE_NAME}"
        media.class = Audio/Sink
        audio.position = [ FL FR ]
      }
      playback.props = {
        node.name    = "${PIPEWIRE_DSP_NODE_NAME}_out"
        node.passive = true
        node.dont-reconnect = true
        audio.position = [ FL FR ]${targetLine}
      }
    }
  }
]
`;
}
