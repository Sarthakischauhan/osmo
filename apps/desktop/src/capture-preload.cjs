const { contextBridge, ipcRenderer } = require('electron');

// The hidden capture window's only way out: it hears when main wants the screen streamed (and how), and sends frames
// that changed back. Channel names mirror session-contract.js (a sandboxed preload cannot import it);
// test/preload.test.js keeps the two equal. This page gets no session, window, input or computer-support calls.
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
