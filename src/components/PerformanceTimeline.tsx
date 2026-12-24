import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Clock, Download, Info, ZoomIn } from 'lucide-react';
import type { ThemeTokens } from '../types/theme';
import type { VitalsRow, VitalsTier } from '../types/desktop';
import { downloadCsv } from '../utils/format';
import {
  buildLaneSeries,
  columnsForWindow,
  laneGeometry,
  highestDrawn,
  latestReading,
  normalTop,
  overflows,
  memoryPercentRows,
  niceCeiling,
  timeTicks,
  unrecordedRuns,
  windowStats,
  withTruePeaks,
  type LaneSeries,
} from './vitalsSeries';
import type { SpeedTestWindow } from '../engine/speedTestWindows';

/**
 * This machine's recorded vitals: one large chart of how full everything was,
 * and three smaller ones for the readings that have no "full".
 *
 * What shares a chart is decided by what shares a scale. CPU, memory, GPU and
 * the busiest drive are all a percentage of a real ceiling, so on one axis a
 * higher line honestly means "closer to its limit". Megabits, megabytes and
 * degrees have no such ceiling, and stretching them onto the same axis would
 * make their crossings look meaningful when they are not.
 *
 * Every chart shares one clock, and pointing at any of them reads all of them
 * at that moment, because the answer is usually in the alignment.
 *
 * Nothing here reaches a conclusion. It shows what was recorded, marks where
 * nothing was recorded, and leaves the reading to the person looking.
 */

export interface TimelineRange {
  id: string;
  label: string;
  spanMs: number;
}

export const TIMELINE_RANGES: TimelineRange[] = [
  { id: '1h', label: '1 hour', spanMs: 3600 * 1000 },
  { id: '6h', label: '6 hours', spanMs: 6 * 3600 * 1000 },
  { id: '24h', label: '24 hours', spanMs: 24 * 3600 * 1000 },
  { id: '7d', label: '7 days', spanMs: 7 * 24 * 3600 * 1000 },
  { id: '30d', label: '30 days', spanMs: 30 * 24 * 3600 * 1000 },
];

/**
 * Checked for colour-blind separation across every pair, not just neighbours,
 * because any of these lines can cross any other. A colour belongs to a
 * component wherever it appears: CPU temperature is CPU blue.
 */
const COLORS = {
  cpu: { light: '#1b64be', dark: '#338ced' },
  memory: { light: '#d99400', dark: '#d28e05' },
  gpu: { light: '#00a88a', dark: '#12b39a' },
  disk: { light: '#c92a5f', dark: '#d43d6f' },
  // The same blue and violet the speed test beside it uses for these.
  down: { light: '#0284c7', dark: '#38a5e0' },
  up: { light: '#7c3aed', dark: '#8b5cf6' },
  // Not the Disk Load colour: how much a drive moves is not how busy it was.
  diskRead: { light: '#a62bb5', dark: '#c65fd3' },
  diskWrite: { light: '#e8894a', dark: '#e07a3f' },
} as const;

interface SeriesDef {
  field: string;
  name: string;
  color: { light: string; dark: string };
  /** Said on hover when this machine has no such reading. */
  absent: string;
  /** Shown as a figure only, for a reading in a different unit to its chart. */
  figureOnly?: boolean;
  format?: (v: number) => string;
}

interface ChartDef {
  id: string;
  label: string;
  hint: string;
  series: SeriesDef[];
  /**
   * Tops to choose from, lowest first, each with its gridline count. The first
   * that clears the lines is used, so no height goes to values nothing reached.
   */
  tops?: { top: number; steps: number }[];
  minimumTop?: number;
  /**
   * Opens on the ordinary range, with bursts running off the top and noted.
   * For readings that idle near nothing and now and then jump a thousandfold.
   */
  zoomable?: boolean;
  emptyNote: string;
  format: (v: number) => string;
  axisFormat: (v: number) => string;
}

const pct = (v: number) => `${Math.round(v)}%`;
const oneDp = (v: number) => (v >= 100 ? Math.round(v).toString() : v.toFixed(1));

const LOAD_CHART: ChartDef = {
  id: 'load',
  label: 'Load',
  hint: '% of capacity — CPU, memory, GPU, and busiest drive.',
  tops: [
    { top: 25, steps: 5 },
    { top: 50, steps: 5 },
    { top: 75, steps: 3 },
    { top: 90, steps: 3 },
    { top: 100, steps: 4 },
  ],
  series: [
    { field: 'cpuPct', name: 'CPU', color: COLORS.cpu, absent: 'Not recorded in this window.' },
    { field: 'memPct', name: 'Memory', color: COLORS.memory, absent: 'Not recorded in this window.' },
    {
      field: 'gpuPct',
      name: 'GPU',
      color: COLORS.gpu,
      absent: 'GPU load is read from nvidia-smi, so it needs an NVIDIA card.',
    },
    {
      field: 'diskBusyPct',
      name: 'Disk Load',
      color: COLORS.disk,
      absent: 'Recorded from version 1.0.45 onward, so earlier history has none.',
    },
  ],
  emptyNote: 'Not recorded in this window.',
  format: pct,
  axisFormat: pct,
};

const DETAIL_CHARTS: ChartDef[] = [
  {
    id: 'network',
    label: 'Network',
    hint: 'Mbps',
    minimumTop: 1,
    zoomable: true,
    series: [
      { field: 'netInMbps', name: 'Down', color: COLORS.down, absent: 'Not recorded in this window.' },
      { field: 'netOutMbps', name: 'Up', color: COLORS.up, absent: 'Not recorded in this window.' },
    ],
    emptyNote: 'No traffic recorded in this window.',
    format: oneDp,
    axisFormat: (v) => `${v}`,
  },
  {
    id: 'disk',
    label: 'Disk Transfer',
    hint: 'MB/s across all drives',
    minimumTop: 1,
    zoomable: true,
    series: [
      { field: 'diskReadMBs', name: 'Read', color: COLORS.diskRead, absent: 'Not recorded in this window.' },
      { field: 'diskWriteMBs', name: 'Write', color: COLORS.diskWrite, absent: 'Not recorded in this window.' },
      {
        field: 'diskQueue',
        name: 'Queue',
        color: COLORS.disk,
        absent: 'Requests waiting on the busiest drive. Recorded from version 1.0.45 onward.',
        figureOnly: true,
      },
    ],
    emptyNote: 'Not recorded in this window.',
    format: oneDp,
    axisFormat: (v) => `${v}`,
  },
  {
    id: 'temps',
    label: 'Temperature',
    hint: '°C',
    tops: [
      { top: 50, steps: 2 },
      { top: 75, steps: 3 },
      { top: 100, steps: 2 },
      { top: 150, steps: 3 },
    ],
    series: [
      {
        field: 'cpuTempC',
        name: 'CPU',
        color: COLORS.cpu,
        absent: 'Windows publishes no CPU temperature. LibreHardwareMonitor supplies it while running.',
      },
      {
        field: 'gpuTempC',
        name: 'GPU',
        color: COLORS.gpu,
        absent: 'GPU temperature is read from nvidia-smi, so it needs an NVIDIA card.',
      },
    ],
    emptyNote:
      'GPU temperature needs an NVIDIA card; CPU temperature needs LibreHardwareMonitor running.',
    format: (v) => `${Math.round(v)}°`,
    axisFormat: (v) => `${v}°`,
  },
];

/**
 * One graph with everything that belongs to it. Tinted, with the graph itself
 * left white, so where one section ends and the next begins is plain.
 */
const PANEL =
  'flex shrink-0 basis-auto flex-col rounded-lg border border-slate-300 bg-[#e9eef5] p-2.5 dark:border-white/15 dark:bg-white/[0.05]';
const CONTROL =
  'border-slate-400/70 bg-white text-slate-700 enabled:hover:bg-slate-100 dark:border-white/20 dark:bg-white/[0.06] dark:text-slate-200 dark:enabled:hover:bg-white/15';

/** Older than this and a reading no longer describes the present. */
const CURRENT_MS = 90 * 1000;

const MAX_COLUMNS = 480;
const VIEW_W = 1000;
const VIEW_H = 100;

function formatTick(ms: number, spanMs: number): string {
  const d = new Date(ms);
  if (spanMs <= 24 * 3600 * 1000) {
    return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  }
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function formatMoment(ms: number, spanMs: number): string {
  return new Date(ms).toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    ...(spanMs <= 6 * 3600 * 1000 ? { second: '2-digit' } : {}),
  });
}

interface BuiltSeries {
  def: SeriesDef;
  color: string;
  series: LaneSeries;
  stats: { avg: number; peak: number } | null;
  lines: string[];
}

interface BuiltChart {
  def: ChartDef;
  /** The highest drawable value, in the reading's own unit. */
  top: number;
  /** Gridlines from the bottom up, as a value and its height from 0 to 1. */
  grid: { value: number; at: number }[];
  /** Where a line runs off the top, as a fraction across, with how high it went. */
  offChart: { at: number; peak: number; duringTest: boolean }[];
  /** Whether each direction of zoom has anywhere left to go. */
  canZoomIn: boolean;
  canZoomOut: boolean;
  /** How many zoom steps the full range sits above the ordinary one. */
  fullSteps: number;
  built: BuiltSeries[];
  hasData: boolean;
}

/** A soft wash of a line's own colour over the card's base, so the card belongs to it. */
const cardTint = (color: string, percent: number, isDark: boolean) =>
  `color-mix(in srgb, ${color} ${percent}%, ${isDark ? '#0B0F17' : '#ffffff'})`;

/** The arc sweeps 270°, starting at the lower left. */
const DIAL_SIZE = 118;
const DIAL_STROKE = 10;
const DIAL_RIM = '#808080';

/**
 * One Load reading as a dial: the arc is the reading, and the window's average
 * and peak ride on the same scale, so "6% now, but it reached 79%" is one look.
 */
const LoadDial: React.FC<{
  value: number | null;
  formatted: string;
  stats: { avg: number; peak: number } | null;
  sublabel?: string;
  color: string;
  isDark: boolean;
}> = ({ value, formatted, stats, sublabel, color, isDark }) => {
  const centre = DIAL_SIZE / 2;
  // Room outside the arc for the peak marker.
  const r = (DIAL_SIZE - DIAL_STROKE) / 2 - 5;
  const rimR = r + DIAL_STROKE / 2 + 0.5;
  const sweep = (radius: number, percent: number) => {
    const circumference = 2 * Math.PI * radius;
    return `${circumference * 0.75 * (percent / 100)} ${circumference}`;
  };
  const clamp = (v: number) => Math.max(0, Math.min(100, v));
  const pointAt = (percent: number, radius: number) => {
    const angle = ((135 + clamp(percent) * 2.7) * Math.PI) / 180;
    return { x: centre + radius * Math.cos(angle), y: centre + radius * Math.sin(angle) };
  };
  const face = isDark ? '#0B0F17' : '#ffffff';
  const ink = isDark ? '#e2e8f0' : '#1e293b';
  const filled = value === null ? 0 : clamp(value);
  const avgAt = stats && pointAt(stats.avg, r);
  const peakFrom = stats && pointAt(stats.peak, r - DIAL_STROKE / 2 - 1);
  const peakTo = stats && pointAt(stats.peak, r + DIAL_STROKE / 2 + 5);

  return (
    <div className="relative shrink-0 select-none" style={{ width: DIAL_SIZE, height: DIAL_SIZE }}>
      <svg width={DIAL_SIZE} height={DIAL_SIZE} aria-hidden="true">
        <circle cx={centre} cy={centre} r={r} fill={face} />
        <g transform={`rotate(135 ${centre} ${centre})`} fill="none">
          <circle cx={centre} cy={centre} r={rimR} stroke={DIAL_RIM} strokeWidth={1} strokeDasharray={sweep(rimR, 100)} />
          <circle
            cx={centre}
            cy={centre}
            r={r}
            stroke={isDark ? '#2b303a' : '#e3e6ea'}
            strokeWidth={DIAL_STROKE}
            strokeLinecap="round"
            strokeDasharray={sweep(r, 100)}
          />
          {filled > 0.2 && (
            <circle
              cx={centre}
              cy={centre}
              r={r}
              stroke={color}
              strokeWidth={DIAL_STROKE}
              strokeLinecap="round"
              strokeDasharray={sweep(r, filled)}
              className="transition-[stroke-dasharray] duration-300 ease-out"
            />
          )}
        </g>
        {peakFrom && peakTo && (
          <line x1={peakFrom.x} y1={peakFrom.y} x2={peakTo.x} y2={peakTo.y} stroke={ink} strokeWidth={2} strokeLinecap="round" />
        )}
        {avgAt && <circle cx={avgAt.x} cy={avgAt.y} r={2.6} fill={face} stroke={ink} strokeWidth={1.4} />}
      </svg>
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-[28px] font-bold leading-none tabular-nums text-slate-900 dark:text-slate-50">{formatted}</span>
        {sublabel && <span className="mt-0.5 text-[10px] leading-none text-slate-600 dark:text-slate-300">{sublabel}</span>}
      </div>
    </div>
  );
};

interface NotableMoment {
  id: string;
  label: string;
  reading: string;
  timeMs: number;
  fraction: number;
  color: string;
  consequence: string;
}

const SATURATION_RULES: {
  field: string;
  label: string;
  threshold: number;
  format: (v: number) => string;
  consequence: string;
}[] = [
  {
    field: 'diskBusyPct',
    label: 'Disk Load',
    threshold: 90,
    format: pct,
    consequence:
      'A drive was running flat out — opening apps, saving files, or loading pages can feel sluggish even while CPU looks low.',
  },
  {
    field: 'memPct',
    label: 'Memory',
    threshold: 90,
    format: pct,
    consequence:
      'Memory was nearly full — Windows often pauses apps to swap data to disk, which feels like freezing or slow tab switching.',
  },
  {
    field: 'cpuPct',
    label: 'CPU',
    threshold: 92,
    format: pct,
    consequence:
      'CPU ran near capacity — apps, browser tabs, or video calls can stutter while waiting for processor time.',
  },
  {
    field: 'gpuPct',
    label: 'GPU',
    threshold: 95,
    format: pct,
    consequence:
      'GPU ran flat out — 3D apps, video playback, or screen rendering can drop frames.',
  },
  {
    field: 'cpuTempC',
    label: 'CPU Temp',
    threshold: 90,
    format: (v) => `${Math.round(v)}°C`,
    consequence:
      'CPU temperature ran high — modern processors reduce clock speed to protect themselves, which can cause sudden slowdowns.',
  },
  {
    field: 'gpuTempC',
    label: 'GPU Temp',
    threshold: 88,
    format: (v) => `${Math.round(v)}°C`,
    consequence:
      'GPU temperature ran high — graphics chips throttle clock speed under thermal limits, which can cause frame drops.',
  },
];

/**
 * The drawn part of one chart. Kept apart and memoised so that following the
 * pointer redraws a hairline and some figures, not several thousand points.
 */
const PlotMarks = React.memo(function PlotMarks({
  chart,
  gaps,
  hidden,
  tickFractions,
  isDark,
}: {
  chart: BuiltChart;
  gaps: { from: number; to: number }[];
  hidden: ReadonlySet<string>;
  tickFractions: number[];
  isDark: boolean;
}) {
  const grid = isDark ? 'rgba(148,163,184,0.13)' : 'rgba(15,23,42,0.08)';
  return (
    <>
      {gaps.map((g, i) => (
        <div
          key={i}
          className="absolute inset-y-0"
          style={{
            left: `${g.from * 100}%`,
            width: `${(g.to - g.from) * 100}%`,
            backgroundImage:
              'repeating-linear-gradient(45deg, rgba(148,163,184,0.20) 0 1px, transparent 1px 7px)',
          }}
          aria-hidden="true"
        />
      ))}
      <svg
        className="absolute inset-0 h-full w-full"
        viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`${chart.def.label} over time`}
      >
        {chart.grid
          .filter((g) => g.at > 0 && g.at < 1)
          .map((g) => (
            <line
              key={`h${g.value}`}
              x1={0}
              x2={VIEW_W}
              y1={(1 - g.at) * VIEW_H}
              y2={(1 - g.at) * VIEW_H}
              stroke={grid}
              vectorEffect="non-scaling-stroke"
            />
          ))}
        {tickFractions.map((f, i) => (
          <line
            key={`v${i}`}
            x1={f * VIEW_W}
            x2={f * VIEW_W}
            y1={0}
            y2={VIEW_H}
            stroke={grid}
            vectorEffect="non-scaling-stroke"
          />
        ))}
        {chart.built
          .filter((b) => !b.def.figureOnly && !hidden.has(b.def.field))
          .map((b) => (
            <g key={b.def.field}>
              {b.lines.map((d, i) => (
                <path
                  key={`l${i}`}
                  d={d}
                  fill="none"
                  stroke={b.color}
                  strokeWidth={1.75}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                  vectorEffect="non-scaling-stroke"
                />
              ))}
            </g>
          ))}
      </svg>
    </>
  );
});

interface PerformanceTimelineProps {
  rows: VitalsRow[];
  /** The last couple of minutes at full detail, for the figures marked "now". */
  recentRows: VitalsRow[];
  fromMs: number;
  toMs: number;
  tier: VitalsTier | null;
  stepMs: number | null;
  tokens: ThemeTokens;
  loading: boolean;
  error: string | null;
  coverageFromMs: number | null;
  /** Speed tests, marked on the network chart and not counted as ordinary use. */
  speedTests: SpeedTestWindow[];
  rangeId: string;
  refreshMs?: number;
  lastLoadedAt?: number;
  onRefreshNow?: () => void;
  isZoomed?: boolean;
  onZoomToWindow?: (range: { fromMs: number; toMs: number }) => void;
  onResetZoom?: () => void;
  onRangeChange: (id: string) => void;
  selection: { fromMs: number; toMs: number } | null;
  /** Notified when the reader drags out a window, or clears one. */
  onSelectWindow: (range: { fromMs: number; toMs: number } | null) => void;
}

export const PerformanceTimeline: React.FC<PerformanceTimelineProps> = ({
  rows,
  recentRows,
  fromMs,
  toMs,
  tier,
  stepMs,
  tokens,
  loading,
  error,
  coverageFromMs,
  speedTests,
  rangeId,
  refreshMs = 30000,
  lastLoadedAt = Date.now(),
  onRefreshNow,
  isZoomed = false,
  onZoomToWindow,
  onResetZoom,
  onRangeChange,
  selection,
  onSelectWindow,
}) => {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [pinnedMs, setPinnedMs] = useState<number | null>(null);
  const [activeNotableId, setActiveNotableId] = useState<string | null>(null);
  const [countdownNow, setCountdownNow] = useState<number>(() => Date.now());
  /** Steps from the ordinary range per chart: up shows more, 'full' everything. */
  const [zoom, setZoom] = useState<Record<string, number | 'full'>>({});
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());

  // Tick the 30-second vertical drain countdown once per second while auto-refreshing
  useEffect(() => {
    if (isZoomed || refreshMs <= 0) return undefined;
    setCountdownNow(Date.now());
    const id = window.setInterval(() => setCountdownNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [isZoomed, refreshMs, lastLoadedAt]);

  const remainingMs = Math.max(0, refreshMs - Math.max(0, countdownNow - lastLoadedAt));
  const remainingFrac = refreshMs > 0 ? Math.min(1, remainingMs / refreshMs) : 0;
  const remainingSec = Math.ceil(remainingMs / 1000);
  const prevFracRef = useRef<number>(remainingFrac);
  const isInstantRefill = remainingFrac > prevFracRef.current + 0.05;
  useEffect(() => {
    prevFracRef.current = remainingFrac;
  }, [remainingFrac]);

  const isDark = tokens.isDark;
  const span = Math.max(1, toMs - fromMs);
  const columnCount = columnsForWindow(span, stepMs, MAX_COLUMNS);
  const memRows = useMemo(() => memoryPercentRows(rows), [rows]);
  const latest = useMemo(() => {
    const byField: Record<string, number | null> = {};
    const recentMem = memoryPercentRows(recentRows);
    for (const def of [LOAD_CHART, ...DETAIL_CHARTS]) {
      for (const s of def.series) {
        byField[s.field] = latestReading(s.field === 'memPct' ? recentMem : recentRows, s.field, toMs, CURRENT_MS);
      }
    }
    return byField;
  }, [recentRows, toMs]);
  const testsShown = useMemo(
    () => speedTests.filter((w) => w.toMs > fromMs && w.fromMs < toMs),
    [speedTests, fromMs, toMs]
  );
  const rowsFor = (field: string) => (field === 'memPct' ? memRows : rows);

  // The figures describe the marked-out window when there is one, which is
  // what marking one out is for.
  const statsFrom = selection ? selection.fromMs : fromMs;
  const statsTo = selection ? selection.toMs : toMs;

  const drawn = useMemo(() => {
    const build = (def: ChartDef): Omit<BuiltChart, 'built'> & { built: Omit<BuiltSeries, 'stats'>[] } => {
      const folded = def.series.map((s) => ({
        def: s,
        color: isDark ? s.color.dark : s.color.light,
        series: buildLaneSeries(
          rowsFor(s.field),
          s.field,
          fromMs,
          toMs,
          columnCount,
          // Per-minute rows carry the peak within each minute. Using it keeps a
          // brief spike visible in a 30-day view instead of averaging it away.
          { maxField: tier === 'coarse' ? `${s.field}Max` : undefined }
        ),
      }));
      const plotted = folded.filter((f) => !f.def.figureOnly);
      // Only what is on show sets the scale, so hiding a line refits the rest.
      const visible = plotted.filter((f) => !hidden.has(f.def.field));
      const scaledBy = visible.length > 0 ? visible : plotted;
      // A column counts as a test if any part of it was one, plus the reading
      // that lands just after and still describes it.
      const inTest = (column: number) => {
        const from = fromMs + (column / columnCount) * span;
        return testsShown.some((w) => from < w.toMs + 6000 && from + span / columnCount > w.fromMs);
      };
      const isNetwork = def.id === 'network';
      const usual = def.zoomable
        ? normalTop(scaledBy.map((f) => f.series), def.minimumTop ?? 1, isNetwork ? inTest : undefined)
        : Number.POSITIVE_INFINITY;
      const highest = highestDrawn(scaledBy.map((f) => withTruePeaks(f.series, usual, latest[f.def.field])));
      const fitted = def.tops?.find((t) => highest <= t.top) ?? def.tops?.[def.tops.length - 1];
      const fullTop = fitted?.top ?? Math.max(def.minimumTop ?? 1, niceCeiling(highest));
      const gridSteps = fitted?.steps ?? 2;
      const level = zoom[def.id] ?? 0;
      const wanted = level === 'full' ? fullTop : niceCeiling(usual * 4 ** level);
      const top = def.zoomable ? Math.min(fullTop, wanted) : fullTop;
      const grid = Array.from({ length: gridSteps + 1 }, (_, i) => ({
        value: Number(((top * i) / gridSteps).toPrecision(3)),
        at: i / gridSteps,
      }));
      const offChart = def.zoomable
        ? overflows(
            visible.map((f) => withTruePeaks(f.series, usual, latest[f.def.field])),
            top,
            columnCount * 0.12
          ).map((o) => ({
            at: (o.column + 0.5) / columnCount,
            peak: o.peak,
            duringTest: isNetwork && inTest(o.column),
          }))
        : [];
      return {
        def,
        top,
        grid,
        offChart,
        fullSteps: Math.max(0, Math.ceil(Math.log(fullTop / usual) / Math.log(4) - 1e-9)),
        canZoomIn: !!def.zoomable && (level === 'full' || level > -2),
        canZoomOut: !!def.zoomable && top < fullTop,
        hasData: plotted.some((f) => f.series.filled > 0),
        built: folded.map((f) => {
          const series = withTruePeaks(f.series, usual, latest[f.def.field]);
          return {
            ...f,
            series,
            ...laneGeometry(series, { width: VIEW_W, height: VIEW_H, top, runOff: def.zoomable }),
          };
        }),
      };
    };
    return [LOAD_CHART, ...DETAIL_CHARTS].map(build);
  }, [rows, memRows, latest, testsShown, zoom, hidden, fromMs, toMs, span, tier, columnCount, isDark]);

  const charts = useMemo<BuiltChart[]>(
    () =>
      drawn.map((c) => ({
        ...c,
        built: c.built.map((b) => ({
          ...b,
          stats: windowStats(
            rowsFor(b.def.field),
            b.def.field,
            statsFrom,
            statsTo,
            tier === 'coarse' ? `${b.def.field}Max` : undefined
          ),
        })),
      })),
    [drawn, rows, memRows, statsFrom, statsTo, tier]
  );

  const gaps = useMemo(
    () => unrecordedRuns(rows, fromMs, toMs, columnCount),
    [rows, fromMs, toMs, columnCount]
  );
  const ticks = useMemo(
    () => timeTicks(fromMs, toMs).map((t) => ({ t, at: (t - fromMs) / (toMs - fromMs) })),
    [fromMs, toMs]
  );
  const tickFractions = useMemo(() => ticks.map((t) => t.at), [ticks]);

  const anyData = charts.some((c) => c.hasData);
  const installedGB = useMemo(() => {
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      if (Number.isFinite(rows[i].ramTotalGB)) return rows[i].ramTotalGB;
    }
    return null;
  }, [rows]);

  /** Where a pointer sits across the plotted area, which every chart shares. */
  const fractionAt = (clientX: number): number => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return 0;
    return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  };

  const commitDrag = (next: { from: number; to: number }) => {
    const lo = Math.min(next.from, next.to);
    const hi = Math.max(next.from, next.to);
    setDrag(null);
    // A click rather than a drag clears a window if one is active, or pins/unpins
    // the shared crosshair at that exact moment so all 4 charts stay frozen to read.
    if (hi - lo < 0.01) {
      if (selection) {
        onSelectWindow(null);
      } else {
        const at = (lo + hi) / 2;
        const clickMs = fromMs + at * span;
        setActiveNotableId(null);
        setPinnedMs((prev) =>
          prev !== null && Math.abs((prev - fromMs) / span - at) < 0.015 ? null : clickMs
        );
      }
      return;
    }
    setPinnedMs(null);
    setActiveNotableId(null);
    onSelectWindow({ fromMs: fromMs + lo * span, toMs: fromMs + hi * span });
  };

  const band = useMemo(() => {
    if (drag) return { from: Math.min(drag.from, drag.to), to: Math.max(drag.from, drag.to) };
    if (!selection) return null;
    const from = Math.min(1, Math.max(0, (selection.fromMs - fromMs) / span));
    const to = Math.min(1, Math.max(0, (selection.toMs - fromMs) / span));
    return to > from ? { from, to } : null;
  }, [drag, selection, fromMs, span]);

  // A range or zoom change moves the clock under the pointer, so clear hover & pin.
  // Do NOT clear on routine 30s auto-refresh (fromMs/toMs advancing): pinnedMs tracks
  // the exact historical timestamp so the pin stays locked across refreshes.
  useEffect(() => {
    setHover(null);
    setPinnedMs(null);
    setActiveNotableId(null);
  }, [rangeId, isZoomed]);

  const pinnedFraction =
    pinnedMs !== null && pinnedMs >= fromMs && pinnedMs <= toMs
      ? (pinnedMs - fromMs) / span
      : null;
  // When pinned, lock the crosshair and gauges to the pinned moment even as the cursor moves.
  const activeCursor = pinnedFraction !== null ? pinnedFraction : hover;
  const isPinnedActive = pinnedFraction !== null;
  const hoverColumn =
    activeCursor === null ? null : Math.min(columnCount - 1, Math.floor(activeCursor * columnCount));
  const valueAt = (b: BuiltSeries): number | null =>
    hoverColumn === null ? null : (b.series.columns[hoverColumn]?.avg ?? null);
  const hoverMs = activeCursor === null ? null : fromMs + activeCursor * span;
  // Within a column's width, so the marker can be hit on a long view.
  const hoverTest =
    hoverMs !== null &&
    testsShown.some((w) => hoverMs >= w.fromMs - span / columnCount && hoverMs <= w.toMs + span / columnCount);
  const hoverUnrecorded =
    activeCursor !== null && gaps.some((g) => activeCursor >= g.from && activeCursor < g.to);

  const toggle = (field: string) =>
    setHidden((prev) => {
      const next = new Set(prev);
      if (!next.delete(field)) next.add(field);
      return next;
    });

  const handleExportCsv = () => {
    const exportFrom = selection ? selection.fromMs : fromMs;
    const exportTo = selection ? selection.toMs : toMs;
    const slice = rows.filter((r) => r.t >= exportFrom && r.t <= exportTo);
    const memByT = new Map<number, number | undefined>();
    for (const m of memRows) {
      memByT.set(m.t, (m as VitalsRow & { memPct?: number }).memPct);
    }
    const label = selection ? 'selection' : isZoomed ? 'zoomed' : rangeId;
    downloadCsv(
      `glassshark-performance-${label}.csv`,
      [
        'Timestamp (ISO)',
        'CPU %',
        'Memory %',
        'GPU %',
        'Disk Load %',
        'Net Down (Mbps)',
        'Net Up (Mbps)',
        'Disk Read (MB/s)',
        'Disk Write (MB/s)',
        'Disk Queue',
        'CPU Temp (C)',
        'GPU Temp (C)',
      ],
      slice.map((r) => [
        new Date(r.t).toISOString(),
        r.cpuPct ?? '',
        memByT.get(r.t) !== undefined ? Number(memByT.get(r.t)!.toFixed(1)) : '',
        r.gpuPct ?? '',
        r.diskBusyPct ?? '',
        r.netInMbps ?? '',
        r.netOutMbps ?? '',
        r.diskReadMBs ?? '',
        r.diskWriteMBs ?? '',
        r.diskQueue ?? '',
        r.cpuTempC ?? '',
        r.gpuTempC ?? '',
      ])
    );
  };

  const rangeLabel = TIMELINE_RANGES.find((r) => r.id === rangeId)?.label ?? '';
  const describing =
    activeCursor !== null
      ? `${isPinnedActive ? 'Pinned · ' : ''}${formatMoment(fromMs + activeCursor * span, span)}${hoverUnrecorded ? ' · not recorded' : hoverTest ? ' · speed test running' : ''}`
      : selection
        ? `Average and peak, ${formatMoment(selection.fromMs, span)} to ${formatMoment(selection.toMs, span)}`
        : isZoomed
          ? `Zoomed window, ${formatMoment(fromMs, span)} to ${formatMoment(toMs, span)}`
          : `Latest readings, with average and peak over the last ${rangeLabel}`;

  const renderPlot = (chart: BuiltChart, sizing: string, isFirst: boolean) => (
    <div className={`flex flex-1 gap-2 ${sizing}`}>
      <div
        className="relative w-9 shrink-0 text-right text-[10px] tabular-nums text-slate-600 dark:text-slate-400"
        aria-hidden="true"
      >
        {chart.grid.map((g) => (
          <span
            key={g.value}
            className="absolute right-0 leading-none"
            style={{
              top: `${(1 - g.at) * 100}%`,
              // The outermost labels stay inside the chart's own height.
              transform: `translateY(${g.at > 0.97 ? 0 : g.at === 0 ? -100 : -50}%)`,
            }}
          >
            {chart.def.axisFormat(g.value)}
          </span>
        ))}
      </div>
      <div
        ref={isFirst ? trackRef : undefined}
        data-plot
        className="relative min-w-0 flex-1 cursor-crosshair overflow-hidden rounded-md border border-slate-400/70 bg-white dark:border-white/20 dark:bg-[#05080f]"
      >
        <PlotMarks chart={chart} gaps={gaps} hidden={hidden} tickFractions={tickFractions} isDark={isDark} />
        {chart.def.id === 'network' &&
          testsShown.map((w) => {
            const from = Math.max(0, (w.fromMs - fromMs) / span);
            const to = Math.min(1, (w.toMs - fromMs) / span);
            return (
              <div
                key={w.id}
                className="absolute inset-y-0 min-w-[3px] bg-slate-500/35 dark:bg-slate-300/35"
                style={{ left: `${from * 100}%`, width: `${(to - from) * 100}%` }}
                aria-hidden="true"
              />
            );
          })}
        {chart.offChart.map((o) => (
          <button
            key={o.at}
            type="button"
            onClick={() => setZoom((z) => ({ ...z, [chart.def.id]: 'full' }))}
            title="Off the top of this range. Click to show the full range."
            className="absolute top-0.5 z-10 whitespace-nowrap rounded bg-white/90 px-1 text-[10px] font-medium leading-4 tabular-nums text-slate-700 shadow-xs ring-1 ring-slate-300/70 hover:text-sky-700 dark:bg-slate-900/90 dark:text-slate-200 dark:ring-white/15 dark:hover:text-sky-300"
            style={{
              left: `${o.at * 100}%`,
              // Beside the line, never over the point where it leaves.
              transform: o.at > 0.85 ? 'translateX(calc(-100% - 5px))' : 'translateX(5px)',
            }}
          >
            ↑ {chart.def.format(o.peak)}
            {o.duringTest ? ' speed test' : ''}
          </button>
        ))}
        {!chart.hasData && anyData && (
          <div className="absolute inset-0 flex items-center justify-center px-4 text-center text-[11px] text-slate-500 dark:text-slate-400">
            {chart.def.emptyNote}
          </div>
        )}
        {band && (
          <div
            className="absolute inset-y-0 border-x border-sky-500/60 bg-sky-500/10"
            style={{ left: `${band.from * 100}%`, width: `${(band.to - band.from) * 100}%` }}
            aria-hidden="true"
          />
        )}
        {activeCursor !== null && (
          <>
            <div
              className="absolute inset-y-0 w-px"
              style={{
                left: `${activeCursor * 100}%`,
                background: isPinnedActive ? '#0284c7' : tokens.graphColors.crosshair,
              }}
              aria-hidden="true"
            />
            {chart.built.map((b) => {
              const v = valueAt(b);
              if (v === null || b.def.figureOnly || hidden.has(b.def.field)) return null;
              return (
                <span
                  key={b.def.field}
                  className="absolute h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-white dark:ring-[#0B0F17]"
                  style={{
                    left: `${activeCursor * 100}%`,
                    top: `${100 - Math.min(100, Math.max(0, (v / chart.top) * 100))}%`,
                    background: b.color,
                  }}
                  aria-hidden="true"
                />
              );
            })}
          </>
        )}
      </div>
    </div>
  );

  const renderAxis = () => (
    <div className="flex gap-2" aria-hidden="true">
      <div className="w-9 shrink-0" />
      <div className="relative h-4 min-w-0 flex-1 text-[10px] tabular-nums text-slate-600 dark:text-slate-400">
        {ticks
          // A label centred this close to an edge would hang off the chart.
          .filter((t) => t.at > 0.03 && t.at < 0.97)
          .map((t) => (
            <span key={t.t} className="absolute top-1 -translate-x-1/2 whitespace-nowrap leading-none" style={{ left: `${t.at * 100}%` }}>
              {formatTick(t.t, span)}
            </span>
          ))}
      </div>
    </div>
  );

  const [load, ...details] = charts;

  // Scan visible charts for real physical saturation thresholds (no fake verdicts —
  // strictly measured peak moments linked to their plain-English physical consequences).
  const notableMoments = useMemo<NotableMoment[]>(() => {
    if (!anyData) return [];
    const seriesByField = new Map<string, BuiltSeries>();
    for (const c of charts) {
      for (const b of c.built) {
        seriesByField.set(b.def.field, b);
      }
    }
    const found: NotableMoment[] = [];
    for (const rule of SATURATION_RULES) {
      const b = seriesByField.get(rule.field);
      if (!b) continue;
      let peakVal = -Infinity;
      let peakCol = -1;
      for (let i = 0; i < b.series.columns.length; i++) {
        const col = b.series.columns[i];
        if (!col) continue;
        const v = col.max ?? col.avg;
        if (v !== null && v !== undefined && v >= rule.threshold && v > peakVal) {
          peakVal = v;
          peakCol = i;
        }
      }
      if (peakCol >= 0) {
        const fraction = Math.min(0.999, Math.max(0.001, (peakCol + 0.5) / columnCount));
        found.push({
          id: rule.field,
          label: rule.label,
          reading: rule.format(peakVal),
          timeMs: fromMs + fraction * span,
          fraction,
          color: b.color,
          consequence: rule.consequence,
        });
      }
    }
    return found.slice(0, 4);
  }, [anyData, charts, columnCount, fromMs, span]);

  const activeNotable = notableMoments.find((m) => m.id === activeNotableId) ?? null;

  return (
    <section className={`flex h-full flex-col rounded-xl border p-4 sm:p-5 ${tokens.surface}`}>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <h3 className="text-sm font-semibold">Recorded History</h3>
        <div className="flex flex-wrap items-center gap-2">
          <div className={`flex items-center gap-0.5 rounded-lg ${tokens.segmentedBg} p-0.5`} role="group" aria-label="How far back to show">
            {TIMELINE_RANGES.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => onRangeChange(r.id)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  !isZoomed && r.id === rangeId
                    ? `${tokens.segmentedActive} text-slate-900 dark:text-white`
                    : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-100'
                }`}
                aria-pressed={!isZoomed && r.id === rangeId}
              >
                {r.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={!anyData}
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors disabled:opacity-40 ${CONTROL}`}
            title={selection ? 'Export selected window to CSV' : 'Export visible range to CSV'}
          >
            <Download className="h-3 w-3" />
            CSV
          </button>
        </div>
      </div>

      <div className="mt-1.5 flex flex-wrap min-h-[26px] items-center gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-slate-400" aria-live="off">
        <span
          className={
            isPinnedActive
              ? 'inline-flex items-center rounded-full border border-amber-400/70 bg-amber-100/90 px-2.5 py-0.5 text-[11px] font-semibold leading-tight text-amber-900 dark:border-amber-400/40 dark:bg-amber-400/15 dark:text-amber-200'
              : activeCursor !== null || selection || isZoomed
                ? 'font-medium text-slate-700 dark:text-slate-200'
                : ''
          }
        >
          {describing}
        </span>
        {isPinnedActive && (
          <button
            type="button"
            onClick={() => {
              setPinnedMs(null);
              setActiveNotableId(null);
            }}
            className="inline-flex items-center rounded-full border border-amber-400/70 bg-white px-2.5 py-0.5 text-[11px] font-semibold leading-tight text-amber-800 transition-colors hover:bg-amber-100 dark:border-amber-400/40 dark:bg-white/[0.06] dark:text-amber-200 dark:hover:bg-amber-400/20"
          >
            Unpin
          </button>
        )}
        {selection && hover === null && (
          <>
            {onZoomToWindow && (
              <button
                type="button"
                onClick={() => onZoomToWindow(selection)}
                className="inline-flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/10 px-1.5 py-0.5 text-[11px] font-medium leading-tight text-sky-700 hover:bg-sky-500/20 dark:text-sky-300"
              >
                <ZoomIn className="h-3 w-3" />
                Zoom to selection
              </button>
            )}
            <button
              type="button"
              onClick={() => onSelectWindow(null)}
              className="underline decoration-dotted underline-offset-2 hover:text-slate-700 dark:hover:text-slate-200"
            >
              clear
            </button>
          </>
        )}
        {isZoomed && onResetZoom && (
          <button
            type="button"
            onClick={onResetZoom}
            className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-100 dark:border-white/20 dark:bg-white/[0.06] dark:text-slate-200 dark:hover:bg-white/15"
          >
            Back to {rangeLabel}
          </button>
        )}
        {loading && !anyData && <span>Reading…</span>}
      </div>

      {error && (
        <div className="mt-3 flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-700 dark:text-amber-300">
          <AlertCircle className="mt-[1px] h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {!error && !loading && !anyData && (
        <div className="mt-3 flex items-start gap-2 rounded-md border border-sky-500/30 bg-sky-500/[0.07] px-3 py-2 text-[11px] text-slate-600 dark:text-slate-300">
          <Clock className="mt-[1px] h-3.5 w-3.5 shrink-0 opacity-70" aria-hidden="true" />
          <span>
            {coverageFromMs === null
              ? 'Nothing recorded yet. GlassShark keeps a rolling history while it runs, so this fills in from now on.'
              : `Nothing recorded in this window. History starts ${new Date(coverageFromMs).toLocaleString()}.`}
          </span>
        </div>
      )}

      {/* Measured-threshold Notable Moments strip with plain-English physical consequences */}
      {anyData && (
        <div className="mt-2.5 rounded-lg border border-slate-200/90 bg-slate-50/75 px-3 py-2 text-[11px] dark:border-white/10 dark:bg-white/[0.03]">
          {notableMoments.length === 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <div className="flex items-center gap-1.5 text-slate-600 dark:text-slate-400">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <span>All recorded vitals stayed within normal headroom in this window.</span>
              </div>
              <span className="font-medium text-sky-600 dark:text-sky-400">
                Hover to inspect · Click to pin · Drag to zoom
              </span>
            </div>
          ) : (
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-semibold text-slate-700 dark:text-slate-200">
                    Notable peaks:
                  </span>
                  {notableMoments.map((m) => {
                    const isActive = activeNotableId === m.id && pinnedFraction !== null;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => {
                          if (isActive) {
                            setActiveNotableId(null);
                            setPinnedMs(null);
                          } else {
                            setActiveNotableId(m.id);
                            setPinnedMs(m.timeMs);
                            onSelectWindow(null);
                          }
                        }}
                        className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium tabular-nums transition-colors ${
                          isActive
                            ? 'border-sky-500 bg-sky-500/15 text-sky-800 dark:text-sky-200'
                            : 'border-slate-300/80 bg-white text-slate-700 hover:border-sky-400/70 hover:text-sky-700 dark:border-white/15 dark:bg-white/[0.06] dark:text-slate-200 dark:hover:border-sky-400/60'
                        }`}
                        title="Click to pin the timeline at this peak and see what it means"
                      >
                        <span
                          className="h-2 w-2 rounded-full shrink-0"
                          style={{ background: m.color }}
                          aria-hidden="true"
                        />
                        <span>
                          {m.label} {m.reading}
                        </span>
                        <span className="text-slate-500 dark:text-slate-400">
                          · {formatTick(m.timeMs, span)}
                        </span>
                      </button>
                    );
                  })}
                </div>
                <span className="font-medium text-sky-600 dark:text-sky-400">
                  Hover to inspect · Click to pin · Drag to zoom
                </span>
              </div>
              {activeNotable && (
                <div className="flex items-start gap-1.5 border-t border-slate-200/80 pt-1.5 text-slate-600 dark:border-white/10 dark:text-slate-300">
                  <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-500" />
                  <span>
                    <strong className="font-semibold text-slate-800 dark:text-slate-100">
                      {activeNotable.label} hit {activeNotable.reading}
                    </strong>{' '}
                    ({formatMoment(activeNotable.timeMs, span)}) — {activeNotable.consequence}
                  </span>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      <div
        className="mt-3 flex min-h-0 flex-1 select-none flex-col gap-2.5 rounded outline-none focus-visible:ring-2 focus-visible:ring-sky-500/50"
        tabIndex={0}
        role="group"
        aria-label="Recorded history charts. Left and right arrows read each moment; Escape stops."
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.preventDefault();
            const by = (e.key === 'ArrowLeft' ? -1 : 1) / columnCount;
            setHover((h) => Math.min(1, Math.max(0, (h ?? 1) + by)));
          } else if (e.key === 'Escape') {
            setHover(null);
            setPinnedMs(null);
            setActiveNotableId(null);
          }
        }}
        onBlur={() => setHover(null)}
        onPointerLeave={() => {
          if (!drag) setHover(null);
        }}
        onPointerDown={(e) => {
          const el = e.target as HTMLElement;
          if (e.button !== 0 || el.closest('button') || !el.closest('[data-plot]')) return;
          const at = fractionAt(e.clientX);
          e.currentTarget.setPointerCapture(e.pointerId);
          setDrag({ from: at, to: at });
        }}
        onPointerMove={(e) => {
          // Only over a graph: a legend whose figures changed as the pointer
          // crossed it could not be read or clicked in peace.
          if (!drag && !(e.target as HTMLElement).closest('[data-plot]')) {
            setHover(null);
            return;
          }
          const at = fractionAt(e.clientX);
          setHover(at);
          if (drag) setDrag({ from: drag.from, to: at });
        }}
        onPointerUp={(e) => {
          if (!drag) return;
          e.currentTarget.releasePointerCapture(e.pointerId);
          commitDrag({ from: drag.from, to: fractionAt(e.clientX) });
        }}
        onPointerCancel={() => setDrag(null)}
      >
        <div className={`${PANEL} grow-[2.2]`} role="group" aria-label={load.def.label}>
          <div className="mb-2 flex flex-wrap items-baseline gap-x-2 pl-11 text-xs">
            <span className="text-[13px] font-semibold text-slate-800 dark:text-slate-100">{load.def.label}</span>
            <span className="text-[11px] text-slate-600 dark:text-slate-400">{load.def.hint}</span>
          </div>
          {/* The four headline figures double as the big chart's legend, with the 30s countdown gauge aligned to the left of CPU. */}
          <div className="mb-2.5 flex items-stretch gap-2">
            <div className="flex w-9 shrink-0 items-stretch justify-end">
              {!isZoomed && refreshMs > 0 && (
                <button
                  type="button"
                  onClick={() => onRefreshNow?.()}
                  className="group flex h-full items-center gap-1.5 rounded text-slate-500 transition-colors hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-100"
                  title={`Next reading in ${remainingSec}s — click to refresh now`}
                  aria-label={`Next reading in ${remainingSec} seconds. Click to refresh now.`}
                >
                  <span className="text-[10px] font-medium tabular-nums leading-none">
                    {loading ? '…' : `${remainingSec}s`}
                  </span>
                  <span
                    className="flex h-full w-[3px] flex-col justify-end overflow-hidden rounded-full bg-slate-300 dark:bg-white/10"
                    aria-hidden="true"
                  >
                    <span
                      className={`w-full rounded-full bg-slate-500 dark:bg-slate-400 ${
                        isInstantRefill ? 'transition-none' : 'transition-[height] duration-700 ease-linear'
                      }`}
                      style={{ height: `${Math.round(remainingFrac * 100)}%` }}
                    />
                  </span>
                </button>
              )}
            </div>
            <div className="grid min-w-0 flex-1 grid-cols-2 gap-2 sm:grid-cols-4">
            {load.built.map((b) => {
              const off = hidden.has(b.def.field);
              const main = activeCursor !== null ? valueAt(b) : latest[b.def.field];
              const formattedMain =
                main === null ? '—' : b.def.format?.(main) ?? load.def.format(main);
              const name =
                b.def.field === 'memPct' && installedGB ? `Memory of ${Math.round(installedGB)} GB` : b.def.name;
              return (
                <button
                  key={b.def.field}
                  type="button"
                  onClick={() => toggle(b.def.field)}
                  aria-pressed={!off}
                  title={b.stats ? `${off ? 'Show' : 'Hide'} ${b.def.name} on the chart` : b.def.absent}
                  className={`@container flex min-w-0 flex-col items-center rounded-lg border px-1.5 py-2 transition-opacity ${off ? 'opacity-45' : ''}`}
                  style={{
                    background: cardTint(b.color, isDark ? 15 : 10, isDark),
                    borderColor: cardTint(b.color, isDark ? 45 : 38, isDark),
                  }}
                >
                  <span className="flex max-w-full items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-slate-50">
                    <span className="h-[3px] w-3.5 shrink-0 rounded-full" style={{ background: b.color }} aria-hidden="true" />
                    <span className="truncate">{name}</span>
                  </span>
                  <LoadDial
                    value={off ? null : main}
                    formatted={formattedMain}
                    stats={off ? null : b.stats}
                    sublabel={activeCursor !== null ? (isPinnedActive ? 'pinned' : 'at pointer') : undefined}
                    color={b.color}
                    isDark={isDark}
                  />
                  {b.stats ? (
                    // One line where it fits, otherwise two; never cut short, since "43%" cut to "4" still reads as a figure.
                    <span className="-mt-1.5 flex flex-col items-start gap-y-0.5 whitespace-nowrap text-xs tabular-nums text-slate-600 @[146px]:flex-row @[146px]:items-center @[146px]:gap-x-[5px] dark:text-slate-300">
                      <span className="inline-flex items-center gap-1">
                        <span className="h-[7px] w-[7px] rounded-full border-[1.4px] border-slate-800 dark:border-slate-200" aria-hidden="true" />
                        avg <span className="font-semibold text-slate-900 dark:text-slate-50">{pct(b.stats.avg)}</span>
                      </span>
                      <span className="hidden @[146px]:inline" aria-hidden="true">–</span>
                      <span className="inline-flex items-center gap-1">
                        <span className="h-2.5 w-[2px] rounded-full bg-slate-800 dark:bg-slate-200" aria-hidden="true" />
                        peak <span className="font-semibold text-slate-900 dark:text-slate-50">{pct(b.stats.peak)}</span>
                      </span>
                    </span>
                  ) : (
                    <span className="-mt-1.5 text-xs text-slate-600 dark:text-slate-300">no readings here</span>
                  )}
                </button>
              );
            })}
            </div>
          </div>
          {renderPlot(load, 'min-h-[230px]', true)}
          {renderAxis()}
        </div>

        {details.map((chart) => (
          <div
            key={chart.def.id}
            className={`${PANEL} ${chart.def.zoomable ? 'grow-[1.3]' : 'grow-[0.7]'}`}
            role="group"
            aria-label={chart.def.label}
          >
            <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 pl-11 text-xs">
              <span className="flex items-baseline gap-2">
                <span className="text-[13px] font-semibold text-slate-800 dark:text-slate-100">{chart.def.label}</span>
                <span className="text-[11px] text-slate-600 dark:text-slate-400">{chart.def.hint}</span>
                {chart.def.zoomable && chart.hasData && (
                  <span className="inline-flex items-center gap-1 text-[11px]">
                    {(
                      [
                        ['−', 'Zoom out, to show higher values', chart.canZoomOut, 1],
                        ['+', 'Zoom in, to show smaller values', chart.canZoomIn, -1],
                      ] as const
                    ).map(([sign, label, can, by]) => (
                      <button
                        key={sign}
                        type="button"
                        disabled={!can}
                        aria-label={`${chart.def.label}: ${label}`}
                        title={label}
                        onClick={() =>
                          setZoom((z) => {
                            const now = z[chart.def.id] ?? 0;
                            return { ...z, [chart.def.id]: (now === 'full' ? chart.fullSteps : now) + by };
                          })
                        }
                        className={`h-[18px] w-[18px] rounded border leading-none disabled:opacity-40 ${CONTROL}`}
                      >
                        {sign}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() =>
                        setZoom((z) => ({ ...z, [chart.def.id]: (z[chart.def.id] ?? 0) === 0 ? 'full' : 0 }))
                      }
                      className={`h-[18px] rounded border px-1.5 leading-none ${CONTROL}`}
                    >
                      {(zoom[chart.def.id] ?? 0) === 0 ? 'Show full range' : 'Back to normal range'}
                    </button>
                  </span>
                )}
              </span>
              <span className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
                {chart.built.map((b) => {
                  const main = activeCursor !== null ? valueAt(b) : latest[b.def.field];
                  const f = b.def.format ?? chart.def.format;
                  const body = (
                    <>
                      {!b.def.figureOnly && (
                        <span className="h-0.5 w-3 shrink-0 self-center rounded-full" style={{ background: b.color }} aria-hidden="true" />
                      )}
                      <span className="text-slate-600 dark:text-slate-400">{b.def.name}</span>
                      <span className="text-xs font-semibold tabular-nums text-slate-800 dark:text-slate-100">
                        {main === null ? '—' : f(main)}
                      </span>
                      {b.stats && (
                        <span className="tabular-nums text-slate-600 dark:text-slate-400">
                          avg {f(b.stats.avg)}, peak {f(b.stats.peak)}
                        </span>
                      )}
                    </>
                  );
                  const cls = 'inline-flex items-baseline gap-1.5 text-[11px]';
                  return b.def.figureOnly ? (
                    <span key={b.def.field} className={cls} title={b.def.absent}>
                      {body}
                    </span>
                  ) : (
                    <button
                      key={b.def.field}
                      type="button"
                      onClick={() => toggle(b.def.field)}
                      aria-pressed={!hidden.has(b.def.field)}
                      title={b.stats ? `${hidden.has(b.def.field) ? 'Show' : 'Hide'} ${b.def.name}` : b.def.absent}
                      className={`${cls} ${hidden.has(b.def.field) ? 'opacity-45' : ''}`}
                    >
                      {body}
                    </button>
                  );
                })}
              </span>
            </div>
            {renderPlot(chart, chart.def.zoomable ? 'min-h-[118px]' : 'min-h-[76px]', false)}
            {renderAxis()}
          </div>
        ))}
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 pl-[55px] text-[11px] text-slate-600 dark:text-slate-400">
        <span>Lines show interval averages; peaks mark the highest spike.</span>
        {gaps.length > 0 && anyData && (
          <span className="inline-flex items-center gap-1.5">
            <span
              className="inline-block h-3 w-4 rounded-sm border border-slate-400/40"
              style={{
                backgroundImage:
                  'repeating-linear-gradient(45deg, rgba(148,163,184,0.6) 0 1px, transparent 1px 4px)',
              }}
              aria-hidden="true"
            />
            Not recorded (app closed or PC asleep)
          </span>
        )}
        {testsShown.length > 0 && (
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-3 w-1 bg-slate-500/50 dark:bg-slate-300/50" aria-hidden="true" />
            Speed test
          </span>
        )}
        {charts.some((c) => c.offChart.length > 0) && <span>↑ Above chart scale (click to expand)</span>}
      </div>
    </section>
  );
};
