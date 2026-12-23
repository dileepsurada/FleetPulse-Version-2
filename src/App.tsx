/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LayoutShell, ToastNotification } from './components/LayoutShell';
import { OverviewScreen } from './components/OverviewScreen';
import { ForecastScreen } from './components/ForecastScreen';
import { NetworkScreen } from './components/NetworkScreen';
import { OptimizerScreen } from './components/OptimizerScreen';
import { SimulatorScreen } from './components/SimulatorScreen';
import { AnalyticsScreen } from './components/AnalyticsScreen';
import { ManageNetworkScreen } from './components/ManageNetworkScreen';
import {
  BUS_ROUTES,
  BUS_STOPS,
  DEFAULT_SCENARIO,
  generateSyntheticDemand,
} from './data/networkData';
import { computeOperationalAlerts } from './lib/alerts';
import { downloadTextFile } from './lib/csvParser';
import { runDemandForecasting } from './lib/forecaster';
import { runFleetOptimization } from './lib/optimizer';
import {
  BusRoute,
  BusStop,
  CsvImportReport,
  DemandRecord,
  ForecastModelType,
  ScenarioConfig,
  ScreenId,
} from './types/transit';

const SAVED_SCENARIOS_KEY = 'fleetpulse_saved_scenarios_v2';
const CUSTOM_NETWORK_KEY = 'fleetpulse_custom_network_v1';

interface StoredNetwork {
  stops: BusStop[];
  routes: BusRoute[];
}

function isValidStop(value: unknown): value is BusStop {
  if (!value || typeof value !== 'object') return false;
  const s = value as Partial<BusStop>;
  return (
    typeof s.id === 'string' &&
    s.id.trim().length > 0 &&
    typeof s.name === 'string' &&
    s.name.trim().length > 0 &&
    typeof s.zone === 'string' &&
    s.zone.trim().length > 0 &&
    typeof s.lat === 'number' &&
    Number.isFinite(s.lat) &&
    typeof s.lng === 'number' &&
    Number.isFinite(s.lng)
  );
}

function isValidRoute(value: unknown, stopIdsSet: Set<string>): value is BusRoute {
  if (!value || typeof value !== 'object') return false;
  const r = value as Partial<BusRoute>;
  return (
    typeof r.id === 'string' &&
    r.id.trim().length > 0 &&
    typeof r.code === 'string' &&
    r.code.trim().length > 0 &&
    typeof r.name === 'string' &&
    r.name.trim().length > 0 &&
    typeof r.corridor === 'string' &&
    typeof r.color === 'string' &&
    Array.isArray(r.stopIds) &&
    r.stopIds.filter((id) => typeof id === 'string' && stopIdsSet.has(id)).length >= 2 &&
    typeof r.distanceKm === 'number' &&
    Number.isFinite(r.distanceKm) &&
    r.distanceKm > 0 &&
    typeof r.travelDurationMin === 'number' &&
    Number.isFinite(r.travelDurationMin) &&
    r.travelDurationMin > 0 &&
    typeof r.roundTripDurationMin === 'number' &&
    Number.isFinite(r.roundTripDurationMin) &&
    r.roundTripDurationMin > 0 &&
    typeof r.baselineBuses === 'number' &&
    Number.isFinite(r.baselineBuses) &&
    r.baselineBuses >= 0 &&
    typeof r.minBuses === 'number' &&
    Number.isFinite(r.minBuses) &&
    r.minBuses >= 0
  );
}

function loadStoredNetwork(): StoredNetwork {
  try {
    const raw = localStorage.getItem(CUSTOM_NETWORK_KEY);
    if (!raw) return { stops: BUS_STOPS, routes: BUS_ROUTES };
    const parsed = JSON.parse(raw) as Partial<StoredNetwork>;
    if (Array.isArray(parsed.stops) && Array.isArray(parsed.routes)) {
      const validStops = parsed.stops.filter(isValidStop);
      const stopIdsSet = new Set(validStops.map((s) => s.id));
      const validRoutes: BusRoute[] = parsed.routes
        .filter((r) => isValidRoute(r, stopIdsSet))
        .map((r) => ({
          ...r,
          stopIds: r.stopIds.filter((id) => stopIdsSet.has(id)),
          importance:
            r.importance === 'High' || r.importance === 'Medium' || r.importance === 'Standard'
              ? r.importance
              : 'Medium',
          repositioningMin:
            typeof r.repositioningMin === 'number' &&
            Number.isFinite(r.repositioningMin) &&
            r.repositioningMin >= 0
              ? r.repositioningMin
              : 15,
          description: typeof r.description === 'string' ? r.description : '',
        }));
      if (validStops.length >= 2 && validRoutes.length >= 1) {
        return { stops: validStops, routes: validRoutes };
      }
    }
  } catch {
    // fallback to defaults
  }
  return { stops: BUS_STOPS, routes: BUS_ROUTES };
}

export default function App() {
  const [activeScreen, setActiveScreen] = useState<ScreenId>('overview');
  const [focusedRouteId, setFocusedRouteId] = useState<string | null>(null);
  const [selectedModel, setSelectedModel] = useState<ForecastModelType>('ridge');
  const [scenario, setScenario] = useState<ScenarioConfig>(DEFAULT_SCENARIO);
  const [gmpQuotaExceeded, setGmpQuotaExceeded] = useState(false);
  const [dismissedAlertIds, setDismissedAlertIds] = useState<Record<string, boolean>>({});
  const [toast, setToast] = useState<ToastNotification | null>(null);
  const toastSeqRef = useRef(0);
  const seenAlertIdsRef = useRef<Set<string>>(new Set());

  const pushToast = useCallback((item: Omit<ToastNotification, 'id'>) => {
    toastSeqRef.current += 1;
    setToast({ ...item, id: toastSeqRef.current });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timeoutMs = toast.severity === 'critical' || toast.severity === 'warning' ? 7500 : 4800;
    const timer = window.setTimeout(() => {
      setToast((current) => (current?.id === toast.id ? null : current));
    }, timeoutMs);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    const handleQuotaExceeded = () => setGmpQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', handleQuotaExceeded);
    return () => window.removeEventListener('gmp-quota-exceeded', handleQuotaExceeded);
  }, []);

  const [network, setNetwork] = useState<StoredNetwork>(loadStoredNetwork);
  const { stops, routes } = network;

  useEffect(() => {
    try {
      localStorage.setItem(CUSTOM_NETWORK_KEY, JSON.stringify(network));
    } catch {
      // ignore storage quota failures
    }
  }, [network]);

  // Synthetic 56-day dataset generated deterministically for the active routes
  const syntheticRecords = useMemo(() => generateSyntheticDemand(56, 20261222, routes), [routes]);
  const [uploadedRecords, setUploadedRecords] = useState<DemandRecord[] | null>(null);
  const [importReport, setImportReport] = useState<CsvImportReport | null>(null);

  const [savedScenarios, setSavedScenarios] = useState<ScenarioConfig[]>(() => {
    try {
      const raw = localStorage.getItem(SAVED_SCENARIOS_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem(SAVED_SCENARIOS_KEY, JSON.stringify(savedScenarios));
    } catch {
      // ignore storage quota failures
    }
  }, [savedScenarios]);

  const activeRecords = uploadedRecords ?? syntheticRecords;
  const datasetSourceLabel = importReport
    ? `CSV: ${importReport.fileName}`
    : `Synthetic 56-day dataset · ${routes.length} route${routes.length === 1 ? '' : 's'}`;

  // Run genuine chronological forecasting whenever data, model, routes, or weekday/weekend target changes
  const forecast = useMemo(
    () => runDemandForecasting(activeRecords, selectedModel, scenario.targetDayType, routes),
    [activeRecords, selectedModel, scenario.targetDayType, routes]
  );

  // Run constrained baseline vs optimized fleet allocation + discrete-event queue simulation
  const comparison = useMemo(
    () => runFleetOptimization(forecast.futureForecasts, scenario, routes),
    [forecast.futureForecasts, scenario, routes]
  );

  const alerts = useMemo(
    () => computeOperationalAlerts(scenario, comparison, routes),
    [scenario, comparison, routes]
  );

  // Prune dismissed IDs when alerts resolve so re-triggered alerts always surface fresh
  useEffect(() => {
    const activeIds = new Set(alerts.map((a) => a.id));
    setDismissedAlertIds((prev) => {
      let changed = false;
      const next: Record<string, boolean> = {};
      for (const id of Object.keys(prev)) {
        if (activeIds.has(id)) {
          next[id] = prev[id];
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [alerts]);

  // Surface a live popup toast whenever a new operational alert becomes active
  useEffect(() => {
    const currentIds = new Set(alerts.map((a) => a.id));
    const newlyTriggered = alerts.filter((a) => !seenAlertIdsRef.current.has(a.id));
    seenAlertIdsRef.current = currentIds;

    if (newlyTriggered.length > 0) {
      const topNew = newlyTriggered[0];
      pushToast({
        severity: topNew.severity === 'critical' ? 'critical' : topNew.severity === 'warning' ? 'warning' : 'info',
        title: topNew.title,
        message: topNew.message,
        actionLabel: topNew.actionLabel,
        targetScreen: topNew.targetScreen,
        targetRouteId: topNew.targetRouteId,
      });
    }
  }, [alerts, pushToast]);

  const handleDismissAlert = (id: string) => {
    setDismissedAlertIds((prev) => ({ ...prev, [id]: true }));
  };

  const handleResetDismissedAlerts = () => {
    setDismissedAlertIds({});
    pushToast({
      severity: 'info',
      title: 'Dismissed alerts restored',
      message: `${alerts.length} active alert${alerts.length === 1 ? '' : 's'} shown in the Alerts panel.`,
    });
  };

  const handleNavigateWithRoute = (screen: ScreenId, routeId?: string) => {
    if (screen === 'network' && routeId) {
      setFocusedRouteId(routeId);
    }
    setActiveScreen(screen);
  };

  const handleSaveStop = (stop: BusStop, isNew: boolean) => {
    setNetwork((prev) => ({
      ...prev,
      stops: isNew
        ? [...prev.stops, stop]
        : prev.stops.map((s) => (s.id === stop.id ? stop : s)),
    }));
    pushToast({
      severity: 'success',
      title: isNew ? `Stop added: ${stop.name}` : `Stop updated: ${stop.name}`,
      message: `Area: ${stop.zone}`,
    });
  };

  const handleDeleteStop = (stopId: string) => {
    const target = stops.find((s) => s.id === stopId);
    setNetwork((prev) => ({
      stops: prev.stops.filter((s) => s.id !== stopId),
      routes: prev.routes.map((r) => ({
        ...r,
        stopIds: r.stopIds.filter((id) => id !== stopId),
      })),
    }));
    pushToast({
      severity: 'info',
      title: `Stop removed${target ? `: ${target.name}` : ''}`,
      message: 'Affected routes have been updated automatically.',
    });
  };

  const handleSaveRoute = (route: BusRoute, isNew: boolean) => {
    setNetwork((prev) => ({
      ...prev,
      routes: isNew
        ? [...prev.routes, route]
        : prev.routes.map((r) => (r.id === route.id ? route : r)),
    }));
    pushToast({
      severity: 'success',
      title: isNew ? `Route added: ${route.code}` : `Route updated: ${route.code}`,
      message: `${route.name} (${route.distanceKm} km)`,
    });
  };

  const handleDeleteRoute = (routeId: string) => {
    const target = routes.find((r) => r.id === routeId);
    setNetwork((prev) => ({
      ...prev,
      routes: prev.routes.filter((r) => r.id !== routeId),
    }));
    setScenario((prev) => {
      const nextMults = { ...prev.routeDemandMultipliers };
      delete nextMults[routeId];
      return {
        ...prev,
        disabledRouteIds: prev.disabledRouteIds.filter((id) => id !== routeId),
        routeDemandMultipliers: nextMults,
      };
    });
    pushToast({
      severity: 'info',
      title: `Route deleted${target ? `: ${target.code}` : ''}`,
      message: 'Forecasts and fleet allocation recalculated.',
    });
  };

  const handleResetNetwork = () => {
    setNetwork({ stops: BUS_STOPS, routes: BUS_ROUTES });
    setScenario((prev) => ({
      ...prev,
      disabledRouteIds: prev.disabledRouteIds.filter((id) => BUS_ROUTES.some((r) => r.id === id)),
    }));
    pushToast({
      severity: 'success',
      title: 'Network reset to defaults',
      message: 'Restored default Visakhapatnam corridors and stops.',
    });
  };

  const handleUploadRecords = (records: DemandRecord[], report: CsvImportReport) => {
    setUploadedRecords(records);
    setImportReport(report);
    pushToast({
      severity: 'success',
      title: 'CSV dataset loaded',
      message: `${report.fileName} (${records.length.toLocaleString()} rows)`,
    });
  };

  const handleResetSynthetic = () => {
    setUploadedRecords(null);
    setImportReport(null);
    pushToast({
      severity: 'info',
      title: 'Switched back to synthetic dataset',
      message: 'Using built-in 56-day Visakhapatnam demand data.',
    });
  };

  const handleToggleRouteDisabled = (routeId: string) => {
    const route = routes.find((r) => r.id === routeId);
    const wasDisabled = scenario.disabledRouteIds.includes(routeId);
    setScenario((prev) => {
      const exists = prev.disabledRouteIds.includes(routeId);
      const next = exists
        ? prev.disabledRouteIds.filter((id) => id !== routeId)
        : [...prev.disabledRouteIds, routeId];
      return { ...prev, name: 'Custom Scenario', disabledRouteIds: next };
    });
    if (wasDisabled) {
      pushToast({
        severity: 'success',
        title: `${route?.code ?? routeId} reopened`,
        message: 'Corridor returned to active service and optimization.',
      });
    }
  };

  const handleSaveScenario = (cfg: ScenarioConfig) => {
    setSavedScenarios((prev) => {
      const filtered = prev.filter((s) => s.name !== cfg.name);
      return [cfg, ...filtered].slice(0, 8);
    });
    setScenario(cfg);
    pushToast({
      severity: 'success',
      title: `Scenario saved: ${cfg.name}`,
      message: 'Available in your saved scenarios list.',
    });
  };

  const handleDeleteScenario = (name: string) => {
    setSavedScenarios((prev) => prev.filter((s) => s.name !== name));
    pushToast({
      severity: 'info',
      title: `Scenario deleted: ${name}`,
    });
  };

  const handleExportAllocation = () => {
    const header = [
      'Time Window',
      'Route ID',
      'Route Name',
      'Status',
      'Effective Demand',
      'Baseline Buses',
      'Optimized Buses',
      'Trips',
      'Headway (min)',
      'Total Capacity',
      'Load Factor (%)',
      'Baseline Wait (min)',
      'Optimized Wait (min)',
      'Unmet Riders',
      'Repositioned In',
      'Est Cost (INR)',
    ].join(',');

    const lines = comparison.optimized.allocations.map((opt) => {
      const base = comparison.baseline.allocations.find(
        (a) => a.routeId === opt.routeId && a.timeWindow === opt.timeWindow
      );
      const routeName = routes.find((r) => r.id === opt.routeId)?.name ?? opt.routeId;
      return [
        opt.timeWindow,
        opt.routeId,
        `"${routeName}"`,
        opt.isDisabled ? 'Disabled' : 'Active',
        opt.effectiveDemand,
        base?.buses ?? 0,
        opt.buses,
        opt.trips,
        opt.headwayMin ?? '',
        opt.totalCapacity,
        opt.loadFactorPct,
        base?.avgWaitMin ?? 0,
        opt.avgWaitMin,
        opt.unmetPassengers,
        opt.repositionedIn,
        opt.operatingCost,
      ].join(',');
    });

    downloadTextFile(
      `fleetpulse_allocation_${forecast.targetDateLabel}.csv`,
      `${header}\n${lines.join('\n')}`
    );
    pushToast({
      severity: 'success',
      title: 'Allocation CSV exported',
      message: `Saved fleetpulse_allocation_${forecast.targetDateLabel}.csv`,
    });
  };

  return (
    <ErrorBoundary
      onResetSavedData={() => {
        localStorage.removeItem(CUSTOM_NETWORK_KEY);
        localStorage.removeItem(SAVED_SCENARIOS_KEY);
      }}
    >
      {gmpQuotaExceeded && (
        <div className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm">
          <span>
            Google Maps Platform quota reached. If you are the app owner, visit{' '}
            <a
              href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
              target="_blank"
              rel="noopener noreferrer"
              className="underline font-semibold text-amber-950 hover:text-amber-800"
            >
              maps developer site
            </a>{' '}
            for instructions to update your account.
          </span>
        </div>
      )}
      <LayoutShell
        activeScreen={activeScreen}
        onSelectScreen={setActiveScreen}
        onAlertAction={handleNavigateWithRoute}
        scenario={scenario}
        datasetSourceLabel={datasetSourceLabel}
        onExportAllocation={handleExportAllocation}
        alerts={alerts}
        dismissedAlertIds={dismissedAlertIds}
        onDismissAlert={handleDismissAlert}
        onResetDismissedAlerts={handleResetDismissedAlerts}
        toast={toast}
        onDismissToast={() => setToast(null)}
      >
      {activeScreen === 'overview' && (
        <OverviewScreen
          routes={routes}
          scenario={scenario}
          forecast={forecast}
          comparison={comparison}
          onNavigate={setActiveScreen}
          onSelectRouteOnMap={(routeId) => handleNavigateWithRoute('network', routeId)}
        />
      )}
      {activeScreen === 'forecast' && (
        <ForecastScreen
          routes={routes}
          records={activeRecords}
          forecast={forecast}
          selectedModel={selectedModel}
          onSelectModel={setSelectedModel}
          onUploadRecords={handleUploadRecords}
          onResetSynthetic={handleResetSynthetic}
          importReport={importReport}
        />
      )}
      {activeScreen === 'network' && (
        <NetworkScreen
          stops={stops}
          routes={routes}
          scenario={scenario}
          comparison={comparison}
          onToggleRouteDisabled={handleToggleRouteDisabled}
          focusedRouteId={focusedRouteId}
        />
      )}
      {activeScreen === 'optimizer' && (
        <OptimizerScreen routes={routes} scenario={scenario} forecast={forecast} comparison={comparison} />
      )}
      {activeScreen === 'simulator' && (
        <SimulatorScreen
          routes={routes}
          scenario={scenario}
          onUpdateScenario={setScenario}
          comparison={comparison}
          savedScenarios={savedScenarios}
          onSaveScenario={handleSaveScenario}
          onDeleteScenario={handleDeleteScenario}
          onNavigate={setActiveScreen}
        />
      )}
      {activeScreen === 'analytics' && (
        <AnalyticsScreen scenario={scenario} forecast={forecast} comparison={comparison} />
      )}
      {activeScreen === 'manage' && (
        <ManageNetworkScreen
          stops={stops}
          routes={routes}
          onSaveStop={handleSaveStop}
          onDeleteStop={handleDeleteStop}
          onSaveRoute={handleSaveRoute}
          onDeleteRoute={handleDeleteRoute}
          onResetDefaults={handleResetNetwork}
          onNavigate={setActiveScreen}
        />
      )}
      </LayoutShell>
    </ErrorBoundary>
  );
}
