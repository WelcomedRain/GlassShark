'use strict';

/**
 * Tests for the NVIDIA sensor reader. Plain node, no framework:
 *
 *   node electron/nvidiaSensors.test.cjs
 *
 * Non-zero exit on failure. The last test spawns the real nvidia-smi, so it
 * passes two ways: on a machine with an NVIDIA GPU it must report readings, and
 * on a machine without one it must settle into unavailable rather than retry
 * forever or report zeros.
 */

const assert = require('assert');
const g = require('./nvidiaSensors.cjs');

let failures = 0;
function test(name, fn) {
  try {
    g._reset();
    fn();
    console.log(`  ok    ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  FAIL  ${name}`);
    console.log(`        ${err && err.message ? err.message : err}`);
  }
}

// A row as nvidia-smi actually prints it: CRLF, spaces after the commas.
const row = (over) => {
  const f = Object.assign(
    {
      index: 0,
      name: 'NVIDIA GeForce RTX 4090',
      util: 26,
      temp: 36,
      power: '19.51',
      clock: 210,
      memClock: 405,
      vramUsed: 2149,
      vramTotal: 24564,
      fan: 0,
    },
    over
  );
  return `${f.index}, ${f.name}, ${f.util}, ${f.temp}, ${f.power}, ${f.clock}, ${f.memClock}, ${f.vramUsed}, ${f.vramTotal}, ${f.fan}\r\n`;
};

console.log('--- parsing ---');

test('a real row parses into the primary GPU', () => {
  g._onStdout(row({}));
  const s = g.getSnapshot();
  assert.strictEqual(s.available, true, 'must be available');
  assert.strictEqual(s.gpuCount, 1);
  assert.strictEqual(s.primary.name, 'NVIDIA GeForce RTX 4090');
  assert.strictEqual(s.primary.utilizationPct, 26);
  assert.strictEqual(s.primary.temperatureC, 36);
  assert.strictEqual(s.primary.powerW, 19.51);
  assert.strictEqual(s.primary.clockMhz, 210);
  assert.strictEqual(s.primary.vramUsedMB, 2149);
  assert.strictEqual(s.primary.vramTotalMB, 24564, 'the 24 GB total AdapterRAM gets wrong');
  assert.strictEqual(s.primary.fanPct, 0, 'a stopped fan is 0, not null');
});

test('a row split across two chunks still parses', () => {
  const line = row({});
  g._onStdout(line.slice(0, 12));
  assert.strictEqual(g.getSnapshot().available, false, 'half a line is not a reading');
  g._onStdout(line.slice(12));
  assert.strictEqual(g.getSnapshot().primary.utilizationPct, 26);
});

test('two rows in one chunk both parse', () => {
  g._onStdout(row({ index: 0 }) + row({ index: 1, name: 'NVIDIA RTX A2000', vramTotal: 6144 }));
  const s = g.getSnapshot();
  assert.strictEqual(s.gpuCount, 2);
  assert.strictEqual(s.primary.name, 'NVIDIA GeForce RTX 4090', 'the biggest card is the primary');
});

test('[N/A] fields become null, never zero', () => {
  g._onStdout(row({ temp: '[N/A]', power: '[Not Supported]', fan: '[N/A]' }));
  const p = g.getSnapshot().primary;
  assert.strictEqual(p.temperatureC, null, 'an unreported temperature is not 0 degrees');
  assert.strictEqual(p.powerW, null, 'unreported power is not 0 W');
  assert.strictEqual(p.fanPct, null, 'a card with no fan sensor is not a fan at rest');
  assert.strictEqual(p.utilizationPct, 26, 'the fields that did report still land');
});

test('a comma inside the GPU name does not shift the fields', () => {
  g._onStdout(row({ name: 'NVIDIA GeForce RTX 4090, Founders Edition' }));
  const p = g.getSnapshot().primary;
  assert.strictEqual(p.name, 'NVIDIA GeForce RTX 4090, Founders Edition');
  assert.strictEqual(p.vramTotalMB, 24564, 'fields are read from the end, so the name may contain commas');
});

test('a short row is counted, not half-applied', () => {
  g._onStdout('0, NVIDIA GeForce RTX 4090, 26\r\n');
  assert.strictEqual(g.getSnapshot().available, false);
  assert.strictEqual(g._state.unparseableLines, 1);
});

test('nvidia-smi error text is not mistaken for a reading', () => {
  g._onStdout('NVIDIA-SMI has failed because it could not communicate with the driver\r\n');
  assert.strictEqual(g.getSnapshot().available, false);
  assert.ok(g._state.unparseableLines >= 1);
});

test('a stale reading is dropped rather than frozen on screen', () => {
  g._onStdout(row({}));
  assert.strictEqual(g.getSnapshot().available, true);
  for (const gpu of g._state.gpus.values()) gpu.updatedAt -= 20000;
  const s = g.getSnapshot();
  assert.strictEqual(s.available, false, 'a wedged reader must not keep publishing an old number');
  assert.strictEqual(s.primary, null);
});

test('a later row replaces the earlier one', () => {
  g._onStdout(row({ util: 26 }));
  g._onStdout(row({ util: 94 }));
  const s = g.getSnapshot();
  assert.strictEqual(s.gpuCount, 1, 'same index is one GPU, not two');
  assert.strictEqual(s.primary.utilizationPct, 94);
});

console.log('');
console.log('--- real nvidia-smi ---');

function liveSpawn() {
  return new Promise((resolve) => {
    g._reset();
    g.start({ intervalMs: 250 });
    setTimeout(() => {
      const s = g.getSnapshot();
      const label = 'real nvidia-smi either reports readings or reports unavailable';
      try {
        if (s.available) {
          assert.ok(s.primary, 'available must come with a primary GPU');
          assert.ok(/nvidia|geforce|quadro|tesla|rtx|gtx/i.test(s.primary.name), `odd GPU name: ${s.primary.name}`);
          assert.ok(
            s.primary.vramTotalMB === null || s.primary.vramTotalMB > 0,
            'VRAM total must be a real figure or null'
          );
          console.log(`  ok    ${label} (reporting: ${s.primary.name})`);
        } else {
          assert.strictEqual(s.phase, 'unavailable', `expected unavailable, got phase ${s.phase}`);
          assert.ok(s.reason, 'unavailable must carry a reason');
          assert.strictEqual(g._state.retryTimer, null, 'must not retry forever');
          console.log(`  ok    ${label} (unavailable: ${s.reason})`);
        }
        assert.strictEqual(g._state.unparseableLines, 0, 'the real output must parse cleanly');
      } catch (err) {
        failures += 1;
        console.log(`  FAIL  ${label}`);
        console.log(`        ${err.message}`);
        console.log(`        snapshot: ${JSON.stringify(s)}`);
      }
      g.stop();
      assert.strictEqual(g._state.child, null, 'stop must leave no child behind');
      resolve();
    }, 3000);
  });
}

liveSpawn().then(() => {
  console.log('');
  console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILED`);
  process.exit(failures === 0 ? 0 : 1);
});
