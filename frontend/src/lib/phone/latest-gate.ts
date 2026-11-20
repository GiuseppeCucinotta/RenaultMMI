/** Latest-wins guard for overlapping async loads; `invalidate()` rejects everything in flight. */
export interface LatestGate {
  begin(): number;
  isCurrent(id: number): boolean;
  invalidate(): void;
}

export function createLatestGate(): LatestGate {
  let latest = 0;
  return {
    begin: () => ++latest,
    isCurrent: (id) => id === latest,
    invalidate: () => {
      latest += 1;
    },
  };
}
