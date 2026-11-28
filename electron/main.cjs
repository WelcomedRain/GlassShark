'use strict';

const { app, BrowserWindow, Menu, Tray, ipcMain, nativeImage } = require('electron');
const fs = require('fs');
const path = require('path');
const bridge = require('./windowsBridge.cjs');

const IS_DEV = Boolean(process.env.GLASSSHARK_DEV_URL);
const DEV_URL = process.env.GLASSSHARK_DEV_URL || 'http://127.0.0.1:3000';
const ICON_PATH = path.join(__dirname, '..', 'build', 'icon.png');
const TRAY_ICON_PATH = path.join(__dirname, '..', 'build', 'tray-icon.png');

let mainWindow = null;
let tray = null;
let isQuitting = false;

function getBoundsStorePath() {
  return path.join(app.getPath('userData'), 'window-bounds.json');
}

function loadSavedBounds() {
  try {
    const raw = fs.readFileSync(getBoundsStorePath(), 'utf8');
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed.width === 'number' &&
      typeof parsed.height === 'number' &&
      parsed.width >= 640 &&
      parsed.height >= 420
    ) {
      return parsed;
    }
  } catch {
    // Use defaults on first launch
  }
  return { width: 1360, height: 860 };
}

function saveWindowBounds(win) {
  if (!win || win.isDestroyed() || win.isMinimized() || win.isMaximized()) return;
  try {
    const bounds = win.getBounds();
    fs.writeFileSync(getBoundsStorePath(), JSON.stringify(bounds), 'utf8');
  } catch {
    // Ignore write failures
  }
}

function isTrustedSender(event) {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  return event.sender === mainWindow.webContents;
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

function createTray() {
  if (tray) return;
  const iconFile = fs.existsSync(TRAY_ICON_PATH) ? TRAY_ICON_PATH : ICON_PATH;
  const trayImg = fs.existsSync(iconFile)
    ? nativeImage.createFromPath(iconFile).resize({ width: 16, height: 16 })
    : nativeImage.createEmpty();

  tray = new Tray(trayImg);
  tray.setToolTip('GlassShark Network Monitor');

  const menu = Menu.buildFromTemplate([
    {
      label: 'Show GlassShark',
      click: () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.show();
          mainWindow.focus();
          mainWindow.webContents.send('glassshark:tray-action', 'show');
        }
      },
    },
    {
      label: 'Focus Mode',
      click: () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.show();
          mainWindow.focus();
          mainWindow.webContents.send('glassshark:tray-action', 'focus');
        }
      },
    },
    {
      label: 'Pause / Resume Graph Scroll',
      click: () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('glassshark:tray-action', 'toggle-pause');
        }
      },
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
  tray.on('click', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isVisible() && !mainWindow.isMinimized()) {
      mainWindow.focus();
    } else {
      mainWindow.show();
      mainWindow.restore();
      mainWindow.focus();
    }
  });
}

function createMainWindow() {
  const saved = loadSavedBounds();
  mainWindow = new BrowserWindow({
    width: saved.width,
    height: saved.height,
    x: typeof saved.x === 'number' ? saved.x : undefined,
    y: typeof saved.y === 'number' ? saved.y : undefined,
    minWidth: 660,
    minHeight: 420,
    title: 'GlassShark — Network Monitor & Firewall',
    icon: fs.existsSync(ICON_PATH) ? ICON_PATH : undefined,
    backgroundColor: '#0B1120',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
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

  mainWindow.on('resize', () => saveWindowBounds(mainWindow));
  mainWindow.on('move', () => saveWindowBounds(mainWindow));

  // Minimize to Windows system tray on close unless user explicitly chose Quit
  mainWindow.on('close', (event) => {
    if (!isQuitting && process.platform === 'win32') {
      event.preventDefault();
      mainWindow.hide();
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
      mainWindow.minimize();
      return true;
    }
    return false;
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
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
      mainWindow.restore();
      mainWindow.focus();
      return true;
    }
    return false;
  });

  ipcMain.handle('glassshark:tray-badge', (event, payload) => {
    if (!isTrustedSender(event)) return false;
    const count = Math.max(0, Math.floor(Number(payload && payload.unreadAlertsCount) || 0));
    const isSnoozed = Boolean(payload && payload.isSnoozed);

    if (tray && !tray.isDestroyed()) {
      tray.setToolTip(
        isSnoozed
          ? 'GlassShark — Monitoring Snoozed'
          : count > 0
            ? `GlassShark — ${count} unread security alert${count === 1 ? '' : 's'}`
            : 'GlassShark — Network Monitor Active'
      );
    }

    if (mainWindow && !mainWindow.isDestroyed() && process.platform === 'win32') {
      if (isSnoozed || count <= 0) {
        mainWindow.setOverlayIcon(null, '');
      } else {
        const icon = createAlertOverlayIcon(count);
        mainWindow.setOverlayIcon(icon, `${count} unread security alerts`);
      }
    }
    return true;
  });
}

// Enforce single desktop instance
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (!mainWindow.isVisible()) mainWindow.show();
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    registerIpcHandlers();
    createMainWindow();
    createTray();
  });

  app.on('before-quit', () => {
    isQuitting = true;
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
