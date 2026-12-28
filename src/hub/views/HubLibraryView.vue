<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { fileGlyph } from '../../utils/file-glyph.mjs'
import { useSlidingThumb } from '../composables/useSlidingThumb.js'

const emit = defineEmits(['open-session'])
const api = window.electronAPI

const KINDS = [
  { id: 'artifact', label: '产物' },
  { id: 'upload', label: '上传的文件' }
]
const EXT_FILTERS = [
  { id: 'all', label: '全部类型' },
  { id: 'pdf', label: 'PDF' },
  { id: 'doc', label: '文档' },
  { id: 'sheet', label: '表格' },
  { id: 'slide', label: '演示' },
  { id: 'image', label: '图片' },
  { id: 'code', label: '代码' },
  { id: 'text', label: '文本' }
]
const EXT_GROUP_MAP = {
  pdf: ['PDF'],
  doc: ['DOC', 'DOCX', 'RTF', 'PAGES', 'ODT', 'MD', 'MARKDOWN', 'TEX'],
  sheet: ['XLS', 'XLSX', 'CSV', 'TSV', 'NUMBERS'],
  slide: ['PPT', 'PPTX', 'KEY'],
  image: ['PNG', 'JPG', 'JPEG', 'GIF', 'WEBP', 'SVG', 'TIFF', 'BMP'],
  code: ['PY', 'JS', 'MJS', 'TS', 'TSX', 'JSX', 'R', 'DO', 'IPYNB', 'JSON', 'YAML', 'YML', 'SH', 'SQL', 'C', 'CPP', 'H', 'JAVA', 'RS', 'GO', 'HTML', 'CSS'],
  text: ['TXT', 'BIB', 'LOG', 'TOML', 'XML']
}

const kind = ref('artifact')
const viewMode = ref(localStorage.getItem('bong:hub-library-view') === 'list' ? 'list' : 'grid')
const query = ref('')
const searchInput = ref('')
const extFilter = ref('all')
const items = ref([])
const total = ref(0)
const counts = ref({ all: 0, artifact: 0, upload: 0 })
const loading = ref(false)
const loadingMore = ref(false)
const error = ref('')

const kindTabsRef = ref(null)
const kindIndex = computed(() => Math.max(0, KINDS.findIndex(item => item.id === kind.value)))
const { thumbStyle: kindThumbStyle } = useSlidingThumb(kindTabsRef, kindIndex)

const filterOpen = ref(false)
const filterPos = ref({ x: 0, y: 0 })
const filterBtnRef = ref(null)

const menu = ref({ open: false, x: 0, y: 0, item: null })

const filteredItems = computed(() => {
  if (extFilter.value === 'all') return items.value
  const exts = new Set(EXT_GROUP_MAP[extFilter.value] || [])
  return items.value.filter(item => exts.has(String(item.ext || '').toUpperCase()))
})

let searchTimer = null
let refreshTimer = null
let requestSeq = 0
let unsubscribeChange = null

async function load({ append = false } = {}) {
  if (!api?.hubTools?.libraryItems) return
  if (append) loadingMore.value = true
  else loading.value = true
  error.value = ''
  const seq = ++requestSeq
  try {
    const res = await api.hubTools.libraryItems({
      kind: kind.value,
      query: query.value,
      offset: append ? items.value.length : 0,
      limit: 60
    })
    if (seq !== requestSeq) return
    const list = Array.isArray(res?.items) ? res.items : []
    items.value = append ? [...items.value, ...list.filter(n => !items.value.some(o => o.path === n.path))] : list
    total.value = Number(res?.total) || 0
    if (res?.counts) counts.value = res.counts
  } catch (failure) {
    if (seq !== requestSeq) return
    error.value = String(failure?.message || failure || '读取失败')
  } finally {
    if (seq === requestSeq) {
      loading.value = false
      loadingMore.value = false
    }
  }
}

function scheduleRefresh() {
  clearTimeout(refreshTimer)
  refreshTimer = setTimeout(() => { load().catch(() => {}) }, 350)
}

watch(query, () => {
  clearTimeout(searchTimer)
  searchTimer = setTimeout(() => { load().catch(() => {}) }, 220)
})

function setKind(id) {
  if (kind.value === id) return
  kind.value = id
  closeAllMenus()
  load().catch(() => {})
}

function setViewMode(mode) {
  viewMode.value = mode
  try { localStorage.setItem('bong:hub-library-view', mode) } catch { /* ignore */ }
}

function toggleFilterPop() {
  menu.value.open = false
  if (filterOpen.value) { filterOpen.value = false; return }
  const rect = filterBtnRef.value?.getBoundingClientRect()
  if (rect) {
    filterPos.value = {
      x: Math.max(8, Math.min(rect.right - 148, window.innerWidth - 160)),
      y: Math.min(rect.bottom + 8, window.innerHeight - 320)
    }
  }
  filterOpen.value = true
}

function chooseExtFilter(id) {
  extFilter.value = id
  filterOpen.value = false
}

function openItem(item) {
  if (!item?.path) return
  menu.value.open = false
  api?.openLocalPath?.(item.path)
}

function revealItem(item) {
  if (!item?.path) return
  menu.value.open = false
  api?.revealLocalPath?.(item.path)
}

async function copyPath(item) {
  menu.value.open = false
  try { await navigator.clipboard.writeText(item.path) } catch { /* ignore */ }
}

function goSourceSession(item) {
  if (!item?.sessionId) return
  menu.value.open = false
  emit('open-session', String(item.sessionId))
}

async function hideFromLibrary(item) {
  if (!item?.path) return
  menu.value.open = false
  try {
    await api?.hubTools?.librarySetHidden?.({ paths: [item.path], hidden: true })
    items.value = items.value.filter(row => row.path !== item.path)
    await load()
  } catch (failure) {
    error.value = String(failure?.message || failure || '移除失败')
  }
}

function openMenu(item, event) {
  event?.preventDefault?.()
  event?.stopPropagation?.()
  filterOpen.value = false
  const x = event?.clientX || 0
  const y = event?.clientY || 0
  menu.value = {
    open: true,
    x: Math.max(8, Math.min(x, window.innerWidth - 216)),
    y: Math.max(8, Math.min(y, window.innerHeight - 232)),
    item
  }
}

function closeAllMenus() {
  menu.value.open = false
  filterOpen.value = false
}

function onWindowPointerDown(event) {
  const t = event?.target
  if (!t?.closest?.('.hl-menu') && !t?.closest?.('[data-hl-card-menu]')) menu.value.open = false
  if (!t?.closest?.('.hl-filter-pop') && !t?.closest?.('[data-hl-filter-btn]')) filterOpen.value = false
}

function onKeydown(event) {
  if (event.key === 'Escape') closeAllMenus()
}

function glyphFor(item) {
  const g = fileGlyph({ name: item.name, kind: 'other' })
  const bg = g.style.background
  const fg = String(g.style.color || '#fff').toLowerCase() === '#ffffff' || String(g.style.color || '').toLowerCase() === '#fff' ? bg : g.style.color
  return { label: g.label, text: fg, softBg: `color-mix(in srgb, ${bg} 12%, transparent)` }
}

function formatDate(ms) {
  if (!ms) return ''
  const d = new Date(Number(ms))
  const now = new Date()
  return d.getFullYear() === now.getFullYear()
    ? `${d.getMonth() + 1}月${d.getDate()}日`
    : `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`
}

function formatSize(bytes) {
  const n = Number(bytes) || 0
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

onMounted(() => {
  document.addEventListener('pointerdown', onWindowPointerDown)
  window.addEventListener('keydown', onKeydown)
  unsubscribeChange = api?.hub?.onChanged?.(payload => {
    if (payload?.scope === 'hub-tools') scheduleRefresh()
  }) || null
  load().catch(() => {})
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onWindowPointerDown)
  window.removeEventListener('keydown', onKeydown)
  unsubscribeChange?.()
  unsubscribeChange = null
  clearTimeout(searchTimer)
  clearTimeout(refreshTimer)
})

defineExpose({ refresh: load })
</script>

<template>
  <section class="hl-page" aria-label="资料库">
    <header class="hl-header">
      <h1 class="hl-title">资料库</h1>
      <div class="hl-toolbar">
        <nav ref="kindTabsRef" class="hl-seg" role="tablist" aria-label="资料库分类">
          <span class="hl-seg-thumb" :style="kindThumbStyle" aria-hidden="true"></span>
          <button v-for="k in KINDS" :key="k.id" type="button" role="tab" :aria-selected="kind === k.id" :class="{ on: kind === k.id }" @click="setKind(k.id)">
            <span>{{ k.label }}</span>
            <em class="hl-seg-num">{{ k.id === 'artifact' ? counts.artifact : counts.upload }}</em>
          </button>
        </nav>

        <div class="hl-tools-right">
          <div class="hl-search">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4 4"/></svg>
            <input v-model="searchInput" type="search" placeholder="搜索文件" aria-label="搜索文件" @input="query = searchInput" />
            <button v-if="searchInput" type="button" class="hl-search-clear" aria-label="清空搜索" title="清空" @click="searchInput = ''; query = ''">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="m7 7 10 10M17 7 7 17"/></svg>
            </button>
          </div>

          <button ref="filterBtnRef" type="button" class="hl-icon-btn" :class="{ on: extFilter !== 'all' }" data-hl-filter-btn title="筛选类型" aria-label="筛选类型" @click.stop="toggleFilterPop">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16l-6 7v5l-4 2v-7L4 6z"/></svg>
          </button>
          <button type="button" class="hl-icon-btn" title="刷新" aria-label="刷新" @click="load()">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8 8 0 1 0-2.2 5.5M20 4v7h-7"/></svg>
          </button>

          <div class="hl-view-switch" role="group" aria-label="视图方式">
            <button type="button" :class="{ on: viewMode === 'grid' }" :aria-pressed="viewMode === 'grid'" title="网格视图" aria-label="网格视图" @click="setViewMode('grid')">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="4" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5"/></svg>
            </button>
            <button type="button" :class="{ on: viewMode === 'list' }" :aria-pressed="viewMode === 'list'" title="列表视图" aria-label="列表视图" @click="setViewMode('list')">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r=".8" fill="currentColor"/><circle cx="4.5" cy="12" r=".8" fill="currentColor"/><circle cx="4.5" cy="18" r=".8" fill="currentColor"/></svg>
            </button>
          </div>
        </div>
      </div>
    </header>

    <div class="hl-body">
      <p v-if="error" class="hl-error" role="alert">{{ error }}</p>

      <div v-if="loading && !items.length" class="hl-state">正在加载…</div>
      <div v-else-if="!filteredItems.length" class="hl-empty">
        <span>{{ items.length ? '无匹配类型' : '暂无文件' }}</span>
        <button v-if="extFilter !== 'all'" type="button" class="hl-pill-btn" @click="extFilter = 'all'">全部类型</button>
      </div>

      <div v-else-if="viewMode === 'grid'" class="hl-grid">
        <article v-for="item in filteredItems" :key="item.path" class="hl-card" :title="item.name" tabindex="0" @click="openItem(item)" @keydown.enter="openItem(item)" @contextmenu="openMenu(item, $event)">
          <div class="hl-preview">
            <img v-if="item.imageDataUrl" :src="item.imageDataUrl" :alt="item.name" loading="lazy" />
            <div v-else class="hl-glyph-badge" :style="{ background: glyphFor(item).softBg, color: glyphFor(item).text }">
              <span>{{ glyphFor(item).label }}</span>
            </div>
          </div>
          <div class="hl-card-info">
            <div class="hl-card-title">{{ item.name }}</div>
            <div class="hl-card-meta">
              <span class="hl-meta-text">{{ formatDate(item.mtimeMs) }}</span>
              <span class="hl-meta-sep">·</span>
              <span class="hl-meta-text">{{ formatSize(item.size) }}</span>
              <button type="button" class="hl-more-btn" data-hl-card-menu title="更多操作" :aria-label="`${item.name} 更多操作`" @click="openMenu(item, $event)">
                <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg>
              </button>
            </div>
          </div>
        </article>
      </div>

      <div v-else class="hl-table">
        <div class="hl-tr hl-thead">
          <span>名称</span><span>类型</span><span>大小</span><span>日期</span><span>来源对话</span><span></span>
        </div>
        <div v-for="item in filteredItems" :key="item.path" class="hl-tr hl-trow" tabindex="0" @click="openItem(item)" @keydown.enter="openItem(item)" @contextmenu="openMenu(item, $event)">
          <span class="hl-tname" :title="item.path">
            <i class="hl-mini-glyph" :style="{ background: glyphFor(item).softBg, color: glyphFor(item).text }">{{ glyphFor(item).label }}</i>
            <span>{{ item.name }}</span>
          </span>
          <span class="hl-tdim">{{ item.ext }}</span>
          <span class="hl-tdim">{{ formatSize(item.size) }}</span>
          <span class="hl-tdim">{{ formatDate(item.mtimeMs) }}</span>
          <span class="hl-tdim hl-tsrc" :title="item.sessionTitle">{{ item.sessionTitle || '—' }}</span>
          <span class="hl-tact">
            <button type="button" class="hl-more-btn" data-hl-card-menu title="更多操作" :aria-label="`${item.name} 更多操作`" @click="openMenu(item, $event)">
              <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg>
            </button>
          </span>
        </div>
      </div>

      <div v-if="items.length < total" class="hl-load-more-wrap">
        <button type="button" class="hl-pill-btn" :disabled="loadingMore" @click="load({ append: true })">
          {{ loadingMore ? '正在加载…' : `加载更多（${items.length}/${total}）` }}
        </button>
      </div>
    </div>

    <Teleport to="body">
      <div v-if="filterOpen" class="hl-filter-pop bp-cmenu" :style="{ left: `${filterPos.x}px`, top: `${filterPos.y}px` }" role="menu" @click.stop>
        <button v-for="f in EXT_FILTERS" :key="f.id" type="button" role="menuitemradio" :aria-checked="extFilter === f.id" @click="chooseExtFilter(f.id)">
          <span>{{ f.label }}</span>
          <span v-if="extFilter === f.id" class="hl-check">✓</span>
        </button>
      </div>

      <div v-if="menu.open && menu.item" class="hl-menu bp-cmenu" :style="{ left: `${menu.x}px`, top: `${menu.y}px` }" role="menu" @click.stop @contextmenu.prevent>
        <button type="button" role="menuitem" @click="openItem(menu.item)">打开</button>
        <button type="button" role="menuitem" @click="revealItem(menu.item)">在 Finder 中显示</button>
        <button type="button" role="menuitem" @click="copyPath(menu.item)">复制路径</button>
        <button v-if="menu.item.sessionId" type="button" role="menuitem" @click="goSourceSession(menu.item)">跳转到来源对话</button>
        <div role="separator" class="sep"></div>
        <button type="button" role="menuitem" class="is-danger" @click="hideFromLibrary(menu.item)">从资料库移除</button>
      </div>
    </Teleport>
  </section>
</template>

<style scoped>
.hl-page {
  --hl-edge: rgba(23, 24, 26, .08);
  --hl-edge-strong: rgba(23, 24, 26, .16);
  display: flex;
  height: 100%;
  min-height: 0;
  flex-direction: column;
  background: #ffffff;
  color: var(--bm-text-primary);
  -webkit-font-smoothing: antialiased;
}
.hl-header { display: flex; flex-direction: column; gap: 16px; padding: 24px 24px 16px; flex: none; }
.hl-title { margin: 0; font-size: 20px; font-weight: 600; line-height: 1.2; letter-spacing: -.01em; }
.hl-toolbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 16px; }
.hl-seg { position: relative; display: inline-flex; align-items: center; gap: 4px; padding: 4px; border: 1px solid var(--hl-edge); border-radius: 999px; background: #f5f6f8; }
.hl-seg button { position: relative; z-index: 1; display: inline-flex; align-items: center; gap: 4px; height: 28px; padding: 0 12px; border: 0; border-radius: 999px; background: transparent; color: var(--bm-text-secondary); font-size: 12.5px; font-weight: 500; cursor: pointer; transition: color 160ms ease; }
.hl-seg button:hover { color: var(--bm-text-primary); }
.hl-seg button.on { color: var(--bm-text-primary); font-weight: 600; }
.hl-seg-num { font-style: normal; font-size: 11px; color: var(--bm-text-muted); font-variant-numeric: tabular-nums; }
.hl-seg-thumb { position: absolute; left: 0; top: 0; z-index: 0; border-radius: 999px; background: var(--bm-bg-card); box-shadow: 0 1px 3px rgba(23, 24, 26, .08), 0 0 0 1px var(--hl-edge); pointer-events: none; transition: transform 240ms cubic-bezier(.22, 1, .36, 1), width 240ms cubic-bezier(.22, 1, .36, 1), height 240ms cubic-bezier(.22, 1, .36, 1), opacity 160ms ease; }

.hl-tools-right { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.hl-search { display: flex; align-items: center; gap: 4px; width: 220px; height: 32px; padding: 0 12px; border: 1px solid var(--hl-edge); border-radius: 999px; background: var(--bm-bg-card); color: var(--bm-text-muted); transition: border-color 160ms ease, box-shadow 160ms ease; }
.hl-search:focus-within { border-color: color-mix(in srgb, var(--bm-primary) 45%, transparent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--bm-primary) 10%, transparent); }
.hl-search svg { width: 14px; height: 14px; flex: none; }
.hl-search input { min-width: 0; flex: 1; border: 0; outline: none; background: transparent; color: var(--bm-text-primary); font-size: 12.5px; }
.hl-search input::-webkit-search-cancel-button { display: none; }
.hl-search-clear { display: grid; place-items: center; width: 20px; height: 20px; padding: 0; border: 0; border-radius: 50%; background: transparent; color: var(--bm-text-muted); cursor: pointer; }
.hl-search-clear:hover { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.hl-search-clear svg { width: 12px; height: 12px; }

.hl-icon-btn { display: grid; place-items: center; width: 32px; height: 32px; padding: 0; border: 1px solid var(--hl-edge); border-radius: 50%; background: var(--bm-bg-card); color: var(--bm-text-secondary); cursor: pointer; transition: background 150ms ease, color 150ms ease, transform 150ms ease; }
.hl-icon-btn svg { width: 15px; height: 15px; }
.hl-icon-btn:hover { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.hl-icon-btn:active { transform: scale(.94); }
.hl-icon-btn.on { border-color: color-mix(in srgb, var(--bm-primary) 36%, transparent); background: color-mix(in srgb, var(--bm-primary) 10%, var(--bm-bg-card)); color: var(--bm-primary); }

.hl-view-switch { display: inline-flex; align-items: center; gap: 4px; padding: 4px; border: 1px solid var(--hl-edge); border-radius: 999px; background: #f5f6f8; }
.hl-view-switch button { display: grid; place-items: center; width: 28px; height: 24px; padding: 0; border: 0; border-radius: 999px; background: transparent; color: var(--bm-text-muted); cursor: pointer; transition: background 160ms ease, color 160ms ease; }
.hl-view-switch button svg { width: 14px; height: 14px; }
.hl-view-switch button.on { background: var(--bm-bg-card); color: var(--bm-text-primary); box-shadow: 0 1px 2px rgba(23, 24, 26, .08); }

.hl-body { flex: 1; min-height: 0; overflow-y: auto; padding: 0 24px 24px; }
.hl-error { margin: 0 0 16px; padding: 8px 12px; border-radius: 10px; background: color-mix(in srgb, #ef4444 8%, transparent); color: #b42318; font-size: 12px; }
.hl-state { padding: 48px 0; text-align: center; color: var(--bm-text-muted); font-size: 12.5px; }
.hl-empty { display: flex; flex-direction: column; align-items: center; gap: 12px; padding: 64px 24px; color: var(--bm-text-muted); font-size: 13px; }
.hl-pill-btn { height: 32px; padding: 0 16px; border: 1px solid var(--hl-edge); border-radius: 999px; background: var(--bm-bg-card); color: var(--bm-text-primary); font-size: 12.5px; font-weight: 500; cursor: pointer; transition: background 160ms ease, transform 160ms ease; }
.hl-pill-btn:hover:not(:disabled) { background: var(--bm-bg-hover); }
.hl-pill-btn:active:not(:disabled) { transform: scale(.96); }
.hl-pill-btn:disabled { opacity: .5; cursor: default; }

.hl-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(228px, 1fr)); gap: 16px; }
.hl-card { display: flex; flex-direction: column; gap: 12px; padding: 12px; border: 1px solid var(--hl-edge); border-radius: 15px; background: var(--bm-bg-card); cursor: pointer; outline: none; box-shadow: 0 1px 2px rgba(23, 24, 26, .02); transition: transform 200ms cubic-bezier(.22, 1, .36, 1), border-color 180ms ease; }
.hl-card:hover, .hl-card:focus-visible { border-color: var(--hl-edge-strong); transform: translateY(-2px); }
.hl-preview { display: grid; place-items: center; height: 148px; border-radius: 10px; overflow: hidden; background: #f5f6f8; }
.hl-preview img { width: 100%; height: 100%; object-fit: cover; display: block; }
.hl-glyph-badge { display: grid; place-items: center; width: 56px; height: 68px; border-radius: 10px; font-size: 15px; font-weight: 700; letter-spacing: .02em; font-variant-numeric: tabular-nums; }
.hl-card-info { display: flex; flex-direction: column; gap: 8px; }
.hl-card-title { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; min-height: 36px; font-size: 13.5px; font-weight: 600; line-height: 1.35; word-break: break-all; }
.hl-card-meta { display: flex; align-items: center; gap: 4px; color: var(--bm-text-muted); font-size: 11.5px; font-variant-numeric: tabular-nums; }
.hl-meta-sep { opacity: .6; }
.hl-more-btn { display: grid; place-items: center; width: 24px; height: 24px; margin-left: auto; padding: 0; border: 0; border-radius: 50%; background: transparent; color: var(--bm-text-muted); cursor: pointer; transition: background 150ms ease, color 150ms ease; }
.hl-more-btn:hover { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.hl-more-btn svg { width: 14px; height: 14px; }

.hl-table { overflow: hidden; border: 1px solid var(--hl-edge); border-radius: 15px; background: var(--bm-bg-card); }
.hl-tr { display: grid; grid-template-columns: minmax(0, 2.4fr) 64px 84px 92px minmax(0, 1.2fr) 32px; align-items: center; gap: 12px; padding: 8px 16px; }
.hl-thead { border-bottom: 1px solid var(--hl-edge); color: var(--bm-text-muted); font-size: 11.5px; font-weight: 500; }
.hl-trow { border-bottom: 1px solid rgba(23, 24, 26, .05); font-size: 12.5px; cursor: pointer; outline: none; transition: background 140ms ease; }
.hl-trow:last-child { border-bottom: 0; }
.hl-trow:hover, .hl-trow:focus-visible { background: #f5f6f8; }
.hl-tname { display: flex; align-items: center; gap: 8px; min-width: 0; font-weight: 500; }
.hl-tname > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.hl-mini-glyph { display: inline-grid; place-items: center; width: 28px; height: 24px; border-radius: 6px; font-style: normal; font-size: 9px; font-weight: 700; flex: none; }
.hl-tdim { overflow: hidden; color: var(--bm-text-muted); font-size: 12px; text-overflow: ellipsis; white-space: nowrap; font-variant-numeric: tabular-nums; }
.hl-tact { display: flex; justify-content: flex-end; }
.hl-load-more-wrap { display: flex; justify-content: center; padding-top: 16px; }

.hl-filter-pop, .hl-menu { position: fixed; z-index: 2400; }
.hl-filter-pop button { justify-content: space-between; }
.hl-check { color: var(--bm-primary); font-weight: 700; }

@media (max-width: 860px) {
  .hl-header { padding: 16px 16px 16px; }
  .hl-body { padding: 0 16px 16px; }
  .hl-search { width: 168px; }
  .hl-tr { grid-template-columns: minmax(0, 2fr) 56px 76px 32px; }
  .hl-tr > :nth-child(4), .hl-tr > :nth-child(5) { display: none; }
}

@media (prefers-reduced-motion: reduce) {
  .hl-card, .hl-seg-thumb, .hl-pill-btn, .hl-icon-btn { transition: none !important; }
}
</style>
