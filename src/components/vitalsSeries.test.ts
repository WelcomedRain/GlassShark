/** npx tsx src/components/vitalsSeries.test.ts */

import assert from 'assert';
import {
  buildLaneSeries,
  laneScaleTop,
  laneGeometry,
  gapRuns,
  columnsForWindow,
  unrecordedRuns,
  windowStats,
  memoryPercentRows,
  niceCeiling,
  timeTicks,
  withoutSpeedTests,
  logPosition,
  logTicks,
  toLogSeries,
  type VitalsRowLike,
} from './vitalsSeries';

let failures = 0;
function test(name: string, fn: () => void) {
  try {
    fn();
    console.log(`  ok    ${name}`);
  } catch (err) {
    failures++;
    console.log(`  FAIL  ${name}`);
    console.log(`        ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Rows every `stepMs` from `from`, with `value(i)` in `field`. */
function rowsOf(
  from: number,
  stepMs: number,
  count: number,
  field: string,
  value: (i: number) => number
): VitalsRowLike[] {
  return Array.from({ length: count }, (_, i) => ({ t: from + i * stepMs, [field]: value(i) }));
}

console.log('vitalsSeries');

test('samples are folded into one column each', () => {
  const rows = rowsOf(0, 1000, 100, 'cpuPct', () => 50);
  const s = buildLaneSeries(rows, 'cpuPct', 0, 100000, 10);
  assert.strictEqual(s.columns.length, 10);
  assert.strictEqual(s.filled, 10);
  assert.strictEqual(s.columns[0]?.count, 10);
  assert.strictEqual(s.columns[0]?.avg, 50);
});

test('a spike survives being downsampled', () => {
  // One 100% sample among a hundred quiet ones, all landing in one column.
  const rows = rowsOf(0, 1000, 100, 'cpuPct', (i) => (i === 42 ? 100 : 3));
  const s = buildLaneSeries(rows, 'cpuPct', 0, 100000, 4);
  const hit = s.columns.find((c) => c && c.max === 100);
  assert.ok(hit, 'the peak must reach the column, not be averaged away');
  assert.ok(hit!.avg < 15, `the mean should stay low, got ${hit!.avg}`);
  assert.strictEqual(s.hi, 100);
});

test('an absent reading is a gap, never a zero', () => {
  const rows: VitalsRowLike[] = [
    { t: 0, gpuTempC: NaN },
    { t: 1000, gpuTempC: NaN },
  ];
  const s = buildLaneSeries(rows, 'gpuTempC', 0, 2000, 4);
  assert.strictEqual(s.filled, 0);
  assert.strictEqual(s.lo, null);
  assert.strictEqual(s.hi, null);
  assert.ok(
    s.columns.every((c) => c === null),
    'a machine that reports nothing must draw nothing'
  );
});

test('a field the rows do not carry yields nothing rather than zeros', () => {
  const rows = rowsOf(0, 1000, 10, 'cpuPct', () => 20);
  const s = buildLaneSeries(rows, 'diskQueue', 0, 10000, 5);
  assert.strictEqual(s.filled, 0);
});

test('a genuine zero is data, not an absence', () => {
  const rows = rowsOf(0, 1000, 10, 'netInMbps', () => 0);
  const s = buildLaneSeries(rows, 'netInMbps', 0, 10000, 5);
  assert.strictEqual(s.filled, 5);
  assert.strictEqual(s.lo, 0);
  assert.strictEqual(s.hi, 0);
});

test('the recorded peak lifts the envelope without moving the mean', () => {
  // What a coarse row looks like: a quiet minute containing one hard spike.
  const rows: VitalsRowLike[] = [
    { t: 0, cpuPct: 8, cpuPctMax: 100 },
    { t: 60000, cpuPct: 9, cpuPctMax: 97 },
  ];
  const withPeak = buildLaneSeries(rows, 'cpuPct', 0, 60000, 2, { maxField: 'cpuPctMax' });
  assert.strictEqual(withPeak.hi, 100, 'the spike reaches the top of the lane');
  assert.strictEqual(withPeak.columns[0]?.avg, 8, 'the mean is untouched by the peak');
  assert.strictEqual(withPeak.columns[0]?.min, 8);

  // Without it, the same data would claim the machine never passed 9%.
  const without = buildLaneSeries(rows, 'cpuPct', 0, 60000, 2);
  assert.strictEqual(without.hi, 9);
});

test('a missing peak falls back to the mean rather than blanking the column', () => {
  const rows: VitalsRowLike[] = [
    { t: 0, cpuPct: 40, cpuPctMax: NaN },
    { t: 1000, cpuPct: 50 },
  ];
  const s = buildLaneSeries(rows, 'cpuPct', 0, 1000, 1, { maxField: 'cpuPctMax' });
  assert.strictEqual(s.filled, 1);
  assert.strictEqual(s.hi, 50);
});

test('rows outside the window are ignored', () => {
  const rows = [
    { t: -5000, cpuPct: 99 },
    { t: 500, cpuPct: 10 },
    { t: 50000, cpuPct: 98 },
  ];
  const s = buildLaneSeries(rows, 'cpuPct', 0, 1000, 2);
  assert.strictEqual(s.hi, 10, 'only the in-window sample counted');
});

test('the last instant lands in the last column, not off the end', () => {
  const s = buildLaneSeries([{ t: 1000, cpuPct: 7 }], 'cpuPct', 0, 1000, 4);
  assert.strictEqual(s.columns[3]?.avg, 7);
  assert.strictEqual(s.filled, 1);
});

test('an hour GlassShark was closed leaves its columns empty', () => {
  // Ten minutes of data, an hour of silence, ten more minutes.
  const a = rowsOf(0, 10000, 60, 'cpuPct', () => 20);
  const b = rowsOf(3600000 + 600000, 10000, 60, 'cpuPct', () => 80);
  const s = buildLaneSeries([...a, ...b], 'cpuPct', 0, 4800000, 48);
  assert.ok(s.filled > 0 && s.filled < 48, `expected a partly filled lane, got ${s.filled}/48`);
  const runs = gapRuns(s);
  assert.ok(runs.length >= 1, 'the silence is reported as a gap');
  const biggest = runs.reduce((m, r) => Math.max(m, r.to - r.from), 0);
  assert.ok(biggest > 0.5, `the hour should dominate the window, got ${biggest.toFixed(2)}`);
});

test('a gap breaks the path instead of bridging it', () => {
  const s = buildLaneSeries(
    [
      { t: 0, cpuPct: 10 },
      { t: 100, cpuPct: 10 },
      // nothing in the middle
      { t: 900, cpuPct: 90 },
      { t: 1000, cpuPct: 90 },
    ],
    'cpuPct',
    0,
    1000,
    10
  );
  const g = laneGeometry(s, { width: 100, height: 20, top: 100 });
  assert.strictEqual(g.lines.length, 2, 'two runs, so two polylines');
  assert.strictEqual(g.areas.length, 2);
  assert.ok(
    g.lines.every((d) => d.startsWith('M')),
    'each run starts its own path'
  );
});

test('continuous data makes exactly one path', () => {
  const s = buildLaneSeries(rowsOf(0, 100, 100, 'cpuPct', (i) => i), 'cpuPct', 0, 10000, 20);
  const g = laneGeometry(s, { width: 200, height: 40, top: 100 });
  assert.strictEqual(g.lines.length, 1);
  assert.strictEqual(g.areas.length, 1);
});

test('a lone sample is still drawn', () => {
  const s = buildLaneSeries([{ t: 500, cpuPct: 60 }], 'cpuPct', 0, 1000, 20);
  const g = laneGeometry(s, { width: 200, height: 40, top: 100 });
  assert.strictEqual(g.lines.length, 1);
  assert.ok(g.lines[0].includes(' L'), 'it needs two points to be visible at all');
});

test('no data produces no paths rather than a flat line', () => {
  const s = buildLaneSeries([], 'cpuPct', 0, 1000, 20);
  const g = laneGeometry(s, { width: 200, height: 40, top: 100 });
  assert.deepStrictEqual(g.lines, []);
  assert.deepStrictEqual(g.areas, []);
  assert.deepStrictEqual(gapRuns(s), [{ from: 0, to: 1 }], 'the whole lane is a gap');
});

test('the lane is drawn bottom-up and within its box', () => {
  const s = buildLaneSeries(
    [
      { t: 0, cpuPct: 0 },
      { t: 1000, cpuPct: 100 },
    ],
    'cpuPct',
    0,
    1000,
    2
  );
  const g = laneGeometry(s, { width: 100, height: 50, top: 100 });
  // Zero sits on the floor, full scale at the ceiling.
  assert.ok(g.lines[0].includes('0,50'), `expected a point at y=50, got ${g.lines[0]}`);
  assert.ok(g.lines[0].includes('100,0'), `expected a point at y=0, got ${g.lines[0]}`);
});

test('a value above the scale is clamped into the lane', () => {
  const s = buildLaneSeries([{ t: 0, v: 500 }, { t: 1000, v: 500 }], 'v', 0, 1000, 2);
  const g = laneGeometry(s, { width: 100, height: 50, top: 100 });
  const ys = [...g.lines[0].matchAll(/,(-?[\d.]+)/g)].map((m) => Number(m[1]));
  assert.ok(
    ys.every((y) => y >= 0 && y <= 50),
    `every y must stay inside the lane, got ${ys.join(',')}`
  );
});

test('a percentage lane keeps its ceiling, so idle looks idle', () => {
  const quiet = buildLaneSeries(rowsOf(0, 1000, 10, 'cpuPct', () => 2), 'cpuPct', 0, 10000, 5);
  assert.strictEqual(laneScaleTop(quiet, { fixedMax: 100 }), 100);
  // Without a fixed ceiling the same data would fill the lane.
  assert.ok(laneScaleTop(quiet) < 10);
});

test('an open-ended lane scales to its data with headroom', () => {
  const s = buildLaneSeries(rowsOf(0, 1000, 10, 'netInMbps', () => 200), 'netInMbps', 0, 10000, 5);
  const topOf = laneScaleTop(s, { minimumTop: 1 });
  assert.ok(topOf > 200 && topOf < 250, `expected headroom above 200, got ${topOf}`);
});

test('an empty lane still has a usable scale', () => {
  const s = buildLaneSeries([], 'cpuPct', 0, 1000, 5);
  assert.strictEqual(laneScaleTop(s, { minimumTop: 4 }), 4);
  assert.ok(laneScaleTop(s) > 0, 'never zero, which would divide by zero when drawing');
});

test('a nonsense window is refused rather than drawn', () => {
  const rows = rowsOf(0, 1000, 10, 'cpuPct', () => 50);
  assert.strictEqual(buildLaneSeries(rows, 'cpuPct', 1000, 1000, 5).filled, 0);
  assert.strictEqual(buildLaneSeries(rows, 'cpuPct', 2000, 1000, 5).filled, 0);
  assert.strictEqual(buildLaneSeries(rows, 'cpuPct', NaN, 1000, 5).filled, 0);
});

test('gap runs cover the start and the end of a lane', () => {
  const s = buildLaneSeries([{ t: 500, cpuPct: 5 }], 'cpuPct', 0, 1000, 10);
  const runs = gapRuns(s);
  assert.ok(runs.some((r) => r.from === 0), 'the empty beginning is a gap');
  assert.ok(runs.some((r) => r.to === 1), 'the empty end is a gap');
});

test('a sensor this machine lacks does not make the time look unrecorded', () => {
  // The bug this guards: CPU temperature is absent on most machines, and the
  // whole temperature chart was hatched because of it, under a real GPU line.
  const rows = rowsOf(0, 1000, 100, 'gpuTempC', () => 36).map((r) => ({ ...r, cpuTempC: NaN }));
  assert.deepStrictEqual(unrecordedRuns(rows, 0, 100000, 20), []);
});

test('time with no rows at all is unrecorded', () => {
  const rows = [...rowsOf(0, 1000, 25, 'cpuPct', () => 1), ...rowsOf(75000, 1000, 25, 'cpuPct', () => 1)];
  assert.deepStrictEqual(unrecordedRuns(rows, 0, 100000, 4), [{ from: 0.25, to: 0.75 }]);
});

test('an unbroken recording has no holes, wherever the window happens to start', () => {
  const span = 3600 * 1000;
  for (const offset of [0, 1, 4999, 9999]) {
    const rows = rowsOf(0, 10000, 720, 'cpuPct', () => 1);
    const cols = columnsForWindow(span, 10000, 480);
    assert.deepStrictEqual(unrecordedRuns(rows, 100000 + offset, 100000 + offset + span, cols), []);
  }
});

test('long windows are capped at the column limit', () => {
  assert.strictEqual(columnsForWindow(30 * 86400000, 60000, 480), 480);
  assert.strictEqual(columnsForWindow(3600000, 10000, 480), 180);
  assert.strictEqual(columnsForWindow(3600000, null, 480), 480);
});

test('window figures cover only the window, and take stored peaks', () => {
  const rows = rowsOf(0, 1000, 10, 'cpuPct', (i) => i).map((r) => ({ ...r, cpuPctMax: r.cpuPct + 50 }));
  assert.deepStrictEqual(windowStats(rows, 'cpuPct', 2000, 4000), { avg: 3, peak: 4 });
  assert.deepStrictEqual(windowStats(rows, 'cpuPct', 2000, 4000, 'cpuPctMax'), { avg: 3, peak: 54 });
  assert.strictEqual(windowStats(rows, 'cpuPct', 90000, 99000), null);
  assert.strictEqual(windowStats(rows, 'gpuPct', 0, 9000), null);
});

test('memory becomes a share of what is installed, and stays absent without a total', () => {
  const [a, b] = memoryPercentRows([
    { t: 0, ramUsedGB: 16, ramTotalGB: 64, ramUsedGBMax: 32 },
    { t: 1, ramUsedGB: 16, ramTotalGB: NaN },
  ] as VitalsRowLike[]);
  assert.strictEqual(a.memPct, 25);
  assert.strictEqual(a.memPctMax, 50);
  assert.ok(Number.isNaN(b.memPct));
});

test('scale tops are round numbers at or above the data', () => {
  assert.strictEqual(niceCeiling(5), 5);
  assert.strictEqual(niceCeiling(28.8), 30);
  assert.strictEqual(niceCeiling(220), 250);
  assert.strictEqual(niceCeiling(1000), 1000);
  assert.strictEqual(niceCeiling(0), 1);
});

test('time ticks land on round local times', () => {
  const from = new Date(2026, 11, 22, 6, 9).getTime();
  const six = timeTicks(from, from + 6 * 3600000);
  assert.strictEqual(six.length, 6);
  assert.ok(six.every((t) => new Date(t).getMinutes() === 0));
  const week = timeTicks(from, from + 7 * 86400000);
  assert.strictEqual(week.length, 7);
  assert.ok(week.every((t) => new Date(t).getHours() === 0));
});

test('daily ticks stay on midnight across a clock change', () => {
  const from = new Date(2026, 9, 20).getTime();
  assert.ok(timeTicks(from, from + 30 * 86400000).every((t) => new Date(t).getHours() === 0));
});

test('a speed test is left out of network readings and nothing else', () => {
  const rows = [0, 10000, 20000, 30000, 40000].map((t) => ({ t, cpuPct: 7, netInMbps: 900, netInMbpsMax: 950 })) as VitalsRowLike[];
  const out = withoutSpeedTests(rows, [{ fromMs: 12000, toMs: 21000 }], 10000);
  assert.deepStrictEqual(out.map((r) => Number.isFinite(r.netInMbps)), [true, false, false, true, true]);
  assert.ok(Number.isNaN(out[1].netInMbpsMax));
  assert.ok(out.every((r) => r.cpuPct === 7));
  assert.strictEqual(rows[1].netInMbps, 900, 'the rows passed in are untouched');
});

test('the reading that lands just after a test is left out with it', () => {
  const rows = [{ t: 30000, netInMbps: 900 }] as VitalsRowLike[];
  assert.ok(Number.isNaN(withoutSpeedTests(rows, [{ fromMs: 0, toMs: 25000 }], 10000)[0].netInMbps));
});

test('a tenfold scale keeps zero at the bottom and ordinary traffic visible', () => {
  assert.strictEqual(logPosition(0), 0);
  // On an even scale 10 of 1000 is 1% of the height, which is invisible.
  assert.ok(logPosition(10) / logPosition(1000) > 0.3);
  assert.deepStrictEqual(logTicks(1000), [0, 10, 100, 1000]);
  assert.deepStrictEqual(logTicks(1200), [0, 10, 100, 1000]);
  assert.deepStrictEqual(logTicks(10), [0, 1, 10]);
});

test('repositioning for a tenfold scale leaves gaps as gaps', () => {
  const s = toLogSeries(buildLaneSeries([{ t: 0, a: 9 }] as VitalsRowLike[], 'a', 0, 1000, 2));
  assert.strictEqual(s.columns[0]!.avg, 1);
  assert.strictEqual(s.columns[1], null);
});

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
