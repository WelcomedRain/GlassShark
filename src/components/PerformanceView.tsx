import React, { useMemo, useState } from 'react';
import { History } from 'lucide-react';
import type { NetworkDevice } from '../types/network';
import type { ThemeTokens } from '../types/theme';
import { useVitalsHistory } from '../engine/useVitalsHistory';
import { PerformanceTimeline, TIMELINE_RANGES } from './PerformanceTimeline';
import { SpeedTestView } from './SpeedTestView';

/**
 * The performance diagnostic.
 *
 * Two halves that answer the same question from opposite directions. The
 * timeline is passive and retrospective: GlassShark was already watching, so
 * "it felt slow twenty minutes ago" can be looked up rather than reproduced.
 * The speed test is active and present-tense, and is the one measurement here
 * that costs real bandwidth, so it only ever runs when asked.
 *
 * This page states what was recorded. It does not tell anyone what was wrong
 * with their machine: nothing here measured "slow", and a confident verdict
 * built on the numbers that happen to be collectable would be a guess wearing
 * a measurement's clothes.
 */

interface PerformanceViewProps {
  devices: NetworkDevice[];
  tokens: ThemeTokens;
  isWindowsDesktop: boolean;
  isFocusMode?: boolean;
}

export const PerformanceView: React.FC<PerformanceViewProps> = ({
  devices,
  tokens,
  isWindowsDesktop,
  isFocusMode,
}) => {
  const [rangeId, setRangeId] = useState<string>('6h');
  const [selection, setSelection] = useState<{ fromMs: number; toMs: number } | null>(null);

  const range = useMemo(
    () => TIMELINE_RANGES.find((r) => r.id === rangeId) ?? TIMELINE_RANGES[1],
    [rangeId]
  );

  const history = useVitalsHistory({
    spanMs: range.spanMs,
    // Slow on purpose: this is a page for looking back, and a lane that
    // redraws constantly would make a long view twitch for nothing.
    refreshMs: 30000,
    enabled: isWindowsDesktop,
  });

  const coverageNote = useMemo(() => {
    if (!isWindowsDesktop) return null;
    if (history.coverageFromMs === null) return null;
    const hours = (Date.now() - history.coverageFromMs) / 3600000;
    if (hours < 1) return 'Recording started less than an hour ago.';
    if (hours < 48) return `Recording since ${new Date(history.coverageFromMs).toLocaleString()} — about ${Math.round(hours)} hours.`;
    return `Recording since ${new Date(history.coverageFromMs).toLocaleDateString()} — about ${Math.round(hours / 24)} days.`;
  }, [history.coverageFromMs, isWindowsDesktop]);

  const selectionLabel = useMemo(() => {
    if (!selection) return null;
    const mins = Math.max(1, Math.round((selection.toMs - selection.fromMs) / 60000));
    const when = new Date(selection.fromMs).toLocaleString();
    return `${mins} minute${mins === 1 ? '' : 's'} from ${when}`;
  }, [selection]);

  return (
    <div className="space-y-3">
      {isWindowsDesktop && !isFocusMode && (
        <div className={`rounded-xl border ${tokens.border} ${tokens.surface} p-3`}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <History className="h-4 w-4 shrink-0 text-sky-500" aria-hidden="true" />
              <span className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                Look back over
              </span>
            </div>
            <div
              className={`flex items-center gap-0.5 rounded-lg ${tokens.segmentedBg} p-0.5`}
              role="group"
              aria-label="How far back to show"
            >
              {TIMELINE_RANGES.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => {
                    setRangeId(r.id);
                    // A window chosen inside the old range rarely makes sense
                    // in the new one, so it is dropped rather than rescaled.
                    setSelection(null);
                  }}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    r.id === rangeId
                      ? `${tokens.segmentedActive} text-slate-900 dark:text-white`
                      : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-100'
                  }`}
                  aria-pressed={r.id === rangeId}
                >
                  {r.label}
                </button>
              ))}
            </div>
          </div>
          {(coverageNote || selectionLabel) && (
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400">
              {coverageNote && <span>{coverageNote}</span>}
              {selectionLabel && (
                <span className="flex items-center gap-1.5">
                  <span className="font-medium text-sky-600 dark:text-sky-400">
                    Selected: {selectionLabel}
                  </span>
                  <button
                    type="button"
                    onClick={() => setSelection(null)}
                    className="underline decoration-dotted underline-offset-2 hover:text-slate-700 dark:hover:text-slate-200"
                  >
                    clear
                  </button>
                </span>
              )}
            </div>
          )}
        </div>
      )}

      {isWindowsDesktop && !isFocusMode && (
        <PerformanceTimeline
          rows={history.rows}
          fromMs={history.fromMs}
          toMs={history.toMs}
          tier={history.tier}
          tokens={tokens}
          loading={history.loading}
          error={history.error}
          coverageFromMs={history.coverageFromMs}
          selection={selection}
          onSelectWindow={setSelection}
        />
      )}

      <SpeedTestView
        devices={devices}
        tokens={tokens}
        isWindowsDesktop={isWindowsDesktop}
        isFocusMode={isFocusMode}
      />
    </div>
  );
};
