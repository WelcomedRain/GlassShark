'use strict';

const fs = require('fs');
const path = require('path');

const MAX_SEEN_ENTRIES = 10000;
const TTL_MS = 180 * 24 * 60 * 60 * 1000; // 180 days
const ADD_FLUSH_DELAY_MS = 2000; // 2s debounce when a new key is added
const REFRESH_FLUSH_DELAY_MS = 60000; // 60s debounce when only refreshing existing keys

function createSeenAppsStore(userDataDir) {
  const filePath = path.join(userDataDir, 'seen-apps.json');

  // Map<string, number> : normalized app key -> lastSeenMs
  let entries = new Map();
  let addTimer = null;
  let refreshTimer = null;
  let dirty = false;

  function ensureDir() {
    try {
      fs.mkdirSync(userDataDir, { recursive: true });
    } catch {
      // ignore
    }
  }

  function prune(nowMs = Date.now()) {
    const cutoff = nowMs - TTL_MS;
    let changed = false;

    for (const [k, ts] of entries.entries()) {
      if (typeof ts !== 'number' || !Number.isFinite(ts) || ts < cutoff) {
        entries.delete(k);
        changed = true;
      }
    }

    if (entries.size > MAX_SEEN_ENTRIES) {
      // Evict least-recently-seen entries first
      const sorted = Array.from(entries.entries()).sort((a, b) => a[1] - b[1]);
      const toRemove = entries.size - MAX_SEEN_ENTRIES;
      for (let i = 0; i < toRemove; i++) {
        entries.delete(sorted[i][0]);
      }
      changed = true;
    }

    return changed;
  }

  function writeNow(nowMs = Date.now()) {
    if (addTimer) {
      clearTimeout(addTimer);
      addTimer = null;
    }
    if (refreshTimer) {
      clearTimeout(refreshTimer);
      refreshTimer = null;
    }
    prune(nowMs);
    ensureDir();
    try {
      const obj = Object.create(null);
      for (const [k, ts] of entries.entries()) {
        obj[k] = ts;
      }
      const tmp = `${filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(obj), 'utf8');
      fs.renameSync(tmp, filePath);
      dirty = false;
    } catch {
      // ignore transient write errors
    }
  }

  function scheduleAddFlush() {
    if (addTimer) return;
    addTimer = setTimeout(() => {
      addTimer = null;
      writeNow();
    }, ADD_FLUSH_DELAY_MS);
  }

  function scheduleRefreshFlush() {
    if (addTimer || refreshTimer) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      if (dirty) writeNow();
    }, REFRESH_FLUSH_DELAY_MS);
  }

  function load(nowMs = Date.now()) {
    entries = new Map();
    try {
      if (fs.existsSync(filePath)) {
        const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
          for (const [k, v] of Object.entries(raw)) {
            if (typeof k === 'string' && k && typeof v === 'number' && Number.isFinite(v)) {
              entries.set(k, v);
            }
          }
        }
      }
    } catch {
      entries = new Map();
    }
    if (prune(nowMs)) {
      writeNow(nowMs);
    }
  }

  /**
   * Merge a list of seen keys with max(lastSeenMs) semantics.
   * Safe across multiple renderer windows (main + floating Focus widgets).
   * Returns { added: string[], size: number }.
   */
  function touch(keys, nowMs = Date.now(), { immediateFlush = false } = {}) {
    if (!Array.isArray(keys) || keys.length === 0) {
      return { added: [], size: entries.size };
    }
    const ts = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now();
    const added = [];
    let refreshed = false;

    for (const rawKey of keys) {
      if (typeof rawKey !== 'string') continue;
      const k = rawKey.trim();
      if (!k) continue;
      const prev = entries.get(k);
      if (prev === undefined) {
        entries.set(k, ts);
        added.push(k);
      } else if (ts > prev) {
        entries.set(k, ts);
        refreshed = true;
      }
    }

    if (added.length > 0 || refreshed) {
      dirty = true;
      if (immediateFlush) {
        writeNow(ts);
      } else if (added.length > 0) {
        scheduleAddFlush();
      } else {
        scheduleRefreshFlush();
      }
    }

    return { added, size: entries.size };
  }

  function getAllKeys() {
    return Array.from(entries.keys());
  }

  function flush() {
    if (dirty || addTimer || refreshTimer) {
      writeNow();
    }
  }

  load();

  return {
    touch,
    getAllKeys,
    flush,
    getSize: () => entries.size,
  };
}

module.exports = {
  createSeenAppsStore,
  MAX_SEEN_ENTRIES,
  TTL_MS,
};
