'use strict';

/**
 * Tests for the history store's byte accounting. Plain node, no framework:
 *
 *   node electron/historyStore.test.cjs
 *
 * Non-zero exit on failure.
 *
 * The thing under test is which of two paths credits an app: ETW's measured
 * per-process bytes, or the socket-share apportionment that runs when ETW is
 * not delivering. They must key apps identically, they must never both run
 * for the same interval, and the query has to be able to say which produced
 * the numbers it is returning.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { createHistoryStore } = require('./historyStore.cjs');

let failures = 0;
const tempDirs = [];

function test(name, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-hist-'));
  tempDirs.push(dir);
  try {
    fn(createHistoryStore(dir), dir);
    console.log(`  ok    ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  FAIL  ${name}`);
    console.log(`        ${err && err.message ? err.message : err}`);
  }
}

// --- fixtures --------------------------------------------------------------

const PROCS = [
  { pid: 100, name: 'chrome', path: 'C:\\Program Files\\Google\\Chrome\\chrome.exe', description: 'Google Chrome' },
  { pid: 200, name: 'spotify', path: 'C:\\Users\\x\\Spotify\\spotify.exe', description: 'Spotify' },
];

/** Many sockets for Spotify, one for Chrome: apportionment would favour Spotify 3:1. */
const CONNS = [
  { pid: 100 },
  { pid: 200 },
  { pid: 200 },
  { pid: 200 },
];

const nic = (rx, tx) => [{ name: 'Ethernet', rxBytes: rx, txBytes: tx }];

/** First call only establishes the counter baseline; it credits nothing. */
function baseline(store, t) {
  store.recordSample({ timestamp: t, adapters: nic(0, 0), connections: CONNS, processes: PROCS });
}

const byName = (apps) => Object.fromEntries(apps.map((a) => [a.n, a]));

const QUERY_SPAN = { startMs: Date.now() - 3600_000, endMs: Date.now() + 3600_000 };
const q = (store) => store.query(QUERY_SPAN);

// --- measured path ---------------------------------------------------------

console.log('--- measured path ---');

test('ETW bytes go to the owning app, not to the socket leader', (store) => {
  const t = Date.now();
  baseline(store, t);
  store.recordSample({
    timestamp: t + 1000,
    adapters: nic(1_000_000, 100_000),
    connections: CONNS,
    processes: PROCS,
    measured: { byPid: [{ pid: 100, in: 900_000, out: 90_000 }], in: 900_000, out: 90_000 },
  });

  const apps = byName(q(store).apps);
  assert.ok(apps['Google Chrome'], 'Chrome is credited');
  assert.strictEqual(apps['Google Chrome'].in, 900_000);
  assert.strictEqual(apps['Google Chrome'].out, 90_000);
  assert.strictEqual(
    apps['Spotify'],
    undefined,
    'Spotify holds 3 of 4 sockets but moved no measured bytes, so it gets nothing'
  );
});

test('an app ETW did not report reads zero, it is not given a share', (store) => {
  const t = Date.now();
  baseline(store, t);
  store.recordSample({
    timestamp: t + 1000,
    adapters: nic(1_000_000, 0),
    connections: CONNS,
    processes: PROCS,
    measured: { byPid: [{ pid: 200, in: 500_000, out: 0 }], in: 500_000, out: 0 },
  });
  const apps = byName(q(store).apps);
  assert.strictEqual(apps['Spotify'].in, 500_000);
  assert.strictEqual(apps['Google Chrome'], undefined);
});

test('bytes from a process that has already exited are kept, not dropped', (store) => {
  const t = Date.now();
  baseline(store, t);
  store.recordSample({
    timestamp: t + 1000,
    adapters: nic(300_000, 0),
    connections: CONNS,
    processes: PROCS,
    measured: { byPid: [{ pid: 999, in: 250_000, out: 0 }], in: 250_000, out: 0 },
  });
  const res = q(store);
  const apps = byName(res.apps);
  const exited = apps['Process Exited (unattributed)'];
  assert.ok(exited, 'the bytes have a home');
  assert.strictEqual(exited.in, 250_000);
  assert.strictEqual(res.attributed.in, 250_000, 'and they stay in the attributed total');
});

// --- apportioned path ------------------------------------------------------

console.log('--- apportioned path ---');

test('with no measured bytes the adapter delta is still apportioned by sockets', (store) => {
  const t = Date.now();
  baseline(store, t);
  store.recordSample({
    timestamp: t + 1000,
    adapters: nic(400_000, 0),
    connections: CONNS,
    processes: PROCS,
  });
  const res = q(store);
  const apps = byName(res.apps);
  assert.ok(apps['Spotify'], 'socket leader is credited');
  assert.strictEqual(
    res.attributed.in,
    400_000,
    'apportionment conserves the delta exactly, so attributed equals the wire'
  );
});

test('an empty measured drain falls through to apportionment', (store) => {
  // ETW running but genuinely silent for an interval must not blank the hour.
  const t = Date.now();
  baseline(store, t);
  store.recordSample({
    timestamp: t + 1000,
    adapters: nic(400_000, 0),
    connections: CONNS,
    processes: PROCS,
    measured: { byPid: [], in: 0, out: 0 },
  });
  assert.strictEqual(q(store).attributed.in, 400_000);
});

test('both paths key the same process identically', (store) => {
  const t = Date.now();
  baseline(store, t);
  // measured first...
  store.recordSample({
    timestamp: t + 1000,
    adapters: nic(100_000, 0),
    connections: [{ pid: 100 }],
    processes: PROCS,
    measured: { byPid: [{ pid: 100, in: 100_000, out: 0 }], in: 100_000, out: 0 },
  });
  // ...then apportioned, with Chrome the only socket holder.
  store.recordSample({
    timestamp: t + 2000,
    adapters: nic(300_000, 0),
    connections: [{ pid: 100 }],
    processes: PROCS,
  });
  const chromeRows = q(store).apps.filter((a) => a.n === 'Google Chrome');
  assert.strictEqual(chromeRows.length, 1, 'one row, not one per path');
  assert.strictEqual(chromeRows[0].in, 300_000);
});

// --- what the query can say about its own numbers --------------------------

console.log('--- measured vs apportioned reporting ---');

test('a measured range reports measuredShare 1 and estimated false', (store) => {
  const t = Date.now();
  baseline(store, t);
  store.recordSample({
    timestamp: t + 1000,
    adapters: nic(1_000_000, 0),
    connections: CONNS,
    processes: PROCS,
    measured: { byPid: [{ pid: 100, in: 900_000, out: 0 }], in: 900_000, out: 0 },
  });
  const res = q(store);
  assert.strictEqual(res.measuredShare, 1);
  assert.strictEqual(res.estimated, false);
  assert.strictEqual(res.apportionedBytes, 0);
});

test('an apportioned range reports measuredShare 0 and estimated true', (store) => {
  const t = Date.now();
  baseline(store, t);
  store.recordSample({
    timestamp: t + 1000,
    adapters: nic(400_000, 0),
    connections: CONNS,
    processes: PROCS,
  });
  const res = q(store);
  assert.strictEqual(res.measuredShare, 0);
  assert.strictEqual(res.estimated, true);
  assert.strictEqual(res.apportionedBytes, 400_000);
});

test('a mixed range reports the share, not a flattened boolean', (store) => {
  // ETW stopping for part of an hour is ordinary: it needs elevation and can
  // restart. A week must not read as fully estimated because of one minute.
  const t = Date.now();
  baseline(store, t);
  store.recordSample({
    timestamp: t + 1000,
    adapters: nic(1_000_000, 0),
    connections: CONNS,
    processes: PROCS,
    measured: { byPid: [{ pid: 100, in: 750_000, out: 0 }], in: 750_000, out: 0 },
  });
  store.recordSample({
    timestamp: t + 2000,
    adapters: nic(1_250_000, 0),
    connections: CONNS,
    processes: PROCS,
  });
  const res = q(store);
  assert.strictEqual(res.apportionedBytes, 250_000);
  assert.strictEqual(res.attributed.in, 1_000_000);
  assert.strictEqual(res.measuredShare, 0.75);
  assert.strictEqual(res.estimated, true);
});

test('attributed is the sum of the app rows, and is not the wire total', (store) => {
  // The gap is headers and bare acknowledgements, which belong to no app.
  // Gene's decision 2026-12-12: proportions are of attributed, so the app
  // rows must add to attributed exactly.
  const t = Date.now();
  baseline(store, t);
  store.recordSample({
    timestamp: t + 1000,
    adapters: nic(1_000_000, 200_000),
    connections: CONNS,
    processes: PROCS,
    measured: {
      byPid: [
        { pid: 100, in: 600_000, out: 100_000 },
        { pid: 200, in: 300_000, out: 50_000 },
      ],
      in: 900_000,
      out: 150_000,
    },
  });
  const res = q(store);
  assert.strictEqual(res.totals.in, 1_000_000, 'wire total is the adapter delta');
  assert.strictEqual(res.attributed.in, 900_000, 'attributed is less, by the header overhead');
  assert.strictEqual(res.attributed.out, 150_000);

  const sumIn = res.apps.reduce((a, x) => a + x.in, 0);
  const sumOut = res.apps.reduce((a, x) => a + x.out, 0);
  assert.strictEqual(sumIn, res.attributed.in, 'every share adds up');
  assert.strictEqual(sumOut, res.attributed.out);
});

// --- persisted rows --------------------------------------------------------

console.log('--- stored rows ---');

function writeAppRows(dir, rows) {
  const d = new Date();
  const ym = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  const h = `${ym}-${String(d.getUTCDate()).padStart(2, '0')}T${String(d.getUTCHours()).padStart(2, '0')}`;
  const histDir = path.join(dir, 'history');
  fs.mkdirSync(histDir, { recursive: true });
  fs.writeFileSync(
    path.join(histDir, `apps-${ym}.jsonl`),
    rows.map((r) => JSON.stringify(Object.assign({ h }, r))).join('\n') + '\n',
    'utf8'
  );
  return h;
}

test('a row written before the apportioned field existed reads as apportioned', (store, dir) => {
  // Those rows predate ETW accounting entirely, so every byte in them was a
  // socket-share guess. Reading a missing field as zero would claim they were
  // measured.
  writeAppRows(dir, [{ k: 'legacy', n: 'Legacy App', in: 500, out: 100 }]);
  const res = createHistoryStore(dir).query(QUERY_SPAN);
  assert.strictEqual(res.apportionedBytes, 600);
  assert.strictEqual(res.measuredShare, 0);
  assert.strictEqual(res.estimated, true);
});

test('a row carrying a zero apportioned field reads as measured', (store, dir) => {
  writeAppRows(dir, [{ k: 'm', n: 'Measured App', in: 500, out: 100, a: 0 }]);
  const res = createHistoryStore(dir).query(QUERY_SPAN);
  assert.strictEqual(res.apportionedBytes, 0);
  assert.strictEqual(res.measuredShare, 1);
  assert.strictEqual(res.estimated, false);
});

test('a stored apportioned share larger than the row is clamped', (store, dir) => {
  writeAppRows(dir, [{ k: 'x', n: 'Odd App', in: 100, out: 0, a: 99999 }]);
  const res = createHistoryStore(dir).query(QUERY_SPAN);
  assert.strictEqual(res.apportionedBytes, 100, 'cannot exceed the bytes it describes');
  assert.strictEqual(res.measuredShare, 0);
});

// --- teardown --------------------------------------------------------------

for (const d of tempDirs) {
  try {
    fs.rmSync(d, { recursive: true, force: true });
  } catch {
    // best effort
  }
}

console.log('');
if (failures > 0) {
  console.log(`${failures} FAILED`);
  process.exit(1);
}
console.log('ALL PASS');
