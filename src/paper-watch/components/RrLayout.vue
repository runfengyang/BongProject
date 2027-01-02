<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { RouterView, useRoute, useRouter } from 'vue-router'
import Icon from './Icon.vue'
import RollingNumber from './RollingNumber.vue'
import Seg from './Seg.vue'
import { useAppStore } from '../stores/app'
import { formatCount, percent, relativeTime } from '../lib/ui'

const store = useAppStore()
const route = useRoute()
const router = useRouter()

const dashboard = computed(() => store.dashboard)

const total = computed(() => dashboard.value?.total_papers ?? 0)
const active = computed(() => dashboard.value?.active_rr ?? 0)
const pending = computed(() => dashboard.value?.pending_review ?? 0)
const reject = computed(() => dashboard.value?.reject_rr ?? 0)
const authors = computed(() => dashboard.value?.authors ?? 0)
const activeAuthors = computed(() => dashboard.value?.active_authors ?? 0)
const upstreamAuthors = computed(() => dashboard.value?.upstream_authors ?? 0)
const upstreamShort = computed(() => dashboard.value?.upstream_sha ? dashboard.value.upstream_sha.slice(0, 8) : '未连接')

const tabs = computed(() => [
  { value: 'overview', label: '概览', path: '/paper-watch/rr' },
  { value: 'records', label: '记录', count: formatCount(total.value), path: '/paper-watch/rr/records' },
  { value: 'review', label: '待审', count: formatCount(pending.value), path: '/paper-watch/rr/review' },
  { value: 'authors', label: '关注作者', count: formatCount(authors.value), path: '/paper-watch/rr/authors' },
  { value: 'runs', label: '采集', path: '/paper-watch/rr/runs' },
])

const activeTab = computed(() => {
  const path = route.path.replace(/\/+$/, '')
  if (path.endsWith('/records')) return 'records'
  if (path.endsWith('/review')) return 'review'
  if (path.endsWith('/authors')) return 'authors'
  if (path.endsWith('/runs')) return 'runs'
  return 'overview'
})

function goTab(value: string) {
  const tab = tabs.value.find(item => item.value === value)
  if (tab && route.path !== tab.path) router.push(tab.path)
}

const progressPct = computed(() => {
  const value = store.syncing ? store.syncProgress : store.scanProgress
  if (!value || !value.total) return null
  return Math.max(3, Math.min(100, Math.round((value.done / value.total) * 100)))
})

const syncText = computed(() => {
  if (store.syncing) {
    const progress = store.syncProgress
    if (progress?.current) return progress.current
    return '正在同步上游…'
  }
  if (store.scanning) {
    const progress = store.scanProgress
    if (progress?.current) return `正在扫描 · ${progress.current}`
    const done = progress?.done || 0
    const totalCount = progress?.total || 0
    return totalCount ? `正在扫描作者… ${done} / ${totalCount}` : '正在扫描作者…'
  }
  return ''
})

async function syncNow() {
  await store.syncNow()
}

async function scanAll() {
  await store.startScan({ all: true, stale_days: 0 })
}

const stopping = ref(false)

watch(
  () => store.scanning,
  active => {
    if (!active) stopping.value = false
  },
)

async function stopScan() {
  if (stopping.value) return
  stopping.value = true
  const ok = await store.cancelScan()
  if (!ok) stopping.value = false
}

onMounted(async () => {
  if (!store.dashboard) {
    try {
      await store.loadDashboard()
    } catch (error) {
      store.notify(String(error), 'error')
    }
  }
})
</script>

<template>
  <section class="pw-rr-layout">
    <header class="pw-page-head">
      <div class="pw-ph-l">
        <h1>R&amp;R 管理</h1>
        <div class="pw-ph-meta">
          <span>活跃 <b>{{ formatCount(active) }}</b></span><i class="pw-sep-dot" />
          <span>待审 <b>{{ formatCount(pending) }}</b></span><i class="pw-sep-dot" />
          <span>Reject <b>{{ formatCount(reject) }}</b></span><i class="pw-sep-dot" />
          <span>上游 <b class="pw-mono">{{ upstreamShort }}</b></span>
          <template v-if="dashboard?.last_sync_at">
            <i class="pw-sep-dot" />
            <span>上次同步 <b>{{ relativeTime(dashboard.last_sync_at) }}</b></span>
          </template>
        </div>
      </div>
      <div class="pw-ph-actions">
        <button
          type="button"
          class="pw-btn"
          :class="{ busy: store.syncing }"
          :disabled="store.syncing || store.scanning"
          @click="syncNow"
        >
          <Icon name="refresh" /><span>同步上游</span>
        </button>
        <button
          v-if="store.scanning"
          type="button"
          class="pw-btn"
          :class="{ busy: stopping }"
          :disabled="stopping"
          @click="stopScan"
        >
          <Icon :name="stopping ? 'refresh' : 'stop'" /><span>{{ stopping ? '正在停止…' : '停止扫描' }}</span>
        </button>
        <button
          v-else
          type="button"
          class="pw-btn primary"
          :disabled="store.syncing"
          @click="scanAll"
        >
          <Icon name="search" /><span>全量扫描</span>
        </button>
      </div>
    </header>

    <div class="pw-kpi-grid">
      <div class="pw-kpi">
        <div class="pw-kpi-head">
          <span class="pw-kpi-title"><span class="pw-kpi-glyph"><Icon name="repeat" /></span>活跃 R&amp;R</span>
          <span class="pw-kpi-badge">{{ percent(active, total) }}</span>
        </div>
        <div class="pw-kpi-value"><RollingNumber :value="active" /></div>
        <div class="pw-kpi-hint">共 {{ formatCount(total) }} 条本地记录</div>
      </div>
      <div class="pw-kpi">
        <div class="pw-kpi-head">
          <span class="pw-kpi-title"><span class="pw-kpi-glyph"><Icon name="filter" /></span>待审队列</span>
          <span class="pw-kpi-badge gold">AI 初审</span>
        </div>
        <div class="pw-kpi-value"><RollingNumber :value="pending" /></div>
        <div class="pw-kpi-hint">{{ pending ? '机器规则 + AI 初审' : '队列已清空' }}</div>
      </div>
      <div class="pw-kpi">
        <div class="pw-kpi-head">
          <span class="pw-kpi-title"><span class="pw-kpi-glyph"><Icon name="x" /></span>Reject</span>
          <span class="pw-kpi-badge">{{ percent(reject, total) }}</span>
        </div>
        <div class="pw-kpi-value"><RollingNumber :value="reject" /></div>
        <div class="pw-kpi-hint">保留观察</div>
      </div>
      <div class="pw-kpi">
        <div class="pw-kpi-head">
          <span class="pw-kpi-title"><span class="pw-kpi-glyph"><Icon name="users" /></span>关注作者</span>
          <span class="pw-kpi-badge">上游 {{ formatCount(upstreamAuthors) }}</span>
        </div>
        <div class="pw-kpi-value"><RollingNumber :value="authors" /></div>
        <div class="pw-kpi-hint">启用扫描 {{ formatCount(activeAuthors) }} 位</div>
      </div>
    </div>

    <div class="pw-rr-tabs-row">
      <Seg :model-value="activeTab" :items="tabs" aria-label="R&R 视图" @update:model-value="goTab" />
    </div>

    <div v-if="store.syncing || store.scanning" class="pw-sync-strip">
      <span class="pw-sync-txt">{{ syncText }}</span>
      <span class="pw-progress-track" :class="{ indeterminate: progressPct === null }">
        <i :style="progressPct === null ? {} : { width: `${progressPct}%` }" />
      </span>
    </div>

    <RouterView />
  </section>
</template>
