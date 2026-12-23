import React, { useEffect, useMemo, useState } from 'react';
import { Minus, Plus, RotateCcw } from 'lucide-react';
import { TIME_WINDOWS } from '../data/networkData';
import { fleetApi } from '../lib/api';
import { formatINR } from '../lib/currency';
import { evaluateCustomWindowAllocation } from '../lib/optimizer';
import { BusRoute, ComparisonResult, ForecastOutput, ScenarioConfig, TimeWindowId } from '../types/transit';

interface OptimizerScreenProps {
  routes: BusRoute[];
  scenario: ScenarioConfig;
  forecast: ForecastOutput;
  comparison: ComparisonResult;
}

export const OptimizerScreen: React.FC<OptimizerScreenProps> = ({
  routes,
  scenario,
  forecast,
  comparison,
}) => {
  const [selectedWindow, setSelectedWindow] = useState<TimeWindowId>('morning');
  const [busCounts, setBusCounts] = useState<Record<string, number>>({});
  const [mode, setMode] = useState<'optimized' | 'manual' | 'baseline'>('optimized');
  const [backendEval, setBackendEval] = useState<{
    rows: ComparisonResult['optimized']['allocations'];
    totalBuses: number;
    totalUnmet: number;
    avgWaitMin: number;
    totalCost: number;
  } | null>(null);
  const [isEvaluating, setIsEvaluating] = useState(false);

  const optCounts = useMemo(() => {
    const out: Record<string, number> = {};
    routes.forEach((r) => {
      out[r.id] = comparison.optimized.allocations.find(
        (a) => a.routeId === r.id && a.timeWindow === selectedWindow
      )?.buses ?? 0;
    });
    return out;
  }, [routes, comparison.optimized.allocations, selectedWindow]);

  const baseCounts = useMemo(() => {
    const out: Record<string, number> = {};
    routes.forEach((r) => {
      out[r.id] = comparison.baseline.allocations.find(
        (a) => a.routeId === r.id && a.timeWindow === selectedWindow
      )?.buses ?? 0;
    });
    return out;
  }, [routes, comparison.baseline.allocations, selectedWindow]);

  useEffect(() => {
    if (mode === 'optimized') {
      setBusCounts(optCounts);
      setBackendEval(null);
    } else if (mode === 'baseline') {
      setBusCounts(baseCounts);
      setBackendEval(null);
    }
  }, [selectedWindow, optCounts, baseCounts, mode]);

  useEffect(() => {
    if (mode !== 'manual') return;
    let cancelled = false;
    setIsEvaluating(true);
    const timer = window.setTimeout(() => {
      fleetApi
        .evaluateCustomAllocation(scenario, selectedWindow, busCounts, forecast.selectedModel)
        .then((res) => {
          if (!cancelled) setBackendEval(res);
        })
        .catch(() => {
          if (!cancelled) setBackendEval(null);
        })
        .finally(() => {
          if (!cancelled) setIsEvaluating(false);
        });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [mode, busCounts, scenario, selectedWindow, forecast.selectedModel]);

  const adjustBus = (routeId: string, delta: number) => {
    setMode('manual');
    setBusCounts((prev) => {
      const total = Object.values(prev).reduce((s, n) => s + n, 0);
      const next = (prev[routeId] ?? 0) + delta;
      if (next < 0) return prev;
      if (delta > 0 && total >= scenario.fleetSize) return prev;
      return { ...prev, [routeId]: next };
    });
  };

  const localFallbackEval = useMemo(
    () => evaluateCustomWindowAllocation(forecast.futureForecasts, scenario, selectedWindow, busCounts, routes),
    [forecast.futureForecasts, scenario, selectedWindow, busCounts, routes]
  );

  const summaryEval = useMemo(() => {
    if (mode === 'manual') {
      return backendEval ?? localFallbackEval;
    }
    const sourceRows = (mode === 'optimized' ? comparison.optimized.allocations : comparison.baseline.allocations).filter(
      (a) => a.timeWindow === selectedWindow
    );
    const totalBuses = sourceRows.reduce((s, r) => s + r.buses, 0);
    const totalUnmet = sourceRows.reduce((s, r) => s + r.unmetPassengers, 0);
    const totalDemand = sourceRows.filter((r) => !r.isDisabled).reduce((s, r) => s + r.effectiveDemand, 0);
    const weightedWait = sourceRows
      .filter((r) => !r.isDisabled)
      .reduce((s, r) => s + r.avgWaitMin * r.effectiveDemand, 0);
    const totalCost = sourceRows.reduce((s, r) => s + r.operatingCost, 0);
    return {
      rows: sourceRows,
      totalBuses,
      totalUnmet,
      avgWaitMin: totalDemand > 0 ? Number((weightedWait / totalDemand).toFixed(1)) : 0,
      totalCost,
    };
  }, [mode, backendEval, localFallbackEval, comparison, selectedWindow]);

  const reserveLeft = Math.max(0, scenario.fleetSize - summaryEval.totalBuses);
  const solverStatus = comparison.solverStatus ?? comparison.optimized.solverStatus ?? 'OPTIMAL';
  const activeRecs = useMemo(
    () => comparison.recommendations.filter((r) => r.timeWindow === selectedWindow || r.type === 'disruption'),
    [comparison.recommendations, selectedWindow]
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div className="space-y-1">
          <h2 className="font-display text-2xl font-bold text-[#0B1E3D]">Fleet optimizer</h2>
          <p className="text-sm text-slate-600">
            Adjust bus counts directly or apply the OR-Tools CP-SAT schedule. Wait times and loads update live.
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 bg-white border border-[#E2E8F0] rounded-lg shadow-xs overflow-x-auto shrink-0">
          {TIME_WINDOWS.map((tw) => (
            <button
              key={tw.id}
              type="button"
              onClick={() => setSelectedWindow(tw.id)}
              className={`px-3.5 py-1.5 text-xs font-semibold rounded-md whitespace-nowrap transition-colors ${
                selectedWindow === tw.id
                  ? 'bg-[#0066CC] text-white shadow-xs'
                  : 'text-slate-600 hover:bg-[#F3F6FA] hover:text-[#0B1E3D]'
              }`}
            >
              {tw.shortLabel}
            </button>
          ))}
        </div>
      </div>

      {/* Fleet Summary Card */}
      <section className="fp-card fp-anim-up fp-delay-1 overflow-hidden">
        <div className="px-6 py-4 flex flex-wrap items-center justify-between gap-4 border-b border-[#EDF1F7]">
          <div>
            <div className="text-xs font-medium text-slate-500">
              {mode === 'manual'
                ? `Custom allocation${isEvaluating ? ' (recalculating…)' : ''}`
                : mode === 'optimized'
                  ? `Suggested allocation · ${solverStatus}`
                  : 'Current fixed allocation'}
            </div>
            <div className="font-mono tabular-nums text-lg font-bold text-[#0B1E3D] mt-0.5">
              {summaryEval.totalBuses} / {scenario.fleetSize} buses deployed{' '}
              <span className="text-xs font-sans font-normal text-slate-500">({reserveLeft} spare)</span>
            </div>
          </div>

          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => {
                setMode('baseline');
                setBusCounts(baseCounts);
              }}
              className="fp-btn inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#0B1E3D] bg-white border border-[#CBD5E1] rounded-lg hover:bg-[#F8FAFC]"
            >
              <RotateCcw className="h-3.5 w-3.5 text-slate-500" />
              <span>Load Current</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('optimized');
                setBusCounts(optCounts);
              }}
              className="fp-btn px-4 py-2 text-xs font-semibold text-white bg-[#0066CC] rounded-lg hover:bg-[#0052A3] shadow-xs"
            >
              Apply Suggested
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-[#EDF1F7]">
          <div className="px-6 py-4">
            <div className="text-xs text-slate-500">Average waiting time</div>
            <div className="font-mono tabular-nums text-lg font-bold text-[#0B1E3D] mt-0.5">{summaryEval.avgWaitMin} min</div>
          </div>
          <div className="px-6 py-4">
            <div className="text-xs text-slate-500">Unable to board</div>
            <div className={`font-mono tabular-nums text-lg font-bold mt-0.5 ${summaryEval.totalUnmet > 0 ? 'text-[#B91C1C]' : 'text-[#15803D]'}`}>
              {summaryEval.totalUnmet} passengers
            </div>
          </div>
          <div className="px-6 py-4">
            <div className="text-xs text-slate-500">Estimated cost</div>
            <div className="font-mono tabular-nums text-lg font-bold text-[#0B1E3D] mt-0.5">{formatINR(summaryEval.totalCost)}</div>
          </div>
        </div>
      </section>

      {/* Route Controls Table */}
      <section className="fp-card fp-anim-up fp-delay-2 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="border-b border-[#E2E8F0] bg-[#F8FAFD] text-xs font-semibold text-slate-500">
                <th className="py-2.5 px-6 text-left">Route</th>
                <th className="py-2.5 px-4 text-right">Passengers</th>
                <th className="py-2.5 px-4 text-center">Buses</th>
                <th className="py-2.5 px-4 text-right">Trips</th>
                <th className="py-2.5 px-4 text-right">Wait</th>
                <th className="py-2.5 px-6 text-left">Load</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EDF1F7]">
              {routes.map((r) => {
                const sim = summaryEval.rows.find((row) => row.routeId === r.id);
                if (!sim) return null;
                const isCrowd = !sim.isDisabled && sim.loadFactorPct >= 95;
                const isBusy = !sim.isDisabled && sim.loadFactorPct >= 80 && sim.loadFactorPct < 95;
                const barColor = isCrowd ? 'bg-[#DC2626]' : isBusy ? 'bg-[#D97706]' : 'bg-[#16A34A]';
                const textColor = isCrowd ? 'text-[#B91C1C]' : isBusy ? 'text-[#B45309]' : 'text-[#15803D]';
                const assignedIds = sim.assignedBusIds ?? [];
                return (
                  <tr key={r.id} className="fp-row-hover">
                    <td className="py-3 px-6 whitespace-nowrap">
                      <div className="flex items-center gap-2.5">
                        <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ backgroundColor: r.color }} />
                        <div>
                          <div className="font-semibold text-[#0B1E3D]">{r.code} · {r.name}</div>
                          <div className="text-[11px] text-slate-500">
                            Min {r.minBuses} · Suggested {optCounts[r.id] ?? 0}
                            {mode === 'optimized' && assignedIds.length > 0 && (
                              <span className="ml-2 font-mono text-slate-400">
                                [{assignedIds.join(', ')}]
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700">
                      {sim.isDisabled ? 'Closed' : sim.effectiveDemand.toLocaleString()}
                    </td>
                    <td className="py-3 px-4">
                      {sim.isDisabled ? (
                        <div className="text-center text-xs text-slate-400">Closed</div>
                      ) : (
                        <div className="flex items-center justify-center gap-2">
                          <button
                            type="button"
                            onClick={() => adjustBus(r.id, -1)}
                            disabled={sim.buses <= 0}
                            className="h-7 w-7 inline-flex items-center justify-center rounded-lg border border-[#CBD5E1] bg-white text-slate-700 hover:bg-[#F3F6FA] disabled:opacity-35 transition-colors"
                            aria-label={`Remove bus from ${r.code}`}
                          >
                            <Minus className="h-3.5 w-3.5" />
                          </button>
                          <span className="w-6 text-center font-mono font-bold text-[#0B1E3D]">{sim.buses}</span>
                          <button
                            type="button"
                            onClick={() => adjustBus(r.id, 1)}
                            disabled={reserveLeft <= 0}
                            className="h-7 w-7 inline-flex items-center justify-center rounded border border-[#CDD3DC] bg-white text-slate-700 hover:bg-slate-100 disabled:opacity-35"
                            aria-label={`Add bus to ${r.code}`}
                          >
                            <Plus className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700">
                      {sim.isDisabled ? '—' : sim.trips}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700">
                      {sim.isDisabled ? '—' : `${sim.avgWaitMin} min`}
                    </td>
                    <td className="py-3 px-6 min-w-[150px]">
                      {sim.isDisabled ? (
                        <span className="text-xs text-slate-400">—</span>
                      ) : (
                        <div className="flex items-center gap-2.5">
                          <div className="w-24 h-1.5 bg-slate-200 rounded-full overflow-hidden">
                            <div
                              className={`fp-bar-grow h-full rounded-full transition-all duration-500 ${barColor}`}
                              style={{ width: `${Math.min(100, sim.loadFactorPct)}%` }}
                            />
                          </div>
                          <span className={`text-xs font-mono font-medium ${textColor}`}>{sim.loadFactorPct}%</span>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Plain-English Reasons & Solver Constraint Notes */}
      <section className="fp-anim-up fp-delay-3 space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="font-display text-base font-bold text-[#0B1E3D]">Notes on suggested changes</h3>
          <span className="text-xs font-mono text-slate-500">
            {comparison.solverEngine ?? 'Google OR-Tools CP-SAT'} · {solverStatus}
          </span>
        </div>
        <div className="fp-card divide-y divide-[#EDF1F7]">
          {comparison.optimized.constraintNotes.length > 0 && (
            <div className="px-5 py-3 bg-[#FAFCFF] text-xs text-slate-600">
              {comparison.optimized.constraintNotes.join(' · ')}
            </div>
          )}
          {activeRecs.length === 0 ? (
            <p className="p-5 text-xs text-slate-500">All routes are balanced for this time period.</p>
          ) : (
            activeRecs.map((rec) => (
              <div key={rec.id} className="p-5 space-y-1">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h4 className="font-display text-sm font-bold text-[#0B1E3D]">{rec.title}</h4>
                  <span className="text-xs font-semibold text-[#15803D]">{rec.impactSummary}</span>
                </div>
                <p className="text-xs text-slate-600 leading-relaxed">{rec.reason}</p>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
};
