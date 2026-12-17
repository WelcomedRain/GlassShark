'use strict';

/**
 * Why you allowed or blocked something, kept for the day you have forgotten.
 *
 * Keyed by the same trusted app key the rest of the app uses, so a memo is
 * exactly as durable as the Windows Defender Firewall rule it annotates: both
 * are anchored to the executable path. A memo therefore survives an app
 * updating in place, and a versioned install folder (`app-1.2.3`) is already
 * normalized away upstream by getTrustedAppKey, while Temp and Downloads paths
 * stay exact so a memo cannot be inherited by a different binary dropped under
 * a familiar name.
 *
 * Notes are not tied to a GlassShark firewall rule. Most decisions worth
 * recording are not ones GlassShark made: Windows' own firewall prompt is the
 * obvious case, and there is no GlassShark rule to hang a memo on there.
 *
 * Unlike seen-apps this has no TTL. Forgetting the note after six months would
 * defeat the only reason it exists.
 */

const fs = require('fs');
const path = require('path');

const FILE_NAME = 'decision-notes.json';
const SCHEMA_VERSION = 1;

const MAX_NOTES = 5000;
const MAX_TEXT_LENGTH = 2000;
const MAX_FIELD_LENGTH = 320;

const DECISIONS = new Set(['blocked', 'allowed', 'trusted', 'noted']);

function clampText(value, limit) {
  if (typeof value !== 'string') return '';
  // A textarea on Windows submits CRLF. Normalize to \n so a memo read back
  // later is the same text however it was typed, then strip the remaining
  // control characters: the memo is rendered as plain text and a stray NUL or
  // lone CR only corrupts it.
  const cleaned = value
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  return cleaned.slice(0, limit);
}

function normalizeDecision(value) {
  return DECISIONS.has(value) ? value : 'noted';
}

function sanitizeRecord(raw, nowMs) {
  if (!raw || typeof raw !== 'object') return null;
  const text = clampText(raw.text, MAX_TEXT_LENGTH).trim();
  if (!text) return null;
  const createdAt =
    typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : nowMs;
  const updatedAt =
    typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : createdAt;
  return {
    text,
    appName: clampText(raw.appName, MAX_FIELD_LENGTH).trim(),
    path: clampText(raw.path, MAX_FIELD_LENGTH).trim(),
    decision: normalizeDecision(raw.decision),
    createdAt,
    updatedAt,
  };
}

function createDecisionNotesStore(userDataDir) {
  const filePath = path.join(userDataDir, FILE_NAME);
  const tempPath = `${filePath}.tmp`;

  /** Map<trustedAppKey, record> */
  let notes = new Map();
  let loadError = null;

  function ensureDir() {
    try {
      fs.mkdirSync(userDataDir, { recursive: true });
    } catch {
      // writeNow surfaces the real failure
    }
  }

  function load() {
    const nowMs = Date.now();
    try {
      if (!fs.existsSync(filePath)) return;
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      const bag =
        parsed && typeof parsed === 'object' && parsed.notes && typeof parsed.notes === 'object'
          ? parsed.notes
          : null;
      if (!bag) return;
      for (const [key, value] of Object.entries(bag)) {
        if (typeof key !== 'string' || !key) continue;
        const record = sanitizeRecord(value, nowMs);
        if (record) notes.set(key, record);
      }
    } catch (err) {
      // A corrupt file must not look like "you never wrote any notes": keep the
      // reason so the UI can say the memos could not be read, and never
      // overwrite the file we failed to parse until the user writes again.
      loadError = err instanceof Error ? err.message : String(err);
      notes = new Map();
    }
  }

  /** Atomic: user-authored text must not be lost to a half-finished write. */
  function writeNow() {
    ensureDir();
    const payload = {
      version: SCHEMA_VERSION,
      notes: Object.fromEntries(notes.entries()),
    };
    const json = JSON.stringify(payload, null, 2);
    fs.writeFileSync(tempPath, json, 'utf8');
    fs.renameSync(tempPath, filePath);
  }

  function get(key) {
    if (typeof key !== 'string') return null;
    const record = notes.get(key);
    return record ? { ...record } : null;
  }

  function getAll() {
    const out = {};
    for (const [key, record] of notes.entries()) {
      out[key] = { ...record };
    }
    return out;
  }

  /**
   * Write or replace a memo. An empty body removes it, so the user clearing the
   * box means what it looks like it means.
   */
  function set(key, input) {
    if (typeof key !== 'string' || !key.trim()) {
      return { ok: false, error: 'No application was identified for this note.' };
    }
    const trimmedKey = key.trim();
    const text = clampText(input && input.text, MAX_TEXT_LENGTH).trim();

    if (!text) return remove(trimmedKey);

    const existing = notes.get(trimmedKey);
    if (!existing && notes.size >= MAX_NOTES) {
      return {
        ok: false,
        error: `GlassShark keeps at most ${MAX_NOTES} notes. Remove one before adding another.`,
      };
    }

    const nowMs = Date.now();
    const record = {
      text,
      appName: clampText(input && input.appName, MAX_FIELD_LENGTH).trim(),
      path: clampText(input && input.path, MAX_FIELD_LENGTH).trim(),
      decision: normalizeDecision(input && input.decision),
      createdAt: existing ? existing.createdAt : nowMs,
      updatedAt: nowMs,
    };
    const previous = existing ? { ...existing } : null;
    notes.set(trimmedKey, record);
    try {
      writeNow();
    } catch (err) {
      // Put the map back so what is on screen matches what is on disk.
      if (previous) notes.set(trimmedKey, previous);
      else notes.delete(trimmedKey);
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Could not save the note.',
      };
    }
    return { ok: true, note: { ...record } };
  }

  function remove(key) {
    if (typeof key !== 'string' || !notes.has(key)) {
      return { ok: true, note: null };
    }
    const previous = notes.get(key);
    notes.delete(key);
    try {
      writeNow();
    } catch (err) {
      notes.set(key, previous);
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Could not remove the note.',
      };
    }
    return { ok: true, note: null };
  }

  load();

  return {
    get,
    getAll,
    set,
    remove,
    getSize: () => notes.size,
    getLoadError: () => loadError,
    filePath,
  };
}

module.exports = {
  createDecisionNotesStore,
  MAX_NOTES,
  MAX_TEXT_LENGTH,
  _clampText: clampText,
  _sanitizeRecord: sanitizeRecord,
};
