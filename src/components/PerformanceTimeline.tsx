import React, { useMemo, useRef, useState } from 'react';
import { AlertCircle, Clock } from 'lucide-react';
import type { ThemeTokens } from '../types/theme';
import type { VitalsRow, VitalsTier } from '../types/desktop';
import { buildLaneSeries, gapRuns, laneGeometry, laneScaleTop } from './vitalsSeries';

/**
 * This machine's recorded vitals, as stacked lanes over one shared time axis.
 *
 * The point of stacking them rather than giving each its own chart is that the
 * answer is usually in the alignment: network dropping at the same moment the
 * disk pegged says something neither lane says alone.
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

interface LaneDef {
  id: string;
  label: string;
  /** Fields drawn in this lane, in draw order. */
  series: { field: string; name: string; color: string }[];
  unit: string;
  /** A natural ceiling, where one exists. Percentages have one; megabits do not. */
  fixedMax?: number;
  minimumTop?: number;
  /** Shown when the lane is empty, to say why rather than just look broken. */
  emptyNote: string;
  format: (v: number) => string;
}

const pct = (v: number) => `${Math.round(v)}%`;
const oneDp = (v: number) => (v >= 100 ? Math.round(v).toString() : v.toFixed(1));

export const PERFORMANCE_LANES: LaneDef[] = [
  {
    id: 'network',
    label: 'Network',
    unit: 'Mbps',
    minimumTop: 5,
    series: [
      { field: 'netInMbps', name: 'Down', color: '#38bdf8' },
      { field: 'netOutMbps', name: 'Up', color: '#a78bfa' },
    ],
    emptyNote: 'No traffic recorded in this window.',
    format: (v) => `${oneDp(v)} Mbps`,
  },
  {
    id: 'cpu',
    label: 'CPU',
    unit: '%',
    fixedMax: 100,
    series: [{ field: 'cpuPct', name: 'Total', color: '#34d399' }],
    emptyNote: 'Not recorded in this window.',
    format: pct,
  },
  {
    id: 'memory',
    label: 'Memory',
    unit: 'GB',
    minimumTop: 4,
    series: [
      { field: 'ramUsedGB', name: 'In use', color: '#fbbf24' },
      { field: 'swapUsedGB', name: 'Swap', color: '#fb923c' },
    ],
    emptyNote: 'Not recorded in this window.',
    format: (v) => `${oneDp(v)} GB`,
  },
  {
    id: 'disk',
    label: 'Disk',
    unit: 'MB/s',
    minimumTop: 5,
    series: [
      { field: 'diskReadMBs', name: 'Read', color: '#60a5fa' },
      { field: 'diskWriteMBs', name: 'Write', color: '#f472b6' },
    ],
    emptyNote: 'Not recorded in this window.',
    format: (v) => `${oneDp(v)} MB/s`,
  },
  {
    id: 'gpu',
    label: 'GPU',
    unit: '%',
    fixedMax: 100,
    series: [{ field: 'gpuPct', name: 'Utilisation', color: '#4ade80' }],
    emptyNote: 'GlassShark reads GPU load from nvidia-smi, so there is nothing here without an NVIDIA card.',
    format: pct,
  },
  {
    id: 'temps',
    label: 'Temperature',
    unit: '°C',
    minimumTop: 60,
    series: [
      { field: 'cpuTempC', name: 'CPU', color: '#f87171' },
      { field: 'gpuTempC', name: 'GPU', color: '#fb7185' },
    ],
    emptyNote:
      'Windows publishes no CPU temperature without a kernel driver. GPU temperature needs an NVIDIA card; CPU temperature needs LibreHardwareMonitor running.',
    format: (v) => `${Math.round(v)}°C`,
  },
];

const LANE_HEIGHT = 46;
const AXIS_COLUMNS = 360;

function formatAxisTime(ms: number, spanMs: number): string {
  const d = new Date(ms);
  if (spanMs <= 24 * 3600 * 1000) {
    return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  }
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** Six evenly spaced ticks, which reads well at every range we offer. */
function axisTicks(fromMs: number, toMs: number): { at: number; label: string }[] {
  const span = toMs - fromMs;
  if (span <= 0) return [];
  const count = 6;
  return Array.from({ length: count }, (_, i) => {
    const frac = i / (count - 1);
    return { at: frac, label: formatAxisTime(fromMs + frac * span, span) };
  });
}

interface PerformanceTimelineProps {
  rows: VitalsRow[];
  fromMs: number;
  toMs: number;
  tier: VitalsTier | null;
  tokens: ThemeTokens;
  loading: boolean;
  error: string | null;
  coverageFromMs: number | null;
  /** Notified when the reader drags out a window on the axis. */
  onSelectWindow?: (range: { fromMs: number; toMs: number } | null) => void;
  selection: { fromMs: number; toMs: number } | null;
}

export const PerformanceTimeline: React.FC<PerformanceTimelineProps> = ({
  rows,
  fromMs,
  toMs,
  tier,
  tokens,
  loading,
  error,
  coverageFromMs,
  onSelectWindow,
  selection,
}) => {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);

  const lanes = useMemo(
    () =>
      PERFORMANCE_LANES.map((lane) => {
        const built = lane.series.map((s) => ({
          ...s,
          series: buildLaneSeries(rows, s.field, fromMs, toMs, AXIS_COLUMNS, {
            // Coarse rows carry the peak within each minute. Using it is what
            // keeps a brief spike visible in a 30-day view instead of being
            // flattened into the minute's average.
            maxField: tier === 'coarse' ? `${s.field}Max` : undefined,
          }),
        }));
        // One scale per lane, taken across everything drawn in it, so two
        // series in the same lane stay comparable to each other.
        const highest = built.reduce<number | null>(
          (acc, b) => (b.series.hi === null ? acc : acc === null ? b.series.hi : Math.max(acc, b.series.hi)),
          null
        );
        const top = laneScaleTop(
          { columns: [], lo: null, hi: highest, filled: 0 },
          { fixedMax: lane.fixedMax, minimumTop: lane.minimumTop }
        );
        return {
          lane,
          top,
          built: built.map((b) => ({
            ...b,
            geometry: laneGeometry(b.series, { width: 1000, height: LANE_HEIGHT, top }),
            gaps: gapRuns(b.series),
          })),
          hasData: built.some((b) => b.series.filled > 0),
        };
      }),
    [rows, fromMs, toMs, tier]
  );

  const ticks = useMemo(() => axisTicks(fromMs, toMs), [fromMs, toMs]);
  const anyData = lanes.some((l) => l.hasData);

  /**
   * Where a pointer sits, as a fraction of the plotted area.
   *
   * Measured against the chart column rather than the whole row: the row also
   * carries the lane labels and the legend, so measuring the row would put
   * every selected time earlier than the axis underneath says it is.
   */
  const fractionFromEvent = (clientX: number): number => {
    const el = trackRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  };

  const commitDrag = (next: { from: number; to: number } | null) => {
    if (!next || !onSelectWindow) {
      setDrag(null);
      return;
    }
    const lo = Math.min(next.from, next.to);
    const hi = Math.max(next.from, next.to);
    setDrag(null);
    // A click rather than a drag clears the selection instead of choosing a
    // window of nearly zero length, which no reading could be made from.
    if (hi - lo < 0.01) {
      onSelectWindow(null);
      return;
    }
    const span = toMs - fromMs;
    onSelectWindow({ fromMs: fromMs + lo * span, toMs: fromMs + hi * span });
  };

  const selectionFraction = useMemo(() => {
    if (drag) return { from: Math.min(drag.from, drag.to), to: Math.max(drag.from, drag.to) };
    if (!selection) return null;
    const span = toMs - fromMs;
    if (span <= 0) return null;
    return {
      from: Math.min(1, Math.max(0, (selection.fromMs - fromMs) / span)),
      to: Math.min(1, Math.max(0, (selection.toMs - fromMs) / span)),
    };
  }, [drag, selection, fromMs, toMs]);

  return (
    <div className={`rounded-xl border ${tokens.border} ${tokens.surface} p-4`}>
      <div className="mb-3 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-100">
            Recorded history
          </h3>
          <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
            {tier === 'coarse'
              ? 'One point a minute, showing the average and the peak within it.'
              : 'One point every 10 seconds.'}{' '}
            Drag across a lane to choose a window.
          </p>
        </div>
        {loading && (
          <span className="shrink-0 text-[11px] text-slate-400 dark:text-slate-500">Reading…</span>
        )}
      </div>

      {error && (
        <div className="mb-3 flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-700 dark:text-amber-300">
          <AlertCircle className="mt-[1px] h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {!error && !anyData && (
        <div className="mb-3 flex items-start gap-2 rounded-md border border-sky-500/30 bg-sky-500/[0.07] px-3 py-2 text-[11px] text-slate-600 dark:text-slate-300">
          <Clock className="mt-[1px] h-3.5 w-3.5 shrink-0 opacity-70" aria-hidden="true" />
          <span>
            {coverageFromMs === null
              ? 'Nothing recorded yet. GlassShark keeps a rolling history while it runs, so this fills in from now on.'
              : `Nothing recorded in this window. History starts ${new Date(coverageFromMs).toLocaleString()}.`}
          </span>
        </div>
      )}

      <div
        className="relative select-none"
        onPointerDown={(e) => {
          if (!onSelectWindow || e.button !== 0) return;
          const at = fractionFromEvent(e.clientX);
          (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
          setDrag({ from: at, to: at });
        }}
        onPointerMove={(e) => {
          if (!drag) return;
          setDrag({ from: drag.from, to: fractionFromEvent(e.clientX) });
        }}
        onPointerUp={(e) => {
          if (!drag) return;
          (e.currentTarget as HTMLDivElement).releasePointerCapture(e.pointerId);
          commitDrag({ from: drag.from, to: fractionFromEvent(e.clientX) });
        }}
        onPointerCancel={() => setDrag(null)}
      >
        {/*
          One overlay laid out with the same three columns as a lane row, so
          its middle column is exactly the plotted area. It is both what the
          selection is drawn in and what the pointer is measured against,
          which is the only way the band and the axis can agree.
        */}
        <div className="pointer-events-none absolute inset-0 z-10 flex items-stretch gap-2">
          <div className="w-20 shrink-0" />
          <div ref={trackRef} className="relative min-w-0 flex-1">
            {selectionFraction && (
              <div
                className="absolute inset-y-0 border-x border-sky-400/70 bg-sky-400/10"
                style={{
                  left: `${selectionFraction.from * 100}%`,
                  width: `${Math.max(0, selectionFraction.to - selectionFraction.from) * 100}%`,
                }}
                aria-hidden="true"
              />
            )}
          </div>
          <div className="hidden w-24 shrink-0 sm:block" />
        </div>

        <div className="space-y-1.5">
          {lanes.map(({ lane, top, built, hasData }) => (
            <div key={lane.id} className="flex items-stretch gap-2">
              <div className="w-20 shrink-0 pt-0.5">
                <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                  {lane.label}
                </div>
                <div className="text-[10px] tabular-nums text-slate-400 dark:text-slate-500">
                  {hasData ? `0–${lane.format(top)}` : '—'}
                </div>
              </div>

              <div
                className={`relative min-w-0 flex-1 overflow-hidden rounded ${tokens.surfaceSubtle}`}
                style={{ height: LANE_HEIGHT }}
              >
                {hasData ? (
                  <>
                    {/* Hatched where nothing was recorded, so "we were not  */}
                    {/* watching" never looks the same as "it was quiet".    */}
                    {built[0].gaps.map((g, i) => (
                      <div
                        key={`gap-${i}`}
                        className="absolute inset-y-0 bg-slate-500/[0.07]"
                        style={{
                          left: `${g.from * 100}%`,
                          width: `${(g.to - g.from) * 100}%`,
                          backgroundImage:
                            'repeating-linear-gradient(45deg, rgba(148,163,184,0.16) 0 4px, transparent 4px 8px)',
                        }}
                        aria-hidden="true"
                      />
                    ))}
                    <svg
                      className="absolute inset-0 h-full w-full"
                      viewBox={`0 0 1000 ${LANE_HEIGHT}`}
                      preserveAspectRatio="none"
                      role="img"
                      aria-label={`${lane.label} over time`}
                    >
                      {built.map((b) => (
                        <g key={b.field}>
                          {b.geometry.areas.map((d, i) => (
                            <path key={`a-${i}`} d={d} fill={b.color} fillOpacity={0.16} />
                          ))}
                          {b.geometry.lines.map((d, i) => (
                            <path
                              key={`l-${i}`}
                              d={d}
                              fill="none"
                              stroke={b.color}
                              strokeWidth={1.25}
                              vectorEffect="non-scaling-stroke"
                            />
                          ))}
                        </g>
                      ))}
                    </svg>
                  </>
                ) : (
                  <div className="flex h-full items-center px-2">
                    <span className="truncate text-[10px] text-slate-400 dark:text-slate-500">
                      {lane.emptyNote}
                    </span>
                  </div>
                )}
              </div>

              <div className="hidden w-24 shrink-0 flex-col justify-center gap-0.5 sm:flex">
                {lane.series.map((s) => (
                  <div key={s.field} className="flex items-center gap-1.5">
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full"
                      style={{ background: s.color }}
                      aria-hidden="true"
                    />
                    <span className="truncate text-[10px] text-slate-500 dark:text-slate-400">
                      {s.name}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>

        <div className="mt-1.5 flex items-stretch gap-2">
          <div className="w-20 shrink-0" />
          <div className="relative min-w-0 flex-1">
            {ticks.map((tick, i) => (
              <span
                key={i}
                className="absolute top-0 -translate-x-1/2 whitespace-nowrap text-[10px] tabular-nums text-slate-400 dark:text-slate-500"
                style={{
                  left: `${tick.at * 100}%`,
                  // The outermost labels would otherwise hang off the track.
                  transform: i === 0 ? 'none' : i === ticks.length - 1 ? 'translateX(-100%)' : undefined,
                }}
              >
                {tick.label}
              </span>
            ))}
          </div>
          <div className="hidden w-24 shrink-0 sm:block" />
        </div>
      </div>
    </div>
  );
};
