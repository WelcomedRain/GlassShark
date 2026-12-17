import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpDown,
  Cpu,
  HardDrive,
  MemoryStick,
  MonitorCog,
  Network,
  ShieldAlert,
  Thermometer,
} from 'lucide-react';
import { HardwareSnapshot } from '../engine/useHardwareMonitor';
import { usePersistentState } from '../hooks/usePersistentState';
import { ThemeTokens } from '../types/theme';
import { formatSpeed, useSpeedUnit } from '../utils/format';

interface HardwareViewProps {
  hardware: HardwareSnapshot;
  currentInBps: number;
  currentOutBps: number;
  tokens: ThemeTokens;
  isFocusMode?: boolean;
  onInspectApp: (appId: string) => void;
}

type ResourceMetricFocus = 'cpu' | 'ram' | 'gpu' | 'disk';
type SortField = 'cpuPct' | 'ramMB' | 'diskMBs' | 'netBps';

function formatUptime(sec: number): string {
  const days = Math.floor(sec / 86400);
  const hrs = Math.floor((sec % 86400) / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  return `${days}d ${hrs}h ${mins}m`;
}

function formatDriveCapacity(gb: number): string {
  if (gb >= 1000) return `${(gb / 1000).toFixed(1)} TB`;
  return `${Math.round(gb)} GB`;
}

const RadialArcGauge: React.FC<{
  pct: number;
  color: string;
  valueLabel: string;
  subLabel: string;
  size?: number;
}> = ({ pct, color, valueLabel, subLabel, size = 86 }) => {
  const r = 34;
  const c = 2 * Math.PI * r;
  const arcLen = c * 0.75; // 270° open arc
  const fillLen = arcLen * Math.min(1, Math.max(0, pct / 100));
  return (
    <svg width={size} height={size} viewBox="0 0 86 86" className="shrink-0 select-none">
      <circle
        cx="43"
        cy="43"
        r={r}
        fill="none"
        stroke="currentColor"
        className="text-slate-200 dark:text-white/[0.1]"
        strokeWidth="7"
        strokeDasharray={`${arcLen} ${c}`}
        strokeLinecap="round"
        transform="rotate(135 43 43)"
      />
      <circle
        cx="43"
        cy="43"
        r={r}
        fill="none"
        stroke={color}
        strokeWidth="7"
        strokeDasharray={`${fillLen} ${c}`}
        strokeLinecap="round"
        transform="rotate(135 43 43)"
      />
      <text
        x="43"
        y="45"
        textAnchor="middle"
        className="fill-slate-900 dark:fill-slate-100 font-mono text-[15px] font-bold"
      >
        {valueLabel}
      </text>
      <text
        x="43"
        y="61"
        textAnchor="middle"
        className="fill-slate-500 dark:fill-slate-400 text-[9.5px] font-semibold"
      >
        {subLabel}
      </text>
    </svg>
  );
};

export const HardwareView: React.FC<HardwareViewProps> = ({
  hardware,
  currentInBps,
  currentOutBps,
  tokens,
  isFocusMode = false,
  onInspectApp,
}) => {
  useSpeedUnit();
  const [focus, setFocus] = usePersistentState<ResourceMetricFocus>(
    'prismwire_hardware_focus',
    'cpu'
  );
  const [sortBy, setSortBy] = usePersistentState<SortField>(
    'prismwire_hardware_sortBy',
    'cpuPct'
  );
  const [netSpark, setNetSpark] = useState<{ inBps: number; outBps: number }[]>([]);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  // Rolling 28-sample mini sparkline buffer for the Hardware Focus Network card
  useEffect(() => {
    setNetSpark((prev) => {
      const next = [...prev, { inBps: currentInBps, outBps: currentOutBps }];
      return next.length > 28 ? next.slice(next.length - 28) : next;
    });
  }, [currentInBps, currentOutBps]);

  const isWindowsDesktop =
    typeof window !== 'undefined' && Boolean(window.glasssharkDesktop?.isWindows);

  /**
   * The window the chart actually covers, read off the data instead of asserted.
   *
   * All four headings used to say "(60s)". Sixty samples is right, but the
   * desktop polls every 2500 ms and the browser preview every 1000 ms, so the
   * real window is 150 seconds on Windows and 60 in the preview -- and shorter
   * than either for the first minutes after launch, while the buffer fills.
   * Deriving it means the label cannot drift away from the poll rate again.
   */
  const chartSpanLabel = useMemo(() => {
    const pts = hardware.history;
    if (pts.length < 2) return 'collecting samples';
    const sec = Math.round((pts[pts.length - 1].timestamp - pts[0].timestamp) / 1000);
    if (sec < 120) return `last ${sec} seconds`;
    const min = sec / 60;
    return `last ${min < 10 ? min.toFixed(1).replace(/\.0$/, '') : Math.round(min)} minutes`;
  }, [hardware.history]);

  /**
   * Whether there is a GPU to show at all.
   *
   * Windows publishes no usable GPU utilization source: the per-engine counters
   * run to over a thousand instances keyed by process, and reading them cost
   * 4.8 seconds against a 2500 ms poll when measured on 2026-12-13. nvidia-smi
   * answers in 90 ms and streams for free, but arrives with the NVIDIA display
   * driver, so it is there on an NVIDIA machine and nowhere else. On a machine
   * without one the GPU view is hidden rather than offered empty -- there is
   * nothing honest to put in it, and an empty tab invites a bug report.
   */
  const hasGpuSensors = hardware.gpuSensorSource !== null;

  /**
   * Whether anything is supplying board and CPU temperatures. Null on any
   * machine not running LibreHardwareMonitor, which is most of them.
   */
  const hasBoardSensors = hardware.boardSensorSource !== null;

  /**
   * The GPU tab can disappear under a saved preference that selected it, on a
   * machine that has since lost its NVIDIA driver or on a fresh launch before
   * the first poll answers. Falling back to CPU keeps the chart from rendering
   * a series that is not on offer.
   */
  const effectiveFocus: ResourceMetricFocus =
    focus === 'gpu' && !hasGpuSensors ? 'cpu' : focus;

  /**
   * What the selected series is, in one clause.
   *
   * CPU, memory and disk are sampled from Windows counters; GPU load comes from
   * nvidia-smi, and saying so matters because it is the one reading on this
   * page that depends on which card is installed.
   */
  const chartBasisLabel =
    effectiveFocus === 'cpu'
      ? isWindowsDesktop
        ? 'Busy time across all cores, from the Windows processor counters'
        : 'Simulated processor load'
      : effectiveFocus === 'ram'
        ? isWindowsDesktop
          ? 'Memory in use as a share of installed memory'
          : 'Simulated memory use'
        : effectiveFocus === 'gpu'
          ? isWindowsDesktop
            ? 'Graphics utilization reported by the NVIDIA driver, through nvidia-smi'
            : 'Simulated GPU load'
          : isWindowsDesktop
            ? 'Bytes read and written per second, across all physical disks'
            : 'Simulated disk throughput';

  // Draw crisp retina resource timeline chart
  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;

    const draw = () => {
      const width = Math.max(300, Math.floor(wrap.clientWidth));
      const height = 210;
      const dpr = window.devicePixelRatio || 1;
      canvas.width = width * dpr;
      canvas.height = height * dpr;
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;

      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      const pts = hardware.history;
      if (pts.length < 2) return;

      const padTop = 14;
      const padRight = 56;
      const padBottom = 22;
      const padLeft = 10;
      const plotW = width - padLeft - padRight;
      const plotH = height - padTop - padBottom;

      const isDisk = effectiveFocus === 'disk';
      const maxVal = isDisk
        ? Math.max(
            60,
            ...pts.map((p) => Math.max(p.diskReadMBs ?? 0, p.diskWriteMBs ?? 0) * 1.2)
          )
        : 100;

      const xAt = (i: number) => padLeft + (i / (pts.length - 1)) * plotW;
      const yAt = (v: number) =>
        padTop + plotH - Math.min(1, Math.max(0, v / maxVal)) * plotH;

      // Grid lines
      ctx.font = '500 11px "IBM Plex Mono", monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      for (let i = 0; i <= 4; i++) {
        const ratio = i / 4;
        const y = Math.round(padTop + plotH * (1 - ratio)) + 0.5;
        ctx.strokeStyle = tokens.graphColors.grid;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(padLeft, y);
        ctx.lineTo(padLeft + plotW, y);
        ctx.stroke();

        ctx.fillStyle = tokens.graphColors.label;
        const val = maxVal * ratio;
        ctx.fillText(
          isDisk ? `${Math.round(val)} MB/s` : `${Math.round(val)}%`,
          padLeft + plotW + 8,
          y
        );
      }

      const drawSeries = (
        series: (number | null)[],
        stroke: string,
        fillAlpha: string
      ) => {
        // A series Windows does not sample arrives as nulls. Draw nothing at all
        // rather than substituting zero, which would render as a confident flat
        // line along the axis. The chart caption says which series this is.
        //
        // Disk is a special case: only the FIRST sample after launch is null,
        // because a delta needs two readings. Plot the run after the last null
        // so one missing point does not blank the chart for 150 seconds.
        let firstReal = 0;
        for (let i = series.length - 1; i >= 0; i--) {
          if (series[i] === null) {
            firstReal = i + 1;
            break;
          }
        }
        const vals = series.slice(firstReal) as number[];
        if (vals.length < 2) return;
        // Keep the sliced run on its real place along the time axis.
        const xLocal = (i: number) => xAt(i + firstReal);
        ctx.beginPath();
        ctx.moveTo(xLocal(0), padTop + plotH);
        ctx.lineTo(xLocal(0), yAt(vals[0]));
        for (let i = 1; i < vals.length; i++) {
          const px = xLocal(i - 1);
          const py = yAt(vals[i - 1]);
          const cx = xLocal(i);
          const cy = yAt(vals[i]);
          const mx = (px + cx) / 2;
          ctx.bezierCurveTo(mx, py, mx, cy, cx, cy);
        }
        ctx.lineTo(xLocal(vals.length - 1), padTop + plotH);
        ctx.closePath();

        const grad = ctx.createLinearGradient(0, padTop, 0, padTop + plotH);
        grad.addColorStop(0, fillAlpha);
        grad.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = grad;
        ctx.fill();

        ctx.beginPath();
        ctx.moveTo(xLocal(0), yAt(vals[0]));
        for (let i = 1; i < vals.length; i++) {
          const px = xLocal(i - 1);
          const py = yAt(vals[i - 1]);
          const cx = xLocal(i);
          const cy = yAt(vals[i]);
          const mx = (px + cx) / 2;
          ctx.bezierCurveTo(mx, py, mx, cy, cx, cy);
        }
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 2;
        ctx.stroke();
      };

      if (effectiveFocus === 'cpu') {
        drawSeries(
          pts.map((p) => p.cpuPct),
          tokens.graphColors.appPalette[0],
          tokens.isDark ? 'rgba(34, 211, 238, 0.24)' : 'rgba(2, 132, 199, 0.2)'
        );
      } else if (effectiveFocus === 'ram') {
        drawSeries(
          pts.map((p) => p.ramPct),
          tokens.graphColors.appPalette[1],
          tokens.isDark ? 'rgba(167, 139, 250, 0.24)' : 'rgba(124, 58, 237, 0.18)'
        );
      } else if (effectiveFocus === 'gpu') {
        drawSeries(
          pts.map((p) => p.gpuPct),
          tokens.graphColors.appPalette[2],
          tokens.isDark ? 'rgba(52, 211, 153, 0.24)' : 'rgba(5, 150, 105, 0.18)'
        );
      } else {
        drawSeries(
          pts.map((p) => p.diskReadMBs),
          tokens.graphColors.inbound,
          tokens.graphColors.inboundTop
        );
        drawSeries(
          pts.map((p) => p.diskWriteMBs),
          tokens.graphColors.outbound,
          tokens.graphColors.outboundTop
        );
      }
    };

    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [hardware.history, effectiveFocus, tokens]);

  const sortedProcesses = useMemo(() => {
    return [...hardware.processes].sort((a, b) => b[sortBy] - a[sortBy]);
  }, [hardware.processes, sortBy]);

  const ramPct = Math.round((hardware.ramUsedGB / hardware.ramTotalGB) * 100);
  const diskCapPct = Math.round((hardware.diskUsedGB / hardware.diskTotalGB) * 100);

  if (isFocusMode) {
    const driveList =
      hardware.disks && hardware.disks.length > 0
        ? hardware.disks.slice(0, 4)
        : [{ drive: 'C:\\', usedGB: hardware.diskUsedGB, totalGB: hardware.diskTotalGB }];
    const topNetProc = [...hardware.processes].sort((a, b) => b.netBps - a.netBps)[0];
    const cpuLoadLabel =
      hardware.cpuPct >= 80 ? 'Heavy Load' : hardware.cpuPct >= 40 ? 'Moderate Load' : 'Minimal Load';
    const cpuClockPct = Math.min(100, Math.round((hardware.cpuClockGhz / 6) * 100));
    const linkLabel =
      hardware.nicLinkMbps >= 1000
        ? `${(hardware.nicLinkMbps / 1000).toFixed(1)} Gbps`
        : `${hardware.nicLinkMbps} Mbps`;

    // Build live mini dual-series sparkline SVG paths for the Network card
    const sparkW = 190;
    const sparkH = 54;
    const sparkPts =
      netSpark.length >= 2
        ? netSpark
        : [
            { inBps: currentInBps, outBps: currentOutBps },
            { inBps: currentInBps, outBps: currentOutBps },
          ];
    const sparkMax = Math.max(
      4_096,
      ...sparkPts.map((p) => Math.max(p.inBps, p.outBps))
    ) * 1.15;
    const buildSparkPath = (vals: number[]) => {
      const coords = vals.map((v, idx) => {
        const x = (idx / Math.max(1, vals.length - 1)) * sparkW;
        const norm = Math.min(1, Math.max(0, v / sparkMax));
        const curved = norm > 0 ? Math.pow(norm, 0.65) : 0;
        const y = sparkH - 3 - curved * (sparkH - 8);
        return { x: Number(x.toFixed(1)), y: Number(y.toFixed(1)) };
      });
      const line = coords
        .map((c, idx) => `${idx === 0 ? 'M' : 'L'} ${c.x} ${c.y}`)
        .join(' ');
      const area = `${line} L ${sparkW} ${sparkH} L 0 ${sparkH} Z`;
      return { line, area };
    };
    const inSpark = buildSparkPath(sparkPts.map((p) => p.inBps));
    const outSpark = buildSparkPath(sparkPts.map((p) => p.outBps));

    return (
      <div className="flex flex-1 min-h-0 h-full flex-col gap-2.5 overflow-y-auto p-3">
        {/* Top Row: CPU & GPU/System Large Radial Arc Cards */}
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <div className={`rounded-xl border p-3 ${tokens.surface}`}>
            <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              <span className="inline-flex items-center gap-1.5">
                <Cpu className="h-3.5 w-3.5 text-sky-500" />
                CPU
              </span>
              <span className="font-mono text-[10.5px] normal-case text-emerald-600 dark:text-emerald-400">
                {cpuLoadLabel}
              </span>
            </div>
            <div className="mt-2 flex items-center gap-3.5">
              <RadialArcGauge
                pct={hardware.cpuPct}
                color="#0EA5E9"
                valueLabel={`${hardware.cpuPct}%`}
                subLabel="Load"
                size={128}
              />
              <div className="flex-1 min-w-0 space-y-2 text-[11px]">
                <div>
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-slate-500 dark:text-slate-400">Clock</span>
                    <span className="font-mono tabular-nums font-semibold">
                      {hardware.cpuClockGhz.toFixed(2)} GHz
                    </span>
                  </div>
                  <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-white/10">
                    <div
                      className="h-full rounded-full bg-sky-500"
                      style={{ width: `${cpuClockPct}%` }}
                    />
                  </div>
                </div>
                <div>
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-slate-500 dark:text-slate-400">Cores</span>
                    <span className="font-mono tabular-nums font-semibold">
                      {hardware.cores.length}
                    </span>
                  </div>
                  <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-white/10">
                    <div
                      className="h-full rounded-full bg-violet-500"
                      style={{ width: `${Math.min(100, Math.max(12, hardware.cpuPct))}%` }}
                    />
                  </div>
                </div>
                <div className="flex items-center justify-between gap-1">
                  <span className="text-slate-500 dark:text-slate-400">Uptime</span>
                  <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                    {formatUptime(hardware.uptimeSeconds)}
                  </span>
                </div>
              </div>
            </div>
          </div>

          <div className={`rounded-xl border p-3 ${tokens.surface}`}>
            <div className="flex items-center justify-between gap-2 text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              <span className="inline-flex items-center gap-1.5 shrink-0">
                <MonitorCog className="h-3.5 w-3.5 text-violet-500" />
                GPU &amp; Link
              </span>
              <span className="truncate font-mono text-[10.5px] normal-case text-slate-500 dark:text-slate-400">
                {hardware.gpuName}
              </span>
            </div>
            {/* The gauge returns only when there is something real behind it.
                It used to read utilisation against VRAM total, when neither was
                available -- Win32_VideoController.AdapterRAM is a 32-bit field
                that reported 4.29 GB for a 24 GB card. nvidia-smi supplies both
                honestly, so on an NVIDIA machine the gauge is utilisation out of
                100; on any other machine there is no gauge and no GPU row. */}
            <div className="mt-2 flex items-center gap-3.5">
              {hasGpuSensors && hardware.gpuPct !== null && (
                <RadialArcGauge
                  pct={hardware.gpuPct}
                  color="#8B5CF6"
                  valueLabel={`${hardware.gpuPct}%`}
                  subLabel="GPU"
                  size={128}
                />
              )}
              <div className="flex-1 min-w-0 space-y-2 text-[11px]">
                <div>
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-slate-500 dark:text-slate-400">NIC Link</span>
                    <span className="font-mono tabular-nums font-semibold text-emerald-600 dark:text-emerald-400">
                      {linkLabel}
                    </span>
                  </div>
                  <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-white/10">
                    <div className="h-full rounded-full bg-emerald-500" style={{ width: '100%' }} />
                  </div>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500 dark:text-slate-400 shrink-0">Adapter</span>
                  <span className="truncate font-mono text-[10.5px] text-slate-600 dark:text-slate-300">
                    {hardware.nicName}
                  </span>
                </div>
                {hardware.vramUsedGB !== null && (
                  <div className="flex items-center justify-between gap-1">
                    {/* "VRAM in use" wrapped once the total joined the figure,
                        and this column is as narrow as the app gets. */}
                    <span className="text-slate-500 dark:text-slate-400">VRAM</span>
                    <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                      {hardware.vramUsedGB.toFixed(1)}
                      {hardware.vramTotalGB !== null ? ` / ${hardware.vramTotalGB.toFixed(0)}` : ''} GB
                    </span>
                  </div>
                )}
                {hardware.gpuTempC !== null && (
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-slate-500 dark:text-slate-400">GPU temp</span>
                    <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                      {hardware.gpuTempC}&deg;C
                      {hardware.gpuPowerW !== null ? ` · ${Math.round(hardware.gpuPowerW)} W` : ''}
                    </span>
                  </div>
                )}
                <div className="flex items-center justify-between gap-1">
                  <span className="text-slate-500 dark:text-slate-400">Packets/s</span>
                  <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                    {hardware.packetsInPerSec === null || hardware.packetsOutPerSec === null
                      ? '--'
                      : hardware.packetsInPerSec + hardware.packetsOutPerSec}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Middle Row: Large RAM Arc · Live Network Sparkline · Multi-Drive Storage */}
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          <div className={`rounded-xl border p-3 flex flex-col items-center justify-between ${tokens.surface}`}>
            <div className="flex w-full items-center justify-between text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              <span className="inline-flex items-center gap-1.5">
                <MemoryStick className="h-3.5 w-3.5 text-emerald-500" />
                RAM
              </span>
              <span className="font-mono text-[10.5px] normal-case tabular-nums">
                {hardware.ramUsedGB.toFixed(1)}/{hardware.ramTotalGB.toFixed(0)} GB
              </span>
            </div>
            <div className="flex flex-1 items-center justify-center py-1">
              <RadialArcGauge
                pct={ramPct}
                color="#10B981"
                valueLabel={`${ramPct}%`}
                subLabel="Used"
                size={148}
              />
            </div>
          </div>

          <div className={`rounded-xl border p-3 flex flex-col justify-between ${tokens.surface}`}>
            <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              <span className="inline-flex items-center gap-1.5">
                <Network className="h-3.5 w-3.5 text-sky-500" />
                Network
              </span>
              <span className="font-mono text-[10px] normal-case text-slate-400">Live</span>
            </div>

            <div className="mt-1.5 flex items-center justify-between gap-2 text-xs font-mono tabular-nums">
              <span className="font-bold text-sky-600 dark:text-sky-400">
                ↓ {formatSpeed(currentInBps)}
              </span>
              <span className="font-bold text-amber-600 dark:text-amber-400">
                ↑ {formatSpeed(currentOutBps)}
              </span>
            </div>

            {/* Live Dual-Series Mini Throughput Sparkline */}
            <div className="my-1.5 w-full rounded-lg border border-slate-200/70 bg-slate-50/70 px-1.5 py-1 dark:border-white/[0.06] dark:bg-slate-950/40">
              <svg
                viewBox={`0 0 ${sparkW} ${sparkH}`}
                className="h-[58px] w-full overflow-visible"
                preserveAspectRatio="none"
                role="img"
                aria-label="Live inbound and outbound network throughput sparkline"
              >
                <defs>
                  <linearGradient id="hwNetInGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#0EA5E9" stopOpacity="0.35" />
                    <stop offset="100%" stopColor="#0EA5E9" stopOpacity="0.02" />
                  </linearGradient>
                  <linearGradient id="hwNetOutGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#F59E0B" stopOpacity="0.25" />
                    <stop offset="100%" stopColor="#F59E0B" stopOpacity="0.02" />
                  </linearGradient>
                </defs>
                <path d={inSpark.area} fill="url(#hwNetInGrad)" />
                <path d={inSpark.line} fill="none" stroke="#0EA5E9" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                <path d={outSpark.area} fill="url(#hwNetOutGrad)" />
                <path d={outSpark.line} fill="none" stroke="#F59E0B" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </div>

            <div className="flex items-center justify-between gap-2 text-[10.5px] text-slate-500 dark:text-slate-400">
              <span className="truncate">
                Top: {topNetProc ? topNetProc.binaryName : 'Idle'}
              </span>
              <span className="font-mono tabular-nums shrink-0">
                {topNetProc ? formatSpeed(topNetProc.netBps) : formatSpeed(0)}
              </span>
            </div>
          </div>

          <div className={`rounded-xl border p-3 flex flex-col justify-between ${tokens.surface}`}>
            <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              <span className="inline-flex items-center gap-1.5">
                <HardDrive className="h-3.5 w-3.5 text-amber-500" />
                Storage
              </span>
              <span className="font-mono text-[10.5px] normal-case tabular-nums">
                {driveList.length} {driveList.length === 1 ? 'drive' : 'drives'}
              </span>
            </div>
            <div className="mt-2 space-y-2">
              {driveList.map((d) => {
                const pct = Math.min(100, Math.max(2, Math.round((d.usedGB / Math.max(1, d.totalGB)) * 100)));
                return (
                  <div key={d.drive} className="text-[11px]">
                    <div className="flex items-center justify-between font-mono tabular-nums">
                      <span className="font-semibold text-slate-700 dark:text-slate-200">
                        {d.drive}
                      </span>
                      <span className="text-[10.5px] text-slate-500 dark:text-slate-400">
                        {formatDriveCapacity(d.usedGB)} / {formatDriveCapacity(d.totalGB)}
                      </span>
                    </div>
                    <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-white/10">
                      <div
                        className={`h-full rounded-full ${pct >= 85 ? 'bg-red-500' : 'bg-violet-500'}`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Bottom Row: Compact Top Processes */}
        <div className={`rounded-xl border p-3 ${tokens.surface}`}>
          <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400 mb-1.5">
            <span>Top Processes</span>
            <span className="normal-case font-normal">Sorted by {sortBy === 'ramMB' ? 'RAM' : sortBy === 'netBps' ? 'Network' : 'CPU'}</span>
          </div>
          <table className="w-full text-left text-[11px]">
            <thead>
              <tr className={`border-b ${tokens.border} text-slate-500 dark:text-slate-400`}>
                <th className="py-1 font-medium">Process</th>
                <th className="py-1 font-medium text-right">
                  <button type="button" onClick={() => setSortBy('cpuPct')} className="hover:text-slate-900 dark:hover:text-white">
                    CPU
                  </button>
                </th>
                <th className="py-1 font-medium text-right">
                  <button type="button" onClick={() => setSortBy('ramMB')} className="hover:text-slate-900 dark:hover:text-white">
                    RAM
                  </button>
                </th>
                <th className="py-1 font-medium text-right">
                  <button type="button" onClick={() => setSortBy('netBps')} className="hover:text-slate-900 dark:hover:text-white">
                    Network
                  </button>
                </th>
              </tr>
            </thead>
            <tbody className={`divide-y ${tokens.divider}`}>
              {sortedProcesses.slice(0, 4).map((proc) => (
                <tr
                  key={proc.id}
                  onClick={() => proc.appId && onInspectApp(proc.appId)}
                  className={proc.appId ? 'cursor-pointer hover:bg-slate-50 dark:hover:bg-white/[0.03]' : ''}
                >
                  <td className="py-1.5 pr-2 font-medium truncate max-w-[180px]">
                    {proc.binaryName}
                  </td>
                  <td className="py-1.5 px-2 text-right font-mono tabular-nums">
                    {proc.cpuPct.toFixed(1)}%
                  </td>
                  <td className="py-1.5 px-2 text-right font-mono tabular-nums">
                    {Math.round(proc.ramMB)} MB
                  </td>
                  <td className="py-1.5 pl-2 text-right font-mono tabular-nums text-sky-600 dark:text-sky-400">
                    {formatSpeed(proc.netBps)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Top Resource Metric Cards — selectable to focus the main timeline */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <button
          type="button"
          onClick={() => setFocus('cpu')}
          className={`rounded-xl border p-4 text-left transition-colors ${tokens.surface} ${
            focus === 'cpu' ? 'ring-1 ring-sky-500/60 border-sky-500/60' : ''
          }`}
        >
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span className="inline-flex items-center gap-1.5 font-medium">
              <Cpu className="h-3.5 w-3.5 text-sky-500" />
              Processor (CPU)
            </span>
            {/* The temperature is back, but measured this time. It was removed
                when it turned out to be a 54 degC literal identical on every
                machine -- MSAcpi_ThermalZoneTemperature reads UNAVAILABLE on
                consumer hardware. It returns only when LibreHardwareMonitor is
                running to supply it, and the core count holds the space
                otherwise. */}
            <span className="font-mono tabular-nums">
              {[
                hasBoardSensors && hardware.cpuTempC !== null ? `${Math.round(hardware.cpuTempC)}°C` : null,
                hardware.cores.length > 0 ? `${hardware.cores.length} cores` : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          </div>
          <div className="mt-2 flex items-baseline justify-between">
            <span className="font-mono text-2xl font-semibold tabular-nums">
              {hardware.cpuPct}%
            </span>
            <span className="font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
              {hardware.cpuClockGhz.toFixed(2)} GHz
            </span>
          </div>
          <div className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            User {hardware.cpuUserPct}% · Kernel {hardware.cpuSysPct}%
            {hasBoardSensors && hardware.cpuPackageW !== null ? ` · ${Math.round(hardware.cpuPackageW)} W` : ''}
          </div>
        </button>

        <button
          type="button"
          onClick={() => setFocus('ram')}
          className={`rounded-xl border p-4 text-left transition-colors ${tokens.surface} ${
            focus === 'ram' ? 'ring-1 ring-violet-500/60 border-violet-500/60' : ''
          }`}
        >
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span className="inline-flex items-center gap-1.5 font-medium">
              <MemoryStick className="h-3.5 w-3.5 text-violet-500" />
              Memory (RAM)
            </span>
            <span className="font-mono tabular-nums">{ramPct}%</span>
          </div>
          <div className="mt-2 flex items-baseline justify-between">
            <span className="font-mono text-2xl font-semibold tabular-nums">
              {hardware.ramUsedGB.toFixed(1)} GB
            </span>
            <span className="font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
              of {hardware.ramTotalGB.toFixed(0)} GB
            </span>
          </div>
          <div className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            {hardware.ramCachedGB === null && hardware.ramSwapGB === null
              ? 'Collecting'
              : [
                  hardware.ramCachedGB !== null
                    ? `Cached ${hardware.ramCachedGB.toFixed(1)} GB`
                    : null,
                  hardware.ramSwapGB !== null
                    ? `Swap ${hardware.ramSwapGB.toFixed(1)} GB`
                    : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
          </div>
        </button>

        {/* Selectable only when there is a GPU series to select. Without
            nvidia-smi the card still has something true to say -- dedicated
            memory in use is measured either way -- so it stays on the page as a
            plain panel rather than a button that lights no chart. */}
        {React.createElement(
          hasGpuSensors ? 'button' : 'div',
          hasGpuSensors
            ? {
                type: 'button',
                onClick: () => setFocus('gpu'),
                className: `rounded-xl border p-4 text-left transition-colors ${tokens.surface} ${
                  effectiveFocus === 'gpu' ? 'ring-1 ring-emerald-500/60 border-emerald-500/60' : ''
                }`,
              }
            : { className: `rounded-xl border p-4 text-left ${tokens.surface}` },
          <>
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span className="inline-flex items-center gap-1.5 font-medium">
              <MonitorCog className="h-3.5 w-3.5 text-emerald-500" />
              Graphics (GPU)
            </span>
            {/* With nvidia-smi the headline is utilisation, which is what the
                card is being asked. Without it the headline falls back to
                dedicated memory in use, the one GPU figure Windows itself
                publishes honestly. What stood here before either source existed
                was 46 degC, 34 W and a frozen percentage, the same on every
                machine. */}
            <span className="font-mono tabular-nums">
              {hasGpuSensors && hardware.gpuPct !== null ? 'Load' : 'VRAM'}
            </span>
          </div>
          <div className="mt-2 flex items-baseline justify-between">
            <span className="font-mono text-2xl font-semibold tabular-nums">
              {hasGpuSensors && hardware.gpuPct !== null
                ? `${hardware.gpuPct}%`
                : hardware.vramUsedGB === null
                  ? '--'
                  : `${hardware.vramUsedGB.toFixed(1)} GB`}
            </span>
            <span className="font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
              {hasGpuSensors && hardware.gpuPct !== null
                ? [
                    hardware.vramUsedGB !== null && hardware.vramTotalGB !== null
                      ? `${hardware.vramUsedGB.toFixed(1)} / ${hardware.vramTotalGB.toFixed(0)} GB`
                      : null,
                    hardware.gpuTempC !== null ? `${hardware.gpuTempC}°C` : null,
                  ]
                    .filter(Boolean)
                    .join(' · ') || 'in use'
                : 'in use'}
            </span>
          </div>
          <div className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums truncate">
            {hardware.gpuName || 'Collecting'}
            {hasGpuSensors && hardware.gpuClockMhz !== null
              ? ` · ${hardware.gpuClockMhz} MHz`
              : ''}
            {/* The hot spot is the hottest point on the die, several degrees
                above the core temperature nvidia-smi reports, and it is the
                one that throttles. Only LibreHardwareMonitor publishes it. */}
            {hasBoardSensors && hardware.gpuHotSpotTempC !== null
              ? ` · hot spot ${Math.round(hardware.gpuHotSpotTempC)}°C`
              : ''}
          </div>
          </>
        )}

        <button
          type="button"
          onClick={() => setFocus('disk')}
          className={`rounded-xl border p-4 text-left transition-colors ${tokens.surface} ${
            focus === 'disk' ? 'ring-1 ring-amber-500/60 border-amber-500/60' : ''
          }`}
        >
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span className="inline-flex items-center gap-1.5 font-medium">
              <HardDrive className="h-3.5 w-3.5 text-amber-500" />
              NVMe Storage I/O
            </span>
            <span className="font-mono tabular-nums">{diskCapPct}% Full</span>
          </div>
          <div className="mt-2 flex items-baseline justify-between">
            <span className="font-mono text-2xl font-semibold tabular-nums">
              {hardware.diskReadMBs === null || hardware.diskWriteMBs === null
                ? '--'
                : (hardware.diskReadMBs + hardware.diskWriteMBs).toFixed(1)}
            </span>
            <span className="font-mono text-xs text-slate-500 dark:text-slate-400">MB/s</span>
          </div>
          <div className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            {hardware.diskReadMBs === null || hardware.diskWriteMBs === null
              ? 'Collecting'
              : `R ${hardware.diskReadMBs.toFixed(1)} · W ${hardware.diskWriteMBs.toFixed(1)} MB/s`}
          </div>
        </button>
      </div>

      {/* Resource Timeline + Per-Core & NIC Details */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12 items-stretch">
        <section className={`xl:col-span-8 rounded-xl border ${tokens.surface} flex flex-col`}>
          <div className={`flex flex-wrap items-center justify-between gap-3 border-b ${tokens.border} px-4 py-3`}>
            <div>
              <h2 className="text-sm font-semibold">
                {effectiveFocus === 'cpu'
                  ? 'CPU Utilization'
                  : effectiveFocus === 'ram'
                    ? 'Memory Allocation'
                    : effectiveFocus === 'gpu'
                      ? 'GPU Compute Load'
                      : 'Disk Read / Write Throughput'}
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {chartBasisLabel} · {chartSpanLabel}
              </p>
            </div>
            <div className={`inline-flex items-center rounded-md p-0.5 ${tokens.segmentedBg}`}>
              {(
                [
                  { id: 'cpu', label: 'CPU' },
                  { id: 'ram', label: 'RAM' },
                  { id: 'gpu', label: 'GPU' },
                  { id: 'disk', label: 'Disk I/O' },
                ] as const
              )
                // No NVIDIA driver, no GPU readings, so no GPU tab -- an empty
                // chart behind a tab reads as a broken app, not an absent card.
                .filter((tab) => tab.id !== 'gpu' || hasGpuSensors)
                .map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setFocus(tab.id)}
                    className={`rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
                      effectiveFocus === tab.id
                        ? tokens.segmentedActive
                        : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
            </div>
          </div>

          <div ref={wrapRef} className="flex-1 p-3">
            <canvas ref={canvasRef} className="block w-full" />
          </div>
        </section>

        {/* Per-Core Bars + NIC Hardware Telemetry */}
        <section className={`xl:col-span-4 rounded-xl border ${tokens.surface} p-4 flex flex-col justify-between space-y-5`}>
          <div>
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">CPU Logical Cores</h3>
              <span className="font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
                Uptime {formatUptime(hardware.uptimeSeconds)}
              </span>
            </div>

            <div className="mt-3 grid grid-cols-4 gap-2.5">
              {hardware.cores.map((load, idx) => (
                <div key={idx} className="space-y-1">
                  <div className="flex items-center justify-between font-mono text-[10px] text-slate-500 tabular-nums dark:text-slate-400">
                    <span>C{idx}</span>
                    <span>{load}%</span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-xs bg-slate-200 dark:bg-white/10">
                    <div
                      className={`h-full transition-all duration-300 ${
                        load > 80
                          ? 'bg-red-500'
                          : load > 55
                            ? 'bg-amber-500'
                            : 'bg-sky-500'
                      }`}
                      style={{ width: `${load}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className={`border-t ${tokens.border} pt-4`}>
            <div className="flex items-center gap-2 text-sm font-semibold">
              <Network className="h-4 w-4 text-sky-500" />
              Network Interface Hardware
            </div>
            <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {hardware.nicName} · {hardware.nicLinkMbps / 1000} Gbps Full Duplex
            </div>

            <div className="mt-3 grid grid-cols-2 gap-3 text-xs">
              <div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">Live RX / TX</div>
                <div className="mt-0.5 font-mono font-medium tabular-nums">
                  {formatSpeed(currentInBps)} / {formatSpeed(currentOutBps)}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">Packets/sec</div>
                <div className="mt-0.5 font-mono font-medium tabular-nums">
                  {hardware.packetsInPerSec === null || hardware.packetsOutPerSec === null
                    ? 'Collecting'
                    : `${hardware.packetsInPerSec.toLocaleString()} in · ${hardware.packetsOutPerSec.toLocaleString()} out`}
                </div>
              </div>
              <div>
                {/* Adapter discards since the interface came up -- a lifetime
                    count, not a rate, so it is labelled as one. It used to be a
                    literal zero that no poll ever wrote to. */}
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  Discarded (since link up)
                </div>
                <div
                  className={`mt-0.5 font-mono font-medium tabular-nums ${
                    (hardware.packetDrops ?? 0) > 0
                      ? 'text-amber-600 dark:text-amber-400'
                      : 'text-emerald-600 dark:text-emerald-400'
                  }`}
                >
                  {hardware.packetDrops === null
                    ? 'Collecting'
                    : `${hardware.packetDrops.toLocaleString()} packets`}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">Storage Volume</div>
                <div className="mt-0.5 font-mono font-medium tabular-nums">
                  {hardware.diskUsedGB} / {hardware.diskTotalGB} GB
                </div>
              </div>
            </div>
          </div>

          {/* Board sensors, and only when there is a source for them. Windows
              exposes none of these without a kernel driver, which this app does
              not ship, so the whole block is absent on most machines rather
              than showing dashes. The caption covers the CPU and GPU readings
              on the cards above too -- they come from the same place, and they
              appear and disappear together. */}
          {hasBoardSensors && (
            <div>
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold">Board Sensors</h3>
                <Thermometer className="h-3.5 w-3.5 text-rose-500" />
              </div>
              <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                CPU, board, GPU hot spot and drive temperatures come from
                LibreHardwareMonitor, running separately on this machine
              </p>
              <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 text-xs">
                {hardware.vrmTempC !== null && (
                  <div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">VRM</div>
                    <div className="mt-0.5 font-mono font-medium tabular-nums">
                      {hardware.vrmTempC}&deg;C
                    </div>
                  </div>
                )}
                {hardware.pchTempC !== null && (
                  <div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">Chipset (PCH)</div>
                    <div className="mt-0.5 font-mono font-medium tabular-nums">
                      {hardware.pchTempC}&deg;C
                    </div>
                  </div>
                )}
                {hardware.systemDriveTempC !== null && (
                  <div className="col-span-2">
                    <div
                      className="truncate text-[11px] text-slate-500 dark:text-slate-400"
                      title={hardware.systemDriveName || undefined}
                    >
                      System drive{hardware.systemDriveName ? ` · ${hardware.systemDriveName}` : ''}
                    </div>
                    <div className="mt-0.5 font-mono font-medium tabular-nums">
                      {hardware.systemDriveTempC}&deg;C
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Top Resource-Consuming Processes */}
      <section className={`rounded-xl border ${tokens.surface} overflow-hidden`}>
        <div className={`flex flex-wrap items-center justify-between gap-3 border-b ${tokens.border} px-4 py-3`}>
          <h2 className="text-sm font-semibold">Process Resource Utilization</h2>
          <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
            <ArrowUpDown className="h-3.5 w-3.5" />
            <span>Sort by:</span>
            {(
              [
                { id: 'cpuPct', label: 'CPU' },
                { id: 'ramMB', label: 'Memory' },
                { id: 'diskMBs', label: 'Disk' },
                { id: 'netBps', label: 'Network' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setSortBy(opt.id)}
                className={`rounded px-2 py-0.5 text-xs font-medium transition-colors ${
                  sortBy === opt.id
                    ? 'text-sky-600 dark:text-sky-400 underline underline-offset-4'
                    : 'hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className={`border-b ${tokens.border} text-slate-500 dark:text-slate-400`}>
                <th className="py-2.5 pl-4 pr-3 font-medium">Process</th>
                <th className="px-3 py-2.5 font-medium text-right">PID</th>
                <th className="px-3 py-2.5 font-medium text-right">CPU %</th>
                <th className="px-3 py-2.5 font-medium text-right">Memory</th>
                <th className="px-3 py-2.5 font-medium text-right">Disk I/O</th>
                <th className="py-2.5 pl-3 pr-4 font-medium text-right">Network</th>
              </tr>
            </thead>
            <tbody className={`divide-y ${tokens.divider}`}>
              {sortedProcesses.map((proc) => (
                <tr key={proc.id} className={`transition-colors ${tokens.rowHover}`}>
                  <td className="py-2.5 pl-4 pr-3">
                    {proc.appId ? (
                      <button
                        type="button"
                        onClick={() => onInspectApp(proc.appId!)}
                        className="text-left group"
                      >
                        <div className="flex items-center gap-1.5">
                          {proc.suspicious && (
                            <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-red-500" />
                          )}
                          <span className="font-medium group-hover:text-sky-600 dark:group-hover:text-sky-400">
                            {proc.name}
                          </span>
                        </div>
                        <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                          {proc.binaryName}
                        </div>
                      </button>
                    ) : (
                      <div>
                        <div className="font-medium">{proc.name}</div>
                        <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                          {proc.binaryName}
                        </div>
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    {proc.pid}
                  </td>
                  <td
                    className={`px-3 py-2.5 text-right font-mono tabular-nums font-medium ${
                      proc.cpuPct > 25 ? 'text-red-600 dark:text-red-400' : ''
                    }`}
                  >
                    {proc.cpuPct.toFixed(1)}%
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                    {proc.ramMB >= 1024
                      ? `${(proc.ramMB / 1024).toFixed(2)} GB`
                      : `${proc.ramMB} MB`}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400">
                    {proc.diskMBs.toFixed(1)} MB/s
                  </td>
                  <td className="py-2.5 pl-3 pr-4 text-right font-mono tabular-nums text-sky-600 dark:text-sky-400">
                    {formatSpeed(proc.netBps)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
