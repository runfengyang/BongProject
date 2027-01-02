<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { openUrl, syncAiConfig } from '../lib/bridge'
import EmptyState from '../components/EmptyState.vue'
import Icon from '../components/Icon.vue'
import Modal from '../components/Modal.vue'
import Seg from '../components/Seg.vue'
import { api } from '../lib/api'
import type { JournalCount, ReviewInput, ReviewRow } from '../lib/types'
import { useAppStore } from '../stores/app'
import { formatCount, hostOf } from '../lib/ui'

const store = useAppStore()

const tab = ref<'pending' | 'approved' | 'rejected' | 'all'>('pending')
const query = ref('')
const rows = ref<ReviewRow[]>([])
const loading = ref(false)
const error = ref('')
const journals = ref<JournalCount[]>([])
const editing = ref<ReviewRow | null>(null)
const modalOpen = ref(false)
const formError = ref('')
const aiBusy = ref<number | null>(null)
const aiBatch = ref(false)
const statuses = ['R&R', 'Reject & Resubmit', 'Invited revision', 'Accepted', 'Conditionally Accepted', 'Forthcoming', 'Published']
const form = reactive<ReviewInput>({
  id: 0,
  title: '',
  journal: '',
  status: 'R&R',
  paper_url: '',
  evidence_url: '',
  evidence_excerpt: '',
  author_name: '',
  note: '',
})

const tabItems = [
  { value: 'pending', label: '待审' },
  { value: 'approved', label: '已通过' },
  { value: 'rejected', label: '已忽略' },
  { value: 'all', label: '全部' },
]

const aiStatus = ref<any>(null)
const aiSyncing = ref(false)
const aiAutoApprove = ref(false)
const aiConfidence = ref(0.7)

const pendingCount = computed(() => store.dashboard?.pending_review ?? 0)

watch(
  () => store.settings,
  settings => {
    if (!settings) return
    aiAutoApprove.value = Boolean(settings.ai_auto_approve)
    aiConfidence.value = Number(settings.ai_confidence ?? 0.7)
  },
  { immediate: true, deep: true },
)

const aiMeta = computed(() => {
  const status = aiStatus.value
  if (!status?.ok) return { name: '', line: '' }
  const host = hostOf(status.baseUrl || '')
  const parts = [status.provider || status.mode || 'AI', status.model || '', host].filter(Boolean)
  return { name: status.displayName || status.model || '默认模型', line: parts.join(' · ') }
})

async function refreshAi() {
  aiSyncing.value = true
  try {
    aiStatus.value = await syncAiConfig()
    if (aiStatus.value?.ok) await store.loadSettings()
  } finally {
    aiSyncing.value = false
  }
}

async function saveAiSetting(patch: { ai_auto_approve?: boolean; ai_confidence?: number }) {
  try {
    const fresh = await api.getSettings()
    const next = { ...fresh, ...patch }
    await api.saveSettings(next)
    await store.loadSettings()
  } catch (caught) {
    store.notify(String(caught), 'error')
  }
}

async function toggleAutoApprove() {
  aiAutoApprove.value = !aiAutoApprove.value
  await saveAiSetting({ ai_auto_approve: aiAutoApprove.value })
}

async function changeConfidence() {
  const value = Number(aiConfidence.value)
  if (!Number.isFinite(value)) return
  const clamped = Math.max(0, Math.min(1, value))
  aiConfidence.value = clamped
  await saveAiSetting({ ai_confidence: clamped })
}

async function load() {
  loading.value = true
  error.value = ''
  try {
    rows.value = await api.listReview({
      status: tab.value,
      query: query.value.trim() || undefined,
    })
  } catch (caught) {
    error.value = String(caught)
  } finally {
    loading.value = false
  }
}

const threshold = computed(() => store.settings?.auto_approve_score ?? 6)

function setTab(value: string) {
  tab.value = value as typeof tab.value
  load()
}

function machineLabel(verdict: string) {
  return (
    {
      auto: '机器通过',
      discard: '机器丢弃',
      manual: '待人工',
      ai: 'AI 审核',
    } as Record<string, string>
  )[verdict] || verdict
}

function machineTone(verdict: string) {
  return (
    {
      auto: 'ok',
      discard: 'rust',
      manual: 'mut',
      ai: 'gold',
    } as Record<string, string>
  )[verdict] || 'mut'
}

function statusLabel(row: ReviewRow) {
  return (
    {
      pending: '待审',
      auto_approved: '机器通过',
      approved: '人工通过',
      ai_approved: 'AI 通过',
      discarded: '机器丢弃',
      rejected: '人工忽略',
    } as Record<string, string>
  )[row.status] || row.status
}

async function approve(row: ReviewRow) {
  try {
    const result = await api.approveCandidate(row.id)
    store.notify(result.message, 'success')
    await load()
    await store.loadDashboard()
  } catch (caught) {
    store.notify(String(caught), 'error')
  }
}

async function aiReview(row: ReviewRow) {
  aiBusy.value = row.id
  try {
    const result = await api.aiReviewCandidate(row.id)
    store.notify(
      result.approved
        ? `AI 已通过：${result.title}（${result.confidence.toFixed(2)}）`
        : `AI 已更新：${result.title} · ${result.reason}`,
      result.approved ? 'success' : 'info',
    )
    await load()
    await store.loadDashboard()
  } catch (caught) {
    store.notify(String(caught), 'error')
  } finally {
    aiBusy.value = null
  }
}

async function aiReviewAll() {
  if (!window.confirm(`对当前 ${rows.value.length} 条待审候选逐条调用 AI？会消耗 API 额度。`)) return
  aiBatch.value = true
  let approved = 0
  try {
    for (const row of [...rows.value]) {
      try {
        const result = await api.aiReviewCandidate(row.id)
        if (result.approved) approved += 1
      } catch (caught) {
        store.notify(String(caught), 'error')
        break
      }
    }
    store.notify(`AI 审核完成：自动通过 ${approved} 条，其余保留人工确认`, 'success')
    await load()
    await store.loadDashboard()
  } finally {
    aiBatch.value = false
  }
}

const rejectTarget = ref<ReviewRow | null>(null)
const rejectNote = ref('')
const rejectBusy = ref(false)
const rejectError = ref('')

function reject(row: ReviewRow) {
  rejectTarget.value = row
  rejectNote.value = ''
  rejectError.value = ''
}

async function confirmReject() {
  if (!rejectTarget.value || rejectBusy.value) return
  rejectBusy.value = true
  rejectError.value = ''
  try {
    const result = await api.rejectCandidate(rejectTarget.value.id, rejectNote.value.trim())
    store.notify(result.message, 'success')
    rejectTarget.value = null
    await load()
    await store.loadDashboard()
  } catch (caught) {
    rejectError.value = String(caught)
  } finally {
    rejectBusy.value = false
  }
}

function openLink(url: string) {
  if (url) openUrl(url).catch(() => {})
}

function openEdit(row: ReviewRow) {
  editing.value = row
  formError.value = ''
  Object.assign(form, {
    id: row.id,
    title: row.title,
    journal: row.journal,
    status: row.candidate_status || 'R&R',
    paper_url: row.paper_url,
    evidence_url: row.evidence_url,
    evidence_excerpt: row.evidence_excerpt,
    author_name: row.author_name,
    note: row.note,
  })
  modalOpen.value = true
}

async function saveEdit(approveAfter = false) {
  formError.value = ''
  if (!form.title.trim()) {
    formError.value = '标题不能为空'
    return
  }
  try {
    const result = await api.updateCandidate({ ...form })
    if (approveAfter) {
      const approved = await api.approveCandidate(form.id)
      store.notify(approved.message, 'success')
    } else {
      store.notify(result.message, 'success')
    }
    modalOpen.value = false
    await load()
    await store.loadDashboard()
  } catch (caught) {
    formError.value = String(caught)
  }
}

onMounted(async () => {
  await Promise.all([load(), api.listJournals().then(items => { journals.value = items }), refreshAi()])
})
</script>

<template>
  <div class="pw-rr-grid">
    <section class="pw-card">
      <div class="pw-card-head">
        <h2>待审队列</h2>
      </div>
      <div class="pw-card-tools">
        <Seg :model-value="tab" :items="tabItems" size="xs" aria-label="候选状态" @update:model-value="setTab" />
        <label class="pw-mini-search">
          <Icon name="search" />
          <input v-model="query" type="search" placeholder="搜索标题、期刊、作者…" style="width: 170px" @keydown.enter="load" />
        </label>
      </div>
      <div v-if="error" class="pw-notice error" style="margin: 0 16px 16px">{{ error }}</div>
      <div v-if="loading && !rows.length" class="pw-loading-line">正在读取候选…</div>
      <div v-else-if="rows.length">
        <div
          v-for="(row, index) in rows"
          :key="row.id"
          class="pw-rv"
          :style="{ '--i': index }"
        >
          <span class="pw-st" :class="machineTone(row.machine_verdict)">
            {{ machineLabel(row.machine_verdict) }}
          </span>
          <div class="pw-rv-main">
            <div
              class="pw-rv-title"
              :class="{ clickable: row.status === 'pending' }"
              :title="row.status === 'pending' ? '点击编辑候选' : row.title"
              @click="row.status === 'pending' && openEdit(row)"
            >
              {{ row.title }}
            </div>
            <div class="pw-rv-meta">
              {{ row.journal_name || row.journal }} · {{ row.author_name || '—' }} · {{ row.discovered_on }}
              <template v-if="row.machine_reason"> · {{ row.machine_reason }}</template>
            </div>
          </div>
          <span class="pw-rv-score">{{ row.machine_score ? `${row.machine_score} 分` : '—' }}</span>
          <div v-if="row.status === 'pending'" class="pw-rv-actions">
            <button
              type="button"
              class="pw-btn sm icon"
              :disabled="aiBusy === row.id || aiBatch"
              title="AI 审核"
              aria-label="AI 审核"
              @click="aiReview(row)"
            >
              <Icon name="sparkles" />
            </button>
            <button type="button" class="pw-btn sm primary" @click="approve(row)">通过</button>
            <button type="button" class="pw-btn sm" @click="reject(row)">忽略</button>
          </div>
          <span v-else class="pw-st" :class="row.status === 'rejected' || row.status === 'discarded' ? 'rust' : 'ok'">
            {{ statusLabel(row) }}
          </span>
        </div>
      </div>
      <EmptyState
        v-else
        compact
        :title="tab === 'pending' ? '队列已清空' : '没有候选'"
        icon="review"
      />
    </section>

    <section class="pw-card">
      <div class="pw-card-head">
        <h2>AI 审核</h2>
        <button
          type="button"
          class="pw-text-btn"
          :disabled="aiBatch || !rows.length || tab !== 'pending'"
          @click="aiReviewAll"
        >
          {{ aiBatch ? 'AI 审核中…' : 'AI 审核全部' }}
        </button>
      </div>
      <div class="pw-ai-card">
        <div class="pw-ai-ico"><Icon name="sparkles" /></div>
        <div class="pw-ai-meta">
          <template v-if="aiStatus?.ok">
            <b>{{ aiMeta.name }}</b>
            <span :title="aiMeta.line">{{ aiMeta.line }}</span>
          </template>
          <template v-else>
            <b>{{ aiSyncing ? '正在同步默认模型…' : '未获取到默认模型' }}</b>
            <span>{{ aiStatus?.error || '在 AI 对话中设置默认模型后会自动同步' }}</span>
          </template>
        </div>
        <button type="button" class="pw-btn sm" :disabled="aiSyncing" @click="refreshAi">
          <Icon name="refresh" /><span>重新同步</span>
        </button>
      </div>
      <div class="pw-form-row">
        <div class="pw-form-label">
          <b>自动通过</b>
        </div>
        <button
          type="button"
          class="pw-tgl"
          :class="{ on: aiAutoApprove }"
          :aria-pressed="aiAutoApprove"
          aria-label="AI 审核自动通过"
          @click="toggleAutoApprove"
        />
      </div>
      <div class="pw-form-row">
        <div class="pw-form-label">
          <b>置信度阈值</b>
        </div>
        <input
          v-model.number="aiConfidence"
          class="pw-inp"
          type="number"
          step="0.05"
          min="0"
          max="1"
          style="width: 80px; text-align: right"
          @change="changeConfidence"
        />
      </div>
    </section>

    <Modal :open="Boolean(rejectTarget)" title="忽略候选" @close="rejectTarget = null">
      <p style="margin: 0 0 12px; font-size: 12px; color: var(--bm-text-secondary)">{{ rejectTarget?.title }}</p>
      <label class="pw-field">
        <span>忽略原因（可留空）</span>
        <input v-model="rejectNote" class="pw-inp" placeholder="填写原因可直接回车确认" autofocus @keydown.enter.prevent="confirmReject" />
      </label>
      <div v-if="rejectError" class="pw-notice error pw-form-error">{{ rejectError }}</div>
      <template #footer>
        <button type="button" class="pw-btn" @click="rejectTarget = null">取消</button>
        <button type="button" class="pw-btn primary" :disabled="rejectBusy" @click="confirmReject">{{ rejectBusy ? '处理中…' : '确认忽略' }}</button>
      </template>
    </Modal>

    <Modal :open="modalOpen" :title="'编辑候选 #' + form.id" wide @close="modalOpen = false">
      <div v-if="formError" class="pw-notice error pw-form-error">{{ formError }}</div>
      <div class="pw-form-grid">
        <label class="pw-field span-2">
          <span>标题</span>
          <input v-model="form.title" class="pw-inp" />
        </label>
        <label class="pw-field">
          <span>期刊</span>
          <select v-model="form.journal" class="pw-inp">
            <option v-for="item in journals" :key="item.code" :value="item.code">{{ item.code }} · {{ item.name }}</option>
          </select>
        </label>
        <label class="pw-field">
          <span>状态</span>
          <select v-model="form.status" class="pw-inp">
            <option v-for="item in statuses" :key="item" :value="item">{{ item }}</option>
          </select>
        </label>
        <label class="pw-field">
          <span>来源作者</span>
          <input v-model="form.author_name" class="pw-inp" />
        </label>
        <label class="pw-field">
          <span>论文链接</span>
          <input v-model="form.paper_url" class="pw-inp" placeholder="https://" />
        </label>
        <label class="pw-field span-2">
          <span>证据页</span>
          <input v-model="form.evidence_url" class="pw-inp" />
        </label>
        <label class="pw-field span-2">
          <span>证据摘录</span>
          <textarea v-model="form.evidence_excerpt" class="pw-inp" rows="3" />
        </label>
        <label class="pw-field span-2">
          <span>备注</span>
          <input v-model="form.note" class="pw-inp" />
        </label>
      </div>
      <template #footer>
        <button type="button" class="pw-btn" @click="modalOpen = false">取消</button>
        <button type="button" class="pw-btn" @click="saveEdit(false)">保存</button>
        <button type="button" class="pw-btn primary" @click="saveEdit(true)">保存并通过</button>
      </template>
    </Modal>
  </div>
</template>
