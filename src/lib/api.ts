import {
  BusRoute,
  BusStop,
  ComparisonResult,
  CsvImportReport,
  DatasetSummaryResponse,
  FleetBus,
  ForecastModelType,
  ForecastOutput,
  PulseGuardResponse,
  ScenarioConfig,
  TimeWindowId,
} from '../types/transit';

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: init?.body instanceof FormData ? undefined : { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    ...init,
  });
  const contentType = res.headers.get('content-type') ?? '';
  const rawText = await res.text();
  const looksLikeHtml =
    contentType.includes('text/html') ||
    rawText.trimStart().toLowerCase().startsWith('<!doctype') ||
    rawText.trimStart().toLowerCase().startsWith('<html');

  let parsed: unknown = null;
  if (!looksLikeHtml && rawText.trim().length > 0) {
    try {
      parsed = JSON.parse(rawText);
    } catch {
      if (!res.ok) {
        throw new Error(`Request failed (${res.status}): ${rawText.slice(0, 160)}`);
      }
      throw new Error(`Expected JSON response from ${url}, but received invalid JSON.`);
    }
  }

  if (!res.ok) {
    if (parsed && typeof parsed === 'object' && 'detail' in parsed && typeof (parsed as { detail?: unknown }).detail === 'string') {
      throw new Error((parsed as { detail: string }).detail);
    }
    if (looksLikeHtml) {
      throw new Error(
        `Backend API returned HTML instead of JSON (HTTP ${res.status}) for ${url}. Ensure the FleetPulse FastAPI server is running and /api requests are proxied.`
      );
    }
    throw new Error(`Request failed (${res.status})`);
  }

  if (looksLikeHtml || parsed === null) {
    throw new Error(
      `Backend API returned HTML instead of JSON for ${url}. Ensure the FleetPulse FastAPI server is running and /api requests are proxied.`
    );
  }

  return parsed as T;
}

export interface DashboardPayload {
  stops: BusStop[];
  routes: BusRoute[];
  buses: FleetBus[];
  scenario: ScenarioConfig;
  forecast: ForecastOutput;
  comparison: ComparisonResult;
  pulseguard: PulseGuardResponse;
  networkStats: {
    nodeCount: number;
    edgeCount: number;
    connectedComponents: number;
    travelTimeFactor: number;
    travelTimeDataSource: string;
  };
  dataset: {
    name: string;
    isRealData: boolean;
    recordCount: number;
    dateRange: string;
    sourceName: string;
  };
  databaseBackend: string;
}

export const fleetApi = {
  health: () => apiJson<{ status: string; databaseBackend: string; solverEngine: string; demandRecordsCount: number }>('/api/health'),

  getDashboard: (targetDayType: 'weekday' | 'weekend' = 'weekday', modelKey?: ForecastModelType) => {
    const qs = new URLSearchParams({ target_day_type: targetDayType });
    if (modelKey) qs.set('model_key', modelKey);
    return apiJson<DashboardPayload>(`/api/dashboard?${qs.toString()}`);
  },

  getDatasetsSummary: () => apiJson<DatasetSummaryResponse>('/api/datasets/summary'),

  importCsv: (file: File, sourceLabel = 'User Uploaded CSV') => {
    const fd = new FormData();
    fd.append('file', file);
    fd.append('source_label', sourceLabel);
    return apiJson<{ report: CsvImportReport; forecast: ForecastOutput }>('/api/datasets/import', {
      method: 'POST',
      body: fd,
    });
  },

  importGtfs: (file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    return apiJson<{
      fileName: string;
      stopsExtracted: number;
      newStopsAdded: number;
      routesExtracted: number;
      newRoutesAdded: number;
      note: string;
    }>('/api/datasets/import-gtfs', {
      method: 'POST',
      body: fd,
    });
  },

  resetSynthetic: () =>
    apiJson<{ recordsGenerated: number; datasetName: string; forecast: ForecastOutput }>('/api/datasets/reset-synthetic', {
      method: 'POST',
    }),

  trainModels: (targetDayType: 'weekday' | 'weekend' = 'weekday') =>
    apiJson<ForecastOutput>('/api/forecast/train', {
      method: 'POST',
      body: JSON.stringify({ forceRetrain: true, targetDayType }),
    }),

  predictDemand: (modelKey: ForecastModelType, targetDayType: 'weekday' | 'weekend') =>
    apiJson<ForecastOutput>('/api/forecast/predict', {
      method: 'POST',
      body: JSON.stringify({ modelKey, targetDayType }),
    }),

  runSimulation: (params: {
    scenario: ScenarioConfig;
    modelKey?: ForecastModelType;
    demandIncreasePct?: number;
    fleetSizeDelta?: number;
    breakdownBusIds?: string[];
    roadClosureRouteIds?: string[];
    travelTimeIncreasePct?: number;
    saveScenario?: boolean;
  }) =>
    apiJson<{
      runId: string;
      comparison: ComparisonResult;
      pulseguard: PulseGuardResponse;
      networkStats: DashboardPayload['networkStats'];
    }>('/api/simulation/run', {
      method: 'POST',
      body: JSON.stringify({
        scenario: {
          ...params.scenario,
          modelKey: params.modelKey,
        },
        demandIncreasePct: params.demandIncreasePct ?? 0,
        fleetSizeDelta: params.fleetSizeDelta ?? 0,
        breakdownBusIds: params.breakdownBusIds ?? params.scenario.breakdownBusIds ?? [],
        roadClosureRouteIds: params.roadClosureRouteIds ?? [],
        travelTimeIncreasePct: params.travelTimeIncreasePct ?? params.scenario.travelTimeIncreasePct ?? 0,
        selectedRouteDemandMultipliers: params.scenario.routeDemandMultipliers ?? {},
        saveScenario: params.saveScenario ?? false,
      }),
    }),

  evaluateCustomAllocation: (scenario: ScenarioConfig, timeWindow: TimeWindowId, busCounts: Record<string, number>, modelKey?: ForecastModelType) =>
    apiJson<{
      rows: ComparisonResult['optimized']['allocations'];
      totalBuses: number;
      totalUnmet: number;
      avgWaitMin: number;
      totalCost: number;
    }>('/api/allocation/evaluate-custom', {
      method: 'POST',
      body: JSON.stringify({
        scenario: { ...scenario, modelKey },
        timeWindow,
        busCounts,
      }),
    }),

  createRoute: (route: BusRoute) =>
    apiJson<BusRoute>('/api/routes', { method: 'POST', body: JSON.stringify(route) }),

  updateRoute: (route: BusRoute) =>
    apiJson<BusRoute>(`/api/routes/${encodeURIComponent(route.id)}`, { method: 'PUT', body: JSON.stringify(route) }),

  deleteRoute: (routeId: string) =>
    apiJson<{ deleted: string }>(`/api/routes/${encodeURIComponent(routeId)}`, { method: 'DELETE' }),

  createStop: (stop: BusStop) =>
    apiJson<BusStop>('/api/stops', { method: 'POST', body: JSON.stringify(stop) }),

  updateStop: (stop: BusStop) =>
    apiJson<BusStop>(`/api/stops/${encodeURIComponent(stop.id)}`, { method: 'PUT', body: JSON.stringify(stop) }),

  deleteStop: (stopId: string) =>
    apiJson<{ deleted: string }>(`/api/stops/${encodeURIComponent(stopId)}`, { method: 'DELETE' }),

  resetNetwork: () => apiJson<{ status: string }>('/api/network/reset', { method: 'POST' }),
};
