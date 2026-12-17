'use strict';

/**
 * Shortcut audit and repair.
 *
 * Why this exists: GlassShark is manifested `highestAvailable`, so Windows
 * elevates it on every launch. That makes a stale shortcut unusually painful.
 * A normal app with a shortcut pointing at an old build relaunches in under a
 * second and nobody notices; GlassShark throws a UAC prompt and then starts a
 * genuinely different, older executable.
 *
 * It bites hardest with close-to-tray. While a window exists, Windows binds the
 * pinned taskbar button to that window by AppUserModelID and a click activates
 * it, shortcut target ignored. Once the window is hidden there is nothing to
 * activate, so Windows falls back to the only other thing a shortcut can do and
 * runs its target -- which may be an executable that is no longer the installed
 * one. The symptom reads as "the app opened a second instance", and the cause
 * is a file on disk pointing at the wrong place.
 *
 * So: find every shortcut that launches GlassShark, say which ones point
 * somewhere other than the running executable, and offer to retarget them.
 *
 * Only shortcuts whose target is named GlassShark.exe are considered. A
 * shortcut to anything else is somebody else's, and is never read as ours
 * however it is named.
 */

const path = require('path');
const fs = require('fs');

const APP_EXE_NAME = 'glassshark.exe';
const APP_USER_MODEL_ID = 'com.glassshark.monitor';

/**
 * Where Windows keeps the shortcuts a user can launch GlassShark from.
 * `pinned` is the Quick Launch folder the taskbar pin lives in -- the name is a
 * leftover from Internet Explorer and has nothing to do with the browser.
 */
function shortcutLocations(env = process.env, desktopDir = null) {
  const appData = env.APPDATA || '';
  const userProfile = env.USERPROFILE || '';
  const locations = [];

  const desktop = desktopDir || (userProfile ? path.join(userProfile, 'Desktop') : '');
  if (desktop) {
    locations.push({ id: 'desktop', label: 'Desktop', dir: desktop });
  }
  if (appData) {
    locations.push({
      id: 'start-menu',
      label: 'Start menu',
      dir: path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    });
    locations.push({
      id: 'pinned',
      label: 'Taskbar pin',
      dir: path.join(
        appData,
        'Microsoft',
        'Internet Explorer',
        'Quick Launch',
        'User Pinned',
        'TaskBar'
      ),
    });
    locations.push({
      id: 'startup',
      label: 'Startup folder',
      dir: path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup'),
    });
  }
  return locations;
}

/** Case-insensitive, separator-normalised comparison key for a Windows path. */
function pathKey(value) {
  if (typeof value !== 'string' || !value.trim()) return '';
  return path.win32.normalize(value.trim()).replace(/[\\/]+$/, '').toLowerCase();
}

function isOurExe(target) {
  if (typeof target !== 'string' || !target.trim()) return false;
  return path.win32.basename(target.trim()).toLowerCase() === APP_EXE_NAME;
}

/**
 * Default readers. Injected in tests so the suite never needs real .lnk files
 * or a live Windows shell.
 */
function defaultListDir(dir) {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.lnk'))
      .map((entry) => entry.name);
  } catch {
    // A missing folder is the normal case for Startup and for a machine with
    // nothing pinned. Not an error worth surfacing.
    return [];
  }
}

/**
 * Collect every GlassShark shortcut and judge whether it points at `execPath`.
 *
 * `readShortcut` must return `{ target }` or throw. On Windows that is
 * Electron's `shell.readShortcutLink`.
 */
function scan(options) {
  const {
    execPath,
    readShortcut,
    listDir = defaultListDir,
    env = process.env,
    desktopDir = null,
  } = options || {};

  if (typeof readShortcut !== 'function') {
    throw new Error('scan() needs a readShortcut function.');
  }

  const wantKey = pathKey(execPath);
  const shortcuts = [];

  for (const location of shortcutLocations(env, desktopDir)) {
    for (const name of listDir(location.dir)) {
      const fullPath = path.join(location.dir, name);
      let link = null;
      try {
        link = readShortcut(fullPath);
      } catch {
        // An unreadable .lnk is not ours to diagnose. Skip it rather than
        // reporting a shortcut we know nothing about.
        continue;
      }
      const target = link && typeof link.target === 'string' ? link.target : '';
      if (!isOurExe(target)) continue;

      const targetKey = pathKey(target);
      let targetExists = false;
      try {
        targetExists = fs.existsSync(target);
      } catch {
        targetExists = false;
      }

      shortcuts.push({
        path: fullPath,
        location: location.id,
        locationLabel: location.label,
        name,
        target,
        targetExists,
        // A shortcut is only "stale" when we know what it should point at.
        // With no execPath to compare against, report it and judge nothing.
        stale: wantKey ? targetKey !== wantKey : false,
      });
    }
  }

  const stale = shortcuts.filter((s) => s.stale);
  return {
    supported: process.platform === 'win32',
    executablePath: execPath || null,
    shortcuts,
    staleCount: stale.length,
    // Worth saying separately: a shortcut whose target is gone cannot launch
    // anything at all, which reads to the user as the app being broken.
    brokenCount: stale.filter((s) => !s.targetExists).length,
  };
}

/**
 * Retarget every stale shortcut at `execPath`.
 *
 * Uses the 'update' operation so the rest of each .lnk -- its name, its window
 * style, whatever the user set -- survives. Each shortcut is repaired
 * independently: one failure does not abandon the others.
 */
function repair(options) {
  const {
    execPath,
    readShortcut,
    writeShortcut,
    iconPath = null,
    listDir = defaultListDir,
    env = process.env,
    desktopDir = null,
  } = options || {};

  if (typeof writeShortcut !== 'function') {
    throw new Error('repair() needs a writeShortcut function.');
  }
  if (!pathKey(execPath)) {
    return { ok: false, repaired: 0, failed: 0, results: [], error: 'No executable path to point shortcuts at.' };
  }

  const found = scan({ execPath, readShortcut, listDir, env, desktopDir });
  const results = [];
  let repaired = 0;
  let failed = 0;

  for (const shortcut of found.shortcuts) {
    if (!shortcut.stale) continue;
    try {
      const wrote = writeShortcut(shortcut.path, 'update', {
        target: execPath,
        cwd: path.win32.dirname(execPath),
        icon: iconPath || execPath,
        iconIndex: 0,
        appUserModelId: APP_USER_MODEL_ID,
      });
      if (wrote) {
        repaired += 1;
        results.push({ path: shortcut.path, location: shortcut.location, ok: true });
      } else {
        failed += 1;
        results.push({
          path: shortcut.path,
          location: shortcut.location,
          ok: false,
          error: 'Windows declined to update the shortcut.',
        });
      }
    } catch (err) {
      failed += 1;
      results.push({
        path: shortcut.path,
        location: shortcut.location,
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to update the shortcut.',
      });
    }
  }

  return {
    ok: failed === 0,
    repaired,
    failed,
    results,
    // The taskbar keeps its own cached copy of a pinned shortcut, so a repaired
    // pin may not take effect until Explorer restarts or the user signs out.
    // Say so rather than claiming a fix the user cannot yet see.
    pinnedNeedsRestart: results.some((r) => r.ok && r.location === 'pinned'),
  };
}

module.exports = {
  scan,
  repair,
  shortcutLocations,
  APP_EXE_NAME,
  APP_USER_MODEL_ID,
  _pathKey: pathKey,
  _isOurExe: isOurExe,
};
