<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useSlidingThumb } from '../composables/useSlidingThumb.js'
import myAiAvatarUrl from '../../assets/my-ai-avatar.png'

const api = window.electronAPI
const profile = ref(null)
const loading = ref(true)
const error = ref('')
const busyAction = ref('')
const metric = ref('intimacy')
const selectedId = ref('')
const userPicked = ref(false)
const showAllSkills = ref(false)

const metricTabsRef = ref(null)
const metricIndex = computed(() => (metric.value === 'intimacy' ? 0 : 1))
const { thumbStyle: metricThumbStyle } = useSlidingThumb(metricTabsRef, metricIndex)

const moreOpen = ref(false)
const moreBtnRef = ref(null)
const morePos = ref({ x: 0, y: 0 })

let unsubscribeChange = null
let refreshTimer = null
let noticeTimer = null
const toast = ref('')

function showToast(text) {
  toast.value = String(text || '')
  clearTimeout(noticeTimer)
  noticeTimer = setTimeout(() => { toast.value = '' }, 2800)
}

async function load() {
  if (!api?.hubTools?.aiProfile) { loading.value = false; return }
  error.value = ''
  try {
    const data = await api.hubTools.aiProfile()
    profile.value = data
    const ids = new Set((data?.timeline || []).map(item => item.id))
    if (!selectedId.value || (!userPicked.value && data?.defaultSelectedId && selectedId.value !== data.defaultSelectedId && !ids.has(selectedId.value))) {
      selectedId.value = data?.defaultSelectedId || 'ongoing'
    } else if (!ids.has(selectedId.value)) {
      selectedId.value = data?.defaultSelectedId || 'ongoing'
    }
  } catch (failure) {
    error.value = String(failure?.message || failure || '读取失败')
  } finally {
    loading.value = false
  }
}

const stats = computed(() => profile.value?.stats || { daysTogether: 1, totalChats: 0, streak: 0, learnedCount: 0, reviewCount: 0 })
const heatCols = computed(() => {
  const list = profile.value?.heatmaps || []
  const cols = []
  for (let i = 0; i < list.length; i += 7) cols.push(list.slice(i, i + 7))
  return cols
})
const heatMonths = computed(() => {
  const out = []
  let prevMonth = 0
  heatCols.value.forEach((col, index) => {
    const day = String(col[0]?.date || '').split('-')[1]
    const m = Number(day) || 0
    if (m && m !== prevMonth) {
      out.push({ label: `${m}月`, x: index * 16 })
      prevMonth = m
    }
  })
  return out
})
const heatSvgWidth = computed(() => Math.max(16, heatCols.value.length * 16 - 4))

function cellFill(cell) {
  const level = metric.value === 'intimacy' ? cell.intimacyLevel : cell.growthLevel
  return `lv${level || 0}`
}

function cellTitle(cell) {
  return metric.value === 'intimacy'
    ? `${cell.date} · 互动 ${cell.intimacy} 次`
    : `${cell.date} · 成长记录 ${cell.growth} 条`
}

const selectedLog = computed(() => {
  const p = profile.value
  if (!p) return null
  if (selectedId.value === 'origin') {
    const origin = (p.timeline || []).find(item => item.id === 'origin')
    return {
      label: '开启自我学习',
      summary: `从 ${origin?.sub || p.heatmaps?.[0]?.date || '今天'} 开始，我已经陪伴你 ${stats.value.daysTogether} 天，一起对话了 ${stats.value.totalChats} 次。`,
      skills: p.recentSkills || [],
      reviews: []
    }
  }
  if (selectedId.value === 'ongoing') {
    return {
      label: p.learningEnabled ? '持续自我学习' : '自我学习已暂停',
      summary: `目前已沉淀 ${stats.value.learnedCount} 项技能、完成 ${stats.value.reviewCount} 次自我复盘。`,
      skills: p.recentSkills || [],
      reviews: []
    }
  }
  const found = (p.journal || []).find(g => g.date === selectedId.value) || p.journal?.[0]
  if (!found) {
    return { label: '成长日志', summary: '暂无成长记录', skills: [], reviews: [] }
  }
  return { label: found.label, summary: found.summaryText, skills: found.skills || [], reviews: found.reviews || [] }
})

const tu = computed(() => profile.value?.tokenUsage || null)
const tokenSeries = computed(() => {
  const map = new Map((tu.value?.days || []).map(d => [String(d.day), Number(d.tokens) || 0]))
  const out = []
  const now = new Date()
  for (let i = 29; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i)
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    out.push({ day: key, tokens: map.get(key) || 0 })
  }
  return out
})
const tokenChart = computed(() => {
  const vals = tokenSeries.value.map(d => d.tokens)
  const max = Math.max(...vals, 1)
  const w = 320
  const h = 96
  const top = 8
  const bottom = 88
  const coords = vals.map((v, i) => {
    const x = vals.length <= 1 ? 0 : (i / (vals.length - 1)) * w
    const y = bottom - (v / max) * (bottom - top)
    return `${x.toFixed(1)},${y.toFixed(1)}`
  })
  return {
    line: coords.join(' '),
    area: `0,${bottom} ${coords.join(' ')} ${w},${bottom}`,
    baseline: bottom
  }
})
const topModels = computed(() => (tu.value?.models || []).slice(0, 5))

function formatTokens(n) {
  const v = Number(n) || 0
  if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`
  if (v >= 1e6) return `${(v / 1e6).toFixed(v >= 1e7 ? 1 : 2)}M`
  if (v >= 1e3) return `${(v / 1e3).toFixed(v >= 1e4 ? 0 : 1)}K`
  return String(Math.round(v))
}

function selectTimeline(id) {
  userPicked.value = true
  selectedId.value = id
  showAllSkills.value = false
}
const visibleLogSkills = computed(() => {
  const list = selectedLog.value?.skills || []
  return showAllSkills.value ? list : list.slice(0, 8)
})
const hiddenLogSkillCount = computed(() => Math.max(0, (selectedLog.value?.skills?.length || 0) - 8))

function toggleMoreMenu() {
  if (moreOpen.value) { moreOpen.value = false; return }
  const rect = moreBtnRef.value?.getBoundingClientRect()
  if (rect) {
    morePos.value = {
      x: Math.max(8, Math.min(rect.right - 180, window.innerWidth - 196)),
      y: Math.min(rect.bottom + 8, window.innerHeight - 120)
    }
  }
  moreOpen.value = true
}

async function toggleLearning() {
  moreOpen.value = false
  if (!api?.learning?.setEnabled || busyAction.value) return
  busyAction.value = 'learn'
  try {
    await api.learning.setEnabled(!profile.value?.learningEnabled, { hub: true })
    await load()
  } catch (failure) {
    error.value = String(failure?.message || failure || '操作失败')
  } finally {
    busyAction.value = ''
  }
}

async function consolidateSkills() {
  moreOpen.value = false
  if (!api?.learning?.consolidate || busyAction.value) return
  busyAction.value = 'consolidate'
  try {
    const res = await api.learning.consolidate(false, { hub: true })
    showToast(res?.ok ? (res.summary || '技能库已整理') : (res?.error || '整理未完成'))
    await load()
  } catch (failure) {
    showToast(String(failure?.message || failure || '整理失败'))
  } finally {
    busyAction.value = ''
  }
}

function onWindowPointerDown(event) {
  if (!event?.target?.closest?.('.my-more-pop, [data-my-more-btn]')) moreOpen.value = false
}
function onKeydown(event) {
  if (event.key === 'Escape') moreOpen.value = false
}

onMounted(() => {
  document.addEventListener('pointerdown', onWindowPointerDown)
  window.addEventListener('keydown', onKeydown)
  unsubscribeChange = api?.hub?.onChanged?.(payload => {
    if (payload?.scope !== 'hub-tools') return
    clearTimeout(refreshTimer)
    refreshTimer = setTimeout(() => { load().catch(() => {}) }, 500)
  }) || null
  load().catch(() => {})
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onWindowPointerDown)
  window.removeEventListener('keydown', onKeydown)
  unsubscribeChange?.()
  unsubscribeChange = null
  clearTimeout(refreshTimer)
  clearTimeout(noticeTimer)
})

defineExpose({ refresh: load })
</script>

<template>
  <section class="my-page" aria-label="我的 AI">
    <div class="my-scroll">
      <header class="my-hero">
        <div class="my-hero-left">
          <div class="my-avatar" aria-hidden="true"><img :src="myAiAvatarUrl" alt="" /></div>
          <div class="my-hero-text">
            <h1>我的 AI</h1>
            <p class="my-companion">
              已经陪伴你 <strong>{{ stats.daysTogether }}</strong> 天，聊了 <strong>{{ stats.totalChats }}</strong> 次，最近连续 <strong>{{ stats.streak }}</strong> 天我们都在相遇
            </p>
          </div>
        </div>
        <div class="my-hero-actions">
          <button ref="moreBtnRef" type="button" class="my-circle-btn" data-my-more-btn title="更多" aria-label="更多" :aria-expanded="moreOpen" @click.stop="toggleMoreMenu">
            <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg>
          </button>
        </div>
      </header>

      <p v-if="error" class="my-error" role="alert">{{ error }}</p>
      <div v-if="loading && !profile" class="my-loading">正在加载…</div>

      <template v-else-if="profile">
        <div class="my-card my-heat-card">
          <div class="my-heat-head">
            <nav ref="metricTabsRef" class="my-seg" role="tablist" aria-label="日历指标">
              <span class="my-seg-thumb" :style="metricThumbStyle" aria-hidden="true"></span>
              <button type="button" role="tab" :aria-selected="metric === 'intimacy'" :class="{ on: metric === 'intimacy' }" @click="metric = 'intimacy'">亲密度</button>
              <button type="button" role="tab" :aria-selected="metric === 'growth'" :class="{ on: metric === 'growth' }" @click="metric = 'growth'">成长度</button>
            </nav>
            <div class="my-heat-summary">
              <span>已学会 {{ stats.learnedCount }} 项技能</span>
              <span class="my-dot-sep">·</span>
              <span>{{ stats.reviewCount }} 次复盘</span>
            </div>
          </div>
          <div class="my-heat-scroll">
            <svg class="my-heatmap" :viewBox="`0 0 ${heatSvgWidth} 136`" role="img" aria-label="年度活跃日历">
              <g v-for="(col, ci) in heatCols" :key="ci">
                <rect v-for="(cell, ri) in col" :key="cell.date" :x="ci * 16" :y="ri * 16" width="12" height="12" rx="3" :class="['my-cell', cellFill(cell)]">
                  <title>{{ cellTitle(cell) }}</title>
                </rect>
              </g>
              <text v-for="(m, mi) in heatMonths" :key="mi" :x="m.x" y="128" class="my-month-text">{{ m.label }}</text>
            </svg>
          </div>
        </div>

        <div class="my-card my-token-card">
          <div class="my-card-head">
            <h2>Token 用量</h2>
          </div>
          <template v-if="tu && tu.total">
            <div class="my-kpi-grid">
              <div class="my-kpi">
                <span>今日</span>
                <strong>{{ formatTokens(tu.today) }}</strong>
              </div>
              <div class="my-kpi">
                <span>累计</span>
                <strong>{{ formatTokens(tu.total) }}</strong>
              </div>
              <div class="my-kpi">
                <span>活跃天数</span>
                <strong>{{ tu.activeDays || 0 }}</strong>
              </div>
              <div class="my-kpi">
                <span>单日峰值</span>
                <strong>{{ formatTokens(tu.peak) }}</strong>
              </div>
            </div>
            <div class="my-token-charts">
              <div class="my-trend-block">
                <div class="my-sub-head">
                  <span>近 30 天趋势</span>
                </div>
                <svg class="my-trend-svg" viewBox="0 0 320 96" preserveAspectRatio="none" role="img" aria-label="近 30 天 Token 趋势">
                  <polygon :points="tokenChart.area" class="my-trend-area" />
                  <polyline :points="tokenChart.line" class="my-trend-line" fill="none" vector-effect="non-scaling-stroke" />
                </svg>
              </div>
              <div class="my-models-block">
                <div class="my-sub-head">
                  <span>模型占比</span>
                </div>
                <div class="my-model-list">
                  <div v-for="m in topModels" :key="m.model" class="my-model-row" :title="`${m.model} · ${formatTokens(m.tokens)}`">
                    <div class="my-model-top">
                      <span class="my-model-name">{{ m.model }}</span>
                      <span class="my-model-share">{{ Math.round((m.share || 0) * 100) }}%</span>
                    </div>
                    <div class="my-bar-track"><i class="my-bar-fill" :style="{ width: `${Math.max(2, Math.round((m.share || 0) * 100))}%` }"></i></div>
                  </div>
                </div>
              </div>
            </div>
          </template>
          <div v-else class="my-empty">暂无 Token 统计</div>
        </div>

        <section class="my-log-section" aria-label="成长日志">
          <h2 class="my-section-title">成长日志</h2>
          <div class="my-log-grid">
            <div class="my-card my-log-card" :key="selectedId">
              <span class="my-log-kicker">我的 AI 的日志</span>
              <h3 class="my-log-title">{{ selectedLog?.label }}</h3>
              <p class="my-log-summary">{{ selectedLog?.summary }}</p>
              <div v-if="selectedLog?.skills?.length" class="my-skill-list">
                <div v-for="(s, idx) in visibleLogSkills" :key="`${s.name}-${idx}`" class="my-skill-row">
                  <span class="my-skill-name">{{ s.name }}</span>
                  <span v-if="s.description" class="my-skill-desc" :title="s.description">{{ s.description }}</span>
                </div>
                <button v-if="hiddenLogSkillCount && !showAllSkills" type="button" class="my-more-skills-btn" @click="showAllSkills = true">展开其余 {{ hiddenLogSkillCount }} 项</button>
                <button v-else-if="showAllSkills && hiddenLogSkillCount" type="button" class="my-more-skills-btn" @click="showAllSkills = false">收起</button>
              </div>
              <div v-if="selectedLog?.reviews?.length" class="my-review-list">
                <p v-for="(r, idx) in selectedLog.reviews.slice(0, 4)" :key="idx" class="my-review-item">{{ r }}</p>
              </div>
            </div>

            <div class="my-timeline" role="listbox" aria-label="成长时间线">
              <button
                v-for="item in profile.timeline"
                :key="item.id"
                type="button"
                role="option"
                :aria-selected="selectedId === item.id"
                class="my-tl-item"
                :class="{ on: selectedId === item.id }"
                @click="selectTimeline(item.id)"
              >
                <span>{{ item.label }}</span>
                <small v-if="item.sub">{{ item.sub }}</small>
              </button>
            </div>
          </div>
        </section>
      </template>
    </div>

    <Teleport to="body">
      <div v-if="moreOpen" class="my-more-pop bp-cmenu" :style="{ left: `${morePos.x}px`, top: `${morePos.y}px` }" role="menu" @click.stop>
        <button type="button" role="menuitem" :disabled="Boolean(busyAction)" @click="toggleLearning">自动学习：{{ profile?.learningEnabled ? '已开启' : '已关闭' }}</button>
        <button type="button" role="menuitem" :disabled="Boolean(busyAction)" @click="consolidateSkills">{{ busyAction === 'consolidate' ? '正在整理…' : '整理学习技能' }}</button>
      </div>
      <div v-if="toast" class="my-toast" role="status">{{ toast }}</div>
    </Teleport>
  </section>
</template>

<style scoped>
.my-page {
  --my-edge: rgba(23, 24, 26, .08);
  --my-edge-strong: rgba(23, 24, 26, .16);
  display: flex;
  height: 100%;
  min-height: 0;
  flex-direction: column;
  background: #ffffff;
  color: var(--bm-text-primary);
  -webkit-font-smoothing: antialiased;
}
.my-scroll { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 24px; padding: 24px; }
.my-hero { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
.my-hero-left { display: flex; align-items: center; gap: 16px; min-width: 0; }
.my-avatar { flex: none; width: 64px; height: 64px; display: grid; place-items: center; }
.my-avatar img { width: 64px; height: 64px; object-fit: contain; display: block; }
.my-hero-text { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.my-hero-text h1 { margin: 0; font-size: 20px; font-weight: 600; line-height: 1.2; letter-spacing: -.01em; }
.my-companion { margin: 0; color: var(--bm-text-secondary); font-size: 12.5px; line-height: 1.5; }
.my-companion strong { color: var(--bm-text-primary); font-weight: 600; font-variant-numeric: tabular-nums; }
.my-hero-actions { display: flex; align-items: center; gap: 8px; flex: none; }
.my-circle-btn { display: grid; place-items: center; width: 32px; height: 32px; padding: 0; border: 1px solid var(--my-edge); border-radius: 50%; background: var(--bm-bg-card); color: var(--bm-text-secondary); cursor: pointer; transition: background 160ms ease, transform 160ms ease; }
.my-circle-btn svg { width: 15px; height: 15px; }
.my-circle-btn:hover { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.my-circle-btn:active { transform: scale(.94); }

.my-error { margin: 0; padding: 8px 12px; border-radius: 10px; background: color-mix(in srgb, #ef4444 8%, transparent); color: #b42318; font-size: 12px; }
.my-loading { padding: 48px 0; text-align: center; color: var(--bm-text-muted); font-size: 12.5px; }

.my-card { display: flex; flex-direction: column; gap: 16px; padding: 16px; border: 1px solid var(--my-edge); border-radius: 15px; background: var(--bm-bg-card); box-shadow: 0 1px 2px rgba(23, 24, 26, .02); }
.my-heat-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 16px; }
.my-seg { position: relative; display: inline-flex; align-items: center; gap: 4px; padding: 4px; border: 1px solid var(--my-edge); border-radius: 999px; background: #f5f6f8; }
.my-seg button { position: relative; z-index: 1; height: 28px; padding: 0 12px; border: 0; border-radius: 999px; background: transparent; color: var(--bm-text-secondary); font-size: 12px; font-weight: 500; cursor: pointer; transition: color 160ms ease; }
.my-seg button.on { color: var(--bm-text-primary); font-weight: 600; }
.my-seg-thumb { position: absolute; left: 0; top: 0; z-index: 0; border-radius: 999px; background: var(--bm-bg-card); box-shadow: 0 1px 3px rgba(23, 24, 26, .08), 0 0 0 1px var(--my-edge); pointer-events: none; transition: transform 240ms cubic-bezier(.22, 1, .36, 1), width 240ms cubic-bezier(.22, 1, .36, 1), height 240ms cubic-bezier(.22, 1, .36, 1), opacity 160ms ease; }
.my-heat-summary { display: flex; align-items: center; gap: 8px; color: var(--bm-text-muted); font-size: 12px; font-variant-numeric: tabular-nums; }
.my-dot-sep { opacity: .5; }
.my-heat-scroll { overflow-x: auto; padding-bottom: 4px; }
.my-heatmap { display: block; width: 100%; min-width: 640px; height: auto; }
.my-cell.lv0 { fill: #f0f1f3; }
.my-cell.lv1 { fill: color-mix(in srgb, var(--bm-primary) 22%, var(--bm-bg-card)); }
.my-cell.lv2 { fill: color-mix(in srgb, var(--bm-primary) 44%, var(--bm-bg-card)); }
.my-cell.lv3 { fill: color-mix(in srgb, var(--bm-primary) 68%, var(--bm-bg-card)); }
.my-cell.lv4 { fill: var(--bm-primary); }
.my-month-text { fill: var(--bm-text-muted); font-size: 10px; }

.my-card-head { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
.my-card-head h2 { margin: 0; font-size: 13.5px; font-weight: 600; }
.my-kpi-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
.my-kpi { display: flex; flex-direction: column; gap: 4px; padding: 12px 16px; border-radius: 12px; background: #f5f6f8; }
.my-kpi span { color: var(--bm-text-muted); font-size: 11.5px; }
.my-kpi strong { font-size: 21px; font-weight: 500; letter-spacing: -.02em; font-variant-numeric: tabular-nums; }
.my-token-charts { display: grid; grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr); gap: 16px; }
.my-trend-block, .my-models-block { display: flex; flex-direction: column; gap: 8px; min-width: 0; padding: 12px; border-radius: 12px; background: #f5f6f8; }
.my-sub-head { color: var(--bm-text-secondary); font-size: 11.5px; font-weight: 500; }
.my-trend-svg { width: 100%; height: 96px; display: block; overflow: visible; }
.my-trend-area { fill: color-mix(in srgb, var(--bm-primary) 12%, transparent); }
.my-trend-line { stroke: var(--bm-primary); stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; }
.my-model-list { display: flex; flex-direction: column; gap: 8px; }
.my-model-row { display: flex; flex-direction: column; gap: 4px; }
.my-model-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 11.5px; }
.my-model-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.my-model-share { color: var(--bm-text-muted); font-variant-numeric: tabular-nums; flex: none; }
.my-bar-track { height: 8px; border-radius: 999px; background: var(--bm-bg-hover); overflow: hidden; }
.my-bar-fill { display: block; height: 100%; border-radius: 999px; background: var(--bm-primary); transition: width 300ms cubic-bezier(.22, 1, .36, 1); }
.my-empty { padding: 24px 0; text-align: center; color: var(--bm-text-muted); font-size: 12.5px; }

.my-log-section { display: flex; flex-direction: column; gap: 16px; }
.my-section-title { margin: 0; font-size: 16px; font-weight: 600; }
.my-log-grid { display: grid; grid-template-columns: minmax(0, 1fr) 248px; gap: 16px; align-items: start; }
.my-log-card { padding: 24px; gap: 16px; animation: myLogIn 260ms cubic-bezier(.22, 1, .36, 1); }
.my-log-kicker { color: var(--bm-text-muted); font-size: 12px; }
.my-log-title { margin: 0; font-size: 20px; font-weight: 600; letter-spacing: -.01em; }
.my-log-summary { margin: 0; color: var(--bm-text-secondary); font-size: 14px; line-height: 1.75; }
.my-skill-list { display: flex; flex-direction: column; gap: 8px; }
.my-skill-row { display: flex; flex-direction: column; gap: 4px; padding: 8px 12px; border-radius: 10px; background: #f5f6f8; }
.my-skill-name { font-size: 12.5px; font-weight: 600; }
.my-skill-desc { color: var(--bm-text-muted); font-size: 12px; line-height: 1.5; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.my-more-skills-btn { align-self: flex-start; height: 28px; padding: 0 12px; border: 1px solid var(--my-edge); border-radius: 999px; background: var(--bm-bg-card); color: var(--bm-text-secondary); font-size: 12px; cursor: pointer; }
.my-more-skills-btn:hover { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.my-review-list { display: flex; flex-direction: column; gap: 8px; }
.my-review-item { margin: 0; padding: 8px 12px; border-radius: 10px; background: #f5f6f8; color: var(--bm-text-secondary); font-size: 12px; line-height: 1.6; white-space: pre-wrap; word-break: break-word; }

.my-timeline { position: relative; display: flex; flex-direction: column; gap: 4px; padding: 4px 0; max-height: 480px; overflow-y: auto; }
.my-tl-item { position: relative; display: flex; flex-direction: column; gap: 4px; padding: 8px 12px 8px 20px; border: 0; border-radius: 10px; background: transparent; color: var(--bm-text-secondary); font-size: 12.5px; text-align: left; cursor: pointer; transition: background 160ms ease, color 160ms ease; }
.my-tl-item::before { content: ''; position: absolute; left: 4px; top: 0; bottom: 0; width: 1px; background: var(--my-edge); }
.my-tl-item::after { content: ''; position: absolute; left: 1px; top: 13px; width: 8px; height: 8px; border-radius: 50%; background: var(--bm-bg-card); border: 1.5px solid color-mix(in srgb, var(--bm-text-primary) 20%, transparent); box-sizing: border-box; }
.my-tl-item:hover { background: #f5f6f8; color: var(--bm-text-primary); }
.my-tl-item.on { background: var(--bm-bg-hover); color: var(--bm-text-primary); font-weight: 600; }
.my-tl-item.on::after { background: var(--bm-primary); border-color: var(--bm-primary); }
.my-tl-item small { color: var(--bm-text-muted); font-size: 11px; font-weight: 400; }

.my-more-pop { position: fixed; z-index: 2400; }
.my-toast { position: fixed; left: 50%; bottom: 32px; z-index: 2600; transform: translateX(-50%); padding: 8px 16px; border: 1px solid var(--my-edge); border-radius: 999px; background: var(--bm-bg-card); color: var(--bm-text-primary); font-size: 12.5px; box-shadow: 0 8px 24px rgba(23, 24, 26, .12); }

@keyframes myLogIn {
  from { opacity: .4; transform: translateY(6px); }
  to { opacity: 1; transform: translateY(0); }
}

@media (max-width: 960px) {
  .my-log-grid { grid-template-columns: minmax(0, 1fr); }
  .my-timeline { flex-direction: row; flex-wrap: wrap; max-height: none; }
  .my-tl-item::before { display: none; }
  .my-token-charts { grid-template-columns: minmax(0, 1fr); }
}

@media (max-width: 760px) {
  .my-scroll { padding: 16px; }
  .my-kpi-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}

@media (prefers-reduced-motion: reduce) {
  .my-log-card { animation: none; }
  .my-seg-thumb, .my-bar-fill, .my-circle-btn { transition: none !important; }
}
</style>
