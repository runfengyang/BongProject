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
async function open() {
  if (opened) return
  opened = true
  error.value = ''
  notice.value = ''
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
      <div class="pdf-darkline-body">
        <div ref="host" class="pdf-darkline-host" :aria-label="`Darkline PDF 编辑器：${name}`"></div>
        <div v-if="error" class="pdf-darkline-error" role="alert">
          <p>{{ error }}</p>
          <button type="button" class="bm-btn bm-btn-ghost" @click="requestClose">关闭</button>
        </div>
      </div>
      <footer class="pdf-darkline-foot">
        <span v-if="error" class="pdf-darkline-error-text">{{ error }}</span>
        <span v-else-if="notice" class="pdf-darkline-notice">{{ notice }}</span>
        <span v-else class="pdf-darkline-hint">在 Darkline 里按 ⌘S 保存时会询问覆盖原文件或另存为副本。</span>
        <button type="button" class="pdf-darkline-close" @click="requestClose">关闭</button>
      </footer>
    </div>
  </dialog>
</template>

<style scoped>
.pdf-darkline { position: fixed; inset: 0; width: 100vw; max-width: none; height: 100vh; max-height: none; margin: 0; padding: 0; border: 0; border-radius: 0; box-shadow: none; transform: none; animation: none; overflow: hidden; }
.pdf-darkline::before { display: none; }
.pdf-darkline::backdrop { background: transparent; }
.pdf-darkline-shell { display: flex; flex-direction: column; height: 100%; min-height: 0; background: var(--bm-bg-card); }
.pdf-darkline-body { position: relative; flex: 1; min-height: 0; background: #e9e9e4; }
.pdf-darkline-host { position: absolute; inset: 0; }
.pdf-darkline-error { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px; padding: 24px; background: var(--bm-bg-card); color: var(--bm-accent-danger); font-size: 12px; text-align: center; }
.pdf-darkline-error p { max-width: 520px; margin: 0; line-height: 1.6; }
.pdf-darkline-foot { display: flex; align-items: center; gap: 12px; flex: none; height: 28px; padding: 0 10px 0 12px; border-top: 1px solid var(--bm-border-subtle); background: #fbfbfa; color: var(--bm-text-muted); font-size: 10px; overflow: hidden; }
.pdf-darkline-foot > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pdf-darkline-close { margin-left: auto; flex: none; padding: 2px 8px; border: 1px solid var(--bm-border-default); border-radius: 5px; background: var(--bm-bg-card); color: var(--bm-text-secondary); font: inherit; font-size: 10.5px; cursor: pointer; }
.pdf-darkline-close:hover { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.pdf-darkline-notice { color: var(--bm-accent-teal); }
.pdf-darkline-error-text { color: var(--bm-accent-danger); }
.pdf-darkline-hint { color: var(--bm-text-muted); }
</style>
