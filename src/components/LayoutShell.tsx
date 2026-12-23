import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  BarChart3,
  Bell,
  Bus,
  CheckCircle2,
  Download,
  Info,
  LayoutDashboard,
  Map as MapIcon,
  Menu,
  Settings2,
  SlidersHorizontal,
  TrendingUp,
  X,
} from 'lucide-react';
import { OperationalAlert } from '../lib/alerts';
import { ScenarioConfig, ScreenId } from '../types/transit';

export interface ToastNotification {
  id: number;
  severity: 'critical' | 'warning' | 'success' | 'info';
  title: string;
  message?: string;
  actionLabel?: string;
  targetScreen?: ScreenId;
  targetRouteId?: string;
}

interface LayoutShellProps {
  activeScreen: ScreenId;
  onSelectScreen: (screen: ScreenId) => void;
  onAlertAction?: (screen: ScreenId, routeId?: string) => void;
  scenario: ScenarioConfig;
  datasetSourceLabel: string;
  onExportAllocation: () => void;
  alerts: OperationalAlert[];
  dismissedAlertIds: Record<string, boolean>;
  onDismissAlert: (id: string) => void;
  onResetDismissedAlerts: () => void;
  toast?: ToastNotification | null;
  onDismissToast?: () => void;
  children: React.ReactNode;
}

const NAV_ITEMS: Array<{
  id: ScreenId;
  label: string;
  subtitle: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'overview', label: 'Overview', subtitle: 'Daily fleet summary & suggested moves', icon: LayoutDashboard },
  { id: 'forecast', label: 'Demand Prediction', subtitle: 'Ridership forecasts & accuracy checks', icon: TrendingUp },
  { id: 'network', label: 'Route Map', subtitle: 'Live Visakhapatnam corridors on Google Maps', icon: MapIcon },
  { id: 'optimizer', label: 'Fleet Optimizer', subtitle: 'Fine-tune buses per route & time period', icon: Bus },
  { id: 'simulator', label: 'Simulator', subtitle: 'Test surges, closures, and fleet sizes', icon: SlidersHorizontal },
  { id: 'analytics', label: 'Analytics', subtitle: 'Before-and-after performance report', icon: BarChart3 },
  { id: 'manage', label: 'Manage Routes', subtitle: 'Edit areas, bus stops, and corridor routes', icon: Settings2 },
];

export const LayoutShell: React.FC<LayoutShellProps> = ({
  activeScreen,
  onSelectScreen,
  onAlertAction,
  scenario,
  datasetSourceLabel,
  onExportAllocation,
  alerts,
  dismissedAlertIds,
  onDismissAlert,
  onResetDismissedAlerts,
  toast,
  onDismissToast,
  children,
}) => {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [alertsOpen, setAlertsOpen] = useState(false);
  const alertMenuRef = useRef<HTMLDivElement | null>(null);
  const currentMeta = NAV_ITEMS.find((item) => item.id === activeScreen) ?? NAV_ITEMS[0];

  const activeAlerts = alerts.filter((a) => !dismissedAlertIds[a.id]);
  const dismissedCount = alerts.length - activeAlerts.length;
  const criticalCount = activeAlerts.filter((a) => a.severity === 'critical').length;
  const topAlert = activeAlerts[0] ?? null;

  useEffect(() => {
    if (!alertsOpen) return;
    const handleClickOutside = (event: MouseEvent) => {
      if (alertMenuRef.current && !alertMenuRef.current.contains(event.target as Node)) {
        setAlertsOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setAlertsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [alertsOpen]);

  const handleNav = (id: ScreenId) => {
    onSelectScreen(id);
    setMobileOpen(false);
    setAlertsOpen(false);
  };

  const handleAlertTarget = (screen: ScreenId, routeId?: string) => {
    if (onAlertAction) {
      onAlertAction(screen, routeId);
    } else {
      onSelectScreen(screen);
    }
    setMobileOpen(false);
    setAlertsOpen(false);
    onDismissToast?.();
  };

  const sidebarContent = (
    <div className="flex h-full flex-col bg-white text-[#0B1E3D] border-r border-[#E2E8F0]">
      {/* Seamless white brand header featuring the FleetPulse logo */}
      <div className="flex items-center justify-between px-5 py-4 border-b border-[#EDF1F7]">
        <button
          type="button"
          onClick={() => handleNav('overview')}
          className="flex items-center gap-2.5 text-left group focus:outline-none focus-visible:ring-2 focus-visible:ring-[#0066CC] rounded-lg"
        >
          <img
            src="/assets/aistudio/only_logo_221b446f.png"
            alt="FleetPulse logo"
            className="h-10 w-auto object-contain shrink-0 transition-transform duration-200 group-hover:scale-[1.03]"
          />
          <div className="min-w-0 leading-tight">
            <div className="font-display text-[16px] font-bold tracking-tight text-[#0B1E3D] whitespace-nowrap">
              Fleet<span className="text-[#0066CC]">Pulse</span>
            </div>
            <div className="text-[10px] font-medium text-slate-500 whitespace-nowrap">
              Visakhapatnam Transit
            </div>
          </div>
        </button>
        <button
          type="button"
          onClick={() => setMobileOpen(false)}
          className="lg:hidden p-1.5 text-slate-400 hover:text-[#0B1E3D] rounded-md"
          aria-label="Close menu"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      <nav className="flex-1 px-3 py-5 space-y-1 overflow-y-auto" aria-label="Main navigation">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeScreen === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => handleNav(item.id)}
              className={`group w-full flex items-center gap-3 px-3 py-2.5 text-[13.5px] font-medium rounded-lg transition-all duration-200 whitespace-nowrap shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#0066CC] ${
                active
                  ? 'bg-[#EBF4FF] text-[#0052A3] shadow-[inset_0_0_0_1px_rgba(0,102,204,0.14)] translate-x-0.5'
                  : 'text-slate-600 hover:bg-[#F4F7FB] hover:text-[#0B1E3D] hover:translate-x-0.5'
              }`}
            >
              <Icon
                className={`h-[18px] w-[18px] shrink-0 transition-transform duration-200 group-hover:scale-110 ${
                  active ? 'text-[#0066CC]' : 'text-slate-400'
                }`}
              />
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Clean status key and fleet context */}
      <div className="px-5 py-4 border-t border-[#EDF1F7] bg-[#FAFCFF] space-y-3 text-[11px]">
        <div className="space-y-2">
          <div className="text-slate-500 font-semibold">Load status key</div>
          <div className="grid grid-cols-2 gap-y-1.5 gap-x-2 text-slate-600 font-medium">
            <span className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-[#16A34A]" />
              Normal
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-[#D97706]" />
              Busy
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-[#DC2626]" />
              Crowded
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-[#0066CC]" />
              Suggested
            </span>
          </div>
        </div>

        <div className="pt-3 border-t border-[#E6ECF4] space-y-1">
          <div className="tabular-nums font-semibold text-[#0B1E3D]">
            {scenario.fleetSize} buses · {scenario.busCapacity} seats each
          </div>
          <div className="text-slate-500 truncate" title={datasetSourceLabel}>
            {datasetSourceLabel}
          </div>
          <div className="text-slate-400 pt-1">Team NEXUS · Vizag Metro</div>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex bg-[#F3F6FA] text-[#0B1E3D]">
      <aside className="hidden lg:block w-64 shrink-0 sticky top-0 h-screen">
        {sidebarContent}
      </aside>

      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-[#0B1E3D]/40 backdrop-blur-[1px]"
            onClick={() => setMobileOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative w-64 max-w-[82vw] h-full z-10 shadow-xl">{sidebarContent}</aside>
        </div>
      )}

      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-30 h-16 bg-white/95 border-b border-[#E2E8F0] px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              className="lg:hidden p-2 -ml-2 text-slate-600 hover:text-[#0B1E3D] hover:bg-[#F3F6FA] rounded-lg"
              aria-label="Open menu"
            >
              <Menu className="h-5 w-5" />
            </button>
            <img
              src="/assets/aistudio/only_logo_221b446f.png"
              alt=""
              aria-hidden="true"
              className="lg:hidden h-7 w-auto object-contain shrink-0"
            />
            <div className="min-w-0">
              <h1 className="font-display font-bold text-[#0B1E3D] text-[17px] leading-tight truncate">
                {currentMeta.label}
              </h1>
              <p className="hidden sm:block text-xs text-slate-500 truncate">{currentMeta.subtitle}</p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {/* Operational Alerts Bell & Dropdown */}
            <div className="relative" ref={alertMenuRef}>
              <button
                type="button"
                onClick={() => setAlertsOpen((open) => !open)}
                className={`relative inline-flex items-center justify-center h-9 w-9 rounded-lg border bg-white text-[#0B1E3D] hover:bg-[#F3F6FA] transition-colors ${
                  criticalCount > 0
                    ? 'border-[#FCA5A5]'
                    : activeAlerts.length > 0
                      ? 'border-[#FCD34D]'
                      : 'border-[#CBD5E1]'
                }`}
                aria-label={`Alerts (${activeAlerts.length} active)`}
                aria-expanded={alertsOpen}
              >
                <Bell
                  className={`h-4 w-4 ${
                    criticalCount > 0
                      ? 'text-[#DC2626]'
                      : activeAlerts.length > 0
                        ? 'text-[#D97706]'
                        : 'text-slate-600'
                  }`}
                />
                {activeAlerts.length > 0 && (
                  <span
                    className={`absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full text-[10px] font-bold text-white flex items-center justify-center ring-2 ring-white ${
                      criticalCount > 0
                        ? 'bg-[#DC2626] fp-bell-pulse-critical'
                        : 'bg-[#D97706] fp-bell-pulse-warning'
                    }`}
                  >
                    {activeAlerts.length}
                  </span>
                )}
              </button>

              {alertsOpen && (
                <div className="fp-anim-scale fixed left-3 right-3 top-[68px] sm:absolute sm:left-auto sm:right-0 sm:top-full sm:mt-2 sm:w-[390px] sm:max-w-[90vw] bg-white border border-[#DCE4EF] rounded-xl shadow-[0_14px_38px_rgba(11,30,61,0.14)] z-50 overflow-hidden">
                  <div className="px-4 py-3 border-b border-[#EDF1F7] bg-[#F8FAFD] flex items-center justify-between gap-2">
                    <div>
                      <div className="text-xs font-bold text-[#0B1E3D]">Action Alerts</div>
                      <div className="text-[11px] text-slate-500">
                        {activeAlerts.length > 0
                          ? `${activeAlerts.length} action${activeAlerts.length === 1 ? '' : 's'} recommended`
                          : 'No urgent actions right now'}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {dismissedCount > 0 && (
                        <button
                          type="button"
                          onClick={onResetDismissedAlerts}
                          className="text-[11px] font-semibold text-[#0066CC] hover:underline whitespace-nowrap"
                        >
                          Show dismissed ({dismissedCount})
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setAlertsOpen(false)}
                        className="p-1 text-slate-400 hover:text-[#0B1E3D] hover:bg-[#E6ECF4] rounded-md transition-colors"
                        aria-label="Close alerts panel"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="max-h-[360px] overflow-y-auto divide-y divide-[#EDF1F7]">
                    {activeAlerts.length === 0 ? (
                      <div className="px-4 py-7 text-center space-y-1.5">
                        <CheckCircle2 className="h-6 w-6 text-[#16A34A] mx-auto" />
                        <div className="text-xs font-semibold text-[#0B1E3D]">Fleet is running smoothly</div>
                        <p className="text-[11px] text-slate-500">
                          No critical overcrowding, closures, or budget warnings detected.
                        </p>
                      </div>
                    ) : (
                      activeAlerts.map((alert) => {
                        const isCritical = alert.severity === 'critical';
                        return (
                          <div
                            key={alert.id}
                            className={`px-4 py-3.5 flex gap-3 items-start ${
                              isCritical ? 'bg-[#FEF2F2]/40' : 'bg-[#FFFBEB]/40'
                            }`}
                          >
                            {isCritical ? (
                              <AlertCircle className="h-4 w-4 text-[#DC2626] shrink-0 mt-0.5" />
                            ) : (
                              <AlertTriangle className="h-4 w-4 text-[#D97706] shrink-0 mt-0.5" />
                            )}
                            <div className="flex-1 min-w-0 space-y-1.5">
                              <div className="flex items-start justify-between gap-2">
                                <div className="text-xs font-bold text-[#0B1E3D] leading-snug">
                                  {alert.title}
                                </div>
                                <button
                                  type="button"
                                  onClick={() => onDismissAlert(alert.id)}
                                  className="text-slate-400 hover:text-[#0B1E3D] p-0.5 -m-0.5 rounded"
                                  aria-label={`Dismiss ${alert.title}`}
                                >
                                  <X className="h-3.5 w-3.5" />
                                </button>
                              </div>
                              <p className="text-[11px] text-slate-600 leading-relaxed">{alert.message}</p>
                              <button
                                type="button"
                                onClick={() => handleAlertTarget(alert.targetScreen, alert.targetRouteId)}
                                className={`inline-flex items-center px-2.5 py-1 text-[11px] font-semibold rounded-md transition-colors ${
                                  isCritical
                                    ? 'bg-[#DC2626] text-white hover:bg-[#B91C1C]'
                                    : 'bg-[#0066CC] text-white hover:bg-[#0052A3]'
                                }`}
                              >
                                {alert.actionLabel}
                              </button>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              )}
            </div>

            {activeScreen !== 'network' && (
              <button
                type="button"
                onClick={() => handleNav('network')}
                className="fp-btn hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#0052A3] bg-[#EBF4FF] border border-[#BFDBFE] rounded-lg hover:bg-[#DBEAFE] whitespace-nowrap"
              >
                <MapIcon className="h-3.5 w-3.5" />
                <span>Live Map</span>
              </button>
            )}
            <button
              type="button"
              onClick={onExportAllocation}
              className="fp-btn inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-[#0B1E3D] bg-white border border-[#CBD5E1] rounded-lg hover:bg-[#F8FAFC] hover:border-[#94A3B8] whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5 text-slate-500" />
              <span>Export CSV</span>
            </button>
          </div>
        </header>

        <main className="flex-1 px-4 sm:px-6 lg:px-8 py-6 lg:py-8 max-w-[1320px] w-full mx-auto space-y-5">
          {topAlert && (
            <div
              key={topAlert.id}
              role="alert"
              className={`fp-anim-left rounded-xl border px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-[0_1px_2px_rgba(11,30,61,0.04)] ${
                topAlert.severity === 'critical'
                  ? 'bg-[#FEF2F2] border-[#FECACA] text-[#7F1D1D]'
                  : 'bg-[#FFFBEB] border-[#FDE68A] text-[#78350F]'
              }`}
            >
              <div className="flex items-start gap-2.5 min-w-0">
                {topAlert.severity === 'critical' ? (
                  <AlertCircle className="h-4 w-4 text-[#DC2626] shrink-0 mt-0.5" />
                ) : (
                  <AlertTriangle className="h-4 w-4 text-[#D97706] shrink-0 mt-0.5" />
                )}
                <div className="text-xs leading-relaxed min-w-0">
                  <span className="font-bold">{topAlert.title}: </span>
                  <span className={topAlert.severity === 'critical' ? 'text-[#991B1B]' : 'text-[#92400E]'}>
                    {topAlert.message}
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
                {activeAlerts.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setAlertsOpen(true)}
                    className={`px-2.5 py-1.5 text-[11px] font-semibold rounded-lg border transition-colors whitespace-nowrap ${
                      topAlert.severity === 'critical'
                        ? 'border-[#FCA5A5] text-[#991B1B] bg-white/70 hover:bg-white'
                        : 'border-[#FCD34D] text-[#92400E] bg-white/70 hover:bg-white'
                    }`}
                  >
                    +{activeAlerts.length - 1} more
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => handleAlertTarget(topAlert.targetScreen, topAlert.targetRouteId)}
                  className={`px-3 py-1.5 text-[11px] font-semibold rounded-lg text-white transition-colors whitespace-nowrap ${
                    topAlert.severity === 'critical'
                      ? 'bg-[#DC2626] hover:bg-[#B91C1C]'
                      : 'bg-[#D97706] hover:bg-[#B45309]'
                  }`}
                >
                  {topAlert.actionLabel}
                </button>
                <button
                  type="button"
                  onClick={() => onDismissAlert(topAlert.id)}
                  className={`p-1 rounded-md transition-colors ${
                    topAlert.severity === 'critical'
                      ? 'text-[#B91C1C]/70 hover:text-[#7F1D1D] hover:bg-[#FEE2E2]'
                      : 'text-[#B45309]/70 hover:text-[#78350F] hover:bg-[#FEF3C7]'
                  }`}
                  aria-label="Dismiss alert"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}
          <div key={activeScreen} className="fp-anim-up">
            {children}
          </div>
        </main>
      </div>

      {/* Live Toast Notification Popup */}
      {toast && (
        <div
          key={toast.id}
          role={toast.severity === 'critical' ? 'alert' : 'status'}
          aria-live={toast.severity === 'critical' ? 'assertive' : 'polite'}
          className={`fp-anim-toast fixed bottom-5 right-5 z-[60] w-[calc(100vw-2.5rem)] max-w-sm rounded-xl border bg-white p-4 shadow-[0_14px_38px_rgba(11,30,61,0.18)] flex items-start gap-3 ${
            toast.severity === 'critical'
              ? 'border-[#FECACA]'
              : toast.severity === 'warning'
                ? 'border-[#FDE68A]'
                : toast.severity === 'success'
                  ? 'border-[#BBF7D0]'
                  : 'border-[#BFDBFE]'
          }`}
        >
          {toast.severity === 'critical' && (
            <AlertCircle className="h-5 w-5 text-[#DC2626] shrink-0 mt-0.5" />
          )}
          {toast.severity === 'warning' && (
            <AlertTriangle className="h-5 w-5 text-[#D97706] shrink-0 mt-0.5" />
          )}
          {toast.severity === 'success' && (
            <CheckCircle2 className="h-5 w-5 text-[#16A34A] shrink-0 mt-0.5" />
          )}
          {toast.severity === 'info' && (
            <Info className="h-5 w-5 text-[#0066CC] shrink-0 mt-0.5" />
          )}
          <div className="flex-1 min-w-0 space-y-1">
            <div className="text-xs font-bold text-[#0B1E3D] leading-snug">{toast.title}</div>
            {toast.message && (
              <p className="text-[11px] text-slate-600 leading-relaxed">{toast.message}</p>
            )}
            {toast.actionLabel && toast.targetScreen && (
              <div className="pt-1">
                <button
                  type="button"
                  onClick={() => handleAlertTarget(toast.targetScreen!, toast.targetRouteId)}
                  className={`inline-flex items-center px-2.5 py-1 text-[11px] font-semibold rounded-md text-white transition-colors ${
                    toast.severity === 'critical'
                      ? 'bg-[#DC2626] hover:bg-[#B91C1C]'
                      : toast.severity === 'warning'
                        ? 'bg-[#D97706] hover:bg-[#B45309]'
                        : 'bg-[#0066CC] hover:bg-[#0052A3]'
                  }`}
                >
                  {toast.actionLabel}
                </button>
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => onDismissToast?.()}
            className="p-0.5 -m-0.5 text-slate-400 hover:text-[#0B1E3D] rounded-md transition-colors"
            aria-label="Close notification"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
    </div>
  );
};
