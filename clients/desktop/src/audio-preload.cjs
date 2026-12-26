const { contextBridge, ipcRenderer } = require('electron');

const listen = (channel, callback) => {
  const listener = (_event, value) => callback(value);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};

contextBridge.exposeInMainWorld('osmoAudio', {
  ready: () => ipcRenderer.invoke('audio:ready'),
  started: result => ipcRenderer.invoke('audio:started', result),
  frame: pcm16 => ipcRenderer.invoke('audio:frame', pcm16),
  bargeIn: () => ipcRenderer.invoke('audio:barge-in'),
  onStart: callback => listen('audio:start', callback),
  onStop: callback => listen('audio:stop', callback),
  onPlay: callback => listen('audio:play', callback),
  onFlush: callback => listen('audio:flush', callback),
  onMusic: callback => listen('audio:music', callback),
});
