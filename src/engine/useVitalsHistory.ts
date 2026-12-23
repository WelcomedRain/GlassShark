import { useCallback, useEffect, useRef, useState } from 'react';
import type { VitalsRow, VitalsTier } from '../types/desktop';

/**
 * Read the machine's recorded vital signs for a window of time.
 *
 * Deliberately a plain read with a slow refresh rather than a live
 * subscription. This is a page for looking back at what happened, and a lane
 * that redraws every 2.5 seconds would make a 30-day view jitter for no
 * reason. The Hardware page is where "right now" lives.
 */

export interface VitalsHistory {
  rows: VitalsRow[];
  /** Which stored resolution answered: 10s (`fine`) or 1 minute (`coarse`). */
  tier: VitalsTier | null;
  stepMs: number | null;
  loading: boolean;
  /** Set when the history could not be read at all, as opposed to being empty. */
  error: string | null;
  /** The window these rows cover, so a chart's axis matches its data exactly. */
  fromMs: number;
  toMs: number;
  /** Oldest sample anywhere on disk, for saying how far back the page can see. */
  coverageFromMs: number | null;
  /** Timestamp (ms) when the current readings finished loading. */
  lastLoadedAt: number;
  /** Re-read now (and restart the refresh countdown). */
  refresh: () => void;
}

export interface VitalsHistoryOptions {
  /** How far back from now to read. */
  spanMs: number;
  /** Optional fixed historical window (when zoomed into a dragged selection). */
  customWindow?: { fromMs: number; toMs: number } | null;
  /** How often to re-read. Zero or less disables refreshing. */
  refreshMs?: number;
  /** Skip reading entirely, for a page that is not on screen. */
  enabled?: boolean;
}

export function useVitalsHistory(options: VitalsHistoryOptions): VitalsHistory {
  const { spanMs, customWindow = null, refreshMs = 30000, enabled = true } = options;
  const customFrom = customWindow?.fromMs ?? null;
  const customTo = customWindow?.toMs ?? null;

  const [state, setState] = useState<{
    rows: VitalsRow[];
    tier: VitalsTier | null;
    stepMs: number | null;
    error: string | null;
    fromMs: number;
    toMs: number;
    lastLoadedAt: number;
  }>(() => {
    const now = Date.now();
    return {
      rows: [],
      tier: null,
      stepMs: null,
      error: null,
      fromMs: customFrom ?? now - spanMs,
      toMs: customTo ?? now,
      lastLoadedAt: now,
    };
  });
  const [loading, setLoading] = useState(false);
  const [coverageFromMs, setCoverageFromMs] = useState<number | null>(null);
  const [refreshEpoch, setRefreshEpoch] = useState(0);

  // A read in flight must not overwrite a newer one that has already landed,
  // which is easy to hit by clicking through the range buttons quickly.
  const requestRef = useRef(0);

  const read = useCallback(async () => {
    const api = typeof window !== 'undefined' ? window.glasssharkDesktop : undefined;
    if (!api?.readVitals) {
      setState((prev) => ({ ...prev, rows: [], error: null, lastLoadedAt: Date.now() }));
      return;
    }
    const ticket = requestRef.current + 1;
    requestRef.current = ticket;
    setLoading(true);
    const now = Date.now();
    const toMs = customTo ?? now;
    const fromMs = customFrom ?? toMs - spanMs;
    try {
      const res = await api.readVitals(fromMs, toMs);
      if (requestRef.current !== ticket) return;
      setState({
        rows: Array.isArray(res?.rows) ? res.rows : [],
        tier: res?.tier ?? null,
        stepMs: res?.stepMs ?? null,
        // An empty window is not an error: it means GlassShark was not running
        // then, which the page says in its own words rather than as a failure.
        error: res?.ok === false ? res.error || 'History could not be read.' : null,
        fromMs,
        toMs,
        lastLoadedAt: Date.now(),
      });
    } catch (err) {
      if (requestRef.current !== ticket) return;
      setState((prev) => ({
        ...prev,
        rows: [],
        error: err instanceof Error ? err.message : 'History could not be read.',
        fromMs,
        toMs,
        lastLoadedAt: Date.now(),
      }));
    } finally {
      if (requestRef.current === ticket) setLoading(false);
    }
  }, [spanMs, customFrom, customTo]);

  useEffect(() => {
    if (!enabled) return;
    void read();
    // Pause auto-refresh while inspecting a fixed zoomed historical window
    if (refreshMs <= 0 || customFrom !== null) return undefined;
    const timer = window.setInterval(() => void read(), refreshMs);
    return () => window.clearInterval(timer);
  }, [enabled, read, refreshMs, customFrom, refreshEpoch]);

  // How far back anything exists. Read once: it only moves when the oldest
  // record is finally overwritten, which is days away.
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const api = typeof window !== 'undefined' ? window.glasssharkDesktop : undefined;
    if (!api?.getVitalsStats) return undefined;
    void api
      .getVitalsStats()
      .then((res) => {
        if (cancelled || !res?.ok || !res.tiers) return;
        const candidates = Object.values(res.tiers)
          .map((t) => t.oldestMs)
          .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
        setCoverageFromMs(candidates.length ? Math.min(...candidates) : null);
      })
      .catch(() => {
        /* the page copes without knowing its coverage */
      });
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  return {
    rows: state.rows,
    tier: state.tier,
    stepMs: state.stepMs,
    loading,
    error: state.error,
    fromMs: state.fromMs,
    toMs: state.toMs,
    coverageFromMs,
    lastLoadedAt: state.lastLoadedAt,
    refresh: () => setRefreshEpoch((e) => e + 1),
  };
}
