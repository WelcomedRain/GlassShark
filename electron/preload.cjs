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
  windowToggleFullscreen: () => ipcRenderer.invoke('glassshark:win-toggle-fullscreen'),
  windowRestore: () => ipcRenderer.invoke('glassshark:win-restore'),
  updateTrayBadge: (unreadAlertsCount, isSnoozed) =>
    ipcRenderer.invoke('glassshark:tray-badge', {
      unreadAlertsCount: Number(unreadAlertsCount) || 0,
      isSnoozed: Boolean(isSnoozed),
    }),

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
});
