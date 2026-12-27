const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('bongTexcraft', {
  getProject: () => ipcRenderer.invoke('texcraft:bridge:project'),
  compile: job => ipcRenderer.invoke('texcraft:bridge:compile', job),
  saveSnapshot: snapshot => ipcRenderer.invoke('texcraft:bridge:saveSnapshot', snapshot),
  setComments: comments => ipcRenderer.invoke('texcraft:bridge:comments', comments),
  setReviews: record => ipcRenderer.invoke('texcraft:bridge:reviews', record),
  reviewAction: input => ipcRenderer.invoke('texcraft:reviewAction', input || {}),
  onReviewState: callback => {
    const listener = (_event, payload) => callback(payload || {})
    ipcRenderer.on('texcraft:reviewState', listener)
    return () => ipcRenderer.removeListener('texcraft:reviewState', listener)
  },
  onLayout: callback => {
    const listener = (_event, layout) => callback(layout)
    ipcRenderer.on('texcraft:layout', listener)
    return () => ipcRenderer.removeListener('texcraft:layout', listener)
  },
  onSyncRequest: callback => {
    const listener = () => callback()
    ipcRenderer.on('texcraft:sync', listener)
    return () => ipcRenderer.removeListener('texcraft:sync', listener)
  },
  aiEdit: job => ipcRenderer.invoke('texcraft:bridge:aiEdit', job),
  aiAbort: () => ipcRenderer.invoke('texcraft:bridge:aiAbort'),
  openOverleaf: () => ipcRenderer.invoke('texcraft:bridge:openOverleaf'),
  fontFilesSync: () => ipcRenderer.sendSync('texcraft:bridge:fontFilesSync'),
  themeSync: () => ipcRenderer.sendSync('texcraft:bridge:themeSync'),
  texInfoSync: () => ipcRenderer.sendSync('texcraft:bridge:texInfoSync'),
  missingPkgsSync: () => ipcRenderer.sendSync('texcraft:bridge:missingPkgsSync'),
  pkgStatusSync: () => ipcRenderer.sendSync('texcraft:bridge:pkgStatusSync'),
  installPkg: name => ipcRenderer.invoke('texcraft:bridge:installPkg', String(name || '')),
  aiSettingsSync: () => ipcRenderer.sendSync('texcraft:bridge:aiSettingsSync'),
  aiSettingsSetSync: input => ipcRenderer.sendSync('texcraft:bridge:aiSettingsSetSync', input || {}),
  aiModelsSync: () => ipcRenderer.sendSync('texcraft:bridge:aiModelsSync'),
  overleafSettingsSync: () => ipcRenderer.sendSync('texcraft:bridge:overleafSettingsSync'),
  overleafActionSync: input => ipcRenderer.sendSync('texcraft:bridge:overleafActionSync', input || {}),
  foldersSync: () => ipcRenderer.sendSync('texcraft:bridge:foldersSync'),
  folderOpen: root => ipcRenderer.invoke('texcraft:bridge:folderOpen', String(root || '')),
  folderPinSync: input => ipcRenderer.sendSync('texcraft:bridge:folderPinSync', input || {}),
  folderUnpinSync: root => ipcRenderer.sendSync('texcraft:bridge:folderUnpinSync', String(root || '')),
  folderHideSync: root => ipcRenderer.sendSync('texcraft:bridge:folderHideSync', String(root || '')),
  formulaStartSync: payload => ipcRenderer.sendSync('texcraft:bridge:formulaStartSync', payload || {}),
  formulaPollSync: id => ipcRenderer.sendSync('texcraft:bridge:formulaPollSync', String(id || '')),
  onAi: callback => {
    const listener = (_event, payload) => callback(payload || {})
    ipcRenderer.on('texcraft:ai', listener)
    return () => ipcRenderer.removeListener('texcraft:ai', listener)
  },
  onExternal: callback => {
    const listener = (_event, payload) => callback(payload || null)
    ipcRenderer.on('texcraft:external', listener)
    return () => ipcRenderer.removeListener('texcraft:external', listener)
  }
})
