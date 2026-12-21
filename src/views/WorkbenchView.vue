<script setup>
import { computed, inject, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import WorkbenchPane from '../components/workbench/WorkbenchPane.vue'
import BrowserPane from '../components/workbench/BrowserPane.vue'
import BrowserSettingsDialog from '../components/workbench/BrowserSettingsDialog.vue'
import PdfToolsDialog from '../components/pdf/PdfToolsDialog.vue'
import { dateTime, errorMessage, fileSize } from '../stores/project-store'
import { MAX_WORKBENCH_FILES, useWorkbenchStore } from '../stores/workbench-store'
import { useThemeStore } from '../stores/theme-store'
import { normalizeWebUrl } from '../utils/web-tab.mjs'
import { QUOTE_CHAT_EVENT, buildQuoteMessage } from '../utils/quote-to-chat.mjs'
import { createFloatingTabDrag } from '../utils/tab-drag.mjs'
import { requestAssetFocus } from '../utils/asset-focus.mjs'
import { assetTypeLabel, parentAssetPath } from '../utils/asset-browser.mjs'
import { filterAssetRows, parseAssetQuery, sortRows as sortPickerRows } from '../../electron/shared/asset-query.mjs'
import { fileGlyph } from '../utils/file-glyph.mjs'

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
const addressMenu = ref({ visible: false, x: 0, y: 0 })
const tabMenu = ref({ visible: false, x: 0, y: 0, file: null })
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
const historyDialog = ref(null)
const historyOpen = ref(false)
const settingsDialog = ref(null)
const settingsOpen = ref(false)
const browserSettings = ref(null)
const chromeState = ref({ profile: '', bookmarks: [], tree: [], settingsManaged: false, importedAt: 0, syncedAt: 0 })
const bookmarkSearch = ref('')
const expandedBookmarkFolders = ref(new Set())
const bookmarkFoldersInitialized = ref(false)
const savingLiterature = ref(false)
const savePopover = ref({ open: false, loading: false, error: '', meta: null, hasPdf: false, collections: [], collectionId: '', attachPdf: true, saving: false, key: '' })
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
const browserPaused = computed(() => settingsOpen.value || themeMenuOpen.value || addressMenu.value.visible || bookmarksOpen.value || moreOpen.value || savePopover.value.open)
const activeWebState = computed(() => activeFile.value?.type === 'web' ? (webStates.value[activeFile.value.key] || {}) : null)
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
const bookmarkTotal = computed(() => bookmarks.value.length + chromeBookmarks.value.length)
const filteredLocalBookmarks = computed(() => {
  const needle = bookmarkSearch.value.trim().toLocaleLowerCase()
  return bookmarks.value.filter(file => !needle || `${file.name || ''} ${file.url || ''}`.toLocaleLowerCase().includes(needle))
})
function countFolder(node) {
  if (!node) return 0
  if (node.type === 'url') return 1
  return (node.children || []).reduce((sum, child) => sum + countFolder(child), 0)
}
function isBookmarkFolderOpen(path) {
  return expandedBookmarkFolders.value.has(path)
}
function toggleBookmarkFolder(path) {
  const next = new Set(expandedBookmarkFolders.value)
  if (next.has(path)) next.delete(path)
  else next.add(path)
  expandedBookmarkFolders.value = next
}
function ensureBookmarkRoots(tree) {
  if (bookmarkFoldersInitialized.value) return
  const next = new Set()
  for (const root of tree || []) next.add(`/${root.name}`)
  expandedBookmarkFolders.value = next
  bookmarkFoldersInitialized.value = true
}
const bookmarkRows = computed(() => {
  const needle = bookmarkSearch.value.trim().toLocaleLowerCase()
  const rows = []
  if (needle) {
    for (const item of chromeBookmarks.value) {
      if (!`${item.name || ''} ${item.url || ''} ${item.folder || ''}`.toLocaleLowerCase().includes(needle)) continue
      rows.push({ key: `url:${item.url}:${rows.length}`, type: 'url', depth: 0, item })
      if (rows.length >= 300) break
    }
    return rows
  }
  const walk = (nodes, depth, parentPath) => {
    for (const node of nodes || []) {
      if (!node) continue
      if (node.type === 'folder') {
        const path = `${parentPath}/${node.name}`
        rows.push({ key: `folder:${path}`, type: 'folder', depth, path, node })
        if (isBookmarkFolderOpen(path)) walk(node.children, depth + 1, path)
      } else if (node.type === 'url') {
        rows.push({ key: `url:${node.url}:${rows.length}`, type: 'url', depth, item: node })
      }
    }
  }
  walk(chromeTree.value, 0, '')
  return rows
})
const searchEngineName = computed(() => (browserSettings.value?.engines || []).find(item => item.id === browserSettings.value?.searchEngine)?.name || 'Google')
const searchPlaceholder = computed(() => `搜索 ${searchEngineName.value} 或输入网址`)
const homepage = computed(() => browserSettings.value?.homepage || '')
const addressListId = computed(() => `wb-address-list-${props.projectId}`)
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
    return [{ url, title: suggestionTitle(entry) }]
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
  try {
    chromeState.value = await window.electronAPI.browser.imports.state()
    ensureBookmarkRoots(chromeState.value.tree)
  } catch { /* 没有导入过 Chrome 数据 */ }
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
  if (!file || file.type !== 'web') return
  if (savePopover.value.open && savePopover.value.key === file.key) { closeSavePopover(); return }
  savePopover.value = { open: true, loading: true, error: '', meta: null, hasPdf: false, collections: [], collectionId: '', attachPdf: true, saving: false, key: file.key }
  try {
    const [preview, collections] = await Promise.all([
      window.electronAPI.browser.previewLiterature(props.projectId, file.key),
      window.electronAPI.listLiteratureCollections(props.projectId).catch(() => [])
    ])
    if (!savePopover.value.open || savePopover.value.key !== file.key) return
    savePopover.value.meta = preview?.meta || null
    savePopover.value.hasPdf = Boolean(preview?.hasPdf)
    savePopover.value.collections = Array.isArray(collections) ? collections : []
  } catch (failure) {
    if (savePopover.value.open) savePopover.value.error = cleanError(failure)
  } finally {
    if (savePopover.value.open) savePopover.value.loading = false
  }
}
async function confirmSavePopover() {
  const pop = savePopover.value
  if (!pop.meta || pop.saving) return
  pop.saving = true
  pop.error = ''
  try {
    const result = await window.electronAPI.browser.saveLiterature(props.projectId, pop.key, {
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
  const text = buildQuoteMessage({
    text: payload.text,
    source: { kind: 'web', title: payload.title || file.name || '', url: payload.url || file.url || '' }
  })
  if (!text) return
  const accepted = window.dispatchEvent(new CustomEvent(QUOTE_CHAT_EVENT, {
    detail: { projectId: props.projectId, paneKey: paneScope.value, text },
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
function onAddressInput() {
  addressActiveIndex.value = -1
}
function highlightSuggestion(offset) {
  const suggestions = addressSuggestions.value
  if (!suggestions.length) return
  addressActiveIndex.value = (addressActiveIndex.value + offset + suggestions.length) % suggestions.length
  addressDraft.value = suggestions[addressActiveIndex.value].url
}
function onAddressEnter(event) {
  if (event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  const suggestion = addressSuggestions.value[addressActiveIndex.value]
  if (suggestion) addressDraft.value = suggestion.url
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

function closeTabMenu() {
  if (!tabMenu.value.visible) return
  tabMenu.value = { visible: false, x: 0, y: 0, file: null }
}
function openTabMenu(file, event) {
  if (!file) return
  moreOpen.value = false
  addressMenu.value.visible = false
  const rows = 2 + (file.type === 'asset' ? 1 : 0)
  const height = 16 + rows * 32
  tabMenu.value = {
    visible: true,
    file,
    x: Math.max(6, Math.min(event.clientX, window.innerWidth - 232)),
    y: Math.max(6, Math.min(event.clientY, window.innerHeight - height))
  }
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
function onDocumentClick(event) {
  if (!event.target.closest('.wb-more-wrap')) moreOpen.value = false
  if (!event.target.closest('.wb-address-menu')) addressMenu.value.visible = false
  if (!event.target.closest('.wb-tab-menu')) closeTabMenu()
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
  if (event.key === 'Escape') closeTabMenu()
  if (handlePaneZoomShortcut(event)) return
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
  unsubscribeBrowserNotice = window.electronAPI.browser.onNotice(message => {
    if (/^缩放 /.test(String(message || ''))) showToast(message)
    else notice.value = message
  })
  unsubscribeBrowserAction = window.electronAPI.browser.onAction(onBrowserAction)
  unsubscribeBrowserQuote = window.electronAPI.browser.onQuote?.(onBrowserQuote) || null
  unsubscribeChromeState = window.electronAPI.browser.onImportState(state => {
    chromeState.value = state
    ensureBookmarkRoots(state.tree)
  })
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
  unsubscribeBrowserNotice?.()
  unsubscribeBrowserAction?.()
  unsubscribeBrowserQuote?.()
  unsubscribeChromeState?.()
  clearTimeout(toastTimer)
  document.removeEventListener('click', onDocumentClick)
  window.removeEventListener('keydown', onWorkbenchKeydown)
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
  bookmarksOpen.value = activeFile.value?.type === 'blank'
}, { immediate: true })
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
      <button type="button" class="wb-chrome-add" title="新建标签页" aria-label="新建标签页" @click.stop="newTab">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 5v14M5 12h14"/></svg>
      </button>
    </div>

    <div class="wb-chrome-toolbar">
      <div class="wb-chrome-nav">
        <button type="button" class="wb-chrome-icon" title="后退" aria-label="后退" :disabled="!canBack" @click="goBack"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5m6-6-6 6 6 6"/></svg></button>
        <button type="button" class="wb-chrome-icon" title="前进" aria-label="前进" :disabled="!canForward" @click="goForward"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14m-6-6 6 6-6 6"/></svg></button>
        <button type="button" class="wb-chrome-icon" :class="{ loading: activeWebState?.loading }" :title="activeWebState?.loading ? '停止加载' : '重新加载'" :aria-label="activeWebState?.loading ? '停止加载' : '重新加载'" :disabled="!activeFile || activeFile.type === 'blank'" @click="reloadActive"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M20 11a8 8 0 1 0-2.3 6.3M20 5v6h-6"/></svg></button>
        <button type="button" class="wb-chrome-icon" title="返回项目文件" aria-label="返回项目文件" @click="backToProject"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 10.5 12 4l8 6.5"/><path d="M6 9.5V20h12V9.5"/><path d="M10 20v-5h4v5"/></svg></button>
      </div>
      <div class="wb-chrome-omnibox">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/></svg>
        <template v-if="activeFile && ['blank', 'web'].includes(activeFile.type)">
          <label class="wb-chrome-address-label" :for="addressInputId">网址</label>
          <input :id="addressInputId" ref="addressInput" v-model="addressDraft" class="wb-chrome-address" type="text" name="web-address" inputmode="url" enterkeyhint="go" autocorrect="off" autocapitalize="none" spellcheck="false" autocomplete="off" :list="addressListId" :placeholder="searchPlaceholder" @input="onAddressInput" @keydown.down.prevent="highlightSuggestion(1)" @keydown.up.prevent="highlightSuggestion(-1)" @keydown.enter="onAddressEnter" @keydown="onAddressKeydown" @contextmenu.prevent="openAddressMenu">
          <datalist :id="addressListId">
            <option v-for="suggestion in addressSuggestions" :key="suggestion.url" :value="suggestion.url" :label="suggestion.title"></option>
          </datalist>
        </template>
        <input v-else-if="activeFile" :value="displayPath" class="wb-chrome-address wb-chrome-address-path" type="text" readonly :title="displayPath" aria-label="当前文件路径" @focus="$event.target.select()" @keydown="onAddressKeydown" @contextmenu.prevent="openAddressMenu">
        <span v-else :title="displayPath">{{ displayPath }}</span>
        <button v-if="activeFile && ['asset', 'literature'].includes(activeFile.type) && /\.pdf$/i.test(activeFile.name)" type="button" class="wb-chrome-icon" title="编辑 PDF：标注、页面整理、导出、OCR" aria-label="编辑 PDF" @click="openPdfTools">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.6 19.4l1.1-4.1L15.8 5.2a2.05 2.05 0 0 1 2.9 0l.1.1a2.05 2.05 0 0 1 0 2.9L8.7 18.3z"/><path d="M14.3 6.7l3 3"/></svg>
        </button>
        <span class="wb-chrome-omnibox-divider" aria-hidden="true"></span>
        <button type="button" class="wb-chrome-icon star" :class="{ on: activeBookmarked }" title="收藏当前文件" aria-label="收藏当前文件" :aria-pressed="activeBookmarked" :disabled="!activeFile || activeFile.type === 'blank'" @click="toggleBookmark"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="m12 4 2.4 4.9 5.4.8-3.9 3.8.9 5.4-4.8-2.5-4.8 2.5.9-5.4L4.2 9.7l5.4-.8Z"/></svg></button>
        <button type="button" class="wb-chrome-icon wb-bookmarks-toggle" :class="{ on: bookmarksOpen }" :title="bookmarksOpen ? '隐藏收藏' : '显示收藏'" aria-label="收藏" :aria-pressed="bookmarksOpen" :disabled="!bookmarkTotal" @click="bookmarksOpen = !bookmarksOpen"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M7 4.5h10a1 1 0 0 1 1 1V19l-6-3.6L6 19V5.5a1 1 0 0 1 1-1Z"/><path d="m9.5 9.5 2.5 2.5 2.5-2.5" stroke-linecap="round"/></svg></button>
      </div>
      <div class="wb-chrome-actions">
        <button v-if="activeFile?.type === 'web'" type="button" class="wb-chrome-icon" :disabled="savingLiterature" title="保存到文献库（⌘⇧S）" aria-label="保存到文献库" @click="openSavePopover" data-save-literature><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M4 6H2v14a2 2 0 0 0 2 2h14v-2H4V6Zm16-4H8a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2Zm-1 9h-4v4h-2v-4H9V9h4V5h2v4h4v2Z"/></svg></button>
        <button type="button" class="wb-chrome-icon" title="在 Finder 中显示" aria-label="在 Finder 中显示" :disabled="!activeFile || !['asset', 'literature', 'local', 'dir'].includes(activeFile.type)" @click="systemAction('reveal')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/></svg></button>
        <button type="button" class="wb-chrome-icon" :title="activeFile?.type === 'web' ? '在 Google Chrome 中打开' : '用系统应用打开'" :aria-label="activeFile?.type === 'web' ? '在 Google Chrome 中打开' : '用系统应用打开'" :disabled="!activeFile || activeFile.type === 'blank'" @click="systemAction('open')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M14 4h6v6M20 4l-8 8M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5"/></svg></button>
        <button type="button" class="wb-chrome-icon" title="浏览器设置" aria-label="浏览器设置" @click="openSettings('search')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="12" r="3.1"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1 1.55V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.11-1.55 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.55-1H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.6 9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-1.55V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1 1.55 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.4 9c.14.36.48.6.87.6H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51 1Z"/></svg></button>
        <div class="wb-more-wrap">
          <button type="button" class="wb-chrome-icon" title="更多" aria-label="更多" @click.stop="moreOpen = !moreOpen"><svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg></button>
          <div v-if="moreOpen" class="wb-more-menu" @click.stop>
            <button type="button" @click="openHistory">网页历史</button>
            <button type="button" @click="openSettings('search')">浏览器设置…</button>
            <button type="button" @click="openSettings('chrome')">浏览器收藏夹与设置…</button>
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

    <div v-if="bookmarksOpen && bookmarkTotal" class="wb-bookmarks-panel">
      <header class="wb-bookmarks-head">
        <span class="wb-bookmarks-title">收藏</span>
        <input v-model="bookmarkSearch" type="search" class="wb-chromebooks-search" placeholder="搜索本地与导入的收藏" aria-label="搜索收藏">
        <button type="button" class="wb-chromebooks-settings" @click="openSettings('chrome')">导入设置</button>
      </header>
      <div class="wb-bookmarks-body">
        <section v-if="filteredLocalBookmarks.length" class="wb-bookmarks-section">
          <h3 class="wb-bookmarks-sect">本地收藏 <small>{{ filteredLocalBookmarks.length }}</small></h3>
          <div class="wb-bookmarks-local">
            <button v-for="file in filteredLocalBookmarks" :key="file.key" type="button" class="wb-bookmark-chip" :title="file.name" @click="openBookmark(file)">
              <span class="wb-chrome-badge" :data-kind="badgeKind(file)">{{ extension(file) }}</span>{{ file.name }}
            </button>
          </div>
        </section>
        <section v-if="bookmarkRows.length" class="wb-bookmarks-section">
          <h3 class="wb-bookmarks-sect">导入的收藏 <small>{{ chromeBookmarks.length }}</small><em v-if="chromeState.profile">{{ chromeState.profile }}</em></h3>
          <div class="wb-bookmarks-tree">
            <template v-for="row in bookmarkRows" :key="row.key">
              <button v-if="row.type === 'folder'" type="button" class="wb-bookmarks-folder" :style="{ paddingLeft: `${8 + row.depth * 16}px` }" :aria-expanded="isBookmarkFolderOpen(row.path)" @click="toggleBookmarkFolder(row.path)">
                <svg class="wb-bookmarks-chev" :class="{ open: isBookmarkFolderOpen(row.path) }" viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>
                <span class="wb-bookmarks-folder-name">{{ row.node.name }}</span>
                <small>{{ countFolder(row.node) }}</small>
              </button>
              <button v-else type="button" class="wb-bookmarks-row" :style="{ paddingLeft: `${8 + row.depth * 16}px` }" :title="row.item.url" @click="openChromeBookmark(row.item)">
                <span class="wb-chromebooks-dot" aria-hidden="true">{{ (row.item.name || hostOf(row.item.url)).slice(0, 1).toUpperCase() }}</span>
                <span class="wb-chromebooks-copy"><strong>{{ row.item.name }}</strong><small>{{ row.item.folder }} · {{ hostOf(row.item.url) }}</small></span>
              </button>
            </template>
          </div>
        </section>
        <p v-if="!filteredLocalBookmarks.length && !bookmarkRows.length" class="wb-chromebooks-empty">没有匹配的收藏</p>
      </div>
      <footer class="wb-chromebooks-foot">本地 {{ bookmarks.length }} 个<span v-if="chromeBookmarks.length"> · 「{{ chromeState.profile }}」{{ chromeBookmarks.length }} 个 · 自动单向同步</span><span v-else> · 可在浏览器设置中导入 Chrome / Edge 收藏夹</span></footer>
    </div>

    <div v-if="savePopover.open" class="wb-save-bar">
      <header class="wb-save-head">
        <span>保存到文献库</span>
        <button type="button" aria-label="关闭" @click="closeSavePopover">×</button>
      </header>
      <div v-if="savePopover.loading" class="wb-save-loading">正在读取页面信息…</div>
      <div v-else-if="savePopover.error" class="wb-save-error">{{ savePopover.error }}</div>
      <template v-else-if="savePopover.meta">
        <div class="wb-save-preview">
          <span class="wb-save-kind">{{ savePopover.meta.journal ? '期刊文章' : '网页' }}</span>
          <div class="wb-save-copy">
            <strong>{{ savePopover.meta.title }}</strong>
            <small v-if="savePopover.meta.authors">{{ savePopover.meta.authors }}</small>
            <small>{{ [savePopover.meta.year, savePopover.meta.journal].filter(Boolean).join(' · ') || hostOf(savePopover.meta.url) }}</small>
            <small v-if="savePopover.meta.doi" class="wb-save-doi">DOI {{ savePopover.meta.doi }}</small>
          </div>
        </div>
        <label v-if="savePopover.collections.length" class="wb-save-field">
          <span>分类</span>
          <select v-model="savePopover.collectionId">
            <option value="">不分类</option>
            <option v-for="collection in savePopover.collections" :key="collection.id" :value="String(collection.id)">{{ collection.name }}</option>
          </select>
        </label>
        <label v-if="savePopover.hasPdf" class="wb-save-check"><input v-model="savePopover.attachPdf" type="checkbox"> 同时保存 PDF 附件</label>
        <footer class="wb-save-actions">
          <button type="button" class="wb-save-cancel" @click="closeSavePopover">取消</button>
          <button type="button" class="wb-save-ok" :disabled="savePopover.saving" @click="confirmSavePopover">{{ savePopover.saving ? '保存中…' : '保存到文献库' }}</button>
        </footer>
      </template>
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
                    <span>双击打开</span>
                    <span>{{ pickerDisplayRows.length < pickerDisplayTotal ? `显示前 ${pickerDisplayRows.length} / 共 ${pickerDisplayTotal} 项` : `${pickerDisplayTotal} 项` }}</span>
                  </div>
                </footer>
              </section>
            </div>
          </div>
        </section>
      </div>
      <footer class="bm-modal-footer wb-picker-foot">
        <span class="wb-picker-hint">单击选中，双击文件打开到工作台；双击文件夹进入。↑↓ 选择，Enter 打开。</span>
        <button type="button" class="bm-btn bm-btn-ghost" @click="picker.close()">关闭</button>
      </footer>
    </dialog>

    <div v-if="tabMenu.visible && tabMenu.file" class="wb-tab-menu bp-cmenu" :style="{ left: `${tabMenu.x}px`, top: `${tabMenu.y}px` }" role="menu" aria-label="标签页操作" @click.stop @contextmenu.prevent>
      <button v-if="paneScope === 'main'" type="button" @click="openTabInClone">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="5" width="16" height="14" rx="2.2"/><path d="M12 5v14"/></svg>
        <span>在右侧分身中打开</span>
      </button>
      <button v-else type="button" @click="openTabInMain">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="5" width="16" height="14" rx="2.2"/><path d="M12 5v14"/></svg>
        <span>在主工作台打开</span>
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
    <div v-if="addressMenu.visible" class="wb-address-menu bp-cmenu" :style="{ left: `${addressMenu.x}px`, top: `${addressMenu.y}px` }" role="menu" @click.stop @contextmenu.prevent>
      <button type="button" @click="copyAddress">复制<span class="wb-address-menu-key">⌘C</span></button>
      <button v-if="activeFile" type="button" @click="copyFullAddress">{{ activeFile.type === 'web' ? '复制网址' : '复制完整路径' }}</button>
      <button v-if="activeFile && activeFile.type !== 'web'" type="button" @click="copyAddressFileName">复制文件名</button>
      <template v-if="activeFile && ['asset', 'literature'].includes(activeFile.type)">
        <span class="wb-address-menu-sep" aria-hidden="true"></span>
        <button type="button" @click="revealAddress">在 Finder 中显示</button>
      </template>
    </div>

    <BrowserSettingsDialog ref="settingsDialog" @saved="onSettingsSaved" @open="settingsOpen = true" @close="settingsOpen = false" />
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
