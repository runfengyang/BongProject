<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import ProjectTabs from './components/ProjectTabs.vue'
import UndoToast from './components/UndoToast.vue'
import UpdateButton from './components/UpdateButton.vue'
import { useProjectStore } from './stores/project-store'
import { useTabsStore } from './stores/tab-store'
import { useKimiLiveStore } from './stores/kimi-live-store'
import { useWorkbenchStore } from './stores/workbench-store'
import { projectColor } from './utils/project-color'
import { nativeWebviewRect, nativeWebviewSuspended } from './utils/native-webview.mjs'
import { requestNewChat } from './utils/new-chat-request.mjs'

const route = useRoute()
const router = useRouter()
const isOverview = computed(() => route.name === 'Projects')
const isPaperWatch = computed(() => route.path.startsWith('/paper-watch'))
const projectStore = useProjectStore()
const tabsStore = useTabsStore()
const kimi = useKimiLiveStore()
const workbench = useWorkbenchStore()
const navbarOpen = ref(false)
const navbarShown = computed(() => navbarOpen.value || isOverview.value || isPaperWatch.value)
let navbarHideTimer = null
let navbarKeyboard = false
let unsubscribeTitlebarHover = null
let unsubscribeToggleNavbar = null
const NAV_FLOAT_POS_KEY = 'bongproject:nav-float-pos'
const NAV_FLOAT_MARGIN = 4
const navFloatStored = (() => {
  try {
    const saved = JSON.parse(localStorage.getItem(NAV_FLOAT_POS_KEY) || 'null')
    if (saved && Number.isFinite(saved.rx) && Number.isFinite(saved.ry)) return { ratio: { rx: saved.rx, ry: saved.ry }, legacy: null }
    if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) return { ratio: null, legacy: { x: saved.x, y: saved.y } }
  } catch { /* ignore invalid stored position */ }
  return { ratio: null, legacy: null }
})()
const navFloatRatio = ref(navFloatStored.ratio)
const navFloatPos = ref(null)
let legacyNavFloatPos = navFloatStored.legacy
const navFloatDragging = ref(false)
const navFloatHover = ref(0)
const navFloatHoverClass = computed(() => navFloatHover.value ? `hv-${navFloatHover.value}` : '')
let navFloatHoverTimer = null
let lastNavFloatHover = 0
const NAV_FLOAT_HOVER_COUNT = 5
const navFloatAccent = computed(() => projectColor(route.name === 'Project' ? Number(route.params.id) : 0))
const navFloatAvoidPos = ref(null)
const navFloatStyle = computed(() => {
  const pos = navFloatAvoidPos.value || navFloatPos.value
  return {
    ...(pos ? { left: `${pos.x}px`, top: `${pos.y}px` } : {}),
    '--bp-nav-float-accent': navFloatAccent.value
  }
})
function navFloatBaseRect() {
  const el = document.querySelector('.bp-nav-float')
  if (!el) return null
  const width = el.offsetWidth || 48
  const height = el.offsetHeight || 38
  if (navFloatPos.value) return { x: navFloatPos.value.x, y: navFloatPos.value.y, width, height }
  return {
    x: Math.round(window.innerWidth - window.innerWidth * 0.036 - width),
    y: Math.round(window.innerHeight * 0.23),
    width,
    height
  }
}
function updateNavFloatAvoid() {
  if (navFloatDragging.value) { navFloatAvoidPos.value = null; return }
  const base = navFloatBaseRect()
  const web = nativeWebviewRect.value
  if (!base || !web) { navFloatAvoidPos.value = null; return }
  const { width: w, height: h } = base
  const margin = 4
  const maxX = Math.max(margin, window.innerWidth - w - margin)
  const maxY = Math.max(margin, window.innerHeight - h - margin)
  const overlaps = (x, y) => x < web.right && x + w > web.left && y < web.bottom && y + h > web.top
  if (!overlaps(base.x, base.y)) { navFloatAvoidPos.value = null; return }
  const inside = (x, y) => x >= margin && x <= maxX && y >= margin && y <= maxY && !overlaps(x, y)
  const clampX = value => Math.min(maxX, Math.max(margin, value))
  const clampY = value => Math.min(maxY, Math.max(margin, value))
  const candidates = [
    { x: web.left - w - 10, y: base.y },
    { x: web.right + 10, y: base.y },
    { x: clampX(base.x), y: 4 },
    { x: web.left - w - 10, y: 4 },
    { x: web.right + 10, y: 4 },
    { x: clampX(base.x), y: web.top - h - 10 },
    { x: clampX(base.x), y: web.bottom + 10 },
    { x: 3, y: clampY(base.y) }
  ]
  // 松手位置落在网页区域内时，吸附到离落点最近的可放置位置（而不是固定顺序的第一个）。
  const safe = candidates
    .map(item => ({ x: Math.round(item.x), y: Math.round(item.y) }))
    .filter(item => inside(item.x, item.y))
    .sort((a, b) => ((a.x - base.x) ** 2 + (a.y - base.y) ** 2) - ((b.x - base.x) ** 2 + (b.y - base.y) ** 2))[0]
  navFloatAvoidPos.value = safe || { x: 3, y: 4 }
}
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
const navFloatMenu = ref({ visible: false, x: 0, y: 0 })
const navFloatMenuRef = ref(null)
const navFloatMenuStyle = computed(() => ({ left: `${navFloatMenu.value.x}px`, top: `${navFloatMenu.value.y}px` }))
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
  .sort((a, b) => b.at - a.at))
const navFloatHasStatuses = computed(() => Boolean(navFloatRunning.value.length || navFloatErrors.value.length || navFloatDone.value.length))
let navFloatDrag = null
let navFloatDraggedAt = 0
function playNavFloatHover() {
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) return
  if (navFloatHoverTimer) window.clearTimeout(navFloatHoverTimer)
  let pick = 1 + Math.floor(Math.random() * NAV_FLOAT_HOVER_COUNT)
  if (pick === lastNavFloatHover) pick = (pick % NAV_FLOAT_HOVER_COUNT) + 1
  lastNavFloatHover = pick
  navFloatHover.value = 0
  window.requestAnimationFrame(() => {
    navFloatHover.value = pick
  })
  navFloatHoverTimer = window.setTimeout(() => {
    navFloatHover.value = 0
    navFloatHoverTimer = null
  }, 760)
}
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
  if (isOverview.value || isPaperWatch.value) return
  if (navbarOpen.value) { closeNavbar(); return }
  navbarKeyboard = true
  navbarOpen.value = true
  clearNavbarTimer()
}
function openNavbarMenuFromRail(event) {
  const { x, y } = event?.detail || {}
  if (!Number.isFinite(Number(x)) || !Number.isFinite(Number(y))) return
  openNavFloatMenu({ clientX: Number(x), clientY: Number(y) })
}
watch(isOverview, async overview => {
  if (overview) closeNavbar()
  else { await nextTick(); initNavFloatPosition() }
})
function onNavbarInteraction() {
  scheduleNavbarAutoHide()
}
function onNavbarDocumentKeydown(event) {
  if (event.key === 'Escape') {
    if (navFloatMenu.value.visible) closeNavFloatMenu()
    if (navbarOpen.value) closeNavbar()
    return
  }
  if (event.repeat || event.altKey) return
  if ((event.metaKey || event.ctrlKey) && event.shiftKey && (event.code === 'KeyM' || event.key.toLowerCase() === 'm')) {
    event.preventDefault()
    toggleNavbarFromKeyboard()
  }
}
function persistNavFloatPos() {
  try {
    if (navFloatRatio.value) localStorage.setItem(NAV_FLOAT_POS_KEY, JSON.stringify(navFloatRatio.value))
    else localStorage.removeItem(NAV_FLOAT_POS_KEY)
  } catch { /* ignore storage errors */ }
}
function navFloatSpan(el) {
  const rect = el.getBoundingClientRect()
  return {
    spanX: Math.max(1, window.innerWidth - rect.width - NAV_FLOAT_MARGIN * 2),
    spanY: Math.max(1, window.innerHeight - rect.height - NAV_FLOAT_MARGIN * 2)
  }
}
function applyNavFloatRatio() {
  if (!navFloatRatio.value) return
  const el = document.querySelector('.bp-nav-float')
  if (!el) return
  const { spanX, spanY } = navFloatSpan(el)
  const rx = Math.min(1, Math.max(0, navFloatRatio.value.rx))
  const ry = Math.min(1, Math.max(0, navFloatRatio.value.ry))
  navFloatPos.value = {
    x: Math.round(NAV_FLOAT_MARGIN + rx * spanX),
    y: Math.round(NAV_FLOAT_MARGIN + ry * spanY)
  }
}
function initNavFloatPosition() {
  const el = document.querySelector('.bp-nav-float')
  if (!el) return
  if (legacyNavFloatPos) {
    const { spanX, spanY } = navFloatSpan(el)
    navFloatRatio.value = {
      rx: Math.min(1, Math.max(0, (legacyNavFloatPos.x - NAV_FLOAT_MARGIN) / spanX)),
      ry: Math.min(1, Math.max(0, (legacyNavFloatPos.y - NAV_FLOAT_MARGIN) / spanY))
    }
    legacyNavFloatPos = null
    persistNavFloatPos()
  }
  applyNavFloatRatio()
}
watch([navRunningCount, navDoneCount, navErrorCount], () => {
  if (!navFloatDragging.value) nextTick(applyNavFloatRatio)
  nextTick(updateNavFloatAvoid)
})
watch([nativeWebviewRect, navFloatPos], () => nextTick(updateNavFloatAvoid))
function onNavFloatPointerDown(event) {
  if (event.button !== 0) return
  navFloatAvoidPos.value = null
  nativeWebviewSuspended.value = true
  const rect = event.currentTarget.getBoundingClientRect()
  navFloatDrag = {
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    offsetX: event.clientX - rect.left,
    offsetY: event.clientY - rect.top,
    width: rect.width,
    height: rect.height,
    moved: false
  }
  try { event.currentTarget.setPointerCapture?.(event.pointerId) } catch { /* synthetic or inactive pointer */ }
  window.addEventListener('pointermove', onNavFloatPointerMove)
  window.addEventListener('pointerup', onNavFloatPointerUp)
  window.addEventListener('pointercancel', onNavFloatPointerUp)
}
function onNavFloatPointerMove(event) {
  if (!navFloatDrag || event.pointerId !== navFloatDrag.pointerId) return
  const dx = event.clientX - navFloatDrag.startX
  const dy = event.clientY - navFloatDrag.startY
  if (!navFloatDrag.moved && Math.hypot(dx, dy) < 4) return
  navFloatDrag.moved = true
  navFloatDragging.value = true
  const maxX = Math.max(NAV_FLOAT_MARGIN, window.innerWidth - navFloatDrag.width - NAV_FLOAT_MARGIN)
  const maxY = Math.max(NAV_FLOAT_MARGIN, window.innerHeight - navFloatDrag.height - NAV_FLOAT_MARGIN)
  const x = Math.round(Math.min(Math.max(NAV_FLOAT_MARGIN, event.clientX - navFloatDrag.offsetX), maxX))
  const y = Math.round(Math.min(Math.max(NAV_FLOAT_MARGIN, event.clientY - navFloatDrag.offsetY), maxY))
  navFloatPos.value = { x, y }
  navFloatRatio.value = {
    rx: (x - NAV_FLOAT_MARGIN) / Math.max(1, maxX - NAV_FLOAT_MARGIN),
    ry: (y - NAV_FLOAT_MARGIN) / Math.max(1, maxY - NAV_FLOAT_MARGIN)
  }
  if (navbarOpen.value) scheduleNavbarAutoHide()
}
function onNavFloatPointerUp(event) {
  if (!navFloatDrag) return
  const moved = navFloatDrag.moved
  navFloatDrag = null
  navFloatDragging.value = false
  nativeWebviewSuspended.value = false
  window.removeEventListener('pointermove', onNavFloatPointerMove)
  window.removeEventListener('pointerup', onNavFloatPointerUp)
  window.removeEventListener('pointercancel', onNavFloatPointerUp)
  if (moved) {
    navFloatDraggedAt = performance.now()
    persistNavFloatPos()
  }
  nextTick(updateNavFloatAvoid)
}
function onNavFloatClick() {
  if (performance.now() - navFloatDraggedAt < 350) return
  closeNavFloatMenu()
  toggleNavbar()
}
function openNavFloatMenu(event) {
  if (navbarOpen.value) closeNavbar()
  const pad = 8
  const width = 132
  const height = 42 + (navFloatRecent.value.length + navFloatRunning.value.length + navFloatErrors.value.length + navFloatDone.value.length) * 27
  navFloatMenu.value = {
    visible: true,
    x: Math.round(Math.max(pad, Math.min(event.clientX, window.innerWidth - width - pad))),
    y: Math.round(Math.max(pad, Math.min(event.clientY, window.innerHeight - height - pad)))
  }
  nextTick(() => {
    const el = navFloatMenuRef.value
    if (!el || !navFloatMenu.value.visible) return
    const rect = el.getBoundingClientRect()
    const pos = avoidMenuOverWebview({
      x: Math.round(Math.max(pad, Math.min(event.clientX, window.innerWidth - rect.width - pad))),
      y: Math.round(Math.max(pad, Math.min(event.clientY, window.innerHeight - rect.height - pad)))
    }, rect.width, rect.height)
    navFloatMenu.value = { visible: true, x: pos.x, y: pos.y }
  })
}
function closeNavFloatMenu() {
  if (!navFloatMenu.value.visible) return
  navFloatMenu.value = { visible: false, x: 0, y: 0 }
}
function onNavbarBlankPointerDown(event) {
  if (!navbarOpen.value) return
  const target = event.target
  if (!(target instanceof Element)) return
  if (target.matches('.bp-workspace-rail')) return
  if (target.closest('a, button, input, select, textarea, label, summary, [role="button"], [role="menuitem"], [contenteditable="true"], [tabindex]:not([tabindex="-1"])')) return
  closeNavbar()
}
function onNavFloatMenuPointerDown(event) {
  if (!navFloatMenu.value.visible) return
  if (event.target instanceof Element && event.target.closest('.bp-nav-float-menu')) return
  closeNavFloatMenu()
}
function goHomeFromNavFloatMenu() {
  closeNavFloatMenu()
  goHome()
}
function openNavFloatStatus(item) {
  closeNavFloatMenu()
  if (!item?.projectId) return
  router.push({ name: 'Project', params: { id: item.projectId, section: 'chat' }, query: item.sessionId ? { session: item.sessionId } : {} }).catch(() => {})
}
function openNavFloatRecent(item) {
  closeNavFloatMenu()
  if (!item?.projectId) return
  router.push({ name: 'Project', params: { id: item.projectId, section: item.section || 'assets' } }).catch(() => {})
}
watch(navbarOpen, open => {
  document.body.classList.toggle('bp-navbar-open', open)
  window.dispatchEvent(new CustomEvent('bp:navbar', { detail: { open } }))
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
router.beforeEach((to, from) => {
  scrollMemory.set(routeKey(from), window.scrollY)
  document.querySelectorAll('dialog[open]').forEach(dialog => {
    try { dialog.close() } catch { /* 已经关闭 */ }
  })
})
router.afterEach(async to => {
  const projectId = to.name === 'Project' ? Number(to.params.id) : null
  window.electronAPI?.browser?.setActiveProject(projectId).catch(() => {})
  const y = scrollMemory.get(routeKey(to)) || 0
  const restore = () => window.scrollTo(0, y)
  await nextTick()
  window.requestAnimationFrame(restore)
  window.setTimeout(restore, 120)
})
const preventFileDrop = event => {
  if (event.dataTransfer?.types?.includes('Files')) event.preventDefault()
}
let projectSyncTimer = null
let unsubscribeProject = null
let unsubscribeBrowserOpen = null
let unsubscribeTrayChat = null
let unsubscribeTrayProject = null
let unsubscribeTrayNewChat = null
async function openBrowserRequest({ projectId, url, scope }) {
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
  if (navbarKeyboard) closeNavbar()
})
onMounted(() => {
  window.addEventListener('dragover', preventFileDrop)
  window.addEventListener('drop', preventFileDrop)
  window.addEventListener('resize', initNavFloatPosition)
  window.addEventListener('resize', updateNavFloatAvoid)
  window.addEventListener('resize', closeNavFloatMenu)
  window.addEventListener('blur', closeNavFloatMenu)
  document.addEventListener('keydown', onNavbarDocumentKeydown)
  window.addEventListener('bp:toggle-navbar-from-rail', toggleNavbarFromRail)
  window.addEventListener('bp:open-navbar-menu', openNavbarMenuFromRail)
  unsubscribeToggleNavbar = window.electronAPI?.onToggleNavbar?.(() => toggleNavbarFromKeyboard()) || null
  unsubscribeTitlebarHover = window.electronAPI?.onTitlebarHover?.(payload => {
    if (isOverview.value || navFloatDragging.value || navFloatMenu.value.visible) return
    if (isTitlebarOverSplitClone(payload?.x)) {
      if (navbarOpen.value) closeNavbar()
      window.dispatchEvent(new CustomEvent('bp:reveal-workbench-chrome', { detail: { paneKey: 'clone' } }))
      return
    }
    if (navbarOpen.value) return
    openNavbar()
  }) || null
  document.addEventListener('pointerdown', onNavFloatMenuPointerDown)
  document.addEventListener('pointerdown', onNavbarBlankPointerDown)
  initNavFloatPosition()
  nextTick(updateNavFloatAvoid)
  unsubscribeProject = window.electronAPI?.onProjectDbChange?.(scheduleProjectSync) || null
  unsubscribeBrowserOpen = window.electronAPI?.browser?.onOpen(openBrowserRequest) || null
  unsubscribeTrayChat = window.electronAPI?.tray?.onOpenChat?.(openChatFromTray) || null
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
  unsubscribeTrayProject?.()
  unsubscribeTrayNewChat?.()
  window.removeEventListener('dragover', preventFileDrop)
  window.removeEventListener('drop', preventFileDrop)
  window.removeEventListener('resize', initNavFloatPosition)
  window.removeEventListener('resize', updateNavFloatAvoid)
  window.removeEventListener('resize', closeNavFloatMenu)
  window.removeEventListener('blur', closeNavFloatMenu)
  document.removeEventListener('keydown', onNavbarDocumentKeydown)
  window.removeEventListener('bp:toggle-navbar-from-rail', toggleNavbarFromRail)
  window.removeEventListener('bp:open-navbar-menu', openNavbarMenuFromRail)
  unsubscribeTitlebarHover?.()
  unsubscribeToggleNavbar?.()
  document.removeEventListener('pointerdown', onNavFloatMenuPointerDown)
  document.removeEventListener('pointerdown', onNavbarBlankPointerDown)
  clearNavbarTimer()
  if (navFloatHoverTimer) window.clearTimeout(navFloatHoverTimer)
  document.body.classList.remove('bp-navbar-open')
})
</script>

<template>
  <button v-if="!isOverview" type="button" class="bp-nav-float" :class="[navFloatHoverClass, { active: navbarOpen, 'has-position': Boolean(navFloatPos || navFloatAvoidPos), dragging: navFloatDragging, 'is-running': Boolean(navRunningCount) }]" :style="navFloatStyle" :title="navTriggerTitle" :aria-label="navTriggerTitle" :aria-expanded="navbarOpen" aria-controls="bp-navbar-shell" @pointerenter="playNavFloatHover" @pointerdown="onNavFloatPointerDown" @click="onNavFloatClick" @contextmenu.prevent.stop="openNavFloatMenu">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="6.5" width="17" height="13" rx="2.2"/><path d="M6.5 3.5h11"/></svg>
    <span v-if="navErrorCount" class="bp-nav-float-badge error" aria-hidden="true">!</span>
    <span v-else-if="navDoneCount" class="bp-nav-float-badge done" aria-hidden="true">{{ navDoneCount > 99 ? '99+' : navDoneCount }}</span>
  </button>
  <div v-if="navFloatMenu.visible" ref="navFloatMenuRef" class="bp-overview-menu bp-cmenu bp-nav-float-menu" :style="navFloatMenuStyle" role="menu" aria-label="项目快捷跳转" @click.stop @contextmenu.prevent>
    <button type="button" class="bp-overview-menu-item" role="menuitem" @click="goHomeFromNavFloatMenu">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="4" width="7" height="7" rx="1.6"/><rect x="13.5" y="4" width="7" height="7" rx="1.6"/><rect x="3.5" y="13" width="7" height="7" rx="1.6"/><rect x="13.5" y="13" width="7" height="7" rx="1.6"/></svg>
      <span>项目概况</span>
    </button>
    <template v-if="navFloatRecent.length">
      <button v-for="item in navFloatRecent" :key="`recent-${item.projectId}`" type="button" class="bp-overview-menu-item bp-nav-float-menu-item" role="menuitem" @click="openNavFloatRecent(item)">
        <span class="bp-nav-float-menu-name" :title="item.projectName">{{ item.projectName }}</span>
      </button>
    </template>
    <template v-if="navFloatHasStatuses">
      <div class="bp-overview-menu-divider" role="separator"></div>
      <template v-if="navFloatRunning.length">
        <button v-for="item in navFloatRunning" :key="`run-${item.projectId}`" type="button" class="bp-overview-menu-item bp-nav-float-menu-item" role="menuitem" @click="openNavFloatStatus(item)">
          <span class="bp-nav-float-menu-name" :title="item.projectName">{{ item.projectName }}</span>
          <span class="bp-nav-float-menu-meta is-running">运行中</span>
        </button>
      </template>
      <template v-if="navFloatErrors.length">
        <div v-if="navFloatRunning.length" class="bp-overview-menu-divider" role="separator"></div>
        <button v-for="item in navFloatErrors" :key="`err-${item.projectId}`" type="button" class="bp-overview-menu-item bp-nav-float-menu-item" role="menuitem" @click="openNavFloatStatus(item)">
          <span class="bp-nav-float-menu-name" :title="item.projectName">{{ item.projectName }}</span>
          <span class="bp-nav-float-menu-meta is-error">报错</span>
        </button>
      </template>
      <template v-if="navFloatDone.length">
        <div v-if="navFloatRunning.length || navFloatErrors.length" class="bp-overview-menu-divider" role="separator"></div>
        <button v-for="item in navFloatDone" :key="`done-${item.projectId}`" type="button" class="bp-overview-menu-item bp-nav-float-menu-item" role="menuitem" @click="openNavFloatStatus(item)">
          <span class="bp-nav-float-menu-name" :title="item.projectName">{{ item.projectName }}</span>
          <span class="bp-nav-float-menu-meta is-done">{{ item.count > 1 ? `${item.count} 条完成` : '已完成' }}</span>
        </button>
      </template>
    </template>
  </div>
  <div id="bp-navbar-shell" class="bp-navbar-shell" :class="{ 'is-open': navbarShown, 'is-docked': isOverview || isPaperWatch }" @pointermove="onNavbarInteraction" @pointerdown="onNavbarInteraction" @wheel="onNavbarInteraction" @keydown="onNavbarInteraction" @focusin="onNavbarInteraction">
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
      <div v-if="desktop" class="bp-navbar-nav"><ProjectTabs /></div>
    </header>
  </div>
  <main v-if="desktop" id="main" class="bp-main">
    <RouterView v-slot="{ Component, route }">
      <KeepAlive :max="10">
        <component :is="Component" :key="isPaperWatch ? 'paper-watch' : route.name === 'Project' ? `project:${route.params.id}` : String(route.name || route.path)" />
      </KeepAlive>
    </RouterView>
  </main>
  <main v-else class="bp-main"><div class="bp-panel bp-empty"><h1>请在 BongProject 桌面应用打开</h1><p>本地目录和文件需要通过桌面应用选择。</p></div></main>
  <div v-if="desktop" class="bp-update-anchor"><UpdateButton /></div>
  <UndoToast />
</template>
