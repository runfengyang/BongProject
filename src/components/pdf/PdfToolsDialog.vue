<script setup>
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'

const props = defineProps({
  projectId: { type: Number, required: true },
  fileRef: { type: Object, required: true },
  name: { type: String, default: 'PDF' }
})
const emit = defineEmits(['saved', 'closed'])
const api = window.electronAPI
const dialog = ref(null)
const host = ref(null)
const notice = ref('')
const error = ref('')
let opened = false
let unsubscribeSaved = null
let unsubscribeClosed = null
let observer = null
let raf = 0

function cleanError(failure) {
  return String(failure?.message || failure).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
}
function plainRef(ref) {
  const value = { type: ref?.type }
  if (Number.isFinite(Number(ref?.assetId))) value.assetId = Number(ref.assetId)
  if (Number.isFinite(Number(ref?.itemId))) value.itemId = Number(ref.itemId)
  if (Number.isFinite(Number(ref?.attachmentId))) value.attachmentId = Number(ref.attachmentId)
  return value
}
function bounds() {
  const rect = host.value.getBoundingClientRect()
  return { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) }
}
async function syncBounds() {
  if (!opened || !host.value) return
  try { await api.darklineWeb.setBounds(bounds()) } catch { /* 视图已关闭时忽略 */ }
}
function scheduleBounds() {
  if (raf) return
  raf = window.requestAnimationFrame(() => { raf = 0; syncBounds() })
}
function finishClosed() {
  if (!opened && !dialog.value?.open) return
  opened = false
  try { if (dialog.value?.open) dialog.value.close() } catch { /* 已关闭 */ }
  emit('closed')
}
function onKeydown(event) {
  if (event.key !== 'Escape' || event.defaultPrevented || !opened) return
  event.preventDefault()
  requestClose()
}
async function open() {
  if (opened) return
  opened = true
  error.value = ''
  notice.value = ''
  document.addEventListener('keydown', onKeydown, true)
  dialog.value?.showModal()
  await nextTick()
  try {
    await api.darklineWeb.open(props.projectId, plainRef(props.fileRef), bounds())
  } catch (failure) {
    error.value = cleanError(failure)
    opened = false
  }
  if (!opened) return
  observer = new ResizeObserver(scheduleBounds)
  if (host.value) observer.observe(host.value)
  window.addEventListener('resize', scheduleBounds)
}
async function requestClose() {
  if (!opened) {
    dialog.value?.close()
    return
  }
  try {
    const result = await api.darklineWeb.close()
    if (result && result.closed === false) return
  } catch { /* 服务端已关闭 */ }
  finishClosed()
}
function cleanup() {
  observer?.disconnect()
  observer = null
  document.removeEventListener('keydown', onKeydown, true)
  window.removeEventListener('resize', scheduleBounds)
  if (raf) { cancelAnimationFrame(raf); raf = 0 }
  if (opened) {
    opened = false
    api.darklineWeb.close().catch(() => {})
  }
}
onMounted(() => {
  unsubscribeSaved = api.darklineWeb.onSaved(payload => {
    if (!payload || payload.projectId !== props.projectId) return
    notice.value = payload.replaced ? `已保存到 ${payload.path}` : `PDF 副本已保存到 ${payload.path}`
    emit('saved', payload)
  })
  unsubscribeClosed = api.darklineWeb.onClosed(() => finishClosed())
})
onBeforeUnmount(() => {
  unsubscribeSaved?.()
  unsubscribeSaved = null
  unsubscribeClosed?.()
  unsubscribeClosed = null
  cleanup()
})
defineExpose({ open, close: requestClose })
</script>

<template>
  <dialog ref="dialog" class="bm-modal bp-dialog pdf-darkline" aria-labelledby="pdf-darkline-title" @cancel.prevent="requestClose" @close="cleanup">
    <div class="pdf-darkline-shell">
      <header class="pdf-darkline-head">
        <div class="pdf-darkline-title">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 3.5h7l4.5 4.5v11a1.5 1.5 0 0 1-1.5 1.5H7A1.5 1.5 0 0 1 5.5 19V5A1.5 1.5 0 0 1 7 3.5Z"/><path d="M14 3.5V8h4.5"/></svg>
          <h2 id="pdf-darkline-title" :title="name">{{ name }}</h2>
        </div>
        <button type="button" class="pdf-darkline-close" title="关闭 (Esc)" aria-label="关闭 PDF 编辑器" @click="requestClose">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>
        </button>
      </header>
      <div class="pdf-darkline-body">
        <div ref="host" class="pdf-darkline-host" :aria-label="`Darkline PDF 编辑器：${name}`"></div>
        <div v-if="error" class="pdf-darkline-error" role="alert">
          <p>{{ error }}</p>
          <button type="button" class="bm-btn bm-btn-ghost" @click="requestClose">关闭</button>
        </div>
      </div>
      <footer v-if="error || notice" class="pdf-darkline-foot">
        <span v-if="error" class="pdf-darkline-error-text">{{ error }}</span>
        <span v-else class="pdf-darkline-notice">{{ notice }}</span>
      </footer>
    </div>
  </dialog>
</template>

<style scoped>
.pdf-darkline { width: min(1240px, calc(100vw - 72px)); max-width: none; height: min(840px, calc(100vh - 72px)); max-height: calc(100vh - 72px); margin: auto; padding: 0; border: 1px solid var(--bm-border-default); border-radius: 12px; overflow: hidden; box-shadow: 0 24px 70px rgba(20, 20, 18, .26), 0 2px 8px rgba(20, 20, 18, .08); }
.pdf-darkline::before { display: none; }
.pdf-darkline-shell { display: flex; flex-direction: column; height: 100%; min-height: 0; background: var(--bm-bg-card); }
.pdf-darkline-head { flex: none; display: flex; align-items: center; justify-content: space-between; gap: 10px; height: 38px; padding: 0 8px 0 12px; border-bottom: 1px solid var(--bm-border-subtle); background: #fbfbfa; }
.pdf-darkline-title { display: flex; align-items: center; gap: 7px; min-width: 0; color: var(--bm-text-secondary); }
.pdf-darkline-title svg { width: 15px; height: 15px; flex: none; color: var(--bm-text-muted); }
.pdf-darkline-title h2 { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--bm-font-ui); font-size: 12.5px; font-weight: 600; color: var(--bm-text-primary); letter-spacing: -.005em; }
.pdf-darkline-close { display: grid; place-items: center; flex: none; width: 26px; height: 26px; padding: 0; border: 0; border-radius: 50%; background: transparent; color: var(--bm-text-muted); cursor: pointer; transition: background 120ms ease, color 120ms ease; }
.pdf-darkline-close:hover { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.pdf-darkline-close:focus-visible { outline: 2px solid var(--bm-accent-blue); outline-offset: 1px; }
.pdf-darkline-close svg { width: 14px; height: 14px; }
.pdf-darkline-body { position: relative; flex: 1; min-height: 0; background: #e9e9e4; }
.pdf-darkline-host { position: absolute; inset: 0; }
.pdf-darkline-error { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px; padding: 24px; background: var(--bm-bg-card); color: var(--bm-accent-danger); font-size: 12px; text-align: center; }
.pdf-darkline-error p { max-width: 520px; margin: 0; line-height: 1.6; }
.pdf-darkline-foot { display: flex; align-items: center; gap: 12px; flex: none; height: 26px; padding: 0 12px; border-top: 1px solid var(--bm-border-subtle); background: #fbfbfa; color: var(--bm-text-muted); font-size: 10px; overflow: hidden; }
.pdf-darkline-foot > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pdf-darkline-notice { color: var(--bm-accent-teal); }
.pdf-darkline-error-text { color: var(--bm-accent-danger); }
</style>
