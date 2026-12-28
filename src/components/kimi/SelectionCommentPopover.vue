<script setup>
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'

const HIGHLIGHT_NAME = 'bp-selection-comment'
const MAX_HEIGHT = 160

const props = defineProps({
  open: { type: Boolean, default: false },
  anchor: { type: Object, default: null },
  range: { type: Object, default: null }
})
const emit = defineEmits(['submit', 'cancel'])

const root = ref(null)
const input = ref(null)
const draft = ref('')
const position = ref({ left: 0, top: 0 })

function autoGrow() {
  const el = input.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${Math.min(Math.max(32, el.scrollHeight), MAX_HEIGHT)}px`
  el.style.overflowY = el.scrollHeight > MAX_HEIGHT ? 'auto' : 'hidden'
}

async function place() {
  await nextTick()
  const el = root.value
  const hit = props.anchor || (() => {
    if (!props.range) return null
    const rect = props.range.getBoundingClientRect?.()
    return rect && (rect.width || rect.height) ? { left: rect.left, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height } : null
  })()
  if (!el || !hit) return
  const width = el.offsetWidth || 280
  const height = el.offsetHeight || 92
  const margin = 12
  const gap = 8
  let left = hit.left + hit.width / 2 - width / 2
  left = Math.max(margin, Math.min(left, window.innerWidth - width - margin))
  let top = hit.bottom + gap
  if (top + height > window.innerHeight - margin) {
    const above = hit.top - gap - height
    top = above >= margin ? above : Math.max(margin, window.innerHeight - height - margin)
  }
  position.value = { left: Math.round(left), top: Math.round(top) }
}

function keepHighlight(range) {
  const highlights = window.CSS?.highlights
  if (!highlights || typeof window.Highlight !== 'function' || !range) return
  try {
    highlights.set(HIGHLIGHT_NAME, new window.Highlight(range.cloneRange()))
  } catch { /* 忽略不支持的区域 */ }
}

function clearHighlight() {
  try { window.CSS?.highlights?.delete(HIGHLIGHT_NAME) } catch { /* 忽略 */ }
}

function focusInput() {
  const el = input.value
  if (!el) return
  el.focus({ preventScroll: true })
  try { el.setSelectionRange(el.value.length, el.value.length) } catch { /* 忽略 */ }
}

function submit() {
  const value = draft.value.trim()
  if (!value) { input.value?.focus(); return }
  emit('submit', value)
}

function cancel() {
  emit('cancel')
}

function onInput() {
  autoGrow()
  place()
}

function onKeydown(event) {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'Enter' && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
    event.preventDefault()
    submit()
    return
  }
  if (event.key === 'Tab') {
    const buttons = Array.from(root.value?.querySelectorAll('.bp-selection-comment-actions button:not(:disabled)') || [])
    const items = [input.value, ...buttons].filter(Boolean)
    if (items.length < 2) return
    const current = items.indexOf(document.activeElement)
    const next = items[(current + (event.shiftKey ? -1 : 1) + items.length) % items.length]
    event.preventDefault()
    next?.focus()
  }
}

function onWindowKeydown(event) {
  if (event.key !== 'Escape' || event.isComposing) return
  event.preventDefault()
  event.stopPropagation()
  cancel()
}

function onDocMousedown(event) {
  if (!props.open) return
  const el = root.value
  if (el && event.target instanceof Node && el.contains(event.target)) return
  cancel()
}

function onWindowResize() {
  if (props.open) place()
}

watch(() => props.open, async open => {
  if (!open) {
    document.removeEventListener('mousedown', onDocMousedown, true)
    window.removeEventListener('resize', onWindowResize)
    window.removeEventListener('keydown', onWindowKeydown, true)
    clearHighlight()
    draft.value = ''
    return
  }
  draft.value = ''
  keepHighlight(props.range)
  document.addEventListener('mousedown', onDocMousedown, true)
  window.addEventListener('resize', onWindowResize)
  window.addEventListener('keydown', onWindowKeydown, true)
  await place()
  autoGrow()
  focusInput()
}, { immediate: true })

watch(() => props.anchor, () => { if (props.open) place() })

onBeforeUnmount(() => {
  document.removeEventListener('mousedown', onDocMousedown, true)
  window.removeEventListener('resize', onWindowResize)
  window.removeEventListener('keydown', onWindowKeydown, true)
  clearHighlight()
})
</script>

<template>
  <div v-if="open" ref="root" class="bp-selection-comment" :style="{ left: `${position.left}px`, top: `${position.top}px` }" role="dialog" aria-label="添加评论" @mousedown.stop @contextmenu.prevent>
    <div class="bp-selection-comment-form">
      <textarea
        ref="input"
        v-model="draft"
        class="bp-selection-comment-input"
        rows="1"
        placeholder="写一句评论…"
        aria-label="评论内容"
        @input="onInput"
        @keydown="onKeydown"
      ></textarea>
      <div class="bp-selection-comment-actions">
        <button type="button" class="bp-selection-comment-btn is-cancel" @click="cancel">取消</button>
        <button type="button" class="bp-selection-comment-btn is-add" :disabled="!draft.trim()" @click="submit">
          添加到对话
          <span class="bp-selection-comment-cap" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 6v6.5a3.5 3.5 0 0 1-3.5 3.5H6"/><path d="m9.5 12.5-3.5 3.5 3.5 3.5"/></svg>
          </span>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.bp-selection-comment { position: fixed; z-index: 90; width: min(280px, calc(100vw - 24px)); padding: 4px; border: 1px solid var(--edge, rgba(23, 24, 26, 0.08)); border-radius: 14px; background: var(--bg, #fff); color: var(--ink, #17181a); box-shadow: 0 14px 36px -10px rgba(23, 24, 26, 0.18), 0 2px 6px rgba(23, 24, 26, 0.05); font-family: var(--font-ui, 'Inter', -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'PingFang SC', 'Hiragino Sans GB', 'Helvetica Neue', Arial, sans-serif); animation: bpCommentPopIn 180ms var(--ease-settle, cubic-bezier(0.22, 1, 0.36, 1)) both; }
.bp-selection-comment-form { display: flex; flex-direction: column; gap: 8px; }
.bp-selection-comment-input { display: block; box-sizing: border-box; width: 100%; min-height: 32px; max-height: 160px; margin: 0; padding: 6px 8px; border: 1px solid rgba(23, 24, 26, 0.22); border-radius: 6px; background: #fff; box-shadow: 0 1px 2px rgba(16, 24, 40, 0.04); color: var(--ink, #17181a); font-family: inherit; font-size: 13px; font-weight: 400; line-height: 1.5; resize: none; outline: none; overflow-y: hidden; transition: border-color 140ms ease, box-shadow 140ms ease; }
.bp-selection-comment-input::placeholder { color: var(--ink-5, #85847e); }
.bp-selection-comment-input:focus { border-color: rgba(23, 24, 26, 0.36); box-shadow: 0 1px 2px rgba(16, 24, 40, 0.04); }
.bp-selection-comment-actions { display: flex; justify-content: flex-end; gap: 8px; }
.bp-selection-comment-btn { display: inline-flex; align-items: center; justify-content: center; gap: 4px; height: 32px; padding: 0 12px; border: 0; border-radius: 10px; font-family: inherit; font-size: 13px; font-weight: 500; line-height: 1; white-space: nowrap; cursor: pointer; transition: background 140ms ease, color 140ms ease, transform 120ms ease; }
.bp-selection-comment-btn:active { transform: scale(0.97); }
.bp-selection-comment-btn:focus-visible { outline: 2px solid color-mix(in srgb, var(--ink, #17181a) 24%, transparent); outline-offset: 1px; }
.bp-selection-comment-btn.is-cancel { background: var(--surface-2, #f1f1f0); color: var(--ink-2, #3c3b37); }
.bp-selection-comment-btn.is-cancel:hover { background: var(--surface-3, #ecebe7); color: var(--ink, #17181a); }
.bp-selection-comment-btn.is-add { background: var(--bm-primary, #3c3b37); color: #fff; }
.bp-selection-comment-btn.is-add:hover:not(:disabled) { background: var(--bm-primary-hover, #2d2d2d); }
.bp-selection-comment-btn.is-add:disabled { background: var(--surface-2, #f1f1f0); color: var(--ink-5, #85847e); cursor: default; }
.bp-selection-comment-cap { display: inline-flex; align-items: center; justify-content: center; min-width: 20px; height: 18px; margin-left: 2px; padding: 0 3px; border-radius: 4px; background: rgba(255, 255, 255, 0.16); }
.bp-selection-comment-btn.is-add:disabled .bp-selection-comment-cap { background: transparent; }
.bp-selection-comment-cap svg { display: block; width: 12px; height: 12px; }
@keyframes bpCommentPopIn { from { opacity: 0; transform: translateY(-4px) scale(0.97); } to { opacity: 1; transform: translateY(0) scale(1); } }
</style>

<style>
::highlight(bp-selection-comment) { background-color: Highlight; color: HighlightText; }
</style>
