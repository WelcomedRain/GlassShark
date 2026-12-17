'use strict';

/** node electron/decisionNotesStore.test.cjs */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  createDecisionNotesStore,
  MAX_TEXT_LENGTH,
  _clampText,
} = require('./decisionNotesStore.cjs');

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
  return fs.mkdtempSync(path.join(os.tmpdir(), 'gs-notes-'));
}

const KEY = 'c:\\program files\\librehardwaremonitor\\librehardwaremonitor.exe';

console.log('decisionNotesStore');

test('a note round-trips through a reopened store', () => {
  const dir = freshDir();
  const a = createDecisionNotesStore(dir);
  const res = a.set(KEY, {
    text: 'Refused the firewall prompt on purpose: its web server has no auth.',
    appName: 'LibreHardwareMonitor',
    path: 'C:\\Program Files\\LibreHardwareMonitor\\LibreHardwareMonitor.exe',
    decision: 'blocked',
  });
  assert.strictEqual(res.ok, true);

  const b = createDecisionNotesStore(dir);
  const note = b.get(KEY);
  assert.ok(note, 'the note must survive a restart');
  assert.match(note.text, /no auth/);
  assert.strictEqual(note.decision, 'blocked');
  assert.strictEqual(note.appName, 'LibreHardwareMonitor');
});

test('editing keeps the original createdAt and moves updatedAt', () => {
  const dir = freshDir();
  const store = createDecisionNotesStore(dir);
  store.set(KEY, { text: 'first' });
  const first = store.get(KEY);
  // Force a distinguishable timestamp without sleeping.
  const raw = JSON.parse(fs.readFileSync(path.join(dir, 'decision-notes.json'), 'utf8'));
  raw.notes[KEY].createdAt = 1000;
  raw.notes[KEY].updatedAt = 1000;
  fs.writeFileSync(path.join(dir, 'decision-notes.json'), JSON.stringify(raw));

  const reopened = createDecisionNotesStore(dir);
  reopened.set(KEY, { text: 'second' });
  const after = reopened.get(KEY);
  assert.strictEqual(after.createdAt, 1000, 'createdAt must be preserved across an edit');
  assert.ok(after.updatedAt > 1000, 'updatedAt must advance');
  assert.strictEqual(after.text, 'second');
  assert.ok(first);
});

test('clearing the text removes the note', () => {
  const dir = freshDir();
  const store = createDecisionNotesStore(dir);
  store.set(KEY, { text: 'something' });
  assert.strictEqual(store.getSize(), 1);
  const res = store.set(KEY, { text: '   ' });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(store.get(KEY), null);
  assert.strictEqual(store.getSize(), 0);
});

test('whitespace-only text never creates a note', () => {
  const dir = freshDir();
  const store = createDecisionNotesStore(dir);
  store.set(KEY, { text: '\n\t  ' });
  assert.strictEqual(store.getSize(), 0);
});

test('an unknown decision falls back to noted rather than being stored raw', () => {
  const dir = freshDir();
  const store = createDecisionNotesStore(dir);
  store.set(KEY, { text: 'x', decision: 'something-else' });
  assert.strictEqual(store.get(KEY).decision, 'noted');
});

test('text is capped', () => {
  const dir = freshDir();
  const store = createDecisionNotesStore(dir);
  store.set(KEY, { text: 'y'.repeat(MAX_TEXT_LENGTH + 500) });
  assert.strictEqual(store.get(KEY).text.length, MAX_TEXT_LENGTH);
});

test('control characters are stripped but newlines survive', () => {
  assert.strictEqual(_clampText('a\u0000b\u0007c', 100), 'abc');
  assert.strictEqual(_clampText('line one\nline two', 100), 'line one\nline two');
  assert.strictEqual(_clampText('tab\there', 100), 'tab\there');
  assert.strictEqual(_clampText('crlf\r\nline', 100), 'crlf\nline');
  assert.strictEqual(_clampText('lone\rcr', 100), 'lone\ncr');
});

test('two apps keep separate notes', () => {
  const dir = freshDir();
  const store = createDecisionNotesStore(dir);
  store.set(KEY, { text: 'lhm note' });
  store.set('c:\\windows\\system32\\curl.exe', { text: 'curl note' });
  assert.strictEqual(store.getSize(), 2);
  assert.strictEqual(store.get(KEY).text, 'lhm note');
  assert.strictEqual(store.get('c:\\windows\\system32\\curl.exe').text, 'curl note');
});

test('getAll hands back copies, not the live records', () => {
  const dir = freshDir();
  const store = createDecisionNotesStore(dir);
  store.set(KEY, { text: 'original' });
  const all = store.getAll();
  all[KEY].text = 'tampered';
  assert.strictEqual(store.get(KEY).text, 'original');
});

test('a corrupt file reports an error instead of looking empty', () => {
  const dir = freshDir();
  fs.writeFileSync(path.join(dir, 'decision-notes.json'), '{ this is not json');
  const store = createDecisionNotesStore(dir);
  assert.strictEqual(store.getSize(), 0);
  assert.ok(store.getLoadError(), 'a parse failure must be reported, not swallowed');
});

test('a note missing its text is dropped on load rather than kept empty', () => {
  const dir = freshDir();
  fs.writeFileSync(
    path.join(dir, 'decision-notes.json'),
    JSON.stringify({ version: 1, notes: { [KEY]: { decision: 'blocked' } } })
  );
  const store = createDecisionNotesStore(dir);
  assert.strictEqual(store.getSize(), 0);
  assert.strictEqual(store.getLoadError(), null);
});

test('removing a note that was never there is not an error', () => {
  const dir = freshDir();
  const store = createDecisionNotesStore(dir);
  const res = store.remove('c:\\nothing\\here.exe');
  assert.strictEqual(res.ok, true);
});

test('an empty key is refused with a reason', () => {
  const dir = freshDir();
  const store = createDecisionNotesStore(dir);
  const res = store.set('  ', { text: 'orphan' });
  assert.strictEqual(res.ok, false);
  assert.ok(res.error);
});

test('the file on disk is valid JSON with a schema version', () => {
  const dir = freshDir();
  const store = createDecisionNotesStore(dir);
  store.set(KEY, { text: 'readable by a human a year from now' });
  const parsed = JSON.parse(fs.readFileSync(store.filePath, 'utf8'));
  assert.strictEqual(parsed.version, 1);
  assert.match(parsed.notes[KEY].text, /year from now/);
});

test('no temp file is left behind after a write', () => {
  const dir = freshDir();
  const store = createDecisionNotesStore(dir);
  store.set(KEY, { text: 'x' });
  assert.ok(!fs.existsSync(`${store.filePath}.tmp`), 'the atomic temp file must be renamed away');
});

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
