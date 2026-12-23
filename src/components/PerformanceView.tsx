import React, { useMemo, useState } from 'react';
import type { NetworkDevice } from '../types/network';
import type { ThemeTokens } from '../types/theme';
import { loadTestWindows } from '../engine/speedTestWindows';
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
 * They sit side by side, history taking two thirds, so a tall chart has
 * something to stand beside and the meter does not claim a full row to itself.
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
  const [zoomedWindow, setZoomedWindow] = useState<{ fromMs: number; toMs: number } | null>(null);

  const range = useMemo(
    () => TIMELINE_RANGES.find((r) => r.id === rangeId) ?? TIMELINE_RANGES[1],
    [rangeId]
  );

  const showHistory = isWindowsDesktop && !isFocusMode;
  const refreshMs = 30000;
  const history = useVitalsHistory({
    spanMs: range.spanMs,
    customWindow: zoomedWindow,
    // Slow on purpose: this is a page for looking back, and a chart that
    // redraws constantly would make a long view twitch for nothing.
    refreshMs,
    enabled: showHistory,
  });
  // Beyond six hours the history comes as minutes, a minute or two behind, which
  // is too coarse and too late for the latest figures (also used while zoomed into an older stretch).
  const wantsRecent = Boolean(zoomedWindow) || range.spanMs > 6 * 3600 * 1000;
  const recent = useVitalsHistory({
    spanMs: 120000,
    refreshMs,
    enabled: showHistory && wantsRecent,
  });
  // Re-read along with the history, so a test just run is recognised by the
  // same refresh that brings its traffic in.
  const speedTests = useMemo(() => loadTestWindows(), [history.rows]);

  const handleRefreshNow = () => {
    history.refresh();
    if (wantsRecent) recent.refresh();
  };

  return (
    <SpeedTestView
      devices={devices}
      tokens={tokens}
      isWindowsDesktop={isWindowsDesktop}
      isFocusMode={isFocusMode}
      leftPanel={
        showHistory ? (
          <PerformanceTimeline
            rows={history.rows}
            recentRows={wantsRecent ? recent.rows : history.rows}
            fromMs={history.fromMs}
            toMs={history.toMs}
            tier={history.tier}
            stepMs={history.stepMs}
            tokens={tokens}
            loading={history.loading}
            error={history.error}
            coverageFromMs={history.coverageFromMs}
            speedTests={speedTests}
            rangeId={rangeId}
            refreshMs={refreshMs}
            lastLoadedAt={history.lastLoadedAt}
            onRefreshNow={handleRefreshNow}
            isZoomed={Boolean(zoomedWindow)}
            onZoomToWindow={(win) => {
              setZoomedWindow(win);
              setSelection(null);
            }}
            onResetZoom={() => {
              setZoomedWindow(null);
              setSelection(null);
            }}
            onRangeChange={(id) => {
              setRangeId(id);
              setZoomedWindow(null);
              // A window chosen inside the old range rarely makes sense in the
              // new one, so it is dropped rather than rescaled.
              setSelection(null);
            }}
            selection={selection}
            onSelectWindow={setSelection}
          />
        ) : undefined
      }
    />
  );
};
