import React, { useMemo } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Printer } from 'lucide-react';
import { TIME_WINDOWS } from '../data/networkData';
import { formatINR } from '../lib/currency';
import { ComparisonResult, ForecastOutput, ScenarioConfig } from '../types/transit';

interface AnalyticsScreenProps {
  scenario: ScenarioConfig;
  forecast: ForecastOutput;
  comparison: ComparisonResult;
}

export const AnalyticsScreen: React.FC<AnalyticsScreenProps> = ({
  scenario,
  forecast,
  comparison,
}) => {
  const { baseline, optimized } = comparison;
  const activeMetrics = forecast.metricsByModel[forecast.selectedModel];
  const solverStatus = comparison.solverStatus ?? optimized.solverStatus ?? 'OPTIMAL';

  const waitData = useMemo(() => {
    return TIME_WINDOWS.map((tw) => {
      const bAll = baseline.allocations.filter((a) => a.timeWindow === tw.id && !a.isDisabled);
      const oAll = optimized.allocations.filter((a) => a.timeWindow === tw.id && !a.isDisabled);
      const bDem = bAll.reduce((s, a) => s + a.effectiveDemand, 0);
      const oDem = oAll.reduce((s, a) => s + a.effectiveDemand, 0);
      return {
        time: tw.shortLabel,
        Current: bDem > 0 ? Number((bAll.reduce((s, a) => s + a.avgWaitMin * a.effectiveDemand, 0) / bDem).toFixed(1)) : 0,
        Recommended: oDem > 0 ? Number((oAll.reduce((s, a) => s + a.avgWaitMin * a.effectiveDemand, 0) / oDem).toFixed(1)) : 0,
      };
    });
  }, [baseline, optimized]);

  const unmetData = useMemo(() => {
    return TIME_WINDOWS.map((tw) => ({
      time: tw.shortLabel,
      Current: baseline.allocations.filter((a) => a.timeWindow === tw.id).reduce((s, a) => s + a.unmetPassengers, 0),
      Recommended: optimized.allocations.filter((a) => a.timeWindow === tw.id).reduce((s, a) => s + a.unmetPassengers, 0),
    }));
  }, [baseline, optimized]);

  const kmDeltaPct =
    baseline.totalVehicleKm > 0
      ? Math.round(((optimized.totalVehicleKm - baseline.totalVehicleKm) / baseline.totalVehicleKm) * 100)
      : 0;

  const rows = [
    {
      label: 'Average waiting time',
      before: `${baseline.avgWaitMin} min`,
      after: `${optimized.avgWaitMin} min`,
      change: `${comparison.waitTimeDeltaPct > 0 ? '+' : ''}${comparison.waitTimeDeltaPct}%`,
      sentiment: comparison.waitTimeDeltaPct < 0 ? 'good' : comparison.waitTimeDeltaPct > 0 ? 'bad' : 'neutral',
    },
    {
      label: 'Passengers unable to board',
      before: baseline.totalUnmet.toLocaleString(),
      after: optimized.totalUnmet.toLocaleString(),
      change: `${comparison.unmetDeltaPct > 0 ? '+' : ''}${comparison.unmetDeltaPct}%`,
      sentiment: comparison.unmetDeltaPct < 0 ? 'good' : comparison.unmetDeltaPct > 0 ? 'bad' : 'neutral',
    },
    {
      label: 'Bus usage (how full)',
      before: `${baseline.capacityUtilizationPct}%`,
      after: `${optimized.capacityUtilizationPct}%`,
      change: `${comparison.capacityUtilDeltaPts > 0 ? '+' : ''}${comparison.capacityUtilDeltaPts} pts`,
      sentiment: 'neutral',
    },
    {
      label: 'Total distance driven',
      before: `${baseline.totalVehicleKm.toLocaleString()} km`,
      after: `${optimized.totalVehicleKm.toLocaleString()} km`,
      change: `${kmDeltaPct > 0 ? '+' : ''}${kmDeltaPct}%`,
      sentiment: 'neutral',
    },
    {
      label: 'Estimated operating cost',
      before: formatINR(baseline.totalOperatingCost),
      after: formatINR(optimized.totalOperatingCost),
      change: `${comparison.costDeltaPct > 0 ? '+' : ''}${comparison.costDeltaPct}%`,
      sentiment: comparison.costDeltaPct < 0 ? 'good' : comparison.costDeltaPct > 5 ? 'bad' : 'neutral',
    },
  ];

  const waitDeltaColor =
    comparison.waitTimeDeltaPct < 0 ? 'text-[#15803D]' : comparison.waitTimeDeltaPct > 0 ? 'text-[#B91C1C]' : 'text-slate-500';
  const unmetDeltaColor =
    comparison.unmetDeltaPct < 0 ? 'text-[#15803D]' : comparison.unmetDeltaPct > 0 ? 'text-[#B91C1C]' : 'text-slate-500';

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="space-y-1">
          <h2 className="font-display text-2xl font-bold text-[#0B1E3D]">Before-and-after results</h2>
          <p className="text-sm text-slate-600">
            Same {scenario.fleetSize} buses and {optimized.totalDemand.toLocaleString()} passengers under a rebalanced Visakhapatnam schedule.
          </p>
        </div>
        <button
          type="button"
          onClick={() => window.print()}
          className="fp-btn inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#0B1E3D] bg-white border border-[#CBD5E1] rounded-lg hover:bg-[#F8FAFC] self-start sm:self-auto"
        >
          <Printer className="h-3.5 w-3.5 text-slate-500" />
          <span>Print summary</span>
        </button>
      </div>

      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="fp-card fp-card-hover fp-anim-up fp-delay-1 p-5">
          <div className="text-xs font-medium text-slate-500">Waiting time</div>
          <div className="mt-1.5 font-mono tabular-nums text-[26px] font-bold text-[#0B1E3D] leading-tight">{optimized.avgWaitMin} min</div>
          <div className={`text-xs font-semibold mt-1.5 ${waitDeltaColor}`}>
            Was {baseline.avgWaitMin} min ({comparison.waitTimeDeltaPct > 0 ? '+' : ''}{comparison.waitTimeDeltaPct}%)
          </div>
        </div>
        <div className="fp-card fp-card-hover fp-anim-up fp-delay-2 p-5">
          <div className="text-xs font-medium text-slate-500">Unable to board</div>
          <div className="mt-1.5 font-mono tabular-nums text-[26px] font-bold text-[#0B1E3D] leading-tight">{optimized.totalUnmet.toLocaleString()}</div>
          <div className={`text-xs font-semibold mt-1.5 ${unmetDeltaColor}`}>
            Was {baseline.totalUnmet.toLocaleString()} ({comparison.unmetDeltaPct > 0 ? '+' : ''}{comparison.unmetDeltaPct}%)
          </div>
        </div>
        <div className="fp-card fp-card-hover fp-anim-up fp-delay-3 p-5">
          <div className="text-xs font-medium text-slate-500">Bus usage</div>
          <div className="mt-1.5 font-mono tabular-nums text-[26px] font-bold text-[#0B1E3D] leading-tight">{optimized.capacityUtilizationPct}%</div>
          <div className="text-xs text-slate-500 mt-1.5">Was {baseline.capacityUtilizationPct}%</div>
        </div>
        <div className="fp-card fp-card-hover fp-anim-up fp-delay-4 p-5">
          <div className="text-xs font-medium text-slate-500">Estimated cost</div>
          <div className="mt-1.5 font-mono tabular-nums text-[26px] font-bold text-[#0B1E3D] leading-tight">{formatINR(optimized.totalOperatingCost)}</div>
          <div className="text-xs text-slate-500 mt-1.5">
            Was {formatINR(baseline.totalOperatingCost)} ({comparison.costDeltaPct > 0 ? '+' : ''}{comparison.costDeltaPct}%)
          </div>
        </div>
      </section>

      {/* Measured Forecast Accuracy & Solver Summary */}
      <section className="fp-card fp-anim-up fp-delay-2 px-6 py-4 flex flex-wrap items-center justify-between gap-4 text-xs">
        <div className="space-y-0.5">
          <div className="text-[11px] font-medium text-slate-500">Active forecast model</div>
          <div className="font-semibold text-[#0B1E3D]">{activeMetrics?.label ?? forecast.selectedModel}</div>
        </div>
        <div className="flex flex-wrap items-center gap-6 font-mono tabular-nums">
          <div>
            <div className="text-[11px] font-sans text-slate-500">Test MAE</div>
            <div className="font-bold text-[#0B1E3D]">{activeMetrics ? activeMetrics.mae.toFixed(2) : '—'}</div>
          </div>
          <div>
            <div className="text-[11px] font-sans text-slate-500">Test RMSE</div>
            <div className="font-bold text-[#0B1E3D]">{activeMetrics ? activeMetrics.rmse.toFixed(2) : '—'}</div>
          </div>
          <div>
            <div className="text-[11px] font-sans text-slate-500">Test R²</div>
            <div className="font-bold text-[#0B1E3D]">
              {activeMetrics?.r2 !== undefined ? activeMetrics.r2.toFixed(4) : '—'}
            </div>
          </div>
          <div>
            <div className="text-[11px] font-sans text-slate-500">Solver status</div>
            <div
              className={`font-bold ${
                solverStatus.includes('INFEASIBLE')
                  ? 'text-[#B91C1C]'
                  : solverStatus === 'OPTIMAL'
                    ? 'text-[#15803D]'
                    : 'text-[#B45309]'
              }`}
            >
              {solverStatus}
            </div>
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <section className="fp-card fp-card-hover fp-anim-up fp-delay-3 p-6 space-y-4">
          <h3 className="font-display text-base font-bold text-[#0B1E3D]">Waiting time (minutes)</h3>
          <div className="h-[250px] min-h-[250px] w-full">
            <ResponsiveContainer width="100%" height={250} minWidth={0} minHeight={230}>
              <BarChart data={waitData} margin={{ top: 8, right: 8, left: -16, bottom: 0 }} barGap={8}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E6ECF4" vertical={false} />
                <XAxis dataKey="time" tick={{ fill: '#334155', fontSize: 12, fontWeight: 500 }} axisLine={{ stroke: '#CBD5E1' }} tickLine={false} />
                <YAxis tick={{ fill: '#64748B', fontSize: 12 }} axisLine={false} tickLine={false} />
                <Tooltip contentStyle={{ borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 12, boxShadow: '0 6px 18px rgba(11,30,61,0.08)' }} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="Current" fill="#CBD5E1" radius={[5, 5, 0, 0]} maxBarSize={40} />
                <Bar dataKey="Recommended" fill="#0066CC" radius={[5, 5, 0, 0]} maxBarSize={40} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>

        <section className="fp-card fp-card-hover fp-anim-up fp-delay-4 p-6 space-y-4">
          <h3 className="font-display text-base font-bold text-[#0B1E3D]">Passengers unable to board</h3>
          <div className="h-[250px] min-h-[250px] w-full">
            <ResponsiveContainer width="100%" height={250} minWidth={0} minHeight={230}>
              <BarChart data={unmetData} margin={{ top: 8, right: 8, left: -12, bottom: 0 }} barGap={8}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E6ECF4" vertical={false} />
                <XAxis dataKey="time" tick={{ fill: '#334155', fontSize: 12, fontWeight: 500 }} axisLine={{ stroke: '#CBD5E1' }} tickLine={false} />
                <YAxis tick={{ fill: '#64748B', fontSize: 12 }} axisLine={false} tickLine={false} />
                <Tooltip contentStyle={{ borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 12, boxShadow: '0 6px 18px rgba(11,30,61,0.08)' }} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="Current" fill="#CBD5E1" radius={[5, 5, 0, 0]} maxBarSize={40} />
                <Bar dataKey="Recommended" fill="#16A34A" radius={[5, 5, 0, 0]} maxBarSize={40} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>
      </div>

      <section className="fp-card fp-anim-up fp-delay-5 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="border-b border-[#E2E8F0] bg-[#F8FAFD] text-xs font-semibold text-slate-500">
                <th className="py-3 px-6 text-left">Metric</th>
                <th className="py-3 px-4 text-right">Current</th>
                <th className="py-3 px-4 text-right">Recommended</th>
                <th className="py-3 px-6 text-right">Change</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EDF1F7]">
              {rows.map((r) => {
                const changeColor =
                  r.sentiment === 'good'
                    ? 'text-[#15803D]'
                    : r.sentiment === 'bad'
                      ? 'text-[#B91C1C]'
                      : 'text-slate-600';
                return (
                  <tr key={r.label} className="hover:bg-[#F8FAFD] transition-colors">
                    <td className="py-3 px-6 font-semibold text-[#0B1E3D]">{r.label}</td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-500">{r.before}</td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-[#0B1E3D]">{r.after}</td>
                    <td className={`py-3 px-6 text-right font-mono tabular-nums text-xs font-semibold ${changeColor}`}>
                      {r.change}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
