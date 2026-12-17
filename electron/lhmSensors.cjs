/**
 * Board and CPU sensors, read from LibreHardwareMonitor if the user runs it.
 *
 * Windows has no API for CPU package temperature, VRM or chipset temperature,
 * or fan speeds. Those live on the Super I/O chip and in model-specific MSRs,
 * which user mode cannot touch -- every tool that shows them (MSI Center, NZXT
 * CAM, HWiNFO, CPU-Z) ships its own kernel driver to get there. GlassShark
 * ships none and never will: a network monitor is not worth a ring-0 driver,
 * and the WinRing0-class drivers those tools install are exactly what
 * Microsoft's vulnerable-driver blocklist is removing.
 *
 * LibreHardwareMonitor is the way out. It is open source, it moved to PawnIO in
 * 0.9.6 (sandboxed bytecode modules inside a Microsoft-signed driver, rather
 * than raw MSR and port access), and it publishes everything it reads over a
 * local HTTP server. So the driver burden sits entirely with an app the user
 * chose to install, and GlassShark just reads JSON over loopback.
 *
 * This is strictly optional. If LibreHardwareMonitor is not running, every
 * figure here is null and the page omits those readings. GlassShark must never
 * need a second app to be up.
 *
 * Note for anyone extending this: LibreHardwareMonitor 0.9.6 has NO WMI
 * provider. Earlier versions did, and much of the advice on the internet still
 * says `root\LibreHardwareMonitor`; that namespace does not exist any more. The
 * HTTP server is the interface, and it is off by default (Options -> Remote Web
 * Server -> Run).
 */

'use strict';

const http = require('http');

const DEFAULT_PORT = 8085;

/** Loopback only, and by address: the user's hosts file does not get a vote. */
const HOST = '127.0.0.1';

const REQUEST_TIMEOUT_MS = 2000;

/** How often to re-read when it is answering, and when it is not. */
const POLL_MS = 2500;
const RETRY_MS = 30000;

/** Beyond this a reading is stale and reported as null rather than frozen. */
const MAX_READING_AGE_MS = 15000;

/** A sanity bound; the real tree is ~420 sensors and ~128 KB. */
const MAX_BODY_BYTES = 8 << 20;

/**
 * Intel publishes a "Distance to TjMax" sensor per core. It is typed
 * Temperature and reported in degrees Celsius, but it is thermal HEADROOM, not
 * temperature -- a core at 35 C with a 100 C limit reports 65. Matched naively
 * it looks like a second, hotter set of core temperatures.
 */
const NOT_A_TEMPERATURE = /tjmax|distance to/i;

/** Thresholds the drive declares, not readings. */
const DRIVE_THRESHOLD = /^(warning|critical)\s+temperature$/i;

const state = {
  phase: 'idle', // idle | running | unavailable | stopped
  reason: null,
  port: DEFAULT_PORT,
  timer: null,
  inFlight: false,
  systemDriveModel: null,
  readings: null,
  updatedAt: 0,
  sensorCount: 0,
  polls: 0,
  failures: 0,
};

/**
 * "44.0 °C" -> 44. LibreHardwareMonitor formats with the current culture, so a
 * machine set to a comma-decimal locale writes "44,0 °C"; the comma is only
 * treated as a decimal point when there is no dot to contradict it.
 */
function parseValue(raw) {
  if (typeof raw !== 'string') return null;
  let token = raw.trim().split(/\s+/)[0] || '';
  if (token.includes(',') && !token.includes('.')) token = token.replace(',', '.');
  const n = Number.parseFloat(token);
  return Number.isFinite(n) ? n : null;
}

function normalizeModel(s) {
  return String(s || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * Flatten the sensor tree.
 *
 * Shape is Sensor -> computer -> hardware -> group -> sensor, and sometimes a
 * level deeper (motherboard -> Super I/O chip -> group -> sensor). Only leaves
 * carry SensorId, which is the stable identifier -- display text shifts between
 * board revisions and locales, so nothing here keys off the tree position.
 * `hardware` is the node directly under the computer, which is what names the
 * drive, the CPU or the GPU.
 */
function flatten(root) {
  const out = [];
  const visit = (node, depth, hardware) => {
    if (!node || typeof node !== 'object') return;
    const kids = Array.isArray(node.Children) ? node.Children : [];
    if (typeof node.SensorId === 'string' && node.SensorId) {
      out.push({
        id: node.SensorId,
        type: String(node.Type || ''),
        name: String(node.Text || ''),
        hardware,
        value: parseValue(node.Value),
      });
      return;
    }
    // depth 0 is the "Sensor" root, depth 1 the computer, depth 2 the hardware.
    const nextHardware = depth === 2 ? String(node.Text || '') : hardware;
    for (const kid of kids) visit(kid, depth + 1, nextHardware);
  };
  visit(root, 0, '');
  return out;
}

const isCpu = (s) => /^\/(intelcpu|amdcpu)\//.test(s.id);
const isGpu = (s) => /^\/gpu-/.test(s.id);
const isSuperIo = (s) => /^\/lpc\//.test(s.id);
const isStorage = (s) => /^\/(nvme|ssd|hdd|storage)\//.test(s.id);

/** First sensor whose name matches, in the order the patterns are given. */
function pickByName(list, patterns) {
  for (const pattern of patterns) {
    const hit = list.find((s) => pattern.test(s.name));
    if (hit && hit.value !== null) return hit.value;
  }
  return null;
}

function extract(sensors) {
  const temps = sensors.filter((s) => s.type === 'Temperature' && !NOT_A_TEMPERATURE.test(s.name));

  /**
   * Intel calls it "CPU Package"; AMD calls it "Core (Tctl/Tdie)". The averages
   * are the fallback for a chip that publishes neither, and are a fair stand-in
   * -- unlike Core Max, which is last because it tracks whichever single core
   * spiked and reads alarmingly high at idle.
   */
  const cpuPackageTempC = pickByName(temps.filter(isCpu), [
    /^CPU Package$/i,
    /^Core \(Tctl\/Tdie\)$/i,
    /^Core \(Tctl\)$/i,
    /^Core Average$/i,
    /^CPU Cores?$/i,
    /^Core Max$/i,
  ]);

  const gpuHotSpotTempC = pickByName(temps.filter(isGpu), [/^GPU Hot ?Spot$/i, /hot ?spot/i]);

  const board = temps.filter(isSuperIo);
  const vrmTempC = pickByName(board, [/^VRM MOS$/i, /\bVRM\b/i]);
  const pchTempC = pickByName(board, [/^PCH$/i, /\bchipset\b/i]);

  const cpuPackageW = pickByName(
    sensors.filter((s) => s.type === 'Power' && isCpu(s)),
    [/^CPU Package$/i, /^Package$/i]
  );

  /**
   * The drive behind the system volume, matched on the model string Windows
   * reports for it. Every other drive is left unread: six drive temperatures is
   * a sensor dump, not a network monitor.
   */
  let systemDriveTempC = null;
  let systemDriveName = null;
  if (state.systemDriveModel) {
    const want = normalizeModel(state.systemDriveModel);
    const mine = temps.filter(
      (s) => isStorage(s) && normalizeModel(s.hardware) === want && !DRIVE_THRESHOLD.test(s.name)
    );
    if (mine.length > 0) {
      systemDriveName = mine[0].hardware;
      systemDriveTempC = pickByName(mine, [/^Composite Temperature$/i, /^Temperature$/i, /./]);
    }
  }

  return {
    cpuPackageTempC,
    gpuHotSpotTempC,
    vrmTempC,
    pchTempC,
    cpuPackageW,
    systemDriveTempC,
    systemDriveName,
  };
}

function fetchOnce() {
  return new Promise((resolve) => {
    let settled = false;
    const done = (err, body) => {
      if (settled) return;
      settled = true;
      resolve({ err, body });
    };

    let req;
    try {
      req = http.get(
        { host: HOST, port: state.port, path: '/data.json', timeout: REQUEST_TIMEOUT_MS },
        (res) => {
          if (res.statusCode !== 200) {
            res.resume();
            // 401 means the user turned on the web server's authentication.
            done(res.statusCode === 401 ? 'auth_required' : `http_${res.statusCode}`);
            return;
          }
          let body = '';
          let size = 0;
          res.setEncoding('utf8');
          res.on('data', (chunk) => {
            size += chunk.length;
            if (size > MAX_BODY_BYTES) {
              req.destroy();
              done('response_too_large');
              return;
            }
            body += chunk;
          });
          res.on('end', () => done(null, body));
          res.on('error', () => done('read_failed'));
        }
      );
    } catch {
      done('request_failed');
      return;
    }

    req.on('timeout', () => {
      req.destroy();
      done('timeout');
    });
    req.on('error', (err) => {
      // ECONNREFUSED is the ordinary case: LibreHardwareMonitor is not running,
      // or its web server is switched off. Not an error worth surfacing.
      done(err && err.code === 'ECONNREFUSED' ? 'not_running' : 'request_failed');
    });
  });
}

async function poll() {
  if (state.inFlight || state.phase === 'stopped') return;
  state.inFlight = true;
  try {
    state.polls += 1;
    const { err, body } = await fetchOnce();
    if (state.phase === 'stopped') return;

    if (err) {
      state.failures += 1;
      state.phase = 'unavailable';
      state.reason = err;
      state.readings = null;
      return;
    }

    let tree;
    try {
      tree = JSON.parse(body);
    } catch {
      state.failures += 1;
      state.phase = 'unavailable';
      state.reason = 'unparseable';
      state.readings = null;
      return;
    }

    const sensors = flatten(tree);
    state.sensorCount = sensors.length;
    state.readings = extract(sensors);
    state.updatedAt = Date.now();
    state.phase = 'running';
    state.reason = null;
  } finally {
    state.inFlight = false;
    schedule();
  }
}

function schedule() {
  if (state.phase === 'stopped') return;
  if (state.timer) clearTimeout(state.timer);
  // A slow retry while it is absent: most machines will never run
  // LibreHardwareMonitor, and a refused connection every 2.5 seconds forever is
  // rude. A fast poll once it answers, to stay in step with the hardware page.
  const wait = state.phase === 'running' ? POLL_MS : RETRY_MS;
  state.timer = setTimeout(poll, wait);
  if (state.timer.unref) state.timer.unref();
}

/**
 * Begin reading. Idempotent, and safe to call when LibreHardwareMonitor is not
 * installed -- that settles into `unavailable` and retries slowly, so it costs
 * one refused loopback connection every 30 seconds and nothing else.
 */
function start(options) {
  if (options && Number.isFinite(Number(options.port))) {
    state.port = Math.min(65535, Math.max(1, Number(options.port)));
  }
  if (state.phase === 'stopped') state.phase = 'idle';
  if (state.timer || state.inFlight) return;
  poll();
}

function stop() {
  state.phase = 'stopped';
  if (state.timer) {
    clearTimeout(state.timer);
    state.timer = null;
  }
  state.readings = null;
}

/**
 * Tell the reader which drive backs the system volume, so its temperature can
 * be picked out of the several a machine reports. Looking this up costs a
 * PowerShell round trip, so the bridge does it once and hands the answer over.
 */
function setSystemDriveModel(model) {
  const next = typeof model === 'string' && model.trim() ? model.trim() : null;
  if (next === state.systemDriveModel) return;
  state.systemDriveModel = next;
}

const NO_READINGS = {
  cpuPackageTempC: null,
  gpuHotSpotTempC: null,
  vrmTempC: null,
  pchTempC: null,
  cpuPackageW: null,
  systemDriveTempC: null,
  systemDriveName: null,
};

/**
 * The latest readings, or nulls.
 *
 * A reading older than MAX_READING_AGE_MS is dropped rather than repeated: if
 * LibreHardwareMonitor is closed mid-session, the page must stop showing its
 * last temperature, not keep it on screen looking live.
 */
function getSnapshot() {
  const fresh =
    state.readings !== null && Date.now() - state.updatedAt <= MAX_READING_AGE_MS;
  return {
    available: fresh,
    phase: state.phase,
    reason: fresh ? null : state.reason || 'no_reading',
    source: 'librehardwaremonitor',
    sensorCount: state.sensorCount,
    systemDriveModel: state.systemDriveModel,
    polls: state.polls,
    failures: state.failures,
    ...(fresh ? state.readings : NO_READINGS),
  };
}

/** Test seam. */
function _reset() {
  stop();
  state.phase = 'idle';
  state.reason = null;
  state.port = DEFAULT_PORT;
  state.systemDriveModel = null;
  state.readings = null;
  state.updatedAt = 0;
  state.sensorCount = 0;
  state.polls = 0;
  state.failures = 0;
}

module.exports = {
  start,
  stop,
  getSnapshot,
  setSystemDriveModel,
  // Exported for the tests.
  _reset,
  _flatten: flatten,
  _extract: extract,
  _parseValue: parseValue,
  _state: state,
  DEFAULT_PORT,
};
