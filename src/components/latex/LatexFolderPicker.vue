<script setup>
import { computed, nextTick, ref } from 'vue'
import { parentAssetPath } from '../../utils/asset-browser.mjs'
import { sortRows } from '../../../electron/shared/asset-query.mjs'
import { dateTime } from '../../stores/project-store'

const props = defineProps({ projectId: { type: Number, required: true } })
const emit = defineEmits(['select'])

const LIMIT = 500
const picker = ref(null)
const pickerWrap = ref(null)
const sources = ref([])
const sourceId = ref(null)
const path = ref('')
const rows = ref([])
const loading = ref(false)
const error = ref('')
const search = ref('')
const selectedKey = ref('')
const sort = ref({ key: 'name', direction: 'asc' })
let request = 0
let openSerial = 0

const dirSources = computed(() => sources.value.filter(item => item.kind === 'directory'))
const currentSource = computed(() => sources.value.find(item => item.id === sourceId.value) || null)
const canGoUp = computed(() => sourceId.value !== null)
const breadcrumbs = computed(() => {
  const crumbs = [{ key: 'all', kind: 'all', name: '全部来源', current: !sourceId.value && !path.value }]
  if (!currentSource.value) return crumbs
  crumbs.push({ key: `source:${currentSource.value.id}`, kind: 'source', name: currentSource.value.name, current: !path.value })
  let cur = ''
  for (const seg of path.value.split('/').filter(Boolean)) {
    cur = cur ? `${cur}/${seg}` : seg
    crumbs.push({ key: `path:${cur}`, kind: 'path', path: cur, name: seg, current: cur === path.value })
  }
  return crumbs
})

const displayRows = computed(() => {
  const needle = search.value.trim().toLowerCase()
  const filtered = needle ? rows.value.filter(row => String(row.name || '').toLowerCase().includes(needle)) : rows.value
  return sortRows(filtered, { sortKeys: [sort.value], foldersFirst: true }).slice(0, LIMIT)
})
const selectedRow = computed(() => displayRows.value.find(row => row.key === selectedKey.value) || null)

function joinPath(base, rel) {
  const cleanBase = String(base || '').replace(/[\\/]+$/, '')
  const cleanRel = String(rel || '').replace(/^[\\/]+/, '')
  if (!cleanRel) return cleanBase || '/'
  return `${cleanBase}/${cleanRel}`
}
function rowAbsolute(row) {
  if (!row) return ''
  if (row.isSourceRoot && row.source) return String(row.source.path || '')
  const base = row.source?.path || currentSource.value?.path || ''
  return base ? joinPath(base, row.path || '') : ''
}
const targetAbsolute = computed(() => {
  if (selectedRow.value) return rowAbsolute(selectedRow.value)
  return currentSource.value ? joinPath(currentSource.value.path, path.value) : ''
})

function sortArrow(key) {
  if (sort.value.key !== key) return ''
  return sort.value.direction === 'asc' ? '↑' : '↓'
}
function sortBy(key) {
  sort.value = { key, direction: sort.value.key === key ? (sort.value.direction === 'asc' ? 'desc' : 'asc') : (key === 'name' ? 'asc' : 'desc') }
  void load()
}
function cell(row, key) {
  if (key === 'kind') return '文件夹'
  if (key === 'modified') return row.modified_at ? dateTime(row.modified_at) : '—'
  return '—'
}

async function load() {
  const mine = ++request
  error.value = ''
  loading.value = true
  try {
    if (!sourceId.value) {
      const list = dirSources.value.map(source => ({ key: `s:${source.id}`, type: 'folder', name: source.name, path: '', modified_at: 0, source, isSourceRoot: true }))
      if (mine !== request) return
      rows.value = list
      selectedKey.value = ''
      return
    }
    const source = currentSource.value
    const data = await window.electronAPI.getDirectory(props.projectId, sourceId.value, path.value, {
      foldersFirst: true,
      limit: LIMIT
    })
    if (mine !== request) return
    if (data.exists === false && path.value) {
      path.value = parentAssetPath(path.value)
      return load()
    }
    rows.value = (data.rows || [])
      .filter(row => row.type === 'folder')
      .map(row => ({ ...row, source, key: row.key || `f:${row.path}` }))
    selectedKey.value = ''
  } catch (failure) {
    if (mine !== request) return
    rows.value = []
    error.value = String(failure?.message || failure || '').replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
  } finally {
    if (mine === request) loading.value = false
  }
}

function showAll() {
  sourceId.value = null
  path.value = ''
  void load()
}
function openSource(source) {
  if (!source) return
  sourceId.value = source.id
  path.value = ''
  search.value = ''
  void load()
}
function enterPath(next) {
  path.value = next || ''
  search.value = ''
  void load()
}
function goUp() {
  if (!canGoUp.value) return
  search.value = ''
  if (path.value) path.value = parentAssetPath(path.value)
  else sourceId.value = null
  void load()
}
function goCrumb(crumb) {
  if (!crumb || crumb.current) return
  if (crumb.kind === 'all') return showAll()
  search.value = ''
  if (crumb.kind === 'source') path.value = ''
  else path.value = crumb.path || ''
  void load()
}
function enterRow(row) {
  if (!row || row.type !== 'folder') return
  if (row.isSourceRoot && row.source) return openSource(row.source)
  if (!row.source) return
  sourceId.value = row.source.id
  enterPath(row.path)
}
function confirmOpen(row) {
  const abs = row ? rowAbsolute(row) : targetAbsolute.value
  if (!abs) return
  emit('select', { root: abs })
  picker.value?.close()
}
function moveSelection(step) {
  const list = displayRows.value
  if (!list.length) return
  const index = list.findIndex(row => row.key === selectedKey.value)
  const next = step > 0 ? Math.min(list.length - 1, index + 1) : Math.max(0, index < 0 ? 0 : index - 1)
  selectedKey.value = list[next].key
  nextTick(() => pickerWrap.value?.querySelector('tr.selected')?.scrollIntoView({ block: 'nearest' }))
}
function keydown(event) {
  const target = event.target
  const inField = Boolean(target?.closest?.('input'))
  if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && !inField) {
    event.preventDefault()
    moveSelection(event.key === 'ArrowDown' ? 1 : -1)
  } else if (event.key === 'Enter' && !inField && targetAbsolute.value) {
    event.preventDefault()
    confirmOpen()
  }
}

async function open() {
  const serial = ++openSerial
  error.value = ''
  search.value = ''
  selectedKey.value = ''
  rows.value = []
  sort.value = { key: 'name', direction: 'asc' }
  picker.value?.showModal()
  loading.value = true
  try {
    const workspace = await window.electronAPI.getWorkspace(props.projectId)
    if (serial !== openSerial || !picker.value?.open) return
    sources.value = workspace?.sources || []
    const defaultSource = dirSources.value[0] || null
    sourceId.value = defaultSource ? defaultSource.id : null
    path.value = ''
    await load()
  } catch (failure) {
    if (serial !== openSerial) return
    error.value = String(failure?.message || failure || '')
    loading.value = false
  }
}
function close() {
  openSerial += 1
  request += 1
  picker.value?.close()
}

defineExpose({ open })
</script>

<template>
  <dialog ref="picker" class="bm-modal bp-dialog wb-picker bp-latex-picker" aria-labelledby="bp-latex-picker-title" @keydown="keydown">
    <header class="bm-modal-header wb-picker-head">
      <h2 id="bp-latex-picker-title">选择 LaTeX 文件夹</h2>
      <button type="button" class="bm-modal-close" aria-label="关闭" @click="close">×</button>
    </header>
    <div class="wb-picker-finder bp-asset-finder">
      <section class="bp-finder" aria-label="项目文件夹选择">
        <aside class="bp-finder-sidebar" aria-label="项目来源">
          <section class="bp-finder-side-section">
            <div class="bp-finder-side-head"><h2 class="bp-finder-side-title">项目来源</h2></div>
            <button type="button" class="bp-finder-source" :class="{ active: sourceId === null }" :aria-pressed="sourceId === null" @click="showAll">
              <span class="bp-finder-folder-icon is-root" aria-hidden="true"><svg viewBox="0 0 16 16"><rect x="2.4" y="2.4" width="4.7" height="4.7" rx="1.2"/><rect x="8.9" y="2.4" width="4.7" height="4.7" rx="1.2" opacity=".55"/><rect x="2.4" y="8.9" width="4.7" height="4.7" rx="1.2" opacity=".55"/><rect x="8.9" y="8.9" width="4.7" height="4.7" rx="1.2"/></svg></span>
              <span>全部来源</span>
            </button>
            <button v-for="source in dirSources" :key="source.id" type="button" class="bp-finder-source" :class="{ active: sourceId === source.id }" :aria-pressed="sourceId === source.id" :title="source.path" @click="openSource(source)">
              <span class="bp-finder-folder-icon" aria-hidden="true"><svg viewBox="0 0 16 16"><path d="M1.6 3.9c0-.7.6-1.3 1.3-1.3h2.9l1.5 1.7h5.4c.7 0 1.3.6 1.3 1.3v6.1c0 .7-.6 1.3-1.3 1.3H2.9c-.7 0-1.3-.6-1.3-1.3Z"/></svg></span>
              <span>{{ source.name }}</span>
              <span class="bp-dot" :class="source.state === 'partial' ? 'available' : source.state"></span>
            </button>
            <p v-if="!dirSources.length && !loading" class="bp-finder-side-empty">这个项目还没有挂载目录来源。</p>
          </section>
        </aside>
        <div class="bp-finder-content">
          <header class="bp-finder-toolbar">
            <div class="bp-finder-nav">
              <button type="button" class="bp-finder-tool" title="返回上一级" aria-label="返回上一级" :disabled="!canGoUp" @click="goUp"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="m5 14.5 7-7 7 7"/></svg></button>
            </div>
            <div class="bp-finder-breadcrumb" aria-label="当前位置">
              <template v-for="(crumb, index) in breadcrumbs" :key="crumb.key">
                <span v-if="index" aria-hidden="true">›</span>
                <button v-if="!crumb.current" type="button" :title="`回到 ${crumb.name}`" @click="goCrumb(crumb)">{{ crumb.name }}</button>
                <button v-else type="button" aria-current="location" class="wb-picker-crumb-current">{{ crumb.name }}</button>
              </template>
            </div>
            <label class="bp-finder-search wb-picker-search">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 4 4"/></svg>
              <input v-model="search" type="search" placeholder="筛选当前目录下的文件夹…" aria-label="筛选文件夹">
              <button v-if="search" type="button" title="清除筛选" aria-label="清除筛选" @click="search = ''">×</button>
            </label>
          </header>
          <div class="bp-finder-main">
            <section class="bp-finder-list" aria-label="文件夹列表">
              <div class="bp-finder-list-body">
                <div ref="pickerWrap" class="bp-finder-table-wrap wb-picker-table-wrap" tabindex="0">
                  <table v-if="displayRows.length" class="bp-finder-table">
                    <colgroup><col><col style="width: 76px"><col style="width: 132px"></colgroup>
                    <thead>
                      <tr>
                        <th scope="col" class="bp-col-name" :class="{ sorted: sort.key === 'name' }"><button type="button" class="bp-finder-sort" @click="sortBy('name')">名称 <span aria-hidden="true">{{ sortArrow('name') }}</span></button></th>
                        <th scope="col" class="bp-col-kind" :class="{ sorted: sort.key === 'kind' }"><button type="button" class="bp-finder-sort" @click="sortBy('kind')">种类 <span aria-hidden="true">{{ sortArrow('kind') }}</span></button></th>
                        <th scope="col" class="bp-col-time" :class="{ sorted: sort.key === 'modified' }"><button type="button" class="bp-finder-sort" @click="sortBy('modified')">修改时间 <span aria-hidden="true">{{ sortArrow('modified') }}</span></button></th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr v-for="row in displayRows" :key="row.key" :class="{ selected: selectedKey === row.key }" @click="selectedKey = row.key" @dblclick="enterRow(row)">
                        <td class="bp-col-name">
                          <span class="bp-finder-name" :title="rowAbsolute(row)" @click="selectedKey = row.key" @dblclick="enterRow(row)">
                            <span class="bp-finder-folder-icon" aria-hidden="true"><svg viewBox="0 0 16 16"><path d="M1.6 3.9c0-.7.6-1.3 1.3-1.3h2.9l1.5 1.7h5.4c.7 0 1.3.6 1.3 1.3v6.1c0 .7-.6 1.3-1.3 1.3H2.9c-.7 0-1.3-.6-1.3-1.3Z"/></svg></span>
                            <span>{{ row.name }}</span>
                          </span>
                        </td>
                        <td class="bp-col-kind">{{ cell(row, 'kind') }}</td>
                        <td class="bp-col-time bp-mono">{{ cell(row, 'modified') }}</td>
                      </tr>
                    </tbody>
                  </table>
                  <div v-else class="bp-empty bp-finder-empty">
                    <template v-if="loading">正在读取…</template>
                    <template v-else-if="error">{{ error }}</template>
                    <template v-else-if="search.trim()">没有匹配的文件夹</template>
                    <template v-else-if="!dirSources.length">这个项目还没有挂载目录来源</template>
                    <template v-else>此文件夹下暂无子文件夹</template>
                  </div>
                </div>
              </div>
              <footer class="bp-finder-status bp-finder-addressbar" role="navigation" aria-label="当前路径">
                <span class="bp-finder-address-home" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M4 7h16v12H4zM4 7l3-3h5l2 3"/></svg></span>
                <div class="bp-finder-address-path">
                  <template v-for="(crumb, index) in breadcrumbs" :key="`path-${crumb.key}`">
                    <span v-if="index" class="bp-finder-address-sep" aria-hidden="true">›</span>
                    <button v-if="!crumb.current" type="button" class="bp-finder-address-seg" :title="`跳转到 ${crumb.name}`" @click="goCrumb(crumb)">{{ crumb.name }}</button>
                    <span v-else class="bp-finder-address-seg is-current" aria-current="location">{{ crumb.name }}</span>
                  </template>
                </div>
                <div class="bp-finder-status-side">
                  <span>{{ displayRows.length }} 个文件夹</span>
                </div>
              </footer>
            </section>
          </div>
        </div>
      </section>
    </div>
    <footer class="bm-modal-footer wb-picker-foot bp-latex-picker-foot">
      <div class="bp-latex-picker-target">
        <span class="bp-latex-picker-hint">单击选择，双击进入文件夹</span>
        <span class="bp-latex-picker-path" :title="targetAbsolute">{{ targetAbsolute || '尚未选择目录' }}</span>
      </div>
      <div class="bp-latex-picker-btns">
        <button type="button" class="bm-btn bm-btn-ghost" @click="close">取消</button>
        <button type="button" class="bm-btn bp-latex-open-btn" :disabled="!targetAbsolute" @click="confirmOpen()">{{ selectedRow ? '打开所选文件夹' : '打开当前文件夹' }}</button>
      </div>
    </footer>
  </dialog>
</template>

<style scoped>
.bp-latex-picker .bp-finder-table tbody tr { cursor: pointer; }
.bp-latex-picker-foot { flex: none; display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 12px 16px; }
.bp-latex-picker-target { min-width: 0; display: flex; flex-direction: column; gap: 4px; text-align: left; }
.bp-latex-picker-hint { color: var(--bm-text-muted); font-size: 11px; line-height: 16px; }
.bp-latex-picker-path { overflow: hidden; color: var(--bm-text-primary); font: 12px var(--bm-font-data); text-overflow: ellipsis; white-space: nowrap; max-width: 560px; }
.bp-latex-picker-btns { flex: none; display: flex; align-items: center; gap: 8px; }
.bp-latex-picker-btns .bm-btn { height: 32px; padding: 0 12px; border-radius: 999px; font-size: 12px; }
.bp-latex-open-btn { border: 0; background: color-mix(in srgb, var(--bm-accent-blue) 18%, var(--bm-bg-card)); color: color-mix(in srgb, var(--bm-accent-blue) 46%, var(--bm-text-primary)); box-shadow: none; }
.bp-latex-open-btn:hover:not(:disabled) { background: color-mix(in srgb, var(--bm-accent-blue) 28%, var(--bm-bg-card)); border: 0; color: var(--bm-text-primary); }
.bp-latex-open-btn:disabled { opacity: .45; cursor: default; }
</style>
