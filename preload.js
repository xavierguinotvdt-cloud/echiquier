const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  get: (name, fallback) => ipcRenderer.invoke('store:get', name, fallback),
  set: (name, data) => ipcRenderer.invoke('store:set', name, data),
  openPGN: () => ipcRenderer.invoke('pgn:open'),
  savePGN: (text, suggested) => ipcRenderer.invoke('pgn:save', text, suggested)
});
