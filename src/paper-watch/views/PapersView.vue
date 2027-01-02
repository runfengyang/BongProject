<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { open as openDirectory, openUrl, save as saveFile } from '../lib/bridge'
import Drawer from '../components/Drawer.vue'
import EmptyState from '../components/EmptyState.vue'
import Icon from '../components/Icon.vue'
import Modal from '../components/Modal.vue'
import Pagination from '../components/Pagination.vue'
import SaveToProjectDialog from '../components/SaveToProjectDialog.vue'
import Seg from '../components/Seg.vue'
import { api } from '../lib/api'
import type { JournalCount, LocalPaperInput, PaperDetail, PaperRow } from '../lib/types'
import { findMatchingLiteratureItem, removePaperFromHub, savePaperToHub, type SavePaperPayload } from '../lib/project-library'
import { useAppStore } from '../stores/app'
import { formatCount, shortDate, statusChip } from '../lib/ui'

const route = useRoute()
const router = useRouter()
const store = useAppStore()

const DATASET_LABELS: Record<string, string> = {
  all: '全部',
  finance: 'Finance',
  economics: 'Economics',
  accounting: 'Accounting',
  management: 'Management',
  local: 'Local',
}

const statuses = ['R&R', 'Reject & Resubmit', 'Invited revision', 'Accepted', 'Conditionally Accepted', 'Forthcoming', 'Published', 'Retired', 'Unverified']
const statusItems = [
  { value: 'all', label: '全部' },
  { value: 'active_rr', label: 'R&R' },
  { value: 'Unverified', label: '待审' },
  { value: 'Reject & Resubmit', label: 'Reject' },
]

const STATUS_VALUES = ['all', 'active_rr', 'Unverified', 'Reject & Resubmit']
const initialStatus = String(route.query.status || 'all')
const dataset = ref(String(route.query.dataset || 'all'))
const status = ref(STATUS_VALUES.includes(initialStatus) ? initialStatus : 'all')
const query = ref('')
const page = ref(1)
const pageSize = 25
const rows = ref<PaperRow[]>([])
const total = ref(0)
const loading = ref(false)
const error = ref('')
const journals = ref<JournalCount[]>([])

const drawerOpen = ref(false)
const detail = ref<PaperDetail | null>(null)
const detailLoading = ref(false)
const exportMenu = ref(false)
const saveDialogOpen = ref(false)
const savePaperData = ref<SavePaperPayload | null>(null)

const modalOpen = ref(false)
const editing = ref(false)
const formError = ref('')
const form = reactive({
  row_id: null as number | null,
  title: '',
  authorsText: '',
  journal: 'JF',
  status: 'R&R',
  dataset: 'local',
  evidence_url: '',
  paper_url: '',
  ssrn_url: '',
  source_author: '',
})

let searchTimer = 0

const datasetLabel = (key: string) => DATASET_LABELS[key] || key || '本地'
const datasetViews = (row: PaperRow) => (row.datasets || [row.dataset]).map(datasetLabel).join(' / ')

const resultFrom = computed(() => (total.value ? (page.value - 1) * pageSize + 1 : 0))
const resultTo = computed(() => Math.min(total.value, page.value * pageSize))

async function loadJournals() {
  journals.value = await api.listJournals()
}

async function load(targetPage = page.value) {
  loading.value = true
  error.value = ''
  try {
    const result = await api.listPapers({
      dataset: dataset.value,
      status: status.value === 'all' ? undefined : status.value,
      query: query.value.trim() || undefined,
      page: targetPage,
      page_size: pageSize,
    })
    rows.value = result.items
    total.value = result.total
    page.value = result.page
  } catch (caught) {
    error.value = String(caught)
  } finally {
    loading.value = false
  }
}

function setStatus(value: string) {
  status.value = value
  const query: Record<string, any> = { ...route.query }
  if (value === 'all') delete query.status
  else query.status = value
  delete query.paper
  router.replace({ query })
  load(1)
}

function clearDataset() {
  dataset.value = 'all'
  const next = { ...route.query }
  delete next.dataset
  delete next.paper
  router.replace({ query: next })
  load(1)
}

function changePage(next: number) {
  load(next)
}

async function openPaper(row: PaperRow) {
  drawerOpen.value = true
  detailLoading.value = true
  detail.value = null
  try {
    detail.value = await api.getPaper(row.row_id)
  } catch (caught) {
    store.notify(String(caught), 'error')
    drawerOpen.value = false
  } finally {
    detailLoading.value = false
  }
}

function closeDrawer() {
  drawerOpen.value = false
  detail.value = null
  if (route.query.paper) {
    const next = { ...route.query }
    delete next.paper
    router.replace({ query: next })
  }
}

function openLink(url: string) {
  if (url) openUrl(url).catch(() => {})
}

function payloadFromRow(row: PaperRow): SavePaperPayload {
  return {
    title: row.title,
    authors: row.authors || [],
    journal: 'Working Paper',
    year: null,
    doi: '',
    url: row.paper_url || row.ssrn_url || row.evidence_url || '',
    abstract: row.evidence_excerpt || '',
    tags: 'Paper Watch',
  }
}

function payloadFromDetail(): SavePaperPayload {
  const paper = detail.value?.paper
  if (!paper) return payloadFromRow({} as PaperRow)
  const raw = (detail.value?.raw || {}) as Record<string, any>
  const doi = typeof raw.doi === 'string' ? raw.doi : ''
  return {
    title: paper.title,
    authors: paper.authors || [],
    journal: 'Working Paper',
    year: Number.isInteger(raw.year) ? Number(raw.year) : null,
    doi,
    url: paper.paper_url || paper.ssrn_url || paper.evidence_url || '',
    abstract: paper.evidence_excerpt || '',
    tags: 'Paper Watch',
  }
}

function openSaveRow(row: PaperRow) {
  savePaperData.value = payloadFromRow(row)
  saveDialogOpen.value = true
}

function openSaveFromDetail() {
  if (!detail.value) return
  savePaperData.value = payloadFromDetail()
  saveDialogOpen.value = true
}

function onPaperSaved(payload: { project: any; duplicate: boolean }) {
  if (Number(payload.project?.id) === 0) {
    store.notify(payload.duplicate ? '「关注文献」里已有这篇文献' : '已加入关注文献', payload.duplicate ? 'info' : 'success')
    return
  }
  store.notify(
    payload.duplicate ? `「${payload.project.name}」文献库已有这篇文献` : `已存入「${payload.project.name}」文献库`,
    payload.duplicate ? 'info' : 'success',
  )
}

const followingRowId = ref('')
const hubItems = ref<any[]>([])
const hubSubs: Array<() => void> = []

async function loadHubItems() {
  const api = (window as any).electronAPI
  if (!api?.listLiterature) return
  try {
    const list = await api.listLiterature(0)
    hubItems.value = Array.isArray(list) ? list : []
  } catch { hubItems.value = [] }
}
function isFollowed(paper: { title?: string; doi?: string }): boolean {
  return Boolean(findMatchingLiteratureItem(hubItems.value, paper))
}
const detailFollowed = computed(() => {
  if (!detail.value) return false
  const payload = payloadFromDetail()
  return Boolean(payload.title && isFollowed(payload))
})

async function toggleFollowPayload(payload: SavePaperPayload, key: string) {
  if (followingRowId.value || !payload?.title) return
  followingRowId.value = key
  try {
    const existing = findMatchingLiteratureItem(hubItems.value, payload)
    if (existing) {
      await removePaperFromHub(payload)
      store.notify('已取消关注', 'info')
    } else {
      await savePaperToHub(payload)
      store.notify('已加入关注文献', 'success')
    }
    await loadHubItems()
  } catch (caught) {
    store.notify(String((caught as any)?.message || caught), 'error')
  } finally {
    followingRowId.value = ''
  }
}

function quickFollowRow(row: PaperRow) {
  if (!row) return
  return toggleFollowPayload(payloadFromRow(row), String(row.row_id || row.title))
}

function quickFollowDetail() {
  if (!detail.value) return
  return toggleFollowPayload(payloadFromDetail(), String(detail.value.paper.row_id || detail.value.paper.title))
}

async function followAuthor(name: string) {
  if (!detail.value) return
  try {
    const author = await api.addAuthorFromPaper(detail.value.paper.row_id, name)
    store.notify(`已加入作者：${author.name}`, 'success')
  } catch (caught) {
    store.notify(String(caught), 'error')
  }
}

function startAdd() {
  editing.value = false
  formError.value = ''
  Object.assign(form, {
    row_id: null,
    title: '',
    authorsText: '',
    journal: journals.value[0]?.code || 'JF',
    status: 'R&R',
    dataset: dataset.value === 'all' ? 'local' : dataset.value,
    evidence_url: '',
    paper_url: '',
    ssrn_url: '',
    source_author: '',
  })
  modalOpen.value = true
}

function startEdit() {
  if (!detail.value) return
  const paper = detail.value.paper
  editing.value = true
  formError.value = ''
  Object.assign(form, {
    row_id: paper.row_id,
    title: paper.title,
    authorsText: paper.authors.join(', '),
    journal: paper.journal,
    status: paper.status,
    dataset: paper.dataset,
    evidence_url: paper.evidence_url,
    paper_url: paper.paper_url,
    ssrn_url: paper.ssrn_url,
    source_author: paper.source_author,
  })
  modalOpen.value = true
}

async function savePaper() {
  formError.value = ''
  if (!form.title.trim()) {
    formError.value = '标题不能为空'
    return
  }
  const input: LocalPaperInput = {
    row_id: form.row_id,
    title: form.title.trim(),
    authors: form.authorsText
      .split(/[,;，；]/)
      .map(value => value.trim())
      .filter(Boolean),
    journal: form.journal,
    status: form.status,
    evidence_url: form.evidence_url.trim(),
    paper_url: form.paper_url.trim(),
    ssrn_url: form.ssrn_url.trim(),
    source_author: form.source_author.trim(),
    dataset: form.dataset,
  }
  try {
    const result = await api.saveLocalPaper(input)
    store.notify(result.message, 'success')
    modalOpen.value = false
    await load(page.value)
    if (editing.value && detail.value) {
      detail.value = await api.getPaper(detail.value.paper.row_id)
    }
  } catch (caught) {
    formError.value = String(caught)
  }
}

async function deletePaper() {
  if (!detail.value) return
  if (!window.confirm('删除这条本地论文？此操作只影响本地数据库。')) return
  try {
    const result = await api.deleteLocalPaper(detail.value.paper.row_id)
    store.notify(result.message, 'success')
    closeDrawer()
    await load(page.value)
  } catch (caught) {
    store.notify(String(caught), 'error')
  }
}

async function exportCsv() {
  exportMenu.value = false
  const directory = await openDirectory({ directory: true, title: '选择 CSV 导出目录' })
  if (!directory) return
  await store.exportData('csv', String(directory))
}

async function exportXlsx() {
  exportMenu.value = false
  const path = await saveFile({
    title: '导出 Excel',
    defaultPath: 'top5rr.xlsx',
    filters: [{ name: 'Excel', extensions: ['xlsx'] }],
  })
  if (!path) return
  await store.exportData('xlsx', path)
}

function eligibilityField(key: string) {
  const value = detail.value?.eligibility?.[key]
  return value == null ? '' : String(value)
}

function eventLabel(type: string) {
  return (
    {
      discovered: '发现',
      status_changed: '状态变化',
      verified: '核验',
      updated: '更新',
      upstream_removed: '上游移除',
      upstream_restored: '恢复',
      recheck_failed: '待复核',
    } as Record<string, string>
  )[type] || type
}

function statusInfo(value?: string) {
  return statusChip(value)
}

watch(query, () => {
  window.clearTimeout(searchTimer)
  searchTimer = window.setTimeout(() => load(1), 220)
})

watch(
  () => route.query.paper,
  async value => {
    if (!value) return
    const rowId = Number(value)
    if (!Number.isFinite(rowId)) return
    try {
      drawerOpen.value = true
      detailLoading.value = true
      detail.value = await api.getPaper(rowId)
    } catch (caught) {
      store.notify(String(caught), 'error')
    } finally {
      detailLoading.value = false
    }
  },
)

function closeExportMenuOnOutside(event: MouseEvent) {
  const target = event.target as HTMLElement | null
  if (exportMenu.value && target && !target.closest('.pw-menu-wrap')) exportMenu.value = false
}

onMounted(async () => {
  document.addEventListener('pointerdown', closeExportMenuOnOutside)
  const api = (window as any).electronAPI
  const offHub = api?.hub?.onChanged?.((msg: any) => {
    if (!msg || msg.scope !== 'hub-tools' || !msg.domain || msg.domain === 'literature') loadHubItems()
  })
  if (typeof offHub === 'function') hubSubs.push(offHub)
  const offDb = api?.onProjectDbChange?.(() => { loadHubItems().catch(() => {}) })
  if (typeof offDb === 'function') hubSubs.push(offDb)
  await Promise.all([loadJournals(), load(1), loadHubItems()])
  if (route.query.paper) {
    try {
      drawerOpen.value = true
      detailLoading.value = true
      detail.value = await api.getPaper(Number(route.query.paper))
    } catch (caught) {
      store.notify(String(caught), 'error')
    } finally {
      detailLoading.value = false
    }
  }
})

onUnmounted(() => {
  window.clearTimeout(searchTimer)
  document.removeEventListener('pointerdown', closeExportMenuOnOutside)
  for (const dispose of hubSubs) dispose()
  hubSubs.length = 0
})
</script>

<template>
  <section class="pw-card">
    <div class="pw-toolbar">
      <label class="pw-mini-search">
        <Icon name="search" />
        <input v-model="query" type="search" placeholder="筛选标题、作者" aria-label="筛选记录" />
      </label>
      <Seg :model-value="status" :items="statusItems" aria-label="状态筛选" @update:model-value="setStatus" />
      <span v-if="dataset !== 'all'" class="pw-filter-pill">
        {{ datasetLabel(dataset) }}
        <button type="button" aria-label="清除数据集筛选" @click="clearDataset">×</button>
      </span>
      <span class="pw-spacer" />
      <span class="pw-toolbar-meta">{{ formatCount(total) }} 条匹配</span>
      <div class="pw-menu-wrap">
        <button type="button" class="pw-btn sm icon" title="导出" aria-label="导出" @click="exportMenu = !exportMenu">
          <Icon name="download" />
        </button>
        <div v-if="exportMenu" class="pw-popover">
          <button type="button" @click="exportCsv">导出 CSV（分表）</button>
          <button type="button" @click="exportXlsx">导出 Excel</button>
        </div>
      </div>
      <button type="button" class="pw-btn sm primary" title="添加本地论文" @click="startAdd">
        <Icon name="plus" /><span>添加论文</span>
      </button>
    </div>

    <div v-if="error" class="pw-notice error" style="margin: 16px 16px 0">{{ error }}</div>

    <div class="pw-tbl-scroll">
      <table class="pw-tbl">
        <thead>
          <tr>
            <th>论文</th>
            <th>期刊</th>
            <th>状态</th>
            <th>来源作者</th>
            <th>首次发现</th>
            <th class="pw-r">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(row, index) in rows" :key="row.row_id" class="clickable" :style="{ '--i': index }" @click="openPaper(row)">
            <td class="pw-tt" :title="row.title">{{ row.title }}</td>
            <td><span class="pw-jchip">{{ row.journal || '—' }}</span></td>
            <td>
              <span class="pw-st" :class="statusInfo(row.status).tone">{{ statusInfo(row.status).label }}</span>
            </td>
            <td class="pw-who">{{ row.source_author || '—' }}</td>
            <td class="pw-mut">{{ shortDate(row.first_seen) }}</td>
            <td class="pw-r">
              <div class="pw-td-actions">
                <button type="button" class="pw-btn sm pw-follow-btn" :class="{ 'is-followed': isFollowed({ title: row.title, doi: row.doi }) }" :title="isFollowed({ title: row.title, doi: row.doi }) ? '取消关注' : '加入关注文献'" :disabled="Boolean(followingRowId)" @click.stop="quickFollowRow(row)">{{ isFollowed({ title: row.title, doi: row.doi }) ? '已关注' : '关注' }}</button>
                <button type="button" class="pw-btn sm" @click.stop="openSaveRow(row)">存入项目</button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
      <EmptyState
        v-if="!loading && !rows.length"
        compact
        title="没有匹配的论文"
        icon="papers"
      />
      <div v-if="loading && !rows.length" class="pw-loading-line">正在加载…</div>
    </div>

    <div class="pw-tbl-foot">
      <span>第 {{ resultFrom }}–{{ resultTo }} 条 / 共 {{ formatCount(total) }} 条</span>
      <Pagination :page="page" :total="total" :page-size="pageSize" @change="changePage" />
    </div>

    <Drawer :open="drawerOpen" eyebrow="R&R RECORD" @close="closeDrawer">
      <div v-if="detailLoading" class="pw-loading-line">正在读取详情…</div>
      <template v-else-if="detail">
        <div class="pw-d-chips">
          <span class="pw-st" :class="statusInfo(detail.paper.status).tone">{{ statusInfo(detail.paper.status).label }}</span>
          <span class="pw-jchip">{{ detail.paper.journal }}</span>
          <span class="pw-st mut">{{ detail.paper.journal_name || detail.paper.journal }}</span>
          <span class="pw-st info">{{ datasetViews(detail.paper) }}</span>
          <span v-if="detail.paper.source === 'local'" class="pw-st mut">本地</span>
        </div>
        <h2 class="pw-d-title">{{ detail.paper.title }}</h2>
        <p class="pw-d-authors">
          <button
            v-for="author in detail.paper.authors"
            :key="author"
            type="button"
            class="pw-author-chip"
            title="加为关注作者"
            @click="followAuthor(author)"
          >
            {{ author }}<span>+</span>
          </button>
        </p>
        <div class="pw-d-actions">
          <button type="button" class="pw-btn primary" @click="openSaveFromDetail">
            <Icon name="library" /><span>存入项目文献库</span>
          </button>
          <button type="button" class="pw-btn pw-follow-btn" :class="{ 'is-followed': detailFollowed }" :title="detailFollowed ? '取消关注' : '加入关注文献'" :disabled="Boolean(followingRowId)" @click="quickFollowDetail">
            <Icon :name="detailFollowed ? 'check' : 'lit-star'" /><span>{{ detailFollowed ? '已关注' : '关注文献' }}</span>
          </button>
          <button v-if="detail.paper.evidence_url" type="button" class="pw-btn" @click="openLink(detail.paper.evidence_url)">
            <span>证据页</span> <Icon name="external" />
          </button>
          <button v-if="detail.paper.paper_url" type="button" class="pw-btn" @click="openLink(detail.paper.paper_url)">
            <span>论文</span> <Icon name="external" />
          </button>
          <button v-if="detail.paper.ssrn_url" type="button" class="pw-btn" @click="openLink(detail.paper.ssrn_url)">
            <span>SSRN</span> <Icon name="external" />
          </button>
        </div>
        <div class="pw-d-sec">
          <div class="pw-d-label">证据</div>
          <p class="pw-d-abs">{{ detail.paper.evidence_excerpt || '没有证据摘录。' }}</p>
        </div>
        <div class="pw-d-sec">
          <div class="pw-d-label">记录信息</div>
          <div class="pw-d-grid four">
            <div class="pw-d-cell"><span>FIRST SEEN</span><b>{{ detail.paper.first_seen || '—' }}</b></div>
            <div class="pw-d-cell"><span>LAST VERIFIED</span><b>{{ detail.paper.last_verified || '—' }}</b></div>
            <div class="pw-d-cell"><span>SOURCE AUTHOR</span><b>{{ detail.paper.source_author || '—' }}</b></div>
            <div class="pw-d-cell"><span>VERIFICATION</span><b>{{ detail.paper.verification_status || '—' }}</b></div>
          </div>
        </div>
        <div v-if="detail.topics.length" class="pw-d-sec">
          <div class="pw-d-label">主题</div>
          <div class="pw-topic-row">
            <span v-for="topic in detail.topics" :key="topic" class="pw-st mut">{{ topic }}</span>
          </div>
        </div>
        <div v-if="detail.eligibility" class="pw-d-sec">
          <div class="pw-d-label">作者资格证明</div>
          <p class="pw-d-abs">
            {{ eligibilityField('journal') }} · {{ eligibilityField('title') }} ·
            {{ eligibilityField('published').slice(0, 4) }}
          </p>
        </div>
        <div class="pw-d-sec">
          <div class="pw-d-label">核验历史</div>
          <div v-if="detail.events.length" class="pw-timeline">
            <div v-for="event in detail.events" :key="event.id" class="pw-timeline-item">
              <span class="pw-timeline-dot" />
              <div>
                <strong>{{ eventLabel(event.event_type) }}</strong>
                <span class="pw-timeline-date">{{ event.seen_on }}</span>
                <p>{{ event.detail }}</p>
              </div>
            </div>
          </div>
          <p v-else class="pw-d-abs" style="color: var(--pw-ink-5)">暂无事件。</p>
        </div>
        <div v-if="detail.paper.source === 'local'" class="pw-d-actions">
          <button type="button" class="pw-btn" @click="startEdit">编辑</button>
          <button type="button" class="pw-btn" style="color: var(--pw-rust)" @click="deletePaper">删除</button>
        </div>
      </template>
    </Drawer>

    <Modal :open="modalOpen" :title="editing ? '编辑本地论文' : '添加本地论文'" wide @close="modalOpen = false">
      <div v-if="formError" class="pw-notice error pw-form-error">{{ formError }}</div>
      <div class="pw-form-grid">
        <label class="pw-field span-2">
          <span>标题</span>
          <input v-model="form.title" class="pw-inp" />
        </label>
        <label class="pw-field span-2">
          <span>作者（逗号分隔）</span>
          <input v-model="form.authorsText" class="pw-inp" />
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
          <span>学科</span>
          <select v-model="form.dataset" class="pw-inp">
            <option value="finance">金融</option>
            <option value="economics">经济</option>
            <option value="accounting">会计</option>
            <option value="management">管理</option>
            <option value="local">本地</option>
          </select>
        </label>
        <label class="pw-field">
          <span>来源作者</span>
          <input v-model="form.source_author" class="pw-inp" />
        </label>
        <label class="pw-field span-2">
          <span>证据页</span>
          <input v-model="form.evidence_url" class="pw-inp" placeholder="https://" />
        </label>
        <label class="pw-field span-2">
          <span>论文链接</span>
          <input v-model="form.paper_url" class="pw-inp" placeholder="https://" />
        </label>
        <label class="pw-field span-2">
          <span>SSRN</span>
          <input v-model="form.ssrn_url" class="pw-inp" placeholder="https://" />
        </label>
      </div>
      <template #footer>
        <button type="button" class="pw-btn" @click="modalOpen = false">取消</button>
        <button type="button" class="pw-btn primary" @click="savePaper">保存</button>
      </template>
    </Modal>

    <SaveToProjectDialog
      :open="saveDialogOpen"
      :paper="savePaperData"
      @close="saveDialogOpen = false"
      @saved="onPaperSaved"
    />
  </section>
</template>
