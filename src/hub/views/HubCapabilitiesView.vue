<script setup>
import { computed, onActivated, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue'
import { categoryCheckState, categoryLabel, skillCategoryGrouping, sourceDisplayLabel } from '../../utils/skills-category-groups.mjs'
import { useSlidingThumb } from '../composables/useSlidingThumb.js'
import PluginGlyph from '../../components/kimi/PluginGlyph.vue'
import { pluginGlyphKind } from '../../utils/plugin-glyph.mjs'

const api = window.electronAPI
const hubTools = api.hubTools

const MODES = [
  { id: 'plugins', label: '插件' },
  { id: 'skills', label: '技能' },
  { id: 'connectors', label: 'Connectors' },
  { id: 'toolsets', label: '工具集' }
]

const mode = ref('skills')
const scopeView = ref('market')
const query = ref('')
const facetKind = ref('category')
const selectedCategories = ref([])
const selectedSources = ref([])
const filterPanelOpen = ref(false)
const sortBy = ref('featured')
const page = ref(1)
const PAGE_SIZE = 32

const modeTabsRef = ref(null)
const modeIndex = computed(() => Math.max(0, MODES.findIndex(item => item.id === mode.value)))
const { thumbStyle: modeThumbStyle } = useSlidingThumb(modeTabsRef, modeIndex)
const facetTabsRef = ref(null)
const facetIndex = computed(() => (facetKind.value === 'category' ? 0 : 1))
const { thumbStyle: facetThumbStyle } = useSlidingThumb(facetTabsRef, facetIndex)

const overview = ref(null)
const installedSkills = ref([])
const installedPlugins = ref([])
const mcpServers = ref([])
const toolsetGroups = ref([])
const catalogRows = shallowRef([])
const catalogLoading = ref(false)
const catalogError = ref('')
const catalogStale = ref(false)
const pluginsRows = shallowRef([])
const pluginsLoading = ref(false)
const pluginsError = ref('')
const manualPluginSpec = ref('')
const loadingOverview = ref(true)
const busyMap = reactive({})
const notice = ref({ text: '', kind: 'info' })
let noticeTimer = null

const detailEntry = ref(null)
const showMcpForm = ref(false)
const mcpForm = reactive({ name: '', type: 'local', command: '', url: '', envText: '' })

function isBusy(key) {
  return Boolean(busyMap[key])
}

function toast(text, kind = 'info', duration = 3200) {
  notice.value = { text: String(text || ''), kind }
  clearTimeout(noticeTimer)
  noticeTimer = setTimeout(() => { notice.value = { text: '', kind: 'info' } }, duration)
}

async function runBusy(key, fn, successMessage = '') {
  if (busyMap[key]) return null
  busyMap[key] = true
  try {
    const result = await fn()
    if (successMessage) toast(successMessage, 'success')
    return result
  } catch (error) {
    toast(error?.message || String(error), 'error', 6000)
    return null
  } finally {
    busyMap[key] = false
  }
}

const skillStats = computed(() => {
  const list = installedSkills.value
  const enabled = list.filter(s => s.enabled)
  return {
    enabled: enabled.length,
    learned: enabled.filter(s => s.kind === 'learning').length,
    hermes: list.filter(s => s.origin === 'hermes').length,
    marketTotal: catalogRows.value.length
  }
})

const modeCount = computed(() => ({
  plugins: installedPlugins.value.length || '',
  skills: skillStats.value.enabled || '',
  connectors: mcpServers.value.length || '',
  toolsets: toolsetGroups.value.length || ''
}))

async function loadOverview() {
  if (!hubTools) { loadingOverview.value = false; return }
  loadingOverview.value = true
  try {
    const [ov, plugins, mcps, toolsets] = await Promise.all([
      hubTools.overview(),
      hubTools.pluginsOverview().catch(() => ({ plugins: [] })),
      hubTools.mcpsOverview().catch(() => ({ servers: [] })),
      hubTools.toolsetsOverview().catch(() => ({ groups: [] }))
    ])
    overview.value = ov
    installedSkills.value = Array.isArray(ov?.skills) ? ov.skills : []
    installedPlugins.value = Array.isArray(plugins?.plugins) ? plugins.plugins : []
    mcpServers.value = Array.isArray(mcps?.servers) ? mcps.servers : []
    toolsetGroups.value = Array.isArray(toolsets?.groups) ? toolsets.groups : []
  } catch (error) {
    toast(error?.message || '读取配置失败', 'error')
  } finally {
    loadingOverview.value = false
  }
}

async function loadSkillsCatalog(refresh = false) {
  if (!hubTools || catalogLoading.value) return
  catalogLoading.value = true
  catalogError.value = ''
  try {
    const result = await hubTools.skillsCatalog({ refresh })
    catalogRows.value = Array.isArray(result?.rows) ? result.rows : []
    catalogStale.value = Boolean(result?.stale)
  } catch (error) {
    catalogError.value = error?.message || String(error)
  } finally {
    catalogLoading.value = false
  }
}

let pluginSearchTimer = null
async function loadPluginsMarket({ refresh = false, queryText } = {}) {
  if (!hubTools || pluginsLoading.value) return
  pluginsLoading.value = true
  pluginsError.value = ''
  try {
    const q = queryText !== undefined ? queryText : (mode.value === 'plugins' && scopeView.value === 'market' ? query.value : '')
    const result = await hubTools.pluginsMarket({ query: q, refresh })
    pluginsRows.value = Array.isArray(result?.rows) ? result.rows : []
  } catch (error) {
    pluginsError.value = error?.message || String(error)
  } finally {
    pluginsLoading.value = false
  }
}

watch(query, () => {
  page.value = 1
  if (mode.value === 'plugins' && scopeView.value === 'market') {
    clearTimeout(pluginSearchTimer)
    pluginSearchTimer = setTimeout(() => loadPluginsMarket({ queryText: query.value }), 380)
  }
})
watch([mode, scopeView], ([nextMode, nextScope]) => {
  page.value = 1
  filterPanelOpen.value = false
  if (nextMode === 'skills' && nextScope === 'market' && !catalogRows.value.length) loadSkillsCatalog(false)
  if (nextMode === 'plugins' && nextScope === 'market' && !pluginsRows.value.length) {
    loadPluginsMarket({ queryText: query.value })
  }
})

const installedSkillByName = computed(() => {
  const map = new Map()
  for (const s of installedSkills.value) if (!map.has(s.name.toLowerCase())) map.set(s.name.toLowerCase(), s)
  return map
})
const installedSkillByIdentifier = computed(() => {
  const map = new Map()
  for (const s of installedSkills.value) if (s.identifier) map.set(s.identifier, s)
  return map
})
const installedPluginByName = computed(() => {
  const map = new Map()
  for (const p of installedPlugins.value) map.set(p.packageName.toLowerCase(), p)
  return map
})

function matchInstalledSkill(entry) {
  const id = entry.installIdentifier || entry.identifier
  if (id && installedSkillByIdentifier.value.has(id)) return installedSkillByIdentifier.value.get(id)
  return installedSkillByName.value.get(String(entry.name || '').toLowerCase()) || null
}

const categoryGrouping = computed(() => {
  const counts = new Map()
  for (const row of catalogRows.value) {
    const raw = row.category || 'uncategorized'
    const entry = counts.get(raw)
    if (entry) entry.count += 1
    else counts.set(raw, { label: categoryLabel(row.categoryLabel || raw), count: 1 })
  }
  return skillCategoryGrouping([...counts.entries()])
})

const sourceOptions = computed(() => {
  const counts = new Map()
  for (const row of catalogRows.value) counts.set(row.source || 'other', (counts.get(row.source || 'other') || 0) + 1)
  return [...counts.entries()]
    .map(([value, count]) => ({ value, label: sourceDisplayLabel(value), count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
})

const hotCategories = computed(() => categoryGrouping.value.categories.slice(0, 6))
const hotSources = computed(() => sourceOptions.value.slice(0, 6))
const selectedCategoryLabels = computed(() => {
  const labels = new Set()
  for (const c of categoryGrouping.value.categories) {
    if (c.values.some(v => selectedCategories.value.includes(v))) labels.add(c.label)
  }
  return [...labels]
})
const isFilteringSkills = computed(() => Boolean(query.value.trim() || selectedCategories.value.length || selectedSources.value.length))

function toggleCategoryValues(values) {
  const next = new Set(selectedCategories.value)
  if (values.every(v => next.has(v))) values.forEach(v => next.delete(v))
  else values.forEach(v => next.add(v))
  selectedCategories.value = [...next]
  page.value = 1
}

function toggleSource(value) {
  const next = new Set(selectedSources.value)
  if (next.has(value)) next.delete(value)
  else next.add(value)
  selectedSources.value = [...next]
  page.value = 1
}

function clearSkillFilters() {
  query.value = ''
  selectedCategories.value = []
  selectedSources.value = []
  page.value = 1
}

function viewCategory(rawValue) {
  selectedCategories.value = [rawValue]
  selectedSources.value = []
  query.value = ''
  facetKind.value = 'category'
  page.value = 1
  scopeView.value = 'market'
}

const filteredSkillRows = computed(() => {
  const needle = query.value.trim().toLowerCase()
  const needleSpaced = needle.replace(/[-_]+/g, ' ')
  const rawValues = selectedCategories.value
  let list = catalogRows.value.filter(row => {
    if (rawValues.length && !rawValues.includes(row.category)) return false
    if (selectedSources.value.length && !selectedSources.value.includes(row.source)) return false
    if (needle) {
      const hay = `${row.name} ${row.description} ${row.categoryLabel} ${row.source} ${(row.tags || []).join(' ')}`.toLowerCase()
      if (!hay.includes(needle) && !hay.replace(/[-_]+/g, ' ').includes(needleSpaced)) return false
    }
    return true
  })
  if (sortBy.value === 'name') list = [...list].sort((a, b) => a.name.localeCompare(b.name))
  else if (sortBy.value === 'source') list = [...list].sort((a, b) => a.source.localeCompare(b.source) || a.name.localeCompare(b.name))
  else list = [...list].sort((a, b) => (b.featured - a.featured) || a.name.localeCompare(b.name))
  return list
})

const featuredSkills = computed(() => {
  const featured = catalogRows.value.filter(r => r.featured > 0).sort((a, b) => a.featured - b.featured)
  if (featured.length >= 4) return featured.slice(0, 4)
  const extras = catalogRows.value.filter(r => r.source === 'Anthropic' && !featured.includes(r)).slice(0, 4 - featured.length)
  return [...featured, ...extras]
})

const heroIndex = ref(0)
const activeHeroSkill = computed(() => featuredSkills.value.length ? featuredSkills.value[heroIndex.value % featuredSkills.value.length] : null)
const featuredPlugins = computed(() => pluginsRows.value.slice(0, 4))
const activeHeroPlugin = computed(() => featuredPlugins.value.length ? featuredPlugins.value[heroIndex.value % featuredPlugins.value.length] : null)
watch([mode, catalogRows, pluginsRows], () => { heroIndex.value = 0 })

const PREFERRED_SHELF_KEYS = [
  'ai agents', 'ai', 'apple', 'research', 'productivity', 'science research', 'developer tools', 'money business'
]
const skillShelves = computed(() => {
  const shelves = categoryGrouping.value.categories
    .map(c => {
      const items = []
      for (const row of catalogRows.value) if (c.values.includes(row.category)) items.push(row)
      return {
        key: c.key,
        title: c.label,
        categoryRaw: c.values[0],
        items: items.slice(0, 4),
        total: items.length,
        labelLower: c.label.toLowerCase()
      }
    })
    .filter(shelf => shelf.items.length >= 4)
  const ordered = []
  for (const key of PREFERRED_SHELF_KEYS) {
    const hit = shelves.find(s => s.labelLower.includes(key) && !ordered.includes(s))
    if (hit && ordered.length < 6) ordered.push(hit)
  }
  for (const shelf of shelves) {
    if (ordered.length >= 6) break
    if (!ordered.includes(shelf)) ordered.push(shelf)
  }
  return ordered.slice(0, 6)
})

const filteredInstalledSkills = computed(() => {
  const needle = query.value.trim().toLowerCase()
  return installedSkills.value.filter(s => !needle || `${s.name} ${s.title} ${s.description} ${s.originLabel}`.toLowerCase().includes(needle))
})

async function installSkill(entry) {
  if (!hubTools) return
  const result = await runBusy(`skill-install:${entry.id}`, () => hubTools.installSkill(entry))
  if (result?.ok) {
    toast(`已安装「${entry.name}」到大总管技能库（新建对话立即生效）`, 'success', 4200)
    await loadOverview()
  }
}

async function removeSkill(skill) {
  const result = await runBusy(`skill-del:${skill.kind}:${skill.id}`, () => hubTools.deleteSkill(skill.id, skill.kind))
  if (result?.ok) {
    toast(`已移除「${skill.name}」`, 'success')
    await loadOverview()
  }
}

async function toggleSkill(skill) {
  const result = await runBusy(`skill-toggle:${skill.kind}:${skill.id}`, () => hubTools.setSkillEnabled(skill.id, !skill.enabled, skill.kind))
  if (result?.ok) {
    await loadOverview()
  }
}

async function syncHermes() {
  const result = await runBusy('hermes-sync', () => hubTools.importHermes({ force: false }))
  if (result?.ok) {
    toast(`Hermes 技能已同步：新增 ${result.added} 个（Hermes 当前共 ${result.totalFound} 个）`, 'success')
    await loadOverview()
  }
}

/* Plugins */

const PLUGIN_CATEGORIES = [
  { key: 'all', label: '全部' },
  { key: 'auth', label: '认证授权' },
  { key: 'model', label: '模型与供应商' },
  { key: 'plan', label: '计划与界面' },
  { key: 'tool', label: '工具与自动化' },
  { key: 'memory', label: '记忆与上下文' }
]
const pluginCategory = ref('all')

function pluginCategoryKeyOf(row) {
  const hay = `${row.name} ${(row.keywords || []).join(' ')} ${row.description}`.toLowerCase()
  if (/auth|oauth|sso|login/.test(hay)) return 'auth'
  if (/provider|model|anthropic|openai|claude|codex|gemini|qwen/.test(hay)) return 'model'
  if (/plan|theme|tui|ui|review|interface/.test(hay)) return 'plan'
  if (/memory|context|rag|knowledge/.test(hay)) return 'memory'
  if (/tool|workflow|automation|git|mcp|shell/.test(hay)) return 'tool'
  return 'other'
}

const filteredPluginRows = computed(() => {
  const needle = query.value.trim().toLowerCase()
  let list = pluginsRows.value.filter(row => {
    if (pluginCategory.value !== 'all') {
      const key = pluginCategoryKeyOf(row)
      if (pluginCategory.value === 'other' ? key !== 'other' : key !== pluginCategory.value) return false
    }
    if (needle && !`${row.name} ${row.description} ${(row.keywords || []).join(' ')}`.toLowerCase().includes(needle)) return false
    return true
  })
  if (sortBy.value === 'name') list = [...list].sort((a, b) => a.name.localeCompare(b.name))
  return list
})
const filteredInstalledPlugins = computed(() => {
  const needle = query.value.trim().toLowerCase()
  return installedPlugins.value.filter(p => !needle || `${p.packageName} ${p.spec}`.toLowerCase().includes(needle))
})

async function installPluginSpec(spec) {
  const clean = String(spec || '').trim()
  if (!clean) return
  const result = await runBusy(`plugin-install:${clean}`, () => hubTools.installPlugin(clean))
  if (result?.ok) {
    if (result.warning) toast(`插件包已安装，但未就绪：${result.warning}`, 'info', 8000)
    else toast(result.pending ? result.message : `插件「${clean}」已安装并加载`, 'success', 5200)
    manualPluginSpec.value = ''
    await loadOverview()
  }
}
async function repairPluginNow(p) {
  const result = await runBusy(`plugin-repair:${p.packageName}`, () => hubTools.repairPlugin({ packageName: p.packageName }))
  await loadOverview()
  if (result?.ok) toast(`「${p.packageName}」已就绪`, 'success')
  else if (result) toast(result.postinstall?.error || result.plugin?.statusError || '插件仍未就绪', 'error', 7000)
}

function selectMode(id) {
  mode.value = id
  if (id === 'plugins') scopeView.value = 'installed'
}

function openSection(modeId, scopeId) {
  if (MODES.some(item => item.id === modeId)) mode.value = modeId
  if (scopeId === 'market' || scopeId === 'installed') scopeView.value = scopeId
  else if (modeId === 'plugins') scopeView.value = 'installed'
  loadOverview().catch(() => {})
}
async function removePlugin(p) {
  const result = await runBusy(`plugin-remove:${p.packageName}`, () => hubTools.removePlugin(p.packageName))
  if (result?.ok) { toast(`已卸载「${p.packageName}」`, 'success'); await loadOverview() }
}
async function togglePlugin(p) {
  const result = await runBusy(`plugin-toggle:${p.packageName}`, () => hubTools.setPluginEnabled({ packageName: p.packageName, enabled: p.disabled }))
  if (result?.ok) await loadOverview()
}

/* MCP Connectors */

const MCP_PRESETS = [
  { label: 'Filesystem', name: 'filesystem', type: 'local', command: 'npx -y @modelcontextprotocol/server-filesystem 替换为目录路径' },
  { label: 'Memory 记忆图谱', name: 'memory', type: 'local', command: 'npx -y @modelcontextprotocol/server-memory' },
  { label: 'Fetch 网页抓取', name: 'fetch', type: 'local', command: 'uvx mcp-server-fetch' },
  { label: 'Playwright 浏览器', name: 'playwright', type: 'local', command: 'npx -y @playwright/mcp@latest' },
  { label: 'Context7 文档', name: 'context7', type: 'remote', url: 'https://mcp.context7.com/mcp' }
]

const filteredMcps = computed(() => {
  const needle = query.value.trim().toLowerCase()
  return mcpServers.value.filter(s => !needle || `${s.name} ${s.url || ''} ${(s.command || []).join(' ')}`.toLowerCase().includes(needle))
})

function fillMcpPreset(preset) {
  mcpForm.name = preset.name
  mcpForm.type = preset.type
  mcpForm.command = preset.command || ''
  mcpForm.url = preset.url || ''
  mcpForm.envText = ''
  showMcpForm.value = true
}

function parseEnvLines(text) {
  const out = {}
  for (const line of String(text || '').split(/\r?\n/)) {
    const t = line.trim()
    const idx = t.indexOf('=')
    if (!t || idx <= 0) continue
    out[t.slice(0, idx).trim()] = t.slice(idx + 1).trim()
  }
  return out
}

async function submitMcp() {
  const payload = { name: mcpForm.name.trim(), type: mcpForm.type, enabled: true }
  if (mcpForm.type === 'local') {
    if (mcpForm.command.includes('替换为目录路径')) { toast('请把命令末尾的目录占位改成真实路径再保存', 'error'); return }
    payload.command = mcpForm.command.trim()
  } else {
    payload.url = mcpForm.url.trim()
  }
  const env = parseEnvLines(mcpForm.envText)
  if (Object.keys(env).length) payload.environment = env
  const result = await runBusy('mcp-save', () => hubTools.saveMcp(payload))
  if (result) {
    mcpServers.value = result.servers || []
    showMcpForm.value = false
    mcpForm.name = ''; mcpForm.command = ''; mcpForm.url = ''; mcpForm.envText = ''
    toast(`连接器「${payload.name}」已保存`, 'success')
  }
}
async function toggleMcpServer(server) {
  const result = await runBusy(`mcp-toggle:${server.name}`, () => hubTools.toggleMcp({ name: server.name, enabled: !server.enabled }))
  if (result) mcpServers.value = result.servers || []
}
async function connectMcpNow(server) {
  const result = await runBusy(`mcp-conn:${server.name}`, () => hubTools.toggleMcp({ name: server.name, enabled: true }))
  if (result) { mcpServers.value = result.servers || []; toast(`已触发「${server.name}」连接`, 'success') }
}
async function removeMcpServer(server) {
  const result = await runBusy(`mcp-del:${server.name}`, () => hubTools.removeMcp(server.name))
  if (result) { mcpServers.value = result.servers || []; toast(`已删除连接器「${server.name}」`, 'success') }
}

/* Toolsets */

const TOOLSET_EFFECTS = [
  { value: 'default', label: '默认' },
  { value: 'allow', label: '允许' },
  { value: 'ask', label: '询问' },
  { value: 'deny', label: '拒绝' }
]
const filteredToolsets = computed(() => {
  const needle = query.value.trim().toLowerCase()
  return toolsetGroups.value.filter(g => !needle || `${g.label} ${g.description} ${g.actions.join(' ')}`.toLowerCase().includes(needle))
})
async function setToolset(group, effect) {
  const result = await runBusy(`toolset:${group.id}`, () => hubTools.setToolsetPermission({ id: group.id, effect }))
  if (result?.groups) toolsetGroups.value = result.groups
}

function openExternal(url) {
  if (url && api.hub?.openExternal) api.hub.openExternal(url).catch(() => {})
}
function onKeydown(event) {
  if (event.key === 'Escape') {
    if (detailEntry.value) detailEntry.value = null
    else if (filterPanelOpen.value) filterPanelOpen.value = false
    else if (showMcpForm.value) showMcpForm.value = false
  }
}

let unsubscribeHubToolsChange = null
onMounted(() => {
  document.addEventListener('keydown', onKeydown)
  unsubscribeHubToolsChange = api.hub?.onChanged?.(payload => {
    if (payload?.scope === 'hub-tools') loadOverview().catch(() => {})
  }) || null
  loadOverview()
  loadSkillsCatalog(false)
})
onActivated(() => { loadOverview() })
defineExpose({ refreshOverview: loadOverview, openSection })
onBeforeUnmount(() => {
  unsubscribeHubToolsChange?.()
  unsubscribeHubToolsChange = null
  document.removeEventListener('keydown', onKeydown)
  clearTimeout(noticeTimer)
  clearTimeout(pluginSearchTimer)
})

function formatCount(n) {
  return Number(n || 0).toLocaleString('en-US')
}
</script>

<template>
  <section class="bm-hub-scope cap-page" aria-label="技能与工具">
    <!-- Top bar: title + sliding tabs + actions -->
    <header class="cap-topbar">
      <div class="cap-top-left">
        <div class="cap-title-block">
          <h1>技能与工具</h1>
          </div>
        <nav ref="modeTabsRef" class="cap-mode-tabs" aria-label="技能与工具分类">
          <span class="cap-mode-thumb" :style="modeThumbStyle" aria-hidden="true"></span>
          <button v-for="tab in MODES" :key="tab.id" type="button" :class="{ on: mode === tab.id }" @click="selectMode(tab.id)">
            <span>{{ tab.label }}</span>
            <em v-if="modeCount[tab.id] !== ''" class="num">{{ modeCount[tab.id] }}</em>
          </button>
        </nav>
      </div>
    </header>

    <!-- KPI strip -->
    <div v-if="mode === 'skills'" class="cap-kpi-grid">
      <div class="cap-kpi">
        <div class="cap-kpi-head"><span>大总管已启用技能</span><i class="cap-dot ok"></i></div>
        <strong class="num">{{ skillStats.enabled }}</strong>
        </div>
      <div class="cap-kpi">
        <div class="cap-kpi-head"><span>学习沉淀</span><i class="cap-dot info"></i></div>
        <strong class="num">{{ skillStats.learned }}</strong>
        </div>
      <div class="cap-kpi">
        <div class="cap-kpi-head"><span>来自 Hermes</span><i class="cap-dot gold"></i></div>
        <strong class="num">{{ skillStats.hermes }}</strong>
        </div>
      <div class="cap-kpi">
        <div class="cap-kpi-head"><span>可发现技能库</span><i class="cap-dot"></i></div>
        <strong class="num">{{ catalogRows.length ? formatCount(skillStats.marketTotal) : '—' }}</strong>
        </div>
    </div>

    <!-- Search + filter surface -->
    <div class="cap-control-card">
      <div class="cap-control-row">
        <div class="cap-search">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4 4"/></svg>
          <span class="cap-search-tag">{{ mode === 'skills' ? '技能' : mode === 'plugins' ? '插件' : mode === 'connectors' ? '连接器' : '工具集' }}</span>
          <input
            v-model="query"
            type="search"
            :placeholder="mode === 'skills' ? '搜索技能' : mode === 'plugins' ? '搜索插件' : mode === 'connectors' ? '搜索连接器' : '搜索工具集'"
            aria-label="搜索"
          />
          <button v-if="query" type="button" class="cap-search-clear" aria-label="清空搜索" @click="query = ''">×</button>
        </div>

        <div v-if="mode === 'skills' || mode === 'plugins'" class="cap-seg2" role="tablist" aria-label="市场或已安装">
          <span class="cap-seg2-thumb" :class="{ right: scopeView === 'installed' }" aria-hidden="true"></span>
          <button type="button" :class="{ on: scopeView === 'market' }" @click="scopeView = 'market'">{{ mode === 'skills' ? '发现市场' : '插件市场' }}</button>
          <button type="button" :class="{ on: scopeView === 'installed' }" @click="scopeView = 'installed'">已安装 <em class="num">{{ mode === 'skills' ? skillStats.enabled : installedPlugins.length }}</em></button>
        </div>

        <div v-if="mode === 'skills' && scopeView === 'market'" class="cap-control-right">
          <select v-model="sortBy" class="cap-select" aria-label="排序方式">
            <option value="featured">精选优先</option>
            <option value="name">按名称</option>
            <option value="source">按来源</option>
          </select>
          <button type="button" class="cap-btn ghost sm" @click="hubTools.openSkillsDir('hub')">技能目录</button>
        </div>
        <div v-else-if="mode === 'skills' && scopeView === 'installed'" class="cap-control-right">
          <button type="button" class="cap-btn ghost sm" @click="hubTools.openSkillsDir('learning')">学习技能目录</button>
        </div>
        <div v-else-if="mode === 'plugins'" class="cap-control-right">
          <form class="cap-manual" @submit.prevent="installPluginSpec(manualPluginSpec)">
            <input v-model="manualPluginSpec" type="text" placeholder="手动输入 npm 包名…" aria-label="手动安装 npm 插件" />
            <button type="submit" class="cap-btn primary sm">安装</button>
          </form>
        </div>
        <div v-else-if="mode === 'connectors'" class="cap-control-right">
          <button type="button" class="cap-btn primary" @click="showMcpForm = !showMcpForm">{{ showMcpForm ? '收起表单' : '+ 添加连接器' }}</button>
        </div>
      </div>

      <!-- Skills filter chips -->
      <div v-if="mode === 'skills' && scopeView === 'market'" class="cap-filter-row">
        <div ref="facetTabsRef" class="cap-mini-tabs">
          <span class="cap-mode-thumb" :style="facetThumbStyle" aria-hidden="true"></span>
          <button type="button" :class="{ on: facetKind === 'category' }" @click="facetKind = 'category'">分类</button>
          <button type="button" :class="{ on: facetKind === 'source' }" @click="facetKind = 'source'">来源</button>
        </div>
        <button type="button" class="cap-chip" :class="{ active: !selectedCategories.length && !selectedSources.length }" @click="clearSkillFilters">全部</button>
        <template v-if="facetKind === 'category'">
          <button
            v-for="c in hotCategories"
            :key="c.key"
            type="button"
            class="cap-chip"
            :class="{ active: c.values.some(v => selectedCategories.includes(v)) }"
            @click="toggleCategoryValues(c.values)"
          >{{ c.label }}</button>
          <button type="button" class="cap-chip more" @click="filterPanelOpen = !filterPanelOpen">+{{ Math.max(0, categoryGrouping.total - hotCategories.length) }}</button>
        </template>
        <template v-else>
          <button v-for="s in hotSources" :key="s.value" type="button" class="cap-chip" :class="{ active: selectedSources.includes(s.value) }" @click="toggleSource(s.value)">{{ s.label }}</button>
          <button type="button" class="cap-chip more" @click="filterPanelOpen = !filterPanelOpen">+{{ Math.max(0, sourceOptions.length - hotSources.length) }}</button>
        </template>
        <button type="button" class="cap-btn ghost sm cap-filter-end" @click="filterPanelOpen = !filterPanelOpen">筛选条件</button>
      </div>

      <!-- Plugin filter chips -->
      <div v-if="mode === 'plugins' && scopeView === 'market'" class="cap-filter-row">
        <button v-for="cat in PLUGIN_CATEGORIES" :key="cat.key" type="button" class="cap-chip" :class="{ active: pluginCategory === cat.key }" @click="pluginCategory = cat.key">{{ cat.label }}</button>
        </div>

      <!-- Expanded filter panel -->
      <div v-if="filterPanelOpen && mode === 'skills'" class="cap-filter-panel">
        <div v-if="facetKind === 'category'" class="cap-cat-groups">
          <div v-for="group in categoryGrouping.groups" :key="group.label" class="cap-cat-group">
            <label class="cap-cat-head">
              <input
                type="checkbox"
                :checked="categoryCheckState(group.values, selectedCategories) === 'checked'"
                :indeterminate="categoryCheckState(group.values, selectedCategories) === 'mixed'"
                @change="toggleCategoryValues(group.values)"
              />
              <strong>{{ group.label }}</strong>
              <span class="num">{{ group.count }}</span>
            </label>
            <div class="cap-cat-items">
              <button
                v-for="c in group.categories"
                :key="c.key"
                type="button"
                class="cap-cat-item"
                :class="{ on: c.values.every(v => selectedCategories.includes(v)) }"
                @click="toggleCategoryValues(c.values)"
              ><span>{{ c.label }}</span><em class="num">{{ c.count }}</em></button>
            </div>
          </div>
        </div>
        <div v-else class="cap-source-items">
          <label v-for="s in sourceOptions" :key="s.value" class="cap-source-item" :class="{ on: selectedSources.includes(s.value) }">
            <input type="checkbox" :checked="selectedSources.includes(s.value)" @change="toggleSource(s.value)" />
            <span>{{ s.label }}</span><em class="num">{{ s.count }}</em>
          </label>
        </div>
        <div class="cap-panel-foot">
          <button type="button" class="cap-btn ghost sm" @click="clearSkillFilters">清空选择</button>
          <button type="button" class="cap-btn primary sm" @click="filterPanelOpen = false">完成</button>
        </div>
      </div>
    </div>

    <!-- MCP form -->
    <div v-if="mode === 'connectors' && showMcpForm" class="cap-panel-card">
      <div class="cap-panel-head"><h2>添加 MCP 连接器</h2></div>
      <div class="cap-preset-row">
        <button v-for="preset in MCP_PRESETS" :key="preset.name" type="button" class="cap-chip" @click="fillMcpPreset(preset)">{{ preset.label }}</button>
      </div>
      <div class="cap-form-grid">
        <label><span>名称</span><input v-model="mcpForm.name" type="text" placeholder="例如 memory" class="cap-input" /></label>
        <label><span>类型</span>
          <select v-model="mcpForm.type" class="cap-input">
            <option value="local">本地命令（stdio）</option>
            <option value="remote">远程地址（HTTP）</option>
          </select>
        </label>
      </div>
      <label v-if="mcpForm.type === 'local'" class="cap-field"><span>启动命令</span><input v-model="mcpForm.command" type="text" class="cap-input mono" placeholder="npx -y @modelcontextprotocol/server-memory" /></label>
      <label v-else class="cap-field"><span>URL</span><input v-model="mcpForm.url" type="text" class="cap-input mono" placeholder="https://…/mcp" /></label>
      <label v-if="mcpForm.type === 'local'" class="cap-field"><span>环境变量（可选，每行 KEY=VALUE）</span><textarea v-model="mcpForm.envText" rows="2" class="cap-input mono" placeholder="API_KEY=…"></textarea></label>
      <div class="cap-form-actions">
        <button type="button" class="cap-btn ghost" @click="showMcpForm = false">取消</button>
        <button type="button" class="cap-btn primary" :disabled="isBusy('mcp-save')" @click="submitMcp">{{ isBusy('mcp-save') ? '保存中…' : '保存并连接' }}</button>
      </div>
    </div>

    <p v-if="pluginsError && mode === 'plugins' && scopeView === 'market'" class="cap-note-line error">{{ pluginsError }}</p>

    <!-- ================= SKILLS MARKET ================= -->
    <template v-if="mode === 'skills' && scopeView === 'market'">
      <div v-if="!isFilteringSkills" class="cap-stack">
        <section class="cap-section">
          <div class="cap-section-head">
            <h2>Discover 技能</h2>
            </div>

          <div v-if="catalogLoading && !featuredSkills.length" class="cap-skeleton"></div>
          <div v-else-if="catalogError" class="cap-empty-card">
            <p>{{ catalogError }}</p>
            <button type="button" class="cap-btn primary sm" @click="loadSkillsCatalog(true)">重新加载</button>
          </div>
          <div v-else-if="activeHeroSkill" class="cap-featured-card">
            <div class="cap-featured-left">
              <div class="cap-glyph-tile" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l2.4 5.6L20 11l-5.6 2.4L12 19l-2.4-5.6L4 11l5.6-2.4Z"/><circle cx="19" cy="5" r="1.5" fill="currentColor" stroke="none"/></svg>
              </div>
              <div class="cap-featured-copy">
                <p class="cap-eyebrow">{{ activeHeroSkill.author || activeHeroSkill.source }}<template v-if="activeHeroSkill.author"> · {{ sourceDisplayLabel(activeHeroSkill.source) }}</template></p>
                <h3>{{ activeHeroSkill.name }}</h3>
                <p class="cap-featured-desc">{{ activeHeroSkill.description }}</p>
                <div class="cap-tag-row">
                  <span class="cap-tag">{{ sourceDisplayLabel(activeHeroSkill.source) }}</span>
                  <span v-if="activeHeroSkill.version" class="cap-tag">v{{ activeHeroSkill.version }}</span>
                  <span class="cap-tag">{{ activeHeroSkill.categoryLabel }}</span>
                  <button v-if="activeHeroSkill.sourceUrl || activeHeroSkill.docsUrl" type="button" class="cap-text-btn" @click="openExternal(activeHeroSkill.sourceUrl || activeHeroSkill.docsUrl)">来源 ↗</button>
                </div>
              </div>
            </div>
            <div class="cap-featured-actions">
              <span v-if="matchInstalledSkill(activeHeroSkill)" class="cap-status-tag ok">✓ 已安装</span>
              <button v-else type="button" class="cap-btn primary" :disabled="isBusy(`skill-install:${activeHeroSkill.id}`)" @click="installSkill(activeHeroSkill)">
                {{ isBusy(`skill-install:${activeHeroSkill.id}`) ? '安装中…' : '+ 安装' }}
              </button>
              <div class="cap-hero-nav">
                <button type="button" class="cap-pill-arrow" aria-label="上一个精选" @click="heroIndex = (heroIndex - 1 + featuredSkills.length) % featuredSkills.length">‹</button>
                <div class="cap-dots">
                  <button v-for="(item, i) in featuredSkills" :key="item.id" type="button" :class="{ on: i === heroIndex % featuredSkills.length }" :aria-label="`精选 ${i + 1}`" @click="heroIndex = i"></button>
                </div>
                <button type="button" class="cap-pill-arrow" aria-label="下一个精选" @click="heroIndex = (heroIndex + 1) % featuredSkills.length">›</button>
              </div>
            </div>
          </div>
        </section>

        <section v-for="shelf in skillShelves" :key="shelf.key" class="cap-section">
          <div class="cap-section-head">
            <div class="cap-shelf-title">
              <h3>{{ shelf.title }}</h3>
              </div>
            <button type="button" class="cap-text-btn" @click="viewCategory(shelf.categoryRaw)">查看全部 →</button>
          </div>
          <div class="cap-grid cols-4">
            <article v-for="(entry, i) in shelf.items" :key="entry.id" class="cap-card" :style="{ '--i': i }" @click="detailEntry = entry">
              <div class="cap-card-top">
                <span class="cap-tag">{{ entry.categoryLabel || sourceDisplayLabel(entry.source) }}</span>
                <button
                  v-if="!matchInstalledSkill(entry)"
                  type="button"
                  class="cap-plus-btn"
                  :disabled="isBusy(`skill-install:${entry.id}`)"
                  :title="isBusy(`skill-install:${entry.id}`) ? '安装中…' : '安装技能'"
                  aria-label="安装技能"
                  @click.stop="installSkill(entry)"
                >{{ isBusy(`skill-install:${entry.id}`) ? '·' : '+' }}</button>
                <span v-else class="cap-check-badge" title="已安装">✓</span>
              </div>
              <h4>{{ entry.name }}</h4>
              <p class="cap-desc">{{ entry.description }}</p>
              <div class="cap-card-meta"><span>{{ sourceDisplayLabel(entry.source) }}</span><span v-if="entry.version">v{{ entry.version }}</span></div>
            </article>
          </div>
        </section>
      </div>

      <div v-else class="cap-section">
        <div class="cap-section-head">
          <div class="cap-shelf-title">
            <h3>筛选结果</h3>
            <span>{{ selectedCategoryLabels.length ? selectedCategoryLabels.join('、') : '全部匹配技能' }}</span>
          </div>
          <button type="button" class="cap-text-btn" @click="clearSkillFilters">清除筛选</button>
        </div>
        <div class="cap-count-line">找到 <strong class="num">{{ formatCount(filteredSkillRows.length) }}</strong> 个技能</div>
        <div class="cap-grid cols-4">
          <article v-for="(entry, i) in filteredSkillRows.slice(0, page * PAGE_SIZE)" :key="entry.id" class="cap-card" :style="{ '--i': i % 16 }" @click="detailEntry = entry">
            <div class="cap-card-top">
              <span class="cap-tag">{{ entry.categoryLabel || sourceDisplayLabel(entry.source) }}</span>
              <button v-if="!matchInstalledSkill(entry)" type="button" class="cap-plus-btn" :disabled="isBusy(`skill-install:${entry.id}`)" title="安装技能" @click.stop="installSkill(entry)">{{ isBusy(`skill-install:${entry.id}`) ? '·' : '+' }}</button>
              <span v-else class="cap-check-badge" title="已安装">✓</span>
            </div>
            <h4>{{ entry.name }}</h4>
            <p class="cap-desc">{{ entry.description }}</p>
            <div class="cap-card-meta"><span>{{ sourceDisplayLabel(entry.source) }}</span><span v-if="entry.version">v{{ entry.version }}</span></div>
          </article>
        </div>
        <div v-if="!filteredSkillRows.length" class="cap-empty-card"><p>没有匹配的技能</p><button type="button" class="cap-btn ghost sm" @click="clearSkillFilters">清除筛选</button></div>
        <div v-else-if="filteredSkillRows.length > page * PAGE_SIZE" class="cap-more-row">
          <button type="button" class="cap-btn ghost sm" @click="page++">加载更多（{{ Math.min(page * PAGE_SIZE, filteredSkillRows.length) }} / {{ filteredSkillRows.length }}）</button>
        </div>
      </div>
    </template>

    <!-- ================= SKILLS INSTALLED ================= -->
    <div v-else-if="mode === 'skills' && scopeView === 'installed'" class="cap-section">
      <div class="cap-section-head">
        <div class="cap-shelf-title"><h3>已安装技能</h3></div>
        <button type="button" class="cap-text-btn" @click="syncHermes">从 Hermes 补拉新技能</button>
      </div>
      <div v-if="loadingOverview" class="cap-empty-card"><p>正在读取…</p></div>
      <div v-else-if="!filteredInstalledSkills.length" class="cap-empty-card"><p>没有匹配的技能</p></div>
      <div v-else class="cap-grid cols-3">
        <article v-for="skill in filteredInstalledSkills" :key="`${skill.kind}:${skill.id}`" class="cap-card installed" :class="{ 'is-off': !skill.enabled }">
          <div class="cap-card-top">
            <span class="cap-tag" :class="{ 'tag-ok': skill.origin === 'learning', 'tag-info': skill.origin === 'market' }">{{ skill.originLabel }}</span>
            <div class="cap-top-actions">
              <label class="cap-toggle" title="为大总管启用 / 停用">
                <input type="checkbox" :checked="skill.enabled" :disabled="isBusy(`skill-toggle:${skill.kind}:${skill.id}`)" @change="toggleSkill(skill)" />
                <span class="cap-toggle-track"></span>
              </label>
              <button type="button" class="cap-icon-x ember" title="移除" :aria-label="`移除 ${skill.title || skill.name}`" :disabled="isBusy(`skill-del:${skill.kind}:${skill.id}`)" @click="removeSkill(skill)">
                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>
              </button>
            </div>
          </div>
          <h4>{{ skill.title || skill.name }}</h4>
          <p v-if="skill.title" class="cap-mono">{{ skill.name }}</p>
          <p class="cap-desc">{{ skill.description || '（无描述）' }}</p>
        </article>
      </div>
    </div>

    <!-- ================= PLUGINS MARKET ================= -->
    <template v-if="mode === 'plugins' && scopeView === 'market'">
      <section v-if="!query && pluginCategory === 'all' && activeHeroPlugin" class="cap-section">
        <div class="cap-section-head"><h2>Discover 插件</h2></div>
        <div class="cap-featured-card">
          <div class="cap-featured-left">
            <div class="cap-glyph-tile" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M8 4h8v5h4v6h-4v5H8v-5H4V9h4Z"/></svg>
            </div>
            <div class="cap-featured-copy">
              <p class="cap-eyebrow">{{ activeHeroPlugin.author || 'npm' }} · OpenCode Plugin</p>
              <h3 class="mono">{{ activeHeroPlugin.name }}</h3>
              <p class="cap-featured-desc">{{ activeHeroPlugin.description }}</p>
              <div class="cap-tag-row">
                <span class="cap-tag">v{{ activeHeroPlugin.version }}</span>
                <button type="button" class="cap-text-btn" @click="openExternal(activeHeroPlugin.npmUrl)">npm 主页 ↗</button>
              </div>
            </div>
          </div>
          <div class="cap-featured-actions">
            <span v-if="installedPluginByName.has(activeHeroPlugin.name.toLowerCase())" class="cap-status-tag ok">✓ 已配置</span>
            <button v-else type="button" class="cap-btn primary" :disabled="isBusy(`plugin-install:${activeHeroPlugin.name}`)" @click="installPluginSpec(activeHeroPlugin.name)">{{ isBusy(`plugin-install:${activeHeroPlugin.name}`) ? '安装中…' : '+ 安装' }}</button>
            <div class="cap-hero-nav">
              <button type="button" class="cap-pill-arrow" aria-label="上一个插件" @click="heroIndex = (heroIndex - 1 + featuredPlugins.length) % featuredPlugins.length">‹</button>
              <div class="cap-dots"><button v-for="(item, i) in featuredPlugins" :key="item.id" type="button" :class="{ on: i === heroIndex % featuredPlugins.length }" @click="heroIndex = i"></button></div>
              <button type="button" class="cap-pill-arrow" aria-label="下一个插件" @click="heroIndex = (heroIndex + 1) % featuredPlugins.length">›</button>
            </div>
          </div>
        </div>
      </section>

      <div v-if="pluginsLoading && !pluginsRows.length" class="cap-empty-card"><p>正在从 npm registry 获取 OpenCode 插件…</p></div>
      <div v-else class="cap-grid cols-4">
        <article v-for="(row, i) in filteredPluginRows.slice(0, page * 24)" :key="row.id" class="cap-card" :style="{ '--i': i % 16 }">
          <div class="cap-card-top">
            <span class="cap-tag">v{{ row.version }}</span>
            <button v-if="!installedPluginByName.has(row.name.toLowerCase())" type="button" class="cap-plus-btn" :disabled="isBusy(`plugin-install:${row.name}`)" title="安装到 OpenCode" @click="installPluginSpec(row.name)">{{ isBusy(`plugin-install:${row.name}`) ? '·' : '+' }}</button>
            <span v-else class="cap-check-badge" title="已配置">✓</span>
          </div>
          <h4 class="mono" :title="row.name">{{ row.name }}</h4>
          <p class="cap-desc">{{ row.description || '（无简介）' }}</p>
          <div class="cap-card-meta">
            <button type="button" class="cap-text-btn" @click="openExternal(row.npmUrl)">npm ↗</button>
            <span>{{ row.author.slice(0, 20) }}</span>
          </div>
        </article>
      </div>
      <div v-if="!pluginsLoading && !filteredPluginRows.length" class="cap-empty-card"><p>没有匹配的插件</p></div>
      <div v-else-if="filteredPluginRows.length > page * 24" class="cap-more-row">
        <button type="button" class="cap-btn ghost sm" @click="page++">加载更多（{{ Math.min(page * 24, filteredPluginRows.length) }} / {{ filteredPluginRows.length }}）</button>
      </div>
    </template>

    <!-- ================= PLUGINS INSTALLED ================= -->
    <div v-else-if="mode === 'plugins' && scopeView === 'installed'" class="cap-section">
      <div class="cap-section-head"><div class="cap-shelf-title"><h3>已配置 OpenCode 插件</h3></div></div>
      <div v-if="!filteredInstalledPlugins.length" class="cap-empty-card"><p>尚未配置第三方 OpenCode 插件</p></div>
      <div v-else class="cap-grid cols-2">
        <article v-for="p in filteredInstalledPlugins" :key="p.packageName" class="cap-card installed">
          <div class="cap-card-top">
            <span class="cap-tag" :class="{ 'tag-ok': p.ready && !p.disabled, 'tag-warn': !p.ready && !p.disabled }">{{ p.disabled ? '已禁用' : (p.ready ? '运行中' : (p.runtime ? '未就绪' : '已写入配置')) }}</span>
            <label class="cap-toggle">
              <input type="checkbox" :checked="!p.disabled" :disabled="isBusy(`plugin-toggle:${p.packageName}`)" @change="togglePlugin(p)" />
              <span class="cap-toggle-track"></span>
            </label>
          </div>
          <div class="cap-plugin-title-row"><PluginGlyph :icon="p.icon || ''" :kind="pluginGlyphKind(p.packageName || p.label)" :size="28" /><h4 class="mono" :title="p.packageName">{{ p.label || p.packageName }}</h4></div>
          <p v-if="p.shortDescription" class="cap-desc">{{ p.shortDescription }}</p>
          <p v-if="!p.disabled && p.statusError" class="cap-error-text" :title="p.statusError">{{ p.statusError }}</p>
          <p v-else-if="!p.disabled && p.runtime?.error" class="cap-error-text">{{ p.runtime.error }}</p>
          <p v-if="p.runtime?.version" class="cap-desc">v{{ p.runtime.version }}</p>
          <div class="cap-card-meta">
            <span v-if="p.builtinOffice" class="cap-mono">内置办公插件</span>
            <span v-else class="cap-mono" :title="p.spec">{{ p.spec }}</span>
            <div class="cap-inline-actions">
              <button v-if="!p.disabled" type="button" class="cap-text-btn" :disabled="isBusy(`plugin-repair:${p.packageName}`)" @click="repairPluginNow(p)">{{ isBusy(`plugin-repair:${p.packageName}`) ? '修复中…' : '重试' }}</button>
              <button v-if="!p.builtinOffice" type="button" class="cap-text-btn ember" :disabled="isBusy(`plugin-remove:${p.packageName}`)" @click="removePlugin(p)">卸载</button>
            </div>
          </div>
        </article>
      </div>
    </div>

    <!-- ================= MCP ================= -->
    <div v-if="mode === 'connectors'" class="cap-grid cols-3">
      <article v-for="server in filteredMcps" :key="server.name" class="cap-card installed">
        <div class="cap-card-top">
          <span class="cap-tag" :class="{ 'tag-info': server.managedBy === 'plugin' }">{{ server.managedBy === 'plugin' ? '插件提供' : (server.builtin ? '应用内置' : (server.type === 'remote' ? '远程 MCP' : '本地 MCP')) }}</span>
          <label class="cap-toggle" :title="server.builtin ? (server.enabled ? '对大总管停用（不影响项目 AI）' : '为大总管启用') : (server.enabled ? '停用（仅大总管）' : '启用（仅大总管）')">
            <input type="checkbox" :checked="server.enabled" :disabled="isBusy(`mcp-toggle:${server.name}`)" @change="toggleMcpServer(server)" />
            <span class="cap-toggle-track"></span>
          </label>
        </div>
        <h4>{{ server.name }}</h4>
        <p v-if="server.managedBy === 'plugin' && !(server.command || []).length" class="cap-mono">由插件注册</p>
        <p v-else class="cap-mono cap-ellipsis" :title="server.type === 'remote' ? server.url : (server.command || []).join(' ')">{{ server.type === 'remote' ? server.url : (server.command || []).join(' ') }}</p>
        <p v-if="server.runtime?.error" class="cap-error-text" :title="server.runtime.error">{{ server.runtime.error }}</p>
        <div class="cap-card-meta">
          <span class="cap-state-label"><i class="cap-dot" :class="!server.enabled ? 'gold' : (server.runtime?.status === 'failed' ? 'bad' : (server.runtime?.status === 'connected' ? 'ok' : 'info'))"></i>{{ !server.enabled ? '已停用' : (server.runtime?.status || '已配置') }}</span>
          <div class="cap-inline-actions">
            <button v-if="server.enabled" type="button" class="cap-text-btn" :disabled="isBusy(`mcp-conn:${server.name}`)" @click="connectMcpNow(server)">连接</button>
            <button v-if="!server.builtin && server.managedBy !== 'plugin'" type="button" class="cap-text-btn ember" :disabled="isBusy(`mcp-del:${server.name}`)" @click="removeMcpServer(server)">删除</button>
          </div>
        </div>
      </article>
      <div v-if="!filteredMcps.length" class="cap-empty-card span-all"><p>没有匹配的连接器</p></div>
    </div>

    <!-- ================= TOOLSETS ================= -->
    <div v-if="mode === 'toolsets'" class="cap-grid cols-3">
      <article v-for="group in filteredToolsets" :key="group.id" class="cap-card installed">
        <div class="cap-card-top">
          <span class="cap-mono">{{ group.actions.join(' · ') }}</span>
          <span v-if="group.effect === 'mixed'" class="cap-tag">部分自定义</span>
        </div>
        <h4>{{ group.label }}</h4>
        <p class="cap-desc">{{ group.description }}</p>
        <div class="cap-toolset-seg" role="radiogroup" :aria-label="`${group.label} 权限`">
          <button
            v-for="opt in TOOLSET_EFFECTS"
            :key="opt.value"
            type="button"
            :class="{ on: group.effect === opt.value, danger: opt.value === 'deny' && group.effect === 'deny' }"
            :disabled="isBusy(`toolset:${group.id}`)"
            @click="setToolset(group, opt.value)"
          >{{ opt.label }}</button>
        </div>
      </article>
      <div v-if="!filteredToolsets.length" class="cap-empty-card span-all"><p>没有匹配的工具集</p></div>
    </div>

    <!-- Detail modal -->
    <Teleport to="body">
      <Transition name="cap-modal-anim">
        <div v-if="detailEntry" class="cap-modal-backdrop" @click.self="detailEntry = null">
          <div class="cap-modal" role="dialog" aria-modal="true" aria-label="技能详情">
            <div class="cap-modal-head">
              <div class="cap-shelf-title">
                <h3>{{ detailEntry.name }}</h3>
                <span>{{ sourceDisplayLabel(detailEntry.source) }}<template v-if="detailEntry.author"> · {{ detailEntry.author }}</template></span>
              </div>
              <button type="button" class="cap-icon-pill" aria-label="关闭" @click="detailEntry = null">×</button>
            </div>
            <div class="cap-modal-body">
              <p class="cap-modal-desc">{{ detailEntry.description }}</p>
              <p v-if="detailEntry.overview" class="cap-modal-overview">{{ detailEntry.overview }}</p>
              <div v-if="detailEntry.tags?.length" class="cap-tag-row"><span v-for="tag in detailEntry.tags" :key="tag" class="cap-tag">{{ tag }}</span></div>
              <p class="cap-mono">分类：{{ detailEntry.categoryLabel }} · 标识：{{ detailEntry.installIdentifier || detailEntry.identifier || detailEntry.name }}</p>
            </div>
            <div class="cap-modal-foot">
              <button v-if="detailEntry.sourceUrl || detailEntry.docsUrl" type="button" class="cap-btn ghost sm" @click="openExternal(detailEntry.sourceUrl || detailEntry.docsUrl)">查看来源 ↗</button>
              <span class="cap-flex-1"></span>
              <button type="button" class="cap-btn ghost sm" @click="detailEntry = null">关闭</button>
              <button v-if="!matchInstalledSkill(detailEntry)" type="button" class="cap-btn primary sm" :disabled="isBusy(`skill-install:${detailEntry.id}`)" @click="installSkill(detailEntry)">{{ isBusy(`skill-install:${detailEntry.id}`) ? '安装中…' : '+ 安装到大总管' }}</button>
              <span v-else class="cap-status-tag ok">✓ 已安装</span>
            </div>
          </div>
        </div>
      </Transition>
    </Teleport>

    <Transition name="cap-toast">
      <div v-if="notice.text" class="cap-toast" :class="`is-${notice.kind}`" role="status">{{ notice.text }}</div>
    </Transition>
  </section>
</template>

<style scoped>
.cap-page, .cap-modal {
  --font-ui: 'Inter', -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'PingFang SC', 'Hiragino Sans GB', 'Helvetica Neue', Arial, sans-serif;
  --bg: #ffffff;
  --surface: #f7f7f6;
  --surface-2: #f1f1f0;
  --surface-3: #ecebe7;
  --ink: #17181a;
  --ink-2: #3c3b37;
  --ink-3: #5c5b56;
  --ink-4: #6f6e68;
  --ink-5: #85847e;
  --edge: rgba(23, 24, 26, 0.08);
  --edge-strong: rgba(23, 24, 26, 0.14);
  --line-soft: rgba(23, 24, 26, 0.055);
  --ok: #15803d;
  --ember: #b8431c;
  --gold: #8a6a25;
  --info: #3f4fc4;
  --ok-soft: #e9f5ee;
  --ember-soft: #fbeee8;
  --gold-soft: #f8f1e2;
  --info-soft: #eef1ff;
  --r-card: 15px;
  --r-kpi: 13px;
  --r-inner: 12px;
  --r-pill: 999px;
}
.cap-page {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-height: 100%;
  padding: 24px;
  background: var(--bg);
  color: var(--ink);
  font-family: var(--font-ui);
  font-size: 12.5px;
  line-height: 1.45;
  -webkit-font-smoothing: antialiased;
  box-sizing: border-box;
}
.cap-page *, .cap-page *::before, .cap-page *::after { box-sizing: border-box; }
.cap-page button, .cap-page input, .cap-page select, .cap-page textarea { font-family: inherit; color: inherit; }
.cap-page button { cursor: pointer; }
.cap-page button:disabled { cursor: default; }
.num { font-variant-numeric: tabular-nums; }
.mono, .cap-mono { font-family: ui-monospace, 'SFMono-Regular', Menlo, monospace; font-size: 11px; color: var(--ink-4); }

/* Top bar */
.cap-topbar { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
.cap-top-left, .cap-top-actions { display: flex; align-items: center; gap: 12px; }
.cap-top-actions { gap: 8px; }
.cap-title-block { display: flex; flex-direction: column; gap: 4px; }
.cap-title-block h1 { margin: 0; font-size: 16px; font-weight: 600; letter-spacing: -0.02em; color: var(--ink); }
.cap-title-block p { margin: 0; font-size: 10.5px; color: var(--ink-5); }

.cap-icon-pill { display: grid; place-items: center; width: 32px; height: 32px; padding: 0; border: 1px solid var(--edge); border-radius: 50%; background: var(--bg); color: var(--ink-3); transition: background 160ms ease, transform 200ms cubic-bezier(.34,1.56,.64,1); }
.cap-icon-pill:hover { background: var(--surface); color: var(--ink); }
.cap-icon-pill:active { transform: scale(.92); }
.cap-icon-pill svg { width: 15px; height: 15px; }

.cap-mode-tabs { position: relative; display: flex; align-items: center; gap: 4px; padding: 4px; border-radius: var(--r-pill); background: var(--surface); border: 1px solid var(--edge); }
.cap-mode-tabs button { position: relative; z-index: 1; display: inline-flex; align-items: center; gap: 4px; height: 28px; padding: 0 12px; border: 0; border-radius: var(--r-pill); background: transparent; color: var(--ink-3); font-size: 12px; font-weight: 500; transition: color 160ms ease; }
.cap-mode-tabs button:hover { color: var(--ink); }
.cap-mode-tabs button.on { color: var(--ink); font-weight: 600; }
.cap-mode-tabs button em { font-style: normal; font-size: 10px; color: var(--ink-5); }
.cap-mode-thumb { position: absolute; left: 0; top: 0; z-index: 0; border-radius: var(--r-pill); background: #fff; box-shadow: 0 1px 3px rgba(23,24,26,.08), 0 0 0 1px var(--edge); pointer-events: none; transition: transform 260ms cubic-bezier(.22,1,.36,1), width 260ms cubic-bezier(.22,1,.36,1), height 260ms cubic-bezier(.22,1,.36,1), opacity 160ms ease; }

/* KPI strip */
.cap-kpi-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 16px; }
.cap-kpi { display: flex; flex-direction: column; gap: 4px; padding: 12px 16px; border-radius: var(--r-kpi); background: var(--surface); border: 1px solid var(--edge); min-width: 0; transition: background 160ms ease, border-color 160ms ease; }
.cap-kpi:hover { background: var(--surface-2); border-color: var(--edge-strong); }
.cap-kpi-head { display: flex; align-items: center; justify-content: space-between; font-size: 10.5px; color: var(--ink-4); }
.cap-kpi strong { font-size: 21px; font-weight: 500; letter-spacing: -0.03em; color: var(--ink); line-height: 1.2; }
.cap-kpi small { font-size: 10px; color: var(--ink-5); }

.cap-dot { display: inline-block; width: 6px; height: 6px; border-radius: 50%; background: var(--ink-5); flex: none; }
.cap-dot.ok { background: var(--ok); }
.cap-dot.info { background: var(--info); }
.cap-dot.gold { background: var(--gold); }
.cap-dot.bad { background: var(--bm-accent-red, #b42318); }

/* Control card */
.cap-control-card { display: flex; flex-direction: column; gap: 12px; padding: 12px 16px; border-radius: var(--r-card); background: var(--bg); border: 1px solid var(--edge); box-shadow: 0 1px 2px rgba(23,24,26,.02); }
.cap-control-row { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.cap-search { flex: 1 1 320px; display: flex; align-items: center; gap: 8px; height: 34px; padding: 0 12px; border-radius: var(--r-pill); background: var(--surface); border: 1px solid var(--edge); transition: border-color 160ms ease, background 160ms ease, box-shadow 160ms ease; }
.cap-search:focus-within { background: var(--bg); border-color: var(--ink-4); box-shadow: 0 0 0 3px rgba(23,24,26,.05); }
.cap-search svg { width: 15px; height: 15px; color: var(--ink-5); flex: none; }
.cap-search-tag { font-size: 10px; color: var(--ink-4); padding: 4px 8px; border-radius: var(--r-pill); background: var(--surface-2); flex: none; }
.cap-search input { flex: 1; min-width: 0; border: 0; outline: none; background: transparent; font-size: 12px; color: var(--ink); }
.cap-search input::placeholder { color: var(--ink-5); }
.cap-search-clear { border: 0; background: transparent; color: var(--ink-5); font-size: 15px; padding: 0 4px; }
.cap-control-right { display: flex; align-items: center; gap: 8px; }

.cap-seg2 { position: relative; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); padding: 4px; border-radius: var(--r-pill); background: var(--surface-2); border: 1px solid var(--edge); min-width: 216px; }
.cap-seg2 button { position: relative; z-index: 1; height: 26px; padding: 0 12px; border: 0; border-radius: var(--r-pill); background: transparent; color: var(--ink-3); font-size: 11.5px; font-weight: 500; transition: color 160ms ease; }
.cap-seg2 button.on { color: var(--ink); font-weight: 600; }
.cap-seg2 button em { font-style: normal; font-size: 10px; color: var(--ink-5); }
.cap-seg2-thumb { position: absolute; left: 3px; top: 3px; bottom: 3px; width: calc((100% - 6px) / 2); border-radius: var(--r-pill); background: #fff; box-shadow: 0 1px 3px rgba(23,24,26,.08); transition: transform 260ms cubic-bezier(.22,1,.36,1); }
.cap-seg2-thumb.right { transform: translateX(100%); }

.cap-select { height: 30px; padding: 0 12px; border-radius: var(--r-pill); border: 1px solid var(--edge); background: var(--bg); color: var(--ink-2); font-size: 11.5px; outline: none; }

/* Buttons */
.cap-btn { display: inline-flex; align-items: center; justify-content: center; gap: 4px; height: 30px; padding: 0 12px; border-radius: var(--r-pill); border: 1px solid transparent; font-size: 11.5px; font-weight: 500; white-space: nowrap; transition: background 160ms ease, transform 200ms cubic-bezier(.34,1.56,.64,1), border-color 160ms ease, opacity 160ms ease; }
.cap-btn:active:not(:disabled) { transform: scale(.95); }
.cap-btn.primary { background: var(--bm-primary); color: #ffffff; border-color: var(--bm-primary); }
.cap-btn.primary:hover:not(:disabled) { background: var(--bm-primary-hover); border-color: var(--bm-primary-hover); }
.cap-btn.ghost { background: var(--bg); color: var(--ink-2); border-color: var(--edge); }
.cap-btn.ghost:hover:not(:disabled) { background: var(--surface); border-color: var(--edge-strong); color: var(--ink); }
.cap-btn.sm { height: 25px; padding: 0 8px; font-size: 10.5px; }
.cap-btn:disabled { opacity: .5; }

.cap-filter-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.cap-mini-tabs { position: relative; display: flex; align-items: center; padding: 4px; border-radius: var(--r-pill); background: var(--surface); border: 1px solid var(--edge); margin-right: 4px; }
.cap-mini-tabs button { position: relative; z-index: 1; height: 24px; padding: 0 8px; border: 0; border-radius: var(--r-pill); background: transparent; color: var(--ink-4); font-size: 11px; }
.cap-mini-tabs button.on { color: var(--ink); font-weight: 600; }
.cap-mini-tabs .cap-mode-thumb { border: 1px solid var(--edge); box-shadow: none; }

.cap-chip { height: 26px; padding: 0 12px; border-radius: var(--r-pill); border: 1px solid var(--edge); background: var(--bg); color: var(--ink-3); font-size: 11px; transition: background 140ms ease, color 140ms ease, border-color 140ms ease, transform 180ms cubic-bezier(.34,1.56,.64,1); }
.cap-chip:hover { background: var(--surface); color: var(--ink); }
.cap-chip:active { transform: scale(.95); }
.cap-chip.active { background: var(--bm-primary); border-color: var(--bm-primary); color: #ffffff; font-weight: 500; }
.cap-chip.more { border-style: dashed; color: var(--ink-2); font-weight: 600; }
.cap-filter-end { margin-left: auto; }
.cap-meta-text { font-size: 10.5px; color: var(--ink-5); }

/* Filter panel */
.cap-filter-panel { display: flex; flex-direction: column; gap: 16px; padding: 16px; border-radius: var(--r-inner); background: var(--surface); border: 1px solid var(--edge); max-height: 420px; overflow-y: auto; }
.cap-cat-groups { display: flex; flex-direction: column; gap: 16px; }
.cap-cat-head { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; font-size: 11.5px; cursor: pointer; }
.cap-cat-head strong { font-weight: 600; color: var(--ink); }
.cap-cat-head span { font-size: 10px; color: var(--ink-5); }
.cap-cat-items { display: flex; flex-wrap: wrap; gap: 8px; }
.cap-cat-item { display: inline-flex; align-items: center; gap: 4px; height: 25px; padding: 0 8px; border-radius: var(--r-pill); border: 1px solid var(--edge); background: var(--bg); color: var(--ink-3); font-size: 10.5px; }
.cap-cat-item em { font-style: normal; font-size: 9.5px; color: var(--ink-5); }
.cap-cat-item.on { background: var(--bm-primary); border-color: var(--bm-primary); color: #ffffff; }
.cap-cat-item.on em { color: rgba(255,255,255,.72); }
.cap-source-items { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; }
.cap-source-item { display: flex; align-items: center; gap: 8px; padding: 8px 12px; border-radius: var(--r-inner); border: 1px solid var(--edge); background: var(--bg); font-size: 11px; cursor: pointer; }
.cap-source-item span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cap-source-item em { font-style: normal; font-size: 10px; color: var(--ink-5); }
.cap-source-item.on { border-color: var(--ink); }
.cap-panel-foot { display: flex; justify-content: flex-end; gap: 8px; }

/* Sections & cards */
.cap-stack { display: flex; flex-direction: column; gap: 24px; }
.cap-section { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
.cap-section-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 16px; }
.cap-section-head > h2 { margin: 0; font-size: 13px; font-weight: 600; color: var(--ink); }
.cap-section-head > span { font-size: 10.5px; color: var(--ink-5); }
.cap-shelf-title { display: flex; flex-direction: column; gap: 4px; }
.cap-shelf-title h3 { margin: 0; font-size: 13px; font-weight: 600; color: var(--ink); }
.cap-shelf-title span { font-size: 10.5px; color: var(--ink-5); }
.cap-shelf-title code { font-family: ui-monospace, Menlo, monospace; font-size: 10px; }
.cap-count-line { font-size: 11px; color: var(--ink-4); }

.cap-featured-card { display: flex; align-items: center; justify-content: space-between; gap: 24px; padding: 16px; border-radius: var(--r-card); background: var(--bg); border: 1px solid var(--edge); box-shadow: 0 1px 2px rgba(23,24,26,.02); transition: border-color 180ms ease; }
.cap-featured-card:hover { border-color: var(--edge-strong); }
.cap-featured-left { display: flex; align-items: flex-start; gap: 16px; flex: 1; min-width: 0; }
.cap-glyph-tile { position: relative; display: grid; place-items: center; width: 44px; height: 44px; flex: none; border-radius: var(--r-inner); background: var(--surface); border: 1px solid var(--edge); color: var(--ink); }
.cap-glyph-tile svg { width: 22px; height: 22px; }
.cap-featured-copy { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.cap-eyebrow { margin: 0; font-size: 10px; color: var(--ink-5); }
.cap-featured-copy h3 { margin: 0; font-size: 16px; font-weight: 600; letter-spacing: -0.02em; color: var(--ink); word-break: break-word; }
.cap-featured-desc { margin: 0; font-size: 12px; line-height: 1.6; color: var(--ink-3); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.cap-featured-actions { display: flex; flex-direction: column; align-items: flex-end; justify-content: space-between; align-self: stretch; gap: 12px; flex: none; }
.cap-hero-nav { display: flex; align-items: center; gap: 8px; }
.cap-pill-arrow { width: 25px; height: 25px; border-radius: var(--r-pill); border: 1px solid var(--edge); background: var(--bg); color: var(--ink-3); font-size: 14px; line-height: 1; display: grid; place-items: center; }
.cap-pill-arrow:hover { background: var(--surface); }
.cap-dots { display: flex; align-items: center; gap: 4px; }
.cap-dots button { width: 6px; height: 6px; padding: 0; border: 0; border-radius: 50%; background: var(--surface-3); transition: width 200ms ease, background 200ms ease; }
.cap-dots button.on { width: 16px; border-radius: var(--r-pill); background: var(--bm-primary); }

.cap-grid { display: grid; gap: 16px; }
.cap-grid.cols-4 { grid-template-columns: repeat(4, minmax(0, 1fr)); }
.cap-grid.cols-3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.cap-grid.cols-2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
@media (max-width: 1280px) { .cap-grid.cols-4 { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
@media (max-width: 960px) { .cap-grid.cols-4, .cap-grid.cols-3 { grid-template-columns: repeat(2, minmax(0, 1fr)); } }

.cap-card { display: flex; flex-direction: column; gap: 8px; padding: 16px; border-radius: var(--r-card); background: var(--bg); border: 1px solid var(--edge); box-shadow: 0 1px 2px rgba(23,24,26,.02); cursor: pointer; min-width: 0; animation: capCardIn 200ms cubic-bezier(.22,1,.36,1) backwards; animation-delay: calc(min(var(--i, 0), 6) * 16ms); transition: transform 180ms cubic-bezier(.22,1,.36,1), border-color 160ms ease, box-shadow 180ms ease; }
.cap-card:hover { transform: translateY(-2px); border-color: var(--edge-strong); box-shadow: 0 4px 16px rgba(23,24,26,.05); }
.cap-card.installed { cursor: default; background: var(--surface); }
.cap-card.installed:hover { transform: none; box-shadow: none; border-color: var(--edge-strong); }
.cap-card.is-off { opacity: .6; }
@keyframes capCardIn { from { opacity: .35; transform: translateY(4px); } to { opacity: 1; transform: translateY(0); } }

.cap-card-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 25px; }
.cap-tag { display: inline-flex; align-items: center; max-width: 100%; padding: 4px 8px; border-radius: 6px; background: var(--surface); color: var(--ink-4); font-size: 10px; line-height: 1.2; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cap-card.installed .cap-tag { background: var(--surface-2); }
.cap-tag.tag-ok { background: var(--ok-soft); color: var(--ok); }
.cap-tag.tag-warn { background: color-mix(in srgb, var(--gold) 14%, transparent); color: var(--gold); }
.cap-tag.tag-info { background: var(--info-soft); color: var(--info); }
.cap-plus-btn { display: grid; place-items: center; width: 25px; height: 25px; flex: none; border-radius: 50%; border: 1px solid var(--edge); background: var(--surface); color: var(--ink); font-size: 15px; line-height: 1; transition: background 160ms ease, color 160ms ease, transform 200ms cubic-bezier(.34,1.56,.64,1); }
.cap-card:hover .cap-plus-btn { background: var(--bm-primary); color: #ffffff; border-color: var(--bm-primary); }
.cap-plus-btn:hover { transform: scale(1.1) !important; background: var(--bm-primary-hover) !important; color: #ffffff !important; }
.cap-plus-btn:disabled { opacity: .45; transform: none !important; }
.cap-check-badge { display: grid; place-items: center; width: 22px; height: 22px; border-radius: 50%; background: var(--ok-soft); color: var(--ok); font-size: 11px; font-weight: 700; }
.cap-card h4 { margin: 0; font-size: 13px; font-weight: 500; color: var(--ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cap-card h4.mono { font-size: 12px; font-weight: 600; color: var(--ink); }
.cap-desc { margin: 0; font-size: 11.5px; line-height: 1.6; color: var(--ink-3); display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; word-break: break-word; flex: 1; }
.cap-card-meta { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 10px; color: var(--ink-5); padding-top: 4px; border-top: 1px solid var(--line-soft); }

.cap-tag-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.cap-status-tag { display: inline-flex; align-items: center; height: 26px; padding: 0 8px; border-radius: var(--r-pill); font-size: 11px; font-weight: 500; }
.cap-status-tag.ok { background: var(--ok-soft); color: var(--ok); }
.cap-text-btn { border: 0; background: transparent; padding: 0; font-size: 11px; color: var(--ink-3); font-weight: 500; cursor: pointer; }
.cap-text-btn:hover { color: var(--ink); text-decoration: underline; }
.cap-text-btn.ember { color: var(--ember); }
.cap-top-actions { display: flex; align-items: center; gap: 8px; }
.cap-icon-x { width: 24px; height: 24px; display: inline-grid; place-items: center; padding: 0; margin: 0; border: 0; border-radius: 999px; background: transparent; color: var(--ink-5); cursor: pointer; transition: background 140ms ease, color 140ms ease; }
.cap-icon-x:hover:not(:disabled) { background: var(--surface-3); color: var(--ember); }
.cap-icon-x.ember:hover:not(:disabled) { color: var(--ember); }
.cap-icon-x:disabled { opacity: .4; cursor: default; }

.cap-toggle { position: relative; display: inline-block; width: 32px; height: 20px; flex: none; cursor: pointer; }
.cap-toggle input { position: absolute; opacity: 0; width: 0; height: 0; }
.cap-toggle-track { position: absolute; inset: 0; border-radius: var(--r-pill); background: var(--surface-3); transition: background 180ms ease; }
.cap-toggle-track::after { content: ''; position: absolute; left: 3px; top: 3px; width: 14px; height: 14px; border-radius: 50%; background: #fff; box-shadow: 0 1px 2px rgba(0,0,0,.15); transition: transform 220ms cubic-bezier(.34,1.56,.64,1); }
.cap-toggle input:checked + .cap-toggle-track { background: var(--bm-primary); }
.cap-toggle input:checked + .cap-toggle-track::after { transform: translateX(12px); }

.cap-manual { display: flex; align-items: center; gap: 8px; }
.cap-manual input { width: 180px; height: 30px; padding: 0 12px; border-radius: var(--r-pill); border: 1px solid var(--edge); background: var(--surface); font-size: 11.5px; outline: none; }
.cap-manual input:focus { background: var(--bg); border-color: var(--ink-4); }

.cap-panel-card { display: flex; flex-direction: column; gap: 12px; padding: 16px; border-radius: var(--r-card); border: 1px solid var(--edge); background: var(--surface); }
.cap-panel-head { display: flex; align-items: baseline; gap: 12px; }
.cap-panel-head h2 { margin: 0; font-size: 13px; font-weight: 600; }
.cap-panel-head span { font-size: 10.5px; color: var(--ink-5); }
.cap-preset-row { display: flex; flex-wrap: wrap; gap: 8px; }
.cap-form-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
.cap-form-grid label, .cap-field { display: flex; flex-direction: column; gap: 4px; font-size: 11px; color: var(--ink-3); }
.cap-input { height: 32px; padding: 0 12px; border-radius: 10px; border: 1px solid var(--edge); background: var(--bg); color: var(--ink); font-size: 12px; outline: none; }
textarea.cap-input { height: auto; padding: 8px 12px; resize: vertical; }
.cap-input:focus { border-color: var(--ink); box-shadow: 0 0 0 3px rgba(23,24,26,.05); }
.cap-form-actions { display: flex; justify-content: flex-end; gap: 8px; }

.cap-note-line { margin: 0; font-size: 11px; color: var(--ink-5); }
.cap-note-line.error, .cap-error-text { color: var(--ember); }
.cap-error-text { margin: 0; font-size: 10.5px; word-break: break-all; }
.cap-inline-actions { display: flex; align-items: center; gap: 8px; }
.cap-state-label { display: inline-flex; align-items: center; gap: 4px; }
.cap-state-label .cap-dot { width: 6px; height: 6px; }
.cap-ellipsis { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.span-all { grid-column: 1 / -1; }

.cap-toolset-seg { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 4px; padding: 4px; border-radius: var(--r-pill); background: var(--surface-2); border: 1px solid var(--edge); }
.cap-toolset-seg button { height: 24px; border: 0; border-radius: var(--r-pill); background: transparent; color: var(--ink-4); font-size: 11px; transition: background 160ms ease, color 160ms ease; }
.cap-toolset-seg button.on { background: #fff; color: var(--ink); font-weight: 600; box-shadow: 0 1px 2px rgba(23,24,26,.08); }
.cap-toolset-seg button.on.danger { color: var(--ember); }

.cap-empty-card { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px; padding: 32px 24px; border-radius: var(--r-card); background: var(--surface); border: 1px dashed var(--edge-strong); color: var(--ink-4); font-size: 11.5px; text-align: center; }
.cap-empty-card p { margin: 0; }
.cap-more-row { display: flex; justify-content: center; }
.cap-skeleton { height: 108px; border-radius: var(--r-card); background: var(--surface); border: 1px solid var(--edge); }

/* Modal */
.cap-modal-backdrop { position: fixed; inset: 0; z-index: 3000; display: flex; align-items: center; justify-content: center; padding: 24px; background: rgba(23,24,26,.32); }
.cap-modal { width: min(600px, 100%); max-height: min(720px, 88vh); display: flex; flex-direction: column; border-radius: 22px; border: 1px solid var(--edge-strong); background: #fff; color: var(--ink); font-family: var(--font-ui, -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif); box-shadow: 0 20px 56px rgba(23,24,26,.16); }
.cap-modal-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; padding: 20px 24px 16px; border-bottom: 1px solid rgba(23,24,26,.06); }
.cap-modal-head h3 { margin: 0; font-size: 16px; font-weight: 600; word-break: break-word; }
.cap-modal-head span { font-size: 11px; color: #6f6e68; }
.cap-modal-body { display: flex; flex-direction: column; gap: 12px; padding: 16px 24px; overflow-y: auto; }
.cap-modal-desc { margin: 0; font-size: 13px; line-height: 1.65; }
.cap-modal-overview { margin: 0; font-size: 12px; line-height: 1.65; color: #5c5b56; white-space: pre-wrap; }
.cap-modal-foot { display: flex; align-items: center; gap: 8px; padding: 16px 24px; border-top: 1px solid rgba(23,24,26,.06); }
.cap-modal-foot .cap-tag { background: #f7f7f6; }
.cap-flex-1 { flex: 1; }
.cap-modal-enter-active { transition: opacity 180ms ease; }
.cap-modal-leave-active { transition: opacity 140ms ease; }
.cap-modal-enter-from, .cap-modal-leave-to { opacity: 0; }
.cap-modal-enter-active .cap-modal { transition: transform 280ms cubic-bezier(.34,1.4,.64,1), opacity 180ms ease; }
.cap-modal-enter-from .cap-modal { transform: translateY(12px) scale(.96); opacity: 0; }

.cap-toast { position: fixed; left: 50%; bottom: 24px; z-index: 4000; transform: translateX(-50%); max-width: min(640px, calc(100vw - 96px)); padding: 8px 16px; border-radius: 999px; background: var(--bm-primary); color: #ffffff; font-size: 11.5px; line-height: 1.5; box-shadow: 0 8px 24px rgba(23,24,26,.16); font-family: -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif; }
.cap-toast.is-success { background: #15803d; color: #fff; }
.cap-toast.is-error { background: #b8431c; color: #fff; }
.cap-toast-enter-active, .cap-toast-leave-active { transition: opacity 160ms ease, transform 200ms cubic-bezier(.34,1.56,.64,1); }
.cap-toast-enter-from, .cap-toast-leave-to { opacity: 0; transform: translate(-50%, 8px) scale(.96); }

@media (prefers-reduced-motion: reduce) {
  .cap-page *, .cap-page *::before, .cap-page *::after { animation: none !important; transition: none !important; }
}
</style>

<style scoped>
.cap-plugin-title-row { display: flex; align-items: center; gap: 8px; min-width: 0; }
.cap-plugin-title-row h4 { margin: 0; }
</style>
