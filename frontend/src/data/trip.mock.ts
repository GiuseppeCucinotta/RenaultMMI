/**
 * Browser-dev fallback data for both trip apps.
 *
 * `pnpm dev` in a plain browser has no Electron preload bridge and no service,
 * so these shapes keep the UI renderable and interactive — with realistic
 * preset-varying buckets, pending & confirmed refuels, price history, and
 * phased speed/consumption GPS trajectories so heatmaps & scrubbers work out of the box.
 */

import type {
  BucketGranularity,
  FuelEventRecord,
  FuelPriceRecord,
  TripCoordinate,
  TripDetail,
  TripIngestStatus,
  TripListItem,
  TripPeriodDescriptor,
  TripPreferences,
  TripSeries,
  TripState,
  TripSummary,
} from "@/types/trip";

const HOUR = 3_600_000;
const DAY = 86_400_000;
const NOW = Date.now();

/** Pseudo-random but stable: the mock must not flicker between renders. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

export const MOCK_TRIP_PREFERENCES: TripPreferences = {
  consumptionUnit: "l_per_100km",
  currency: "EUR",
  homeGeofenceLat: 44.6471,
  homeGeofenceLon: 10.9252,
  homeGeofenceRadiusM: 200,
  stageDwellMinutes: 15,
  layoverHours: 18,
};

export const MOCK_TRIP_PERIODS: TripPeriodDescriptor[] = [
  { preset: "today", label: "Today", from: NOW - DAY, to: NOW },
  { preset: "7d", label: "Last 7 days", from: NOW - 7 * DAY, to: NOW },
  { preset: "30d", label: "Last 30 days", from: NOW - 30 * DAY, to: NOW },
  { preset: "90d", label: "Last 90 days", from: NOW - 90 * DAY, to: NOW },
  { preset: "year", label: "Last 12 months", from: NOW - 365 * DAY, to: NOW },
  { preset: "all", label: "All time", from: NOW - 400 * DAY, to: NOW },
];

export const MOCK_FUEL_PRICES: FuelPriceRecord[] = [
  { id: 1, timestamp: NOW - 92 * DAY, pricePerLiter: 1.719, currency: "EUR" },
  { id: 2, timestamp: NOW - 71 * DAY, pricePerLiter: 1.745, currency: "EUR" },
  { id: 3, timestamp: NOW - 52 * DAY, pricePerLiter: 1.799, currency: "EUR" },
  { id: 4, timestamp: NOW - 34 * DAY, pricePerLiter: 1.769, currency: "EUR" },
  { id: 5, timestamp: NOW - 16 * DAY, pricePerLiter: 1.789, currency: "EUR" },
  { id: 6, timestamp: NOW - 4 * DAY, pricePerLiter: 1.819, currency: "EUR" },
];

export const MOCK_FUEL_EVENTS: FuelEventRecord[] = [
  {
    id: 104,
    tripId: 41,
    stageId: 411,
    timestamp: NOW - 1 * DAY - 3 * HOUR,
    litersAdded: 34.6,
    levelBeforeL: 10.2,
    levelAfterL: 44.8,
    source: "detected",
    confirmed: false,
  },
  {
    id: 103,
    tripId: 39,
    stageId: 392,
    timestamp: NOW - 4 * DAY,
    litersAdded: 38.2,
    levelBeforeL: 8.5,
    levelAfterL: 46.7,
    source: "detected",
    confirmed: true,
  },
  {
    id: 102,
    tripId: null,
    stageId: null,
    timestamp: NOW - 16 * DAY,
    litersAdded: 41.0,
    levelBeforeL: 6.4,
    levelAfterL: 47.4,
    source: "manual",
    confirmed: true,
  },
  {
    id: 101,
    tripId: null,
    stageId: null,
    timestamp: NOW - 34 * DAY,
    litersAdded: 36.5,
    levelBeforeL: 11.1,
    levelAfterL: 47.6,
    source: "detected",
    confirmed: true,
  },
];

export const MOCK_TRIP_SUMMARY: TripSummary = {
  period: {
    preset: "30d",
    from: NOW - 30 * DAY,
    to: NOW,
    previousFrom: NOW - 60 * DAY,
    previousTo: NOW - 30 * DAY,
  },
  cards: {
    distance: {
      value: 642.4,
      unit: "km",
      formatted: "642.4 km",
      trend: { delta: 118.2, direction: "up", comparable: true, previousValue: 524.2 },
    },
    liters: {
      value: 37.9,
      unit: "l",
      formatted: "37.90 l",
      trend: { delta: -2.4, direction: "down", comparable: true, previousValue: 40.3 },
    },
    spent: {
      value: 68.94,
      unit: "EUR",
      formatted: "68,94 €",
      trend: { delta: -3.85, direction: "down", comparable: true, previousValue: 72.79 },
    },
    avgConsumption: {
      value: 5.9,
      unit: "l_per_100km",
      formatted: "5.90 l/100km",
      trend: { delta: -0.42, direction: "down", comparable: true, previousValue: 6.32 },
    },
  },
  hasData: true,
  insights: {
    tripCount: 18,
    avgTripDistanceKm: 35.7,
    avgSpeedKmh: 56.4,
    movingSeconds: 41_020,
    idleSeconds: 4_860,
    costPerKm: 0.107,
    costPerKmFormatted: "0,11 €/km",
    latestFuelPrice: {
      pricePerLiter: 1.819,
      currency: "EUR",
      timestamp: NOW - 4 * DAY,
    },
    pendingRefuels: 1,
  },
};

/** An empty summary, so the mock can also demonstrate the `--` state. */
export const MOCK_TRIP_SUMMARY_EMPTY: TripSummary = {
  period: {
    preset: "today",
    from: NOW - DAY,
    to: NOW,
    previousFrom: NOW - 2 * DAY,
    previousTo: NOW - DAY,
  },
  cards: {
    distance: {
      value: null,
      unit: "km",
      formatted: "--",
      trend: { delta: null, direction: "neutral", comparable: false, previousValue: null },
    },
    liters: {
      value: null,
      unit: "l",
      formatted: "--",
      trend: { delta: null, direction: "neutral", comparable: false, previousValue: null },
    },
    spent: {
      value: null,
      unit: "EUR",
      formatted: "--",
      trend: { delta: null, direction: "neutral", comparable: false, previousValue: null },
    },
    avgConsumption: {
      value: null,
      unit: "l_per_100km",
      formatted: "--",
      trend: { delta: null, direction: "neutral", comparable: false, previousValue: null },
    },
  },
  hasData: false,
  insights: {
    tripCount: 0,
    avgTripDistanceKm: null,
    avgSpeedKmh: null,
    movingSeconds: 0,
    idleSeconds: 0,
    costPerKm: null,
    costPerKmFormatted: "--",
    latestFuelPrice: MOCK_FUEL_PRICES[MOCK_FUEL_PRICES.length - 1],
    pendingRefuels: 1,
  },
};

function buildMockBuckets(
  count: number,
  stepMs: number,
  seedBase: number,
  avgKm: number,
  pricePerLiter = 1.819,
) {
  return Array.from({ length: count }, (_, index) => {
    const random = seeded(index * 977 + seedBase);
    const idle = count >= 10 && (index === Math.floor(count * 0.35) || index === Math.floor(count * 0.35) + 1);
    const distanceKm = idle ? 0 : Math.round((random() * avgKm * 1.45 + avgKm * 0.25) * 10) / 10;
    const rate = 0.052 + random() * 0.022;
    const liters = Math.round(distanceKm * rate * 100) / 100;
    const cost = Math.round(liters * pricePerLiter * 100) / 100;
    return {
      start: NOW - (count - index) * stepMs,
      end: NOW - (count - index - 1) * stepMs,
      distanceKm,
      liters,
      cost,
    };
  });
}

export const MOCK_TRIP_SERIES: TripSeries = {
  from: NOW - 14 * DAY,
  to: NOW,
  granularity: "day",
  empty: false,
  buckets: buildMockBuckets(14, DAY, 13, 38),
};

interface MockPresetShape {
  granularity: BucketGranularity;
  count: number;
  stepMs: number;
  seed: number;
  avgKm: number;
  tripScale: number;
}

const PRESET_SHAPES: Record<string, MockPresetShape> = {
  today: { granularity: "hour", count: 12, stepMs: HOUR, seed: 7, avgKm: 5.2, tripScale: 0.12 },
  "7d": { granularity: "day", count: 7, stepMs: DAY, seed: 29, avgKm: 34, tripScale: 0.35 },
  "30d": { granularity: "day", count: 14, stepMs: DAY, seed: 13, avgKm: 44, tripScale: 1.0 },
  "90d": { granularity: "week", count: 12, stepMs: 7 * DAY, seed: 53, avgKm: 148, tripScale: 2.8 },
  year: { granularity: "week", count: 16, stepMs: 7 * DAY, seed: 79, avgKm: 195, tripScale: 9.5 },
  all: { granularity: "week", count: 18, stepMs: 7 * DAY, seed: 101, avgKm: 215, tripScale: 11.4 },
};

/** Preset-aware mock series so switching presets in browser dev renders genuinely distinct charts. */
export function mockSeriesFor(preset: string, pricePerLiter = 1.819): TripSeries {
  const window = mockWindowFor(preset);
  const shape = PRESET_SHAPES[preset] ?? PRESET_SHAPES["30d"];
  return {
    from: window.from,
    to: window.to,
    granularity: shape.granularity,
    empty: false,
    buckets: buildMockBuckets(shape.count, shape.stepMs, shape.seed, shape.avgKm, pricePerLiter),
  };
}

/** Preset-aware mock summary matching the buckets generated by `mockSeriesFor`. */
export function mockSummaryFor(
  preset: string,
  pricePerLiter = 1.819,
  pendingRefuels = 1,
): TripSummary {
  const window = mockWindowFor(preset);
  const series = mockSeriesFor(preset, pricePerLiter);
  const distanceKm = Math.round(series.buckets.reduce((s, b) => s + b.distanceKm, 0) * 10) / 10;
  const liters = Math.round(series.buckets.reduce((s, b) => s + b.liters, 0) * 100) / 100;
  const spent = Math.round(liters * pricePerLiter * 100) / 100;
  const lPer100 = distanceKm > 0 ? Math.round((liters / distanceKm) * 100 * 100) / 100 : null;
  const shape = PRESET_SHAPES[preset] ?? PRESET_SHAPES["30d"];
  const tripCount = Math.max(1, Math.round(18 * shape.tripScale));
  const avgTripDistanceKm = Math.round((distanceKm / tripCount) * 10) / 10;
  const avgSpeedKmh = preset === "today" ? 41.2 : preset === "7d" ? 52.8 : 58.6;
  const movingSeconds = Math.round((distanceKm / avgSpeedKmh) * 3600);
  const idleSeconds = Math.round(movingSeconds * 0.13);
  const costPerKm = distanceKm > 0 ? Math.round((spent / distanceKm) * 1000) / 1000 : null;
  const prevSpan = window.to - window.from;

  const fmtMoney = (v: number) => `${v.toFixed(2).replace(".", ",")} €`;
  const prevDistance = Math.round(distanceKm * 0.86 * 10) / 10;
  const prevLiters = Math.round(liters * 1.06 * 100) / 100;
  const prevSpent = Math.round(spent * 1.05 * 100) / 100;
  const prevCons = lPer100 !== null ? Math.round((lPer100 + 0.34) * 100) / 100 : null;

  return {
    period: {
      preset,
      from: window.from,
      to: window.to,
      previousFrom: window.from - prevSpan,
      previousTo: window.from,
    },
    cards: {
      distance: {
        value: distanceKm,
        unit: "km",
        formatted: `${distanceKm} km`,
        trend: {
          delta: Math.round((distanceKm - prevDistance) * 10) / 10,
          direction: distanceKm >= prevDistance ? "up" : "down",
          comparable: preset !== "all",
          previousValue: prevDistance,
        },
      },
      liters: {
        value: liters,
        unit: "l",
        formatted: `${liters.toFixed(2)} l`,
        trend: {
          delta: Math.round((liters - prevLiters) * 100) / 100,
          direction: liters <= prevLiters ? "down" : "up",
          comparable: preset !== "all",
          previousValue: prevLiters,
        },
      },
      spent: {
        value: spent,
        unit: "EUR",
        formatted: fmtMoney(spent),
        trend: {
          delta: Math.round((spent - prevSpent) * 100) / 100,
          direction: spent <= prevSpent ? "down" : "up",
          comparable: preset !== "all",
          previousValue: prevSpent,
        },
      },
      avgConsumption: {
        value: lPer100,
        unit: "l_per_100km",
        formatted: lPer100 !== null ? `${lPer100.toFixed(2)} l/100km` : "--",
        trend: {
          delta: lPer100 !== null && prevCons !== null ? Math.round((lPer100 - prevCons) * 100) / 100 : null,
          direction: "down",
          comparable: preset !== "all" && lPer100 !== null,
          previousValue: prevCons,
        },
      },
    },
    hasData: true,
    insights: {
      tripCount,
      avgTripDistanceKm,
      avgSpeedKmh,
      movingSeconds,
      idleSeconds,
      costPerKm,
      costPerKmFormatted: costPerKm !== null ? `${fmtMoney(costPerKm)}/km` : "--",
      latestFuelPrice: {
        pricePerLiter,
        currency: "EUR",
        timestamp: NOW - 4 * DAY,
      },
      pendingRefuels,
    },
  };
}

/**
 * Phased GPS breadcrumb around Modena: slow urban depart → smooth extraurban cruise
 * → fast ring-road stretch → urban arrival, so Speed & Consumption heatmaps show clear contrast.
 */
function routePoints(
  count: number,
  startLat: number,
  startLon: number,
  startTime: number,
  durationMs: number,
): TripCoordinate[] {
  const random = seeded(count * 31 + Math.round(startLat * 1000));
  let lat = startLat;
  let lon = startLon;
  let bearing = Math.PI / 5;
  const stepMs = count > 1 ? durationMs / (count - 1) : 12_000;

  return Array.from({ length: count }, (_, index) => {
    const progress = count > 1 ? index / (count - 1) : 0;
    bearing += (random() - 0.5) * 0.16;

    // Smooth speed profile: urban start -> cruise -> fast highway middle -> urban finish
    let baseSpeed: number;
    let baseConsumption: number;
    if (progress < 0.15 || progress > 0.87) {
      baseSpeed = 28 + random() * 20;
      baseConsumption = 7.4 + random() * 2.2;
    } else if (progress >= 0.35 && progress <= 0.68) {
      baseSpeed = 96 + random() * 26;
      baseConsumption = 6.2 + random() * 1.4;
    } else {
      baseSpeed = 62 + random() * 20;
      baseConsumption = 4.6 + random() * 1.2;
    }

    const stepKm = (baseSpeed / 3600) * (stepMs / 1000);
    lat += (stepKm / 111.32) * Math.cos(bearing);
    lon += (stepKm / (111.32 * Math.cos((lat * Math.PI) / 180))) * Math.sin(bearing);

    return {
      timestamp: Math.round(startTime + index * stepMs),
      lat,
      lon,
      speedKmh: Math.round(baseSpeed),
      consumptionLPer100km: Math.round(baseConsumption * 100) / 100,
    };
  });
}

/** Wraps a route in the `{ points, bounds }` payload the map consumes. */
function coordinatesFor(
  tripId: number,
  count: number,
  offset: number,
  startTime: number,
  durationMs: number,
) {
  const points = routePoints(count, 44.6471 + offset, 10.9252 + offset, startTime, durationMs);
  const lats = points.map((point) => point.lat);
  const lons = points.map((point) => point.lon);
  return {
    tripId,
    points,
    bounds: {
      minLat: Math.min(...lats),
      minLon: Math.min(...lons),
      maxLat: Math.max(...lats),
      maxLon: Math.max(...lons),
    },
  };
}

interface MockTripSeed {
  id: number;
  title: string | null;
  startTime: number;
  durationMs: number;
  distanceKm: number;
  liters: number;
  cost: number;
  legs: number;
  roadTrip: boolean;
  stageOffsets: number[];
}

const MOCK_TRIP_SEEDS: MockTripSeed[] = [
  {
    id: 41,
    title: "Modena → Bologna A/R",
    startTime: NOW - 2 * DAY,
    durationMs: 2.4 * HOUR,
    distanceKm: 184.5,
    liters: 10.42,
    cost: 18.95,
    legs: 2,
    roadTrip: true,
    stageOffsets: [0, 75],
  },
  {
    id: 40,
    title: null,
    startTime: NOW - 3 * DAY,
    durationMs: 1.25 * HOUR,
    distanceKm: 74.2,
    liters: 4.38,
    cost: 7.97,
    legs: 1,
    roadTrip: false,
    stageOffsets: [0],
  },
  {
    id: 39,
    title: "Passo dell'Abetone",
    startTime: NOW - 5 * DAY,
    durationMs: 4.1 * HOUR,
    distanceKm: 238.7,
    liters: 14.92,
    cost: 27.14,
    legs: 3,
    roadTrip: true,
    stageOffsets: [0, 82, 168],
  },
  {
    id: 38,
    title: null,
    startTime: NOW - 9 * DAY,
    durationMs: 0.42 * HOUR,
    distanceKm: 16.4,
    liters: 1.18,
    cost: 2.15,
    legs: 1,
    roadTrip: false,
    stageOffsets: [0],
  },
  {
    id: 37,
    title: "Reggio Emilia",
    startTime: NOW - 14 * DAY,
    durationMs: 0.95 * HOUR,
    distanceKm: 58.6,
    liters: 3.31,
    cost: 5.92,
    legs: 1,
    roadTrip: false,
    stageOffsets: [0],
  },
];

function stageFor(seed: MockTripSeed, index: number, offsetMin: number) {
  const legDistance = seed.distanceKm / seed.legs;
  const legLiters = seed.liters / seed.legs;
  const legDurationMs = Math.round(seed.durationMs / seed.legs);
  const startTime = seed.startTime + offsetMin * 60_000;
  return {
    id: seed.id * 10 + index + 1,
    tripId: seed.id,
    stageNumber: index + 1,
    startTime,
    endTime: startTime + legDurationMs,
    startLat: 44.6471 + index * 0.02,
    startLon: 10.9252 + index * 0.02,
    endLat: 44.6471 + (index + 1) * 0.04,
    endLon: 10.9252 + (index + 1) * 0.04,
    distanceKm: Math.round(legDistance * 10) / 10,
    fuelLiters: Math.round(legLiters * 100) / 100,
    avgConsumptionLPer100km:
      legDistance > 0 ? Math.round((legLiters / legDistance) * 100 * 100) / 100 : null,
    idleSeconds: 210 + index * 75,
    movingSeconds: Math.round(legDurationMs / 1000) - (210 + index * 75),
    maxSpeedKmh: 112 + index * 7,
    avgSpeedKmh: 66 + index * 4,
    startOdometerKm: 98_200 + seed.id * 45 + index * Math.round(legDistance),
    endOdometerKm: 98_200 + seed.id * 45 + (index + 1) * Math.round(legDistance),
    status: "completed" as const,
    pointCount: 90 + index * 15,
  };
}

export const MOCK_TRIPS: TripListItem[] = MOCK_TRIP_SEEDS.map((seed) => ({
  id: seed.id,
  title: seed.title,
  startTime: seed.startTime,
  endTime: seed.startTime + seed.durationMs,
  totalDistanceKm: seed.distanceKm,
  totalFuelLiters: seed.liters,
  fuelCost: seed.cost,
  isRoadTrip: seed.roadTrip,
  status: "completed",
  startOdometerKm: 98_200 + seed.id * 45,
  endOdometerKm: 98_200 + seed.id * 45 + Math.round(seed.distanceKm),
  legs: seed.legs,
  avgConsumptionLPer100km: Math.round((seed.liters / seed.distanceKm) * 100 * 100) / 100,
  avgConsumptionKmPerL: Math.round((seed.distanceKm / seed.liters) * 100) / 100,
  hasRoute: true,
}));

export const MOCK_TRIP_DETAILS: Record<number, TripDetail> = Object.fromEntries(
  MOCK_TRIP_SEEDS.map((seed) => {
    const stages = seed.stageOffsets.map((offset, index) => stageFor(seed, index, offset));
    const movingSeconds = stages.reduce((sum, stage) => sum + stage.movingSeconds, 0);
    const idleSeconds = stages.reduce((sum, stage) => sum + stage.idleSeconds, 0);
    const list = MOCK_TRIPS.find((trip) => trip.id === seed.id);
    const detail: TripDetail = {
      ...(list as TripListItem),
      stages,
      stats: {
        idleSeconds,
        movingSeconds,
        avgSpeedKmh: Math.round((seed.distanceKm / (movingSeconds / 3600)) * 10) / 10,
        maxSpeedKmh: Math.max(...stages.map((stage) => stage.maxSpeedKmh ?? 0)),
        avgConsumptionLPer100km:
          Math.round((seed.liters / seed.distanceKm) * 100 * 100) / 100,
        avgConsumptionKmPerL: Math.round((seed.distanceKm / seed.liters) * 100) / 100,
      },
      legs: stages.length,
    };
    return [seed.id, detail];
  }),
);

export const MOCK_TRIP_COORDINATES: Record<number, ReturnType<typeof coordinatesFor>> =
  Object.fromEntries(
    MOCK_TRIP_SEEDS.map((seed, index) => [
      seed.id,
      coordinatesFor(seed.id, 120 + seed.legs * 30, index * 0.02, seed.startTime, seed.durationMs),
    ]),
  );

export const MOCK_TRIP_STATUS: TripIngestStatus = {
  lastSampleAt: NOW - 1000,
  simulation: true,
  locationAttached: true,
  vehicleSamples: 18_420,
  locationSamples: 18_420,
  activeTripId: null,
  activeStageId: null,
  pendingRefuels: 1,
  tripCount: MOCK_TRIPS.length,
  preferences: MOCK_TRIP_PREFERENCES,
};

export const MOCK_TRIP_STATE: TripState = {
  status: {
    lastSampleAt: MOCK_TRIP_STATUS.lastSampleAt,
    simulation: true,
    locationAttached: true,
    vehicleSamples: MOCK_TRIP_STATUS.vehicleSamples,
    locationSamples: MOCK_TRIP_STATUS.locationSamples,
    activeTripId: null,
    activeStageId: null,
    pendingRefuels: 1,
  },
  preferences: MOCK_TRIP_PREFERENCES,
  tripCount: MOCK_TRIPS.length,
  dataRevision: 0,
  maintenance: { revision: 0, overdue: 0, soon: 0, odometerKm: 98_420 },
};

/** The window a mock request resolves to, for the period the user picked. */
export function mockWindowFor(preset: string): { from: number; to: number } {
  const descriptor =
    MOCK_TRIP_PERIODS.find((period) => period.preset === preset) ?? MOCK_TRIP_PERIODS[2];
  return { from: descriptor.from, to: descriptor.to };
}
