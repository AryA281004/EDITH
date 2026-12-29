const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('edithDesktop', {
  isDesktopApp: true,
  platform: process.platform,
  getStatus: () => ipcRenderer.invoke('edith:desktop-status'),
  captureDesktopFrame: () => ipcRenderer.invoke('edith:capture-desktop'),
  triggerEmergencyStop: (reason) => ipcRenderer.invoke('edith:emergency-stop', reason || 'Desktop UI Emergency Stop'),
  setOverlayVisible: (visible) => ipcRenderer.invoke('edith:set-overlay-visible', Boolean(visible)),
  hideLauncher: () => ipcRenderer.invoke('edith:hide-launcher'),
  toggleLauncher: (action) => ipcRenderer.invoke('edith:toggle-launcher', action || 'toggle_visibility'),
  openWorkspace: () => ipcRenderer.invoke('edith:open-workspace'),
  setOrbVisible: (visible) => ipcRenderer.invoke('edith:set-orb-visible', Boolean(visible)),
  getOrbVisible: () => ipcRenderer.invoke('edith:get-orb-visible'),
  onLauncherTrigger: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const handler = (_event, data) => callback(data || {});
    ipcRenderer.on('edith:launcher-trigger', handler);
    return () => ipcRenderer.removeListener('edith:launcher-trigger', handler);
  },
  openExternal: (url) => ipcRenderer.invoke('edith:open-external', String(url || '')),
});
