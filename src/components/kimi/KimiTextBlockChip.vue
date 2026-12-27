<script setup>
import { computed, nextTick, onBeforeUnmount, reactive, ref } from 'vue'
import { blockExcerpt, blockStats, formatCharCount } from '../../utils/paste-block.mjs'

const props = defineProps({
  block: { type: Object, required: true }
})
const emit = defineEmits(['open', 'remove'])

const chip = ref(null)
const tip = ref(null)
const visible = ref(false)
const pos = reactive({ left: '0px', top: '0px', placement: 'top', arrow: '24px' })
let listening = false
let hideTimer = null

const stats = computed(() => blockStats(props.block?.content))
const excerpt = computed(() => blockExcerpt(props.block?.content, 22))
const tipTitle = computed(() => blockExcerpt(props.block?.content, 34))
const charLabel = computed(() => formatCharCount(stats.value.chars))

function cancelHide() {
  if (hideTimer) { clearTimeout(hideTimer); hideTimer = null }
}
function unbindListeners() {
  if (listening) {
    window.removeEventListener('scroll', hide, true)
    listening = false
  }
}
function hideNow() {
  cancelHide()
  visible.value = false
  unbindListeners()
}
function hide() {
  unbindListeners()
  cancelHide()
  visible.value = false
}
function scheduleHide() {
  cancelHide()
  hideTimer = setTimeout(() => { hideTimer = null; hide() }, 140)
}

async function show() {
  cancelHide()
  visible.value = true
  if (!listening) {
    window.addEventListener('scroll', hide, true)
    listening = true
  }
  await nextTick()
  if (!visible.value) return
  const anchor = chip.value
  const tipEl = tip.value
  if (!anchor || !tipEl) return
  const rect = anchor.getBoundingClientRect()
  const width = tipEl.offsetWidth || 380
  const height = tipEl.offsetHeight || 120
  let placement = 'top'
  let top = rect.top - height - 10
  if (top < 8) {
    placement = 'bottom'
    top = rect.bottom + 10
  }
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))
  pos.left = `${left}px`
  pos.top = `${top}px`
  pos.placement = placement
  pos.arrow = `${Math.max(16, Math.min(rect.left + rect.width / 2 - left, width - 16))}px`
}

function onBlur(event) {
  if (tip.value && event.relatedTarget && tip.value.contains(event.relatedTarget)) return
  scheduleHide()
}

onBeforeUnmount(hideNow)
</script>

<template>
  <span
    ref="chip"
    class="bp-text-block-chip"
    tabindex="0"
    role="button"
    :aria-label="`${block.title || '文本'}，${stats.lines} 行，点击查看`"
    @mouseenter="show"
    @mouseleave="scheduleHide"
    @focus="show"
    @blur="onBlur"
    @click.stop="emit('open')"
    @keydown.enter.prevent.stop="emit('open')"
    @keydown.space.prevent.stop="emit('open')"
    @keydown.escape.stop="hide"
  >
    <svg class="bp-text-block-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 3.5h7l4 4V20a.5.5 0 0 1-.5.5h-10a.5.5 0 0 1-.5-.5V4a.5.5 0 0 1 .5-.5Z"/><path d="M13 3.5V8h4.5M9 12.5h6M9 16h4"/></svg>
    <span class="bp-text-block-quote">{{ excerpt }}</span>
    <span class="bp-text-block-sep" aria-hidden="true"></span>
    <span class="bp-text-block-lines">{{ stats.lines }} 行</span>
    <button type="button" class="bp-text-block-remove" title="移除这段文本" :aria-label="`移除${block.title || '这段文本'}`" @click.stop="emit('remove'); hide()">×</button>

    <Teleport to="body">
      <div
        v-if="visible"
        ref="tip"
        class="bp-text-block-tip"
        :class="`is-${pos.placement}`"
        :style="{ left: pos.left, top: pos.top, '--bp-text-arrow': pos.arrow }"
        role="tooltip"
        @mouseenter="cancelHide"
        @mouseleave="scheduleHide"
        @click.stop
      >
        <p class="bp-text-block-tip-title">{{ tipTitle }}</p>
        <p class="bp-text-block-tip-meta">{{ stats.lines }} 行 · {{ charLabel }} 个字符</p>
        <p v-if="block.originLabel" class="bp-text-block-tip-origin">{{ block.originLabel }}</p>
        <button type="button" class="bp-text-block-tip-btn" @click.stop="emit('open'); hide()">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 3.5h7l4 4V20a.5.5 0 0 1-.5.5h-10a.5.5 0 0 1-.5-.5V4a.5.5 0 0 1 .5-.5Z"/><path d="M13 3.5V8h4.5M9 12.5h6M9 16h4"/></svg>
          <span>查看文本</span>
        </button>
      </div>
    </Teleport>
  </span>
</template>

<style scoped>
.bp-text-block-chip { display: inline-flex; align-items: center; gap: 6px; max-width: min(100%, 420px); padding: 5px 8px 5px 10px; border: 1px solid color-mix(in srgb, var(--bm-text-primary) 9%, transparent); border-radius: 8px; background: color-mix(in srgb, var(--bm-bg-page) 85%, var(--bm-bg-card)); color: var(--bm-text-primary); font: 400 12.5px/1.4 var(--bm-font-ui); vertical-align: middle; white-space: nowrap; cursor: pointer; outline: none; }
.bp-text-block-chip:hover, .bp-text-block-chip:focus-visible { background: var(--bm-bg-card); border-color: color-mix(in srgb, var(--bm-text-primary) 18%, transparent); }
.bp-text-block-icon { width: 15px; height: 15px; flex: none; color: var(--bm-accent-blue); }
.bp-text-block-quote { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.bp-text-block-sep { width: 1px; height: 12px; flex: none; background: color-mix(in srgb, var(--bm-text-primary) 18%, transparent); }
.bp-text-block-lines { flex: none; color: var(--bm-text-secondary); font-size: 12px; }
.bp-text-block-remove { display: inline-grid; place-items: center; width: 16px; height: 16px; flex: none; margin-left: 2px; padding: 0; border: 0; border-radius: 50%; background: transparent; color: var(--bm-text-tertiary); font-size: 14px; line-height: 1; cursor: pointer; }
.bp-text-block-remove:hover { background: color-mix(in srgb, var(--bm-text-primary) 12%, transparent); color: var(--bm-text-primary); }

.bp-text-block-tip { position: fixed; z-index: 1100; width: max-content; max-width: min(420px, calc(100vw - 16px)); padding: 12px 14px; border-radius: 10px; background: #232220; color: #f5f4f2; box-shadow: 0 12px 32px rgb(0 0 0 / .3); text-align: left; }
.bp-text-block-tip::after { position: absolute; left: var(--bp-text-arrow, 24px); width: 10px; height: 10px; background: #232220; content: ''; transform: translateX(-50%) rotate(45deg); }
.bp-text-block-tip.is-top::after { bottom: -5px; }
.bp-text-block-tip.is-bottom::after { top: -5px; }
.bp-text-block-tip-title { margin: 0; color: #f5f4f2; font: 600 13px/1.5 var(--bm-font-ui); overflow-wrap: anywhere; }
.bp-text-block-tip-meta { margin: 4px 0 0; color: rgb(245 244 242 / .72); font: 400 12.5px/1.5 var(--bm-font-ui); }
.bp-text-block-tip-origin { margin: 4px 0 0; color: rgb(245 244 242 / .5); font: 400 11.5px/1.4 var(--bm-font-ui); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bp-text-block-tip-btn { display: inline-flex; align-items: center; gap: 6px; margin-top: 10px; padding: 5px 12px; border: 0; border-radius: 8px; background: rgb(255 255 255 / .11); color: #f5f4f2; font: 500 12.5px/1.4 var(--bm-font-ui); cursor: pointer; }
.bp-text-block-tip-btn:hover { background: rgb(255 255 255 / .2); }
.bp-text-block-tip-btn svg { width: 14px; height: 14px; }
</style>
