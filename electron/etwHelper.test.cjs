'use strict';

/**
 * Tests for the ETW helper owner. Plain node, no framework:
 *
 *   node electron/etwHelper.test.cjs
 *
 * Non-zero exit on failure. Runs UNELEVATED on purpose — the not_elevated path
 * is the one a standard-account user takes, and it must leave the app on the
 * estimate path rather than showing zeros.
 */

const assert = require('assert');
const h = require('./etwHelper.cjs');

let failures = 0;
function test(name, fn) {
  try {
    h._reset();
    fn();
    console.log(`  ok    ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  FAIL  ${name}`);
    console.log(`        ${err && err.message ? err.message : err}`);
  }
}

const netLine = (rows, ts) =>
  JSON.stringify({ t: 'net', ts, dur: 1000, rows }) + '\n';
const statLine = (lost, evts, rssMb) =>
  JSON.stringify({ t: 'stat', ts: Date.now(), evts, lost, rssMb }) + '\n';

const row = (over) =>
  Object.assign(
    { pid: 1234, p: 6, la: '192.168.4.247', lp: 50519, ra: '142.250.1.1', rp: 443, in: 1000, out: 50, ie: 5, oe: 2 },
    over
  );

console.log('--- line buffering ---');

test('a whole line in one chunk is parsed', () => {
  h._feed(netLine([row()], Date.now()));
  const s = h.getSnapshot();
  assert.strictEqual(s.rows.length, 1);
  assert.strictEqual(s.rows[0].rp, 443);
  assert.strictEqual(s.unparseableLines, 0);
});

test('a line split mid-JSON across two chunks is parsed', () => {
  const line = netLine([row()], Date.now());
  const cut = Math.floor(line.length / 2);
  h._feed(line.slice(0, cut));
  assert.strictEqual(h.getSnapshot().rows.length, 0, 'must not parse a partial line');
  h._feed(line.slice(cut));
  assert.strictEqual(h.getSnapshot().rows.length, 1);
  assert.strictEqual(h._state.unparseableLines, 0);
});

test('a line split one byte at a time is parsed', () => {
  const line = netLine([row({ rp: 8443 })], Date.now());
  for (const ch of line) h._feed(ch);
  const s = h.getSnapshot();
  assert.strictEqual(s.rows.length, 1);
  assert.strictEqual(s.rows[0].rp, 8443);
  assert.strictEqual(s.unparseableLines, 0);
});

test('several lines in one chunk are all parsed', () => {
  const ts = Date.now();
  h._feed(netLine([row()], ts) + statLine(0, 99, 13) + netLine([row(), row({ pid: 9 })], ts));
  const s = h.getSnapshot();
  assert.strictEqual(s.rows.length, 2, 'latest bucket wins');
  assert.strictEqual(s.events, 99);
  assert.strictEqual(s.bucketsSeen, 2);
  assert.strictEqual(s.unparseableLines, 0);
});

test('a chunk boundary landing exactly on the newline is handled', () => {
  const line = netLine([row()], Date.now());
  h._feed(line.slice(0, line.length - 1));
  assert.strictEqual(h.getSnapshot().rows.length, 0);
  h._feed('\n');
  assert.strictEqual(h.getSnapshot().rows.length, 1);
});

test('blank lines are ignored, not counted as unparseable', () => {
  h._feed('\n\n   \n' + netLine([row()], Date.now()) + '\n');
  assert.strictEqual(h._state.unparseableLines, 0);
  assert.strictEqual(h.getSnapshot().rows.length, 1);
});

test('garbage is counted and does not poison later lines', () => {
  h._feed('not json at all\n' + netLine([row()], Date.now()));
  const s = h.getSnapshot();
  assert.strictEqual(s.unparseableLines, 1);
  assert.strictEqual(s.rows.length, 1, 'recovers on the next good line');
});

test('an unknown message type is counted, not treated as a bucket', () => {
  h._feed(JSON.stringify({ t: 'something-new', x: 1 }) + '\n');
  assert.strictEqual(h._state.unparseableLines, 1);
  assert.strictEqual(h.getSnapshot().available, false);
});

console.log('--- honesty fields ---');

test('lost events are surfaced even while available', () => {
  h._feed(netLine([row()], Date.now()) + statLine(77, 5000, 14));
  const s = h.getSnapshot();
  assert.strictEqual(s.available, true);
  assert.strictEqual(s.lost, 77, 'a shortfall must never be silently dropped');
});

test('a stale bucket is not available and says why', () => {
  h._feed(netLine([row()], Date.now() - 60000));
  const s = h.getSnapshot();
  assert.strictEqual(s.available, false);
  assert.strictEqual(s.reason, 'stale');
  assert.deepStrictEqual(s.rows, [], 'stale rows must not be served as current');
});

test('no data at all is unavailable with empty rows', () => {
  const s = h.getSnapshot();
  assert.strictEqual(s.available, false);
  assert.deepStrictEqual(s.rows, []);
  assert.strictEqual(s.lost, 0);
});

test('a fatal not_elevated is permanent and reported, not retried', () => {
  h._feed(JSON.stringify({ t: 'fatal', code: 'not_elevated', msg: 'needs admin' }) + '\n');
  const s = h.getSnapshot();
  assert.strictEqual(s.available, false);
  assert.strictEqual(s.phase, 'permanent-failure');
  assert.strictEqual(s.reason, 'not_elevated');
  assert.strictEqual(h._state.retryTimer, null, 'must not retry a permanent failure');
});

test('a retryable fatal schedules a retry', () => {
  h._feed(JSON.stringify({ t: 'fatal', code: 'session_start_failed', msg: 'busy' }) + '\n');
  assert.strictEqual(h.getSnapshot().phase, 'retrying');
  assert.notStrictEqual(h._state.retryTimer, null);
  h.stop();
});

test('a delivered bucket resets the backoff; a fatal alone does not', () => {
  h._feed(JSON.stringify({ t: 'fatal', code: 'session_start_failed' }) + '\n');
  const after = h._state.retryIndex;
  assert.ok(after > 0, 'a fatal must advance the backoff');
  h.stop();
  h._state.phase = 'starting';
  h._feed(netLine([row()], Date.now()));
  assert.strictEqual(h._state.retryIndex, 0, 'only a real bucket proves the session works');
});

test('rows beyond the cap are dropped and admitted', () => {
  const many = [];
  for (let i = 0; i < 5000; i += 1) many.push(row({ lp: 1024 + i }));
  h._feed(netLine(many, Date.now()));
  const s = h.getSnapshot();
  assert.strictEqual(s.rows.length, 4096);
  assert.strictEqual(s.rowsTruncated, true, 'truncation must be visible, not silent');
});

test('an unterminated megabyte is abandoned without unbounded growth', () => {
  h._feed('x'.repeat(1100000));
  assert.strictEqual(h._state.partial.length, 0);
  assert.strictEqual(h._state.unparseableLines, 1);
  h._feed(netLine([row()], Date.now()));
  assert.strictEqual(h.getSnapshot().rows.length, 1, 'recovers afterwards');
});

console.log('--- exe resolution ---');

test('candidate paths include the dev publish location', () => {
  const paths = h._candidatePaths();
  assert.ok(paths.length > 0);
  assert.ok(
    paths.some((p) => p.includes('GlassSharkEtw') && p.endsWith('glassshark-etw.exe')),
    `no dev candidate in ${JSON.stringify(paths)}`
  );
});

test('a missing exe is a reason, not a throw', () => {
  const resolved = h._resolveExe();
  assert.ok(resolved === null || typeof resolved === 'string');
});

console.log('--- live spawn (unelevated) ---');

function liveSpawn() {
  return new Promise((resolve) => {
    h._reset();
    if (!h._resolveExe()) {
      console.log('  skip  helper not built; run dotnet publish to cover this');
      resolve();
      return;
    }
    h.start({ intervalMs: 500 });
    // The helper decides and exits immediately; give it room on a cold start.
    setTimeout(() => {
      const s = h.getSnapshot();
      try {
        assert.strictEqual(s.available, false, 'unelevated must not report available');
        assert.strictEqual(s.phase, 'permanent-failure');
        assert.strictEqual(s.reason, 'not_elevated');
        assert.deepStrictEqual(s.rows, []);
        assert.strictEqual(h._state.retryTimer, null, 'must not retry forever when unelevated');
        assert.strictEqual(h._state.child, null, 'child must be reaped');
        console.log('  ok    real helper reports not_elevated and stops cleanly');
      } catch (err) {
        failures += 1;
        console.log('  FAIL  real helper reports not_elevated and stops cleanly');
        console.log(`        ${err.message}`);
        console.log(`        snapshot: ${JSON.stringify(s)}`);
      }
      h.stop();
      resolve();
    }, 3000);
  });
}

liveSpawn().then(() => {
  console.log('');
  console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILED`);
  process.exit(failures === 0 ? 0 : 1);
});
