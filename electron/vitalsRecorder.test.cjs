'use strict';

/** node electron/vitalsRecorder.test.cjs */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  createVitalsRecorder,
  FIELDS,
  TIERS,
  schemaFingerprint,
  _internals,
} = require('./vitalsRecorder.cjs');

let failures = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`  ok    ${name}`);
  } catch (err) {
    failures++;
    console.log(`  FAIL  ${name}`);
    console.log(`        ${err && err.message}`);
  }
}

function freshDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'gs-vitals-'));
}

/** A plausible full sample, so tests can vary one field at a time. */
function sampleAt(cpu) {
  const s = {};
  for (const f of FIELDS) s[f] = 1;
  s.cpuPct = cpu;
  return s;
}

const MIN = 60 * 1000;

console.log('vitalsRecorder');

test('a fresh recorder has no history and no error', () => {
  const r = createVitalsRecorder(freshDir());
  assert.strictEqual(r.getLoadError(), null);
  const stats = r.getStats();
  assert.strictEqual(stats.ok, true);
  assert.strictEqual(stats.tiers.fine.records, 0);
  assert.strictEqual(stats.tiers.coarse.records, 0);
  r.close();
});

test('a sample is held until its slot closes, then written', () => {
  const dir = freshDir();
  const r = createVitalsRecorder(dir);
  const t0 = 1700000000000;
  r.record(sampleAt(50), t0);
  // Still inside the same 10s slot: nothing has been committed yet.
  assert.strictEqual(r.getStats().tiers.fine.records, 0);
  r.record(sampleAt(50), t0 + 11000);
  assert.strictEqual(r.getStats().tiers.fine.records, 1);
  r.close();
});

test('the fine tier averages the samples inside one slot', () => {
  const dir = freshDir();
  const r = createVitalsRecorder(dir);
  const t0 = 1700000000000;
  r.record(sampleAt(20), t0);
  r.record(sampleAt(40), t0 + 2500);
  r.record(sampleAt(60), t0 + 5000);
  r.record(sampleAt(0), t0 + 20000); // closes the first slot
  const res = r.readRange(t0 - MIN, t0 + MIN, { tier: 'fine' });
  assert.strictEqual(res.ok, true);
  assert.ok(res.rows.length >= 1, 'expected a committed row');
  assert.strictEqual(Math.round(res.rows[0].cpuPct), 40, 'mean of 20/40/60');
  r.close();
});

test('the coarse tier keeps the peak as well as the mean', () => {
  const dir = freshDir();
  const r = createVitalsRecorder(dir);
  const t0 = 1700000000000;
  // A quiet minute with one short spike -- the mean hides it, the peak is the
  // whole reason the tier stores both.
  r.record(sampleAt(5), t0);
  r.record(sampleAt(5), t0 + 20000);
  r.record(sampleAt(99), t0 + 30000);
  r.record(sampleAt(5), t0 + 40000);
  r.record(sampleAt(5), t0 + 90000); // closes the minute
  const res = r.readRange(t0 - MIN, t0 + MIN, { tier: 'coarse' });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.rows.length, 1);
  assert.ok(res.rows[0].cpuPct < 40, `mean should stay low, got ${res.rows[0].cpuPct}`);
  assert.strictEqual(Math.round(res.rows[0].cpuPctMax), 99);
  r.close();
});

test('each minute reads back its own peak, not the first one', () => {
  // Shipped broken in 1.0.43 and 1.0.44: the reader dropped the row offset, so
  // every minute came back carrying the first minute's peaks. The test above
  // could not see it, because it only ever reads one row.
  const r = createVitalsRecorder(freshDir());
  const t0 = Math.floor(1700000000000 / MIN) * MIN;
  [30, 90, 60].forEach((peak, i) => {
    r.record(sampleAt(10), t0 + i * MIN);
    r.record(sampleAt(peak), t0 + i * MIN + 20000);
  });
  r.record(sampleAt(10), t0 + 3 * MIN); // closes the last minute
  const res = r.readRange(t0 - MIN, t0 + 5 * MIN, { tier: 'coarse' });
  assert.deepStrictEqual(res.rows.map((x) => Math.round(x.cpuPctMax)), [30, 90, 60]);
  r.close();
});

test('a missing sensor is stored as absent, not as zero', () => {
  const dir = freshDir();
  const r = createVitalsRecorder(dir);
  const t0 = 1700000000000;
  const noGpu = sampleAt(10);
  delete noGpu.gpuTempC;
  r.record(noGpu, t0);
  r.record(noGpu, t0 + 11000);
  const row = r.readRange(t0 - MIN, t0 + MIN, { tier: 'fine' }).rows[0];
  assert.ok(Number.isNaN(row.gpuTempC), 'absent sensor must not read as 0');
  assert.strictEqual(row.cpuPct, 10, 'the fields that were present still land');
  r.close();
});

test('a slot in which nothing was usable writes no record', () => {
  const dir = freshDir();
  const r = createVitalsRecorder(dir);
  const t0 = 1700000000000;
  const empty = {};
  for (const f of FIELDS) empty[f] = null;
  r.record(empty, t0);
  r.record(sampleAt(10), t0 + 11000);
  r.record(sampleAt(10), t0 + 22000);
  const rows = r.readRange(t0 - MIN, t0 + MIN, { tier: 'fine' }).rows;
  assert.strictEqual(rows.length, 1, 'only the usable slot should be on disk');
  r.close();
});

test('a gap in recording stays a gap', () => {
  const dir = freshDir();
  const r = createVitalsRecorder(dir);
  const t0 = 1700000000000;
  r.record(sampleAt(10), t0);
  r.record(sampleAt(10), t0 + 11000);
  // GlassShark was not running for an hour.
  const later = t0 + 3600 * 1000;
  r.record(sampleAt(80), later);
  r.record(sampleAt(80), later + 11000);
  const rows = r.readRange(t0 - MIN, later + MIN, { tier: 'fine' }).rows;

  // What matters is not the row count but that the silent hour is empty: a
  // chart has to be able to draw it as a gap rather than a flat line.
  const before = rows.filter((row) => row.t <= t0 + 60 * 1000);
  const during = rows.filter((row) => row.t > t0 + 60 * 1000 && row.t < later);
  const after = rows.filter((row) => row.t >= later);
  assert.ok(before.length > 0, 'the samples before the gap were kept');
  assert.strictEqual(during.length, 0, 'nothing was invented inside the gap');
  assert.ok(after.length > 0, 'the samples after the gap were kept');
  assert.ok(
    after[0].t - before[before.length - 1].t > 3000 * 1000,
    'the jump is visible to a reader'
  );
  r.close();
});

test('history survives a restart', () => {
  const dir = freshDir();
  const t0 = 1700000000000;
  const a = createVitalsRecorder(dir);
  a.record(sampleAt(33), t0);
  a.record(sampleAt(33), t0 + 11000);
  a.close();

  const b = createVitalsRecorder(dir);
  const rows = b.readRange(t0 - MIN, t0 + MIN, { tier: 'fine' }).rows;
  // Two slots were touched and close() committed the second, so both are here.
  assert.strictEqual(rows.length, 2);
  assert.ok(
    rows.every((row) => Math.round(row.cpuPct) === 33),
    'the values written before the restart came back intact'
  );
  b.close();
});

test('close() commits the slot still in progress', () => {
  const dir = freshDir();
  const t0 = 1700000000000;
  const a = createVitalsRecorder(dir);
  a.record(sampleAt(77), t0);
  a.close(); // quitting must not throw away the open bucket

  const b = createVitalsRecorder(dir);
  const rows = b.readRange(t0 - MIN, t0 + MIN, { tier: 'fine' }).rows;
  assert.strictEqual(rows.length, 1, 'the partial slot was flushed on close');
  assert.strictEqual(Math.round(rows[0].cpuPct), 77);
  b.close();
});

test('a changed field list starts a new file rather than misreading the old one', () => {
  const dir = freshDir();
  const t0 = 1700000000000;
  const a = createVitalsRecorder(dir);
  a.record(sampleAt(42), t0);
  a.record(sampleAt(42), t0 + 11000);
  a.close();

  // Simulate a build whose recorded fields differ.
  const sidecar = path.join(dir, 'vitals', 'vitals-schema.json');
  fs.writeFileSync(sidecar, JSON.stringify({ fingerprint: 'something-else' }));

  const b = createVitalsRecorder(dir);
  assert.strictEqual(b.getLoadError(), null);
  assert.strictEqual(b.getStats().tiers.fine.records, 0, 'old records discarded, not reinterpreted');
  assert.strictEqual(JSON.parse(fs.readFileSync(sidecar, 'utf8')).fingerprint, schemaFingerprint());
  b.close();
});

test('a truncated file is rebuilt instead of read', () => {
  const dir = freshDir();
  const t0 = 1700000000000;
  const a = createVitalsRecorder(dir);
  a.record(sampleAt(42), t0);
  a.record(sampleAt(42), t0 + 11000);
  a.close();

  const finePath = path.join(dir, 'vitals', TIERS.fine.file);
  fs.truncateSync(finePath, 100);

  const b = createVitalsRecorder(dir);
  assert.strictEqual(b.getLoadError(), null);
  assert.strictEqual(b.getStats().tiers.fine.records, 0);
  b.close();
});

test('the ring wraps instead of growing', () => {
  const dir = freshDir();
  const r = createVitalsRecorder(dir);
  const cap = TIERS.fine.spanMs / TIERS.fine.stepMs;
  const finePath = path.join(dir, 'vitals', TIERS.fine.file);
  const sizeBefore = fs.statSync(finePath).size;

  // Walk past the end of the fine ring. Only the timestamps matter here.
  const t0 = 1700000000000;
  for (let i = 0; i < cap + 50; i += 1) {
    r.record(sampleAt(i % 100), t0 + i * TIERS.fine.stepMs);
  }
  const stats = r.getStats();
  assert.strictEqual(stats.tiers.fine.records, cap, 'record count is capped at capacity');
  assert.strictEqual(fs.statSync(finePath).size, sizeBefore, 'the file never grew');

  // The earliest samples have been overwritten by the newest ones.
  const all = r.readRange(0, Number.MAX_SAFE_INTEGER, { tier: 'fine' }).rows;
  assert.ok(all[0].t > t0, 'the oldest records were evicted');
  r.close();
});

test('rows come back in time order after a wrap', () => {
  const dir = freshDir();
  const r = createVitalsRecorder(dir);
  const cap = TIERS.fine.spanMs / TIERS.fine.stepMs;
  const t0 = 1700000000000;
  for (let i = 0; i < cap + 25; i += 1) {
    r.record(sampleAt(50), t0 + i * TIERS.fine.stepMs);
  }
  const rows = r.readRange(0, Number.MAX_SAFE_INTEGER, { tier: 'fine' }).rows;
  for (let i = 1; i < rows.length; i += 1) {
    assert.ok(rows[i].t >= rows[i - 1].t, `out of order at ${i}`);
  }
  r.close();
});

test('a long range is served from the coarse tier', () => {
  const dir = freshDir();
  const now = 1700000000000;
  const r = createVitalsRecorder(dir, { now: () => now });
  // Six hours or less and recent -> fine; longer -> coarse.
  assert.strictEqual(r.readRange(now - 3600 * 1000, now).tier, 'fine');
  assert.strictEqual(r.readRange(now - 30 * 24 * 3600 * 1000, now).tier, 'coarse');
  // Short, but older than the fine tier can reach.
  assert.strictEqual(r.readRange(now - 30 * 24 * 3600 * 1000, now - 29 * 24 * 3600 * 1000).tier, 'coarse');
  r.close();
});

test('a nonsense range is refused rather than guessed at', () => {
  const r = createVitalsRecorder(freshDir());
  assert.strictEqual(r.readRange(100, 100).ok, false);
  assert.strictEqual(r.readRange(200, 100).ok, false);
  assert.strictEqual(r.readRange('x', 'y').ok, false);
  assert.deepStrictEqual(r.readRange(200, 100).rows, []);
  r.close();
});

test('a junk sample is refused without disturbing what is stored', () => {
  const dir = freshDir();
  const r = createVitalsRecorder(dir);
  const t0 = 1700000000000;
  r.record(sampleAt(60), t0);
  assert.strictEqual(r.record(null, t0).ok, false);
  assert.strictEqual(r.record('nope', t0).ok, false);
  r.record(sampleAt(60), t0 + 11000);
  const rows = r.readRange(t0 - MIN, t0 + MIN, { tier: 'fine' }).rows;
  assert.strictEqual(Math.round(rows[0].cpuPct), 60);
  r.close();
});

test('strings that are numbers are accepted, strings that are not are absent', () => {
  assert.strictEqual(_internals.num('42.5'), 42.5);
  assert.strictEqual(_internals.num(0), 0);
  assert.ok(Number.isNaN(_internals.num('')));
  assert.ok(Number.isNaN(_internals.num('n/a')));
  assert.ok(Number.isNaN(_internals.num(null)));
  assert.ok(Number.isNaN(_internals.num(undefined)));
  assert.ok(Number.isNaN(_internals.num(Infinity)));
  assert.ok(Number.isNaN(_internals.num(NaN)));
});

test('mean and max ignore absent values rather than counting them as zero', () => {
  assert.strictEqual(_internals.meanOf([10, NaN, 20]), 15);
  assert.strictEqual(_internals.maxOf([10, NaN, 20]), 20);
  assert.ok(Number.isNaN(_internals.meanOf([NaN, NaN])));
  assert.ok(Number.isNaN(_internals.maxOf([])));
  assert.strictEqual(_internals.maxOf([-5, -1]), -1);
});

test('the files stay inside the budget the design claimed', () => {
  const stats = createVitalsRecorder(freshDir()).getStats();
  const totalMB = (stats.tiers.fine.bytes + stats.tiers.coarse.bytes) / 1048576;
  assert.ok(totalMB < 20, `vitals history should stay small, got ${totalMB.toFixed(1)} MB`);
  assert.ok(stats.tiers.fine.bytes / 1048576 < 6, 'fine tier under 6 MB');
});

test('an unusable data directory degrades instead of throwing', () => {
  // A file where the directory needs to be.
  const base = freshDir();
  fs.writeFileSync(path.join(base, 'vitals'), 'not a directory');
  const r = createVitalsRecorder(base);
  assert.ok(r.getLoadError(), 'the failure is reported');
  assert.strictEqual(r.record(sampleAt(10), 1700000000000).ok, false);
  assert.strictEqual(r.readRange(1, 2).ok, false);
  assert.strictEqual(r.getStats().ok, false);
  r.close(); // must not throw
});

console.log(failures === 0 ? '\nall passed' : `\n${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
