const { contextBridge, ipcRenderer } = require('electron');

const listen = (channel, callback) => {
  const listener = (_event, value) => callback(value);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};

contextBridge.exposeInMainWorld('osmoOverlay', {
  onAction: callback => listen('overlay:action', callback),
  onClear: callback => listen('overlay:clear', () => callback()),
});
