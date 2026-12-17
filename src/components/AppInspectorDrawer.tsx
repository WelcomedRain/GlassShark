import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Crosshair,
  Globe,
  ShieldAlert,
  ShieldBan,
  ShieldCheck,
  X,
} from 'lucide-react';
import { NetworkApp, SecurityAlert } from '../types/network';
import { formatBytes, formatRelativeTime, formatSpeed, formatTime } from '../utils/format';
import { explainAppImpact, explainAppThreat } from '../utils/threatExplainer';
import { AppImpactPanel } from './AppImpactPanel';
import { ThreatExplanationPanel } from './ThreatExplanationPanel';
import { DecisionNotePanel } from './DecisionNotePanel';
import type { DecisionNote, DecisionNoteKind } from '../types/desktop';

interface AppInspectorDrawerProps {
  app: NetworkApp | null;
  alerts: SecurityAlert[];
  isFocusedOnGraph: boolean;
  onClose: () => void;
  onToggleBlock: (appId: string) => void;
  onTrustApp?: (appId: string) => void;
  onUntrustApp?: (appId: string) => void;
  onToggleHostBlock: (appId: string, hostId: string) => void;
  onFocusOnGraph: (appId: string | null) => void;
  onAddIpRule: (ip: string, appName: string) => void;
  /** The memo for this app, if one has been written. */
  decisionNote?: DecisionNote | null;
  /** Resolves to an error string, or null on success. Empty text removes it. */
  onSaveDecisionNote?: (text: string, decision: DecisionNoteKind) => Promise<string | null>;
}

export const AppInspectorDrawer: React.FC<AppInspectorDrawerProps> = ({
  app,
  alerts,
  isFocusedOnGraph,
  onClose,
  onToggleBlock,
  onTrustApp,
  onUntrustApp,
  onToggleHostBlock,
  onFocusOnGraph,
  onAddIpRule,
  decisionNote = null,
  onSaveDecisionNote,
}) => {
  const [resolvedHash, setResolvedHash] = useState<{
    status: 'idle' | 'computing' | 'ready' | 'unavailable';
    sha256?: string;
  }>({ status: 'idle' });

  useEffect(() => {
    if (!app) {
      setResolvedHash({ status: 'idle' });
      return;
    }
    const existing = String(app.sha256 || '').trim();
    if (/^[a-f0-9]{64}$/i.test(existing)) {
      setResolvedHash({ status: 'ready', sha256: existing });
      return;
    }
    const api =
      typeof window !== 'undefined' &&
      window.glasssharkDesktop?.isDesktop &&
      typeof window.glasssharkDesktop.hashFile === 'function'
        ? window.glasssharkDesktop
        : null;
    if (!api) {
      setResolvedHash(
        existing ? { status: 'ready', sha256: existing } : { status: 'unavailable' }
      );
      return;
    }
    let cancelled = false;
    setResolvedHash({ status: 'computing' });
    api
      .hashFile!(app.path)
      .then((res) => {
        if (cancelled) return;
        if (res?.ok && res.sha256) {
          setResolvedHash({ status: 'ready', sha256: res.sha256 });
        } else {
          setResolvedHash({ status: 'unavailable' });
        }
      })
      .catch(() => {
        if (!cancelled) setResolvedHash({ status: 'unavailable' });
      });
    return () => {
      cancelled = true;
    };
  }, [app?.id, app?.path, app?.sha256]);

  if (!app) return null;

  const appAlerts = alerts.filter((a) => a.appId === app.id);
  const isBlocked = app.firewallState === 'blocked';
  const isPending = app.firewallState === 'pending';

  return (
    <div
      className="fixed inset-x-0 bottom-0 top-8 z-50 flex justify-end bg-slate-950/45 backdrop-blur-[1px]"
      onClick={onClose}
    >
      <aside
        className="flex h-full w-full max-w-xl flex-col border-l border-slate-200 bg-white text-slate-900 shadow-2xl dark:border-slate-800 dark:bg-[#0F1520] dark:text-slate-100"
        onClick={(e) => e.stopPropagation()}
        aria-label={`Inspect ${app.name}`}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-6 py-5 dark:border-slate-800">
          <div className="min-w-0">
            <h2 className="truncate text-lg font-semibold text-slate-900 dark:text-slate-100">
              {app.name}
            </h2>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <span className="font-mono">{app.binaryName}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">PID {app.pid}</span>
              <span aria-hidden="true">·</span>
              <span>{app.publisher}</span>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1.5 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-sky-500 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
            aria-label="Close process inspector"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
          {/* Risk / Firewall Action Strip */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-5 dark:border-slate-800">
            <div className="flex items-center gap-2 text-sm">
              {app.riskLevel === 'suspicious' ? (
                <>
                  <ShieldAlert className="h-4 w-4 shrink-0 text-red-600 dark:text-red-400" />
                  <span className="font-medium text-red-600 dark:text-red-400">
                    High Risk — Suspicious Activity
                  </span>
                </>
              ) : app.riskLevel === 'elevated' ? (
                <>
                  <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                  <span className="font-medium text-amber-600 dark:text-amber-400">
                    Elevated — Unsigned Publisher
                  </span>
                </>
              ) : app.userTrusted ? (
                <>
                  <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  <span className="font-medium text-emerald-600 dark:text-emerald-400">
                    Trusted by You
                  </span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  <span className="font-medium text-emerald-600 dark:text-emerald-400">
                    Verified Signed Executable
                  </span>
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {app.riskLevel !== 'safe' && onTrustApp && (
                <button
                  type="button"
                  onClick={() => onTrustApp(app.id)}
                  className="inline-flex items-center gap-1.5 rounded-md border border-emerald-500/45 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-700 whitespace-nowrap shrink-0 transition-colors hover:bg-emerald-500/20 dark:text-emerald-300"
                  title="Trust this executable path, clear its flag, and silence routine alerts"
                >
                  <ShieldCheck className="h-3.5 w-3.5" />
                  Trust Process
                </button>
              )}

              {app.userTrusted && onUntrustApp && (
                <button
                  type="button"
                  onClick={() => onUntrustApp(app.id)}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-600 whitespace-nowrap shrink-0 transition-colors hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  Revoke Trust
                </button>
              )}

              <button
                type="button"
                onClick={() => onFocusOnGraph(isFocusedOnGraph ? null : app.id)}
                className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                  isFocusedOnGraph
                    ? 'border-sky-500 bg-sky-500/10 text-sky-600 dark:text-sky-400'
                    : 'border-slate-300 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800'
                }`}
              >
                <Crosshair className="h-3.5 w-3.5" />
                {isFocusedOnGraph ? 'Isolated on Graph' : 'Isolate on Graph'}
              </button>

              <button
                type="button"
                onClick={() => onToggleBlock(app.id)}
                className={`inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                  isBlocked
                    ? 'bg-emerald-600 text-white hover:bg-emerald-500'
                    : 'bg-red-600 text-white hover:bg-red-500'
                }`}
              >
                {isBlocked ? (
                  <>
                    <ShieldCheck className="h-3.5 w-3.5" />
                    Allow Traffic
                  </>
                ) : (
                  <>
                    <ShieldBan className="h-3.5 w-3.5" />
                    {isPending ? 'Block Request' : 'Block Application'}
                  </>
                )}
              </button>
            </div>
          </div>

          {app.riskLevel !== 'safe' ? (
            <ThreatExplanationPanel explanation={explainAppThreat(app)} compact />
          ) : (
            <AppImpactPanel impact={explainAppImpact(app)} compact />
          )}

          {/* Why you decided this */}
          {onSaveDecisionNote && (
            <DecisionNotePanel
              note={decisionNote}
              decision={
                app.firewallState === 'blocked'
                  ? 'blocked'
                  : app.riskLevel === 'safe'
                    ? 'trusted'
                    : 'allowed'
              }
              onSave={onSaveDecisionNote}
              compact
            />
          )}

          {/* Live Throughput Readout */}
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4 border-b border-slate-200 pb-5 dark:border-slate-800">
            <div>
              <div className="text-xs text-slate-500 dark:text-slate-400">Live Inbound</div>
              <div className="mt-1 font-mono text-base font-semibold text-sky-600 tabular-nums dark:text-sky-400">
                {formatSpeed(app.inBps)}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500 dark:text-slate-400">Live Outbound</div>
              <div className="mt-1 font-mono text-base font-semibold text-amber-600 tabular-nums dark:text-amber-400">
                {formatSpeed(app.outBps)}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500 dark:text-slate-400">Total Down</div>
              <div className="mt-1 font-mono text-base font-semibold text-slate-900 tabular-nums dark:text-slate-100">
                {formatBytes(app.totalInBytes)}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500 dark:text-slate-400">Total Up</div>
              <div className="mt-1 font-mono text-base font-semibold text-slate-900 tabular-nums dark:text-slate-100">
                {formatBytes(app.totalOutBytes)}
              </div>
            </div>
          </div>

          {/* Executable Metadata */}
          <div className="space-y-2.5 border-b border-slate-200 pb-5 text-xs dark:border-slate-800">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Process Fingerprint
            </h3>
            <div className="grid grid-cols-[110px_1fr] gap-y-2">
              <span className="text-slate-500 dark:text-slate-400">Binary Path</span>
              <span className="break-all font-mono text-slate-800 dark:text-slate-200">
                {app.path}
              </span>
              <span className="text-slate-500 dark:text-slate-400">SHA-256</span>
              <span className="break-all font-mono text-[11px] text-slate-600 dark:text-slate-400">
                {resolvedHash.status === 'ready' && resolvedHash.sha256
                  ? resolvedHash.sha256
                  : resolvedHash.status === 'computing'
                    ? 'Computing SHA-256…'
                    : 'Unavailable (protected or inaccessible binary)'}
              </span>
              <span className="text-slate-500 dark:text-slate-400">Signature</span>
              <span className="text-slate-800 dark:text-slate-200">
                {app.signed ? `Authenticode Signed (${app.publisher})` : 'Unsigned Executable'}
              </span>
              <span className="text-slate-500 dark:text-slate-400">First Seen</span>
              <span className="font-mono text-slate-800 tabular-nums dark:text-slate-200">
                {formatRelativeTime(app.firstSeen)} ({formatTime(app.firstSeen, false)})
              </span>
            </div>
          </div>

          {/* Remote Hosts Table */}
          <div>
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Remote Endpoints ({app.hosts.length})
              </h3>
              <span className="font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
                {app.activeConnections} active sockets
              </span>
            </div>

            <div className="divide-y divide-slate-200 border border-slate-200 rounded-md dark:divide-slate-800 dark:border-slate-800">
              {app.hosts.map((host) => (
                <div key={host.id} className="p-3.5 text-xs">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <Globe className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                        <span className="truncate font-mono font-medium text-slate-900 dark:text-slate-100">
                          {host.hostname}
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-slate-500 dark:text-slate-400">
                        <span className="font-mono tabular-nums">
                          {host.ip}:{host.port}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{host.protocol}</span>
                        <span aria-hidden="true">·</span>
                        <span>{host.country}</span>
                        <span aria-hidden="true">·</span>
                        <span>{host.asn}</span>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => onToggleHostBlock(app.id, host.id)}
                        className={`rounded border px-2.5 py-1 text-[11px] font-medium whitespace-nowrap transition-colors ${
                          host.blocked
                            ? 'border-emerald-600/40 text-emerald-600 hover:bg-emerald-500/10 dark:text-emerald-400'
                            : 'border-red-500/40 text-red-600 hover:bg-red-500/10 dark:text-red-400'
                        }`}
                      >
                        {host.blocked ? 'Unblock Host' : 'Block Host'}
                      </button>
                      <button
                        type="button"
                        onClick={() => onAddIpRule(host.ip, app.name)}
                        className="rounded border border-slate-300 px-2 py-1 text-[11px] font-medium text-slate-600 whitespace-nowrap hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                        title="Add persistent IP block rule"
                      >
                        + IP Rule
                      </button>
                    </div>
                  </div>

                  <div className="mt-2.5 flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                    <div className="flex items-center gap-3 font-mono tabular-nums">
                      <span className="text-sky-600 dark:text-sky-400">
                        Down {formatSpeed(host.inBps)}
                      </span>
                      <span className="text-amber-600 dark:text-amber-400">
                        Up {formatSpeed(host.outBps)}
                      </span>
                      <span>Total {formatBytes(host.totalBytes)}</span>
                    </div>
                    {host.suspicious && (
                      <span className="font-medium text-red-600 dark:text-red-400">
                        Flagged Endpoint
                      </span>
                    )}
                    {host.blocked && (
                      <span className="font-medium text-slate-500 dark:text-slate-400">
                        Blocked
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* App-Specific Security History */}
          {appAlerts.length > 0 && (
            <div>
              <h3 className="mb-3 text-sm font-semibold text-slate-900 dark:text-slate-100">
                Recent Security Events ({appAlerts.length})
              </h3>
              <div className="divide-y divide-slate-200 border border-slate-200 rounded-md dark:divide-slate-800 dark:border-slate-800">
                {appAlerts.map((al) => (
                  <div key={al.id} className="p-3 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`font-semibold ${
                          al.severity === 'critical'
                            ? 'text-red-600 dark:text-red-400'
                            : al.severity === 'warning'
                              ? 'text-amber-600 dark:text-amber-400'
                              : 'text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        {al.type}
                      </span>
                      <span className="font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                        {formatTime(al.timestamp)}
                      </span>
                    </div>
                    <p className="mt-1 text-slate-600 dark:text-slate-400">{al.title}</p>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
};
