/**
 * Phase 3 tests: measured per-app bytes replacing socket-share apportionment.
 *
 *   npx tsx src/engine/windowsLiveAdapter.etw.test.ts
 *
 * Non-zero exit on failure. No framework, matching the helper's own tests.
 *
 * The behaviour under test is the one that matters for honesty: when ETW is
 * available, an app's number is what was measured for it and nothing else — an
 * app with sockets open and no traffic must read zero, not a slice of the
 * adapter total.
 */

import assert from 'assert';
import { buildWindowsRuleId, mergeWindowsNetworkSnapshot } from './windowsLiveAdapter';
import type {
  WindowsBridgeConnection,
  WindowsBridgeProcess,
  WindowsEtwRow,
  WindowsNetworkSnapshot,
} from '../types/desktop';

let failures = 0;
function test(name: string, fn: () => void) {
  try {
    fn();
    console.log(`  ok    ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  FAIL  ${name}`);
    console.log(`        ${err instanceof Error ? err.message : String(err)}`);
  }
}

const proc = (pid: number, name: string, path: string): WindowsBridgeProcess => ({
  pid,
  name,
  path,
  company: 'Test Co',
  description: name,
  signed: true,
  publisher: 'Test Co',
  cpuSec: 1,
  ramMB: 10,
});

const conn = (
  pid: number,
  remoteAddress: string,
  remotePort: number,
  localPort = 50000
): WindowsBridgeConnection => ({
  pid,
  localAddress: '192.168.4.247',
  localPort,
  remoteAddress,
  remotePort,
  state: 'Established',
  proto: 'TCP',
});

const etwRow = (
  pid: number,
  ra: string,
  rp: number,
  inB: number,
  outB: number
): WindowsEtwRow => ({
  pid,
  p: 6,
  la: '192.168.4.247',
  lp: 50000,
  ra,
  rp,
  in: inB,
  out: outB,
  ie: 1,
  oe: 1,
});

function snap(over: Partial<WindowsNetworkSnapshot> = {}): WindowsNetworkSnapshot {
  return {
    supported: true,
    platform: 'win32',
    timestamp: Date.now(),
    hostname: 'TESTPC',
    localIp: '192.168.4.247',
    totalInBps: 1_000_000,
    totalOutBps: 100_000,
    packetsInPerSec: 1000,
    packetsOutPerSec: 500,
    connections: [],
    processes: [],
    dnsCache: [],
    neighbors: [],
    firewallRules: [],
    ...over,
  };
}

const merge = (s: WindowsNetworkSnapshot) =>
  mergeWindowsNetworkSnapshot(s, [], [], [], 0);

const appNamed = (res: ReturnType<typeof merge>, binary: string) => {
  const app = res.apps.find((a) => a.binaryName.toLowerCase() === binary.toLowerCase());
  assert.ok(app, `no app ${binary} in ${res.apps.map((a) => a.binaryName).join(', ')}`);
  return app!;
};

const BROWSER = 'C:\\Program Files\\Vivaldi\\vivaldi.exe';
const IDLER = 'C:\\Program Files\\Idle\\idle.exe';

console.log('--- estimated path (no ETW) is unchanged ---');

test('without an etw block, bytes are apportioned by socket share', () => {
  const res = merge(
    snap({
      processes: [proc(100, 'vivaldi', BROWSER), proc(200, 'idle', IDLER)],
      connections: [conn(100, '1.1.1.1', 443), conn(100, '1.1.1.2', 443), conn(200, '1.1.1.3', 443)],
    })
  );
  const browser = appNamed(res, 'vivaldi.exe');
  const idle = appNamed(res, 'idle.exe');
  // 2 of 3 sockets, 1 of 3 sockets.
  assert.strictEqual(browser.inBps, Math.round(1_000_000 * (2 / 3)));
  assert.strictEqual(idle.inBps, Math.round(1_000_000 * (1 / 3)));
  assert.strictEqual(browser.bytesSource, 'estimated');
  assert.strictEqual(res.accounting.source, 'estimated');
});

test('an unavailable etw block keeps the estimate and reports the reason', () => {
  const res = merge(
    snap({
      processes: [proc(100, 'vivaldi', BROWSER)],
      connections: [conn(100, '1.1.1.1', 443)],
      etw: { available: false, reason: 'not_elevated', rows: [], rowsTruncated: false, lost: 0 },
    })
  );
  assert.strictEqual(appNamed(res, 'vivaldi.exe').bytesSource, 'estimated');
  assert.strictEqual(res.accounting.source, 'estimated');
  assert.strictEqual(res.accounting.reason, 'not_elevated');
  // No reconciliation happened, so no protocol or residual row may be implied.
  assert.strictEqual(res.accounting.protocolInBps, 0);
  assert.strictEqual(res.accounting.residualInBps, 0);
});

console.log('--- measured path ---');

const measuredSnap = (rows: WindowsEtwRow[], over: Partial<WindowsNetworkSnapshot> = {}) =>
  snap({
    etw: {
      available: true,
      reason: null,
      intervalMs: 1000,
      bucketDurationMs: 1000,
      rows,
      rowsTruncated: false,
      lost: 0,
    },
    ...over,
  });

test('app bytes come from ETW, not from the adapter total', () => {
  const res = merge(
    measuredSnap([etwRow(100, '1.1.1.1', 443, 500_000, 20_000)], {
      processes: [proc(100, 'vivaldi', BROWSER)],
      connections: [conn(100, '1.1.1.1', 443)],
    })
  );
  const browser = appNamed(res, 'vivaldi.exe');
  assert.strictEqual(browser.inBps, 500_000, 'must be the measured value, not totalInBps');
  assert.strictEqual(browser.outBps, 20_000);
  assert.strictEqual(browser.bytesSource, 'measured');
});

test('an app with sockets but no measured bytes reads ZERO, not a share', () => {
  const res = merge(
    measuredSnap([etwRow(100, '1.1.1.1', 443, 500_000, 20_000)], {
      processes: [proc(100, 'vivaldi', BROWSER), proc(200, 'idle', IDLER)],
      connections: [conn(100, '1.1.1.1', 443), conn(200, '1.1.1.3', 443)],
    })
  );
  const idle = appNamed(res, 'idle.exe');
  assert.strictEqual(idle.inBps, 0, 'this is the whole point of the change');
  assert.strictEqual(idle.outBps, 0);
  assert.strictEqual(idle.bytesSource, 'measured');
});

test('one app spanning several pids totals across all of them', () => {
  const res = merge(
    measuredSnap(
      [
        etwRow(100, '1.1.1.1', 443, 300_000, 1_000),
        etwRow(101, '1.1.1.2', 443, 200_000, 2_000),
        etwRow(102, '1.1.1.3', 443, 100_000, 3_000),
      ],
      {
        processes: [
          proc(100, 'vivaldi', BROWSER),
          proc(101, 'vivaldi', BROWSER),
          proc(102, 'vivaldi', BROWSER),
        ],
        connections: [conn(100, '1.1.1.1', 443), conn(101, '1.1.1.2', 443), conn(102, '1.1.1.3', 443)],
      }
    )
  );
  const browser = appNamed(res, 'vivaldi.exe');
  assert.strictEqual(browser.inBps, 600_000);
  assert.strictEqual(browser.outBps, 6_000);
});

test('per-host bytes are per flow, not an even slice of the app', () => {
  const res = merge(
    measuredSnap(
      [etwRow(100, '1.1.1.1', 443, 900_000, 100), etwRow(100, '1.1.1.2', 443, 100_000, 50)],
      {
        processes: [proc(100, 'vivaldi', BROWSER)],
        connections: [conn(100, '1.1.1.1', 443, 50001), conn(100, '1.1.1.2', 443, 50002)],
      }
    )
  );
  const browser = appNamed(res, 'vivaldi.exe');
  const busy = browser.hosts.find((h) => h.ip === '1.1.1.1');
  const quiet = browser.hosts.find((h) => h.ip === '1.1.1.2');
  assert.strictEqual(busy?.inBps, 900_000);
  assert.strictEqual(quiet?.inBps, 100_000, 'an even split would have given both 500,000');
  assert.strictEqual(busy?.bytesSource, 'measured');
});

test('a listed connection ETW did not see reads zero', () => {
  const res = merge(
    measuredSnap([etwRow(100, '1.1.1.1', 443, 500_000, 100)], {
      processes: [proc(100, 'vivaldi', BROWSER)],
      connections: [conn(100, '1.1.1.1', 443, 50001), conn(100, '9.9.9.9', 443, 50002)],
    })
  );
  const unseen = appNamed(res, 'vivaldi.exe').hosts.find((h) => h.ip === '9.9.9.9');
  assert.strictEqual(unseen?.inBps, 0);
});

test('a blocked app reads zero even when ETW measured bytes for it', () => {
  const res = merge(
    measuredSnap([etwRow(100, '1.1.1.1', 443, 500_000, 20_000)], {
      processes: [proc(100, 'vivaldi', BROWSER)],
      connections: [conn(100, '1.1.1.1', 443)],
      // Built with the app's own generator rather than a guessed string, so
      // this cannot pass vacuously if the naming scheme changes.
      firewallRules: [
        {
          name: `GlassShark_${buildWindowsRuleId({ binaryName: 'vivaldi.exe', path: BROWSER })}_app_out`,
          enabled: true,
          direction: 'Outbound',
          action: 'Block',
        },
      ],
    })
  );
  const browser = appNamed(res, 'vivaldi.exe');
  if (browser.firewallState === 'blocked') {
    assert.strictEqual(browser.inBps, 0);
    assert.strictEqual(browser.outBps, 0);
  } else {
    // Rule naming did not match; the assertion would be vacuous, so say so
    // rather than pass silently.
    throw new Error(`expected firewallState 'blocked', got '${browser.firewallState}'`);
  }
});

test('bytes per bucket are converted using the bucket duration, not a fixed second', () => {
  const res = merge(
    measuredSnap([etwRow(100, '1.1.1.1', 443, 500_000, 20_000)], {
      processes: [proc(100, 'vivaldi', BROWSER)],
      connections: [conn(100, '1.1.1.1', 443)],
    })
  );
  // Baseline at 1000 ms.
  assert.strictEqual(appNamed(res, 'vivaldi.exe').inBps, 500_000);

  const slow = merge(
    snap({
      processes: [proc(100, 'vivaldi', BROWSER)],
      connections: [conn(100, '1.1.1.1', 443)],
      etw: {
        available: true,
        reason: null,
        intervalMs: 1000,
        bucketDurationMs: 2000,
        rows: [etwRow(100, '1.1.1.1', 443, 500_000, 20_000)],
        rowsTruncated: false,
        lost: 0,
      },
    })
  );
  assert.strictEqual(
    appNamed(slow, 'vivaldi.exe').inBps,
    250_000,
    'the same bytes over twice the window is half the rate'
  );
});

console.log('--- accounting breakdown ---');

test('the three rows are measured, derived and leftover', () => {
  const res = merge(
    measuredSnap([etwRow(100, '1.1.1.1', 443, 900_000, 10_000)], {
      processes: [proc(100, 'vivaldi', BROWSER)],
      connections: [conn(100, '1.1.1.1', 443)],
      totalInBps: 1_000_000,
      totalOutBps: 100_000,
      packetsInPerSec: 1000,
      packetsOutPerSec: 500,
    })
  );
  const a = res.accounting;
  assert.strictEqual(a.source, 'measured');
  assert.strictEqual(a.measuredInBps, 900_000);
  assert.strictEqual(a.protocolInBps, 1000 * 40, 'packets x header size');
  assert.strictEqual(a.residualInBps, 1_000_000 - 900_000 - 40_000);
  // The send side is where reconciliation is weak, by design: ACKs raise no event.
  assert.strictEqual(a.measuredOutBps, 10_000);
  assert.strictEqual(a.protocolOutBps, 500 * 40);
  assert.strictEqual(a.residualOutBps, 100_000 - 10_000 - 20_000);
});

test('a negative residual is surfaced, not clamped away', () => {
  const res = merge(
    measuredSnap([etwRow(100, '1.1.1.1', 443, 900_000, 10_000)], {
      processes: [proc(100, 'vivaldi', BROWSER)],
      connections: [conn(100, '1.1.1.1', 443)],
      totalInBps: 1_000_000,
      // 50,000 packets x 40 = 2 MB of claimed headers against a 1 MB total.
      packetsInPerSec: 50_000,
    })
  );
  assert.ok(
    res.accounting.residualInBps < 0,
    'an overshooting header estimate must be visible, since it means the constant is wrong'
  );
});

test('lost events and truncation reach the accounting block', () => {
  const res = merge(
    snap({
      processes: [proc(100, 'vivaldi', BROWSER)],
      connections: [conn(100, '1.1.1.1', 443)],
      etw: {
        available: true,
        reason: null,
        intervalMs: 1000,
        bucketDurationMs: 1000,
        rows: [etwRow(100, '1.1.1.1', 443, 10, 10)],
        rowsTruncated: true,
        lost: 42,
      },
    })
  );
  assert.strictEqual(res.accounting.lost, 42, 'a shortfall must never be swallowed');
  assert.strictEqual(res.accounting.rowsTruncated, true);
});

test('measured app rows sum to no more than the measured accounting row', () => {
  const res = merge(
    measuredSnap(
      [
        etwRow(100, '1.1.1.1', 443, 400_000, 1_000),
        etwRow(200, '1.1.1.3', 443, 100_000, 2_000),
        // A flow the connection table never lists, which is why the app total
        // comes from byPid rather than from summing hosts.
        etwRow(100, '8.8.8.8', 53, 5_000, 500),
      ],
      {
        processes: [proc(100, 'vivaldi', BROWSER), proc(200, 'idle', IDLER)],
        connections: [conn(100, '1.1.1.1', 443), conn(200, '1.1.1.3', 443)],
      }
    )
  );
  const sum = res.apps.reduce((n, a) => n + a.inBps, 0);
  assert.strictEqual(sum, 505_000);
  assert.strictEqual(res.accounting.measuredInBps, 505_000);
  const browser = appNamed(res, 'vivaldi.exe');
  const hostSum = browser.hosts.reduce((n, h) => n + h.inBps, 0);
  assert.ok(
    browser.inBps > hostSum,
    'the app total legitimately exceeds its listed hosts when ETW sees unlisted flows'
  );
});

console.log('');
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
