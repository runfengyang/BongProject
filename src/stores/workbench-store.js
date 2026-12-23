import { defineStore } from 'pinia'
import { ref } from 'vue'
import { createWebFile, normalizeWebHistory, updateWebHistory } from '../utils/web-tab.mjs'

export const MAX_WORKBENCH_FILES = 24

const absolutePath = value => {
  const text = String(value || '')
  return text.startsWith('/') || /^[A-Za-z]:[\\/]/.test(text)
}
const baseName = value => String(value || '').split(/[\\/]/).filter(Boolean).pop() || ''

export const fileKey = file => {
  if (file.type === 'web') return String(file.key || '')
  if (file.type === 'asset') return `asset:${file.assetId}`
  if (file.type === 'local') return `local:${file.path}`
  if (file.type === 'dir') return `dir:${file.path}`
  return `literature:${file.itemId}:${Number(file.attachmentId) || 0}`
}

function normalizeFile(file) {
  if (file?.type === 'web') {
    try {
      const normalized = createWebFile(file.url, file.key)
      return { ...normalized, name: String(file.name || normalized.name).slice(0, 300) }
    } catch { return null }
  }
  if (file?.type === 'blank') {
    const key = String(file.key || '')
    if (!key.startsWith('blank:')) return null
    return { type: 'blank', key, name: '新标签页', kind: 'blank', path: '' }
  }
  if (file?.type === 'local') {
    const target = String(file.path || '')
    if (!absolutePath(target)) return null
    return {
      type: 'local',
      key: `local:${target}`,
      name: String(file.name || baseName(target) || '文件').slice(0, 300),
      kind: String(file.kind || 'other'),
      path: target
    }
  }
  if (file?.type === 'dir') {
    const target = String(file.path || '')
    if (!absolutePath(target)) return null
    return {
      type: 'dir',
      key: `dir:${target}`,
      name: String(file.name || baseName(target) || '文件夹').slice(0, 300),
      kind: 'folder',
      path: target
    }
  }
  if (!file || !['asset', 'literature'].includes(file.type)) return null
  const id = Number(file.type === 'asset' ? file.assetId : file.itemId)
  if (!Number.isSafeInteger(id) || id <= 0) return null
  const attachmentId = file.type === 'literature' ? Number(file.attachmentId) || 0 : 0
  return {
    type: file.type,
    ...(file.type === 'asset' ? { assetId: id } : { itemId: id, attachmentId }),
    key: fileKey({ type: file.type, assetId: id, itemId: id, attachmentId }),
    name: String(file.name || ''),
    kind: String(file.kind || 'other'),
    path: String(file.path || '')
  }
}

function normalizeState(input = {}) {
  const files = (Array.isArray(input.files) ? input.files : []).map(normalizeFile).filter(Boolean).slice(0, MAX_WORKBENCH_FILES)
  const keys = new Set(files.map(file => file.key))
  const rawFolders = (Array.isArray(input.bookmarkFolders) ? input.bookmarkFolders : [])
    .map(folder => ({
      id: String(folder?.id || '').trim().slice(0, 80),
      name: String(folder?.name || '').trim().slice(0, 120),
      parentId: String(folder?.parentId || '').trim().slice(0, 80)
    }))
    .filter(folder => folder.id && folder.name)
    .filter((folder, index, list) => list.findIndex(item => item.id === folder.id) === index)
    .slice(0, 80)
  const folderIds = new Set(rawFolders.map(folder => folder.id))
  const parentOf = new Map(rawFolders.map(folder => [folder.id, folder.parentId]))
  const bookmarkFolders = rawFolders.map(folder => {
    const direct = folderIds.has(folder.parentId) && folder.parentId !== folder.id ? folder.parentId : ''
    if (!direct) return { id: folder.id, name: folder.name }
    let cursor = direct
    let steps = 0
    while (cursor && steps < rawFolders.length + 1) {
      if (cursor === folder.id) return { id: folder.id, name: folder.name }
      cursor = folderIds.has(parentOf.get(cursor)) ? parentOf.get(cursor) : ''
      steps += 1
    }
    return { id: folder.id, name: folder.name, parentId: direct }
  })
  const bookmarks = (Array.isArray(input.bookmarks) ? input.bookmarks : []).map(item => {
    const normalized = normalizeFile(item)
    if (!normalized) return null
    const folderId = String(item?.folderId || '')
    return folderIds.has(folderId) ? { ...normalized, folderId } : normalized
  }).filter(Boolean).slice(0, 600)
  const importedChromeUrls = (Array.isArray(input.importedChromeUrls) ? input.importedChromeUrls : [])
    .map(item => String(item || '').slice(0, 2000)).filter(Boolean).slice(0, 6000)
  const active = keys.has(String(input.active || '')) ? String(input.active) : (files[0]?.key || '')
  let history = Array.isArray(input.history) ? input.history.map(String).filter(key => keys.has(key)) : []
  history = history.filter((key, index) => index === 0 || key !== history[index - 1])
  if (active && history[history.length - 1] !== active) history.push(active)
  let cursor = Number.isInteger(Number(input.cursor)) ? Number(input.cursor) : history.length - 1
  cursor = history.length ? Math.max(0, Math.min(history.length - 1, cursor)) : -1
  if (active && history[cursor] !== active) {
    const index = history.lastIndexOf(active)
    cursor = index >= 0 ? index : history.length - 1
  }
  const scroll = {}
  if (input.scroll && typeof input.scroll === 'object') {
    for (const [key, value] of Object.entries(input.scroll)) {
      if (keys.has(key) && Number.isFinite(Number(value))) scroll[key] = Math.max(0, Number(value))
    }
  }
  const webHistory = normalizeWebHistory(input.webHistory)
  return { files, active, history, cursor, bookmarks, bookmarkFolders, importedChromeUrls, webHistory, scroll }
}

function blankFile() {
  const key = `blank:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`
  return { type: 'blank', key, name: '新标签页', kind: 'blank', path: '' }
}

export const useWorkbenchStore = defineStore('workbench', () => {
  const states = ref({})
  const cloneStates = ref({})
  const timers = new Map()
  const visitedByTab = new Map()

  const ensurePromises = new Map()
  async function ensure(projectId) {
    if (states.value[projectId]) return states.value[projectId]
    if (ensurePromises.has(projectId)) return ensurePromises.get(projectId)
    const promise = window.electronAPI.getWorkbench(projectId).then(saved => {
      if (!states.value[projectId]) states.value[projectId] = normalizeState(saved)
      return states.value[projectId]
    }).finally(() => ensurePromises.delete(projectId))
    ensurePromises.set(projectId, promise)
    return promise
  }

  function state(projectId) {
    return states.value[projectId] || normalizeState()
  }

  function cloneWebKey() {
    return `web:${globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`}`
  }

  // 分身首次创建时复制主工作台当前已打开的标签：普通标签沿用 key，网页标签换新 key
  // （主进程按 projectId+key 管理浏览器视图，同 key 会抢同一个视图）。
  function seedCloneFromMain(main) {
    const files = []
    const keyMap = new Map()
    for (const file of main?.files || []) {
      const copy = { ...file }
      if (copy.type === 'web') {
        const nextKey = cloneWebKey()
        keyMap.set(copy.key, nextKey)
        copy.key = nextKey
        files.push(copy)
        continue
      }
      files.push(copy)
    }
    const keys = new Set(files.map(file => file.key))
    const mapKey = key => keyMap.get(key) || key
    const active = mapKey(main?.active || '')
    const history = (Array.isArray(main?.history) ? main.history : [])
      .map(mapKey)
      .filter(key => keys.has(key))
      .filter((key, index, list) => index === 0 || key !== list[index - 1])
    const activeKey = keys.has(active) ? active : (files[0]?.key || '')
    if (activeKey && history[history.length - 1] !== activeKey) history.push(activeKey)
    let cursor = history.length ? Math.max(0, Math.min(history.length - 1, Number.isInteger(Number(main?.cursor)) ? Number(main.cursor) : history.length - 1)) : -1
    if (activeKey && history[cursor] !== activeKey) {
      const index = history.lastIndexOf(activeKey)
      cursor = index >= 0 ? index : history.length - 1
    }
    const scroll = {}
    for (const [key, value] of Object.entries(main?.scroll || {})) {
      if (keys.has(mapKey(key)) && Number.isFinite(Number(value))) scroll[mapKey(key)] = Math.max(0, Number(value))
    }
    return { files, active: activeKey, history, cursor, scroll }
  }

  // 分身工作台与主工作台完全隔离：各自维护标签列表、当前标签与历史，只共享收藏与网页历史。
  function ensureClone(projectId) {
    if (cloneStates.value[projectId]) return cloneStates.value[projectId]
    const main = states.value[projectId]
    if (!main) {
      ensure(projectId).then(() => { if (!cloneStates.value[projectId]) ensureClone(projectId) }).catch(() => {})
      return null
    }
    if (main.files.length) {
      cloneStates.value[projectId] = seedCloneFromMain(main)
      return cloneStates.value[projectId]
    }
    const tab = blankFile()
    cloneStates.value[projectId] = {
      files: [tab],
      active: tab.key,
      history: [tab.key],
      cursor: 0,
      scroll: {}
    }
    return cloneStates.value[projectId]
  }

  function viewState(projectId, scope = 'main') {
    const base = state(projectId)
    if (scope !== 'clone') return base
    const slice = cloneStates.value[projectId]
    if (!slice) return { ...base, files: [], active: '', history: [], cursor: -1, scroll: {} }
    return { ...base, files: slice.files, active: slice.active, history: slice.history, cursor: slice.cursor, scroll: slice.scroll }
  }

  function targetState(projectId, scope = 'main') {
    const current = states.value[projectId]
    if (!current) return null
    return scope === 'clone' ? ensureClone(projectId) : current
  }

  function scheduleSave(projectId) {
    clearTimeout(timers.get(projectId))
    timers.set(projectId, setTimeout(() => saveNow(projectId), 180))
  }

  async function saveNow(projectId) {
    clearTimeout(timers.get(projectId))
    timers.delete(projectId)
    const current = states.value[projectId]
    if (!current) return
    try {
      await window.electronAPI.saveWorkbench(projectId, {
        files: current.files.map(file => ({ ...file })),
        active: current.active,
        history: [...current.history],
        cursor: current.cursor,
        bookmarks: current.bookmarks.map(file => ({ ...file })),
        bookmarkFolders: (current.bookmarkFolders || []).map(folder => ({ ...folder })),
        importedChromeUrls: [...(current.importedChromeUrls || [])],
        webHistory: current.webHistory.map(entry => ({ ...entry })),
        scroll: { ...current.scroll }
      })
    } catch { /* keep the in-memory state if persistence fails */ }
  }

  async function open(projectId, file, scope = 'main') {
    const current = await ensure(projectId)
    const normalized = normalizeFile(file)
    if (!normalized) return 'invalid'
    const target = scope === 'clone' ? ensureClone(projectId) : current
    // 网页标签在主进程按 projectId+key 标识浏览器视图，分身不能复用主工作台的网页 key
    if (scope === 'clone' && normalized.type === 'web' && current.files.some(item => item.key === normalized.key)) {
      normalized.key = cloneWebKey()
    }
    const existing = target.files.find(item => item.key === normalized.key)
    if (existing) {
      if (existing.type === 'web' && existing.url !== normalized.url) {
        existing.url = normalized.url
        existing.name = normalized.name
        if (scope !== 'clone') scheduleSave(projectId)
      }
      activate(projectId, existing.key, scope)
      return 'existing'
    }
    if (target.files.length >= MAX_WORKBENCH_FILES) return 'limit'
    const blankIndex = target.files.findIndex(item => item.type === 'blank' && item.key === target.active)
    if (blankIndex !== -1 && normalized.type !== 'blank') {
      const blankKey = target.files[blankIndex].key
      target.files.splice(blankIndex, 1, normalized)
      if (target.active === blankKey) target.active = normalized.key
      target.history = target.history.map(item => item === blankKey ? normalized.key : item)
      target.history = target.history.slice(0, Math.max(0, target.cursor) + 1)
      if (target.history[target.history.length - 1] !== normalized.key) target.history.push(normalized.key)
      target.cursor = target.history.length - 1
      if (scope !== 'clone') scheduleSave(projectId)
      return 'ok'
    }
    target.files.push(normalized)
    target.active = normalized.key
    target.history = target.history.slice(0, Math.max(0, target.cursor) + 1)
    if (target.history[target.history.length - 1] !== normalized.key) target.history.push(normalized.key)
    target.cursor = target.history.length - 1
    if (scope !== 'clone') scheduleSave(projectId)
    return 'ok'
  }

  function activate(projectId, key, scope = 'main') {
    const target = targetState(projectId, scope)
    if (!target || !target.files.some(file => file.key === key)) return
    if (target.active === key) return
    target.active = key
    target.history = target.history.slice(0, Math.max(0, target.cursor) + 1)
    if (target.history[target.history.length - 1] !== key) target.history.push(key)
    target.cursor = target.history.length - 1
    if (scope !== 'clone') scheduleSave(projectId)
  }

  function move(projectId, key, targetKey, after = false, scope = 'main') {
    const target = targetState(projectId, scope)
    if (!target) return
    const from = target.files.findIndex(file => file.key === key)
    const to = target.files.findIndex(file => file.key === targetKey)
    if (from < 0 || to < 0 || from === to) return
    const [file] = target.files.splice(from, 1)
    let insertAt = to + (after ? 1 : 0)
    if (from < insertAt) insertAt -= 1
    target.files.splice(insertAt, 0, file)
    if (scope !== 'clone') scheduleSave(projectId)
  }

  function reorder(projectId, keys, scope = 'main') {
    const target = targetState(projectId, scope)
    if (!target || !Array.isArray(keys)) return
    const byKey = new Map(target.files.map(file => [file.key, file]))
    const next = keys.map(key => byKey.get(key)).filter(Boolean)
    if (next.length !== target.files.length) return
    if (next.every((file, index) => file === target.files[index])) return
    target.files = next
    if (scope !== 'clone') scheduleSave(projectId)
  }

  function close(projectId, key, scope = 'main') {
    const target = targetState(projectId, scope)
    if (!target) return
    const index = target.files.findIndex(file => file.key === key)
    if (index === -1) return
    target.files = target.files.filter(file => file.key !== key)
    if (scope !== 'clone') visitedByTab.delete(`${projectId}:${key}`)
    if (target.scroll && key in target.scroll) delete target.scroll[key]
    target.history = target.history.filter(item => item !== key)
    if (target.active === key) {
      target.active = target.files.length ? target.files[Math.min(index, target.files.length - 1)].key : ''
      target.history = target.history.slice(0, Math.max(0, target.cursor) + 1)
      if (target.active && target.history[target.history.length - 1] !== target.active) target.history.push(target.active)
      target.cursor = target.history.length ? target.history.length - 1 : -1
    } else {
      target.cursor = target.history.length ? Math.max(0, Math.min(target.cursor, target.history.length - 1)) : -1
    }
    if (scope !== 'clone') scheduleSave(projectId)
  }

  function closeAll(projectId, scope = 'main') {
    const target = targetState(projectId, scope)
    if (!target) return
    if (scope !== 'clone') {
      for (const key of visitedByTab.keys()) if (key.startsWith(`${projectId}:`)) visitedByTab.delete(key)
    }
    target.files = []
    target.active = ''
    target.history = []
    target.cursor = -1
    target.scroll = {}
    if (scope !== 'clone') scheduleSave(projectId)
  }

  function back(projectId, scope = 'main') {
    const target = targetState(projectId, scope)
    if (!target || target.cursor <= 0) return
    target.cursor -= 1
    target.active = target.history[target.cursor]
    if (scope !== 'clone') scheduleSave(projectId)
  }

  function forward(projectId, scope = 'main') {
    const target = targetState(projectId, scope)
    if (!target || target.cursor >= target.history.length - 1) return
    target.cursor += 1
    target.active = target.history[target.cursor]
    if (scope !== 'clone') scheduleSave(projectId)
  }

  function toggleBookmark(projectId, file) {
    const current = states.value[projectId]
    const normalized = normalizeFile(file)
    if (!current || !normalized || normalized.type === 'blank') return
    current.bookmarks = current.bookmarks.some(item => item.key === normalized.key)
      ? current.bookmarks.filter(item => item.key !== normalized.key)
      : [...current.bookmarks, normalized]
    scheduleSave(projectId)
  }

  function renameBookmark(projectId, key, name) {
    const current = states.value[projectId]
    const nextName = String(name || '').trim().slice(0, 300)
    if (!current || !key || !nextName) return false
    const index = current.bookmarks.findIndex(item => item.key === key)
    if (index < 0) return false
    if (current.bookmarks[index].name === nextName) return true
    current.bookmarks = current.bookmarks.map((item, i) => (i === index ? { ...item, name: nextName } : item))
    scheduleSave(projectId)
    return true
  }

  function removeBookmark(projectId, key) {
    const current = states.value[projectId]
    if (!current || !key) return false
    const next = current.bookmarks.filter(item => item.key !== key)
    if (next.length === current.bookmarks.length) return false
    current.bookmarks = next
    scheduleSave(projectId)
    return true
  }

  function createBookmarkFolder(projectId, name, parentId = '') {
    const current = states.value[projectId]
    const nextName = String(name || '').trim().slice(0, 120)
    if (!current || !nextName) return ''
    current.bookmarkFolders = current.bookmarkFolders || []
    if (current.bookmarkFolders.length >= 80) return ''
    const parent = current.bookmarkFolders.some(folder => folder.id === parentId) ? parentId : ''
    const id = `bmf:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 7)}`
    current.bookmarkFolders = [...current.bookmarkFolders, parent ? { id, name: nextName, parentId: parent } : { id, name: nextName }]
    scheduleSave(projectId)
    return id
  }

  function bookmarkFolderDescendants(folders, id) {
    const out = new Set([id])
    let changed = true
    while (changed) {
      changed = false
      for (const folder of folders) {
        if (folder.parentId && out.has(folder.parentId) && !out.has(folder.id)) { out.add(folder.id); changed = true }
      }
    }
    return out
  }

  function moveBookmarkFolder(projectId, id, parentId = '') {
    const current = states.value[projectId]
    if (!current || !id) return false
    const folders = current.bookmarkFolders || []
    const target = folders.find(folder => folder.id === id)
    if (!target) return false
    const nextParent = parentId && !bookmarkFolderDescendants(folders, id).has(parentId) && folders.some(folder => folder.id === parentId) ? parentId : ''
    if ((target.parentId || '') === nextParent) return true
    current.bookmarkFolders = folders.map(folder => {
      if (folder.id !== id) return folder
      if (!nextParent) { const { parentId: _removed, ...rest } = folder; return rest }
      return { ...folder, parentId: nextParent }
    })
    scheduleSave(projectId)
    return true
  }

  function renameBookmarkFolder(projectId, id, name) {
    const current = states.value[projectId]
    const nextName = String(name || '').trim().slice(0, 120)
    if (!current || !id || !nextName) return false
    const folders = current.bookmarkFolders || []
    const index = folders.findIndex(folder => folder.id === id)
    if (index < 0) return false
    if (folders[index].name === nextName) return true
    current.bookmarkFolders = folders.map((folder, i) => (i === index ? { ...folder, name: nextName } : folder))
    scheduleSave(projectId)
    return true
  }

  function removeBookmarkFolder(projectId, id) {
    const current = states.value[projectId]
    if (!current || !id) return false
    const folders = current.bookmarkFolders || []
    const target = folders.find(folder => folder.id === id)
    if (!target) return false
    const fallback = target.parentId && folders.some(folder => folder.id === target.parentId) ? target.parentId : ''
    current.bookmarkFolders = folders
      .filter(folder => folder.id !== id)
      .map(folder => {
        if (folder.parentId !== id) return folder
        if (!fallback) { const { parentId: _removed, ...rest } = folder; return rest }
        return { ...folder, parentId: fallback }
      })
    current.bookmarks = current.bookmarks.map(item => {
      if (item.folderId !== id) return item
      if (!fallback) { const { folderId: _removed, ...rest } = item; return rest }
      return { ...item, folderId: fallback }
    })
    scheduleSave(projectId)
    return true
  }

  function moveBookmark(projectId, key, folderId) {
    const current = states.value[projectId]
    if (!current || !key) return false
    const folders = current.bookmarkFolders || []
    const nextFolder = folders.some(folder => folder.id === folderId) ? folderId : ''
    const index = current.bookmarks.findIndex(item => item.key === key)
    if (index < 0) return false
    if ((current.bookmarks[index].folderId || '') === nextFolder) return true
    current.bookmarks = current.bookmarks.map((item, i) => {
      if (i !== index) return item
      if (!nextFolder) {
        const { folderId, ...rest } = item
        return rest
      }
      return { ...item, folderId: nextFolder }
    })
    scheduleSave(projectId)
    return true
  }

  function placeBookmark(projectId, key, folderId, targetKey = '', side = 'before') {
    const current = states.value[projectId]
    if (!current || !key) return false
    const folders = current.bookmarkFolders || []
    const targetFolder = folders.some(folder => folder.id === folderId) ? folderId : ''
    const index = current.bookmarks.findIndex(item => item.key === key)
    if (index < 0) return false
    const moving = current.bookmarks[index]
    const rest = current.bookmarks.filter(item => item.key !== key)
    const placed = targetFolder ? { ...moving, folderId: targetFolder } : (({ folderId: _removed, ...other }) => other)(moving)
    if (!targetKey || targetKey === key) { rest.push(placed); current.bookmarks = rest; scheduleSave(projectId); return true }
    const targetIndex = rest.findIndex(item => item.key === targetKey)
    if (targetIndex < 0) { rest.push(placed); current.bookmarks = rest; scheduleSave(projectId); return true }
    const insertAt = side === 'after' ? targetIndex + 1 : targetIndex
    rest.splice(insertAt, 0, placed)
    current.bookmarks = rest
    scheduleSave(projectId)
    return true
  }

  function reorderBookmarks(projectId, folderId, keys) {
    const current = states.value[projectId]
    if (!current || !Array.isArray(keys) || !keys.length) return false
    const folders = current.bookmarkFolders || []
    const targetFolder = folders.some(folder => folder.id === folderId) ? folderId : ''
    const byKey = new Map(current.bookmarks.map(item => [item.key, item]))
    const inFolder = item => {
      const value = folders.some(folder => folder.id === item.folderId) ? item.folderId : ''
      return value === targetFolder
    }
    const ordered = keys.map(key => byKey.get(key)).filter(item => item && inFolder(item))
    if (ordered.length !== keys.length) return false
    const slots = []
    current.bookmarks.forEach((item, index) => { if (keys.includes(item.key)) slots.push(index) })
    if (slots.length !== ordered.length) return false
    const next = [...current.bookmarks]
    slots.forEach((slot, index) => { next[slot] = ordered[index] })
    if (next.every((item, index) => item === current.bookmarks[index])) return true
    current.bookmarks = next
    scheduleSave(projectId)
    return true
  }

  function importChromeBookmarks(projectId, items) {
    const current = states.value[projectId]
    if (!current || !Array.isArray(items) || !items.length) return 0
    const seen = new Set(current.importedChromeUrls || [])
    const knownUrls = new Set(current.bookmarks.filter(item => item.type === 'web').map(item => String(item.url || '').toLowerCase()))
    const folders = [...(current.bookmarkFolders || [])]
    const additions = []
    let imported = 0
    let seenChanged = false
    const ROOT_LABEL = /^(?:chrome|edge)?\s*[·•-]?\s*(书签栏|其他书签|移动设备书签|收藏夹栏|其他收藏夹|移动设备收藏夹)$/i
    for (const item of items) {
      const rawUrl = String(item?.url || '').trim()
      if (!rawUrl) continue
      const normalized = normalizeFile({ type: 'web', url: rawUrl, name: item?.name || '' })
      if (!normalized) continue
      const urlKey = normalized.url.toLowerCase()
      if (seen.has(urlKey)) continue
      // 已在本地书签里的网址也要记入 importedChromeUrls：否则用户删掉它后，下次挂载工作台又会把它导入回来。
      seen.add(urlKey)
      seenChanged = true
      if (knownUrls.has(urlKey)) continue
      const parts = String(item?.folder || '').split(' / ').map(part => part.trim()).filter(Boolean)
      while (parts.length && ROOT_LABEL.test(parts[0])) parts.shift()
      let folderId = ''
      if (parts.length) {
        let parentId = ''
        for (const rawPart of parts) {
          const part = rawPart.slice(0, 120)
          if (!part) continue
          const existingFolder = folders.find(folder => folder.name === part && (folder.parentId || '') === parentId)
          if (existingFolder) { folderId = existingFolder.id; parentId = folderId; continue }
          if (folders.length >= 80) break
          const nextId = `bmf:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 7)}`
          folders.push(parentId ? { id: nextId, name: part, parentId } : { id: nextId, name: part })
          folderId = nextId
          parentId = nextId
        }
      }
      additions.push(folderId ? { ...normalized, folderId } : normalized)
      knownUrls.add(urlKey)
      imported += 1
    }
    if (seenChanged) current.importedChromeUrls = [...seen].slice(0, 6000)
    if (!imported) {
      if (seenChanged) scheduleSave(projectId)
      return 0
    }
    current.bookmarkFolders = folders
    current.bookmarks = [...current.bookmarks, ...additions].slice(0, 600)
    scheduleSave(projectId)
    return imported
  }

  async function refreshBookmarks(projectId) {
    const current = states.value[projectId]
    if (!current || timers.has(projectId)) return
    let saved = null
    try { saved = await window.electronAPI.getWorkbench(projectId) } catch { return }
    if (!saved) return
    const next = normalizeState(saved)
    const signature = value => JSON.stringify([value.bookmarks || [], value.bookmarkFolders || [], value.importedChromeUrls || []])
    if (signature(next) === signature(current)) return
    current.bookmarks = next.bookmarks
    current.bookmarkFolders = next.bookmarkFolders
    current.importedChromeUrls = next.importedChromeUrls
  }

  function setScroll(projectId, key, value, scope = 'main') {
    const target = targetState(projectId, scope)
    if (!target) return
    target.scroll[key] = Math.max(0, Number(value) || 0)
    if (scope !== 'clone') scheduleSave(projectId)
  }

  async function openWeb(projectId, url, key = '', scope = 'main') {
    try { return await open(projectId, createWebFile(url, key), scope) } catch { return 'invalid' }
  }

  function recordWebHistory(projectId, key, { url, title, loading, error }) {
    const current = states.value[projectId]
    if (!current || loading || error) return
    const signature = `${projectId}:${key}`
    const visit = visitedByTab.get(signature) !== url
    const next = updateWebHistory(current.webHistory, { url, title, visit })
    visitedByTab.set(signature, url)
    if (JSON.stringify(next) === JSON.stringify(current.webHistory)) return
    current.webHistory = next
    scheduleSave(projectId)
  }

  function clearWebHistory(projectId) {
    const current = states.value[projectId]
    if (!current) return
    current.webHistory = []
    scheduleSave(projectId)
  }

  function updateWeb(projectId, key, changes, scope = 'main') {
    const target = targetState(projectId, scope)
    const file = target?.files.find(item => item.key === key && item.type === 'web')
    if (!file) return
    let changed = false
    if (changes.url) {
      try {
        const url = createWebFile(changes.url, key).url
        if (file.url !== url) { file.url = url; changed = true }
      } catch { return }
    }
    if (changes.title !== undefined) {
      const name = String(changes.title || new URL(file.url).hostname).slice(0, 300)
      if (file.name !== name) { file.name = name; changed = true }
    }
    if (changed && scope !== 'clone') scheduleSave(projectId)
  }

  async function newTab(projectId, scope = 'main') {
    return open(projectId, blankFile(), scope)
  }

  return { states, cloneStates, ensure, ensureClone, state, viewState, open, openWeb, updateWeb, recordWebHistory, clearWebHistory, newTab, activate, move, reorder, close, closeAll, back, forward, toggleBookmark, renameBookmark, removeBookmark, reorderBookmarks, placeBookmark, createBookmarkFolder, renameBookmarkFolder, removeBookmarkFolder, moveBookmark, moveBookmarkFolder, importChromeBookmarks, refreshBookmarks, setScroll, saveNow }
})
