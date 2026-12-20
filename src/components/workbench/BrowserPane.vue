<script setup>
import { nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import { setNativeWebviewRect } from '../../utils/native-webview.mjs'

const props = defineProps({
  projectId: { type: Number, required: true },
  file: { type: Object, required: true },
  paneKey: { type: String, default: 'main' },
  visible: { type: Boolean, default: true },
  paused: { type: Boolean, default: false }
})
const emit = defineEmits(['error'])
const host = ref(null)
let observer = null
let token = 0
let scheduled = false
const paneId = `web-${Date.now()}-${Math.random().toString(36).slice(2)}`

function hide() {
  token += 1
  setNativeWebviewRect(paneId, null)
  window.electronAPI?.browser?.hide({ projectId: props.projectId, key: props.file.key }).catch(() => {})
}

async function sync() {
  if (props.paused || !props.visible || !host.value) { hide(); return }
  const current = ++token
  await nextTick()
  if (current !== token || !props.visible || !host.value) return
  const rect = host.value.getBoundingClientRect()
  const offset = Math.min(rect.height, navbarOffset())
  const bounds = { x: rect.x, y: rect.y + offset, width: rect.width, height: Math.max(0, rect.height - offset) }
  if (bounds.width <= 0 || bounds.height <= 0) { hide(); return }
  try {
    await window.electronAPI.browser.show({ projectId: props.projectId, key: props.file.key, url: props.file.url, bounds, scope: props.paneKey === 'clone' ? 'clone' : 'main' })
    if (current === token) {
      emit('error', '')
      setNativeWebviewRect(paneId, { left: bounds.x, top: bounds.y, right: bounds.x + bounds.width, bottom: bounds.y + bounds.height })
    }
  } catch (failure) {
    if (current === token) emit('error', String(failure?.message || failure).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, ''))
  }
}

function schedule() {
  if (scheduled) return
  scheduled = true
  window.requestAnimationFrame(() => { scheduled = false; sync() })
}
function navbarOffset() {
  if (!document.body.classList.contains('bp-navbar-open')) return 0
  const value = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--bm-navbar-height'))
  return Number.isFinite(value) ? value : 45
}

watch(() => props.visible, visible => { if (visible) schedule(); else hide() })
watch(() => props.paused, paused => { if (paused) hide(); else schedule() })
onMounted(() => {
  observer = new ResizeObserver(schedule)
  observer.observe(host.value)
  window.addEventListener('resize', schedule)
  window.addEventListener('bp:navbar', schedule)
  document.addEventListener('scroll', schedule, true)
  schedule()
})
onActivated(schedule)
onDeactivated(hide)
onBeforeUnmount(() => {
  hide()
  observer?.disconnect()
  window.removeEventListener('resize', schedule)
  window.removeEventListener('bp:navbar', schedule)
  document.removeEventListener('scroll', schedule, true)
})
</script>

<template>
  <div ref="host" class="wb-browser-host" :data-web-tab="file.key" aria-label="网页内容"></div>
</template>

<style scoped>
.wb-browser-host { flex: 1; min-width: 0; min-height: 0; background: #fff; }
</style>
