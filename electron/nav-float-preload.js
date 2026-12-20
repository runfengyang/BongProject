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
  contextMenu: () => ipcRenderer.send('nav-float:contextmenu'),
  menuOpen: size => ipcRenderer.send('nav-float:menuOpen', size || {}),
  menuAction: payload => ipcRenderer.send('nav-float:menuAction', payload || {}),
  onMenuMode: callback => {
    const listener = (_event, payload) => callback(payload || {})
    ipcRenderer.on('nav-float:menuMode', listener)
    return () => ipcRenderer.removeListener('nav-float:menuMode', listener)
  },
  onMenuLayout: callback => {
    const listener = (_event, payload) => callback(payload || {})
    ipcRenderer.on('nav-float:menuLayout', listener)
    return () => ipcRenderer.removeListener('nav-float:menuLayout', listener)
  },
  onHover: callback => {
    const listener = (_event, payload) => callback(payload || {})
    ipcRenderer.on('nav-float:hover', listener)
    return () => ipcRenderer.removeListener('nav-float:hover', listener)
  }
})
