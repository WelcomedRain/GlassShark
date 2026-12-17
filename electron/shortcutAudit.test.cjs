'use strict';

/** node electron/shortcutAudit.test.cjs */

const assert = require('assert');
const path = require('path');
const { scan, repair, shortcutLocations, _pathKey, _isOurExe } = require('./shortcutAudit.cjs');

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

const ENV = {
  APPDATA: 'C:\\Users\\tester\\AppData\\Roaming',
  USERPROFILE: 'C:\\Users\\tester',
};

const INSTALLED = 'C:\\Users\\tester\\AppData\\Local\\Programs\\GlassShark\\GlassShark.exe';
const OLD_BUILD = 'C:\\GlassShark\\release\\win-unpacked\\GlassShark.exe';

const DESKTOP = path.join(ENV.USERPROFILE, 'Desktop');
const START_MENU = path.join(ENV.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs');
const PINNED = path.join(
  ENV.APPDATA,
  'Microsoft',
  'Internet Explorer',
  'Quick Launch',
  'User Pinned',
  'TaskBar'
);

/** Build fake listDir/readShortcut pair from a map of shortcut path -> target. */
function fakeShell(linkMap) {
  const listDir = (dir) =>
    Object.keys(linkMap)
      .filter((p) => path.dirname(p).toLowerCase() === dir.toLowerCase())
      .map((p) => path.basename(p));
  const readShortcut = (p) => {
    const match = Object.keys(linkMap).find((k) => k.toLowerCase() === p.toLowerCase());
    if (!match) throw new Error('not a shortcut');
    const value = linkMap[match];
    if (value === null) throw new Error('unreadable shortcut');
    return { target: value };
  };
  return { listDir, readShortcut };
}

console.log('shortcutAudit');

test('the four launch locations are covered', () => {
  const ids = shortcutLocations(ENV).map((l) => l.id);
  assert.deepStrictEqual(ids, ['desktop', 'start-menu', 'pinned', 'startup']);
});

test('a shortcut pointing at the running exe is not stale', () => {
  const { listDir, readShortcut } = fakeShell({
    [path.join(DESKTOP, 'GlassShark.lnk')]: INSTALLED,
  });
  const res = scan({ execPath: INSTALLED, readShortcut, listDir, env: ENV, desktopDir: DESKTOP });
  assert.strictEqual(res.shortcuts.length, 1);
  assert.strictEqual(res.staleCount, 0);
  assert.strictEqual(res.shortcuts[0].stale, false);
});

test('a shortcut pointing at an older build is stale', () => {
  const { listDir, readShortcut } = fakeShell({
    [path.join(PINNED, 'GlassShark (2).lnk')]: OLD_BUILD,
  });
  const res = scan({ execPath: INSTALLED, readShortcut, listDir, env: ENV, desktopDir: DESKTOP });
  assert.strictEqual(res.staleCount, 1);
  assert.strictEqual(res.shortcuts[0].location, 'pinned');
  assert.strictEqual(res.shortcuts[0].target, OLD_BUILD);
});

test('case and separator differences do not count as stale', () => {
  const { listDir, readShortcut } = fakeShell({
    [path.join(DESKTOP, 'GlassShark.lnk')]:
      'C:\\Users\\tester\\AppData\\Local\\Programs\\GlassShark\\\\glassshark.EXE',
  });
  const res = scan({ execPath: INSTALLED, readShortcut, listDir, env: ENV, desktopDir: DESKTOP });
  assert.strictEqual(res.staleCount, 0);
});

test("another program's shortcut is never treated as ours", () => {
  const { listDir, readShortcut } = fakeShell({
    [path.join(DESKTOP, 'GlassShark Notes.lnk')]: 'C:\\Windows\\System32\\notepad.exe',
    [path.join(DESKTOP, 'Uninstall GlassShark.lnk')]:
      'C:\\Users\\tester\\AppData\\Local\\Programs\\GlassShark\\Uninstall GlassShark.exe',
  });
  const res = scan({ execPath: INSTALLED, readShortcut, listDir, env: ENV, desktopDir: DESKTOP });
  assert.strictEqual(res.shortcuts.length, 0, 'matched on name rather than on target exe');
});

test('an unreadable shortcut is skipped, not reported', () => {
  const { listDir, readShortcut } = fakeShell({
    [path.join(DESKTOP, 'Broken.lnk')]: null,
    [path.join(DESKTOP, 'GlassShark.lnk')]: INSTALLED,
  });
  const res = scan({ execPath: INSTALLED, readShortcut, listDir, env: ENV, desktopDir: DESKTOP });
  assert.strictEqual(res.shortcuts.length, 1);
  assert.strictEqual(res.shortcuts[0].name, 'GlassShark.lnk');
});

test('a stale shortcut whose target is gone counts as broken', () => {
  const { listDir, readShortcut } = fakeShell({
    [path.join(PINNED, 'GlassShark.lnk')]: 'C:\\does-not-exist\\nowhere\\GlassShark.exe',
  });
  const res = scan({ execPath: INSTALLED, readShortcut, listDir, env: ENV, desktopDir: DESKTOP });
  assert.strictEqual(res.staleCount, 1);
  assert.strictEqual(res.brokenCount, 1);
});

test('with no exe to compare against, nothing is judged stale', () => {
  const { listDir, readShortcut } = fakeShell({
    [path.join(DESKTOP, 'GlassShark.lnk')]: OLD_BUILD,
  });
  const res = scan({ execPath: '', readShortcut, listDir, env: ENV, desktopDir: DESKTOP });
  assert.strictEqual(res.shortcuts.length, 1);
  assert.strictEqual(res.staleCount, 0);
});

test('every location is searched, not just the first', () => {
  const { listDir, readShortcut } = fakeShell({
    [path.join(DESKTOP, 'GlassShark.lnk')]: OLD_BUILD,
    [path.join(START_MENU, 'GlassShark.lnk')]: INSTALLED,
    [path.join(PINNED, 'GlassShark.lnk')]: OLD_BUILD,
  });
  const res = scan({ execPath: INSTALLED, readShortcut, listDir, env: ENV, desktopDir: DESKTOP });
  assert.strictEqual(res.shortcuts.length, 3);
  assert.strictEqual(res.staleCount, 2);
});

test('repair rewrites only the stale shortcuts', () => {
  const links = {
    [path.join(DESKTOP, 'GlassShark.lnk')]: OLD_BUILD,
    [path.join(START_MENU, 'GlassShark.lnk')]: INSTALLED,
  };
  const { listDir, readShortcut } = fakeShell(links);
  const written = [];
  const res = repair({
    execPath: INSTALLED,
    readShortcut,
    listDir,
    env: ENV,
    desktopDir: DESKTOP,
    writeShortcut: (p, op, opts) => {
      written.push({ p, op, target: opts.target });
      return true;
    },
  });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.repaired, 1);
  assert.strictEqual(written.length, 1);
  assert.strictEqual(written[0].p, path.join(DESKTOP, 'GlassShark.lnk'));
  assert.strictEqual(written[0].op, 'update', "must not clobber the user's other .lnk fields");
  assert.strictEqual(written[0].target, INSTALLED);
});

test('one failing shortcut does not abandon the rest', () => {
  const { listDir, readShortcut } = fakeShell({
    [path.join(DESKTOP, 'GlassShark.lnk')]: OLD_BUILD,
    [path.join(PINNED, 'GlassShark.lnk')]: OLD_BUILD,
  });
  const res = repair({
    execPath: INSTALLED,
    readShortcut,
    listDir,
    env: ENV,
    desktopDir: DESKTOP,
    writeShortcut: (p) => {
      if (p.includes('Desktop')) throw new Error('access denied');
      return true;
    },
  });
  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.repaired, 1);
  assert.strictEqual(res.failed, 1);
  assert.strictEqual(res.results.length, 2);
});

test('repairing a taskbar pin reports that Explorer caches it', () => {
  const { listDir, readShortcut } = fakeShell({
    [path.join(PINNED, 'GlassShark.lnk')]: OLD_BUILD,
  });
  const res = repair({
    execPath: INSTALLED,
    readShortcut,
    listDir,
    env: ENV,
    desktopDir: DESKTOP,
    writeShortcut: () => true,
  });
  assert.strictEqual(res.pinnedNeedsRestart, true);
});

test('repairing only non-pinned shortcuts needs no restart notice', () => {
  const { listDir, readShortcut } = fakeShell({
    [path.join(DESKTOP, 'GlassShark.lnk')]: OLD_BUILD,
  });
  const res = repair({
    execPath: INSTALLED,
    readShortcut,
    listDir,
    env: ENV,
    desktopDir: DESKTOP,
    writeShortcut: () => true,
  });
  assert.strictEqual(res.pinnedNeedsRestart, false);
});

test('repair refuses without an executable path', () => {
  const res = repair({
    execPath: '',
    readShortcut: () => ({ target: OLD_BUILD }),
    listDir: () => [],
    env: ENV,
    writeShortcut: () => true,
  });
  assert.strictEqual(res.ok, false);
  assert.match(res.error, /executable path/i);
});

test('pathKey and isOurExe hold their edges', () => {
  assert.strictEqual(_pathKey('  C:\\A\\B\\  '), 'c:\\a\\b');
  assert.strictEqual(_pathKey(''), '');
  assert.strictEqual(_pathKey(null), '');
  assert.strictEqual(_isOurExe('D:\\x\\GLASSSHARK.EXE'), true);
  assert.strictEqual(_isOurExe('D:\\x\\GlassSharkHelper.exe'), false);
  assert.strictEqual(_isOurExe(''), false);
});

console.log(failures === 0 ? '\nall passed' : `\n${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
