const { contextBridge, ipcRenderer } = require('electron');

// The overlay window's only way in: it hears each action the agent is about to take on the screen, and when to clear.
// It sends nothing back and gets no session, window or computer-support calls. Channel names mirror session-contract.js
// (a sandboxed preload cannot import it); test/preload.test.js keeps the two equal.
const listen = (channel, callback) => {
  const listener = (_event, value) => callback(value);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};

contextBridge.exposeInMainWorld('osmoOverlay', {
  onAction: callback => listen('overlay:action', callback),
  onClear: callback => listen('overlay:clear', () => callback()),
});
