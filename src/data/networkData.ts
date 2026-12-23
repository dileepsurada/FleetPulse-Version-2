import { BusRoute, BusStop, DemandRecord, ScenarioConfig, TimeWindowId, TimeWindowMeta } from '../types/transit';

export const TIME_WINDOWS: TimeWindowMeta[] = [
  { id: 'morning', label: 'Morning Peak', shortLabel: 'Morning', range: '06:00–10:00', durationMinutes: 240, hours: 4 },
  { id: 'afternoon', label: 'Afternoon Midday', shortLabel: 'Afternoon', range: '10:00–14:00', durationMinutes: 240, hours: 4 },
  { id: 'evening', label: 'Evening Peak', shortLabel: 'Evening', range: '14:00–19:00', durationMinutes: 300, hours: 5 },
  { id: 'night', label: 'Night Off-Peak', shortLabel: 'Night', range: '19:00–22:00', durationMinutes: 180, hours: 3 },
];

export const TIME_WINDOW_MAP: Record<TimeWindowId, TimeWindowMeta> = TIME_WINDOWS.reduce(
  (acc, tw) => {
    acc[tw.id] = tw;
    return acc;
  },
  {} as Record<TimeWindowId, TimeWindowMeta>
);

// 24 stops across Greater Visakhapatnam and surrounding towns (coordinates grounded from search)
export const BUS_STOPS: BusStop[] = [
  { id: 'S01', name: 'RTC Complex (Dwaraka)', lat: 17.7237, lng: 83.3072, zone: 'Central', isHub: true },
  { id: 'S02', name: 'Maddilapalem', lat: 17.7382, lng: 83.3230, zone: 'Central East', isHub: true },
  { id: 'S03', name: 'Jagadamba Centre', lat: 17.7124, lng: 83.3030, zone: 'Old Town', isHub: true },
  { id: 'S04', name: 'RK Beach', lat: 17.7142, lng: 83.3236, zone: 'Coastal' },
  { id: 'S05', name: 'Siripuram', lat: 17.7204, lng: 83.3168, zone: 'Central' },
  { id: 'S06', name: 'Vizag Railway Station', lat: 17.7221, lng: 83.2897, zone: 'Central West', isHub: true },
  { id: 'S07', name: 'Gurudwara Junction', lat: 17.7275, lng: 83.2980, zone: 'Central' },
  { id: 'S08', name: 'Kancharapalem', lat: 17.7300, lng: 83.2779, zone: 'West' },
  { id: 'S09', name: 'NAD X Road', lat: 17.7424, lng: 83.2366, zone: 'West Hub', isHub: true },
  { id: 'S10', name: 'MVP Colony', lat: 17.7423, lng: 83.3357, zone: 'East' },
  { id: 'S11', name: 'Hanumanthuwaka', lat: 17.7604, lng: 83.3301, zone: 'North East' },
  { id: 'S12', name: 'Sagarnagar', lat: 17.7652, lng: 83.3562, zone: 'Coastal' },
  { id: 'S13', name: 'Rushikonda', lat: 17.8025, lng: 83.3853, zone: 'Coastal IT' },
  { id: 'S14', name: 'Madhurawada', lat: 17.8102, lng: 83.3540, zone: 'North IT', isHub: true },
  { id: 'S15', name: 'Bheemili', lat: 17.8904, lng: 83.4555, zone: 'Outer Coastal' },
  { id: 'S16', name: 'Tagarapuvalasa', lat: 17.9311, lng: 83.4289, zone: 'Outer North' },
  { id: 'S17', name: 'Simhachalam', lat: 17.7726, lng: 83.2434, zone: 'Northwest' },
  { id: 'S18', name: 'Pendurthi', lat: 17.8333, lng: 83.2000, zone: 'Outer NW' },
  { id: 'S19', name: 'Kothavalasa', lat: 17.8917, lng: 83.1859, zone: 'Satellite NW' },
  { id: 'S20', name: 'Vizag Airport (VTZ)', lat: 17.7212, lng: 83.2245, zone: 'West' },
  { id: 'S21', name: 'Gajuwaka', lat: 17.7000, lng: 83.2167, zone: 'Industrial', isHub: true },
  { id: 'S22', name: 'Steel Plant', lat: 17.6128, lng: 83.1919, zone: 'South Industrial' },
  { id: 'S23', name: 'Kurmannapalem', lat: 17.6850, lng: 83.1675, zone: 'Industrial West' },
  { id: 'S24', name: 'Anakapalle', lat: 17.6913, lng: 83.0039, zone: 'Satellite SW' },
];

export const STOP_MAP: Record<string, BusStop> = BUS_STOPS.reduce(
  (acc, stop) => {
    acc[stop.id] = stop;
    return acc;
  },
  {} as Record<string, BusStop>
);

// 5 interconnected Visakhapatnam corridors summing to 20 baseline buses (rigid 4 buses/route fixed allocation)
export const BUS_ROUTES: BusRoute[] = [
  {
    id: 'R1',
    code: 'R1',
    name: 'Anakapalle–RTC Express',
    corridor: 'Anakapalle · Kurmannapalem · Gajuwaka · NAD · RTC Complex',
    color: '#2563EB', // Cobalt Blue
    stopIds: ['S24', 'S23', 'S21', 'S20', 'S09', 'S08', 'S06', 'S01'],
    distanceKm: 34.5,
    travelDurationMin: 32,
    roundTripDurationMin: 64,
    minBuses: 2,
    baselineBuses: 4,
    importance: 'High',
    repositioningMin: 12,
    description: 'High-volume industrial commuter trunk linking Anakapalle, Kurmannapalem, Gajuwaka, and NAD Junction with RTC Complex.',
  },
  {
    id: 'R2',
    code: 'R2',
    name: 'RK Beach–Bheemili Coastal',
    corridor: 'Jagadamba · RK Beach · MVP · Rushikonda · Bheemili',
    color: '#0D9488', // Deep Teal
    stopIds: ['S03', 'S04', 'S05', 'S01', 'S02', 'S10', 'S12', 'S13', 'S15'],
    distanceKm: 29.8,
    travelDurationMin: 28,
    roundTripDurationMin: 56,
    minBuses: 2,
    baselineBuses: 4,
    importance: 'High',
    repositioningMin: 10,
    description: 'Scenic coastal and campus corridor connecting Jagadamba, RK Beach, MVP Colony, Rushikonda IT SEZ, and Bheemili.',
  },
  {
    id: 'R3',
    code: 'R3',
    name: 'Madhurawada IT Corridor',
    corridor: 'RTC Complex · Maddilapalem · Hanumanthuwaka · Madhurawada · Tagarapuvalasa',
    color: '#EA580C', // Burnt Orange
    stopIds: ['S01', 'S07', 'S02', 'S11', 'S14', 'S16'],
    distanceKm: 28.4,
    travelDurationMin: 36,
    roundTripDurationMin: 74,
    minBuses: 2,
    baselineBuses: 4,
    importance: 'Medium',
    repositioningMin: 15,
    description: 'NH-16 and BRTS arterial serving residential suburbs, colleges, Madhurawada, and Tagarapuvalasa.',
  },
  {
    id: 'R4',
    code: 'R4',
    name: 'Simhachalam–Kothavalasa Line',
    corridor: 'Jagadamba · Railway Stn · NAD · Simhachalam · Pendurthi · Kothavalasa',
    color: '#7C3AED', // Deep Violet
    stopIds: ['S03', 'S01', 'S06', 'S09', 'S17', 'S18', 'S19'],
    distanceKm: 27.6,
    travelDurationMin: 30,
    roundTripDurationMin: 62,
    minBuses: 2,
    baselineBuses: 4,
    importance: 'Medium',
    repositioningMin: 14,
    description: 'Northwest corridor linking central Vizag and the railway junction to Simhachalam, Pendurthi, and Kothavalasa.',
  },
  {
    id: 'R5',
    code: 'R5',
    name: 'Steel Plant–Airport Loop',
    corridor: 'Maddilapalem · RTC Complex · Airport · Gajuwaka · Steel Plant',
    color: '#0891B2', // Cyan-Teal
    stopIds: ['S02', 'S01', 'S07', 'S08', 'S20', 'S21', 'S23', 'S22'],
    distanceKm: 26.2,
    travelDurationMin: 26,
    roundTripDurationMin: 54,
    minBuses: 1,
    baselineBuses: 4,
    importance: 'Standard',
    repositioningMin: 12,
    description: 'South industrial shuttle tying Maddilapalem, Vizag Airport, Gajuwaka, and Visakhapatnam Steel Plant.',
  },
];

export const ROUTE_MAP: Record<string, BusRoute> = BUS_ROUTES.reduce(
  (acc, route) => {
    acc[route.id] = route;
    return acc;
  },
  {} as Record<string, BusRoute>
);

export const DEFAULT_ROUTE_MULTIPLIERS: Record<string, number> = {
  R1: 1.0,
  R2: 1.0,
  R3: 1.0,
  R4: 1.0,
  R5: 1.0,
};

export const DEFAULT_SCENARIO: ScenarioConfig = {
  name: 'Standard Operations Baseline',
  fleetSize: 20,
  busCapacity: 55,
  demandMultiplier: 1.0,
  routeDemandMultipliers: { ...DEFAULT_ROUTE_MULTIPLIERS },
  peakSurgeMode: false,
  targetDayType: 'weekday',
  disabledRouteIds: [],
  costPerKm: 48,
  maxRepositionPenalty: 0.45,
};

// Map stops to routes that serve them (for shared stop identification and graph topology)
export function getRoutesForStop(stopId: string, routes: BusRoute[] = BUS_ROUTES): BusRoute[] {
  return routes.filter((r) => r.stopIds.includes(stopId));
}

export function getSharedStops(
  stops: BusStop[] = BUS_STOPS,
  routes: BusRoute[] = BUS_ROUTES
): Array<{ stop: BusStop; routes: BusRoute[] }> {
  return stops
    .map((stop) => ({
      stop,
      routes: getRoutesForStop(stop.id, routes),
    }))
    .filter((item) => item.routes.length >= 2);
}

// Connected routes via shared stops (used for disruption spillover)
export function getConnectedRouteIds(routeId: string, routes: BusRoute[] = BUS_ROUTES): string[] {
  const target = routes.find((r) => r.id === routeId);
  if (!target) return [];
  const connected = new Set<string>();
  target.stopIds.forEach((stopId) => {
    routes.forEach((r) => {
      if (r.id !== routeId && r.stopIds.includes(stopId)) {
        connected.add(r.id);
      }
    });
  });
  return Array.from(connected);
}

/**
 * Estimates one-way road distance (km) along an ordered sequence of stops using
 * Haversine distance multiplied by a 1.28 urban road factor.
 */
export function estimateRouteDistanceKm(stopIds: string[], stops: BusStop[]): number {
  const stopLookup: Record<string, BusStop> = {};
  stops.forEach((s) => {
    stopLookup[s.id] = s;
  });
  let straightKm = 0;
  for (let i = 0; i < stopIds.length - 1; i++) {
    const a = stopLookup[stopIds[i]];
    const b = stopLookup[stopIds[i + 1]];
    if (!a || !b) continue;
    const toRad = (deg: number) => (deg * Math.PI) / 180;
    const dLat = toRad(b.lat - a.lat);
    const dLng = toRad(b.lng - a.lng);
    const h =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    straightKm += 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
  }
  return Math.max(2.0, Number((straightKm * 1.28).toFixed(1)));
}

export function buildCorridorLabel(stopIds: string[], stops: BusStop[]): string {
  const stopLookup: Record<string, BusStop> = {};
  stops.forEach((s) => {
    stopLookup[s.id] = s;
  });
  const names = stopIds.map((id) => stopLookup[id]?.name.replace(/\s*\(.*?\)\s*/g, '').trim()).filter(Boolean);
  if (names.length <= 5) return names.join(' · ');
  const step = (names.length - 1) / 4;
  return [0, 1, 2, 3, 4].map((i) => names[Math.round(i * step)]).join(' · ');
}

// Deterministic seeded PRNG (Mulberry32) so synthetic datasets stay reproducible
function createRng(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let x = Math.imul(t ^ (t >>> 15), 1 | t);
    x ^= x + Math.imul(x ^ (x >>> 7), 61 | x);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussianNoise(rng: () => number): number {
  const u = Math.max(1e-6, rng());
  const v = Math.max(1e-6, rng());
  return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
}

/**
 * Documented Synthetic Demand Assumptions (Visakhapatnam Metro):
 * - 56 historical days (42 training / 14 held-out chronological test)
 * - Route R1 (Anakapalle–RTC Express) & R2 (RK Beach–Bheemili Coastal) carry heavy weekday morning/evening peaks
 * - Route R3 (Madhurawada IT Corridor) peaks moderately during afternoon & evening
 * - Route R4 (Simhachalam–Kothavalasa Line) grows on weekends with temple and suburban travel
 * - Route R5 (Steel Plant–Airport Loop) has lower midday demand, making it a strong reallocation donor
 */
const BASE_DEMAND_TABLE: Record<string, Record<TimeWindowId, { weekday: number; weekend: number }>> = {
  R1: {
    morning: { weekday: 840, weekend: 290 },
    afternoon: { weekday: 690, weekend: 480 },
    evening: { weekday: 880, weekend: 340 },
    night: { weekday: 210, weekend: 170 },
  },
  R2: {
    morning: { weekday: 760, weekend: 260 },
    afternoon: { weekday: 740, weekend: 510 },
    evening: { weekday: 720, weekend: 360 },
    night: { weekday: 240, weekend: 190 },
  },
  R3: {
    morning: { weekday: 410, weekend: 210 },
    afternoon: { weekday: 520, weekend: 440 },
    evening: { weekday: 540, weekend: 320 },
    night: { weekday: 145, weekend: 120 },
  },
  R4: {
    morning: { weekday: 280, weekend: 270 },
    afternoon: { weekday: 390, weekend: 580 },
    evening: { weekday: 320, weekend: 410 },
    night: { weekday: 120, weekend: 155 },
  },
  R5: {
    morning: { weekday: 190, weekend: 110 },
    afternoon: { weekday: 210, weekend: 145 },
    evening: { weekday: 175, weekend: 125 },
    night: { weekday: 80, weekend: 65 },
  },
};

function getDefaultRouteDemand(route: BusRoute, twId: TimeWindowId, isWeekend: boolean): number {
  const entry = BASE_DEMAND_TABLE[route.id]?.[twId];
  if (entry) return isWeekend ? entry.weekend : entry.weekday;
  // Deterministic profile for admin-created routes scaled by priority & stop count
  const importanceScale = route.importance === 'High' ? 1.25 : route.importance === 'Medium' ? 0.95 : 0.72;
  const stopScale = Math.min(1.4, Math.max(0.75, route.stopIds.length / 6));
  const windowProfile: Record<TimeWindowId, { weekday: number; weekend: number }> = {
    morning: { weekday: 440, weekend: 220 },
    afternoon: { weekday: 380, weekend: 360 },
    evening: { weekday: 460, weekend: 280 },
    night: { weekday: 140, weekend: 120 },
  };
  const base = isWeekend ? windowProfile[twId].weekend : windowProfile[twId].weekday;
  return Math.round(base * importanceScale * stopScale);
}

export function generateSyntheticDemand(
  totalDays = 56,
  seed = 20261222,
  routes: BusRoute[] = BUS_ROUTES
): DemandRecord[] {
  const rng = createRng(seed);
  const records: DemandRecord[] = [];
  const startDate = new Date('2026-10-26T00:00:00Z');
  const trainCutoff = Math.floor(totalDays * 0.75); // 42 train / 14 test

  const dowFactor: Record<number, number> = {
    0: 0.92, // Sun
    1: 1.03, // Mon
    2: 1.07, // Tue
    3: 1.06, // Wed
    4: 1.04, // Thu
    5: 0.96, // Fri
    6: 1.08, // Sat
  };

  for (let d = 0; d < totalDays; d++) {
    const dt = new Date(startDate.getTime() + d * 86400000);
    const isoDate = dt.toISOString().slice(0, 10);
    const dayOfWeek = dt.getUTCDay();
    const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;
    const trendFactor = 1 + (d / totalDays) * 0.06; // subtle 6% ridership growth over 8 weeks
    const split: 'train' | 'test' = d < trainCutoff ? 'train' : 'test';

    // Correlated daily weather/event shock across network
    const dailyShock = 1 + gaussianNoise(rng) * 0.045;

    for (const route of routes) {
      for (const tw of TIME_WINDOWS) {
        const base = getDefaultRouteDemand(route, tw.id, isWeekend);
        const routeNoise = 1 + gaussianNoise(rng) * 0.068;
        const count = Math.max(
          45,
          Math.round(base * (dowFactor[dayOfWeek] ?? 1) * trendFactor * dailyShock * routeNoise)
        );
        records.push({
          date: isoDate,
          routeId: route.id,
          timeWindow: tw.id,
          passengerCount: count,
          dayOfWeek,
          isWeekend,
          split,
          source: 'synthetic',
        });
      }
    }
  }

  return records;
}
