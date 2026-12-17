/**
 * NVIDIA GPU sensors, read from a long-lived `nvidia-smi` process.
 *
 * Windows publishes no usable GPU utilization source of its own. The per-engine
 * performance counters exist, but reading them costs ~4.8 seconds on a machine
 * with a thousand process-keyed instances, which is impossible at a 2.5 second
 * poll. `Win32_VideoController.AdapterRAM` is worse than slow: it is wrong,
 * reporting 4.29 GB for a 24 GB card because the field is 32-bit.
 *
 * `nvidia-smi` ships with the NVIDIA display driver, so on a machine with an
 * NVIDIA GPU it is already installed -- no vendor SDK, no kernel driver, no new
 * dependency. A one-shot query answers in ~90 ms, but `-lms` keeps the process
 * alive and prints one CSV line per interval, which costs nothing per poll at
 * all. That is the same shape as the ETW helper: spawn once, read lines, keep
 * the latest.
 *
 * This module is therefore NVIDIA-only by construction, and says so. On any
 * other machine `getSnapshot().available` is false and the Hardware page hides
 * the GPU view rather than drawing an empty chart. AMD and Intel ship no
 * equivalent bundled CLI; reading their sensors needs a kernel driver, which
 * this app will not install.
 */

'use strict';

const { spawn } = require('child_process');
const path = require('path');

const IS_WINDOWS = process.platform === 'win32';

/**
 * The field list, in the order the CSV rows carry it. `--format=csv,noheader,
 * nounits` strips the header and the unit suffixes, leaving bare numbers;
 * unsupported fields come back as the literal `[N/A]` or `[Not Supported]`,
 * which parse to null rather than zero.
 */
const QUERY_FIELDS = [
  'index',
  'name',
  'utilization.gpu',
  'temperature.gpu',
  'power.draw',
  'clocks.sm',
  'clocks.mem',
  'memory.used',
  'memory.total',
  'fan.speed',
];

const BACKOFF_MS = [2000, 5000, 15000, 60000];

/** Beyond this, a reading is stale and is reported as null instead of frozen. */
const MAX_READING_AGE_MS = 15000;

/** No newline in this much output means this is not CSV any more. */
const MAX_PARTIAL_BYTES = 1 << 16;

const MAX_STDERR_CHARS = 2048;

/** A sane ceiling; also bounds the per-frame map. */
const MAX_GPUS = 16;

const state = {
  phase: 'idle', // idle | starting | running | unavailable | stopped
  reason: null, // why unavailable, when it is
  detail: null,
  child: null,
  exePath: null,
  intervalMs: 2000,
  partial: '',
  stderrTail: '',
  retryTimer: null,
  retryIndex: 0,
  restarts: 0,
  gpus: new Map(), // index -> reading
  lastLineAt: 0,
  lineCount: 0,
  unparseableLines: 0,
};

/**
 * Where to find nvidia-smi. The driver installs it into System32, which is on
 * PATH for every process, so the bare name resolves on a normal machine; the
 * explicit paths cover a stripped PATH and the older NVSMI install location.
 */
function candidatePaths() {
  const out = ['nvidia-smi'];
  const sysRoot = process.env.SystemRoot || process.env.windir;
  if (sysRoot) out.push(path.join(sysRoot, 'System32', 'nvidia-smi.exe'));
  const progFiles = process.env.ProgramFiles;
  if (progFiles) out.push(path.join(progFiles, 'NVIDIA Corporation', 'NVSMI', 'nvidia-smi.exe'));
  return out;
}

function clearRetry() {
  if (state.retryTimer) {
    clearTimeout(state.retryTimer);
    state.retryTimer = null;
  }
}

function markUnavailable(reason, detail) {
  state.phase = 'unavailable';
  state.reason = reason;
  state.detail = detail || null;
  state.gpus.clear();
  clearRetry();
}

function scheduleRetry(reason, detail) {
  if (state.phase === 'stopped') return;
  if (state.retryIndex >= BACKOFF_MS.length) {
    // Retrying forever would keep respawning a process that will not work.
    markUnavailable(reason, detail);
    return;
  }
  state.phase = 'starting';
  state.reason = reason;
  state.detail = detail || null;
  const wait = BACKOFF_MS[state.retryIndex];
  state.retryIndex += 1;
  clearRetry();
  state.retryTimer = setTimeout(() => {
    state.retryTimer = null;
    spawnSmi();
  }, wait);
  if (state.retryTimer.unref) state.retryTimer.unref();
}

/**
 * `[N/A]`, `[Not Supported]` and `[Unknown Error]` are nvidia-smi's way of
 * saying a card does not publish that field -- a laptop GPU with no fan, say,
 * or a card whose power draw is not instrumented. They must not become 0: a fan
 * that reports nothing is not a fan at rest, and the page draws the difference.
 */
function parseNum(token) {
  const t = String(token || '').trim();
  if (!t || t.startsWith('[')) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

function handleLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return;
  state.lineCount += 1;

  // The GPU name can itself contain a comma on some SKUs, so the row is split
  // from both ends: the fixed fields bracket a name of any width.
  const parts = trimmed.split(',');
  if (parts.length < QUERY_FIELDS.length) {
    state.unparseableLines += 1;
    return;
  }
  const index = parseNum(parts[0]);
  if (index === null || index < 0 || index >= MAX_GPUS) {
    state.unparseableLines += 1;
    return;
  }
  const tailCount = QUERY_FIELDS.length - 2; // everything after index and name
  const tail = parts.slice(parts.length - tailCount);
  const name = parts.slice(1, parts.length - tailCount).join(',').trim();

  state.phase = 'running';
  state.reason = null;
  state.detail = null;
  state.retryIndex = 0;
  state.lastLineAt = Date.now();

  state.gpus.set(index, {
    index,
    name: name || 'NVIDIA GPU',
    utilizationPct: parseNum(tail[0]),
    temperatureC: parseNum(tail[1]),
    powerW: parseNum(tail[2]),
    clockMhz: parseNum(tail[3]),
    memClockMhz: parseNum(tail[4]),
    vramUsedMB: parseNum(tail[5]),
    vramTotalMB: parseNum(tail[6]),
    fanPct: parseNum(tail[7]),
    updatedAt: state.lastLineAt,
  });
}

function onStdout(chunk) {
  state.partial += chunk;
  if (state.partial.length > MAX_PARTIAL_BYTES) {
    state.unparseableLines += 1;
    state.partial = '';
    return;
  }
  let nl = state.partial.indexOf('\n');
  while (nl !== -1) {
    handleLine(state.partial.slice(0, nl));
    state.partial = state.partial.slice(nl + 1);
    nl = state.partial.indexOf('\n');
  }
}

function spawnSmi() {
  if (!IS_WINDOWS) {
    markUnavailable('unsupported_os', 'GPU sensors are read on Windows only.');
    return;
  }
  if (state.child) return;

  const args = [
    `--query-gpu=${QUERY_FIELDS.join(',')}`,
    '--format=csv,noheader,nounits',
    `-lms`,
    String(state.intervalMs),
  ];

  // Each candidate is tried in turn; ENOENT on all of them means no NVIDIA
  // driver is installed, which is a plain fact about the machine and not a
  // failure to retry.
  const candidates = state.exePath ? [state.exePath] : candidatePaths();
  let child = null;
  let lastErr = null;
  let used = null;
  for (const exe of candidates) {
    try {
      child = spawn(exe, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      used = exe;
      break;
    } catch (err) {
      lastErr = err;
      child = null;
    }
  }
  if (!child) {
    markUnavailable('not_installed', lastErr && lastErr.message ? lastErr.message : 'nvidia-smi not found.');
    return;
  }

  state.phase = 'starting';
  state.partial = '';
  state.child = child;

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', onStdout);

  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    state.stderrTail = (state.stderrTail + chunk).slice(-MAX_STDERR_CHARS);
  });

  // spawn() on Windows reports a missing executable asynchronously, so ENOENT
  // arrives here rather than from the try above.
  child.on('error', (err) => {
    if (state.child !== child) return;
    state.child = null;
    const code = err && err.code;
    if (code === 'ENOENT') {
      markUnavailable('not_installed', 'nvidia-smi is not on this machine.');
      return;
    }
    scheduleRetry('spawn_failed', err && err.message ? err.message : String(err));
  });

  child.on('exit', (code, signal) => {
    if (state.child !== child) return;
    state.child = null;
    state.gpus.clear();
    if (state.phase === 'stopped' || state.phase === 'unavailable') return;

    // nvidia-smi exits non-zero when it finds no NVIDIA device, which is the
    // same fact as not being installed and equally not worth retrying.
    if (state.lineCount === 0 && code !== 0) {
      markUnavailable('no_devices', state.stderrTail.trim().slice(0, 200) || `exit code ${code}`);
      return;
    }
    state.restarts += 1;
    scheduleRetry('exited', signal ? `signal ${signal}` : `exit code ${code}`);
  });

  if (used && used !== 'nvidia-smi') state.exePath = used;
}

/**
 * Begin reading. Idempotent. On a machine with no NVIDIA GPU this settles into
 * `unavailable` within a tick or two and stays there, costing nothing.
 */
function start(options) {
  const intervalMs = Number(options && options.intervalMs) || 2000;
  state.intervalMs = Math.min(10000, Math.max(250, intervalMs));
  if (state.phase === 'unavailable') return;
  if (state.child || state.retryTimer) return;
  spawnSmi();
}

/** Stop reading and leave no child process behind. */
function stop() {
  state.phase = 'stopped';
  clearRetry();
  const child = state.child;
  state.child = null;
  state.gpus.clear();
  if (child) {
    try {
      child.kill();
    } catch {
      // Already gone.
    }
  }
}

/**
 * The latest reading.
 *
 * `available` is the single thing the UI needs: false means do not offer a GPU
 * view at all. A reading older than MAX_READING_AGE_MS is dropped rather than
 * repeated, so a wedged nvidia-smi shows "collecting" instead of a number that
 * stopped being true some minutes ago.
 */
function getSnapshot() {
  const now = Date.now();
  const fresh = [];
  for (const gpu of state.gpus.values()) {
    if (now - gpu.updatedAt <= MAX_READING_AGE_MS) fresh.push(gpu);
  }
  fresh.sort((a, b) => a.index - b.index);

  // The card with the most memory is the one the user means by "the GPU" on a
  // machine that has more than one.
  let primary = null;
  for (const gpu of fresh) {
    if (!primary) {
      primary = gpu;
      continue;
    }
    const a = gpu.vramTotalMB || 0;
    const b = primary.vramTotalMB || 0;
    if (a > b) primary = gpu;
  }

  return {
    available: fresh.length > 0,
    phase: state.phase,
    reason: state.reason,
    detail: state.detail,
    source: 'nvidia-smi',
    gpuCount: fresh.length,
    primary,
    gpus: fresh,
    restarts: state.restarts,
    lineCount: state.lineCount,
    unparseableLines: state.unparseableLines,
  };
}

/** Test seam: return to a pristine state without a child process. */
function _reset() {
  stop();
  state.phase = 'idle';
  state.reason = null;
  state.detail = null;
  state.exePath = null;
  state.partial = '';
  state.stderrTail = '';
  state.retryIndex = 0;
  state.restarts = 0;
  state.lastLineAt = 0;
  state.lineCount = 0;
  state.unparseableLines = 0;
  state.gpus.clear();
}

module.exports = {
  start,
  stop,
  getSnapshot,
  // Exported for the tests.
  _reset,
  _onStdout: onStdout,
  _state: state,
  QUERY_FIELDS,
};
