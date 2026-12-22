const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('screenshotAPI', {
  loaded: () => ipcRenderer.send('screenshot:loaded'),
  shown: () => ipcRenderer.send('screenshot:shown'),
  focusWindow: () => ipcRenderer.send('screenshot:focus'),
  syncSelection: selection => ipcRenderer.send('screenshot:syncSelection', selection || null),
  confirm: selection => ipcRenderer.send('screenshot:confirm', selection),
  cancel: () => ipcRenderer.send('screenshot:cancel'),
  composed: bytes => ipcRenderer.send('screenshot:composed', bytes),
  final: (action, bytes) => ipcRenderer.send('screenshot:final', { action, bytes }),
  onInit: callback => {
    const listener = (_event, payload) => callback(payload || {})
    ipcRenderer.on('screenshot:init', listener)
    return () => ipcRenderer.removeListener('screenshot:init', listener)
  },
  onFrame: callback => {
    const listener = (_event, payload) => callback(payload || {})
    ipcRenderer.on('screenshot:frame', listener)
    return () => ipcRenderer.removeListener('screenshot:frame', listener)
  },
  onWindows: callback => {
    const listener = (_event, payload) => callback(payload || {})
    ipcRenderer.on('screenshot:windows', listener)
    return () => ipcRenderer.removeListener('screenshot:windows', listener)
  },
  onSync: callback => {
    const listener = (_event, payload) => callback(payload || {})
    ipcRenderer.on('screenshot:sync', listener)
    return () => ipcRenderer.removeListener('screenshot:sync', listener)
  },
  onCompose: callback => {
    const listener = (_event, payload) => callback(payload || {})
    ipcRenderer.on('screenshot:compose', listener)
    return () => ipcRenderer.removeListener('screenshot:compose', listener)
  }
})
