/**
 * The trip service.
 *
 * HTTP, SSE, routing, graceful shutdown and the running ⇄ suspended state
 * machine all come from {@link BaseMediaService}. This class only assembles the
 * pieces and owns the two lifecycle questions that are genuinely its own:
 *
 *  - **What to release on suspend.** The trip engine is pure computation over
 *    samples, so it holds no hardware; what must stop is *ingestion*. Suspending
 *    detaches the sources and keeps the SQLite handle and the open trip, so a
 *    resume continues the same stage instead of starting a new one.
 *  - **What to report in `/api/health`.** Ingest liveness, sample counters and
 *    whether a development simulator is driving.
 *
 * Everything is injectable so the suite runs with no database file, no sources
 * and no clock of its own.
 */

import {
  BaseMediaService,
  type RouteTable,
  type ServiceSettings,
} from "../shared/service-http.js";
import type { Logger } from "../shared/logger.js";
import { createLogger } from "../shared/logger.js";
import type { TripConfig } from "./config.js";
import type { EcoTelemetrySample } from "./eco/model.js";
import { createEcoRoutes } from "./eco/routes.js";
import { EcoStore } from "./eco/store.js";
import { EcoTracker } from "./eco/tracker.js";
import type { SampleListener, SettingsPort } from "./ports.js";
import { staticPreferences } from "./settings/client.js";
import { HttpSettingsProvider } from "./settings/client.js";
import { createMaintenanceRoutes, currentMaintenance } from "./maintenance/routes.js";
import { MaintenanceStore } from "./maintenance/store.js";
import { TileCache } from "./map/tile-cache.js";
import { TilePrefetcher } from "./map/tile-prefetcher.js";
import { TripQueryService } from "./query.js";
import { createTripRoutes } from "./routes.js";
import { TripStore } from "./store/store.js";
import { TripEngine, shutdownEngine } from "./trip/engine.js";
import { createSimulatedSources, DriveSimulator } from "./telemetry/simulator.js";
import type { TelemetrySource, LocationSource } from "./ports.js";
import type { TripIngestStatus, TripState } from "./types.js";
import { DEFAULT_PREFERENCES } from "./types.js";

export interface TripServiceOptions {
  logger?: Logger;
  /** Tests inject a store pointed at `:memory:`. */
  store?: TripStore;
  /** Tests inject fixed preferences instead of an HTTP settings client. */
  preferences?: SettingsPort;
  telemetry?: TelemetrySource | null;
  location?: LocationSource | null;
  /**
   * Replaces the built-in drive generator. Tests point this at a manual source
   * so ingestion can be driven deterministically instead of on a timer.
   */
  simulatorFactory?: () => DriveSimulator | null;
  settings?: Partial<ServiceSettings>;
  installProcessHandlers?: boolean;
  settingsBaseUrl?: string;
  /** Overrides the config's simulation flag, for tests. */
  simulate?: boolean;
  /** Injectable tile cache (tests pass a temp dir + fake fetcher, or `null` to disable). */
  tileCache?: TileCache | null;
  /** Injectable background tile prefetcher (tests may pass `null` to disable). */
  tilePrefetcher?: TilePrefetcher | null;
  /** The present instant, for what depends on today's date (maintenance deadlines). Tests pin it. */
  now?: () => Date;
}

/** The child process must not outlive its own ingestion on shutdown. */
export class TripService extends BaseMediaService<TripState> {
  private readonly store: TripStore;
  private readonly query: TripQueryService;
  private readonly engine: TripEngine;
  private readonly preferences: SettingsPort;
  private readonly settingsClient: HttpSettingsProvider | null;
  private readonly config: TripConfig;
  /** Named to avoid shadowing the base class's own `options`. */
  private readonly serviceOptions: TripServiceOptions;
  private telemetry: TelemetrySource | null;
  private location: LocationSource | null;
  private simulator: DriveSimulator | null = null;
  private readonly ownsStore: boolean;
  private readonly maintenance: MaintenanceStore;
  private readonly ecoStore: EcoStore;
  private readonly eco: EcoTracker;
  private readonly tileCache: TileCache | null;
  private readonly tilePrefetcher: TilePrefetcher | null;
  private readonly now: () => Date;
  /** Moves with every change to the maintenance list or the odometer; open screens refetch on it. */
  private maintenanceRevision = 0;
  /** Moves on explicit trip/fuel mutations (rename, delete, merge, split, refuel); open screens refetch on it. */
  private dataRevision = 0;
  /** The last odometer reading written down, so a drive stores one row a kilometre, not one a sample. */
  private odometerSeenKm: number | null = null;
  /** Wall-clock ms when the most recent real telemetry sample arrived (for idle auto-suspend guard). */
  private lastTelemetryReceivedAt: number | null = null;
  /** Wall-clock ms when the most recent real GPS fix arrived (for idle auto-suspend guard). */
  private lastLocationReceivedAt: number | null = null;
  private unsubTelemetry: (() => void) | null = null;
  private unsubEcoTelemetry: (() => void) | null = null;
  private unsubLocation: (() => void) | null = null;
  private unsubLocationStatus: (() => void) | null = null;
  private ingestStatus: TripIngestStatus;

  constructor(config: TripConfig, options: TripServiceOptions = {}) {
    const logger = options.logger ?? createLogger("trip");
    super({
      name: "trip",
      port: config.port,
      logger,
      ...(options.settings ? { settings: options.settings } : {}),
      installProcessHandlers: options.installProcessHandlers,
    });

    this.config = config;
    this.serviceOptions = options;
    this.store = options.store ?? new TripStore(config.dbPath);
    this.ownsStore = options.store === undefined;
    this.query = new TripQueryService(this.store);
    this.maintenance = new MaintenanceStore(this.store.database);
    this.ecoStore = new EcoStore(this.store.database);
    this.now = options.now ?? (() => new Date());
    this.eco = new EcoTracker({
      ecoStore: this.ecoStore,
      tripStore: this.store,
      query: this.query,
      now: () => this.now().getTime(),
      onChange: () => {
        this.broadcast();
      },
    });
    this.query.setEcoScoreLookup((tripIds) => this.eco.tripScoreMap(tripIds));
    this.odometerSeenKm = this.maintenance.odometerKm();

    if (options.preferences) {
      this.preferences = options.preferences;
      this.settingsClient = null;
    } else if (options.settingsBaseUrl) {
      // A snapshot from the last run, so a boot that races the settings service
      // still computes with the user's unit and geofence.
      const cached = this.loadCachedPreferences();
      const client = new HttpSettingsProvider({
        baseUrl: options.settingsBaseUrl,
        logger,
        initial: cached ?? DEFAULT_PREFERENCES,
        onLoaded: (prefs) => this.store.savePreferences(JSON.stringify(prefs)),
      });
      this.settingsClient = client;
      this.preferences = client;
    } else {
      this.preferences = staticPreferences();
      this.settingsClient = null;
    }

    this.engine = new TripEngine({
      writer: this.store,
      preferences: this.preferences,
      logger,
      currency: config.currency,
      movementEpsilonKmh: config.movementEpsilonKmh,
      maxOdometerJumpKm: config.maxOdometerJumpKm,
      refuelDeltaLiters: config.refuelDeltaLiters,
      flushIntervalMs: config.flushIntervalMs,
      onChange: () => {
        this.broadcast();
      },
      onTripMutated: () => {
        this.tilePrefetcher?.scheduleSync();
      },
      stageLifecycle: {
        onStagePersisted: (stageId, tripId, ts) => this.eco.onStagePersisted(stageId, tripId, ts),
        onStageFlushed: (stageId, tripId, ts) => this.eco.onStageFlushed(stageId, tripId, ts),
        onStageClosed: (stageId, ts) => this.eco.onStageClosed(stageId, ts),
        onStageDiscarded: (stageId) => this.eco.onStageDiscarded(stageId),
      },
    });

    if (options.tileCache !== undefined) {
      this.tileCache = options.tileCache;
    } else if (config.tileCacheDir) {
      this.tileCache = new TileCache({
        cacheDir: config.tileCacheDir,
        upstreamUrl: config.tileUpstreamUrl ?? null,
        maxBytes: config.tileCacheMaxBytes,
        ttlMs: config.tileCacheTtlMs,
        logger,
      });
    } else {
      this.tileCache = null;
    }

    if (options.tilePrefetcher !== undefined) {
      this.tilePrefetcher = options.tilePrefetcher;
    } else if (this.tileCache && this.tileCache.hasUpstream) {
      this.tilePrefetcher = new TilePrefetcher({
        cache: this.tileCache,
        store: this.store,
        query: this.query,
        preferences: () => this.engine.preferencesSnapshot,
        enabled: Boolean(config.tilePrefetchEnabled),
        intervalMs: config.tilePrefetchIntervalMs,
        homeRadiusKm: config.tilePrefetchHomeRadiusKm,
        logger,
      });
    } else {
      this.tilePrefetcher = null;
    }

    this.telemetry = options.telemetry ?? null;
    this.location = options.location ?? null;

    const simulate = options.simulate ?? config.simulate;
    this.ingestStatus = {
      lastSampleAt: null,
      lastLocationAt: null,
      simulation: simulate,
      locationAttached: false,
      gpsConnected: false,
      vehicleSamples: 0,
      locationSamples: 0,
      activeTripId: null,
      activeStageId: null,
      pendingRefuels: 0,
    };

    if (simulate) this.attachSimulator();
  }

  /* ------------------------------ lifecycle ------------------------------ */

  protected onStart(): void {
    // Power-loss recovery first: closing what a dead battery left open must
    // happen before new samples start appending to it.
    this.engine.recover();

    this.settingsClient?.start();

    const ecoCapable = this.telemetry as
      | (TelemetrySource & {
          onEcoSample?: (listener: SampleListener<EcoTelemetrySample>) => () => void;
        })
      | null;
    const hasNativeEcoStream = Boolean(ecoCapable && typeof ecoCapable.onEcoSample === "function");

    this.unsubTelemetry =
      this.telemetry?.onSample((sample) => {
        if (this.simulator === null) {
          this.lastTelemetryReceivedAt = this.now().getTime();
        }
        this.engine.ingestSample(sample);
        this.observeOdometer(sample.odometerKm);
        if (!hasNativeEcoStream) {
          this.eco.ingestSample(
            {
              timestamp: sample.timestamp,
              engineRunning: sample.ignition,
              speedKmh: sample.speedKmh,
              rpm: sample.engineRpm,
              throttlePct: null,
              brake: false,
              clutch: false,
              fuelRateLph: sample.fuelFlowLph,
              coolantTempC: null,
              airConditioning: false,
              rearDefroster: false,
            },
            this.engine.activeStageContext(),
          );
        }
      }) ?? null;

    if (hasNativeEcoStream && ecoCapable?.onEcoSample) {
      this.unsubEcoTelemetry = ecoCapable.onEcoSample((ecoSample) => {
        this.eco.ingestSample(ecoSample, this.engine.activeStageContext());
      });
    }
    this.unsubLocation =
      this.location?.onSample((sample) => {
        if (this.simulator === null) {
          this.lastLocationReceivedAt = this.now().getTime();
        }
        this.engine.ingestLocation(sample);
      }) ?? null;
    const statusAwareLocation = this.location as
      | (LocationSource & {
          onStatusChange?: (listener: () => void) => () => void;
        })
      | null;
    if (statusAwareLocation && typeof statusAwareLocation.onStatusChange === "function") {
      this.unsubLocationStatus = statusAwareLocation.onStatusChange(() => this.broadcast());
    }
    this.telemetry?.start();
    this.location?.start();
    this.tilePrefetcher?.start();
    this.ingestStatus = {
      ...this.ingestStatus,
      locationAttached: this.location !== null,
      gpsConnected: this.isGpsConnected(),
    };
    this.logger.log(
      `database: ${this.config.dbPath}${this.config.simulate ? " (dev simulator attached)" : ""}`,
    );
  }

  protected onStop(): void {
    this.tilePrefetcher?.stop();
    this.settingsClient?.stop();
    this.unsubLocationStatus?.();
    this.unsubLocationStatus = null;
    this.unsubEcoTelemetry?.();
    this.unsubEcoTelemetry = null;
    this.unsubTelemetry?.();
    this.unsubTelemetry = null;
    this.unsubLocation?.();
    this.unsubLocation = null;
    this.eco.flushBeforeShutdown();
    shutdownEngine(
      this.engine,
      {
        ...(this.telemetry ? { telemetry: this.telemetry } : {}),
        ...(this.location ? { location: this.location } : {}),
      },
      this.logger,
    );
    this.simulator?.stop();
    this.simulator = null;
    this.engine.dispose();
    this.preferences.dispose();
    (this.tileCache as (TileCache & { close?: () => void }) | null)?.close?.();
    if (this.ownsStore) this.store.close();
  }

  /**
   * Suspending stops ingestion and nothing else: the open trip stays open and
   * the database handle stays valid, so resuming continues the same stage. A
   * trip engine has no hardware to release, which is why this is so small.
   */
  protected onSuspend(): void {
    this.telemetry?.stop();
    this.location?.stop();
    this.simulator?.stop();
    this.tilePrefetcher?.stop();
  }

  protected onResume(): void {
    this.telemetry?.start();
    this.location?.start();
    this.simulator?.start();
    this.tilePrefetcher?.start();
  }

  /** Keep the service awake while real telemetry arrived within this window. */
  private static readonly TELEMETRY_ACTIVE_WINDOW_MS = 60_000;

  /**
   * Ingestion *is* the work, so a running simulator, recent real telemetry
   * (within the last 60 s), or an open driving stage keeps the service awake
   * even with no client attached — otherwise a drive would stop being recorded
   * because nobody was looking at the screen.
   */
  protected isBusy(): boolean {
    if (this.simulator !== null && !this.simulator.finished) return true;
    if (this.engine.status().activeStageId !== null) return true;
    const prefetcher = this.tilePrefetcher as (TilePrefetcher & { isRunning?: boolean }) | null;
    if (prefetcher && Boolean(prefetcher.isRunning ?? prefetcher.status().running)) return true;
    const nowMs = this.now().getTime();
    if (
      this.lastTelemetryReceivedAt !== null &&
      nowMs - this.lastTelemetryReceivedAt < TripService.TELEMETRY_ACTIVE_WINDOW_MS
    ) {
      return true;
    }
    if (
      this.lastLocationReceivedAt !== null &&
      nowMs - this.lastLocationReceivedAt < TripService.TELEMETRY_ACTIVE_WINDOW_MS
    ) {
      return true;
    }
    return false;
  }

  protected healthDetails(): Record<string, unknown> {
    // Always derived from live fields: a health endpoint reporting a stale
    // boot-time snapshot is worse than reporting nothing.
    const status = this.engine.status();
    return {
      database: this.config.dbPath,
      simulation: this.simulator !== null,
      locationAttached: this.location !== null,
      gpsConnected: this.isGpsConnected(),
      vehicleSamples: status.vehicleSamples,
      locationSamples: status.locationSamples,
      lastSampleAt: status.lastSampleAt,
      lastLocationAt: status.lastLocationAt,
      tripCount: this.store.tripCount(),
      pendingRefuels: this.store.countPendingRefuels(),
    };
  }

  protected getState(): TripState {
    const ingest = this.engine.status();
    this.ingestStatus = {
      ...this.ingestStatus,
      ...ingest,
      locationAttached: this.location !== null,
      gpsConnected: this.isGpsConnected(),
      simulation: this.simulator !== null,
      pendingRefuels: this.store.countPendingRefuels(),
    };
    return {
      status: this.ingestStatus,
      preferences: this.engine.preferencesSnapshot,
      tripCount: this.store.tripCount(),
      dataRevision: this.dataRevision,
      maintenance: this.maintenanceState(),
      eco: this.eco.sseState(),
    };
  }

  protected createRoutes(): RouteTable {
    const maintenance = createMaintenanceRoutes({
      store: this.maintenance,
      now: this.now,
      changed: () => {
        this.odometerSeenKm = this.maintenance.odometerKm();
        this.maintenanceRevision += 1;
        this.broadcast();
      },
    });
    const ecoRoutes = createEcoRoutes({ tracker: this.eco });
    const trips = createTripRoutes({
      store: this.store,
      query: this.query,
      engine: this.engine,
      simulator: () => this.simulator,
      setSimulator: (simulator) => {
        this.simulator = simulator;
      },
      devMode: this.config.devMode,
      preferences: () => this.engine.preferencesSnapshot,
      defaultFuelPrice: this.config.defaultFuelPrice,
      currency: this.config.currency,
      broadcast: () => this.broadcast(),
      onDataChange: () => {
        this.dataRevision += 1;
        this.eco.notifyMutation();
        this.broadcast();
        this.tilePrefetcher?.scheduleSync();
      },
      observeOdometer: (km) => this.observeOdometer(km),
      locationAttached: () => this.location !== null,
      gpsConnected: () => this.isGpsConnected(),
      tileCache: this.tileCache,
      tilePrefetcher: this.tilePrefetcher,
      now: () => this.now().getTime(),
      eco: this.eco,
      logger: this.logger,
    });
    return { ...trips, ...maintenance, ...ecoRoutes };
  }

  /* ------------------------------- internals ----------------------------- */

  private isGpsConnected(): boolean {
    if (this.simulator !== null) return true;
    const loc = this.location as (LocationSource & { isConnected?: boolean }) | null;
    if (!loc) return false;
    if (typeof loc.isConnected === "boolean") return loc.isConnected;
    return true;
  }

  private maintenanceState(): TripState["maintenance"] {
    const list = currentMaintenance({ store: this.maintenance, now: this.now });
    return { revision: this.maintenanceRevision, ...list.summary, odometerKm: list.odometerKm };
  }

  /**
   * A telemetry sample's odometer is the car's own reading: it replaces whatever was set by hand.
   * Written once per kilometre, which is all a deadline in kilometres can tell apart.
   */
  private observeOdometer(km: number | null): void {
    if (km === null || !Number.isFinite(km) || km < 0) return;
    if (this.odometerSeenKm !== null && Math.abs(km - this.odometerSeenKm) < 1) return;
    this.odometerSeenKm = km;
    this.maintenance.setOdometerKm(km, this.now().getTime());
    this.maintenanceRevision += 1;
    this.broadcast();
  }

  /** Preferences cached from the previous run, or `null` on a first boot. */
  private loadCachedPreferences() {
    const raw = this.store.loadPreferences();
    if (!raw) return null;
    try {
      return JSON.parse(raw) as ReturnType<SettingsPort["get"]>;
    } catch {
      return null;
    }
  }

  /** Attaches the development drive; `onStart()` wires listeners and starts it once after recovery. */
  private attachSimulator(): void {
    const simulator =
      this.serviceOptions.simulatorFactory?.() ??
      new DriveSimulator({ scenario: "urban", withLocation: true });
    if (!simulator) {
      this.logger.log("no development simulator configured");
      return;
    }
    const sources = createSimulatedSources(simulator);
    this.simulator = simulator;
    this.telemetry = sources.telemetry;
    this.location = sources.location;
    this.logger.warn(
      `development simulator running "${simulator.scenarioLabel}" — no real telemetry is being read`,
    );
  }
}
