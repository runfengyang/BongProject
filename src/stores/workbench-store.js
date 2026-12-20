import { defineStore } from 'pinia'
import { ref } from 'vue'
import { createWebFile, normalizeWebHistory, updateWebHistory } from '../utils/web-tab.mjs'

export const MAX_WORKBENCH_FILES = 24

export const fileKey = file => {
  if (file.type === 'web') return String(file.key || '')
  if (file.type === 'asset') return `asset:${file.assetId}`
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
  const bookmarks = (Array.isArray(input.bookmarks) ? input.bookmarks : []).map(normalizeFile).filter(Boolean).slice(0, 60)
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
  return { files, active, history, cursor, bookmarks, webHistory, scroll }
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

  function ensureClone(projectId) {
    if (cloneStates.value[projectId]) return cloneStates.value[projectId]
    const base = state(projectId)
    const activeFile = base.files.find(file => file.key === base.active)
    const active = activeFile && activeFile.type !== 'web' ? base.active : (base.files.find(file => file.type !== 'web')?.key || '')
    let history = base.history.filter(key => base.files.some(file => file.key === key && file.type !== 'web'))
    if (active && history[history.length - 1] !== active) history.push(active)
    cloneStates.value[projectId] = {
      active,
      history,
      cursor: history.length ? history.length - 1 : -1,
      scroll: {}
    }
    return cloneStates.value[projectId]
  }

  function viewState(projectId, scope = 'main') {
    const base = state(projectId)
    if (scope !== 'clone') return base
    const slice = cloneStates.value[projectId]
    if (!slice) return base
    return { ...base, active: slice.active, history: slice.history, cursor: slice.cursor, scroll: slice.scroll }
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
    const existing = current.files.find(item => item.key === normalized.key)
    if (existing) {
      if (existing.type === 'web' && existing.url !== normalized.url) {
        existing.url = normalized.url
        existing.name = normalized.name
        scheduleSave(projectId)
      }
      activate(projectId, existing.key, scope)
      return 'existing'
    }
    if (current.files.length >= MAX_WORKBENCH_FILES) return 'limit'
    const blankIndex = current.files.findIndex(item => item.type === 'blank' && item.key === target.active)
    if (blankIndex !== -1 && normalized.type !== 'blank') {
      const blankKey = current.files[blankIndex].key
      current.files.splice(blankIndex, 1, normalized)
      for (const entry of [current, cloneStates.value[projectId]]) {
        if (!entry) continue
        if (entry.active === blankKey) entry.active = normalized.key
        entry.history = entry.history.map(item => item === blankKey ? normalized.key : item)
      }
      target.active = normalized.key
      target.history = target.history.slice(0, Math.max(0, target.cursor) + 1)
      if (target.history[target.history.length - 1] !== normalized.key) target.history.push(normalized.key)
      target.cursor = target.history.length - 1
      scheduleSave(projectId)
      return 'ok'
    }
    current.files.push(normalized)
    target.active = normalized.key
    target.history = target.history.slice(0, Math.max(0, target.cursor) + 1)
    if (target.history[target.history.length - 1] !== normalized.key) target.history.push(normalized.key)
    target.cursor = target.history.length - 1
    scheduleSave(projectId)
    return 'ok'
  }

  function activate(projectId, key, scope = 'main') {
    const current = states.value[projectId]
    if (!current || !current.files.some(file => file.key === key)) return
    const target = scope === 'clone' ? ensureClone(projectId) : current
    if (target.active === key) return
    target.active = key
    target.history = target.history.slice(0, Math.max(0, target.cursor) + 1)
    if (target.history[target.history.length - 1] !== key) target.history.push(key)
    target.cursor = target.history.length - 1
    if (scope !== 'clone') scheduleSave(projectId)
  }

  function move(projectId, key, targetKey, after = false) {
    const current = states.value[projectId]
    if (!current) return
    const from = current.files.findIndex(file => file.key === key)
    const target = current.files.findIndex(file => file.key === targetKey)
    if (from < 0 || target < 0 || from === target) return
    const [file] = current.files.splice(from, 1)
    let insertAt = target + (after ? 1 : 0)
    if (from < insertAt) insertAt -= 1
    current.files.splice(insertAt, 0, file)
    scheduleSave(projectId)
  }

  function reorder(projectId, keys) {
    const current = states.value[projectId]
    if (!current || !Array.isArray(keys)) return
    const byKey = new Map(current.files.map(file => [file.key, file]))
    const next = keys.map(key => byKey.get(key)).filter(Boolean)
    if (next.length !== current.files.length) return
    if (next.every((file, index) => file === current.files[index])) return
    current.files = next
    scheduleSave(projectId)
  }

  function close(projectId, key, scope = 'main') {
    const current = states.value[projectId]
    if (!current) return
    const index = current.files.findIndex(file => file.key === key)
    if (index === -1) return
    current.files = current.files.filter(file => file.key !== key)
    visitedByTab.delete(`${projectId}:${key}`)
    for (const target of [current, cloneStates.value[projectId]]) {
      if (!target) continue
      if (target.scroll && key in target.scroll) delete target.scroll[key]
      target.history = target.history.filter(item => item !== key)
      if (target.active === key) {
        target.active = current.files.length ? current.files[Math.min(index, current.files.length - 1)].key : ''
        target.history = target.history.slice(0, Math.max(0, target.cursor) + 1)
        if (target.active && target.history[target.history.length - 1] !== target.active) target.history.push(target.active)
        target.cursor = target.history.length ? target.history.length - 1 : -1
      } else {
        target.cursor = target.history.length ? Math.max(0, Math.min(target.cursor, target.history.length - 1)) : -1
      }
    }
    scheduleSave(projectId)
  }

  function closeAll(projectId, scope = 'main') {
    const current = states.value[projectId]
    if (!current) return
    for (const key of visitedByTab.keys()) if (key.startsWith(`${projectId}:`)) visitedByTab.delete(key)
    current.files = []
    for (const target of [current, cloneStates.value[projectId]]) {
      if (!target) continue
      target.active = ''
      target.history = []
      target.cursor = -1
      target.scroll = {}
    }
    scheduleSave(projectId)
  }

  function back(projectId, scope = 'main') {
    const current = states.value[projectId]
    if (!current) return
    const target = scope === 'clone' ? ensureClone(projectId) : current
    if (target.cursor <= 0) return
    target.cursor -= 1
    target.active = target.history[target.cursor]
    if (scope !== 'clone') scheduleSave(projectId)
  }

  function forward(projectId, scope = 'main') {
    const current = states.value[projectId]
    if (!current) return
    const target = scope === 'clone' ? ensureClone(projectId) : current
    if (target.cursor >= target.history.length - 1) return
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

  function setScroll(projectId, key, value, scope = 'main') {
    const current = states.value[projectId]
    if (!current) return
    const target = scope === 'clone' ? ensureClone(projectId) : current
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

  function updateWeb(projectId, key, changes) {
    const current = states.value[projectId]
    const file = current?.files.find(item => item.key === key && item.type === 'web')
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
    if (changed) scheduleSave(projectId)
  }

  async function newTab(projectId, scope = 'main') {
    const key = `blank:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`
    return open(projectId, { type: 'blank', key, name: '新标签页', kind: 'blank', path: '' }, scope)
  }

  return { states, cloneStates, ensure, ensureClone, state, viewState, open, openWeb, updateWeb, recordWebHistory, clearWebHistory, newTab, activate, move, reorder, close, closeAll, back, forward, toggleBookmark, setScroll, saveNow }
})
