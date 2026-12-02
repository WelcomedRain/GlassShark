import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, Maximize2, ShieldAlert } from 'lucide-react';
import { ThemeTokens } from '../types/theme';
import { formatSpeed, useSpeedUnit } from '../utils/format';

export interface WindowSize {
  width: number;
  height: number;
}

interface ResizableDesktopWindowProps {
  storageKey: string;
  defaultSize: WindowSize;
  minWidth?: number;
  minHeight?: number;
  isFullscreen: boolean;
  isMinimized: boolean;
  modeLabel: string;
  currentInBps: number;
  currentOutBps: number;
  unreadAlertsCount: number;
  activeThreatCount: number;
  tokens: ThemeTokens;
  onRestore: () => void;
  onOpenExpanded?: () => void;
  children: React.ReactNode;
}

function loadWindowSize(key: string, fallback: WindowSize): WindowSize {
  try {
    const raw = localStorage.getItem(key);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<WindowSize>;
      if (
        typeof parsed.width === 'number' &&
        typeof parsed.height === 'number' &&
        Number.isFinite(parsed.width) &&
        Number.isFinite(parsed.height)
      ) {
        return { width: parsed.width, height: parsed.height };
      }
    }
  } catch {
    // ignore storage errors
  }
  return fallback;
}

export const ResizableDesktopWindow: React.FC<ResizableDesktopWindowProps> = ({
  storageKey,
  defaultSize,
  minWidth = 640,
  minHeight = 400,
  isFullscreen,
  isMinimized,
  modeLabel,
  currentInBps,
  currentOutBps,
  unreadAlertsCount,
  activeThreatCount,
  tokens,
  onRestore,
  onOpenExpanded,
  children,
}) => {
  useSpeedUnit();
  const [size, setSize] = useState<WindowSize>(() => loadWindowSize(storageKey, defaultSize));
  const [isDragging, setIsDragging] = useState(false);
  const [viewport, setViewport] = useState(() => ({
    w: typeof window !== 'undefined' ? window.innerWidth : 1440,
    h: typeof window !== 'undefined' ? window.innerHeight : 900,
  }));

  const dragRef = useRef<{
    edge: 'right' | 'left' | 'bottom' | 'corner';
    startX: number;
    startY: number;
    startW: number;
    startH: number;
  } | null>(null);

  useEffect(() => {
    const onResize = () => {
      setViewport({ w: window.innerWidth, h: window.innerHeight });
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(size));
    } catch {
      // ignore storage errors
    }
  }, [storageKey, size]);

  const maxW = Math.max(minWidth, viewport.w - 32);
  const maxH = Math.max(minHeight, viewport.h - 32);
  const clampedWidth = Math.min(maxW, Math.max(minWidth, size.width));
  const clampedHeight = Math.min(maxH, Math.max(minHeight, size.height));

  const startResize = useCallback(
    (edge: 'right' | 'left' | 'bottom' | 'corner', e: React.PointerEvent) => {
      e.preventDefault();
      e.stopPropagation();
      dragRef.current = {
        edge,
        startX: e.clientX,
        startY: e.clientY,
        startW: clampedWidth,
        startH: clampedHeight,
      };
      setIsDragging(true);

      const onPointerMove = (ev: PointerEvent) => {
        const drag = dragRef.current;
        if (!drag) return;
        const dx = ev.clientX - drag.startX;
        const dy = ev.clientY - drag.startY;
        const currentMaxW = Math.max(minWidth, window.innerWidth - 32);
        const currentMaxH = Math.max(minHeight, window.innerHeight - 32);

        let nextW = drag.startW;
        let nextH = drag.startH;

        if (drag.edge === 'right' || drag.edge === 'corner') {
          // Window is horizontally centered, so dragging right edge expands symmetrically or cleanly
          nextW = Math.round(Math.min(currentMaxW, Math.max(minWidth, drag.startW + dx * 2)));
        } else if (drag.edge === 'left') {
          nextW = Math.round(Math.min(currentMaxW, Math.max(minWidth, drag.startW - dx * 2)));
        }

        if (drag.edge === 'bottom' || drag.edge === 'corner') {
          nextH = Math.round(Math.min(currentMaxH, Math.max(minHeight, drag.startH + dy * 2)));
        }

        setSize({ width: nextW, height: nextH });
      };

      const onPointerUp = () => {
        dragRef.current = null;
        setIsDragging(false);
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
      };

      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp);
    },
    [clampedWidth, clampedHeight, minWidth, minHeight]
  );

  // Minimized to taskbar dock state
  if (isMinimized) {
    return (
      <div className={`min-h-screen w-full transition-colors duration-200 ${tokens.pageBg}`}>
        <div className="fixed bottom-4 left-1/2 z-50 -translate-x-1/2 max-w-[calc(100vw-1.5rem)]">
          <div
            className={`flex items-center gap-3 rounded-xl border px-3.5 py-2.5 shadow-2xl backdrop-blur-xl ${tokens.surface}`}
          >
            <button
              type="button"
              onClick={onRestore}
              className="flex items-center gap-3 text-left group"
              title="Restore GlassShark window to its previous size"
            >
              <div className="flex flex-col">
                <span className="text-xs font-bold tracking-tight group-hover:text-sky-500 transition-colors whitespace-nowrap">
                  GlassShark{' '}
                  <span className="font-normal text-slate-500 dark:text-slate-400">
                    · {modeLabel}
                  </span>
                </span>
                <div className="mt-0.5 flex items-center gap-2.5 font-mono text-[11px] tabular-nums">
                  <span className="text-sky-600 dark:text-sky-400">
                    In {formatSpeed(currentInBps)}
                  </span>
                  <span className="text-amber-600 dark:text-amber-400">
                    Out {formatSpeed(currentOutBps)}
                  </span>
                </div>
              </div>
            </button>

            {activeThreatCount > 0 && (
              <span className="inline-flex items-center gap-1 text-xs font-semibold text-red-600 dark:text-red-400 whitespace-nowrap">
                <ShieldAlert className="h-3.5 w-3.5" />
                <span className="font-mono tabular-nums">{activeThreatCount}</span>
              </span>
            )}

            {unreadAlertsCount > 0 && (
              <span className="inline-flex items-center gap-1 text-xs font-semibold text-red-600 dark:text-red-400 whitespace-nowrap">
                <Bell className="h-3.5 w-3.5" />
                <span className="font-mono tabular-nums">{unreadAlertsCount}</span>
              </span>
            )}

            <div className={`h-5 w-px ${tokens.isDark ? 'bg-white/10' : 'bg-slate-200'}`} />

            <button
              type="button"
              onClick={onRestore}
              className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-3 py-1.5 text-xs font-medium text-white whitespace-nowrap hover:bg-sky-500 transition-colors"
            >
              <Maximize2 className="h-3.5 w-3.5" />
              Restore
            </button>

            {onOpenExpanded && (
              <button
                type="button"
                onClick={onOpenExpanded}
                className={`rounded-md border px-2.5 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${tokens.border} hover:bg-slate-100 dark:hover:bg-white/10`}
              >
                Expand
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  const isNativeElectron =
    typeof window !== 'undefined' && Boolean(window.glasssharkDesktop?.isDesktop);

  // Inside native Electron desktop app: the OS window itself is resizable, so fill 100% fluidly
  if (isNativeElectron) {
    return (
      <div className={`h-screen w-full flex flex-col overflow-hidden ${tokens.pageBg}`}>
        <div
          className="flex h-8 shrink-0 items-center gap-2 border-b border-slate-600/60 bg-[#334155] px-3 text-slate-100 select-none"
          style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
        >
          <span className="h-2 w-2 shrink-0 rounded-full bg-sky-400" />
          <span className="truncate pr-36 text-[11px] font-medium tracking-tight text-slate-100/95">
            GlassShark — Network Monitor &amp; Firewall
          </span>
        </div>
        {children}
      </div>
    );
  }

  // Fullscreen mode: fills viewport directly
  if (isFullscreen) {
    return <>{children}</>;
  }

  // Dynamically sized desktop window mode (browser preview)
  return (
    <div
      className={`min-h-screen w-full flex items-center justify-center p-4 transition-colors duration-200 ${tokens.pageBg}`}
    >
      <div
        style={{ width: clampedWidth, height: clampedHeight }}
        className={`relative flex flex-col rounded-xl border shadow-2xl overflow-hidden ${tokens.surface} ${
          isDragging ? 'select-none ring-2 ring-sky-500/40' : ''
        }`}
      >
        {/* Inner scrollable or flex content */}
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">{children}</div>

        {/* Live dimension readout while resizing */}
        {isDragging && (
          <div className="pointer-events-none absolute bottom-3 right-5 z-40 rounded-md bg-slate-900/90 px-2 py-1 font-mono text-[11px] font-medium text-white tabular-nums shadow-lg dark:bg-slate-100 dark:text-slate-900">
            {clampedWidth} × {clampedHeight}
          </div>
        )}

        {/* Left edge resize handle */}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize window width from left edge"
          onPointerDown={(e) => startResize('left', e)}
          className="absolute inset-y-3 left-0 w-2 cursor-ew-resize z-30 hover:bg-sky-500/20 transition-colors"
        />

        {/* Right edge resize handle */}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize window width from right edge"
          onPointerDown={(e) => startResize('right', e)}
          className="absolute inset-y-3 right-0 w-2 cursor-ew-resize z-30 hover:bg-sky-500/20 transition-colors"
        />

        {/* Bottom edge resize handle */}
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize window height from bottom edge"
          onPointerDown={(e) => startResize('bottom', e)}
          className="absolute inset-x-3 bottom-0 h-2 cursor-ns-resize z-30 hover:bg-sky-500/20 transition-colors"
        />

        {/* Bottom-right corner resize grip */}
        <div
          role="separator"
          aria-label="Resize window diagonally"
          title="Drag to resize window"
          onPointerDown={(e) => startResize('corner', e)}
          className="absolute bottom-0 right-0 h-5 w-5 cursor-nwse-resize z-40 flex items-end justify-end p-1 group"
        >
          <svg
            viewBox="0 0 12 12"
            className="h-3 w-3 text-slate-400 group-hover:text-sky-500 transition-colors"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          >
            <line x1="4" y1="11" x2="11" y2="4" />
            <line x1="8" y1="11" x2="11" y2="8" />
          </svg>
        </div>
      </div>
    </div>
  );
};
