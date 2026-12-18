'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const isWindows = process.platform === 'win32';

contextBridge.exposeInMainWorld('glasssharkDesktop', {
  isDesktop: true,
  isWindows,
  platform: process.platform,

  checkAdmin: () => ipcRenderer.invoke('glassshark:check-admin'),
  relaunchAsAdmin: () => ipcRenderer.invoke('glassshark:relaunch-admin'),

  pollNetworkSnapshot: () => ipcRenderer.invoke('glassshark:poll-network'),
  pollHardwareSnapshot: () => ipcRenderer.invoke('glassshark:poll-hardware'),
  scanLanNeighbors: () => ipcRenderer.invoke('glassshark:scan-lan'),

  blockApp: (ruleId, programPath) =>
    ipcRenderer.invoke('glassshark:fw-block-app', { ruleId, programPath }),
  unblockApp: (ruleId) =>
    ipcRenderer.invoke('glassshark:fw-unblock-app', { ruleId }),
  addCustomRule: (ruleId, target, targetType, direction) =>
    ipcRenderer.invoke('glassshark:fw-add-rule', { ruleId, target, targetType, direction }),
  removeCustomRule: (ruleId) =>
    ipcRenderer.invoke('glassshark:fw-remove-rule', { ruleId }),
  setLockdownMode: (enabled) =>
    ipcRenderer.invoke('glassshark:fw-lockdown', { enabled: Boolean(enabled) }),

  windowMinimize: () => ipcRenderer.invoke('glassshark:win-minimize'),
  windowHideToTray: () => ipcRenderer.invoke('glassshark:win-hide-to-tray'),
  windowToggleFullscreen: () => ipcRenderer.invoke('glassshark:win-toggle-fullscreen'),
  windowRestore: () => ipcRenderer.invoke('glassshark:win-restore'),
  windowSetViewMode: (mode, focusTab) =>
    ipcRenderer.invoke('glassshark:win-set-view-mode', { mode, focusTab }),
  windowFitBounds: (width, height) =>
    ipcRenderer.invoke('glassshark:win-fit-bounds', { width, height }),
  focusOpenAllWidgets: (excludeTab) =>
    ipcRenderer.invoke('glassshark:focus-open-all', { excludeTab }),
  focusCloseAllWidgets: () =>
    ipcRenderer.invoke('glassshark:focus-close-all'),
  focusExpandTab: (tab) =>
    ipcRenderer.invoke('glassshark:focus-expand-tab', { tab }),
  geoIpGetEnabled: () => ipcRenderer.invoke('glassshark:geoip-get-enabled'),
  geoIpSetEnabled: (enabled) =>
    ipcRenderer.invoke('glassshark:geoip-set-enabled', { enabled: Boolean(enabled) }),
  updateTrayBadge: (unreadAlertsCount, isSnoozed) =>
    ipcRenderer.invoke('glassshark:tray-badge', {
      unreadAlertsCount: Number(unreadAlertsCount) || 0,
      isSnoozed: Boolean(isSnoozed),
    }),

  historyQuery: (opts) => ipcRenderer.invoke('glassshark:history-query', opts || {}),
  historyStats: () => ipcRenderer.invoke('glassshark:history-stats'),
  historyClear: (opts) => ipcRenderer.invoke('glassshark:history-clear', opts || {}),
  historySetRetention: (retentionMonths) =>
    ipcRenderer.invoke('glassshark:history-set-retention', { retentionMonths }),
  notifyAlert: (payload) => ipcRenderer.invoke('glassshark:notify-alert', payload || {}),
  hashFile: (filePath) => ipcRenderer.invoke('glassshark:hash-file', { filePath }),
  seenAppsLoad: () => ipcRenderer.invoke('glassshark:seen-apps-load'),
  seenAppsTouch: (keys, nowMs, immediateFlush) =>
    ipcRenderer.invoke('glassshark:seen-apps-touch', {
      keys: Array.isArray(keys) ? keys : [],
      nowMs: typeof nowMs === 'number' ? nowMs : Date.now(),
      immediateFlush: Boolean(immediateFlush),
    }),

  getUpdaterConfig: () => ipcRenderer.invoke('glassshark:updater-get-config'),
  saveUpdaterConfig: (patch) => ipcRenderer.invoke('glassshark:updater-save-config', patch),
  checkForUpdates: (repo) =>
    ipcRenderer.invoke('glassshark:updater-check', repo !== undefined ? { repo } : {}),
  downloadAndInstallUpdate: (payload) =>
    ipcRenderer.invoke('glassshark:updater-install', payload),

  onUpdateProgress: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, progress) => {
      if (progress && typeof progress === 'object') {
        callback(progress);
      }
    };
    ipcRenderer.on('glassshark:updater-progress', listener);
    return () => ipcRenderer.removeListener('glassshark:updater-progress', listener);
  },

  onUpdateStatus: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, status) => {
      if (status && typeof status === 'object') {
        callback(status);
      }
    };
    ipcRenderer.on('glassshark:updater-status', listener);
    return () => ipcRenderer.removeListener('glassshark:updater-status', listener);
  },

  onTrayAction: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, action) => {
      if (typeof action === 'string') {
        callback(action);
      }
    };
    ipcRenderer.on('glassshark:tray-action', listener);
    return () => ipcRenderer.removeListener('glassshark:tray-action', listener);
  },

  runSpeedTest: (mode) =>
    ipcRenderer.invoke('glassshark:speedtest-start', { mode: mode === 'single' ? 'single' : 'multi' }),
  cancelSpeedTest: () => ipcRenderer.invoke('glassshark:speedtest-cancel'),
  onSpeedTestProgress: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, progress) => {
      if (progress && typeof progress === 'object') {
        callback(progress);
      }
    };
    ipcRenderer.on('glassshark:speedtest-progress', listener);
    return () => ipcRenderer.removeListener('glassshark:speedtest-progress', listener);
  },

  eeroGetStatus: () => ipcRenderer.invoke('glassshark:eero-status'),
  eeroStartLogin: (identifier) =>
    ipcRenderer.invoke('glassshark:eero-login-start', { identifier }),
  eeroVerifyLogin: (code) =>
    ipcRenderer.invoke('glassshark:eero-login-verify', { code }),
  eeroSyncDevices: () => ipcRenderer.invoke('glassshark:eero-sync'),
  eeroDisconnect: () => ipcRenderer.invoke('glassshark:eero-disconnect'),

  aiGetConfig: () => ipcRenderer.invoke('glassshark:ai-get-config'),
  aiSaveConfig: (patch) => ipcRenderer.invoke('glassshark:ai-save-config', patch),
  aiTestConnection: (override) => ipcRenderer.invoke('glassshark:ai-test-connection', override),
  aiEvaluateAlert: (request) => ipcRenderer.invoke('glassshark:ai-evaluate', request),

  getDesktopIntegrationStatus: () => ipcRenderer.invoke('glassshark:desktop-integration-status'),
  createDesktopShortcut: () => ipcRenderer.invoke('glassshark:create-desktop-shortcut'),
  setStartWithWindows: (enabled) =>
    ipcRenderer.invoke('glassshark:set-start-with-windows', { enabled: Boolean(enabled) }),
  setElevatedStartup: (enabled) =>
    ipcRenderer.invoke('glassshark:set-elevated-startup', { enabled: Boolean(enabled) }),
  auditShortcuts: () => ipcRenderer.invoke('glassshark:audit-shortcuts'),
  repairShortcuts: () => ipcRenderer.invoke('glassshark:repair-shortcuts'),
  setCloseAction: (closeAction) =>
    ipcRenderer.invoke('glassshark:set-close-action', { closeAction: String(closeAction || '') }),

  recordVitals: (sample) => ipcRenderer.invoke('glassshark:record-vitals', { sample }),
  readVitals: (fromMs, toMs, tier) =>
    ipcRenderer.invoke('glassshark:read-vitals', {
      fromMs: Number(fromMs),
      toMs: Number(toMs),
      tier: tier || undefined,
    }),
  getVitalsStats: () => ipcRenderer.invoke('glassshark:vitals-stats'),

  decisionNotesGetAll: () => ipcRenderer.invoke('glassshark:decision-notes-get-all'),
  decisionNotesSet: (key, note) =>
    ipcRenderer.invoke('glassshark:decision-notes-set', {
      key: String(key || ''),
      text: String((note && note.text) || ''),
      appName: String((note && note.appName) || ''),
      path: String((note && note.path) || ''),
      decision: String((note && note.decision) || 'noted'),
    }),
  decisionNotesRemove: (key) =>
    ipcRenderer.invoke('glassshark:decision-notes-remove', { key: String(key || '') }),
  onDecisionNotesChanged: (callback) => {
    const listener = (_event, payload) => {
      if (typeof callback === 'function') callback(payload);
    };
    ipcRenderer.on('glassshark:decision-notes-changed', listener);
    return () => ipcRenderer.removeListener('glassshark:decision-notes-changed', listener);
  },
});
