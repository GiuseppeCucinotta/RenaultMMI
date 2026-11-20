/**
 * Local fallback ring, played only while a call is incoming and the phone is
 * not ringing in-band (design §6.4). Synthesised with the Web Audio API so no
 * audio asset ships with the app.
 */
export const CHIME_PATTERN = {
  frequencyHz: 880,
  toneSeconds: 0.3,
  gapSeconds: 0.15,
  /** One "ring-ring" every period. */
  periodSeconds: 2,
  gain: 0.12,
  /** Attack/release ramp, so the tones start and stop without a click. */
  rampSeconds: 0.015,
} as const;

export interface ChimeTone {
  start: number;
  stop: number;
}

/** The two tones of one ring cycle starting at `at` (AudioContext seconds). */
export function chimeCycle(at: number): ChimeTone[] {
  const { toneSeconds, gapSeconds } = CHIME_PATTERN;
  const secondStart = at + toneSeconds + gapSeconds;
  return [
    { start: at, stop: at + toneSeconds },
    { start: secondStart, stop: secondStart + toneSeconds },
  ];
}

/**
 * Only a running context may be scheduled on: a suspended one has a frozen
 * `currentTime`, so cycles queued meanwhile would all fire together on resume.
 */
export function canScheduleRing(state: string): boolean {
  return state === "running";
}

/**
 * Starts ringing and returns the function that stops it. Stopping silences any
 * scheduled tone and closes the AudioContext. A runtime without Web Audio rings
 * silently rather than failing.
 */
export function startChime(): () => void {
  if (typeof AudioContext === "undefined") return () => undefined;
  const context = new AudioContext();
  const oscillators = new Set<OscillatorNode>();
  let stopped = false;

  const ring = () => {
    if (stopped || !canScheduleRing(context.state)) return;
    const { frequencyHz, gain, rampSeconds } = CHIME_PATTERN;
    for (const tone of chimeCycle(context.currentTime + 0.05)) {
      const oscillator = context.createOscillator();
      const envelope = context.createGain();
      oscillator.type = "sine";
      oscillator.frequency.value = frequencyHz;
      envelope.gain.setValueAtTime(0, tone.start);
      envelope.gain.linearRampToValueAtTime(gain, tone.start + rampSeconds);
      envelope.gain.setValueAtTime(gain, tone.stop - rampSeconds);
      envelope.gain.linearRampToValueAtTime(0, tone.stop);
      oscillator.connect(envelope).connect(context.destination);
      oscillator.onended = () => {
        oscillator.disconnect();
        envelope.disconnect();
        oscillators.delete(oscillator);
      };
      oscillators.add(oscillator);
      oscillator.start(tone.start);
      oscillator.stop(tone.stop);
    }
  };

  // Electron's default `autoplayPolicy` ("no-user-gesture-required"; main.ts does not override it) lets the context run without a tap.
  if (canScheduleRing(context.state)) {
    ring();
  } else {
    // A new context may report "suspended" until it starts; ring as soon as it runs.
    context.resume().then(ring, (error: unknown) => {
      console.warn("[chime] AudioContext could not start; the fallback ring is silent", error);
    });
  }
  const timer = window.setInterval(ring, CHIME_PATTERN.periodSeconds * 1000);

  return () => {
    stopped = true;
    window.clearInterval(timer);
    for (const oscillator of oscillators) {
      try {
        oscillator.stop();
      } catch {
        // already stopped
      }
      oscillator.disconnect();
    }
    oscillators.clear();
    void context.close().catch(() => undefined);
  };
}
