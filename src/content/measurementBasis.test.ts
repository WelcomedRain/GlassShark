/**
 * npx tsx src/content/measurementBasis.test.ts
 *
 * The registry is typed `Record<ActiveTab, PageBasis>`, so a page that exists
 * but is undocumented is already a compile error. These checks cover what the
 * type cannot: that the prose is actually there, that the ordering list stays
 * in step, and that the legends are short enough to sit under a heading.
 */

import assert from 'node:assert';
import type { ActiveTab } from '../types/network';
import {
  MEASUREMENT_BASIS,
  MEASUREMENT_BASIS_ORDER,
  MEASUREMENT_PRINCIPLES,
} from './measurementBasis';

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

console.log('measurementBasis');

const ids = Object.keys(MEASUREMENT_BASIS) as ActiveTab[];

test('the order list covers every page exactly once', () => {
  assert.strictEqual(
    MEASUREMENT_BASIS_ORDER.length,
    ids.length,
    'MEASUREMENT_BASIS_ORDER must list every page in the registry'
  );
  assert.strictEqual(
    new Set(MEASUREMENT_BASIS_ORDER).size,
    MEASUREMENT_BASIS_ORDER.length,
    'no page may be listed twice'
  );
  for (const id of ids) {
    assert.ok(
      MEASUREMENT_BASIS_ORDER.includes(id),
      `"${id}" is in the registry but missing from MEASUREMENT_BASIS_ORDER`
    );
  }
});

test('every page says what it measures, from where, and how often', () => {
  for (const id of ids) {
    const basis = MEASUREMENT_BASIS[id];
    for (const field of ['title', 'legend', 'measures', 'source', 'cadence'] as const) {
      assert.ok(
        typeof basis[field] === 'string' && basis[field].trim().length > 0,
        `"${id}" has an empty ${field}`
      );
    }
  }
});

test('legends are short enough to sit under a heading', () => {
  // Long enough to be useful, short enough not to become a paragraph. The
  // Hardware legend is the longest one that still reads well in the app.
  for (const id of ids) {
    const { legend } = MEASUREMENT_BASIS[id];
    assert.ok(
      legend.length <= 200,
      `the "${id}" legend is ${legend.length} characters; keep it under 200 or move the detail into source/limits`
    );
  }
});

test('a legend is one line, not a list', () => {
  for (const id of ids) {
    assert.ok(
      !MEASUREMENT_BASIS[id].legend.includes('\n'),
      `the "${id}" legend contains a newline`
    );
  }
});

test('a page that cannot measure everything says so', () => {
  // Every page currently has a real limitation. If one genuinely does not,
  // delete it from this list in the same commit and say why.
  const mustDeclareLimits: ActiveTab[] = [
    'graph',
    'map',
    'scanner',
    'performance',
    'inspect',
    'firewall',
    'usage',
    'hardware',
    'alerts',
  ];
  for (const id of mustDeclareLimits) {
    const limits = MEASUREMENT_BASIS[id].limits;
    assert.ok(
      typeof limits === 'string' && limits.trim().length > 0,
      `"${id}" declares no limits`
    );
  }
});

test('the measurement principles are present and non-empty', () => {
  assert.ok(MEASUREMENT_PRINCIPLES.length >= 4, 'expected the core principles to be documented');
  for (const p of MEASUREMENT_PRINCIPLES) {
    assert.ok(p.heading.trim().length > 0, 'a principle has no heading');
    assert.ok(p.body.trim().length > 20, `the "${p.heading}" principle has no real body`);
  }
});

test('the facts that changed in 1.0.39 are reflected, not left stale', () => {
  // These are the specific claims most likely to drift out of date, because
  // each one was wrong at some point in this app's history.
  assert.match(
    MEASUREMENT_BASIS.graph.source,
    /Kernel-Network/,
    'the Graph must name the ETW provider it measures from'
  );
  assert.match(
    MEASUREMENT_BASIS.graph.limits || '',
    /127\.0\.0\.1/,
    'the loopback exclusion must stay documented'
  );
  assert.match(
    MEASUREMENT_BASIS.hardware.source,
    /nvidia-smi/,
    'the GPU source must stay documented'
  );
  assert.match(
    MEASUREMENT_BASIS.hardware.source,
    /LibreHardwareMonitor/,
    'the temperature source must stay documented'
  );
});

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
