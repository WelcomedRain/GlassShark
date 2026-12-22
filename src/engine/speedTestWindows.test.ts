/** npx tsx src/engine/speedTestWindows.test.ts */

import assert from 'assert';
import { beginTestWindow, loadTestWindows, mergeTestWindows, TYPICAL_TEST_MS } from './speedTestWindows';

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

const store = new Map<string, string>();
(globalThis as any).window = {
  localStorage: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  },
};

console.log('speedTestWindows');

test('results saved before windows existed get a typical length, ending when they finished', () => {
  assert.deepStrictEqual(mergeTestWindows(null, [{ timestamp: 1_000_000 }]), [
    { id: 'r-1000000', fromMs: 1_000_000 - TYPICAL_TEST_MS, toMs: 1_000_000 },
  ]);
});

test('a result inside a measured window is not counted twice', () => {
  const w = { id: 'w', fromMs: 100_000, toMs: 140_000 };
  assert.deepStrictEqual(mergeTestWindows([w], [{ timestamp: 139_500 }]), [w]);
});

test('damaged storage yields nothing rather than failing', () => {
  assert.deepStrictEqual(mergeTestWindows({ a: 1 }, 'nope'), []);
  assert.deepStrictEqual(mergeTestWindows([null, { fromMs: 5, toMs: 1 }], [null, {}]), []);
  store.set('glassshark_speedtest_windows_v1', '{broken');
  assert.deepStrictEqual(loadTestWindows(), []);
  store.clear();
});

test('a test is marked from the moment it starts, and keeps its real end', () => {
  const realNow = Date.now;
  let now = 5_000_000_000;
  Date.now = () => now;
  try {
    const end = beginTestWindow();
    assert.strictEqual(loadTestWindows()[0].toMs - now, TYPICAL_TEST_MS, 'marked up front');
    now += 12_000; // cancelled early
    end();
    const [only, ...rest] = loadTestWindows();
    assert.strictEqual(rest.length, 0, 'the same window, not a second one');
    assert.strictEqual(only.toMs - only.fromMs, 12_000);
  } finally {
    Date.now = realNow;
  }
});

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
