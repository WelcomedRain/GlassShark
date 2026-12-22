/**
 * When speed tests ran, so the recorded history can leave them out.
 *
 * A speed test fills the line on purpose. Its traffic is real but says nothing
 * about how the machine was being used, and one test sets the scale for a
 * whole day of ordinary traffic. The recorder still stores it; this is what
 * lets a chart recognise it afterwards.
 *
 * Kept apart from the saved results because cancelled tests move data too, and
 * because clearing old results should not bring their spikes back.
 */

export interface SpeedTestWindow {
  id: string;
  fromMs: number;
  toMs: number;
}

const WINDOWS_KEY = 'glassshark_speedtest_windows_v1';
const HISTORY_KEY = 'glassshark_speedtest_history_v1';
/** The recorder's longest memory, past which there is nothing to leave out. */
const KEEP_MS = 60 * 24 * 3600 * 1000;
/**
 * Both stages end to end: two of latency probes, eight seconds down and eight
 * up. Used for results saved before windows were, which know only when they
 * finished, and for a test still running when the app was closed.
 */
export const TYPICAL_TEST_MS = 45 * 1000;

function readJson(key: string): unknown {
  try {
    return JSON.parse(window.localStorage.getItem(key) ?? 'null');
  } catch {
    return null;
  }
}

/** Combine measured windows with the ones that can only be worked out. */
export function mergeTestWindows(
  measured: unknown,
  savedResults: unknown
): SpeedTestWindow[] {
  const windows = (Array.isArray(measured) ? measured : []).filter(
    (w): w is SpeedTestWindow =>
      !!w && Number.isFinite(w.fromMs) && Number.isFinite(w.toMs) && w.toMs > w.fromMs
  );
  const inferred: SpeedTestWindow[] = [];
  for (const r of Array.isArray(savedResults) ? savedResults : []) {
    const end = r?.timestamp;
    if (!Number.isFinite(end)) continue;
    // A result finishing inside a measured window is that window's result.
    if (windows.some((w) => end >= w.fromMs && end <= w.toMs + 5000)) continue;
    inferred.push({ id: `r-${end}`, fromMs: end - TYPICAL_TEST_MS, toMs: end });
  }
  return [...windows, ...inferred].sort((a, b) => a.fromMs - b.fromMs);
}

export function loadTestWindows(): SpeedTestWindow[] {
  return mergeTestWindows(readJson(WINDOWS_KEY), readJson(HISTORY_KEY));
}

function saveWindow(w: SpeedTestWindow) {
  const existing = readJson(WINDOWS_KEY);
  const kept = (Array.isArray(existing) ? existing : []).filter(
    (e) => e && e.id !== w.id && Number.isFinite(e.toMs) && e.toMs > Date.now() - KEEP_MS
  );
  try {
    window.localStorage.setItem(WINDOWS_KEY, JSON.stringify([...kept, w]));
  } catch {
    /* without storage the test simply shows up in the chart */
  }
}

/**
 * Note that a test is starting. Call the result when it ends, however it ends.
 *
 * The window is written up front at a typical length so that closing the app
 * halfway through still leaves it marked.
 */
export function beginTestWindow(): () => void {
  const fromMs = Date.now();
  const id = `w-${fromMs}`;
  saveWindow({ id, fromMs, toMs: fromMs + TYPICAL_TEST_MS });
  return () => saveWindow({ id, fromMs, toMs: Math.max(fromMs + 1, Date.now()) });
}
