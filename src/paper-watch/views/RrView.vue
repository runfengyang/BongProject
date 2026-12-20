<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import ArcRing from '../components/ArcRing.vue'
import EmptyState from '../components/EmptyState.vue'
import { api } from '../lib/api'
import type { ReviewRow } from '../lib/types'
import { useAppStore } from '../stores/app'
import { EVENT_META, formatCount, relativeTime } from '../lib/ui'

const store = useAppStore()
const router = useRouter()

const pending = ref<ReviewRow[]>([])
const loading = ref(false)
const error = ref('')

const dashboard = computed(() => store.dashboard)

const pendingCount = computed(() => dashboard.value?.pending_review ?? 0)

const ringEntries = computed(() => {
  const d = dashboard.value
  const active = d?.active_rr ?? 0
  const reject = d?.reject_rr ?? 0
  const review = d?.pending_review ?? 0
  const other = Math.max(0, (d?.total_papers ?? 0) - active - reject - review)
  const items = [
    { key: 'active', label: '活跃 R&R', value: active, color: '#9fbfa9', icon: 'repeat' },
    { key: 'reject', label: 'Reject', value: reject, color: '#d4b0a0', icon: 'x' },
    { key: 'review', label: '待审', value: review, color: '#e0cfa6', icon: 'filter' },
  ]
  if (other > 0) items.push({ key: 'other', label: '其他', value: other, color: '#d9d6cf', icon: 'book' })
  return items
})

const ringTotal = computed(() => ringEntries.value.reduce((sum, item) => sum + item.value, 0))

function onRingSelect(key: string) {
  if (key === 'other') {
    router.push('/paper-watch/rr/records')
    return
  }
  const statusMap: Record<string, string> = {
    active: 'active_rr',
    reject: 'Reject & Resubmit',
    review: 'Unverified',
  }
  const status = statusMap[key]
  router.push(status ? { path: '/paper-watch/rr/records', query: { status } } : '/paper-watch/rr/records')
}

const events = computed(() => (dashboard.value?.recent_events || []).slice(0, 7))
const datasets = computed(() => (dashboard.value?.by_dataset || []).filter(item => item.count > 0))

const daily = computed(() => dashboard.value?.daily_changes || [])
const barTotals = computed(() => ({
  added: daily.value.reduce((sum, item) => sum + item.added, 0),
  removed: daily.value.reduce((sum, item) => sum + item.removed, 0),
}))
const hasBars = computed(() => barTotals.value.added + barTotals.value.removed > 0)
const barMax = computed(() => Math.max(1, ...daily.value.map(item => item.added + item.removed)))
const barsReady = ref(false)
const hotBar = ref<number | null>(null)

watch(
  () => daily.value.map(item => `${item.date}:${item.added}:${item.removed}`).join('|'),
  () => {
    barsReady.value = false
    requestAnimationFrame(() => requestAnimationFrame(() => {
      barsReady.value = true
    }))
  },
  { immediate: true },
)

function barHeight(value: number) {
  if (!value) return '0px'
  return `${Math.max(2, Math.round((value / barMax.value) * 92))}px`
}

function shortDay(date?: string) {
  if (!date) return '—'
  return date.slice(5).replace('-', ' / ')
}

function barTipLeft(index: number) {
  const count = Math.max(1, daily.value.length)
  return `clamp(44px, ${(((index + 0.5) / count) * 100).toFixed(2)}%, calc(100% - 44px))`
}

const axisLabels = computed(() => {
  if (!daily.value.length) return ['—', '—', '—']
  const first = shortDay(daily.value[0].date)
  const last = shortDay(daily.value[daily.value.length - 1].date)
  const mid = shortDay(daily.value[Math.floor(daily.value.length / 2)].date)
  return [first, mid, last]
})

function eventMeta(type: string) {
  return EVENT_META[type] || { label: type, tone: 'mut' as const }
}

function openEventsPaper(paperId: number) {
  router.push({ path: '/paper-watch/rr/records', query: { paper: String(paperId) } })
}

async function load() {
  loading.value = true
  error.value = ''
  try {
    await store.loadDashboard()
    pending.value = await api.listReview({ status: 'pending' })
  } catch (caught) {
    error.value = String(caught)
  } finally {
    loading.value = false
  }
}

onMounted(load)
</script>

<template>
  <div class="pw-rr-overview">
    <div v-if="error" class="pw-notice error">{{ error }}</div>
    <div v-if="loading && !dashboard" class="pw-loading-line">正在读取本地数据库…</div>

    <template v-if="dashboard">
      <div class="pw-datasets">
        <button
          v-for="item in datasets"
          :key="item.key"
          type="button"
          class="pw-dataset-pill"
          @click="router.push({ path: '/paper-watch/rr/records', query: { dataset: item.key } })"
        >
          {{ item.label }} <b>{{ formatCount(item.count) }}</b>
        </button>
        <span class="pw-upstream-meta">
          作者镜像 {{ formatCount(dashboard.upstream_authors) }} · 上次同步 {{ relativeTime(dashboard.last_sync_at) }}
        </span>
      </div>

      <div class="pw-rr-grid">
        <section class="pw-card">
          <div class="pw-card-head">
            <div>
              <h2>待审队列</h2>
              <p class="pw-card-sub">{{ formatCount(pendingCount) }} 条待审 · 按 AI 置信度排序</p>
            </div>
            <button type="button" class="pw-text-btn" @click="router.push('/paper-watch/rr/review')">查看全部 →</button>
          </div>
          <div v-if="pending.length" class="pw-ev-list">
            <div
              v-for="(row, index) in pending.slice(0, 5)"
              :key="row.id"
              class="pw-ev"
              :style="{ '--i': index }"
              @click="router.push('/paper-watch/rr/review')"
            >
              <span class="pw-st" :class="row.machine_verdict === 'ai' ? 'gold' : 'mut'">
                {{ row.machine_verdict === 'ai' ? 'AI 审核' : '待人工' }}
              </span>
              <div class="pw-ev-main">
                <span class="pw-ev-title">{{ row.title }}</span>
                <span class="pw-ev-meta">{{ row.journal_name || row.journal }} · {{ row.author_name || '—' }} · {{ row.discovered_on }}</span>
              </div>
              <span class="pw-ev-side">{{ row.machine_score }} 分</span>
            </div>
          </div>
          <EmptyState v-else compact title="队列已清空" text="新发现会先过机器规则。" icon="review" />
        </section>

        <section class="pw-card">
          <div class="pw-card-head">
            <div>
              <h2>R&amp;R 构成</h2>
              <p class="pw-card-sub">共 {{ formatCount(ringTotal) }} 条记录</p>
            </div>
          </div>
          <ArcRing
            :entries="ringEntries"
            base-label="总记录"
            empty-text="暂无 R&R 记录"
            aria-label="R&R 构成环形图"
            @select="onRingSelect"
          />
        </section>
      </div>

      <div class="pw-rr-grid2">
        <section class="pw-card">
          <div class="pw-card-head">
            <div>
              <h2>最近变化</h2>
              <p class="pw-card-sub">最近 7 天</p>
            </div>
            <button type="button" class="pw-text-btn" @click="router.push('/paper-watch/rr/runs')">采集记录 →</button>
          </div>
          <div v-if="events.length" class="pw-ev-list">
            <div
              v-for="(event, index) in events"
              :key="event.id"
              class="pw-ev"
              :style="{ '--i': index }"
              @click="openEventsPaper(event.paper_id)"
            >
              <span class="pw-st" :class="eventMeta(event.event_type).tone">{{ eventMeta(event.event_type).label }}</span>
              <div class="pw-ev-main">
                <span class="pw-ev-title">{{ event.title }}</span>
                <span class="pw-ev-meta">{{ event.journal }} · {{ event.seen_on }}</span>
              </div>
            </div>
          </div>
          <EmptyState v-else compact title="还没有变更" text="同步或扫描后会记录在这里。" icon="runs" />
        </section>

        <section class="pw-card pw-chart-card">
          <div class="pw-card-head">
            <div>
              <h2>近 14 天变化</h2>
              <p class="pw-card-sub">
                新增 +{{ formatCount(barTotals.added) }} · 移除 {{ barTotals.removed ? '−' + formatCount(barTotals.removed) : '0' }}
              </p>
            </div>
            <div class="pw-bar-legend">
              <span><i style="background: #17181a" />新增</span>
              <span><i style="background: #c9c7c0" />移除</span>
            </div>
          </div>
          <div class="pw-bars-wrap">
            <div v-if="hasBars" class="pw-bars" :class="{ hovering: hotBar !== null }" @pointerleave="hotBar = null">
              <div
                v-for="(item, index) in daily"
                :key="item.date"
                class="pw-bar-col"
                :class="{ hot: hotBar === index }"
                @pointerenter="hotBar = index"
              >
                <div
                  class="pw-bar-seg rem"
                  :style="{ height: barsReady ? barHeight(item.removed) : '0px', transitionDelay: `${index * 14}ms` }"
                />
                <div
                  class="pw-bar-seg add"
                  :style="{ height: barsReady ? barHeight(item.added) : '0px', transitionDelay: `${index * 14}ms` }"
                />
              </div>
              <div
                v-if="hotBar !== null && daily[hotBar]"
                class="pw-bar-tip show"
                :style="{ left: barTipLeft(hotBar) }"
              >
                <b>{{ shortDay(daily[hotBar].date) }}</b>
                <span>新增 {{ daily[hotBar].added }}</span>
                <span>·</span>
                <span>移除 {{ daily[hotBar].removed }}</span>
              </div>
            </div>
            <div v-else class="pw-bars-empty">近 14 天暂无新增变化</div>
          </div>
          <div class="pw-bars-axis">
            <span v-for="(label, index) in axisLabels" :key="index">{{ label }}</span>
          </div>
          <div class="pw-bars-foot">
            <div><span>新增</span><b>{{ formatCount(barTotals.added) }}</b></div>
            <div><span>移除</span><b>{{ barTotals.removed ? '−' + formatCount(barTotals.removed) : '0' }}</b></div>
            <div><span>净增</span><b>+{{ formatCount(barTotals.added - barTotals.removed) }}</b></div>
          </div>
        </section>
      </div>
    </template>
  </div>
</template>
