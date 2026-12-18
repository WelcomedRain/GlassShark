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
  /** Re-read now. */
  refresh: () => void;
}

export interface VitalsHistoryOptions {
  /** How far back from now to read. */
  spanMs: number;
  /** How often to re-read. Zero or less disables refreshing. */
  refreshMs?: number;
  /** Skip reading entirely, for a page that is not on screen. */
  enabled?: boolean;
}

export function useVitalsHistory(options: VitalsHistoryOptions): VitalsHistory {
  const { spanMs, refreshMs = 30000, enabled = true } = options;

  const [state, setState] = useState<{
    rows: VitalsRow[];
    tier: VitalsTier | null;
    stepMs: number | null;
    error: string | null;
    fromMs: number;
    toMs: number;
  }>(() => {
    const now = Date.now();
    return { rows: [], tier: null, stepMs: null, error: null, fromMs: now - spanMs, toMs: now };
  });
  const [loading, setLoading] = useState(false);
  const [coverageFromMs, setCoverageFromMs] = useState<number | null>(null);

  // A read in flight must not overwrite a newer one that has already landed,
  // which is easy to hit by clicking through the range buttons quickly.
  const requestRef = useRef(0);

  const read = useCallback(async () => {
    const api = typeof window !== 'undefined' ? window.glasssharkDesktop : undefined;
    if (!api?.readVitals) {
      setState((prev) => ({ ...prev, rows: [], error: null }));
      return;
    }
    const ticket = requestRef.current + 1;
    requestRef.current = ticket;
    setLoading(true);
    const toMs = Date.now();
    const fromMs = toMs - spanMs;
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
      });
    } catch (err) {
      if (requestRef.current !== ticket) return;
      setState((prev) => ({
        ...prev,
        rows: [],
        error: err instanceof Error ? err.message : 'History could not be read.',
        fromMs,
        toMs,
      }));
    } finally {
      if (requestRef.current === ticket) setLoading(false);
    }
  }, [spanMs]);

  useEffect(() => {
    if (!enabled) return;
    void read();
    if (refreshMs <= 0) return undefined;
    const timer = window.setInterval(() => void read(), refreshMs);
    return () => window.clearInterval(timer);
  }, [enabled, read, refreshMs]);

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
    refresh: () => void read(),
  };
}
