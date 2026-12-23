/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Loader2, RefreshCw } from 'lucide-react';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LayoutShell, ToastNotification } from './components/LayoutShell';
import { OverviewScreen } from './components/OverviewScreen';
import { ForecastScreen } from './components/ForecastScreen';
import { NetworkScreen } from './components/NetworkScreen';
import { OptimizerScreen } from './components/OptimizerScreen';
import { SimulatorScreen } from './components/SimulatorScreen';
import { AnalyticsScreen } from './components/AnalyticsScreen';
import { ManageNetworkScreen } from './components/ManageNetworkScreen';
import { DEFAULT_SCENARIO } from './data/networkData';
import { OperationalAlert } from './lib/alerts';
import { DashboardPayload, fleetApi } from './lib/api';
import { downloadTextFile } from './lib/csvParser';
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
  ScreenId,
} from './types/transit';

const SAVED_SCENARIOS_KEY = 'fleetpulse_saved_scenarios_v2';

export default function App() {
  const [activeScreen, setActiveScreen] = useState<ScreenId>('overview');
  const [focusedRouteId, setFocusedRouteId] = useState<string | null>(null);
  const [selectedModel, setSelectedModel] = useState<ForecastModelType>('baseline');
  const [scenario, setScenario] = useState<ScenarioConfig>(DEFAULT_SCENARIO);
  const [gmpQuotaExceeded, setGmpQuotaExceeded] = useState(false);
  const [dismissedAlertIds, setDismissedAlertIds] = useState<Record<string, boolean>>({});
  const [toast, setToast] = useState<ToastNotification | null>(null);
  const toastSeqRef = useRef(0);
  const seenAlertIdsRef = useRef<Set<string>>(new Set());

  // Live backend state
  const [stops, setStops] = useState<BusStop[]>([]);
  const [routes, setRoutes] = useState<BusRoute[]>([]);
  const [buses, setBuses] = useState<FleetBus[]>([]);
  const [forecast, setForecast] = useState<ForecastOutput | null>(null);
  const [comparison, setComparison] = useState<ComparisonResult | null>(null);
  const [pulseguard, setPulseguard] = useState<PulseGuardResponse | null>(null);
  const [datasetMeta, setDatasetMeta] = useState<DashboardPayload['dataset'] | null>(null);
  const [datasetSummary, setDatasetSummary] = useState<DatasetSummaryResponse | null>(null);
  const [importReport, setImportReport] = useState<CsvImportReport | null>(null);

  const [isLoading, setIsLoading] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [isRetraining, setIsRetraining] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [isImportingGtfs, setIsImportingGtfs] = useState(false);

  const hydratedRef = useRef(false);
  const skipNextSimRef = useRef(false);
  const simReqIdRef = useRef(0);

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

  const applyDashboardPayload = useCallback((dash: DashboardPayload, summary?: DatasetSummaryResponse | null) => {
    setStops(dash.stops);
    setRoutes(dash.routes);
    setBuses(dash.buses);
    setForecast(dash.forecast);
    setSelectedModel(dash.forecast.selectedModel);
    setComparison(dash.comparison);
    setPulseguard(dash.pulseguard);
    setDatasetMeta(dash.dataset);
    if (summary !== undefined) {
      setDatasetSummary(summary);
    }
    skipNextSimRef.current = true;
    setScenario((prev) => ({
      ...prev,
      fleetSize: hydratedRef.current ? prev.fleetSize : dash.scenario.fleetSize,
      busCapacity: hydratedRef.current ? prev.busCapacity : dash.scenario.busCapacity,
      costPerKm: hydratedRef.current ? prev.costPerKm : dash.scenario.costPerKm,
    }));
  }, []);

  const loadInitialData = useCallback(async (modelOverride?: ForecastModelType) => {
    setIsLoading(true);
    setBootError(null);
    setSyncError(null);
    try {
      const [dash, summary] = await Promise.all([
        fleetApi.getDashboard(scenario.targetDayType, modelOverride),
        fleetApi.getDatasetsSummary(),
      ]);
      applyDashboardPayload(dash, summary);
      hydratedRef.current = true;
    } catch (err) {
      setBootError(
        err instanceof Error ? err.message : 'Unable to connect to the FleetPulse backend API.'
      );
    } finally {
      setIsLoading(false);
    }
  }, [applyDashboardPayload, scenario.targetDayType]);

  const refreshBackendState = useCallback(
    async (modelOverride?: ForecastModelType) => {
      try {
        const [dash, summary] = await Promise.all([
          fleetApi.getDashboard(scenario.targetDayType, modelOverride ?? selectedModel),
          fleetApi.getDatasetsSummary(),
        ]);
        applyDashboardPayload(dash, summary);
        setSyncError(null);
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Failed to refresh backend data.';
        setSyncError(message);
        pushToast({ severity: 'critical', title: 'Backend refresh failed', message });
      }
    },
    [applyDashboardPayload, scenario.targetDayType, selectedModel, pushToast]
  );

  useEffect(() => {
    void loadInitialData();
    // Run once on initial mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Re-run simulation via FastAPI + OR-Tools CP-SAT whenever scenario or model changes
  useEffect(() => {
    if (!hydratedRef.current) return;
    if (skipNextSimRef.current) {
      skipNextSimRef.current = false;
      return;
    }
    const reqId = ++simReqIdRef.current;
    const timer = window.setTimeout(() => {
      const demandIncreasePct = Math.max(0, Math.round((scenario.demandMultiplier - 1) * 100));
      fleetApi
        .runSimulation({
          scenario,
          modelKey: selectedModel,
          demandIncreasePct,
          breakdownBusIds: scenario.breakdownBusIds ?? [],
          travelTimeIncreasePct: scenario.travelTimeIncreasePct ?? 0,
          saveScenario: false,
        })
        .then((res) => {
          if (reqId !== simReqIdRef.current) return;
          setComparison(res.comparison);
          setPulseguard(res.pulseguard);
          setSyncError(null);
        })
        .catch((err) => {
          if (reqId !== simReqIdRef.current) return;
          setSyncError(err instanceof Error ? err.message : 'Simulation request failed.');
        });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [scenario, selectedModel]);

  const handleSelectModel = useCallback(
    async (model: ForecastModelType) => {
      setSelectedModel(model);
      try {
        const nextForecast = await fleetApi.predictDemand(model, scenario.targetDayType);
        setForecast(nextForecast);
        setSyncError(null);
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Unable to switch forecast model.';
        setSyncError(message);
        pushToast({ severity: 'warning', title: 'Model switch failed', message });
      }
    },
    [scenario.targetDayType, pushToast]
  );

  const handleRetrainModels = useCallback(async () => {
    setIsRetraining(true);
    try {
      const retrained = await fleetApi.trainModels(scenario.targetDayType);
      setForecast(retrained);
      setSelectedModel(retrained.selectedModel);
      const summary = await fleetApi.getDatasetsSummary();
      setDatasetSummary(summary);
      setSyncError(null);
      pushToast({
        severity: 'success',
        title: 'Forecast models retrained',
        message: `Selected ${retrained.bestModel} by lowest validation RMSE.`,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to retrain ML models.';
      setSyncError(message);
      pushToast({ severity: 'critical', title: 'Retraining failed', message });
    } finally {
      setIsRetraining(false);
    }
  }, [scenario.targetDayType, pushToast]);

  const handleUploadCsvFile = useCallback(
    async (file: File) => {
      setIsUploading(true);
      try {
        const res = await fleetApi.importCsv(file, `CSV: ${file.name}`);
        setImportReport(res.report);
        setForecast(res.forecast);
        setSelectedModel(res.forecast.selectedModel);
        await refreshBackendState(res.forecast.selectedModel);
        pushToast({
          severity: 'success',
          title: 'CSV dataset imported',
          message: `${res.report.fileName} (${res.report.validRows.toLocaleString()} records)`,
        });
      } finally {
        setIsUploading(false);
      }
    },
    [refreshBackendState, pushToast]
  );

  const handleImportGtfsFile = useCallback(
    async (file: File) => {
      setIsImportingGtfs(true);
      try {
        const res = await fleetApi.importGtfs(file);
        await refreshBackendState();
        pushToast({
          severity: 'success',
          title: 'GTFS network imported',
          message: `${res.newRoutesAdded} new routes, ${res.newStopsAdded} new stops extracted (schedules only).`,
        });
      } finally {
        setIsImportingGtfs(false);
      }
    },
    [refreshBackendState, pushToast]
  );

  const handleResetSynthetic = useCallback(async () => {
    try {
      const res = await fleetApi.resetSynthetic();
      setImportReport(null);
      setForecast(res.forecast);
      setSelectedModel(res.forecast.selectedModel);
      await refreshBackendState(res.forecast.selectedModel);
      pushToast({
        severity: 'info',
        title: 'Switched back to synthetic dataset',
        message: `Loaded ${res.recordsGenerated.toLocaleString()} synthetic demand records.`,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to reset synthetic dataset.';
      pushToast({ severity: 'critical', title: 'Reset failed', message });
    }
  }, [refreshBackendState, pushToast]);

  const alerts: OperationalAlert[] = useMemo(() => {
    if (!pulseguard) return [];
    return pulseguard.alerts.map((a) => ({
      id: a.id,
      severity: a.severity,
      title: a.title,
      message: a.message,
      actionLabel: a.actionLabel,
      targetScreen: a.targetScreen,
      targetRouteId: a.targetRouteId ?? undefined,
    }));
  }, [pulseguard]);

  const datasetSourceLabel = useMemo(() => {
    if (importReport) return `CSV: ${importReport.fileName}`;
    if (datasetMeta) {
      const tag = datasetMeta.isRealData ? 'Real data' : 'Synthetic';
      return `${tag} · ${datasetMeta.recordCount.toLocaleString()} rows · ${routes.length} route${routes.length === 1 ? '' : 's'}`;
    }
    return `${routes.length} route${routes.length === 1 ? '' : 's'}`;
  }, [importReport, datasetMeta, routes.length]);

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

  // Surface a live popup toast whenever a new PulseGuard alert becomes active
  useEffect(() => {
    const currentIds = new Set(alerts.map((a) => a.id));
    const newlyTriggered = alerts.filter((a) => !seenAlertIdsRef.current.has(a.id));
    seenAlertIdsRef.current = currentIds;

    if (newlyTriggered.length > 0 && hydratedRef.current) {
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

  const handleSaveStop = async (stop: BusStop, isNew: boolean) => {
    try {
      if (isNew) {
        await fleetApi.createStop(stop);
      } else {
        await fleetApi.updateStop(stop);
      }
      await refreshBackendState();
      pushToast({
        severity: 'success',
        title: isNew ? `Stop added: ${stop.name}` : `Stop updated: ${stop.name}`,
        message: `Area: ${stop.zone}`,
      });
    } catch (err) {
      pushToast({
        severity: 'critical',
        title: 'Failed to save stop',
        message: err instanceof Error ? err.message : 'Backend rejected stop change.',
      });
    }
  };

  const handleDeleteStop = async (stopId: string) => {
    const target = stops.find((s) => s.id === stopId);
    try {
      await fleetApi.deleteStop(stopId);
      await refreshBackendState();
      pushToast({
        severity: 'info',
        title: `Stop removed${target ? `: ${target.name}` : ''}`,
        message: 'Affected routes have been updated in the database.',
      });
    } catch (err) {
      pushToast({
        severity: 'critical',
        title: 'Failed to remove stop',
        message: err instanceof Error ? err.message : 'Backend rejected stop deletion.',
      });
    }
  };

  const handleSaveRoute = async (route: BusRoute, isNew: boolean) => {
    try {
      if (isNew) {
        await fleetApi.createRoute(route);
      } else {
        await fleetApi.updateRoute(route);
      }
      await refreshBackendState();
      pushToast({
        severity: 'success',
        title: isNew ? `Route added: ${route.code}` : `Route updated: ${route.code}`,
        message: `${route.name} (${route.distanceKm} km)`,
      });
    } catch (err) {
      pushToast({
        severity: 'critical',
        title: 'Failed to save route',
        message: err instanceof Error ? err.message : 'Backend rejected route change.',
      });
    }
  };

  const handleDeleteRoute = async (routeId: string) => {
    const target = routes.find((r) => r.id === routeId);
    try {
      await fleetApi.deleteRoute(routeId);
      setScenario((prev) => {
        const nextMults = { ...prev.routeDemandMultipliers };
        delete nextMults[routeId];
        return {
          ...prev,
          disabledRouteIds: prev.disabledRouteIds.filter((id) => id !== routeId),
          routeDemandMultipliers: nextMults,
        };
      });
      await refreshBackendState();
      pushToast({
        severity: 'info',
        title: `Route deleted${target ? `: ${target.code}` : ''}`,
        message: 'Database updated and fleet allocation recalculated.',
      });
    } catch (err) {
      pushToast({
        severity: 'critical',
        title: 'Failed to delete route',
        message: err instanceof Error ? err.message : 'Backend rejected route deletion.',
      });
    }
  };

  const handleResetNetwork = async () => {
    try {
      await fleetApi.resetNetwork();
      await refreshBackendState();
      pushToast({
        severity: 'success',
        title: 'Network reset to defaults',
        message: 'Restored default Visakhapatnam corridors and stops.',
      });
    } catch (err) {
      pushToast({
        severity: 'critical',
        title: 'Failed to reset network',
        message: err instanceof Error ? err.message : 'Backend reset request failed.',
      });
    }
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
    if (!comparison || !forecast) return;
    const header = [
      'Time Window',
      'Route ID',
      'Route Name',
      'Status',
      'Effective Demand',
      'Baseline Buses',
      'Optimized Buses',
      'Assigned Bus IDs',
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
        `"${(opt.assignedBusIds ?? []).join(' ')}"`,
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

  if (isLoading) {
    return (
      <div className="min-h-screen bg-[#F3F6FA] flex items-center justify-center p-6">
        <div className="bg-white border border-[#E2E8F0] rounded-2xl shadow-xs px-8 py-7 text-center space-y-3 max-w-sm w-full">
          <Loader2 className="h-7 w-7 text-[#0066CC] animate-spin mx-auto" />
          <div className="font-display text-base font-bold text-[#0B1E3D]">Connecting to FleetPulse API</div>
          <p className="text-xs text-slate-500">
            Loading transport network, demand forecasts, and OR-Tools fleet allocation…
          </p>
        </div>
      </div>
    );
  }

  if (bootError || !forecast || !comparison) {
    return (
      <div className="min-h-screen bg-[#F3F6FA] flex items-center justify-center p-6">
        <div className="bg-white border border-[#FECACA] rounded-2xl shadow-xs px-8 py-7 text-center space-y-4 max-w-md w-full">
          <AlertCircle className="h-8 w-8 text-[#DC2626] mx-auto" />
          <div className="space-y-1">
            <h1 className="font-display text-lg font-bold text-[#0B1E3D]">Backend API unavailable</h1>
            <p className="text-xs text-slate-600 leading-relaxed">
              {bootError ?? 'Could not load forecast and optimization data from the backend.'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadInitialData()}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#0066CC] rounded-lg hover:bg-[#0052A3] transition-colors"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Retry connection</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <ErrorBoundary
      onResetSavedData={() => {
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
      {syncError && (
        <div className="bg-red-50 border-b border-red-200 text-red-900 px-4 py-2 text-xs flex items-center justify-center gap-3 sticky top-0 z-40">
          <span>{syncError}</span>
          <button
            type="button"
            onClick={() => void refreshBackendState()}
            className="underline font-semibold hover:text-red-950"
          >
            Retry
          </button>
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
            forecast={forecast}
            selectedModel={selectedModel}
            onSelectModel={(m) => void handleSelectModel(m)}
            onUploadCsvFile={handleUploadCsvFile}
            onImportGtfsFile={handleImportGtfsFile}
            onResetSynthetic={handleResetSynthetic}
            onRetrainModels={handleRetrainModels}
            importReport={importReport}
            datasetSummary={datasetSummary}
            isUploading={isUploading}
            isImportingGtfs={isImportingGtfs}
            isRetraining={isRetraining}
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
            buses={buses}
            scenario={scenario}
            onUpdateScenario={setScenario}
            comparison={comparison}
            pulseguardAlertCount={pulseguard?.totalAlerts ?? 0}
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
            onSaveStop={(s, isNew) => void handleSaveStop(s, isNew)}
            onDeleteStop={(id) => void handleDeleteStop(id)}
            onSaveRoute={(r, isNew) => void handleSaveRoute(r, isNew)}
            onDeleteRoute={(id) => void handleDeleteRoute(id)}
            onResetDefaults={() => void handleResetNetwork()}
            onNavigate={setActiveScreen}
          />
        )}
      </LayoutShell>
    </ErrorBoundary>
  );
}
