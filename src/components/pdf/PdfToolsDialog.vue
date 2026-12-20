<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { pdfjsLib } from '../../utils/pdf-worker'
import PdfPage from '../workbench/PdfPage.vue'

const pdfAssetBase = new URL('pdfjs/', document.baseURI).href

const props = defineProps({
  projectId: { type: Number, required: true },
  fileRef: { type: Object, required: true },
  name: { type: String, default: 'PDF' }
})
const emit = defineEmits(['saved'])
const api = window.electronAPI
const dialog = ref(null)
const pdf = shallowRef(null)
const data = ref('')
const info = ref(null)
const loading = ref(false)
const busy = ref('')
const error = ref('')
const notice = ref('')
const outputPath = ref('')
const pageNumber = ref(1)
const pageOrder = ref([])
const rotations = ref({})
const scale = ref(1.15)
const tool = ref('select')
const color = ref('#f5c518')
const opacity = ref(0.35)
const opacityPercent = computed(() => `${Math.round(((opacity.value - 0.1) / 0.9) * 100)}%`)
const panel = ref('marks')
const marks = ref([])
const redactions = ref([])
const dragging = ref(false)
const dragStart = ref(null)
const dragCurrent = ref(null)
const inkPoints = ref([])
const pageViewport = shallowRef(null)
const pageProxy = shallowRef(null)
const forms = ref([])
const formsLoaded = ref(false)
const formEdits = ref([])
const flattenForms = ref(false)
const ocrText = ref('')
const ocrLanguages = ref('eng+chi_sim')
const ocrStatus = ref(null)
const ocrProvider = ref('')
const fileToken = ref(0)
const history = ref([])
const historyIndex = ref(-1)
let loadToken = 0

const originalPage = computed(() => pageOrder.value[pageNumber.value - 1] ?? 0)
const pageCount = computed(() => pageOrder.value.length)
const pageDirty = computed(() => {
  if (pageOrder.value.length !== (info.value?.pageCount || 0)) return true
  if (pageOrder.value.some((value, index) => value !== index)) return true
  return Object.values(rotations.value).some(value => Number(value) % 360 !== 0)
})
const hasPending = computed(() => marks.value.length > 0 || redactions.value.length > 0 || pageDirty.value)
const canUndo = computed(() => historyIndex.value > 0)
const canRedo = computed(() => historyIndex.value >= 0 && historyIndex.value < history.value.length - 1)
const toolLabel = computed(() => ({
  select: '选择', highlight: '高亮', underline: '下划线', strikeout: '删除线',
  ink: '墨迹', note: '便签', freetext: '文字框', redact: '涂黑', text: '改文字'
}[tool.value] || tool.value))

function bytesFromBase64(value) {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}
function reset() {
  data.value = ''
  info.value = null
  loading.value = false
  busy.value = ''
  error.value = ''
  notice.value = ''
  outputPath.value = ''
  pageNumber.value = 1
  pageOrder.value = []
  rotations.value = {}
  scale.value = 1.15
  tool.value = 'select'
  color.value = '#f5c518'
  opacity.value = 0.35
  panel.value = 'marks'
  marks.value = []
  redactions.value = []
  dragging.value = false
  dragStart.value = null
  dragCurrent.value = null
  inkPoints.value = []
  pageViewport.value = null
  pageProxy.value = null
  forms.value = []
  formsLoaded.value = false
  formEdits.value = []
  flattenForms.value = false
  ocrText.value = ''
  ocrLanguages.value = 'eng+chi_sim'
  ocrStatus.value = null
  ocrProvider.value = ''
  history.value = []
  historyIndex.value = -1
  fileToken.value += 1
  try { pdf.value?.destroy() } catch { /* already closed */ }
  pdf.value = null
}
async function open() {
  reset()
  dialog.value.showModal()
  await load()
}
function close() {
  if (busy.value) return
  dialog.value?.close()
}
async function load() {
  const token = ++loadToken
  loading.value = true
  error.value = ''
  try {
    const payload = await api.readWorkbenchFile(props.projectId, props.fileRef)
    if (token !== loadToken) return
    if (payload?.type !== 'pdf') throw new Error('这个附件不是 PDF')
    data.value = payload.data
    const nextInfo = await api.pdfQuery(props.projectId, props.fileRef, 'info', {})
    if (token !== loadToken) return
    info.value = nextInfo
    pageOrder.value = Array.from({ length: nextInfo.pageCount }, (_, index) => index)
    rotations.value = {}
    pageNumber.value = 1
    const document = await pdfjsLib.getDocument({
      data: bytesFromBase64(payload.data),
      cMapUrl: `${pdfAssetBase}cmaps/`,
      cMapPacked: true,
      standardFontDataUrl: `${pdfAssetBase}standard_fonts/`,
      useSystemFonts: true
    }).promise
    if (token !== loadToken) { document.destroy(); return }
    pdf.value = document
    fileToken.value += 1
    resetHistory()
  } catch (failure) {
    if (token === loadToken) error.value = cleanError(failure)
  } finally {
    if (token === loadToken) loading.value = false
  }
}
function cleanError(failure) {
  return String(failure?.message || failure).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
}
function snapshot() {
  return JSON.parse(JSON.stringify({
    marks: marks.value,
    redactions: redactions.value,
    pageOrder: pageOrder.value,
    rotations: rotations.value,
    pageNumber: pageNumber.value
  }))
}
function resetHistory() {
  history.value = [snapshot()]
  historyIndex.value = 0
}
function pushHistory() {
  if (historyIndex.value < 0) resetHistory()
  const next = history.value.slice(0, historyIndex.value + 1)
  next.push(snapshot())
  if (next.length > 80) next.shift()
  history.value = next
  historyIndex.value = next.length - 1
}
function restoreHistory(value) {
  marks.value = value.marks
  redactions.value = value.redactions
  pageOrder.value = value.pageOrder
  rotations.value = value.rotations
  pageNumber.value = Math.min(Math.max(1, value.pageNumber), pageOrder.value.length || 1)
  pageProxy.value = null
  pageViewport.value = null
  error.value = ''
}
function undo() {
  if (historyIndex.value <= 0) return
  historyIndex.value -= 1
  restoreHistory(history.value[historyIndex.value])
}
function redo() {
  if (historyIndex.value >= history.value.length - 1) return
  historyIndex.value += 1
  restoreHistory(history.value[historyIndex.value])
}
function onHistoryKeydown(event) {
  if (!dialog.value?.open || busy.value) return
  const target = event.target
  if (target?.closest?.('input, textarea, select, [contenteditable="true"]')) return
  if (!event.metaKey && !event.ctrlKey) return
  const key = event.key.toLowerCase()
  if (key === 'z' && !event.shiftKey) {
    event.preventDefault()
    undo()
  } else if (key === 'y' || (key === 'z' && event.shiftKey)) {
    event.preventDefault()
    redo()
  }
}
function onPageReady({ page, viewport }) {
  pageProxy.value = page
  pageViewport.value = viewport
}
function goPage(value) {
  pageNumber.value = Math.max(1, Math.min(pageCount.value || 1, Number(value) || 1))
  pageProxy.value = null
  pageViewport.value = null
}
function zoom(factor) {
  scale.value = Math.max(0.5, Math.min(3, scale.value * factor))
}
function resetZoom() {
  scale.value = 1.15
}
function rotateAt(index) {
  const original = pageOrder.value[index]
  if (original == null) return
  rotations.value = { ...rotations.value, [original]: ((Number(rotations.value[original]) || 0) + 90) % 360 }
  pushHistory()
}
function moveAt(index, delta) {
  const target = index + delta
  if (target < 0 || target >= pageOrder.value.length) return
  const next = [...pageOrder.value]
  const [item] = next.splice(index, 1)
  next.splice(target, 0, item)
  pageOrder.value = next
  pageNumber.value = target + 1
  pageProxy.value = null
  pageViewport.value = null
  pushHistory()
}
function removeAt(index) {
  if (pageOrder.value.length <= 1) return
  const original = pageOrder.value[index]
  pageOrder.value = pageOrder.value.filter((_, position) => position !== index)
  const nextRotations = { ...rotations.value }
  delete nextRotations[original]
  rotations.value = nextRotations
  marks.value = marks.value.filter(mark => mark.page !== original)
  redactions.value = redactions.value.filter(mark => mark.page !== original)
  pageNumber.value = Math.min(pageNumber.value, pageOrder.value.length)
  pageProxy.value = null
  pageViewport.value = null
  pushHistory()
}
function resetPagePlan() {
  pageOrder.value = Array.from({ length: info.value?.pageCount || 0 }, (_, index) => index)
  rotations.value = {}
  pageNumber.value = 1
  pageProxy.value = null
  pageViewport.value = null
  pushHistory()
}
function pageRotation(original) {
  return ((Number(rotations.value[original]) || 0) % 360 + 360) % 360
}
function hexToRgb(value) {
  const text = String(value || '#f5c518').replace('#', '')
  return [0, 2, 4].map(index => parseInt(text.slice(index, index + 2), 16) / 255)
}
function rgbText(value) {
  return `rgb(${value.map(item => Math.round(item * 255)).join(' ')})`
}
function pdfPoint(event) {
  const viewport = pageViewport.value
  if (!viewport) return null
  const rect = event.currentTarget.getBoundingClientRect()
  const x = event.clientX - rect.left
  const y = event.clientY - rect.top
  const [px, py] = viewport.convertToPdfPoint(x, y)
  return { x: px, y: py, screenX: x, screenY: y }
}
function contentPoint(point) {
  const view = pageProxy.value?.view || [0, 0, 0, 0]
  return { x: point.x - view[0], y: point.y - view[1] }
}
function pointerDown(event) {
  if (busy.value || tool.value === 'select' || event.button !== 0) return
  const point = pdfPoint(event)
  if (!point) return
  event.preventDefault()
  try { event.currentTarget.setPointerCapture?.(event.pointerId) } catch { /* synthetic pointer */ }
  dragging.value = true
  dragStart.value = point
  dragCurrent.value = point
  if (tool.value === 'ink') inkPoints.value = [{ x: point.screenX, y: point.screenY }]
}
function pointerMove(event) {
  if (!dragging.value) return
  const point = pdfPoint(event)
  if (!point) return
  dragCurrent.value = point
  if (tool.value === 'ink') {
    const last = inkPoints.value[inkPoints.value.length - 1]
    if (!last || Math.hypot(last.x - point.screenX, last.y - point.screenY) > 1.5) {
      inkPoints.value = [...inkPoints.value, { x: point.screenX, y: point.screenY }]
    }
  }
}
function pointerUp(event) {
  if (!dragging.value) return
  dragging.value = false
  try { event.currentTarget.releasePointerCapture?.(event.pointerId) } catch { /* synthetic pointer */ }
  const start = dragStart.value
  const end = dragCurrent.value
  dragStart.value = null
  dragCurrent.value = null
  if (!start || !end) return
  if (tool.value === 'note') {
    if (Math.hypot(end.screenX - start.screenX, end.screenY - start.screenY) > 6) return
    const contents = window.prompt('便签内容', '')
    if (!contents || !contents.trim()) return
    marks.value = [...marks.value, { type: 'note', page: originalPage.value, x: start.x, y: start.y, contents: contents.trim(), color: hexToRgb(color.value) }]
    pushHistory()
    return
  }

  if (tool.value === 'ink') {
    const points = inkPoints.value
    inkPoints.value = []
    if (points.length < 2) return
    const converted = points.map(point => {
      const [x, y] = pageViewport.value.convertToPdfPoint(point.x, point.y)
      return { x, y }
    })
    marks.value = [...marks.value, { type: 'ink', page: originalPage.value, strokes: [converted], color: hexToRgb(color.value), width: 1.8, opacity: Number(opacity.value) }]
    pushHistory()
    return
  }
  const left = Math.min(start.x, end.x)
  const right = Math.max(start.x, end.x)
  const bottom = Math.min(start.y, end.y)
  const top = Math.max(start.y, end.y)
  if (tool.value === 'text') {
    if (right - left < 2) {
      const fallbackLeft = start.x - 4
      editTextAt({ left: fallbackLeft, bottom: start.y - 5, right: fallbackLeft + 320, top: start.y + 13 })
    } else {
      editTextAt({ left: left - 4, bottom: bottom - 4, right: right + 4, top: top + 4 })
    }
    return
  }
  if (right - left < 1 || top - bottom < 1) return
  if (tool.value === 'freetext') {
    const contents = window.prompt('文字框内容', '')
    if (!contents || !contents.trim()) return
    marks.value = [...marks.value, {
      type: 'freetext',
      page: originalPage.value,
      rect: { x: left, y: bottom, width: right - left, height: top - bottom },
      contents: contents.trim(),
      color: hexToRgb(color.value),
      opacity: Number(opacity.value)
    }]
    pushHistory()
    return
  }
  if (tool.value === 'redact') {
    const first = contentPoint({ x: left, y: bottom })
    const second = contentPoint({ x: right, y: top })
    redactions.value = [...redactions.value, { page: originalPage.value, region: { left: first.x, bottom: first.y, right: second.x, top: second.y } }]
    panel.value = 'marks'
    return
  }
  marks.value = [...marks.value, {
    type: tool.value,
    page: originalPage.value,
    rect: { x: left, y: bottom, width: right - left, height: top - bottom },
    color: hexToRgb(color.value),
    opacity: Number(opacity.value)
  }]
  pushHistory()
}
async function editTextAt(region) {
  const text = window.prompt('替换选中的一行文字', '')
  if (!text || !text.trim()) return
  busy.value = '正在改写文字…'
  error.value = ''
  const first = contentPoint({ x: region.left, y: region.bottom })
  const second = contentPoint({ x: region.right, y: region.top })
  try {
    const result = await api.pdfEdit(props.projectId, props.fileRef, 'text.edit', {
      page: originalPage.value,
      region: { left: first.x, bottom: first.y, right: second.x, top: second.y },
      text: text.trim(),
      fontPath: /[\u3400-\u9fff]/.test(text) ? '/System/Library/Fonts/Supplemental/Arial Unicode.ttf' : undefined
    })
    if (result) finish(result, `已改写文字并保存到 ${result.output}`)
  } catch (failure) {
    error.value = cleanError(failure)
  } finally {
    busy.value = ''
  }
}
function markStyle(mark) {
  const viewport = pageViewport.value
  if (!viewport || mark.page !== originalPage.value) return { display: 'none' }
  if (mark.type === 'note') {
    const [x, y] = viewport.convertToViewportPoint(mark.x, mark.y)
    return { left: `${x - 6}px`, top: `${y - 6}px`, width: '12px', height: '12px', background: rgbText(mark.color), borderRadius: '50%', border: '1px solid #fff', boxShadow: '0 1px 4px rgba(0,0,0,.28)' }
  }
  if (mark.type === 'ink') return { display: 'none' }
  const [x1, y1, x2, y2] = viewport.convertToViewportRectangle([mark.rect.x, mark.rect.y, mark.rect.x + mark.rect.width, mark.rect.y + mark.rect.height])
  if (mark.type === 'freetext') {
    return {
      left: `${Math.min(x1, x2)}px`, top: `${Math.min(y1, y2)}px`,
      width: `${Math.abs(x2 - x1)}px`, height: `${Math.abs(y2 - y1)}px`,
      background: 'rgba(255,255,255,.72)', border: `1px solid ${rgbText(mark.color)}`,
      color: '#1d1d1f', fontSize: `${Math.max(9, Math.round(11 * scale))}px`, lineHeight: '1.25',
      padding: '2px 3px', overflow: 'hidden', boxSizing: 'border-box'
    }
  }
  return {
    left: `${Math.min(x1, x2)}px`,
    top: `${Math.min(y1, y2)}px`,
    width: `${Math.abs(x2 - x1)}px`,
    height: `${Math.abs(y2 - y1)}px`,
    background: mark.type === 'highlight' ? rgbText(mark.color) : 'transparent',
    opacity: mark.type === 'highlight' ? mark.opacity : 1,
    borderBottom: mark.type === 'underline' ? `2px solid ${rgbText(mark.color)}` : undefined,
    borderTop: mark.type === 'strikeout' ? `2px solid ${rgbText(mark.color)}` : undefined
  }
}
function redactStyle(mark) {
  const viewport = pageViewport.value
  if (!viewport || mark.page !== originalPage.value) return { display: 'none' }
  const view = pageProxy.value?.view || [0, 0, 0, 0]
  const [x1, y1, x2, y2] = viewport.convertToViewportRectangle([
    mark.region.left + view[0], mark.region.bottom + view[1],
    mark.region.right + view[0], mark.region.top + view[1]
  ])
  return { left: `${Math.min(x1, x2)}px`, top: `${Math.min(y1, y2)}px`, width: `${Math.abs(x2 - x1)}px`, height: `${Math.abs(y2 - y1)}px` }
}
function inkPath(mark) {
  const viewport = pageViewport.value
  if (!viewport || mark.page !== originalPage.value) return ''
  return mark.strokes.flat().map((point, index) => {
    const [x, y] = viewport.convertToViewportPoint(point.x, point.y)
    return `${index ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`
  }).join(' ')
}
function inkPreview() {
  return inkPoints.value.map((point, index) => `${index ? 'L' : 'M'}${point.x.toFixed(1)} ${point.y.toFixed(1)}`).join(' ')
}
function dragStyle() {
  if (!dragging.value || !dragStart.value || !dragCurrent.value) return { display: 'none' }
  const left = Math.min(dragStart.value.screenX, dragCurrent.value.screenX)
  const top = Math.min(dragStart.value.screenY, dragCurrent.value.screenY)
  const width = Math.abs(dragCurrent.value.screenX - dragStart.value.screenX)
  const height = Math.abs(dragCurrent.value.screenY - dragStart.value.screenY)
  return {
    left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`,
    background: tool.value === 'redact' ? 'rgba(20,20,20,.35)' : `${color.value}55`,
    border: `1px solid ${tool.value === 'redact' ? '#111' : color.value}`
  }
}
function removeMark(index) {
  marks.value = marks.value.filter((_, position) => position !== index)
  pushHistory()
}
function removeRedaction(index) {
  redactions.value = redactions.value.filter((_, position) => position !== index)
  pushHistory()
}
function finish(result, message) {
  outputPath.value = result?.output || ''
  notice.value = message || `已保存到 ${result?.output || ''}`
  emit('saved', result)
}
async function save() {
  if (busy.value || !hasPending.value) return
  if (pageDirty.value && (marks.value.length || redactions.value.length)) {
    error.value = '页面调整与标注不能在同一次保存中合并，请先保存页面调整。'
    return
  }
  if (marks.value.length && redactions.value.length) {
    error.value = '标注与涂黑不能在同一次保存中合并，请分开保存。'
    return
  }
  busy.value = '正在写入 PDF…'
  error.value = ''
  notice.value = ''
  try {
    if (pageDirty.value) {
      const rotationList = Object.entries(rotations.value)
        .map(([page, degrees]) => ({ page: Number(page), degrees: Number(degrees) % 360 }))
        .filter(item => item.degrees !== 0)
      const result = await api.pdfEdit(props.projectId, props.fileRef, 'pageplan', { order: pageOrder.value, rotations: rotationList })
      if (result) {
        resetPagePlan()
        resetHistory()
        finish(result, `页面调整已保存到 ${result.output}`)
      }
      return
    }
    if (redactions.value.length) {
      const plan = await api.pdfQuery(props.projectId, props.fileRef, 'redact.plan', { regions: redactions.value })
      if (plan.rasterPages?.length && !window.confirm(`${plan.rasterPages.length} 页需要栅格化后才能完成涂黑，继续吗？`)) return
      const result = await api.pdfEdit(props.projectId, props.fileRef, 'redact.apply', { regions: redactions.value, approvedRasterPages: plan.rasterPages || [] })
      if (result) {
        redactions.value = []
        resetHistory()
        finish(result, `涂黑结果已保存到 ${result.output}`)
      }
      return
    }
    const operations = marks.value.map(mark => {
      if (mark.type === 'ink') return { type: 'ink', page: mark.page, strokes: mark.strokes, color: mark.color, width: mark.width, opacity: mark.opacity }
      if (mark.type === 'note') return { type: 'note', page: mark.page, x: mark.x, y: mark.y, contents: mark.contents, color: mark.color }
      return { type: mark.type, page: mark.page, rect: mark.rect, contents: mark.contents, color: mark.color, opacity: mark.opacity, fontPath: mark.type === 'freetext' && /[\u3400-\u9fff]/.test(mark.contents || '') ? '/System/Library/Fonts/Supplemental/Arial Unicode.ttf' : undefined }
    })
    const result = await api.pdfEdit(props.projectId, props.fileRef, 'annotate', { operations, author: 'BongProject' })
    if (result) {
      marks.value = []
      resetHistory()
      finish(result, `标注已保存到 ${result.output}`)
    }
  } catch (failure) {
    error.value = cleanError(failure)
  } finally {
    busy.value = ''
  }
}
async function mergePdfs() {
  if (busy.value) return
  busy.value = '正在合并 PDF…'
  error.value = ''
  try {
    const result = await api.pdfMerge(props.projectId, props.fileRef)
    if (result) finish(result, `合并结果已保存到 ${result.output}`)
  } catch (failure) {
    error.value = cleanError(failure)
  } finally {
    busy.value = ''
  }
}
async function switchPanel(next) {
  panel.value = next
  if (next === 'forms' && !formsLoaded.value) await loadForms()
  if (next === 'ocr') await loadOcrStatus()
}
async function loadOcrStatus() {
  try { ocrStatus.value = await api.pdfOcrStatus() } catch { ocrStatus.value = null }
}
async function pickOcrModels() {
  try {
    const result = await api.pdfOcrModelsPick()
    if (!result) return
    await loadOcrStatus()
    notice.value = `引擎 OCR 模型目录已设为 ${result.directory}`
  } catch (failure) {
    error.value = cleanError(failure)
  }
}
async function loadForms() {
  error.value = ''
  try {
    const result = await api.pdfQuery(props.projectId, props.fileRef, 'forms.read', {})
    forms.value = result.fields || []
    const map = new Map()
    for (const field of forms.value) {
      if (map.has(field.name)) continue
      map.set(field.name, {
        ...field,
        editValue: field.kind === 'choice' || field.kind === 'radio' ? (field.values?.[0] || field.value || '') : (field.value || ''),
        checked: field.kind === 'checkbox' ? Boolean(field.value && field.value !== 'Off') : false
      })
    }
    formEdits.value = [...map.values()]
    formsLoaded.value = true
  } catch (failure) {
    error.value = cleanError(failure)
  }
}
async function saveForms(flatten) {
  if (busy.value) return
  if (!formEdits.value.length) return
  busy.value = flatten ? '正在保存并展平表单…' : '正在填写表单…'
  error.value = ''
  try {
    const fields = formEdits.value.map(field => {
      if (field.kind === 'checkbox') return { name: field.name, kind: 'checkbox', checked: field.checked }
      if (field.kind === 'choice') return { name: field.name, kind: 'choice', values: [field.editValue] }
      if (field.kind === 'radio') return { name: field.name, kind: 'radio', value: field.editValue }
      return { name: field.name, kind: 'text', value: field.editValue }
    })
    const result = await api.pdfEdit(props.projectId, props.fileRef, 'forms.fill', { fields, flatten })
    if (result) finish(result, `表单已保存到 ${result.output}`)
  } catch (failure) {
    error.value = cleanError(failure)
  } finally {
    busy.value = ''
  }
}
async function exportAs(format) {
  if (busy.value) return
  busy.value = '正在导出…'
  error.value = ''
  try {
    const result = await api.pdfConvert(props.projectId, props.fileRef, format)
    if (result) finish(result, `已导出到 ${result.output}`)
  } catch (failure) {
    error.value = cleanError(failure)
  } finally {
    busy.value = ''
  }
}
async function runOcr() {
  if (busy.value) return
  busy.value = '正在 OCR（可能需要几分钟）…'
  error.value = ''
  try {
    const result = await api.pdfOcr(props.projectId, props.fileRef, ocrLanguages.value)
    if (result) {
      ocrProvider.value = result.provider || ''
      finish(result, `OCR（${result.provider === 'engine' ? '引擎模型' : 'Tesseract'}）结果已保存到 ${result.output}`)
    }
  } catch (failure) {
    error.value = cleanError(failure)
  } finally {
    busy.value = ''
  }
}
async function extractText() {
  if (busy.value) return
  busy.value = '正在识别文字…'
  error.value = ''
  try {
    const result = await api.pdfOcrText(props.projectId, props.fileRef, ocrLanguages.value)
    ocrText.value = result.text || ''
    ocrProvider.value = result.provider || ''
  } catch (failure) {
    error.value = cleanError(failure)
  } finally {
    busy.value = ''
  }
}
async function copyOcrText() {
  if (!ocrText.value) return
  try { await navigator.clipboard.writeText(ocrText.value) } catch { /* clipboard may be unavailable */ }
}
async function reveal() {
  if (outputPath.value) await api.pdfReveal(outputPath.value).catch(() => {})
}
onMounted(() => window.addEventListener('keydown', onHistoryKeydown, true))
onBeforeUnmount(() => window.removeEventListener('keydown', onHistoryKeydown, true))
defineExpose({ open, close })
</script>

<template>
  <dialog ref="dialog" class="bm-modal bp-dialog pdf-tools" aria-labelledby="pdf-tools-title" @cancel="busy && $event.preventDefault()" @close="reset">
    <div class="pdf-tools-shell">
      <header class="pdf-tools-head">
        <div><p class="bp-eyebrow">PDF 工具</p><h2 id="pdf-tools-title">{{ name }}</h2></div>
        <button type="button" class="bm-modal-close" aria-label="关闭" :disabled="!!busy" @click="close">×</button>
      </header>

      <div class="pdf-tools-toolbar">
        <div class="pdf-tools-group">
          <button v-for="item in [
            { id: 'select', label: '选择' }, { id: 'highlight', label: '高亮' }, { id: 'underline', label: '下划线' },
            { id: 'strikeout', label: '删除线' }, { id: 'ink', label: '墨迹' }, { id: 'note', label: '便签' },
            { id: 'freetext', label: '文字框' }, { id: 'redact', label: '涂黑' }, { id: 'text', label: '改文字' }
          ]" :key="item.id" type="button" class="pdf-tool-btn" :class="{ active: tool === item.id }" :title="item.label" @click="tool = item.id">{{ item.label }}</button>
        </div>
        <label class="pdf-color" title="颜色"><input v-model="color" type="color"></label>
        <label class="pdf-opacity" title="不透明度"><input v-model.number="opacity" type="range" min="0.1" max="1" step="0.05" :style="{ '--pdf-range': opacityPercent }"></label>
        <span class="pdf-tool-sep"></span>
        <button type="button" class="pdf-tool-btn" :disabled="loading || pageCount <= 1" @click="goPage(pageNumber - 1)">上一页</button>
        <span class="pdf-page-count">{{ pageNumber }} / {{ pageCount || '—' }}</span>
        <button type="button" class="pdf-tool-btn" :disabled="loading || pageNumber >= pageCount" @click="goPage(pageNumber + 1)">下一页</button>
        <button type="button" class="pdf-tool-btn" @click="zoom(0.9)">−</button>
        <span class="pdf-page-count">{{ Math.round(scale * 100) }}%</span>
        <button type="button" class="pdf-tool-btn" @click="zoom(1.1)">＋</button>
        <button type="button" class="pdf-tool-btn" @click="resetZoom">重置</button>
        <span class="pdf-tool-sep"></span>
        <button type="button" class="pdf-tool-btn" :disabled="!canUndo || !!busy" title="撤销（⌘Z / Ctrl+Z）" @click="undo">撤销</button><button type="button" class="pdf-tool-btn" :disabled="!canRedo || !!busy" title="重做（⇧⌘Z / Ctrl+Y）" @click="redo">重做</button><button type="button" class="pdf-tool-btn" :disabled="!!busy" @click="mergePdfs">合并</button>
        <button type="button" class="pdf-tool-btn primary" :disabled="!hasPending || !!busy" @click="save">{{ pageDirty ? '保存页面调整' : redactions.length ? '应用涂黑' : '保存标注' }}</button>
        <button type="button" class="pdf-tool-btn" :disabled="!!busy" @click="close">关闭</button>
      </div>

      <div class="pdf-tools-body">
        <aside class="pdf-tools-side">
          <div class="pdf-tools-tabs">
            <button type="button" :class="{ active: panel === 'marks' }" @click="switchPanel('marks')">标注 <span>{{ marks.length + redactions.length }}</span></button>
            <button type="button" :class="{ active: panel === 'pages' }" @click="switchPanel('pages')">页面</button>
            <button type="button" :class="{ active: panel === 'forms' }" @click="switchPanel('forms')">表单</button>
            <button type="button" :class="{ active: panel === 'export' }" @click="switchPanel('export')">导出</button>
            <button type="button" :class="{ active: panel === 'ocr' }" @click="switchPanel('ocr')">OCR</button>
          </div>

          <div v-if="panel === 'marks'" class="pdf-panel">
            <p class="pdf-panel-hint">当前工具：{{ toolLabel }}。{{ tool === 'text' ? '在页面上拖选一行文字，再输入替换内容。' : '在页面上拖动或点击；只有保存后才会写入新 PDF。' }}</p>
            <div v-if="!marks.length && !redactions.length" class="pdf-panel-empty">还没有待保存的标注。</div>
            <div v-for="(mark, index) in marks" :key="`m-${index}`" class="pdf-pending-row">
              <span>{{ mark.type === 'note' ? '便签' : mark.type === 'ink' ? '墨迹' : mark.type === 'highlight' ? '高亮' : mark.type === 'underline' ? '下划线' : '删除线' }} · 原第 {{ mark.page + 1 }} 页</span>
              <button type="button" @click="removeMark(index)">×</button>
            </div>
            <div v-for="(mark, index) in redactions" :key="`r-${index}`" class="pdf-pending-row">
              <span>涂黑 · 原第 {{ mark.page + 1 }} 页</span>
              <button type="button" @click="removeRedaction(index)">×</button>
            </div>
          </div>

          <div v-else-if="panel === 'pages'" class="pdf-panel">
            <div class="pdf-panel-actions"><button type="button" class="pdf-tool-btn" :disabled="!pageDirty" @click="resetPagePlan">还原页面</button><span v-if="pageDirty" class="pdf-panel-hint">有未保存的页面调整</span></div>
            <div class="pdf-page-list">
              <div v-for="(original, index) in pageOrder" :key="original" class="pdf-page-row" :class="{ active: pageNumber === index + 1 }">
                <button type="button" class="pdf-page-name" @click="goPage(index + 1)">第 {{ index + 1 }} 页 <small>原 {{ original + 1 }} 页 · {{ pageRotation(original) }}°</small></button>
                <div class="pdf-page-actions">
                  <button type="button" title="旋转 90°" @click="rotateAt(index)">↻</button>
                  <button type="button" title="上移" :disabled="index === 0" @click="moveAt(index, -1)">↑</button>
                  <button type="button" title="下移" :disabled="index === pageOrder.length - 1" @click="moveAt(index, 1)">↓</button>
                  <button type="button" title="删除" :disabled="pageOrder.length <= 1" @click="removeAt(index)">×</button>
                </div>
              </div>
            </div>
          </div>

          <div v-else-if="panel === 'forms'" class="pdf-panel">
            <div v-if="!formsLoaded" class="pdf-panel-empty">正在读取表单…</div>
            <template v-else-if="formEdits.length">
              <label v-for="field in formEdits" :key="field.name" class="pdf-form-row">
                <span>{{ field.name }} <small>{{ field.kind }}</small></span>
                <input v-if="field.kind === 'text'" v-model="field.editValue" class="bm-form-control" />
                <input v-else-if="field.kind === 'checkbox'" v-model="field.checked" type="checkbox" />
                <select v-else-if="field.kind === 'choice'" v-model="field.editValue" class="bm-form-control"><option v-for="option in field.options" :key="option.value" :value="option.value">{{ option.label }}</option></select>
                <input v-else-if="field.kind === 'radio'" v-model="field.editValue" class="bm-form-control" :placeholder="field.onValue" />
                <span v-else class="bp-empty-text">此字段类型暂不支持填写</span>
              </label>
              <label class="pdf-form-check"><input v-model="flattenForms" type="checkbox"> 保存时展平表单</label>
              <div class="pdf-panel-actions"><button type="button" class="pdf-tool-btn primary" :disabled="!!busy" @click="saveForms(flattenForms)">保存表单副本</button></div>
            </template>
            <div v-else class="pdf-panel-empty">这个 PDF 没有可填写的表单字段。</div>
          </div>

          <div v-else-if="panel === 'export'" class="pdf-panel">
            <p class="pdf-panel-hint">导出为新的文件，不修改原 PDF。</p>
            <div class="pdf-export-grid">
              <button v-for="item in [
                { id: 'text', label: '纯文本' }, { id: 'markdown', label: 'Markdown' }, { id: 'html', label: 'HTML' }, { id: 'json', label: 'JSON' },
                { id: 'docx', label: 'Word' }, { id: 'xlsx', label: 'Excel' }, { id: 'pptx', label: 'PowerPoint' }, { id: 'epub', label: 'EPUB' }
              ]" :key="item.id" type="button" class="pdf-tool-btn" :disabled="!!busy" @click="exportAs(item.id)">{{ item.label }}</button>
            </div>
          </div>

          <div v-else class="pdf-panel">
            <label class="pdf-form-row"><span>OCR 语言</span><select v-model="ocrLanguages" class="bm-form-control"><option value="eng+chi_sim">英文 + 简体中文</option><option value="eng">英文</option><option value="chi_sim">简体中文</option></select></label>
            <p class="pdf-panel-hint">
              引擎模型：<strong v-if="ocrStatus?.engine?.languages?.length">{{ ocrStatus.engine.languages.join(' + ') }}</strong><span v-else>未安装，将使用内置 Tesseract</span><br>
              Tesseract：{{ ocrStatus?.tesseract?.available ? '可用' : '不可用' }}<span v-if="ocrProvider"> · 上次使用 {{ ocrProvider === 'engine' ? '引擎模型' : 'Tesseract' }}</span>
            </p>
            <div class="pdf-panel-actions"><button type="button" class="pdf-tool-btn" @click="pickOcrModels">选择引擎模型目录</button></div>
            <p class="pdf-panel-hint">OCR 会生成新的可搜索 PDF，不修改原文件。</p>
            <div class="pdf-panel-actions"><button type="button" class="pdf-tool-btn primary" :disabled="!!busy" @click="runOcr">生成可搜索 PDF</button><button type="button" class="pdf-tool-btn" :disabled="!!busy" @click="extractText">只提取文字</button></div>
            <textarea v-model="ocrText" class="bm-form-control pdf-ocr-text" rows="10" placeholder="识别出的文字会出现在这里" />
            <button v-if="ocrText" type="button" class="pdf-tool-btn" @click="copyOcrText">复制文字</button>
          </div>
        </aside>

        <section class="pdf-tools-canvas">
          <div v-if="loading" class="pdf-tools-status">正在载入 PDF…</div>
          <div v-else-if="error && !pdf" class="pdf-tools-status error">{{ error }}</div>
          <PdfPage v-else-if="pdf" :key="`${fileToken}-${pageNumber}-${pageOrder[pageNumber - 1]}`" :pdf="pdf" :number="pageOrder[pageNumber - 1] + 1" :scale="scale" @ready="onPageReady">
            <template #overlay>
              <div class="pdf-edit-overlay" :data-ready="pageViewport ? '1' : '0'" :class="{ active: tool !== 'select' }" @pointerdown="pointerDown" @pointermove="pointerMove" @pointerup="pointerUp" @pointercancel="pointerUp">
                <div v-for="(mark, index) in marks" :key="`ov-${index}`" class="pdf-edit-mark" :style="markStyle(mark)">{{ mark.type === 'freetext' ? mark.contents : '' }}</div>
                <svg v-for="(mark, index) in marks.filter(item => item.type === 'ink')" :key="`ink-${index}`" class="pdf-edit-ink" :width="pageViewport?.width || 0" :height="pageViewport?.height || 0"><path :d="inkPath(mark)" fill="none" :stroke="rgbText(mark.color)" :stroke-width="Math.max(1, mark.width * scale)" stroke-linecap="round" stroke-linejoin="round" /></svg>
                <div v-for="(mark, index) in redactions.filter(item => item.page === originalPage)" :key="`red-${index}`" class="pdf-edit-redact" :style="redactStyle(mark)" />
                <svg v-if="dragging && tool === 'ink'" class="pdf-edit-ink" width="100%" height="100%"><path :d="inkPreview()" fill="none" :stroke="color" :stroke-width="Math.max(1, 1.8 * scale)" stroke-linecap="round" stroke-linejoin="round" /></svg>
                <div v-if="dragging && tool !== 'ink' && tool !== 'note' && tool !== 'text'" class="pdf-edit-drag" :style="dragStyle()" />
              </div>
            </template>
          </PdfPage>
        </section>
      </div>

      <footer class="pdf-tools-foot">
        <span v-if="busy" class="pdf-tools-busy">{{ busy }}</span>
        <span v-else-if="error" class="pdf-tools-error">{{ error }}</span>
        <span v-else-if="notice" class="pdf-tools-notice">{{ notice }}<button v-if="outputPath" type="button" @click="reveal">在 Finder 显示</button></span>
        <span v-else class="pdf-tools-hint">工具会生成新的 PDF 副本，不会覆盖原文件。</span>
        <span class="pdf-tools-pages">{{ pageNumber }} / {{ pageCount }}</span>
      </footer>
    </div>
  </dialog>
</template>

<style scoped>
.pdf-tools { width: min(1280px, calc(100vw - 28px)); max-width: none; height: min(860px, calc(100vh - 28px)); max-height: calc(100vh - 28px); padding: 0; overflow: hidden; }
.pdf-tools-shell { display: flex; flex-direction: column; height: 100%; min-height: 0; background: var(--bm-bg-card); }
.pdf-tools-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex: none; padding: 10px 14px; border-bottom: 1px solid var(--bm-border-subtle); }
.pdf-tools-head h2 { margin: 1px 0 0; font: 700 20px/1.2 var(--bm-font-heading); letter-spacing: -.03em; overflow-wrap: anywhere; }
.pdf-tools-toolbar { display: flex; align-items: center; flex-wrap: wrap; gap: 4px; flex: none; padding: 7px 10px; border-bottom: 1px solid var(--bm-border-default); background: #fbfbfa; }
.pdf-tools-group { display: flex; flex-wrap: wrap; gap: 2px; }
.pdf-tool-btn { height: 25px; padding: 0 7px; border: 1px solid transparent; border-radius: 5px; background: transparent; color: var(--bm-text-secondary); font-size: 10.5px; white-space: nowrap; }
.pdf-tool-btn:hover:not(:disabled) { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.pdf-tool-btn.active { border-color: color-mix(in srgb, var(--bm-accent-blue) 32%, var(--bm-border-default)); background: color-mix(in srgb, var(--bm-accent-blue) 12%, var(--bm-bg-card)); color: var(--bm-accent-blue-hover); }
.pdf-tool-btn.primary { border-color: var(--bm-accent-blue); background: var(--bm-accent-blue); color: #fff; }
.pdf-tool-btn.primary:disabled { opacity: .45; }
.pdf-tool-btn:disabled { opacity: .4; }
.pdf-color { display: grid; place-items: center; width: 26px; height: 25px; margin-left: 4px; }
.pdf-color input { width: 20px; height: 20px; padding: 0; border: 0; background: none; }
.pdf-opacity { display: flex; align-items: center; width: 58px; }
.pdf-opacity input {
  width: 100%;
  height: 16px;
  margin: 0;
  padding: 0;
  appearance: none;
  -webkit-appearance: none;
  background: transparent;
  cursor: pointer;
}
.pdf-opacity input::-webkit-slider-runnable-track {
  height: 4px;
  border-radius: 99px;
  background: linear-gradient(to right, var(--bm-accent-blue) 0, var(--bm-accent-blue) var(--pdf-range, 35%), var(--bm-bg-hover) var(--pdf-range, 35%), var(--bm-bg-hover) 100%);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--bm-border-default) 70%, transparent);
  transition: box-shadow 180ms ease;
}
.pdf-opacity input:hover::-webkit-slider-runnable-track { box-shadow: inset 0 0 0 1px var(--bm-border-strong), 0 0 0 2px color-mix(in srgb, var(--bm-accent-blue) 10%, transparent); }
.pdf-opacity input::-webkit-slider-thumb {
  width: 13px;
  height: 13px;
  margin-top: -4.5px;
  border: 2px solid var(--bm-accent-blue);
  border-radius: 50%;
  appearance: none;
  -webkit-appearance: none;
  background: var(--bm-bg-card);
  box-shadow: 0 1px 3px rgba(55, 53, 47, .18);
  transition: transform 200ms cubic-bezier(.34, 1.56, .64, 1), box-shadow 180ms ease;
}
.pdf-opacity input:hover::-webkit-slider-thumb {
  transform: scale(1.18);
  box-shadow: 0 0 0 4px color-mix(in srgb, var(--bm-accent-blue) 12%, transparent), 0 2px 5px rgba(55, 53, 47, .2);
}
.pdf-opacity input:active::-webkit-slider-thumb {
  transform: scale(1.32);
  box-shadow: 0 0 0 6px color-mix(in srgb, var(--bm-accent-blue) 14%, transparent), 0 2px 6px rgba(55, 53, 47, .22);
}
.pdf-tool-sep { width: 1px; height: 17px; margin: 0 4px; background: var(--bm-border-default); }
.pdf-page-count { min-width: 38px; color: var(--bm-text-secondary); font: 10px var(--bm-font-data); text-align: center; }
.pdf-tools-body { display: flex; flex: 1; min-height: 0; }
.pdf-tools-side { display: flex; flex-direction: column; width: 288px; flex: none; border-right: 1px solid var(--bm-border-default); background: #fbfbfa; }
.pdf-tools-tabs { display: flex; flex-wrap: wrap; gap: 2px; flex: none; padding: 7px; border-bottom: 1px solid var(--bm-border-subtle); }
.pdf-tools-tabs button { padding: 4px 7px; border: 1px solid transparent; border-radius: 4px; background: none; color: var(--bm-text-secondary); font-size: 10.5px; }
.pdf-tools-tabs button.active { border-color: var(--bm-border-default); background: var(--bm-bg-card); color: var(--bm-text-primary); font-weight: 650; }
.pdf-tools-tabs button span { color: var(--bm-text-muted); font: 9px var(--bm-font-data); }
.pdf-panel { flex: 1; min-height: 0; overflow: auto; padding: 10px; }
.pdf-panel-hint { margin: 0 0 8px; color: var(--bm-text-muted); font-size: 10.5px; line-height: 1.6; }
.pdf-panel-empty { padding: 16px 6px; color: var(--bm-text-tertiary); font-size: 11px; text-align: center; }
.pdf-panel-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; margin: 8px 0; }
.pdf-pending-row { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 6px 5px; border-bottom: 1px solid var(--bm-border-subtle); color: var(--bm-text-secondary); font-size: 11px; }
.pdf-pending-row button { padding: 0 4px; border: 0; background: none; color: var(--bm-accent-danger); }
.pdf-page-list { display: grid; gap: 3px; }
.pdf-page-row { display: flex; align-items: center; gap: 4px; padding: 3px; border: 1px solid transparent; border-radius: 5px; }
.pdf-page-row.active { border-color: color-mix(in srgb, var(--bm-accent-blue) 28%, var(--bm-border-default)); background: color-mix(in srgb, var(--bm-accent-blue) 8%, var(--bm-bg-card)); }
.pdf-page-name { flex: 1; min-width: 0; padding: 2px 3px; border: 0; background: none; color: var(--bm-text-secondary); text-align: left; font-size: 11px; }
.pdf-page-name small { display: block; color: var(--bm-text-muted); font: 9px var(--bm-font-data); }
.pdf-page-actions { display: flex; gap: 1px; }
.pdf-page-actions button { width: 20px; height: 20px; padding: 0; border: 0; border-radius: 3px; background: none; color: var(--bm-text-secondary); font-size: 11px; }
.pdf-page-actions button:hover:not(:disabled) { background: var(--bm-bg-active); color: var(--bm-text-primary); }
.pdf-page-actions button:disabled { opacity: .25; }
.pdf-form-row { display: grid; gap: 3px; margin-bottom: 8px; color: var(--bm-text-secondary); font-size: 10.5px; }
.pdf-form-row small { color: var(--bm-text-muted); font: 9px var(--bm-font-data); }
.pdf-form-row .bm-form-control { padding: 4px 6px; font-size: 11px; }
.pdf-form-check { display: flex; align-items: center; gap: 5px; color: var(--bm-text-secondary); font-size: 11px; }
.pdf-export-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 4px; }
.pdf-ocr-text { margin: 8px 0; font: 10px/1.55 var(--bm-font-data); }
.pdf-tools-canvas { display: block; flex: 1; min-width: 0; overflow: auto; padding: 18px; background: #e9e9e4; }
.pdf-tools-canvas :deep(.wb-pdf-page) { margin: 0 auto; }
.pdf-tools-status { display: grid; place-items: center; width: 100%; height: 100%; color: var(--bm-text-secondary); font-size: 12px; }
.pdf-tools-status.error { color: var(--bm-accent-danger); }
.pdf-edit-overlay { position: absolute; inset: 0; pointer-events: none; }
.pdf-edit-overlay.active { pointer-events: auto; cursor: crosshair; }
.pdf-edit-mark { position: absolute; border-radius: 1px; pointer-events: none; }
.pdf-edit-ink { position: absolute; inset: 0; pointer-events: none; overflow: visible; }
.pdf-edit-redact { position: absolute; background: rgba(12, 12, 12, .72); pointer-events: none; }
.pdf-edit-drag { position: absolute; pointer-events: none; }
.pdf-tools-foot { display: flex; align-items: center; gap: 10px; flex: none; min-height: 28px; padding: 4px 12px; border-top: 1px solid var(--bm-border-subtle); background: #fbfbfa; color: var(--bm-text-muted); font-size: 10px; }
.pdf-tools-foot > span:first-child { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pdf-tools-notice { color: var(--bm-accent-teal); }
.pdf-tools-notice button { margin-left: 6px; padding: 0; border: 0; background: none; color: var(--bm-accent-blue-hover); text-decoration: underline; font-size: 10px; }
.pdf-tools-busy { color: var(--bm-accent-blue-hover); }
.pdf-tools-error { color: var(--bm-accent-danger); }
.pdf-tools-hint { color: var(--bm-text-muted); }
.pdf-tools-pages { margin-left: auto; color: var(--bm-text-secondary); font: 10px var(--bm-font-data); }
@media (max-width: 980px) {
  .pdf-tools-side { width: 240px; }
  .pdf-tools-toolbar { gap: 3px; }
}
</style>
