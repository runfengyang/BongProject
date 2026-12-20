<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

const props = defineProps({
  items: { type: Array, default: () => [] },
  paused: { type: Boolean, default: false },
  interval: { type: Number, default: 4200 }
})

const index = ref(0)
const columns = ref(28)
const cells = ref([])
const boardRef = ref(null)
const reducedMotion = typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches)
const CELL_WIDTH = 9
const FLIP_MS = 440
let cycleTimer = null
let cellTimers = new Set()
let resizeObserver = null

const current = computed(() => props.items[index.value] || null)
const canCycle = computed(() => props.items.length > 1)
const currentName = computed(() => current.value?.name || '')

function clearCellTimers() {
  for (const timer of cellTimers) clearTimeout(timer)
  cellTimers.clear()
  if (cells.value.some(cell => cell.flipping)) {
    cells.value = cells.value.map(cell => cell.flipping ? { char: cell.char, prev: cell.char, flipping: false } : cell)
  }
}

function fitText(text, width) {
  const chars = Array.from(String(text || ''))
  if (chars.length <= width) return chars
  const keepEnd = Math.min(12, Math.max(4, Math.floor(width / 3)))
  const keepStart = Math.max(1, width - keepEnd - 1)
  return [...chars.slice(0, keepStart), '…', ...chars.slice(-keepEnd)]
}

function renderNow(text) {
  clearCellTimers()
  const fitted = fitText(text, columns.value)
  cells.value = Array.from({ length: columns.value }, (_, i) => ({
    char: fitted[i] || ' ',
    prev: fitted[i] || ' ',
    flipping: false
  }))
}

function flipTo(text) {
  if (!cells.value.length || reducedMotion) { renderNow(text); return }
  clearCellTimers()
  const target = fitText(text, columns.value)
  target.forEach((char, i) => {
    if ((cells.value[i]?.char || ' ') === char) return
    const start = window.setTimeout(() => {
      const prev = cells.value[i]?.char || ' '
      const updated = cells.value.slice()
      updated[i] = { char, prev, flipping: true }
      cells.value = updated
      const settle = window.setTimeout(() => {
        const done = cells.value.slice()
        if (done[i] && done[i].flipping) done[i] = { char, prev: char, flipping: false }
        cells.value = done
      }, FLIP_MS)
      cellTimers.add(settle)
    }, i * 13)
    cellTimers.add(start)
  })
}

function measure() {
  const el = boardRef.value
  if (!el) return
  const next = Math.max(10, Math.min(48, Math.floor((el.clientWidth + 1) / CELL_WIDTH)))
  if (next !== columns.value) {
    columns.value = next
    renderNow(currentName.value)
  }
}

function schedule() {
  clearInterval(cycleTimer)
  cycleTimer = null
  if (reducedMotion || props.paused || !canCycle.value) return
  cycleTimer = window.setInterval(() => {
    if (flipping()) return
    index.value = (index.value + 1) % props.items.length
  }, props.interval)
}

function flipping() {
  return cells.value.some(cell => cell.flipping)
}

watch(() => props.items.map(item => item.key).join('|'), (signature, oldSignature) => {
  const first = props.items[0]
  if (first && (!oldSignature || !oldSignature.startsWith(first.key))) {
    index.value = 0
    flipTo(first.name)
  } else if (index.value >= props.items.length) {
    index.value = 0
    renderNow(currentName.value)
  }
  schedule()
}, { immediate: true })

watch(() => current.value?.key, () => {
  flipTo(currentName.value)
  schedule()
})

watch(() => props.paused, schedule)
watch(canCycle, schedule)

onMounted(() => {
  measure()
  renderNow(currentName.value)
  resizeObserver = new ResizeObserver(measure)
  if (boardRef.value) resizeObserver.observe(boardRef.value)
  schedule()
})

onBeforeUnmount(() => {
  clearInterval(cycleTimer)
  clearCellTimers()
  resizeObserver?.disconnect()
})
</script>

<template>
  <div class="bp-flip" :class="{ 'is-hot': current?.hot, 'is-static': !canCycle }" :aria-label="current ? `${current.name} ${current.time}` : ''">
    <span v-if="!current" class="bp-flip-empty">还没有文件改动</span>
    <template v-else>
      <span ref="boardRef" class="bp-flip-board" :style="{ '--cols': columns }" aria-hidden="true">
        <span v-for="(cell, i) in cells" :key="i" class="bp-flap-cell">
          <span class="bp-flap-half top"><span class="bp-flap-char">{{ cell.char }}</span></span>
          <span class="bp-flap-half bottom"><span class="bp-flap-char">{{ cell.flipping ? cell.prev : cell.char }}</span></span>
          <template v-if="cell.flipping">
            <span class="bp-flap-leaf top"><span class="bp-flap-char">{{ cell.prev }}</span></span>
            <span class="bp-flap-leaf bottom"><span class="bp-flap-char">{{ cell.char }}</span></span>
          </template>
          <span class="bp-flap-hinge"></span>
        </span>
      </span>
      <time class="bp-flip-time">{{ current.time }}</time>
    </template>
  </div>
</template>

<style scoped>
.bp-flip { display: flex; flex: 1; align-items: center; gap: 6px; min-width: 0; }
.bp-flip-empty { color: var(--bm-text-muted); font: 9px var(--bm-font-data); }
.bp-flip-board {
  flex: 1;
  min-width: 0;
  height: 22px;
  display: grid;
  grid-template-columns: repeat(var(--cols), minmax(0, 1fr));
  gap: 1px;
  perspective: 300px;
}
.bp-flap-cell {
  position: relative;
  height: 22px;
  border-radius: 1px;
  background: #f0eee7;
  box-shadow: inset 0 0 0 .5px #e6e2d8;
  color: #45423b;
  font: 600 10px/1 var(--bm-font-data);
}
.bp-flip.is-hot .bp-flap-cell { color: #12805a; }
.bp-flap-half,
.bp-flap-leaf { position: absolute; left: 0; right: 0; height: 11px; overflow: hidden; }
.bp-flap-half.top,
.bp-flap-leaf.top { top: 0; border-radius: 1px 1px 0 0; }
.bp-flap-half.bottom,
.bp-flap-leaf.bottom { top: 11px; border-radius: 0 0 1px 1px; }
.bp-flap-half.top { background: linear-gradient(180deg, #f8f6f0, #f2f0e9); }
.bp-flap-half.bottom { background: linear-gradient(180deg, #ebe8df, #f2f0e8); }
.bp-flap-char { display: flex; align-items: center; justify-content: center; height: 22px; }
.bp-flap-half.bottom .bp-flap-char,
.bp-flap-leaf.bottom .bp-flap-char { transform: translateY(-11px); }
.bp-flap-leaf { z-index: 2; backface-visibility: hidden; }
.bp-flap-leaf.top {
  transform-origin: bottom;
  background: linear-gradient(180deg, #fcfbf7, #f2f0e8);
  box-shadow: 0 2px 4px rgba(41, 38, 29, .14);
  animation: bpFlapTop 200ms cubic-bezier(.4, 0, 1, 1) forwards;
}
.bp-flap-leaf.bottom {
  transform-origin: top;
  transform: rotateX(90deg);
  background: linear-gradient(180deg, #e8e5db, #f5f3eb);
  box-shadow: 0 -2px 4px rgba(41, 38, 29, .1);
  animation: bpFlapBottom 240ms 180ms cubic-bezier(0, .6, .4, 1) forwards;
}
.bp-flap-leaf.top::after,
.bp-flap-leaf.bottom::after {
  content: '';
  position: absolute;
  inset: 0;
  pointer-events: none;
  background: linear-gradient(180deg, transparent, rgba(55, 53, 47, .16));
}
.bp-flap-leaf.bottom::after { background: linear-gradient(180deg, rgba(55, 53, 47, .18), transparent); }
.bp-flap-hinge {
  position: absolute;
  left: 0;
  right: 0;
  top: 10.5px;
  z-index: 3;
  height: 1px;
  background: rgba(55, 53, 47, .15);
  box-shadow: 0 1px 0 rgba(255, 255, 255, .6);
  pointer-events: none;
}
.bp-flip-time { flex: none; color: var(--bm-text-muted); font: 8px var(--bm-font-data); white-space: nowrap; }
@keyframes bpFlapTop { from { transform: rotateX(0deg); } to { transform: rotateX(-90deg); } }
@keyframes bpFlapBottom { 0% { transform: rotateX(90deg); } 84% { transform: rotateX(-5deg); } 100% { transform: rotateX(0deg); } }
@media (prefers-reduced-motion: reduce) {
  .bp-flap-leaf.top,
  .bp-flap-leaf.bottom { animation: none !important; }
}
</style>
