import { useEffect, useRef, useState } from "react";
import { useReducedMotion } from "framer-motion";

const LAYER_STYLE = {
  backgroundSize: "cover",
  backgroundPosition: "center",
} as const;

interface Artwork {
  /** The source the artwork belongs to; a change invalidates it. */
  sourceId: string;
  url: string;
}

export interface AlbumArtProps {
  /** Identity of the source the artwork comes from, e.g. `bluetooth`. */
  sourceId: string;
  url?: string | null;
}

/**
 * The home card's album art, crossfading between sources and tracks.
 *
 * A URL is never painted straight away: it is preloaded and committed only once
 * the browser actually holds the image, so the card keeps the previous cover
 * instead of blanking while the next one is still arriving over Bluetooth. The
 * committed cover stays mounted underneath and is dropped on the *following*
 * commit, by which point the incoming layer is opaque and hides the removal.
 */
export function AlbumArt({ sourceId, url }: AlbumArtProps) {
  const reduceMotion = useReducedMotion();
  const [layers, setLayers] = useState<{ outgoing: Artwork | null; incoming: Artwork | null }>({
    outgoing: null,
    incoming: null,
  });
  // What is painted right now, so a re-render with the same url is a no-op.
  const paintedRef = useRef<Artwork | null>(null);

  useEffect(() => {
    // Artwork belongs to its source: on a source change the old cover is
    // dropped outright rather than lingering behind unrelated metadata.
    if (paintedRef.current && paintedRef.current.sourceId !== sourceId) {
      paintedRef.current = null;
      setLayers({ outgoing: null, incoming: null });
    }

    // A missing url means "not here yet", not "no artwork": Bluetooth reports
    // null while a new cover is still being fetched, and clearing on that would
    // flash the card empty between every track.
    const next = url?.trim() ? { sourceId, url: url.trim() } : null;
    if (!next || paintedRef.current?.url === next.url) return;

    let cancelled = false;
    const image = new Image();
    const commit = (): void => {
      if (cancelled) return;
      paintedRef.current = next;
      setLayers((previous) => ({ outgoing: previous.incoming, incoming: next }));
    };
    // A cover that fails to load is simply never painted: the previous one
    // keeps showing and the next url change gets a fresh attempt.
    image.onerror = () => undefined;
    image.onload = commit;
    image.src = next.url;

    return () => {
      cancelled = true;
      image.onload = null;
      image.onerror = null;
    };
  }, [sourceId, url]);

  return (
    <>
      {layers.outgoing && (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 z-0"
          style={{ ...LAYER_STYLE, backgroundImage: `url(${layers.outgoing.url})` }}
        />
      )}
      {layers.incoming && (
        <div
          key={layers.incoming.url}
          aria-hidden
          className={`pointer-events-none absolute inset-0 z-0 ${
            reduceMotion ? "animate-artwork-dissolve-quick" : "animate-artwork-dissolve"
          }`}
          style={{ ...LAYER_STYLE, backgroundImage: `url(${layers.incoming.url})` }}
        />
      )}
    </>
  );
}
