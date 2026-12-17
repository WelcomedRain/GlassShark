'use strict';

/**
 * node electron/startupTask.test.cjs
 *
 * Pure checks on the XML we hand to schtasks and on how we read a task back,
 * plus one live read. Registering a task needs Administrator, so the create
 * path is NOT exercised here: this file only asserts what can be asserted
 * without changing the machine.
 */

const assert = require('assert');
const startupTask = require('./startupTask.cjs');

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

console.log('startupTask');

// ---------------------------------------------------------------- exe path

test('accepts an ordinary installed path', () => {
  assert.strictEqual(
    startupTask._validateExePath('C:\\Program Files\\GlassShark\\GlassShark.exe'),
    'C:\\Program Files\\GlassShark\\GlassShark.exe'
  );
});

test('rejects traversal', () => {
  assert.strictEqual(startupTask._validateExePath('C:\\apps\\..\\evil\\GlassShark.exe'), null);
});

test('rejects a non-exe target', () => {
  assert.strictEqual(startupTask._validateExePath('C:\\apps\\run.bat'), null);
});

test('rejects a UNC path', () => {
  assert.strictEqual(startupTask._validateExePath('\\\\server\\share\\GlassShark.exe'), null);
});

test('rejects a quote in the path', () => {
  assert.strictEqual(startupTask._validateExePath('C:\\a"b\\GlassShark.exe'), null);
});

// ---------------------------------------------------------------------- XML

const xml = startupTask._buildTaskXml('C:\\Program Files\\GlassShark\\GlassShark.exe', 'PC\\gene');

test('asks for an elevated run level', () => {
  assert.match(xml, /<RunLevel>HighestAvailable<\/RunLevel>/);
});

test('triggers at logon for this user only', () => {
  assert.match(xml, /<LogonTrigger>[\s\S]*<UserId>PC\\gene<\/UserId>[\s\S]*<\/LogonTrigger>/);
});

test('refuses to start a second copy', () => {
  assert.match(xml, /<MultipleInstancesPolicy>IgnoreNew<\/MultipleInstancesPolicy>/);
});

test('keeps running on battery', () => {
  // schtasks' own defaults are true for both, which would stop a monitor the
  // moment a laptop is unplugged.
  assert.match(xml, /<DisallowStartIfOnBatteries>false<\/DisallowStartIfOnBatteries>/);
  assert.match(xml, /<StopIfGoingOnBatteries>false<\/StopIfGoingOnBatteries>/);
});

test('sets no execution time limit', () => {
  // The default is P3D, after which the Scheduler terminates the app.
  assert.match(xml, /<ExecutionTimeLimit>PT0S<\/ExecutionTimeLimit>/);
});

test('carries the working directory beside the command', () => {
  assert.match(xml, /<Command>C:\\Program Files\\GlassShark\\GlassShark\.exe<\/Command>/);
  assert.match(xml, /<WorkingDirectory>C:\\Program Files\\GlassShark<\/WorkingDirectory>/);
});

test('escapes XML metacharacters in a path', () => {
  const odd = startupTask._buildTaskXml('C:\\a&b\\GlassShark.exe', 'PC\\a<b');
  assert.match(odd, /<Command>C:\\a&amp;b\\GlassShark\.exe<\/Command>/);
  assert.match(odd, /<UserId>PC\\a&lt;b<\/UserId>/);
  assert.ok(!/<UserId>PC\\a<b<\/UserId>/.test(odd), 'raw < must not survive into the document');
});

// ------------------------------------------------------------- reading back

test('reads the command out of a registered task', () => {
  const doc = '<Task><Actions><Exec><Command>C:\\x\\GlassShark.exe</Command></Exec></Actions></Task>';
  assert.strictEqual(startupTask._parseTaskCommand(doc), 'C:\\x\\GlassShark.exe');
});

test('unescapes an entity in the stored command', () => {
  const doc = '<Task><Command>C:\\a&amp;b\\GlassShark.exe</Command></Task>';
  assert.strictEqual(startupTask._parseTaskCommand(doc), 'C:\\a&b\\GlassShark.exe');
});

test('returns null when there is no command', () => {
  assert.strictEqual(startupTask._parseTaskCommand('<Task/>'), null);
});

test('reads the run level', () => {
  assert.strictEqual(
    startupTask._parseRunLevel('<Principal><RunLevel>HighestAvailable</RunLevel></Principal>'),
    'HighestAvailable'
  );
});

test('path comparison ignores case and separators', () => {
  assert.ok(startupTask._samePath('C:\\X\\GlassShark.exe', 'c:\\x\\glassshark.exe'));
  assert.ok(startupTask._samePath('C:\\x\\.\\GlassShark.exe', 'C:\\x\\GlassShark.exe'));
  assert.ok(!startupTask._samePath('C:\\x\\GlassShark.exe', 'C:\\y\\GlassShark.exe'));
  assert.ok(!startupTask._samePath(null, 'C:\\x\\GlassShark.exe'));
});

// -------------------------------------------------------------------- live

(async () => {
  console.log('\nstartupTask (live read - changes nothing)');
  if (process.platform !== 'win32') {
    console.log('  skip  not Windows');
  } else {
    const status = await startupTask.getStatus(process.execPath);
    console.log(`  task name     : ${startupTask.TASK_NAME}`);
    console.log(`  registered    : ${status.enabled}`);
    console.log(`  elevated      : ${status.elevated}`);
    console.log(`  task command  : ${status.taskCommand || '(none)'}`);
    console.log(`  matches exe   : ${status.pathMatches}`);
    test('a read returns a usable shape without elevation', () => {
      assert.strictEqual(typeof status.enabled, 'boolean');
      assert.strictEqual(status.supported, true);
      if (status.enabled) assert.ok(status.taskCommand, 'a registered task must report a command');
    });
  }

  console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`);
  process.exit(failures === 0 ? 0 : 1);
})();
