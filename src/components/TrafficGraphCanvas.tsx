import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  NetworkApp,
  SecurityAlert,
  TimeRange,
  TrafficChannel,
  TrafficEventMarker,
  TrafficPoint,
} from '../types/network';
import { ThemeTokens } from '../types/theme';
import { formatSpeed, formatTime, useSpeedUnit } from '../utils/format';
import { accumulateWindowBytes, resolveRibbonSeries } from './trafficRibbonSeries';

export type GraphDisplayMode = 'stacked' | 'dual';

interface TrafficGraphCanvasProps {
  history: TrafficPoint[];
  apps: NetworkApp[];
  alerts?: SecurityAlert[];
  timeRange: TimeRange;
  channel: TrafficChannel;
  displayMode: GraphDisplayMode;
  focusedAppId: string | null;
  tokens: ThemeTokens;
  height?: number;
  fillHeight?: boolean;
  /**
   * Freeze the scrolling time window. The series itself is already frozen
   * upstream when paused, so without this the window keeps advancing over
   * stationary data and the graph still appears to scroll.
   */
  isPaused?: boolean;
  selectedMarkerId?: string | null;
  onSelectApp: (appId: string) => void;
  onSelectAlertMarker?: (marker: TrafficEventMarker) => void;
}

interface DisplayPoint {
  timestamp: number;
  inBps: number;
  outBps: number;
  totalInBps: number;
  totalOutBps: number;
  perAppTotal: Record<string, number>;
  topApps: { id: string; name: string; bps: number; suspicious: boolean; color: string }[];
  markers: TrafficEventMarker[];
}

const RANGE_SECONDS: Record<TimeRange, number> = {
  '5m': 300,
  '15m': 900,
  '1h': 3600,
  '24h': 86400,
};

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return `rgba(56, 189, 248, ${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function compactMarkerLabel(marker: TrafficEventMarker): string {
  const t = marker.title.toLowerCase();
  if (t.includes('malicious') || t.includes('c2') || t.includes('4444')) return 'C2 Alert';
  if (t.includes('exfil') || t.includes('upload burst') || t.includes('powershell')) return 'Exfil Spike';
  if (t.includes('port scan') || t.includes('syn')) return 'Port Scan';
  if (t.includes('stratum') || t.includes('mining')) return 'Crypto Miner';
  if (t.includes('lan') || t.includes('iot') || t.includes('192.168.')) return 'New LAN';
  if (t.includes('first') || t.includes('unsigned')) return 'First Access';
  if (t.includes('dns')) return 'DNS Change';
  if (t.includes('block') || t.includes('quarantine') || t.includes('lockdown')) return 'Blocked';
  return marker.severity === 'critical'
    ? 'Critical'
    : marker.severity === 'warning'
      ? 'Warning'
      : 'Event';
}

export const TrafficGraphCanvas: React.FC<TrafficGraphCanvasProps> = ({
  history,
  apps,
  alerts = [],
  timeRange,
  channel,
  displayMode,
  focusedAppId,
  tokens,
  height = 300,
  fillHeight = false,
  isPaused = false,
  selectedMarkerId = null,
  onSelectApp,
  onSelectAlertMarker,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasBoxRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const markerHitTargetsRef = useRef<
    {
      marker: TrafficEventMarker;
      x: number;
      hitLeft: number;
      hitRight: number;
      hitTop: number;
      hitBottom: number;
    }[]
  >([]);
  const [speedUnit] = useSpeedUnit();
  const [size, setSize] = useState({ width: 960, height });
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [hoveredMarkerId, setHoveredMarkerId] = useState<string | null>(null);
  const [liveClockMs, setLiveClockMs] = useState<number>(() => Date.now());
  const renderClockMsRef = useRef<number>(Date.now());
  const lastSampleWallRef = useRef<number>(performance.now());
  const prevLatestTsRef = useRef<number>(0);
  const windowBoundsRef = useRef<{ startTs: number; endTs: number }>({ startTs: 0, endTs: 1 });

  const appMap = useMemo(() => {
    const m = new Map<string, NetworkApp>();
    apps.forEach((a) => m.set(a.id, a));
    return m;
  }, [apps]);

  /**
   * Which apps the ribbon draws, in which slot, in which colour.
   *
   * Both the selection and the colour assignment live in trafficRibbonSeries.ts
   * so they can be tested directly -- the bug they replace only showed itself
   * when the ranking moved, which is not something a preview can be relied on
   * to do while you watch it. See that file for what the old behaviour did.
   *
   * The refs carry slot order and colour across renders and are mutated in
   * place, idempotently.
   */
  const windowAppBytes = useMemo(
    () => accumulateWindowBytes(history, RANGE_SECONDS[timeRange] * 1000, channel),
    [history, timeRange, channel]
  );

  const slotOrderRef = useRef<string[]>([]);
  const appColorRef = useRef<Map<string, string>>(new Map());

  const stackedAppSeries = useMemo(
    () =>
      resolveRibbonSeries(
        apps,
        windowAppBytes,
        tokens.graphColors.appPalette,
        slotOrderRef.current,
        appColorRef.current
      ),
    [apps, windowAppBytes, tokens.graphColors.appPalette]
  );

  const displayPoints = useMemo<DisplayPoint[]>(() => {
    if (history.length === 0) return [];

    // Same identity-bound colour the ribbon uses, so a tooltip swatch and the
    // band it refers to can never disagree. Apps outside the ribbon's five get
    // a colour hashed from their id: stable per app, rather than an index into
    // whatever order Object.keys happened to return this tick.
    const colorForApp = (id: string) => {
      const app = appMap.get(id);
      if (app?.riskLevel === 'suspicious') return '#EF4444';
      const assigned = appColorRef.current.get(id);
      if (assigned) return assigned;
      const palette = tokens.graphColors.appPalette;
      let h = 0;
      for (let i = 0; i < id.length; i++) {
        h = (h * 31 + id.charCodeAt(i)) % 997;
      }
      return palette[h % palette.length];
    };

    const attachAlertsToPoints = (pts: DisplayPoint[]): DisplayPoint[] => {
      if (pts.length === 0 || alerts.length === 0) return pts;
      const startTs = pts[0].timestamp;
      const endTs = pts[pts.length - 1].timestamp;
      const span = Math.max(1, endTs - startTs);
      const tolerance = Math.max(5_000, span * 0.03);

      const cloned = pts.map((p) => ({ ...p, markers: [...p.markers] }));

      alerts.forEach((al) => {
        if (focusedAppId && al.appId && al.appId !== focusedAppId) return;
        if (al.timestamp < startTs - tolerance || al.timestamp > endTs + tolerance) return;

        // Find nearest bucket
        let bestIdx = 0;
        let bestDiff = Infinity;
        for (let i = 0; i < cloned.length; i++) {
          const diff = Math.abs(cloned[i].timestamp - al.timestamp);
          if (diff < bestDiff) {
            bestDiff = diff;
            bestIdx = i;
          }
        }

        // Avoid duplicate marker on the same or adjacent bucket if already represented
        const alreadyPresent = cloned.some(
          (pt, idx) =>
            Math.abs(idx - bestIdx) <= 2 &&
            pt.markers.some(
              (m) =>
                m.id === `al-mk-${al.id}` ||
                (al.appId && m.appId === al.appId && m.severity === al.severity)
            )
        );
        if (alreadyPresent) return;

        cloned[bestIdx].markers.push({
          id: `al-mk-${al.id}`,
          timestamp: al.timestamp,
          title: `${al.type}: ${al.title}`,
          severity: al.severity,
          alertId: al.id,
          appId: al.appId,
          appName: al.appName,
        });
      });

      return cloned;
    };

    const mapPoint = (p: TrafficPoint): DisplayPoint => {
      const inBps = focusedAppId ? (p.perAppIn[focusedAppId] ?? 0) : p.totalInBps;
      const outBps = focusedAppId ? (p.perAppOut[focusedAppId] ?? 0) : p.totalOutBps;

      const perAppTotal: Record<string, number> = {};
      const appIds = new Set([...Object.keys(p.perAppIn), ...Object.keys(p.perAppOut)]);
      const topApps = Array.from(appIds)
        .map((id) => {
          const app = appMap.get(id);
          const appIn = p.perAppIn[id] ?? 0;
          const appOut = p.perAppOut[id] ?? 0;
          const bps =
            channel === 'inbound'
              ? appIn
              : channel === 'outbound'
                ? appOut
                : appIn + appOut;
          perAppTotal[id] = bps;
          return {
            id,
            name: app?.name ?? id,
            bps,
            suspicious: app?.riskLevel === 'suspicious' || app?.riskLevel === 'elevated',
            color: colorForApp(id),
          };
        })
        .filter((item) => item.bps > 0)
        .sort((a, b) => b.bps - a.bps)
        .slice(0, 4);

      return {
        timestamp: p.timestamp,
        inBps,
        outBps,
        totalInBps: p.totalInBps,
        totalOutBps: p.totalOutBps,
        perAppTotal,
        topApps,
        markers: p.markers,
      };
    };

    const totalSpanMs = RANGE_SECONDS[timeRange] * 1000;
    const latestTs = history[history.length - 1].timestamp;
    const cutoffTs = latestTs - totalSpanMs;
    const inRange = history.filter((p) => p.timestamp >= cutoffTs);

    if (timeRange === '5m') {
      // Normalize any brief wake/sleep pauses (>8s) inside the 5-minute window with zero-rate
      // samples so the X-axis always progresses linearly in true wall-clock time.
      const normalized: TrafficPoint[] = [];
      for (let i = 0; i < inRange.length; i++) {
        const cur = inRange[i];
        if (i > 0) {
          const prev = inRange[i - 1];
          const gapMs = cur.timestamp - prev.timestamp;
          if (gapMs > 8_000) {
            const fillerCount = Math.min(24, Math.floor(gapMs / 2_000) - 1);
            if (fillerCount > 0) {
              const step = gapMs / (fillerCount + 1);
              for (let k = 1; k <= fillerCount; k++) {
                normalized.push({
                  timestamp: Math.round(prev.timestamp + step * k),
                  totalInBps: 0,
                  totalOutBps: 0,
                  perAppIn: {},
                  perAppOut: {},
                  markers: [],
                });
              }
            }
          }
        }
        normalized.push(cur);
      }

      const slice = normalized.slice(-240);
      return attachAlertsToPoints(slice.map(mapPoint));
    }

    // Longer time ranges (15m, 1h, 24h): strictly 100% real recorded telemetry.
    // Use fixed wall-clock grid buckets when dense so earlier buckets NEVER flip or shift as new samples arrive.
    const bucketMs =
      timeRange === '15m' ? 5_000 : timeRange === '1h' ? 20_000 : 300_000;

    if (inRange.length <= 180) {
      return attachAlertsToPoints(inRange.map(mapPoint));
    }

    const bucketMap = new Map<number, TrafficPoint[]>();
    for (const pt of inRange) {
      const key = Math.floor(pt.timestamp / bucketMs) * bucketMs;
      let list = bucketMap.get(key);
      if (!list) {
        list = [];
        bucketMap.set(key, list);
      }
      list.push(pt);
    }

    const sortedKeys = Array.from(bucketMap.keys()).sort((a, b) => a - b);
    const bucketed: TrafficPoint[] = sortedKeys.map((key) => {
      const pts = bucketMap.get(key)!;
      if (pts.length === 1) return pts[0];
      let sumIn = 0;
      let sumOut = 0;
      const perAppInSum: Record<string, number> = {};
      const perAppOutSum: Record<string, number> = {};
      const markers: TrafficEventMarker[] = [];
      for (const pt of pts) {
        sumIn += pt.totalInBps;
        sumOut += pt.totalOutBps;
        for (const [id, val] of Object.entries(pt.perAppIn)) {
          perAppInSum[id] = (perAppInSum[id] ?? 0) + val;
        }
        for (const [id, val] of Object.entries(pt.perAppOut)) {
          perAppOutSum[id] = (perAppOutSum[id] ?? 0) + val;
        }
        if (pt.markers.length > 0) markers.push(...pt.markers);
      }
      const n = pts.length;
      const perAppIn: Record<string, number> = {};
      const perAppOut: Record<string, number> = {};
      for (const [id, val] of Object.entries(perAppInSum)) {
        const avg = Math.round(val / n);
        if (avg > 0) perAppIn[id] = avg;
      }
      for (const [id, val] of Object.entries(perAppOutSum)) {
        const avg = Math.round(val / n);
        if (avg > 0) perAppOut[id] = avg;
      }
      return {
        timestamp: pts[pts.length - 1].timestamp,
        totalInBps: Math.round(sumIn / n),
        totalOutBps: Math.round(sumOut / n),
        perAppIn,
        perAppOut,
        markers,
      };
    });

    return attachAlertsToPoints(bucketed.map(mapPoint));
  }, [history, alerts, timeRange, focusedAppId, appMap, channel, tokens.graphColors.appPalette]);

  useEffect(() => {
    const el = fillHeight ? canvasBoxRef.current : containerRef.current;
    if (!el) return;
    const measure = () => {
      const w = Math.max(320, Math.floor(el.clientWidth) || 960);
      const h = fillHeight
        ? Math.max(180, Math.floor(el.clientHeight) || height)
        : height;
      setSize((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
    };
    measure();
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.max(320, Math.floor(entry.contentRect.width));
        const h = fillHeight
          ? Math.max(180, Math.floor(entry.contentRect.height))
          : height;
        setSize((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [height, fillHeight]);

  // Keep a strictly monotonic wall-clock cursor for smooth 30fps live scrolling (never jumps backwards)
  const latestPointTs =
    displayPoints.length > 0 ? displayPoints[displayPoints.length - 1].timestamp : 0;
  useEffect(() => {
    if (!latestPointTs || latestPointTs === prevLatestTsRef.current) return;
    prevLatestTsRef.current = latestPointTs;
    lastSampleWallRef.current = performance.now();
    if (latestPointTs > renderClockMsRef.current) {
      renderClockMsRef.current = latestPointTs;
      setLiveClockMs(latestPointTs);
    }
  }, [latestPointTs]);

  // Lightweight ~30fps strictly monotonic real-time clock across ALL time ranges (5m, 15m, 1h, 24h).
  // Never freezes at 2.5s (allows up to 15s between polls) and NEVER jumps backwards.
  useEffect(() => {
    if (isPaused || hoverIdx !== null || displayPoints.length < 2 || !latestPointTs) {
      return;
    }
    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reducedMotion) return;

    let rafId = 0;
    let lastPaint = 0;
    const tick = (now: number) => {
      if (now - lastPaint >= 55) {
        lastPaint = now;
        const elapsed = Math.max(0, now - lastSampleWallRef.current);
        // Advance continuously at 1x real wall-clock speed (only pauses if telemetry stalls >15s, e.g. PC sleep)
        const targetMs = latestPointTs + Math.min(15_000, elapsed);
        if (targetMs > renderClockMsRef.current) {
          renderClockMsRef.current = targetMs;
          setLiveClockMs(targetMs);
        }
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [isPaused, hoverIdx, displayPoints.length, latestPointTs]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    canvas.width = size.width * dpr;
    canvas.height = size.height * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const padTop = 42;
    const padRight = 80;
    const padBottom = 30;
    const padLeft = 14;
    const plotW = size.width - padLeft - padRight;
    const plotH = size.height - padTop - padBottom;

    ctx.clearRect(0, 0, size.width, size.height);

    const gc = tokens.graphColors;

    if (displayPoints.length < 2) {
      ctx.fillStyle = gc.label;
      ctx.font = '500 13px "Plus Jakarta Sans", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Collecting live traffic telemetry...', padLeft + plotW / 2, padTop + plotH / 2);
      return;
    }

    const useStacked = displayMode === 'stacked' && !focusedAppId && stackedAppSeries.length > 0;

    const lastTs = displayPoints[displayPoints.length - 1].timestamp;
    // Constant wall-clock span for ALL ranges (5m, 15m, 1h, 24h) so arriving samples
    // and hover interactions NEVER stretch the X-axis or cause curves/labels to jump!
    const windowEndTs = Math.max(lastTs, liveClockMs);
    const windowSpanMs = RANGE_SECONDS[timeRange] * 1000;
    const windowStartTs = windowEndTs - windowSpanMs;
    windowBoundsRef.current = { startTs: windowStartTs, endTs: windowEndTs };

    // Determine Y-axis max from currently visible points in [windowStartTs, windowEndTs]
    // with a low 4 KB/s (~32 Kbps) floor so idle background traffic stays lively instead of flat.
    let maxVal = 4_096;
    if (useStacked) {
      for (const p of displayPoints) {
        if (p.timestamp < windowStartTs) continue;
        const sum = stackedAppSeries.reduce((acc, s) => acc + (p.perAppTotal[s.id] ?? 0), 0);
        if (sum > maxVal) maxVal = sum;
      }
    } else {
      for (const p of displayPoints) {
        if (p.timestamp < windowStartTs) continue;
        if (channel === 'all' || channel === 'inbound') {
          if (p.inBps > maxVal) maxVal = p.inBps;
          if (focusedAppId && p.totalInBps > maxVal) maxVal = p.totalInBps;
        }
        if (channel === 'all' || channel === 'outbound') {
          if (p.outBps > maxVal) maxVal = p.outBps;
          if (focusedAppId && p.totalOutBps > maxVal) maxVal = p.totalOutBps;
        }
      }
    }
    const yMax = maxVal * 1.15;

    // Gentle GlassWire-style power curve (gamma = 0.62) keeps low background traffic clearly
    // visible even after a large download spike, while every Y-axis grid label shows its exact speed.
    const Y_GAMMA = 0.62;
    const xForTs = (ts: number) => padLeft + ((ts - windowStartTs) / windowSpanMs) * plotW;
    const xAt = (i: number) => {
      const pt = displayPoints[i];
      if (!pt) return padLeft;
      // Extend the very last point cleanly to the right edge so there's never an empty gap on the right
      if (i === displayPoints.length - 1 && windowEndTs - pt.timestamp < 15_000) {
        return padLeft + plotW;
      }
      return xForTs(pt.timestamp);
    };
    const yAt = (val: number) => {
      const linear = Math.min(1, Math.max(0, val / yMax));
      const curved = linear > 0 ? Math.pow(linear, Y_GAMMA) : 0;
      return padTop + plotH - curved * plotH;
    };

    // Horizontal grid lines + right labels (exact value at each visual grid height)
    const yTicks = 4;
    ctx.font = '500 11px "IBM Plex Mono", monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';

    for (let i = 0; i <= yTicks; i++) {
      const ratio = i / yTicks;
      const y = Math.round(padTop + plotH * (1 - ratio)) + 0.5;
      const val = ratio > 0 ? yMax * Math.pow(ratio, 1 / Y_GAMMA) : 0;

      ctx.strokeStyle = gc.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padLeft, y);
      ctx.lineTo(padLeft + plotW, y);
      ctx.stroke();

      ctx.fillStyle = gc.label;
      ctx.fillText(formatSpeed(val, speedUnit), padLeft + plotW + 10, y);
    }

    // Vertical time ticks (wall-clock aligned across ALL ranges so labels glide smoothly and never clip)
    ctx.textBaseline = 'top';
    const labelSafeLeft = padLeft + 44;
    const labelSafeRight = padLeft + plotW - 44;
    const tickStepMs =
      timeRange === '5m'
        ? 60_000
        : timeRange === '15m'
          ? 180_000
          : timeRange === '1h'
            ? 600_000
            : 14_400_000;
    const firstTick = Math.ceil(windowStartTs / tickStepMs) * tickStepMs;
    for (let ts = firstTick; ts <= windowEndTs; ts += tickStepMs) {
      const x = Math.round(xForTs(ts)) + 0.5;
      if (x < padLeft || x > padLeft + plotW) continue;

      ctx.strokeStyle = gc.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, padTop);
      ctx.lineTo(x, padTop + plotH);
      ctx.stroke();

      // Only draw time text when it fits cleanly inside the left & right edges (never clips the hour!)
      if (x >= labelSafeLeft && x <= labelSafeRight) {
        ctx.textAlign = 'center';
        ctx.fillStyle = gc.label;
        ctx.fillText(formatTime(ts, timeRange === '5m'), x, padTop + plotH + 9);
      }
    }

    // Clip ribbon & line series cleanly to the plot frame so smoothly gliding left edges never bleed outside
    ctx.save();
    ctx.beginPath();
    ctx.rect(padLeft, padTop - 2, plotW, plotH + 4);
    ctx.clip();

    if (useStacked) {
      // Iconic GlassWire stacked multi-app translucent ribbons
      const cumulative = displayPoints.map(() => 0);
      const layers = stackedAppSeries.map((series) => {
        const lower = [...cumulative];
        const upper = displayPoints.map((p, idx) => {
          cumulative[idx] += p.perAppTotal[series.id] ?? 0;
          return cumulative[idx];
        });
        return { series, lower, upper };
      });

      // Draw from top down or bottom up cleanly
      layers.forEach(({ series, lower, upper }) => {
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(xAt(0), yAt(upper[0]));
        for (let i = 1; i < upper.length; i++) {
          const px = xAt(i - 1);
          const py = yAt(upper[i - 1]);
          const cx = xAt(i);
          const cy = yAt(upper[i]);
          const mx = (px + cx) / 2;
          ctx.bezierCurveTo(mx, py, mx, cy, cx, cy);
        }
        ctx.lineTo(xAt(lower.length - 1), yAt(lower[lower.length - 1]));
        for (let i = lower.length - 1; i >= 1; i--) {
          const px = xAt(i);
          const py = yAt(lower[i]);
          const cx = xAt(i - 1);
          const cy = yAt(lower[i - 1]);
          const mx = (px + cx) / 2;
          ctx.bezierCurveTo(mx, py, mx, cy, cx, cy);
        }
        ctx.closePath();

        const grad = ctx.createLinearGradient(0, padTop, 0, padTop + plotH);
        grad.addColorStop(0, hexToRgba(series.color, tokens.isDark ? 0.34 : 0.28));
        grad.addColorStop(1, hexToRgba(series.color, tokens.isDark ? 0.08 : 0.06));
        ctx.fillStyle = grad;
        ctx.fill();

        // Crisp luminous top edge
        ctx.beginPath();
        ctx.moveTo(xAt(0), yAt(upper[0]));
        for (let i = 1; i < upper.length; i++) {
          const px = xAt(i - 1);
          const py = yAt(upper[i - 1]);
          const cx = xAt(i);
          const cy = yAt(upper[i]);
          const mx = (px + cx) / 2;
          ctx.bezierCurveTo(mx, py, mx, cy, cx, cy);
        }
        ctx.strokeStyle = series.color;
        ctx.lineWidth = 1.6;
        ctx.stroke();
        ctx.restore();
      });
    } else {
      // Dual-channel Inbound / Outbound mode
      const drawSeries = (
        values: number[],
        stroke: string,
        fillTop: string,
        fillBottom: string,
        dashed = false
      ) => {
        if (values.length < 2) return;
        ctx.save();
        if (dashed) ctx.globalAlpha = 0.5;
        if (!dashed) {
          ctx.beginPath();
          ctx.moveTo(xAt(0), padTop + plotH);
          ctx.lineTo(xAt(0), yAt(values[0]));
          for (let i = 1; i < values.length; i++) {
            const px = xAt(i - 1);
            const py = yAt(values[i - 1]);
            const cx = xAt(i);
            const cy = yAt(values[i]);
            const mx = (px + cx) / 2;
            ctx.bezierCurveTo(mx, py, mx, cy, cx, cy);
          }
          ctx.lineTo(xAt(values.length - 1), padTop + plotH);
          ctx.closePath();

          const grad = ctx.createLinearGradient(0, padTop, 0, padTop + plotH);
          grad.addColorStop(0, fillTop);
          grad.addColorStop(1, fillBottom);
          ctx.fillStyle = grad;
          ctx.fill();
        }

        ctx.beginPath();
        ctx.moveTo(xAt(0), yAt(values[0]));
        for (let i = 1; i < values.length; i++) {
          const px = xAt(i - 1);
          const py = yAt(values[i - 1]);
          const cx = xAt(i);
          const cy = yAt(values[i]);
          const mx = (px + cx) / 2;
          ctx.bezierCurveTo(mx, py, mx, cy, cx, cy);
        }
        if (dashed) ctx.setLineDash([4, 4]);
        ctx.strokeStyle = stroke;
        ctx.lineWidth = dashed ? 1.2 : 2;
        ctx.stroke();
        ctx.restore();
      };

      if (focusedAppId) {
        if (channel === 'all' || channel === 'inbound') {
          drawSeries(
            displayPoints.map((p) => p.totalInBps),
            gc.inbound,
            'transparent',
            'transparent',
            true
          );
        }
        if (channel === 'all' || channel === 'outbound') {
          drawSeries(
            displayPoints.map((p) => p.totalOutBps),
            gc.outbound,
            'transparent',
            'transparent',
            true
          );
        }
      }

      if (channel === 'all' || channel === 'inbound') {
        drawSeries(
          displayPoints.map((p) => p.inBps),
          gc.inbound,
          gc.inboundTop,
          gc.inboundBottom
        );
      }
      if (channel === 'all' || channel === 'outbound') {
        drawSeries(
          displayPoints.map((p) => p.outBps),
          gc.outbound,
          gc.outboundTop,
          gc.outboundBottom
        );
      }
    }
    ctx.restore();

    // Prominent Security Alert Timeline Markers (visible in both In/Out and Apps Ribbon modes)
    const hitTargets: {
      marker: TrafficEventMarker;
      x: number;
      hitLeft: number;
      hitRight: number;
      hitTop: number;
      hitBottom: number;
    }[] = [];
    let lastTagRightX = -Infinity;
    displayPoints.forEach((p, idx) => {
      if (p.markers.length === 0) return;
      const x = Math.round(xAt(idx)) + 0.5;
      if (x < padLeft || x > padLeft + plotW) return;
      // Prioritize highest-severity marker at this timestamp
      const sortedMarkers = [...p.markers].sort((a, b) => {
        const rank = { critical: 3, warning: 2, info: 1 };
        return rank[b.severity] - rank[a.severity];
      });
      const topMarker = sortedMarkers[0];
      const isCrit = topMarker.severity === 'critical';
      const isWarn = topMarker.severity === 'warning';
      const pinColor = isCrit ? '#EF4444' : isWarn ? '#F59E0B' : gc.inbound;
      const isHighlighted =
        hoveredMarkerId === topMarker.id ||
        selectedMarkerId === topMarker.id ||
        (selectedMarkerId !== null && topMarker.alertId === selectedMarkerId);

      ctx.save();

      // Subtle vertical highlight column for critical/warning or hovered/selected alerts
      if (isCrit || isWarn || isHighlighted) {
        ctx.fillStyle = hexToRgba(pinColor, isHighlighted ? 0.16 : isCrit ? 0.09 : 0.06);
        ctx.fillRect(x - (isHighlighted ? 6 : 4), padTop, isHighlighted ? 12 : 8, plotH);
      }

      // Vertical dashed alert guide line from badge down to baseline
      ctx.strokeStyle = hexToRgba(pinColor, isHighlighted ? 1 : isCrit ? 0.85 : isWarn ? 0.72 : 0.5);
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = isHighlighted ? 2 : isCrit ? 1.6 : 1.25;
      ctx.beginPath();
      ctx.moveTo(x, padTop - 11);
      ctx.lineTo(x, padTop + plotH);
      ctx.stroke();

      // Anchor dot on X-axis baseline
      ctx.setLineDash([]);
      ctx.fillStyle = pinColor;
      ctx.beginPath();
      ctx.arc(x, padTop + plotH, isHighlighted ? 4 : 3, 0, Math.PI * 2);
      ctx.fill();

      // Top Alert Pin Badge with halo & crisp glyph
      const badgeY = padTop - 20;
      const badgeR = isHighlighted ? 10 : isCrit ? 8.5 : 7.5;

      ctx.fillStyle = hexToRgba(pinColor, isHighlighted ? 0.34 : 0.22);
      ctx.beginPath();
      ctx.arc(x, badgeY, badgeR + (isHighlighted ? 5 : 3.5), 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = pinColor;
      ctx.beginPath();
      ctx.arc(x, badgeY, badgeR, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#FFFFFF';
      ctx.font = '700 10.5px "Plus Jakarta Sans", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(isCrit || isWarn ? '!' : 'i', x, badgeY + 0.5);

      // Compact non-overlapping alert tag beside pin
      const tagText = compactMarkerLabel(topMarker);
      ctx.font = '600 10px "Plus Jakarta Sans", system-ui, sans-serif';
      const textW = ctx.measureText(tagText).width;
      const tagW = textW + 10;
      const tagH = 16;
      const preferRight = x + badgeR + 6 + tagW <= padLeft + plotW;
      const tagX = preferRight ? x + badgeR + 5 : x - badgeR - 5 - tagW;
      const tagY = badgeY - tagH / 2;

      let hitLeft = x - badgeR - 6;
      let hitRight = x + badgeR + 6;

      if (tagX > lastTagRightX + 6) {
        ctx.fillStyle = isHighlighted
          ? pinColor
          : tokens.isDark
            ? 'rgba(15, 23, 42, 0.92)'
            : 'rgba(255, 255, 255, 0.94)';
        ctx.strokeStyle = hexToRgba(pinColor, isHighlighted ? 1 : 0.65);
        ctx.lineWidth = isHighlighted ? 1.5 : 1;
        ctx.beginPath();
        ctx.roundRect(tagX, tagY, tagW, tagH, 4);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = isHighlighted
          ? '#FFFFFF'
          : isCrit
            ? tokens.isDark
              ? '#FCA5A5'
              : '#DC2626'
            : isWarn
              ? tokens.isDark
                ? '#FCD34D'
                : '#D97706'
              : tokens.isDark
                ? '#7DD3FC'
                : '#0284C7';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(tagText, tagX + 5, badgeY + 0.5);
        lastTagRightX = tagX + tagW;
        hitLeft = Math.min(hitLeft, tagX - 2);
        hitRight = Math.max(hitRight, tagX + tagW + 2);
      }

      hitTargets.push({
        marker: topMarker,
        x,
        hitLeft,
        hitRight,
        hitTop: badgeY - badgeR - 6,
        hitBottom: padTop + plotH + 6,
      });

      ctx.restore();
    });
    markerHitTargetsRef.current = hitTargets;

    // Hover crosshair
    if (hoverIdx !== null && displayPoints[hoverIdx]) {
      const p = displayPoints[hoverIdx];
      const x = Math.round(xAt(hoverIdx)) + 0.5;

      ctx.save();
      ctx.strokeStyle = gc.crosshair;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, padTop);
      ctx.lineTo(x, padTop + plotH);
      ctx.stroke();

      if (!useStacked) {
        if (channel === 'all' || channel === 'inbound') {
          ctx.fillStyle = gc.inbound;
          ctx.beginPath();
          ctx.arc(x, yAt(p.inBps), 4, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = gc.nodeRing;
          ctx.lineWidth = 2;
          ctx.stroke();
        }
        if (channel === 'all' || channel === 'outbound') {
          ctx.fillStyle = gc.outbound;
          ctx.beginPath();
          ctx.arc(x, yAt(p.outBps), 4, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = gc.nodeRing;
          ctx.lineWidth = 2;
          ctx.stroke();
        }
      } else {
        const totalStack = stackedAppSeries.reduce(
          (acc, s) => acc + (p.perAppTotal[s.id] ?? 0),
          0
        );
        ctx.fillStyle = gc.inbound;
        ctx.beginPath();
        ctx.arc(x, yAt(totalStack), 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = gc.nodeRing;
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      ctx.restore();
    }
  }, [
    displayPoints,
    size,
    channel,
    displayMode,
    focusedAppId,
    tokens,
    hoverIdx,
    hoveredMarkerId,
    selectedMarkerId,
    timeRange,
    stackedAppSeries,
    liveClockMs,
    speedUnit,
  ]);

  const findHitMarker = (x: number, y: number): TrafficEventMarker | null => {
    const targets = markerHitTargetsRef.current;
    // First check exact badge/tag box at top of chart
    for (const t of targets) {
      if (y <= 46 && x >= t.hitLeft && x <= t.hitRight && y >= t.hitTop) {
        return t.marker;
      }
    }
    // Also check clicking directly along the vertical dashed alert line (±10px)
    let best: TrafficEventMarker | null = null;
    let bestDist = 11;
    for (const t of targets) {
      if (y >= t.hitTop && y <= t.hitBottom) {
        const dist = Math.abs(x - t.x);
        if (dist < bestDist) {
          bestDist = dist;
          best = t.marker;
        }
      }
    }
    return best;
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (displayPoints.length < 2) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const hit = findHitMarker(x, y);
    setHoveredMarkerId(hit ? hit.id : null);

    const padLeft = 14;
    const padRight = 80;
    const plotW = size.width - padLeft - padRight;
    const ratio = Math.min(1, Math.max(0, (x - padLeft) / Math.max(1, plotW)));
    const { startTs, endTs } = windowBoundsRef.current;
    const targetTs = startTs + ratio * Math.max(1, endTs - startTs);

    let bestIdx = 0;
    let bestDiff = Infinity;
    for (let i = 0; i < displayPoints.length; i++) {
      const diff = Math.abs(displayPoints[i].timestamp - targetTs);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestIdx = i;
      }
    }
    setHoverIdx(bestIdx);
  };

  const handleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const hit = findHitMarker(x, y);
    if (hit && onSelectAlertMarker) {
      onSelectAlertMarker(hit);
      return;
    }

    if (hoverIdx === null) return;
    if (hoveredMarkers.length > 0 && onSelectAlertMarker) {
      onSelectAlertMarker(hoveredMarkers[0]);
      return;
    }
    const point = displayPoints[hoverIdx];
    if (point?.topApps[0]) {
      onSelectApp(point.topApps[0].id);
    }
  };

  const hoveredPoint = hoverIdx !== null ? displayPoints[hoverIdx] : null;
  // Also gather markers within ±1 adjacent bucket so hovering near a pin easily reveals alert details
  const hoveredMarkers = useMemo(() => {
    if (hoverIdx === null) return [];
    const seen = new Set<string>();
    const list: TrafficEventMarker[] = [];
    for (let offset = -1; offset <= 1; offset++) {
      const pt = displayPoints[hoverIdx + offset];
      if (!pt) continue;
      pt.markers.forEach((m) => {
        if (!seen.has(m.id)) {
          seen.add(m.id);
          list.push(m);
        }
      });
    }
    return list;
  }, [displayPoints, hoverIdx]);

  const visibleAlertCount = useMemo(
    () => displayPoints.reduce((sum, p) => sum + p.markers.length, 0),
    [displayPoints]
  );

  const hoverRatio =
    hoveredPoint && windowBoundsRef.current.endTs > windowBoundsRef.current.startTs
      ? Math.min(
          1,
          Math.max(
            0,
            (hoveredPoint.timestamp - windowBoundsRef.current.startTs) /
              (windowBoundsRef.current.endTs - windowBoundsRef.current.startTs)
          )
        )
      : 0;

  return (
    <div
      ref={containerRef}
      className={`relative w-full select-none ${fillHeight ? 'flex flex-col flex-1 min-h-0 h-full' : ''}`}
    >
      <div
        ref={canvasBoxRef}
        className={fillHeight ? 'flex-1 min-h-[180px] w-full overflow-hidden' : 'w-full'}
      >
        <canvas
          ref={canvasRef}
          style={{ width: size.width, height: size.height }}
          className={`block w-full ${hoveredMarkerId || hoveredMarkers.length > 0 ? 'cursor-pointer' : 'cursor-crosshair'}`}
          onMouseMove={handleMouseMove}
          onMouseLeave={() => {
            setHoverIdx(null);
            setHoveredMarkerId(null);
          }}
          onClick={handleClick}
        />
      </div>

      {/* Clean inline legend strip for stacked apps and/or alert markers */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-x-5 gap-y-1 px-4 pb-2 pt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
          {displayMode === 'stacked' && !focusedAppId && stackedAppSeries.length > 0 ? (
            stackedAppSeries.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => onSelectApp(s.id)}
                className="inline-flex items-center gap-1.5 hover:text-slate-900 dark:hover:text-slate-100 transition-colors"
              >
                <span
                  className="h-2 w-2 rounded-xs inline-block"
                  style={{ backgroundColor: s.color }}
                />
                <span>{s.name}</span>
              </button>
            ))
          ) : (
            <>
              {(channel === 'all' || channel === 'inbound') && (
                <span className="inline-flex items-center gap-1.5">
                  <span
                    className="h-2 w-2 rounded-xs inline-block"
                    style={{ backgroundColor: tokens.graphColors.inbound }}
                  />
                  Inbound
                </span>
              )}
              {(channel === 'all' || channel === 'outbound') && (
                <span className="inline-flex items-center gap-1.5">
                  <span
                    className="h-2 w-2 rounded-xs inline-block"
                    style={{ backgroundColor: tokens.graphColors.outbound }}
                  />
                  Outbound
                </span>
              )}
              {focusedAppId && (
                <span className="inline-flex items-center gap-1.5">
                  <svg width="14" height="2" aria-hidden="true" className="shrink-0">
                    <line
                      x1="0"
                      y1="1"
                      x2="14"
                      y2="1"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeDasharray="4 3"
                      opacity="0.6"
                    />
                  </svg>
                  All Interfaces
                </span>
              )}
            </>
          )}
        </div>

        {visibleAlertCount > 0 && (
          <div className="flex items-center gap-3 text-[11px]">
            <span className="inline-flex items-center gap-1.5 text-red-600 dark:text-red-400">
              <span className="inline-flex h-3.5 w-3.5 items-center justify-center rounded-full bg-red-500 text-[9px] font-bold text-white">
                !
              </span>
              Critical Alert
            </span>
            <span className="inline-flex items-center gap-1.5 text-amber-600 dark:text-amber-400">
              <span className="inline-flex h-3.5 w-3.5 items-center justify-center rounded-full bg-amber-500 text-[9px] font-bold text-white">
                !
              </span>
              Warning
            </span>
          </div>
        )}
      </div>

      {hoveredPoint && (
        <div
          className={`pointer-events-none absolute top-3 z-20 w-72 rounded-lg border p-3 shadow-xl backdrop-blur-md ${tokens.surface}`}
          style={{
            left:
              hoverRatio > 0.62
                ? Math.max(16, hoverRatio * (size.width - 94) - 296)
                : Math.min(size.width - 304, hoverRatio * (size.width - 94) + 28),
          }}
        >
          <div className={`mb-2 flex items-center justify-between border-b ${tokens.border} pb-1.5 text-xs`}>
            <span className="font-mono font-medium tabular-nums">
              {formatTime(hoveredPoint.timestamp, true)}
            </span>
            <span className="text-[11px] text-slate-500 dark:text-slate-400 truncate max-w-[130px]">
              {focusedAppId ? appMap.get(focusedAppId)?.name : 'All Interfaces'}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2 text-xs">
            {(channel === 'all' || channel === 'inbound') && (
              <div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">Inbound</div>
                <div className="font-mono font-semibold text-sky-600 tabular-nums dark:text-sky-400">
                  {formatSpeed(hoveredPoint.inBps)}
                </div>
              </div>
            )}
            {(channel === 'all' || channel === 'outbound') && (
              <div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">Outbound</div>
                <div className="font-mono font-semibold text-amber-600 tabular-nums dark:text-amber-400">
                  {formatSpeed(hoveredPoint.outBps)}
                </div>
              </div>
            )}
          </div>

          {hoveredMarkers.length > 0 && (
            <div className={`mt-2 space-y-1.5 border-t ${tokens.border} pt-2`}>
              {hoveredMarkers.map((m) => (
                <div
                  key={m.id}
                  className={`rounded-md px-2 py-1.5 text-xs ${
                    m.severity === 'critical'
                      ? 'bg-red-500/10 text-red-600 dark:text-red-400'
                      : m.severity === 'warning'
                        ? 'bg-amber-500/10 text-amber-700 dark:text-amber-300'
                        : 'bg-sky-500/10 text-sky-600 dark:text-sky-400'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 font-semibold">
                    <span>
                      {m.severity === 'critical'
                        ? 'Critical Alert'
                        : m.severity === 'warning'
                          ? 'Warning Alert'
                          : 'Security Event'}
                    </span>
                    <span className="text-[10px] font-medium opacity-80">Click to expand</span>
                  </div>
                  <div className="mt-0.5 text-[11px] leading-snug">{m.title}</div>
                </div>
              ))}
            </div>
          )}

          {!focusedAppId && hoveredPoint.topApps.length > 0 && (
            <div className={`mt-2 border-t ${tokens.border} pt-2`}>
              <div className="mb-1 text-[11px] text-slate-500 dark:text-slate-400">
                Active Processes
              </div>
              <div className="space-y-1">
                {hoveredPoint.topApps.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-2 text-xs"
                  >
                    <span
                      className={`truncate ${
                        item.suspicious ? 'font-medium text-red-600 dark:text-red-400' : ''
                      }`}
                    >
                      {item.name}
                    </span>
                    <span className="shrink-0 font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                      {formatSpeed(item.bps)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
