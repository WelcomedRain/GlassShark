/**
 * Dev-only component preview. NOT part of the shipped app, NOT referenced by
 * index.html, and excluded from the Electron build.
 *
 *   npm run dev   ->   http://localhost:3000/dev-preview.html
 *
 * Why this exists: the browser build has no Electron bridge, so
 * `byteAccounting` is null there and ByteAccountingPanel renders nothing at all.
 * Without this page the only way to look at the panel is to build the desktop
 * app, run it elevated, and generate traffic. This mounts the REAL component —
 * not a mockup — with representative values, so wording and layout can be
 * judged by looking.
 *
 * The numbers below are drawn from actual measured runs on 2026-12-07, so the
 * proportions on screen are the proportions you get in practice.
 */

import { createRoot } from 'react-dom/client';
import { ByteAccountingPanel } from '../src/components/ByteAccountingPanel';
import type { ByteAccounting } from '../src/engine/windowsLiveAdapter';
import '../src/index.css';

const base: ByteAccounting = {
  source: 'measured',
  reason: null,
  totalInBps: 0,
  totalOutBps: 0,
  measuredInBps: 0,
  measuredOutBps: 0,
  protocolInBps: 0,
  protocolOutBps: 0,
  residualInBps: 0,
  residualOutBps: 0,
  lost: 0,
  rowsTruncated: false,
};

/**
 * Run 2, 2026-12-07: a saturating download. 1.76 GB received in 19 s against
 * 262 KB sent, which is the asymmetry a single percentage would hide.
 */
const saturated: ByteAccounting = {
  ...base,
  totalInBps: 96_000_000,
  totalOutBps: 3_400_000,
  measuredInBps: 92_417_000,
  measuredOutBps: 13_766,
  protocolInBps: 63_000 * 40,
  protocolOutBps: 62_000 * 40,
  residualInBps: 96_000_000 - 92_417_000 - 63_000 * 40,
  residualOutBps: 3_400_000 - 13_766 - 62_000 * 40,
};

/** Run 5: a nearly idle machine, mostly loopback IPC. */
const idle: ByteAccounting = {
  ...base,
  totalInBps: 420_000,
  totalOutBps: 190_000,
  measuredInBps: 281_852,
  measuredOutBps: 13_295,
  protocolInBps: 900 * 40,
  protocolOutBps: 700 * 40,
  residualInBps: 420_000 - 281_852 - 900 * 40,
  residualOutBps: 190_000 - 13_295 - 700 * 40,
};

/** ETW dropped events: the measured row is low and must say so. */
const lossy: ByteAccounting = {
  ...saturated,
  lost: 12_431,
  rowsTruncated: true,
};

/** The header constant overshooting, which must be visible, not clamped. */
const overshoot: ByteAccounting = {
  ...base,
  totalInBps: 1_000_000,
  totalOutBps: 200_000,
  measuredInBps: 900_000,
  measuredOutBps: 20_000,
  protocolInBps: 50_000 * 40,
  protocolOutBps: 1_000 * 40,
  residualInBps: 1_000_000 - 900_000 - 50_000 * 40,
  residualOutBps: 200_000 - 20_000 - 1_000 * 40,
};

/** What a standard-account user sees: no measurement, estimates retained. */
const notElevated: ByteAccounting = {
  ...base,
  source: 'estimated',
  reason: 'not_elevated',
  totalInBps: 420_000,
  totalOutBps: 190_000,
};

const stale: ByteAccounting = {
  ...notElevated,
  reason: 'stale',
};

const cases: Array<{ title: string; note: string; value: ByteAccounting }> = [
  {
    title: 'Saturating download',
    note: 'Run 2, measured. Download reconciles closely; upload does not, because acknowledgements raise no event. This is why there is no single percentage.',
    value: saturated,
  },
  {
    title: 'Nearly idle',
    note: 'Run 5, measured. Most traffic was loopback IPC between local processes.',
    value: idle,
  },
  {
    title: 'Events dropped and connections truncated',
    note: 'Both honesty warnings firing at once. The measured row is low and the panel has to say so rather than present it as fact.',
    value: lossy,
  },
  {
    title: 'Protocol estimate overshooting',
    note: 'Residual goes negative. Deliberately not clamped: it means the assumed 40-byte header is wrong for this traffic, which is information.',
    value: overshoot,
  },
  {
    title: 'Not running as administrator',
    note: 'The common case for a standard-account user. No measurement, so no breakdown is shown at all — showing a protocol or residual row here would imply an accounting that did not happen.',
    value: notElevated,
  },
  {
    title: 'Helper stopped reporting',
    note: 'Fell back to estimates mid-session.',
    value: stale,
  },
];

function Preview() {
  return (
    <div className="mx-auto max-w-3xl space-y-8 p-6">
      <header>
        <div className="flex items-start justify-between gap-4">
          <h1 className="text-lg font-semibold">ByteAccountingPanel</h1>
          {/*
            Dark mode is `&:where(.dark, .dark *)`, so it can only be switched on
            the root element — a nested "light" wrapper would still inherit dark
            and the comparison would be a lie.
          */}
          <button
            type="button"
            onClick={() => document.documentElement.classList.toggle('dark')}
            className="shrink-0 rounded border border-slate-300 px-2 py-1 text-[11px] text-slate-600 dark:border-slate-700 dark:text-slate-300"
          >
            Toggle light / dark
          </button>
        </div>
        <p className="mt-1 text-[12px] text-slate-500 dark:text-slate-400">
          Dev preview only. Numbers are from the measured runs of 2026-12-07, so the proportions
          match reality. Row labels &ldquo;Measured per app&rdquo; and &ldquo;Protocol
          overhead&rdquo; are placeholders awaiting copy; &ldquo;Residual&rdquo; is settled.
        </p>
      </header>

      {cases.map((c) => (
        <section key={c.title}>
          <h2 className="text-[13px] font-semibold text-slate-700 dark:text-slate-200">
            {c.title}
          </h2>
          <p className="mb-2 text-[11px] text-slate-500 dark:text-slate-400">{c.note}</p>
          <ByteAccountingPanel accounting={c.value} />
        </section>
      ))}

    </div>
  );
}

createRoot(document.getElementById('root')!).render(<Preview />);
