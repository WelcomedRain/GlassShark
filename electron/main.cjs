'use strict';

const { app, BrowserWindow, Menu, Notification, Tray, ipcMain, nativeImage, safeStorage, screen, shell } = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const bridge = require('./windowsBridge.cjs');
const speedTest = require('./speedTest.cjs');
const { createUpdater } = require('./updater.cjs');
const { createEeroClient } = require('./eeroClient.cjs');
const { createAiAnalyst } = require('./aiAnalyst.cjs');
const { createHistoryStore } = require('./historyStore.cjs');
const { createSeenAppsStore } = require('./seenAppsStore.cjs');
const startupTask = require('./startupTask.cjs');
const { createDecisionNotesStore } = require('./decisionNotesStore.cjs');
const { createDesktopPrefs, DEFAULTS: DESKTOP_PREF_DEFAULTS } = require('./desktopPrefs.cjs');
const { createVitalsRecorder } = require('./vitalsRecorder.cjs');
const shortcutAudit = require('./shortcutAudit.cjs');
const { geoIpResolver } = require('./geoIp.cjs');

if (process.platform === 'win32') {
  app.setAppUserModelId('com.glassshark.monitor');
}

const IS_DEV = Boolean(process.env.GLASSSHARK_DEV_URL);
const DEV_URL = process.env.GLASSSHARK_DEV_URL || 'http://127.0.0.1:3000';
const ICON_ICO_PATH = path.join(__dirname, '..', 'build', 'icon.ico');
const ICON_PNG_PATH = path.join(__dirname, '..', 'build', 'icon.png');
const TRAY_ICON_PATH = path.join(__dirname, '..', 'build', 'tray-icon.png');

const MIN_WIN_WIDTH = 420;
const MIN_WIN_HEIGHT = 260;
const MIN_COMPACT_WIDTH = 520;
const MIN_COMPACT_HEIGHT = 96;
const TASKBAR_SNAP_PX = 14;
const VALID_FOCUS_TABS = new Set(['graph', 'map', 'devices', 'speed', 'usage', 'hardware']);
const DEFAULT_MODE_BOUNDS = {
  expanded: { width: 1360, height: 860 },
  focus: { width: 980, height: 340 },
  dashboard: { width: 1520, height: 920 },
  compact: { width: 880, height: 108 },
};
const DEFAULT_FOCUS_VIEW_BOUNDS = {
  graph: { width: 980, height: 340 },
  map: { width: 860, height: 520 },
  devices: { width: 780, height: 560 },
  speed: { width: 580, height: 560 },
  usage: { width: 660, height: 480 },
  hardware: { width: 640, height: 520 },
};

let mainWindow = null;
const floatingFocusWindows = new Map();
let tray = null;
let baseTrayIcon = null;
let lastBadgeState = { count: 0, isSnoozed: false };
let isQuitting = false;
let shownTrayBalloon = false;
let updater = null;
let eeroClient = null;
let aiAnalyst = null;
let historyStore = null;
let seenAppsStore = null;
let decisionNotesStore = null;
let desktopPrefs = null;
let vitalsRecorder = null;
const toastDedupeMap = new Map(); // key -> timestampMs
const fileSha256Cache = new Map(); // "lowerPath|mtimeMs|size" -> hex sha256
let currentViewMode = 'expanded';
let currentFocusTab = 'graph';
let currentDashboardId = 'default';

function sanitizeDashboardId(raw) {
  if (typeof raw !== 'string') return 'default';
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40);
  return cleaned || 'default';
}
let isApplyingBounds = false;
let modeBoundsStore = null;
let updateCheckStartupTimer = null;
let updateCheckIntervalTimer = null;
let updateCheckInFlight = false;
let updateInstallInFlight = false;
let attemptedAutoInstallVersion = null;

function loadNativeImageFromCandidates(candidates, resizeSize) {
  for (const filePath of candidates) {
    try {
      if (!fs.existsSync(filePath)) continue;
      // Loading via Buffer guarantees crisp icons even when packed inside app.asar on Windows 11
      const buf = fs.readFileSync(filePath);
      let img = nativeImage.createFromBuffer(buf);
      if (img && !img.isEmpty()) {
        if (resizeSize) {
          img = img.resize({ width: resizeSize, height: resizeSize, quality: 'best' });
        }
        return img;
      }
    } catch {
      // Try next candidate
    }
  }
  return nativeImage.createEmpty();
}

function getBoundsStorePath() {
  return path.join(app.getPath('userData'), 'window-bounds.json');
}

function isValidBoundsObj(b, minHeight = MIN_WIN_HEIGHT, minWidth = MIN_WIN_WIDTH) {
  return Boolean(
    b &&
      typeof b === 'object' &&
      typeof b.width === 'number' &&
      typeof b.height === 'number' &&
      Number.isFinite(b.width) &&
      Number.isFinite(b.height) &&
      b.width >= minWidth &&
      b.height >= minHeight
  );
}

function normalizeBoundsEntry(b, fallback, minHeight = MIN_WIN_HEIGHT, minWidth = MIN_WIN_WIDTH) {
  if (!isValidBoundsObj(b, minHeight, minWidth)) return { ...fallback };
  const out = {
    width: Math.round(b.width),
    height: Math.round(b.height),
  };
  if (typeof b.x === 'number' && Number.isFinite(b.x)) out.x = Math.round(b.x);
  if (typeof b.y === 'number' && Number.isFinite(b.y)) out.y = Math.round(b.y);
  return out;
}

function buildDefaultFocusViews(legacyFocus) {
  const out = {};
  for (const tab of VALID_FOCUS_TABS) {
    out[tab] =
      tab === 'graph' && isValidBoundsObj(legacyFocus)
        ? normalizeBoundsEntry(legacyFocus, DEFAULT_FOCUS_VIEW_BOUNDS.graph)
        : { ...DEFAULT_FOCUS_VIEW_BOUNDS[tab] };
  }
  return out;
}

function loadModeBoundsStore() {
  if (modeBoundsStore) return modeBoundsStore;
  const fallback = {
    activeMode: 'expanded',
    activeFocusTab: 'graph',
    activeDashboardId: 'default',
    expanded: { ...DEFAULT_MODE_BOUNDS.expanded },
    focus: { ...DEFAULT_MODE_BOUNDS.focus },
    dashboard: { ...DEFAULT_MODE_BOUNDS.dashboard },
    compact: { ...DEFAULT_MODE_BOUNDS.compact },
    focusViews: buildDefaultFocusViews(null),
    dashboardViews: { default: { ...DEFAULT_MODE_BOUNDS.dashboard } },
  };
  try {
    const raw = fs.readFileSync(getBoundsStorePath(), 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      // Migrate legacy single-bounds format cleanly into expanded mode
      if (isValidBoundsObj(parsed) && !parsed.expanded && !parsed.focus) {
        modeBoundsStore = {
          activeMode: 'expanded',
          activeFocusTab: 'graph',
          expanded: normalizeBoundsEntry(parsed, DEFAULT_MODE_BOUNDS.expanded),
          focus: { ...DEFAULT_MODE_BOUNDS.focus },
          focusViews: buildDefaultFocusViews(null),
        };
        return modeBoundsStore;
      }
      const focusViews = buildDefaultFocusViews(parsed.focus);
      if (parsed.focusViews && typeof parsed.focusViews === 'object') {
        for (const tab of VALID_FOCUS_TABS) {
          if (parsed.focusViews[tab]) {
            focusViews[tab] = normalizeBoundsEntry(
              parsed.focusViews[tab],
              DEFAULT_FOCUS_VIEW_BOUNDS[tab]
            );
          }
        }
      }
      const dashboardViews = {
        default: normalizeBoundsEntry(parsed.dashboard, DEFAULT_MODE_BOUNDS.dashboard),
      };
      if (parsed.dashboardViews && typeof parsed.dashboardViews === 'object') {
        for (const [k, v] of Object.entries(parsed.dashboardViews)) {
          const id = sanitizeDashboardId(k);
          if (v && isValidBoundsObj(v)) {
            dashboardViews[id] = normalizeBoundsEntry(v, DEFAULT_MODE_BOUNDS.dashboard);
          }
        }
      }
      modeBoundsStore = {
        activeMode:
          parsed.activeMode === 'focus' ||
          parsed.activeMode === 'dashboard' ||
          parsed.activeMode === 'compact'
            ? parsed.activeMode
            : 'expanded',
        activeFocusTab: VALID_FOCUS_TABS.has(parsed.activeFocusTab)
          ? parsed.activeFocusTab
          : 'graph',
        activeDashboardId: sanitizeDashboardId(parsed.activeDashboardId),
        expanded: normalizeBoundsEntry(parsed.expanded, DEFAULT_MODE_BOUNDS.expanded),
        focus: normalizeBoundsEntry(parsed.focus, DEFAULT_MODE_BOUNDS.focus),
        dashboard: normalizeBoundsEntry(parsed.dashboard, DEFAULT_MODE_BOUNDS.dashboard),
        compact: normalizeBoundsEntry(
          parsed.compact,
          DEFAULT_MODE_BOUNDS.compact,
          MIN_COMPACT_HEIGHT,
          MIN_COMPACT_WIDTH
        ),
        focusViews,
        dashboardViews,
      };
      return modeBoundsStore;
    }
  } catch {
    // Use defaults on first launch
  }
  modeBoundsStore = fallback;
  return modeBoundsStore;
}

let boundsWriteTimer = null;

function writeModeBoundsStore(immediate = false) {
  if (!modeBoundsStore) return;
  const flush = () => {
    boundsWriteTimer = null;
    try {
      fs.writeFileSync(getBoundsStorePath(), JSON.stringify(modeBoundsStore, null, 2), 'utf8');
    } catch {
      // Ignore write failures
    }
  };
  if (immediate) {
    if (boundsWriteTimer) {
      clearTimeout(boundsWriteTimer);
      boundsWriteTimer = null;
    }
    flush();
    return;
  }
  if (boundsWriteTimer) clearTimeout(boundsWriteTimer);
  boundsWriteTimer = setTimeout(flush, 250);
}

function clampBoundsToWorkArea(
  rawBounds,
  {
    snapToTaskbar = false,
    constrainX = false,
    minWidth = MIN_WIN_WIDTH,
    minHeight = MIN_WIN_HEIGHT,
  } = {}
) {
  const probe = {
    x: typeof rawBounds.x === 'number' ? Math.round(rawBounds.x) : 0,
    y: typeof rawBounds.y === 'number' ? Math.round(rawBounds.y) : 0,
    width: Math.round(rawBounds.width || DEFAULT_MODE_BOUNDS.expanded.width),
    height: Math.round(rawBounds.height || DEFAULT_MODE_BOUNDS.expanded.height),
  };

  const display =
    typeof rawBounds.x === 'number' && typeof rawBounds.y === 'number'
      ? screen.getDisplayMatching(probe)
      : screen.getPrimaryDisplay();
  const wa = display.workArea;

  const width = Math.min(Math.max(probe.width, minWidth), wa.width);
  const height = Math.min(Math.max(probe.height, minHeight), wa.height);

  let x =
    typeof rawBounds.x === 'number'
      ? Math.round(rawBounds.x)
      : Math.round(wa.x + (wa.width - width) / 2);
  let y =
    typeof rawBounds.y === 'number'
      ? Math.round(rawBounds.y)
      : Math.round(wa.y + (wa.height - height) / 2);

  const maxY = wa.y + wa.height - height;
  if (y > maxY || (snapToTaskbar && y >= maxY - TASKBAR_SNAP_PX)) {
    y = maxY;
  }
  if (y < wa.y) {
    y = wa.y;
  }

  if (constrainX) {
    const minX = wa.x - width + 140;
    const maxX = wa.x + wa.width - 140;
    if (x < minX) x = wa.x;
    if (x > maxX) x = Math.max(wa.x, wa.x + wa.width - width);
  }

  return { x, y, width, height };
}

function enforceTaskbarBoundary(win, { isResize = false, snapToTaskbar = false } = {}) {
  if (
    !win ||
    win.isDestroyed() ||
    isApplyingBounds ||
    win.isMinimized() ||
    win.isMaximized() ||
    win.isFullScreen()
  ) {
    return;
  }
  const bounds = win.getBounds();
  const wa = screen.getDisplayMatching(bounds).workArea;
  const bottomLimit = wa.y + wa.height;

  if (isResize) {
    let nextHeight = bounds.height;
    let nextY = bounds.y;
    if (nextY < wa.y) {
      nextY = wa.y;
    }
    if (nextY + nextHeight > bottomLimit) {
      const available = bottomLimit - nextY;
      const minAllowedHeight = currentViewMode === 'compact' ? MIN_COMPACT_HEIGHT : MIN_WIN_HEIGHT;
      if (available >= minAllowedHeight) {
        nextHeight = available;
      } else {
        nextHeight = Math.min(nextHeight, wa.height);
        nextY = Math.max(wa.y, bottomLimit - nextHeight);
      }
    }
    if (nextHeight !== bounds.height || nextY !== bounds.y) {
      isApplyingBounds = true;
      try {
        win.setBounds({ ...bounds, y: nextY, height: nextHeight }, false);
      } finally {
        isApplyingBounds = false;
      }
    }
    return;
  }

  // Move clamping: use setPosition (never setBounds) so Windows fractional DPI never drifts window size
  if (bounds.height > wa.height) {
    isApplyingBounds = true;
    try {
      win.setBounds({ ...bounds, y: wa.y, height: wa.height }, false);
    } finally {
      isApplyingBounds = false;
    }
    return;
  }

  const maxY = bottomLimit - bounds.height;
  let targetY = bounds.y;
  if (bounds.y > maxY || (snapToTaskbar && bounds.y >= maxY - TASKBAR_SNAP_PX)) {
    targetY = maxY;
  } else if (bounds.y < wa.y) {
    targetY = wa.y;
  }

  if (targetY !== bounds.y) {
    isApplyingBounds = true;
    try {
      win.setPosition(bounds.x, targetY, false);
    } finally {
      isApplyingBounds = false;
    }
  }
}

function saveWindowBounds(win, explicitMode, explicitFocusTab) {
  if (
    !win ||
    win.isDestroyed() ||
    isApplyingBounds ||
    win.isMinimized() ||
    win.isMaximized() ||
    win.isFullScreen()
  ) {
    return;
  }
  const mode = explicitMode || currentViewMode;
  if (mode !== 'expanded' && mode !== 'focus' && mode !== 'dashboard' && mode !== 'compact') return;

  const store = loadModeBoundsStore();
  const bounds = win.getBounds();
  const minH = mode === 'compact' ? MIN_COMPACT_HEIGHT : MIN_WIN_HEIGHT;
  const minW = mode === 'compact' ? MIN_COMPACT_WIDTH : MIN_WIN_WIDTH;
  if (!isValidBoundsObj(bounds, minH, minW)) return;
  const entry = {
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
  };
  if (mode === 'focus') {
    const tab = VALID_FOCUS_TABS.has(explicitFocusTab) ? explicitFocusTab : currentFocusTab;
    if (!store.focusViews) store.focusViews = buildDefaultFocusViews(store.focus);
    store.focusViews[tab] = entry;
    store.focus = entry;
    store.activeFocusTab = tab;
  } else if (mode === 'dashboard') {
    const dashId = explicitFocusTab ? sanitizeDashboardId(explicitFocusTab) : currentDashboardId;
    if (!store.dashboardViews) store.dashboardViews = {};
    store.dashboardViews[dashId] = entry;
    store.dashboard = entry;
    store.activeDashboardId = dashId;
  } else if (mode === 'compact') {
    store.compact = entry;
  } else {
    store.expanded = entry;
  }
  store.activeMode = mode;
  writeModeBoundsStore();
}

function applyViewModeBounds(nextMode, nextSubKey) {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (
    nextMode !== 'expanded' &&
    nextMode !== 'focus' &&
    nextMode !== 'dashboard' &&
    nextMode !== 'compact'
  ) {
    return false;
  }

  const prevMode = currentViewMode;
  const prevFocusTab = currentFocusTab;
  const prevDashboardId = currentDashboardId;
  const targetFocusTab =
    nextMode === 'focus' && VALID_FOCUS_TABS.has(nextSubKey)
      ? nextSubKey
      : currentFocusTab;
  const targetDashboardId =
    nextMode === 'dashboard' && nextSubKey
      ? sanitizeDashboardId(nextSubKey)
      : currentDashboardId;

  // Save the outgoing mode/tab/dashboard's exact manual size & placement before switching away
  const modeChanged = prevMode !== nextMode;
  const focusTabChanged = prevMode === 'focus' && nextMode === 'focus' && prevFocusTab !== targetFocusTab;
  const dashboardChanged =
    prevMode === 'dashboard' && nextMode === 'dashboard' && prevDashboardId !== targetDashboardId;
  if (
    (prevMode === 'expanded' ||
      prevMode === 'focus' ||
      prevMode === 'dashboard' ||
      prevMode === 'compact') &&
    (modeChanged || focusTabChanged || dashboardChanged)
  ) {
    saveWindowBounds(
      mainWindow,
      prevMode,
      prevMode === 'focus' ? prevFocusTab : prevMode === 'dashboard' ? prevDashboardId : undefined
    );
  }

  currentViewMode = nextMode;
  if (nextMode === 'focus') {
    currentFocusTab = targetFocusTab;
  } else if (nextMode === 'dashboard') {
    currentDashboardId = targetDashboardId;
  }

  const store = loadModeBoundsStore();
  store.activeMode = nextMode;
  if (nextMode === 'focus') {
    store.activeFocusTab = targetFocusTab;
  } else if (nextMode === 'dashboard') {
    store.activeDashboardId = targetDashboardId;
  }
  writeModeBoundsStore();

  const isCompactTarget = nextMode === 'compact';
  mainWindow.setMinimumSize(
    isCompactTarget ? MIN_COMPACT_WIDTH : MIN_WIN_WIDTH,
    isCompactTarget ? MIN_COMPACT_HEIGHT : MIN_WIN_HEIGHT
  );

  const savedEntry =
    nextMode === 'compact'
      ? store.compact || DEFAULT_MODE_BOUNDS.compact
      : nextMode === 'focus'
        ? (store.focusViews && store.focusViews[targetFocusTab]) ||
          DEFAULT_FOCUS_VIEW_BOUNDS[targetFocusTab] ||
          DEFAULT_MODE_BOUNDS.focus
        : nextMode === 'dashboard'
          ? (store.dashboardViews && store.dashboardViews[targetDashboardId]) ||
            store.dashboard ||
            DEFAULT_MODE_BOUNDS.dashboard
          : store.expanded || DEFAULT_MODE_BOUNDS.expanded;
  const target = clampBoundsToWorkArea(savedEntry, {
    snapToTaskbar: false,
    constrainX: true,
    minWidth: isCompactTarget ? MIN_COMPACT_WIDTH : MIN_WIN_WIDTH,
    minHeight: isCompactTarget ? MIN_COMPACT_HEIGHT : MIN_WIN_HEIGHT,
  });

  isApplyingBounds = true;
  try {
    if (mainWindow.isFullScreen()) {
      mainWindow.setFullScreen(false);
    }
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
    }
    mainWindow.setBounds(target, false);
  } finally {
    // Release lock on next tick so Windows' synchronous resize/move notifications don't overwrite saved bounds
    setTimeout(() => {
      isApplyingBounds = false;
    }, 60);
  }

  return true;
}

function isTrustedSender(event) {
  if (mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents) {
    return true;
  }
  for (const win of floatingFocusWindows.values()) {
    if (win && !win.isDestroyed() && event.sender === win.webContents) {
      return true;
    }
  }
  return false;
}

/**
 * A note written in one window must appear in the others. The Focus widgets
 * each hold their own copy, so push the whole set rather than a delta.
 */
function broadcastDecisionNotes() {
  if (!decisionNotesStore) return;
  const payload = { notes: decisionNotesStore.getAll() };
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('glassshark:decision-notes-changed', payload);
  }
  for (const win of floatingFocusWindows.values()) {
    if (win && !win.isDestroyed()) {
      win.webContents.send('glassshark:decision-notes-changed', payload);
    }
  }
}

function closeAllFloatingFocusWindows() {
  for (const win of floatingFocusWindows.values()) {
    if (win && !win.isDestroyed()) {
      win.close();
    }
  }
  floatingFocusWindows.clear();
}

function openFloatingFocusWidget(tabKey, staggerIdx = 0) {
  if (!VALID_FOCUS_TABS.has(tabKey)) return false;
  const existing = floatingFocusWindows.get(tabKey);
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore();
    existing.show();
    existing.focus();
    return true;
  }

  const store = loadModeBoundsStore();
  const saved =
    (store.focusViews && store.focusViews[tabKey]) ||
    DEFAULT_FOCUS_VIEW_BOUNDS[tabKey] ||
    DEFAULT_MODE_BOUNDS.focus;
  const wa = screen.getPrimaryDisplay().workArea;
  const rawBounds =
    typeof saved.x === 'number' && typeof saved.y === 'number'
      ? saved
      : {
          width: saved.width,
          height: saved.height,
          x: wa.x + 28 + (staggerIdx % 3) * 64,
          y: wa.y + 28 + Math.floor(staggerIdx / 3) * 64,
        };
  const initialBounds = clampBoundsToWorkArea(rawBounds, {
    snapToTaskbar: false,
    constrainX: true,
  });
  const windowIcon = loadNativeImageFromCandidates([ICON_PNG_PATH, ICON_ICO_PATH]);
  const titleLabel = tabKey.charAt(0).toUpperCase() + tabKey.slice(1);

  const win = new BrowserWindow({
    width: initialBounds.width,
    height: initialBounds.height,
    x: initialBounds.x,
    y: initialBounds.y,
    minWidth: MIN_WIN_WIDTH,
    minHeight: MIN_WIN_HEIGHT,
    title: `GlassShark — ${titleLabel} Focus`,
    icon: windowIcon && !windowIcon.isEmpty() ? windowIcon : undefined,
    backgroundColor: '#0B1120',
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#334155',
      symbolColor: '#F1F5F9',
      height: 32,
    },
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      devTools: true,
    },
  });

  floatingFocusWindows.set(tabKey, win);

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedNavigationUrl(url)) {
      event.preventDefault();
    }
  });

  const persistFloating = () => saveWindowBounds(win, 'focus', tabKey);
  win.on('moved', persistFloating);
  win.on('resized', persistFloating);
  win.on('closed', () => {
    floatingFocusWindows.delete(tabKey);
  });

  if (IS_DEV) {
    win.loadURL(`${DEV_URL}/?focusWidget=${encodeURIComponent(tabKey)}`);
  } else {
    win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'), {
      query: { focusWidget: tabKey },
    });
  }
  return true;
}

function isAllowedNavigationUrl(targetUrl) {
  if (IS_DEV) {
    return targetUrl.startsWith(DEV_URL);
  }
  return targetUrl.startsWith('file://');
}

function createAlertOverlayIcon(count) {
  if (process.platform !== 'win32' || count <= 0) return null;
  const label = count > 99 ? '99+' : String(count);
  const fontSize = label.length > 2 ? 12 : label.length === 2 ? 15 : 18;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">
    <circle cx="16" cy="16" r="15" fill="#DC2626" stroke="#FFFFFF" stroke-width="2"/>
    <text x="16" y="22" text-anchor="middle" fill="#FFFFFF" font-family="Segoe UI, Arial, sans-serif" font-size="${fontSize}" font-weight="700">${label}</text>
  </svg>`;
  return nativeImage.createFromDataURL(
    `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`
  );
}

function createBadgedTrayIcon(baseImg, count) {
  if (!baseImg || baseImg.isEmpty() || count <= 0) return baseImg;
  try {
    const sized = baseImg.resize({ width: 32, height: 32, quality: 'best' });
    const size = sized.getSize();
    const w = size.width;
    const h = size.height;
    const buf = Buffer.from(sized.toBitmap()); // BGRA on Windows

    // Draw a crisp red notification badge with white ring in the bottom-right corner
    const cx = w - 9;
    const cy = h - 9;
    const outerR = 8.5;
    const innerR = 6.8;

    for (let y = Math.max(0, Math.floor(cy - outerR - 1)); y < Math.min(h, Math.ceil(cy + outerR + 1)); y++) {
      for (let x = Math.max(0, Math.floor(cx - outerR - 1)); x < Math.min(w, Math.ceil(cx + outerR + 1)); x++) {
        const dist = Math.hypot(x - cx, y - cy);
        if (dist > outerR) continue;
        const idx = (y * w + x) * 4;
        if (dist <= innerR) {
          // Bright red (#DC2626 -> BGRA: 0x26, 0x26, 0xDC, 0xFF)
          buf[idx] = 0x26;
          buf[idx + 1] = 0x26;
          buf[idx + 2] = 0xdc;
          buf[idx + 3] = 0xff;
        } else {
          // Crisp white border ring
          buf[idx] = 0xff;
          buf[idx + 1] = 0xff;
          buf[idx + 2] = 0xff;
          buf[idx + 3] = 0xff;
        }
      }
    }

    // Draw a crisp white center dot / exclamation mark inside the badge so it pops at 16x16
    for (let y = cy - 3; y <= cy + 3; y++) {
      if (y === cy + 1) continue;
      for (let x = cx - 1; x <= cx + 1; x++) {
        if (x >= 0 && x < w && y >= 0 && y < h) {
          const idx = (y * w + x) * 4;
          buf[idx] = 0xff;
          buf[idx + 1] = 0xff;
          buf[idx + 2] = 0xff;
          buf[idx + 3] = 0xff;
        }
      }
    }

    const badged = nativeImage.createFromBitmap(buf, { width: w, height: h });
    return badged && !badged.isEmpty() ? badged : baseImg;
  } catch {
    return baseImg;
  }
}

function applyPersistentAlertBadges() {
  const { count, isSnoozed } = lastBadgeState;
  const activeCount = isSnoozed ? 0 : count;

  if (tray && !tray.isDestroyed()) {
    tray.setToolTip(
      isSnoozed
        ? 'GlassShark — Monitoring Snoozed'
        : activeCount > 0
          ? `GlassShark — ${activeCount} unread security alert${activeCount === 1 ? '' : 's'}`
          : 'GlassShark — Network Monitor Active'
    );
    if (baseTrayIcon && !baseTrayIcon.isEmpty()) {
      tray.setImage(activeCount > 0 ? createBadgedTrayIcon(baseTrayIcon, activeCount) : baseTrayIcon);
    }
  }

  if (mainWindow && !mainWindow.isDestroyed() && process.platform === 'win32') {
    if (activeCount <= 0) {
      mainWindow.setOverlayIcon(null, '');
    } else {
      const icon = createAlertOverlayIcon(activeCount);
      mainWindow.setOverlayIcon(icon, `${activeCount} unread security alert${activeCount === 1 ? '' : 's'}`);
    }
  }
}

function showMainWindowFromTray(action) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (process.platform === 'win32') {
    mainWindow.setSkipTaskbar(false);
  }
  if (!mainWindow.isVisible()) {
    mainWindow.show();
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.focus();
  setTimeout(applyPersistentAlertBadges, 60);
  if (action) {
    mainWindow.webContents.send('glassshark:tray-action', action);
  }
}

/**
 * Keep the window alive on the taskbar instead of hiding it.
 *
 * This is the alternative to hiding, and it exists because GlassShark is
 * manifested `highestAvailable`. A hidden window leaves the pinned taskbar
 * button with nothing to activate, so a click on it makes Windows run the
 * shortcut's target instead -- which for an elevated app means a UAC prompt and
 * a relaunch every time. A minimised window stays bound to that button, so the
 * click just restores it.
 */
function minimizeMainWindowToTaskbar() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  saveWindowBounds(mainWindow);
  if (process.platform === 'win32') {
    mainWindow.setSkipTaskbar(false);
  }
  mainWindow.minimize();
}

/** What the X button does, as the user has set it. Defaults to the taskbar. */
function handleWindowCloseRequest() {
  const action = desktopPrefs
    ? desktopPrefs.get('closeAction')
    : DESKTOP_PREF_DEFAULTS.closeAction;
  if (action === 'taskbar') {
    minimizeMainWindowToTaskbar();
    return;
  }
  hideMainWindowToTray();
}

function hideMainWindowToTray() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  saveWindowBounds(mainWindow);
  if (process.platform === 'win32') {
    mainWindow.setSkipTaskbar(true);
  }
  mainWindow.hide();

  if (tray && !tray.isDestroyed() && process.platform === 'win32' && !shownTrayBalloon) {
    shownTrayBalloon = true;
    try {
      tray.displayBalloon({
        iconType: 'info',
        title: 'GlassShark is still monitoring',
        content:
          'Minimized to the system tray on the right side of your taskbar. Click the tray icon to reopen, or right-click it to Quit.',
      });
    } catch {
      // Ignore balloon errors on unsupported shells
    }
  }
}

function createTray() {
  if (tray) return;
  baseTrayIcon = loadNativeImageFromCandidates(
    [TRAY_ICON_PATH, ICON_PNG_PATH, ICON_ICO_PATH],
    32
  );

  tray = new Tray(baseTrayIcon);
  tray.setToolTip('GlassShark Network Monitor');
  applyPersistentAlertBadges();

  const menu = Menu.buildFromTemplate([
    {
      label: 'Open GlassShark',
      click: () => showMainWindowFromTray('show'),
    },
    {
      label: 'Focus Mode',
      click: () => showMainWindowFromTray('focus'),
    },
    {
      label: 'Pause / Resume Graph Scroll',
      click: () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('glassshark:tray-action', 'toggle-pause');
        }
      },
    },
    {
      label: 'Check for Updates...',
      click: () => showMainWindowFromTray('open-updates'),
    },
    { type: 'separator' },
    {
      label: 'Quit GlassShark',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(menu);
  tray.on('click', () => showMainWindowFromTray('show'));
  tray.on('double-click', () => showMainWindowFromTray('show'));
}

function createMainWindow() {
  const store = loadModeBoundsStore();
  currentViewMode =
    store.activeMode === 'focus' ||
    store.activeMode === 'dashboard' ||
    store.activeMode === 'compact'
      ? store.activeMode
      : 'expanded';
  currentFocusTab = VALID_FOCUS_TABS.has(store.activeFocusTab) ? store.activeFocusTab : 'graph';
  currentDashboardId = sanitizeDashboardId(store.activeDashboardId);
  const isCompactStart = currentViewMode === 'compact';
  const startupEntry =
    isCompactStart
      ? store.compact || DEFAULT_MODE_BOUNDS.compact
      : currentViewMode === 'focus'
        ? (store.focusViews && store.focusViews[currentFocusTab]) ||
          DEFAULT_FOCUS_VIEW_BOUNDS[currentFocusTab] ||
          DEFAULT_MODE_BOUNDS.focus
        : currentViewMode === 'dashboard'
          ? (store.dashboardViews && store.dashboardViews[currentDashboardId]) ||
            store.dashboard ||
            DEFAULT_MODE_BOUNDS.dashboard
          : store.expanded || DEFAULT_MODE_BOUNDS.expanded;
  const initialBounds = clampBoundsToWorkArea(startupEntry, {
    snapToTaskbar: false,
    constrainX: true,
    minWidth: isCompactStart ? MIN_COMPACT_WIDTH : MIN_WIN_WIDTH,
    minHeight: isCompactStart ? MIN_COMPACT_HEIGHT : MIN_WIN_HEIGHT,
  });
  const windowIcon = loadNativeImageFromCandidates([ICON_PNG_PATH, ICON_ICO_PATH]);

  mainWindow = new BrowserWindow({
    width: initialBounds.width,
    height: initialBounds.height,
    x: initialBounds.x,
    y: initialBounds.y,
    minWidth: isCompactStart ? MIN_COMPACT_WIDTH : MIN_WIN_WIDTH,
    minHeight: isCompactStart ? MIN_COMPACT_HEIGHT : MIN_WIN_HEIGHT,
    title: 'GlassShark — Network Monitor & Firewall',
    icon: windowIcon && !windowIcon.isEmpty() ? windowIcon : undefined,
    backgroundColor: '#0B1120',
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#334155',
      symbolColor: '#F1F5F9',
      height: 32,
    },
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      backgroundThrottling: false,
    },
  });

  mainWindow.once('ready-to-show', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
    }
  });

  // Security hardening: block popups & arbitrary external navigations
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedNavigationUrl(url)) {
      event.preventDefault();
    }
  });

  // Keep window above Windows 11 taskbar and persist per-mode manual sizing & placement
  mainWindow.on('move', () => {
    enforceTaskbarBoundary(mainWindow, { isResize: false, snapToTaskbar: false });
    saveWindowBounds(mainWindow);
  });
  mainWindow.on('moved', () => {
    enforceTaskbarBoundary(mainWindow, { isResize: false, snapToTaskbar: true });
    saveWindowBounds(mainWindow);
  });
  mainWindow.on('resize', () => {
    enforceTaskbarBoundary(mainWindow, { isResize: true });
    saveWindowBounds(mainWindow);
  });
  mainWindow.on('resized', () => {
    enforceTaskbarBoundary(mainWindow, { isResize: true });
    saveWindowBounds(mainWindow);
  });

  // Re-apply persistent taskbar & tray alert badges across minimize/restore/show transitions
  mainWindow.on('minimize', () => {
    setTimeout(applyPersistentAlertBadges, 60);
  });
  mainWindow.on('restore', () => {
    setTimeout(applyPersistentAlertBadges, 60);
  });
  mainWindow.on('show', () => {
    setTimeout(applyPersistentAlertBadges, 60);
  });

  // Clicking the window X button never exits GlassShark: it either hides to the
  // right-side system tray or minimises to the taskbar, per Settings.
  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      handleWindowCloseRequest();
    }
  });

  if (IS_DEV) {
    mainWindow.loadURL(DEV_URL);
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }
}

function registerIpcHandlers() {
  ipcMain.handle('glassshark:check-admin', async (event) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC sender.');
    return bridge.checkAdminPrivileges();
  });

  ipcMain.handle('glassshark:relaunch-admin', async (event) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC sender.');
    const res = await bridge.relaunchAsAdmin(process.execPath);
    if (res.ok) {
      isQuitting = true;
      setTimeout(() => app.quit(), 350);
    }
    return res;
  });

  ipcMain.handle('glassshark:poll-network', async (event) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC sender.');
    return bridge.pollNetworkSnapshot();
  });

  ipcMain.handle('glassshark:poll-hardware', async (event) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC sender.');
    return bridge.pollHardwareSnapshot();
  });

  ipcMain.handle('glassshark:scan-lan', async (event) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC sender.');
    return bridge.scanLanNeighbors();
  });

  ipcMain.handle('glassshark:speedtest-start', async (event, payload) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC sender.');
    const mode = payload && payload.mode === 'single' ? 'single' : 'multi';
    return speedTest.runSpeedTest(
      (progress) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('glassshark:speedtest-progress', progress);
        }
      },
      { mode }
    );
  });

  ipcMain.handle('glassshark:speedtest-cancel', (event) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC sender.');
    return speedTest.cancelSpeedTest();
  });

  ipcMain.handle('glassshark:fw-block-app', async (event, payload) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC sender.');
    if (!payload || typeof payload !== 'object') throw new Error('Invalid payload.');
    return bridge.blockAppInFirewall(payload.ruleId, payload.programPath);
  });

  ipcMain.handle('glassshark:fw-unblock-app', async (event, payload) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC sender.');
    if (!payload || typeof payload !== 'object') throw new Error('Invalid payload.');
    return bridge.unblockAppInFirewall(payload.ruleId);
  });

  ipcMain.handle('glassshark:fw-add-rule', async (event, payload) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC sender.');
    if (!payload || typeof payload !== 'object') throw new Error('Invalid payload.');
    return bridge.addCustomFirewallRule(
      payload.ruleId,
      payload.target,
      payload.targetType,
      payload.direction
    );
  });

  ipcMain.handle('glassshark:fw-remove-rule', async (event, payload) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC sender.');
    if (!payload || typeof payload !== 'object') throw new Error('Invalid payload.');
    return bridge.removeCustomFirewallRule(payload.ruleId);
  });

  ipcMain.handle('glassshark:fw-lockdown', async (event, payload) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC sender.');
    return bridge.setLockdownMode(Boolean(payload && payload.enabled));
  });

  ipcMain.handle('glassshark:win-minimize', (event) => {
    if (!isTrustedSender(event)) return false;
    if (mainWindow && !mainWindow.isDestroyed()) {
      // Routed through the helper so the titlebar's minimize button and the X
      // button agree: both guarantee the taskbar button is present, and both
      // record the window's position before it goes away.
      minimizeMainWindowToTaskbar();
      return true;
    }
    return false;
  });

  ipcMain.handle('glassshark:win-hide-to-tray', (event) => {
    if (!isTrustedSender(event)) return false;
    hideMainWindowToTray();
    return true;
  });

  ipcMain.handle('glassshark:history-query', (event, opts) => {
    if (!isTrustedSender(event) || !historyStore) {
      return {
        buckets: [],
        apps: [],
        totals: { in: 0, out: 0 },
        coverage: { observedSec: 0, spanSec: 1, firstSampleAt: null },
        estimated: true,
      };
    }
    return historyStore.query(opts || {});
  });

  ipcMain.handle('glassshark:history-stats', (event) => {
    if (!isTrustedSender(event) || !historyStore) {
      return { firstSampleAt: null, months: [], bytesOnDisk: 0, retentionMonths: 12 };
    }
    return historyStore.getStats();
  });

  ipcMain.handle('glassshark:history-clear', (event, opts) => {
    if (!isTrustedSender(event) || !historyStore) return { ok: false };
    return historyStore.clear(opts || {});
  });

  ipcMain.handle('glassshark:history-set-retention', (event, payload) => {
    if (!isTrustedSender(event) || !historyStore) return { ok: false };
    return historyStore.setRetentionMonths(payload && payload.retentionMonths);
  });

  ipcMain.handle('glassshark:seen-apps-load', (event) => {
    if (!isTrustedSender(event) || !seenAppsStore) return { keys: [] };
    return { keys: seenAppsStore.getAllKeys() };
  });

  ipcMain.handle('glassshark:seen-apps-touch', (event, payload) => {
    if (!isTrustedSender(event) || !seenAppsStore) return { added: [], size: 0 };
    const keys = payload && Array.isArray(payload.keys) ? payload.keys : [];
    const nowMs = payload && typeof payload.nowMs === 'number' ? payload.nowMs : Date.now();
    const immediateFlush = Boolean(payload && payload.immediateFlush);
    return seenAppsStore.touch(keys, nowMs, { immediateFlush });
  });

  ipcMain.handle('glassshark:hash-file', async (event, payload) => {
    if (!isTrustedSender(event)) return { ok: false, reason: 'untrusted' };
    const rawPath = payload && typeof payload.filePath === 'string' ? payload.filePath.trim() : '';
    if (
      !rawPath ||
      !rawPath.includes('\\') ||
      rawPath.toLowerCase().includes('(protected system process)')
    ) {
      return { ok: false, reason: 'unavailable' };
    }
    try {
      const st = await fs.promises.stat(rawPath);
      if (!st.isFile()) return { ok: false, reason: 'not-a-file' };
      if (st.size > 512 * 1024 * 1024) return { ok: false, reason: 'too-large' };
      const cacheKey = `${rawPath.toLowerCase()}|${Math.round(st.mtimeMs)}|${st.size}`;
      const cached = fileSha256Cache.get(cacheKey);
      if (cached) return { ok: true, sha256: cached };

      const sha256 = await new Promise((resolve, reject) => {
        const hash = crypto.createHash('sha256');
        const stream = fs.createReadStream(rawPath);
        stream.on('data', (chunk) => hash.update(chunk));
        stream.on('end', () => resolve(hash.digest('hex')));
        stream.on('error', reject);
      });
      if (fileSha256Cache.size > 400) {
        const oldest = fileSha256Cache.keys().next().value;
        if (oldest) fileSha256Cache.delete(oldest);
      }
      fileSha256Cache.set(cacheKey, sha256);
      return { ok: true, sha256 };
    } catch {
      return { ok: false, reason: 'unreadable' };
    }
  });

  ipcMain.handle('glassshark:notify-alert', (event, payload) => {
    if (!isTrustedSender(event)) return { shown: false };
    if (!Notification || !Notification.isSupported()) return { shown: false };
    const title = String((payload && payload.title) || 'GlassShark Security Alert').slice(0, 120);
    const body = String((payload && payload.body) || '').slice(0, 260);
    const dedupeKey = String((payload && payload.dedupeKey) || `${title}:${body}`);
    const onlyWhenBackground = payload && payload.onlyWhenBackground !== undefined
      ? Boolean(payload.onlyWhenBackground)
      : true;

    const isFocused = Boolean(
      mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && mainWindow.isFocused()
    );
    if (onlyWhenBackground && isFocused) {
      return { shown: false, reason: 'window-focused' };
    }

    const now = Date.now();
    const lastSent = toastDedupeMap.get(dedupeKey) || 0;
    if (now - lastSent < 10000) {
      return { shown: false, reason: 'throttled' };
    }
    toastDedupeMap.set(dedupeKey, now);
    if (toastDedupeMap.size > 120) {
      const oldestKey = toastDedupeMap.keys().next().value;
      if (oldestKey) toastDedupeMap.delete(oldestKey);
    }

    try {
      const notif = new Notification({
        title,
        body,
        icon: fs.existsSync(ICON_PNG_PATH) ? ICON_PNG_PATH : undefined,
        silent: Boolean(payload && payload.silent),
      });
      const clickAppId =
        payload && typeof payload.appId === 'string' && payload.appId.trim()
          ? payload.appId.trim().slice(0, 120)
          : '';
      notif.on('click', () => {
        showMainWindowFromTray(clickAppId ? `open-app:${clickAppId}` : 'open-alerts');
      });
      notif.show();
      return { shown: true };
    } catch {
      return { shown: false };
    }
  });

  ipcMain.handle('glassshark:win-toggle-fullscreen', (event) => {
    if (!isTrustedSender(event)) return false;
    if (mainWindow && !mainWindow.isDestroyed()) {
      const next = !mainWindow.isFullScreen();
      mainWindow.setFullScreen(next);
      return next;
    }
    return false;
  });

  ipcMain.handle('glassshark:win-restore', (event) => {
    if (!isTrustedSender(event)) return false;
    showMainWindowFromTray();
    return true;
  });

  ipcMain.handle('glassshark:win-set-view-mode', (event, payload) => {
    if (!isTrustedSender(event)) return false;
    const mode = payload && typeof payload.mode === 'string' ? payload.mode : '';
    const focusTab = payload && typeof payload.focusTab === 'string' ? payload.focusTab : undefined;
    return applyViewModeBounds(mode, focusTab);
  });

  ipcMain.handle('glassshark:win-fit-bounds', (event, payload) => {
    if (!isTrustedSender(event)) return false;
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    const rawW = Number(payload && payload.width);
    const rawH = Number(payload && payload.height);
    if (!Number.isFinite(rawW) || !Number.isFinite(rawH)) return false;

    const cur = mainWindow.getBounds();
    const target = clampBoundsToWorkArea(
      { x: cur.x, y: cur.y, width: Math.round(rawW), height: Math.round(rawH) },
      { snapToTaskbar: false, constrainX: true }
    );

    isApplyingBounds = true;
    try {
      if (mainWindow.isFullScreen()) mainWindow.setFullScreen(false);
      if (mainWindow.isMaximized()) mainWindow.unmaximize();
      mainWindow.setBounds(target, false);
    } finally {
      setTimeout(() => {
        isApplyingBounds = false;
        saveWindowBounds(mainWindow);
      }, 60);
    }
    return true;
  });

  ipcMain.handle('glassshark:focus-open-all', (event, payload) => {
    if (!isTrustedSender(event)) return false;
    const excludeTab =
      payload && typeof payload.excludeTab === 'string' ? payload.excludeTab : '';
    let stagger = 0;
    for (const tab of VALID_FOCUS_TABS) {
      if (tab === excludeTab) continue;
      openFloatingFocusWidget(tab, stagger);
      stagger += 1;
    }
    return true;
  });

  ipcMain.handle('glassshark:focus-close-all', (event) => {
    if (!isTrustedSender(event)) return false;
    closeAllFloatingFocusWindows();
    return true;
  });

  ipcMain.handle('glassshark:focus-expand-tab', (event, payload) => {
    if (!isTrustedSender(event)) return false;
    const tab = payload && typeof payload.tab === 'string' ? payload.tab : 'graph';
    closeAllFloatingFocusWindows();
    showMainWindowFromTray(`expand:${tab}`);
    return true;
  });

  ipcMain.handle('glassshark:tray-badge', (event, payload) => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) {
      return false;
    }
    const count = Math.max(0, Math.floor(Number(payload && payload.unreadAlertsCount) || 0));
    const isSnoozed = Boolean(payload && payload.isSnoozed);
    lastBadgeState = { count, isSnoozed };
    applyPersistentAlertBadges();
    return true;
  });

  ipcMain.handle('glassshark:geoip-get-enabled', (event) => {
    if (!isTrustedSender(event)) return true;
    return geoIpResolver.isEnabled();
  });

  ipcMain.handle('glassshark:geoip-set-enabled', (event, payload) => {
    if (!isTrustedSender(event)) return false;
    return geoIpResolver.setEnabled(Boolean(payload && payload.enabled));
  });

  // GitHub Auto-Updater IPC Handlers
  ipcMain.handle('glassshark:updater-get-config', (event) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC sender.');
    return {
      ...updater.getConfig(),
      currentVersion: app.getVersion(),
    };
  });

  ipcMain.handle('glassshark:updater-save-config', (event, patch) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC sender.');
    if (!patch || typeof patch !== 'object') throw new Error('Invalid config.');
    const saved = {
      ...updater.saveConfig(patch),
      currentVersion: app.getVersion(),
    };
    scheduleBackgroundUpdateChecks();
    return saved;
  });

  ipcMain.handle('glassshark:updater-check', async (event, payload) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC sender.');
    const overrideRepo = payload && typeof payload.repo === 'string' ? payload.repo : undefined;
    const res = await updater.checkForUpdates(overrideRepo);
    if (mainWindow && !mainWindow.isDestroyed() && res.ok) {
      mainWindow.webContents.send('glassshark:updater-status', {
        updateAvailable: Boolean(res.updateAvailable),
        latestVersion: res.latestVersion || null,
        autoInstalling: false,
      });
    }
    return res;
  });

  ipcMain.handle('glassshark:updater-install', async (event, payload) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC sender.');
    if (!payload || typeof payload !== 'object') throw new Error('Invalid update payload.');
    return triggerUpdateInstallAndExit({
      downloadUrl: payload.downloadUrl,
      assetName: payload.assetName,
      expectedSha256: payload.expectedSha256,
    });
  });
  // eero Cloud Integration IPC Handlers (token stays encrypted in main process only)
  ipcMain.handle('glassshark:eero-status', (event) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC sender.');
    return eeroClient.getStatus();
  });

  ipcMain.handle('glassshark:eero-login-start', async (event, payload) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC sender.');
    const identifier = payload && typeof payload.identifier === 'string' ? payload.identifier : '';
    return eeroClient.startLogin(identifier);
  });

  ipcMain.handle('glassshark:eero-login-verify', async (event, payload) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC sender.');
    const code = payload && typeof payload.code === 'string' ? payload.code : '';
    return eeroClient.verifyLogin(code);
  });

  ipcMain.handle('glassshark:eero-sync', async (event) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC sender.');
    return eeroClient.syncDevices();
  });

  ipcMain.handle('glassshark:eero-disconnect', async (event) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC sender.');
    return eeroClient.disconnect();
  });

  ipcMain.handle('glassshark:ai-get-config', async (event) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC sender.');
    return aiAnalyst.getConfig();
  });

  ipcMain.handle('glassshark:ai-save-config', async (event, patch) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC sender.');
    return aiAnalyst.saveConfig(patch && typeof patch === 'object' ? patch : {});
  });

  ipcMain.handle('glassshark:ai-test-connection', async (event, override) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC sender.');
    return aiAnalyst.testConnection(override && typeof override === 'object' ? override : {});
  });

  ipcMain.handle('glassshark:ai-evaluate', async (event, request) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC sender.');
    return aiAnalyst.evaluateAlert(request && typeof request === 'object' ? request : {});
  });

  // Desktop shortcut & Windows startup integration
  const getDesktopShortcutPath = () => path.join(app.getPath('desktop'), 'GlassShark.lnk');

  /**
   * Current state of every shortcut that launches GlassShark. Read-only and
   * never throws: a failed audit must not take the Settings panel down with it.
   */
  const readShortcutAudit = () => {
    if (process.platform !== 'win32') {
      return { supported: false, shortcuts: [], staleCount: 0, brokenCount: 0 };
    }
    try {
      return shortcutAudit.scan({
        execPath: process.execPath,
        desktopDir: app.getPath('desktop'),
        readShortcut: (p) => shell.readShortcutLink(p),
      });
    } catch {
      return { supported: true, shortcuts: [], staleCount: 0, brokenCount: 0, unavailable: true };
    }
  };

  ipcMain.handle('glassshark:desktop-integration-status', async (event) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC sender.');
    const shortcutPath = getDesktopShortcutPath();
    let hasDesktopShortcut = false;
    try {
      hasDesktopShortcut = fs.existsSync(shortcutPath);
    } catch {
      hasDesktopShortcut = false;
    }
    let startWithWindows = false;
    try {
      startWithWindows = Boolean(app.getLoginItemSettings().openAtLogin);
    } catch {
      startWithWindows = false;
    }
    let elevatedStartup = {
      supported: process.platform === 'win32',
      enabled: false,
      elevated: false,
      taskCommand: null,
      pathMatches: false,
    };
    try {
      elevatedStartup = await startupTask.getStatus(process.execPath);
    } catch {
      // Leave the default: a status read that fails must not break the panel.
    }
    let isAdmin = false;
    try {
      isAdmin = Boolean(await bridge.checkAdminPrivileges());
    } catch {
      isAdmin = false;
    }
    return {
      hasDesktopShortcut,
      startWithWindows,
      desktopShortcutPath: shortcutPath,
      isPackaged: Boolean(app.isPackaged),
      isAdmin,
      elevatedStartupSupported: Boolean(elevatedStartup.supported),
      elevatedStartup: Boolean(elevatedStartup.enabled),
      elevatedStartupTaskName: startupTask.TASK_NAME,
      elevatedStartupTaskCommand: elevatedStartup.taskCommand || null,
      elevatedStartupPathMatches: Boolean(elevatedStartup.pathMatches),
      executablePath: process.execPath,
      closeAction: desktopPrefs
        ? desktopPrefs.get('closeAction')
        : DESKTOP_PREF_DEFAULTS.closeAction,
      shortcuts: readShortcutAudit(),
    };
  });

  // Shortcut health. A shortcut aimed at a build that is no longer installed
  // reads to the user as GlassShark opening a second instance of itself, so the
  // app checks its own shortcuts rather than waiting to be blamed.
  ipcMain.handle('glassshark:audit-shortcuts', async (event) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC sender.');
    return readShortcutAudit();
  });

  ipcMain.handle('glassshark:repair-shortcuts', async (event) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC sender.');
    if (process.platform !== 'win32') {
      return { ok: false, repaired: 0, failed: 0, results: [], error: 'Shortcuts are a Windows feature.' };
    }
    try {
      const iconPath = fs.existsSync(ICON_ICO_PATH) ? ICON_ICO_PATH : process.execPath;
      const res = shortcutAudit.repair({
        execPath: process.execPath,
        iconPath,
        desktopDir: app.getPath('desktop'),
        readShortcut: (p) => shell.readShortcutLink(p),
        writeShortcut: (p, op, opts) => shell.writeShortcutLink(p, op, opts),
      });
      // Hand back the state afterwards so the panel shows what is true now
      // rather than what we hoped the repair achieved.
      return { ...res, shortcuts: readShortcutAudit() };
    } catch (err) {
      return {
        ok: false,
        repaired: 0,
        failed: 0,
        results: [],
        error: err instanceof Error ? err.message : 'Failed to repair shortcuts.',
      };
    }
  });

  // The renderer is already polling hardware every 2.5s for the live view, so
  // it assembles the sample and hands it here rather than main running a
  // second poll of its own and doubling the cost of the measurement.
  ipcMain.handle('glassshark:record-vitals', (event, payload) => {
    if (!isTrustedSender(event)) return { ok: false, error: 'Unauthorized IPC sender.' };
    if (!vitalsRecorder) return { ok: false, error: 'Recorder is not available.' };
    return vitalsRecorder.record(payload && payload.sample, Date.now());
  });

  ipcMain.handle('glassshark:read-vitals', (event, payload) => {
    if (!isTrustedSender(event)) return { ok: false, error: 'Unauthorized IPC sender.', rows: [] };
    if (!vitalsRecorder) return { ok: false, error: 'Recorder is not available.', rows: [] };
    const from = Number(payload && payload.fromMs);
    const to = Number(payload && payload.toMs);
    const tier = payload && (payload.tier === 'fine' || payload.tier === 'coarse') ? payload.tier : undefined;
    return vitalsRecorder.readRange(from, to, tier ? { tier } : {});
  });

  ipcMain.handle('glassshark:vitals-stats', (event) => {
    if (!isTrustedSender(event)) return { ok: false, error: 'Unauthorized IPC sender.' };
    if (!vitalsRecorder) return { ok: false, error: 'Recorder is not available.' };
    const stats = vitalsRecorder.getStats();
    return { ...stats, fields: vitalsRecorder.fields };
  });

  ipcMain.handle('glassshark:set-close-action', async (event, payload) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC sender.');
    if (!desktopPrefs) {
      return {
        ok: false,
        closeAction: DESKTOP_PREF_DEFAULTS.closeAction,
        error: 'Preferences are not available yet.',
      };
    }
    const res = desktopPrefs.set({ closeAction: payload && payload.closeAction });
    return { ok: res.ok, closeAction: res.prefs.closeAction, error: res.error };
  });

  ipcMain.handle('glassshark:create-desktop-shortcut', async (event) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC sender.');
    if (process.platform !== 'win32') {
      return { ok: false, error: 'Desktop shortcuts are supported on Windows.' };
    }
    const shortcutPath = getDesktopShortcutPath();
    try {
      const iconPath = fs.existsSync(ICON_ICO_PATH) ? ICON_ICO_PATH : process.execPath;
      const ok = shell.writeShortcutLink(shortcutPath, 'replace', {
        target: process.execPath,
        cwd: path.dirname(process.execPath),
        description: 'GlassShark — Network Monitor & Host Firewall',
        icon: iconPath,
        iconIndex: 0,
        appUserModelId: 'com.glassshark.monitor',
      });
      return {
        ok: Boolean(ok),
        path: shortcutPath,
        hasDesktopShortcut: fs.existsSync(shortcutPath),
        error: ok ? undefined : 'Windows could not write the Desktop shortcut.',
      };
    } catch (err) {
      return {
        ok: false,
        path: shortcutPath,
        hasDesktopShortcut: false,
        error: err instanceof Error ? err.message : 'Failed to create Desktop shortcut.',
      };
    }
  });

  ipcMain.handle('glassshark:set-start-with-windows', async (event, payload) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC sender.');
    const enabled = Boolean(payload && payload.enabled);
    try {
      app.setLoginItemSettings({
        openAtLogin: enabled,
        path: process.execPath,
      });
      // Both mechanisms start GlassShark at sign-in, so never leave both on.
      if (enabled) {
        try {
          const task = await startupTask.getStatus(process.execPath);
          if (task.enabled) {
            await startupTask.setEnabled(false, process.execPath, app.getPath('userData'));
          }
        } catch {
          // Removing the task needs Administrator; the status read will show
          // it is still there and the panel reports the real state.
        }
      }
      const actual = Boolean(app.getLoginItemSettings().openAtLogin);
      return { ok: true, startWithWindows: actual };
    } catch (err) {
      return {
        ok: false,
        startWithWindows: false,
        error: err instanceof Error ? err.message : 'Failed to update Windows startup setting.',
      };
    }
  });

  // Decision notes: why this app was allowed or blocked.
  ipcMain.handle('glassshark:decision-notes-get-all', async (event) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC sender.');
    if (!decisionNotesStore) return { notes: {}, loadError: null };
    return { notes: decisionNotesStore.getAll(), loadError: decisionNotesStore.getLoadError() };
  });

  ipcMain.handle('glassshark:decision-notes-set', async (event, payload) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC sender.');
    if (!decisionNotesStore) return { ok: false, error: 'Notes are not available yet.' };
    const key = payload && typeof payload.key === 'string' ? payload.key : '';
    const res = decisionNotesStore.set(key, {
      text: payload && payload.text,
      appName: payload && payload.appName,
      path: payload && payload.path,
      decision: payload && payload.decision,
    });
    // Other windows (the floating Focus widgets) hold their own copy.
    if (res.ok) broadcastDecisionNotes();
    return res;
  });

  ipcMain.handle('glassshark:decision-notes-remove', async (event, payload) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC sender.');
    if (!decisionNotesStore) return { ok: false, error: 'Notes are not available yet.' };
    const key = payload && typeof payload.key === 'string' ? payload.key : '';
    const res = decisionNotesStore.remove(key);
    if (res.ok) broadcastDecisionNotes();
    return res;
  });

  ipcMain.handle('glassshark:set-elevated-startup', async (event, payload) => {
    if (!isTrustedSender(event)) throw new Error('Unauthorized IPC sender.');
    const enabled = Boolean(payload && payload.enabled);
    if (process.platform !== 'win32') {
      return { ok: false, enabled: false, error: 'Windows startup tasks require Windows.' };
    }
    // Registering or removing the task needs Administrator. Say so plainly
    // instead of letting schtasks fail with "Access is denied".
    let isAdmin = false;
    try {
      isAdmin = Boolean(await bridge.checkAdminPrivileges());
    } catch {
      isAdmin = false;
    }
    if (!isAdmin) {
      const current = await startupTask.getStatus(process.execPath);
      return {
        ok: false,
        enabled: current.enabled,
        error:
          'Changing the elevated startup task needs Administrator. Relaunch GlassShark as Administrator and try again.',
      };
    }
    try {
      const res = await startupTask.setEnabled(enabled, process.execPath, app.getPath('userData'));
      // The Run-key entry and the task both start GlassShark at sign-in.
      // Leaving both on would launch it twice, so turning the task on clears
      // the Run entry.
      if (res.ok && enabled) {
        try {
          app.setLoginItemSettings({ openAtLogin: false, path: process.execPath });
        } catch {
          // Not fatal; the task is the one that matters.
        }
      }
      return res;
    } catch (err) {
      return {
        ok: false,
        enabled: false,
        error: err instanceof Error ? err.message : 'Failed to update the elevated startup task.',
      };
    }
  });
}

async function triggerUpdateInstallAndExit(payload) {
  if (!updater || updateInstallInFlight) {
    return { ok: false, error: 'An update installation is already in progress.' };
  }
  updateInstallInFlight = true;
  try {
    const res = await updater.downloadAndInstallUpdate(payload, (progress) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('glassshark:updater-progress', progress);
      }
    });
    if (res.ok) {
      isQuitting = true;
      saveWindowBounds(mainWindow);
      writeModeBoundsStore(true);
      setTimeout(() => {
        try {
          if (tray && !tray.isDestroyed()) {
            tray.destroy();
          }
          app.releaseSingleInstanceLock();
        } catch {
          // ignore cleanup failure
        }
        app.exit(0);
      }, 650);
    } else {
      updateInstallInFlight = false;
    }
    return res;
  } catch (err) {
    updateInstallInFlight = false;
    throw err;
  }
}

async function runBackgroundUpdateCheck() {
  if (!updater || isQuitting || updateCheckInFlight || updateInstallInFlight) return;
  const cfg = updater.getConfig();
  if (!cfg.repo) return;

  updateCheckInFlight = true;
  try {
    const res = await updater.checkForUpdates();
    if (!res || !res.ok) return;

    const latestVersion = res.latestVersion || null;
    const updateAvailable = Boolean(res.updateAvailable && latestVersion);
    const shouldPrompt =
      updateAvailable &&
      cfg.autoInstallUpdates &&
      process.platform === 'win32' &&
      res.asset &&
      attemptedAutoInstallVersion !== latestVersion;

    if (shouldPrompt) {
      attemptedAutoInstallVersion = latestVersion;
    }

    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('glassshark:updater-status', {
        updateAvailable,
        latestVersion,
        currentVersion: res.currentVersion || app.getVersion(),
        releaseNotes: typeof res.releaseNotes === 'string' ? res.releaseNotes : '',
        publishedAt: res.publishedAt || null,
        asset: res.asset || null,
        shouldPrompt: Boolean(shouldPrompt),
        autoInstalling: false,
      });
    }
  } catch {
    // Silent background check failure
  } finally {
    updateCheckInFlight = false;
  }
}

function scheduleBackgroundUpdateChecks() {
  if (updateCheckIntervalTimer) {
    clearInterval(updateCheckIntervalTimer);
    updateCheckIntervalTimer = null;
  }
  if (!updater) return;
  const cfg = updater.getConfig();
  const intervalMin = Number(cfg.checkIntervalMinutes) || 0;
  if (!cfg.repo || intervalMin <= 0) return;

  const intervalMs = Math.max(15, intervalMin) * 60 * 1000;
  updateCheckIntervalTimer = setInterval(() => {
    runBackgroundUpdateCheck();
  }, intervalMs);
}

// Enforce single desktop instance
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    // A second launch is how the user asks for the window back, so this has to
    // work even if the window object is gone. showMainWindowFromTray returns
    // silently when it is, which would leave the click doing nothing at all.
    if (!mainWindow || mainWindow.isDestroyed()) {
      createMainWindow();
      return;
    }
    showMainWindowFromTray('show');
  });

  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    geoIpResolver.init(app.getPath('userData'));
    historyStore = createHistoryStore(app.getPath('userData'));
    seenAppsStore = createSeenAppsStore(app.getPath('userData'));
    decisionNotesStore = createDecisionNotesStore(app.getPath('userData'));
    desktopPrefs = createDesktopPrefs(app.getPath('userData'));
    vitalsRecorder = createVitalsRecorder(app.getPath('userData'));
    bridge.setHistoryStore(historyStore);
    updater = createUpdater({
      app,
      getCurrentVersion: () => app.getVersion(),
      checkIsAdmin: () => bridge.checkAdminPrivileges(),
    });
    eeroClient = createEeroClient({ app, safeStorage });
    aiAnalyst = createAiAnalyst({ app, safeStorage });
    registerIpcHandlers();
    createTray();
    createMainWindow();

    // Schedule periodic background update checks and optional startup check
    scheduleBackgroundUpdateChecks();
    const initialCfg = updater.getConfig();
    if (initialCfg.repo && initialCfg.autoCheckOnStartup) {
      updateCheckStartupTimer = setTimeout(() => {
        runBackgroundUpdateCheck();
      }, 10000);
    }
  });

  app.on('before-quit', () => {
    isQuitting = true;
    closeAllFloatingFocusWindows();
    if (updateCheckStartupTimer) clearTimeout(updateCheckStartupTimer);
    if (updateCheckIntervalTimer) clearInterval(updateCheckIntervalTimer);
    speedTest.cancelSpeedTest();
    // An ETW session outlives the process that created it, so a helper killed
    // on quit leaves one running for the next launch to clean up. Closing its
    // stdin is its graceful stop.
    try {
      bridge.stopEtwHelper();
    } catch {
      // ignore
    }
    // nvidia-smi runs for the life of the app, so it has to be killed here or
    // it outlives the window that was reading it.
    try {
      bridge.stopGpuSensors();
    } catch {
      // ignore
    }
    // Only a timer to clear, but leaving it armed keeps the process alive.
    try {
      bridge.stopBoardSensors();
    } catch {
      // ignore
    }
    if (historyStore) {
      try {
        historyStore.flush({ finalizeOpenBucket: true });
      } catch {
        // ignore
      }
    }
    if (seenAppsStore) {
      try {
        seenAppsStore.flush();
      } catch {
        // ignore
      }
    }
    // The slot in progress is up to a minute of history, so it is committed
    // here rather than discarded with the process.
    if (vitalsRecorder) {
      try {
        vitalsRecorder.close();
      } catch {
        // ignore
      }
    }
    saveWindowBounds(mainWindow);
    writeModeBoundsStore(true);
  });

  app.on('window-all-closed', () => {
    if (isQuitting && process.platform !== 'darwin') {
      app.quit();
    }
  });
}
