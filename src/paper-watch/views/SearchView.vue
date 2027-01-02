<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { listen, openUrl, type UnlistenFn } from '../lib/bridge'
import Drawer from '../components/Drawer.vue'
import EmptyState from '../components/EmptyState.vue'
import HighlightText from '../components/HighlightText.vue'
import Icon from '../components/Icon.vue'
import JournalManager from '../components/JournalManager.vue'
import Pagination from '../components/Pagination.vue'
import SaveToProjectDialog from '../components/SaveToProjectDialog.vue'
import Seg from '../components/Seg.vue'
import { api } from '../lib/api'
import type {
  LibraryDetail,
  LibraryProgress,
  LibraryRow,
  LibraryStats,
  LibrarySyncSummary,
  RrLink,
} from '../lib/types'
import { findMatchingLiteratureItem, removePaperFromHub, savePaperToHub, type SavePaperPayload } from '../lib/project-library'
import { useAppStore } from '../stores/app'
import { FIELD_LABELS, fieldTone, formatCount, statusChip } from '../lib/ui'

interface DrawerDetail {
  paper: LibraryRow
  abstract_text: string
  url: string
  bibtex_url: string
  volume: string
  issue: string
  pages: string
  rr: (Partial<RrLink> & { row_id: number; status: string }) | null
}

const store = useAppStore()
const route = useRoute()
const router = useRouter()

const stats = ref<LibraryStats | null>(null)
const dashboard = computed(() => store.dashboard)
const error = ref('')

const queryInput = ref(String(route.query.q || ''))
const query = ref(queryInput.value)
const journal = ref(String(route.query.journal || ''))
const field = ref(String(route.query.field || 'all'))
const yearFrom = ref('')
const yearTo = ref('')
const openAccess = ref(false)
const sort = ref(queryInput.value ? 'relevance' : 'newest')
const scope = ref(String(route.query.scope || 'all'))
const journalSort = ref<'count' | 'az'>('count')

const rows = ref<LibraryRow[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = 25
const loading = ref(false)

const drawerOpen = ref(false)
const detailLoading = ref(false)
const detail = ref<DrawerDetail | null>(null)
const saveDialogOpen = ref(false)
const savePaperData = ref<SavePaperPayload | null>(null)
const followingId = ref('')
const hubItems = ref<any[]>([])

const syncing = ref(false)
const progress = ref<LibraryProgress | null>(null)
const unlisteners: UnlistenFn[] = []
const searchInputRef = ref<HTMLInputElement | null>(null)

const journalManagerRef = ref<InstanceType<typeof JournalManager> | null>(null)

const currentYear = new Date().getFullYear()

const activeJournals = computed(() => (stats.value?.by_journal || []).filter(item => item.enabled !== false))

const fields = computed(() => {
  const totals = new Map<string, number>()
  for (const item of activeJournals.value) {
    if (!item.field) continue
    totals.set(item.field, (totals.get(item.field) || 0) + item.count)
  }
  return Array.from(totals, ([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count)
})

const fieldItems = computed(() => [
  { value: 'all', label: '全部', count: formatCount(facetTotal.value) },
  ...fields.value.map(item => ({
    value: item.name,
    label: FIELD_LABELS[item.name] || item.name,
    count: formatCount(item.count),
    dot: fieldTone(item.name).color,
  })),
])

const journals = computed(() => {
  const list = activeJournals.value.filter(item => item.count > 0)
  if (journalSort.value === 'az') return list.sort((a, b) => a.name.localeCompare(b.name))
  return list.sort((a, b) => b.count - a.count)
})

const facetTotal = computed(() => activeJournals.value.reduce((sum, item) => sum + item.count, 0))

const journalFieldMap = computed(() => {
  const map = new Map<string, string>()
  for (const item of stats.value?.by_journal || []) {
    if (item.code) map.set(item.code, item.field)
  }
  return map
})

function rowChipStyle(row: LibraryRow) {
  if (isWorkingPaperRow(row)) return {}
  const tone = fieldTone(journalFieldMap.value.get(row.journal_code || '') || 'Extended')
  return { background: tone.soft, color: tone.ink }
}

const quickYears = computed(() => [
  { label: '近 5 年', from: currentYear - 4, to: currentYear },
  { label: '近 10 年', from: currentYear - 9, to: currentYear },
  { label: String(currentYear), from: currentYear, to: currentYear },
  { label: '经典', from: 1990, to: 2010 },
])

const scopeItems = [
  { value: 'all', label: '全部' },
  { value: 'library', label: '顶刊' },
  { value: 'rr', label: 'R&R' },
]

const searchTerms = computed(() => {
  const terms: string[] = []
  for (const match of query.value.matchAll(/"([^"]+)"|(\S+)/g)) {
    const term = (match[1] || match[2] || '').trim()
    if (term) terms.push(term)
  }
  return terms
})

const hasActiveFilters = computed(
  () =>
    Boolean(query.value) ||
    Boolean(journal.value) ||
    field.value !== 'all' ||
    Boolean(yearFrom.value) ||
    Boolean(yearTo.value) ||
    openAccess.value ||
    scope.value !== 'all',
  )

const resultFrom = computed(() => (total.value ? (page.value - 1) * pageSize + 1 : 0))
const resultTo = computed(() => Math.min(total.value, page.value * pageSize))

const syncText = computed(() => {
  if (progress.value?.phase === 'probe') return '正在连接 phds.io…'
  return progress.value?.current || '准备同步…'
})

const syncPct = computed(() => {
  if (!progress.value?.total) return null
  return Math.max(2, Math.min(100, Math.round(((progress.value.done || 0) / progress.value.total) * 100)))
})

function journalName(code: string) {
  return stats.value?.by_journal.find(item => item.code === code)?.name || code
}

function rowCode(row: LibraryRow) {
  if (row.journal_code) return row.journal_code
  return row.id.startsWith('rr:') ? 'WP' : '—'
}

function isWorkingPaperRow(row: LibraryRow) {
  return rowCode(row) === 'WP' || row.journal === 'Working Paper'
}

function rowRrChip(row: LibraryRow) {
  if (!row.rr_status) return null
  return statusChip(row.rr_status)
}

function authorsLine(row: LibraryRow) {
  const authors = row.authors || []
  return authors.slice(0, 4).join('; ') + (authors.length > 4 ? ' et al.' : '')
}

async function loadStats() {
  try {
    stats.value = await api.libraryStats()
  } catch (caught) {
    error.value = String(caught)
  }
}

function openJournalManager() {
  journalManagerRef.value?.open()
}

async function onJournalsChanged() {
  await loadStats()
  const enabledCodes = new Set(activeJournals.value.map(item => item.code))
  if (journal.value && !enabledCodes.has(journal.value)) {
    journal.value = ''
    syncRouteQuery()
  }
  await load(1)
}

async function load(target = page.value) {
  loading.value = true
  error.value = ''
  try {
    const from = yearFrom.value ? Number(yearFrom.value) : undefined
    const to = yearTo.value ? Number(yearTo.value) : undefined
    const result = await api.listLibrary({
      query: query.value.trim() || undefined,
      journal: journal.value || undefined,
      field: field.value === 'all' ? undefined : field.value,
      year_from: Number.isFinite(from) ? from : undefined,
      year_to: Number.isFinite(to) ? to : undefined,
      open_access: openAccess.value || undefined,
      scope: scope.value,
      sort: sort.value,
      page: target,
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

function syncRouteQuery() {
  router.replace({
    query: {
      ...route.query,
      q: query.value || undefined,
      journal: journal.value || undefined,
      field: field.value === 'all' ? undefined : field.value,
      scope: scope.value === 'all' ? undefined : scope.value,
    },
  })
}

function submitSearch() {
  query.value = queryInput.value.trim()
  if (query.value && sort.value === 'newest') sort.value = 'relevance'
  if (!query.value) sort.value = 'newest'
  syncRouteQuery()
  load(1)
}

function chooseField(next: string) {
  field.value = next
  syncRouteQuery()
  load(1)
}

function chooseJournal(code: string) {
  journal.value = journal.value === code && code !== '' ? '' : code
  syncRouteQuery()
  load(1)
}

function applyYears() {
  const from = parseInt(yearFrom.value, 10)
  const to = parseInt(yearTo.value, 10)
  if (Number.isFinite(from)) yearFrom.value = String(from)
  else yearFrom.value = ''
  if (Number.isFinite(to)) yearTo.value = String(to)
  else yearTo.value = ''
  load(1)
}

function chooseQuickYear(from: number, to: number) {
  const same = yearFrom.value === String(from) && yearTo.value === String(to)
  yearFrom.value = same ? '' : String(from)
  yearTo.value = same ? '' : String(to)
  load(1)
}

function setScope(next: string) {
  scope.value = next
  syncRouteQuery()
  load(1)
}

function changePage(next: number) {
  load(next)
  const target = document.querySelector('.pw-results') as HTMLElement | null
  if (target) window.scrollTo({ top: Math.max(0, target.offsetTop - 70), behavior: 'smooth' })
}

function clearFilter(what: 'journal' | 'field' | 'years' | 'oa' | 'q') {
  if (what === 'journal') journal.value = ''
  if (what === 'field') field.value = 'all'
  if (what === 'years') {
    yearFrom.value = ''
    yearTo.value = ''
  }
  if (what === 'oa') openAccess.value = false
  if (what === 'q') {
    query.value = ''
    queryInput.value = ''
    sort.value = 'newest'
  }
  syncRouteQuery()
  load(1)
}

function resetFilters() {
  queryInput.value = ''
  query.value = ''
  journal.value = ''
  field.value = 'all'
  yearFrom.value = ''
  yearTo.value = ''
  openAccess.value = false
  scope.value = 'all'
  sort.value = 'newest'
  router.replace({ query: {} })
  load(1)
}

async function openPaper(row: LibraryRow) {
  drawerOpen.value = true
  detailLoading.value = true
  detail.value = null
  try {
    if (row.id.startsWith('rr:')) {
      let rrPaper = null
      if (row.rr_row_id) {
        try {
          const fetched = await api.getPaper(row.rr_row_id)
          rrPaper = fetched.paper
        } catch {
          rrPaper = null
        }
      }
      detail.value = {
        paper: { ...row, authors: row.authors?.length ? row.authors : rrPaper?.authors || [] },
        abstract_text: rrPaper?.evidence_excerpt || row.abstract_text || '',
        url: rrPaper?.paper_url || rrPaper?.ssrn_url || '',
        bibtex_url: '',
        volume: '',
        issue: '',
        pages: '',
        rr: {
          row_id: row.rr_row_id || 0,
          status: rrPaper?.status || row.rr_status || '',
          first_seen: rrPaper?.first_seen || '',
          source_author: rrPaper?.source_author || '',
          evidence_url: rrPaper?.evidence_url || '',
          paper_url: rrPaper?.paper_url || '',
        },
      }
    } else {
      const found = await api.getLibraryPaper(row.id)
      if (!found) {
        store.notify('没有找到这篇论文的详情', 'error')
        drawerOpen.value = false
        return
      }
      detail.value = found as DrawerDetail
    }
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
}

function openLink(url: string) {
  if (url) openUrl(url).catch(() => {})
}

function buildSavePayload(row: LibraryRow, detailValue?: DrawerDetail | null): SavePaperPayload {
  const source = detailValue?.paper || row
  const isWorkingPaper = row.id.startsWith('rr:')
  const doi = source.doi || ''
  return {
    title: source.title,
    authors: Array.isArray(source.authors) ? source.authors : [],
    journal: isWorkingPaper ? 'Working Paper' : source.journal || source.journal_code || '',
    year: source.year ?? null,
    doi,
    url: detailValue?.url || (doi ? `https://doi.org/${doi}` : ''),
    abstract: detailValue?.abstract_text || source.abstract_text || '',
    tags: isWorkingPaper ? 'Paper Watch' : ['Paper Watch', source.journal_code].filter(Boolean).join(', '),
  }
}

function openSave(row: LibraryRow, detailValue?: DrawerDetail | null) {
  savePaperData.value = buildSavePayload(row, detailValue)
  saveDialogOpen.value = true
}

function onPaperSaved(payload: { project: any; duplicate: boolean }) {
  if (Number(payload.project?.id) === 0) {
    loadHubItems().catch(() => {})
    store.notify(payload.duplicate ? '「关注文献」里已有这篇文献' : '已加入关注文献', payload.duplicate ? 'info' : 'success')
    return
  }
  store.notify(
    payload.duplicate ? `「${payload.project.name}」文献库已有这篇文献` : `已存入「${payload.project.name}」文献库`,
    payload.duplicate ? 'info' : 'success',
  )
}

async function loadHubItems() {
  const api = (window as any).electronAPI
  if (!api?.listLiterature) return
  try {
    const list = await api.listLiterature(0)
    hubItems.value = Array.isArray(list) ? list : []
  } catch {
    hubItems.value = []
  }
}
function isFollowed(paper: { title?: string; doi?: string }): boolean {
  return Boolean(findMatchingLiteratureItem(hubItems.value, paper))
}
const detailFollowed = computed(() => Boolean(detail.value && isFollowed(buildSavePayload(detail.value.paper, detail.value))))

async function toggleFollowPayload(payload: SavePaperPayload, key: string) {
  if (followingId.value) return
  followingId.value = key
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
    followingId.value = ''
  }
}

function toggleFollowRow(row: LibraryRow) {
  if (!row?.id) return
  return toggleFollowPayload(buildSavePayload(row), row.id)
}
function toggleFollowDetail() {
  if (!detail.value?.paper) return
  return toggleFollowPayload(buildSavePayload(detail.value.paper, detail.value), detail.value.paper.id)
}

function openRrRecord() {
  const rowId = detail.value?.rr?.row_id
  if (!rowId) return
  closeDrawer()
  router.push({ path: '/paper-watch/rr/records', query: { paper: String(rowId) } })
}

async function startSync() {
  if (syncing.value) return
  try {
    syncing.value = true
    progress.value = null
    await api.startLibrarySync()
  } catch (caught) {
    syncing.value = false
    progress.value = null
    const message = String(caught)
    if (!message.includes('已经在运行')) store.notify(message, 'error')
  }
}

function onGlobalKeydown(event: KeyboardEvent) {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault()
    searchInputRef.value?.focus()
    searchInputRef.value?.select()
  }
}

onMounted(async () => {
  window.addEventListener('keydown', onGlobalKeydown)
  await Promise.all([loadStats(), load(1), store.loadDashboard().catch(() => {}), loadHubItems()])
  const api = (window as any).electronAPI
  const offHub = api?.hub?.onChanged?.((msg: any) => {
    if (!msg || msg.scope !== 'hub-tools' || !msg.domain || msg.domain === 'literature') loadHubItems()
  })
  if (typeof offHub === 'function') unlisteners.push(offHub)
  const offDb = api?.onProjectDbChange?.(() => { loadHubItems().catch(() => {}) })
  if (typeof offDb === 'function') unlisteners.push(offDb)
  unlisteners.push(
    await listen<LibraryProgress>('library-progress', event => {
      syncing.value = true
      progress.value = event.payload
    }),
  )
  unlisteners.push(
    await listen<LibrarySyncSummary>('library-done', async event => {
      syncing.value = false
      progress.value = null
      if (event.payload.upserted > 0) store.notify(event.payload.message, 'success')
      await Promise.all([loadStats(), load(1)])
    }),
  )
  unlisteners.push(
    await listen<string>('library-error', async event => {
      syncing.value = false
      progress.value = null
      store.notify(event.payload, 'error')
      await loadStats()
    }),
  )
})

onUnmounted(() => {
  window.removeEventListener('keydown', onGlobalKeydown)
  for (const dispose of unlisteners) dispose()
})
</script>

<template>
  <section class="pw-search-view">
    <div class="pw-searchbar" role="search">
      <Icon name="search" />
      <input
        ref="searchInputRef"
        v-model="queryInput"
        type="search"
        placeholder="搜索标题、作者、摘要、DOI"
        aria-label="搜索论文"
        autocomplete="off"
        @keydown.enter="submitSearch"
      />
      <kbd class="pw-kbd">⌘K</kbd>
      <button type="button" class="pw-btn primary" @click="submitSearch">搜索</button>
    </div>

    <div class="pw-fields-row">
      <Seg
        :model-value="field"
        :items="fieldItems"
        aria-label="领域"
        @update:model-value="chooseField"
      />
      <button
        type="button"
        class="pw-btn pw-sync-btn"
        :class="{ busy: syncing }"
        :disabled="syncing"
        @click="startSync"
      >
        <Icon name="refresh" /><span>同步顶刊库</span>
      </button>
    </div>

    <div v-if="syncing" class="pw-sync-strip">
      <span class="pw-sync-txt">{{ syncText }}</span>
      <span class="pw-progress-track" :class="{ indeterminate: syncPct === null }">
        <i :style="syncPct === null ? {} : { width: `${syncPct}%` }" />
      </span>
      <span v-if="progress?.total" class="pw-mono" style="font-size: 12px; color: var(--pw-ink-5)">
        {{ progress.done || 0 }} / {{ progress.total }} {{ progress.phase === 'crossref' ? '本' : '页' }}
      </span>
    </div>

    <div v-if="error" class="pw-notice error">{{ error }}</div>

    <div class="pw-search-grid">
      <aside class="pw-card pw-facets">
        <div class="pw-facet-block">
          <div class="pw-facet-head">
            <h3>期刊</h3>
            <div class="pw-facet-tools">
              <button type="button" class="pw-text-btn" @click="openJournalManager">管理</button>
              <Seg
                v-model="journalSort"
                :items="[
                  { value: 'count', label: '数量' },
                  { value: 'az', label: 'A–Z' },
                ]"
                size="xs"
                aria-label="期刊排序"
              />
            </div>
          </div>
          <button
            type="button"
            class="pw-facet-row"
            :class="{ on: !journal }"
            @click="chooseJournal('')"
          >
            <span class="pw-facet-radio" />
            <span class="pw-facet-name">全部期刊</span>
            <span class="pw-facet-n">{{ formatCount(facetTotal) }}</span>
          </button>
          <div class="pw-journal-list">
            <button
              v-for="item in journals"
              :key="item.code"
              type="button"
              class="pw-facet-row"
              :class="{ on: journal === item.code }"
              :style="{ '--field-color': fieldTone(item.field).color }"
              :title="item.name"
              @click="chooseJournal(item.code)"
            >
              <span class="pw-facet-radio" />
              <span class="pw-facet-name">{{ item.name }}</span>
              <span class="pw-facet-n">{{ formatCount(item.count) }}</span>
            </button>
            <div v-if="!journals.length" class="pw-empty compact">
              <p>暂无期刊数据</p>
            </div>
          </div>
        </div>

        <div class="pw-facet-block">
          <div class="pw-facet-head"><h3>年份</h3></div>
          <div class="pw-year-range">
            <input v-model="yearFrom" type="number" placeholder="起" min="1800" max="2100" aria-label="起始年份" @keydown.enter="applyYears" />
            <span>–</span>
            <input v-model="yearTo" type="number" placeholder="止" min="1800" max="2100" aria-label="结束年份" @keydown.enter="applyYears" />
            <button type="button" class="pw-btn sm" @click="applyYears">应用</button>
          </div>
          <div class="pw-quick-years">
            <button
              v-for="quick in quickYears"
              :key="quick.label"
              type="button"
              class="pw-chip"
              :class="{ on: yearFrom === String(quick.from) && yearTo === String(quick.to) }"
              @click="chooseQuickYear(quick.from, quick.to)"
            >
              {{ quick.label }}
            </button>
          </div>
        </div>

        <div class="pw-facet-block">
          <div class="pw-facet-head"><h3>筛选</h3></div>
          <div class="pw-tgl-row">
            <span>仅开放获取</span>
            <button
              type="button"
              class="pw-tgl"
              :class="{ on: openAccess }"
              :aria-pressed="openAccess"
              aria-label="仅开放获取"
              @click="openAccess = !openAccess"
            />
          </div>
          <div class="pw-tgl-row">
            <span>排序</span>
            <select v-model="sort" class="pw-sel" aria-label="排序" @change="load(1)">
              <option value="newest">最新发表</option>
              <option value="relevance">相关度</option>
              <option value="oldest">最早发表</option>
              <option value="title">标题 A–Z</option>
            </select>
          </div>
        </div>
      </aside>

      <section class="pw-card pw-results">
        <div class="pw-results-bar">
          <div class="pw-results-count">
            <span>
              共 <b>{{ formatCount(total) }}</b> 条结果
              <template v-if="scope === 'rr'"> · R&amp;R 范围</template>
              <template v-else-if="scope === 'library'"> · 顶刊范围</template>
            </span>
            <span v-if="journal" class="pw-filter-pill">
              {{ journalName(journal) }}
              <button type="button" aria-label="清除期刊筛选" @click="clearFilter('journal')">×</button>
            </span>
            <span v-if="field !== 'all'" class="pw-filter-pill">
              {{ FIELD_LABELS[field] || field }}
              <button type="button" aria-label="清除领域筛选" @click="clearFilter('field')">×</button>
            </span>
            <span v-if="yearFrom || yearTo" class="pw-filter-pill">
              {{ yearFrom || '…' }}–{{ yearTo || '…' }}
              <button type="button" aria-label="清除年份筛选" @click="clearFilter('years')">×</button>
            </span>
            <span v-if="openAccess" class="pw-filter-pill">
              OA
              <button type="button" aria-label="清除开放获取筛选" @click="clearFilter('oa')">×</button>
            </span>
            <span v-if="query" class="pw-filter-pill">
              “{{ query }}”
              <button type="button" aria-label="清除关键词" @click="clearFilter('q')">×</button>
            </span>
            <button v-if="hasActiveFilters && query" type="button" class="pw-text-btn" @click="resetFilters">重置</button>
          </div>
          <Seg :model-value="scope" :items="scopeItems" aria-label="范围" @update:model-value="setScope" />
        </div>

        <div class="pw-results-list">
          <article
            v-for="(row, index) in rows"
            :key="row.id"
            class="pw-res"
            :style="{ '--i': index }"
            @click="openPaper(row)"
          >
            <div class="pw-res-top">
              <span class="pw-jchip" :class="{ wp: isWorkingPaperRow(row) }" :style="rowChipStyle(row)">{{ rowCode(row) }}</span>
              <h3 class="pw-res-title"><HighlightText :text="row.title" :terms="searchTerms" /></h3>
              <button
                type="button"
                class="pw-btn sm icon pw-res-follow"
                :class="{ 'is-followed': isFollowed({ title: row.title, doi: row.doi }) }"
                :title="isFollowed({ title: row.title, doi: row.doi }) ? '已关注，点击取消关注' : '加入关注文献'"
                :aria-label="isFollowed({ title: row.title, doi: row.doi }) ? '取消关注' : '加入关注文献'"
                :disabled="followingId === row.id"
                @click.stop="toggleFollowRow(row)"
              >
                <Icon :name="isFollowed({ title: row.title, doi: row.doi }) ? 'check' : 'lit-star'" />
              </button>
              <button
                type="button"
                class="pw-btn sm pw-res-save"
                title="存入项目文献库"
                @click.stop="openSave(row)"
              >
                <Icon name="library" /><span>存入项目</span>
              </button>
            </div>
            <div class="pw-res-sub">
              <template v-if="authorsLine(row)">
                <span class="pw-res-authors"><HighlightText :text="authorsLine(row)" :terms="searchTerms" /></span>
                <i class="pw-dotsep" />
              </template>
              <template v-if="row.year">
                <span>{{ row.year }}</span>
                <i class="pw-dotsep" />
              </template>
              <span>{{ row.journal || 'Working Paper' }}</span>
              <template v-if="row.doi">
                <i class="pw-dotsep" />
                <span class="pw-mono" style="font-size: 12px; color: var(--pw-ink-5)">{{ row.doi }}</span>
              </template>
              <span v-if="rowRrChip(row)" class="pw-st" :class="rowRrChip(row)?.tone">{{ rowRrChip(row)?.label }}</span>
              <span v-if="row.open_access" class="pw-st ok">OA</span>
            </div>
            <p v-if="row.abstract_text" class="pw-res-abs">
              <HighlightText :text="row.abstract_text" :terms="searchTerms" />
            </p>
          </article>

          <EmptyState
            v-if="!loading && !rows.length"
            :title="stats?.papers || dashboard?.total_papers ? '没有匹配的论文' : '还没有论文数据'"
            icon="search"
          />
          <div v-if="loading && !rows.length" class="pw-loading-line">正在加载…</div>
        </div>

        <div class="pw-results-foot">
          <span>第 {{ resultFrom }}–{{ resultTo }} 条 / 共 {{ formatCount(total) }} 条</span>
          <Pagination :page="page" :total="total" :page-size="pageSize" @change="changePage" />
        </div>
      </section>
    </div>

    <Drawer :open="drawerOpen" @close="closeDrawer">
      <div v-if="detailLoading" class="pw-loading-line">正在读取详情…</div>
      <template v-else-if="detail">
        <div class="pw-d-chips">
          <span class="pw-jchip" :class="{ wp: isWorkingPaperRow(detail.paper) }" :style="rowChipStyle(detail.paper)">{{ rowCode(detail.paper) }}</span>
          <span class="pw-st mut">{{ detail.paper.journal || 'Working Paper' }}</span>
          <span v-if="detail.paper.year" class="pw-st mut">{{ detail.paper.year }}</span>
          <span v-if="detail.paper.open_access" class="pw-st ok">OA</span>
          <span v-if="rowRrChip(detail.paper)" class="pw-st" :class="rowRrChip(detail.paper)?.tone">
            {{ rowRrChip(detail.paper)?.label }}
          </span>
        </div>
        <h2 class="pw-d-title">{{ detail.paper.title }}</h2>
        <p class="pw-d-authors">{{ detail.paper.authors.join('; ') || '—' }}</p>
        <div class="pw-d-actions">
          <button type="button" class="pw-btn primary" @click="openSave(detail.paper, detail)">
            <Icon name="library" /><span>存入项目文献库</span>
          </button>
          <button type="button" class="pw-btn pw-follow-btn" :class="{ 'is-followed': detailFollowed }" :title="detailFollowed ? '取消关注' : '加入关注文献'" :disabled="Boolean(followingId)" @click="toggleFollowDetail">
            <Icon :name="detailFollowed ? 'check' : 'lit-star'" /><span>{{ detailFollowed ? '已关注' : '关注文献' }}</span>
          </button>
          <button
            v-if="detail.paper.doi"
            type="button"
            class="pw-btn"
            @click="openLink(`https://doi.org/${detail.paper.doi}`)"
          >
            <span>DOI</span> <Icon name="external" />
          </button>
          <button v-if="detail.url" type="button" class="pw-btn" @click="openLink(detail.url)">
            <span>phds.io</span> <Icon name="external" />
          </button>
          <button v-if="detail.bibtex_url" type="button" class="pw-btn" @click="openLink(detail.bibtex_url)">
            <span>BibTeX</span> <Icon name="external" />
          </button>
        </div>
        <div class="pw-d-sec">
          <div class="pw-d-label">摘要</div>
          <p class="pw-d-abs">{{ detail.abstract_text || '暂无摘要。' }}</p>
        </div>
        <div class="pw-d-sec">
          <div class="pw-d-label">出版信息</div>
          <div class="pw-d-grid">
            <div class="pw-d-cell wide">
              <span>DOI</span>
              <b :title="detail.paper.doi || '—'">{{ detail.paper.doi || '—' }}</b>
            </div>
            <div class="pw-d-cell"><span>VOLUME</span><b>{{ detail.volume || '—' }}</b></div>
            <div class="pw-d-cell"><span>ISSUE</span><b>{{ detail.issue || '—' }}</b></div>
            <div class="pw-d-cell"><span>PAGES</span><b>{{ detail.pages || '—' }}</b></div>
          </div>
        </div>
        <div v-if="detail.rr" class="pw-d-rr">
          <div class="pw-d-rr-head">
            <span class="pw-st" :class="statusChip(detail.rr.status).tone">{{ statusChip(detail.rr.status).label }}</span>
            <span class="pw-d-rr-meta">
              本地 R&amp;R 记录<template v-if="detail.rr.source_author"> · 来源作者 {{ detail.rr.source_author }}</template>
            </span>
          </div>
          <div class="pw-d-rr-links">
            <button type="button" class="pw-text-btn" @click="openRrRecord">打开 R&amp;R 记录 →</button>
            <button
              v-if="detail.rr.evidence_url"
              type="button"
              class="pw-text-btn"
              @click="openLink(detail.rr.evidence_url)"
            >
              <span>证据页</span> <Icon name="external" />
            </button>
          </div>
        </div>
      </template>
    </Drawer>

    <JournalManager ref="journalManagerRef" @changed="onJournalsChanged" />

    <SaveToProjectDialog
      :open="saveDialogOpen"
      :paper="savePaperData"
      @close="saveDialogOpen = false"
      @saved="onPaperSaved"
    />
  </section>
</template>
