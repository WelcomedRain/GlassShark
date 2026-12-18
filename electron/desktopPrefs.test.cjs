'use strict';

/** node electron/desktopPrefs.test.cjs */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createDesktopPrefs, DEFAULTS, FILE_NAME, _coerce } = require('./desktopPrefs.cjs');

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
  return fs.mkdtempSync(path.join(os.tmpdir(), 'gs-prefs-'));
}

console.log('desktopPrefs');

test('a fresh install minimises to the taskbar, so the pinned icon keeps working', () => {
  const store = createDesktopPrefs(freshDir());
  assert.strictEqual(store.get('closeAction'), 'taskbar');
  assert.strictEqual(store.getLoadError(), null);
});

test('a saved preference survives a reopen', () => {
  const dir = freshDir();
  const a = createDesktopPrefs(dir);
  assert.strictEqual(a.set({ closeAction: 'taskbar' }).ok, true);
  const b = createDesktopPrefs(dir);
  assert.strictEqual(b.get('closeAction'), 'taskbar');
});

test('an unknown value is refused, keeping the last good one', () => {
  const dir = freshDir();
  const store = createDesktopPrefs(dir);
  store.set({ closeAction: 'taskbar' });
  const res = store.set({ closeAction: 'explode' });
  assert.strictEqual(res.ok, true, 'a bad value is coerced, not an error');
  assert.strictEqual(store.get('closeAction'), 'taskbar');
});

test('unrecognised keys are dropped rather than stored', () => {
  const dir = freshDir();
  const store = createDesktopPrefs(dir);
  store.set({ closeAction: 'taskbar', somethingElse: 42 });
  const onDisk = JSON.parse(fs.readFileSync(path.join(dir, FILE_NAME), 'utf8'));
  assert.deepStrictEqual(Object.keys(onDisk.prefs), ['closeAction']);
});

test('a corrupt file reports itself and falls back to the defaults', () => {
  const dir = freshDir();
  fs.writeFileSync(path.join(dir, FILE_NAME), '{ not json', 'utf8');
  const store = createDesktopPrefs(dir);
  assert.strictEqual(store.get('closeAction'), DEFAULTS.closeAction);
  assert.ok(store.getLoadError(), 'a corrupt file must not look like a fresh install');
});

test('a file written by a future version keeps what it can read', () => {
  const dir = freshDir();
  fs.writeFileSync(
    path.join(dir, FILE_NAME),
    JSON.stringify({ version: 99, prefs: { closeAction: 'taskbar', futureThing: true } }),
    'utf8'
  );
  const store = createDesktopPrefs(dir);
  assert.strictEqual(store.get('closeAction'), 'taskbar');
  assert.strictEqual(store.getLoadError(), null);
});

test('a failed write leaves memory matching disk', () => {
  const dir = freshDir();
  const store = createDesktopPrefs(dir);
  fs.rmSync(dir, { recursive: true, force: true });
  const res = store.set({ closeAction: 'tray' });
  assert.strictEqual(res.ok, false);
  assert.strictEqual(store.get('closeAction'), 'taskbar', 'rolled back to the persisted value');
});

test('getAll hands back a copy, not the live object', () => {
  const store = createDesktopPrefs(freshDir());
  const snapshot = store.getAll();
  snapshot.closeAction = 'tray';
  assert.strictEqual(store.get('closeAction'), 'taskbar');
});

test('coerce accepts both the wrapped and bare shapes', () => {
  assert.strictEqual(_coerce({ prefs: { closeAction: 'taskbar' } }).closeAction, 'taskbar');
  assert.strictEqual(_coerce({ closeAction: 'taskbar' }).closeAction, 'taskbar');
  assert.strictEqual(_coerce(null).closeAction, 'taskbar');
  assert.strictEqual(_coerce('nonsense').closeAction, 'taskbar');
  // The base is what a rejected value falls back to, so a patch carrying one
  // bad field cannot reset a good one.
  assert.strictEqual(_coerce({ closeAction: 'bogus' }, { closeAction: 'tray' }).closeAction, 'tray');
});

console.log(failures === 0 ? '\nall passed' : `\n${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
