<script setup>
import { computed, inject, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, reactive, ref, shallowRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import { dateTime, errorMessage, fileSize, FILE_KINDS, FILE_STATES, SOURCE_STATES } from '../stores/project-store'
import { readAssetIcons, writeAssetIcons } from '../stores/asset-cache'
import { useWorkbenchStore } from '../stores/workbench-store'
import { assetTypeLabel, moveArrayItem, normalizeAssetBrowserState, parentAssetPath, targetWorkbenchTarget } from '../utils/asset-browser.mjs'
import { defaultSortDirection, filterAssetRows, folderViewLocationKey, normalizeFolderViews, normalizeSortKeys, parseAssetQuery, recordFolderView, resolveFolderView, sortRows as sortRowsEngine } from '../../electron/shared/asset-query.mjs'
import { assetClipboard as clipboard, consumeAssetProjectDirty, markAssetProjectDirty, markAssetProjectsDirty } from '../utils/asset-clipboard.mjs'
import { createFloatingTabDrag } from '../utils/tab-drag.mjs'
import { takeAssetFocus } from '../utils/asset-focus.mjs'
import { onLiveChange } from '../utils/live-sync.mjs'
import PdfToolsDialog from '../components/pdf/PdfToolsDialog.vue'
import AssetStateBadge from '../components/AssetStateBadge.vue'
import { fileGlyph } from '../utils/file-glyph.mjs'

const PROGRESSIVE_LIMIT = 100
const ASSET_ZOOM_KEY = 'bongproject:asset-zoom'
const ASSET_ZOOM_MIN = 0.75
const ASSET_ZOOM_MAX = 2
function clampAssetZoom(value) { return Math.round(Math.min(ASSET_ZOOM_MAX, Math.max(ASSET_ZOOM_MIN, value)) * 10) / 10 }
function readAssetZoom() {
  try {
    const value = Number(localStorage.getItem(ASSET_ZOOM_KEY))
    return Number.isFinite(value) && value > 0 ? clampAssetZoom(value) : 1
  } catch { return 1 }
}
const assetZoom = ref(readAssetZoom())
let viewActive = true
function setAssetZoom(value) {
  const next = clampAssetZoom(value)
  assetZoom.value = next
  try { localStorage.setItem(ASSET_ZOOM_KEY, String(next)) } catch { /* keep in-memory zoom */ }
  flash(`缩放 ${Math.round(next * 100)}%`)
}
function adjustAssetZoom(delta) { setAssetZoom(assetZoom.value + delta) }
function resetAssetZoom() { setAssetZoom(1) }
const { projectId } = defineProps({ projectId: { type: Number, required: true } })
const api = window.electronAPI
const router = useRouter()
const workbench = useWorkbenchStore()
const parallelView = inject('projectParallelView', null)
const pdfTools = ref(null)
const pdfTarget = ref(null)
const workspace = shallowRef(null)
const directory = shallowRef({ rows: [], total: 0, sourceId: null, path: '', exists: true })
const directoryLoading = ref(false)
const fileLookup = reactive(new Map())
const folderLookup = reactive(new Map())
const contextHasOnline = ref(false)
const folderSummary = ref(null)
const sourceId = ref(null)
const currentPath = ref('')
const localPath = ref('')
const localEntries = shallowRef([])
const localLoading = ref(false)
const sideCollapsed = ref(false)
const searchOpen = ref(false)
const searchInputEl = ref(null)
const tabs = ref([])
const folderTabsEl = ref(null)
const truncatedTabId = ref('')
function onTabPointerEnter(tab, event) {
  const title = event?.currentTarget?.querySelector?.('.bp-finder-tab-title')
  truncatedTabId.value = title && title.scrollWidth > title.clientWidth + 1 ? tab.id : ''
}
let folderTabDrag = null
const activeTabId = ref('')
let tabSeq = 0
const activeTab = computed(() => tabs.value.find(tab => tab.id === activeTabId.value) || tabs.value[0] || null)

const COLUMN_DEFS = {
  name: { label: '名称' },
  size: { label: '大小' },
  kind: { label: '种类' },
  modified: { label: '修改时间' }
}
const COLUMN_KEYS = Object.keys(COLUMN_DEFS)
const DEFAULT_COLUMN_ORDER = ['name', 'size', 'kind', 'modified']
const DEFAULT_COLUMN_WIDTHS = { name: 320, size: 84, kind: 112, modified: 128 }
const COLUMN_MIN_WIDTHS = { name: 150, size: 62, kind: 78, modified: 96 }
const columnOrder = ref([...DEFAULT_COLUMN_ORDER])
const columnWidths = reactive({ ...DEFAULT_COLUMN_WIDTHS })
const tableWidth = ref(0)
const resizingCol = ref('')
const dragColumn = ref('')
const dragColumnTarget = ref({ key: '', side: '' })
let columnResize = null
let tableResizeObserver = null
let columnWidthsCustomized = false
const query = ref('')
const selectedId = ref(null)
const selectedKeys = ref(new Set())
let pendingFocusRequest = null
let pendingFocusTarget = null
const selectionAnchorKey = ref(null)
const marqueeRect = ref(null)
const marqueeActive = ref(false)
let marqueePress = null
let marqueeSuppressClick = false
const favorites = ref([])
const inspectorOpen = ref(false)
const inspectedKey = ref('')
const navigationHistory = ref([])
const forwardHistory = ref([])
const undoStack = ref([])
const sortKeys = ref([{ key: 'name', direction: 'asc' }])
const defaultSortKeys = ref([{ key: 'name', direction: 'asc' }])
const sortKey = computed(() => sortKeys.value[0]?.key || 'name')
const sortDirection = computed(() => sortKeys.value[0]?.direction || 'asc')
const folderSizes = reactive(new Map())
const folderSizeBusy = ref('')
const visibleLimit = ref(PROGRESSIVE_LIMIT)
const favoriteDropActive = ref(false)
const favoriteDropIndex = ref(null)
const favoriteDropMode = ref('')
const sourceDropId = ref(null)
const rootDropActive = ref(false)
const externalListDrop = ref(false)
const tabbarDropActive = ref(false)
const tabDropId = ref('')
const dropTargetKey = ref('')
const contextMenu = ref({ visible: false, x: 0, y: 0, target: null })
const shareMenu = ref({ visible: false, x: 0, y: 0, loading: false, error: '', services: [], paths: [], target: null })
const addMenuOpen = ref(false)
const sideScroll = ref(null)
const tableWrap = ref(null)
const scrollMemo = { table: 0, side: 0 }
const animateRows = ref(false)
let rowsAnimTimer = null
function enableRowsAnimation() {
  animateRows.value = true
  clearTimeout(rowsAnimTimer)
  rowsAnimTimer = setTimeout(() => { animateRows.value = false }, 700)
}
const renamingKey = ref('')
const renameTarget = ref(null)
const renameValue = ref('')
const renameError = ref('')
const renameBusy = ref(false)
const feedback = ref('')
const busy = ref('正在读取文件索引…')
const error = ref('')
let disposed = false
let renameClickTimer = null
let feedbackTimer
let errorTimer = null
let loadToken = 0
let localLoadToken = 0
let directoryToken = 0
let directoryLoadTimer = null
let favoriteFilesToken = 0
let contextOnlineTicket = 0
let tabsLoaded = false
let wheelZoomAccumulator = 0

const sources = computed(() => workspace.value?.sources || [])
const project = computed(() => workspace.value?.project)
const selected = computed(() => (selectedId.value ? fileLookup.get(selectedId.value) || null : null))
const selectedSource = computed(() => sources.value.find(item => item.id === selected.value?.source_id))
const currentSource = computed(() => sources.value.find(item => item.id === sourceId.value))
const selectedPath = computed(() => {
  if (!selected.value || !selectedSource.value) return ''
  return selectedSource.value.kind === 'file' ? selectedSource.value.path : `${selectedSource.value.path}/${selected.value.path}`
})
function localBaseName(value) {
  const parts = String(value || '').split('/').filter(Boolean)
  return parts.at(-1) || '/'
}
function sourceRootNode(source) {
  return { key: `s:${source.id}`, type: 'folder', name: source.name, path: '', modified_at: 0, source, children: [] }
}
function folderNodeFor(id, path) {
  const source = sources.value.find(item => item.id === id)
  if (!source) return null
  if (!path) return sourceRootNode(source)
  const key = `f:${source.id}:${path}`
  const row = sourceId.value === source.id && currentPath.value === path ? (directory.value.rows || []).find(item => item.key === key) : null
  const cached = folderLookup.get(key)
  return {
    key,
    type: 'folder',
    name: path.split('/').filter(Boolean).at(-1) || source.name,
    path,
    modified_at: row?.modified_at ?? cached?.modified_at ?? 0,
    source,
    children: []
  }
}
const currentNode = () => (sourceId.value ? folderNodeFor(sourceId.value, currentPath.value) : null)
function rememberFile(file) {
  if (file && Number.isSafeInteger(file.id)) fileLookup.set(file.id, file)
}
const selectedFolder = computed(() => {
  if (selected.value) return null
  const keys = [...selectedKeys.value]
  if (keys.length !== 1) return null
  const key = String(keys[0])
  const sourceMatch = /^s:(\d+)$/.exec(key)
  if (sourceMatch) return folderNodeFor(Number(sourceMatch[1]), '')
  const match = /^f:(\d+):(.*)$/.exec(key)
  return match ? folderNodeFor(Number(match[1]), match[2]) : null
})
const inspectedFile = computed(() => {
  const match = /^file:(\d+)$/.exec(inspectedKey.value)
  return match ? fileLookup.get(Number(match[1])) || null : null
})
const inspectedFolder = computed(() => {
  const sourceMatch = /^source:(\d+)$/.exec(inspectedKey.value)
  if (sourceMatch) return folderNodeFor(Number(sourceMatch[1]), '')
  const match = /^folder:(\d+):(.*)$/.exec(inspectedKey.value)
  return match ? folderNodeFor(Number(match[1]), match[2]) : null
})
const inspectedSource = computed(() => sources.value.find(item => item.id === (inspectedFile.value?.source_id ?? inspectedFolder.value?.source?.id)))
const inspectedPath = computed(() => {
  const file = inspectedFile.value
  if (!file || !inspectedSource.value) return ''
  return inspectedSource.value.kind === 'file' ? inspectedSource.value.path : `${inspectedSource.value.path}/${file.path}`
})
const inspectorVisible = computed(() => inspectorOpen.value && Boolean(inspectedFile.value || inspectedFolder.value))
const canInspect = computed(() => Boolean(selected.value || selectedFolder.value))
const localSource = computed(() => {
  if (!localPath.value) return null
  const parts = localPath.value.split('/').filter(Boolean)
  return { id: null, name: parts.at(-1) || '/', path: localPath.value, kind: 'directory', state: 'available', local: true }
})
const localRows = computed(() => (localEntries.value || []).map(entry => entry.isDirectory
  ? { key: `local-d:${entry.path}`, type: 'folder', name: entry.name, path: entry.path, modified_at: entry.modifiedAt, local: true, localPath: entry.path, source: localSource.value }
  : {
      key: `local-f:${entry.path}`,
      type: 'file',
      name: entry.name,
      local: true,
      file: { id: `local:${entry.path}`, source_id: null, path: entry.path, name: entry.name, kind: entry.kind, size: entry.size, modified_at: entry.modifiedAt, state: 'available', local: true }
    }))
const filtering = computed(() => Boolean(query.value.trim()))
const localSortedRows = computed(() => {
  const parsed = parseAssetQuery(query.value)
  const list = parsed.empty ? localRows.value : filterAssetRows(localRows.value, parsed, { includePath: true })
  return sortRowsEngine(list, { sortKeys: sortKeys.value, foldersFirst: true, labelOf: assetTypeLabel })
})
const projectRows = computed(() => {
  if (localPath.value) return []
  if (!sourceId.value && !filtering.value) return sources.value.map(source => sourceRootNode(source))
  return directory.value.rows || []
})
const rows = computed(() => (localPath.value ? localSortedRows.value : projectRows.value))
const displayedRows = computed(() => (localPath.value ? rows.value.slice(0, visibleLimit.value) : rows.value))
const totalRowCount = computed(() => {
  if (localPath.value) return localSortedRows.value.length
  if (!sourceId.value && !filtering.value) return sources.value.length
  return directory.value.total || 0
})
const limited = computed(() => displayedRows.value.length < totalRowCount.value)
const searchTruncated = computed(() => !localPath.value && Boolean(!sourceId.value && filtering.value && directory.value.truncated))
const locationTitle = computed(() => {
  if (localPath.value) return localBaseName(localPath.value)
  const scope = currentNode()?.name || currentSource.value?.name || '全部来源'
  if (query.value.trim()) return `${scope} · 筛选“${query.value.trim()}”`
  if (!sourceId.value) return '全部来源'
  return currentNode()?.name || currentSource.value?.name || '项目文件'
})
const breadcrumbs = computed(() => {
  if (localPath.value) {
    const crumbs = [{ sourceId: null, path: '', name: '/', localPath: '/' }]
    let prefix = ''
    for (const segment of localPath.value.split('/').filter(Boolean)) {
      prefix += `/${segment}`
      crumbs.push({ sourceId: null, path: '', name: segment, localPath: prefix })
    }
    return crumbs
  }
  const crumbs = [{ sourceId: null, path: '', name: '全部来源' }]
  if (!sourceId.value || !currentSource.value) return crumbs
  crumbs.push({ sourceId: sourceId.value, path: '', name: currentSource.value.name })
  let path = ''
  for (const segment of currentPath.value.split('/').filter(Boolean)) {
    path = path ? `${path}/${segment}` : segment
    crumbs.push({ sourceId: sourceId.value, path, name: segment })
  }
  return crumbs
})
const favoriteItems = computed(() => favorites.value.map(key => {
  if (key.startsWith('file:')) {
    const file = fileLookup.get(Number(key.slice(5)))
    return file ? { key, type: 'file', name: file.name, file } : null
  }
  if (key.startsWith('local-dir:')) {
    const path = key.slice('local-dir:'.length)
    return path.startsWith('/') ? { key, type: 'local-dir', name: localBaseName(path), path, isLocal: true } : null
  }
  if (key.startsWith('local-file:')) {
    const path = key.slice('local-file:'.length)
    return path.startsWith('/') ? { key, type: 'local-file', name: localBaseName(path), path, isLocal: true } : null
  }
  const match = /^folder:(\d+):(.*)$/.exec(key)
  const node = match ? folderNodeFor(Number(match[1]), match[2]) : null
  return node ? { key, type: 'folder', name: node.path ? node.name : (node.source?.name || node.name), node } : null
}).filter(Boolean))
const currentPathLabel = computed(() => {
  if (!currentSource.value) return '全部来源'
  const suffix = currentSource.value.kind === 'directory' && currentPath.value ? `/${currentPath.value}` : ''
  return `${currentSource.value.path}${suffix}`
})
const blankDestination = computed(() => {
  if (!currentSource.value || currentSource.value.kind !== 'directory') return null
  return { sourceId: currentSource.value.id, path: currentPath.value }
})
const canPaste = computed(() => Boolean(clipboard.value && ((blankDestination.value && currentSource.value?.state !== 'offline') || (localPath.value && !clipboard.value.cut))))
const canCreateFolder = computed(() => Boolean(blankDestination.value && currentSource.value?.state !== 'offline' && !filtering.value))

const fileIcons = shallowRef({})
let iconToken = 0
function iconFor(file) {
  if (!file || file.local) return ''
  return fileIcons.value[file.id] || ''
}
async function loadMissingIcons() {
  const ids = new Set()
  for (const row of displayedRows.value) if (row.type === 'file' && !row.file.local) ids.add(row.file.id)
  for (const item of favoriteItems.value) if (item.type === 'file') ids.add(item.file.id)
  if (selected.value && !selected.value.local) ids.add(selected.value.id)
  const cached = readAssetIcons(projectId)
  if (cached) {
    const merged = { ...fileIcons.value }
    let changed = false
    for (const id of ids) {
      if (!(id in merged) && cached.has(id)) { merged[id] = cached.get(id); changed = true }
    }
    if (changed) fileIcons.value = merged
  }
  const missing = [...ids].filter(id => !(id in fileIcons.value) && !cached?.has(id))
  if (!missing.length) return
  const token = ++iconToken
  for (let index = 0; index < missing.length; index += 80) {
    const batch = missing.slice(index, index + 80)
    try {
      const icons = await api.getAssetIcons(projectId, batch)
      if (disposed || token !== iconToken) return
      writeAssetIcons(projectId, icons)
      fileIcons.value = { ...fileIcons.value, ...icons }
    } catch { return }
  }
}
watch([displayedRows, favoriteItems, selected], loadMissingIcons)

const MENU_PATHS = {
  open: 'M4 5h16v14H4zM8 9h8M8 13h5',
  split: 'M4 5h16v14H4zM12 5v14',
  external: 'M14 4h6v6M20 4l-8 8M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5',
  eye: 'M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6ZM12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5Z',
  pin: 'M19 10c0 4-7 10-7 10S5 14 5 10a7 7 0 1 1 14 0ZM12 8a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z',
  copy: 'M8 8h12v12H8zM16 8V4H4v12h4',
  cut: 'M4 4l16 16M8 4l8 12M6 18a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM18 18a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z',
  paste: 'M9 5h6v3H9zM7 7H4v14h16V7h-3',
  rename: 'M4 20h4l10-10-4-4L4 16ZM13.5 6.5l4 4',
  newfolder: 'M3 6.5h6l2 2h10V19H3zM12 11v5M9.5 13.5h5',
  archive: 'M4 7h16v13H4zM3 4h18v3H3zM9 11h6',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5',
  star: 'm12 4 2.4 4.9 5.4.8-3.9 3.8.9 5.4-4.8-2.5-4.8 2.5.9-5.4L4.2 9.7l5.4-.8Z',
  remove: 'M5 12h14',
  download: 'M12 4v10m0 0 4-4m-4 4-4-4M5 19h14',
  refresh: 'M20 11a8 8 0 1 0-2.3 6.3M20 5v6h-6',
  reconnect: 'M20 11a8 8 0 1 0-2.3 6.3M20 5v6h-6',
  unlink: 'M10 13a5 5 0 0 0 7 0l2-2a5 5 0 0 0-7-7l-1 1M14 11a5 5 0 0 0-7 0l-2 2a5 5 0 0 0 7 7l1-1',
  tab: 'M4 5h16v14H4zM4 9h16',
  details: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM12 10v5M12 7h.01',
  share: 'M12 15V4M8.5 7.5 12 4l3.5 3.5M5 12v7h14v-7',
  all: 'M4 5h16M4 12h16M4 19h16'
}

const preferenceKey = id => `bongproject:asset-browser:${id}`
const legacyNavigationKey = id => `bongproject:asset-nav:${id}`
const tabsKey = id => `bongproject:asset-tabs:${id}`
const columnsKey = id => `bongproject:asset-columns:${id}`
const limitsKey = id => `bongproject:asset-limits:${id}`
const sidebarKey = id => `bongproject:asset-sidebar:${id}`
function locationLimitKey(local, src, relativePath) {
  return local ? `local:${local}` : `src:${src ?? 'all'}:${relativePath || ''}`
}
const folderViewsKey = id => `bongproject:asset-folder-views:${id}`
function readFolderViews() {
  try { return normalizeFolderViews(JSON.parse(localStorage.getItem(folderViewsKey(projectId)) || '{}')) } catch { return {} }
}
function currentFolderViewKey() {
  return folderViewLocationKey({ localPath: localPath.value, sourceId: sourceId.value, path: currentPath.value })
}
// IPC arguments are structured-cloned: strip Vue's reactive Proxies before sending.
function plainSortKeys() {
  return sortKeys.value.map(item => ({ key: item.key, direction: item.direction }))
}
function applyFolderView() {
  const resolved = resolveFolderView(readFolderViews(), currentFolderViewKey())
  sortKeys.value = resolved?.sortKeys?.length ? resolved.sortKeys : defaultSortKeys.value
}
function saveFolderView() {
  const key = currentFolderViewKey()
  if (key === 'src:all') return
  const next = recordFolderView(readFolderViews(), key, { sortKeys: sortKeys.value })
  try { localStorage.setItem(folderViewsKey(projectId), JSON.stringify(next)) } catch { /* keep in-memory order */ }
}
function absoluteAssetPath(source, relative) {
  if (!source) return ''
  const root = String(source.path || '').replace(/\/+$/, '')
  const rel = String(relative || '').replace(/^\/+/, '')
  return rel ? `${root}/${rel}` : root
}
function recordVisit(path, isDir) {
  if (!path) return
  api.recordAssetVisit?.(path, Boolean(isDir)).catch(() => {})
}
function readLimitStore() {
  try {
    const raw = JSON.parse(localStorage.getItem(limitsKey(projectId)) || '{}')
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  } catch { return {} }
}
function readStoredVisibleLimit() {
  const value = readLimitStore()[locationLimitKey(localPath.value, sourceId.value, currentPath.value)]
  if (value === 'all') return Number.POSITIVE_INFINITY
  const number = Number(value)
  return Number.isFinite(number) && number > PROGRESSIVE_LIMIT ? number : PROGRESSIVE_LIMIT
}
function applyStoredVisibleLimit() {
  visibleLimit.value = readStoredVisibleLimit()
}
function setVisibleLimit(value, persist = true) {
  const next = value === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : Math.max(PROGRESSIVE_LIMIT, Math.round(Number(value) || 0))
  visibleLimit.value = next
  if (!persist) return
  const store = readLimitStore()
  const key = locationLimitKey(localPath.value, sourceId.value, currentPath.value)
  if (next === Number.POSITIVE_INFINITY) store[key] = 'all'
  else if (next > PROGRESSIVE_LIMIT) store[key] = next
  else delete store[key]
  try { localStorage.setItem(limitsKey(projectId), JSON.stringify(store)) } catch { /* keep the in-memory limit */ }
}
function showMoreRows() { setVisibleLimit(visibleLimit.value + PROGRESSIVE_LIMIT) }
function showAllRows() { setVisibleLimit(Number.POSITIVE_INFINITY) }
function collapseRows() { setVisibleLimit(PROGRESSIVE_LIMIT) }
let savedScrollTop = 0
let saveNavTimer = null

function readLegacyNavigation() {
  try {
    const raw = JSON.parse(localStorage.getItem(legacyNavigationKey(projectId)) || 'null')
    if (!raw || typeof raw !== 'object') return null
    return {
      sourceId: Number.isSafeInteger(raw.sourceId) ? raw.sourceId : null,
      path: typeof raw.path === 'string' && raw.path.length < 4096 ? raw.path : '',
      selectedId: Number.isSafeInteger(raw.selectedId) ? raw.selectedId : null,
      scrollTop: Number.isFinite(raw.scrollTop) && raw.scrollTop > 0 ? Math.round(raw.scrollTop) : 0
    }
  } catch { return null }
}

function createTabState(extra = {}) {
  tabSeq += 1
  const normalizeHistory = list => (Array.isArray(list) ? list : [])
    .filter(entry => entry && ((typeof entry.localPath === 'string' && entry.localPath.startsWith('/')) || ((entry.sourceId === null || Number.isSafeInteger(entry.sourceId)) && typeof entry.path === 'string')))
    .slice(-50)
    .map(entry => typeof entry.localPath === 'string'
      ? { localPath: entry.localPath.slice(0, 4096) }
      : { sourceId: entry.sourceId, path: entry.path.slice(0, 4096) })
  return {
    id: `at-${Date.now().toString(36)}-${tabSeq}`,
    sourceId: Number.isSafeInteger(extra.sourceId) ? extra.sourceId : null,
    path: typeof extra.path === 'string' ? extra.path.slice(0, 4096) : '',
    localPath: typeof extra.localPath === 'string' && extra.localPath.startsWith('/') ? extra.localPath.slice(0, 4096) : '',
    query: typeof extra.query === 'string' ? extra.query : '',
    selectedId: Number.isSafeInteger(extra.selectedId) ? extra.selectedId : null,
    selectedKeys: Array.isArray(extra.selectedKeys) ? extra.selectedKeys.filter(key => typeof key === 'string').slice(0, 2000) : [],
    history: normalizeHistory(extra.history),
    forward: normalizeHistory(extra.forward),
    scrollTop: Number.isFinite(extra.scrollTop) && extra.scrollTop > 0 ? Math.round(extra.scrollTop) : 0
  }
}

function readTabsState() {
  try {
    const raw = JSON.parse(localStorage.getItem(tabsKey(projectId)) || 'null')
    if (raw && Array.isArray(raw.tabs)) {
      const restored = raw.tabs.slice(0, 12).filter(tab => tab && typeof tab === 'object' && typeof tab.id === 'string').map(tab => createTabState(tab))
      if (restored.length) {
        tabs.value = restored
        activeTabId.value = restored.some(tab => tab.id === raw.activeId) ? raw.activeId : restored[0].id
        savedScrollTop = activeTab.value?.scrollTop || 0
        return
      }
    }
  } catch { /* fall back below */ }
  const legacy = readLegacyNavigation()
  const first = createTabState(legacy ? {
    sourceId: legacy.sourceId,
    path: legacy.path,
    selectedId: legacy.selectedId,
    selectedKeys: legacy.selectedId ? [`a:${legacy.selectedId}`] : [],
    scrollTop: legacy.scrollTop
  } : {})
  tabs.value = [first]
  activeTabId.value = first.id
  savedScrollTop = first.scrollTop
}

function serializeTab(tab) {
  return {
    id: tab.id,
    sourceId: tab.sourceId,
    path: tab.path,
    localPath: tab.localPath || '',
    query: tab.query,
    selectedId: tab.selectedId,
    selectedKeys: Array.isArray(tab.selectedKeys) ? [...tab.selectedKeys] : [],
    history: Array.isArray(tab.history) ? [...tab.history] : [],
    forward: Array.isArray(tab.forward) ? [...tab.forward] : [],
    scrollTop: tab.scrollTop || 0
  }
}

function captureActiveTab() {
  const tab = activeTab.value
  if (!tab) return
  if (tableWrap.value) savedScrollTop = tableWrap.value.scrollTop || 0
  tab.sourceId = sourceId.value
  tab.path = currentPath.value
  tab.localPath = localPath.value
  tab.query = query.value
  tab.selectedId = selectedId.value
  tab.selectedKeys = [...selectedKeys.value]
  tab.history = [...navigationHistory.value]
  tab.forward = [...forwardHistory.value]
  tab.scrollTop = savedScrollTop
}

function saveTabs() {
  captureActiveTab()
  if (!tabs.value.length) return
  try {
    localStorage.setItem(tabsKey(projectId), JSON.stringify({ activeId: activeTabId.value, tabs: tabs.value.map(serializeTab) }))
  } catch { /* keep in-memory tabs if storage is unavailable */ }
}

function scheduleNavigationSave() {
  clearTimeout(saveNavTimer)
  saveNavTimer = setTimeout(saveTabs, 250)
}

function pruneHistoryForSources(list) {
  return (Array.isArray(list) ? list : []).filter(entry => {
    if (typeof entry?.localPath === 'string') return entry.localPath.startsWith('/')
    if (entry?.sourceId === null) return true
    return sources.value.some(source => source.id === entry?.sourceId)
  })
}
function restoreTabRefs(tab) {
  if (!tab) return
  const local = typeof tab.localPath === 'string' && tab.localPath.startsWith('/') ? tab.localPath : ''
  localPath.value = local
  const validSource = !local && tab.sourceId && sources.value.some(item => item.id === tab.sourceId) ? tab.sourceId : null
  sourceId.value = validSource
  currentPath.value = !local && validSource && typeof tab.path === 'string' ? tab.path : ''
  query.value = tab.query || ''
  const restoredKeys = new Set((tab.selectedKeys || []).filter(key => {
    const value = String(key)
    if (value.startsWith('local-d:') || value.startsWith('local-f:')) return Boolean(local)
    if (value.startsWith('a:')) return !local
    const sourceMatch = /^s:(\d+)$/.exec(value)
    if (sourceMatch) return Boolean(validSource && Number(sourceMatch[1]) === validSource)
    const match = /^f:(\d+):(.*)$/.exec(value)
    return Boolean(match && sources.value.some(source => source.id === Number(match[1])))
  }))
  selectedKeys.value = restoredKeys
  const lastKey = [...restoredKeys].at(-1) || null
  selectionAnchorKey.value = tab.selectedId && restoredKeys.has(fileKey(tab.selectedId)) ? fileKey(tab.selectedId) : lastKey
  selectedId.value = !local && tab.selectedId ? tab.selectedId : keyFileId(lastKey)
  navigationHistory.value = pruneHistoryForSources(tab.history || [])
  forwardHistory.value = pruneHistoryForSources(tab.forward || [])
  savedScrollTop = tab.scrollTop || 0
  if (local) {
    restoreLocalDirectory(local)
  } else {
    localLoadToken += 1
    localEntries.value = []
    localLoading.value = false
    if (tabsLoaded) scheduleDirectoryLoad()
  }
}

function syncActiveTabFromRefs() {
  const tab = activeTab.value
  if (!tab || !tabsLoaded) return
  tab.sourceId = sourceId.value
  tab.path = currentPath.value
  tab.localPath = localPath.value
  tab.query = query.value
  tab.selectedId = selectedId.value
  tab.selectedKeys = [...selectedKeys.value]
  tab.history = [...navigationHistory.value]
  tab.forward = [...forwardHistory.value]
  scheduleNavigationSave()
}

function tabTitle(tab) {
  if (!tab) return '全部来源'
  if (tab.localPath) return localBaseName(tab.localPath)
  if (tab.sourceId === null) return '全部来源'
  const source = sources.value.find(item => item.id === tab.sourceId)
  if (!source) return '全部来源'
  if (source.kind === 'directory' && tab.path) return tab.path.split('/').filter(Boolean).at(-1) || source.name
  return source.name || '文件夹'
}

function activateTab(id) {
  if (id === activeTabId.value) return
  const next = tabs.value.find(tab => tab.id === id)
  if (!next) return
  captureActiveTab()
  activeTabId.value = id
  restoreTabRefs(next)
  closeContextMenu()
  nextTick(() => {
    if (tableWrap.value) tableWrap.value.scrollTop = savedScrollTop
    updateTableWidth()
  })
  scheduleNavigationSave()
}

function openNewTab(nextSourceId = null, nextPath = '', activate = true) {
  if (tabs.value.length >= 12) {
    flash('最多同时打开 12 个标签')
    return null
  }
  if (activate) captureActiveTab()
  const tab = createTabState({ sourceId: nextSourceId, path: nextPath })
  tabs.value = [...tabs.value, tab]
  if (activate) {
    activeTabId.value = tab.id
    restoreTabRefs(tab)
    nextTick(() => {
      updateTableWidth()
      searchInputEl.value?.blur?.()
    })
    scheduleNavigationSave()
  }
  return tab
}

function openInNewTab(nextSourceId = null, nextPath = '') {
  const existing = tabs.value.find(tab => tab.sourceId === nextSourceId && tab.path === (nextPath || ''))
  if (existing) {
    activateTab(existing.id)
    return existing
  }
  return openNewTab(nextSourceId, nextPath || '', true)
}

function closeTab(id) {
  const tab = tabs.value.find(item => item.id === id)
  if (!tab) return
  if (tabs.value.length === 1) {
    const fresh = createTabState({})
    tabs.value = [fresh]
    activeTabId.value = fresh.id
    restoreTabRefs(fresh)
    nextTick(updateTableWidth)
    scheduleNavigationSave()
    return
  }
  const index = tabs.value.indexOf(tab)
  const wasActive = activeTabId.value === id
  tabs.value = tabs.value.filter(item => item.id !== id)
  if (wasActive) {
    const next = tabs.value[Math.min(index, tabs.value.length - 1)]
    activeTabId.value = next.id
    restoreTabRefs(next)
    nextTick(() => {
      if (tableWrap.value) tableWrap.value.scrollTop = savedScrollTop
      updateTableWidth()
    })
  }
  scheduleNavigationSave()
}

function reorderFolderTabs(keys) {
  const byId = new Map(tabs.value.map(tab => [String(tab.id), tab]))
  const next = keys.map(key => byId.get(String(key))).filter(Boolean)
  if (next.length === tabs.value.length) {
    tabs.value = next
    scheduleNavigationSave()
  }
  return nextTick()
}

function readColumnConfig() {
  columnWidthsCustomized = false
  try {
    const raw = JSON.parse(localStorage.getItem(columnsKey(projectId)) || 'null')
    if (raw && typeof raw === 'object') {
      columnWidthsCustomized = Boolean(raw.widths && typeof raw.widths === 'object')
      if (Array.isArray(raw.order)) {
        const valid = raw.order.filter(key => COLUMN_KEYS.includes(key))
        for (const key of COLUMN_KEYS) if (!valid.includes(key)) valid.push(key)
        columnOrder.value = ['name', ...valid.filter(key => key !== 'name')]
      }
      if (raw.widths && typeof raw.widths === 'object') {
        for (const key of COLUMN_KEYS) {
          const width = Number(raw.widths[key])
          columnWidths[key] = Number.isFinite(width) && width > 0
            ? Math.min(900, Math.max(COLUMN_MIN_WIDTHS[key], Math.round(width)))
            : DEFAULT_COLUMN_WIDTHS[key]
        }
      }
      const storedKeys = normalizeSortKeys({ sortKeys: raw.sortKeys, sortKey: raw.sortKey, sortDirection: raw.sortDirection })
      if (storedKeys.length) {
        defaultSortKeys.value = storedKeys
        sortKeys.value = storedKeys
      }
    }
  } catch { /* use defaults */ }
  nextTick(updateTableWidth)
}

function saveColumnConfig() {
  try {
    localStorage.setItem(columnsKey(projectId), JSON.stringify({
      order: columnOrder.value,
      widths: { ...columnWidths },
      sortKey: sortKey.value,
      sortDirection: sortDirection.value,
      sortKeys: sortKeys.value
    }))
  } catch { /* keep in-memory columns */ }
}

function updateTableWidth() {
  const available = tableWrap.value?.clientWidth || 0
  if (available > 0 && !columnWidthsCustomized && columnOrder.value[0] === 'name') {
    const other = columnOrder.value.filter(key => key !== 'name').reduce((sum, key) => sum + (Number(columnWidths[key]) || 0), 0)
    const target = Math.max(DEFAULT_COLUMN_WIDTHS.name, Math.round(available - other))
    if (columnWidths.name !== target) {
      columnWidthsCustomized = true
      columnWidths.name = target
    }
  }
  const total = columnOrder.value.reduce((sum, key) => sum + (Number(columnWidths[key]) || 0), 0)
  tableWidth.value = Math.max(total, available)
}

let tableWidthFrame = 0
function scheduleTableWidth() {
  cancelAnimationFrame(tableWidthFrame)
  tableWidthFrame = requestAnimationFrame(updateTableWidth)
}

function columnLabel(key) {
  return COLUMN_DEFS[key]?.label || key
}

function columnClass(key) {
  if (key === 'size') return 'bp-col-size'
  if (key === 'kind') return 'bp-col-kind'
  if (key === 'modified') return 'bp-col-time'
  return 'bp-col-name'
}

function folderCellValue(row, key) {
  if (key === 'size') {
    if (folderSizeBusy.value === row.key) return '…'
    const measured = folderSizes.get(row.key)
    return measured ? fileSize(measured.bytes) : '—'
  }
  if (key === 'kind') return '文件夹'
  if (key === 'modified') return dateTime(row.modified_at)
  return row.name
}

async function computeFolderSize(target) {
  if (!target || folderSizeBusy.value) return
  let key = ''
  let request = null
  let label = ''
  if (target.type === 'folder' && target.node) {
    const node = target.node
    if (node.local || node.source?.kind !== 'directory') return
    key = node.key
    label = node.name
    request = () => api.assetFolderSize(projectId, node.source.id, node.path || '')
  } else if (target.type === 'localRow' && target.row?.type === 'folder') {
    key = target.row.key
    label = target.row.name
    request = () => api.localFolderSize(target.row.localPath || target.row.path)
  }
  if (!request) return
  folderSizeBusy.value = key
  error.value = ''
  try {
    const result = await request()
    if (disposed) return
    folderSizes.set(key, result)
    const row = displayedRows.value.find(item => item.key === key)
    if (row) row.folderSize = result.bytes
    flash(`「${label}」${fileSize(result.bytes)}，${result.files} 个文件${result.partial ? '（部分子文件夹不可读）' : ''}`)
  } catch (failure) {
    if (!errorMessage(failure).includes('已取消')) error.value = errorMessage(failure)
  } finally {
    if (folderSizeBusy.value === key) folderSizeBusy.value = ''
  }
}

function fileCellValue(file, key) {
  if (key === 'size') return fileSize(file.size)
  if (key === 'kind') return assetTypeLabel(file)
  if (key === 'modified') return dateTime(file.modified_at)
  return file.name
}

function onColumnResizeMove(event) {
  if (!columnResize) return
  const scale = assetZoom.value || 1
  const next = Math.max(COLUMN_MIN_WIDTHS[columnResize.key] || 60, Math.round(columnResize.startWidth + (event.clientX - columnResize.startX) / scale))
  if (columnWidths[columnResize.key] !== next) {
    columnWidths[columnResize.key] = next
    updateTableWidth()
  }
}

function stopColumnResize() {
  if (!columnResize) return
  columnWidthsCustomized = true
  columnResize = null
  resizingCol.value = ''
  document.body.style.cursor = ''
  document.body.style.userSelect = ''
  document.removeEventListener('pointermove', onColumnResizeMove)
  document.removeEventListener('pointerup', stopColumnResize)
  document.removeEventListener('pointercancel', stopColumnResize)
  saveColumnConfig()
}

function startColumnResize(event, key) {
  if (event.button !== undefined && event.button !== 0) return
  event.preventDefault()
  event.stopPropagation()
  columnResize = { key, startX: event.clientX, startWidth: columnWidths[key] }
  resizingCol.value = key
  document.body.style.cursor = 'col-resize'
  document.body.style.userSelect = 'none'
  document.addEventListener('pointermove', onColumnResizeMove)
  document.addEventListener('pointerup', stopColumnResize)
  document.addEventListener('pointercancel', stopColumnResize)
}

function endColumnDrag() {
  dragColumn.value = ''
  dragColumnTarget.value = { key: '', side: '' }
}

function onColumnDragStart(event, key) {
  if (key === 'name' || columnResize) {
    event.preventDefault()
    return
  }
  dragColumn.value = key
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData('text/plain', `asset-column:${key}`)
}

function onColumnDragOver(event, key) {
  if (!dragColumn.value || key === 'name') return
  event.preventDefault()
  event.dataTransfer.dropEffect = 'move'
  const rect = event.currentTarget.getBoundingClientRect()
  const side = event.clientX < rect.left + rect.width / 2 ? 'before' : 'after'
  dragColumnTarget.value = { key, side }
}

function onColumnDrop(event, key) {
  if (!dragColumn.value || key === 'name') {
    endColumnDrag()
    return
  }
  event.preventDefault()
  const side = dragColumnTarget.value.key === key ? dragColumnTarget.value.side : 'before'
  const rest = columnOrder.value.filter(item => item !== 'name' && item !== dragColumn.value)
  let index = rest.indexOf(key)
  if (index < 0) index = rest.length - 1
  if (side === 'after') index += 1
  rest.splice(index, 0, dragColumn.value)
  columnOrder.value = ['name', ...rest]
  endColumnDrag()
  saveColumnConfig()
  nextTick(updateTableWidth)
}

function onTableScroll() {
  savedScrollTop = tableWrap.value?.scrollTop || 0
  if (activeTab.value) activeTab.value.scrollTop = savedScrollTop
  scheduleNavigationSave()
}

function toggleSidebar() {
  sideCollapsed.value = !sideCollapsed.value
  try { localStorage.setItem(sidebarKey(projectId), sideCollapsed.value ? '1' : '0') } catch { /* ignore */ }
  nextTick(scheduleTableWidth)
}

function toggleSearch() {
  searchOpen.value = !searchOpen.value
  if (searchOpen.value) nextTick(() => searchInputEl.value?.focus())
}

function closeSearch() {
  searchOpen.value = false
  query.value = ''
}

function currentLocation() {
  return localPath.value ? { localPath: localPath.value } : { sourceId: sourceId.value, path: currentPath.value }
}

async function restoreLocalDirectory(targetPath) {
  const token = ++localLoadToken
  localLoading.value = true
  error.value = ''
  try {
    const data = await api.readLocalDirectory(targetPath)
    if (disposed || token !== localLoadToken) return null
    localPath.value = data.path
    localEntries.value = data.entries || []
    const tab = activeTab.value
    if (tab) tab.localPath = data.path
    return data
  } catch (failure) {
    if (!disposed && token === localLoadToken) {
      error.value = errorMessage(failure)
      localEntries.value = []
    }
    return null
  } finally {
    if (!disposed && token === localLoadToken) localLoading.value = false
  }
}

async function navigateLocal(targetPath, record = true) {
  if (!targetPath) return false
  const token = ++localLoadToken
  localLoading.value = true
  error.value = ''
  try {
    const data = await api.readLocalDirectory(targetPath)
    if (disposed || token !== localLoadToken) return false
    if (record && (localPath.value !== data.path || sourceId.value !== null)) {
      navigationHistory.value = [...navigationHistory.value.slice(-49), currentLocation()]
      forwardHistory.value = []
    }
    localPath.value = data.path
    sourceId.value = null
    currentPath.value = ''
    localEntries.value = data.entries || []
    clearSelection()
    query.value = ''
    recordVisit(data.path, true)
    nextTick(() => {
      if (tableWrap.value) tableWrap.value.scrollTop = 0
      updateTableWidth()
    })
    return true
  } catch (failure) {
    if (!disposed && token === localLoadToken) {
      error.value = errorMessage(failure)
      flash(error.value)
    }
    return false
  } finally {
    if (!disposed && token === localLoadToken) localLoading.value = false
  }
}

async function openNewLocalTab(targetPath, activate = true) {
  try {
    const data = await api.readLocalDirectory(targetPath)
    const existing = tabs.value.find(tab => tab.localPath === data.path)
    if (existing) {
      activateTab(existing.id)
      return existing
    }
    if (tabs.value.length >= 12) {
      flash('最多同时打开 12 个标签')
      return null
    }
    if (activate) captureActiveTab()
    const tab = createTabState({ localPath: data.path })
    tabs.value = [...tabs.value, tab]
    if (activate) {
      activeTabId.value = tab.id
      restoreTabRefs(tab)
      nextTick(() => {
        updateTableWidth()
        if (tableWrap.value) tableWrap.value.scrollTop = 0
      })
      scheduleNavigationSave()
    }
    return tab
  } catch (failure) {
    error.value = errorMessage(failure)
    flash(error.value)
    return null
  }
}

async function openLocalByPath(targetPath) {
  if (!targetPath) return
  try { await api.openLocalPath(targetPath) } catch (failure) { flash(errorMessage(failure)) }
}

async function revealLocalByPath(targetPath) {
  if (!targetPath) return
  try { await api.revealLocalPath(targetPath) } catch (failure) { flash(errorMessage(failure)) }
}

function goCrumb(crumb) {
  if (crumb?.localPath) navigateLocal(crumb.localPath)
  else if (crumb) navigate(crumb.sourceId, crumb.path)
}

async function addLocalFavorites(paths) {
  if (!paths.length) return
  try {
    const items = await api.inspectLocalPaths(paths)
    if (!items.length) {
      flash('没有可收藏的文件或文件夹')
      return
    }
    const keys = items.map(item => `${item.isDirectory ? 'local-dir' : 'local-file'}:${item.path}`)
    favorites.value = normalizeAssetBrowserState({ favorites: [...favorites.value, ...keys] }).favorites
    persistPreferences()
    flash(keys.length === 1 ? '已添加到收藏' : `已收藏 ${keys.length} 项`)
  } catch (failure) {
    flash(errorMessage(failure))
  }
}

function readPreferences() {
  try {
    const raw = JSON.parse(localStorage.getItem(preferenceKey(projectId)) || '{}')
    const prefs = normalizeAssetBrowserState(raw)
    prefs.inspectedKey = typeof raw?.inspectedKey === 'string' && raw.inspectedKey.length < 2000 ? raw.inspectedKey : ''
    return prefs
  } catch {
    return { ...normalizeAssetBrowserState(), inspectedKey: '' }
  }
}
function persistPreferences() {
  try { localStorage.setItem(preferenceKey(projectId), JSON.stringify({ favorites: favorites.value, inspector: inspectorOpen.value, inspectedKey: inspectedKey.value })) } catch { /* keep the in-memory state if storage is unavailable */ }
}
function flash(message) {
  clearTimeout(feedbackTimer)
  feedback.value = message
  feedbackTimer = setTimeout(() => { feedback.value = '' }, 2800)
}
const isFavorite = key => favorites.value.includes(key)
function toggleFavorite(key) {
  favorites.value = isFavorite(key) ? favorites.value.filter(item => item !== key) : [...favorites.value, key]
  favorites.value = normalizeAssetBrowserState({ favorites: favorites.value }).favorites
  persistPreferences()
}
function selectionInspectKey() {
  if (selected.value) return `file:${selected.value.id}`
  const node = selectedFolder.value
  if (!node) return ''
  return node.path ? `folder:${node.source.id}:${node.path}` : `source:${node.source.id}`
}
function toggleInspector() {
  if (inspectorOpen.value && inspectorVisible.value) {
    inspectorOpen.value = false
    persistPreferences()
    return
  }
  const key = selectionInspectKey()
  if (!key) return
  inspectedKey.value = key
  inspectorOpen.value = true
  persistPreferences()
}
function navigate(id, path = '', record = true) {
  const nextSource = id
  const nextPath = path || ''
  if (record && (localPath.value || nextSource !== sourceId.value || nextPath !== currentPath.value)) {
    navigationHistory.value = [...navigationHistory.value.slice(-49), currentLocation()]
    forwardHistory.value = []
  }
  localLoadToken += 1
  localLoading.value = false
  localPath.value = ''
  localEntries.value = []
  sourceId.value = nextSource
  currentPath.value = nextPath
  clearSelection()
  query.value = ''
  const targetSource = sources.value.find(item => item.id === nextSource)
  if (targetSource?.kind === 'directory') recordVisit(absoluteAssetPath(targetSource, nextPath), true)
}
function goBack() {
  const previous = navigationHistory.value.at(-1)
  if (!previous) return
  forwardHistory.value = [...forwardHistory.value, currentLocation()]
  navigationHistory.value = navigationHistory.value.slice(0, -1)
  if (previous.localPath) navigateLocal(previous.localPath, false)
  else navigate(previous.sourceId, previous.path, false)
}
function goForward() {
  const next = forwardHistory.value.at(-1)
  if (!next) return
  navigationHistory.value = [...navigationHistory.value, currentLocation()]
  forwardHistory.value = forwardHistory.value.slice(0, -1)
  if (next.localPath) navigateLocal(next.localPath, false)
  else navigate(next.sourceId, next.path, false)
}
function goUp() {
  if (filtering.value) { query.value = ''; return }
  if (localPath.value) {
    const base = localPath.value.replace(/\/+$/, '')
    const index = base.lastIndexOf('/')
    const parent = index > 0 ? base.slice(0, index) : '/'
    if (parent !== localPath.value) navigateLocal(parent)
    return
  }
  if (currentPath.value) navigate(sourceId.value, parentAssetPath(currentPath.value))
  else if (sourceId.value) navigate(null)
}
function clearSelection() {
  selectedId.value = null
  selectedKeys.value = new Set()
  selectionAnchorKey.value = null
}
const fileKey = id => `a:${id}`
const keyFileId = key => (String(key || '').startsWith('a:') ? Number(String(key).slice(2)) : null)
function applySelection(keys, primaryKey = null) {
  selectedKeys.value = new Set(keys)
  const primary = primaryKey ?? (keys.length ? keys[keys.length - 1] : null)
  selectionAnchorKey.value = primary
  selectedId.value = keyFileId(primary)
}
// single 选择的旧调用点只改 selectedId，这里兜底把集合收敛到同一个文件；
// 选中的是文件夹时 selectedId 为 null，交给集合本身表达，不能反过来清空集合。
watch(selectedId, id => {
  if (id === null || id === undefined) return
  const key = fileKey(id)
  if (!selectedKeys.value.has(key)) {
    selectedKeys.value = new Set([key])
    selectionAnchorKey.value = key
  }
})
function visibleRowKeys() {
  return displayedRows.value.map(row => row.key)
}
function selectAllRows() {
  const keys = visibleRowKeys()
  if (!keys.length) return
  applySelection(keys, keys[0])
}
function selectRow(row, event = null) {
  if (!row?.key) return
  const key = row.key
  const anchor = selectionAnchorKey.value
  if (event?.shiftKey && anchor && anchor !== key) {
    const keys = visibleRowKeys()
    const from = keys.indexOf(anchor)
    const to = keys.indexOf(key)
    if (from !== -1 && to !== -1) {
      applySelection(keys.slice(Math.min(from, to), Math.max(from, to) + 1), key)
      return
    }
  }
  if (event && (event.metaKey || event.ctrlKey)) {
    const next = new Set(selectedKeys.value)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    applySelection([...next], next.has(key) ? key : (next.size ? [...next][0] : null))
    return
  }
  applySelection([key], key)
}
function select(file, event = null) {
  if (!file) return
  selectRow({ key: fileKey(file.id), type: 'file', file }, event)
}
function rowEntry(row) {
  if (!row) return null
  if (row.local) return targetEntry({ type: 'localRow', row })
  return row.type === 'folder' ? folderEntry(row) : fileEntry(row.file)
}
function selectionEntries() {
  return displayedRows.value
    .filter(row => selectedKeys.value.has(row.key))
    .map(rowEntry)
    .filter(Boolean)
}
async function copySelectedPaths() {
  const paths = selectionEntries().map(entryPath).filter(Boolean)
  closeContextMenu()
  if (!paths.length) return
  try {
    await navigator.clipboard.writeText(paths.join('\n'))
    flash(paths.length === 1 ? '路径已复制' : `已复制 ${paths.length} 个路径`)
  } catch { flash('无法写入剪贴板') }
}
async function trashSelected() {
  const entries = selectionEntries().filter(entryMutable)
  if (!entries.length || busy.value) return
  if (entries.length === 1) {
    const entry = entries[0]
    if (entry.kind === 'folder') {
      const node = folderNodeFor(entry.sourceId, entry.path)
      if (node) await trashTarget({ type: 'folder', node })
      return
    }
    const file = fileLookup.get(entry.fileId)
    if (file) await trashTarget({ type: 'file', file })
    return
  }
  closeContextMenu()
  busy.value = `正在把 ${entries.length} 项移到废纸篓…`
  error.value = ''
  let moved = 0
  try {
    for (const entry of entries) {
      const result = await api.trashAssetEntry(projectId, { sourceId: entry.sourceId, path: entry.path })
      if (result === null || result === undefined) continue
      rememberUndo(result)
      moved += 1
    }
    flash(moved ? `已把 ${moved} 项移到废纸篓` : '没有可移动的文件')
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    busy.value = ''
  }
  clearSelection()
  await refreshAfterMutation().catch(() => {})
}

// 框选：空白处按下立即开始；在行上按下需要长按（260ms）再拖动，短拖仍然是拖拽文件。
const MARQUEE_HOLD = 260
const MARQUEE_SLOP = 4
function cancelMarqueePress() {
  if (!marqueePress) return
  finishMarqueePress(false)
}
function activateMarquee() {
  const press = marqueePress
  if (!press || press.active) return
  clearTimeout(press.timer)
  press.timer = null
  press.active = true
  marqueeActive.value = true
  marqueeSuppressClick = true
  document.body.style.userSelect = 'none'
  window.getSelection?.()?.removeAllRanges?.()
  updateMarquee(press.startX, press.startY)
}
function updateMarquee(clientX, clientY) {
  const wrap = tableWrap.value
  const press = marqueePress
  if (!wrap || !press) return
  const rect = wrap.getBoundingClientRect()
  const scale = assetZoom.value || 1
  const left = (press.startX - rect.left) / scale + wrap.scrollLeft
  const top = (press.startY - rect.top) / scale + wrap.scrollTop
  const right = (clientX - rect.left) / scale + wrap.scrollLeft
  const bottom = (clientY - rect.top) / scale + wrap.scrollTop
  marqueeRect.value = {
    left: Math.min(left, right),
    top: Math.min(top, bottom),
    width: Math.abs(right - left),
    height: Math.abs(bottom - top)
  }
  const box = {
    left: Math.min(press.startX, clientX),
    right: Math.max(press.startX, clientX),
    top: Math.min(press.startY, clientY),
    bottom: Math.max(press.startY, clientY)
  }
  const hits = new Set()
  for (const row of wrap.querySelectorAll('tr[data-row-key]')) {
    const bounds = row.getBoundingClientRect()
    if (bounds.bottom < box.top || bounds.top > box.bottom || bounds.right < box.left || bounds.left > box.right) continue
    hits.add(row.dataset.rowKey)
  }
  const next = press.additive ? new Set([...press.base, ...hits]) : hits
  const current = selectedKeys.value
  const unchanged = current.size === next.size && [...next].every(key => current.has(key))
  if (!unchanged) selectedKeys.value = next
  const primary = next.size ? [...next][next.size - 1] : null
  const primaryFile = keyFileId(primary)
  if (selectedId.value !== primaryFile) selectedId.value = primaryFile
  selectionAnchorKey.value = primary
}
function onTablePointerMove(event) {
  const press = marqueePress
  if (!press) return
  if (!press.active) {
    if (Math.abs(event.clientX - press.startX) <= MARQUEE_SLOP && Math.abs(event.clientY - press.startY) <= MARQUEE_SLOP) return
    // 行上按下后的移动是拖文件，取消长按；空白处按下后的移动则是开始框选。
    if (press.fromRow) cancelMarqueePress()
    else activateMarquee()
    return
  }
  updateMarquee(event.clientX, event.clientY)
}
function finishMarqueePress(keep) {
  const press = marqueePress
  if (!press) return
  clearTimeout(press.timer)
  const wasActive = press.active
  marqueePress = null
  marqueeActive.value = false
  marqueeRect.value = null
  document.body.style.userSelect = ''
  window.removeEventListener('pointermove', onTablePointerMove)
  window.removeEventListener('pointerup', onTablePointerUp)
  window.removeEventListener('pointercancel', onTablePointerUp)
  // 长按后原地松手（没有框到任何行）时不要留下“空框选”，按点击空白处理。
  if (keep && wasActive && !selectedKeys.value.size) clearSelection()
}
function onTablePointerUp(event) {
  const press = marqueePress
  if (!press) return
  if (press.active) updateMarquee(event.clientX, event.clientY)
  finishMarqueePress(true)
}
function onTablePointerDown(event) {
  if (event.button !== 0 || marqueePress) return
  marqueeSuppressClick = false
  const wrap = tableWrap.value
  if (!wrap || isEditable(event.target)) return
  const rect = wrap.getBoundingClientRect()
  if (event.clientX - rect.left >= wrap.clientWidth - 1) return
  if (event.target.closest?.('thead')) return
  marqueePress = {
    startX: event.clientX,
    startY: event.clientY,
    additive: event.metaKey || event.ctrlKey,
    base: new Set(selectedKeys.value),
    active: false,
    fromRow: Boolean(event.target.closest?.('tr')),
    timer: null
  }
  // 行上：长按 260ms 才进入框选，短拖留给原生文件拖拽。
  // 空白处：按下不立即框选，等指针真的移动起来再开始，这样“单击空白”仍是点击（关菜单、清空选择）。
  if (marqueePress.fromRow) marqueePress.timer = setTimeout(activateMarquee, MARQUEE_HOLD)
  window.addEventListener('pointermove', onTablePointerMove, { passive: true })
  window.addEventListener('pointerup', onTablePointerUp)
  window.addEventListener('pointercancel', onTablePointerUp)
}
function onTableDragStart(event) {
  if (marqueeActive.value) {
    event.preventDefault()
    event.stopPropagation()
    return
  }
  cancelMarqueePress()
}
function onTableClickCapture(event) {
  if (!marqueeSuppressClick) return
  marqueeSuppressClick = false
  event.stopPropagation()
  event.preventDefault()
}
function openFavorite(item, event = null) {
  if (item.type === 'local-dir') {
    if (event?.metaKey || event?.ctrlKey) openNewLocalTab(item.path)
    else navigateLocal(item.path)
    return
  }
  if (item.type === 'local-file') {
    openLocalByPath(item.path)
    return
  }
  if (item.type === 'folder') {
    if (event?.metaKey || event?.ctrlKey) openInNewTab(item.node.source.id, item.node.path)
    else navigate(item.node.source.id, item.node.path)
    return
  }
  navigate(item.file.source_id, parentAssetPath(item.file.path))
  rememberFile(item.file)
  selectedId.value = item.file.id
  selectedKeys.value = new Set([fileKey(item.file.id)])
  selectionAnchorKey.value = fileKey(item.file.id)
}
function openFavoriteFile(item) {
  if (item.type === 'local-file') {
    if (/\.tex$/i.test(String(item.path || item.name || '')) && api?.latex) {
      router.push({ name: 'Project', params: { id: projectId, section: 'latex' }, query: { file: item.path } })
      return
    }
    openLocalByPath(item.path)
    return
  }
  if (item.type === 'local-dir') { openNewLocalTab(item.path); return }
  if (item.type !== 'file' || busy.value) return
  select(item.file)
  openInWorkbench(item.file, { preferLatex: true })
}

function toggleSort(key, event) {
  const shift = Boolean(event?.shiftKey)
  const current = sortKeys.value
  const index = current.findIndex(item => item.key === key)
  if (shift && current.length) {
    if (index >= 0) {
      sortKeys.value = current.map((item, at) => at === index ? { ...item, direction: item.direction === 'asc' ? 'desc' : 'asc' } : item)
    } else if (current.length < 3) {
      sortKeys.value = [...current, { key, direction: defaultSortDirection(key) }]
    }
  } else if (index === 0) {
    sortKeys.value = [{ key, direction: current[0].direction === 'asc' ? 'desc' : 'asc' }]
  } else {
    sortKeys.value = [{ key, direction: key === 'name' ? 'asc' : 'desc' }]
  }
  saveFolderView()
  saveColumnConfig()
}
function sortState(key) {
  const item = sortKeys.value.find(entry => entry.key === key)
  if (!item) return undefined
  return item.direction === 'asc' ? 'ascending' : 'descending'
}
function sortArrow(key) {
  const index = sortKeys.value.findIndex(entry => entry.key === key)
  if (index < 0) return ''
  const arrow = sortKeys.value[index].direction === 'asc' ? '↑' : '↓'
  return sortKeys.value.length > 1 ? `${index + 1}${arrow}` : arrow
}
function openPdfTools() {
  const file = inspectedFile.value || selected.value
  if (!file || busy.value) return
  error.value = ''
  pdfTarget.value = file
  nextTick(() => pdfTools.value?.open())
}
async function onPdfSaved(result) {
  if (!result?.path) return
  if (result.replaced) {
    flash(`已保存到 ${result.path}`)
    await refreshAfterMutation()
  } else {
    flash(`PDF 副本已保存到 ${result.path}`)
  }
}

function fileEntry(file) {
  return { sourceId: file.source_id, fileId: file.id, path: file.path, name: file.name, kind: 'file', assetKind: file.kind, available: file.state === 'available' || file.state === 'unknown', glyph: fileGlyph(file) }
}
function folderEntry(node) {
  return { sourceId: node.source.id, path: node.path, name: node.path ? node.path.split('/').at(-1) : (node.source?.name || node.name), kind: 'folder', available: node.source.state !== 'offline', glyph: null }
}
function targetEntry(target) {
  if (!target) return null
  if (target.type === 'file') return fileEntry(target.file)
  if (target.type === 'folder') return folderEntry(target.node)
  if (target.type === 'localRow') {
    const row = target.row
    const localPath = row.type === 'folder' ? row.localPath : row.file.path
    return { localPath, name: row.name, kind: row.type === 'folder' ? 'folder' : 'file', available: true, glyph: row.type === 'file' ? fileGlyph(row.file) : null }
  }
  if (target.type === 'favorite') {
    if (target.item.isLocal) {
      return {
        localPath: target.item.path,
        name: target.item.name,
        kind: target.item.type === 'local-dir' ? 'folder' : 'file',
        available: true,
        glyph: target.item.type === 'local-file' ? fileGlyph({ name: target.item.name, kind: 'other' }) : null
      }
    }
    return target.item.type === 'file' ? fileEntry(target.item.file) : folderEntry(target.item.node)
  }
  if (target.type === 'crumb') {
    const source = sources.value.find(item => item.id === target.crumb.sourceId)
    return source ? { sourceId: source.id, path: target.crumb.path, name: target.crumb.name, kind: 'folder', available: source.state !== 'offline', glyph: null } : null
  }
  return null
}
function targetKey(target) {
  const entry = targetEntry(target)
  return entry?.kind === 'file' ? `file:${entry.fileId}` : entry ? `folder:${entry.sourceId}:${entry.path}` : ''
}
function entryMutable(entry) {
  if (!entry || !entry.available) return false
  const source = sources.value.find(item => item.id === entry.sourceId)
  return source?.kind === 'directory' && Boolean(entry.path && entry.path !== '.')
}
function entryCopyable(entry) {
  if (!entry || !entry.available) return false
  return Boolean(entry.localPath) || entryMutable(entry)
}
function sourceAvailable(source) { return source && source.state !== 'offline' }
function pasteTargetAvailable(target) {
  if (!clipboard.value) return false
  if (target?.type === 'localRow') return target.row?.type === 'folder' && !clipboard.value.cut
  if (target?.type !== 'folder') return false
  const source = target.node?.source
  return source?.kind === 'directory' && sourceAvailable(source)
}

function favoriteEntry(item) {
  if (item.type === 'local-dir') return { localPath: item.path, name: item.name, kind: 'folder', available: true, glyph: null }
  if (item.type === 'local-file') return { localPath: item.path, name: item.name, kind: 'file', available: true, glyph: fileGlyph({ name: item.name, kind: 'other' }) }
  return item.type === 'file' ? fileEntry(item.file) : folderEntry(item.node)
}
function favoriteGlyph(item) {
  return fileGlyph(item.type === 'local-file' ? { name: item.name, kind: 'other' } : item.file)
}
function entryPath(entry) {
  if (entry?.localPath) return entry.localPath
  if (entry?.absolutePath) return entry.absolutePath
  const source = sources.value.find(item => item.id === entry.sourceId)
  return source?.kind === 'file' ? source.path : `${source?.path || ''}/${entry.path}`.replace(/\/$/, '')
}
function clipboardEntry(entry) {
  if (!entry) return entry
  if (entry.localPath) return { ...entry }
  const source = sources.value.find(item => item.id === entry.sourceId)
  const sourcePath = source?.path || ''
  const absolutePath = source?.kind === 'file'
    ? sourcePath
    : (sourcePath ? `${sourcePath}/${String(entry.path || '').replace(/^\/+/, '')}`.replace(/\/$/, '') : '')
  return { ...entry, projectId, absolutePath }
}
function normalizeDraggedEntry(payload) {
  if (!payload || !Number.isSafeInteger(payload.sourceId)) return null
  const source = sources.value.find(item => item.id === payload.sourceId)
  if (!source) return null
  if (payload.kind === 'file') {
    return {
      sourceId: payload.sourceId,
      fileId: payload.fileId,
      path: payload.path,
      name: payload.name,
      kind: 'file',
      assetKind: payload.assetKind,
      available: payload.available !== false,
      glyph: payload.glyph || fileGlyph({ name: payload.name, kind: payload.assetKind })
    }
  }
  if (payload.kind === 'folder') {
    return { sourceId: payload.sourceId, path: payload.path, name: payload.name, kind: 'folder', available: true, glyph: null }
  }
  return null
}
function dragPayload(entry) { return JSON.stringify(entry) }
function showDragGhost(event, entry) {
  if (!entry || typeof document === 'undefined') return
  const ghost = document.createElement('div')
  ghost.className = 'bp-finder-drag-ghost'
  const icon = document.createElement('span')
  if (entry.kind === 'folder') {
    icon.className = 'bp-finder-folder-icon'
    icon.textContent = '▤'
  } else {
    icon.className = 'bp-file-glyph'
    icon.textContent = entry.glyph?.label || 'FILE'
    Object.assign(icon.style, entry.glyph?.style || {})
  }
  const label = document.createElement('span')
  label.textContent = entry.name
  ghost.append(icon, label)
  document.body.append(ghost)
  try { event.dataTransfer.setDragImage(ghost, 18, 18) } catch { /* synthetic drag events may not expose a native drag image */ }
  requestAnimationFrame(() => ghost.remove())
}
function workbenchDragPayload(entry) {
  if (entry?.localPath) {
    return JSON.stringify({ type: entry.kind === 'folder' ? 'dir' : 'local', path: entry.localPath, name: entry.name })
  }
  if (entry?.kind === 'file') return JSON.stringify({ type: 'asset', assetId: entry.fileId, name: entry.name, kind: entry.assetKind || 'other', path: entry.path, absolute: entryPath(entry) })
  if (entry?.kind === 'folder') {
    const absolute = entryPath(entry)
    if (!absolute) return ''
    return JSON.stringify({ type: 'dir', path: absolute, name: entry.name })
  }
  return ''
}
function startAssetDrag(event, entry) {
  if (!entry) return
  event.dataTransfer.effectAllowed = 'copyMove'
  event.dataTransfer.setData('application/x-bong-asset', dragPayload(entry))
  event.dataTransfer.setData('text/plain', entry.name)
  const workbenchPayload = workbenchDragPayload(entry)
  if (workbenchPayload) event.dataTransfer.setData('application/x-bong-workbench-file', workbenchPayload)
  showDragGhost(event, entry)
}
function endDrag() {
  favoriteDropActive.value = false
  favoriteDropIndex.value = null
  favoriteDropMode.value = ''
  sourceDropId.value = null
  rootDropActive.value = false
  externalListDrop.value = false
  tabbarDropActive.value = false
  tabDropId.value = ''
  dropTargetKey.value = ''
}
function readAssetDrag(event) {
  try { return normalizeDraggedEntry(JSON.parse(event.dataTransfer.getData('application/x-bong-asset') || 'null')) } catch { return null }
}
function readLocalDrag(event) {
  try {
    const raw = JSON.parse(event.dataTransfer?.getData('application/x-bong-local-asset') || 'null')
    if (!raw?.localPath || !raw.localPath.startsWith('/')) return null
    return {
      localPath: raw.localPath,
      name: raw.name || localBaseName(raw.localPath),
      kind: raw.kind === 'folder' ? 'folder' : 'file',
      available: true,
      glyph: raw.kind === 'folder' ? null : fileGlyph({ name: raw.name, kind: 'other' })
    }
  } catch { return null }
}
function readFavoriteDragEntry(event) {
  const raw = event.dataTransfer?.getData('application/x-bong-favorite') || ''
  const index = raw === '' ? NaN : Number(raw)
  const item = Number.isInteger(index) && index >= 0 ? favoriteItems.value[index] : null
  if (!item) return null
  if (item.isLocal) {
    return {
      localPath: item.path,
      name: item.name,
      kind: item.type === 'local-dir' ? 'folder' : 'file',
      available: true,
      glyph: item.type === 'local-file' ? fileGlyph({ name: item.name, kind: 'other' }) : null
    }
  }
  return item.type === 'file' ? fileEntry(item.file) : folderEntry(item.node)
}
function isExternalFileDrag(event) {
  const types = Array.from(event.dataTransfer?.types || [])
  return types.includes('Files')
    && !types.includes('application/x-bong-asset')
    && !types.includes('application/x-bong-local-asset')
    && !types.includes('application/x-bong-favorite')
    && !types.includes('application/x-bong-workbench-file')
}
function startLocalDrag(event, row) {
  const entry = targetEntry({ type: 'localRow', row })
  if (!entry?.localPath) return
  event.dataTransfer.effectAllowed = 'copy'
  event.dataTransfer.setData('application/x-bong-local-asset', JSON.stringify({ localPath: entry.localPath, name: entry.name, kind: entry.kind }))
  const workbenchPayload = workbenchDragPayload(entry)
  if (workbenchPayload) event.dataTransfer.setData('application/x-bong-workbench-file', workbenchPayload)
  event.dataTransfer.setData('text/plain', entry.name)
  showDragGhost(event, entry)
}
function startRowDrag(event, row) {
  if (row.local) { startLocalDrag(event, row); return }
  if (row.type === 'folder') {
    if (row.path) startAssetDrag(event, folderEntry(row))
    else event.preventDefault()
    return
  }
  startAssetDrag(event, fileEntry(row.file))
}
function droppedExternalPaths(event) {
  return [...(event.dataTransfer?.files || [])]
    .map(file => api.getDroppedFilePath?.(file) || file.path || '')
    .filter(Boolean)
}
function isSourceLinkDrag(event) {
  const types = Array.from(event.dataTransfer?.types || [])
  return isExternalFileDrag(event)
    || types.includes('application/x-bong-asset')
    || types.includes('application/x-bong-local-asset')
    || types.includes('application/x-bong-favorite')
}
function sourceLinkPaths(event) {
  if (isExternalFileDrag(event)) return droppedExternalPaths(event)
  const entries = []
  const favorite = readFavoriteDragEntry(event)
  if (favorite) entries.push(favorite)
  const local = readLocalDrag(event)
  if (local?.localPath) entries.push(local)
  const asset = readAssetDrag(event)
  if (asset) entries.push(asset)
  const paths = []
  for (const entry of entries) {
    if (entry?.localPath) paths.push(entry.localPath)
    else {
      const value = entryPath(entry)
      if (value) paths.push(value)
    }
  }
  return [...new Set(paths.filter(value => typeof value === 'string' && value.startsWith('/')))]
}
async function copyExternalInto(paths, targetSourceId, targetPath = '', label = '当前文件夹') {
  if (!paths.length || busy.value) return false
  busy.value = `正在复制 ${paths.length} 项…`
  error.value = ''
  try {
    const result = await api.importExternalAssets(projectId, { sourceId: targetSourceId, path: targetPath || '', paths })
    if (result?.undo) rememberUndo(result.undo)
    if (result?.changes) await refreshAfterMutation(result.changes)
    const done = result?.copied?.length || 0
    const failed = result?.failed || []
    if (failed.length) flash(`已复制 ${done} 项，${failed.length} 项失败：${failed[0].message}`)
    else flash(`已复制 ${done} 项到${label}`)
    return done > 0
  } catch (failure) {
    error.value = errorMessage(failure)
    flash(error.value)
    return false
  } finally {
    busy.value = ''
  }
}
async function linkExternalDropped(paths, mode = 'source') {
  if (!paths.length || busy.value) return
  busy.value = mode === 'favorite' ? '正在添加收藏…' : '正在添加来源…'
  error.value = ''
  try {
    const result = await api.linkExternalAssets(projectId, paths)
    await adopt()
    const failed = result?.failed || []
    if (mode === 'favorite') {
      const keys = (result?.keys || []).filter(Boolean)
      if (keys.length) {
        favorites.value = normalizeAssetBrowserState({ favorites: [...favorites.value, ...keys] }).favorites
        persistPreferences()
      }
      if (failed.length) flash(`已收藏 ${keys.length} 项，${failed.length} 项失败：${failed[0].message}`)
      else flash(`已收藏 ${keys.length} 项`)
    } else {
      const count = result?.added?.length || 0
      if (failed.length) flash(`已添加 ${count} 个来源，${failed.length} 个失败：${failed[0].message}`)
      else flash(`已添加 ${count} 个来源`)
    }
  } catch (failure) {
    error.value = errorMessage(failure)
    flash(error.value)
  } finally {
    busy.value = ''
  }
}
function onExternalListDragOver(event) {
  if (!isExternalFileDrag(event)) return
  const valid = !localPath.value && (!sourceId.value || Boolean(blankDestination.value && currentSource.value?.state !== 'offline'))
  event.preventDefault()
  event.stopPropagation()
  event.dataTransfer.dropEffect = valid ? 'copy' : 'none'
  externalListDrop.value = valid
  favoriteDropActive.value = false
  sourceDropId.value = null
  rootDropActive.value = false
}
function onExternalListDragLeave(event) {
  if (!isExternalFileDrag(event)) return
  if (!event.currentTarget.contains(event.relatedTarget)) externalListDrop.value = false
}
async function onExternalListDrop(event) {
  if (!isExternalFileDrag(event)) return
  event.preventDefault()
  event.stopPropagation()
  const paths = droppedExternalPaths(event)
  externalListDrop.value = false
  if (!paths.length) return
  if (localPath.value) {
    error.value = '本地快捷视图暂不支持拖入复制'
    flash(error.value)
    return
  }
  if (!sourceId.value) {
    await linkExternalDropped(paths, 'source')
    return
  }
  const destination = blankDestination.value
  if (!destination || currentSource.value?.state === 'offline') {
    error.value = '请先打开一个可用文件夹，或拖到左侧「全部来源」'
    flash(error.value)
    return
  }
  await copyExternalInto(paths, destination.sourceId, destination.path)
}
function onRootDragOver(event) {
  if (!isSourceLinkDrag(event)) return
  event.preventDefault()
  event.stopPropagation()
  event.dataTransfer.dropEffect = 'copy'
  rootDropActive.value = true
  favoriteDropActive.value = false
  externalListDrop.value = false
  sourceDropId.value = null
}
function onRootDragLeave(event) {
  if (!event.currentTarget.contains(event.relatedTarget)) rootDropActive.value = false
}
async function onRootDrop(event) {
  if (!isSourceLinkDrag(event)) return
  event.preventDefault()
  event.stopPropagation()
  const paths = sourceLinkPaths(event)
  rootDropActive.value = false
  endDrag()
  if (!paths.length) return
  await linkExternalDropped(paths, 'source')
}
function tabDropPayload(event) {
  const types = Array.from(event.dataTransfer?.types || [])
  return isExternalFileDrag(event)
    || types.includes('application/x-bong-asset')
    || types.includes('application/x-bong-local-asset')
    || types.includes('application/x-bong-favorite')
}
function tabDestination(tab) {
  if (!tab) return null
  if (tab.localPath) return { localPath: tab.localPath }
  if (!tab.sourceId) return null
  const source = sources.value.find(item => item.id === tab.sourceId)
  if (!source || source.kind !== 'directory' || source.state === 'offline') return null
  return { sourceId: source.id, path: tab.path || '' }
}
function onTabDragOver(event, tab) {
  if (!tabDropPayload(event) || !tabDestination(tab)) return
  event.preventDefault()
  event.stopPropagation()
  event.dataTransfer.dropEffect = 'copy'
  tabDropId.value = tab.id
  tabbarDropActive.value = false
}
function onTabDragLeave(event, id) {
  if (!event.currentTarget.contains(event.relatedTarget) && tabDropId.value === id) tabDropId.value = ''
}
async function onTabDrop(event, tab) {
  if (!tabDropPayload(event)) return
  const destination = tabDestination(tab)
  if (!destination) return
  event.preventDefault()
  event.stopPropagation()
  tabDropId.value = ''
  tabbarDropActive.value = false
  if (busy.value) return
  const label = tabTitle(tab)
  const externalPaths = isExternalFileDrag(event) ? droppedExternalPaths(event) : []
  const entry = externalPaths.length ? null : (readAssetDrag(event) || readLocalDrag(event) || readFavoriteDragEntry(event))
  if (!externalPaths.length && !entry) return
  if (destination.localPath) {
    const paths = externalPaths.length ? externalPaths : [entry.localPath || entryPath(entry)].filter(Boolean)
    if (!paths.length) return
    busy.value = `正在复制 ${paths.length} 项到「${label}」…`
    error.value = ''
    try {
      const result = await api.copyLocalInto(destination.localPath, paths)
      const done = result?.copied?.length || 0
      const failed = result?.failed || []
      if (failed.length) flash(`已复制 ${done} 项，${failed.length} 项失败：${failed[0].message}`)
      else flash(`已复制 ${done} 项到「${label}」`)
      if (localPath.value && localPath.value === destination.localPath && done) await restoreLocalDirectory(localPath.value)
    } catch (failure) {
      error.value = errorMessage(failure)
      flash(error.value)
    } finally {
      busy.value = ''
    }
    return
  }
  const targetSource = sources.value.find(item => item.id === destination.sourceId)
  if (targetSource?.kind !== 'directory' || targetSource.state === 'offline') return
  if (externalPaths.length) {
    await copyExternalInto(externalPaths, destination.sourceId, destination.path, `「${label}」`)
    return
  }
  if (entry.localPath) {
    await copyExternalInto([entry.localPath], destination.sourceId, destination.path, `「${label}」`)
    return
  }
  await runMutation(`正在复制「${entry.name}」到「${label}」…`, () => api.copyAssetEntry(projectId, {
    sourceId: entry.sourceId,
    path: entry.path,
    targetSourceId: destination.sourceId,
    targetPath: destination.path
  }), `已复制到「${label}」`)
}
function onTabbarDragOver(event) {
  const external = isExternalFileDrag(event)
  const internal = event.dataTransfer?.types?.includes('application/x-bong-asset') || event.dataTransfer?.types?.includes('application/x-bong-folder-tab')
  if (!external && !internal) return
  event.preventDefault()
  event.stopPropagation()
  event.dataTransfer.dropEffect = 'copy'
  tabbarDropActive.value = true
  favoriteDropActive.value = false
  externalListDrop.value = false
}
function onTabbarDragLeave(event) {
  if (!event.currentTarget.contains(event.relatedTarget)) tabbarDropActive.value = false
}
async function onTabbarDrop(event) {
  const external = isExternalFileDrag(event)
  const internal = event.dataTransfer?.types?.includes('application/x-bong-asset')
  const folderPayload = event.dataTransfer?.getData('application/x-bong-folder-tab') || ''
  if (!external && !internal && !folderPayload) return
  event.preventDefault()
  event.stopPropagation()
  tabbarDropActive.value = false
  if (folderPayload) {
    try {
      const info = JSON.parse(folderPayload)
      if (info?.localPath) await openNewLocalTab(info.localPath)
      else if (Number.isSafeInteger(info?.sourceId)) openInNewTab(info.sourceId, info.path || '')
    } catch { /* ignore malformed payload */ }
    return
  }
  if (external) {
    const paths = droppedExternalPaths(event)
    if (!paths.length) return
    const items = await api.inspectLocalPaths(paths)
    const dirs = (items || []).filter(item => item.isDirectory)
    if (!dirs.length) {
      flash('只能把文件夹拖到标签栏')
      return
    }
    for (const dir of dirs.slice(0, 12)) await openNewLocalTab(dir.path)
    flash(dirs.length === 1 ? '已新建文件夹标签' : `已新建 ${dirs.length} 个文件夹标签`)
    return
  }
  const entry = readAssetDrag(event)
  if (!entry || entry.kind !== 'folder') {
    flash('只能把文件夹拖到标签栏')
    return
  }
  openInNewTab(entry.sourceId, entry.path)
}
function favoriteKeyForEntry(entry) {
  return entry.kind === 'file' ? `file:${entry.fileId}` : `folder:${entry.sourceId}:${entry.path}`
}
function addFavoriteAt(entry, index) {
  const key = favoriteKeyForEntry(entry)
  if (!key || isFavorite(key)) return
  const next = [...favorites.value]
  next.splice(Math.max(0, Math.min(Number.isInteger(index) ? index : next.length, next.length)), 0, key)
  favorites.value = normalizeAssetBrowserState({ favorites: next }).favorites
  persistPreferences()
  flash('已添加到侧栏收藏')
}
function rowDropMode(event, allowInto) {
  const rect = event.currentTarget.getBoundingClientRect()
  if (!rect.height) return 'before'
  const ratio = (event.clientY - rect.top) / rect.height
  if (allowInto && ratio >= 0.28 && ratio <= 0.72) return 'into'
  return ratio < 0.5 ? 'before' : 'after'
}
function onFavoritesDragOver(event) {
  const isFavorite = event.dataTransfer.types.includes('application/x-bong-favorite')
  const isAsset = event.dataTransfer.types.includes('application/x-bong-asset')
  const isExternal = isExternalFileDrag(event)
  if (!isFavorite && !isAsset && !isExternal) return
  event.preventDefault()
  event.stopPropagation()
  event.dataTransfer.dropEffect = isExternal ? 'copy' : isFavorite ? 'move' : 'copy'
  favoriteDropActive.value = true
  favoriteDropMode.value = isExternal ? 'external' : 'end'
  favoriteDropIndex.value = favoriteItems.value.length
  sourceDropId.value = null
  rootDropActive.value = false
  externalListDrop.value = false
}
function onFavoritesDragLeave(event) {
  event.stopPropagation()
  if (!event.currentTarget.contains(event.relatedTarget)) {
    favoriteDropActive.value = false
    favoriteDropIndex.value = null
    favoriteDropMode.value = ''
  }
}
function onFavoritesDrop(event) {
  event.preventDefault()
  event.stopPropagation()
  if (isExternalFileDrag(event)) {
    const paths = droppedExternalPaths(event)
    endDrag()
    addLocalFavorites(paths)
    return
  }
  const favoriteData = event.dataTransfer.getData('application/x-bong-favorite')
  const favoriteIndex = favoriteData === '' ? NaN : Number(favoriteData)
  if (Number.isInteger(favoriteIndex) && favoriteIndex >= 0) {
    if (favoriteIndex !== favorites.value.length - 1) {
      favorites.value = moveArrayItem(favorites.value, favoriteIndex, favorites.value.length - 1)
      persistPreferences()
    }
  } else {
    const entry = readAssetDrag(event)
    if (entry) addFavoriteAt(entry, favorites.value.length)
  }
  endDrag()
}
function startFavoriteDrag(event, index) {
  const item = favoriteItems.value[index]
  if (item) showDragGhost(event, favoriteEntry(item))
  event.dataTransfer.effectAllowed = 'copyMove'
  event.dataTransfer.setData('application/x-bong-favorite', String(index))
  if (item?.type === 'folder') event.dataTransfer.setData('application/x-bong-folder-tab', JSON.stringify({ sourceId: item.node.source.id, path: item.node.path || '' }))
  if (item?.type === 'local-dir') event.dataTransfer.setData('application/x-bong-folder-tab', JSON.stringify({ localPath: item.path }))
  let workbenchEntry = null
  if (item?.type === 'file') workbenchEntry = fileEntry(item.file)
  else if (item?.type === 'folder') workbenchEntry = folderEntry(item.node)
  else if (item?.type === 'local-dir') workbenchEntry = { localPath: item.path, name: item.name, kind: 'folder' }
  else if (item?.type === 'local-file') workbenchEntry = { localPath: item.path, name: item.name, kind: 'file' }
  const workbenchPayload = workbenchEntry ? workbenchDragPayload(workbenchEntry) : ''
  if (workbenchPayload) event.dataTransfer.setData('application/x-bong-workbench-file', workbenchPayload)
}
function onFavoriteDragOver(event, index, item) {
  const isFavorite = event.dataTransfer.types.includes('application/x-bong-favorite')
  const isAsset = event.dataTransfer.types.includes('application/x-bong-asset')
  const isExternal = isExternalFileDrag(event)
  if (!isFavorite && !isAsset && !isExternal) return
  event.preventDefault()
  event.stopPropagation()
  favoriteDropIndex.value = index
  favoriteDropActive.value = true
  if (isExternal) {
    favoriteDropMode.value = 'into'
    event.dataTransfer.dropEffect = 'copy'
    sourceDropId.value = null
    return
  }
  favoriteDropMode.value = rowDropMode(event, !isFavorite && item?.type === 'folder')
  event.dataTransfer.dropEffect = isFavorite || favoriteDropMode.value === 'into' ? 'move' : 'copy'
  favoriteDropActive.value = false
  sourceDropId.value = null
}
function onFavoriteDrop(event, index, item) {
  if (isExternalFileDrag(event)) {
    event.preventDefault()
    event.stopPropagation()
    const paths = droppedExternalPaths(event)
    endDrag()
    addLocalFavorites(paths)
    return
  }
  event.preventDefault()
  event.stopPropagation()
  const mode = favoriteDropMode.value
  const favoriteData = event.dataTransfer.getData('application/x-bong-favorite')
  const from = favoriteData === '' ? NaN : Number(favoriteData)
  if (Number.isInteger(from) && from >= 0) {
    const insertAt = index + (mode === 'after' ? 1 : 0)
    const to = from < insertAt ? insertAt - 1 : insertAt
    favorites.value = moveArrayItem(favorites.value, from, Math.max(0, Math.min(to, favorites.value.length - 1)))
    persistPreferences()
  } else {
    const entry = readAssetDrag(event)
    if (entry) {
      if (mode === 'into' && item?.type === 'folder') moveEntryTo(entry, item.node.source.id, item.node.path)
      else addFavoriteAt(entry, index + (mode === 'after' ? 1 : 0))
    }
  }
  endDrag()
}
function onSourceDragOver(event, source) {
  if (!event.dataTransfer.types.includes('application/x-bong-asset') || !sourceAvailable(source) || source.kind !== 'directory') return
  event.preventDefault()
  event.stopPropagation()
  event.dataTransfer.dropEffect = 'move'
  sourceDropId.value = source.id
  favoriteDropActive.value = false
}
function onSourceDragLeave(event, source) {
  if (!event.currentTarget.contains(event.relatedTarget) && sourceDropId.value === source.id) sourceDropId.value = null
}
async function onSourceDrop(event, source) {
  if (!event.dataTransfer.types.includes('application/x-bong-asset')) return
  event.preventDefault()
  event.stopPropagation()
  const entry = readAssetDrag(event)
  endDrag()
  if (entry && sourceAvailable(source) && source.kind === 'directory') await moveEntryTo(entry, source.id, '')
}
function onFolderDragOver(event, source, path) {
  const internal = event.dataTransfer.types.includes('application/x-bong-asset')
  const external = isExternalFileDrag(event)
  if ((!internal && !external) || !sourceAvailable(source) || source.kind !== 'directory') return
  event.preventDefault()
  event.stopPropagation()
  event.dataTransfer.dropEffect = external ? 'copy' : 'move'
  dropTargetKey.value = `f:${source.id}:${path}`
  favoriteDropActive.value = false
  externalListDrop.value = false
}
function onFolderDragLeave(event, key) {
  if (!event.currentTarget.contains(event.relatedTarget) && dropTargetKey.value === key) dropTargetKey.value = ''
}
async function onFolderDrop(event, source, path) {
  if (isExternalFileDrag(event)) {
    event.preventDefault()
    event.stopPropagation()
    const paths = droppedExternalPaths(event)
    endDrag()
    if (!paths.length || !sourceAvailable(source) || source.kind !== 'directory') return
    await copyExternalInto(paths, source.id, path)
    return
  }
  if (!event.dataTransfer.types.includes('application/x-bong-asset')) return
  event.preventDefault()
  event.stopPropagation()
  const entry = readAssetDrag(event)
  endDrag()
  if (!entry || !sourceAvailable(source) || source.kind !== 'directory') return
  await moveEntryTo(entry, source.id, path)
}
async function moveEntryTo(entry, targetSourceId, targetPath) {
  await runMutation(`正在移动「${entry.name}」…`, () => api.moveAssetEntry(projectId, {
    sourceId: entry.sourceId,
    path: entry.path,
    targetSourceId,
    targetPath
  }), '已移动文件')
}
function onBreadcrumbDrop(event, crumb) {
  const source = sources.value.find(item => item.id === crumb.sourceId)
  if (source) onFolderDrop(event, source, crumb.path)
}

function menuIsOpen() {
  return contextMenu.value.visible && Boolean(document.querySelector('.bp-finder-context-menu'))
}
function contextOnlineScope(target) {
  if (!target) return null
  if (target.type === 'source') return { sourceId: target.source.id, path: '' }
  if (target.type === 'file') return { sourceId: target.file.source_id, path: target.file.path }
  if (target.type === 'folder') return { sourceId: target.node.source.id, path: target.node.path }
  if (target.type === 'favorite' && !target.item.isLocal) {
    const entry = targetEntry(target)
    return entry ? { sourceId: entry.sourceId, path: entry.path } : null
  }
  return null
}
function openContextMenu(event, target) {
  event.preventDefault()
  event.stopPropagation()
  // 和原生菜单一致：已经有一个菜单开着时，再右键只关掉它，不再叠一个新菜单。
  if (menuIsOpen()) { closeContextMenu(); return }
  const startX = event.clientX
  const startY = event.clientY
  contextMenu.value = { visible: true, x: Math.max(8, startX), y: Math.max(8, startY), target }
  contextHasOnline.value = target.type === 'file' ? target.file.state === 'online' : false
  const onlineScope = contextOnlineScope(target)
  if (onlineScope) {
    const ticket = ++contextOnlineTicket
    api.hasOnlineFiles(projectId, onlineScope.sourceId, onlineScope.path)
      .then(value => {
        if (ticket === contextOnlineTicket && contextMenu.value.visible) contextHasOnline.value = Boolean(value)
      })
      .catch(() => {})
  }
  // 先按光标放，再用真实菜单尺寸把越界的一侧推回屏内；不同菜单项数不同，
  // 用固定高度估算（比如把 2 项的多选菜单按 466px 算）会把菜单推到离光标很远的地方。
  nextTick(() => {
    const menu = document.querySelector('.bp-finder-context-menu')
    if (!menu) return
    const rect = menu.getBoundingClientRect()
    const x = Math.max(8, Math.min(startX, window.innerWidth - rect.width - 8))
    const y = Math.max(8, Math.min(startY, window.innerHeight - rect.height - 8))
    if (x !== contextMenu.value.x || y !== contextMenu.value.y) contextMenu.value = { ...contextMenu.value, x, y }
    menu.querySelector('button:not(:disabled)')?.focus()
  })
}
function closeShareMenu() { if (shareMenu.value.visible) shareMenu.value = { ...shareMenu.value, visible: false } }
function closeContextMenu() { closeShareMenu(); contextMenu.value = { ...contextMenu.value, visible: false } }
function onMenuKeydown(event) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
  event.preventDefault()
  const items = [...event.currentTarget.querySelectorAll('button:not(:disabled)')]
  if (!items.length) return
  const current = items.indexOf(document.activeElement)
  const next = event.key === 'ArrowDown' ? (current + 1) % items.length : event.key === 'ArrowUp' ? (current - 1 + items.length) % items.length : event.key === 'Home' ? 0 : items.length - 1
  items[next].focus()
}
function openFileMenu(event, file) {
  if (menuIsOpen()) {
    event.preventDefault()
    event.stopPropagation()
    closeContextMenu()
    return
  }
  if (!selectedKeys.value.has(fileKey(file.id))) select(file)
  openContextMenu(event, { type: 'file', file })
}
function openFolderMenu(event, node) {
  if (menuIsOpen()) {
    event.preventDefault()
    event.stopPropagation()
    closeContextMenu()
    return
  }
  if (!selectedKeys.value.has(node.key)) selectRow(node)
  openContextMenu(event, { type: 'folder', node })
}
function openLocalRowMenu(event, row) {
  if (menuIsOpen()) {
    event.preventDefault()
    event.stopPropagation()
    closeContextMenu()
    return
  }
  if (!selectedKeys.value.has(row.key)) selectLocalRow(row)
  openContextMenu(event, { type: 'localRow', row })
}
function openFavoriteMenu(event, item) { openContextMenu(event, { type: 'favorite', item }) }
function openSourceMenu(event, source) { openContextMenu(event, { type: 'source', source }) }
function openBlankMenu(event) { openContextMenu(event, { type: 'blank' }) }
function openCrumbMenu(event) {
  if (localPath.value) return
  const button = event.target.closest?.('button[data-crumb-index]')
  const crumb = breadcrumbs.value[button ? Number(button.dataset.crumbIndex) : breadcrumbs.value.length - 1]
  if (!crumb || crumb.sourceId === null) return
  openContextMenu(event, { type: 'crumb', crumb })
}

const contextMenuItems = computed(() => {
  const target = contextMenu.value.target
  if (!target) return []
  const item = (action, label, iconKey, options = {}) => ({ action, label, icon: MENU_PATHS[iconKey] || MENU_PATHS.open, ...options })
  const separator = { separator: true }
  if (target.type === 'localRow') {
    const row = target.row
    if (selectedKeys.value.size > 1 && selectedKeys.value.has(row.key)) {
      const count = selectedKeys.value.size
      return [
        { caption: `已选 ${count} 项` },
        item('copy-many', '复制', 'copy', { shortcut: '⌘C' }),
        item('copy-path-many', '复制路径', 'copy'),
        item('share-many', '共享…', 'share')
      ]
    }
    return [
      ...(row.type !== 'folder' && /\.tex$/i.test(String(row.file?.name || row.name || '')) && api?.latex ? [item('open-latex', '在 LaTeX 中打开', 'open')] : []),
      item('local-open', row.type === 'folder' ? '打开文件夹' : '打开文件', 'open'),
      item('open-local-tab', '在新标签页打开', 'tab', { disabled: row.type !== 'folder' }),
      item('open-workbench', '在工作台打开', 'open'),
      item('open-workbench-clone', '在分身中打开', 'split'),
      item('local-reveal', '在 Finder 中显示', 'pin'),
      item('copy-path', '复制路径', 'copy'),
      item('share', '共享…', 'share'),
      ...(row.type === 'folder' ? [item('paste', '粘贴到此文件夹', 'paste', { disabled: !pasteTargetAvailable(target), shortcut: '⌘V' }), item('folder-size', '计算文件夹大小', 'details')] : []),
      separator,
      item('copy', '复制', 'copy', { shortcut: '⌘C' })
    ]
  }
  if (target.type === 'source') {
    return [
      item('open-source', '打开位置', 'open'),
      item('open-source-tab', '在新标签页打开', 'tab'),
      item('reveal-source', '在 Finder 中显示', 'pin'),
      item('copy-path', '复制路径', 'copy'),
      item('share', '共享…', 'share'),
      ...(contextHasOnline ? [item('pull-local', '下载全部到本地', 'download')] : []),
      separator,
      item('reconnect-source', '重新连接此位置', 'reconnect'),
      item('unlink-source', '解除位置关联', 'unlink', { danger: true })
    ]
  }
  if (target.type === 'favorite') {
    if (target.item.isLocal) {
      const isFile = target.item.type === 'local-file'
      return [
        ...(isFile && /\.tex$/i.test(String(target.item.name || '')) && api?.latex ? [item('open-latex', '在 LaTeX 中打开', 'open')] : []),
        item('open-favorite', isFile ? '用系统应用打开' : '打开', 'open'),
        item('open-workbench', '在工作台打开', 'open'),
        item('open-workbench-clone', '在分身中打开', 'split'),
        ...(target.item.type === 'local-dir' ? [item('open-local-tab', '在新标签页打开', 'tab')] : []),
        item('reveal-target', '在 Finder 中显示', 'pin'),
        item('copy-path', '复制原路径', 'copy'),
        item('share', '共享…', 'share'),
        separator,
        item('remove-favorite', '从收藏移除', 'remove')
      ]
    }
    const entry = targetEntry(target)
    const isFile = target.item.type === 'file'
    return [
      ...(isFile && /\.tex$/i.test(String(target.item.name || '')) && api?.latex ? [item('open-latex', '在 LaTeX 中打开', 'open')] : []),
      item('open-workbench', '在工作台打开', 'open', { disabled: !entry?.available }),
      item('open-workbench-clone', '在分身中打开', 'split', { disabled: !entry?.available }),
      item('open-favorite', '打开收藏', 'open'),
      item('reveal-target', '在 Finder 中显示', 'pin'),
      item('copy-path', '复制原路径', 'copy'),
      item('share', '共享…', 'share'),
      ...(contextHasOnline ? [item('pull-local', '下载到本地', 'download')] : []),
      separator,
      item('remove-favorite', '从收藏移除', 'remove')
    ]
  }
  if (target.type === 'crumb') {
    return [
      item('copy-path', '复制地址', 'copy'),
      item('reveal-target', '在 Finder 中显示', 'pin')
    ]
  }
  if (target.type === 'blank') {
    if (localPath.value) {
      return [
        item('paste', '粘贴', 'paste', { disabled: !canPaste.value, shortcut: '⌘V' }),
        item('refresh', '刷新', 'refresh'),
        { ...item('show-all', '显示全部文件', 'all'), disabled: !limited.value }
      ]
    }
    return [
      item('undo', undoStack.value.length ? `撤销 ${undoStack.value.at(-1).label}` : '撤销', 'reconnect', { disabled: !undoStack.value.length, shortcut: '⌘Z' }),
      item('new-folder', '新建文件夹', 'newfolder', { disabled: !canCreateFolder.value, shortcut: '⇧⌘N' }),
      item('paste', clipboard.value?.cut ? '粘贴（移动）' : '粘贴', 'paste', { disabled: !canPaste.value, shortcut: '⌘V' }),
      separator,
      { ...item('show-all', '显示全部文件', 'all'), disabled: !limited.value },
      { ...item('add-source', '添加目录', 'open') }
    ]
  }
  const entry = targetEntry(target)
  const mutable = entryMutable(entry)
  const batchKey = rowKeyForTarget(target)
  if (batchKey && selectedKeys.value.size > 1 && selectedKeys.value.has(batchKey)) {
    const count = selectionEntries().length || selectedKeys.value.size
    return [
      { caption: `已选 ${count} 项` },
      item('copy-many', '复制', 'copy', { shortcut: '⌘C' }),
      item('cut-many', '剪切', 'cut', { shortcut: '⌘X' }),
      item('copy-path-many', '复制路径', 'copy'),
      item('share-many', '共享…', 'share'),
      separator,
      item('trash-many', `移到废纸篓（${count} 项）`, 'trash', { danger: true, shortcut: '⌘⌫' })
    ]
  }
  if (target.type === 'folder') {
    return [
      item('enter-folder', '打开文件夹', 'open'),
      item('open-folder-tab', '在新标签页打开', 'tab'),
      item('open-workbench', '在工作台打开', 'open'),
      item('open-workbench-clone', '在分身中打开', 'split'),
      item('folder-details', '文件夹详情', 'details'),
      item('folder-size', '计算文件夹大小', 'details'),
      item('paste', '粘贴到此文件夹', 'paste', { disabled: !pasteTargetAvailable(target) }),
      item('reveal-target', '在 Finder 中显示', 'pin'),
      item('copy-path', '复制路径', 'copy'),
      item('share', '共享…', 'share', { disabled: !entry?.available }),
      ...(contextHasOnline ? [item('pull-local', '下载此文件夹到本地', 'download')] : []),
      separator,
      item('copy', '复制', 'copy', { disabled: !entryCopyable(entry), shortcut: '⌘C' }),
      item('cut', '剪切', 'cut', { disabled: !mutable, shortcut: '⌘X' }),
      item('rename', '重命名', 'rename', { disabled: !mutable, shortcut: 'F2' }),
      item('compress', '压缩为 ZIP', 'archive', { disabled: !mutable }),
      item('trash', '移到废纸篓', 'trash', { disabled: !mutable, shortcut: '⌘⌫', danger: true })
    ]
  }
  if (target.type === 'file') {
    return [
      ...(/\.tex$/i.test(String(target.file?.name || '')) && api?.latex ? [item('open-latex', '在 LaTeX 中打开', 'open')] : []),
      item('open-workbench', '在工作台打开', 'open', { disabled: !entry?.available, shortcut: '⌘↓' }),
      item('open-workbench-clone', '在分身中打开', 'split', { disabled: !entry?.available }),
    item('open-system', '用系统应用打开', 'external', { disabled: !entry?.available, shortcut: '⌘O' }),
    item('quick-preview', '快速预览', 'eye', { disabled: !entry?.available, shortcut: 'Space' }),
    item('file-details', '文件详情', 'details'),
    item('reveal-target', '在 Finder 中显示', 'pin'),
    item('copy-path', '复制路径', 'copy'),
    item('share', '共享…', 'share', { disabled: !entry?.available }),
    ...(target.file.state === 'online' ? [item('pull-local', '下载到本地', 'download')] : []),
    separator,
    item('copy', '复制', 'copy', { disabled: !entryCopyable(entry), shortcut: '⌘C' }),
    item('cut', '剪切', 'cut', { disabled: !mutable, shortcut: '⌘X' }),
    item('rename', '重命名', 'rename', { disabled: !mutable, shortcut: 'F2' }),
    item('compress', '压缩为 ZIP', 'archive', { disabled: !mutable }),
    item('trash', '移到废纸篓', 'trash', { disabled: !mutable, shortcut: '⌘⌫', danger: true })
  ]
  }
  return []
})

function setClipboard(target, cut) {
  const entry = targetEntry(target)
  if (!entry) return
  if (cut && !entryMutable(entry)) {
    closeContextMenu()
    flash('本地快捷视图仅支持复制')
    return
  }
  if (!(cut ? entryMutable(entry) : entryCopyable(entry))) return
  clipboard.value = { entries: [clipboardEntry(entry)], cut }
  closeContextMenu()
  flash(cut ? `已剪切「${entry.name}」` : `已复制「${entry.name}」`)
}
function setSelectionClipboard(cut) {
  const entries = selectionEntries().filter(entry => cut ? entryMutable(entry) : entryCopyable(entry))
  if (!entries.length) {
    if (cut && selectionEntries().length) flash('本地快捷视图仅支持复制')
    return
  }
  clipboard.value = { entries: entries.map(clipboardEntry), cut }
  closeContextMenu()
  flash(cut ? `已剪切 ${entries.length} 项` : `已复制 ${entries.length} 项`)
}
function destinationForTarget(target) {
  if (target?.type === 'folder') return { sourceId: target.node.source.id, path: target.node.path }
  if (target?.type === 'localRow' && target.row?.type === 'folder') return { localPath: target.row.localPath || target.row.path }
  if (target?.type === 'blank') return blankDestination.value || (localPath.value && !clipboard.value?.cut ? { localPath: localPath.value } : null)
  return null
}
async function pasteInto(target) {
  const destination = destinationForTarget(target)
  const clip = clipboard.value
  const entries = clip?.entries || []
  if (!entries.length || !destination || busy.value) return
  const moving = Boolean(clip.cut)
  if (destination.localPath) {
    if (moving) return
    const paths = entries.map(entry => entry.localPath || entryPath(entry)).filter(Boolean)
    if (!paths.length) return
    closeContextMenu()
    busy.value = `正在复制 ${paths.length} 项到本地文件夹…`
    error.value = ''
    try {
      const result = await api.copyLocalInto(destination.localPath, paths)
      const done = result?.copied?.length || 0
      const failed = result?.failed || []
      if (failed.length) flash(`已复制 ${done} 项，${failed.length} 项失败：${failed[0].message}`)
      else flash(`已复制 ${done} 项`)
      if (localPath.value && destination.localPath === localPath.value && done) await restoreLocalDirectory(localPath.value)
    } catch (failure) {
      error.value = errorMessage(failure)
      flash(error.value)
    } finally {
      busy.value = ''
    }
    return
  }
  const source = sources.value.find(item => item.id === destination.sourceId)
  if (source?.kind !== 'directory') return
  const localEntries = entries.filter(entry => entry.localPath)
  const projectEntries = entries.filter(entry => !entry.localPath)
  if (localEntries.length) {
    const copied = await copyExternalInto(localEntries.map(entry => entry.localPath), destination.sourceId, destination.path)
    if (!copied) return
  }
  if (!projectEntries.length) return
  if (projectEntries.length === 1) {
    const item = projectEntries[0]
    const sourceProjectId = item.projectId || projectId
    const success = await runMutation(moving ? `正在移动「${item.name}」…` : `正在复制「${item.name}」…`, () => (moving ? api.moveAssetEntry : api.copyAssetEntry)(projectId, {
      sourceProjectId,
      sourceId: item.sourceId,
      path: item.path,
      targetSourceId: destination.sourceId,
      targetPath: destination.path
    }), moving ? '已移动到当前文件夹' : '已复制到当前文件夹')
    if (moving && success) {
      if (sourceProjectId !== projectId) markAssetProjectDirty(sourceProjectId)
      clipboard.value = null
    }
    return
  }
  closeContextMenu()
  busy.value = moving ? `正在移动 ${projectEntries.length} 项…` : `正在复制 ${projectEntries.length} 项…`
  error.value = ''
  let done = 0
  try {
    for (const entry of projectEntries) {
      const sourceProjectId = entry.projectId || projectId
      const result = await (moving ? api.moveAssetEntry : api.copyAssetEntry)(projectId, {
        sourceProjectId,
        sourceId: entry.sourceId,
        path: entry.path,
        targetSourceId: destination.sourceId,
        targetPath: destination.path
      })
      if (result === null || result === undefined) continue
      if (moving && sourceProjectId !== projectId) markAssetProjectDirty(sourceProjectId)
      rememberUndo(result)
      done += 1
    }
    flash(moving ? `已移动 ${done} 项` : `已复制 ${done} 项`)
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    busy.value = ''
  }
  if (moving) clipboard.value = null
  await refreshAfterMutation().catch(() => {})
}
async function pasteExternalPaths(paths) {
  const list = (Array.isArray(paths) ? paths : []).filter(Boolean)
  if (!list.length || busy.value) return
  if (localPath.value) {
    closeContextMenu()
    busy.value = `正在复制 ${list.length} 项到本地文件夹…`
    error.value = ''
    try {
      const result = await api.copyLocalInto(localPath.value, list)
      const done = result?.copied?.length || 0
      const failed = result?.failed || []
      if (failed.length) flash(`已复制 ${done} 项，${failed.length} 项失败：${failed[0].message}`)
      else flash(`已复制 ${done} 项`)
      if (done) await restoreLocalDirectory(localPath.value)
    } catch (failure) {
      error.value = errorMessage(failure)
      flash(error.value)
    } finally {
      busy.value = ''
    }
    return
  }
  if (!sourceId.value) {
    await linkExternalDropped(list, 'source')
    return
  }
  const destination = blankDestination.value
  if (!destination || currentSource.value?.state === 'offline') {
    error.value = '请先打开一个可用文件夹，或切到「全部来源」把文件添加为新来源'
    flash(error.value)
    return
  }
  await copyExternalInto(list, destination.sourceId, destination.path)
}
async function pasteExternalFromClipboard() {
  if (!api.readClipboardFilePaths) return
  let paths = []
  try { paths = await api.readClipboardFilePaths() } catch { paths = [] }
  if (paths.length) await pasteExternalPaths(paths)
}
async function onDocumentPaste(event) {
  if (!viewActive || isEditable(event.target) || document.querySelector('dialog[open]')) return
  if (clipboard.value?.entries?.length) return
  const filePaths = [...(event.clipboardData?.files || [])]
    .map(file => api.getDroppedFilePath?.(file) || file.path || '')
    .filter(Boolean)
  const paths = filePaths.length ? filePaths : (await api.readClipboardFilePaths?.().catch(() => [])) || []
  if (!paths.length) return
  event.preventDefault()
  await pasteExternalPaths(paths)
}
async function createFolder(target) {
  const destination = destinationForTarget(target)
  if (!destination || !canCreateFolder.value || busy.value) return
  const result = await runMutation('正在新建文件夹…', () => api.createAssetFolder(projectId, {
    sourceId: destination.sourceId,
    path: destination.path
  }), '已新建文件夹')
  if (!result || typeof result !== 'object') return
  const node = folderNodeFor(result.sourceId, result.relativePath)
  if (node) openRename({ type: 'folder', node }, `f:${result.sourceId}:${result.relativePath}`)
}
async function revealTarget(target) {
  try {
    const entry = targetEntry(target)
    if (entry?.localPath) {
      await revealLocalByPath(entry.localPath)
      return
    }
    if (entry) {
      await api.revealAssetEntry(projectId, { sourceId: entry.sourceId, path: entry.path })
      return
    }
    if (target?.type === 'favorite') {
      const favorite = favoriteEntry(target.item)
      await api.revealAssetEntry(projectId, { sourceId: favorite.sourceId, path: favorite.path })
    }
    if (target?.type === 'source') await api.revealAssetEntry(projectId, { sourceId: target.source.id, path: '' })
  } catch (failure) {
    error.value = errorMessage(failure)
  }
}
function rowKeyForTarget(target) {
  if (target?.type === 'file') return `a:${target.file.id}`
  if (target?.type === 'folder') return `f:${target.node.source.id}:${target.node.path}`
  return ''
}
function openRename(target, rowKey = '') {
  const entry = targetEntry(target)
  if (!entryMutable(entry)) return
  closeContextMenu()
  clearTimeout(renameClickTimer)
  renameTarget.value = target
  renamingKey.value = rowKey || rowKeyForTarget(target)
  renameValue.value = entry.name
  renameError.value = ''
  nextTick(() => {
    const input = document.querySelector('.bp-finder-rename-input')
    input?.focus()
    input?.select()
  })
}
function cancelInlineRename() {
  if (renameBusy.value) return
  renamingKey.value = ''
  renameTarget.value = null
  renameValue.value = ''
  renameError.value = ''
}
async function commitInlineRename() {
  const target = renameTarget.value
  const entry = targetEntry(target)
  if (!entry || renameBusy.value) return
  const name = renameValue.value.trim()
  if (!name || name === entry.name) return cancelInlineRename()
  renameBusy.value = true
  renameError.value = ''
  try {
    const result = await api.renameAssetEntry(projectId, { sourceId: entry.sourceId, path: entry.path, newName: name })
    rememberUndo(result)
    renamingKey.value = ''
    renameTarget.value = null
    await refreshAfterMutation(result?.changes)
    flash('已重命名')
  } catch (failure) {
    renameError.value = errorMessage(failure)
    flash(renameError.value)
  } finally {
    renameBusy.value = false
  }
}
function selectLocalRow(row, event = null) {
  if (!row?.key) return
  const key = row.key
  const anchor = selectionAnchorKey.value
  if (event?.shiftKey && anchor && anchor !== key) {
    const keys = visibleRowKeys()
    const from = keys.indexOf(anchor)
    const to = keys.indexOf(key)
    if (from !== -1 && to !== -1) {
      applySelection(keys.slice(Math.min(from, to), Math.max(from, to) + 1), key)
      return
    }
  }
  if (event && (event.metaKey || event.ctrlKey)) {
    const next = new Set(selectedKeys.value)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    applySelection([...next], next.has(key) ? key : (next.size ? [...next][0] : null))
    return
  }
  applySelection([key], key)
}
function openLocalRow(row, event = null) {
  if (row.type === 'folder') {
    if (event?.metaKey || event?.ctrlKey) openNewLocalTab(row.localPath || row.path)
    else navigateLocal(row.localPath || row.path)
  } else {
    const target = row.localPath || row.file?.path || row.path || ''
    recordVisit(target, false)
    if (/\.tex$/i.test(String(target || row.name || row.file?.name || '')) && api?.latex) {
      router.push({ name: 'Project', params: { id: projectId, section: 'latex' }, query: { file: target } })
      return
    }
    openLocalByPath(target)
  }
}
function onFileNameClick(row, event) {
  if (marqueeSuppressClick) return
  if (event.detail > 1) return
  if (row.local) { selectLocalRow(row, event); return }
  if (event.shiftKey || event.metaKey || event.ctrlKey) {
    select(row.file, event)
    return
  }
  if (selectedId.value === row.file.id && selectedKeys.value.size <= 1) {
    clearTimeout(renameClickTimer)
    renameClickTimer = setTimeout(() => openRename({ type: 'file', file: row.file }, row.key), 220)
  } else {
    select(row.file)
  }
}
function onFolderNameClick(row, event) {
  if (marqueeSuppressClick) return
  if (event.detail > 1) return
  if (row.local) { selectLocalRow(row, event); return }
  if (event.shiftKey || event.metaKey || event.ctrlKey) {
    selectRow(row, event)
    return
  }
  // 和文件一致：已选中单个文件夹时再点一次名字进入行内重命名；
  // 快速双击则由 dblclick 进入文件夹（220ms 内）。
  if (selectedKeys.value.size === 1 && selectedKeys.value.has(row.key)) {
    clearTimeout(renameClickTimer)
    renameClickTimer = setTimeout(() => openRename({ type: 'folder', node: row }, row.key), 220)
  } else {
    selectRow(row, event)
  }
}
function onRowClick(row, event) {
  if (marqueeSuppressClick) return
  if (event.target.closest?.('input, .bp-finder-name')) return
  if (row.local) { selectLocalRow(row, event); return }
  if (row.type === 'folder') selectRow(row, event)
  else select(row.file, event)
}
function onRowDblClick(row, event) {
  if (event.target.closest?.('input')) return
  clearTimeout(renameClickTimer)
  cancelInlineRename()
  if (row.local) { openLocalRow(row, event); return }
  if (row.type === 'folder') {
    if (event.metaKey || event.ctrlKey) openInNewTab(row.source.id, row.path)
    else navigate(row.source.id, row.path)
  } else openInWorkbench(row.file, { preferLatex: true })
}
function onRowDragStart(event, row) {
  startRowDrag(event, row)
}
function onSourceClick(item, event) {
  if (event?.metaKey || event?.ctrlKey) openInNewTab(item.id)
  else navigate(item.id)
}
function rememberUndo(result) {
  if (result?.undo) undoStack.value = [...undoStack.value.slice(-49), result.undo]
}
async function runMutation(message, operation, success) {
  if (busy.value) return false
  busy.value = message
  error.value = ''
  try {
    const result = await operation()
    if (result === null || result === undefined) return false
    rememberUndo(result)
    await refreshAfterMutation(result?.changes)
    flash(success)
    return result
  } catch (failure) {
    error.value = errorMessage(failure)
    if (error.value.includes('找不到这个文件或文件夹')) await resyncAfterVanished()
    return false
  } finally {
    busy.value = ''
  }
}
async function resyncAfterVanished() {
  try {
    enableRowsAnimation()
    await api.refreshSources(projectId, sourceId.value || null)
    await adopt()
    error.value = ''
    flash('文件已不在磁盘上，已刷新索引')
  } catch { /* keep the original error */ }
}
async function pullTarget(target) {
  const entry = target?.type === 'source' ? { sourceId: target.source.id, path: '' } : targetEntry(target)
  if (!entry || busy.value) return
  busy.value = '正在下载到本地…'
  error.value = ''
  try {
    const result = await api.pullAssetEntry(projectId, { sourceId: entry.sourceId, path: entry.path })
    await adopt()
    flash(result.failed ? `已下载 ${result.pulled} 个，${result.failed} 个失败` : result.pulled ? `已下载 ${result.pulled} 个文件到本地` : '这些文件已经在本机')
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    busy.value = ''
  }
}
async function undoLast() {
  const entry = undoStack.value.at(-1)
  if (!entry || busy.value) return
  busy.value = '正在撤销…'
  error.value = ''
  try {
    const result = await api.undoAssetOperation(projectId, entry.token)
    undoStack.value = undoStack.value.slice(0, -1)
    markAssetProjectsDirty(result?.affectedProjectIds)
    await refreshAfterMutation(result?.changes)
    flash(`已撤销 ${entry.label}`)
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    busy.value = ''
  }
}
async function compressTarget(target) {
  const entry = targetEntry(target)
  if (!entryMutable(entry)) return
  closeContextMenu()
  await runMutation(`正在压缩「${entry.name}」…`, () => api.compressAssetEntry(projectId, { sourceId: entry.sourceId, path: entry.path }), '已创建 ZIP 压缩包')
}
async function trashTarget(target) {
  const entry = targetEntry(target)
  if (!entryMutable(entry)) return
  closeContextMenu()
  await runMutation(`正在移到废纸篓…`, () => api.trashAssetEntry(projectId, { sourceId: entry.sourceId, path: entry.path }), '已移到废纸篓')
}
async function copyTargetPath(target) {
  const path = target?.type === 'source'
    ? target.source.path
    : (() => { const entry = targetEntry(target); return entry ? entryPath(entry) : '' })()
  if (!path) return
  try { await navigator.clipboard.writeText(path); flash('路径已复制') } catch { flash('无法写入剪贴板') }
}
function shareTargetPaths(target, many = false) {
  let paths = []
  if (many) {
    paths = selectionEntries().map(entryPath).filter(Boolean)
  } else if (target?.type === 'source') {
    paths = [target.source?.path].filter(Boolean)
  } else {
    const entry = targetEntry(target)
    if (entry) paths = [entryPath(entry)].filter(Boolean)
  }
  return [...new Set(paths)].filter(path => typeof path === 'string' && path.length > 0)
}
async function openShareMenu(target, event, many = false) {
  const paths = shareTargetPaths(target, many)
  if (!paths.length) { flash('找不到要共享的文件'); return }
  const rect = event?.currentTarget?.getBoundingClientRect?.()
  const width = 218
  let x = rect ? rect.right + 4 : contextMenu.value.x + 218
  if (x + width > window.innerWidth - 8) x = rect ? Math.max(8, rect.left - width - 4) : Math.max(8, window.innerWidth - width - 8)
  const y = rect ? rect.top - 6 : contextMenu.value.y
  const shareKey = paths.join('\n')
  shareMenu.value = { visible: true, x, y, loading: true, error: '', services: [], paths, shareKey }
  try {
    const result = await api.shareServices(paths)
    if (!shareMenu.value.visible || shareMenu.value.shareKey !== shareKey) return
    if (!result?.ok) { shareMenu.value = { ...shareMenu.value, loading: false, error: result?.error || '无法读取共享方式' }; return }
    shareMenu.value = { ...shareMenu.value, loading: false, services: result.services || [] }
  } catch (failure) {
    shareMenu.value = { ...shareMenu.value, loading: false, error: errorMessage(failure) }
  }
  nextTick(() => {
    const menu = document.querySelector('.bp-finder-share-menu')
    if (!menu || !shareMenu.value.visible) return
    const bounds = menu.getBoundingClientRect()
    const nx = Math.max(8, Math.min(shareMenu.value.x, window.innerWidth - bounds.width - 8))
    const ny = Math.max(8, Math.min(shareMenu.value.y, window.innerHeight - bounds.height - 8))
    if (nx !== shareMenu.value.x || ny !== shareMenu.value.y) shareMenu.value = { ...shareMenu.value, x: nx, y: ny }
  })
}
async function runShareService(service) {
  const paths = shareMenu.value.paths
  closeContextMenu()
  if (!service?.name || !paths.length) return
  try {
    const result = await api.shareService({ paths: [...paths], service: service.name })
    if (!result?.ok) flash(result?.error || '无法打开共享')
  } catch (failure) {
    flash(errorMessage(failure))
  }
}
async function runContextAction(action, event = null) {
  const target = contextMenu.value.target
  if (!target) return
  if (action === 'share') { await openShareMenu(target, event, false); return }
  if (action === 'share-many') { await openShareMenu(target, event, true); return }
  closeContextMenu()
  if (action === 'undo') await undoLast()
  if (action === 'local-open' && target.row) openLocalRow(target.row)
  if (action === 'local-reveal' && target.row) await revealLocalByPath(target.row.type === 'folder' ? (target.row.localPath || target.row.path) : target.row.file.path)
  if (action === 'open-local-tab') {
    if (target.row?.type === 'folder') await openNewLocalTab(target.row.localPath || target.row.path)
    else if (target.item?.type === 'local-dir') await openNewLocalTab(target.item.path)
  }
  if (action === 'enter-folder') navigate(target.node.source.id, target.node.path)
  if (action === 'open-folder-tab') openInNewTab(target.node.source.id, target.node.path)
  if (action === 'folder-details' && target.node) {
    const node = target.node
    inspectedKey.value = node.path ? `folder:${node.source.id}:${node.path}` : `source:${node.source.id}`
    inspectorOpen.value = true
    persistPreferences()
  }
  if (action === 'file-details' && target.file) {
    inspectedKey.value = `file:${target.file.id}`
    inspectorOpen.value = true
    persistPreferences()
  }
  if (action === 'folder-size') await computeFolderSize(target)
  if (action === 'open-source') navigate(target.source.id)
  if (action === 'open-source-tab') openInNewTab(target.source.id)
  if (action === 'open-favorite') openFavorite(target.item)
  if (action === 'remove-favorite') toggleFavorite(target.item.key)
  if (action === 'reveal-source' || action === 'reveal-target') await revealTarget(target)
  if (action === 'reconnect-source') reconnect(target.source)
  if (action === 'unlink-source') unlink(target.source)
  if (action === 'pull-local') await pullTarget(target)
  if (action === 'open-workbench') {
    if (target.type === 'file' && target.file) await openInWorkbench(target.file)
    else await openRefInMainWorkbench(workbenchRefForTarget(target))
  }
  if (action === 'open-workbench-clone') await openRefInCloneWorkbench(workbenchRefForTarget(target))
  if (action === 'open-latex') await openTargetInLatex(target)
  if (action === 'open-system') { selectedId.value = target.file.id; await open('open') }
  if (action === 'quick-preview') { selectedId.value = target.file.id; await open('preview') }
  if (action === 'copy') setClipboard(target, false)
  if (action === 'cut') setClipboard(target, true)
  if (action === 'paste') await pasteInto(target)
  if (action === 'new-folder') await createFolder(target)
  if (action === 'rename') openRename(target)
  if (action === 'compress') await compressTarget(target)
  if (action === 'trash') await trashTarget(target)
  if (action === 'copy-path') await copyTargetPath(target)
  if (action === 'copy-many') setSelectionClipboard(false)
  if (action === 'cut-many') setSelectionClipboard(true)
  if (action === 'copy-path-many') await copySelectedPaths()
  if (action === 'trash-many') await trashSelected()
  if (action === 'favorite' || action === 'unfavorite') toggleFavorite(targetKey(target))
  if (action === 'refresh') refresh()
  if (action === 'show-all') { showAllRows(); flash('已显示全部文件') }
  if (action === 'add-source') linkSource('directory')
}

function isEditable(target) {
  const path = typeof target?.composedPath === 'function' ? target.composedPath() : [target]
  return path.some(node => {
    if (!(node instanceof Element)) return false
    const tag = node.tagName.toLowerCase()
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return true
    return node.isContentEditable || ['', 'true', 'plaintext-only'].includes(node.getAttribute('contenteditable'))
  })
}
function copySelected() {
  setSelectionClipboard(false)
}
function cutSelected() {
  setSelectionClipboard(true)
}
function moveFileSelection(delta) {
  const files = displayedRows.value.filter(row => row.type === 'file')
  if (!files.length) return
  const current = files.findIndex(row => row.file.id === selectedId.value)
  const next = current === -1 ? (delta > 0 ? 0 : files.length - 1) : Math.max(0, Math.min(files.length - 1, current + delta))
  selectedId.value = files[next].file.id
}
function onDocumentKeydown(event) {
  const mod = event.metaKey || event.ctrlKey
  if (event.key === 'Escape') {
    if (contextMenu.value.visible) closeContextMenu()
    closeShareMenu()
    if (addMenuOpen.value) addMenuOpen.value = false
    return
  }
  if (!viewActive) return
  if (event.target?.closest?.('.bp-workbench')) return
  if (mod && !event.altKey && !event.shiftKey && !document.querySelector('dialog[open]') && (event.code === 'KeyF' || event.key.toLowerCase() === 'f')) {
    event.preventDefault()
    if (!searchOpen.value) toggleSearch()
    else nextTick(() => { searchInputEl.value?.focus(); searchInputEl.value?.select?.() })
    return
  }
  if ((event.key === 'F5' || event.code === 'F5') && !document.querySelector('dialog[open]')) {
    event.preventDefault()
    refresh()
    return
  }
  if (mod && !event.altKey && !event.defaultPrevented && !document.querySelector('dialog[open]')) {
    const key = event.code === 'NumpadAdd' || event.code === 'Equal' ? '+' : event.code === 'NumpadSubtract' || event.code === 'Minus' ? '-' : event.code === 'Numpad0' || event.code === 'Digit0' ? '0' : event.key
    if (key === '=' || key === '+') { event.preventDefault(); adjustAssetZoom(0.1); return }
    if (key === '-' || key === '_') { event.preventDefault(); adjustAssetZoom(-0.1); return }
    if (key === '0') { event.preventDefault(); resetAssetZoom(); return }
  }
  if (isEditable(event.target) || document.querySelector('dialog[open]')) return
  if (mod && event.shiftKey && event.key.toLowerCase() === 'n') { event.preventDefault(); createFolder({ type: 'blank' }); return }
  if (mod && event.key.toLowerCase() === 'z') { event.preventDefault(); undoLast(); return }
  if (mod && event.key.toLowerCase() === 'c') { event.preventDefault(); copySelected() }
  if (mod && event.key.toLowerCase() === 'x') { event.preventDefault(); cutSelected() }
  if (mod && event.key.toLowerCase() === 'v') {
    if (clipboard.value?.entries?.length) { event.preventDefault(); pasteInto({ type: 'blank' }) }
    else { event.preventDefault(); pasteExternalFromClipboard() }
  }
  if (mod && event.key.toLowerCase() === 'a') { event.preventDefault(); selectAllRows(); return }
  if (mod && event.key === 'ArrowUp') { event.preventDefault(); goUp() }
  if (mod && event.key === 'ArrowDown' && selected.value) { event.preventDefault(); openInWorkbench(selected.value) }
  if (mod && event.key === '[') { event.preventDefault(); goBack() }
  if (mod && event.key === ']') { event.preventDefault(); goForward() }
  if (mod && event.key.toLowerCase() === 'o' && selected.value) { event.preventDefault(); open('open') }
  if (mod && event.key.toLowerCase() === 'r') { event.preventDefault(); refresh() }
  if ((event.key === 'F2' || event.key === 'Enter') && selected.value && !event.target.closest?.('button, a')) { event.preventDefault(); openRename({ type: 'file', file: selected.value }) }
  if (event.key === ' ' && selected.value && !event.target.closest?.('button, a')) { event.preventDefault(); open('preview') }
  if (event.key === 'ArrowDown' && !mod) { event.preventDefault(); moveFileSelection(1) }
  if (event.key === 'ArrowUp' && !mod) { event.preventDefault(); moveFileSelection(-1) }
  if (mod && (event.key === 'Backspace' || event.key === 'Delete') && selectedKeys.value.size) {
    event.preventDefault()
    trashSelected()
  }
}
function onDocumentWheel(event) {
  if (!viewActive || !(event.ctrlKey || event.metaKey)) return
  if (!event.target?.closest?.('.bp-asset-workspace') || document.querySelector('dialog[open]')) return
  const delta = Number(event.deltaY) || 0
  if (!delta) return
  event.preventDefault()
  if (wheelZoomAccumulator && Math.sign(wheelZoomAccumulator) !== Math.sign(delta)) wheelZoomAccumulator = 0
  wheelZoomAccumulator += delta
  if (Math.abs(wheelZoomAccumulator) < 12) return
  adjustAssetZoom(wheelZoomAccumulator < 0 ? 0.1 : -0.1)
  wheelZoomAccumulator = 0
}

function onDocumentClick() {
  if (contextMenu.value.visible) closeContextMenu()
  closeShareMenu()
  if (addMenuOpen.value) addMenuOpen.value = false
}
function onListBlankClick(event) {
  if (event.target.closest?.('tr, button, input, a')) return
  clearSelection()
}
function onDocumentScroll(event) {
  if (!event.target.closest?.('.bp-finder-context-menu, .bp-finder-share-menu')) closeContextMenu()
}

function onAssetSourceScan(payload) {
  if (disposed || !payload) return
  if (Number(payload.projectId) !== Number(projectId)) return
  adopt().catch(() => {})
}
function settleNavigation(preferredSourceId = null) {
  if (preferredSourceId) {
    localLoadToken += 1
    localPath.value = ''
    localEntries.value = []
    localLoading.value = false
    sourceId.value = preferredSourceId
    currentPath.value = ''
    selectedId.value = null
    selectedKeys.value = new Set()
    selectionAnchorKey.value = null
  }
  if (sourceId.value && !sources.value.some(item => item.id === sourceId.value)) {
    sourceId.value = null
    currentPath.value = ''
    selectedId.value = null
    selectedKeys.value = new Set()
    selectionAnchorKey.value = null
  }
  navigationHistory.value = pruneHistoryForSources(navigationHistory.value)
  forwardHistory.value = pruneHistoryForSources(forwardHistory.value)
  const nextFavorites = favorites.value.filter(key => {
    if (key.startsWith('local-dir:') || key.startsWith('local-file:') || key.startsWith('file:')) return true
    const sourceKey = Number(key.split(':')[1])
    return sources.value.some(source => source.id === sourceKey)
  })
  if (nextFavorites.length !== favorites.value.length) {
    favorites.value = nextFavorites
    persistPreferences()
  }
  if (selectedKeys.value.size) {
    const kept = [...selectedKeys.value].filter(key => {
      const value = String(key)
      if (value.startsWith('local-d:') || value.startsWith('local-f:')) return Boolean(localPath.value)
      if (value.startsWith('a:')) return Boolean(selectedId.value)
      const sourceKey = Number(value.slice(2).split(':')[0])
      return sources.value.some(source => source.id === sourceKey)
    })
    if (kept.length !== selectedKeys.value.size) {
      selectedKeys.value = new Set(kept)
      if (!kept.includes(fileKey(selectedId.value))) {
        selectedId.value = keyFileId(kept.at(-1) || null)
        selectionAnchorKey.value = kept.at(-1) || null
      }
    }
  }
  for (const tab of tabs.value) {
    if (tab.sourceId && !sources.value.some(item => item.id === tab.sourceId)) {
      tab.sourceId = null
      tab.path = ''
    }
    tab.history = pruneHistoryForSources(tab.history || [])
    tab.forward = pruneHistoryForSources(tab.forward || [])
  }
  if (!tabs.value.length) {
    const fresh = createTabState({})
    tabs.value = [fresh]
    activeTabId.value = fresh.id
  }
}
function applyWorkspace(ws, preferredSourceId = null) {
  if (!ws) return
  workspace.value = { project: ws.project, sources: ws.sources || [] }
  settleNavigation(preferredSourceId)
}
function applyPendingFocusSelection() {
  const target = pendingFocusTarget
  if (!target || localPath.value || !tabsLoaded) return
  if (sourceId.value !== target.sourceId || currentPath.value !== target.path) return
  const key = fileKey(target.assetId)
  const list = rows.value
  const index = list.findIndex(row => row.key === key)
  if (index === -1) {
    const more = directory.value.total > list.length && Number.isFinite(visibleLimit.value)
    if (more) {
      visibleLimit.value = Number.POSITIVE_INFINITY
      return
    }
    pendingFocusTarget = null
    flash('这个文件已不在当前目录中')
    return
  }
  pendingFocusTarget = null
  applySelection([key], key)
  nextTick(() => {
    const wrap = tableWrap.value
    const row = wrap?.querySelector(`tr[data-row-key="${key}"]`)
    if (!wrap || !row) return
    const rect = row.getBoundingClientRect()
    const box = wrap.getBoundingClientRect()
    if (rect.top < box.top || rect.bottom > box.bottom) wrap.scrollTop += rect.top - box.top - (box.height - rect.height) / 2
  })
}
async function resolvePendingFocus() {
  const request = pendingFocusRequest
  if (!request || disposed || !workspace.value) return false
  pendingFocusRequest = null
  let file = fileLookup.get(request.assetId) || null
  if (!file) {
    try { file = await api.getAsset(projectId, request.assetId) } catch { file = null }
  }
  if (disposed) return true
  if (!file || !sources.value.some(item => item.id === file.source_id)) {
    flash('资产界面找不到这个文件，可能已移除或来源已解除关联')
    return true
  }
  rememberFile(file)
  const folder = parentAssetPath(file.path || '')
  pendingFocusTarget = { assetId: request.assetId, sourceId: file.source_id, path: folder }
  if (query.value) query.value = ''
  if (localPath.value || sourceId.value !== file.source_id || currentPath.value !== folder) {
    navigate(file.source_id, folder)
    await nextTick()
    clearDirectoryTimer()
  }
  await loadDirectory({ force: true })
  return true
}
function receiveAssetFocus() {
  const focus = takeAssetFocus(projectId)
  const assetId = Number(focus?.assetId)
  if (Number.isSafeInteger(assetId) && assetId > 0) pendingFocusRequest = { assetId }
  if (!pendingFocusRequest) return
  if (workspace.value) resolvePendingFocus().catch(() => {})
}
function onAssetFocusEvent(event) {
  if (Number(event?.detail?.projectId) !== projectId || !viewActive) return
  receiveAssetFocus()
}
function reconcileSelectionAfterDirectoryLoad() {
  if (localPath.value) return
  if (!selectedKeys.value.size) return
  const visibleKeys = new Set(displayedRows.value.map(row => row.key))
  const kept = [...selectedKeys.value].filter(key => visibleKeys.has(key))
  if (kept.length === selectedKeys.value.size) return
  selectedKeys.value = new Set(kept)
  const lastKey = kept.at(-1) || null
  selectionAnchorKey.value = lastKey
  selectedId.value = keyFileId(lastKey)
}
function clearDirectoryTimer() {
  clearTimeout(directoryLoadTimer)
  directoryLoadTimer = null
}
function scheduleDirectoryLoad(delay = 0) {
  clearTimeout(directoryLoadTimer)
  directoryLoadTimer = null
  if (localPath.value || !tabsLoaded) return
  directoryLoadTimer = setTimeout(() => {
    directoryLoadTimer = null
    loadDirectory()
  }, delay)
}
const directoryPrefetch = new Map()
function prefetchKey(id, path) {
  return `${id}:${path}:${sortKeys.value.map(k => `${k.key}:${k.direction}`).join(',')}`
}
function prefetchFolder(node) {
  if (disposed || !node || !node.source || node.local) return
  const source = node.source
  if (source.kind !== 'directory' || source.state === 'offline' || filtering.value) return
  const path = node.path || ''
  if (sourceId.value === source.id && currentPath.value === path) return
  const key = prefetchKey(source.id, path)
  if (directoryPrefetch.has(key)) return
  if (directoryPrefetch.size >= 8) directoryPrefetch.delete(directoryPrefetch.keys().next().value)
  api.getDirectory(projectId, source.id, path, { refresh: false, sortKeys: plainSortKeys(), foldersFirst: true }).then(data => {
    if (disposed || !data || data.exists === false) return
    directoryPrefetch.set(key, data)
    while (directoryPrefetch.size > 16) directoryPrefetch.delete(directoryPrefetch.keys().next().value)
  }).catch(() => {})
}
function mapDirectoryRows(data, sourceNow) {
  const rows = (data.rows || []).map(row => {
    if (row.type === 'folder') return { ...row, source: sourceNow }
    rememberFile(row.file)
    return row
  })
  for (const row of rows) if (row.type === 'folder') folderLookup.set(row.key, { modified_at: row.modified_at || 0 })
  return rows
}
let assetWatchId = ''
let assetWatchRefreshTimer = null
let focusRecheckTimer = null
async function restartAssetWatch() {
  const previous = assetWatchId
  assetWatchId = ''
  if (previous) api.unwatchAssets?.(previous).catch(() => {})
  if (disposed || !viewActive || localPath.value || !sourceId.value || filtering.value) return
  const source = currentSource.value
  if (!source || source.kind !== 'directory' || source.state === 'offline') return
  const requestedSourceId = source.id
  const requestedPath = currentPath.value
  try {
    const result = await api.watchAssets?.(projectId, requestedSourceId, requestedPath)
    if (!result?.id) return
    if (disposed || !viewActive || localPath.value || sourceId.value !== requestedSourceId || currentPath.value !== requestedPath) {
      api.unwatchAssets?.(result.id).catch(() => {})
      return
    }
    assetWatchId = result.id
  } catch { /* 监视失败时依赖聚焦复查与手动刷新 */ }
}
function stopAssetWatch() {
  if (!assetWatchId) return
  const id = assetWatchId
  assetWatchId = ''
  api.unwatchAssets?.(id).catch(() => {})
}
function onAssetWatchEvent(payload) {
  if (disposed || !viewActive || !payload || payload.projectId !== projectId) return
  if (localPath.value || payload.sourceId !== sourceId.value || (payload.path || '') !== currentPath.value) return
  clearTimeout(assetWatchRefreshTimer)
  assetWatchRefreshTimer = setTimeout(() => {
    assetWatchRefreshTimer = null
    if (!disposed && viewActive) loadDirectory({ force: true, refresh: false, silent: true })
  }, 80)
}
function onWindowFocusRecheck() {
  if (disposed || !viewActive || localPath.value || !sourceId.value || busy.value || filtering.value) return
  clearTimeout(focusRecheckTimer)
  focusRecheckTimer = setTimeout(() => {
    focusRecheckTimer = null
    if (!disposed && viewActive && !document.hidden) loadDirectory({ force: true, refresh: true, silent: true })
  }, 250)
}

async function loadDirectory({ force = false, refresh = true, silent = false } = {}) {
  if (disposed || !workspace.value) return
  if (localPath.value) return
  if (!sourceId.value) {
    if (!filtering.value) {
      directoryToken += 1
      directory.value = { rows: [], total: sources.value.length, sourceId: null, path: '', exists: true }
      directoryLoading.value = false
      reconcileSelectionAfterDirectoryLoad()
      stopAssetWatch()
      return
    }
    const token = ++directoryToken
    directoryLoading.value = true
    try {
      const data = await api.searchAssets(projectId, query.value.trim(), {
        sortKeys: plainSortKeys(),
        foldersFirst: false,
        limit: visibleLimit.value === Number.POSITIVE_INFINITY ? undefined : visibleLimit.value
      })
      if (disposed || token !== directoryToken || localPath.value || sourceId.value) return
      const rows = (data.rows || []).map(row => {
        if (row.type === 'file') rememberFile(row.file)
        return row
      })
      directory.value = { rows, total: data.total || 0, sourceId: null, path: '', exists: true, search: true, truncated: Boolean(data.truncated), candidateLimit: data.candidateLimit || 0 }
      reconcileSelectionAfterDirectoryLoad()
    } catch (failure) {
      if (!disposed && token === directoryToken) error.value = errorMessage(failure)
    } finally {
      if (token === directoryToken) directoryLoading.value = false
    }
    return
  }
  const source = currentSource.value
  if (!source) {
    directory.value = { rows: [], total: 0, sourceId: null, path: '', exists: true }
    return
  }
  const token = ++directoryToken
  const requestedSourceId = sourceId.value
  const requestedPath = currentPath.value
  if (!silent && !query.value.trim()) {
    const prefetchedKey = prefetchKey(requestedSourceId, requestedPath)
    const prefetched = directoryPrefetch.get(prefetchedKey)
    if (prefetched) {
      directoryPrefetch.delete(prefetchedKey)
      directory.value = { rows: mapDirectoryRows(prefetched, source), total: prefetched.total || 0, sourceId: requestedSourceId, path: requestedPath, exists: true }
    }
  }
  if (!silent) directoryLoading.value = true
  try {
    const data = await api.getDirectory(projectId, requestedSourceId, requestedPath, {
      query: query.value.trim(),
      sortKeys: plainSortKeys(),
      foldersFirst: true,
      limit: visibleLimit.value === Number.POSITIVE_INFINITY ? undefined : visibleLimit.value,
      refresh
    })
    if (disposed || token !== directoryToken) return
    if (data.exists === false && requestedPath) {
      if (sourceId.value === requestedSourceId && currentPath.value === requestedPath) currentPath.value = ''
      return
    }
    const sourceNow = sources.value.find(item => item.id === requestedSourceId) || source
    const rows = mapDirectoryRows(data, sourceNow)
    if (sourceId.value !== requestedSourceId || currentPath.value !== requestedPath) return
    directory.value = { rows, total: data.total || 0, sourceId: requestedSourceId, path: requestedPath, exists: data.exists !== false }
    reconcileSelectionAfterDirectoryLoad()
    applyPendingFocusSelection()
    restartAssetWatch()
  } catch (failure) {
    if (!disposed && token === directoryToken) error.value = errorMessage(failure)
  } finally {
    if (token === directoryToken) directoryLoading.value = false
  }
}
async function ensureFavoriteFiles() {
  const token = ++favoriteFilesToken
  const ids = favorites.value
    .filter(key => key.startsWith('file:'))
    .map(key => Number(key.slice(5)))
    .filter(id => Number.isSafeInteger(id) && id > 0 && !fileLookup.has(id))
  if (!ids.length) return
  for (const id of ids) {
    if (disposed || token !== favoriteFilesToken) return
    try {
      const file = await api.getAsset(projectId, id)
      if (file) rememberFile(file)
    } catch { /* missing favorite stays hidden */ }
  }
}
async function ensureInspectedAsset() {
  const match = /^file:(\d+)$/.exec(inspectedKey.value)
  if (!match) return
  const id = Number(match[1])
  if (fileLookup.has(id)) return
  try {
    const file = await api.getAsset(projectId, id)
    if (file) rememberFile(file)
  } catch { /* keep inspector empty for missing files */ }
}
async function loadFolderSummary() {
  const node = inspectedFolder.value
  if (!inspectorOpen.value || !node) {
    folderSummary.value = null
    return
  }
  const key = node.key
  try {
    const summary = await api.getFolderSummary(projectId, node.source.id, node.path)
    if (inspectedFolder.value?.key !== key) return
    folderSummary.value = summary
    if (summary?.modified_at && node.path) folderLookup.set(key, { modified_at: summary.modified_at })
  } catch {
    if (inspectedFolder.value?.key === key) folderSummary.value = null
  }
}
async function adopt(preferredSourceId = null) {
  const ws = await api.getWorkspace(projectId)
  applyWorkspace(ws, preferredSourceId)
  await ensureFavoriteFiles()
  await ensureInspectedAsset()
  scheduleDirectoryLoad()
}
async function refreshAfterMutation() {
  enableRowsAnimation()
  if (localPath.value) return
  clearDirectoryTimer()
  await loadDirectory({ force: true, refresh: false })
}
async function run(message, operation) {
  if (busy.value) return
  busy.value = message
  error.value = ''
  try {
    const next = await operation()
    if (next && !disposed) {
      enableRowsAnimation()
      const ws = next.project && next.sources ? next : await api.getWorkspace(projectId)
      applyWorkspace(ws, Number.isSafeInteger(next.selectedId) ? next.selectedId : null)
      await ensureFavoriteFiles()
      await ensureInspectedAsset()
      scheduleDirectoryLoad()
    }
  } catch (failure) {
    if (!disposed) error.value = errorMessage(failure)
  } finally {
    if (!disposed) busy.value = ''
  }
}
async function refresh() {
  if (busy.value) return
  if (localPath.value) {
    await restoreLocalDirectory(localPath.value)
    return
  }
  if (!workspace.value) return
  busy.value = '刷新索引…'
  error.value = ''
  try {
    const ws = await api.refreshSources(projectId, sourceId.value || null)
    if (disposed) return
    applyWorkspace(ws)
    await ensureFavoriteFiles()
    clearDirectoryTimer()
    await loadDirectory({ force: true, refresh: false })
  } catch (failure) {
    if (!disposed) error.value = errorMessage(failure)
  } finally {
    if (!disposed) busy.value = ''
  }
}
const linkSource = type => run('选择位置并索引…', () => api.linkSource(projectId, type))
function toggleAddMenu() { addMenuOpen.value = !addMenuOpen.value }
function chooseAdd(type) { addMenuOpen.value = false; linkSource(type) }
const reconnect = item => run('重新连接来源…', () => api.reconnectSource(projectId, item.id))
async function unlink(item) {
  const count = sources.value.length
  await run('解除来源关联…', () => api.unlinkSource(projectId, item.id))
  if (sources.value.length < count) flash(`已解除关联「${item.name}」`)
}
function latexTargetFor(file) {
  const source = sources.value.find(item => item.id === file?.source_id)
  if (!source) return null
  const abs = source.kind === 'file' ? source.path : absoluteAssetPath(source, file.path)
  if (!abs) return null
  // 不把整个资产来源根目录当 LaTeX root（来源可能是上百 GB 的数据仓库）；由后端按该 .tex 推断它所属的 LaTeX 目录。
  return { file: abs, root: '' }
}
async function openInLatex(file = selected.value) {
  if (!file || !api?.latex) return false
  const target = latexTargetFor(file)
  if (!target) { error.value = '无法定位 LaTeX 文件路径'; return false }
  await router.push({ name: 'Project', params: { id: projectId, section: 'latex' }, query: { file: target.file } })
  return true
}
function workbenchRefForTarget(target) {
  return targetWorkbenchTarget(target, sources.value)
}
async function openRefInMainWorkbench(ref) {
  if (!ref || busy.value) return
  const result = await workbench.open(projectId, ref, 'main')
  if (result === 'limit') { flash('工作台最多同时打开 24 个标签，请先关闭一个'); return }
  if (result === 'invalid') { flash('这个项目不能在工作台打开'); return }
  if (result === 'ok' || result === 'existing') router.push({ name: 'Project', params: { id: projectId, section: 'workbench' } })
}
async function openRefInCloneWorkbench(ref) {
  if (!ref || busy.value) return
  try {
    const result = parallelView?.openInCloneWorkbench
      ? await parallelView.openInCloneWorkbench(ref)
      : await workbench.open(projectId, ref, 'clone')
    if (result === 'limit') { flash('工作台最多同时打开 24 个标签，请先关闭一个'); return }
    if (result === 'invalid') { flash('这个项目不能在工作台打开'); return }
    flash('已在分身工作台打开')
  } catch (failure) {
    flash(errorMessage(failure))
  }
}
async function openTargetInLatex(target) {
  const assetFile = target?.type === 'file' ? target.file : (target?.type === 'favorite' && target.item?.type === 'file' ? target.item.file : null)
  if (assetFile) { await openInLatex(assetFile); return }
  const localTarget = target?.type === 'localRow'
    ? (target.row.localPath || target.row.file?.path || target.row.path || '')
    : (target?.type === 'favorite' && target.item?.type === 'local-file' ? target.item.path : '')
  if (localTarget) await router.push({ name: 'Project', params: { id: projectId, section: 'latex' }, query: { file: localTarget } })
}
async function openInWorkbench(file = selected.value, { preferLatex = false } = {}) {
  if (!file || busy.value) return
  selectedId.value = file.id
  if (preferLatex && /\.tex$/i.test(String(file.name || '')) && api?.latex) { await openInLatex(file); return }
  const fileSource = sources.value.find(item => item.id === file.source_id)
  if (fileSource) recordVisit(absoluteAssetPath(fileSource, file.path), false)
  const result = await workbench.open(projectId, { type: 'asset', assetId: file.id, name: file.name, kind: file.kind, path: file.path }, 'main')
  if (result === 'limit') { error.value = '工作台最多同时打开 24 个标签，请先关闭一个'; return }
  if (result === 'ok' || result === 'existing') router.push({ name: 'Project', params: { id: projectId, section: 'workbench' } })
}
function openInspected(mode) {
  if (!inspectedFile.value) return
  selectedId.value = inspectedFile.value.id
  open(mode)
}
async function open(mode) {
  if (!selected.value || busy.value) return
  const id = selected.value.id
  busy.value = '正在定位原件…'
  error.value = ''
  try { await api.openAsset(projectId, id, mode) } catch (failure) {
    error.value = errorMessage(failure)
    try { await adopt() } catch { /* preserve the original error */ }
  } finally { busy.value = '' }
}
async function loadWorkspace() {
  const token = ++loadToken
  tabsLoaded = false
  clearDirectoryTimer()
  directoryToken += 1
  workspace.value = null
  directory.value = { rows: [], total: 0, sourceId: null, path: '', exists: true }
  directoryLoading.value = false
  fileLookup.clear()
  folderLookup.clear()
  folderSummary.value = null
  contextHasOnline.value = false
  sourceId.value = null
  currentPath.value = ''
  localLoadToken += 1
  localPath.value = ''
  localEntries.value = []
  localLoading.value = false
  query.value = ''
  selectedId.value = null
  selectedKeys.value = new Set()
  selectionAnchorKey.value = null
  navigationHistory.value = []
  forwardHistory.value = []
  undoStack.value = []
  closeContextMenu()
  cancelInlineRename()
  endColumnDrag()
  endDrag()
  const preferences = readPreferences()
  favorites.value = preferences.favorites
  inspectedKey.value = preferences.inspectedKey || ''
  inspectorOpen.value = preferences.inspector && Boolean(inspectedKey.value)
  readColumnConfig()
  try { sideCollapsed.value = localStorage.getItem(sidebarKey(projectId)) === '1' } catch { sideCollapsed.value = false }
  readTabsState()
  error.value = ''
  busy.value = '正在读取文件索引…'
  try {
    const ws = await api.getWorkspace(projectId)
    if (disposed || token !== loadToken) return
    workspace.value = { project: ws.project, sources: ws.sources || [] }
    settleNavigation()
    restoreTabRefs(activeTab.value)
    tabsLoaded = true
    await ensureFavoriteFiles()
    await ensureInspectedAsset()
    busy.value = ''
    clearDirectoryTimer()
    if (!(await resolvePendingFocus())) await loadDirectory({ force: true })
    if (disposed || token !== loadToken) return
    loadFolderSummary()
    nextTick(() => {
      if (tableWrap.value) tableWrap.value.scrollTop = savedScrollTop
      updateTableWidth()
    })
    api.checkSources(projectId).then(async wsNext => {
      if (disposed || token !== loadToken || !wsNext) return
      workspace.value = { project: wsNext.project, sources: wsNext.sources || [] }
      settleNavigation()
      if (!localPath.value && sourceId.value) await loadDirectory({ force: true, refresh: false })
    }).catch(() => {})
  } catch (failure) {
    if (!disposed && token === loadToken) error.value = errorMessage(failure)
  } finally {
    if (!disposed && token === loadToken) busy.value = ''
  }
}
watch([sourceId, currentPath, localPath], () => {
  applyStoredVisibleLimit()
  applyFolderView()
})
watch([sourceId, currentPath, localPath], () => {
  directoryPrefetch.clear()
  if (localPath.value) {
    clearDirectoryTimer()
    directoryToken += 1
    directoryLoading.value = false
    stopAssetWatch()
  }
})
watch([sourceId, currentPath, query, sortKeys, visibleLimit], (values, previous) => {
  if (!tabsLoaded) return
  if (previous && (values[0] !== previous[0] || values[1] !== previous[1])) {
    directory.value = { rows: [], total: 0, sourceId: values[0], path: values[1], exists: true }
  }
  const queryChanged = previous && values[2] !== previous[2]
  scheduleDirectoryLoad(queryChanged ? 120 : 0)
})
watch([inspectedKey, inspectorOpen], () => {
  folderSummary.value = null
  loadFolderSummary()
})
watch([sourceId, currentPath, localPath, query, selectedId, selectedKeys, navigationHistory, forwardHistory], syncActiveTabFromRefs)
watch([columnOrder, () => columnWidths.name, () => columnWidths.size, () => columnWidths.kind, () => columnWidths.modified, sideCollapsed, inspectorOpen, assetZoom], () => nextTick(scheduleTableWidth))
watch(tableWrap, (el, previous) => {
  if (previous && tableResizeObserver) tableResizeObserver.disconnect()
  tableResizeObserver = null
  if (el && typeof ResizeObserver !== 'undefined') {
    tableResizeObserver = new ResizeObserver(scheduleTableWidth)
    tableResizeObserver.observe(el)
  }
  scheduleTableWidth()
}, { flush: 'post' })
watch(error, value => {
  clearTimeout(errorTimer)
  errorTimer = null
  if (!value) return
  errorTimer = setTimeout(() => { if (error.value === value) error.value = '' }, 4500)
})
watch(() => projectId, () => { if (!disposed) loadWorkspace() })
watch(folderTabsEl, el => {
  folderTabDrag?.destroy()
  folderTabDrag = el ? createFloatingTabDrag(el, {
    itemSelector: '.bp-finder-tab',
    ignoreSelector: '.bp-finder-tab-close',
    layerClass: 'bp-asset-finder',
    accent: '#2e6e8e',
    getZoom: () => 1,
    onReorder: reorderFolderTabs
  }) : null

})
let offAssetSourceScan = null
let offAssetWatchEvent = null
let offLiveAssets = null
let liveAssetsTimer = null
let offProjectDbChange = null
async function onAssetsLiveChange() {
  if (disposed || !viewActive) return
  clearTimeout(liveAssetsTimer)
  liveAssetsTimer = setTimeout(async () => {
    liveAssetsTimer = null
    if (disposed || !viewActive || busy.value || !workspace.value) return
    try {
      const ws = await api.getWorkspace(projectId)
      if (disposed || !viewActive || busy.value) return
      const nextSources = ws.sources || []
      const sameSources = nextSources.length === sources.value.length && nextSources.every((item, index) => item.id === sources.value[index]?.id)
      if (localPath.value) {
        await restoreLocalDirectory(localPath.value)
        return
      }
      if (sameSources) workspace.value = { project: ws.project, sources: nextSources }
      else applyWorkspace(ws, sourceId.value || null)
      await ensureFavoriteFiles()
      await loadDirectory({ force: true, refresh: true, silent: true })
    } catch { /* 实时刷新失败时保留当前列表 */ }
  }, 140)
}
onMounted(() => {
  loadWorkspace()
  offAssetSourceScan = window.electronAPI?.onAssetSourceScan?.(onAssetSourceScan) || null
  offLiveAssets = onLiveChange(projectId, 'assets', onAssetsLiveChange)
  offProjectDbChange = api.onProjectDbChange?.(() => { if (viewActive) onAssetsLiveChange() }) || null
  offAssetWatchEvent = api.onAssetWatchEvent?.(onAssetWatchEvent) || null
  window.addEventListener('focus', onWindowFocusRecheck)
  window.addEventListener('resize', scheduleTableWidth)
  document.addEventListener('click', onDocumentClick)
  document.addEventListener('keydown', onDocumentKeydown)
  document.addEventListener('paste', onDocumentPaste)
  document.addEventListener('wheel', onDocumentWheel, { passive: false })
  document.addEventListener('scroll', onDocumentScroll, true)
  window.addEventListener('bp:asset-focus', onAssetFocusEvent)
})
onDeactivated(() => {
  viewActive = false
  stopAssetWatch()
  saveTabs()
  scrollMemo.table = tableWrap.value?.scrollTop || 0
  scrollMemo.side = sideScroll.value?.scrollTop || 0
  closeContextMenu()
})
onActivated(() => {
  viewActive = true
  consumeAssetProjectDirty(projectId)
  clearDirectoryTimer()
  const focus = takeAssetFocus(projectId)
  const focusId = Number(focus?.assetId)
  if (Number.isSafeInteger(focusId) && focusId > 0) pendingFocusRequest = { assetId: focusId }
  if (pendingFocusRequest && workspace.value) {
    resolvePendingFocus().catch(() => {})
  } else if (localPath.value) {
    restoreLocalDirectory(localPath.value).catch(() => {})
  } else if (!pendingFocusRequest) {
    loadDirectory({ force: true }).catch(() => {})
  }
  nextTick(() => {
    if (tableWrap.value) tableWrap.value.scrollTop = scrollMemo.table
    if (sideScroll.value) sideScroll.value.scrollTop = scrollMemo.side
    scheduleTableWidth()
  })
})
onBeforeUnmount(() => {
  disposed = true
  folderTabDrag?.destroy()
  folderTabDrag = null
  offAssetSourceScan?.()
  offAssetSourceScan = null
  offLiveAssets?.()
  offLiveAssets = null
  offProjectDbChange?.()
  offProjectDbChange = null
  offAssetWatchEvent?.()
  offAssetWatchEvent = null
  stopAssetWatch()
  clearTimeout(assetWatchRefreshTimer)
  clearTimeout(focusRecheckTimer)
  clearTimeout(liveAssetsTimer)
  liveAssetsTimer = null
  saveTabs()
  finishMarqueePress(false)
  stopColumnResize()
  clearTimeout(feedbackTimer)
  clearTimeout(errorTimer)
  clearTimeout(renameClickTimer)
  clearTimeout(saveNavTimer)
  clearTimeout(rowsAnimTimer)
  clearDirectoryTimer()
  if (tableResizeObserver) tableResizeObserver.disconnect()
  tableResizeObserver = null
  window.removeEventListener('focus', onWindowFocusRecheck)
  window.removeEventListener('resize', scheduleTableWidth)
  document.removeEventListener('click', onDocumentClick)
  document.removeEventListener('keydown', onDocumentKeydown)
  document.removeEventListener('paste', onDocumentPaste)
  document.removeEventListener('wheel', onDocumentWheel)
  document.removeEventListener('scroll', onDocumentScroll, true)
  window.removeEventListener('bp:asset-focus', onAssetFocusEvent)
})
</script>

<template>
  <div class="bp-asset-workspace bp-asset-finder" @dragover.prevent @drop.prevent>
    <p v-if="error" class="bp-error bp-error-dismissible" role="alert"><span>{{ error }}</span><button type="button" aria-label="关闭提示" @click="error = ''">×</button></p>
    <template v-if="project">
      <section class="bp-panel bp-finder" :class="{ 'is-side-collapsed': sideCollapsed }" aria-label="项目文件系统">
        <aside class="bp-finder-sidebar" :class="{ 'is-favorite-drop': favoriteDropActive }" ref="sideScroll" aria-label="收藏与文件来源" @dragover="onFavoritesDragOver" @dragleave="onFavoritesDragLeave" @drop="onFavoritesDrop">
          <section class="bp-finder-side-section bp-finder-locations" aria-labelledby="sources-title">
            <div class="bp-finder-side-head">
              <h2 id="sources-title" class="bp-finder-side-title">项目文档</h2>
              <div class="bp-finder-add">
                <button type="button" class="bp-finder-add-trigger" aria-label="添加位置" aria-haspopup="menu" :aria-expanded="addMenuOpen" :disabled="!!busy" @click.stop="toggleAddMenu"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3v10M3 8h10"/></svg></button>
                <div v-if="addMenuOpen" class="bp-finder-add-menu" role="menu" aria-label="添加位置">
                  <button type="button" role="menuitem" :disabled="!!busy" @click="chooseAdd('directory')"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h3l1.5 1.8h4.5A1.5 1.5 0 0 1 14 6.3v5.2a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5z"/></svg>添加目录…</button>
                  <button type="button" role="menuitem" :disabled="!!busy" @click="chooseAdd('file')"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2.5h5l3 3V13a.5.5 0 0 1-.5.5h-7A.5.5 0 0 1 4 13z"/><path d="M9 2.5V6h3"/></svg>关联单文件…</button>
                  <p>原文件留在原处</p>
                </div>
              </div>
            </div>
            <button type="button" class="bp-finder-source" :class="{ active: sourceId === null && !localPath, 'drop-into': rootDropActive, 'is-external-drop': rootDropActive }" :aria-pressed="sourceId === null && !localPath" title="拖入文件或文件夹，可作为新来源" @click="navigate(null)" @dragover.stop="onRootDragOver" @dragleave.stop="onRootDragLeave" @drop.stop="onRootDrop" @contextmenu.prevent.stop="openContextMenu($event, { type: 'blank' })"><span class="bp-finder-folder-icon is-root" aria-hidden="true"><svg viewBox="0 0 16 16"><rect x="2.4" y="2.4" width="4.7" height="4.7" rx="1.2"/><rect x="8.9" y="2.4" width="4.7" height="4.7" rx="1.2" opacity=".55"/><rect x="2.4" y="8.9" width="4.7" height="4.7" rx="1.2" opacity=".55"/><rect x="8.9" y="8.9" width="4.7" height="4.7" rx="1.2"/></svg></span><span>全部来源</span></button>
            <button v-for="item in sources" :key="item.id" type="button" class="bp-finder-source" :class="{ active: sourceId === item.id && !localPath, 'drop-into': sourceDropId === item.id }" :aria-pressed="sourceId === item.id && !localPath" :title="item.path" @click="onSourceClick(item, $event)" @dragover="onSourceDragOver($event, item)" @dragleave="onSourceDragLeave($event, item)" @drop="onSourceDrop($event, item)" @contextmenu.prevent.stop="openSourceMenu($event, item)">
              <span class="bp-finder-folder-icon" aria-hidden="true"><svg v-if="item.kind === 'directory'" viewBox="0 0 16 16"><path d="M1.6 3.9c0-.7.6-1.3 1.3-1.3h2.9l1.5 1.7h5.4c.7 0 1.3.6 1.3 1.3v6.1c0 .7-.6 1.3-1.3 1.3H2.9c-.7 0-1.3-.6-1.3-1.3Z"/></svg><svg v-else viewBox="0 0 16 16"><path d="M4 1.7h5.1L13.3 5.9v8c0 .4-.3.7-.7.7H4c-.4 0-.7-.3-.7-.7V2.4c0-.4.3-.7.7-.7Z" opacity=".9"/><path d="M9.1 2v3.9h3.9" fill="none" stroke="#fff" stroke-width=".9" opacity=".8"/></svg></span><span>{{ item.name }}</span><span class="bp-dot" :class="item.state === 'partial' ? 'available' : item.state" :title="SOURCE_STATES[item.state]"></span>
            </button>
          </section>
          <section class="bp-finder-side-section bp-finder-favorites-zone" :class="{ 'drop-active': favoriteDropActive }" aria-labelledby="favorites-title" @dragover="onFavoritesDragOver" @dragleave="onFavoritesDragLeave" @drop="onFavoritesDrop">
            <div class="bp-finder-side-head"><p id="favorites-title" class="bp-eyebrow">收藏</p><span v-if="favoriteDropActive" class="bp-finder-drop-hint">松开收藏</span></div>
            <div v-for="(item, index) in favoriteItems" :key="item.key" class="bp-finder-favorite" :class="{ active: (item.type === 'folder' && item.node.key === currentNode()?.key) || (item.type === 'local-dir' && localPath === item.path), 'drop-into': favoriteDropIndex === index && favoriteDropMode === 'into', 'insert-before': favoriteDropIndex === index && favoriteDropMode === 'before', 'insert-after': favoriteDropIndex === index && favoriteDropMode === 'after' }" draggable="true" @dragstart="startFavoriteDrag($event, index)" @dragover="onFavoriteDragOver($event, index, item)" @drop="onFavoriteDrop($event, index, item)" @dragend="endDrag" @contextmenu.prevent.stop="openFavoriteMenu($event, item)">
              <button type="button" class="bp-finder-side-button" draggable="true" :title="item.isLocal ? item.path : (item.type === 'file' ? `${item.file.path} · 双击在工作台打开` : (item.node.path || item.node.source?.path || item.name))" @dragstart.stop="startFavoriteDrag($event, index)" @click="openFavorite(item, $event)" @dblclick.stop.prevent="openFavoriteFile(item)">
                <span v-if="item.type === 'folder' || item.type === 'local-dir'" class="bp-finder-folder-icon" aria-hidden="true"><svg viewBox="0 0 16 16"><path d="M1.6 3.9c0-.7.6-1.3 1.3-1.3h2.9l1.5 1.7h5.4c.7 0 1.3.6 1.3 1.3v6.1c0 .7-.6 1.3-1.3 1.3H2.9c-.7 0-1.3-.6-1.3-1.3Z"/></svg></span><img v-else-if="item.type === 'file' && iconFor(item.file)" class="bp-file-icon" :src="iconFor(item.file)" alt="" /><span v-else class="bp-file-glyph" :style="favoriteGlyph(item).style" aria-hidden="true">{{ favoriteGlyph(item).label }}</span><span>{{ item.name }}</span>
              </button>
            </div>
            <p v-if="!favoriteItems.length" class="bp-finder-side-empty">把文件、文件夹或 Finder 里的项目拖到这里收藏。</p>
          </section>
        </aside>

        <div class="bp-finder-content">
          <header class="bp-finder-tabbar" :class="{ 'is-drop-target': tabbarDropActive }" @dragover="onTabbarDragOver" @dragleave="onTabbarDragLeave" @drop="onTabbarDrop">
            <div class="bp-finder-nav">
              <button type="button" class="bp-finder-tool" data-tip="返回上一个位置 (⌘[)" aria-label="返回上一个位置" :disabled="!navigationHistory.length" @click="goBack"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="m14.5 5-7 7 7 7"/></svg></button>
              <button type="button" class="bp-finder-tool" data-tip="前进 (⌘])" aria-label="前进" :disabled="!forwardHistory.length" @click="goForward"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="m9.5 5 7 7-7 7"/></svg></button>
              <button type="button" class="bp-finder-tool" data-tip="返回上一级 (⌘↑)" aria-label="返回上一级" :disabled="(!sourceId && !localPath) || localPath === '/' || filtering" @click="goUp"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="m5 14.5 7-7 7 7"/></svg></button>
            </div>
            <div ref="folderTabsEl" class="bp-finder-tabs" role="tablist" aria-label="文件夹标签">
              <div v-for="tab in tabs" :key="tab.id" class="bp-finder-tab" :class="{ active: tab.id === activeTabId, 'is-copy-target': tabDropId === tab.id, 'is-truncated': truncatedTabId === tab.id }" role="tab" :aria-selected="tab.id === activeTabId" :data-tip="truncatedTabId === tab.id ? tabTitle(tab) : undefined" :data-drag-key="tab.id" @click="activateTab(tab.id)" @pointerenter="onTabPointerEnter(tab, $event)" @dragover="onTabDragOver($event, tab)" @dragleave="onTabDragLeave($event, tab.id)" @drop="onTabDrop($event, tab)">
                <span class="bp-finder-folder-icon" aria-hidden="true"><svg viewBox="0 0 16 16"><path d="M1.6 3.9c0-.7.6-1.3 1.3-1.3h2.9l1.5 1.7h5.4c.7 0 1.3.6 1.3 1.3v6.1c0 .7-.6 1.3-1.3 1.3H2.9c-.7 0-1.3-.6-1.3-1.3Z"/></svg></span>
                <span class="bp-finder-tab-title">{{ tabTitle(tab) }}</span>
                <button type="button" class="bp-finder-tab-close" title="关闭标签" aria-label="关闭标签" @click.stop="closeTab(tab.id)">×</button>
              </div>
              <button type="button" class="bp-finder-tab-add" data-tip="新标签页（全部来源）" aria-label="新建标签页" :disabled="tabs.length >= 12" @click="openNewTab()">＋</button>
            </div>
            <div class="bp-finder-icon-tools">
              <button v-if="undoStack.length" type="button" class="bp-finder-tool" :data-tip="`撤销 ${undoStack.at(-1).label}（⌘Z）`" :aria-label="`撤销 ${undoStack.at(-1).label}`" :disabled="!!busy" @click="undoLast"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h10a5 5 0 0 1 0 10h-2"/></svg></button>
              <button v-if="!searchOpen" type="button" class="bp-finder-tool" data-tip="搜索 / 筛选" aria-label="搜索" @click="toggleSearch"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 4 4"/></svg></button>
              <label v-else class="bp-finder-search bp-finder-search-inline"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 4 4"/></svg><input ref="searchInputEl" v-model="query" type="search" :placeholder="`${localPath || sourceId ? '筛选当前文件夹' : '筛选全部来源'}：报告、baogao、ext: pdf、size:>1mb、dm:today`" title="支持：type: image/video/audio/document/archive/code；ext: pdf;docx；size: >10mb / 1mb..10mb / large；dm: today / 7d / 2026-11；file: / folder:；' 精确匹配；* 与 ? 通配；拼音全拼与首字母" aria-label="在当前文件夹内筛选文件名或路径，支持过滤语法与拼音" @keydown.esc.prevent="closeSearch"><button type="button" aria-label="关闭搜索" @click="closeSearch">×</button></label>
              <button type="button" class="bp-finder-tool" :class="{ active: sideCollapsed }" :data-tip="sideCollapsed ? '展开侧边栏' : '收起侧边栏'" :aria-label="sideCollapsed ? '展开侧边栏' : '收起侧边栏'" :aria-pressed="sideCollapsed" @click="toggleSidebar"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/><path :d="sideCollapsed ? 'm13 9 3 3-3 3' : 'm16 9-3 3 3 3'"/></svg></button>
              <button type="button" class="bp-finder-tool" :class="{ active: inspectorOpen && inspectorVisible }" data-tip="显示或隐藏详情" aria-label="显示或隐藏详情" :aria-pressed="inspectorOpen && inspectorVisible" :disabled="!canInspect" @click="toggleInspector"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/></svg></button>
            </div>
          </header>

          <div class="bp-finder-main" :class="{ 'has-inspector': inspectorVisible }">
            <section class="bp-finder-list" aria-label="项目文件">
              <p v-if="busy" class="bp-notice bp-finder-notice" role="status">{{ busy }}</p>
              <p v-else-if="directoryLoading && !rows.length" class="bp-notice bp-finder-notice" role="status">正在读取文件夹…</p>
              <p v-else-if="localLoading" class="bp-notice bp-finder-notice" role="status">正在读取本地文件夹…</p>
              <p v-else-if="currentSource?.state === 'offline'" class="bp-warning bp-finder-notice">当前位置离线，仍可查看索引。<button type="button" class="bm-btn bm-btn-ghost" :disabled="!!busy" @click="reconnect(currentSource)">重新连接</button></p>
              <p v-else-if="currentSource?.state === 'partial' && currentSource?.issue" class="bp-notice bp-finder-notice" role="status">{{ currentSource.issue }}</p>
              <p v-else-if="!sourceId && sources.some(item => item.state === 'offline')" class="bp-warning bp-finder-notice">有位置当前离线，仍可查看索引。</p>

              <div class="bp-finder-list-body" :class="{ 'is-external-drop': externalListDrop }" :style="{ zoom: String(assetZoom) }" @contextmenu.prevent="openBlankMenu" @click="onListBlankClick" @dragover="onExternalListDragOver" @dragleave="onExternalListDragLeave" @drop="onExternalListDrop">
                <div v-if="rows.length" ref="tableWrap" class="bp-finder-table-wrap" tabindex="0" role="region" :aria-label="locationTitle" @scroll.passive="onTableScroll" @pointerdown="onTablePointerDown" @dragstart.capture="onTableDragStart" @click.capture="onTableClickCapture">
                  <table class="bp-finder-table" :style="{ width: tableWidth ? `${tableWidth}px` : '100%' }">
                    <colgroup>
                      <col v-for="key in columnOrder" :key="key" :style="{ width: `${columnWidths[key]}px` }">
                      <col>
                    </colgroup>
                    <thead>
                      <tr>
                        <th v-for="key in columnOrder" :key="key" scope="col"
                            :class="[columnClass(key), { sorted: sortKeys.some(entry => entry.key === key), dragging: dragColumn === key, 'drag-before': dragColumnTarget.key === key && dragColumnTarget.side === 'before', 'drag-after': dragColumnTarget.key === key && dragColumnTarget.side === 'after', 'is-resizing': resizingCol === key }]"
                            :aria-sort="sortState(key)"
                            :draggable="key !== 'name'"
                            @dragstart="onColumnDragStart($event, key)"
                            @dragover="onColumnDragOver($event, key)"
                            @drop="onColumnDrop($event, key)"
                            @dragend="endColumnDrag">
                          <button type="button" class="bp-finder-sort" :title="`${key === 'name' ? '点击排序' : '点击排序；拖拽表头换列'}；Shift+点击追加次级排序（最多 3 列）；拖动右边缘调整列宽`" @click="toggleSort(key, $event)">{{ columnLabel(key) }} <span aria-hidden="true">{{ sortArrow(key) }}</span></button>
                          <span class="bp-finder-col-resizer" :class="{ active: resizingCol === key }" title="拖动调整列宽" @pointerdown="startColumnResize($event, key)" @click.stop></span>
                        </th>
                        <th class="bp-col-filler" aria-hidden="true"></th>
                      </tr>
                    </thead>
                    <TransitionGroup tag="tbody" name="bp-rows" :css="animateRows">
                      <tr v-for="row in displayedRows" :key="row.key"
                          :data-row-key="row.key"
                          :class="[{ selected: selectedKeys.has(row.key) }, row.type === 'folder' ? { 'bp-finder-folder-row': true, 'drop-target': !row.local && dropTargetKey === `f:${row.source?.id}:${row.path}` } : {}]"
                          :draggable="renamingKey !== row.key"
                          @dragstart="onRowDragStart($event, row)"
                          @dragend="endDrag"
                          @dragover="row.type === 'folder' && !row.local && row.source && onFolderDragOver($event, row.source, row.path)"
                          @dragleave="row.type === 'folder' && !row.local && row.source && onFolderDragLeave($event, `f:${row.source.id}:${row.path}`)"
                          @drop="row.type === 'folder' && !row.local && row.source && onFolderDrop($event, row.source, row.path)"
                          @click="onRowClick(row, $event)"
                          @dblclick="onRowDblClick(row, $event)"
                          @contextmenu.prevent.stop="row.local ? openLocalRowMenu($event, row) : (row.type === 'folder' ? openFolderMenu($event, row) : openFileMenu($event, row.file))">
                        <template v-if="row.type === 'folder'">
                          <td v-for="key in columnOrder" :key="key" :class="[columnClass(key), (key === 'size' || key === 'modified') ? 'bp-mono' : '']">
                            <template v-if="key === 'name'">
                              <input v-if="renamingKey === row.key" v-model="renameValue" class="bp-finder-rename-input" maxlength="255" draggable="false" :disabled="renameBusy" aria-label="重命名文件夹" @click.stop @dblclick.stop @dragstart.prevent.stop @keydown.enter.prevent="commitInlineRename" @keydown.esc.prevent="cancelInlineRename" @blur="commitInlineRename">
                              <button v-else type="button" class="bp-finder-name" :draggable="Boolean(row.local ? (row.localPath || row.path) : row.path)" :title="row.local ? (row.localPath || row.path) : row.source.path" @mouseenter="prefetchFolder(row)" @dragstart.stop="startRowDrag($event, row)" @click="onFolderNameClick(row, $event)"><span class="bp-finder-folder-icon" aria-hidden="true"><svg viewBox="0 0 16 16"><path d="M1.6 3.9c0-.7.6-1.3 1.3-1.3h2.9l1.5 1.7h5.4c.7 0 1.3.6 1.3 1.3v6.1c0 .7-.6 1.3-1.3 1.3H2.9c-.7 0-1.3-.6-1.3-1.3Z"/></svg></span><span>{{ row.name }}<AssetStateBadge v-if="!row.local" :state="row.source.state === 'offline' ? 'offline' : 'available'" /></span></button>
                            </template>
                            <template v-else>{{ folderCellValue(row, key) }}</template>
                          </td>
                          <td class="bp-col-filler" aria-hidden="true"></td>
                        </template>
                        <template v-else>
                          <td v-for="key in columnOrder" :key="key" :class="[columnClass(key), (key === 'size' || key === 'modified') ? 'bp-mono' : '']">
                            <template v-if="key === 'name'">
                              <input v-if="!row.local && renamingKey === row.key" v-model="renameValue" class="bp-finder-rename-input" maxlength="255" draggable="false" :disabled="renameBusy" aria-label="重命名文件" @click.stop @dblclick.stop @dragstart.prevent.stop @keydown.enter.prevent="commitInlineRename" @keydown.esc.prevent="cancelInlineRename" @blur="commitInlineRename">
                              <button v-else type="button" class="bp-finder-name" draggable="true" :title="row.local ? row.file.path : `${row.file.path} · 双击在工作台打开`" :aria-current="selectedId === row.file.id ? 'true' : undefined" @dragstart.stop="startRowDrag($event, row)" @click="onFileNameClick(row, $event)"><img v-if="iconFor(row.file)" class="bp-file-icon" :src="iconFor(row.file)" alt="" /><span v-else class="bp-file-glyph" :style="fileGlyph(row.file).style" aria-hidden="true">{{ fileGlyph(row.file).label }}</span><span>{{ row.file.name }}<AssetStateBadge v-if="!row.local" :state="row.file.state" /></span></button>
                            </template>
                            <template v-else>{{ fileCellValue(row.file, key) }}</template>
                          </td>
                          <td class="bp-col-filler" aria-hidden="true"></td>
                        </template>
                      </tr>
                    </TransitionGroup>
                  </table>
                  <span v-if="marqueeRect" class="bp-finder-marquee" :style="{ left: `${marqueeRect.left}px`, top: `${marqueeRect.top}px`, width: `${marqueeRect.width}px`, height: `${marqueeRect.height}px` }" aria-hidden="true"></span>
                </div>
                <div v-else class="bp-empty bp-finder-empty"><span class="bp-empty-icon" aria-hidden="true">▤</span><h3>{{ localPath ? (filtering ? '没有匹配的文件' : '此文件夹为空') : (!sources.length ? '先挂接一个位置' : filtering ? '没有匹配的文件' : '此文件夹暂无文件') }}</h3><p v-if="filtering">筛选只作用于当前文件夹内的文件，不含子文件夹；支持 ext:、size:、dm:、type: 过滤与拼音搜索（如 baogao），清除关键词即可查看全部。</p><button v-if="filtering" type="button" class="bm-btn bm-btn-ghost" @click="query = ''">清除筛选</button><button v-else-if="!sources.length && !localPath" type="button" class="bm-btn bm-btn-primary" @click="linkSource('directory')">＋ 添加目录</button></div>
              </div>
              <div v-if="searchTruncated" class="bp-finder-limit" role="status"><span>匹配项超过 {{ directory.candidateLimit || totalRowCount }} 条，只列出前 {{ directory.candidateLimit || totalRowCount }} 条（按最近修改顺序）；输入更具体的关键词可缩小范围。</span></div>
              <div v-else-if="limited" class="bp-finder-limit" role="status"><span>为避免长列表卡顿，当前只显示前 {{ visibleLimit }} 项。</span><button type="button" class="bm-btn bm-btn-ghost" @click="showMoreRows">再显示 {{ PROGRESSIVE_LIMIT }} 项</button><button type="button" class="bm-btn bm-btn-ghost" @click="showAllRows">显示全部</button></div>
              <div v-else-if="totalRowCount > PROGRESSIVE_LIMIT" class="bp-finder-limit"><span>已显示全部文件。</span><button type="button" class="bm-btn bm-btn-ghost" @click="collapseRows">收起为前 {{ PROGRESSIVE_LIMIT }} 项</button></div>
              <footer class="bp-finder-status bp-finder-addressbar" role="navigation" aria-label="当前路径">
                <span class="bp-finder-address-home" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M4 7h16v12H4zM4 7l3-3h5l2 3"/></svg></span>
                <div class="bp-finder-address-path" @contextmenu.prevent.stop="openCrumbMenu">
                  <template v-for="(crumb, index) in breadcrumbs" :key="`${crumb.localPath || ''}:${crumb.sourceId}:${crumb.path}`">
                    <span v-if="index" class="bp-finder-address-sep" aria-hidden="true">›</span>
                    <button v-if="index < breadcrumbs.length - 1" type="button" class="bp-finder-address-seg" :data-crumb-index="index" :class="{ 'drop-target': !crumb.localPath && dropTargetKey === `f:${crumb.sourceId}:${crumb.path}` }" :title="`跳转到 ${crumb.name}`" @click="goCrumb(crumb)" @dragover="!crumb.localPath && crumb.sourceId !== null && onFolderDragOver($event, { id: crumb.sourceId, kind: 'directory', state: 'available' }, crumb.path)" @dragleave="!crumb.localPath && onFolderDragLeave($event, `f:${crumb.sourceId}:${crumb.path}`)" @drop.stop="!crumb.localPath && crumb.sourceId !== null && onBreadcrumbDrop($event, crumb)">{{ crumb.name }}</button>
                    <span v-else class="bp-finder-address-seg is-current" aria-current="location">{{ crumb.name }}</span>
                  </template>
                </div>
                <div class="bp-finder-status-side">
                  <span v-if="selectedKeys.size > 1">已选择 {{ selectedKeys.size }} 项</span>
                  <span v-if="query">{{ displayedRows.length }} / {{ totalRowCount }} 项</span>
                  <span v-else>{{ totalRowCount }} 项</span>
                  <button type="button" class="bp-finder-zoom" title="⌘/Ctrl + + / − / 0 或 Ctrl+滚轮缩放视图，点击重置为 100%" @click="resetAssetZoom">{{ Math.round(assetZoom * 100) }}%</button>
                </div>
              </footer>
            </section>

            <aside v-if="inspectorVisible" class="bp-finder-inspector" aria-labelledby="inspector-title">
              <header class="bp-finder-inspector-head"><div><p class="bp-eyebrow">{{ inspectedFolder ? '文件夹' : '原件' }}</p><h2 id="inspector-title">{{ inspectedFolder ? '文件夹详情' : '文件详情' }}</h2></div><button type="button" class="bp-finder-tool" title="关闭详情" aria-label="关闭详情" @click="toggleInspector">×</button></header>
              <div v-if="inspectedFolder && folderSummary" class="bp-inspector-body">
                <div class="bp-inspector-file"><span class="bp-finder-folder-icon bp-finder-folder-icon-lg" aria-hidden="true"><svg viewBox="0 0 16 16"><path d="M1.6 3.9c0-.7.6-1.3 1.3-1.3h2.9l1.5 1.7h5.4c.7 0 1.3.6 1.3 1.3v6.1c0 .7-.6 1.3-1.3 1.3H2.9c-.7 0-1.3-.6-1.3-1.3Z"/></svg></span><div><h3>{{ inspectedFolder.path ? inspectedFolder.name : (inspectedFolder.source?.name || inspectedFolder.name) }}</h3><p class="bp-muted">文件夹 · {{ folderSummary.direct }} 个直接子项</p></div></div>
                <dl>
                  <div><dt>来源</dt><dd>{{ inspectedFolder.source.name }}</dd></div>
                  <div><dt>原件路径</dt><dd><code>{{ inspectedFolder.source.path }}{{ inspectedFolder.path ? `/${inspectedFolder.path}` : '' }}</code></dd></div>
                  <div><dt>内容统计</dt><dd>{{ folderSummary.files }} 个文件 · {{ folderSummary.folders }} 个文件夹</dd></div>
                  <div><dt>文件总大小</dt><dd class="bp-mono">{{ fileSize(folderSummary.bytes) }}</dd></div>
                  <div v-if="inspectedFolder.modified_at"><dt>修改时间</dt><dd class="bp-mono">{{ dateTime(inspectedFolder.modified_at) }}</dd></div>
                  <div><dt>上次检查来源</dt><dd class="bp-mono">{{ dateTime(inspectedFolder.source.checked_at) }}</dd></div>
                </dl>
                <div class="bp-file-actions">
                  <button type="button" class="bm-btn bm-btn-primary" :disabled="!!busy" @click="navigate(inspectedFolder.source.id, inspectedFolder.path)">打开文件夹</button>
                  <button type="button" class="bm-btn bm-btn-ghost" :disabled="!!busy" @click="openInNewTab(inspectedFolder.source.id, inspectedFolder.path)">在新标签页打开</button>
                  <button type="button" class="bm-btn bm-btn-ghost" :disabled="!!busy" @click="revealTarget({ type: 'folder', node: inspectedFolder })">Finder 定位</button>
                </div>
              </div>
              <div v-else-if="inspectedFile && inspectedSource" class="bp-inspector-body">
                <div class="bp-inspector-file"><img v-if="iconFor(inspectedFile)" class="bp-file-icon bp-file-icon-lg" :src="iconFor(inspectedFile)" alt="" /><span v-else class="bp-file-glyph bp-file-glyph-lg" :style="fileGlyph(inspectedFile).style" aria-hidden="true">{{ fileGlyph(inspectedFile).label }}</span><div><h3>{{ inspectedFile.name }}</h3><p class="bp-muted">{{ FILE_KINDS[inspectedFile.kind] }} · {{ fileSize(inspectedFile.size) }}</p></div></div>
                <p v-if="inspectedFile.state === 'online'" class="bp-warning bp-online-note">在线，尚未下载；打开时会从云端取回。</p>
                <p v-else-if="inspectedFile.state === 'offline' || inspectedFile.state === 'missing'" class="bp-warning">{{ FILE_STATES[inspectedFile.state] }}。仍保留原件路径。</p>
                <dl><div><dt>来源</dt><dd>{{ inspectedSource.name }}</dd></div><div><dt>原件路径</dt><dd><code>{{ inspectedPath }}</code></dd></div><div><dt>修改时间</dt><dd class="bp-mono">{{ dateTime(inspectedFile.modified_at) }}</dd></div><div><dt>上次检查来源</dt><dd class="bp-mono">{{ dateTime(inspectedSource.checked_at) }}</dd></div></dl>
                <div v-if="inspectedFile.state === 'available' || inspectedFile.state === 'unknown' || inspectedFile.state === 'online'" class="bp-file-actions"><button type="button" class="bm-btn bm-btn-primary" :disabled="!!busy" @click="openInWorkbench(inspectedFile)">在工作台打开</button><button v-if="/\.pdf$/i.test(inspectedFile.name)" type="button" class="bm-btn bm-btn-ghost" title="编辑 PDF：标注、页面整理、导出、OCR" :disabled="!!busy" @click="openPdfTools">编辑</button><button type="button" class="bm-btn bm-btn-ghost" :disabled="!!busy" @click="openInspected('open')">打开原件</button><button type="button" class="bm-btn bm-btn-ghost" :disabled="!!busy" @click="openInspected('preview')">快速预览</button><button type="button" class="bm-btn bm-btn-ghost" :disabled="!!busy" @click="openInspected('reveal')">Finder 定位</button></div>
                <button v-else-if="inspectedFile.state === 'offline'" type="button" class="bm-btn bm-btn-ghost" :disabled="!!busy" @click="reconnect(inspectedSource)">重新连接来源</button>
              </div>
            </aside>
          </div>
        </div>
      </section>
    </template>
    <div v-else class="bp-panel bp-empty" role="status">{{ error || busy || '未找到该项目' }}</div>
  </div>

  <PdfToolsDialog v-if="pdfTarget" ref="pdfTools" :project-id="projectId" :file-ref="{ type: 'asset', assetId: pdfTarget.id }" :name="pdfTarget.name" @saved="onPdfSaved" />

  <div v-if="contextMenu.visible" class="bp-finder-context-menu bp-cmenu" :style="{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }" role="menu" @click.stop @contextmenu.prevent @keydown="onMenuKeydown">
    <template v-for="(item, index) in contextMenuItems" :key="`${item.action || 'sep'}-${index}`">
      <div v-if="item.separator" class="bp-finder-menu-divider" role="separator"></div>
      <div v-else-if="item.caption" class="bp-finder-menu-caption">{{ item.caption }}</div>
      <button v-else type="button" class="bp-finder-menu-item" :class="{ danger: item.danger }" role="menuitem" :disabled="item.disabled" @click="runContextAction(item.action, $event)">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path :d="item.icon"/></svg><span>{{ item.label }}</span><kbd v-if="item.shortcut">{{ item.shortcut }}</kbd>
      </button>
    </template>
  </div>

  <div v-if="shareMenu.visible" class="bp-finder-context-menu bp-finder-share-menu bp-cmenu" :style="{ left: `${shareMenu.x}px`, top: `${shareMenu.y}px` }" role="menu" @click.stop @contextmenu.prevent>
    <div class="bp-finder-menu-caption">共享{{ shareMenu.paths.length > 1 ? ` · ${shareMenu.paths.length} 项` : '' }}</div>
    <p v-if="shareMenu.loading" class="bp-share-hint">正在查找共享方式…</p>
    <p v-else-if="shareMenu.error" class="bp-share-hint">{{ shareMenu.error }}</p>
    <p v-else-if="!shareMenu.services.length" class="bp-share-hint">没有可用的共享方式</p>
    <button v-for="service in shareMenu.services" :key="service.name" type="button" class="bp-finder-menu-item" role="menuitem" @click="runShareService(service)">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path :d="MENU_PATHS.share"/></svg><span>{{ service.title }}</span>
    </button>
  </div>

  <div v-if="feedback" class="bp-finder-toast" role="status">{{ feedback }}</div>

</template>
