import React, { useEffect, useRef } from 'react';
import {
  ArrowDown,
  ArrowUp,
  BellOff,
  Maximize2,
  Palette,
  PanelTop,
  Pause,
  Play,
  ShieldAlert,
} from 'lucide-react';
import { FirewallMode, TrafficPoint } from '../types/network';
import { ThemeTokens, ViewDensityMode } from '../types/theme';
import { formatSpeed, useSpeedUnit } from '../utils/format';
import { LanOffIcon, LanOnIcon } from './LanPauseIcons';

interface CompactTrafficBarProps {
  history: TrafficPoint[];
  currentInBps: number;
  currentOutBps: number;
  activeThreatCount: number;
  firewallMode: FirewallMode;
  isPaused: boolean;
  isSnoozed: boolean;
  snoozeRemainingSec: number | null;
  tokens: ThemeTokens;
  onSetDensity: (mode: ViewDensityMode) => void;
  onTogglePause: () => void;
  onResumeFromSnooze: () => void;
  onBlockAllSuspicious: () => void;
  onToggleLockdown: () => void;
  onOpenDesigns: () => void;
}

function formatSnoozeCountdown(sec: number | null): string {
  if (sec === null) return '';
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export const CompactTrafficBar: React.FC<CompactTrafficBarProps> = ({
  history,
  currentInBps,
  currentOutBps,
  activeThreatCount,
  firewallMode,
  isPaused,
  isSnoozed,
  snoozeRemainingSec,
  tokens,
  onSetDensity,
  onTogglePause,
  onResumeFromSnooze,
  onBlockAllSuspicious,
  onToggleLockdown,
  onOpenDesigns,
}) => {
  useSpeedUnit();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;

    const draw = () => {
      const width = Math.max(160, Math.floor(wrap.clientWidth));
      const height = 44;
      const dpr = window.devicePixelRatio || 1;
      canvas.width = width * dpr;
      canvas.height = height * dpr;
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;

      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      const slice = history.slice(-64);
      if (slice.length < 2) return;

      let maxVal = 64_000;
      for (const pt of slice) {
        if (pt.totalInBps > maxVal) maxVal = pt.totalInBps;
        if (pt.totalOutBps > maxVal) maxVal = pt.totalOutBps;
      }
      const yMax = maxVal * 1.15;

      const xAt = (i: number) => (i / (slice.length - 1)) * width;
      const yAt = (v: number) => height - 4 - Math.min(1, v / yMax) * (height - 8);

      const drawWave = (
        values: number[],
        stroke: string,
        fillTop: string,
        fillBottom: string
      ) => {
        ctx.beginPath();
        ctx.moveTo(xAt(0), height);
        ctx.lineTo(xAt(0), yAt(values[0]));
        for (let i = 1; i < values.length; i++) {
          const px = xAt(i - 1);
          const py = yAt(values[i - 1]);
          const cx = xAt(i);
          const cy = yAt(values[i]);
          const mx = (px + cx) / 2;
          ctx.bezierCurveTo(mx, py, mx, cy, cx, cy);
        }
        ctx.lineTo(xAt(values.length - 1), height);
        ctx.closePath();

        const grad = ctx.createLinearGradient(0, 0, 0, height);
        grad.addColorStop(0, fillTop);
        grad.addColorStop(1, fillBottom);
        ctx.fillStyle = grad;
        ctx.fill();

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
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 1.6;
        ctx.stroke();
      };

      drawWave(
        slice.map((p) => p.totalInBps),
        tokens.graphColors.inbound,
        tokens.graphColors.inboundTop,
        tokens.graphColors.inboundBottom
      );
      drawWave(
        slice.map((p) => p.totalOutBps),
        tokens.graphColors.outbound,
        tokens.graphColors.outboundTop,
        tokens.graphColors.outboundBottom
      );

      slice.forEach((p, idx) => {
        if (p.markers.length === 0) return;
        const x = xAt(idx);
        const sev = p.markers[0].severity;
        ctx.fillStyle =
          sev === 'critical' ? '#EF4444' : sev === 'warning' ? '#F59E0B' : '#38BDF8';
        ctx.fillRect(x - 1, 0, 2, 6);
      });
    };

    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [history, tokens]);

  const isLockdown = firewallMode === 'block-all';
  const isNativeElectron =
    typeof window !== 'undefined' && Boolean(window.glasssharkDesktop?.isDesktop);

  const barInner = (
    <div className="flex flex-wrap items-center gap-3 w-full">
      <div className="flex items-center gap-2 shrink-0 pr-2 border-r border-slate-200 dark:border-white/10">
        <span className="text-sm font-bold tracking-tight">GlassShark</span>
      </div>

      <div ref={wrapRef} className="min-w-[140px] flex-1 h-11">
        <canvas ref={canvasRef} className="block h-11 w-full" />
      </div>

      <div className="flex items-center gap-3.5 shrink-0 border-l border-slate-200 pl-3.5 dark:border-white/10">
        <div>
          <div className="flex items-center gap-1 text-[10px] text-slate-500 dark:text-slate-400">
            <ArrowDown className="h-3 w-3 text-sky-500" />
            In
          </div>
          <div className="font-mono text-xs font-semibold text-sky-600 tabular-nums dark:text-sky-400 whitespace-nowrap">
            {formatSpeed(currentInBps)}
          </div>
        </div>
        <div>
          <div className="flex items-center gap-1 text-[10px] text-slate-500 dark:text-slate-400">
            <ArrowUp className="h-3 w-3 text-amber-500" />
            Out
          </div>
          <div className="font-mono text-xs font-semibold text-amber-600 tabular-nums dark:text-amber-400 whitespace-nowrap">
            {formatSpeed(currentOutBps)}
          </div>
        </div>
      </div>

      <div className="flex items-center gap-1.5 shrink-0 border-l border-slate-200 pl-3.5 dark:border-white/10">
        {activeThreatCount > 0 ? (
          <button
            type="button"
            onClick={onBlockAllSuspicious}
            className="inline-flex items-center gap-1.5 rounded-md bg-red-600 px-2.5 py-1.5 text-xs font-medium text-white whitespace-nowrap transition-colors hover:bg-red-500"
          >
            <ShieldAlert className="h-3.5 w-3.5" />
            Block {activeThreatCount}
          </button>
        ) : (
          <button
            type="button"
            onClick={onToggleLockdown}
            className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
              isLockdown
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300'
                : 'border-slate-300 text-slate-700 hover:border-amber-500/50 hover:text-amber-700 dark:border-white/15 dark:text-slate-300 dark:hover:text-amber-300'
            }`}
            title={
              isLockdown
                ? 'Resume normal outbound Internet traffic on this PC'
                : 'Temporarily pause all outbound PC network traffic without changing app rules'
            }
          >
            {isLockdown ? (
              <>
                <LanOnIcon className="h-3.5 w-3.5" />
                Resume Internet
              </>
            ) : (
              <>
                <LanOffIcon className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
                Pause Internet
              </>
            )}
          </button>
        )}

        {isSnoozed && (
          <button
            type="button"
            onClick={onResumeFromSnooze}
            className="inline-flex items-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-xs font-medium text-amber-700 whitespace-nowrap transition-colors hover:bg-amber-500/20 dark:text-amber-300"
            title="Click to resume monitoring"
          >
            <BellOff className="h-3.5 w-3.5" />
            <span className="font-mono tabular-nums">
              {snoozeRemainingSec !== null
                ? `Snoozed ${formatSnoozeCountdown(snoozeRemainingSec)}`
                : 'Snoozed'}
            </span>
          </button>
        )}

        <button
          type="button"
          onClick={onTogglePause}
          className="rounded-md border border-slate-200 p-1.5 text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/10"
          aria-label={isPaused ? 'Resume live traffic' : 'Pause live traffic'}
          title={isPaused ? 'Resume' : 'Pause'}
        >
          {isPaused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
        </button>

        <button
          type="button"
          onClick={onOpenDesigns}
          className="rounded-md border border-slate-200 p-1.5 text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/10"
          aria-label="Design layouts and themes"
          title="Designs & Themes"
        >
          <Palette className="h-3.5 w-3.5" />
        </button>

        <button
          type="button"
          onClick={() => onSetDensity('focus')}
          className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 whitespace-nowrap transition-colors hover:bg-slate-100 dark:border-white/10 dark:text-slate-200 dark:hover:bg-white/10"
          title="Open Focus widget view"
        >
          <PanelTop className="h-3.5 w-3.5" />
          Focus
        </button>

        <button
          type="button"
          onClick={() => onSetDensity('expanded')}
          className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white whitespace-nowrap transition-colors hover:bg-slate-800 dark:bg-sky-600 dark:hover:bg-sky-500"
        >
          <Maximize2 className="h-3.5 w-3.5" />
          Normal
        </button>
      </div>
    </div>
  );

  if (isNativeElectron) {
    return (
      <div className={`h-screen w-full overflow-hidden flex flex-col ${tokens.surface}`}>
        {/* Slim draggable title strip clear of Windows min/max/close overlay */}
        <div
          className="h-8 shrink-0 flex items-center px-3 border-b border-slate-200/70 dark:border-white/10 select-none"
          style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
        >
          <span className="text-[10px] font-medium tracking-wide uppercase text-slate-400 dark:text-slate-500">
            GlassShark · Compact Bar
          </span>
        </div>
        <div className="flex-1 min-h-0 flex items-center px-3.5 py-2">{barInner}</div>
      </div>
    );
  }

  return (
    <div className={`min-h-screen w-full ${tokens.pageBg} flex flex-col items-center justify-center px-4 py-8`}>
      <div
        className={`w-full max-w-5xl rounded-xl border ${tokens.surface} px-4 py-3 shadow-xl transition-all`}
      >
        {barInner}
      </div>

      <p className="mt-4 text-xs text-slate-500 dark:text-slate-400">
        Compact traffic bar active · Switch to Focus or Normal, or press Esc to return.
      </p>
    </div>
  );
};
