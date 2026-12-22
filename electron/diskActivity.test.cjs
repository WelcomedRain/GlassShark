'use strict';

/** node electron/diskActivity.test.cjs */

const assert = require('assert');
const { diskActivity } = require('./diskActivity.cjs');

let failures = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`  ok    ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  FAIL  ${name}`);
    console.log(`        ${err && err.message ? err.message : err}`);
  }
}

const T = 25_000_000; // 2.5 s in 100 ns ticks
const at = (name, idle, base, queue = 0, ts = base) => ({ name, idle, base, queue, ts });

console.log('diskActivity');

test('the first poll has nothing to compare with, so it reports nothing', () => {
  const r = diskActivity(null, [at('0 C:', 0, 0)]);
  assert.strictEqual(r.busyPct, null);
  assert.strictEqual(r.queue, null);
  assert.strictEqual(r.next.size, 1);
});

test('one pegged drive among idle ones reads as pegged, not averaged away', () => {
  const names = ['0 C:', '1 D:', '2 E:', '3 F:', '4 G:', '5 H:'];
  const first = diskActivity(null, names.map((n) => at(n, 0, 0)));
  const r = diskActivity(first.next, names.map((n, i) => at(n, i === 0 ? 0 : T, T)));
  assert.strictEqual(r.busyPct, 100);
});

test('the _Total row is ignored', () => {
  const first = diskActivity(null, [at('_Total', 0, 0), at('0 C:', 0, 0)]);
  const r = diskActivity(first.next, [at('_Total', 0, T), at('0 C:', T * 0.9, T)]);
  assert.strictEqual(r.busyPct, 10);
});

test('queue is the average over the interval, on the longest-queued drive', () => {
  const first = diskActivity(null, [at('0 C:', 0, 0), at('1 D:', 0, 0)]);
  const r = diskActivity(first.next, [at('0 C:', 0, T, T * 3), at('1 D:', T, T, 0)]);
  assert.strictEqual(r.queue, 3);
});

test('an idle machine reads zero, which is a reading and not an absence', () => {
  const first = diskActivity(null, [at('0 C:', 0, 0)]);
  const r = diskActivity(first.next, [at('0 C:', T, T)]);
  assert.strictEqual(r.busyPct, 0);
  assert.strictEqual(r.queue, 0);
});

test('idle ticks overshooting the clock slightly do not go negative', () => {
  const first = diskActivity(null, [at('0 C:', 0, 0)]);
  assert.strictEqual(diskActivity(first.next, [at('0 C:', T + 500, T)]).busyPct, 0);
});

test('counters running backwards are skipped rather than reported', () => {
  const first = diskActivity(null, [at('0 C:', T, T, T)]);
  const r = diskActivity(first.next, [at('0 C:', 0, 0, 0)]);
  assert.strictEqual(r.busyPct, null);
  assert.strictEqual(r.queue, null);
});

test('a drive plugged in mid-run joins on its second poll', () => {
  const first = diskActivity(null, [at('0 C:', 0, 0)]);
  const second = diskActivity(first.next, [at('0 C:', T, T), at('6 U:', 0, T)]);
  assert.strictEqual(second.busyPct, 0);
  const third = diskActivity(second.next, [at('0 C:', 2 * T, 2 * T), at('6 U:', T / 2, 2 * T)]);
  assert.strictEqual(third.busyPct, 50);
});

test('missing counters yield nothing, never a zero', () => {
  assert.strictEqual(diskActivity(null, null).busyPct, null);
  const first = diskActivity(null, [at('0 C:', 0, 0)]);
  const r = diskActivity(first.next, [{ name: '0 C:', idle: null, base: T, queue: 0, ts: T }]);
  assert.strictEqual(r.busyPct, null);
});

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
