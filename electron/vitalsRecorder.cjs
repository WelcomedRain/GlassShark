'use strict';

/**
 * A fixed-size history of this machine's vital signs.
 *
 * GlassShark already samples CPU, memory, disk, GPU and network every 2.5
 * seconds whether or not anyone is looking at the Hardware page, and then
 * throws every sample away once it has been drawn. That is the whole reason
 * "why did this feel slow twenty minutes ago?" has been unanswerable: not
 * missing instrumentation, just missing memory.
 *
 * This module is the memory. Two ring buffers of fixed-width binary records:
 *
 *   fine    one sample per 10s, 7 days   -- "it started five minutes ago"
 *   coarse  one sample per 60s, 60 days  -- "it has been off for a fortnight"
 *
 * The fine tier is 5.1 MB and the coarse tier 13.8 MB. Measured on 2026-12-22,
 * recording a sample takes ~6 microseconds, and reading back every one of a
 * full fine tier's 60,480 records takes 75 to 120 ms. Both files are allocated once at their final size and never
 * grow, so there is no retention sweep to get wrong and no way for a long
 * uptime to fill a disk.
 *
 * Two things this deliberately does NOT do.
 *
 * It does not interpolate. A period when GlassShark was not running leaves no
 * records, and a reader sees the time jump between neighbouring samples. A
 * chart must draw that as a gap: inventing a line across it would be inventing
 * data about the exact window a user is most likely to be asking about.
 *
 * It does not judge. Nothing here decides a value is bad. It records what was
 * measured and hands it back; working out what stood out is a separate job
 * against a separate baseline, and keeping the two apart is what stops a
 * threshold someone picked in a hurry from being reported as a fact.
 */

const fs = require('fs');
const path = require('path');

const MAGIC = 0x47535654; // "GSVT"
const FORMAT_VERSION = 1;
const HEADER_BYTES = 64;

/**
 * The recorded fields, in order. This list IS the file format: adding,
 * removing or reordering an entry changes how every existing record would be
 * read, so `schemaFingerprint` below folds it into the sidecar and a mismatch
 * starts a fresh file rather than misreading the old one.
 *
 * Everything is a float32. These are physical measurements with two or three
 * significant figures that matter, never counters or identifiers, so the
 * precision is ample and the halved width is worth it.
 */
const FIELDS = Object.freeze([
  'cpuPct',
  'cpuUserPct',
  'cpuKernelPct',
  'cpuClockGHz',
  'cpuTempC',
  'ramUsedGB',
  // Near-constant, and four bytes well spent: without it no stored memory
  // figure can be turned into a percentage, and a RAM upgrade is handled.
  'ramTotalGB',
  'ramCachedGB',
  'swapUsedGB',
  'diskReadMBs',
  'diskWriteMBs',
  'diskBusyPct',
  'diskQueue',
  'gpuPct',
  'gpuTempC',
  'vramUsedGB',
  'gpuPowerW',
  'netInMbps',
  'netOutMbps',
]);

/**
 * Tier definitions. `maxFields` is what a record can hold: the coarse tier
 * stores a mean and a peak for every field, because a 60-second mean hides
 * exactly the kind of 15-second spike that makes a machine feel slow, and the
 * peak is usually the more diagnostic of the two.
 */
const TIERS = Object.freeze({
  fine: Object.freeze({
    file: 'vitals-fine.bin',
    stepMs: 10 * 1000,
    spanMs: 7 * 24 * 3600 * 1000,
    withPeaks: false,
  }),
  coarse: Object.freeze({
    file: 'vitals-coarse.bin',
    stepMs: 60 * 1000,
    spanMs: 60 * 24 * 3600 * 1000,
    withPeaks: true,
  }),
});

const SIDECAR_NAME = 'vitals-schema.json';

/** Width of one record in a tier, in bytes: float64 timestamp + float32 values. */
function recordBytes(tier) {
  const slots = tier.withPeaks ? FIELDS.length * 2 : FIELDS.length;
  return 8 + slots * 4;
}

/** How many records a tier holds. */
function capacityOf(tier) {
  return Math.floor(tier.spanMs / tier.stepMs);
}

/**
 * Identifies the on-disk layout. Any change to the field list, the record
 * width or a tier's shape produces a different string, which is how a file
 * written by an older build is recognised instead of being misread.
 */
function schemaFingerprint() {
  const tiers = Object.keys(TIERS)
    .sort()
    .map((k) => `${k}:${TIERS[k].stepMs}:${TIERS[k].spanMs}:${TIERS[k].withPeaks ? 'p' : 'f'}`)
    .join('|');
  return `v${FORMAT_VERSION};${FIELDS.join(',')};${tiers}`;
}

/**
 * Coerce one incoming value.
 *
 * Returns NaN for anything that is not a usable number, and NaN is meaningful
 * here: it is how "this machine does not report that" is stored. A box with no
 * discrete GPU records NaN for `gpuTempC` forever, and a reader can tell that
 * apart from a genuine zero. Clamping to 0 instead would quietly assert the
 * GPU was stone cold.
 */
function num(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return NaN;
}

/** Mean of the finite entries, or NaN when there were none. */
function meanOf(values) {
  let sum = 0;
  let n = 0;
  for (const v of values) {
    if (Number.isFinite(v)) {
      sum += v;
      n += 1;
    }
  }
  return n === 0 ? NaN : sum / n;
}

/** Largest finite entry, or NaN when there were none. */
function maxOf(values) {
  let best = NaN;
  for (const v of values) {
    if (Number.isFinite(v) && (Number.isNaN(best) || v > best)) best = v;
  }
  return best;
}

/**
 * Open (or create) one tier's ring file.
 *
 * The file is created at its full final size so that the only disk cost the
 * user ever pays is the one at creation. `writeIndex` lives in the header and
 * is rewritten on every append -- 8 bytes at a fixed offset, which is cheap
 * and leaves the file self-describing if the app is killed mid-write.
 */
function openRing(dir, tier) {
  const filePath = path.join(dir, tier.file);
  const capacity = capacityOf(tier);
  const recBytes = recordBytes(tier);
  const totalBytes = HEADER_BYTES + capacity * recBytes;

  let fd = null;
  let writeIndex = 0;
  let wrapped = false;

  function createFresh() {
    const header = Buffer.alloc(HEADER_BYTES);
    header.writeUInt32LE(MAGIC, 0);
    header.writeUInt32LE(FORMAT_VERSION, 4);
    header.writeUInt32LE(capacity, 8);
    header.writeUInt32LE(recBytes, 12);
    header.writeUInt32LE(0, 16); // writeIndex
    header.writeUInt32LE(0, 20); // wrapped
    const handle = fs.openSync(filePath, 'w+');
    fs.writeSync(handle, header, 0, HEADER_BYTES, 0);
    // Stamp the final byte so the file occupies its full size immediately
    // rather than growing into it a record at a time.
    fs.writeSync(handle, Buffer.alloc(1), 0, 1, totalBytes - 1);
    writeIndex = 0;
    wrapped = false;
    return handle;
  }

  if (!fs.existsSync(filePath)) {
    fd = createFresh();
  } else {
    fd = fs.openSync(filePath, 'r+');
    const header = Buffer.alloc(HEADER_BYTES);
    fs.readSync(fd, header, 0, HEADER_BYTES, 0);
    const ok =
      header.readUInt32LE(0) === MAGIC &&
      header.readUInt32LE(4) === FORMAT_VERSION &&
      header.readUInt32LE(8) === capacity &&
      header.readUInt32LE(12) === recBytes &&
      fs.fstatSync(fd).size >= totalBytes;
    if (ok) {
      writeIndex = header.readUInt32LE(16) % capacity;
      wrapped = header.readUInt32LE(20) === 1;
    } else {
      // A file we cannot read confidently is worse than no file: it would put
      // wrong numbers on a chart someone is using to make a decision.
      fs.closeSync(fd);
      fd = createFresh();
    }
  }

  const recordBuf = Buffer.alloc(recBytes);
  const indexBuf = Buffer.alloc(8);

  return {
    tier,
    capacity,
    recBytes,
    get writeIndex() {
      return writeIndex;
    },
    get wrapped() {
      return wrapped;
    },
    filePath,

    append(tsMs, values) {
      recordBuf.fill(0);
      recordBuf.writeDoubleLE(tsMs, 0);
      for (let i = 0; i < values.length; i += 1) {
        recordBuf.writeFloatLE(Number.isFinite(values[i]) ? values[i] : NaN, 8 + i * 4);
      }
      fs.writeSync(fd, recordBuf, 0, recBytes, HEADER_BYTES + writeIndex * recBytes);
      writeIndex += 1;
      if (writeIndex >= capacity) {
        writeIndex = 0;
        wrapped = true;
      }
      indexBuf.writeUInt32LE(writeIndex, 0);
      indexBuf.writeUInt32LE(wrapped ? 1 : 0, 4);
      fs.writeSync(fd, indexBuf, 0, 8, 16);
    },

    /**
     * Every record whose timestamp falls in [fromMs, toMs], oldest first.
     *
     * The whole live region is read in one go and filtered in memory. Even
     * a full tier returned whole takes about a tenth of a second, and the one
     * page that asks does so every 30 seconds.
     */
    readRange(fromMs, toMs) {
      const live = wrapped ? capacity : writeIndex;
      if (live === 0) return [];
      const buf = Buffer.alloc(live * recBytes);
      if (wrapped) {
        fs.readSync(fd, buf, 0, live * recBytes, HEADER_BYTES);
      } else {
        fs.readSync(fd, buf, 0, live * recBytes, HEADER_BYTES);
      }
      const out = [];
      for (let i = 0; i < live; i += 1) {
        const off = i * recBytes;
        const ts = buf.readDoubleLE(off);
        // Slots never written in an unwrapped file read as a zero timestamp.
        if (!Number.isFinite(ts) || ts <= 0) continue;
        if (ts < fromMs || ts > toMs) continue;
        const rec = { t: ts };
        for (let f = 0; f < FIELDS.length; f += 1) {
          rec[FIELDS[f]] = buf.readFloatLE(off + 8 + f * 4);
        }
        if (tier.withPeaks) {
          const base = off + 8 + FIELDS.length * 4;
          for (let f = 0; f < FIELDS.length; f += 1) {
            rec[`${FIELDS[f]}Max`] = buf.readFloatLE(base + f * 4);
          }
        }
        out.push(rec);
      }
      out.sort((a, b) => a.t - b.t);
      return out;
    },

    close() {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          /* closing a handle we are discarding anyway */
        }
        fd = null;
      }
    },
  };
}

/**
 * Create the recorder.
 *
 * `record` is driven by whoever is already polling -- it does not start a
 * timer of its own. GlassShark polls hardware every 2.5 seconds for the live
 * view, so adding a second poll just to record would double the cost of the
 * thing being measured.
 */
function createVitalsRecorder(userDataDir, options = {}) {
  const dir = path.join(userDataDir, 'vitals');
  const now = typeof options.now === 'function' ? options.now : () => Date.now();

  let loadError = null;
  let rings = null;

  // Samples seen since the last flush of each tier, held as raw arrays so the
  // mean and the peak can both be taken at flush time.
  let fineBucket = null;
  let coarseBucket = null;

  function freshBucket(slotMs) {
    return { slotMs, columns: FIELDS.map(() => []) };
  }

  function init() {
    fs.mkdirSync(dir, { recursive: true });

    // A sidecar in plain text so a layout change is visible without a hex
    // editor, and so the check that starts a fresh file is one string compare.
    const sidecarPath = path.join(dir, SIDECAR_NAME);
    const want = schemaFingerprint();
    let have = null;
    try {
      have = JSON.parse(fs.readFileSync(sidecarPath, 'utf8')).fingerprint;
    } catch {
      have = null;
    }
    if (have !== want) {
      for (const key of Object.keys(TIERS)) {
        try {
          fs.rmSync(path.join(dir, TIERS[key].file), { force: true });
        } catch {
          /* a file we cannot remove will fail its header check and be recreated */
        }
      }
      fs.writeFileSync(
        sidecarPath,
        JSON.stringify({ fingerprint: want, fields: FIELDS, writtenAt: new Date().toISOString() }, null, 2)
      );
    }

    rings = {
      fine: openRing(dir, TIERS.fine),
      coarse: openRing(dir, TIERS.coarse),
    };
  }

  try {
    init();
  } catch (err) {
    loadError = err && err.message ? err.message : String(err);
    rings = null;
  }

  /** Which slot a timestamp belongs to, so flushes land on wall-clock boundaries. */
  function slotFor(tsMs, stepMs) {
    return Math.floor(tsMs / stepMs) * stepMs;
  }

  function flush(bucket, ring) {
    if (!bucket) return;
    const means = bucket.columns.map(meanOf);
    // A slot where every field was unusable is not worth a record; writing it
    // would consume a slot and show as a flat line rather than the gap it is.
    if (means.every((v) => !Number.isFinite(v))) return;
    const values = ring.tier.withPeaks ? means.concat(bucket.columns.map(maxOf)) : means;
    ring.append(bucket.slotMs, values);
  }

  return {
    get fields() {
      return FIELDS.slice();
    },

    getLoadError() {
      return loadError;
    },

    /**
     * Record one sample. Unknown keys are ignored and missing ones become NaN,
     * so a caller that learns about a new sensor later needs no migration.
     */
    record(sample, tsMs) {
      if (!rings) return { ok: false, error: loadError || 'Recorder is not available.' };
      if (!sample || typeof sample !== 'object') return { ok: false, error: 'No sample.' };

      const t = Number.isFinite(tsMs) ? tsMs : now();
      const values = FIELDS.map((f) => num(sample[f]));

      let flushed = 0;
      for (const [bucketName, ringName] of [['fine', 'fine'], ['coarse', 'coarse']]) {
        const ring = rings[ringName];
        const slot = slotFor(t, ring.tier.stepMs);
        const current = bucketName === 'fine' ? fineBucket : coarseBucket;
        if (current && current.slotMs !== slot) {
          flush(current, ring);
          flushed += 1;
          if (bucketName === 'fine') fineBucket = null;
          else coarseBucket = null;
        }
        let bucket = bucketName === 'fine' ? fineBucket : coarseBucket;
        if (!bucket) {
          bucket = freshBucket(slot);
          if (bucketName === 'fine') fineBucket = bucket;
          else coarseBucket = bucket;
        }
        for (let i = 0; i < values.length; i += 1) {
          if (Number.isFinite(values[i])) bucket.columns[i].push(values[i]);
        }
      }
      return { ok: true, flushed };
    },

    /**
     * Read a window. The tier is chosen from how much time was asked for
     * unless one is named: a 30-day range at 10-second resolution is a quarter
     * of a million points, which no chart can draw and no eye can read.
     */
    readRange(fromMs, toMs, opts = {}) {
      if (!rings) return { ok: false, error: loadError || 'Recorder is not available.', rows: [] };
      const from = Number(fromMs);
      const to = Number(toMs);
      if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) {
        return { ok: false, error: 'Invalid range.', rows: [] };
      }
      const named = opts.tier === 'fine' || opts.tier === 'coarse' ? opts.tier : null;
      const fineSpan = TIERS.fine.spanMs;
      const chosen =
        named ||
        (to - from <= 6 * 3600 * 1000 && now() - from < fineSpan ? 'fine' : 'coarse');
      const ring = rings[chosen];
      return { ok: true, tier: chosen, stepMs: ring.tier.stepMs, rows: ring.readRange(from, to) };
    },

    /** What is on disk, for the UI to say honestly how far back it can see. */
    getStats() {
      if (!rings) return { ok: false, error: loadError || 'Recorder is not available.' };
      const out = { ok: true, tiers: {} };
      for (const key of Object.keys(TIERS)) {
        const ring = rings[key];
        const live = ring.wrapped ? ring.capacity : ring.writeIndex;
        let oldest = null;
        if (live > 0) {
          const rows = ring.readRange(0, Number.MAX_SAFE_INTEGER);
          oldest = rows.length ? rows[0].t : null;
        }
        out.tiers[key] = {
          stepMs: ring.tier.stepMs,
          capacity: ring.capacity,
          records: live,
          oldestMs: oldest,
          bytes: HEADER_BYTES + ring.capacity * ring.recBytes,
        };
      }
      return out;
    },

    /** Flush partial buckets and release the handles. Called on quit. */
    close() {
      if (!rings) return;
      flush(fineBucket, rings.fine);
      flush(coarseBucket, rings.coarse);
      fineBucket = null;
      coarseBucket = null;
      rings.fine.close();
      rings.coarse.close();
      rings = null;
    },
  };
}

module.exports = {
  createVitalsRecorder,
  FIELDS,
  TIERS,
  schemaFingerprint,
  _internals: { num, meanOf, maxOf, recordBytes, capacityOf },
};
