import React from 'react';
import { Check, X } from 'lucide-react';
import {
  DESIGN_LAYOUTS,
  DESIGN_THEMES,
  DesignLayoutId,
  DesignThemeId,
} from '../types/theme';

interface DesignGalleryModalProps {
  open: boolean;
  activeLayout: DesignLayoutId;
  activeTheme: DesignThemeId;
  onSelectLayout: (id: DesignLayoutId) => void;
  onSelectTheme: (id: DesignThemeId) => void;
  onClose: () => void;
}

export const DesignGalleryModal: React.FC<DesignGalleryModalProps> = ({
  open,
  activeLayout,
  activeTheme,
  onSelectLayout,
  onSelectTheme,
  onClose,
}) => {
  if (!open) return null;

  const currentThemeObj =
    DESIGN_THEMES.find((t) => t.id === activeTheme) ?? DESIGN_THEMES[0];
  const p = currentThemeObj.preview;

  const renderLayoutDiagram = (layoutId: DesignLayoutId) => {
    if (layoutId === 'horizon') {
      return (
        <div
          className="h-36 w-full p-2.5 flex flex-col gap-2"
          style={{ backgroundColor: p.canvas }}
        >
          {/* Top horizontal tab bar */}
          <div
            className="flex items-center justify-between rounded border px-2 py-1"
            style={{ backgroundColor: p.surface, borderColor: p.border }}
          >
            <span className="text-[8px] font-bold" style={{ color: p.text }}>
              GlassShark
            </span>
            <div className="flex items-center gap-1.5">
              <span className="text-[7px] font-semibold" style={{ color: p.series[0] }}>
                Graph
              </span>
              <span className="text-[7px]" style={{ color: p.muted }}>
                Firewall
              </span>
              <span className="text-[7px]" style={{ color: p.muted }}>
                Scanner
              </span>
            </div>
            <span className="h-2 w-6 rounded-xs bg-red-500/80" />
          </div>

          {/* Full-width graph card */}
          <div
            className="flex-1 rounded border p-1.5 flex flex-col justify-end"
            style={{ backgroundColor: p.surface, borderColor: p.border }}
          >
            <svg viewBox="0 0 180 34" className="h-9 w-full" preserveAspectRatio="none">
              <path
                d="M0 34 L0 20 C30 14, 60 22, 95 10 C125 4, 150 16, 180 8 L180 34 Z"
                fill={p.series[0]}
                fillOpacity="0.25"
              />
              <path
                d="M0 20 C30 14, 60 22, 95 10 C125 4, 150 16, 180 8"
                fill="none"
                stroke={p.series[0]}
                strokeWidth="1.4"
              />
            </svg>
          </div>

          {/* Bottom 2-column split */}
          <div className="grid grid-cols-12 gap-1.5 h-8">
            <div
              className="col-span-7 rounded border"
              style={{ backgroundColor: p.surface, borderColor: p.border }}
            />
            <div
              className="col-span-5 rounded border"
              style={{ backgroundColor: p.surface, borderColor: p.border }}
            />
          </div>
        </div>
      );
    }

    if (layoutId === 'rail') {
      return (
        <div
          className="h-36 w-full p-2.5 flex gap-2"
          style={{ backgroundColor: p.canvas }}
        >
          {/* Left vertical navigation rail */}
          <div
            className="w-12 shrink-0 rounded border p-1.5 flex flex-col justify-between"
            style={{ backgroundColor: p.surface, borderColor: p.border }}
          >
            <div className="space-y-1.5">
              <div className="text-[7px] font-bold truncate" style={{ color: p.text }}>
                GS
              </div>
              <div className="h-1.5 w-full rounded-xs" style={{ backgroundColor: p.series[0] }} />
              <div className="h-1.5 w-7 rounded-xs" style={{ backgroundColor: p.border }} />
              <div className="h-1.5 w-8 rounded-xs" style={{ backgroundColor: p.border }} />
              <div className="h-1.5 w-6 rounded-xs" style={{ backgroundColor: p.border }} />
            </div>
            <div className="h-1.5 w-full rounded-xs bg-red-500/70" />
          </div>

          {/* Cockpit split: Graph + Apps left, Docked Hosts right */}
          <div className="flex-1 grid grid-cols-12 gap-1.5">
            <div className="col-span-8 flex flex-col gap-1.5">
              <div
                className="flex-1 rounded border p-1.5 flex flex-col justify-end"
                style={{ backgroundColor: p.surface, borderColor: p.border }}
              >
                <svg viewBox="0 0 120 34" className="h-10 w-full" preserveAspectRatio="none">
                  <path
                    d="M0 34 L0 22 C24 12, 48 24, 72 11 C96 4, 108 16, 120 12 L120 34 Z"
                    fill={p.series[1]}
                    fillOpacity="0.28"
                  />
                  <path
                    d="M0 22 C24 12, 48 24, 72 11 C96 4, 108 16, 120 12"
                    fill="none"
                    stroke={p.series[1]}
                    strokeWidth="1.4"
                  />
                </svg>
              </div>
              <div
                className="h-9 rounded border"
                style={{ backgroundColor: p.surface, borderColor: p.border }}
              />
            </div>
            <div
              className="col-span-4 rounded border p-1.5 space-y-1.5"
              style={{ backgroundColor: p.surface, borderColor: p.border }}
            >
              <div className="h-1.5 w-10 rounded-xs" style={{ backgroundColor: p.series[0] }} />
              <div className="h-1.5 w-full rounded-xs" style={{ backgroundColor: p.border }} />
              <div className="h-1.5 w-8 rounded-xs" style={{ backgroundColor: p.border }} />
              <div className="h-1.5 w-full rounded-xs" style={{ backgroundColor: p.border }} />
            </div>
          </div>
        </div>
      );
    }

    // instrument: Top-center pill deck between title & view selectors + open hairline canvas
    return (
      <div
        className="h-36 w-full p-2.5 flex flex-col justify-between"
        style={{ backgroundColor: p.canvas }}
      >
        {/* Top bar with centered floating Instrument Deck pill */}
        <div
          className="flex items-center justify-between gap-1 border-b pb-1.5"
          style={{ borderColor: p.border }}
        >
          <span className="text-[8px] font-bold shrink-0" style={{ color: p.text }}>
            GlassShark
          </span>
          <div
            className="inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5"
            style={{ backgroundColor: p.surface, borderColor: p.border }}
          >
            <span className="h-1.5 w-3.5 rounded-full" style={{ backgroundColor: p.series[0] }} />
            <span className="h-1.5 w-2.5 rounded-full" style={{ backgroundColor: p.muted }} />
            <span className="h-1.5 w-2.5 rounded-full" style={{ backgroundColor: p.muted }} />
            <span className="h-1.5 w-2.5 rounded-full" style={{ backgroundColor: p.muted }} />
          </div>
          <span className="h-2 w-5 rounded-xs" style={{ backgroundColor: p.border }} />
        </div>

        {/* Oversized metric strip */}
        <div className="flex items-center justify-between px-0.5 pt-1 font-mono text-[8px]">
          <span style={{ color: p.series[0] }}>1.42 MB/s</span>
          <span style={{ color: p.series[3] }}>284 KB/s</span>
          <span style={{ color: p.text }}>45</span>
        </div>

        {/* Open borderless full-bleed waveform */}
        <div className="flex-1 flex items-end pt-1">
          <svg viewBox="0 0 180 42" className="h-14 w-full" preserveAspectRatio="none">
            <line x1="0" y1="21" x2="180" y2="21" stroke={p.border} strokeWidth="0.6" />
            <path
              d="M0 42 L0 26 C30 16, 55 28, 88 12 C120 2, 150 20, 180 10 L180 42 Z"
              fill={p.series[2]}
              fillOpacity="0.22"
            />
            <path
              d="M0 26 C30 16, 55 28, 88 12 C120 2, 150 20, 180 10"
              fill="none"
              stroke={p.series[2]}
              strokeWidth="1.5"
            />
          </svg>
        </div>
      </div>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl max-h-[90vh] overflow-y-auto rounded-xl border border-slate-200 bg-white text-slate-900 shadow-2xl dark:border-white/10 dark:bg-[#0E131D] dark:text-slate-100"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Interface Design and Color Themes"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-6 py-4 dark:border-white/10">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Design Layouts &amp; Color Themes
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Switch between three structural interface designs and pair any layout with your preferred color theme.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1.5 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-slate-100"
            aria-label="Close design gallery"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-6 space-y-6">
          {/* Section 1: Structural Interface Designs */}
          <div>
            <div className="mb-3 flex items-baseline justify-between">
              <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                1. Interface Layout Design
              </h3>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                Changes navigation architecture, spatial hierarchy, and surface framing
              </span>
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              {DESIGN_LAYOUTS.map((layout) => {
                const isSelected = activeLayout === layout.id;
                return (
                  <button
                    key={layout.id}
                    type="button"
                    onClick={() => onSelectLayout(layout.id)}
                    className={`group flex flex-col overflow-hidden rounded-lg border text-left transition-all ${
                      isSelected
                        ? 'border-sky-500 ring-1 ring-sky-500/40'
                        : 'border-slate-200 hover:border-slate-400 dark:border-white/10 dark:hover:border-white/25'
                    }`}
                  >
                    {renderLayoutDiagram(layout.id)}

                    <div className="flex flex-1 flex-col justify-between p-3.5 bg-white dark:bg-[#121824] border-t border-slate-200 dark:border-white/[0.07]">
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                            {layout.name}
                          </span>
                          {isSelected && (
                            <span className="inline-flex items-center gap-1 text-xs font-medium text-sky-600 dark:text-sky-400">
                              <Check className="h-3.5 w-3.5" />
                              Active
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                          {layout.subtitle}
                        </div>
                        <p className="mt-2 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                          {layout.description}
                        </p>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Section 2: Color Themes */}
          <div className="border-t border-slate-200 pt-5 dark:border-white/10">
            <div className="mb-3 flex items-baseline justify-between">
              <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                2. Color Theme
              </h3>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                Applies across any layout design above
              </span>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              {DESIGN_THEMES.map((theme) => {
                const isSelected = activeTheme === theme.id;
                const tp = theme.preview;
                return (
                  <button
                    key={theme.id}
                    type="button"
                    onClick={() => onSelectTheme(theme.id)}
                    className={`flex items-center justify-between gap-3 rounded-lg border p-3.5 text-left transition-all ${
                      isSelected
                        ? 'border-sky-500 ring-1 ring-sky-500/40 bg-sky-50/40 dark:bg-sky-950/20'
                        : 'border-slate-200 hover:border-slate-400 dark:border-white/10 dark:hover:border-white/25'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                          {theme.name}
                        </span>
                        {isSelected && (
                          <Check className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400" />
                        )}
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                        {theme.tagline}
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <span
                        className="h-5 w-5 rounded border"
                        style={{ backgroundColor: tp.canvas, borderColor: tp.border }}
                        title="Canvas"
                      />
                      <span
                        className="h-5 w-2.5 rounded-xs"
                        style={{ backgroundColor: tp.series[0] }}
                      />
                      <span
                        className="h-5 w-2.5 rounded-xs"
                        style={{ backgroundColor: tp.series[1] }}
                      />
                      <span
                        className="h-5 w-2.5 rounded-xs"
                        style={{ backgroundColor: tp.series[3] }}
                      />
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
