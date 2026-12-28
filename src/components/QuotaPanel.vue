<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import QuotaSettingsDialog from './QuotaSettingsDialog.vue'
import ArcRing from '../paper-watch/components/ArcRing.vue'
import { useProjectStore } from '../stores/project-store'
import { providerIcon, thirdPartyIcon } from '../utils/provider-icons.mjs'
import { assignArchiveIcons } from '../utils/archive-icons.mjs'

const api = window.electronAPI
const projectStore = useProjectStore()
const quotas = ref(null)
const error = ref('')
const loading = ref(false)
const now = ref(Date.now())
const settingsDialog = ref(null)
const spendDialog = ref(null)
const archiveFlipped = ref(false)
const archiveRange = ref('30d')
const archiveHover = ref(-1)
const DEFAULT_REFRESH_MS = 5 * 60 * 1000
let refreshMs = DEFAULT_REFRESH_MS
let refreshTimer = null
let tickTimer = null
const todayUsage = ref({})
let todayUsageSerial = 0

const FORMAL_COLORS = ['#2e6e8e', '#4d8fae', '#80b3c8', '#b6d3de']
const FORMAL_REST_COLOR = '#d9e4e8'
const EXPLORE_COLORS = ['#b87827', '#d19a4d', '#e5c28e']
const EXPLORE_REST_COLOR = '#edd8b8'
const HUB_COLOR = '#3f7d6a'

function isExploring(project) {
  return project.explore_state === 'exploring' || (project.status === '探索中' && project.explore_state !== 'failed')
}
function tokenText(value) {
  const size = Math.max(0, Number(value) || 0)
  if (size >= 1000000) return `${(size / 1000000).toFixed(2).replace(/\.?0+$/, '')}M`
  if (size >= 1000) return `${Math.round(size / 1000)}K`
  return String(Math.round(size))
}
function sharePercent(value, total) {
  if (!total) return '0%'
  return `${((Number(value) || 0) / total * 100).toFixed(1).replace(/\.0$/, '')}%`
}
function groupRows(groupKey, items, colors, restColor) {
  const top = items.slice(0, 4)
  const rest = items.slice(4)
  const rows = top.map((item, index) => ({
    key: `${groupKey}-${item.id}`,
    name: item.name,
    tokens: item.tokens,
    color: colors[index % colors.length]
  }))
  if (rest.length) {
    rows.push({
      key: `${groupKey}-rest`,
      name: `其余 ${rest.length} 个项目`,
      tokens: rest.reduce((sum, item) => sum + item.tokens, 0),
      color: restColor
    })
  }
  return rows
}
const todayStats = computed(() => {
  const visible = projectStore.projects.filter(project => project.explore_state !== 'failed')
  const items = visible.map(project => ({
    id: project.id,
    name: project.name,
    tokens: Number(todayUsage.value[project.id]) || 0,
    exploring: isExploring(project)
  }))
  const formalAll = items.filter(item => !item.exploring)
  const exploreAll = items.filter(item => item.exploring)
  const formalItems = formalAll.filter(item => item.tokens > 0).sort((a, b) => b.tokens - a.tokens)
  const exploreItems = exploreAll.filter(item => item.tokens > 0).sort((a, b) => b.tokens - a.tokens)
  const formalTotal = formalItems.reduce((sum, item) => sum + item.tokens, 0)
  const exploreTotal = exploreItems.reduce((sum, item) => sum + item.tokens, 0)
  // 主页 AI 对话（大总管，projectId 0 / is_hub=1）也计入今日消耗。
  const hubTotal = Math.max(0, Number(todayUsage.value.hub) || 0)
  const total = formalTotal + exploreTotal + hubTotal
  const formalRows = groupRows('formal', formalItems, FORMAL_COLORS, FORMAL_REST_COLOR)
  const exploreRows = groupRows('explore', exploreItems, EXPLORE_COLORS, EXPLORE_REST_COLOR)
  const hubRows = hubTotal > 0 ? [{ key: 'hub-ai', name: '主页 AI 对话', tokens: hubTotal, color: HUB_COLOR }] : []
  const segments = [...formalRows, ...exploreRows, ...hubRows].map(row => ({
    ...row,
    width: total > 0 ? (row.tokens / total) * 100 : 0
  }))
  return {
    total,
    formalTotal,
    exploreTotal,
    hubTotal,
    formalRows,
    exploreRows,
    hubRows,
    segments,
    formalCount: formalAll.length,
    formalActive: formalItems.length,
    exploreCount: exploreAll.length,
    exploreActive: exploreItems.length
  }
})

async function loadTodayUsage() {
  const request = ++todayUsageSerial
  if (!api?.chatTokenUsage) return
  try {
    if (!projectStore.projects.length) await projectStore.load()
    const visible = projectStore.projects.filter(project => project.explore_state !== 'failed')
    const entries = await Promise.all(visible.map(async project => {
      try {
        const usage = await api.chatTokenUsage(project.id)
        return [project.id, Number(usage?.today) || 0]
      } catch {
        return [project.id, 0]
      }
    }))
    let hubToday = 0
    try {
      const hubUsage = await api.chatTokenUsage(0)
      hubToday = Number(hubUsage?.today) || 0
    } catch { hubToday = 0 }
    if (request !== todayUsageSerial) return
    todayUsage.value = { ...Object.fromEntries(entries), hub: hubToday }
  } catch {
    if (request === todayUsageSerial) todayUsage.value = {}
  }
}
watch(
  () => projectStore.projects.map(project => `${project.id}:${project.name}:${project.status}:${project.explore_state || ''}`).join('|'),
  () => { loadTodayUsage() }
)

const providers = computed(() => (quotas.value?.providers || []).filter(item => item.status !== 'notConfigured'))
const showPanel = computed(() => Boolean(error.value) || loading.value || Boolean(quotas.value))
const updatedLabel = computed(() => {
  const time = quotas.value?.updatedAt ? new Date(quotas.value.updatedAt) : null
  if (!time || Number.isNaN(time.getTime())) return ''
  return `更新于 ${time.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })}`
})

async function load() {
  if (!api?.readQuotas || loading.value) return
  loading.value = true
  loadTodayUsage()
  try {
    const result = await api.readQuotas()
    quotas.value = result
    error.value = ''
    const next = Number(result?.refreshMs)
    if (Number.isFinite(next) && next > 0 && next !== refreshMs) {
      refreshMs = next
      scheduleRefresh()
    }
  } catch (failure) {
    error.value = failure?.message || '读取额度失败'
  } finally {
    loading.value = false
  }
}

function scheduleRefresh() {
  if (refreshTimer) clearInterval(refreshTimer)
  refreshTimer = setInterval(load, refreshMs)
}

function leftPercent(window) {
  const value = Number(window?.remainingPercent)
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(100, Math.round(value)))
}

function resetLabel(iso) {
  if (!iso) return ''
  const remaining = Date.parse(iso) - now.value
  if (!Number.isFinite(remaining)) return ''
  if (remaining <= 0) return '已重置'
  const minutes = Math.ceil(remaining / 60000)
  const days = Math.floor(minutes / 1440)
  const hours = Math.floor((minutes % 1440) / 60)
  const rest = minutes % 60
  if (days > 0) return `重置 ${days}d ${hours}h`
  if (hours > 0) return rest ? `重置 ${hours}h ${rest}m` : `重置 ${hours}h`
  return `重置 ${rest}m`
}

function money(balance) {
  const amount = Number(balance?.amount)
  if (!Number.isFinite(amount)) return ''
  const currency = String(balance?.currency || '').toUpperCase()
  const symbols = { USD: '$', CNY: '¥', EUR: '€', GBP: '£', HKD: 'HK$', TWD: 'NT$' }
  const text = amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return symbols[currency] ? `${symbols[currency]}${text}` : `${text} ${currency}`
}

function onVisibilityChange() {
  if (document.visibilityState === 'visible') load()
}

function iconFor(item) {
  return item.adapter ? thirdPartyIcon(item.adapter) : providerIcon(item.providerId)
}

function openSettings() {
  settingsDialog.value?.open()
}

function hasSpendDetail(item) {
  const balance = item?.balance
  return Boolean(balance && (balance.last7Spend != null || balance.last30Spend != null || balance.todaySpend != null))
}

const PROVIDER_COLORS = { kimi: '#37352f', thirdparty: '#2f86eb', codex: '#2a9d8f', deepseek: '#6f6be8' }

function providerColor(item) {
  return PROVIDER_COLORS[String(item?.id || '').split(':')[0]] || '#64748b'
}

const CURRENCY_SYMBOLS = { USD: '$', CNY: '¥', EUR: '€', GBP: '£', HKD: 'HK$', TWD: 'NT$' }

function compactTokens(value) {
  const number = Math.max(0, Number(value) || 0)
  if (number >= 1e12) return `${(number / 1e12).toFixed(2).replace(/\.?0+$/, '')}T`
  if (number >= 1e9) return `${(number / 1e9).toFixed(2).replace(/\.?0+$/, '')}B`
  if (number >= 1e6) return `${(number / 1e6).toFixed(1).replace(/\.0$/, '')}M`
  if (number >= 1e3) return `${(number / 1e3).toFixed(1).replace(/\.0$/, '')}K`
  return String(Math.round(number))
}

function compactMoney(value, currency) {
  const amount = Number(value) || 0
  const symbol = CURRENCY_SYMBOLS[String(currency || '').toUpperCase()] || ''
  const abs = Math.abs(amount)
  if (abs >= 10000) return `${symbol}${(amount / 1000).toFixed(1).replace(/\.0$/, '')}k`
  if (abs >= 1000) return `${symbol}${(amount / 1000).toFixed(1).replace(/\.0$/, '')}k`
  if (abs >= 100) return `${symbol}${Math.round(amount)}`
  return `${symbol}${amount.toFixed(2).replace(/\.00$/, '')}`
}

function formatMoneyExact(amount, currency) {
  const value = Number(amount) || 0
  const symbol = CURRENCY_SYMBOLS[String(currency || '').toUpperCase()] || ''
  const digits = Math.abs(value) >= 100 ? 1 : 2
  return `${symbol}${value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`
}

function toggleArchive() {
  archiveFlipped.value = !archiveFlipped.value
  archiveHover.value = -1
}

const archive = computed(() => quotas.value?.archive || null)

const archiveRingEntries = computed(() => {
  const data = archive.value
  if (!data) return []
  const clients = (data.clients || []).filter(client => client.value > 0)
  const icons = assignArchiveIcons(clients.map(client => client.key))
  return clients.map(client => ({ key: client.key, label: client.label, value: client.value, color: client.color, icon: icons[client.key] || 'book' }))
})

function archiveFormat(value) {
  const data = archive.value
  if (!data) return ''
  return data.metric === 'currency' ? compactMoney(value, 'USD') : compactTokens(value)
}

const archiveRingLabel = computed(() => (archive.value?.metric === 'currency' ? '档案支出' : '档案用量'))

const archiveRingUnit = computed(() => {
  const data = archive.value
  return data ? `${data.days} 天 · ${data.sessions} 会话` : ''
})

const archiveDateRange = computed(() => {
  const data = archive.value
  return data ? `${data.firstDay} → ${data.lastDay} · ${data.days} 天` : ''
})

function setArchiveRange(range) {
  archiveRange.value = range
  archiveHover.value = -1
}

const archivePoints = computed(() => {
  const data = archive.value
  if (!data) return []
  const raw = archiveRange.value === 'all' ? data.rhythm?.all : data.rhythm?.month
  return (raw || []).map(point => {
    const byClient = point.byClient || {}
    const segments = (data.clients || [])
      .map(client => ({ key: client.key, color: client.color, value: Number(byClient[client.key]) || 0 }))
      .filter(segment => segment.value > 0)
    const total = segments.reduce((sum, segment) => sum + segment.value, 0)
    return { date: point.date, label: point.label || String(point.date || '').slice(5), total, segments }
  })
})

const archiveMax = computed(() => Math.max(0.000001, ...archivePoints.value.map(point => point.total)))

function archiveSegmentStyle(segment) {
  const height = ((Number(segment.value) || 0) / archiveMax.value) * 100
  return { height: `${Math.max(0.6, height)}%`, background: segment.color }
}

const archiveReadout = computed(() => {
  const points = archivePoints.value
  if (!points.length) return ''
  const hovered = archiveHover.value >= 0 ? points[archiveHover.value] : null
  if (hovered) return `${hovered.label} · ${archiveFormat(hovered.total)}`
  const sum = points.reduce((total, point) => total + point.total, 0)
  return archiveRange.value === 'all' ? `合计 ${archiveFormat(sum)}` : `日均 ${archiveFormat(sum / points.length)}`
})

function archivePointTitle(point) {
  const range = archiveRange.value === 'all' ? `${point.date} 起 7 天` : point.date
  return `${range} · ${archiveFormat(point.total)}`
}

function openSpend(item) {
  if (!hasSpendDetail(item)) return
  spendDialog.value = item
}

function closeSpend() {
  spendDialog.value = null
}

function spendMoney(item, amount) {
  return money({ amount, currency: item?.balance?.currency })
}

const spendMax = computed(() => {
  const days = spendDialog.value?.balance?.dailySpend || []
  return Math.max(0.000001, ...days.map(day => Number(day.amount) || 0))
})

function spendBarStyle(day) {
  const amount = Number(day.amount) || 0
  if (amount <= 0) return { height: '2px', opacity: 0.35 }
  return { height: `${Math.max(4, (amount / spendMax.value) * 100)}%` }
}

function spendSourceLabel(item) {
  if (item?.balance?.spendSource === 'api') return '来自 Sub2API 用量统计 · 按本地自然日汇总'
  return `按余额快照差值估算${trackingLabel(item)}`
}

function trackingLabel(item) {
  const iso = item?.balance?.trackingSince
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return ` · 自 ${y}-${m}-${d} 起记录`
}

function onKeydown(event) {
  if (event.key === 'Escape' && spendDialog.value) spendDialog.value = null
}

onMounted(() => {
  load()
  scheduleRefresh()
  tickTimer = setInterval(() => { now.value = Date.now() }, 30000)
  document.addEventListener('visibilitychange', onVisibilityChange)
  document.addEventListener('keydown', onKeydown)
})

onBeforeUnmount(() => {
  if (refreshTimer) clearInterval(refreshTimer)
  if (tickTimer) clearInterval(tickTimer)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  document.removeEventListener('keydown', onKeydown)
})
</script>

<template>
  <div v-if="showPanel" class="bp-quota-shell" :class="{ 'is-flipped': archiveFlipped }">
    <div class="bp-quota-flip-inner">
      <section class="bp-quota bp-quota-front" aria-label="额度" :inert="archiveFlipped ? true : undefined">
        <header class="bp-quota-head">
          <h2>额度</h2>
          <span v-if="updatedLabel" class="bp-quota-updated">{{ updatedLabel }}</span>
          <span class="bp-quota-actions">
            <button type="button" class="bp-quota-archive-btn" title="翻转查看 Token Monitor 档案" @click="toggleArchive">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h11a4 4 0 0 1 4 4v1"/><path d="m15 4 4 3-4 3"/><path d="M20 17H9a4 4 0 0 1-4-4v-1"/><path d="m9 20-4-3 4-3"/></svg>
              <span>Token 档案</span>
            </button>
            <button type="button" class="bp-quota-refresh" :class="{ 'is-loading': loading }" :disabled="loading" :aria-label="loading ? '正在刷新额度' : '刷新额度'" :title="loading ? '正在刷新…' : '刷新额度'" @click="load">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 5v6h-6"/></svg>
            </button>
            <button type="button" class="bp-quota-settings" aria-label="额度设置" title="额度设置" @click="openSettings">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1 1.55V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.1-1.55 1.7 1.7 0 0 0-1.88.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.7 1.7 0 0 0 .34-1.87 1.7 1.7 0 0 0-1.55-1H3a2 2 0 1 1 0-4h.09a1.7 1.7 0 0 0 1.55-1.1 1.7 1.7 0 0 0-.34-1.88l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34H9a1.7 1.7 0 0 0 1-1.55V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1 1.55 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87V9a1.7 1.7 0 0 0 1.55 1H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51 1Z"/></svg>
            </button>
          </span>
        </header>

        <p v-if="error" class="bp-quota-error" role="alert">{{ error }}</p>
        <p v-else-if="loading && !quotas" class="bp-quota-loading">正在读取额度…</p>
        <p v-else-if="quotas && quotas.limitsEnabled === false" class="bp-quota-empty">额度面板已关闭，可在右上角设置中重新开启。</p>
        <p v-else-if="quotas && !providers.length" class="bp-quota-empty">还没有配置额度来源，点右上角设置添加。</p>

        <div v-if="todayStats.total" class="bp-today" aria-label="今日消耗分布">
          <div class="bp-today-head">
            <span class="bp-today-title">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 19V5M4 19h16"/><path d="M8 15v-4M12 15V7M16 15v-6"/></svg>
              今日消耗
            </span>
            <span class="bp-today-total"><strong>{{ tokenText(todayStats.total) }}</strong><small>tokens</small></span>
            <span class="bp-today-summary">
              <span class="bp-today-grp"><i class="bp-today-dot formal"></i>正式 <b>{{ tokenText(todayStats.formalTotal) }} · {{ sharePercent(todayStats.formalTotal, todayStats.total) }}</b></span>
              <span class="bp-today-grp"><i class="bp-today-dot explore"></i>探索 <b>{{ tokenText(todayStats.exploreTotal) }} · {{ sharePercent(todayStats.exploreTotal, todayStats.total) }}</b></span>
              <span class="bp-today-grp"><i class="bp-today-dot hub"></i>主页 <b>{{ tokenText(todayStats.hubTotal) }} · {{ sharePercent(todayStats.hubTotal, todayStats.total) }}</b></span>
            </span>
          </div>
          <div class="bp-today-stack" role="img" :aria-label="`今日共 ${tokenText(todayStats.total)} tokens，正式项目 ${sharePercent(todayStats.formalTotal, todayStats.total)}，探索中 ${sharePercent(todayStats.exploreTotal, todayStats.total)}，主页 AI 对话 ${sharePercent(todayStats.hubTotal, todayStats.total)}`">
            <i v-for="segment in todayStats.segments" :key="segment.key" :style="{ width: `${segment.width}%`, background: segment.color }" :title="`${segment.name} · ${tokenText(segment.tokens)} · ${sharePercent(segment.tokens, todayStats.total)}`"></i>
          </div>
          <div class="bp-today-cols">
            <div class="bp-today-col">
              <div class="bp-today-colhead"><i class="bp-today-dot formal"></i>正式项目<em>{{ todayStats.formalCount }} 个 · {{ todayStats.formalActive }} 个有消耗</em></div>
              <div class="bp-today-legend">
                <div v-for="row in todayStats.formalRows" :key="row.key" class="bp-today-row">
                  <i class="bp-today-sw" :style="{ background: row.color }"></i>
                  <span class="bp-today-name" :title="row.name">{{ row.name }}</span>
                  <span class="bp-today-tok">{{ tokenText(row.tokens) }}</span>
                  <span class="bp-today-pc">{{ sharePercent(row.tokens, todayStats.total) }}</span>
                </div>
                <div v-if="!todayStats.formalRows.length" class="bp-today-row is-empty">今日暂无消耗</div>
              </div>
            </div>
            <div class="bp-today-col">
              <div class="bp-today-colhead"><i class="bp-today-dot explore"></i>探索中<em>{{ todayStats.exploreCount }} 个 · {{ todayStats.exploreActive }} 个有消耗</em></div>
              <div class="bp-today-legend">
                <div v-for="row in todayStats.exploreRows" :key="row.key" class="bp-today-row">
                  <i class="bp-today-sw" :style="{ background: row.color }"></i>
                  <span class="bp-today-name" :title="row.name">{{ row.name }}</span>
                  <span class="bp-today-tok">{{ tokenText(row.tokens) }}</span>
                  <span class="bp-today-pc">{{ sharePercent(row.tokens, todayStats.total) }}</span>
                </div>
                <div v-if="!todayStats.exploreRows.length" class="bp-today-row is-empty">今日暂无消耗</div>
              </div>
            </div>
            <div class="bp-today-col">
              <div class="bp-today-colhead"><i class="bp-today-dot hub"></i>主页 AI<em>{{ todayStats.hubTotal ? '1 个对话 · 有消耗' : '暂无' }}</em></div>
              <div class="bp-today-legend">
                <div v-for="row in todayStats.hubRows" :key="row.key" class="bp-today-row">
                  <i class="bp-today-sw" :style="{ background: row.color }"></i>
                  <span class="bp-today-name" :title="row.name">{{ row.name }}</span>
                  <span class="bp-today-tok">{{ tokenText(row.tokens) }}</span>
                  <span class="bp-today-pc">{{ sharePercent(row.tokens, todayStats.total) }}</span>
                </div>
                <div v-if="!todayStats.hubRows.length" class="bp-today-row is-empty">今日暂无消耗</div>
              </div>
            </div>
          </div>
        </div>

        <div v-if="providers.length" class="bp-quota-grid">
          <article
            v-for="item in providers"
            :key="item.id"
            class="bp-quota-card"
            :class="{ 'is-clickable': hasSpendDetail(item) }"
            :data-provider="item.id.split(':')[0]"
            :role="hasSpendDetail(item) ? 'button' : undefined"
            :tabindex="hasSpendDetail(item) ? 0 : undefined"
            :aria-label="hasSpendDetail(item) ? `${item.name} 消耗明细` : undefined"
            @click="openSpend(item)"
            @keydown.enter="openSpend(item)"
            @keydown.space.prevent="openSpend(item)"
          >
            <header class="bp-quota-card-head">
              <span class="bp-quota-name"><img class="bp-quota-icon" :src="iconFor(item)" alt="" />{{ item.name }}</span>
              <span v-if="item.plan" class="bp-quota-plan">{{ item.plan }}</span>
            </header>

            <p v-if="item.error" class="bp-quota-card-error">{{ item.error }}</p>
            <template v-else-if="item.windows.length || item.balance">
              <div v-for="window in item.windows" :key="window.kind" class="bp-quota-window">
                <p class="bp-quota-line"><span>{{ window.label }}</span><strong>{{ leftPercent(window) }}% left</strong></p>
                <span class="bp-quota-bar" role="img" :aria-label="`${window.label} 剩余 ${leftPercent(window)}%`"><i :style="{ width: `${leftPercent(window)}%` }"></i></span>
                <p v-if="resetLabel(window.resetsAt)" class="bp-quota-reset">{{ resetLabel(window.resetsAt) }}</p>
              </div>
              <div v-if="item.balance" class="bp-quota-balance">
                <span>Balance</span><strong>{{ money(item.balance) }}</strong>
              </div>
              <div v-if="item.balance && item.balance.todaySpend != null" class="bp-quota-spend">
                <span>今日消耗</span><strong>{{ money({ amount: item.balance.todaySpend, currency: item.balance.currency }) }}</strong>
              </div>
            </template>
            <p v-else class="bp-quota-card-error">暂无额度数据</p>
          </article>
        </div>

        <QuotaSettingsDialog ref="settingsDialog" @saved="load" />

        <Teleport to="body">
          <div v-if="spendDialog" class="bp-spend-overlay" @click.self="closeSpend">
            <div class="bp-spend-modal" role="dialog" aria-modal="true" :aria-label="`${spendDialog.name} 消耗明细`" :style="{ '--bp-quota-color': providerColor(spendDialog) }">
              <header class="bp-spend-head">
                <span class="bp-quota-name"><img class="bp-quota-icon" :src="iconFor(spendDialog)" alt="" />{{ spendDialog.name }}</span>
                <span v-if="spendDialog.plan" class="bp-quota-plan">{{ spendDialog.plan }}</span>
                <button type="button" class="bp-spend-close" aria-label="关闭" @click="closeSpend">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>
                </button>
              </header>
              <div class="bp-spend-stats">
                <div class="bp-spend-stat">
                  <span>今日消耗</span>
                  <strong>{{ spendMoney(spendDialog, spendDialog.balance.todaySpend ?? 0) }}</strong>
                </div>
                <div class="bp-spend-stat">
                  <span>过去 7 天</span>
                  <strong>{{ spendMoney(spendDialog, spendDialog.balance.last7Spend ?? spendDialog.balance.weekSpend ?? 0) }}</strong>
                </div>
                <div class="bp-spend-stat">
                  <span>过去 30 天</span>
                  <strong>{{ spendMoney(spendDialog, spendDialog.balance.last30Spend ?? 0) }}</strong>
                </div>
              </div>
              <div v-if="spendDialog.balance.dailySpend?.length" class="bp-spend-chart" role="img" aria-label="近 30 天每日消耗">
                <i
                  v-for="day in spendDialog.balance.dailySpend"
                  :key="day.date"
                  :style="spendBarStyle(day)"
                  :title="`${day.date} · ${spendMoney(spendDialog, day.amount)}`"
                ></i>
              </div>
              <p class="bp-spend-note">{{ spendSourceLabel(spendDialog) }}</p>
            </div>
          </div>
        </Teleport>
      </section>

      <section class="bp-quota bp-quota-back" aria-label="Token Monitor 档案" :inert="!archiveFlipped ? true : undefined">
        <header class="bp-quota-head">
          <h2>Token 档案</h2>
          <span v-if="archive" class="bp-quota-updated">{{ archiveDateRange }}</span>
          <span class="bp-quota-actions">
            <button type="button" class="bp-quota-archive-btn" title="返回额度" @click="toggleArchive">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 7H9a4 4 0 0 0-4 4v1"/><path d="m9 4-4 3 4 3"/><path d="M4 17h11a4 4 0 0 0 4-4v-1"/><path d="m15 20 4-3-4-3"/></svg>
              <span>返回额度</span>
            </button>
          </span>
        </header>

        <template v-if="archive">
          <div class="bp-archive-body">
            <div class="bp-archive-ring">
              <ArcRing
                :entries="archiveRingEntries"
                :base-label="archiveRingLabel"
                :base-unit="archiveRingUnit"
                :format-value="archiveFormat"
                aria-label="Token Monitor 档案按客户端支出环形图"
              />
            </div>
            <div class="bp-archive-main">
              <div class="bp-archive-stats">
                <div class="bp-archive-stat"><span>累计 Token</span><strong>{{ compactTokens(archive.tokens) }}</strong><em>{{ archive.days }} 天档案</em></div>
                <div class="bp-archive-stat"><span>估算支出</span><strong>{{ compactMoney(archive.cost, 'USD') }}</strong><em>日均 {{ compactMoney(archive.avgDailyCost, 'USD') }}</em></div>
                <div class="bp-archive-stat"><span>日均 Token</span><strong>{{ compactTokens(archive.avgDailyTokens) }}</strong><em>{{ archive.clients.length }} 个客户端</em></div>
                <div class="bp-archive-stat"><span>会话档案</span><strong>{{ Number(archive.sessions).toLocaleString('en-US') }}</strong><em>{{ archive.observations }} 条日记录</em></div>
              </div>
              <div class="bp-archive-rhythm">
                <div class="bp-rhythm-head">
                  <span class="bp-rhythm-title">支出节奏</span>
                  <span class="bp-rhythm-readout">{{ archiveReadout }}</span>
                  <span class="bp-archive-seg" role="tablist" aria-label="时间范围">
                    <button type="button" role="tab" :aria-selected="archiveRange === '30d'" :class="{ on: archiveRange === '30d' }" @click="setArchiveRange('30d')">30 天</button>
                    <button type="button" role="tab" :aria-selected="archiveRange === 'all'" :class="{ on: archiveRange === 'all' }" @click="setArchiveRange('all')">全部</button>
                  </span>
                </div>
                <div class="bp-archive-bars" role="img" aria-label="Token Monitor 档案支出节奏图">
                  <div
                    v-for="(point, index) in archivePoints"
                    :key="point.date"
                    class="bp-archive-bar"
                    :class="{ 'is-hot': archiveHover === index, 'is-empty': !point.total }"
                    :style="{ '--i': index }"
                    :title="archivePointTitle(point)"
                    @mouseenter="archiveHover = index"
                    @mouseleave="archiveHover = -1"
                  >
                    <span v-for="segment in point.segments" :key="segment.key" :style="archiveSegmentStyle(segment)"></span>
                  </div>
                </div>
                <div class="bp-archive-axis">
                  <span>{{ archivePoints[0]?.label || '' }}</span>
                  <span>{{ archivePoints[archivePoints.length - 1]?.label || '' }}</span>
                </div>
              </div>
            </div>
          </div>
        </template>
        <p v-else class="bp-quota-empty">暂无 Token 档案数据</p>
      </section>
    </div>
  </div>
</template>

<style scoped>
.bp-quota-shell { perspective: 1600px; margin: 0; min-width: 0; }
.bp-quota-flip-inner { display: grid; grid-template-columns: minmax(0, 1fr); transform-style: preserve-3d; transition: transform 620ms cubic-bezier(.22, 1, .36, 1); will-change: transform; }
.bp-quota-shell.is-flipped .bp-quota-flip-inner { transform: rotateY(180deg); }
.bp-quota { grid-area: 1 / 1; min-width: 0; margin: 0; padding: 12px 12px 12px; border: 1px solid var(--bm-border-default); border-radius: 8px; background: var(--bm-bg-card); box-shadow: var(--bm-shadow-sm); backface-visibility: hidden; -webkit-backface-visibility: hidden; transition: opacity 0s linear 310ms, visibility 0s linear 310ms; }
.bp-quota-front { opacity: 1; visibility: visible; }
.bp-quota-back { opacity: 0; visibility: hidden; transform: rotateY(180deg); pointer-events: none; }
.bp-quota-shell.is-flipped .bp-quota-front { opacity: 0; visibility: hidden; pointer-events: none; }
.bp-quota-shell.is-flipped .bp-quota-back { opacity: 1; visibility: visible; transform: rotateY(180deg); pointer-events: auto; }
.bp-quota-head { display: flex; align-items: center; gap: 8px; padding-bottom: 8px; }
.bp-quota-head h2 { font-size: 16px; letter-spacing: -.02em; }
.bp-quota-updated { margin-left: auto; color: var(--bm-text-muted); font: 11px var(--bm-font-data); }
.bp-quota-refresh, .bp-quota-settings { display: inline-flex; align-items: center; justify-content: center; width: 22px; height: 22px; padding: 0; margin-left: 0; border: 1px solid transparent; border-radius: 5px; background: transparent; color: var(--bm-text-muted); }
.bp-quota-actions { display: inline-flex; align-items: center; gap: 4px; margin-left: auto; }
.bp-quota-actions .bp-quota-refresh, .bp-quota-actions .bp-quota-settings { margin-left: 0; }
.bp-quota-updated + .bp-quota-actions { margin-left: 0; }
.bp-quota-archive-btn { display: inline-flex; align-items: center; gap: 4px; height: 22px; padding: 0 8px; border: 1px solid var(--bm-border-subtle); border-radius: 999px; background: var(--bm-bg-card); color: var(--bm-text-secondary); font: 10.5px var(--bm-font-data); letter-spacing: -.01em; white-space: nowrap; cursor: pointer; transition: border-color 140ms ease, background 140ms ease, color 140ms ease, transform 200ms cubic-bezier(.34, 1.56, .64, 1); }
.bp-quota-archive-btn:hover { border-color: var(--bm-border-default); background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.bp-quota-archive-btn:active { transform: scale(.95); }
.bp-quota-archive-btn:focus-visible { outline: 2px solid var(--bm-tint-blue, #3f4fc4); outline-offset: 1px; }
.bp-quota-archive-btn svg { width: 11px; height: 11px; }
.bp-quota-refresh:hover, .bp-quota-settings:hover { border-color: var(--bm-border-subtle); background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.bp-quota-refresh svg, .bp-quota-settings svg { width: 13px; height: 13px; }
.bp-quota-refresh.is-loading svg { animation: bp-quota-spin 900ms linear infinite; }
.bp-quota-error { margin: 0 0 8px; color: #dc2626; font-size: 12px; }
.bp-quota-loading { margin: 0; color: var(--bm-text-muted); font-size: 12px; }
.bp-quota-empty { margin: 0; color: var(--bm-text-muted); font-size: 12px; }
.bp-today { margin: 0 0 8px; padding: 8px 12px 8px; border: 1px solid var(--bm-border-subtle); border-radius: 7px; background: color-mix(in srgb, var(--bm-bg-hover) 32%, var(--bm-bg-card)); font-variant-numeric: tabular-nums; }
.bp-today-head { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 8px; margin-bottom: 8px; }
.bp-today-title { display: inline-flex; align-items: center; gap: 4px; color: var(--bm-text-secondary); font-size: 11.5px; font-weight: 650; letter-spacing: .02em; white-space: nowrap; }
.bp-today-title svg { width: 13px; height: 13px; color: var(--bm-text-muted); flex: none; }
.bp-today-total { display: inline-flex; align-items: baseline; gap: 4px; }
.bp-today-total strong { color: var(--bm-text-primary); font: 700 18px/1 var(--bm-font-heading, var(--bm-font-ui)); letter-spacing: -.025em; }
.bp-today-total small { color: var(--bm-text-muted); font: 500 10px var(--bm-font-data); letter-spacing: .01em; }
.bp-today-summary { margin-left: auto; display: flex; align-items: center; gap: 12px; color: var(--bm-text-muted); font: 500 10.5px var(--bm-font-data); white-space: nowrap; }
.bp-today-grp { display: inline-flex; align-items: center; gap: 4px; }
.bp-today-grp b { color: var(--bm-text-secondary); font-weight: 650; }
.bp-today-dot { display: inline-block; width: 6px; height: 6px; border-radius: 2px; flex: none; }
.bp-today-dot.formal { background: #2e6e8e; }
.bp-today-dot.explore { background: #b87827; }
.bp-today-dot.hub { background: #3f7d6a; }
.bp-today-stack { display: flex; height: 8px; gap: 4px; margin-bottom: 8px; overflow: hidden; border-radius: 3px; background: var(--bm-bg-hover); }
.bp-today-stack i { display: block; min-width: 2px; border-radius: 1.5px; transition: width 360ms cubic-bezier(.2, .7, .3, 1); }
.bp-today-cols { display: grid; grid-template-columns: 1fr 1fr 0.8fr; gap: 12px; }
.bp-today-col { min-width: 0; }
.bp-today-colhead { display: flex; align-items: center; gap: 4px; margin-bottom: 4px; color: var(--bm-text-muted); font-size: 10px; font-weight: 650; letter-spacing: .02em; }
.bp-today-colhead em { margin-left: auto; color: var(--bm-text-muted); font: 500 9.5px var(--bm-font-data); font-style: normal; }
.bp-today-legend { display: grid; gap: 4px; }
.bp-today-row { display: flex; align-items: center; gap: 4px; min-width: 0; padding: 4px 0; color: var(--bm-text-secondary); font-size: 10.5px; line-height: 1.35; }
.bp-today-row.is-empty { color: var(--bm-text-muted); font-size: 10.5px; }
.bp-today-sw { width: 7px; height: 7px; border-radius: 2px; flex: none; }
.bp-today-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bp-today-tok { margin-left: auto; flex: none; color: var(--bm-text-primary); font: 600 10px var(--bm-font-data); letter-spacing: -.01em; }
.bp-today-pc { width: 30px; flex: none; text-align: right; color: var(--bm-text-muted); font: 500 9.5px var(--bm-font-data); }
.bp-quota-grid { display: flex; flex-wrap: nowrap; align-items: stretch; gap: 8px; overflow-x: auto; padding-bottom: 4px; scrollbar-width: thin; }
.bp-quota-card { --bp-quota-color: #64748b; flex: 1 1 180px; min-width: 170px; max-width: 260px; min-height: 0; padding: 8px 8px 8px; border: 1px solid var(--bm-border-subtle); border-radius: 6px; background: color-mix(in srgb, var(--bm-bg-hover) 46%, var(--bm-bg-card)); }
.bp-quota-card.is-clickable { cursor: pointer; transition: border-color 140ms ease, background 140ms ease; }
.bp-quota-card.is-clickable:hover { border-color: color-mix(in srgb, var(--bp-quota-color) 38%, var(--bm-border-default)); background: color-mix(in srgb, var(--bp-quota-color) 8%, var(--bm-bg-card)); }
.bp-quota-card.is-clickable:focus-visible { outline: 2px solid color-mix(in srgb, var(--bp-quota-color) 55%, transparent); outline-offset: 1px; }
.bp-quota-card[data-provider="kimi"] { --bp-quota-color: #37352f; }
.bp-quota-card[data-provider="thirdparty"] { --bp-quota-color: #2f86eb; }
.bp-quota-card[data-provider="codex"] { --bp-quota-color: #2a9d8f; }
.bp-quota-card[data-provider="deepseek"] { --bp-quota-color: #6f6be8; }
.bp-quota-card-head { display: flex; align-items: center; justify-content: space-between; gap: 4px; margin-bottom: 4px; }
.bp-quota-name { display: flex; align-items: center; gap: 4px; min-width: 0; overflow: hidden; color: var(--bm-text-primary); font-size: 12.5px; font-weight: 650; text-overflow: ellipsis; white-space: nowrap; }
.bp-quota-icon { width: 13px; height: 13px; flex: none; object-fit: contain; }
.bp-quota-plan { flex: none; color: var(--bm-text-muted); font: 10px var(--bm-font-data); white-space: nowrap; }
.bp-quota-window + .bp-quota-window { margin-top: 4px; }
.bp-quota-line { display: flex; align-items: baseline; justify-content: space-between; gap: 4px; color: var(--bm-text-secondary); font: 11px var(--bm-font-data); }
.bp-quota-line strong { color: var(--bm-text-primary); font-weight: 650; }
.bp-quota-bar { display: block; height: 5px; margin-top: 4px; overflow: hidden; border-radius: 999px; background: var(--bm-bg-hover); }
.bp-quota-bar i { display: block; height: 100%; border-radius: inherit; background: var(--bp-quota-color); transition: width 420ms cubic-bezier(.2, .7, .3, 1); }
.bp-quota-reset { margin-top: 4px; color: var(--bm-text-muted); font: 10px var(--bm-font-data); }
.bp-quota-balance { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.bp-quota-balance span { color: var(--bm-text-muted); font-size: 11px; }
.bp-quota-balance strong { color: var(--bm-text-primary); font: 650 15px/1.1 var(--bm-font-data); letter-spacing: -.01em; }
.bp-quota-spend { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; margin-top: 4px; padding-top: 4px; border-top: 1px solid var(--bm-border-subtle); }
.bp-quota-spend span { color: var(--bm-text-muted); font-size: 10.5px; }
.bp-quota-spend strong { color: var(--bm-text-secondary); font: 600 11.5px/1.1 var(--bm-font-data); }
.bp-quota-card-error { margin: 0; color: var(--bm-text-muted); font-size: 11px; }
.bp-archive-body { display: grid; grid-template-columns: minmax(330px, 380px) minmax(0, 1fr); gap: 16px; align-items: center; padding: 4px 4px 0; font-variant-numeric: tabular-nums; }
.bp-archive-ring { --pw-font: Inter, -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'PingFang SC', sans-serif; --pw-ink: var(--bm-text-primary); --pw-ink-2: var(--bm-text-secondary); --pw-ink-5: var(--bm-text-muted); --pw-surface: var(--bm-bg-hover); min-width: 0; }
.bp-archive-ring :deep(.pw-arc-ring) { padding: 0; gap: 8px; }
.bp-archive-main { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.bp-archive-stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; }
.bp-archive-stat { min-width: 0; padding: 8px 8px 8px; border: 1px solid var(--bm-border-subtle); border-radius: 7px; background: color-mix(in srgb, var(--bm-bg-hover) 36%, var(--bm-bg-card)); }
.bp-archive-stat span { display: block; margin-bottom: 4px; color: var(--bm-text-muted); font-size: 10px; }
.bp-archive-stat strong { display: block; color: var(--bm-text-primary); font: 650 15px/1.15 var(--bm-font-data); letter-spacing: -.02em; white-space: nowrap; }
.bp-archive-stat em { display: block; margin-top: 4px; overflow: hidden; color: var(--bm-text-muted); font: 9.5px var(--bm-font-data); font-style: normal; white-space: nowrap; text-overflow: ellipsis; }
.bp-archive-rhythm { padding: 8px 12px 8px; border: 1px solid var(--bm-border-subtle); border-radius: 8px; background: color-mix(in srgb, var(--bm-bg-hover) 26%, var(--bm-bg-card)); }
.bp-rhythm-head { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; color: var(--bm-text-muted); font-size: 10.5px; white-space: nowrap; }
.bp-rhythm-title { color: var(--bm-text-secondary); font-weight: 650; }
.bp-rhythm-readout { margin-left: auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; color: var(--bm-text-secondary); font: 550 10.5px var(--bm-font-data); }
.bp-archive-seg { display: inline-flex; flex: none; padding: 4px; border-radius: 999px; background: var(--bm-bg-hover); }
.bp-archive-seg button { height: 18px; padding: 0 8px; border: 0; border-radius: 999px; background: transparent; color: var(--bm-text-muted); font: 10px var(--bm-font-data); cursor: pointer; transition: background 180ms ease, color 180ms ease, box-shadow 180ms ease; }
.bp-archive-seg button.on { background: var(--bm-bg-card); color: var(--bm-text-primary); box-shadow: 0 1px 2px rgb(0 0 0 / .08); }
.bp-archive-bars { display: flex; align-items: flex-end; gap: 4px; height: 82px; padding: 0 4px; }
.bp-archive-bar { flex: 1 1 0; min-width: 2px; height: 100%; display: flex; flex-direction: column-reverse; gap: 4px; justify-content: flex-start; border-radius: 2px; cursor: default; transition: background 140ms ease; }
.bp-archive-bar.is-hot { background: color-mix(in srgb, var(--bm-text-primary) 6%, transparent); }
.bp-archive-bar span { display: block; flex: none; min-height: 1px; border-radius: 1.5px 1.5px .5px .5px; opacity: .84; transition: opacity 140ms ease; animation: bp-archive-grow 520ms cubic-bezier(.22, 1, .36, 1) both; animation-delay: calc(var(--i, 0) * 12ms); animation-play-state: paused; }
.bp-quota-shell.is-flipped .bp-archive-bar span { animation-play-state: running; }
.bp-archive-bar.is-hot span { opacity: 1; }
.bp-archive-bar.is-empty { opacity: .4; }
.bp-archive-axis { display: flex; justify-content: space-between; margin-top: 4px; color: var(--bm-text-muted); font: 9.5px var(--bm-font-data); }
@keyframes bp-archive-grow { from { transform: scaleY(0); } to { transform: scaleY(1); } }
@media (max-width: 1080px) { .bp-archive-body { grid-template-columns: 1fr; } .bp-archive-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (prefers-reduced-motion: reduce) { .bp-archive-bar span { animation: none; } }
.bp-spend-overlay { position: fixed; inset: 0; z-index: 1300; display: flex; align-items: center; justify-content: center; padding: 20px; background: rgb(23 24 26 / .28); backdrop-filter: blur(2px); }
.bp-spend-modal { width: min(390px, 100%); padding: 16px 16px 12px; border: 1px solid var(--bm-border-default); border-radius: 12px; background: var(--bm-bg-card); box-shadow: var(--bm-shadow-md, 0 18px 50px rgb(0 0 0 / .18)); font-variant-numeric: tabular-nums; }
.bp-spend-head { display: flex; align-items: center; gap: 8px; margin-bottom: 12px; }
.bp-spend-head .bp-quota-name { font-size: 13px; }
.bp-spend-close { display: inline-flex; align-items: center; justify-content: center; width: 22px; height: 22px; margin-left: auto; padding: 0; border: 1px solid transparent; border-radius: 5px; background: transparent; color: var(--bm-text-muted); cursor: pointer; }
.bp-spend-close:hover { border-color: var(--bm-border-subtle); background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.bp-spend-close svg { width: 12px; height: 12px; }
.bp-spend-stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
.bp-spend-stat { padding: 8px 8px; border: 1px solid var(--bm-border-subtle); border-radius: 7px; background: color-mix(in srgb, var(--bm-bg-hover) 42%, var(--bm-bg-card)); }
.bp-spend-stat span { display: block; margin-bottom: 4px; color: var(--bm-text-muted); font-size: 10px; }
.bp-spend-stat strong { color: var(--bm-text-primary); font: 650 14px/1.1 var(--bm-font-data); letter-spacing: -.01em; }
.bp-spend-chart { display: flex; align-items: flex-end; gap: 4px; height: 58px; margin-top: 12px; padding: 8px 8px 4px; border: 1px solid var(--bm-border-subtle); border-radius: 7px; background: color-mix(in srgb, var(--bm-bg-hover) 26%, var(--bm-bg-card)); }
.bp-spend-chart i { flex: 1; min-width: 2px; max-width: 10px; border-radius: 2px 2px 1px 1px; background: var(--bp-quota-color); }
.bp-spend-note { margin: 8px 0 0; color: var(--bm-text-muted); font-size: 10px; }
@keyframes bp-quota-spin { to { transform: rotate(360deg); } }
.bp-today + .bp-quota-grid { margin-top: 0; }
@media (max-width: 640px) { .bp-today-cols { grid-template-columns: 1fr; gap: 8px; } }
@media (prefers-reduced-motion: reduce) { .bp-quota-refresh.is-loading svg { animation: none; } .bp-quota-bar i, .bp-today-stack i { transition: none; } .bp-quota-flip-inner { transition: none; } .bp-quota { transition-duration: 0s; transition-delay: 0s; } .bp-quota-archive-btn { transition: none; } }
</style>
