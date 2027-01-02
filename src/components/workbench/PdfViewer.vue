<script setup>
import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, reactive, ref, shallowRef, watch } from 'vue'
import { pdfjsLib } from '../../utils/pdf-worker'
import { normalizeRotation, rotatePoint, rotateRect } from '../../utils/pdf-rotation.mjs'
import { INK_PALETTE, INK_WIDTHS, inkStrokeHits, normalizeInkStrokes } from '../../utils/pdf-ink.mjs'
import PdfPage from './PdfPage.vue'
const assetBase = new URL('pdfjs/', document.baseURI).href
const viewerId = selectionRegistry().nextId()
function selectionRegistry() {
  if (!window.__bongPdfSelection) {
    window.__bongPdfSelection = { owner: 0, seq: 0, nextId() { this.seq += 1; return this.seq } }
  }
  return window.__bongPdfSelection
}

const props = defineProps({ data: { type: String, required: true }, activationToken: { type: Number, default: 0 }, projectId: { type: Number, default: 0 }, filePath: { type: String, default: '' } })
const emit = defineEmits(['quote'])
const scrollRef = ref(null)
const pdf = shallowRef(null)
const docToken = ref(0)
const page = ref(1)
const total = ref(0)
const scale = ref(1)
const fitMode = ref(false)
const baseWidth = ref(612)
const containerWidth = ref(760)
const loading = ref(true)
const error = ref('')
const pageInput = ref(1)
const searchOpen = ref(false)
const searchQuery = ref('')
const searchResults = ref([])
const searchIndex = ref(-1)
const searching = ref(false)
const searchProgress = ref(0)
const searchInput = ref(null)
const searchedQuery = ref('')
const menu = ref({ visible: false, x: 0, y: 0, hasSelection: false, text: '', rects: [] })
const marks = ref([])
const inkMode = ref(false)
const inkTool = ref('pen')
const inkColor = ref(INK_PALETTE[0])
const inkWidth = ref(INK_WIDTHS[1][0])
const inkStrokes = shallowRef([])
const inkVersion = ref(0)
const inkHistory = reactive({ undo: false, redo: false })
let inkPast = []
let inkFuture = []
let inkDraw = null
const marksOpen = ref(false)
const markBusy = ref(false)
const marksError = ref('')
const composer = ref({ visible: false, text: '', note: '', page: 1, rects: [], color: 'yellow' })
const renamingMarkId = ref(0)
const renameMarkDraft = ref('')
const bookmarks = computed(() => marks.value.filter(mark => mark.kind === 'bookmark'))
const annotations = computed(() => marks.value.filter(mark => mark.kind !== 'bookmark'))
const thumbsOpen = ref(false)
const thumbGrid = ref(null)
const thumbRefs = new Map()
let thumbObserver = null
let loadToken = 0
let searchToken = 0
const textCache = new Map()
let resizeObserver = null
let scrollRaf = 0
let savedScrollTop = 0
let viewerActive = true
let selectionRaf = 0
let viewRestoring = false
const viewHistory = ref([])
const pageRotations = ref({})
const currentPageRotation = computed(() => pageRotations.value[page.value] || 0)
const canGoBackView = computed(() => viewHistory.value.length > 0)
let viewJumpRestoring = false
let viewRestoreTimers = []
let viewRestoreCancel = null

const viewKey = () => props.projectId && props.filePath ? `bp-pdf-view:${props.projectId}:${props.filePath}` : ''
function readSavedView() {
  const key = viewKey()
  if (!key) return null
  try {
    const saved = JSON.parse(localStorage.getItem(key) || 'null')
    if (!saved || typeof saved !== 'object') return null
    const rotations = {}
    if (saved.rotations && typeof saved.rotations === 'object') {
      for (const [key, value] of Object.entries(saved.rotations)) {
        const number = Number(key)
        const rotation = normalizeRotation(value)
        if (Number.isInteger(number) && number > 0 && rotation) rotations[number] = rotation
      }
    }
    return { page: Math.max(1, Number(saved.page) || 1), scale: clampScale(saved.scale), fit: saved.fit === true, rotations }
  } catch {
    return null
  }
}
function saveView() {
  const key = viewKey()
  if (!key || viewRestoring || !pdf.value) return
  try { localStorage.setItem(key, JSON.stringify({ page: page.value, scale: Math.round(scale.value * 1000) / 1000, fit: fitMode.value, rotations: pageRotations.value })) } catch { /* 存储不可用时忽略 */ }
}
function cancelViewRestore() {
  viewRestoring = false
  for (const timer of viewRestoreTimers) clearTimeout(timer)
  viewRestoreTimers = []
  if (viewRestoreCancel) {
    scrollRef.value?.removeEventListener('wheel', viewRestoreCancel)
    scrollRef.value?.removeEventListener('pointerdown', viewRestoreCancel)
    viewRestoreCancel = null
  }
}
function restoreView(saved) {
  cancelViewRestore()
  const scroller = scrollRef.value
  if (!scroller) return
  viewRestoring = true
  const target = Math.max(1, Math.min(total.value || 1, saved.page))
  const attempt = () => { if (viewRestoring && pdf.value) goToPage(target) }
  nextTick(() => {
    if (!viewRestoring) return
    attempt()
    requestAnimationFrame(attempt)
    for (const delay of [80, 260, 600]) viewRestoreTimers.push(setTimeout(attempt, delay))
    viewRestoreTimers.push(setTimeout(() => { attempt(); cancelViewRestore() }, 900))
    viewRestoreCancel = cancelViewRestore
    scroller.addEventListener('wheel', viewRestoreCancel, { passive: true })
    scroller.addEventListener('pointerdown', viewRestoreCancel, { passive: true })
  })
}

const zoomPercent = computed(() => Math.round(scale.value * 100))

function bytesFromBase64(value) {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}
function fitScale() {
  return Math.max(0.25, Math.min(4, (containerWidth.value - 28) / Math.max(1, baseWidth.value)))
}
function updateContainerWidth() {
  if (!scrollRef.value) return
  containerWidth.value = scrollRef.value.clientWidth || 760
  if (fitMode.value && pdf.value) scale.value = fitScale()
}
function clampScale(value) {
  return Math.max(0.25, Math.min(4, Number(value) || 1))
}
function updateCurrentPage() {
  const scroller = scrollRef.value
  if (!scroller || !total.value) return
  const scrollerTop = scroller.getBoundingClientRect().top
  let current = 1
  for (const element of scroller.querySelectorAll('.wb-pdf-page')) {
    if (element.getBoundingClientRect().top - scrollerTop <= 56) current = Number(element.dataset.page)
    else break
  }
  if (current !== page.value) {
    page.value = current
    pageInput.value = current
  }
}
function onScroll() {
  closeMenu()
  if (viewerActive && scrollRef.value?.isConnected) savedScrollTop = scrollRef.value.scrollTop
  if (scrollRaf) return
  scrollRaf = requestAnimationFrame(() => {
    scrollRaf = 0
    updateCurrentPage()
  })
}
async function goToPage(value, smooth = false) {
  const target = Math.max(1, Math.min(total.value || 1, Number(value) || 1))
  page.value = target
  pageInput.value = target
  await nextTick()
  const scroller = scrollRef.value
  const element = scroller?.querySelector(`.wb-pdf-page[data-page="${target}"]`)
  if (!scroller || !element) return
  const top = element.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 14
  scroller.scrollTo({ top: Math.max(0, top), behavior: smooth ? 'smooth' : 'auto' })
}
function captureView() {
  const scroller = scrollRef.value
  if (!scroller) return { page: page.value, scrollTop: 0, offset: 0 }
  const element = scroller.querySelector(`.wb-pdf-page[data-page="${page.value}"]`)
  const offset = element ? element.getBoundingClientRect().top - scroller.getBoundingClientRect().top : 0
  return { page: page.value, scrollTop: Math.round(scroller.scrollTop), offset }
}
function rememberView() {
  if (viewJumpRestoring || !pdf.value || loading.value) return
  const view = captureView()
  const last = viewHistory.value[viewHistory.value.length - 1]
  if (last && last.page === view.page && Math.abs(last.offset - view.offset) < 40) return
  viewHistory.value = [...viewHistory.value.slice(-29), view]
}
async function restoreCapturedView(view) {
  viewJumpRestoring = true
  page.value = view.page
  pageInput.value = view.page
  await nextTick()
  const scroller = scrollRef.value
  const element = scroller?.querySelector(`.wb-pdf-page[data-page="${view.page}"]`)
  const apply = () => {
    if (!scroller) return
    if (!element) { scroller.scrollTop = view.scrollTop; return }
    const delta = (element.getBoundingClientRect().top - scroller.getBoundingClientRect().top) - view.offset
    scroller.scrollTop += delta
  }
  apply()
  requestAnimationFrame(apply)
  setTimeout(() => { apply(); viewJumpRestoring = false }, 240)
}
function goBackView() {
  const view = viewHistory.value[viewHistory.value.length - 1]
  if (!view) return
  viewHistory.value = viewHistory.value.slice(0, -1)
  restoreCapturedView(view)
}
function jumpFromInput() {
  rememberView()
  goToPage(pageInput.value)
}
function step(delta) {
  rememberView()
  goToPage(page.value + delta, true)
}
function rotatePage(delta = 90, number = page.value) {
  if (!pdf.value) return
  const target = Math.max(1, Math.min(total.value || 1, Number(number) || 1))
  const next = normalizeRotation((pageRotations.value[target] || 0) + delta)
  const rotations = { ...pageRotations.value }
  if (next) rotations[target] = next
  else delete rotations[target]
  pageRotations.value = rotations
}
function resetPageRotation(number = page.value) {
  if (!pdf.value || !pageRotations.value[number]) return
  const rotations = { ...pageRotations.value }
  delete rotations[number]
  pageRotations.value = rotations
}
async function zoomBy(factor) {
  if (!pdf.value) return
  fitMode.value = false
  const center = viewportCenter()
  zoomAt(scale.value * factor, center.x, center.y)
}
async function fitWidth() {
  if (!pdf.value) return
  fitMode.value = true
  const center = viewportCenter()
  zoomAt(fitScale(), center.x, center.y)
}
function viewportCenter() {
  const scroller = scrollRef.value
  if (!scroller) return { x: window.innerWidth / 2, y: window.innerHeight / 2 }
  const rect = scroller.getBoundingClientRect()
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
}
function zoomAt(nextScale, clientX, clientY) {
  const scroller = scrollRef.value
  const value = clampScale(nextScale)
  if (!pdf.value || !scroller || value === scale.value) return
  let anchor = null
  for (const element of document.elementsFromPoint(clientX, clientY)) {
    if (element.classList?.contains('wb-pdf-page')) { anchor = element; break }
  }
  if (!anchor) anchor = scroller.querySelector(`.wb-pdf-page[data-page="${page.value}"]`)
  const rect = anchor?.getBoundingClientRect()
  const fractionX = rect?.width ? (clientX - rect.left) / rect.width : 0.5
  const fractionY = rect?.height ? (clientY - rect.top) / rect.height : 0.5
  const number = anchor ? Number(anchor.dataset.page) : page.value
  scale.value = value
  nextTick(() => {
    if (!viewerActive) return
    const element = scroller.querySelector(`.wb-pdf-page[data-page="${number}"]`)
    if (!element) return
    const box = element.getBoundingClientRect()
    scroller.scrollTop += box.top + fractionY * box.height - clientY
    scroller.scrollLeft += box.left + fractionX * box.width - clientX
  })
}
function onPdfWheel(event) {
  if (!pdf.value || (!event.ctrlKey && !event.metaKey)) return
  event.preventDefault()
  fitMode.value = false
  zoomAt(scale.value * Math.exp(-event.deltaY * 0.0018), event.clientX, event.clientY)
}
async function resolveDestination(dest) {
  try {
    let explicit = dest
    if (typeof dest === 'string') explicit = await pdf.value.getDestination(dest)
    if (!Array.isArray(explicit) || !explicit.length) return null
    const ref = explicit[0]
    if (typeof ref === 'number') return ref + 1
    if (ref && typeof ref === 'object') return (await pdf.value.getPageIndex(ref)) + 1
  } catch { /* 目标解析失败则不跳转 */ }
  return null
}
async function onNavigate(dest) {
  const target = await resolveDestination(dest)
  if (!target) return
  rememberView()
  goToPage(target)
}

function toggleSearch() {
  searchOpen.value = !searchOpen.value
  if (searchOpen.value) nextTick(() => { searchInput.value?.focus(); searchInput.value?.select() })
  else clearSearch()
}
function clearResults() {
  searchResults.value = []
  searchIndex.value = -1
  searchedQuery.value = ''
  searchProgress.value = 0
}
function clearSearch() {
  searchQuery.value = ''
  clearResults()
}
function onSearchInput() {
  if (searchQuery.value.trim() !== searchedQuery.value) clearResults()
}
function onSearchEnter() {
  if (searching.value) return
  if (searchResults.value.length && searchQuery.value.trim() === searchedQuery.value) goResult(1)
  else performSearch()
}
async function searchPageText(number) {
  const cached = textCache.get(number)
  if (cached) return cached
  const page = await pdf.value.getPage(number)
  const content = await page.getTextContent()
  const raw = page.getViewport({ scale: 1, rotation: 0 })
  const entry = { content, height: raw.height, width: raw.width, rotation: page.rotate || 0 }
  textCache.set(number, entry)
  return entry
}
async function performSearch() {
  const query = searchQuery.value.trim()
  if (!pdf.value || !query) return
  const current = ++searchToken
  searching.value = true
  searchProgress.value = 0
  searchResults.value = []
  searchIndex.value = -1
  searchedQuery.value = query
  const needle = query.toLocaleLowerCase()
  const results = []
  try {
    const doc = pdf.value
    for (let number = 1; number <= doc.numPages; number += 1) {
      if (current !== searchToken) return
      searchProgress.value = number
      const { content, height, width, rotation } = await searchPageText(number)
      if (current !== searchToken) return
      for (const item of content.items) {
        const source = item.str || ''
        if (!source) continue
        const lower = source.toLocaleLowerCase()
        let matchIndex = lower.indexOf(needle)
        if (matchIndex === -1) continue
        const transform = item.transform || [1, 0, 0, 1, 0, 0]
        const itemWidth = item.width || source.length * (item.height || 10) * 0.5
        const itemHeight = item.height || 12
        const charWidth = itemWidth / Math.max(1, source.length)
        while (matchIndex !== -1 && results.length < 1500) {
          results.push({
            index: results.length,
            page: number,
            text: source.slice(matchIndex, matchIndex + query.length),
            domX: (transform[4] || 0) + matchIndex * charWidth,
            domY: Math.max(0, height - (transform[5] || 0) - itemHeight),
            domWidth: Math.max(2, needle.length * charWidth),
            domHeight: Math.max(6, itemHeight),
            pageRotate: rotation,
            rawWidth: width,
            rawHeight: height
          })
          matchIndex = lower.indexOf(needle, matchIndex + needle.length)
        }
        if (results.length >= 1500) break
      }
      if (results.length >= 1500) break
    }
    if (current !== searchToken) return
    searchResults.value = results
    if (results.length) {
      searchIndex.value = 0
      await nextTick()
      scrollToHit(results[0], false)
    }
  } catch (failure) {
    if (current === searchToken) error.value = String(failure?.message || failure).slice(0, 300)
  } finally {
    if (current === searchToken) {
      searching.value = false
      searchProgress.value = 0
    }
  }
}
function scrollToHit(hit, smooth = true) {
  const scroller = scrollRef.value
  if (!scroller || !hit) return
  rememberView()
  const element = scroller.querySelector(`.wb-pdf-page[data-page="${hit.page}"]`)
  if (!element) return
  const rotation = normalizeRotation((hit.pageRotate || 0) + (pageRotations.value[hit.page] || 0))
  const box = rotateRect(
    { x: hit.domX, y: hit.domY, w: hit.domWidth, h: hit.domHeight },
    rotation,
    hit.rawWidth || 612,
    hit.rawHeight || 792
  )
  const top = element.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop + box.y * scale.value - 90
  scroller.scrollTo({ top: Math.max(0, top), behavior: smooth ? 'smooth' : 'auto' })
}
function goResult(delta) {
  if (!searchResults.value.length) return
  const count = searchResults.value.length
  searchIndex.value = (searchIndex.value + delta + count) % count
  scrollToHit(searchResults.value[searchIndex.value])
}
function isEditableTarget(target) {
  const element = target instanceof Element ? target : null
  if (!element) return false
  return Boolean(element.closest('input, textarea, select, [contenteditable="true"]'))
}
function collectSelectionRanges(range, output) {
  const root = range.commonAncestorContainer
  const nodes = []
  if (root.nodeType === Node.TEXT_NODE) {
    nodes.push(root)
  } else {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    let current = walker.nextNode()
    while (current && nodes.length < 6000) {
      nodes.push(current)
      current = walker.nextNode()
    }
  }
  for (const node of nodes) {
    if (output.length >= 4000) break
    if (!node.nodeValue || !node.parentElement?.closest('.textLayer')) continue
    if (!range.intersectsNode(node)) continue
    const start = node === range.startContainer ? Math.min(range.startOffset, node.nodeValue.length) : 0
    const end = node === range.endContainer ? Math.min(range.endOffset, node.nodeValue.length) : node.nodeValue.length
    let cursor = start
    while (cursor < end) {
      while (cursor < end && /\s/.test(node.nodeValue[cursor])) cursor += 1
      const runStart = cursor
      while (cursor < end && !/\s/.test(node.nodeValue[cursor])) cursor += 1
      if (cursor > runStart) {
        const piece = document.createRange()
        piece.setStart(node, runStart)
        piece.setEnd(node, cursor)
        output.push(piece)
      }
    }
  }
}
function updateSelectionHighlight() {
  selectionRaf = 0
  if (typeof CSS === 'undefined' || !CSS.highlights) return
  const registry = selectionRegistry()
  const ranges = []
  const selection = window.getSelection()
  if (viewerActive && selection && !selection.isCollapsed && scrollRef.value) {
    for (let index = 0; index < selection.rangeCount; index += 1) {
      const range = selection.getRangeAt(index)
      if (!scrollRef.value.contains(range.commonAncestorContainer) && !scrollRef.value.contains(range.startContainer)) continue
      collectSelectionRanges(range, ranges)
    }
  }
  if (ranges.length) {
    registry.owner = viewerId
    CSS.highlights.set('pdf-selection', new Highlight(...ranges))
    return
  }
  if (registry.owner === viewerId) {
    registry.owner = 0
    CSS.highlights.delete('pdf-selection')
  }
}
function onSelectionChange() {
  if (selectionRaf) return
  selectionRaf = requestAnimationFrame(updateSelectionHighlight)
}
async function copyText(value) {
  const text = String(value || '')
  if (!text) return false
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch { /* 剪贴板权限受限时回退 */ }
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;'
    document.body.appendChild(area)
    area.select()
    const copied = document.execCommand('copy')
    area.remove()
    return copied
  } catch {
    return false
  }
}
function selectionText() {
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed) return ''
  if (!scrollRef.value?.contains(selection.anchorNode)) return ''
  return selection.toString()
}
function selectCurrentPageText() {
  const layer = scrollRef.value?.querySelector(`.wb-pdf-page[data-page="${page.value}"] .textLayer`)
  if (!layer) return false
  const range = document.createRange()
  range.selectNodeContents(layer)
  const selection = window.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
  return true
}
async function copySelection() {
  const text = selectionText()
  if (!text.trim()) return
  await copyText(text)
}
function plainRects(rects) {
  return (rects || []).map(rect => ({
    page: Number(rect.page),
    x: Number(rect.x) || 0,
    y: Number(rect.y) || 0,
    w: Number(rect.w) || 1,
    h: Number(rect.h) || 1
  }))
}
function captureSelectionRects() {
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || !scrollRef.value) return []
  const rects = []
  for (const client of selection.getRangeAt(0).getClientRects()) {
    if (client.width < 1 || client.height < 1) continue
    const element = document.elementFromPoint(client.left + Math.min(2, client.width / 2), client.top + Math.min(2, client.height / 2))?.closest('.wb-pdf-page')
    if (!element || !scrollRef.value.contains(element)) continue
    const pageRect = element.getBoundingClientRect()
    const number = Number(element.dataset.page)
    const extra = pageRotations.value[number] || 0
    const local = {
      x: client.left - pageRect.left,
      y: client.top - pageRect.top,
      w: client.width,
      h: client.height
    }
    const native = extra
      ? rotateRect(local, normalizeRotation(-extra), pageRect.width, pageRect.height)
      : local
    rects.push({
      page: number,
      x: native.x / scale.value,
      y: native.y / scale.value,
      w: native.w / scale.value,
      h: native.h / scale.value
    })
    if (rects.length >= 600) break
  }
  return rects
}
function markSnippet(mark) {
  return (mark.note || mark.text || '').replace(/\s+/g, ' ').trim().slice(0, 90) || `${mark.page} 页`
}
async function loadMarks() {
  marksError.value = ''
  if (!props.projectId || !props.filePath) {
    marks.value = []
    return
  }
  try {
    marks.value = await window.electronAPI.listPdfMarks(props.projectId, props.filePath)
  } catch (failure) {
    marks.value = []
    marksError.value = String(failure?.message || failure)
  }
}
function toggleMarks() {
  marksOpen.value = !marksOpen.value
  if (marksOpen.value) {
    thumbsOpen.value = false
    loadMarks()
  }
}
async function addBookmark() {
  if (!props.filePath || !pdf.value || !scrollRef.value) return
  const element = scrollRef.value.querySelector(`.wb-pdf-page[data-page="${page.value}"]`)
  if (!element) return
  const offset = Math.max(0, (scrollRef.value.getBoundingClientRect().top - element.getBoundingClientRect().top) / scale.value)
  markBusy.value = true
  marksError.value = ''
  try {
    const mark = await window.electronAPI.savePdfMark(props.projectId, { path: props.filePath, kind: 'bookmark', page: page.value, offset })
    marks.value = [...marks.value, mark]
    marksOpen.value = true
    thumbsOpen.value = false
  } catch (failure) {
    marksError.value = String(failure?.message || failure)
  } finally {
    markBusy.value = false
  }
}
async function addHighlight(color) {
  const rects = plainRects(menu.value.rects)
  if (!rects.length || !props.filePath) return
  markBusy.value = true
  marksError.value = ''
  try {
    const mark = await window.electronAPI.savePdfMark(props.projectId, {
      path: props.filePath,
      kind: 'highlight',
      page: rects[0].page,
      text: menu.value.text,
      color,
      rects
    })
    marks.value = [...marks.value, mark]
  } catch (failure) {
    marksError.value = String(failure?.message || failure)
  } finally {
    markBusy.value = false
  }
}
function openComposer() {
  const rects = menu.value.rects || []
  if (!rects.length) return
  composer.value = { visible: true, text: menu.value.text, note: '', page: rects[0].page, rects, color: 'yellow' }
}
async function saveComposer() {
  const note = composer.value.note.trim()
  if (!note || !props.filePath) return
  markBusy.value = true
  marksError.value = ''
  try {
    const mark = await window.electronAPI.savePdfMark(props.projectId, {
      path: props.filePath,
      kind: 'note',
      page: composer.value.page,
      text: composer.value.text,
      note,
      color: composer.value.color,
      rects: plainRects(composer.value.rects)
    })
    marks.value = [...marks.value, mark]
    composer.value = { ...composer.value, visible: false }
  } catch (failure) {
    marksError.value = String(failure?.message || failure)
  } finally {
    markBusy.value = false
  }
}
function startRenameMark(mark) {
  renamingMarkId.value = mark.id
  renameMarkDraft.value = mark.text || ''
}
async function saveRenameMark(mark) {
  try {
    const updated = await window.electronAPI.updatePdfMark(props.projectId, mark.id, { text: renameMarkDraft.value.trim() })
    marks.value = marks.value.map(item => item.id === mark.id ? updated : item)
    renamingMarkId.value = 0
  } catch (failure) {
    marksError.value = String(failure?.message || failure)
  }
}
async function removeMark(mark) {
  try {
    await window.electronAPI.deletePdfMark(props.projectId, mark.id)
    marks.value = marks.value.filter(item => item.id !== mark.id)
  } catch (failure) {
    marksError.value = String(failure?.message || failure)
  }
}
async function jumpToMark(mark) {
  rememberView()
  await goToPage(mark.page)
  await nextTick()
  const scroller = scrollRef.value
  const element = scroller?.querySelector(`.wb-pdf-page[data-page="${mark.page}"]`)
  if (!scroller || !element) return
  const rect = mark.kind === 'bookmark' ? null : (mark.rects || []).find(item => item.page === mark.page)
  const offset = (mark.kind === 'bookmark' ? mark.offset : (rect?.y || 0)) * scale.value
  const top = element.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop + offset - 60
  scroller.scrollTo({ top: Math.max(0, top), behavior: 'smooth' })
}
function inkStorageKey() {
  return props.filePath ? `bp-pdf-ink:${props.projectId || 0}:${props.filePath}` : ''
}
function loadInk() {
  inkDraw = null
  inkPast = []
  inkFuture = []
  inkStrokes.value = []
  const key = inkStorageKey()
  if (key) {
    try {
      const parsed = JSON.parse(localStorage.getItem(key) || 'null')
      inkStrokes.value = normalizeInkStrokes(parsed?.strokes)
    } catch { inkStrokes.value = [] }
  }
  inkVersion.value += 1
  syncInkHistory()
}
function saveInk() {
  const key = inkStorageKey()
  if (!key) return
  try { localStorage.setItem(key, JSON.stringify({ v: 1, strokes: inkStrokes.value })) } catch { /* 存储空间不足或被禁用时忽略 */ }
}
function inkClone() {
  return JSON.parse(JSON.stringify(inkStrokes.value))
}
function syncInkHistory() {
  inkHistory.undo = inkPast.length > 0
  inkHistory.redo = inkFuture.length > 0
}
function pushInkHistory(before) {
  inkPast.push(before)
  if (inkPast.length > 80) inkPast.shift()
  inkFuture = []
  saveInk()
  syncInkHistory()
}
function enterInkMode() {
  if (!pdf.value) return
  inkMode.value = true
  inkDraw = null
  thumbsOpen.value = false
  marksOpen.value = false
  closeMenu()
}
function exitInkMode() {
  inkMode.value = false
  inkDraw = null
}
function inkUndo() {
  if (!inkPast.length) return
  inkFuture.push(inkClone())
  inkStrokes.value = inkPast.pop()
  inkVersion.value += 1
  saveInk()
  syncInkHistory()
}
function inkRedo() {
  if (!inkFuture.length) return
  inkPast.push(inkClone())
  inkStrokes.value = inkFuture.pop()
  inkVersion.value += 1
  saveInk()
  syncInkHistory()
}
function inkClearPage() {
  const target = page.value
  if (!inkStrokes.value.some(stroke => stroke.page === target)) return
  const before = inkClone()
  inkStrokes.value = inkStrokes.value.filter(stroke => stroke.page !== target)
  inkVersion.value += 1
  pushInkHistory(before)
}
function inkErase(number, point) {
  const radius = 9 / Math.max(0.1, scale.value)
  const current = inkStrokes.value
  const next = current.filter(stroke => stroke.page !== number || !inkStrokeHits(stroke, point, radius))
  if (next.length === current.length) return
  if (inkDraw) inkDraw.changed = true
  inkStrokes.value = next
  inkVersion.value += 1
}
function inkPoint(element, rotation, scaleValue, clientX, clientY) {
  const rect = element.getBoundingClientRect()
  const displayWidth = rect.width / scaleValue
  const displayHeight = rect.height / scaleValue
  const display = { x: (clientX - rect.left) / scaleValue, y: (clientY - rect.top) / scaleValue }
  return rotatePoint(display, (360 - rotation) % 360, displayWidth, displayHeight)
}
function onInkPointerDown(event) {
  if (!inkMode.value || event.button !== 0) return
  const scroller = scrollRef.value
  const element = event.target instanceof Element ? event.target.closest('.wb-pdf-page') : null
  if (!scroller || !element || !scroller.contains(element)) return
  const number = Number(element.dataset.page)
  if (!number) return
  event.preventDefault()
  try { scroller.setPointerCapture(event.pointerId) } catch { /* 指针捕获失败时退化为普通拖动 */ }
  const rotation = normalizeRotation(pageRotations.value[number] || 0)
  const state = { pointerId: event.pointerId, number, rotation, element, scroller, before: inkClone(), changed: false, erasing: inkTool.value === 'eraser', stroke: null }
  inkDraw = state
  const point = inkPoint(element, rotation, scale.value, event.clientX, event.clientY)
  if (state.erasing) { inkErase(number, point); return }
  state.stroke = { page: number, tool: inkTool.value, color: inkColor.value, width: inkWidth.value, points: [point] }
  state.changed = true
  inkStrokes.value = [...inkStrokes.value, state.stroke]
  inkVersion.value += 1
}
function onInkPointerMove(event) {
  const state = inkDraw
  if (!state || event.pointerId !== state.pointerId) return
  const point = inkPoint(state.element, state.rotation, scale.value, event.clientX, event.clientY)
  if (state.erasing) { inkErase(state.number, point); return }
  const points = state.stroke.points
  const last = points[points.length - 1]
  if (Math.hypot(point.x - last.x, point.y - last.y) < 1.1 / Math.max(0.1, scale.value)) return
  points.push(point)
  inkVersion.value += 1
}
function onInkPointerUp(event) {
  const state = inkDraw
  if (!state || event.pointerId !== state.pointerId) return
  inkDraw = null
  try { state.scroller.releasePointerCapture(event.pointerId) } catch { /* 已释放 */ }
  if (state.changed) pushInkHistory(state.before)
}
function openMenu(event) {
  if (!viewerActive) return
  const text = selectionText()
  const hasSelection = Boolean(text.trim())
  const rects = hasSelection ? captureSelectionRects() : []
  menu.value = { visible: true, x: event.clientX, y: event.clientY, hasSelection, text, rects }
  const width = 232
  const height = 640
  menu.value.x = Math.max(8, Math.min(event.clientX, window.innerWidth - width - 8))
  menu.value.y = Math.max(8, Math.min(event.clientY, window.innerHeight - height - 8))
  event.preventDefault()
}
function closeMenu() {
  if (menu.value.visible) menu.value = { ...menu.value, visible: false }
}
function runMenuAction(action) {
  const selected = menu.value.text
  const selectedPages = (menu.value.rects || []).map(item => Number(item.page)).filter(item => item > 0)
  closeMenu()
  if (action === 'copy') copyText(selected)
  else if (action === 'quote-chat') emit('quote', {
    text: selected,
    page: selectedPages.length ? Math.min(...selectedPages) : page.value,
    endPage: selectedPages.length ? Math.max(...selectedPages) : page.value
  })
  else if (action === 'select-all') selectCurrentPageText()
  else if (action === 'prev-page') step(-1)
  else if (action === 'next-page') step(1)
  else if (action === 'first-page') { rememberView(); goToPage(1) }
  else if (action === 'last-page') { rememberView(); goToPage(total.value) }
  else if (action === 'zoom-in') zoomBy(1.18)
  else if (action === 'zoom-out') zoomBy(0.85)
  else if (action === 'zoom-reset') { fitMode.value = false; const center = viewportCenter(); zoomAt(1, center.x, center.y) }
  else if (action === 'fit-width') fitWidth()
  else if (action === 'rotate-cw') rotatePage(90)
  else if (action === 'rotate-ccw') rotatePage(-90)
  else if (action === 'rotate-reset') resetPageRotation()
  else if (action === 'add-bookmark') addBookmark()
  else if (action === 'add-note') openComposer()
  else if (action.startsWith('highlight-')) addHighlight(action.slice(10))
  else if (action === 'find') { if (!searchOpen.value) toggleSearch(); else { searchInput.value?.focus(); searchInput.value?.select() } }
  else if (action === 'thumbs') toggleThumbs()
}
function onDocumentPointerDown(event) {
  if (menu.value.visible && !(event.target instanceof Element && event.target.closest('.wb-pdf-menu'))) closeMenu()
}
function toggleThumbs() {
  thumbsOpen.value = !thumbsOpen.value
  if (thumbsOpen.value) marksOpen.value = false
  if (thumbsOpen.value) nextTick(setupThumbObserver)
  else teardownThumbObserver()
}
function setThumbRef(el, number) {
  if (!el) { thumbRefs.delete(number); return }
  thumbRefs.set(number, el)
  if (thumbObserver) thumbObserver.observe(el)
}
function setupThumbObserver() {
  teardownThumbObserver()
  if (!thumbGrid.value) return
  thumbObserver = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue
      const button = entry.target
      if (button.dataset.rendered === '1') continue
      button.dataset.rendered = '1'
      renderThumb(Number(button.dataset.page), button)
    }
  }, { root: thumbGrid.value, rootMargin: '160px' })
  thumbRefs.forEach(button => thumbObserver.observe(button))
}
function teardownThumbObserver() {
  thumbObserver?.disconnect()
  thumbObserver = null
}
async function renderThumb(number, button) {
  if (!pdf.value) return
  const canvas = button.querySelector('canvas')
  if (!canvas) return
  try {
    const current = await pdf.value.getPage(number)
    const rotation = normalizeRotation((current.rotate || 0) + (pageRotations.value[number] || 0))
    const base = current.getViewport({ scale: 1, rotation })
    const viewport = current.getViewport({ scale: 104 / base.width, rotation })
    const dpr = window.devicePixelRatio || 1
    canvas.width = Math.max(1, Math.floor(viewport.width * dpr))
    canvas.height = Math.max(1, Math.floor(viewport.height * dpr))
    const context = canvas.getContext('2d', { alpha: false })
    context.fillStyle = '#fff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    await current.render({ canvasContext: context, viewport, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null }).promise
  } catch { /* 缩略图失败不影响阅读 */ }
}
function onPdfKeydown(event) {
  if (!viewerActive) return
  const mod = event.metaKey || event.ctrlKey
  const editable = isEditableTarget(event.target)
  if (inkMode.value && !editable) {
    if (mod && event.key.toLowerCase() === 'z') {
      event.preventDefault()
      if (event.shiftKey) inkRedo()
      else inkUndo()
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      if (menu.value.visible) closeMenu()
      else exitInkMode()
      return
    }
  }
  if (mod && !editable && event.key.toLowerCase() === 'c') {
    if (selectionText().trim()) {
      event.preventDefault()
      copySelection()
    }
    return
  }
  if (mod && !editable && event.key.toLowerCase() === 'a') {
    if (!pdf.value) return
    event.preventDefault()
    selectCurrentPageText()
    return
  }
  if (mod && ['+', '=', '-', '_', '0'].includes(event.key)) {
    event.preventDefault()
    if (event.key === '0') {
      fitMode.value = false
      const center = viewportCenter()
      zoomAt(1, center.x, center.y)
    } else if (event.key === '+' || event.key === '=') {
      zoomBy(1.18)
    } else {
      zoomBy(0.85)
    }
    return
  }
  if (mod && event.key.toLowerCase() === 'f') {
    event.preventDefault()
    if (!searchOpen.value) toggleSearch()
    else { searchInput.value?.focus(); searchInput.value?.select() }
    return
  }
  if (!mod && !editable && !inkMode.value && event.key.toLowerCase() === 'r') {
    event.preventDefault()
    rotatePage(event.shiftKey ? -90 : 90)
    return
  }
  if (event.key === 'Escape') {
    if (menu.value.visible) closeMenu()
    else if (searchOpen.value) {
      searchOpen.value = false
      clearSearch()
    }
  }
}
async function load() {
  const current = ++loadToken
  loading.value = true
  error.value = ''
  total.value = 0
  viewHistory.value = []
  pageRotations.value = {}
  cancelViewRestore()
  viewRestoring = true
  page.value = 1
  pageInput.value = 1
  searchToken += 1
  textCache.clear()
  closeMenu()
  clearResults()
  try {
    try { await pdf.value?.destroy() } catch { /* 旧文档已释放 */ }
    pdf.value = null
    if (!props.data) throw new Error('PDF 内容为空')
    const document = await pdfjsLib.getDocument({
      data: bytesFromBase64(props.data),
      cMapUrl: `${assetBase}cmaps/`,
      cMapPacked: true,
      standardFontDataUrl: `${assetBase}standard_fonts/`,
      useSystemFonts: true
    }).promise
    if (current !== loadToken) { document.destroy(); return }
    pdf.value = document
    total.value = document.numPages
    const first = await document.getPage(1)
    baseWidth.value = first.getViewport({ scale: 1 }).width
    const savedView = readSavedView()
    fitMode.value = savedView?.fit === true
    pageRotations.value = savedView?.rotations ? { ...savedView.rotations } : {}
    if (savedView?.fit) updateContainerWidth()
    scale.value = savedView ? (savedView.fit ? fitScale() : savedView.scale) : 1
    docToken.value += 1
    loading.value = false
    await nextTick()
    if (savedView) restoreView(savedView)
    else {
      viewRestoring = false
      if (scrollRef.value) scrollRef.value.scrollTop = 0
    }
  } catch (failure) {
    if (current !== loadToken) return
    viewRestoring = false
    error.value = String(failure?.message || failure).slice(0, 300)
    loading.value = false
  }
}

watch(() => props.data, load)
watch(() => [props.projectId, props.filePath], loadMarks, { immediate: true })
watch(() => [props.projectId, props.filePath], loadInk, { immediate: true })
watch([page, scale, fitMode, pageRotations], saveView)
watch(page, value => { pageInput.value = value })
watch(pageRotations, () => {
  if (!thumbsOpen.value) return
  nextTick(() => {
    for (const button of thumbRefs.values()) {
      button.dataset.rendered = ''
      const canvas = button.querySelector('canvas')
      if (canvas) { canvas.width = 0; canvas.height = 0 }
    }
    setupThumbObserver()
  })
})
onMounted(() => {
  document.addEventListener('keydown', onPdfKeydown, true)
  document.addEventListener('mousedown', onDocumentPointerDown, true)
  document.addEventListener('selectionchange', onSelectionChange)
  load()
  resizeObserver = new ResizeObserver(updateContainerWidth)
  if (scrollRef.value) resizeObserver.observe(scrollRef.value)
})
function restoreScroll() {
  if (viewRestoring) return
  viewerActive = true
  if (inkStrokes.value.length) inkVersion.value += 1
  const restore = () => {
    if (!scrollRef.value) return
    scrollRef.value.scrollTop = savedScrollTop
    updateCurrentPage()
  }
  nextTick(() => {
    restore()
    window.requestAnimationFrame(restore)
    window.setTimeout(restore, 80)
    window.setTimeout(restore, 260)
  })
}
onActivated(restoreScroll)
watch(() => props.activationToken, restoreScroll)
onDeactivated(() => {
  if (scrollRef.value?.isConnected) savedScrollTop = scrollRef.value.scrollTop
  viewerActive = false
  closeMenu()
  if (typeof CSS !== 'undefined' && CSS.highlights && selectionRegistry().owner === viewerId) {
    selectionRegistry().owner = 0
    CSS.highlights.delete('pdf-selection')
  }
})
onBeforeUnmount(() => {
  if (typeof CSS !== 'undefined' && CSS.highlights && selectionRegistry().owner === viewerId) {
    selectionRegistry().owner = 0
    CSS.highlights.delete('pdf-selection')
  }
  document.removeEventListener('keydown', onPdfKeydown, true)
  document.removeEventListener('mousedown', onDocumentPointerDown, true)
  document.removeEventListener('selectionchange', onSelectionChange)
  teardownThumbObserver()
  loadToken += 1
  cancelViewRestore()
  if (scrollRaf) cancelAnimationFrame(scrollRaf)
  if (selectionRaf) cancelAnimationFrame(selectionRaf)
  try { pdf.value?.destroy() } catch { /* ignore */ }
  resizeObserver?.disconnect()
})
</script>

<template>
  <div class="wb-pdf" :class="{ 'is-drawing': inkMode }">
    <div v-show="!inkMode" class="wb-pdf-toolbar">
      <button type="button" class="wb-pdf-btn" title="返回上一视图" aria-label="返回上一视图" :disabled="!canGoBackView" @click="goBackView"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-4"/></svg></button>
      <button type="button" class="wb-pdf-btn" title="上一页" aria-label="上一页" :disabled="page <= 1" @click="step(-1)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="m14.5 5-7 7 7 7"/></svg></button>
      <button type="button" class="wb-pdf-btn" title="下一页" aria-label="下一页" :disabled="page >= total" @click="step(1)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="m9.5 5 7 7-7 7"/></svg></button>
      <label class="wb-pdf-pagebox"><input v-model.number="pageInput" type="number" min="1" :max="total" aria-label="页码" @change="jumpFromInput"><span>/ {{ total || '—' }}</span></label>
      <span class="wb-pdf-spacer"></span>
      <button type="button" class="wb-pdf-btn" title="缩小" aria-label="缩小" :disabled="!pdf" @click="zoomBy(0.85)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 4 4M7.5 10.5h6"/></svg></button>
      <span class="wb-pdf-zoom">{{ zoomPercent }}%</span>
      <button type="button" class="wb-pdf-btn" title="放大" aria-label="放大" :disabled="!pdf" @click="zoomBy(1.18)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 4 4M7.5 10.5h6M10.5 7.5v6"/></svg></button>
      <button type="button" class="wb-pdf-fit" :class="{ active: fitMode }" @click="fitWidth">适应宽度</button>
      <button type="button" class="wb-pdf-btn" :class="{ active: currentPageRotation !== 0 }" title="顺时针旋转当前页（R，Shift+R 逆时针）" aria-label="旋转当前页" :disabled="!pdf" @click="rotatePage($event.shiftKey ? -90 : 90)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/></svg></button>
      <span class="wb-pdf-tool-divider"></span>
      <button type="button" class="wb-pdf-btn" :class="{ active: marksOpen }" title="书签与批注" aria-label="书签与批注" :disabled="!pdf" @click="toggleMarks"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M7 4.5h10a1 1 0 0 1 1 1V20l-6-3.6L6 20V5.5a1 1 0 0 1 1-1Z"/></svg></button>
      <span class="wb-pdf-tool-divider"></span>
      <button type="button" class="wb-pdf-btn" :class="{ active: searchOpen }" title="在 PDF 中搜索（⌘F）" aria-label="在 PDF 中搜索" :disabled="!pdf" @click="toggleSearch"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 4 4"/></svg></button>
      <button type="button" class="wb-pdf-btn" :class="{ active: thumbsOpen }" title="页面缩略图" aria-label="页面缩略图" :disabled="!pdf" @click="toggleThumbs"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="3.5" y="3.5" width="7" height="7" rx="1"/><rect x="13.5" y="3.5" width="7" height="7" rx="1"/><rect x="3.5" y="13.5" width="7" height="7" rx="1"/><rect x="13.5" y="13.5" width="7" height="7" rx="1"/></svg></button>
      <span class="wb-pdf-tool-divider"></span>
      <button type="button" class="ink-toggle" :disabled="!pdf" title="标注（画笔）" @click="enterInkMode"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg><span>标注</span></button>
    </div>
    <div v-if="searchOpen" class="wb-pdf-search">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 4 4"/></svg>
      <input ref="searchInput" v-model="searchQuery" type="search" placeholder="在 PDF 中搜索…" aria-label="在 PDF 中搜索" @input="onSearchInput" @keydown.enter.exact.prevent="onSearchEnter" @keydown.enter.shift.prevent="searchResults.length && goResult(-1)">
      <button type="button" class="wb-pdf-search-go" :disabled="searching || !searchQuery.trim()" @click="performSearch">{{ searching ? '查找中…' : '查找' }}</button>
      <span v-if="searching" class="wb-pdf-search-count">{{ searchProgress }} / {{ total || '—' }}</span>
      <template v-else-if="searchResults.length">
        <span class="wb-pdf-search-count">{{ searchIndex + 1 }} / {{ searchResults.length }}</span>
        <button type="button" class="wb-pdf-btn" title="上一个结果" @click="goResult(-1)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="m6 14 6-6 6 6"/></svg></button>
        <button type="button" class="wb-pdf-btn" title="下一个结果" @click="goResult(1)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="m6 10 6 6 6-6"/></svg></button>
      </template>
      <span v-else-if="searchedQuery && !searching" class="wb-pdf-search-count">未找到</span>
      <button type="button" class="wb-pdf-btn" title="关闭搜索" @click="toggleSearch"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="m6 6 12 12M18 6 6 18"/></svg></button>
    </div>
    <div v-if="inkMode" class="wb-pdf-toolbar annotate" role="toolbar" aria-label="标注工具">
      <span class="ink-chip"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>标注模式</span>
      <span class="wb-pdf-tool-divider"></span>
      <div class="ink-tools" role="group" aria-label="画笔工具">
        <button type="button" class="wb-pdf-btn ink-tool" :class="{ active: inkTool === 'pen' }" title="画笔" aria-label="画笔" @click="inkTool = 'pen'"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg></button>
        <button type="button" class="wb-pdf-btn ink-tool" :class="{ active: inkTool === 'marker' }" title="马克笔" aria-label="马克笔" @click="inkTool = 'marker'"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 11-6 6v3h9l3-3"/><path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/></svg></button>
        <button type="button" class="wb-pdf-btn ink-tool" :class="{ active: inkTool === 'line' }" title="直线" aria-label="直线" @click="inkTool = 'line'"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 19 19 5"/></svg></button>
        <button type="button" class="wb-pdf-btn ink-tool" :class="{ active: inkTool === 'arrow' }" title="箭头" aria-label="箭头" @click="inkTool = 'arrow'"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 19 19 5"/><path d="M11 5h8v8"/></svg></button>
        <button type="button" class="wb-pdf-btn ink-tool" :class="{ active: inkTool === 'rect' }" title="矩形" aria-label="矩形" @click="inkTool = 'rect'"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="6.5" width="16" height="11" rx="1.6"/></svg></button>
        <button type="button" class="wb-pdf-btn ink-tool" :class="{ active: inkTool === 'ellipse' }" title="椭圆" aria-label="椭圆" @click="inkTool = 'ellipse'"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><ellipse cx="12" cy="12" rx="8.5" ry="6.3"/></svg></button>
        <button type="button" class="wb-pdf-btn ink-tool" :class="{ active: inkTool === 'eraser' }" title="橡皮" aria-label="橡皮" @click="inkTool = 'eraser'"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m7 21-4.3-4.3a2.4 2.4 0 0 1 0-3.4l9.6-9.6a2.4 2.4 0 0 1 3.4 0l5.6 5.6a2.4 2.4 0 0 1 0 3.4L13 21"/><path d="M22 21H7"/><path d="m5 11 9 9"/></svg></button>
      </div>
      <span class="wb-pdf-tool-divider"></span>
      <div class="ink-swatches" role="group" aria-label="颜色">
        <button v-for="color in INK_PALETTE" :key="color" type="button" class="ink-swatch" :class="{ 'is-active': inkColor === color }" :style="{ background: color }" :title="color" :aria-label="`颜色 ${color}`" @click="inkColor = color"></button>
      </div>
      <span class="wb-pdf-tool-divider"></span>
      <div class="ink-sizes" role="group" aria-label="粗细">
        <button v-for="[width, label] in INK_WIDTHS" :key="width" type="button" class="ink-size" :class="{ 'is-active': inkWidth === width }" :data-width="width" :title="label" :aria-label="label" :disabled="inkTool === 'eraser'" @click="inkWidth = width"><i></i></button>
      </div>
      <span class="wb-pdf-tool-divider"></span>
      <button type="button" class="wb-pdf-btn" title="撤销 (⌘Z)" aria-label="撤销" :disabled="!inkHistory.undo" @click="inkUndo"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg></button>
      <button type="button" class="wb-pdf-btn" title="重做 (⇧⌘Z)" aria-label="重做" :disabled="!inkHistory.redo" @click="inkRedo"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 14 5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/></svg></button>
      <button type="button" class="wb-pdf-btn" title="清除本页标注" aria-label="清除本页标注" @click="inkClearPage"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16"/><path d="M9.5 7V4.5h5V7"/><path d="M6.5 7 7.5 20h9l1-13"/></svg></button>
      <span class="wb-pdf-spacer"></span>
      <button type="button" class="ink-done" title="完成标注 (Esc)" @click="exitInkMode"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7"/></svg>完成</button>
    </div>
    <div ref="scrollRef" class="wb-pdf-scroll" @scroll.passive="onScroll" @wheel="onPdfWheel" @contextmenu.prevent="openMenu" @pointerdown="onInkPointerDown" @pointermove="onInkPointerMove" @pointerup="onInkPointerUp" @pointercancel="onInkPointerUp">
      <div v-if="loading" class="wb-viewer-status">正在载入 PDF…</div>
      <p v-if="error" class="wb-viewer-error">{{ error }}</p>
      <div v-if="pdf" class="wb-pdf-pages">
        <PdfPage v-for="number in total" :key="`${docToken}-${number}`" :pdf="pdf" :number="number" :scale="scale" :rotation="pageRotations[number] || 0" :search-results="searchResults" :search-index="searchIndex" :annotations="annotations" :ink-strokes="inkStrokes" :ink-version="inkVersion" @navigate="onNavigate" />
      </div>
    </div>
    <div v-if="thumbsOpen" class="wb-pdf-thumbs" :style="{ top: searchOpen ? '72px' : '37px' }">
      <header><span>页面缩略图</span><button type="button" class="wb-pdf-btn" title="关闭" @click="toggleThumbs"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="m6 6 12 12M18 6 6 18"/></svg></button></header>
      <div ref="thumbGrid" class="wb-pdf-thumb-grid">
        <button v-for="number in total" :key="number" type="button" class="wb-pdf-thumb" :class="{ active: number === page }" :data-page="number" :ref="el => setThumbRef(el, number)" @click="rememberView(); goToPage(number); thumbsOpen = false">
          <canvas></canvas><span>{{ number }}</span>
        </button>
      </div>
    </div>
    <div v-if="marksOpen" class="wb-pdf-marks" :style="{ top: searchOpen ? '72px' : '37px' }">
      <header>
        <span>书签与批注</span>
        <span class="wb-pdf-marks-actions">
          <button type="button" class="wb-pdf-marks-add" :disabled="markBusy || !filePath" @click="addBookmark">+ 书签</button>
          <button type="button" class="wb-pdf-btn" title="关闭" @click="toggleMarks"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="m6 6 12 12M18 6 6 18"/></svg></button>
        </span>
      </header>
      <div class="wb-pdf-marks-body">
        <p v-if="marksError" class="wb-pdf-marks-error">{{ marksError }}</p>
        <template v-if="bookmarks.length">
          <h5>书签 <small>{{ bookmarks.length }}</small></h5>
          <div v-for="mark in bookmarks" :key="mark.id" class="wb-pdf-mark-row">
            <div v-if="renamingMarkId === mark.id" class="wb-pdf-mark-rename">
              <input v-model="renameMarkDraft" maxlength="80" autofocus @keydown.enter.prevent="saveRenameMark(mark)" @keydown.escape="renamingMarkId = 0">
              <button type="button" @click="saveRenameMark(mark)">保存</button>
              <button type="button" class="is-cancel" @click="renamingMarkId = 0">取消</button>
            </div>
            <template v-else>
              <button type="button" class="wb-pdf-mark-main" @click="jumpToMark(mark)">
                <span class="wb-pdf-mark-text">{{ mark.text || `第 ${mark.page} 页` }}</span>
                <span class="wb-pdf-mark-time">{{ mark.text ? `第 ${mark.page} 页 · ` : '' }}{{ new Date(mark.created_at).toLocaleDateString('zh-CN') }}</span>
              </button>
              <button type="button" class="wb-pdf-mark-edit" title="重命名书签" @click="startRenameMark(mark)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 20h4l10-10-4-4L4 16Z"/><path d="m13.5 6.5 4 4"/></svg></button>
              <button type="button" class="wb-pdf-mark-del" title="删除书签" @click="removeMark(mark)">×</button>
            </template>
          </div>
        </template>
        <template v-if="annotations.length">
          <h5>批注 <small>{{ annotations.length }}</small></h5>
          <div v-for="mark in annotations" :key="mark.id" class="wb-pdf-mark-row">
            <button type="button" class="wb-pdf-mark-main" @click="jumpToMark(mark)">
              <i class="wb-pdf-mark-dot" :class="`is-${mark.color}`"></i>
              <span class="wb-pdf-mark-text">{{ markSnippet(mark) }}</span>
              <small v-if="mark.note && mark.text">{{ mark.text.replace(/\s+/g, ' ').slice(0, 70) }}</small>
            </button>
            <button type="button" class="wb-pdf-mark-del" title="删除批注" @click="removeMark(mark)">×</button>
          </div>
        </template>
      </div>
    </div>
    <div v-if="composer.visible" class="wb-pdf-composer-backdrop" @click.self="composer.visible = false">
      <div class="wb-pdf-composer" role="dialog" aria-label="添加批注">
        <header>添加批注</header>
        <p class="wb-pdf-composer-quote">{{ composer.text }}</p>
        <textarea v-model="composer.note" rows="4" placeholder="写下批注…" @keydown.meta.enter.prevent="saveComposer" @keydown.ctrl.enter.prevent="saveComposer"></textarea>
        <footer>
          <button type="button" class="wb-pdf-composer-cancel" @click="composer.visible = false">取消</button>
          <button type="button" class="wb-pdf-composer-save" :disabled="!composer.note.trim() || markBusy" @click="saveComposer">保存批注</button>
        </footer>
      </div>
    </div>
    <div v-if="menu.visible" class="bp-overview-menu wb-pdf-menu bp-cmenu" :style="{ left: `${menu.x}px`, top: `${menu.y}px` }" role="menu" @click.stop @contextmenu.prevent>
      <button type="button" class="bp-overview-menu-item" :class="{ 'is-disabled': !menu.hasSelection }" @click="runMenuAction('copy')">复制<span class="wb-pdf-menu-key">⌘C</span></button>
      <button type="button" class="bp-overview-menu-item" @click="runMenuAction('select-all')">全选当前页<span class="wb-pdf-menu-key">⌘A</span></button>
      <button v-if="menu.hasSelection" type="button" class="bp-overview-menu-item" @click="runMenuAction('quote-chat')">引用到 AI 对话</button>
      <div class="bp-overview-menu-divider"></div>
      <button type="button" class="bp-overview-menu-item" :class="{ 'is-disabled': !filePath }" @click="runMenuAction('add-bookmark')">添加书签到当前页</button>
      <div v-if="menu.hasSelection" class="wb-pdf-menu-colors">
        <span>添加高亮</span>
        <button v-for="color in ['yellow', 'green', 'blue', 'pink']" :key="color" type="button" class="wb-pdf-color" :class="`is-${color}`" :title="color === 'yellow' ? '黄色高亮' : color === 'green' ? '绿色高亮' : color === 'blue' ? '蓝色高亮' : '粉色高亮'" @click="runMenuAction(`highlight-${color}`)"></button>
      </div>
      <button type="button" class="bp-overview-menu-item" :class="{ 'is-disabled': !menu.hasSelection }" @click="runMenuAction('add-note')">添加批注…</button>
      <div class="bp-overview-menu-divider"></div>
      <button type="button" class="bp-overview-menu-item" :class="{ 'is-disabled': page <= 1 }" @click="runMenuAction('prev-page')">上一页</button>
      <button type="button" class="bp-overview-menu-item" :class="{ 'is-disabled': page >= total }" @click="runMenuAction('next-page')">下一页</button>
      <button type="button" class="bp-overview-menu-item" :class="{ 'is-disabled': page <= 1 }" @click="runMenuAction('first-page')">首页</button>
      <button type="button" class="bp-overview-menu-item" :class="{ 'is-disabled': page >= total }" @click="runMenuAction('last-page')">末页</button>
      <div class="bp-overview-menu-divider"></div>
      <button type="button" class="bp-overview-menu-item" @click="runMenuAction('rotate-cw')">顺时针旋转此页<span class="wb-pdf-menu-key">R</span></button>
      <button type="button" class="bp-overview-menu-item" @click="runMenuAction('rotate-ccw')">逆时针旋转此页</button>
      <button v-if="currentPageRotation" type="button" class="bp-overview-menu-item" @click="runMenuAction('rotate-reset')">重置此页旋转</button>
      <div class="bp-overview-menu-divider"></div>
      <button type="button" class="bp-overview-menu-item" @click="runMenuAction('zoom-in')">放大<span class="wb-pdf-menu-key">⌘+</span></button>
      <button type="button" class="bp-overview-menu-item" @click="runMenuAction('zoom-out')">缩小<span class="wb-pdf-menu-key">⌘-</span></button>
      <button type="button" class="bp-overview-menu-item" @click="runMenuAction('zoom-reset')">实际大小<span class="wb-pdf-menu-key">⌘0</span></button>
      <button type="button" class="bp-overview-menu-item" @click="runMenuAction('fit-width')">适应宽度</button>
      <div class="bp-overview-menu-divider"></div>
      <button type="button" class="bp-overview-menu-item" @click="runMenuAction('find')">在文档中查找<span class="wb-pdf-menu-key">⌘F</span></button>
      <button type="button" class="bp-overview-menu-item" @click="runMenuAction('thumbs')">页面缩略图</button>
    </div>
  </div>
</template>

<style scoped>
.wb-pdf { position: relative; display: flex; flex-direction: column; height: 100%; min-height: 0; overflow: hidden; background: #e9e9e4; }
.wb-pdf-toolbar { display: flex; align-items: center; gap: 4px; flex: none; height: 42px; padding: 5px 10px; border-bottom: 1px solid var(--bm-border-default); background: #fbfbfa; }
.wb-pdf-btn { display: grid; place-items: center; width: 26px; height: 26px; flex: none; padding: 0; border: 0; border-radius: 5px; background: transparent; color: var(--bm-text-secondary); }
.wb-pdf-btn svg { width: 13px; height: 13px; }
.wb-pdf-btn:hover:not(:disabled) { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.wb-pdf-btn:disabled { opacity: .35; }
.wb-pdf-pagebox { display: flex; align-items: center; gap: 5px; margin-left: 3px; color: var(--bm-text-secondary); font: 12px var(--bm-font-data); }
.wb-pdf-pagebox input { width: 46px; height: 24px; padding: 0 4px; border: 1px solid var(--bm-border-default); border-radius: 4px; background: var(--bm-bg-card); color: var(--bm-text-primary); text-align: center; font: 12px var(--bm-font-data); }
.wb-pdf-pagebox input::-webkit-inner-spin-button { display: none; }
.wb-pdf-spacer { flex: 1; }
.wb-pdf-zoom { min-width: 40px; color: var(--bm-text-secondary); font: 12px var(--bm-font-data); text-align: center; }
.wb-pdf-fit { height: 26px; padding: 0 8px; border: 1px solid transparent; border-radius: 4px; background: transparent; color: var(--bm-text-secondary); font-size: 12px; }
.wb-pdf-fit:hover { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.wb-pdf-fit.active { border-color: var(--bm-border-default); background: var(--bm-bg-card); color: var(--bm-text-primary); }
.wb-pdf-tool-divider { width: 1px; height: 15px; margin: 0 3px; background: var(--bm-border-default); }
.wb-pdf.is-drawing .wb-pdf-scroll { cursor: crosshair; }
.wb-pdf.is-drawing :deep(.wb-pdf-page) { cursor: crosshair; }
.wb-pdf.is-drawing :deep(.textLayer) { cursor: crosshair; user-select: none; -webkit-user-select: none; }
.wb-pdf.is-drawing :deep(.wb-pdf-link) { pointer-events: none; }
.wb-pdf-toolbar.annotate { gap: 3px; animation: inkModeIn .16s ease; }
@keyframes inkModeIn { from { opacity: 0; } to { opacity: 1; } }
@media (prefers-reduced-motion: reduce) { .wb-pdf-toolbar.annotate { animation: none; } }
.ink-toggle { display: inline-flex; align-items: center; gap: 4px; height: 26px; flex: none; padding: 0 9px 0 7px; border: 1px solid var(--bm-border-default); border-radius: 6px; background: var(--bm-bg-card); color: var(--bm-text-secondary); font-size: 12px; }
.ink-toggle svg { width: 13px; height: 13px; }
.ink-toggle:hover:not(:disabled) { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.ink-toggle:disabled { opacity: .45; }
.ink-chip { display: inline-flex; align-items: center; gap: 5px; height: 26px; flex: none; padding: 0 9px 0 7px; border-radius: 6px; background: color-mix(in srgb, var(--bm-accent-blue) 12%, transparent); color: var(--bm-accent-blue-hover); font-size: 12px; font-weight: 600; white-space: nowrap; }
.ink-chip svg { width: 13px; height: 13px; }
.ink-tools { display: flex; align-items: center; gap: 2px; }
.ink-swatches { display: flex; align-items: center; gap: 6px; }
.ink-swatch { width: 15px; height: 15px; flex: none; padding: 0; border: 1px solid rgba(0, 0, 0, .14); border-radius: 50%; }
.ink-swatch.is-active { outline: 2px solid var(--bm-primary); outline-offset: 1.5px; }
.ink-sizes { display: flex; align-items: center; gap: 1px; }
.ink-size { display: grid; place-items: center; width: 26px; height: 26px; flex: none; padding: 0; border: 0; border-radius: 5px; background: transparent; color: var(--bm-text-secondary); }
.ink-size i { display: block; border-radius: 50%; background: currentColor; }
.ink-size:hover:not(:disabled) { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.ink-size.is-active { background: color-mix(in srgb, var(--bm-accent-blue) 12%, transparent); color: var(--bm-accent-blue-hover); }
.ink-size[data-width="2"] i { width: 5px; height: 5px; }
.ink-size[data-width="4"] i { width: 8px; height: 8px; }
.ink-size[data-width="7"] i { width: 11px; height: 11px; }
.ink-size:disabled { opacity: .35; }
.ink-done { display: inline-flex; align-items: center; gap: 4px; height: 26px; flex: none; padding: 0 11px 0 8px; border: 0; border-radius: 6px; background: var(--bm-primary); color: #fff; font-size: 12px; font-weight: 550; }
.ink-done svg { width: 12px; height: 12px; }
.ink-done:hover { background: color-mix(in srgb, var(--bm-primary) 86%, #000); }
.wb-pdf-btn.active { background: color-mix(in srgb, var(--bm-accent-blue) 12%, transparent); color: var(--bm-accent-blue-hover); }
.wb-pdf-search { display: flex; align-items: center; gap: 5px; flex: none; min-height: 38px; padding: 5px 10px; border-bottom: 1px solid var(--bm-border-default); background: color-mix(in srgb, var(--bm-accent-blue) 5%, #fbfbfa); }
.wb-pdf-search > svg { width: 14px; height: 14px; flex: none; color: var(--bm-accent-blue-hover); }
.wb-pdf-search input { flex: 1; min-width: 0; height: 26px; padding: 0 8px; border: 1px solid var(--bm-border-default); border-radius: 4px; background: var(--bm-bg-card); color: var(--bm-text-primary); font-size: 12.5px; }
.wb-pdf-search-go { height: 26px; padding: 0 9px; border: 0; border-radius: 4px; background: var(--bm-primary); color: #fff; font-size: 11.5px; }
.wb-pdf-search-go:disabled { opacity: .5; }
.wb-pdf-search-count { color: var(--bm-text-muted); font: 11px var(--bm-font-data); white-space: nowrap; }
.wb-pdf-menu { min-width: 220px; }
.wb-pdf-menu .bp-overview-menu-item { justify-content: space-between; padding: 7px 10px; font-size: 13.5px; }
.wb-pdf-menu .bp-overview-menu-item.is-disabled { opacity: .4; pointer-events: none; }
.wb-pdf-menu-key { margin-left: auto; color: var(--bm-text-muted); font: 9px var(--bm-font-data); }
.wb-pdf-thumbs { position: absolute; right: 0; bottom: 0; z-index: 6; display: flex; flex-direction: column; width: 224px; border-left: 1px solid var(--bm-border-default); background: var(--bm-bg-card); box-shadow: -6px 0 18px rgba(55, 53, 47, .08); }
.wb-pdf-thumbs > header { display: flex; align-items: center; justify-content: space-between; gap: 6px; height: 32px; padding: 0 8px 0 10px; border-bottom: 1px solid var(--bm-border-subtle); color: var(--bm-text-secondary); font-size: 10px; font-weight: 650; }
.wb-pdf-thumb-grid { flex: 1; min-height: 0; overflow: auto; display: grid; grid-template-columns: 1fr 1fr; gap: 7px; padding: 8px; }
.wb-pdf-thumb { display: flex; flex-direction: column; align-items: center; gap: 3px; padding: 3px; border: 1px solid transparent; border-radius: 4px; background: transparent; color: var(--bm-text-muted); font: 8px var(--bm-font-data); }
.wb-pdf-thumb:hover { border-color: var(--bm-border-default); background: var(--bm-bg-hover); }
.wb-pdf-thumb.active { border-color: var(--bm-accent-blue); background: color-mix(in srgb, var(--bm-accent-blue) 8%, transparent); color: var(--bm-accent-blue-hover); }
.wb-pdf-thumb canvas { display: block; width: 100%; height: auto; background: #fff; box-shadow: 0 1px 3px rgba(0,0,0,.12); }
.wb-pdf-scroll { position: relative; flex: 1; min-height: 0; overflow: auto; padding: 14px 14px 28px; }
.wb-pdf-pages { display: flex; flex-direction: column; align-items: center; gap: 14px; }
.wb-viewer-status, .wb-viewer-error { padding: 18px; text-align: center; color: #69736a; font-size: 12px; }
.wb-viewer-error { color: #9a554b; }

.wb-pdf-menu-colors { display: flex; align-items: center; gap: 7px; padding: 5px 9px; color: var(--bm-text-secondary); font-size: 11px; white-space: nowrap; }
.wb-pdf-menu-colors > span { flex: 1 0 auto; margin-right: auto; }
.wb-pdf-menu-colors button.wb-pdf-color { display: block; flex: none; width: 16px; height: 16px; min-height: 0; padding: 0; border: 1px solid rgb(0 0 0 / .12); border-radius: 50%; }
.wb-pdf-menu .wb-pdf-menu-colors button.wb-pdf-color.is-yellow { background: #fde68a; }
.wb-pdf-menu .wb-pdf-menu-colors button.wb-pdf-color.is-green { background: #bbf7d0; }
.wb-pdf-menu .wb-pdf-menu-colors button.wb-pdf-color.is-blue { background: #bfdbfe; }
.wb-pdf-menu .wb-pdf-menu-colors button.wb-pdf-color.is-pink { background: #fbcfe8; }
.wb-pdf-marks { position: absolute; right: 0; bottom: 0; z-index: 7; display: flex; flex-direction: column; width: 272px; border-left: 1px solid var(--bm-border-default); background: var(--bm-bg-card); box-shadow: -6px 0 18px rgba(55, 53, 47, .08); }
.wb-pdf-marks > header { display: flex; align-items: center; justify-content: space-between; gap: 6px; height: 32px; padding: 0 6px 0 10px; border-bottom: 1px solid var(--bm-border-subtle); color: var(--bm-text-secondary); font-size: 10px; font-weight: 650; }
.wb-pdf-marks-actions { display: flex; align-items: center; gap: 3px; }
.wb-pdf-marks-add { height: 22px; padding: 0 7px; border: 1px solid var(--bm-border-default); border-radius: 5px; background: var(--bm-bg-card); color: var(--bm-text-secondary); font-size: 10px; }
.wb-pdf-marks-add:hover:not(:disabled) { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.wb-pdf-marks-add:disabled { opacity: .45; }
.wb-pdf-marks-body { flex: 1; min-height: 0; overflow: auto; padding: 4px 7px 12px; }
.wb-pdf-marks-body h5 { display: flex; align-items: center; gap: 5px; margin: 8px 3px 3px; color: var(--bm-text-muted); font-size: 9px; font-weight: 650; letter-spacing: .04em; }
.wb-pdf-marks-body h5 small { color: var(--bm-text-tertiary); font-weight: 500; }
.wb-pdf-marks-error { margin: 8px 4px; color: var(--bm-text-muted); font-size: 10px; line-height: 1.6; }
.wb-pdf-marks-error { color: var(--bm-accent-danger); }
.wb-pdf-mark-row { display: flex; align-items: flex-start; gap: 2px; border-radius: 5px; }
.wb-pdf-mark-row:hover { background: var(--bm-bg-hover); }
.wb-pdf-mark-main { display: flex; flex: 1; min-width: 0; flex-direction: column; align-items: flex-start; gap: 1px; padding: 5px 6px; border: 0; border-radius: 5px; background: transparent; color: var(--bm-text-primary); text-align: left; }
.wb-pdf-mark-page { font: 10px var(--bm-font-data); }
.wb-pdf-mark-time { color: var(--bm-text-muted); font-size: 9px; }
.wb-pdf-mark-text { display: block; width: 100%; overflow: hidden; font-size: 11px; line-height: 1.4; text-overflow: ellipsis; white-space: nowrap; }
.wb-pdf-mark-main small { display: block; width: 100%; overflow: hidden; color: var(--bm-text-muted); font-size: 9px; text-overflow: ellipsis; white-space: nowrap; }
.wb-pdf-mark-dot { width: 6px; height: 6px; flex: none; margin: 2px 0 1px; border-radius: 50%; }
.wb-pdf-mark-dot.is-yellow { background: #eab308; }
.wb-pdf-mark-dot.is-green { background: #22c55e; }
.wb-pdf-mark-dot.is-blue { background: #3b82f6; }
.wb-pdf-mark-dot.is-pink { background: #ec4899; }
.wb-pdf-mark-del, .wb-pdf-mark-edit { width: 22px; height: 24px; flex: none; margin-top: 2px; border: 0; border-radius: 4px; background: transparent; color: var(--bm-text-muted); font-size: 14px; line-height: 1; opacity: 0; }
.wb-pdf-mark-edit { display: grid; place-items: center; }
.wb-pdf-mark-edit svg { width: 11px; height: 11px; }
.wb-pdf-mark-row:hover .wb-pdf-mark-del, .wb-pdf-mark-row:hover .wb-pdf-mark-edit { opacity: 1; }
.wb-pdf-mark-del:hover { background: rgb(0 0 0 / .05); color: var(--bm-accent-danger); }
.wb-pdf-mark-edit:hover { background: rgb(0 0 0 / .05); color: var(--bm-text-primary); }
.wb-pdf-mark-rename { display: flex; flex: 1; min-width: 0; align-items: center; gap: 3px; padding: 4px 3px 4px 6px; }
.wb-pdf-mark-rename input { flex: 1; min-width: 0; height: 23px; padding: 0 6px; border: 1px solid var(--bm-border-default); border-radius: 4px; outline: none; background: var(--bm-bg-page); color: var(--bm-text-primary); font-size: 10.5px; }
.wb-pdf-mark-rename input:focus { border-color: var(--bm-accent-blue); }
.wb-pdf-mark-rename button { height: 23px; flex: none; padding: 0 5px; border: 0; border-radius: 4px; background: var(--bm-primary); color: #fff; font-size: 9.5px; }
.wb-pdf-mark-rename button.is-cancel { background: transparent; color: var(--bm-text-muted); }
.wb-pdf-composer-backdrop { position: fixed; inset: 0; z-index: 1500; display: grid; place-items: center; padding: 24px; background: rgb(20 22 26 / .22); backdrop-filter: blur(2px); }
.wb-pdf-composer { width: min(420px, 92vw); padding: 14px; border: 1px solid rgb(0 0 0 / .08); border-radius: 12px; background: var(--bm-bg-card); box-shadow: 0 22px 60px rgb(0 0 0 / .24); }
.wb-pdf-composer header { color: var(--bm-text-primary); font-size: 13px; font-weight: 650; }
.wb-pdf-composer-quote { max-height: 86px; margin: 8px 0; overflow: auto; padding: 7px 9px; border-left: 2px solid var(--bm-accent-blue); border-radius: 0 5px 5px 0; background: var(--bm-bg-page); color: var(--bm-text-secondary); font-size: 11px; line-height: 1.55; }
.wb-pdf-composer textarea { width: 100%; min-height: 84px; resize: vertical; padding: 8px 9px; border: 1px solid var(--bm-border-default); border-radius: 7px; outline: none; background: var(--bm-bg-page); color: var(--bm-text-primary); font: 12px/1.5 var(--bm-font-ui); }
.wb-pdf-composer textarea:focus { border-color: var(--bm-accent-blue); }
.wb-pdf-composer footer { display: flex; justify-content: flex-end; gap: 7px; margin-top: 10px; }
.wb-pdf-composer footer button { height: 28px; padding: 0 11px; border: 1px solid var(--bm-border-default); border-radius: 6px; background: var(--bm-bg-card); color: var(--bm-text-secondary); font-size: 11px; }
.wb-pdf-composer footer .wb-pdf-composer-save { border-color: transparent; background: var(--bm-primary); color: #fff; }
.wb-pdf-composer footer .wb-pdf-composer-save:disabled { opacity: .5; }
</style>
