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
import { RotateCcw } from 'lucide-react';
import { DEFAULT_ROUTE_MULTIPLIERS, DEFAULT_SCENARIO } from '../data/networkData';
import { formatINR } from '../lib/currency';
import { BusRoute, ComparisonResult, FleetBus, ScenarioConfig, ScreenId } from '../types/transit';

interface SimulatorScreenProps {
  routes: BusRoute[];
  buses?: FleetBus[];
  scenario: ScenarioConfig;
  onUpdateScenario: (next: ScenarioConfig) => void;
  comparison: ComparisonResult;
  pulseguardAlertCount?: number;
  savedScenarios: ScenarioConfig[];
  onSaveScenario: (cfg: ScenarioConfig) => void;
  onDeleteScenario: (name: string) => void;
  onNavigate: (screen: ScreenId) => void;
}

const PRESETS: Array<{ label: string; desc: string; patch: Partial<ScenarioConfig> }> = [
  {
    label: 'Rush hour',
    desc: 'Higher demand during morning and evening peaks',
    patch: {
      name: 'Rush Hour',
      fleetSize: 20,
      demandMultiplier: 1.0,
      routeDemandMultipliers: { ...DEFAULT_ROUTE_MULTIPLIERS },
      peakSurgeMode: true,
      disabledRouteIds: [],
      breakdownBusIds: [],
      travelTimeIncreasePct: 0,
      busCapacity: 55,
      targetDayType: 'weekday',
    },
  },
  {
    label: 'Fewer buses',
    desc: 'Only 16 vehicles available across the day',
    patch: {
      name: 'Fewer Buses',
      fleetSize: 16,
      demandMultiplier: 1.0,
      routeDemandMultipliers: { ...DEFAULT_ROUTE_MULTIPLIERS },
      peakSurgeMode: false,
      disabledRouteIds: [],
      breakdownBusIds: [],
      travelTimeIncreasePct: 0,
      busCapacity: 55,
      targetDayType: 'weekday',
    },
  },
  {
    label: 'Route R1 closed',
    desc: 'Detours riders onto neighboring corridors',
    patch: {
      name: 'Route R1 Closed',
      fleetSize: 20,
      demandMultiplier: 1.0,
      routeDemandMultipliers: { ...DEFAULT_ROUTE_MULTIPLIERS },
      peakSurgeMode: false,
      disabledRouteIds: ['R1'],
      breakdownBusIds: [],
      travelTimeIncreasePct: 0,
      busCapacity: 55,
      targetDayType: 'weekday',
    },
  },
];

export const SimulatorScreen: React.FC<SimulatorScreenProps> = ({
  routes,
  buses = [],
  scenario,
  onUpdateScenario,
  comparison,
  pulseguardAlertCount = 0,
  onNavigate,
}) => {
  const breakdownBusIds = scenario.breakdownBusIds ?? [];
  const demandIncreasePct = Math.max(0, Math.round((scenario.demandMultiplier - 1) * 100));
  const travelTimeIncreasePct = Math.max(0, Math.round(scenario.travelTimeIncreasePct ?? 0));

  const toggleRoute = (routeId: string) => {
    const exists = scenario.disabledRouteIds.includes(routeId);
    const next = exists
      ? scenario.disabledRouteIds.filter((id) => id !== routeId)
      : [...scenario.disabledRouteIds, routeId];
    onUpdateScenario({ ...scenario, name: 'Custom Scenario', disabledRouteIds: next });
  };

  const toggleBreakdownBus = (busId: string) => {
    const exists = breakdownBusIds.includes(busId);
    const next = exists
      ? breakdownBusIds.filter((id) => id !== busId)
      : [...breakdownBusIds, busId];
    onUpdateScenario({ ...scenario, name: 'Custom Scenario', breakdownBusIds: next });
  };

  const setRouteDemand = (routeId: string, val: number) => {
    onUpdateScenario({
      ...scenario,
      name: 'Custom Scenario',
      routeDemandMultipliers: { ...DEFAULT_ROUTE_MULTIPLIERS, ...scenario.routeDemandMultipliers, [routeId]: val },
    });
  };

  const chartData = useMemo(
    () => [
      { metric: 'Wait (min)', Current: comparison.baseline.avgWaitMin, Recommended: comparison.optimized.avgWaitMin },
      { metric: 'Bus usage (%)', Current: comparison.baseline.capacityUtilizationPct, Recommended: comparison.optimized.capacityUtilizationPct },
    ],
    [comparison]
  );

  const waitImproved = comparison.optimized.avgWaitMin <= comparison.baseline.avgWaitMin;
  const unmetImproved = comparison.optimized.totalUnmet <= comparison.baseline.totalUnmet;
  const solverStatus = comparison.solverStatus ?? comparison.optimized.solverStatus ?? 'OPTIMAL';
  const solverTone = solverStatus.includes('INFEASIBLE')
    ? 'text-[#B91C1C]'
    : solverStatus === 'OPTIMAL'
      ? 'text-[#15803D]'
      : 'text-[#B45309]';

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div className="space-y-1 max-w-xl">
          <h2 className="font-display text-2xl font-bold text-[#0B1E3D]">What-if simulator</h2>
          <p className="text-sm text-slate-600">
            Adjust fleet size, capacity, demand surges, breakdowns, travel times, or closures to test the OR-Tools plan.
          </p>
        </div>

        <div className="flex gap-2 shrink-0">
          <button
            type="button"
            onClick={() =>
              onUpdateScenario({
                ...DEFAULT_SCENARIO,
                breakdownBusIds: [],
                travelTimeIncreasePct: 0,
              })
            }
            className="fp-btn inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#0B1E3D] bg-white border border-[#CBD5E1] rounded-lg hover:bg-[#F8FAFC]"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Reset</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('network')}
            className="fp-btn px-4 py-2 text-xs font-semibold text-white bg-[#0066CC] rounded-lg hover:bg-[#0052A3] shadow-xs"
          >
            See on map
          </button>
        </div>
      </div>

      {/* Presets strip */}
      <section className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {PRESETS.map((p, idx) => {
          const isActive = scenario.name.toLowerCase() === p.label.toLowerCase();
          return (
            <button
              key={p.label}
              type="button"
              onClick={() => onUpdateScenario({ ...scenario, ...p.patch })}
              className={`fp-card-hover fp-anim-up fp-delay-${idx + 1} text-left px-5 py-4 rounded-xl border ${
                isActive
                  ? 'bg-[#EBF4FF] border-[#93C5FD] shadow-xs'
                  : 'bg-white border-[#E2E8F0] hover:border-[#CBD7E6] shadow-[0_1px_2px_rgba(11,30,61,0.04)]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className={`text-sm font-bold ${isActive ? 'text-[#0052A3]' : 'text-[#0B1E3D]'}`}>
                  {p.label}
                </span>
                {isActive && <span className="w-2 h-2 rounded-full bg-[#0066CC] fp-dot-live shrink-0" />}
              </div>
              <div className="text-xs text-slate-500 mt-1">{p.desc}</div>
            </button>
          );
        })}
      </section>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Controls */}
        <section className="xl:col-span-7 fp-card fp-anim-up fp-delay-3 p-6 space-y-6">
          <div className="space-y-4">
            <div className="space-y-1.5">
              <div className="flex justify-between text-sm">
                <label htmlFor="fleet-s" className="font-semibold text-[#0B1E3D]">Total available buses</label>
                <span className="font-mono tabular-nums font-bold text-[#0B1E3D]">{scenario.fleetSize}</span>
              </div>
              <input
                id="fleet-s"
                type="range"
                min={10}
                max={32}
                value={scenario.fleetSize}
                onChange={(e) => onUpdateScenario({ ...scenario, name: 'Custom', fleetSize: Number(e.target.value) })}
                className="w-full accent-[#0066CC]"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex justify-between text-sm">
                <label htmlFor="cap-s" className="font-semibold text-[#0B1E3D]">Seats per bus (capacity)</label>
                <span className="font-mono tabular-nums font-bold text-[#0B1E3D]">{scenario.busCapacity}</span>
              </div>
              <input
                id="cap-s"
                type="range"
                min={30}
                max={90}
                step={5}
                value={scenario.busCapacity}
                onChange={(e) => onUpdateScenario({ ...scenario, name: 'Custom', busCapacity: Number(e.target.value) })}
                className="w-full accent-[#0B1E3D]"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
              <div className="space-y-1.5">
                <div className="flex justify-between text-xs">
                  <label htmlFor="demand-surge-s" className="font-semibold text-[#0B1E3D]">Global demand increase</label>
                  <span className={`font-mono tabular-nums font-bold ${demandIncreasePct > 0 ? 'text-[#B91C1C]' : 'text-[#0B1E3D]'}`}>
                    +{demandIncreasePct}%
                  </span>
                </div>
                <input
                  id="demand-surge-s"
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={demandIncreasePct}
                  onChange={(e) =>
                    onUpdateScenario({
                      ...scenario,
                      name: 'Custom',
                      demandMultiplier: Number((1 + Number(e.target.value) / 100).toFixed(2)),
                    })
                  }
                  className="w-full accent-[#DC2626]"
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex justify-between text-xs">
                  <label htmlFor="travel-time-s" className="font-semibold text-[#0B1E3D]">Travel-time increase</label>
                  <span className={`font-mono tabular-nums font-bold ${travelTimeIncreasePct > 0 ? 'text-[#B45309]' : 'text-[#0B1E3D]'}`}>
                    +{travelTimeIncreasePct}%
                  </span>
                </div>
                <input
                  id="travel-time-s"
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={travelTimeIncreasePct}
                  onChange={(e) =>
                    onUpdateScenario({
                      ...scenario,
                      name: 'Custom',
                      travelTimeIncreasePct: Number(e.target.value),
                    })
                  }
                  className="w-full accent-[#D97706]"
                />
              </div>
            </div>
          </div>

          <div className="pt-5 border-t border-[#EDF1F7] space-y-3">
            <h3 className="text-sm font-semibold text-[#0B1E3D]">Route demand adjustments</h3>
            {routes.map((r) => {
              const mult = scenario.routeDemandMultipliers?.[r.id] ?? 1.0;
              const pct = Math.round(mult * 100);
              const pctColor =
                pct >= 120 ? 'text-[#B91C1C]' : pct > 105 ? 'text-[#B45309]' : pct < 90 ? 'text-[#15803D]' : 'text-[#0B1E3D]';
              return (
                <div key={r.id} className="grid grid-cols-12 items-center gap-3 text-xs">
                  <div className="col-span-5 font-semibold text-[#0B1E3D] truncate flex items-center gap-2">
                    <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ backgroundColor: r.color }} />
                    <span className="truncate">{r.code} · {r.name}</span>
                  </div>
                  <div className="col-span-5">
                    <input
                      type="range"
                      min={0.5}
                      max={1.8}
                      step={0.05}
                      value={mult}
                      onChange={(e) => setRouteDemand(r.id, Number(e.target.value))}
                      className="w-full accent-[#0066CC]"
                    />
                  </div>
                  <div className={`col-span-2 text-right font-mono tabular-nums font-semibold ${pctColor}`}>{pct}%</div>
                </div>
              );
            })}
          </div>

          <div className="pt-5 border-t border-[#EDF1F7] space-y-2.5">
            <h3 className="text-sm font-semibold text-[#0B1E3D]">Route availability</h3>
            <div className="flex flex-wrap gap-2">
              {routes.map((r) => {
                const off = scenario.disabledRouteIds.includes(r.id);
                return (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => toggleRoute(r.id)}
                    className={`inline-flex items-center gap-2 px-3 py-1.5 text-xs font-semibold rounded-lg border transition-colors ${
                      off
                        ? 'bg-[#FEF2F2]/60 border-[#FECACA] text-[#B91C1C] hover:bg-[#FEF2F2]'
                        : 'bg-white border-[#CBD5E1] text-[#0B1E3D] hover:bg-[#F3F6FA]'
                    }`}
                  >
                    <span className={`w-1.5 h-1.5 rounded-full ${off ? 'bg-[#DC2626]' : 'bg-[#16A34A]'}`} />
                    <span>{r.code}: {off ? 'Closed' : 'Open'}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {buses.length > 0 && (
            <div className="pt-5 border-t border-[#EDF1F7] space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-[#0B1E3D]">Simulate bus breakdowns</h3>
                <span className="text-xs font-mono text-slate-500">
                  {breakdownBusIds.length} offline
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {buses.map((b) => {
                  const offline = breakdownBusIds.includes(b.id);
                  return (
                    <button
                      key={b.id}
                      type="button"
                      onClick={() => toggleBreakdownBus(b.id)}
                      className={`px-2.5 py-1 text-[11px] font-mono font-semibold rounded-md border transition-colors ${
                        offline
                          ? 'bg-[#FEF2F2] border-[#FECACA] text-[#B91C1C]'
                          : 'bg-white border-[#E2E8F0] text-slate-600 hover:bg-[#F8FAFC] hover:text-[#0B1E3D]'
                      }`}
                    >
                      {b.id}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </section>

        {/* Live Result Card */}
        <section className="xl:col-span-5 fp-card p-6 space-y-4">
          <div>
            <h3 className="font-display text-base font-bold text-[#0B1E3D]">Live result</h3>
            <p className="text-xs text-slate-500 mt-0.5">Comparing current plan against OR-Tools recommended allocation</p>
          </div>

          <div className="h-[230px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData} margin={{ top: 4, right: 8, left: -16, bottom: 0 }} barGap={8}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E6ECF4" vertical={false} />
                <XAxis dataKey="metric" tick={{ fill: '#334155', fontSize: 12, fontWeight: 500 }} axisLine={{ stroke: '#CBD5E1' }} tickLine={false} />
                <YAxis tick={{ fill: '#64748B', fontSize: 12 }} axisLine={false} tickLine={false} />
                <Tooltip contentStyle={{ borderRadius: 10, border: '1px solid #CBD5E1', fontSize: 12, boxShadow: '0 6px 18px rgba(11,30,61,0.08)' }} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="Current" fill="#CBD5E1" radius={[5, 5, 0, 0]} maxBarSize={40} />
                <Bar dataKey="Recommended" fill="#0066CC" radius={[5, 5, 0, 0]} maxBarSize={40} />
              </BarChart>
            </ResponsiveContainer>
          </div>

          <div className="divide-y divide-[#EDF1F7] text-xs pt-2">
            <div className="py-2.5 flex justify-between">
              <span className="text-slate-600">Solver status</span>
              <span className={`font-mono tabular-nums font-semibold ${solverTone}`}>{solverStatus}</span>
            </div>
            <div className="py-2.5 flex justify-between">
              <span className="text-slate-600">PulseGuard alerts</span>
              <span className={`font-mono tabular-nums font-semibold ${pulseguardAlertCount > 0 ? 'text-[#B45309]' : 'text-[#15803D]'}`}>
                {pulseguardAlertCount}
              </span>
            </div>
            <div className="py-2.5 flex justify-between">
              <span className="text-slate-600">Total passengers</span>
              <span className="font-mono tabular-nums font-semibold text-[#0B1E3D]">
                {comparison.optimized.totalDemand.toLocaleString()}
              </span>
            </div>
            <div className="py-2.5 flex justify-between">
              <span className="text-slate-600">Waiting time</span>
              <span className="font-mono tabular-nums font-semibold">
                <span className="text-slate-500">{comparison.baseline.avgWaitMin}m → </span>
                <span className={waitImproved ? 'text-[#15803D]' : 'text-[#B91C1C]'}>
                  {comparison.optimized.avgWaitMin}m
                </span>
              </span>
            </div>
            <div className="py-2.5 flex justify-between">
              <span className="text-slate-600">Unable to board</span>
              <span className="font-mono tabular-nums font-semibold">
                <span className="text-slate-500">{comparison.baseline.totalUnmet} → </span>
                <span className={unmetImproved ? 'text-[#15803D]' : 'text-[#B91C1C]'}>
                  {comparison.optimized.totalUnmet}
                </span>
              </span>
            </div>
            <div className="py-2.5 flex justify-between">
              <span className="text-slate-600">Estimated cost</span>
              <span className="font-mono tabular-nums font-semibold text-[#0B1E3D]">
                <span className="text-slate-500">{formatINR(comparison.baseline.totalOperatingCost)} → </span>
                <span>{formatINR(comparison.optimized.totalOperatingCost)}</span>
              </span>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
};
