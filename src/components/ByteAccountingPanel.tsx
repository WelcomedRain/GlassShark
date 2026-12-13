import React from 'react';
import { Info, TriangleAlert } from 'lucide-react';
import type { ByteAccounting } from '../engine/windowsLiveAdapter';
import { formatSpeed } from '../utils/format';

/**
 * Where the adapter's bytes went: measured, derived, leftover.
 *
 * Shown as a breakdown rather than a single "N% attributed" figure, because
 * reconciliation depends entirely on which direction carried the payload. A
 * bare ACK raises no ETW send event, so the counter-direction is diluted by
 * acknowledgements and packet headers while the payload direction attributes
 * almost fully.
 *
 * Measured, same helper, three windows:
 *   download-dominant        rx 96.3%   tx  0.4%
 *   upload-dominant (99% up) rx 89.7%   tx 96.7%
 *   mixed and low-volume     rx 75.8%   tx 65.0%
 *
 * The rule is symmetric: whichever direction carries payload attributes at
 * ~96-97%, and neither figure says anything about the other. An earlier
 * version of this comment read "sent traffic is under 1%", which was the
 * download-dominant row mistaken for a property of sending.
 *
 * So one percentage would not merely be useless, it would be read as a
 * verdict on ETW. Download and upload are never combined into one number
 * anywhere in this panel.
 *
 * WORDING: the three row labels below are placeholders of mine, pending Gene's
 * copy. "Residual" is HIS word and is final. The other two are not.
 */

interface ByteAccountingPanelProps {
  accounting: ByteAccounting | null;
  className?: string;
}

/** Row labels. Gene owns this copy; "Residual" is his and is settled. */
const ROW_LABELS = {
  measured: 'Measured per app',
  protocol: 'Protocol overhead',
  residual: 'Residual',
} as const;

/**
 * Why measurement is unavailable, in the app's own existing vocabulary —
 * "estimates" and "apportion" are already shipped words elsewhere in the UI.
 */
function reasonText(reason: string | null | undefined): string {
  switch (reason) {
    case 'not_elevated':
      return 'Measuring per-app bytes needs Administrator. Restart GlassShark as administrator to switch from estimates to measured byte counts.';
    case 'unsupported_os':
      return 'This build of Windows does not expose the per-process network provider, so per-app figures stay estimates.';
    case 'helper_missing':
      return 'The measurement helper is not installed alongside this build, so per-app figures stay estimates.';
    case 'stale':
      return 'The measurement helper stopped reporting. Per-app figures have fallen back to estimates.';
    case 'provider_unavailable':
    case 'session_start_failed':
    case 'spawn_failed':
    case 'exited':
    case 'bridge_error':
      return 'Measurement could not start, so per-app figures are estimates.';
    default:
      return 'Per-app figures are estimates, not measured byte counts.';
  }
}

interface Row {
  key: keyof typeof ROW_LABELS;
  label: string;
  /** What kind of claim this row makes. Shown as a word, never colour alone. */
  basis: 'Measured' | 'Derived' | 'Unknown';
  inBps: number;
  outBps: number;
  barClass: string;
  note: string;
}

/**
 * formatSpeed renders anything <= 0 as "0 bps", which is right for a rate but
 * wrong for Residual, where a negative value is the signal that the derived
 * protocol cost overshot. Clamping it would print "0 bps" beside "-190.0%".
 */
function signedSpeed(bps: number): string {
  if (bps < 0) return `-${formatSpeed(-bps)}`;
  return formatSpeed(bps);
}

function pct(part: number, whole: number): string {
  if (!Number.isFinite(whole) || whole <= 0) return '—';
  const v = (part / whole) * 100;
  if (v < 0) return `${v.toFixed(1)}%`;
  if (v > 0 && v < 0.1) return '<0.1%';
  return `${v.toFixed(1)}%`;
}

export function ByteAccountingPanel({ accounting, className = '' }: ByteAccountingPanelProps) {
  // Null is "nothing to show", not zeros: the browser build has no bridge at all.
  if (!accounting) return null;

  const {
    source,
    reason,
    totalInBps,
    totalOutBps,
    measuredInBps,
    measuredOutBps,
    protocolInBps,
    protocolOutBps,
    residualInBps,
    residualOutBps,
    lost,
    rowsTruncated,
  } = accounting;

  if (source === 'estimated') {
    return (
      <section
        className={`rounded-lg border border-slate-200/80 bg-slate-50/70 p-3 dark:border-slate-800/80 dark:bg-slate-900/40 ${className}`}
      >
        <div className="flex items-start gap-2 text-[12px] text-slate-600 dark:text-slate-400">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-sky-500" />
          <div>
            <div className="font-medium text-slate-700 dark:text-slate-300">
              Machine totals are measured. Per-app figures are estimates.
            </div>
            <div className="mt-0.5">{reasonText(reason)}</div>
          </div>
        </div>
      </section>
    );
  }

  const rows: Row[] = [
    {
      key: 'measured',
      label: ROW_LABELS.measured,
      basis: 'Measured',
      inBps: measuredInBps,
      outBps: measuredOutBps,
      barClass: 'bg-sky-500',
      note: 'Payload bytes the kernel attributed to a specific process.',
    },
    {
      key: 'protocol',
      label: ROW_LABELS.protocol,
      basis: 'Derived',
      inBps: protocolInBps,
      outBps: protocolOutBps,
      barClass: 'bg-slate-400 dark:bg-slate-500',
      note: 'Packet headers and acknowledgements. Real bytes with no owning process. Calculated from the packet count, not measured per app, and deliberately a low estimate.',
    },
    {
      key: 'residual',
      label: ROW_LABELS.residual,
      basis: 'Unknown',
      inBps: residualInBps,
      outBps: residualOutBps,
      barClass: 'bg-amber-400 dark:bg-amber-500',
      // Likely causes, NOT a definition. GlassShark does not capture ICMP, ARP
      // or IGMP at all, so claiming Residual is those would assert a
      // measurement that never happened.
      note: 'Bytes GlassShark could not account for. Likely ICMP, ARP or IGMP, which it does not watch, or processes that exited mid-interval.',
    },
  ];

  const overshotIn = residualInBps < 0;
  const overshotOut = residualOutBps < 0;

  const bar = (value: number, whole: number, barClass: string) => {
    const width = whole > 0 ? Math.max(0, Math.min(100, (value / whole) * 100)) : 0;
    return (
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
        <div className={`h-full rounded-full ${barClass}`} style={{ width: `${width}%` }} />
      </div>
    );
  };

  return (
    <section
      className={`rounded-lg border border-slate-200/80 bg-white/70 p-3 dark:border-slate-800/80 dark:bg-slate-900/40 ${className}`}
    >
      <header className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 className="text-[12px] font-semibold text-slate-700 dark:text-slate-200">
          Where the bytes went
        </h3>
        <span className="text-[11px] text-slate-500 dark:text-slate-400">
          Adapter total&nbsp;
          <strong className="font-medium text-slate-700 dark:text-slate-300">
            {formatSpeed(totalInBps)}
          </strong>
          &nbsp;down&nbsp;·&nbsp;
          <strong className="font-medium text-slate-700 dark:text-slate-300">
            {formatSpeed(totalOutBps)}
          </strong>
          &nbsp;up
        </span>
      </header>

      <table className="w-full text-[11px]">
        <thead>
          <tr className="text-left text-slate-500 dark:text-slate-400">
            <th className="w-[38%] pb-1 font-normal">Category</th>
            <th className="pb-1 text-right font-normal">Download</th>
            <th className="pb-1 text-right font-normal">Upload</th>
            <th className="w-[22%] pb-1 pl-3 font-normal">Basis</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className="align-top">
              <td className="py-1 pr-2">
                <div className="font-medium text-slate-700 dark:text-slate-200">{r.label}</div>
                <div className="mt-0.5 text-slate-500 dark:text-slate-400">{r.note}</div>
              </td>
              <td className="py-1 text-right tabular-nums text-slate-700 dark:text-slate-200">
                <div>{signedSpeed(r.inBps)}</div>
                <div className="text-slate-500 dark:text-slate-400">{pct(r.inBps, totalInBps)}</div>
                <div className="mt-1">{bar(r.inBps, totalInBps, r.barClass)}</div>
              </td>
              <td className="py-1 pl-2 text-right tabular-nums text-slate-700 dark:text-slate-200">
                <div>{signedSpeed(r.outBps)}</div>
                <div className="text-slate-500 dark:text-slate-400">
                  {pct(r.outBps, totalOutBps)}
                </div>
                <div className="mt-1">{bar(r.outBps, totalOutBps, r.barClass)}</div>
              </td>
              <td className="py-1 pl-3 text-slate-600 dark:text-slate-300">{r.basis}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <footer className="mt-2 space-y-1 border-t border-slate-200/70 pt-2 text-[11px] text-slate-500 dark:border-slate-800/70 dark:text-slate-400">
        <p>
          Per-app rows in GlassShark add up to the measured line only. Protocol overhead is not
          spread across apps, so each app shows what was measured for it and nothing inferred.
        </p>
        {lost > 0 && (
          <p className="flex items-start gap-1.5 text-amber-600 dark:text-amber-400">
            <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>
              Windows dropped {lost.toLocaleString()} measurement events this interval, so the
              measured line is low and Residual is high by the same amount.
            </span>
          </p>
        )}
        {rowsTruncated && (
          <p className="flex items-start gap-1.5 text-amber-600 dark:text-amber-400">
            <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>
              Too many simultaneous connections to record them all, so the measured line is low.
            </span>
          </p>
        )}
        {(overshotIn || overshotOut) && (
          <p className="flex items-start gap-1.5 text-amber-600 dark:text-amber-400">
            <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>
              Residual is negative{overshotIn && overshotOut ? '' : overshotIn ? ' on download' : ' on upload'}
              , which means the calculated protocol overhead came out higher than the adapter
              reported. The figure above it is an estimate and is overshooting here.
            </span>
          </p>
        )}
      </footer>
    </section>
  );
}

export default ByteAccountingPanel;
