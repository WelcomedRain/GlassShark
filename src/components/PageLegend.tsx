import React from 'react';
import { Info } from 'lucide-react';
import { MEASUREMENT_BASIS } from '../content/measurementBasis';
import type { ActiveTab } from '../types/network';

interface PageLegendProps {
  tab: ActiveTab;
  /** Opens the full measurement notes at this page's entry. */
  onOpenHelp: (tab: ActiveTab) => void;
}

/**
 * One line under the page header saying where this page's numbers come from.
 *
 * The text is read from `measurementBasis.ts` rather than written here, so the
 * legend, the Help panel and the page can never disagree. Adding a page to
 * `ActiveTab` without documenting it there fails the build.
 */
export const PageLegend: React.FC<PageLegendProps> = ({ tab, onOpenHelp }) => {
  const basis = MEASUREMENT_BASIS[tab];
  if (!basis) return null;

  return (
    <div className="flex items-start gap-2 px-0.5 pb-0.5 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
      <Info className="mt-[1px] h-3.5 w-3.5 shrink-0 opacity-70" aria-hidden="true" />
      <p className="min-w-0">
        {basis.legend}{' '}
        {/* Kept together so the separator never strands itself at a line end. */}
        <span className="whitespace-nowrap">
          {'· '}
          <button
            type="button"
            onClick={() => onOpenHelp(tab)}
            className="font-medium text-sky-600 underline decoration-dotted underline-offset-2 hover:text-sky-500 dark:text-sky-400 dark:hover:text-sky-300"
          >
            How this is measured
          </button>
        </span>
      </p>
    </div>
  );
};
