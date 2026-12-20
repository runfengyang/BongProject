<script setup>
import { onBeforeUnmount, ref, watch } from 'vue'

const props = defineProps({
  value: { type: Number, default: null },
  format: { type: Function, default: null },
  duration: { type: Number, default: 520 }
})

const shown = ref(props.value ?? null)
const reduced = typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches)
let frame = null

function stop() {
  if (frame) cancelAnimationFrame(frame)
  frame = null
}

function animateTo(target) {
  stop()
  if (target == null) {
    shown.value = null
    return
  }
  if (reduced || shown.value == null) {
    shown.value = target
    return
  }
  const from = shown.value
  const delta = target - from
  if (!delta) return
  const start = performance.now()
  const tick = now => {
    const progress = Math.min(1, (now - start) / props.duration)
    const eased = 1 - (1 - progress) ** 3
    shown.value = Math.round(from + delta * eased)
    if (progress < 1) frame = requestAnimationFrame(tick)
    else {
      shown.value = target
      frame = null
    }
  }
  frame = requestAnimationFrame(tick)
}

watch(() => props.value, animateTo)
onBeforeUnmount(stop)
</script>

<template>
  <span class="bp-anim-number">{{ shown == null ? '—' : (format ? format(shown) : shown) }}</span>
</template>

<style scoped>
.bp-anim-number { font-variant-numeric: tabular-nums; }
</style>
