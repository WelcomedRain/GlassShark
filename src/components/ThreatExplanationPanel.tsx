import React from 'react';
import {
  AlertTriangle,
  HelpCircle,
  MapPin,
  ShieldAlert,
  ShieldBan,
  ShieldCheck,
} from 'lucide-react';
import { ThreatExplanation } from '../utils/threatExplainer';

interface ThreatExplanationPanelProps {
  explanation: ThreatExplanation;
  compact?: boolean;
}

export const ThreatExplanationPanel: React.FC<ThreatExplanationPanelProps> = ({
  explanation,
  compact = false,
}) => {
  const isBlockRec = explanation.recommendedAction === 'block';

  return (
    <div
      className={`rounded-lg border border-slate-200/90 bg-slate-50/90 text-xs text-slate-700 dark:border-white/[0.09] dark:bg-slate-950/60 dark:text-slate-300 ${
        compact ? 'p-3 space-y-2.5' : 'p-4 space-y-3.5'
      }`}
    >
      {/* Bottom-Line Summary + Recommendation */}
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-slate-200/80 pb-2.5 dark:border-white/[0.07]">
        {/*
          grow + an explicit basis, not flex-1. `flex-1` sets flex-basis to 0,
          so this column never counts as needing room: the wrapping container
          keeps it on one line and shrinks it to whatever the badge and the
          recommendation leave over. A long recommendation then squeezes the
          summary into a few characters a line. With a real basis the right
          block wraps beneath instead.
        */}
        <div className="flex items-start gap-2 min-w-0 grow basis-72">
          {isBlockRec ? (
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-red-600 dark:text-red-400" />
          ) : (
            <HelpCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
          )}
          <p className="font-medium leading-relaxed text-slate-900 dark:text-slate-100">
            {explanation.summary}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <span
            className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
              explanation.confidence === 'high'
                ? 'border-red-500/35 bg-red-500/10 text-red-700 dark:text-red-300'
                : explanation.confidence === 'medium'
                  ? 'border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                  : 'border-slate-300 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'
            }`}
          >
            Confidence: {explanation.confidence}
          </span>
          <span
            className={`font-semibold ${
              isBlockRec
                ? 'text-red-600 dark:text-red-400'
                : 'text-amber-600 dark:text-amber-400'
            }`}
          >
            {explanation.recommendedLabel}
          </span>
        </div>
      </div>

      {/* Why This Is Flagged */}
      <div>
        <div className="font-semibold text-slate-800 dark:text-slate-200">
          Why this is flagged
        </div>
        <ul className="mt-1.5 space-y-1.5 list-disc pl-4 leading-relaxed text-slate-600 dark:text-slate-300">
          {explanation.whyFlagged.map((reason, idx) => (
            <li key={idx}>{reason}</li>
          ))}
        </ul>
      </div>

      {/* Likely Origin */}
      <div className="flex items-start gap-2 border-t border-slate-200/80 pt-2.5 dark:border-white/[0.07]">
        <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
        <div>
          <span className="font-semibold text-slate-800 dark:text-slate-200">
            Where this likely comes from:{' '}
          </span>
          <span className="leading-relaxed text-slate-600 dark:text-slate-300">
            {explanation.likelyOrigin}
          </span>
        </div>
      </div>

      {/* Side-by-Side Consequence Assessment */}
      <div className="grid grid-cols-1 gap-3 border-t border-slate-200/80 pt-3 md:grid-cols-2 dark:border-white/[0.07]">
        <div className="rounded-md border border-slate-200/80 bg-white/80 p-3 dark:border-white/[0.07] dark:bg-white/[0.02]">
          <div className="flex items-center gap-1.5 font-semibold text-emerald-700 dark:text-emerald-400">
            <ShieldBan className="h-3.5 w-3.5" />
            If you block it
          </div>
          <p className="mt-1 leading-relaxed text-slate-600 dark:text-slate-300">
            {explanation.ifYouBlock}
          </p>
        </div>

        <div className="rounded-md border border-slate-200/80 bg-white/80 p-3 dark:border-white/[0.07] dark:bg-white/[0.02]">
          <div className="flex items-center gap-1.5 font-semibold text-amber-700 dark:text-amber-400">
            {isBlockRec ? (
              <AlertTriangle className="h-3.5 w-3.5 text-red-500" />
            ) : (
              <ShieldCheck className="h-3.5 w-3.5" />
            )}
            If you allow / leave it open
          </div>
          <p className="mt-1 leading-relaxed text-slate-600 dark:text-slate-300">
            {explanation.ifYouAllow}
          </p>
        </div>
      </div>
    </div>
  );
};
