'use strict';

/** node electron/speedTest.test.cjs */

const assert = require('assert');
const { coloFromRay, coloFromMeta } = require('./speedTest.cjs')._internals;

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

console.log('speedTest');

test('the answering city comes from the cf-ray suffix', () => {
  assert.strictEqual(coloFromRay('a6e0fdc6efd35336-EWR'), 'EWR');
  assert.strictEqual(coloFromRay('a6e0fdc6efd35336-ewr'), 'EWR');
});

test('a ray with no city names none', () => {
  for (const v of ['a6e0fdc6efd35336', '', undefined, null, ['x-EWR']]) {
    assert.strictEqual(coloFromRay(v), '');
  }
});

test('both shapes Cloudflare has used for colo are read', () => {
  assert.strictEqual(coloFromMeta('ord'), 'ORD');
  assert.strictEqual(coloFromMeta({ iata: 'ORD', city: 'Chicago' }), 'ORD');
  for (const v of [null, undefined, {}, 7]) assert.strictEqual(coloFromMeta(v), '');
});

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
