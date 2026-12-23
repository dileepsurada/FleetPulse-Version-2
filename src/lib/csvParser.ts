import Papa from 'papaparse';
import { BUS_ROUTES, TIME_WINDOWS } from '../data/networkData';
import { CsvImportReport, DemandRecord, TimeWindowId } from '../types/transit';

const VALID_WINDOWS = new Set<string>(TIME_WINDOWS.map((t) => t.id));

function normalizeWindow(raw: string): TimeWindowId | null {
  const s = String(raw || '').trim().toLowerCase();
  if (VALID_WINDOWS.has(s)) return s as TimeWindowId;
  if (s.includes('morn') || s.includes('am') || s.includes('06')) return 'morning';
  if (s.includes('aft') || s.includes('mid') || s.includes('10') || s.includes('12')) return 'afternoon';
  if (s.includes('eve') || s.includes('pm') || s.includes('16') || s.includes('17')) return 'evening';
  if (s.includes('nig') || s.includes('late') || s.includes('20')) return 'night';
  return null;
}

function normalizeRoute(raw: string): string | null {
  const s = String(raw || '').trim().toUpperCase();
  if (BUS_ROUTES.some((r) => r.id === s || r.code === s)) return s;
  const digit = s.match(/(\d)/);
  if (digit) {
    const candidate = `R${digit[1]}`;
    if (BUS_ROUTES.some((r) => r.id === candidate)) return candidate;
  }
  return null;
}

function parseField(row: Record<string, string>, candidates: string[]): string {
  const keys = Object.keys(row);
  for (const c of candidates) {
    const match = keys.find((k) => k.trim().toLowerCase().replace(/[^a-z0-9]/g, '') === c);
    if (match && row[match] !== undefined) return String(row[match]);
  }
  return '';
}

export function parseDemandCsv(
  file: File
): Promise<{ records: DemandRecord[]; report: CsvImportReport }> {
  return new Promise((resolve) => {
    Papa.parse<Record<string, string>>(file, {
      header: true,
      skipEmptyLines: true,
      complete: (results) => {
        const rows = results.data ?? [];
        if (rows.length === 0) {
          resolve({
            records: [],
            report: {
              fileName: file.name,
              totalRows: 0,
              validRows: 0,
              skippedRows: 0,
              uniqueRoutes: [],
              dateRange: 'None',
              warnings: [],
              error: 'The CSV file contains no data rows.',
            },
          });
          return;
        }

        const parsed: Array<{
          date: string;
          routeId: string;
          timeWindow: TimeWindowId;
          stopId?: string;
          passengerCount: number;
          dayOfWeek: number;
          isWeekend: boolean;
        }> = [];
        let skipped = 0;
        const warnings: string[] = [];

        for (const row of rows) {
          const rawDate = parseField(row, ['date', 'traveldate', 'day']).trim();
          const rawRoute = parseField(row, ['routeid', 'route', 'routecode', 'line']);
          const rawWindow = parseField(row, ['timewindow', 'window', 'period', 'time']);
          const rawCount = parseField(row, ['passengercount', 'passengers', 'demand', 'count', 'ridership']);
          const rawStop = parseField(row, ['stopid', 'stop']).trim();

          const dt = new Date(rawDate);
          const routeId = normalizeRoute(rawRoute);
          const timeWindow = normalizeWindow(rawWindow);
          const count = Number(String(rawCount).replace(/,/g, '').trim());

          if (Number.isNaN(dt.getTime()) || !routeId || !timeWindow || Number.isNaN(count) || count < 0) {
            skipped++;
            continue;
          }

          const isoDate = dt.toISOString().slice(0, 10);
          const dayOfWeek = dt.getUTCDay();
          parsed.push({
            date: isoDate,
            routeId,
            timeWindow,
            stopId: rawStop || undefined,
            passengerCount: Math.round(count),
            dayOfWeek,
            isWeekend: dayOfWeek === 0 || dayOfWeek === 6,
          });
        }

        if (parsed.length === 0) {
          resolve({
            records: [],
            report: {
              fileName: file.name,
              totalRows: rows.length,
              validRows: 0,
              skippedRows: skipped,
              uniqueRoutes: [],
              dateRange: 'None',
              warnings: [],
              error: 'No valid records found. Required columns: Date, Route ID (R1–R5), Time Window (morning/afternoon/evening/night), Passenger Count.',
            },
          });
          return;
        }

        // Aggregate multiple stop-level rows on the same date/route/window
        const aggMap = new Map<string, { date: string; routeId: string; timeWindow: TimeWindowId; count: number; dayOfWeek: number; isWeekend: boolean }>();
        for (const item of parsed) {
          const key = `${item.date}|${item.routeId}|${item.timeWindow}`;
          const existing = aggMap.get(key);
          if (existing) {
            existing.count += item.passengerCount;
          } else {
            aggMap.set(key, {
              date: item.date,
              routeId: item.routeId,
              timeWindow: item.timeWindow,
              count: item.passengerCount,
              dayOfWeek: item.dayOfWeek,
              isWeekend: item.isWeekend,
            });
          }
        }

        const uniqueDates = Array.from(new Set(Array.from(aggMap.values()).map((a) => a.date))).sort();
        const cutoffIdx = Math.max(1, Math.floor(uniqueDates.length * 0.75));
        const cutoffDate = uniqueDates[cutoffIdx - 1];

        const records: DemandRecord[] = Array.from(aggMap.values()).map((a) => ({
          date: a.date,
          routeId: a.routeId,
          timeWindow: a.timeWindow,
          passengerCount: a.count,
          dayOfWeek: a.dayOfWeek,
          isWeekend: a.isWeekend,
          split: uniqueDates.length > 1 && a.date > cutoffDate ? 'test' : 'train',
          source: 'csv',
        }));

        if (skipped > 0) {
          warnings.push(`${skipped} row${skipped === 1 ? '' : 's'} skipped due to unrecognized route ID, date, window, or passenger count.`);
        }
        if (uniqueDates.length < 4) {
          warnings.push('Dataset spans fewer than 4 unique dates; forecast accuracy metrics will be less reliable.');
        }

        const uniqueRoutes = Array.from(new Set(records.map((r) => r.routeId))).sort();
        resolve({
          records,
          report: {
            fileName: file.name,
            totalRows: rows.length,
            validRows: records.length,
            skippedRows: skipped,
            uniqueRoutes,
            dateRange: `${uniqueDates[0]} to ${uniqueDates[uniqueDates.length - 1]}`,
            warnings,
          },
        });
      },
      error: (err) => {
        resolve({
          records: [],
          report: {
            fileName: file.name,
            totalRows: 0,
            validRows: 0,
            skippedRows: 0,
            uniqueRoutes: [],
            dateRange: 'None',
            warnings: [],
            error: `Failed to parse CSV: ${err.message}`,
          },
        });
      },
    });
  });
}

export function buildCsvTemplate(records: DemandRecord[]): string {
  const header = 'Date,Route ID,Time Window,Passenger Count\n';
  const body = records
    .slice(0, 120)
    .map((r) => `${r.date},${r.routeId},${r.timeWindow},${r.passengerCount}`)
    .join('\n');
  return header + body;
}

export function downloadTextFile(filename: string, content: string, mime = 'text/csv;charset=utf-8;') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
