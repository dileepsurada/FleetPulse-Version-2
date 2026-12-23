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
import {
  Database,
  Download,
  ExternalLink,
  RefreshCw,
  RotateCcw,
  Upload,
} from 'lucide-react';
import { TIME_WINDOWS } from '../data/networkData';
import { downloadTextFile } from '../lib/csvParser';
import {
  BusRoute,
  CsvImportReport,
  DatasetSummaryResponse,
  ForecastModelType,
  ForecastOutput,
  TimeWindowId,
} from '../types/transit';

interface ForecastScreenProps {
  routes: BusRoute[];
  forecast: ForecastOutput;
  selectedModel: ForecastModelType;
  onSelectModel: (model: ForecastModelType) => void;
  onUploadCsvFile: (file: File) => Promise<void>;
  onImportGtfsFile: (file: File) => Promise<void>;
  onResetSynthetic: () => Promise<void>;
  onRetrainModels: () => Promise<void>;
  importReport: CsvImportReport | null;
  datasetSummary: DatasetSummaryResponse | null;
  isUploading?: boolean;
  isImportingGtfs?: boolean;
  isRetraining?: boolean;
}

const MODEL_META: Record<ForecastModelType, { name: string; desc: string }> = {
  baseline: { name: 'Historical Avg', desc: 'Route, day & slot mean' },
  ridge: { name: 'Linear Regression', desc: 'Regularized trend & cycle' },
  forest: { name: 'Random Forest', desc: 'Ensemble decision trees' },
  gbdt: { name: 'Boosted Trees', desc: 'Sequential error correction' },
};

function safeExternalUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (trimmed.startsWith('https://') || trimmed.startsWith('http://')) {
    return trimmed;
  }
  return null;
}

export const ForecastScreen: React.FC<ForecastScreenProps> = ({
  routes,
  forecast,
  selectedModel,
  onSelectModel,
  onUploadCsvFile,
  onImportGtfsFile,
  onResetSynthetic,
  onRetrainModels,
  importReport,
  datasetSummary,
  isUploading = false,
  isImportingGtfs = false,
  isRetraining = false,
}) => {
  const [selectedRoute, setSelectedRoute] = useState<string>('ALL');
  const [selectedWindow, setSelectedWindow] = useState<TimeWindowId | 'ALL'>('ALL');
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const gtfsInputRef = useRef<HTMLInputElement>(null);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadError(null);
    try {
      await onUploadCsvFile(file);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Failed to upload CSV file.');
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleGtfsChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadError(null);
    try {
      await onImportGtfsFile(file);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Failed to import GTFS ZIP archive.');
    } finally {
      if (gtfsInputRef.current) gtfsInputRef.current.value = '';
    }
  };

  const handleDownloadSampleCsv = () => {
    const header = 'date,route_id,time_window,passenger_count,holiday_status,weather,available_buses,bus_capacity';
    const sampleRows = forecast.testPredictions.slice(0, 80).map((p) =>
      [
        p.date,
        p.routeId,
        p.timeWindow,
        p.actual ?? p.predicted,
        0,
        'clear',
        20,
        55,
      ].join(',')
    );
    const body =
      sampleRows.length > 0
        ? sampleRows.join('\n')
        : routes
            .flatMap((r) =>
              TIME_WINDOWS.map((tw) =>
                [
                  forecast.targetDateLabel,
                  r.id,
                  tw.id,
                  forecast.futureForecasts[r.id]?.[tw.id] ?? 200,
                  0,
                  'clear',
                  20,
                  55,
                ].join(',')
              )
            )
            .join('\n');
    downloadTextFile('fleetpulse_sample_data.csv', `${header}\n${body}`);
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

  const getHeatClass = (val: number) => {
    const ratio = val / heatmapMax;
    if (ratio >= 0.8) return 'bg-[#B91C1C] text-white';
    if (ratio >= 0.6) return 'bg-[#EA580C] text-white';
    if (ratio >= 0.4) return 'bg-[#FDE68A] text-[#78350F]';
    if (ratio >= 0.22) return 'bg-[#DCFCE7] text-[#14532D]';
    return 'bg-[#F3F4F6] text-slate-700';
  };

  const models: ForecastModelType[] = ['baseline', 'ridge', 'forest', 'gbdt'];
  const activeSource = datasetSummary?.sources.find((s) => s.isActive);
  const referenceSources = datasetSummary?.sources.filter((s) => !s.isActive) ?? [];
  const splits = forecast.splits;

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
          <input ref={gtfsInputRef} type="file" accept=".zip,application/zip" onChange={handleGtfsChange} className="hidden" />
          <button
            type="button"
            onClick={() => onSelectModel(forecast.bestModel)}
            className="px-4 py-2 text-xs font-semibold text-white bg-[#0066CC] rounded-lg hover:bg-[#0052A3] shadow-xs transition-colors"
          >
            Select Best Model
          </button>
          <button
            type="button"
            disabled={isRetraining}
            onClick={() => void onRetrainModels()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#0052A3] bg-[#EBF4FF] border border-[#BFDBFE] rounded-lg hover:bg-[#DBEAFE] disabled:opacity-60 transition-colors"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isRetraining ? 'animate-spin' : ''}`} />
            <span>{isRetraining ? 'Training...' : 'Retrain Models'}</span>
          </button>
          <button
            type="button"
            disabled={isUploading}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#0B1E3D] bg-white border border-[#CBD5E1] rounded-lg hover:bg-[#F8FAFC] disabled:opacity-60 transition-colors"
          >
            <Upload className="h-3.5 w-3.5 text-slate-500" />
            <span>{isUploading ? 'Uploading...' : 'Upload CSV'}</span>
          </button>
          <button
            type="button"
            disabled={isImportingGtfs}
            onClick={() => gtfsInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-[#CBD5E1] rounded-lg hover:bg-[#F8FAFC] disabled:opacity-60 transition-colors"
          >
            <Database className="h-3.5 w-3.5 text-slate-500" />
            <span>{isImportingGtfs ? 'Importing...' : 'Import GTFS'}</span>
          </button>
          <button
            type="button"
            onClick={handleDownloadSampleCsv}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-[#CBD5E1] rounded-lg hover:bg-[#F8FAFC] transition-colors"
          >
            <Download className="h-3.5 w-3.5 text-slate-500" />
            <span>Sample CSV</span>
          </button>
          {(importReport || (activeSource && activeSource.isRealData)) && (
            <button
              type="button"
              onClick={() => {
                setUploadError(null);
                void onResetSynthetic();
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-2 text-xs font-medium text-slate-600 hover:text-[#0B1E3D]"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Reset synthetic</span>
            </button>
          )}
        </div>
      </div>

      {uploadError && (
        <div className="bg-red-50 border border-red-200 rounded-md px-4 py-2.5 text-xs text-red-800">{uploadError}</div>
      )}
      {importReport && !uploadError && (
        <div className="bg-white border border-[#E2E8F0] rounded-xl px-4 py-2.5 text-xs text-slate-700 shadow-[0_1px_2px_rgba(11,30,61,0.04)] space-y-1">
          <div>
            Loaded <strong className="text-[#0B1E3D]">{importReport.fileName}</strong> · {importReport.validRows.toLocaleString()} rows ({importReport.dateRange})
            {importReport.skippedRows > 0 && (
              <span className="ml-1.5 text-slate-500">· {importReport.skippedRows} skipped</span>
            )}
          </div>
          {importReport.warnings.length > 0 && (
            <ul className="list-disc pl-4 space-y-0.5 text-[11px] text-amber-800">
              {importReport.warnings.map((w, idx) => (
                <li key={idx}>{w}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* Model Comparison Strip with Actual Measured MAE, RMSE, R², Val RMSE */}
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
                {isBest && <span className="text-[11px] font-semibold text-[#15803D]">Best (val)</span>}
              </div>
              <div className="text-xs text-slate-500 mt-0.5">{MODEL_META[mKey].desc}</div>
              <div className="mt-3 font-mono tabular-nums text-xl font-bold text-[#0B1E3D]">
                ±{m.mae.toFixed(1)}{' '}
                <span className="text-xs font-sans font-normal text-slate-500">test MAE</span>
              </div>
              <div className="mt-2.5 pt-2.5 border-t border-[#E2E8F0]/80 grid grid-cols-3 gap-1 text-[11px] font-mono tabular-nums">
                <div>
                  <div className="text-[10px] font-sans text-slate-400">RMSE</div>
                  <div className="font-semibold text-[#0B1E3D]">{m.rmse.toFixed(1)}</div>
                </div>
                <div>
                  <div className="text-[10px] font-sans text-slate-400">R²</div>
                  <div className="font-semibold text-[#0B1E3D]">
                    {m.r2 !== undefined ? m.r2.toFixed(3) : '—'}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] font-sans text-slate-400">Val RMSE</div>
                  <div className="font-semibold text-slate-600">
                    {m.valRmse !== undefined ? m.valRmse.toFixed(1) : '—'}
                  </div>
                </div>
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
              <p className="text-xs text-slate-500 mt-0.5">
                Held-out test split{splits ? ` (${splits.testPeriod})` : ''}
              </p>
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
            {chartSeries.length === 0 ? (
              <div className="h-full flex items-center justify-center rounded-lg border border-dashed border-[#CBD5E1] text-xs text-slate-500">
                No held-out test records match the selected route and window.
              </div>
            ) : (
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
            )}
          </div>
        </section>
      </div>

      {/* Data Transparency & Provenance */}
      {datasetSummary && (
        <section className="fp-card fp-anim-up fp-delay-5 p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-[#EDF1F7] pb-3">
            <div>
              <h3 className="font-display text-base font-bold text-[#0B1E3D]">
                Data transparency &amp; model provenance
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Active dataset classification, chronological 70/15/15 split, and cataloged public transit sources.
              </p>
            </div>
            <span className="text-xs font-mono text-slate-600">
              {datasetSummary.databaseBackend.toUpperCase()} · {datasetSummary.totalDemandRecords.toLocaleString()} demand rows
            </span>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {/* Active Dataset Card */}
            <div className="rounded-xl border border-[#E2E8F0] bg-[#FAFCFF] p-4 space-y-2.5">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Active demand dataset</div>
                  <div className="text-sm font-bold text-[#0B1E3D] mt-0.5">
                    {activeSource?.name ?? 'Active Demand Records'}
                  </div>
                </div>
                <span
                  className={`text-[11px] font-semibold shrink-0 ${
                    activeSource?.isRealData ? 'text-[#15803D]' : 'text-[#B45309]'
                  }`}
                >
                  {activeSource?.isRealData ? 'Uploaded Real Data' : 'Synthetic (Labeled)'}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs text-slate-600">
                <div>
                  <span className="text-slate-400">Records: </span>
                  <span className="font-mono text-[#0B1E3D] font-medium">
                    {(activeSource?.recordCount ?? datasetSummary.totalDemandRecords).toLocaleString()}
                  </span>
                </div>
                <div>
                  <span className="text-slate-400">Routes: </span>
                  <span className="font-mono text-[#0B1E3D] font-medium">
                    {activeSource?.routeCount ?? datasetSummary.totalRoutes}
                  </span>
                </div>
                <div className="col-span-2">
                  <span className="text-slate-400">Date range: </span>
                  <span className="font-mono text-[#0B1E3D]">
                    {activeSource?.dateRangeStart ?? '—'} to {activeSource?.dateRangeEnd ?? '—'}
                  </span>
                </div>
                <div className="col-span-2">
                  <span className="text-slate-400">License / scope: </span>
                  <span className="text-slate-700">
                    {activeSource?.license ?? 'Internal'} · {activeSource?.cityScope ?? 'Visakhapatnam'}
                  </span>
                </div>
              </div>
              {activeSource?.limitations && (
                <p className="text-[11px] text-slate-500 leading-relaxed pt-1 border-t border-[#E6ECF4]">
                  {activeSource.limitations}
                </p>
              )}
            </div>

            {/* Chronological ML Split Card */}
            <div className="rounded-xl border border-[#E2E8F0] bg-[#FAFCFF] p-4 space-y-2.5">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Chronological evaluation split
              </div>
              <div className="text-sm font-bold text-[#0B1E3D]">
                Selected best: {MODEL_META[forecast.bestModel].name}
              </div>
              <div className="space-y-1.5 text-xs">
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500">Train (70%)</span>
                  <span className="font-mono text-[#0B1E3D]">
                    {splits?.trainPeriod ?? datasetSummary.mlTransparency.trainPeriod} ({splits?.trainSamples ?? datasetSummary.mlTransparency.trainSamples})
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500">Validation (15%)</span>
                  <span className="font-mono text-[#0B1E3D]">
                    {splits?.valPeriod ?? datasetSummary.mlTransparency.valPeriod} ({splits?.valSamples ?? datasetSummary.mlTransparency.valSamples})
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500">Held-out Test (15%)</span>
                  <span className="font-mono text-[#0B1E3D]">
                    {splits?.testPeriod ?? datasetSummary.mlTransparency.testPeriod} ({splits?.testSamples ?? datasetSummary.mlTransparency.testSamples})
                  </span>
                </div>
              </div>
              <p className="text-[11px] text-slate-500 leading-relaxed pt-1 border-t border-[#E6ECF4]">
                {forecast.selectionCriterion ?? datasetSummary.mlTransparency.selectionCriterion}
              </p>
            </div>
          </div>

          {referenceSources.length > 0 && (
            <div className="space-y-2.5">
              <div className="text-xs font-semibold text-[#0B1E3D]">
                Cataloged public research &amp; GTFS datasets
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-[#E2E8F0] text-slate-500 text-left">
                      <th className="py-2 pr-4 font-semibold">Dataset</th>
                      <th className="py-2 pr-4 font-semibold">Scope</th>
                      <th className="py-2 pr-4 font-semibold">Demand data</th>
                      <th className="py-2 pr-4 font-semibold">License</th>
                      <th className="py-2 pr-4 font-semibold">Status</th>
                      <th className="py-2 font-semibold text-right">Source</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EDF1F7]">
                    {referenceSources.map((src) => {
                      const href = safeExternalUrl(src.sourceUrl);
                      return (
                        <tr key={src.key} className="hover:bg-[#F8FAFD]">
                          <td className="py-2.5 pr-4">
                            <div className="font-semibold text-[#0B1E3D]">{src.name}</div>
                            <div className="text-[11px] text-slate-500 max-w-md">{src.limitations}</div>
                          </td>
                          <td className="py-2.5 pr-4 text-slate-600 whitespace-nowrap">{src.cityScope}</td>
                          <td className="py-2.5 pr-4 text-slate-600 whitespace-nowrap">
                            {src.hasPassengerDemand ? 'Yes (external city)' : 'Schedules only'}
                          </td>
                          <td className="py-2.5 pr-4 text-slate-600 whitespace-nowrap">{src.license}</td>
                          <td className="py-2.5 pr-4 whitespace-nowrap">
                            <span className={`font-semibold ${src.isDownloaded ? 'text-[#15803D]' : 'text-slate-500'}`}>
                              {src.isDownloaded ? 'Downloaded' : 'Cataloged · Not downloaded'}
                            </span>
                          </td>
                          <td className="py-2.5 text-right whitespace-nowrap">
                            {href ? (
                              <a
                                href={href}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-[#0066CC] hover:underline font-medium"
                              >
                                <span>Link</span>
                                <ExternalLink className="h-3 w-3" />
                              </a>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
};
