<script setup>
import { computed, defineAsyncComponent, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import ProjectDialog from '../components/ProjectDialog.vue'
import QuotaPanel from '../components/QuotaPanel.vue'
import ExploreView from './ExploreView.vue'
import { dateTime, errorMessage, STATUS_COLORS, useProjectStore } from '../stores/project-store'
import { EMPTY_TASK_SUMMARY, shortTaskDate as shortDate, summarizeTasks } from '../utils/task-summary.mjs'
import { formatTokens, tokenSeries } from '../utils/token-usage.mjs'
import { useTabsStore } from '../stores/tab-store'
import { OPENCODE_ONLY } from '../utils/release-mode'

// package.json 的 submissionTracking 由 vite.config.js 在构建时注入；为 false 时投稿进展组件整个不打包。
const SUBMISSION_TRACKING = import.meta.env.VITE_BONGPROJECT_SUBMISSION_TRACKING === '1'
const SubmissionCard = SUBMISSION_TRACKING ? defineAsyncComponent(() => import('../components/SubmissionCard.vue')) : null

const store = useProjectStore()
const tabs = useTabsStore()
const router = useRouter()
const dialog = ref(null)
const exploreRef = ref(null)
const rowMenu = ref({ visible: false, x: 0, y: 0, project: null })
const view = ref('project')
const viewSwitchRef = ref(null)
const viewButtons = ref({})
const viewGliderStyle = ref({ opacity: 0, width: '0px', height: '0px', transform: 'translate(0px, 0px)' })
const search = ref('')
const expandedGroups = ref({ 进行中: true })
const pending = ref(false)
const focusPending = ref(0)
const taskSummaries = ref({})
let summaryToken = 0
let liveTimer = null
let livePoll = null
const loading = ref(true)
const notice = ref('')
const error = ref('')
let noticeTimer = null

const STATUS_ORDER = ['进行中', '探索中', '未开始', '已暂停', '已完成']
const DAY = 86400000
const visibleProjects = computed(() => store.projects.filter(item => item.explore_state !== 'failed'))
const focusProjects = computed(() => visibleProjects.value.filter(item => Number(item.focus) === 1).sort((a, b) => Number(b.updated_at || 0) - Number(a.updated_at || 0)))
const ongoingCount = computed(() => visibleProjects.value.filter(item => item.status === '进行中').length)
const staleCount = computed(() => {
  const cutoff = Date.now() - 7 * DAY
  return visibleProjects.value.filter(item => (item.status === '进行中' || item.status === '探索中') && (!item.last_file_at || Number(item.last_file_at) < cutoff)).length
})
const needle = computed(() => search.value.trim().toLocaleLowerCase())
const restGroups = computed(() => STATUS_ORDER.map(status => {
  const items = visibleProjects.value
    .filter(item => item.status === status && Number(item.focus) !== 1)
    .filter(item => !needle.value || `${item.name} ${item.description}`.toLocaleLowerCase().includes(needle.value))
    .sort((a, b) => Number(b.last_file_at || b.updated_at || 0) - Number(a.last_file_at || a.updated_at || 0))
  return { status, items }
}).filter(group => group.items.length))
const restTotal = computed(() => restGroups.value.reduce((sum, group) => sum + group.items.length, 0))
const exploreCount = computed(() => store.projects.filter(item => item.explore_state === 'exploring' || item.explore_state === 'failed').length)

function setViewButton(el, key) {
  const node = el?.$el || el
  if (node) viewButtons.value[key] = node
}
function updateViewGlider() {
  const container = viewSwitchRef.value
  const button = viewButtons.value[view.value]
  if (!container || !button) {
    viewGliderStyle.value = { opacity: 0, width: '0px', height: '0px', transform: 'translate(0px, 0px)' }
    return
  }
  const containerRect = container.getBoundingClientRect()
  const buttonRect = button.getBoundingClientRect()
  viewGliderStyle.value = {
    opacity: 1,
    width: `${buttonRect.width}px`,
    height: `${buttonRect.height}px`,
    transform: `translate(${buttonRect.left - containerRect.left - container.clientLeft}px, ${buttonRect.top - containerRect.top - container.clientTop}px)`
  }
}
function scheduleViewGlider() {
  nextTick(() => window.requestAnimationFrame(updateViewGlider))
}
watch([view, loading, () => visibleProjects.value.length, () => exploreCount.value], scheduleViewGlider)
watch(view, value => {
  if (value === 'explore') nextTick(() => exploreRef.value?.replayTokenMotion?.())
})

function taskSummary(item) { return taskSummaries.value[item.id] || EMPTY_TASK_SUMMARY }
async function loadTaskSummaries(projects) {
  const token = ++summaryToken
  const entries = await Promise.all(projects.map(async project => {
    try {
      const rows = project.bongmaster_id
        ? (await window.electronAPI.listBongmasterFormalTasks(project.id)).tasks || []
        : await window.electronAPI.listLocalTasks(project.id)
      return [project.id, summarizeTasks(rows)]
    } catch {
      return [project.id, summarizeTasks([])]
    }
  }))
  if (token !== summaryToken) return
  taskSummaries.value = Object.fromEntries(entries)
}
watch(focusProjects, list => { loadTaskSummaries(list) }, { immediate: true })
function recentName(item) { return item.recent?.name || '还没有文件' }
function recentTime(item) { return item.recent ? dateTime(item.recent.modified_at) : '' }
const tokenUsage = ref({})
let tokenUsageToken = 0

async function loadTokenUsage(projects) {
  const token = ++tokenUsageToken
  const entries = await Promise.all(projects.map(async project => {
    try {
      return [project.id, await window.electronAPI.chatTokenUsage(project.id)]
    } catch {
      return [project.id, null]
    }
  }))
  if (token !== tokenUsageToken) return
  tokenUsage.value = Object.fromEntries(entries)
}
watch(focusProjects, list => { loadTokenUsage(list) }, { immediate: true })

const tokenStats = item => tokenSeries(tokenUsage.value[item.id])

// 本地库写入不会触发 data_version，所以任务、token、项目状态在这里主动拉一次
let unsubscribeLive = []
function refreshLive(delay = 200) {
  clearTimeout(liveTimer)
  liveTimer = setTimeout(async () => {
    try { await store.load() } catch {
      loadTaskSummaries(focusProjects.value)
      loadTokenUsage(focusProjects.value)
    }
  }, delay)
}
function tokenChart(item) {
  const stats = tokenStats(item)
  if (!stats || !stats.total) return null
  const width = 226
  const height = 30
  const max = Math.max(...stats.series, 1)
  const step = width / (stats.series.length - 1)
  const points = stats.series.map((value, index) => [index * step, height - (value / max) * (height - 5) - 2.5])
  const line = points.map(([x, y], index) => `${index ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ')
  return { line, area: `${line} L${width} ${height} L0 ${height} Z`, last: points[points.length - 1], width, height }
}
function tokenLabel(item) {
  const stats = tokenStats(item)
  if (!stats) return '正在读取 token 用量'
  if (!stats.total) return '最近 14 天没有 token 用量'
  return `最近 14 天用了 ${formatTokens(stats.total)} token，今天 ${formatTokens(stats.today)}，${stats.activeDays} 天有使用`
}
function isGroupOpen(status) { return Boolean(needle.value) || Boolean(expandedGroups.value[status]) }
function toggleGroup(status) {
  expandedGroups.value = { ...expandedGroups.value, [status]: !expandedGroups.value[status] }
}

function openProject(item) {
  const tab = tabs.open(item)
  router.push({ name: 'Project', params: { id: item.id, section: tab.section || 'assets' } })
}
function openSection(item, section) {
  const tab = tabs.open(item, section)
  router.push({ name: 'Project', params: { id: item.id, section: tab.section || section } })
}
function closeRowMenu() {
  rowMenu.value = { visible: false, x: 0, y: 0, project: null }
}
function openRowMenu(item, event) {
  const width = 232
  const height = 268
  rowMenu.value = {
    visible: true,
    x: Math.max(8, Math.min(event.clientX, window.innerWidth - width - 8)),
    y: Math.max(8, Math.min(event.clientY, window.innerHeight - height - 8)),
    project: item
  }
}
async function toggleFocus(item) {
  if (focusPending.value) return
  focusPending.value = item.id
  error.value = ''
  showNotice('')
  try {
    if (Number(item.focus) === 1) {
      await store.setFocus(item.id, false)
    } else {
      await store.setFocus(item.id, true)
    }
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    focusPending.value = 0
  }
}
function menuAction(action) {
  const item = rowMenu.value.project
  if (!item) return closeRowMenu()
  closeRowMenu()
  if (action === 'open') return openProject(item)
  if (action === 'edit') return dialog.value.open(item)
  if (action === 'focus') return toggleFocus(item)
  if (action === 'detail') return openSection(item, 'detail')
  if (action === 'assets') return openSection(item, 'assets')
  if (action === 'literature') return openSection(item, 'literature')
  if (action === 'notes') return openSection(item, 'notes')
}
function onDocumentClick(event) {
  if (rowMenu.value.visible && !event.target.closest('.bp-overview-menu')) closeRowMenu()
}
function onDocumentKeydown(event) {
  if (event.key === 'Escape') closeRowMenu()
}
function onTableScroll(event) {
  if (event.target.closest?.('.bp-rest-groups')) closeRowMenu()
}

function showNotice(text, ms = 5000) {
  clearTimeout(noticeTimer)
  notice.value = text || ''
  if (!notice.value) return
  noticeTimer = setTimeout(() => { noticeTimer = null; notice.value = '' }, ms)
}
async function load() {
  try { await store.load() } catch (failure) { error.value = errorMessage(failure) } finally { loading.value = false }
}
async function syncProjects() {
  if (OPENCODE_ONLY) return
  pending.value = true
  error.value = ''
  showNotice('')
  try {
    const result = await store.syncProjects()
    if (result) {
      search.value = ''
      showNotice(`同步完成：拉取 ${result.pulled} 个（新增 ${result.pulledNew}、更新 ${result.pulledUpdated}），推送 ${result.pushed} 个（新建 ${result.pushedNew}、更新 ${result.pushedUpdated}）；跳过 ${result.skippedExploring} 个探索中项目。${result.notesMigrated ? `迁移便签 ${result.notesMigrated} 条。` : ''}`, 6000)
    }
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    pending.value = false
  }
}
function onSaved(project, created) {
  tabs.update(project)
  if (!created) return
  const tab = tabs.open(project)
  router.push({ name: 'Project', params: { id: project.id, section: tab.section || 'assets' } })
}
onMounted(() => {
  load()
  scheduleViewGlider()
  window.addEventListener('resize', scheduleViewGlider)
  document.fonts?.ready.then(scheduleViewGlider)
  const api = window.electronAPI
  unsubscribeLive = [
    api?.onBongmasterChange?.(() => refreshLive()),
    api?.onChatIndex?.(() => refreshLive()),
    api?.onProjectDbChange?.(() => refreshLive())
  ].filter(Boolean)
  livePoll = null
  document.addEventListener('click', onDocumentClick)
  document.addEventListener('keydown', onDocumentKeydown)
  document.addEventListener('scroll', onTableScroll, true)
})
onActivated(() => {
  if (!loading.value) refreshLive(0)
  clearInterval(livePoll)
  livePoll = window.setInterval(() => refreshLive(0), 15000)
})
onDeactivated(() => { clearInterval(livePoll); livePoll = null })
onBeforeUnmount(() => {
  for (const unsubscribe of unsubscribeLive) unsubscribe()
  unsubscribeLive = []
  clearTimeout(liveTimer)
  clearTimeout(noticeTimer)
  noticeTimer = null
  clearInterval(livePoll)
  window.removeEventListener('resize', scheduleViewGlider)
  document.removeEventListener('click', onDocumentClick)
  document.removeEventListener('keydown', onDocumentKeydown)
  document.removeEventListener('scroll', onTableScroll, true)
})
</script>

<template>
  <section class="bm-page bp-page bp-overview-page">
    <p v-if="error" class="bp-error" role="alert">{{ error }}</p>
    <p v-if="notice" class="bp-notice" role="status">{{ notice }}</p>
    <p v-if="loading" class="bp-empty">正在读取项目…</p>

    <template v-else>
      <header class="bp-overview-head">
        <div class="bp-overview-heading">
          <h1 class="bp-overview-title">项目概况</h1>
          <div ref="viewSwitchRef" class="bp-view-switch" role="group" aria-label="项目视图">
            <span class="bp-view-switch-glider" :style="viewGliderStyle" aria-hidden="true"></span>
            <button type="button" :ref="el => setViewButton(el, 'project')" :aria-pressed="view === 'project'" @click="view = 'project'">项目 <em>{{ visibleProjects.length }}</em></button>
            <button type="button" :ref="el => setViewButton(el, 'explore')" :aria-pressed="view === 'explore'" @click="view = 'explore'">探索 <em>{{ exploreCount }}</em></button>
          </div>
        </div>
        <div v-if="view === 'project'" class="bp-actions">
          <button v-if="!OPENCODE_ONLY" type="button" class="bm-btn bm-btn-ghost bp-overview-sync" :disabled="pending" :title="pending ? '正在同步…' : '与 BongMaster 同步'" :aria-label="pending ? '正在同步' : '与 BongMaster 同步'" @click="syncProjects"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9h12l-3.5-3.5M20 15H8l3.5 3.5"/></svg><span>{{ pending ? '同步中…' : '同步' }}</span></button>
          <button type="button" class="bm-btn bm-btn-primary" @click="dialog.open()">新建项目</button>
        </div>
        <div v-else class="bp-actions">
          <button type="button" class="bm-btn bm-btn-ghost" @click="exploreRef?.reload()">刷新</button>
          <button type="button" class="bm-btn bm-btn-primary" @click="exploreRef?.openCreate()">新建探索项目</button>
        </div>
      </header>

      <div v-show="view === 'project'" class="bp-overview-project-view">
      <div class="bp-overview-top">
        <section class="bp-focus-stats" aria-label="项目概况">
          <div class="bp-focus-stat"><span>全部项目</span><strong>{{ visibleProjects.length }}</strong><em>个</em></div>
          <div class="bp-focus-stat green"><span>当前焦点</span><strong>{{ focusProjects.length }}</strong><em>个</em></div>
          <div class="bp-focus-stat"><span>进行中</span><strong>{{ ongoingCount }}</strong><em>个</em></div>
          <div class="bp-focus-stat amber"><span>超过 7 天未动</span><strong>{{ staleCount }}</strong><em>个</em></div>
        </section>

        <div v-if="SUBMISSION_TRACKING" class="bp-overview-row">
          <QuotaPanel />
          <SubmissionCard variant="home" :projects="visibleProjects" class="bp-home-subs" />
        </div>
        <QuotaPanel v-else />
      </div>

      <div class="bp-overview-focus">
      <div class="bp-focus-section-head">
        <div><h2>当前焦点</h2></div>
        <span class="bp-mono bp-muted">{{ focusProjects.length }} 个</span>
      </div>

      <section class="bp-focus-grid" aria-label="当前焦点项目">
        <article v-for="item in focusProjects" :key="item.id" class="bp-focus-card" role="button" tabindex="0" @click="openProject(item)" @keydown.enter="openProject(item)" @contextmenu.prevent="openRowMenu(item, $event)" >
          <h3>{{ item.name }}</h3>
          <div class="bp-focus-tasks">
            <template v-if="taskSummary(item).loading">
              <p class="bp-focus-task-loading">正在读取任务…</p>
            </template>
            <template v-else>
              <div class="bp-focus-task-group">
                <span class="bp-focus-task-label doing">在做</span>
                <div class="bp-focus-task-list">
                  <div v-for="task in taskSummary(item).doing.slice(0, 2)" :key="task.id" class="bp-focus-task doing">
                    <i class="dot"></i><span class="name">{{ task.title }}</span><span class="due">{{ shortDate(task.date) }}</span>
                  </div>
                  <div v-if="!taskSummary(item).doing.length" class="bp-focus-task none">没有在做的任务</div>
                </div>
              </div>
              <div class="bp-focus-task-group">
                <span class="bp-focus-task-label">未做</span>
                <div class="bp-focus-task-list">
                  <div v-for="task in taskSummary(item).todo.slice(0, 2)" :key="task.id" class="bp-focus-task">
                    <i class="dot"></i><span class="name">{{ task.title }}</span><span class="due">{{ shortDate(task.date) }}</span>
                  </div>
                  <div v-if="!taskSummary(item).todo.length" class="bp-focus-task none good">待办已清空</div>
                </div>
              </div>
              <div class="bp-focus-task-foot"><b>{{ taskSummary(item).doing.length }}</b> 在做 <span>·</span> <b>{{ taskSummary(item).todo.length }}</b> 待办 <span>·</span> {{ taskSummary(item).done }} 已完成</div>
            </template>
          </div>
          <div class="bp-focus-token" role="img" :aria-label="tokenLabel(item)">
            <template v-if="tokenChart(item)">
              <div class="bp-focus-token-nums"><b>{{ formatTokens(tokenStats(item).today) }}</b><span>今日</span><em>14 日 {{ formatTokens(tokenStats(item).total) }}</em></div>
              <svg class="bp-focus-token-spark" :viewBox="`0 0 ${tokenChart(item).width} ${tokenChart(item).height}`" preserveAspectRatio="none" aria-hidden="true">
                <defs>
                  <linearGradient :id="`bp-token-fill-${item.id}`" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0" stop-color="#7fbfa3" stop-opacity=".38"/>
                    <stop offset="1" stop-color="#7fbfa3" stop-opacity="0"/>
                  </linearGradient>
                </defs>
                <path :d="tokenChart(item).area" :fill="`url(#bp-token-fill-${item.id})`"/>
                <path :d="tokenChart(item).line" fill="none" stroke="#4f9d7e" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"/>
                <circle :cx="tokenChart(item).last[0]" :cy="tokenChart(item).last[1]" r="2.6" fill="#1f9d6b"/>
              </svg>
            </template>
            <p v-else class="bp-focus-token-empty">{{ tokenStats(item) ? '近 14 天没有用量' : '正在读取用量…' }}</p>
          </div>
          <div class="bp-focus-token-foot" :class="{ 'is-live': tokenStats(item) && tokenStats(item).today > 0 }">
            <span class="bp-focus-token-dot" aria-hidden="true"></span>
            <span>{{ tokenStats(item) && tokenStats(item).total ? `日均 ${formatTokens(Math.round(tokenStats(item).total / Math.max(1, tokenStats(item).activeDays)))}` : '等待第一次对话' }}</span>
            <span class="bp-focus-token-days">{{ tokenStats(item) ? `${tokenStats(item).activeDays} 天有使用` : '' }}</span>
          </div>
        </article>
      </section>
      </div>

      <div class="bp-overview-group">
      <div class="bp-rest-toolbar">
        <div><h2>其余项目</h2><span>{{ restTotal }} 个</span></div>
        <input v-model="search" type="search" class="bm-form-control bp-focus-search" aria-label="搜索其余项目" placeholder="搜索其余项目" />
      </div>

      <section v-if="restGroups.length" class="bp-rest-groups" aria-label="其余项目">
        <div v-for="group in restGroups" :key="group.status" class="bp-rest-group">
          <button type="button" class="bp-rest-group-head" :aria-expanded="isGroupOpen(group.status)" @click="toggleGroup(group.status)">
            <span class="bm-badge" :class="'bm-badge-' + STATUS_COLORS[group.status]">{{ group.status }}</span>
            <strong>{{ group.items.length }}</strong>
            <span class="bp-rest-hint">{{ isGroupOpen(group.status) ? '收起' : '展开' }}</span>
          </button>
          <div v-if="isGroupOpen(group.status)" class="bp-rest-rows">
            <button v-for="item in group.items" :key="item.id" type="button" class="bp-rest-row" @click="openProject(item)" @contextmenu.prevent="openRowMenu(item, $event)">
              <span class="bp-rest-name">{{ item.name }}</span>
              <span class="bp-rest-recent">{{ item.recent ? `${item.recent.name} · ${recentTime(item)}` : '还没有文件' }}</span>
              <span class="bp-rest-count">{{ item.asset_count }} 个文件</span>
              <span class="bp-rest-arrow" aria-hidden="true">›</span>
            </button>
          </div>
        </div>
      </section>
      <section v-else class="bp-panel bp-empty">
        <p>{{ search ? '没有匹配的项目。' : '还没有项目。' }}</p>
      </section>
      </div>
      </div>

      <ExploreView ref="exploreRef" v-show="view === 'explore'" embedded />

      <div v-if="rowMenu.visible" class="bp-overview-menu bp-cmenu" :style="{ left: `${rowMenu.x}px`, top: `${rowMenu.y}px` }" role="menu" @click.stop @contextmenu.prevent>
        <button type="button" class="bp-overview-menu-item" role="menuitem" @click="menuAction('open')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 5h16v14H4z"/><path d="M8 9h8M8 13h5"/></svg>
          <span>打开项目</span>
        </button>
        <button type="button" class="bp-overview-menu-item" role="menuitem" @click="menuAction('detail')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z"/><path d="M12 8h.01M12 11v5"/></svg>
          <span>项目详情</span>
        </button>
        <button type="button" class="bp-overview-menu-item" role="menuitem" @click="menuAction('edit')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 20h4l10-10-4-4L4 16Z"/><path d="m13.5 6.5 4 4"/></svg>
          <span>编辑项目信息</span>
        </button>
        <button type="button" class="bp-overview-menu-item" role="menuitem" :disabled="focusPending === rowMenu.project?.id" @click="menuAction('focus')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.3l-5.6 2.9 1.1-6.2L3 9.6l6.2-.9Z"/></svg>
          <span>{{ Number(rowMenu.project?.focus) === 1 ? '移出焦点' : '设为焦点' }}</span>
        </button>
        <div class="bp-overview-menu-divider" role="separator"></div>
        <button type="button" class="bp-overview-menu-item" role="menuitem" @click="menuAction('assets')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/></svg>
          <span>资产</span>
        </button>
        <button type="button" class="bp-overview-menu-item" role="menuitem" @click="menuAction('literature')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M12 6c-2-2-5-2-8-1v13c3-1 6-1 8 1 2-2 5-2 8-1V5c-3-1-6-1-8 1Z"/><path d="M12 6v13"/></svg>
          <span>文献</span>
        </button>
        <button type="button" class="bp-overview-menu-item" role="menuitem" @click="menuAction('notes')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M5 4h11l3 3v13H5z"/><path d="M8 9h8M8 13h8M8 17h5"/></svg>
          <span>笔记</span>
        </button>
      </div>
      <ProjectDialog ref="dialog" @saved="onSaved" />
    </template>
  </section>
</template>

<style scoped>
.bp-focus-section-head .bp-mono { font-size: 12.5px; }
.bp-overview-page .bp-overview-menu-item { font-size: 13.5px; }
.bp-overview-page { padding-top: 12px; }
.bp-overview-head { padding: 2px 0 8px; }
.bp-overview-heading { display: flex; align-items: center; gap: 14px; min-width: 0; }
.bp-overview-sync { display: inline-flex; align-items: center; gap: 5px; height: 29px; padding: 0 11px; }
.bp-overview-sync svg { width: 13px; height: 13px; flex: none; }
.bp-view-switch { position: relative; display: inline-flex; align-items: center; gap: 2px; padding: 2px; border: 1px solid var(--bm-border-default); border-radius: 6px; background: var(--bm-bg-hover); }
.bp-view-switch-glider { position: absolute; left: 0; top: 0; z-index: 0; border: 1px solid var(--bm-border-default); border-radius: 4px; background: var(--bm-bg-card); box-shadow: 0 1px 2px #37352f08; pointer-events: none; will-change: transform, width, height; transition: transform 320ms cubic-bezier(.34, 1.45, .64, 1), width 320ms cubic-bezier(.34, 1.45, .64, 1), height 320ms cubic-bezier(.34, 1.45, .64, 1), opacity 160ms ease; }
.bp-view-switch button { position: relative; z-index: 1; min-height: 25px; padding: 3px 10px; border: 1px solid transparent; border-radius: 4px; background: transparent; color: var(--bm-text-secondary); font-size: 12.5px; font-weight: 620; transition: color 160ms ease; }
.bp-view-switch button:hover { background: transparent; color: var(--bm-text-primary); }
.bp-view-switch button[aria-pressed="true"] { border-color: transparent; background: transparent; color: var(--bm-text-primary); box-shadow: none; }
.bp-view-switch em { margin-left: 3px; color: var(--bm-text-muted); font: 10.5px var(--bm-font-data); font-style: normal; }
.bp-overview-top { display: flex; flex-direction: column; gap: 8px; margin: 2px 0 14px; }
.bp-focus-stats { display: flex; align-items: stretch; margin: 0; overflow: hidden; border: 1px solid var(--bm-border-default); border-radius: 7px; background: var(--bm-bg-card); box-shadow: var(--bm-shadow-sm); }
.bp-overview-top .bp-focus-stat { position: relative; flex: 1; min-width: 0; display: flex; align-items: baseline; justify-content: space-between; gap: 0; padding: 8px 13px; border: 0; border-radius: 0; background: transparent; box-shadow: none; }
.bp-overview-top .bp-focus-stat + .bp-focus-stat::before { content: ''; position: absolute; left: 0; top: 9px; bottom: 9px; width: 1px; background: var(--bm-border-subtle); }
.bp-overview-top .bp-focus-stat span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11.5px; letter-spacing: .02em; }
.bp-overview-top .bp-focus-stat strong { flex: none; margin-top: 0; font-size: 18px; line-height: 1.1; letter-spacing: -.03em; }
.bp-overview-top .bp-focus-stat em { flex: none; margin-left: 2px; font-size: 9.5px; }
.bp-overview-top :deep(.bp-quota) { min-width: 0; margin: 0; }
.bp-overview-row { --bp-subs-width: clamp(340px, 38%, 400px); position: relative; display: grid; grid-template-columns: minmax(0, 1fr) var(--bp-subs-width); gap: 8px; min-width: 0; }
.bp-overview-row > :deep(.bp-quota-shell) { grid-column: 1; min-width: 0; }
.bp-home-subs { position: absolute; inset-block: 0; inset-inline-end: 0; width: var(--bp-subs-width); min-width: 0; height: auto; }
@media (max-width: 980px) { .bp-overview-row { display: flex; flex-direction: column; } .bp-home-subs { position: static; width: 100%; min-width: 0; } }
.bp-focus-stat { padding: 10px 12px; border: 1px solid var(--bm-border-default); border-radius: 7px; background: var(--bm-bg-card); box-shadow: var(--bm-shadow-sm); }
.bp-focus-stat span { display: block; color: var(--bm-text-muted); font-size: 12px; letter-spacing: .03em; }
.bp-focus-stat strong { display: inline-block; margin-top: 2px; font: 700 22px/1.15 var(--bm-font-heading); letter-spacing: -.04em; }
.bp-focus-stat em { margin-left: 3px; color: var(--bm-text-muted); font: 11px var(--bm-font-data); font-style: normal; }
.bp-focus-stat.green strong { color: var(--bm-accent-teal); }
.bp-focus-stat.amber strong { color: #805514; }
.bp-focus-section-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 12px; padding: 2px 0 8px; }
.bp-focus-section-head h2 { font-size: 19px; letter-spacing: -.03em; }
.bp-focus-section-head p { margin-top: 3px; color: var(--bm-text-muted); font-size: 12.5px; }
.bp-focus-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(244px, 1fr)); gap: 8px; }
.bp-focus-card { display: flex; flex-direction: column; min-width: 0; min-height: 150px; padding: 11px 12px 10px; overflow: hidden; cursor: pointer; border: 1px solid var(--bm-border-default); border-radius: 8px; background: var(--bm-bg-card); box-shadow: var(--bm-shadow-sm); transition: transform 160ms ease, box-shadow 160ms ease, border-color 160ms ease; }
.bp-focus-card:hover { transform: translateY(-2px); border-color: #cbd4d2; box-shadow: 0 7px 20px #37352f12; }
.bp-focus-card h3 { margin: 0 0 4px; overflow: hidden; font-size: 15.5px; letter-spacing: -.02em; text-overflow: ellipsis; white-space: nowrap; }
.bp-focus-tasks { display: grid; gap: 5px; margin: 2px 0 0; }
.bp-focus-task-group { display: grid; grid-template-columns: 30px minmax(0, 1fr); gap: 5px; align-items: start; }
.bp-focus-task-label { padding-top: 2px; color: var(--bm-text-tertiary); font: 650 11px var(--bm-font-data); letter-spacing: .04em; }
.bp-focus-task-label.doing { color: var(--bm-accent-blue-hover); }
.bp-focus-task-list { display: grid; gap: 2px; min-width: 0; }
.bp-focus-task { display: flex; align-items: center; gap: 5px; min-width: 0; color: var(--bm-text-secondary); font-size: 13px; line-height: 1.35; }
.bp-focus-task .dot { width: 5px; height: 5px; flex: none; border-radius: 50%; background: var(--bm-accent-blue); }
.bp-focus-task:not(.doing) .dot { background: transparent; border: 1px solid var(--bm-border-strong); }
.bp-focus-task .name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bp-focus-task .due { flex: none; margin-left: auto; padding-left: 5px; color: var(--bm-text-muted); font: 11px var(--bm-font-data); }
.bp-focus-task.doing .name { color: var(--bm-text-primary); font-weight: 550; }
.bp-focus-task.none { color: var(--bm-text-tertiary); font-size: 12px; font-style: italic; }
.bp-focus-task.none.good { color: var(--bm-accent-teal); font-style: normal; }
.bp-focus-task-foot { padding-left: 35px; color: var(--bm-text-muted); font: 11.5px var(--bm-font-data); }
.bp-focus-task-foot b { color: var(--bm-text-secondary); font-weight: 650; }
.bp-focus-task-foot span { opacity: .45; }
.bp-focus-task-loading { margin: 2px 0; color: var(--bm-text-tertiary); font: 12px var(--bm-font-data); }
.bp-focus-token { margin: auto 0 0; padding-top: 9px; }
.bp-focus-token-nums { display: flex; align-items: baseline; gap: 5px; color: var(--bm-text-muted); font: 11.5px var(--bm-font-data); }
.bp-focus-token-nums b { color: var(--bm-text-primary); font-size: 14.5px; font-weight: 650; letter-spacing: -.01em; }
.bp-focus-token-nums em { margin-left: auto; color: var(--bm-text-tertiary); font-style: normal; }
.bp-focus-token-spark { display: block; width: 100%; height: 30px; margin-top: 3px; }
.bp-focus-token-empty { display: flex; align-items: center; height: 30px; margin: 3px 0 0; color: var(--bm-text-tertiary); font: 12px var(--bm-font-data); }
.bp-focus-token-foot { display: flex; align-items: center; gap: 6px; margin: 9px -12px -10px; padding: 6px 12px 8px; overflow: hidden; border-top: 1px solid #f1eee7; background: linear-gradient(180deg, #fdfcf9, #faf9f4); color: var(--bm-text-muted); font: 11.5px var(--bm-font-data); white-space: nowrap; }
.bp-focus-token-dot { width: 5px; height: 5px; flex: none; border-radius: 50%; background: #c3c8c4; }
.bp-focus-token-foot.is-live .bp-focus-token-dot { background: #1f9d6b; }
.bp-focus-token-days { margin-left: auto; color: var(--bm-text-tertiary); }
.bp-focus-recent { overflow: hidden; color: var(--bm-text-muted); font: 11.5px var(--bm-font-data); text-overflow: ellipsis; white-space: nowrap; }
.bp-focus-recent b { color: var(--bm-text-primary); font-weight: 600; }
.bp-rest-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin: 16px 0 7px; }
.bp-rest-toolbar > div { display: flex; align-items: baseline; gap: 7px; }
.bp-rest-toolbar h2 { font-size: 17px; letter-spacing: -.02em; }
.bp-rest-toolbar span { color: var(--bm-text-muted); font: 11.5px var(--bm-font-data); }
.bp-focus-search { width: 220px; height: 30px; padding: 4px 9px; font-size: 13px; }
.bp-rest-groups { border: 1px solid var(--bm-border-default); border-radius: 8px; background: var(--bm-bg-card); overflow: hidden; box-shadow: var(--bm-shadow-sm); }
.bp-rest-group + .bp-rest-group { border-top: 1px solid var(--bm-border-default); }
.bp-rest-group-head { display: flex; align-items: center; gap: 6px; width: 100%; padding: 8px 11px; border: 0; background: #fbfaf7; color: var(--bm-text-muted); text-align: left; font-size: 12.5px; }
.bp-rest-group-head:hover { background: var(--bm-bg-hover); }
.bp-rest-group-head strong { color: var(--bm-text-primary); font: 600 12px var(--bm-font-data); }
.bp-rest-hint { margin-left: auto; color: var(--bm-text-muted); font: 11.5px var(--bm-font-data); }
.bp-rest-row { display: grid; grid-template-columns: minmax(0, 1.35fr) minmax(0, 1.5fr) 90px 20px; gap: 10px; align-items: center; width: 100%; padding: 10px 11px; border: 0; border-top: 1px solid var(--bm-border-subtle); background: transparent; color: var(--bm-text-secondary); text-align: left; font-size: 13px; }
.bp-rest-row:hover { background: var(--bm-bg-hover); }
.bp-rest-name { overflow: hidden; color: var(--bm-text-primary); font-size: 14.5px; font-weight: 620; text-overflow: ellipsis; white-space: nowrap; }
.bp-rest-recent { overflow: hidden; color: var(--bm-text-muted); font: 11.5px var(--bm-font-data); text-overflow: ellipsis; white-space: nowrap; }
.bp-rest-count { color: var(--bm-text-muted); font: 11.5px var(--bm-font-data); }
.bp-rest-arrow { color: var(--bm-text-tertiary); text-align: right; font-size: 16px; }
@media (max-width: 1180px) { .bp-focus-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (max-width: 760px) { .bp-focus-stats { display: grid; grid-template-columns: 1fr 1fr; } .bp-overview-top .bp-focus-stat:nth-child(3) { border-top: 1px solid var(--bm-border-subtle); } .bp-overview-top .bp-focus-stat:nth-child(3)::before { display: none; } .bp-overview-top .bp-focus-stat:nth-child(4) { border-top: 1px solid var(--bm-border-subtle); } .bp-focus-grid { grid-template-columns: 1fr; } .bp-rest-row { grid-template-columns: minmax(0,1.3fr) minmax(0,1.4fr) 22px; } .bp-rest-count { display: none; } .bp-focus-search { width: 140px; } }
.bp-overview-page {
  --bp-primary-bg: color-mix(in srgb, var(--bm-accent-blue) 18%, var(--bm-bg-card));
  --bp-primary-hover: color-mix(in srgb, var(--bm-accent-blue) 28%, var(--bm-bg-card));
  --bp-primary-text: color-mix(in srgb, var(--bm-accent-blue) 46%, var(--bm-text-primary));
  --bp-primary-border: color-mix(in srgb, var(--bm-accent-blue) 26%, transparent);
}
.bp-overview-page .bm-btn { border-radius: 999px; }
.bp-overview-page .bm-btn-primary { border: 0; background: var(--bp-primary-bg); color: var(--bp-primary-text); box-shadow: none; }
.bp-overview-page .bm-btn-primary:hover:not(:disabled) { border: 0; background: var(--bp-primary-hover); color: var(--bm-text-primary); box-shadow: none; transform: none; }
.bp-view-switch { border: 0; border-radius: 999px; }
.bp-view-switch-glider { border: 0; border-radius: 999px; }
.bp-view-switch button { border-radius: 999px; font-size: 11.5px; font-weight: 500; }
.bp-focus-stats { border-color: var(--bm-border-subtle); border-radius: 13px; box-shadow: 0 1px 2px #17181a05; }
.bp-focus-card { border-color: var(--bm-border-subtle); border-radius: 15px; box-shadow: 0 1px 2px #17181a05; transition: transform 180ms cubic-bezier(.22,1,.36,1), border-color 160ms ease, box-shadow 180ms ease; }
.bp-focus-card:hover { transform: translateY(-1px); border-color: var(--bm-border-default); box-shadow: 0 5px 16px #17181a0d; }
.bp-focus-search { border-radius: 999px; font-size: 11px; }
.bp-rest-groups { border-color: var(--bm-border-subtle); border-radius: 15px; box-shadow: 0 1px 2px #17181a05; }
.bp-rest-group-head { background: var(--bm-bg-hover); }
@keyframes bpOverviewRise { from { opacity: 0; transform: translateY(9px); } to { opacity: 1; transform: none; } }
@media (prefers-reduced-motion: no-preference) {
  .bp-focus-card { animation: bpOverviewRise 480ms cubic-bezier(.22,1,.36,1) both; }
  .bp-focus-card:nth-child(2) { animation-delay: 35ms; }
  .bp-focus-card:nth-child(3) { animation-delay: 70ms; }
  .bp-focus-card:nth-child(4) { animation-delay: 105ms; }
}
</style>

<style scoped>
/* 4 倍数间距体系：页边距 24 · 组间距/卡片间距 16 · 卡片内边距 16 · 标题与内容 8 · 图标与文字 4；统一由 gap 控制。
   「当前焦点」卡片区保持改动前原样（不套用 4 倍数覆盖），只调整页头/顶部统计/其余项目。 */
.bm-page.bp-page.bp-overview-page { display: flex; flex-direction: column; gap: 16px; padding: 24px; }
.bp-overview-page > * { margin: 0; }
.bp-overview-head { padding: 0; gap: 16px; }
.bp-overview-heading { gap: 16px; }
.bp-overview-title { margin: 0; font-size: 20px; line-height: 24px; }
.bp-overview-head .bp-actions { display: flex; align-items: center; gap: 8px; }
.bp-overview-head .bm-btn, .bp-overview-sync { height: 32px; min-height: 32px; padding: 0 12px; }
.bp-overview-sync { gap: 4px; }
.bp-view-switch { gap: 4px; padding: 4px; }
.bp-view-switch button { min-height: 24px; padding: 0 12px; line-height: 24px; }
.bp-view-switch em { margin-left: 4px; }
.bp-overview-project-view { display: flex; flex-direction: column; gap: 16px; }
.bp-overview-project-view > * { margin: 0; }
.bp-overview-top { gap: 16px; margin: 0; }
.bp-overview-row { gap: 16px; }
.bp-overview-top .bp-focus-stat { gap: 8px; padding: 8px 16px; }
.bp-overview-top .bp-focus-stat + .bp-focus-stat::before { top: 8px; bottom: 8px; }
.bp-overview-top .bp-focus-stat em { margin-left: 4px; }
.bp-overview-group { display: flex; flex-direction: column; gap: 8px; }
.bp-overview-group > * { margin: 0; }
.bp-rest-toolbar { padding: 0; margin: 0; gap: 8px; }
.bp-rest-toolbar > div { gap: 8px; }
.bp-rest-toolbar h2 { margin: 0; font-size: 15px; line-height: 24px; }
.bp-focus-search { width: 240px; height: 32px; padding: 0 12px; font-size: 12px; }
.bp-rest-groups { border-radius: 12px; }
.bp-rest-group-head { min-height: 36px; gap: 8px; padding: 8px 16px; }
.bp-rest-hint { margin-left: auto; }
.bp-rest-row { min-height: 40px; gap: 16px; padding: 8px 16px; }
@media (max-width: 760px) {
  .bm-page.bp-page.bp-overview-page { padding: 16px; }
  .bp-focus-search { width: 160px; }
}
</style>
