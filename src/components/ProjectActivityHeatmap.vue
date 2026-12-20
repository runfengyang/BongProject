<template>
  <section ref="cardRef" class="project-heatmap">
    <header v-if="!compact" class="project-heatmap-head">
      <div class="project-heatmap-summary">
        <span class="project-heatmap-total"><strong>{{ formatTokens(totals.total) }}</strong> token</span>
        <span class="project-heatmap-breakdown">今日 {{ formatTokens(totals.today) }} · 峰值 {{ formatTokens(totals.peak) }} · {{ totals.activeDays }} 天有使用</span>
      </div>
      <div class="project-heatmap-actions">
        <div class="project-heatmap-legend" aria-hidden="true">
          <span>少</span>
          <i v-for="level in [0, 1, 2, 3, 4]" :key="level" class="legend-cell" :style="{ background: colorForLevel(level) }" />
          <span>多</span>
        </div>
        <button type="button" class="project-heatmap-refresh" title="刷新活动统计" aria-label="刷新活动统计" :disabled="loading" @click="load">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8 8 0 1 0-2.3 6.3M20 5v6h-6"/></svg>
        </button>
      </div>
    </header>

    <div v-if="loading" class="project-heatmap-state">正在统计活动…</div>
    <div v-else-if="error" class="project-heatmap-state is-error">{{ error }}</div>
    <template v-else>
      <div class="project-heatmap-grid" :class="{ 'is-fixed': cellSize, 'is-compact': compact }" :style="{ gridTemplateColumns: cellSize ? `18px repeat(${weeks.length}, ${cellSize}px)` : `20px repeat(${weeks.length}, minmax(0, 1fr))` }">
        <span
          v-for="label in monthLabels"
          :key="`m-${label.week}`"
          class="month-label"
          :style="{ gridColumn: 2 + label.week, gridRow: 1 }"
        >{{ label.label }}</span>
        <span
          v-for="(label, index) in WEEKDAY_LABELS"
          :key="`d-${index}`"
          class="weekday-label"
          :style="{ gridColumn: 1, gridRow: 2 + index }"
        >{{ label }}</span>
        <span
          v-for="cell in cells"
          :key="cell.date"
          class="project-heatmap-cell"
          :class="{ 'is-today': cell.isToday, 'is-future': cell.future }"
          :style="{ gridColumn: 2 + cell.week, gridRow: 2 + cell.day, background: colorOf(cell.count) }"
          :tabindex="cell.future ? -1 : 0"
          role="img"
          :aria-label="cell.ariaLabel"
          @mouseenter="handleEnter(cell, $event)"
          @mouseleave="handleLeave"
          @focus="handleEnter(cell, $event)"
          @blur="handleLeave"
        />
      </div>

      <Transition name="ph-tip">
        <div v-if="hovered" class="project-heatmap-tooltip" :class="{ 'is-below': hovered.below }" :style="tooltipStyle">
          <div class="tooltip-date">{{ hovered.displayDate }}</div>
          <div class="tooltip-count" :class="{ 'is-empty': !hovered.count }">{{ hovered.count ? `${formatTokens(hovered.count)} tokens` : '无用量' }}</div>
        </div>
      </Transition>

      <p v-if="!totals.total" class="project-heatmap-note">近 {{ days }} 天还没有 token 用量。</p>
      <div v-if="compact" class="project-heatmap-foot" aria-hidden="true">
        <span>少</span>
        <i v-for="level in [0, 1, 2, 3, 4]" :key="level" :style="{ background: colorForLevel(level) }"></i>
        <span>多</span>
      </div>
    </template>
  </section>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { errorMessage } from '../stores/project-store'
import { formatTokens } from '../utils/token-usage.mjs'

const props = defineProps({
  projectId: { type: Number, required: true },
  days: { type: Number, default: 365 },
  compact: { type: Boolean, default: false },
  cellSize: { type: Number, default: 0 }
})

const api = window.electronAPI
const usage = ref(null)
const loading = ref(true)
const error = ref('')
const cardRef = ref(null)
const hovered = ref(null)
let unsubscribe = null
let reloadTimer = null

const WEEKDAY_LABELS = ['一', '', '三', '', '五', '', '']
const WEEKDAY_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
const COLOR_MIX = [0, 16, 34, 56, 80]
const LEVEL_NAMES = ['无活动', '少量', '一般', '较多', '密集']

const pad = value => String(value).padStart(2, '0')
const keyOf = date => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
const addDays = (date, count) => {
  const next = new Date(date)
  next.setDate(next.getDate() + count)
  return next
}
const startOfWeek = date => {
  const next = new Date(date)
  next.setDate(next.getDate() - ((next.getDay() + 6) % 7))
  return next
}
const displayDate = date => `${date.getMonth() + 1}月${date.getDate()}日 ${WEEKDAY_NAMES[date.getDay()]}`

const today = new Date()
today.setHours(0, 0, 0, 0)
const todayKey = keyOf(today)

const dataMap = computed(() => {
  const map = new Map()
  for (const item of usage.value?.days || []) {
    if (item?.day) map.set(item.day, Number(item.tokens) || 0)
  }
  return map
})

const weeks = computed(() => {
  const start = addDays(today, -(Math.max(1, props.days) - 1))
  let cursor = startOfWeek(start)
  const result = []
  while (cursor <= today) {
    const week = []
    for (let day = 0; day < 7; day++) {
      const date = addDays(cursor, day)
      const key = keyOf(date)
      const future = key > todayKey
      const count = future ? 0 : dataMap.value.get(key) || 0
      week.push({
        date: key,
        displayDate: displayDate(date),
        count,
        future,
        isToday: key === todayKey,
        week: result.length,
        day,
        ariaLabel: `${key}，${formatTokens(count)} tokens`
      })
    }
    result.push(week)
    cursor = addDays(cursor, 7)
  }
  return result
})

const cells = computed(() => weeks.value.flat())
const totals = computed(() => {
  let total = 0
  let today = 0
  let peak = 0
  let activeDays = 0
  for (const cell of cells.value) {
    if (!cell.count) continue
    total += cell.count
    activeDays += 1
    if (cell.count > peak) peak = cell.count
    if (cell.isToday) today = cell.count
  }
  return { total, today, peak, activeDays }
})

const maxCount = computed(() => Math.max(1, ...cells.value.map(cell => cell.count || 0)))

const levelOf = count => {
  if (!count) return 0
  if (maxCount.value <= 1) return 4
  const ratio = Math.log(count + 1) / Math.log(maxCount.value + 1)
  if (ratio <= 0.25) return 1
  if (ratio <= 0.5) return 2
  if (ratio <= 0.75) return 3
  return 4
}

const colorForLevel = level => {
  if (!level) return 'var(--bm-bg-hover, #efedea)'
  return `color-mix(in srgb, var(--bm-accent-teal, #0f7b6c) ${COLOR_MIX[level]}%, var(--bm-bg-card, #fff))`
}

const colorOf = count => colorForLevel(levelOf(count))

const monthLabels = computed(() => {
  const labels = []
  let lastMonth = -1
  weeks.value.forEach((week, index) => {
    const month = Number(week[0].date.slice(5, 7)) - 1
    if (month === lastMonth) return
    lastMonth = month
    if (labels.length && index - labels[labels.length - 1].week < 3) return
    labels.push({ week: index, label: `${month + 1}月` })
  })
  return labels
})

const tooltipStyle = computed(() => {
  if (!hovered.value) return {}
  return { left: `${hovered.value.x}px`, top: `${hovered.value.y}px` }
})

const handleEnter = (cell, event) => {
  if (!cell || cell.future) { hovered.value = null; return }
  const card = cardRef.value?.getBoundingClientRect()
  const rect = event.currentTarget.getBoundingClientRect()
  if (!card) return
  const rawX = rect.left + rect.width / 2 - card.left
  const below = rect.top - card.top < 56
  hovered.value = {
    ...cell,
    below,
    x: Math.min(Math.max(rawX, 78), Math.max(78, card.width - 78)),
    y: below ? rect.bottom - card.top + 6 : rect.top - card.top - 8
  }
}

const handleLeave = () => { hovered.value = null }

async function load() {
  loading.value = true
  error.value = ''
  try {
    usage.value = await api.chatTokenUsage(props.projectId)
  } catch (failure) {
    usage.value = null
    error.value = errorMessage(failure)
  } finally {
    loading.value = false
  }
}

function scheduleReload() {
  clearTimeout(reloadTimer)
  reloadTimer = setTimeout(load, 400)
}

onMounted(() => {
  load()
  unsubscribe = api.onChatIndex?.(scheduleReload)
})
onBeforeUnmount(() => {
  unsubscribe?.()
  clearTimeout(reloadTimer)
})
watch(() => [props.projectId, props.days], load)
</script>

<style scoped>
.project-heatmap {
  position: relative;
  width: 100%;
  font-family: var(--bm-font-ui);
}
.project-heatmap-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 14px;
  margin-bottom: 11px;
  flex-wrap: wrap;
}
.project-heatmap-summary { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
.project-heatmap-total { color: var(--bm-text-secondary); font-size: 11.5px; }
.project-heatmap-total strong { color: var(--bm-text-primary); font-size: 14px; font-weight: 650; font-variant-numeric: tabular-nums; }
.project-heatmap-breakdown { color: var(--bm-text-muted); font-size: 10.5px; }
.project-heatmap-actions { display: flex; align-items: center; gap: 10px; }
.project-heatmap-legend { display: flex; align-items: center; gap: 3px; color: var(--bm-text-muted); font-size: 10px; }
.legend-cell { width: 9px; height: 9px; border-radius: 2px; box-shadow: inset 0 0 0 1px var(--bm-border-subtle); }
.project-heatmap-refresh {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 1px solid var(--bm-border-subtle);
  border-radius: 50%;
  background: transparent;
  color: var(--bm-text-muted);
  transition: color .15s ease, border-color .15s ease, background .15s ease;
}
.project-heatmap-refresh:hover { color: var(--bm-accent-blue); border-color: var(--bm-border-strong); background: var(--bm-bg-hover); }
.project-heatmap-refresh:disabled { opacity: .5; cursor: default; }
.project-heatmap-refresh svg { width: 13px; height: 13px; }
.project-heatmap-state { padding: 18px 0; color: var(--bm-text-muted); font-size: 12px; }
.project-heatmap-state.is-error { color: var(--bm-accent-danger); }
.project-heatmap-grid { display: grid; grid-template-rows: 14px repeat(7, auto); gap: 3px; align-items: center; }
.project-heatmap-grid.is-fixed { grid-template-rows: 12px repeat(7, auto); gap: 2px; justify-content: start; }
.project-heatmap-grid.is-compact { grid-template-rows: 12px repeat(7, auto); gap: 2px; }
.month-label { align-self: end; color: var(--bm-text-muted); font-size: 9.5px; line-height: 1; white-space: nowrap; justify-self: start; }
.weekday-label { display: flex; align-items: center; color: var(--bm-text-muted); font-size: 9.5px; line-height: 1; }
.project-heatmap-cell {
  width: 100%;
  aspect-ratio: 1;
  border-radius: 2px;
  box-shadow: inset 0 0 0 1px var(--bm-border-subtle);
  cursor: default;
  transition: transform 100ms ease, box-shadow 100ms ease;
}
.project-heatmap-cell:hover,
.project-heatmap-cell:focus-visible {
  transform: scale(1.18);
  box-shadow: 0 0 0 1px var(--bm-bg-card), 0 0 0 2px var(--bm-border-strong);
  outline: none;
  z-index: 2;
}
.project-heatmap-cell.is-today { box-shadow: inset 0 0 0 1px var(--bm-text-secondary), 0 0 0 1px var(--bm-bg-card); }
.project-heatmap-cell.is-future { opacity: .5; }
.project-heatmap-tooltip {
  position: absolute;
  z-index: 6;
  min-width: 142px;
  padding: 8px 10px;
  border: 1px solid var(--bm-border-default);
  border-radius: 7px;
  background: var(--bm-bg-card);
  box-shadow: var(--bm-shadow-md);
  pointer-events: none;
  transform: translate(-50%, -100%);
}
.project-heatmap-tooltip.is-below { transform: translate(-50%, 0); }
.tooltip-date { color: var(--bm-text-primary); font-size: 11px; font-weight: 600; }
.tooltip-count { margin-top: 2px; color: var(--bm-text-secondary); font-size: 10.5px; }
.tooltip-count.is-empty { color: var(--bm-text-muted); }
.project-heatmap-note { margin: 9px 0 0; color: var(--bm-text-muted); font-size: 10.5px; }
.project-heatmap-foot { display: flex; align-items: center; gap: 3px; margin-top: 8px; padding-left: 18px; color: var(--bm-text-tertiary); font-size: 9px; }
.project-heatmap-foot i { width: 9px; height: 9px; border-radius: 2px; box-shadow: inset 0 0 0 1px var(--bm-border-subtle); }
.ph-tip-enter-active, .ph-tip-leave-active { transition: opacity .12s ease, transform .12s ease; }
.ph-tip-enter-from, .ph-tip-leave-to { opacity: 0; }
</style>
