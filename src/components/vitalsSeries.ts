/**
 * Turning recorded vitals into something drawable.
 *
 * Two jobs, both kept out of the component so they can be tested without a
 * DOM: reducing however many samples fall in a window down to one entry per
 * pixel column, and turning those columns into SVG paths.
 *
 * The one rule that governs both: a stretch of time with no samples is a hole,
 * never a line. GlassShark only has history for time it was running, and the
 * hours it was closed are exactly the hours someone is most likely to be
 * asking about. Drawing a line across them would be inventing the answer.
 */

export interface VitalsColumnValue {
  /** Lowest sample in this column. */
  min: number;
  /** Highest sample in this column. Spikes survive downsampling because of it. */
  max: number;
  /** Mean of the samples in this column. */
  avg: number;
  /** How many samples were folded in, for callers that want to weight. */
  count: number;
}

export interface LaneSeries {
  /** One slot per pixel column, oldest first. `null` is a gap. */
  columns: (VitalsColumnValue | null)[];
  /** Smallest and largest values present, or null when nothing was usable. */
  lo: number | null;
  hi: number | null;
  /** How many columns held data. */
  filled: number;
}

export interface LaneGeometry {
  /**
   * One polyline per unbroken run of columns. Several paths rather than one is
   * the whole point: each gap ends a path.
   */
  lines: string[];
}

/** A row as `readVitals` returns it: a timestamp plus numeric fields. */
export type VitalsRowLike = { t: number } & Record<string, number>;

/**
 * Fold rows into `columnCount` time-equal buckets across [fromMs, toMs].
 *
 * Values that are not finite are skipped rather than coerced. That is how an
 * unreported sensor stays unreported: a machine with no NVIDIA card yields a
 * lane of gaps, which reads as "nothing to show" instead of a convincing flat
 * line along zero.
 */
export function buildLaneSeries(
  rows: readonly VitalsRowLike[],
  field: string,
  fromMs: number,
  toMs: number,
  columnCount: number,
  opts: {
    /**
     * A companion field holding the true peak for each row, which the coarse
     * tier records alongside the mean. Without it a 30-day view would take
     * its ceiling from the highest per-minute *average*, so a machine pegged
     * at 100% for forty seconds of every minute would be drawn at 67% and the
     * reason for storing peaks at all would be thrown away.
     */
    maxField?: string;
  } = {}
): LaneSeries {
  const cols = Math.max(1, Math.floor(columnCount));
  const columns: (VitalsColumnValue | null)[] = new Array(cols).fill(null);
  const span = toMs - fromMs;
  if (!Number.isFinite(span) || span <= 0) {
    return { columns, lo: null, hi: null, filled: 0 };
  }

  // Accumulate first, finish after, so one pass over the rows is enough.
  const sums = new Float64Array(cols);
  const counts = new Int32Array(cols);
  const mins = new Float64Array(cols).fill(Number.POSITIVE_INFINITY);
  const maxes = new Float64Array(cols).fill(Number.NEGATIVE_INFINITY);

  for (const row of rows) {
    if (!row) continue;
    const t = row.t;
    if (!Number.isFinite(t) || t < fromMs || t > toMs) continue;
    const value = row[field];
    if (!Number.isFinite(value)) continue;
    // The final instant belongs to the last column rather than off the end.
    const idx = Math.min(cols - 1, Math.floor(((t - fromMs) / span) * cols));
    sums[idx] += value;
    counts[idx] += 1;
    if (value < mins[idx]) mins[idx] = value;
    if (value > maxes[idx]) maxes[idx] = value;
    // The recorded peak, where there is one, raises the top of the envelope
    // without disturbing the mean drawn through the middle of it.
    if (opts.maxField) {
      const peak = row[opts.maxField];
      if (Number.isFinite(peak) && peak > maxes[idx]) maxes[idx] = peak;
    }
  }

  let lo: number | null = null;
  let hi: number | null = null;
  let filled = 0;
  for (let i = 0; i < cols; i += 1) {
    if (counts[i] === 0) continue;
    const col: VitalsColumnValue = {
      min: mins[i],
      max: maxes[i],
      avg: sums[i] / counts[i],
      count: counts[i],
    };
    columns[i] = col;
    filled += 1;
    if (lo === null || col.min < lo) lo = col.min;
    if (hi === null || col.max > hi) hi = col.max;
  }

  return { columns, lo, hi, filled };
}

/**
 * Build the SVG paths for one lane.
 *
 * Coordinates run left to right over `width` and bottom-up over `height`, and
 * every unbroken run of columns produces its own path. Values above
 * `top` are clamped to the lane unless `runOff` asks for them to leave it, in
 * which case the caller must clip.
 */
export function laneGeometry(
  series: LaneSeries,
  opts: {
    width: number;
    height: number;
    top: number;
    bottom?: number;
    /** Let values above `top` leave the chart instead of flattening along its edge. */
    runOff?: boolean;
  }
): LaneGeometry {
  const { columns } = series;
  const cols = columns.length;
  const width = Math.max(1, opts.width);
  const height = Math.max(1, opts.height);
  const bottom = Number.isFinite(opts.bottom as number) ? (opts.bottom as number) : 0;
  const top = Number.isFinite(opts.top) && opts.top > bottom ? opts.top : bottom + 1;

  const xAt = (i: number) => (cols === 1 ? width / 2 : (i / (cols - 1)) * width);
  const yAt = (v: number) => {
    const clamped = Math.max(bottom, opts.runOff ? v : Math.min(top, v));
    return height - ((clamped - bottom) / (top - bottom)) * height;
  };
  // Three decimals is below a pixel at any size this renders at, and keeps the
  // path strings short enough not to bloat the DOM on a 30-day view.
  const fmt = (n: number) => (Math.round(n * 1000) / 1000).toString();

  const lines: string[] = [];

  let run: { i: number; col: VitalsColumnValue }[] = [];
  const flush = () => {
    if (run.length === 0) return;

    // A single orphaned column has no width to draw, so it is given a hairline
    // so that an isolated sample is visible rather than silently dropped.
    const EPSILON = 0.35;
    const xs = run.map((entry) => xAt(entry.i));
    if (run.length === 1) {
      xs.push(xs[0] + EPSILON);
    }

    const mids = run.map((entry, k) => `${fmt(xs[k])},${fmt(yAt(entry.col.avg))}`);
    if (run.length === 1) mids.push(`${fmt(xs[1])},${fmt(yAt(run[0].col.avg))}`);
    lines.push(`M${mids.join(' L')}`);

    run = [];
  };

  for (let i = 0; i < cols; i += 1) {
    const col = columns[i];
    if (col === null) {
      flush();
      continue;
    }
    run.push({ i, col });
  }
  flush();

  return { lines };
}

/**
 * The line to draw: averages, with spikes at the height they really reached.
 *
 * A column covers from seconds to hours, so averaging one shrinks a short
 * burst. A speed test that hit 946 Mbps drew as 307, on a scale made for 946.
 * Bursts take their highest reading instead, and so does the column holding the
 * window's peak. Every line then reaches the peak quoted beside it, and a scale
 * fitted to the line fits the figures too.
 *
 * A burst is a column averaging past `usual`, the top of the ordinary range, or
 * one averaging half of it because of something ten times larger. Over a week a
 * column is 21 minutes, which waters the same nightly backup down to just over
 * the line one night and just under it the next.
 *
 * `latest` ends the line on the newest reading, so its tip is the figure shown
 * as "now" and not an average of the last few minutes. A burst or peak in that
 * column still wins, or the line would miss a height quoted beside it.
 */
export function withTruePeaks(
  series: LaneSeries,
  usual = Number.POSITIVE_INFINITY,
  latest: number | null = null
): LaneSeries {
  const isBurst = (c: VitalsColumnValue) => c.avg > usual || (c.avg > usual / 2 && c.max > usual * 10);
  const peakAt = series.columns.findIndex((c) => c !== null && c.max === series.hi);
  let tip = series.columns.length - 1;
  while (tip >= 0 && series.columns[tip] === null) tip -= 1;
  return {
    ...series,
    columns: series.columns.map((c, i) => {
      if (c === null) return c;
      if (i === peakAt || isBurst(c)) return { ...c, avg: c.max };
      return i === tip && latest !== null ? { ...c, avg: latest } : c;
    }),
  };
}

/** The highest point any of these lines reaches, or 0 when nothing is drawn. */
export function highestDrawn(series: LaneSeries[]): number {
  let high = 0;
  for (const s of series) for (const c of s.columns) if (c && c.avg > high) high = c.avg;
  return high;
}

/**
 * The stretches with no data, as fractions of the width, so a lane can shade
 * them. Returned rather than inferred from the paths because "we were not
 * watching" deserves to be drawn deliberately, not left as blank space that
 * looks the same as a reading of zero.
 */
export function gapRuns(series: LaneSeries): { from: number; to: number }[] {
  const cols = series.columns.length;
  if (cols === 0) return [];
  const runs: { from: number; to: number }[] = [];
  let start = -1;
  for (let i = 0; i < cols; i += 1) {
    const missing = series.columns[i] === null;
    if (missing && start === -1) start = i;
    if (!missing && start !== -1) {
      runs.push({ from: start / cols, to: i / cols });
      start = -1;
    }
  }
  if (start !== -1) runs.push({ from: start / cols, to: 1 });
  return runs;
}

/**
 * How many columns to fold a window into.
 *
 * At least two recorded slots go into every column. With one, the smallest
 * drift between when a sample landed and where its column begins leaves empty
 * columns in a period that was recorded without a break, and the chart draws
 * holes that never happened.
 */
export function columnsForWindow(spanMs: number, stepMs: number | null, maxColumns: number): number {
  if (!stepMs || !Number.isFinite(stepMs) || stepMs <= 0) return Math.max(1, maxColumns);
  return Math.max(1, Math.min(maxColumns, Math.floor(spanMs / (stepMs * 2))));
}

/**
 * The stretches when GlassShark recorded nothing at all.
 *
 * Asked of the rows themselves rather than of any one reading. A sensor this
 * machine does not have is missing from every row, and taking that for "we
 * were not watching" marks a whole chart as unrecorded while another reading
 * is plainly drawn across it.
 */
export function unrecordedRuns(
  rows: VitalsRowLike[],
  fromMs: number,
  toMs: number,
  columnCount: number
): { from: number; to: number }[] {
  const present = rows.map((r) => ({ t: r.t, present: 1 })) as VitalsRowLike[];
  return gapRuns(buildLaneSeries(present, 'present', fromMs, toMs, columnCount));
}

/** Mean and peak of one reading across a window, or null if it has none there. */
export function windowStats(
  rows: VitalsRowLike[],
  field: string,
  fromMs: number,
  toMs: number,
  maxField?: string
): { avg: number; peak: number } | null {
  let sum = 0;
  let count = 0;
  let peak = Number.NEGATIVE_INFINITY;
  for (const row of rows) {
    if (row.t < fromMs || row.t > toMs) continue;
    const v = row[field];
    if (!Number.isFinite(v)) continue;
    sum += v;
    count += 1;
    if (v > peak) peak = v;
    if (maxField) {
      const p = row[maxField];
      if (Number.isFinite(p) && p > peak) peak = p;
    }
  }
  return count === 0 ? null : { avg: sum / count, peak };
}

/**
 * The newest reading of a field, or null when there is none recent enough to
 * call current: GlassShark snoozed, just started, or the sensor went away.
 */
export function latestReading(
  rows: VitalsRowLike[],
  field: string,
  nowMs: number,
  maxAgeMs: number
): number | null {
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    if (nowMs - rows[i].t > maxAgeMs) return null;
    if (Number.isFinite(rows[i][field])) return rows[i][field];
  }
  return null;
}

/** Memory in use as a share of what is installed, so it can sit on a 0–100 scale. */
export function memoryPercentRows(rows: VitalsRowLike[]): VitalsRowLike[] {
  return rows.map((r) => {
    const total = r.ramTotalGB;
    const usable = Number.isFinite(total) && total > 0;
    return {
      t: r.t,
      memPct: usable ? (r.ramUsedGB / total) * 100 : NaN,
      memPctMax: usable ? (r.ramUsedGBMax / total) * 100 : NaN,
    } as VitalsRowLike;
  });
}

/** Round a scale's top up to a figure worth printing beside a gridline. */
export function niceCeiling(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 1;
  const magnitude = Math.pow(10, Math.floor(Math.log10(value)));
  for (const step of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) {
    // The sliver of tolerance is for 0.30000000000000004 and its relatives.
    if (value <= step * magnitude * (1 + 1e-9)) return Number((step * magnitude).toPrecision(3));
  }
  return 10 * magnitude;
}

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * Time ticks at round local times: on the hour, or at midnight.
 *
 * Stepped through the calendar rather than by adding milliseconds, so a
 * month-long axis stays on midnight across a daylight-saving change.
 */
export function timeTicks(fromMs: number, toMs: number, maxTicks = 8): number[] {
  const span = toMs - fromMs;
  if (!Number.isFinite(span) || span <= 0) return [];
  const steps = [
    MINUTE, 5 * MINUTE, 10 * MINUTE, 15 * MINUTE, 30 * MINUTE,
    HOUR, 2 * HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR,
    DAY, 2 * DAY, 5 * DAY, 10 * DAY,
  ];
  const step = steps.find((s) => span / s <= maxTicks) ?? steps[steps.length - 1];
  const cursor = new Date(fromMs);
  cursor.setHours(0, 0, 0, 0);
  const ticks: number[] = [];
  for (let guard = 0; guard < 5000 && cursor.getTime() <= toMs; guard += 1) {
    if (cursor.getTime() >= fromMs) ticks.push(cursor.getTime());
    if (step >= DAY) cursor.setDate(cursor.getDate() + step / DAY);
    else cursor.setMinutes(cursor.getMinutes() + step / MINUTE);
  }
  return ticks;
}

/**
 * The top of a scale that shows ordinary use and lets rare bursts run off it.
 *
 * Taken from the machine's own window: the level its line stays under 95% of
 * the time, with room above. A nightly backup at 950 Mbps would otherwise set
 * the scale for a day spent under 3, and flatten all of it.
 *
 * `ignore` marks columns that say nothing about ordinary use, such as a speed
 * test. They are still drawn; they just do not get a vote on what is normal.
 */
export function normalTop(
  series: LaneSeries[],
  minimumTop: number,
  ignore: (column: number) => boolean = () => false
): number {
  const highs: number[] = [];
  const count = series.length ? series[0].columns.length : 0;
  for (let i = 0; i < count; i += 1) {
    if (ignore(i)) continue;
    let high = -1;
    for (const s of series) high = Math.max(high, s.columns[i]?.avg ?? -1);
    if (high >= 0) highs.push(high);
  }
  if (highs.length === 0) return minimumTop;
  highs.sort((a, b) => a - b);
  const p95 = highs[Math.min(highs.length - 1, Math.floor(highs.length * 0.95))];
  return Math.max(minimumTop, niceCeiling(p95 * 1.5));
}

export interface Overflow {
  /** The column that went highest, which is where the note belongs. */
  column: number;
  /** The highest value reached. */
  peak: number;
}

/**
 * Where a line leaves the top of its chart, and how high it went.
 *
 * Neighbours closer than `minGap` columns share one note, carrying the highest
 * of them, so a busy stretch reads as one event and not a pile of labels.
 */
export function overflows(series: LaneSeries[], top: number, minGap: number): Overflow[] {
  const found: Overflow[] = [];
  const count = series.length ? series[0].columns.length : 0;
  for (let i = 0; i < count; i += 1) {
    let peak = -1;
    for (const s of series) {
      const c = s.columns[i];
      if (c && c.avg > top) peak = Math.max(peak, c.avg);
    }
    if (peak < 0) continue;
    const last = found[found.length - 1];
    if (last && i - last.column < minGap) {
      if (peak > last.peak) {
        last.peak = peak;
        last.column = i;
      }
    } else {
      found.push({ column: i, peak });
    }
  }
  // Moving a note to a later, higher neighbour can bring it close to the next.
  return found.filter((o, k) => k === 0 || o.column - found[k - 1].column >= minGap || o.peak > found[k - 1].peak);
}
