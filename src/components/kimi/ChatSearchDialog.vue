<script setup>
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useKimiLiveStore } from '../../stores/kimi-live-store'
import { parseWechatEmoji, wechatEmojiSrc } from '../../utils/wechat-emoji.mjs'
import { isUnboundHubCwd } from '../../utils/hub-workspace.mjs'

const props = defineProps({
  open: { type: Boolean, default: false },
  projectId: { type: Number, default: 0 },
  globalMode: { type: Boolean, default: false },
  hubWorkspaceDir: { type: String, default: '' }
})
const emit = defineEmits(['close', 'open-session', 'open-project'])

const TABS = [
  { id: 'all', label: '全部' },
  { id: 'projects', label: '项目' },
  { id: 'sessions', label: '会话' }
]

const api = window.electronAPI
const kimi = useKimiLiveStore()
const inputRef = ref(null)
const bodyRef = ref(null)
const query = ref('')
const activeTab = ref('all')
const selectedIndex = ref(0)
const recentSessions = ref([])
const searchResults = ref([])
const projects = ref([])
const searching = ref(false)
let searchSeq = 0
let searchTimer = null

const showTabs = computed(() => props.globalMode)
const needle = computed(() => query.value.trim())
const tabIndex = computed(() => Math.max(0, TABS.findIndex(t => t.id === activeTab.value)))

const folderBase = value => {
  const s = String(value || '').trim().replace(/\/+$/, '')
  return s.split('/').filter(Boolean).pop() || ''
}
const shortenHome = value => String(value || '').replace(/^\/Users\/[^/]+(?=\/)/, '~')
function middleEllipsis(value, maxLen = 44) {
  const text = String(value || '')
  if (text.length <= maxLen) return text
  const keep = maxLen - 1
  const head = Math.ceil(keep * 0.45)
  const tail = keep - head
  return `${text.slice(0, head)}…${text.slice(text.length - tail)}`
}
const emojiSrcCache = new Map()
function emojiSrc(session) {
  const id = parseWechatEmoji(session?.emoji)
  if (!id) return ''
  if (!emojiSrcCache.has(id)) emojiSrcCache.set(id, wechatEmojiSrc(id))
  return emojiSrcCache.get(id)
}
function rawEmoji(session) {
  const raw = String(session?.emoji || '').trim()
  if (!raw || raw.startsWith('wechat:')) return ''
  return emojiSrc(session) ? '' : raw.slice(0, 4)
}
function sessionTag(session) {
  if (!props.globalMode) return ''
  if (session?.project_name) return String(session.project_name)
  if (isUnboundHubCwd(session?.cwd, props.hubWorkspaceDir)) return '主页'
  return folderBase(session?.cwd) || '主页'
}
function isRunning(session) {
  const apiId = String(session?.source_session_id || '')
  if (!apiId || apiId.includes(':')) return false
  return kimi.sessionStatus?.[apiId]?.activity === 'turn' || (String(kimi.sessionId || '') === apiId && Boolean(kimi.busy))
}
function searchTime(value) {
  const time = Number(value) || 0
  if (!time) return ''
  const diff = Math.max(0, Date.now() - time)
  if (diff < 60000) return '刚刚'
  if (diff < 3600000) return `${Math.floor(diff / 60000)}m`
  if (diff < 86400000) return `${Math.floor(diff / 3600000)}h`
  if (diff < 7 * 86400000) return `${Math.floor(diff / 86400000)}d`
  if (diff < 30 * 86400000) return `${Math.floor(diff / (7 * 86400000))}w`
  if (diff < 365 * 86400000) return `${Math.floor(diff / (30 * 86400000))}mo`
  return `${Math.floor(diff / (365 * 86400000))}y`
}
function recentProjectIds() {
  try {
    const parsed = JSON.parse(localStorage.getItem('bongproject:recent-projects') || '[]')
    return Array.isArray(parsed) ? parsed.map(Number).filter(id => Number.isSafeInteger(id) && id > 0) : []
  } catch { return [] }
}

const filteredProjects = computed(() => {
  const q = needle.value.toLowerCase()
  const list = projects.value
  if (!q) return list.slice(0, 60)
  const rankOf = p => {
    const name = String(p.name || '').toLowerCase()
    const path = String(p.path || '').toLowerCase()
    if (name.startsWith(q)) return 0
    if (name.includes(q)) return 1
    if (path.includes(q)) return 2
    return 99
  }
  return list
    .map(p => ({ p, r: rankOf(p) }))
    .filter(entry => entry.r < 99)
    .sort((a, b) => a.r - b.r || Number(b.p.updated_at || 0) - Number(a.p.updated_at || 0))
    .map(entry => entry.p)
    .slice(0, 60)
})

const filteredSessions = computed(() => {
  if (!needle.value) return recentSessions.value.slice(0, 40)
  return searchResults.value
})

const groups = computed(() => {
  const out = []
  let flat = 0
  const pushGroup = (label, kind, items) => {
    if (!items.length) return
    out.push({
      label,
      rows: items.map(item => ({ kind, item, key: `${kind}:${item.id}`, _flatIndex: flat++ }))
    })
  }
  const q = Boolean(needle.value)
  if (!showTabs.value) {
    pushGroup('', 'session', filteredSessions.value)
    return out
  }
  if (activeTab.value === 'projects') {
    pushGroup('', 'project', filteredProjects.value)
  } else if (activeTab.value === 'sessions') {
    pushGroup('', 'session', filteredSessions.value)
  } else if (!q) {
    pushGroup('最近项目', 'project', projects.value.slice(0, 4))
    pushGroup('最近会话', 'session', recentSessions.value.slice(0, 8))
  } else {
    pushGroup('', 'project', filteredProjects.value.slice(0, 6))
    pushGroup('', 'session', searchResults.value)
  }
  return out
})

const flatRows = computed(() => groups.value.flatMap(g => g.rows))
const resultCount = computed(() => {
  if (!needle.value) return flatRows.value.length
  if (activeTab.value === 'projects') return filteredProjects.value.length
  if (activeTab.value === 'sessions') return searchResults.value.length
  return filteredProjects.value.length + searchResults.value.length
})
const showCount = computed(() => showTabs.value && Boolean(needle.value))
const emptyText = computed(() => {
  if (searching.value && !flatRows.value.length) return '搜索中…'
  if (needle.value) return props.globalMode && activeTab.value === 'projects' ? '没有找到匹配的项目' : '没有找到匹配的对话'
  return props.globalMode && activeTab.value === 'projects' ? '还没有项目' : '还没有对话'
})

function scrollSelectedIntoView() {
  nextTick(() => {
    const el = bodyRef.value?.querySelector(`.csd-row[data-idx="${selectedIndex.value}"]`)
    el?.scrollIntoView({ block: 'nearest' })
  })
}

function setTab(id) {
  if (!TABS.some(t => t.id === id) || activeTab.value === id) return
  activeTab.value = id
  selectedIndex.value = 0
  nextTick(() => { if (bodyRef.value) bodyRef.value.scrollTop = 0 })
  if (needle.value) runSearch(needle.value)
  inputRef.value?.focus()
}

function cycleTab(delta) {
  if (!showTabs.value) return
  const next = TABS[(tabIndex.value + delta + TABS.length) % TABS.length]
  setTab(next.id)
}

function choose(row) {
  if (!row) return
  if (row.kind === 'project') emit('open-project', row.item)
  else emit('open-session', row.item)
  emit('close')
}

function onKeydown(event) {
  if (!props.open) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    emit('close')
    return
  }
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    event.stopPropagation()
    if (!flatRows.value.length) return
    selectedIndex.value = (selectedIndex.value + 1) % flatRows.value.length
    scrollSelectedIntoView()
    return
  }
  if (event.key === 'ArrowUp') {
    event.preventDefault()
    event.stopPropagation()
    if (!flatRows.value.length) return
    selectedIndex.value = (selectedIndex.value - 1 + flatRows.value.length) % flatRows.value.length
    scrollSelectedIntoView()
    return
  }
  if (event.key === 'Tab') {
    if (showTabs.value) {
      event.preventDefault()
      event.stopPropagation()
      cycleTab(event.shiftKey ? -1 : 1)
    }
    return
  }
  if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && (event.ctrlKey || event.metaKey || !needle.value)) {
    if (showTabs.value) {
      event.preventDefault()
      event.stopPropagation()
      cycleTab(event.key === 'ArrowRight' ? 1 : -1)
    }
    return
  }
  if (event.key === 'Enter') {
    if (event.isComposing || event.keyCode === 229) return
    event.preventDefault()
    event.stopPropagation()
    choose(flatRows.value[selectedIndex.value])
  }
}

async function runSearch(q) {
  const term = String(q || '').trim()
  if (!term) return
  const seq = ++searchSeq
  searching.value = true
  try {
    const rows = await api.searchChats(props.projectId, term, { limit: 80 })
    if (seq !== searchSeq || !props.open) return
    searchResults.value = Array.isArray(rows) ? rows : []
    selectedIndex.value = 0
  } catch {
    if (seq !== searchSeq) return
    searchResults.value = []
  } finally {
    if (seq === searchSeq) searching.value = false
  }
}

watch(query, value => {
  clearTimeout(searchTimer)
  const term = String(value || '').trim()
  selectedIndex.value = 0
  if (!term) {
    searchSeq += 1
    searchResults.value = []
    searching.value = false
    return
  }
  searching.value = true
  searchTimer = setTimeout(() => runSearch(term), 180)
})

async function loadInitial() {
  const pid = props.projectId
  try {
    const rows = await api.listChats(pid, '')
    if (!props.open || props.projectId !== pid) return
    recentSessions.value = (Array.isArray(rows) ? rows : [])
      .filter(r => r.agent_kind !== 'sub')
      .sort((a, b) => Number(b.updated_at || 0) - Number(a.updated_at || 0))
  } catch { recentSessions.value = [] }
  if (props.globalMode) {
    try {
      const all = await api.getProjects()
      const list = (Array.isArray(all) ? all : []).filter(p => Number(p?.id) > 0 && String(p?.path || '').trim())
      const byId = new Map(list.map(p => [Number(p.id), p]))
      const ordered = []
      for (const id of recentProjectIds()) {
        const hit = byId.get(id)
        if (hit && !ordered.includes(hit)) ordered.push(hit)
      }
      const rest = [...list].sort((a, b) => Number(b.updated_at || 0) - Number(a.updated_at || 0) || Number(b.id) - Number(a.id))
      for (const p of rest) if (!ordered.includes(p)) ordered.push(p)
      projects.value = ordered
    } catch { projects.value = [] }
  } else {
    projects.value = []
  }
}

watch(() => props.open, async open => {
  if (open) {
    query.value = ''
    activeTab.value = 'all'
    selectedIndex.value = 0
    searchResults.value = []
    searchSeq += 1
    searching.value = false
    clearTimeout(searchTimer)
    window.addEventListener('keydown', onKeydown, true)
    await nextTick()
    inputRef.value?.focus()
    loadInitial()
  } else {
    window.removeEventListener('keydown', onKeydown, true)
    clearTimeout(searchTimer)
    searchSeq += 1
  }
}, { immediate: true })

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown, true)
  clearTimeout(searchTimer)
  searchSeq += 1
})
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="csd-backdrop" @pointerdown.self="emit('close')">
      <div class="csd-modal" role="dialog" aria-modal="true" aria-label="搜索">
        <div class="csd-head" :class="{ 'is-divider': !showTabs }">
          <svg class="csd-lens" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m16.5 16.5 4.5 4.5"/></svg>
          <input
            ref="inputRef"
            v-model="query"
            class="csd-input"
            type="text"
            placeholder="搜索"
            aria-label="搜索"
            autocomplete="off"
            autocorrect="off"
            spellcheck="false"
          >
          <button v-if="query" type="button" class="csd-clear-btn" title="清空搜索词" aria-label="清空搜索词" @click="query = ''; inputRef?.focus()">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="m7 7 10 10M17 7 7 17"/></svg>
          </button>
          <button v-else type="button" class="csd-close-btn" title="关闭" aria-label="关闭搜索" @click="emit('close')">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>
          </button>
        </div>

        <div v-if="showTabs" class="csd-tabs" role="tablist" aria-label="搜索类型">
          <button
            v-for="tab in TABS"
            :key="tab.id"
            type="button"
            role="tab"
            class="csd-tab"
            :class="{ 'is-active': activeTab === tab.id }"
            :aria-selected="activeTab === tab.id"
            @click="setTab(tab.id)"
          >{{ tab.label }}</button>
          <span v-if="showCount" class="csd-count">{{ searching && !flatRows.length ? '搜索中…' : `${resultCount} 个结果` }}</span>
        </div>

        <div ref="bodyRef" class="csd-body">
          <template v-if="flatRows.length">
            <div v-for="(group, gi) in groups" :key="gi" class="csd-group">
              <div v-if="group.label" class="csd-sec-label">{{ group.label }}</div>
              <button
                v-for="row in group.rows"
                :key="row.key"
                type="button"
                class="csd-row"
                :class="{ 'is-active': row._flatIndex === selectedIndex, 'is-project': row.kind === 'project' }"
                :data-idx="row._flatIndex"
                @pointerenter="selectedIndex = row._flatIndex"
                @click="choose(row)"
              >
                <template v-if="row.kind === 'project'">
                  <span class="csd-ico" aria-hidden="true">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h4l2 2h7A2.5 2.5 0 0 1 21 9.5v8A2.5 2.5 0 0 1 18.5 20h-13A2.5 2.5 0 0 1 3 17.5v-10Z"/></svg>
                  </span>
                  <span class="csd-proj-name">{{ row.item.name }}</span>
                  <span class="csd-proj-path" :title="row.item.path">{{ middleEllipsis(shortenHome(row.item.path)) }}</span>
                </template>
                <template v-else>
                  <span class="csd-ico" aria-hidden="true">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4.5c4.8 0 8.5 3.4 8.5 7.5s-3.7 7.5-8.5 7.5c-1.05 0-2.05-.14-2.96-.4L5 21l1.1-3.42C4.1 16.2 3.5 14.2 3.5 12c0-4.1 3.7-7.5 8.5-7.5Z"/><circle cx="9.2" cy="12" r=".9" fill="currentColor" stroke="none"/><circle cx="14.8" cy="12" r=".9" fill="currentColor" stroke="none"/></svg>
                    <i v-if="isRunning(row.item)" class="csd-run-dot" title="对话运行中"></i>
                  </span>
                  <img v-if="emojiSrc(row.item)" class="csd-emoji" :src="emojiSrc(row.item)" alt="" aria-hidden="true">
                  <span v-else-if="rawEmoji(row.item)" class="csd-emoji-char" aria-hidden="true">{{ rawEmoji(row.item) }}</span>
                  <span class="csd-s-title" :title="row.item.title">{{ row.item.title }}</span>
                  <span v-if="sessionTag(row.item)" class="csd-s-tag" :title="sessionTag(row.item)">{{ sessionTag(row.item) }}</span>
                  <template v-if="row.item.snippetSegments && row.item.snippetSegments.length">
                    <span class="csd-s-sep" aria-hidden="true">|</span>
                    <span class="csd-s-snippet"><template v-for="(seg, si) in row.item.snippetSegments" :key="si"><span :class="{ 'csd-hit': seg.hit }">{{ seg.text }}</span></template></span>
                  </template>
                  <time class="csd-s-time">{{ searchTime(row.item.updated_at) }}</time>
                </template>
              </button>
            </div>
          </template>
          <div v-else class="csd-empty">{{ emptyText }}</div>
        </div>

        <div class="csd-footer">
          <span class="csd-hint">选择 <span class="csd-keys"><kbd>↑</kbd><kbd>↓</kbd></span></span>
          <span v-if="showTabs" class="csd-hint">切换类型 <span class="csd-keys"><kbd v-if="needle">→|</kbd><template v-else><kbd>←</kbd><kbd>→</kbd></template></span></span>
          <span class="csd-hint">打开 <span class="csd-keys"><kbd>↵</kbd></span></span>
          <span class="csd-hint">关闭 <span class="csd-keys"><kbd>Esc</kbd></span></span>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style>
.csd-backdrop {
  position: fixed;
  inset: 0;
  z-index: 9000;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding-top: clamp(56px, 10vh, 120px);
  background: rgba(0, 0, 0, .36);
}
.csd-modal {
  display: flex;
  flex-direction: column;
  width: min(580px, calc(100vw - 40px));
  max-height: min(78vh, 690px);
  overflow: hidden;
  border: 1px solid rgba(0, 0, 0, .05);
  border-radius: 20px;
  background: var(--bm-bg-card, #fff);
  color: var(--bm-text-primary, #18181b);
  box-shadow: 0 26px 70px rgba(0, 0, 0, .22), 0 2px 10px rgba(0, 0, 0, .06);
}
.csd-head { display: flex; align-items: center; flex: none; gap: 12px; height: 66px; padding: 0 20px; }
.csd-head.is-divider { border-bottom: 1px solid rgba(127, 127, 127, .16); }
.csd-lens { width: 22px; height: 22px; flex: none; color: #8a8f99; }
.csd-input, .csd-input:focus, .csd-input:focus-visible { flex: 1; min-width: 0; border: 0 !important; outline: none !important; box-shadow: none !important; background: transparent !important; color: var(--bm-text-primary, #18181b); font: 400 20px/1.3 var(--bm-font-ui, -apple-system, BlinkMacSystemFont, sans-serif); }
.csd-input::placeholder { color: #a3a8b0; }
.csd-close-btn { display: grid; place-items: center; flex: none; width: 30px; height: 30px; padding: 0; border: 0; border-radius: 8px; background: transparent; color: #2b2d31; cursor: pointer; transition: background-color 140ms ease; }
.csd-close-btn svg { width: 20px; height: 20px; }
.csd-close-btn:hover { background: rgba(127, 127, 127, .1); }
.csd-clear-btn { display: grid; place-items: center; flex: none; width: 24px; height: 24px; padding: 0; border: 0; border-radius: 50%; background: #a0a4ac; color: #fff; cursor: pointer; transition: background-color 140ms ease; }
.csd-clear-btn svg { width: 13px; height: 13px; }
.csd-clear-btn:hover { background: #7d828c; }
.csd-tabs { display: flex; align-items: center; flex: none; gap: 8px; padding: 2px 20px 14px; border-bottom: 1px solid rgba(127, 127, 127, .16); }
.csd-tab { height: 34px; padding: 0 15px; border: 0; border-radius: 999px; background: transparent; color: #7a7f89; font: 500 14px/1 var(--bm-font-ui, -apple-system, BlinkMacSystemFont, sans-serif); cursor: pointer; transition: background-color 150ms ease, color 150ms ease; }
.csd-tab:hover { background: rgba(127, 127, 127, .07); color: var(--bm-text-primary, #18181b); }
.csd-tab.is-active { background: #f2f3f5; color: #18181b; font-weight: 600; }
.csd-count { margin-left: auto; color: #9ca1ab; font-size: 13px; }
.csd-body { flex: 1; min-height: 180px; max-height: min(56vh, 540px); overflow-y: auto; overflow-x: hidden; padding: 8px 10px; scrollbar-width: thin; }
.csd-sec-label { padding: 10px 14px 6px; color: #a0a5ae; font-size: 13px; }
.csd-row { display: flex; align-items: center; width: 100%; min-height: 44px; padding: 9px 14px; border: 0; border-radius: 10px; background: transparent; color: inherit; text-align: left; cursor: pointer; font-family: var(--bm-font-ui, -apple-system, BlinkMacSystemFont, sans-serif); }
.csd-row.is-active { background: #f4f5f6; }
.csd-ico { position: relative; display: grid; place-items: center; flex: none; width: 22px; height: 22px; margin-right: 10px; color: #2d2f33; }
.csd-ico svg { width: 22px; height: 22px; }
.csd-run-dot { position: absolute; top: -2px; right: -2px; width: 7px; height: 7px; border-radius: 50%; background: #8e929a; box-shadow: 0 0 0 2px var(--bm-bg-card, #fff); animation: csdRunBlink 1.15s ease-in-out infinite; }
@keyframes csdRunBlink { 0%, 100% { opacity: 1; } 50% { opacity: .25; } }
.csd-emoji { width: 20px; height: 20px; flex: none; margin-right: 7px; object-fit: contain; }
.csd-emoji-char { flex: none; margin-right: 6px; font-size: 17px; line-height: 1; }
.csd-proj-name { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin-right: 12px; color: var(--bm-text-primary, #18181b); font-size: 15px; font-weight: 600; }
.csd-proj-path { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #9a9fa8; font-size: 14px; }
.csd-s-title { flex: 0 0 auto; min-width: 0; max-width: 44%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--bm-text-primary, #18181b); font-size: 14.5px; font-weight: 600; }
.csd-s-tag { flex: 0 0 auto; min-width: 0; max-width: 120px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin-left: 10px; color: #9ca1ab; font-size: 13.5px; }
.csd-s-sep { flex: none; margin: 0 9px; color: #d3d6dc; font-size: 13px; }
.csd-s-snippet { flex: 1 1 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #8c919b; font-size: 13.5px; font-weight: 400; }
.csd-s-snippet .csd-hit { color: #2b7de9; font-weight: 500; }
.csd-s-time { flex: none; min-width: 32px; margin-left: 12px; color: #a0a5ae; font-size: 13px; text-align: right; font-variant-numeric: tabular-nums; }
.csd-empty { display: grid; place-items: center; min-height: 180px; padding: 32px 16px; color: #9ca1ab; font-size: 13.5px; text-align: center; }
.csd-footer { display: flex; align-items: center; flex: none; gap: 22px; height: 46px; padding: 0 20px; border-top: 1px solid rgba(127, 127, 127, .15); background: var(--bm-bg-card, #fff); color: #8f949e; font-size: 12.5px; }
.csd-hint { display: inline-flex; align-items: center; gap: 7px; white-space: nowrap; }
.csd-keys { display: inline-flex; align-items: center; gap: 4px; }
.csd-keys kbd { display: inline-grid; place-items: center; min-width: 22px; height: 22px; padding: 0 5px; border: 1px solid #e1e4e8; border-radius: 6px; background: var(--bm-bg-card, #fff); color: #5d626c; font: 500 12px/1 var(--bm-font-ui, -apple-system, BlinkMacSystemFont, sans-serif); box-shadow: 0 1px 0 rgba(0, 0, 0, .03); }
@media (prefers-reduced-motion: reduce) {
  .csd-run-dot { animation: none; opacity: .7; }
  .csd-tab, .csd-close-btn, .csd-clear-btn { transition: none; }
}
</style>
