import React from 'react';
import { AlertTriangle, Info, RotateCcw, ShieldAlert } from 'lucide-react';
import { AppImpact } from '../utils/threatExplainer';

interface AppImpactPanelProps {
  impact: AppImpact;
  compact?: boolean;
}

export const AppImpactPanel: React.FC<AppImpactPanelProps> = ({ impact, compact = false }) => {
  const isDoNotBlock = impact.safetyTier === 'do-not-block';
  const isCaution = impact.safetyTier === 'caution';

  const containerStyle = isDoNotBlock
    ? 'border-amber-500/35 bg-amber-500/[0.06] dark:border-amber-400/30 dark:bg-amber-500/[0.08]'
    : 'border-slate-200 bg-slate-50/80 dark:border-slate-700/80 dark:bg-slate-800/40';

  const tierBadge = isDoNotBlock
    ? {
        label: 'System-critical · Do not block',
        cls: 'border-amber-500/40 bg-amber-500/15 text-amber-800 dark:text-amber-300',
        Icon: ShieldAlert,
      }
    : isCaution
      ? {
          label: 'Review before blocking',
          cls: 'border-slate-300 bg-white text-slate-700 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-200',
          Icon: AlertTriangle,
        }
      : {
          label: 'Low impact to block',
          cls: 'border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300',
          Icon: Info,
        };

  const TierIcon = tierBadge.Icon;

  return (
    <div
      className={`rounded-lg border ${containerStyle} ${
        compact ? 'p-3.5 space-y-2.5' : 'p-4 space-y-3'
      } text-xs`}
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-100">
          <Info className="h-3.5 w-3.5 shrink-0 text-slate-500 dark:text-slate-400" />
          <span>What happens if you block this</span>
        </div>
        <span
          className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${tierBadge.cls}`}
        >
          <TierIcon className="h-3 w-3 shrink-0" />
          {tierBadge.label}
        </span>
      </div>

      {impact.tierNote && (
        <p
          className={`text-[11px] leading-relaxed ${
            isDoNotBlock
              ? 'font-medium text-amber-800 dark:text-amber-300'
              : 'text-slate-600 dark:text-slate-300'
          }`}
        >
          {impact.tierNote}
        </p>
      )}

      {/* Network role + If you block */}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <div className="rounded-md border border-slate-200/80 bg-white/80 p-2.5 dark:border-slate-700/70 dark:bg-slate-900/50">
          <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-200">
            Network role
          </div>
          <p className="mt-1 leading-relaxed text-slate-600 dark:text-slate-300">
            {impact.networkRole}
          </p>
        </div>

        <div className="rounded-md border border-slate-200/80 bg-white/80 p-2.5 dark:border-slate-700/70 dark:bg-slate-900/50">
          <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-200">
            If you block it
          </div>
          <p className="mt-1 leading-relaxed text-slate-600 dark:text-slate-300">
            {impact.ifYouBlock}
          </p>
        </div>
      </div>

      {/* Common reasons */}
      {impact.commonReasons.length > 0 && (
        <div className="space-y-1">
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
            {isDoNotBlock ? 'Recommendation' : 'Common reasons to block'}
          </div>
          <ul className="space-y-0.5 text-slate-600 dark:text-slate-300">
            {impact.commonReasons.map((reason, idx) => (
              <li key={idx} className="flex items-start gap-1.5 leading-relaxed">
                <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-slate-400 dark:bg-slate-500" />
                <span>{reason}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Reversibility note */}
      <div className="flex items-start gap-1.5 border-t border-slate-200/80 pt-2 text-[11px] text-slate-500 dark:border-slate-700/70 dark:text-slate-400">
        <RotateCcw className="mt-0.5 h-3 w-3 shrink-0" />
        <span>{impact.reversible}</span>
      </div>
    </div>
  );
};
