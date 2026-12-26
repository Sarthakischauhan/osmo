const { contextBridge, ipcRenderer } = require('electron');

const listen = (channel, callback) => {
  const listener = (_event, value) => callback(value);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};

contextBridge.exposeInMainWorld('osmoCapture', {
  frame: frame => ipcRenderer.invoke('capture:frame', frame),
  failed: reason => ipcRenderer.invoke('capture:failed', reason),
  onStart: callback => listen('capture:start', callback),
  onStop: callback => listen('capture:stop', () => callback()),
});
