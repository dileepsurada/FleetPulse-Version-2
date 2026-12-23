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
  stopType?: string;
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
  maxBuses?: number;
  baselineBuses: number;
  importance: 'High' | 'Medium' | 'Standard';
  repositioningMin: number; // avg deadhead time to reposition a bus onto this route
  description: string;
}

export interface FleetBus {
  id: string;
  registrationNo: string;
  capacity: number;
  status: string;
  depotStopId?: string | null;
  currentRouteId?: string | null;
  currentStopId?: string | null;
  fuelType: string;
  isAvailable: boolean;
}

export interface DemandRecord {
  date: string; // YYYY-MM-DD
  routeId: string;
  timeWindow: TimeWindowId;
  stopId?: string;
  passengerCount: number;
  dayOfWeek: number; // 0 = Sun, 6 = Sat
  isWeekend: boolean;
  split: 'train' | 'val' | 'test';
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
  r2?: number;
  mape: number;
  valMae?: number;
  valRmse?: number;
  valR2?: number;
  testSamples: number;
  valSamples?: number;
  trainSamples: number;
}

export interface ForecastSplits {
  trainPeriod: string;
  valPeriod: string;
  testPeriod: string;
  trainSamples: number;
  valSamples: number;
  testSamples: number;
}

export interface ForecastOutput {
  runId?: string;
  selectedModel: ForecastModelType;
  bestModel: ForecastModelType;
  metricsByModel: Record<ForecastModelType, ModelMetrics>;
  testPredictions: ForecastPoint[];
  futureForecasts: Record<string, Record<TimeWindowId, number>>; // routeId -> window -> predicted passengers
  targetDateLabel: string;
  targetIsWeekend: boolean;
  splits?: ForecastSplits;
  selectionCriterion?: string;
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
  breakdownBusIds?: string[];
  travelTimeIncreasePct?: number;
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
  assignedBusIds?: string[];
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
  solverStatus?: string;
  decisionReason?: string;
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
  solverStatus?: string;
}

export interface BusMovement {
  timeWindow: TimeWindowId;
  busId: string;
  fromRouteId: string;
  toRouteId: string;
  travelTimeMin: number;
  distanceKm: number;
  travelTimeSource: string;
  feasible: boolean;
  reason: string;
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
  runId?: string;
  solverEngine?: string;
  solverStatus?: string;
  availableBuses?: number;
  baseline: AllocationSummary;
  optimized: AllocationSummary;
  busMovements?: BusMovement[];
  recommendations: Recommendation[];
  waitTimeDeltaPct: number; // negative = reduction (improvement)
  unmetDeltaPct: number;
  costDeltaPct: number;
  fleetUtilDeltaPts: number;
  capacityUtilDeltaPts: number;
}

export interface PulseGuardAlertItem {
  id: string;
  severity: 'critical' | 'warning' | 'info';
  routeId: string | null;
  donorRouteId: string | null;
  recommendedBusId: string | null;
  timeWindow: TimeWindowId;
  predictedDemand: number;
  currentCapacity: number;
  capacityShortage: number;
  travelTimeMin: number | null;
  arrivesBeforePeak: boolean;
  feasible: boolean;
  title: string;
  message: string;
  recommendation: string;
  reasons: string[];
  expectedImprovement: string;
  actionLabel: string;
  targetScreen: ScreenId;
  targetRouteId?: string | null;
}

export interface PulseGuardResponse {
  runId: string;
  totalAlerts: number;
  criticalCount: number;
  feasibleRecommendations: number;
  alerts: PulseGuardAlertItem[];
}

export interface DatasetSourceItem {
  id: number;
  key: string;
  name: string;
  category: string;
  sourceName: string;
  sourceUrl: string | null;
  license: string;
  isRealData: boolean;
  isDownloaded: boolean;
  isActive: boolean;
  cityScope: string;
  recordCount: number;
  routeCount: number;
  dateRangeStart: string | null;
  dateRangeEnd: string | null;
  columns: string[];
  hasPassengerDemand: boolean;
  limitations: string;
  verificationStatus: string;
}

export interface DatasetSummaryResponse {
  databaseBackend: string;
  totalDemandRecords: number;
  totalRoutes: number;
  totalStops: number;
  totalBuses: number;
  mlTransparency: {
    modelUsed: string;
    trainPeriod: string;
    valPeriod: string;
    testPeriod: string;
    trainSamples: number;
    valSamples: number;
    testSamples: number;
    mae: number;
    rmse: number;
    r2: number;
    mape: number;
    selectionCriterion: string;
  };
  sources: DatasetSourceItem[];
}

export interface CsvImportReport {
  fileName: string;
  totalRows: number;
  validRows: number;
  skippedRows: number;
  uniqueRoutes: string[];
  dateRange: string;
  warnings: string[];
  classification?: string;
  error?: string;
}
