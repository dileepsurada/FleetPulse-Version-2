import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AdvancedMarker,
  APILoadingStatus,
  APIProvider,
  InfoWindow,
  Map as GoogleMap,
  useApiLoadingStatus,
  useMap,
  useMapsLibrary,
} from '@vis.gl/react-google-maps';
import { Maximize2, Pause, Play, Route as RouteIcon } from 'lucide-react';
import { getRoutesForStop, TIME_WINDOWS } from '../data/networkData';
import { useGoogleMapsApiKey } from '../lib/mapsConfig';
import { BusRoute, BusStop, ComparisonResult, RouteWindowAllocation, ScenarioConfig, TimeWindowId } from '../types/transit';

const VIZAG_CENTER: google.maps.LatLngLiteral = { lat: 17.755, lng: 83.27 };

interface NetworkScreenProps {
  stops: BusStop[];
  routes: BusRoute[];
  scenario: ScenarioConfig;
  comparison: ComparisonResult;
  onToggleRouteDisabled: (routeId: string) => void;
  focusedRouteId?: string | null;
}

interface RouteAllocEntry {
  base: RouteWindowAllocation;
  opt: RouteWindowAllocation;
}

interface RoadGeometry {
  path: google.maps.LatLngLiteral[];
  distanceKm: number;
  durationMin: number;
}

interface ActiveInfoState {
  kind: 'stop' | 'bus';
  position: google.maps.LatLngLiteral;
  title: string;
  subtitle: string;
}

function interpolatePolyline(
  coords: Array<google.maps.LatLngLiteral>,
  p: number
): google.maps.LatLngLiteral {
  if (coords.length === 0) return VIZAG_CENTER;
  if (coords.length === 1) return coords[0];
  const segLengths: number[] = [];
  let total = 0;
  for (let i = 0; i < coords.length - 1; i++) {
    const dy = coords[i + 1].lat - coords[i].lat;
    const dx = coords[i + 1].lng - coords[i].lng;
    const len = Math.sqrt(dx * dx + dy * dy);
    segLengths.push(len);
    total += len;
  }
  if (total === 0) return coords[0];
  const target = Math.max(0, Math.min(1, p)) * total;
  let accum = 0;
  for (let i = 0; i < segLengths.length; i++) {
    if (accum + segLengths[i] >= target || i === segLengths.length - 1) {
      const t = segLengths[i] > 0 ? (target - accum) / segLengths[i] : 0;
      return {
        lat: coords[i].lat + (coords[i + 1].lat - coords[i].lat) * t,
        lng: coords[i].lng + (coords[i + 1].lng - coords[i].lng) * t,
      };
    }
    accum += segLengths[i];
  }
  return coords[coords.length - 1];
}

function getRouteStrokeColor(isDisabled: boolean, alloc: RouteWindowAllocation | undefined): string {
  if (isDisabled) return '#94A3B8';
  if (alloc?.riskLevel === 'Overcrowded') return '#DC2626';
  if (alloc?.riskLevel === 'Elevated') return '#D97706';
  return '#16A34A';
}

function toLatLngLiteral(pt: google.maps.LatLng | google.maps.LatLngLiteral): google.maps.LatLngLiteral {
  if (typeof pt.lat === 'function' && typeof pt.lng === 'function') {
    return { lat: pt.lat(), lng: pt.lng() };
  }
  return { lat: pt.lat as number, lng: pt.lng as number };
}

const MapStatusBanner: React.FC = () => {
  const status = useApiLoadingStatus();
  if (status !== APILoadingStatus.FAILED && status !== APILoadingStatus.AUTH_FAILURE) {
    return null;
  }
  return (
    <div className="absolute inset-0 z-20 flex items-center justify-center bg-[#F3F6FA]/95 p-6 text-center">
      <div className="max-w-sm space-y-1.5">
        <p className="text-sm font-semibold text-[#0B1E3D]">Google Maps could not load</p>
        <p className="text-xs text-slate-600">
          Check your network connection or API key settings and reload the page.
        </p>
      </div>
    </div>
  );
};

interface RouteOverlaysProps {
  stops: BusStop[];
  stopLookup: Record<string, BusStop>;
  routes: BusRoute[];
  allocByRoute: Record<string, RouteAllocEntry>;
  roadPaths: Record<string, RoadGeometry>;
  planMode: 'baseline' | 'optimized';
  disabledRouteIds: string[];
  selectedRouteId: string;
  isPlaying: boolean;
  fitTrigger: number;
  snapRequest: { routeId: string; nonce: number } | null;
  onSelectRoute: (routeId: string) => void;
  onOpenBusInfo: (info: ActiveInfoState) => void;
  onRoadSnapResult: (routeId: string, geom: RoadGeometry) => void;
  onRoadSnapStatus: (status: { loading: boolean; error: string | null }) => void;
}

const RouteOverlays: React.FC<RouteOverlaysProps> = ({
  stops,
  stopLookup,
  routes,
  allocByRoute,
  roadPaths,
  planMode,
  disabledRouteIds,
  selectedRouteId,
  isPlaying,
  fitTrigger,
  snapRequest,
  onSelectRoute,
  onOpenBusInfo,
  onRoadSnapResult,
  onRoadSnapStatus,
}) => {
  const map = useMap();
  const markerLib = useMapsLibrary('marker');
  const routesLib = useMapsLibrary('routes');
  const polylinesRef = useRef<google.maps.Polyline[]>([]);
  const busEntriesRef = useRef<
    Array<{
      marker: google.maps.marker.AdvancedMarkerElement;
      coords: Array<google.maps.LatLngLiteral>;
      phase: number;
      speedFactor: number;
      currentPos: google.maps.LatLngLiteral;
    }>
  >([]);
  const simTimeRef = useRef<number>(0);
  const failedSnapKeysRef = useRef<Record<string, boolean>>({});
  const inFlightSnapRef = useRef<string | null>(null);
  const hasAutoFittedRef = useRef(false);

  const onSelectRouteRef = useRef(onSelectRoute);
  const onOpenBusInfoRef = useRef(onOpenBusInfo);
  const onRoadSnapResultRef = useRef(onRoadSnapResult);
  const onRoadSnapStatusRef = useRef(onRoadSnapStatus);
  useEffect(() => {
    onSelectRouteRef.current = onSelectRoute;
    onOpenBusInfoRef.current = onOpenBusInfo;
    onRoadSnapResultRef.current = onRoadSnapResult;
    onRoadSnapStatusRef.current = onRoadSnapStatus;
  });

  // Fit bounds once on initial load and whenever the user clicks "Fit routes"
  useEffect(() => {
    if (!map || stops.length === 0) return;
    if (hasAutoFittedRef.current && fitTrigger === 0) return;
    hasAutoFittedRef.current = true;
    const bounds = new google.maps.LatLngBounds();
    stops.forEach((s) => bounds.extend({ lat: s.lat, lng: s.lng }));
    map.fitBounds(bounds, 42);
  }, [map, stops, fitTrigger]);

  // On-demand Route.computeRoutes call for the selected Visakhapatnam corridor (quota-safe, no auto-retry)
  const snapRouteId = snapRequest?.routeId ?? '';
  const snapNonce = snapRequest?.nonce ?? 0;
  useEffect(() => {
    if (!snapRouteId || snapNonce === 0) return;
    if (roadPaths[snapRouteId]) {
      onRoadSnapStatusRef.current({ loading: false, error: null });
      return;
    }
    if (!routesLib || !map) {
      onRoadSnapStatusRef.current({ loading: false, error: 'Routes library is still loading. Try again in a moment.' });
      return;
    }
    if (failedSnapKeysRef.current[snapRouteId]) {
      onRoadSnapStatusRef.current({ loading: false, error: 'Road route unavailable for this corridor.' });
      return;
    }
    if (inFlightSnapRef.current === snapRouteId) return;

    const route = routes.find((r) => r.id === snapRouteId);
    if (!route || route.stopIds.length < 2) return;

    const routeStops = route.stopIds.map((id) => stopLookup[id]).filter(Boolean);
    if (routeStops.length < 2) return;

    const origin = { lat: routeStops[0].lat, lng: routeStops[0].lng };
    const destination = { lat: routeStops[routeStops.length - 1].lat, lng: routeStops[routeStops.length - 1].lng };
    const intermediates = routeStops.slice(1, -1).map((s) => ({ location: { lat: s.lat, lng: s.lng } }));

    let cancelled = false;
    inFlightSnapRef.current = snapRouteId;
    onRoadSnapStatusRef.current({ loading: true, error: null });

    const request: google.maps.routes.ComputeRoutesRequest = {
      origin,
      destination,
      ...(intermediates.length > 0 ? { intermediates } : {}),
      travelMode: 'DRIVING',
      fields: ['path', 'distanceMeters', 'durationMillis', 'viewport'],
    };

    routesLib.Route.computeRoutes(request)
      .then(({ routes: computedRoutes }) => {
        if (inFlightSnapRef.current === snapRouteId) {
          inFlightSnapRef.current = null;
        }
        if (cancelled) return;
        const primary = computedRoutes?.[0];
        const rawPath = primary?.path ?? [];
        if (!primary || rawPath.length < 2) {
          failedSnapKeysRef.current[snapRouteId] = true;
          onRoadSnapStatusRef.current({ loading: false, error: 'No road path found for this corridor.' });
          return;
        }
        const path = rawPath.map(toLatLngLiteral);
        const distanceKm = Number(((primary.distanceMeters ?? 0) / 1000).toFixed(1));
        const durationMin = Math.max(1, Math.round((primary.durationMillis ?? 0) / 60000));
        onRoadSnapResultRef.current(snapRouteId, { path, distanceKm, durationMin });
        onRoadSnapStatusRef.current({ loading: false, error: null });
        if (primary.viewport) {
          map.fitBounds(primary.viewport, 48);
        }
      })
      .catch((err: unknown) => {
        if (inFlightSnapRef.current === snapRouteId) {
          inFlightSnapRef.current = null;
        }
        failedSnapKeysRef.current[snapRouteId] = true;
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('RESOURCE_EXHAUSTED') || msg.includes('OVER_QUERY_LIMIT') || msg.includes('429')) {
          window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
        }
        onRoadSnapStatusRef.current({ loading: false, error: 'Unable to load road path. Showing direct stop links.' });
      });

    return () => {
      cancelled = true;
    };
  }, [snapRouteId, snapNonce, routesLib, map, roadPaths, routes, stopLookup]);

  // Manage route polylines imperatively via useRef
  useEffect(() => {
    if (!map) return;

    polylinesRef.current.forEach((line) => line.setMap(null));
    polylinesRef.current = [];

    routes.forEach((route) => {
      const snapped = roadPaths[route.id]?.path;
      const path: Array<google.maps.LatLngLiteral> =
        snapped && snapped.length >= 2
          ? snapped
          : route.stopIds
              .map((id) => stopLookup[id])
              .filter(Boolean)
              .map((s) => ({ lat: s.lat, lng: s.lng }));

      const entry = allocByRoute[route.id];
      const active = planMode === 'optimized' ? entry?.opt : entry?.base;
      const isDisabled = disabledRouteIds.includes(route.id);
      const isSelected = selectedRouteId === route.id;
      const strokeColor = getRouteStrokeColor(isDisabled, active);

      const line = new google.maps.Polyline({
        path,
        geodesic: true,
        strokeColor,
        strokeOpacity: isDisabled ? 0 : isSelected ? 0.95 : 0.68,
        strokeWeight: isSelected ? 6 : 4,
        zIndex: isSelected ? 20 : 10,
        icons: isDisabled
          ? [
              {
                icon: {
                  path: 'M 0,-1 0,1',
                  strokeOpacity: 0.9,
                  strokeColor,
                  scale: isSelected ? 4 : 3,
                },
                offset: '0',
                repeat: '14px',
              },
            ]
          : undefined,
        map,
      });

      line.addListener('click', () => {
        onSelectRouteRef.current(route.id);
      });

      polylinesRef.current.push(line);
    });

    return () => {
      polylinesRef.current.forEach((line) => line.setMap(null));
      polylinesRef.current = [];
    };
  }, [map, routes, stopLookup, allocByRoute, roadPaths, planMode, disabledRouteIds, selectedRouteId]);

  // Manage animated bus AdvancedMarkerElements imperatively via useRef
  useEffect(() => {
    if (!map || !markerLib) return;

    busEntriesRef.current.forEach((item) => {
      item.marker.map = null;
    });
    busEntriesRef.current = [];

    routes.forEach((route) => {
      const isDisabled = disabledRouteIds.includes(route.id);
      const entry = allocByRoute[route.id];
      const active = planMode === 'optimized' ? entry?.opt : entry?.base;
      if (isDisabled || !active || active.buses <= 0) return;

      const snapped = roadPaths[route.id]?.path;
      const coords: Array<google.maps.LatLngLiteral> =
        snapped && snapped.length >= 2
          ? snapped
          : route.stopIds
              .map((id) => stopLookup[id])
              .filter(Boolean)
              .map((s) => ({ lat: s.lat, lng: s.lng }));

      const isSelected = selectedRouteId === route.id;
      const strokeColor = getRouteStrokeColor(false, active);
      const speedFactor = 55 / route.roundTripDurationMin;

      for (let b = 0; b < active.buses; b++) {
        const phase = b / active.buses;
        const cycle = (phase + simTimeRef.current * speedFactor) % 1;
        const p = cycle * 2 <= 1 ? cycle * 2 : 2 - cycle * 2;
        const pos = interpolatePolyline(coords, p);

        const el = document.createElement('div');
        el.className = 'fp-bus-marker cursor-pointer select-none';
        el.style.background = strokeColor;
        el.style.transform = 'translateY(50%)';
        el.textContent = route.code;

        const marker = new markerLib.AdvancedMarkerElement({
          map,
          position: pos,
          title: `${route.code} Bus #${b + 1} · ${active.loadFactorPct}% full`,
          zIndex: isSelected ? 400 : 120,
        });
        marker.append(el);

        const item = { marker, coords, phase, speedFactor, currentPos: pos };
        busEntriesRef.current.push(item);

        el.addEventListener('click', (evt) => {
          evt.stopPropagation();
          onSelectRouteRef.current(route.id);
          onOpenBusInfoRef.current({
            kind: 'bus',
            position: item.currentPos,
            title: `${route.code} Bus #${b + 1}`,
            subtitle: `${route.name} · ${active.loadFactorPct}% full`,
          });
        });
      }
    });

    return () => {
      busEntriesRef.current.forEach((item) => {
        item.marker.map = null;
      });
      busEntriesRef.current = [];
    };
  }, [map, markerLib, routes, stopLookup, allocByRoute, roadPaths, planMode, disabledRouteIds, selectedRouteId]);

  useEffect(() => {
    if (!isPlaying) return;
    let rafId = 0;
    let lastTs = performance.now();
    const tick = (ts: number) => {
      const dt = Math.min(0.1, (ts - lastTs) / 1000);
      lastTs = ts;
      simTimeRef.current += dt * 0.04;
      for (const item of busEntriesRef.current) {
        const cycle = (item.phase + simTimeRef.current * item.speedFactor) % 1;
        const p = cycle * 2 <= 1 ? cycle * 2 : 2 - cycle * 2;
        const nextPos = interpolatePolyline(item.coords, p);
        item.currentPos = nextPos;
        item.marker.position = nextPos;
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying]);

  return null;
};

export const NetworkScreen: React.FC<NetworkScreenProps> = ({
  stops,
  routes,
  scenario,
  comparison,
  onToggleRouteDisabled,
  focusedRouteId,
}) => {
  const { apiKey: googleMapsApiKey, loading: mapsKeyLoading } = useGoogleMapsApiKey();
  const [selectedWindow, setSelectedWindow] = useState<TimeWindowId>('morning');
  const [selectedRouteId, setSelectedRouteId] = useState<string>(
    focusedRouteId && routes.some((r) => r.id === focusedRouteId)
      ? focusedRouteId
      : routes[0]?.id ?? 'R1'
  );
  const [planMode, setPlanMode] = useState<'baseline' | 'optimized'>('optimized');
  const [mapTypeId, setMapTypeId] = useState<'roadmap' | 'hybrid'>('roadmap');
  const [isPlaying, setIsPlaying] = useState(true);
  const [fitTrigger, setFitTrigger] = useState(0);
  const [activeInfo, setActiveInfo] = useState<ActiveInfoState | null>(null);
  const [roadPaths, setRoadPaths] = useState<Record<string, RoadGeometry>>({});
  const [snapRequest, setSnapRequest] = useState<{ routeId: string; nonce: number } | null>(null);
  const [snapStatus, setSnapStatus] = useState<{ loading: boolean; error: string | null }>({ loading: false, error: null });

  const stopLookup = useMemo(() => {
    const map: Record<string, BusStop> = {};
    stops.forEach((s) => {
      map[s.id] = s;
    });
    return map;
  }, [stops]);

  const routeSignature = useMemo(
    () =>
      routes
        .map((r) => `${r.id}:${r.stopIds.map((id) => `${id}@${stopLookup[id]?.lat},${stopLookup[id]?.lng}`).join('|')}`)
        .join(';'),
    [routes, stopLookup]
  );

  // Clear cached road paths when admin edits routes or stop coordinates
  useEffect(() => {
    setRoadPaths({});
    setSnapStatus({ loading: false, error: null });
  }, [routeSignature]);

  useEffect(() => {
    if (focusedRouteId && routes.some((r) => r.id === focusedRouteId)) {
      setSelectedRouteId(focusedRouteId);
      setSnapStatus({ loading: false, error: null });
    }
  }, [focusedRouteId, routes]);

  useEffect(() => {
    if (!routes.some((r) => r.id === selectedRouteId) && routes[0]) {
      setSelectedRouteId(routes[0].id);
    }
  }, [routes, selectedRouteId]);

  const allocByRoute = useMemo<Record<string, RouteAllocEntry>>(() => {
    const table: Record<string, RouteAllocEntry> = {};
    routes.forEach((r) => {
      const base = comparison.baseline.allocations.find(
        (a) => a.routeId === r.id && a.timeWindow === selectedWindow
      );
      const opt = comparison.optimized.allocations.find(
        (a) => a.routeId === r.id && a.timeWindow === selectedWindow
      );
      if (base && opt) table[r.id] = { base, opt };
    });
    return table;
  }, [routes, comparison, selectedWindow]);

  const handleSelectRoute = useCallback((routeId: string) => {
    setSelectedRouteId(routeId);
    setSnapStatus({ loading: false, error: null });
  }, []);

  const handleOpenBusInfo = useCallback((info: ActiveInfoState) => {
    setActiveInfo(info);
  }, []);

  const handleRoadSnapResult = useCallback((routeId: string, geom: RoadGeometry) => {
    setRoadPaths((prev) => ({ ...prev, [routeId]: geom }));
  }, []);

  const selectedRoute = routes.find((r) => r.id === selectedRouteId) ?? routes[0];
  const entry = selectedRoute ? allocByRoute[selectedRoute.id] : undefined;
  const activeAlloc = planMode === 'optimized' ? entry?.opt : entry?.base;
  const snappedGeom = selectedRoute ? roadPaths[selectedRoute.id] : undefined;
  const uniqueZonesCount = useMemo(() => new Set(stops.map((s) => s.zone)).size, [stops]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 border-b border-[#E4EAF2] pb-5">
        <div className="space-y-1 max-w-2xl">
          <h2 className="font-display text-2xl font-bold text-[#0B1E3D] tracking-tight">Visakhapatnam route map</h2>
          <p className="text-sm text-slate-600">
            {routes.length} corridor{routes.length === 1 ? '' : 's'} covering {stops.length} stops across {uniqueZonesCount} area{uniqueZonesCount === 1 ? '' : 's'}.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="flex items-center gap-1 p-1 bg-white border border-[#DCE4EF] rounded-xl shadow-[0_1px_2px_rgba(11,30,61,0.04)]">
            <button
              type="button"
              onClick={() => setPlanMode('baseline')}
              className={`px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-all ${
                planMode === 'baseline' ? 'bg-[#0066CC] text-white shadow-sm' : 'text-slate-600 hover:text-[#0B1E3D] hover:bg-[#F3F6FA]'
              }`}
            >
              Current
            </button>
            <button
              type="button"
              onClick={() => setPlanMode('optimized')}
              className={`px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-all ${
                planMode === 'optimized' ? 'bg-[#0066CC] text-white shadow-sm' : 'text-slate-600 hover:text-[#0B1E3D] hover:bg-[#F3F6FA]'
              }`}
            >
              Recommended
            </button>
          </div>
          <select
            value={selectedWindow}
            onChange={(e) => {
              setSelectedWindow(e.target.value as TimeWindowId);
              setActiveInfo(null);
            }}
            aria-label="Time period"
            className="text-xs font-medium border border-[#CBD5E1] rounded-xl px-3.5 py-2 bg-white text-[#0B1E3D] shadow-[0_1px_2px_rgba(11,30,61,0.04)]"
          >
            {TIME_WINDOWS.map((tw) => (
              <option key={tw.id} value={tw.id}>
                {tw.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-stretch">
        <div className="xl:col-span-8 fp-card fp-anim-up fp-delay-1 overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-[#EDF1F7] bg-[#F8FAFD] flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setIsPlaying((p) => !p)}
                className="fp-btn inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#0B1E3D] bg-white border border-[#CBD5E1] rounded-lg hover:bg-[#F3F6FA]"
              >
                {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                <span>{isPlaying ? 'Pause buses' : 'Play buses'}</span>
              </button>
              <button
                type="button"
                onClick={() => setFitTrigger((n) => n + 1)}
                className="fp-btn inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-[#0B1E3D] bg-white border border-[#CBD5E1] rounded-lg hover:bg-[#F3F6FA]"
              >
                <Maximize2 className="h-3.5 w-3.5" />
                <span>Fit routes</span>
              </button>
              <div className="flex items-center gap-0.5 p-0.5 bg-[#E6ECF5] rounded-lg">
                <button
                  type="button"
                  onClick={() => setMapTypeId('roadmap')}
                  className={`px-2.5 py-1 text-xs font-semibold rounded-md transition-colors ${
                    mapTypeId === 'roadmap' ? 'bg-white text-[#0B1E3D] shadow-sm' : 'text-slate-600 hover:text-[#0B1E3D]'
                  }`}
                >
                  Map
                </button>
                <button
                  type="button"
                  onClick={() => setMapTypeId('hybrid')}
                  className={`px-2.5 py-1 text-xs font-semibold rounded-md transition-colors ${
                    mapTypeId === 'hybrid' ? 'bg-white text-[#0B1E3D] shadow-sm' : 'text-slate-600 hover:text-[#0B1E3D]'
                  }`}
                >
                  Satellite
                </button>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-3.5 text-xs font-medium text-slate-600">
              <span className="inline-flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-[#16A34A]" /> Normal</span>
              <span className="inline-flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-[#D97706]" /> Busy</span>
              <span className="inline-flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-[#DC2626]" /> Crowded</span>
              <span className="inline-flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-[#94A3B8]" /> Closed</span>
            </div>
          </div>

          <div className="relative w-full h-[520px] bg-[#E6ECF5]">
            {mapsKeyLoading ? (
              <div className="flex h-full w-full items-center justify-center p-6 text-center">
                <p className="text-xs font-medium text-slate-600">Loading live map…</p>
              </div>
            ) : !googleMapsApiKey ? (
              <div className="flex h-full w-full items-center justify-center p-6 text-center">
                <div className="max-w-sm space-y-1.5">
                  <p className="text-sm font-semibold text-[#0B1E3D]">Google Maps key missing</p>
                  <p className="text-xs text-slate-600">
                    Set <code className="font-mono text-[#0B1E3D]">VITE_GOOGLE_MAPS_API_KEY</code> in your environment to display the live map.
                  </p>
                </div>
              </div>
            ) : (
              <APIProvider
                apiKey={googleMapsApiKey}
                libraries={['marker']}
                language="en"
                region="IN"
              >
                <MapStatusBanner />
                <GoogleMap
                  mapId="DEMO_MAP_ID"
                  defaultCenter={VIZAG_CENTER}
                  defaultZoom={11}
                  mapTypeId={mapTypeId}
                  gestureHandling="greedy"
                  mapTypeControl={false}
                  streetViewControl={false}
                  fullscreenControl={true}
                  zoomControl={true}
                  internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
                  style={{ width: '100%', height: '100%' }}
                  onClick={() => setActiveInfo(null)}
                >
                  <RouteOverlays
                    stops={stops}
                    stopLookup={stopLookup}
                    routes={routes}
                    allocByRoute={allocByRoute}
                    roadPaths={roadPaths}
                    planMode={planMode}
                    disabledRouteIds={scenario.disabledRouteIds}
                    selectedRouteId={selectedRouteId}
                    isPlaying={isPlaying}
                    fitTrigger={fitTrigger}
                    snapRequest={snapRequest}
                    onSelectRoute={handleSelectRoute}
                    onOpenBusInfo={handleOpenBusInfo}
                    onRoadSnapResult={handleRoadSnapResult}
                    onRoadSnapStatus={setSnapStatus}
                  />

                  {stops.map((stop) => {
                    const routesHere = getRoutesForStop(stop.id, routes);
                    const isShared = routesHere.length >= 2;
                    return (
                      <AdvancedMarker
                        key={stop.id}
                        position={{ lat: stop.lat, lng: stop.lng }}
                        title={`${stop.name} (${routesHere.map((r) => r.code).join(', ')})`}
                        zIndex={isShared ? 60 : 40}
                        onClick={() => {
                          setActiveInfo({
                            kind: 'stop',
                            position: { lat: stop.lat, lng: stop.lng },
                            title: stop.name,
                            subtitle: `${stop.zone} · Routes: ${routesHere.map((r) => r.code).join(', ')}`,
                          });
                        }}
                      >
                        <div
                          className={`rounded-full border-[#0B1E3D] translate-y-1/2 cursor-pointer transition-transform hover:scale-125 ${
                            isShared
                              ? 'w-3.5 h-3.5 bg-[#0066CC] border-2 ring-2 ring-white'
                              : 'w-2.5 h-2.5 bg-white border-[1.5px]'
                          }`}
                        />
                      </AdvancedMarker>
                    );
                  })}

                  {activeInfo && (
                    <InfoWindow
                      position={activeInfo.position}
                      onCloseClick={() => setActiveInfo(null)}
                      pixelOffset={[0, -8]}
                    >
                      <div className="min-w-[150px] pr-2">
                        <div className="text-xs font-semibold text-[#0B1E3D]">{activeInfo.title}</div>
                        <div className="text-[11px] text-slate-600 mt-0.5">{activeInfo.subtitle}</div>
                      </div>
                    </InfoWindow>
                  )}
                </GoogleMap>
              </APIProvider>
            )}
          </div>
        </div>

        <div className="xl:col-span-4 flex flex-col gap-4">
          <section className="fp-card fp-anim-up fp-delay-2 p-5 space-y-2">
            <h3 className="font-display text-sm font-bold text-[#0B1E3D]">Routes</h3>
            <div className="divide-y divide-[#EDF1F7]">
              {routes.map((r) => {
                const e = allocByRoute[r.id];
                if (!e) return null;
                const a = planMode === 'optimized' ? e.opt : e.base;
                const disabled = scenario.disabledRouteIds.includes(r.id);
                const status = disabled ? 'Closed' : a.riskLevel === 'Overcrowded' ? 'Crowded' : a.riskLevel === 'Elevated' ? 'Busy' : 'Normal';
                const dotColor = disabled ? 'bg-slate-400' : status === 'Crowded' ? 'bg-[#DC2626]' : status === 'Busy' ? 'bg-[#D97706]' : 'bg-[#16A34A]';
                const statusColor = disabled ? 'text-slate-500' : status === 'Crowded' ? 'text-[#B91C1C]' : status === 'Busy' ? 'text-[#B45309]' : 'text-[#15803D]';
                return (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => handleSelectRoute(r.id)}
                    className={`w-full py-2.5 px-2.5 -mx-2.5 rounded-lg text-left flex items-center justify-between gap-2 transition-colors ${
                      selectedRoute.id === r.id ? 'bg-[#EBF4FF]' : 'hover:bg-[#F8FAFD]'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-[#0B1E3D] truncate flex items-center gap-2">
                        <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ backgroundColor: r.color }} />
                        <span>{r.code} · {r.name}</span>
                      </div>
                      <div className="text-xs text-slate-500 pl-4.5">{disabled ? 'Route closed' : `${a.buses} buses`}</div>
                    </div>
                    <span className={`inline-flex items-center gap-1.5 text-xs font-semibold shrink-0 ${statusColor}`}>
                      <span className={`w-1.5 h-1.5 rounded-full ${dotColor}`} />
                      {status}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>

          {selectedRoute && activeAlloc && (
            <section className="fp-card p-5 space-y-4">
              <div>
                <h3 className="font-display text-sm font-bold text-[#0B1E3D] flex items-center gap-2">
                  <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ backgroundColor: selectedRoute.color }} />
                  <span>{selectedRoute.code} · {selectedRoute.name}</span>
                </h3>
                <p className="text-xs text-slate-500 mt-0.5 pl-4.5">{selectedRoute.corridor}</p>
              </div>
              <div className="grid grid-cols-2 gap-3 text-xs border-y border-[#EDF1F7] py-3">
                <div>
                  <div className="text-slate-500">Distance{snappedGeom ? ' (road)' : ''}</div>
                  <div className="font-mono tabular-nums font-semibold text-[#0B1E3D] mt-0.5">
                    {snappedGeom ? snappedGeom.distanceKm : selectedRoute.distanceKm} km
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Trip time{snappedGeom ? ' (drive)' : ''}</div>
                  <div className="font-mono tabular-nums font-semibold text-[#0B1E3D] mt-0.5">
                    {snappedGeom ? snappedGeom.durationMin : selectedRoute.travelDurationMin} min
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Passengers</div>
                  <div className="font-mono tabular-nums font-semibold text-[#0B1E3D] mt-0.5">
                    {activeAlloc.isDisabled ? '—' : activeAlloc.effectiveDemand.toLocaleString()}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Buses</div>
                  <div className="font-mono tabular-nums font-semibold text-[#0B1E3D] mt-0.5">{activeAlloc.buses}</div>
                </div>
              </div>

              <div className="space-y-2">
                {googleMapsApiKey && !snappedGeom && (
                  <button
                    type="button"
                    disabled={snapStatus.loading}
                    onClick={() => setSnapRequest((prev) => ({ routeId: selectedRoute.id, nonce: (prev?.nonce ?? 0) + 1 }))}
                    className="w-full inline-flex items-center justify-center gap-1.5 py-2 text-xs font-semibold rounded-lg border border-[#0066CC]/30 bg-[#EBF4FF] text-[#0052A3] hover:bg-[#DCEBFF] transition-colors disabled:opacity-60"
                  >
                    <RouteIcon className="h-3.5 w-3.5" />
                    <span>{snapStatus.loading ? 'Loading road path…' : 'Trace on real roads'}</span>
                  </button>
                )}
                {snapStatus.error && (
                  <p className="text-[11px] text-[#B45309]">{snapStatus.error}</p>
                )}
                <button
                  type="button"
                  onClick={() => onToggleRouteDisabled(selectedRoute.id)}
                  className={`w-full py-2 text-xs font-semibold rounded-lg border transition-colors ${
                    scenario.disabledRouteIds.includes(selectedRoute.id)
                      ? 'bg-white text-[#15803D] border-[#BBF7D0] hover:bg-[#F0FDF4]'
                      : 'bg-white text-[#B91C1C] border-[#FECACA] hover:bg-[#FEF2F2]'
                  }`}
                >
                  {scenario.disabledRouteIds.includes(selectedRoute.id)
                    ? `Reopen ${selectedRoute.code}`
                    : `Close ${selectedRoute.code}`}
                </button>
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
};
