<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'

const props = defineProps({
  subscribe: { type: Function, required: true },
  capacity: { type: Number, default: 144 },
  maxHeight: { type: Number, default: 22 }
})

const canvas = ref(null)
let unsubscribe = null
let observer = null
let history = null
let color = ''

function draw() {
  const element = canvas.value
  if (!element) return
  const ctx = element.getContext('2d')
  if (!ctx) return
  const dpr = window.devicePixelRatio || 1
  const width = element.width / dpr
  const height = element.height / dpr
  if (!width || !height) return
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, width, height)
  if (!history) return
  const levels = history.levels
  const total = levels.length
  const capacity = Math.max(1, props.capacity)
  const count = Math.min(capacity, history.filled, total)
  const start = total - count
  const empty = capacity - count
  const slot = width / capacity
  const barWidth = Math.max(2, Math.min(6, slot * 0.28))
  if (!color) color = getComputedStyle(element).color || '#666'
  ctx.fillStyle = color
  for (let i = 0; i < capacity; i += 1) {
    const level = i < empty ? 0 : Math.max(0, Math.min(1, levels[start + i - empty] || 0))
    const barHeight = 2 + level * props.maxHeight
    const x = i * slot + (slot - barWidth) / 2
    const y = (height - barHeight) / 2
    ctx.globalAlpha = 0.24 + level * 0.72
    ctx.beginPath()
    ctx.roundRect(x, y, barWidth, barHeight, barWidth / 2)
    ctx.fill()
  }
  ctx.globalAlpha = 1
}

function resize() {
  const element = canvas.value
  if (!element) return
  const dpr = window.devicePixelRatio || 1
  const rect = element.getBoundingClientRect()
  const width = Math.max(1, Math.round(rect.width * dpr))
  const height = Math.max(1, Math.round(rect.height * dpr))
  if (element.width !== width || element.height !== height) {
    element.width = width
    element.height = height
  }
  color = ''
  draw()
}

onMounted(() => {
  unsubscribe = props.subscribe(next => {
    history = next
    draw()
  })
  observer = new ResizeObserver(resize)
  if (canvas.value) observer.observe(canvas.value)
  window.addEventListener('resize', resize)
  resize()
})

onBeforeUnmount(() => {
  unsubscribe?.()
  unsubscribe = null
  observer?.disconnect()
  observer = null
  window.removeEventListener('resize', resize)
})
</script>

<template>
  <canvas ref="canvas" class="bp-voice-wave-canvas" aria-hidden="true"></canvas>
</template>

<style scoped>
.bp-voice-wave-canvas { display: block; width: 100%; height: 100%; }
</style>
