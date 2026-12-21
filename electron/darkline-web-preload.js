const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('__bongDarkline', {
  initialDocument: () => ipcRenderer.invoke('darkline-web:initialDocument'),
  pickSaveTarget: payload => ipcRenderer.invoke('darkline-web:pickSaveTarget', payload || {}),
  writeTarget: (id, bytes) => ipcRenderer.invoke('darkline-web:writeTarget', id, bytes),
  readTarget: id => ipcRenderer.invoke('darkline-web:readTarget', id),
  close: () => ipcRenderer.invoke('darkline-web:requestClose')
})
