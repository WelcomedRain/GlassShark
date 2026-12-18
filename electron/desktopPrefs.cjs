'use strict';

/**
 * Preferences the main process has to know before the renderer is reachable.
 *
 * Most GlassShark settings live in the renderer, which is right: they only
 * affect what the renderer draws. These do not. `closeAction` is read inside
 * the window's `close` handler, which can fire while the renderer is busy,
 * unresponsive, or already tearing down, so main owns it outright.
 *
 * Deliberately small and strict. Every value is validated on read, so a
 * hand-edited or truncated file degrades to the defaults rather than putting
 * the window into a state the user cannot get out of.
 */

const fs = require('fs');
const path = require('path');

const FILE_NAME = 'desktop-prefs.json';
const SCHEMA_VERSION = 1;

/**
 * What the window's X button does.
 *
 * 'tray'    -- hide the window and drop the taskbar button. GlassShark keeps
 *              monitoring; reopening comes from the tray icon.
 * 'taskbar' -- minimise instead, keeping the taskbar button alive.
 *
 * 'taskbar' exists because of elevation, and it is the default for the same
 * reason. With no window, a click on the pinned taskbar button has nothing to
 * activate, so Windows runs the shortcut's target instead -- and since
 * GlassShark is manifested `highestAvailable`, that means a UAC prompt and a
 * relaunch every single time. Keeping the window alive keeps the button bound to
 * it, so the click activates rather than launches.
 *
 * 'tray' was the default through 1.0.41 and was wrong: it made the pinned icon
 * appear to open a second copy of the app, which is the single most confusing
 * thing GlassShark did. Anyone who genuinely wants the taskbar button gone can
 * still choose it, and the tray icon is present either way.
 */
const CLOSE_ACTIONS = new Set(['tray', 'taskbar']);

const DEFAULTS = Object.freeze({
  closeAction: 'taskbar',
});

/**
 * Validate `raw` into a complete preferences object.
 *
 * `base` is what an unreadable or unrecognised value falls back to. On load
 * that is the factory defaults; on a `set` it is the preferences already in
 * force, so one bad value in a patch cannot quietly reset the rest.
 */
function coerce(raw, base = DEFAULTS) {
  const out = { ...DEFAULTS, ...base };
  if (!raw || typeof raw !== 'object') return out;
  const source = raw.prefs && typeof raw.prefs === 'object' ? raw.prefs : raw;
  if (typeof source.closeAction === 'string' && CLOSE_ACTIONS.has(source.closeAction)) {
    out.closeAction = source.closeAction;
  }
  return out;
}

function createDesktopPrefs(userDataDir) {
  const filePath = path.join(userDataDir, FILE_NAME);
  let prefs = { ...DEFAULTS };
  let loadError = null;

  try {
    if (fs.existsSync(filePath)) {
      prefs = coerce(JSON.parse(fs.readFileSync(filePath, 'utf8')));
    }
  } catch (err) {
    // Report it rather than looking like a fresh install: a corrupt file that
    // silently resets preferences is worse than one that says it is corrupt.
    loadError = err instanceof Error ? err.message : 'Could not read desktop preferences.';
    prefs = { ...DEFAULTS };
  }

  function persist() {
    const tmp = `${filePath}.tmp`;
    const payload = JSON.stringify({ version: SCHEMA_VERSION, prefs }, null, 2);
    fs.writeFileSync(tmp, payload, 'utf8');
    fs.renameSync(tmp, filePath);
  }

  return {
    getAll() {
      return { ...prefs };
    },
    get(key) {
      return prefs[key];
    },
    getLoadError() {
      return loadError;
    },
    /** Returns the preferences as they stand afterwards, written or not. */
    set(patch) {
      const next = coerce(patch && typeof patch === 'object' ? patch : {}, prefs);
      const previous = prefs;
      prefs = next;
      try {
        persist();
      } catch (err) {
        // Roll back so what is in memory matches what is on disk.
        prefs = previous;
        return {
          ok: false,
          prefs: { ...prefs },
          error: err instanceof Error ? err.message : 'Could not save desktop preferences.',
        };
      }
      return { ok: true, prefs: { ...prefs } };
    },
    filePath,
  };
}

module.exports = {
  createDesktopPrefs,
  DEFAULTS,
  CLOSE_ACTIONS,
  FILE_NAME,
  _coerce: coerce,
};
