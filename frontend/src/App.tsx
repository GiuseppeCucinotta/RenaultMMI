import { useState, useEffect, useCallback, useMemo } from "react";
import { AnimatePresence, motion, useReducedMotion, type Target } from "framer-motion";
import { Navbar } from "@/components/Navbar";
import { Background } from "@/components/Background";
import { HomeView } from "@/components/home";
import { PhoneView } from "@/components/views/PhoneView";
import { MediaView } from "@/components/views/MediaView";
import { SettingsView } from "@/components/settings/SettingsView";
import { TripComputerView } from "@/components/views/trip-computer/TripComputerView";
import { TripHistoryView } from "@/components/views/trip-history/TripHistoryView";
import { CarView } from "@/components/views/car/CarView";
import { DebugPanel } from "@/components/debug/DebugPanel";
import { VolumeIndicator } from "@/components/VolumeIndicator";
import { CallPill } from "@/components/phone/CallPill";
import { CallCoordinator } from "@/components/phone/CallCoordinator";
import { useBluetoothContext } from "@/context/bluetooth";
import { isCallInProgress } from "@/lib/phone/pill";
import type { NavId } from "@/types/navigation";
import {
  getViewTransitionDirection,
  getViewTransitionDuration,
  getViewTransitionVariants,
  VIEW_TRANSITION_TOKENS,
  type ViewTransitionDirection,
} from "@/lib/view-transitions";
import type { CurrentPlaybackFeed, SourceFeed } from "@/types/media";
import { DEFAULT_APPS } from "@/data/apps";
import { DEFAULT_PLAYBACK_FEED, DEFAULT_SOURCE_FEED } from "@/data/media";
import { useNowPlaying } from "@/hooks/useNowPlaying";
import { useEntertainmentVolume } from "@/hooks/useEntertainmentVolume";
import { setVehicle } from "@/hooks/useVehicle";
import { onDebugVehicle } from "@/lib/car/debug-link";

type NavigationTarget = NavId | ((current: NavId) => NavId);

interface ViewTransitionState {
  view: NavId;
  direction: ViewTransitionDirection | null;
}

function App() {
  const [viewTransition, setViewTransition] = useState<ViewTransitionState>({
    view: "home",
    direction: null,
  });
  const [isDebug, setIsDebug] = useState(window.location.hash.startsWith('#/debug'));
  const [playbackFeed, setPlaybackFeed] = useState<CurrentPlaybackFeed>(DEFAULT_PLAYBACK_FEED);
  const [sourceFeed, setSourceFeed] = useState<SourceFeed>(DEFAULT_SOURCE_FEED);
  const nowPlaying = useNowPlaying(sourceFeed.selectedSourceId, sourceFeed.sources);
  const { setActiveSource } = useEntertainmentVolume();
  const { state: bluetoothState } = useBluetoothContext();
  const callInProgress = isCallInProgress(bluetoothState.calls);
  const reducedMotion = Boolean(useReducedMotion());
  const activeView = viewTransition.view;
  const transitionVariants = getViewTransitionVariants(reducedMotion);
  const pageVariants = {
    enter: (direction: ViewTransitionDirection) => transitionVariants.enter(direction) as Target,
    center: transitionVariants.center as Target,
    exit: (direction: ViewTransitionDirection) => transitionVariants.exit(direction) as Target,
  };

  const navigate = useCallback((target: NavigationTarget) => {
    setViewTransition((current) => {
      const nextView = typeof target === "function" ? target(current.view) : target;
      const direction = getViewTransitionDirection(current.view, nextView);
      if (direction === null) return current;
      return { view: nextView, direction };
    });
  }, []);

  const openMedia = useCallback(() => navigate("media"), [navigate]);
  const openPhone = useCallback(() => navigate("phone"), [navigate]);
  const openCar = useCallback(() => navigate("car"), [navigate]);

  const homeApps = useMemo(() => {
    const targets: Record<string, NavId> = {
      fuel: "trip-computer",
      "nav-history": "trip-history",
      settings: "settings",
    };
    return DEFAULT_APPS.map((app) => {
      const target = targets[app.id];
      return target ? { ...app, onClick: () => navigate(target) } : app;
    });
  }, [navigate]);

  useEffect(() => {
    const ipc = window.ipcRenderer;
    if (!ipc) return;

    const onMediaFeed = (_event: unknown, feed: CurrentPlaybackFeed) => {
      if (feed && typeof feed === "object") setPlaybackFeed(feed);
    };
    const onMediaSource = (_event: unknown, sourceId: string) => {
      if (typeof sourceId === "string") {
        setSourceFeed((prev) => ({ ...prev, selectedSourceId: sourceId }));
        void setActiveSource(sourceId);
      }
    };

    ipc.on("debug-media-feed", onMediaFeed);
    ipc.on("debug-media-source", onMediaSource);
    return () => {
      ipc.off("debug-media-feed", onMediaFeed);
      ipc.off("debug-media-source", onMediaSource);
    };
  }, [setActiveSource]);

  // The debug panel simulates the car until something real reports it.
  useEffect(() => onDebugVehicle(setVehicle), []);

  useEffect(() => {
    const onHashChange = () => {
      setIsDebug(window.location.hash.startsWith('#/debug'));
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const handleSelectSource = useCallback(
    (id: string) => {
      setSourceFeed((prev) => ({ ...prev, selectedSourceId: id }));
      void setActiveSource(id);
    },
    [setActiveSource],
  );

  if (isDebug) {
    return <DebugPanel />;
  }

  const renderView = () => {
    switch (activeView) {
      case "home":
        return <HomeView {...nowPlaying} onOpenMedia={openMedia} onOpenCar={openCar} apps={homeApps} />;
      case "phone":
        return <PhoneView />;
      case "media":
        return (
          <MediaView
            playbackFeed={playbackFeed}
            sourceFeed={sourceFeed}
            onSelectSource={handleSelectSource}
          />
        );
      case "settings":
        return <SettingsView />;
      case "trip-computer":
        return <TripComputerView />;
      case "trip-history":
        return <TripHistoryView />;
      case "car":
        return <CarView />;
      default:
        return <HomeView {...nowPlaying} />;
    }
  };

  return (
    <div className="h-screen min-h-0 w-full flex justify-start overflow-hidden p-10 relative">
      <Background />
      <Navbar activeId={activeView} onNavigate={navigate} />
      <main className="ml-10 flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="relative min-h-0 flex-1 overflow-hidden">
          <AnimatePresence mode="wait" initial={false} custom={viewTransition.direction}>
            <motion.div
              key={activeView}
              custom={viewTransition.direction}
              initial="enter"
              animate="center"
              exit="exit"
              variants={pageVariants}
              transition={{
                duration: getViewTransitionDuration(reducedMotion),
                ease: VIEW_TRANSITION_TOKENS.ease,
              }}
              className="absolute inset-0 overflow-hidden"
            >
              {renderView()}
            </motion.div>
          </AnimatePresence>
        </div>
      </main>
      <VolumeIndicator suppressed={callInProgress} />
      <CallPill view={activeView} onOpen={openPhone} />
      <CallCoordinator />
    </div>
  );
}

export default App;
