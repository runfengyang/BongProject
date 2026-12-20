const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('navFloat', {
  onState: callback => {
    const listener = (_event, state) => callback(state || {})
    ipcRenderer.on('nav-float:state', listener)
    return () => ipcRenderer.removeListener('nav-float:state', listener)
  },
  resize: (width, height) => ipcRenderer.send('nav-float:resize', { width, height }),
  dragMove: pos => ipcRenderer.send('nav-float:dragMove', pos || {}),
  dragEnd: () => ipcRenderer.send('nav-float:dragEnd'),
  click: () => ipcRenderer.send('nav-float:click'),
  contextMenu: () => ipcRenderer.send('nav-float:contextmenu')
})
