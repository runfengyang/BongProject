<script setup>
import { computed, defineAsyncComponent, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import PdfViewer from './PdfViewer.vue'
import CodeViewer from './CodeViewer.vue'
const DocxViewer = defineAsyncComponent(() => import('./DocxViewer.vue'))
const XlsxViewer = defineAsyncComponent(() => import('./XlsxViewer.vue'))
const PptxViewer = defineAsyncComponent(() => import('./PptxViewer.vue'))
import SheetViewer from './SheetViewer.vue'
import { QUOTE_CHAT_EVENT, buildQuoteMessage, lineRangeFromText } from '../../utils/quote-to-chat.mjs'
import { useWorkbenchStore } from '../../stores/workbench-store'
import { dateTime, fileSize } from '../../stores/project-store'
import { onLiveChange } from '../../utils/live-sync.mjs'


const props = defineProps({ projectId: { type: Number, required: true }, file: { type: Object, required: true }, paneKey: { type: String, default: 'main' }, reloadToken: { type: Number, default: 0 }, activationToken: { type: Number, default: 0 } })
const store = useWorkbenchStore()
const paneScope = computed(() => props.paneKey === 'clone' ? 'clone' : 'main')
const loading = ref(true)
const htmlSource = ref(false)
const error = ref('')
const payload = ref(null)
const htmlRevision = ref(0)
let token = 0

const imageUrl = computed(() => payload.value?.type === 'image' ? `data:${payload.value.mime};base64,${payload.value.data}` : '')
const CODE_EXTENSIONS = new Set(['.py', '.r', '.do', '.ado', '.m', '.jl', '.c', '.cpp', '.h', '.rs', '.js', '.mjs', '.ts', '.tsx', '.jsx', '.sql', '.sh', '.zsh'])
const isCode = computed(() => payload.value?.type === 'text' && CODE_EXTENSIONS.has(String(payload.value.ext || '').toLowerCase()))

async function load({ silent = false } = {}) {
  const current = ++token
  if (!silent) {
    loading.value = true
    error.value = ''
    payload.value = null
    htmlSource.value = false
  }
  try {
    const result = await window.electronAPI.readWorkbenchFile(props.projectId, { type: props.file.type, assetId: props.file.assetId, itemId: props.file.itemId, attachmentId: props.file.attachmentId, path: props.file.path })
    if (current !== token) return
    if (silent) htmlRevision.value += 1
    payload.value = result
    error.value = ''
  } catch (failure) {
    if (current === token) error.value = String(failure?.message || failure).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
  } finally {
    if (current === token) loading.value = false
  }
}
watch(() => [props.file.key, props.reloadToken], () => load(), { immediate: true })

const viewRoot = ref(null)
const resolvedPath = ref('')
let pathToken = 0
watch(() => [props.file?.key, props.file?.type], async () => {
  const current = ++pathToken
  resolvedPath.value = ''
  const file = props.file
  if (!file || ['web', 'blank'].includes(file.type)) return
  if (file.type === 'local' || file.type === 'dir') { resolvedPath.value = file.path || ''; return }
  if (!window.electronAPI?.resolveWorkbenchFile) return
  try {
    const ref = { type: file.type, assetId: file.assetId, itemId: file.itemId, attachmentId: file.attachmentId }
    const resolved = await window.electronAPI.resolveWorkbenchFile(props.projectId, ref)
    if (current === pathToken && resolved?.path) resolvedPath.value = resolved.path
  } catch { /* 来源暂不可用时退回文件名 */ }
}, { immediate: true })

const viewActive = ref(true)
const staleRefresh = ref(false)
let watchId = ''
let watchToken = 0
let selfSaveUntil = 0
let offPathChanged = null
let offLiveAsset = null
let offLiveLiterature = null
let offSelfSave = null

function releasePathWatcher() {
  const id = watchId
  watchId = ''
  if (id && window.electronAPI?.unwatchWorkbenchPath) Promise.resolve(window.electronAPI.unwatchWorkbenchPath(id)).catch(() => {})
}
async function syncPathWatcher() {
  const current = ++watchToken
  releasePathWatcher()
  const target = resolvedPath.value
  if (!target || !window.electronAPI?.watchWorkbenchPath) return
  const kind = props.file?.type === 'dir' ? 'dir' : 'file'
  try {
    const result = await window.electronAPI.watchWorkbenchPath(target, kind)
    if (current !== watchToken) {
      if (result?.id && window.electronAPI?.unwatchWorkbenchPath) Promise.resolve(window.electronAPI.unwatchWorkbenchPath(result.id)).catch(() => {})
      return
    }
    watchId = result?.id || ''
  } catch { /* 文件监听不可用时继续支持手动刷新 */ }
}
function reloadAfterChange() {
  if (viewActive.value) load({ silent: true })
  else staleRefresh.value = true
}
function onWorkbenchPathChanged(payload) {
  if (!payload || !watchId || payload.id !== watchId) return
  if (Date.now() < selfSaveUntil) return
  reloadAfterChange()
}
function onWorkbenchFileSaved(event) {
  const detail = event?.detail || {}
  if (Number(detail.projectId) !== props.projectId) return
  if (detail.fileKey && detail.fileKey !== props.file.key) return
  if (detail.paneKey === props.paneKey) { selfSaveUntil = Date.now() + 3000; return }
  if (detail.pending) return
  refreshWorkbenchRef()
}
function onOwnLiveChange(entity) {
  if (Date.now() < selfSaveUntil) return
  if (entity === 'assets' && props.file?.type === 'asset') refreshWorkbenchRef()
  if (entity === 'literature' && props.file?.type === 'literature') refreshWorkbenchRef()
}
let refreshLiveTimer = null
function refreshWorkbenchRef() {
  clearTimeout(refreshLiveTimer)
  refreshLiveTimer = setTimeout(async () => {
    refreshLiveTimer = null
    const file = props.file
    if (!file || !['asset', 'literature'].includes(file.type)) return
    try {
      const resolved = await window.electronAPI.resolveWorkbenchFile(props.projectId, { type: file.type, assetId: file.assetId, itemId: file.itemId, attachmentId: file.attachmentId })
      if (resolved?.path && resolved.path !== resolvedPath.value) resolvedPath.value = resolved.path
    } catch { /* 读取时会显示具体错误 */ }
    reloadAfterChange()
  }, 60)
}
watch([resolvedPath, () => props.file?.type], () => { syncPathWatcher() }, { immediate: true })

async function openDirEntry(entry) {
  if (!entry) return
  if (entry.isDirectory) {
    await store.open(props.projectId, { type: 'dir', path: entry.path, name: entry.name }, paneScope.value)
    return
  }
  let file = null
  try {
    const resolved = await window.electronAPI.resolveAssetPath(props.projectId, entry.path)
    if (resolved?.type === 'asset') file = resolved
  } catch { /* 不在项目来源内的本地文件按本地文件打开 */ }
  if (!file) file = { type: 'local', path: entry.path, name: entry.name }
  await store.open(props.projectId, file, paneScope.value)
}
function dirEntryKind(entry) {
  if (entry.isDirectory) return 'DIR'
  const name = entry.name || ''
  const index = name.lastIndexOf('.')
  return index > 0 ? name.slice(index + 1).toUpperCase().slice(0, 4) : 'FILE'
}
const sourceLabel = computed(() => resolvedPath.value || props.file?.path || payload.value?.name || props.file?.name || '')

const quoteMenu = ref({ visible: false, x: 0, y: 0 })
const quoteNotice = ref('')
let quoteDetail = null
let quoteNoticeTimer = null

function hideQuoteMenu() {
  if (quoteMenu.value.visible) quoteMenu.value = { ...quoteMenu.value, visible: false }
}
function showQuoteNotice(message) {
  quoteNotice.value = message
  clearTimeout(quoteNoticeTimer)
  quoteNoticeTimer = setTimeout(() => { quoteNotice.value = ''; quoteNoticeTimer = null }, 2600)
}
function elementOf(node) {
  return node?.nodeType === 1 ? node : node?.parentElement || null
}
function textBefore(codeRoot, node, offset) {
  const range = document.createRange()
  range.selectNodeContents(codeRoot)
  try { range.setEnd(node, offset) } catch { return '' }
  return range.toString()
}
function selectionQuoteDetail(selection) {
  const range = selection.getRangeAt(0)
  const raw = selection.toString()
  if (!raw.trim()) return null
  const startEl = elementOf(range.startContainer)
  const endEl = elementOf(range.endContainer)
  const codeEl = startEl?.closest?.('.wb-code-pre')
  let source
  if (codeEl && viewRoot.value?.contains(codeEl)) {
    const lines = lineRangeFromText(
      textBefore(codeEl, range.startContainer, range.startOffset),
      textBefore(codeEl, range.endContainer, range.endOffset)
    )
    source = { kind: 'code', label: sourceLabel.value, ...lines }
  } else {
    const pageEl = startEl?.closest?.('.wb-pdf-page')
    if (pageEl && viewRoot.value?.contains(pageEl)) {
      const pageEndEl = endEl?.closest?.('.wb-pdf-page') || pageEl
      const first = Number(pageEl.dataset.page) || 1
      const last = Number(pageEndEl.dataset.page) || first
      source = { kind: 'pdf', label: sourceLabel.value, page: Math.min(first, last), endPage: Math.max(first, last) }
    } else {
      source = { kind: 'file', label: sourceLabel.value }
    }
  }
  return { text: raw, source }
}
function openQuoteMenu(event, detail) {
  quoteDetail = detail
  quoteMenu.value = {
    visible: true,
    x: Math.max(8, Math.min(event.clientX, window.innerWidth - 200)),
    y: Math.max(8, Math.min(event.clientY, window.innerHeight - 92))
  }
}
function onQuoteContextMenu(event) {
  const root = viewRoot.value
  const selection = window.getSelection?.()
  if (!root || !selection || selection.isCollapsed || !selection.rangeCount) return
  if (!root.contains(selection.anchorNode) || !root.contains(selection.focusNode)) return
  if (elementOf(selection.anchorNode)?.closest?.('.wb-pdf-scroll')) return
  const detail = selectionQuoteDetail(selection)
  if (!detail) return
  event.preventDefault()
  openQuoteMenu(event, detail)
}
function onDocumentPointerDown(event) {
  if (!quoteMenu.value.visible) return
  if (event.target instanceof Element && event.target.closest('.wb-quote-menu')) return
  hideQuoteMenu()
}
function onQuoteKeydown(event) {
  if (event.key === 'Escape') hideQuoteMenu()
}
function dispatchQuote(detail) {
  const text = buildQuoteMessage(detail)
  if (!text) return
  const accepted = window.dispatchEvent(new CustomEvent(QUOTE_CHAT_EVENT, {
    detail: {
      projectId: props.projectId,
      paneKey: props.paneKey,
      text,
      rawText: String(detail?.text || ''),
      source: detail?.source ? { ...detail.source } : null
    },
    cancelable: true
  }))
  if (!accepted) showQuoteNotice('请先在另一侧打开 AI 对话')
}
function quoteSelectionToChat() {
  const detail = quoteDetail
  hideQuoteMenu()
  if (!detail) return
  dispatchQuote(detail)
  window.getSelection()?.removeAllRanges()
}
function copyQuoteSelection() {
  const detail = quoteDetail
  hideQuoteMenu()
  if (!detail) return
  try {
    if (window.electronAPI?.writeClipboardText) window.electronAPI.writeClipboardText(detail.text)
    else navigator.clipboard?.writeText(detail.text)
  } catch { /* 剪贴板不可用时静默 */ }
}
function quotePdfSelection(payload) {
  if (!payload?.text) return
  dispatchQuote({
    text: payload.text,
    source: { kind: 'pdf', label: sourceLabel.value, page: payload.page, endPage: payload.endPage }
  })
}

onMounted(() => {
  viewRoot.value?.addEventListener('contextmenu', onQuoteContextMenu)
  viewRoot.value?.addEventListener('scroll', hideQuoteMenu, true)
  document.addEventListener('pointerdown', onDocumentPointerDown)
  document.addEventListener('keydown', onQuoteKeydown)
  offPathChanged = window.electronAPI?.onWorkbenchPathChanged?.(onWorkbenchPathChanged) || null
  offSelfSave = window.electronAPI ? onSelfSaveEvent() : null
  offLiveAsset = onLiveChange(props.projectId, 'assets', () => onOwnLiveChange('assets'))
  offLiveLiterature = onLiveChange(props.projectId, 'literature', () => onOwnLiveChange('literature'))
})
function onSelfSaveEvent() {
  window.addEventListener('bp:workbench-file-saved', onWorkbenchFileSaved)
  return () => window.removeEventListener('bp:workbench-file-saved', onWorkbenchFileSaved)
}
onActivated(() => {
  viewActive.value = true
  if (staleRefresh.value) {
    staleRefresh.value = false
    if (!loading.value) load({ silent: true })
  }
})
onDeactivated(() => {
  viewActive.value = false
  hideQuoteMenu()
})
onBeforeUnmount(() => {
  viewRoot.value?.removeEventListener('contextmenu', onQuoteContextMenu)
  viewRoot.value?.removeEventListener('scroll', hideQuoteMenu, true)
  document.removeEventListener('pointerdown', onDocumentPointerDown)
  document.removeEventListener('keydown', onQuoteKeydown)
  offPathChanged?.()
  offPathChanged = null
  offSelfSave?.()
  offSelfSave = null
  offLiveAsset?.()
  offLiveAsset = null
  offLiveLiterature?.()
  offLiveLiterature = null
  watchToken += 1
  clearTimeout(refreshLiveTimer)
  refreshLiveTimer = null
  releasePathWatcher()
  clearTimeout(quoteNoticeTimer)
  quoteNoticeTimer = null
  quoteNotice.value = ''
  hideQuoteMenu()
  token += 1
})
</script>

<template>
  <div ref="viewRoot" class="wb-file-view">
    <div v-if="loading" class="wb-viewer-status">正在读取文件…</div>
    <div v-else-if="error" class="wb-viewer-status wb-viewer-error">{{ error }}</div>
    <template v-else-if="payload">
      <div v-if="payload.type === 'dir'" class="wb-dir-view">
        <header class="wb-dir-head">
          <span class="wb-dir-title" :title="payload.path">{{ payload.name }}</span>
          <span class="wb-dir-count">{{ payload.entries.length }} 项</span>
        </header>
        <p v-if="!payload.entries.length" class="wb-dir-empty">这个文件夹是空的</p>
        <div v-else class="wb-dir-list" role="list">
          <button v-for="entry in payload.entries" :key="entry.path" type="button" class="wb-dir-row" role="listitem" :title="entry.path" @click="openDirEntry(entry)">
            <span class="wb-dir-icon" :class="{ folder: entry.isDirectory }" aria-hidden="true">{{ dirEntryKind(entry) }}</span>
            <span class="wb-dir-name">{{ entry.name }}</span>
            <span class="wb-dir-meta">{{ entry.isDirectory ? '—' : fileSize(Number(entry.size) || 0) }}</span>
            <span class="wb-dir-meta">{{ entry.modifiedAt ? dateTime(entry.modifiedAt) : '—' }}</span>
          </button>
        </div>
      </div>
      <PdfViewer v-else-if="payload.type === 'pdf'" :data="payload.data" :activation-token="activationToken" :project-id="projectId" :file-path="file.path || payload.path || ''" @quote="quotePdfSelection" />
      <DocxViewer v-else-if="payload.type === 'docx'" :data="payload.data" :name="payload.name" :project-id="projectId" :file="file" :pane-key="paneKey" :file-key="file.key" :read-only="Boolean(payload.legacy)" />
      <XlsxViewer v-else-if="payload.type === 'xlsx'" :data="payload.data" :name="payload.name" :project-id="projectId" :file="file" :pane-key="paneKey" :file-key="file.key" />
      <PptxViewer v-else-if="payload.type === 'pptx'" :data="payload.data" :name="payload.name" :project-id="projectId" :file="file" :pane-key="paneKey" :file-key="file.key" />
      <SheetViewer v-else-if="payload.type === 'sheet'" :data="payload.data" :name="payload.name" />
      <div v-else-if="payload.type === 'image'" class="wb-image"><img :src="imageUrl" :alt="payload.name"></div>
      <div v-else-if="payload.type === 'html'" class="wb-html">
        <iframe v-if="!htmlSource" :key="htmlRevision" :src="payload.url" class="wb-html-frame" sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-downloads" title="网页预览"></iframe>
        <div v-else class="wb-text"><pre>{{ payload.text }}</pre></div>
        <button type="button" class="wb-html-toggle" @click="htmlSource = !htmlSource">{{ htmlSource ? '预览' : '源码' }}</button>
      </div>
      <CodeViewer v-else-if="isCode" :text="payload.text" :name="payload.name" :ext="payload.ext" />
      <div v-else-if="payload.type === 'text'" class="wb-text"><pre>{{ payload.text }}</pre></div>
      <div v-else class="wb-unsupported"><strong>暂时不能内嵌预览</strong><span>{{ payload.name }}</span><p>这类文件请用系统应用打开。</p></div>
    </template>
    <Teleport to="body">
      <div v-if="quoteMenu.visible" class="bp-overview-menu wb-quote-menu bp-cmenu" :style="{ left: `${quoteMenu.x}px`, top: `${quoteMenu.y}px` }" role="menu" @click.stop @contextmenu.prevent>
        <button type="button" class="bp-overview-menu-item" role="menuitem" @click="copyQuoteSelection">复制</button>
        <button type="button" class="bp-overview-menu-item" role="menuitem" @click="quoteSelectionToChat">引用到 AI 对话</button>
      </div>
      <div v-if="quoteNotice" class="wb-quote-notice" role="status">{{ quoteNotice }}</div>
    </Teleport>
  </div>
</template>

<style scoped>
.wb-file-view { height: 100%; min-height: 0; overflow: hidden; background: var(--bm-bg-page); }
.wb-viewer-status { display: grid; place-items: center; height: 100%; padding: 20px; color: var(--bm-text-secondary); font-size: 12px; text-align: center; }
.wb-viewer-error { color: var(--bm-accent-danger); }
.wb-html { position: relative; height: 100%; min-height: 0; background: #fff; }
.wb-html-frame { display: block; width: 100%; height: 100%; border: 0; background: #fff; }
.wb-html-toggle { position: absolute; right: 12px; bottom: 12px; height: 26px; padding: 0 10px; border: 1px solid rgba(0, 0, 0, .12); border-radius: 999px; background: rgba(255, 255, 255, .94); color: #444; font-size: 11px; box-shadow: 0 2px 8px rgba(0, 0, 0, .12); }
.wb-image { display: grid; place-items: center; height: 100%; padding: 16px; overflow: auto; background: #ecece7; }
.wb-image img { display: block; max-width: 100%; max-height: 100%; object-fit: contain; box-shadow: 0 2px 9px rgba(45, 48, 42, .12); }
.wb-text { height: 100%; overflow: auto; background: #fcfcf9; }
.wb-text pre { margin: 0; padding: 12px 14px; color: #3d4e44; font: 11px/1.7 var(--bm-font-mono); white-space: pre-wrap; overflow-wrap: anywhere; tab-size: 2; }
.wb-dir-view { display: flex; flex-direction: column; height: 100%; min-height: 0; background: var(--bm-bg-card); }
.wb-dir-head { display: flex; align-items: baseline; gap: 8px; flex: none; padding: 10px 14px 8px; border-bottom: 1px solid var(--bm-border-subtle); }
.wb-dir-title { min-width: 0; overflow: hidden; color: var(--bm-text-primary); font-size: 13px; font-weight: 650; text-overflow: ellipsis; white-space: nowrap; }
.wb-dir-count { flex: none; color: var(--bm-text-muted); font-size: 11px; }
.wb-dir-empty { margin: 24px 0; color: var(--bm-text-muted); font-size: 12px; text-align: center; }
.wb-dir-list { flex: 1; min-height: 0; overflow-y: auto; padding: 4px 6px 10px; }
.wb-dir-row { display: grid; grid-template-columns: 34px minmax(0, 1fr) 76px 118px; align-items: center; gap: 8px; width: 100%; padding: 5px 8px; border: 0; border-radius: 5px; background: transparent; text-align: left; }
.wb-dir-row:hover, .wb-dir-row:focus-visible { background: var(--bm-bg-hover); }
.wb-dir-icon { display: grid; place-items: center; width: 30px; height: 18px; border-radius: 3px; background: var(--bm-bg-hover); color: var(--bm-text-secondary); font: 650 7px/1 var(--bm-font-data); letter-spacing: .02em; }
.wb-dir-icon.folder { background: color-mix(in srgb, #b7791f 14%, var(--bm-bg-card)); color: #8a5a12; }
.wb-dir-name { min-width: 0; overflow: hidden; color: var(--bm-text-primary); font-size: 12.5px; text-overflow: ellipsis; white-space: nowrap; }
.wb-dir-meta { overflow: hidden; color: var(--bm-text-muted); font: 10.5px var(--bm-font-data); text-overflow: ellipsis; white-space: nowrap; }
.wb-unsupported { display: grid; justify-items: center; align-content: center; gap: 5px; height: 100%; color: var(--bm-text-secondary); text-align: center; font-size: 12px; }
.wb-unsupported strong { color: var(--bm-text-primary); font-size: 15px; }
.wb-quote-notice { position: fixed; left: 50%; bottom: 28px; z-index: 1301; transform: translateX(-50%); padding: 8px 14px; border-radius: 999px; background: color-mix(in srgb, var(--bm-text-primary) 88%, transparent); color: #fff; font: 12px var(--bm-font-ui); box-shadow: 0 8px 22px rgb(0 0 0 / .18); }
</style>
