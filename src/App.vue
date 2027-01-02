<script setup>
import { computed, defineAsyncComponent, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import ProjectTabs from './components/ProjectTabs.vue'
import GlobalHubRail from './components/GlobalHubRail.vue'
import { hubTabForRoute, loadLastHubTab, saveLastHubTab } from './utils/last-hub-tab.mjs'
import UndoToast from './components/UndoToast.vue'
import UpdateButton from './components/UpdateButton.vue'
import PdfToolsDialog from './components/pdf/PdfToolsDialog.vue'
import ScreenshotSaveDialog from './components/ScreenshotSaveDialog.vue'
import { useProjectStore } from './stores/project-store'
import { useTabsStore } from './stores/tab-store'
import { useKimiLiveStore } from './stores/kimi-live-store'
import { useWorkbenchStore } from './stores/workbench-store'
import { projectColor } from './utils/project-color'
import { nativeWebviewRect } from './utils/native-webview.mjs'
import { hideLatexNative, resumeLatexNative } from './utils/latex-native-view.mjs'
import { requestNewChat } from './utils/new-chat-request.mjs'
import { capability } from './utils/platform-capabilities'

const route = useRoute()
const router = useRouter()
const isOverview = computed(() => route.name === 'Projects')
const isPaperWatch = computed(() => route.path.startsWith('/paper-watch'))
const isHubRoute = computed(() => Boolean(route.meta.hub))

const lastHubTab = ref(loadLastHubTab(window.localStorage))
watch(() => route.fullPath, () => {
  const hit = hubTabForRoute(route)
  if (!hit) return
  lastHubTab.value = hit
  saveLastHubTab(window.localStorage, hit)
}, { immediate: true })
const lastHubBtnTitle = computed(() => `返回上次主页：${lastHubTab.value.label}`)
const lastHubBtnActive = computed(() => route.fullPath === lastHubTab.value.fullPath)
function goLastHubTab() {
  const target = lastHubTab.value.fullPath || '/'
  if (route.fullPath !== target) router.push(target).catch(() => {})
}
const showGlobalHubRail = computed(() => isOverview.value || isPaperWatch.value || isHubRoute.value)
const HubUndoToast = defineAsyncComponent(() => import('./hub/components/UndoToast.vue'))
const projectStore = useProjectStore()
const tabsStore = useTabsStore()
const kimi = useKimiLiveStore()
const workbench = useWorkbenchStore()
const navbarOpen = ref(false)
const showUpdate = capability('update')
const navbarShown = computed(() => navbarOpen.value || isOverview.value || isPaperWatch.value || isHubRoute.value)
let navbarHideTimer = null
let navbarKeyboard = false
let unsubscribeTitlebarHover = null
let unsubscribeToggleNavbar = null
let unsubscribeNavFloatClick = null
let unsubscribeNavFloatMenu = null
let unsubscribeNavFloatAction = null
let unsubscribeDataTransfer = null
let unsubscribePdfEditor = null
const externalPdfEditor = ref(null)
const externalPdfEditorRef = ref(null)
const dataTransfer = ref(null)
const navFloatAccent = computed(() => projectColor(route.name === 'Project' ? Number(route.params.id) : 0))
function avoidMenuOverWebview(pos, width, height) {
  const web = nativeWebviewRect.value
  if (!web) return pos
  const overlaps = (x, y) => x < web.right && x + width > web.left && y < web.bottom && y + height > web.top
  if (!overlaps(pos.x, pos.y)) return pos
  const pad = 8
  const candidates = [
    { x: web.left - width - pad, y: pos.y },
    { x: web.right + pad, y: pos.y },
    { x: pos.x, y: web.top - height - pad },
    { x: pos.x, y: web.bottom + pad },
    { x: 3, y: pos.y }
  ]
  for (const item of candidates) {
    if (item.x < pad || item.y < pad || item.x + width > window.innerWidth - pad || item.y + height > window.innerHeight - pad) continue
    if (!overlaps(item.x, item.y)) return { x: Math.round(item.x), y: Math.round(item.y) }
  }
  return pos
}
const RECENT_PROJECTS_KEY = 'bongproject:recent-projects'
const recentProjects = ref((() => {
  try {
    const saved = JSON.parse(localStorage.getItem(RECENT_PROJECTS_KEY) || '[]')
    if (Array.isArray(saved)) return saved.map(Number).filter(id => Number.isSafeInteger(id) && id > 0)
  } catch { /* ignore invalid stored projects */ }
  return []
})())
watch(() => route.name === 'Project' ? Number(route.params.id) : 0, id => {
  if (!id) return
  recentProjects.value = [id, ...recentProjects.value.filter(item => item !== id)].slice(0, 3)
  try { localStorage.setItem(RECENT_PROJECTS_KEY, JSON.stringify(recentProjects.value)) } catch { /* ignore storage errors */ }
}, { immediate: true })
const navFloatRecent = computed(() => {
  const currentId = route.name === 'Project' ? Number(route.params.id) : 0
  return recentProjects.value
    .filter(id => id !== currentId && projectStore.projects.some(item => Number(item.id) === id))
    .slice(0, 2)
    .map(id => ({
      projectId: id,
      projectName: navFloatProjectLabel(id),
      section: tabsStore.tabs.find(tab => Number(tab.id) === id)?.section || 'assets'
    }))
})
function navFloatProjectLabel(id) {
  return projectStore.projects.find(item => Number(item.id) === Number(id))?.name || `项目 ${id}`
}
const navFloatRunning = computed(() => {
  const tabOrder = new Map(tabsStore.tabs.map((tab, index) => [Number(tab.id), index]))
  const sessionByProject = new Map()
  for (const session of kimi.runningSessions || []) {
    const projectId = Number(session.projectId)
    if (projectId && !sessionByProject.has(projectId)) sessionByProject.set(projectId, String(session.sessionId || ''))
  }
  return Object.keys(kimi.runningProjects || {})
    .map(Number)
    .filter(projectId => projectId > 0 && kimi.runningProjects?.[projectId])
    .map(projectId => ({
      projectId,
      projectName: navFloatProjectLabel(projectId),
      sessionId: sessionByProject.get(projectId) || '',
      color: projectColor(projectId)
    }))
    .sort((a, b) => (tabOrder.get(a.projectId) ?? Number.MAX_SAFE_INTEGER) - (tabOrder.get(b.projectId) ?? Number.MAX_SAFE_INTEGER) || a.projectId - b.projectId)
})
const navFloatErrors = computed(() => Object.entries(kimi.failureProjects || {})
  .map(([id, info]) => ({
    projectId: Number(id),
    projectName: navFloatProjectLabel(id),
    sessionId: String(info?.sessionId || ''),
    color: projectColor(id),
    at: Number(info?.at) || 0
  }))
  .filter(item => item.projectId > 0)
  .sort((a, b) => b.at - a.at))
const navFloatDone = computed(() => Object.entries(kimi.projectAlerts || {})
  .map(([id, alert]) => {
    const sessions = Object.entries(alert?.sessions || {}).sort((a, b) => Number(b[1]) - Number(a[1]))
    return {
      projectId: Number(id),
      projectName: navFloatProjectLabel(id),
      sessionId: sessions[0]?.[0] || '',
      count: sessions.length || Number(alert?.count) || 1,
      color: projectColor(id),
      at: Number(alert?.lastAt) || 0
    }
  })
  .filter(item => item.projectId > 0)
  .sort((a, b) => b.at - a.at))
const navFloatHasStatuses = computed(() => Boolean(navFloatRunning.value.length || navFloatErrors.value.length || navFloatDone.value.length))
const navRunningCount = computed(() => tabsStore.tabs.filter(tab => Boolean(kimi.runningProjects?.[tab.id])).length)
const navDoneCount = computed(() => tabsStore.tabs.reduce((sum, tab) => sum + (Number(kimi.projectAlerts?.[tab.id]?.count) || 0), 0))
const navErrorCount = computed(() => tabsStore.tabs.filter(tab => Boolean(kimi.failureProjects?.[tab.id])).length)
const navTriggerTitle = computed(() => {
  const parts = []
  if (navRunningCount.value) parts.push(`运行中 ${navRunningCount.value}`)
  if (navDoneCount.value) parts.push(`新完成 ${navDoneCount.value}`)
  if (navErrorCount.value) parts.push(`报错 ${navErrorCount.value}`)
  const shortcut = '⌘⇧M'
  return parts.length ? `项目标签 · ${parts.join(' · ')}（${shortcut}）` : `显示顶部导航（${shortcut}）`
})
function clearNavbarTimer() {
  if (navbarHideTimer) { clearTimeout(navbarHideTimer); navbarHideTimer = null }
}
function scheduleNavbarAutoHide() {
  if (!navbarOpen.value || navbarKeyboard) return
  clearNavbarTimer()
  navbarHideTimer = setTimeout(() => {
    navbarHideTimer = null
    navbarOpen.value = false
  }, 1500)
}
function isTitlebarOverSplitClone(x) {
  if (!Number.isFinite(x)) return false
  const clonePane = document.querySelector('.bp-workspace-pane-clone')
  if (!clonePane) return false
  const rect = clonePane.getBoundingClientRect()
  if (!rect.width) return false
  return x >= rect.left - 5 && x <= rect.right + 5
}
function openNavbar() {
  navbarKeyboard = false
  navbarOpen.value = true
  scheduleNavbarAutoHide()
}
function closeNavbar() {
  clearNavbarTimer()
  navbarKeyboard = false
  if (document.activeElement instanceof HTMLElement && document.activeElement.closest('#bp-navbar-shell')) document.activeElement.blur()
  navbarOpen.value = false
}
function toggleNavbar() {
  if (navbarOpen.value) closeNavbar()
  else openNavbar()
}
function toggleNavbarFromKeyboard() {
  if (navbarOpen.value && navbarKeyboard) { closeNavbar(); return }
  navbarKeyboard = true
  navbarOpen.value = true
  clearNavbarTimer()
  nextTick(() => {
    const target = document.querySelector('#bp-navbar-shell .bp-tabs .bp-tab.active')
      || document.querySelector('#bp-navbar-shell .bp-tabs .bp-tab')
    target?.focus?.()
  })
}
function toggleNavbarFromRail() {
  if (isOverview.value || isPaperWatch.value || isHubRoute.value) return
  if (navbarOpen.value) { closeNavbar(); return }
  navbarKeyboard = true
  navbarOpen.value = true
  clearNavbarTimer()
}
// 左侧栏空白处右键：在主窗口内弹出和浮动按钮一样的「项目快捷跳转」菜单。
const railMenu = ref({ visible: false, x: 0, y: 0 })
const railMenuRef = ref(null)
const railMenuStyle = computed(() => ({ left: `${railMenu.value.x}px`, top: `${railMenu.value.y}px` }))
function closeRailMenu() {
  if (!railMenu.value.visible) return
  railMenu.value = { visible: false, x: 0, y: 0 }
}
function onRailMenuAction(item) {
  closeRailMenu()
  if (!item) return
  if (item.action === 'home') {
    goHome()
  } else if (item.action === 'recent') {
    if (item.projectId) router.push({ name: 'Project', params: { id: item.projectId, section: item.section || 'assets' } }).catch(() => {})
  } else if (item.action === 'status') {
    if (item.projectId) router.push({ name: 'Project', params: { id: item.projectId, section: 'chat' }, query: item.sessionId ? { session: item.sessionId } : {} }).catch(() => {})
  }
}
function onRailMenuPointerDown(event) {
  if (!railMenu.value.visible) return
  if (event.target instanceof Element && event.target.closest('.bp-rail-float-menu')) return
  closeRailMenu()
}
function openNavbarMenuFromRail(event) {
  const x = Number(event?.detail?.x)
  const y = Number(event?.detail?.y)
  if (!Number.isFinite(x) || !Number.isFinite(y)) return
  if (navbarOpen.value) closeNavbar()
  const pad = 8
  railMenu.value = {
    visible: true,
    x: Math.round(Math.max(pad, Math.min(x, window.innerWidth - 140 - pad))),
    y: Math.round(Math.max(pad, Math.min(y, window.innerHeight - 160 - pad)))
  }
  nextTick(() => {
    const el = railMenuRef.value
    if (!el || !railMenu.value.visible) return
    const rect = el.getBoundingClientRect()
    const pos = avoidMenuOverWebview({
      x: Math.round(Math.max(pad, Math.min(x, window.innerWidth - rect.width - pad))),
      y: Math.round(Math.max(pad, Math.min(y, window.innerHeight - rect.height - pad)))
    }, rect.width, rect.height)
    railMenu.value = { visible: true, x: pos.x, y: pos.y }
  })
}
watch(isOverview, overview => {
  if (overview) closeNavbar()
})
// The floating rail menu opens over the native TeXCraft view on the LaTeX section: hide the
// view while the menu is open, and bring it back when the menu closes.
watch(() => railMenu.value.visible, visible => {
  if (route.name !== 'Project' || route.params.section !== 'latex') return
  const projectId = Number(route.params.id)
  if (!projectId) return
  if (visible) hideLatexNative(projectId)
  else resumeLatexNative()
})
function onNavbarInteraction() {
  scheduleNavbarAutoHide()
}
function onNavbarDocumentKeydown(event) {
  if (event.key === 'Escape') {
    closeNavFloatMenu()
    closeRailMenu()
    if (navbarOpen.value) closeNavbar()
    return
  }
  if (event.repeat || event.altKey) return
  if ((event.metaKey || event.ctrlKey) && event.shiftKey && (event.code === 'KeyM' || event.key.toLowerCase() === 'm')) {
    event.preventDefault()
    toggleNavbarFromKeyboard()
  }
}
function closeNavFloatMenu() {
  window.electronAPI?.closeNavFloatMenu?.()
}
function onNavbarBlankPointerDown(event) {
  if (!navbarOpen.value) return
  const target = event.target
  if (!(target instanceof Element)) return
  if (target.matches('.bp-workspace-rail')) return
  if (target.closest('a, button, input, select, textarea, label, summary, [role="button"], [role="menuitem"], [contenteditable="true"], [tabindex]:not([tabindex="-1"])')) return
  closeNavbar()
}
watch(navbarOpen, open => {
  document.body.classList.toggle('bp-navbar-open', open)
  window.dispatchEvent(new CustomEvent('bp:navbar', { detail: { open } }))
}, { immediate: true })
// 浮动按钮右键菜单在独立透明子窗口内用 DOM 渲染（普通 DOM 菜单会被原生网页视图盖住，原生 Menu 样式又对不上）。
const navFloatMenuModel = computed(() => {
  const items = [{ action: 'home', label: '项目概况' }]
  for (const item of navFloatRecent.value) items.push({ action: 'recent', label: item.projectName, projectId: item.projectId, section: item.section || 'assets' })
  if (navFloatHasStatuses.value) {
    items.push({ separator: true })
    for (const item of navFloatRunning.value) items.push({ action: 'status', label: item.projectName, meta: '运行中', projectId: item.projectId, sessionId: item.sessionId })
    if (navFloatErrors.value.length) {
      if (navFloatRunning.value.length) items.push({ separator: true })
      for (const item of navFloatErrors.value) items.push({ action: 'status', label: item.projectName, meta: '报错', projectId: item.projectId, sessionId: item.sessionId })
    }
    if (navFloatDone.value.length) {
      if (navFloatRunning.value.length || navFloatErrors.value.length) items.push({ separator: true })
      for (const item of navFloatDone.value) items.push({ action: 'status', label: item.projectName, meta: item.count > 1 ? `${item.count} 条完成` : '已完成', projectId: item.projectId, sessionId: item.sessionId })
    }
  }
  return items
})
const navFloatState = computed(() => ({
  visible: !isOverview.value && !isPaperWatch.value,
  running: navRunningCount.value > 0,
  active: navbarOpen.value,
  accent: navFloatAccent.value,
  errorCount: navErrorCount.value,
  doneCount: navDoneCount.value,
  title: navTriggerTitle.value,
  menu: navFloatMenuModel.value
}))
watch(navFloatState, state => {
  window.electronAPI?.updateNavFloat?.(state)
}, { immediate: true })
const desktop = Boolean(window.electronAPI)
const brandAnim = ref(0)
let brandAnimTimer = null
const BRAND_ANIM_COUNT = 6

const playBrandAnim = () => {
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) return
  if (brandAnimTimer) window.clearTimeout(brandAnimTimer)
  brandAnim.value = 0
  window.requestAnimationFrame(() => {
    brandAnim.value = 1 + Math.floor(Math.random() * BRAND_ANIM_COUNT)
  })
  brandAnimTimer = window.setTimeout(() => {
    brandAnim.value = 0
    brandAnimTimer = null
  }, 600)
}
const goHome = () => router.push('/')
const scrollMemory = new Map()
const routeKey = route => route.name === 'Project' ? `project:${route.params.id}` : String(route.name || route.path)
const activeScroller = () => document.querySelector('.bp-main-outlet.is-rail-layout') || window
router.beforeEach((to, from) => {
  const scroller = activeScroller()
  scrollMemory.set(routeKey(from), scroller === window ? window.scrollY : scroller.scrollTop)
  document.querySelectorAll('dialog[open]').forEach(dialog => {
    try { dialog.close() } catch { /* 已经关闭 */ }
  })
})
router.afterEach(async to => {
  if (to.name !== 'Project' || to.params.section !== 'latex') window.electronAPI?.texcraft?.hide?.().catch(() => {})
  const projectId = to.name === 'Project' ? Number(to.params.id) : null
  window.electronAPI?.browser?.setActiveProject(projectId).catch(() => {})
  const y = scrollMemory.get(routeKey(to)) || 0
  let restoreTries = 0
  const restore = () => {
    const scroller = activeScroller()
    if (scroller === window) window.scrollTo(0, y)
    else scroller.scrollTop = y
    const current = scroller === window ? window.scrollY : scroller.scrollTop
    // 仅当目标位置还因布局未撑开被钳制时重试；一旦到位立即停止，不覆盖用户后续主动滚动。
    restoreTries += 1
    if (Math.abs(current - y) > 2 && restoreTries < 15) window.setTimeout(restore, 60)
  }
  await nextTick()
  window.requestAnimationFrame(restore)
})
const preventFileDrop = event => {
  if (event.dataTransfer?.types?.includes('Files')) event.preventDefault()
}
let projectSyncTimer = null
let unsubscribeProject = null
let unsubscribeBrowserOpen = null
let unsubscribeTrayChat = null
let unsubscribeDeepLink = null
let unsubscribeTrayProject = null
let unsubscribeTrayNewChat = null
async function openBrowserRequest({ projectId, url, scope }) {
  if ((Number(projectId) || 0) <= 0) {
    const handled = window.dispatchEvent(new CustomEvent('bp:hub-open-web', { detail: { url }, cancelable: true })) === false
    if (handled) return
    try { await workbench.openWeb(0, url, '', 'main') } catch { /* fall back to external below */ }
    try { localStorage.setItem('bong:hub-ai-workbench-open', '1') } catch { /* ignore */ }
    if (route.name !== 'HubAi') router.push({ name: 'HubAi' }).catch(() => {})
    return
  }
  const paneScope = scope === 'clone' ? 'clone' : 'main'
  try {
    const result = await workbench.openWeb(projectId, url, '', paneScope)
    if (['limit', 'invalid'].includes(result)) {
      await window.electronAPI.browser.openExternal(url)
      return
    }
    if (paneScope !== 'clone') await router.push({ name: 'Project', params: { id: projectId, section: 'workbench' } })
  } catch {
    await window.electronAPI.browser.openExternal(url).catch(() => {})
  }
}
let projectSyncPromise = null
let projectSyncPending = false
async function syncProjects() {
  if (projectSyncPromise) { projectSyncPending = true; return projectSyncPromise }
  projectSyncPromise = (async () => {
    try {
      await projectStore.load()
      for (const tab of tabsStore.tabs) {
        const project = projectStore.projects.find(item => item.id === tab.id)
        if (project && (project.name !== tab.name || project.status !== tab.status)) tabsStore.update(project)
      }
    } catch { /* 下一次数据库变更再重试 */ }
  })()
  try { await projectSyncPromise } finally {
    projectSyncPromise = null
    if (projectSyncPending) {
      projectSyncPending = false
      syncProjects()
    }
  }
}
function scheduleProjectSync() {
  clearTimeout(projectSyncTimer)
  projectSyncTimer = setTimeout(syncProjects, 120)
}

const notifiedChats = new Map()
let traySyncTimer = null
const projectLabel = id => projectStore.projects.find(item => Number(item.id) === Number(id))?.name || `项目 ${id}`
function trayPayload() {
  const running = (kimi.runningSessions || [])
    .filter(item => item.projectId && item.sessionId)
    .map(item => ({ projectId: item.projectId, sessionId: item.sessionId, projectName: projectLabel(item.projectId), title: item.title || kimi.statusFor?.(item.sessionId)?.title || '对话' }))
  const errors = Object.entries(kimi.failureProjects || {})
    .map(([id, info]) => ({
      projectId: Number(id),
      sessionId: String(info?.sessionId || ''),
      projectName: projectLabel(id),
      title: kimi.statusFor?.(String(info?.sessionId || ''))?.title || '对话',
      at: Number(info?.at) || 0
    }))
    .filter(item => item.projectId > 0)
  const done = []
  for (const [projectId, alert] of Object.entries(kimi.projectAlerts || {})) {
    if (Number(projectId) <= 0) continue
    for (const [sessionId, at] of Object.entries(alert?.sessions || {})) {
      done.push({ projectId: Number(projectId), sessionId, projectName: projectLabel(projectId), title: kimi.statusFor?.(sessionId)?.title || '对话', at: Number(at) || 0 })
    }
  }
  const recent = navFloatRecent.value.map(item => ({ projectId: item.projectId, projectName: item.projectName, section: item.section }))
  return { running, errors, done, recent }
}
function scheduleTraySync() {
  clearTimeout(traySyncTimer)
  traySyncTimer = setTimeout(() => window.electronAPI?.tray?.sync(trayPayload()), 150)
}
async function openChatFromTray(payload) {
  const projectId = Number(payload?.projectId)
  if (!Number.isSafeInteger(projectId) || projectId <= 0) return
  const sessionId = String(payload?.sessionId || '')
  await router.push({ name: 'Project', params: { id: projectId, section: 'chat' }, query: sessionId ? { session: sessionId } : {} }).catch(() => {})
}
async function openNewChatFromTray() {
  const currentId = route.name === 'Project' ? Number(route.params.id) : 0
  const fallbackId = currentId
    || recentProjects.value.find(id => projectStore.projects.some(item => Number(item.id) === id))
    || Number(projectStore.projects[0]?.id)
    || 0
  if (!fallbackId) return
  await router.push({ name: 'Project', params: { id: fallbackId, section: 'chat' } }).catch(() => {})
  await nextTick()
  requestNewChat()
}
async function openDeepLink(payload) {
  const projectId = Number(payload?.projectId)
  const session = String(payload?.session || '')
  const side = String(payload?.side || '')
  const query = { ...(session ? { session } : {}), ...(side ? { side } : {}) }
  if (payload?.hub || projectId === 0) {
    await router.push({ path: '/hub/ai', query }).catch(() => {})
    return
  }
  if (!Number.isSafeInteger(projectId) || projectId <= 0) return
  const section = String(payload?.section || 'assets')
  await router.push({ name: 'Project', params: { id: projectId, section }, query }).catch(() => {})
}
async function openProjectFromTray(payload) {
  if (payload?.overview) {
    await router.push('/').catch(() => {})
    return
  }
  const projectId = Number(payload?.projectId)
  if (!Number.isSafeInteger(projectId) || projectId <= 0) return
  const section = String(payload?.section || 'assets')
  await router.push({ name: 'Project', params: { id: projectId, section } }).catch(() => {})
}
watch([() => kimi.runningSessions, () => kimi.projectAlerts, () => kimi.failureProjects, () => projectStore.projects, recentProjects, () => route.fullPath], scheduleTraySync, { deep: true })
watch(() => kimi.projectAlerts, alerts => {
  const now = Date.now()
  for (const [projectId, alert] of Object.entries(alerts || {})) {
    for (const [sessionId, at] of Object.entries(alert?.sessions || {})) {
      const key = `${sessionId}:${at}`
      if (notifiedChats.has(key)) continue
      notifiedChats.set(key, now)
      window.electronAPI?.tray?.notify({ projectId: Number(projectId), sessionId, projectName: projectLabel(projectId), title: kimi.statusFor?.(sessionId)?.title || '对话' })
    }
  }
  if (notifiedChats.size > 200) {
    for (const [key, at] of notifiedChats) if (now - at > 24 * 60 * 60 * 1000) notifiedChats.delete(key)
  }
}, { deep: true })

watch(() => route.fullPath, () => {
  closeNavFloatMenu()
  closeRailMenu()
  if (navbarKeyboard) closeNavbar()
})
function openExternalPdfEditor(payload) {
  if (!payload?.projectId || !payload?.ref || externalPdfEditor.value) return
  externalPdfEditor.value = { projectId: Number(payload.projectId), ref: payload.ref, name: payload.name || 'PDF' }
  nextTick(() => nextTick(() => { externalPdfEditorRef.value?.open?.() }))
}
onMounted(() => {
  window.addEventListener('dragover', preventFileDrop)
  window.addEventListener('drop', preventFileDrop)
  window.addEventListener('resize', closeNavFloatMenu)
  window.addEventListener('blur', closeNavFloatMenu)
  window.addEventListener('resize', closeRailMenu)
  window.addEventListener('blur', closeRailMenu)
  document.addEventListener('pointerdown', closeNavFloatMenu, true)
  document.addEventListener('pointerdown', onRailMenuPointerDown, true)
  document.addEventListener('keydown', onNavbarDocumentKeydown)
  window.addEventListener('bp:toggle-navbar-from-rail', toggleNavbarFromRail)
  window.addEventListener('bp:open-navbar-menu', openNavbarMenuFromRail)
  unsubscribeToggleNavbar = window.electronAPI?.onToggleNavbar?.(() => toggleNavbarFromKeyboard()) || null
  unsubscribeNavFloatClick = window.electronAPI?.onNavFloatClick?.(() => {
    closeNavFloatMenu()
    toggleNavbar()
  }) || null
  unsubscribeNavFloatMenu = null
  unsubscribeNavFloatAction = window.electronAPI?.onNavFloatAction?.(payload => {
    if (payload.action === 'home') goHome()
    else if (payload.action === 'recent') {
      if (payload.projectId) router.push({ name: 'Project', params: { id: payload.projectId, section: payload.section || 'assets' } }).catch(() => {})
    } else if (payload.action === 'status') {
      if (payload.projectId) router.push({ name: 'Project', params: { id: payload.projectId, section: 'chat' }, query: payload.sessionId ? { session: payload.sessionId } : {} }).catch(() => {})
    }
  }) || null
  unsubscribePdfEditor = window.electronAPI?.onOpenPdfEditor?.(openExternalPdfEditor) || null
  unsubscribeDataTransfer = window.electronAPI?.onDataTransferProgress?.(payload => {
    if (payload.done) dataTransfer.value = null
    else dataTransfer.value = { action: payload.action === 'import' ? '导入' : '导出', message: payload.message || '正在处理…' }
  }) || null
  unsubscribeTitlebarHover = window.electronAPI?.onTitlebarHover?.(payload => {
    if (isOverview.value) return
    if (isTitlebarOverSplitClone(payload?.x)) {
      if (navbarOpen.value) closeNavbar()
      window.dispatchEvent(new CustomEvent('bp:reveal-workbench-chrome', { detail: { paneKey: 'clone' } }))
      return
    }
    if (navbarOpen.value) return
    openNavbar()
  }) || null
  document.addEventListener('pointerdown', onNavbarBlankPointerDown)
  window.electronAPI?.updateNavFloat?.(navFloatState.value)
  unsubscribeProject = window.electronAPI?.onProjectDbChange?.(scheduleProjectSync) || null
  unsubscribeBrowserOpen = window.electronAPI?.browser?.onOpen(openBrowserRequest) || null
  unsubscribeTrayChat = window.electronAPI?.tray?.onOpenChat?.(openChatFromTray) || null
  unsubscribeDeepLink = window.electronAPI?.onOpenDeepLink?.(payload => { openDeepLink(payload).catch(() => {}) }) || null
  unsubscribeTrayProject = window.electronAPI?.tray?.onOpenProject?.(openProjectFromTray) || null
  unsubscribeTrayNewChat = window.electronAPI?.tray?.onNewChat?.(() => { openNewChatFromTray().catch(() => {}) }) || null
  projectStore.load().then(scheduleTraySync).catch(() => {})
  kimi.startGlobal().catch(() => {})
})
onUnmounted(() => {
  clearTimeout(projectSyncTimer)
  clearTimeout(traySyncTimer)
  unsubscribeProject?.()
  unsubscribeBrowserOpen?.()
  unsubscribeTrayChat?.()
  unsubscribeDeepLink?.()
  unsubscribeTrayProject?.()
  unsubscribeTrayNewChat?.()
  window.removeEventListener('dragover', preventFileDrop)
  window.removeEventListener('drop', preventFileDrop)
  window.removeEventListener('resize', closeNavFloatMenu)
  window.removeEventListener('blur', closeNavFloatMenu)
  window.removeEventListener('resize', closeRailMenu)
  window.removeEventListener('blur', closeRailMenu)
  document.removeEventListener('pointerdown', closeNavFloatMenu, true)
  document.removeEventListener('pointerdown', onRailMenuPointerDown, true)
  document.removeEventListener('keydown', onNavbarDocumentKeydown)
  window.removeEventListener('bp:toggle-navbar-from-rail', toggleNavbarFromRail)
  window.removeEventListener('bp:open-navbar-menu', openNavbarMenuFromRail)
  unsubscribeTitlebarHover?.()
  unsubscribeToggleNavbar?.()
  unsubscribeNavFloatClick?.()
  unsubscribeNavFloatMenu?.()
  unsubscribeNavFloatAction?.()
  unsubscribeDataTransfer?.()
  unsubscribePdfEditor?.()
  window.electronAPI?.updateNavFloat?.({ visible: false })
  document.removeEventListener('pointerdown', onNavbarBlankPointerDown)
  clearNavbarTimer()
  document.body.classList.remove('bp-navbar-open')
})
</script>

<template>
  <div id="bp-navbar-shell" class="bp-navbar-shell" :class="{ 'is-open': navbarShown, 'is-docked': isOverview || isPaperWatch || isHubRoute }" @pointermove="onNavbarInteraction" @pointerdown="onNavbarInteraction" @wheel="onNavbarInteraction" @keydown="onNavbarInteraction" @focusin="onNavbarInteraction">
    <header class="bp-navbar" :inert="!navbarShown">
      <div class="bp-navbar-brand">
        <div class="bp-brand-link">
          <button type="button" class="bp-brand-icon" :class="brandAnim ? `is-anim-${brandAnim}` : ''" aria-label="BongProject 项目总览" title="BongProject" @mouseenter="playBrandAnim" @click="goHome">
            <svg class="bp-brand-mark" viewBox="0 0 32 32" aria-hidden="true">
              <path class="bp-brand-mark-ghost" d="M9.5 6.5H18c4 0 6.5 2.1 6.5 5.2 0 2.3-1.4 3.8-3.5 4.5 3 .6 5 2.6 5 5.5 0 3.4-2.7 5.6-7 5.6H9.5Z" />
              <path class="bp-brand-mark-path" d="M9.5 6.5H18c4 0 6.5 2.1 6.5 5.2 0 2.3-1.4 3.8-3.5 4.5 3 .6 5 2.6 5 5.5 0 3.4-2.7 5.6-7 5.6H9.5Z" />
              <circle class="bp-brand-mark-dot" cx="25.6" cy="7.2" r="1.5" />
            </svg>
          </button>
          <RouterLink to="/" class="bp-brand-text-link" aria-label="BongProject 项目总览">
            <span class="bp-brand-wordmark" role="img" aria-label="BongProject">
              <span class="bp-brand-word"><span class="bp-brand-letter" style="--i:0">B</span><span class="bp-brand-letter" style="--i:1">o</span><span class="bp-brand-letter" style="--i:2">n</span><span class="bp-brand-letter" style="--i:3">g</span></span>
              <span class="bp-brand-word bp-brand-word-project"><span class="bp-brand-letter bp-brand-accent" style="--i:4">P</span><span class="bp-brand-letter" style="--i:5">r</span><span class="bp-brand-letter" style="--i:6">o</span><span class="bp-brand-letter" style="--i:7">j</span><span class="bp-brand-letter" style="--i:8">e</span><span class="bp-brand-letter" style="--i:9">c</span><span class="bp-brand-letter" style="--i:10">t</span></span>
              <span class="bp-brand-sup" aria-hidden="true"></span>
            </span>
          </RouterLink>
        </div>
      </div>
      <button v-if="desktop && route.name === 'Project'" type="button" class="bp-last-hub-tab-btn" :class="{ active: lastHubBtnActive }" :title="lastHubBtnTitle" :aria-label="lastHubBtnTitle" @click="goLastHubTab">
        <svg viewBox="0 0 24 24" aria-hidden="true" v-html="lastHubTab.icon"></svg>
      </button>
      <div v-if="desktop" class="bp-navbar-nav"><ProjectTabs /></div>
    </header>
  </div>
  <div v-if="railMenu.visible" ref="railMenuRef" class="bp-overview-menu bp-cmenu bp-nav-float-menu bp-rail-float-menu" :style="railMenuStyle" role="menu" aria-label="项目快捷跳转" @click.stop @contextmenu.prevent>
    <template v-for="(item, index) in navFloatMenuModel" :key="`rail-menu-${index}`">
      <div v-if="item.separator" class="bp-overview-menu-divider" role="separator"></div>
      <button v-else-if="item.action === 'home'" type="button" class="bp-overview-menu-item" role="menuitem" @click="onRailMenuAction(item)">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="4" width="7" height="7" rx="1.6"/><rect x="13.5" y="4" width="7" height="7" rx="1.6"/><rect x="3.5" y="13" width="7" height="7" rx="1.6"/><rect x="13.5" y="13" width="7" height="7" rx="1.6"/></svg>
        <span>{{ item.label }}</span>
      </button>
      <button v-else type="button" class="bp-overview-menu-item bp-nav-float-menu-item" role="menuitem" @click="onRailMenuAction(item)">
        <span class="bp-nav-float-menu-name" :title="item.label">{{ item.label }}</span>
        <span v-if="item.meta" class="bp-nav-float-menu-meta" :class="item.meta === '运行中' ? 'is-running' : item.meta === '报错' ? 'is-error' : 'is-done'">{{ item.meta }}</span>
      </button>
    </template>
  </div>
  <main v-if="desktop" id="main" class="bp-main" :class="{ 'bp-main-with-hub-rail': showGlobalHubRail }">
    <GlobalHubRail v-show="showGlobalHubRail" />
    <div class="bp-main-outlet" :class="{ 'is-rail-layout': showGlobalHubRail, 'bp-hub-tab-scope': showGlobalHubRail }">
      <RouterView v-slot="{ Component, route }">
        <KeepAlive :max="30">
          <component :is="Component" :key="isPaperWatch ? 'paper-watch' : route.name === 'Project' ? `project:${route.params.id}` : String(route.name || route.path)" />
        </KeepAlive>
      </RouterView>
    </div>
  </main>
  <main v-else class="bp-main"><div class="bp-panel bp-empty"><h1>请在 BongProject 桌面应用打开</h1><p>本地目录和文件需要通过桌面应用选择。</p></div></main>
  <div v-if="desktop && showUpdate" class="bp-update-anchor"><UpdateButton /></div>
  <PdfToolsDialog v-if="externalPdfEditor" ref="externalPdfEditorRef" :project-id="externalPdfEditor.projectId" :file-ref="externalPdfEditor.ref" :name="externalPdfEditor.name" @closed="externalPdfEditor = null" />
  <UndoToast />
  <HubUndoToast />
  <ScreenshotSaveDialog />
  <div v-if="dataTransfer" class="bp-data-transfer" role="status" aria-live="polite">
    <span class="bp-data-transfer-spinner" aria-hidden="true"></span>
    <span>{{ dataTransfer.action }}：{{ dataTransfer.message }}</span>
  </div>
</template>

<style scoped>
.bp-main-outlet { display: contents; }
.bp-main.bp-main-with-hub-rail { display: flex; align-items: stretch; height: calc(100vh - var(--bm-navbar-height, 45px)); min-height: 0; overflow: visible; }
.bp-main-outlet.is-rail-layout { display: block; flex: 1; min-width: 0; min-height: 0; overflow-y: auto; overflow-x: hidden; }
.bp-main-outlet.is-rail-layout :deep(.pw-dock-wrap) { top: 0; }
.bp-data-transfer { position: fixed; z-index: 1300; left: 50%; bottom: 28px; transform: translateX(-50%); display: flex; align-items: center; gap: 8px; max-width: min(560px, calc(100vw - 48px)); padding: 12px 16px; border: 1px solid var(--bm-border-default); border-radius: 999px; background: var(--bm-bg-card); box-shadow: var(--bm-shadow-md); color: var(--bm-text-primary); font-size: 13px; }
.bp-data-transfer-spinner { width: 14px; height: 14px; flex: none; border: 2px solid color-mix(in srgb, var(--bm-text-muted) 35%, transparent); border-top-color: var(--bm-accent-blue); border-radius: 50%; animation: bp-data-transfer-spin .8s linear infinite; }
@keyframes bp-data-transfer-spin { to { transform: rotate(360deg); } }
</style>
