<script setup>
import { computed, inject, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import WorkbenchPane from '../components/workbench/WorkbenchPane.vue'
import BrowserPane from '../components/workbench/BrowserPane.vue'
import BrowserSettingsDialog from '../components/workbench/BrowserSettingsDialog.vue'
import PdfToolsDialog from '../components/pdf/PdfToolsDialog.vue'
import BookmarkMenuItem from '../components/workbench/BookmarkMenuItem.vue'
import { dateTime, errorMessage, fileSize } from '../stores/project-store'
import { MAX_WORKBENCH_FILES, useWorkbenchStore } from '../stores/workbench-store'
import { useThemeStore } from '../stores/theme-store'
import { normalizeWebUrl } from '../utils/web-tab.mjs'
import { QUOTE_CHAT_EVENT, buildQuoteMessage } from '../utils/quote-to-chat.mjs'
import { createFloatingTabDrag } from '../utils/tab-drag.mjs'
import { requestAssetFocus } from '../utils/asset-focus.mjs'
import { modalBlocksNative } from '../utils/native-webview.mjs'
import { assetTypeLabel, parentAssetPath } from '../utils/asset-browser.mjs'
import { filterAssetRows, parseAssetQuery, sortRows as sortPickerRows } from '../../electron/shared/asset-query.mjs'
import { fileGlyph } from '../utils/file-glyph.mjs'
import { isTexRef, openInLatex } from '../utils/latex-file.mjs'

const props = defineProps({ projectId: { type: Number, required: true }, visible: { type: Boolean, default: true }, paneKey: { type: String, default: 'main' } })
const workbenchRoot = ref(null)
const autoChrome = computed(() => props.paneKey === 'clone')
const chromeRevealed = ref(false)
let chromeHideTimer = null
const router = useRouter()
const store = useWorkbenchStore()
const parallelView = inject('projectParallelView', null)
const { menuOpen: themeMenuOpen } = useThemeStore()
const notice = ref('')
const moreOpen = ref(false)
const bookmarksOpen = ref(false)
const openBarFolder = ref(null)
const barFolderArmed = ref(false)
const barFolderPos = ref({ x: 0, y: 0 })
let barFolderCloseTimer = null
const barScrollEl = ref(null)
const barOverflow = ref(false)
const barOverflowOpen = ref(false)
const hiddenBarFolderIds = ref(new Set())
const hiddenBarBookmarkKeys = ref(new Set())
let barResizeObserver = null
const addressMenu = ref({ visible: false, x: 0, y: 0 })
const tabMenu = ref({ visible: false, x: 0, y: 0, file: null })
const bookmarkMenu = ref({ visible: false, x: 0, y: 0, file: null, chrome: null })
const bookmarkEditingKey = ref('')
const bookmarkEditDraft = ref('')
const barMenu = ref({ visible: false, x: 0, y: 0 })
const folderMenu = ref({ visible: false, x: 0, y: 0, folder: null })
const folderEditingId = ref('')
const folderEditDraft = ref('')
const barDrag = ref(null)
const barDropTarget = ref('')
const barDropSide = ref('')
const dragOverFolder = ref(null)
const popTreeOpen = ref(new Set())
const overflowTreeOpen = ref(new Set())
const barOverflowPos = ref({ x: 0, y: 0 })
const reloadTokens = ref({})
const pdfTools = ref(null)
const resolvedPath = ref('')
const pathToken = ref(0)
const PICKER_LIMIT = 400
const picker = ref(null)
const pickerSearch = ref('')
const pickerLoading = ref(false)
const pickerError = ref('')
const pickerNotice = ref('')
const pickerSources = ref([])
const pickerLiterature = ref([])
const pickerSection = ref('assets')
const pickerSourceId = ref(null)
const pickerPath = ref('')
const pickerRows = ref([])
const pickerTotal = ref(0)
const pickerSelectedKey = ref('')
const pickerSort = ref({ key: 'name', direction: 'asc' })
const pickerIcons = ref({})
const pickerAppliedQuery = ref('')
const pickerWrap = ref(null)
let pickerRequest = 0
let pickerSearchTimer = null
let pickerIconToken = 0
const tablistEl = ref(null)
let tabDrag = null
const webStates = ref({})
const addressDraft = ref('')
const addressInput = ref(null)
const addressActiveIndex = ref(-1)
const addressDropOpen = ref(false)
const historyDialog = ref(null)
const historyOpen = ref(false)
const settingsDialog = ref(null)
const settingsOpen = ref(false)
const browserSettings = ref(null)
const chromeState = ref({ profile: '', bookmarks: [], tree: [], settingsManaged: false, importedAt: 0, syncedAt: 0 })
const savingLiterature = ref(false)
const savePopover = ref({ open: false, loading: false, error: '', meta: null, hasPdf: false, collections: [], collectionId: '', attachPdf: true, saving: false, key: '', mode: 'web', ref: null })
const toast = ref('')
function clearChromeHideTimer() {
  if (chromeHideTimer) { clearTimeout(chromeHideTimer); chromeHideTimer = null }
}
function hideChrome() {
  if (!autoChrome.value) return
  clearChromeHideTimer()
  chromeRevealed.value = false
  bookmarksOpen.value = false
  savePopover.value = { ...savePopover.value, open: false }
  moreOpen.value = false
  addressMenu.value.visible = false
}
function revealChrome() {
  if (!autoChrome.value) return
  clearChromeHideTimer()
  chromeRevealed.value = true
}
function onRevealWorkbenchChrome(event) {
  if (!autoChrome.value || !props.visible) return
  const paneKey = event?.detail?.paneKey
  if (paneKey && paneKey !== props.paneKey) return
  revealChrome()
}
function cancelHideChrome() {
  if (!autoChrome.value) return
  clearChromeHideTimer()
}
function scheduleHideChrome() {
  if (!autoChrome.value) return
  clearChromeHideTimer()
  chromeHideTimer = setTimeout(() => {
    chromeHideTimer = null
    const head = workbenchRoot.value?.querySelector('.wb-chrome-head')
    if (head && document.activeElement instanceof Element && head.contains(document.activeElement)) return
    chromeRevealed.value = false
    bookmarksOpen.value = false
    savePopover.value = { ...savePopover.value, open: false }
    moreOpen.value = false
    addressMenu.value.visible = false
  }, 1500)
}
let unsubscribeBrowserState = null
let unsubscribeBrowserNotice = null
let unsubscribeBrowserAction = null
let unsubscribeBrowserQuote = null
let unsubscribeChromeState = null
let unsubscribeWorkbenchDb = null
let bookmarksRefreshTimer = null
let addressMenuTarget = null
let copyNoticeTimer = null
let toastTimer = null

const paneScope = computed(() => props.paneKey === 'clone' ? 'clone' : 'main')
if (paneScope.value === 'clone') store.ensureClone(props.projectId)
const state = computed(() => store.viewState(props.projectId, paneScope.value))
const dropActive = ref(false)
const WORKBENCH_DROP_MIME = 'application/x-bong-workbench-file'
const files = computed(() => state.value.files)
const bookmarks = computed(() => state.value.bookmarks)
const activeFile = computed(() => files.value.find(file => file.key === state.value.active) || null)
const activeBookmarked = computed(() => Boolean(activeFile.value && bookmarks.value.some(file => file.key === activeFile.value.key)))
const addressDropVisible = computed(() => addressDropOpen.value && Boolean(activeFile.value) && ['blank', 'web'].includes(activeFile.value.type) && addressSuggestions.value.length > 0)
const browserPaused = computed(() => modalBlocksNative.value || settingsOpen.value || themeMenuOpen.value || addressMenu.value.visible || addressDropVisible.value || bookmarksOpen.value || moreOpen.value || savePopover.value.open)
const activeWebState = computed(() => activeFile.value?.type === 'web' ? (webStates.value[activeFile.value.key] || {}) : null)
const activePdfFile = computed(() => {
  const file = activeFile.value
  if (!file || !['asset', 'local'].includes(file.type)) return null
  return /\.pdf$/i.test(file.name || file.path || '') ? file : null
})
const canSaveToLiterature = computed(() => activeFile.value?.type === 'web' || Boolean(activePdfFile.value))
const passwordPrompt = ref(null)
const passwordMenuOpen = ref(false)
const passwordAccounts = ref({ origin: '', items: [], neverSave: false })
const passwordBusy = ref(false)
let passwordMuteUntil = 0
let unsubscribePasswordEvent = null
const visiblePasswordPrompt = computed(() => {
  const prompt = passwordPrompt.value
  if (!prompt || Number(prompt.projectId) !== Number(props.projectId)) return null
  return activeFile.value?.type === 'web' && activeFile.value?.key === prompt.key ? prompt : null
})

async function loadPasswordAccounts() {
  if (activeFile.value?.type !== 'web') { passwordAccounts.value = { origin: '', items: [], neverSave: false }; return }
  const currentKey = activeFile.value.key
  const url = activeWebState.value?.url || activeFile.value.url || ''
  try {
    const list = await window.electronAPI.browser.passwords.accounts({ url })
    if (activeFile.value?.key === currentKey) passwordAccounts.value = list || { origin: '', items: [], neverSave: false }
  } catch { /* ignore */ }
}

function closePasswordPanel(manual = false) {
  passwordMenuOpen.value = false
  if (manual) passwordMuteUntil = Date.now() + 4000
}

async function openPasswordPanel() {
  if (activeFile.value?.type !== 'web') return
  passwordMenuOpen.value = true
  await loadPasswordAccounts()
}

async function togglePasswordPanel() {
  if (passwordMenuOpen.value) { closePasswordPanel(true); return }
  addressDropOpen.value = false
  moreOpen.value = false
  await openPasswordPanel()
}

async function fillPasswordAccount(id) {
  const file = activeFile.value
  if (!file || passwordBusy.value) return
  passwordBusy.value = true
  try {
    const res = await window.electronAPI.browser.passwords.fill({ projectId: props.projectId, key: file.key, id })
    if (res?.ok) {
      closePasswordPanel(true)
      showToast('已填充账号密码，请确认后登录')
    } else if (res?.reason === 'unlock-cancelled') {
      showToast('Touch ID 验证已取消，未填充密码')
    } else if (res?.reason === 'origin-mismatch') {
      closePasswordPanel(true)
      showToast('页面已跳转到其它网站，未填充密码')
    } else {
      showToast('未能填充密码，请确认标签页仍打开')
    }
  } catch (failure) {
    showToast(cleanError(failure))
  } finally {
    passwordBusy.value = false
  }
}

async function resolvePasswordPrompt(action) {
  const current = passwordPrompt.value
  if (!current) return
  passwordPrompt.value = null
  try {
    const res = await window.electronAPI.browser.passwords.resolvePrompt({ token: current.token, action })
    if (action === 'save') {
      if (res?.ok) {
        showToast(current.kind === 'update' ? '已更新保存的密码' : '已保存密码')
        await loadPasswordAccounts()
      } else showToast('保存提示已过期，请重新提交一次登录')
    } else if (action === 'never') {
      showToast('此网站将不会再提示保存密码')
      await loadPasswordAccounts()
    }
  } catch (failure) { showToast(cleanError(failure)) }
}

function openPasswordSettings() {
  closePasswordPanel(true)
  openSettings('passwords')
}

function onPasswordEvent(payload) {
  if (!payload || !window.electronAPI?.browser?.passwords) return
  if (payload.type === 'prompt' && payload.prompt) {
    passwordPrompt.value = { ...payload.prompt, projectId: payload.projectId, key: payload.key }
    if (Number(payload.projectId) === Number(props.projectId) && activeFile.value?.key === payload.key) closePasswordPanel(true)
    return
  }
  if (payload.type === 'suggest') {
    if (Number(payload.projectId) !== Number(props.projectId)) return
    if (activeFile.value?.key !== payload.key || !props.visible || browserPaused.value) return
    if (Date.now() < passwordMuteUntil || visiblePasswordPrompt.value) return
    openPasswordPanel()
  }
}

watch([() => activeFile.value?.key, () => activeFile.value?.type, () => activeWebState.value?.url], () => {
  if (passwordMenuOpen.value) closePasswordPanel(false)
  loadPasswordAccounts()
}, { immediate: true })
function literaturePdfRef(file) {
  if (!file) return null
  if (file.type === 'asset') return { type: 'asset', assetId: file.assetId }
  return { type: 'local', path: file.path }
}
const displayPath = computed(() => {
  if (!activeFile.value) return '从资产或文献打开文件'
  if (activeFile.value.type === 'blank') return '新标签页 · 打开文件或网页'
  if (activeFile.value.type === 'web') return activeFile.value.url
  return resolvedPath.value || activeFile.value.path || activeFile.value.name || '工作台'
})
const canBack = computed(() => activeFile.value?.type === 'web' ? Boolean(activeWebState.value?.canBack) : state.value.cursor > 0)
const canForward = computed(() => activeFile.value?.type === 'web' ? Boolean(activeWebState.value?.canForward) : state.value.cursor < state.value.history.length - 1)
const webHistory = computed(() => state.value.webHistory || [])
const chromeBookmarks = computed(() => chromeState.value.bookmarks || [])
const chromeTree = computed(() => Array.isArray(chromeState.value.tree) ? chromeState.value.tree : [])
const bookmarkTotal = computed(() => bookmarks.value.length)
const bookmarkFolders = computed(() => state.value.bookmarkFolders || [])
const validFolderIds = computed(() => new Set(bookmarkFolders.value.map(folder => folder.id)))
function localFolderOf(file) {
  return validFolderIds.value.has(file?.folderId) ? file.folderId : ''
}
function folderParentOf(folder) {
  const parent = folder?.parentId || ''
  return validFolderIds.value.has(parent) && parent !== folder?.id ? parent : ''
}
function foldersUnder(parentId) {
  const target = parentId || ''
  return bookmarkFolders.value.filter(folder => folderParentOf(folder) === target)
}
function bookmarksInFolder(folderId) {
  const target = folderId || ''
  return bookmarks.value.filter(file => localFolderOf(file) === target)
}
const rootLocalBookmarks = computed(() => bookmarksInFolder(''))
const rootBarFolders = computed(() => foldersUnder(''))
function folderHasContents(folderId) {
  return foldersUnder(folderId).length > 0 || bookmarksInFolder(folderId).length > 0
}
function flatTreeRows(parentId, expanded, only = null) {
  const rows = []
  const depthLimit = 24
  const walk = (containerId, depth, filter) => {
    if (depth > depthLimit) return
    for (const folder of foldersUnder(containerId)) {
      if (filter && !filter.folders.has(folder.id)) continue
      const expandedNow = expanded.has(folder.id)
      rows.push({ id: `f:${folder.id}`, type: 'folder', folder, depth, expanded: expandedNow, hasChildren: folderHasContents(folder.id) })
      if (expandedNow) walk(folder.id, depth + 1, null)
    }
    for (const file of bookmarksInFolder(containerId)) {
      if (filter && !filter.bookmarks.has(file.key)) continue
      rows.push({ id: `b:${file.key}`, type: 'bookmark', file, depth, container: localFolderOf(file) })
    }
  }
  walk(parentId || '', 0, only)
  return rows
}
const popTreeRows = computed(() => (openBarFolder.value ? flatTreeRows(openBarFolder.value, popTreeOpen.value) : []))
// 向右展开只列书签栏放不下的根级项目（Chrome 逻辑），已显示在栏上的不重复出现。
const overflowTreeRows = computed(() => flatTreeRows('', overflowTreeOpen.value, { folders: hiddenBarFolderIds.value, bookmarks: hiddenBarBookmarkKeys.value }))
function isLocalDragging(file) {
  return Boolean(barDrag.value && barDrag.value.kind === 'bookmark' && barDrag.value.key === file?.key)
}
function isFolderDragging(folder) {
  return Boolean(barDrag.value && barDrag.value.kind === 'folder' && barDrag.value.id === folder?.id)
}
function dropIndicator(key) {
  if (!barDropTarget.value || barDropTarget.value !== key) return ''
  return barDropSide.value === 'after' ? 'is-drop-after' : 'is-drop-before'
}
function intoIndicator(key) {
  return barDropTarget.value === `into:${key}` ? 'is-into' : ''
}
// 只有用户在「浏览器设置 → 收藏夹与导入」里手动导入 / 同步时才并入当前项目书签栏，绝不自动导入。
function importChromeBookmarksIntoLocal(items = []) {
  const source = Array.isArray(items) ? items : []
  if (!source.length) return
  const imported = store.importChromeBookmarks(props.projectId, source)
  if (imported) showToast(`已导入 ${imported} 个 Chrome 书签`)
}
function onChromeImported(payload) {
  importChromeBookmarksIntoLocal(payload?.bookmarks)
}
function faviconTint(text) {
  const value = String(text || '')
  let hash = 0
  for (let i = 0; i < value.length; i++) hash = (hash * 31 + value.charCodeAt(i)) >>> 0
  const hue = [212, 4, 142, 262, 24, 188, 332, 96][hash % 8]
  return { background: `hsl(${hue} 58% 52%)` }
}
function localBookmarkFavicon(file) {
  return file?.type === 'web' ? faviconTint(hostOf(file.url) || file.name) : { background: 'var(--bm-text-muted)' }
}
function localBookmarkLetter(file) {
  if (file?.type === 'web') return (hostOf(file.url) || file.name || '?').slice(0, 1).toUpperCase()
  return (file?.name || '?').slice(0, 1).toUpperCase()
}
function clearBarFolderClose() {
  if (barFolderCloseTimer) { clearTimeout(barFolderCloseTimer); barFolderCloseTimer = null }
}
function scheduleBarFolderClose() {
  clearBarFolderClose()
  barFolderCloseTimer = setTimeout(() => { barFolderCloseTimer = null; closeBarFolder() }, 160)
}
function localFolderKey(folderId) {
  return `local:${folderId}`
}
function folderAnchor(folderId) {
  const el = barScrollEl.value?.querySelector(`[data-bar-folder="${folderId}"]`)
  if (el) return el.getBoundingClientRect()
  return null
}
function openBarFolderAt(folderId, rect) {
  if (rect) barFolderPos.value = { x: Math.max(6, Math.min(rect.left, window.innerWidth - 330)), y: Math.round(rect.bottom + 4) }
  if (openBarFolder.value !== folderId) popTreeOpen.value = new Set()
  openBarFolder.value = folderId
}
function setBarFolder(folderId, event) {
  const el = event?.currentTarget instanceof Element ? event.currentTarget : null
  openBarFolderAt(folderId, el ? el.getBoundingClientRect() : folderAnchor(folderId))
}
function hoverBarFolderKey(folderId, event) {
  if (!barFolderArmed.value) return
  clearBarFolderClose()
  setBarFolder(folderId, event)
}
function toggleBarFolderKey(folderId, event) {
  clearBarFolderClose()
  if (openBarFolder.value === folderId) {
    openBarFolder.value = null
    barFolderArmed.value = false
    return
  }
  barFolderArmed.value = true
  setBarFolder(folderId, event)
}
function closeBarFolder() {
  clearBarFolderClose()
  barFolderArmed.value = false
  if (!openBarFolder.value) return
  openBarFolder.value = null
}
function onBarPointerLeave() {
  if (!openBarFolder.value || barDrag.value) return
  scheduleBarFolderClose()
}
function onBarFolderMenuEnter() {
  clearBarFolderClose()
}
function onBarFolderMenuLeave() {
  if (barDrag.value) return
  scheduleBarFolderClose()
}
function treeSet(target) {
  return target === 'overflow' ? overflowTreeOpen : popTreeOpen
}
function toggleTreeFolder(target, folderId) {
  const ref = treeSet(target)
  const next = new Set(ref.value)
  if (next.has(folderId)) next.delete(folderId)
  else next.add(folderId)
  ref.value = next
}
function expandTreeFolder(target, folderId) {
  const ref = treeSet(target)
  if (ref.value.has(folderId)) return
  const next = new Set(ref.value)
  next.add(folderId)
  ref.value = next
}
function openFromBarMenu(item) {
  closeBarFolder()
  if (item) openChromeBookmark(item)
}
function sameSet(left, right) {
  if (left.size !== right.size) return false
  for (const value of left) if (!right.has(value)) return false
  return true
}
function updateBarOverflow() {
  const el = barScrollEl.value
  if (!el) { barOverflow.value = false; return }
  const limit = el.getBoundingClientRect().right
  const folders = new Set()
  const bookmarks = new Set()
  let clipped = false
  for (const child of el.children) {
    const folderId = child instanceof HTMLElement ? child.dataset.barFolder : ''
    const bookmarkKey = child instanceof HTMLElement ? child.dataset.barBookmark : ''
    if (!folderId && !bookmarkKey) continue
    if (child.getBoundingClientRect().right <= limit + 1) continue
    clipped = true
    if (folderId) folders.add(folderId)
    else bookmarks.add(bookmarkKey)
  }
  barOverflow.value = clipped
  if (!sameSet(hiddenBarFolderIds.value, folders)) hiddenBarFolderIds.value = folders
  if (!sameSet(hiddenBarBookmarkKeys.value, bookmarks)) hiddenBarBookmarkKeys.value = bookmarks
}
function observeBarScroll() {
  barResizeObserver?.disconnect()
  barResizeObserver = null
  const el = barScrollEl.value
  if (!el) { barOverflow.value = false; return }
  barResizeObserver = new ResizeObserver(updateBarOverflow)
  barResizeObserver.observe(el)
  updateBarOverflow()
}
function openLocalFromOverflow(file) {
  barOverflowOpen.value = false
  if (file) openBookmark(file)
}
function openFromLocalFolder(file) {
  closeBarFolder()
  if (file) openBookmark(file)
}
function toggleBarOverflow(event) {
  if (barOverflowOpen.value) { barOverflowOpen.value = false; return }
  const el = event?.currentTarget instanceof Element ? event.currentTarget : null
  const rect = el ? el.getBoundingClientRect() : null
  if (rect) barOverflowPos.value = { x: Math.max(6, Math.min(rect.left, window.innerWidth - 330)), y: Math.round(rect.bottom + 4) }
  overflowTreeOpen.value = new Set()
  barOverflowOpen.value = true
}
const searchEngineName = computed(() => (browserSettings.value?.engines || []).find(item => item.id === browserSettings.value?.searchEngine)?.name || 'Google')
const searchPlaceholder = computed(() => `搜索 ${searchEngineName.value} 或输入网址`)
const homepage = computed(() => browserSettings.value?.homepage || '')
const addressInputId = computed(() => `wb-address-input-${props.projectId}`)
function suggestionTitle(entry) {
  const raw = String(entry.title || entry.name || '').trim()
  if (raw && !/^https?:\/\//i.test(raw) && !/%[0-9a-f]{2}/i.test(raw) && raw.length <= 120) return raw
  try { return new URL(entry.url).hostname.replace(/^www\./, '') } catch { return '网页' }
}
function isUsefulSuggestion(entry, needle) {
  const url = String(entry.url || '')
  if (!url || url.length > 300) return false
  if (/^(?:https?:\/\/)?(?:accounts|consent)\.google\.com|\/sorry\/index|\/signin(?:\/|\?|$)/i.test(url)) return false
  if (/google\.[^/]+\/search\?/i.test(url) || /bing\.com\/search\?/i.test(url)) return false
  if (url.length > 100 && /%[0-9a-f]{2}/i.test(url)) return false
  return !needle || `${suggestionTitle(entry)} ${url}`.toLocaleLowerCase().includes(needle)
}
const addressSuggestions = computed(() => {
  const needle = addressDraft.value.trim().toLocaleLowerCase()
  const seen = new Set()
  return [...bookmarks.value.filter(file => file.type === 'web'), ...webHistory.value, ...chromeBookmarks.value.map(item => ({ url: item.url, title: item.name }))].flatMap(entry => {
    const url = String(entry.url || '')
    if (!isUsefulSuggestion(entry, needle) || seen.has(url)) return []
    seen.add(url)
    return [{ url, title: suggestionTitle(entry), display: url.replace(/^https?:\/\//i, '').replace(/\/$/, '') }]
  }).slice(0, 8)
})

function pickerLiteratureRow(item) {
  const key = `lit:${item.id}:${item.attachment_id || 0}`
  const modifiedAt = Number(item.attachment_updated_at || item.updated_at || item.created_at) || 0
  return {
    key,
    type: 'file',
    name: item.attachment_name,
    literature: item,
    file: { id: key, name: item.attachment_name, kind: 'paper', size: null, modified_at: modifiedAt, state: 'available', path: item.title || item.attachment_path || '' }
  }
}
const pickerLiteratureRows = computed(() => {
  const query = pickerSearch.value.trim()
  const parsed = parseAssetQuery(query)
  const all = pickerLiterature.value.map(pickerLiteratureRow)
  const filtered = parsed.empty ? all : filterAssetRows(all, parsed, { includePath: true })
  return sortPickerRows(filtered, { sortKeys: [pickerSort.value], foldersFirst: false, labelOf: assetTypeLabel })
})
const pickerDisplayRows = computed(() => (pickerSection.value === 'literature' ? pickerLiteratureRows.value.slice(0, PICKER_LIMIT) : pickerRows.value))
const pickerDisplayTotal = computed(() => (pickerSection.value === 'literature' ? pickerLiteratureRows.value.length : pickerTotal.value))
const pickerCanGoUp = computed(() => pickerSection.value === 'assets' && pickerSourceId.value !== null)
const pickerBreadcrumbs = computed(() => {
  if (pickerSection.value === 'literature') return [{ key: 'literature', kind: 'literature', name: '文献附件', current: true }]
  const crumbs = [{ key: 'all', kind: 'all', name: '全部来源', current: !pickerSourceId.value && !pickerPath.value }]
  const source = pickerSources.value.find(item => item.id === pickerSourceId.value)
  if (!source) return crumbs
  crumbs.push({ key: `source:${source.id}`, kind: 'source', name: source.name, current: !pickerPath.value })
  let path = ''
  for (const segment of pickerPath.value.split('/').filter(Boolean)) {
    path = path ? `${path}/${segment}` : segment
    crumbs.push({ key: `path:${path}`, kind: 'path', path, name: segment, current: path === pickerPath.value })
  }
  return crumbs
})

function extension(file) {
  if (file?.type === 'blank') return 'NEW'
  if (file?.type === 'web') return 'WEB'
  const name = file?.name || ''
  const value = name.includes('.') ? name.split('.').pop() : ''
  return (value || 'FILE').toUpperCase().slice(0, 4)
}
function badgeKind(file) {
  if (file?.type === 'blank') return 'blank'
  if (file?.type === 'web') return 'web'
  const ext = extension(file).toLocaleLowerCase()
  if (ext === 'pdf') return 'pdf'
  if (['xlsx', 'xls', 'csv', 'tsv', 'ods'].includes(ext)) return 'sheet'
  if (['py', 'r', 'do', 'm', 'jl', 'js', 'ts', 'jsx', 'tsx', 'sh', 'zsh', 'sql', 'ipynb'].includes(ext)) return 'code'
  if (['tex', 'bib', 'md', 'markdown', 'qmd', 'rmd'].includes(ext)) return 'tex'
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'tif', 'tiff'].includes(ext)) return 'img'
  return 'other'
}
function cleanError(failure) {
  return String(failure?.message || failure).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
}
function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, '') } catch { return '' }
}
function saveKindLabel(meta) {
  if (!meta) return ''
  const kind = meta.kind || (meta.isPdf ? 'pdf' : '')
  if (kind === 'book') return '书籍'
  if (kind === 'article') return '期刊文章'
  if (kind === 'preprint') return '预印本'
  if (kind === 'pdf') return 'PDF'
  return meta.journal ? '期刊文章' : '网页'
}
function looksLikeUrl(value) {
  const input = String(value || '').trim()
  if (!input || /\s/.test(input)) return false
  if (/^[a-z][a-z\d+.-]*:/i.test(input)) return true
  if (/^(?:localhost|(?:\d{1,3}\.){3}\d{1,3})(?::\d+)?(?:[/?#]|$)/i.test(input)) return true
  return /^[\w-]+(?:\.[\w-]+)+(?::\d+)?(?:[/?#]|$)/.test(input)
}
function resolveAddressInput(value) {
  const input = String(value || '').trim()
  if (!input) throw new Error('请输入网址')
  if (looksLikeUrl(input)) return normalizeWebUrl(input)
  const engines = browserSettings.value?.engines || []
  const engine = engines.find(item => item.id === browserSettings.value?.searchEngine) || engines[0] || { url: 'https://www.google.com/search?q=%s' }
  return engine.url.replace('%s', encodeURIComponent(input))
}
function showToast(message) {
  toast.value = String(message || '')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { toast.value = '' }, 2400)
}
async function loadBrowserSettings() {
  try { browserSettings.value = await window.electronAPI.browser.settings.get() } catch { /* 设置服务不可用时保留默认搜索引擎 */ }
}
async function loadChromeState() {
  try { chromeState.value = await window.electronAPI.browser.imports.state() } catch { /* 没有导入过 Chrome 数据 */ }
}
function openSettings(tab = 'search') {
  moreOpen.value = false
  settingsDialog.value?.show(tab)
}
async function onSettingsSaved(next) {
  if (next) browserSettings.value = next
  else await loadBrowserSettings()
}
async function openHomepage() {
  if (!homepage.value) return
  moreOpen.value = false
  await openChromeBookmark({ url: homepage.value, name: '主页' })
}
async function openChromeBookmark(item) {
  try {
    if (activeFile.value?.type === 'web') {
      await window.electronAPI.browser.navigate({ projectId: props.projectId, key: activeFile.value.key, url: item.url })
      store.updateWeb(props.projectId, activeFile.value.key, { url: item.url, title: item.name || item.url }, paneScope.value)
    } else {
      const result = await store.openWeb(props.projectId, item.url, '', paneScope.value)
      if (result === 'limit') notice.value = `工作台最多同时打开 ${MAX_WORKBENCH_FILES} 个标签，请先关闭一个。`
      else if (result === 'invalid') notice.value = '这个网址不能在工作台打开。'
    }
  } catch (failure) { notice.value = cleanError(failure) }
}
async function saveToLiterature() {
  const file = activeFile.value
  if (!file || file.type !== 'web' || savingLiterature.value) return
  savingLiterature.value = true
  notice.value = ''
  try {
    const result = await window.electronAPI.browser.saveLiterature(props.projectId, file.key)
    const title = result?.item?.title || file.name
    if (result?.duplicate) showToast(result.attached ? `文献库已有《${title}》，已补充 PDF` : `文献库已有《${title}》`)
    else showToast(`已存入文献库《${title}》${result?.attached ? '（含 PDF）' : ''}`)
  } catch (failure) {
    notice.value = cleanError(failure)
  } finally {
    savingLiterature.value = false
  }
}
function closeSavePopover() {
  savePopover.value = { ...savePopover.value, open: false }
}
async function openSavePopover() {
  const file = activeFile.value
  if (!file || !canSaveToLiterature.value) return
  if (savePopover.value.open && savePopover.value.key === file.key) { closeSavePopover(); return }
  const mode = file.type === 'web' ? 'web' : 'pdf'
  const ref = mode === 'pdf' ? literaturePdfRef(file) : null
  savePopover.value = { open: true, loading: true, error: '', meta: null, hasPdf: mode === 'pdf', collections: [], collectionId: '', attachPdf: true, saving: false, key: file.key, mode, ref }
  try {
    const [preview, collections] = await Promise.all([
      mode === 'web'
        ? window.electronAPI.browser.previewLiterature(props.projectId, file.key)
        : window.electronAPI.previewLiteraturePdfFile(props.projectId, ref),
      window.electronAPI.listLiteratureCollections(props.projectId).catch(() => [])
    ])
    if (!savePopover.value.open || savePopover.value.key !== file.key) return
    savePopover.value.meta = preview?.meta || null
    savePopover.value.hasPdf = Boolean(preview?.hasPdf)
    savePopover.value.collections = Array.isArray(collections) ? collections : []
  } catch (failure) {
    if (savePopover.value.open && savePopover.value.key === file.key) savePopover.value.error = cleanError(failure)
  } finally {
    if (savePopover.value.open && savePopover.value.key === file.key) savePopover.value.loading = false
  }
}
async function confirmSavePopover() {
  const pop = savePopover.value
  if (!pop.meta || pop.saving) return
  pop.saving = true
  pop.error = ''
  try {
    const result = pop.mode === 'pdf'
      ? await window.electronAPI.saveLiteraturePdfFile(props.projectId, pop.ref, {
          collectionId: pop.collectionId || undefined,
          attachPdf: true
        })
      : await window.electronAPI.browser.saveLiterature(props.projectId, pop.key, {
          collectionId: pop.collectionId || undefined,
          attachPdf: pop.attachPdf
        })
    const title = result?.item?.title || pop.meta.title
    if (result?.duplicate) showToast(result.attached ? `文献库已有《${title}》，已补充 PDF` : `文献库已有《${title}》`)
    else showToast(`已存入文献库《${title}》${result?.attached ? '（含 PDF）' : ''}`)
    closeSavePopover()
  } catch (failure) {
    pop.error = cleanError(failure)
    pop.saving = false
  }
}
function toggleWebBookmark() {
  const file = activeFile.value
  if (!file || file.type !== 'web') return
  const wasBookmarked = activeBookmarked.value
  store.toggleBookmark(props.projectId, file)
  showToast(wasBookmarked ? '已取消收藏' : '已收藏此页')
}
function onBrowserAction(payload) {
  if (!props.visible) return
  if (!payload || Number(payload.projectId) !== props.projectId) return
  const file = files.value.find(item => item.key === payload.key)
  if (!file) return
  if (payload.action === 'address') { addressInput.value?.focus(); addressInput.value?.select(); return }
  if (payload.action === 'new-tab') { newTab(); return }
  if (payload.action === 'close-tab') { closeFile(file.key); return }
  if (payload.action === 'bookmarks') {
    bookmarksOpen.value = !bookmarksOpen.value
    if (!bookmarksOpen.value) closeBarFolder()
    return
  }
  if (file.key !== state.value.active) return
  if (payload.action === 'bookmark') toggleWebBookmark()
  else if (payload.action === 'save-literature') saveToLiterature()
}
function onBrowserQuote(payload) {
  if (!props.visible || !payload || Number(payload.projectId) !== props.projectId) return
  const scope = payload.scope === 'clone' ? 'clone' : 'main'
  if (scope !== paneScope.value) return
  const file = files.value.find(item => item.key === payload.key)
  if (!file || file.type !== 'web') return
  const source = { kind: 'web', title: payload.title || file.name || '', url: payload.url || file.url || '' }
  const text = buildQuoteMessage({ text: payload.text, source })
  if (!text) return
  const accepted = window.dispatchEvent(new CustomEvent(QUOTE_CHAT_EVENT, {
    detail: { projectId: props.projectId, paneKey: props.paneKey, text, rawText: String(payload.text || ''), source },
    cancelable: true
  }))
  if (!accepted) showToast('请先在另一侧打开 AI 对话')
}

function assetRef(asset) {
  return { type: 'asset', assetId: asset.id, name: asset.name, kind: asset.kind, path: asset.path }
}
function literatureRef(item) {
  return { type: 'literature', itemId: item.id, attachmentId: item.attachment_id || 0, name: item.attachment_name, kind: badgeKind({ name: item.attachment_name }), path: item.attachment_path }
}
function expandLiteratureAttachments(item) {
  const list = Array.isArray(item.attachments) && item.attachments.length
    ? item.attachments
    : [{ id: 0, path: item.attachment_path, name: item.attachment_name }]
  return list.map(attachment => ({
    ...item,
    attachment_id: attachment.id || 0,
    attachment_name: attachment.name,
    attachment_path: attachment.path,
    attachment_updated_at: attachment.updated_at || attachment.created_at || item.updated_at || item.created_at
  }))
}

async function addFile(file) {
  const result = await store.open(props.projectId, file, paneScope.value)
  if (result === 'limit') { pickerNotice.value = `工作台最多同时打开 ${MAX_WORKBENCH_FILES} 个标签，请先关闭一个。`; return }
  if (result === 'invalid') { pickerNotice.value = '这个文件不能在工作台打开。'; return }
  pickerNotice.value = ''
  if (picker.value?.open) picker.value.close()
}
function openPdfTools() {
  pdfTools.value?.open()
}
function onPdfSaved(result) {
  if (!result?.path) return
  if (result.replaced) {
    showToast(`已保存到 ${result.path}`)
    const file = activeFile.value
    if (file?.key) reloadTokens.value = { ...reloadTokens.value, [file.key]: (reloadTokens.value[file.key] || 0) + 1 }
  } else {
    showToast(`PDF 副本已保存到 ${result.path}`)
  }
}
function activate(key) {
  store.activate(props.projectId, key, paneScope.value)
}
function closeFile(key) {
  const file = files.value.find(item => item.key === key)
  if (file?.type === 'web') {
    window.electronAPI.browser.close({ projectId: props.projectId, key }).catch(failure => { notice.value = cleanError(failure) })
    delete webStates.value[key]
  }
  store.close(props.projectId, key, paneScope.value)
  notice.value = ''
}
function closeAll() {
  for (const file of [...files.value]) {
    if (file.type !== 'web') continue
    window.electronAPI.browser.close({ projectId: props.projectId, key: file.key }).catch(() => {})
    delete webStates.value[file.key]
  }
  store.closeAll(props.projectId, paneScope.value)
  moreOpen.value = false
  notice.value = ''
}
function reloadActive() {
  if (!activeFile.value || activeFile.value.type === 'blank') return
  if (activeFile.value.type === 'web') {
    const action = activeWebState.value?.loading ? 'stop' : 'reload'
    window.electronAPI.browser.action({ projectId: props.projectId, key: activeFile.value.key, action }).catch(failure => { notice.value = cleanError(failure) })
  } else {
    reloadTokens.value = { ...reloadTokens.value, [activeFile.value.key]: (reloadTokens.value[activeFile.value.key] || 0) + 1 }
  }
  moreOpen.value = false
}
function goBack() {
  if (activeFile.value?.type === 'web') window.electronAPI.browser.action({ projectId: props.projectId, key: activeFile.value.key, action: 'back' }).catch(failure => { notice.value = cleanError(failure) })
  else store.back(props.projectId, paneScope.value)
  moreOpen.value = false
}
function goForward() {
  if (activeFile.value?.type === 'web') window.electronAPI.browser.action({ projectId: props.projectId, key: activeFile.value.key, action: 'forward' }).catch(failure => { notice.value = cleanError(failure) })
  else store.forward(props.projectId, paneScope.value)
  moreOpen.value = false
}
function backToProject() {
  router.push({ name: 'Project', params: { id: props.projectId, section: 'assets' } })
}
function toggleBookmark() {
  if (!activeFile.value || activeFile.value.type === 'blank') return
  store.toggleBookmark(props.projectId, activeFile.value)
}
async function newTab() {
  const result = await store.newTab(props.projectId, paneScope.value)
  if (result === 'limit') { notice.value = `工作台最多同时打开 ${MAX_WORKBENCH_FILES} 个标签，请先关闭一个。`; return }
  addressDraft.value = ''
  await nextTick()
  addressInput.value?.focus()
}
async function openAddress() {
  if (!activeFile.value || !['blank', 'web'].includes(activeFile.value.type)) return
  notice.value = ''
  try {
    const url = resolveAddressInput(addressDraft.value)
    if (activeFile.value.type === 'blank') {
      const result = await store.openWeb(props.projectId, url, '', paneScope.value)
      if (result === 'limit') notice.value = `工作台最多同时打开 ${MAX_WORKBENCH_FILES} 个标签，请先关闭一个。`
      if (result === 'invalid') notice.value = '这个网址不能在工作台打开。'
    } else {
      await window.electronAPI.browser.navigate({ projectId: props.projectId, key: activeFile.value.key, url })
      store.updateWeb(props.projectId, activeFile.value.key, { url }, paneScope.value)
    }
  } catch (failure) {
    notice.value = cleanError(failure)
  }
}
function onAddressFocus() {
  addressActiveIndex.value = -1
  if (!addressDraft.value.trim()) addressDropOpen.value = true
}
function onAddressBlur() {
  addressDropOpen.value = false
  addressActiveIndex.value = -1
}
function closeAddressDrop() {
  addressDropOpen.value = false
  addressActiveIndex.value = -1
  addressInput.value?.blur()
}
function onAddressInput() {
  addressActiveIndex.value = -1
  addressDropOpen.value = true
}
function highlightSuggestion(offset) {
  const suggestions = addressSuggestions.value
  if (!suggestions.length) return
  addressDropOpen.value = true
  addressActiveIndex.value = (addressActiveIndex.value + offset + suggestions.length) % suggestions.length
  addressDraft.value = suggestions[addressActiveIndex.value].url
}
function pickSuggestion(suggestion) {
  if (!suggestion) return
  addressDraft.value = suggestion.url
  addressDropOpen.value = false
  addressActiveIndex.value = -1
  openAddress()
}
function onAddressEnter(event) {
  if (event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  const suggestion = addressSuggestions.value[addressActiveIndex.value]
  if (suggestion) addressDraft.value = suggestion.url
  addressDropOpen.value = false
  addressActiveIndex.value = -1
  openAddress()
}
function openHistory() {
  moreOpen.value = false
  historyOpen.value = true
  historyDialog.value?.showModal()
}
function clearHistory() {
  if (!window.confirm('清空此项目的全部网页历史？收藏和登录状态不会受影响。')) return
  store.clearWebHistory(props.projectId)
}
async function openHistoryEntry(entry) {
  const current = activeFile.value
  historyDialog.value?.close()
  try {
    if (current?.type === 'web') {
      await window.electronAPI.browser.navigate({ projectId: props.projectId, key: current.key, url: entry.url })
      store.updateWeb(props.projectId, current.key, { url: entry.url, title: entry.title }, paneScope.value)
    } else {
      const result = await store.openWeb(props.projectId, entry.url, '', paneScope.value)
      if (result === 'limit') notice.value = `工作台最多同时打开 ${MAX_WORKBENCH_FILES} 个标签，请先关闭一个。`
    }
  } catch (failure) {
    notice.value = cleanError(failure)
  }
}
function reorderWorkbenchTabs(keys) {
  store.reorder(props.projectId, keys, paneScope.value)
  return nextTick()
}
async function openBookmark(file) {
  const result = await store.open(props.projectId, file, paneScope.value)
  if (file.type === 'web' && result === 'existing') {
    await window.electronAPI.browser.navigate({ projectId: props.projectId, key: file.key, url: file.url }).catch(() => {})
  }
}
async function systemAction(mode) {
  if (!activeFile.value) return
  notice.value = ''
  try {
    if (activeFile.value.type === 'web') {
      if (mode === 'open') await window.electronAPI.browser.openExternal(activeFile.value.url)
    } else if (activeFile.value.type === 'asset') await window.electronAPI.openAsset(props.projectId, activeFile.value.assetId, mode)
    else if (activeFile.value.type === 'literature') await window.electronAPI.openLiteratureAttachment(props.projectId, activeFile.value.itemId, mode, activeFile.value.attachmentId)
    else if (mode === 'open') await window.electronAPI.openLocalPath(activeFile.value.path)
    else await window.electronAPI.revealLocalPath(activeFile.value.path)
  } catch (failure) {
    notice.value = cleanError(failure)
  }
}

function pickerSortArrow(key) {
  if (pickerSort.value.key !== key) return ''
  return pickerSort.value.direction === 'asc' ? '↑' : '↓'
}
function pickerSortBy(key) {
  const current = pickerSort.value
  pickerSort.value = { key, direction: current.key === key ? (current.direction === 'asc' ? 'desc' : 'asc') : (key === 'name' ? 'asc' : 'desc') }
  pickerLoad()
}
function pickerClearSearch() {
  clearTimeout(pickerSearchTimer)
  pickerSearch.value = ''
  pickerAppliedQuery.value = ''
}
function pickerCell(row, key) {
  if (row.type === 'folder') {
    if (key === 'kind') return '文件夹'
    if (key === 'modified') return row.modified_at ? dateTime(row.modified_at) : '—'
    return '—'
  }
  const file = row.file || {}
  if (key === 'size') return Number.isFinite(file.size) ? fileSize(file.size) : '—'
  if (key === 'kind') return assetTypeLabel(file)
  if (key === 'modified') return file.modified_at ? dateTime(file.modified_at) : '—'
  return row.name
}
async function pickerLoadIcons(rows) {
  const ids = rows
    .filter(row => row.type === 'file' && typeof row.file?.id === 'number')
    .map(row => row.file.id)
    .filter(id => !(id in pickerIcons.value))
  if (!ids.length) return
  const token = ++pickerIconToken
  const next = { ...pickerIcons.value }
  for (let index = 0; index < ids.length; index += 80) {
    try {
      const icons = await window.electronAPI.getAssetIcons(props.projectId, ids.slice(index, index + 80))
      if (token !== pickerIconToken) return
      Object.assign(next, icons || {})
    } catch { break }
  }
  pickerIcons.value = next
}
watch(pickerDisplayRows, rows => { pickerLoadIcons(rows) })

async function pickerLoad() {
  const request = ++pickerRequest
  pickerAppliedQuery.value = pickerSearch.value
  pickerError.value = ''
  if (pickerSection.value === 'literature') {
    pickerLoading.value = false
    pickerSelectedKey.value = ''
    return
  }
  pickerLoading.value = true
  try {
    if (!pickerSourceId.value) {
      if (pickerSearch.value.trim()) {
        const data = await window.electronAPI.searchAssets(props.projectId, pickerSearch.value.trim(), {
          sortKeys: [{ ...pickerSort.value }],
          foldersFirst: false,
          limit: PICKER_LIMIT
        })
        if (request !== pickerRequest) return
        pickerRows.value = data.rows || []
        pickerTotal.value = Number(data.total) || pickerRows.value.length
      } else {
        const rows = pickerSources.value.map(source => ({ key: `s:${source.id}`, type: 'folder', name: source.name, path: '', modified_at: 0, source, isSourceRoot: true }))
        pickerRows.value = sortPickerRows(rows, { sortKeys: [{ ...pickerSort.value }], foldersFirst: true })
        pickerTotal.value = rows.length
      }
    } else {
      const source = pickerSources.value.find(item => item.id === pickerSourceId.value)
      const data = await window.electronAPI.getDirectory(props.projectId, pickerSourceId.value, pickerPath.value, {
        query: pickerSearch.value.trim(),
        sortKeys: [{ ...pickerSort.value }],
        foldersFirst: true,
        limit: PICKER_LIMIT
      })
      if (request !== pickerRequest) return
      if (data.exists === false && pickerPath.value) {
        pickerPath.value = parentAssetPath(pickerPath.value)
        return pickerLoad()
      }
      pickerRows.value = (data.rows || []).map(row => (row.type === 'folder' ? { ...row, source } : row))
      pickerTotal.value = Number(data.total) || pickerRows.value.length
    }
    pickerSelectedKey.value = ''
  } catch (failure) {
    if (request === pickerRequest) {
      pickerRows.value = []
      pickerTotal.value = 0
      pickerError.value = errorMessage(failure)
    }
  } finally {
    if (request === pickerRequest) pickerLoading.value = false
  }
}

function pickerShowAll() {
  pickerClearSearch()
  pickerSection.value = 'assets'
  pickerSourceId.value = null
  pickerPath.value = ''
  pickerLoad()
}
function pickerOpenSource(source) {
  if (!source) return
  pickerClearSearch()
  pickerSection.value = 'assets'
  pickerSourceId.value = source.id
  pickerPath.value = ''
  pickerLoad()
}
function pickerShowLiterature() {
  pickerClearSearch()
  pickerSection.value = 'literature'
  pickerLoad()
}
function pickerEnterPath(path) {
  pickerClearSearch()
  pickerPath.value = path
  pickerLoad()
}
function pickerGoUp() {
  if (!pickerCanGoUp.value) return
  pickerClearSearch()
  if (pickerPath.value) pickerPath.value = parentAssetPath(pickerPath.value)
  else pickerSourceId.value = null
  pickerLoad()
}
function pickerGoCrumb(crumb) {
  if (!crumb || crumb.current) return
  if (crumb.kind === 'all') return pickerShowAll()
  if (crumb.kind === 'literature') return pickerShowLiterature()
  pickerClearSearch()
  if (crumb.kind === 'source') pickerPath.value = ''
  else pickerPath.value = crumb.path || ''
  pickerLoad()
}
async function pickerActivate(row) {
  if (!row) return
  if (row.type === 'folder') {
    if (row.isSourceRoot && row.source) return pickerOpenSource(row.source)
    if (row.source) return pickerEnterPath(row.path)
    return
  }
  if (row.literature) return addFile(literatureRef(row.literature))
  if (row.file) return addFile(assetRef(row.file))
}
function pickerMoveSelection(step) {
  const rows = pickerDisplayRows.value
  if (!rows.length) return
  const index = rows.findIndex(row => row.key === pickerSelectedKey.value)
  const next = step > 0 ? Math.min(rows.length - 1, index + 1) : Math.max(0, index < 0 ? 0 : index - 1)
  pickerSelectedKey.value = rows[next].key
  nextTick(() => pickerWrap.value?.querySelector('tr.selected')?.scrollIntoView({ block: 'nearest' }))
}
function pickerKeydown(event) {
  const target = event.target
  const inSearch = target?.type === 'search'
  const inTable = Boolean(target?.closest?.('.wb-picker-table-wrap'))
  const inRowButton = Boolean(target?.classList?.contains('bp-finder-name'))
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    if (!inSearch && !inTable && !inRowButton) return
    if (!pickerDisplayRows.value.length) return
    event.preventDefault()
    pickerMoveSelection(event.key === 'ArrowDown' ? 1 : -1)
  } else if (event.key === 'Enter') {
    if (!inSearch && !inTable && !inRowButton) return
    const rows = pickerDisplayRows.value
    if (!rows.length) return
    const row = rows.find(item => item.key === pickerSelectedKey.value) || rows[0]
    event.preventDefault()
    pickerActivate(row)
  }
}
watch(pickerSearch, value => {
  if (!picker.value?.open || value === pickerAppliedQuery.value) return
  clearTimeout(pickerSearchTimer)
  pickerSearchTimer = setTimeout(() => { if (picker.value?.open) pickerLoad() }, 140)
})

function pickerClosed() {
  clearTimeout(pickerSearchTimer)
}

async function openPicker() {
  clearTimeout(pickerSearchTimer)
  pickerNotice.value = ''
  pickerError.value = ''
  pickerSearch.value = ''
  pickerAppliedQuery.value = ''
  pickerSection.value = 'assets'
  pickerSourceId.value = null
  pickerPath.value = ''
  pickerRows.value = []
  pickerTotal.value = 0
  pickerSelectedKey.value = ''
  pickerSort.value = { key: 'name', direction: 'asc' }
  pickerIcons.value = {}
  pickerIconToken += 1
  picker.value?.showModal()
  pickerLoading.value = true
  try {
    const [workspace, literature] = await Promise.all([window.electronAPI.getWorkspace(props.projectId), window.electronAPI.listLiterature(props.projectId)])
    if (!picker.value?.open) return
    pickerSources.value = workspace?.sources || []
    pickerLiterature.value = (literature || []).filter(item => item.attachment_name).flatMap(expandLiteratureAttachments)
    await pickerLoad()
  } catch (failure) {
    if (picker.value?.open) {
      pickerError.value = errorMessage(failure)
      pickerLoading.value = false
    }
  }
}

function closeBarMenu() {
  if (!barMenu.value.visible) return
  barMenu.value = { visible: false, x: 0, y: 0 }
}
function openBarMenu(event) {
  moreOpen.value = false
  addressMenu.value.visible = false
  closeTabMenu()
  closeBookmarkMenu()
  closeFolderMenu()
  closeBarFolder()
  barMenu.value = {
    visible: true,
    x: Math.max(6, Math.min(event.clientX, window.innerWidth - 196)),
    y: Math.max(6, Math.min(event.clientY, window.innerHeight - 120))
  }
}
function closeFolderMenu() {
  if (!folderMenu.value.visible) return
  folderMenu.value = { visible: false, x: 0, y: 0, folder: null }
}
function openFolderMenu(folder, event) {
  if (!folder) return
  moreOpen.value = false
  addressMenu.value.visible = false
  closeTabMenu()
  closeBookmarkMenu()
  closeBarMenu()
  closeBarFolder()
  folderMenu.value = {
    visible: true,
    folder,
    x: Math.max(6, Math.min(event.clientX, window.innerWidth - 196)),
    y: Math.max(6, Math.min(event.clientY, window.innerHeight - 112))
  }
}
function focusFolderRenameInput() {
  nextTick(() => {
    const input = workbenchRoot.value?.querySelector('.wb-bm-folder-rename')
    if (input instanceof HTMLInputElement) { input.focus(); input.select() }
  })
}
function createBookmarkFolder() {
  closeBarMenu()
  const existing = new Set(bookmarkFolders.value.map(folder => folder.name))
  let name = '新建文件夹'
  for (let index = 2; existing.has(name) && index < 100; index++) name = `新建文件夹 ${index}`
  const id = store.createBookmarkFolder(props.projectId, name)
  if (!id) return
  folderEditingId.value = id
  folderEditDraft.value = name
  focusFolderRenameInput()
}
function createSubfolder(folder) {
  const menuPos = { left: folderMenu.value.x, bottom: folderMenu.value.y }
  closeFolderMenu()
  if (!folder) return
  const existing = new Set(bookmarkFolders.value.filter(item => (item.parentId || '') === folder.id).map(item => item.name))
  let name = '新建文件夹'
  for (let index = 2; existing.has(name) && index < 100; index++) name = `新建文件夹 ${index}`
  const id = store.createBookmarkFolder(props.projectId, name, folder.id)
  if (!id) return
  if (!barOverflowOpen.value || folderParentOf(folder) === '') {
    const rect = folderAnchor(folder.id) || { left: menuPos.left, bottom: menuPos.bottom }
    barOverflowOpen.value = false
    openBarFolderAt(folder.id, rect)
  }
  popTreeOpen.value = new Set([...popTreeOpen.value, folder.id])
  overflowTreeOpen.value = new Set([...overflowTreeOpen.value, folder.id])
  folderEditingId.value = id
  folderEditDraft.value = name
  focusFolderRenameInput()
}
function startFolderRename(folder) {
  closeFolderMenu()
  if (!folder) return
  folderEditingId.value = folder.id
  folderEditDraft.value = folder.name || ''
  focusFolderRenameInput()
}
function commitFolderRename(folder) {
  if (!folder || folderEditingId.value !== folder.id) return
  const name = folderEditDraft.value.trim()
  folderEditingId.value = ''
  folderEditDraft.value = ''
  if (!name || name === (folder.name || '')) return
  store.renameBookmarkFolder(props.projectId, folder.id, name)
}
function cancelFolderRename() {
  folderEditingId.value = ''
  folderEditDraft.value = ''
}
function removeFolderFromMenu() {
  const folder = folderMenu.value.folder
  closeFolderMenu()
  if (!folder) return
  if (folderEditingId.value === folder.id) cancelFolderRename()
  closeBarFolder()
  store.removeBookmarkFolder(props.projectId, folder.id)
}
function startBarDrag(payload, event) {
  if (!payload || !event) return
  closeBookmarkMenu()
  closeBarMenu()
  closeFolderMenu()
  barDrag.value = payload
  barDropTarget.value = ''
  barDropSide.value = ''
  dragOverFolder.value = null
  try {
    event.dataTransfer.setData('application/x-bong-bar', payload.key || payload.id || 'item')
    event.dataTransfer.setData('text/plain', payload.url || payload.key || payload.id || 'item')
    event.dataTransfer.effectAllowed = 'move'
  } catch { /* ignore */ }
}
function onLocalBookmarkDragStart(file, containerId, event) {
  if (!file?.key) return
  startBarDrag({ kind: 'bookmark', key: file.key, url: file.url || '', container: containerId || '', name: file.name || '' }, event)
}
function onLocalFolderDragStart(folder, event) {
  if (!folder?.id) return
  startBarDrag({ kind: 'folder', id: folder.id, container: folderParentOf(folder), name: folder.name || '' }, event)
}
function onBarDragEnd() {
  barDrag.value = null
  barDropTarget.value = ''
  barDropSide.value = ''
  dragOverFolder.value = null
}
function clearDropState() {
  barDropTarget.value = ''
  barDropSide.value = ''
  dragOverFolder.value = null
}
function dragAllowsDrop() {
  return Boolean(barDrag.value)
}
function onContainerDragOver(containerId, event) {
  const drag = barDrag.value
  if (!drag) return
  if (drag.kind === 'folder' && drag.id === containerId) return
  event.preventDefault()
  try { event.dataTransfer.dropEffect = 'move' } catch { /* ignore */ }
  dragOverFolder.value = containerId || ''
  barDropTarget.value = ''
  barDropSide.value = ''
}
function onFolderRowDragOver(folder, event) {
  const drag = barDrag.value
  if (!drag) return
  if (drag.kind === 'folder' && drag.id === folder.id) return
  event.preventDefault()
  event.stopPropagation()
  try { event.dataTransfer.dropEffect = 'move' } catch { /* ignore */ }
  barDropTarget.value = `into:${folder.id}`
  barDropSide.value = ''
  dragOverFolder.value = null
}
function onBookmarkRowDragOver(file, event) {
  const drag = barDrag.value
  if (!drag) return
  if (drag.kind === 'bookmark' && drag.key === file.key) return
  event.preventDefault()
  event.stopPropagation()
  try { event.dataTransfer.dropEffect = 'move' } catch { /* ignore */ }
  const rect = event.currentTarget.getBoundingClientRect()
  const side = event.clientX < rect.left + rect.width / 2 ? 'before' : 'after'
  barDropTarget.value = `row:${file.key}`
  barDropSide.value = side
  dragOverFolder.value = null
}

function dropOnContainer(containerId, event) {
  const drag = barDrag.value
  if (!drag) return
  event.preventDefault()
  event.stopPropagation()
  const target = validFolderIds.value.has(containerId) ? containerId : ''
  if (drag.kind === 'bookmark') store.placeBookmark(props.projectId, drag.key, target, '', 'before')
  else if (drag.kind === 'folder' && drag.id !== target) store.moveBookmarkFolder(props.projectId, drag.id, target)
  onBarDragEnd()
}
function dropOnFolder(folder, event) {
  const drag = barDrag.value
  if (!drag) return
  event.preventDefault()
  event.stopPropagation()
  if (drag.kind === 'bookmark') store.placeBookmark(props.projectId, drag.key, folder.id, '', 'before')
  else if (drag.kind === 'folder' && drag.id !== folder.id) store.moveBookmarkFolder(props.projectId, drag.id, folder.id)
  onBarDragEnd()
}
function dropOnBookmark(file, containerId, event) {
  const drag = barDrag.value
  if (!drag) return
  event.preventDefault()
  event.stopPropagation()
  const target = validFolderIds.value.has(containerId) ? containerId : ''
  const rect = event.currentTarget.getBoundingClientRect()
  const side = event.clientX < rect.left + rect.width / 2 ? 'before' : 'after'
  if (drag.kind === 'bookmark' && drag.key !== file.key) store.placeBookmark(props.projectId, drag.key, target, file.key, side)
  else if (drag.kind === 'folder') store.moveBookmarkFolder(props.projectId, drag.id, target)
  onBarDragEnd()
}
function closeTabMenu() {
  if (!tabMenu.value.visible) return
  tabMenu.value = { visible: false, x: 0, y: 0, file: null }
}
function openTabMenu(file, event) {
  if (!file) return
  moreOpen.value = false
  addressMenu.value.visible = false
  const rows = 2 + (file.type === 'asset' ? 1 : 0) + (isTexRef(file) ? 1 : 0)
  const height = 16 + rows * 32
  tabMenu.value = {
    visible: true,
    file,
    x: Math.max(6, Math.min(event.clientX, window.innerWidth - 232)),
    y: Math.max(6, Math.min(event.clientY, window.innerHeight - height))
  }
}
function closeBookmarkMenu() {
  if (!bookmarkMenu.value.visible) return
  bookmarkMenu.value = { visible: false, x: 0, y: 0, file: null, chrome: null }
}
function openBookmarkMenu(file, event) {
  if (!file) return
  moreOpen.value = false
  addressMenu.value.visible = false
  closeTabMenu()
  bookmarkMenu.value = {
    visible: true,
    file,
    chrome: null,
    x: Math.max(6, Math.min(event.clientX, window.innerWidth - 208)),
    y: Math.max(6, Math.min(event.clientY, window.innerHeight - 142))
  }
}
function openChromeBookmarkMenu(item, event) {
  if (!item?.url) return
  moreOpen.value = false
  addressMenu.value.visible = false
  closeTabMenu()
  bookmarkMenu.value = {
    visible: true,
    file: null,
    chrome: item,
    x: Math.max(6, Math.min(event.clientX, window.innerWidth - 208)),
    y: Math.max(6, Math.min(event.clientY, window.innerHeight - 86))
  }
}
async function openBookmarkFromMenu() {
  const file = bookmarkMenu.value.file
  const item = bookmarkMenu.value.chrome
  closeBookmarkMenu()
  if (file) await openBookmark(file)
  else if (item) await openChromeBookmark(item)
}
async function copyChromeBookmarkFromMenu() {
  const item = bookmarkMenu.value.chrome
  closeBookmarkMenu()
  if (!item?.url) return
  try {
    await navigator.clipboard.writeText(item.url)
    showToast('已复制网址')
  } catch { notice.value = '复制失败' }
}
function startBookmarkRename() {
  const file = bookmarkMenu.value.file
  closeBookmarkMenu()
  if (!file) return
  bookmarkEditingKey.value = file.key
  bookmarkEditDraft.value = file.name || ''
  nextTick(() => {
    const input = workbenchRoot.value?.querySelector('.wb-bookmark-rename')
    if (input instanceof HTMLInputElement) { input.focus(); input.select() }
  })
}
function commitBookmarkRename(file) {
  if (!file || bookmarkEditingKey.value !== file.key) return
  const name = bookmarkEditDraft.value.trim()
  bookmarkEditingKey.value = ''
  bookmarkEditDraft.value = ''
  if (!name || name === (file.name || '')) return
  store.renameBookmark(props.projectId, file.key, name)
}
function cancelBookmarkRename() {
  bookmarkEditingKey.value = ''
  bookmarkEditDraft.value = ''
}
function removeBookmarkFromMenu() {
  const file = bookmarkMenu.value.file
  closeBookmarkMenu()
  if (!file) return
  if (bookmarkEditingKey.value === file.key) cancelBookmarkRename()
  store.removeBookmark(props.projectId, file.key)
}
function closeTabFromMenu() {
  const file = tabMenu.value.file
  closeTabMenu()
  if (file) closeFile(file.key)
}
function revealTabInAssets() {
  const file = tabMenu.value.file
  closeTabMenu()
  if (!file || file.type !== 'asset') return
  const assetId = Number(file.assetId)
  if (!Number.isSafeInteger(assetId) || assetId <= 0) return
  requestAssetFocus(props.projectId, assetId)
  window.dispatchEvent(new CustomEvent('bp:asset-focus', { detail: { projectId: props.projectId, assetId } }))
  if (router.currentRoute.value.name === 'Project' && router.currentRoute.value.params.section === 'assets') return
  router.push({ name: 'Project', params: { id: props.projectId, section: 'assets' } }).catch(() => {})
}
async function openTabInClone() {
  const file = tabMenu.value.file
  closeTabMenu()
  if (!file) return
  try {
    const result = parallelView?.openInCloneWorkbench
      ? await parallelView.openInCloneWorkbench(file)
      : await store.open(props.projectId, file, 'clone')
    if (result === 'limit') { notice.value = `工作台最多同时打开 ${MAX_WORKBENCH_FILES} 个标签，请先关闭一个`; return }
    if (result === 'invalid') { notice.value = '这个文件不能在工作台打开'; return }
    showToast(`已在右侧分身打开 ${file.name || ''}`)
  } catch (failure) { notice.value = cleanError(failure) }
}
async function openTabInMain() {
  const file = tabMenu.value.file
  closeTabMenu()
  if (!file) return
  try {
    const result = await store.open(props.projectId, file, 'main')
    if (result === 'limit') { notice.value = `工作台最多同时打开 ${MAX_WORKBENCH_FILES} 个标签，请先关闭一个`; return }
    if (result === 'invalid') { notice.value = '这个文件不能在工作台打开'; return }
    showToast(`已在主工作台打开 ${file.name || ''}`)
  } catch (failure) { notice.value = cleanError(failure) }
}
async function openTabInLatex() {
  const file = tabMenu.value.file
  closeTabMenu()
  if (file) await openInLatex(router, props.projectId, file)
}
function onDocumentClick(event) {
  if (!event.target.closest('.wb-more-wrap')) moreOpen.value = false
  if (!event.target.closest('.wb-pw-panel') && !event.target.closest('.wb-password-key-btn')) closePasswordPanel(false)
  if (!event.target.closest('.wb-address-menu')) addressMenu.value.visible = false
  if (!event.target.closest('.wb-tab-menu')) closeTabMenu()
  if (!event.target.closest('.wb-bookmark-menu')) closeBookmarkMenu()
  if (!event.target.closest('.wb-bm-bar-menu')) closeBarMenu()
  if (!event.target.closest('.wb-bm-folder-menu')) closeFolderMenu()
  if (openBarFolder.value && !(event.target instanceof Element && (event.target.closest('.wb-bm-bar-folder') || event.target.closest('.wb-bm-folder-pop')))) closeBarFolder()
  if (barOverflowOpen.value && !(event.target instanceof Element && event.target.closest('.wb-bm-overflow-wrap'))) barOverflowOpen.value = false
  if (autoChrome.value && chromeRevealed.value && event.target instanceof Element) {
    if (!event.target.closest('a, button, input, select, textarea, label, summary, [role="tab"], [role="button"], [role="menuitem"], [contenteditable="true"], [tabindex]:not([tabindex="-1"])')) hideChrome()
  }
}
function openAddressMenu(event) {
  if (!activeFile.value) return
  addressMenuTarget = event.target
  addressMenu.value = {
    visible: true,
    x: Math.max(6, Math.min(event.clientX, window.innerWidth - 232)),
    y: Math.max(6, Math.min(event.clientY, window.innerHeight - 168))
  }
}
function closeAddressMenu() {
  addressMenu.value.visible = false
}
function selectedAddressText() {
  const target = addressMenuTarget
  if (target && typeof target.selectionStart === 'number' && target.selectionStart !== target.selectionEnd) {
    return String(target.value || '').slice(target.selectionStart, target.selectionEnd)
  }
  return String(window.getSelection?.() || '').trim()
}
async function writeAddressClipboard(text) {
  closeAddressMenu()
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
    notice.value = '已复制'
    clearTimeout(copyNoticeTimer)
    copyNoticeTimer = setTimeout(() => { if (notice.value === '已复制') notice.value = '' }, 1200)
  } catch (failure) {
    notice.value = cleanError(failure)
  }
}
function copyAddress() {
  const text = selectedAddressText() || (activeFile.value?.type === 'web' ? activeFile.value.url : displayPath.value)
  writeAddressClipboard(text)
}
function copyFullAddress() {
  writeAddressClipboard(activeFile.value?.type === 'web' ? activeFile.value.url : displayPath.value)
}
function copyAddressFileName() {
  writeAddressClipboard(activeFile.value?.name || '')
}
function revealAddress() {
  closeAddressMenu()
  systemAction('reveal')
}
function onAddressKeydown(event) {
  if (event.key === 'Escape' && addressDropOpen.value) {
    event.preventDefault()
    event.stopPropagation()
    closeAddressDrop()
    return
  }
  if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'c') return
  const target = event.target
  if (target.selectionStart !== target.selectionEnd) return
  event.preventDefault()
  writeAddressClipboard(target.value)
}
function isUsefulHistoryUrl(url) {
  const value = String(url || '')
  if (!value || value.length > 500) return false
  return !/^(?:https?:\/\/)?(?:accounts|consent)\.google\.com|\/sorry\/index|\/signin(?:\/|\?|$)/i.test(value)
}
function visibleWorkbenchCount() {
  return [...document.querySelectorAll('.bp-workbench')].filter(node => node.offsetParent !== null).length
}
function handlePaneZoomShortcut(event) {
  if (!props.visible || event.altKey || !(event.metaKey || event.ctrlKey)) return false
  if (activeFile.value?.type !== 'web') return false
  const key = event.code === 'NumpadAdd' ? '+' : event.code === 'NumpadSubtract' ? '-' : event.code === 'Numpad0' ? '0' : event.key
  const action = key === '=' || key === '+' ? 'zoom-in' : key === '-' || key === '_' ? 'zoom-out' : key === '0' ? 'zoom-reset' : ''
  if (!action) return false
  const root = workbenchRoot.value
  const inside = Boolean(root && (root.contains(event.target) || (document.activeElement instanceof Node && root.contains(document.activeElement))))
  if (!inside && visibleWorkbenchCount() > 1) return false
  event.preventDefault()
  window.electronAPI.browser.action({ projectId: props.projectId, key: activeFile.value.key, action }).catch(failure => { notice.value = cleanError(failure) })
  return true
}
function onWorkbenchKeydown(event) {
  if (!props.visible) return
  if (event.key === 'Escape') { closeTabMenu(); closeBookmarkMenu(); closeBarMenu(); closeFolderMenu(); closeBarFolder(); barOverflowOpen.value = false }
  if (handlePaneZoomShortcut(event)) return
  if ((event.metaKey || event.ctrlKey) && event.shiftKey && String(event.key).toLowerCase() === 's' && activePdfFile.value) {
    event.preventDefault()
    openSavePopover()
    return
  }
  if (event.key !== 'F5' || event.altKey || event.ctrlKey || event.metaKey) return
  event.preventDefault()
  reloadActive()
}
function onBrowserState(payload) {
  if (payload.projectId !== props.projectId) return
  webStates.value[payload.key] = payload
  store.updateWeb(props.projectId, payload.key, { url: payload.url, title: payload.title }, paneScope.value)
  if (isUsefulHistoryUrl(payload.url)) store.recordWebHistory(props.projectId, payload.key, payload)
  if (payload.key === state.value.active && payload.error) notice.value = payload.error
}

function hasWorkbenchDrop(event) {
  const types = Array.from(event.dataTransfer?.types || [])
  return types.includes('Files') || types.includes(WORKBENCH_DROP_MIME) || types.includes('application/x-bong-local-asset')
}
function onWorkbenchDragOver(event) {
  if (!hasWorkbenchDrop(event)) return
  event.preventDefault()
  event.stopPropagation()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
  dropActive.value = true
}
function onWorkbenchDragLeave(event) {
  if (!dropActive.value) return
  const related = event.relatedTarget
  if (related && event.currentTarget?.contains?.(related)) return
  const rect = event.currentTarget?.getBoundingClientRect?.()
  if (rect && event.clientX > rect.left && event.clientX < rect.right && event.clientY > rect.top && event.clientY < rect.bottom) return
  dropActive.value = false
}
function stripFileUrl(value) {
  const text = String(value || '').trim()
  if (!/^file:\/\//i.test(text)) return text
  try { return decodeURIComponent(text.replace(/^file:\/\//i, '')) } catch { return text }
}
function isAbsoluteLocalPath(value) {
  const text = String(value || '')
  return text.startsWith('/') || /^[A-Za-z]:[\\/]/.test(text)
}
async function inspectDroppedPath(rawPath, base = '') {
  let candidate = stripFileUrl(rawPath)
  if (!candidate || candidate.startsWith('~')) return null
  if (!isAbsoluteLocalPath(candidate)) {
    if (!base) return null
    candidate = `${String(base).replace(/\/+$/, '')}/${candidate.replace(/^\.?\//, '')}`
  }
  const [info] = await window.electronAPI.inspectLocalPaths([candidate]).catch(() => [])
  return info || null
}
async function resolveInspectOrAsset(absolutePath, fallbackName = '') {
  const info = await inspectDroppedPath(absolutePath)
  if (!info) return null
  if (info.isDirectory) return { type: 'dir', path: info.path, name: info.name || fallbackName }
  try {
    const resolved = await window.electronAPI.resolveAssetPath(props.projectId, info.path)
    if (resolved?.type === 'asset') return resolved
  } catch { /* 不在项目来源内的本地文件 */ }
  return { type: 'local', path: info.path, name: info.name || fallbackName }
}
async function resolveDroppedEntry(payload) {
  if (!payload) return null
  if (payload.type === 'asset') {
    const assetId = Number(payload.assetId)
    if (!Number.isSafeInteger(assetId) || assetId <= 0) return null
    return { type: 'asset', assetId, name: String(payload.name || ''), kind: String(payload.kind || 'other'), path: String(payload.path || '') }
  }
  if (payload.type === 'literature') {
    const itemId = Number(payload.itemId)
    if (!Number.isSafeInteger(itemId) || itemId <= 0) return null
    return { type: 'literature', itemId, attachmentId: Number(payload.attachmentId) || 0, name: String(payload.name || ''), kind: String(payload.kind || 'other'), path: String(payload.path || '') }
  }
  if (payload.type === 'dir' || payload.type === 'local') {
    if (!payload.path) return null
    return { type: payload.type, path: String(payload.path), name: String(payload.name || '') }
  }
  if (payload.type === 'path' || payload.type === 'chat-file') {
    const href = String(payload.path || '')
    if (!href) return null
    if (payload.type === 'chat-file' && payload.sessionId) {
      try {
        const resolved = await window.electronAPI.resolveChatFile(props.projectId, payload.sessionId, href)
        if (resolved?.type === 'asset') return resolved
      } catch { /* 继续按本地路径解析 */ }
    }
    const base = String(payload.base || '')
    if (base || payload.type !== 'chat-file') {
      try {
        const resolved = await window.electronAPI.resolveAssetPath(props.projectId, href, base)
        if (resolved?.type === 'asset') return resolved
      } catch { /* 可能是文件夹或不在项目内 */ }
    }
    const direct = await resolveInspectOrAsset(href, payload.name || '')
    if (direct) return direct
    if (!isAbsoluteLocalPath(stripFileUrl(href))) {
      try {
        const workspace = await window.electronAPI.getWorkspace(props.projectId)
        for (const source of workspace.sources || []) {
          if (source.kind !== 'directory') continue
          const info = await inspectDroppedPath(href, source.path)
          if (!info) continue
          if (info.isDirectory) return { type: 'dir', path: info.path, name: info.name }
          return await resolveInspectOrAsset(info.path, payload.name || '')
        }
      } catch { /* ignore */ }
    }
    return null
  }
  if (payload.path) return resolveInspectOrAsset(String(payload.path), payload.name || '')
  return null
}
async function onWorkbenchDrop(event) {
  if (!hasWorkbenchDrop(event)) return
  event.preventDefault()
  event.stopPropagation()
  dropActive.value = false
  notice.value = ''
  const entries = []
  const dropped = [...(event.dataTransfer?.files || [])]
  if (dropped.length) {
    const paths = dropped.map(file => window.electronAPI.getDroppedFilePath?.(file) || file.path || '').filter(Boolean)
    const infos = await window.electronAPI.inspectLocalPaths(paths).catch(() => [])
    for (const info of infos) {
      if (info.isDirectory) {
        entries.push({ type: 'dir', path: info.path, name: info.name })
        continue
      }
      let entry = null
      try {
        const resolved = await window.electronAPI.resolveAssetPath(props.projectId, info.path)
        if (resolved?.type === 'asset') entry = resolved
      } catch { /* 不在项目来源内 */ }
      entries.push(entry || { type: 'local', path: info.path, name: info.name })
      if (entries.length >= MAX_WORKBENCH_FILES) break
    }
  } else {
    let payload = null
    try { payload = JSON.parse(event.dataTransfer.getData(WORKBENCH_DROP_MIME) || 'null') } catch { payload = null }
    if (!payload) {
      try {
        const raw = JSON.parse(event.dataTransfer.getData('application/x-bong-local-asset') || 'null')
        if (raw?.localPath) payload = { type: 'path', path: raw.localPath, name: raw.name || '' }
      } catch { payload = null }
    }
    if (payload) {
      const entry = await resolveDroppedEntry(payload)
      if (entry) entries.push(entry)
    }
  }
  if (!entries.length) return
  let limited = false
  for (const entry of entries) {
    const result = await store.open(props.projectId, entry, paneScope.value)
    if (result === 'limit') limited = true
  }
  if (limited) notice.value = `工作台最多同时打开 ${MAX_WORKBENCH_FILES} 个标签，请先关闭一个。`
}

onMounted(() => {
  store.ensure(props.projectId).catch(failure => { notice.value = errorMessage(failure) })
  loadBrowserSettings()
  loadChromeState()
  unsubscribeBrowserState = window.electronAPI.browser.onState(onBrowserState)
  unsubscribePasswordEvent = window.electronAPI.browser.onPasswordEvent?.(onPasswordEvent) || null
  unsubscribeBrowserNotice = window.electronAPI.browser.onNotice(message => {
    if (/^缩放 /.test(String(message || ''))) showToast(message)
    else notice.value = message
  })
  unsubscribeBrowserAction = window.electronAPI.browser.onAction(onBrowserAction)
  unsubscribeBrowserQuote = window.electronAPI.browser.onQuote?.(onBrowserQuote) || null
  unsubscribeChromeState = window.electronAPI.browser.onImportState(state => {
    chromeState.value = state
  })
  unsubscribeWorkbenchDb = window.electronAPI.onProjectDbChange?.(() => {
    clearTimeout(bookmarksRefreshTimer)
    bookmarksRefreshTimer = setTimeout(() => { bookmarksRefreshTimer = null; store.refreshBookmarks(props.projectId).catch(() => {}) }, 450)
  }) || null
  document.addEventListener('click', onDocumentClick)
  window.addEventListener('keydown', onWorkbenchKeydown)
  window.addEventListener('bp:reveal-workbench-chrome', onRevealWorkbenchChrome)
  tabDrag = createFloatingTabDrag(tablistEl.value, {
    itemSelector: '.wb-chrome-tab',
    ignoreSelector: '.wb-chrome-close',
    accent: '#2e6e8e',
    onReorder: reorderWorkbenchTabs
  })

})
onUnmounted(() => {
  tabDrag?.destroy()
  tabDrag = null
  clearChromeHideTimer()
  unsubscribeBrowserState?.()
  unsubscribePasswordEvent?.()
  unsubscribeBrowserNotice?.()
  unsubscribeBrowserAction?.()
  unsubscribeBrowserQuote?.()
  unsubscribeChromeState?.()
  unsubscribeWorkbenchDb?.()
  clearTimeout(bookmarksRefreshTimer)
  bookmarksRefreshTimer = null
  clearTimeout(toastTimer)
  document.removeEventListener('click', onDocumentClick)
  window.removeEventListener('keydown', onWorkbenchKeydown)
  barResizeObserver?.disconnect()
  barResizeObserver = null
  window.removeEventListener('bp:reveal-workbench-chrome', onRevealWorkbenchChrome)
})
watch(() => props.projectId, id => {
  notice.value = ''
  closeSavePopover()
  historyDialog.value?.close()
  historyOpen.value = false
  webStates.value = {}
  pickerSources.value = []
  pickerLiterature.value = []
  pickerRows.value = []
  pickerTotal.value = 0
  pickerSelectedKey.value = ''
  pickerIcons.value = {}
  pickerSourceId.value = null
  pickerPath.value = ''
  pickerSection.value = 'assets'
  store.ensure(id).then(() => { if (paneScope.value === 'clone') store.ensureClone(id) }).catch(failure => { notice.value = errorMessage(failure) })
})
watch(() => [activeFile.value?.key, activeFile.value?.url], () => {
  addressDraft.value = activeFile.value?.type === 'web' ? activeFile.value.url : ''
}, { immediate: true })
watch(() => [activeFile.value?.key, activeFile.value?.type], () => {
  if (savePopover.value.open && savePopover.value.key !== activeFile.value?.key) closeSavePopover()
  bookmarksOpen.value = activeFile.value?.type === 'blank'
  barOverflowOpen.value = false
  closeBarMenu()
  closeFolderMenu()
  closeBarFolder()
}, { immediate: true })
const barItemsSignature = computed(() => [
  ...rootBarFolders.value.map(folder => `f:${folder.id}:${folder.name}`),
  ...rootLocalBookmarks.value.map(file => `b:${file.key}:${file.name}`)
].join('|'))
watch([bookmarksOpen, bookmarkTotal, () => bookmarkFolders.value.length, () => bookmarks.value.length, barItemsSignature], async () => {
  await nextTick()
  observeBarScroll()
})
watch(activeFile, async file => {
  const token = ++pathToken.value
  resolvedPath.value = ''
  if (!file || ['blank', 'web'].includes(file.type)) return
  if (file.type === 'local' || file.type === 'dir') { resolvedPath.value = file.path || ''; return }
  if (!window.electronAPI?.resolveWorkbenchFile) return
  try {
    const ref = { type: file.type, assetId: file.assetId, itemId: file.itemId, attachmentId: file.attachmentId }
    const resolved = await window.electronAPI.resolveWorkbenchFile(props.projectId, ref)
    if (token === pathToken.value && resolved?.path) resolvedPath.value = resolved.path
  } catch { /* 来源暂时不可用时退回存储中的相对路径 */ }
}, { immediate: true })

defineExpose({ openPicker })
</script>

<template>
  <div ref="workbenchRoot" class="bp-workbench wb-chrome" :class="{ 'is-auto-chrome': autoChrome, 'chrome-revealed': chromeRevealed, 'is-drop-target': dropActive }" @dragenter="onWorkbenchDragOver" @dragover="onWorkbenchDragOver" @dragleave="onWorkbenchDragLeave" @drop="onWorkbenchDrop">
    <div class="wb-chrome-head" @mouseenter="cancelHideChrome" @mouseleave="scheduleHideChrome" @focusin="cancelHideChrome" @focusout="scheduleHideChrome">
    <div class="wb-chrome-tabs">
      <div ref="tablistEl" class="wb-chrome-tablist" role="tablist" aria-label="工作台文件">
        <div v-for="file in files" :key="file.key" class="wb-chrome-tab" :class="{ active: file.key === state.active }" role="tab" tabindex="0" :aria-selected="file.key === state.active" :title="file.name" :data-drag-key="file.key" @click="activate(file.key)" @keydown.enter="activate(file.key)" @contextmenu.prevent.stop="openTabMenu(file, $event)">
          <span class="wb-chrome-favicon" :data-kind="badgeKind(file)" aria-hidden="true">
            <svg v-if="file.type === 'blank' || file.type === 'web'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="12" r="8"/><path d="M4 12h16M12 4c2.1 2.2 3.2 5 3.2 8s-1.1 5.8-3.2 8c-2.1-2.2-3.2-5-3.2-8S9.9 6.2 12 4Z"/></svg>
            <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/></svg>
          </span>
          <span class="wb-chrome-name">{{ file.name }}</span>
          <button type="button" class="wb-chrome-close" :aria-label="`关闭 ${file.name}`" @click.stop="closeFile(file.key)">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="m6 6 12 12M18 6 6 18"/></svg>
          </button>
        </div>
      </div>
      <button type="button" class="wb-chrome-add" data-tip="新建标签页" aria-label="新建标签页" @click.stop="newTab">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 5v14M5 12h14"/></svg>
      </button>
      <slot name="tabs-trailing" />
    </div>

    <div class="wb-chrome-toolbar">
      <div class="wb-chrome-nav">
        <button type="button" class="wb-chrome-icon" data-tip="后退" aria-label="后退" :disabled="!canBack" @click="goBack"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5m6-6-6 6 6 6"/></svg></button>
        <button type="button" class="wb-chrome-icon" data-tip="前进" aria-label="前进" :disabled="!canForward" @click="goForward"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14m-6-6 6 6-6 6"/></svg></button>
        <button type="button" class="wb-chrome-icon" :class="{ loading: activeWebState?.loading }" :data-tip="activeWebState?.loading ? '停止加载' : '重新加载'" :aria-label="activeWebState?.loading ? '停止加载' : '重新加载'" :disabled="!activeFile || activeFile.type === 'blank'" @click="reloadActive"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M20 11a8 8 0 1 0-2.3 6.3M20 5v6h-6"/></svg></button>
        <button v-if="projectId > 0" type="button" class="wb-chrome-icon" data-tip="返回项目文件" aria-label="返回项目文件" @click="backToProject"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 10.5 12 4l8 6.5"/><path d="M6 9.5V20h12V9.5"/><path d="M10 20v-5h4v5"/></svg></button>
      </div>
      <div class="wb-chrome-omnibox">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/></svg>
        <template v-if="activeFile && ['blank', 'web'].includes(activeFile.type)">
          <label class="wb-chrome-address-label" :for="addressInputId">网址</label>
          <input :id="addressInputId" ref="addressInput" v-model="addressDraft" class="wb-chrome-address" type="text" name="web-address" inputmode="url" enterkeyhint="go" autocorrect="off" autocapitalize="none" spellcheck="false" autocomplete="off" aria-autocomplete="list" :aria-expanded="addressDropVisible ? 'true' : 'false'" :placeholder="searchPlaceholder" @input="onAddressInput" @focus="onAddressFocus" @blur="onAddressBlur" @keydown.down.prevent="highlightSuggestion(1)" @keydown.up.prevent="highlightSuggestion(-1)" @keydown.enter="onAddressEnter" @keydown="onAddressKeydown" @contextmenu.prevent="openAddressMenu">
        </template>
        <input v-else-if="activeFile" :value="displayPath" class="wb-chrome-address wb-chrome-address-path" type="text" readonly :title="displayPath" aria-label="当前文件路径" @focus="$event.target.select()" @keydown="onAddressKeydown" @contextmenu.prevent="openAddressMenu">
        <span v-else :title="displayPath">{{ displayPath }}</span>
        <button v-if="activeFile && ['asset', 'literature'].includes(activeFile.type) && /\.pdf$/i.test(activeFile.name)" type="button" class="wb-chrome-icon" data-tip="编辑 PDF：标注、页面整理、导出、OCR" aria-label="编辑 PDF" @click="openPdfTools">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.6 19.4l1.1-4.1L15.8 5.2a2.05 2.05 0 0 1 2.9 0l.1.1a2.05 2.05 0 0 1 0 2.9L8.7 18.3z"/><path d="M14.3 6.7l3 3"/></svg>
        </button>
        <button v-if="activeFile?.type === 'web'" type="button" class="wb-chrome-icon wb-password-key-btn" :class="{ on: passwordMenuOpen, 'has-accounts': passwordAccounts.items.length > 0 }" data-tip="密码与自动填充" aria-label="密码与自动填充" :aria-expanded="passwordMenuOpen" @click.stop="togglePasswordPanel">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="15" r="4"/><path d="m10.8 12.2 8.2-8.2M15 7l2 2M18 4l2 2"/></svg>
        </button>
        <span class="wb-chrome-omnibox-divider" aria-hidden="true"></span>
        <button type="button" class="wb-chrome-icon star" :class="{ on: activeBookmarked }" data-tip="收藏当前文件" aria-label="收藏当前文件" :aria-pressed="activeBookmarked" :disabled="!activeFile || activeFile.type === 'blank'" @click="toggleBookmark"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="m12 4 2.4 4.9 5.4.8-3.9 3.8.9 5.4-4.8-2.5-4.8 2.5.9-5.4L4.2 9.7l5.4-.8Z"/></svg></button>
        <div v-if="addressDropVisible" class="wb-address-drop" role="listbox" aria-label="地址建议" @mousedown.prevent>
          <button v-for="(suggestion, index) in addressSuggestions" :key="`${index}:${suggestion.url}`" type="button" role="option" class="wb-address-item" :class="{ 'is-active': index === addressActiveIndex }" :aria-selected="index === addressActiveIndex" @pointerenter="addressActiveIndex = index" @click="pickSuggestion(suggestion)">
            <span class="wb-address-fav" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8"/><path d="M4 12h16M12 4c2.1 2.2 3.2 5 3.2 8s-1.1 5.8-3.2 8c-2.1-2.2-3.2-5-3.2-8S9.9 6.2 12 4Z"/></svg></span>
            <span class="wb-address-copy">
              <strong :title="suggestion.title">{{ suggestion.title }}</strong>
              <small :title="suggestion.url">{{ suggestion.display }}</small>
            </span>
          </button>
        </div>
      </div>
      <div class="wb-chrome-actions">
        <button v-if="canSaveToLiterature" type="button" class="wb-chrome-icon" :disabled="savingLiterature" data-tip="保存到文献库（⌘⇧S）" aria-label="保存到文献库" @click="openSavePopover" data-save-literature><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M4 6H2v14a2 2 0 0 0 2 2h14v-2H4V6Zm16-4H8a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2Zm-1 9h-4v4h-2v-4H9V9h4V5h2v4h4v2Z"/></svg></button>
        <button type="button" class="wb-chrome-icon" data-tip="在 Finder 中显示" aria-label="在 Finder 中显示" :disabled="!activeFile || !['asset', 'literature', 'local', 'dir'].includes(activeFile.type)" @click="systemAction('reveal')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/></svg></button>
        <button type="button" class="wb-chrome-icon" :data-tip="activeFile?.type === 'web' ? '在 Google Chrome 中打开' : '用系统应用打开'" :aria-label="activeFile?.type === 'web' ? '在 Google Chrome 中打开' : '用系统应用打开'" :disabled="!activeFile || activeFile.type === 'blank'" @click="systemAction('open')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M14 4h6v6M20 4l-8 8M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5"/></svg></button>
        <div class="wb-more-wrap">
          <button type="button" class="wb-chrome-icon" data-tip="更多" aria-label="更多" @click.stop="moreOpen = !moreOpen"><svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg></button>
          <div v-if="moreOpen" class="wb-more-menu" @click.stop>
            <button type="button" @click="openHistory">网页历史</button>
            <button type="button" @click="openSettings('search')">浏览器设置…</button>
            <button type="button" @click="openPasswordSettings">已保存密码…</button>
            <button v-if="homepage" type="button" @click="openHomepage">打开主页</button>
            <button type="button" :disabled="!activeFile || activeFile.type === 'blank'" @click="reloadActive">重新加载</button>
            <button type="button" :disabled="!files.length" @click="closeAll">关闭全部标签</button>
          </div>
        </div>
      </div>
    </div>

    </div>

    <div v-if="autoChrome && !chromeRevealed" class="wb-auto-chrome-trigger" aria-hidden="true" @mouseenter="revealChrome"></div>

    <p v-if="notice" class="bp-error wb-browser-notice" role="alert">{{ notice }}</p>
    <p v-if="toast" class="wb-browser-toast" role="status">{{ toast }}</p>

    <div v-if="bookmarksOpen" class="wb-bookmarks-bar" role="toolbar" aria-label="书签栏" @contextmenu.prevent="openBarMenu($event)" @pointerleave="onBarPointerLeave">
      <div ref="barScrollEl" class="wb-bookmarks-bar-scroll" :class="{ 'is-drop-target': dragOverFolder === '' && barDrag }" @dragover="onContainerDragOver('', $event)" @dragleave="onRootDragLeave" @drop="dropOnContainer('', $event)">
        <template v-for="folder in rootBarFolders" :key="`folder:${folder.id}`">
          <div class="wb-bm-bar-folder wb-bm-local-folder" :class="[intoIndicator(folder.id), { 'is-drop-target': dragOverFolder === folder.id, 'wb-bm-bar-hidden': hiddenBarFolderIds.has(folder.id) }]" :data-bar-folder="folder.id" @click.stop @pointerenter="hoverBarFolderKey(folder.id, $event)" @dragover="onFolderRowDragOver(folder, $event)" @dragleave="onFolderDragLeave(folder.id, $event)" @drop="dropOnFolder(folder, $event)">
            <input v-if="folderEditingId === folder.id" v-model="folderEditDraft" class="wb-bookmark-rename wb-bm-folder-rename" type="text" :aria-label="`重命名文件夹 ${folder.name}`" @keydown.enter.prevent="commitFolderRename(folder)" @keydown.esc.prevent.stop="cancelFolderRename" @blur="commitFolderRename(folder)" @click.stop>
            <button v-else type="button" class="wb-bm-bar-item is-folder" :class="{ 'is-dragging': isFolderDragging(folder) }" draggable="true" :aria-expanded="openBarFolder === folder.id" :title="folder.name" @click="toggleBarFolderKey(folder.id, $event)" @contextmenu.prevent.stop="openFolderMenu(folder, $event)" @dragstart="onLocalFolderDragStart(folder, $event)" @dragend="onBarDragEnd">
              <svg class="wb-bm-folder-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/></svg>
              <span class="wb-bm-bar-label">{{ folder.name }}</span>
            </button>
          </div>
        </template>
        <template v-for="file in rootLocalBookmarks" :key="`local:${file.key}`">
          <input v-if="bookmarkEditingKey === file.key" v-model="bookmarkEditDraft" class="wb-bookmark-rename wb-bm-rename" type="text" :aria-label="`重命名书签 ${file.name}`" @keydown.enter.prevent="commitBookmarkRename(file)" @keydown.esc.prevent.stop="cancelBookmarkRename" @blur="commitBookmarkRename(file)" @click.stop>
          <button v-else type="button" class="wb-bm-bar-item" :class="[dropIndicator(`row:${file.key}`), { 'is-dragging': isLocalDragging(file), 'wb-bm-bar-hidden': hiddenBarBookmarkKeys.has(file.key) }]" :data-bar-bookmark="file.key" draggable="true" :title="file.type === 'web' ? `${file.name} — ${file.url || ''}` : file.name" @click="openBookmark(file)" @contextmenu.prevent.stop="openBookmarkMenu(file, $event)" @dragstart="onLocalBookmarkDragStart(file, '', $event)" @dragend="onBarDragEnd" @dragover="onBookmarkRowDragOver(file, $event)" @drop="dropOnBookmark(file, '', $event)">
            <span class="wb-bm-favicon" :style="localBookmarkFavicon(file)" aria-hidden="true">{{ localBookmarkLetter(file) }}</span>
            <span class="wb-bm-bar-label">{{ file.name }}</span>
          </button>
        </template>
      </div>
      <div v-if="barOverflow" class="wb-bm-overflow-wrap">
        <button type="button" class="wb-bm-bar-item wb-bm-overflow" :class="{ on: barOverflowOpen }" aria-label="更多书签" title="更多书签" @click.stop="toggleBarOverflow($event)">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 17 5-5-5-5M13 17l5-5-5-5"/></svg>
        </button>
      </div>
    </div>

    <Teleport to="body">
      <div v-if="openBarFolder" class="wb-bm-bar-menu wb-bm-folder-pop" :class="{ 'is-drop-target': dragOverFolder === openBarFolder && barDrag }" :style="{ left: `${barFolderPos.x}px`, top: `${barFolderPos.y}px` }" role="menu" @click.stop @pointerenter="onBarFolderMenuEnter" @pointerleave="onBarFolderMenuLeave" @contextmenu.prevent @dragover="onContainerDragOver(openBarFolder, $event)" @drop="dropOnContainer(openBarFolder, $event)">
        <template v-for="row in popTreeRows" :key="`pop:${row.id}`">
          <template v-if="row.type === 'folder'">
            <div class="wb-bm-tree-folder" :class="intoIndicator(row.folder.id)" @dragover="onFolderRowDragOver(row.folder, $event)" @drop="dropOnFolder(row.folder, $event)">
              <input v-if="folderEditingId === row.folder.id" v-model="folderEditDraft" class="wb-bookmark-rename wb-bm-folder-rename" type="text" :aria-label="`重命名文件夹 ${row.folder.name}`" @keydown.enter.prevent="commitFolderRename(row.folder)" @keydown.esc.prevent.stop="cancelFolderRename" @blur="commitFolderRename(row.folder)" @click.stop>
              <button v-else type="button" class="wb-bm-menu-row is-tree" :style="{ paddingLeft: `${8 + row.depth * 16}px` }" :aria-expanded="row.expanded" @click="toggleTreeFolder('pop', row.folder.id)" @pointerenter="expandTreeFolder('pop', row.folder.id)" @contextmenu.prevent.stop="openFolderMenu(row.folder, $event)">
                <svg class="wb-bm-tree-chev" :class="{ open: row.expanded }" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>
                <svg class="wb-bm-folder-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/></svg>
                <span class="wb-bm-menu-name">{{ row.folder.name }}</span>
                <small v-if="folderHasContents(row.folder.id)" class="wb-bm-tree-count">{{ bookmarksInFolder(row.folder.id).length + foldersUnder(row.folder.id).length }}</small>
              </button>
            </div>
          </template>
          <template v-else>
            <input v-if="bookmarkEditingKey === row.file.key" v-model="bookmarkEditDraft" class="wb-bookmark-rename wb-bm-rename" type="text" :aria-label="`重命名书签 ${row.file.name}`" @keydown.enter.prevent="commitBookmarkRename(row.file)" @keydown.esc.prevent.stop="cancelBookmarkRename" @blur="commitBookmarkRename(row.file)" @click.stop>
            <button v-else type="button" class="wb-bm-menu-row is-url" :class="[dropIndicator(`row:${row.file.key}`), { 'is-dragging': isLocalDragging(row.file) }]" :style="{ paddingLeft: `${8 + row.depth * 16}px` }" draggable="true" :title="row.file.type === 'web' ? `${row.file.name} — ${row.file.url || ''}` : row.file.name" @click="openFromLocalFolder(row.file)" @contextmenu.prevent.stop="openBookmarkMenu(row.file, $event)" @dragstart="onLocalBookmarkDragStart(row.file, row.container, $event)" @dragend="onBarDragEnd" @dragover="onBookmarkRowDragOver(row.file, $event)" @drop="dropOnBookmark(row.file, row.container, $event)">
              <span class="wb-bm-favicon" :style="localBookmarkFavicon(row.file)" aria-hidden="true">{{ localBookmarkLetter(row.file) }}</span>
              <span class="wb-bm-menu-name">{{ row.file.name }}</span>
            </button>
          </template>
        </template>
        <p v-if="!popTreeRows.length" class="wb-bm-menu-empty">空文件夹</p>
      </div>
      <div v-if="barOverflowOpen" class="wb-bm-bar-menu wb-bm-folder-pop wb-bm-overflow-pop" :style="{ left: `${barOverflowPos.x}px`, top: `${barOverflowPos.y}px` }" role="menu" @click.stop @contextmenu.prevent @dragover="onContainerDragOver('', $event)" @drop="dropOnContainer('', $event)">
        <template v-for="row in overflowTreeRows" :key="`of:${row.id}`">
          <template v-if="row.type === 'folder'">
            <div class="wb-bm-tree-folder" :class="intoIndicator(row.folder.id)" @dragover="onFolderRowDragOver(row.folder, $event)" @drop="dropOnFolder(row.folder, $event)">
              <input v-if="folderEditingId === row.folder.id" v-model="folderEditDraft" class="wb-bookmark-rename wb-bm-folder-rename" type="text" :aria-label="`重命名文件夹 ${row.folder.name}`" @keydown.enter.prevent="commitFolderRename(row.folder)" @keydown.esc.prevent.stop="cancelFolderRename" @blur="commitFolderRename(row.folder)" @click.stop>
              <button v-else type="button" class="wb-bm-menu-row is-tree" :style="{ paddingLeft: `${8 + row.depth * 16}px` }" :aria-expanded="row.expanded" @click="toggleTreeFolder('overflow', row.folder.id)" @pointerenter="expandTreeFolder('overflow', row.folder.id)" @contextmenu.prevent.stop="openFolderMenu(row.folder, $event)">
                <svg class="wb-bm-tree-chev" :class="{ open: row.expanded }" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>
                <svg class="wb-bm-folder-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/></svg>
                <span class="wb-bm-menu-name">{{ row.folder.name }}</span>
                <small v-if="folderHasContents(row.folder.id)" class="wb-bm-tree-count">{{ bookmarksInFolder(row.folder.id).length + foldersUnder(row.folder.id).length }}</small>
              </button>
            </div>
          </template>
          <template v-else>
            <input v-if="bookmarkEditingKey === row.file.key" v-model="bookmarkEditDraft" class="wb-bookmark-rename wb-bm-rename" type="text" :aria-label="`重命名书签 ${row.file.name}`" @keydown.enter.prevent="commitBookmarkRename(row.file)" @keydown.esc.prevent.stop="cancelBookmarkRename" @blur="commitBookmarkRename(row.file)" @click.stop>
            <button v-else type="button" class="wb-bm-menu-row is-url" :class="[dropIndicator(`row:${row.file.key}`), { 'is-dragging': isLocalDragging(row.file) }]" :style="{ paddingLeft: `${8 + row.depth * 16}px` }" draggable="true" :title="row.file.type === 'web' ? `${row.file.name} — ${row.file.url || ''}` : row.file.name" @click="openFromLocalFolder(row.file)" @contextmenu.prevent.stop="openBookmarkMenu(row.file, $event)" @dragstart="onLocalBookmarkDragStart(row.file, row.container, $event)" @dragend="onBarDragEnd" @dragover="onBookmarkRowDragOver(row.file, $event)" @drop="dropOnBookmark(row.file, row.container, $event)">
              <span class="wb-bm-favicon" :style="localBookmarkFavicon(row.file)" aria-hidden="true">{{ localBookmarkLetter(row.file) }}</span>
              <span class="wb-bm-menu-name">{{ row.file.name }}</span>
            </button>
          </template>
        </template>
        <p v-if="!overflowTreeRows.length" class="wb-bm-menu-empty">没有书签</p>
      </div>
    </Teleport>

    <div v-if="savePopover.open" class="wb-save-bar">
      <header class="wb-save-head">
        <span>保存到文献库</span>
        <button type="button" aria-label="关闭" @click="closeSavePopover">×</button>
      </header>
      <div v-if="savePopover.loading" class="wb-save-loading">{{ savePopover.mode === 'pdf' ? '正在读取 PDF 信息…' : '正在读取页面信息…' }}</div>
      <div v-else-if="savePopover.error" class="wb-save-error">{{ savePopover.error }}</div>
      <template v-else-if="savePopover.meta">
        <div class="wb-save-preview">
          <span class="wb-save-kind">{{ saveKindLabel(savePopover.meta) }}</span>
          <div class="wb-save-copy">
            <strong>{{ savePopover.meta.title }}</strong>
            <small v-if="savePopover.meta.authors">{{ savePopover.meta.authors }}</small>
            <small>{{ [savePopover.meta.year, savePopover.meta.journal].filter(Boolean).join(' · ') || hostOf(savePopover.meta.url) }}</small>
            <small v-if="savePopover.meta.doi" class="wb-save-doi">DOI {{ savePopover.meta.doi }}</small>
            <small v-if="savePopover.meta.isbn" class="wb-save-doi">ISBN {{ savePopover.meta.isbn }}</small>
          </div>
        </div>
        <label v-if="savePopover.collections.length" class="wb-save-field">
          <span>分类</span>
          <select v-model="savePopover.collectionId">
            <option value="">不分类</option>
            <option v-for="collection in savePopover.collections" :key="collection.id" :value="String(collection.id)">{{ collection.name }}</option>
          </select>
        </label>
        <label v-if="savePopover.hasPdf" class="wb-save-check"><input v-model="savePopover.attachPdf" type="checkbox" :disabled="savePopover.mode === 'pdf'"> 同时保存 PDF 附件</label>
        <footer class="wb-save-actions">
          <button type="button" class="wb-save-cancel" @click="closeSavePopover">取消</button>
          <button type="button" class="wb-save-ok" :disabled="savePopover.saving" @click="confirmSavePopover">{{ savePopover.saving ? '保存中…' : '保存到文献库' }}</button>
        </footer>
      </template>
    </div>

    <div v-if="visiblePasswordPrompt" class="wb-pw-savebar" role="status" data-testid="wb-pw-savebar">
      <svg class="wb-pw-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="15" r="4"/><path d="m10.8 12.2 8.2-8.2M15 7l2 2M18 4l2 2"/></svg>
      <div class="wb-pw-save-copy">
        <strong>{{ visiblePasswordPrompt.kind === 'update' ? '更新已保存的密码？' : '保存密码？' }}</strong>
        <span :title="`${visiblePasswordPrompt.username} · ${visiblePasswordPrompt.origin}`">{{ visiblePasswordPrompt.username || '（无用户名）' }} · {{ visiblePasswordPrompt.host }}</span>
      </div>
      <button type="button" class="wb-pw-btn is-primary" data-action="save-password" @click="resolvePasswordPrompt('save')">{{ visiblePasswordPrompt.kind === 'update' ? '更新密码' : '保存密码' }}</button>
      <button type="button" class="wb-pw-btn is-ghost" data-action="dismiss-password" @click="resolvePasswordPrompt('dismiss')">不保存</button>
      <button type="button" class="wb-pw-never-btn" title="此网站以后不再提示保存密码" @click="resolvePasswordPrompt('never')">永不提示</button>
      <button type="button" class="wb-pw-close-btn" aria-label="关闭保存密码提示" @click="resolvePasswordPrompt('dismiss')">×</button>
    </div>

    <div v-if="passwordMenuOpen && activeFile?.type === 'web'" class="wb-pw-panel" @click.stop>
      <div class="wb-pw-panel-head">
        <span>密码与自动填充<small v-if="passwordAccounts.host"> · {{ passwordAccounts.host }}</small></span>
        <button type="button" class="wb-pw-close-btn" aria-label="关闭密码面板" @click="closePasswordPanel(true)">×</button>
      </div>
      <div v-if="passwordAccounts.items.length" class="wb-pw-list">
        <button v-for="item in passwordAccounts.items" :key="item.id" type="button" class="wb-pw-account" :data-account-id="item.id" :disabled="passwordBusy" @click="fillPasswordAccount(item.id)">
          <span class="wb-pw-avatar" aria-hidden="true">{{ (item.username || '?').slice(0, 1).toUpperCase() }}</span>
          <span class="wb-pw-account-copy">
            <strong>{{ item.username || '（无用户名）' }}</strong>
            <small v-if="!item.exact">来自 {{ item.host }}（同域名账号，点击后填充）</small>
            <small v-else>{{ item.host }}</small>
          </span>
          <span class="wb-pw-fill-label">{{ passwordBusy ? '验证中…' : '填充' }}</span>
        </button>
      </div>
      <p v-else class="wb-pw-empty">{{ passwordAccounts.neverSave ? '此网站已设为「永不保存密码」，可在「管理已保存密码」中恢复提示。' : '此网站还没有已保存的密码。成功登录后会提示保存，也可在设置里手动添加。' }}</p>
      <div class="wb-pw-panel-foot">
        <button type="button" class="wb-pw-manage-btn" @click="openPasswordSettings">管理已保存密码…</button>
      </div>
    </div>

    <div class="wb-chrome-body" :class="{ 'is-under-auto-chrome': autoChrome && chromeRevealed && activeFile?.type === 'web', 'is-web-collapsed': autoChrome && !chromeRevealed && activeFile?.type === 'web' }">
      <div v-if="!files.length" class="wb-chrome-empty">
        <div>
          <h2>还没有打开内容</h2>
          <button type="button" class="bm-btn bm-btn-primary" @click="openPicker">＋ 打开第一个文件</button>
          <button type="button" class="bm-btn bm-btn-ghost" @click="newTab">新建网页标签</button>
        </div>
      </div>
      <div v-else-if="activeFile?.type === 'blank'" class="wb-blank-page">
        <div class="wb-blank-inner">
          <p class="bp-eyebrow">新标签页</p>
          <h2>从这里打开文件或网页</h2>
          <button type="button" class="bm-btn bm-btn-primary" @click="openPicker">打开文件</button>
          <button type="button" class="bm-btn bm-btn-ghost" @click="addressInput?.focus()">输入网址</button>
        </div>
      </div>
      <BrowserPane v-if="activeFile?.type === 'web'" :key="activeFile.key" :project-id="projectId" :file="activeFile" :pane-key="paneKey" :visible="visible && !historyOpen" :paused="browserPaused" @error="notice = $event" />
      <KeepAlive v-else-if="activeFile && activeFile.type !== 'blank'" :max="MAX_WORKBENCH_FILES">
        <WorkbenchPane :key="activeFile.key" :project-id="projectId" :file="activeFile" :pane-key="paneKey" chrome :reload-token="reloadTokens[activeFile.key] || 0" @close="closeFile" />
      </KeepAlive>
    </div>
    <div v-if="dropActive" class="wb-drop-overlay" aria-hidden="true">
      <div class="wb-drop-card">
        <span class="wb-drop-icon">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2Z"/><path d="M12 11v6m0 0-2.4-2.4M12 17l2.4-2.4"/></svg>
        </span>
        <strong>松开在工作台打开</strong>
        <small>支持文件与文件夹</small>
      </div>
    </div>

    <PdfToolsDialog v-if="activeFile && ['asset', 'literature'].includes(activeFile.type)" ref="pdfTools" :project-id="projectId" :file-ref="activeFile.type === 'asset' ? { type: 'asset', assetId: activeFile.assetId } : { type: 'literature', itemId: activeFile.itemId, attachmentId: activeFile.attachmentId }" :name="activeFile.name" @saved="onPdfSaved" />

    <dialog ref="historyDialog" class="bm-modal bp-dialog wb-history" aria-labelledby="wb-history-title" @close="historyOpen = false">
      <header class="bm-modal-header"><h2 id="wb-history-title">项目网页历史</h2><button type="button" class="bm-modal-close" aria-label="关闭" @click="historyDialog.close()">×</button></header>
      <div v-if="!webHistory.length" class="bp-empty">还没有网页访问记录</div>
      <ol v-else class="wb-history-list">
        <li v-for="entry in webHistory" :key="entry.url">
          <button type="button" @click="openHistoryEntry(entry)">
            <strong>{{ entry.title }}</strong>
            <small>{{ entry.url }}</small>
            <time :datetime="new Date(entry.lastVisitedAt).toISOString()">{{ dateTime(entry.lastVisitedAt) }} · {{ entry.visitCount }} 次</time>
          </button>
        </li>
      </ol>
      <footer class="bm-modal-footer"><span class="wb-history-note">仅当前项目 · 最多 200 条</span><button type="button" class="bm-btn bm-btn-ghost" :disabled="!webHistory.length" @click="clearHistory">清空历史</button><button type="button" class="bm-btn bm-btn-ghost" @click="historyDialog.close()">关闭</button></footer>
    </dialog>

    <dialog ref="picker" class="bm-modal bp-dialog wb-picker" aria-labelledby="wb-picker-title" @keydown="pickerKeydown" @close="pickerClosed">
      <header class="bm-modal-header wb-picker-head">
        <h2 id="wb-picker-title">打开文件到工作台</h2>
        <button type="button" class="bm-modal-close" aria-label="关闭" @click="picker.close()">×</button>
      </header>
      <div class="wb-picker-finder bp-asset-finder">
        <section class="bp-finder" aria-label="项目文件与文献附件">
          <aside class="bp-finder-sidebar" aria-label="项目文档与文献">
            <section class="bp-finder-side-section">
              <div class="bp-finder-side-head"><h2 class="bp-finder-side-title">项目文档</h2></div>
              <button type="button" class="bp-finder-source" :class="{ active: pickerSection === 'assets' && pickerSourceId === null }" :aria-pressed="pickerSection === 'assets' && pickerSourceId === null" @click="pickerShowAll">
                <span class="bp-finder-folder-icon is-root" aria-hidden="true"><svg viewBox="0 0 16 16"><rect x="2.4" y="2.4" width="4.7" height="4.7" rx="1.2"/><rect x="8.9" y="2.4" width="4.7" height="4.7" rx="1.2" opacity=".55"/><rect x="2.4" y="8.9" width="4.7" height="4.7" rx="1.2" opacity=".55"/><rect x="8.9" y="8.9" width="4.7" height="4.7" rx="1.2"/></svg></span>
                <span>全部来源</span>
              </button>
              <button v-for="source in pickerSources" :key="source.id" type="button" class="bp-finder-source" :class="{ active: pickerSection === 'assets' && pickerSourceId === source.id }" :aria-pressed="pickerSection === 'assets' && pickerSourceId === source.id" :title="source.path" @click="pickerOpenSource(source)">
                <span class="bp-finder-folder-icon" aria-hidden="true"><svg v-if="source.kind === 'directory'" viewBox="0 0 16 16"><path d="M1.6 3.9c0-.7.6-1.3 1.3-1.3h2.9l1.5 1.7h5.4c.7 0 1.3.6 1.3 1.3v6.1c0 .7-.6 1.3-1.3 1.3H2.9c-.7 0-1.3-.6-1.3-1.3Z"/></svg><svg v-else viewBox="0 0 16 16"><path d="M4 1.7h5.1L13.3 5.9v8c0 .4-.3.7-.7.7H4c-.4 0-.7-.3-.7-.7V2.4c0-.4.3-.7.7-.7Z" opacity=".9"/><path d="M9.1 2v3.9h3.9" fill="none" stroke="#fff" stroke-width=".9" opacity=".8"/></svg></span>
                <span>{{ source.name }}</span>
                <span class="bp-dot" :class="source.state === 'partial' ? 'available' : source.state"></span>
              </button>
              <p v-if="!pickerSources.length && !pickerLoading" class="bp-finder-side-empty">这个项目还没有挂载目录或文件来源。</p>
            </section>
            <section class="bp-finder-side-section">
              <div class="bp-finder-side-head"><p class="bp-eyebrow">文献</p></div>
              <button type="button" class="bp-finder-source" :class="{ active: pickerSection === 'literature' }" :aria-pressed="pickerSection === 'literature'" @click="pickerShowLiterature">
                <span class="bp-finder-folder-icon" aria-hidden="true"><svg viewBox="0 0 16 16"><path d="M4 1.7h5.1L13.3 5.9v8c0 .4-.3.7-.7.7H4c-.4 0-.7-.3-.7-.7V2.4c0-.4.3-.7.7-.7Z" opacity=".9"/><path d="M9.1 2v3.9h3.9" fill="none" stroke="#fff" stroke-width=".9" opacity=".8"/></svg></span>
                <span>文献附件</span>
                <span class="wb-picker-side-count">{{ pickerLiterature.length }}</span>
              </button>
            </section>
          </aside>
          <div class="bp-finder-content">
            <header class="bp-finder-toolbar">
              <div class="bp-finder-nav">
                <button type="button" class="bp-finder-tool" title="返回上一级" aria-label="返回上一级" :disabled="!pickerCanGoUp" @click="pickerGoUp"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="m5 14.5 7-7 7 7"/></svg></button>
              </div>
              <div class="bp-finder-breadcrumb" aria-label="当前位置">
                <template v-for="(crumb, index) in pickerBreadcrumbs" :key="crumb.key">
                  <span v-if="index" aria-hidden="true">›</span>
                  <button v-if="!crumb.current" type="button" :title="`回到 ${crumb.name}`" @click="pickerGoCrumb(crumb)">{{ crumb.name }}</button>
                  <button v-else type="button" aria-current="location" class="wb-picker-crumb-current">{{ crumb.name }}</button>
                </template>
              </div>
              <label class="bp-finder-search wb-picker-search">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 4 4"/></svg>
                <input v-model="pickerSearch" type="search" placeholder="搜索文件、文献…" aria-label="搜索文件或文献附件" autofocus>
                <button v-if="pickerSearch" type="button" title="清除搜索" aria-label="清除搜索" @click="pickerClearSearch">×</button>
              </label>
            </header>
            <p v-if="pickerNotice" class="bp-notice wb-picker-notice" role="status">{{ pickerNotice }}</p>
            <div class="bp-finder-main">
              <section class="bp-finder-list" aria-label="文件列表">
                <div class="bp-finder-list-body">
                  <div ref="pickerWrap" class="bp-finder-table-wrap wb-picker-table-wrap" tabindex="0">
                    <table v-if="pickerDisplayRows.length" class="bp-finder-table">
                      <colgroup><col><col style="width: 82px"><col style="width: 100px"><col style="width: 122px"></colgroup>
                      <thead>
                        <tr>
                          <th scope="col" class="bp-col-name" :class="{ sorted: pickerSort.key === 'name' }" :aria-sort="pickerSort.key === 'name' ? (pickerSort.direction === 'asc' ? 'ascending' : 'descending') : 'none'"><button type="button" class="bp-finder-sort" @click="pickerSortBy('name')">名称 <span aria-hidden="true">{{ pickerSortArrow('name') }}</span></button></th>
                          <th scope="col" class="bp-col-size" :class="{ sorted: pickerSort.key === 'size' }" :aria-sort="pickerSort.key === 'size' ? (pickerSort.direction === 'asc' ? 'ascending' : 'descending') : 'none'"><button type="button" class="bp-finder-sort" @click="pickerSortBy('size')">大小 <span aria-hidden="true">{{ pickerSortArrow('size') }}</span></button></th>
                          <th scope="col" class="bp-col-kind" :class="{ sorted: pickerSort.key === 'kind' }" :aria-sort="pickerSort.key === 'kind' ? (pickerSort.direction === 'asc' ? 'ascending' : 'descending') : 'none'"><button type="button" class="bp-finder-sort" @click="pickerSortBy('kind')">种类 <span aria-hidden="true">{{ pickerSortArrow('kind') }}</span></button></th>
                          <th scope="col" class="bp-col-time" :class="{ sorted: pickerSort.key === 'modified' }" :aria-sort="pickerSort.key === 'modified' ? (pickerSort.direction === 'asc' ? 'ascending' : 'descending') : 'none'"><button type="button" class="bp-finder-sort" @click="pickerSortBy('modified')">修改时间 <span aria-hidden="true">{{ pickerSortArrow('modified') }}</span></button></th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr v-for="row in pickerDisplayRows" :key="row.key" :class="{ selected: pickerSelectedKey === row.key }" @click="pickerSelectedKey = row.key" @dblclick="pickerActivate(row)">
                          <td class="bp-col-name">
                            <span class="bp-finder-name" role="button" tabindex="0" :title="row.type === 'folder' ? (row.source?.path ? `${row.source.path}${row.path ? '/' + row.path : ''}` : row.name) : `${row.literature ? row.literature.title + ' · ' : ''}${row.file?.path || row.name} · 双击在工作台打开`" @click="pickerSelectedKey = row.key" @dblclick="pickerActivate(row)">
                              <span v-if="row.type === 'folder'" class="bp-finder-folder-icon" aria-hidden="true"><svg viewBox="0 0 16 16"><path d="M1.6 3.9c0-.7.6-1.3 1.3-1.3h2.9l1.5 1.7h5.4c.7 0 1.3.6 1.3 1.3v6.1c0 .7-.6 1.3-1.3 1.3H2.9c-.7 0-1.3-.6-1.3-1.3Z"/></svg></span>
                              <img v-else-if="typeof row.file?.id === 'number' && pickerIcons[row.file.id]" class="bp-file-icon" :src="pickerIcons[row.file.id]" alt="">
                              <span v-else class="bp-file-glyph" :style="fileGlyph(row.file).style" aria-hidden="true">{{ fileGlyph(row.file).label }}</span>
                              <span>{{ row.name }}</span>
                            </span>
                          </td>
                          <td class="bp-col-size bp-mono">{{ pickerCell(row, 'size') }}</td>
                          <td class="bp-col-kind">{{ pickerCell(row, 'kind') }}</td>
                          <td class="bp-col-time bp-mono">{{ pickerCell(row, 'modified') }}</td>
                        </tr>
                      </tbody>
                    </table>
                    <div v-else class="bp-empty bp-finder-empty">
                      <template v-if="pickerLoading">正在读取…</template>
                      <template v-else-if="pickerError">{{ pickerError }}</template>
                      <template v-else-if="pickerSearch.trim()">没有匹配的文件</template>
                      <template v-else-if="pickerSection === 'literature'">还没有带附件的文献</template>
                      <template v-else-if="!pickerSources.length">这个项目还没有挂载目录</template>
                      <template v-else>此文件夹暂无文件</template>
                    </div>
                  </div>
                </div>
                <footer class="bp-finder-status bp-finder-addressbar" role="navigation" aria-label="当前路径">
                  <span class="bp-finder-address-home" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M4 7h16v12H4zM4 7l3-3h5l2 3"/></svg></span>
                  <div class="bp-finder-address-path">
                    <template v-for="(crumb, index) in pickerBreadcrumbs" :key="`path-${crumb.key}`">
                      <span v-if="index" class="bp-finder-address-sep" aria-hidden="true">›</span>
                      <button v-if="!crumb.current" type="button" class="bp-finder-address-seg" :title="`跳转到 ${crumb.name}`" @click="pickerGoCrumb(crumb)">{{ crumb.name }}</button>
                      <span v-else class="bp-finder-address-seg is-current" aria-current="location">{{ crumb.name }}</span>
                    </template>
                  </div>
                  <div class="bp-finder-status-side">
                    <span>{{ pickerDisplayRows.length < pickerDisplayTotal ? `显示前 ${pickerDisplayRows.length} / 共 ${pickerDisplayTotal} 项` : `${pickerDisplayTotal} 项` }}</span>
                  </div>
                </footer>
              </section>
            </div>
          </div>
        </section>
      </div>
      <footer class="bm-modal-footer wb-picker-foot">
        <button type="button" class="bm-btn bm-btn-ghost" @click="picker.close()">关闭</button>
      </footer>
    </dialog>

    <div v-if="tabMenu.visible && tabMenu.file" class="wb-tab-menu bp-cmenu" :style="{ left: `${tabMenu.x}px`, top: `${tabMenu.y}px` }" role="menu" aria-label="标签页操作" @click.stop @contextmenu.prevent>
      <button v-if="projectId > 0 && paneScope === 'main'" type="button" @click="openTabInClone">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="5" width="16" height="14" rx="2.2"/><path d="M12 5v14"/></svg>
        <span>在右侧分身中打开</span>
      </button>
      <button v-else-if="projectId > 0" type="button" @click="openTabInMain">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="5" width="16" height="14" rx="2.2"/><path d="M12 5v14"/></svg>
        <span>在主工作台打开</span>
      </button>
      <button v-if="projectId > 0 && isTexRef(tabMenu.file)" type="button" @click="openTabInLatex">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M8 13h8M8 17h5"/></svg>
        <span>在 LaTeX 中打开</span>
      </button>
      <button v-if="tabMenu.file.type === 'asset'" type="button" @click="revealTabInAssets">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/><circle cx="11.5" cy="13" r="2.6"/><path d="m13.6 15.1 2.1 2.1"/></svg>
        <span>在资产界面中显示</span>
      </button>
      <div class="bp-overview-menu-divider" role="separator"></div>
      <button type="button" @click="closeTabFromMenu">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6.5 6.5 11 11M17.5 6.5l-11 11"/></svg>
        <span>关闭标签</span>
      </button>
    </div>
    <Teleport to="body">
    <div v-if="bookmarkMenu.visible && (bookmarkMenu.file || bookmarkMenu.chrome)" class="wb-tab-menu bp-cmenu wb-bookmark-menu" :style="{ left: `${bookmarkMenu.x}px`, top: `${bookmarkMenu.y}px` }" role="menu" aria-label="收藏操作" @click.stop @contextmenu.prevent>
      <button type="button" @click="openBookmarkFromMenu">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>
        <span>打开</span>
      </button>
      <template v-if="bookmarkMenu.file">
        <button type="button" @click="startBookmarkRename">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.6 19.4l1.1-4.1L15.8 5.2a2.05 2.05 0 0 1 2.9 0l.1.1a2.05 2.05 0 0 1 0 2.9L8.7 18.3z"/><path d="M14.3 6.7l3 3"/></svg>
          <span>重命名</span>
        </button>
        <div class="bp-overview-menu-divider" role="separator"></div>
        <button type="button" class="is-danger" @click="removeBookmarkFromMenu">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V5h6v2M6.5 7l.8 12.2a1.4 1.4 0 0 0 1.4 1.3h6.6a1.4 1.4 0 0 0 1.4-1.3L17.5 7M10 11v6M14 11v6"/></svg>
          <span>删除</span>
        </button>
      </template>
      <button v-else type="button" @click="copyChromeBookmarkFromMenu">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8.5" y="8.5" width="11" height="11" rx="2.2"/><path d="M15.5 8.5V6.8a2.2 2.2 0 0 0-2.2-2.2H6.8a2.2 2.2 0 0 0-2.2 2.2v6.5a2.2 2.2 0 0 0 2.2 2.2h1.7"/></svg>
        <span>复制网址</span>
      </button>
    </div>
    <div v-if="barMenu.visible" class="wb-tab-menu bp-cmenu wb-bm-bar-menu-context" :style="{ left: `${barMenu.x}px`, top: `${barMenu.y}px` }" role="menu" aria-label="书签栏操作" @click.stop @contextmenu.prevent>
      <button type="button" @click="createBookmarkFolder">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/><path d="M12 11v5M9.5 13.5h5"/></svg>
        <span>新建文件夹</span>
      </button>
    </div>
    <div v-if="folderMenu.visible && folderMenu.folder" class="wb-tab-menu bp-cmenu wb-bm-folder-menu" :style="{ left: `${folderMenu.x}px`, top: `${folderMenu.y}px` }" role="menu" aria-label="文件夹操作" @click.stop @contextmenu.prevent>
      <button type="button" @click="createSubfolder(folderMenu.folder)">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/><path d="M12 11v5M9.5 13.5h5"/></svg>
        <span>新建子文件夹</span>
      </button>
      <button type="button" @click="startFolderRename(folderMenu.folder)">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.6 19.4l1.1-4.1L15.8 5.2a2.05 2.05 0 0 1 2.9 0l.1.1a2.05 2.05 0 0 1 0 2.9L8.7 18.3z"/><path d="M14.3 6.7l3 3"/></svg>
        <span>重命名</span>
      </button>
      <div class="bp-overview-menu-divider" role="separator"></div>
      <button type="button" class="is-danger" @click="removeFolderFromMenu">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V5h6v2M6.5 7l.8 12.2a1.4 1.4 0 0 0 1.4 1.3h6.6a1.4 1.4 0 0 0 1.4-1.3L17.5 7M10 11v6M14 11v6"/></svg>
        <span>删除文件夹</span>
      </button>
    </div>
    </Teleport>
    <div v-if="addressMenu.visible" class="wb-address-menu bp-cmenu" :style="{ left: `${addressMenu.x}px`, top: `${addressMenu.y}px` }" role="menu" @click.stop @contextmenu.prevent>
      <button type="button" @click="copyAddress">复制<span class="wb-address-menu-key">⌘C</span></button>
      <button v-if="activeFile" type="button" @click="copyFullAddress">{{ activeFile.type === 'web' ? '复制网址' : '复制完整路径' }}</button>
      <button v-if="activeFile && activeFile.type !== 'web'" type="button" @click="copyAddressFileName">复制文件名</button>
      <template v-if="activeFile && ['asset', 'literature'].includes(activeFile.type)">
        <span class="wb-address-menu-sep" aria-hidden="true"></span>
        <button type="button" @click="revealAddress">在 Finder 中显示</button>
      </template>
    </div>

    <BrowserSettingsDialog ref="settingsDialog" @saved="onSettingsSaved" @imported="onChromeImported" @open="settingsOpen = true" @close="settingsOpen = false" />
  </div>
</template>


<style scoped>
.bp-workbench { position: relative; }
.wb-chrome-head { display: flex; flex-direction: column; flex: none; min-width: 0; }
.wb-drop-overlay { position: absolute; inset: 0; z-index: 80; display: grid; place-items: center; padding: 16px; border: 1px dashed color-mix(in srgb, var(--bm-accent-blue) 52%, transparent); border-radius: inherit; background: color-mix(in srgb, var(--bm-accent-blue) 9%, var(--bm-bg-card)); pointer-events: none; }
.wb-drop-card { display: flex; flex-direction: column; align-items: center; gap: 4px; max-width: 240px; padding: 16px 20px; border: 1px solid color-mix(in srgb, var(--bm-accent-blue) 42%, var(--bm-border-default)); border-radius: 13px; background: var(--bm-bg-card); color: var(--bm-text-primary); text-align: center; box-shadow: var(--bm-shadow-md); }
.wb-drop-icon { display: grid; place-items: center; width: 36px; height: 36px; margin-bottom: 2px; border-radius: 10px; background: color-mix(in srgb, var(--bm-accent-blue) 12%, var(--bm-bg-card)); color: var(--bm-accent-blue-hover); }
.wb-drop-icon svg { width: 21px; height: 21px; }
.wb-drop-card strong { font-size: 12.5px; font-weight: 600; line-height: 1.45; }
.wb-drop-card small { color: var(--bm-text-tertiary); font-size: 10.5px; line-height: 1.4; }
.bp-workbench.is-auto-chrome .wb-chrome-head {
  position: absolute; top: 0; left: 0; right: 0; z-index: 30;
  transform: translateY(-100%); opacity: 0; pointer-events: none;
  transition: transform 220ms cubic-bezier(.22, 1, .36, 1), opacity 140ms ease;
  box-shadow: 0 10px 24px rgb(0 0 0 / .12);
}
.bp-workbench.is-auto-chrome.chrome-revealed .wb-chrome-head { transform: translateY(0); opacity: 1; pointer-events: auto; }
.wb-auto-chrome-trigger { position: absolute; top: 0; left: 0; right: 0; height: 10px; z-index: 31; }
.wb-chrome-body.is-under-auto-chrome { padding-top: 88px; }
.wb-chrome-body.is-web-collapsed { padding-top: 24px; }
@media (prefers-reduced-motion: reduce) { .bp-workbench.is-auto-chrome .wb-chrome-head { transition: none; } }
</style>
