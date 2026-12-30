<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import ThemeDock from './ThemeDock.vue'
import { useKimiLiveStore } from '../stores/kimi-live-store'
import { capability } from '../utils/platform-capabilities'
import { HUB_TAB_ICONS } from '../utils/last-hub-tab.mjs'

const route = useRoute()
const kimi = useKimiLiveStore()
const railRef = ref(null)
const railLinks = ref({})
const railGliderStyle = ref({ opacity: 0, width: '40px', height: '40px', transform: 'translate(0px, 0px)' })

const ITEMS = [
  {
    id: 'overview',
    label: '项目概况',
    to: { name: 'Projects' },
    icon: HUB_TAB_ICONS.overview
  },
  {
    id: 'ai',
    label: 'AI 对话',
    to: '/hub/ai',
    icon: HUB_TAB_ICONS.ai
  },
  {
    id: 'calendar',
    label: '日历',
    to: '/hub/calendar',
    icon: HUB_TAB_ICONS.calendar
  },
  {
    id: 'reminders',
    label: '提醒',
    to: '/hub/reminders',
    icon: HUB_TAB_ICONS.reminders
  },
  {
    id: 'board',
    label: '任务看板',
    to: '/hub/tasks',
    icon: HUB_TAB_ICONS.board
  },
  {
    id: 'notes',
    label: '便签',
    to: '/hub/notes',
    icon: HUB_TAB_ICONS.notes
  },
  {
    id: 'paperwatch',
    label: 'Paper Watch',
    to: '/paper-watch',
    icon: HUB_TAB_ICONS.paperwatch
  }
]

const activeId = computed(() => {
  if (route.name === 'Projects' || route.path === '/habit') return 'overview'
  if (route.name === 'HubAi') return 'ai'
  if (route.name === 'HubCalendar') return 'calendar'
  if (route.name === 'HubReminders') return 'reminders'
  if (route.name === 'HubTasks') return 'board'
  if (route.name === 'HubNotes') return 'notes'
  if (route.path.startsWith('/paper-watch')) return 'paperwatch'
  return ''
})

const aiRunning = computed(() => Boolean(kimi.runningProjects?.[0]))
const aiDoneCount = computed(() => Number(kimi.projectAlerts?.[0]?.count) || 0)
const aiTabState = computed(() => (aiRunning.value ? 'running' : kimi.failureProjects?.[0] ? 'error' : aiDoneCount.value ? 'done' : 'idle'))
const aiLinkTitle = computed(() => {
  if (aiTabState.value === 'running') return 'AI 对话 · 运行中'
  if (aiTabState.value === 'error') return 'AI 对话 · 最近一次运行失败'
  if (aiTabState.value === 'done') return `AI 对话 · ${aiDoneCount.value} 条新完成的对话`
  return 'AI 对话'
})

const showScreenshot = capability('screenshot')
const isMacPlatform = computed(() => window.electronAPI?.hub?.platform === 'darwin' || navigator.platform.includes('Mac'))
const shotMenu = ref({ visible: false, x: 0, y: 0 })

function closeShotMenu() {
  if (!shotMenu.value.visible) return
  shotMenu.value = { visible: false, x: 0, y: 0 }
}

function openShotMenu(event) {
  const width = 188
  const height = 48
  shotMenu.value = {
    visible: true,
    x: Math.max(8, Math.min(event.clientX, window.innerWidth - width - 8)),
    y: Math.max(8, Math.min(event.clientY, window.innerHeight - height - 8))
  }
}

function onShotMenuPointerDown(event) {
  if (shotMenu.value.visible && !(event.target instanceof Element && event.target.closest('.bp-shot-context-menu'))) closeShotMenu()
}

function onShotMenuKeydown(event) {
  if (event.key === 'Escape') closeShotMenu()
}

function setRailLink(el, id) {
  const node = el?.$el || el
  if (node) railLinks.value[id] = node
}

function updateRailGlider() {
  const rail = railRef.value
  const link = railLinks.value[activeId.value]
  if (!rail || !link) {
    railGliderStyle.value = { opacity: 0, height: '40px', width: '40px', transform: 'translate(0px, 0px)' }
    return
  }
  const railRect = rail.getBoundingClientRect()
  const linkRect = link.getBoundingClientRect()
  railGliderStyle.value = {
    opacity: 1,
    width: `${linkRect.width}px`,
    height: `${linkRect.height}px`,
    transform: `translate(${linkRect.left - railRect.left - rail.clientLeft}px, ${linkRect.top - railRect.top - rail.clientTop}px)`
  }
}

function scheduleRailGlider() {
  nextTick(() => window.requestAnimationFrame(updateRailGlider))
}

async function startScreenshot(options = {}) {
  if (!window.electronAPI?.startScreenshot) return
  await window.electronAPI.startScreenshot({ hideMainWindow: Boolean(options.hideMainWindow), projectId: 0 }).catch(() => {})
}

function startHiddenScreenshot() {
  closeShotMenu()
  startScreenshot({ hideMainWindow: true })
}

let railResizeObserver = null
watch(activeId, scheduleRailGlider)
watch(() => route.fullPath, closeShotMenu)
onMounted(() => {
  scheduleRailGlider()
  window.addEventListener('resize', scheduleRailGlider)
  kimi.refreshRunningProjects?.().catch?.(() => {})
  window.addEventListener('blur', closeShotMenu)
  document.addEventListener('pointerdown', onShotMenuPointerDown)
  document.addEventListener('keydown', onShotMenuKeydown)
  if (window.ResizeObserver && railRef.value) {
    railResizeObserver = new ResizeObserver(scheduleRailGlider)
    railResizeObserver.observe(railRef.value)
  }
})
onBeforeUnmount(() => {
  window.removeEventListener('resize', scheduleRailGlider)
  window.removeEventListener('blur', closeShotMenu)
  document.removeEventListener('pointerdown', onShotMenuPointerDown)
  document.removeEventListener('keydown', onShotMenuKeydown)
  railResizeObserver?.disconnect()
})
</script>

<template>
  <nav ref="railRef" class="bp-workspace-rail bp-global-hub-rail" aria-label="全局导航">
    <span class="bp-rail-glider" :style="railGliderStyle" aria-hidden="true"></span>
    <RouterLink
      v-for="item in ITEMS"
      :key="item.id"
      :ref="el => setRailLink(el, item.id)"
      :to="item.to"
      class="bp-rail-link"
      :class="{ active: activeId === item.id }"
      :data-label="item.label"
      :aria-label="item.label"
      :title="item.id === 'ai' ? aiLinkTitle : undefined"
      :aria-current="activeId === item.id ? 'page' : undefined"
      draggable="false"
      @dragstart.prevent
    >
      <span v-if="item.id === 'ai'" class="bp-tab-ico-wrap hub-ai-ico-wrap" :class="{ running: aiRunning }">
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" v-html="item.icon"></svg>
        <span v-if="aiTabState === 'running'" class="bp-tab-signal" aria-hidden="true">
          <i class="bp-tab-signal-dot d1"></i>
          <i class="bp-tab-signal-dot d2"></i>
          <i class="bp-tab-signal-dot d3"></i>
          <i class="bp-tab-signal-dot d4"></i>
          <i class="bp-tab-signal-ping p1"></i>
          <i class="bp-tab-signal-ping p2"></i>
          <i class="bp-tab-signal-ping p3"></i>
          <i class="bp-tab-signal-ping p4"></i>
        </span>
        <span v-else-if="aiTabState === 'error'" class="bp-tab-error hub-ai-badge" title="最近一次运行失败，打开对话查看" aria-hidden="true">!</span>
        <span v-else-if="aiTabState === 'done'" class="bp-tab-done hub-ai-badge" :title="`${aiDoneCount} 条新完成的对话，打开对话查看`" aria-hidden="true">{{ aiDoneCount > 99 ? '99+' : aiDoneCount }}</span>
      </span>
      <svg v-else viewBox="0 0 24 24" fill="none" aria-hidden="true" v-html="item.icon"></svg>
    </RouterLink>
    <button v-if="showScreenshot" type="button" class="bp-rail-shot" :title="`截图 · 捕获区域（${isMacPlatform ? '⌘⇧X' : 'Ctrl+Shift+X'}，右键更多）`" aria-label="截图 · 捕获区域" @click="startScreenshot()" @contextmenu.prevent.stop="openShotMenu">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M6.6 3.5v12.9a1 1 0 0 0 1 1h12.9"/>
        <path d="M3.5 6.6h12.9a1 1 0 0 1 1 1v12.9"/>
        <path d="M9.7 12.1h4.6" stroke="var(--bm-accent-blue)" stroke-width="1.9"/>
      </svg>
    </button>
    <ThemeDock class="bp-rail-theme" />
    <Teleport to="body">
      <div v-if="shotMenu.visible" class="bp-overview-menu bp-shot-context-menu bp-cmenu" :style="{ left: `${shotMenu.x}px`, top: `${shotMenu.y}px` }" role="menu" aria-label="截图选项" @click.stop @contextmenu.prevent>
        <button type="button" class="bp-overview-menu-item" role="menuitem" @click="startHiddenScreenshot">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 3.5l17 17"/><path d="M10.6 5.5h2.8a2 2 0 0 1 1.7 1l.5 1h2.4a2 2 0 0 1 2 2v6.2"/><path d="M18.9 18.5H6.5a2 2 0 0 1-2-2V9.5a2 2 0 0 1 2-2h.4"/><path d="M9.1 10.4a2.8 2.8 0 0 0 3.9 3.9"/></svg>
          <span>隐藏窗口截图</span>
        </button>
      </div>
    </Teleport>
  </nav>
</template>

<style scoped>
.bp-global-hub-rail { height: 100%; min-height: 0; flex: none; }
.bp-global-hub-rail :deep(.bp-theme-dock) { flex: none; }
.bp-global-hub-rail .hub-ai-ico-wrap { width: 22px; height: 22px; --tab-color: var(--bm-accent-blue); }
.bp-global-hub-rail .hub-ai-ico-wrap svg { width: 22px; height: 22px; }
.bp-global-hub-rail .hub-ai-ico-wrap .bp-tab-signal { left: -2px; top: -2px; color: color-mix(in srgb, var(--bm-accent-blue) 78%, var(--bm-text-secondary)); }
.bp-global-hub-rail .hub-ai-ico-wrap .hub-ai-badge { z-index: 3; box-shadow: 0 0 0 1.5px var(--bm-bg-card, #fff); }
@keyframes bpHubAiErrorPulse { 0%, 100% { box-shadow: 0 0 0 1.5px var(--bm-bg-card, #fff), 0 0 0 0 rgba(201, 69, 61, .38); } 55% { box-shadow: 0 0 0 1.5px var(--bm-bg-card, #fff), 0 0 0 6px rgba(201, 69, 61, 0); } }
.bp-global-hub-rail .hub-ai-ico-wrap .bp-tab-error { animation-name: bpHubAiErrorPulse; }
@media (prefers-reduced-motion: reduce) { .bp-global-hub-rail .hub-ai-ico-wrap .bp-tab-error { animation: none; } }
.bp-global-hub-rail :deep(.hub-glyph) { fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; transform-origin: 12px 12px; transition: transform .26s cubic-bezier(.34, 1.45, .64, 1); }
.bp-global-hub-rail :deep(.hub-glyph .hub-acc) { fill: var(--bm-accent-blue); stroke: none; transform-box: fill-box; transform-origin: center; transition: transform .3s cubic-bezier(.34, 1.56, .64, 1); }
.bp-global-hub-rail :deep(.hub-glyph .hub-acc-line) { stroke: var(--bm-accent-blue); }
.bp-global-hub-rail .bp-rail-link:hover :deep(.hub-glyph) { transform: scale(1.08) rotate(-2deg); }
.bp-global-hub-rail .bp-rail-link:hover :deep(.hub-acc) { transform: scale(1.4); }
.bp-global-hub-rail .bp-rail-link.active :deep(.hub-glyph) { transform: scale(1.04); }
.bp-global-hub-rail .bp-rail-link.active :deep(.hub-acc) { transform: scale(1.25); }
.bp-global-hub-rail :deep(.hub-spark) { transform-box: view-box; transform-origin: 12px 12px; transition: transform .36s cubic-bezier(.34, 1.56, .64, 1); }
.bp-global-hub-rail .bp-rail-link:hover :deep(.hub-spark), .bp-global-hub-rail .bp-rail-link.active :deep(.hub-spark) { transform: rotate(90deg) scale(1.08); }
.bp-global-hub-rail :deep(.hub-pen) { transform-box: fill-box; transform-origin: center; transition: transform .3s cubic-bezier(.34, 1.56, .64, 1); }
.bp-global-hub-rail :deep(.note-dot) { fill: var(--bm-accent-blue); stroke: none; transform-box: fill-box; transform-origin: center; transition: transform .32s cubic-bezier(.34, 1.56, .64, 1); }
.bp-global-hub-rail .bp-rail-link:hover :deep(.hub-pen), .bp-global-hub-rail .bp-rail-link:focus-visible :deep(.hub-pen) { transform: translate(-.7px, .5px); }
.bp-global-hub-rail .bp-rail-link:hover :deep(.note-dot), .bp-global-hub-rail .bp-rail-link:focus-visible :deep(.note-dot) { transform: scale(1.28); }
.bp-global-hub-rail .bp-rail-link.active :deep(.note-dot) { transform: scale(1.12); }
@keyframes bpNoteInkDraw { from { stroke-dashoffset: 22; } to { stroke-dashoffset: 0; } }
.bp-global-hub-rail .bp-rail-link:hover :deep(.note-ink), .bp-global-hub-rail .bp-rail-link:focus-visible :deep(.note-ink) { stroke-dasharray: 22; animation: bpNoteInkDraw .36s ease-out; }
@media (prefers-reduced-motion: reduce) {
  .bp-global-hub-rail :deep(.hub-pen), .bp-global-hub-rail :deep(.note-dot) { transition: none; }
  .bp-global-hub-rail .bp-rail-link:hover :deep(.note-ink), .bp-global-hub-rail .bp-rail-link:focus-visible :deep(.note-ink) { animation: none; }
}
</style>
