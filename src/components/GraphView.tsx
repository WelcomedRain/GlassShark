import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  AppWindow,
  Bell,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Crosshair,
  Expand,
  HelpCircle,
  Info,
  Maximize2,
  Minus,
  Pause,
  Play,
  Search,
  ShieldAlert,
  ShieldBan,
  ShieldCheck,
  X,
} from 'lucide-react';
import { usePersistentState } from '../hooks/usePersistentState';
import {
  FirewallMode,
  NetworkApp,
  SecurityAlert,
  TimeRange,
  TrafficChannel,
  TrafficEventMarker,
  TrafficPoint,
} from '../types/network';
import { DesignLayoutId, ThemeTokens } from '../types/theme';
import type { ByteAccounting } from '../engine/windowsLiveAdapter';
import { formatBytes, formatSpeed, formatTime, SpeedUnit, useSpeedUnit } from '../utils/format';
import { explainAlert, explainAppImpact, explainAppThreat } from '../utils/threatExplainer';
import { AppImpactPanel } from './AppImpactPanel';
import { ThreatExplanationPanel } from './ThreatExplanationPanel';
import { GraphDisplayMode, TrafficGraphCanvas } from './TrafficGraphCanvas';

interface GraphViewProps {
  apps: NetworkApp[];
  alerts: SecurityAlert[];
  history: TrafficPoint[];
  firewallMode: FirewallMode;
  isPaused: boolean;
  isSnoozed?: boolean;
  pausedBufferedSec?: number;
  pausedMissedAlerts?: number;
  tokens: ThemeTokens;
  designLayout: DesignLayoutId;
  viewDensity: 'expanded' | 'focus';
  currentInBps: number;
  currentOutBps: number;
  activeConnections: number;
  activeThreatCount: number;
  unreadAlertsCount?: number;
  focusedAppId: string | null;
  onSetFocusedAppId: (id: string | null) => void;
  onTogglePause: () => void;
  onToggleAppBlock: (appId: string) => void;
  onTrustApp?: (appId: string) => void;
  onToggleHostBlock: (appId: string, hostId: string) => void;
  onBlockAllSuspicious: () => void;
  onInspectApp: (appId: string) => void;
  onAcknowledgeAlert?: (alertId: string) => void;
  onAddIpRule?: (ip: string, note: string) => void;
  onExpandFromFocus?: () => void;
  onOpenAlerts?: () => void;
  isFocusFullscreen?: boolean;
  onToggleFocusFullscreen?: () => void;
  onMinimizeFocus?: () => void;
  /**
   * Decides whether the per-app ribbons are measured or apportioned, which is
   * what the banner above the ribbons has to say. Null in the browser build.
   */
  byteAccounting?: ByteAccounting | null;
}

export const GraphView: React.FC<GraphViewProps> = ({
  apps,
  alerts,
  history,
  firewallMode,
  isPaused,
  isSnoozed = false,
  pausedBufferedSec = 0,
  pausedMissedAlerts = 0,
  tokens,
  designLayout,
  viewDensity,
  currentInBps,
  currentOutBps,
  activeConnections,
  activeThreatCount,
  unreadAlertsCount = 0,
  focusedAppId,
  onSetFocusedAppId,
  onTogglePause,
  onToggleAppBlock,
  onTrustApp,
  onToggleHostBlock,
  onBlockAllSuspicious,
  onInspectApp,
  onAcknowledgeAlert,
  onAddIpRule,
  onExpandFromFocus,
  onOpenAlerts,
  isFocusFullscreen = false,
  onToggleFocusFullscreen,
  onMinimizeFocus,
  byteAccounting = null,
}) => {
  const [speedUnit, setSpeedUnit] = useSpeedUnit();
  const [kpiHeight, setKpiHeight] = usePersistentState<number>(
    'glassshark_graph_kpi_height_v1',
    76
  );
  const [isResizingKpi, setIsResizingKpi] = useState(false);

  const handleStartKpiResize = (e: React.PointerEvent) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = kpiHeight;
    setIsResizingKpi(true);

    const onMove = (ev: PointerEvent) => {
      const next = Math.min(124, Math.max(32, Math.round(startH + (ev.clientY - startY))));
      setKpiHeight(next);
    };
    const onUp = () => {
      setIsResizingKpi(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const [timeRange, setTimeRange] = usePersistentState<TimeRange>(
    'prismwire_graph_timeRange',
    '5m'
  );
  const [channel, setChannel] = usePersistentState<TrafficChannel>(
    'prismwire_graph_channel',
    'all'
  );
  // In / Out is the first-run default; usePersistentState then remembers
  // whichever mode the user last selected, so someone who prefers the
  // apps ribbon opens straight into it.
  const [displayMode, setDisplayMode] = usePersistentState<GraphDisplayMode>(
    'prismwire_graph_displayMode',
    'dual'
  );
  const [appFilter, setAppFilter] = useState('');
  const [onlyRisky, setOnlyRisky] = usePersistentState<boolean>(
    'prismwire_graph_onlyRisky',
    false
  );

  // Individual collapse toggles synced cleanly with viewDensity changes
  const [appsExpanded, setAppsExpanded] = useState(viewDensity === 'expanded');
  const [hostsExpanded, setHostsExpanded] = useState(viewDensity === 'expanded');
  const [explainedAppId, setExplainedAppId] = useState<string | null>(null);
  const [selectedChartMarker, setSelectedChartMarker] = useState<TrafficEventMarker | null>(null);
  const [showFlaggedPanel, setShowFlaggedPanel] = useState(false);

  useEffect(() => {
    if (viewDensity === 'focus') {
      setAppsExpanded(false);
      setHostsExpanded(false);
    } else {
      setAppsExpanded(true);
      setHostsExpanded(true);
    }
  }, [viewDensity]);

  const focusedApp = useMemo(
    () => apps.find((a) => a.id === focusedAppId) ?? null,
    [apps, focusedAppId]
  );

  const flaggedApps = useMemo(() => {
    return apps
      .filter(
        (a) =>
          (a.riskLevel === 'suspicious' || a.riskLevel === 'elevated') &&
          a.firewallState === 'allowed'
      )
      .sort((a, b) => {
        if (a.riskLevel !== b.riskLevel) {
          return a.riskLevel === 'suspicious' ? -1 : 1;
        }
        return b.inBps + b.outBps - (a.inBps + a.outBps);
      });
  }, [apps]);

  const suspiciousCount = useMemo(
    () => flaggedApps.filter((a) => a.riskLevel === 'suspicious').length,
    [flaggedApps]
  );

  useEffect(() => {
    if (flaggedApps.length === 0 && showFlaggedPanel) {
      setShowFlaggedPanel(false);
    }
  }, [flaggedApps.length, showFlaggedPanel]);

  const sortedApps = useMemo(() => {
    const q = appFilter.trim().toLowerCase();
    return [...apps]
      .filter((a) => {
        if (onlyRisky && a.riskLevel === 'safe') return false;
        if (!q) return true;
        return (
          a.name.toLowerCase().includes(q) ||
          a.binaryName.toLowerCase().includes(q) ||
          a.publisher.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const aRisk = a.riskLevel === 'suspicious' && a.firewallState === 'allowed' ? 1 : 0;
        const bRisk = b.riskLevel === 'suspicious' && b.firewallState === 'allowed' ? 1 : 0;
        if (aRisk !== bRisk) return bRisk - aRisk;
        return b.inBps + b.outBps - (a.inBps + a.outBps);
      });
  }, [apps, appFilter, onlyRisky]);

  const activeHosts = useMemo(() => {
    const list: {
      appId: string;
      appName: string;
      appBlocked: boolean;
      hostId: string;
      hostname: string;
      ip: string;
      port: number;
      protocol: string;
      countryCode: string;
      bps: number;
      suspicious: boolean;
      blocked: boolean;
    }[] = [];

    apps.forEach((app) => {
      if (focusedAppId && app.id !== focusedAppId) return;
      app.hosts.forEach((h) => {
        list.push({
          appId: app.id,
          appName: app.name,
          appBlocked: app.firewallState !== 'allowed' || firewallMode === 'block-all',
          hostId: h.id,
          hostname: h.hostname,
          ip: h.ip,
          port: h.port,
          protocol: h.protocol,
          countryCode: h.countryCode,
          bps: h.inBps + h.outBps,
          suspicious: Boolean(h.suspicious),
          blocked: Boolean(h.blocked),
        });
      });
    });

    return list.sort((a, b) => {
      if (a.suspicious !== b.suspicious) return a.suspicious ? -1 : 1;
      return b.bps - a.bps;
    });
  }, [apps, focusedAppId, firewallMode]);

  const isInstrument = designLayout === 'instrument';
  const isFocus = viewDensity === 'focus';
  const isRailSplit = designLayout === 'rail' && !isFocus;

  const panelFrameClass = isInstrument
    ? `border-t ${tokens.border}`
    : `rounded-xl border ${tokens.surface} overflow-hidden`;

  // Header row of selectors (time range, ribbon mode, direction, expand/alerts in focus, pause, simulate threat)
  const selectorRow = (
    <div
      className={`shrink-0 flex flex-wrap items-center justify-between gap-2.5 ${
        isFocus
          ? `border-b ${tokens.border} px-4 py-2.5`
          : isInstrument
            ? `py-3 border-b ${tokens.border}`
            : `border-b ${tokens.border} px-4 py-3`
      }`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <div
          className={`inline-flex items-center rounded-md p-0.5 ${tokens.segmentedBg}`}
          role="group"
          aria-label="Graph time range"
        >
          {(['5m', '15m', '1h', '24h'] as TimeRange[]).map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => setTimeRange(r)}
              className={`rounded px-2.5 py-1 font-mono text-xs font-medium whitespace-nowrap transition-colors ${
                timeRange === r
                  ? tokens.segmentedActive
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              {r}
            </button>
          ))}
        </div>

        <div
          className={`inline-flex items-center rounded-md p-0.5 ${tokens.segmentedBg}`}
          role="group"
          aria-label="Graph visualization mode"
        >
          <button
            type="button"
            onClick={() => setDisplayMode('stacked')}
            className={`rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
              displayMode === 'stacked'
                ? tokens.segmentedActive
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            Apps Ribbon
          </button>
          <button
            type="button"
            onClick={() => setDisplayMode('dual')}
            className={`rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
              displayMode === 'dual'
                ? tokens.segmentedActive
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            In / Out
          </button>
        </div>

        <div
          className={`inline-flex items-center rounded-md p-0.5 ${tokens.segmentedBg}`}
          role="group"
          aria-label="Traffic direction filter"
        >
          {(
            [
              { id: 'all', label: 'All' },
              { id: 'inbound', label: 'Inbound' },
              { id: 'outbound', label: 'Outbound' },
            ] as { id: TrafficChannel; label: string }[]
          ).map((item) => {
            const isActive = channel === item.id;
            const colorCls =
              item.id === 'inbound'
                ? isActive
                  ? 'bg-sky-500/15 text-sky-700 shadow-xs ring-1 ring-inset ring-sky-500/35 dark:bg-sky-500/20 dark:text-sky-300 dark:ring-sky-400/40'
                  : 'text-sky-600/85 hover:text-sky-700 dark:text-sky-400/85 dark:hover:text-sky-300'
                : item.id === 'outbound'
                  ? isActive
                    ? 'bg-amber-500/15 text-amber-700 shadow-xs ring-1 ring-inset ring-amber-500/35 dark:bg-amber-500/20 dark:text-amber-300 dark:ring-amber-400/40'
                    : 'text-amber-600/85 hover:text-amber-700 dark:text-amber-400/85 dark:hover:text-amber-300'
                  : isActive
                    ? tokens.segmentedActive
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200';
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setChannel(item.id)}
                className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${colorCls}`}
              >
                {item.id !== 'all' && (
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      item.id === 'inbound' ? 'bg-sky-500' : 'bg-amber-500'
                    }`}
                  />
                )}
                {item.label}
              </button>
            );
          })}
        </div>

        {/* Speed unit toggle (MB/s vs Mbps) */}
        <div
          className={`inline-flex items-center rounded-md border ${tokens.border} ${tokens.segmentedBg} p-0.5`}
          title="Switch throughput display between Bytes/sec (KB/s, MB/s) and bits/sec (Kbps, Mbps)"
        >
          {(
            [
              { id: 'bits', label: 'Mbps' },
              { id: 'bytes', label: 'MB/s' },
            ] as { id: SpeedUnit; label: string }[]
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setSpeedUnit(item.id)}
              className={`rounded px-2 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
                speedUnit === item.id
                  ? tokens.segmentedActive
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        {/* In Focus mode: Expand button directly beside the Inbound/Outbound selectors */}
        {isFocus && onExpandFromFocus && (
          <button
            type="button"
            onClick={onExpandFromFocus}
            className={`inline-flex items-center gap-1.5 rounded-md border ${tokens.border} px-2.5 py-1 text-xs font-medium text-sky-600 whitespace-nowrap shrink-0 transition-colors hover:bg-sky-500/10 dark:text-sky-400`}
            title="Expand to full GlassShark workspace"
          >
            <Expand className="h-3.5 w-3.5" />
            Expand
          </button>
        )}

        {focusedApp && (
          <div className="inline-flex items-center gap-1.5 text-xs text-sky-600 dark:text-sky-400">
            <Crosshair className="h-3.5 w-3.5" />
            <span className="font-medium">Filtered: {focusedApp.name}</span>
            <button
              type="button"
              onClick={() => onSetFocusedAppId(null)}
              className="rounded p-0.5 hover:bg-sky-500/10"
              aria-label="Clear application graph filter"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>

      <div className="flex items-center gap-2">
        {/* In Focus mode: Alerts button directly beside Pause */}
        {isFocus && onOpenAlerts && (
          <button
            type="button"
            onClick={onOpenAlerts}
            className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
              unreadAlertsCount > 0
                ? 'border-red-500/40 bg-red-500/10 text-red-600 hover:bg-red-500/20 dark:text-red-400'
                : `${tokens.border} text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-white/5`
            }`}
            title="Open Security Alerts"
          >
            <Bell className="h-3.5 w-3.5" />
            <span>Alerts</span>
            {unreadAlertsCount > 0 && (
              <span className="font-mono font-semibold tabular-nums">
                {unreadAlertsCount}
              </span>
            )}
          </button>
        )}

        <button
          type="button"
          onClick={onTogglePause}
          title={
            isSnoozed
              ? 'Resume snoozed monitoring'
              : isPaused
                ? 'Resume graph scrolling and catch up on live background monitoring'
                : 'Pause graph scrolling (background monitoring continues)'
          }
          className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
            isPaused && !isSnoozed
              ? 'border-sky-500/50 bg-sky-500/12 text-sky-700 hover:bg-sky-500/20 dark:text-sky-300'
              : `${tokens.border} hover:bg-slate-100 dark:hover:bg-white/5`
          }`}
        >
          {isPaused || isSnoozed ? (
            <>
              <Play className="h-3.5 w-3.5" />
              <span>Resume</span>
              {!isSnoozed && pausedBufferedSec > 0 && (
                <span className="font-mono text-[11px] tabular-nums opacity-85">
                  +{pausedBufferedSec}s
                  {pausedMissedAlerts > 0 ? ` · ${pausedMissedAlerts}!` : ''}
                </span>
              )}
            </>
          ) : (
            <>
              <Pause className="h-3.5 w-3.5" />
              Pause
            </>
          )}
        </button>

        {/* Focus Window Sizing & Minimize Controls */}
        {isFocus && (
          <div className="flex items-center gap-1 pl-1">
            {onToggleFocusFullscreen && (
              <button
                type="button"
                onClick={onToggleFocusFullscreen}
                className={`rounded-md border ${tokens.border} p-1.5 text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-white transition-colors`}
                title={
                  isFocusFullscreen
                    ? 'Switch to resizable Focus window'
                    : 'Expand Focus window to full screen'
                }
                aria-label={
                  isFocusFullscreen
                    ? 'Switch to resizable Focus window'
                    : 'Expand Focus window to full screen'
                }
              >
                {isFocusFullscreen ? (
                  <AppWindow className="h-3.5 w-3.5" />
                ) : (
                  <Maximize2 className="h-3.5 w-3.5" />
                )}
              </button>
            )}
            {onMinimizeFocus && (
              <button
                type="button"
                onClick={onMinimizeFocus}
                className={`rounded-md border ${tokens.border} p-1.5 text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-white transition-colors`}
                title="Minimize Focus view to taskbar"
                aria-label="Minimize Focus view to taskbar"
              >
                <Minus className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );

  // Across-the-width 4-metric telemetry bar (center-justified, fluidly scaled, & height-adjustable in Focus/Dashboard)
  const compactKpi = isFocus && kpiHeight < 64;
  const ultraCompactKpi = isFocus && kpiHeight < 46;
  const kpiValueSizeClass = ultraCompactKpi
    ? 'text-xs'
    : compactKpi
      ? 'text-sm sm:text-base'
      : isInstrument
        ? 'text-[clamp(1.2rem,2.1vw,1.9rem)]'
        : 'text-[clamp(1.1rem,1.8vw,1.6rem)]';

  const telemetryStrip = (
    <div
      style={isFocus ? { height: kpiHeight } : undefined}
      className={`relative shrink-0 grid grid-cols-2 items-center gap-2 sm:grid-cols-4 sm:gap-3 overflow-hidden ${
        isFocus
          ? `border-b ${tokens.border} ${isInstrument ? 'px-2' : 'px-4'} ${
              isInstrument ? '' : tokens.surfaceSubtle
            }`
          : `border-b ${tokens.border} pb-4`
      }`}
    >
      <div className="flex flex-col items-center text-center min-w-0">
        <div
          className={`${
            ultraCompactKpi ? 'text-[10px] leading-tight' : 'text-xs'
          } text-slate-500 dark:text-slate-400 truncate max-w-full`}
        >
          Inbound Throughput
        </div>
        <div
          className={`${
            ultraCompactKpi ? 'mt-0' : 'mt-0.5'
          } font-mono font-semibold text-sky-600 tabular-nums dark:text-sky-400 ${kpiValueSizeClass}`}
        >
          {formatSpeed(currentInBps)}
        </div>
        {!compactKpi && (
          <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 truncate max-w-full">
            Download · All adapters
          </div>
        )}
      </div>

      <div className="flex flex-col items-center text-center min-w-0">
        <div
          className={`${
            ultraCompactKpi ? 'text-[10px] leading-tight' : 'text-xs'
          } text-slate-500 dark:text-slate-400 truncate max-w-full`}
        >
          Outbound Throughput
        </div>
        <div
          className={`${
            ultraCompactKpi ? 'mt-0' : 'mt-0.5'
          } font-mono font-semibold text-amber-600 tabular-nums dark:text-amber-400 ${kpiValueSizeClass}`}
        >
          {formatSpeed(currentOutBps)}
        </div>
        {!compactKpi && (
          <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 truncate max-w-full">
            Upload · Egress monitor
          </div>
        )}
      </div>

      <div className="flex flex-col items-center text-center min-w-0">
        <div
          className={`${
            ultraCompactKpi ? 'text-[10px] leading-tight' : 'text-xs'
          } text-slate-500 dark:text-slate-400 truncate max-w-full`}
        >
          Active Sockets
        </div>
        <div
          className={`${
            ultraCompactKpi ? 'mt-0' : 'mt-0.5'
          } font-mono font-semibold tabular-nums ${kpiValueSizeClass}`}
        >
          {activeConnections}
        </div>
        {!compactKpi && (
          <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 truncate max-w-full">
            {apps.filter((a) => a.firewallState === 'allowed').length} permitted ·{' '}
            {apps.filter((a) => a.firewallState === 'blocked').length} blocked apps
          </div>
        )}
      </div>

      <div className="flex flex-col items-center justify-center text-center min-w-0">
        <div className="min-w-0 max-w-full">
          <div
            className={`${
              ultraCompactKpi ? 'text-[10px] leading-tight' : 'text-xs'
            } text-slate-500 dark:text-slate-400 truncate`}
          >
            {suspiciousCount > 0 ? 'Active Suspicious' : 'Flagged Processes'}
          </div>
          <div
            className={`${
              ultraCompactKpi ? 'mt-0' : 'mt-0.5'
            } flex flex-wrap items-baseline justify-center gap-1.5`}
          >
            {flaggedApps.length > 0 ? (
              <button
                type="button"
                onClick={() => setShowFlaggedPanel((v) => !v)}
                className={`inline-flex items-baseline gap-1.5 rounded-md px-1.5 py-0.5 transition-colors hover:bg-red-500/10 ${
                  suspiciousCount > 0
                    ? 'text-red-600 dark:text-red-400'
                    : 'text-amber-600 dark:text-amber-400'
                }`}
                title="Click to see which processes are flagged"
              >
                <span className={`font-mono font-semibold tabular-nums ${kpiValueSizeClass}`}>
                  {flaggedApps.length}
                </span>
                <span className="text-xs font-medium underline underline-offset-4 whitespace-nowrap">
                  {showFlaggedPanel ? 'Hide flagged' : 'View flagged'}
                </span>
              </button>
            ) : (
              <>
                <span
                  className={`font-mono font-semibold tabular-nums text-emerald-600 dark:text-emerald-400 ${kpiValueSizeClass}`}
                >
                  0
                </span>
                {!ultraCompactKpi && (
                  <span className="text-xs text-emerald-600 dark:text-emerald-400">
                    No active threats
                  </span>
                )}
              </>
            )}
          </div>
        </div>
        {!compactKpi && (
          <div
            className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 truncate max-w-full"
            title={flaggedApps.map((a) => `${a.name} (${a.binaryName})`).join(', ')}
          >
            {flaggedApps.length > 0
              ? flaggedApps
                  .slice(0, 2)
                  .map((a) => a.binaryName)
                  .join(', ') + (flaggedApps.length > 2 ? ` +${flaggedApps.length - 2}` : '')
              : firewallMode === 'block-all'
                ? 'Internet paused · Traffic on hold'
                : 'Mode: Click to Block'}
          </div>
        )}
      </div>

      {/* Draggable bottom edge handle to resize Inbound Throughput row height in Focus / Dashboard */}
      {isFocus && (
        <div
          onPointerDown={handleStartKpiResize}
          onDoubleClick={() => setKpiHeight(76)}
          title="Drag up or down to resize throughput row height (double-click to reset)"
          className={`group absolute inset-x-0 bottom-0 h-2 cursor-ns-resize flex items-center justify-center z-20 ${
            isResizingKpi ? 'bg-sky-500/15' : 'hover:bg-sky-500/10'
          }`}
        >
          <span
            className={`h-0.5 w-10 rounded-full transition-colors ${
              isResizingKpi
                ? 'bg-sky-500'
                : 'bg-slate-300/70 group-hover:bg-sky-500 dark:bg-white/20'
            }`}
          />
        </div>
      )}
    </div>
  );

  const flaggedInspectorBar =
    showFlaggedPanel && flaggedApps.length > 0 ? (
      <section
        className={`rounded-lg border border-amber-500/35 bg-amber-50/70 px-4 py-3 text-xs dark:border-amber-500/30 dark:bg-amber-950/20 ${
          isFocus ? 'mx-3 my-2 shrink-0' : ''
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/20 pb-2">
          <div className="flex items-center gap-2 font-semibold text-slate-900 dark:text-slate-100">
            <ShieldAlert className="h-4 w-4 text-red-500 shrink-0" />
            <span>
              {flaggedApps.length} Flagged Active Process{flaggedApps.length === 1 ? '' : 'es'}
            </span>
            <span className="font-normal text-slate-500 dark:text-slate-400">
              ({suspiciousCount} suspicious · {flaggedApps.length - suspiciousCount} unsigned / unverified)
            </span>
          </div>
          <div className="flex items-center gap-2">
            {!isFocus && (
              <button
                type="button"
                onClick={() => {
                  setAppsExpanded(true);
                  setOnlyRisky(true);
                }}
                className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-white/15 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-white/10"
              >
                Filter Apps Table
              </button>
            )}
            <button
              type="button"
              onClick={onBlockAllSuspicious}
              className="inline-flex items-center gap-1 rounded-md bg-red-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-red-500"
            >
              <ShieldBan className="h-3 w-3" />
              Block All Flagged
            </button>
            <button
              type="button"
              onClick={() => setShowFlaggedPanel(false)}
              className="rounded p-1 text-slate-500 hover:bg-black/5 dark:text-slate-400 dark:hover:bg-white/10"
              aria-label="Close flagged processes panel"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div className="mt-2.5 divide-y divide-amber-500/15 max-h-48 overflow-y-auto">
          {flaggedApps.map((app) => {
            const isSuspicious = app.riskLevel === 'suspicious';
            const leadHost = app.hosts[0];
            return (
              <div
                key={app.id}
                className="flex flex-wrap items-center justify-between gap-2.5 py-2 first:pt-0 last:pb-0"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`font-semibold ${
                        isSuspicious
                          ? 'text-red-700 dark:text-red-400'
                          : 'text-amber-700 dark:text-amber-300'
                      }`}
                    >
                      {isSuspicious ? 'Suspicious' : 'Unsigned'}
                    </span>
                    <span className="font-semibold text-slate-900 dark:text-slate-100">
                      {app.name}
                    </span>
                    <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                      ({app.binaryName})
                    </span>
                    {leadHost && (
                      <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                        → {leadHost.hostname}:{leadHost.port}
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-[11px] text-slate-600 dark:text-slate-300 truncate">
                    {app.riskReason ||
                      (isSuspicious
                        ? 'Flagged for unusual destination port or untrusted executable path.'
                        : 'Executable is not Authenticode-signed by a verified publisher.')}
                  </p>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => onInspectApp(app.id)}
                    className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-white/15 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-white/10"
                  >
                    Inspect
                  </button>
                  {onTrustApp && (
                    <button
                      type="button"
                      onClick={() => onTrustApp(app.id)}
                      className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300"
                      title="Trust this executable path and clear its flag (high-risk ports remain protected)"
                    >
                      <ShieldCheck className="h-3 w-3" />
                      Trust
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onToggleAppBlock(app.id)}
                    className="rounded-md bg-red-600/90 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-red-500"
                  >
                    Block
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </section>
    ) : null;

  // Active Applications Box (individually collapsible)
  const activeAppsPanel = (
    <section className={panelFrameClass}>
      <div
        className={`flex flex-wrap items-center justify-between gap-3 ${
          appsExpanded ? `border-b ${tokens.border}` : ''
        } ${isInstrument ? 'py-3' : 'px-4 py-3'}`}
      >
        <button
          type="button"
          onClick={() => setAppsExpanded((v) => !v)}
          className="inline-flex items-center gap-2 text-left group"
          aria-expanded={appsExpanded}
        >
          {appsExpanded ? (
            <ChevronDown className="h-4 w-4 text-slate-400 group-hover:text-slate-700 dark:group-hover:text-slate-200" />
          ) : (
            <ChevronRight className="h-4 w-4 text-slate-400 group-hover:text-slate-700 dark:group-hover:text-slate-200" />
          )}
          <h2 className="text-sm font-semibold">Active Applications</h2>
          <span className="font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
            {apps.length} processes
            {activeThreatCount > 0 ? ` · ${activeThreatCount} flagged` : ''}
          </span>
        </button>

        {appsExpanded ? (
          <div className="flex items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={appFilter}
                onChange={(e) => setAppFilter(e.target.value)}
                placeholder="Filter process..."
                className={`w-44 rounded-md border py-1 pl-8 pr-2.5 text-xs focus:border-sky-500 focus:outline-none ${tokens.inputBg}`}
              />
            </div>

            <button
              type="button"
              onClick={() => setOnlyRisky((v) => !v)}
              className={`rounded-md border px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
                onlyRisky
                  ? 'border-red-500/60 bg-red-500/10 text-red-600 dark:text-red-400'
                  : `${tokens.border} text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200`
              }`}
            >
              Flagged Only
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setAppsExpanded(true)}
            className="text-xs font-medium text-sky-600 hover:text-sky-500 dark:text-sky-400 whitespace-nowrap"
          >
            Expand
          </button>
        )}
      </div>

      {appsExpanded && (
        <div className="overflow-auto max-h-[clamp(260px,44vh,820px)]">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className={`border-b ${tokens.border} text-slate-500 dark:text-slate-400`}>
                <th className={`py-2.5 ${isInstrument ? 'pl-0' : 'pl-4'} pr-3 font-medium`}>
                  Application
                </th>
                <th className="px-3 py-2.5 font-medium text-right">Inbound</th>
                <th className="px-3 py-2.5 font-medium text-right">Outbound</th>
                <th className="px-3 py-2.5 font-medium text-right hidden sm:table-cell">Total</th>
                <th className={`py-2.5 pl-3 ${isInstrument ? 'pr-0' : 'pr-4'} font-medium text-right`}>
                  Firewall
                </th>
              </tr>
            </thead>
            <tbody className={`divide-y ${tokens.divider}`}>
              {sortedApps.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-slate-500 dark:text-slate-400">
                    No matching processes found.
                  </td>
                </tr>
              ) : (
                sortedApps.map((app) => {
                  const isBlocked = app.firewallState === 'blocked';
                  const isPending = app.firewallState === 'pending';
                  const isFocused = focusedAppId === app.id;
                  const isFlagged = app.riskLevel !== 'safe' || isPending;
                  const isExplaining = explainedAppId === app.id;
                  return (
                    <React.Fragment key={app.id}>
                      <tr
                        // The whole row opens the app, not just its name: a row
                        // that highlights on hover but does nothing when clicked
                        // reads as broken. The app name stays a real button, so
                        // this adds nothing a keyboard user loses -- it only
                        // widens the mouse target.
                        onClick={(e) => {
                          if ((e.target as HTMLElement).closest('button, a, input, select, [role="button"]')) {
                            return;
                          }
                          onInspectApp(app.id);
                        }}
                        title={`Inspect ${app.name}`}
                        className={`cursor-pointer transition-colors ${tokens.rowHover} ${
                          app.riskLevel === 'suspicious' && !isBlocked ? 'bg-red-500/[0.04]' : ''
                        }`}
                      >
                        <td className={`py-2.5 ${isInstrument ? 'pl-0' : 'pl-4'} pr-3`}>
                          <div className="min-w-0">
                            <button
                              type="button"
                              onClick={() => onInspectApp(app.id)}
                              className="text-left group"
                            >
                              <div className="flex items-center gap-1.5">
                                {app.riskLevel === 'suspicious' && (
                                  <ShieldAlert
                                    className="h-3.5 w-3.5 shrink-0 text-red-600 dark:text-red-400"
                                    aria-label="Suspicious process"
                                  />
                                )}
                                {app.riskLevel === 'elevated' && (
                                  <AlertTriangle
                                    className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400"
                                    aria-label="Elevated risk process"
                                  />
                                )}
                                <span className="truncate font-medium group-hover:text-sky-600 dark:group-hover:text-sky-400">
                                  {app.name}
                                </span>
                              </div>
                            </button>
                            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                              <span className="font-mono truncate max-w-[140px]">
                                {app.binaryName}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span className="truncate max-w-[130px]">{app.publisher}</span>
                              {isFlagged ? (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span
                                    className={
                                      app.riskLevel === 'suspicious'
                                        ? 'font-medium text-red-600 dark:text-red-400'
                                        : 'font-medium text-amber-600 dark:text-amber-400'
                                    }
                                  >
                                    {app.riskLevel === 'suspicious' ? 'Suspicious' : 'Unsigned'}
                                  </span>
                                  <span aria-hidden="true">·</span>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setExplainedAppId(isExplaining ? null : app.id)
                                    }
                                    className="inline-flex items-center gap-1 font-medium text-sky-600 hover:text-sky-500 dark:text-sky-400 whitespace-nowrap"
                                  >
                                    <HelpCircle className="h-3 w-3" />
                                    {isExplaining ? 'Hide risk' : 'Why flagged?'}
                                  </button>
                                </>
                              ) : (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setExplainedAppId(isExplaining ? null : app.id)
                                    }
                                    className="inline-flex items-center gap-1 font-medium text-slate-500 hover:text-sky-600 dark:text-slate-400 dark:hover:text-sky-400 whitespace-nowrap"
                                    title="See what stops working if you block this app"
                                  >
                                    <HelpCircle className="h-3 w-3" />
                                    {isExplaining ? 'Hide impact' : 'Impact'}
                                  </button>
                                </>
                              )}
                            </div>
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-sky-600 dark:text-sky-400 whitespace-nowrap">
                          {formatSpeed(app.inBps)}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-amber-600 dark:text-amber-400 whitespace-nowrap">
                          {formatSpeed(app.outBps)}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400 hidden sm:table-cell whitespace-nowrap">
                          {formatBytes(app.totalInBytes + app.totalOutBytes)}
                        </td>
                        <td className={`py-2.5 pl-3 ${isInstrument ? 'pr-0' : 'pr-4'} text-right whitespace-nowrap`}>
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => onSetFocusedAppId(isFocused ? null : app.id)}
                              className={`rounded p-1.5 transition-colors ${
                                isFocused
                                  ? 'bg-sky-500/15 text-sky-600 dark:text-sky-400'
                                  : 'text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-slate-200'
                              }`}
                              title={isFocused ? 'Show all traffic on graph' : 'Isolate app on graph'}
                              aria-label={`Isolate ${app.name} on graph`}
                            >
                              <Crosshair className="h-3.5 w-3.5" />
                            </button>

                            <button
                              type="button"
                              onClick={() => onToggleAppBlock(app.id)}
                              title={isBlocked ? 'Blocked — click to unblock' : 'Click to block application'}
                              className={`inline-flex items-center gap-1 rounded border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                                isBlocked
                                  ? 'border-red-600 bg-red-600 text-white hover:bg-red-500'
                                  : isPending
                                    ? 'border-amber-500/50 bg-amber-500/10 text-amber-700 hover:bg-amber-500/20 dark:text-amber-300'
                                    : `${tokens.border} text-slate-700 hover:border-red-500/50 hover:text-red-600 dark:text-slate-300 dark:hover:border-red-500/50 dark:hover:text-red-400`
                              }`}
                            >
                              {isBlocked ? (
                                <>
                                  <ShieldBan className="h-3 w-3" />
                                  Blocked
                                </>
                              ) : isPending ? (
                                <>
                                  <AlertTriangle className="h-3 w-3" />
                                  Pending
                                </>
                              ) : (
                                <>
                                  <ShieldCheck className="h-3 w-3" />
                                  Block
                                </>
                              )}
                            </button>
                          </div>
                        </td>
                      </tr>
                      {isExplaining && (
                        <tr className={tokens.surfaceSubtle}>
                          <td colSpan={5} className="p-3.5">
                            {isFlagged ? (
                              <ThreatExplanationPanel explanation={explainAppThreat(app)} compact />
                            ) : (
                              <AppImpactPanel impact={explainAppImpact(app)} compact />
                            )}
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );

  // Remote Hosts Box (individually collapsible)
  const remoteHostsPanel = (
    <section className={panelFrameClass}>
      <div
        className={`flex items-center justify-between gap-3 ${
          hostsExpanded ? `border-b ${tokens.border}` : ''
        } ${isInstrument ? 'py-3' : 'px-4 py-3'}`}
      >
        <button
          type="button"
          onClick={() => setHostsExpanded((v) => !v)}
          className="inline-flex items-center gap-2 text-left group"
          aria-expanded={hostsExpanded}
        >
          {hostsExpanded ? (
            <ChevronDown className="h-4 w-4 text-slate-400 group-hover:text-slate-700 dark:group-hover:text-slate-200" />
          ) : (
            <ChevronRight className="h-4 w-4 text-slate-400 group-hover:text-slate-700 dark:group-hover:text-slate-200" />
          )}
          <h2 className="text-sm font-semibold">Remote Hosts</h2>
          <span className="font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
            {activeHosts.length} endpoints
          </span>
        </button>

        {!hostsExpanded && (
          <button
            type="button"
            onClick={() => setHostsExpanded(true)}
            className="text-xs font-medium text-sky-600 hover:text-sky-500 dark:text-sky-400 whitespace-nowrap"
          >
            Expand
          </button>
        )}
      </div>

      {hostsExpanded && (
        <div
          className={`divide-y ${tokens.divider} ${
            isRailSplit ? 'max-h-[clamp(360px,68vh,960px)]' : 'max-h-[clamp(260px,44vh,820px)]'
          } overflow-y-auto`}
        >
          {activeHosts.map((item) => {
            const effectiveBlocked = item.blocked || item.appBlocked;
            return (
              <div
                key={`${item.appId}-${item.hostId}`}
                // The whole endpoint row opens the app that owns it, matching the
                // app rows above. The hostname stays a real button so keyboard
                // users keep a focusable target; this only widens the mouse one.
                onClick={(e) => {
                  if ((e.target as HTMLElement).closest('button, a, input, select, [role="button"]')) {
                    return;
                  }
                  onInspectApp(item.appId);
                }}
                title={`Inspect ${item.appName}`}
                className={`flex cursor-pointer items-center justify-between gap-3 ${
                  isInstrument ? 'px-0' : 'px-4'
                } py-2.5 text-xs transition-colors ${tokens.rowHover} ${
                  item.suspicious && !effectiveBlocked ? 'bg-red-500/[0.04]' : ''
                }`}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    {item.suspicious && (
                      <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-red-600 dark:text-red-400" />
                    )}
                    <button
                      type="button"
                      onClick={() => onInspectApp(item.appId)}
                      className="truncate font-mono font-medium hover:text-sky-600 dark:hover:text-sky-400"
                    >
                      {item.hostname}
                    </button>
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                    <span className="font-mono tabular-nums">
                      {item.ip}:{item.port}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{item.protocol}</span>
                    <span aria-hidden="true">·</span>
                    <span>{item.countryCode}</span>
                    <span aria-hidden="true">·</span>
                    <span className="truncate max-w-[115px]">{item.appName}</span>
                  </div>
                </div>

                <div className="flex items-center gap-2.5 shrink-0">
                  <span className="font-mono text-xs tabular-nums">
                    {formatSpeed(item.bps)}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      item.appBlocked && !item.blocked
                        ? onToggleAppBlock(item.appId)
                        : onToggleHostBlock(item.appId, item.hostId)
                    }
                    title={
                      item.appBlocked && !item.blocked
                        ? `Blocked via ${item.appName} — click to unblock application`
                        : item.blocked
                          ? 'Endpoint blocked — click to unblock'
                          : 'Click to block this endpoint'
                    }
                    className={`inline-flex items-center gap-1 rounded border px-2.5 py-1 text-[11px] font-medium whitespace-nowrap transition-colors ${
                      effectiveBlocked
                        ? 'border-red-600 bg-red-600 text-white hover:bg-red-500'
                        : `${tokens.border} text-slate-600 hover:border-red-500/50 hover:text-red-600 dark:text-slate-300 dark:hover:border-red-500/50 dark:hover:text-red-400`
                    }`}
                  >
                    {effectiveBlocked ? (
                      <>
                        <ShieldBan className="h-3 w-3" />
                        Blocked
                      </>
                    ) : (
                      'Block'
                    )}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );

  // Resolve clicked chart alert marker to its full SecurityAlert + linked process + plain-language explanation
  const handleSelectAlertMarker = (marker: TrafficEventMarker) => {
    setSelectedChartMarker((prev) =>
      prev &&
      (prev.id === marker.id || (prev.alertId && marker.alertId && prev.alertId === marker.alertId))
        ? null
        : marker
    );
  };

  const selectedChartAlertDetail = useMemo(() => {
    if (!selectedChartMarker) return null;
    const matchedAlert =
      (selectedChartMarker.alertId
        ? alerts.find((a) => a.id === selectedChartMarker.alertId)
        : undefined) ??
      alerts.find(
        (a) =>
          (selectedChartMarker.appId &&
            a.appId === selectedChartMarker.appId &&
            a.severity === selectedChartMarker.severity) ||
          Math.abs(a.timestamp - selectedChartMarker.timestamp) < 6_000
      );

    const resolvedAppId = matchedAlert?.appId ?? selectedChartMarker.appId;
    const linkedApp = resolvedAppId ? apps.find((a) => a.id === resolvedAppId) : undefined;
    const explanation = matchedAlert
      ? explainAlert(matchedAlert, linkedApp)
      : linkedApp && linkedApp.riskLevel !== 'safe'
        ? explainAppThreat(linkedApp)
        : null;

    return {
      marker: selectedChartMarker,
      alert: matchedAlert ?? null,
      linkedApp: linkedApp ?? null,
      explanation,
    };
  }, [selectedChartMarker, alerts, apps]);

  const chartAlertDetailPanel = selectedChartAlertDetail ? (
    <div
      className={`border-t ${tokens.border} ${
        selectedChartAlertDetail.marker.severity === 'critical'
          ? 'bg-red-500/[0.04]'
          : selectedChartAlertDetail.marker.severity === 'warning'
            ? 'bg-amber-500/[0.04]'
            : tokens.surfaceSubtle
      } px-4 py-3.5 space-y-3 text-xs ${isFocus ? 'max-h-[46%] overflow-y-auto shrink-0' : ''}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <div
            className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md border ${
              selectedChartAlertDetail.marker.severity === 'critical'
                ? 'border-red-500/35 bg-red-500/12 text-red-600 dark:text-red-400'
                : selectedChartAlertDetail.marker.severity === 'warning'
                  ? 'border-amber-500/35 bg-amber-500/12 text-amber-600 dark:text-amber-400'
                  : 'border-sky-500/35 bg-sky-500/12 text-sky-600 dark:text-sky-400'
            }`}
          >
            {selectedChartAlertDetail.marker.severity === 'critical' ? (
              <ShieldAlert className="h-4 w-4" />
            ) : selectedChartAlertDetail.marker.severity === 'warning' ? (
              <AlertTriangle className="h-4 w-4" />
            ) : (
              <Info className="h-4 w-4" />
            )}
          </div>

          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`font-semibold ${
                  selectedChartAlertDetail.marker.severity === 'critical'
                    ? 'text-red-700 dark:text-red-300'
                    : selectedChartAlertDetail.marker.severity === 'warning'
                      ? 'text-amber-800 dark:text-amber-300'
                      : 'text-sky-700 dark:text-sky-300'
                }`}
              >
                {selectedChartAlertDetail.alert?.type ??
                  (selectedChartAlertDetail.marker.severity === 'critical'
                    ? 'Critical Security Alert'
                    : selectedChartAlertDetail.marker.severity === 'warning'
                      ? 'Warning Alert'
                      : 'Security Event')}
              </span>
              <span aria-hidden="true" className="text-slate-400">
                ·
              </span>
              <span className="font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                {formatTime(
                  selectedChartAlertDetail.alert?.timestamp ??
                    selectedChartAlertDetail.marker.timestamp,
                  true
                )}
              </span>
              {selectedChartAlertDetail.alert && (
                <>
                  <span aria-hidden="true" className="text-slate-400">
                    ·
                  </span>
                  <span
                    className={`text-[11px] font-medium ${
                      selectedChartAlertDetail.alert.acknowledged
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-amber-600 dark:text-amber-400'
                    }`}
                  >
                    {selectedChartAlertDetail.alert.acknowledged ? 'Reviewed' : 'Unreviewed'}
                  </span>
                </>
              )}
            </div>

            <div className="mt-0.5 text-sm font-semibold text-slate-900 dark:text-slate-100">
              {selectedChartAlertDetail.alert?.title ?? selectedChartAlertDetail.marker.title}
            </div>

            {selectedChartAlertDetail.alert?.description && (
              <p className="mt-1 leading-relaxed text-slate-600 dark:text-slate-300">
                {selectedChartAlertDetail.alert.description}
              </p>
            )}

            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-slate-500 dark:text-slate-400">
              {(selectedChartAlertDetail.linkedApp?.name ??
                selectedChartAlertDetail.alert?.appName ??
                selectedChartAlertDetail.marker.appName) && (
                <span>
                  Process:{' '}
                  <strong className="font-medium text-slate-700 dark:text-slate-200">
                    {selectedChartAlertDetail.linkedApp?.name ??
                      selectedChartAlertDetail.alert?.appName ??
                      selectedChartAlertDetail.marker.appName}
                  </strong>
                </span>
              )}
              {(selectedChartAlertDetail.alert?.remoteIp ??
                selectedChartAlertDetail.linkedApp?.hosts[0]?.ip) && (
                <span>
                  Endpoint:{' '}
                  <strong className="font-medium text-slate-700 dark:text-slate-200">
                    {selectedChartAlertDetail.alert?.remoteIp ??
                      selectedChartAlertDetail.linkedApp?.hosts[0]?.ip}
                    :
                    {selectedChartAlertDetail.alert?.remotePort ??
                      selectedChartAlertDetail.linkedApp?.hosts[0]?.port}
                  </strong>
                </span>
              )}
              {(selectedChartAlertDetail.alert?.protocol ??
                selectedChartAlertDetail.linkedApp?.hosts[0]?.protocol) && (
                <span>
                  {selectedChartAlertDetail.alert?.protocol ??
                    selectedChartAlertDetail.linkedApp?.hosts[0]?.protocol}
                </span>
              )}
              {(selectedChartAlertDetail.alert?.country ??
                selectedChartAlertDetail.linkedApp?.hosts[0]?.country) && (
                <span>
                  {selectedChartAlertDetail.alert?.country ??
                    selectedChartAlertDetail.linkedApp?.hosts[0]?.country}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Direct Actions */}
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {selectedChartAlertDetail.linkedApp && (
            <button
              type="button"
              onClick={() => onToggleAppBlock(selectedChartAlertDetail.linkedApp!.id)}
              className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                selectedChartAlertDetail.linkedApp.firewallState === 'blocked'
                  ? 'border-red-600 bg-red-600 text-white hover:bg-red-500'
                  : 'border-red-500/40 bg-red-500/10 text-red-700 hover:bg-red-500/20 dark:text-red-300'
              }`}
            >
              <ShieldBan className="h-3.5 w-3.5" />
              {selectedChartAlertDetail.linkedApp.firewallState === 'blocked'
                ? 'Blocked'
                : 'Block Process'}
            </button>
          )}

          {onAddIpRule &&
            (selectedChartAlertDetail.alert?.remoteIp ??
              selectedChartAlertDetail.linkedApp?.hosts[0]?.ip) && (
              <button
                type="button"
                onClick={() => {
                  const ip =
                    selectedChartAlertDetail.alert?.remoteIp ??
                    selectedChartAlertDetail.linkedApp?.hosts[0]?.ip;
                  if (ip) {
                    onAddIpRule(
                      ip,
                      `Blocked from chart alert: ${
                        selectedChartAlertDetail.alert?.type ?? selectedChartAlertDetail.marker.title
                      }`
                    );
                  }
                }}
                className={`inline-flex items-center gap-1 rounded-md border ${tokens.border} px-2.5 py-1.5 text-xs font-medium text-slate-700 whitespace-nowrap hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-white/10`}
              >
                Block IP
              </button>
            )}

          {selectedChartAlertDetail.linkedApp && (
            <button
              type="button"
              onClick={() => onInspectApp(selectedChartAlertDetail.linkedApp!.id)}
              className={`inline-flex items-center gap-1 rounded-md border ${tokens.border} px-2.5 py-1.5 text-xs font-medium text-sky-600 whitespace-nowrap hover:bg-sky-500/10 dark:text-sky-400`}
            >
              Inspect Process
            </button>
          )}

          {selectedChartAlertDetail.alert &&
            !selectedChartAlertDetail.alert.acknowledged &&
            onAcknowledgeAlert && (
              <button
                type="button"
                onClick={() => onAcknowledgeAlert(selectedChartAlertDetail.alert!.id)}
                className={`inline-flex items-center gap-1 rounded-md border ${tokens.border} px-2.5 py-1.5 text-xs font-medium text-emerald-700 whitespace-nowrap hover:bg-emerald-500/10 dark:text-emerald-400`}
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                Mark Reviewed
              </button>
            )}

          <button
            type="button"
            onClick={() => setSelectedChartMarker(null)}
            className="rounded-md p-1 text-slate-400 hover:bg-slate-200/70 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-slate-200"
            aria-label="Close chart alert details"
            title="Close alert details"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {selectedChartAlertDetail.explanation && (
        <ThreatExplanationPanel explanation={selectedChartAlertDetail.explanation} compact />
      )}
    </div>
  ) : null;

  const activeMarkerKey = selectedChartMarker?.alertId ?? selectedChartMarker?.id ?? null;

  // Two sentences while per-app figures are apportioned, because that needs
  // explaining. Once they are measured there is no concept left to explain, so
  // it shrinks to a label that qualifies the numbers' meaning and nothing more
  // — the distinction Gene drew: a label about a NUMBER can be permanent and
  // tiny, a label about a CONCEPT should not be.
  const ribbonsAreMeasured = byteAccounting?.source === 'measured';
  const appsRibbonEstimateBanner =
    displayMode === 'stacked' ? (
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/80 bg-slate-50/70 px-4 py-1.5 text-[11px] text-slate-600 dark:border-slate-800/80 dark:bg-slate-900/40 dark:text-slate-400 shrink-0">
        <span className="inline-flex items-center gap-1.5">
          <Info className="h-3.5 w-3.5 shrink-0 text-sky-500" />
          {ribbonsAreMeasured ? (
            <span>
              Per-app ribbons are <strong>measured</strong> per-process bytes.
            </span>
          ) : (
            <span>
              Machine totals are <strong>measured</strong> from Windows NIC counters. Per-app
              ribbons apportion total NIC throughput by each app&apos;s share of open sockets and
              are <strong>estimates</strong>, not measured per-process byte counts.
            </span>
          )}
        </span>
      </div>
    ) : null;

  // FOCUS VIEW:
  // Standalone resizable chart box: Header row (selectors + Expand, Alerts + Pause + Resize/Minimize) ->
  // 4 center-justified telemetry displays across full width -> Dynamically sized Scrolling Graph ->
  // Optional inline expanded Alert Details when clicking a chart alert pin.
  if (isFocus) {
    return (
      <section className={`flex h-full min-h-0 w-full flex-col overflow-hidden ${tokens.surface}`}>
        {selectorRow}
        <div className="shrink-0">{telemetryStrip}</div>
        {flaggedInspectorBar}
        {appsRibbonEstimateBanner}
        <div className="flex-1 min-h-[200px] flex flex-col px-2 pt-2 pb-1 overflow-hidden">
          <TrafficGraphCanvas
            history={history}
            apps={apps}
            alerts={alerts}
            timeRange={timeRange}
            channel={channel}
            displayMode={displayMode}
            focusedAppId={focusedAppId}
            tokens={tokens}
            fillHeight
            selectedMarkerId={activeMarkerKey}
            onSelectApp={onInspectApp}
            onSelectAlertMarker={handleSelectAlertMarker}
          />
        </div>
        {chartAlertDetailPanel}
      </section>
    );
  }

  // COMMAND RAIL COCKPIT SPLIT (Expanded + Rail Layout)
  if (isRailSplit) {
    return (
      <div className="space-y-5">
        {telemetryStrip}
        {flaggedInspectorBar}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 items-start">
          <div className="lg:col-span-8 space-y-5 min-w-0">
            <section className={panelFrameClass}>
              {selectorRow}
              {appsRibbonEstimateBanner}
              <div className="h-[clamp(210px,34vh,520px)] flex flex-col px-2 py-2">
                <TrafficGraphCanvas
                  history={history}
                  apps={apps}
                  alerts={alerts}
                  timeRange={timeRange}
                  channel={channel}
                  displayMode={displayMode}
                  focusedAppId={focusedAppId}
                  tokens={tokens}
                  fillHeight
                  selectedMarkerId={activeMarkerKey}
                  onSelectApp={onInspectApp}
                  onSelectAlertMarker={handleSelectAlertMarker}
                />
              </div>
              {chartAlertDetailPanel}
            </section>
            {activeAppsPanel}
          </div>

          <div className="lg:col-span-4 min-w-0">{remoteHostsPanel}</div>
        </div>
      </div>
    );
  }

  // STANDARD EXPANDED VIEW (Horizon Glass & Instrument Deck)
  return (
    <div className="space-y-5">
      {telemetryStrip}
      {flaggedInspectorBar}

      <section className={panelFrameClass}>
        {selectorRow}
        {appsRibbonEstimateBanner}
        <div
          className={`${
            isInstrument
              ? 'h-[clamp(220px,36vh,540px)] py-2'
              : 'h-[clamp(210px,34vh,520px)] px-2 py-2'
          } flex flex-col`}
        >
          <TrafficGraphCanvas
            history={history}
            apps={apps}
            alerts={alerts}
            timeRange={timeRange}
            channel={channel}
            displayMode={displayMode}
            focusedAppId={focusedAppId}
            tokens={tokens}
            fillHeight
            selectedMarkerId={activeMarkerKey}
            onSelectApp={onInspectApp}
            onSelectAlertMarker={handleSelectAlertMarker}
          />
        </div>
        {chartAlertDetailPanel}
      </section>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 items-start">
        <div className="lg:col-span-7 min-w-0">{activeAppsPanel}</div>
        <div className="lg:col-span-5 min-w-0">{remoteHostsPanel}</div>
      </div>
    </div>
  );
};
