<script setup>
import { computed, inject, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { openInLatex } from '../utils/latex-file.mjs'
import { createFloatingTabDrag } from '../utils/tab-drag.mjs'
import { dateTime, errorMessage } from '../stores/project-store'
import { useWorkbenchStore } from '../stores/workbench-store'
import { useUndoStore } from '../stores/undo-store'
import { onLiveChange } from '../utils/live-sync.mjs'
import PdfToolsDialog from '../components/pdf/PdfToolsDialog.vue'
import PdfViewer from '../components/workbench/PdfViewer.vue'

const props = defineProps({ projectId: { type: Number, required: true } })
const api = window.electronAPI
const router = useRouter()
const workbench = useWorkbenchStore()
const undoStore = useUndoStore()
const parallelView = inject('projectParallelView', null)
const collections = ref([])
const items = ref([])
const activeCollection = ref('all')
const activeTag = ref('')
const onlyAttached = ref(false)
const attachmentFilter = ref('')
const query = ref('')
const searchInput = ref(null)
const detailMoreOpen = ref(false)
const COLUMN_DEFS = [
  { key: 'title', label: '标题', min: 0.18 },
  { key: 'authors', label: '作者', min: 0.10 },
  { key: 'year', label: '年份', min: 0.05 },
  { key: 'journal', label: '期刊 / 出版方', min: 0.10 },
  { key: 'updated', label: '最新更新', min: 0.08 }
]
const COLUMN_KEYS = COLUMN_DEFS.map(column => column.key)
const DEFAULT_COLUMN_WIDTHS = { title: 0.38, authors: 0.20, year: 0.08, journal: 0.17, updated: 0.17 }
const LEGACY_COLUMN_WIDTH_KEY = 'bongproject-literature-columns-v1'
const columnStorageKey = projectId => `bongproject:literature-columns:${projectId}`
function normalizeColumnWidths(raw) {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_COLUMN_WIDTHS }
  const entries = COLUMN_DEFS.map(column => [column.key, Number(raw[column.key])])
  if (entries.some(([, value]) => !Number.isFinite(value) || value <= 0)) return { ...DEFAULT_COLUMN_WIDTHS }
  const sum = entries.reduce((total, [, value]) => total + value, 0)
  return Object.fromEntries(entries.map(([key, value]) => [key, value / sum]))
}
function normalizeColumnOrder(raw) {
  const valid = Array.isArray(raw) ? [...new Set(raw.filter(key => COLUMN_KEYS.includes(key)))] : []
  for (const key of COLUMN_KEYS) if (!valid.includes(key)) valid.push(key)
  return valid
}
function loadColumnConfig(projectId) {
  let saved = null
  try { saved = JSON.parse(localStorage.getItem(columnStorageKey(projectId)) || 'null') } catch { saved = null }
  let legacyWidths = null
  if (!saved?.widths) {
    try { legacyWidths = JSON.parse(localStorage.getItem(LEGACY_COLUMN_WIDTH_KEY) || 'null') } catch { legacyWidths = null }
  }
  return {
    order: normalizeColumnOrder(saved?.order),
    widths: normalizeColumnWidths(saved?.widths || legacyWidths)
  }
}
const initialColumnConfig = loadColumnConfig(props.projectId)
const columnOrder = ref(initialColumnConfig.order)
const columnWidths = ref(initialColumnConfig.widths)
const headRowEl = ref(null)
let columnDrag = null
const columnTemplate = computed(() => columnOrder.value.map(key => `minmax(0, ${(columnWidths.value[key] * 100).toFixed(3)}fr)`).join(' '))
function columnDef(key) {
  return COLUMN_DEFS.find(column => column.key === key) || null
}
function applyColumnConfig(projectId) {
  const config = loadColumnConfig(projectId)
  columnOrder.value = config.order
  columnWidths.value = config.widths
}
function saveColumnConfig() {
  try {
    localStorage.setItem(columnStorageKey(props.projectId), JSON.stringify({ order: columnOrder.value, widths: columnWidths.value }))
  } catch { /* 本地存储不可用时仅保留本次布局 */ }
}
// 列宽不同，按各列实际宽度 + 列间距推算重排后的位置（工作台标签等宽，直接按槽位平移即可）。
function columnLayoutPositions(slots, index, ins) {
  const gap = slots.length > 1 ? Math.max(0, slots[1].left - slots[0].left - slots[0].width) : 0
  const order = slots.map((_, i) => i).filter(i => i !== index)
  order.splice(Math.max(0, Math.min(order.length, ins)), 0, index)
  const positions = new Map()
  let x = slots[0].left
  for (const i of order) {
    positions.set(i, x)
    x += slots[i].width + gap
  }
  return positions
}
function columnShiftTargets(slots, index, ins) {
  const positions = columnLayoutPositions(slots, index, ins)
  return slots.map((slot, i) => i === index ? 0 : (positions.get(i) ?? slot.left) - slot.left)
}
function columnSettleSlot(slots, index, ins) {
  const positions = columnLayoutPositions(slots, index, ins)
  return { left: positions.get(index) ?? slots[index].left, top: slots[index].top }
}
function reorderLiteratureColumns(keys) {
  columnOrder.value = normalizeColumnOrder(keys)
  saveColumnConfig()
  return nextTick()
}
const sortKey = ref('title')
const sortDir = ref('asc')
const selectedId = ref(null)
const loading = ref(true)
const busy = ref('')
const error = ref('')
const loadError = ref('')
const notice = ref('')
const dragActive = ref(false)
const dragTargetId = ref(null)
const dragKind = ref('')
const litDragIds = ref([])
const litDropTarget = ref(null)
const quickClassify = ref({ visible: false, x: 0, y: 0, ids: [] })
const quickBusy = ref(false)
const editor = ref(null)
const titleInput = ref(null)
const collectionInput = ref(null)
const form = ref(emptyForm())
const editorError = ref('')
const saving = ref(false)
const addingCollection = ref(false)
const newCollection = ref('')
const collectionError = ref('')
const detailError = ref('')
const pdfTools = ref(null)
const pdfTarget = ref(null)
const readerState = ref(null)
const readerData = ref('')
const readerPath = ref('')
const readerError = ref('')
const readerLoading = ref(false)
const hubProjectPicker = ref({ visible: false, ids: [], query: '', projects: [], loading: false, busyId: null, error: '' })
let readerSeq = 0
let unsubscribeHubLive = null
const renamingAttachment = ref('')
const renameAttachmentDraft = ref('')
const renameAttachmentBusy = ref(false)
let noticeTimer = null
let loadSeq = 0
let lastSignature = ''
let liveTimer = null
let unsubscribeLive = null
let unsubscribeLiveChange = null
let viewActive = true

function listSignature(nextCollections, nextItems) {
  const collectionsPart = nextCollections.map(collection => [collection.id, collection.name, collection.item_count].join('\u0001')).join('\u0002')
  const itemsPart = nextItems.map(item => [item.id, item.title, item.authors, item.year, item.journal, item.doi, item.url, item.updated_at, item.abstract, item.notes, item.tags, item.attachment_name, (item.attachments || []).map(attachment => `${attachment.id || ''}:${attachment.name || ''}`).join(';'), (item.collection_ids || []).join(',')].join('\u0001')).join('\u0002')
  return `${collectionsPart}\u0003${itemsPart}`
}

function emptyForm() {
  return { id: null, title: '', authors: '', year: '', journal: '', doi: '', url: '', abstract: '', tags: '', notes: '', collection_ids: [] }
}
function splitTags(value) {
  return String(value || '').split(/[,，;；]/).map(tag => tag.trim()).filter(Boolean)
}
function tagsOf(item) { return splitTags(item.tags) }
function collectionsOf(item) {
  return item.collection_ids
    .map(id => collections.value.find(collection => collection.id === id))
    .filter(Boolean)
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'))
}
function attachmentExtension(name) {
  const value = String(name || '')
  const index = value.lastIndexOf('.')
  return index > 0 && index < value.length - 1 ? value.slice(index + 1).toUpperCase().slice(0, 4) : 'FILE'
}
function attachmentKind(item) {
  const label = attachmentExtension(item.attachment_name).toLocaleLowerCase()
  return label === 'file' ? 'other' : label
}
const expandedIds = ref(new Set())
function isExpanded(id) { return expandedIds.value.has(id) }
function expandItem(id) {
  if (!id || expandedIds.value.has(id)) return
  const next = new Set(expandedIds.value)
  next.add(id)
  expandedIds.value = next
}
function toggleExpanded(item) {
  const next = new Set(expandedIds.value)
  if (next.has(item.id)) next.delete(item.id)
  else next.add(item.id)
  expandedIds.value = next
}

const selectedIds = ref(new Set())
const menu = ref({ visible: false, x: 0, y: 0, type: 'item', item: null, attachment: null })
let lastClickedId = null

function itemAttachments(item) {
  return Array.isArray(item?.attachments) ? item.attachments : []
}
function attachmentsOf(item) {
  const list = itemAttachments(item)
  if (list.length) return list
  return item?.attachment_name ? [{ id: 0, path: item.attachment_path, name: item.attachment_name }] : []
}
function pdfAttachmentsOf(item) {
  const list = itemAttachments(item)
  const rows = list.length ? list : (item?.attachment_name ? [{ id: 0, path: item.attachment_path, name: item.attachment_name }] : [])
  return rows.filter(attachment => attachmentExtension(attachment.name).toLowerCase() === 'pdf')
}
function itemHasPdf(item) {
  return pdfAttachmentsOf(item).length > 0
}
function itemHasAttachmentKind(item, kind) {
  const target = String(kind || '').toLocaleLowerCase()
  if (!target) return true
  if (item?.attachment_name && attachmentExtension(item.attachment_name).toLocaleLowerCase() === target) return true
  return itemAttachments(item).some(attachment => attachmentExtension(attachment.name).toLocaleLowerCase() === target)
}
function toggleAttachmentFilter(kind) {
  const target = String(kind || '').toLocaleLowerCase()
  if (!target || target === 'file') return
  attachmentFilter.value = attachmentFilter.value === target ? '' : target
}
function sortBy(key) {
  if (!columnDef(key)) return
  if (sortKey.value === key) {
    sortDir.value = sortDir.value === 'asc' ? 'desc' : 'asc'
    return
  }
  sortKey.value = key
  sortDir.value = key === 'year' || key === 'updated' ? 'desc' : 'asc'
}
function startColumnResize(key, event) {
  const table = event.currentTarget?.closest?.('.bp-lit-headrow, table')
  if (!table) return
  const order = columnOrder.value
  const index = order.indexOf(key)
  const neighborKey = order[index + 1] || order[index - 1]
  const neighbor = columnDef(neighborKey)
  if (!neighbor) return
  const startX = event.clientX
  const tableWidth = table.getBoundingClientRect().width
  if (!tableWidth) return
  const start = { ...columnWidths.value }
  const total = start[key] + start[neighbor.key]
  const min = columnDef(key)?.min || 0.05
  const neighborMin = neighbor.min || 0.05
  const previousUserSelect = document.body.style.userSelect
  document.body.style.userSelect = 'none'
  document.body.style.cursor = 'col-resize'
  const move = pointerEvent => {
    const delta = (pointerEvent.clientX - startX) / tableWidth
    const nextWidth = Math.max(min, Math.min(total - neighborMin, start[key] + delta))
    columnWidths.value = { ...columnWidths.value, [key]: nextWidth, [neighbor.key]: total - nextWidth }
  }
  const end = () => {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', end)
    window.removeEventListener('pointercancel', end)
    document.body.style.userSelect = previousUserSelect
    document.body.style.cursor = ''
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', end)
  window.addEventListener('pointercancel', end)
}
function updatedDate(value) {
  const time = Number(value)
  if (!Number.isFinite(time) || time <= 0) return '—'
  const date = new Date(time)
  if (Number.isNaN(date.getTime())) return '—'
  const pad = number => String(number).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}
function itemTimestamp(value) {
  if (typeof value === 'number') return value
  if (/^\d+$/.test(String(value || ''))) return Number(value)
  const parsed = Date.parse(String(value || ''))
  return Number.isFinite(parsed) ? parsed : 0
}
function onItemClick(event, item) {
  if (event.shiftKey && lastClickedId) {
    const ids = filtered.value.map(entry => entry.id)
    const from = ids.indexOf(lastClickedId)
    const to = ids.indexOf(item.id)
    if (from !== -1 && to !== -1) {
      const start = Math.min(from, to)
      const end = Math.max(from, to)
      selectedIds.value = new Set(ids.slice(start, end + 1))
    } else {
      selectedIds.value = new Set([item.id])
    }
  } else if (event.metaKey || event.ctrlKey) {
    const next = new Set(selectedIds.value)
    if (next.has(item.id)) next.delete(item.id)
    else next.add(item.id)
    selectedIds.value = next
  } else {
    selectedIds.value = new Set([item.id])
  }
  selectedId.value = item.id
  lastClickedId = item.id
}
function selectAttachment(item, attachment) {
  selectedId.value = item.id
  lastClickedId = item.id
  if (!selectedIds.value.has(item.id)) selectedIds.value = new Set([item.id])
}
function openItemMenu(event, item) {
  event.preventDefault()
  if (!selectedIds.value.has(item.id)) selectedIds.value = new Set([item.id])
  selectedId.value = item.id
  lastClickedId = item.id
  menu.value = {
    visible: true,
    x: Math.min(event.clientX, window.innerWidth - 232),
    y: Math.min(event.clientY, window.innerHeight - 280),
    type: 'item',
    item,
    attachment: null
  }
}
function openAttachmentMenu(event, item, attachment) {
  event.preventDefault()
  selectAttachment(item, attachment)
  menu.value = {
    visible: true,
    x: Math.min(event.clientX, window.innerWidth - 232),
    y: Math.min(event.clientY, window.innerHeight - 300),
    type: 'attachment',
    item,
    attachment
  }
}
function closeMenu() {
  menu.value.visible = false
}
function closeQuickClassify() {
  quickClassify.value = { visible: false, x: 0, y: 0, ids: [] }
}
function onDocumentClick(event) {
  if (menu.value.visible && !event.target.closest('.bp-lit-context-menu')) closeMenu()
  if (quickClassify.value.visible && !event.target.closest('[data-quick-classify], .bp-lit-quickmenu')) closeQuickClassify()
  if (detailMoreOpen.value && !event.target.closest('.bp-lit-more-wrap')) detailMoreOpen.value = false
}
function onDocumentKeydown(event) {
  if (event.key === 'Escape') {
    if (readerState.value) { event.preventDefault(); closePdfReader(); return }
    if (hubProjectPicker.value.visible && !hubProjectPicker.value.busyId) { event.preventDefault(); hubProjectPicker.value.visible = false; return }
    closeMenu()
    closeQuickClassify()
    detailMoreOpen.value = false
  }
  if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return
  const key = String(event.key).toLowerCase()
  if (key === 'f') {
    if (!viewActive) return
    event.preventDefault()
    searchInput.value?.focus()
    searchInput.value?.select?.()
    return
  }
  if (key !== 'c') return
  copySelection(event)
}
function copySelection(event) {
  if (!viewActive) return false
  const selection = window.getSelection?.()
  if (!selection || selection.isCollapsed || !selection.rangeCount) return false
  const scope = node => (node?.nodeType === 1 ? node : node?.parentElement)?.closest?.('.bp-lit-shell, .bp-lit-editor, .pdf-tools, .bp-lit-reader-modal')
  if (!scope(selection.anchorNode) || !scope(selection.focusNode)) return false
  const text = selection.toString().trim()
  if (!text) return false
  event.preventDefault()
  navigator.clipboard?.writeText(text).catch(() => {
    const area = document.createElement('textarea')
    area.value = text
    document.body.appendChild(area)
    area.select()
    document.execCommand('copy')
    area.remove()
  })
  return true
}
function onDocumentScroll() {
  if (menu.value.visible) closeMenu()
  if (quickClassify.value.visible) closeQuickClassify()
  if (detailMoreOpen.value) detailMoreOpen.value = false
}

function cleanDoi(value) {
  return String(value || '').replace(/^https?:\/\/(dx\.)?doi\.org\//i, '').replace(/^doi:\s*/i, '').trim()
}
function doiLink(value) {
  const doi = cleanDoi(value)
  return doi ? `https://doi.org/${encodeURI(doi)}` : ''
}
async function copyText(value, message = '已复制链接。') {
  const text = String(value || '').trim()
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    const area = document.createElement('textarea')
    area.value = text
    document.body.appendChild(area)
    area.select()
    document.execCommand('copy')
    area.remove()
  }
  flash(message)
}

async function exportItemsBib(ids) {
  busy.value = '正在导出 BibTeX…'
  try {
    const result = await api.exportLiteratureBib(props.projectId, ids)
    if (result) flash(`已导出 ${result.count} 篇文献到 ${result.path}`)
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    busy.value = ''
  }
}
function exportItemBib() {
  const item = menu.value.item
  closeMenu()
  if (item) exportItemsBib([item.id])
}
function exportSelectedBib() {
  const ids = [...selectedIds.value]
  closeMenu()
  if (ids.length) exportItemsBib(ids)
}
function menuOpenAttachment(mode) {
  const { item, attachment } = menu.value
  closeMenu()
  if (!item) return
  detailError.value = ''
  api.openLiteratureAttachment(props.projectId, item.id, mode, attachment?.id || 0).catch(failure => {
    detailError.value = errorMessage(failure)
  })
}
function menuOpenWorkbench() {
  const { item, attachment } = menu.value
  closeMenu()
  if (item) openInWorkbench(item, attachment)
}
function menuOpenCloneWorkbench() {
  const item = menu.value.item
  closeMenu()
  if (item) openInCloneWorkbench(item, pdfAttachmentsOf(item)[0] || null)
}
function menuCopyLink() {
  const item = menu.value.item
  closeMenu()
  if (!item) return
  copyText(doiLink(item.doi) || item.url)
}
function menuEditItem() {
  const item = menu.value.item
  closeMenu()
  if (item) openEditor(item)
}
function removeMenuItem() {
  const item = menu.value.item
  closeMenu()
  if (!item) return
  selectedId.value = item.id
  selectedIds.value = new Set([item.id])
  removeItem()
}
async function removeSelected() {
  const ids = [...selectedIds.value]
  closeMenu()
  if (!ids.length || !window.confirm(`确定删除选中的 ${ids.length} 篇文献？`)) return
  busy.value = '正在删除文献…'
  error.value = ''
  try {
    for (const id of ids) await api.deleteLiteratureItem(props.projectId, id)
    selectedIds.value = new Set()
    await load()
    undoStore.showUndo({
      message: `已删除 ${ids.length} 篇文献`,
      undo: async () => {
        for (const id of ids) await api.restoreLiteratureItem(props.projectId, id)
        await load()
      }
    })
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    busy.value = ''
  }
}
function menuAttachmentAction(action) {
  const { item, attachment } = menu.value
  closeMenu()
  if (!item) return
  if (action === 'open' || action === 'preview' || action === 'reveal') {
    detailError.value = ''
    api.openLiteratureAttachment(props.projectId, item.id, action, attachment?.id || 0).catch(failure => {
      detailError.value = errorMessage(failure)
    })
  } else if (action === 'workbench') {
    selectedId.value = item.id
    openInWorkbench(item, attachment)
  } else if (action === 'clone') {
    selectedId.value = item.id
    openInCloneWorkbench(item, attachment)
  } else if (action === 'rename') {
    startAttachmentRename(item, attachment)
  } else if (action === 'pdf') {
    openPdfAttachmentFor(item, attachment)
  } else if (action === 'remove') {
    detachAttachmentFor(item, attachment)
  }
}
function attachmentKey(item, attachment) {
  return `${item?.id ?? ''}:${attachment?.id || attachment?.path || ''}`
}
function isRenamingAttachment(item, attachment) {
  return Boolean(renamingAttachment.value) && renamingAttachment.value === attachmentKey(item, attachment)
}
function startAttachmentRename(item, attachment) {
  if (!item || !attachment || renameAttachmentBusy.value) return
  renamingAttachment.value = attachmentKey(item, attachment)
  renameAttachmentDraft.value = attachment.name || ''
  nextTick(() => {
    const input = document.querySelector('.bp-lit-rename-input')
    input?.focus()
    input?.select()
  })
}
function cancelAttachmentRename() {
  if (renameAttachmentBusy.value) return
  renamingAttachment.value = ''
  renameAttachmentDraft.value = ''
}
async function commitAttachmentRename(item, attachment) {
  if (renameAttachmentBusy.value || !isRenamingAttachment(item, attachment)) return
  const name = renameAttachmentDraft.value.trim()
  if (!name || name === attachment.name) return cancelAttachmentRename()
  renameAttachmentBusy.value = true
  detailError.value = ''
  try {
    await api.renameLiteratureAttachment(props.projectId, item.id, attachment.id || 0, name)
    renamingAttachment.value = ''
    renameAttachmentDraft.value = ''
    await load({ silent: true })
    flash('已重命名附件。')
  } catch (failure) {
    detailError.value = errorMessage(failure)
    flash(errorMessage(failure))
  } finally {
    renameAttachmentBusy.value = false
  }
}
async function openAttachmentFor(item, attachment = null) {
  detailError.value = ''
  try {
    await api.openLiteratureAttachment(props.projectId, item.id, 'open', attachment?.id || 0)
  } catch (failure) {
    detailError.value = errorMessage(failure)
  }
}
async function detachAttachmentFor(item, attachment = null) {
  if (busy.value || !item) return
  const snapshot = { id: item.id, attachmentId: attachment?.id || 0, path: attachment?.path || item.attachment_path, name: attachment?.name || item.attachment_name }
  if (!snapshot.path) return
  busy.value = '正在移除附件…'
  try {
    await api.detachLiteratureAttachment(props.projectId, item.id, attachment?.id || null)
    await load()
    undoStore.showUndo({
      message: `已移除附件「${snapshot.name}」`,
      undo: async () => {
        try {
          await api.attachLiteraturePath(props.projectId, snapshot.id, snapshot.path, snapshot.name)
          await load()
        } catch (failure) {
          error.value = errorMessage(failure)
        }
      }
    })
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    busy.value = ''
  }
}
function openPdfAttachmentFor(item, attachment = null) {
  if (!item) return
  detailError.value = ''
  pdfTarget.value = { itemId: item.id, attachmentId: attachment?.id || 0, name: attachment?.name || item.attachment_name }
  nextTick(() => pdfTools.value?.open())
}
function onPdfSaved(result) {
  if (!result?.path) return
  if (result.replaced) { flash(`已保存到 ${result.path}。`); load() }
  else flash(`PDF 副本已保存到 ${result.path}。`)
}

const selected = computed(() => items.value.find(item => item.id === selectedId.value))
const selectedLink = computed(() => {
  const url = String(selected.value?.url || '').trim()
  if (!url) return ''
  const doi = doiLink(selected.value?.doi).replace(/\/$/, '').toLowerCase()
  return doi && url.replace(/\/$/, '').toLowerCase() === doi ? '' : url
})
const dragTargetName = computed(() => items.value.find(item => item.id === dragTargetId.value)?.title || '')
const activeCollectionId = computed(() => Number.isSafeInteger(activeCollection.value) ? activeCollection.value : null)
const activeCollectionName = computed(() => {
  if (activeCollection.value === 'all') return '全部文献'
  if (activeCollection.value === 'unfiled') return '未分类'
  return collections.value.find(item => item.id === activeCollection.value)?.name || '全部文献'
})
const collectionItems = computed(() => {
  if (activeCollection.value === 'all') return items.value
  if (activeCollection.value === 'unfiled') return items.value.filter(item => !item.collection_ids.length)
  return items.value.filter(item => item.collection_ids.includes(activeCollection.value))
})
const unfiledCount = computed(() => items.value.filter(item => !item.collection_ids.length).length)
const tagCounts = computed(() => {
  const map = new Map()
  for (const item of collectionItems.value) {
    for (const tag of tagsOf(item)) map.set(tag, (map.get(tag) || 0) + 1)
  }
  return [...map.entries()]
    .sort((a, b) => a[0].localeCompare(b[0], 'zh-Hans-CN'))
    .map(([name, count]) => ({ name, count }))
})
const relatedTags = computed(() => {
  const item = selected.value
  return new Set(item ? tagsOf(item).map(tag => tag.toLocaleLowerCase()) : [])
})
const hasFilters = computed(() => Boolean(query.value.trim() || activeTag.value || onlyAttached.value || attachmentFilter.value))
const filtered = computed(() => {
  const needle = query.value.trim().toLocaleLowerCase()
  const list = collectionItems.value.filter(item => {
    const inTag = !activeTag.value || tagsOf(item).includes(activeTag.value)
    const inAttachment = !onlyAttached.value || Boolean(item.attachment_name)
    const inKind = !attachmentFilter.value || itemHasAttachmentKind(item, attachmentFilter.value)
    const inSearch = !needle || `${item.title} ${item.authors} ${item.journal} ${item.tags} ${item.doi} ${item.attachment_name}`.toLocaleLowerCase().includes(needle)
    return inTag && inAttachment && inKind && inSearch
  })
  const titleCompare = (a, b) => a.title.localeCompare(b.title, 'zh-Hans-CN', { numeric: true, sensitivity: 'base' })
  const compareText = (a, b) => String(a || '').localeCompare(String(b || ''), 'zh-Hans-CN', { numeric: true, sensitivity: 'base' })
  return list.sort((a, b) => {
    let result = 0
    if (sortKey.value === 'authors') result = compareText(a.authors, b.authors)
    else if (sortKey.value === 'year') result = (Number(a.year) || 0) - (Number(b.year) || 0)
    else if (sortKey.value === 'journal') result = compareText(a.journal, b.journal)
    else if (sortKey.value === 'updated') result = itemTimestamp(a.updated_at) - itemTimestamp(b.updated_at)
    if (!result) result = titleCompare(a, b)
    return sortDir.value === 'desc' ? -result : result
  })
})
const attachedCount = computed(() => collectionItems.value.filter(item => item.attachment_name).length)
const emptyTitle = computed(() => {
  if (!items.value.length) return '文献库还是空的'
  if (hasFilters.value) return '没有匹配的文献'
  if (activeCollection.value === 'unfiled') return '没有未分类文献'
  if (activeCollection.value !== 'all') return '这个分类还没有文献'
  return '没有可显示的文献'
})
const emptyHint = computed(() => {
  if (!items.value.length) return props.projectId === 0 ? '在检索或 R&R 页点「关注」，或导入 BibTeX / PDF。' : '导入 BibTeX，或手动添加第一条文献。'
  if (hasFilters.value) return '试试清除搜索、标签或附件筛选。'
  if (activeCollection.value === 'unfiled') return '所有文献都已经归类。'
  if (activeCollection.value !== 'all') return '把文献添加到这个分类，或在编辑时勾选它。'
  return ''
})
const emptyAction = computed(() => {
  if (!items.value.length) return 'add'
  if (hasFilters.value) return 'clear'
  if (activeCollection.value !== 'all') return 'add'
  return 'none'
})
const emptyAddLabel = computed(() => {
  if (!items.value.length) return '添加第一条文献'
  if (activeCollection.value === 'unfiled') return '添加未分类文献'
  return '添加到此分类'
})

function flash(text) {
  notice.value = text
  clearTimeout(noticeTimer)
  noticeTimer = window.setTimeout(() => {
    notice.value = ''
    noticeTimer = null
  }, 6000)
}
function selectCollection(id) {
  activeCollection.value = id
  activeTag.value = ''
}
function selectTag(tag) {
  activeTag.value = activeTag.value === tag ? '' : tag
}
function clearFilters() {
  query.value = ''
  activeTag.value = ''
  onlyAttached.value = false
  attachmentFilter.value = ''
}
function toggleCollectionForm() {
  addingCollection.value = !addingCollection.value
  collectionError.value = ''
  if (addingCollection.value) nextTick(() => collectionInput.value?.focus())
}
function cancelCollection() {
  addingCollection.value = false
  newCollection.value = ''
  collectionError.value = ''
}

async function load({ silent = false } = {}) {
  const seq = ++loadSeq
  if (!silent) loading.value = true
  loadError.value = ''
  error.value = ''
  try {
    const [nextCollections, nextItems] = await Promise.all([api.listLiteratureCollections(props.projectId), api.listLiterature(props.projectId)])
    if (seq !== loadSeq) return
    const signature = listSignature(nextCollections, nextItems)
    if (signature !== lastSignature) {
      lastSignature = signature
      collections.value = nextCollections
      items.value = nextItems
    }
    if (activeCollection.value !== 'all' && activeCollection.value !== 'unfiled' && !nextCollections.some(item => item.id === activeCollection.value)) {
      activeCollection.value = 'all'
      activeTag.value = ''
    }
  } catch (failure) {
    if (seq === loadSeq) loadError.value = errorMessage(failure)
  } finally {
    if (seq === loadSeq) loading.value = false
  }
}
function scheduleLiveReload() {
  if (!viewActive || editor.value?.open || busy.value || saving.value) return
  clearTimeout(liveTimer)
  liveTimer = setTimeout(() => load({ silent: true }), 220)
}
function resetState() {
  if (editor.value?.open) editor.value.close()
  lastSignature = ''
  items.value = []
  collections.value = []
  activeCollection.value = 'all'
  activeTag.value = ''
  onlyAttached.value = false
  query.value = ''
  sortKey.value = 'title'
  sortDir.value = 'asc'
  selectedId.value = null
  error.value = ''
  loadError.value = ''
  notice.value = ''
  busy.value = ''
  dragActive.value = false
  dragTargetId.value = null
  litDragIds.value = []
  litDropTarget.value = null
  quickClassify.value = { visible: false, x: 0, y: 0, ids: [] }
  quickBusy.value = false
  addingCollection.value = false
  newCollection.value = ''
  collectionError.value = ''
  detailError.value = ''
  detailMoreOpen.value = false
  editorError.value = ''
  saving.value = false
  clearTimeout(noticeTimer)
  noticeTimer = null
}

function openEditor(item = null) {
  if (item) {
    form.value = {
      id: item.id,
      title: item.title,
      authors: item.authors,
      year: item.year ?? '',
      journal: item.journal,
      doi: item.doi,
      url: item.url,
      abstract: item.abstract,
      tags: item.tags,
      notes: item.notes,
      collection_ids: [...item.collection_ids]
    }
  } else {
    const next = emptyForm()
    if (Number.isSafeInteger(activeCollection.value)) next.collection_ids = [activeCollection.value]
    form.value = next
  }
  editorError.value = ''
  editor.value.showModal()
  nextTick(() => titleInput.value?.focus())
}
function closeEditor() {
  const dialog = editor.value?.open ? editor.value : document.querySelector('.bp-lit-editor[open]')
  dialog?.close()
}
async function saveItem() {
  const title = form.value.title.trim()
  if (!title) { editorError.value = '请填写文献标题'; return }
  if (saving.value) return
  saving.value = true
  editorError.value = ''
  try {
    const saved = await api.saveLiteratureItem(props.projectId, {
      ...form.value,
      title,
      year: form.value.year === '' ? null : Number(form.value.year),
      collection_ids: [...form.value.collection_ids]
    })
    editor.value?.close()
    await load()
    selectedId.value = saved.id
    if (!filtered.value.some(item => item.id === saved.id)) {
      query.value = ''
      activeTag.value = ''
      onlyAttached.value = false
    }
    flash(`已保存「${saved.title}」。`)
  } catch (failure) {
    editorError.value = errorMessage(failure)
  } finally {
    saving.value = false
  }
}
async function addCollection() {
  const name = newCollection.value.trim()
  if (!name || busy.value) return
  busy.value = '正在创建分类…'
  error.value = ''
  collectionError.value = ''
  try {
    const created = await api.createLiteratureCollection(props.projectId, name)
    newCollection.value = ''
    addingCollection.value = false
    activeCollection.value = created.id
    activeTag.value = ''
    query.value = ''
    onlyAttached.value = false
    await load()
    flash(`已创建分类「${created.name}」。`)
  } catch (failure) {
    collectionError.value = errorMessage(failure)
  } finally {
    busy.value = ''
  }
}
async function removeCollection(collection) {
  if (busy.value) return
  const snapshot = { id: collection.id, name: collection.name }
  busy.value = '正在删除分类…'
  error.value = ''
  collectionError.value = ''
  try {
    await api.deleteLiteratureCollection(props.projectId, snapshot.id)
    if (activeCollection.value === snapshot.id) {
      activeCollection.value = 'all'
      activeTag.value = ''
    }
    await load()
    undoStore.showUndo({
      message: `已删除分类「${snapshot.name}」`,
      undo: async () => {
        try {
          await api.restoreLiteratureCollection(props.projectId, snapshot.id)
          activeCollection.value = snapshot.id
          activeTag.value = ''
          await load()
        } catch (failure) {
          error.value = errorMessage(failure)
        }
      }
    })
  } catch (failure) {
    collectionError.value = errorMessage(failure)
  } finally {
    busy.value = ''
  }
}
async function removeItem() {
  if (!selected.value || busy.value) return
  const snapshot = { id: selected.value.id, title: selected.value.title }
  busy.value = '正在删除文献…'
  error.value = ''
  try {
    await api.deleteLiteratureItem(props.projectId, snapshot.id)
    await load()
    undoStore.showUndo({
      message: `已删除「${snapshot.title}」`,
      undo: async () => {
        try {
          await api.restoreLiteratureItem(props.projectId, snapshot.id)
          await load()
          selectedId.value = snapshot.id
        } catch (failure) {
          error.value = errorMessage(failure)
        }
      }
    })
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    busy.value = ''
  }
}
async function importBib() {
  if (busy.value) return
  busy.value = '正在导入 BibTeX…'
  error.value = ''
  notice.value = ''
  try {
    const result = await api.importLiteratureBib(props.projectId, activeCollectionId.value)
    if (!result) return
    activeTag.value = ''
    query.value = ''
    onlyAttached.value = false
    await load()
    if (result.ids?.length) selectedId.value = result.ids[0]
    if (!result.imported) {
      flash(result.total === 0 ? '文件里没有可识别的 BibTeX 条目。' : `没有新增文献，跳过 ${result.skipped} 条重复或无效记录。`)
    } else {
      flash(`从 ${result.file} 导入 ${result.imported} 条文献${result.skipped ? `，跳过 ${result.skipped} 条重复或无效记录` : ''}。`)
    }
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    busy.value = ''
  }
}

function hasFiles(event) {
  return Array.from(event.dataTransfer?.types || []).includes('Files')
}
function classifyDrag(event) {
  const items = Array.from(event.dataTransfer?.items || []).filter(item => item.kind === 'file')
  let names = []
  try { names = items.map(item => item.getAsFile?.()?.name || '') } catch { names = [] }
  if (names.some(name => /\.pdf$/i.test(name)) || items.some(item => (item.type || '').toLowerCase() === 'application/pdf')) return 'pdf'
  if (names.some(name => /\.bib$/i.test(name)) || items.some(item => /bib/i.test(item.type || ''))) return 'bib'
  return 'file'
}
function dropPaths(event) {
  return [...(event.dataTransfer?.files || [])].map(file => api.getDroppedFilePath?.(file) || file.path).filter(Boolean)
}
function onShellDragOver(event) {
  if (!hasFiles(event)) return
  event.preventDefault()
  dragKind.value = classifyDrag(event)
  dragActive.value = true
}
function onDragLeave(event) {
  if (!event.currentTarget.contains(event.relatedTarget)) {
    dragActive.value = false
    dragTargetId.value = null
    dragKind.value = ''
  }
}
function onRowDragOver(event, item) {
  if (!hasFiles(event)) return
  event.preventDefault()
  dragKind.value = classifyDrag(event)
  dragActive.value = true
  dragTargetId.value = item.id
}
function onRowDragLeave(event, item) {
  if (!event.currentTarget.contains(event.relatedTarget) && dragTargetId.value === item.id) dragTargetId.value = null
}
async function processDroppedFiles(paths, targetItem = null) {
  if (busy.value) return
  const bibs = paths.filter(file => /\.bib$/i.test(file))
  const pdfs = paths.filter(file => /\.pdf$/i.test(file))
  const ignored = paths.length - bibs.length - pdfs.length
  let imported = 0
  let attached = 0
  let duplicates = 0
  let lastItem = null
  let firstImportedId = null
  let failure = null
  busy.value = '正在处理拖入的文件…'
  error.value = ''
  notice.value = ''
  try {
    for (const file of bibs) {
      const result = await api.importLiteratureBibPath(props.projectId, file, activeCollectionId.value)
      if (!result) continue
      imported += result.imported
      duplicates += result.skipped
      if (!firstImportedId && result.ids?.length) firstImportedId = result.ids[0]
    }
    let destination = targetItem
    for (const file of pdfs) {
      if (destination) {
        lastItem = await api.attachLiteraturePath(props.projectId, destination.id, file)
        attached += 1
        destination = null
      } else {
        const result = await api.importLiteraturePdf(props.projectId, file, activeCollectionId.value)
        lastItem = result.item
        if (result.duplicate) duplicates += 1
        else if (result.attached) attached += 1
        else imported += 1
      }
    }
    if (imported) {
      activeTag.value = ''
      query.value = ''
      onlyAttached.value = false
    }
  } catch (failureValue) {
    failure = failureValue
  } finally {
    await load()
    const preferred = lastItem?.id || firstImportedId
    if (preferred) {
      selectedId.value = preferred
      expandItem(preferred)
    }
    busy.value = ''
    dragActive.value = false
    dragTargetId.value = null
    if (failure) {
      const done = []
      if (imported) done.push(`已导入 ${imported} 条`)
      if (attached) done.push(`已关联 ${attached} 个附件`)
      error.value = `${errorMessage(failure)}${done.length ? `（${done.join('，')}）` : ''}`
    } else {
      const bits = []
      if (imported) bits.push(`导入 ${imported} 条文献`)
      if (attached) bits.push(`关联 ${attached} 个附件`)
      if (duplicates) bits.push(`跳过 ${duplicates} 条重复记录`)
      if (ignored) bits.push(`忽略 ${ignored} 个非 BIB/PDF 文件`)
      flash(bits.length ? `${bits.join('，')}。` : '没有可导入的文件。')
    }
  }
}
function onDrop(event) {
  const paths = dropPaths(event)
  dragActive.value = false
  dragTargetId.value = null
  dragKind.value = ''
  if (!paths.length) return
  const bibs = paths.filter(file => /\.bib$/i.test(file))
  const pdfs = paths.filter(file => /\.pdf$/i.test(file))
  if (!bibs.length) {
    flash(pdfs.length ? '请把论文（PDF）拖到具体文献条目上，松开即可添加或替换附件。' : '这里只接收 BibTeX 或 PDF 文件。')
    return
  }
  processDroppedFiles(bibs).then(() => {
    if (pdfs.length) flash('PDF 请拖到具体文献条目上；BibTeX 已导入。')
  })
}
function onRowDrop(event, item) {
  const paths = dropPaths(event)
  dragActive.value = false
  dragTargetId.value = null
  dragKind.value = ''
  if (paths.length) processDroppedFiles(paths, item)
}

function normalizeLiteratureIds(ids) {
  return [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter(id => Number.isSafeInteger(id) && id > 0))]
}
function onLiteratureDragStart(event, item) {
  if (event.target?.closest?.('button, input, textarea, select')) {
    event.preventDefault()
    return
  }
  if (!selectedIds.value.has(item.id)) {
    selectedIds.value = new Set([item.id])
    selectedId.value = item.id
  }
  lastClickedId = item.id
  const ids = normalizeLiteratureIds([...selectedIds.value])
  litDragIds.value = ids
  litDropTarget.value = null
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'copyMove'
    event.dataTransfer.setData('application/x-bongproject-literature', JSON.stringify(ids))
  }
}
function onLiteratureDragEnd() {
  litDragIds.value = []
  litDropTarget.value = null
}
function eventLiteratureIds(event) {
  if (litDragIds.value.length) return litDragIds.value
  try {
    return normalizeLiteratureIds(JSON.parse(event.dataTransfer?.getData('application/x-bongproject-literature') || '[]'))
  } catch {
    return []
  }
}
function onLiteratureTargetOver(event, target) {
  const types = Array.from(event.dataTransfer?.types || [])
  if (!litDragIds.value.length && !types.includes('application/x-bongproject-literature')) return
  event.preventDefault()
  event.stopPropagation()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
  litDropTarget.value = target
}
function onLiteratureTargetLeave(event, target) {
  if (event.currentTarget?.contains?.(event.relatedTarget)) return
  if (litDropTarget.value === target) litDropTarget.value = null
}
async function updateLiteratureCollections(ids, collectionIds, mode, successMessage) {
  const clean = normalizeLiteratureIds(ids)
  litDragIds.value = []
  litDropTarget.value = null
  if (!clean.length || busy.value) return
  busy.value = mode === 'clear' ? '正在移出分类…' : '正在快速分类…'
  error.value = ''
  try {
    await api.setLiteratureCollections(props.projectId, clean, collectionIds, mode)
    await load()
    flash(successMessage)
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    busy.value = ''
  }
}
function onLiteratureTargetDrop(event, target) {
  const ids = eventLiteratureIds(event)
  if (!ids.length) return
  if (target === 'unfiled') {
    updateLiteratureCollections(ids, [], 'clear', `已将 ${ids.length} 篇文献移出分类`)
    return
  }
  const collection = collections.value.find(item => item.id === target)
  if (!collection) return
  updateLiteratureCollections(ids, [collection.id], 'add', `已将 ${ids.length} 篇文献加入「${collection.name}」`)
}

function menuOpenQuickClassify() {
  const target = menu.value.item || selected.value
  if (!target) return
  const ids = normalizeLiteratureIds(menu.value.type === 'item' && !selectedIds.value.has(target.id) ? [target.id] : [...selectedIds.value])
  const anchor = { x: menu.value.x, y: menu.value.y }
  menu.value.visible = false
  if (!ids.length) return
  const width = 208
  const height = Math.min(360, 76 + (collections.value.length + 1) * 30)
  quickClassify.value = {
    visible: true,
    x: Math.max(8, Math.min(anchor.x, window.innerWidth - width - 8)),
    y: Math.max(8, Math.min(anchor.y, window.innerHeight - height - 8)),
    ids
  }
}
function openQuickClassify(event, item = null) {
  const target = item || selected.value
  if (!target) return
  event?.preventDefault?.()
  event?.stopPropagation?.()
  if (!selectedIds.value.has(target.id)) selectedIds.value = new Set([target.id])
  selectedId.value = target.id
  lastClickedId = target.id
  const ids = normalizeLiteratureIds([...selectedIds.value])
  const anchor = event?.currentTarget?.getBoundingClientRect?.()
  const width = 208
  const height = Math.min(360, 76 + (collections.value.length + 1) * 30)
  let x = 16
  let y = 16
  if (anchor) {
    x = Math.min(Math.max(8, anchor.left), Math.max(8, window.innerWidth - width - 8))
    y = anchor.bottom + 6
    if (y + height > window.innerHeight - 8) y = Math.max(8, anchor.top - height - 6)
  }
  quickClassify.value = { visible: true, x, y, ids }
}
const quickClassifyItems = computed(() => quickClassify.value.ids
  .map(id => items.value.find(item => item.id === id))
  .filter(Boolean))
const quickClassifyHasAny = computed(() => quickClassifyItems.value.some(item => item.collection_ids.length))
function quickCollectionState(collectionId) {
  const list = quickClassifyItems.value
  if (!list.length) return 'none'
  const count = list.filter(item => item.collection_ids.includes(collectionId)).length
  if (!count) return 'none'
  return count === list.length ? 'all' : 'some'
}
async function toggleQuickCollection(collection) {
  const ids = quickClassify.value.ids
  if (!ids.length || quickBusy.value) return
  const state = quickCollectionState(collection.id)
  quickBusy.value = true
  error.value = ''
  try {
    await api.setLiteratureCollections(props.projectId, ids, [collection.id], state === 'all' ? 'remove' : 'add')
    await load({ silent: true })
    flash(state === 'all'
      ? `已从「${collection.name}」移除 ${ids.length} 篇文献`
      : `已将 ${ids.length} 篇文献加入「${collection.name}」`)
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    quickBusy.value = false
  }
}
async function clearQuickCollections() {
  const ids = quickClassify.value.ids
  if (!ids.length || quickBusy.value) return
  quickBusy.value = true
  error.value = ''
  try {
    await api.setLiteratureCollections(props.projectId, ids, [], 'clear')
    await load({ silent: true })
    flash(`已清空 ${ids.length} 篇文献的分类`)
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    quickBusy.value = false
  }
}

async function openInCloneWorkbench(item = selected.value, attachment = null) {
  if (!item) return
  if (props.projectId === 0) {
    const previewTarget = attachment || pdfAttachmentsOf(item)[0] || attachmentsOf(item)[0]
    if (!previewTarget) return
    detailError.value = ''
    try {
      await api.openLiteratureAttachment(props.projectId, item.id, 'preview', previewTarget.id || 0)
    } catch (failure) {
      detailError.value = errorMessage(failure)
    }
    return
  }
  const target = attachment || pdfAttachmentsOf(item)[0]
  if (!target) return
  detailError.value = ''
  try {
    selectedId.value = item.id
    const file = {
      type: 'literature',
      itemId: item.id,
      attachmentId: target.id || 0,
      name: target.name,
      kind: attachmentKind({ attachment_name: target.name })
    }
    const result = parallelView?.openInCloneWorkbench
      ? await parallelView.openInCloneWorkbench(file)
      : await workbench.open(props.projectId, file, 'clone')
    if (result === 'limit') { detailError.value = '工作台最多同时打开 24 个标签，请先关闭一个。'; return }
    if (result === 'invalid') { detailError.value = '这个附件不能在工作台打开。'; return }
    flash('已在分身工作台打开')
  } catch (failure) {
    detailError.value = errorMessage(failure)
  }
}
async function openInWorkbench(item = selected.value, attachment = null) {
  if (!item) return
  const target = attachment || item.attachments?.[0] || (item.attachment_name ? { id: 0, path: item.attachment_path, name: item.attachment_name } : null)
  if (!target) return
  detailError.value = ''
  if (props.projectId === 0) {
    const ext = attachmentExtension(target.name || target.path || '').toLowerCase()
    if (ext === 'pdf') { await openPdfReader(item, target); return }
    try {
      await api.openLiteratureAttachment(props.projectId, item.id, 'open', target.id || 0)
    } catch (failure) {
      detailError.value = errorMessage(failure)
    }
    return
  }
  if (await openInLatex(router, props.projectId, { type: 'literature', itemId: item.id, attachmentId: target.id || 0, name: target.name })) return
  try {
    const result = await workbench.open(props.projectId, { type: 'literature', itemId: item.id, attachmentId: target.id || 0, name: target.name, kind: attachmentKind({ attachment_name: target.name }) })
    if (result === 'limit') { detailError.value = '工作台最多同时打开 24 个标签，请先关闭一个。'; return }
    if (result === 'invalid') { detailError.value = '这个附件不能在工作台打开。'; return }
    if (result === 'ok' || result === 'existing') router.push({ name: 'Project', params: { id: props.projectId, section: 'workbench' } })
  } catch (failure) {
    detailError.value = errorMessage(failure)
  }
}
async function attachFile() {
  if (!selected.value || busy.value) return
  busy.value = '正在链接附件…'
  detailError.value = ''
  try {
    const updated = await api.attachLiteratureFile(props.projectId, selected.value.id)
    if (updated) {
      await load()
      selectedId.value = updated.id
      expandItem(updated.id)
      flash('已链接附件。')
    }
  } catch (failure) {
    detailError.value = errorMessage(failure)
  } finally {
    busy.value = ''
  }
}
function detailAttachmentAction(action) {
  detailMoreOpen.value = false
  const item = selected.value
  if (!item) return
  if (action === 'open' || action === 'preview' || action === 'reveal') openAttachment(action)
  else if (action === 'attach') attachFile()
  else if (action === 'detach') detachAttachmentFor(item, attachmentsOf(item)[0] || null)
}
function openPdfTools() {
  if (!selected.value) return
  const attachment = selected.value.attachments?.[0]
  openPdfAttachmentFor(selected.value, attachment)
}
async function openAttachment(mode) {
  if (!selected.value) return
  detailError.value = ''
  try {
    await api.openLiteratureAttachment(props.projectId, selected.value.id, mode, selected.value.attachments?.[0]?.id || 0)
  } catch (failure) {
    detailError.value = errorMessage(failure)
  }
}
async function openExternal(value) {
  const text = String(value || '').trim()
  if (!text) return
  detailError.value = ''
  const target = /^[a-z][\w+.-]*:/i.test(text) ? text : `https://${text}`
  try {
    if (props.projectId === 0) {
      await api.openExternalUrl(target)
      return
    }
    const result = await workbench.openWeb(props.projectId, target)
    if (result === 'limit') { detailError.value = '工作台最多同时打开 24 个标签，请先关闭一个。'; return }
    if (result === 'invalid') { detailError.value = '这个网址不能在工作台打开。'; return }
    if (result === 'ok' || result === 'existing') router.push({ name: 'Project', params: { id: props.projectId, section: 'workbench' } })
  } catch (failure) {
    detailError.value = errorMessage(failure)
  }
}
function openDoi() {
  const doi = String(selected.value?.doi || '').replace(/^https?:\/\/(dx\.)?doi\.org\//i, '').replace(/^doi:\s*/i, '').trim()
  if (doi) openExternal(`https://doi.org/${encodeURI(doi)}`)
}

async function openPdfReader(item, attachment = null) {
  const target = attachment || pdfAttachmentsOf(item)[0] || attachmentsOf(item)[0]
  if (!item || !target) return
  const seq = ++readerSeq
  readerState.value = { itemId: item.id, attachmentId: target.id || 0, name: target.name || item.title, item, attachment: target }
  readerData.value = ''
  readerPath.value = ''
  readerError.value = ''
  readerLoading.value = true
  try {
    const payload = await api.readWorkbenchFile(props.projectId, { type: 'literature', itemId: item.id, attachmentId: target.id || 0 })
    if (seq !== readerSeq) return
    if (payload?.type !== 'pdf' || !payload?.data) { readerError.value = '此附件暂不支持内置阅读'; return }
    readerData.value = payload.data
    readerPath.value = payload.path || target.path || ''
  } catch (failure) {
    if (seq === readerSeq) readerError.value = errorMessage(failure)
  } finally {
    if (seq === readerSeq) readerLoading.value = false
  }
}
function closePdfReader() {
  readerSeq += 1
  readerState.value = null
  readerData.value = ''
  readerError.value = ''
  readerLoading.value = false
}
function openReaderPdfTools() {
  const state = readerState.value
  closePdfReader()
  if (state?.item) openPdfAttachmentFor(state.item, state.attachment)
}
async function onReaderQuote(payload) {
  if (!payload?.text) return
  try {
    await api.writeClipboardText(payload.text)
    flash('引用文本已复制')
  } catch { /* 剪贴板不可用时忽略 */ }
}
function normDoiValue(value) {
  return String(value || '').trim().toLowerCase().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '').replace(/^doi:\s*/i, '')
}
function normTitleValue(value) {
  return String(value || '').trim().toLowerCase().replace(/\s+/g, ' ')
}
const copyPickerFiltered = computed(() => {
  const needle = hubProjectPicker.value.query.trim().toLowerCase()
  const list = hubProjectPicker.value.projects || []
  if (!needle) return list
  return list.filter(p => `${p.name || ''} ${p.status || ''}`.toLowerCase().includes(needle))
})
async function openCopyToProjects(ids) {
  const clean = [...new Set((Array.isArray(ids) ? ids : [ids]).map(Number).filter(id => Number.isSafeInteger(id) && id > 0))]
  if (!clean.length) return
  closeMenu()
  hubProjectPicker.value = { visible: true, ids: clean, query: '', projects: hubProjectPicker.value.projects, loading: !hubProjectPicker.value.projects.length, busyId: null, error: '' }
  if (!hubProjectPicker.value.projects.length) {
    try { hubProjectPicker.value.projects = await api.getProjects() } catch (failure) { hubProjectPicker.value.error = errorMessage(failure) } finally { hubProjectPicker.value.loading = false }
  }
}
async function copyItemsToProject(project) {
  const projectId = Number(project?.id)
  if (!projectId || hubProjectPicker.value.busyId) return
  hubProjectPicker.value.busyId = projectId
  hubProjectPicker.value.error = ''
  let copied = 0
  try {
    const existing = await api.listLiterature(projectId).catch(() => [])
    const known = Array.isArray(existing) ? [...existing] : []
    const sourceIds = [...hubProjectPicker.value.ids]
    for (const id of sourceIds) {
      const source = items.value.find(row => row.id === id)
      if (!source) continue
      const doi = normDoiValue(source.doi)
      const titleKey = normTitleValue(source.title)
      let target = known.find(item => (doi && normDoiValue(item.doi) === doi) || normTitleValue(item.title) === titleKey)
      if (!target) {
        target = await api.saveLiteratureItem(projectId, {
          title: source.title,
          authors: source.authors || '',
          year: source.year ?? null,
          journal: source.journal || '',
          doi: source.doi || '',
          url: source.url || '',
          abstract: source.abstract || '',
          tags: source.tags || '',
          notes: source.notes || '',
          collection_ids: []
        })
        known.push(target)
        copied += 1
      }
      for (const att of attachmentsOf(source)) {
        if (att.path) await api.attachLiteraturePath(projectId, target.id, att.path, att.name)
      }
    }
    hubProjectPicker.value.visible = false
    flash(copied ? `已存入「${project.name}」${copied} 篇` : `「${project.name}」已收录这些文献`)
  } catch (failure) {
    hubProjectPicker.value.error = errorMessage(failure)
  } finally {
    hubProjectPicker.value.busyId = null
  }
}

watch(filtered, list => {
  if (list.some(item => item.id === selectedId.value)) return
  selectedId.value = list[0]?.id ?? null
})
watch(tagCounts, list => {
  if (activeTag.value && !list.some(tag => tag.name === activeTag.value)) activeTag.value = ''
})
watch(selectedId, () => { detailError.value = ''; detailMoreOpen.value = false })
watch([columnOrder, columnWidths], saveColumnConfig, { deep: true })
watch(headRowEl, el => {
  columnDrag?.destroy()
  columnDrag = el ? createFloatingTabDrag(el, {
    itemSelector: '.bp-lit-hcell',
    ignoreSelector: '.bp-lit-col-resize',
    accent: '#2e6e8e',
    getShiftTargets: columnShiftTargets,
    getSettleSlot: columnSettleSlot,
    onReorder: reorderLiteratureColumns
  }) : null
})
watch(() => props.projectId, () => { resetState(); applyColumnConfig(props.projectId); load() })
onMounted(() => {
  load()
  unsubscribeLive = api.onProjectDbChange?.(scheduleLiveReload) || null
  unsubscribeLiveChange = onLiveChange(props.projectId, 'literature', scheduleLiveReload)
  if (props.projectId === 0) unsubscribeHubLive = api.hub?.onChanged?.(payload => {
    if (!payload || payload.scope !== 'hub-tools') return
    if (!payload.domain || payload.domain === 'literature') scheduleLiveReload()
  }) || null
  document.addEventListener('click', onDocumentClick)
  document.addEventListener('keydown', onDocumentKeydown)
  document.addEventListener('scroll', onDocumentScroll, true)
})
onActivated(() => {
  viewActive = true
  if (editor.value?.open) editor.value.close()
  if (lastSignature) load({ silent: true })
})
onDeactivated(() => {
  viewActive = false
  closeMenu()
  closePdfReader()
  if (hubProjectPicker.value.visible) hubProjectPicker.value.visible = false
  if (editor.value?.open) editor.value.close()
})
onBeforeUnmount(() => {
  loadSeq += 1
  viewActive = false
  columnDrag?.destroy()
  columnDrag = null
  unsubscribeLive?.()
  unsubscribeLiveChange?.()
  unsubscribeLiveChange = null
  unsubscribeHubLive?.()
  unsubscribeHubLive = null
  readerSeq += 1
  clearTimeout(liveTimer)
  clearTimeout(noticeTimer)
  document.removeEventListener('click', onDocumentClick)
  document.removeEventListener('keydown', onDocumentKeydown)
  document.removeEventListener('scroll', onDocumentScroll, true)
})
</script>

<template>
  <div class="bp-lit-shell" @dragover="onShellDragOver" @dragleave="onDragLeave" @drop.prevent="onDrop">
    <div v-if="dragActive" class="bp-lit-drop">
      <span v-if="dragKind === 'bib'">松开以导入 BibTeX</span>
      <span v-else-if="dragTargetName">松开添加到「{{ dragTargetName }}」</span>
      <span v-else>拖到具体文献上以添加附件</span>
      <small v-if="dragKind !== 'bib'">BibTeX 可直接松手导入</small>
    </div>

    <aside class="bp-lit-rail" aria-label="文献分类与标签">
      <div class="bp-lit-seg" :class="{ 'is-unfiled': activeCollection === 'unfiled' }">
        <span class="bp-lit-seg-thumb" aria-hidden="true"></span>
        <button type="button" :class="{ on: activeCollection === 'all' }" :aria-pressed="activeCollection === 'all'" @click="selectCollection('all')"><span>全部</span><b>{{ items.length }}</b></button>
        <button type="button" :class="{ on: activeCollection === 'unfiled' }" :aria-pressed="activeCollection === 'unfiled'" @click="selectCollection('unfiled')"><span>未分类</span><b>{{ unfiledCount }}</b></button>
      </div>
      <div class="bp-lit-rail-scroll">
        <section class="bp-lit-rail-section">
          <div class="bp-lit-sec-head">
            <span>分类</span>
            <button type="button" class="bp-lit-rail-add" aria-label="新建分类" title="新建分类" @click="toggleCollectionForm">
              <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
            </button>
          </div>
          <form v-if="addingCollection" class="bp-lit-add" @submit.prevent="addCollection" @keydown.esc.prevent="cancelCollection">
            <input ref="collectionInput" v-model="newCollection" class="bm-form-control" maxlength="80" placeholder="分类名称" />
            <button type="submit" class="bp-lit-btn is-primary sm" :disabled="!!busy">创建</button>
          </form>
          <p v-if="collectionError" class="bp-error bp-lit-rail-error" role="alert">{{ collectionError }}</p>
          <div class="bp-lit-collections">
            <div v-for="collection in collections" :key="collection.id" class="bp-lit-collection" :class="{ active: activeCollection === collection.id, 'drag-over': litDropTarget === collection.id }" @dragover="onLiteratureTargetOver($event, collection.id)" @dragleave="onLiteratureTargetLeave($event, collection.id)" @drop.stop.prevent="onLiteratureTargetDrop($event, collection.id)">
              <button type="button" class="bp-lit-nav" :aria-pressed="activeCollection === collection.id" @click="selectCollection(collection.id)"><i class="bp-lit-col-dot" aria-hidden="true"></i><span class="bp-lit-nav-name">{{ collection.name }}</span><small>{{ collection.item_count }}</small></button>
              <button type="button" class="bp-lit-delete" :aria-label="`删除分类 ${collection.name}`" :title="`删除分类「${collection.name}」，文献不会删除`" :disabled="!!busy" @click.stop="removeCollection(collection)">
                <svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>
              </button>
            </div>
            <p v-if="!collections.length && !addingCollection" class="bp-lit-rail-empty">还没有分类</p>
          </div>
        </section>
        <div v-if="tagCounts.length" class="bp-lit-rule"></div>
        <section v-if="tagCounts.length" class="bp-lit-rail-section">
          <div class="bp-lit-sec-head">
            <span>标签</span>
            <button v-if="activeTag" type="button" class="bp-lit-clear" @click="activeTag = ''">清除</button>
          </div>
          <div class="bp-lit-tags">
            <button v-for="tag in tagCounts" :key="tag.name" type="button" class="bp-lit-tag" :class="{ active: activeTag === tag.name, 'is-related': relatedTags.has(tag.name.toLocaleLowerCase()) }" :aria-pressed="activeTag === tag.name" @click="selectTag(tag.name)">{{ tag.name }} <span>{{ tag.count }}</span></button>
          </div>
        </section>
      </div>
    </aside>

    <section class="bp-lit-list" aria-labelledby="lit-list-title">
      <header class="bp-lit-list-head">
        <div class="bp-lit-list-title">
          <h2 id="lit-list-title">{{ activeCollectionName }}</h2>
          <span class="bp-lit-count">{{ filtered.length }} 篇</span>
        </div>
        <div class="bp-lit-tools">
          <label class="bp-lit-search" for="lit-search-input">
            <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>
            <input id="lit-search-input" ref="searchInput" v-model="query" type="search" placeholder="搜索" aria-label="搜索标题、作者、期刊、DOI、标签" />
          </label>
          <button type="button" class="bp-lit-tool" :class="{ 'is-on': onlyAttached }" title="仅有附件" aria-label="仅有附件" :aria-pressed="onlyAttached" @click="onlyAttached = !onlyAttached">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m20 11.5-7.1 7.1a4.2 4.2 0 0 1-5.9-5.9l7.3-7.3a2.8 2.8 0 0 1 4 4l-7.3 7.3a1.4 1.4 0 0 1-2-2l6.4-6.4"/></svg>
          </button>
          <button type="button" class="bp-lit-tool" title="导入 BibTeX" aria-label="导入 BibTeX" :disabled="!!busy" @click="importBib">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V4"/><path d="m7.5 9.5 4.5-4.5 4.5 4.5"/><path d="M4.5 15.5v2.5a1.5 1.5 0 0 0 1.5 1.5h12a1.5 1.5 0 0 0 1.5-1.5v-2.5"/></svg>
          </button>
          <button type="button" class="bp-lit-tool is-primary" title="添加文献" aria-label="添加文献" @click="openEditor()">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
          </button>
        </div>
      </header>
      <div v-if="error || loadError || busy || notice" class="bp-lit-messages">
        <p v-if="error" class="bp-error" role="alert">{{ error }}</p>
        <p v-if="loadError" class="bp-error" role="alert">{{ loadError }}</p>
        <p v-if="busy" class="bp-notice" role="status">{{ busy }}</p>
        <p v-if="notice" class="bp-notice" role="status">{{ notice }}</p>
      </div>
      <div v-if="activeTag || onlyAttached || attachmentFilter" class="bp-lit-active-filters">
        <button v-if="activeTag" type="button" class="bp-lit-filter-chip" @click="activeTag = ''">标签：<b>{{ activeTag }}</b> ×</button>
        <button v-if="onlyAttached" type="button" class="bp-lit-filter-chip" @click="onlyAttached = false">仅有附件 ×</button>
        <button v-if="attachmentFilter" type="button" class="bp-lit-filter-chip" @click="attachmentFilter = ''">附件：{{ attachmentFilter.toUpperCase() }} ×</button>
        <button type="button" class="bp-lit-filter-clear" @click="clearFilters">清除筛选</button>
      </div>
      <div v-if="filtered.length" class="bp-lit-list-body" :style="{ '--lit-cols': columnTemplate }" tabindex="0" role="region" aria-labelledby="lit-list-title">
        <div ref="headRowEl" class="bp-lit-headrow">
          <div v-for="key in columnOrder" :key="key" class="bp-lit-hcell" :class="[`bp-lit-col-${key}`, { 'is-sorted': sortKey === key }]" :data-drag-key="key">
            <button type="button" class="bp-lit-hcell-btn" :title="`点击排序；拖拽表头调整列顺序`" :aria-sort="sortKey === key ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'" @click="sortBy(key)">
              {{ columnDef(key)?.label || key }}
              <span v-if="sortKey === key" class="bp-lit-sort-mark" aria-hidden="true">{{ sortDir === 'asc' ? '▲' : '▼' }}</span>
            </button>
            <span class="bp-lit-col-resize" role="separator" aria-orientation="vertical" title="拖动调整列宽" @pointerdown.stop.prevent="startColumnResize(key, $event)" @click.stop></span>
          </div>
        </div>
        <div class="bp-lit-rows">
          <div v-for="(item, index) in filtered" :key="item.id" class="bp-lit-lgroup" :style="{ '--i': index }">
            <div class="bp-lit-lrow" :class="{ selected: selectedId === item.id, 'multi-selected': selectedIds.has(item.id), 'drag-target': dragTargetId === item.id, 'is-dragging': litDragIds.includes(item.id) }" draggable="true" tabindex="0" @click="onItemClick($event, item)" @keydown.enter="onItemClick($event, item)" @contextmenu.prevent="openItemMenu($event, item)" @dragstart="onLiteratureDragStart($event, item)" @dragend="onLiteratureDragEnd" @dragover.stop="onRowDragOver($event, item)" @dragleave="onRowDragLeave($event, item)" @drop.stop.prevent="onRowDrop($event, item)">
              <template v-for="key in columnOrder" :key="key">
                <div v-if="key === 'title'" class="bp-lit-lc bp-lit-lc-title">
                  <button v-if="attachmentsOf(item).length" type="button" class="bp-lit-chev" :class="{ open: isExpanded(item.id) }" :aria-expanded="isExpanded(item.id)" :aria-label="isExpanded(item.id) ? '折叠附件' : '展开附件'" @click.stop="toggleExpanded(item)">
                    <svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>
                  </button>
                  <span v-else class="bp-lit-chev is-ghost" aria-hidden="true">
                    <svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"/></svg>
                  </span>
                  <span class="bp-lit-title" :title="item.title">{{ item.title }}</span>
                </div>
                <div v-else-if="key === 'authors'" class="bp-lit-lc bp-lit-lc-authors" :title="item.authors || '—'">{{ item.authors || '—' }}</div>
                <div v-else-if="key === 'year'" class="bp-lit-lc bp-lit-lc-year bp-mono">{{ item.year || '—' }}</div>
                <div v-else-if="key === 'journal'" class="bp-lit-lc bp-lit-lc-journal" :title="item.journal || '—'">{{ item.journal || '—' }}</div>
                <div v-else-if="key === 'updated'" class="bp-lit-lc bp-lit-lc-updated bp-mono">{{ updatedDate(item.updated_at) }}</div>
              </template>
            </div>
            <div v-if="isExpanded(item.id)" class="bp-lit-lattach">
              <div class="bp-lit-attach-strip">
                <template v-for="attachment in attachmentsOf(item)" :key="attachment.id || attachment.path">
                  <input v-if="isRenamingAttachment(item, attachment)" v-model="renameAttachmentDraft" class="bp-finder-rename-input bp-lit-rename-input" maxlength="255" :disabled="renameAttachmentBusy" :aria-label="`重命名附件 ${attachment.name}`" @click.stop @keydown.enter.prevent="commitAttachmentRename(item, attachment)" @keydown.esc.prevent.stop="cancelAttachmentRename" @blur="commitAttachmentRename(item, attachment)">
                  <button v-else type="button" class="bp-lit-attach-file" :title="`打开 ${attachment.name}`" @click.stop="openAttachmentFor(item, attachment)" @contextmenu.prevent.stop="openAttachmentMenu($event, item, attachment)">{{ attachment.name }}</button>
                </template>
              </div>
            </div>
          </div>
        </div>
      </div>
      <div v-else-if="loading" class="bp-empty bp-lit-empty"><p>正在读取文献库…</p></div>
      <div v-else-if="loadError" class="bp-empty bp-lit-empty">
        <span class="bp-empty-icon" aria-hidden="true">▤</span>
        <h3>无法读取文献库</h3>
        <button type="button" class="bp-lit-btn" @click="load">重试</button>
      </div>
      <div v-else class="bp-empty bp-lit-empty">
        <span class="bp-empty-icon" aria-hidden="true">▤</span>
        <h3>{{ emptyTitle }}</h3>
        <p v-if="emptyHint">{{ emptyHint }}</p>
        <button v-if="emptyAction === 'add'" type="button" class="bp-lit-btn is-primary" @click="openEditor()">{{ emptyAddLabel }}</button>
        <button v-else-if="emptyAction === 'clear'" type="button" class="bp-lit-btn" @click="clearFilters">清除筛选</button>
      </div>
      <footer class="bp-lit-foot"><span>共 {{ items.length }} 条</span><span>{{ filtered.length }} 条显示 · {{ attachedCount }} 个附件</span></footer>
    </section>

    <aside class="bp-lit-detail" aria-label="文献详情" @contextmenu.prevent="selected && openItemMenu($event, selected)">
      <template v-if="selected">
        <div class="bp-lit-detail-scroll">
          <div :key="selected.id" class="bp-lit-detail-inner">
            <h2 id="lit-detail-title" class="bp-lit-detail-title">{{ selected.title }}</h2>
            <p class="bp-lit-detail-authors">{{ selected.authors || '未填写作者' }}</p>
            <p class="bp-lit-detail-venue"><span class="bp-lit-venue-year bp-mono">{{ selected.year || '—' }}</span><i aria-hidden="true">·</i><span>{{ selected.journal || '—' }}</span></p>
            <div v-if="collectionsOf(selected).length || tagsOf(selected).length" class="bp-lit-chips">
              <button v-for="collection in collectionsOf(selected)" :key="collection.id" type="button" class="bp-lit-chip bp-lit-chip-col" @click="selectCollection(collection.id)"><i aria-hidden="true"></i>{{ collection.name }}</button>
              <button v-for="tag in tagsOf(selected)" :key="tag" type="button" class="bp-lit-chip bp-lit-chip-tag" :class="{ 'is-on': activeTag === tag }" :aria-pressed="activeTag === tag" @click="selectTag(tag)"># {{ tag }}</button>
            </div>
            <div class="bp-lit-meta">
              <div v-if="selected.doi" class="bp-lit-meta-row">
                <span class="bp-lit-meta-label">DOI</span>
                <button type="button" class="bp-lit-meta-value bp-lit-meta-link bp-mono" title="点击复制 DOI" @click="copyText(doiLink(selected.doi), '已复制 DOI。')">{{ selected.doi }}</button>
              </div>
              <div v-if="selectedLink" class="bp-lit-meta-row">
                <span class="bp-lit-meta-label">链接</span>
                <button type="button" class="bp-lit-meta-value bp-lit-meta-link" :title="`点击复制链接：${selectedLink}`" @click="copyText(selectedLink, '已复制链接。')">{{ selectedLink }}</button>
              </div>
              <div class="bp-lit-meta-row">
                <span class="bp-lit-meta-label">最后更新</span>
                <span class="bp-lit-meta-value bp-mono">{{ dateTime(selected.updated_at) }}</span>
              </div>
            </div>
            <div v-if="projectId === 0" class="bp-lit-hub-cta">
              <button type="button" class="bp-lit-btn is-primary" :disabled="!!busy" @click="openCopyToProjects([selected.id])">存入到项目…</button>
            </div>
            <section class="bp-lit-sec">
              <h3>摘要</h3>
              <div class="bp-lit-text" :class="{ 'is-empty': !selected.abstract }">{{ selected.abstract || '暂无摘要' }}</div>
            </section>
            <section class="bp-lit-sec">
              <h3>笔记</h3>
              <div class="bp-lit-text" :class="{ 'is-empty': !selected.notes }">{{ selected.notes || '暂无笔记' }}</div>
            </section>
            <section class="bp-lit-sec">
              <h3>附件</h3>
              <template v-if="attachmentsOf(selected).length">
                <div v-for="attachment in attachmentsOf(selected)" :key="attachment.id || attachment.path" class="bp-lit-filecard" @contextmenu.prevent.stop="openAttachmentMenu($event, selected, attachment)">
                  <input v-if="isRenamingAttachment(selected, attachment)" v-model="renameAttachmentDraft" class="bp-finder-rename-input bp-lit-rename-input" maxlength="255" :disabled="renameAttachmentBusy" :aria-label="`重命名附件 ${attachment.name}`" @click.stop @keydown.enter.prevent="commitAttachmentRename(selected, attachment)" @keydown.esc.prevent.stop="cancelAttachmentRename" @blur="commitAttachmentRename(selected, attachment)">
                  <span v-else class="bp-lit-file-name" :title="attachment.name">{{ attachment.name }}</span>
                </div>
                <div class="bp-lit-attach-actions">
                  <button type="button" class="bp-lit-btn is-primary" :disabled="!!busy" @click="openInWorkbench()">{{ projectId === 0 ? (itemHasPdf(selected) ? '阅读' : '打开') : '工作台' }}</button>
                  <button v-if="projectId === 0 ? attachmentsOf(selected).length : itemHasPdf(selected)" type="button" class="bp-lit-btn" :disabled="!!busy" @click="openInCloneWorkbench(selected)">{{ projectId === 0 ? '预览' : '分身' }}</button>
                  <button v-if="itemHasPdf(selected)" type="button" class="bp-lit-btn bp-pdf-tool" aria-label="编辑 PDF" title="编辑 PDF：标注、页面整理、导出、OCR" :disabled="!!busy" @click="openPdfTools">编辑 PDF</button>
                  <div class="bp-lit-more-wrap">
                    <button type="button" class="bp-lit-btn" aria-haspopup="menu" :aria-expanded="detailMoreOpen" @click.stop="detailMoreOpen = !detailMoreOpen">更多</button>
                    <div v-if="detailMoreOpen" class="bp-lit-more-menu" role="menu" @click.stop>
                      <button type="button" role="menuitem" class="bp-lit-more-item" @click="detailAttachmentAction('open')">打开原件</button>
                      <button type="button" role="menuitem" class="bp-lit-more-item" @click="detailAttachmentAction('preview')">快速预览</button>
                      <button type="button" role="menuitem" class="bp-lit-more-item" @click="detailAttachmentAction('reveal')">在 Finder 显示</button>
                      <button type="button" role="menuitem" class="bp-lit-more-item" @click="detailAttachmentAction('attach')">添加附件</button>
                      <div class="bp-lit-more-sep" role="separator"></div>
                      <button type="button" role="menuitem" class="bp-lit-more-item is-danger" @click="detailAttachmentAction('detach')">移除附件</button>
                    </div>
                  </div>
                </div>
              </template>
              <template v-else>
                <div class="bp-lit-detail-empty"><span>未链接附件</span><button type="button" class="bp-lit-btn sm" :disabled="!!busy" @click="attachFile">添加附件</button></div>
              </template>
              <p v-if="detailError" class="bp-error" role="alert">{{ detailError }}</p>
            </section>
          </div>
        </div>
      </template>
      <div v-else class="bp-empty bp-lit-empty">
        <span class="bp-empty-icon" aria-hidden="true">▤</span>
        <h3>选择一条文献</h3>
      </div>
    </aside>
  </div>

  <div v-if="readerState" class="bp-lit-reader-mask" @mousedown.self="closePdfReader">
    <div class="bp-lit-reader-modal" role="dialog" aria-modal="true" :aria-label="readerState.name">
      <header class="bp-lit-reader-head">
        <span class="bp-lit-reader-title" :title="readerState.name">{{ readerState.name }}</span>
        <div class="bp-lit-reader-actions">
          <button v-if="itemHasPdf(readerState.item)" type="button" class="bp-lit-btn sm" :disabled="!!busy" @click="openReaderPdfTools">编辑 PDF</button>
          <button type="button" class="bp-lit-btn sm" @click="closePdfReader">关闭</button>
        </div>
      </header>
      <div class="bp-lit-reader-body">
        <PdfViewer v-if="readerData" :data="readerData" :project-id="0" :file-path="readerPath" @quote="onReaderQuote" />
        <p v-else class="bp-lit-reader-status" :class="{ 'is-error': readerError }">{{ readerError || '正在载入…' }}</p>
      </div>
    </div>
  </div>

  <div v-if="hubProjectPicker.visible" class="bp-lit-reader-mask" @mousedown.self="!hubProjectPicker.busyId && (hubProjectPicker.visible = false)">
    <div class="bp-lit-hub-modal" role="dialog" aria-modal="true" aria-label="存入到项目">
      <header class="bp-lit-hub-modal-head">
        <h3>存入到项目</h3>
        <button type="button" class="bm-modal-close" aria-label="关闭" :disabled="Boolean(hubProjectPicker.busyId)" @click="hubProjectPicker.visible = false">×</button>
      </header>
      <div class="bp-lit-hub-modal-search">
        <input v-model="hubProjectPicker.query" class="bm-form-control" type="search" placeholder="搜索项目" :disabled="hubProjectPicker.loading" />
      </div>
      <p v-if="hubProjectPicker.error" class="bp-error bp-lit-hub-modal-error" role="alert">{{ hubProjectPicker.error }}</p>
      <div class="bp-lit-hub-modal-list">
        <button v-for="p in copyPickerFiltered" :key="p.id" type="button" class="bp-lit-hub-proj-row" :disabled="Boolean(hubProjectPicker.busyId)" @click="copyItemsToProject(p)">
          <span class="bp-lit-hub-proj-name">{{ p.name }}</span>
          <small>{{ hubProjectPicker.busyId === Number(p.id) ? '保存中…' : (p.status || '') }}</small>
        </button>
        <p v-if="!hubProjectPicker.loading && !copyPickerFiltered.length" class="bp-lit-hub-modal-empty">{{ hubProjectPicker.projects.length ? '没有匹配的项目' : '暂无项目' }}</p>
      </div>
    </div>
  </div>

  <PdfToolsDialog v-if="pdfTarget" ref="pdfTools" :project-id="projectId" :file-ref="{ type: 'literature', itemId: pdfTarget.itemId, attachmentId: pdfTarget.attachmentId }" :name="pdfTarget.name" @saved="onPdfSaved" />

  <dialog ref="editor" class="bm-modal bp-dialog bp-lit-editor" aria-labelledby="lit-editor-title" @cancel="saving && $event.preventDefault()" @click.self="closeEditor">
    <form @submit.prevent="saveItem">
      <header class="bm-modal-header"><h2 id="lit-editor-title">{{ form.id ? '编辑文献' : '添加文献' }}</h2><button type="button" class="bm-modal-close" aria-label="关闭" @click="closeEditor">×</button></header>
      <div class="bm-modal-body bp-fields">
        <p v-if="editorError" class="bp-error" role="alert">{{ editorError }}</p>
        <label>标题 <input ref="titleInput" v-model="form.title" class="bm-form-control" required maxlength="300" /></label>
        <div class="bp-field-row"><label>作者 <input v-model="form.authors" class="bm-form-control" maxlength="500" placeholder="多位作者用 ; 分隔" /></label><label>年份 <input v-model="form.year" class="bm-form-control" type="number" min="1000" max="3000" /></label></div>
        <div class="bp-field-row"><label>期刊 / 出版方 <input v-model="form.journal" class="bm-form-control" maxlength="200" /></label><label>DOI <input v-model="form.doi" class="bm-form-control" maxlength="200" /></label></div>
        <label>链接 <input v-model="form.url" class="bm-form-control" maxlength="1000" placeholder="https://" /></label>
        <label>标签 <input v-model="form.tags" class="bm-form-control" maxlength="1000" placeholder="用逗号分隔，例如：供应链, 网络, 必读" /></label>
        <fieldset v-if="collections.length" class="bp-lit-collection-picker"><legend>分类</legend><label v-for="collection in collections" :key="collection.id" class="bp-check"><input v-model="form.collection_ids" type="checkbox" :value="collection.id" /> {{ collection.name }}</label></fieldset>
        <p v-else class="bp-empty-text">还没有分类，可先在左侧新建。</p>
        <label>摘要 <textarea v-model="form.abstract" class="bm-form-control" rows="3" maxlength="20000" /></label>
        <label>笔记 <textarea v-model="form.notes" class="bm-form-control" rows="3" maxlength="20000" /></label>
      </div>
      <footer class="bm-modal-footer"><button type="button" class="bm-btn bm-btn-ghost" @click="closeEditor">取消</button><button type="submit" class="bm-btn bm-btn-primary" :disabled="saving">{{ saving ? '保存中…' : '保存文献' }}</button></footer>
    </form>
  </dialog>

  <div v-if="quickClassify.visible" class="bp-overview-menu bp-lit-quickmenu bp-cmenu" role="menu" aria-label="快速分类" :style="{ left: `${quickClassify.x}px`, top: `${quickClassify.y}px` }" @click.stop @contextmenu.prevent>
    <div class="bp-lit-menu-caption">快速分类 · {{ quickClassify.ids.length }} 篇</div>
    <button v-for="collection in collections" :key="collection.id" type="button" role="menuitemcheckbox" class="bp-overview-menu-item bp-lit-quick-item" :class="{ 'is-checked': quickCollectionState(collection.id) === 'all', 'is-mixed': quickCollectionState(collection.id) === 'some' }" :aria-checked="quickCollectionState(collection.id) === 'some' ? 'mixed' : quickCollectionState(collection.id) === 'all'" :disabled="quickBusy" @click="toggleQuickCollection(collection)">
      <span class="bp-lit-quick-check" aria-hidden="true">{{ quickCollectionState(collection.id) === 'all' ? '✓' : quickCollectionState(collection.id) === 'some' ? '–' : '' }}</span>
      <span class="bp-lit-quick-name">{{ collection.name }}</span>
    </button>
    <p v-if="!collections.length" class="bp-lit-quick-empty">还没有分类，先在左侧新建</p>
    <template v-if="quickClassifyHasAny">
      <div class="bp-overview-menu-divider" role="separator"></div>
      <button type="button" class="bp-overview-menu-item" :disabled="quickBusy" @click="clearQuickCollections">清空分类</button>
    </template>
  </div>

  <div v-if="menu.visible" class="bp-overview-menu bp-lit-context-menu bp-cmenu" :style="{ left: `${menu.x}px`, top: `${menu.y}px` }" @click.stop @contextmenu.prevent>
    <template v-if="menu.type === 'item'">
      <template v-if="selectedIds.size > 1">
        <div class="bp-lit-menu-caption">已选 {{ selectedIds.size }} 篇</div>
        <button type="button" class="bp-overview-menu-item" @click="menuOpenQuickClassify">添加分类…</button>
        <button v-if="projectId === 0" type="button" class="bp-overview-menu-item" @click="openCopyToProjects([...selectedIds])">存入到项目…</button>
        <button type="button" class="bp-overview-menu-item" @click="exportSelectedBib">导出所选 BibTeX</button>
        <button type="button" class="bp-overview-menu-item bp-danger-text" @click="removeSelected">删除所选文献</button>
      </template>
      <template v-else-if="menu.item">
        <button type="button" class="bp-overview-menu-item" @click="menuOpenQuickClassify">添加分类…</button>
        <button type="button" class="bp-overview-menu-item" @click="menuEditItem">编辑文献</button>
        <div class="bp-overview-menu-divider"></div>
        <button v-if="itemAttachments(menu.item).length" type="button" class="bp-overview-menu-item" @click="menuOpenAttachment('open')">打开附件</button>
        <button v-if="itemAttachments(menu.item).length" type="button" class="bp-overview-menu-item" @click="menuOpenWorkbench">{{ projectId === 0 ? '阅读' : '在工作台打开' }}</button>
        <button v-if="projectId > 0 && itemHasPdf(menu.item)" type="button" class="bp-overview-menu-item" @click="menuOpenCloneWorkbench">在分身中打开</button>
        <button v-if="itemAttachments(menu.item).length" type="button" class="bp-overview-menu-item" @click="menuOpenAttachment('reveal')">在 Finder 显示</button>
        <button v-if="menu.item.doi || menu.item.url" type="button" class="bp-overview-menu-item" @click="menuCopyLink">复制链接</button>
        <button type="button" class="bp-overview-menu-item" @click="exportItemBib">导出 BibTeX</button>
        <button v-if="projectId === 0" type="button" class="bp-overview-menu-item" @click="openCopyToProjects([menu.item.id])">存入到项目…</button>
        <div class="bp-overview-menu-divider"></div>
        <button type="button" class="bp-overview-menu-item bp-danger-text" @click="removeMenuItem">删除文献</button>
      </template>
    </template>
    <template v-else-if="menu.attachment">
      <button type="button" class="bp-overview-menu-item" @click="menuAttachmentAction('open')">打开</button>
      <button type="button" class="bp-overview-menu-item" @click="menuAttachmentAction('workbench')">{{ projectId === 0 ? '阅读' : '在工作台打开' }}</button>
      <button v-if="projectId > 0 && attachmentExtension(menu.attachment.name).toLowerCase() === 'pdf'" type="button" class="bp-overview-menu-item" @click="menuAttachmentAction('clone')">在分身中打开</button>
      <button type="button" class="bp-overview-menu-item" @click="menuAttachmentAction('preview')">快速预览</button>
      <button type="button" class="bp-overview-menu-item" @click="menuAttachmentAction('rename')">重命名…</button>
      <button type="button" class="bp-overview-menu-item" @click="menuAttachmentAction('reveal')">在 Finder 显示</button>
      <button v-if="attachmentExtension(menu.attachment.name).toLowerCase() === 'pdf'" type="button" class="bp-overview-menu-item" @click="menuAttachmentAction('pdf')">PDF 工具</button>
      <div class="bp-overview-menu-divider"></div>
      <button type="button" class="bp-overview-menu-item bp-danger-text" @click="menuAttachmentAction('remove')">移除附件</button>
    </template>
  </div>
</template>
