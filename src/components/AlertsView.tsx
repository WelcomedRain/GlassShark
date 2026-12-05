import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronUp,
  Download,
  Globe,
  HelpCircle,
  Radar,
  Search,
  ShieldAlert,
  ShieldBan,
  Sparkles,
  UploadCloud,
  X,
} from 'lucide-react';
import { AlertRetentionDays } from '../engine/useNetworkMonitor';
import { usePersistentState } from '../hooks/usePersistentState';
import { buildWindowsRuleId } from '../engine/windowsLiveAdapter';
import type { AiAnalystConfig, AiEvaluationResult } from '../types/desktop';
import { AlertSeverity, NetworkApp, SecurityAlert } from '../types/network';
import { buildSanitizedAlertPayload } from '../utils/aiAnalyst';
import { downloadCsv, formatRelativeTime, formatTime } from '../utils/format';
import { explainAlert } from '../utils/threatExplainer';
import { AiEvaluationCard } from './AiEvaluationCard';
import { ThreatExplanationPanel } from './ThreatExplanationPanel';

function getDayKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function formatDayHeading(ts: number): { label: string; fullDate: string } {
  const date = new Date(ts);
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const targetStart = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const diffDays = Math.round((todayStart - targetStart) / 86_400_000);

  const fullDate = date.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });

  if (diffDays === 0) return { label: 'Today', fullDate };
  if (diffDays === 1) return { label: 'Yesterday', fullDate };
  return {
    label: date.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    }),
    fullDate,
  };
}

/** Classic Windows-style computer monitor with Ethernet cable plug for "New LAN Device" */
const MonitorCableIcon: React.FC<{ className?: string }> = ({ className = 'h-6 w-6' }) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.9"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    aria-hidden="true"
  >
    {/* Bold filled monitor screen */}
    <rect
      x="1.5"
      y="3"
      width="14"
      height="10.5"
      rx="1.8"
      fill="currentColor"
      fillOpacity="0.22"
    />
    {/* Monitor stand neck & wide foot */}
    <path d="M8.5 13.5v4" strokeWidth="2.1" />
    <path d="M4.5 17.5h8" strokeWidth="2.1" />
    {/* Prominent RJ-45 Ethernet plug & cable on right */}
    <path d="M20 2.5v2" strokeWidth="2" />
    <rect
      x="17.75"
      y="4.5"
      width="4.5"
      height="6"
      rx="1"
      fill="currentColor"
      fillOpacity="0.32"
    />
    <path d="M20 10.5v5a3 3 0 0 1-3 3h-2.5" strokeWidth="2" />
  </svg>
);

/** Classic Windows-style two connected computers for "First Network Activity" */
const TwoComputersNetworkIcon: React.FC<{ className?: string }> = ({ className = 'h-6 w-6' }) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.85"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    aria-hidden="true"
  >
    {/* Top-left computer */}
    <rect
      x="1.5"
      y="1.75"
      width="11"
      height="8"
      rx="1.4"
      fill="currentColor"
      fillOpacity="0.24"
    />
    <path d="M7 9.75v2" strokeWidth="2" />
    <path d="M4.5 11.75h5" strokeWidth="2" />

    {/* Bottom-right computer (clean non-overlapping offset) */}
    <rect
      x="11.5"
      y="12.25"
      width="11"
      height="8"
      rx="1.4"
      fill="currentColor"
      fillOpacity="0.24"
    />
    <path d="M17 20.25v2" strokeWidth="2" />
    <path d="M14.5 22.25h5" strokeWidth="2" />

    {/* Bold bidirectional network link lines */}
    <path d="M14.5 5.75h3.5a2 2 0 0 1 2 2v2.5" strokeWidth="1.9" />
    <path d="M4.5 14v2.25a2 2 0 0 0 2 2h3" strokeWidth="1.9" />
  </svg>
);

interface AlertsViewProps {
  alerts: SecurityAlert[];
  apps: NetworkApp[];
  retentionDays: AlertRetentionDays;
  onSetRetentionDays: (days: AlertRetentionDays) => void;
  onAcknowledge: (alertId: string) => void;
  onAcknowledgeAll: () => void;
  onDismiss: (alertId: string) => void;
  onBlockApp: (appId: string) => void;
  onAddIpRule: (ip: string, note: string) => void;
  onInspectApp: (appId: string) => void;
  aiConfig?: AiAnalystConfig | null;
  onOpenAiSettings?: () => void;
}

interface AlertTypeVisual {
  icon: React.ComponentType<{ className?: string }>;
  iconClass?: string;
  iconWrapClass: string;
  labelClass: string;
}

const ALERT_TYPE_STYLES: Record<SecurityAlert['type'], AlertTypeVisual> = {
  'Known Malicious Host': {
    icon: ShieldAlert,
    iconWrapClass:
      'bg-red-500/12 text-red-600 border-red-500/25 dark:bg-red-500/15 dark:text-red-400 dark:border-red-500/30',
    labelClass: 'text-red-700 dark:text-red-400',
  },
  'Data Exfiltration Spike': {
    icon: UploadCloud,
    iconWrapClass:
      'bg-rose-500/12 text-rose-600 border-rose-500/25 dark:bg-rose-500/15 dark:text-rose-400 dark:border-rose-500/30',
    labelClass: 'text-rose-700 dark:text-rose-400',
  },
  'Port Scan Detected': {
    icon: Radar,
    iconWrapClass:
      'bg-orange-500/12 text-orange-600 border-orange-500/25 dark:bg-orange-500/15 dark:text-orange-400 dark:border-orange-500/30',
    labelClass: 'text-orange-700 dark:text-orange-400',
  },
  'Suspicious Connection': {
    icon: AlertTriangle,
    iconWrapClass:
      'bg-red-500/12 text-red-600 border-red-500/25 dark:bg-red-500/15 dark:text-red-400 dark:border-red-500/30',
    labelClass: 'text-red-700 dark:text-red-400',
  },
  'First Network Activity': {
    icon: TwoComputersNetworkIcon,
    iconClass: 'h-6 w-6',
    iconWrapClass:
      'bg-amber-500/12 text-amber-600 border-amber-500/25 dark:bg-amber-500/15 dark:text-amber-400 dark:border-amber-500/30',
    labelClass: 'text-amber-700 dark:text-amber-400',
  },
  'New LAN Device': {
    icon: MonitorCableIcon,
    iconClass: 'h-6 w-6',
    iconWrapClass:
      'bg-violet-500/12 text-violet-600 border-violet-500/25 dark:bg-violet-500/15 dark:text-violet-400 dark:border-violet-500/30',
    labelClass: 'text-violet-700 dark:text-violet-400',
  },
  'DNS Server Changed': {
    icon: Globe,
    iconWrapClass:
      'bg-sky-500/12 text-sky-600 border-sky-500/25 dark:bg-sky-500/15 dark:text-sky-400 dark:border-sky-500/30',
    labelClass: 'text-sky-700 dark:text-sky-400',
  },
  'Firewall Blocked': {
    icon: ShieldBan,
    iconWrapClass:
      'bg-emerald-500/12 text-emerald-600 border-emerald-500/25 dark:bg-emerald-500/15 dark:text-emerald-400 dark:border-emerald-500/30',
    labelClass: 'text-emerald-700 dark:text-emerald-400',
  },
};

export const AlertsView: React.FC<AlertsViewProps> = ({
  alerts,
  apps,
  retentionDays,
  onSetRetentionDays,
  onAcknowledge,
  onAcknowledgeAll,
  onDismiss,
  onBlockApp,
  onAddIpRule,
  onInspectApp,
  aiConfig = null,
  onOpenAiSettings,
}) => {
  const [severityFilter, setSeverityFilter] = usePersistentState<'all' | AlertSeverity>(
    'prismwire_alerts_severity',
    'all'
  );
  const [search, setSearch] = useState('');
  // All threat assessments always start collapsed on every visit to Alerts
  const [expandedAlertIds, setExpandedAlertIds] = useState<Record<string, boolean>>({});
  const [reviewOpenIds, setReviewOpenIds] = useState<Record<string, boolean>>({});
  const [aiOpenIds, setAiOpenIds] = useState<Record<string, boolean>>({});
  const [blockedPathAlertIds, setBlockedPathAlertIds] = useState<Record<string, boolean>>({});
  const [aiCache, setAiCache] = useState<Record<string, AiEvaluationResult>>({});

  const toggleExplain = (id: string) => {
    setExpandedAlertIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const toggleReviewActions = (id: string) => {
    setReviewOpenIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const toggleAiEval = (id: string) => {
    setAiOpenIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const appStatusMap = useMemo(() => {
    const m = new Map<string, NetworkApp>();
    apps.forEach((a) => m.set(a.id, a));
    return m;
  }, [apps]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return [...alerts]
      .filter((a) => {
        if (severityFilter !== 'all' && a.severity !== severityFilter) return false;
        if (!q) return true;
        return (
          a.title.toLowerCase().includes(q) ||
          a.description.toLowerCase().includes(q) ||
          (a.appName?.toLowerCase().includes(q) ?? false) ||
          (a.remoteIp?.toLowerCase().includes(q) ?? false) ||
          a.type.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => b.timestamp - a.timestamp);
  }, [alerts, severityFilter, search]);

  const groupedByDay = useMemo(() => {
    const groups: {
      dayKey: string;
      label: string;
      fullDate: string;
      items: SecurityAlert[];
    }[] = [];
    const map = new Map<string, (typeof groups)[number]>();

    filtered.forEach((alert) => {
      const key = getDayKey(alert.timestamp);
      let group = map.get(key);
      if (!group) {
        const heading = formatDayHeading(alert.timestamp);
        group = {
          dayKey: key,
          label: heading.label,
          fullDate: heading.fullDate,
          items: [],
        };
        map.set(key, group);
        groups.push(group);
      }
      group.items.push(alert);
    });

    return groups;
  }, [filtered]);

  const unreadCount = alerts.filter((a) => !a.acknowledged).length;

  const handleExport = () => {
    downloadCsv(
      'glassshark-security-alerts.csv',
      ['Timestamp', 'Severity', 'Type', 'Title', 'Application', 'Remote IP', 'Port', 'Status'],
      filtered.map((a) => [
        new Date(a.timestamp).toISOString(),
        a.severity,
        a.type,
        a.title,
        a.appName ?? '',
        a.remoteIp ?? '',
        a.remotePort ?? '',
        a.acknowledged ? 'Reviewed' : 'Unread',
      ])
    );
  };

  return (
    <div className="space-y-5">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex items-center rounded-md bg-slate-100 p-0.5 dark:bg-slate-900">
            {(
              [
                { id: 'all', label: 'All Events' },
                { id: 'critical', label: 'Critical' },
                { id: 'warning', label: 'Warning' },
                { id: 'info', label: 'Info' },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setSeverityFilter(item.id)}
                className={`rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
                  severityFilter === item.id
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search IP, process, or event..."
              className="w-56 rounded-md border border-slate-200 bg-white py-1.5 pl-8 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-sky-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onOpenAiSettings && (
            <button
              type="button"
              onClick={onOpenAiSettings}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 whitespace-nowrap transition-colors"
              title="Configure on-demand AI Threat Analyst settings"
            >
              <Sparkles
                className={`h-3.5 w-3.5 ${
                  aiConfig?.enabled
                    ? 'text-sky-600 dark:text-sky-400'
                    : 'text-slate-400 dark:text-slate-500'
                }`}
              />
              <span>{aiConfig?.enabled ? 'AI: Ready' : 'AI: Off'}</span>
            </button>
          )}
          <div
            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 dark:border-slate-800 dark:bg-slate-900/70"
            title="How long GlassShark keeps alert logs saved locally"
          >
            <Calendar className="h-3.5 w-3.5 text-slate-400" />
            <span className="text-[11px] text-slate-500 dark:text-slate-400 whitespace-nowrap">
              Saved:
            </span>
            {([7, 30, 90] as AlertRetentionDays[]).map((days) => (
              <button
                key={days}
                type="button"
                onClick={() => onSetRetentionDays(days)}
                className={`rounded px-1.5 py-0.5 font-mono text-[11px] font-medium whitespace-nowrap transition-colors ${
                  retentionDays === days
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                    : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                {days}d
              </button>
            ))}
          </div>

          {unreadCount > 0 && (
            <button
              type="button"
              onClick={onAcknowledgeAll}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 whitespace-nowrap hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <CheckCheck className="h-3.5 w-3.5" />
              Mark All Reviewed
            </button>
          )}

          <button
            type="button"
            onClick={handleExport}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 whitespace-nowrap hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <Download className="h-3.5 w-3.5" />
            Export Log
          </button>
        </div>
      </div>

      {/* Scannable Two-Column Alert Ledger */}
      <section className="rounded-xl border border-slate-200 bg-white divide-y divide-slate-200 dark:border-white/[0.08] dark:bg-[#0E1422]/85 dark:divide-white/[0.07] overflow-hidden">
        {/* Column Guide Header */}
        <div className="hidden md:grid md:grid-cols-[230px_1fr_auto] items-center gap-5 border-b border-slate-200 px-4 py-2.5 text-[11px] font-medium text-slate-500 dark:border-white/[0.08] dark:text-slate-400">
          <span>Alert Type &amp; Time</span>
          <span>Event Summary &amp; Source</span>
          <span className="text-right">Actions</span>
        </div>

        {filtered.length === 0 ? (
          <div className="px-6 py-12 text-center">
            <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
              No security events match your current filter.
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              GlassShark continuously monitors first-time network processes, unusual egress spikes, and DNS or LAN changes.
            </p>
          </div>
        ) : (
          groupedByDay.map((group) => (
            <div key={group.dayKey} className="divide-y divide-slate-200 dark:divide-white/[0.07]">
              {/* Day Group Header */}
              <div className="flex items-center justify-between gap-3 bg-slate-100/80 px-4 py-2 dark:bg-white/[0.035]">
                <div className="flex items-center gap-2">
                  <Calendar className="h-3.5 w-3.5 text-slate-400" />
                  <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                    {group.label}
                  </span>
                  {(group.label === 'Today' || group.label === 'Yesterday') && (
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">
                      · {group.fullDate}
                    </span>
                  )}
                </div>
                <span className="font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                  {group.items.length} {group.items.length === 1 ? 'event' : 'events'}
                </span>
              </div>

              {group.items.map((alert) => {
                const linkedApp = alert.appId ? appStatusMap.get(alert.appId) : undefined;
                const isAppBlocked = linkedApp?.firewallState === 'blocked';
                const explanation = explainAlert(alert, linkedApp);
                const isExplaining = Boolean(expandedAlertIds[alert.id]);
                const typeStyle = ALERT_TYPE_STYLES[alert.type];
                const TypeIcon = typeStyle.icon;

            return (
              <article
                key={alert.id}
                className={`p-4 transition-colors ${
                  !alert.acknowledged
                    ? 'bg-slate-50/80 dark:bg-white/[0.025]'
                    : ''
                }`}
              >
                <div className="grid grid-cols-1 gap-4 md:grid-cols-[230px_1fr_auto] items-start">
                  {/* Column 1: Dedicated Fixed-Width Alert Type Rail */}
                  <div className="flex items-start gap-3">
                    <div
                      className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border ${typeStyle.iconWrapClass}`}
                      aria-hidden="true"
                    >
                      <TypeIcon className={typeStyle.iconClass ?? 'h-[18px] w-[18px]'} />
                    </div>
                    <div className="min-w-0">
                      <div className={`text-xs font-semibold leading-snug ${typeStyle.labelClass}`}>
                        {alert.type}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                        <span
                          className={
                            alert.severity === 'critical'
                              ? 'font-semibold text-red-600 dark:text-red-400'
                              : alert.severity === 'warning'
                                ? 'font-medium text-amber-600 dark:text-amber-400'
                                : 'text-slate-500 dark:text-slate-400'
                          }
                        >
                          {alert.severity === 'critical'
                            ? 'Critical'
                            : alert.severity === 'warning'
                              ? 'Warning'
                              : 'Info'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums" title={formatTime(alert.timestamp)}>
                          {formatRelativeTime(alert.timestamp)}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Column 2: Clean Event Headline, Description, Source, and Assessment Toggle */}
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        {alert.title}
                      </h3>
                      {!alert.acknowledged && (
                        <span className="text-[11px] font-semibold text-sky-600 dark:text-sky-400">
                          · Unreviewed
                        </span>
                      )}
                    </div>

                    <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-400 max-w-2xl">
                      {alert.description}
                    </p>

                    <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                      {alert.appName && (
                        <span>
                          Process:{' '}
                          {linkedApp ? (
                            <button
                              type="button"
                              onClick={() => alert.appId && onInspectApp(alert.appId)}
                              className="font-medium text-slate-800 underline underline-offset-2 hover:text-sky-600 dark:text-slate-200 dark:hover:text-sky-400"
                            >
                              {alert.appName}
                            </button>
                          ) : (
                            <span className="font-medium text-slate-700 dark:text-slate-300">
                              {alert.appName}{' '}
                              <span className="rounded bg-slate-200/80 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-400">
                                Exited
                              </span>
                            </span>
                          )}
                        </span>
                      )}
                      {alert.remoteIp && (
                        <span className="font-mono tabular-nums">
                          Endpoint: {alert.remoteIp}
                          {alert.remotePort ? `:${alert.remotePort}` : ''}
                          {alert.country ? ` (${alert.country})` : ''}
                        </span>
                      )}
                      {explanation && (
                        <button
                          type="button"
                          onClick={() => toggleExplain(alert.id)}
                          className="inline-flex items-center gap-1 font-medium text-sky-600 hover:text-sky-500 dark:text-sky-400 whitespace-nowrap"
                        >
                          <HelpCircle className="h-3.5 w-3.5" />
                          <span>{isExplaining ? 'Hide assessment' : 'Why is this a threat?'}</span>
                          {isExplaining ? (
                            <ChevronUp className="h-3 w-3" />
                          ) : (
                            <ChevronDown className="h-3 w-3" />
                          )}
                        </button>
                      )}
                    </div>

                    {alert.processSnapshot && (
                      <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                        <span className="font-medium text-slate-600 dark:text-slate-300">
                          Process details at {formatTime(alert.processSnapshot.capturedAt)}:
                        </span>
                        <span className="font-mono">{alert.processSnapshot.binaryName}</span>
                        <span>·</span>
                        <span>{alert.processSnapshot.publisher || 'Unknown Publisher'}</span>
                        <span>·</span>
                        <span
                          className={
                            alert.processSnapshot.signed
                              ? 'text-emerald-600 dark:text-emerald-400 font-medium'
                              : 'text-amber-600 dark:text-amber-400 font-medium'
                          }
                        >
                          {alert.processSnapshot.signed ? 'Signed' : 'Unsigned'}
                        </span>
                        {alert.processSnapshot.path && (
                          <>
                            <span>·</span>
                            <span
                              className="font-mono truncate max-w-md"
                              title={alert.processSnapshot.path}
                            >
                              {alert.processSnapshot.path}
                            </span>
                          </>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Column 3: Direct Remediation Actions (Reviewed alerts collapse cleanly behind a single Review button) */}
                  <div className="flex flex-wrap items-center justify-end gap-2 shrink-0">
                    {alert.acknowledged && !reviewOpenIds[alert.id] ? (
                      <button
                        type="button"
                        onClick={() => toggleReviewActions(alert.id)}
                        className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-slate-100 whitespace-nowrap transition-colors"
                        title="Show Analyze, Block, and Delete options for this reviewed alert"
                      >
                        <span>Review</span>
                        <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => toggleAiEval(alert.id)}
                          className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-semibold whitespace-nowrap transition-colors ${
                            aiOpenIds[alert.id]
                              ? 'border-amber-400/60 bg-amber-50 text-amber-800 hover:bg-amber-100 dark:border-amber-400/40 dark:bg-amber-500/15 dark:text-amber-300 dark:hover:bg-amber-500/25'
                              : 'border-sky-500/40 bg-sky-500/10 text-sky-700 hover:bg-sky-500/20 dark:text-sky-300'
                          }`}
                          title={
                            aiOpenIds[alert.id]
                              ? 'Hide the AI Threat Analyst panel'
                              : 'Analyze sanitized metadata for this alert with AI'
                          }
                        >
                          <Sparkles className="h-3.5 w-3.5" />
                          <span>{aiOpenIds[alert.id] ? 'Hide AI' : 'Analyze'}</span>
                        </button>

                        {linkedApp ? (
                          <button
                            type="button"
                            onClick={() => onBlockApp(linkedApp.id)}
                            disabled={isAppBlocked}
                            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                              isAppBlocked
                                ? 'border border-slate-200 text-slate-500 dark:border-slate-700 dark:text-slate-400'
                                : 'bg-red-600 text-white hover:bg-red-500'
                            }`}
                          >
                            <ShieldBan className="h-3.5 w-3.5" />
                            {isAppBlocked ? 'Process Blocked' : 'Block Process'}
                          </button>
                        ) : (
                          alert.processSnapshot?.path &&
                          alert.processSnapshot.path.includes('\\') &&
                          !alert.processSnapshot.path.toLowerCase().includes('(protected system process)') &&
                          typeof window !== 'undefined' &&
                          window.glasssharkDesktop?.isDesktop && (
                            <button
                              type="button"
                              disabled={Boolean(blockedPathAlertIds[alert.id])}
                              onClick={async () => {
                                const snap = alert.processSnapshot!;
                                const ruleId = buildWindowsRuleId({
                                  binaryName: snap.binaryName,
                                  path: snap.path,
                                });
                                const res = await window.glasssharkDesktop?.blockApp(ruleId, snap.path);
                                if (res?.ok) {
                                  setBlockedPathAlertIds((prev) => ({ ...prev, [alert.id]: true }));
                                }
                              }}
                              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                                blockedPathAlertIds[alert.id]
                                  ? 'border border-slate-200 text-slate-500 dark:border-slate-700 dark:text-slate-400'
                                  : 'bg-red-600 text-white hover:bg-red-500'
                              }`}
                              title="Process has exited; create a Windows Defender Firewall rule blocking this executable path"
                            >
                              <ShieldBan className="h-3.5 w-3.5" />
                              {blockedPathAlertIds[alert.id] ? 'Path Blocked' : 'Block Executable Path'}
                            </button>
                          )
                        )}

                        {alert.remoteIp &&
                          !alert.remoteIp.startsWith('192.168.') &&
                          alert.remoteIp !== '1.1.1.1' && (
                            <button
                              type="button"
                              onClick={() =>
                                onAddIpRule(alert.remoteIp!, `Blocked from alert: ${alert.type}`)
                              }
                              className="rounded-md border border-slate-300 px-2.5 py-1.5 text-xs font-medium text-slate-700 whitespace-nowrap hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                            >
                              Block IP
                            </button>
                          )}

                        {!alert.acknowledged && (
                          <button
                            type="button"
                            onClick={() => {
                              setReviewOpenIds((prev) => {
                                const next = { ...prev };
                                delete next[alert.id];
                                return next;
                              });
                              onAcknowledge(alert.id);
                            }}
                            className="rounded-md border border-slate-300 p-1.5 text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
                            title="Mark as reviewed"
                            aria-label="Mark alert as reviewed"
                          >
                            <Check className="h-3.5 w-3.5" />
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => onDismiss(alert.id)}
                          className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-red-600 dark:hover:bg-slate-800 dark:hover:text-red-400"
                          title="Delete alert"
                          aria-label="Delete alert"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>

                        {alert.acknowledged && (
                          <button
                            type="button"
                            onClick={() => toggleReviewActions(alert.id)}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1.5 text-xs font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-800 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                            title="Collapse review options"
                          >
                            <ChevronUp className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>

                {aiOpenIds[alert.id] && (
                  <div className="mt-3.5 md:pl-[246px]">
                    <AiEvaluationCard
                      alertType={alert.type}
                      payload={buildSanitizedAlertPayload(alert, linkedApp, aiConfig)}
                      onOpenAiSettings={onOpenAiSettings}
                      initialResult={aiCache[alert.id] ?? null}
                      onResultChange={(res) => {
                        if (res.ok) {
                          setAiCache((prev) => ({ ...prev, [alert.id]: res }));
                        }
                      }}
                    />
                  </div>
                )}

                {explanation && isExplaining && (
                  <div className="mt-3.5 md:pl-[246px]">
                    <ThreatExplanationPanel explanation={explanation} />
                  </div>
                )}
              </article>
            );
          })}
            </div>
          ))
        )}
      </section>
    </div>
  );
};
