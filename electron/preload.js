const { contextBridge, ipcRenderer, webUtils } = require('electron')

// 同一窗口内主工作台/分身（以及同项目的多个视图）通过这个事件在每次领域写入成功后互相通知，
// 详细说明见 src/utils/live-sync.mjs。
const LIVE_MUTATIONS = {
  project: [
    'saveProject', 'exploreProject', 'setProjectFocus'
  ],
  notes: [
    'createBongmasterNote', 'updateBongmasterNote', 'deleteBongmasterNote', 'restoreBongmasterNote',
    'createBongmasterCategory', 'deleteBongmasterCategory'
  ],
  literature: [
    'createLiteratureCollection', 'deleteLiteratureCollection', 'saveLiteratureItem', 'setLiteratureCollections',
    'deleteLiteratureItem', 'attachLiteratureFile', 'attachLiteraturePath', 'detachLiteratureAttachment', 'renameLiteratureAttachment',
    'importLiteratureBib', 'importLiteratureBibPath', 'importLiteraturePdf', 'restoreLiteratureItem', 'restoreLiteratureCollection', 'saveLiteraturePdfFile'
  ],
  tasks: [
    'createBongmasterTask', 'deleteBongmasterTask', 'setBongmasterTaskCompleted', 'updateBongmasterTask',
    'createBongmasterSubtask', 'updateBongmasterSubtask', 'deleteBongmasterSubtask', 'addBongmasterAttachment', 'deleteBongmasterAttachment',
    'createLocalTask', 'updateLocalTask', 'deleteLocalTask', 'setLocalTaskCompleted', 'createLocalSubtask', 'updateLocalSubtask',
    'deleteLocalSubtask', 'addLocalAttachment', 'deleteLocalAttachment',
    'createBongmasterFormalTask', 'updateBongmasterFormalTask', 'deleteBongmasterFormalTask',
    'createBongmasterEvent', 'updateBongmasterEvent', 'deleteBongmasterEvent'
  ],
  assets: [
    'linkSource', 'reconnectSource', 'unlinkSource', 'refreshSources', 'createAssetFolder', 'moveAssetEntry', 'renameAssetEntry',
    'compressAssetEntry', 'trashAssetEntry', 'undoAssetOperation', 'copyAssetEntry', 'importExternalAssets', 'linkExternalAssets',
    'pullAssetEntry', 'writeWorkbenchFile'
  ]
}

function liveProjectId(args) {
  const first = args[0]
  if (first && typeof first === 'object') return first.id
  return first
}

function emitLiveMutation(entity, args) {
  const id = Number(liveProjectId(args))
  if (!Number.isSafeInteger(id) || id <= 0) return
  try {
    window.dispatchEvent(new CustomEvent('bp:live-mutation', { detail: JSON.stringify({ projectId: id, entity }) }))
  } catch { /* 事件派发失败不影响写入结果 */ }
}

function attachLiveSync(api) {
  const entityByName = new Map()
  for (const [entity, names] of Object.entries(LIVE_MUTATIONS)) {
    for (const name of names) entityByName.set(name, entity)
  }
  for (const [name, entity] of entityByName) {
    const original = api[name]
    if (typeof original !== 'function') continue
    api[name] = (...args) => {
      const result = original(...args)
      if (!result || typeof result.then !== 'function') return result
      return result.then(value => {
        emitLiveMutation(entity, args)
        return value
      })
    }
  }
  return api
}


const HUB_WRITE_METHODS = new Set([
  'createTask', 'updateTask', 'createReminder', 'updateReminder', 'toggleReminderComplete', 'duplicateReminder',
  'moveRemindersToList', 'createCalendarEvent', 'updateCalendarEvent', 'checkInWork', 'checkOutWork', 'pauseWork', 'resumeWork', 'saveWorkAttendance', 'deleteWorkAttendance', 'createHabitCheckin', 'updateHabitCheckin', 'deleteHabitCheckin'
])
function invokeHub(method, ...args) {
  const promise = ipcRenderer.invoke(`hub:${method}`, ...args)
  if (!HUB_WRITE_METHODS.has(method)) return promise
  return promise.then(result => {
    try {
      const row = result?.reminder || result?.task || result
      const pid = Number(row?.project_id)
      if (Number.isSafeInteger(pid) && pid > 0) {
        window.dispatchEvent(new CustomEvent('bp:live-mutation', { detail: JSON.stringify({ projectId: pid, entity: 'tasks' }) }))
      }
    } catch { /* 实时通知失败不影响写入结果 */ }
    return result
  })
}

const electronAPI = {
  hubTools: {
    overview: () => ipcRenderer.invoke('hubTools:overview'),
    skillsCatalog: (options) => ipcRenderer.invoke('hubTools:skillsCatalog', options || {}),
    installSkill: entry => ipcRenderer.invoke('hubTools:installSkill', entry || {}),
    deleteSkill: (id, kind) => ipcRenderer.invoke('hubTools:deleteSkill', id, kind),
    setSkillEnabled: (id, enabled, kind) => ipcRenderer.invoke('hubTools:setSkillEnabled', id, enabled, kind),
    importHermes: options => ipcRenderer.invoke('hubTools:importHermes', options || {}),
    pluginsMarket: options => ipcRenderer.invoke('hubTools:pluginsMarket', options || {}),
    pluginsOverview: () => ipcRenderer.invoke('hubTools:pluginsOverview'),
    installPlugin: spec => ipcRenderer.invoke('hubTools:installPlugin', spec),
    removePlugin: spec => ipcRenderer.invoke('hubTools:removePlugin', spec),
    setPluginEnabled: input => ipcRenderer.invoke('hubTools:setPluginEnabled', input || {}),
    mcpsOverview: () => ipcRenderer.invoke('hubTools:mcpsOverview'),
    saveMcp: input => ipcRenderer.invoke('hubTools:saveMcp', input || {}),
    removeMcp: name => ipcRenderer.invoke('hubTools:removeMcp', name),
    toggleMcp: input => ipcRenderer.invoke('hubTools:toggleMcp', input || {}),
    toolsetsOverview: () => ipcRenderer.invoke('hubTools:toolsetsOverview'),
    setToolsetPermission: input => ipcRenderer.invoke('hubTools:setToolsetPermission', input || {}),
    repairPlugin: input => ipcRenderer.invoke('hubTools:repairPlugin', input || {}),
    libraryItems: options => ipcRenderer.invoke('hubTools:libraryItems', options || {}),
    librarySetHidden: input => ipcRenderer.invoke('hubTools:librarySetHidden', input || {}),
    aiProfile: () => ipcRenderer.invoke('hubTools:aiProfile'),
    openSkillsDir: kind => ipcRenderer.invoke('hubTools:openSkillsDir', kind)
  },
  hub: {
    getAllProjects: (...args) => invokeHub('getAllProjects', ...args),
    getProjectById: (...args) => invokeHub('getProjectById', ...args),
    getProjectCwds: (...args) => invokeHub('getProjectCwds', ...args),
    getAllTasks: (...args) => invokeHub('getAllTasks', ...args),
    getTasksByProjectId: (...args) => invokeHub('getTasksByProjectId', ...args),
    createTask: (...args) => invokeHub('createTask', ...args),
    updateTask: (...args) => invokeHub('updateTask', ...args),
    deleteTask: (...args) => invokeHub('deleteTask', ...args),
    recordTaskCompletion: (...args) => invokeHub('recordTaskCompletion', ...args),
    restoreEntities: (...args) => invokeHub('restoreEntities', ...args),
    getReminderLists: (...args) => invokeHub('getReminderLists', ...args),
    createReminderList: (...args) => invokeHub('createReminderList', ...args),
    updateReminderList: (...args) => invokeHub('updateReminderList', ...args),
    deleteReminderList: (...args) => invokeHub('deleteReminderList', ...args),
    reorderReminderLists: (...args) => invokeHub('reorderReminderLists', ...args),
    getReminderSections: (...args) => invokeHub('getReminderSections', ...args),
    createReminderSection: (...args) => invokeHub('createReminderSection', ...args),
    updateReminderSection: (...args) => invokeHub('updateReminderSection', ...args),
    deleteReminderSection: (...args) => invokeHub('deleteReminderSection', ...args),
    restoreReminderSection: (...args) => invokeHub('restoreReminderSection', ...args),
    getReminders: (...args) => invokeHub('getReminders', ...args),
    createReminder: (...args) => invokeHub('createReminder', ...args),
    updateReminder: (...args) => invokeHub('updateReminder', ...args),
    toggleReminderComplete: (...args) => invokeHub('toggleReminderComplete', ...args),
    deleteReminder: (...args) => invokeHub('deleteReminder', ...args),
    restoreReminders: (...args) => invokeHub('restoreReminders', ...args),
    purgeReminder: (...args) => invokeHub('purgeReminder', ...args),
    duplicateReminder: (...args) => invokeHub('duplicateReminder', ...args),
    reorderReminders: (...args) => invokeHub('reorderReminders', ...args),
    moveRemindersToList: (...args) => invokeHub('moveRemindersToList', ...args),
    clearCompletedReminders: (...args) => invokeHub('clearCompletedReminders', ...args),
    getRecentlyDeletedReminders: (...args) => invokeHub('getRecentlyDeletedReminders', ...args),
    getDailySubtasks: (...args) => invokeHub('getDailySubtasks', ...args),
    getDailySubtasksByTaskIds: (...args) => invokeHub('getDailySubtasksByTaskIds', ...args),
    createDailySubtask: (...args) => invokeHub('createDailySubtask', ...args),
    updateDailySubtask: (...args) => invokeHub('updateDailySubtask', ...args),
    deleteDailySubtask: (...args) => invokeHub('deleteDailySubtask', ...args),
    reorderDailySubtasks: (...args) => invokeHub('reorderDailySubtasks', ...args),
    getReminderAttachments: (...args) => invokeHub('getReminderAttachments', ...args),
    addReminderAttachment: (...args) => invokeHub('addReminderAttachment', ...args),
    pickReminderAttachment: (...args) => invokeHub('pickReminderAttachment', ...args),
    addReminderAttachmentFile: (...args) => invokeHub('addReminderAttachmentFile', ...args),
    openReminderAttachment: (...args) => invokeHub('openReminderAttachment', ...args),
    deleteReminderAttachment: (...args) => invokeHub('deleteReminderAttachment', ...args),
    getDailyTaskHistoryStats: (...args) => invokeHub('getDailyTaskHistoryStats', ...args),
    getCalendarData: (...args) => invokeHub('getCalendarData', ...args),
    createCalendarEvent: (...args) => invokeHub('createCalendarEvent', ...args),
    updateCalendarEvent: (...args) => invokeHub('updateCalendarEvent', ...args),
    deleteCalendarEvent: (...args) => invokeHub('deleteCalendarEvent', ...args),
    restoreCalendarEvents: (...args) => invokeHub('restoreCalendarEvents', ...args),
    createCalendar: (...args) => invokeHub('createCalendar', ...args),
    updateCalendar: (...args) => invokeHub('updateCalendar', ...args),
    deleteCalendar: (...args) => invokeHub('deleteCalendar', ...args),
    saveIcsFile: (...args) => invokeHub('saveIcsFile', ...args),
    getMacSyncRecords: (...args) => invokeHub('getMacSyncRecords', ...args),
    saveMacSyncRecords: (...args) => invokeHub('saveMacSyncRecords', ...args),
    deleteMacSyncRecords: (...args) => invokeHub('deleteMacSyncRecords', ...args),
    pullCalendarFromMac: (...args) => invokeHub('pullCalendarFromMac', ...args),
    applyMacCalendarChanges: (...args) => invokeHub('applyMacCalendarChanges', ...args),
    syncRemindersWithMac: (...args) => invokeHub('syncRemindersWithMac', ...args),
    getAllHabits: (...args) => invokeHub('getAllHabits', ...args),
    createHabit: (...args) => invokeHub('createHabit', ...args),
    updateHabit: (...args) => invokeHub('updateHabit', ...args),
    deleteHabit: (...args) => invokeHub('deleteHabit', ...args),
    archiveHabit: (...args) => invokeHub('archiveHabit', ...args),
    getAllCheckins: (...args) => invokeHub('getAllCheckins', ...args),
    getHabitCheckins: (...args) => invokeHub('getHabitCheckins', ...args),
    getCheckinByDate: (...args) => invokeHub('getCheckinByDate', ...args),
    createHabitCheckin: (...args) => invokeHub('createHabitCheckin', ...args),
    updateHabitCheckin: (...args) => invokeHub('updateHabitCheckin', ...args),
    deleteHabitCheckin: (...args) => invokeHub('deleteHabitCheckin', ...args),
    getWorkAttendanceRange: (...args) => invokeHub('getWorkAttendanceRange', ...args),
    getWorkAttendanceSettings: (...args) => invokeHub('getWorkAttendanceSettings', ...args),
    saveWorkAttendanceSettings: (...args) => invokeHub('saveWorkAttendanceSettings', ...args),
    checkInWork: (...args) => invokeHub('checkInWork', ...args),
    checkOutWork: (...args) => invokeHub('checkOutWork', ...args),
    pauseWork: (...args) => invokeHub('pauseWork', ...args),
    resumeWork: (...args) => invokeHub('resumeWork', ...args),
    saveWorkAttendance: (...args) => invokeHub('saveWorkAttendance', ...args),
    deleteWorkAttendance: (...args) => invokeHub('deleteWorkAttendance', ...args),
    openExternal: url => ipcRenderer.invoke('hub:openExternal', url),
    openPath: p => ipcRenderer.invoke('hub:openPath', p),
    readClipboardText: () => ipcRenderer.invoke('hub:readClipboardText'),
    writeClipboardText: text => ipcRenderer.invoke('hub:writeClipboardText', text),
    platform: process.platform,
    onChanged: callback => {
      const listener = (_event, payload) => callback(payload)
      ipcRenderer.on('hub:changed', listener)
      return () => ipcRenderer.removeListener('hub:changed', listener)
    }
  },

  getProjects: () => ipcRenderer.invoke('project:getAll'),
  getProject: projectId => ipcRenderer.invoke('project:get', projectId),
  saveProject: input => ipcRenderer.invoke('project:save', input),
  getProjectActivity: (projectId, days) => ipcRenderer.invoke('project:activity', projectId, days),
  exploreProject: (projectId, action, reason) => ipcRenderer.invoke('project:explore', projectId, action, reason),
  setProjectFocus: (projectId, focused) => ipcRenderer.invoke('project:focus', projectId, focused),
  getWorkspace: projectId => ipcRenderer.invoke('asset:getWorkspace', projectId),
  getTree: projectId => ipcRenderer.invoke('asset:getTree', projectId),
  getDirectory: (projectId, sourceId, path, options) => ipcRenderer.invoke('asset:getDirectory', projectId, sourceId, path, options),
  searchAssets: (projectId, query, options) => ipcRenderer.invoke('asset:search', projectId, query, options),
  recordAssetVisit: (target, isDir) => ipcRenderer.invoke('asset:recordVisit', target, Boolean(isDir)),
  assetFolderSize: (projectId, sourceId, path) => ipcRenderer.invoke('asset:folderSize', projectId, sourceId, path || ''),
  localFolderSize: target => ipcRenderer.invoke('asset:localFolderSize', target),
  cancelAssetFolderSize: (projectId, sourceId, path) => ipcRenderer.invoke('asset:cancelFolderSize', projectId, sourceId, path || ''),
  watchAssets: (projectId, sourceId, relativePath) => ipcRenderer.invoke('asset:watchStart', projectId, sourceId, relativePath || ''),
  unwatchAssets: id => ipcRenderer.invoke('asset:watchStop', id),
  onAssetWatchEvent: callback => {
    const listener = (_event, payload) => callback(payload)
    ipcRenderer.on('asset:watchEvent', listener)
    return () => ipcRenderer.removeListener('asset:watchEvent', listener)
  },
  getAsset: (projectId, assetId) => ipcRenderer.invoke('asset:getAsset', projectId, assetId),
  getFolderSummary: (projectId, sourceId, path) => ipcRenderer.invoke('asset:folderSummary', projectId, sourceId, path),
  hasOnlineFiles: (projectId, sourceId, path) => ipcRenderer.invoke('asset:hasOnlineFiles', projectId, sourceId, path),
  getSubtree: (projectId, sourceId, path) => ipcRenderer.invoke('asset:getSubtree', projectId, sourceId, path),
  listAssets: (projectId, filter) => ipcRenderer.invoke('asset:list', projectId, filter),
  checkSources: projectId => ipcRenderer.invoke('asset:checkSources', projectId),
  refreshSources: (projectId, sourceId) => ipcRenderer.invoke('asset:refresh', projectId, sourceId),
  linkSource: (projectId, kind) => ipcRenderer.invoke('asset:link', projectId, kind),
  reconnectSource: (projectId, sourceId) => ipcRenderer.invoke('asset:reconnect', projectId, sourceId),
  unlinkSource: (projectId, sourceId) => ipcRenderer.invoke('asset:unlink', projectId, sourceId),
  openAsset: (projectId, assetId, mode) => ipcRenderer.invoke('asset:open', projectId, assetId, mode),
  getAssetIcons: (projectId, assetIds) => ipcRenderer.invoke('asset:icons', projectId, assetIds),
  pullAssetEntry: (projectId, input) => ipcRenderer.invoke('asset:pull', projectId, input),
  copyAssetEntry: (projectId, input) => ipcRenderer.invoke('asset:copyEntry', projectId, input),
  importExternalAssets: (projectId, input) => ipcRenderer.invoke('asset:importExternal', projectId, input),
  linkExternalAssets: (projectId, paths) => ipcRenderer.invoke('asset:linkExternal', projectId, paths),
  onAssetSourceScan: callback => {
    const listener = (_event, payload) => callback(payload)
    ipcRenderer.on('asset:sourceScan', listener)
    return () => ipcRenderer.removeListener('asset:sourceScan', listener)
  },
  inspectLocalPaths: paths => ipcRenderer.invoke('local:inspectPaths', paths),
  readLocalDirectory: path => ipcRenderer.invoke('local:readDirectory', path),
  openLocalPath: path => ipcRenderer.invoke('local:openPath', path),
  pickLocalDirectory: defaultPath => ipcRenderer.invoke('local:pickDirectory', defaultPath || ''),
  createLocalFolder: defaultPath => ipcRenderer.invoke('local:createFolder', defaultPath || ''),
  projectDefaultParent: () => ipcRenderer.invoke('local:projectDefaultParent'),
  makeProjectFolder: (parentPath, name) => ipcRenderer.invoke('local:makeProjectFolder', parentPath, name),
  revealLocalPath: path => ipcRenderer.invoke('local:revealPath', path),
  copyLocalInto: (targetPath, paths) => ipcRenderer.invoke('local:copyInto', targetPath, paths),
  createAssetFolder: (projectId, input) => ipcRenderer.invoke('asset:createFolder', projectId, input),
  moveAssetEntry: (projectId, input) => ipcRenderer.invoke('asset:moveEntry', projectId, input),
  renameAssetEntry: (projectId, input) => ipcRenderer.invoke('asset:renameEntry', projectId, input),
  compressAssetEntry: (projectId, input) => ipcRenderer.invoke('asset:compressEntry', projectId, input),
  revealAssetEntry: (projectId, input) => ipcRenderer.invoke('asset:revealEntry', projectId, input),
  shareServices: paths => ipcRenderer.invoke('asset:shareServices', paths),
  shareService: input => ipcRenderer.invoke('asset:shareService', input),
  resolveAssetPath: (projectId, href, baseDir = '') => ipcRenderer.invoke('asset:resolvePath', projectId, href, baseDir),
  trashAssetEntry: (projectId, input) => ipcRenderer.invoke('asset:trashEntry', projectId, input),
  undoAssetOperation: (projectId, token) => ipcRenderer.invoke('asset:undoOperation', projectId, token),
  listLiteratureCollections: projectId => ipcRenderer.invoke('literature:listCollections', projectId),
  createLiteratureCollection: (projectId, name) => ipcRenderer.invoke('literature:createCollection', projectId, name),
  deleteLiteratureCollection: (projectId, collectionId) => ipcRenderer.invoke('literature:deleteCollection', projectId, collectionId),
  listLiterature: projectId => ipcRenderer.invoke('literature:list', projectId),
  saveLiteratureItem: (projectId, input) => ipcRenderer.invoke('literature:save', projectId, input),
  setLiteratureCollections: (projectId, itemIds, collectionIds, mode) => ipcRenderer.invoke('literature:setCollections', projectId, itemIds, collectionIds, mode),
  deleteLiteratureItem: (projectId, itemId) => ipcRenderer.invoke('literature:delete', projectId, itemId),
  attachLiteratureFile: (projectId, itemId) => ipcRenderer.invoke('literature:attach', projectId, itemId),
  attachLiteraturePath: (projectId, itemId, filePath, name) => ipcRenderer.invoke('literature:attachPath', projectId, itemId, filePath, name),
  detachLiteratureAttachment: (projectId, itemId, attachmentId) => ipcRenderer.invoke('literature:detach', projectId, itemId, attachmentId),
  renameLiteratureAttachment: (projectId, itemId, attachmentId, name) => ipcRenderer.invoke('literature:renameAttachment', projectId, itemId, attachmentId, name),
  previewLiteraturePdfFile: (projectId, ref) => ipcRenderer.invoke('literature:previewPdfFile', projectId, ref),
  saveLiteraturePdfFile: (projectId, ref, options) => ipcRenderer.invoke('literature:savePdfFile', projectId, ref, options || {}),
  exportLiteratureBib: (projectId, itemIds) => ipcRenderer.invoke('literature:exportBib', projectId, itemIds),
  importLiteratureBib: (projectId, collectionId) => ipcRenderer.invoke('literature:importBib', projectId, collectionId),
  importLiteratureBibPath: (projectId, filePath, collectionId) => ipcRenderer.invoke('literature:importBibPath', projectId, filePath, collectionId),
  importLiteraturePdf: (projectId, filePath, collectionId) => ipcRenderer.invoke('literature:importPdf', projectId, filePath, collectionId),
  restoreLiteratureItem: (projectId, itemId) => ipcRenderer.invoke('literature:restore', projectId, itemId),
  restoreLiteratureCollection: (projectId, collectionId) => ipcRenderer.invoke('literature:restoreCollection', projectId, collectionId),
  openLiteratureAttachment: (projectId, itemId, mode, attachmentId) => ipcRenderer.invoke('literature:openAttachment', projectId, itemId, mode, attachmentId),
  listPdfMarks: (projectId, filePath) => ipcRenderer.invoke('pdfMarks:list', projectId, filePath),
  savePdfMark: (projectId, input) => ipcRenderer.invoke('pdfMarks:save', projectId, input),
  updatePdfMark: (projectId, markId, input) => ipcRenderer.invoke('pdfMarks:update', projectId, markId, input),
  deletePdfMark: (projectId, markId) => ipcRenderer.invoke('pdfMarks:delete', projectId, markId),
  pdfQuery: (projectId, ref, method, params) => ipcRenderer.invoke('pdf:query', projectId, ref, method, params),
  pdfEdit: (projectId, ref, method, params) => ipcRenderer.invoke('pdf:edit', projectId, ref, method, params),
  pdfConvert: (projectId, ref, format, pages) => ipcRenderer.invoke('pdf:convert', projectId, ref, format, pages),
  pdfMerge: (projectId, ref) => ipcRenderer.invoke('pdf:merge', projectId, ref),
  pdfOcr: (projectId, ref, languages) => ipcRenderer.invoke('pdf:ocr', projectId, ref, languages),
  pdfOcrText: (projectId, ref, languages) => ipcRenderer.invoke('pdf:ocrText', projectId, ref, languages),
  pdfOcrStatus: () => ipcRenderer.invoke('pdf:ocrStatus'),
  pdfOcrModelsPick: () => ipcRenderer.invoke('pdf:ocrModelsPick'),
  pdfReveal: filePath => ipcRenderer.invoke('pdf:reveal', filePath),
  editPdfWithDarkline: (projectId, ref) => ipcRenderer.invoke('darkline:editPdf', projectId, ref),
  darklineWeb: {
    open: (projectId, ref, bounds) => ipcRenderer.invoke('darkline-web:open', projectId, ref, bounds),
    setBounds: bounds => ipcRenderer.invoke('darkline-web:setBounds', bounds),
    close: () => ipcRenderer.invoke('darkline-web:close'),
    onSaved: callback => {
      const listener = (_event, payload) => callback(payload)
      ipcRenderer.on('darkline-web:saved', listener)
      return () => ipcRenderer.removeListener('darkline-web:saved', listener)
    },
    onClosed: callback => {
      const listener = () => callback()
      ipcRenderer.on('darkline-web:closed', listener)
      return () => ipcRenderer.removeListener('darkline-web:closed', listener)
    }
  },
  onOpenPdfEditor: callback => {
    const listener = (_event, payload) => callback(payload)
    ipcRenderer.on('pdf-editor:open', listener)
    return () => ipcRenderer.removeListener('pdf-editor:open', listener)
  },
  texcraft: {
    status: () => ipcRenderer.invoke('texcraft:status'),
    open: input => ipcRenderer.invoke('texcraft:open', input || {}),
    setBounds: (bounds, input) => ipcRenderer.invoke('texcraft:setBounds', bounds || {}, input || {}),
    show: input => ipcRenderer.invoke('texcraft:show', input || null),
    hide: input => ipcRenderer.invoke('texcraft:hide', input || null),
    syncFromDisk: () => ipcRenderer.invoke('texcraft:syncFromDisk'),
    onComments: callback => {
      const listener = (_event, payload) => callback(payload || {})
      ipcRenderer.on('texcraft:comments', listener)
      return () => ipcRenderer.removeListener('texcraft:comments', listener)
    },
    onError: callback => {
      const listener = (_event, payload) => callback(payload || {})
      ipcRenderer.on('texcraft:error', listener)
      return () => ipcRenderer.removeListener('texcraft:error', listener)
    },
    onOverleafOpen: callback => {
      const listener = () => callback()
      ipcRenderer.on('texcraft:openOverleaf', listener)
      return () => ipcRenderer.removeListener('texcraft:openOverleaf', listener)
    },
    onContext: callback => {
      const listener = (_event, payload) => callback(payload || {})
      ipcRenderer.on('texcraft:context', listener)
      return () => ipcRenderer.removeListener('texcraft:context', listener)
    },
    onCompileStatus: callback => {
      const listener = (_event, payload) => callback(payload || {})
      ipcRenderer.on('texcraft:compile-status', listener)
      return () => ipcRenderer.removeListener('texcraft:compile-status', listener)
    },
    onAiStatus: callback => {
      const listener = (_event, payload) => callback(payload || {})
      ipcRenderer.on('texcraft:ai-status', listener)
      return () => ipcRenderer.removeListener('texcraft:ai-status', listener)
    },
    aiSettings: () => ipcRenderer.invoke('texcraft:aiSettingsGet'),
    setAiSettings: input => ipcRenderer.invoke('texcraft:aiSettingsSet', input || {}),
    setTheme: input => ipcRenderer.invoke('texcraft:setTheme', input || {}),
    setLayout: layout => ipcRenderer.invoke('texcraft:setLayout', String(layout || 'split'))
  },
  latex: {
    overleafState: () => ipcRenderer.invoke('latex:overleafState'),
    overleafProjects: origin => ipcRenderer.invoke('latex:overleafProjects', origin),
    overleafBrowsers: origin => ipcRenderer.invoke('latex:overleafBrowsers', origin),
    overleafSignIn: input => ipcRenderer.invoke('latex:overleafSignIn', input || {}),
    overleafCompare: (papilotId, url) => ipcRenderer.invoke('latex:overleafCompare', papilotId, url),
    overleafLink: (papilotId, input) => ipcRenderer.invoke('latex:overleafLink', papilotId, input || {}),
    overleafUnlink: papilotId => ipcRenderer.invoke('latex:overleafUnlink', papilotId),
    overleafRetry: papilotId => ipcRenderer.invoke('latex:overleafRetry', papilotId),
    overleafConflict: (papilotId, conflict, action) => ipcRenderer.invoke('latex:overleafConflict', papilotId, conflict, action),
    overleafCookies: () => ipcRenderer.invoke('latex:overleafCookies'),
    overleafLoginStart: () => ipcRenderer.invoke('latex:overleafLoginStart'),
    overleafLoginStop: () => ipcRenderer.invoke('latex:overleafLoginStop'),
    overleafSignOut: () => ipcRenderer.invoke('latex:overleafSignOut'),
    overleafSettings: () => ipcRenderer.invoke('latex:overleafSettings'),
    overleafImport: (projectId, url) => ipcRenderer.invoke('latex:overleafImport', projectId, url),
    overleafReviewAction: (projectId, input) => ipcRenderer.invoke('latex:overleafReviewAction', projectId, input || {}),
    overleafTrackedChanges: (projectId, fresh) => ipcRenderer.invoke('latex:overleafTrackedChanges', projectId, Boolean(fresh)),
    onOverleafChanged: callback => {
      const listener = () => callback()
      ipcRenderer.on('texcraft:overleafChanged', listener)
      return () => ipcRenderer.removeListener('texcraft:overleafChanged', listener)
    }
  },
  getWorkbench: projectId => ipcRenderer.invoke('workbench:get', projectId),
  saveWorkbench: (projectId, input) => ipcRenderer.invoke('workbench:save', projectId, input),
  readWorkbenchFile: (projectId, ref) => ipcRenderer.invoke('workbench:read', projectId, ref),
  resolveWorkbenchFile: (projectId, ref) => ipcRenderer.invoke('workbench:resolve', projectId, ref),
  writeWorkbenchFile: (projectId, ref, data) => ipcRenderer.invoke('workbench:write', projectId, ref, data),
  watchWorkbenchPath: (target, kind) => ipcRenderer.invoke('workbench:watch', target, kind),
  unwatchWorkbenchPath: id => ipcRenderer.invoke('workbench:unwatch', id),
  onWorkbenchPathChanged: callback => {
    const listener = (_event, payload) => callback(payload)
    ipcRenderer.on('workbench:path-changed', listener)
    return () => ipcRenderer.removeListener('workbench:path-changed', listener)
  },
  openExternalUrl: url => ipcRenderer.invoke('shell:openExternal', url),
  readClipboardText: () => ipcRenderer.invoke('app:clipboard:readText'),
  writeClipboardText: text => ipcRenderer.invoke('app:clipboard:writeText', text),
  readClipboardFilePaths: () => ipcRenderer.invoke('app:clipboard:readFilePaths'),
  getAppVersion: () => ipcRenderer.invoke('update:version'),
  startScreenshot: options => ipcRenderer.invoke('screenshot:start', options || {}),
  onScreenshotDone: callback => {
    const listener = (_event, payload) => callback(payload || {})
    ipcRenderer.on('screenshot:done', listener)
    return () => ipcRenderer.removeListener('screenshot:done', listener)
  },
  onScreenshotSaveRequest: callback => {
    const listener = (_event, payload) => callback(payload || {})
    ipcRenderer.on('screenshot:saveRequest', listener)
    return () => ipcRenderer.removeListener('screenshot:saveRequest', listener)
  },
  finishScreenshotSave: payload => {
    ipcRenderer.send('screenshot:saveResult', payload || {})
    return true
  },
  checkForUpdates: force => ipcRenderer.invoke('update:check', Boolean(force)),
  downloadUpdate: () => ipcRenderer.invoke('update:download'),
  installLocalUpdate: () => ipcRenderer.invoke('update:installLocal'),
  onUpdateProgress: callback => {
    const listener = (_event, payload) => callback(payload)
    ipcRenderer.on('update:progress', listener)
    return () => ipcRenderer.removeListener('update:progress', listener)
  },
  onUpdateOpen: callback => {
    const listener = () => callback()
    ipcRenderer.on('update:open', listener)
    return () => ipcRenderer.removeListener('update:open', listener)
  },
  onUpdateAvailable: callback => {
    const listener = (_event, payload) => callback(payload)
    ipcRenderer.on('update:available', listener)
    return () => ipcRenderer.removeListener('update:available', listener)
  },
  onDataTransferProgress: callback => {
    const listener = (_event, payload) => callback(payload || {})
    ipcRenderer.on('data:transfer-progress', listener)
    return () => ipcRenderer.removeListener('data:transfer-progress', listener)
  },
  submissions: {
    list: () => ipcRenderer.invoke('submission:list'),
    save: patch => ipcRenderer.invoke('submission:save', patch),
    remove: id => ipcRenderer.invoke('submission:remove', id),
    addLink: (url, projectId) => ipcRenderer.invoke('submission:addLink', url, projectId || null),
    openUrl: url => ipcRenderer.invoke('submission:openUrl', url),
    login: (platform, site) => ipcRenderer.invoke('submission:accountLogin', platform, site || ''),
    logout: platform => ipcRenderer.invoke('submission:accountLogout', platform),
    refresh: platform => ipcRenderer.invoke('submission:refresh', platform || null),
    onChanged: callback => {
      const listener = () => callback()
      ipcRenderer.on('submission:changed', listener)
      return () => ipcRenderer.removeListener('submission:changed', listener)
    }
  },
  browser: {
    show: input => ipcRenderer.invoke('browser:show', input),
    navigate: input => ipcRenderer.invoke('browser:navigate', input),
    action: input => ipcRenderer.invoke('browser:action', input),
    passwords: {
      accounts: input => ipcRenderer.invoke('browser-password:accounts', input || {}),
      fill: input => ipcRenderer.invoke('browser-password:fill', input || {}),
      resolvePrompt: input => ipcRenderer.invoke('browser-password:resolve-prompt', input || {}),
      list: () => ipcRenderer.invoke('browser-password:list'),
      add: input => ipcRenderer.invoke('browser-password:add', input || {}),
      remove: id => ipcRenderer.invoke('browser-password:remove', { id }),
      reveal: id => ipcRenderer.invoke('browser-password:reveal', { id }),
      lock: () => ipcRenderer.invoke('browser-password:lock'),
      setNeverSave: (origin, value) => ipcRenderer.invoke('browser-password:set-never', { origin, value })
    },
    onPasswordEvent: listener => {
      const wrapped = (_event, payload) => listener(payload)
      ipcRenderer.on('browser:password-event', wrapped)
      return () => ipcRenderer.removeListener('browser:password-event', wrapped)
    },
    hide: input => ipcRenderer.invoke('browser:hide', input || {}),
    close: input => ipcRenderer.invoke('browser:close', input),
    closeProject: projectId => ipcRenderer.invoke('browser:closeProject', projectId),
    openExternal: url => ipcRenderer.invoke('browser:openExternal', url),
    settings: {
      get: () => ipcRenderer.invoke('browser:settings:get'),
      save: patch => ipcRenderer.invoke('browser:settings:save', patch),
      pickDownloadDir: () => ipcRenderer.invoke('browser:settings:pickDownloadDir')
    },
    imports: {
      state: () => ipcRenderer.invoke('browser:import:state'),
      browserState: browser => ipcRenderer.invoke('browser:import:browserState', browser),
      profiles: browser => ipcRenderer.invoke('browser:import:profiles', browser),
      import: (browser, profileDir, options) => ipcRenderer.invoke('browser:import:import', browser, profileDir, options),
      pick: browser => ipcRenderer.invoke('browser:import:pick', browser),
      revealApp: () => ipcRenderer.invoke('browser:import:revealApp'),
      sync: browser => ipcRenderer.invoke('browser:import:sync', browser),
      clear: browser => ipcRenderer.invoke('browser:import:clear', browser),
      openPermission: () => ipcRenderer.invoke('browser:import:permission')
    },
    previewLiterature: (projectId, key) => ipcRenderer.invoke('browser:literature:preview', projectId, key),
    saveLiterature: (projectId, key, options) => ipcRenderer.invoke('browser:literature:save', projectId, key, options || {}),
    onImportState: callback => {
      const listener = (_event, payload) => callback(payload)
      ipcRenderer.on('browser:import:state', listener)
      return () => ipcRenderer.removeListener('browser:import:state', listener)
    },
    onAction: callback => {
      const listener = (_event, payload) => callback(payload)
      ipcRenderer.on('browser:action', listener)
      return () => ipcRenderer.removeListener('browser:action', listener)
    },
    onQuote: callback => {
      const listener = (_event, payload) => callback(payload)
      ipcRenderer.on('browser:quote', listener)
      return () => ipcRenderer.removeListener('browser:quote', listener)
    },
    setActiveProject: projectId => ipcRenderer.invoke('browser:project', projectId),
    onState: callback => {
      const listener = (_event, payload) => callback(payload)
      ipcRenderer.on('browser:state', listener)
      return () => ipcRenderer.removeListener('browser:state', listener)
    },
    onOpen: callback => {
      const listener = (_event, payload) => callback(payload)
      ipcRenderer.on('browser:open', listener)
      return () => ipcRenderer.removeListener('browser:open', listener)
    },
    onNotice: callback => {
      const listener = (_event, payload) => callback(payload)
      ipcRenderer.on('browser:notice', listener)
      return () => ipcRenderer.removeListener('browser:notice', listener)
    }
  },
  getBongmasterStatus: () => ipcRenderer.invoke('bongmaster:status'),
  listBongmasterNotes: projectId => ipcRenderer.invoke('bongmaster:notes', projectId),
  createBongmasterNote: (projectId, input) => ipcRenderer.invoke('bongmaster:note:create', projectId, input),
  updateBongmasterNote: (projectId, noteId, input, expectedHash) => ipcRenderer.invoke('bongmaster:note:update', projectId, noteId, input, expectedHash),
  deleteBongmasterNote: (projectId, noteId) => ipcRenderer.invoke('bongmaster:note:delete', projectId, noteId),
  restoreBongmasterNote: (projectId, noteId) => ipcRenderer.invoke('bongmaster:note:restore', projectId, noteId),
  listBongmasterCategories: projectId => ipcRenderer.invoke('bongmaster:categories', projectId),
  createBongmasterCategory: (projectId, name) => ipcRenderer.invoke('bongmaster:category:create', projectId, name),
  deleteBongmasterCategory: (projectId, name) => ipcRenderer.invoke('bongmaster:category:delete', projectId, name),
  getNoteImageBaseDir: projectId => ipcRenderer.invoke('notes:imageBaseDir', projectId),
  saveNoteImage: (projectId, noteId, imageData, ext) => ipcRenderer.invoke('notes:saveImage', projectId, noteId, imageData, ext),
  exportNoteToPdf: (projectId, input) => ipcRenderer.invoke('notes:exportPdf', projectId, input || {}),
  syncHubNoteToAppleNotes: (noteId, options) => ipcRenderer.invoke('hubNotes:syncToAppleNotes', noteId, options || {}),
  listBongmasterTasks: projectId => ipcRenderer.invoke('bongmaster:tasks', projectId),
  createBongmasterTask: (projectId, input) => ipcRenderer.invoke('bongmaster:task:create', projectId, input),
  deleteBongmasterTask: (projectId, taskId) => ipcRenderer.invoke('bongmaster:task:delete', projectId, taskId),
  setBongmasterTaskCompleted: (projectId, taskId, completed) => ipcRenderer.invoke('bongmaster:task:complete', projectId, taskId, completed),
  getBongmasterTask: (projectId, taskId) => ipcRenderer.invoke('bongmaster:task:get', projectId, taskId),
  updateBongmasterTask: (projectId, taskId, patch) => ipcRenderer.invoke('bongmaster:task:update', projectId, taskId, patch),
  createBongmasterSubtask: (projectId, taskId, title) => ipcRenderer.invoke('bongmaster:task:subtask:create', projectId, taskId, title),
  updateBongmasterSubtask: (projectId, subtaskId, patch) => ipcRenderer.invoke('bongmaster:task:subtask:update', projectId, subtaskId, patch),
  deleteBongmasterSubtask: (projectId, subtaskId) => ipcRenderer.invoke('bongmaster:task:subtask:delete', projectId, subtaskId),
  addBongmasterAttachment: (projectId, taskId) => ipcRenderer.invoke('bongmaster:task:attachment:add', projectId, taskId),
  openBongmasterAttachment: (projectId, attachmentId) => ipcRenderer.invoke('bongmaster:task:attachment:open', projectId, attachmentId),
  deleteBongmasterAttachment: (projectId, attachmentId) => ipcRenderer.invoke('bongmaster:task:attachment:delete', projectId, attachmentId),
  listLocalTasks: projectId => ipcRenderer.invoke('localtask:list', projectId),
  getLocalTask: (projectId, taskId) => ipcRenderer.invoke('localtask:get', projectId, taskId),
  createLocalTask: (projectId, input) => ipcRenderer.invoke('localtask:create', projectId, input),
  updateLocalTask: (projectId, taskId, patch) => ipcRenderer.invoke('localtask:update', projectId, taskId, patch),
  deleteLocalTask: (projectId, taskId) => ipcRenderer.invoke('localtask:delete', projectId, taskId),
  setLocalTaskCompleted: (projectId, taskId, completed) => ipcRenderer.invoke('localtask:complete', projectId, taskId, completed),
  createLocalSubtask: (projectId, taskId, title) => ipcRenderer.invoke('localtask:subtask:create', projectId, taskId, title),
  updateLocalSubtask: (projectId, subtaskId, patch) => ipcRenderer.invoke('localtask:subtask:update', projectId, subtaskId, patch),
  deleteLocalSubtask: (projectId, subtaskId) => ipcRenderer.invoke('localtask:subtask:delete', projectId, subtaskId),
  addLocalAttachment: (projectId, taskId) => ipcRenderer.invoke('localtask:attachment:add', projectId, taskId),
  openLocalAttachment: (projectId, attachmentId) => ipcRenderer.invoke('localtask:attachment:open', projectId, attachmentId),
  deleteLocalAttachment: (projectId, attachmentId) => ipcRenderer.invoke('localtask:attachment:delete', projectId, attachmentId),
  listBongmasterFormalTasks: projectId => ipcRenderer.invoke('bongmaster:formal-tasks', projectId),
  getBongmasterFormalTask: (projectId, taskId) => ipcRenderer.invoke('bongmaster:formal-task:get', projectId, taskId),
  createBongmasterFormalTask: (projectId, input) => ipcRenderer.invoke('bongmaster:formal-task:create', projectId, input),
  updateBongmasterFormalTask: (projectId, taskId, patch) => ipcRenderer.invoke('bongmaster:formal-task:update', projectId, taskId, patch),
  deleteBongmasterFormalTask: (projectId, taskId) => ipcRenderer.invoke('bongmaster:formal-task:delete', projectId, taskId),
  listBongmasterCalendars: () => ipcRenderer.invoke('bongmaster:calendars'),
  listBongmasterEvents: projectId => ipcRenderer.invoke('bongmaster:events', projectId),
  createBongmasterEvent: (projectId, input) => ipcRenderer.invoke('bongmaster:event:create', projectId, input),
  updateBongmasterEvent: (projectId, eventId, patch) => ipcRenderer.invoke('bongmaster:event:update', projectId, eventId, patch),
  deleteBongmasterEvent: (projectId, eventId) => ipcRenderer.invoke('bongmaster:event:delete', projectId, eventId),
  scanChats: force => ipcRenderer.invoke('chat:scan', Boolean(force)),
  onChatIndex: callback => {
    const listener = (_event, payload) => callback(payload)
    ipcRenderer.on('chat:index', listener)
    return () => ipcRenderer.removeListener('chat:index', listener)
  },
  listChats: (projectId, query) => ipcRenderer.invoke('chat:sessions', projectId, query),
  searchChats: (projectId, query, options) => ipcRenderer.invoke('chat:search', projectId, query, options || {}),
  getChat: (projectId, sessionId, options) => ipcRenderer.invoke('chat:session', projectId, sessionId, options || {}),
  getChatBefore: (projectId, sessionId, beforeSeq, limit) => ipcRenderer.invoke('chat:sessionBefore', projectId, sessionId, beforeSeq, limit),
  chatTokenUsage: projectId => ipcRenderer.invoke('chat:tokenUsage', projectId),
  chatTokenTodayTotal: () => ipcRenderer.invoke('chat:tokenTodayTotal'),
  readQuotas: () => ipcRenderer.invoke('quota:read'),
  readQuotaSettings: () => ipcRenderer.invoke('quota:settings:get'),
  saveQuotaSettings: payload => ipcRenderer.invoke('quota:settings:save', payload),
  updateChat: (projectId, sessionId, changes) => ipcRenderer.invoke('chat:update', projectId, sessionId, changes),
  updateChats: (projectId, sessionIds, changes) => ipcRenderer.invoke('chat:updateMany', projectId, sessionIds, changes),
  copyChatPath: (projectId, sessionId) => ipcRenderer.invoke('chat:copyPath', projectId, sessionId),
  copyChatAddress: (projectId, sessionId) => ipcRenderer.invoke('chat:copyAddress', projectId, sessionId),
  revealChat: (projectId, sessionId) => ipcRenderer.invoke('chat:reveal', projectId, sessionId),
  exportChat: (projectId, sessionId) => ipcRenderer.invoke('chat:export', projectId, sessionId),
  resolveChatFile: (projectId, sessionId, href) => ipcRenderer.invoke('chat:file', projectId, sessionId, href),
  openPath: filePath => ipcRenderer.invoke('file:openPath', filePath),
  revealPath: filePath => ipcRenderer.invoke('file:revealPath', filePath),
  applyRemoteChat: (projectId, session) => ipcRenderer.invoke('chat:applyRemote', projectId, session),
  forgetChatSource: (projectId, sourceId) => ipcRenderer.invoke('chat:forgetSource', projectId, sourceId),
  deleteChat: (projectId, sessionId) => ipcRenderer.invoke('chat:delete', projectId, sessionId),
  kimi: {
    setMode: mode => ipcRenderer.invoke('kimi:setMode', mode),
    status: force => ipcRenderer.invoke('kimi:status', force),
    restartServer: () => ipcRenderer.invoke('kimi:restartServer'),
    authStatus: () => ipcRenderer.invoke('kimi:authStatus'),
    oauthStart: region => ipcRenderer.invoke('kimi:oauthStart', region),
    oauthPoll: () => ipcRenderer.invoke('kimi:oauthPoll'),
    oauthCancel: () => ipcRenderer.invoke('kimi:oauthCancel'),
    logout: () => ipcRenderer.invoke('kimi:logout'),
    usage: () => ipcRenderer.invoke('kimi:usage'),
    userinfo: () => ipcRenderer.invoke('kimi:userinfo'),
    providerDetail: id => ipcRenderer.invoke('kimi:providerDetail', id),
    providerSave: input => ipcRenderer.invoke('kimi:providerSave', input),
    providerDelete: id => ipcRenderer.invoke('kimi:providerDelete', id),
    openSettings: () => ipcRenderer.invoke('kimi:openSettings'),
    kernelUrl: () => ipcRenderer.invoke('kimi:kernelUrl'),
    projectForSource: sourceSessionId => ipcRenderer.invoke('kimi:projectForSource', sourceSessionId),
    projectRoots: projectId => ipcRenderer.invoke('kimi:projectRoots', projectId),
    connect: () => ipcRenderer.invoke('kimi:connect'),
    sessions: () => ipcRenderer.invoke('kimi:sessions'),
    syncSessions: () => ipcRenderer.invoke('kimi:syncSessions'),
    models: () => ipcRenderer.invoke('kimi:models'),
    defaultModel: () => ipcRenderer.invoke('kimi:defaultModel'),
    providers: () => ipcRenderer.invoke('kimi:providers'),
    ensureWorkspace: root => ipcRenderer.invoke('kimi:workspace:ensure', root),
    workspaceSkills: (workspaceId, options) => ipcRenderer.invoke('kimi:workspace:skills', workspaceId, options || {}),
    getSession: sessionId => ipcRenderer.invoke('kimi:session:get', sessionId),
    createSession: input => ipcRenderer.invoke('kimi:session:create', input),
    updateProfile: (sessionId, input) => ipcRenderer.invoke('kimi:session:profile', sessionId, input),
    forkSession: (sessionId, input) => ipcRenderer.invoke('kimi:session:fork', sessionId, input),
    skills: (sessionId, options) => ipcRenderer.invoke('kimi:session:skills', sessionId, options || {}),
    activateSkill: (sessionId, input) => ipcRenderer.invoke('kimi:skill:activate', sessionId, input),
    turns: (sessionId, options) => ipcRenderer.invoke('kimi:session:turns', sessionId, options),
    compact: sessionId => ipcRenderer.invoke('kimi:session:compact', sessionId),
    contextSummary: (sessionId, agentId) => ipcRenderer.invoke('kimi:session:contextSummary', sessionId, agentId),
    contextItems: (sessionId, options) => ipcRenderer.invoke('kimi:session:contextItems', sessionId, options),
    undo: (sessionId, input) => ipcRenderer.invoke('kimi:session:undo', sessionId, input),
    generateTitle: sessionId => ipcRenderer.invoke('kimi:session:title', sessionId),
    cancel: (sessionId, agentId) => ipcRenderer.invoke('kimi:session:cancel', sessionId, agentId),
    continueTurn: sessionId => ipcRenderer.invoke('kimi:session:continue', sessionId),
    startSideChat: sessionId => ipcRenderer.invoke('kimi:side:start', sessionId),
    closeAgent: (sessionId, agentId) => ipcRenderer.invoke('kimi:side:close', sessionId, agentId),
    deleteSession: sessionId => ipcRenderer.invoke('kimi:session:delete', sessionId),
    submitPrompt: (sessionId, input) => ipcRenderer.invoke('kimi:prompt:submit', sessionId, input),
    steerPrompt: (sessionId, input) => ipcRenderer.invoke('kimi:prompt:steer', sessionId, input),
    abortPrompt: (sessionId, promptId) => ipcRenderer.invoke('kimi:prompt:abort', sessionId, promptId),
    prompts: sessionId => ipcRenderer.invoke('kimi:prompts:list', sessionId),
    steerPrompts: (sessionId, promptIds) => ipcRenderer.invoke('kimi:prompts:steer', sessionId, promptIds),
    interactions: sessionId => ipcRenderer.invoke('kimi:interactions', sessionId),
    resolveInteraction: (sessionId, interactionId, body) => ipcRenderer.invoke('kimi:interaction:resolve', sessionId, interactionId, body),
    taskCommand: (type, input) => ipcRenderer.invoke('kimi:task:command', type, input),
    uploadFile: input => ipcRenderer.invoke('kimi:files:upload', input),
    cacheFile: input => ipcRenderer.invoke('kimi:files:cache', input),
    copyImageFile: filePath => ipcRenderer.invoke('kimi:media:copy', filePath),
    saveImageFile: (filePath, name) => ipcRenderer.invoke('kimi:media:save', filePath, name),
    saveConversationText: (name, content) => ipcRenderer.invoke('kimi:saveText', name, content),
    suggestFiles: input => ipcRenderer.invoke('kimi:fs:suggest', input),
    subscribe: (sessionId, agentIds) => ipcRenderer.invoke('kimi:subscribe', sessionId, agentIds),
    unsubscribe: sessionId => ipcRenderer.invoke('kimi:unsubscribe', sessionId),
    onEvent: callback => {
      const listener = (_event, payload) => callback(payload)
      ipcRenderer.on('kimi:event', listener)
      return () => ipcRenderer.removeListener('kimi:event', listener)
    }
  },
  opencode: {
    info: () => ipcRenderer.invoke('opencode:info'),
    checkUpdate: () => ipcRenderer.invoke('opencode:checkUpdate'),
    update: version => ipcRenderer.invoke('opencode:update', version),
    rollback: () => ipcRenderer.invoke('opencode:rollback'),
    integrations: () => ipcRenderer.invoke('opencode:integrations'),
    credentials: () => ipcRenderer.invoke('opencode:credentials'),
    connectKey: (id, key, options) => ipcRenderer.invoke('opencode:connectKey', id, key, options || {}),
    connectOAuth: (id, methodID, options) => ipcRenderer.invoke('opencode:connectOAuth', id, methodID, options || {}),
    oauthStatus: (id, attemptID) => ipcRenderer.invoke('opencode:oauthStatus', id, attemptID),
    oauthComplete: (id, attemptID, code) => ipcRenderer.invoke('opencode:oauthComplete', id, attemptID, code),
    oauthCancel: (id, attemptID) => ipcRenderer.invoke('opencode:oauthCancel', id, attemptID),
    removeCredential: id => ipcRenderer.invoke('opencode:removeCredential', id),
    activateCredential: id => ipcRenderer.invoke('opencode:activateCredential', id),
    openSkillsFolder: options => ipcRenderer.invoke('opencode:openSkillsFolder', options || {}),
    skillSources: options => ipcRenderer.invoke('opencode:skillSources', options || {}),
    customProviders: () => ipcRenderer.invoke('opencode:customProviders'),
    saveCustomProvider: input => ipcRenderer.invoke('opencode:saveCustomProvider', input),
    removeCustomProvider: id => ipcRenderer.invoke('opencode:removeCustomProvider', id),
    fetchModels: input => ipcRenderer.invoke('opencode:fetchModels', input)
  },
  codexImport: {
    scan: force => ipcRenderer.invoke('codex:import:scan', Boolean(force)),
    preview: input => ipcRenderer.invoke('codex:import:preview', input),
    run: input => ipcRenderer.invoke('codex:import:run', input || {}),
    onProgress: callback => {
      const listener = (_event, payload) => callback(payload)
      ipcRenderer.on('codex:import:progress', listener)
      return () => ipcRenderer.removeListener('codex:import:progress', listener)
    }
  },
  learning: {
    info: options => ipcRenderer.invoke('learning:info', options || {}),
    setEnabled: (enabled, options) => ipcRenderer.invoke('learning:setEnabled', Boolean(enabled), options || {}),
    deleteSkill: (name, options) => ipcRenderer.invoke('learning:deleteSkill', name, options || {}),
    clearMemory: (kind, options) => ipcRenderer.invoke('learning:clearMemory', kind, options || {}),
    consolidate: (full, options) => ipcRenderer.invoke('learning:consolidate', Boolean(full), options || {}),
    onEvent: callback => {
      const listener = (_event, payload) => callback(payload)
      ipcRenderer.on('learning:event', listener)
      return () => ipcRenderer.removeListener('learning:event', listener)
    }
  },
  voice: {
    status: modelId => ipcRenderer.invoke('voice:status', modelId),
    models: () => ipcRenderer.invoke('voice:models'),
    download: modelId => ipcRenderer.invoke('voice:download', modelId),
    cancelDownload: modelId => ipcRenderer.invoke('voice:cancelDownload', modelId),
    transcribe: (audio, options) => ipcRenderer.invoke('voice:transcribe', audio, options),
    ensurePermission: () => ipcRenderer.invoke('voice:ensurePermission'),
    onProgress: callback => {
      const listener = (_event, payload) => callback(payload)
      ipcRenderer.on('voice:progress', listener)
      return () => ipcRenderer.removeListener('voice:progress', listener)
    }
  },
  paperWatch: {
    invoke: (command, args) => ipcRenderer.invoke('paper-watch:invoke', command, args || {}),
    syncAi: payload => ipcRenderer.invoke('paper-watch:ai-sync', payload || {}),
    openDialog: options => ipcRenderer.invoke('paper-watch:dialog:open', options || {}),
    saveDialog: options => ipcRenderer.invoke('paper-watch:dialog:save', options || {}),
    openExternal: url => ipcRenderer.invoke('paper-watch:openExternal', url),
    openPath: target => ipcRenderer.invoke('paper-watch:openPath', target),
    onEvent: callback => {
      const listener = (_event, payload) => callback(payload)
      ipcRenderer.on('paper-watch:event', listener)
      return () => ipcRenderer.removeListener('paper-watch:event', listener)
    }
  },
  getDroppedFilePath: file => webUtils.getPathForFile(file),
  onBongmasterChange: callback => {
    const listener = () => callback()
    ipcRenderer.on('bongmaster:db-changed', listener)
    return () => ipcRenderer.removeListener('bongmaster:db-changed', listener)
  },
  onProjectDbChange: callback => {
    const listener = () => callback()
    ipcRenderer.on('project:db-changed', listener)
    return () => ipcRenderer.removeListener('project:db-changed', listener)
  },
  onTitlebarHover: callback => {
    const listener = (_event, payload) => callback(payload)
    ipcRenderer.on('app:titlebar-hover', listener)
    return () => ipcRenderer.removeListener('app:titlebar-hover', listener)
  },
  onToggleNavbar: callback => {
    const listener = () => callback()
    ipcRenderer.on('app:toggle-navbar', listener)
    return () => ipcRenderer.removeListener('app:toggle-navbar', listener)
  },
  updateNavFloat: state => ipcRenderer.send('app:nav-float:update', state || {}),
  closeNavFloatMenu: () => ipcRenderer.send('app:nav-float:closemenu'),
  onNavFloatClick: callback => {
    const listener = () => callback()
    ipcRenderer.on('app:nav-float-click', listener)
    return () => ipcRenderer.removeListener('app:nav-float-click', listener)
  },
  onNavFloatMenu: callback => {
    const listener = (_event, pos) => callback(pos || {})
    ipcRenderer.on('app:nav-float-menu', listener)
    return () => ipcRenderer.removeListener('app:nav-float-menu', listener)
  },
  onOpenDeepLink: callback => {
    const listener = (_event, payload) => callback(payload || {})
    ipcRenderer.on('app:open-deep-link', listener)
    return () => ipcRenderer.removeListener('app:open-deep-link', listener)
  },
  onNavFloatAction: callback => {
    const listener = (_event, payload) => callback(payload || {})
    ipcRenderer.on('app:nav-float-action', listener)
    return () => ipcRenderer.removeListener('app:nav-float-action', listener)
  },
  tray: {
    sync: payload => ipcRenderer.send('app:tray:sync', payload),
    notify: payload => ipcRenderer.send('app:tray:notify', payload),
    onOpenChat: callback => {
      const listener = (_event, payload) => callback(payload)
      ipcRenderer.on('app:open-chat', listener)
      return () => ipcRenderer.removeListener('app:open-chat', listener)
    },
    onOpenProject: callback => {
      const listener = (_event, payload) => callback(payload)
      ipcRenderer.on('app:open-project', listener)
      return () => ipcRenderer.removeListener('app:open-project', listener)
    },
    onNewChat: callback => {
      const listener = () => callback()
      ipcRenderer.on('app:new-chat', listener)
      return () => ipcRenderer.removeListener('app:new-chat', listener)
    }
  }
}

contextBridge.exposeInMainWorld('electronAPI', attachLiveSync(electronAPI))
