export type TimeWindowId = 'morning' | 'afternoon' | 'evening' | 'night';

export type ScreenId =
  | 'overview'
  | 'forecast'
  | 'network'
  | 'optimizer'
  | 'simulator'
  | 'analytics'
  | 'manage';

export type ForecastModelType = 'baseline' | 'ridge' | 'forest' | 'gbdt';

export interface TimeWindowMeta {
  id: TimeWindowId;
  label: string;
  shortLabel: string;
  range: string;
  durationMinutes: number;
  hours: number;
}

export interface BusStop {
  id: string;
  name: string;
  lat: number;
  lng: number;
  zone: string;
  isHub?: boolean;
}

export interface BusRoute {
  id: string;
  code: string;
  name: string;
  corridor: string;
  color: string;
  stopIds: string[];
  distanceKm: number; // one-way
  travelDurationMin: number; // one-way
  roundTripDurationMin: number; // complete cycle including layover
  minBuses: number;
  baselineBuses: number;
  importance: 'High' | 'Medium' | 'Standard';
  repositioningMin: number; // avg deadhead time to reposition a bus onto this route
  description: string;
}

export interface DemandRecord {
  date: string; // YYYY-MM-DD
  routeId: string;
  timeWindow: TimeWindowId;
  stopId?: string;
  passengerCount: number;
  dayOfWeek: number; // 0 = Sun, 6 = Sat
  isWeekend: boolean;
  split: 'train' | 'test';
  source: 'synthetic' | 'csv';
}

export interface ForecastPoint {
  date: string;
  routeId: string;
  timeWindow: TimeWindowId;
  actual?: number;
  predicted: number;
  baselinePredicted: number;
  isWeekend: boolean;
}

export interface ModelMetrics {
  model: ForecastModelType;
  label: string;
  mae: number;
  rmse: number;
  mape: number;
  testSamples: number;
  trainSamples: number;
}

export interface ForecastOutput {
  selectedModel: ForecastModelType;
  bestModel: ForecastModelType;
  metricsByModel: Record<ForecastModelType, ModelMetrics>;
  testPredictions: ForecastPoint[];
  futureForecasts: Record<string, Record<TimeWindowId, number>>; // routeId -> window -> predicted passengers
  targetDateLabel: string;
  targetIsWeekend: boolean;
}

export interface ScenarioConfig {
  name: string;
  fleetSize: number;
  busCapacity: number;
  demandMultiplier: number; // global scale e.g. 1.0 = normal
  routeDemandMultipliers: Record<string, number>; // per-route multipliers R1..R5
  peakSurgeMode: boolean; // amplifies morning & evening windows
  targetDayType: 'weekday' | 'weekend';
  disabledRouteIds: string[];
  costPerKm: number;
  maxRepositionPenalty: number; // weight 0..2
}

export interface RouteWindowAllocation {
  routeId: string;
  timeWindow: TimeWindowId;
  predictedDemand: number;
  effectiveDemand: number; // includes spillover if nearby route disabled
  spilloverAdded: number;
  isDisabled: boolean;
  buses: number;
  trips: number;
  headwayMin: number | null;
  totalCapacity: number;
  loadFactorPct: number;
  avgWaitMin: number;
  unmetPassengers: number;
  passengersServed: number;
  vehicleHours: number;
  vehicleDistanceKm: number;
  operatingCost: number;
  repositionedIn: number;
  repositionedMin: number;
  riskLevel: 'Nominal' | 'Elevated' | 'Overcrowded' | 'Disabled';
}

export interface AllocationSummary {
  label: 'Baseline' | 'Optimized';
  allocations: RouteWindowAllocation[];
  totalBusesAllocatedMax: number;
  totalBusHours: number;
  totalVehicleKm: number;
  totalOperatingCost: number;
  totalDemand: number;
  totalServed: number;
  totalUnmet: number;
  avgWaitMin: number;
  capacityUtilizationPct: number;
  fleetUtilizationPct: number;
  totalRepositionMoves: number;
  overcrowdedSlots: number;
  constraintsValid: boolean;
  constraintNotes: string[];
}

export interface Recommendation {
  id: string;
  timeWindow: TimeWindowId;
  type: 'reassign' | 'add' | 'reduce' | 'disruption' | 'constraint' | 'optimal';
  priority: 'high' | 'medium' | 'info';
  title: string;
  routeIds: string[];
  reason: string;
  limitation: string;
  impactSummary: string;
}

export interface ComparisonResult {
  baseline: AllocationSummary;
  optimized: AllocationSummary;
  recommendations: Recommendation[];
  waitTimeDeltaPct: number; // negative = reduction (improvement)
  unmetDeltaPct: number;
  costDeltaPct: number;
  fleetUtilDeltaPts: number;
  capacityUtilDeltaPts: number;
}

export interface CsvImportReport {
  fileName: string;
  totalRows: number;
  validRows: number;
  skippedRows: number;
  uniqueRoutes: string[];
  dateRange: string;
  warnings: string[];
  error?: string;
}
