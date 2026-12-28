import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { AnimatePresence, MotionConfig, motion, useReducedMotion, type Target } from "framer-motion";
import { Navbar } from "@/components/Navbar";
import { Background } from "@/components/Background";
import { HomeView } from "@/components/home";
import { PhoneView } from "@/components/views/PhoneView";
import { MediaView } from "@/components/views/MediaView";
import { SettingsView } from "@/components/settings/SettingsView";
import { TripComputerView } from "@/components/views/trip-computer/TripComputerView";
import { TripHistoryView } from "@/components/views/trip-history/TripHistoryView";
import { EcoTrainerView } from "@/components/views/eco/EcoTrainerView";
import { CarView } from "@/components/views/car/CarView";
import { DebugPanel } from "@/components/debug/DebugPanel";
import { VolumeIndicator } from "@/components/VolumeIndicator";
import { CallPill } from "@/components/phone/CallPill";
import { CallCoordinator } from "@/components/phone/CallCoordinator";
import { ParkingCoordinator } from "@/components/parking/ParkingCoordinator";
import { PowerLifecycleOverlay } from "@/components/power/PowerLifecycleOverlay";
import { SettingsSync } from "@/components/SettingsSync";
import { useBluetoothContext } from "@/context/bluetooth";
import { useSettingsContext } from "@/context/settings";
import { ShellPauseProvider } from "@/context/shell-pause";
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
import { setVehicle, setVehicleTelemetryMeta } from "@/hooks/useVehicle";
import { usePowerLifecycle } from "@/hooks/usePowerLifecycle";
import { onDebugVehicle } from "@/lib/car/debug-link";
import { normalizeVehicle } from "@/lib/car/vehicle";
import { checkVehicleHealth, getVehicleEndpoint, subscribeVehicle } from "@/services/vehicle";

const VEHICLE_HEALTH_POLL_MS = 5_000;
const DEBUG_VEHICLE_OVERRIDE_MS = 15_000;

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
  const [parkingOpenRequest, setParkingOpenRequest] = useState(0);
  const [parkingCloseRequest, setParkingCloseRequest] = useState(0);
  const [parkingOpen, setParkingOpen] = useState(false);
  const [ecoFocusTripId, setEcoFocusTripId] = useState<number | null>(null);
  const nowPlaying = useNowPlaying(sourceFeed.selectedSourceId, sourceFeed.sources);
  const { setActiveSource } = useEntertainmentVolume();
  const { state: bluetoothState } = useBluetoothContext();
  const { values: settingsValues } = useSettingsContext();
  const power = usePowerLifecycle();
  const debugOverrideUntilRef = useRef(0);
  const shellRef = useRef<HTMLDivElement>(null);
  const callInProgress = isCallInProgress(bluetoothState.calls);
  const powerActive = power.phase !== "running";
  const inStandby = power.phase === "standby";
  const shellOccluded = parkingOpen || powerActive;
  const displayReducedMotion = settingsValues.display?.reducedMotion === true;
  const osReducedMotion = Boolean(useReducedMotion());
  const reducedMotion = displayReducedMotion || osReducedMotion;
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
  const openPhoneFromPill = useCallback(() => {
    setParkingCloseRequest((n) => n + 1);
    navigate("phone");
  }, [navigate]);
  const handleWake = useCallback(() => {
    setParkingCloseRequest((n) => n + 1);
    navigate("home");
  }, [navigate]);
  const openCar = useCallback(() => navigate("car"), [navigate]);
  const openTripComputer = useCallback(() => navigate("trip-computer"), [navigate]);
  const openTripHistory = useCallback(() => navigate("trip-history"), [navigate]);
  const openEco = useCallback(
    (tripId?: number) => {
      setEcoFocusTripId(tripId ?? null);
      navigate("eco");
    },
    [navigate],
  );

  const openParking = useCallback(() => setParkingOpenRequest((n) => n + 1), []);

  // Mark the underlying MMI shell inert whenever a full-screen overlay covers it,
  // preventing Tab / Enter / Arrow key leaks into hidden views.
  useEffect(() => {
    const el = shellRef.current;
    if (!el) return;
    el.inert = shellOccluded;
  }, [shellOccluded]);

  const homeApps = useMemo(() => {
    const targets: Record<string, NavId> = {
      fuel: "trip-computer",
      "nav-history": "trip-history",
      settings: "settings",
    };
    return DEFAULT_APPS.map((app) => {
      if (app.id === "parking") {
        return { ...app, onClick: openParking };
      }
      if (app.id === "eco") {
        return { ...app, onClick: () => openEco() };
      }
      const target = targets[app.id];
      return target ? { ...app, onClick: () => navigate(target) } : app;
    });
  }, [navigate, openEco, openParking]);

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

  // The debug panel simulates the car and briefly overrides live vehicle-service frames while testing.
  useEffect(
    () =>
      onDebugVehicle((next) => {
        debugOverrideUntilRef.current = Date.now() + DEBUG_VEHICLE_OVERRIDE_MS;
        setVehicle(next);
      }),
    [],
  );

  // Live telemetry from vehicle-service (:4600): probe health every 5s while disconnected, then stream SSE.
  useEffect(() => {
    if (isDebug) return;
    let cancelled = false;
    let baseUrl: string | null = null;
    let unsubscribe: (() => void) | null = null;
    let timer: number | null = null;

    const connect = async () => {
      if (cancelled || unsubscribe) return;
      baseUrl = baseUrl ?? (await getVehicleEndpoint());
      if (cancelled || unsubscribe) return;
      const healthy = await checkVehicleHealth(baseUrl);
      if (cancelled || unsubscribe) return;
      if (!healthy) {
        timer = window.setTimeout(() => void connect(), VEHICLE_HEALTH_POLL_MS);
        return;
      }
      unsubscribe = subscribeVehicle(baseUrl, (serviceState) => {
        if (cancelled) return;
        if (!serviceState.connected) {
          setVehicleTelemetryMeta({ connected: false, odometerKm: null });
          return;
        }
        if (Date.now() < debugOverrideUntilRef.current) return;
        setVehicle(normalizeVehicle(serviceState.vehicle));
        setVehicleTelemetryMeta({ connected: true, odometerKm: serviceState.odometerKm });
      });
    };

    void connect();
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
      unsubscribe?.();
    };
  }, [isDebug]);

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
        return <TripComputerView onOpenHistory={openTripHistory} />;
      case "trip-history":
        return <TripHistoryView onOpenComputer={openTripComputer} onOpenEco={openEco} />;
      case "eco":
        return (
          <EcoTrainerView
            initialTripId={ecoFocusTripId}
            onOpenHistory={openTripHistory}
            onOpenComputer={openTripComputer}
          />
        );
      case "car":
        return <CarView />;
      default:
        return <HomeView {...nowPlaying} />;
    }
  };

  return (
    <MotionConfig reducedMotion={displayReducedMotion ? "always" : "user"}>
      <div className="h-screen min-h-0 w-full flex justify-start overflow-hidden p-10 relative">
        <Background />
        <ShellPauseProvider value={shellOccluded}>
          <div ref={shellRef} className="flex min-h-0 min-w-0 flex-1">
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
          </div>
        </ShellPauseProvider>
        <VolumeIndicator suppressed={callInProgress || powerActive} />
        <ParkingCoordinator
          manualOpenRequest={parkingOpenRequest}
          manualCloseRequest={parkingCloseRequest}
          reducedMotion={reducedMotion}
          onOpenChange={setParkingOpen}
        />
        <CallPill
          view={activeView}
          overlayActive={parkingOpen}
          suppressed={powerActive}
          onOpen={openPhoneFromPill}
        />
        <CallCoordinator suppressed={inStandby} />
        <PowerLifecycleOverlay reducedMotion={reducedMotion} onWake={handleWake} />
        <SettingsSync />
      </div>
    </MotionConfig>
  );
}

export default App;
