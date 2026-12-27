import { useState, useEffect } from "react";
import { useDragToScroll } from "@/hooks/useDragToScroll";
import { ResourcesPanel } from "./ResourcesPanel";
import { UdpPanel } from "./UdpPanel";
import { VolumePanel } from "./VolumePanel";
import { MediaFeedPanel } from "./MediaFeedPanel";
import { PhonePanel } from "./PhonePanel";
import { PowerPanel } from "./PowerPanel";
import { VehiclePanel } from "./VehiclePanel";
import { AboutPanel } from "./AboutPanel";
import { LanguagePanel } from "./LanguagePanel";
import type { SystemInfo } from "./debug.types";

export function DebugPanel() {
  const [info, setInfo] = useState<SystemInfo | null>(null);
  const scrollRef = useDragToScroll<HTMLDivElement>();

  useEffect(() => {
    let cancelled = false;
    const refresh = async () => {
      try {
        const next = await window.debugAPI.getSystemInfo();
        if (!cancelled) setInfo(next);
      } catch {
        if (!cancelled) setInfo(null);
      }
    };
    refresh();
    const interval = window.setInterval(refresh, 1000);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, []);

  return (
    // The page itself never scrolls (`body` hides its overflow for the car screen), so the panel is
    // its own scroll container: the window's height, scrolled with the wheel, a finger or a drag.
    <div
      ref={scrollRef}
      className="h-screen w-full overflow-y-auto touch-pan-y bg-[#050505] text-warm-50 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      <div className="mx-auto max-w-3xl px-8 py-8 space-y-6">
        <header className="flex items-baseline gap-4">
          <h1 className="text-2xl font-bold tracking-wide text-warm-50">Debug Panel</h1>
          <span className="text-xs text-white/40">
            Press <kbd className="px-1.5 py-0.5 bg-white/10 rounded text-warm-100 font-mono text-[10px]">Ctrl+Shift+D</kbd> to toggle
          </span>
        </header>

        <ResourcesPanel info={info} />
        <UdpPanel />
        <VolumePanel />
        <LanguagePanel />
        <MediaFeedPanel />
        <PhonePanel />
        <PowerPanel />
        <VehiclePanel />
        <AboutPanel info={info} />
      </div>
    </div>
  );
}
