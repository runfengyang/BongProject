<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, provide, ref, watch } from 'vue'
import AssetWorkspaceView from './AssetWorkspaceView.vue'
import ProjectDetailView from './ProjectDetailView.vue'
import LiteratureView from './LiteratureView.vue'
import ProjectTasksView from './ProjectTasksView.vue'
import NotesView from './NotesView.vue'
import AiChatView from './AiChatView.vue'
import WorkbenchView from './WorkbenchView.vue'
import LatexView from './LatexView.vue'
import RailIcon from '../components/RailIcon.vue'
import ThemeDock from '../components/ThemeDock.vue'
import { errorMessage } from '../stores/project-store'
import { onLiveChange } from '../utils/live-sync.mjs'
import { initLatexAiStatus, latexAiStatus, clearLatexAiStatus } from '../utils/latex-ai-status.mjs'
import { initLatexCompileStatus, latexCompileState } from '../utils/latex-compile-status.mjs'
import { hideLatexNative, resumeLatexNative } from '../utils/latex-native-view.mjs'
import { useTabsStore } from '../stores/tab-store'
import { useThemeStore } from '../stores/theme-store'
import { useWorkbenchStore } from '../stores/workbench-store'
import { capability } from '../utils/platform-capabilities'
import { useRoute, useRouter } from 'vue-router'

const isMacPlatform = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '')
const props = defineProps({ projectId: { type: Number, required: true }, section: { type: String, default: 'assets' } })
const api = window.electronAPI
const tabs = useTabsStore()
const themeStore = useThemeStore()
const workbenchStore = useWorkbenchStore()
const project = ref(null)
const railRef = ref(null)
const railLinks = ref({})
const railGliderStyle = ref({ opacity: 0, width: '40px', height: '40px', transform: 'translate(0px, 0px)' })
const loading = ref(true)
const error = ref('')
const workbenchVisited = ref(false)
const latexVisited = ref(false)
// 长便签的预览 DOM 很大（成百上千个分段/公式），KeepAlive 会把它从文档里摘下再插回，
// 每次切回笔记都要重新样式计算与布局（实测 900 KB 便签 ~4s 卡顿）。笔记分区改为首次访问后
// 常驻 DOM，用 display:none 切换，避免反复 attach/detach。
const notesVisited = ref(false)
const workspaceMainRef = ref(null)
const cloneSection = ref('')
const cloneNoteRequest = ref(null)
let cloneNoteRequestSeq = 0
const splitRatio = ref(0.5)
const cloneWidth = ref(0)
const splitDragging = ref(false)
const railMenu = ref({ visible: false, x: 0, y: 0, section: '' })
const shotMenu = ref({ visible: false, x: 0, y: 0 })
const railDrag = ref({ active: false, section: '', overRight: false, x: 0, y: 0 })
const workbenchDropOver = ref(false)
const dropNotice = ref('')
let dropNoticeTimer = null
const brandAnim = ref(0)
let brandAnimTimer = null
const BRAND_ANIM_COUNT = 6
let railDragState = null
const WORKBENCH_DRAG_TYPE = 'application/x-bong-workbench-file'
let railDragClickGuard = null
let railDragClickTimer = null
let unsubscribeProject = null
let unsubscribeProjectLive = null
let unsubscribeScreenshot = null
let projectLiveTimer = null
let workspaceResizeObserver = null
const SPLIT_DIVIDER_WIDTH = 9
const ALL_SECTIONS = [
  { id: 'detail', label: '项目详情', cap: 'detail' },
  { id: 'workbench', label: '工作台', cap: 'workbench' },
  { id: 'assets', label: '资产', cap: 'assets' },
  { id: 'literature', label: '文献', cap: 'literature' },
  { id: 'tasks', label: '任务', cap: 'tasks' },
  { id: 'notes', label: '笔记', cap: 'notes' },
  { id: 'chat', label: 'AI 对话', cap: 'chat' },
  { id: 'latex', label: 'LaTeX', cap: 'latex' }
]
const hasLatex = Boolean(api?.latex)
const SECTIONS = ALL_SECTIONS.filter(item => item.cap !== 'latex' || (capability(item.cap) && hasLatex))
const showScreenshot = capability('screenshot')
const router = useRouter()
const route = useRoute()
// 只读取属于当前项目的路由参数：切换项目时旧组件会在卸载前看到新项目的路由，不能把别的项目的
// .tex 记到当前项目名下（否则每个项目 tab 都会打开同一个 tex）。
const routeProjectId = computed(() => Number(route.params.id))
const latexFile = computed(() => (routeProjectId.value === props.projectId ? String(route.query.file || '') : ''))
const latexRoot = computed(() => (routeProjectId.value === props.projectId ? String(route.query.root || '') : ''))
// 切到别的 tab 时路由查询参数会丢掉；记住上次打开的 .tex（按项目隔离），回来时仍停留在原文件。
function latexTargetKey(projectId = props.projectId) {
  return `bp-latex-target-${projectId}`
}
function readLatexTarget(projectId) {
  try {
    const saved = JSON.parse(localStorage.getItem(latexTargetKey(projectId)) || 'null')
    if (!saved || typeof saved !== 'object' || Number(saved.projectId) !== Number(projectId)) return { file: '', root: '' }
    return { file: String(saved.file || ''), root: String(saved.root || '') }
  } catch { return { file: '', root: '' } }
}
const rememberedLatex = ref(readLatexTarget(props.projectId))
// 路由显式给了 file 或 root 时只用路由参数（不拿 rememberedLatex 的另一半拼出「新 file + 旧 root」或「旧 file + 新 root」）；
// 两者都没给（例如切走 LaTeX tab 再切回来）才恢复上次记住的整对目标。
const hasRouteLatexTarget = computed(() => routeProjectId.value === props.projectId && Boolean(latexFile.value || latexRoot.value))
const latexTargetFile = computed(() => (hasRouteLatexTarget.value ? latexFile.value : rememberedLatex.value.file))
const latexTargetRoot = computed(() => (hasRouteLatexTarget.value ? latexRoot.value : rememberedLatex.value.root))
initLatexAiStatus()
initLatexCompileStatus()
const latexAiDot = computed(() => latexAiStatus(props.projectId))
const latexCompile = computed(() => latexCompileState(props.projectId))
// 右键菜单 / 主题菜单浮在原生 TeXCraft 视图上方：菜单打开时隐藏它，关闭后让它重新同步显示。
let latexNativeRestoreTimer = null
watch([() => railMenu.value.visible, () => shotMenu.value.visible, () => themeStore.menuOpen], ([rail, shot, theme], previous) => {
  clearTimeout(latexNativeRestoreTimer)
  latexNativeRestoreTimer = null
  if (rail || shot || theme) {
    hideLatexNative(props.projectId)
    return
  }
  // 主题菜单关闭时先让淡出过渡走完，再恢复原生视图，避免最后几帧被盖住
  if (previous?.[2]) latexNativeRestoreTimer = setTimeout(() => { latexNativeRestoreTimer = null; resumeLatexNative() }, 200)
  else resumeLatexNative()
})
// 「已完成」圆点在进入 LaTeX 视图后消失；「工作中」一直保留到任务结束。
watch([latexAiDot, () => props.section], ([status, section]) => {
  if (status === 'done' && section === 'latex') clearLatexAiStatus(props.projectId)
}, { immediate: true })
function persistLatexTarget(file, root) {
  const next = { file: String(file || ''), root: String(root || '') }
  rememberedLatex.value = next
  try { localStorage.setItem(latexTargetKey(), JSON.stringify({ ...next, projectId: props.projectId })) } catch { /* ignore */ }
}
watch([latexFile, latexRoot], ([file, root]) => {
  if ((!file && !root) || routeProjectId.value !== props.projectId) return
  persistLatexTarget(file, root)
}, { immediate: true })
// TeXCraft 侧栏固定文件夹/文件夹图标打开、或 MCP openFolder 直接切了共享编辑器目录时同步记忆，切 tab 回来仍打开它。
function onLatexTargetChange(target) {
  const file = String(target?.file || '')
  const root = String(target?.root || '')
  if (!root) return
  persistLatexTarget(file, root)
  if (props.section === 'latex' && routeProjectId.value === props.projectId) {
    const currentFile = String(route.query.file || '')
    const currentRoot = String(route.query.root || '')
    if (currentFile !== file || currentRoot !== root) {
      const query = { ...route.query }
      delete query.file
      delete query.root
      if (file) query.file = file
      if (root) query.root = root
      router.replace({ query }).catch(() => {})
    }
  }
}
watch(() => props.projectId, id => { rememberedLatex.value = readLatexTarget(id) })
function ensureSectionEnabled(section) {
  if (SECTIONS.some(item => item.id === section)) return
  router.replace({ name: 'Project', params: { id: props.projectId, section: SECTIONS[0]?.id || 'detail' } })
}
watch(() => props.section, section => ensureSectionEnabled(section), { immediate: true })
watch(() => props.projectId, () => ensureSectionEnabled(props.section))

function sectionLabel(id) {
  return SECTIONS.find(item => item.id === id)?.label || '其他'
}
function splitStorageKey(projectId) {
  return `bongproject:workspace-split:${projectId}`
}
function saveSplitState() {
  try {
    localStorage.setItem(splitStorageKey(props.projectId), JSON.stringify({ section: cloneSection.value, ratio: splitRatio.value }))
  } catch { /* 本地存储不可用时忽略 */ }
}
function restoreSplitState() {
  let saved = null
  try { saved = JSON.parse(localStorage.getItem(splitStorageKey(props.projectId)) || 'null') } catch { saved = null }
  if (!saved || typeof saved !== 'object') {
    if (props.section === 'latex') { cloneSection.value = ''; cloneWidth.value = 0 }
    return
  }
  const ratio = Number(saved.ratio)
  splitRatio.value = Number.isFinite(ratio) ? Math.max(0.25, Math.min(0.75, ratio)) : 0.5
  // LaTeX 分区独占主区域、不开任何分身；localStorage 保留进入 LaTeX 前的分身布局供切出时恢复。
  if (props.section === 'latex') {
    cloneSection.value = ''
    cloneWidth.value = 0
    return
  }
  cloneSection.value = saved.section !== 'latex' && SECTIONS.some(item => item.id === saved.section) ? saved.section : ''
  if (cloneSection.value) nextTick(measureCloneWidth)
}
// 只在内存里收起分身，不写 localStorage：切出 LaTeX 时由 restoreSplitState 恢复之前布局。
function suspendCloneForLatex() {
  if (!cloneSection.value) return
  cloneNoteRequest.value = null
  cloneSection.value = ''
  cloneWidth.value = 0
}
const railMenuLabel = computed(() => sectionLabel(railMenu.value.section))
const railMenuCanOpen = computed(() => props.section !== 'latex' && !cloneSection.value && railMenu.value.section !== 'latex')
const railMenuCanSwitch = computed(() => props.section !== 'latex' && Boolean(cloneSection.value) && railMenu.value.section !== cloneSection.value)
const railDropZoneStyle = computed(() => cloneSection.value
  ? { width: `${cloneWidth.value || Math.round((workspaceMainRef.value?.clientWidth || 0) * 0.5)}px` }
  : { width: '50%' })

async function openInCloneWorkbench(file) {
  closeRailMenu()
  if (props.section === 'latex') return 'invalid'
  if (!cloneSection.value) openClone('workbench')
  else if (cloneSection.value !== 'workbench') switchCloneTo('workbench')
  return workbenchStore.open(props.projectId, file, 'clone')
}

function playBrandAnim() {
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

function isWorkbenchFileDrag(event) {
  if (cloneSection.value !== 'workbench') return false
  const types = event.dataTransfer?.types || []
  return Array.from(types).includes(WORKBENCH_DRAG_TYPE)
}
function onCloneWorkbenchDragOver(event) {
  if (!isWorkbenchFileDrag(event)) return
  event.preventDefault()
  event.dataTransfer.dropEffect = 'copy'
  workbenchDropOver.value = true
}
function onCloneWorkbenchDragLeave(event) {
  if (!workbenchDropOver.value) return
  const related = event.relatedTarget
  if (related && event.currentTarget.contains(related)) return
  const rect = event.currentTarget.getBoundingClientRect()
  const stillInside = event.clientX > rect.left && event.clientX < rect.right && event.clientY > rect.top && event.clientY < rect.bottom
  if (!stillInside) workbenchDropOver.value = false
}
function clearWorkbenchDrop() {
  workbenchDropOver.value = false
}
function showDropNotice(text) {
  clearTimeout(dropNoticeTimer)
  dropNotice.value = String(text || '')
  if (!dropNotice.value) return
  dropNoticeTimer = setTimeout(() => { dropNotice.value = '' }, 4200)
}
async function resolveDroppedFile(payload) {
  if (!payload?.path) return null
  if (payload.type === 'asset') {
    const assetId = Number(payload.assetId)
    if (!Number.isSafeInteger(assetId) || assetId <= 0) return null
    return { type: 'asset', assetId, name: String(payload.name || ''), kind: String(payload.kind || 'other'), path: String(payload.path || '') }
  }
  if (payload.type === 'dir' || payload.type === 'local') {
    return { type: payload.type, path: String(payload.path), name: String(payload.name || '') }
  }
  if (payload.type === 'literature') {
    const itemId = Number(payload.itemId)
    if (!Number.isSafeInteger(itemId) || itemId <= 0) return null
    return { type: 'literature', itemId, attachmentId: Number(payload.attachmentId) || 0, name: String(payload.name || ''), kind: String(payload.kind || 'other'), path: String(payload.path || '') }
  }
  const href = String(payload.path)
  const errors = []
  if (payload.type === 'chat-file' && payload.sessionId) {
    try { return await api.resolveChatFile(props.projectId, payload.sessionId, href) } catch (error) { errors.push(error) }
  }
  const base = String(payload.base || '')
  if (base || payload.type !== 'chat-file') {
    try { return await api.resolveAssetPath(props.projectId, href, base) } catch (error) { errors.push(error) }
  }
  const relative = !href.startsWith('file://') && !href.startsWith('/') && !href.startsWith('~') && !/^[A-Za-z]:[\\/]/.test(href)
  if (relative) {
    try {
      const workspace = await api.getWorkspace(props.projectId)
      for (const source of workspace.sources || []) {
        if (source.kind !== 'directory') continue
        try { return await api.resolveAssetPath(props.projectId, href, source.path) } catch (error) { errors.push(error) }
      }
    } catch (error) { errors.push(error) }
  }
  throw errors[errors.length - 1] || new Error('这个文件不在项目已关联的目录中')
}
async function onCloneWorkbenchDrop(event) {
  if (!isWorkbenchFileDrag(event)) return
  event.preventDefault()
  event.stopPropagation()
  workbenchDropOver.value = false
  let payload = null
  try { payload = JSON.parse(event.dataTransfer.getData(WORKBENCH_DRAG_TYPE) || 'null') } catch { payload = null }
  if (!payload) return
  try {
    const file = await resolveDroppedFile(payload)
    if (!file) { showDropNotice('这个文件不能在工作台打开'); return }
    const result = await openInCloneWorkbench(file)
    if (result === 'limit') showDropNotice('工作台最多同时打开 24 个标签，请先关闭一个')
    else if (result === 'invalid') showDropNotice('这个文件不能在工作台打开')
  } catch (failure) {
    showDropNotice(errorMessage(failure))
  }
}

provide('projectParallelView', {
  cloneSection,
  mainSection: computed(() => props.section),
  openInCloneWorkbench,
  openNoteInClone,
  openClone,
  switchCloneTo,
  closeClone
})

function measureCloneWidth() {
  const host = workspaceMainRef.value
  if (!host) return
  const total = Math.max(0, host.clientWidth - SPLIT_DIVIDER_WIDTH)
  cloneWidth.value = Math.round(total * (1 - splitRatio.value))
}
function openNoteInClone(noteId) {
  if (noteId == null || props.section === 'latex') return
  closeRailMenu()
  if (!cloneSection.value) openClone('notes')
  else if (cloneSection.value !== 'notes') switchCloneTo('notes')
  cloneNoteRequestSeq += 1
  cloneNoteRequest.value = { noteId, token: cloneNoteRequestSeq }
}
function closeRailMenu() {
  if (!railMenu.value.visible) return
  railMenu.value = { visible: false, x: 0, y: 0, section: '' }
}
function openRailMenu(item, event) {
  const width = 224
  const height = 150
  railMenu.value = {
    visible: true,
    x: Math.max(8, Math.min(event.clientX, window.innerWidth - width - 8)),
    y: Math.max(8, Math.min(event.clientY, window.innerHeight - height - 8)),
    section: item.id
  }
}
function openClone(sectionId) {
  closeRailMenu()
  if (!sectionId || cloneSection.value || sectionId === 'latex' || props.section === 'latex') return
  cloneNoteRequest.value = null
  const host = workspaceMainRef.value
  splitRatio.value = 0.5
  if (host) cloneWidth.value = Math.round(Math.max(0, host.clientWidth - SPLIT_DIVIDER_WIDTH) * 0.5)
  cloneSection.value = sectionId
  saveSplitState()
}
function switchCloneTo(sectionId) {
  closeRailMenu()
  if (!cloneSection.value || !sectionId || sectionId === cloneSection.value || sectionId === 'latex' || props.section === 'latex') return
  cloneNoteRequest.value = null
  cloneSection.value = sectionId
  saveSplitState()
}
function closeClone() {
  closeRailMenu()
  if (!cloneSection.value) return
  cloneNoteRequest.value = null
  cloneSection.value = ''
  cloneWidth.value = 0
  saveSplitState()
}
function startSplitDrag(event) {
  if (event.button !== 0 || !cloneSection.value) return
  event.preventDefault()
  const host = workspaceMainRef.value
  if (!host) return
  splitDragging.value = true
  const rect = host.getBoundingClientRect()
  const total = Math.max(1, rect.width - SPLIT_DIVIDER_WIDTH)
  const move = moveEvent => {
    const ratio = Math.max(0.25, Math.min(0.75, (moveEvent.clientX - rect.left) / total))
    splitRatio.value = ratio
    cloneWidth.value = Math.round(total * (1 - ratio))
  }
  const up = () => {
    splitDragging.value = false
    saveSplitState()
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
    window.removeEventListener('pointercancel', up)
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up)
  window.addEventListener('pointercancel', up)
}
function resetSplit() {
  if (!cloneSection.value) return
  splitRatio.value = 0.5
  measureCloneWidth()
  saveSplitState()
}
function closeShotMenu() {
  if (!shotMenu.value.visible) return
  shotMenu.value = { visible: false, x: 0, y: 0 }
}
function openShotMenu(event) {
  closeRailMenu()
  const width = 188
  const height = 40
  shotMenu.value = {
    visible: true,
    x: Math.max(8, Math.min(event.clientX, window.innerWidth - width - 8)),
    y: Math.max(8, Math.min(event.clientY, window.innerHeight - height - 8))
  }
}
function onRailMenuPointerDown(event) {
  if (railMenu.value.visible && !(event.target instanceof Element && event.target.closest('.bp-rail-context-menu'))) closeRailMenu()
  if (shotMenu.value.visible && !(event.target instanceof Element && event.target.closest('.bp-shot-context-menu'))) closeShotMenu()
}
function onRailMenuKeydown(event) {
  if (event.key === 'Escape') { closeRailMenu(); closeShotMenu() }
}

function railDropBounds() {
  const host = workspaceMainRef.value
  if (!host) return null
  const rect = host.getBoundingClientRect()
  const clonePane = cloneSection.value ? host.querySelector('.bp-workspace-pane-clone') : null
  if (clonePane) {
    const paneRect = clonePane.getBoundingClientRect()
    return { left: paneRect.left, right: paneRect.right, top: rect.top, bottom: rect.bottom }
  }
  return { left: rect.left + rect.width / 2, right: rect.right, top: rect.top, bottom: rect.bottom }
}
function isRailDropTarget(clientX, clientY) {
  const bounds = railDropBounds()
  if (!bounds) return false
  return clientX >= bounds.left && clientX <= bounds.right && clientY >= bounds.top && clientY <= bounds.bottom
}
function cleanupRailDrag() {
  window.removeEventListener('pointermove', moveRailDrag)
  window.removeEventListener('pointerup', endRailDrag)
  window.removeEventListener('pointercancel', cancelRailDrag)
  window.removeEventListener('blur', cancelRailDrag)
  railDragState = null
  railDrag.value = { active: false, section: '', overRight: false, x: 0, y: 0 }
}
function suppressRailDragClick() {
  if (railDragClickGuard) document.removeEventListener('click', railDragClickGuard, true)
  if (railDragClickTimer) clearTimeout(railDragClickTimer)
  railDragClickGuard = event => {
    event.preventDefault()
    event.stopPropagation()
    releaseRailDragClickGuard()
  }
  document.addEventListener('click', railDragClickGuard, true)
  railDragClickTimer = setTimeout(releaseRailDragClickGuard, 350)
}
function releaseRailDragClickGuard() {
  if (railDragClickGuard) document.removeEventListener('click', railDragClickGuard, true)
  if (railDragClickTimer) clearTimeout(railDragClickTimer)
  railDragClickGuard = null
  railDragClickTimer = null
}
function startRailDrag(sectionId, event) {
  if (event.button !== 0 || sectionId === 'latex') return
  releaseRailDragClickGuard()
  closeRailMenu()
  railDragState = { pointerId: event.pointerId, section: sectionId, startX: event.clientX, startY: event.clientY, moved: false }
  window.addEventListener('pointermove', moveRailDrag)
  window.addEventListener('pointerup', endRailDrag)
  window.addEventListener('pointercancel', cancelRailDrag)
  window.addEventListener('blur', cancelRailDrag)
}
function moveRailDrag(event) {
  if (!railDragState || event.pointerId !== railDragState.pointerId) return
  const dx = event.clientX - railDragState.startX
  const dy = event.clientY - railDragState.startY
  if (!railDragState.moved) {
    if (Math.hypot(dx, dy) < 6) return
    railDragState.moved = true
  }
  railDrag.value = {
    active: true,
    section: railDragState.section,
    overRight: isRailDropTarget(event.clientX, event.clientY),
    x: event.clientX,
    y: event.clientY
  }
  if (event.cancelable) event.preventDefault()
}
function endRailDrag(event) {
  if (!railDragState || event.pointerId !== railDragState.pointerId) return
  const { moved, section } = railDragState
  const overRight = railDrag.value.overRight
  cleanupRailDrag()
  if (!moved) return
  suppressRailDragClick()
  if (!overRight) return
  if (!cloneSection.value) openClone(section)
  else if (cloneSection.value !== section) switchCloneTo(section)
}
function cancelRailDrag() {
  if (!railDragState) return
  const cancelled = railDragState.moved
  cleanupRailDrag()
  if (cancelled) suppressRailDragClick()
}

function setRailLink(el, id) {
  const node = el?.$el || el
  if (node) railLinks.value[id] = node
}
function updateRailGlider() {
  const rail = railRef.value
  const link = railLinks.value[props.section]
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
watch([() => project.value, () => props.section], scheduleRailGlider)

watch(workspaceMainRef, (el, previous) => {
  if (previous) workspaceResizeObserver?.unobserve(previous)
  if (!el) return
  if (!workspaceResizeObserver) {
    workspaceResizeObserver = new ResizeObserver(() => {
      if (!splitDragging.value) measureCloneWidth()
    })
  }
  workspaceResizeObserver.observe(el)
  measureCloneWidth()
}, { flush: 'post' })

async function startScreenshot(options = {}) {
  if (!api?.startScreenshot) return
  try {
    const result = await api.startScreenshot({ hideMainWindow: Boolean(options.hideMainWindow), projectId: props.projectId })
    if (result && result.ok === false) showDropNotice(result.error || '无法开始截图')
  } catch (failure) {
    showDropNotice(errorMessage(failure))
  }
}
function startHiddenScreenshot() {
  closeShotMenu()
  startScreenshot({ hideMainWindow: true })
}
function onScreenshotDone(payload) {
  if (!payload?.ok) {
    if (payload?.error) showDropNotice(payload.error)
    return
  }
  if (payload.action === 'save') {
    const filename = payload.path ? String(payload.path).split('/').pop() : ''
    showDropNotice(`截图已保存${filename ? ` · ${filename}` : ''}`)
    return
  }
  const dimensions = payload.width && payload.height ? `${payload.width} × ${payload.height}` : ''
  showDropNotice(`截图已复制到剪贴板${dimensions ? ` · ${dimensions}` : ''}`)
}

async function load() {
  loading.value = true
  error.value = ''
  try {
    const next = await api.getProject(props.projectId)
    project.value = next
    tabs.open(next, props.section)
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    loading.value = false
  }
}
function onProjectUpdated(next) {
  project.value = next
  tabs.open(next, props.section)
}
function onRailBlankClick(event) {
  if (event.target !== event.currentTarget) return
  window.dispatchEvent(new CustomEvent('bp:toggle-navbar-from-rail'))
}
function onRailBlankContextMenu(event) {
  if (event.target !== event.currentTarget) return
  event.preventDefault()
  event.stopPropagation()
  window.dispatchEvent(new CustomEvent('bp:open-navbar-menu', { detail: { x: event.clientX, y: event.clientY } }))
}
async function syncProject() {
  try {
    const next = await api.getProject(props.projectId)
    if (JSON.stringify(next) === JSON.stringify(project.value)) return
    project.value = next
    tabs.open(next, props.section)
  } catch { /* 项目暂时不可读时保留当前内容 */ }
}
watch(() => props.projectId, id => {
  load()
  restoreSplitState()
})
watch(() => props.section, (section, previous) => {
  if (project.value) tabs.setSection(props.projectId, section)
  closeRailMenu()
  closeShotMenu()
  if (section === 'latex') suspendCloneForLatex()
  else if (previous === 'latex') restoreSplitState()
})
watch(() => [props.projectId, props.section], ([, section]) => {
  if (section === 'workbench') workbenchVisited.value = true
  if (section === 'notes') notesVisited.value = true
  if (section === 'latex') latexVisited.value = true
}, { immediate: true })
watch(() => props.projectId, () => {
  if (props.section !== 'workbench') workbenchVisited.value = false
  if (props.section !== 'latex') latexVisited.value = false
  closeRailMenu()
})
watch(cloneSection, clearWorkbenchDrop)
onMounted(() => {
  restoreSplitState()
  load()
})
onMounted(() => {
  scheduleRailGlider()
  window.addEventListener('resize', scheduleRailGlider)
  document.fonts?.ready.then(scheduleRailGlider)
  document.addEventListener('pointerdown', onRailMenuPointerDown)
  document.addEventListener('keydown', onRailMenuKeydown)
  window.addEventListener('dragend', clearWorkbenchDrop)
  window.addEventListener('drop', clearWorkbenchDrop)
  unsubscribeProject = api.onProjectDbChange?.(scheduleProjectSync) || null
  unsubscribeProjectLive = onLiveChange(props.projectId, 'project', scheduleProjectSync)
  unsubscribeScreenshot = api.onScreenshotDone?.(onScreenshotDone) || null
})
function scheduleProjectSync() {
  clearTimeout(projectLiveTimer)
  projectLiveTimer = setTimeout(() => { projectLiveTimer = null; syncProject() }, 120)
}
onBeforeUnmount(() => {
  unsubscribeProject?.()
  unsubscribeProjectLive?.()
  unsubscribeProjectLive = null
  unsubscribeScreenshot?.()
  unsubscribeScreenshot = null
  clearTimeout(projectLiveTimer)
  projectLiveTimer = null
  workspaceResizeObserver?.disconnect()
  cleanupRailDrag()
  releaseRailDragClickGuard()
  clearTimeout(dropNoticeTimer)
  clearTimeout(latexNativeRestoreTimer)
  latexNativeRestoreTimer = null
  if (brandAnimTimer) { window.clearTimeout(brandAnimTimer); brandAnimTimer = null }
  window.removeEventListener('resize', scheduleRailGlider)
  window.removeEventListener('dragend', clearWorkbenchDrop)
  window.removeEventListener('drop', clearWorkbenchDrop)
  document.removeEventListener('pointerdown', onRailMenuPointerDown)
  document.removeEventListener('keydown', onRailMenuKeydown)
})
</script>

<template>
  <section class="bm-page bp-page bp-project-workspace" :class="{ 'is-rail-menu-open': railMenu.visible, 'is-rail-dragging': railDrag.active }">
    <template v-if="project">
      <div class="bp-workspace-shell">
        <nav ref="railRef" class="bp-workspace-rail" aria-label="项目视图" @click="onRailBlankClick" @contextmenu="onRailBlankContextMenu">
          <span class="bp-rail-glider" :style="railGliderStyle" aria-hidden="true"></span>
          <RouterLink to="/" class="bp-rail-brand bp-brand-link" data-label="项目概况" aria-label="回到项目概况" title="项目概况" draggable="false" @dragstart.prevent @mouseenter="playBrandAnim" @click="playBrandAnim">
            <span class="bp-brand-icon" :class="brandAnim ? `is-anim-${brandAnim}` : ''" aria-hidden="true">
              <svg class="bp-brand-mark" viewBox="0 0 32 32" aria-hidden="true">
                <path class="bp-brand-mark-ghost" d="M9.5 6.5H18c4 0 6.5 2.1 6.5 5.2 0 2.3-1.4 3.8-3.5 4.5 3 .6 5 2.6 5 5.5 0 3.4-2.7 5.6-7 5.6H9.5Z" />
                <path class="bp-brand-mark-path" d="M9.5 6.5H18c4 0 6.5 2.1 6.5 5.2 0 2.3-1.4 3.8-3.5 4.5 3 .6 5 2.6 5 5.5 0 3.4-2.7 5.6-7 5.6H9.5Z" />
                <circle class="bp-brand-mark-dot" cx="25.6" cy="7.2" r="1.5" />
              </svg>
            </span>
          </RouterLink>
          <RouterLink v-for="item in SECTIONS" :key="item.id" :ref="el => setRailLink(el, item.id)" :to="{ name: 'Project', params: { id: projectId, section: item.id } }" class="bp-rail-link" :class="{ active: section === item.id, 'is-compiling': item.id === 'latex' && latexCompile === 'compiling', 'is-done': item.id === 'latex' && latexCompile === 'done' }" :data-label="item.label" :aria-label="item.label" :aria-current="section === item.id ? 'page' : undefined" draggable="false" @dragstart.prevent @pointerdown="startRailDrag(item.id, $event)" @contextmenu.prevent="openRailMenu(item, $event)">
            <RailIcon :name="item.id" />
            <span v-if="item.id === 'latex' && latexAiDot" class="bp-rail-dot" :class="`is-${latexAiDot}`" aria-hidden="true"></span>
          </RouterLink>
          <button v-if="showScreenshot" type="button" class="bp-rail-shot" :title="`截图 · 捕获区域（${isMacPlatform ? '⌘⇧X' : 'Ctrl+Shift+X'}，右键更多）`" aria-label="截图 · 捕获区域" @click="startScreenshot()" @contextmenu.prevent.stop="openShotMenu">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M6.6 3.5v12.9a1 1 0 0 0 1 1h12.9"/>
              <path d="M3.5 6.6h12.9a1 1 0 0 1 1 1v12.9"/>
              <path d="M9.7 12.1h4.6" stroke="var(--bm-accent-blue)" stroke-width="1.9"/>
            </svg>
          </button>
          <ThemeDock class="bp-rail-theme" />
        </nav>
        <div ref="workspaceMainRef" class="bp-workspace-main" :class="{ 'has-clone': Boolean(cloneSection), 'is-split-dragging': splitDragging }">
          <div class="bp-workspace-pane bp-workspace-pane-main">
            <div v-show="section === 'workbench'" class="bp-section bp-proj-btn-scope">
              <WorkbenchView v-if="workbenchVisited" :project-id="projectId" :visible="section === 'workbench'" />
            </div>
            <div v-show="section === 'latex'" class="bp-section bp-latex-section">
              <LatexView v-if="latexVisited" :project-id="projectId" :visible="section === 'latex'" :file="latexTargetFile" :source-root="latexTargetRoot" @target-change="onLatexTargetChange" />
            </div>
            <div v-show="section === 'notes'" class="bp-section bp-proj-btn-scope">
              <NotesView v-if="notesVisited" :project-id="projectId" :project-name="project.name" />
            </div>
            <div v-show="section !== 'workbench' && section !== 'notes' && section !== 'latex'" class="bp-section bp-proj-btn-scope">
              <KeepAlive>
                <AssetWorkspaceView v-if="section === 'assets'" :project-id="projectId" />
                <ProjectDetailView v-else-if="section === 'detail'" :project="project" @updated="onProjectUpdated" />
                <LiteratureView v-else-if="section === 'literature'" :project-id="projectId" />
                <ProjectTasksView v-else-if="section === 'tasks'" :project-id="projectId" :project-name="project.name" :project-status="project.status" />
                <AiChatView v-else-if="section === 'chat'" :project-id="projectId" />
              </KeepAlive>
            </div>
          </div>
          <div v-if="cloneSection" class="bp-workspace-divider" role="separator" aria-orientation="vertical" aria-label="拖动调整分屏比例" title="拖动调整比例 · 双击恢复均分" @pointerdown="startSplitDrag" @dblclick="resetSplit">
            <span class="bp-workspace-divider-line"></span>
            <span class="bp-workspace-divider-grip"></span>
          </div>
          <div v-if="railDrag.active" class="bp-rail-dropzone" :class="{ 'is-over': railDrag.overRight, 'is-replace': Boolean(cloneSection) }" :style="railDropZoneStyle" aria-hidden="true">
            <div class="bp-rail-dropzone-card">
              <span class="bp-rail-dropzone-icon"><RailIcon :name="railDrag.section" /></span>
              <strong>{{ cloneSection ? `替换右侧 · ${sectionLabel(railDrag.section)}` : `在右侧打开 · ${sectionLabel(railDrag.section)}` }}</strong>
              <small>{{ cloneSection ? '松开替换当前分身' : '松开创建右侧分区' }}</small>
            </div>
          </div>
          <div v-if="cloneSection" class="bp-workspace-pane bp-workspace-pane-clone" :class="{ 'is-workbench-drop': workbenchDropOver }" :style="{ width: `${cloneWidth}px` }" aria-label="分身视图" @dragenter="onCloneWorkbenchDragOver" @dragover="onCloneWorkbenchDragOver" @dragleave="onCloneWorkbenchDragLeave" @drop="onCloneWorkbenchDrop">
            <button type="button" class="bp-workspace-clone-close" title="关闭分身" aria-label="关闭分身" @click="closeClone">×</button>
            <div v-if="workbenchDropOver && cloneSection === 'workbench'" class="bp-workbench-dropzone" aria-hidden="true">
              <div class="bp-workbench-dropzone-card">
                <span class="bp-workbench-dropzone-icon">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="5" width="16" height="14" rx="2.2"/><path d="M4 9h16"/><path d="M12 12v4m0 0-2-2m2 2 2-2"/></svg>
                </span>
                <strong>松开在工作台打开</strong>
                <small>新标签页打开 · 已有标签保持不变</small>
              </div>
            </div>
            <div class="bp-workspace-clone-body">
              <div v-if="cloneSection === 'workbench'" class="bp-section bp-proj-btn-scope">
                <WorkbenchView :project-id="projectId" :visible="cloneSection === 'workbench'" pane-key="clone" />
              </div>
              <div v-else class="bp-section bp-proj-btn-scope">
                <AssetWorkspaceView v-if="cloneSection === 'assets'" :project-id="projectId" />
                <ProjectDetailView v-else-if="cloneSection === 'detail'" :project="project" @updated="onProjectUpdated" />
                <LiteratureView v-else-if="cloneSection === 'literature'" :project-id="projectId" />
                <ProjectTasksView v-else-if="cloneSection === 'tasks'" :project-id="projectId" :project-name="project.name" :project-status="project.status" />
                <NotesView v-else-if="cloneSection === 'notes'" :project-id="projectId" :project-name="project.name" pane-key="clone" :open-request="cloneNoteRequest" />
                <AiChatView v-else-if="cloneSection === 'chat'" :project-id="projectId" pane-key="clone" />
              </div>
            </div>
          </div>
        </div>
      </div>
      <div v-if="railMenu.visible" class="bp-overview-menu bp-rail-context-menu bp-cmenu" :style="{ left: `${railMenu.x}px`, top: `${railMenu.y}px` }" role="menu" aria-label="项目视图操作" @click.stop @contextmenu.prevent>
        <button type="button" class="bp-overview-menu-item" role="menuitem" :disabled="!railMenuCanOpen" @click="openClone(railMenu.section)">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="4" y="5" width="16" height="14" rx="2.2"/><path d="M12 5v14"/></svg>
          <span>开启分身</span>
          <kbd v-if="cloneSection">已有分身</kbd>
        </button>
        <button v-if="railMenuCanSwitch" type="button" class="bp-overview-menu-item" role="menuitem" @click="switchCloneTo(railMenu.section)">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M8.5 5.5 5.5 8.5l3 3M5.5 8.5h9.5M15.5 18.5l3-3-3-3M18.5 15.5H9"/></svg>
          <span>分身改为「{{ railMenuLabel }}」</span>
        </button>
        <template v-if="cloneSection">
          <div class="bp-overview-menu-divider" role="separator"></div>
          <button type="button" class="bp-overview-menu-item" role="menuitem" @click="closeClone">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="m6.5 6.5 11 11M17.5 6.5l-11 11"/></svg>
            <span>关闭分身</span>
          </button>
        </template>
      </div>
      <div v-if="shotMenu.visible" class="bp-overview-menu bp-shot-context-menu bp-cmenu" :style="{ left: `${shotMenu.x}px`, top: `${shotMenu.y}px` }" role="menu" aria-label="截图选项" @click.stop @contextmenu.prevent>
        <button type="button" class="bp-overview-menu-item" role="menuitem" @click="startHiddenScreenshot">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 3.5l17 17"/><path d="M10.6 5.5h2.8a2 2 0 0 1 1.7 1l.5 1h2.4a2 2 0 0 1 2 2v6.2"/><path d="M18.9 18.5H6.5a2 2 0 0 1-2-2V9.5a2 2 0 0 1 2-2h.4"/><path d="M9.1 10.4a2.8 2.8 0 0 0 3.9 3.9"/></svg>
          <span>隐藏窗口截图</span>
        </button>
      </div>
      <Teleport to="body">
        <div v-if="railDrag.active" class="bp-rail-drag-ghost" :style="{ left: `${railDrag.x}px`, top: `${railDrag.y}px` }" aria-hidden="true">
          <RailIcon :name="railDrag.section" />
          <span>{{ sectionLabel(railDrag.section) }}</span>
        </div>
      </Teleport>
    </template>
    <div v-else-if="loading" class="bp-panel bp-empty" role="status">正在读取项目…</div>
    <div v-else class="bp-panel bp-empty" role="alert">{{ error || '未找到该项目' }}</div>
    <p v-if="error && project" class="bp-error" role="alert">{{ error }}</p>
    <div v-if="dropNotice" class="bp-workspace-drop-notice" role="status">{{ dropNotice }}</div>
  </section>
</template>

<style scoped>
.bp-project-workspace.is-rail-menu-open .bp-rail-link::after { opacity: 0 !important; visibility: hidden !important; }
.bp-project-workspace.is-rail-dragging { cursor: grabbing; }
.bp-project-workspace.is-rail-dragging :deep(.bp-workspace-main),
.bp-project-workspace.is-rail-dragging :deep(.bp-workspace-pane),
.bp-project-workspace.is-rail-dragging :deep(.bp-workspace-pane *) { user-select: none !important; }
.bp-project-workspace.is-rail-dragging .bp-rail-link { cursor: grabbing; }
.bp-workspace-main { position: relative; }
.bp-rail-dropzone { position: absolute; top: 0; right: 0; bottom: 0; z-index: 30; display: grid; place-items: center; padding: 16px; border-left: 1px dashed color-mix(in srgb, var(--bm-accent-blue) 28%, transparent); background: color-mix(in srgb, var(--bm-accent-blue) 4%, transparent); pointer-events: none; transition: background 150ms ease, border-color 150ms ease; }
.bp-rail-dropzone.is-over { border-left-color: var(--bm-accent-blue); background: color-mix(in srgb, var(--bm-accent-blue) 10%, var(--bm-bg-card)); }
.bp-rail-dropzone-card { display: flex; flex-direction: column; align-items: center; gap: 4px; max-width: 190px; padding: 12px 16px; border: 1px solid var(--bm-border-default); border-radius: 12px; background: var(--bm-bg-card); color: var(--bm-text-primary); text-align: center; box-shadow: var(--bm-shadow-md); opacity: .55; transform: scale(.97); transition: opacity 150ms ease, transform 160ms cubic-bezier(.22, 1, .36, 1), border-color 150ms ease; }
.bp-rail-dropzone.is-over .bp-rail-dropzone-card { border-color: color-mix(in srgb, var(--bm-accent-blue) 50%, var(--bm-border-default)); opacity: 1; transform: scale(1); }
.bp-rail-dropzone-icon { display: grid; place-items: center; width: 34px; height: 34px; margin-bottom: 4px; border-radius: 9px; background: color-mix(in srgb, var(--bm-accent-blue) 11%, var(--bm-bg-card)); color: var(--bm-accent-blue-hover); }
.bp-rail-dropzone-icon :deep(svg) { width: 20px; height: 20px; }
.bp-rail-dropzone-card strong { font-size: 12px; font-weight: 600; line-height: 1.45; }
.bp-rail-dropzone-card small { color: var(--bm-text-tertiary); font-size: 10px; line-height: 1.4; }
.bp-rail-drag-ghost { position: fixed; z-index: 2000; display: inline-flex; align-items: center; gap: 4px; padding: 4px 12px 4px 8px; border: 1px solid color-mix(in srgb, var(--bm-accent-blue) 34%, var(--bm-border-default)); border-radius: 10px; background: var(--bm-bg-card); color: var(--bm-text-primary); font-size: 11px; font-weight: 500; line-height: 1; white-space: nowrap; box-shadow: var(--bm-shadow-md); pointer-events: none; transform: translate(12px, -50%); }
.bp-rail-drag-ghost :deep(svg) { width: 18px; height: 18px; color: var(--bm-accent-blue-hover); }
.bp-workspace-pane-clone { position: relative; flex: none; }
.bp-workspace-clone-close { position: absolute; top: 4px; right: 6px; z-index: 40; display: grid; place-items: center; width: 20px; height: 20px; padding: 0; border: 0; border-radius: 4px; background: transparent; color: var(--bm-text-tertiary); font-size: 15px; line-height: 1; }
.bp-workspace-clone-close:hover { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.bp-workspace-clone-body { display: flex; flex-direction: column; flex: 1; min-width: 0; min-height: 0; overflow: hidden; }
.bp-workspace-divider { position: relative; z-index: 6; width: 9px; flex: none; cursor: col-resize; touch-action: none; user-select: none; }
.bp-workspace-divider-line { position: absolute; top: 0; bottom: 0; left: 50%; width: 1px; transform: translateX(-50%); background: var(--bm-border-default); transition: background 140ms ease; }
.bp-workspace-divider-grip { position: absolute; left: 50%; top: 50%; width: 3px; height: 28px; border-radius: 99px; transform: translate(-50%, -50%); background: var(--bm-border-strong); opacity: .55; pointer-events: none; transition: height 180ms ease, width 140ms ease, opacity 140ms ease, background 140ms ease; }
.bp-workspace-divider:hover .bp-workspace-divider-grip,
.bp-workspace-main.is-split-dragging .bp-workspace-divider-grip { width: 4px; height: 42px; opacity: 1; background: var(--bm-accent-blue); }
.bp-workspace-divider:hover .bp-workspace-divider-line,
.bp-workspace-main.is-split-dragging .bp-workspace-divider-line { background: color-mix(in srgb, var(--bm-accent-blue) 45%, var(--bm-border-default)); }
.bp-workspace-main.is-split-dragging :deep(*) { cursor: col-resize !important; user-select: none !important; }
.bp-rail-brand { position: relative; z-index: 2; display: grid; place-items: center; width: 40px; height: 40px; flex: none; margin-bottom: 4px; border-radius: 8px; color: var(--bm-text-primary); text-decoration: none; }
.bp-rail-brand .bp-brand-icon { width: 36px; height: 36px; border-radius: 8px; cursor: pointer; }
.bp-rail-brand .bp-brand-mark { width: 23px; height: 23px; }
.bp-rail-brand::after { content: attr(data-label); position: absolute; left: calc(100% + 9px); top: 50%; z-index: 40; padding: 4px 8px; border-radius: 4px; background: var(--bm-text-primary); color: #fff; font-size: 10px; line-height: 1.4; white-space: nowrap; opacity: 0; visibility: hidden; transform: translate(-3px, -50%); transition: opacity 120ms ease, transform 140ms ease, visibility 0s linear 140ms; pointer-events: none; box-shadow: var(--bm-shadow-sm); }
.bp-rail-brand:hover::after, .bp-rail-brand:focus-visible::after { opacity: 1; visibility: visible; transform: translate(0, -50%); transition: opacity 120ms ease, transform 140ms ease, visibility 0s; }
.bp-workbench-dropzone { position: absolute; inset: 0; z-index: 45; display: grid; place-items: center; padding: 16px; border: 1px dashed color-mix(in srgb, var(--bm-accent-blue) 48%, transparent); background: color-mix(in srgb, var(--bm-accent-blue) 8%, var(--bm-bg-card)); pointer-events: none; }
.bp-workbench-dropzone-card { display: flex; flex-direction: column; align-items: center; gap: 4px; max-width: 220px; padding: 16px; border: 1px solid color-mix(in srgb, var(--bm-accent-blue) 42%, var(--bm-border-default)); border-radius: 12px; background: var(--bm-bg-card); color: var(--bm-text-primary); text-align: center; box-shadow: var(--bm-shadow-md); }
.bp-workbench-dropzone-icon { display: grid; place-items: center; width: 34px; height: 34px; margin-bottom: 4px; border-radius: 9px; background: color-mix(in srgb, var(--bm-accent-blue) 11%, var(--bm-bg-card)); color: var(--bm-accent-blue-hover); }
.bp-workbench-dropzone-icon svg { width: 20px; height: 20px; }
.bp-workbench-dropzone-card strong { font-size: 12px; font-weight: 600; line-height: 1.45; }
.bp-workbench-dropzone-card small { color: var(--bm-text-tertiary); font-size: 10px; line-height: 1.4; }
.bp-workspace-drop-notice { position: fixed; left: 50%; bottom: 24px; z-index: 2100; max-width: min(420px, calc(100vw - 32px)); padding: 8px 16px; border: 1px solid var(--bm-border-default); border-radius: 999px; background: var(--bm-bg-card); color: var(--bm-text-primary); font-size: 12px; line-height: 1.4; box-shadow: var(--bm-shadow-md); transform: translateX(-50%); }
@media (prefers-reduced-motion: reduce) { .bp-workspace-divider-line, .bp-workspace-divider-grip { transition: none; } }
</style>
