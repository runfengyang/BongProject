<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { open as openFile, openUrl } from '../lib/bridge'
import EmptyState from '../components/EmptyState.vue'
import Icon from '../components/Icon.vue'
import Modal from '../components/Modal.vue'
import Pagination from '../components/Pagination.vue'
import Seg from '../components/Seg.vue'
import { api } from '../lib/api'
import type { AuthorInput, AuthorRow, UpstreamAuthorRow } from '../lib/types'
import { useAppStore } from '../stores/app'
import { formatCount, scanStatusMeta, shortDate } from '../lib/ui'

const store = useAppStore()
const tab = ref<'mine' | 'upstream'>('mine')
const loading = ref(false)
const error = ref('')

const query = ref('')
const field = ref('')
const active = ref('')
const page = ref(1)
const pageSize = 25
const authors = ref<AuthorRow[]>([])
const authorTotal = ref(0)

const upstreamQuery = ref('')
const linkedOnly = ref(true)
const upstreamPage = ref(1)
const upstream = ref<UpstreamAuthorRow[]>([])
const upstreamTotal = ref(0)

const modalOpen = ref(false)
const editing = ref(false)
const formError = ref('')
const form = reactive({
  id: null as number | null,
  name: '',
  aliasesText: '',
  homepage_url: '',
  alternatesText: '',
  identity_evidence_url: '',
  field: 'finance',
  active: true,
  notes: '',
})

const fieldLabels: Record<string, string> = {
  finance: 'Finance',
  economics: 'Economics',
  accounting: 'Accounting',
  management: 'Management',
  multiple: 'Multiple',
  local: 'Local',
}

const sourceLabels: Record<string, string> = {
  paper_seed: '论文来源',
  manual: '手工',
  csv: 'CSV',
  upstream_import: '上游名单',
}

let queryTimer = 0

const tabItems = computed(() => [
  { value: 'mine', label: '我的作者', count: formatCount(authorTotal.value) },
  { value: 'upstream', label: '上游名单', count: formatCount(upstreamTotal.value) },
])

const authorFrom = computed(() => (authorTotal.value ? (page.value - 1) * pageSize + 1 : 0))
const authorTo = computed(() => Math.min(authorTotal.value, page.value * pageSize))
const upstreamFrom = computed(() => (upstreamTotal.value ? (upstreamPage.value - 1) * pageSize + 1 : 0))
const upstreamTo = computed(() => Math.min(upstreamTotal.value, upstreamPage.value * pageSize))

async function loadAuthors(targetPage = page.value) {
  loading.value = true
  error.value = ''
  try {
    const result = await api.listAuthors({
      query: query.value.trim() || undefined,
      field: field.value || undefined,
      active: active.value === '' ? undefined : active.value === '1',
      page: targetPage,
      page_size: pageSize,
    })
    authors.value = result.items
    authorTotal.value = result.total
    page.value = result.page
  } catch (caught) {
    error.value = String(caught)
  } finally {
    loading.value = false
  }
}

async function loadUpstream(targetPage = upstreamPage.value) {
  loading.value = true
  error.value = ''
  try {
    const result = await api.listUpstreamAuthors({
      query: upstreamQuery.value.trim() || undefined,
      linked_only: linkedOnly.value,
      page: targetPage,
      page_size: pageSize,
    })
    upstream.value = result.items
    upstreamTotal.value = result.total
    upstreamPage.value = result.page
  } catch (caught) {
    error.value = String(caught)
  } finally {
    loading.value = false
  }
}

function switchTab(value: string) {
  tab.value = value as typeof tab.value
  if (tab.value === 'mine') loadAuthors(1)
  else loadUpstream(1)
}

function startAdd() {
  editing.value = false
  formError.value = ''
  Object.assign(form, {
    id: null,
    name: '',
    aliasesText: '',
    homepage_url: '',
    alternatesText: '',
    identity_evidence_url: '',
    field: 'finance',
    active: true,
    notes: '',
  })
  modalOpen.value = true
}

function startEdit(author: AuthorRow) {
  editing.value = true
  formError.value = ''
  Object.assign(form, {
    id: author.id,
    name: author.name,
    aliasesText: author.aliases.join(', '),
    homepage_url: author.homepage_url,
    alternatesText: author.alternate_urls.join(', '),
    identity_evidence_url: author.identity_evidence_url,
    field: author.field || 'finance',
    active: author.active,
    notes: author.notes,
  })
  modalOpen.value = true
}

async function saveAuthor() {
  formError.value = ''
  if (!form.name.trim()) {
    formError.value = '姓名不能为空'
    return
  }
  const input: AuthorInput = {
    id: form.id,
    name: form.name.trim(),
    aliases: form.aliasesText
      .split(/[,;，；]/)
      .map(value => value.trim())
      .filter(Boolean),
    homepage_url: form.homepage_url.trim(),
    alternate_urls: form.alternatesText
      .split(/[,;，；\n]/)
      .map(value => value.trim())
      .filter(Boolean),
    identity_evidence_url: form.identity_evidence_url.trim(),
    field: form.field,
    active: form.active,
    notes: form.notes.trim(),
  }
  try {
    await api.saveAuthor(input)
    store.notify(editing.value ? '作者已更新' : '作者已添加', 'success')
    modalOpen.value = false
    await loadAuthors(page.value)
  } catch (caught) {
    formError.value = String(caught)
  }
}

async function toggleAuthor(author: AuthorRow) {
  try {
    const result = await api.toggleAuthor(author.id, !author.active)
    store.notify(result.message, 'success')
    await loadAuthors(page.value)
    await store.loadDashboard()
  } catch (caught) {
    store.notify(String(caught), 'error')
  }
}

async function deleteAuthor(author: AuthorRow) {
  if (!window.confirm(`删除作者「${author.name}」？只影响本地关注名单。`)) return
  try {
    const result = await api.deleteAuthor(author.id)
    store.notify(result.message, 'success')
    await loadAuthors(page.value)
    await store.loadDashboard()
  } catch (caught) {
    store.notify(String(caught), 'error')
  }
}

async function scanAuthor(author: AuthorRow) {
  await store.scanOne(author.id)
  await loadAuthors(page.value)
}

async function importCsv() {
  const path = await openFile({
    multiple: false,
    title: '导入作者 CSV',
    filters: [{ name: 'CSV', extensions: ['csv'] }],
  })
  if (!path) return
  try {
    const result = await api.importAuthorsCsv(String(path))
    store.notify(result.message, 'success')
    await loadAuthors(1)
  } catch (caught) {
    store.notify(String(caught), 'error')
  }
}

async function addUpstream(author: UpstreamAuthorRow) {
  try {
    const added = await api.addUpstreamAuthor(author.upstream_id)
    store.notify(`已加入作者：${added.name}`, 'success')
    await loadUpstream(upstreamPage.value)
    await loadAuthors(page.value)
  } catch (caught) {
    store.notify(String(caught), 'error')
  }
}

async function addAllUpstream() {
  if (!window.confirm(`把上游 ${formatCount(upstreamTotal.value)} 位作者全部加入“我的作者”？这会显著增加可扫描名单。`)) return
  try {
    const result = await api.addAllUpstreamAuthors()
    store.notify(result.message, 'success')
    await loadUpstream(1)
  } catch (caught) {
    store.notify(String(caught), 'error')
  }
}

function openHomepage(url: string) {
  if (url) openUrl(url).catch(() => {})
}

watch(query, () => {
  window.clearTimeout(queryTimer)
  queryTimer = window.setTimeout(() => loadAuthors(1), 220)
})
watch(upstreamQuery, () => {
  window.clearTimeout(queryTimer)
  queryTimer = window.setTimeout(() => loadUpstream(1), 220)
})

onMounted(async () => {
  await Promise.all([loadAuthors(1), loadUpstream(1)])
})

onUnmounted(() => {
  window.clearTimeout(queryTimer)
})
</script>

<template>
  <section class="pw-card">
    <div class="pw-toolbar">
      <Seg :model-value="tab" :items="tabItems" aria-label="作者名单" @update:model-value="switchTab" />

      <template v-if="tab === 'mine'">
        <label class="pw-mini-search">
          <Icon name="search" />
          <input v-model="query" type="search" placeholder="搜索姓名、主页、别名…" style="width: 150px" />
        </label>
        <select v-model="field" class="pw-sel" aria-label="学科" @change="loadAuthors(1)">
          <option value="">全部学科</option>
          <option value="finance">金融</option>
          <option value="economics">经济</option>
          <option value="accounting">会计</option>
          <option value="management">管理</option>
          <option value="multiple">多学科</option>
        </select>
        <select v-model="active" class="pw-sel" aria-label="状态" @change="loadAuthors(1)">
          <option value="">全部状态</option>
          <option value="1">启用扫描</option>
          <option value="0">暂停扫描</option>
        </select>
      </template>
      <template v-else>
        <label class="pw-mini-search">
          <Icon name="search" />
          <input v-model="upstreamQuery" type="search" placeholder="搜索上游作者…" style="width: 150px" />
        </label>
        <label class="pw-check-control">
          <input v-model="linkedOnly" type="checkbox" @change="loadUpstream(1)" />
          只看有主页
        </label>
      </template>

      <span class="pw-spacer" />
      <span class="pw-toolbar-meta">
        {{ formatCount(tab === 'mine' ? authorTotal : upstreamTotal) }} 位
      </span>
      <template v-if="tab === 'mine'">
        <button type="button" class="pw-btn sm" @click="importCsv">导入 CSV</button>
        <button type="button" class="pw-btn sm primary" @click="startAdd">
          <Icon name="plus" />添加作者
        </button>
      </template>
      <template v-else>
        <button type="button" class="pw-btn sm" @click="addAllUpstream">全部加入我的作者</button>
      </template>
    </div>

    <div v-if="error" class="pw-notice error" style="margin: 9px 14px 0">{{ error }}</div>

    <template v-if="tab === 'mine'">
      <div class="pw-tbl-scroll">
        <table class="pw-tbl">
          <thead>
            <tr>
              <th>作者</th>
              <th>领域</th>
              <th class="pw-r">论文</th>
              <th>最近扫描</th>
              <th>状态</th>
              <th>主页</th>
              <th class="pw-r">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(author, index) in authors" :key="author.id" :style="{ '--i': index }">
              <td>
                <span class="pw-tt">{{ author.name }}</span>
                <span class="pw-cell-sub">
                  {{ sourceLabels[author.source] || author.source
                  }}<template v-if="author.aliases.length"> · {{ author.aliases.slice(0, 2).join(' / ') }}</template>
                </span>
              </td>
              <td><span class="pw-st mut">{{ fieldLabels[author.field] || author.field || '—' }}</span></td>
              <td class="pw-r">{{ author.paper_count }}</td>
              <td class="pw-mut">{{ shortDate(author.last_scanned) }}</td>
              <td>
                <span class="pw-st" :class="scanStatusMeta({ active: author.active, scan_status: author.scan_status, last_scanned: author.last_scanned }).tone">
                  {{ scanStatusMeta({ active: author.active, scan_status: author.scan_status, last_scanned: author.last_scanned }).label }}
                </span>
              </td>
              <td>
                <button v-if="author.homepage_url" type="button" class="pw-text-btn" @click="openHomepage(author.homepage_url)">
                  主页 <Icon name="external" />
                </button>
                <span v-else class="pw-mut">—</span>
              </td>
              <td class="pw-r">
                <div class="pw-row-actions">
                  <button
                    type="button"
                    class="pw-text-btn"
                    :disabled="store.scanning || !author.homepage_url"
                    @click="scanAuthor(author)"
                  >
                    扫描
                  </button>
                  <button type="button" class="pw-text-btn" @click="toggleAuthor(author)">
                    {{ author.active ? '暂停' : '启用' }}
                  </button>
                  <button type="button" class="pw-text-btn" @click="startEdit(author)">编辑</button>
                  <button type="button" class="pw-text-btn danger" @click="deleteAuthor(author)">删除</button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
        <EmptyState
          v-if="!loading && !authors.length"
          compact
          title="我的作者还是空的"
          text="从论文详情加作者，或导入上游名单。"
          icon="authors"
        />
        <div v-if="loading && !authors.length" class="pw-loading-line">正在加载…</div>
      </div>
      <div class="pw-tbl-foot">
        <span>第 {{ authorFrom }}–{{ authorTo }} 条 / 共 {{ formatCount(authorTotal) }} 位</span>
        <Pagination :page="page" :total="authorTotal" :page-size="pageSize" @change="loadAuthors" />
      </div>
    </template>

    <template v-else>
      <div class="pw-tbl-scroll">
        <table class="pw-tbl">
          <thead>
            <tr>
              <th>作者</th>
              <th>主页</th>
              <th>主页状态</th>
              <th class="pw-r">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(author, index) in upstream" :key="author.upstream_id" :style="{ '--i': index }">
              <td>
                <span class="pw-tt">{{ author.name }}</span>
                <span class="pw-cell-sub">{{ author.name_keys.slice(0, 2).join(' / ') }}</span>
              </td>
              <td>
                <button v-if="author.homepage_url" type="button" class="pw-text-btn" @click="openHomepage(author.homepage_url)">
                  主页 <Icon name="external" />
                </button>
                <span v-else class="pw-mut">—</span>
              </td>
              <td><span class="pw-st mut">{{ author.homepage_status || author.source_class || '—' }}</span></td>
              <td class="pw-r">
                <button v-if="author.in_my_authors" type="button" class="pw-btn sm" disabled>已在名单</button>
                <button v-else type="button" class="pw-btn sm" @click="addUpstream(author)">加入</button>
              </td>
            </tr>
          </tbody>
        </table>
        <EmptyState
          v-if="!loading && !upstream.length"
          compact
          title="上游名单为空"
          text="先同步上游作者镜像。"
          icon="authors"
        />
        <div v-if="loading && !upstream.length" class="pw-loading-line">正在加载…</div>
      </div>
      <div class="pw-tbl-foot">
        <span>第 {{ upstreamFrom }}–{{ upstreamTo }} 条 / 共 {{ formatCount(upstreamTotal) }} 位</span>
        <Pagination :page="upstreamPage" :total="upstreamTotal" :page-size="pageSize" @change="loadUpstream" />
      </div>
    </template>

    <Modal :open="modalOpen" :title="editing ? '编辑作者' : '添加作者'" wide @close="modalOpen = false">
      <div v-if="formError" class="pw-notice error pw-form-error">{{ formError }}</div>
      <div class="pw-form-grid">
        <label class="pw-field">
          <span>姓名</span>
          <input v-model="form.name" class="pw-inp" />
        </label>
        <label class="pw-field">
          <span>学科</span>
          <select v-model="form.field" class="pw-inp">
            <option value="finance">金融</option>
            <option value="economics">经济</option>
            <option value="accounting">会计</option>
            <option value="management">管理</option>
            <option value="multiple">多学科</option>
            <option value="local">本地</option>
          </select>
        </label>
        <label class="pw-field span-2">
          <span>主页</span>
          <input v-model="form.homepage_url" class="pw-inp" placeholder="https://" />
        </label>
        <label class="pw-field span-2">
          <span>备用 URL（逗号分隔）</span>
          <input v-model="form.alternatesText" class="pw-inp" />
        </label>
        <label class="pw-field span-2">
          <span>身份证据页</span>
          <input v-model="form.identity_evidence_url" class="pw-inp" placeholder="https://" />
        </label>
        <label class="pw-field span-2">
          <span>姓名别名（逗号分隔）</span>
          <input v-model="form.aliasesText" class="pw-inp" />
        </label>
        <label class="pw-field span-2">
          <span>备注</span>
          <textarea v-model="form.notes" class="pw-inp" rows="2" />
        </label>
        <label class="pw-check-control span-2" style="grid-column: span 2">
          <input v-model="form.active" type="checkbox" />
          启用本地扫描
        </label>
      </div>
      <template #footer>
        <button type="button" class="pw-btn" @click="modalOpen = false">取消</button>
        <button type="button" class="pw-btn primary" @click="saveAuthor">保存</button>
      </template>
    </Modal>
  </section>
</template>
