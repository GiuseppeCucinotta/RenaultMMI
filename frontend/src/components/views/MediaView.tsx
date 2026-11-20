import { MusicApp } from "@/components/views/media";
import type { MediaViewProps } from "@/types/media";

export function MediaView({
  playbackFeed,
  sourceFeed,
  onSelectSource,
  onPrevious,
  onPlayPause,
  onNext,
}: MediaViewProps) {
  return (
    <div className="flex w-full h-full">
      <MusicApp
        playbackFeed={playbackFeed}
        sourceFeed={sourceFeed}
        onSelectSource={onSelectSource}
        onPrevious={onPrevious}
        onPlayPause={onPlayPause}
        onNext={onNext}
      />
    </div>
  );
}
