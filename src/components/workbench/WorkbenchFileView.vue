<script setup>
import { computed, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import PdfViewer from './PdfViewer.vue'
import CodeViewer from './CodeViewer.vue'
import DocxViewer from './DocxViewer.vue'
import XlsxViewer from './XlsxViewer.vue'
import PptxViewer from './PptxViewer.vue'
import SheetViewer from './SheetViewer.vue'
import { QUOTE_CHAT_EVENT, buildQuoteMessage, lineRangeFromText } from '../../utils/quote-to-chat.mjs'

const props = defineProps({ projectId: { type: Number, required: true }, file: { type: Object, required: true }, paneKey: { type: String, default: 'main' }, reloadToken: { type: Number, default: 0 }, activationToken: { type: Number, default: 0 } })
const loading = ref(true)
const htmlSource = ref(false)
const error = ref('')
const payload = ref(null)
let token = 0

const imageUrl = computed(() => payload.value?.type === 'image' ? `data:${payload.value.mime};base64,${payload.value.data}` : '')
const CODE_EXTENSIONS = new Set(['.py', '.r', '.do', '.ado', '.m', '.jl', '.c', '.cpp', '.h', '.rs', '.js', '.mjs', '.ts', '.tsx', '.jsx', '.sql', '.sh', '.zsh'])
const isCode = computed(() => payload.value?.type === 'text' && CODE_EXTENSIONS.has(String(payload.value.ext || '').toLowerCase()))

async function load() {
  const current = ++token
  loading.value = true
  error.value = ''
  payload.value = null
  htmlSource.value = false
  try {
    const result = await window.electronAPI.readWorkbenchFile(props.projectId, { type: props.file.type, assetId: props.file.assetId, itemId: props.file.itemId, attachmentId: props.file.attachmentId })
    if (current !== token) return
    payload.value = result
  } catch (failure) {
    if (current === token) error.value = String(failure?.message || failure).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
  } finally {
    if (current === token) loading.value = false
  }
}
watch(() => [props.file.key, props.reloadToken], load, { immediate: true })

const viewRoot = ref(null)
const resolvedPath = ref('')
let pathToken = 0
watch(() => [props.file?.key, props.file?.type], async () => {
  const current = ++pathToken
  resolvedPath.value = ''
  const file = props.file
  if (!file || ['web', 'blank'].includes(file.type) || !window.electronAPI?.resolveWorkbenchFile) return
  try {
    const ref = { type: file.type, assetId: file.assetId, itemId: file.itemId, attachmentId: file.attachmentId }
    const resolved = await window.electronAPI.resolveWorkbenchFile(props.projectId, ref)
    if (current === pathToken && resolved?.path) resolvedPath.value = resolved.path
  } catch { /* 来源暂不可用时退回文件名 */ }
}, { immediate: true })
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
    detail: { projectId: props.projectId, paneKey: props.paneKey, text },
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
})
onDeactivated(hideQuoteMenu)
onBeforeUnmount(() => {
  viewRoot.value?.removeEventListener('contextmenu', onQuoteContextMenu)
  viewRoot.value?.removeEventListener('scroll', hideQuoteMenu, true)
  document.removeEventListener('pointerdown', onDocumentPointerDown)
  document.removeEventListener('keydown', onQuoteKeydown)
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
      <PdfViewer v-if="payload.type === 'pdf'" :data="payload.data" :activation-token="activationToken" :project-id="projectId" :file-path="file.path || payload.path || ''" @quote="quotePdfSelection" />
      <DocxViewer v-else-if="payload.type === 'docx'" :data="payload.data" :name="payload.name" :project-id="projectId" :file="file" :read-only="Boolean(payload.legacy)" />
      <XlsxViewer v-else-if="payload.type === 'xlsx'" :data="payload.data" :name="payload.name" :project-id="projectId" :file="file" />
      <PptxViewer v-else-if="payload.type === 'pptx'" :data="payload.data" :name="payload.name" :project-id="projectId" :file="file" />
      <SheetViewer v-else-if="payload.type === 'sheet'" :data="payload.data" :name="payload.name" />
      <div v-else-if="payload.type === 'image'" class="wb-image"><img :src="imageUrl" :alt="payload.name"></div>
      <div v-else-if="payload.type === 'html'" class="wb-html">
        <iframe v-if="!htmlSource" :src="payload.url" class="wb-html-frame" sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-downloads" title="网页预览"></iframe>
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
.wb-unsupported { display: grid; justify-items: center; align-content: center; gap: 5px; height: 100%; color: var(--bm-text-secondary); text-align: center; font-size: 12px; }
.wb-unsupported strong { color: var(--bm-text-primary); font-size: 15px; }
.wb-quote-notice { position: fixed; left: 50%; bottom: 28px; z-index: 1301; transform: translateX(-50%); padding: 8px 14px; border-radius: 999px; background: color-mix(in srgb, var(--bm-text-primary) 88%, transparent); color: #fff; font: 12px var(--bm-font-ui); box-shadow: 0 8px 22px rgb(0 0 0 / .18); }
</style>
