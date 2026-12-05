import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  BellRing,
  HelpCircle,
  Plus,
  Search,
  Shield,
  ShieldAlert,
  ShieldBan,
  ShieldCheck,
  Trash2,
  Zap,
} from 'lucide-react';
import { usePersistentState } from '../hooks/usePersistentState';
import {
  CustomFirewallRule,
  FirewallMode,
  NetworkApp,
  ThreatProtectionPolicy,
  ThreatTier,
} from '../types/network';
import { formatBytes, formatRelativeTime, formatSpeed } from '../utils/format';
import { explainAppImpact, explainAppThreat } from '../utils/threatExplainer';
import { AppImpactPanel } from './AppImpactPanel';
import { ThreatExplanationPanel } from './ThreatExplanationPanel';

interface FirewallViewProps {
  apps: NetworkApp[];
  customRules: CustomFirewallRule[];
  firewallMode: FirewallMode;
  pendingApps: NetworkApp[];
  activeThreatCount: number;
  threatPolicy: ThreatProtectionPolicy;
  onUpdateThreatPolicy: (patch: Partial<ThreatProtectionPolicy>) => void;
  onSimulateTierThreat: (tier: ThreatTier) => void;
  onSetFirewallMode: (mode: FirewallMode) => void;
  onSetAppState: (appId: string, state: 'allowed' | 'blocked') => void;
  onToggleAppBlock: (appId: string) => void;
  onTrustApp?: (appId: string) => void;
  onUntrustApp?: (appId: string) => void;
  onBlockAllSuspicious: () => void;
  onAddCustomRule: (rule: Omit<CustomFirewallRule, 'id' | 'createdAt' | 'hits'>) => void;
  onRemoveCustomRule: (ruleId: string) => void;
  onInspectApp: (appId: string) => void;
  isWindowsDesktop?: boolean;
  isAdmin?: boolean;
  desktopError?: string | null;
  onRelaunchAsAdmin?: () => void;
  onClearDesktopError?: () => void;
}

const FIREWALL_MODES: {
  id: FirewallMode;
  label: string;
  description: string;
}[] = [
  {
    id: 'click-to-block',
    label: 'Click to Block',
    description: 'Permit outbound apps by default; click any process to cut its network access immediately.',
  },
  {
    id: 'ask-to-connect',
    label: 'Ask to Connect',
    description: 'Hold new or unrecognized executables in a pending queue until you explicitly Allow or Block.',
  },
  {
    id: 'block-all',
    label: 'Pause Internet',
    description: 'Temporarily hold all outbound PC traffic without modifying your individual app rules. Click Resume Internet anytime.',
  },
];

export const FirewallView: React.FC<FirewallViewProps> = ({
  apps,
  customRules,
  firewallMode,
  pendingApps,
  activeThreatCount,
  threatPolicy,
  onUpdateThreatPolicy,
  onSimulateTierThreat,
  onSetFirewallMode,
  onSetAppState,
  onToggleAppBlock,
  onTrustApp,
  onUntrustApp,
  onBlockAllSuspicious,
  onAddCustomRule,
  onRemoveCustomRule,
  onInspectApp,
  isWindowsDesktop = false,
  isAdmin = true,
  desktopError = null,
  onRelaunchAsAdmin,
  onClearDesktopError,
}) => {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = usePersistentState<
    'all' | 'allowed' | 'blocked' | 'flagged'
  >('prismwire_firewall_statusFilter', 'all');
  const [explainedRuleAppId, setExplainedRuleAppId] = useState<string | null>(null);

  // Custom rule form state
  const [ruleTarget, setRuleTarget] = useState('');
  const [ruleType, setRuleType] = useState<'ip' | 'domain' | 'port'>('ip');
  const [ruleDirection, setRuleDirection] = useState<'both' | 'outbound' | 'inbound'>('both');
  const [ruleNote, setRuleNote] = useState('');
  const [ruleError, setRuleError] = useState<string | null>(null);

  const filteredApps = useMemo(() => {
    const q = search.trim().toLowerCase();
    return [...apps]
      .filter((app) => {
        if (statusFilter === 'allowed' && app.firewallState !== 'allowed') return false;
        if (statusFilter === 'blocked' && app.firewallState !== 'blocked') return false;
        if (statusFilter === 'flagged' && app.riskLevel === 'safe') return false;
        if (!q) return true;
        return (
          app.name.toLowerCase().includes(q) ||
          app.binaryName.toLowerCase().includes(q) ||
          app.publisher.toLowerCase().includes(q) ||
          app.path.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const order = (r: NetworkApp['riskLevel']) =>
          r === 'suspicious' ? 0 : r === 'elevated' ? 1 : 2;
        if (order(a.riskLevel) !== order(b.riskLevel)) {
          return order(a.riskLevel) - order(b.riskLevel);
        }
        return b.inBps + b.outBps - (a.inBps + a.outBps);
      });
  }, [apps, search, statusFilter]);

  const handleAddRule = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = ruleTarget.trim();
    if (!cleaned) {
      setRuleError('Enter an IP address, domain, or port number.');
      return;
    }
    if (ruleType === 'port' && !/^\d{1,5}$/.test(cleaned)) {
      setRuleError('Port must be a number between 1 and 65535.');
      return;
    }
    setRuleError(null);
    onAddCustomRule({
      target: cleaned,
      targetType: ruleType,
      direction: ruleDirection,
      action: 'block',
      note: ruleNote.trim() || 'Manual firewall rule',
    });
    setRuleTarget('');
    setRuleNote('');
  };

  return (
    <div className="space-y-6">
      {isWindowsDesktop && !isAdmin && (
        <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-400/50 bg-amber-50/80 px-4 py-3 text-xs dark:border-amber-500/40 dark:bg-amber-950/30">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <div>
              <div className="font-semibold text-amber-900 dark:text-amber-200">
                Administrator Rights Needed for Windows Defender Firewall Enforcement
              </div>
              <p className="mt-0.5 text-amber-800/85 dark:text-amber-300/80">
                Live traffic, DNS, and LAN monitoring are active. To block applications, IPs, domains, or ports directly in Windows Defender Firewall, relaunch GlassShark as Administrator.
              </p>
            </div>
          </div>
          {onRelaunchAsAdmin && (
            <button
              type="button"
              onClick={onRelaunchAsAdmin}
              className="rounded-md bg-amber-600 px-3 py-1.5 text-xs font-medium text-white whitespace-nowrap hover:bg-amber-500"
            >
              Relaunch as Administrator
            </button>
          )}
        </section>
      )}

      {isWindowsDesktop && desktopError && (
        <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-400/50 bg-red-50/80 px-4 py-2.5 text-xs text-red-800 dark:border-red-500/40 dark:bg-red-950/30 dark:text-red-200">
          <span>Windows Firewall notice: {desktopError}</span>
          {onClearDesktopError && (
            <button
              type="button"
              onClick={onClearDesktopError}
              className="font-medium underline hover:opacity-80"
            >
              Dismiss
            </button>
          )}
        </section>
      )}

      {/* Firewall Mode Selector */}
      <section className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#111827]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Firewall Enforcement Mode
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Choose how GlassShark intercepts outbound and inbound connections across host processes.
            </p>
          </div>
          {activeThreatCount > 0 && (
            <button
              type="button"
              onClick={onBlockAllSuspicious}
              className="inline-flex items-center gap-1.5 rounded-md bg-red-600 px-3.5 py-2 text-xs font-medium text-white whitespace-nowrap shrink-0 transition-colors hover:bg-red-500"
            >
              <ShieldBan className="h-3.5 w-3.5" />
              Quarantine {activeThreatCount} Flagged Process{activeThreatCount > 1 ? 'es' : ''}
            </button>
          )}
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-3">
          {FIREWALL_MODES.map((m) => {
            const active = firewallMode === m.id;
            const isLockdown = m.id === 'block-all';
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => onSetFirewallMode(m.id)}
                className={`rounded-md border p-4 text-left transition-colors ${
                  active
                    ? isLockdown
                      ? 'border-amber-500 bg-amber-50/70 dark:border-amber-500/70 dark:bg-amber-950/30'
                      : 'border-sky-500 bg-sky-50/70 dark:border-sky-500/70 dark:bg-sky-950/30'
                    : 'border-slate-200 hover:border-slate-300 dark:border-slate-800 dark:hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span
                    className={`text-sm font-semibold ${
                      active
                        ? isLockdown
                          ? 'text-amber-700 dark:text-amber-300'
                          : 'text-sky-700 dark:text-sky-300'
                        : 'text-slate-900 dark:text-slate-100'
                    }`}
                  >
                    {m.label}
                  </span>
                  <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    {active ? 'Active' : 'Select'}
                  </span>
                </div>
                <p className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                  {m.description}
                </p>
              </button>
            );
          })}
        </div>
      </section>

      {/* Tiered Threat Protection Guardrails (Tier 1 Auto-Block + Tier 2 Behavioral Alerting) */}
      <section className="rounded-lg border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#111827]">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Tiered Threat Protection Guardrails
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Automatically stops confirmed high-confidence threats with a one-click override popup, while alerting first on behavioral anomalies so legitimate apps are not broken.
            </p>
          </div>

          <button
            type="button"
            onClick={() =>
              onUpdateThreatPolicy({ showThreatPopups: !threatPolicy.showThreatPopups })
            }
            className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
              threatPolicy.showThreatPopups
                ? 'border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300'
                : 'border-slate-300 text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800'
            }`}
          >
            <BellRing className="h-3.5 w-3.5" />
            Intervention Popups: {threatPolicy.showThreatPopups ? 'On' : 'Off'}
          </button>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
          {/* Tier 1: High-Confidence Auto-Block */}
          <div className="rounded-md border border-slate-200 bg-slate-50/60 p-4 dark:border-slate-800 dark:bg-slate-900/45 flex flex-col justify-between gap-4">
            <div className="space-y-2.5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <ShieldBan className="h-4 w-4 text-red-500 shrink-0" />
                    <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      Tier 1 · High-Confidence Threats
                    </h3>
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                    Immediately blocks known malicious C2 endpoints, unsigned Temp-folder exfiltration, cryptojackers, and active port scans, then opens an override popup with a one-click{' '}
                    <span className="font-medium text-slate-800 dark:text-slate-200">
                      Allow (Override)
                    </span>{' '}
                    option.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() =>
                    onUpdateThreatPolicy({
                      autoBlockHighConfidence: !threatPolicy.autoBlockHighConfidence,
                    })
                  }
                  className={`rounded-md border px-3 py-1 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                    threatPolicy.autoBlockHighConfidence
                      ? 'border-red-500/40 bg-red-600 text-white hover:bg-red-500'
                      : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'
                  }`}
                >
                  {threatPolicy.autoBlockHighConfidence ? 'Auto-Block On' : 'Alert Only'}
                </button>
              </div>

              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                <span className="font-medium text-slate-700 dark:text-slate-300">Covered triggers:</span>{' '}
                Known C2 / malicious IPs · Unsigned Temp executables · Cryptojackers · Active port scans
              </div>
            </div>

            <div className="flex items-center justify-between gap-3 border-t border-slate-200/80 pt-3 dark:border-slate-800/80">
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                {threatPolicy.autoBlockHighConfidence
                  ? 'Active: Drops traffic immediately and prompts to Keep Blocked or Allow.'
                  : 'Paused: Logs and alerts without auto-blocking.'}
              </span>
              <button
                type="button"
                onClick={() => onSimulateTierThreat('high-confidence')}
                className="inline-flex items-center gap-1.5 rounded-md border border-red-500/35 px-2.5 py-1 text-xs font-medium text-red-700 whitespace-nowrap shrink-0 hover:bg-red-500/10 dark:text-red-400"
              >
                <Zap className="h-3.5 w-3.5" />
                Test Tier 1
              </button>
            </div>
          </div>

          {/* Tier 2: Behavioral Anomalies */}
          <div className="rounded-md border border-slate-200 bg-slate-50/60 p-4 dark:border-slate-800 dark:bg-slate-900/45 flex flex-col justify-between gap-4">
            <div className="space-y-2.5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <AlertTriangle className="h-4 w-4 text-amber-500 shrink-0" />
                    <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      Tier 2 · Behavioral Anomalies
                    </h3>
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                    Never silently auto-blocked. Keeps signed cloud backups, VPNs, video calls, and updaters running while surfacing a plain-language alert so you decide whether to block.
                  </p>
                </div>
              </div>

              <div className="inline-flex items-center rounded-md bg-slate-200/70 p-0.5 dark:bg-slate-950/70">
                <button
                  type="button"
                  onClick={() =>
                    onUpdateThreatPolicy({ behaviorAnomalyAction: 'alert-only' })
                  }
                  className={`rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
                    threatPolicy.behaviorAnomalyAction === 'alert-only'
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                  }`}
                >
                  Alert Only (Recommended)
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onUpdateThreatPolicy({ behaviorAnomalyAction: 'ask-to-connect' })
                  }
                  className={`rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
                    threatPolicy.behaviorAnomalyAction === 'ask-to-connect'
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                  }`}
                >
                  Hold &amp; Ask to Connect
                </button>
              </div>

              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                <span className="font-medium text-slate-700 dark:text-slate-300">Covered triggers:</span>{' '}
                First network activity · Unusual upload spikes · Unverified updaters · DNS &amp; LAN changes
              </div>
            </div>

            <div className="flex items-center justify-between gap-3 border-t border-slate-200/80 pt-3 dark:border-slate-800/80">
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                {threatPolicy.behaviorAnomalyAction === 'alert-only'
                  ? 'Active: Alerts with a one-click Block Process option without breaking apps.'
                  : 'Active: Holds new anomalies in Pending Approvals until you allow or block.'}
              </span>
              <button
                type="button"
                onClick={() => onSimulateTierThreat('behavioral')}
                className="inline-flex items-center gap-1.5 rounded-md border border-amber-500/40 px-2.5 py-1 text-xs font-medium text-amber-700 whitespace-nowrap shrink-0 hover:bg-amber-500/10 dark:text-amber-300"
              >
                <Zap className="h-3.5 w-3.5" />
                Test Tier 2
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Pending Ask-to-Connect Queue */}
      {pendingApps.length > 0 && (
        <section className="rounded-lg border border-amber-300 bg-amber-50/60 p-4 dark:border-amber-800/70 dark:bg-amber-950/25">
          <div className="flex items-center gap-2 text-sm font-semibold text-amber-800 dark:text-amber-300">
            <AlertTriangle className="h-4 w-4" />
            Pending Connection Approvals ({pendingApps.length})
          </div>
          <div className="mt-3 divide-y divide-amber-200/70 dark:divide-amber-900/50">
            {pendingApps.map((app) => (
              <div key={app.id} className="py-3 space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="font-semibold text-slate-900 dark:text-slate-100">
                      {app.name}{' '}
                      <span className="font-mono font-normal text-slate-600 dark:text-slate-400">
                        ({app.binaryName})
                      </span>
                    </div>
                    <div className="mt-0.5 text-slate-600 dark:text-slate-400">
                      Target: {app.hosts[0]?.ip}:{app.hosts[0]?.port} · {app.hosts[0]?.country} ·{' '}
                      {app.path}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onSetAppState(app.id, 'allowed')}
                      className="rounded-md border border-emerald-600/40 bg-white px-3 py-1.5 text-xs font-medium text-emerald-700 hover:bg-emerald-50 dark:bg-slate-900 dark:text-emerald-400"
                    >
                      Allow Once
                    </button>
                    <button
                      type="button"
                      onClick={() => onSetAppState(app.id, 'blocked')}
                      className="rounded-md bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-500"
                    >
                      Block Process
                    </button>
                  </div>
                </div>
                {app.riskLevel !== 'safe' ? (
                  <ThreatExplanationPanel explanation={explainAppThreat(app)} compact />
                ) : (
                  <AppImpactPanel impact={explainAppImpact(app)} compact />
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Application Firewall Rules Table */}
      <section className="rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#111827]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
          <div className="flex items-center gap-3">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Application Access Rules
            </h2>
            <div className="inline-flex items-center rounded-md bg-slate-100 p-0.5 dark:bg-slate-900">
              {(
                [
                  { id: 'all', label: 'All' },
                  { id: 'allowed', label: 'Allowed' },
                  { id: 'blocked', label: 'Blocked' },
                  { id: 'flagged', label: 'Flagged' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setStatusFilter(tab.id)}
                  className={`rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
                    statusFilter === tab.id
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search app, path, or publisher..."
              className="w-60 rounded-md border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-sky-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800 dark:text-slate-400">
                <th className="py-2.5 pl-4 pr-3 font-medium">Process &amp; Path</th>
                <th className="px-3 py-2.5 font-medium">Trust &amp; Risk</th>
                <th className="px-3 py-2.5 font-medium text-right">Live Rate</th>
                <th className="px-3 py-2.5 font-medium text-right">Cumulative</th>
                <th className="py-2.5 pl-3 pr-4 font-medium text-right">Policy</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/80 dark:divide-slate-800/80">
              {filteredApps.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-slate-500 dark:text-slate-400">
                    No applications match the active filter.
                  </td>
                </tr>
              ) : (
                filteredApps.map((app) => {
                  const isBlocked = app.firewallState === 'blocked';
                  const isFlagged = app.riskLevel !== 'safe' || app.firewallState === 'pending';
                  const isExplaining = explainedRuleAppId === app.id;
                  return (
                    <React.Fragment key={app.id}>
                      <tr className="transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="py-3 pl-4 pr-3">
                          <button
                            type="button"
                            onClick={() => onInspectApp(app.id)}
                            className="text-left group"
                          >
                            <div className="font-medium text-slate-900 group-hover:text-sky-600 dark:text-slate-100 dark:group-hover:text-sky-400">
                              {app.name}
                            </div>
                            <div className="mt-0.5 font-mono text-[11px] text-slate-500 dark:text-slate-400 truncate max-w-md">
                              {app.path}
                            </div>
                          </button>
                        </td>
                        <td className="px-3 py-3 whitespace-nowrap">
                          <div className="flex items-center gap-2.5">
                            {app.riskLevel === 'suspicious' ? (
                              <span className="inline-flex items-center gap-1.5 font-medium text-red-600 dark:text-red-400">
                                <ShieldAlert className="h-3.5 w-3.5" />
                                Suspicious · Unsigned
                              </span>
                            ) : app.riskLevel === 'elevated' ? (
                              <span className="inline-flex items-center gap-1.5 font-medium text-amber-600 dark:text-amber-400">
                                <AlertTriangle className="h-3.5 w-3.5" />
                                Elevated · Unverified
                              </span>
                            ) : app.userTrusted ? (
                              <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400">
                                <ShieldCheck className="h-3.5 w-3.5" />
                                Trusted by you
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400">
                                <ShieldCheck className="h-3.5 w-3.5" />
                                Verified · {app.publisher}
                              </span>
                            )}

                            {isFlagged ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExplainedRuleAppId(isExplaining ? null : app.id)
                                  }
                                  className="inline-flex items-center gap-1 text-[11px] font-medium text-sky-600 hover:text-sky-500 dark:text-sky-400"
                                >
                                  <HelpCircle className="h-3 w-3" />
                                  {isExplaining ? 'Hide' : 'Assess risk'}
                                </button>
                                {onTrustApp && (
                                  <button
                                    type="button"
                                    onClick={() => onTrustApp(app.id)}
                                    className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-600 hover:text-emerald-500 dark:text-emerald-400"
                                  >
                                    <ShieldCheck className="h-3 w-3" />
                                    Trust
                                  </button>
                                )}
                              </>
                            ) : (
                              <button
                                type="button"
                                onClick={() =>
                                  setExplainedRuleAppId(isExplaining ? null : app.id)
                                }
                                className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 hover:text-sky-600 dark:text-slate-400 dark:hover:text-sky-400"
                                title="See what stops working if you block this app"
                              >
                                <HelpCircle className="h-3 w-3" />
                                {isExplaining ? 'Hide impact' : 'Impact'}
                              </button>
                            )}

                            {app.userTrusted && onUntrustApp && (
                              <button
                                type="button"
                                onClick={() => onUntrustApp(app.id)}
                                className="text-[11px] font-medium text-slate-500 underline underline-offset-2 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200"
                              >
                                Revoke
                              </button>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-3 text-right font-mono tabular-nums text-slate-800 dark:text-slate-200 whitespace-nowrap">
                          {formatSpeed(app.inBps + app.outBps)}
                        </td>
                        <td className="px-3 py-3 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                          {formatBytes(app.totalInBytes + app.totalOutBytes)}
                        </td>
                        <td className="py-3 pl-3 pr-4 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => onToggleAppBlock(app.id)}
                            className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors ${
                              isBlocked
                                ? 'border-red-500/50 bg-red-600 text-white hover:bg-red-500'
                                : 'border-slate-300 bg-white text-slate-700 hover:border-red-500 hover:text-red-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-red-500 dark:hover:text-red-400'
                            }`}
                          >
                            {isBlocked ? (
                              <>
                                <ShieldBan className="h-3.5 w-3.5" />
                                Blocked
                              </>
                            ) : (
                              <>
                                <Shield className="h-3.5 w-3.5" />
                                Allowed
                              </>
                            )}
                          </button>
                        </td>
                      </tr>
                      {isExplaining && (
                        <tr className="bg-slate-50/70 dark:bg-slate-900/50">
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
      </section>

      {/* Custom IP / Domain / Port Packet Filter Rules */}
      <section className="rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#111827]">
        <div className="border-b border-slate-200 px-4 py-3 dark:border-slate-800">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Custom Packet Filter Rules
          </h2>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            Block specific remote IPs, CIDR ranges, domains, or ports across all applications.
          </p>
        </div>

        <form
          onSubmit={handleAddRule}
          className="flex flex-wrap items-end gap-3 border-b border-slate-200 bg-slate-50/70 px-4 py-3.5 dark:border-slate-800 dark:bg-slate-900/40"
        >
          <div>
            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
              Match Type
            </label>
            <select
              value={ruleType}
              onChange={(e) => setRuleType(e.target.value as 'ip' | 'domain' | 'port')}
              className="mt-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-sky-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            >
              <option value="ip">IP / CIDR</option>
              <option value="domain">Domain</option>
              <option value="port">Port</option>
            </select>
          </div>

          <div className="flex-1 min-w-[180px]">
            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
              Target ({ruleType === 'ip' ? 'e.g. 185.220.101.44' : ruleType === 'domain' ? 'e.g. tor-relay.org' : 'e.g. 4444'})
            </label>
            <input
              type="text"
              value={ruleTarget}
              onChange={(e) => setRuleTarget(e.target.value)}
              placeholder={
                ruleType === 'ip'
                  ? '185.220.101.44'
                  : ruleType === 'domain'
                    ? 'malicious-host.net'
                    : '4444'
              }
              className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-sky-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            />
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
              Direction
            </label>
            <select
              value={ruleDirection}
              onChange={(e) =>
                setRuleDirection(e.target.value as 'both' | 'outbound' | 'inbound')
              }
              className="mt-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-sky-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            >
              <option value="both">Both</option>
              <option value="outbound">Outbound</option>
              <option value="inbound">Inbound</option>
            </select>
          </div>

          <div className="flex-1 min-w-[160px]">
            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
              Reason / Note
            </label>
            <input
              type="text"
              value={ruleNote}
              onChange={(e) => setRuleNote(e.target.value)}
              placeholder="C2 endpoint block"
              className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-sky-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            />
          </div>

          <button
            type="submit"
            className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white whitespace-nowrap hover:bg-slate-800 dark:bg-sky-600 dark:hover:bg-sky-500"
          >
            <Plus className="h-3.5 w-3.5" />
            Add Block Rule
          </button>

          {ruleError && (
            <div className="w-full text-xs text-red-600 dark:text-red-400">{ruleError}</div>
          )}
        </form>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800 dark:text-slate-400">
                <th className="py-2.5 pl-4 pr-3 font-medium">Target</th>
                <th className="px-3 py-2.5 font-medium">Type &amp; Direction</th>
                <th className="px-3 py-2.5 font-medium">Note</th>
                <th className="px-3 py-2.5 font-medium text-right">Matched Packets</th>
                <th className="py-2.5 pl-3 pr-4 font-medium text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/80 dark:divide-slate-800/80">
              {customRules.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-6 text-center text-slate-500 dark:text-slate-400">
                    No custom packet filter rules configured yet.
                  </td>
                </tr>
              ) : (
                customRules.map((r) => (
                  <tr key={r.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="py-2.5 pl-4 pr-3 font-mono font-medium text-slate-900 dark:text-slate-100">
                      {r.target}
                    </td>
                    <td className="px-3 py-2.5 text-slate-600 dark:text-slate-400">
                      Block · {r.targetType.toUpperCase()} · {r.direction}
                    </td>
                    <td className="px-3 py-2.5 text-slate-600 dark:text-slate-400">
                      {r.note} · {formatRelativeTime(r.createdAt)}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-800 dark:text-slate-200">
                      {r.hits.toLocaleString()}
                    </td>
                    <td className="py-2.5 pl-3 pr-4 text-right">
                      <button
                        type="button"
                        onClick={() => onRemoveCustomRule(r.id)}
                        className="inline-flex items-center gap-1 text-slate-500 hover:text-red-600 dark:text-slate-400 dark:hover:text-red-400"
                        aria-label={`Remove rule ${r.target}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Remove
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
