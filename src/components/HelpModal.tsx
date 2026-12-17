import React, { useEffect, useRef } from 'react';
import { BookOpen, X } from 'lucide-react';
import {
  MEASUREMENT_BASIS,
  MEASUREMENT_BASIS_ORDER,
  MEASUREMENT_PRINCIPLES,
} from '../content/measurementBasis';
import type { ActiveTab } from '../types/network';

interface HelpModalProps {
  open: boolean;
  onClose: () => void;
  /** Scroll straight to this page's entry — set when opened from its legend. */
  focusTab?: ActiveTab | null;
}

/**
 * How GlassShark measures what it shows.
 *
 * Every word of the per-page table comes from `measurementBasis.ts`, which the
 * in-app legends also read. Nothing here is written twice, so this panel
 * cannot drift away from the app — and a page added without an entry there
 * will not compile.
 */
export const HelpModal: React.FC<HelpModalProps> = ({ open, onClose, focusTab = null }) => {
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open || !focusTab) return;
    // Wait for the panel to lay out before scrolling, or the target's offset is
    // still zero and nothing appears to happen.
    const id = window.requestAnimationFrame(() => {
      const container = scrollRef.current;
      const target = container?.querySelector<HTMLElement>(`[data-basis-id="${focusTab}"]`);
      if (container && target) {
        // Measure against the container rather than using offsetTop, which is
        // relative to the nearest positioned ancestor and overshoots here.
        const delta =
          target.getBoundingClientRect().top - container.getBoundingClientRect().top;
        container.scrollTop += delta - 12;
      }
    });
    return () => window.cancelAnimationFrame(id);
  }, [open, focusTab]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="How GlassShark measures"
      onClick={onClose}
    >
      <div
        className="flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white text-slate-900 shadow-2xl dark:border-white/15 dark:bg-[#0D1322] dark:text-slate-100"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-4 dark:border-white/10">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-sky-500/15 text-sky-600 dark:text-sky-400">
              <BookOpen className="h-4 w-4" />
            </span>
            <div>
              <h2 className="text-sm font-semibold">How GlassShark measures</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                What each page shows, where the number comes from, and what it cannot tell you
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-slate-200"
            aria-label="Close help"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div ref={scrollRef} className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5">
          <section className="space-y-3">
            {MEASUREMENT_PRINCIPLES.map((p) => (
              <div
                key={p.heading}
                className="rounded-lg border border-slate-200 bg-slate-50/80 p-3.5 dark:border-white/10 dark:bg-white/[0.03]"
              >
                <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                  {p.heading}
                </div>
                <p className="mt-1 text-[11px] leading-relaxed text-slate-600 dark:text-slate-300">
                  {p.body}
                </p>
              </div>
            ))}
          </section>

          <section>
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              Page by page
            </h3>
            <div className="mt-2.5 space-y-2.5">
              {MEASUREMENT_BASIS_ORDER.map((id) => {
                const basis = MEASUREMENT_BASIS[id];
                return (
                  <div
                    key={id}
                    data-basis-id={id}
                    className={`rounded-lg border p-3.5 ${
                      id === focusTab
                        ? 'border-sky-500/50 bg-sky-500/[0.06]'
                        : 'border-slate-200 dark:border-white/10'
                    }`}
                  >
                    <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      {basis.title}
                    </div>
                    <dl className="mt-2 grid grid-cols-[84px_1fr] gap-x-3 gap-y-1.5 text-[11px] leading-relaxed">
                      <dt className="text-slate-500 dark:text-slate-400">Measures</dt>
                      <dd className="text-slate-700 dark:text-slate-300">{basis.measures}</dd>
                      <dt className="text-slate-500 dark:text-slate-400">Source</dt>
                      <dd className="text-slate-700 dark:text-slate-300">{basis.source}</dd>
                      <dt className="text-slate-500 dark:text-slate-400">Period</dt>
                      <dd className="text-slate-700 dark:text-slate-300">{basis.cadence}</dd>
                      {basis.limits && (
                        <>
                          <dt className="text-amber-600 dark:text-amber-400">Cannot say</dt>
                          <dd className="text-slate-700 dark:text-slate-300">{basis.limits}</dd>
                        </>
                      )}
                    </dl>
                  </div>
                );
              })}
            </div>
          </section>
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-slate-200 bg-slate-50/70 px-5 py-3 dark:border-white/10 dark:bg-white/[0.02]">
          <span className="text-[11px] text-slate-500 dark:text-slate-400">
            These notes are generated from the same definitions the app itself uses.
          </span>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-slate-900 px-4 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-sky-600 dark:hover:bg-sky-500"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
