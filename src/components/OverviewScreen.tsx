import React, { useEffect, useMemo, useState } from 'react';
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
import {
  ArrowRight,
  Bus,
  Clock,
  MapPin,
  Pause,
  Play,
  SlidersHorizontal,
  UserCheck,
  Users,
} from 'lucide-react';
import { TIME_WINDOWS } from '../data/networkData';
import { formatINR } from '../lib/currency';
import {
  BusRoute,
  ComparisonResult,
  ForecastOutput,
  ScenarioConfig,
  ScreenId,
  TimeWindowId,
} from '../types/transit';

interface OverviewScreenProps {
  routes: BusRoute[];
  scenario: ScenarioConfig;
  forecast: ForecastOutput;
  comparison: ComparisonResult;
  onNavigate: (screen: ScreenId) => void;
  onSelectRouteOnMap?: (routeId: string) => void;
}

export const OverviewScreen: React.FC<OverviewScreenProps> = ({
  routes,
  scenario,
  forecast,
  comparison,
  onNavigate,
  onSelectRouteOnMap,
}) => {
  const routeMap = useMemo(() => {
    const map: Record<string, BusRoute> = {};
    routes.forEach((r) => {
      map[r.id] = r;
    });
    return map;
  }, [routes]);
  const [selectedWindow, setSelectedWindow] = useState<TimeWindowId>('morning');
  const [isPlaying, setIsPlaying] = useState(false);

  useEffect(() => {
    if (!isPlaying) return;
    const ids: TimeWindowId[] = TIME_WINDOWS.map((w) => w.id);
    const timer = window.setInterval(() => {
      setSelectedWindow((prev) => ids[(ids.indexOf(prev) + 1) % ids.length]);
    }, 2400);
    return () => window.clearInterval(timer);
  }, [isPlaying]);

  const activeRoutes = routes.filter((r) => !scenario.disabledRouteIds.includes(r.id)).length;
  const waitChange = Number((comparison.optimized.avgWaitMin - comparison.baseline.avgWaitMin).toFixed(1));
  const unmetChange = comparison.optimized.totalUnmet - comparison.baseline.totalUnmet;

  const chartData = useMemo(() => {
    return routes.map((route) => {
      const base = comparison.baseline.allocations.find(
        (a) => a.routeId === route.id && a.timeWindow === selectedWindow
      );
      const opt = comparison.optimized.allocations.find(
        (a) => a.routeId === route.id && a.timeWindow === selectedWindow
      );
      return {
        route: route.code,
        name: route.name,
        Current: base?.buses ?? 0,
        Suggested: opt?.buses ?? 0,
      };
    });
  }, [routes, comparison, selectedWindow]);

  const transfers = useMemo(() => {
    const donors: Array<{ id: string; left: number }> = [];
    const receivers: Array<{ id: string; need: number }> = [];
    for (const r of routes) {
      const b = comparison.baseline.allocations.find((a) => a.routeId === r.id && a.timeWindow === selectedWindow);
      const o = comparison.optimized.allocations.find((a) => a.routeId === r.id && a.timeWindow === selectedWindow);
      if (!b || !o || o.isDisabled) continue;
      const diff = o.buses - b.buses;
      if (diff < 0) donors.push({ id: r.id, left: Math.abs(diff) });
      if (diff > 0) receivers.push({ id: r.id, need: diff });
    }
    const moves: Array<{ from: string; to: string; count: number }> = [];
    for (const rec of receivers) {
      let need = rec.need;
      for (const don of donors) {
        if (need <= 0 || don.left <= 0) continue;
        const n = Math.min(need, don.left);
        moves.push({ from: don.id, to: rec.id, count: n });
        don.left -= n;
        need -= n;
      }
    }
    return moves;
  }, [routes, comparison, selectedWindow]);

  const routeRows = useMemo(() => {
    return routes
      .map((route) => {
        const base = comparison.baseline.allocations.find(
          (a) => a.routeId === route.id && a.timeWindow === selectedWindow
        );
        const opt = comparison.optimized.allocations.find(
          (a) => a.routeId === route.id && a.timeWindow === selectedWindow
        );
        return base && opt ? { route, base, opt } : null;
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
  }, [routes, comparison, selectedWindow]);

  const activeTime = TIME_WINDOWS.find((w) => w.id === selectedWindow) ?? TIME_WINDOWS[0];

  return (
    <div className="space-y-6">
      {/* Crisp white brand hero card: large glowing logo on left, date/day + exact headline/copy on right, left-to-right motion */}
      <section className="fp-card fp-hero-sweep px-6 py-7 sm:px-9 sm:py-8 flex flex-col md:flex-row items-center gap-6 sm:gap-10 overflow-hidden relative bg-white">
        {/* Subtle atmospheric radial glow behind the logo */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -left-20 top-1/2 -translate-y-1/2 h-80 w-80 rounded-full bg-[radial-gradient(circle,rgba(0,102,204,0.12)_0%,rgba(56,189,248,0.06)_45%,transparent_72%)]"
        />

        {/* Subtle decorative arc highlight on the right edge */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-16 -bottom-16 h-60 w-60 rounded-full bg-[radial-gradient(circle,rgba(0,102,204,0.06)_0%,transparent_70%)]"
        />

        {/* Left side: Larger, crisp FleetPulse logo with gentle float and hover lift */}
        <div className="relative z-10 shrink-0 fp-anim-left">
          <div className="fp-logo-float relative flex items-center justify-center rounded-2xl px-2 py-1 group">
            <img
              src="/assets/aistudio/logo_39d6a2cd.png"
              alt="FleetPulse — Feel the Demand. Move the Fleet."
              className="h-44 sm:h-48 md:h-52 lg:h-60 w-auto object-contain select-none drop-shadow-[0_12px_26px_rgba(0,102,204,0.16)] transition-transform duration-300 ease-out group-hover:scale-[1.04]"
            />
          </div>
        </div>

        {/* Crisp vertical divider on desktop */}
        <div
          aria-hidden="true"
          className="hidden md:block relative z-10 w-px self-stretch my-3 bg-gradient-to-b from-transparent via-[#CBD5E1] to-transparent fp-anim-left fp-delay-1"
        />

        {/* Right side: Preserved date & day + exact requested headline & description sweeping left-to-right */}
        <div className="relative z-10 flex-1 min-w-0 text-center md:text-left space-y-3.5">
          <div className="fp-anim-left fp-delay-1 inline-flex items-center gap-2 text-xs font-semibold text-[#0066CC] tracking-wide uppercase">
            <span className="h-2 w-2 rounded-full bg-[#0066CC] fp-dot-live" />
            <span>
              {forecast.targetDateLabel} ({forecast.targetIsWeekend ? 'Weekend' : 'Weekday'})
            </span>
          </div>

          <h2 className="fp-anim-left fp-delay-2 font-display text-2xl sm:text-[30px] lg:text-[34px] font-bold tracking-tight text-[#0B1E3D] leading-[1.15]">
            Right Bus. <span className="text-[#0066CC]">Right Route.</span> Right Time.
          </h2>

          <p className="fp-anim-left fp-delay-3 text-sm sm:text-[15px] text-slate-600 leading-relaxed max-w-2xl mx-auto md:mx-0">
            FleetPulse anticipates passenger demand and intelligently redistributes available buses to keep public transportation moving efficiently.
          </p>

          <div className="fp-anim-left fp-delay-4 flex flex-wrap items-center justify-center md:justify-start gap-2.5 pt-1.5">
            <button
              type="button"
              onClick={() => onNavigate('network')}
              className="fp-btn inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-[#0066CC] rounded-lg hover:bg-[#0052A3] shadow-xs"
            >
              <MapPin className="h-3.5 w-3.5" />
              <span>Open Route Map</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('simulator')}
              className="fp-btn inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold text-[#0B1E3D] bg-white border border-[#CBD5E1] rounded-lg hover:bg-[#F8FAFC] hover:border-[#94A3B8]"
            >
              <SlidersHorizontal className="h-3.5 w-3.5 text-slate-500" />
              <span>Try What-If Simulator</span>
            </button>
          </div>
        </div>
      </section>

      {/* 4 Spacious KPI Cards with Staggered Entrance & Hover Lift */}
      <section className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="fp-card fp-card-hover fp-anim-up fp-delay-1 p-5 flex items-start justify-between gap-3">
          <div>
            <div className="text-xs font-medium text-slate-500">Available buses</div>
            <div className="mt-1.5 font-mono tabular-nums text-[26px] font-bold text-[#0B1E3D] leading-none">
              {scenario.fleetSize}
            </div>
            <div className="mt-2 text-xs text-slate-500">
              {activeRoutes} of {routes.length} corridors open
            </div>
          </div>
          <span className="fp-icon-pop h-10 w-10 rounded-full bg-[#EBF4FF] text-[#0066CC] inline-flex items-center justify-center shrink-0">
            <Bus className="h-5 w-5" />
          </span>
        </div>

        <div className="fp-card fp-card-hover fp-anim-up fp-delay-2 p-5 flex items-start justify-between gap-3">
          <div>
            <div className="text-xs font-medium text-slate-500">Expected passengers</div>
            <div className="mt-1.5 font-mono tabular-nums text-[26px] font-bold text-[#0B1E3D] leading-none">
              {comparison.optimized.totalDemand.toLocaleString()}
            </div>
            <div className="mt-2 text-xs text-slate-500">
              {scenario.busCapacity} seats per bus
            </div>
          </div>
          <span className="fp-icon-pop h-10 w-10 rounded-full bg-[#E0F2FE] text-[#0284C7] inline-flex items-center justify-center shrink-0">
            <Users className="h-5 w-5" />
          </span>
        </div>

        <div className="fp-card fp-card-hover fp-anim-up fp-delay-3 p-5 flex items-start justify-between gap-3">
          <div>
            <div className="text-xs font-medium text-slate-500">Average waiting time</div>
            <div className="mt-1.5 font-mono tabular-nums text-[26px] font-bold text-[#0B1E3D] leading-none">
              {comparison.optimized.avgWaitMin}
              <span className="text-xs font-sans font-medium text-slate-500 ml-1">min</span>
            </div>
            <div className={`mt-2 text-xs font-semibold ${waitChange <= 0 ? 'text-[#15803D]' : 'text-[#B45309]'}`}>
              {waitChange <= 0 ? `${waitChange} min vs current` : `+${waitChange} min vs current`}
            </div>
          </div>
          <span
            className={`fp-icon-pop h-10 w-10 rounded-full inline-flex items-center justify-center shrink-0 ${
              waitChange <= 0 ? 'bg-[#DCFCE7] text-[#15803D]' : 'bg-[#FEF3C7] text-[#B45309]'
            }`}
          >
            <Clock className="h-5 w-5" />
          </span>
        </div>

        <div className="fp-card fp-card-hover fp-anim-up fp-delay-4 p-5 flex items-start justify-between gap-3">
          <div>
            <div className="text-xs font-medium text-slate-500">Unable to board</div>
            <div className="mt-1.5 font-mono tabular-nums text-[26px] font-bold text-[#0B1E3D] leading-none">
              {comparison.optimized.totalUnmet.toLocaleString()}
            </div>
            <div className={`mt-2 text-xs font-semibold ${unmetChange <= 0 ? 'text-[#15803D]' : 'text-[#B91C1C]'}`}>
              {unmetChange <= 0 ? `${Math.abs(unmetChange)} fewer than current` : `+${unmetChange} vs current`}
            </div>
          </div>
          <span
            className={`fp-icon-pop h-10 w-10 rounded-full inline-flex items-center justify-center shrink-0 ${
              unmetChange <= 0 ? 'bg-[#DCFCE7] text-[#15803D]' : 'bg-[#FEE2E2] text-[#B91C1C]'
            }`}
          >
            <UserCheck className="h-5 w-5" />
          </span>
        </div>
      </section>

      {/* Time Period Switcher */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 bg-white border border-[#E2E8F0] rounded-lg shadow-xs overflow-x-auto self-start">
          {TIME_WINDOWS.map((tw) => {
            const active = selectedWindow === tw.id;
            return (
              <button
                key={tw.id}
                type="button"
                onClick={() => {
                  setIsPlaying(false);
                  setSelectedWindow(tw.id);
                }}
                className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-all whitespace-nowrap ${
                  active
                    ? 'bg-[#0066CC] text-white shadow-xs'
                    : 'text-slate-600 hover:bg-[#F3F6FA] hover:text-[#0B1E3D]'
                }`}
              >
                {tw.shortLabel}
                <span className={`ml-1.5 text-[11px] font-mono hidden sm:inline ${active ? 'text-sky-100' : 'text-slate-400'}`}>
                  {tw.range}
                </span>
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() => setIsPlaying((p) => !p)}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#0B1E3D] bg-white border border-[#CBD5E1] rounded-lg hover:bg-[#F8FAFC] self-start sm:self-auto transition-colors"
        >
          {isPlaying ? <Pause className="h-3.5 w-3.5 text-[#0066CC]" /> : <Play className="h-3.5 w-3.5 text-[#0066CC]" />}
          <span>{isPlaying ? 'Stop day cycle' : 'Play day cycle'}</span>
        </button>
      </div>

      {/* Main Chart & Suggested Transfers */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-stretch">
        <section className="xl:col-span-8 fp-card fp-card-hover fp-anim-up fp-delay-3 p-6 flex flex-col">
          <div className="flex flex-wrap items-baseline justify-between gap-2 mb-4">
            <div>
              <h3 className="font-display text-base font-bold text-[#0B1E3D]">
                Buses per route · {activeTime.label}
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Current fixed schedule compared with FleetPulse recommendation
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('optimizer')}
              className="text-xs font-semibold text-[#0066CC] hover:text-[#0052A3] whitespace-nowrap"
            >
              Adjust manually →
            </button>
          </div>
          <div className="h-[280px] min-h-[280px] w-full">
            {chartData.length === 0 ? (
              <div className="h-full w-full flex flex-col items-center justify-center rounded-xl border border-dashed border-[#CBD5E1] bg-[#F8FAFD] px-6 text-center">
                <p className="text-sm font-semibold text-[#0B1E3D]">No routes configured</p>
                <p className="text-xs text-slate-500 mt-1">
                  Add a bus route in Manage Routes to see fleet recommendations.
                </p>
                <button
                  type="button"
                  onClick={() => onNavigate('manage')}
                  className="mt-3 px-3.5 py-1.5 text-xs font-semibold text-white bg-[#0066CC] rounded-lg hover:bg-[#0052A3] transition-colors"
                >
                  Open Manage Routes
                </button>
              </div>
            ) : (
              <ResponsiveContainer width="100%" height={280} minWidth={0} minHeight={260}>
                <BarChart data={chartData} margin={{ top: 8, right: 8, left: -16, bottom: 0 }} barGap={8}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E6ECF4" vertical={false} />
                  <XAxis
                    dataKey="route"
                    tick={{ fill: '#334155', fontSize: 12, fontWeight: 600 }}
                    axisLine={{ stroke: '#CBD5E1' }}
                    tickLine={false}
                  />
                  <YAxis
                    allowDecimals={false}
                    tick={{ fill: '#64748B', fontSize: 12 }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip
                    cursor={{ fill: '#F3F6FA' }}
                    contentStyle={{
                      borderRadius: 10,
                      border: '1px solid #CBD5E1',
                      fontSize: 12,
                      boxShadow: '0 6px 18px rgba(11,30,61,0.08)',
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: 12, paddingTop: 12 }} />
                  <Bar dataKey="Current" fill="#CBD5E1" radius={[5, 5, 0, 0]} maxBarSize={40} />
                  <Bar dataKey="Suggested" fill="#0066CC" radius={[5, 5, 0, 0]} maxBarSize={40} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </section>

        <section className="xl:col-span-4 fp-card fp-card-hover fp-anim-up fp-delay-4 p-6 flex flex-col justify-between gap-4">
          <div className="space-y-4">
            <div>
              <h3 className="font-display text-base font-bold text-[#0B1E3D]">
                Suggested bus moves
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">Rebalancing plan for {activeTime.label}</p>
            </div>

            {transfers.length === 0 ? (
              <div className="rounded-lg bg-[#F0FDF4] border border-[#BBF7D0] p-4 text-xs text-[#15803D]">
                No transfers needed during {activeTime.shortLabel.toLowerCase()}. Every corridor has balanced capacity.
              </div>
            ) : (
              <div className="space-y-2.5">
                {transfers.map((tr, i) => {
                  const fromR = routeMap[tr.from];
                  const toR = routeMap[tr.to];
                  return (
                    <div
                      key={`${selectedWindow}-${tr.from}-${tr.to}-${i}`}
                      className="fp-anim-left rounded-lg bg-[#F6F9FC] border border-[#E6ECF4] hover:border-[#BFDBFE] hover:bg-[#EBF4FF]/50 transition-colors px-3.5 py-3 flex items-center justify-between gap-2 text-xs"
                      style={{ animationDelay: `${i * 70}ms` }}
                    >
                      <div className="flex items-center gap-2 font-semibold text-[#0B1E3D]">
                        <span className="inline-flex items-center gap-1.5">
                          <span className="w-2.5 h-2.5 rounded-sm" style={{ backgroundColor: fromR?.color }} />
                          <span>{fromR?.code}</span>
                        </span>
                        <ArrowRight className="h-3.5 w-3.5 text-slate-400" />
                        <span className="inline-flex items-center gap-1.5">
                          <span className="w-2.5 h-2.5 rounded-sm" style={{ backgroundColor: toR?.color }} />
                          <span>{toR?.code}</span>
                        </span>
                      </div>
                      <span className="font-mono text-[#0066CC] font-semibold">
                        +{tr.count} bus{tr.count > 1 ? 'es' : ''}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => onNavigate('optimizer')}
            className="fp-btn w-full py-2.5 text-xs font-semibold text-[#0052A3] bg-[#EBF4FF] rounded-lg hover:bg-[#DBEAFE]"
          >
            Open Fleet Optimizer
          </button>
        </section>
      </div>

      {/* Corridor Status Table */}
      <section className="fp-card fp-anim-up fp-delay-5 overflow-hidden">
        <div className="px-6 py-4 border-b border-[#EDF1F7] flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-base font-bold text-[#0B1E3D]">
              Corridor status · {activeTime.label}
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Select any corridor to inspect its live path on Google Maps
            </p>
          </div>
          <div className="flex items-center gap-4">
            <div className="text-right">
              <div className="text-[11px] font-medium text-slate-500">Est. daily cost</div>
              <div className="font-mono tabular-nums text-xs font-bold text-[#0B1E3D]">
                {formatINR(comparison.optimized.totalOperatingCost)}
                <span className="ml-1.5 font-sans font-normal text-slate-500">
                  (vs {formatINR(comparison.baseline.totalOperatingCost)})
                </span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('network')}
              className="text-xs font-semibold text-[#0066CC] hover:text-[#0052A3] hidden sm:inline whitespace-nowrap"
            >
              View map →
            </button>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="border-b border-[#E2E8F0] bg-[#F8FAFD] text-xs font-semibold text-slate-500">
                <th className="py-3 px-6 text-left">Corridor</th>
                <th className="py-3 px-4 text-right">Passengers</th>
                <th className="py-3 px-4 text-center">Buses (Current → Suggested)</th>
                <th className="py-3 px-4 text-right">Avg wait</th>
                <th className="py-3 px-6 text-left">Load</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EDF1F7]">
              {routeRows.map(({ route, base, opt }) => {
                const isCrowd = !opt.isDisabled && opt.loadFactorPct >= 95;
                const isBusy = !opt.isDisabled && opt.loadFactorPct >= 80 && opt.loadFactorPct < 95;
                const status = opt.isDisabled ? 'Closed' : isCrowd ? 'Crowded' : isBusy ? 'Busy' : 'Normal';
                const dotColor = opt.isDisabled ? 'bg-slate-400' : isCrowd ? 'bg-[#DC2626]' : isBusy ? 'bg-[#D97706]' : 'bg-[#16A34A]';
                const statusText = opt.isDisabled ? 'text-slate-500' : isCrowd ? 'text-[#B91C1C]' : isBusy ? 'text-[#B45309]' : 'text-[#15803D]';
                const delta = opt.buses - base.buses;
                return (
                  <tr
                    key={route.id}
                    onClick={() =>
                      onSelectRouteOnMap ? onSelectRouteOnMap(route.id) : onNavigate('network')
                    }
                    className="fp-row-hover cursor-pointer"
                  >
                    <td className="py-3.5 px-6">
                      <div className="flex items-start gap-2.5">
                        <span
                          className="w-2.5 h-2.5 rounded-sm shrink-0 mt-1.5"
                          style={{ backgroundColor: route.color }}
                        />
                        <div className="min-w-0">
                          <div className="font-semibold text-[#0B1E3D]">
                            {route.code} · {route.name}
                          </div>
                          <div className="text-xs text-slate-500 truncate max-w-xs">{route.corridor}</div>
                        </div>
                      </div>
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono tabular-nums font-medium text-[#0B1E3D]">
                      {opt.isDisabled ? '—' : opt.effectiveDemand.toLocaleString()}
                    </td>
                    <td className="py-3.5 px-4 text-center font-mono tabular-nums whitespace-nowrap">
                      <span className="text-slate-400">{base.buses}</span>
                      <span className="mx-1.5 text-slate-300">→</span>
                      <span className="font-bold text-[#0066CC]">{opt.buses}</span>
                      {!opt.isDisabled && delta !== 0 && (
                        <span className={`ml-2 text-[11px] font-semibold ${delta > 0 ? 'text-[#0066CC]' : 'text-slate-500'}`}>
                          ({delta > 0 ? `+${delta}` : delta})
                        </span>
                      )}
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono tabular-nums text-slate-700">
                      {opt.isDisabled ? '—' : `${opt.avgWaitMin} min`}
                    </td>
                    <td className="py-3.5 px-6 min-w-[210px]">
                      {opt.isDisabled ? (
                        <span className="text-xs font-medium text-slate-500">Closed</span>
                      ) : (
                        <div className="flex items-center gap-3">
                          <div className="w-24 h-2 bg-slate-200/80 rounded-full overflow-hidden">
                            <div
                              className={`fp-bar-grow h-full rounded-full transition-all duration-500 ${dotColor}`}
                              style={{ width: `${Math.min(100, opt.loadFactorPct)}%` }}
                            />
                          </div>
                          <span className={`inline-flex items-center gap-1.5 text-xs font-semibold ${statusText}`}>
                            <span className={`w-1.5 h-1.5 rounded-full ${dotColor}`} />
                            {status} ({opt.loadFactorPct}%)
                          </span>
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
    </div>
  );
};
