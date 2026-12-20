import { computed, ref } from 'vue'

const STORAGE_KEY = 'bongproject:asset-clipboard'

function readStored() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null')
    if (saved && Array.isArray(saved.entries) && saved.entries.length) return saved
  } catch { /* ignore invalid stored clipboard */ }
  return null
}

const state = ref(readStored())
const dirtyProjects = new Set()

export const assetClipboard = computed({
  get: () => state.value,
  set: value => {
    const next = value && Array.isArray(value.entries) && value.entries.length ? value : null
    state.value = next
    try {
      if (next) localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
      else localStorage.removeItem(STORAGE_KEY)
    } catch { /* keep in-memory clipboard */ }
  }
})

export function markAssetProjectsDirty(projectIds) {
  for (const value of projectIds || []) {
    const id = Number(value)
    if (Number.isSafeInteger(id) && id > 0) dirtyProjects.add(id)
  }
}

export function markAssetProjectDirty(projectId) {
  markAssetProjectsDirty([projectId])
}

export function consumeAssetProjectDirty(projectId) {
  const id = Number(projectId)
  if (!dirtyProjects.has(id)) return false
  dirtyProjects.delete(id)
  return true
}
