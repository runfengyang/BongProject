<script setup>
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import * as pdfjsLib from 'pdfjs-dist'
import { layerRotationTransform, normalizeRotation, rotateRect } from '../../utils/pdf-rotation.mjs'
import { paintInkStroke } from '../../utils/pdf-ink.mjs'

const NativeFontFace = window.FontFace
if (NativeFontFace && !window.__bongPdfFontPatch) {
  window.__bongPdfFontPatch = true
  const cjk = /simsun|songti|song|ming|kai|fangsong|yahei|heiti|pingfang|hiragino|noto\s*(sans\s*)?(cjk|sc)|source\s*han|arial\s*unicode|stsong|stheiti/i
  window.FontFace = class extends NativeFontFace {
    constructor(family, source, descriptors) {
      let next = source
      if (typeof source === 'string' && !source.includes('url(') && cjk.test(source)) {
        next = 'local("Songti SC"), local("PingFang SC"), local("Hiragino Sans GB"), local("Arial Unicode MS")'
      }
      super(family, next, descriptors)
    }
  }
}

const props = defineProps({
  pdf: { type: Object, required: true },
  number: { type: Number, required: true },
  scale: { type: Number, required: true },
  searchResults: { type: Array, default: () => [] },
  searchIndex: { type: Number, default: -1 },
  annotations: { type: Array, default: () => [] },
  rotation: { type: Number, default: 0 },
  inkStrokes: { type: Array, default: () => [] },
  inkVersion: { type: Number, default: 0 }
})
const emit = defineEmits(['navigate', 'ready'])
const pageHits = computed(() => props.searchResults.filter(hit => hit.page === props.number))
const pageAnnotations = computed(() => props.annotations.flatMap(mark =>
  (mark.rects || []).filter(rect => rect.page === props.number).map(rect => ({ mark, rect }))
))

const visibilityCallbacks = new WeakMap()
let sharedObserver = null
function observeVisibility(element, callback) {
  if (!sharedObserver) {
    sharedObserver = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const handler = visibilityCallbacks.get(entry.target)
        if (handler) handler(entry.isIntersecting)
      }
    }, { rootMargin: '1200px 0px' })
  }
  visibilityCallbacks.set(element, callback)
  sharedObserver.observe(element)
}
function unobserveVisibility(element) {
  visibilityCallbacks.delete(element)
  sharedObserver?.unobserve(element)
}

const wrapper = ref(null)
const canvas = ref(null)
const inkCanvas = ref(null)
const textLayerEl = ref(null)
const linkLayerEl = ref(null)
const base = ref({ width: 612, height: 792 })
const rawBase = ref({ width: 612, height: 792 })
const pageProxy = shallowRef(null)
const viewport = shallowRef(null)
const visible = ref(false)
const ready = ref(false)
const renderedScale = ref(0)
const renderedRotation = ref(0)
let renderTask = null
let textLayerTask = null
let token = 0
let chain = Promise.resolve()

const extraRotation = computed(() => normalizeRotation(props.rotation))
const totalRotation = computed(() => normalizeRotation((pageProxy.value?.rotate || 0) + extraRotation.value))
const pageStyle = computed(() => {
  const swapped = extraRotation.value % 180 !== 0
  const width = swapped ? base.value.height : base.value.width
  const height = swapped ? base.value.width : base.value.height
  return {
    width: `${Math.round(width * props.scale)}px`,
    height: `${Math.round(height * props.scale)}px`,
    '--scale-factor': String(props.scale)
  }
})
function hitStyle(hit) {
  const box = rotateRect(
    { x: hit.domX, y: hit.domY, w: hit.domWidth, h: hit.domHeight },
    totalRotation.value,
    hit.rawWidth || rawBase.value.width,
    hit.rawHeight || rawBase.value.height
  )
  return {
    left: `${box.x * props.scale}px`,
    top: `${box.y * props.scale}px`,
    width: `${Math.max(1, box.w * props.scale)}px`,
    height: `${Math.max(1, box.h * props.scale)}px`
  }
}
function annStyle(rect) {
  const box = rotateRect(rect, extraRotation.value, base.value.width, base.value.height)
  return {
    left: `${box.x * props.scale}px`,
    top: `${box.y * props.scale}px`,
    width: `${Math.max(1, box.w * props.scale)}px`,
    height: `${Math.max(1, box.h * props.scale)}px`
  }
}
function drawInk() {
  const target = inkCanvas.value
  const element = wrapper.value
  if (!target || !element) return
  const strokes = (props.inkStrokes || []).filter(stroke => stroke.page === props.number)
  if (!strokes.length) {
    if (target.width) { target.width = 0; target.height = 0 }
    return
  }
  const width = element.clientWidth
  const height = element.clientHeight
  if (!width || !height) return
  const dpr = window.devicePixelRatio || 1
  const pixelWidth = Math.round(width * dpr)
  const pixelHeight = Math.round(height * dpr)
  if (target.width !== pixelWidth || target.height !== pixelHeight) {
    target.width = pixelWidth
    target.height = pixelHeight
  }
  const context = target.getContext('2d')
  context.setTransform(dpr, 0, 0, dpr, 0, 0)
  context.clearRect(0, 0, width, height)
  const rotation = normalizeRotation(props.rotation)
  const boxWidth = base.value.width
  const boxHeight = base.value.height
  const scale = props.scale
  context.save()
  if (rotation === 90) {
    context.translate(boxHeight * scale, 0)
    context.rotate(Math.PI / 2)
  } else if (rotation === 180) {
    context.translate(boxWidth * scale, boxHeight * scale)
    context.rotate(Math.PI)
  } else if (rotation === 270) {
    context.translate(0, boxWidth * scale)
    context.rotate(-Math.PI / 2)
  }
  context.scale(scale, scale)
  for (const stroke of strokes) paintInkStroke(context, stroke)
  context.restore()
}

function queueRender() {
  chain = chain.then(() => renderPage()).catch(() => { /* 单页渲染失败不阻塞后续页面 */ })
}

function releasePage() {
  token += 1
  ready.value = false
  renderedScale.value = 0
  renderedRotation.value = 0
  pageProxy.value = null
  viewport.value = null
  try { renderTask?.cancel() } catch { /* 渲染已结束 */ }
  try { textLayerTask?.cancel() } catch { /* 文本层已结束 */ }
  if (canvas.value) {
    canvas.value.width = 1
    canvas.value.height = 1
    canvas.value.style.width = ''
    canvas.value.style.height = ''
  }
  if (textLayerEl.value) {
    textLayerEl.value.innerHTML = ''
    textLayerEl.value.style.transform = ''
  }
  if (linkLayerEl.value) linkLayerEl.value.innerHTML = ''
}

async function renderPage() {
  if (!visible.value || !canvas.value) return
  const targetScale = props.scale
  const targetRotation = extraRotation.value
  if (ready.value && renderedScale.value === targetScale && renderedRotation.value === targetRotation) return
  const current = ++token
  try { renderTask?.cancel() } catch { /* 上一次渲染已结束 */ }
  try { textLayerTask?.cancel() } catch { /* 上一次文本层已结束 */ }
  try {
    const page = await props.pdf.getPage(props.number)
    if (current !== token) return
    const unit = page.getViewport({ scale: 1 })
    base.value = { width: unit.width, height: unit.height }
    const rawUnit = page.getViewport({ scale: 1, rotation: 0 })
    rawBase.value = { width: rawUnit.width, height: rawUnit.height }
    const rotation = normalizeRotation((page.rotate || 0) + targetRotation)
    const pageViewport = page.getViewport({ scale: targetScale, rotation })
    const textViewport = page.getViewport({ scale: targetScale, rotation: 0 })
    pageProxy.value = page
    viewport.value = pageViewport
    const dpr = window.devicePixelRatio || 1
    const staging = document.createElement('canvas')
    staging.width = Math.max(1, Math.floor(pageViewport.width * dpr))
    staging.height = Math.max(1, Math.floor(pageViewport.height * dpr))
    const context = staging.getContext('2d', { alpha: false })
    context.fillStyle = '#fff'
    context.fillRect(0, 0, staging.width, staging.height)
    renderTask = page.render({
      canvasContext: context,
      viewport: pageViewport,
      transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null
    })
    await renderTask.promise
    if (current !== token) return
    canvas.value.width = staging.width
    canvas.value.height = staging.height
    canvas.value.style.width = `${pageViewport.width}px`
    canvas.value.style.height = `${pageViewport.height}px`
    canvas.value.getContext('2d', { alpha: false }).drawImage(staging, 0, 0)
    if (textLayerEl.value) {
      textLayerEl.value.innerHTML = ''
      textLayerEl.value.style.setProperty('--scale-factor', String(targetScale))
      textLayerEl.value.style.transform = layerRotationTransform(rotation)
      textLayerTask = pdfjsLib.renderTextLayer({
        textContentSource: page.streamTextContent(),
        container: textLayerEl.value,
        viewport: textViewport,
        textDivs: []
      })
      await textLayerTask.promise
      if (current !== token) return
      const endOfContent = document.createElement('div')
      endOfContent.className = 'endOfContent'
      textLayerEl.value.append(endOfContent)
    }
    await renderLinks(page, pageViewport, current)
    if (current !== token) return
    renderedScale.value = targetScale
    renderedRotation.value = targetRotation
    ready.value = true
    emit('ready', { page, viewport: pageViewport, number: props.number })
  } catch (failure) {
    if (failure?.name !== 'RenderingCancelledException') ready.value = false
  }
}

function startTextSelection(event) {
  const layer = textLayerEl.value
  const endOfContent = layer?.querySelector('.endOfContent')
  if (!layer || !endOfContent) return
  let adjustTop = event.target !== layer
  adjustTop &&= window.getComputedStyle(endOfContent).getPropertyValue('-moz-user-select') !== 'none'
  if (adjustTop) {
    const bounds = layer.getBoundingClientRect()
    const ratio = Math.max(0, (event.clientY - bounds.top) / bounds.height)
    endOfContent.style.top = `${(ratio * 100).toFixed(2)}%`
  }
  endOfContent.classList.add('active')
}

function endTextSelection() {
  const endOfContent = textLayerEl.value?.querySelector('.endOfContent')
  if (!endOfContent) return
  endOfContent.style.top = ''
  endOfContent.classList.remove('active')
}

function openExternal(url) {
  if (typeof url !== 'string') return
  window.electronAPI?.openExternalUrl?.(url).catch(() => { /* 外部链接失败不打断阅读 */ })
}

async function renderLinks(page, viewport, current) {
  const layer = linkLayerEl.value
  if (!layer) return
  layer.innerHTML = ''
  let annotations = []
  try {
    annotations = await page.getAnnotations({ intent: 'display' })
  } catch { return }
  if (current !== token) return
  const fragment = document.createDocumentFragment()
  for (const annot of annotations) {
    if (annot.subtype !== 'Link' || !Array.isArray(annot.rect)) continue
    const [x1, y1, x2, y2] = viewport.convertToViewportRectangle(annot.rect)
    const left = Math.min(x1, x2)
    const top = Math.min(y1, y2)
    const width = Math.abs(x2 - x1)
    const height = Math.abs(y2 - y1)
    if (width < 1 || height < 1) continue
    const url = annot.url || annot.unsafeUrl
    if (!url && !annot.dest) continue
    const link = document.createElement('a')
    link.className = 'wb-pdf-link'
    link.style.left = `${left}px`
    link.style.top = `${top}px`
    link.style.width = `${width}px`
    link.style.height = `${height}px`
    if (url) {
      link.href = url
      link.title = url
      link.addEventListener('click', event => { event.preventDefault(); openExternal(url) })
    } else {
      link.href = '#'
      link.title = '跳转到文档内位置'
      link.addEventListener('click', event => {
        event.preventDefault()
        emit('navigate', annot.dest)
      })
    }
    fragment.appendChild(link)
  }
  layer.appendChild(fragment)
}

watch(() => props.scale, queueRender)
watch(() => props.rotation, queueRender)
watch(() => [props.inkVersion, props.scale, props.rotation, props.number], drawInk, { flush: 'post' })
watch(base, drawInk, { flush: 'post' })
watch(() => props.pdf, () => {
  ready.value = false
  renderedScale.value = 0
  renderedRotation.value = 0
  pageProxy.value = null
  viewport.value = null
  if (textLayerEl.value) {
    textLayerEl.value.innerHTML = ''
    textLayerEl.value.style.transform = ''
  }
  if (linkLayerEl.value) linkLayerEl.value.innerHTML = ''
  queueRender()
})
onMounted(() => {
  document.addEventListener('mouseup', endTextSelection)
  drawInk()
  if (!wrapper.value) return
  observeVisibility(wrapper.value, isVisible => {
    visible.value = isVisible
    if (isVisible) queueRender()
    else releasePage()
  })
})
onBeforeUnmount(() => {
  token += 1
  document.removeEventListener('mouseup', endTextSelection)
  if (wrapper.value) unobserveVisibility(wrapper.value)
  try { renderTask?.cancel() } catch { /* ignore */ }
  try { textLayerTask?.cancel() } catch { /* ignore */ }
})
</script>

<template>
  <div ref="wrapper" class="wb-pdf-page" :data-page="number" :style="pageStyle">
    <div v-if="!ready" class="wb-pdf-page-placeholder">{{ number }}</div>
    <canvas ref="canvas" class="wb-pdf-canvas"></canvas>
    <div v-if="pageHits.length" class="wb-pdf-hits">
      <span v-for="hit in pageHits" :key="hit.index" class="wb-pdf-hit" :class="{ active: hit.index === searchIndex }" :style="hitStyle(hit)"></span>
    </div>
    <div v-if="pageAnnotations.length" class="wb-pdf-ann-layer">
      <span v-for="(entry, index) in pageAnnotations" :key="`${entry.mark.id}-${index}`" class="wb-pdf-ann" :class="`is-${entry.mark.color}`" :style="annStyle(entry.rect)" :title="entry.mark.note || entry.mark.text"></span>
    </div>
    <div ref="textLayerEl" class="textLayer" @mousedown="startTextSelection" @mouseup="endTextSelection"></div>
    <div ref="linkLayerEl" class="wb-pdf-link-layer"></div>
    <div class="wb-pdf-overlay"><slot name="overlay" :page="pageProxy" :viewport="viewport" :number="number" /></div>
    <canvas ref="inkCanvas" class="wb-pdf-ink" aria-hidden="true"></canvas>
  </div>
</template>

<style scoped>
.wb-pdf-page { position: relative; flex: none; overflow: hidden; background: #fff; box-shadow: 0 2px 9px rgba(45, 48, 42, .12); }
.wb-pdf-page-placeholder { position: absolute; inset: 0; display: grid; place-items: center; color: var(--bm-text-tertiary); font: 10px var(--bm-font-data); background: #fbfbfa; }
.wb-pdf-canvas { position: relative; z-index: 1; display: block; width: 100%; height: 100%; }
.wb-pdf-hits { position: absolute; inset: 0; z-index: 2; pointer-events: none; }
.wb-pdf-hit { position: absolute; border-radius: 1.5px; background: rgba(251, 146, 60, .32); }
.wb-pdf-hit.active { background: rgba(251, 146, 60, .55); outline: 1.5px solid rgba(234, 88, 12, .85); }
.wb-pdf-ann-layer { position: absolute; inset: 0; z-index: 2; pointer-events: none; }
.wb-pdf-ann { position: absolute; border-radius: 1.5px; }
.wb-pdf-ann.is-yellow { background: rgba(254, 224, 71, .45); }
.wb-pdf-ann.is-green { background: rgba(134, 239, 172, .45); }
.wb-pdf-ann.is-blue { background: rgba(147, 197, 253, .45); }
.wb-pdf-ann.is-pink { background: rgba(249, 168, 212, .45); }
.textLayer { position: absolute; inset: 0; z-index: 3; overflow: hidden; line-height: 1; text-align: initial; text-size-adjust: none; forced-color-adjust: none; transform-origin: 0 0; caret-color: CanvasText; user-select: text; -webkit-user-select: text; }
.textLayer :deep(span), .textLayer :deep(br) { position: absolute; color: transparent; white-space: pre; cursor: text; user-select: text; -webkit-user-select: text; transform-origin: 0% 0%; }
.textLayer :deep(span.markedContent) { top: 0; height: 0; }
.textLayer :deep(.endOfContent) { display: block; position: absolute; inset: 100% 0 0; z-index: -1; cursor: default; user-select: none; -webkit-user-select: none; }
.textLayer :deep(.endOfContent.active) { top: 0; }
.textLayer :deep(span)::selection { color: transparent; background: transparent; }
.textLayer :deep(br)::selection, .textLayer :deep(span.markedContent)::selection { background: transparent; }
.wb-pdf-link-layer { position: absolute; inset: 0; z-index: 4; pointer-events: none; }
.wb-pdf-link-layer :deep(.wb-pdf-link) { position: absolute; display: block; pointer-events: auto; border-radius: 2px; cursor: pointer; }
.wb-pdf-link-layer :deep(.wb-pdf-link:hover) { background: rgba(46, 170, 220, .12); outline: 1px solid rgba(46, 170, 220, .35); }
.wb-pdf-overlay { position: absolute; inset: 0; z-index: 5; pointer-events: none; }
.wb-pdf-ink { position: absolute; inset: 0; z-index: 5; display: block; width: 100%; height: 100%; pointer-events: none; }

</style>
