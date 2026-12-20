<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import Drawer from '../components/Drawer.vue'
import EmptyState from '../components/EmptyState.vue'
import Icon from '../components/Icon.vue'
import { api } from '../lib/api'
import type { RunDetail, RunRow } from '../lib/types'
import { useAppStore } from '../stores/app'
import { formatCount, formatDateTime, runDuration, runModeLabel, runStatusMeta } from '../lib/ui'

const store = useAppStore()
const runs = ref<RunRow[]>([])
const loading = ref(false)
const error = ref('')
const drawerOpen = ref(false)
const detail = ref<RunDetail | null>(null)

const dashboard = computed(() => store.dashboard)
const upstreamShort = computed(() => dashboard.value?.upstream_sha ? dashboard.value.upstream_sha.slice(0, 8) : '未连接')

const reportText = computed(() => {
  if (!detail.value?.report) return ''
  try {
    return JSON.stringify(detail.value.report, null, 2)
  } catch {
    return String(detail.value.report)
  }
})

async function load() {
  loading.value = true
  error.value = ''
  try {
    runs.value = await api.listRuns(80)
  } catch (caught) {
    error.value = String(caught)
  } finally {
    loading.value = false
  }
}

async function openRun(run: RunRow) {
  drawerOpen.value = true
  detail.value = null
  try {
    detail.value = await api.getRun(run.id)
  } catch (caught) {
    store.notify(String(caught), 'error')
  }
}

onMounted(load)
</script>

<template>
  <section class="pw-card">
    <div class="pw-toolbar">
      <span class="pw-toolbar-meta">最近 {{ runs.length }} 次运行 · 上游 {{ upstreamShort }}</span>
      <span class="pw-spacer" />
      <button type="button" class="pw-text-btn" @click="load"><Icon name="refresh" />刷新</button>
    </div>

    <div v-if="error" class="pw-notice error" style="margin: 9px 14px 0">{{ error }}</div>

    <div class="pw-tbl-scroll">
      <table class="pw-tbl">
        <thead>
          <tr>
            <th>时间</th>
            <th>模式</th>
            <th>状态</th>
            <th class="pw-r">来源</th>
            <th class="pw-r">抓取</th>
            <th class="pw-r">新增</th>
            <th class="pw-r">变更</th>
            <th class="pw-r">耗时</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(run, index) in runs" :key="run.id" class="clickable" :style="{ '--i': index }" @click="openRun(run)">
            <td class="pw-mut">{{ formatDateTime(run.started_at) }}</td>
            <td class="pw-who">{{ runModeLabel(run.mode) }}</td>
            <td>
              <span class="pw-st" :class="runStatusMeta(run.status).tone">{{ runStatusMeta(run.status).label }}</span>
            </td>
            <td class="pw-r">{{ run.sources }}</td>
            <td class="pw-r">{{ formatCount(run.fetched) }}</td>
            <td class="pw-r">+{{ run.new_papers }}</td>
            <td class="pw-r">{{ run.changed_papers }}</td>
            <td class="pw-r pw-mut">{{ runDuration(run.started_at, run.finished_at) }}</td>
          </tr>
        </tbody>
      </table>
      <EmptyState
        v-if="!loading && !runs.length"
        compact
        title="还没有运行记录"
        text="同步上游或执行扫描后会出现在这里。"
        icon="runs"
      />
      <div v-if="loading && !runs.length" class="pw-loading-line">正在加载…</div>
    </div>

    <Drawer :open="drawerOpen" eyebrow="RUN DETAIL" @close="drawerOpen = false">
      <div v-if="!detail" class="pw-loading-line">正在读取…</div>
      <template v-else>
        <div class="pw-d-chips">
          <span class="pw-st" :class="runStatusMeta(detail.run.status).tone">{{ runStatusMeta(detail.run.status).label }}</span>
          <span class="pw-st mut">{{ runModeLabel(detail.run.mode) }}</span>
          <span class="pw-st mut">#{{ detail.run.id }}</span>
        </div>
        <h2 class="pw-d-title">{{ runModeLabel(detail.run.mode) }} #{{ detail.run.id }}</h2>
        <p class="pw-d-authors">
          {{ formatDateTime(detail.run.started_at) }} → {{ detail.run.finished_at ? formatDateTime(detail.run.finished_at) : '…' }}
        </p>
        <div class="pw-d-sec">
          <div class="pw-d-label">统计</div>
          <div class="pw-d-grid four">
            <div class="pw-d-cell"><span>SOURCES</span><b>{{ detail.run.sources }}</b></div>
            <div class="pw-d-cell"><span>FETCHED</span><b>{{ detail.run.fetched }}</b></div>
            <div class="pw-d-cell"><span>FAILED</span><b>{{ detail.run.failed }}</b></div>
            <div class="pw-d-cell"><span>NEW / CHANGED</span><b>{{ detail.run.new_papers }} / {{ detail.run.changed_papers }}</b></div>
          </div>
        </div>
        <div v-if="detail.run.error" class="pw-d-sec">
          <div class="pw-d-label">错误</div>
          <div class="pw-notice error" style="margin: 0">{{ detail.run.error }}</div>
        </div>
        <div v-if="reportText" class="pw-d-sec">
          <div class="pw-d-label">报告</div>
          <pre class="pw-pre">{{ reportText }}</pre>
        </div>
      </template>
    </Drawer>
  </section>
</template>
