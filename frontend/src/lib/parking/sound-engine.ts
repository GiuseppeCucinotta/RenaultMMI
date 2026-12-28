/**
 * Extensible Web Audio PDC synthesizer & beeper scheduler.
 *
 * Designed around a pluggable {@link ParkingSoundPack} registry so new
 * synthesized instruments OR decoded `.wav`/`.ogg` sample packs can be
 * registered without touching the cadence scheduler or UI.
 *
 * All playback (previews, engagement chime, and continuous PDC beeper) shares a
 * single lazy {@link AudioContext} routed through a gentle limiter/compressor
 * (`DynamicsCompressorNode`) that auto-suspends after brief inactivity and
 * unlocks automatically on the first user gesture.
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
const IDLE_SUSPEND_MS = 600;
const MAX_KARPLUS_CACHE_ENTRIES = 48;

type TimerHandle = ReturnType<typeof globalThis.setTimeout>;

function nowMonotonicMs(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

/** Transposes a frequency by `semitones` (clamped to `-6 … +6`). */
export function transposeFrequencyHz(baseHz: number, semitones: number): number {
  const clamped = Math.max(PARKING_PITCH_MIN, Math.min(PARKING_PITCH_MAX, semitones));
  return Math.round(baseHz * Math.pow(SEMITONE_RATIO, clamped) * 100) / 100;
}

/**
 * Maps a `0 … 100 %` setting into a comfortable Web Audio linear gain (`0` at `≤ 0`,
 * `0.023 … 0.28` across `10 … 100 %`).
 */
export function volumePctToGain(volumePct: number): number {
  if (!Number.isFinite(volumePct) || volumePct <= 0) return 0;
  const norm = Math.min(100, volumePct) / 100;
  return Math.round((0.02 + norm * norm * 0.26) * 1000) / 1000;
}

/* -------------------------------------------------------------------------- */
/* Shared lazy AudioContext + DynamicsCompressorNode                          */
/* -------------------------------------------------------------------------- */

interface SharedAudioGraph {
  readonly ctx: AudioContext;
  readonly master: GainNode;
}

class SharedPdcAudio {
  private ctx: AudioContext | null = null;
  private ctxCtor: (typeof AudioContext) | null = null;
  private master: GainNode | null = null;
  private activeUsers = 0;
  private suspendTimer: TimerHandle | null = null;
  private unlockHandler: (() => void) | null = null;
  private readonly unlockListeners = new Set<() => void>();

  acquire(): SharedAudioGraph | null {
    if (typeof AudioContext === "undefined") return null;

    this.clearSuspendTimer();

    if (!this.ctx || this.ctx.state === "closed" || this.ctxCtor !== AudioContext) {
      this.detachUnlockListeners();
      const ctx = new AudioContext();
      const master = ctx.createGain();
      master.gain.value = 1;

      if (typeof ctx.createDynamicsCompressor === "function") {
        const compressor = ctx.createDynamicsCompressor();
        compressor.threshold.value = -12;
        compressor.knee.value = 12;
        compressor.ratio.value = 4;
        compressor.attack.value = 0.003;
        compressor.release.value = 0.15;
        master.connect(compressor);
        compressor.connect(ctx.destination);
      } else {
        master.connect(ctx.destination);
      }

      this.ctx = ctx;
      this.ctxCtor = AudioContext;
      this.master = master;
    }

    this.activeUsers += 1;

    if (this.ctx.state === "suspended") {
      this.ensureUnlockListener();
      void this.ctx.resume().then(
        () => {
          if (this.ctx && canScheduleRing(this.ctx.state)) {
            this.detachUnlockListeners();
            this.notifyUnlocked();
          }
        },
        () => undefined,
      );
    }

    return { ctx: this.ctx, master: this.master! };
  }

  release(): void {
    this.activeUsers = Math.max(0, this.activeUsers - 1);
    if (this.activeUsers > 0) return;

    this.detachUnlockListeners();
    this.clearSuspendTimer();

    const ctx = this.ctx;
    if (!ctx || ctx.state === "closed") return;

    this.suspendTimer = globalThis.setTimeout(() => {
      this.suspendTimer = null;
      if (this.activeUsers > 0 || !this.ctx || this.ctx !== ctx) return;
      if (ctx.state === "running" && typeof ctx.suspend === "function") {
        void ctx.suspend().catch(() => undefined);
      }
    }, IDLE_SUSPEND_MS);
    if (
      typeof this.suspendTimer === "object" &&
      this.suspendTimer !== null &&
      "unref" in this.suspendTimer &&
      typeof this.suspendTimer.unref === "function"
    ) {
      this.suspendTimer.unref();
    }
  }

  getCurrent(): SharedAudioGraph | null {
    if (!this.ctx || !this.master || this.ctx.state === "closed") return null;
    if (typeof AudioContext !== "undefined" && this.ctxCtor !== AudioContext) return null;
    return { ctx: this.ctx, master: this.master };
  }

  onUnlocked(listener: () => void): () => void {
    this.unlockListeners.add(listener);
    return () => {
      this.unlockListeners.delete(listener);
    };
  }

  ensureUnlockListener(): void {
    if (this.unlockHandler || typeof window === "undefined") return;
    if (!this.ctx || this.ctx.state !== "suspended") return;

    const unlock = () => {
      this.detachUnlockListeners();
      if (!this.ctx || this.ctx.state === "closed" || this.activeUsers <= 0) return;
      void this.ctx.resume().then(
        () => {
          if (this.ctx && canScheduleRing(this.ctx.state)) {
            this.notifyUnlocked();
          } else if (this.activeUsers > 0) {
            this.ensureUnlockListener();
          }
        },
        () => undefined,
      );
    };

    this.unlockHandler = unlock;
    window.addEventListener("pointerdown", unlock, { capture: true, passive: true });
    window.addEventListener("keydown", unlock, { capture: true, passive: true });
  }

  private clearSuspendTimer(): void {
    if (this.suspendTimer !== null) {
      globalThis.clearTimeout(this.suspendTimer);
      this.suspendTimer = null;
    }
  }

  private detachUnlockListeners(): void {
    if (!this.unlockHandler || typeof window === "undefined") return;
    window.removeEventListener("pointerdown", this.unlockHandler, { capture: true });
    window.removeEventListener("keydown", this.unlockHandler, { capture: true });
    this.unlockHandler = null;
  }

  private notifyUnlocked(): void {
    for (const listener of this.unlockListeners) {
      listener();
    }
  }
}

const sharedPdcAudio = new SharedPdcAudio();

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

    let remaining = 2;
    const onEnded = () => {
      remaining -= 1;
      if (remaining <= 0) {
        osc.disconnect();
        harm.disconnect();
        harmGain.disconnect();
        env.disconnect();
      }
    };
    osc.onended = onEnded;
    harm.onended = onEnded;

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

    let remaining = 2;
    const disconnectAll = () => {
      osc.disconnect();
      harm.disconnect();
      harmGain.disconnect();
      env.disconnect();
    };
    const onEnded = () => {
      remaining -= 1;
      if (remaining <= 0) disconnectAll();
    };
    osc.onended = onEnded;
    harm.onended = onEnded;

    osc.start(now);
    harm.start(now);

    let stopped = false;
    return () => {
      if (stopped) return;
      stopped = true;
      const t = ctx.currentTime;
      try {
        const gainParam = env.gain as AudioParam & {
          cancelAndHoldAtTime?: (cancelTime: number) => AudioParam;
        };
        if (typeof gainParam.cancelAndHoldAtTime === "function") {
          gainParam.cancelAndHoldAtTime(t);
        } else {
          gainParam.cancelScheduledValues(t);
          gainParam.setValueAtTime(Math.max(0.0001, gainParam.value), t);
        }
        gainParam.linearRampToValueAtTime(0.0001, t + 0.025);
        osc.stop(t + 0.03);
        harm.stop(t + 0.03);
      } catch {
        disconnectAll();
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
      osc.onended = () => {
        osc.disconnect();
        env.disconnect();
      };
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
      osc.onended = () => {
        osc.disconnect();
        env.disconnect();
      };
      osc.start(now);
      osc.stop(now + pDecay + 0.015);
    }
  },
};

const karplusBufferCaches = new WeakMap<AudioContext, Map<string, AudioBuffer>>();

/**
 * Physical Karplus-Strong plucked guitar string synthesis rendered into a short
 * AudioBuffer — sounds genuinely like an acoustic/nylon guitar pluck with zero
 * audio assets. Cached in a bounded per-context Map to avoid repeated synthesis
 * on the main thread during fast PDC cadences.
 */
function getKarplusStrongBuffer(
  ctx: AudioContext,
  frequencyHz: number,
  durationS: number,
  damping = 0.992,
): AudioBuffer {
  let cache = karplusBufferCaches.get(ctx);
  if (!cache) {
    cache = new Map();
    karplusBufferCaches.set(ctx, cache);
  }

  const key = `${ctx.sampleRate}:${Math.round(frequencyHz * 10)}:${Math.round(durationS * 100)}`;
  const cached = cache.get(key);
  if (cached) {
    // Refresh LRU order
    cache.delete(key);
    cache.set(key, cached);
    return cached;
  }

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

  if (cache.size >= MAX_KARPLUS_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) cache.delete(oldestKey);
  }
  cache.set(key, buffer);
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

    const buffer = getKarplusStrongBuffer(ctx, noteHz, dur, 0.993 - urgency * 0.004);
    const src = ctx.createBufferSource();
    const env = ctx.createGain();
    src.buffer = buffer;

    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(gain * 1.15, now + 0.003);
    env.gain.setValueAtTime(gain * 1.15, now + dur * 0.72);
    env.gain.linearRampToValueAtTime(0.0001, now + dur);

    src.connect(env).connect(dest);
    src.onended = () => {
      src.disconnect();
      env.disconnect();
    };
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
    osc.onended = () => {
      osc.disconnect();
      filter.disconnect();
      env.disconnect();
    };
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
  const gain = volumePctToGain(options.volumePct);
  if (gain <= 0) return () => undefined;

  const audio = sharedPdcAudio.acquire();
  if (!audio) return () => undefined;

  const pack = getParkingSoundPack(options.soundType);
  const frequencyHz = transposeFrequencyHz(pack.baseFrequencyHz, options.pitchSemitones);
  const cadence = resolveBeepCadence(options.distanceCm ?? 85);
  const timers: TimerHandle[] = [];
  let stopContinuous: (() => void) | null = null;
  let closed = false;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    for (const t of timers) globalThis.clearTimeout(t);
    stopContinuous?.();
    stopContinuous = null;
    sharedPdcAudio.release();
  };

  const run = () => {
    if (closed || !canScheduleRing(audio.ctx.state)) return;

    if (cadence.continuous && pack.startContinuous) {
      stopContinuous = pack.startContinuous(audio.ctx, audio.master, { frequencyHz, gain });
      timers.push(globalThis.setTimeout(cleanup, 650));
      return;
    }

    const pulses = Math.max(1, options.pulses ?? (cadence.continuous ? 4 : 1));
    const stepMs = cadence.continuous ? 115 : Math.max(130, cadence.intervalMs);

    for (let i = 0; i < pulses; i += 1) {
      timers.push(
        globalThis.setTimeout(() => {
          if (closed || !canScheduleRing(audio.ctx.state)) return;
          pack.triggerPulse(audio.ctx, audio.master, {
            frequencyHz,
            urgency: cadence.urgency,
            durationS: 0.1,
            gain,
          });
        }, i * stepMs),
      );
    }

    timers.push(globalThis.setTimeout(cleanup, pulses * stepMs + 500));
  };

  if (canScheduleRing(audio.ctx.state)) {
    run();
  } else {
    void audio.ctx.resume().then(
      () => {
        if (canScheduleRing(audio.ctx.state)) run();
        else cleanup();
      },
      () => cleanup(),
    );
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
  const gain = volumePctToGain(options.volumePct) * 0.9;
  if (gain <= 0) return () => undefined;

  const audio = sharedPdcAudio.acquire();
  if (!audio) return () => undefined;

  const pack = getParkingSoundPack(options.soundType);
  const frequencyHz = transposeFrequencyHz(pack.baseFrequencyHz, options.pitchSemitones);
  let timer: TimerHandle | null = null;
  let closed = false;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    if (timer !== null) globalThis.clearTimeout(timer);
    sharedPdcAudio.release();
  };

  const fire = () => {
    if (closed || !canScheduleRing(audio.ctx.state)) return;
    pack.triggerPulse(audio.ctx, audio.master, {
      frequencyHz,
      urgency: 0.25,
      durationS: 0.14,
      gain,
    });
    timer = globalThis.setTimeout(cleanup, 520);
  };

  if (canScheduleRing(audio.ctx.state)) {
    fire();
  } else {
    void audio.ctx.resume().then(
      () => {
        if (canScheduleRing(audio.ctx.state)) fire();
        else cleanup();
      },
      () => cleanup(),
    );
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
 * Stateful PDC acoustic controller. Acquires a lease on the shared Web Audio
 * engine while active, adapts pulse interval smoothly (including immediate
 * rescheduling on fast obstacle approaches), and switches to continuous tone
 * (or fast musical pulse) below `35 cm`.
 */
export class ParkingBeeper {
  private holdingLease = false;
  private unsubscribeUnlock: (() => void) | null = null;
  private timer: TimerHandle | null = null;
  private lastPulseAtMs: number | null = null;
  private scheduledFireAtMs: number | null = null;
  private pulseDroppedWhileSuspended = false;
  private stopContinuous: (() => void) | null = null;
  private continuousKey: string | null = null;
  private pendingContinuousKey: string | null = null;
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

    const gain = volumePctToGain(next.volumePct);
    const cadence =
      next.active && gain > 0
        ? resolveBeepCadence(next.closestCm)
        : { active: false, continuous: false, intervalMs: 0, urgency: 0 };

    if (!cadence.active) {
      this.silence();
      return;
    }

    const audio = this.ensureAudio();
    if (!audio) return;

    const pack = getParkingSoundPack(next.soundType);
    const frequencyHz = transposeFrequencyHz(pack.baseFrequencyHz, next.pitchSemitones);

    if (cadence.continuous && pack.startContinuous) {
      this.clearTimer();
      this.pulseDroppedWhileSuspended = false;
      const key = `${pack.id}:${frequencyHz}:${gain}`;
      if (this.continuousKey === key && this.stopContinuous !== null) {
        return;
      }
      if (this.pendingContinuousKey === key && !canScheduleRing(audio.ctx.state)) {
        sharedPdcAudio.ensureUnlockListener();
        return;
      }

      this.stopContinuous?.();
      this.stopContinuous = null;
      this.continuousKey = null;
      this.pendingContinuousKey = key;

      const start = () => {
        if (!this.holdingLease || this.pendingContinuousKey !== key) return;
        const current = sharedPdcAudio.getCurrent();
        if (!current || !canScheduleRing(current.ctx.state)) {
          this.pendingContinuousKey = null;
          sharedPdcAudio.ensureUnlockListener();
          return;
        }
        this.pendingContinuousKey = null;
        this.continuousKey = key;
        this.stopContinuous = pack.startContinuous!(current.ctx, current.master, {
          frequencyHz,
          gain,
        });
      };

      if (canScheduleRing(audio.ctx.state)) {
        start();
      } else {
        sharedPdcAudio.ensureUnlockListener();
        void audio.ctx.resume().then(start, () => {
          if (this.pendingContinuousKey === key) this.pendingContinuousKey = null;
        });
      }
      return;
    }

    // Discrete pulsing (or fast repeat for plucked packs in continuous zone)
    const wasContinuous = this.stopContinuous !== null || this.pendingContinuousKey !== null;
    this.pendingContinuousKey = null;
    if (this.stopContinuous) {
      this.stopContinuous();
      this.stopContinuous = null;
      this.continuousKey = null;
    }

    const prevGain = volumePctToGain(prev.volumePct);
    const wasInactive =
      !prev.active || prevGain <= 0 || !resolveBeepCadence(prev.closestCm).active;

    if (this.timer === null || wasInactive || wasContinuous) {
      this.clearTimer();
      this.fireAndSchedule();
      return;
    }

    // Fast-approach shortening: if the closer obstacle requires an earlier pulse than
    // currently scheduled, cancel and reschedule (or fire immediately if already overdue).
    const nextInterval = Math.max(95, cadence.intervalMs);
    const now = nowMonotonicMs();
    const lastAt = this.lastPulseAtMs ?? now;
    const desiredFireAt = lastAt + nextInterval;

    if (this.scheduledFireAtMs !== null && desiredFireAt < this.scheduledFireAtMs) {
      this.clearTimer();
      const remaining = desiredFireAt - now;
      if (remaining <= 0) {
        this.fireAndSchedule();
      } else {
        this.scheduledFireAtMs = desiredFireAt;
        this.timer = globalThis.setTimeout(() => {
          this.timer = null;
          this.scheduledFireAtMs = null;
          this.fireAndSchedule();
        }, remaining);
      }
    }
  }

  dispose(): void {
    this.silence();
  }

  private ensureAudio(): SharedAudioGraph | null {
    if (this.holdingLease) {
      const current = sharedPdcAudio.getCurrent();
      if (current) return current;
      // Context was closed or replaced externally — reacquire cleanly.
      this.releaseLease();
    }
    const acquired = sharedPdcAudio.acquire();
    if (!acquired) return null;
    this.holdingLease = true;
    this.unsubscribeUnlock = sharedPdcAudio.onUnlocked(() => this.handleAudioUnlocked());
    return acquired;
  }

  private handleAudioUnlocked(): void {
    if (!this.holdingLease || !this.config.active) return;
    if (this.pulseDroppedWhileSuspended) {
      this.pulseDroppedWhileSuspended = false;
      this.clearTimer();
      this.fireAndSchedule();
      return;
    }
    this.update(this.config);
  }

  private fireAndSchedule(): void {
    const gain = volumePctToGain(this.config.volumePct);
    const cadence =
      this.config.active && gain > 0
        ? resolveBeepCadence(this.config.closestCm)
        : { active: false, continuous: false, intervalMs: 0, urgency: 0 };

    if (!cadence.active) {
      this.silence();
      return;
    }

    const pack = getParkingSoundPack(this.config.soundType);
    if (cadence.continuous && pack.startContinuous) {
      this.update(this.config);
      return;
    }

    const audio = this.ensureAudio();
    if (!audio) return;

    const frequencyHz = transposeFrequencyHz(pack.baseFrequencyHz, this.config.pitchSemitones);
    const now = nowMonotonicMs();
    this.lastPulseAtMs = now;

    const trigger = () => {
      const current = sharedPdcAudio.getCurrent();
      if (!this.holdingLease || !current || !canScheduleRing(current.ctx.state)) {
        this.pulseDroppedWhileSuspended = true;
        sharedPdcAudio.ensureUnlockListener();
        return;
      }
      this.pulseDroppedWhileSuspended = false;
      pack.triggerPulse(current.ctx, current.master, {
        frequencyHz,
        urgency: cadence.urgency,
        durationS: 0.095,
        gain,
      });
    };

    if (canScheduleRing(audio.ctx.state)) {
      trigger();
    } else {
      this.pulseDroppedWhileSuspended = true;
      sharedPdcAudio.ensureUnlockListener();
      void audio.ctx.resume().then(trigger, () => undefined);
    }

    const nextDelay = Math.max(95, cadence.intervalMs);
    this.scheduledFireAtMs = now + nextDelay;
    this.timer = globalThis.setTimeout(() => {
      this.timer = null;
      this.scheduledFireAtMs = null;
      this.fireAndSchedule();
    }, nextDelay);
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      globalThis.clearTimeout(this.timer);
      this.timer = null;
    }
    this.scheduledFireAtMs = null;
  }

  private releaseLease(): void {
    this.unsubscribeUnlock?.();
    this.unsubscribeUnlock = null;
    if (this.holdingLease) {
      this.holdingLease = false;
      sharedPdcAudio.release();
    }
  }

  private silence(): void {
    this.clearTimer();
    this.lastPulseAtMs = null;
    this.pulseDroppedWhileSuspended = false;
    this.pendingContinuousKey = null;
    if (this.stopContinuous) {
      this.stopContinuous();
      this.stopContinuous = null;
      this.continuousKey = null;
    }
    this.releaseLease();
  }
}
