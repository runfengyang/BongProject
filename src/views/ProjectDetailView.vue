<script setup>
import { computed, defineAsyncComponent, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import ProjectMarkdownEditor from '../components/ProjectMarkdownEditor.vue'
import ProjectDialog from '../components/ProjectDialog.vue'
import ProjectActivityHeatmap from '../components/ProjectActivityHeatmap.vue'

// package.json 的 submissionTracking 由 vite.config.js 在构建时注入；为 false 时投稿进展组件整个不打包。
const SUBMISSION_TRACKING = import.meta.env.VITE_BONGPROJECT_SUBMISSION_TRACKING === '1'
const SubmissionCard = SUBMISSION_TRACKING ? defineAsyncComponent(() => import('../components/SubmissionCard.vue')) : null
import { renderMarkdown } from '../utils/markdown'
import { dateTime, errorMessage } from '../stores/project-store'
import { formatTokens } from '../utils/token-usage.mjs'
import { projectColor } from '../utils/project-color'

const props = defineProps({ project: { type: Object, required: true } })
const emit = defineEmits(['updated'])
const api = window.electronAPI
const router = useRouter()
const dialog = ref(null)
const docRef = ref(null)
const editing = ref(null)
const draft = ref('')
const pending = ref(false)
const error = ref('')
const SECTIONS = [
  { id: 'detail-description', label: '项目描述' },
  { id: 'detail-overview', label: '项目概况' },
  { id: 'detail-progress', label: '项目进展' },
  ...(SUBMISSION_TRACKING ? [{ id: 'detail-submissions', label: '投稿进展' }] : []),
  { id: 'detail-activity', label: 'Token 用量' }
]
const activeSection = ref(SECTIONS[0].id)
const detailAccent = computed(() => projectColor(props.project.id))
const DAY_MS = 86400000
const MODEL_COLORS = ['#2f6fd0', '#1f9d6b', '#b98a00']
const tokenUsage = ref(undefined)
const dayKey = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
const tokenStats = computed(() => {
  if (!tokenUsage.value) return null
  const byDay = new Map((tokenUsage.value.days || []).map(row => [row.day, Number(row.tokens) || 0]))
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const series = []
  for (let index = 181; index >= 0; index -= 1) series.push(byDay.get(dayKey(new Date(today.getTime() - index * DAY_MS))) || 0)
  return {
    today: series[series.length - 1],
    total: series.reduce((sum, value) => sum + value, 0),
    peak: Math.max(...series),
    activeDays: series.filter(Boolean).length
  }
})
const tokenModels = computed(() => (tokenUsage.value?.models || []).slice(0, 3).map((model, index) => ({
  name: String(model.model || '').split('/').filter(Boolean).pop() || '未知模型',
  full: String(model.model || ''),
  share: Math.round((Number(model.share) || 0) * 100),
  color: MODEL_COLORS[index] || '#9aa3ad'
})))
const legendModels = computed(() => {
  const list = tokenModels.value.slice()
  const used = list.reduce((sum, model) => sum + model.share, 0)
  if (used < 100) list.push({ name: '其他', full: '__other', share: 100 - used, color: 'var(--bm-bg-active)' })
  return list
})
const totalLabel = computed(() => {
  const total = tokenStats.value?.total || 0
  return total >= 1e9 ? `${(total / 1e9).toFixed(2)}B` : formatTokens(total)
})
async function loadTokenUsage() {
  const projectId = props.project?.id
  if (!projectId) return
  try {
    tokenUsage.value = await api.chatTokenUsage(projectId).catch(() => null)
  } catch {
    tokenUsage.value = null
  }
}
onMounted(loadTokenUsage)
watch(() => props.project.id, loadTokenUsage)
const overviewHtml = computed(() => renderMarkdown(props.project.overview || ''))
const progressHtml = computed(() => renderMarkdown(props.project.progress || ''))

function start(field) {
  editing.value = field
  draft.value = props.project[field] || ''
  error.value = ''
}
function cancel() {
  editing.value = null
  draft.value = ''
  error.value = ''
}
async function save() {
  if (!editing.value || pending.value) return
  pending.value = true
  error.value = ''
  try {
    const updated = await api.saveProject({ id: props.project.id, [editing.value]: draft.value })
    emit('updated', updated)
    editing.value = null
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    pending.value = false
  }
}
const formatDate = value => value ? value : '未设置'
function goChat() {
  router.push({ name: 'Project', params: { id: props.project.id, section: 'chat' } })
}
function scrollTo(id) {
  const doc = docRef.value
  const element = document.getElementById(id)
  if (!doc || !element) return
  activeSection.value = id
  doc.scrollTo({ top: Math.max(0, element.offsetTop - 6), behavior: 'smooth' })
}
function onDocScroll() {
  const doc = docRef.value
  if (!doc) return
  if (doc.scrollTop > 0 && doc.scrollTop + doc.clientHeight >= doc.scrollHeight - 4) {
    activeSection.value = SECTIONS[SECTIONS.length - 1].id
    return
  }
  const line = doc.scrollTop + 24
  let current = SECTIONS[0].id
  for (const section of SECTIONS) {
    const element = document.getElementById(section.id)
    if (element && element.offsetTop <= line) current = section.id
  }
  activeSection.value = current
}
function onSaved(project) { emit('updated', project) }
</script>

<template>
  <div class="bp-detail-view">
    <div class="bp-detail-notebook" :style="{ '--bp-detail-accent': detailAccent }">
      <aside class="bp-detail-outline">
        <nav class="bp-detail-toc" aria-label="详情目录">
          <button v-for="section in SECTIONS" :key="section.id" type="button" :class="{ active: activeSection === section.id }" :aria-current="activeSection === section.id ? 'true' : undefined" @click="scrollTo(section.id)">{{ section.label }}</button>
        </nav>
        <div class="bp-detail-mini">
          <h4>项目信息</h4>
          <dl>
            <div><dt>开始</dt><dd>{{ formatDate(project.start_date) }}</dd></div>
            <div><dt>创建</dt><dd class="bp-mono">{{ dateTime(project.created_at) }}</dd></div>
            <div><dt>更新</dt><dd class="bp-mono">{{ dateTime(project.updated_at) }}</dd></div>
          </dl>
        </div>
      </aside>

      <main ref="docRef" class="bp-detail-doc" @scroll.passive="onDocScroll">
        <header class="bp-detail-doc-head">
          <div class="bp-detail-doc-bar">
            <h1>{{ project.name }}</h1>
            <div class="bp-detail-hero-actions">
              <button type="button" class="bm-btn bm-btn-ghost" @click="dialog.open(project)">编辑项目</button>
              <button type="button" class="bm-btn bm-btn-primary" @click="goChat">继续对话</button>
            </div>
          </div>
          <div class="bp-detail-chips">
            <span class="bp-detail-chip"><i></i>{{ project.status }}</span>
            <span class="bp-detail-chip">更新于 {{ dateTime(project.updated_at) }}</span>
          </div>
        </header>

        <section id="detail-description" class="bp-detail-sec">
          <div class="bp-detail-sec-h"><h2>项目描述</h2><div class="bp-detail-actions"><button type="button" class="bm-btn bm-btn-ghost" @click="dialog.open(project)">编辑</button></div></div>
          <p>{{ project.description || '暂无描述' }}</p>
        </section>

        <section id="detail-overview" class="bp-detail-sec">
          <div class="bp-detail-sec-h"><h2>项目概况</h2><div class="bp-detail-actions"><template v-if="editing === 'overview'"><button type="button" class="bm-btn bm-btn-ghost" :disabled="pending" @click="cancel">取消</button><button type="button" class="bm-btn bm-btn-primary" :disabled="pending" @click="save">{{ pending ? '保存中…' : '保存' }}</button></template><button v-else type="button" class="bm-btn bm-btn-ghost" @click="start('overview')">编辑</button></div></div>
          <ProjectMarkdownEditor v-if="editing === 'overview'" v-model="draft" :min-height="200" placeholder="用 Markdown 记录项目背景、目标和方法..." />
          <div v-else-if="project.overview" class="bp-markdown" v-html="overviewHtml"></div>
          <p v-else class="bp-empty-text">暂无内容</p>
        </section>

        <section id="detail-progress" class="bp-detail-sec">
          <div class="bp-detail-sec-h"><h2>项目进展</h2><div class="bp-detail-actions"><template v-if="editing === 'progress'"><button type="button" class="bm-btn bm-btn-ghost" :disabled="pending" @click="cancel">取消</button><button type="button" class="bm-btn bm-btn-primary" :disabled="pending" @click="save">{{ pending ? '保存中…' : '保存' }}</button></template><button v-else type="button" class="bm-btn bm-btn-ghost" @click="start('progress')">编辑</button></div></div>
          <ProjectMarkdownEditor v-if="editing === 'progress'" v-model="draft" :min-height="200" placeholder="用 Markdown 记录已完成、待办和下一步..." />
          <div v-else-if="project.progress" class="bp-markdown" v-html="progressHtml"></div>
          <p v-else class="bp-empty-text">暂无内容</p>
        </section>

        <section v-if="SUBMISSION_TRACKING" id="detail-submissions" class="bp-detail-sec">
          <div class="bp-detail-sec-h"><h2>投稿进展</h2></div>
          <SubmissionCard variant="detail" :project-id="project.id" :projects="[project]" />
        </section>

        <section id="detail-activity" class="bp-detail-sec">
          <div class="bp-detail-sec-h"><h2>Token 用量</h2><span class="bp-token-sec-note">近半年 · 数据截至今天</span></div>
          <div class="bp-token-board">
            <div class="bp-token-col">
              <div class="bp-token-eyebrow">活跃热力<em>近半年</em></div>
              <ProjectActivityHeatmap :project-id="project.id" :days="182" compact />
            </div>
            <div class="bp-token-summary">
              <div class="bp-token-total-row">
                <div class="bp-token-total"><strong>{{ totalLabel }}</strong><span>token · 近半年累计</span></div>
                <dl class="bp-token-quick">
                  <div><dt>今日</dt><dd>{{ tokenStats ? formatTokens(tokenStats.today) : '—' }}</dd></div>
                  <div><dt>峰值</dt><dd>{{ tokenStats ? formatTokens(tokenStats.peak) : '—' }}</dd></div>
                  <div><dt>活跃</dt><dd>{{ tokenStats ? `${tokenStats.activeDays} 天` : '—' }}</dd></div>
                </dl>
              </div>
              <div class="bp-token-models-group">
                <div class="bp-token-models-head"><b>模型分布</b><span>近 30 天 · 按 token 占比</span></div>
                <div class="bp-token-bar">
                  <i v-for="model in legendModels" :key="model.full" :style="{ width: `${model.share}%`, background: model.color }"></i>
                </div>
                <div class="bp-token-legend">
                  <div v-for="model in legendModels" :key="model.full"><i :style="{ background: model.color }"></i>{{ model.name }}<em>{{ model.share }}%</em></div>
                </div>
                <p v-if="!tokenModels.length" class="bp-token-muted">暂无模型分布</p>
              </div>
            </div>
          </div>
        </section>
      </main>
    </div>

    <p v-if="error" class="bp-error" role="alert">{{ error }}</p>
    <ProjectDialog ref="dialog" @saved="onSaved" />
  </div>
</template>

<style scoped>
/* 4 倍数间距体系：页边距 24 · 卡片/组间距与内边距 16 · 标题与说明 8 · 图标与文字 4；间距统一由 gap 控制。 */
.bp-detail-notebook { grid-template-columns: 200px minmax(0, 1fr); }
.bp-detail-outline { display: flex; flex-direction: column; gap: 24px; padding: 24px 16px; }
.bp-detail-toc { gap: 4px; }
.bp-detail-toc button { height: 32px; margin: 0; padding: 0 8px; border-radius: 8px; gap: 8px; line-height: 20px; }
.bp-detail-mini { display: flex; flex-direction: column; gap: 8px; margin: 0; padding-top: 16px; }
.bp-detail-mini h4 { margin: 0; }
.bp-detail-mini dl { gap: 4px; margin: 0; }
.bp-detail-mini dl > div { gap: 8px; padding: 0; line-height: 20px; }
.bp-detail-doc { display: flex; flex-direction: column; gap: 16px; padding: 24px; }
.bp-detail-doc > * { margin: 0; }
.bp-detail-doc-head { display: flex; flex-direction: column; gap: 8px; padding: 0; }
.bp-detail-doc-bar { gap: 16px; }
.bp-detail-doc-head h1 { font-size: 20px; line-height: 24px; }
.bp-detail-chips { gap: 8px; margin: 0; }
.bp-detail-chip { height: 24px; padding: 0 8px; border-radius: 999px; gap: 4px; }
.bp-detail-hero-actions { gap: 8px; margin-left: 0; }
.bp-detail-sec { display: flex; flex-direction: column; gap: 16px; padding: 16px; border-radius: 12px; }
.bp-detail-sec:first-of-type { border-top: 1px solid var(--bm-border-subtle); }
.bp-detail-sec + .bp-detail-sec { margin-top: 0; }
.bp-detail-sec-h { justify-content: space-between; gap: 8px; margin: 0; padding: 0; border: 0; background: transparent; }
.bp-detail-sec-h h2 { font: 600 15px/20px var(--bm-font-ui); }
.bp-detail-sec-h .bp-detail-actions { margin-left: 0; gap: 8px; }
.bp-detail-sec-h .bp-detail-actions .bm-btn { min-height: 24px; height: 24px; padding: 0 8px; border-radius: 999px; }
.bp-detail-sec > p { line-height: 1.6; }
.bp-token-board { gap: 16px; }
.bp-token-col { display: flex; flex-direction: column; gap: 8px; }
.bp-token-eyebrow { gap: 4px; margin-bottom: 0; }
.bp-token-summary { display: flex; flex-direction: column; gap: 16px; padding-top: 0; }
.bp-token-total-row { gap: 16px; padding-bottom: 0; border-bottom: 0; }
.bp-token-total { gap: 8px; }
.bp-token-total strong { font-size: 28px; line-height: 32px; }
.bp-token-quick { gap: 16px; }
.bp-token-quick div { gap: 4px; }
.bp-token-models-group { display: flex; flex-direction: column; gap: 8px; }
.bp-token-models-head { margin: 0; gap: 8px; }
.bp-token-legend { gap: 4px 16px; margin-top: 0; }
.bp-token-legend div { gap: 4px; }
.bp-token-muted { margin: 0; }
@container detail-view (max-width: 760px) {
  .bp-detail-outline { padding: 16px; }
  .bp-detail-doc { padding: 16px; }
}
</style>
