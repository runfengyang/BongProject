export const LAST_HUB_TAB_KEY = 'bongproject:last-hub-tab-v1'

export const HUB_TAB_ICONS = {
  overview: '<g class="hub-glyph"><rect x="3.4" y="3.4" width="7.2" height="7.2" rx="2"/><rect x="13.4" y="3.4" width="7.2" height="7.2" rx="2"/><rect x="3.4" y="13.4" width="7.2" height="7.2" rx="2"/><rect class="hub-acc" x="13.4" y="13.4" width="7.2" height="7.2" rx="2"/></g>',
  ai: '<g class="hub-glyph"><path class="hub-spark" d="M11.4 3.4l2.2 5.8 5.8 2.2-5.8 2.2-2.2 5.8-2.2-5.8-5.8-2.2 5.8-2.2z"/><path class="hub-acc" d="M18.2 15.6l.7 1.9 1.9.7-1.9.7-.7 1.9-.7-1.9-1.9-.7 1.9-.7z"/></g>',
  calendar: '<g class="hub-glyph"><rect x="3.8" y="5.1" width="16.4" height="15.4" rx="2.2"/><path d="M4.2 9.7h15.6M8.2 3.5v3.6M15.8 3.5v3.6"/><circle class="hub-acc" cx="15.8" cy="15.2" r="1.9"/></g>',
  reminders: '<g class="hub-glyph"><path d="M18 14.9H6c1.5-1.4 1.9-3.2 1.9-5.9a4.1 4.1 0 0 1 8.2 0c0 2.7.4 4.5 1.9 5.9Z"/><circle class="hub-acc" cx="12" cy="18.5" r="1.5"/></g>',
  board: '<g class="hub-glyph"><rect x="4" y="4.2" width="4" height="15.6" rx="1.1" stroke-width="1.5"/><rect x="10" y="4.2" width="4" height="11.4" rx="1.1" stroke-width="1.5"/><rect x="16" y="4.2" width="4" height="7.2" rx="1.1" stroke-width="1.5"/><circle class="hub-acc" cx="18" cy="18.6" r="1.5"/></g>',
  notes: '<g class="hub-glyph"><g class="hub-pen"><path d="M15.6 3.4L18.6 6.4 12.2 12.8 8.2 13.8 9.2 9.8Z"/><path d="M14.2 4.8l3 3"/></g><path class="note-ink" d="M4.4 18.8c1.8-2.6 3.2 1.8 5.2-.6 1.6-1.9 3.2 1.4 5.2-.2 1.8-1.4 3.2.8 4.2-.2"/><circle class="note-dot" cx="20.1" cy="17.5" r="1.6"/></g>',
  paperwatch: '<g class="hub-glyph"><path d="M6.8 3.6h7.4l4.6 4.6v10.6a1.6 1.6 0 0 1-1.6 1.6H6.8A1.6 1.6 0 0 1 5.2 19V5.2a1.6 1.6 0 0 1 1.6-1.6Z"/><path d="M14 3.8v4.6h4.6"/><path d="M8.4 13.2h7.2"/><path class="hub-acc-line" d="M8.4 16.6h4.2" stroke-width="1.9"/></g>'
}

export const DEFAULT_LAST_HUB_TAB = { id: 'overview', label: '项目概况', fullPath: '/', icon: HUB_TAB_ICONS.overview }

const KNOWN_IDS = new Set(Object.keys(HUB_TAB_ICONS))

export function hubTabForRoute(route) {
  const path = String(route?.path || '')
  const fullPath = String(route?.fullPath || path || '/')
  if (route?.name === 'Project' || path.startsWith('/projects/') || path.startsWith('/habit')) return null
  if (path.startsWith('/paper-watch')) {
    const label = path.startsWith('/paper-watch/literature')
      ? 'Paper Watch · 文献管理'
      : path.startsWith('/paper-watch/rr')
        ? 'Paper Watch · R&R 管理'
        : path.startsWith('/paper-watch/settings')
          ? 'Paper Watch · 设置'
          : 'Paper Watch · 检索顶刊'
    return { id: 'paperwatch', label, fullPath, icon: HUB_TAB_ICONS.paperwatch }
  }
  const map = {
    '/': ['overview', '项目概况'],
    '/hub/ai': ['ai', 'AI 对话'],
    '/hub/calendar': ['calendar', '日历'],
    '/hub/reminders': ['reminders', '提醒'],
    '/hub/tasks': ['board', '任务看板'],
    '/hub/notes': ['notes', '便签']
  }
  const hit = map[path]
  if (!hit) return null
  return { id: hit[0], label: hit[1], fullPath: hit[0] === 'overview' ? '/' : path, icon: HUB_TAB_ICONS[hit[0]] }
}

export function loadLastHubTab(storage) {
  try {
    const raw = JSON.parse(storage?.getItem?.(LAST_HUB_TAB_KEY) || 'null')
    if (raw && KNOWN_IDS.has(raw.id) && typeof raw.fullPath === 'string' && raw.fullPath.startsWith('/') && !raw.fullPath.startsWith('//')) {
      return { id: raw.id, label: String(raw.label || DEFAULT_LAST_HUB_TAB.label), fullPath: raw.fullPath, icon: HUB_TAB_ICONS[raw.id] }
    }
  } catch { /* 忽略损坏缓存 */ }
  return { ...DEFAULT_LAST_HUB_TAB }
}

export function saveLastHubTab(storage, entry) {
  try { storage?.setItem?.(LAST_HUB_TAB_KEY, JSON.stringify({ id: entry.id, label: entry.label, fullPath: entry.fullPath })) } catch { /* 存储不可用时仅保留内存 */ }
}
