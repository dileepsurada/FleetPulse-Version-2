import React, { useMemo, useRef, useState } from 'react';
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Download, RotateCcw, Upload } from 'lucide-react';
import { TIME_WINDOWS } from '../data/networkData';
import { buildCsvTemplate, downloadTextFile, parseDemandCsv } from '../lib/csvParser';
import {
  BusRoute,
  CsvImportReport,
  DemandRecord,
  ForecastModelType,
  ForecastOutput,
  TimeWindowId,
} from '../types/transit';

interface ForecastScreenProps {
  routes: BusRoute[];
  records: DemandRecord[];
  forecast: ForecastOutput;
  selectedModel: ForecastModelType;
  onSelectModel: (model: ForecastModelType) => void;
  onUploadRecords: (records: DemandRecord[], report: CsvImportReport) => void;
  onResetSynthetic: () => void;
  importReport: CsvImportReport | null;
}

const MODEL_META: Record<ForecastModelType, { name: string; desc: string }> = {
  baseline: { name: 'Past Average', desc: 'Average of prior weeks' },
  ridge: { name: 'Linear Trend', desc: 'Daily pattern and trend' },
  forest: { name: 'Random Forest', desc: 'Multiple decision trees' },
  gbdt: { name: 'Boosted Trees', desc: 'Iterative error correction' },
};

export const ForecastScreen: React.FC<ForecastScreenProps> = ({
  routes,
  records,
  forecast,
  selectedModel,
  onSelectModel,
  onUploadRecords,
  onResetSynthetic,
  importReport,
}) => {
  const [selectedRoute, setSelectedRoute] = useState<string>('ALL');
  const [selectedWindow, setSelectedWindow] = useState<TimeWindowId | 'ALL'>('ALL');
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [isParsing, setIsParsing] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setIsParsing(true);
    setUploadError(null);
    const { records: parsed, report } = await parseDemandCsv(file);
    setIsParsing(false);
    if (report.error) {
      setUploadError(report.error);
    } else {
      onUploadRecords(parsed, report);
    }
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const chartSeries = useMemo(() => {
    const filtered = forecast.testPredictions.filter(
      (p) =>
        (selectedRoute === 'ALL' || p.routeId === selectedRoute) &&
        (selectedWindow === 'ALL' || p.timeWindow === selectedWindow)
    );
    const byDate = new Map<string, { date: string; Actual: number; Predicted: number }>();
    for (const p of filtered) {
      const cur = byDate.get(p.date) ?? { date: p.date.slice(5), Actual: 0, Predicted: 0 };
      cur.Actual += p.actual ?? 0;
      cur.Predicted += p.predicted;
      byDate.set(p.date, cur);
    }
    return Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
  }, [forecast.testPredictions, selectedRoute, selectedWindow]);

  const heatmapMax = useMemo(() => {
    let maxVal = 1;
    for (const r of routes) {
      for (const tw of TIME_WINDOWS) {
        maxVal = Math.max(maxVal, forecast.futureForecasts[r.id]?.[tw.id] ?? 0);
      }
    }
    return maxVal;
  }, [routes, forecast.futureForecasts]);

  const peakInfo = useMemo(() => {
    let best = { route: routes[0]?.code ?? 'R1', time: 'Morning', value: 0 };
    for (const r of routes) {
      for (const tw of TIME_WINDOWS) {
        const val = forecast.futureForecasts[r.id]?.[tw.id] ?? 0;
        if (val > best.value) best = { route: r.code, time: tw.shortLabel, value: val };
      }
    }
    return best;
  }, [routes, forecast.futureForecasts]);

  // Natural GIS-inspired civic choropleth (calm green-tint -> warm sand -> terracotta -> crimson)
  const getHeatClass = (val: number) => {
    const ratio = val / heatmapMax;
    if (ratio >= 0.8) return 'bg-[#B91C1C] text-white';
    if (ratio >= 0.6) return 'bg-[#EA580C] text-white';
    if (ratio >= 0.4) return 'bg-[#FDE68A] text-[#78350F]';
    if (ratio >= 0.22) return 'bg-[#DCFCE7] text-[#14532D]';
    return 'bg-[#F3F4F6] text-slate-700';
  };

  const models: ForecastModelType[] = ['baseline', 'ridge', 'forest', 'gbdt'];

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div className="space-y-1">
          <h2 className="font-display text-2xl font-bold text-[#0B1E3D]">
            Passenger demand prediction
          </h2>
          <p className="text-sm text-slate-600">
            Highest expected volume is on <span className="font-semibold text-[#0066CC]">{peakInfo.route}</span> during{' '}
            {peakInfo.time} ({peakInfo.value.toLocaleString()} riders).
          </p>
        </div>

        <div className="flex flex-wrap gap-2 shrink-0">
          <input ref={fileInputRef} type="file" accept=".csv,text/csv" onChange={handleFileChange} className="hidden" />
          <button
            type="button"
            onClick={() => onSelectModel(forecast.bestModel)}
            className="px-4 py-2 text-xs font-semibold text-white bg-[#0066CC] rounded-lg hover:bg-[#0052A3] shadow-xs transition-colors"
          >
            Select Best Model
          </button>
          <button
            type="button"
            disabled={isParsing}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#0B1E3D] bg-white border border-[#CBD5E1] rounded-lg hover:bg-[#F8FAFC] transition-colors"
          >
            <Upload className="h-3.5 w-3.5 text-slate-500" />
            <span>{isParsing ? 'Reading...' : 'Upload CSV'}</span>
          </button>
          <button
            type="button"
            onClick={() => downloadTextFile('fleetpulse_sample_data.csv', buildCsvTemplate(records))}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-[#CBD5E1] rounded-lg hover:bg-[#F8FAFC] transition-colors"
          >
            <Download className="h-3.5 w-3.5 text-slate-500" />
            <span>Sample CSV</span>
          </button>
          {importReport && (
            <button
              type="button"
              onClick={() => {
                setUploadError(null);
                onResetSynthetic();
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-2 text-xs font-medium text-slate-600 hover:text-[#0B1E3D]"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Reset data</span>
            </button>
          )}
        </div>
      </div>

      {uploadError && (
        <div className="bg-red-50 border border-red-200 rounded-md px-4 py-2.5 text-xs text-red-800">{uploadError}</div>
      )}
      {importReport && !uploadError && (
        <div className="bg-white border border-[#E2E8F0] rounded-xl px-4 py-2.5 text-xs text-slate-700 shadow-[0_1px_2px_rgba(11,30,61,0.04)]">
          Loaded <strong className="text-[#0B1E3D]">{importReport.fileName}</strong> · {importReport.validRows} records ({importReport.dateRange})
        </div>
      )}

      {/* Clean Model Comparison Strip */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {models.map((mKey, idx) => {
          const m = forecast.metricsByModel[mKey];
          const isSelected = selectedModel === mKey;
          const isBest = forecast.bestModel === mKey;
          return (
            <button
              key={mKey}
              type="button"
              onClick={() => onSelectModel(mKey)}
              className={`fp-card-hover fp-anim-up fp-delay-${idx + 1} text-left rounded-xl p-5 border ${
                isSelected
                  ? 'bg-[#EBF4FF] border-[#93C5FD] shadow-xs'
                  : 'bg-white border-[#E2E8F0] hover:border-[#CBD7E6] shadow-[0_1px_2px_rgba(11,30,61,0.04)]'
              }`}
            >
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className={`font-bold ${isSelected ? 'text-[#0052A3]' : 'text-[#0B1E3D]'}`}>
                  {MODEL_META[mKey].name}
                </span>
                {isBest && <span className="text-[11px] font-semibold text-[#15803D]">Lowest error</span>}
              </div>
              <div className="text-xs text-slate-500 mt-0.5">{MODEL_META[mKey].desc}</div>
              <div className="mt-3 font-mono tabular-nums text-xl font-bold text-[#0B1E3D]">
                ±{m.mae}{' '}
                <span className="text-xs font-sans font-normal text-slate-500">avg error</span>
              </div>
            </button>
          );
        })}
      </section>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-stretch">
        <section className="xl:col-span-5 fp-card fp-card-hover fp-anim-up fp-delay-3 p-6 space-y-4">
          <div>
            <h3 className="font-display text-base font-bold text-[#0B1E3D]">
              Expected demand by route &amp; time
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">Green = low · Yellow = moderate · Orange/Red = peak</p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs border-separate border-spacing-1">
              <thead>
                <tr className="text-slate-500 font-medium">
                  <th className="text-left pb-1">Route</th>
                  {TIME_WINDOWS.map((tw) => (
                    <th key={tw.id} className="text-center pb-1">
                      {tw.shortLabel}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {routes.map((route) => (
                  <tr key={route.id}>
                    <td className="pr-2 font-semibold text-[#0B1E3D] whitespace-nowrap">
                      <span className="inline-flex items-center gap-1.5">
                        <span className="w-2 h-2 rounded-sm shrink-0" style={{ backgroundColor: route.color }} />
                        <span>{route.code}</span>
                      </span>
                    </td>
                    {TIME_WINDOWS.map((tw) => {
                      const val = forecast.futureForecasts[route.id]?.[tw.id] ?? 0;
                      return (
                        <td
                          key={tw.id}
                          className={`rounded-sm py-3 px-2 text-center font-mono tabular-nums font-medium transition-transform duration-150 hover:scale-[1.04] ${getHeatClass(val)}`}
                        >
                          {val.toLocaleString()}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="xl:col-span-7 fp-card fp-card-hover fp-anim-up fp-delay-4 p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h3 className="font-display text-base font-bold text-[#0B1E3D]">
                Predicted vs actual ridership
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">Held-out recent days</p>
            </div>
            <div className="flex gap-2">
              <select
                value={selectedRoute}
                onChange={(e) => setSelectedRoute(e.target.value)}
                aria-label="Choose route"
                className="text-xs border border-[#CDD3DC] rounded-md px-2.5 py-1.5 bg-white text-slate-700"
              >
                <option value="ALL">All routes</option>
                {routes.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.code}
                  </option>
                ))}
              </select>
              <select
                value={selectedWindow}
                onChange={(e) => setSelectedWindow(e.target.value as TimeWindowId | 'ALL')}
                aria-label="Choose time period"
                className="text-xs border border-[#CDD3DC] rounded-md px-2.5 py-1.5 bg-white text-slate-700"
              >
                <option value="ALL">All times</option>
                {TIME_WINDOWS.map((tw) => (
                  <option key={tw.id} value={tw.id}>
                    {tw.shortLabel}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="h-[260px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={chartSeries} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E5E7EB" vertical={false} />
                <XAxis dataKey="date" tick={{ fill: '#475569', fontSize: 12 }} axisLine={{ stroke: '#CBD5E1' }} tickLine={false} />
                <YAxis tick={{ fill: '#64748B', fontSize: 12 }} axisLine={false} tickLine={false} />
                <Tooltip contentStyle={{ borderRadius: 6, border: '1px solid #D5DAE2', fontSize: 12 }} />
                <Legend wrapperStyle={{ fontSize: 12, paddingTop: 10 }} />
                <Line type="monotone" dataKey="Actual" stroke="#0B1E3D" strokeWidth={2.5} dot={{ r: 2.5 }} />
                <Line type="monotone" dataKey="Predicted" stroke="#0066CC" strokeWidth={2.5} strokeDasharray="5 3" dot={{ r: 2 }} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </section>
      </div>
    </div>
  );
};
