'use strict';

/**
 * Owns the glassshark-etw child process and turns its NDJSON into the latest
 * measured bucket.
 *
 * Why a child process rather than a native Node addon: aggregation happens
 * outside Electron, there are no native dependencies to rebuild per Electron
 * version, a crash in the ETW consumer cannot take the app down, and the same
 * binary can be driven from a terminal for testing. See the helper spec, §2.
 *
 * This module holds NO policy about what the numbers mean. It reports what the
 * helper said, how old it is, and whether the helper is running at all. The
 * decision to use measured bytes or fall back to the estimate path is Phase 3's,
 * in windowsLiveAdapter.
 *
 * Elevation is the normal reason this is unavailable, not an error: a standard
 * user gets `available: false, reason: 'not_elevated'` and the app must keep
 * showing the estimate path rather than zeros.
 */

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const IS_WINDOWS = process.platform === 'win32';

const EXE_NAME = 'glassshark-etw.exe';

/** Exit codes the helper defines. See Program.cs Fatal(). */
const EXIT_NOT_ELEVATED = 2;
const EXIT_UNSUPPORTED_OS = 3;

/**
 * Codes that will never succeed on a retry, so retrying only burns a process
 * spawn every few seconds for the life of the app.
 */
const PERMANENT_CODES = new Set(['not_elevated', 'unsupported_os']);

/** Backoff schedule in ms for retryable failures. Last value repeats. */
const BACKOFF_MS = [1000, 2000, 4000, 8000, 15000, 30000, 60000];

/**
 * Cap on rows retained from one bucket. A machine with thousands of
 * simultaneous flows should degrade by admitting truncation, not by growing the
 * main process's heap without bound. Measured cardinality on a saturated
 * gigabit link was 157 four-tuples, so this is three orders of headroom.
 */
const MAX_ROWS = 4096;

/** Cap on an unterminated stdout fragment before we give up on it. */
const MAX_PARTIAL_BYTES = 1 << 20;

/** How much stderr to keep for diagnosis. Bounded: it is never trusted output. */
const MAX_STDERR_CHARS = 4096;

const state = {
  /** 'idle' | 'starting' | 'running' | 'retrying' | 'permanent-failure' | 'stopped' */
  phase: 'idle',
  child: null,
  exePath: null,
  intervalMs: 1000,

  /** Latest net bucket's rows, already capped. */
  rows: [],
  rowsTruncated: false,
  /** Wall clock of the latest net bucket, from the helper's own ts. */
  bucketTs: 0,
  /** Duration the helper reported for that bucket. */
  bucketDurationMs: 0,

  /** Latest stat bucket. */
  lost: 0,
  events: 0,
  rssMb: 0,

  /**
   * Bytes per pid accumulated across EVERY bucket since the last drain.
   *
   * state.rows holds only the newest bucket, which is right for a live view
   * and wrong for accounting: a reader polling slower than the helper loses
   * the buckets in between, and one polling faster counts the same bucket
   * twice. History has to total the wire, so it drains this instead.
   *
   * Accumulated from the uncapped rows -- MAX_ROWS truncates what is shown,
   * and must not quietly truncate what is counted.
   */
  acc: new Map(),
  accIn: 0,
  accOut: 0,

  /** Cumulative since this process started the helper. */
  bucketsSeen: 0,
  restarts: 0,
  unparseableLines: 0,

  reason: null,
  detail: null,
  stderrTail: '',

  retryIndex: 0,
  retryTimer: null,
  partial: '',
};

/**
 * Candidate locations, dev first. The packaged path depends on the
 * electron-builder extraResources entry that Phase 6 adds; resolution is
 * deliberately tolerant so a missing build is reported as a reason rather than
 * throwing at startup.
 */
function candidatePaths() {
  const out = [];
  if (process.resourcesPath) {
    out.push(path.join(process.resourcesPath, EXE_NAME));
    out.push(path.join(process.resourcesPath, 'helper', EXE_NAME));
  }
  const repoRoot = path.resolve(__dirname, '..');
  out.push(
    path.join(
      repoRoot,
      'helper',
      'GlassSharkEtw',
      'bin',
      'Release',
      'net9.0-windows',
      'win-x64',
      'publish',
      EXE_NAME
    )
  );
  return out;
}

function resolveExe() {
  for (const p of candidatePaths()) {
    try {
      if (fs.existsSync(p)) return p;
    } catch {
      // Unreadable candidate is simply not a candidate.
    }
  }
  return null;
}

function clearRetry() {
  if (state.retryTimer) {
    clearTimeout(state.retryTimer);
    state.retryTimer = null;
  }
}

function markPermanent(reason, detail) {
  state.phase = 'permanent-failure';
  state.reason = reason;
  state.detail = detail || null;
  state.rows = [];
  state.rowsTruncated = false;
  clearRetry();
}

function scheduleRetry(reason, detail) {
  if (state.phase === 'stopped' || state.phase === 'permanent-failure') return;
  state.phase = 'retrying';
  state.reason = reason;
  state.detail = detail || null;
  state.rows = [];
  state.rowsTruncated = false;

  const delay = BACKOFF_MS[Math.min(state.retryIndex, BACKOFF_MS.length - 1)];
  state.retryIndex += 1;
  clearRetry();
  state.retryTimer = setTimeout(() => {
    state.retryTimer = null;
    if (state.phase === 'retrying') spawnHelper();
  }, delay);
  // Do not hold the app open waiting to retry a monitor.
  if (state.retryTimer && typeof state.retryTimer.unref === 'function') {
    state.retryTimer.unref();
  }
}

function handleLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return;

  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    // Counted, never logged verbatim: a malformed line could contain anything.
    state.unparseableLines += 1;
    return;
  }

  switch (msg && msg.t) {
    case 'net': {
      const rows = Array.isArray(msg.rows) ? msg.rows : [];

      // Accumulate before capping, so the display limit cannot bias the books.
      for (const r of rows) {
        if (!r || typeof r.pid !== 'number') continue;
        const bIn = Number(r.in) || 0;
        // Retransmits cross the wire too, so they belong in the sent total
        // when reconciling against the NIC. The helper reports them apart
        // from out precisely so this addition is deliberate and visible.
        const bOut = (Number(r.out) || 0) + (Number(r.rx) || 0);
        if (!bIn && !bOut) continue;
        const cur = state.acc.get(r.pid);
        if (cur) {
          cur.in += bIn;
          cur.out += bOut;
        } else {
          state.acc.set(r.pid, { in: bIn, out: bOut });
        }
        state.accIn += bIn;
        state.accOut += bOut;
      }

      state.rowsTruncated = rows.length > MAX_ROWS;
      state.rows = state.rowsTruncated ? rows.slice(0, MAX_ROWS) : rows;
      state.bucketTs = Number(msg.ts) || Date.now();
      state.bucketDurationMs = Number(msg.dur) || state.intervalMs;
      state.bucketsSeen += 1;
      if (state.phase !== 'stopped') {
        state.phase = 'running';
        state.reason = null;
        state.detail = null;
        // A delivered bucket is the only real proof the session works, so it is
        // the only thing that resets the backoff.
        state.retryIndex = 0;
      }
      break;
    }
    case 'stat': {
      state.lost = Number(msg.lost) || 0;
      state.events = Number(msg.evts) || 0;
      state.rssMb = Number(msg.rssMb) || 0;
      break;
    }
    case 'fatal': {
      const code = String(msg.code || 'unknown');
      const detail = typeof msg.msg === 'string' ? msg.msg : null;
      if (PERMANENT_CODES.has(code)) markPermanent(code, detail);
      else scheduleRetry(code, detail);
      break;
    }
    default:
      state.unparseableLines += 1;
  }
}

function onStdout(chunk) {
  state.partial += chunk;
  if (state.partial.length > MAX_PARTIAL_BYTES) {
    // No newline in a megabyte means this is not our protocol any more.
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

function spawnHelper() {
  if (!IS_WINDOWS) {
    markPermanent('unsupported_os', 'The ETW helper is Windows-only.');
    return;
  }
  if (state.child) return;

  const exe = state.exePath || resolveExe();
  if (!exe) {
    // Not a failure a retry can fix inside one app run, but a rebuild during
    // development can fix it, so stay retryable at the slow end of the backoff.
    state.retryIndex = Math.max(state.retryIndex, BACKOFF_MS.length - 1);
    scheduleRetry('helper_missing', `Could not find ${EXE_NAME}.`);
    return;
  }
  state.exePath = exe;
  state.phase = 'starting';
  state.partial = '';

  let child;
  try {
    child = spawn(exe, ['--interval-ms', String(state.intervalMs)], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (err) {
    scheduleRetry('spawn_failed', err && err.message ? err.message : String(err));
    return;
  }

  state.child = child;

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', onStdout);

  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    state.stderrTail = (state.stderrTail + chunk).slice(-MAX_STDERR_CHARS);
  });

  child.on('error', (err) => {
    if (state.child !== child) return;
    state.child = null;
    scheduleRetry('spawn_failed', err && err.message ? err.message : String(err));
  });

  child.on('exit', (code, signal) => {
    if (state.child !== child) return;
    state.child = null;
    state.rows = [];
    state.rowsTruncated = false;

    if (state.phase === 'stopped') return;
    // A fatal line has already classified the common cases; the exit code is
    // the fallback for an exit that produced no parseable reason.
    if (state.phase === 'permanent-failure') return;

    if (code === EXIT_NOT_ELEVATED) {
      markPermanent('not_elevated', 'Measuring per-app bytes needs Administrator.');
      return;
    }
    if (code === EXIT_UNSUPPORTED_OS) {
      markPermanent('unsupported_os', 'This build of Windows does not expose the provider.');
      return;
    }
    state.restarts += 1;
    scheduleRetry('exited', signal ? `signal ${signal}` : `exit code ${code}`);
  });
}

/**
 * Begin measuring. Idempotent, and safe to call when unsupported — the state it
 * leaves behind is the reason it cannot run, which is what the UI needs to say.
 */
function start(options) {
  const intervalMs = Number(options && options.intervalMs) || 1000;
  state.intervalMs = Math.min(10000, Math.max(250, intervalMs));
  if (state.phase === 'permanent-failure') return;
  if (state.child || state.retryTimer) return;
  state.phase = 'idle';
  spawnHelper();
}

/**
 * Stop measuring and leave nothing running. Closing stdin is the helper's own
 * graceful stop, so it gets the chance to tear its ETW session down; an ETW
 * session outlives the process that created it, and a killed helper leaves one
 * behind for the next run to clean up.
 */
function stop() {
  state.phase = 'stopped';
  clearRetry();
  const child = state.child;
  state.child = null;
  state.rows = [];
  state.rowsTruncated = false;
  if (!child) return;
  try {
    child.stdout.removeAllListeners('data');
    child.stdin.end();
  } catch {
    // Already gone.
  }
  const killer = setTimeout(() => {
    try {
      child.kill();
    } catch {
      // Already gone.
    }
  }, 2000);
  if (typeof killer.unref === 'function') killer.unref();
  child.once('exit', () => clearTimeout(killer));
}

/**
 * The latest measured bucket, plus everything needed to judge whether to trust
 * it. Never throws.
 *
 * `available` means a bucket arrived and is recent. `lost` is ETW's own dropped
 * event counter: non-zero means the byte totals are LOW, and the caller must say
 * so rather than present a shortfall as measured fact.
 */
/**
 * Hand over every byte accumulated since the last call, and reset.
 *
 * Deliberately destructive: two readers would each get part of the traffic,
 * so there is exactly one caller, the history recorder. Bytes are NOT
 * discarded when the helper stops or restarts -- they crossed the wire, and
 * the next drain should still see them.
 */
function drainAccounting() {
  const byPid = [];
  for (const [pid, v] of state.acc) {
    byPid.push({ pid, in: v.in, out: v.out });
  }
  const drained = { byPid, in: state.accIn, out: state.accOut };
  state.acc = new Map();
  state.accIn = 0;
  state.accOut = 0;
  return drained;
}

function getSnapshot() {
  const now = Date.now();
  const ageMs = state.bucketTs ? now - state.bucketTs : null;
  // Two intervals plus a second of slack. Past that the helper is alive but not
  // delivering, which must not look the same as delivering zeros.
  const staleAfterMs = state.intervalMs * 2 + 1000;
  const fresh = ageMs !== null && ageMs <= staleAfterMs;
  const available = state.phase === 'running' && fresh && state.bucketsSeen > 0;

  return {
    available,
    phase: state.phase,
    reason: available ? null : state.reason || (fresh ? null : 'stale'),
    detail: available ? null : state.detail,
    intervalMs: state.intervalMs,
    bucketTs: state.bucketTs || null,
    bucketAgeMs: ageMs,
    bucketDurationMs: state.bucketDurationMs || null,
    rows: available ? state.rows : [],
    rowsTruncated: available ? state.rowsTruncated : false,
    lost: state.lost,
    events: state.events,
    helperRssMb: state.rssMb,
    bucketsSeen: state.bucketsSeen,
    restarts: state.restarts,
    unparseableLines: state.unparseableLines,
    exePath: state.exePath,
  };
}

module.exports = {
  start,
  stop,
  getSnapshot,
  drainAccounting,
  // Exported for tests and diagnostics only. `_feed` drives the stdout parser
  // directly so chunk-boundary splitting can be tested without a child process,
  // which is where a line-buffered reader actually goes wrong.
  _resolveExe: resolveExe,
  _candidatePaths: candidatePaths,
  _feed: onStdout,
  _state: state,
  _reset() {
    clearRetry();
    state.phase = 'idle';
    state.child = null;
    state.rows = [];
    state.rowsTruncated = false;
    state.acc = new Map();
    state.accIn = 0;
    state.accOut = 0;
    state.bucketTs = 0;
    state.bucketDurationMs = 0;
    state.lost = 0;
    state.events = 0;
    state.rssMb = 0;
    state.bucketsSeen = 0;
    state.restarts = 0;
    state.unparseableLines = 0;
    state.reason = null;
    state.detail = null;
    state.stderrTail = '';
    state.retryIndex = 0;
    state.partial = '';
  },
};
