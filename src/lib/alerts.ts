import { BUS_ROUTES, TIME_WINDOW_MAP } from '../data/networkData';
import { BusRoute, ComparisonResult, ScenarioConfig, ScreenId } from '../types/transit';
import { formatINR } from './currency';

export type AlertSeverity = 'critical' | 'warning' | 'info';

export interface OperationalAlert {
  id: string;
  severity: AlertSeverity;
  title: string;
  message: string;
  actionLabel: string;
  targetScreen: ScreenId;
  targetRouteId?: string;
}

/**
 * Evaluates live network allocations and scenario settings to surface
 * concrete, actionable alert messages whenever operator intervention is needed.
 */
export function computeOperationalAlerts(
  scenario: ScenarioConfig,
  comparison: ComparisonResult,
  routes: BusRoute[] = BUS_ROUTES
): OperationalAlert[] {
  const alerts: OperationalAlert[] = [];
  const routeMap: Record<string, BusRoute> = {};
  routes.forEach((r) => {
    routeMap[r.id] = r;
  });
  const activeRoutes = routes.filter((r) => !scenario.disabledRouteIds.includes(r.id));
  const minRequired = activeRoutes.reduce((sum, r) => sum + r.minBuses, 0);

  // 1. Disrupted / closed corridors
  for (const routeId of scenario.disabledRouteIds) {
    const route = routeMap[routeId];
    if (!route) continue;
    alerts.push({
      id: `disruption-${routeId}`,
      severity: 'critical',
      title: `Action needed: ${route.code} (${route.name}) is closed`,
      message: `Displaced riders are spilling onto neighboring corridors. Reopen ${route.code} or verify diversion coverage on the map.`,
      actionLabel: 'Open Route Map',
      targetScreen: 'network',
      targetRouteId: routeId,
    });
  }

  // 2. Fleet below combined minimum service requirement
  if (activeRoutes.length > 0 && scenario.fleetSize < minRequired) {
    alerts.push({
      id: `fleet-shortage-${scenario.fleetSize}`,
      severity: 'critical',
      title: `Fleet shortage: ${scenario.fleetSize} of ${minRequired} minimum buses available`,
      message: `Available buses cannot cover minimum headway floors on all ${activeRoutes.length} active corridors. Increase fleet size or temporarily suspend a low-demand route.`,
      actionLabel: 'Adjust in Simulator',
      targetScreen: 'simulator',
    });
  }

  // 3. Severe overcrowding / unmet passengers remaining in recommended plan
  const overcrowdedSlots = comparison.optimized.allocations
    .filter((a) => !a.isDisabled && a.riskLevel === 'Overcrowded')
    .sort((a, b) => b.unmetPassengers - a.unmetPassengers || b.loadFactorPct - a.loadFactorPct);

  if (overcrowdedSlots.length > 0) {
    const worst = overcrowdedSlots[0];
    const route = routeMap[worst.routeId];
    const tw = TIME_WINDOW_MAP[worst.timeWindow];
    const moreText =
      overcrowdedSlots.length > 1 ? ` (+${overcrowdedSlots.length - 1} more slot${overcrowdedSlots.length > 2 ? 's' : ''})` : '';
    const isHighLoad = worst.loadFactorPct >= 95;
    alerts.push({
      id: `overcrowded-${worst.routeId}-${worst.timeWindow}-${overcrowdedSlots.length}`,
      severity: worst.unmetPassengers >= 80 || worst.loadFactorPct >= 115 ? 'critical' : 'warning',
      title: isHighLoad
        ? `Overcrowding alert on ${route?.code ?? worst.routeId} (${tw?.shortLabel ?? worst.timeWindow})${moreText}`
        : `Unmet riders alert on ${route?.code ?? worst.routeId} (${tw?.shortLabel ?? worst.timeWindow})${moreText}`,
      message: isHighLoad
        ? `${worst.unmetPassengers.toLocaleString()} riders unable to board at ${worst.loadFactorPct}% load factor. Add reserve buses or increase bus capacity.`
        : `${worst.unmetPassengers.toLocaleString()} riders left waiting at ${worst.loadFactorPct}% avg load. Adjust dispatch spacing or add a trip.`,
      actionLabel: 'Open Optimizer',
      targetScreen: 'optimizer',
    });
  }

  // 4. Current schedule significantly underperforming vs recommended plan
  const unmetSaved = comparison.baseline.totalUnmet - comparison.optimized.totalUnmet;
  const waitSaved = Number((comparison.baseline.avgWaitMin - comparison.optimized.avgWaitMin).toFixed(1));
  if (unmetSaved >= 25 || comparison.baseline.overcrowdedSlots > comparison.optimized.overcrowdedSlots) {
    alerts.push({
      id: `rebalance-${unmetSaved}`,
      severity: 'warning',
      title: `Rebalance recommended across corridors`,
      message: `Current fixed allocation leaves ${unmetSaved.toLocaleString()} more riders unable to board. Switching to the suggested plan cuts avg wait by ${waitSaved > 0 ? `${waitSaved} min` : '0 min'}.`,
      actionLabel: 'Review Optimizer',
      targetScreen: 'optimizer',
    });
  }

  // 5. High average waiting time across the network
  if (comparison.optimized.avgWaitMin >= 14) {
    alerts.push({
      id: `high-wait-${Math.round(comparison.optimized.avgWaitMin)}`,
      severity: 'warning',
      title: `High passenger wait time (${comparison.optimized.avgWaitMin} min avg)`,
      message: `Average waiting time exceeds the 14-minute target across active Vizag routes. Test adding peak buses in the simulator.`,
      actionLabel: 'Open Simulator',
      targetScreen: 'simulator',
    });
  }

  // 6. Significant estimated operating cost increase (in INR)
  if (comparison.costDeltaPct > 8) {
    alerts.push({
      id: `cost-jump-${Math.round(comparison.costDeltaPct)}`,
      severity: 'warning',
      title: `Estimated cost up +${comparison.costDeltaPct}% (${formatINR(comparison.optimized.totalOperatingCost)})`,
      message: `Operating cost rose from ${formatINR(comparison.baseline.totalOperatingCost)} to ${formatINR(comparison.optimized.totalOperatingCost)}. Check off-peak runs before approving.`,
      actionLabel: 'View Analytics',
      targetScreen: 'analytics',
    });
  }

  const order: Record<AlertSeverity, number> = { critical: 0, warning: 1, info: 2 };
  return alerts.sort((a, b) => order[a.severity] - order[b.severity]);
}
