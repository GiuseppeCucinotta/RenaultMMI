import { useCallback, useMemo } from "react";
import { IDLE_CD_STATE } from "@/data/cd.mock";
import type { CdMode, CdState } from "@/types/cd";
import type { CurrentPlaybackFeed } from "@/types/media";
import { useI18n } from "@/i18n";

export interface UseCdResult {
  mode: CdMode;
  state: CdState;
  isService: boolean;
  playbackFeed: CurrentPlaybackFeed;
  toggle: () => Promise<void>;
  next: () => Promise<void>;
  previous: () => Promise<void>;
  stop: () => Promise<void>;
}

/**
 * Passive CD source placeholder.
 *
 * The standalone optical-drive `cd-service` was removed because CD playback is
 * handled by the OEM Renault Modus head unit; future CAN multimedia frames
 * (e.g. `CD TRACK 01`) will populate this read-only state without spawning a
 * dedicated backend process.
 */
export function useCd(): UseCdResult {
  const { t } = useI18n();
  const state = IDLE_CD_STATE;
  const noDisc = t("media.cd.noDisc");

  const noop = useCallback(async () => undefined, []);

  const playbackFeed = useMemo<CurrentPlaybackFeed>(
    () => ({
      artistName: "",
      trackTitle: noDisc,
      albumTitle: "",
      artworkUrl: null,
      artworkStatus: "unknown",
      durationSeconds: 0,
      currentTimeSeconds: 0,
      isPlaying: false,
    }),
    [noDisc],
  );

  return {
    mode: "mock",
    state,
    isService: false,
    playbackFeed,
    toggle: noop,
    next: noop,
    previous: noop,
    stop: noop,
  };
}
