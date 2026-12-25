import type { AppItem } from "@/data/apps";
import { MediaPlayer, AppsGrid, CarStatus } from ".";

export interface HomeViewProps {
  isPlaying?: boolean;
  trackName?: string;
  source?: string;
  sourceId?: string;
  albumArt?: string | null;
  onPlayPause?: () => void;
  onSkip?: () => void;
  /** Opens the full media view when the media card is clicked. */
  onOpenMedia?: () => void;
  /** Opens the Car app when the car card is clicked. */
  onOpenCar?: () => void;
  /** App tiles to show; the shell decides which ones carry an `onClick`. */
  apps?: AppItem[];
}

export function HomeView({
  isPlaying,
  trackName,
  source,
  sourceId,
  albumArt,
  onPlayPause,
  onSkip,
  onOpenMedia,
  onOpenCar,
  apps,
}: HomeViewProps) {
  return (
    <div
      className="flex h-full min-h-0 w-full min-w-0 gap-4 overflow-hidden"
    >
      <MediaPlayer
        isPlaying={isPlaying}
        trackName={trackName}
        source={source}
        sourceId={sourceId}
        albumArt={albumArt}
        onPlayPause={onPlayPause}
        onSkip={onSkip}
        onOpen={onOpenMedia}
      />
      <AppsGrid apps={apps} />
      <CarStatus onOpen={onOpenCar} />
    </div>
  );
}
