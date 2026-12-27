/**
 * Extensible Web Audio PDC synthesizer & beeper scheduler.
 *
 * Designed around a pluggable {@link ParkingSoundPack} registry so new
 * synthesized instruments OR decoded `.wav`/`.ogg` sample packs can be
 * registered without touching the cadence scheduler or UI.
 *
 * Built-in sound packs:
 *  - `oem_beep`   — crisp BMW/Renault-style PDC tone (continuous hold < 35 cm)
 *  - `soft_chime` — warm bell-like harmonic chime
 *  - `piano`      — additive electric/acoustic piano strike with velocity brightness
 *  - `guitar`     — physical Karplus-Strong plucked string synthesis
 *  - `arcade`     — playful 8-bit retro pulse synth
 */
import {
  DEFAULT_PARKING_SOUND_ID,
  PARKING_PITCH_MAX,
  PARKING_PITCH_MIN,
  type ParkingSoundId,
} from "@shared/parking-audio";
import { canScheduleRing } from "@/lib/phone/chime";
import { resolveBeepCadence } from "./sensors";

export interface PulseOptions {
  /** Base frequency in Hz after pitch transposition. */
  frequencyHz: number;
  /** Normalized urgency `0 … 1`. */
  urgency: number;
  /** Suggested note/beep duration in seconds. */
  durationS: number;
  /** Master gain (`0 … 1`). */
  gain: number;
}

export interface ContinuousOptions {
  frequencyHz: number;
  gain: number;
}

export interface ParkingSoundPack {
  readonly id: ParkingSoundId;
  /** Base reference frequency (Hz) at pitch `0 st`. */
  readonly baseFrequencyHz: number;
  /** Triggers one discrete PDC pulse/note. */
  triggerPulse(ctx: AudioContext, dest: GainNode, opts: PulseOptions): void;
  /**
   * Optional true continuous tone for critical distance (`≤ 35 cm`).
   * Packs without this (e.g. plucked guitar / piano) automatically fall back
   * to a rapid musical cadence so they still sound natural.
   */
  startContinuous?(ctx: AudioContext, dest: GainNode, opts: ContinuousOptions): () => void;
}

const SEMITONE_RATIO = Math.pow(2, 1 / 12);

/** Transposes a frequency by `semitones` (clamped to `-6 … +6`). */
export function transposeFrequencyHz(baseHz: number, semitones: number): number {
  const clamped = Math.max(PARKING_PITCH_MIN, Math.min(PARKING_PITCH_MAX, semitones));
  return Math.round(baseHz * Math.pow(SEMITONE_RATIO, clamped) * 100) / 100;
}

/** Maps a `10 … 100 %` setting into a comfortable Web Audio linear gain (`0.03 … 0.28`). */
export function volumePctToGain(volumePct: number): number {
  const norm = Math.max(0, Math.min(100, volumePct)) / 100;
  return Math.round((0.02 + norm * norm * 0.26) * 1000) / 1000;
}

/* -------------------------------------------------------------------------- */
/* Built-in sound packs                                                       */
/* -------------------------------------------------------------------------- */

const oemBeepPack: ParkingSoundPack = {
  id: "oem_beep",
  baseFrequencyHz: 1180,
  triggerPulse(ctx, dest, { frequencyHz, durationS, gain }) {
    const now = ctx.currentTime + 0.005;
    const stop = now + Math.max(0.055, Math.min(0.11, durationS));
    const osc = ctx.createOscillator();
    const harm = ctx.createOscillator();
    const harmGain = ctx.createGain();
    const env = ctx.createGain();

    osc.type = "sine";
    osc.frequency.setValueAtTime(frequencyHz, now);
    harm.type = "triangle";
    harm.frequency.setValueAtTime(frequencyHz * 2, now);
    harmGain.gain.setValueAtTime(0.14, now);

    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(gain, now + 0.008);
    env.gain.setValueAtTime(gain, stop - 0.012);
    env.gain.linearRampToValueAtTime(0.0001, stop);

    osc.connect(env);
    harm.connect(harmGain).connect(env);
    env.connect(dest);

    osc.start(now);
    harm.start(now);
    osc.stop(stop + 0.005);
    harm.stop(stop + 0.005);
  },
  startContinuous(ctx, dest, { frequencyHz, gain }) {
    const now = ctx.currentTime + 0.005;
    const osc = ctx.createOscillator();
    const harm = ctx.createOscillator();
    const harmGain = ctx.createGain();
    const env = ctx.createGain();

    osc.type = "sine";
    osc.frequency.setValueAtTime(frequencyHz, now);
    harm.type = "triangle";
    harm.frequency.setValueAtTime(frequencyHz * 2, now);
    harmGain.gain.setValueAtTime(0.14, now);

    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(gain * 0.9, now + 0.02);

    osc.connect(env);
    harm.connect(harmGain).connect(env);
    env.connect(dest);

    osc.start(now);
    harm.start(now);

    return () => {
      const t = ctx.currentTime;
      try {
        env.gain.cancelScheduledValues(t);
        env.gain.setValueAtTime(env.gain.value, t);
        env.gain.linearRampToValueAtTime(0.0001, t + 0.025);
        osc.stop(t + 0.03);
        harm.stop(t + 0.03);
      } catch {
        // already stopped
      }
    };
  },
};

const softChimePack: ParkingSoundPack = {
  id: "soft_chime",
  baseFrequencyHz: 784, // G5
  triggerPulse(ctx, dest, { frequencyHz, urgency, gain }) {
    const now = ctx.currentTime + 0.005;
    const decay = 0.24 - urgency * 0.1;
    const ratios = [1, 1.5, 2.0]; // root + fifth + octave
    const weights = [1, 0.35, 0.2];

    ratios.forEach((ratio, idx) => {
      const osc = ctx.createOscillator();
      const env = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(frequencyHz * ratio, now);

      const peak = gain * weights[idx];
      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(peak, now + 0.01);
      env.gain.exponentialRampToValueAtTime(0.0001, now + decay);

      osc.connect(env).connect(dest);
      osc.start(now);
      osc.stop(now + decay + 0.01);
    });
  },
};

const pianoPack: ParkingSoundPack = {
  id: "piano",
  baseFrequencyHz: 523.25, // C5
  triggerPulse(ctx, dest, { frequencyHz, urgency, gain }) {
    const now = ctx.currentTime + 0.005;
    // Climb up a C-major pentatonic step as obstacle gets closer!
    const pentatonicOffsets = [0, 2, 4, 7, 9];
    const step = pentatonicOffsets[Math.min(4, Math.floor(urgency * 4.99))];
    const noteHz = frequencyHz * Math.pow(SEMITONE_RATIO, step);
    const decay = 0.34 - urgency * 0.14;

    // Additive piano timbre: fundamental + 2nd/3rd/4th partials with faster upper decay.
    const partials: readonly { mult: number; amp: number; decayMul: number }[] = [
      { mult: 1, amp: 1.0, decayMul: 1.0 },
      { mult: 2, amp: 0.48, decayMul: 0.72 },
      { mult: 3, amp: 0.22, decayMul: 0.5 },
      { mult: 4, amp: 0.11, decayMul: 0.35 },
    ];

    for (const p of partials) {
      const osc = ctx.createOscillator();
      const env = ctx.createGain();
      osc.type = p.mult === 1 ? "triangle" : "sine";
      osc.frequency.setValueAtTime(noteHz * p.mult, now);

      const pDecay = Math.max(0.06, decay * p.decayMul);
      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(gain * p.amp * 0.85, now + 0.004);
      env.gain.exponentialRampToValueAtTime(0.0001, now + pDecay);

      osc.connect(env).connect(dest);
      osc.start(now);
      osc.stop(now + pDecay + 0.015);
    }
  },
};

/**
 * Physical Karplus-Strong plucked guitar string synthesis rendered into a short
 * AudioBuffer — sounds genuinely like an acoustic/nylon guitar pluck with zero
 * audio assets.
 */
function createKarplusStrongBuffer(
  ctx: AudioContext,
  frequencyHz: number,
  durationS: number,
  damping = 0.992,
): AudioBuffer {
  const sampleRate = ctx.sampleRate;
  const length = Math.max(1, Math.floor(sampleRate * durationS));
  const buffer = ctx.createBuffer(1, length, sampleRate);
  const output = buffer.getChannelData(0);

  const period = Math.max(2, Math.round(sampleRate / Math.max(60, frequencyHz)));
  const ring = new Float32Array(period);

  // Deterministic pseudo-random excitation burst (no Math.random jitter spikes).
  let seed = 0x51a7c3;
  for (let i = 0; i < period; i += 1) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    ring[i] = (seed / 0xffffffff) * 2 - 1;
  }

  let ptr = 0;
  for (let i = 0; i < length; i += 1) {
    const nextPtr = (ptr + 1) % period;
    const sample = ring[ptr];
    output[i] = sample;
    // Classic 2-point low-pass averaging filter along the delay line.
    ring[ptr] = 0.5 * (sample + ring[nextPtr]) * damping;
    ptr = nextPtr;
  }

  return buffer;
}

const guitarPack: ParkingSoundPack = {
  id: "guitar",
  baseFrequencyHz: 329.63, // E4 (high-E guitar string)
  triggerPulse(ctx, dest, { frequencyHz, urgency, gain }) {
    const now = ctx.currentTime + 0.005;
    const chordSteps = [0, 4, 7, 12]; // E major / octave rise with urgency
    const step = chordSteps[Math.min(3, Math.floor(urgency * 3.99))];
    const noteHz = frequencyHz * Math.pow(SEMITONE_RATIO, step);
    const dur = 0.42 - urgency * 0.16;

    const buffer = createKarplusStrongBuffer(ctx, noteHz, dur, 0.993 - urgency * 0.004);
    const src = ctx.createBufferSource();
    const env = ctx.createGain();
    src.buffer = buffer;

    env.gain.setValueAtTime(gain * 1.15, now);
    env.gain.setValueAtTime(gain * 1.15, now + dur * 0.72);
    env.gain.linearRampToValueAtTime(0.0001, now + dur);

    src.connect(env).connect(dest);
    src.start(now);
    src.stop(now + dur + 0.01);
  },
};

const arcadePack: ParkingSoundPack = {
  id: "arcade",
  baseFrequencyHz: 660, // E5
  triggerPulse(ctx, dest, { frequencyHz, urgency, durationS, gain }) {
    const now = ctx.currentTime + 0.005;
    const dur = Math.max(0.055, Math.min(0.11, durationS));
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const env = ctx.createGain();

    osc.type = "square";
    const startHz = frequencyHz * (1 + urgency * 0.35);
    osc.frequency.setValueAtTime(startHz, now);
    osc.frequency.exponentialRampToValueAtTime(startHz * 1.18, now + dur * 0.6);

    filter.type = "lowpass";
    filter.frequency.setValueAtTime(2400, now);

    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(gain * 0.55, now + 0.005);
    env.gain.setValueAtTime(gain * 0.55, now + dur - 0.01);
    env.gain.linearRampToValueAtTime(0.0001, now + dur);

    osc.connect(filter).connect(env).connect(dest);
    osc.start(now);
    osc.stop(now + dur + 0.01);
  },
};

/* -------------------------------------------------------------------------- */
/* Extensible registry                                                        */
/* -------------------------------------------------------------------------- */

const registry = new Map<ParkingSoundId, ParkingSoundPack>([
  [oemBeepPack.id, oemBeepPack],
  [softChimePack.id, softChimePack],
  [pianoPack.id, pianoPack],
  [guitarPack.id, guitarPack],
  [arcadePack.id, arcadePack],
]);

/** Registers or overrides a sound pack (ready for future synth or WAV sample packs). */
export function registerParkingSoundPack(pack: ParkingSoundPack): void {
  registry.set(pack.id, pack);
}

/** Resolves a sound pack by id, falling back to `oem_beep`. */
export function getParkingSoundPack(id: ParkingSoundId): ParkingSoundPack {
  return registry.get(id) ?? registry.get(DEFAULT_PARKING_SOUND_ID)!;
}

/** Lists every registered sound pack id. */
export function listParkingSoundPacks(): ParkingSoundId[] {
  return Array.from(registry.keys());
}

/* -------------------------------------------------------------------------- */
/* Live preview helper (Settings subpage)                                     */
/* -------------------------------------------------------------------------- */

export interface PreviewOptions {
  soundType: ParkingSoundId;
  pitchSemitones: number;
  volumePct: number;
  /** Optional distance cm (`120` = far, `70` = mid, `25` = near). Default `85`. */
  distanceCm?: number;
  /** Number of pulses to play in the preview burst. Default `1`. */
  pulses?: number;
}

/** Plays a short one-shot preview burst of the selected sound pack and pitch. */
export function previewParkingSound(options: PreviewOptions): () => void {
  if (typeof AudioContext === "undefined") return () => undefined;

  const ctx = new AudioContext();
  const master = ctx.createGain();
  master.gain.value = 1;
  master.connect(ctx.destination);

  const pack = getParkingSoundPack(options.soundType);
  const frequencyHz = transposeFrequencyHz(pack.baseFrequencyHz, options.pitchSemitones);
  const gain = volumePctToGain(options.volumePct);
  const cadence = resolveBeepCadence(options.distanceCm ?? 85);
  const timers: number[] = [];
  let stopContinuous: (() => void) | null = null;
  let closed = false;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    for (const t of timers) window.clearTimeout(t);
    stopContinuous?.();
    stopContinuous = null;
    void ctx.close().catch(() => undefined);
  };

  const run = () => {
    if (closed || !canScheduleRing(ctx.state)) return;

    if (cadence.continuous && pack.startContinuous) {
      stopContinuous = pack.startContinuous(ctx, master, { frequencyHz, gain });
      timers.push(window.setTimeout(cleanup, 650));
      return;
    }

    const pulses = Math.max(1, options.pulses ?? (cadence.continuous ? 4 : 1));
    const stepMs = cadence.continuous ? 115 : Math.max(130, cadence.intervalMs);

    for (let i = 0; i < pulses; i += 1) {
      timers.push(
        window.setTimeout(() => {
          if (closed) return;
          pack.triggerPulse(ctx, master, {
            frequencyHz,
            urgency: cadence.urgency,
            durationS: 0.1,
            gain,
          });
        }, i * stepMs),
      );
    }

    timers.push(window.setTimeout(cleanup, pulses * stepMs + 500));
  };

  if (canScheduleRing(ctx.state)) {
    run();
  } else {
    void ctx.resume().then(run, () => cleanup());
  }

  return cleanup;
}

/**
 * Plays a short confirmation chime in the selected sound pack's voice when
 * reverse gear is engaged, confirming that PDC sensors are active.
 */
export function playEngagementChime(options: {
  soundType: ParkingSoundId;
  pitchSemitones: number;
  volumePct: number;
}): () => void {
  if (typeof AudioContext === "undefined") return () => undefined;

  const ctx = new AudioContext();
  const master = ctx.createGain();
  master.gain.value = 1;
  master.connect(ctx.destination);

  const pack = getParkingSoundPack(options.soundType);
  const frequencyHz = transposeFrequencyHz(pack.baseFrequencyHz, options.pitchSemitones);
  const gain = volumePctToGain(options.volumePct) * 0.9;
  let timer: number | null = null;
  let closed = false;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    if (timer !== null) window.clearTimeout(timer);
    void ctx.close().catch(() => undefined);
  };

  const fire = () => {
    if (closed || !canScheduleRing(ctx.state)) return;
    pack.triggerPulse(ctx, master, {
      frequencyHz,
      urgency: 0.25,
      durationS: 0.14,
      gain,
    });
    timer = window.setTimeout(cleanup, 520);
  };

  if (canScheduleRing(ctx.state)) {
    fire();
  } else {
    void ctx.resume().then(fire, () => cleanup());
  }

  return cleanup;
}

/* -------------------------------------------------------------------------- */
/* Continuous PDC Beeper Controller (used by ParkingCoordinator)              */
/* -------------------------------------------------------------------------- */

export interface ParkingBeeperConfig {
  active: boolean;
  closestCm: number | null;
  soundType: ParkingSoundId;
  pitchSemitones: number;
  volumePct: number;
}

/**
 * Stateful PDC acoustic controller. Keeps one AudioContext alive while active,
 * adapts pulse interval smoothly as obstacles approach, and switches to
 * continuous tone (or fast musical pulse) below `35 cm`.
 */
export class ParkingBeeper {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private timer: number | null = null;
  private stopContinuous: (() => void) | null = null;
  private continuousKey: string | null = null;
  private config: ParkingBeeperConfig = {
    active: false,
    closestCm: null,
    soundType: DEFAULT_PARKING_SOUND_ID,
    pitchSemitones: 0,
    volumePct: 70,
  };

  update(next: ParkingBeeperConfig): void {
    const prev = this.config;
    this.config = next;

    const cadence = next.active ? resolveBeepCadence(next.closestCm) : { active: false, continuous: false, intervalMs: 0, urgency: 0 };

    if (!cadence.active) {
      this.silence();
      return;
    }

    const ctx = this.ensureContext();
    if (!ctx || !this.master) return;

    const pack = getParkingSoundPack(next.soundType);
    const frequencyHz = transposeFrequencyHz(pack.baseFrequencyHz, next.pitchSemitones);
    const gain = volumePctToGain(next.volumePct);

    if (cadence.continuous && pack.startContinuous) {
      this.clearTimer();
      const key = `${pack.id}:${frequencyHz}:${gain}`;
      if (this.continuousKey !== key) {
        this.stopContinuous?.();
        this.stopContinuous = null;
        this.continuousKey = key;
        const start = () => {
          if (!this.ctx || !this.master || this.continuousKey !== key) return;
          if (!canScheduleRing(this.ctx.state)) return;
          this.stopContinuous = pack.startContinuous!(this.ctx, this.master, { frequencyHz, gain });
        };
        if (canScheduleRing(ctx.state)) start();
        else void ctx.resume().then(start, () => undefined);
      }
      return;
    }

    // Discrete pulsing (or fast repeat for plucked packs in continuous zone)
    if (this.stopContinuous) {
      this.stopContinuous();
      this.stopContinuous = null;
      this.continuousKey = null;
    }

    const wasInactive = !prev.active || !resolveBeepCadence(prev.closestCm).active;
    if (this.timer === null || wasInactive) {
      this.clearTimer();
      this.fireAndSchedule();
    }
  }

  dispose(): void {
    this.silence();
    if (this.ctx) {
      void this.ctx.close().catch(() => undefined);
      this.ctx = null;
      this.master = null;
    }
  }

  private ensureContext(): AudioContext | null {
    if (typeof AudioContext === "undefined") return null;
    if (!this.ctx) {
      this.ctx = new AudioContext();
      this.master = this.ctx.createGain();
      this.master.gain.value = 1;
      this.master.connect(this.ctx.destination);
    }
    return this.ctx;
  }

  private fireAndSchedule(): void {
    const cadence = this.config.active
      ? resolveBeepCadence(this.config.closestCm)
      : { active: false, continuous: false, intervalMs: 0, urgency: 0 };

    if (!cadence.active) {
      this.silence();
      return;
    }

    const ctx = this.ensureContext();
    if (!ctx || !this.master) return;

    const pack = getParkingSoundPack(this.config.soundType);
    const frequencyHz = transposeFrequencyHz(pack.baseFrequencyHz, this.config.pitchSemitones);
    const gain = volumePctToGain(this.config.volumePct);

    const trigger = () => {
      if (!this.ctx || !this.master || !canScheduleRing(this.ctx.state)) return;
      pack.triggerPulse(this.ctx, this.master, {
        frequencyHz,
        urgency: cadence.urgency,
        durationS: 0.095,
        gain,
      });
    };

    if (canScheduleRing(ctx.state)) trigger();
    else void ctx.resume().then(trigger, () => undefined);

    const nextDelay = Math.max(95, cadence.intervalMs);
    this.timer = window.setTimeout(() => {
      this.timer = null;
      this.fireAndSchedule();
    }, nextDelay);
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      window.clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private silence(): void {
    this.clearTimer();
    if (this.stopContinuous) {
      this.stopContinuous();
      this.stopContinuous = null;
      this.continuousKey = null;
    }
  }
}
