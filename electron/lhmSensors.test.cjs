'use strict';

/**
 * Tests for the LibreHardwareMonitor reader. Plain node, no framework:
 *
 *   node electron/lhmSensors.test.cjs
 *
 * Non-zero exit on failure. The last test talks to a real
 * LibreHardwareMonitor if one is running, and passes two ways: readings if it
 * is there, a clean `unavailable` with a reason if it is not. Most machines
 * will not run it, and that is the supported case, not a skipped test.
 */

const assert = require('assert');
const lhm = require('./lhmSensors.cjs');

let failures = 0;
function test(name, fn) {
  try {
    lhm._reset();
    fn();
    console.log(`  ok    ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  FAIL  ${name}`);
    console.log(`        ${err && err.message ? err.message : err}`);
  }
}

const sensor = (id, type, name, value) => ({ id, Text: name, Type: type, Value: value, SensorId: id });

/** A tree shaped like the real one: Sensor -> computer -> hardware -> group -> sensor. */
const tree = (hardwareNodes) => ({
  Text: 'Sensor',
  Children: [{ Text: 'DESKTOP', Children: hardwareNodes }],
});
const hardware = (name, groups) => ({ Text: name, Children: groups });
const group = (name, sensors) => ({
  Text: name,
  Children: sensors.map((s) => sensor(s.id, s.type, s.name, s.value)),
});

const readings = (t) => lhm._extract(lhm._flatten(t));

console.log('--- value parsing ---');

test('values carry their units and are stripped of them', () => {
  assert.strictEqual(lhm._parseValue('44.0 °C'), 44);
  assert.strictEqual(lhm._parseValue('12.168 V'), 12.168);
  assert.strictEqual(lhm._parseValue('0 RPM'), 0);
  assert.strictEqual(lhm._parseValue('38.3 W'), 38.3);
});

test('a comma-decimal locale parses, and a thousands dot is not mangled', () => {
  assert.strictEqual(lhm._parseValue('44,0 °C'), 44, 'comma is the decimal point when no dot is present');
  assert.strictEqual(lhm._parseValue('5491.2 MHz'), 5491.2);
});

test('an empty or non-numeric value is null, not zero', () => {
  assert.strictEqual(lhm._parseValue(''), null);
  assert.strictEqual(lhm._parseValue('-'), null);
  assert.strictEqual(lhm._parseValue(undefined), null);
});

console.log('');
console.log('--- picking the six readings ---');

test('CPU package temperature is preferred over the core aggregates', () => {
  const r = readings(
    tree([
      hardware('13th Gen Intel Core i9-13900K', [
        group('Temperatures', [
          { id: '/intelcpu/0/temperature/0', type: 'Temperature', name: 'Core Max', value: '47.0 °C' },
          { id: '/intelcpu/0/temperature/1', type: 'Temperature', name: 'Core Average', value: '38.5 °C' },
          { id: '/intelcpu/0/temperature/26', type: 'Temperature', name: 'CPU Package', value: '44.0 °C' },
        ]),
      ]),
    ])
  );
  assert.strictEqual(r.cpuPackageTempC, 44);
});

test('"Distance to TjMax" is headroom, not temperature, and is never picked', () => {
  const r = readings(
    tree([
      hardware('13th Gen Intel Core i9-13900K', [
        group('Temperatures', [
          // Only TjMax sensors present. A naive matcher would report 65 degrees
          // for a core that is actually at 35.
          { id: '/intelcpu/0/temperature/27', type: 'Temperature', name: 'P-Core #1 Distance to TjMax', value: '65.0 °C' },
          { id: '/intelcpu/0/temperature/28', type: 'Temperature', name: 'P-Core #2 Distance to TjMax', value: '66.0 °C' },
        ]),
      ]),
    ])
  );
  assert.strictEqual(r.cpuPackageTempC, null, 'headroom must not be reported as a temperature');
});

test('an AMD chip reports Core (Tctl/Tdie)', () => {
  const r = readings(
    tree([
      hardware('AMD Ryzen 9 7950X', [
        group('Temperatures', [
          { id: '/amdcpu/0/temperature/0', type: 'Temperature', name: 'Core (Tctl/Tdie)', value: '51.4 °C' },
        ]),
      ]),
    ])
  );
  assert.strictEqual(r.cpuPackageTempC, 51.4);
});

test('Core Max is the last resort, not the first choice', () => {
  const r = readings(
    tree([
      hardware('CPU', [
        group('Temperatures', [
          { id: '/intelcpu/0/temperature/0', type: 'Temperature', name: 'Core Max', value: '72.0 °C' },
          { id: '/intelcpu/0/temperature/1', type: 'Temperature', name: 'Core Average', value: '41.0 °C' },
        ]),
      ]),
    ])
  );
  assert.strictEqual(r.cpuPackageTempC, 41, 'Core Max tracks one spiking core and reads alarmingly high at idle');
});

test('the GPU hot spot is picked, not the core temperature beside it', () => {
  const r = readings(
    tree([
      hardware('NVIDIA GeForce RTX 4090', [
        group('Temperatures', [
          { id: '/gpu-nvidia/0/temperature/0', type: 'Temperature', name: 'GPU Core', value: '36.0 °C' },
          { id: '/gpu-nvidia/0/temperature/2', type: 'Temperature', name: 'GPU Hot Spot', value: '48.0 °C' },
          { id: '/gpu-nvidia/0/temperature/3', type: 'Temperature', name: 'GPU Memory Junction', value: '42.0 °C' },
        ]),
      ]),
    ])
  );
  assert.strictEqual(r.gpuHotSpotTempC, 48);
});

test('board temperatures come off the Super I/O chip', () => {
  const r = readings(
    tree([
      hardware('MSI PRO Z790-P WIFI DDR4', [
        group('Temperatures', [
          { id: '/lpc/nct6687d/0/temperature/0', type: 'Temperature', name: 'CPU', value: '42.5 °C' },
          { id: '/lpc/nct6687d/0/temperature/2', type: 'Temperature', name: 'VRM MOS', value: '33.5 °C' },
          { id: '/lpc/nct6687d/0/temperature/3', type: 'Temperature', name: 'PCH', value: '64.0 °C' },
        ]),
      ]),
    ])
  );
  assert.strictEqual(r.vrmTempC, 33.5);
  assert.strictEqual(r.pchTempC, 64);
});

test('CPU package POWER is not confused with the temperature of the same name', () => {
  const r = readings(
    tree([
      hardware('CPU', [
        group('Temperatures', [
          { id: '/intelcpu/0/temperature/26', type: 'Temperature', name: 'CPU Package', value: '44.0 °C' },
        ]),
        group('Powers', [
          { id: '/intelcpu/0/power/0', type: 'Power', name: 'CPU Package', value: '38.3 W' },
        ]),
      ]),
    ])
  );
  assert.strictEqual(r.cpuPackageTempC, 44);
  assert.strictEqual(r.cpuPackageW, 38.3);
});

console.log('');
console.log('--- the system drive ---');

const drives = tree([
  hardware('WD Blue SN570 1TB', [
    group('Temperatures', [
      { id: '/nvme/5/temperature/0', type: 'Temperature', name: 'Composite Temperature', value: '40.0 °C' },
    ]),
  ]),
  hardware('Samsung SSD 990 EVO Plus 4TB', [
    group('Temperatures', [
      { id: '/nvme/2/temperature/0', type: 'Temperature', name: 'Composite Temperature', value: '37.0 °C' },
      { id: '/nvme/2/temperature/10', type: 'Temperature', name: 'Warning Temperature', value: '80.0 °C' },
      { id: '/nvme/2/temperature/11', type: 'Temperature', name: 'Critical Temperature', value: '84.0 °C' },
    ]),
  ]),
]);

test('only the drive behind the system volume is read', () => {
  lhm.setSystemDriveModel('Samsung SSD 990 EVO Plus 4TB');
  const r = readings(drives);
  assert.strictEqual(r.systemDriveTempC, 37, 'the other drive must be ignored');
  assert.strictEqual(r.systemDriveName, 'Samsung SSD 990 EVO Plus 4TB');
});

test('declared thresholds are not mistaken for readings', () => {
  lhm.setSystemDriveModel('Samsung SSD 990 EVO Plus 4TB');
  const r = readings(drives);
  assert.notStrictEqual(r.systemDriveTempC, 80, 'Warning Temperature is a limit, not a reading');
  assert.notStrictEqual(r.systemDriveTempC, 84, 'Critical Temperature is a limit, not a reading');
});

test('the model match tolerates the stray spacing LibreHardwareMonitor emits', () => {
  lhm.setSystemDriveModel('samsung  ssd 990 evo plus 4TB ');
  assert.strictEqual(readings(drives).systemDriveTempC, 37);
});

test('an unknown system drive reports nothing rather than guessing one', () => {
  lhm.setSystemDriveModel('Some Drive That Is Not Here');
  const r = readings(drives);
  assert.strictEqual(r.systemDriveTempC, null);
  assert.strictEqual(r.systemDriveName, null);
});

console.log('');
console.log('--- availability ---');

test('with no poll yet, everything is null and nothing claims to be available', () => {
  const s = lhm.getSnapshot();
  assert.strictEqual(s.available, false);
  assert.strictEqual(s.cpuPackageTempC, null);
  assert.strictEqual(s.pchTempC, null);
  assert.ok(s.reason, 'unavailable must carry a reason');
});

test('a stale reading is dropped, not left on screen looking live', () => {
  lhm._state.readings = { cpuPackageTempC: 44, gpuHotSpotTempC: 48, vrmTempC: 33.5, pchTempC: 64, cpuPackageW: 38.3, systemDriveTempC: 37, systemDriveName: 'X' };
  lhm._state.updatedAt = Date.now();
  assert.strictEqual(lhm.getSnapshot().cpuPackageTempC, 44);

  lhm._state.updatedAt = Date.now() - 20000;
  const s = lhm.getSnapshot();
  assert.strictEqual(s.available, false, 'closing LibreHardwareMonitor must clear the readings');
  assert.strictEqual(s.cpuPackageTempC, null);
  assert.strictEqual(s.systemDriveTempC, null);
});

console.log('');
console.log('--- real LibreHardwareMonitor ---');

function live() {
  return new Promise((resolve) => {
    lhm._reset();
    lhm.setSystemDriveModel('Samsung SSD 990 EVO Plus 4TB');
    lhm.start({});
    setTimeout(() => {
      const s = lhm.getSnapshot();
      const label = 'real reader either reports readings or reports unavailable';
      try {
        if (s.available) {
          assert.ok(s.sensorCount > 10, `expected a real tree, got ${s.sensorCount} sensors`);
          assert.ok(
            s.cpuPackageTempC === null || (s.cpuPackageTempC > 0 && s.cpuPackageTempC < 125),
            `implausible CPU temperature: ${s.cpuPackageTempC}`
          );
          console.log(
            `  ok    ${label} (${s.sensorCount} sensors; cpu ${s.cpuPackageTempC}C, pch ${s.pchTempC}C, vrm ${s.vrmTempC}C, pkg ${s.cpuPackageW}W, hotspot ${s.gpuHotSpotTempC}C, drive ${s.systemDriveTempC}C)`
          );
        } else {
          assert.ok(s.reason, 'unavailable must carry a reason');
          assert.strictEqual(s.cpuPackageTempC, null);
          console.log(`  ok    ${label} (unavailable: ${s.reason})`);
        }
      } catch (err) {
        failures += 1;
        console.log(`  FAIL  ${label}`);
        console.log(`        ${err.message}`);
      }
      lhm.stop();
      resolve();
    }, 3000);
  });
}

live().then(() => {
  console.log('');
  console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILED`);
  process.exit(failures === 0 ? 0 : 1);
});
