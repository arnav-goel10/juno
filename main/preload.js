'use strict';
// Bridges a narrow, safe API into the renderer (window.juno) and overlay (window.junoOverlay).

const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, cb) {
  if (typeof cb !== 'function') return () => {};
  const handler = (_e, payload) => {
    try { cb(payload); } catch (err) { console.error('[juno] listener error', err); }
  };
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('juno', {
  getSession: () => ipcRenderer.invoke('juno:getSession'),
  runTool: (name, args) => ipcRenderer.invoke('juno:runTool', String(name || ''), args && typeof args === 'object' ? args : {}),
  resize: (size) => ipcRenderer.send('juno:resize', size || {}),
  onEvent: (cb) => subscribe('juno:event', cb),
  openExternal: (url) => ipcRenderer.send('juno:openExternal', String(url || '')),
  quit: () => ipcRenderer.send('juno:quit'),
  hide: () => ipcRenderer.send('juno:hide'),
  show: () => ipcRenderer.send('juno:show'),
  recordMode: (() => { try { return !!ipcRenderer.sendSync('juno:recordMode'); } catch { return false; } })(),
  audioChunk: (start, buf) => ipcRenderer.send('juno:audioChunk', { start, buf }),
  abort: () => ipcRenderer.send('juno:abort'),
  setMicState: (on) => ipcRenderer.send('juno:micState', !!on),
  trace: (rec) => ipcRenderer.send('juno:trace', rec && typeof rec === 'object' ? rec : { note: String(rec) }),
});

contextBridge.exposeInMainWorld('junoOverlay', {
  onOverlay: (cb) => subscribe('overlay', cb),
});
