<script setup>
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import { errorMessage } from '../stores/project-store'

const props = defineProps({
  projectId: { type: Number, required: true },
  refreshKey: { type: Number, default: 0 }
})

const api = window.electronAPI
const stats = ref(null)
const error = ref('')
const open = ref(false)
const root = ref(null)
const popRef = ref(null)
const popStyle = ref({})

async function load() {
  if (!api?.chatTokenUsage) return
  try {
    stats.value = await api.chatTokenUsage(props.projectId)
    error.value = ''
  } catch (failure) {
    error.value = errorMessage(failure)
  }
}

function dayKeyOf(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function addDays(key, amount) {
  const date = new Date(`${key}T00:00:00`)
  date.setDate(date.getDate() + amount)
  return dayKeyOf(date)
}

function intensity(value, max) {
  if (!max || !value) return 0
  const ratio = value / max
  return ratio >= 0.75 ? 4 : ratio >= 0.5 ? 3 : ratio >= 0.25 ? 2 : 1
}

function smoothPath(points, minY = -Infinity, maxY = Infinity) {
  if (points.length < 2) return points.length ? `M${points[0][0].toFixed(1)} ${points[0][1].toFixed(1)}` : ''
  const clampY = value => Math.min(maxY, Math.max(minY, value))
  let path = `M${points[0][0].toFixed(1)} ${points[0][1].toFixed(1)}`
  for (let index = 0; index < points.length - 1; index += 1) {
    const p0 = points[index - 1] || points[index]
    const p1 = points[index]
    const p2 = points[index + 1]
    const p3 = points[index + 2] || p2
    const c1x = p1[0] + (p2[0] - p0[0]) / 6
    const c1y = clampY(p1[1] + (p2[1] - p0[1]) / 6)
    const c2x = p2[0] - (p3[0] - p1[0]) / 6
    const c2y = clampY(p2[1] - (p3[1] - p1[1]) / 6)
    path += ` C${c1x.toFixed(1)} ${c1y.toFixed(1)} ${c2x.toFixed(1)} ${c2y.toFixed(1)} ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`
  }
  return path
}

function buildHeatmap(map, weeks, cell, gap) {
  const end = dayKeyOf(new Date())
  const start = new Date(`${end}T00:00:00`)
  start.setDate(start.getDate() - (weeks * 7 - 1))
  start.setDate(start.getDate() - start.getDay())
  const startKey = dayKeyOf(start)
  const cells = []
  const labels = []
  let max = 0
  for (let key = startKey; key <= end; key = addDays(key, 1)) {
    const date = new Date(`${key}T00:00:00`)
    const col = Math.floor((date - start) / 86400000 / 7)
    const row = date.getDay()
    const tokens = map.get(key) || 0
    max = Math.max(max, tokens)
    cells.push({ key, col, row, tokens, x: col * (cell + gap), y: row * (cell + gap) })
    if (key.slice(8, 10) === '01') labels.push({ col, x: col * (cell + gap), text: `${Number(key.slice(5, 7))}月` })
  }
  const width = (Math.max(0, ...cells.map(item => item.col)) + 1) * (cell + gap) - gap
  return {
    cells: cells.map(item => ({ ...item, level: intensity(item.tokens, max) })),
    labels,
    width,
    height: 7 * (cell + gap) - gap,
    cell,
    max
  }
}

const modelRows = computed(() => (stats.value?.models || []).filter(item => item.tokens > 0))
const models = computed(() => modelRows.value.slice(0, 6))
const total = computed(() => Number(stats.value?.total) || 0)
const today = computed(() => Number(stats.value?.today) || 0)
const activeDays = computed(() => Number(stats.value?.activeDays) || 0)
const peak = computed(() => Number(stats.value?.peak) || 0)
const importedTotal = computed(() => Number(stats.value?.importedTotal) || 0)
const topModel = computed(() => modelRows.value[0] || null)
const dayMap = computed(() => new Map((stats.value?.days || []).map(item => [item.day, item.tokens])))
const fullHeat = computed(() => buildHeatmap(dayMap.value, 26, 9, 2.5))

const heatTip = ref(null)
const tickerIndex = ref(0)
let tickerTimer = null
const tickerItems = computed(() => {
  const items = [
    `今日 ${formatTokens(today.value)}`,
    `累计 ${formatTokens(total.value)}`,
    `活跃 ${activeDays.value} 天`,
    `峰值 ${formatTokens(peak.value)}`
  ]
  if (topModel.value) items.push(`主力 ${shortModel(topModel.value.model)} ${percent(topModel.value.share)}`)
  return items
})

function showHeatTip(cell, event) {
  heatTip.value = {
    key: cell.key,
    date: cell.key,
    tokens: cell.tokens,
    left: event.clientX,
    top: event.clientY
  }
}

function hideHeatTip() {
  heatTip.value = null
}

function shortDay(key) {
  const [, month, day] = String(key || '').split('-')
  return `${Number(month)}/${Number(day)}`
}

const trend = computed(() => {
  const end = dayKeyOf(new Date())
  const start = addDays(end, -29)
  const rows = []
  for (let key = start; key <= end; key = addDays(key, 1)) rows.push({ day: key, tokens: dayMap.value.get(key) || 0 })
  const width = 288
  const height = 84
  const pad = 3
  const max = Math.max(1, ...rows.map(row => row.tokens))
  const step = rows.length > 1 ? (width - pad * 2) / (rows.length - 1) : 0
  const points = rows.map((row, index) => [pad + index * step, pad + (height - pad * 2) * (1 - row.tokens / max)])
  const line = smoothPath(points, pad, height - pad)
  const area = `${line} L${points[points.length - 1][0].toFixed(1)} ${height - pad} L${points[0][0].toFixed(1)} ${height - pad} Z`
  const marks = [0, Math.floor((rows.length - 1) / 2), rows.length - 1]
  return {
    width,
    height,
    line,
    area,
    labels: marks.map((index, position) => ({
      x: points[index][0],
      text: shortDay(rows[index].day),
      anchor: position === 0 ? 'start' : position === marks.length - 1 ? 'end' : 'middle'
    })),
    max: rows.reduce((top, row) => Math.max(top, row.tokens), 0)
  }
})



function shortModel(value) {
  const text = String(value || '')
  return text.includes('/') ? text.split('/').pop() : text
}

function formatTokens(value) {
  const number = Number(value) || 0
  if (number >= 1e9) return `${(number / 1e9).toFixed(1)}B`
  if (number >= 1e6) return `${(number / 1e6).toFixed(1)}M`
  if (number >= 1e3) return `${(number / 1e3).toFixed(1)}K`
  return String(Math.round(number))
}

function percent(value) {
  return `${Math.max(1, Math.round(value * 100))}%`
}

watch(() => props.projectId, load)
watch(() => props.refreshKey, load)

function placePop() {
  const rect = root.value?.getBoundingClientRect()
  if (!rect) return
  const width = Math.min(370, window.innerWidth - 16)
  const left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - width - 8))
  const bottom = Math.max(8, window.innerHeight - rect.top + 6)
  popStyle.value = {
    left: `${left}px`,
    bottom: `${bottom}px`,
    width: `${width}px`,
    maxHeight: `${Math.max(180, rect.top - 14)}px`
  }
}

function togglePop() {
  if (open.value) {
    open.value = false
    heatTip.value = null
    return
  }
  placePop()
  open.value = true
}

function onDocumentPointerDown(event) {
  if (!open.value) return
  if (root.value?.contains(event.target) || popRef.value?.contains(event.target)) return
  open.value = false
  heatTip.value = null
}

function onViewportChange() {
  if (!open.value) return
  placePop()
}

function startTicker() {
  if (tickerTimer) clearInterval(tickerTimer)
  tickerTimer = setInterval(() => {
    const count = tickerItems.value.length
    if (count > 1) tickerIndex.value = (tickerIndex.value + 1) % count
  }, 3200)
}
function stopTicker() {
  if (tickerTimer) { clearInterval(tickerTimer); tickerTimer = null }
}
onMounted(() => {
  load()
  document.addEventListener('pointerdown', onDocumentPointerDown)
  window.addEventListener('resize', onViewportChange)
  startTicker()
})
onActivated(() => {
  load()
  startTicker()
})
onDeactivated(() => {
  stopTicker()
  open.value = false
  heatTip.value = null
})
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocumentPointerDown)
  window.removeEventListener('resize', onViewportChange)
  stopTicker()
})
</script>

<template>
  <section ref="root" class="bp-token">
    <Teleport to="body">
      <div v-if="open" ref="popRef" class="bp-token-pop" :style="popStyle" role="dialog" aria-label="Token 用量">
        <header class="bp-token-pop-head">
          <strong>Token 用量</strong>
          <span>累计 {{ formatTokens(total) }} · 今日 {{ formatTokens(today) }}</span>
        </header>
        <p v-if="error" class="bp-token-error">{{ error }}</p>

        <section v-if="models.length" class="bp-token-section">
          <p class="bp-token-sect">模型 <span>累计</span></p>
          <div v-for="item in models" :key="item.model || 'unknown'" class="bp-token-model">
            <span class="bp-token-model-name" :title="item.model || '未知模型'">{{ item.model || '未知模型' }}</span>
            <span class="bp-token-bar"><i :style="{ width: percent(item.share) }"></i></span>
            <span class="bp-token-model-value">{{ formatTokens(item.tokens) }}</span>
            <span class="bp-token-model-share">{{ percent(item.share) }}</span>
          </div>
        </section>

        <section class="bp-token-section">
          <p class="bp-token-sect">活动 <span>活跃 {{ activeDays }} 天</span></p>
          <svg v-if="fullHeat.cells.length" class="bp-token-heat" :viewBox="`0 0 ${fullHeat.width} ${fullHeat.height + 14}`" :width="fullHeat.width" :height="fullHeat.height + 14" aria-hidden="true">
            <rect v-for="cell in fullHeat.cells" :key="cell.key" :x="cell.x" :y="cell.y" :width="fullHeat.cell" :height="fullHeat.cell" :rx="2" :class="[`l${cell.level}`, { 'is-hover': heatTip?.key === cell.key }]" @mouseenter="showHeatTip(cell, $event)" @mouseleave="hideHeatTip">
            </rect>
            <text v-for="label in fullHeat.labels" :key="label.col" :x="label.x" :y="fullHeat.height + 11" class="bp-token-month">{{ label.text }}</text>
          </svg>
        </section>

        <section class="bp-token-section">
          <p class="bp-token-sect">趋势 <span>近 30 天 · 峰值 {{ formatTokens(trend.max) }}</span></p>
          <svg class="bp-token-trend" :viewBox="`0 0 ${trend.width} ${trend.height + 14}`" :width="trend.width" :height="trend.height + 14" aria-hidden="true">
            <path :d="trend.area" class="bp-token-area"></path>
            <path :d="trend.line" class="bp-token-line"></path>
            <text v-for="label in trend.labels" :key="label.text" :x="label.x" :y="trend.height + 11" :text-anchor="label.anchor" class="bp-token-month">{{ label.text }}</text>
          </svg>
        </section>

        <footer v-if="importedTotal" class="bp-token-foot">历史 {{ formatTokens(importedTotal) }} 来自 Token Monitor 归档</footer>
      </div>

      <div v-if="open && heatTip" class="bp-token-tip" :style="{ left: `${heatTip.left}px`, top: `${heatTip.top}px` }">
        {{ heatTip.date }} · {{ formatTokens(heatTip.tokens) }}
      </div>
    </Teleport>

    <button type="button" class="bp-token-card" :aria-expanded="open" title="Token 用量" @click="togglePop">
      <span class="bp-token-head">
        <span class="bp-token-label">用量</span>
        <span class="bp-token-ticker">
          <Transition name="bp-token-roll" mode="out-in">
            <span :key="tickerIndex" class="bp-token-ticker-line">{{ tickerItems[tickerIndex] }}</span>
          </Transition>
        </span>
        <svg class="bp-token-caret" :class="{ open }" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="m6 14 6-6 6 6"/></svg>
      </span>
    </button>
  </section>
</template>

<style scoped>
.bp-token { position: relative; padding: 8px 9px 9px; }
.bp-token-card { display: flex; flex-direction: column; gap: 5px; width: 100%; padding: 7px 9px; border: 1px solid var(--bm-border-subtle); border-radius: 10px; background: color-mix(in srgb, var(--bm-bg-card) 86%, transparent); color: var(--bm-text-secondary); text-align: left; transition: border-color 160ms ease, background 160ms ease; }
.bp-token-card:hover { border-color: var(--bm-border-default); background: var(--bm-bg-card); }
.bp-token-head { display: flex; align-items: center; gap: 6px; }
.bp-token-ticker { position: relative; flex: 1; min-width: 0; height: 16px; overflow: hidden; }
.bp-token-ticker-line { display: block; overflow: hidden; color: var(--bm-text-secondary); font-size: 11.5px; line-height: 16px; text-overflow: ellipsis; white-space: nowrap; }
.bp-token-roll-enter-from { opacity: 0; transform: translateY(110%); }
.bp-token-roll-leave-to { opacity: 0; transform: translateY(-110%); }
.bp-token-roll-enter-active, .bp-token-roll-leave-active { transition: transform 240ms cubic-bezier(.2, .7, .3, 1), opacity 180ms ease; }
.bp-token-label { color: var(--bm-text-muted); font-size: 11px; letter-spacing: .04em; }
.bp-token-total { margin-left: auto; color: var(--bm-text-primary); font: 600 13px/1 var(--bm-font-data); }
.bp-token-caret { width: 12px; height: 12px; color: var(--bm-text-muted); transition: transform 180ms ease; }
.bp-token-caret.open { transform: rotate(180deg); }
.bp-token-sub { color: var(--bm-text-muted); font-size: 10.5px; animation: bp-token-reveal 160ms ease both; }
.bp-token-tip { position: fixed; z-index: 1101; padding: 4px 7px; border-radius: 6px; background: var(--bm-text-primary); color: var(--bm-bg-card); font: 10.5px var(--bm-font-data); white-space: nowrap; pointer-events: none; box-shadow: var(--bm-shadow-sm); transform: translate(-50%, -135%); }
.bp-token-pop { position: fixed; z-index: 1100; width: min(370px, 88vw); padding: 10px 11px; overflow: auto; overscroll-behavior: contain; border: 1px solid var(--bm-border-default); border-radius: 12px; background: var(--bm-bg-card); box-shadow: var(--bm-shadow-md, 0 18px 50px rgb(0 0 0 / .18)); animation: bp-token-in 180ms cubic-bezier(.22, .8, .3, 1); }
.bp-token-pop-head { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; padding-bottom: 7px; border-bottom: 1px solid var(--bm-border-subtle); }
.bp-token-pop-head strong, .bp-token-pop-head span { white-space: nowrap; }
.bp-token-pop-head strong { color: var(--bm-text-primary); font: 600 12px/1.2 var(--bm-font-body); }
.bp-token-pop-head span { color: var(--bm-text-secondary); font: 600 11px/1 var(--bm-font-data); }
.bp-token-section { padding: 8px 0 0; }
.bp-token-sect { display: flex; align-items: baseline; justify-content: space-between; margin: 0 0 5px; color: var(--bm-text-secondary); font-size: 11px; }
.bp-token-sect span { color: var(--bm-text-muted); font-size: 10.5px; }
.bp-token-model { display: flex; align-items: center; gap: 6px; padding: 2px 0; }
.bp-token-model-name { flex: none; max-width: 150px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--bm-text-secondary); font-size: 11px; }
.bp-token-bar { flex: 1; height: 4px; min-width: 28px; overflow: hidden; border-radius: 999px; background: var(--bm-bg-hover); }
.bp-token-bar i { display: block; height: 100%; border-radius: inherit; background: color-mix(in srgb, #2f86eb 78%, transparent); }
.bp-token-model-value { flex: none; width: 44px; color: var(--bm-text-primary); font: 11px var(--bm-font-data); text-align: right; }
.bp-token-model-share { flex: none; width: 30px; color: var(--bm-text-muted); font: 10.5px var(--bm-font-data); text-align: right; }
.bp-token-heat { display: block; max-width: 100%; }
.bp-token-heat rect { fill: var(--bm-bg-hover); }
.bp-token-heat rect.l1 { fill: color-mix(in srgb, #2f86eb 24%, var(--bm-bg-card)); }
.bp-token-heat rect.l2 { fill: color-mix(in srgb, #2f86eb 46%, var(--bm-bg-card)); }
.bp-token-heat rect.l3 { fill: color-mix(in srgb, #2f86eb 70%, var(--bm-bg-card)); }
.bp-token-heat rect.l4 { fill: #2f86eb; }
.bp-token-heat rect.is-hover { stroke: var(--bm-text-primary); stroke-width: 1; }
.bp-token-month { fill: var(--bm-text-muted); font: 9px var(--bm-font-data); }
.bp-token-trend { display: block; width: 100%; height: auto; }
.bp-token-area { fill: color-mix(in srgb, #2f86eb 12%, transparent); }
.bp-token-line { fill: none; stroke: #2f86eb; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
.bp-token-foot { padding-top: 7px; margin-top: 7px; border-top: 1px solid var(--bm-border-subtle); color: var(--bm-text-muted); font-size: 10px; }
.bp-token-error { margin: 6px 0 0; color: #dc2626; font-size: 10px; }
@keyframes bp-token-in { from { opacity: 0; transform: translateY(4px) scale(.985); } to { opacity: 1; transform: none; } }
@keyframes bp-token-reveal { from { opacity: 0; transform: translateY(-2px); } to { opacity: 1; transform: none; } }
@media (prefers-reduced-motion: reduce) { .bp-token-pop { animation: none; } .bp-token-caret { transition: none; } .bp-token-sub { animation: none; } }
</style>
