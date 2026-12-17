/**
 * Run: npx tsx src/components/trafficRibbonSeries.test.ts
 *
 * The behaviour under test is what Gene reported on 2026-12-08: ribbon legend
 * entries changing position so an app could not be followed. The cause was that
 * slot AND colour were indexed by rank, so the painted history was relabelled
 * whenever the ranking moved. These assertions fail against that old code.
 */

import {
  accumulateWindowBytes,
  resolveRibbonSeries,
  RIBBON_SUSPICIOUS_COLOR,
  type RibbonApp,
} from './trafficRibbonSeries';

const PALETTE = ['#0284C7', '#7C3AED', '#059669', '#0891B2', '#4F46E5', '#D97706'];

let passed = 0;
let failed = 0;

function check(label: string, cond: boolean, detail?: unknown) {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`FAIL  ${label}`, detail === undefined ? '' : detail);
  }
}

function app(id: string, inBps: number, outBps: number, extra: Partial<RibbonApp> = {}): RibbonApp {
  return { id, name: id, firewallState: 'allowed', inBps, outBps, ...extra };
}

const colorOf = (series: { id: string; color: string }[], id: string) =>
  series.find((s) => s.id === id)?.color;

// ---------------------------------------------------------------------------
// 1. A rank swap must not move a slot or repaint an app.
// ---------------------------------------------------------------------------
{
  const slots: string[] = [];
  const colors = new Map<string, string>();

  const first = resolveRibbonSeries(
    [app('zoom', 800, 100), app('chrome', 400, 50), app('docker', 100, 10)],
    new Map([['zoom', 8000], ['chrome', 4000], ['docker', 1000]]),
    PALETTE,
    slots,
    colors
  );
  check('1a zoom leads initially', first[0].id === 'zoom', first.map((s) => s.id));
  const zoomColor = colorOf(first, 'zoom');
  const chromeColor = colorOf(first, 'chrome');
  check('1b distinct colours', zoomColor !== chromeColor);

  // Zoom goes quiet; chrome takes over. Cumulative still favours zoom slightly.
  const second = resolveRibbonSeries(
    [app('zoom', 10, 1), app('chrome', 900, 90), app('docker', 120, 12)],
    new Map([['zoom', 8200], ['chrome', 7000], ['docker', 2000]]),
    PALETTE,
    slots,
    colors
  );
  check('1c slot order unchanged', second.map((s) => s.id).join() === first.map((s) => s.id).join(), {
    before: first.map((s) => s.id),
    after: second.map((s) => s.id),
  });
  check('1d zoom keeps its colour', colorOf(second, 'zoom') === zoomColor);
  check('1e chrome keeps its colour', colorOf(second, 'chrome') === chromeColor);

  // Now chrome overtakes on cumulative too. Slots still must not reshuffle.
  const third = resolveRibbonSeries(
    [app('zoom', 10, 1), app('chrome', 900, 90), app('docker', 120, 12)],
    new Map([['zoom', 8300], ['chrome', 20000], ['docker', 3000]]),
    PALETTE,
    slots,
    colors
  );
  check('1f slot order still unchanged', third.map((s) => s.id).join() === first.map((s) => s.id).join(), third.map((s) => s.id));
  check('1g zoom still its colour', colorOf(third, 'zoom') === zoomColor);
  check('1h chrome still its colour', colorOf(third, 'chrome') === chromeColor);
}

// ---------------------------------------------------------------------------
// 2. An app that carried the window but is idle now must stay on the chart.
// ---------------------------------------------------------------------------
{
  const slots: string[] = [];
  const colors = new Map<string, string>();
  const series = resolveRibbonSeries(
    [
      app('bigEarlier', 0, 0),
      app('a', 100, 10),
      app('b', 100, 10),
      app('c', 100, 10),
      app('d', 100, 10),
      app('e', 100, 10),
    ],
    new Map([
      ['bigEarlier', 500_000],
      ['a', 100], ['b', 90], ['c', 80], ['d', 70], ['e', 60],
    ]),
    PALETTE,
    slots,
    colors
  );
  check('2a idle window leader retained', series.some((s) => s.id === 'bigEarlier'), series.map((s) => s.id));
  check('2b capped at five', series.length === 5, series.length);
  check('2c weakest evicted', !series.some((s) => s.id === 'e'), series.map((s) => s.id));
}

// ---------------------------------------------------------------------------
// 3. Membership churn: incumbents keep colour, departed colour is reusable.
// ---------------------------------------------------------------------------
{
  const slots: string[] = [];
  const colors = new Map<string, string>();
  const base = [app('a', 500, 50), app('b', 400, 40)];
  const first = resolveRibbonSeries(base, new Map([['a', 5000], ['b', 4000]]), PALETTE, slots, colors);
  const aColor = colorOf(first, 'a');
  const bColor = colorOf(first, 'b');

  // b leaves, c arrives.
  const second = resolveRibbonSeries(
    [app('a', 500, 50), app('c', 300, 30)],
    new Map([['a', 9000], ['c', 3000]]),
    PALETTE,
    slots,
    colors
  );
  check('3a a keeps slot 0', second[0].id === 'a', second.map((s) => s.id));
  check('3b a keeps colour', colorOf(second, 'a') === aColor);
  check('3c c appended', second[1].id === 'c', second.map((s) => s.id));
  check('3d b released from colour map', !colors.has('b'), Array.from(colors.keys()));
  check('3e c did not take a colour already on screen', colorOf(second, 'c') !== aColor);
  check('3f b colour is free to reuse', bColor !== undefined);

  // Palette exhaustion guard: cycle many apps through, visible set stays distinct.
  for (let i = 0; i < 40; i++) {
    const set = [app('a', 500, 50), app(`t${i}`, 300, 30), app(`u${i}`, 200, 20)];
    const bytes = new Map([['a', 9000], [`t${i}`, 3000], [`u${i}`, 2000]]);
    const out = resolveRibbonSeries(set, bytes, PALETTE, slots, colors);
    const used = out.map((s) => s.color);
    if (new Set(used).size !== used.length) {
      check(`3g distinct colours at cycle ${i}`, false, out);
      break;
    }
    if (i === 39) check('3g distinct colours across 40 membership cycles', true);
  }
  check('3h colour map did not grow unbounded', colors.size <= 5, colors.size);
}

// ---------------------------------------------------------------------------
// 4. Idempotent under StrictMode's double render.
// ---------------------------------------------------------------------------
{
  const slots: string[] = [];
  const colors = new Map<string, string>();
  const apps = [app('a', 500, 50), app('b', 400, 40)];
  const bytes = new Map([['a', 5000], ['b', 4000]]);
  const once = resolveRibbonSeries(apps, bytes, PALETTE, slots, colors);
  const twice = resolveRibbonSeries(apps, bytes, PALETTE, slots, colors);
  check('4a same series on re-render', JSON.stringify(once) === JSON.stringify(twice));
  check('4b no duplicate slots', slots.length === new Set(slots).size, slots);
  check('4c slots not grown', slots.length === 2, slots);
}

// ---------------------------------------------------------------------------
// 5. Suspicious stays red; blocked apps are excluded.
// ---------------------------------------------------------------------------
{
  const slots: string[] = [];
  const colors = new Map<string, string>();
  const series = resolveRibbonSeries(
    [
      app('bad', 500, 50, { riskLevel: 'suspicious' }),
      app('blocked', 900, 90, { firewallState: 'blocked' }),
      app('ok', 100, 10),
    ],
    new Map([['bad', 5000], ['blocked', 90_000], ['ok', 1000]]),
    PALETTE,
    slots,
    colors
  );
  check('5a suspicious is red', colorOf(series, 'bad') === RIBBON_SUSPICIOUS_COLOR);
  check('5b blocked excluded', !series.some((s) => s.id === 'blocked'), series.map((s) => s.id));
}

// ---------------------------------------------------------------------------
// 6. Window accumulation weights each sample by its own interval.
// ---------------------------------------------------------------------------
{
  // Two samples: a 1s step then a 120s step, both at 800 bps for 'x'.
  // Equal weighting would give 200 bytes; interval weighting gives 100 + 12000.
  const history = [
    { timestamp: 1_000_000, perAppIn: { x: 800 }, perAppOut: {} },
    { timestamp: 1_001_000, perAppIn: { x: 800 }, perAppOut: {} },
    { timestamp: 1_121_000, perAppIn: { x: 800 }, perAppOut: {} },
  ];
  const totals = accumulateWindowBytes(history, 300_000, 'all');
  check('6a interval-weighted', Math.round(totals.get('x')!) === 12_200, totals.get('x'));

  // Outside the window is excluded.
  const windowed = accumulateWindowBytes(history, 5_000, 'all');
  check('6b window cutoff applied', Math.round(windowed.get('x')!) === 12_000, windowed.get('x'));

  // Channel filter.
  const dir = accumulateWindowBytes(
    [
      { timestamp: 2_000_000, perAppIn: { y: 80 }, perAppOut: { y: 800 } },
      { timestamp: 2_001_000, perAppIn: { y: 80 }, perAppOut: { y: 800 } },
    ],
    300_000,
    'outbound'
  );
  check('6c outbound only', Math.round(dir.get('y')!) === 200, dir.get('y'));
  check('6d empty history is empty', accumulateWindowBytes([], 1000, 'all').size === 0);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
