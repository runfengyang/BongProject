<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

export interface SegItem {
  value: string
  label: string
  count?: string | number
  dot?: string
}

const props = defineProps<{
  modelValue: string
  items: SegItem[]
  size?: 'xs' | 'sm'
  ariaLabel?: string
}>()
const emit = defineEmits<{ (event: 'update:modelValue', value: string): void }>()

const root = ref<HTMLElement | null>(null)
const thumb = ref({ width: 0, x: 0 })
let observer: ResizeObserver | null = null
let raf = 0

function measure() {
  const el = root.value
  if (!el) return
  cancelAnimationFrame(raf)
  raf = requestAnimationFrame(() => {
    const btn = el.querySelector<HTMLElement>('button.on')
    if (!btn || !el.offsetWidth) return
    thumb.value = { width: btn.offsetWidth, x: btn.offsetLeft }
  })
}

onMounted(() => {
  nextTick(measure)
  observer = new ResizeObserver(measure)
  if (root.value) observer.observe(root.value)
  window.addEventListener('resize', measure)
})

onBeforeUnmount(() => {
  cancelAnimationFrame(raf)
  observer?.disconnect()
  window.removeEventListener('resize', measure)
})

watch(
  () => [props.modelValue, props.items.map(item => `${item.value}:${item.label}:${item.count ?? ''}:${item.dot ?? ''}`).join('|')],
  () => nextTick(measure),
)

function choose(value: string) {
  if (value !== props.modelValue) emit('update:modelValue', value)
}
</script>

<template>
  <div ref="root" class="pw-seg" :class="{ 'pw-seg-xs': size === 'xs' }" role="tablist" :aria-label="ariaLabel">
    <span
      class="pw-seg-thumb"
      :style="{ width: `${thumb.width}px`, transform: `translateX(${thumb.x}px)` }"
      aria-hidden="true"
    />
    <button
      v-for="item in items"
      :key="item.value"
      type="button"
      role="tab"
      :class="{ on: item.value === modelValue }"
      :aria-selected="item.value === modelValue"
      @click="choose(item.value)"
    >
      <i v-if="item.dot" class="pw-seg-dot" :style="{ background: item.dot }" aria-hidden="true" />
      {{ item.label }}
      <span v-if="item.count !== undefined && item.count !== null && item.count !== ''" class="pw-seg-n">{{ item.count }}</span>
    </button>
  </div>
</template>
