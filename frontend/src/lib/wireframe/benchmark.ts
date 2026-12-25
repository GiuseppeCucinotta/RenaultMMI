/** Frame-time statistics for the on-page benchmark (pure). */

export function summarizeFrames(frameMs: number[]): { avgFps: number; low1Fps: number } {
  if (frameMs.length === 0) return { avgFps: 0, low1Fps: 0 };
  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  // "1 % low": the average of the slowest 1 % of frames (at least one)
  const worst = [...frameMs].sort((a, b) => b - a).slice(0, Math.max(1, Math.floor(frameMs.length * 0.01)));
  return { avgFps: 1000 / mean(frameMs), low1Fps: 1000 / mean(worst) };
}
