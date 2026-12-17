'use strict';

const fs = require('fs');
const path = require('path');

const MAX_GAP_MS = 120 * 1000; // 120s max attributed sampling gap
const STATE_SAVE_INTERVAL_MS = 60 * 1000;
const DEFAULT_RETENTION_MONTHS = 12;

const VIRTUAL_OR_VPN_ADAPTER_RE =
  /wireguard|wg\d*|nordlynx|mullvad|proton|tailscale|zerotier|cloudflare|warp|openvpn|wintun|tap-windows|anyconnect|cisco|globalprotect|fortinet|expressvpn|surfshark|pia|cyberghost|windscribe|tunnel|vpn|loopback|vethernet|wsl|hyper-v|virtualbox|vmware|bluetooth|teredo|isatap/i;

function hashString(input) {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

function getWindowsAppKey(exePath, binaryName) {
  const cleanedPath = String(exePath || '').trim();
  if (
    cleanedPath &&
    cleanedPath.includes('\\') &&
    !cleanedPath.toLowerCase().includes('(protected system process)')
  ) {
    return cleanedPath.toLowerCase();
  }
  const cleanBin = String(binaryName || 'unknown.exe').trim().toLowerCase();
  return cleanBin.endsWith('.exe') || cleanBin === 'system' ? cleanBin : `${cleanBin}.exe`;
}

function buildWindowsRuleId(binaryName, exePath) {
  const base = (binaryName || 'app').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 28);
  const canonical = getWindowsAppKey(exePath, binaryName);
  const hash = hashString(canonical).toString(36).slice(0, 8);
  return `${base}_${hash}`;
}

function utcHourKey(ms) {
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  const hr = String(d.getUTCHours()).padStart(2, '0');
  return `${y}-${m}-${day}T${hr}`;
}

function utcHourKeyToMs(h) {
  // h = "YYYY-MM-DDTHH"
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2})$/.exec(String(h || ''));
  if (!m) return NaN;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), 0, 0, 0);
}

function monthKeyFromHour(h) {
  return String(h || '').slice(0, 7); // "YYYY-MM"
}

function listMonthKeysInRange(fromMs, toMs) {
  const months = [];
  const start = new Date(fromMs);
  const end = new Date(toMs);
  let y = start.getUTCFullYear();
  let m = start.getUTCMonth(); // 0..11
  const endY = end.getUTCFullYear();
  const endM = end.getUTCMonth();

  while (y < endY || (y === endY && m <= endM)) {
    months.push(`${y}-${String(m + 1).padStart(2, '0')}`);
    m += 1;
    if (m >= 12) {
      m = 0;
      y += 1;
    }
    if (months.length > 120) break; // safety cap: 10 years
  }
  return months;
}

function selectAdaptersForMachineTotals(adapters) {
  if (!Array.isArray(adapters) || adapters.length === 0) return [];
  const physical = adapters.filter((a) => a && a.name && !VIRTUAL_OR_VPN_ADAPTER_RE.test(String(a.name)));
  return physical.length > 0 ? physical : adapters.filter((a) => a && a.name);
}

function createHistoryStore(userDataDir) {
  const historyDir = path.join(userDataDir, 'history');
  const statePath = path.join(historyDir, 'state.json');

  let state = {
    version: 1,
    firstSampleAt: null,
    retentionMonths: DEFAULT_RETENTION_MONTHS,
    baseline: null, // { at: number, adapters: { [name]: { rxBytes, txBytes } } }
    openBucket: null, // { h: string, in: number, out: number, obs: number, apps: { [k]: { n, in, out } } }
  };

  let lastStateWriteAt = 0;
  let dirty = false;

  function ensureDir() {
    try {
      fs.mkdirSync(historyDir, { recursive: true });
    } catch {
      // ignore
    }
  }

  function writeStateFile() {
    ensureDir();
    try {
      const tmp = `${statePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(state), 'utf8');
      fs.renameSync(tmp, statePath);
      lastStateWriteAt = Date.now();
      dirty = false;
    } catch {
      // ignore transient write errors
    }
  }

  function appendBucketToDisk(bucket) {
    if (!bucket || !bucket.h) return;
    const totalBytes = (Number(bucket.in) || 0) + (Number(bucket.out) || 0);
    const obsSec = Math.min(3600, Math.max(0, Math.round(Number(bucket.obs) || 0)));
    if (obsSec <= 0 && totalBytes <= 0) return;

    ensureDir();
    const ym = monthKeyFromHour(bucket.h);
    const machineFile = path.join(historyDir, `machine-${ym}.jsonl`);
    const appsFile = path.join(historyDir, `apps-${ym}.jsonl`);

    try {
      const machineLine = JSON.stringify({
        h: bucket.h,
        in: Math.max(0, Math.round(Number(bucket.in) || 0)),
        out: Math.max(0, Math.round(Number(bucket.out) || 0)),
        obs: obsSec,
      });
      fs.appendFileSync(machineFile, `${machineLine}\n`, 'utf8');
    } catch {
      // ignore
    }

    const appsObj = bucket.apps && typeof bucket.apps === 'object' ? bucket.apps : {};
    const appLines = [];
    for (const [k, entry] of Object.entries(appsObj)) {
      if (!entry) continue;
      const inB = Math.max(0, Math.round(Number(entry.in) || 0));
      const outB = Math.max(0, Math.round(Number(entry.out) || 0));
      if (inB + outB <= 0) continue;
      // `a` is how many of this row's bytes were guessed rather than
      // measured. Omitted when zero; a row written before this field existed
      // has no `a` and is read back as fully apportioned, which it was.
      const apB = Math.max(0, Math.min(inB + outB, Math.round(Number(entry.ap) || 0)));
      const line = { h: bucket.h, k, n: String(entry.n || k).slice(0, 64), in: inB, out: outB };
      if (apB > 0) line.a = apB;
      appLines.push(JSON.stringify(line));
    }
    if (appLines.length > 0) {
      try {
        fs.appendFileSync(appsFile, `${appLines.join('\n')}\n`, 'utf8');
      } catch {
        // ignore
      }
    }
  }

  function pruneOldMonths(nowMs = Date.now()) {
    const retention = Number(state.retentionMonths);
    if (!Number.isFinite(retention) || retention <= 0) return; // 0 = forever
    if (!fs.existsSync(historyDir)) return;

    const cutoffDate = new Date(nowMs);
    cutoffDate.setUTCMonth(cutoffDate.getUTCMonth() - retention);
    const cutoffYm = `${cutoffDate.getUTCFullYear()}-${String(cutoffDate.getUTCMonth() + 1).padStart(2, '0')}`;

    try {
      const files = fs.readdirSync(historyDir);
      for (const file of files) {
        const m = /^(?:machine|apps)-(\d{4}-\d{2})\.jsonl$/.exec(file);
        if (m && m[1] < cutoffYm) {
          try {
            fs.unlinkSync(path.join(historyDir, file));
          } catch {
            // ignore
          }
        }
      }
    } catch {
      // ignore
    }
  }

  function loadState(nowMs = Date.now()) {
    ensureDir();
    try {
      if (fs.existsSync(statePath)) {
        const raw = JSON.parse(fs.readFileSync(statePath, 'utf8'));
        if (raw && typeof raw === 'object') {
          state = {
            version: 1,
            firstSampleAt: typeof raw.firstSampleAt === 'number' ? raw.firstSampleAt : null,
            retentionMonths:
              typeof raw.retentionMonths === 'number' && raw.retentionMonths >= 0
                ? raw.retentionMonths
                : DEFAULT_RETENTION_MONTHS,
            baseline: raw.baseline && typeof raw.baseline === 'object' ? raw.baseline : null,
            openBucket: raw.openBucket && typeof raw.openBucket === 'object' ? raw.openBucket : null,
          };
        }
      }
    } catch {
      // Corrupt state.json — start fresh without touching existing JSONL archives
    }

    const currentHour = utcHourKey(nowMs);
    if (state.openBucket && state.openBucket.h && state.openBucket.h !== currentHour) {
      appendBucketToDisk(state.openBucket);
      state.openBucket = null;
      writeStateFile();
    }
    pruneOldMonths(nowMs);
  }

  /**
   * Record one live Windows bridge sample.
   * Piggybacks directly on getWindowsNetworkSnapshot() with zero extra PowerShell calls.
   */
  function recordSample({ timestamp, adapters, connections, processes, measured }) {
    const now = typeof timestamp === 'number' && Number.isFinite(timestamp) ? timestamp : Date.now();
    const chosenAdapters = selectAdaptersForMachineTotals(adapters);
    const nextAdapterMap = {};
    for (const a of chosenAdapters) {
      const name = String(a.name);
      nextAdapterMap[name] = {
        rxBytes: Math.max(0, Number(a.rxBytes) || 0),
        txBytes: Math.max(0, Number(a.txBytes) || 0),
      };
    }

    if (!state.firstSampleAt) {
      state.firstSampleAt = now;
    }

    const currentHour = utcHourKey(now);
    if (state.openBucket && state.openBucket.h !== currentHour) {
      appendBucketToDisk(state.openBucket);
      state.openBucket = null;
      pruneOldMonths(now);
      dirty = true;
    }

    if (!state.baseline || !state.baseline.adapters || typeof state.baseline.at !== 'number') {
      state.baseline = { at: now, adapters: nextAdapterMap };
      dirty = true;
      if (now - lastStateWriteAt >= STATE_SAVE_INTERVAL_MS) {
        writeStateFile();
      }
      return { deltaIn: 0, deltaOut: 0, obsDeltaSec: 0 };
    }

    const elapsedMs = now - state.baseline.at;
    if (elapsedMs <= 0) {
      return { deltaIn: 0, deltaOut: 0, obsDeltaSec: 0 };
    }

    let deltaIn = 0;
    let deltaOut = 0;
    let anyCounterReset = false;

    for (const [name, cur] of Object.entries(nextAdapterMap)) {
      const prev = state.baseline.adapters[name];
      if (!prev) {
        // Newly appeared adapter (e.g. switched Wi-Fi/Ethernet): baseline at 0 delta
        continue;
      }
      if (cur.rxBytes < prev.rxBytes || cur.txBytes < prev.txBytes) {
        // Reboot or NIC counter reset: discard this adapter's delta
        anyCounterReset = true;
        continue;
      }
      deltaIn += cur.rxBytes - prev.rxBytes;
      deltaOut += cur.txBytes - prev.txBytes;
    }

    state.baseline = { at: now, adapters: nextAdapterMap };

    const isLongGap = elapsedMs > MAX_GAP_MS;
    const obsDeltaSec = anyCounterReset && deltaIn === 0 && deltaOut === 0
      ? 0
      : Math.min(elapsedMs, MAX_GAP_MS) / 1000;

    if (!state.openBucket) {
      state.openBucket = { h: currentHour, in: 0, out: 0, obs: 0, apps: {} };
    }

    state.openBucket.in += deltaIn;
    state.openBucket.out += deltaOut;
    state.openBucket.obs = Math.min(3600, state.openBucket.obs + obsDeltaSec);

    if (deltaIn + deltaOut > 0) {
      if (isLongGap) {
        // Machine slept or GlassShark was closed: count real bytes under __unattributed
        const unattr = state.openBucket.apps.__unattributed || {
          n: 'Unattributed (sleep / closed)',
          in: 0,
          out: 0,
          ap: 0,
        };
        unattr.in += deltaIn;
        unattr.out += deltaOut;
        unattr.ap = (unattr.ap || 0) + deltaIn + deltaOut;
        state.openBucket.apps.__unattributed = unattr;
      } else if (measured && Array.isArray(measured.byPid) && measured.byPid.length > 0) {
        // ETW named the owner of these bytes, so there is nothing to guess.
        // Note the app totals will NOT sum to deltaIn/deltaOut: the adapter
        // counts headers and bare acknowledgements, which belong to no app.
        // Measured 2026-12-12, the payload-carrying direction reconciles at
        // ~96-97% and the counter-direction lower, being mostly ACKs.
        creditMeasuredToApps(state.openBucket.apps, measured.byPid, processes);
      } else {
        apportionDeltaToApps(state.openBucket.apps, deltaIn, deltaOut, connections, processes);
      }
    }

    dirty = true;
    if (now - lastStateWriteAt >= STATE_SAVE_INTERVAL_MS) {
      writeStateFile();
    }

    return { deltaIn, deltaOut, obsDeltaSec };
  }

  /**
   * The app key and display name for a process. Shared by the measured and
   * apportioned paths: if these ever disagreed, the same app would occupy two
   * rows depending on whether ETW happened to be running.
   */
  function appIdentity(proc) {
    const binaryName = proc.path
      ? String(proc.path).split('\\').pop() || `${proc.name}.exe`
      : String(proc.name || 'unknown').toLowerCase().endsWith('.exe')
        ? String(proc.name)
        : `${proc.name || 'unknown'}.exe`;
    const displayName =
      proc.description && proc.description.length > 2 && proc.description.length < 44
        ? String(proc.description)
        : String(proc.name || binaryName);
    return { k: buildWindowsRuleId(binaryName, proc.path), n: displayName };
  }

  /** Add bytes to a bucket entry, recording how many of them were guessed. */
  function addToApp(bucketApps, k, n, inB, outB, apportioned) {
    if (inB <= 0 && outB <= 0) return;
    const prev = bucketApps[k] || { n, in: 0, out: 0, ap: 0 };
    prev.n = n;
    prev.in += inB;
    prev.out += outB;
    if (apportioned) prev.ap = (prev.ap || 0) + inB + outB;
    bucketApps[k] = prev;
  }

  /**
   * Credit ETW's own per-process byte counts. No fallback and no spreading:
   * a pid ETW did not report moved nothing, which is the whole point of
   * measuring rather than apportioning.
   */
  function creditMeasuredToApps(bucketApps, byPid, processes) {
    const procList = Array.isArray(processes) ? processes : [];
    const procByPid = new Map();
    for (const proc of procList) {
      if (proc && typeof proc.pid === 'number') procByPid.set(proc.pid, proc);
    }

    let exitedIn = 0;
    let exitedOut = 0;

    for (const entry of byPid) {
      if (!entry || typeof entry.pid !== 'number') continue;
      const inB = Math.max(0, Number(entry.in) || 0);
      const outB = Math.max(0, Number(entry.out) || 0);
      if (inB <= 0 && outB <= 0) continue;

      const proc = procByPid.get(entry.pid);
      if (!proc) {
        // The process ended between moving the bytes and this poll. The bytes
        // are real and measured, so they are kept under their own name rather
        // than dropped -- dropping them would quietly shrink the total.
        exitedIn += inB;
        exitedOut += outB;
        continue;
      }
      const id = appIdentity(proc);
      addToApp(bucketApps, id.k, id.n, inB, outB, false);
    }

    // NAME IS A PLACEHOLDER awaiting Gene's copy; follows the shipped pattern
    // of 'Unattributed (sleep / closed)'.
    addToApp(bucketApps, '__exited', 'Process Exited (unattributed)', exitedIn, exitedOut, false);
  }

  function apportionDeltaToApps(bucketApps, deltaIn, deltaOut, connections, processes) {
    const connList = Array.isArray(connections) ? connections : [];
    const procList = Array.isArray(processes) ? processes : [];

    const procByPid = new Map();
    for (const p of procList) {
      if (p && typeof p.pid === 'number') {
        procByPid.set(p.pid, p);
      }
    }

    // Group active sockets by stable app rule key (matching buildWindowsRuleId)
    const appSockets = new Map(); // k -> { n, count }
    let totalSockets = 0;

    for (const c of connList) {
      if (!c || typeof c.pid !== 'number') continue;
      const proc = procByPid.get(c.pid);
      if (!proc) continue;
      const { k, n: displayName } = appIdentity(proc);
      const existing = appSockets.get(k);
      if (existing) {
        existing.count += 1;
      } else {
        appSockets.set(k, { n: displayName, count: 1 });
      }
      totalSockets += 1;
    }

    if (totalSockets <= 0 || appSockets.size === 0) {
      const unattr = bucketApps.__unattributed || {
        n: 'System / Unattributed',
        in: 0,
        out: 0,
      };
      unattr.in += deltaIn;
      unattr.out += deltaOut;
      unattr.ap = (unattr.ap || 0) + deltaIn + deltaOut;
      bucketApps.__unattributed = unattr;
      return;
    }

    // Apportion while guaranteeing exact sum conservation (rounding remainder goes to top socket holder)
    const entries = Array.from(appSockets.entries()).sort((a, b) => b[1].count - a[1].count);
    let assignedIn = 0;
    let assignedOut = 0;

    for (let i = 0; i < entries.length; i++) {
      const [k, info] = entries[i];
      const share = info.count / totalSockets;
      const appIn = i === 0 ? 0 : Math.floor(deltaIn * share);
      const appOut = i === 0 ? 0 : Math.floor(deltaOut * share);
      if (i > 0) {
        assignedIn += appIn;
        assignedOut += appOut;
        addToApp(bucketApps, k, info.n, appIn, appOut, true);
      }
    }

    // Lead app receives its share plus any integer rounding remainder
    const [leadK, leadInfo] = entries[0];
    const leadIn = Math.max(0, deltaIn - assignedIn);
    const leadOut = Math.max(0, deltaOut - assignedOut);
    addToApp(bucketApps, leadK, leadInfo.n, leadIn, leadOut, true);
  }

  function readJsonlFile(filePath, onRow) {
    if (!fs.existsSync(filePath)) return;
    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      const lines = raw.split(/\r?\n/);
      for (const line of lines) {
        if (!line || line[0] !== '{') continue;
        try {
          onRow(JSON.parse(line));
        } catch {
          // skip malformed line
        }
      }
    } catch {
      // ignore
    }
  }

  /**
   * Query aggregated machine & per-app history over [fromMs, toMs].
   * bucket: 'hour' | 'day'
   * tzOffsetMin: renderer's Date.getTimezoneOffset() (e.g. 300 for EST/UTC-5) for local-day bucketing.
   */
  function query({ fromMs, toMs, bucket = 'day', tzOffsetMin = 0, appKey = null } = {}) {
    const now = Date.now();
    const startMs = typeof fromMs === 'number' && Number.isFinite(fromMs) ? fromMs : now - 24 * 3600 * 1000;
    const endMs = typeof toMs === 'number' && Number.isFinite(toMs) ? toMs : now;
    const tzMs = (Number(tzOffsetMin) || 0) * 60 * 1000;

    // Align lower bound to the UTC hour containing startMs so partial current hours are included
    const minHourMs = Math.floor(startMs / 3600000) * 3600000;
    const maxHourMs = Math.floor(endMs / 3600000) * 3600000;

    const bucketMap = new Map(); // bucketStartMs -> { t, in, out, obs }
    const appMap = new Map(); // k -> { k, n, in, out }
    let totalIn = 0;
    let totalOut = 0;
    let observedSec = 0;

    function bucketTimestamp(hourMs) {
      if (bucket === 'hour') return hourMs;
      // Group into local calendar day start (returned as UTC ms of local midnight)
      const localMs = hourMs - tzMs;
      const localDayStart = Math.floor(localMs / 86400000) * 86400000;
      return localDayStart + tzMs;
    }

    function addMachineRow(h, inB, outB, obs) {
      const hMs = utcHourKeyToMs(h);
      if (!Number.isFinite(hMs) || hMs < minHourMs || hMs > maxHourMs) return;
      const bKey = bucketTimestamp(hMs);
      const cur = bucketMap.get(bKey) || { t: bKey, in: 0, out: 0, obs: 0 };
      const i = Math.max(0, Number(inB) || 0);
      const o = Math.max(0, Number(outB) || 0);
      const s = Math.min(3600, Math.max(0, Number(obs) || 0));
      cur.in += i;
      cur.out += o;
      cur.obs += s;
      bucketMap.set(bKey, cur);
      totalIn += i;
      totalOut += o;
      observedSec += s;
    }

    // How many of the attributed bytes in range were guessed rather than
    // measured. `apB` undefined means a row written before the field existed,
    // which predates ETW accounting entirely, so all of it was apportioned.
    let apportionedBytes = 0;

    function addAppRow(h, k, n, inB, outB, apB) {
      if (!k) return;
      if (appKey && k !== appKey) return;
      const hMs = utcHourKeyToMs(h);
      if (!Number.isFinite(hMs) || hMs < minHourMs || hMs > maxHourMs) return;
      const i = Math.max(0, Number(inB) || 0);
      const o = Math.max(0, Number(outB) || 0);
      if (i + o <= 0) return;
      const cur = appMap.get(k) || { k, n: String(n || k), in: 0, out: 0 };
      if (n) cur.n = String(n);
      cur.in += i;
      cur.out += o;
      appMap.set(k, cur);
      apportionedBytes += apB === undefined || apB === null
        ? i + o
        : Math.max(0, Math.min(i + o, Number(apB) || 0));
    }

    const months = listMonthKeysInRange(minHourMs, maxHourMs);
    for (const ym of months) {
      readJsonlFile(path.join(historyDir, `machine-${ym}.jsonl`), (row) => {
        addMachineRow(row.h, row.in, row.out, row.obs);
      });
      readJsonlFile(path.join(historyDir, `apps-${ym}.jsonl`), (row) => {
        addAppRow(row.h, row.k, row.n, row.in, row.out, row.a);
      });
    }

    // Include live in-memory openBucket so queries always reflect up-to-the-second totals
    if (state.openBucket && state.openBucket.h) {
      addMachineRow(
        state.openBucket.h,
        state.openBucket.in,
        state.openBucket.out,
        state.openBucket.obs
      );
      const openApps = state.openBucket.apps || {};
      for (const [k, entry] of Object.entries(openApps)) {
        if (!entry) continue;
        addAppRow(state.openBucket.h, k, entry.n, entry.in, entry.out, entry.ap || 0);
      }
    }

    const buckets = Array.from(bucketMap.values()).sort((a, b) => a.t - b.t);
    const apps = Array.from(appMap.values()).sort((a, b) => b.in + b.out - (a.in + a.out));
    const spanSec = Math.max(1, Math.round((endMs - startMs) / 1000));

    // Two different totals, deliberately both reported.
    //
    // `totals` is the wire: what the adapter counted, headers and bare
    // acknowledgements included. `attributed` is the sum of the app rows --
    // what GlassShark can name an owner for. The second is smaller, and the
    // gap is protocol traffic belonging to no application.
    //
    // Gene's decision 2026-12-12: proportions on the Usage page are of
    // ATTRIBUTED bytes, so that every share adds to 100%. The wire total is a
    // machine-level figure, not the denominator for app slices.
    let attributedIn = 0;
    let attributedOut = 0;
    for (const a of apps) {
      attributedIn += a.in;
      attributedOut += a.out;
    }
    const attributedTotal = attributedIn + attributedOut;

    return {
      buckets,
      apps,
      totals: {
        in: Math.round(totalIn),
        out: Math.round(totalOut),
      },
      attributed: {
        in: Math.round(attributedIn),
        out: Math.round(attributedOut),
      },
      coverage: {
        observedSec: Math.min(spanSec, Math.round(observedSec)),
        spanSec,
        firstSampleAt: state.firstSampleAt,
      },
      // How much of the attributed total was guessed. A range is rarely all
      // one or all the other: ETW needs elevation and can stop and start, so
      // a week can hold both. The share lets a caller say which dominated
      // instead of flattening it to a boolean.
      apportionedBytes: Math.round(apportionedBytes),
      measuredShare:
        attributedTotal > 0
          ? Math.max(0, Math.min(1, 1 - apportionedBytes / attributedTotal))
          : 0,
      estimated: apportionedBytes > 0,
    };
  }

  function getStats() {
    let bytesOnDisk = 0;
    const monthsSet = new Set();

    if (fs.existsSync(historyDir)) {
      try {
        const files = fs.readdirSync(historyDir);
        for (const f of files) {
          try {
            const st = fs.statSync(path.join(historyDir, f));
            if (st.isFile()) bytesOnDisk += st.size;
          } catch {
            // ignore
          }
          const m = /^(?:machine|apps)-(\d{4}-\d{2})\.jsonl$/.exec(f);
          if (m) monthsSet.add(m[1]);
        }
      } catch {
        // ignore
      }
    }

    if (state.openBucket && state.openBucket.h) {
      monthsSet.add(monthKeyFromHour(state.openBucket.h));
    }

    return {
      firstSampleAt: state.firstSampleAt,
      months: Array.from(monthsSet).sort(),
      bytesOnDisk,
      retentionMonths: state.retentionMonths,
    };
  }

  function clear({ beforeMs } = {}) {
    ensureDir();
    if (typeof beforeMs === 'number' && Number.isFinite(beforeMs)) {
      const cutoffDate = new Date(beforeMs);
      const cutoffYm = `${cutoffDate.getUTCFullYear()}-${String(cutoffDate.getUTCMonth() + 1).padStart(2, '0')}`;
      try {
        for (const f of fs.readdirSync(historyDir)) {
          const m = /^(?:machine|apps)-(\d{4}-\d{2})\.jsonl$/.exec(f);
          if (m && m[1] < cutoffYm) {
            try {
              fs.unlinkSync(path.join(historyDir, f));
            } catch {
              // ignore
            }
          }
        }
      } catch {
        // ignore
      }
      return { ok: true };
    }

    // Clear all history files and reset openBucket (keep baseline so next tick stays smooth)
    try {
      for (const f of fs.readdirSync(historyDir)) {
        if (/^(?:machine|apps)-\d{4}-\d{2}\.jsonl$/.test(f)) {
          try {
            fs.unlinkSync(path.join(historyDir, f));
          } catch {
            // ignore
          }
        }
      }
    } catch {
      // ignore
    }
    state.firstSampleAt = null;
    state.openBucket = null;
    writeStateFile();
    return { ok: true };
  }

  function setRetentionMonths(months) {
    const val = Number(months);
    if (!Number.isFinite(val) || val < 0) return { ok: false };
    state.retentionMonths = Math.round(val);
    pruneOldMonths();
    writeStateFile();
    return { ok: true, retentionMonths: state.retentionMonths };
  }

  function flush({ finalizeOpenBucket = false } = {}) {
    if (finalizeOpenBucket && state.openBucket) {
      // On app quit, persist openBucket in state.json so if reopened within the same hour
      // it continues accumulating seamlessly; only append to JSONL on hour rollover.
      writeStateFile();
      return;
    }
    if (dirty) {
      writeStateFile();
    }
  }

  loadState();

  return {
    recordSample,
    query,
    getStats,
    clear,
    setRetentionMonths,
    flush,
    _buildWindowsRuleId: buildWindowsRuleId,
  };
}

module.exports = {
  createHistoryStore,
  buildWindowsRuleId,
  MAX_GAP_MS,
};
