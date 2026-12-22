<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import ProjectDialog from '../components/ProjectDialog.vue'
import AnimatedNumber from '../components/AnimatedNumber.vue'
import { dateTime, errorMessage, useProjectStore } from '../stores/project-store'
import { useTabsStore } from '../stores/tab-store'
import { EMPTY_TASK_SUMMARY, shortTaskDate, summarizeTasks } from '../utils/task-summary.mjs'
import { formatTokens, tokenSeries } from '../utils/token-usage.mjs'

const props = defineProps({ embedded: { type: Boolean, default: false } })
const store = useProjectStore()
const tabs = useTabsStore()
const router = useRouter()
const dialog = ref(null)
const failDialog = ref(null)
const failTarget = ref(null)
const failReason = ref('证据不足')
const failNote = ref('')
const rowMenu = ref({ visible: false, x: 0, y: 0, project: null })
const pending = ref(0)
const notice = ref('')
const error = ref('')
const taskSummaries = ref({})
const tokenMotionKey = ref(0)
let summaryToken = 0
let unsubscribers = []

const REASONS = ['证据不足', '数据不可得', '方向不成立', '资源不够', '其他']
const active = computed(() => store.projects.filter(project => project.explore_state === 'exploring' || (project.status === '探索中' && project.explore_state !== 'failed')))
const failed = computed(() => store.projects.filter(project => project.explore_state === 'failed'))
const graduated = computed(() => store.projects.filter(project => project.explore_state === 'graduated'))
const closed = computed(() => [...failed.value, ...graduated.value].sort((a, b) => Number(b.explore_closed_at || 0) - Number(a.explore_closed_at || 0)))
const averageDays = computed(() => {
  if (!active.value.length) return null
  const total = active.value.reduce((sum, project) => sum + daysExploring(project), 0)
  return Math.round(total / active.value.length)
})
const hatchRate = computed(() => {
  const done = failed.value.length + graduated.value.length
  return done ? Math.round((graduated.value.length / done) * 100) : null
})

function daysExploring(project) {
  const start = Number(project.explore_started_at || project.created_at || Date.now())
  return Math.max(0, Math.floor((Date.now() - start) / 86400000))
}
const tokenUsage = ref({})
const todayTokenTotal = ref(0)
let tokenUsageToken = 0
async function loadTokenUsage(projects) {
  const token = ++tokenUsageToken
  const [total, entries] = await Promise.all([
    window.electronAPI.chatTokenTodayTotal().catch(() => 0),
    Promise.all(projects.map(async project => {
      try {
        return [project.id, await window.electronAPI.chatTokenUsage(project.id)]
      } catch {
        return [project.id, null]
      }
    }))
  ])
  if (token !== tokenUsageToken) return
  todayTokenTotal.value = Math.max(0, Number(total) || 0)
  tokenUsage.value = Object.fromEntries(entries)
}
const tokenStats = project => tokenSeries(tokenUsage.value[project.id], 30)
const MODEL_COLORS = ['#2f6fd0', '#1f9d6b', '#b98a00']
function tokenBars(project) {
  const stats = tokenStats(project)
  if (!stats) return []
  const max = Math.max(...stats.series, 1)
  return stats.series.map((value, index) => {
    const date = new Date()
    date.setHours(0, 0, 0, 0)
    date.setDate(date.getDate() - (stats.series.length - 1 - index))
    return {
      height: `${Math.max(3, Math.round((value / max) * 38))}px`,
      zero: !value,
      today: index === stats.series.length - 1 && value > 0,
      title: `${date.getMonth() + 1}/${date.getDate()} · ${formatTokens(value)}`
    }
  })
}
function barStart(project) {
  const stats = tokenStats(project)
  if (!stats) return ''
  const date = new Date()
  date.setHours(0, 0, 0, 0)
  date.setDate(date.getDate() - (stats.series.length - 1))
  return `${date.getMonth() + 1}/${date.getDate()}`
}
function tokenModels(project) {
  const usage = tokenUsage.value[project.id]
  return (usage?.models || []).slice(0, 3).map((model, index) => ({
    name: String(model.model || '').split('/').filter(Boolean).pop() || '未知模型',
    full: String(model.model || ''),
    share: Math.round((Number(model.share) || 0) * 100),
    color: MODEL_COLORS[index] || '#9aa3ad'
  }))
}
function donutSegments(project) {
  const usage = tokenUsage.value[project.id]
  const models = (usage?.models || []).slice(0, 3)
  const c = 2 * Math.PI * 17
  let offset = 0
  const segments = models.map((model, index) => {
    const share = Math.max(0, Math.min(1, Number(model.share) || 0))
    const len = share * c
    const segment = { color: MODEL_COLORS[index] || '#9aa3ad', dash: `${len.toFixed(2)} ${(c - len).toFixed(2)}`, offset: (-offset).toFixed(2) }
    offset += len
    return segment
  })
  if (offset < c - 0.5) segments.push({ color: '#f0eeea', dash: `${(c - offset).toFixed(2)} ${offset.toFixed(2)}`, offset: (-offset).toFixed(2) })
  return segments
}
function projectShare(project) {
  const stats = tokenStats(project)
  if (!stats || !stats.today || !todayTokenTotal.value) return 0
  return Math.round((stats.today / todayTokenTotal.value) * 100)
}
function peakTokens(project) {
  const stats = tokenStats(project)
  return stats ? Math.max(...stats.series) : 0
}
function tokenLabel(project) {
  const stats = tokenStats(project)
  if (!stats) return '正在读取 token 用量'
  if (!stats.total) return '最近 30 天没有 token 用量'
  return `最近 30 天用了 ${formatTokens(stats.total)} token，今天 ${formatTokens(stats.today)}，${stats.activeDays} 天有使用`
}
function recentActivity(project) {
  return project.last_file_at ? dateTime(project.last_file_at) : (project.updated_at ? dateTime(project.updated_at) : '—')
}
function reasonText(project) {
  if (project.explore_state === 'graduated') return `转为正式项目 · 当前${project.status}`
  return project.explore_reason || '未填写原因'
}

async function load() {
  error.value = ''
  try { await store.load() } catch (failure) { error.value = errorMessage(failure) }
}
const api = window.electronAPI
let projectTimer = null
let tokenTimer = null
let taskTimer = null
let noticeTimer = null
watch(notice, value => {
  clearTimeout(noticeTimer)
  if (!value) return
  noticeTimer = setTimeout(() => { notice.value = '' }, 4800)
})
function scheduleProjectReload() {
  clearTimeout(projectTimer)
  projectTimer = setTimeout(async () => {
    try { await store.load() } catch { /* 保留当前列表 */ }
  }, 350)
}
function scheduleTokenReload() {
  clearTimeout(tokenTimer)
  tokenTimer = setTimeout(() => loadTokenUsage(active.value), 700)
}
function scheduleTaskReload() {
  clearTimeout(taskTimer)
  taskTimer = setTimeout(() => loadTaskSummaries(active.value), 500)
}
function taskSummary(project) { return taskSummaries.value[project.id] || EMPTY_TASK_SUMMARY }
async function loadTaskSummaries(projects) {
  const token = ++summaryToken
  const entries = await Promise.all(projects.map(async project => {
    try { return [project.id, summarizeTasks(await window.electronAPI.listLocalTasks(project.id))] }
    catch { return [project.id, summarizeTasks([])] }
  }))
  if (token !== summaryToken) return
  taskSummaries.value = Object.fromEntries(entries)
}
watch(active, list => { loadTaskSummaries(list); loadTokenUsage(list) }, { immediate: true })
async function onSaved() {
  notice.value = '已创建探索项目。'
  await load()
}
async function promote(project) {
  pending.value = project.id
  error.value = ''
  notice.value = ''
  try {
    const next = await store.explore(project.id, 'promote')
    tabs.update(next)
    notice.value = `「${project.name}」已转为进行中。`
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    pending.value = 0
  }
}
function askFail(project) {
  failTarget.value = project
  failReason.value = '证据不足'
  failNote.value = ''
  failDialog.value.showModal()
}
async function confirmFail() {
  if (!failTarget.value || pending.value) return
  const project = failTarget.value
  const reason = failNote.value.trim() ? `${failReason.value}：${failNote.value.trim()}` : failReason.value
  pending.value = project.id
  error.value = ''
  try {
    await store.explore(project.id, 'fail', reason)
    tabs.close(project.id)
    failDialog.value.close()
    notice.value = `「${project.name}」已标记为探索失败，结论保留在下方。`
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    pending.value = 0
  }
}
async function reopen(project) {
  pending.value = project.id
  error.value = ''
  try {
    await store.explore(project.id, 'reopen')
    notice.value = `「${project.name}」已重新进入探索。`
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    pending.value = 0
  }
}
function open(project) {
  const tab = tabs.open(project)
  router.push({ name: 'Project', params: { id: project.id, section: tab.section || 'assets' } })
}
function closeRowMenu() {
  rowMenu.value = { visible: false, x: 0, y: 0, project: null }
}
function openRowMenu(project, event) {
  const width = 232
  const height = project.explore_state === 'exploring' ? 142 : 92
  rowMenu.value = {
    visible: true,
    x: Math.max(8, Math.min(event.clientX, window.innerWidth - width - 8)),
    y: Math.max(8, Math.min(event.clientY, window.innerHeight - height - 8)),
    project
  }
}
function menuAction(action) {
  const project = rowMenu.value.project
  if (!project) return closeRowMenu()
  closeRowMenu()
  if (action === 'open') return open(project)
  if (action === 'promote') return promote(project)
  if (action === 'fail') return askFail(project)
  if (action === 'reopen') return reopen(project)
}
function onDocumentClick(event) {
  if (rowMenu.value.visible && !event.target.closest('.bp-explore-menu')) closeRowMenu()
}
function onDocumentKeydown(event) {
  if (event.key === 'Escape') closeRowMenu()
}
function onRowMenuScroll(event) {
  if (event.target.closest?.('.bp-explore-table-wrap')) closeRowMenu()
}
function replayTokenMotion() { tokenMotionKey.value += 1 }
defineExpose({ reload: load, openCreate: () => dialog.value.open(), replayTokenMotion })
onMounted(() => {
  load()
  unsubscribers = [
    api.onChatIndex?.(scheduleTokenReload),
    api.onProjectDbChange?.(scheduleProjectReload),
    api.onBongmasterChange?.(scheduleTaskReload)
  ].filter(Boolean)
  document.addEventListener('click', onDocumentClick)
  document.addEventListener('keydown', onDocumentKeydown)
  document.addEventListener('scroll', onRowMenuScroll, true)
})
onBeforeUnmount(() => {
  for (const unsubscribe of unsubscribers) unsubscribe()
  clearTimeout(projectTimer)
  clearTimeout(tokenTimer)
  clearTimeout(taskTimer)
  clearTimeout(noticeTimer)
  document.removeEventListener('click', onDocumentClick)
  document.removeEventListener('keydown', onDocumentKeydown)
  document.removeEventListener('scroll', onRowMenuScroll, true)
})
</script>

<template>
  <section :class="['bp-explore-page', embedded ? 'bp-explore-embedded' : 'bm-page bp-page']">
    <header v-if="!embedded" class="bp-page-head" :class="{ 'is-embedded': embedded }">
      <div v-if="!embedded">
        <p class="bp-eyebrow">探索</p>
        <h1>探索中的项目</h1>
      </div>
      <div class="bp-actions">
        <button type="button" class="bm-btn bm-btn-primary" @click="dialog.open()">新建探索项目</button>
      </div>
    </header>
    <p v-if="error" class="bp-error" role="alert">{{ error }}</p>

    <section class="bp-explore-stats" aria-label="探索概况">
      <div class="bp-explore-stat"><span>正在探索</span><strong><AnimatedNumber :value="active.length" /></strong><em>个项目</em></div>
      <div class="bp-explore-stat"><span>平均探索</span><strong><AnimatedNumber :value="averageDays" :format="n => `${n} 天`" /></strong><em>最长 {{ active.length ? Math.max(...active.map(daysExploring)) + ' 天' : '—' }}</em></div>
      <div class="bp-explore-stat green"><span>孵化率</span><strong><AnimatedNumber :value="hatchRate" :format="n => `${n}%`" /></strong><em>{{ graduated.length }} 个已孵化</em></div>
      <div class="bp-explore-stat red"><span>失败留档</span><strong><AnimatedNumber :value="failed.length" /></strong></div>
    </section>

    <section v-if="active.length" class="bp-panel bp-explore-panel" aria-labelledby="explore-active-title">
      <header class="bp-panel-head"><div><h2 id="explore-active-title">正在探索</h2></div><span class="bp-mono bp-muted">{{ active.length }} 个项目 · 按需要动作排序</span></header>
      <div class="bp-explore-table-wrap">
        <table class="bp-explore-table">
          <thead><tr><th scope="col">项目</th><th scope="col">任务</th><th scope="col">Token · 近 30 天 · 模型构成</th><th scope="col">证据</th><th scope="col">最近活动</th></tr></thead>
          <tbody :key="tokenMotionKey">
            <tr v-for="project in active" :key="project.id" @contextmenu.prevent="openRowMenu(project, $event)">
              <td>
                <button type="button" class="bp-explore-name" @click="open(project)">{{ project.name }}</button>
                <span v-if="daysExploring(project) >= 30" class="bp-explore-decide">等待结论</span>
                <div class="bp-explore-meta">探索第 {{ daysExploring(project) }} 天</div>
              </td>
              <td class="bp-explore-tasks">
                <div class="bp-explore-task-list">
                <template v-if="taskSummary(project).loading">
                  <span class="bp-explore-task-empty">读取任务…</span>
                </template>
                <template v-else>
                  <div v-for="task in taskSummary(project).doing.slice(0, 1)" :key="task.id" class="bp-explore-task doing">
                    <i class="dot"></i><span class="name">{{ task.title }}</span><span class="due">{{ shortTaskDate(task.date) }}</span>
                  </div>
                  <div v-for="task in taskSummary(project).todo.slice(0, 2)" :key="task.id" class="bp-explore-task">
                    <i class="dot"></i><span class="name">{{ task.title }}</span><span class="due">{{ shortTaskDate(task.date) }}</span>
                  </div>
                  <div v-if="!taskSummary(project).doing.length && !taskSummary(project).todo.length" class="bp-explore-task-empty">还没有任务</div>
                  <div v-if="taskSummary(project).doing.length || taskSummary(project).todo.length" class="bp-explore-task-foot">{{ taskSummary(project).todo.length }} 待办 · {{ taskSummary(project).done }} 已完成</div>
                </template>
                </div>
              </td>
              <td class="bp-explore-days">
                <div v-if="tokenStats(project) && tokenStats(project).total" class="bp-explore-token-grid" role="img" :aria-label="tokenLabel(project)">
                  <div class="bp-explore-bars-col">
                    <div class="bp-explore-bars">
                      <i v-for="(bar, index) in tokenBars(project)" :key="index" :class="{ zero: bar.zero, today: bar.today }" :style="{ height: bar.height }" :title="bar.title"></i>
                    </div>
                    <div class="bp-explore-bar-days"><span>{{ barStart(project) }}</span><span>今天</span></div>
                  </div>
                  <div class="bp-explore-pie">
                    <svg class="bp-explore-donut" viewBox="0 0 46 46" aria-hidden="true">
                      <circle cx="23" cy="23" r="17" fill="none" stroke="#f0eeea" stroke-width="5"/>
                      <circle v-for="(seg, index) in donutSegments(project)" :key="index" cx="23" cy="23" r="17" fill="none" :stroke="seg.color" stroke-width="5" :stroke-dasharray="seg.dash" :stroke-dashoffset="seg.offset"/>
                    </svg>
                    <span class="bp-explore-pie-center" :title="`今日 ${formatTokens(tokenStats(project).today)} · 全部项目 ${formatTokens(todayTokenTotal)}`"><AnimatedNumber :value="projectShare(project)" :format="n => `${n}%`" /></span>
                    <div class="bp-explore-model-list">
                      <div v-for="(model, index) in tokenModels(project)" :key="index" :title="`${model.full} ${model.share}%`"><i :style="{ background: model.color }"></i><span>{{ model.name }}</span><em>{{ model.share }}%</em></div>
                    </div>
                  </div>
                  <div class="bp-explore-nums">
                    <span>今日 <b><AnimatedNumber :value="tokenStats(project).today" :format="formatTokens" /></b></span>
                    <span>峰值 <AnimatedNumber :value="peakTokens(project)" :format="formatTokens" /></span>
                    <span>30 日 <AnimatedNumber :value="tokenStats(project).total" :format="formatTokens" /> · <AnimatedNumber :value="tokenStats(project).activeDays" /> 天</span>
                  </div>
                </div>
                <span v-else class="bp-explore-token-empty">{{ tokenStats(project) ? '近 30 天没有用量' : '正在读取用量…' }}</span>
              </td>
              <td class="bp-explore-evidence">文献 <b>{{ project.literature_count || 0 }}</b> · 文件 <b>{{ project.asset_count || 0 }}</b><br>位置 <b>{{ project.source_count || 0 }}</b></td>
              <td class="bp-explore-recent">{{ recentActivity(project) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <section v-else class="bp-panel bp-explore-empty">
      <span class="bp-explore-empty-mark" aria-hidden="true">◎</span>
      <h2>还没有正在探索的项目</h2>
      <button type="button" class="bm-btn bm-btn-primary" @click="dialog.open()">新建探索项目</button>
    </section>

    <section v-if="closed.length" class="bp-panel bp-explore-panel" aria-labelledby="explore-closed-title">
      <header class="bp-panel-head"><div><h2 id="explore-closed-title">已结束的探索</h2></div><span class="bp-mono bp-muted">失败 {{ failed.length }} · 孵化 {{ graduated.length }}</span></header>
      <div class="bp-explore-table-wrap">
        <table class="bp-explore-table bp-explore-archive">
          <thead><tr><th scope="col">项目</th><th scope="col">结论</th><th scope="col">原因</th><th scope="col">结束时间</th></tr></thead>
          <tbody>
            <tr v-for="project in closed" :key="project.id" @contextmenu.prevent="openRowMenu(project, $event)">
              <td><button type="button" class="bp-explore-name" @click="open(project)">{{ project.name }}</button></td>
              <td><span class="bp-explore-outcome" :class="project.explore_state">{{ project.explore_state === 'failed' ? '探索失败' : '已孵化' }}</span></td>
              <td class="bp-explore-desc">{{ reasonText(project) }}</td>
              <td class="bp-explore-recent">{{ dateTime(project.explore_closed_at) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <ProjectDialog ref="dialog" @saved="onSaved" />

    <dialog ref="failDialog" class="bm-modal bp-dialog bp-explore-dialog" aria-labelledby="explore-fail-title">
      <form @submit.prevent="confirmFail">
        <header class="bm-modal-header">
          <div class="bp-explore-dialog-heading">
            <span class="bp-explore-dialog-mark" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="m9 9 6 6M15 9l-6 6"/></svg>
            </span>
            <div>
              <h2 id="explore-fail-title">标记探索失败</h2>
              <p class="bp-explore-dialog-target">{{ failTarget?.name }}</p>
            </div>
          </div>
        </header>
        <div class="bm-modal-body bp-fields">
          <label><span class="bp-explore-dialog-label">失败原因</span><select v-model="failReason" class="bm-form-control"><option v-for="reason in REASONS" :key="reason">{{ reason }}</option></select></label>
          <label><span class="bp-explore-dialog-label">补充说明 <em>选填</em></span><textarea v-model="failNote" class="bm-form-control" rows="3" maxlength="500" placeholder="写清楚结论和复现条件，方便以后翻回来时快速回忆" /></label>
          <p v-if="error" class="bp-error" role="alert">{{ error }}</p>
        </div>
        <footer class="bm-modal-footer"><button type="button" class="bm-btn bm-btn-ghost" :disabled="pending" @click="failDialog.close()">取消</button><button class="bm-btn bm-btn-primary bp-explore-danger-solid" :disabled="pending">{{ pending ? '保存中…' : '标记失败' }}</button></footer>
      </form>
    </dialog>

    <div v-if="rowMenu.visible" class="bp-explore-menu bp-cmenu" :style="{ left: `${rowMenu.x}px`, top: `${rowMenu.y}px` }" role="menu" @click.stop @contextmenu.prevent>
      <button type="button" class="bp-explore-menu-item" role="menuitem" @click="menuAction('open')">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 5h16v14H4z"/><path d="M8 9h8M8 13h5"/></svg>
        <span>{{ rowMenu.project?.explore_state === 'exploring' ? '打开' : '打开记录' }}</span>
      </button>
      <template v-if="rowMenu.project?.explore_state === 'exploring'">
        <button type="button" class="bp-explore-menu-item" role="menuitem" @click="menuAction('promote')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M5 12h14M13 6l6 6-6 6"/></svg>
          <span>转为正式项目</span>
        </button>
        <div class="bp-explore-menu-divider" role="separator"></div>
        <button type="button" class="bp-explore-menu-item danger" role="menuitem" @click="menuAction('fail')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M6 6l12 12M18 6 6 18"/></svg>
          <span>标记探索失败</span>
        </button>
      </template>
      <button v-else-if="rowMenu.project?.explore_state === 'failed'" type="button" class="bp-explore-menu-item" role="menuitem" @click="menuAction('reopen')">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M20 11a8 8 0 1 0-2.3 6.3M20 5v6h-6"/></svg>
        <span>重新探索</span>
      </button>
    </div>
    <Teleport to="body">
      <Transition name="bp-explore-toast">
        <div v-if="notice" class="bp-explore-toast" role="status">
          <span class="bp-explore-toast-dot" aria-hidden="true"></span>
          <span class="bp-explore-toast-text">{{ notice }}</span>
          <button type="button" class="bp-explore-toast-close" aria-label="关闭提示" @click="notice = ''">×</button>
        </div>
      </Transition>
    </Teleport>
  </section>
</template>

<style scoped>
.bp-explore-stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; margin: 2px 0 12px; }
.bp-explore-stat { padding: 10px 12px; border: 1px solid var(--bm-border-default); border-radius: 7px; background: var(--bm-bg-card); box-shadow: var(--bm-shadow-sm); }
.bp-explore-stat > span { display: block; color: var(--bm-text-muted); font-size: 12px; letter-spacing: .02em; }
.bp-explore-stat strong { display: block; margin-top: 2px; font: 700 24px/1.15 var(--bm-font-heading); letter-spacing: -.03em; }
.bp-explore-stat em { display: block; margin-top: 2px; color: var(--bm-text-muted); font: 11px var(--bm-font-data); font-style: normal; }
.bp-explore-stat.green strong { color: var(--bm-accent-teal); }
.bp-explore-stat.red strong { color: var(--bm-accent-danger); }
.bp-explore-panel { margin-top: 10px; overflow: hidden; }
.bp-explore-panel .bp-panel-head { align-items: center; }
.bp-explore-table-wrap { overflow: auto; }
.bp-explore-table { width: 100%; border-collapse: collapse; table-layout: fixed; }
.bp-explore-table th { padding: 7px 10px; border-bottom: 1px solid var(--bm-border-subtle); color: var(--bm-text-muted); text-align: left; font: 600 9px var(--bm-font-data); letter-spacing: .04em; white-space: nowrap; }
.bp-explore-table td { padding: 10px; border-bottom: 1px solid var(--bm-border-subtle); color: var(--bm-text-secondary); vertical-align: top; font-size: 11px; }
.bp-explore-table tbody tr:hover td { background: color-mix(in srgb, var(--bm-bg-hover) 55%, transparent); }
.bp-explore-table th:nth-child(1) { width: 20%; }
.bp-explore-table th:nth-child(2) { width: 13%; }
.bp-explore-table th:nth-child(3) { width: 45%; }
.bp-explore-table th:nth-child(4) { width: 12%; }
.bp-explore-table th:nth-child(5) { width: 10%; }
.bp-explore-name { display: inline; max-width: 100%; padding: 0; overflow: hidden; border: 0; background: none; color: var(--bm-text-primary); text-align: left; text-overflow: ellipsis; white-space: nowrap; font-size: 11.5px; font-weight: 650; }
.bp-explore-name:hover { color: var(--bm-accent-blue-hover); }
.bp-explore-decide { display: inline-flex; margin-left: 5px; padding: 1px 4px; border-radius: 3px; background: var(--bm-accent-yellow-soft, #fbf2df); color: #805514; font: 8px var(--bm-font-data); vertical-align: 1px; }
.bp-explore-desc { color: var(--bm-text-muted) !important; font-size: 10px !important; line-height: 1.55; }
.bp-explore-tasks { min-width: 0; }
.bp-explore-task-list { display: grid; gap: 2px; min-width: 0; }
.bp-explore-task { display: flex; align-items: center; gap: 5px; min-width: 0; color: var(--bm-text-secondary); font-size: 10px; line-height: 1.35; }
.bp-explore-task .dot { width: 5px; height: 5px; flex: none; border-radius: 50%; background: transparent; border: 1px solid var(--bm-border-strong); }
.bp-explore-task.doing .dot { background: var(--bm-accent-blue); border: 0; }
.bp-explore-task .name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bp-explore-task .due { flex: none; margin-left: auto; padding-left: 5px; color: var(--bm-text-muted); font: 8.5px var(--bm-font-data); }
.bp-explore-task-empty { color: var(--bm-text-muted); font-size: 10px; }
.bp-explore-task-foot { color: var(--bm-text-muted); font: 8.5px var(--bm-font-data); }
.bp-explore-days { vertical-align: middle !important; }
.bp-explore-meta { margin-top: 2px; color: var(--bm-text-tertiary); font: 9px var(--bm-font-data); white-space: nowrap; }
.bp-explore-token-grid { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; gap: 18px; align-items: center; min-width: 0; }
.bp-explore-bars-col { display: grid; gap: 4px; min-width: 0; }
.bp-explore-bars { display: flex; align-items: end; justify-content: space-between; gap: 2px; height: 40px; min-width: 0; }
.bp-explore-bars i { flex: 1 1 0; min-width: 2px; max-width: 10px; border-radius: 1px 1px 0 0; background: #dbe8e1; transform-origin: bottom; transition: height .45s cubic-bezier(.22, .61, .36, 1); animation: bp-explore-bar-grow .5s cubic-bezier(.22, .61, .36, 1) both; }
@keyframes bp-explore-bar-grow { from { transform: scaleY(0); } to { transform: scaleY(1); } }
.bp-explore-bars i.zero { background: #f0eeea; height: 3px !important; }
.bp-explore-bars i.today { background: #4f9d7e; box-shadow: 0 0 0 1px rgba(31, 157, 107, .22); }
.bp-explore-bar-days { display: flex; justify-content: space-between; color: var(--bm-text-tertiary); font: 8px var(--bm-font-data); }
.bp-explore-pie { position: relative; display: flex; align-items: center; gap: 9px; min-width: 0; }
.bp-explore-donut { width: 42px; height: 42px; flex: none; transform: rotate(-90deg); }
.bp-explore-donut circle { transition: stroke-dasharray .45s ease, stroke-dashoffset .45s ease; }
.bp-explore-pie-center { position: absolute; left: 0; top: 50%; width: 42px; transform: translateY(-50%); text-align: center; color: var(--bm-text-primary); font: 600 10px var(--bm-font-data); pointer-events: none; }
.bp-explore-model-list { display: grid; gap: 2px; min-width: 118px; color: var(--bm-text-muted); font: 8.5px var(--bm-font-data); }
.bp-explore-model-list div { display: flex; align-items: center; gap: 4px; min-width: 0; }
.bp-explore-model-list i { width: 5px; height: 5px; flex: none; border-radius: 1px; }
.bp-explore-model-list span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bp-explore-model-list em { margin-left: auto; color: var(--bm-text-tertiary); font-style: normal; }
.bp-explore-nums { display: grid; gap: 2px; justify-items: end; min-width: 118px; color: var(--bm-text-muted); font: 9.5px var(--bm-font-data); white-space: nowrap; }
.bp-explore-nums b { color: var(--bm-text-primary); font: 650 12px var(--bm-font-data); }
.bp-explore-token-empty { color: var(--bm-text-tertiary); font: 9px var(--bm-font-data); }
@media (prefers-reduced-motion: reduce) {
  .bp-explore-bars i { animation: none; transition: none; }
  .bp-explore-donut circle { transition: none; }
}
.bp-explore-evidence { color: var(--bm-text-muted) !important; font: 9px var(--bm-font-data); white-space: normal; line-height: 1.6; }
.bp-explore-evidence b { color: var(--bm-text-primary); font-weight: 650; }
.bp-explore-recent { color: var(--bm-text-muted) !important; font: 9px var(--bm-font-data); white-space: nowrap; }
.bp-explore-next { color: var(--bm-text-secondary) !important; font-size: 10px !important; line-height: 1.5; }
.bp-explore-danger-solid { background: var(--bm-accent-danger) !important; border-color: var(--bm-accent-danger) !important; }
.bp-explore-foot { padding: 8px 10px; border-top: 1px solid var(--bm-border-subtle); color: var(--bm-text-muted); font-size: 9px; }
.bp-explore-archive td { padding: 9px 10px; }
.bp-explore-archive th:nth-child(1) { width: 26%; }
.bp-explore-archive th:nth-child(2) { width: 11%; }
.bp-explore-archive th:nth-child(3) { width: 43%; }
.bp-explore-archive th:nth-child(4) { width: 12%; }
.bp-explore-outcome { display: inline-flex; padding: 2px 5px; border-radius: 3px; font: 8px var(--bm-font-data); font-weight: 650; white-space: nowrap; }
.bp-explore-outcome.failed { color: var(--bm-accent-danger); background: color-mix(in srgb, var(--bm-accent-danger) 9%, transparent); }
.bp-explore-outcome.graduated { color: var(--bm-accent-teal); background: color-mix(in srgb, var(--bm-accent-teal) 10%, transparent); }
.bp-explore-empty { display: grid; justify-items: center; gap: 7px; min-height: 260px; padding: 42px 22px; text-align: center; }
.bp-explore-empty-mark { display: grid; place-items: center; width: 38px; height: 38px; border: 1px solid var(--bm-border-default); border-radius: 50%; color: var(--bm-accent-teal); font-size: 20px; }
.bp-explore-menu { position: fixed; z-index: 1300; min-width: 178px; padding: 5px; border: 1px solid rgb(0 0 0 / .08); border-radius: 10px; background: rgb(250 250 252 / .97); box-shadow: 0 12px 32px rgb(0 0 0 / .18), 0 1px 3px rgb(0 0 0 / .08); backdrop-filter: blur(20px) saturate(1.2); animation: bp-explore-menu-in 120ms cubic-bezier(.22, 1, .36, 1); }
.bp-explore-menu-item { display: flex; align-items: center; gap: 8px; width: 100%; padding: 5px 9px; border: 0; border-radius: 6px; background: transparent; color: var(--bm-text-primary); font-size: 12px; line-height: 1.35; text-align: left; }
.bp-explore-menu-item svg { width: 14px; height: 14px; flex: none; color: var(--bm-text-tertiary); }
.bp-explore-menu-item:hover { background: var(--bm-bg-hover); }
.bp-explore-menu-item.danger, .bp-explore-menu-item.danger svg { color: var(--bm-accent-danger); }
.bp-explore-menu-item.danger:hover { background: color-mix(in srgb, var(--bm-accent-danger) 9%, transparent); }
.bp-explore-menu-divider { height: 1px; margin: 4px 7px; background: rgb(0 0 0 / .08); }
@keyframes bp-explore-menu-in { from { opacity: 0; transform: scale(.97) translateY(-3px); } to { opacity: 1; transform: none; } }
.bp-dialog.bp-explore-dialog { width: min(92vw, 500px); max-width: 500px; padding: 0; overflow: hidden; border: 1px solid color-mix(in srgb, var(--bm-text-primary) 8%, transparent); border-radius: 18px; background: var(--bm-bg-card); box-shadow: 0 24px 64px -12px rgb(15 15 15 / .28), 0 4px 14px rgb(15 15 15 / .06); }
.bp-explore-dialog::backdrop { background: rgb(15 15 15 / .34); backdrop-filter: blur(3px); -webkit-backdrop-filter: blur(3px); }
.bp-explore-dialog .bm-modal-header { padding: 20px 22px 12px; border-bottom: 0; }
.bp-explore-dialog-heading { display: flex; align-items: flex-start; gap: 12px; min-width: 0; }
.bp-explore-dialog-mark { display: grid; place-items: center; width: 36px; height: 36px; flex: none; border-radius: 11px; background: color-mix(in srgb, var(--bm-accent-danger) 11%, transparent); color: var(--bm-accent-danger); }
.bp-explore-dialog-mark svg { width: 18px; height: 18px; }
.bp-explore-dialog-heading h2 { margin: 0; color: var(--bm-text-primary); font: 650 17px/1.3 var(--bm-font-ui); letter-spacing: -.015em; }
.bp-explore-dialog-target { margin: 3px 0 0; overflow: hidden; color: var(--bm-text-secondary); font-size: 12.5px; line-height: 1.4; text-overflow: ellipsis; white-space: nowrap; }
.bp-explore-dialog .bm-modal-body { padding: 4px 22px 18px; }
.bp-explore-dialog .bp-fields { gap: 14px; }
.bp-explore-dialog .bp-fields label { gap: 7px; color: var(--bm-text-secondary); font: 500 12.5px var(--bm-font-ui); }
.bp-explore-dialog-label { display: inline-flex; align-items: baseline; gap: 5px; }
.bp-explore-dialog-label em { color: var(--bm-text-tertiary); font-size: 11px; font-style: normal; font-weight: 400; }
.bp-explore-dialog .bm-form-control { width: 100%; min-height: 40px; padding: 9px 12px; border: 1px solid color-mix(in srgb, var(--bm-text-primary) 12%, transparent); border-radius: 10px; background: var(--bm-bg-card); color: var(--bm-text-primary); font: 400 13px/1.5 var(--bm-font-ui); font-weight: 400; box-shadow: none; transition: border-color 140ms ease, box-shadow 140ms ease; }
.bp-explore-dialog .bm-form-control::placeholder { color: var(--bm-text-tertiary); }
.bp-explore-dialog .bm-form-control:focus { outline: none; border-color: color-mix(in srgb, var(--bm-text-primary) 26%, transparent); box-shadow: 0 0 0 3px rgb(13 13 13 / .06); }
.bp-explore-dialog textarea.bm-form-control { min-height: 92px; resize: vertical; }
.bp-explore-dialog select.bm-form-control { appearance: none; padding-right: 34px; background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%2385847e' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E"); background-repeat: no-repeat; background-position: right 12px center; }
.bp-explore-dialog .bm-modal-footer { gap: 8px; padding: 0 22px 20px; border-top: 0; }
.bp-explore-dialog .bm-btn { min-height: 38px; padding: 0 17px; border: 0; border-radius: 999px; font: 500 13px var(--bm-font-ui); white-space: nowrap; }
.bp-explore-dialog .bm-btn-ghost { background: transparent; color: var(--bm-text-secondary); }
.bp-explore-dialog .bm-btn-ghost:hover:not(:disabled) { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.bp-explore-dialog .bp-explore-danger-solid { background: var(--bm-accent-danger) !important; border-color: transparent !important; color: #fff; box-shadow: 0 4px 12px -4px color-mix(in srgb, var(--bm-accent-danger) 55%, transparent); }
.bp-explore-dialog .bp-explore-danger-solid:hover:not(:disabled) { filter: brightness(.94); }
.bp-explore-dialog .bm-btn:disabled { opacity: .5; }
@media (max-width: 1120px) { .bp-explore-table th:nth-child(4), .bp-explore-table td:nth-child(4), .bp-explore-table th:nth-child(5), .bp-explore-table td:nth-child(5) { display: none; } .bp-explore-table th:nth-child(1) { width: 24%; } .bp-explore-table th:nth-child(2) { width: 30%; } }
@media (max-width: 820px) { .bp-explore-stats { grid-template-columns: 1fr 1fr; } .bp-explore-table th:nth-child(6), .bp-explore-table td:nth-child(6) { display: none; } }
.bp-explore-embedded { width: 100%; }
.bp-explore-embedded .bp-page-head { justify-content: flex-end; padding: 0 0 8px; }
.bp-explore-embedded .bp-explore-stats { margin-top: 2px; }
.bp-explore-toast { position: fixed; left: 50%; bottom: 28px; z-index: 2000; display: flex; align-items: center; gap: 9px; max-width: min(620px, calc(100vw - 32px)); padding: 9px 10px 9px 14px; transform: translateX(-50%); border-radius: 999px; background: color-mix(in srgb, var(--bm-text-primary) 94%, transparent); color: #fff; box-shadow: 0 16px 40px rgb(0 0 0 / .24), 0 2px 8px rgb(0 0 0 / .14); font-size: 13px; line-height: 1.4; }
.bp-explore-toast-dot { width: 6px; height: 6px; flex: none; border-radius: 50%; background: #6ee7b7; box-shadow: 0 0 0 3px rgb(110 231 183 / .16); }
.bp-explore-toast-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bp-explore-toast-close { display: grid; place-items: center; width: 22px; height: 22px; flex: none; border: 0; border-radius: 50%; background: rgb(255 255 255 / .1); color: rgb(255 255 255 / .75); font-size: 14px; line-height: 1; }
.bp-explore-toast-close:hover { background: rgb(255 255 255 / .18); color: #fff; }
.bp-explore-toast-enter-active, .bp-explore-toast-leave-active { transition: opacity 180ms ease, transform 220ms cubic-bezier(.2, .8, .2, 1); }
.bp-explore-toast-enter-from, .bp-explore-toast-leave-to { opacity: 0; transform: translate(-50%, 8px); }
.bp-explore-page {
  --bp-primary-bg: color-mix(in srgb, var(--bm-accent-blue) 18%, var(--bm-bg-card));
  --bp-primary-hover: color-mix(in srgb, var(--bm-accent-blue) 28%, var(--bm-bg-card));
  --bp-primary-text: color-mix(in srgb, var(--bm-accent-blue) 46%, var(--bm-text-primary));
  --bp-primary-border: color-mix(in srgb, var(--bm-accent-blue) 26%, transparent);
}
.bp-explore-page .bm-btn { border-radius: 999px; }
.bp-explore-page .bm-btn-primary { border: 0; background: var(--bp-primary-bg); color: var(--bp-primary-text); box-shadow: none; }
.bp-explore-page .bm-btn-primary:hover:not(:disabled) { border: 0; background: var(--bp-primary-hover); color: var(--bm-text-primary); box-shadow: none; transform: none; }
.bp-explore-stat { border-color: var(--bm-border-subtle); border-radius: 13px; background: var(--bm-bg-hover); box-shadow: none; }
.bp-explore-panel { border-color: var(--bm-border-subtle); border-radius: 15px; box-shadow: 0 1px 2px #17181a05; }
</style>
