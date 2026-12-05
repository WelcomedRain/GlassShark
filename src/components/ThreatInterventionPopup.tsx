import React, { useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  HelpCircle,
  Search,
  ShieldBan,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import type { AiAnalystConfig } from '../types/desktop';
import { NetworkApp, ThreatIntervention } from '../types/network';
import { ThemeTokens } from '../types/theme';
import { buildSanitizedPopupPayload } from '../utils/aiAnalyst';
import { formatTime } from '../utils/format';
import { explainAppThreat } from '../utils/threatExplainer';
import { AiEvaluationCard } from './AiEvaluationCard';
import { ThreatExplanationPanel } from './ThreatExplanationPanel';

interface ThreatInterventionPopupProps {
  popups: ThreatIntervention[];
  apps: NetworkApp[];
  tokens: ThemeTokens;
  aiConfig?: AiAnalystConfig | null;
  onKeepBlocked: (popupId: string, alertId: string) => void;
  onAllowOverride: (popupId: string, appId: string, alertId: string) => void;
  onBlockAnomaly: (popupId: string, appId: string, alertId: string) => void;
  onDismiss: (popupId: string) => void;
  onInspectApp: (appId: string) => void;
  onOpenAiSettings?: () => void;
  onOpenAlerts?: () => void;
}

export const ThreatInterventionPopup: React.FC<ThreatInterventionPopupProps> = ({
  popups,
  apps,
  tokens,
  aiConfig = null,
  onKeepBlocked,
  onAllowOverride,
  onBlockAnomaly,
  onDismiss,
  onInspectApp,
  onOpenAiSettings,
  onOpenAlerts,
}) => {
  const [showAssessment, setShowAssessment] = useState(false);
  const [showAiEval, setShowAiEval] = useState(false);

  if (popups.length === 0) return null;

  const active = popups[0];
  const linkedApp = apps.find((a) => a.id === active.appId);
  const explanation = linkedApp ? explainAppThreat(linkedApp) : null;
  const isAutoBlocked = active.actionTaken === 'auto-blocked';
  const isHeldPending = active.actionTaken === 'held-pending';

  return (
    <aside
      role="alertdialog"
      aria-live="assertive"
      aria-label={isAutoBlocked ? 'Threat automatically blocked' : 'Unusual network activity detected'}
      className="fixed bottom-4 right-4 z-50 w-[min(460px,calc(100vw-2rem))] rounded-xl border shadow-2xl backdrop-blur-xl transition-all border-slate-200 bg-white/95 text-slate-900 dark:border-white/15 dark:bg-[#0D1322]/96 dark:text-slate-100"
    >
      {/* Top Header Row */}
      <div
        className={`flex items-start justify-between gap-3 border-b px-4 py-3 ${
          isAutoBlocked
            ? 'border-red-500/25 bg-red-500/[0.07]'
            : 'border-amber-500/25 bg-amber-500/[0.07]'
        }`}
      >
        <div className="flex items-start gap-2.5 min-w-0">
          <div
            className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${
              isAutoBlocked
                ? 'border-red-500/30 bg-red-500/15 text-red-600 dark:text-red-400'
                : 'border-amber-500/30 bg-amber-500/15 text-amber-600 dark:text-amber-400'
            }`}
          >
            {isAutoBlocked ? (
              <ShieldBan className="h-4 w-4" />
            ) : (
              <AlertTriangle className="h-4 w-4" />
            )}
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <h2
                className={`text-sm font-semibold leading-tight ${
                  isAutoBlocked
                    ? 'text-red-700 dark:text-red-300'
                    : 'text-amber-800 dark:text-amber-300'
                }`}
              >
                {isAutoBlocked
                  ? 'Threat Automatically Blocked'
                  : isHeldPending
                    ? 'Connection Held for Approval'
                    : 'Unusual Activity Detected (Allowed)'}
              </h2>
              {popups.length > 1 && (
                <span className="font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                  · 1 of {popups.length}
                </span>
              )}
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
              <span>
                {active.tier === 'high-confidence'
                  ? 'Tier 1 · High-Confidence Threat'
                  : 'Tier 2 · Behavioral Anomaly'}
              </span>
              <span aria-hidden="true">·</span>
              <span>{active.alertType}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">{formatTime(active.timestamp, true)}</span>
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={() => {
            setShowAssessment(false);
            onDismiss(active.id);
          }}
          className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-slate-200"
          aria-label="Close threat notification"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Body */}
      <div className="px-4 py-3.5 space-y-3 text-xs">
        <div>
          <div className="font-semibold text-slate-900 dark:text-slate-100">{active.title}</div>
          <p className="mt-1 leading-relaxed text-slate-600 dark:text-slate-300">{active.reason}</p>
        </div>

        {/* Structured Process & Endpoint Metadata */}
        <div
          className={`grid grid-cols-1 gap-1.5 rounded-lg border px-3 py-2.5 text-[11px] ${tokens.border} ${tokens.surfaceSubtle}`}
        >
          <div className="flex items-center justify-between gap-3">
            <span className="text-slate-500 dark:text-slate-400">Process</span>
            <span className="font-mono font-medium text-slate-900 dark:text-slate-100 truncate">
              {active.appName} ({active.binaryName})
            </span>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-slate-500 dark:text-slate-400">Destination</span>
            <span className="font-mono text-slate-800 dark:text-slate-200 tabular-nums truncate">
              {active.remoteIp}:{active.remotePort} · {active.protocol} · {active.country}
            </span>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-slate-500 dark:text-slate-400">Policy Action</span>
            <span
              className={`font-medium ${
                isAutoBlocked
                  ? 'text-red-600 dark:text-red-400'
                  : 'text-amber-700 dark:text-amber-300'
              }`}
            >
              {isAutoBlocked
                ? 'Blocked immediately (override below)'
                : isHeldPending
                  ? 'Paused until you choose Allow or Block'
                  : 'Allowed while alerted to avoid disruption'}
            </span>
          </div>
        </div>

        {/* Plain-language rationale */}
        <p className="text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
          {active.tierRationale}
        </p>

        {/* Optional expandable full risk assessment */}
        {explanation && (
          <div>
            <button
              type="button"
              onClick={() => setShowAssessment((v) => !v)}
              className="inline-flex items-center gap-1 text-xs font-medium text-sky-600 hover:text-sky-500 dark:text-sky-400"
            >
              <HelpCircle className="h-3.5 w-3.5" />
              <span>
                {showAssessment ? 'Hide full assessment' : 'See consequences & origin assessment'}
              </span>
              {showAssessment ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
            </button>
            {showAssessment && (
              <div className="mt-2.5 max-h-52 overflow-y-auto">
                <ThreatExplanationPanel explanation={explanation} compact />
              </div>
            )}
          </div>
        )}

        {/* Compact AI Second Opinion inside Popup */}
        {showAiEval && (
          <div className="max-h-56 overflow-y-auto">
            <AiEvaluationCard
              alertType={active.alertType}
              payload={buildSanitizedPopupPayload(active, linkedApp, aiConfig)}
              compact
              onOpenAiSettings={onOpenAiSettings}
              onContinueInAlerts={
                onOpenAlerts
                  ? () => {
                      setShowAiEval(false);
                      onOpenAlerts();
                    }
                  : undefined
              }
            />
          </div>
        )}
      </div>

      {/* Direct Action Footer */}
      <div
        className={`flex flex-wrap items-center justify-between gap-2 border-t px-4 py-3 ${tokens.border}`}
      >
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setShowAiEval((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-semibold whitespace-nowrap transition-colors ${
              showAiEval
                ? 'border-amber-400/60 bg-amber-50 text-amber-800 hover:bg-amber-100 dark:border-amber-400/40 dark:bg-amber-500/15 dark:text-amber-300 dark:hover:bg-amber-500/25'
                : 'border-sky-500/40 bg-sky-500/10 text-sky-700 hover:bg-sky-500/20 dark:text-sky-300'
            }`}
          >
            <Sparkles className="h-3.5 w-3.5" />
            {showAiEval ? 'Hide AI' : 'Analyze'}
          </button>
          <button
            type="button"
            onClick={() => {
              onInspectApp(active.appId);
            }}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-sky-600 dark:text-slate-300 dark:hover:text-sky-400 whitespace-nowrap"
          >
            <Search className="h-3.5 w-3.5" />
            Inspect
          </button>
        </div>

        <div className="flex items-center gap-2">
          {isAutoBlocked ? (
            <>
              <button
                type="button"
                onClick={() => {
                  setShowAssessment(false);
                  onAllowOverride(active.id, active.appId, active.alertId);
                }}
                className="inline-flex items-center gap-1.5 rounded-md border border-emerald-600/40 px-3 py-1.5 text-xs font-medium text-emerald-700 whitespace-nowrap transition-colors hover:bg-emerald-500/10 dark:text-emerald-400"
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                Allow (Override)
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowAssessment(false);
                  onKeepBlocked(active.id, active.alertId);
                }}
                className="inline-flex items-center gap-1.5 rounded-md bg-red-600 px-3 py-1.5 text-xs font-medium text-white whitespace-nowrap transition-colors hover:bg-red-500"
              >
                <ShieldBan className="h-3.5 w-3.5" />
                Keep Blocked
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => {
                  setShowAssessment(false);
                  if (isHeldPending) {
                    onAllowOverride(active.id, active.appId, active.alertId);
                  } else {
                    onKeepBlocked(active.id, active.alertId);
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 whitespace-nowrap transition-colors hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-white/10"
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                {isHeldPending ? 'Allow Connection' : 'Keep Allowed'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowAssessment(false);
                  onBlockAnomaly(active.id, active.appId, active.alertId);
                }}
                className="inline-flex items-center gap-1.5 rounded-md bg-red-600 px-3 py-1.5 text-xs font-medium text-white whitespace-nowrap transition-colors hover:bg-red-500"
              >
                <ShieldBan className="h-3.5 w-3.5" />
                Block Process
              </button>
            </>
          )}
        </div>
      </div>
    </aside>
  );
};
