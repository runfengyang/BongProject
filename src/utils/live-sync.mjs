export const LIVE_SYNC_EVENT = 'bp:project-live-change'

let originSeq = 0

export function createLiveOrigin() {
  originSeq += 1
  return `live-${Date.now().toString(36)}-${originSeq}`
}

export function notifyLiveChange(projectId, entity, detail = {}) {
  const id = Number(projectId)
  if (!Number.isSafeInteger(id) || id <= 0) return
  const { origin = '', ...rest } = detail || {}
  window.dispatchEvent(new CustomEvent(LIVE_SYNC_EVENT, {
    detail: { ...rest, projectId: id, entity: String(entity || 'all'), origin: String(origin || '') }
  }))
}

function readEventDetail(event) {
  const raw = event?.detail
  if (raw && typeof raw === 'object') return raw
  if (typeof raw !== 'string') return null
  try {
    const detail = JSON.parse(raw)
    if (!detail || typeof detail !== 'object') return null
    return { ...detail, origin: detail.origin || 'preload' }
  } catch { return null }
}

export function onLiveChange(projectId, entity, handler, options = {}) {
  const id = Number(projectId)
  const origin = String(options.origin || '')
  const listener = event => {
    const detail = readEventDetail(event)
    if (!detail || Number(detail.projectId) !== id) return
    if (entity !== 'all' && detail.entity !== 'all' && detail.entity !== entity) return
    if (origin && detail.origin === origin) return
    handler(detail)
  }
  window.addEventListener(LIVE_SYNC_EVENT, listener)
  window.addEventListener('bp:live-mutation', listener)
  return () => {
    window.removeEventListener(LIVE_SYNC_EVENT, listener)
    window.removeEventListener('bp:live-mutation', listener)
  }
}
