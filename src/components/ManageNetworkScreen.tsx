import React, { useMemo, useState } from 'react';
import {
  AdvancedMarker,
  APIProvider,
  Map as GoogleMap,
} from '@vis.gl/react-google-maps';
import {
  ArrowDown,
  ArrowUp,
  Map as MapIcon,
  MapPin,
  Pencil,
  Plus,
  RotateCcw,
  Route as RouteIcon,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import {
  buildCorridorLabel,
  estimateRouteDistanceKm,
  getRoutesForStop,
} from '../data/networkData';
import { BusRoute, BusStop, ScreenId } from '../types/transit';

const GOOGLE_MAPS_API_KEY =
  (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_GOOGLE_MAPS_API_KEY ?? '';
const VIZAG_CENTER: google.maps.LatLngLiteral = { lat: 17.735, lng: 83.29 };

const ROUTE_COLORS = [
  '#2563EB', // Cobalt Blue
  '#0D9488', // Deep Teal
  '#EA580C', // Burnt Orange
  '#7C3AED', // Deep Violet
  '#0891B2', // Cyan-Teal
  '#DB2777', // Magenta
  '#16A34A', // Emerald
  '#B45309', // Amber
];

interface ManageNetworkScreenProps {
  stops: BusStop[];
  routes: BusRoute[];
  onSaveStop: (stop: BusStop, isNew: boolean) => void;
  onDeleteStop: (stopId: string) => void;
  onSaveRoute: (route: BusRoute, isNew: boolean) => void;
  onDeleteRoute: (routeId: string) => void;
  onResetDefaults: () => void;
  onNavigate: (screen: ScreenId) => void;
}

type EditorTab = 'routes' | 'stops';

function nextStopId(stops: BusStop[]): string {
  let max = 0;
  for (const s of stops) {
    const m = s.id.match(/^S(\d+)$/i);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `S${String(max + 1).padStart(2, '0')}`;
}

function nextRouteId(routes: BusRoute[]): string {
  let max = 0;
  for (const r of routes) {
    const m = r.id.match(/^R(\d+)$/i);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `R${max + 1}`;
}

export const ManageNetworkScreen: React.FC<ManageNetworkScreenProps> = ({
  stops,
  routes,
  onSaveStop,
  onDeleteStop,
  onSaveRoute,
  onDeleteRoute,
  onResetDefaults,
  onNavigate,
}) => {
  const [activeTab, setActiveTab] = useState<EditorTab>('routes');
  const [searchStop, setSearchStop] = useState('');
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);

  // Stop editor state
  const [editingStopId, setEditingStopId] = useState<string | null>(null);
  const [isNewStop, setIsNewStop] = useState(false);
  const [stopDraft, setStopDraft] = useState<BusStop>({
    id: 'S25',
    name: '',
    zone: 'Central',
    lat: 17.735,
    lng: 83.29,
    isHub: false,
  });

  // Route editor state
  const [editingRouteId, setEditingRouteId] = useState<string | null>(null);
  const [isNewRoute, setIsNewRoute] = useState(false);
  const [routeDraft, setRouteDraft] = useState<BusRoute>({
    id: 'R6',
    code: 'R6',
    name: '',
    corridor: '',
    color: ROUTE_COLORS[5],
    stopIds: [],
    distanceKm: 15,
    travelDurationMin: 25,
    roundTripDurationMin: 52,
    minBuses: 2,
    baselineBuses: 3,
    importance: 'Medium',
    repositioningMin: 12,
    description: '',
  });
  const [addStopChoice, setAddStopChoice] = useState<string>('');

  const stopLookup = useMemo(() => {
    const map: Record<string, BusStop> = {};
    stops.forEach((s) => {
      map[s.id] = s;
    });
    return map;
  }, [stops]);

  const uniqueZones = useMemo(() => {
    return Array.from(new Set(stops.map((s) => s.zone).filter(Boolean))).sort();
  }, [stops]);

  const hubCount = useMemo(() => stops.filter((s) => s.isHub).length, [stops]);

  const filteredStops = useMemo(() => {
    const q = searchStop.trim().toLowerCase();
    if (!q) return stops;
    return stops.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.zone.toLowerCase().includes(q) ||
        s.id.toLowerCase().includes(q)
    );
  }, [stops, searchStop]);

  const flash = (kind: 'ok' | 'error', text: string) => {
    setFeedback({ kind, text });
  };

  // --- Route Editor Helpers ---
  const startNewRoute = () => {
    const id = nextRouteId(routes);
    const defaultStops = stops.slice(0, 2).map((s) => s.id);
    const estKm = estimateRouteDistanceKm(defaultStops, stops);
    const estMin = Math.max(12, Math.round(estKm * 1.4));
    setIsNewRoute(true);
    setEditingRouteId(id);
    setRouteDraft({
      id,
      code: id,
      name: '',
      corridor: buildCorridorLabel(defaultStops, stops),
      color: ROUTE_COLORS[routes.length % ROUTE_COLORS.length],
      stopIds: defaultStops,
      distanceKm: estKm,
      travelDurationMin: estMin,
      roundTripDurationMin: estMin * 2 + 4,
      minBuses: 2,
      baselineBuses: 3,
      importance: 'Medium',
      repositioningMin: 12,
      description: '',
    });
    setAddStopChoice(stops.find((s) => !defaultStops.includes(s.id))?.id ?? '');
    setFeedback(null);
  };

  const startEditRoute = (route: BusRoute) => {
    setIsNewRoute(false);
    setEditingRouteId(route.id);
    setRouteDraft({ ...route, stopIds: [...route.stopIds] });
    setAddStopChoice(stops.find((s) => !route.stopIds.includes(s.id))?.id ?? '');
    setFeedback(null);
  };

  const addStopToDraft = () => {
    if (!addStopChoice || routeDraft.stopIds.includes(addStopChoice)) return;
    const nextIds = [...routeDraft.stopIds, addStopChoice];
    setRouteDraft((prev) => ({
      ...prev,
      stopIds: nextIds,
      corridor: buildCorridorLabel(nextIds, stops),
    }));
    const nextAvailable = stops.find((s) => !nextIds.includes(s.id));
    setAddStopChoice(nextAvailable?.id ?? '');
  };

  const moveStopInDraft = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= routeDraft.stopIds.length) return;
    const copy = [...routeDraft.stopIds];
    const tmp = copy[idx];
    copy[idx] = copy[target];
    copy[target] = tmp;
    setRouteDraft((prev) => ({
      ...prev,
      stopIds: copy,
      corridor: buildCorridorLabel(copy, stops),
    }));
  };

  const removeStopFromDraft = (idx: number) => {
    const copy = routeDraft.stopIds.filter((_, i) => i !== idx);
    setRouteDraft((prev) => ({
      ...prev,
      stopIds: copy,
      corridor: buildCorridorLabel(copy, stops),
    }));
  };

  const autoEstimateDraft = () => {
    if (routeDraft.stopIds.length < 2) {
      flash('error', 'Select at least 2 stops before estimating distance.');
      return;
    }
    const estKm = estimateRouteDistanceKm(routeDraft.stopIds, stops);
    const estOneWay = Math.max(10, Math.round(estKm * 1.45));
    setRouteDraft((prev) => ({
      ...prev,
      distanceKm: estKm,
      travelDurationMin: estOneWay,
      roundTripDurationMin: estOneWay * 2 + 4,
    }));
    flash('ok', `Estimated ${estKm} km one-way and ${estOneWay} min travel time from stop coordinates.`);
  };

  const handleSubmitRoute = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanCode = routeDraft.code.trim().toUpperCase();
    const cleanName = routeDraft.name.trim();
    if (!cleanCode) {
      flash('error', 'Enter a short route code (for example, R6).');
      return;
    }
    if (!cleanName) {
      flash('error', 'Enter a route name (for example, Yendada–RTC Express).');
      return;
    }
    if (routeDraft.stopIds.length < 2) {
      flash('error', 'A bus route needs at least 2 stops.');
      return;
    }
    if (isNewRoute && routes.some((r) => r.code.toUpperCase() === cleanCode)) {
      flash('error', `Route code "${cleanCode}" already exists. Choose a different code.`);
      return;
    }

    const saved: BusRoute = {
      ...routeDraft,
      code: cleanCode,
      name: cleanName,
      corridor: buildCorridorLabel(routeDraft.stopIds, stops),
      distanceKm: Math.max(1, Number(routeDraft.distanceKm) || 1),
      travelDurationMin: Math.max(5, Math.round(Number(routeDraft.travelDurationMin) || 15)),
      roundTripDurationMin: Math.max(12, Math.round(Number(routeDraft.roundTripDurationMin) || 30)),
      minBuses: Math.max(1, Math.round(Number(routeDraft.minBuses) || 1)),
      baselineBuses: Math.max(1, Math.round(Number(routeDraft.baselineBuses) || 1)),
      repositioningMin: Math.max(5, Math.round(Number(routeDraft.repositioningMin) || 12)),
      description:
        routeDraft.description.trim() ||
        `Custom corridor serving ${buildCorridorLabel(routeDraft.stopIds, stops)}.`,
    };
    onSaveRoute(saved, isNewRoute);
    setEditingRouteId(null);
    flash('ok', `${isNewRoute ? 'Added' : 'Updated'} route ${saved.code} · ${saved.name}.`);
  };

  const handleRemoveRoute = (route: BusRoute) => {
    if (routes.length <= 1) {
      flash('error', 'At least one active bus route must remain in the network.');
      return;
    }
    onDeleteRoute(route.id);
    if (editingRouteId === route.id) setEditingRouteId(null);
    flash('ok', `Removed route ${route.code} (${route.name}).`);
  };

  // --- Stop / Area Editor Helpers ---
  const startNewStop = () => {
    const id = nextStopId(stops);
    setIsNewStop(true);
    setEditingStopId(id);
    setStopDraft({
      id,
      name: '',
      zone: 'Central',
      lat: 17.735,
      lng: 83.29,
      isHub: false,
    });
    setFeedback(null);
  };

  const startEditStop = (stop: BusStop) => {
    setIsNewStop(false);
    setEditingStopId(stop.id);
    setStopDraft({ ...stop });
    setFeedback(null);
  };

  const handleSubmitStop = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = stopDraft.name.trim();
    const cleanZone = stopDraft.zone.trim();
    if (!cleanName) {
      flash('error', 'Enter a stop or area name.');
      return;
    }
    if (!cleanZone) {
      flash('error', 'Enter an area / zone label.');
      return;
    }
    const lat = Number(stopDraft.lat);
    const lng = Number(stopDraft.lng);
    if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) {
      flash('error', 'Enter valid latitude (-90 to 90) and longitude (-180 to 180) coordinates.');
      return;
    }
    const saved: BusStop = {
      ...stopDraft,
      name: cleanName,
      zone: cleanZone,
      lat: Number(lat.toFixed(4)),
      lng: Number(lng.toFixed(4)),
    };
    onSaveStop(saved, isNewStop);
    setEditingStopId(null);
    flash('ok', `${isNewStop ? 'Added' : 'Updated'} area stop "${saved.name}" (${saved.zone}).`);
  };

  const handleRemoveStop = (stop: BusStop) => {
    const blockingRoute = routes.find((r) => r.stopIds.includes(stop.id) && r.stopIds.length <= 2);
    if (blockingRoute) {
      flash(
        'error',
        `Cannot delete "${stop.name}" because ${blockingRoute.code} would have fewer than 2 stops. Edit ${blockingRoute.code} first.`
      );
      return;
    }
    onDeleteStop(stop.id);
    if (editingStopId === stop.id) setEditingStopId(null);
    flash('ok', `Deleted stop "${stop.name}".`);
  };

  const availableStopsForDraft = stops.filter((s) => !routeDraft.stopIds.includes(s.id));

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 border-b border-[#E4EAF2] pb-5">
        <div className="space-y-1 max-w-2xl">
          <h2 className="font-display text-2xl font-bold text-[#0B1E3D] tracking-tight">
            Manage areas &amp; bus routes
          </h2>
          <p className="text-sm text-slate-600">
            Add, rename, reorder, or remove stops, zones, and corridors. Changes update the live Google Map, demand forecasts, alerts, and optimizer immediately.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => onNavigate('network')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#0052A3] bg-[#EBF4FF] border border-[#BFDBFE] rounded-lg hover:bg-[#DBEAFE] transition-colors"
          >
            <MapIcon className="h-3.5 w-3.5" />
            <span>View Live Map</span>
          </button>

          {confirmReset ? (
            <div className="inline-flex items-center gap-1.5 bg-red-50 border border-red-200 rounded-lg px-2.5 py-1">
              <span className="text-[11px] font-semibold text-red-800">Restore default Vizag network?</span>
              <button
                type="button"
                onClick={() => {
                  onResetDefaults();
                  setConfirmReset(false);
                  setEditingRouteId(null);
                  setEditingStopId(null);
                  flash('ok', 'Restored default 24 Visakhapatnam stops and 5 bus routes.');
                }}
                className="px-2 py-1 text-[11px] font-semibold bg-[#DC2626] text-white rounded hover:bg-[#B91C1C]"
              >
                Confirm
              </button>
              <button
                type="button"
                onClick={() => setConfirmReset(false)}
                className="px-1.5 py-1 text-[11px] font-medium text-slate-600 hover:text-[#0B1E3D]"
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmReset(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#0B1E3D] bg-white border border-[#CBD5E1] rounded-lg hover:bg-[#F3F6FA] transition-colors"
            >
              <RotateCcw className="h-3.5 w-3.5 text-slate-500" />
              <span>Reset defaults</span>
            </button>
          )}
        </div>
      </div>

      {/* Inline feedback */}
      {feedback && (
        <div
          className={`rounded-xl border px-4 py-2.5 text-xs font-medium flex items-center justify-between gap-2 ${
            feedback.kind === 'ok'
              ? 'bg-[#F0FDF4] border-[#BBF7D0] text-[#166534]'
              : 'bg-[#FEF2F2] border-[#FECACA] text-[#991B1B]'
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="opacity-70 hover:opacity-100 p-0.5 rounded"
            aria-label="Close message"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Summary & Tab switcher */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="inline-flex items-center gap-1 p-1 bg-white border border-[#DCE4EF] rounded-xl shadow-[0_1px_2px_rgba(11,30,61,0.04)] self-start">
          <button
            type="button"
            onClick={() => {
              setActiveTab('routes');
              setFeedback(null);
            }}
            className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg transition-all ${
              activeTab === 'routes'
                ? 'bg-[#0066CC] text-white shadow-sm'
                : 'text-slate-600 hover:text-[#0B1E3D] hover:bg-[#F3F6FA]'
            }`}
          >
            <RouteIcon className="h-3.5 w-3.5" />
            <span>Bus Routes ({routes.length})</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('stops');
              setFeedback(null);
            }}
            className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg transition-all ${
              activeTab === 'stops'
                ? 'bg-[#0066CC] text-white shadow-sm'
                : 'text-slate-600 hover:text-[#0B1E3D] hover:bg-[#F3F6FA]'
            }`}
          >
            <MapPin className="h-3.5 w-3.5" />
            <span>Areas &amp; Stops ({stops.length})</span>
          </button>
        </div>

        <div className="text-xs text-slate-500 font-medium">
          <span className="font-mono tabular-nums font-semibold text-[#0B1E3D]">{uniqueZones.length}</span> areas ·{' '}
          <span className="font-mono tabular-nums font-semibold text-[#0B1E3D]">{hubCount}</span> interchange hubs · Changes saved automatically
        </div>
      </div>

      {/* === TAB 1: BUS ROUTES === */}
      {activeTab === 'routes' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          <section className={`${editingRouteId ? 'xl:col-span-7' : 'xl:col-span-12'} space-y-4`}>
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-display text-base font-bold text-[#0B1E3D]">Active corridors</h3>
              <button
                type="button"
                onClick={startNewRoute}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-[#0066CC] rounded-lg hover:bg-[#0052A3] transition-colors shadow-xs"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Add route</span>
              </button>
            </div>

            <div className="grid grid-cols-1 gap-3">
              {routes.map((route, idx) => {
                const isEditing = editingRouteId === route.id && !isNewRoute;
                return (
                  <div
                    key={route.id}
                    className={`fp-card fp-card-hover fp-anim-left p-5 ${
                      isEditing ? 'ring-2 ring-[#0066CC]/35 border-[#93C5FD]' : ''
                    }`}
                    style={{ animationDelay: `${Math.min(idx * 55, 330)}ms` }}
                  >
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1.5">
                        <div className="flex items-center gap-2.5 flex-wrap">
                          <span
                            className="w-3 h-3 rounded-sm shrink-0"
                            style={{ backgroundColor: route.color }}
                          />
                          <h4 className="font-display text-sm font-bold text-[#0B1E3D]">
                            {route.code} · {route.name}
                          </h4>
                          <span className="text-[11px] font-semibold text-slate-500">
                            {route.importance} priority
                          </span>
                        </div>
                        <p className="text-xs text-slate-600">{route.corridor}</p>
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500 font-medium pt-1">
                          <span className="font-mono tabular-nums">{route.stopIds.length} stops</span>
                          <span className="font-mono tabular-nums">{route.distanceKm} km one-way</span>
                          <span className="font-mono tabular-nums">{route.travelDurationMin} min trip</span>
                          <span className="font-mono tabular-nums">Min {route.minBuses} / Base {route.baselineBuses} buses</span>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => startEditRoute(route)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#0B1E3D] bg-white border border-[#CBD5E1] rounded-lg hover:bg-[#F3F6FA] transition-colors"
                        >
                          <Pencil className="h-3 w-3" />
                          <span>Edit</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRemoveRoute(route)}
                          className="inline-flex items-center justify-center p-1.5 text-slate-500 hover:text-[#DC2626] bg-white border border-[#CBD5E1] hover:border-[#FECACA] hover:bg-[#FEF2F2] rounded-lg transition-colors"
                          aria-label={`Delete ${route.code}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {editingRouteId && (
            <form
              onSubmit={handleSubmitRoute}
              className="xl:col-span-5 fp-card p-6 space-y-4 sticky top-20"
            >
              <div className="flex items-center justify-between border-b border-[#EDF1F7] pb-3">
                <h3 className="font-display text-base font-bold text-[#0B1E3D]">
                  {isNewRoute ? 'Add new bus route' : `Edit ${routeDraft.code}`}
                </h3>
                <button
                  type="button"
                  onClick={() => setEditingRouteId(null)}
                  className="p-1 text-slate-400 hover:text-[#0B1E3D] rounded"
                  aria-label="Close route editor"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">Route code</label>
                  <input
                    type="text"
                    maxLength={8}
                    value={routeDraft.code}
                    onChange={(e) => setRouteDraft({ ...routeDraft, code: e.target.value })}
                    placeholder="R6"
                    className="w-full px-3 py-2 text-xs border border-[#CBD5E1] rounded-lg text-[#0B1E3D] font-mono"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">Route name</label>
                  <input
                    type="text"
                    value={routeDraft.name}
                    onChange={(e) => setRouteDraft({ ...routeDraft, name: e.target.value })}
                    placeholder="e.g. Yendada–RTC Express"
                    className="w-full px-3 py-2 text-xs border border-[#CBD5E1] rounded-lg text-[#0B1E3D]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">Priority</label>
                  <select
                    value={routeDraft.importance}
                    onChange={(e) =>
                      setRouteDraft({ ...routeDraft, importance: e.target.value as BusRoute['importance'] })
                    }
                    className="w-full px-3 py-2 text-xs border border-[#CBD5E1] rounded-lg bg-white text-[#0B1E3D]"
                  >
                    <option value="High">High</option>
                    <option value="Medium">Medium</option>
                    <option value="Standard">Standard</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">Route color</label>
                  <div className="flex items-center gap-1.5 pt-1.5 flex-wrap">
                    {ROUTE_COLORS.map((c) => (
                      <button
                        key={c}
                        type="button"
                        onClick={() => setRouteDraft({ ...routeDraft, color: c })}
                        className={`w-5 h-5 rounded-full transition-transform ${
                          routeDraft.color === c ? 'ring-2 ring-offset-2 ring-[#0B1E3D] scale-110' : ''
                        }`}
                        style={{ backgroundColor: c }}
                        aria-label={`Color ${c}`}
                      />
                    ))}
                  </div>
                </div>
              </div>

              {/* Ordered Stop Picker */}
              <div className="space-y-2 border-t border-[#EDF1F7] pt-3">
                <div className="flex items-center justify-between">
                  <label className="text-[11px] font-semibold text-slate-600">
                    Stops in order ({routeDraft.stopIds.length})
                  </label>
                  <button
                    type="button"
                    onClick={autoEstimateDraft}
                    className="text-[11px] font-semibold text-[#0066CC] hover:underline"
                  >
                    Estimate km &amp; time
                  </button>
                </div>

                <div className="flex gap-2">
                  <select
                    value={addStopChoice}
                    onChange={(e) => setAddStopChoice(e.target.value)}
                    className="flex-1 min-w-0 px-2.5 py-1.5 text-xs border border-[#CBD5E1] rounded-lg bg-white text-[#0B1E3D]"
                  >
                    {availableStopsForDraft.length === 0 ? (
                      <option value="">All stops added</option>
                    ) : (
                      availableStopsForDraft.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name} ({s.zone})
                        </option>
                      ))
                    )}
                  </select>
                  <button
                    type="button"
                    onClick={addStopToDraft}
                    disabled={!addStopChoice}
                    className="px-3 py-1.5 text-xs font-semibold bg-[#EBF4FF] text-[#0052A3] border border-[#BFDBFE] rounded-lg hover:bg-[#DBEAFE] disabled:opacity-40 whitespace-nowrap"
                  >
                    Add stop
                  </button>
                </div>

                <div className="max-h-[180px] overflow-y-auto divide-y divide-[#EDF1F7] border border-[#E2E8F0] rounded-lg bg-[#FAFCFF]">
                  {routeDraft.stopIds.length === 0 ? (
                    <div className="px-3 py-4 text-xs text-slate-400 text-center">
                      Add at least 2 stops above
                    </div>
                  ) : (
                    routeDraft.stopIds.map((stopId, idx) => {
                      const st = stopLookup[stopId];
                      return (
                        <div key={`${stopId}-${idx}`} className="px-3 py-2 flex items-center justify-between gap-2 text-xs">
                          <div className="min-w-0 truncate">
                            <span className="font-mono text-[10px] text-slate-400 mr-1.5">{idx + 1}.</span>
                            <span className="font-semibold text-[#0B1E3D]">{st?.name ?? stopId}</span>
                            {st && <span className="text-slate-400 ml-1">({st.zone})</span>}
                          </div>
                          <div className="flex items-center gap-0.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => moveStopInDraft(idx, -1)}
                              disabled={idx === 0}
                              className="p-1 text-slate-500 hover:text-[#0B1E3D] disabled:opacity-30"
                              aria-label="Move stop up"
                            >
                              <ArrowUp className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => moveStopInDraft(idx, 1)}
                              disabled={idx === routeDraft.stopIds.length - 1}
                              className="p-1 text-slate-500 hover:text-[#0B1E3D] disabled:opacity-30"
                              aria-label="Move stop down"
                            >
                              <ArrowDown className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => removeStopFromDraft(idx)}
                              className="p-1 text-slate-400 hover:text-[#DC2626]"
                              aria-label="Remove stop"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2.5">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">Distance (km)</label>
                  <input
                    type="number"
                    step="0.1"
                    min="1"
                    value={routeDraft.distanceKm}
                    onChange={(e) => setRouteDraft({ ...routeDraft, distanceKm: Number(e.target.value) })}
                    className="w-full px-2.5 py-1.5 text-xs border border-[#CBD5E1] rounded-lg font-mono text-[#0B1E3D]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">One-way (min)</label>
                  <input
                    type="number"
                    min="5"
                    value={routeDraft.travelDurationMin}
                    onChange={(e) => setRouteDraft({ ...routeDraft, travelDurationMin: Number(e.target.value) })}
                    className="w-full px-2.5 py-1.5 text-xs border border-[#CBD5E1] rounded-lg font-mono text-[#0B1E3D]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">Round-trip (m)</label>
                  <input
                    type="number"
                    min="12"
                    value={routeDraft.roundTripDurationMin}
                    onChange={(e) => setRouteDraft({ ...routeDraft, roundTripDurationMin: Number(e.target.value) })}
                    className="w-full px-2.5 py-1.5 text-xs border border-[#CBD5E1] rounded-lg font-mono text-[#0B1E3D]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">Minimum buses</label>
                  <input
                    type="number"
                    min="1"
                    max="10"
                    value={routeDraft.minBuses}
                    onChange={(e) => setRouteDraft({ ...routeDraft, minBuses: Number(e.target.value) })}
                    className="w-full px-2.5 py-1.5 text-xs border border-[#CBD5E1] rounded-lg font-mono text-[#0B1E3D]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">Current fixed buses</label>
                  <input
                    type="number"
                    min="1"
                    max="12"
                    value={routeDraft.baselineBuses}
                    onChange={(e) => setRouteDraft({ ...routeDraft, baselineBuses: Number(e.target.value) })}
                    className="w-full px-2.5 py-1.5 text-xs border border-[#CBD5E1] rounded-lg font-mono text-[#0B1E3D]"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">Description</label>
                <textarea
                  rows={2}
                  value={routeDraft.description}
                  onChange={(e) => setRouteDraft({ ...routeDraft, description: e.target.value })}
                  placeholder="Short description of corridor purpose"
                  className="w-full px-3 py-2 text-xs border border-[#CBD5E1] rounded-lg text-[#0B1E3D] resize-none"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#EDF1F7]">
                <button
                  type="button"
                  onClick={() => setEditingRouteId(null)}
                  className="px-3.5 py-2 text-xs font-semibold text-slate-600 bg-white border border-[#CBD5E1] rounded-lg hover:bg-[#F3F6FA]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 text-xs font-semibold text-white bg-[#0066CC] rounded-lg hover:bg-[#0052A3] shadow-xs"
                >
                  {isNewRoute ? 'Create route' : 'Save changes'}
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {/* === TAB 2: AREAS & STOPS === */}
      {activeTab === 'stops' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          <section className={`${editingStopId ? 'xl:col-span-7' : 'xl:col-span-12'} fp-card overflow-hidden`}>
            <div className="px-5 py-4 border-b border-[#EDF1F7] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="relative flex-1 max-w-xs">
                <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchStop}
                  onChange={(e) => setSearchStop(e.target.value)}
                  placeholder="Search area or stop…"
                  className="w-full pl-8 pr-3 py-1.5 text-xs border border-[#CBD5E1] rounded-lg text-[#0B1E3D]"
                />
              </div>
              <button
                type="button"
                onClick={startNewStop}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-[#0066CC] rounded-lg hover:bg-[#0052A3] transition-colors shadow-xs self-start sm:self-auto"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Add area / stop</span>
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="border-b border-[#E2E8F0] bg-[#F8FAFD] font-semibold text-slate-500">
                    <th className="py-2.5 px-5 text-left">Stop</th>
                    <th className="py-2.5 px-4 text-left">Area / Zone</th>
                    <th className="py-2.5 px-4 text-left">Routes</th>
                    <th className="py-2.5 px-4 text-right">Coordinates</th>
                    <th className="py-2.5 px-5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EDF1F7]">
                  {filteredStops.map((stop) => {
                    const serving = getRoutesForStop(stop.id, routes);
                    const isEditing = editingStopId === stop.id && !isNewStop;
                    return (
                      <tr
                        key={stop.id}
                        className={`transition-colors ${isEditing ? 'bg-[#EBF4FF]/60' : 'hover:bg-[#F8FAFD]'}`}
                      >
                        <td className="py-3 px-5 whitespace-nowrap">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-[10px] text-slate-400">{stop.id}</span>
                            <span className="font-semibold text-[#0B1E3D]">{stop.name}</span>
                            {stop.isHub && (
                              <span className="text-[10px] font-semibold text-[#0052A3]">Hub</span>
                            )}
                          </div>
                        </td>
                        <td className="py-3 px-4 text-slate-600 whitespace-nowrap">{stop.zone}</td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          {serving.length === 0 ? (
                            <span className="text-slate-400">Unassigned</span>
                          ) : (
                            <div className="flex items-center gap-1">
                              {serving.map((r) => (
                                <span
                                  key={r.id}
                                  className="px-1.5 py-0.5 text-[10px] font-bold text-white rounded"
                                  style={{ backgroundColor: r.color }}
                                >
                                  {r.code}
                                </span>
                              ))}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-500 whitespace-nowrap">
                          {stop.lat.toFixed(4)}, {stop.lng.toFixed(4)}
                        </td>
                        <td className="py-3 px-5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => startEditStop(stop)}
                              className="p-1.5 text-slate-600 hover:text-[#0066CC] border border-[#CBD5E1] rounded-lg bg-white hover:bg-[#EBF4FF] transition-colors"
                              aria-label={`Edit ${stop.name}`}
                            >
                              <Pencil className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleRemoveStop(stop)}
                              className="p-1.5 text-slate-500 hover:text-[#DC2626] border border-[#CBD5E1] rounded-lg bg-white hover:bg-[#FEF2F2] hover:border-[#FECACA] transition-colors"
                              aria-label={`Delete ${stop.name}`}
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  {filteredStops.length === 0 && (
                    <tr>
                      <td colSpan={5} className="py-8 text-center text-slate-400">
                        No stops match "{searchStop}".
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {editingStopId && (
            <form
              onSubmit={handleSubmitStop}
              className="xl:col-span-5 fp-card p-6 space-y-4 sticky top-20"
            >
              <div className="flex items-center justify-between border-b border-[#EDF1F7] pb-3">
                <h3 className="font-display text-base font-bold text-[#0B1E3D]">
                  {isNewStop ? 'Add new area / stop' : `Edit ${stopDraft.id}`}
                </h3>
                <button
                  type="button"
                  onClick={() => setEditingStopId(null)}
                  className="p-1 text-slate-400 hover:text-[#0B1E3D] rounded"
                  aria-label="Close stop editor"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">Stop name</label>
                <input
                  type="text"
                  value={stopDraft.name}
                  onChange={(e) => setStopDraft({ ...stopDraft, name: e.target.value })}
                  placeholder="e.g. Yendada Junction"
                  className="w-full px-3 py-2 text-xs border border-[#CBD5E1] rounded-lg text-[#0B1E3D]"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">Area / Zone</label>
                <input
                  type="text"
                  list="vizag-zones-list"
                  value={stopDraft.zone}
                  onChange={(e) => setStopDraft({ ...stopDraft, zone: e.target.value })}
                  placeholder="e.g. North IT"
                  className="w-full px-3 py-2 text-xs border border-[#CBD5E1] rounded-lg text-[#0B1E3D]"
                />
                <datalist id="vizag-zones-list">
                  {uniqueZones.map((z) => (
                    <option key={z} value={z} />
                  ))}
                </datalist>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">Latitude</label>
                  <input
                    type="number"
                    step="0.0001"
                    value={stopDraft.lat}
                    onChange={(e) => setStopDraft({ ...stopDraft, lat: Number(e.target.value) })}
                    className="w-full px-3 py-2 text-xs border border-[#CBD5E1] rounded-lg font-mono text-[#0B1E3D]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">Longitude</label>
                  <input
                    type="number"
                    step="0.0001"
                    value={stopDraft.lng}
                    onChange={(e) => setStopDraft({ ...stopDraft, lng: Number(e.target.value) })}
                    className="w-full px-3 py-2 text-xs border border-[#CBD5E1] rounded-lg font-mono text-[#0B1E3D]"
                  />
                </div>
              </div>

              {GOOGLE_MAPS_API_KEY && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-medium text-slate-500">
                    Click anywhere on the map to place this stop:
                  </div>
                  <div className="h-[200px] w-full rounded-lg overflow-hidden border border-[#CBD5E1]">
                    <APIProvider
                      apiKey={GOOGLE_MAPS_API_KEY}
                      libraries={['marker']}
                      language="en"
                      region="IN"
                    >
                      <GoogleMap
                        mapId="DEMO_MAP_ID"
                        defaultCenter={
                          Number.isFinite(stopDraft.lat) && Number.isFinite(stopDraft.lng)
                            ? { lat: stopDraft.lat, lng: stopDraft.lng }
                            : VIZAG_CENTER
                        }
                        defaultZoom={11}
                        gestureHandling="greedy"
                        mapTypeControl={false}
                        streetViewControl={false}
                        fullscreenControl={false}
                        internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
                        style={{ width: '100%', height: '100%' }}
                        onClick={(evt) => {
                          const ll = evt.detail.latLng;
                          if (!ll) return;
                          setStopDraft((prev) => ({
                            ...prev,
                            lat: Number(ll.lat.toFixed(4)),
                            lng: Number(ll.lng.toFixed(4)),
                          }));
                        }}
                      >
                        <AdvancedMarker position={{ lat: stopDraft.lat, lng: stopDraft.lng }}>
                          <div className="w-4 h-4 rounded-full bg-[#0066CC] border-2 border-white shadow-md translate-y-1/2" />
                        </AdvancedMarker>
                      </GoogleMap>
                    </APIProvider>
                  </div>
                </div>
              )}

              <label className="flex items-center gap-2 text-xs font-medium text-[#0B1E3D] cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(stopDraft.isHub)}
                  onChange={(e) => setStopDraft({ ...stopDraft, isHub: e.target.checked })}
                  className="rounded border-[#CBD5E1] accent-[#0066CC]"
                />
                <span>Mark as major interchange hub</span>
              </label>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#EDF1F7]">
                <button
                  type="button"
                  onClick={() => setEditingStopId(null)}
                  className="px-3.5 py-2 text-xs font-semibold text-slate-600 bg-white border border-[#CBD5E1] rounded-lg hover:bg-[#F3F6FA]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 text-xs font-semibold text-white bg-[#0066CC] rounded-lg hover:bg-[#0052A3] shadow-xs"
                >
                  {isNewStop ? 'Add stop' : 'Save changes'}
                </button>
              </div>
            </form>
          )}
        </div>
      )}
    </div>
  );
};
