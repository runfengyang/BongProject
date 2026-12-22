<script setup>
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { useProjectStore } from '../../stores/project-store'

const props = defineProps({
  open: { type: Boolean, default: false },
  projectId: { type: Number, default: 0 }
})
const emit = defineEmits(['close', 'imported'])

const api = window.electronAPI?.codexImport || null
const projectStore = useProjectStore()

const loading = ref(false)
const scanned = ref(null)
const error = ref('')
const query = ref('')
const filter = ref('all')
const activeId = ref('')
const selectedIds = ref([])
const collapsedGroups = reactive({})
const preview = reactive({ loading: false, error: '', messages: [], total: 0, truncated: false, threadId: '' })
const previewCache = new Map()
const importing = ref(false)
const importProgress = ref(null)
const importError = ref('')
const importResult = ref(null)
let offProgress = null

const threads = computed(() => scanned.value?.threads || [])
const projectName = id => (projectStore.projects || []).find(item => item.id === Number(id))?.name || ''
const currentProjectName = computed(() => projectName(props.projectId) || '当前项目')
const filtered = computed(() => {
  const needle = query.value.trim().toLowerCase()
  return threads.value.filter(thread => {
    if (filter.value === 'todo' && thread.imported) return false
    if (filter.value === 'done' && !thread.imported) return false
    if (!needle) return true
    return String(thread.title || '').toLowerCase().includes(needle)
      || String(thread.cwd || '').toLowerCase().includes(needle)
      || String(thread.id).toLowerCase().includes(needle)
      || String(thread.model || '').toLowerCase().includes(needle)
      || String(thread.codexProjectName || '').toLowerCase().includes(needle)
  })
})
// 按 Codex 自己的项目归类（项目顺序沿用 Codex 的 project-order），没有归类的线程放到最后的「未归类」。
const groups = computed(() => {
  const byKey = new Map()
  for (const thread of filtered.value) {
    const key = thread.codexProjectId || '__none__'
    const list = byKey.get(key)
    if (list) list.push(thread)
    else byKey.set(key, [thread])
  }
  const out = []
  const emitted = new Set()
  for (const project of scanned.value?.codexProjects || []) {
    const list = byKey.get(project.id)
    if (!list?.length) continue
    emitted.add(project.id)
    out.push({ id: project.id, name: project.name, roots: project.rootPaths || [], threads: list, isProject: true })
  }
  for (const [key, list] of byKey) {
    if (key === '__none__' || emitted.has(key) || !list.length) continue
    out.push({ id: key, name: list[0].codexProjectName || '未命名项目', roots: [], threads: list, isProject: true })
  }
  const rest = byKey.get('__none__')
  if (rest?.length) out.push({ id: '__none__', name: '未归类', roots: [], threads: rest, isProject: false })
  return out
})
const activeThread = computed(() => threads.value.find(thread => thread.id === activeId.value) || null)
const selectableThreads = computed(() => filtered.value.filter(thread => !thread.imported))
const importedCount = computed(() => threads.value.filter(thread => thread.imported).length)
const todoCount = computed(() => threads.value.length - importedCount.value)
const selectedCount = computed(() => selectedIds.value.length)
const canImport = computed(() => !importing.value && selectedCount.value > 0 && props.projectId > 0)

function dateText(value) {
  const ms = Number(value) || 0
  if (!ms) return ''
  const date = new Date(ms)
  const now = new Date()
  const pad = n => String(n).padStart(2, '0')
  const sameYear = date.getFullYear() === now.getFullYear()
  const day = `${sameYear ? '' : `${date.getFullYear()}/`}${pad(date.getMonth() + 1)}/${pad(date.getDate())}`
  return `${day} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function shortPath(value) {
  const text = String(value || '').replace(/\/+$/, '')
  if (!text) return '未记录工作目录'
  const parts = text.split('/').filter(Boolean)
  if (parts.length <= 2) return text
  return `…/${parts.slice(-2).join('/')}`
}

async function load(force = false) {
  if (!api) { error.value = '当前环境无法读取 Codex 数据'; return }
  loading.value = true
  error.value = ''
  try {
    if (!projectStore.projects.length) await projectStore.load().catch(() => {})
    const result = await api.scan(force)
    scanned.value = result
    if (result?.error && !(result.threads || []).length) error.value = result.error
    const validSelection = selectedIds.value.filter(id => {
      const thread = (result?.threads || []).find(item => item.id === id)
      return thread && !thread.imported
    })
    selectedIds.value = validSelection
    if (activeId.value && !(result?.threads || []).some(item => item.id === activeId.value)) activeId.value = ''
  } catch (failure) {
    error.value = String(failure?.message || failure)
  } finally {
    loading.value = false
  }
}

function toggleSelect(thread) {
  if (!thread || thread.imported || importing.value) return
  const index = selectedIds.value.indexOf(thread.id)
  if (index >= 0) selectedIds.value.splice(index, 1)
  else selectedIds.value.push(thread.id)
}

function selectAllFiltered() {
  const ids = selectableThreads.value.map(thread => thread.id)
  const next = new Set(selectedIds.value)
  const allSelected = ids.length > 0 && ids.every(id => next.has(id))
  for (const id of ids) { if (allSelected) next.delete(id); else next.add(id) }
  selectedIds.value = [...next]
}

function groupSelectable(group) {
  return (group?.threads || []).filter(thread => !thread.imported)
}

function groupState(group) {
  const ids = groupSelectable(group)
  if (!ids.length) return { available: 0, checked: false, partial: false }
  const picked = ids.filter(thread => selectedIds.value.includes(thread.id)).length
  return { available: ids.length, checked: picked === ids.length, partial: picked > 0 && picked < ids.length }
}

function toggleGroupSelect(group) {
  if (importing.value) return
  const ids = groupSelectable(group).map(thread => thread.id)
  if (!ids.length) return
  const next = new Set(selectedIds.value)
  const allSelected = ids.every(id => next.has(id))
  for (const id of ids) { if (allSelected) next.delete(id); else next.add(id) }
  selectedIds.value = [...next]
}

function toggleGroup(groupId) {
  collapsedGroups[groupId] = !collapsedGroups[groupId]
}

function clearSelection() {
  selectedIds.value = []
}

async function selectThread(thread) {
  if (!thread) return
  activeId.value = thread.id
  await loadPreview(thread.id)
}

async function loadPreview(threadId) {
  if (!threadId || !api) return
  if (previewCache.has(threadId)) {
    Object.assign(preview, { ...previewCache.get(threadId), threadId, loading: false, error: '' })
    return
  }
  preview.loading = true
  preview.error = ''
  preview.messages = []
  preview.total = 0
  preview.truncated = false
  preview.threadId = threadId
  try {
    const result = await api.preview(threadId)
    if (preview.threadId !== threadId) return
    if (!result?.ok) { preview.error = result?.error || '读取对话失败'; return }
    const data = {
      messages: result.messages || [],
      total: Number(result.total) || 0,
      truncated: Boolean(result.truncated)
    }
    previewCache.set(threadId, data)
    Object.assign(preview, { ...data, loading: false, error: '' })
  } catch (failure) {
    if (preview.threadId === threadId) preview.error = String(failure?.message || failure)
  } finally {
    if (preview.threadId === threadId) preview.loading = false
  }
}

async function runImport() {
  if (!api || importing.value || !selectedCount.value || props.projectId <= 0) return
  const ids = selectedIds.value.slice()
  importing.value = true
  importError.value = ''
  importResult.value = null
  importProgress.value = { phase: 'start', index: 0, total: ids.length, title: '' }
  try {
    const result = await api.run({ ids, projectId: props.projectId })
    importResult.value = result
    const failed = (result?.results || []).filter(item => item.status === 'failed')
    if (failed.length) {
      importError.value = `${failed.length} 个对话导入失败：${failed[0].error || '未知错误'}`
    }
    selectedIds.value = []
    await load(true)
    // 全部失败时保留选中以便重试
    if (failed.length === ids.length) selectedIds.value = ids
    emit('imported', result)
  } catch (failure) {
    importError.value = String(failure?.message || failure)
  } finally {
    importing.value = false
    importProgress.value = null
  }
}

function close() {
  if (importing.value) return
  emit('close')
}

function onProgress(payload) {
  if (!payload) return
  if (payload.phase === 'done') {
    importProgress.value = { ...(importProgress.value || {}), title: payload.title || '', index: payload.index || 0, total: payload.total || 0, lastStatus: payload.status }
  } else {
    importProgress.value = { ...(importProgress.value || {}), phase: payload.phase || 'start', index: payload.index || 0, total: payload.total || 0, title: payload.title || '' }
  }
}

function onKeydown(event) {
  if (event.key === 'Escape' && props.open) {
    event.preventDefault()
    close()
  }
}

watch(() => props.open, open => {
  if (open) {
    error.value = ''
    importError.value = ''
    importResult.value = null
    previewCache.clear()
    for (const key of Object.keys(collapsedGroups)) delete collapsedGroups[key]
    if (!offProgress && api?.onProgress) offProgress = api.onProgress(onProgress)
    document.addEventListener('keydown', onKeydown)
    load(true).then(() => {
      if (!activeId.value && groups.value.length) selectThread(groups.value[0].threads[0])
    })
  } else {
    document.removeEventListener('keydown', onKeydown)
    if (offProgress) { offProgress(); offProgress = null }
  }
})

onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKeydown)
  if (offProgress) { offProgress(); offProgress = null }
})
</script>

<template>
  <div v-if="open" class="bp-codex-overlay" @click.self="close">
    <section class="bp-codex" role="dialog" aria-modal="true" aria-label="从 Codex 导入对话">
      <header class="bp-codex-head">
        <div class="bp-codex-head-main">
          <h2>从 Codex 导入对话</h2>
          <p class="bp-codex-sub">按 Codex 项目归类列出本机对话（{{ scanned?.codexHome || '~/.codex' }}），所选对话会直接导入到当前项目「{{ currentProjectName }}」。</p>
        </div>
        <button type="button" class="bp-codex-close" aria-label="关闭" :disabled="importing" @click="close">×</button>
      </header>

      <div class="bp-codex-body">
        <aside class="bp-codex-side">
          <div class="bp-codex-side-top">
            <div class="bp-codex-search">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="11" cy="11" r="6"/><path d="m16 16 4 4"/></svg>
              <input v-model="query" type="search" placeholder="搜索标题、项目、目录、ID…" aria-label="搜索 Codex 对话" autocomplete="off">
            </div>
            <div class="bp-codex-filters" role="tablist" aria-label="筛选">
              <button type="button" role="tab" :aria-selected="filter === 'all'" :class="{ active: filter === 'all' }" @click="filter = 'all'">全部 <i>{{ threads.length }}</i></button>
              <button type="button" role="tab" :aria-selected="filter === 'todo'" :class="{ active: filter === 'todo' }" @click="filter = 'todo'">未导入 <i>{{ todoCount }}</i></button>
              <button type="button" role="tab" :aria-selected="filter === 'done'" :class="{ active: filter === 'done' }" @click="filter = 'done'">已导入 <i>{{ importedCount }}</i></button>
            </div>
          </div>

          <div class="bp-codex-list-head">
            <button type="button" class="bp-codex-checkall" :disabled="!selectableThreads.length || importing" @click="selectAllFiltered">
              <span class="bp-codex-box" :class="{ checked: selectableThreads.length > 0 && selectableThreads.every(item => selectedIds.includes(item.id)), partial: selectableThreads.some(item => selectedIds.includes(item.id)) && !selectableThreads.every(item => selectedIds.includes(item.id)) }" aria-hidden="true"></span>
              全选当前列表
            </button>
            <span v-if="selectedCount" class="bp-codex-selcount">已选 {{ selectedCount }} 个 <button type="button" @click="clearSelection">清空</button></span>
          </div>

          <div class="bp-codex-list" :class="{ loading }">
            <p v-if="loading && !threads.length" class="bp-codex-empty">正在读取 Codex 对话…</p>
            <p v-else-if="error" class="bp-codex-error bp-codex-empty" role="alert">{{ error }}</p>
            <p v-else-if="!groups.length" class="bp-codex-empty">{{ query ? '没有匹配的对话' : (filter === 'done' ? '还没有导入过 Codex 对话' : '没有可导入的对话') }}</p>
            <section v-for="group in groups" :key="group.id" class="bp-codex-group">
              <div class="bp-codex-group-head">
                <button type="button" class="bp-codex-group-toggle" :aria-expanded="!collapsedGroups[group.id]" :title="group.roots.length ? group.roots.join('\n') : group.name" @click="toggleGroup(group.id)">
                  <svg class="bp-codex-group-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path :d="collapsedGroups[group.id] ? 'm9 6 6 6-6 6' : 'm6 9 6 6 6-6'"/></svg>
                  <svg v-if="group.isProject" class="bp-codex-group-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M1.6 3.9c0-.7.6-1.3 1.3-1.3h2.9l1.5 1.7h5.4c.7 0 1.3.6 1.3 1.3v6.1c0 .7-.6 1.3-1.3 1.3H2.9c-.7 0-1.3-.6-1.3-1.3Z"/></svg>
                  <svg v-else class="bp-codex-group-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 11.5a8 8 0 0 1-8 8H4l2.2-2.7A8 8 0 1 1 21 11.5Z"/></svg>
                  <span class="bp-codex-group-name">{{ group.name }}</span>
                  <span class="bp-codex-group-count">{{ group.threads.length }}</span>
                </button>
                <span
                  v-if="groupState(group).available"
                  class="bp-codex-box"
                  :class="{ checked: groupState(group).checked, partial: groupState(group).partial, disabled: importing }"
                  role="checkbox"
                  :aria-checked="groupState(group).checked"
                  :title="groupState(group).checked ? '取消选择该项目' : '选择该项目的全部未导入对话'"
                  @click.stop="toggleGroupSelect(group)"
                ></span>
              </div>
              <div v-if="!collapsedGroups[group.id]" class="bp-codex-group-body">
                <button
                  v-for="thread in group.threads"
                  :key="thread.id"
                  type="button"
                  class="bp-codex-row"
                  :class="{ active: thread.id === activeId, imported: thread.imported, checked: selectedIds.includes(thread.id) }"
                  @click="selectThread(thread)"
                >
                  <span
                    class="bp-codex-box"
                    :class="{ checked: selectedIds.includes(thread.id), disabled: thread.imported || importing }"
                    role="checkbox"
                    :aria-checked="selectedIds.includes(thread.id)"
                    :aria-disabled="thread.imported || importing"
                    :title="thread.imported ? '已导入' : (selectedIds.includes(thread.id) ? '取消选择' : '选择导入')"
                    @click.stop="toggleSelect(thread)"
                  ></span>
                  <span class="bp-codex-row-main">
                    <span class="bp-codex-row-title">
                      <span class="bp-codex-row-name" :title="thread.title">{{ thread.title }}</span>
                      <span v-if="thread.imported" class="bp-codex-badge is-done">已导入</span>
                      <span v-if="thread.archived" class="bp-codex-badge">已归档</span>
                    </span>
                    <span class="bp-codex-row-meta">
                      <span class="bp-codex-row-path" :title="thread.cwd">{{ shortPath(thread.cwd) }}</span>
                      <span class="bp-codex-dot">·</span>
                      <span>{{ dateText(thread.updatedAt) }}</span>
                    </span>
                  </span>
                </button>
              </div>
            </section>
          </div>
        </aside>

        <main class="bp-codex-detail">
          <template v-if="activeThread">
            <header class="bp-codex-detail-head">
              <div class="bp-codex-detail-title">
                <h3 :title="activeThread.title">{{ activeThread.title }}</h3>
                <div class="bp-codex-detail-badges">
                  <span v-if="activeThread.imported" class="bp-codex-badge is-done">已导入</span>
                  <span v-if="activeThread.archived" class="bp-codex-badge">已归档</span>
                  <span class="bp-codex-badge">{{ activeThread.source || 'Codex' }}</span>
                  <span v-if="activeThread.model" class="bp-codex-badge">{{ activeThread.model }}</span>
                </div>
              </div>
              <button
                v-if="!activeThread.imported"
                type="button"
                class="bp-codex-pick"
                :class="{ active: selectedIds.includes(activeThread.id) }"
                :disabled="importing"
                @click="toggleSelect(activeThread)"
              >{{ selectedIds.includes(activeThread.id) ? '已选择' : '选择导入' }}</button>
            </header>
            <dl class="bp-codex-facts">
              <div><dt>Codex 项目</dt><dd>{{ activeThread.codexProjectName || '未归类' }}</dd></div>
              <div><dt>工作目录</dt><dd :title="activeThread.cwd">{{ activeThread.cwd || '未记录' }}</dd></div>
              <div><dt>对话 ID</dt><dd class="mono" :title="activeThread.id">{{ activeThread.id }}</dd></div>
              <div><dt>时间</dt><dd>{{ dateText(activeThread.createdAt) }} → {{ dateText(activeThread.updatedAt) }}</dd></div>
              <div><dt>规模</dt><dd>{{ activeThread.turns || '—' }} 轮 · {{ activeThread.items || '—' }} 条记录</dd></div>
              <div><dt>导入到</dt><dd>{{ currentProjectName }}</dd></div>
            </dl>
            <div class="bp-codex-preview">
              <div class="bp-codex-preview-head">
                <span>对话内容</span>
                <small v-if="preview.total">{{ preview.messages.length }} / {{ preview.total }} 条文本消息{{ preview.truncated ? '（仅显示最近部分）' : '' }}</small>
              </div>
              <div class="bp-codex-preview-body">
                <p v-if="preview.loading" class="bp-codex-empty">正在读取对话…</p>
                <p v-else-if="preview.error" class="bp-codex-error" role="alert">{{ preview.error }}</p>
                <p v-else-if="!preview.messages.length" class="bp-codex-empty">这条对话没有可预览的文本消息</p>
                <article v-for="(message, index) in preview.messages" :key="index" class="bp-codex-msg" :class="message.role">
                  <header>
                    <strong>{{ message.role === 'user' ? '用户' : 'Codex' }}</strong>
                    <time v-if="message.time">{{ dateText(message.time) }}</time>
                  </header>
                  <pre>{{ message.text }}</pre>
                </article>
              </div>
            </div>
          </template>
          <div v-else class="bp-codex-detail-empty">
            <p>从左侧选择一条 Codex 对话查看内容</p>
            <p class="bp-codex-sub">对话框按 Codex 项目归类；可以勾选多条一起导入，或逐条预览后再选择。</p>
          </div>
        </main>
      </div>

      <footer class="bp-codex-foot">
        <div class="bp-codex-target">
          <span>导入到</span>
          <strong :title="currentProjectName">{{ currentProjectName }}</strong>
        </div>
        <div class="bp-codex-foot-status">
          <span v-if="importing && importProgress" class="bp-codex-progress">{{ importProgress.phase === 'done' ? `完成 ${importProgress.index}/${importProgress.total}` : `正在导入 ${importProgress.index || 1}/${importProgress.total || selectedCount}` }} · {{ importProgress.title }}</span>
          <span v-else-if="importError" class="bp-codex-error" role="alert">{{ importError }}</span>
          <span v-else-if="importResult" class="bp-codex-ok">导入完成：新增 {{ importResult.imported }} 个，已存在 {{ importResult.existing }} 个{{ importResult.failed ? `，失败 ${importResult.failed} 个` : '' }}</span>
          <span v-else-if="props.projectId <= 0" class="bp-codex-error" role="alert">当前不在具体项目内，无法导入</span>
          <span v-else class="bp-codex-foot-hint">所选对话将导入到当前项目「{{ currentProjectName }}」</span>
        </div>
        <div class="bp-codex-foot-actions">
          <button type="button" class="bm-btn bm-btn-ghost" :disabled="importing" @click="close">关闭</button>
          <button type="button" class="bm-btn bm-btn-primary bp-codex-import" :disabled="!canImport" @click="runImport">{{ importing ? '导入中…' : (selectedCount ? `导入所选（${selectedCount}）` : '导入所选') }}</button>
        </div>
      </footer>
    </section>
  </div>
</template>

<style scoped>
.bp-codex-overlay { position: fixed; inset: 0; z-index: 220; display: grid; place-items: center; padding: 20px; background: rgb(20 19 16 / .32); backdrop-filter: blur(3px); }
.bp-codex { display: flex; flex-direction: column; width: min(1040px, 95vw); height: min(700px, 88vh); overflow: hidden; border: 1px solid var(--bm-border-default); border-radius: 14px; background: var(--bm-bg-card); box-shadow: 0 24px 70px rgb(28 25 20 / .24); }
.bp-codex-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 14px; padding: 14px 16px 10px; border-bottom: 1px solid var(--bm-border-subtle); }
.bp-codex-head-main { min-width: 0; }
.bp-codex-head h2 { margin: 0; color: var(--bm-text-primary); font: 650 15px/1.25 var(--bm-font-display); letter-spacing: -.01em; }
.bp-codex-sub { margin: 3px 0 0; color: var(--bm-text-muted); font-size: 11px; line-height: 1.45; }
.bp-codex-close { display: grid; place-items: center; width: 26px; height: 26px; flex: none; border: 1px solid var(--bm-border-subtle); border-radius: 50%; background: transparent; color: var(--bm-text-secondary); font-size: 16px; line-height: 1; }
.bp-codex-close:hover:not(:disabled) { background: var(--bm-bg-hover); color: var(--bm-text-primary); }

.bp-codex-body { display: flex; min-height: 0; flex: 1; }
.bp-codex-side { display: flex; width: 372px; flex: none; min-height: 0; flex-direction: column; border-right: 1px solid var(--bm-border-subtle); background: var(--bm-bg-sidebar); }
.bp-codex-side-top { display: flex; flex-direction: column; gap: 7px; padding: 10px 10px 8px; border-bottom: 1px solid var(--bm-border-subtle); }
.bp-codex-search { display: flex; align-items: center; gap: 6px; height: 30px; padding: 0 9px; border: 1px solid var(--bm-border-default); border-radius: 8px; background: var(--bm-bg-card); color: var(--bm-text-muted); }
.bp-codex-search:focus-within { border-color: color-mix(in srgb, var(--bm-text-primary) 26%, transparent); box-shadow: 0 0 0 3px rgb(13 13 13 / .05); }
.bp-codex-search svg { width: 13px; height: 13px; flex: none; }
.bp-codex-search input { min-width: 0; flex: 1; height: 100%; border: 0; outline: none; background: transparent; color: var(--bm-text-primary); font-size: 12.5px; }
.bp-codex-search input::placeholder { color: var(--bm-text-muted); }
.bp-codex-filters { display: flex; gap: 4px; }
.bp-codex-filters button { height: 24px; padding: 0 9px; border: 0; border-radius: 6px; background: transparent; color: var(--bm-text-secondary); font-size: 11.5px; }
.bp-codex-filters button i { margin-left: 3px; color: var(--bm-text-muted); font-style: normal; font-size: 10.5px; }
.bp-codex-filters button:hover { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.bp-codex-filters button.active { background: var(--bm-bg-card); color: var(--bm-text-primary); font-weight: 650; box-shadow: 0 1px 2px rgb(23 24 26 / .08); }
.bp-codex-error { margin: 0; color: #b91c1c; font-size: 11px; line-height: 1.45; }
.bp-codex-ok { color: var(--bm-accent-teal, #057e5a); font-size: 11.5px; }

.bp-codex-list-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 10px; border-bottom: 1px solid var(--bm-border-subtle); color: var(--bm-text-secondary); font-size: 11px; }
.bp-codex-checkall { display: inline-flex; align-items: center; gap: 6px; padding: 0; border: 0; background: transparent; color: var(--bm-text-secondary); font-size: 11px; }
.bp-codex-checkall:hover:not(:disabled) { color: var(--bm-text-primary); }
.bp-codex-checkall:disabled { opacity: .55; }
.bp-codex-selcount { display: inline-flex; align-items: center; gap: 5px; color: var(--bm-text-primary); font-weight: 550; }
.bp-codex-selcount button { border: 0; background: transparent; color: var(--bm-text-muted); font-size: 10.5px; text-decoration: underline; text-underline-offset: 2px; }
.bp-codex-selcount button:hover { color: var(--bm-text-primary); }

.bp-codex-list { display: flex; min-height: 0; flex: 1; flex-direction: column; gap: 3px; overflow: auto; padding: 5px 6px 8px; }
.bp-codex-list.loading { opacity: .7; }
.bp-codex-group { display: flex; flex-direction: column; gap: 1px; }
.bp-codex-group-head { display: flex; align-items: center; gap: 6px; padding: 2px 2px 2px 0; }
.bp-codex-group-toggle { display: flex; align-items: center; gap: 5px; min-width: 0; flex: 1; height: 27px; padding: 0 5px; border: 0; border-radius: 6px; background: transparent; color: var(--bm-text-primary); text-align: left; }
.bp-codex-group-toggle:hover { background: color-mix(in srgb, var(--bm-bg-card) 65%, transparent); }
.bp-codex-group-chevron { width: 11px; height: 11px; flex: none; color: var(--bm-text-muted); }
.bp-codex-group-icon { width: 14px; height: 14px; flex: none; color: var(--bm-text-secondary); }
.bp-codex-group-icon path { fill: color-mix(in srgb, var(--bm-text-secondary) 18%, transparent); }
.bp-codex-group-name { min-width: 0; overflow: hidden; font-size: 12px; font-weight: 650; line-height: 1.3; text-overflow: ellipsis; white-space: nowrap; }
.bp-codex-group-count { flex: none; padding: 0 5px; border-radius: 999px; background: var(--bm-bg-hover); color: var(--bm-text-muted); font-size: 10px; font-weight: 500; line-height: 16px; }
.bp-codex-group-body { display: flex; flex-direction: column; gap: 1px; margin-left: 11px; padding-left: 7px; border-left: 1px solid var(--bm-border-subtle); }

.bp-codex-row { display: flex; align-items: flex-start; gap: 8px; width: 100%; padding: 6px 8px; border: 1px solid transparent; border-radius: 8px; background: transparent; text-align: left; }
.bp-codex-row:hover { background: color-mix(in srgb, var(--bm-bg-card) 70%, transparent); }
.bp-codex-row.active { border-color: color-mix(in srgb, var(--bm-text-primary) 12%, transparent); background: var(--bm-bg-card); box-shadow: 0 1px 2px rgb(23 24 26 / .05); }
.bp-codex-row.imported { opacity: .82; }
.bp-codex-row-main { display: flex; min-width: 0; flex: 1; flex-direction: column; gap: 3px; }
.bp-codex-row-title { display: flex; align-items: center; gap: 5px; min-width: 0; }
.bp-codex-row-name { min-width: 0; overflow: hidden; color: var(--bm-text-primary); font-size: 12.5px; font-weight: 550; line-height: 1.35; text-overflow: ellipsis; white-space: nowrap; }
.bp-codex-row-meta { display: flex; align-items: center; gap: 4px; min-width: 0; overflow: hidden; color: var(--bm-text-muted); font-size: 10.5px; white-space: nowrap; }
.bp-codex-row-path { overflow: hidden; max-width: 170px; text-overflow: ellipsis; }
.bp-codex-dot { opacity: .6; }
.bp-codex-badge { display: inline-flex; align-items: center; height: 16px; flex: none; padding: 0 5px; border: 1px solid var(--bm-border-subtle); border-radius: 999px; color: var(--bm-text-muted); font-size: 9.5px; font-weight: 500; line-height: 1; white-space: nowrap; }
.bp-codex-badge.is-done { border-color: transparent; background: color-mix(in srgb, var(--bm-accent-teal, #057e5a) 14%, transparent); color: var(--bm-accent-teal, #057e5a); }

.bp-codex-box { position: relative; display: block; width: 14px; height: 14px; flex: none; margin-top: 2px; border: 1.5px solid color-mix(in srgb, var(--bm-text-primary) 28%, transparent); border-radius: 4px; background: var(--bm-bg-card); transition: background 120ms ease, border-color 120ms ease; }
.bp-codex-row .bp-codex-box, .bp-codex-group-head .bp-codex-box { cursor: pointer; }
.bp-codex-group-head .bp-codex-box { margin-top: 0; }
.bp-codex-box.checked { border-color: var(--bm-primary, var(--bm-text-primary)); background: var(--bm-primary, var(--bm-text-primary)); }
.bp-codex-box.checked::after { content: ''; position: absolute; left: 3.5px; top: 0.5px; width: 4px; height: 8px; border: solid var(--bm-bg-card); border-width: 0 1.6px 1.6px 0; transform: rotate(42deg); }
.bp-codex-box.partial { border-color: var(--bm-primary, var(--bm-text-primary)); }
.bp-codex-box.partial::after { content: ''; position: absolute; left: 2px; top: 5px; width: 8px; height: 2px; background: var(--bm-primary, var(--bm-text-primary)); }
.bp-codex-box.disabled { opacity: .55; cursor: not-allowed; }
.bp-codex-empty { margin: 0; padding: 18px 12px; color: var(--bm-text-muted); font-size: 12px; text-align: center; }

.bp-codex-detail { display: flex; min-width: 0; min-height: 0; flex: 1; flex-direction: column; background: var(--bm-bg-card); }
.bp-codex-detail-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; padding: 12px 16px 8px; }
.bp-codex-detail-title { min-width: 0; }
.bp-codex-detail-title h3 { margin: 0 0 5px; overflow: hidden; color: var(--bm-text-primary); font: 650 14px/1.35 var(--bm-font-display); text-overflow: ellipsis; white-space: nowrap; }
.bp-codex-detail-badges { display: flex; flex-wrap: wrap; gap: 4px; }
.bp-codex-pick { height: 26px; flex: none; padding: 0 11px; border: 1px solid var(--bm-border-default); border-radius: 7px; background: transparent; color: var(--bm-text-secondary); font-size: 11.5px; }
.bp-codex-pick:hover:not(:disabled) { color: var(--bm-text-primary); }
.bp-codex-pick.active { border-color: transparent; background: var(--bm-primary, var(--bm-text-primary)); color: #fff; }
.bp-codex-facts { display: grid; grid-template-columns: 1fr 1fr; gap: 5px 14px; margin: 0; padding: 0 16px 10px; border-bottom: 1px solid var(--bm-border-subtle); }
.bp-codex-facts div { display: flex; min-width: 0; gap: 6px; font-size: 11px; line-height: 1.45; }
.bp-codex-facts dt { flex: none; color: var(--bm-text-muted); }
.bp-codex-facts dd { min-width: 0; margin: 0; overflow: hidden; color: var(--bm-text-secondary); text-overflow: ellipsis; white-space: nowrap; }
.bp-codex-facts dd.mono { font-family: var(--bm-font-mono, ui-monospace, monospace); font-size: 10px; }
.bp-codex-preview { display: flex; min-height: 0; flex: 1; flex-direction: column; }
.bp-codex-preview-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; padding: 8px 16px 6px; color: var(--bm-text-secondary); font-size: 11.5px; font-weight: 600; }
.bp-codex-preview-head small { color: var(--bm-text-muted); font-size: 10.5px; font-weight: 400; }
.bp-codex-preview-body { display: flex; min-height: 0; flex: 1; flex-direction: column; gap: 8px; overflow: auto; padding: 0 16px 14px; }
.bp-codex-msg { padding: 8px 10px; border: 1px solid var(--bm-border-subtle); border-radius: 9px; background: var(--bm-bg-sidebar); }
.bp-codex-msg.user { background: color-mix(in srgb, var(--bm-accent-blue) 6%, var(--bm-bg-card)); }
.bp-codex-msg header { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; margin-bottom: 4px; color: var(--bm-text-muted); font-size: 10px; }
.bp-codex-msg header strong { color: var(--bm-text-secondary); font-size: 10.5px; }
.bp-codex-msg pre { margin: 0; overflow: visible; color: var(--bm-text-primary); font: 12px/1.55 var(--bm-font-ui); white-space: pre-wrap; word-break: break-word; }
.bp-codex-detail-empty { display: flex; flex: 1; flex-direction: column; align-items: center; justify-content: center; gap: 4px; padding: 20px; color: var(--bm-text-muted); font-size: 12.5px; text-align: center; }

.bp-codex-foot { display: flex; align-items: center; gap: 12px; padding: 9px 14px; border-top: 1px solid var(--bm-border-subtle); background: var(--bm-bg-card); }
.bp-codex-target { display: flex; align-items: center; gap: 6px; flex: none; max-width: 260px; color: var(--bm-text-secondary); font-size: 11.5px; }
.bp-codex-target strong { overflow: hidden; color: var(--bm-text-primary); font-weight: 650; text-overflow: ellipsis; white-space: nowrap; }
.bp-codex-foot-status { display: flex; min-width: 0; flex: 1; align-items: center; }
.bp-codex-foot-hint, .bp-codex-progress { overflow: hidden; color: var(--bm-text-muted); font-size: 11px; text-overflow: ellipsis; white-space: nowrap; }
.bp-codex-progress { color: var(--bm-text-primary); }
.bp-codex-foot-actions { display: flex; flex: none; align-items: center; gap: 6px; }
.bp-codex-foot-actions .bm-btn { height: 30px; padding: 0 13px; border-radius: 7px; font-size: 12px; }
.bp-codex-import:disabled { opacity: .5; }

@media (prefers-reduced-motion: reduce) { .bp-codex-box { transition: none; } }
@media (max-width: 760px) { .bp-codex-side { width: 300px; } .bp-codex-facts { grid-template-columns: 1fr; } }
</style>
