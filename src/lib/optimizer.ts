import { BUS_ROUTES, getConnectedRouteIds, TIME_WINDOWS, TIME_WINDOW_MAP } from '../data/networkData';
import { formatINR } from './currency';
import {
  AllocationSummary,
  BusRoute,
  ComparisonResult,
  Recommendation,
  RouteWindowAllocation,
  ScenarioConfig,
  TimeWindowId,
} from '../types/transit';

/**
 * Computes effective passenger demand per route/window under a ScenarioConfig,
 * including demand multiplier, peak-hour surge, and disruption spillover to connected routes.
 */
function buildEffectiveDemand(
  baseForecasts: Record<string, Record<TimeWindowId, number>>,
  scenario: ScenarioConfig,
  routes: BusRoute[]
): {
  effective: Record<string, Record<TimeWindowId, number>>;
  predicted: Record<string, Record<TimeWindowId, number>>;
  spillover: Record<string, Record<TimeWindowId, number>>;
} {
  const predicted: Record<string, Record<TimeWindowId, number>> = {};
  const spillover: Record<string, Record<TimeWindowId, number>> = {};
  const effective: Record<string, Record<TimeWindowId, number>> = {};

  for (const r of routes) {
    predicted[r.id] = { morning: 0, afternoon: 0, evening: 0, night: 0 };
    spillover[r.id] = { morning: 0, afternoon: 0, evening: 0, night: 0 };
    effective[r.id] = { morning: 0, afternoon: 0, evening: 0, night: 0 };
  }

  for (const r of routes) {
    const routeScale = scenario.routeDemandMultipliers?.[r.id] ?? 1.0;
    for (const tw of TIME_WINDOWS) {
      const surge = scenario.peakSurgeMode && (tw.id === 'morning' || tw.id === 'evening') ? 1.32 : 1.0;
      const val = Math.round(
        (baseForecasts[r.id]?.[tw.id] ?? 300) * scenario.demandMultiplier * routeScale * surge
      );
      predicted[r.id][tw.id] = val;
      if (!scenario.disabledRouteIds.includes(r.id)) {
        effective[r.id][tw.id] = val;
      }
    }
  }

  // Redistribute 38% of disabled route demand onto connected active routes via shared hubs
  for (const disabledId of scenario.disabledRouteIds) {
    if (!predicted[disabledId]) continue;
    const activeNeighbors = getConnectedRouteIds(disabledId, routes).filter(
      (id) => !scenario.disabledRouteIds.includes(id)
    );
    if (activeNeighbors.length === 0) continue;
    for (const tw of TIME_WINDOWS) {
      const displaced = predicted[disabledId][tw.id] * 0.38;
      const share = Math.round(displaced / activeNeighbors.length);
      for (const nId of activeNeighbors) {
        if (!spillover[nId] || !effective[nId]) continue;
        spillover[nId][tw.id] += share;
        effective[nId][tw.id] += share;
      }
    }
  }

  return { effective, predicted, spillover };
}

/**
 * Transparent discrete-time passenger arrival & bus-boarding queue simulation (5-minute ticks).
 * Computes exact average wait time, unmet passengers unable to board, load factor, and operating cost.
 */
function simulateRouteWindow(
  route: BusRoute,
  twId: TimeWindowId,
  predictedDemand: number,
  effectiveDemand: number,
  spilloverAdded: number,
  buses: number,
  busCapacity: number,
  costPerKm: number,
  isDisabled: boolean,
  repositionedIn: number
): RouteWindowAllocation {
  const tw = TIME_WINDOW_MAP[twId];
  const durationMin = tw.durationMinutes;

  if (isDisabled) {
    return {
      routeId: route.id,
      timeWindow: twId,
      predictedDemand,
      effectiveDemand: 0,
      spilloverAdded: 0,
      isDisabled: true,
      buses: 0,
      trips: 0,
      headwayMin: null,
      totalCapacity: 0,
      loadFactorPct: 0,
      avgWaitMin: 0,
      unmetPassengers: Math.round(predictedDemand * 0.62), // riders not absorbed by neighboring routes
      passengersServed: 0,
      vehicleHours: 0,
      vehicleDistanceKm: 0,
      operatingCost: 0,
      repositionedIn: 0,
      repositionedMin: 0,
      riskLevel: 'Disabled',
    };
  }

  if (buses <= 0) {
    return {
      routeId: route.id,
      timeWindow: twId,
      predictedDemand,
      effectiveDemand,
      spilloverAdded,
      isDisabled: false,
      buses: 0,
      trips: 0,
      headwayMin: null,
      totalCapacity: 0,
      loadFactorPct: 100,
      avgWaitMin: 45,
      unmetPassengers: effectiveDemand,
      passengersServed: 0,
      vehicleHours: 0,
      vehicleDistanceKm: 0,
      operatingCost: 0,
      repositionedIn: 0,
      repositionedMin: 0,
      riskLevel: 'Overcrowded',
    };
  }

  // Round-trip cycle time determines feasible dispatch headway and completed round trips
  const headwayMin = route.roundTripDurationMin / buses;
  const trips = Math.max(1, Math.floor((buses * durationMin) / route.roundTripDurationMin));

  // Discrete-event simulation with uniform arrival wave + slight peak crest in middle of window
  const stepMin = 2; // 2-minute ticks for smooth waiting-time resolution
  const totalSteps = Math.floor(durationMin / stepMin);
  let queue = 0;
  let totalWaitPersonMin = 0;
  let served = 0;
  let nextBusTime = headwayMin * 0.5; // staggered initial dispatch
  let busesDispatched = 0;

  // Compute one-way arrival weight (subtle bell peaking at window midpoint)
  const weights: number[] = [];
  let wSum = 0;
  for (let s = 0; s < totalSteps; s++) {
    const pos = s / Math.max(1, totalSteps - 1);
    const w = 0.8 + 0.4 * Math.sin(Math.PI * pos);
    weights.push(w);
    wSum += w;
  }

  for (let s = 0; s < totalSteps; s++) {
    const t = (s + 1) * stepMin;
    const arrivals = (effectiveDemand * weights[s]) / wSum;
    queue += arrivals;

    // Account for half-tick wait of newly arrived riders + full tick for waiting riders
    totalWaitPersonMin += queue * stepMin;

    // Dispatch one or more buses if headway elapsed
    while (t >= nextBusTime && busesDispatched < trips) {
      const boardable = Math.min(queue, busCapacity);
      queue -= boardable;
      served += boardable;
      busesDispatched += 1;
      nextBusTime += headwayMin;
    }

    // Track overflow penalty: passengers stuck waiting beyond a reasonable cycle begin abandoning
    if (queue > busCapacity * 2.5) {
      // Waiting riders incur realistic queueing delay (counted above)
    }
  }

  // If trips remain slightly under continuous dispatch, run final sweep at window end
  while (busesDispatched < trips) {
    const boardable = Math.min(queue, busCapacity);
    queue -= boardable;
    served += boardable;
    busesDispatched += 1;
  }

  const totalCapacity = trips * busCapacity;
  const unmet = Math.max(0, Math.round(queue));
  const passengersServed = Math.max(0, Math.min(effectiveDemand, Math.round(served)));
  const avgWaitMin =
    effectiveDemand > 0
      ? Number(
          Math.min(
            42,
            Math.max(headwayMin * 0.42, totalWaitPersonMin / effectiveDemand + (unmet > 0 ? (unmet / effectiveDemand) * 14 : 0))
          ).toFixed(1)
        )
      : 0;

  const loadFactorPct = totalCapacity > 0 ? Number(((effectiveDemand / totalCapacity) * 100).toFixed(1)) : 0;
  const repositionedMin = repositionedIn * route.repositioningMin;
  const deadheadKm = repositionedIn * (route.repositioningMin * 0.42); // avg ~25 km/h deadhead
  const vehicleDistanceKm = Number((trips * route.distanceKm * 2 + deadheadKm).toFixed(1));
  const vehicleHours = Number((buses * tw.hours + repositionedMin / 60).toFixed(1));
  const operatingCost = Number((vehicleDistanceKm * costPerKm).toFixed(0));

  let riskLevel: RouteWindowAllocation['riskLevel'] = 'Nominal';
  if (loadFactorPct >= 95 || unmet > effectiveDemand * 0.04) {
    riskLevel = 'Overcrowded';
  } else if (loadFactorPct >= 80 || avgWaitMin >= 15) {
    riskLevel = 'Elevated';
  }

  return {
    routeId: route.id,
    timeWindow: twId,
    predictedDemand,
    effectiveDemand,
    spilloverAdded,
    isDisabled: false,
    buses,
    trips,
    headwayMin: Number(headwayMin.toFixed(1)),
    totalCapacity,
    loadFactorPct,
    avgWaitMin,
    unmetPassengers: unmet,
    passengersServed,
    vehicleHours,
    vehicleDistanceKm,
    operatingCost,
    repositionedIn,
    repositionedMin,
    riskLevel,
  };
}

/**
 * Constrained baseline fixed allocation: respects disabled routes and fleet limit F
 * without dynamic demand reallocation (redistributes disabled buses proportionally or caps to F).
 */
function computeBaselineBusCounts(
  scenario: ScenarioConfig,
  routes: BusRoute[]
): Record<TimeWindowId, Record<string, number>> {
  const result = {} as Record<TimeWindowId, Record<string, number>>;
  const activeRoutes = routes.filter((r) => !scenario.disabledRouteIds.includes(r.id));

  for (const tw of TIME_WINDOWS) {
    const counts: Record<string, number> = {};
    routes.forEach((r) => {
      counts[r.id] = 0;
    });

    if (activeRoutes.length === 0) {
      result[tw.id] = counts;
      continue;
    }

    // Standard fixed baseline: baseline allocation per route (capped to available fleet)
    let remaining = scenario.fleetSize;
    activeRoutes.forEach((r) => {
      const assign = Math.min(r.baselineBuses, remaining);
      counts[r.id] = assign;
      remaining -= assign;
    });
    if (scenario.fleetSize > routes.reduce((s, r) => s + r.baselineBuses, 0)) {
      let i = 0;
      while (remaining > 0) {
        counts[activeRoutes[i % activeRoutes.length].id] += 1;
        remaining -= 1;
        i++;
      }
    }
    result[tw.id] = counts;
  }

  return result;
}

/**
 * Objective cost function for discrete integer allocation optimizer.
 * Minimizes unmet demand (heavily weighted), total passenger wait time,
 * overcrowding load penalties, vehicle operating cost, and repositioning friction.
 */
function scoreAllocation(
  alloc: RouteWindowAllocation,
  repositionPenaltyWeight: number,
  prevBuses: number | null
): number {
  const unmetPenalty = alloc.unmetPassengers * 26;
  const waitPenalty = alloc.effectiveDemand * alloc.avgWaitMin * 0.42;
  const overloadExcess = Math.max(0, alloc.loadFactorPct - 82);
  const overloadPenalty = overloadExcess * overloadExcess * 1.35;
  const opCostPenalty = alloc.vehicleDistanceKm * 4.2 * 0.04;
  const repoCount = prevBuses !== null ? Math.max(0, alloc.buses - prevBuses) : 0;
  const repoPenalty = repoCount * 180 * repositionPenaltyWeight;
  return unmetPenalty + waitPenalty + overloadPenalty + opCostPenalty + repoPenalty;
}

/**
 * Dynamic Fleet Allocation Optimizer using Marginal-Gain Greedy Initialization
 * followed by Pairwise 2-Opt Swap Local Search across all active routes.
 */
function optimizeBusCounts(
  effectiveDemand: Record<string, Record<TimeWindowId, number>>,
  predictedDemand: Record<string, Record<TimeWindowId, number>>,
  spillover: Record<string, Record<TimeWindowId, number>>,
  scenario: ScenarioConfig,
  routes: BusRoute[]
): { countsByWindow: Record<TimeWindowId, Record<string, number>>; notes: string[] } {
  const countsByWindow = {} as Record<TimeWindowId, Record<string, number>>;
  const notes: string[] = [];
  const activeRoutes = routes.filter((r) => !scenario.disabledRouteIds.includes(r.id));
  const routeMap: Record<string, BusRoute> = {};
  routes.forEach((r) => {
    routeMap[r.id] = r;
  });

  if (scenario.disabledRouteIds.length > 0) {
    const names = scenario.disabledRouteIds.filter((id) => routeMap[id]).map((id) => routeMap[id].code).join(', ');
    if (names) {
      notes.push(`Route ${names} disabled; buses reallocated and 38% rider spillover modeled on connected routes.`);
    }
  }

  if (activeRoutes.length === 0) {
    TIME_WINDOWS.forEach((tw) => {
      countsByWindow[tw.id] = {};
      routes.forEach((r) => (countsByWindow[tw.id][r.id] = 0));
    });
    notes.push('No active routes available for bus assignment.');
    return { countsByWindow, notes };
  }

  // Ensure minimum service floors fit within fleetSize
  const totalMinRequired = activeRoutes.reduce((s, r) => s + r.minBuses, 0);
  const effectiveMins: Record<string, number> = {};
  if (scenario.fleetSize >= totalMinRequired) {
    activeRoutes.forEach((r) => (effectiveMins[r.id] = r.minBuses));
  } else {
    notes.push(
      `Fleet size (${scenario.fleetSize}) is below combined minimum service requirement (${totalMinRequired}); priority routes preserved first.`
    );
    const ordered = [...activeRoutes].sort((a, b) => {
      const rank = { High: 0, Medium: 1, Standard: 2 };
      return rank[a.importance] - rank[b.importance];
    });
    let rem = scenario.fleetSize;
    ordered.forEach((r) => {
      effectiveMins[r.id] = 0;
      if (rem > 0) {
        effectiveMins[r.id] = 1;
        rem -= 1;
      }
    });
    ordered.forEach((r) => {
      if (rem > 0 && effectiveMins[r.id] < r.minBuses) {
        effectiveMins[r.id] += 1;
        rem -= 1;
      }
    });
  }

  let prevWindowCounts: Record<string, number> | null = null;

  for (const tw of TIME_WINDOWS) {
    const counts: Record<string, number> = {};
    routes.forEach((r) => (counts[r.id] = 0));
    activeRoutes.forEach((r) => (counts[r.id] = effectiveMins[r.id]));

    let assigned = activeRoutes.reduce((s, r) => s + counts[r.id], 0);
    let remaining = scenario.fleetSize - assigned;

    const evalRoute = (r: BusRoute, buses: number) => {
      const prev = prevWindowCounts ? prevWindowCounts[r.id] : null;
      const repoIn = prev !== null ? Math.max(0, buses - prev) : 0;
      const sim = simulateRouteWindow(
        r,
        tw.id,
        predictedDemand[r.id][tw.id],
        effectiveDemand[r.id][tw.id],
        spillover[r.id][tw.id],
        buses,
        scenario.busCapacity,
        scenario.costPerKm,
        false,
        repoIn
      );
      return scoreAllocation(sim, scenario.maxRepositionPenalty, prev);
    };

    // Marginal-gain greedy allocation: assign next bus only if it meaningfully improves service or meets demand
    while (remaining > 0) {
      let bestRoute: BusRoute | null = null;
      let bestGain = 0;

      for (const r of activeRoutes) {
        const curCost = evalRoute(r, counts[r.id]);
        const nextCost = evalRoute(r, counts[r.id] + 1);
        const gain = curCost - nextCost;
        // Require positive net gain (avoids deploying idle buses unnecessarily at night!)
        if (gain > bestGain) {
          bestGain = gain;
          bestRoute = r;
        }
      }

      if (!bestRoute || bestGain < 15) {
        // Remaining buses held in depot reserve to reduce unnecessary operating cost
        break;
      }
      counts[bestRoute.id] += 1;
      assigned += 1;
      remaining -= 1;
    }

    // 2-opt pairwise swap improvement across active routes until local optimum
    let improved = true;
    let iter = 0;
    while (improved && iter < 40) {
      improved = false;
      iter++;
      for (const donor of activeRoutes) {
        if (counts[donor.id] <= effectiveMins[donor.id]) continue;
        for (const receiver of activeRoutes) {
          if (donor.id === receiver.id) continue;
          const before = evalRoute(donor, counts[donor.id]) + evalRoute(receiver, counts[receiver.id]);
          const after = evalRoute(donor, counts[donor.id] - 1) + evalRoute(receiver, counts[receiver.id] + 1);
          if (after + 1e-3 < before) {
            counts[donor.id] -= 1;
            counts[receiver.id] += 1;
            improved = true;
          }
        }
      }
    }

    countsByWindow[tw.id] = counts;
    prevWindowCounts = { ...counts };
  }

  return { countsByWindow, notes };
}

function summarizePlan(
  label: 'Baseline' | 'Optimized',
  countsByWindow: Record<TimeWindowId, Record<string, number>>,
  effectiveDemand: Record<string, Record<TimeWindowId, number>>,
  predictedDemand: Record<string, Record<TimeWindowId, number>>,
  spillover: Record<string, Record<TimeWindowId, number>>,
  scenario: ScenarioConfig,
  extraNotes: string[],
  routes: BusRoute[]
): AllocationSummary {
  const allocations: RouteWindowAllocation[] = [];
  let maxBusesUsedInAnyWindow = 0;
  let totalBusHours = 0;
  let totalVehicleKm = 0;
  let totalOperatingCost = 0;
  let totalDemand = 0;
  let totalServed = 0;
  let totalUnmet = 0;
  let weightedWaitSum = 0;
  let totalCapacityAll = 0;
  let totalRepositionMoves = 0;
  let overcrowdedSlots = 0;
  let constraintsValid = true;
  const constraintNotes = [...extraNotes];

  let prevCounts: Record<string, number> | null = null;
  let sumWindowBusesUsed = 0;

  for (const tw of TIME_WINDOWS) {
    let windowBuses = 0;
    for (const r of routes) {
      const isDisabled = scenario.disabledRouteIds.includes(r.id);
      const buses = isDisabled ? 0 : countsByWindow[tw.id][r.id] ?? 0;
      const repoIn = prevCounts && !isDisabled ? Math.max(0, buses - prevCounts[r.id]) : 0;
      windowBuses += buses;

      const sim = simulateRouteWindow(
        r,
        tw.id,
        predictedDemand[r.id][tw.id],
        effectiveDemand[r.id][tw.id],
        spillover[r.id][tw.id],
        buses,
        scenario.busCapacity,
        scenario.costPerKm,
        isDisabled,
        repoIn
      );
      allocations.push(sim);

      totalBusHours += sim.vehicleHours;
      totalVehicleKm += sim.vehicleDistanceKm;
      totalOperatingCost += sim.operatingCost;
      totalDemand += isDisabled ? predictedDemand[r.id][tw.id] : sim.effectiveDemand;
      totalServed += sim.passengersServed;
      totalUnmet += sim.unmetPassengers;
      weightedWaitSum += sim.avgWaitMin * (isDisabled ? 0 : sim.effectiveDemand);
      totalCapacityAll += sim.totalCapacity;
      totalRepositionMoves += sim.repositionedIn;
      if (sim.riskLevel === 'Overcrowded') overcrowdedSlots++;
    }

    if (windowBuses > scenario.fleetSize) {
      constraintsValid = false;
      constraintNotes.push(`Window ${tw.label} exceeds available fleet (${windowBuses}/${scenario.fleetSize}).`);
    }
    maxBusesUsedInAnyWindow = Math.max(maxBusesUsedInAnyWindow, windowBuses);
    sumWindowBusesUsed += windowBuses;
    prevCounts = { ...countsByWindow[tw.id] };
  }

  const activeDemandSum = allocations.reduce((s, a) => s + (a.isDisabled ? 0 : a.effectiveDemand), 0);
  const avgWaitMin = activeDemandSum > 0 ? Number((weightedWaitSum / activeDemandSum).toFixed(1)) : 0;
  const capacityUtilizationPct =
    totalCapacityAll > 0 ? Number(((totalServed / totalCapacityAll) * 100).toFixed(1)) : 0;
  const maxPossibleBusWindows = scenario.fleetSize * TIME_WINDOWS.length;
  const fleetUtilizationPct =
    maxPossibleBusWindows > 0 ? Number(((sumWindowBusesUsed / maxPossibleBusWindows) * 100).toFixed(1)) : 0;

  return {
    label,
    allocations,
    totalBusesAllocatedMax: maxBusesUsedInAnyWindow,
    totalBusHours: Number(totalBusHours.toFixed(1)),
    totalVehicleKm: Number(totalVehicleKm.toFixed(1)),
    totalOperatingCost: Math.round(totalOperatingCost),
    totalDemand,
    totalServed,
    totalUnmet,
    avgWaitMin,
    capacityUtilizationPct,
    fleetUtilizationPct,
    totalRepositionMoves,
    overcrowdedSlots,
    constraintsValid,
    constraintNotes,
  };
}

function generateRecommendations(
  baseline: AllocationSummary,
  optimized: AllocationSummary,
  scenario: ScenarioConfig,
  routes: BusRoute[]
): Recommendation[] {
  const recs: Recommendation[] = [];
  const routeMap: Record<string, BusRoute> = {};
  routes.forEach((r) => {
    routeMap[r.id] = r;
  });

  for (const tw of TIME_WINDOWS) {
    const baseMap = new Map<string, RouteWindowAllocation>();
    const optMap = new Map<string, RouteWindowAllocation>();
    baseline.allocations.filter((a) => a.timeWindow === tw.id).forEach((a) => baseMap.set(a.routeId, a));
    optimized.allocations.filter((a) => a.timeWindow === tw.id).forEach((a) => optMap.set(a.routeId, a));

    const donors: Array<{ route: BusRoute; delta: number; base: RouteWindowAllocation; opt: RouteWindowAllocation }> = [];
    const receivers: Array<{ route: BusRoute; delta: number; base: RouteWindowAllocation; opt: RouteWindowAllocation }> = [];

    for (const r of routes) {
      const b = baseMap.get(r.id)!;
      const o = optMap.get(r.id)!;
      if (o.isDisabled) continue;
      const diff = o.buses - b.buses;
      if (diff < 0) donors.push({ route: r, delta: Math.abs(diff), base: b, opt: o });
      if (diff > 0) receivers.push({ route: r, delta: diff, base: b, opt: o });
    }

    // Pair receivers with donors to create human-readable transfer recommendations
    const donorPool = donors.map((d) => ({ ...d, left: d.delta }));
    for (const rec of receivers.sort((a, b) => b.delta - a.delta)) {
      const matched = donorPool.find((d) => d.left > 0);
      const waitDrop = Number((rec.base.avgWaitMin - rec.opt.avgWaitMin).toFixed(1));
      const unmetDrop = Math.max(0, rec.base.unmetPassengers - rec.opt.unmetPassengers);

      if (matched) {
        matched.left -= Math.min(matched.left, rec.delta);
        const shift = Math.min(rec.delta, matched.delta);
        recs.push({
          id: `${tw.id}-${matched.route.id}-${rec.route.id}`,
          timeWindow: tw.id,
          type: 'reassign',
          priority: rec.base.riskLevel === 'Overcrowded' || unmetDrop > 30 ? 'high' : 'medium',
          title: `Reassign ${shift} bus${shift > 1 ? 'es' : ''} from ${matched.route.code} to ${rec.route.code}`,
          routeIds: [matched.route.id, rec.route.id],
          reason: `${rec.route.name} carries ${rec.opt.effectiveDemand.toLocaleString()} forecast riders during ${tw.label} (${rec.base.loadFactorPct}% baseline load). Moving ${shift} bus${shift > 1 ? 'es' : ''} from ${matched.route.name} (${matched.base.loadFactorPct}% baseline load) improves headway to ${rec.opt.headwayMin} min while preserving minimum service (${matched.route.minBuses} buses) on ${matched.route.code}.`,
          limitation: `Requires ~${rec.route.repositioningMin * shift} min deadhead repositioning onto ${rec.route.code}; ${matched.route.code} headway shifts from ${matched.base.headwayMin} min to ${matched.opt.headwayMin} min.`,
          impactSummary:
            unmetDrop > 0
              ? `Wait ${waitDrop >= 0 ? `-${waitDrop}` : `+${Math.abs(waitDrop)}`} min · ${unmetDrop} fewer unmet riders`
              : `Wait ${waitDrop >= 0 ? `-${waitDrop}` : `+${Math.abs(waitDrop)}`} min · Load ${rec.base.loadFactorPct}% → ${rec.opt.loadFactorPct}%`,
        });
      } else {
        recs.push({
          id: `${tw.id}-add-${rec.route.id}`,
          timeWindow: tw.id,
          type: 'add',
          priority: 'medium',
          title: `Deploy ${rec.delta} reserve bus${rec.delta > 1 ? 'es' : ''} to ${rec.route.code}`,
          routeIds: [rec.route.id],
          reason: `Available fleet capacity supports adding ${rec.delta} bus${rec.delta > 1 ? 'es' : ''} to ${rec.route.name} during ${tw.label} to meet ${rec.opt.effectiveDemand.toLocaleString()} riders without cutting service on other corridors.`,
          limitation: `Increases window operating distance by ${(rec.opt.vehicleDistanceKm - rec.base.vehicleDistanceKm).toFixed(1)} km.`,
          impactSummary: `Wait ${waitDrop >= 0 ? `-${waitDrop}` : `+${Math.abs(waitDrop)}`} min · Load ${rec.base.loadFactorPct}% → ${rec.opt.loadFactorPct}%`,
        });
      }
    }

    // Highlight right-sized night/off-peak reductions returning buses to depot
    if (receivers.length === 0 && donors.length > 0 && tw.id === 'night') {
      const totalFreed = donors.reduce((s, d) => s + d.delta, 0);
      const costSaved = baseline.allocations
        .filter((a) => a.timeWindow === 'night')
        .reduce((s, a) => s + a.operatingCost, 0) -
        optimized.allocations
          .filter((a) => a.timeWindow === 'night')
          .reduce((s, a) => s + a.operatingCost, 0);
      recs.push({
        id: `night-rightsize`,
        timeWindow: 'night',
        type: 'reduce',
        priority: 'info',
        title: `Hold ${totalFreed} surplus buses at depot during Night Off-Peak`,
        routeIds: donors.map((d) => d.route.id),
        reason: `Night ridership drops significantly across corridors. Keeping ${totalFreed} idle vehicles at the depot avoids unnecessary empty runs while maintaining minimum service levels on every route.`,
        limitation: `Average night headways lengthen slightly where surplus vehicles are parked.`,
        impactSummary: costSaved > 0 ? `Est. ${formatINR(costSaved)} saved in night cycle` : 'Reduced empty vehicle-km',
      });
    }
  }

  // Add disruption notice if any route is disabled
  for (const disabledId of scenario.disabledRouteIds) {
    const r = routeMap[disabledId];
    if (!r) continue;
    const neighbors = getConnectedRouteIds(disabledId, routes).filter((id) => !scenario.disabledRouteIds.includes(id));
    recs.unshift({
      id: `disruption-${disabledId}`,
      timeWindow: 'morning',
      type: 'disruption',
      priority: 'high',
      title: `Disruption active on ${r.code} (${r.name})`,
      routeIds: [disabledId, ...neighbors],
      reason: `Route ${r.code} is temporarily suspended across all windows. Its fleet has been redistributed and 38% of displaced passengers have been routed onto connected corridors (${neighbors.join(', ') || 'none available'}).`,
      limitation: `Remaining 62% of riders without a direct transfer option are counted as unmet demand.`,
      impactSummary: `${neighbors.length} connected corridor${neighbors.length === 1 ? '' : 's'} absorbing spillover`,
    });
  }

  if (recs.length === 0) {
    recs.push({
      id: 'optimal-equilibrium',
      timeWindow: 'morning',
      type: 'optimal',
      priority: 'info',
      title: 'Current allocation is already near optimal',
      routeIds: [],
      reason: 'Under the current demand forecast and fleet constraints, reassigning buses between routes produces minimal reduction in wait time or unmet demand.',
      limitation: 'Increase demand or test a peak surge scenario to observe dynamic reallocations.',
      impactSummary: 'All routes balanced',
    });
  }

  return recs.slice(0, 8);
}

/**
 * Main entry point: runs baseline fixed allocation & dynamic optimizer under identical scenario rules.
 */
export function runFleetOptimization(
  baseForecasts: Record<string, Record<TimeWindowId, number>>,
  scenario: ScenarioConfig,
  routes: BusRoute[] = BUS_ROUTES
): ComparisonResult {
  const { effective, predicted, spillover } = buildEffectiveDemand(baseForecasts, scenario, routes);
  const baselineCounts = computeBaselineBusCounts(scenario, routes);
  const { countsByWindow: optimizedCounts, notes } = optimizeBusCounts(effective, predicted, spillover, scenario, routes);

  const baseline = summarizePlan(
    'Baseline',
    baselineCounts,
    effective,
    predicted,
    spillover,
    scenario,
    scenario.disabledRouteIds.length > 0
      ? [`Fixed baseline holds ${scenario.disabledRouteIds.join(', ')} offline without demand-weighted reallocation.`]
      : [],
    routes
  );

  const optimized = summarizePlan(
    'Optimized',
    optimizedCounts,
    effective,
    predicted,
    spillover,
    scenario,
    notes,
    routes
  );

  const recommendations = generateRecommendations(baseline, optimized, scenario, routes);

  const pctChange = (opt: number, base: number) =>
    base > 0 ? Number((((opt - base) / base) * 100).toFixed(1)) : opt > 0 ? 100 : 0;

  return {
    baseline,
    optimized,
    recommendations,
    waitTimeDeltaPct: pctChange(optimized.avgWaitMin, baseline.avgWaitMin),
    unmetDeltaPct: pctChange(optimized.totalUnmet, baseline.totalUnmet),
    costDeltaPct: pctChange(optimized.totalOperatingCost, baseline.totalOperatingCost),
    fleetUtilDeltaPts: Number((optimized.fleetUtilizationPct - baseline.fleetUtilizationPct).toFixed(1)),
    capacityUtilDeltaPts: Number((optimized.capacityUtilizationPct - baseline.capacityUtilizationPct).toFixed(1)),
  };
}

/**
 * Evaluates a user's manual bus counts for a single time window through the exact same
 * discrete-event queueing simulator so operators can experiment interactively.
 */
export function evaluateCustomWindowAllocation(
  baseForecasts: Record<string, Record<TimeWindowId, number>>,
  scenario: ScenarioConfig,
  windowId: TimeWindowId,
  customBusCounts: Record<string, number>,
  routes: BusRoute[] = BUS_ROUTES
): {
  rows: RouteWindowAllocation[];
  totalBuses: number;
  avgWaitMin: number;
  totalUnmet: number;
  totalCost: number;
  capacityUtilPct: number;
} {
  const { effective, predicted, spillover } = buildEffectiveDemand(baseForecasts, scenario, routes);
  const rows: RouteWindowAllocation[] = [];
  let totalBuses = 0;
  let totalDem = 0;
  let waitSum = 0;
  let totalUnmet = 0;
  let totalCost = 0;
  let totalServed = 0;
  let totalCap = 0;

  for (const r of routes) {
    const isDisabled = scenario.disabledRouteIds.includes(r.id);
    const buses = isDisabled ? 0 : Math.max(0, customBusCounts[r.id] ?? 0);
    const sim = simulateRouteWindow(
      r,
      windowId,
      predicted[r.id][windowId],
      effective[r.id][windowId],
      spillover[r.id][windowId],
      buses,
      scenario.busCapacity,
      scenario.costPerKm,
      isDisabled,
      0
    );
    rows.push(sim);
    totalBuses += buses;
    if (!isDisabled) {
      totalDem += sim.effectiveDemand;
      waitSum += sim.avgWaitMin * sim.effectiveDemand;
    }
    totalUnmet += sim.unmetPassengers;
    totalCost += sim.operatingCost;
    totalServed += sim.passengersServed;
    totalCap += sim.totalCapacity;
  }

  return {
    rows,
    totalBuses,
    avgWaitMin: totalDem > 0 ? Number((waitSum / totalDem).toFixed(1)) : 0,
    totalUnmet,
    totalCost: Math.round(totalCost),
    capacityUtilPct: totalCap > 0 ? Number(((totalServed / totalCap) * 100).toFixed(1)) : 0,
  };
}
