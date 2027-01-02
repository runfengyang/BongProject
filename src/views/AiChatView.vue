<script>
const chatScrollPositions = new Map()
const chatViewedSessions = new Set()
const activeChatViews = new Set()
let chatViewSeq = 0
let activeKernelSwitchToken = 0
</script>

<script setup>
import { computed, defineAsyncComponent, inject, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, reactive, ref, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { openInLatex } from '../utils/latex-file.mjs'
import { errorMessage } from '../stores/project-store'
import { useWorkbenchStore } from '../stores/workbench-store'
import { useKimiLiveStore } from '../stores/kimi-live-store'
import { renderChatMarkdown } from '../utils/chat-markdown.mjs'
import { newChatRequest } from '../utils/new-chat-request.mjs'
import { projectColor } from '../utils/project-color'
import { buildChatTranscript, isBlankContent, mergeChatMessages, selectChatRange, selectMessageWindow } from '../utils/chat-transcript.mjs'
import { htmlToMarkdown } from '../utils/chat-copy.mjs'
import { parseCommentSegments } from '../utils/chat-comment.mjs'
import { QUOTE_CHAT_EVENT } from '../utils/quote-to-chat.mjs'
import { splitSkillTokens } from '../utils/slash-skill.mjs'
import { CHAT_OPENCODE_ONLY } from '../utils/release-mode'
import KimiStatusBadge from '../components/kimi/KimiStatusBadge.vue'
import KimiComposer from '../components/kimi/KimiComposer.vue'
import KimiInteractionCards from '../components/kimi/KimiInteractionCards.vue'
import KimiWorkingIndicator from '../components/kimi/KimiWorkingIndicator.vue'
import KimiStatusText from '../components/kimi/KimiStatusText.vue'
import KimiSideChat from '../components/kimi/KimiSideChat.vue'
import WorkbenchView from './WorkbenchView.vue'
import ChatSearchDialog from '../components/kimi/ChatSearchDialog.vue'
import KimiCommentChip from '../components/kimi/KimiCommentChip.vue'
import PluginGlyph from '../components/kimi/PluginGlyph.vue'
import { pluginGlyphKind } from '../utils/plugin-glyph.mjs'
import { splitPluginMarkers, stripPluginMarkers } from '../utils/plugin-inline.mjs'
import SelectionCommentPopover from '../components/kimi/SelectionCommentPopover.vue'
import ChatEmojiPicker from '../components/kimi/ChatEmojiPicker.vue'
import { parseWechatEmoji, wechatEmojiSrc } from '../utils/wechat-emoji.mjs'
import ChatTokenUsage from '../components/ChatTokenUsage.vue'
import OpenCodeSettingsDialog from '../components/kimi/OpenCodeSettingsDialog.vue'
import { lastAssistantContent } from '../utils/kimi-live-transcript.mjs'
import { isUnboundHubCwd, normHubDir } from '../utils/hub-workspace.mjs'
import {
  PROJ_GROUPS_STORAGE_KEY, loadProjectGroups, saveProjectGroups,
  moveToGroup, createGroup, renameGroup, setGroupEmoji, setGroupPinned, toggleGroupCollapsed,
  dissolveGroup, insertSessionsNearInGroup, reorderGroup, buildProjectSidebarEntries, mergeIntoNewGroup,
  loadUngroupedOrder, saveUngroupedOrder, placeInUngrouped, groupedDragDropIntent
} from '../utils/chat-groups.mjs'
import CodexImportDialog from '../components/kimi/CodexImportDialog.vue'
import 'katex/dist/katex.min.css'

const KimiSettingsDialog = CHAT_OPENCODE_ONLY ? null : defineAsyncComponent(() => import('../components/kimi/KimiSettingsDialog.vue'))

const props = defineProps({
  projectId: { type: Number, required: true },
  paneKey: { type: String, default: 'main' },
  globalMode: { type: Boolean, default: false },
  hubTab: { type: String, default: 'chat' }
})
const emit = defineEmits(['openCapabilities', 'openSettings', 'update:hubTab'])
const HUB_NAV_ITEMS = [
  { id: 'tools', label: '技能与工具', paths: ['M4 4h6.5v6.5H4zM13.5 4H20v6.5h-6.5zM4 13.5h6.5V20H4zM16.75 13.5V20M13.5 16.75H20'] },
  { id: 'library', label: '资料库', paths: ['M4 5h16v3.5H4zM5.5 8.5V19h13V8.5M10 12h4'] },
  { id: 'myai', label: '我的 AI', paths: ['M12 3.5l1.9 5 5 1.9-5 1.9-1.9 5-1.9-5-5-1.9 5-1.9zM18.5 16.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z'] },
  { id: 'settings', label: '设置', paths: ['M4 7h5M13 7h7M4 17h9M17 17h3', 'M9 4.5v5M13 14.5v5'] }
]
const api = window.electronAPI
const router = useRouter()
const route = useRoute()
const workbench = useWorkbenchStore()
const kimi = useKimiLiveStore()
const parallelView = inject('projectParallelView', null)
const chatViewId = ++chatViewSeq
function acquireChatView() {
  if (activeChatViews.has(chatViewId)) return
  const first = activeChatViews.size === 0
  activeChatViews.add(chatViewId)
  kimi.setChatVisible?.(true)
  if (first) kimi.startStatusPolling()
}
function releaseChatView() {
  if (!activeChatViews.delete(chatViewId)) return
  if (activeChatViews.size === 0) {
    kimi.setChatVisible?.(false)
    kimi.stopStatusPolling()
  }
}
const sessions = ref([])
const selectedId = ref('')
const selected = ref(null)
const loading = ref(false)
const detailLoading = ref(false)
const scanning = ref(false)
const NOTICE_TTL = 9000
const noticeText = ref('')
const importedReadOnlyId = ref('')
const importedReadOnly = computed(() => Boolean(selected.value?.id && selected.value.id === importedReadOnlyId.value))
let noticeTimer = null
// 顶部横幅只放瞬时提示：显示 N 秒后自动消失，新一轮开始或切换会话也会清空。
// 真正需要用户处理的“本轮失败”走对话内的错误卡（errorCard），那里有继续/关闭。
const notice = computed({
  get: () => noticeText.value,
  set: value => {
    clearTimeout(noticeTimer)
    noticeTimer = null
    const text = value == null ? '' : String(value)
    noticeText.value = text
    if (!text) return
    noticeTimer = setTimeout(() => {
      noticeTimer = null
      if (noticeText.value === text) noticeText.value = ''
    }, NOTICE_TTL)
  }
})
const kimiSettingsOpen = ref(false)
const codexImportOpen = ref(false)
const kimiSettingsTab = ref('account')
const query = ref('')
const tokenRefreshKey = ref(0)
const searchDialogOpen = ref(false)
const CHAT_MODE_KEY = 'bong:chat:mode'
function readChatMode(projectId) {
  if (CHAT_OPENCODE_ONLY) return 'opencode'
  try {
    const scoped = localStorage.getItem(`${CHAT_MODE_KEY}:${projectId}`)
    if (scoped === 'opencode' || scoped === 'kimi') return scoped
    return localStorage.getItem(CHAT_MODE_KEY) === 'opencode' ? 'opencode' : 'kimi'
  } catch {
    return 'kimi'
  }
}
function persistChatMode(projectId, mode) {
  try {
    localStorage.setItem(`${CHAT_MODE_KEY}:${projectId}`, mode)
    localStorage.setItem(CHAT_MODE_KEY, mode)
  } catch { /* ignore */ }
}
const chatMode = ref(readChatMode(props.projectId))
const activeSource = computed(() => chatMode.value === 'opencode' ? 'opencode' : 'kimi')
const kernelLabel = computed(() => chatMode.value === 'opencode' ? 'AI' : 'Kimi')
async function syncViewKernel() {
  const mode = chatMode.value
  persistChatMode(props.projectId, mode)
  const changed = kimi.kernelMode !== mode
  const needsRefresh = changed || !kimi.status
  const token = ++activeKernelSwitchToken
  if (changed) await kimi.setKernelMode?.(mode)
  if (token !== activeKernelSwitchToken || kimi.kernelMode !== mode) return false
  await api.kimi?.setMode?.(mode).catch(() => {})
  if (token !== activeKernelSwitchToken || kimi.kernelMode !== mode || !viewActive.value) return false
  if (needsRefresh) {
    await kimi.refreshStatus(true).catch(() => {})
    if (token !== activeKernelSwitchToken || kimi.kernelMode !== mode || !viewActive.value) return false
  }
  return changed
}
const statusFilter = ref('active')
const thread = ref(null)
const transcriptRef = ref(null)
const showLatest = ref(false)
const userTint = computed(() => `color-mix(in srgb, ${projectColor(props.projectId)} 18%, var(--bm-bg-card))`)
const linkTint = computed(() => `color-mix(in srgb, ${projectColor(props.projectId)} 74%, var(--bm-text-primary))`)
const endTimeLabel = computed(() => {
  const last = [...transcript.value].reverse().find(item => item.message)
  const value = Number(last?.message?.created_at || last?.message?.metadata?.startedAt)
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const now = new Date()
  const time = `${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}`
  if (date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate()) return time
  const monthDay = `${date.getMonth() + 1}月${date.getDate()}日`
  return date.getFullYear() === now.getFullYear() ? `${monthDay} ${time}` : `${date.getFullYear()}年${monthDay} ${time}`
})
const expandedUsers = ref({})
const brokenImages = ref({})
const imagePreview = ref(null)
const imageMenu = ref({ visible: false, x: 0, y: 0, image: null })
const headMenu = ref({ visible: false, x: 0, y: 0 })
const selectionBubble = ref({ visible: false })
const selectionBubbleEl = ref(null)
const selectionBubblePos = { x: 0, y: 0 }
let selectionBubbleText = ''
let selectionBubbleRange = null
let selectionBubbleRect = null
const commentEditor = shallowRef({ visible: false, anchor: null, range: null, quote: '' })
let selectionRaf = 0
const copiedKey = ref('')
const selectedIds = ref([])
const selectionAnchorId = ref('')
const sessionMenu = ref({ visible: false, session: null, targets: [] })
const threadMenu = ref({ visible: false, x: 0, y: 0, hasSelection: false, hasMessage: false, hasCode: false })
const fileMenu = ref({ visible: false, x: 0, y: 0, path: '' })
const composerRef = ref(null)
const composerExpanded = ref(false)
const menuPopover = ref(null)
const renameDialog = ref(null)
const renameInput = ref(null)
const renameDraft = ref('')
const renameTarget = ref(null)
const renameError = ref('')
const renamePending = ref(false)
const mutatingId = ref('')
const toast = ref('')
let toastTimer = null
let imageNoticeTimer = null
let menuTrigger = null
let threadMenuArticle = null
let threadMenuCode = ''
let searchTimer = null
let chatIndexTimer = null
let copyTimer = null
let tokenTimer = null
let loadToken = 0
let sessionToken = 0
let selectedStamp = ''
let restoreSerial = 0
let stickBottom = false
let threadResizeObserver = null
let jumpFrame = 0
let switchTimer = null
let listTimer = null
let lastRemoteRefresh = 0
const scrollPositions = chatScrollPositions
const viewedSessions = chatViewedSessions

const expandedParents = ref({})
const kimiRoots = ref([])
const draftMode = ref(false)
const hubWorkspaceDir = ref('')
const composerProjectId = computed(() => props.globalMode
  ? (Number(selected.value?.project_id) || 0)
  : props.projectId)
const codexImportProjectId = computed(() => props.globalMode
  ? (Number(selected.value?.project_id) || 0)
  : props.projectId)

function syncGlobalKimiRoots() {
  if (!props.globalMode) return
  const cwd = selected.value?.cwd || hubWorkspaceDir.value
  kimiRoots.value = cwd ? [cwd] : []
}

async function loadGlobalContext() {
  if (!props.globalMode) return
  const overview = api.hubTools?.overview ? await api.hubTools.overview().catch(() => null) : null
  const workspaceDir = String(overview?.workspaceDir || '')
  if (workspaceDir) hubWorkspaceDir.value = workspaceDir
  syncGlobalKimiRoots()
}

watch([() => selected.value?.cwd], syncGlobalKimiRoots)
const openGroups = reactive({})
function isGroupOpen(item) {
  return Boolean(item && openGroups[item.key])
}
function isFoldItemOpen(item) {
  return !item?.foldKey || Boolean(openGroups[item.foldKey])
}
function onGroupToggle(item, event) {
  if (!item) return
  const open = Boolean(event?.target?.open)
  if (open) openGroups[item.key] = true
  else delete openGroups[item.key]
  kimi.setGroupOpen?.('main', item.key, open)
}
watch(selectedId, () => {
  for (const key of Object.keys(openGroups)) delete openGroups[key]
  kimi.clearGroupOpen?.('main')
  brokenImages.value = {}
  expandedUsers.value = {}
})
const pendingSessionApiId = ref('')
const settling = ref(false)
const continueBusy = ref(false)
const viewActive = ref(true)
const isSplitChat = computed(() => props.paneKey === 'clone')
const draftOwnerId = `${props.projectId}:${props.paneKey}:${chatViewId}`
const draftSnapshot = ref(null)
watch(
  () => [
    kimi.draft.owner,
    kimi.draft.active,
    kimi.draft.cwd,
    kimi.draft.model,
    kimi.draft.thinking,
    kimi.draft.permissionMode,
    kimi.draft.planMode,
    kimi.draft.swarmMode,
    kimi.draft.boundFolder,
    Array.isArray(kimi.draft.roots) ? kimi.draft.roots.join('\n') : ''
  ],
  () => {
    if (!draftMode.value) return
    if (kimi.draft.active && kimi.draft.owner === draftOwnerId) {
      draftSnapshot.value = {
        cwd: kimi.draft.cwd,
        boundFolder: String(kimi.draft.boundFolder || ''),
        roots: Array.isArray(kimi.draft.roots) ? [...kimi.draft.roots] : [],
        model: kimi.draft.model,
        thinking: kimi.draft.thinking,
        permissionMode: kimi.draft.permissionMode,
        planMode: kimi.draft.planMode,
        swarmMode: kimi.draft.swarmMode
      }
    }
  },
  { immediate: true }
)
async function ensureDraftOwned() {
  if (!draftMode.value) return true
  if (kimi.draft.active && kimi.draft.owner === draftOwnerId) return true
  const snap = draftSnapshot.value || {}
  const cwd = String(snap.cwd || kimi.draft.cwd || (props.globalMode ? hubWorkspaceDir.value : '') || kimiRoots.value[0] || sessions.value.find(item => item.cwd)?.cwd || '')
  if (!cwd) {
    draftMode.value = false
    return false
  }
  await kimi.startDraft({
    cwd,
    roots: snap.roots?.length ? snap.roots : (kimiRoots.value.length ? kimiRoots.value : [cwd]),
    projectId: props.globalMode ? 0 : props.projectId,
    hub: props.globalMode,
    boundFolder: props.globalMode ? String(snap.boundFolder || '') : '',
    model: snap.model || undefined,
    thinking: snap.thinking !== undefined ? snap.thinking : undefined,
    permissionMode: snap.permissionMode || undefined,
    planMode: Boolean(snap.planMode),
    swarmMode: Boolean(snap.swarmMode),
    owner: draftOwnerId
  })
  return true
}
const CHAT_RAIL_COLLAPSED_KEY = 'bongproject:chat-rail-collapsed'
const railCollapsed = ref(isSplitChat.value || localStorage.getItem(CHAT_RAIL_COLLAPSED_KEY) === '1')
function toggleRailCollapsed() {
  railCollapsed.value = !railCollapsed.value
  if (isSplitChat.value) return
  try { localStorage.setItem(CHAT_RAIL_COLLAPSED_KEY, railCollapsed.value ? '1' : '0') } catch { /* storage can be disabled */ }
}
const quickSwitchOpen = ref(false)
const quickSwitchPos = ref({ x: 0, y: 0 })
const quickSwitchMenuRef = ref(null)
const quickSwitchTriggerRef = ref(null)
const quickSwitchSessions = computed(() => {
  const source = activeSource.value
  const sort = (a, b) => Number(b.is_pinned || 0) - Number(a.is_pinned || 0) || Number(b.updated_at || 0) - Number(a.updated_at || 0)
  return sessions.value
    .filter(item => item.source === source && item.agent_kind !== 'sub' && !item.is_archived && item.id !== selectedId.value)
    .sort(sort)
})
function closeQuickSwitch(restoreFocus = false) {
  if (!quickSwitchOpen.value) return
  quickSwitchOpen.value = false
  if (restoreFocus) nextTick(() => quickSwitchTriggerRef.value?.focus?.({ preventScroll: true }))
}
const closeQuickSwitchOnResize = () => closeQuickSwitch()
async function toggleQuickSwitch(event) {
  if (!railCollapsed.value) return
  if (quickSwitchOpen.value) { closeQuickSwitch(); return }
  const trigger = event?.currentTarget || quickSwitchTriggerRef.value
  if (!trigger) return
  const rect = trigger.getBoundingClientRect()
  quickSwitchPos.value = { x: rect.left, y: rect.bottom + 4 }
  quickSwitchOpen.value = true
  await nextTick()
  const menu = quickSwitchMenuRef.value
  if (!menu) return
  const margin = 8
  quickSwitchPos.value = {
    x: Math.max(margin, Math.min(rect.left, window.innerWidth - menu.offsetWidth - margin)),
    y: Math.max(margin, Math.min(rect.bottom + 4, window.innerHeight - menu.offsetHeight - margin))
  }
  if (event?.detail === 0) menu.querySelector('.bp-chat-quick-item')?.focus({ preventScroll: true })
}
function onQuickSwitchKeydown(event) {
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    closeQuickSwitch(true)
    return
  }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
  const items = [...(quickSwitchMenuRef.value?.querySelectorAll('.bp-chat-quick-item') || [])]
  if (!items.length) return
  event.preventDefault()
  const current = items.indexOf(document.activeElement)
  let next
  if (event.key === 'Home') next = 0
  else if (event.key === 'End') next = items.length - 1
  else if (current === -1) next = event.key === 'ArrowUp' ? items.length - 1 : 0
  else next = (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
  items[next].focus({ preventScroll: true })
}
async function switchQuickSession(session) {
  if (!session || session.id === selectedId.value) { closeQuickSwitch(); return }
  closeQuickSwitch()
  const archived = Boolean(session.is_archived)
  if ((statusFilter.value === 'done') !== archived) {
    playListSwitch(archived ? 'right' : 'left')
    statusFilter.value = archived ? 'done' : 'active'
    selectedIds.value = []
    selectionAnchorId.value = ''
  }
  selectionAnchorId.value = session.id
  selectedIds.value = [session.id]
  await openSession(session.id)
}
watch(railCollapsed, collapsed => { if (!collapsed) closeQuickSwitch() })
watch([selectedId, chatMode], () => { closeQuickSwitch(); cancelComment() })
const CHAT_ZOOM_KEY = 'bongproject:chat-zoom'
const clampChatZoom = value => Math.min(2.5, Math.max(0.75, Math.round(value * 100) / 100))
const chatZoom = ref((() => {
  const saved = Number(localStorage.getItem(CHAT_ZOOM_KEY))
  return Number.isFinite(saved) && saved > 0 ? clampChatZoom(saved) : 1
})())
function setChatZoom(value) {
  chatZoom.value = clampChatZoom(value)
  try { localStorage.setItem(CHAT_ZOOM_KEY, String(chatZoom.value)) } catch { /* 无法持久化时仍当前会话生效 */ }
}
function adjustChatZoom(delta) { setChatZoom(chatZoom.value + delta) }
function resetChatZoom() { setChatZoom(1) }
function onChatZoomWheel(event) {
  if (!(event.ctrlKey || event.metaKey)) return
  event.preventDefault()
  if (event.deltaY) adjustChatZoom(event.deltaY > 0 ? -0.05 : 0.05)
}
function onChatZoomKey(event) {
  if (!viewActive.value) return
  if (!(event.metaKey || event.ctrlKey) || event.altKey) return
  if (event.key === '0') { event.preventDefault(); resetChatZoom() }
  else if (event.key === '=' || event.key === '+') { event.preventDefault(); adjustChatZoom(0.1) }
  else if (event.key === '-') { event.preventDefault(); adjustChatZoom(-0.1) }
}
const forkDialog = ref(null)
const forkInput = ref(null)
const forkDraft = ref('')
const forkTarget = ref(null)
const forkBefore = ref('')
const forkPending = ref(false)
const forkError = ref('')
const deleteDialog = ref(null)
const deleteTargets = ref([])
const deleteTarget = computed(() => deleteTargets.value[0] || null)
const deletePending = ref(false)
const deleteError = ref('')
let settleTimer = null
let remoteTimer = null
let remoteListTimer = null
let indexTimer = null
let createdRefreshTimers = []
let suppressLatest = false
let offKimiFrame = null
let offChatIndex = null
let lastRemoteSync = 0
let scanBusy = false
let lastAutoScanAt = 0
let projectToken = 0
let boundProject = props.projectId
const AUTO_SCAN_MIN_GAP = 60000

const selectedApiId = computed(() => {
  const value = selected.value
  return value?.source === activeSource.value && value?.agent_kind === 'main' ? String(value.source_session_id || '') : ''
})
const canChat = computed(() => Boolean(selectedApiId.value) && Boolean(kimi.status?.authenticated))
const selectedMessages = computed(() => selected.value && selected.value.source === activeSource.value ? (selected.value.messages || []) : [])
const draftOwned = computed(() => Boolean(kimi.draft.active) && kimi.draft.owner === draftOwnerId)
const draftSpawnedOwned = computed(() => !kimi.draft.active && kimi.draft.owner === draftOwnerId && Boolean(kimi.sessionId))
const draftSessionOwned = computed(() => Boolean(pendingSessionApiId.value) && String(kimi.sessionId || '') === String(pendingSessionApiId.value))
const draftBound = computed(() => draftOwned.value || draftSpawnedOwned.value || draftSessionOwned.value)
const liveSessionMatches = computed(() => draftMode.value ? draftBound.value : (Boolean(selectedApiId.value) && kimi.sessionId === selectedApiId.value))
const busyNow = computed(() => liveSessionMatches.value && kimi.busy)
watch(selectedApiId, id => { if (id) kimi.rememberSessionProject?.(id, props.projectId) }, { immediate: true })
const activeMediaSession = computed(() => draftMode.value ? (draftBound.value ? kimi.sessionId : '') : (selectedApiId.value || kimi.sessionId || ''))
function imageFileId(image) {
  return String(image?.fileId || image?.file_id || '')
}
function resolveMessageImages(message, sessionKey) {
  const images = Array.isArray(message?.metadata?.images) ? message.metadata.images : []
  if (!images.length) return message
  const resolved = images.map(image => {
    const fileId = imageFileId(image)
    const src = image.src || (fileId ? kimi.mediaUrlFor(fileId, image.name, sessionKey) : '')
    return fileId || src ? { ...image, fileId, src } : image
  })
  return { ...message, metadata: { ...(message.metadata || {}), images: resolved } }
}
// liveMessages 在每个流式 flush 都会重算：未变化的 live 消息（kimi.messages 引用稳定）复用同一个克隆对象，
// 下游 mergeChatMessages / displayMessages 的按键缓存才能命中。带图片的消息每次重新解析 media URL（追踪响应式依赖）。
const liveMessageCloneCache = new WeakMap()
const liveMessages = computed(() => {
  if (draftMode.value) {
    if (!draftBound.value) return []
  } else if (!selectedApiId.value || kimi.sessionId !== selectedApiId.value) return []
  const sessionKey = activeMediaSession.value
  return kimi.messages.map((message, index) => {
    const seq = 1000000 + index
    if (message?.metadata?.images?.length) return resolveMessageImages({ ...message, seq }, sessionKey)
    const cached = liveMessageCloneCache.get(message)
    if (cached && cached.seq === seq && cached.sessionKey === sessionKey && cached.content === message?.content) return cached.message
    const clone = { ...message, seq }
    liveMessageCloneCache.set(message, { seq, sessionKey, content: message?.content, message: clone })
    return clone
  })
})
const visiblePending = computed(() => {
  const activeApiId = draftMode.value ? (draftBound.value ? kimi.sessionId : '') : selectedApiId.value
  if (!draftMode.value && !activeApiId) return []
  const historyUsers = selectedMessages.value.filter(message => message.role === 'user')
  const liveUsers = kimi.messages.filter(message => message.role === 'user')
  const seenUsers = [...historyUsers, ...liveUsers]
  return (kimi.pending || []).filter(item => {
    if (item.sessionId && activeApiId && item.sessionId !== activeApiId) return false
    if (item.sessionId && !activeApiId) return false
    return !seenUsers.some(message => {
      if ((message.metadata?.promptIds || []).includes(item.promptId)) return true
      const same = String(message.content || '').trim() === item.text
      return same && (!message.created_at || message.created_at >= item.at - 1500)
    })
  })
})
const pendingMessages = computed(() => visiblePending.value.map((item, index) => {
  const attachments = (item.attachments || []).map(attachment => ({
    name: String(attachment.name || '附件'),
    fileId: String(attachment.fileId || attachment.file_id || ''),
    kind: String(attachment.kind || 'file'),
    mediaType: String(attachment.mediaType || attachment.media_type || '')
  }))
  const skills = (Array.isArray(item.skills) ? item.skills : []).map(skill => {
    const name = String(typeof skill === 'string' ? skill : skill?.name || skill?.id || '').trim()
    return name ? { id: name, name } : null
  }).filter(Boolean)
  return {
    seq: 2000000 + index,
    role: 'user',
    content: item.text,
    created_at: item.at,
    metadata: {
      pending: true,
      submitStatus: item.status || 'submitting',
      steered: Boolean(item.steer),
      steerPhase: item.steer ? (item.steerPhase || 'sending') : undefined,
      images: attachments.filter(attachment => attachment.kind === 'image').map(attachment => ({ ...attachment, src: '' })),
      attachments,
      skills,
      ...(item.plugin ? { plugin: item.plugin } : {}),
      ...(Array.isArray(item.plugins) && item.plugins.length ? { plugins: item.plugins } : {})
    }
  }
}))
const MESSAGE_WINDOW = 24
const messageWindow = ref(MESSAGE_WINDOW)
const expandedBudgets = new Map()
let prevThreadScrollTop = null
function dedupeUserMessages(messages) {
  const rows = []
  const seen = new Map()
  for (const message of messages) {
    if (message?.role !== 'user') { rows.push(message); continue }
    const content = String(message.content || '').trim()
    const at = Number(message.created_at) || 0
    const origin = message._chatOrigin || ''
    const previous = seen.get(content)
    let duplicate = false
    if (previous && previous.origin !== origin) {
      if (!at || previous.noTime) duplicate = true
      else duplicate = previous.times.some(time => Math.abs(at - time) < 5000)
    }
    if (duplicate) continue
    rows.push(message)
    if (!previous) seen.set(content, { origin, times: at ? [at] : [], noTime: !at })
    else if (at) previous.times.push(at)
    else previous.noTime = true
  }
  return rows
}
// 历史消息数组只在切换会话 / 历史加载 / 图片 media URL 变化时重建；流式 flush 期间引用不变，
// mergeChatMessages 的 historyKeyCache WeakMap 才能持续命中，不用每 32ms 重新克隆 800 条历史。
const historyCloneCache = new WeakMap()
const historyMessages = computed(() => {
  const sessionKey = activeMediaSession.value
  return selectedMessages.value.map(message => {
    if (message?.metadata?.images?.length) return { ...resolveMessageImages(message, sessionKey), _chatOrigin: 'history' }
    let clone = historyCloneCache.get(message)
    if (!clone) {
      clone = { ...message, _chatOrigin: 'history' }
      historyCloneCache.set(message, clone)
    }
    return clone
  })
})
const liveOriginCloneCache = new WeakMap()
const pendingOriginCloneCache = new WeakMap()
function originCloneOf(message, origin, cache) {
  let clone = cache.get(message)
  if (!clone || clone.content !== message?.content) {
    clone = { ...message, _chatOrigin: origin }
    cache.set(message, clone)
  }
  return clone
}
const displayMessages = computed(() => {
  const history = historyMessages.value
  const live = liveMessages.value.map(message => originCloneOf(message, 'live', liveOriginCloneCache))
  const pending = pendingMessages.value.map(message => originCloneOf(message, 'pending', pendingOriginCloneCache))
  return dedupeUserMessages([...mergeChatMessages(history, live), ...pending])
    .filter(message => !(['assistant', 'reasoning'].includes(message.role) && isBlankContent(message.content)))
})
const windowed = computed(() => {
  // 实时消息只是追加到头像上，不应该把历史窗口里的旧消息挤掉，否则每来一条新消息整段对话都会上下跳一下
  const liveCount = liveMessages.value.length + pendingMessages.value.length
  return selectMessageWindow(displayMessages.value, { budget: messageWindow.value, pinned: liveCount })
})
const windowedMessages = computed(() => windowed.value.messages)
const selectedHiddenEarlier = ref(0)
const hiddenMessageCount = computed(() => draftMode.value ? 0 : windowed.value.hiddenCount + selectedHiddenEarlier.value)
const transcript = computed(() => buildChatTranscript(windowedMessages.value, { busy: busyNow.value }))
// 只有“最后一条是助手消息且正在运行”时才在文字末尾画光标；停在工具行上时不画。
const streamingKey = computed(() => {
  if (!busyNow.value) return ''
  const list = transcript.value
  const last = list[list.length - 1]
  if (last?.type !== 'assistant') return ''
  const lastUser = list.findLastIndex(item => item.type === 'user')
  return lastUser !== -1 && list.length - 1 > lastUser ? last.key : ''
})
// 流式 Markdown 限频：最后一条助手消息每 32ms 追加一次文本，整段 marked + KaTeX + hljs 重渲染约
// 30-50ms/次会持续掉帧。流式期间首帧立即渲染，之后最多每 100ms 重渲染一次；结束后回退到正常渲染。
const STREAMING_MARKDOWN_INTERVAL = 100
const streamingMarkdownHtml = ref('')
let streamingMarkdownTimer = null
let streamingMarkdownKey = ''
let streamingMarkdownSource = ''
const streamingItem = computed(() => {
  const key = streamingKey.value
  if (!key) return null
  return transcript.value.find(item => item.key === key) || null
})
function renderStreamingMarkdownNow() {
  if (streamingMarkdownTimer) { clearTimeout(streamingMarkdownTimer); streamingMarkdownTimer = null }
  const item = streamingItem.value
  if (!item) return
  streamingMarkdownKey = item.key
  streamingMarkdownSource = String(item.message?.content || '')
  streamingMarkdownHtml.value = renderChatMarkdown(streamingMarkdownSource, { cache: false })
}
watch([() => streamingItem.value?.key || '', () => streamingItem.value?.message?.content || ''], ([key, content]) => {
  if (!key) {
    if (streamingMarkdownTimer) { clearTimeout(streamingMarkdownTimer); streamingMarkdownTimer = null }
    streamingMarkdownKey = ''
    streamingMarkdownSource = ''
    streamingMarkdownHtml.value = ''
    return
  }
  if (key !== streamingMarkdownKey) {
    renderStreamingMarkdownNow()
    return
  }
  if (content === streamingMarkdownSource) return
  if (streamingMarkdownTimer) return
  streamingMarkdownTimer = setTimeout(() => {
    streamingMarkdownTimer = null
    if (streamingItem.value?.key !== streamingMarkdownKey) return
    renderStreamingMarkdownNow()
  }, STREAMING_MARKDOWN_INTERVAL)
}, { immediate: true })
function transcriptHasAssistantContent(item) {
  if (!item) return false
  if (item.type === 'assistant') return !isBlankContent(item.message?.content)
  if (item.type === 'reasoning-group' || item.type === 'commentary-group' || item.type === 'activity') return (item.items || []).length > 0
  return false
}
const steerReceipts = computed(() => {
  const receipts = new Map()
  let assistantAfter = false
  const items = transcript.value
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]
    if (item.type === 'user') {
      const metadata = item.message?.metadata || {}
      if (!metadata.steered) continue
      const phase = metadata.steerPhase || 'sending'
      if (phase !== 'injected') receipts.set(item.key, { phase, label: '未读', tip: '等待前序步骤收尾' })
      else if (assistantAfter) receipts.set(item.key, { phase: 'read', label: '已读', tip: '模型已继续处理' })
      else receipts.set(item.key, { phase: 'injected', label: '未读', tip: '已插入，等待模型处理' })
    } else if (transcriptHasAssistantContent(item)) {
      assistantAfter = true
    }
  }
  return receipts
})
const queuedPromptIds = computed(() => new Set((kimi.prompts?.queued || []).map(item => String(item?.prompt_id || '')).filter(Boolean)))
function isQueuedUserMessage(message) {
  if (!message || message.role !== 'user') return false
  const metadata = message.metadata || {}
  if (metadata.steered) return false
  if (metadata.pending) return metadata.submitStatus === 'queued'
  const ids = Array.isArray(metadata.promptIds) ? metadata.promptIds : []
  return ids.some(id => queuedPromptIds.value.has(String(id)))
}
function pendingStatusLabel(message) {
  const metadata = message?.metadata || {}
  if (metadata.steered) return ''
  if (metadata.pending) return metadata.submitStatus === 'queued' ? '排队中…' : '提交中…'
  return isQueuedUserMessage(message) ? '排队中…' : ''
}
function messageHasAssistantContent(message) {
  if (!message) return false
  if (!['assistant', 'reasoning', 'tool', 'tool_result'].includes(message.role)) return false
  if (message.role === 'tool' || message.role === 'tool_result') return true
  return !isBlankContent(message.content)
}
const chatStatusSeed = computed(() => selected.value?.id || kimi.sessionId || 'draft')
const workingLabel = computed(() => {
  if (kimi.compacting) return '正在压缩上下文…'
  const list = displayMessages.value
  let assistantAfterSteer = false
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const message = list[index]
    if (message.role === 'user') {
      const metadata = message.metadata || {}
      if (!metadata.steered) {
        if (isQueuedUserMessage(message)) continue
        break
      }
      const phase = metadata.steerPhase || 'sending'
      if (phase === 'sending') return '正在发送引导消息…'
      if (phase === 'accepted') return '正在等待上一个步骤完成，完成后立即插入'
      if (phase === 'injected' && !assistantAfterSteer) return '已插入，正在继续处理'
      break
    }
    if (messageHasAssistantContent(message)) assistantAfterSteer = true
  }
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const message = list[index]
    if (message.role === 'user') {
      if (isQueuedUserMessage(message)) continue
      break
    }
    if (messageHasAssistantContent(message)) return '工作中…'
  }
  return '请求中…'
})
const FILE_CHANGE_TOOLS = new Set(['Write', 'write_file', 'write', 'Edit', 'edit_file', 'MultiEdit', 'apply_patch', 'patch', 'str_replace', 'edit'])
function countTextLines(value) {
  const text = String(value ?? '')
  return text ? text.split('\n').length : 0
}
function patchStats(patch) {
  let additions = 0
  let deletions = 0
  for (const line of String(patch || '').split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) additions += 1
    else if (line.startsWith('-') && !line.startsWith('---')) deletions += 1
  }
  return { additions, deletions }
}
function toolChangeStats(tool) {
  let args = {}
  try { args = JSON.parse(tool.content || '{}') } catch { args = {} }
  const name = String(tool.tool_name || '')
  if (name === 'apply_patch' || name === 'patch') return patchStats(args.patch || args.diff || args.input || args.content)
  if (name === 'MultiEdit') {
    let additions = 0
    let deletions = 0
    for (const edit of Array.isArray(args.edits) ? args.edits : []) {
      additions += countTextLines(edit.new_string)
      deletions += countTextLines(edit.old_string)
    }
    return { additions, deletions }
  }
  if (name === 'Edit' || name === 'edit_file' || name === 'str_replace' || name === 'edit') {
    return {
      additions: countTextLines(args.new_string || args.new_str || args.newString),
      deletions: countTextLines(args.old_string || args.old_str || args.oldString)
    }
  }
  return { additions: countTextLines(args.content || args.file_text), deletions: 0 }
}
function toolFilePath(tool) {
  if (tool.metadata?.display?.path) return String(tool.metadata.display.path)
  let args = {}
  try { args = JSON.parse(tool.content || '{}') } catch { args = {} }
  return String(args.path || args.file_path || args.filePath || '').trim()
}
function summarizeFileChanges(items) {
  const files = new Map()
  for (const tool of items || []) {
    if (tool.role !== 'tool') continue
    if (tool.metadata?.status === 'error') continue
    if (!FILE_CHANGE_TOOLS.has(String(tool.tool_name || ''))) continue
    const path = toolFilePath(tool)
    if (!path) continue
    const stat = toolChangeStats(tool)
    const entry = files.get(path) || { path, name: path.split('/').pop() || path, dir: path.split('/').slice(-2, -1)[0] || '', additions: 0, deletions: 0 }
    entry.additions += stat.additions
    entry.deletions += stat.deletions
    files.set(path, entry)
  }
  return [...files.values()]
}
const fileChangesByItem = computed(() => {
  const map = new Map()
  let pending = []
  let lastKey = ''
  const flush = () => {
    if (!pending.length || !lastKey) { pending = []; lastKey = ''; return }
    const merged = new Map()
    for (const change of pending) {
      const entry = merged.get(change.path) || { ...change, additions: 0, deletions: 0 }
      entry.additions += change.additions
      entry.deletions += change.deletions
      merged.set(change.path, entry)
    }
    const changes = [...merged.values()]
    map.set(lastKey, {
      changes,
      additions: changes.reduce((sum, change) => sum + change.additions, 0),
      deletions: changes.reduce((sum, change) => sum + change.deletions, 0)
    })
    pending = []
    lastKey = ''
  }
  for (const item of transcript.value) {
    if (item.type === 'user') { flush(); continue }
    if (item.type === 'activity') pending.push(...summarizeFileChanges(item.items))
    if (item.type !== 'error') lastKey = item.key
  }
  flush()
  return map
})
const errorCard = computed(() => {
  const notice = kimi.errorNotice
  if (!notice || !liveSessionMatches.value) return null
  const meta = [notice.code, notice.status ? `HTTP ${notice.status}` : '', notice.requestId].filter(Boolean).join(' · ')
  return {
    title: notice.title || `${kernelLabel.value} 运行出错`,
    detail: notice.detail || kimi.error || '',
    meta
  }
})
const showErrorCard = computed(() => Boolean(errorCard.value) && transcript.value[transcript.value.length - 1]?.type !== 'error')
const dismissedErrors = reactive({})
const dismissedNotice = ref(false)
watch(() => kimi.errorNotice, () => { dismissedNotice.value = false })
function errorKeyOf(item) {
  const turnId = String(item.message?.metadata?.turnId || '')
  return `${selectedId.value}:${turnId || item.key}`
}
function isErrorDismissed(item) {
  return Boolean(dismissedErrors[errorKeyOf(item)])
}
const lastUserSeq = computed(() => {
  const rows = transcript.value.filter(item => item.type === 'user' && item.message)
  return rows.length ? rows[rows.length - 1].message.seq : -1
})
const jumpMarks = computed(() => transcript.value
  .filter(item => item.type === 'user' && item.message)
  .map(item => ({
    seq: item.message.seq,
    label: String(item.message.content || userSkills(item.message)[0]?.name || userFileAttachments(item.message)[0]?.name || '附件消息').replace(/\s+/g, ' ').slice(0, 60)
  })))
const activeJumpSeq = ref(0)
const jumpPanelOpen = ref(false)
const jumpPanelRef = ref(null)
const jumpHoverIndex = ref(-1)
const jumpHoverSeq = ref(0)
let jumpCloseTimer = 0
const jumpFocusIndex = computed(() => {
  if (jumpHoverSeq.value) {
    const index = jumpMarks.value.findIndex(mark => mark.seq === jumpHoverSeq.value)
    if (index >= 0) return index
  }
  return jumpHoverIndex.value
})
function jumpBarStyle(index) {
  const focus = jumpFocusIndex.value
  if (focus < 0) return undefined
  const distance = Math.abs(index - focus)
  if (distance > 3) return undefined
  return { width: `${[22, 18, 15, 13][distance]}px` }
}
function scrollJumpItemIntoView(index) {
  const panel = jumpPanelRef.value
  if (!panel || index < 0) return
  const item = panel.querySelectorAll('.bp-chat-jump-item')[index]
  if (!item) return
  const top = item.offsetTop
  const bottom = top + item.offsetHeight
  if (top < panel.scrollTop + 6) panel.scrollTop = Math.max(0, top - 8)
  else if (bottom > panel.scrollTop + panel.clientHeight - 6) panel.scrollTop = bottom - panel.clientHeight + 8
}
function openJumpPanel() {
  clearTimeout(jumpCloseTimer)
  if (jumpPanelOpen.value) return
  jumpPanelOpen.value = true
  nextTick(() => {
    const active = jumpMarks.value.findIndex(mark => mark.seq === activeJumpSeq.value)
    scrollJumpItemIntoView(active >= 0 ? active : 0)
  })
}
watch(jumpFocusIndex, index => {
  if (!jumpPanelOpen.value || index < 0) return
  nextTick(() => scrollJumpItemIntoView(index))
})
function scheduleCloseJumpPanel() {
  clearTimeout(jumpCloseTimer)
  jumpCloseTimer = window.setTimeout(() => {
    jumpPanelOpen.value = false
    jumpHoverIndex.value = -1
    jumpHoverSeq.value = 0
  }, 160)
}
const transcriptSwitch = ref(false)
const listSwitch = ref(false)
const listSwitchFrom = ref('right')
const threadSwitchFrom = ref('right')
const tabIndex = computed(() => statusFilter.value === 'done' ? 1 : 0)
const selectedDescription = computed(() => {
  const cwd = props.globalMode && isUnboundHubCwd(selected.value?.cwd, hubWorkspaceDir.value) ? '' : (selected.value?.cwd || '')
  return [selected.value?.model, cwd].filter(Boolean).join('\n')
})
const threadScrolled = ref(false)
const groupedSessions = computed(() => {
  const visible = sessions.value.filter(item => {
    if (item.agent_kind === 'sub') return false
    if (item.source !== activeSource.value) return false
    return Boolean(item.is_archived) === (statusFilter.value === 'done')
  })
  const byId = new Map(visible.map(item => [item.id, item]))
  const children = new Map()
  const roots = []
  const sort = (a, b) => Number(b.is_pinned || 0) - Number(a.is_pinned || 0) || Number(b.updated_at || 0) - Number(a.updated_at || 0)
  for (const item of visible) {
    if (item.agent_kind === 'sub' && item.parent_id && byId.has(item.parent_id)) {
      const list = children.get(item.parent_id) || []
      list.push(item)
      children.set(item.parent_id, list)
    } else {
      roots.push(item)
    }
  }
  return roots
    .sort(sort)
    .map(item => ({ ...item, children: (children.get(item.id) || []).sort(sort) }))
})
const HUB_SIDEBAR_COLLAPSE_KEY = 'bong:hub-chat-sidebar-collapse'
function loadHubSidebarCollapse() {
  try {
    const parsed = JSON.parse(localStorage.getItem(HUB_SIDEBAR_COLLAPSE_KEY) || '{}')
    return { pinned: Boolean(parsed?.pinned), projects: Boolean(parsed?.projects), tasks: Boolean(parsed?.tasks), folders: { ...(parsed?.folders || {}) } }
  } catch { return { pinned: false, projects: false, tasks: false, folders: {} } }
}
const hubSidebarCollapse = ref(loadHubSidebarCollapse())
function toggleHubSidebarSection(key) {
  const next = { ...hubSidebarCollapse.value, folders: { ...hubSidebarCollapse.value.folders } }
  if (key.startsWith('folder:')) {
    const cwd = key.slice('folder:'.length)
    next.folders[cwd] = !next.folders[cwd]
  } else if (key === 'pinned' || key === 'projects' || key === 'tasks') {
    next[key] = !next[key]
  } else return
  hubSidebarCollapse.value = next
  try { localStorage.setItem(HUB_SIDEBAR_COLLAPSE_KEY, JSON.stringify(next)) } catch { /* ignore */ }
}
function loadHubJsonPref(key, fallback) {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) ?? fallback) : fallback
  } catch { return fallback }
}
const hubFolderAliases = ref(loadHubJsonPref('bong:hub-folder-aliases', {}))
const hubPinnedFolders = ref(new Set(Array.isArray(loadHubJsonPref('bong:hub-pinned-folders', [])) ? loadHubJsonPref('bong:hub-pinned-folders', []) : []))
const hubFolderMenu = reactive({ open: false, x: 0, y: 0, cwd: '', label: '', pinned: false })
const hubFolderRename = reactive({ open: false, cwd: '', value: '', busy: false })
const hubFolderRenameInput = ref(null)

const hubProjectGroups = computed(() => {
  const folderMap = new Map()
  const tasks = []
  if (!props.globalMode) return { pinnedFolders: [], pinnedTasks: [], folders: [], tasks }
  for (const item of groupedSessions.value) {
    const cwd = normHubDir(item.cwd)
    const isUnbound = isUnboundHubCwd(cwd, hubWorkspaceDir.value)
    if (!isUnbound) {
      if (!folderMap.has(cwd)) {
        const baseName = cwd.split('/').filter(Boolean).pop() || cwd
        folderMap.set(cwd, { cwd, name: String(hubFolderAliases.value[cwd] || '').trim() || baseName, items: [] })
      }
      folderMap.get(cwd).items.push(item)
    } else {
      tasks.push(item)
    }
  }
  const pinnedFolders = []
  const folders = []
  for (const folder of folderMap.values()) {
    if (hubPinnedFolders.value.has(folder.cwd)) pinnedFolders.push(folder)
    else {
      const unpinnedItems = folder.items.filter(item => !item.is_pinned)
      if (unpinnedItems.length) folders.push({ ...folder, items: unpinnedItems })
    }
  }
  const pinnedTasks = []
  const unpinnedTasks = []
  for (const item of tasks) {
    if (item.is_pinned) pinnedTasks.push(item)
    else unpinnedTasks.push(item)
  }
  const pinnedFolderCwdSet = new Set(pinnedFolders.map(f => f.cwd))
  const extraPinned = []
  for (const folder of folders) {
    for (const item of folder.items) if (item.is_pinned) extraPinned.push(item)
  }
  return { pinnedFolders, pinnedTasks: [...pinnedTasks, ...extraPinned], folders, tasks: unpinnedTasks }
})

// ── 项目 AI 自定义分组（仅 !globalMode；纯侧栏映射，不改内核 / cwd / project_id） ──
const projGroups = ref(props.globalMode ? [] : loadProjectGroups(typeof localStorage !== 'undefined' ? localStorage : null, props.projectId))
const projUngroupedOrder = ref(props.globalMode ? {} : loadUngroupedOrder(typeof localStorage !== 'undefined' ? localStorage : null, props.projectId))
const groupMenuEl = ref(null)
const groupMenuState = ref({ visible: false, groupId: '' })
let groupMenuAnchor = null
const groupEmojiPicker = ref({ open: false, groupId: '', emoji: '', x: 8, y: 8 })
const groupDialogEl = ref(null)
const groupNameInput = ref(null)
const groupDialog = ref({ mode: 'create', groupId: '', name: '', memberIds: [] })
const moveSubFlipLeft = ref(false)
const moveSubOpen = ref(false)
let moveSubCloseTimer = null
const moveSubPointer = { x: -1, y: -1 }
function trackMoveSubPointer(event) {
  moveSubPointer.x = event.clientX
  moveSubPointer.y = event.clientY
}
const pendingNewInGroupId = ref('')
const projDragKind = ref('') // '' | 'session' | 'group'
const projDragIds = ref([])
const projDragGid = ref('')
const projDragSourceGid = ref('') // 非空表示拖动起点在某分组内：对话行只做插入排序（可跨组/移出），不重叠合并新组
const projDropIntent = ref(null)
const projDragCursor = ref({ show: false, x: 0, y: 0, text: '' })
let projHoverExpandTimer = null
let projHoverExpandGid = ''

const projDragHasGrouped = computed(() => {
  if (!projDragIds.value.length) return false
  const assigned = new Set()
  for (const g of projGroups.value) for (const id of g.members) assigned.add(id)
  return projDragIds.value.some(id => assigned.has(id))
})

function commitProjGroups(next) {
  if (props.globalMode) return
  projGroups.value = next
  saveProjectGroups(typeof localStorage !== 'undefined' ? localStorage : null, props.projectId, next)
  try { window.dispatchEvent(new CustomEvent('bp:proj-chat-groups', { detail: { projectId: Number(props.projectId) } })) } catch { /* ignore */ }
}

function commitProjUngroupedOrder(nextOrder) {
  if (props.globalMode) return
  projUngroupedOrder.value = nextOrder
  saveUngroupedOrder(typeof localStorage !== 'undefined' ? localStorage : null, props.projectId, nextOrder)
}

function displayedUngroupedIds() {
  return sidebarEntries.value.filter(entry => entry.kind === 'group' && !entry.inProjGroup).map(entry => entry.group.id)
}

function onExternalProjGroupsChange(event) {
  if (props.globalMode || !viewActive.value) return
  const detailPid = Number(event?.detail?.projectId)
  if (event?.type === 'bp:proj-chat-groups' && detailPid && detailPid !== Number(props.projectId)) return
  projGroups.value = loadProjectGroups(typeof localStorage !== 'undefined' ? localStorage : null, props.projectId)
  projUngroupedOrder.value = loadUngroupedOrder(typeof localStorage !== 'undefined' ? localStorage : null, props.projectId)
}

function groupEmojiSrc(emoji) {
  return sessionEmojiSrc({ emoji })
}

function groupOfSession(sessionId) {
  return projGroups.value.find(g => g.members.includes(sessionId)) || null
}

function toggleProjGroupCollapsed(gid) {
  if (props.globalMode) return
  commitProjGroups(toggleGroupCollapsed(projGroups.value, gid))
}

async function openGroupMenu(gid, event) {
  if (props.globalMode) return
  const g = projGroups.value.find(item => item.id === gid)
  if (!g) return
  closeSessionMenu(false)
  groupMenuAnchor = event?.currentTarget || null
  groupMenuState.value = { visible: true, groupId: gid }
  await nextTick()
  const el = groupMenuEl.value
  if (!el) return
  if (!el.matches(':popover-open')) el.showPopover()
  const margin = 8
  const x = Math.max(margin, Math.min(Number(event?.clientX) || 16, window.innerWidth - el.offsetWidth - margin))
  const y = Math.max(margin, Math.min(Number(event?.clientY) || 16, window.innerHeight - el.offsetHeight - margin))
  el.style.left = `${Math.round(x)}px`
  el.style.top = `${Math.round(y)}px`
  el.style.right = 'auto'
  el.style.bottom = 'auto'
  el.style.margin = '0'
  el.querySelector('[role="menuitem"]')?.focus({ preventScroll: true })
}

function closeGroupMenu(restoreFocus = false) {
  if (groupMenuEl.value?.matches(':popover-open')) groupMenuEl.value.hidePopover()
  groupMenuState.value = { visible: false, groupId: '' }
  if (restoreFocus) groupMenuAnchor?.focus?.({ preventScroll: true })
  groupMenuAnchor = null
}

function onGroupMenuKeydown(event) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
  const items = [...(groupMenuEl.value?.querySelectorAll('[role="menuitem"]:not(:disabled)') || [])]
  if (!items.length) return
  event.preventDefault()
  const current = items.indexOf(document.activeElement)
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (current + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length
  items[next].focus()
}

function groupMenuAction(action) {
  const gid = groupMenuState.value.groupId
  const g = projGroups.value.find(item => item.id === gid)
  if (!g) { closeGroupMenu(false); return }
  if (action === 'rename') { openGroupDialog('rename', gid); return }
  if (action === 'emoji') { openGroupEmojiPicker(); return }
  closeGroupMenu(false)
  if (action === 'new-chat') {
    createSessionInProjGroup(gid)
  } else if (action === 'pin') {
    commitProjGroups(setGroupPinned(projGroups.value, gid, !g.pinned))
  } else if (action === 'dissolve') {
    const res = dissolveGroup(projGroups.value, gid)
    const baseIds = displayedUngroupedIds()
    commitProjGroups(res.groups)
    commitProjUngroupedOrder(placeInUngrouped(projUngroupedOrder.value, baseIds, res.memberIds, { atStart: true }))
    showToast('已解散分组')
  }
}

async function openGroupDialog(mode, groupId = '', memberIds = [], title = '') {
  if (props.globalMode) return
  closeSessionMenu(false)
  closeGroupMenu(false)
  const g = groupId ? projGroups.value.find(item => item.id === groupId) : null
  if (mode === 'rename' && !g) return
  groupDialog.value = { mode, groupId, memberIds: [...memberIds], name: mode === 'rename' && g ? g.name : '未命名分组', title }
  await nextTick()
  if (groupDialogEl.value && !groupDialogEl.value.open) groupDialogEl.value.showModal()
  groupNameInput.value?.focus()
  groupNameInput.value?.select()
}

function closeGroupDialog() {
  groupDialogEl.value?.close()
}

function submitGroupDialog() {
  const name = String(groupDialog.value.name || '').trim()
  if (!name) return
  if (groupDialog.value.mode === 'rename' && groupDialog.value.groupId) {
    commitProjGroups(renameGroup(projGroups.value, groupDialog.value.groupId, name))
  } else {
    commitProjGroups(createGroup(projGroups.value, { name, memberIds: groupDialog.value.memberIds }).groups)
  }
  closeGroupDialog()
}

function openGroupEmojiPicker() {
  const gid = groupMenuState.value.groupId
  const g = projGroups.value.find(item => item.id === gid)
  const rect = groupMenuEl.value?.getBoundingClientRect()
  closeGroupMenu(false)
  if (!g) return
  const width = 332
  const height = Math.min(520, window.innerHeight - 16)
  let x = rect ? rect.right + 8 : 16
  if (x + width > window.innerWidth - 8) x = rect ? Math.max(8, rect.left - width - 8) : Math.max(8, window.innerWidth - width - 8)
  const y = Math.max(8, Math.min(rect ? rect.top : 16, window.innerHeight - height - 8))
  groupEmojiPicker.value = { open: true, groupId: gid, emoji: g.emoji || '', x: Math.round(x), y: Math.round(y) }
}

function closeGroupEmojiPicker() {
  groupEmojiPicker.value = { open: false, groupId: '', emoji: '', x: 8, y: 8 }
}

function pickGroupEmoji(value) {
  const gid = groupEmojiPicker.value.groupId
  closeGroupEmojiPicker()
  if (gid && value && !props.globalMode) commitProjGroups(setGroupEmoji(projGroups.value, gid, value))
}

function removeGroupEmoji() {
  const gid = groupEmojiPicker.value.groupId
  closeGroupEmojiPicker()
  if (gid && !props.globalMode) commitProjGroups(setGroupEmoji(projGroups.value, gid, ''))
}

async function createSessionInProjGroup(gid) {
  if (props.globalMode) return
  if (!projGroups.value.some(g => g.id === gid)) return
  pendingNewInGroupId.value = ''
  await beginDraft()
  if (draftMode.value && viewActive.value) pendingNewInGroupId.value = gid
}

// 会话右键菜单：移动到分组 / 移出分组
function menuTargetsAllInGroup(gid) {
  const targets = menuTargets()
  return targets.length > 0 && targets.every(item => groupOfSession(item.id)?.id === gid)
}
function menuAnyGroupedTarget() {
  return menuTargets().some(item => Boolean(groupOfSession(item.id)))
}
function moveMenuTargetsToGroup(gid) {
  const ids = menuTargets().map(item => item.id)
  closeSessionMenu(false)
  if (!ids.length || props.globalMode) return
  if (gid) {
    commitProjGroups(moveToGroup(projGroups.value, ids, gid))
  } else {
    const baseIds = displayedUngroupedIds()
    commitProjGroups(moveToGroup(projGroups.value, ids, ''))
    commitProjUngroupedOrder(placeInUngrouped(projUngroupedOrder.value, baseIds, ids, { atStart: true }))
  }
}
function ungroupMenuTargets() {
  moveMenuTargetsToGroup('')
}
function openMoveSubmenu() {
  if (!projGroups.value.length || props.globalMode) return
  clearTimeout(moveSubCloseTimer)
  if (!moveSubOpen.value) {
    moveSubOpen.value = true
    positionMoveSubmenu()
  }
}
function scheduleCloseMoveSubmenu() {
  clearTimeout(moveSubCloseTimer)
  moveSubCloseTimer = setTimeout(() => {
    const wrap = menuPopover.value?.querySelector('.bp-move-grp-sub')
    const hit = wrap && moveSubPointer.x >= 0 ? document.elementFromPoint(moveSubPointer.x, moveSubPointer.y) : null
    if (wrap && hit && wrap.contains(hit)) return
    moveSubOpen.value = false
  }, 300)
}
function positionMoveSubmenu() {
  if (!projGroups.value.length) return
  nextTick(() => {
    const menu = menuPopover.value
    const sub = menu?.querySelector('.bp-move-grp-sub > .submenu')
    const wrap = menu?.querySelector('.bp-move-grp-sub')
    if (!menu || !sub || !wrap || !menu.matches(':popover-open')) return
    const subHeight = sub.offsetHeight || Math.min(projGroups.value.length * 30 + 48, 320, window.innerHeight - 60)
    const wrapTop = wrap.getBoundingClientRect().top
    const minTop = 8
    const maxTop = Math.max(minTop, window.innerHeight - subHeight - 8)
    const clampedTop = Math.min(maxTop, Math.max(minTop, wrapTop - 5))
    sub.style.top = `${Math.round(clampedTop - wrapTop)}px`
  })
}

onMounted(() => {
  window.addEventListener('bp:proj-chat-groups', onExternalProjGroupsChange)
  window.addEventListener('storage', onExternalProjGroupsChange)
  document.addEventListener('mousemove', trackMoveSubPointer, { passive: true, capture: true })
})
onBeforeUnmount(() => {
  window.removeEventListener('bp:proj-chat-groups', onExternalProjGroupsChange)
  window.removeEventListener('storage', onExternalProjGroupsChange)
  document.removeEventListener('mousemove', trackMoveSubPointer, true)
  clearTimeout(projHoverExpandTimer)
  clearTimeout(moveSubCloseTimer)
})
watch(() => props.projectId, id => {
  projGroups.value = props.globalMode ? [] : loadProjectGroups(typeof localStorage !== 'undefined' ? localStorage : null, id)
  projUngroupedOrder.value = props.globalMode ? {} : loadUngroupedOrder(typeof localStorage !== 'undefined' ? localStorage : null, id)
  pendingNewInGroupId.value = ''
  closeGroupMenu(false)
  closeGroupEmojiPicker()
  clearProjDragState()
  if (groupDialogEl.value?.open) groupDialogEl.value.close()
})

// ── 拖拽（未分组：跨组移入、重叠合并建组、组外调序；组内发起：排序/跨组移入/拖出分组但不重叠合并新组；分组头：分组调序） ──
const PROJ_DRAG_MIME = 'application/x-bongproject-chat-group'

function clearProjDragState() {
  projDragKind.value = ''
  projDragIds.value = []
  projDragGid.value = ''
  projDragSourceGid.value = ''
  projDropIntent.value = null
  projDragCursor.value = { show: false, x: 0, y: 0, text: '' }
  projHoverExpandGid = ''
  clearTimeout(projHoverExpandTimer)
}

function setProjDropIntent(next) {
  const prev = projDropIntent.value
  if (!prev && !next) return
  if (prev && next && prev.type === next.type && prev.gid === next.gid && prev.targetId === next.targetId && prev.targetGid === next.targetGid && prev.before === next.before) return
  projDropIntent.value = next
}

function onProjRowDragStart(session, event) {
  if (props.globalMode) { event.preventDefault(); return }
  const rawIds = selectedIds.value.length > 1 && selectedIds.value.includes(session.id) ? [...selectedIds.value] : [session.id]
  const srcGroup = groupOfSession(session.id)
  const ids = srcGroup ? srcGroup.members.filter(id => rawIds.includes(id)) : rawIds
  projDragKind.value = 'session'
  projDragIds.value = ids
  projDragGid.value = ''
  projDragSourceGid.value = srcGroup ? srcGroup.id : ''
  closeSessionMenu(false)
  try {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData(PROJ_DRAG_MIME, JSON.stringify({ kind: 'session', ids }))
  } catch { /* ignore */ }
  event.stopPropagation()
}

function onProjGroupDragStart(gid, event) {
  if (props.globalMode) { event.preventDefault(); return }
  projDragKind.value = 'group'
  projDragGid.value = gid
  projDragIds.value = []
  projDragSourceGid.value = ''
  closeGroupMenu(false)
  try {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData(PROJ_DRAG_MIME, 'group')
  } catch { /* ignore */ }
  event.stopPropagation()
}

function computeProjDropIntent(event, target, clientY) {
  const listEl = event.currentTarget
  if (!listEl || (target instanceof Node && !listEl.contains(target))) return null
  if (projDragKind.value === 'group') {
    const grpRow = target?.closest?.('.bp-proj-grp-row[data-gid]')
    if (grpRow && listEl.contains(grpRow) && grpRow.dataset.gid !== projDragGid.value) {
      const r = grpRow.getBoundingClientRect()
      const before = clientY < r.top + r.height / 2
      return { type: 'reorder-group', gid: projDragGid.value, targetGid: grpRow.dataset.gid, before, text: before ? '插到此分组上方' : '插到此分组下方' }
    }
    return null
  }
  if (projDragKind.value !== 'session') return null

  if (projDragSourceGid.value) {
    const ungroupSepEl = target?.closest?.('[data-ungroup-target]')
    if (ungroupSepEl && listEl.contains(ungroupSepEl)) {
      return groupedDragDropIntent(projGroups.value, { sourceGroupId: projDragSourceGid.value, draggedIds: projDragIds.value, targetKind: 'ungroup-sep' })
    }
    const grpHeaderEl = target?.closest?.('.bp-proj-grp-row[data-gid]')
    if (grpHeaderEl && listEl.contains(grpHeaderEl)) {
      return groupedDragDropIntent(projGroups.value, { sourceGroupId: projDragSourceGid.value, draggedIds: projDragIds.value, targetKind: 'group-header', targetId: grpHeaderEl.dataset.gid })
    }
    const sRow = target?.closest?.('.bp-chat-row')
    if (sRow && listEl.contains(sRow) && !sRow.classList.contains('is-sub')) {
      const r = sRow.getBoundingClientRect()
      const ratio = r.height > 0 ? (clientY - r.top) / r.height : 0.5
      return groupedDragDropIntent(projGroups.value, { sourceGroupId: projDragSourceGid.value, draggedIds: projDragIds.value, targetKind: 'row', targetId: sRow.dataset.sid || '', ratio })
    }
    const customSepEl = target?.closest?.('[data-proj-sep="custom-groups"]')
    if (customSepEl && listEl.contains(customSepEl)) {
      return groupedDragDropIntent(projGroups.value, { sourceGroupId: projDragSourceGid.value, draggedIds: projDragIds.value, targetKind: 'custom-sep' })
    }
    return null
  }

  const ungroupSep = target?.closest?.('[data-ungroup-target]')
  if (ungroupSep && listEl.contains(ungroupSep)) return { type: 'ungroup', text: '移出分组' }

  const grpHeader = target?.closest?.('.bp-proj-grp-row[data-gid]')
  if (grpHeader && listEl.contains(grpHeader)) {
    const gid = grpHeader.dataset.gid
    const g = projGroups.value.find(item => item.id === gid)
    if (!g) return null
    return { type: 'to-group', gid, text: `移入「${g.name}」` }
  }

  const sRow = target?.closest?.('.bp-chat-row')
  if (sRow && listEl.contains(sRow) && !sRow.classList.contains('is-sub')) {
    const sid = sRow.dataset.sid
    const targetItem = groupedSessions.value.find(item => item.id === sid)
    if (!targetItem || projDragIds.value.includes(sid)) return null
    const inGroup = groupOfSession(sid)
    const r = sRow.getBoundingClientRect()
    const ratio = r.height > 0 ? (clientY - r.top) / r.height : 0.5
    if (!inGroup) {
      if (ratio > 0.28 && ratio < 0.72) return { type: 'merge-new', targetId: sid, text: '新建分组并命名' }
      const before = ratio <= 0.28
      return { type: 'ungroup-place', targetId: sid, before, text: before ? '插到它前面' : '插到它后面' }
    }
    if (ratio > 0.28 && ratio < 0.72) return { type: 'into-group', gid: inGroup.id, targetId: sid, text: `移入「${inGroup.name}」` }
    const before = ratio <= 0.28
    return { type: 'insert-session', gid: inGroup.id, targetId: sid, before, text: before ? '排在前面' : '排在后面' }
  }

  const customSep = target?.closest?.('[data-proj-sep="custom-groups"]')
  if (customSep && listEl.contains(customSep)) return { type: 'new-group-from-drop', text: '新建分组并命名' }
  return null
}

function onProjListDragOver(event) {
  if (props.globalMode || !projDragKind.value) return
  const target = event.target
  const intent = computeProjDropIntent(event, target, event.clientY)
  setProjDropIntent(intent)
  if (!intent) {
    projDragCursor.value = { show: false, x: 0, y: 0, text: '' }
    try { event.dataTransfer.dropEffect = 'none' } catch { /* ignore */ }
    return
  }
  event.preventDefault()
  try { event.dataTransfer.dropEffect = 'move' } catch { /* ignore */ }
  if (intent?.type === 'to-group' && intent.gid && projGroups.value.find(g => g.id === intent.gid)?.collapsed) {
    if (projHoverExpandGid !== intent.gid) {
      projHoverExpandGid = intent.gid
      clearTimeout(projHoverExpandTimer)
      const gid = intent.gid
      projHoverExpandTimer = setTimeout(() => {
        if (projDragKind.value && projDropIntent.value?.type === 'to-group' && projDropIntent.value.gid === gid) {
          commitProjGroups(toggleGroupCollapsed(projGroups.value, gid, false))
        }
      }, 550)
    }
  } else {
    projHoverExpandGid = ''
    clearTimeout(projHoverExpandTimer)
  }
  if (intent) {
    const width = 280
    const x = Math.max(0, Math.min(window.innerWidth - width, event.clientX + 14))
    const y = Math.max(0, Math.min(window.innerHeight - 40, event.clientY + 16))
    projDragCursor.value = { show: true, x, y, text: intent.text }
  } else {
    projDragCursor.value = { show: false, x: 0, y: 0, text: '' }
  }
}

function onProjListDragLeave(event) {
  if (!projDragKind.value) return
  if (event.relatedTarget && event.currentTarget?.contains?.(event.relatedTarget)) return
  setProjDropIntent(null)
  projDragCursor.value = { show: false, x: 0, y: 0, text: '' }
}

function onProjDragEnd() {
  clearProjDragState()
}

function onProjListDrop(event) {
  if (props.globalMode || !projDragKind.value) return
  event.preventDefault()
  event.stopPropagation()
  const intent = projDropIntent.value || computeProjDropIntent(event, event.target, event.clientY)
  const kind = projDragKind.value
  const ids = [...projDragIds.value]
  const current = projGroups.value
  clearProjDragState()
  if (!intent) return
  if (kind === 'session') {
    if (intent.type === 'to-group') {
      commitProjGroups(moveToGroup(current, ids, intent.gid))
    } else if (intent.type === 'into-group') {
      commitProjGroups(insertSessionsNearInGroup(current, ids, intent.gid, intent.targetId, false))
    } else if (intent.type === 'ungroup' || intent.type === 'ungroup-place') {
      const baseIds = displayedUngroupedIds()
      commitProjGroups(moveToGroup(current, ids, ''))
      commitProjUngroupedOrder(placeInUngrouped(projUngroupedOrder.value, baseIds, ids, intent.type === 'ungroup' ? { atStart: true } : { anchorId: intent.targetId, before: intent.before }))
    } else if (intent.type === 'insert-session') {
      commitProjGroups(insertSessionsNearInGroup(current, ids, intent.gid, intent.targetId, intent.before))
    } else if (intent.type === 'merge-new') {
      const res = mergeIntoNewGroup(current, intent.targetId, ids, '未命名分组')
      commitProjGroups(res.groups)
      openGroupDialog('rename', res.group.id, [], '给分组命名')
    } else if (intent.type === 'new-group-from-drop') {
      openGroupDialog('create', '', ids)
    }
  } else if (kind === 'group' && intent.type === 'reorder-group') {
    commitProjGroups(reorderGroup(current, intent.gid, intent.targetGid, intent.before))
  }
}

const sidebarEntries = computed(() => {
  const entries = []
  const pushGroups = list => {
    list.forEach((group, index) => {
      entries.push({
        kind: 'group',
        key: `g:${group.id}`,
        group,
        depth: 0,
        pinSep: index > 0 && !group.is_pinned && Boolean(list[index - 1].is_pinned)
      })
    })
  }
  if (!props.globalMode) {
    if (query.value.trim()) {
      pushGroups(groupedSessions.value)
      return entries
    }
    return buildProjectSidebarEntries({
      grouped: groupedSessions.value,
      groups: projGroups.value,
      queryActive: false,
      ungroupedOrder: projUngroupedOrder.value,
      isRunning: item => liveState(item)?.key === 'running',
      forceUngroupSep: Boolean(projDragKind.value === 'session' && projDragHasGrouped.value),
      hideEmptyGroups: statusFilter.value === 'done'
    })
  }
  const { pinnedFolders, pinnedTasks, folders, tasks } = hubProjectGroups.value
  const collapsed = hubSidebarCollapse.value
  if (pinnedFolders.length || pinnedTasks.length) {
    entries.push({ kind: 'section', key: 'sec:pinned', sectionKey: 'pinned', label: '已置顶', collapsed: Boolean(collapsed.pinned) })
    if (!collapsed.pinned) {
      for (const folder of pinnedFolders) {
        const fKey = `folder:${folder.cwd}`
        entries.push({ kind: 'folder', key: `p:${fKey}`, sectionKey: fKey, label: folder.name, cwd: folder.cwd, collapsed: Boolean(collapsed.folders?.[folder.cwd]) })
        if (!collapsed.folders?.[folder.cwd]) {
          folder.items.forEach((group, index) => {
            entries.push({
              kind: 'group',
              key: `pg:${group.id}`,
              group,
              depth: 1,
              pinSep: index > 0 && !group.is_pinned && Boolean(folder.items[index - 1].is_pinned)
            })
          })
        }
      }
      pinnedTasks.forEach((group, index) => {
        entries.push({
          kind: 'group',
          key: `pt:${group.id}`,
          group,
          depth: 0,
          pinSep: false
        })
      })
    }
  }
  if (tasks.length) {
    entries.push({ kind: 'section', key: 'sec:tasks', sectionKey: 'tasks', label: '任务', collapsed: Boolean(collapsed.tasks) })
    if (!collapsed.tasks) {
      tasks.forEach((group, index) => {
        entries.push({
          kind: 'group',
          key: `g:${group.id}`,
          group,
          depth: 0,
          pinSep: index > 0 && !group.is_pinned && Boolean(tasks[index - 1].is_pinned)
        })
      })
    }
  }
  if (folders.length) {
    entries.push({ kind: 'section', key: 'sec:projects', sectionKey: 'projects', label: '项目', collapsed: Boolean(collapsed.projects) })
    if (!collapsed.projects) {
      for (const folder of folders) {
        const fKey = `folder:${folder.cwd}`
        entries.push({ kind: 'folder', key: fKey, sectionKey: fKey, label: folder.name, cwd: folder.cwd, collapsed: Boolean(collapsed.folders?.[folder.cwd]) })
        if (!collapsed.folders?.[folder.cwd]) {
          folder.items.forEach((group, index) => {
            entries.push({
              kind: 'group',
              key: `g:${group.id}`,
              group,
              depth: 1,
              pinSep: index > 0 && !group.is_pinned && Boolean(folder.items[index - 1].is_pinned)
            })
          })
        }
      }
    }
  }
  return entries
})
const hubNavVisible = computed(() => !props.globalMode || props.hubTab === 'chat')
const hubLanding = computed(() => props.globalMode && props.hubTab === 'chat' && draftMode.value && !draftSessionOwned.value)
const BONG_AI_TITLE_VARIANTS = ['03', '04', '06', '09', '3A', '3C']
const bongTitleVariant = ref('')
function pickBongTitleVariant() {
  const pool = BONG_AI_TITLE_VARIANTS.filter(id => id !== bongTitleVariant.value)
  bongTitleVariant.value = pool[Math.floor(Math.random() * pool.length)] || BONG_AI_TITLE_VARIANTS[0]
}
watch(hubLanding, visible => { if (visible) pickBongTitleVariant() }, { immediate: true })
function selectHubTab(id) {
  closeSessionMenu(false)
  closeHubFolderMenu()
  if (commentEditor.visible) cancelComment()
  emit('update:hubTab', id)
}

function openHubFolderMenu(entry, event) {
  const cwd = String(entry?.cwd || '')
  if (!cwd) return
  event?.preventDefault?.()
  event?.stopPropagation?.()
  hubFolderMenu.cwd = cwd
  hubFolderMenu.label = entry.label
  hubFolderMenu.pinned = hubPinnedFolders.value.has(cwd)
  const itemsCount = 4
  hubFolderMenu.x = Math.max(8, Math.min(event?.clientX || 0, window.innerWidth - 216))
  hubFolderMenu.y = Math.max(8, Math.min(event?.clientY || 0, window.innerHeight - itemsCount * 34 - 20))
  hubFolderMenu.open = true
}
function closeHubFolderMenu() {
  hubFolderMenu.open = false
}
function onHubFolderMenuOutside(event) {
  if (hubFolderMenu.open && !event?.target?.closest?.('.bp-hub-folder-menu') && !event?.target?.closest?.('.bp-hub-side-folder')) closeHubFolderMenu()
}
function onHubFolderMenuKeydown(event) {
  if (event.key === 'Escape' && hubFolderMenu.open) closeHubFolderMenu()
}
onMounted(() => {
  document.addEventListener('pointerdown', onHubFolderMenuOutside)
  window.addEventListener('keydown', onHubFolderMenuKeydown)
})
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onHubFolderMenuOutside)
  window.removeEventListener('keydown', onHubFolderMenuKeydown)
})

async function hubFolderMenuAction(action) {
  const cwd = hubFolderMenu.cwd
  if (!cwd) return
  closeHubFolderMenu()
  if (action === 'pin') {
    const next = new Set(hubPinnedFolders.value)
    if (next.has(cwd)) next.delete(cwd)
    else next.add(cwd)
    hubPinnedFolders.value = next
    try { localStorage.setItem('bong:hub-pinned-folders', JSON.stringify([...next])) } catch { /* ignore */ }
    return
  }
  if (action === 'open') {
    api.openLocalPath?.(cwd)
    return
  }
  if (action === 'rename') {
    hubFolderRename.cwd = cwd
    hubFolderRename.value = String(hubFolderAliases.value[cwd] || '').trim() || (hubProjectGroups.value.folders.find(f => f.cwd === cwd)?.name || '')
    hubFolderRename.busy = false
    hubFolderRename.open = true
    await nextTick()
    hubFolderRenameInput.value?.focus()
    hubFolderRenameInput.value?.select()
    return
  }
  if (action === 'archive') {
    const folder = hubProjectGroups.value.folders.find(f => f.cwd === cwd)
    const items = folder?.items || []
    const targetArchived = statusFilter.value !== 'done'
    await updateSessionsState(items, { is_archived: targetArchived })
    if (props.globalMode && !selectedId.value) beginDraft().catch(() => {})
  }
}

function closeHubFolderRename() {
  if (hubFolderRename.busy) return
  hubFolderRename.open = false
}
function confirmHubFolderRename() {
  if (hubFolderRename.busy) return
  const cwd = hubFolderRename.cwd
  const val = String(hubFolderRename.value || '').trim()
  const next = { ...hubFolderAliases.value }
  if (val) next[cwd] = val
  else delete next[cwd]
  hubFolderAliases.value = next
  try { localStorage.setItem('bong:hub-folder-aliases', JSON.stringify(next)) } catch { /* ignore */ }
  hubFolderRename.open = false
}
const flattenedSessions = computed(() => {
  return sidebarEntries.value.filter(entry => entry.kind === 'group').flatMap(entry => [
    entry.group,
    ...(expandedParents.value[entry.group.id] ? entry.group.children : [])
  ])
})

function formatTime(value) {
  if (!value) return ''
  const date = new Date(Number(value))
  if (Number.isNaN(date.getTime())) return ''
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}
function formatRelative(value) {
  if (!value) return '—'
  const time = Number(value)
  const difference = Math.max(0, Date.now() - time)
  if (difference < 60000) return '刚刚'
  if (difference < 3600000) return `${Math.floor(difference / 60000)}m`
  if (difference < 86400000) return `${Math.floor(difference / 3600000)}h`
  if (difference < 2592000000) return `${Math.floor(difference / 86400000)}d`
  const date = new Date(time)
  return Number.isNaN(date.getTime()) ? '—' : `${date.getMonth() + 1}/${date.getDate()}`
}
function formatDuration(value) {
  const milliseconds = Number(value) || 0
  if (milliseconds <= 0) return ''
  const seconds = Math.max(1, Math.round(milliseconds / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m${seconds % 60 ? `${seconds % 60}s` : ''}`
  return `${Math.floor(minutes / 60)}h${minutes % 60 ? `${minutes % 60}m` : ''}`
}
function parentTitle(id) {
  return sessions.value.find(item => item.id === id)?.title || ''
}
function toggleChildren(id) {
  expandedParents.value = { ...expandedParents.value, [id]: !expandedParents.value[id] }
}
function firstSession() {
  return groupedSessions.value.find(item => item.agent_kind !== 'sub') || groupedSessions.value[0] || null
}
function visibleSessionIds() {
  return new Set(groupedSessions.value.flatMap(item => [item.id, ...item.children.map(child => child.id)]))
}
function userFileAttachments(message) {
  const attachments = Array.isArray(message?.metadata?.attachments) ? message.metadata.attachments : []
  return attachments.filter(attachment => String(attachment?.kind || 'file') !== 'image')
}
function userPluginBadge(message) {
  const p = message?.metadata?.plugin || message?.plugin
  if (!p || typeof p !== 'object') return null
  const label = String(p.label || p.packageName || '').trim()
  return label ? { label, packageName: String(p.packageName || ''), ...(p.icon ? { icon: String(p.icon) } : {}) } : null
}
function userSkills(message) {
  const skills = Array.isArray(message?.metadata?.skills) ? message.metadata.skills : []
  return skills.map(skill => {
    const name = String(typeof skill === 'string' ? skill : skill?.name || skill?.id || '').trim()
    return name ? { id: String(skill?.id || name), name } : null
  }).filter(Boolean)
}
const userSegmentCache = new Map()
function userMessageParts(message) {
  const content = String(message?.content || '')
  const skills = userSkills(message)
  const pluginBadge = userPluginBadge(message)
  const pluginMetaList = [
    ...(Array.isArray(message?.metadata?.plugins) ? message.metadata.plugins : []),
    ...(pluginBadge ? [pluginBadge] : [])
  ].filter(Boolean)
  const key = `${content}\u0000${skills.map(skill => skill.name).join('\u0001')}\u0000${pluginBadge ? `${pluginBadge.packageName}:${pluginBadge.label}:${pluginBadge.icon || ''}` : ''}\u0000${pluginMetaList.map(p => `${p.packageName || ''}:${p.label || ''}:${p.icon || ''}`).join('\u0002')}`
  const cached = userSegmentCache.get(key)
  if (cached) return cached
  let base = []
  if (content) base = content.includes('评论') ? parseCommentSegments(content) : [{ type: 'text', text: content }]
  const resolveInlinePlugin = label => {
    const needle = String(label || '').toLowerCase()
    const hit = pluginMetaList.find(p => String(p.label || '').toLowerCase() === needle || String(p.packageName || '').toLowerCase() === needle)
    if (hit) {
      const hitLabel = String(hit.label || label).trim()
      return { label: hitLabel, packageName: String(hit.packageName || hitLabel), ...(hit.icon ? { icon: String(hit.icon) } : {}) }
    }
    return { label: String(label || '').trim(), packageName: String(label || '').trim() }
  }
  const segments = []
  const matched = new Set()
  let hasInlinePlugin = false
  for (const segment of base) {
    if (segment.type !== 'text') { segments.push(segment); continue }
    const skillPieces = skills.length ? splitSkillTokens(segment.text, skills).segments : [{ type: 'text', text: segment.text }]
    for (const piece of skillPieces) {
      if (piece.type !== 'text') {
        matched.add(piece.skill.name.toLowerCase())
        segments.push(piece)
        continue
      }
      for (const p of splitPluginMarkers(piece.text, resolveInlinePlugin)) {
        if (p.type === 'plugin') hasInlinePlugin = true
        segments.push(p)
      }
    }
  }
  if (!hasInlinePlugin && pluginBadge) segments.unshift({ type: 'plugin', plugin: pluginBadge }, { type: 'text', text: ' ' })
  const parts = { segments, trailingSkills: skills.filter(skill => !matched.has(skill.name.toLowerCase()) && !(pluginBadge && (skill.name === pluginBadge.packageName || skill.name === pluginBadge.label))) }
  if (userSegmentCache.size > 400) userSegmentCache.clear()
  userSegmentCache.set(key, parts)
  return parts
}
function userMessageSegments(message) {
  return userMessageParts(message).segments
}
function userTrailingSkills(message) {
  return userMessageParts(message).trailingSkills
}
function toggleUser(seq) {
  expandedUsers.value = { ...expandedUsers.value, [seq]: !expandedUsers.value[seq] }
}
function isLongUser(message) {
  const content = String(message?.content || '')
  if (content.includes('评论')) {
    const segments = userMessageSegments(message)
    if (segments.some(segment => segment.type === 'comment')) {
      return segments.reduce((sum, segment) => sum + (segment.type === 'comment' ? segment.comment.length + 40 : segment.text?.length || 0), 0) > 360
    }
  }
  const plain = stripPluginMarkers(content)
  return plain.length > 360 || plain.split('\n').length > 7
}
function imageKey(message, index) {
  return `${message.seq}:${index}`
}
function markImageBroken(message, index) {
  brokenImages.value = { ...brokenImages.value, [imageKey(message, index)]: true }
}
function fileUrlPath(src) {
  try {
    const url = new URL(String(src || ''))
    return url.protocol === 'file:' ? decodeURIComponent(url.pathname) : ''
  } catch { return '' }
}
function openImagePreview(image) {
  if (!image?.src) return
  imageMenu.value.visible = false
  imagePreview.value = image
}
function closeImagePreview() {
  imagePreview.value = null
}
function openImageMenu(event, image) {
  if (!image?.src) return
  imageMenu.value = {
    visible: true,
    x: Math.max(8, Math.min(event.clientX, window.innerWidth - 232)),
    y: Math.max(8, Math.min(event.clientY, window.innerHeight - 112)),
    image
  }
  event.preventDefault()
}
function closeImageMenu() {
  imageMenu.value.visible = false
}
function imageNotice(text) {
  notice.value = text
  clearTimeout(imageNoticeTimer)
  imageNoticeTimer = setTimeout(() => { if (notice.value === text) notice.value = '' }, 1200)
}
async function copyImage(image) {
  const src = image?.src || ''
  const filePath = fileUrlPath(src)
  closeImageMenu()
  try {
    if (filePath) await api.kimi.copyImageFile(filePath)
    else {
      const blob = await fetch(src).then(response => response.blob())
      await navigator.clipboard.write([new ClipboardItem({ [blob.type || 'image/png']: blob })])
    }
    imageNotice('图片已复制')
  } catch (failure) {
    notice.value = errorMessage(failure)
  }
}
async function saveImage(image) {
  const src = image?.src || ''
  const filePath = fileUrlPath(src)
  closeImageMenu()
  try {
    if (filePath) {
      const result = await api.kimi.saveImageFile(filePath, image.name || 'image')
      if (result?.canceled) return
      imageNotice('图片已保存')
      return
    }
    const link = document.createElement('a')
    link.href = src
    link.download = image.name || 'image'
    link.click()
  } catch (failure) {
    notice.value = errorMessage(failure)
  }
}
function skillName(message) {
  return message.metadata?.display?.skill_name || message.content || 'Skill'
}
function toolTitle(message) {
  if (message.role === 'tool_result') return '工具输出'
  const name = message.tool_name || '工具'
  return {
    Bash: '运行',
    exec: '运行',
    exec_command: '运行',
    shell: '运行',
    Read: '读取',
    read_file: '读取',
    view_image: '查看',
    Edit: '编辑',
    Write: '写入',
    MultiEdit: '批量编辑',
    apply_patch: '修改',
    patch: '修改',
    Grep: '搜索',
    Glob: '查找',
    web_search: '搜索',
    update_plan: '待办',
    Agent: '代理',
    spawn_agent: '子代理',
    TodoList: '当前进度'
  }[name] || name
}
function toolSubtitle(message) {
  const display = message.metadata?.display || {}
  if (display.command) return String(display.command)
  if (display.path) return String(display.path)
  const todos = todoItemsOf(message)
  if (todos.length) {
    const done = todos.filter(item => ['done', 'completed'].includes(String(item.status || ''))).length
    return `${todos.length} 项 · ${done} 完成`
  }
  let args = {}
  try { args = JSON.parse(message.content || '{}') } catch { args = {} }
  const known = String(args.command || args.file_path || args.filePath || args.path || args.pattern || args.query || args.url || args.name || args.description || '').trim()
  if (known) return known
  const firstLine = String(message.content || '').split('\n').map(line => line.trim()).find(line => line && line !== '{' && line !== '}') || ''
  return firstLine.length > 96 ? `${firstLine.slice(0, 96)}…` : firstLine
}
function todoItemsOf(message) {
  const display = message?.metadata?.display
  if (display && display.kind === 'todo_list' && Array.isArray(display.items)) return display.items
  let args = {}
  try { args = JSON.parse(message?.content || '{}') } catch { args = {} }
  for (const key of ['todos', 'items', 'plan']) {
    if (Array.isArray(args[key]) && args[key].length && typeof args[key][0] === 'object') return args[key]
  }
  return []
}

function toolResult(message) {
  if (message.role === 'tool_result') return message.content
  return message.metadata?.result || ''
}
function toolIcon(message) {
  const name = String(message.tool_name || '')
  if (['Bash', 'exec', 'exec_command', 'shell', 'local_shell'].includes(name)) return 'bash'
  if (['Read', 'read_file', 'view_image'].includes(name)) return 'read'
  if (['Edit', 'Write', 'MultiEdit', 'apply_patch', 'patch'].includes(name)) return 'edit'
  if (['Grep', 'Glob', 'web_search', 'search'].includes(name)) return 'search'
  if (['update_plan', 'update_todo', 'TodoWrite'].includes(name)) return 'todo'
  if (['Agent', 'spawn_agent', 'agent'].includes(name)) return 'agent'
  return 'tool'
}
function groupDuration(item) {
  const items = item?.items || []
  const total = items.reduce((sum, entry) => sum + (Number(entry.metadata?.durationMs) || 0), 0)
  if (total > 0) return formatDuration(total)
  const times = items.map(entry => Number(entry.created_at || entry.metadata?.createdAt)).filter(Boolean)
  if (times.length > 1) return formatDuration(Math.max(...times) - Math.min(...times))
  return ''
}
function activityRunning(item) {
  return (item?.items || []).some(tool => tool.metadata?.status === 'running')
}
function activityIcon(summary) {
  const text = String(summary || '')
  if (text.includes('命令')) return 'bash'
  if (text.includes('编辑') || text.includes('写入')) return 'edit'
  if (text.includes('读取')) return 'read'
  if (text.includes('搜索')) return 'search'
  if (text.includes('代理')) return 'agent'
  return 'tool'
}
function messageTime(message) {
  return formatTime(message.created_at || message.metadata?.startedAt)
}
function compactSummary(message) {
  const before = Number(message.metadata?.tokensBefore) || 0
  const after = Number(message.metadata?.tokensAfter) || 0
  if (!after) return ''
  const format = value => value >= 1000 ? `${(value / 1000).toFixed(1).replace(/\.0$/, '')}k` : String(value)
  if (message.metadata?.tokensAfterReal) {
    return before ? `${format(before)} → ${format(after)} tokens · -${format(Math.max(0, before - after))}` : `压缩后 ${format(after)} tokens`
  }
  return before ? `压缩前 ${format(before)} · 摘要 ${format(after)} tokens` : `摘要 ${format(after)} tokens`
}
function onThreadScroll() {
  if (threadMenu.value.visible) closeThreadMenu()
  hideSelectionBubble()
  cancelComment()
  if (!thread.value) return
  const top = thread.value.scrollTop
  const scrollingUp = prevThreadScrollTop !== null && top < prevThreadScrollTop - 2
  prevThreadScrollTop = top
  const remaining = thread.value.scrollHeight - top - thread.value.clientHeight
  const atBottom = remaining <= 24
  const scrollable = thread.value.scrollHeight > thread.value.clientHeight + 2
  showLatest.value = !suppressLatest && scrollable && !atBottom
  threadScrolled.value = top > 6
  if (!suppressLatest) stickBottom = atBottom
  if (selectedId.value) scrollPositions.set(selectedId.value, { top, atBottom })
  if (scrollingUp && top <= 90 && hiddenMessageCount.value > 0 && !earlierLoading.value) loadEarlierMessages()
  if (jumpFrame) cancelAnimationFrame(jumpFrame)
  jumpFrame = requestAnimationFrame(updateActiveJump)
}

function canScrollBy(element, deltaY) {
  if (!element) return false
  const max = element.scrollHeight - element.clientHeight
  if (max <= 1) return false
  return deltaY > 0 ? element.scrollTop < max - 1 : element.scrollTop > 0
}

function onThreadWheel(event) {
  if (!event.deltaY || event.ctrlKey) return
  jumpScrollLockUntil = 0
  cancelRestoreThreadPosition()
  const root = thread.value
  if (!root) return
  let node = event.target instanceof Element ? event.target : null
  while (node && node !== root) {
    if (node.scrollHeight > node.clientHeight + 1) {
      const overflowY = window.getComputedStyle(node).overflowY
      if (/(auto|scroll|overlay)/.test(overflowY) && canScrollBy(node, event.deltaY)) return
    }
    node = node.parentElement
  }
  if (!canScrollBy(root, event.deltaY)) event.preventDefault()
}

function updateActiveJump() {
  const element = thread.value
  const marks = jumpMarks.value
  if (!element || !marks.length) return
  if (Date.now() < jumpScrollLockUntil) return
  const zoom = Number(chatZoom.value) || 1
  const top = element.getBoundingClientRect().top
  let current = marks[0].seq
  for (const mark of marks) {
    const target = element.querySelector(`[data-jump-seq="${mark.seq}"]`)
    if (!target) continue
    if ((target.getBoundingClientRect().top - top) / zoom <= 80) current = mark.seq
    else break
  }
  activeJumpSeq.value = current
}

function prefersReducedMotion() {
  return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
}

let jumpScrollLockUntil = 0
function jumpToSeq(seq) {
  const element = thread.value
  if (!element) return
  const target = element.querySelector(`[data-jump-seq="${seq}"]`)
  if (!target) return
  const zoom = Number(chatZoom.value) || 1
  const visualOffset = target.getBoundingClientRect().top - element.getBoundingClientRect().top
  const top = visualOffset / zoom + element.scrollTop - 16
  activeJumpSeq.value = seq
  jumpScrollLockUntil = Date.now() + (prefersReducedMotion() ? 0 : 700)
  element.scrollTo({ top: Math.max(0, top), behavior: prefersReducedMotion() ? 'auto' : 'smooth' })
  if (prefersReducedMotion()) updateActiveJump()
}

const earlierLoading = ref(false)
async function loadEarlierMessages() {
  const element = thread.value
  const before = element ? element.scrollHeight : 0
  const session = selected.value
  if (windowed.value.hiddenCount === 0 && session?.messages?.length && selectedHiddenEarlier.value > 0 && !earlierLoading.value) {
    earlierLoading.value = true
    try {
      const firstSeq = Number(session.messages[0]?.seq)
      const result = await api.getChatBefore(props.projectId, session.id, firstSeq, 800)
      if (selected.value && selected.value.id === session.id) {
        const existing = Array.isArray(selected.value.messages) ? selected.value.messages : []
        const known = new Set(existing.map(message => message.seq))
        const older = (result?.messages || []).filter(message => !known.has(message.seq))
        if (older.length) selected.value = { ...selected.value, messages: [...older, ...existing] }
        selectedHiddenEarlier.value = Number(result?.hidden_earlier) || 0
      }
    } catch (failure) {
      notice.value = errorMessage(failure)
    } finally {
      earlierLoading.value = false
    }
  }
  messageWindow.value += MESSAGE_WINDOW
  if (selectedId.value) expandedBudgets.set(selectedId.value, messageWindow.value)
  await nextTick()
  if (element) {
    const delta = element.scrollHeight - before
    if (delta) {
      element.scrollTop += delta
      prevThreadScrollTop = element.scrollTop
    }
  }
}

function playTranscriptSwitch(from = 'right') {
  threadSwitchFrom.value = from
  transcriptSwitch.value = false
  requestAnimationFrame(() => {
    transcriptSwitch.value = true
    clearTimeout(switchTimer)
    switchTimer = setTimeout(() => { transcriptSwitch.value = false }, 340)
  })
}

watch(() => transcript.value.length, () => nextTick(updateActiveJump))
function keepThreadPinned() {
  const element = thread.value
  if (!element || !stickBottom || suppressLatest) return
  const target = element.scrollHeight - element.clientHeight
  if (target > 0 && target - element.scrollTop > 1) {
    element.scrollTop = target
    showLatest.value = false
  }
}
function applyThreadPosition(id, options = {}) {
  const element = thread.value
  if (!element || !id || id !== selectedId.value) return
  prevThreadScrollTop = null
  const saved = !options.bottom && viewedSessions.has(id) ? scrollPositions.get(id) : null
  if (saved && !saved.atBottom) {
    stickBottom = false
    element.scrollTop = Math.min(saved.top, Math.max(0, element.scrollHeight - element.clientHeight))
    prevThreadScrollTop = element.scrollTop
    onThreadScroll()
    return
  }
  stickBottom = true
  scrollToBottom(false)
}
function cancelRestoreThreadPosition() {
  restoreSerial += 1
}
function restoreThreadPosition(id, options = {}) {
  if (!id) return
  const serial = ++restoreSerial
  const bottom = Boolean(options.bottom)
  const apply = () => {
    if (serial === restoreSerial) applyThreadPosition(id, { bottom })
  }
  nextTick(() => {
    apply()
    viewedSessions.add(id)
    requestAnimationFrame(apply)
    window.setTimeout(apply, 90)
    window.setTimeout(apply, 280)
  })
}
function scrollToBottom(smooth = false) {
  const element = thread.value
  if (!element) return
  prevThreadScrollTop = null
  stickBottom = true
  const target = element.scrollHeight
  const distance = Math.abs(target - element.scrollTop)
  const useSmooth = smooth && !prefersReducedMotion() && distance < element.clientHeight * 2
  if (useSmooth) {
    suppressLatest = true
    const end = () => {
      suppressLatest = false
      element.removeEventListener('scrollend', end)
      onThreadScroll()
    }
    element.addEventListener('scrollend', end, { once: true })
    setTimeout(() => {
      if (!suppressLatest) return
      suppressLatest = false
      element.removeEventListener('scrollend', end)
      onThreadScroll()
    }, 1200)
  }
  element.scrollTo({ top: target, behavior: useSmooth ? 'smooth' : 'auto' })
  showLatest.value = false
}
async function copyText(text, key) {
  try {
    await navigator.clipboard.writeText(String(text || ''))
    copiedKey.value = key
    clearTimeout(copyTimer)
  clearTimeout(imageNoticeTimer)
    copyTimer = setTimeout(() => { copiedKey.value = '' }, 1400)
  } catch (failure) {
    notice.value = errorMessage(failure)
  }
}
function transcriptMarkdown(title, items) {
  const lines = [`# ${title || '对话'}`]
  for (const item of items) {
    if (item.type === 'user' && item.message?.content) lines.push(`\n## 我\n\n${item.message.content}`)
    else if (item.type === 'assistant' && item.message?.content) lines.push(`\n## ${kernelLabel.value}\n\n${item.message.content}`)
    else if (item.type === 'activity' && item.summary) lines.push(`\n> ${item.summary}`)
  }
  return lines.join('\n')
}

function turnItemsMarkdown(items) {
  const lines = []
  for (const item of items) {
    if (item.type === 'user' && item.message?.content) lines.push(`## 我\n\n${item.message.content}`)
    else if (item.type === 'assistant' && item.message?.content) lines.push(`## ${kernelLabel.value}\n\n${item.message.content}`)
    else if (item.type === 'activity' && item.summary) lines.push(`> ${item.summary}`)
  }
  return lines.join('\n\n')
}
// 每个回合（用户提问 + 助手回复）在最后一条助手消息下方挂一组紧凑操作：复制该段 / 从此分支。
const turnActions = computed(() => {
  const map = new Map()
  const groups = []
  let current = null
  for (const item of transcript.value) {
    if (item.type === 'user') {
      current = { turnId: String(item.message?.metadata?.turnId || ''), items: [], lastAssistantKey: '', lastAssistantIndex: -1 }
      groups.push(current)
    }
    if (!current) continue
    current.items.push(item)
    if (item.type === 'assistant' && item.key !== streamingKey.value) {
      current.lastAssistantKey = item.key
    }
  }
  const lastTurn = [...groups].reverse().find(group => group.lastAssistantKey)
  groups.forEach((group, index) => {
    // 最新一轮的复制/分支由底部操作栏负责，这里不再重复显示
    if (!group.lastAssistantKey || group === lastTurn) return
    const next = groups.slice(index + 1).find(entry => entry.turnId)
    const nextTurnId = next?.turnId || ''
    map.set(group.lastAssistantKey, {
      turnId: group.turnId,
      before: nextTurnId,
      canBranch: Boolean(nextTurnId),
      items: group.items,
      copyKey: `turn:${group.turnId || group.lastAssistantKey}`
    })
  })
  return map
})
async function copyTurnConversation(entry) {
  if (!entry) return
  const markdown = turnItemsMarkdown(entry.items)
  if (!markdown.trim()) return
  await copyText(markdown, entry.copyKey)
  if (copiedKey.value === entry.copyKey) showToast('该段对话已复制')
}
function conversationMarkdown() {
  return transcriptMarkdown(selected.value?.title, transcript.value)
}
async function copyConversation() {
  closeThreadMenu()
  const markdown = conversationMarkdown()
  if (!markdown.trim()) return
  await copyText(markdown, 'conversation')
  if (copiedKey.value === 'conversation') showToast('整段对话已复制')
}
const lastReplyText = computed(() => lastAssistantContent(transcript.value))
async function copyLastMessage() {
  const text = lastReplyText.value
  if (!text) return
  await copyText(text, 'last-message')
  if (copiedKey.value === 'last-message') showToast('最后一条消息已复制')
}
function openFileMenu(event, value) {
  const target = String(value || '')
  if (!target) return
  const width = 232
  const height = 128
  fileMenu.value = {
    visible: true,
    x: Math.max(8, Math.min(event.clientX, window.innerWidth - width - 8)),
    y: Math.max(8, Math.min(event.clientY, window.innerHeight - height - 8)),
    path: target
  }
  event.preventDefault()
  event.stopPropagation()
}
function closeFileMenu() { fileMenu.value = { visible: false, x: 0, y: 0, path: '' } }
async function resolveFileTarget(value) {
  const base = selected.value?.cwd || kimi.draft.cwd || ''
  try {
    const file = await api.resolveAssetPath(props.projectId, value, base)
    if (file?.absolute) return file.absolute
  } catch { /* 不在已关联目录里，按 cwd 拼绝对路径 */ }
  if (/^file:\/\//i.test(value)) {
    try { return decodeURIComponent(new URL(value).pathname) } catch { /* 交给下面的兜底 */ }
  }
  if (String(value).startsWith('/')) return String(value)
  return base ? `${base.replace(/\/+$/, '')}/${value}` : String(value)
}
async function copyFilePath() {
  const value = fileMenu.value.path
  closeFileMenu()
  try {
    const target = await resolveFileTarget(value)
    await navigator.clipboard.writeText(target)
    showToast(`路径已复制：${target}`)
  } catch (failure) { notice.value = errorMessage(failure) }
}
async function revealFilePath() {
  const value = fileMenu.value.path
  closeFileMenu()
  try {
    await api.revealPath(await resolveFileTarget(value))
  } catch (failure) { notice.value = errorMessage(failure) }
}
function addFileToChat() {
  const value = fileMenu.value.path
  closeFileMenu()
  if (value) composerRef.value?.appendMention(value)
}
function scopedFileProjectId() {
  return props.globalMode ? (Number(selected.value?.project_id) || 0) : props.projectId
}
async function openDeliveredFile(href) {
  if (props.globalMode) {
    try {
      const file = selected.value ? await api.resolveChatFile(0, selected.value.id, href) : null
      const fallback = file ? '' : await resolveFileTarget(href)
      const localRef = toHubLocalRef(file, fallback)
      if (!localRef) throw new Error('找不到该文件')
      await openHubLocalFile(localRef)
    } catch (failure) {
      notice.value = errorMessage(failure)
    }
    return
  }
  if (!selected.value) return
  try {
    const pid = scopedFileProjectId()
    const file = await api.resolveChatFile(props.projectId, selected.value.id, href)
    if (pid <= 0 || file?.type === 'local') {
      const localPath = file?.absolute || file?.path || String(href || '')
      if (api.hub?.openPath && localPath) { await api.hub.openPath(localPath); return }
    }
    if (await openInLatex(router, pid, file)) return
    const result = await workbench.open(pid, file)
    if (result === 'limit') { notice.value = '工作台最多同时打开 24 个标签，请先关闭一个'; return }
    if (result === 'ok' || result === 'existing') router.push({ name: 'Project', params: { id: pid, section: 'workbench' } })
  } catch (failure) {
    notice.value = errorMessage(failure)
  }
}
async function openFileChange(path) {
  if (!path) return
  if (props.globalMode) {
    try {
      let localRef = null
      if (selected.value) {
        try { localRef = toHubLocalRef(await api.resolveChatFile(0, selected.value.id, path)) } catch { localRef = null }
      }
      if (!localRef) {
        const base = selected.value?.cwd || kimi.draft.cwd || ''
        const abs = String(path).startsWith('/') ? String(path) : (base ? `${base.replace(/\/+$/, '')}/${path}` : '')
        if (abs) localRef = { type: 'local', path: abs }
      }
      if (!localRef) throw new Error('找不到该文件')
      await openHubLocalFile(localRef)
    } catch (failure) { notice.value = errorMessage(failure) }
    return
  }
  let file = null
  const pid = scopedFileProjectId()
  try {
    const base = selected.value?.cwd || kimi.draft.cwd || ''
    file = await api.resolveAssetPath(pid, path, base)
  } catch {
    try { await api.openPath(path) } catch (failure) { notice.value = errorMessage(failure) }
    return
  }
  if (pid <= 0 || file?.type === 'local') {
    const localPath = file?.absolute || file?.path || path
    if (api.hub?.openPath) { await api.hub.openPath(localPath).catch(() => {}); return }
  }
  if (await openInLatex(router, pid, file)) return
  try {
    const result = await workbench.open(pid, file)
    if (result === 'limit') { notice.value = '工作台最多同时打开 24 个标签，请先关闭一个'; return }
    if (result === 'ok' || result === 'existing') router.push({ name: 'Project', params: { id: pid, section: 'workbench' } })
  } catch (failure) {
    notice.value = errorMessage(failure)
  }
}
async function openFileInSplitWorkbench() {
  const value = fileMenu.value.path || ''
  closeFileMenu()
  if (!value) return
  if (props.globalMode) {
    await openDeliveredFile(value)
    return
  }
  try {
    const base = selected.value?.cwd || kimi.draft.cwd || ''
    let file = null
    try { file = await api.resolveAssetPath(props.projectId, value, base) } catch { file = null }
    if (!file && selected.value) file = await api.resolveChatFile(props.projectId, selected.value.id, value)
    if (!file?.type) throw new Error('无法定位这个文件')
    const result = parallelView?.openInCloneWorkbench
      ? await parallelView.openInCloneWorkbench(file)
      : await workbench.open(props.projectId, file, 'clone')
    if (result === 'limit') { notice.value = '工作台最多同时打开 24 个标签，请先关闭一个'; return }
    if (result === 'invalid') { notice.value = '这个文件不能在工作台打开'; return }
    showToast(`已在分身工作台打开 ${file.name || value.split('/').pop() || ''}`)
  } catch (failure) {
    notice.value = errorMessage(failure)
  }
}
async function continueAfterError() {
  if (continueBusy.value) return
  if (!selectedApiId.value) {
    notice.value = `先打开一条 ${kernelLabel.value} 对话`
    return
  }
  if (!kimi.status?.authenticated) {
    notice.value = `${kernelLabel.value} 未连接`
    return
  }
  continueBusy.value = true
  const last = transcript.value[transcript.value.length - 1]
  const dismissedKey = last?.type === 'error' ? errorKeyOf(last) : ''
  if (dismissedKey) dismissedErrors[dismissedKey] = true
  dismissedNotice.value = true
  try {
    await kimi.continueTurn(selectedApiId.value)
  } catch (failure) {
    if (dismissedKey) delete dismissedErrors[dismissedKey]
    dismissedNotice.value = false
    notice.value = errorMessage(failure)
  } finally {
    continueBusy.value = false
  }
}
async function openWebPage(href, key = '') {
  try {
    if (props.globalMode) {
      openHubWorkbenchPanel()
      const result = await workbench.openWeb(0, href, key)
      if (result === 'limit') { notice.value = '工作台最多同时打开 24 个标签，请先关闭一个'; return }
      if (result === 'invalid') { notice.value = '这个网址不能在工作台打开'; return }
      return
    }
    const pid = scopedFileProjectId()
    if (props.globalMode && pid <= 0 && api.hub?.openExternal) {
      await api.hub.openExternal(href)
      return
    }
    const result = await workbench.openWeb(pid, href, key)
    if (result === 'limit') { notice.value = '工作台最多同时打开 24 个标签，请先关闭一个'; return }
    if (result === 'invalid') { notice.value = '这个网址不能在工作台打开'; return }
    router.push({ name: 'Project', params: { id: pid, section: 'workbench' } })
  } catch (failure) {
    notice.value = errorMessage(failure)
  }
}
function anchorFilePath(anchor) {
  const attr = anchor.getAttribute('data-chat-file') || ''
  if (attr) {
    try { return decodeURIComponent(attr) } catch { return attr }
  }
  const href = (anchor.getAttribute('href') || '').trim()
  if (!href || href.startsWith('#')) return ''
  if (/^(?:https?:|mailto:|tel:|javascript:)/i.test(href)) return ''
  if (/^file:\/\//i.test(href)) return href
  if (/^(~\/|\/|[A-Za-z]:[\\/])/.test(href)) return href
  return href
}

function handleChatDragStart(event) {
  const anchor = event.target?.closest?.('a[href], [data-chat-file]')
  if (!anchor || !anchor.closest?.('.bp-chat-markdown, .bp-kimi-side-markdown')) return
  const path = anchorFilePath(anchor)
  if (!path) return
  try {
    event.dataTransfer.effectAllowed = 'copy'
    event.dataTransfer.setData('application/x-bong-workbench-file', JSON.stringify({
      type: 'chat-file',
      path,
      sessionId: selected.value?.id || '',
      base: selected.value?.cwd || kimi.draft.cwd || ''
    }))
    event.dataTransfer.setData('text/plain', path)
  } catch { /* 拖拽不可用时忽略 */ }
}

function handleThreadClick(event) {
  const target = event.target
  const fileLink = target?.closest?.('[data-chat-file]')
  if (fileLink && thread.value?.contains(fileLink)) {
    event.preventDefault()
    openDeliveredFile(decodeURIComponent(fileLink.getAttribute('data-chat-file') || ''))
    return
  }
  const image = target?.closest?.('img')
  if (image && thread.value?.contains(image)) {
    event.preventDefault()
    openImagePreview({ src: image.currentSrc || image.src, name: image.alt || '图片' })
    return
  }
  const codeButton = target?.closest?.('[data-copy-code]')
  if (codeButton && thread.value?.contains(codeButton)) {
    const code = codeButton.closest('.bp-chat-code')?.querySelector('code')?.textContent || ''
    copyText(code, 'code')
    return
  }
  const anchor = target?.closest?.('a[href]')
  if (!anchor || !thread.value?.contains(anchor)) return
  const href = anchor.getAttribute('href') || ''
  if (!href || href.startsWith('#')) return
  event.preventDefault()
  if (/^https?:/i.test(href)) openWebPage(href)
  else if (/^mailto:/i.test(href)) api.openExternalUrl(href).catch(failure => { notice.value = errorMessage(failure) })
  else openDeliveredFile(href)
}

function placeSelectionBubble() {
  const el = selectionBubbleEl.value
  if (!el) return
  el.style.left = `${selectionBubblePos.x}px`
  el.style.top = `${selectionBubblePos.y}px`
}
function hideSelectionBubble() {
  selectionBubbleText = ''
  selectionBubbleRange = null
  selectionBubbleRect = null
  if (selectionBubble.value.visible) selectionBubble.value = { visible: false }
}
function onThreadSelectionChange() {
  if (!viewActive.value) return
  if (selectionRaf) return
  selectionRaf = requestAnimationFrame(() => {
    selectionRaf = 0
    const selection = window.getSelection?.()
    if (!selection || selection.isCollapsed || !selection.rangeCount || !thread.value) { hideSelectionBubble(); return }
    if (!thread.value.contains(selection.anchorNode) || !thread.value.contains(selection.focusNode)) { hideSelectionBubble(); return }
    const text = selection.toString().trim()
    if (!text) { hideSelectionBubble(); return }
    const range = selection.getRangeAt(0)
    const rect = range.getBoundingClientRect()
    if (!rect || (!rect.width && !rect.height)) { hideSelectionBubble(); return }
    selectionBubblePos.x = Math.max(90, Math.min(rect.left + rect.width / 2, window.innerWidth - 90))
    selectionBubblePos.y = Math.max(44, rect.top - 8)
    selectionBubbleText = text
    selectionBubbleRange = range.cloneRange()
    selectionBubbleRect = { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height }
    if (!selectionBubble.value.visible) {
      selectionBubble.value = { visible: true }
      nextTick(placeSelectionBubble)
    } else {
      placeSelectionBubble()
    }
  })
}
function useSelectionInComposer(prefix = '', suffix = '') {
  const text = selectionBubbleText
  if (!text) return
  const composer = composerRef.value
  if (!composer?.appendText) { notice.value = '当前对话不可输入'; return }
  const quoted = text.split('\n').map(line => `> ${line}`).join('\n')
  composer.appendText(`${prefix}${quoted}${suffix}`)
  window.getSelection()?.removeAllRanges()
  hideSelectionBubble()
}
function addSelectionToChat() {
  useSelectionInComposer()
}
function commentSelection() {
  const text = selectionBubbleText
  if (!text) return
  const composer = composerRef.value
  if (!composer?.appendComment) { notice.value = '当前对话不可输入'; return }
  const range = selectionBubbleRange
  const rect = selectionBubbleRect
  hideSelectionBubble()
  window.getSelection()?.removeAllRanges()
  if (!rect) return
  commentEditor.value = { visible: true, anchor: { ...rect }, range, quote: text }
}
function submitComment(comment) {
  const current = commentEditor.value
  if (!current.visible) return
  commentEditor.value = { visible: false, anchor: null, range: null, quote: '' }
  const composer = composerRef.value
  if (!composer?.appendComment) { notice.value = '当前对话不可输入'; return }
  composer.appendComment(current.quote, comment)
  window.getSelection()?.removeAllRanges()
}
function cancelComment() {
  if (!commentEditor.value.visible) return
  commentEditor.value = { visible: false, anchor: null, range: null, quote: '' }
}
function onWorkbenchQuote(event) {
  const detail = event?.detail
  if (!detail || !detail.text) return
  if (detail.projectId != null && Number(detail.projectId) !== Number(props.projectId)) return
  if (!viewActive.value) return
  if (detail.paneKey && detail.paneKey === props.paneKey) return
  const composer = composerRef.value
  if (!composer) return
  if (typeof composer.appendQuote === 'function' && detail.rawText != null) {
    composer.appendQuote({ rawText: detail.rawText, formatted: detail.text, source: detail.source })
  } else if (typeof composer.appendText === 'function') {
    composer.appendText(detail.text)
  } else return
  event.preventDefault()
}
async function searchSelection() {
  const query = threadMenu.value.selectionText || selectionMarkdown() || selectionBubbleText
  const text = String(query || '').trim()
  closeThreadMenu()
  if (!text) return
  let url = `https://www.google.com/search?q=${encodeURIComponent(text)}`
  try {
    const settings = await window.electronAPI.browser.settings.get()
    const engine = (settings.engines || []).find(item => item.id === settings.searchEngine)
    if (engine?.url) url = engine.url.replace('%s', encodeURIComponent(text))
  } catch { /* fall back to Google */ }
  await openWebPage(url)
  hideSelectionBubble()
}
function selectionMarkdown() {
  const selection = window.getSelection?.()
  if (!selection || selection.isCollapsed || !selection.rangeCount) return ''
  if (!thread.value?.contains(selection.anchorNode) || !thread.value?.contains(selection.focusNode)) return ''
  try {
    const container = document.createElement('div')
    for (let index = 0; index < selection.rangeCount; index += 1) container.appendChild(selection.getRangeAt(index).cloneContents())
    return htmlToMarkdown(container) || selection.toString()
  } catch {
    return selection.toString()
  }
}

function handleDocumentCopyKey(event) {
  if (!viewActive.value || event.defaultPrevented) return
  if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return
  if (String(event.key).toLowerCase() !== 'c') return
  const markdown = selectionMarkdown()
  if (!markdown) return
  event.preventDefault()
  navigator.clipboard?.writeText(markdown).catch(() => {})
}

function handleThreadCopy(event) {
  if (!viewActive.value || event.defaultPrevented) return
  const selection = window.getSelection?.()
  if (!selection || selection.isCollapsed || !selection.rangeCount) return
  if (!thread.value?.contains(selection.anchorNode) || !thread.value?.contains(selection.focusNode)) return
  try {
    const container = document.createElement('div')
    for (let index = 0; index < selection.rangeCount; index += 1) container.appendChild(selection.getRangeAt(index).cloneContents())
    const markdown = htmlToMarkdown(container) || selection.toString()
    if (!markdown) return
    if (event.clipboardData) {
      event.clipboardData.setData('text/plain', markdown)
      event.preventDefault()
    } else {
      navigator.clipboard?.writeText(markdown).catch(() => {})
    }
  } catch { /* fall back to the native copy result */ }
}

function openThreadMenu(event) {
  if (!thread.value) return
  const anchor = event.target?.closest?.('a')
  const anchorPath = anchor ? anchorFilePath(anchor) : ''
  if (anchorPath && thread.value?.contains(anchor)) {
    openFileMenu(event, anchorPath)
    return
  }
  const image = event.target?.closest?.('img')
  if (image && thread.value?.contains(image)) {
    openImageMenu(event, { src: image.currentSrc || image.src, name: image.alt || '图片' })
    return
  }
  const selection = window.getSelection?.()
  const hasSelection = Boolean(selection && !selection.isCollapsed && selection.rangeCount && thread.value.contains(selection.anchorNode) && thread.value.contains(selection.focusNode) && selection.toString().trim())
  const selectionText = hasSelection ? selection.toString().trim() : ''
  const selectionMd = hasSelection ? selectionMarkdown() : ''
  const article = event.target?.closest?.('.bp-chat-msg')
  threadMenuArticle = article && thread.value.contains(article) ? article : null
  threadMenuCode = event.target?.closest?.('.bp-chat-code')?.querySelector('code')?.textContent || ''
  const width = 232
  const height = 208
  threadMenu.value = {
    visible: true,
    x: Math.max(8, Math.min(event.clientX, window.innerWidth - width - 8)),
    y: Math.max(8, Math.min(event.clientY, window.innerHeight - height - 8)),
    hasSelection,
    selectionText,
    selectionMd,
    hasMessage: Boolean(threadMenuArticle?.dataset.key),
    hasCode: Boolean(threadMenuCode)
  }
  event.preventDefault()
}
function closeThreadMenu() {
  if (threadMenu.value.visible) threadMenu.value = { ...threadMenu.value, visible: false }
}
function copySelectedMarkdown() {
  const markdown = threadMenu.value.selectionMd || selectionMarkdown()
  if (!markdown) return
  copyText(markdown, 'thread-menu')
  closeThreadMenu()
}
function copyArticleMarkdown() {
  const key = threadMenuArticle?.dataset.key
  const item = key ? transcript.value.find(entry => entry.key === key) : null
  const text = item?.message?.content || threadMenuArticle?.innerText || ''
  copyText(text, 'thread-menu')
  closeThreadMenu()
}
function copyThreadCode() {
  copyText(threadMenuCode, 'thread-menu')
  closeThreadMenu()
}
function selectArticle() {
  if (!threadMenuArticle) return
  const range = document.createRange()
  range.selectNodeContents(threadMenuArticle)
  const selection = window.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
  closeThreadMenu()
}
function selectThreadText() {
  if (!thread.value) return
  const range = document.createRange()
  range.selectNodeContents(thread.value)
  const selection = window.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
  closeThreadMenu()
}

function selectedSessionRows() {
  const ids = new Set(selectedIds.value)
  return sessions.value.filter(item => ids.has(item.id))
}
function selectSessionRow(session, event) {
  pendingNewInGroupId.value = ''
  if (event.shiftKey && selectionAnchorId.value) {
    const rows = flattenedSessions.value.map(item => item.id)
    if (rows.includes(selectionAnchorId.value) && rows.includes(session.id)) {
      event.preventDefault()
      selectedIds.value = selectChatRange(rows, selectionAnchorId.value, session.id)
      return
    }
  }
  selectionAnchorId.value = session.id
  selectedIds.value = [session.id]
  const alreadyOpen = session.id === selectedId.value && selected.value
  const bound = session.source === activeSource.value && String(session.source_session_id || '') === String(kimi.sessionId || '')
  openSession(session.id, !(alreadyOpen && bound && Boolean(kimi.messages.length)))
}
function contextSessionRow(session, event, trigger) {
  event.preventDefault()
  if (!selectedIds.value.includes(session.id)) {
    selectionAnchorId.value = session.id
    selectedIds.value = [session.id]
  }
  openSessionMenu(session, event, trigger)
}
function menuTargets() {
  return sessionMenu.value.targets || []
}
function menuTargetCount() {
  return menuTargets().length
}
function menuAllPinned() {
  return menuTargets().length > 0 && menuTargets().every(item => item.is_pinned)
}
function menuAllArchived() {
  return menuTargets().length > 0 && menuTargets().every(item => item.is_archived)
}
function menuDeleteTargets() {
  return menuTargets().filter(canDelete)
}
const emojiPicker = ref({ open: false, session: null, x: 8, y: 8 })
const emojiSrcCache = new Map()
function sessionEmojiSrc(session) {
  const id = parseWechatEmoji(session?.emoji)
  if (!id) return ''
  if (!emojiSrcCache.has(id)) emojiSrcCache.set(id, wechatEmojiSrc(id))
  return emojiSrcCache.get(id)
}
function openEmojiPicker(session) {
  const rect = menuPopover.value?.getBoundingClientRect()
  closeSessionMenu(false)
  const width = 332
  const height = Math.min(520, window.innerHeight - 16)
  let x = rect ? rect.right + 8 : 16
  if (x + width > window.innerWidth - 8) x = rect ? Math.max(8, rect.left - width - 8) : Math.max(8, window.innerWidth - width - 8)
  const y = Math.max(8, Math.min(rect ? rect.top : 16, window.innerHeight - height - 8))
  emojiPicker.value = { open: true, session, x: Math.round(x), y: Math.round(y) }
}
function closeEmojiPicker() {
  emojiPicker.value = { open: false, session: null, x: 8, y: 8 }
}
function pickEmoji(value) {
  const session = emojiPicker.value.session
  closeEmojiPicker()
  if (!session || !value) return
  updateSessionsState([session], { emoji: value })
}
function removeEmoji() {
  const session = emojiPicker.value.session
  closeEmojiPicker()
  if (!session) return
  updateSessionsState([session], { emoji: '' })
}

async function openSessionMenu(session, event, trigger = null) {
  if (sessionMenu.value.visible && sessionMenu.value.session?.id === session.id) {
    closeSessionMenu()
    return
  }
  closeGroupMenu(false)
  if (!selectedIds.value.includes(session.id)) {
    selectionAnchorId.value = session.id
    selectedIds.value = [session.id]
  }
  const contextMenu = event?.type === 'contextmenu'
  menuTrigger = trigger || (contextMenu ? event.currentTarget : null)
  sessionMenu.value = { visible: true, session, targets: selectedSessionRows() }
  await nextTick()
  const menu = menuPopover.value
  if (!menu) return
  if (!menu.matches(':popover-open')) menu.showPopover()
  const margin = 8
  const rect = menuTrigger?.getBoundingClientRect?.()
  let x = contextMenu ? event.clientX : (rect ? rect.right - menu.offsetWidth : margin)
  let y = contextMenu ? event.clientY : (rect ? rect.bottom + 4 : margin)
  x = Math.max(margin, Math.min(x, window.innerWidth - menu.offsetWidth - margin))
  y = Math.max(margin, Math.min(y, window.innerHeight - menu.offsetHeight - margin))
  menu.style.left = `${x}px`
  menu.style.top = `${y}px`
  moveSubFlipLeft.value = (x + menu.offsetWidth + 224) > window.innerWidth - 8
  positionMoveSubmenu()
  menu.querySelector('[role="menuitem"]')?.focus({ preventScroll: true })
}
function closeSessionMenu(restoreFocus = true) {
  clearTimeout(moveSubCloseTimer)
  moveSubOpen.value = false
  if (menuPopover.value?.matches(':popover-open')) menuPopover.value.hidePopover()
  sessionMenu.value = { visible: false, session: null, targets: [] }
  if (restoreFocus) menuTrigger?.focus?.({ preventScroll: true })
  menuTrigger = null
}
function onMenuKeydown(event) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
  const items = [...(menuPopover.value?.querySelectorAll('[role="menuitem"]:not(:disabled)') || [])].filter(el => el.getClientRects().length > 0)
  if (!items.length) return
  event.preventDefault()
  const current = items.indexOf(document.activeElement)
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (current + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length
  items[next].focus()
}
function onDocumentPointerDown(event) {
  if (!viewActive.value) return
  if (groupMenuState.value.visible) {
    if (groupMenuEl.value?.contains(event.target) || groupMenuAnchor?.contains?.(event.target)) return
    closeGroupMenu(false)
  }
  if (imageMenu.value.visible && !(event.target instanceof Element && event.target.closest('.bp-image-menu'))) closeImageMenu()
  if (threadMenu.value.visible && !(event.target instanceof Element && event.target.closest('.bp-chat-thread-menu'))) closeThreadMenu()
  if (fileMenu.value.visible && !(event.target instanceof Element && event.target.closest('.bp-chat-file-menu'))) closeFileMenu()
  if (headMenu.value.visible && !(event.target instanceof Element && event.target.closest('.bp-chat-head-menu'))) closeHeadMenu()
  if (quickSwitchOpen.value && !(event.target instanceof Element && (event.target.closest('.bp-chat-quick-switch') || event.target.closest('.bp-chat-head-title')))) closeQuickSwitch()
  if (selectedIds.value.length > 1 && !(event.target instanceof Element && event.target.closest('.bp-chat-row, .bp-chat-menu, .bp-chat-thread-menu'))) {
    selectedIds.value = selectedId.value ? [selectedId.value] : []
    selectionAnchorId.value = selectedId.value || ''
  }
  if (!sessionMenu.value.visible) return
  if (menuPopover.value?.contains(event.target) || menuTrigger?.contains(event.target)) return
  closeSessionMenu(false)
}
function onDocumentKeydown(event) {
  if (!viewActive.value) return
  if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && String(event.key || '').toLowerCase() === 'k') {
    if (searchDialogOpen.value) return
    event.preventDefault()
    openSearch()
    return
  }
  if (event.key !== 'Escape') return
  if (quickSwitchOpen.value) closeQuickSwitch(true)
  else if (groupMenuState.value.visible) closeGroupMenu(true)
  else if (imageMenu.value.visible) closeImageMenu()
  else if (fileMenu.value.visible) closeFileMenu()
  else if (headMenu.value.visible) closeHeadMenu()
  else if (imagePreview.value) closeImagePreview()
  else if (threadMenu.value.visible) closeThreadMenu()
  else if (sessionMenu.value.visible) closeSessionMenu()
}

function playListSwitch(from = 'right') {
  listSwitchFrom.value = from
  listSwitch.value = false
  requestAnimationFrame(() => {
    listSwitch.value = true
    clearTimeout(listTimer)
    listTimer = setTimeout(() => { listSwitch.value = false }, 280)
  })
}

function setStatusFilter(next) {
  if (statusFilter.value === next) return
  playListSwitch(next === 'done' ? 'right' : 'left')
  statusFilter.value = next
  selectedIds.value = []
  selectionAnchorId.value = ''
  closeSessionMenu(false)
}

function openKimiSettings(tab = 'account') {
  if (props.globalMode) {
    emit('update:hubTab', 'settings')
    emit('openSettings')
    return
  }
  kimiSettingsTab.value = tab
  kimiSettingsOpen.value = true
}
function openCodexImportFromSettings() {
  if (props.globalMode && !codexImportProjectId.value) {
    notice.value = '请先在「目录」里选择一个项目目录，或在项目 AI 对话里导入 Codex 线程'
    return
  }
  kimiSettingsOpen.value = false
  codexImportOpen.value = true
}
async function onCodexImported(result) {
  const imported = Number(result?.imported) || 0
  if (imported > 0) {
    await loadSessions({ silent: true }).catch(() => {})
    scheduleTokenStats()
  }
}

async function applyChatMode(mode, options = {}) {
  const next = CHAT_OPENCODE_ONLY ? 'opencode' : (mode === 'opencode' ? 'opencode' : 'kimi')
  const openFirst = options.openFirst !== false
  const token = ++activeKernelSwitchToken
  composerRef.value?.flushDraft?.()
  playListSwitch('right')
  chatMode.value = next
  persistChatMode(props.projectId, next)
  selectedId.value = ''
  selected.value = null
  selectedIds.value = []
  selectionAnchorId.value = ''
  pendingSessionApiId.value = ''
  closeSessionMenu(false)
  if (draftMode.value) {
    draftMode.value = false
    kimi.stopDraftSession?.()
  }
  const sameKernel = kimi.kernelMode === next
  if (!sameKernel) await kimi.setKernelMode?.(next)
  if (token !== activeKernelSwitchToken) return false
  await api.kimi.setMode?.(next).catch(() => {})
  if (token !== activeKernelSwitchToken) return false
  if (sameKernel) await kimi.closeSession()
  if (token !== activeKernelSwitchToken) return false
  await kimi.refreshStatus(true).catch(() => {})
  if (token !== activeKernelSwitchToken) return false
  await loadSessions()
  if (token !== activeKernelSwitchToken) return false
  if (openFirst) {
    if (firstSession()) await openSession(firstSession().id)
    else {
      selectedId.value = ''
      selected.value = null
    }
  }
  return true
}

async function setChatMode(mode) {
  if (CHAT_OPENCODE_ONLY) return
  const next = mode === 'opencode' ? 'opencode' : 'kimi'
  if (chatMode.value === next) return
  await applyChatMode(next, { openFirst: true })
}

async function updateSessionsState(targets, changes) {
  const rows = targets.filter(Boolean)
  const ids = rows.map(item => item.id)
  if (!ids.length || mutatingId.value) return
  const primary = rows.find(item => item.id === selectedId.value) || rows[0]
  mutatingId.value = ids.length === 1 ? ids[0] : 'batch'
  notice.value = ''
  try {
    const updated = ids.length === 1
      ? [await api.updateChat(props.projectId, ids[0], changes)]
      : await api.updateChats(props.projectId, ids, changes)
    const updatedById = new Map((updated || []).filter(Boolean).map(item => [item.id, item]))
    const mergeUpdated = () => {
      if (!updatedById.size) return
      sessions.value = sessions.value.map(item => updatedById.has(item.id) ? { ...item, ...updatedById.get(item.id) } : item)
    }
    const archiveChanged = Object.hasOwn(changes, 'is_archived')
    const archivedIds = new Set(ids)
    const orderBefore = groupedSessions.value.flatMap(item => [item.id, ...item.children.map(child => child.id)])
    const anchorId = archivedIds.has(selectedId.value) ? selectedId.value : primary.id
    const anchorIndex = Math.max(0, orderBefore.indexOf(anchorId))
    mergeUpdated()
    await loadSessions()
    mergeUpdated()
    const current = updatedById.get(selected.value?.id)
    if (current) selected.value = { ...selected.value, ...current }
    if (archiveChanged) {
      // 标记完成后停留在当前列表，自动切到下一条对话；没有下一条时显示空白界面。
      const orderAfter = groupedSessions.value.flatMap(item => [item.id, ...item.children.map(child => child.id)])
      const remaining = orderAfter.filter(id => !archivedIds.has(id))
      let nextId = ''
      if (remaining.length) {
        for (let index = anchorIndex; index < orderBefore.length; index++) {
          const candidate = orderBefore[index]
          if (remaining.includes(candidate)) { nextId = candidate; break }
        }
        if (!nextId) {
          for (let index = anchorIndex - 1; index >= 0; index--) {
            const candidate = orderBefore[index]
            if (remaining.includes(candidate)) { nextId = candidate; break }
          }
        }
        if (!nextId) nextId = remaining[0]
      }
      selectedIds.value = []
      selectionAnchorId.value = ''
      if (nextId) await openSession(nextId, true)
      else { selectedId.value = ''; selected.value = null }
    } else if (!visibleSessionIds().has(selectedId.value) && firstSession()) await openSession(firstSession().id)
  } catch (failure) {
    notice.value = errorMessage(failure)
  } finally {
    mutatingId.value = ''
  }
}
function toggleSelectedPin() {
  const targets = menuTargets()
  const pinned = !menuAllPinned()
  closeSessionMenu(false)
  updateSessionsState(targets, { is_pinned: pinned })
}
function toggleSelectedArchive() {
  const targets = menuTargets()
  const archived = !menuAllArchived()
  closeSessionMenu(false)
  updateSessionsState(targets, { is_archived: archived })
}
function showToast(message) {
  toast.value = message
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { toast.value = '' }, 2600)
}
async function copySessionPath(session) {
  closeSessionMenu(false)
  try {
    const result = await api.copyChatPath(props.projectId, session.id)
    showToast(`地址已复制：${result.path}`)
  } catch (failure) {
    notice.value = errorMessage(failure)
  }
}
async function copySessionAddress(session) {
  closeSessionMenu(false)
  try {
    const result = await api.copyChatAddress(props.projectId, session.id)
    showToast(`对话地址已复制：${result.address}`)
  } catch (failure) {
    notice.value = errorMessage(failure)
  }
}
async function exportSession(session) {
  closeSessionMenu(false)
  try {
    const result = await api.exportChat(props.projectId, session.id)
    if (result?.path) showToast(`已导出：${result.path}`)
  } catch (failure) {
    notice.value = errorMessage(failure)
  }
}
function openHeadMenu(event) {
  closeSessionMenu(false)
  event.preventDefault()
  if (chatMode.value !== 'kimi') {
    closeHeadMenu()
    return
  }
  headMenu.value = {
    visible: true,
    x: Math.max(8, Math.min(event.clientX, window.innerWidth - 236)),
    y: Math.max(8, Math.min(event.clientY, window.innerHeight - 84))
  }
  event.preventDefault()
}
function closeHeadMenu() {
  headMenu.value = { visible: false, x: 0, y: 0 }
}
async function openKimiWeb() {
  closeHeadMenu()
  if (chatMode.value !== 'kimi') return
  try {
    const url = await window.electronAPI?.kimi?.kernelUrl?.()
    if (!url) throw new Error('Kimi 本地服务尚未就绪')
    await openWebPage(url, 'web:kimi-kernel')
  } catch (failure) {
    showToast(errorMessage(failure))
  }
}
async function revealSession(session) {
  closeSessionMenu(false)
  try {
    await api.revealChat(props.projectId, session.id)
  } catch (failure) {
    notice.value = errorMessage(failure)
  }
}
async function openRename(session) {
  closeSessionMenu(false)
  renameTarget.value = session
  renameDraft.value = session.title
  renameError.value = ''
  await nextTick()
  if (!renameDialog.value?.open) renameDialog.value?.showModal()
  renameInput.value?.focus()
  renameInput.value?.select()
}
function closeRename() {
  if (renamePending.value) return
  renameDialog.value?.close()
  renameTarget.value = null
  renameError.value = ''
}
async function saveRename() {
  const title = renameDraft.value.trim()
  if (!title) { renameError.value = '标题不能为空'; return }
  if (!renameTarget.value || renamePending.value) return
  renamePending.value = true
  renameError.value = ''
  try {
    const updated = await api.updateChat(props.projectId, renameTarget.value.id, { title })
    renameDialog.value?.close()
    if (selected.value?.id === renameTarget.value.id) selected.value = { ...selected.value, ...updated }
    renameTarget.value = null
    await loadSessions()
  } catch (failure) {
    renameError.value = errorMessage(failure)
  } finally {
    renamePending.value = false
  }
}

const HubPluginMgrView = defineAsyncComponent(() => import('../hub/views/HubCapabilitiesView.vue'))
const projectPluginsOpen = ref(false)
const projectPluginMgrRef = ref(null)
const projectPluginScope = ref('installed')

async function onBrowsePlugins(scope = 'installed') {
  if (props.globalMode) {
    emit('openCapabilities', scope)
    return
  }
  projectPluginScope.value = scope === 'market' ? 'market' : 'installed'
  projectPluginsOpen.value = true
  await nextTick()
  projectPluginMgrRef.value?.openSection('plugins', projectPluginScope.value)
}
function closeProjectPluginsModal() {
  projectPluginsOpen.value = false
}
function onProjectPluginsEsc(event) {
  if (event.key === 'Escape' && projectPluginsOpen.value) {
    event.stopPropagation()
    closeProjectPluginsModal()
  }
}
watch(projectPluginsOpen, open => {
  if (open) window.addEventListener('keydown', onProjectPluginsEsc, true)
  else window.removeEventListener('keydown', onProjectPluginsEsc, true)
})
onBeforeUnmount(() => window.removeEventListener('keydown', onProjectPluginsEsc, true))

async function openHubSession(sourceSessionId) {
  const target = String(sourceSessionId || '').trim()
  if (!target || !props.globalMode) return false
  query.value = ''
  await loadSessions({ silent: true }).catch(() => {})
  const row = findSessionByApiId(target) || sessions.value.find(item => String(item.source_session_id || '') === target || String(item.id) === target)
  if (!row) return false
  draftMode.value = false
  statusFilter.value = row.is_archived ? 'done' : 'active'
  await openSession(row.id, true)
  return true
}
defineExpose({ openHubSession })

async function loadSessions({ silent = false } = {}) {
  const current = ++loadToken
  if (!silent) loading.value = true
  try {
    const rows = await api.listChats(props.projectId, query.value)
    if (current !== loadToken) return
    sessions.value = rows || []
    const visible = visibleSessionIds()
    selectedIds.value = selectedIds.value.filter(id => visible.has(id))
    if (selectedId.value && !visible.has(selectedId.value) && !query.value.trim()) {
      selectedId.value = ''
      selected.value = null
    }
  } catch (failure) {
    if (current === loadToken && !silent) notice.value = errorMessage(failure)
  } finally {
    if (current === loadToken) loading.value = false
  }
}

async function scanChats(manual = false) {
  if (scanBusy) return
  const project = props.projectId
  if (!manual && Date.now() - lastAutoScanAt < AUTO_SCAN_MIN_GAP) {
    await loadSessions({ silent: true })
    return
  }
  lastAutoScanAt = Date.now()
  scanBusy = true
  if (manual) {
    scanning.value = true
    notice.value = ''
  }
  try {
    await api.scanChats(manual)
    if (manual || Date.now() - lastRemoteSync > 30000) {
      lastRemoteSync = Date.now()
      await api.kimi.syncSessions().catch(() => {})
    }
    if (project !== props.projectId) return
    await loadSessions()
    kimi.refreshRunningProjects?.()
    scheduleTokenStats()
    if (manual && selectedId.value) await openSession(selectedId.value, true)
    else if (!selectedId.value && !draftMode.value && firstSession()) await openSession(firstSession().id)
    else if (!selectedId.value && !draftMode.value && props.globalMode) await beginDraft().catch(() => {})
  } catch (failure) {
    if (manual) notice.value = errorMessage(failure)
  } finally {
    scanBusy = false
    scanning.value = false
  }
}

async function openSession(id, force = false, options = {}) {
  if (props.globalMode) emit('update:hubTab', 'chat')
  if (!id || !force && id === selectedId.value && selected.value) return
  const silent = Boolean(options.silent)
  const project = props.projectId
  const sessionRow = sessions.value.find(item => item.id === id)
  if (sessionRow?.source && sessionRow.source !== activeSource.value && !options.modeSwitched) {
    if (draftMode.value) {
      draftMode.value = false
      kimi.stopDraftSession?.()
    }
    await applyChatMode(sessionRow.source, { openFirst: false })
    if (project !== props.projectId) return
    return openSession(id, true, { ...options, modeSwitched: true })
  }
  if (draftMode.value) {
    draftMode.value = false
    pendingSessionApiId.value = ''
    kimi.stopDraftSession()
  }
  const current = ++sessionToken
  const previousId = selectedId.value
  if (previousId !== id) {
    selected.value = null
    pendingSessionApiId.value = ''
  }
  selectedId.value = id
  detailLoading.value = true
  notice.value = ''
  showLatest.value = false
  stickBottom = false
  const item = sessions.value.find(session => session.id === id)
  if (item?.parent_id) expandedParents.value = { ...expandedParents.value, [item.parent_id]: true }
  try {
    const session = await api.getChat(project, id, { tail: true, limit: 800 })
    if (current !== sessionToken || project !== props.projectId) return
    if (!viewActive.value) return
    selectedHiddenEarlier.value = Number(session?.hidden_earlier) || 0
    selected.value = session
    selectedStamp = String(session.updated_at || '')
    const openingRunning = sessionIsRunning(session)
    if (id !== previousId) {
      messageWindow.value = Math.max(MESSAGE_WINDOW, expandedBudgets.get(id) || MESSAGE_WINDOW)
      prevThreadScrollTop = null
      const order = sessions.value.map(item => item.id)
      const fromIndex = order.indexOf(previousId)
      const toIndex = order.indexOf(id)
      playTranscriptSwitch(fromIndex >= 0 && toIndex >= 0 && toIndex < fromIndex ? 'left' : 'right')
    }
    await nextTick()
    if (current !== sessionToken || project !== props.projectId || !viewActive.value) return
    restoreThreadPosition(id, { bottom: openingRunning })
    if (session.source === activeSource.value && session.agent_kind === 'main' && session.source_session_id) {
      if (viewActive.value) kimi.clearProjectAlert(props.projectId)
      let kernelSession = true
      if (session.link_mode === 'imported') {
        // 备份导入的历史会话：内核里存在才接管，否则按只读历史展示
        kernelSession = await api.kimi.getSession(session.source_session_id).then(() => true).catch(() => false)
        if (current !== sessionToken || project !== props.projectId || !viewActive.value) return
      }
      if (!kernelSession) {
        importedReadOnlyId.value = id
        await kimi.closeSession().catch(() => {})
      } else if (kimi.status?.authenticated) {
        importedReadOnlyId.value = ''
        try {
          await kimi.openSession(session.source_session_id, { hasHistory: Boolean(session.messages?.length) })
        } catch (failure) {
          if (session.link_mode === 'imported') {
            importedReadOnlyId.value = id
            await kimi.closeSession().catch(() => {})
          } else if (!silent) {
            notice.value = errorMessage(failure)
          }
        }
      } else {
        importedReadOnlyId.value = ''
        await kimi.closeSession()
      }
    } else {
      importedReadOnlyId.value = session.link_mode === 'imported' ? id : ''
      await kimi.closeSession()
    }
    if (current !== sessionToken || project !== props.projectId || !viewActive.value) return
    await nextTick()
    if (sessionIsRunning(selected.value) || busyNow.value) restoreThreadPosition(id, { bottom: true })
    else if (stickBottom) keepThreadPinned()
  } catch (failure) {
    if (current === sessionToken) {
      // 后台自动重开失败时保留屏幕上的内容，静默等待下一次刷新；只有用户主动
      // 打开、或当前根本没有内容可显示时，才清空并给出提示。
      if (silent && selected.value) return
      selected.value = null
      selectedId.value = previousId && sessions.value.some(item => item.id === previousId) ? previousId : ''
      notice.value = errorMessage(failure)
    }
  } finally {
    if (current === sessionToken) detailLoading.value = false
  }
}

const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))

function findSessionByApiId(apiId) {
  const target = String(apiId || '')
  return sessions.value.find(session => session.source_session_id === target || session.id === `kimi:${target}` || session.id === `opencode:${target}`) || null
}

let requestedChatKey = ''
watch([() => route.query.session, () => route.query.side, sessions, () => viewActive.value], async () => {
  const wanted = String(route.query.session || '')
  const wantedSide = String(route.query.side || '')
  if (!wanted) { requestedChatKey = ''; return }
  const requestKey = `${wanted}|${wantedSide}`
  if (!viewActive.value || requestedChatKey === requestKey) return
  const row = findSessionByApiId(wanted)
  if (!row) {
    if (sessions.value.length) {
      requestedChatKey = requestKey
      scanChats(false).catch(() => {})
    }
    return
  }
  requestedChatKey = requestKey
  statusFilter.value = row.is_archived ? 'done' : 'active'
  await openSession(row.id).catch(() => {})
  if (wantedSide && String(kimi.sessionId || '') === wanted) {
    await kimi.switchSideChat(wantedSide).catch(failure => { notice.value = errorMessage(failure) })
  }
  const query = { ...route.query }
  if (String(query.session || '') === wanted) delete query.session
  if (wantedSide && String(query.side || '') === wantedSide) delete query.side
  if (query.session !== route.query.session || query.side !== route.query.side) {
    router.replace({ query }).catch(() => {})
  }
}, { flush: 'post' })

async function refreshIndex() {
  await api.scanChats()
  if (chatMode.value === 'opencode') await api.kimi.syncSessions().catch(() => {})
  await loadSessions()
  scheduleTokenStats()
}

function scheduleTokenStats(milliseconds = 0) {
  clearTimeout(tokenTimer)
  tokenTimer = setTimeout(() => { tokenRefreshKey.value += 1 }, milliseconds)
}

async function selectByApiId(apiId, retries = 2) {
  if (!apiId) return null
  await refreshIndex()
  let row = findSessionByApiId(apiId)
  if (!row && retries > 0) {
    await delay(700)
    return selectByApiId(apiId, retries - 1)
  }
  if (!row) return null
  draftMode.value = false
  pendingSessionApiId.value = ''
  await openSession(row.id, true)
  return row
}

async function loadKimiRoots() {
  if (props.globalMode) { await loadGlobalContext(); return }
  if (!api.kimi) return
  const project = props.projectId
  try {
    const roots = await api.kimi.projectRoots(project)
    if (project === props.projectId) kimiRoots.value = roots
  } catch {
    if (project === props.projectId) kimiRoots.value = []
  }
}

async function beginDraft() {
  pendingNewInGroupId.value = ''
  if (!kimi.status?.authenticated) {
    openKimiSettings('account')
    return
  }
  let root = ''
  let roots = []
  if (props.globalMode) {
    if (!hubWorkspaceDir.value) await loadGlobalContext().catch(() => {})
    root = hubWorkspaceDir.value
    roots = root ? [root] : []
  } else {
    const fallback = sessions.value.find(session => session.cwd)?.cwd || ''
    root = kimiRoots.value[0] || fallback
    roots = kimiRoots.value.length ? kimiRoots.value : [root]
  }
  if (!root) {
    notice.value = props.globalMode ? '正在准备工作目录，请稍后再试' : '这个项目还没有关联目录，先关联项目目录再新建对话'
    return
  }
  sessionToken += 1
  detailLoading.value = false
  closeSessionMenu(false)
  draftMode.value = true
  if (props.globalMode) emit('update:hubTab', 'chat')
  pendingSessionApiId.value = ''
  selectedId.value = ''
  selected.value = null
  selectedIds.value = []
  selectedHiddenEarlier.value = 0
  messageWindow.value = MESSAGE_WINDOW
  notice.value = ''
  draftSnapshot.value = null
  await kimi.startDraft({ cwd: root, roots, boundFolder: '', projectId: props.globalMode ? 0 : props.projectId, hub: props.globalMode, owner: draftOwnerId })
  if (boundProject !== props.projectId) {
    kimi.stopDraftSession()
    draftMode.value = false
    return
  }
  await nextTick()
  scrollToBottom(true)
}

let handledNewChatRequest = 0
function maybeStartRequestedDraft() {
  if (!viewActive.value) return
  const request = newChatRequest.value
  if (!request || request === handledNewChatRequest) return
  handledNewChatRequest = request
  return beginDraft()
}
watch([newChatRequest, viewActive, () => chatMode.value], () => {
  Promise.resolve(maybeStartRequestedDraft()).catch(failure => { notice.value = errorMessage(failure) })
})

async function promoteDraftToSession(apiId) {
  const target = String(apiId || '')
  if (!target) return
  for (const wait of [0, 350, 800, 1500, 2500]) {
    if (wait) await delay(wait)
    if (!viewActive.value || !draftMode.value || pendingSessionApiId.value !== target || !draftSessionOwned.value) return
    await refreshIndex().catch(() => {})
    if (!viewActive.value || !draftMode.value || pendingSessionApiId.value !== target || !draftSessionOwned.value) return
    const row = findSessionByApiId(target)
    if (!row) continue
    statusFilter.value = row.is_archived ? 'done' : 'active'
    if (pendingNewInGroupId.value && !props.globalMode) {
      commitProjGroups(moveToGroup(projGroups.value, [row.id], pendingNewInGroupId.value))
      pendingNewInGroupId.value = ''
    }
    await openSession(row.id, true, { silent: true })
    return
  }
}

function onComposerSent(result) {
  notice.value = ''
  if ((result?.created || draftMode.value) && result?.sessionId && (draftMode.value || !selectedId.value)) {
    pendingSessionApiId.value = result.sessionId
    for (const timer of createdRefreshTimers) clearTimeout(timer)
    createdRefreshTimers = []
    promoteDraftToSession(result.sessionId).catch(() => {})
  }
  if (result?.undo) scheduleSettle(120)
  nextTick(() => scrollToBottom(true))
}

function onComposerError(message, failure) {
  notice.value = message
  if (failure?.createdSessionId) {
    pendingSessionApiId.value = String(failure.createdSessionId)
    for (const timer of createdRefreshTimers) clearTimeout(timer)
    createdRefreshTimers = []
    promoteDraftToSession(failure.createdSessionId).catch(() => {})
    scheduleSettle(600)
  }
}

function scheduleSettle(milliseconds = 600) {
  clearTimeout(settleTimer)
  settleTimer = setTimeout(settleAfterTurn, milliseconds)
}

function scheduleIndexRefresh() {
  clearTimeout(indexTimer)
  indexTimer = setTimeout(() => {
    indexTimer = null
    if (!viewActive.value || draftMode.value || !selectedId.value) return
    if (!selectedApiId.value || String(kimi.sessionId || '') !== String(selectedApiId.value)) return
    if (kimi.messages.length) return
    const row = sessions.value.find(session => session.id === selectedId.value)
    const stamp = String(row?.updated_at || '')
    if (!stamp || stamp === selectedStamp) return
    selectedStamp = stamp
    openSession(selectedId.value, true, { silent: true }).catch(() => {})
  }, 500)
}

let settleQueued = false
function chatWorkInFlight() {
  if (kimi.busy) return true
  if ((kimi.prompts?.queued || []).length) return true
  return (kimi.pending || []).some(item => item?.status === 'submitting')
}
async function settleAfterTurn() {
  if (settling.value) { settleQueued = true; return }
  if (!viewActive.value) return
  const project = props.projectId
  const apiId = pendingSessionApiId.value || selectedApiId.value
  if (!apiId) return
  if (String(kimi.sessionId || '') !== String(apiId)) return
  if (!draftMode.value && selectedApiId.value !== apiId) return
  if (chatWorkInFlight()) return
  const wasDraft = draftMode.value
  const targetSelectedId = selectedId.value
  settling.value = true
  try {
    await delay(600)
    if (project !== props.projectId || !viewActive.value || draftMode.value !== wasDraft || selectedId.value !== targetSelectedId) return
    if (String(kimi.sessionId || '') !== String(apiId)) return
    if (chatWorkInFlight()) return
    const expected = kimi.messages
      .filter(message => (message.role === 'assistant' || message.role === 'user') && String(message.content || '').trim())
      .map(message => String(message.content).trim().slice(0, 48))
    await refreshIndex()
    if (project !== props.projectId || !viewActive.value || draftMode.value !== wasDraft || selectedId.value !== targetSelectedId) return
    if (String(kimi.sessionId || '') !== String(apiId)) return
    if (chatWorkInFlight()) return
    if (draftMode.value) {
      let row = findSessionByApiId(apiId)
      for (const wait of [700, 1400]) {
        if (row) break
        await delay(wait)
        await refreshIndex()
        row = findSessionByApiId(apiId)
      }
      if (row) {
        draftMode.value = false
        pendingSessionApiId.value = ''
        await openSession(row.id, true)
        const text = (selected.value?.messages || []).map(message => String(message.content || ''))
        const missing = expected.some(part => part && !text.some(line => line.includes(part.slice(0, 40))))
        if (missing) notice.value = `${kernelLabel.value} 已回复，但索引尚未写入完整内容；实时内容会继续显示`
        else if (!chatWorkInFlight()) kimi.clearTransient()
      } else {
        notice.value = `${kernelLabel.value} 已回复，但会话索引还没有更新；稍后点右上角刷新即可`
      }
      return
    }
    if (!selectedId.value) return
    await openSession(selectedId.value, true, { silent: true })
    let text = (selected.value?.messages || []).map(message => String(message.content || ''))
    let missing = expected.some(part => part && !text.some(line => line.includes(part.slice(0, 40))))
    if (missing) {
      await delay(800)
      if (!viewActive.value || draftMode.value || selectedId.value !== targetSelectedId) return
      await refreshIndex()
      await openSession(selectedId.value, true, { silent: true })
      text = (selected.value?.messages || []).map(message => String(message.content || ''))
      missing = expected.some(part => part && !text.some(line => line.includes(part.slice(0, 40))))
    }
    if (!missing && !chatWorkInFlight()) kimi.clearTransient()
  } catch (failure) {
    // 回合结束后的索引/会话同步属于后台动作：失败时保留实时内容，不再弹横幅。
    // ponytail: 这里只静默跳过，下一次 turn.ended 或手动刷新会再同步。
    console.warn('[chat] settle after turn failed', failure)
  } finally {
    settling.value = false
    if (settleQueued) {
      settleQueued = false
      scheduleSettle(250)
    }
  }
}

function onKimiFrame(type, frame) {
  if (!viewActive.value) return
  if (type === 'session.changed') { handleRemoteSession(frame); return }
  if (type === 'subscribe.error') { notice.value = frame.message || `${kernelLabel.value} 实时连接失败`; return }
  const frameSession = String(frame?.session_id || '')
  if (frameSession) {
    const owned = draftMode.value
      ? (draftBound.value && String(kimi.sessionId || '') === frameSession)
      : String(selectedApiId.value || '') === frameSession
    if (!owned) return
  }
  if (type === 'turn.started') notice.value = ''
  if (type === 'turn.ended') {
    notice.value = ''
    scheduleSettle()
    scheduleTokenStats(1800)
    if (frameSession && frameSession === selectedApiId.value) kimi.clearProjectAlert(props.projectId)
  }
}

const compactingSince = ref(0)
let compactingSession = ''
watch(() => [kimi.sessionId, Boolean(kimi.compacting)], ([sessionKey, compacting]) => {
  if (!compacting) { compactingSince.value = 0; return }
  if (!compactingSince.value || sessionKey !== compactingSession) compactingSince.value = Date.now()
  compactingSession = sessionKey
}, { immediate: true })

function sessionIsRunning(session) {
  if (!session || session.source !== activeSource.value) return false
  const apiId = String(session.source_session_id || '')
  if (!apiId || apiId.includes(':')) return false
  if (kimi.sessionStatus?.[apiId]?.activity === 'turn') return true
  return String(kimi.sessionId || '') === apiId && Boolean(kimi.busy)
}

function liveState(session) {
  const apiId = String(session?.source_session_id || '')
  if (!apiId || apiId.includes(':')) return null
  const status = kimi.sessionStatus?.[apiId]
  if (!status) return null
  if (status.pendingInteraction === 'approval') return { key: 'approval', label: '等待授权' }
  if (status.pendingInteraction === 'question') return { key: 'question', label: '等待选择' }
  if (status.activity === 'turn') return { key: 'running', label: '运行中' }
  if (status.lastTurnOutcome === 'failed') return { key: 'failed', label: '失败' }
  return null
}

function remoteBelongsHere(remote) {
  if (props.globalMode) return true
  const root = String(remote?.cwd || remote?.workspace_root || '').replace(/\/+$/, '')
  if (!root) return true
  return kimiRoots.value.some(item => {
    const local = String(item || '').replace(/\/+$/, '')
    return local === root || root.startsWith(`${local}/`) || local.startsWith(`${root}/`)
  })
}

async function handleRemoteSession(frame) {
  if (!viewActive.value) return
  const project = props.projectId
  const remote = frame?.session
  if (!remote?.id) return
  if (frame.change === 'deleted') {
    try {
      await api.forgetChatSource(project, remote.id)
      if (project !== props.projectId) return
      if (selectedApiId.value === remote.id || String(selectedId.value).includes(remote.id)) {
        selected.value = null
        selectedId.value = ''
        await kimi.closeSession()
      }
      await loadSessions()
    } catch (failure) {
      notice.value = errorMessage(failure)
    }
    return
  }
  if (frame.change === 'created') {
    if (remoteBelongsHere(remote)) scheduleRemoteRefresh()
    return
  }
  try {
    const rowId = await api.applyRemoteChat(project, remote)
    if (project !== props.projectId) return
    scheduleListRefresh()
    if (!rowId) return
    if (selectedId.value === rowId && selected.value) {
      selected.value = {
        ...selected.value,
        title: remote.title || selected.value.title,
        is_archived: remote.archived ? 1 : 0
      }
    }
  } catch {
    if (project === props.projectId && remoteBelongsHere(remote)) scheduleRemoteRefresh()
  }
}

function scheduleRemoteRefresh(milliseconds = 700) {
  const project = props.projectId
  clearTimeout(remoteTimer)
  remoteTimer = setTimeout(() => {
    if (project !== props.projectId || !viewActive.value) return
    const wait = Math.max(0, 4000 - (Date.now() - lastRemoteRefresh))
    if (wait > 0) {
      scheduleRemoteRefresh(wait + 60)
      return
    }
    lastRemoteRefresh = Date.now()
    refreshIndex().catch(failure => { notice.value = errorMessage(failure) })
  }, milliseconds)
}

function scheduleListRefresh(milliseconds = 350) {
  if (remoteListTimer) return
  remoteListTimer = setTimeout(() => {
    remoteListTimer = null
    if (!viewActive.value) return
    loadSessions({ silent: true }).catch(() => {})
  }, milliseconds)
}

function canDelete(session) {
  if (!session) return false
  return session.source === activeSource.value && session.agent_kind === 'main' && Boolean(kimi.status?.authenticated)
}

function openDelete(session, targets = null) {
  closeSessionMenu(false)
  const rows = Array.isArray(targets) && targets.length ? targets : [session]
  deleteTargets.value = rows.filter(Boolean)
  deleteError.value = ''
  deletePending.value = false
  deleteDialog.value?.showModal()
}

function closeDelete() {
  if (deletePending.value) return
  deleteDialog.value?.close()
  deleteTargets.value = []
  deleteError.value = ''
}

async function saveDelete() {
  const targets = deleteTargets.value.filter(Boolean)
  if (!targets.length || deletePending.value) return
  deletePending.value = true
  deleteError.value = ''
  const deletedIds = []
  const failed = []
  for (const target of targets) {
    const apiId = String(target.source_session_id || String(target.id || '').replace(/^(kimi|opencode):/, ''))
    try {
      if (target.source === activeSource.value && target.agent_kind === 'main' && apiId && !apiId.includes(':')) {
        await kimi.deleteSession(apiId)
        await api.forgetChatSource(props.projectId, apiId)
      } else {
        await api.deleteChat(props.projectId, target.id)
      }
      deletedIds.push(target.id)
    } catch (failure) {
      failed.push({ target, message: errorMessage(failure) })
    }
  }
  const deletedSet = new Set(deletedIds)
  if (failed.length) {
    deleteTargets.value = failed.map(item => item.target)
    deleteError.value = failed[0].message
  } else {
    deleteDialog.value?.close()
    deleteTargets.value = []
  }
  if (deletedSet.has(selectedId.value)) {
    selectedId.value = ''
    selected.value = null
    await kimi.closeSession()
  }
  selectedIds.value = selectedIds.value.filter(id => !deletedSet.has(id))
  if (deletedIds.length) await loadSessions()
  if (deletedIds.length && !failed.length) showToast(deletedIds.length > 1 ? `已删除 ${deletedIds.length} 个对话` : '对话已删除')
  deletePending.value = false
}

function canFork(session) {
  return Boolean(session?.source === activeSource.value && session?.agent_kind === 'main' && kimi.status?.authenticated)
}

async function undoTurn() {
  if (busyNow.value) { notice.value = '正在运行中，无法撤回'; return }
  const lastUser = [...transcript.value].reverse().find(item => item.type === 'user' && item.message)
  const turnId = String(lastUser?.message?.metadata?.turnId || '')
  try {
    const result = await kimi.undo(turnId)
    const removed = new Set((result?.removed_turn_ids?.length ? result.removed_turn_ids : [turnId]).filter(Boolean).map(String))
    if (selected.value && removed.size) {
      const messages = selected.value.messages || []
      const kept = messages.filter(message => !removed.has(String(message.metadata?.turnId || '')))
      if (kept.length !== messages.length) selected.value = { ...selected.value, messages: kept }
    }
    const msgMeta = lastUser?.message?.metadata || {}
    const fallbackDraft = {
      text: String(lastUser?.message?.content || ''),
      attachments: (Array.isArray(msgMeta.attachments) ? msgMeta.attachments : []).map(a => ({
        ...a,
        fileId: a.fileId || a.file_id || '',
        previewUrl: a.previewUrl || a.src || ''
      })).filter(a => a.fileId),
      plugin: msgMeta.plugin || null,
      plugins: Array.isArray(msgMeta.plugins) ? msgMeta.plugins : []
    }
    const rDraft = result?.restoredDraft
    const draft = rDraft && (rDraft.text || rDraft.attachments?.length || rDraft.plugin) ? rDraft : fallbackDraft
    if (draft.text || draft.attachments.length || draft.plugin) {
      await nextTick()
      composerRef.value?.restoreDraft?.(draft)
    }
    showToast('已撤回上一轮，文字、评论、附件与插件已放回输入框')
    // 索引同步（要重新拉整条 OpenCode 会话）和取新历史都放到后台，不阻塞撤回反馈
    const projectId = props.projectId
    refreshIndex().then(async () => {
      const id = selectedId.value
      if (!id || projectId !== props.projectId) return
      const session = await api.getChat(projectId, id, { tail: true, limit: 800 }).catch(() => null)
      if (!session || selectedId.value !== id || projectId !== props.projectId) return
      selectedHiddenEarlier.value = Number(session?.hidden_earlier) || 0
      selected.value = session
    }).catch(() => {})
  } catch (failure) {
    notice.value = errorMessage(failure)
  }
}

async function toggleSideChat() {
  if (kimi.sideVisible) {
    await kimi.closeSide()
    return
  }
  try {
    await kimi.startSideChat()
  } catch (failure) {
    notice.value = errorMessage(failure)
  }
}

const HUB_WB_OPEN_KEY = 'bong:hub-ai-workbench-open'
const HUB_WB_WIDTH_KEY = 'bong:hub-ai-workbench-width'
const hubWbOpen = ref((() => {
  try { return localStorage.getItem(HUB_WB_OPEN_KEY) === '1' } catch { return false }
})())
const hubWbVisited = ref(hubWbOpen.value)
const hubWbWidth = ref((() => {
  try {
    const saved = Number(localStorage.getItem(HUB_WB_WIDTH_KEY))
    if (Number.isFinite(saved) && saved >= 360) return Math.min(1200, Math.round(saved))
  } catch { /* ignore */ }
  return Math.max(420, Math.min(680, Math.round(window.innerWidth * 0.44)))
})())
const hubWbResizing = ref(false)
const hubWbVisible = computed(() => props.globalMode && hubWbOpen.value && hubNavVisible.value && viewActive.value && route.name === 'HubAi')

watch(hubWbOpen, value => {
  try { localStorage.setItem(HUB_WB_OPEN_KEY, value ? '1' : '0') } catch { /* ignore */ }
})
watch(hubWbVisible, value => { if (!value) hideHubWbCloseTip() })
watch(hubWbWidth, value => {
  try { localStorage.setItem(HUB_WB_WIDTH_KEY, String(value)) } catch { /* ignore */ }
})

function openHubWorkbenchPanel() {
  if (!props.globalMode) return
  hubWbVisited.value = true
  hubWbOpen.value = true
  if (props.hubTab !== 'chat') emit('update:hubTab', 'chat')
}
const hubWbCollapseBtn = ref(null)
const hubWbCloseTipEl = ref(null)
const hubWbCloseTip = ref({ visible: false, top: 0, left: 0 })

async function showHubWbCloseTip() {
  const btn = hubWbCollapseBtn.value
  if (!btn) return
  const rect = btn.getBoundingClientRect()
  hubWbCloseTip.value = {
    visible: true,
    top: Math.round(rect.bottom + 8),
    left: Math.max(8, Math.round(rect.right - 190))
  }
  await nextTick()
  if (!hubWbCloseTip.value.visible || !hubWbCloseTipEl.value || !hubWbCollapseBtn.value) return
  const r2 = hubWbCollapseBtn.value.getBoundingClientRect()
  hubWbCloseTip.value = {
    visible: true,
    top: Math.round(r2.bottom + 8),
    left: Math.max(8, Math.round(r2.right - hubWbCloseTipEl.value.offsetWidth))
  }
}
function hideHubWbCloseTip() {
  if (hubWbCloseTip.value.visible) hubWbCloseTip.value = { ...hubWbCloseTip.value, visible: false }
}
function onHubWbCollapseClick() {
  hideHubWbCloseTip()
  closeHubWorkbench()
}
function onHubWbShortcutKeydown(event) {
  if (!props.globalMode || !viewActive.value || route.name !== 'HubAi') return
  if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.altKey) return
  if (String(event.key || '').toLowerCase() !== 'b') return
  if (document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')) return
  event.preventDefault()
  event.stopPropagation()
  hideHubWbCloseTip()
  toggleHubWorkbench()
}

function closeHubWorkbench() { hideHubWbCloseTip(); hubWbOpen.value = false }
function toggleHubWorkbench() { if (hubWbOpen.value) closeHubWorkbench(); else openHubWorkbenchPanel() }

function startHubWbResize(event) {
  if (event.button !== 0) return
  const panel = event.currentTarget?.closest?.('.bp-hub-wb-panel')
  const host = panel?.parentElement
  if (!host) return
  event.preventDefault()
  const startX = event.clientX
  const startWidth = hubWbWidth.value
  const zoom = Number.parseFloat(window.getComputedStyle(host).zoom) || 1
  const hostWidth = host.getBoundingClientRect().width / zoom
  const maxWidth = Math.max(360, Math.min(Math.round(hostWidth * 0.78), hostWidth - 320))
  hubWbResizing.value = true
  const onMove = moveEvent => {
    hubWbWidth.value = Math.max(360, Math.min(maxWidth, Math.round(startWidth - (moveEvent.clientX - startX) / zoom)))
  }
  const onUp = () => {
    hubWbResizing.value = false
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('pointercancel', onUp)
  }
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
  window.addEventListener('pointercancel', onUp)
}

async function openHubLocalFile(file) {
  openHubWorkbenchPanel()
  const result = await workbench.open(0, file)
  if (result === 'limit') notice.value = '工作台最多同时打开 24 个标签，请先关闭一个'
  else if (result === 'invalid') notice.value = '这个文件不能在工作台打开'
  return result
}

function toHubLocalRef(file, fallbackPath = '') {
  const raw = String(file?.absolute || (String(file?.path || '').startsWith('/') ? file.path : '') || fallbackPath || '')
  if (!raw || !raw.startsWith('/')) return null
  return { type: 'local', path: raw, name: file?.name || undefined, kind: file?.kind }
}

function onHubOpenWebRequest(event) {
  if (!props.globalMode || !viewActive.value) return
  const url = String(event?.detail?.url || '')
  if (!url) return
  event.preventDefault()
  openWebPage(url)
}

function forkCurrent() {
  if (selected.value) openFork(selected.value)
  else notice.value = `先选择一条要分叉的 ${kernelLabel.value} 对话`
}

function openFork(session, options = {}) {
  closeSessionMenu(false)
  forkTarget.value = session
  forkBefore.value = String(options.before || '')
  forkDraft.value = `Fork: ${String(session?.title || '对话').slice(0, 190)}`
  forkError.value = ''
  forkPending.value = false
  forkDialog.value?.showModal()
  nextTick(() => forkInput.value?.focus())
}

function forkFromTurn(entry) {
  if (!selected.value || !entry) return
  if (!canFork(selected.value)) { notice.value = `先打开一条可分支的 ${kernelLabel.value} 对话`; return }
  openFork(selected.value, { before: entry.before })
}

function closeFork() {
  if (forkPending.value) return
  forkDialog.value?.close()
  forkTarget.value = null
  forkBefore.value = ''
  forkError.value = ''
}

async function saveFork() {
  const title = forkDraft.value.trim()
  if (!title) { forkError.value = '请输入标题'; return }
  const target = forkTarget.value
  if (!target || forkPending.value) return
  const apiId = target.source_session_id || String(target.id || '').replace(/^(kimi|opencode):/, '')
  if (!apiId || apiId.includes(':')) { forkError.value = '这条对话不能分叉'; return }
  forkPending.value = true
  forkError.value = ''
  try {
    const created = await kimi.fork(apiId, title, forkBefore.value)
    forkDialog.value?.close()
    forkTarget.value = null
    forkBefore.value = ''
    let row = null
    if (created?.chat_row_id) {
      await loadSessions()
      row = sessions.value.find(item => item.id === created.chat_row_id) || null
      if (row) {
        draftMode.value = false
        pendingSessionApiId.value = ''
        await openSession(row.id, true)
      }
    }
    if (!row) row = await selectByApiId(created?.id, 3)
    if (!row) notice.value = '分叉已创建，但索引尚未更新，请稍后刷新'
  } catch (failure) {
    forkError.value = errorMessage(failure)
  } finally {
    forkPending.value = false
  }
}

function openSearch() {
  searchDialogOpen.value = true
}
async function onSearchOpenSession(row) {
  searchDialogOpen.value = false
  if (!row?.id || !viewActive.value) return
  if (props.globalMode) emit('update:hubTab', 'chat')
  statusFilter.value = row.is_archived ? 'done' : 'active'
  query.value = ''
  await loadSessions({ silent: true }).catch(() => {})
  if (!viewActive.value) return
  await openSession(row.id, true)
}
function onSearchOpenProject(project) {
  searchDialogOpen.value = false
  if (!project?.id) return
  router.push({ name: 'Project', params: { id: Number(project.id), section: 'assets' } }).catch(() => {})
}

onActivated(() => {
  viewActive.value = true
  acquireChatView()
  if (selected.value && selected.value.source !== activeSource.value) {
    selectedId.value = ''
    selected.value = null
    selectedIds.value = []
    selectionAnchorId.value = ''
  }
  if (boundProject !== props.projectId) return
  if (selectedId.value) restoreThreadPosition(selectedId.value, { bottom: sessionIsRunning(selected.value) })
  kimi.clearProjectAlert(props.projectId)
  Promise.resolve(maybeStartRequestedDraft()).catch(failure => { notice.value = errorMessage(failure) })
  refreshOnActivate().catch(() => {})
})

async function refreshOnActivate() {
  const project = props.projectId
  const modeChanged = await syncViewKernel()
  if (project !== props.projectId || !viewActive.value) return
  if (modeChanged) {
    selectedIds.value = []
    selectionAnchorId.value = ''
    if (selected.value && selected.value.source !== activeSource.value) {
      selectedId.value = ''
      selected.value = null
    }
  }
  if (chatMode.value === 'opencode' && !draftMode.value && Date.now() - lastRemoteSync > 30000) {
    lastRemoteSync = Date.now()
    await api.kimi.syncSessions?.().catch(() => {})
  }
  if (project !== props.projectId || !viewActive.value) return
  await loadSessions({ silent: true })
  if (project !== props.projectId || !viewActive.value) return
  if (draftMode.value) {
    if (pendingSessionApiId.value) {
      const apiId = pendingSessionApiId.value
      const row = findSessionByApiId(apiId)
      if (row) {
        draftMode.value = false
        pendingSessionApiId.value = ''
        await openSession(row.id, true).catch(() => {})
        return
      }
      if (kimi.status?.authenticated && String(kimi.sessionId || '') !== String(apiId)) {
        await kimi.openSession(apiId, { hasHistory: true }).catch(() => {})
      }
      if (!kimi.busy) scheduleSettle(600)
      return
    }
    await ensureDraftOwned().catch(() => {})
    return
  }
  if (!selectedId.value) {
    const row = findSessionByApiId(kimi.sessionId) || firstSession()
    if (row) await openSession(row.id)
    return
  }
  if (selectedId.value) {
    const apiId = selectedApiId.value
    const row = sessions.value.find(item => item.id === selectedId.value)
    const stamp = String(row?.updated_at || '')
    const stale = Boolean(stamp && stamp !== selectedStamp)
    if (modeChanged || stale || !selected.value || (apiId && kimi.sessionId !== apiId) || !kimi.messages.length) {
      await openSession(selectedId.value, true, { silent: true }).catch(() => {})
    }
  }
}

function clearViewTimers() {
  settleQueued = false
  clearTimeout(settleTimer); settleTimer = null
  clearTimeout(remoteTimer); remoteTimer = null
  clearTimeout(remoteListTimer); remoteListTimer = null
  clearTimeout(indexTimer); indexTimer = null
  clearTimeout(chatIndexTimer); chatIndexTimer = null
  clearTimeout(searchTimer); searchTimer = null
  clearTimeout(listTimer); listTimer = null
  clearTimeout(switchTimer); switchTimer = null
  clearTimeout(copyTimer); copyTimer = null
  clearTimeout(noticeTimer); noticeTimer = null
  clearTimeout(imageNoticeTimer); imageNoticeTimer = null
  clearTimeout(toastTimer); toastTimer = null
  toast.value = ''
  copiedKey.value = ''
  for (const timer of createdRefreshTimers) clearTimeout(timer)
  createdRefreshTimers = []
}

onDeactivated(() => {
  if (draftMode.value && kimi.draft.active && kimi.draft.owner === draftOwnerId) {
    draftSnapshot.value = {
      cwd: kimi.draft.cwd,
      roots: Array.isArray(kimi.draft.roots) ? [...kimi.draft.roots] : [],
      model: kimi.draft.model,
      thinking: kimi.draft.thinking,
      permissionMode: kimi.draft.permissionMode,
      planMode: kimi.draft.planMode,
      swarmMode: kimi.draft.swarmMode
    }
  }
  viewActive.value = false
  sessionToken += 1
  projectToken += 1
  cancelRestoreThreadPosition()
  clearViewTimers()
  detailLoading.value = false
  transcriptSwitch.value = false
  listSwitch.value = false
  releaseChatView()
})
onMounted(async () => {
  document.addEventListener('pointerdown', onDocumentPointerDown)
  document.addEventListener('keydown', onDocumentKeydown)
  window.addEventListener('resize', closeQuickSwitchOnResize)
  document.addEventListener('copy', handleThreadCopy)
  document.addEventListener('selectionchange', onThreadSelectionChange)
  window.addEventListener(QUOTE_CHAT_EVENT, onWorkbenchQuote)
  window.addEventListener('bp:hub-open-web', onHubOpenWebRequest)
  document.addEventListener('keydown', onHubWbShortcutKeydown)
  window.addEventListener('scroll', hideHubWbCloseTip, true)
  document.addEventListener('keydown', handleDocumentCopyKey)
  document.addEventListener('keydown', onChatZoomKey)
  thread.value?.addEventListener('wheel', onThreadWheel, { passive: false })
  threadResizeObserver = new ResizeObserver(() => keepThreadPinned())
  if (thread.value) threadResizeObserver.observe(thread.value)
  if (transcriptRef.value) threadResizeObserver.observe(transcriptRef.value)
  offKimiFrame = kimi.onFrame(onKimiFrame)
  offChatIndex = api.onChatIndex?.(result => {
    clearTimeout(chatIndexTimer)
    chatIndexTimer = setTimeout(async () => {
      if (!viewActive.value) return
      await loadSessions({ silent: true }).catch(() => {})
      kimi.refreshRunningProjects?.()
      const syncedIds = Array.isArray(result?.syncedIds) ? result.syncedIds : []
      const currentId = selectedId.value
      if (currentId && syncedIds.includes(currentId) && !draftMode.value && !chatWorkInFlight()) {
        await openSession(currentId, true, { silent: true }).catch(() => {})
      }
      if (result?.updated) scheduleIndexRefresh()
    }, 400)
  })
  await syncViewKernel()
  acquireChatView()
  await loadKimiRoots()
  await loadSessions()
  const initialRow = findSessionByApiId(kimi.sessionId) || firstSession()
  if (initialRow) await openSession(initialRow.id)
  scanChats(false)
})
onBeforeUnmount(() => {
  thread.value?.removeEventListener('wheel', onThreadWheel)
  viewActive.value = false
  releaseChatView()
  document.removeEventListener('pointerdown', onDocumentPointerDown)
  document.removeEventListener('keydown', onDocumentKeydown)
  window.removeEventListener('resize', closeQuickSwitchOnResize)
  document.removeEventListener('copy', handleThreadCopy)
  document.removeEventListener('selectionchange', onThreadSelectionChange)
  window.removeEventListener(QUOTE_CHAT_EVENT, onWorkbenchQuote)
  window.removeEventListener('bp:hub-open-web', onHubOpenWebRequest)
  document.removeEventListener('keydown', onHubWbShortcutKeydown)
  window.removeEventListener('scroll', hideHubWbCloseTip, true)
  document.removeEventListener('keydown', handleDocumentCopyKey)
  document.removeEventListener('keydown', onChatZoomKey)
  clearTimeout(searchTimer)
  clearTimeout(chatIndexTimer)
  clearTimeout(copyTimer)
  clearTimeout(settleTimer)
  clearTimeout(remoteTimer)
  clearTimeout(indexTimer)
  clearTimeout(tokenTimer)
  clearTimeout(switchTimer)
  clearTimeout(listTimer)
  clearTimeout(noticeTimer)
  if (streamingMarkdownTimer) { clearTimeout(streamingMarkdownTimer); streamingMarkdownTimer = null }
  noticeTimer = null
  for (const timer of createdRefreshTimers) clearTimeout(timer)
  createdRefreshTimers = []
  threadResizeObserver?.disconnect()
  threadResizeObserver = null
  offKimiFrame?.()
  offKimiFrame = null
  offChatIndex?.()
  offChatIndex = null
  if (!activeChatViews.size) kimi.closeSession()
  clearTimeout(jumpCloseTimer)
  cancelAnimationFrame(jumpFrame)
  cancelComment()
  if (selectionRaf) { cancelAnimationFrame(selectionRaf); selectionRaf = 0 }
})
watch(() => props.projectId, async (id, previous) => {
  if (!id || id === previous) return
  const token = ++projectToken
  ++activeKernelSwitchToken
  boundProject = id
  composerRef.value?.flushDraft?.()
  closeSessionMenu(false)
  closeQuickSwitch()
  selectedId.value = ''
  selected.value = null
  selectedIds.value = []
  selectionAnchorId.value = ''
  draftMode.value = false
  pendingSessionApiId.value = ''
  sessions.value = []
  notice.value = ''
  statusFilter.value = 'active'
  kimi.stopDraftSession?.()
  const nextMode = readChatMode(id)
  chatMode.value = nextMode
  persistChatMode(id, nextMode)
  if (nextMode !== kimi.kernelMode) {
    await kimi.setKernelMode?.(nextMode)
    if (token !== projectToken) return
    await api.kimi.setMode?.(nextMode).catch(() => {})
    if (token !== projectToken) return
    await kimi.refreshStatus(true).catch(() => {})
  } else {
    await api.kimi.setMode?.(nextMode).catch(() => {})
    if (token !== projectToken) return
    await kimi.closeSession()
  }
  if (token !== projectToken) return
  await loadKimiRoots()
  if (token !== projectToken) return
  await loadSessions()
  if (token !== projectToken) return
  if (firstSession()) await openSession(firstSession().id)
  if (token !== projectToken) return
  scanChats(false)
})
watch(() => props.projectId, () => closeEmojiPicker())
watch(() => kimi.status?.authenticated, authenticated => {
  if (!authenticated) return
  const session = selected.value
  if (session?.source === activeSource.value && session?.agent_kind === 'main' && session?.source_session_id) {
    kimi.openSession(session.source_session_id, { hasHistory: Boolean(session.messages?.length) }).catch(failure => {
      notice.value = errorMessage(failure)
    })
  }
})
// 只关心「还没拿到 media URL 的图片」：普通文本消息的流式刷新不触发深度遍历（原来 deep watch 每次
// flush 都深度遍历 2000+ 条消息，只为找图片）。
const pendingImageRequests = computed(() => {
  const sessionKey = activeMediaSession.value
  if (!sessionKey) return ''
  const missing = []
  const scan = rows => {
    for (const message of rows || []) {
      const images = message?.metadata?.images
      if (!Array.isArray(images) || !images.length) continue
      for (const image of images) {
        const fileId = imageFileId(image)
        if (!fileId || image.src || kimi.mediaUrlFor(fileId, image.name, sessionKey)) continue
        missing.push(`${fileId}\u0000${String(image.name || '')}`)
      }
    }
  }
  scan(kimi.messages)
  scan(selected.value?.messages)
  return missing.join('\n')
})
watch(pendingImageRequests, value => {
  if (!value) return
  const sessionKey = activeMediaSession.value
  if (!sessionKey) return
  for (const line of value.split('\n')) {
    const [fileId, name = ''] = line.split('\u0000')
    kimi.mediaUrl(fileId, name, sessionKey).catch(() => {})
  }
}, { immediate: true })
watch(() => kimi.error, (value, previous) => {
  if (value) {
    if (!kimi.errorNotice) notice.value = value
    return
  }
  if (previous && notice.value === previous) notice.value = ''
})
watch(transcriptRef, (element, previous) => {
  if (previous) threadResizeObserver?.unobserve(previous)
  if (element) threadResizeObserver?.observe(element)
}, { flush: 'post' })
</script>

<template>
  <div class="bp-chat" :class="{ 'is-rail-collapsed': railCollapsed, 'is-global-mode': globalMode }" :style="{ '--bp-chat-zoom': chatZoom }" @wheel="onChatZoomWheel" @dragstart="handleChatDragStart">
    <div class="bp-chat-left">
      <aside class="bp-chat-rail" :inert="railCollapsed" :aria-hidden="railCollapsed ? 'true' : undefined">
        <div class="bp-chat-new-row">
          <button type="button" class="bp-chat-new-session" :disabled="!kimi.status?.authenticated" :title="`新建 ${kernelLabel} 对话`" :aria-label="`新建 ${kernelLabel} 对话`" @click="beginDraft">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>
            <span>新对话</span>
          </button>
          <KimiStatusBadge v-if="!CHAT_OPENCODE_ONLY && chatMode === 'kimi'" @login="openKimiSettings()" />
          <button type="button" class="bp-chat-search-toggle" data-tooltip="搜索对话 (⌘K)" aria-label="搜索对话" @click="openSearch">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="11" cy="11" r="6"/><path d="m16 16 4 4"/></svg>
          </button>
          <button v-if="!CHAT_OPENCODE_ONLY && chatMode === 'kimi'" type="button" class="bp-chat-refresh" :class="{ spinning: scanning }" :disabled="scanning" data-tooltip="重新扫描对话" aria-label="重新扫描对话" @click="scanChats(true)">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M20 11a8 8 0 1 0-2.3 6.3M20 5v6h-6"/></svg>
          </button>
          <button v-if="!CHAT_OPENCODE_ONLY" type="button" class="bp-chat-mode-toggle" :data-tooltip="chatMode === 'kimi' ? '切换到 AI' : '切换到 Kimi 对话'" :aria-label="chatMode === 'kimi' ? '切换到 AI' : '切换到 Kimi 对话'" @click="setChatMode(chatMode === 'kimi' ? 'opencode' : 'kimi')">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="7.2" y="3.6" width="9.6" height="16.8" rx="4.8"/><circle cx="12" cy="8" r="2.1" fill="currentColor" stroke="none"/></svg>
          </button>
          <button v-if="!globalMode" type="button" class="bp-chat-settings-toggle" title="设置" aria-label="设置" @click="openKimiSettings()">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/></svg>
          </button>
        </div>
        <nav v-if="globalMode" class="bp-hub-side-nav" aria-label="AI 模块导航">
          <button v-for="item in HUB_NAV_ITEMS" :key="item.id" type="button" class="bp-hub-nav-item" :class="{ active: hubTab === item.id }" :aria-current="hubTab === item.id ? 'page' : undefined" @click="selectHubTab(item.id)">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path v-for="(d, i) in item.paths" :key="i" :d="d" /></svg>
            <span>{{ item.label }}</span>
          </button>
        </nav>
        <div v-if="!globalMode" class="bp-chat-status-tabs" role="tablist" :aria-label="`${kernelLabel} 对话状态`">
          <span class="bp-chat-tabs-thumb" :style="{ transform: tabIndex === 1 ? 'translateX(calc(100% + 2px))' : 'none' }" aria-hidden="true"></span>
          <button v-for="item in [{ id: 'active', label: '进行中' }, { id: 'done', label: '已完成' }]" :key="item.id" type="button" role="tab" :aria-selected="statusFilter === item.id" :class="{ active: statusFilter === item.id }" @click="setStatusFilter(item.id)">{{ item.label }}</button>
        </div>
      </aside>

      <section class="bp-chat-list-card" aria-label="对话列表">
        <div v-if="globalMode" class="bp-chat-status-tabs bp-hub-status-tabs" role="tablist" :aria-label="`${kernelLabel} 对话状态`">
          <span class="bp-chat-tabs-thumb" :style="{ transform: tabIndex === 1 ? 'translateX(calc(100% + 2px))' : 'none' }" aria-hidden="true"></span>
          <button v-for="item in [{ id: 'active', label: '进行中' }, { id: 'done', label: '已完成' }]" :key="item.id" type="button" role="tab" :aria-selected="statusFilter === item.id" :class="{ active: statusFilter === item.id }" @click="setStatusFilter(item.id)">{{ item.label }}</button>
        </div>
        <div class="bp-chat-list" :class="{ 'has-multi-selection': selectedIds.length > 1, 'is-switching': listSwitch, 'from-left': listSwitchFrom === 'left' }" @dragover="onProjListDragOver" @dragleave="onProjListDragLeave" @drop="onProjListDrop">
          <template v-for="entry in sidebarEntries" :key="entry.key">
          <button v-if="entry.kind === 'section'" type="button" class="bp-hub-side-sec" :aria-expanded="!entry.collapsed" @click="toggleHubSidebarSection(entry.sectionKey)">
            <span>{{ entry.label }}</span>
            <svg :class="{ collapsed: entry.collapsed }" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
          </button>
          <button v-else-if="entry.kind === 'folder'" type="button" class="bp-hub-side-folder" :class="{ collapsed: entry.collapsed }" :title="entry.cwd" :aria-expanded="!entry.collapsed" @click="toggleHubSidebarSection(entry.sectionKey)" @contextmenu.prevent="openHubFolderMenu(entry, $event)">
            <svg class="bp-hub-side-folder-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-10z"/></svg>
            <span class="bp-hub-side-folder-name">{{ entry.label }}</span>
            <svg v-if="hubPinnedFolders.has(entry.cwd)" class="bp-hub-folder-pin-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-label="已置顶" title="已置顶"><path d="m15 4 5 5-3 1-4 4-1 3-3-3 3-1 4-4z"/></svg>
            <svg class="bp-hub-side-folder-caret" :class="{ collapsed: entry.collapsed }" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>
          </button>
          <div v-else-if="entry.kind === 'proj-sep'" class="bp-chat-pin-sep bp-proj-sep" :class="{ 'is-grp-drop-ungroup': entry.isUngroupTarget && projDropIntent?.type === 'ungroup', 'is-grp-drop-header': entry.sectionKey === 'custom-groups' && projDropIntent?.type === 'new-group-from-drop' }" role="separator" :data-proj-sep="entry.sectionKey" :data-ungroup-target="entry.isUngroupTarget ? '1' : undefined">
            <span>{{ entry.isUngroupTarget && projDropIntent?.type === 'ungroup' ? '移出分组' : entry.label }}</span>
            <button v-if="entry.canAdd" type="button" class="bp-proj-sep-add" title="新建分组" aria-label="新建分组" @click.stop="openGroupDialog('create')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg></button>
          </div>
          <div v-else-if="entry.kind === 'custom-group'" class="bp-proj-grp-row" :class="{ 'is-grp-drop': projDropIntent?.type === 'to-group' && projDropIntent.gid === entry.gid, 'is-grp-ins-before': projDropIntent?.type === 'reorder-group' && projDropIntent.targetGid === entry.gid && projDropIntent.before, 'is-grp-ins-after': projDropIntent?.type === 'reorder-group' && projDropIntent.targetGid === entry.gid && !projDropIntent.before }" :data-gid="entry.gid" :title="entry.label" draggable="true" role="button" :aria-expanded="!entry.collapsed" tabindex="0" @click="toggleProjGroupCollapsed(entry.gid)" @keydown.enter.prevent="toggleProjGroupCollapsed(entry.gid)" @keydown.space.prevent="toggleProjGroupCollapsed(entry.gid)" @contextmenu.prevent="openGroupMenu(entry.gid, $event)" @dragstart="onProjGroupDragStart(entry.gid, $event)" @dragend="onProjDragEnd">
            <img v-if="groupEmojiSrc(entry.emoji)" :src="groupEmojiSrc(entry.emoji)" class="bp-proj-grp-emoji" alt="" aria-hidden="true">
            <span v-else-if="entry.emoji" class="bp-proj-grp-emoji-char" aria-hidden="true">{{ entry.emoji }}</span>
            <svg v-else class="bp-proj-grp-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8.2 4.6h10.2a2.4 2.4 0 0 1 2.4 2.4v6.2" opacity=".48"/><path d="M3.2 8.4a2.4 2.4 0 0 1 2.4-2.4h10.2a2.4 2.4 0 0 1 2.4 2.4v7.2a2.4 2.4 0 0 1-2.4 2.4H8l-4.8 2.4v-12z"/><path d="M7.4 11.9h6.4" stroke-width="2"/></svg>
            <span class="bp-proj-grp-name">{{ entry.label }}</span>
            <span v-if="entry.pinned" class="bp-proj-grp-pin" role="img" title="已置顶" aria-label="已置顶"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6.1 15.05A7.3 7.3 0 1 1 9.9 18.26L5.2 20.2Z"/><circle cx="10.2" cy="11" r=".95" fill="currentColor" stroke="none"/><circle cx="14.6" cy="11" r=".95" fill="currentColor" stroke="none"/></svg></span>
            <span v-if="entry.running" class="bp-chat-run-ring" title="组内有对话正在运行"></span>
            <span class="bp-proj-grp-count">{{ entry.count }}</span>
            <svg class="bp-proj-grp-caret" :class="{ collapsed: entry.collapsed }" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>
          </div>
          <template v-else>
          <div v-if="entry.pinSep" class="bp-chat-pin-sep" role="separator"><span>其他对话</span></div>
          <div class="bp-chat-group" :class="{ 'is-hub-child': entry.depth > 0, 'is-proj-grp-child': entry.inProjGroup }">
            <div class="bp-chat-row" :data-sid="entry.group.id" :draggable="!globalMode ? 'true' : undefined" :class="{ active: entry.group.id === selectedId, pinned: entry.group.is_pinned, selected: selectedIds.includes(entry.group.id), 'is-proj-dragging': !globalMode && projDragIds.includes(entry.group.id), 'is-grp-merge': !globalMode && (projDropIntent?.type === 'into-group' || projDropIntent?.type === 'merge-new') && projDropIntent.targetId === entry.group.id, 'is-grp-ins-before': !globalMode && (projDropIntent?.type === 'insert-session' || projDropIntent?.type === 'ungroup-place') && projDropIntent.targetId === entry.group.id && projDropIntent.before, 'is-grp-ins-after': !globalMode && (projDropIntent?.type === 'insert-session' || projDropIntent?.type === 'ungroup-place') && projDropIntent.targetId === entry.group.id && !projDropIntent.before }" @dragstart="onProjRowDragStart(entry.group, $event)" @dragend="onProjDragEnd">
              <button type="button" class="bp-chat-card" :aria-current="entry.group.id === selectedId ? 'true' : undefined" @click="selectSessionRow(entry.group, $event)" @contextmenu.prevent="contextSessionRow(entry.group, $event, $event.currentTarget)">
                <strong :title="entry.group.title"><img v-if="sessionEmojiSrc(entry.group)" class="bp-chat-emoji" :src="sessionEmojiSrc(entry.group)" alt="" aria-hidden="true"><span v-if="entry.group.is_pinned" class="bp-chat-pin" role="img" title="置顶" aria-label="置顶"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.1 15.05A7.3 7.3 0 1 1 9.9 18.26L5.2 20.2Z"/><circle cx="10.2" cy="11" r=".95" fill="currentColor" stroke="none"/><circle cx="14.6" cy="11" r=".95" fill="currentColor" stroke="none"/></svg></span>{{ entry.group.title }}</strong>
                <span class="bp-chat-card-meta">
                  <time>{{ formatRelative(entry.group.updated_at) }}</time>
                  <span v-if="liveState(entry.group)?.key === 'running'" class="bp-chat-run-ring" title="运行中" aria-label="运行中"></span>
                  <span v-else-if="liveState(entry.group)?.key === 'failed'" class="bp-chat-failed">失败</span>
                  <span v-else-if="liveState(entry.group)" class="bp-chat-wait-dot" :title="liveState(entry.group).label" :aria-label="liveState(entry.group).label"></span>
                </span>
              </button>
            </div>
            <button v-if="entry.group.children.length" type="button" class="bp-chat-children-toggle" :aria-expanded="Boolean(expandedParents[entry.group.id])" @click.stop="toggleChildren(entry.group.id)">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path :d="expandedParents[entry.group.id] ? 'm6 14 6-6 6 6' : 'm6 10 6 6 6-6'"/></svg>
              {{ expandedParents[entry.group.id] ? '收起子对话' : `${entry.group.children.length} 个子对话` }}
            </button>
            <div v-if="expandedParents[entry.group.id] && entry.group.children.length" class="bp-chat-children">
              <div v-for="child in entry.group.children" :key="child.id" class="bp-chat-row is-sub" :class="{ active: child.id === selectedId, pinned: child.is_pinned, selected: selectedIds.includes(child.id) }">
                <button type="button" class="bp-chat-card is-sub" :aria-current="child.id === selectedId ? 'true' : undefined" @click="selectSessionRow(child, $event)" @contextmenu.prevent="contextSessionRow(child, $event, $event.currentTarget)">
                  <strong :title="child.title"><img v-if="sessionEmojiSrc(child)" class="bp-chat-emoji" :src="sessionEmojiSrc(child)" alt="" aria-hidden="true"><span v-if="child.is_pinned" class="bp-chat-pin" role="img" title="置顶" aria-label="置顶"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.1 15.05A7.3 7.3 0 1 1 9.9 18.26L5.2 20.2Z"/><circle cx="10.2" cy="11" r=".95" fill="currentColor" stroke="none"/><circle cx="14.6" cy="11" r=".95" fill="currentColor" stroke="none"/></svg></span>{{ child.title }}</strong>
                  <span class="bp-chat-card-meta">
                    <time>{{ formatRelative(child.updated_at) }}</time>
                    <span v-if="liveState(child)?.key === 'running'" class="bp-chat-run-ring" title="运行中" aria-label="运行中"></span>
                    <span v-else-if="liveState(child)?.key === 'failed'" class="bp-chat-failed">失败</span>
                    <span v-else-if="liveState(child)" class="bp-chat-wait-dot" :title="liveState(child).label" :aria-label="liveState(child).label"></span>
                  </span>
                </button>
              </div>
            </div>
          </div>
          </template>
          </template>
          <div v-if="!groupedSessions.length" class="bp-chat-empty-list">
            <p v-if="loading">正在读取对话索引…</p>
            <p v-else-if="query">没有匹配的对话</p>
            <p v-else-if="statusFilter === 'active'">还没有进行中的对话</p>
            <p v-else>还没有已完成的会话</p>
          </div>
        </div>
        <ChatTokenUsage v-if="!globalMode" :project-id="projectId" :refresh-key="tokenRefreshKey" />
      </section>
    </div>

    <button type="button" class="bp-chat-rail-toggle" :title="railCollapsed ? '展开侧栏' : '收起侧栏'" :aria-label="railCollapsed ? '展开侧栏' : '收起侧栏'" :aria-expanded="!railCollapsed" @click="toggleRailCollapsed">
      <svg class="bp-rail-toggle-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m14.5 6-6 6 6 6"/></svg>
      <span class="bp-rail-toggle-label bp-rail-toggle-open">收起</span>
      <span class="bp-rail-toggle-label bp-rail-toggle-close">展开</span>
    </button>

    <section class="bp-chat-main" :class="{ 'is-composer-expanded': composerExpanded, 'is-hub-landing': hubLanding }">
      <button v-if="globalMode && hubLanding && !hubWbOpen" type="button" class="bp-chat-side-btn bp-hub-wb-landing-btn bp-hub-wb-icon-btn" title="打开工作台 (⇧⌘B)" aria-label="打开工作台" :aria-expanded="hubWbOpen" @click="toggleHubWorkbench">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M14.5 4.5v15"/></svg>
      </button>
      <div v-if="kimi.status && !kimi.status.authenticated" class="bp-kimi-auth-strip">
        <span>{{ kimi.status.connected ? `${kernelLabel} 需要配置后才能对话` : (kimi.status.error || `${kernelLabel} 本地服务未启动`) }}</span>
        <button type="button" class="bm-btn bm-btn-primary" @click="openKimiSettings()">{{ kimi.status.connected ? '配置' : '启动本地服务' }}</button>
      </div>
      <header v-if="(selected || draftMode) && !hubLanding && hubNavVisible" class="bp-chat-head">
        <button v-if="railCollapsed" type="button" class="bp-chat-head-new" :disabled="!kimi.status?.authenticated" :title="`新建 ${kernelLabel} 对话`" :aria-label="`新建 ${kernelLabel} 对话`" @click="beginDraft">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
        </button>
        <button v-if="railCollapsed" ref="quickSwitchTriggerRef" type="button" class="bp-chat-head-title" :class="{ active: quickSwitchOpen }" :title="draftMode ? kimi.draft.cwd : (selectedDescription || selected.title)" aria-haspopup="menu" :aria-expanded="quickSwitchOpen" aria-controls="bp-chat-quick-switch" @click.stop="toggleQuickSwitch">
          <img v-if="!draftMode && sessionEmojiSrc(selected)" class="bp-chat-head-emoji" :src="sessionEmojiSrc(selected)" alt="" aria-hidden="true">
          <span>{{ draftMode ? '新对话' : selected.title }}</span>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
        </button>
        <h2 v-else :title="draftMode ? kimi.draft.cwd : (selectedDescription || selected.title)"><img v-if="!draftMode && sessionEmojiSrc(selected)" class="bp-chat-head-emoji" :src="sessionEmojiSrc(selected)" alt="" aria-hidden="true">{{ draftMode ? '新对话' : selected.title }}</h2>
        <button v-if="canChat && !draftMode && !globalMode" type="button" class="bp-chat-side-btn" :class="{ active: kimi.sideVisible, 'is-running': kimi.sideVisible && kimi.sideBusy }" :title="kimi.sideVisible ? (kimi.sideBusy ? '侧边聊天进行中 · 点击收起' : '关闭侧边聊天') : '打开侧边聊天'" @click="toggleSideChat">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 6h10a3 3 0 0 1 3 3v2a3 3 0 0 1-3 3H8l-4 4V6Z"/><path d="M20 8v8a2 2 0 0 1-2 2h-3"/></svg>
          <span>侧边聊天</span>
          <i v-if="kimi.sideVisible && kimi.sideBusy" class="bp-chat-side-live" aria-label="进行中"></i>
        </button>
        <button v-if="globalMode && !hubWbOpen" type="button" class="bp-chat-side-btn bp-hub-wb-toggle-btn bp-hub-wb-icon-btn" title="打开工作台 (⇧⌘B)" aria-label="打开工作台" :aria-expanded="hubWbOpen" @click="toggleHubWorkbench">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M14.5 4.5v15"/></svg>
        </button>
        <p v-if="selected && !draftMode && selected.parent_id" class="bp-chat-parent">子对话 · {{ parentTitle(selected.parent_id) }}</p>
      </header>
      <div v-if="notice && hubNavVisible" class="bp-error bp-chat-notice" role="alert">
        <span>{{ notice }}</span>
        <button type="button" class="bp-chat-notice-close" aria-label="关闭提示" @click="notice = ''">×</button>
      </div>
      <nav v-if="(selected || draftMode) && !hubLanding && hubNavVisible && jumpMarks.length > 1" class="bp-chat-jumps" aria-label="快速跳转消息" @pointerenter="openJumpPanel" @pointerleave="scheduleCloseJumpPanel">
        <button v-for="(mark, index) in jumpMarks" :key="mark.seq" type="button" class="bp-chat-jump" :class="{ active: mark.seq === activeJumpSeq, 'is-focus': jumpFocusIndex === index }" :style="jumpBarStyle(index)" :aria-label="mark.label || '跳转到消息'" @pointerenter="jumpHoverIndex = index; jumpHoverSeq = 0" @click="jumpToSeq(mark.seq)"></button>
        <div v-if="jumpPanelOpen" ref="jumpPanelRef" class="bp-chat-jump-panel" role="menu" aria-label="跳转到消息" @wheel.stop @pointerenter="jumpHoverSeq = 0" @pointerleave="jumpHoverSeq = 0">
          <button v-for="(mark, index) in jumpMarks" :key="`p-${mark.seq}`" type="button" role="menuitem" class="bp-chat-jump-item" :class="{ 'is-active': mark.seq === activeJumpSeq, 'is-preview': index === jumpFocusIndex }" :title="mark.label" @pointerenter="jumpHoverSeq = mark.seq" @click="jumpToSeq(mark.seq)">{{ mark.label || '消息' }}</button>
        </div>
      </nav>
      <div v-show="!hubLanding && hubNavVisible" class="bp-chat-thread-wrap">
        <div ref="thread" class="bp-chat-thread" :class="{ 'is-switching': transcriptSwitch, 'from-left': threadSwitchFrom === 'left', 'is-scrolled': threadScrolled }" @scroll.passive="onThreadScroll" @wheel.passive="cancelRestoreThreadPosition" @pointerdown="cancelRestoreThreadPosition" @click="handleThreadClick" @copy="handleThreadCopy" @contextmenu.prevent="openThreadMenu">
          <div v-if="selected || draftMode" ref="transcriptRef" class="bp-chat-transcript" :style="{ '--bp-chat-user-tint': userTint, '--bp-chat-link': linkTint }">
            <div v-if="earlierLoading" class="bp-chat-load-earlier" role="status" aria-live="polite">
              <span class="bp-chat-load-earlier-hint">正在载入更早的消息…</span>
            </div>
            <template v-for="item in transcript" :key="item.key">
              <article v-if="item.type === 'user'" class="bp-chat-msg bp-chat-user" :class="{ 'is-chip-only': !item.message.content && !item.message.metadata.images?.length }" :data-key="item.key" :data-jump-seq="item.message.seq">
                <div v-if="userFileAttachments(item.message).length || userSkills(item.message).length || userPluginBadge(item.message) || item.message.content || item.message.metadata.images?.length" class="bp-chat-user-card">
                  <div v-if="userFileAttachments(item.message).length" class="bp-chat-user-pills">
                    <span v-for="(file, index) in userFileAttachments(item.message)" :key="`file-${index}`" class="bp-chat-user-pill is-file" :title="file.name">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21.4 11.05 12.25 20.2a5.5 5.5 0 0 1-7.78-7.78l9.19-9.19a3.67 3.67 0 0 1 5.19 5.19l-9.2 9.19a1.83 1.83 0 0 1-2.59-2.59l8.49-8.49"/></svg>
                      <span class="bp-chat-user-pill-text">{{ file.name }}</span>
                    </span>
                  </div>
                  <div v-if="item.message.content || item.message.metadata.images?.length" class="bp-chat-user-content" :class="{ 'is-collapsed': isLongUser(item.message) && !expandedUsers[item.message.seq] }">
                    <div v-if="item.message.content" :id="`user-content-${item.message.seq}`" class="bp-chat-user-text">
                      <template v-for="(segment, segmentIndex) in userMessageSegments(item.message)" :key="segmentIndex">
                        <span v-if="segment.type === 'text'">{{ segment.text }}</span>
                        <span v-else-if="segment.type === 'skill'" class="bp-chat-user-inline-skill" :title="`技能 · ${segment.skill.name}`">
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 4.5h9.2a2.3 2.3 0 0 1 2.3 2.3v10.4a2.3 2.3 0 0 1-2.3 2.3H6.5a2 2 0 0 1-2-2V6.5a2 2 0 0 1 2-2Z"/><path d="M8.2 9h5.6M8.2 12.4h5.6M8.2 15.8h3.4"/><path d="M6.5 4.5v14.9"/></svg>
                          <span class="bp-chat-user-pill-text">{{ segment.skill.name }}</span>
                        </span>
                        <span v-else-if="segment.type === 'plugin'" class="bp-chat-user-inline-skill is-plugin" :title="`已调用插件 · ${segment.plugin.label}`">
                          <PluginGlyph :icon="segment.plugin.icon || ''" :kind="pluginGlyphKind(segment.plugin.packageName || segment.plugin.label)" :size="18" />
                          <span class="bp-chat-user-pill-text">{{ segment.plugin.label }}</span>
                        </span>
                        <KimiCommentChip v-else :quote="segment.quote" :comment="segment.comment" class="bp-user-comment-chip" />
                      </template>
                    </div>
                    <div v-if="item.message.metadata.images?.length" class="bp-chat-attachments">
                      <template v-for="(image, index) in item.message.metadata.images" :key="imageKey(item.message, index)">
                        <span v-if="image.src && !brokenImages[imageKey(item.message, index)]" class="bp-chat-attachment">
                          <img :src="image.src" :alt="image.name" loading="lazy" @error="markImageBroken(item.message, index)" @click.stop="openImagePreview(image)" @contextmenu.prevent.stop="openImageMenu($event, image)">
                          <em class="bp-chat-attachment-index" :aria-label="`第 ${index + 1} 张图片`">{{ index + 1 }}</em>
                        </span>
                        <span v-else class="bp-chat-attachment-fallback">{{ image.name }}</span>
                      </template>
                    </div>
                  </div>
                  <button v-if="isLongUser(item.message)" type="button" class="bp-chat-expand-user" :aria-expanded="Boolean(expandedUsers[item.message.seq])" :aria-controls="`user-content-${item.message.seq}`" @click="toggleUser(item.message.seq)">
                    <span>{{ expandedUsers[item.message.seq] ? '收起' : '展开' }}</span>
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path :d="expandedUsers[item.message.seq] ? 'm7 14 5-5 5 5' : 'm7 10 5 5 5-5'"/></svg>
                  </button>
                  <div v-if="userTrailingSkills(item.message).length" class="bp-chat-user-pills is-bottom">
                    <span v-for="(skill, index) in userTrailingSkills(item.message)" :key="`skill-${index}`" class="bp-chat-user-pill is-skill" :title="`技能 · ${skill.name}`">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 4.5h9.2a2.3 2.3 0 0 1 2.3 2.3v10.4a2.3 2.3 0 0 1-2.3 2.3H6.5a2 2 0 0 1-2-2V6.5a2 2 0 0 1 2-2Z"/><path d="M8.2 9h5.6M8.2 12.4h5.6M8.2 15.8h3.4"/><path d="M6.5 4.5v14.9"/></svg>
                      <span class="bp-chat-user-pill-text">{{ skill.name }}</span>
                    </span>
                  </div>
                </div>
                <p v-if="steerReceipts.get(item.key)" class="bp-chat-steer-meta">
                  <span class="bp-chat-steer-receipt" :class="`is-${steerReceipts.get(item.key).phase}`" :title="steerReceipts.get(item.key).tip" role="status">{{ steerReceipts.get(item.key).label }}</span>
                </p>
                <p v-else-if="pendingStatusLabel(item.message)" class="bp-chat-steer-meta">
                  <span class="bp-chat-steer-receipt is-sending" role="status"><KimiStatusText :label="pendingStatusLabel(item.message)" :seed="chatStatusSeed" :color="projectColor(projectId)" /></span>
                </p>
                <footer class="bp-chat-actions">
                  <button v-if="item.message.seq === lastUserSeq" type="button" class="bp-chat-action-btn" :disabled="busyNow" title="撤回这一轮" aria-label="撤回这一轮" @click="undoTurn()">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/></svg>
                  </button>
                  <time>{{ messageTime(item.message) }}</time>
                </footer>
              </article>

              <article v-else-if="item.type === 'assistant'" class="bp-chat-msg bp-chat-assistant-item" :class="{ 'is-streaming': item.key === streamingKey, 'has-turn-actions': Boolean(turnActions.get(item.key)) }" :data-key="item.key">
                <div class="bp-chat-markdown" v-html="item.key === streamingKey ? streamingMarkdownHtml : renderChatMarkdown(item.message.content)"></div>
                <footer v-if="turnActions.get(item.key)" class="bp-chat-turn-actions">
                  <button type="button" class="bp-chat-turn-action" :class="{ 'is-copied': copiedKey === turnActions.get(item.key).copyKey }" :title="copiedKey === turnActions.get(item.key).copyKey ? '已复制' : '复制这段对话'" :aria-label="copiedKey === turnActions.get(item.key).copyKey ? '已复制' : '复制这段对话'" @click="copyTurnConversation(turnActions.get(item.key))">
                    <svg v-if="copiedKey !== turnActions.get(item.key).copyKey" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M15 9V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h3"/></svg>
                    <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true"><path d="m5 12 4 4L19 6"/></svg>
                  </button>
                  <button v-if="selected && canFork(selected) && turnActions.get(item.key).canBranch" type="button" class="bp-chat-turn-action" :disabled="busyNow" title="从此处分叉对话" aria-label="从此处分叉对话" @click="forkFromTurn(turnActions.get(item.key))">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="9" r="2"/><path d="M6 7v10M8 17c5 0 8-2 8-6"/></svg>
                  </button>
                </footer>
              </article>

              <details v-else-if="item.type === 'commentary-group'" class="bp-chat-msg bp-chat-commentary" @toggle="onGroupToggle(item, $event)">
                <summary>
                  <span class="bp-chat-row-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M21 11.5a8 8 0 0 1-8 8H4l2.2-2.7A8 8 0 1 1 21 11.5Z"/><path d="M8.4 11.5h.01M12 11.5h.01M15.6 11.5h.01"/></svg></span>
                  <span>{{ item.summary }}</span>
                  <span v-if="groupDuration(item)" class="bp-chat-row-time">{{ groupDuration(item) }}</span>
                  <svg class="bp-chat-row-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="m9 6 6 6-6 6"/></svg>
                </summary>
                <div v-if="isGroupOpen(item)" class="bp-chat-commentary-body">
                  <p v-for="part in item.items" :key="part.seq">{{ part.content }}</p>
                </div>
              </details>

              <details v-else-if="item.type === 'process-fold'" class="bp-chat-msg bp-chat-activity bp-chat-process-fold" @toggle="onGroupToggle(item, $event)">
                <summary>
                  <span class="bp-chat-row-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3 8 4.5-8 4.5-8-4.5L12 3Z"/><path d="m4 12 8 4.5 8-4.5"/><path d="m4 16.5 8 4.5 8-4.5"/></svg></span>
                  <span class="bp-chat-activity-copy"><span class="bp-chat-activity-main">{{ item.summary }}</span></span>
                  <span v-if="groupDuration(item)" class="bp-chat-row-time">{{ groupDuration(item) }}</span>
                  <svg class="bp-chat-activity-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="m9 6 6 6-6 6"/></svg>
                </summary>
              </details>

              <details v-else-if="item.type === 'reasoning-group' && isFoldItemOpen(item)" class="bp-chat-msg bp-chat-reasoning" @toggle="onGroupToggle(item, $event)">
                <summary>
                  <span class="bp-chat-row-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M9.5 18h5"/><path d="M10.5 21h3"/><path d="M12 3a6 6 0 0 0-3.6 10.8c.5.4.9 1 .9 1.6V17h5.4v-1.6c0-.6.4-1.2.9-1.6A6 6 0 0 0 12 3Z"/></svg></span>
                  <span>{{ item.summary }}</span>
                  <span v-if="groupDuration(item)" class="bp-chat-row-time">{{ groupDuration(item) }}</span>
                  <svg class="bp-chat-row-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="m9 6 6 6-6 6"/></svg>
                </summary>
                <div v-if="isGroupOpen(item)" class="bp-chat-reasoning-content">
                  <p v-for="part in item.items" :key="part.seq" class="bp-chat-reasoning-part">{{ part.content }}</p>
                </div>
              </details>

              <details v-else-if="item.type === 'compaction'" class="bp-chat-msg bp-chat-compaction" @toggle="onGroupToggle(item, $event)">
                <summary>
                  <span class="bp-chat-compaction-copy">
                    <span class="bp-chat-compaction-title">{{ item.message.metadata?.compactionReason === 'manual' ? '已手动压缩上下文' : '已自动压缩上下文' }}</span>
                    <span v-if="compactSummary(item.message)" class="bp-chat-compaction-meta">{{ compactSummary(item.message) }}</span>
                  </span>
                  <svg class="bp-chat-activity-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="m9 6 6 6-6 6"/></svg>
                </summary>
                <div v-if="isGroupOpen(item)" class="bp-chat-compaction-body bp-chat-markdown" v-html="renderChatMarkdown(item.message.content)"></div>
              </details>

              <div v-else-if="item.type === 'error' && !isErrorDismissed(item)" class="bp-chat-msg bp-chat-error-card">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M12 3 2.5 20h19L12 3Z"/><path d="M12 9v5m0 3h.01"/></svg>
                <div class="bp-chat-error-copy">
                  <strong>模型请求失败，本轮对话已中断</strong>
                  <p>{{ item.message.content }}<span v-if="item.message.metadata?.code"> · {{ item.message.metadata.code }}</span></p>
                </div>
                <button v-if="canChat && item.key === transcript[transcript.length - 1]?.key" type="button" class="bp-chat-error-retry" :disabled="continueBusy" @click="continueAfterError">继续</button>
                <button type="button" class="bp-chat-error-dismiss" aria-label="关闭这条错误提示" @click="dismissedErrors[errorKeyOf(item)] = true">×</button>
              </div>

              <details v-else-if="item.type === 'activity' && isFoldItemOpen(item)" class="bp-chat-msg bp-chat-activity" :class="{ 'is-running': activityRunning(item) }" @toggle="onGroupToggle(item, $event)">
                <summary>
                  <span class="bp-chat-row-icon" aria-hidden="true">
                    <svg v-if="activityIcon(item.summary) === 'bash'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="m7 9 3 3-3 3M13 15h4"/></svg>
                    <svg v-else-if="activityIcon(item.summary) === 'edit'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 20h4L19 9l-4-4L4 16Z"/><path d="m13.5 6.5 4 4"/></svg>
                    <svg v-else-if="activityIcon(item.summary) === 'read'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M6 3h8l4 4v14H6z"/><path d="M14 3v5h5"/></svg>
                    <svg v-else-if="activityIcon(item.summary) === 'search'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="11" cy="11" r="6"/><path d="m16 16 4 4"/></svg>
                    <svg v-else-if="activityIcon(item.summary) === 'agent'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="m13 2-9 12h7l-1 8 9-12h-7z"/></svg>
                    <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="12" r="8"/><path d="M12 8v4l2.5 2.5"/></svg>
                  </span>
                  <span class="bp-chat-activity-copy">
                    <span class="bp-chat-activity-main">{{ item.summary }}</span>
                  </span>
                  <span v-if="groupDuration(item)" class="bp-chat-row-time">{{ groupDuration(item) }}</span>
                  <svg class="bp-chat-activity-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="m9 6 6 6-6 6"/></svg>
                </summary>
                <div v-if="isGroupOpen(item)" class="bp-chat-activity-body">
                  <details v-for="tool in item.items" :key="tool.seq" class="bp-chat-tool-detail">
                    <summary>
                      <span class="bp-chat-tool-icon" aria-hidden="true">
                        <svg v-if="toolIcon(tool) === 'bash'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="m7 9 3 3-3 3M13 15h4"/></svg>
                        <svg v-else-if="toolIcon(tool) === 'read'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M6 3h8l4 4v14H6z"/><path d="M14 3v5h5"/></svg>
                        <svg v-else-if="toolIcon(tool) === 'edit'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 20h4L19 9l-4-4L4 16Z"/><path d="m13.5 6.5 4 4"/></svg>
                        <svg v-else-if="toolIcon(tool) === 'search'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="11" cy="11" r="6"/><path d="m16 16 4 4"/></svg>
                        <svg v-else-if="toolIcon(tool) === 'todo'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M9 6h11M9 12h11M9 18h11"/><path d="m3 6 1.5 1.5L7 5M3 12l1.5 1.5L7 11M3 18l1.5 1.5L7 17"/></svg>
                        <svg v-else-if="toolIcon(tool) === 'agent'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="m13 2-9 12h7l-1 8 9-12h-7z"/></svg>
                        <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="12" r="8"/><path d="M12 8v4l2.5 2.5"/></svg>
                      </span>
                      <span class="bp-chat-tool-title">{{ toolTitle(tool) }}</span>
                      <span v-if="toolSubtitle(tool)" class="bp-chat-tool-subtitle" :title="toolSubtitle(tool)">{{ toolSubtitle(tool) }}</span>
                      <span v-if="tool.metadata.status" class="bp-chat-tool-state" :data-state="tool.metadata.status === 'error' ? 'error' : tool.metadata.status === 'done' ? 'done' : 'running'" aria-hidden="true">
                        <span class="st-run">运行中<i></i></span>
                        <span class="st-done">已完成</span>
                        <span class="st-error">失败</span>
                      </span>
                      <time v-if="formatDuration(tool.metadata.durationMs)">{{ formatDuration(tool.metadata.durationMs) }}</time>
                      <svg class="bp-chat-tool-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="m9 6 6 6-6 6"/></svg>
                    </summary>
                    <div class="bp-chat-tool-payload">
                      <template v-if="todoItemsOf(tool).length">
                        <p>清单</p>
                        <ul class="bp-chat-tool-todos">
                          <li v-for="(todo, todoIndex) in todoItemsOf(tool)" :key="todoIndex" :class="`is-${todo.status || 'pending'}`">
                            <span class="bp-chat-tool-todo-mark">{{ ['done', 'completed'].includes(todo.status) ? '✓' : todo.status === 'in_progress' ? '●' : '○' }}</span>
                            <span class="bp-chat-tool-todo-text">{{ todo.title || todo.content || todo.text || '' }}</span>
                          </li>
                        </ul>
                      </template>
                      <template v-else-if="tool.role === 'tool' && tool.content"><p>参数</p><pre>{{ tool.content }}</pre></template>
                      <template v-if="toolResult(tool)"><p>输出</p><pre>{{ toolResult(tool) }}</pre></template>
                    </div>
                  </details>
                </div>
              </details>
              <details v-if="fileChangesByItem.get(item.key) && isFoldItemOpen(item)" class="bp-chat-filechanges">
                <summary class="bp-chat-filechanges-head">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16Z"/><path d="m13.5 6.5 4 4"/></svg>
                  <span>{{ fileChangesByItem.get(item.key).changes.length }} 个文件已修改</span>
                  <span class="bp-chat-filechanges-total"><b v-if="fileChangesByItem.get(item.key).additions">+{{ fileChangesByItem.get(item.key).additions }}</b><i v-if="fileChangesByItem.get(item.key).deletions">-{{ fileChangesByItem.get(item.key).deletions }}</i></span>
                </summary>
                <button v-for="change in fileChangesByItem.get(item.key).changes" :key="change.path" type="button" class="bp-chat-filechange" :title="change.path" @click="openFileChange(change.path)" @contextmenu.prevent.stop="openFileMenu($event, change.path)">
                  <span class="bp-chat-filechange-name">{{ change.name }}</span>
                  <span v-if="change.dir" class="bp-chat-filechange-dir">{{ change.dir }}</span>
                  <span class="bp-chat-filechange-stat"><b v-if="change.additions">+{{ change.additions }}</b><i v-if="change.deletions">-{{ change.deletions }}</i></span>
                </button>
              </details>
            </template>
            <div v-if="transcript.length && !busyNow" class="bp-chat-copy-all">
              <button type="button" class="bp-chat-copy-all-btn" :class="{ 'is-copied': copiedKey === 'last-message' }" :disabled="!lastReplyText" :title="copiedKey === 'last-message' ? '已复制' : '复制最后一条消息'" :aria-label="copiedKey === 'last-message' ? '已复制' : '复制最后一条消息'" @click="copyLastMessage">
                <svg v-if="copiedKey !== 'last-message'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M15 9V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h3"/></svg>
                <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="m5 12 4 4L19 6"/></svg>
              </button>
              <button v-if="selected && canChat" type="button" class="bp-chat-copy-all-btn" :disabled="busyNow" title="分叉这段对话" aria-label="分叉这段对话" @click="forkCurrent">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="9" r="2"/><path d="M6 7v10M8 17c5 0 8-2 8-6"/></svg>
              </button>
              <time v-if="endTimeLabel" class="bp-chat-end-time">{{ endTimeLabel }}</time>
            </div>
            <div v-if="showErrorCard && !dismissedNotice" class="bp-chat-error-card" role="alert">
              <span class="bp-chat-error-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 3 2.8 19h18.4Z"/><path d="M12 9v5"/><path d="M12 17h.01"/></svg>
              </span>
              <div class="bp-chat-error-copy">
                <strong>{{ errorCard.title }}</strong>
                <p v-if="errorCard.detail">{{ errorCard.detail }}</p>
                <p v-if="errorCard.meta" class="bp-chat-error-meta">{{ errorCard.meta }}</p>
              </div>
              <button v-if="canChat" type="button" class="bp-chat-error-retry" :disabled="continueBusy" @click="continueAfterError">继续</button>
              <button type="button" class="bp-chat-error-dismiss" aria-label="关闭错误提示" @click="dismissedNotice = true">×</button>
            </div>
            <div v-if="!transcript.length" class="bp-chat-thread-empty">{{ draftMode ? `向 ${kernelLabel} 发送第一条消息，开始一段新对话。` : '这条会话没有可显示的文本消息。' }}</div>
            <div v-if="busyNow" class="bp-kimi-working-row">
              <KimiWorkingIndicator :label="workingLabel" :detail="kimi.prompts.queued?.length ? `队列 ${kimi.prompts.queued.length}` : ''" :since="kimi.compacting ? compactingSince : 0" :seed="chatStatusSeed" :color="projectColor(projectId)" />
            </div>
            <div v-else-if="(selected || draftMode) && transcript.length" class="bp-kimi-working-row is-static">
              <KimiWorkingIndicator idle label="" :seed="selected?.id || kimi.sessionId || 'draft'" :color="projectColor(projectId)" />
            </div>
          </div>
          <div v-else class="bp-chat-thread-empty">
            <template v-if="detailLoading || loading">正在读取对话…</template>
            <template v-else-if="sessions.length">从左侧选择一条对话</template>
            <template v-else><strong>{{ globalMode ? '没有找到对话' : '没有找到本项目相关的对话' }}</strong></template>
          </div>
        </div>
        <button v-if="showLatest && (selected || draftMode)" type="button" class="bp-chat-latest" @click="scrollToBottom(true)">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="m6 9 6 6 6-6"/></svg>
          最新消息
        </button>
      </div>
      <div v-if="hubLanding" class="bp-hub-landing-hero" aria-hidden="true">
        <svg v-if="bongTitleVariant === '03'" class="bp-title-doodle" viewBox="0 0 560 136" role="img" aria-label="Bong AI" xmlns="http://www.w3.org/2000/svg">
          <defs>
            <clipPath id="d3-p1"><rect x="6" y="10" width="196" height="116" rx="4" /></clipPath>
            <clipPath id="d3-p2"><rect x="208" y="10" width="174" height="116" rx="4" /></clipPath>
            <clipPath id="d3-p3"><rect x="388" y="10" width="166" height="116" rx="4" /></clipPath>
          </defs>
          <g clip-path="url(#d3-p1)">
            <rect x="6" y="10" width="196" height="116" fill="#521A36" />
            <circle cx="22" cy="128" r="50" fill="#2348C8" />
          </g>
          <g clip-path="url(#d3-p2)">
            <rect x="208" y="10" width="174" height="116" fill="#2348C8" />
            <circle cx="366" cy="130" r="54" fill="#F2C12E" />
            <path d="M208 42 225 10 208 10Z" fill="#FFF4DA" />
            <path d="M332 126 382 88 382 126Z" fill="#E5482D" />
          </g>
          <g clip-path="url(#d3-p3)">
            <rect x="388" y="10" width="166" height="116" fill="#521A36" />
            <circle cx="543" cy="126" r="46" fill="#2348C8" />
            <circle cx="542" cy="25" r="13" fill="#FFF4DA" />
          </g>
          <g fill="#FFF4DA" font-family="'Hoefler Text','Baskerville',serif" font-weight="900">
            <text x="16" y="107" font-size="124" transform="rotate(-3 58 70)">B</text>
            <text x="110" y="101" font-size="110" transform="rotate(4 140 70)">o</text>
            <text x="170" y="106" font-size="110" transform="rotate(-2 202 70)">n</text>
            <text x="234" y="100" font-size="110" transform="rotate(3 264 80)">g</text>
          </g>
          <text x="400" y="101" font-family="'Avenir Next','Futura',sans-serif" font-weight="900" font-size="86" letter-spacing="0.01em" fill="#F2C12E">AI</text>
          <g fill="none" stroke="#FFF4DA" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
            <path d="M32 128 C30 114 34 105 40 97" />
            <path d="M37 122 C52 118 61 108 62 100 C49 100 39 108 37 122Z" fill="#F2C12E" />
            <path d="M35 108 C20 104 15 94 16 87 C28 89 36 97 35 108Z" fill="#2348C8" />
            <path d="M38 100 C38 88 43 80 49 75 C52 86 48 95 38 100Z" fill="#FFF4DA" />
          </g>
        </svg>
        <svg v-else-if="bongTitleVariant === '04'" class="bp-title-doodle bp-d4" viewBox="0 0 560 136" role="img" aria-label="Bong AI" xmlns="http://www.w3.org/2000/svg">
          <g fill="#F2C12E" transform="translate(6 6)"><path d="M42 1h14v14h-14ZM56 1h14v14h-14ZM70 1h14v14h-14ZM84 1h14v14h-14ZM42 15h14v14h-14ZM98 15h14v14h-14ZM42 29h14v14h-14ZM98 29h14v14h-14ZM42 43h14v14h-14ZM56 43h14v14h-14ZM70 43h14v14h-14ZM84 43h14v14h-14ZM42 57h14v14h-14ZM98 57h14v14h-14ZM42 71h14v14h-14ZM98 71h14v14h-14ZM42 85h14v14h-14ZM56 85h14v14h-14ZM70 85h14v14h-14ZM84 85h14v14h-14ZM140 15h14v14h-14ZM154 15h14v14h-14ZM168 15h14v14h-14ZM126 29h14v14h-14ZM182 29h14v14h-14ZM126 43h14v14h-14ZM182 43h14v14h-14ZM126 57h14v14h-14ZM182 57h14v14h-14ZM126 71h14v14h-14ZM182 71h14v14h-14ZM140 85h14v14h-14ZM154 85h14v14h-14ZM168 85h14v14h-14ZM210 15h14v14h-14ZM238 15h14v14h-14ZM252 15h14v14h-14ZM210 29h14v14h-14ZM224 29h14v14h-14ZM266 29h14v14h-14ZM210 43h14v14h-14ZM266 43h14v14h-14ZM210 57h14v14h-14ZM266 57h14v14h-14ZM210 71h14v14h-14ZM266 71h14v14h-14ZM210 85h14v14h-14ZM266 85h14v14h-14ZM308 15h14v14h-14ZM322 15h14v14h-14ZM336 15h14v14h-14ZM294 29h14v14h-14ZM350 29h14v14h-14ZM294 43h14v14h-14ZM350 43h14v14h-14ZM294 57h14v14h-14ZM350 57h14v14h-14ZM308 71h14v14h-14ZM322 71h14v14h-14ZM336 71h14v14h-14ZM350 71h14v14h-14ZM350 85h14v14h-14ZM294 99h14v14h-14ZM350 99h14v14h-14ZM308 113h14v14h-14ZM322 113h14v14h-14ZM336 113h14v14h-14ZM406 1h14v14h-14ZM420 1h14v14h-14ZM434 1h14v14h-14ZM392 15h14v14h-14ZM448 15h14v14h-14ZM392 29h14v14h-14ZM448 29h14v14h-14ZM392 43h14v14h-14ZM406 43h14v14h-14ZM420 43h14v14h-14ZM434 43h14v14h-14ZM448 43h14v14h-14ZM392 57h14v14h-14ZM448 57h14v14h-14ZM392 71h14v14h-14ZM448 71h14v14h-14ZM392 85h14v14h-14ZM448 85h14v14h-14ZM476 1h14v14h-14ZM490 1h14v14h-14ZM504 1h14v14h-14ZM490 15h14v14h-14ZM490 29h14v14h-14ZM490 43h14v14h-14ZM490 57h14v14h-14ZM490 71h14v14h-14ZM476 85h14v14h-14ZM490 85h14v14h-14ZM504 85h14v14h-14Z" /></g>
          <path d="M42 1h14v14h-14ZM56 1h14v14h-14ZM70 1h14v14h-14ZM84 1h14v14h-14ZM42 15h14v14h-14ZM98 15h14v14h-14ZM42 29h14v14h-14ZM98 29h14v14h-14ZM42 43h14v14h-14ZM56 43h14v14h-14ZM70 43h14v14h-14ZM84 43h14v14h-14ZM42 57h14v14h-14ZM98 57h14v14h-14ZM42 71h14v14h-14ZM98 71h14v14h-14ZM42 85h14v14h-14ZM56 85h14v14h-14ZM70 85h14v14h-14ZM84 85h14v14h-14ZM140 15h14v14h-14ZM154 15h14v14h-14ZM168 15h14v14h-14ZM126 29h14v14h-14ZM182 29h14v14h-14ZM126 43h14v14h-14ZM182 43h14v14h-14ZM126 57h14v14h-14ZM182 57h14v14h-14ZM126 71h14v14h-14ZM182 71h14v14h-14ZM140 85h14v14h-14ZM154 85h14v14h-14ZM168 85h14v14h-14ZM210 15h14v14h-14ZM238 15h14v14h-14ZM252 15h14v14h-14ZM210 29h14v14h-14ZM224 29h14v14h-14ZM266 29h14v14h-14ZM210 43h14v14h-14ZM266 43h14v14h-14ZM210 57h14v14h-14ZM266 57h14v14h-14ZM210 71h14v14h-14ZM266 71h14v14h-14ZM210 85h14v14h-14ZM266 85h14v14h-14ZM308 15h14v14h-14ZM322 15h14v14h-14ZM336 15h14v14h-14ZM294 29h14v14h-14ZM350 29h14v14h-14ZM294 43h14v14h-14ZM350 43h14v14h-14ZM294 57h14v14h-14ZM350 57h14v14h-14ZM308 71h14v14h-14ZM322 71h14v14h-14ZM336 71h14v14h-14ZM350 71h14v14h-14ZM350 85h14v14h-14ZM294 99h14v14h-14ZM350 99h14v14h-14ZM308 113h14v14h-14ZM322 113h14v14h-14ZM336 113h14v14h-14Z" fill="var(--bp-ink)" />
          <path d="M406 1h14v14h-14ZM420 1h14v14h-14ZM434 1h14v14h-14ZM392 15h14v14h-14ZM448 15h14v14h-14ZM392 29h14v14h-14ZM448 29h14v14h-14ZM392 43h14v14h-14ZM406 43h14v14h-14ZM420 43h14v14h-14ZM434 43h14v14h-14ZM448 43h14v14h-14ZM392 57h14v14h-14ZM448 57h14v14h-14ZM392 71h14v14h-14ZM448 71h14v14h-14ZM392 85h14v14h-14ZM448 85h14v14h-14ZM476 1h14v14h-14ZM490 1h14v14h-14ZM504 1h14v14h-14ZM490 15h14v14h-14ZM490 29h14v14h-14ZM490 43h14v14h-14ZM490 57h14v14h-14ZM490 71h14v14h-14ZM476 85h14v14h-14ZM490 85h14v14h-14ZM504 85h14v14h-14Z" class="bp-d4-ai" fill="#E5482D" />
          <g fill="#F2C12E" transform="translate(518 13)">
            <rect x="6" y="0" width="6" height="6" /><rect x="0" y="6" width="18" height="6" /><rect x="6" y="12" width="6" height="6" />
          </g>
        </svg>
        <svg v-else-if="bongTitleVariant === '06'" class="bp-title-doodle bp-d6" viewBox="0 0 560 136" role="img" aria-label="Bong AI" xmlns="http://www.w3.org/2000/svg">
          <g transform="translate(20 -3) scale(1.06)">
            <g fill="none" stroke="var(--d6-blue, #2348C8)" stroke-width="9" stroke-linecap="round" stroke-linejoin="round">
              <g transform="rotate(-3 90 67)">
                <path d="M72 103 V31 H92 A18 18 0 0 1 92 67 H72" />
                <path d="M92 67 H98 A18.5 18.5 0 0 1 98 104 H72" />
              </g>
              <ellipse cx="172" cy="77" rx="25" ry="26" fill="var(--d6-red, #E5482D)" stroke="none" transform="rotate(2 172 77)" />
              <path d="M225 104 V55 M225 68 C225 42 266 42 266 68 V104" transform="rotate(-1 245 78)" />
              <g transform="rotate(2 318 79)">
                <ellipse cx="318" cy="79" rx="24" ry="24" />
                <path d="M342 55 V100 C342 122 322 128 302 116" />
              </g>
              <path d="M402 104 L430 31 L458 104 M412 82 H448" />
              <path d="M493 31 V104" transform="rotate(1 493 67)" />
            </g>
          </g>
          <path d="M40 7 C41 1 42 0 48 -1 C42 -2 41 -3 40 -9 C39 -3 38 -2 32 -1 C38 0 39 1 40 7Z" fill="var(--d6-red, #E5482D)" transform="translate(505 8)" />
          <path d="M40 7 C41 1 42 0 48 -1 C42 -2 41 -3 40 -9 C39 -3 38 -2 32 -1 C38 0 39 1 40 7Z" fill="var(--d6-blue, #2348C8)" transform="translate(38 34) scale(.7)" />
          <path d="M40 7 C41 1 42 0 48 -1 C42 -2 41 -3 40 -9 C39 -3 38 -2 32 -1 C38 0 39 1 40 7Z" fill="var(--d6-red, #E5482D)" transform="translate(535 52) scale(.55)" />
        </svg>
        <svg v-else-if="bongTitleVariant === '09'" class="bp-title-doodle bp-d9" viewBox="0 0 560 136" role="img" aria-label="Bong AI" xmlns="http://www.w3.org/2000/svg">
          <defs>
            <pattern id="d9-halftone" width="5" height="5" patternUnits="userSpaceOnUse">
              <rect width="5" height="5" fill="var(--d9-ht, #B4CBDC)" />
              <circle cx="2.5" cy="2.5" r="1.2" fill="var(--d9-dot, #86A8C2)" />
            </pattern>
            <clipPath id="d9-frame"><rect x="17" y="6" width="526" height="124" rx="3" /></clipPath>
            <clipPath id="d9-panel">
              <path d="M34 36 H407 L403 42 397 41 393 48 388 47 384 55 379 57 376 64 371 67 368 74 363 77 359 86 355 89 351 97 347 101 343 110 339 113 335 120 331 130 H34 Z" />
            </clipPath>
          </defs>
          <g clip-path="url(#d9-frame)">
            <rect x="17" y="6" width="526" height="124" fill="var(--d9-paper, #F1EADC)" />
            <g clip-path="url(#d9-panel)">
              <rect x="34" y="36" width="375" height="94" fill="url(#d9-halftone)" />
            </g>
            <path d="M34 130 V117 L47 115 56 117 67 113 79 115 91 112 104 114 116 116 129 113 141 116 154 114 167 112 181 115 194 113 207 117 220 114 233 118 247 116 260 119 273 117 286 120 299 118 311 121 324 119 336 122 349 120 362 123 374 121 385 124 393 123 V130 Z" fill="var(--d9-tear, #F9F4E8)" />
            <path d="M436 33 H469" stroke="var(--d9-note, #42698A)" stroke-width="1.1" />
            <text x="42" y="95" font-family="'Didot','Bodoni 72','Baskerville',serif" font-weight="400" font-size="112" letter-spacing="-0.04em" fill="var(--d9-ink, #1F405E)">Bong</text>
            <text x="312" y="95" font-family="'Didot','Bodoni 72','Baskerville',serif" font-weight="400" font-size="112" letter-spacing="-0.04em" fill="var(--d9-ink, #1F405E)">AI</text>
            <rect x="17.5" y="6.5" width="525" height="123" rx="3" fill="none" stroke="var(--d9-rule, #9DB7CA)" stroke-width="1" />
          </g>
        </svg>
        <svg v-else-if="bongTitleVariant === '3A'" class="bp-title" viewBox="0 0 400 134" role="img" aria-label="Bong AI" xmlns="http://www.w3.org/2000/svg">
          <rect class="cut" x="205" y="37" width="188" height="95" />
          <text class="slant" x="17" y="87" transform="rotate(-2 17 87)" textLength="229" lengthAdjust="spacingAndGlyphs">Bong</text>
          <text x="252" y="115" font-size="86" fill="#141b2d" textLength="102" lengthAdjust="spacingAndGlyphs">AI</text>
        </svg>
        <svg v-else class="bp-title" viewBox="0 0 400 134" role="img" aria-label="Bong AI" xmlns="http://www.w3.org/2000/svg">
          <path fill="#2348c8" d="M8 31 277 3 228 110 25 99Z" />
          <path fill="#f2c12e" d="M228 110 277 3 275 73Z" />
          <text class="slant" x="37" y="86" font-size="91" fill="#fff9ec" textLength="196" lengthAdjust="spacingAndGlyphs" transform="rotate(-3 37 86)">Bong</text>
          <text x="256" y="126" font-size="102" textLength="131" lengthAdjust="spacingAndGlyphs">AI</text>
        </svg>
      </div>
      <KimiInteractionCards v-if="(selected || draftMode) && !hubLanding && hubNavVisible && kimi.interactionList.length" :interactions="kimi.interactionList" @resolved="scheduleSettle(160)" />
      <KimiComposer :key="chatMode" ref="composerRef" v-if="(selected || draftMode)" v-show="hubNavVisible" :project-id="composerProjectId" :session="selected" :draft-mode="draftMode" :draft-owner="draftOwnerId" :pending-session-id="pendingSessionApiId" :roots="kimiRoots" :disabled="importedReadOnly" :hub-mode="globalMode" @sent="onComposerSent" @error="onComposerError" @fork="forkCurrent" @login="openKimiSettings('account')" @expand="composerExpanded = $event" @preview-image="openImagePreview" @browse-plugins="onBrowsePlugins" />
      <div v-if="globalMode && hubTab !== 'chat'" class="bp-hub-ai-main-host"><slot name="hub-panels" /></div>
    </section>

    <KimiSideChat v-if="!globalMode && kimi.sideVisible" :project-id="composerProjectId" @open-file="openDeliveredFile" @open-web="openWebPage" />
    <ChatSearchDialog :open="searchDialogOpen" :project-id="projectId" :global-mode="globalMode" :hub-workspace-dir="hubWorkspaceDir" @close="searchDialogOpen = false" @open-session="onSearchOpenSession" @open-project="onSearchOpenProject" />

    <aside v-if="globalMode && hubWbVisited" v-show="hubWbOpen && hubNavVisible" class="bp-hub-wb-panel" :class="{ 'is-resizing': hubWbResizing }" :style="{ width: `${hubWbWidth}px` }" aria-label="主页工作台">
      <div class="bp-hub-wb-resizer" role="separator" aria-orientation="vertical" aria-label="拖动调整工作台宽度" title="拖动调整宽度" @pointerdown="startHubWbResize"></div>
      <div class="bp-hub-wb-body">
        <WorkbenchView :project-id="0" :visible="hubWbVisible" pane-key="hub">
          <template #tabs-trailing>
            <button
              ref="hubWbCollapseBtn"
              type="button"
              class="bp-hub-wb-collapse-btn"
              :class="{ 'is-hover': hubWbCloseTip.visible }"
              aria-label="关闭右侧面板"
              @pointerenter="showHubWbCloseTip"
              @pointerleave="hideHubWbCloseTip"
              @focus="showHubWbCloseTip"
              @blur="hideHubWbCloseTip"
              @click="onHubWbCollapseClick"
              @keydown.esc.stop="hideHubWbCloseTip"
            >
              <svg class="bp-hub-wb-collapse-ico is-default" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="15" rx="3"/><path d="M14.5 4.5v15"/></svg>
              <svg class="bp-hub-wb-collapse-ico is-hover" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="15" rx="3"/><path d="M14.5 4.5v15"/><path d="M8.5 9.5l3 2.5-3 2.5"/></svg>
            </button>
            <Teleport to="body">
              <div v-if="hubWbCloseTip.visible" ref="hubWbCloseTipEl" class="bp-hub-wb-close-tip" :style="{ top: `${hubWbCloseTip.top}px`, left: `${hubWbCloseTip.left}px` }" role="tooltip">
                <span class="bp-hub-wb-close-tip-label">关闭右侧面板</span>
                <span class="bp-hub-wb-close-tip-keys" aria-hidden="true"><kbd>⇧</kbd><kbd>⌘</kbd><kbd>B</kbd></span>
              </div>
            </Teleport>
          </template>
        </WorkbenchView>
      </div>
    </aside>

    <div v-if="quickSwitchOpen" id="bp-chat-quick-switch" ref="quickSwitchMenuRef" class="bp-chat-quick-switch" role="menu" aria-label="其他对话" :style="{ left: `${quickSwitchPos.x}px`, top: `${quickSwitchPos.y}px` }" @keydown="onQuickSwitchKeydown" @click.stop>
      <button v-for="item in quickSwitchSessions" :key="item.id" type="button" role="menuitem" class="bp-chat-quick-item" :title="item.title" @click="switchQuickSession(item)">
        <img v-if="sessionEmojiSrc(item)" class="bp-chat-quick-emoji" :src="sessionEmojiSrc(item)" alt="" aria-hidden="true">
        <span class="bp-chat-quick-title">{{ item.title }}</span>
        <time class="bp-chat-quick-time">{{ formatRelative(item.updated_at) }}</time>
      </button>
      <p v-if="!quickSwitchSessions.length" class="bp-chat-quick-empty">没有其他进行中的对话</p>
    </div>

    <ChatEmojiPicker v-if="emojiPicker.open" :x="emojiPicker.x" :y="emojiPicker.y" :current="emojiPicker.session?.emoji || ''" @pick="pickEmoji" @remove="removeEmoji" @close="closeEmojiPicker" />

    <div ref="menuPopover" popover="manual" class="bp-chat-menu bp-cmenu bp-session-menu" role="menu" aria-label="对话操作" @keydown="onMenuKeydown">
      <template v-if="sessionMenu.session">
        <p v-if="menuTargetCount() > 1" class="bp-chat-menu-count">已选 {{ menuTargetCount() }} 个对话</p>
        <button v-if="menuTargetCount() === 1" type="button" role="menuitem" :disabled="Boolean(mutatingId)" @click="openEmojiPicker(sessionMenu.session)">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="12" r="8.5"/><path d="M8.3 13.6c.9 1.3 2.1 2 3.7 2s2.8-.7 3.7-2"/><circle cx="9" cy="9.8" r=".9" fill="currentColor" stroke="none"/><circle cx="15" cy="9.8" r=".9" fill="currentColor" stroke="none"/></svg>
          设置 Emoji…
        </button>
        <button v-if="menuTargetCount() === 1" type="button" role="menuitem" :disabled="Boolean(mutatingId)" @click="openRename(sessionMenu.session)">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 20h4l10-10-4-4L4 16Z"/><path d="m13.5 6.5 4 4"/></svg>
          重命名
        </button>
        <button v-if="menuTargetCount() === 1 && canFork(sessionMenu.session)" type="button" role="menuitem" :disabled="Boolean(mutatingId)" @click="openFork(sessionMenu.session)">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="9" r="2"/><path d="M6 7v10M8 17c5 0 8-2 8-6"/></svg>
          分叉对话
        </button>
        <button v-if="menuTargetCount() === 1" type="button" role="menuitem" @click="exportSession(sessionMenu.session)">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M12 4v10m0 0 4-4m-4 4-4-4M5 19h14"/></svg>
          导出为 Markdown
        </button>
        <button v-if="menuTargetCount() === 1" type="button" role="menuitem" @click="copySessionAddress(sessionMenu.session)">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1.2 1.2"/><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1.2-1.2"/></svg>
          复制对话地址
        </button>
        <button v-if="menuTargetCount() === 1 && sessionMenu.session?.source === 'kimi'" type="button" role="menuitem" @click="copySessionPath(sessionMenu.session)">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M8 8h12v12H8z"/><path d="M16 8V4H4v12h4"/></svg>
          复制原始文件地址
        </button>
        <button v-if="menuTargetCount() === 1 && sessionMenu.session?.source === 'kimi'" type="button" role="menuitem" @click="revealSession(sessionMenu.session)">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M19 10c0 4-7 10-7 10S5 14 5 10a7 7 0 1 1 14 0Z"/><circle cx="12" cy="10" r="2.2"/></svg>
          在 Finder 中显示
        </button>
        <div class="bp-overview-menu-divider" role="separator"></div>
        <template v-if="!globalMode">
          <div class="has-sub bp-move-grp-sub" :class="{ 'is-flip-left': moveSubFlipLeft, 'is-disabled': !projGroups.length, 'is-open': moveSubOpen && projGroups.length }" @mouseenter="openMoveSubmenu" @mouseleave="scheduleCloseMoveSubmenu">
            <button type="button" role="menuitem" aria-haspopup="menu" :aria-expanded="moveSubOpen && projGroups.length ? 'true' : 'false'" :disabled="!projGroups.length" @click.stop="openMoveSubmenu">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="5" width="13" height="11" rx="2.5"/><path d="M8 19h9a2 2 0 0 0 2-2v-8" opacity=".55"/></svg>
              移动到分组 <span class="bp-grp-sub-caret">›</span>
            </button>
            <div class="submenu" role="menu" aria-label="移动到分组" @mouseenter="openMoveSubmenu" @mouseleave="scheduleCloseMoveSubmenu">
              <button v-for="g in projGroups" :key="g.id" type="button" role="menuitem" :title="g.name" @click.stop="moveMenuTargetsToGroup(g.id)">
                <img v-if="groupEmojiSrc(g.emoji)" :src="groupEmojiSrc(g.emoji)" class="bp-grp-sub-emoji" alt="">
                <span v-else-if="g.emoji" class="bp-grp-sub-emoji">{{ g.emoji }}</span>
                <span class="bp-grp-sub-name">{{ g.name }}</span>
                <svg v-if="menuTargetsAllInGroup(g.id)" class="bp-grp-sub-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 4 4 10-10"/></svg>
              </button>
              <div class="bp-overview-menu-divider" role="separator"></div>
              <button type="button" role="menuitem" @click.stop="openGroupDialog('create', '', menuTargets().map(t => t.id))">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>新建分组并移入…
              </button>
            </div>
          </div>
          <button v-if="menuAnyGroupedTarget()" type="button" role="menuitem" @click="ungroupMenuTargets()">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M9 5H5v14h4M14 8l-4 4 4 4M10 12h10"/></svg>移出分组
          </button>
          <div class="bp-overview-menu-divider" role="separator"></div>
        </template>
        <button type="button" role="menuitem" :disabled="Boolean(mutatingId)" @click="toggleSelectedPin">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="m8 4 8 0-1 6 3 3v2H6v-2l3-3Z"/><path d="M12 15v5"/></svg>
          {{ menuAllPinned() ? '取消置顶' : '置顶对话' }}
        </button>
        <button type="button" role="menuitem" :disabled="Boolean(mutatingId)" @click="toggleSelectedArchive">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="12" r="8"/><path d="m8.5 12 2.4 2.4 4.6-5"/></svg>
          {{ menuAllArchived() ? '恢复进行中' : '标记为已完成' }}
        </button>
        <div v-if="menuDeleteTargets().length" class="bp-overview-menu-divider" role="separator"></div>
        <button v-if="menuDeleteTargets().length" type="button" role="menuitem" class="is-danger" :disabled="Boolean(mutatingId)" @click="openDelete(sessionMenu.session, menuDeleteTargets())">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 7h16M9 7V5h6v2M7 7l1 13h8l1-13M10 11v5m4-5v5"/></svg>
          {{ menuTargetCount() > 1 ? `删除 ${menuDeleteTargets().length} 个对话` : '删除对话' }}
        </button>
      </template>
    </div>

    <div ref="groupMenuEl" popover="manual" class="bp-cmenu bp-chat-menu bp-proj-grp-menu" role="menu" aria-label="分组操作" @keydown="onGroupMenuKeydown">
      <button type="button" role="menuitem" @click="groupMenuAction('new-chat')">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>在此分组新建对话
      </button>
      <button type="button" role="menuitem" @click="groupMenuAction('rename')">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 20h4l10-10-4-4L4 16Z"/><path d="m13.5 6.5 4 4"/></svg>重命名分组…
      </button>
      <button type="button" role="menuitem" @click="groupMenuAction('emoji')">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="12" r="8.5"/><path d="M8.3 13.6c.9 1.3 2.1 2 3.7 2s2.8-.7 3.7-2"/><circle cx="9" cy="9.8" r=".9" fill="currentColor" stroke="none"/><circle cx="15" cy="9.8" r=".9" fill="currentColor" stroke="none"/></svg>{{ projGroups.find(g => g.id === groupMenuState.groupId)?.emoji ? '更换图标 Emoji…' : '设置图标 Emoji…' }}
      </button>
      <button type="button" role="menuitem" @click="groupMenuAction('pin')">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="m8 4 8 0-1 6 3 3v2H6v-2l3-3Z"/><path d="M12 15v5"/></svg>{{ projGroups.find(g => g.id === groupMenuState.groupId)?.pinned ? '取消置顶分组' : '置顶分组' }}
      </button>
      <div class="bp-overview-menu-divider" role="separator"></div>
      <button type="button" role="menuitem" @click="groupMenuAction('dissolve')">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M4 6h16M4 12h10M4 18h7"/><path d="m17 15 4 4m0-4-4 4"/></svg>解散分组
      </button>
    </div>

    <ChatEmojiPicker v-if="groupEmojiPicker.open" :x="groupEmojiPicker.x" :y="groupEmojiPicker.y" :current="groupEmojiPicker.emoji" @pick="pickGroupEmoji" @remove="removeGroupEmoji" @close="closeGroupEmojiPicker" />

    <dialog ref="groupDialogEl" class="bm-modal bp-dialog bp-chat-rename bp-grp-dialog" aria-labelledby="grp-dialog-title" @click.self="closeGroupDialog">
      <form @submit.prevent="submitGroupDialog">
        <header class="bm-modal-header"><h2 id="grp-dialog-title">{{ groupDialog.title || (groupDialog.mode === 'rename' ? '重命名分组' : '新建分组') }}</h2></header>
        <div class="bm-modal-body">
          <label>分组名称
            <input ref="groupNameInput" v-model="groupDialog.name" class="bm-form-control" maxlength="80" required placeholder="给分组命名">
          </label>
        </div>
        <footer class="bm-modal-footer">
          <button type="button" class="bm-btn bm-btn-ghost" @click="closeGroupDialog">取消</button>
          <button type="submit" class="bm-btn bm-btn-primary" :disabled="!String(groupDialog.name || '').trim()">保存</button>
        </footer>
      </form>
    </dialog>

    <Teleport to="body">
      <div v-if="projDragCursor.show" class="bp-grp-drag-hint" :style="{ left: `${projDragCursor.x}px`, top: `${projDragCursor.y}px` }" aria-hidden="true">{{ projDragCursor.text }}</div>
    </Teleport>

    <div v-if="headMenu.visible" class="bp-overview-menu bp-chat-head-menu bp-cmenu" :style="{ left: `${headMenu.x}px`, top: `${headMenu.y}px` }" role="menu" @click.stop @contextmenu.prevent>
      <button v-if="!CHAT_OPENCODE_ONLY && chatMode === 'kimi'" type="button" class="bp-overview-menu-item" role="menuitem" @click="openKimiWeb">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M14 4h6v6"/><path d="M20 4 11 13"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>
        <span>打开 Kernel 界面</span>
      </button>
    </div>

    <div v-if="threadMenu.visible" class="bp-overview-menu bp-chat-thread-menu bp-cmenu" :style="{ left: `${threadMenu.x}px`, top: `${threadMenu.y}px` }" role="menu" @click.stop @contextmenu.prevent>
      <template v-if="threadMenu.hasSelection">
        <button type="button" class="bp-overview-menu-item" @click="copySelectedMarkdown">复制<span class="bp-chat-thread-menu-key">⌘C</span></button>
        <button type="button" class="bp-overview-menu-item" @click="searchSelection">搜索...</button>
      </template>
      <template v-else>
        <button type="button" class="bp-overview-menu-item" :class="{ 'is-disabled': !threadMenu.hasMessage }" @click="copyArticleMarkdown">复制这条消息（Markdown）</button>
        <button type="button" class="bp-overview-menu-item" @click="copyConversation">复制整段对话（Markdown）</button>
        <button v-if="threadMenu.hasCode" type="button" class="bp-overview-menu-item" @click="copyThreadCode">复制代码</button>
        <div class="bp-overview-menu-divider"></div>
        <button type="button" class="bp-overview-menu-item" :class="{ 'is-disabled': !threadMenu.hasMessage }" @click="selectArticle">选中这条消息</button>
        <button type="button" class="bp-overview-menu-item" @click="selectThreadText">全选对话</button>
      </template>
    </div>

    <div v-if="selectionBubble.visible" ref="selectionBubbleEl" class="bp-chat-selection-bubble" :style="{ left: `${selectionBubblePos.x}px`, top: `${selectionBubblePos.y}px` }" @mousedown.prevent @contextmenu.prevent>
      <button type="button" @click="commentSelection">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M21 11.5a8 8 0 0 1-8 8H4l2.2-2.7A8 8 0 1 1 21 11.5Z"/></svg>
        评论
      </button>
      <button type="button" @click="addSelectionToChat">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M12 5v14M5 12h14"/></svg>
        添加到对话
      </button>
    </div>

    <SelectionCommentPopover :open="commentEditor.visible && hubNavVisible" :anchor="commentEditor.anchor" :range="commentEditor.range" @submit="submitComment" @cancel="cancelComment" />

    <div v-if="fileMenu.visible" class="bp-overview-menu bp-chat-file-menu bp-cmenu" :style="{ left: `${fileMenu.x}px`, top: `${fileMenu.y}px` }" role="menu" @click.stop @contextmenu.prevent>
      <button type="button" class="bp-overview-menu-item" role="menuitem" @click="openFileInSplitWorkbench">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="4" y="5" width="16" height="14" rx="2.2"/><path d="M12 5v14"/></svg>
        <span>在分身中打开</span>
      </button>
      <button type="button" class="bp-overview-menu-item" role="menuitem" @click="addFileToChat">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"/></svg>
        <span>添加到对话</span>
      </button>
      <button type="button" class="bp-overview-menu-item" role="menuitem" @click="revealFilePath">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/></svg>
        <span>在文件夹中显示</span>
      </button>
      <button type="button" class="bp-overview-menu-item" role="menuitem" @click="copyFilePath">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M15 9V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h3"/></svg>
        <span>复制路径</span>
      </button>
    </div>

    <div v-if="toast" class="bp-chat-toast" role="status">{{ toast }}</div>

    <dialog ref="renameDialog" class="bm-modal bp-dialog bp-chat-rename" aria-labelledby="chat-rename-title" @cancel="renamePending && $event.preventDefault()">
      <form @submit.prevent="saveRename">
        <header class="bm-modal-header"><h2 id="chat-rename-title">重命名对话</h2></header>
        <div class="bm-modal-body">
          <label>对话标题
            <input ref="renameInput" v-model="renameDraft" class="bm-form-control" maxlength="200" required aria-describedby="chat-rename-error">
          </label>
          <p v-if="renameError" id="chat-rename-error" class="bp-error" role="alert">{{ renameError }}</p>
        </div>
        <footer class="bm-modal-footer">
          <button type="button" class="bm-btn bm-btn-ghost" :disabled="renamePending" @click="closeRename">取消</button>
          <button class="bm-btn bm-btn-primary" :disabled="renamePending">{{ renamePending ? '保存中…' : '保存' }}</button>
        </footer>
      </form>
    </dialog>

    <dialog ref="forkDialog" class="bm-modal bp-dialog bp-chat-rename" aria-labelledby="chat-fork-title" @cancel="forkPending && $event.preventDefault()">
      <form @submit.prevent="saveFork">
        <header class="bm-modal-header"><h2 id="chat-fork-title">分叉对话</h2></header>
        <div class="bm-modal-body">
          <label>新对话标题
            <input ref="forkInput" v-model="forkDraft" class="bm-form-control" maxlength="200" required aria-describedby="chat-fork-error">
          </label>
          <p class="bp-chat-fork-hint">{{ forkBefore ? '会复制到此处为止的上下文、状态与文件引用，新对话出现在同一个工作区。' : '会复制当前对话的上下文、状态与文件引用，新对话出现在同一个工作区。' }}</p>
          <p v-if="forkError" id="chat-fork-error" class="bp-error" role="alert">{{ forkError }}</p>
        </div>
        <footer class="bm-modal-footer">
          <button type="button" class="bm-btn bm-btn-ghost" :disabled="forkPending" @click="closeFork">取消</button>
          <button class="bm-btn bm-btn-primary" :disabled="forkPending">{{ forkPending ? '分叉中…' : '创建分叉' }}</button>
        </footer>
      </form>
    </dialog>

    <dialog ref="deleteDialog" class="bm-modal bp-dialog bp-chat-rename" aria-labelledby="chat-delete-title" @cancel="deletePending && $event.preventDefault()">
      <form @submit.prevent="saveDelete">
        <header class="bm-modal-header"><h2 id="chat-delete-title">删除对话</h2></header>
        <div class="bm-modal-body">
          <p v-if="deleteTargets.length > 1" class="bp-chat-fork-hint">将删除选中的 {{ deleteTargets.length }} 个对话，操作不可撤销。</p>
          <p v-else class="bp-chat-fork-hint">将删除《{{ deleteTarget?.title || '这段对话' }}》，操作不可撤销。</p>
          <p v-if="deleteError" class="bp-error" role="alert">{{ deleteError }}</p>
        </div>
        <footer class="bm-modal-footer">
          <button type="button" class="bm-btn bm-btn-ghost" :disabled="deletePending" @click="closeDelete">取消</button>
          <button class="bm-btn bm-btn-danger" :disabled="deletePending">{{ deletePending ? '删除中…' : '删除' }}</button>
        </footer>
      </form>
    </dialog>

    <Teleport to="body">
      <div v-if="imagePreview" class="bp-image-viewer" @click="closeImagePreview">
        <img :src="imagePreview.src" :alt="imagePreview.name || '图片'" @click.stop @contextmenu.prevent.stop="openImageMenu($event, imagePreview)">
        <button type="button" class="bp-image-viewer-close" title="关闭" aria-label="关闭" @click.stop="closeImagePreview">×</button>
        <span class="bp-image-viewer-name">{{ imagePreview.name || '图片' }}</span>
      </div>
      <div v-if="imageMenu.visible" class="bp-image-menu bp-cmenu" :style="{ left: `${imageMenu.x}px`, top: `${imageMenu.y}px` }" role="menu" @click.stop @contextmenu.prevent>
        <button type="button" @click="copyImage(imageMenu.image)">复制图片<span class="bp-image-menu-key">⌘C</span></button>
        <button type="button" @click="saveImage(imageMenu.image)">另存为…</button>
      </div>
    </Teleport>

    <component :is="KimiSettingsDialog" v-if="!globalMode && !CHAT_OPENCODE_ONLY && chatMode === 'kimi'" :open="kimiSettingsOpen" :initial-tab="kimiSettingsTab" @close="kimiSettingsOpen = false" />
    <OpenCodeSettingsDialog v-else-if="!globalMode" :open="kimiSettingsOpen" :hub="false" :project-id="projectId" @close="kimiSettingsOpen = false" @codex-import="openCodexImportFromSettings" />
    <CodexImportDialog :open="codexImportOpen" :project-id="codexImportProjectId" @close="codexImportOpen = false" @imported="onCodexImported" />

    <Teleport to="body">
      <div v-if="!globalMode && projectPluginsOpen" class="bp-project-plugin-mgr-backdrop" @click.self="closeProjectPluginsModal">
        <div class="bp-project-plugin-mgr-modal" role="dialog" aria-modal="true" aria-label="技能与工具">
          <header class="bp-project-plugin-mgr-head">
            <strong>技能与工具</strong>
            <button type="button" class="bp-project-plugin-mgr-close" title="关闭" aria-label="关闭" @click="closeProjectPluginsModal">×</button>
          </header>
          <div class="bp-project-plugin-mgr-body">
            <HubPluginMgrView ref="projectPluginMgrRef" />
          </div>
        </div>
      </div>
    </Teleport>

    <Teleport to="body">
      <div v-if="hubFolderMenu.open" class="bp-cmenu bp-hub-folder-menu" :style="{ left: `${hubFolderMenu.x}px`, top: `${hubFolderMenu.y}px` }" role="menu" aria-label="项目操作" @click.stop @contextmenu.prevent>
        <button type="button" role="menuitem" @click="hubFolderMenuAction('pin')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M9 4h6M10 4v6l-3 3h10l-3-3V4M12 13v7"/></svg>
          <span>{{ hubFolderMenu.pinned ? '取消置顶' : '置顶项目' }}</span>
        </button>
        <button type="button" role="menuitem" @click="hubFolderMenuAction('open')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-10z"/></svg>
          <span>在“访达”中打开</span>
        </button>
        <button type="button" role="menuitem" @click="hubFolderMenuAction('rename')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="m14 5 5 5-11 11H3v-5L14 5zM12 7l5 5"/></svg>
          <span>重命名项目</span>
        </button>
        <button type="button" role="menuitem" @click="hubFolderMenuAction('archive')">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4h16v4H4zM6 8v11h12V8M10 12h4"/></svg>
          <span>{{ statusFilter === 'done' ? '取消归档' : '归档' }}</span>
        </button>
      </div>

      <div v-if="hubFolderRename.open" class="bp-hub-folder-modal-backdrop" @click.self="closeHubFolderRename">
        <div class="bp-hub-folder-modal" role="dialog" aria-modal="true" aria-label="重命名项目">
          <h3>重命名项目</h3>
          <input ref="hubFolderRenameInput" v-model="hubFolderRename.value" type="text" maxlength="80" placeholder="项目名称" aria-label="项目名称" @keydown.enter.prevent="confirmHubFolderRename" @keydown.esc.prevent="closeHubFolderRename">
          <div class="bp-hub-folder-modal-foot">
            <button type="button" class="bm-btn" :disabled="hubFolderRename.busy" @click="closeHubFolderRename">取消</button>
            <button type="button" class="bm-btn bm-btn-primary" :disabled="hubFolderRename.busy" @click="confirmHubFolderRename">保存</button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.bp-chat { position: relative; display: flex; height: 100%; min-height: 0; overflow: hidden; border: 1px solid var(--bm-border-default); border-radius: 8px; background: var(--bm-bg-card); box-shadow: var(--bm-shadow-sm); --bp-chat-rail-width: 240px; }
.bp-chat-rail { display: flex; flex-direction: column; width: var(--bp-chat-rail-width); flex: none; min-height: 0; overflow: hidden; border-right: 1px solid var(--bm-border-default); background: var(--bm-bg-sidebar); transition: width 180ms cubic-bezier(.2, .7, .3, 1), border-color 160ms ease; }
.bp-chat.is-rail-collapsed .bp-chat-rail { width: 0; border-right-color: transparent; }
.bp-chat-rail-toggle { position: absolute; z-index: 8; top: 38%; left: var(--bp-chat-rail-width); transform: translate(-50%, -50%); display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 0; width: 20px; height: 34px; padding: 0; border: 1px solid var(--bm-border-default); border-radius: 999px; background: color-mix(in srgb, var(--bm-bg-card) 94%, transparent); color: var(--bm-text-secondary); box-shadow: 0 2px 7px rgb(55 53 47 / .1), inset 0 1px 0 #fff; cursor: pointer; overflow: hidden; transition: left 180ms cubic-bezier(.2, .7, .3, 1), width 180ms cubic-bezier(.2, .7, .3, 1), background 140ms ease, color 140ms ease, border-color 140ms ease, box-shadow 140ms ease; }
.bp-rail-toggle-chevron { width: 12px; height: 12px; flex: none; transition: transform 180ms ease; }
.bp-chat-rail-toggle:hover { width: 54px; flex-direction: row; gap: 2px; color: var(--bm-text-primary); border-color: var(--bm-border-strong, var(--bm-border-default)); background: var(--bm-bg-card); box-shadow: 0 4px 12px rgb(55 53 47 / .14), inset 0 1px 0 #fff; }
.bp-rail-toggle-label { max-width: 0; opacity: 0; overflow: hidden; white-space: nowrap; font-size: 10px; line-height: 1; transition: max-width 180ms ease, opacity 140ms ease; }
.bp-chat-rail-toggle:hover .bp-rail-toggle-label { max-width: 28px; opacity: 1; }
.bp-rail-toggle-close { display: none; }
.bp-chat.is-rail-collapsed .bp-chat-rail-toggle { left: 14px; }
.bp-chat.is-rail-collapsed .bp-rail-toggle-chevron { transform: rotate(180deg); }
.bp-chat.is-rail-collapsed .bp-rail-toggle-open { display: none; }
.bp-chat.is-rail-collapsed .bp-rail-toggle-close { display: inline; }
.bp-chat-rail-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; min-height: 49px; padding: 9px 10px; border-bottom: 1px solid var(--bm-border-subtle); }
.bp-chat-rail-title { display: flex; flex: 1; align-items: center; gap: 4px; min-width: 0; }
.bp-chat-rail-title h2 { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.bp-chat-rail-actions { display: flex; flex: none; align-items: center; gap: 2px; }
.bp-chat-rail-actions > button { position: relative; width: 24px; height: 24px; }
.bp-chat-rail-actions > button::after { content: attr(data-tooltip); position: absolute; top: calc(100% + 7px); right: 0; z-index: 90; padding: 4px 8px; border-radius: 6px; background: var(--bm-text-primary); color: #fff; font: 10.5px/1.4 var(--bm-font-body); white-space: nowrap; opacity: 0; transform: translateY(-2px); pointer-events: none; box-shadow: 0 4px 14px rgb(55 53 47 / .18); transition: opacity 120ms ease, transform 120ms ease; }
.bp-chat-rail-actions > button:hover::after, .bp-chat-rail-actions > button:focus-visible::after { opacity: 1; transform: none; }
.bp-chat-rail-actions > button:hover, .bp-chat-rail-actions > button:focus-visible { z-index: 30; }
.bp-chat-new-session { display: grid; place-items: center; width: 27px; height: 27px; flex: none; padding: 0; border: 1px solid var(--bm-border-subtle); border-radius: 50%; background: color-mix(in srgb, var(--bm-bg-card) 82%, transparent); color: var(--bm-text-secondary); }
.bp-chat-new-session:hover:not(:disabled) { background: var(--bm-primary); color: #fff; }
.bp-chat-new-session:disabled svg { opacity: .45; }
.bp-chat-new-session svg { width: 14px; height: 14px; }
.bp-chat-mode-toggle { display: grid; place-items: center; width: 27px; height: 27px; flex: none; padding: 0; border: 1px solid var(--bm-border-subtle); border-radius: 8px; background: color-mix(in srgb, var(--bm-bg-card) 82%, transparent); color: var(--bm-text-secondary); transition: background var(--kimi-duration-fast) var(--kimi-ease-out), color var(--kimi-duration-fast) var(--kimi-ease-out); }
.bp-chat-mode-toggle:hover { background: var(--bm-bg-card); color: var(--bm-accent-blue); }
.bp-chat-mode-toggle svg { width: 13px; height: 13px; transition: transform var(--kimi-duration-fast) var(--kimi-ease-out); }
.bp-chat-mode-toggle:hover svg { transform: rotate(180deg); }
.bp-chat-rail-head h2 { display: inline-block; margin: 0; color: var(--bm-text-primary); font: 600 17px/1.15 var(--bm-font-ui); letter-spacing: -.02em; transform-origin: left bottom; transition: transform 260ms cubic-bezier(.34, 1.56, .64, 1), color 180ms ease; }
.bp-chat-rail-head h2:hover { transform: rotate(-2deg) scale(1.03); color: color-mix(in srgb, var(--bm-text-primary) 78%, var(--bm-accent-blue)); }
.bp-chat-refresh, .bp-chat-search-toggle { display: grid; place-items: center; width: 27px; height: 27px; flex: none; padding: 0; border: 1px solid var(--bm-border-subtle); border-radius: 50%; background: color-mix(in srgb, var(--bm-bg-card) 82%, transparent); color: var(--bm-text-secondary); }
.bp-chat-search-toggle:hover { background: var(--bm-bg-card); color: var(--bm-accent-blue); }
.bp-chat-search-toggle svg { width: 13px; height: 13px; }
.bp-chat-head-search { display: flex; align-items: center; gap: 4px; width: 100%; }
.bp-chat-head-search .bm-form-control { flex: 1; min-width: 0; padding: 5px 8px; border-color: transparent; font-size: 12px; background: var(--bm-bg-hover); }
.bp-chat-search-close { display: grid; place-items: center; width: 22px; height: 22px; flex: none; padding: 0; border: 0; border-radius: 50%; background: transparent; color: var(--bm-text-muted); font-size: 15px; line-height: 1; }
.bp-chat-search-close:hover { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.bp-chat-refresh:hover:not(:disabled) { background: var(--bm-bg-card); color: var(--bm-accent-blue); }
.bp-chat-refresh svg { width: 14px; height: 14px; }
.bp-chat-refresh.spinning svg { animation: bpChatSpin 900ms linear infinite; }
@keyframes bpChatSpin { to { transform: rotate(360deg); } }
.bp-chat-status-tabs { position: relative; display: grid; grid-template-columns: 1fr 1fr; gap: 2px; margin: 8px 8px 4px; padding: 2px; border-radius: 9px; background: var(--bm-bg-hover); }
.bp-chat-tabs-thumb { position: absolute; top: 2px; bottom: 2px; left: 2px; width: calc(50% - 3px); border-radius: 7px; background: var(--bm-bg-card); box-shadow: 0 1px 3px rgb(0 0 0 / .1); pointer-events: none; transition: transform 240ms cubic-bezier(.3, .9, .35, 1); }
.bp-chat-status-tabs button { position: relative; z-index: 1; height: 27px; padding: 0 4px; border: 0; border-radius: 7px; background: transparent; color: var(--bm-text-secondary); font-size: 12.5px; transition: color var(--kimi-duration-fast) var(--kimi-ease-out); }
.bp-chat-status-tabs button:hover { color: var(--bm-text-primary); }
.bp-chat-status-tabs button.active { background: transparent; color: var(--bm-text-primary); font-weight: 650; box-shadow: none; }
.bp-chat-run-ring { width: 11px; height: 11px; flex: none; border-radius: 50%; background: conic-gradient(from 90deg, color-mix(in srgb, var(--bm-text-primary) 11%, transparent) 0 62%, color-mix(in srgb, var(--bm-text-primary) 58%, transparent) 62% 100%); -webkit-mask: radial-gradient(farthest-side, transparent calc(100% - 2px), #000 calc(100% - 1.5px)); mask: radial-gradient(farthest-side, transparent calc(100% - 2px), #000 calc(100% - 1.5px)); animation: bpChatRunRing 900ms linear infinite; }
.bp-chat-wait-dot { width: 6px; height: 6px; flex: none; border-radius: 50%; background: #f59e0b; box-shadow: 0 0 0 2px color-mix(in srgb, #f59e0b 18%, transparent); }
.bp-chat-failed { flex: none; padding: 0 5px; border-radius: 999px; background: color-mix(in srgb, #ef4444 12%, transparent); color: #b91c1c; font-size: 9px; line-height: 15px; }
.bp-chat-error-card { display: flex; gap: 9px; margin: 10px 0 16px; padding: 10px 12px; border: 1px solid color-mix(in srgb, #ef4444 30%, var(--bm-border-default)); border-radius: 10px; background: color-mix(in srgb, #ef4444 6%, var(--bm-bg-card)); }
.bp-chat-error-card > svg { width: 16px; height: 16px; flex: none; margin-top: 1px; color: #dc2626; }
.bp-chat-error-card strong { display: block; color: #b91c1c; font-size: 12.5px; font-weight: 600; }
.bp-chat-error-card p { margin: 3px 0 0; color: var(--bm-text-secondary); font: 10.5px/1.5 var(--bm-font-data); white-space: pre-wrap; }
@keyframes bpChatRunRing { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .bp-chat-run-ring { animation: none; } .bp-chat-side-btn .bp-chat-side-live { animation: none; } }
.bp-chat-filters { display: flex; gap: 3px; padding: 2px 8px 4px; }
.bp-chat-filter { height: 23px; padding: 0 8px; border: 0; border-radius: 5px; background: transparent; color: var(--bm-text-secondary); font-size: 11px; }
.bp-chat-filter:hover { background: var(--bm-bg-hover); }
.bp-chat-filter.active { background: var(--bm-bg-card); color: var(--bm-text-primary); font-weight: 650; box-shadow: var(--bm-shadow-sm); }
.bp-chat-filter span { margin-left: 3px; color: var(--bm-text-muted); font: 9px var(--bm-font-data); }
.bp-chat-list { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; padding: 2px 4px 10px; }

.bp-chat-row { position: relative; display: flex; align-items: center; min-width: 0; border-radius: 6px; user-select: none; }
.bp-chat-row:hover { background: var(--bm-bg-hover); }
.bp-chat-row.active { background: color-mix(in srgb, var(--bm-text-primary) 7%, var(--bm-bg-card)); color: var(--bm-text-primary); }
.bp-chat-row.active:hover { background: color-mix(in srgb, var(--bm-text-primary) 9.5%, var(--bm-bg-card)); }
.bp-chat-row.selected:not(.active) { background: var(--bm-bg-hover); }
.bp-chat-list.has-multi-selection .bp-chat-row.selected { background: color-mix(in srgb, var(--bm-text-primary) 8%, var(--bm-bg-card)); }
.bp-chat-list.has-multi-selection .bp-chat-row.selected .bp-chat-card { color: var(--bm-text-primary); }
.bp-chat-card { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 7px; min-width: 0; min-height: 35px; flex: 1; padding: 6px 8px 6px 7px; border: 0; border-radius: 6px; background: transparent; color: var(--bm-text-secondary); text-align: left; }
.bp-chat-row.active .bp-chat-card { color: var(--bm-text-primary); }
.bp-chat-card strong { min-width: 0; overflow: hidden; color: #1d1d1f; font-size: 14.5px; font-weight: 600; line-height: 1.45; text-overflow: ellipsis; white-space: nowrap; }
.bp-chat-row.active strong { color: var(--bm-text-primary); font-weight: 650; }
.bp-chat-pin { display: inline-flex; align-items: center; margin-right: 4px; color: var(--bm-text-secondary); vertical-align: -4.2px; }
.bp-chat-row.active .bp-chat-pin { color: var(--bm-text-primary); }
.bp-chat-pin svg { width: 16.8px; height: 16.8px; display: block; }
.bp-chat-emoji { display: inline-block; width: 17px; height: 17px; margin-right: 5px; vertical-align: -3px; object-fit: contain; pointer-events: none; user-select: none; -webkit-user-drag: none; }
.bp-chat-head-emoji { display: inline-block; width: 18px; height: 18px; margin-right: 6px; vertical-align: -3.5px; object-fit: contain; pointer-events: none; user-select: none; -webkit-user-drag: none; }
.bp-chat-quick-emoji { width: 15px; height: 15px; flex: none; object-fit: contain; pointer-events: none; user-select: none; -webkit-user-drag: none; }
.bp-chat-pin-sep { display: flex; align-items: center; gap: 8px; margin: 7px 7px 4px; color: var(--bm-text-muted); font-size: 10.5px; line-height: 1.3; }
.bp-chat-pin-sep::before, .bp-chat-pin-sep::after { content: ''; height: 1px; flex: 1; background: var(--bm-border-subtle); }
.bp-chat-card-meta { display: inline-flex; align-items: center; gap: 5px; min-width: 0; color: var(--bm-text-muted); font: 10.5px var(--bm-font-data); }
.bp-chat-card-meta time { flex: none; }
.bp-chat-card-meta:has(.bp-chat-run-ring) time { display: none; }
.bp-chat-live { display: inline-flex; align-items: center; gap: 3px; flex: none; padding: 0 4px; border-radius: 999px; background: var(--bm-bg-hover); color: var(--bm-text-muted); font-size: 9px; line-height: 14px; }
.bp-chat-live i { width: 4px; height: 4px; border-radius: 50%; background: currentColor; }
.bp-chat-live.is-running { color: var(--bm-accent-blue); background: color-mix(in srgb, var(--bm-accent-blue) 10%, transparent); }
.bp-chat-live.is-running i { animation: bpChatLiveDot 1.2s var(--kimi-ease-in-out) infinite; }
@keyframes bpChatLiveDot { 0%, 100% { opacity: 1; } 50% { opacity: .3; } }
.bp-chat-live.is-approval, .bp-chat-live.is-question { color: #b45309; background: color-mix(in srgb, #f59e0b 13%, transparent); }
.bp-chat-live.is-done { color: #15803d; background: color-mix(in srgb, #22c55e 12%, transparent); }
.bp-chat-live.is-failed { color: #b91c1c; background: color-mix(in srgb, #ef4444 10%, transparent); }
.bp-chat-live.is-stopped { color: var(--bm-text-muted); }
.bp-chat-children-toggle { display: flex; align-items: center; gap: 4px; width: 100%; padding: 2px 9px 5px 22px; border: 0; background: transparent; color: var(--bm-text-muted); font-size: 10.5px; text-align: left; }
.bp-chat-children-toggle svg { width: 11px; height: 11px; }
.bp-chat-children-toggle:hover { color: var(--bm-accent-blue-hover); }
.bp-chat-children { margin-left: 13px; padding-left: 5px; border-left: 1px solid var(--bm-border-default); }
.bp-chat-row.is-sub { margin-left: 0; }
.bp-chat-card.is-sub { min-height: 33px; padding-block: 5px; }
.bp-chat-card.is-sub strong { font-size: 13px; }
.bp-chat-empty-list { padding: 24px 10px; color: var(--bm-text-muted); text-align: center; font-size: 12px; }
.bp-chat-main { position: relative; display: flex; flex-direction: column; flex: 1; min-width: 0; background: var(--bm-bg-card); zoom: var(--bp-chat-zoom, 1); transition: padding-left 180ms cubic-bezier(.2, .7, .3, 1); }
.bp-chat-main.is-composer-expanded .bp-chat-thread-wrap,
.bp-chat-main.is-composer-expanded .bp-chat-latest { display: none; }
.bp-chat-thread-wrap { position: relative; display: flex; flex: 1; min-width: 0; min-height: 0; flex-direction: column; }
.bp-chat.is-rail-collapsed .bp-chat-main { padding-left: 24px; }
.bp-chat-head { display: flex; align-items: center; gap: 8px; min-height: 49px; flex: none; padding: 10px 18px; border-bottom: 1px solid var(--bm-border-subtle); }
.bp-chat-head h2 { min-width: 0; overflow: hidden; font-family: var(--bm-font-ui); font-size: 14px; font-weight: 600; letter-spacing: -.01em; text-overflow: ellipsis; white-space: nowrap; }
.bp-chat-head-new { display: grid; place-items: center; width: 24px; height: 24px; flex: none; margin-left: -6px; padding: 0; border: 1px solid var(--bm-border-subtle); border-radius: 50%; background: color-mix(in srgb, var(--bm-bg-card) 82%, transparent); color: var(--bm-text-secondary); transition: background 140ms ease, color 140ms ease; }
.bp-chat-head-new:hover:not(:disabled) { background: var(--bm-primary); color: #fff; }
.bp-chat-head-new:disabled svg { opacity: .45; }
.bp-chat-head-new svg { width: 13px; height: 13px; }
.bp-chat-head-new + .bp-chat-head-title { margin-left: 0; }
.bp-chat-head-title { display: inline-flex; align-items: center; gap: 4px; min-width: 0; max-width: 100%; margin: -3px 0 -3px -6px; padding: 3px 6px; border: 1px solid transparent; border-radius: 6px; background: transparent; color: var(--bm-text-primary); font-family: var(--bm-font-ui); font-size: 14px; font-weight: 600; letter-spacing: -.01em; white-space: nowrap; cursor: pointer; transition: background 140ms ease, border-color 140ms ease; }
.bp-chat-head-title > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.bp-chat-head-title svg { width: 12px; height: 12px; flex: none; color: var(--bm-text-muted); transition: transform 160ms ease, color 140ms ease; }
.bp-chat-head-title:hover, .bp-chat-head-title.active { background: var(--bm-bg-hover); border-color: var(--bm-border-subtle); }
.bp-chat-head-title:hover svg { color: var(--bm-text-secondary); }
.bp-chat-head-title.active svg { transform: rotate(180deg); }
.bp-chat-quick-switch { position: fixed; z-index: 75; display: flex; flex-direction: column; gap: 1px; width: min(264px, calc(100vw - 16px)); max-height: min(330px, 52vh); padding: 4px; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; border: 1px solid rgb(0 0 0 / .08); border-radius: 10px; background: var(--bm-bg-card); color: var(--bm-text-primary); box-shadow: 0 1px 2px rgb(0 0 0 / .05), 0 8px 24px rgb(0 0 0 / .12); animation: bp-chat-menu-in 120ms cubic-bezier(.22, 1, .36, 1); }
.bp-chat-quick-item { display: flex; align-items: center; gap: 8px; width: 100%; height: 30px; min-height: 30px; padding: 0 8px; border: 0; border-radius: 6px; background: transparent; color: var(--bm-text-primary); font-size: 12.5px; line-height: 1.2; text-align: left; }
.bp-chat-quick-item:hover, .bp-chat .bp-chat-quick-item:focus-visible { background: var(--bm-bg-hover); outline: none; }
.bp-chat-quick-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 400; }
.bp-chat-quick-time { flex: none; color: var(--bm-text-muted); font: 10px var(--bm-font-data); white-space: nowrap; }
.bp-chat-quick-empty { margin: 0; padding: 9px 8px; color: var(--bm-text-muted); font-size: 11.5px; text-align: center; }
.bp-chat-side-btn { display: inline-flex; align-items: center; gap: 4px; flex: none; height: 24px; margin-left: auto; padding: 0 7px; border: 1px solid var(--bm-border-subtle); border-radius: 999px; background: transparent; color: var(--bm-text-muted); font-size: 10.5px; }
.bp-chat-side-btn:hover { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.bp-chat-side-btn.active { border-color: var(--bm-accent-blue); color: var(--bm-accent-blue); background: color-mix(in srgb, var(--bm-accent-blue) 7%, transparent); }
.bp-chat-side-btn svg { width: 13px; height: 13px; }
.bp-chat-file-menu { width: 200px; }
.bp-chat-side-btn.is-running { border-color: color-mix(in srgb, var(--bm-accent-blue) 45%, var(--bm-border-subtle)); color: var(--bm-accent-blue); }
.bp-chat-side-btn .bp-chat-side-live { width: 5px; height: 5px; margin-left: 1px; flex: none; border-radius: 50%; background: currentColor; animation: bpChatSideLive 1.1s var(--kimi-ease-in-out) infinite; }
@keyframes bpChatSideLive { 0%, 100% { opacity: .3; transform: scale(.75); } 50% { opacity: 1; transform: scale(1); } }
.bp-chat-fork-hint { margin: 0; color: var(--bm-text-muted); font-size: 10px; line-height: 1.5; }

/* Chat dialogs: quiet GPT-style sheet instead of the legacy gradient-top modal. */
.bp-dialog.bp-chat-rename { width: min(92vw, 444px); max-width: 444px; padding: 0; overflow: hidden; border: 1px solid color-mix(in srgb, var(--bm-text-primary) 8%, transparent); border-radius: 18px; background: var(--bm-bg-card); box-shadow: 0 24px 64px rgb(0 0 0 / .2), 0 4px 14px rgb(0 0 0 / .06); }
.bp-dialog.bp-chat-rename::before { display: none; }
.bp-chat-rename::backdrop { background: rgb(15 15 15 / .34); backdrop-filter: blur(3px); -webkit-backdrop-filter: blur(3px); }
.bp-chat-rename .bm-modal-header { padding: 20px 22px 10px; border-bottom: 0; }
.bp-chat-rename .bm-modal-header h2 { color: var(--bm-text-primary); font-family: var(--bm-font-ui); font-size: 17px; font-weight: 650; letter-spacing: -.015em; }
.bp-chat-rename .bm-modal-body { padding: 0 22px 20px; }
.bp-chat-rename .bm-modal-body label { display: block; color: var(--bm-text-secondary); font-family: var(--bm-font-ui); font-size: 12.5px; font-weight: 500; }
.bp-chat-rename .bm-form-control { width: 100%; height: 40px; margin-top: 8px; padding: 0 12px; border: 1px solid color-mix(in srgb, var(--bm-text-primary) 12%, transparent); border-radius: 10px; background: color-mix(in srgb, var(--bm-bg-card) 96%, var(--bm-text-primary)); color: var(--bm-text-primary); font: 400 14px/1.3 var(--bm-font-ui); box-shadow: none; transition: border-color 140ms ease, box-shadow 140ms ease; }
.bp-chat-rename .bm-form-control:focus { outline: none; border-color: color-mix(in srgb, var(--bm-text-primary) 26%, transparent); box-shadow: 0 0 0 3px rgb(13 13 13 / .06); }
.bp-chat-rename .bm-modal-footer { gap: 8px; padding: 0 22px 20px; border-top: 0; }
.bp-chat-rename .bm-btn { min-height: 38px; padding: 0 17px; border: 0; border-radius: 999px; font: 500 13px var(--bm-font-ui); white-space: nowrap; }
.bp-chat-rename .bm-btn-ghost { background: transparent; color: var(--bm-text-secondary); }
.bp-chat-rename .bm-btn-ghost:hover:not(:disabled) { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.bp-chat-rename .bm-btn-primary { background: var(--bm-primary); color: #fff; box-shadow: none; }
.bp-chat-rename .bm-btn-primary:hover:not(:disabled) { background: var(--bm-primary-hover); }
.bp-chat-rename .bm-btn-danger { background: #d93025; color: #fff; }
.bp-chat-rename .bm-btn-danger:hover:not(:disabled) { background: #b42318; }
.bp-chat-rename .bm-btn:disabled { opacity: .5; }
.bp-chat-rename .bp-chat-fork-hint { margin: 10px 0 0; color: var(--bm-text-muted); font: 400 11.5px/1.55 var(--bm-font-ui); }
.bp-chat-parent { max-width: 34%; overflow: hidden; color: var(--bm-text-muted); font-size: 10px; text-overflow: ellipsis; white-space: nowrap; }
.bp-chat-notice { display: flex; align-items: center; gap: 8px; justify-content: space-between; margin: 7px 16px 0; }
.bp-chat-notice span { min-width: 0; overflow-wrap: anywhere; }
.bp-chat-notice-close { flex: none; width: 18px; height: 18px; padding: 0; border: 0; border-radius: 50%; background: transparent; color: var(--bm-text-muted); font-size: 14px; line-height: 1; cursor: pointer; }
.bp-chat-notice-close:hover { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.bp-kimi-auth-strip { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin: 10px 16px 0; padding: 8px 10px 8px 12px; border: 1px solid color-mix(in srgb, #f59e0b 35%, var(--bm-border-subtle)); border-radius: 8px; background: color-mix(in srgb, #f59e0b 9%, var(--bm-bg-card)); color: var(--bm-text-secondary); font-size: 11.5px; }
.bp-kimi-auth-strip span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bp-kimi-auth-strip .bm-btn { flex: none; }
.bp-chat-thread { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: none; scrollbar-gutter: stable; }
@keyframes bp-chat-block-fade { from { opacity: 1; } to { opacity: 0; } }
.bp-chat-transcript :deep(.bp-chat-load-earlier),
.bp-chat-transcript :deep(.bp-chat-user-card),
.bp-chat-transcript :deep(.bp-chat-steer-meta),
.bp-chat-transcript :deep(.bp-chat-error-card),
.bp-chat-transcript :deep(.bp-chat-filechanges > summary),
.bp-chat-transcript :deep(.bp-chat-filechanges > .bp-chat-filechange),
.bp-chat-transcript :deep(.bp-chat-copy-all),
.bp-chat-transcript :deep(.bp-kimi-working-row),
.bp-chat-transcript :deep(.bp-chat-msg > summary),
.bp-chat-transcript :deep(.bp-chat-commentary-body > p),
.bp-chat-transcript :deep(.bp-chat-reasoning-content > .bp-chat-reasoning-part),
.bp-chat-transcript :deep(.bp-chat-activity-body .bp-chat-tool-detail > summary),
.bp-chat-transcript :deep(.bp-chat-activity-body .bp-chat-tool-payload > *),
.bp-chat-transcript :deep(.bp-chat-markdown > :where(p, h1, h2, h3, h4, h5, h6, hr, pre, blockquote, table, .bp-chat-code, .bp-chat-math-block, .katex-display)),
.bp-chat-transcript :deep(.bp-chat-markdown > ul > li),
.bp-chat-transcript :deep(.bp-chat-markdown > ol > li) { animation: bp-chat-block-fade linear both; animation-timeline: view(); animation-range: exit 0% exit 100%; }
.bp-kimi-working-row { padding: 2px 0 4px; }
.bp-kimi-working-row.is-static .wi-label { display: none; }
.bp-chat-transcript { width: min(100%, 1600px); min-height: 100%; margin: 0 auto; padding: 24px 40px 12px; user-select: text; -webkit-user-select: text; }
.bp-chat-load-earlier { display: flex; justify-content: center; padding: 4px 0 14px; }
.bp-chat-load-earlier-hint { padding: 3px 10px; border-radius: 999px; color: var(--ink-5); font-size: 10.5px; }
.bp-chat-load-earlier button { height: 26px; padding: 0 12px; border: 1px solid var(--bm-border-subtle); border-radius: 999px; background: var(--bm-bg-card); color: var(--bm-text-secondary); font-size: 10.5px; }
.bp-chat-load-earlier button:hover { border-color: var(--bm-border-default); color: var(--bm-text-primary); }
.bp-chat-markdown, .bp-chat-user-text { user-select: text; -webkit-user-select: text; }
.bp-chat-jumps { position: absolute; left: 5px; top: 50%; z-index: 3; display: flex; flex-direction: column; gap: 4px; max-height: 66%; padding: 2px 0; transform: translateY(-50%); }
.bp-chat-jump { position: relative; width: 13px; height: 3px; padding: 0; border: 0; border-radius: 2px; background: color-mix(in srgb, var(--bm-text-muted) 34%, transparent); cursor: pointer; transition: background 140ms ease, width 140ms ease; }
.bp-chat-jump:hover, .bp-chat-jump.active { width: 21px; background: var(--bm-accent-blue); }
.bp-chat-jump span { position: absolute; left: 27px; top: 50%; max-width: 280px; overflow: hidden; padding: 4px 8px; border-radius: 7px; background: var(--bm-text-primary); color: var(--bm-bg-card); font-size: 10px; white-space: nowrap; text-overflow: ellipsis; opacity: 0; pointer-events: none; transform: translateY(-50%) scale(.96); transition: opacity 140ms ease, transform 140ms ease; }
.bp-chat-jump:hover span { opacity: 1; transform: translateY(-50%) scale(1); }
.bp-chat-msg { margin: 0 0 18px; opacity: 1; translate: 0; transition: opacity 180ms ease-out, translate 180ms ease-out; }
.bp-chat button:active:not(:disabled) { scale: .97; }
.bp-chat-user { display: flex; flex-direction: column; align-items: flex-end; margin-top: 28px; }
.bp-chat-user.is-chip-only { margin-top: 12px; }
.bp-chat-user-pills { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 6px; padding: 10px 13px 0; }
.bp-chat-user-pills.is-bottom { padding: 0 13px 10px; }
.bp-chat-user.is-chip-only .bp-chat-user-pills { padding-bottom: 10px; }
.bp-chat-user-pills + .bp-chat-user-content { padding-top: 8px; }
.bp-chat-user-pill { display: inline-flex; align-items: center; gap: 6px; max-width: 100%; padding: 4px 9px; border-radius: 8px; background: color-mix(in srgb, var(--bm-bg-card) 55%, transparent); color: var(--bm-accent-blue, #2563eb); font-size: 13px; line-height: 1.35; }
.bp-chat-user-pill svg { width: 15px; height: 15px; flex: none; }
.bp-chat-user-inline-skill { display: inline-flex; align-items: center; gap: 5px; max-width: 100%; margin: 0 2px; padding: 1px 7px 1px 5px; border-radius: 7px; background: color-mix(in srgb, var(--bm-bg-card) 55%, transparent); color: var(--bm-accent-blue, #2563eb); font-size: 13px; line-height: 1.5; vertical-align: -2px; white-space: nowrap; }
.bp-chat-user-inline-skill svg { width: 14px; height: 14px; flex: none; }
.bp-chat-user-pill-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bp-chat-user-card { max-width: min(82%, 650px); overflow: hidden; border-radius: 24px; corner-shape: superellipse(1.35); background: var(--bp-chat-user-tint, var(--bm-bg-hover)); color: var(--bm-text-primary); }
.bp-chat-user-content { position: relative; padding: 12px 15px; }
.bp-chat-user-content.is-collapsed { max-height: 164px; overflow: hidden; }
.bp-chat-user-content.is-collapsed::after { position: absolute; right: 0; bottom: 0; left: 0; height: 54px; background: linear-gradient(transparent, var(--bp-chat-user-tint, var(--bm-bg-hover)) 85%); content: ''; pointer-events: none; }
.bp-chat-user-text { font-size: 14.5px; line-height: 1.72; overflow-wrap: anywhere; white-space: pre-wrap; }
.bp-chat-expand-user { position: relative; z-index: 1; display: flex; align-items: center; gap: 2px; margin: -3px auto 7px; padding: 3px 9px; border: 1px solid var(--bm-border-subtle); border-radius: 10px; background: var(--bm-bg-card); color: var(--bm-text-secondary); font-size: 10px; }
.bp-chat-expand-user svg { width: 11px; height: 11px; }
.bp-chat-attachments { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 7px; margin-top: 9px; }
.bp-chat-attachments img { display: block; width: 100%; max-height: 320px; object-fit: contain; border-radius: 7px; background: var(--bm-bg-card); }
.bp-chat-attachment-fallback { display: block; padding: 9px; border: 1px dashed var(--bm-border-default); border-radius: 7px; color: var(--bm-text-muted); font-size: 10px; overflow-wrap: anywhere; }
.bp-chat-actions { display: flex; align-items: center; justify-content: flex-end; gap: 7px; min-height: 18px; margin-top: 2px; color: var(--bm-text-muted); font-size: 9.5px; opacity: 0; transition: opacity 120ms ease; }
.bp-chat-steer-meta { display: flex; justify-content: flex-end; margin: 4px 0 0; user-select: none; }
.bp-chat-steer-receipt { display: inline-flex; align-items: center; gap: 4px; color: var(--bm-text-muted); font-size: 11px; line-height: 1.5; white-space: nowrap; }
.bp-chat-steer-receipt.is-accepted { color: var(--bm-accent-blue); }
.bp-chat-msg:hover > .bp-chat-actions, .bp-chat-msg:focus-within > .bp-chat-actions { opacity: 1; }
.bp-chat-actions button { padding: 2px 3px; border: 0; background: transparent; color: inherit; font-size: 10px; }
.bp-chat-action-btn { display: inline-grid !important; place-items: center; width: 18px; height: 18px; padding: 0 !important; border-radius: 4px; opacity: .7; }
.bp-chat-action-btn:hover { background: var(--bm-bg-hover); color: var(--bm-text-primary); opacity: 1; }
.bp-chat-action-btn svg { width: 13px; height: 13px; }
.bp-chat-actions button:hover { color: var(--bm-text-primary); }
.bp-chat-assistant-item { margin-bottom: 14px; }
.bp-chat-assistant-item .bp-chat-markdown :deep(p:last-child) { margin-bottom: 0; }
.bp-chat-assistant-item.is-streaming .bp-chat-markdown > :last-child::after { content: ''; display: inline-block; width: 2px; height: 1.02em; margin-left: 2px; border-radius: 1px; background: currentColor; opacity: .55; vertical-align: -2px; animation: bp-chat-caret 1s steps(2, start) infinite; }
@keyframes bp-chat-caret { 50% { opacity: 0; } }
.bp-chat-markdown :deep(h5), .bp-chat-markdown :deep(h6) { font-family: inherit; }
.bp-chat-assistant-item .bp-chat-actions { justify-content: flex-start; }
.bp-chat-copy-all { display: flex; align-items: center; gap: 2px; margin: 6px 0 4px; }
.bp-chat-copy-all-btn { display: inline-grid; place-items: center; width: 30px; height: 30px; padding: 0; border: 0; border-radius: 8px; background: transparent; color: var(--bm-text-muted); opacity: .78; cursor: pointer; transition: color 120ms ease, background 120ms ease, opacity 120ms ease; }
.bp-chat-copy-all-btn:hover:not(:disabled) { background: var(--bm-bg-hover); color: var(--bm-text-primary); opacity: 1; }
.bp-chat-copy-all-btn:disabled { opacity: .4; cursor: default; }
.bp-chat-copy-all-btn.is-copied { color: var(--bm-accent-blue); }
.bp-chat-copy-all-btn svg { width: 17px; height: 17px; }
.bp-chat-end-time { margin-left: 8px; color: var(--bm-text-muted); font-size: 12.5px; line-height: 1; opacity: 0; transform: translateX(-3px); transition: opacity 140ms ease, transform 140ms ease; pointer-events: none; }
.bp-chat-copy-all:hover .bp-chat-end-time, .bp-chat-copy-all:focus-within .bp-chat-end-time { opacity: 1; transform: none; }
.bp-chat-markdown { color: var(--bm-text-primary); font-family: var(--bm-font-ui); font-size: 15px; line-height: 1.78; overflow-wrap: anywhere; }
.bp-chat-markdown :deep(p) { margin: 0 0 12px; }
.bp-chat-markdown :deep(p:last-child) { margin-bottom: 0; }
.bp-chat-markdown :deep(h1), .bp-chat-markdown :deep(h2), .bp-chat-markdown :deep(h3), .bp-chat-markdown :deep(h4) { margin: 20px 0 8px; font-family: inherit; font-size: 17px; font-weight: 650; line-height: 1.45; }
.bp-chat-markdown :deep(ul), .bp-chat-markdown :deep(ol) { margin: 6px 0 12px; padding-left: 23px; }
.bp-chat-markdown :deep(li) { margin: 3px 0; padding-left: 2px; }
.bp-chat-markdown :deep(a) { color: var(--bp-chat-link, var(--bm-accent-blue-hover)); text-decoration: none; }
.bp-chat-markdown :deep(a:hover) { text-decoration: underline; text-underline-offset: 3px; }
.bp-chat-markdown :deep(a.bp-chat-file-link) { color: var(--bp-chat-link, var(--bm-accent-blue-hover)); text-decoration: underline; text-underline-offset: 2px; text-decoration-thickness: 1px; cursor: pointer; }
.bp-chat-markdown :deep(a.bp-chat-file-link:hover) { color: color-mix(in srgb, var(--bp-chat-link, var(--bm-accent-blue)) 76%, var(--bm-text-primary)); }
.bp-chat-markdown :deep(code) { padding: 1px 4px; border-radius: 4px; background: var(--bm-bg-hover); font: 12.5px var(--bm-font-mono); }
.bp-chat-markdown :deep(blockquote) { margin: 10px 0; padding: 2px 0 2px 12px; border-left: 2px solid var(--bm-border-strong); color: var(--bm-text-secondary); }
.bp-chat-markdown :deep(table) { width: max-content; max-width: 100%; margin: 10px 0 14px; border-collapse: collapse; font-size: 12.5px; }
.bp-chat-markdown :deep(th), .bp-chat-markdown :deep(td) { padding: 6px 9px; border: 1px solid var(--bm-border-default); text-align: left; }
.bp-chat-markdown :deep(th) { background: var(--bm-bg-hover); font-weight: 600; }
.bp-chat-markdown :deep(img) { max-width: 100%; }
.bp-chat-markdown :deep(hr) { margin: 20px 0; border: 0; border-top: 1px solid var(--bm-border-subtle); }
.bp-chat-markdown :deep(.katex) { font-size: 1.04em; }
.bp-chat-markdown :deep(.katex-display) { margin: 12px 0; padding: 4px 0; overflow-x: auto; overflow-y: hidden; }
.bp-chat-markdown :deep(.bp-chat-math-block) { margin: 4px 0 10px; overflow-x: auto; }
.bp-chat-markdown :deep(.bp-chat-code) { margin: 10px 0 14px; overflow: hidden; border: 1px solid var(--bm-border-subtle); border-radius: 8px; background: var(--bm-bg-page); }
.bp-chat-markdown :deep(.bp-chat-code-head) { display: flex; align-items: center; justify-content: space-between; padding: 5px 9px; border-bottom: 1px solid var(--bm-border-subtle); color: var(--bm-text-muted); font: 10px var(--bm-font-data); }
.bp-chat-markdown :deep(.bp-chat-code-head button) { padding: 1px 4px; border: 0; background: transparent; color: var(--bm-text-muted); font-size: 9px; }
.bp-chat-markdown :deep(.bp-chat-code-head button:hover) { color: var(--bm-text-primary); }
.bp-chat-markdown :deep(.bp-chat-code pre) { margin: 0; padding: 12px 14px; overflow: auto; font: 12.5px/1.65 var(--bm-font-mono); tab-size: 2; }
.bp-chat-markdown :deep(.bp-chat-code code) { padding: 0; background: transparent; font: inherit; }
.bp-chat-markdown :deep(.bp-chat-code .hljs-keyword), .bp-chat-markdown :deep(.bp-chat-code .hljs-selector-tag), .bp-chat-markdown :deep(.bp-chat-code .hljs-literal) { color: #8250df; }
.bp-chat-markdown :deep(.bp-chat-code .hljs-string), .bp-chat-markdown :deep(.bp-chat-code .hljs-attr) { color: #0a7d4f; }
.bp-chat-markdown :deep(.bp-chat-code .hljs-number), .bp-chat-markdown :deep(.bp-chat-code .hljs-title), .bp-chat-markdown :deep(.bp-chat-code .hljs-built_in) { color: #0969da; }
.bp-chat-markdown :deep(.bp-chat-code .hljs-comment) { color: var(--bm-text-muted); }
.bp-chat-msg.bp-chat-reasoning { margin-bottom: 4px; }
.bp-chat-reasoning summary { display: flex; align-items: center; gap: 6px; width: fit-content; max-width: 100%; padding: 1px 0; color: var(--bm-text-secondary); font-size: 13px; line-height: 1.45; cursor: pointer; list-style: none; user-select: none; }
.bp-chat-reasoning summary::-webkit-details-marker { display: none; }
.bp-chat-reasoning summary::before { display: none; content: none; }
.bp-chat-reasoning-content { margin: 7px 0 0 5px; padding: 8px 0 8px 13px; border-left: 1px solid var(--bm-border-default); color: var(--bm-text-secondary); font-size: 12.5px; line-height: 1.7; overflow-wrap: anywhere; white-space: pre-wrap; }
.bp-chat-commentary { margin-bottom: 4px; }
.bp-chat-commentary > summary { display: flex; align-items: center; gap: 6px; width: fit-content; max-width: 100%; padding: 0; color: var(--bm-text-secondary); font-size: 13px; line-height: 1.35; cursor: pointer; list-style: none; user-select: none; }
.bp-chat-commentary > summary::-webkit-details-marker { display: none; }
.bp-chat-commentary > summary::before { display: none; content: none; }
.bp-chat-commentary-body { margin: 6px 0 0 5px; padding-left: 13px; border-left: 1px solid var(--bm-border-default); color: var(--bm-text-secondary); font-size: 12.5px; line-height: 1.65; }
.bp-chat-commentary-body p { margin: 0 0 8px; white-space: pre-wrap; }
.bp-chat-commentary-body p:last-child { margin-bottom: 0; }
.bp-chat-reasoning-part { margin: 0 0 8px; }
.bp-chat-reasoning-part:last-child { margin-bottom: 0; }
.bp-chat-msg.bp-chat-skill { margin-bottom: 6px; }
.bp-chat-msg.bp-chat-skill + .bp-chat-msg:not(.bp-chat-skill) { margin-top: 12px; }
.bp-chat-skill { display: flex; align-items: center; gap: 6px; min-width: 0; color: var(--bm-text-muted); font-size: 12px; }
.bp-chat-skill svg { width: 13px; height: 13px; flex: none; }
.bp-chat-skill strong { min-width: 0; overflow: hidden; color: var(--bm-text-secondary); font-weight: 500; text-overflow: ellipsis; white-space: nowrap; }
.bp-chat-skill time { margin-left: auto; font: 9px var(--bm-font-data); }
.bp-chat-activity { margin: 1px 0; border: 0; border-radius: 0; background: transparent; overflow: visible; }
/* 展开/收起：给 details 内容做高度过渡（Electron 41 / Chromium 146 支持） */
.bp-chat-activity, .bp-chat-tool-detail, .bp-chat-reasoning, .bp-chat-commentary, .bp-chat-compaction, .bp-chat-filechanges { interpolate-size: allow-keywords; }
.bp-chat-activity::details-content, .bp-chat-tool-detail::details-content, .bp-chat-reasoning::details-content, .bp-chat-commentary::details-content, .bp-chat-compaction::details-content, .bp-chat-filechanges::details-content { block-size: 0; overflow: clip; content-visibility: hidden; transition: block-size 300ms cubic-bezier(.24, 1, .4, 1), content-visibility 300ms allow-discrete; }
.bp-chat-activity[open]::details-content, .bp-chat-tool-detail[open]::details-content, .bp-chat-reasoning[open]::details-content, .bp-chat-commentary[open]::details-content, .bp-chat-compaction[open]::details-content, .bp-chat-filechanges[open]::details-content { block-size: auto; content-visibility: visible; }
.bp-chat-activity > summary { display: flex; align-items: flex-start; gap: 7px; padding: 2px 2px; color: var(--bm-text-secondary); font-size: 13px; line-height: 1.45; cursor: pointer; list-style: none; user-select: none; }
.bp-chat-activity > summary::-webkit-details-marker { display: none; }
.bp-chat-activity-copy { display: flex; flex: 1; min-width: 0; flex-direction: column; gap: 2px; }
.bp-chat-activity-main { overflow-wrap: anywhere; }
.bp-chat-activity.is-running .bp-chat-activity-main { color: transparent; background: linear-gradient(90deg, var(--bm-text-secondary) 0%, var(--bm-text-secondary) 34%, var(--bm-text-primary) 48%, var(--bm-text-secondary) 62%, var(--bm-text-secondary) 100%); background-size: 260% 100%; -webkit-background-clip: text; background-clip: text; animation: bp-chat-shimmer 1.7s linear infinite; }
.bp-chat-activity.is-running .bp-chat-row-icon { animation: bp-chat-icon-pulse 1.5s ease-in-out infinite; }
@keyframes bp-chat-shimmer { from { background-position: 130% 0; } to { background-position: -130% 0; } }
@keyframes bp-chat-icon-pulse { 0%, 100% { opacity: .55; } 50% { opacity: 1; } }
.bp-chat-row-time { flex: none; margin-left: 2px; color: var(--bm-text-muted); font-size: 11px; line-height: 1.5; }
.bp-chat-activity-chevron { width: 11px; height: 11px; flex: none; margin-top: 2px; color: var(--bm-text-muted); transition: transform 200ms cubic-bezier(.24, 1, .4, 1); }
.bp-chat-row-icon { display: inline-grid; place-items: center; width: 16px; height: 16px; flex: none; color: var(--bm-text-muted); }
.bp-chat-row-icon svg { width: 14px; height: 14px; }
.bp-chat-row-chevron { width: 11px; height: 11px; flex: none; margin-left: 1px; color: var(--bm-text-muted); opacity: .7; transition: transform 180ms cubic-bezier(.24, 1, .4, 1); }
.bp-chat-reasoning[open] > summary .bp-chat-row-chevron, .bp-chat-commentary[open] > summary .bp-chat-row-chevron { transform: rotate(90deg); }
.bp-chat-activity[open] > summary .bp-chat-activity-chevron, .bp-chat-compaction[open] > summary .bp-chat-activity-chevron { transform: rotate(90deg); }
.bp-chat-activity[open] > summary { border-bottom: 0; }
.bp-chat-activity-body { margin: 0; padding: 0 0 2px 17px; border-left: 0; }
.bp-chat-filechanges { margin: 6px 0 10px; border: 1px solid var(--bm-border-default); border-radius: 8px; background: var(--bm-bg-card); overflow: clip; }
.bp-chat-filechanges-head { display: flex; align-items: center; gap: 7px; padding: 6px 10px; color: var(--bm-text-secondary); font-size: 11.5px; list-style: none; cursor: pointer; user-select: none; }
.bp-chat-filechanges-head::-webkit-details-marker { display: none; }
.bp-chat-filechanges[open] .bp-chat-filechanges-head { border-bottom: 1px solid var(--bm-border-subtle); }
.bp-chat-filechanges-head svg { width: 14px; height: 14px; flex: none; color: var(--bm-text-muted); }
.bp-chat-filechanges-total { display: inline-flex; gap: 6px; margin-left: auto; font: 600 11px var(--bm-font-data); }
.bp-chat-filechange { display: flex; align-items: center; gap: 8px; width: 100%; padding: 5px 10px; border: 0; background: transparent; text-align: left; }
.bp-chat-filechange + .bp-chat-filechange { border-top: 1px solid var(--bm-border-subtle); }
.bp-chat-filechange:hover { background: var(--bm-bg-hover); }
.bp-chat-filechange-name { min-width: 0; overflow: hidden; color: var(--bm-text-primary); font-size: 12.5px; text-overflow: ellipsis; white-space: nowrap; }
.bp-chat-filechange-dir { flex: none; max-width: 34%; overflow: hidden; color: var(--bm-text-muted); font-size: 10.5px; text-overflow: ellipsis; white-space: nowrap; }
.bp-chat-filechange-stat { display: inline-flex; gap: 6px; margin-left: auto; flex: none; font: 600 11px var(--bm-font-data); }
.bp-chat-filechanges-total b, .bp-chat-filechange-stat b { color: #15803d; font-weight: 600; }
.bp-chat-filechanges-total i, .bp-chat-filechange-stat i { color: #b91c1c; font-style: normal; }
.bp-chat-compaction { margin: 10px 0; border: 1px solid var(--bm-border-subtle); border-radius: 10px; background: color-mix(in srgb, var(--bm-accent-blue) 4%, var(--bm-bg-card)); overflow: clip; }
.bp-chat-compaction > summary { display: flex; align-items: flex-start; gap: 8px; padding: 10px 12px; cursor: pointer; list-style: none; user-select: none; }
.bp-chat-compaction > summary::-webkit-details-marker { display: none; }
.bp-chat-compaction-copy { display: flex; flex: 1; min-width: 0; flex-direction: column; gap: 2px; }
.bp-chat-compaction-title { color: var(--bm-text-secondary); font-size: 13px; }
.bp-chat-compaction-meta { color: var(--bm-text-muted); font: 9.5px var(--bm-font-data); }
.bp-chat-compaction[open] > summary { border-bottom: 1px solid var(--bm-border-subtle); }
.bp-chat-compaction-body { max-height: 340px; overflow: auto; padding: 9px 12px 12px; color: var(--bm-text-secondary); font-size: 12.5px; line-height: 1.7; overflow-wrap: anywhere; }
.bp-chat-tool-detail { margin: 0; border: 0; border-radius: 0; background: transparent; }
.bp-chat-tool-detail + .bp-chat-tool-detail { border-top: 1px solid var(--bm-border-subtle); }
.bp-chat-tool-detail > summary { display: flex; align-items: center; gap: 7px; min-width: 0; padding: 4px; color: var(--bm-text-secondary); font-size: 12.5px; cursor: pointer; list-style: none; }
.bp-chat-tool-detail > summary::-webkit-details-marker { display: none; }
.bp-chat-tool-icon { display: inline-grid; place-items: center; width: 16px; height: 16px; flex: none; color: var(--bm-text-muted); }
.bp-chat-tool-icon svg { width: 14px; height: 14px; }
.bp-chat-tool-state { position: relative; display: inline-grid; justify-items: end; flex: none; min-width: 34px; color: var(--bm-text-muted); font-size: 11px; }
.bp-chat-tool-state > span { grid-area: 1 / 1; display: inline-flex; align-items: center; gap: 4px; transition: opacity 150ms ease, transform 150ms ease; }
.bp-chat-tool-state .st-done, .bp-chat-tool-state .st-error { opacity: 0; transform: translateY(3px); }
.bp-chat-tool-state[data-state='done'] .st-run, .bp-chat-tool-state[data-state='error'] .st-run { opacity: 0; transform: translateY(-3px); }
.bp-chat-tool-state[data-state='done'] .st-done { opacity: 1; transform: none; }
.bp-chat-tool-state[data-state='error'] .st-error { opacity: 1; transform: none; color: var(--bm-accent-danger); }
.bp-chat-tool-state .st-run i { width: 4px; height: 4px; border-radius: 50%; background: var(--bm-accent-blue); animation: bp-chat-tool-dot 1.1s ease-in-out infinite; }
@keyframes bp-chat-tool-dot { 0%, 100% { opacity: .35; transform: scale(.8); } 50% { opacity: 1; transform: scale(1); } }
.bp-chat-tool-chevron { width: 10px; height: 10px; flex: none; color: var(--bm-text-muted); opacity: .65; transition: transform 180ms cubic-bezier(.24, 1, .4, 1); }
.bp-chat-tool-detail[open] > summary .bp-chat-tool-chevron { transform: rotate(90deg); }
.bp-chat-tool-detail > summary:hover { border-radius: 4px; background: var(--bm-bg-hover); }
.bp-chat-tool-title { flex: none; font-weight: 600; }
.bp-chat-tool-subtitle { min-width: 0; flex: 1; overflow: hidden; color: var(--bm-text-muted); font: 11.5px var(--bm-font-data); text-overflow: ellipsis; white-space: nowrap; }
.bp-chat-tool-detail time { flex: none; color: var(--bm-text-muted); font: 11px var(--bm-font-data); transition: opacity 180ms ease 60ms, transform 180ms ease 60ms; }
@starting-style { .bp-chat-tool-detail time { opacity: 0; transform: translateY(2px); } }
.bp-chat-tool-payload { padding: 0 6px 6px; }
.bp-chat-tool-payload p { margin: 5px 0 3px; color: var(--bm-text-muted); font-size: 10px; }
.bp-chat-tool-todos { margin: 0 0 6px; padding: 0; list-style: none; }
.bp-chat-tool-todos li { display: flex; align-items: flex-start; gap: 6px; padding: 2px 0; color: var(--bm-text-secondary); font-size: 11px; line-height: 1.5; }
.bp-chat-tool-todos li.is-done .bp-chat-tool-todo-text { color: var(--bm-text-muted); text-decoration: line-through; }
.bp-chat-tool-todos li.is-in_progress .bp-chat-tool-todo-text { color: var(--bm-text-primary); }
.bp-chat-tool-todo-mark { flex: none; width: 12px; color: var(--bm-accent-blue); font: 9px var(--bm-font-data); }
.bp-chat-tool-payload pre { max-height: 280px; margin: 0; padding: 8px; overflow: auto; border-radius: 5px; background: var(--bm-bg-hover); color: var(--bm-text-secondary); font: 10.5px/1.6 var(--bm-font-mono); overflow-wrap: anywhere; white-space: pre-wrap; }
.bp-chat-latest { position: absolute; bottom: 12px; left: 50%; z-index: 2; display: flex; align-items: center; gap: 5px; padding: 7px 12px; border: 1px solid var(--bm-border-default); border-radius: 18px; background: var(--bm-bg-card); color: var(--bm-text-primary); box-shadow: var(--bm-shadow-md); font-size: 10px; transform: translateX(-50%); }
.bp-chat-latest svg { width: 12px; height: 12px; }
.bp-chat-thread-empty { display: grid; place-content: center; justify-items: center; gap: 6px; min-height: 100%; color: var(--bm-text-muted); text-align: center; font-size: 12px; }
.bp-chat-thread-empty strong { color: var(--bm-text-primary); font-size: 15px; }
.bp-chat-menu { position: fixed; inset: auto; width: 184px; margin: 0; padding: 5px; border: 1px solid rgb(0 0 0 / .08); border-radius: 10px; background: rgb(250 250 252 / .97); color: var(--bm-text-primary); box-shadow: 0 12px 32px rgb(0 0 0 / .18), 0 1px 3px rgb(0 0 0 / .08); backdrop-filter: blur(20px) saturate(1.2); animation: bp-chat-menu-in 120ms cubic-bezier(.22, 1, .36, 1); }
.bp-chat-menu-count { margin: 2px 6px 4px; color: var(--bm-text-muted); font-size: 9px; }
.bp-chat-menu button { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 30px; padding: 4px 8px; border: 0; border-radius: 5px; background: transparent; color: var(--bm-text-primary); text-align: left; font-size: 12px; }
.bp-chat-menu button:hover:not(:disabled) { background: var(--bm-bg-hover); }
.bp-chat-menu button:disabled { opacity: .45; }
.bp-chat-menu button svg { width: 14px; height: 14px; flex: none; color: var(--bm-text-secondary); }
.bp-chat-menu button.is-danger { color: #b91c1c; }
.bp-chat-menu button.is-danger:hover:not(:disabled) { background: color-mix(in srgb, #ef4444 9%, transparent); }
.bp-chat-menu button.is-danger svg { color: #b91c1c; }
.bp-chat-thread-menu { min-width: 208px; }
.bp-chat-selection-bubble { position: fixed; z-index: 70; display: flex; gap: 2px; padding: 4px; border: 1px solid color-mix(in srgb, var(--bm-text-primary) 9%, var(--bm-bg-card)); border-radius: 12px; background: var(--bm-bg-card); box-shadow: 0 10px 26px rgb(0 0 0 / .16), 0 2px 6px rgb(0 0 0 / .05); transform: translate(-50%, -100%); }
.bp-chat-selection-bubble button { display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 10px; border: 0; border-radius: 8px; background: transparent; color: var(--bm-text-primary); font: 500 12.5px var(--bm-font-ui); white-space: nowrap; }
.bp-chat-selection-bubble button:hover { background: var(--bm-bg-hover); }
.bp-chat-selection-bubble button svg { width: 14px; height: 14px; color: var(--bm-text-muted); }
.bp-chat-thread-menu .bp-overview-menu-item { justify-content: space-between; }
.bp-chat-thread-menu .bp-overview-menu-item.is-disabled { opacity: .42; pointer-events: none; }
.bp-chat-thread-menu-key { margin-left: auto; color: var(--bm-text-muted); font: 9px var(--bm-font-data); }
.bp-chat-rename { width: min(420px, calc(100vw - 32px)); }
.bp-chat-rename label { display: grid; gap: 6px; color: var(--bm-text-secondary); font-size: 11px; }
.bp-chat button:focus-visible, .bp-chat summary:focus-visible { outline: 2px solid color-mix(in srgb, var(--bm-accent-blue) 65%, transparent); outline-offset: 2px; }
@keyframes bp-chat-menu-in { from { opacity: 0; scale: .97; translate: 0 -3px; } to { opacity: 1; scale: 1; translate: 0 0; } }
@media (prefers-reduced-motion: reduce) { .bp-chat-rail-head h2 { transition: color 180ms ease; } .bp-chat-rail-head h2:hover { transform: none; } .bp-chat-head-title svg { transition: none; } .bp-chat-menu, .bp-chat-quick-switch { animation: none; } .bp-chat-thread.is-switching { animation: none; } .bp-chat-list.is-switching { animation: none; } .bp-chat-msg { transition: none; } .bp-chat button:active:not(:disabled) { scale: none; } }
@media (hover: none) { .bp-chat-actions { opacity: 1; } }
@media (max-width: 1100px) { .bp-chat-jumps { display: none; } }
@media (max-width: 900px) { .bp-chat { --bp-chat-rail-width: 232px; } .bp-chat-transcript { padding-inline: 20px; } .bp-chat-user-card { max-width: 90%; } }
@media (prefers-reduced-motion: reduce) { .bp-chat-rail, .bp-chat-rail-toggle, .bp-rail-toggle-chevron, .bp-rail-toggle-label, .bp-chat-main { transition: none; } }

.bp-chat-toast { position: fixed; left: 50%; bottom: 26px; z-index: 1400; max-width: min(720px, 80vw); padding: 7px 14px; transform: translateX(-50%); border-radius: 6px; background: var(--bm-text-primary); color: #fff; font-size: 11.5px; line-height: 1.5; text-align: center; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; pointer-events: none; box-shadow: var(--bm-shadow-md); }
.bp-chat-error-card { display: flex; align-items: flex-start; gap: 10px; margin: 10px 0 14px; padding: 12px 14px; border: 1px solid color-mix(in srgb, #dc2626 22%, var(--bm-border-subtle)); border-radius: 12px; background: color-mix(in srgb, #dc2626 7%, var(--bm-bg-card)); }
.bp-chat-error-icon { display: grid; place-items: center; width: 26px; height: 26px; flex: none; border-radius: 7px; background: var(--bm-bg-card); color: #dc2626; }
.bp-chat-error-icon svg { width: 15px; height: 15px; }
.bp-chat-error-copy { flex: 1; min-width: 0; padding-top: 1px; }
.bp-chat-error-copy strong { display: block; color: var(--bm-text-primary); font-size: 13px; line-height: 1.5; }
.bp-chat-error-copy p { margin: 4px 0 0; color: var(--bm-text-secondary); font-size: 11.5px; line-height: 1.6; white-space: pre-wrap; overflow-wrap: anywhere; }
.bp-chat-error-copy .bp-chat-error-meta { color: var(--bm-text-muted); font: 10px/1.5 var(--bm-font-data); }
.bp-chat-error-dismiss { flex: none; width: 20px; height: 20px; padding: 0; border: 0; border-radius: 50%; background: transparent; color: var(--bm-text-muted); font-size: 15px; line-height: 1; cursor: pointer; }
.bp-chat-error-dismiss:hover { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.bp-chat-error-retry { flex: none; align-self: center; height: 28px; padding: 0 13px; border: 1px solid var(--bm-border-default); border-radius: 8px; background: var(--bm-bg-card); color: var(--bm-text-primary); font-size: 12px; }
.bp-chat-error-retry:hover { background: var(--bm-bg-hover); }
.bp-chat-error-retry:disabled { opacity: .55; cursor: default; }
.bp-image-viewer { position: fixed; inset: 0; z-index: 2000; display: flex; align-items: center; justify-content: center; padding: 28px; background: rgb(0 0 0 / .72); backdrop-filter: blur(3px); }
.bp-image-viewer img { max-width: min(92vw, 1600px); max-height: 88vh; object-fit: contain; border-radius: 8px; background: var(--bm-bg-card); box-shadow: 0 24px 80px rgb(0 0 0 / .45); cursor: zoom-out; }
.bp-image-viewer-close { position: absolute; top: 18px; right: 22px; display: grid; place-items: center; width: 34px; height: 34px; border: 0; border-radius: 50%; background: rgb(255 255 255 / .14); color: #fff; font-size: 22px; line-height: 1; }
.bp-image-viewer-close:hover { background: rgb(255 255 255 / .26); }
.bp-image-viewer-name { position: absolute; bottom: 18px; left: 50%; max-width: 80vw; overflow: hidden; transform: translateX(-50%); color: rgb(255 255 255 / .82); font-size: 11px; text-overflow: ellipsis; white-space: nowrap; }
.bp-image-menu { position: fixed; z-index: 2010; width: 178px; padding: 5px; border: 1px solid var(--bm-border-default); border-radius: 8px; background: var(--bm-bg-card); box-shadow: var(--bm-shadow-md); }
.bp-image-menu button { display: flex; align-items: center; justify-content: space-between; width: 100%; padding: 7px 9px; border: 0; border-radius: 5px; background: none; color: var(--bm-text-secondary); text-align: left; font-size: 12.5px; }
.bp-image-menu button:hover { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.bp-image-menu-key { color: var(--bm-text-muted); font: 10px var(--bm-font-data); }

/* ═══════════════════════════════════════════════════════════════
   BongMaster bencho-ui 卡片式 AI 对话界面（从 BongMaster 同步）
   ═══════════════════════════════════════════════════════════════ */
.bp-chat { position: relative; display: flex; width: calc(100% - 28px); height: calc(100vh - var(--bm-navbar-height) - 20px); margin: 10px 14px; min-width: 0; min-height: 0; overflow: hidden; border: 1px solid var(--bm-border-default); border-radius: 8px; background: var(--bm-bg-card); box-shadow: var(--bm-shadow-sm); --bp-chat-user-tint: color-mix(in srgb, var(--bm-accent-blue) 8%, var(--bm-bg-card)); --bp-chat-link: var(--bm-accent-blue-hover); --bp-chat-rail-width: 240px; }
.bp-chat-rail { display: flex; flex-direction: column; width: var(--bp-chat-rail-width); flex: none; min-height: 0; overflow: hidden; border-right: 1px solid var(--bm-border-default); background: var(--bm-bg-sidebar); transition: width 180ms cubic-bezier(.2, .7, .3, 1), border-color 160ms ease; }
.bp-chat.is-rail-collapsed .bp-chat-rail { width: 0; border-right-color: transparent; }
.bp-chat-rail-toggle { position: absolute; z-index: 8; top: 38%; left: var(--bp-chat-rail-width); transform: translate(-50%, -50%); display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 0; width: 20px; height: 34px; padding: 0; border: 1px solid var(--bm-border-default); border-radius: 999px; background: color-mix(in srgb, var(--bm-bg-card) 94%, transparent); color: var(--bm-text-secondary); box-shadow: 0 2px 7px rgb(55 53 47 / .1), inset 0 1px 0 #fff; cursor: pointer; overflow: hidden; transition: left 180ms cubic-bezier(.2, .7, .3, 1), width 180ms cubic-bezier(.2, .7, .3, 1), background 140ms ease, color 140ms ease, border-color 140ms ease, box-shadow 140ms ease; }
.bp-rail-toggle-chevron { width: 12px; height: 12px; flex: none; transition: transform 180ms ease; }
.bp-chat-rail-toggle:hover { width: 54px; flex-direction: row; gap: 2px; color: var(--bm-text-primary); border-color: var(--bm-border-strong, var(--bm-border-default)); background: var(--bm-bg-card); box-shadow: 0 4px 12px rgb(55 53 47 / .14), inset 0 1px 0 #fff; }
.bp-rail-toggle-label { max-width: 0; opacity: 0; overflow: hidden; white-space: nowrap; font-size: 10px; line-height: 1; transition: max-width 180ms ease, opacity 140ms ease; }
.bp-chat-rail-toggle:hover .bp-rail-toggle-label { max-width: 28px; opacity: 1; }
.bp-rail-toggle-close { display: none; }
.bp-chat.is-rail-collapsed .bp-chat-rail-toggle { left: 14px; }
.bp-chat.is-rail-collapsed .bp-rail-toggle-chevron { transform: rotate(180deg); }
.bp-chat.is-rail-collapsed .bp-rail-toggle-open { display: none; }
.bp-chat.is-rail-collapsed .bp-rail-toggle-close { display: inline; }
.bp-chat-rail-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; min-height: 49px; padding: 9px 10px; border-bottom: 1px solid var(--bm-border-subtle); }
.bp-chat-rail-title { display: flex; flex: 1; align-items: center; gap: 4px; min-width: 0; }
.bp-chat-rail-title h2 { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.bp-chat-codex-dot { position: relative; display: inline-grid; place-items: center; width: 14px; height: 14px; flex: none; }
.bp-chat-codex-dot::after { content: attr(data-tooltip); position: absolute; top: calc(100% + 8px); left: -6px; z-index: 90; padding: 4px 8px; border-radius: 6px; background: var(--bm-text-primary); color: #fff; font: 10.5px/1.4 var(--bm-font-body); white-space: nowrap; opacity: 0; transform: translateY(-2px); pointer-events: none; box-shadow: 0 4px 14px rgb(55 53 47 / .18); transition: opacity 120ms ease, transform 120ms ease; }
.bp-chat-codex-dot:hover::after { opacity: 1; transform: none; }
.bp-chat-codex-dot i { width: 7px; height: 7px; border-radius: 50%; background: #8b5cf6; box-shadow: 0 0 0 2px color-mix(in srgb, #8b5cf6 20%, transparent); }
.bp-chat-rail-actions { display: flex; flex: none; align-items: center; gap: 2px; }
.bp-chat-rail-actions > button { position: relative; width: 24px; height: 24px; }
.bp-chat-rail-actions > button::after { content: attr(data-tooltip); position: absolute; top: calc(100% + 7px); right: 0; z-index: 90; padding: 4px 8px; border-radius: 6px; background: var(--bm-text-primary); color: #fff; font: 10.5px/1.4 var(--bm-font-body); white-space: nowrap; opacity: 0; transform: translateY(-2px); pointer-events: none; box-shadow: 0 4px 14px rgb(55 53 47 / .18); transition: opacity 120ms ease, transform 120ms ease; }
.bp-chat-rail-actions > button:hover::after, .bp-chat-rail-actions > button:focus-visible::after { opacity: 1; transform: none; }
.bp-chat-rail-actions > button:hover, .bp-chat-rail-actions > button:focus-visible { z-index: 30; }
.bp-chat-new-session { display: grid; place-items: center; width: 27px; height: 27px; flex: none; padding: 0; border: 1px solid var(--bm-border-subtle); border-radius: 50%; background: color-mix(in srgb, var(--bm-bg-card) 82%, transparent); color: var(--bm-text-secondary); }
.bp-chat-new-session:hover:not(:disabled) { background: var(--bm-primary); color: #fff; }
.bp-chat-new-session:disabled svg { opacity: .45; }
.bp-chat-new-session svg { width: 14px; height: 14px; }
.bp-chat-mode-toggle { display: grid; place-items: center; width: 27px; height: 27px; flex: none; padding: 0; border: 1px solid var(--bm-border-subtle); border-radius: 50%; background: color-mix(in srgb, var(--bm-bg-card) 82%, transparent); color: var(--bm-text-secondary); transition: background var(--kimi-duration-fast) var(--kimi-ease-out), color var(--kimi-duration-fast) var(--kimi-ease-out); }
.bp-chat-mode-toggle:hover { background: var(--bm-bg-card); color: var(--bm-accent-blue); }
.bp-chat-mode-toggle svg { width: 13px; height: 13px; transition: transform var(--kimi-duration-fast) var(--kimi-ease-out); }
.bp-chat-mode-toggle:hover svg { transform: rotate(180deg); }
.bp-chat-codex-foot { margin: 0 12px 10px; padding: 9px 12px; border: 1px dashed var(--bm-border-subtle); border-radius: 10px; color: var(--bm-text-muted); font-size: 10px; text-align: center; }
.bp-chat-rail-head h2 { display: inline-block; margin: 0; color: var(--bm-text-primary); font: 600 17px/1.15 var(--bm-font-ui); letter-spacing: -.02em; transform-origin: left bottom; transition: transform 260ms cubic-bezier(.34, 1.56, .64, 1), color 180ms ease; }
.bp-chat-rail-head h2:hover { transform: rotate(-2deg) scale(1.03); color: color-mix(in srgb, var(--bm-text-primary) 78%, var(--bm-accent-blue)); }
.bp-chat-refresh, .bp-chat-search-toggle { display: grid; place-items: center; width: 27px; height: 27px; flex: none; padding: 0; border: 1px solid var(--bm-border-subtle); border-radius: 50%; background: color-mix(in srgb, var(--bm-bg-card) 82%, transparent); color: var(--bm-text-secondary); }
.bp-chat-search-toggle:hover { background: var(--bm-bg-card); color: var(--bm-accent-blue); }
.bp-chat-search-toggle svg { width: 13px; height: 13px; }
.bp-chat-head-search { display: flex; align-items: center; gap: 4px; width: 100%; }
.bp-chat-head-search .bm-form-control { flex: 1; min-width: 0; padding: 5px 8px; border-color: transparent; font-size: 12px; background: var(--bm-bg-hover); }
.bp-chat-search-close { display: grid; place-items: center; width: 22px; height: 22px; flex: none; padding: 0; border: 0; border-radius: 50%; background: transparent; color: var(--bm-text-muted); font-size: 15px; line-height: 1; }
.bp-chat-search-close:hover { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.bp-chat-refresh:hover:not(:disabled) { background: var(--bm-bg-card); color: var(--bm-accent-blue); }
.bp-chat-refresh svg { width: 14px; height: 14px; }
.bp-chat-refresh.spinning svg { animation: bpChatSpin 900ms linear infinite; }
@keyframes bpChatSpin { to { transform: rotate(360deg); } }
.bp-chat-status-tabs { position: relative; display: grid; grid-template-columns: 1fr 1fr; gap: 2px; margin: 8px 8px 4px; padding: 2px; border-radius: 9px; background: var(--bm-bg-hover); }
.bp-chat-tabs-thumb { position: absolute; top: 2px; bottom: 2px; left: 2px; width: calc(50% - 3px); border-radius: 7px; background: var(--bm-bg-card); box-shadow: 0 1px 3px rgb(0 0 0 / .1); pointer-events: none; transition: transform 240ms cubic-bezier(.3, .9, .35, 1); }
.bp-chat-status-tabs button { position: relative; z-index: 1; height: 27px; padding: 0 4px; border: 0; border-radius: 7px; background: transparent; color: var(--bm-text-secondary); font-size: 12.5px; transition: color var(--kimi-duration-fast) var(--kimi-ease-out); }
.bp-chat-status-tabs button:hover { color: var(--bm-text-primary); }
.bp-chat-status-tabs button.active { background: transparent; color: var(--bm-text-primary); font-weight: 650; box-shadow: none; }
.bp-chat-run-ring { width: 11px; height: 11px; flex: none; border-radius: 50%; background: conic-gradient(from 90deg, color-mix(in srgb, var(--bm-text-primary) 11%, transparent) 0 62%, color-mix(in srgb, var(--bm-text-primary) 58%, transparent) 62% 100%); -webkit-mask: radial-gradient(farthest-side, transparent calc(100% - 2px), #000 calc(100% - 1.5px)); mask: radial-gradient(farthest-side, transparent calc(100% - 2px), #000 calc(100% - 1.5px)); animation: bpChatRunRing 900ms linear infinite; }
.bp-chat-wait-dot { width: 6px; height: 6px; flex: none; border-radius: 50%; background: #f59e0b; box-shadow: 0 0 0 2px color-mix(in srgb, #f59e0b 18%, transparent); }
.bp-chat-failed { flex: none; padding: 0 5px; border-radius: 999px; background: color-mix(in srgb, #ef4444 12%, transparent); color: #b91c1c; font-size: 9px; line-height: 15px; }
.bp-chat-error-card { display: flex; gap: 9px; margin: 10px 0 16px; padding: 10px 12px; border: 1px solid color-mix(in srgb, #ef4444 30%, var(--bm-border-default)); border-radius: 10px; background: color-mix(in srgb, #ef4444 6%, var(--bm-bg-card)); }
.bp-chat-error-card > svg { width: 16px; height: 16px; flex: none; margin-top: 1px; color: #dc2626; }
.bp-chat-error-card strong { display: block; color: #b91c1c; font-size: 12.5px; font-weight: 600; }
.bp-chat-error-card p { margin: 3px 0 0; color: var(--bm-text-secondary); font: 10.5px/1.5 var(--bm-font-data); white-space: pre-wrap; }
@keyframes bpChatRunRing { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .bp-chat-run-ring { animation: none; } .bp-chat-side-btn .bp-chat-side-live { animation: none; } }
.bp-chat-filters { display: flex; gap: 3px; padding: 2px 8px 4px; }
.bp-chat-filter { height: 23px; padding: 0 8px; border: 0; border-radius: 5px; background: transparent; color: var(--bm-text-secondary); font-size: 11px; }
.bp-chat-filter:hover { background: var(--bm-bg-hover); }
.bp-chat-filter.active { background: var(--bm-bg-card); color: var(--bm-text-primary); font-weight: 650; box-shadow: var(--bm-shadow-sm); }
.bp-chat-filter span { margin-left: 3px; color: var(--bm-text-muted); font: 9px var(--bm-font-data); }
.bp-chat-list { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; padding: 2px 4px 10px; }

.bp-chat-row { position: relative; display: flex; align-items: center; min-width: 0; border-radius: 6px; user-select: none; }
.bp-chat-row:hover { background: var(--bm-bg-hover); }
.bp-chat-row.active { background: color-mix(in srgb, var(--bm-text-primary) 7%, var(--bm-bg-card)); color: var(--bm-text-primary); }
.bp-chat-row.active:hover { background: color-mix(in srgb, var(--bm-text-primary) 9.5%, var(--bm-bg-card)); }
.bp-chat-row.selected:not(.active) { background: var(--bm-bg-hover); }
.bp-chat-list.has-multi-selection .bp-chat-row.selected { background: color-mix(in srgb, var(--bm-text-primary) 8%, var(--bm-bg-card)); }
.bp-chat-list.has-multi-selection .bp-chat-row.selected .bp-chat-card { color: var(--bm-text-primary); }
.bp-chat-card { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 7px; min-width: 0; min-height: 35px; flex: 1; padding: 6px 8px 6px 7px; border: 0; border-radius: 6px; background: transparent; color: var(--bm-text-secondary); text-align: left; }
.bp-chat-row.active .bp-chat-card { color: var(--bm-text-primary); }
.bp-chat-card strong { min-width: 0; overflow: hidden; color: #1d1d1f; font-size: 14.5px; font-weight: 600; line-height: 1.45; text-overflow: ellipsis; white-space: nowrap; }
.bp-chat-row.active strong { color: var(--bm-text-primary); font-weight: 650; }
.bp-chat-pin { display: inline-block; margin-right: 5px; padding: 0 3px; border-radius: 3px; background: color-mix(in srgb, var(--bm-text-primary) 8%, transparent); color: var(--bm-text-secondary); font-size: 9px; font-weight: 650; vertical-align: 1px; }
.bp-chat-card-meta { display: inline-flex; align-items: center; gap: 5px; min-width: 0; color: var(--bm-text-muted); font: 10.5px var(--bm-font-data); }
.bp-chat-card-meta time { flex: none; }
.bp-chat-card-meta:has(.bp-chat-run-ring) time { display: none; }
.bp-chat-live { display: inline-flex; align-items: center; gap: 3px; flex: none; padding: 0 4px; border-radius: 999px; background: var(--bm-bg-hover); color: var(--bm-text-muted); font-size: 9px; line-height: 14px; }
.bp-chat-live i { width: 4px; height: 4px; border-radius: 50%; background: currentColor; }
.bp-chat-live.is-running { color: var(--bm-accent-blue); background: color-mix(in srgb, var(--bm-accent-blue) 10%, transparent); }
.bp-chat-live.is-running i { animation: bpChatLiveDot 1.2s var(--kimi-ease-in-out) infinite; }
@keyframes bpChatLiveDot { 0%, 100% { opacity: 1; } 50% { opacity: .3; } }
.bp-chat-live.is-approval, .bp-chat-live.is-question { color: #b45309; background: color-mix(in srgb, #f59e0b 13%, transparent); }
.bp-chat-live.is-done { color: #15803d; background: color-mix(in srgb, #22c55e 12%, transparent); }
.bp-chat-live.is-failed { color: #b91c1c; background: color-mix(in srgb, #ef4444 10%, transparent); }
.bp-chat-live.is-stopped { color: var(--bm-text-muted); }
.bp-chat-menu-trigger { display: grid; place-items: center; width: 22px; height: 22px; flex: none; margin-right: 2px; padding: 0; border: 0; border-radius: 5px; background: transparent; color: var(--bm-text-muted); opacity: .55; }
.bp-chat-row:hover .bp-chat-menu-trigger, .bp-chat-row.active .bp-chat-menu-trigger, .bp-chat-menu-trigger:focus-visible { opacity: 1; }
.bp-chat-menu-trigger:hover { background: var(--bm-bg-card); color: var(--bm-text-primary); }
.bp-chat-row.active .bp-chat-menu-trigger { color: color-mix(in srgb, var(--bm-bg-card) 70%, transparent); }
.bp-chat-row.active .bp-chat-menu-trigger:hover { background: color-mix(in srgb, var(--bm-bg-card) 16%, transparent); color: var(--bm-bg-card); }
.bp-chat-menu-trigger svg { width: 14px; height: 14px; }
.bp-chat-children-toggle { display: flex; align-items: center; gap: 4px; width: 100%; padding: 2px 9px 5px 22px; border: 0; background: transparent; color: var(--bm-text-muted); font-size: 10.5px; text-align: left; }
.bp-chat-children-toggle svg { width: 11px; height: 11px; }
.bp-chat-children-toggle:hover { color: var(--bm-accent-blue-hover); }
.bp-chat-children { margin-left: 13px; padding-left: 5px; border-left: 1px solid var(--bm-border-default); }
.bp-chat-row.is-sub { margin-left: 0; }
.bp-chat-card.is-sub { min-height: 31px; padding-block: 5px; }
.bp-chat-card.is-sub strong { font-size: 12px; }
.bp-chat-empty-list { padding: 24px 10px; color: var(--bm-text-muted); text-align: center; font-size: 12px; }
.bp-chat-main { position: relative; display: flex; flex-direction: column; flex: 1; min-width: 0; background: var(--bm-bg-card); zoom: var(--bp-chat-zoom, 1); transition: padding-left 180ms cubic-bezier(.2, .7, .3, 1); }
.bp-chat-main.is-composer-expanded .bp-chat-thread,
.bp-chat-main.is-composer-expanded .bp-chat-latest { display: none; }
.bp-chat.is-rail-collapsed .bp-chat-main { padding-left: 24px; }
.bp-chat-head { display: flex; align-items: center; gap: 8px; min-height: 49px; flex: none; padding: 10px 18px; border-bottom: 1px solid var(--bm-border-subtle); }
.bp-chat-head h2 { min-width: 0; overflow: hidden; font-family: var(--bm-font-ui); font-size: 14px; font-weight: 600; letter-spacing: -.01em; text-overflow: ellipsis; white-space: nowrap; }
.bp-chat-head-title { display: inline-flex; align-items: center; gap: 4px; min-width: 0; max-width: 100%; margin: -3px 0 -3px -6px; padding: 3px 6px; border: 1px solid transparent; border-radius: 6px; background: transparent; color: var(--bm-text-primary); font-family: var(--bm-font-ui); font-size: 14px; font-weight: 600; letter-spacing: -.01em; white-space: nowrap; cursor: pointer; transition: background 140ms ease, border-color 140ms ease; }
.bp-chat-head-title > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.bp-chat-head-title svg { width: 12px; height: 12px; flex: none; color: var(--bm-text-muted); transition: transform 160ms ease, color 140ms ease; }
.bp-chat-head-title:hover, .bp-chat-head-title.active { background: var(--bm-bg-hover); border-color: var(--bm-border-subtle); }
.bp-chat-head-title:hover svg { color: var(--bm-text-secondary); }
.bp-chat-head-title.active svg { transform: rotate(180deg); }
.bp-chat-quick-switch { position: fixed; z-index: 75; display: flex; flex-direction: column; gap: 1px; width: min(264px, calc(100vw - 16px)); max-height: min(330px, 52vh); padding: 4px; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; border: 1px solid rgb(0 0 0 / .08); border-radius: 10px; background: var(--bm-bg-card); color: var(--bm-text-primary); box-shadow: 0 1px 2px rgb(0 0 0 / .05), 0 8px 24px rgb(0 0 0 / .12); animation: bp-chat-menu-in 120ms cubic-bezier(.22, 1, .36, 1); }
.bp-chat-quick-item { display: flex; align-items: center; gap: 8px; width: 100%; height: 30px; min-height: 30px; padding: 0 8px; border: 0; border-radius: 6px; background: transparent; color: var(--bm-text-primary); font-size: 12.5px; line-height: 1.2; text-align: left; }
.bp-chat-quick-item:hover, .bp-chat .bp-chat-quick-item:focus-visible { background: var(--bm-bg-hover); outline: none; }
.bp-chat-quick-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 400; }
.bp-chat-quick-time { flex: none; color: var(--bm-text-muted); font: 10px var(--bm-font-data); white-space: nowrap; }
.bp-chat-quick-empty { margin: 0; padding: 9px 8px; color: var(--bm-text-muted); font-size: 11.5px; text-align: center; }
.bp-chat-side-btn { display: inline-flex; align-items: center; gap: 4px; flex: none; height: 24px; margin-left: auto; padding: 0 7px; border: 1px solid var(--bm-border-subtle); border-radius: 999px; background: transparent; color: var(--bm-text-muted); font-size: 10.5px; }
.bp-chat-side-btn:hover { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.bp-chat-side-btn.active { border-color: var(--bm-accent-blue); color: var(--bm-accent-blue); background: color-mix(in srgb, var(--bm-accent-blue) 7%, transparent); }
.bp-chat-side-btn svg { width: 13px; height: 13px; }
.bp-chat-side-btn.is-running { border-color: color-mix(in srgb, var(--bm-accent-blue) 45%, var(--bm-border-subtle)); color: var(--bm-accent-blue); }
.bp-chat-side-btn .bp-chat-side-live { width: 5px; height: 5px; margin-left: 1px; flex: none; border-radius: 50%; background: currentColor; animation: bpChatSideLive 1.1s var(--kimi-ease-in-out) infinite; }
@keyframes bpChatSideLive { 0%, 100% { opacity: .3; transform: scale(.75); } 50% { opacity: 1; transform: scale(1); } }
.bp-chat-fork-hint { margin: 0; color: var(--bm-text-muted); font-size: 10px; line-height: 1.5; }
.bp-chat-parent { max-width: 34%; overflow: hidden; color: var(--bm-text-muted); font-size: 10px; text-overflow: ellipsis; white-space: nowrap; }
.bp-chat-notice { display: flex; align-items: center; gap: 8px; justify-content: space-between; margin: 7px 16px 0; }
.bp-chat-notice span { min-width: 0; overflow-wrap: anywhere; }
.bp-chat-notice-close { flex: none; width: 18px; height: 18px; padding: 0; border: 0; border-radius: 50%; background: transparent; color: var(--bm-text-muted); font-size: 14px; line-height: 1; cursor: pointer; }
.bp-chat-notice-close:hover { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.bp-kimi-auth-strip { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin: 10px 16px 0; padding: 8px 10px 8px 12px; border: 1px solid color-mix(in srgb, #f59e0b 35%, var(--bm-border-subtle)); border-radius: 8px; background: color-mix(in srgb, #f59e0b 9%, var(--bm-bg-card)); color: var(--bm-text-secondary); font-size: 11.5px; }
.bp-kimi-auth-strip span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bp-kimi-auth-strip .bm-btn { flex: none; }
/* Chat dialogs: quiet GPT-style sheet. */
.bp-dialog.bp-chat-rename { width: min(92vw, 444px); max-width: 444px; padding: 0; overflow: hidden; border: 1px solid color-mix(in srgb, var(--bm-text-primary) 8%, transparent); border-radius: 18px; background: var(--bm-bg-card); box-shadow: 0 24px 64px rgb(0 0 0 / .2), 0 4px 14px rgb(0 0 0 / .06); }
.bp-dialog.bp-chat-rename::before { display: none; }
.bp-chat-rename::backdrop { background: rgb(15 15 15 / .34); backdrop-filter: blur(3px); -webkit-backdrop-filter: blur(3px); }
.bp-chat-rename .bm-modal-header { padding: 20px 22px 10px; border-bottom: 0; }
.bp-chat-rename .bm-modal-header h2 { color: var(--bm-text-primary); font-family: var(--bm-font-ui); font-size: 17px; font-weight: 650; letter-spacing: -.015em; }
.bp-chat-rename .bm-modal-body { padding: 0 22px 20px; }
.bp-chat-rename .bm-modal-body label { display: block; color: var(--bm-text-secondary); font-family: var(--bm-font-ui); font-size: 12.5px; font-weight: 500; }
.bp-chat-rename .bm-form-control { width: 100%; height: 40px; margin-top: 8px; padding: 0 12px; border: 1px solid color-mix(in srgb, var(--bm-text-primary) 12%, transparent); border-radius: 10px; background: color-mix(in srgb, var(--bm-bg-card) 96%, var(--bm-text-primary)); color: var(--bm-text-primary); font: 400 14px/1.3 var(--bm-font-ui); box-shadow: none; transition: border-color 140ms ease, box-shadow 140ms ease; }
.bp-chat-rename .bm-form-control:focus { outline: none; border-color: color-mix(in srgb, var(--bm-text-primary) 26%, transparent); box-shadow: 0 0 0 3px rgb(13 13 13 / .06); }
.bp-chat-rename .bm-modal-footer { gap: 8px; padding: 0 22px 20px; border-top: 0; }
.bp-chat-rename .bm-btn { min-height: 38px; padding: 0 17px; border: 0; border-radius: 999px; font: 500 13px var(--bm-font-ui); white-space: nowrap; }
.bp-chat-rename .bm-btn-ghost { background: transparent; color: var(--bm-text-secondary); }
.bp-chat-rename .bm-btn-ghost:hover:not(:disabled) { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.bp-chat-rename .bm-btn-primary { background: var(--bm-primary); color: #fff; box-shadow: none; }
.bp-chat-rename .bm-btn-primary:hover:not(:disabled) { background: var(--bm-primary-hover); }
.bp-chat-rename .bm-btn-danger { background: #d93025; color: #fff; }
.bp-chat-rename .bm-btn-danger:hover:not(:disabled) { background: #b42318; }
.bp-chat-rename .bm-btn:disabled { opacity: .5; }
.bp-chat-rename .bp-chat-fork-hint { margin: 10px 0 0; color: var(--bm-text-muted); font: 400 11.5px/1.55 var(--bm-font-ui); }
.bp-chat-thread { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: none; scrollbar-gutter: stable; }
.bp-chat-thread.is-scrolled { mask-image: linear-gradient(to bottom, transparent 0, #000 28px); -webkit-mask-image: linear-gradient(to bottom, transparent 0, #000 28px); }
.bp-kimi-working-row { padding: 2px 0 4px; }
.bp-kimi-working-row.is-static .wi-label { display: none; }
.bp-chat-transcript { width: min(100%, 1600px); min-height: 100%; margin: 0 auto; padding: 24px 40px 72px; user-select: text; -webkit-user-select: text; }
.bp-chat-load-earlier { display: flex; justify-content: center; padding: 4px 0 14px; }
.bp-chat-load-earlier button { height: 26px; padding: 0 12px; border: 1px solid var(--bm-border-subtle); border-radius: 999px; background: var(--bm-bg-card); color: var(--bm-text-secondary); font-size: 10.5px; }
.bp-chat-load-earlier button:hover { border-color: var(--bm-border-default); color: var(--bm-text-primary); }
.bp-chat-markdown, .bp-chat-user-text { user-select: text; -webkit-user-select: text; }
.bp-chat-jumps { position: absolute; left: 5px; top: 50%; z-index: 3; display: flex; flex-direction: column; gap: 4px; max-height: 66%; padding: 2px 0; transform: translateY(-50%); }
.bp-chat-jump { position: relative; width: 13px; height: 3px; padding: 0; border: 0; border-radius: 2px; background: color-mix(in srgb, var(--bm-text-muted) 34%, transparent); cursor: pointer; transition: background 140ms ease, width 140ms ease; }
.bp-chat-jump:hover, .bp-chat-jump.active { width: 21px; background: var(--bm-accent-blue); }
.bp-chat-jump span { position: absolute; left: 27px; top: 50%; max-width: 280px; overflow: hidden; padding: 4px 8px; border-radius: 7px; background: var(--bm-text-primary); color: var(--bm-bg-card); font-size: 10px; white-space: nowrap; text-overflow: ellipsis; opacity: 0; pointer-events: none; transform: translateY(-50%) scale(.96); transition: opacity 140ms ease, transform 140ms ease; }
.bp-chat-jump:hover span { opacity: 1; transform: translateY(-50%) scale(1); }
.bp-chat-msg { margin: 0 0 18px; opacity: 1; translate: 0; transition: opacity 180ms ease-out, translate 180ms ease-out; }
.bp-chat button:active:not(:disabled) { scale: .97; }
.bp-chat-user { display: flex; flex-direction: column; align-items: flex-end; margin-top: 28px; }
.bp-chat-user.is-chip-only { margin-top: 12px; }
.bp-chat-user-pills { display: flex; flex-direction: column; align-items: flex-end; gap: 6px; max-width: min(82%, 650px); margin-bottom: 6px; }
.bp-chat-user-pill { display: inline-flex; align-items: center; gap: 8px; max-width: 100%; padding: 10px 14px; border-radius: 16px; background: color-mix(in srgb, var(--bm-text-primary) 5%, var(--bm-bg-card)); color: var(--bm-accent-blue, #2563eb); font-size: 14px; line-height: 1.35; }
.bp-chat-user-pill svg { width: 17px; height: 17px; flex: none; }
.bp-chat-user-pill-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bp-chat-user-card { max-width: min(82%, 650px); overflow: hidden; border-radius: 24px; corner-shape: superellipse(1.35); background: var(--bp-chat-user-tint, var(--bm-bg-hover)); color: var(--bm-text-primary); }
.bp-chat-user-content { position: relative; padding: 12px 15px; }
.bp-chat-user-content.is-collapsed { max-height: 164px; overflow: hidden; }
.bp-chat-user-content.is-collapsed::after { position: absolute; right: 0; bottom: 0; left: 0; height: 54px; background: linear-gradient(transparent, var(--bp-chat-user-tint, var(--bm-bg-hover)) 85%); content: ''; pointer-events: none; }
.bp-chat-user-text { font-size: 14.5px; line-height: 1.72; overflow-wrap: anywhere; white-space: pre-wrap; }
.bp-chat-expand-user { position: relative; z-index: 1; display: flex; align-items: center; gap: 2px; margin: -3px auto 7px; padding: 3px 9px; border: 1px solid var(--bm-border-subtle); border-radius: 10px; background: var(--bm-bg-card); color: var(--bm-text-secondary); font-size: 10px; }
.bp-chat-expand-user svg { width: 11px; height: 11px; }
.bp-chat-attachments { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 7px; margin-top: 9px; }
.bp-chat-attachments img { display: block; width: 100%; max-height: 320px; object-fit: contain; border-radius: 7px; background: var(--bm-bg-card); }
.bp-chat-attachment-fallback { display: block; padding: 9px; border: 1px dashed var(--bm-border-default); border-radius: 7px; color: var(--bm-text-muted); font-size: 10px; overflow-wrap: anywhere; }
.bp-chat-actions { display: flex; align-items: center; justify-content: flex-end; gap: 7px; min-height: 18px; margin-top: 2px; color: var(--bm-text-muted); font-size: 9.5px; opacity: 0; transition: opacity 120ms ease; }
.bp-chat-steer-meta { display: flex; justify-content: flex-end; margin: 4px 0 0; user-select: none; }
.bp-chat-steer-receipt { display: inline-flex; align-items: center; gap: 4px; color: var(--bm-text-muted); font-size: 11px; line-height: 1.5; white-space: nowrap; }
.bp-chat-steer-receipt.is-accepted { color: var(--bm-accent-blue); }
.bp-chat-msg:hover > .bp-chat-actions, .bp-chat-msg:focus-within > .bp-chat-actions { opacity: 1; }
.bp-chat-actions button { padding: 2px 3px; border: 0; background: transparent; color: inherit; font-size: 10px; }
.bp-chat-action-btn { display: inline-grid !important; place-items: center; width: 18px; height: 18px; padding: 0 !important; border-radius: 4px; opacity: .7; }
.bp-chat-action-btn:hover { background: var(--bm-bg-hover); color: var(--bm-text-primary); opacity: 1; }
.bp-chat-action-btn svg { width: 13px; height: 13px; }
.bp-chat-actions button:hover { color: var(--bm-text-primary); }
.bp-chat-assistant-item { margin-bottom: 14px; }
.bp-chat-assistant-item .bp-chat-markdown :deep(p:last-child) { margin-bottom: 0; }
.bp-chat-assistant-item.is-streaming .bp-chat-markdown > :last-child::after { content: ''; display: inline-block; width: 2px; height: 1.02em; margin-left: 2px; border-radius: 1px; background: currentColor; opacity: .55; vertical-align: -2px; animation: bp-chat-caret 1s steps(2, start) infinite; }
@keyframes bp-chat-caret { 50% { opacity: 0; } }
.bp-chat-markdown :deep(h5), .bp-chat-markdown :deep(h6) { font-family: inherit; }
.bp-chat-assistant-item .bp-chat-actions { justify-content: flex-start; }
.bp-chat-copy-all { display: flex; align-items: center; gap: 2px; margin: 6px 0 4px; }
.bp-chat-copy-all-btn { display: inline-grid; place-items: center; width: 30px; height: 30px; padding: 0; border: 0; border-radius: 8px; background: transparent; color: var(--bm-text-muted); opacity: .78; cursor: pointer; transition: color 120ms ease, background 120ms ease, opacity 120ms ease; }
.bp-chat-copy-all-btn:hover:not(:disabled) { background: var(--bm-bg-hover); color: var(--bm-text-primary); opacity: 1; }
.bp-chat-copy-all-btn:disabled { opacity: .4; cursor: default; }
.bp-chat-copy-all-btn.is-copied { color: var(--bm-accent-blue); }
.bp-chat-copy-all-btn svg { width: 17px; height: 17px; }
.bp-chat-end-time { margin-left: 8px; color: var(--bm-text-muted); font-size: 12.5px; line-height: 1; opacity: 0; transform: translateX(-3px); transition: opacity 140ms ease, transform 140ms ease; pointer-events: none; }
.bp-chat-copy-all:hover .bp-chat-end-time, .bp-chat-copy-all:focus-within .bp-chat-end-time { opacity: 1; transform: none; }
.bp-chat-markdown { color: var(--bm-text-primary); font-family: var(--bm-font-ui); font-size: 15px; line-height: 1.78; overflow-wrap: anywhere; }
.bp-chat-markdown :deep(p) { margin: 0 0 12px; }
.bp-chat-markdown :deep(p:last-child) { margin-bottom: 0; }
.bp-chat-markdown :deep(h1), .bp-chat-markdown :deep(h2), .bp-chat-markdown :deep(h3), .bp-chat-markdown :deep(h4) { margin: 20px 0 8px; font-family: inherit; font-size: 17px; font-weight: 650; line-height: 1.45; }
.bp-chat-markdown :deep(ul), .bp-chat-markdown :deep(ol) { margin: 6px 0 12px; padding-left: 23px; }
.bp-chat-markdown :deep(li) { margin: 3px 0; padding-left: 2px; }
.bp-chat-markdown :deep(a) { color: var(--bp-chat-link, var(--bm-accent-blue-hover)); text-decoration: none; }
.bp-chat-markdown :deep(a:hover) { text-decoration: underline; text-underline-offset: 3px; }
.bp-chat-markdown :deep(a.bp-chat-file-link) { color: var(--bp-chat-link, var(--bm-accent-blue-hover)); text-decoration: underline; text-underline-offset: 2px; text-decoration-thickness: 1px; cursor: pointer; }
.bp-chat-markdown :deep(a.bp-chat-file-link:hover) { color: color-mix(in srgb, var(--bp-chat-link, var(--bm-accent-blue)) 76%, var(--bm-text-primary)); }
.bp-chat-markdown :deep(code) { padding: 1px 4px; border-radius: 4px; background: var(--bm-bg-hover); font: 12.5px var(--bm-font-mono); }
.bp-chat-markdown :deep(blockquote) { margin: 10px 0; padding: 2px 0 2px 12px; border-left: 2px solid var(--bm-border-strong); color: var(--bm-text-secondary); }
.bp-chat-markdown :deep(table) { width: max-content; max-width: 100%; margin: 10px 0 14px; border-collapse: collapse; font-size: 12.5px; }
.bp-chat-markdown :deep(th), .bp-chat-markdown :deep(td) { padding: 6px 9px; border: 1px solid var(--bm-border-default); text-align: left; }
.bp-chat-markdown :deep(th) { background: var(--bm-bg-hover); font-weight: 600; }
.bp-chat-markdown :deep(img) { max-width: 100%; }
.bp-chat-markdown :deep(hr) { margin: 20px 0; border: 0; border-top: 1px solid var(--bm-border-subtle); }
.bp-chat-markdown :deep(.katex) { font-size: 1.04em; }
.bp-chat-markdown :deep(.katex-display) { margin: 12px 0; padding: 4px 0; overflow-x: auto; overflow-y: hidden; }
.bp-chat-markdown :deep(.bp-chat-math-block) { margin: 4px 0 10px; overflow-x: auto; }
.bp-chat-markdown :deep(.bp-chat-code) { margin: 10px 0 14px; overflow: hidden; border: 1px solid var(--bm-border-subtle); border-radius: 8px; background: var(--bm-bg-page); }
.bp-chat-markdown :deep(.bp-chat-code-head) { display: flex; align-items: center; justify-content: space-between; padding: 5px 9px; border-bottom: 1px solid var(--bm-border-subtle); color: var(--bm-text-muted); font: 10px var(--bm-font-data); }
.bp-chat-markdown :deep(.bp-chat-code-head button) { padding: 1px 4px; border: 0; background: transparent; color: var(--bm-text-muted); font-size: 9px; }
.bp-chat-markdown :deep(.bp-chat-code-head button:hover) { color: var(--bm-text-primary); }
.bp-chat-markdown :deep(.bp-chat-code pre) { margin: 0; padding: 12px 14px; overflow: auto; font: 12.5px/1.65 var(--bm-font-mono); tab-size: 2; }
.bp-chat-markdown :deep(.bp-chat-code code) { padding: 0; background: transparent; font: inherit; }
.bp-chat-markdown :deep(.bp-chat-code .hljs-keyword), .bp-chat-markdown :deep(.bp-chat-code .hljs-selector-tag), .bp-chat-markdown :deep(.bp-chat-code .hljs-literal) { color: #8250df; }
.bp-chat-markdown :deep(.bp-chat-code .hljs-string), .bp-chat-markdown :deep(.bp-chat-code .hljs-attr) { color: #0a7d4f; }
.bp-chat-markdown :deep(.bp-chat-code .hljs-number), .bp-chat-markdown :deep(.bp-chat-code .hljs-title), .bp-chat-markdown :deep(.bp-chat-code .hljs-built_in) { color: #0969da; }
.bp-chat-markdown :deep(.bp-chat-code .hljs-comment) { color: var(--bm-text-muted); }
.bp-chat-msg.bp-chat-reasoning { margin-bottom: 4px; }
.bp-chat-reasoning summary { display: flex; align-items: center; gap: 6px; width: fit-content; max-width: 100%; padding: 1px 0; color: var(--bm-text-secondary); font-size: 13px; line-height: 1.45; cursor: pointer; list-style: none; user-select: none; }
.bp-chat-reasoning summary::-webkit-details-marker { display: none; }
.bp-chat-reasoning summary::before { display: none; content: none; }
.bp-chat-reasoning[open] > summary::before { transform: none; }
.bp-chat-reasoning-content { margin: 7px 0 0 5px; padding: 8px 0 8px 13px; border-left: 1px solid var(--bm-border-default); color: var(--bm-text-secondary); font-size: 12.5px; line-height: 1.7; overflow-wrap: anywhere; white-space: pre-wrap; }
.bp-chat-commentary { margin-bottom: 4px; }
.bp-chat-commentary > summary { display: flex; align-items: center; gap: 6px; width: fit-content; max-width: 100%; padding: 0; color: var(--bm-text-secondary); font-size: 13px; line-height: 1.35; cursor: pointer; list-style: none; user-select: none; }
.bp-chat-commentary > summary::-webkit-details-marker { display: none; }
.bp-chat-commentary > summary::before { display: none; content: none; }
.bp-chat-commentary[open] > summary::before { transform: none; }
.bp-chat-commentary-body { margin: 6px 0 0 5px; padding-left: 13px; border-left: 1px solid var(--bm-border-default); color: var(--bm-text-secondary); font-size: 12.5px; line-height: 1.65; }
.bp-chat-commentary-body p { margin: 0 0 8px; white-space: pre-wrap; }
.bp-chat-commentary-body p:last-child { margin-bottom: 0; }
.bp-chat-reasoning-part { margin: 0 0 8px; }
.bp-chat-reasoning-part:last-child { margin-bottom: 0; }
.bp-chat-msg.bp-chat-skill { margin-bottom: 6px; }
.bp-chat-msg.bp-chat-skill + .bp-chat-msg:not(.bp-chat-skill) { margin-top: 12px; }
.bp-chat-skill { display: flex; align-items: center; gap: 6px; min-width: 0; color: var(--bm-text-muted); font-size: 12px; }
.bp-chat-skill svg { width: 13px; height: 13px; flex: none; }
.bp-chat-skill strong { min-width: 0; overflow: hidden; color: var(--bm-text-secondary); font-weight: 500; text-overflow: ellipsis; white-space: nowrap; }
.bp-chat-skill time { margin-left: auto; font: 9px var(--bm-font-data); }
.bp-chat-row-icon { display: inline-grid; place-items: center; width: 16px; height: 16px; flex: none; color: var(--bm-text-muted); }
.bp-chat-row-icon svg { width: 14px; height: 14px; }
.bp-chat-row-time { flex: none; margin-left: 2px; color: var(--bm-text-muted); font-size: 11px; line-height: 1.5; }
.bp-chat-row-chevron { width: 11px; height: 11px; flex: none; margin-left: 1px; color: var(--bm-text-muted); opacity: .7; transition: transform 180ms cubic-bezier(.24, 1, .4, 1); }
.bp-chat-reasoning[open] > summary .bp-chat-row-chevron, .bp-chat-commentary[open] > summary .bp-chat-row-chevron { transform: rotate(90deg); }
.bp-chat-activity { margin: 1px 0; border: 0; border-radius: 0; background: transparent; overflow: visible; }
/* 展开/收起：给 details 内容做高度过渡（Electron 41 / Chromium 146 支持） */
.bp-chat-activity, .bp-chat-tool-detail, .bp-chat-reasoning, .bp-chat-commentary, .bp-chat-compaction, .bp-chat-filechanges { interpolate-size: allow-keywords; }
.bp-chat-activity::details-content, .bp-chat-tool-detail::details-content, .bp-chat-reasoning::details-content, .bp-chat-commentary::details-content, .bp-chat-compaction::details-content, .bp-chat-filechanges::details-content { block-size: 0; overflow: clip; content-visibility: hidden; transition: block-size 300ms cubic-bezier(.24, 1, .4, 1), content-visibility 300ms allow-discrete; }
.bp-chat-activity[open]::details-content, .bp-chat-tool-detail[open]::details-content, .bp-chat-reasoning[open]::details-content, .bp-chat-commentary[open]::details-content, .bp-chat-compaction[open]::details-content, .bp-chat-filechanges[open]::details-content { block-size: auto; content-visibility: visible; }
.bp-chat-activity > summary { display: flex; align-items: flex-start; gap: 7px; padding: 2px 2px; color: var(--bm-text-secondary); font-size: 13px; line-height: 1.45; cursor: pointer; list-style: none; user-select: none; }
.bp-chat-activity > summary::-webkit-details-marker { display: none; }
.bp-chat-activity-copy { display: flex; flex: 1; min-width: 0; flex-direction: column; gap: 2px; }
.bp-chat-activity-main { overflow-wrap: anywhere; }
.bp-chat-activity.is-running .bp-chat-activity-main { color: transparent; background: linear-gradient(90deg, var(--bm-text-secondary) 0%, var(--bm-text-secondary) 34%, var(--bm-text-primary) 48%, var(--bm-text-secondary) 62%, var(--bm-text-secondary) 100%); background-size: 260% 100%; -webkit-background-clip: text; background-clip: text; animation: bp-chat-shimmer 1.7s linear infinite; }
.bp-chat-activity.is-running .bp-chat-row-icon { animation: bp-chat-icon-pulse 1.5s ease-in-out infinite; }
@keyframes bp-chat-shimmer { from { background-position: 130% 0; } to { background-position: -130% 0; } }
@keyframes bp-chat-icon-pulse { 0%, 100% { opacity: .55; } 50% { opacity: 1; } }
.bp-chat-activity-chevron { width: 11px; height: 11px; flex: none; margin-top: 2px; color: var(--bm-text-muted); transition: transform 200ms cubic-bezier(.24, 1, .4, 1); }
.bp-chat-activity[open] > summary .bp-chat-activity-chevron, .bp-chat-compaction[open] > summary .bp-chat-activity-chevron { transform: rotate(90deg); }
.bp-chat-activity[open] > summary { border-bottom: 0; }
.bp-chat-activity-body { margin: 0; padding: 0 0 2px 17px; border-left: 0; }
.bp-chat-filechanges { margin: 6px 0 10px; border: 1px solid var(--bm-border-default); border-radius: 8px; background: var(--bm-bg-card); overflow: clip; }
.bp-chat-filechanges-head { display: flex; align-items: center; gap: 7px; padding: 6px 10px; color: var(--bm-text-secondary); font-size: 11.5px; list-style: none; cursor: pointer; user-select: none; }
.bp-chat-filechanges-head::-webkit-details-marker { display: none; }
.bp-chat-filechanges[open] .bp-chat-filechanges-head { border-bottom: 1px solid var(--bm-border-subtle); }
.bp-chat-filechanges-head svg { width: 14px; height: 14px; flex: none; color: var(--bm-text-muted); }
.bp-chat-filechanges-total { display: inline-flex; gap: 6px; margin-left: auto; font: 600 11px var(--bm-font-data); }
.bp-chat-filechange { display: flex; align-items: center; gap: 8px; width: 100%; padding: 5px 10px; border: 0; background: transparent; text-align: left; }
.bp-chat-filechange + .bp-chat-filechange { border-top: 1px solid var(--bm-border-subtle); }
.bp-chat-filechange:hover { background: var(--bm-bg-hover); }
.bp-chat-filechange-name { min-width: 0; overflow: hidden; color: var(--bm-text-primary); font-size: 12.5px; text-overflow: ellipsis; white-space: nowrap; }
.bp-chat-filechange-dir { flex: none; max-width: 34%; overflow: hidden; color: var(--bm-text-muted); font-size: 10.5px; text-overflow: ellipsis; white-space: nowrap; }
.bp-chat-filechange-stat { display: inline-flex; gap: 6px; margin-left: auto; flex: none; font: 600 11px var(--bm-font-data); }
.bp-chat-filechanges-total b, .bp-chat-filechange-stat b { color: #15803d; font-weight: 600; }
.bp-chat-filechanges-total i, .bp-chat-filechange-stat i { color: #b91c1c; font-style: normal; }
.bp-chat-compaction { margin: 10px 0; border: 1px solid var(--bm-border-subtle); border-radius: 10px; background: color-mix(in srgb, var(--bm-accent-blue) 4%, var(--bm-bg-card)); overflow: clip; }
.bp-chat-compaction > summary { display: flex; align-items: flex-start; gap: 8px; padding: 10px 12px; cursor: pointer; list-style: none; user-select: none; }
.bp-chat-compaction > summary::-webkit-details-marker { display: none; }
.bp-chat-compaction-copy { display: flex; flex: 1; min-width: 0; flex-direction: column; gap: 2px; }
.bp-chat-compaction-title { color: var(--bm-text-secondary); font-size: 13px; }
.bp-chat-compaction-meta { color: var(--bm-text-muted); font: 9.5px var(--bm-font-data); }
.bp-chat-compaction[open] > summary { border-bottom: 1px solid var(--bm-border-subtle); }
.bp-chat-compaction-body { max-height: 340px; overflow: auto; padding: 9px 12px 12px; color: var(--bm-text-secondary); font-size: 12.5px; line-height: 1.7; overflow-wrap: anywhere; }
.bp-chat-tool-detail { margin: 0; border: 0; border-radius: 0; background: transparent; }
.bp-chat-tool-detail + .bp-chat-tool-detail { border-top: 1px solid var(--bm-border-subtle); }
.bp-chat-tool-detail > summary { display: flex; align-items: center; gap: 7px; min-width: 0; padding: 4px; color: var(--bm-text-secondary); font-size: 12.5px; cursor: pointer; list-style: none; }
.bp-chat-tool-detail > summary::-webkit-details-marker { display: none; }
.bp-chat-tool-icon { display: inline-grid; place-items: center; width: 16px; height: 16px; flex: none; color: var(--bm-text-muted); }
.bp-chat-tool-icon svg { width: 14px; height: 14px; }
.bp-chat-tool-state { position: relative; display: inline-grid; justify-items: end; flex: none; min-width: 34px; color: var(--bm-text-muted); font-size: 11px; }
.bp-chat-tool-state > span { grid-area: 1 / 1; display: inline-flex; align-items: center; gap: 4px; transition: opacity 150ms ease, transform 150ms ease; }
.bp-chat-tool-state .st-done, .bp-chat-tool-state .st-error { opacity: 0; transform: translateY(3px); }
.bp-chat-tool-state[data-state='done'] .st-run, .bp-chat-tool-state[data-state='error'] .st-run { opacity: 0; transform: translateY(-3px); }
.bp-chat-tool-state[data-state='done'] .st-done { opacity: 1; transform: none; }
.bp-chat-tool-state[data-state='error'] .st-error { opacity: 1; transform: none; color: var(--bm-accent-danger); }
.bp-chat-tool-state .st-run i { width: 4px; height: 4px; border-radius: 50%; background: var(--bm-accent-blue); animation: bp-chat-tool-dot 1.1s ease-in-out infinite; }
@keyframes bp-chat-tool-dot { 0%, 100% { opacity: .35; transform: scale(.8); } 50% { opacity: 1; transform: scale(1); } }
.bp-chat-tool-chevron { width: 10px; height: 10px; flex: none; color: var(--bm-text-muted); opacity: .65; transition: transform 180ms cubic-bezier(.24, 1, .4, 1); }
.bp-chat-tool-detail[open] > summary .bp-chat-tool-chevron { transform: rotate(90deg); }
.bp-chat-tool-detail > summary:hover { border-radius: 4px; background: var(--bm-bg-hover); }
.bp-chat-tool-title { flex: none; font-weight: 600; }
.bp-chat-tool-subtitle { min-width: 0; flex: 1; overflow: hidden; color: var(--bm-text-muted); font: 11.5px var(--bm-font-data); text-overflow: ellipsis; white-space: nowrap; }
.bp-chat-tool-detail time { flex: none; color: var(--bm-text-muted); font: 11px var(--bm-font-data); transition: opacity 180ms ease 60ms, transform 180ms ease 60ms; }
@starting-style { .bp-chat-tool-detail time { opacity: 0; transform: translateY(2px); } }
.bp-chat-tool-payload { padding: 0 6px 6px; }
.bp-chat-tool-payload p { margin: 5px 0 3px; color: var(--bm-text-muted); font-size: 10px; }
.bp-chat-tool-todos { margin: 0 0 6px; padding: 0; list-style: none; }
.bp-chat-tool-todos li { display: flex; align-items: flex-start; gap: 6px; padding: 2px 0; color: var(--bm-text-secondary); font-size: 11px; line-height: 1.5; }
.bp-chat-tool-todos li.is-done .bp-chat-tool-todo-text { color: var(--bm-text-muted); text-decoration: line-through; }
.bp-chat-tool-todos li.is-in_progress .bp-chat-tool-todo-text { color: var(--bm-text-primary); }
.bp-chat-tool-todo-mark { flex: none; width: 12px; color: var(--bm-accent-blue); font: 9px var(--bm-font-data); }
.bp-chat-tool-payload pre { max-height: 280px; margin: 0; padding: 8px; overflow: auto; border-radius: 5px; background: var(--bm-bg-hover); color: var(--bm-text-secondary); font: 10.5px/1.6 var(--bm-font-mono); overflow-wrap: anywhere; white-space: pre-wrap; }
.bp-chat-latest { position: absolute; bottom: 126px; left: 50%; z-index: 2; display: flex; align-items: center; gap: 5px; padding: 7px 12px; border: 1px solid var(--bm-border-default); border-radius: 18px; background: var(--bm-bg-card); color: var(--bm-text-primary); box-shadow: var(--bm-shadow-md); font-size: 10px; transform: translateX(-50%); }
.bp-chat-latest svg { width: 12px; height: 12px; }
.bp-chat-thread-empty { display: grid; place-content: center; justify-items: center; gap: 6px; min-height: 100%; color: var(--bm-text-muted); text-align: center; font-size: 12px; }
.bp-chat-thread-empty strong { color: var(--bm-text-primary); font-size: 15px; }
.bp-chat-menu { position: fixed; inset: auto; width: 184px; margin: 0; padding: 5px; border: 1px solid rgb(0 0 0 / .08); border-radius: 10px; background: rgb(250 250 252 / .97); color: var(--bm-text-primary); box-shadow: 0 12px 32px rgb(0 0 0 / .18), 0 1px 3px rgb(0 0 0 / .08); backdrop-filter: blur(20px) saturate(1.2); animation: bp-chat-menu-in 120ms cubic-bezier(.22, 1, .36, 1); }
.bp-chat-menu-count { margin: 2px 6px 4px; color: var(--bm-text-muted); font-size: 9px; }
.bp-chat-menu button { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 30px; padding: 4px 8px; border: 0; border-radius: 5px; background: transparent; color: var(--bm-text-primary); text-align: left; font-size: 12px; }
.bp-chat-menu button:hover:not(:disabled) { background: var(--bm-bg-hover); }
.bp-chat-menu button:disabled { opacity: .45; }
.bp-chat-menu button svg { width: 14px; height: 14px; flex: none; color: var(--bm-text-secondary); }
.bp-chat-menu button.is-danger { color: #b91c1c; }
.bp-chat-menu button.is-danger:hover:not(:disabled) { background: color-mix(in srgb, #ef4444 9%, transparent); }
.bp-chat-menu button.is-danger svg { color: #b91c1c; }
.bp-chat-thread-menu { min-width: 208px; }
.bp-chat-thread-menu .bp-overview-menu-item { justify-content: space-between; }
.bp-chat-thread-menu .bp-overview-menu-item.is-disabled { opacity: .42; pointer-events: none; }
.bp-chat-thread-menu-key { margin-left: auto; color: var(--bm-text-muted); font: 9px var(--bm-font-data); }
.bp-chat-selection-bubble { position: fixed; z-index: 70; display: flex; gap: 2px; padding: 4px; border: 1px solid color-mix(in srgb, var(--bm-text-primary) 9%, transparent); border-radius: 12px; background: color-mix(in srgb, var(--bm-bg-card) 96%, transparent); box-shadow: 0 10px 26px rgb(0 0 0 / .16), 0 2px 6px rgb(0 0 0 / .05); backdrop-filter: blur(18px) saturate(1.3); transform: translate(-50%, -100%); animation: bp-cmenu-in 120ms cubic-bezier(.22, 1, .36, 1); }
.bp-chat-selection-bubble button { display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 10px; border: 0; border-radius: 8px; background: transparent; color: var(--bm-text-primary); font: 500 12.5px var(--bm-font-ui); white-space: nowrap; }
.bp-chat-selection-bubble button:hover { background: var(--bm-bg-hover); }
.bp-chat-selection-bubble button svg { width: 14px; height: 14px; color: var(--bm-text-muted); }
@keyframes bp-cmenu-in { from { opacity: 0; transform: translate(-50%, calc(-100% + 4px)) scale(.98); } to { opacity: 1; transform: translate(-50%, -100%) scale(1); } }
.bp-chat-rename { width: min(420px, calc(100vw - 32px)); }
.bp-chat-rename label { display: grid; gap: 6px; color: var(--bm-text-secondary); font-size: 11px; }
.bp-chat button:focus-visible, .bp-chat summary:focus-visible { outline: 2px solid color-mix(in srgb, var(--bm-accent-blue) 65%, transparent); outline-offset: 2px; }
@keyframes bp-chat-menu-in { from { opacity: 0; scale: .97; translate: 0 -3px; } to { opacity: 1; scale: 1; translate: 0 0; } }
@media (prefers-reduced-motion: reduce) { .bp-chat-rail-head h2 { transition: color 180ms ease; } .bp-chat-rail-head h2:hover { transform: none; } .bp-chat-menu { animation: none; } .bp-chat-thread.is-switching { animation: none; } .bp-chat-list.is-switching { animation: none; } .bp-chat-msg { transition: none; } .bp-chat button:active:not(:disabled) { scale: none; } }
@media (hover: none) { .bp-chat-actions, .bp-chat-menu-trigger { opacity: 1; } }
@media (max-width: 1100px) { .bp-chat-jumps { display: none; } }
@media (max-width: 900px) { .bp-chat { --bp-chat-rail-width: 232px; } .bp-chat-transcript { padding-inline: 20px; } .bp-chat-user-card { max-width: 90%; } }
@media (prefers-reduced-motion: reduce) { .bp-chat-rail, .bp-chat-rail-toggle, .bp-rail-toggle-chevron, .bp-rail-toggle-label, .bp-chat-main { transition: none; } }

.bp-chat-toast { position: fixed; left: 50%; bottom: 26px; z-index: 1400; max-width: min(720px, 80vw); padding: 7px 14px; transform: translateX(-50%); border-radius: 6px; background: var(--bm-text-primary); color: #fff; font-size: 11.5px; line-height: 1.5; text-align: center; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; pointer-events: none; box-shadow: var(--bm-shadow-md); }
.bp-chat-error-card { display: flex; align-items: flex-start; gap: 10px; margin: 10px 0 14px; padding: 12px 14px; border: 1px solid color-mix(in srgb, #dc2626 22%, var(--bm-border-subtle)); border-radius: 12px; background: color-mix(in srgb, #dc2626 7%, var(--bm-bg-card)); }
.bp-chat-error-icon { display: grid; place-items: center; width: 26px; height: 26px; flex: none; border-radius: 7px; background: var(--bm-bg-card); color: #dc2626; }
.bp-chat-error-icon svg { width: 15px; height: 15px; }
.bp-chat-error-copy { flex: 1; min-width: 0; padding-top: 1px; }
.bp-chat-error-copy strong { display: block; color: var(--bm-text-primary); font-size: 13px; line-height: 1.5; }
.bp-chat-error-copy p { margin: 4px 0 0; color: var(--bm-text-secondary); font-size: 11.5px; line-height: 1.6; white-space: pre-wrap; overflow-wrap: anywhere; }
.bp-chat-error-copy .bp-chat-error-meta { color: var(--bm-text-muted); font: 10px/1.5 var(--bm-font-data); }
.bp-chat-error-dismiss { flex: none; width: 20px; height: 20px; padding: 0; border: 0; border-radius: 50%; background: transparent; color: var(--bm-text-muted); font-size: 15px; line-height: 1; cursor: pointer; }
.bp-chat-error-dismiss:hover { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.bp-chat-error-retry { flex: none; align-self: center; height: 28px; padding: 0 13px; border: 1px solid var(--bm-border-default); border-radius: 8px; background: var(--bm-bg-card); color: var(--bm-text-primary); font-size: 12px; }
.bp-chat-error-retry:hover { background: var(--bm-bg-hover); }
.bp-chat-error-retry:disabled { opacity: .55; cursor: default; }
.bp-image-viewer { position: fixed; inset: 0; z-index: 2000; display: flex; align-items: center; justify-content: center; padding: 28px; background: rgb(0 0 0 / .72); backdrop-filter: blur(3px); }
.bp-image-viewer img { max-width: min(92vw, 1600px); max-height: 88vh; object-fit: contain; border-radius: 8px; background: var(--bm-bg-card); box-shadow: 0 24px 80px rgb(0 0 0 / .45); cursor: zoom-out; }
.bp-image-viewer-close { position: absolute; top: 18px; right: 22px; display: grid; place-items: center; width: 34px; height: 34px; border: 0; border-radius: 50%; background: rgb(255 255 255 / .14); color: #fff; font-size: 22px; line-height: 1; }
.bp-image-viewer-close:hover { background: rgb(255 255 255 / .26); }
.bp-image-viewer-name { position: absolute; bottom: 18px; left: 50%; max-width: 80vw; overflow: hidden; transform: translateX(-50%); color: rgb(255 255 255 / .82); font-size: 11px; text-overflow: ellipsis; white-space: nowrap; }
.bp-image-menu { position: fixed; z-index: 2010; width: 178px; padding: 5px; border: 1px solid var(--bm-border-default); border-radius: 8px; background: var(--bm-bg-card); box-shadow: var(--bm-shadow-md); }
.bp-image-menu button { display: flex; align-items: center; justify-content: space-between; width: 100%; padding: 7px 9px; border: 0; border-radius: 5px; background: none; color: var(--bm-text-secondary); text-align: left; font-size: 12.5px; }
.bp-image-menu button:hover { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.bp-image-menu-key { color: var(--bm-text-muted); font: 10px var(--bm-font-data); }

/* ═══════════════════════════════════════════════════════════════
   bencho-ui · 方案 A 紧凑工作台（finance × expense tokens）
   ═══════════════════════════════════════════════════════════════ */
.bp-chat {
  --font-ui: 'Inter', -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'PingFang SC', 'Hiragino Sans GB', 'Helvetica Neue', Arial, sans-serif;
  --font-mono: 'SFMono-Regular', Menlo, Consolas, 'PT Mono', 'Liberation Mono', monospace;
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
  --signal: #2231dd;
  --ok-soft: #e9f5ee;
  --ember-soft: #fbeee8;
  --gold-soft: #f8f1e2;
  --info-soft: #eef1ff;
  --ease-settle: cubic-bezier(.22, 1, .36, 1);
  --ease-spring: cubic-bezier(.34, 1.56, .64, 1);
  --ease-dock: cubic-bezier(.24, 1.34, .38, 1);
  /* legacy bridge：子组件仍引用 --bm-*，在 AI 页作用域内统一映射到新 tokens */
  --bm-text-primary: var(--ink);
  --bm-text-secondary: var(--ink-3);
  --bm-text-tertiary: var(--ink-4);
  --bm-text-muted: var(--ink-5);
  --bm-bg-card: #ffffff;
  --bm-bg-page: #ffffff;
  --bm-bg-sidebar: var(--surface);
  --bm-bg-hover: var(--surface-2);
  --bm-bg-active: var(--surface-3);
  --bm-border-default: var(--edge);
  --bm-border-subtle: var(--line-soft);
  --bm-border-strong: var(--edge-strong);
  --bm-accent-blue: var(--ink-2);
  --bm-accent-blue-hover: var(--ink);
  --bm-accent-teal: var(--ok);
  --bm-accent-danger: var(--ember);
  --bm-accent-red: var(--ember);
  --bm-accent-orange: var(--ember);
  --bm-accent-yellow: var(--gold);
  --bm-font-ui: var(--font-ui);
  --bm-font-body: var(--font-ui);
  --bm-font-display: var(--font-ui);
  --bm-font-heading: var(--font-ui);
  --bm-font-reading: var(--font-ui);
  --bm-font-data: var(--font-mono);
  --bm-font-mono: var(--font-mono);
  --bm-shadow-sm: 0 1px 2px rgba(23, 24, 26, 0.02);
  --bm-shadow-md: 0 14px 36px -10px rgba(23, 24, 26, 0.18), 0 2px 6px rgba(23, 24, 26, 0.05);
  --bm-radius-md: 8px;
  --bp-chat-user-tint: var(--surface);
  --bp-chat-link: var(--ink-2);
  --bp-chat-rail-width: 264px;

  width: 100%;
  max-width: none;
  height: 100%;
  margin: 0 auto;
  border: 0;
  border-radius: 0;
  background: #ffffff;
  color: var(--ink);
  box-shadow: none;
  font-family: var(--font-ui);
  font-size: 13px;
  line-height: 1.4;
  -webkit-font-smoothing: antialiased;
}
.bp-chat button:focus-visible, .bp-chat summary:focus-visible { outline: 2px solid var(--signal); outline-offset: 2px; }

/* Rail */
.bp-chat-rail { width: var(--bp-chat-rail-width); border-right: 1px solid var(--edge); background: #fff; transition: width 180ms cubic-bezier(.2, .7, .3, 1), border-color 160ms ease; }
.bp-chat-rail-head { min-height: 50px; gap: 6px; padding: 16px 14px 2px; border-bottom: 0; }
.bp-chat-rail-title { gap: 7px; padding: 0 2px; }
.bp-chat-rail-head h2, .bp-chat-rail-title h2 { margin: 0; color: var(--ink); font: 500 15px/1.2 var(--font-ui); letter-spacing: -.015em; }
.bp-chat-rail-head h2:hover { transform: none; color: var(--ink); }
.bp-chat-rail-actions { gap: 3px; }
.bp-chat-rail-actions > button { width: 26px; height: 26px; }
.bp-chat-rail-icon, .bp-chat-refresh {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  flex: none;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 999px;
  background: transparent;
  color: var(--ink-4);
  transition: background .14s ease, border-color .14s ease, color .14s ease, transform .2s var(--ease-spring);
}
.bp-chat-rail-icon:hover, .bp-chat-refresh:hover:not(:disabled) { background: #fff; border-color: var(--edge); color: var(--ink); }
.bp-chat-rail-icon:active, .bp-chat-refresh:active:not(:disabled) { transform: scale(.94); }
.bp-chat-rail-icon svg, .bp-chat-refresh svg { width: 14px; height: 14px; }
.bp-chat-rail-actions > button::after { top: calc(100% + 6px); padding: 4px 8px; border-radius: 7px; background: var(--ink); color: #fff; font: 500 10px/1.4 var(--font-ui); box-shadow: 0 6px 18px rgba(23, 24, 26, .18); }

/* New conversation row */
.bp-chat-new-row { display: flex; gap: 6px; flex: none; padding: 0 12px 10px; }
.bp-chat-new-session {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 6px;
  flex: 1;
  height: 32px;
  min-width: 0;
  padding: 0 7px 0 11px;
  border: 1px solid var(--bm-primary);
  border-radius: 999px;
  background: var(--bm-primary);
  color: #fff;
  font-size: 12.5px;
  font-weight: 500;
  white-space: nowrap;
  box-shadow: 0 6px 16px color-mix(in srgb, var(--bm-primary) 22%, transparent);
  transition: background .15s ease, border-color .15s ease, color .15s ease, transform .2s var(--ease-spring);
}
.bp-chat-new-session:hover:not(:disabled) { background: var(--bm-primary-hover); border-color: var(--bm-primary-hover); color: #fff; }
.bp-chat-new-session:active:not(:disabled) { transform: scale(.97); }
.bp-chat-new-session:disabled { opacity: .5; }
.bp-chat-new-session svg { width: 14px; height: 14px; flex: none; color: currentColor; }
.bp-chat-new-kbd { margin-left: auto; padding: 0 6px; border-radius: 5px; background: rgba(23, 24, 26, .06); color: var(--ink-4); font: 10px/18px var(--font-mono); letter-spacing: 0; }
.bp-chat-new-row .bp-chat-search-toggle {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  flex: none;
  padding: 0;
  border: 1px solid var(--edge);
  border-radius: 999px;
  background: #fff;
  color: var(--ink-4);
  transition: background .14s ease, border-color .14s ease, color .14s ease, transform .2s var(--ease-spring);
}
.bp-chat-new-row .bp-chat-search-toggle:hover { background: var(--surface); border-color: var(--edge-strong); color: var(--ink); }
.bp-chat-new-row .bp-chat-search-toggle:active { transform: scale(.94); }
.bp-chat-new-row .bp-chat-search-toggle svg { width: 15px; height: 15px; }

/* Search row */
.bp-chat-head-search {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  height: 32px;
  padding: 0 6px 0 10px;
  border: 1px solid var(--edge-strong);
  border-radius: 999px;
  background: #fff;
  box-shadow: 0 0 0 3px rgba(34, 49, 221, .07);
  animation: bpSeekIn .26s var(--ease-settle) both;
}
@keyframes bpSeekIn { from { opacity: 0; transform: scaleX(.92); transform-origin: right center; } to { opacity: 1; transform: none; } }
.bp-chat-seek-lens { width: 14px; height: 14px; flex: none; color: var(--ink-4); }
.bp-chat-head-search input { flex: 1; min-width: 0; height: 100%; padding: 0; border: 0; outline: none; background: transparent; box-shadow: none; color: var(--ink); font-size: 12.5px; }
.bp-chat-head-search input:focus-visible { outline: none; }
.bp-chat-head-search input::placeholder { color: var(--ink-5); }
.bp-chat-head-search input::-webkit-search-cancel-button { display: none; }
.bp-chat-seek-kbd { flex: none; padding: 1px 5px; border: 1px solid var(--edge); border-radius: 5px; background: var(--surface); color: var(--ink-5); font: 10px/16px var(--font-mono); }
.bp-chat-search-close { display: grid; place-items: center; width: 22px; height: 22px; flex: none; padding: 0; border: 0; border-radius: 50%; background: transparent; color: var(--ink-5); font-size: 15px; line-height: 1; }
.bp-chat-search-close:hover { background: var(--surface); color: var(--ink); }

/* Segmented tabs */
.bp-chat-status-tabs { gap: 2px; margin: 0 12px 6px; padding: 2px; border-radius: 999px; background: var(--surface-2); }
.bp-chat-tabs-thumb { top: 2px; bottom: 2px; left: 2px; width: calc(50% - 3px); border-radius: 999px; background: #fff; box-shadow: 0 1px 2px rgba(23, 24, 26, .08); transition: transform .32s var(--ease-settle); }
.bp-chat-status-tabs button { height: 29px; padding: 0 6px; border-radius: 999px; color: var(--ink-4); font-size: 12px; font-weight: 500; transition: color .15s; }
.bp-chat-status-tabs button:hover { color: var(--ink); }
.bp-chat-status-tabs button.active { color: var(--ink); font-weight: 500; }

/* Session list */
.bp-chat-list { padding: 6px 12px 10px; }
.bp-chat-row { margin-bottom: 2px; border-radius: 11px; transition: background .14s ease; }
.bp-chat-row:hover { background: #fafafa; }
.bp-chat-row.active { background: var(--surface); color: var(--ink); box-shadow: inset 0 0 0 1px var(--line-soft); }
.bp-chat-row.active:hover { background: var(--surface); }
.bp-chat-row.selected:not(.active) { background: #fafafa; }
.bp-chat-list.has-multi-selection .bp-chat-row.selected { background: color-mix(in srgb, var(--ink) 8%, #fff); }
.bp-chat-card { gap: 8px; min-height: 40px; padding: 7px 7px 7px 10px; border-radius: 11px; color: var(--ink-3); }
.bp-chat-card strong, .bp-chat-row.active strong { min-width: 0; color: var(--ink-2); font-size: 13px; font-weight: 500; line-height: 1.45; }
.bp-chat-row.active strong { color: var(--ink); }
.bp-chat-pin { margin-right: 5px; padding: 1px 5px; border-radius: 5px; background: var(--surface-2); color: var(--ink-4); font-size: 9.5px; font-weight: 500; line-height: 15px; vertical-align: 1px; }
.bp-chat-card-meta { gap: 6px; color: var(--ink-5); font: 10.5px var(--font-mono); }
.bp-chat-run-ring { width: 11px; height: 11px; background: conic-gradient(from 90deg, rgba(23, 24, 26, .12) 0 58%, rgba(23, 24, 26, .6) 58% 100%); }
.bp-chat-failed { padding: 0 6px; border-radius: 999px; background: var(--ember-soft); color: var(--ember); font: 500 10px/16px var(--font-ui); }
.bp-chat-wait-dot { background: var(--gold); box-shadow: 0 0 0 2px rgba(138, 106, 37, .16); }
.bp-chat-menu-trigger { width: 24px; height: 24px; margin-right: 4px; border-radius: 8px; color: var(--ink-5); opacity: 0; transition: opacity .14s ease, background .14s ease, color .14s ease; }
.bp-chat-row:hover .bp-chat-menu-trigger, .bp-chat-row.active .bp-chat-menu-trigger, .bp-chat-menu-trigger:focus-visible { opacity: 1; }
.bp-chat-row.active .bp-chat-menu-trigger { color: var(--ink-4); }
.bp-chat-menu-trigger:hover, .bp-chat-row.active .bp-chat-menu-trigger:hover { background: var(--surface); color: var(--ink); }
.bp-chat-children-toggle { padding: 2px 9px 6px 24px; color: var(--ink-5); font-size: 12px; }
.bp-chat-children-toggle:hover { color: var(--ink); }
.bp-chat-children { border-left: 1px solid var(--edge); }
.bp-chat-card.is-sub strong { font-size: 12.5px; }
.bp-chat-empty-list { padding: 24px 10px; color: var(--ink-5); font-size: 12.5px; }
.bp-chat-rail-foot { flex: none; display: flex; align-items: center; justify-content: space-between; gap: 6px; margin: 0 12px; padding: 10px 2px 12px; border-top: 1px solid var(--line-soft); color: var(--ink-5); font-size: 10.5px; }
.bp-chat-rail-foot span { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; }
.bp-chat-rail-foot i { width: 6px; height: 6px; flex: none; border-radius: 50%; background: var(--ok); }
.bp-chat-rail-foot-time { font: 10px var(--font-mono); color: var(--ink-5); }

/* Rail toggle */
.bp-chat-rail-toggle { top: 38%; left: var(--bp-chat-rail-width); width: 20px; height: 34px; border: 1px solid var(--edge); background: #fff; color: var(--ink-3); box-shadow: 0 2px 7px rgba(23, 24, 26, .08); }
.bp-chat-rail-toggle:hover { width: 54px; border-color: var(--edge-strong); background: #fff; color: var(--ink); box-shadow: 0 4px 12px rgba(23, 24, 26, .12); }

/* Main + header */
.bp-chat-main { background: #fff; }
.bp-chat-head { min-height: 46px; gap: 8px; padding: 9px 28px 6px; border-bottom: 0; }
.bp-chat-head h2 { color: var(--ink); font: 500 15px/1.2 var(--font-ui); letter-spacing: -.015em; }
.bp-chat-head-title { gap: 4px; margin: -3px 0 -3px -6px; padding: 3px 6px; border: 1px solid transparent; border-radius: 8px; color: var(--ink); font: 500 15px/1.2 var(--font-ui); letter-spacing: -.015em; }
.bp-chat-head-title:hover, .bp-chat-head-title.active { background: var(--surface); border-color: transparent; color: var(--ink); }
.bp-chat-side-btn { gap: 4px; height: 28px; padding: 0 11px; border: 1px solid var(--edge); border-radius: 999px; background: #fff; color: var(--ink-3); font-size: 11px; font-weight: 500; transition: background .14s ease, border-color .14s ease, color .14s ease, transform .2s var(--ease-spring); }
.bp-chat-side-btn:hover { background: var(--surface); border-color: var(--edge-strong); color: var(--ink); }
.bp-chat-side-btn:active { transform: scale(.95); }
.bp-chat-side-btn.active, .bp-chat-side-btn.is-running { border-color: transparent; background: var(--surface-2); color: var(--ink); }
.bp-chat-side-btn svg { width: 12px; height: 12px; }
.bp-chat-notice.bp-error { margin: 8px 16px 0; padding: 7px 10px; border: 1px solid rgba(184, 67, 28, .18); border-radius: 10px; background: var(--ember-soft); color: var(--ember); font-size: 11px; }
.bp-chat-notice-close { color: var(--ember); }
.bp-kimi-auth-strip { margin: 9px 16px 0; padding: 7px 8px 7px 11px; border: 1px solid rgba(138, 106, 37, .24); border-radius: 11px; background: var(--gold-soft); color: var(--ink-2); font-size: 11px; }
.bp-kimi-auth-strip .bm-btn { height: 25px; padding: 0 10px; border: 0; border-radius: 999px; background: var(--bm-primary); color: #fff; font-size: 10.5px; font-weight: 500; }

/* Thread */
.bp-chat-thread { background: #fff; }
.bp-chat-transcript { display: flex; flex-direction: column; width: min(100%, 900px); max-width: 900px; margin: 0 auto; padding: 14px 28px 24px; }
.bp-chat-transcript > * { flex-shrink: 0; }
.bp-chat-transcript > .bp-chat-thread-empty { flex: 1 0 auto; min-height: 0; }
.bp-chat-load-earlier { padding: 4px 0 12px; }
.bp-chat-load-earlier button { height: 25px; padding: 0 10px; border: 1px solid var(--edge); border-radius: 999px; background: #fff; color: var(--ink-3); font-size: 10.5px; font-weight: 500; transition: background .14s, border-color .14s, color .14s; }
.bp-chat-load-earlier button:hover { background: var(--surface); border-color: var(--edge-strong); color: var(--ink); }
.bp-chat-msg { margin-bottom: 16px; }
.bp-chat-user { margin-top: 18px; }
.bp-chat-user.is-chip-only { margin-top: 10px; }
.bp-chat-user-pills { gap: 4px; max-width: min(80%, 620px); margin-bottom: 4px; }
.bp-chat-user-pill { gap: 5px; padding: 5px 10px; border: 1px solid var(--edge); border-radius: 999px; background: #fff; color: var(--ink-2); font-size: 10.5px; }
.bp-chat-user-pill svg { width: 12px; height: 12px; color: var(--ink-4); }
.bp-chat-user-pill.is-skill { color: var(--ink-2); }
.bp-chat-user-card { max-width: min(80%, 620px); border: 1px solid rgba(23, 24, 26, .04); border-radius: 15px; background: var(--surface); color: var(--ink); }
.bp-chat-user-content { padding: 9px 13px; }
.bp-chat-user-content.is-collapsed::after { background: linear-gradient(transparent, var(--surface) 85%); }
.bp-chat-user-text { font-size: 13px; line-height: 1.68; }
.bp-chat-expand-user { margin: -3px auto 7px; padding: 3px 9px; border: 1px solid var(--edge); border-radius: 999px; background: #fff; color: var(--ink-3); font-size: 10px; font-weight: 500; }
.bp-chat-attachments img { border-radius: 9px; background: #fff; }
.bp-chat-actions { gap: 4px; min-height: 20px; margin-top: 4px; color: var(--ink-5); font-size: 9.5px; }
.bp-chat-action-btn { width: 22px; height: 22px; border-radius: 999px; opacity: .85; }
.bp-chat-action-btn:hover { background: var(--surface); color: var(--ink); }
.bp-chat-action-btn svg { width: 12px; height: 12px; }
.bp-chat-steer-receipt { color: var(--ink-5); font-size: 10px; }
.bp-chat-steer-receipt.is-accepted { color: var(--ok); }

/* Assistant markdown */
.bp-chat-markdown { color: var(--ink); font-family: var(--font-ui); font-size: 13.5px; line-height: 1.78; }
.bp-chat-markdown :deep(p) { margin: 0 0 10px; }
.bp-chat-markdown :deep(h1), .bp-chat-markdown :deep(h2), .bp-chat-markdown :deep(h3), .bp-chat-markdown :deep(h4) { margin: 14px 0 6px; color: var(--ink); font-family: inherit; font-size: 14px; font-weight: 600; line-height: 1.4; letter-spacing: -.01em; }
.bp-chat-markdown :deep(ul), .bp-chat-markdown :deep(ol) { margin: 6px 0 10px; padding-left: 19px; }
.bp-chat-markdown :deep(li) { margin: 3px 0; padding-left: 1px; }
.bp-chat-markdown :deep(li)::marker { color: var(--ink-5); }
.bp-chat-markdown :deep(a) { color: var(--ink-2); text-decoration: underline; text-underline-offset: 3px; text-decoration-color: var(--edge-strong); }
.bp-chat-markdown :deep(a:hover) { color: var(--ink); text-decoration-color: var(--ink-3); }
.bp-chat-markdown :deep(a.bp-chat-file-link) { color: var(--ink-2); text-decoration: underline; text-underline-offset: 2px; text-decoration-thickness: 1px; text-decoration-color: var(--edge-strong); }
.bp-chat-markdown :deep(a.bp-chat-file-link:hover) { color: var(--ink); }
.bp-chat-markdown :deep(code) { padding: 1px 4px; border-radius: 5px; background: var(--surface); color: var(--ink-2); font: 11.5px var(--font-mono); }
.bp-chat-markdown :deep(blockquote) { margin: 9px 0; padding: 2px 0 2px 11px; border-left: 2px solid var(--edge-strong); color: var(--ink-3); }
.bp-chat-markdown :deep(table) { margin: 9px 0 12px; border-collapse: collapse; font-size: 11.5px; }
.bp-chat-markdown :deep(th), .bp-chat-markdown :deep(td) { padding: 6px 9px; border: 1px solid var(--edge); text-align: left; }
.bp-chat-markdown :deep(th) { background: var(--surface); color: var(--ink-4); font-size: 9.5px; font-weight: 500; white-space: nowrap; }
.bp-chat-markdown :deep(td) { padding: 5.5px 9px; font-size: 11px; }
.bp-chat-markdown :deep(hr) { margin: 16px 0; border-top: 1px solid var(--line-soft); }
.bp-chat-markdown :deep(.bp-chat-code) { margin: 10px 0 12px; border: 1px solid var(--edge); border-radius: 11px; background: var(--surface); box-shadow: none; }
.bp-chat-markdown :deep(.bp-chat-code-head) { padding: 6px 8px 6px 11px; border-bottom: 1px solid var(--line-soft); color: var(--ink-4); font: 10px var(--font-mono); }
.bp-chat-markdown :deep(.bp-chat-code-head button) { height: 22px; padding: 0 8px; border: 1px solid var(--edge); border-radius: 999px; background: #fff; color: var(--ink-3); font: 500 10px var(--font-ui); transition: background .14s, border-color .14s, color .14s; }
.bp-chat-markdown :deep(.bp-chat-code-head button:hover) { background: var(--surface-2); border-color: var(--edge-strong); color: var(--ink); }
.bp-chat-markdown :deep(.bp-chat-code pre) { padding: 10px 12px; color: var(--ink-2); font: 11px/1.65 var(--font-mono); }
.bp-chat-markdown :deep(.bp-chat-code .hljs-keyword), .bp-chat-markdown :deep(.bp-chat-code .hljs-selector-tag), .bp-chat-markdown :deep(.bp-chat-code .hljs-literal) { color: var(--gold); }
.bp-chat-markdown :deep(.bp-chat-code .hljs-string), .bp-chat-markdown :deep(.bp-chat-code .hljs-attr) { color: var(--ok); }
.bp-chat-markdown :deep(.bp-chat-code .hljs-number), .bp-chat-markdown :deep(.bp-chat-code .hljs-title), .bp-chat-markdown :deep(.bp-chat-code .hljs-built_in) { color: var(--info); }
.bp-chat-markdown :deep(.bp-chat-code .hljs-comment) { color: var(--ink-5); }

/* Disclosure pills: reasoning / commentary / activity / skill */
.bp-chat-msg.bp-chat-reasoning, .bp-chat-commentary { margin-bottom: 6px; }
.bp-chat-reasoning > summary,
.bp-chat-commentary > summary,
.bp-chat-activity > summary {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  width: auto;
  max-width: 100%;
  height: 25px;
  padding: 0 9px;
  border-radius: 999px;
  background: var(--surface);
  color: var(--ink-3);
  font-size: 10.5px;
  font-weight: 500;
  line-height: 1;
  cursor: pointer;
  list-style: none;
  user-select: none;
  transition: background .14s ease, color .14s ease;
}
.bp-chat-reasoning > summary:hover,
.bp-chat-commentary > summary:hover,
.bp-chat-activity > summary:hover { background: var(--surface-2); color: var(--ink); }
.bp-chat-activity { margin: 1px 0 6px; }
.bp-chat-activity > summary { align-items: center; padding: 0 9px; }
.bp-chat-activity-copy { flex-direction: row; align-items: center; flex: 0 1 auto; min-width: 0; gap: 0; }
.bp-chat-activity-main { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bp-chat-row-icon { width: 13px; height: 13px; color: var(--ink-4); }
.bp-chat-row-icon svg { width: 12px; height: 12px; }
.bp-chat-row-time { margin-left: 1px; color: var(--ink-5); font: 9.5px var(--font-mono); }
.bp-chat-row-chevron, .bp-chat-activity-chevron { width: 10px; height: 10px; flex: none; margin-left: 1px; color: var(--ink-4); opacity: .8; transition: transform .18s var(--ease-settle); }
.bp-chat-reasoning-content, .bp-chat-commentary-body { margin: 7px 0 2px; padding: 9px 11px; border: 1px solid var(--edge); border-radius: 11px; background: #fff; color: var(--ink-3); font-size: 11.5px; line-height: 1.65; }
.bp-chat-activity-body { margin: 6px 0 2px; padding: 4px 6px; border: 1px solid var(--edge); border-radius: 11px; background: #fff; }
.bp-chat-tool-detail + .bp-chat-tool-detail { border-top: 1px solid var(--line-soft); }
.bp-chat-tool-detail > summary { gap: 6px; padding: 5px 5px; border-radius: 8px; color: var(--ink-3); font-size: 11px; }
.bp-chat-tool-detail > summary:hover { background: var(--surface); }
.bp-chat-tool-icon { width: 14px; height: 14px; color: var(--ink-4); }
.bp-chat-tool-icon svg { width: 12px; height: 12px; }
.bp-chat-tool-title { color: var(--ink-2); font-weight: 500; }
.bp-chat-tool-subtitle { color: var(--ink-5); font: 10px var(--font-mono); }
.bp-chat-tool-state { font-size: 10px; }
.bp-chat-tool-detail time { font: 9.5px var(--font-mono); color: var(--ink-5); }
.bp-chat-tool-payload { padding: 0 5px 6px; }
.bp-chat-tool-payload p { margin: 5px 0 3px; color: var(--ink-5); font-size: 9.5px; }
.bp-chat-tool-todos li { color: var(--ink-3); font-size: 10.5px; }
.bp-chat-tool-payload pre { border-radius: 8px; background: var(--surface); color: var(--ink-3); font: 10.5px/1.6 var(--font-mono); }
.bp-chat-msg.bp-chat-skill { display: inline-flex; align-items: center; gap: 5px; height: 25px; margin-bottom: 6px; padding: 0 9px; border-radius: 999px; background: var(--surface); color: var(--ink-4); font-size: 10.5px; }
.bp-chat-msg.bp-chat-skill + .bp-chat-msg:not(.bp-chat-skill) { margin-top: 12px; }
.bp-chat-skill svg { width: 12px; height: 12px; color: var(--ink-4); }
.bp-chat-skill strong { color: var(--ink-3); font-weight: 500; }
.bp-chat-skill time { font: 9.5px var(--font-mono); color: var(--ink-5); }

/* File changes card */
.bp-chat-filechanges { margin: 8px 0 10px; border: 1px solid var(--edge); border-radius: 13px; background: #fff; }
.bp-chat-filechanges-head { gap: 7px; padding: 8px 11px; color: var(--ink-2); font-size: 11px; font-weight: 500; }
.bp-chat-filechanges-head svg { width: 13px; height: 13px; color: var(--ink-4); }
.bp-chat-filechanges-total { font: 10px var(--font-mono); font-variant-numeric: tabular-nums; }
.bp-chat-filechanges-total b, .bp-chat-filechange-stat b { color: var(--ok); font-weight: 600; }
.bp-chat-filechanges-total i, .bp-chat-filechange-stat i { color: var(--ember); font-style: normal; }
.bp-chat-filechange { gap: 7px; padding: 6px 11px; }
.bp-chat-filechange:hover { background: #fafafa; }
.bp-chat-filechange-name { color: var(--ink); font-size: 11px; font-weight: 500; }
.bp-chat-filechange-dir { color: var(--ink-5); font: 9.5px var(--font-mono); }
.bp-chat-filechange-stat { font: 10px var(--font-mono); font-variant-numeric: tabular-nums; }

/* Compaction / errors */
.bp-chat-compaction { margin: 8px 0; border: 1px solid var(--edge); border-radius: 11px; background: var(--surface); }
.bp-chat-compaction > summary { padding: 9px 11px; }
.bp-chat-compaction-title { color: var(--ink-3); font-size: 11.5px; }
.bp-chat-compaction-meta { color: var(--ink-5); font: 9.5px var(--font-mono); }
.bp-chat-compaction-body { color: var(--ink-3); font-size: 11.5px; line-height: 1.65; }
.bp-chat-error-card { display: flex; align-items: flex-start; gap: 9px; margin: 10px 0 14px; padding: 10px 12px; border: 1px solid rgba(184, 67, 28, .2); border-radius: 13px; background: var(--ember-soft); }
.bp-chat-error-card > svg { width: 16px; height: 16px; flex: none; margin-top: 1px; color: var(--ember); }
.bp-chat-error-icon { display: grid; place-items: center; width: 24px; height: 24px; flex: none; border-radius: 8px; background: #fff; color: var(--ember); }
.bp-chat-error-copy { flex: 1; min-width: 0; padding-top: 1px; }
.bp-chat-error-copy strong { display: block; color: var(--ink); font-size: 12px; font-weight: 500; line-height: 1.5; }
.bp-chat-error-copy p { margin: 3px 0 0; color: var(--ink-3); font: 10.5px/1.55 var(--font-mono); white-space: pre-wrap; overflow-wrap: anywhere; }
.bp-chat-error-copy .bp-chat-error-meta { color: var(--ink-5); }
.bp-chat-error-retry { flex: none; align-self: center; height: 25px; padding: 0 10px; border: 1px solid var(--edge); border-radius: 999px; background: #fff; color: var(--ink-2); font-size: 10.5px; font-weight: 500; transition: background .14s, border-color .14s, color .14s, transform .2s var(--ease-spring); }
.bp-chat-error-retry:hover:not(:disabled) { background: var(--surface); border-color: var(--edge-strong); color: var(--ink); }
.bp-chat-error-retry:active:not(:disabled) { transform: scale(.95); }
.bp-chat-error-dismiss { width: 20px; height: 20px; color: var(--ink-4); }
.bp-chat-error-dismiss:hover { background: rgba(23, 24, 26, .05); color: var(--ink); }

/* Footer copy row */
.bp-chat-copy-all { gap: 4px; margin: 6px 0 2px; }
.bp-chat-copy-all-btn { width: 25px; height: 25px; border: 1px solid var(--edge); border-radius: 999px; background: #fff; color: var(--ink-4); opacity: 1; transition: background .14s, border-color .14s, color .14s, transform .2s var(--ease-spring); }
.bp-chat-copy-all-btn:hover:not(:disabled) { background: var(--surface); border-color: var(--edge-strong); color: var(--ink); }
.bp-chat-copy-all-btn:active:not(:disabled) { transform: scale(.94); }
.bp-chat-copy-all-btn.is-copied { border-color: transparent; background: var(--ok-soft); color: var(--ok); }
.bp-chat-copy-all-btn svg { width: 12px; height: 12px; }
.bp-chat-end-time { color: var(--ink-5); font: 9.5px var(--font-mono); }

/* Working row / latest pill / empty */
.bp-kimi-working-row { padding: 2px 0 4px; }
.bp-kimi-working-row.is-static { display: none; }
.bp-chat-jumps { left: 6px; gap: 4px; padding-right: 12px; }
.bp-chat-jumps::before { content: ''; position: absolute; inset: -14px -16px -14px -10px; }
.bp-chat-jump { position: relative; width: 12px; height: 3px; border-radius: 2px; background: rgba(23, 24, 26, .22); transition: width .2s cubic-bezier(.22, 1, .36, 1), background .18s ease; }
.bp-chat-jumps:not(:hover):not(:focus-within) .bp-chat-jump { width: 7px; background: rgba(23, 24, 26, .16); }
.bp-chat-jumps:not(:hover):not(:focus-within) .bp-chat-jump.active { width: 7px; background: rgba(23, 24, 26, .55); }
.bp-chat-jump::after { content: ''; position: absolute; left: -8px; right: -8px; top: -3.5px; bottom: -3.5px; }
.bp-chat-jump:hover, .bp-chat-jump.active, .bp-chat-jump.is-focus { width: 20px; background: var(--ink); }
.bp-chat-jump span { display: none; }
.bp-chat-jump-panel { position: absolute; left: 26px; top: 50%; z-index: 6; display: flex; flex-direction: column; gap: 1px; width: min(300px, calc(100vw - 80px)); max-height: min(320px, 46vh); padding: 8px; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: none !important; -ms-overflow-style: none; border: 1px solid var(--edge); border-radius: 16px; background: #fff; box-shadow: 0 14px 36px -10px rgba(23, 24, 26, .18), 0 2px 6px rgba(23, 24, 26, .05); transform: translateY(-50%); animation: bp-chat-menu-in .16s var(--ease-settle); }
.bp-chat-jump-panel::-webkit-scrollbar { display: none !important; width: 0 !important; height: 0 !important; }
.bp-chat-jump-item { flex: none; max-width: 100%; padding: 8px 12px; border: 0; border-radius: 9px; background: transparent; color: #6f737a; font-family: var(--font-ui); font-size: 12.5px; line-height: 1.35; text-align: left; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; cursor: pointer; transition: background .12s ease, color .12s ease; }
.bp-chat-jump-item:hover, .bp-chat-jump-item.is-preview { background: rgba(23, 24, 26, .045); color: var(--ink); }
.bp-chat-jump-item.is-active { background: var(--surface-2, #f2f2f0); color: #2f7cf6; font-weight: 500; }
.bp-chat-attachment { position: relative; display: block; min-width: 0; }
.bp-chat-attachment-index { position: absolute; right: 7px; bottom: 7px; display: grid; place-items: center; min-width: 22px; height: 22px; padding: 0 6px; border-radius: 999px; background: rgba(23, 24, 26, .72); color: #fff; font: 600 11.5px/1 var(--font-mono); font-style: normal; letter-spacing: 0; pointer-events: none; box-shadow: 0 2px 6px rgba(23, 24, 26, .25); }
.bp-chat-latest { bottom: 126px; display: flex; align-items: center; gap: 5px; height: 30px; padding: 0 12px; border: 1px solid var(--edge); border-radius: 999px; background: #fff; color: var(--ink-2); box-shadow: 0 8px 22px -10px rgba(23, 24, 26, .25), 0 1px 2px rgba(23, 24, 26, .03); font-size: 10.5px; font-weight: 500; transform: translateX(-50%); transition: background .14s, border-color .14s, color .14s, transform .2s var(--ease-spring); }
.bp-chat-latest:hover { background: var(--surface); border-color: var(--edge-strong); color: var(--ink); }
.bp-chat-latest:active { transform: translateX(-50%) scale(.95); }
.bp-chat-latest svg { width: 12px; height: 12px; }
.bp-chat-thread-empty { display: grid; place-content: center; justify-items: center; gap: 8px; min-height: 100%; padding: 40px 24px; color: var(--ink-4); text-align: center; font-size: 11.5px; line-height: 1.65; }
.bp-chat-thread-empty::before { content: '✦'; display: grid; place-items: center; width: 38px; height: 38px; margin-bottom: 3px; border: 1px solid var(--edge); border-radius: 13px; background: var(--surface); color: var(--ink-2); font-size: 16px; line-height: 1; }
.bp-chat-thread-empty strong { color: var(--ink); font-size: 15px; font-weight: 500; letter-spacing: -.02em; }

/* Menus / popovers */
.bp-chat-quick-switch { width: min(264px, calc(100vw - 16px)); padding: 5px; border: 1px solid var(--edge); border-radius: 12px; background: #fff; color: var(--ink); box-shadow: 0 14px 36px -10px rgba(23, 24, 26, .18), 0 2px 6px rgba(23, 24, 26, .05); animation: bp-chat-menu-in .2s var(--ease-settle); }
.bp-chat-quick-item { height: 30px; min-height: 30px; padding: 0 8px; border-radius: 8px; color: var(--ink-2); font-size: 11.5px; }
.bp-chat-quick-item:hover, .bp-chat .bp-chat-quick-item:focus-visible { background: var(--surface); color: var(--ink); }
.bp-chat-quick-title { font-weight: 500; }
.bp-chat-quick-time { color: var(--ink-5); font: 9.5px var(--font-mono); }
.bp-chat-quick-empty { padding: 10px 8px; color: var(--ink-5); font-size: 11px; }
.bp-chat-menu { width: 184px; padding: 5px; border: 1px solid var(--edge); border-radius: 12px; background: #fff; color: var(--ink); box-shadow: 0 14px 36px -10px rgba(23, 24, 26, .18), 0 2px 6px rgba(23, 24, 26, .05); backdrop-filter: none; font-family: var(--font-ui); animation: bp-chat-menu-in .2s var(--ease-settle); }
.bp-chat-menu-count { margin: 3px 7px 4px; color: var(--ink-5); font-size: 9.5px; }
.bp-chat-menu button { gap: 8px; min-height: 30px; padding: 4px 8px; border-radius: 8px; color: var(--ink-2); font-size: 11.5px; transition: background .12s, color .12s; }
.bp-chat-menu button:hover:not(:disabled) { background: var(--surface); color: var(--ink); }
.bp-chat-menu button svg { width: 14px; height: 14px; color: var(--ink-4); }
.bp-chat-menu button.is-danger { color: var(--ember); }
.bp-chat-menu button.is-danger:hover:not(:disabled) { background: var(--ember-soft); }
.bp-chat-menu button.is-danger svg { color: var(--ember); }
.bp-chat-thread-menu { min-width: 208px; padding: 5px !important; border: 1px solid var(--edge) !important; border-radius: 12px !important; background: #fff !important; box-shadow: 0 14px 36px -10px rgba(23, 24, 26, .18), 0 2px 6px rgba(23, 24, 26, .05) !important; backdrop-filter: none !important; font-family: var(--font-ui); animation: bp-chat-menu-in .2s var(--ease-settle) !important; }
.bp-chat-thread-menu .bp-overview-menu-item { min-height: 30px; padding: 5px 8px !important; border-radius: 8px !important; color: var(--ink-2) !important; font-size: 11.5px !important; }
.bp-chat-thread-menu .bp-overview-menu-item:hover { background: var(--surface) !important; color: var(--ink) !important; }
.bp-chat-thread-menu .bp-overview-menu-item.is-disabled { opacity: .42; pointer-events: none; }
.bp-chat-thread-menu .bp-overview-menu-divider { margin: 4px 6px; background: var(--line-soft); }
.bp-chat-thread-menu-key { margin-left: auto; color: var(--ink-5); font: 9px var(--font-mono); }
.bp-chat-selection-bubble { gap: 2px; padding: 4px; border: 1px solid var(--edge); border-radius: 999px; background: rgba(255, 255, 255, .96); box-shadow: 0 10px 28px -10px rgba(23, 24, 26, .25), 0 2px 6px rgba(23, 24, 26, .05); backdrop-filter: blur(16px) saturate(1.2); }
.bp-chat-selection-bubble button { gap: 5px; height: 26px; padding: 0 10px; border-radius: 999px; color: var(--ink-2); font: 500 11px var(--font-ui); transition: background .14s, color .14s; }
.bp-chat-selection-bubble button:hover { background: var(--surface); color: var(--ink); }
.bp-chat-selection-bubble button svg { width: 12px; height: 12px; color: var(--ink-4); }
@keyframes bp-chat-menu-in { from { opacity: 0; scale: .97; translate: 0 -3px; } to { opacity: 1; scale: 1; translate: 0 0; } }
@keyframes bp-toast-in { from { opacity: 0; transform: translate(-50%, 12px) scale(.9); } to { opacity: 1; transform: translate(-50%, 0) scale(1); } }
.bp-chat-toast { position: fixed; left: 50%; bottom: 126px; z-index: 1400; display: flex; align-items: center; justify-content: center; height: 30px; max-width: min(720px, 80vw); padding: 0 14px; transform: translateX(-50%); border-radius: 999px; background: var(--ink); color: #fff; font-size: 11.5px; font-weight: 500; line-height: 1; text-align: center; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; pointer-events: none; box-shadow: 0 8px 22px -8px rgba(23, 24, 26, .4); animation: bp-toast-in .34s var(--ease-spring) both; }

/* Rename / fork / delete dialogs */
.bp-dialog.bp-chat-rename { width: min(92vw, 444px); max-width: 444px; padding: 0; overflow: hidden; border: 1px solid var(--edge); border-radius: 20px; background: #fff; box-shadow: 0 24px 64px -12px rgba(23, 24, 26, .28), 0 4px 14px rgba(23, 24, 26, .06); }
.bp-chat-rename::backdrop { background: rgba(23, 24, 26, .3); backdrop-filter: blur(3px); -webkit-backdrop-filter: blur(3px); }
.bp-chat-rename .bm-modal-header { padding: 20px 22px 8px; border-bottom: 0; }
.bp-chat-rename .bm-modal-header h2 { color: var(--ink); font: 500 15px/1.3 var(--font-ui); letter-spacing: -.015em; }
.bp-chat-rename .bm-modal-body { padding: 0 22px 18px; }
.bp-chat-rename .bm-modal-body label { display: block; color: var(--ink-3); font: 500 11px var(--font-ui); }
.bp-chat-rename .bm-form-control { width: 100%; height: 38px; margin-top: 7px; padding: 0 12px; border: 1px solid var(--edge-strong); border-radius: 10px; background: #fff; color: var(--ink); font: 400 13px/1.3 var(--font-ui); box-shadow: none; transition: border-color .14s ease, box-shadow .14s ease; }
.bp-chat-rename .bm-form-control:focus { outline: none; border-color: rgba(23, 24, 26, .32); box-shadow: 0 0 0 3px rgba(23, 24, 26, .05); }
.bp-chat-rename .bm-modal-footer { gap: 6px; padding: 0 22px 20px; border-top: 0; }
.bp-chat-rename .bm-btn { min-height: 32px; padding: 0 14px; border: 0; border-radius: 999px; font: 500 11.5px var(--font-ui); white-space: nowrap; transition: background .14s ease, transform .2s var(--ease-spring); }
.bp-chat-rename .bm-btn:active:not(:disabled) { transform: scale(.95); }
.bp-chat-rename .bm-btn-ghost { background: transparent; color: var(--ink-3); }
.bp-chat-rename .bm-btn-ghost:hover:not(:disabled) { background: var(--surface); color: var(--ink); }
.bp-chat-rename .bm-btn-primary { background: var(--bm-primary); color: #fff; }
.bp-chat-rename .bm-btn-primary:hover:not(:disabled) { background: var(--bm-primary-hover); }
.bp-chat-rename .bm-btn-danger { background: var(--ember); color: #fff; }
.bp-chat-rename .bm-btn-danger:hover:not(:disabled) { background: #a23a17; }
.bp-chat-rename .bm-btn:disabled { opacity: .5; }
.bp-chat-rename .bp-chat-fork-hint { margin: 10px 0 0; color: var(--ink-5); font: 400 11px/1.55 var(--font-ui); }
.bp-chat-rename label { color: var(--ink-3); font-size: 11px; }

/* Teleported image overlays */
.bp-image-viewer { background: rgba(15, 15, 15, .72); backdrop-filter: blur(4px); }
.bp-image-menu { width: 178px; padding: 5px; border: 1px solid rgba(23, 24, 26, .08); border-radius: 12px; background: #fff; box-shadow: 0 14px 36px -10px rgba(23, 24, 26, .2), 0 2px 6px rgba(23, 24, 26, .05); font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif; }
.bp-image-menu button { padding: 6px 8px; border-radius: 8px; color: #3c3b37; font-size: 11.5px; }
.bp-image-menu button:hover { background: #f7f7f6; color: #17181a; }
.bp-image-menu-key { color: #85847e; font: 9.5px 'SFMono-Regular', Menlo, monospace; }

/* Child components inside .bp-chat */
.bp-chat :deep(.bp-kimi-interactions) { width: min(calc(100% - 56px), 880px); margin: 0 auto 10px; gap: 7px; }
.bp-chat :deep(.bp-kimi-interaction) { gap: 7px; padding: 10px 12px; border: 1px solid var(--edge); border-radius: 13px; background: #fff; box-shadow: 0 1px 2px rgba(23, 24, 26, .02); }
.bp-chat :deep(.bp-kimi-interaction.is-approval) { border-color: rgba(138, 106, 37, .3); }
.bp-chat :deep(.bp-kimi-interaction.is-question) { border-color: var(--edge); }
.bp-chat :deep(.bp-kimi-interaction header) { font-size: 11.5px; align-items: center; }
.bp-chat :deep(.bp-kimi-interaction-kind) { padding: 2px 7px; border-radius: 999px; background: var(--surface-2); color: var(--ink-4); font-size: 9.5px; font-weight: 500; }
.bp-chat :deep(.bp-kimi-interaction header strong) { color: var(--ink); font-weight: 500; }
.bp-chat :deep(.bp-kimi-interaction-action) { color: var(--ink-5); font: 9.5px var(--font-mono); }
.bp-chat :deep(.bp-kimi-interaction-input) { border-radius: 9px; background: var(--surface); color: var(--ink-3); font: 10.5px/1.55 var(--font-mono); }
.bp-chat :deep(.bp-kimi-interaction .bm-form-control) { height: 32px; padding: 0 10px; border: 1px solid var(--edge); border-radius: 10px; background: #fff; color: var(--ink); font-size: 11.5px; }
.bp-chat :deep(.bp-kimi-interaction .bm-form-control:focus) { outline: none; border-color: rgba(23, 24, 26, .28); box-shadow: 0 0 0 3px rgba(23, 24, 26, .045); }
.bp-chat :deep(.bp-kimi-interaction .bm-btn) { min-height: 27px; padding: 0 11px; border: 1px solid var(--edge); border-radius: 999px; background: #fff; color: var(--ink-2); font-size: 11px; font-weight: 500; box-shadow: none; transition: background .14s, border-color .14s, color .14s, transform .2s var(--ease-spring); }
.bp-chat :deep(.bp-kimi-interaction .bm-btn:active:not(:disabled)) { transform: scale(.95); }
.bp-chat :deep(.bp-kimi-interaction .bm-btn-ghost) { border-color: transparent; background: transparent; color: var(--ink-3); }
.bp-chat :deep(.bp-kimi-interaction .bm-btn-ghost:hover:not(:disabled)) { background: var(--surface); color: var(--ink); }
.bp-chat :deep(.bp-kimi-interaction .bm-btn-primary) { border-color: var(--bm-primary); background: var(--bm-primary); color: #fff; }
.bp-chat :deep(.bp-kimi-interaction .bm-btn-primary:hover:not(:disabled)) { background: var(--bm-primary-hover); }
.bp-chat :deep(.bp-kimi-question-title) { color: var(--ink); font-size: 11.5px; }
.bp-chat :deep(.bp-kimi-question-body) { color: var(--ink-5); font-size: 10px; }
.bp-chat :deep(.bp-kimi-option) { padding: 6px 8px; border: 1px solid var(--edge); border-radius: 10px; color: var(--ink-2); font-size: 11px; }
.bp-chat :deep(.bp-kimi-option:hover) { background: var(--surface); }
.bp-chat :deep(.bp-kimi-option.active) { border-color: rgba(23, 24, 26, .26); background: var(--surface); color: var(--ink); }

/* Side chat skin：与主对话卡片一致（白卡 + 15px 圆角 + 同套字号/气泡/胶囊输入框） */
.bp-chat :deep(.bp-kimi-side) { border: 1px solid var(--edge); border-radius: 15px; background: #fff; box-shadow: 0 1px 2px rgba(23, 24, 26, .02); }
.bp-chat :deep(.bp-kimi-side-head) { padding: 14px 14px 8px 16px; border-bottom: 0; }
.bp-chat :deep(.bp-kimi-side-head strong) { color: var(--ink); font: 500 15px/1.2 var(--font-ui); letter-spacing: -.015em; }
.bp-chat :deep(.bp-kimi-side-head > div > span) { color: var(--ink-5); font-size: 11px; }
.bp-chat :deep(.bp-kimi-side-head .bp-kimi-side-run) { background: var(--ok-soft); color: var(--ok); font-weight: 500; }
.bp-chat :deep(.bp-kimi-side-new), .bp-chat :deep(.bp-kimi-side-close) { width: 26px; height: 26px; border: 1px solid transparent; border-radius: 999px; color: var(--ink-4); }
.bp-chat :deep(.bp-kimi-side-new:hover), .bp-chat :deep(.bp-kimi-side-close:hover) { background: var(--surface); border-color: var(--edge); color: var(--ink); }
.bp-chat :deep(.bp-kimi-side-modelbar) { padding: 2px 14px 10px 16px; border-bottom: 0; }
.bp-chat :deep(.bp-side-pill) { height: 26px; background: var(--surface-2); color: var(--ink-3); }
.bp-chat :deep(.bp-side-pill:hover) { background: var(--surface-3); }
.bp-chat :deep(.bp-side-pill select) { height: 26px; padding: 0 4px 0 0; border: 0; border-radius: 0; background: transparent; color: var(--ink-2); font-size: 11.5px; font-weight: 500; }
.bp-chat :deep(.bp-kimi-side-thread) { padding: 6px 16px 4px; }
.bp-chat :deep(.bp-kimi-side-msg.is-user p) { max-width: 88%; padding: 9px 13px; border: 0; border-radius: 20px; corner-shape: superellipse(1.35); background: var(--bp-side-user-tint, var(--surface)); color: var(--ink); font-size: 14px; line-height: 1.68; }
.bp-chat :deep(.bp-kimi-side-msg.is-assistant .bp-kimi-side-markdown) { color: var(--ink); font-family: var(--font-ui); font-size: 14px; line-height: 1.74; }
.bp-chat :deep(.bp-kimi-side-msg.is-assistant .bp-kimi-side-markdown code) { border-radius: 5px; background: var(--surface-2); font: 12px var(--font-mono); }
.bp-chat :deep(.bp-kimi-side-msg.is-assistant .bp-kimi-side-markdown a) { color: var(--ink-2); }
.bp-chat :deep(.bp-side-row > summary), .bp-chat :deep(.bp-side-compaction > summary) { display: flex; align-items: center; gap: 6px; height: auto; padding: 2px 1px; border: 0; border-radius: 0; background: transparent; color: var(--ink-3); font-size: 13px; }
.bp-chat :deep(.bp-side-row > summary:hover) { background: transparent; color: var(--ink-2); }
.bp-chat :deep(.bp-side-row-body) { margin: 5px 0 5px 4px; padding: 2px 0 2px 12px; border: 0; border-left: 1px solid var(--edge); border-radius: 0; background: transparent; color: var(--ink-3); font-size: 12.5px; }
.bp-chat :deep(.bp-side-filechanges) { border: 1px solid var(--edge); border-radius: 10px; background: #fff; }
.bp-chat :deep(.bp-side-copy-all-btn) { width: 30px; height: 30px; border: 0; border-radius: 8px; background: transparent; color: var(--ink-5); opacity: .78; }
.bp-chat :deep(.bp-side-copy-all-btn:hover) { background: var(--surface); border: 0; color: var(--ink); opacity: 1; }
.bp-chat :deep(.bp-kimi-side-composer) { margin: 0 12px 12px; padding: 8px 10px 5px; border: 1px solid var(--edge); border-radius: 26px; corner-shape: superellipse(1.5); background: #fff; box-shadow: 0 5px 16px -4px rgba(23, 24, 26, .07); }
.bp-chat :deep(.bp-kimi-side-composer:focus-within) { border-color: rgba(23, 24, 26, .22); box-shadow: 0 8px 22px -8px rgba(23, 24, 26, .14); }
.bp-chat :deep(.bp-kimi-side-composer textarea) { padding: 6px 6px 4px; color: var(--ink); font: 14px/1.5 var(--font-ui); }
.bp-chat :deep(.bp-kimi-side-composer textarea::placeholder) { color: var(--ink-5); }
.bp-chat :deep(.bp-side-round) { width: 32px; height: 32px; background: var(--surface-2); color: var(--ink-5); }
.bp-chat :deep(.bp-side-round.is-send:not(:disabled)) { background: var(--bm-primary); color: #fff; }
.bp-chat :deep(.bp-side-round.is-send:not(:disabled):hover) { background: var(--bm-primary-hover); }
.bp-chat :deep(.bp-side-round.is-stop) { background: var(--ember-soft); color: var(--ember); }
.bp-chat :deep(.bp-side-round.is-stop:hover) { background: #f6e3da; }
.bp-chat :deep(.bp-side-voice-btn) { width: 30px; height: 30px; color: var(--ink-4); }
.bp-chat :deep(.bp-kimi-side-latest) { border: 1px solid var(--edge); border-radius: 999px; background: #fff; color: var(--ink-2); box-shadow: 0 8px 22px -10px rgba(23, 24, 26, .25); font-size: 11px; font-weight: 500; }
.bp-chat :deep(.bp-kimi-side-latest:hover) { background: var(--surface); color: var(--ink); }
.bp-chat :deep(.bp-side-menu) { padding: 5px; border: 1px solid var(--edge); border-radius: 12px; background: #fff; box-shadow: 0 14px 36px -10px rgba(23, 24, 26, .18), 0 2px 6px rgba(23, 24, 26, .05); }
.bp-chat :deep(.bp-side-menu button) { padding: 6px 8px; border-radius: 8px; color: var(--ink-2); font-size: 12px; }
.bp-chat :deep(.bp-side-menu button:hover) { background: var(--surface); color: var(--ink); }
.bp-chat :deep(.bp-side-bubble) { gap: 2px; padding: 4px; border: 1px solid var(--edge); border-radius: 999px; background: rgba(255, 255, 255, .96); box-shadow: 0 10px 28px -10px rgba(23, 24, 26, .25); backdrop-filter: blur(16px); }
.bp-chat :deep(.bp-side-bubble button) { height: 28px; padding: 0 10px; border-radius: 999px; color: var(--ink-2); font: 500 12px var(--font-ui); }
.bp-chat :deep(.bp-side-bubble button:hover) { background: var(--surface); color: var(--ink); }
.bp-chat :deep(.bp-kimi-side-history) { padding: 5px; border: 1px solid var(--edge); border-radius: 12px; background: #fff; box-shadow: 0 14px 36px -10px rgba(23, 24, 26, .18), 0 2px 6px rgba(23, 24, 26, .05); }
.bp-chat :deep(.bp-kimi-side-history-row) { border-radius: 8px; }
.bp-chat :deep(.bp-kimi-side-history-row:hover) { background: var(--surface); }
.bp-chat :deep(.bp-kimi-side-history-row.active) { background: var(--surface-2); }
.bp-chat :deep(.bp-kimi-side-empty) { color: var(--ink-5); font-size: 12.5px; }

/* Composer context dialog + settings skin */
.bp-chat :deep(.bp-ctx-pop) { border: 1px solid var(--edge); border-radius: 15px; background: #fff; box-shadow: 0 14px 36px -10px rgba(23, 24, 26, .2), 0 2px 6px rgba(23, 24, 26, .05); }
.bp-chat :deep(.ctx-head h3) { color: var(--ink); font: 500 12.5px/1.2 var(--font-ui); letter-spacing: -.01em; }
.bp-chat :deep(.ctx-icon) { border: 1px solid transparent; border-radius: 999px; color: var(--ink-4); }
.bp-chat :deep(.ctx-icon:hover:not(:disabled)) { background: var(--surface); border-color: var(--edge); color: var(--ink); }
.bp-chat :deep(.ctx-percent) { color: var(--ink); font: 500 30px/1 var(--font-ui); letter-spacing: -.04em; }
.bp-chat :deep(.ctx-nums) { color: var(--ink-5); font-size: 10px; }
.bp-chat :deep(.ctx-nums strong) { color: var(--ink-2); font-weight: 500; }
.bp-chat :deep(.ctx-toggle) { background: var(--surface); }
.bp-chat :deep(.ctx-toggle button) { height: 22px; border-radius: 999px; font-size: 10px; }
.bp-chat :deep(.ctx-toggle button.active) { background: #fff; box-shadow: 0 1px 2px rgba(23, 24, 26, .08); font-weight: 500; }
.bp-chat :deep(.ctx-primary) { background: var(--bm-primary); color: #fff; font-size: 11.5px; font-weight: 500; }
.bp-chat :deep(.ctx-ghost) { background: var(--surface); color: var(--ink-3); font-size: 11.5px; font-weight: 500; }
.bp-chat :deep(.ctx-ghost:hover) { background: var(--surface-2); color: var(--ink); }
.bp-chat :deep(.ctx-window-select select) { height: 30px; border: 1px solid var(--edge); border-radius: 999px; background: #fff; color: var(--ink-2); font-size: 11px; padding: 0 9px; }
.bp-chat :deep(.ctx-legend-item:hover), .bp-chat :deep(.ctx-legend-item.active) { background: var(--surface); }
.bp-chat :deep(.bp-kimi-settings-overlay) { background: rgba(23, 24, 26, .3); backdrop-filter: blur(3px); }
.bp-chat :deep(.bp-kimi-settings) { border: 1px solid var(--edge); border-radius: 15px; background: #fff; box-shadow: 0 24px 64px -12px rgba(23, 24, 26, .28), 0 4px 14px rgba(23, 24, 26, .06); }
.bp-chat :deep(.bp-kimi-settings-head) { padding: 14px 16px 8px; }
.bp-chat :deep(.bp-kimi-settings-head h2) { color: var(--ink); font: 500 15px/1.2 var(--font-ui); letter-spacing: -.015em; }
.bp-chat :deep(.bp-kimi-settings-close) { width: 26px; height: 26px; border: 1px solid var(--edge); border-radius: 999px; color: var(--ink-4); }
.bp-chat :deep(.bp-kimi-settings-close:hover) { background: var(--surface); color: var(--ink); }
.bp-chat :deep(.bp-kimi-settings-tabs) { align-self: flex-start; gap: 2px; margin: 0 16px 8px; padding: 2px; border-bottom: 0; border-radius: 999px; background: var(--surface-2); }
.bp-chat :deep(.bp-kimi-settings-tabs button) { height: 25px; padding: 0 10px; border-radius: 999px; color: var(--ink-4); font-size: 11px; font-weight: 500; }
.bp-chat :deep(.bp-kimi-settings-tabs button:hover) { background: transparent; color: var(--ink); }
.bp-chat :deep(.bp-kimi-settings-tabs button.active) { background: #fff; color: var(--ink); font-weight: 500; box-shadow: 0 1px 2px rgba(23, 24, 26, .08); }
.bp-chat :deep(.bp-kimi-settings-body) { gap: 9px; padding: 10px 16px 16px; }
.bp-chat :deep(.bp-kimi-settings .bm-btn) { min-height: 27px; padding: 0 11px; border: 1px solid var(--edge); border-radius: 999px; background: #fff; color: var(--ink-2); font-size: 11px; font-weight: 500; box-shadow: none; }
.bp-chat :deep(.bp-kimi-settings .bm-btn:hover:not(:disabled)) { background: var(--surface); border-color: var(--edge-strong); color: var(--ink); }
.bp-chat :deep(.bp-kimi-settings .bm-btn-primary) { border-color: var(--bm-primary); background: var(--bm-primary); color: #fff; }
.bp-chat :deep(.bp-kimi-settings .bm-btn-primary:hover:not(:disabled)) { background: var(--bm-primary-hover); border-color: var(--bm-primary-hover); }

@media (max-width: 1100px) {
  .bp-chat :deep(.bp-chat-jumps) { display: none; }
}
@media (max-width: 900px) {
  .bp-chat { --bp-chat-rail-width: 244px; }
  .bp-chat-head { padding-inline: 18px; }
  .bp-chat-transcript { padding-inline: 18px; }
  .bp-chat-user-card { max-width: 90%; }
}
@media (prefers-reduced-motion: reduce) {
  .bp-chat-new-session, .bp-chat-rail-icon, .bp-chat-refresh, .bp-chat-side-btn, .bp-chat-copy-all-btn, .bp-chat-error-retry, .bp-chat-latest { transition: none; }
  .bp-chat-head-search, .bp-chat-toast, .bp-chat-menu, .bp-chat-quick-switch, .bp-chat-thread-menu { animation: none; }
  .bp-chat-tabs-thumb { transition: none; }
}

/* ── AI 界面卡片布局（左上控制区 / 左下会话列表 / 右侧对话区） ── */
.bp-chat {
  position: relative;
  display: flex;
  align-items: stretch;
  width: 100%;
  max-width: none;
  height: 100%;
  margin: 0;
  padding: 9px;
  gap: 9px;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  border: 0;
  border-radius: 0;
  background: #fff;
  box-shadow: none;
  box-sizing: border-box;
}
.bp-chat-left {
  width: var(--bp-chat-rail-width, 264px);
  flex: none;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 9px;
}
.bp-chat-rail,
.bp-chat-list-card,
.bp-chat-main {
  border: 1px solid var(--edge);
  border-radius: 15px;
  background: #fff;
  box-shadow: 0 1px 2px rgba(23, 24, 26, .02);
  transition: border-color 180ms ease;
}
.bp-chat-rail:hover,
.bp-chat-list-card:hover,
.bp-chat-main:hover { border-color: rgba(23, 24, 26, .11); }
.bp-chat-rail {
  width: 100%;
  flex: none;
  min-width: 0;
  border-right: 1px solid var(--edge);
  overflow: hidden;
}
.bp-chat-list-card {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.bp-chat-main {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: #fff;
}
.bp-chat-rail-head {
  min-height: 38px;
  gap: 6px;
  padding: 6px 10px 2px 14px;
  border-bottom: 0;
}
.bp-chat-rail-head:has(.bp-chat-head-search) { padding-bottom: 8px; }
.bp-chat-rail-title { gap: 7px; padding: 0 2px; }
.bp-chat-rail-head h2,
.bp-chat-rail-title h2 {
  margin: 0;
  color: var(--ink);
  font: 500 15px/1.2 var(--font-ui);
  letter-spacing: -.015em;
}
.bp-chat-rail-actions { gap: 3px; }
.bp-chat-rail-actions > button { width: 26px; height: 26px; }
.bp-chat-rail-icon {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  flex: none;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 999px;
  background: transparent;
  color: var(--ink-4);
  transition: background .14s ease, border-color .14s ease, color .14s ease, transform .2s var(--ease-spring);
}
.bp-chat-rail-icon:hover { background: #fff; border-color: var(--edge); color: var(--ink); }
.bp-chat-rail-icon:active { transform: scale(.94); }
.bp-chat-rail-icon svg { width: 14px; height: 14px; }
.bp-chat-new-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
  padding: 12px 12px 10px;
  margin-top: 0;
}
.bp-chat-new-row.is-search { padding-top: 12px; }
.bp-chat-new-session {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 7px;
  flex: 1;
  height: 34px;
  min-width: 0;
  padding: 0 14px 0 12px;
  border: 1px solid var(--bm-primary);
  border-radius: 999px;
  background: linear-gradient(180deg, color-mix(in srgb, white 10%, transparent), transparent), var(--bm-primary);
  color: #fff;
  font-size: 12.5px;
  font-weight: 500;
  white-space: nowrap;
  box-shadow: 0 6px 16px color-mix(in srgb, var(--bm-primary) 22%, transparent);
  transition: background .16s ease, border-color .16s ease, transform .22s var(--ease-spring), box-shadow .16s ease;
}
.bp-chat-new-session:hover:not(:disabled) { background: var(--bm-primary-hover); border-color: var(--bm-primary-hover); color: #fff; }
html[data-theme='mono'] .bp-chat-new-session { border-color: #5c5b56; background: #5c5b56; box-shadow: inset 0 1px 0 rgba(255, 255, 255, .08), 0 1px 2px rgba(23, 24, 26, .08); }
html[data-theme='mono'] .bp-chat-new-session:hover:not(:disabled) { border-color: #6a6964; background: #6a6964; }
.bp-chat-new-session:active:not(:disabled) { transform: scale(.975); }
.bp-chat-new-session svg {
  width: 15px;
  height: 15px;
  flex: none;
  color: #fff;
  stroke-width: 1.9;
  transition: transform .3s var(--ease-spring);
}
.bp-chat-new-session:hover:not(:disabled) svg { transform: scale(1.1); }
.bp-chat-new-row .bp-chat-search-toggle,
.bp-chat-new-row .bp-chat-settings-toggle {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  flex: none;
  padding: 0;
  border: 1px solid var(--edge);
  border-radius: 999px;
  background: #fff;
  color: var(--ink-3);
  box-shadow: 0 1px 2px rgba(23, 24, 26, .03);
  transition: background .14s ease, border-color .14s ease, color .14s ease, transform .22s var(--ease-spring);
}
.bp-chat-new-row .bp-chat-search-toggle:hover,
.bp-chat-new-row .bp-chat-settings-toggle:hover { background: var(--surface); border-color: var(--edge-strong); color: var(--ink); transform: translateY(-1px); }
.bp-chat-new-row .bp-chat-search-toggle:active,
.bp-chat-new-row .bp-chat-settings-toggle:active { transform: scale(.94); }
.bp-chat-new-row .bp-chat-search-toggle svg,
.bp-chat-new-row .bp-chat-settings-toggle svg { width: 15px; height: 15px; transition: transform .3s var(--ease-spring); }
.bp-chat-new-row .bp-chat-search-toggle:hover svg,
.bp-chat-new-row .bp-chat-settings-toggle:hover svg { transform: scale(1.08); }
.bp-chat.is-global-mode .bp-chat-new-session { padding: 0 12px; gap: 4px; }
.bp-chat-status-tabs { margin: 0 12px 10px; }
.bp-chat-list { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 6px 12px 10px; }
.bp-chat-rail-foot {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  margin: 0 12px;
  padding: 10px 2px 12px;
  border-top: 1px solid var(--line-soft);
  color: var(--ink-5);
  font-size: 10.5px;
}
.bp-chat-user-pills {
  display: flex;
  flex-direction: row;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
  max-width: none;
  margin-bottom: 0;
  padding: 8px 10px 0;
}
.bp-chat-user-pills.is-bottom { padding: 0 10px 8px; }
.bp-chat-user.is-chip-only .bp-chat-user-pills { padding-bottom: 8px; }
.bp-chat-user.is-chip-only .bp-chat-user-pills.is-bottom { padding-top: 0; }
.bp-chat-user.is-chip-only .bp-chat-user-pills.is-bottom:only-child { padding-top: 8px; }
.bp-chat-user-pills + .bp-chat-user-content { padding-top: 6px; }
.bp-chat-user-inline-skill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  margin: 0 2px;
  padding: 1px 7px 1px 5px;
  border: 1px solid var(--edge);
  border-radius: 999px;
  background: #fff;
  color: var(--ink-2);
  font-size: 11px;
  line-height: 1.5;
  vertical-align: -2px;
  white-space: nowrap;
}
.bp-chat-user-inline-skill svg { width: 12px; height: 12px; flex: none; color: var(--ink-4); }
@media (max-width: 900px) {
  .bp-chat-user-card { max-width: 90%; }
}
@media (prefers-reduced-motion: reduce) {
  .bp-chat-rail, .bp-chat-list-card, .bp-chat-main { transition: none; }
  .bp-chat-new-session, .bp-chat-new-row .bp-chat-search-toggle, .bp-chat-new-row .bp-chat-settings-toggle, .bp-chat-new-session svg, .bp-chat-new-row .bp-chat-search-toggle svg, .bp-chat-new-row .bp-chat-settings-toggle svg { transition: none; }
}

/* ── AI 对话：隐藏侧边与底部滚动条滑轨（仍可滚动） ── */
.bp-chat, .bp-chat * { scrollbar-width: none; -ms-overflow-style: none; }
.bp-chat ::-webkit-scrollbar { display: none; width: 0; height: 0; }
.bp-chat-thread { scrollbar-gutter: auto; }

/* ── BongProject bridge: workspace pane height, rail collapse, BP-only list extras ── */
.bp-chat {
  --font-ui: -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'PingFang SC', 'Hiragino Sans GB', 'Helvetica Neue', Arial, sans-serif;
  --font-mono: 'SFMono-Regular', Menlo, Consolas, 'PT Mono', 'Liberation Mono', monospace;
  height: 100%;
  max-width: none;
  box-sizing: border-box;
}
.bp-chat-left { transition: width 180ms cubic-bezier(.2, .7, .3, 1), opacity 150ms ease; overflow: hidden; }
.bp-chat.is-rail-collapsed .bp-chat-left { width: 0; gap: 0; opacity: 0; visibility: hidden; pointer-events: none; }
.bp-chat.is-rail-collapsed .bp-chat-rail-toggle { left: 16px; }
.bp-chat-rail-toggle { left: calc(var(--bp-chat-rail-width) + 9px + 4.5px); }
.bp-chat.is-rail-collapsed .bp-chat-main { padding-left: 0; }
.bp-chat-main > .bp-chat-thread-wrap,
.bp-chat-main > .bp-chat-thread { flex: 1; min-height: 0; }
.bp-chat-main > :deep(.bp-kimi-composer) { width: min(calc(100% - 56px), 880px); margin: 0 auto 16px; }
.bp-chat-main > :deep(.bp-kimi-composer.is-expanded) { margin: 0 auto 16px; }
.bp-chat-main > :deep(.bp-kimi-interactions) { width: min(calc(100% - 56px), 880px); margin: 0 auto 10px; }
.bp-chat-main.is-composer-expanded > .bp-chat-head,
.bp-chat-main.is-composer-expanded > .bp-kimi-auth-strip { flex: none; }
.bp-chat-main.is-composer-expanded > .bp-chat-thread-wrap { display: none; }
.bp-chat-list-card > .bp-token { flex: none; margin: 0 12px; padding: 8px 0 10px; border-top: 1px solid var(--line-soft); }
.bp-chat-list-card > .bp-token .bp-token-card { border-color: transparent; background: var(--surface); }
.bp-chat-list-card > .bp-token .bp-token-card:hover { border-color: var(--edge); background: var(--surface-2); }
.bp-chat-pin { display: inline-flex; align-items: center; margin-right: 4px; padding: 0; border-radius: 0; background: transparent; color: var(--ink-4); vertical-align: -4.2px; line-height: 1; }
.bp-chat-row.active .bp-chat-pin { color: var(--ink-2); }
.bp-chat-pin svg { width: 16.8px; height: 16.8px; display: block; }
.bp-chat-emoji { display: inline-block; width: 17px; height: 17px; margin-right: 5px; vertical-align: -3px; object-fit: contain; pointer-events: none; user-select: none; -webkit-user-drag: none; }
.bp-chat-head-emoji { display: inline-block; width: 18px; height: 18px; margin-right: 6px; vertical-align: -3.5px; object-fit: contain; pointer-events: none; user-select: none; -webkit-user-drag: none; }
.bp-chat-quick-emoji { width: 15px; height: 15px; flex: none; object-fit: contain; pointer-events: none; user-select: none; -webkit-user-drag: none; }
.bp-chat-pin-sep { display: flex; align-items: center; gap: 8px; margin: 7px 2px 4px; color: var(--ink-5); font-size: 10.5px; line-height: 1.3; }
.bp-chat-pin-sep::before, .bp-chat-pin-sep::after { content: ''; height: 1px; flex: 1; background: var(--line-soft); }
.bp-chat-head-new { display: grid; place-items: center; width: 24px; height: 24px; flex: none; margin-left: -6px; padding: 0; border: 1px solid var(--edge); border-radius: 50%; background: #fff; color: var(--ink-3); }
.bp-chat-head-new:hover:not(:disabled) { background: var(--ink); border-color: var(--ink); color: #fff; }
.bp-chat-head-new:disabled svg { opacity: .45; }
.bp-chat-head-new svg { width: 13px; height: 13px; }
.bp-chat-head-new + .bp-chat-head-title { margin-left: 0; }
.bp-chat-head-title { color: var(--ink); font: 500 15px/1.2 var(--font-ui); letter-spacing: -.015em; }
.bp-chat-head-title:hover, .bp-chat-head-title.active { background: var(--surface); border-color: transparent; color: var(--ink); }
.bp-chat-head-title svg { color: var(--ink-4); }
.bp-chat-head-title:hover svg { color: var(--ink-2); }
.bp-chat-quick-switch { border: 1px solid var(--edge); border-radius: 12px; background: #fff; color: var(--ink); box-shadow: 0 14px 36px -10px rgba(23, 24, 26, .18), 0 2px 6px rgba(23, 24, 26, .05); }
.bp-chat-quick-item { color: var(--ink-2); font-size: 12px; }
.bp-chat-quick-item:hover, .bp-chat .bp-chat-quick-item:focus-visible { background: var(--surface); color: var(--ink); }
.bp-chat-quick-title { font-weight: 500; }
.bp-chat-quick-time, .bp-chat-quick-empty { color: var(--ink-5); }
.bp-chat-parent { color: var(--ink-5); }
.bp-chat-file-menu { border: 1px solid var(--edge); border-radius: 12px; background: #fff; box-shadow: 0 14px 36px -10px rgba(23, 24, 26, .18), 0 2px 6px rgba(23, 24, 26, .05); }
.bp-chat-thread-wrap { position: relative; display: flex; flex: 1; min-width: 0; min-height: 0; flex-direction: column; }
.bp-chat-thread-wrap > .bp-chat-latest { bottom: 18px; }
.bp-chat-main.is-composer-expanded .bp-chat-thread-wrap { display: none; }
/* 侧边栏（控制区 + 会话列表 + 用量）字体整体大一号 */
.bp-chat-rail-title h2, .bp-chat-rail-head h2 { font-size: 16px; }
.bp-chat-new-session { font-size: 13.5px; }
.bp-chat-status-tabs button { font-size: 13px; }
.bp-chat-card strong, .bp-chat-row.active strong { font-size: 14px; }
.bp-chat-card.is-sub strong { font-size: 13.5px; }
.bp-chat-card-meta { font-size: 11.5px; }
.bp-chat-children-toggle { font-size: 13px; }
.bp-chat-empty-list { font-size: 13.5px; }
.bp-chat-pin-sep { font-size: 11.5px; }
.bp-chat-list-card > .bp-token :deep(.bp-token-label) { font-size: 12px; }
.bp-chat-list-card > .bp-token :deep(.bp-token-ticker-line) { font-size: 12.5px; height: 18px; line-height: 18px; }
.bp-chat-list-card > .bp-token :deep(.bp-token-ticker) { height: 18px; }
/* 每段助手回复下方的紧凑操作：悬浮显示在回复末尾右侧，绝对定位不占额外行高 */
.bp-chat-assistant-item { position: relative; }
.bp-chat-turn-actions {
  position: absolute;
  top: calc(100% + 1px);
  left: 0;
  display: flex;
  align-items: center;
  gap: 2px;
  height: 18px;
  opacity: 0;
  transition: opacity .14s ease;
}
.bp-chat-assistant-item:hover .bp-chat-turn-actions,
.bp-chat-assistant-item:focus-within .bp-chat-turn-actions { opacity: 1; }
.bp-chat-turn-action {
  display: grid;
  place-items: center;
  width: 20px;
  height: 18px;
  padding: 0;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--ink-4);
  transition: background .12s ease, color .12s ease;
}
.bp-chat-turn-action:hover:not(:disabled) { background: var(--surface); color: var(--ink); }
.bp-chat-turn-action:disabled { opacity: .4; cursor: default; }
.bp-chat-turn-action.is-copied { color: var(--ok); }
.bp-chat-turn-action svg { width: 12.5px; height: 12.5px; }
@media (prefers-reduced-motion: reduce) {
  .bp-chat-turn-actions, .bp-chat-turn-action { transition: none; }
}
@media (prefers-reduced-motion: reduce) {
  .bp-chat-left { transition: none; }
  .bp-chat-rail, .bp-chat-list-card, .bp-chat-main { animation: none; }
}

</style>


<style>
.bp-user-comment-chip { margin: 1px 3px; vertical-align: baseline; }
@media (prefers-reduced-motion: reduce) {
  .bp-chat-assistant-item.is-streaming .bp-chat-markdown > :last-child::after,
  .bp-chat-tool-state .st-run i,
  .bp-chat-activity.is-running .bp-chat-activity-main,
  .bp-chat-activity.is-running .bp-chat-row-icon { animation: none; }
  .bp-chat-tool-state > span { transition: none; }
  .bp-chat-activity::details-content,
  .bp-chat-tool-detail::details-content,
  .bp-chat-reasoning::details-content,
  .bp-chat-commentary::details-content,
  .bp-chat-compaction::details-content,
  .bp-chat-filechanges::details-content { transition: none; }
}
</style>

<style scoped>
.bp-hub-side-nav { display: flex; flex-direction: column; gap: 4px; padding: 4px 12px 8px; }
.bp-hub-status-tabs { margin: 12px 12px 8px !important; flex: none; }
.bp-chat-user-inline-skill.is-plugin { gap: 6px; padding: 1px 8px 1px 4px; color: var(--bm-primary); background: color-mix(in srgb, var(--bm-bg-card) 78%, transparent); font-weight: 600; }
.bp-chat-user-inline-skill.is-plugin .bp-plugin-glyph { width: 18px !important; height: 18px !important; }
.bp-hub-nav-item { display: flex; align-items: center; gap: 8px; width: 100%; height: 36px; padding: 0 12px; border: 0; border-radius: 10px; background: transparent; color: var(--bm-text-secondary); font-size: 13px; font-weight: 500; text-align: left; cursor: pointer; transition: background 150ms ease, color 150ms ease; }
.bp-hub-nav-item svg { width: 17px; height: 17px; flex: none; }
.bp-hub-nav-item:hover { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.bp-hub-nav-item.active { background: color-mix(in srgb, var(--bm-primary) 11%, var(--bm-bg-card)); color: var(--bm-primary); font-weight: 600; }
.bp-hub-ai-main-host { flex: 1; min-height: 0; overflow: hidden; display: flex; flex-direction: column; background: #ffffff; }
.bp-chat.is-global-mode > .bp-hub-wb-panel { position: relative; display: flex; flex-direction: column; flex: none; min-width: 360px; min-height: 0; overflow: hidden; border: 1px solid rgba(23, 24, 26, .08); border-radius: 15px; background: #fff; box-shadow: 0 1px 2px rgba(23, 24, 26, .02); }
.bp-hub-wb-panel.is-resizing { user-select: none; }
.bp-hub-wb-resizer { position: absolute; top: 0; bottom: 0; left: -5px; z-index: 30; width: 10px; cursor: col-resize; touch-action: none; }
.bp-hub-wb-resizer::after { content: ''; position: absolute; top: 0; bottom: 0; left: 50%; width: 1px; transform: translateX(-50%); background: transparent; transition: background 140ms ease, width 140ms ease; }
.bp-hub-wb-resizer:hover::after, .bp-hub-wb-panel.is-resizing .bp-hub-wb-resizer::after { width: 2px; background: color-mix(in srgb, var(--bm-accent-blue) 55%, transparent); }
.bp-hub-wb-body { flex: 1; min-height: 0; overflow: hidden; }
.bp-hub-wb-body :deep(.bp-workbench) { height: 100%; min-height: 0; border: 0; border-radius: 0; box-shadow: none; }
.bp-chat-main > .bp-hub-wb-landing-btn { position: absolute; top: 18px; right: 20px; z-index: 30; }
.bp-chat-side-btn.bp-hub-wb-icon-btn { justify-content: center; width: 28px; height: 28px; padding: 0; border-radius: 50%; }
.bp-chat-side-btn.bp-hub-wb-icon-btn svg { width: 15px; height: 15px; }
.bp-hub-wb-collapse-btn { position: relative; display: grid; place-items: center; flex: none; width: 28px; height: 28px; margin: 0 2px 2px auto; padding: 0; border: 0; border-radius: 8px; background: transparent; color: var(--bm-text-secondary); cursor: pointer; transition: background-color 180ms ease, color 180ms ease, box-shadow 180ms ease, transform 120ms ease; }
.bp-hub-wb-collapse-btn.is-hover, .bp-hub-wb-collapse-btn:hover { background: var(--bm-bg-card, #fff); color: var(--bm-text-primary); box-shadow: 0 1px 4px rgba(0, 0, 0, .1); }
.bp-hub-wb-collapse-btn:active { transform: scale(.92); }
.bp-hub-wb-collapse-btn:focus-visible { outline: 2px solid color-mix(in srgb, var(--bm-accent-blue) 45%, transparent); outline-offset: 1px; }
.bp-hub-wb-collapse-ico { position: absolute; width: 19px; height: 19px; transition: opacity 180ms ease, transform 220ms cubic-bezier(.22, .86, .28, 1); }
.bp-hub-wb-collapse-ico.is-default { opacity: 1; transform: translateX(0) scale(1); }
.bp-hub-wb-collapse-ico.is-hover { opacity: 0; transform: translateX(-4px) scale(.86); }
.bp-hub-wb-collapse-btn.is-hover .bp-hub-wb-collapse-ico.is-default, .bp-hub-wb-collapse-btn:hover .bp-hub-wb-collapse-ico.is-default { opacity: 0; transform: translateX(4px) scale(.86); }
.bp-hub-wb-collapse-btn.is-hover .bp-hub-wb-collapse-ico.is-hover, .bp-hub-wb-collapse-btn:hover .bp-hub-wb-collapse-ico.is-hover { opacity: 1; transform: translateX(0) scale(1); }
.bp-hub-wb-close-tip { position: fixed; z-index: 10000; display: flex; align-items: center; gap: 10px; padding: 8px 10px 8px 12px; border-radius: 8px; background: #1c1c1e; color: #f5f5f7; font: 500 12.5px/1.2 var(--bm-font-ui); white-space: nowrap; pointer-events: none; box-shadow: 0 8px 24px rgba(0, 0, 0, .24); animation: bpHubWbTipIn 160ms cubic-bezier(.22, .86, .28, 1) both; }
.bp-hub-wb-close-tip-keys { display: inline-flex; align-items: center; gap: 4px; }
.bp-hub-wb-close-tip-keys kbd { display: inline-grid; place-items: center; min-width: 24px; height: 24px; padding: 0 5px; border: 1px solid rgba(255, 255, 255, .22); border-radius: 6px; background: #3a3a3e; color: #f5f5f7; font: 600 13px/1 var(--bm-font-ui); box-shadow: 0 1px 0 rgba(0, 0, 0, .35); }
@keyframes bpHubWbTipIn { from { opacity: 0; transform: translateY(-3px); } to { opacity: 1; transform: translateY(0); } }
@media (prefers-reduced-motion: reduce) {
  .bp-hub-wb-collapse-btn, .bp-hub-wb-collapse-ico { transition: none; }
  .bp-hub-wb-collapse-ico.is-default, .bp-hub-wb-collapse-ico.is-hover, .bp-hub-wb-collapse-btn.is-hover .bp-hub-wb-collapse-ico { transform: none; }
  .bp-hub-wb-close-tip { animation: none; }
}
.bp-chat-markdown :deep(a.bp-chat-file-code) { text-decoration: none; }
.bp-chat-markdown :deep(a.bp-chat-file-code code) { color: var(--bp-chat-link, var(--bm-accent-blue-hover)); }
.bp-chat.is-global-mode .bp-chat-status-tabs { background: #f2f3f5; }
.bp-chat.is-global-mode .bp-chat-rail, .bp-chat.is-global-mode .bp-chat-list-card, .bp-chat.is-global-mode .bp-chat-main { border-color: rgba(23, 24, 26, .07); background: #fff; }
.bp-hub-folder-menu { position: fixed; z-index: 2500; min-width: 184px; }
.bp-project-plugin-mgr-backdrop { position: fixed; inset: 0; z-index: 2300; display: grid; place-items: center; padding: 24px; background: rgb(20 19 16 / .3); backdrop-filter: blur(3px); }
.bp-project-plugin-mgr-modal { display: flex; flex-direction: column; width: min(1120px, 94vw); height: min(780px, 88vh); overflow: hidden; border: 1px solid rgba(23, 24, 26, .08); border-radius: 15px; background: #fff; box-shadow: 0 24px 64px -12px rgba(23, 24, 26, .22); }
.bp-project-plugin-mgr-head { display: flex; flex: none; align-items: center; justify-content: space-between; height: 52px; padding: 0 20px; border-bottom: 1px solid rgba(23, 24, 26, .07); }
.bp-project-plugin-mgr-head strong { font-size: 14px; font-weight: 600; color: var(--bm-text-primary); }
.bp-project-plugin-mgr-close { display: grid; place-items: center; width: 28px; height: 28px; padding: 0; border: 0; border-radius: 50%; background: transparent; color: var(--bm-text-secondary); font-size: 18px; cursor: pointer; }
.bp-project-plugin-mgr-close:hover { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.bp-project-plugin-mgr-body { flex: 1; min-height: 0; overflow-y: auto; overflow-x: hidden; background: #fff; }
.bp-project-plugin-mgr-body :deep(.cap-page) { padding-top: 16px; }
.bp-hub-folder-pin-ico { width: 12px; height: 12px; flex: none; color: var(--bm-text-muted); }
.bp-hub-folder-modal-backdrop { position: fixed; inset: 0; z-index: 2600; display: grid; place-items: center; padding: 24px; background: rgb(20 19 16 / .28); backdrop-filter: blur(2px); }
.bp-hub-folder-modal { display: flex; flex-direction: column; gap: 16px; width: min(380px, 92vw); padding: 24px; border: 1px solid rgba(23, 24, 26, .08); border-radius: 15px; background: var(--bm-bg-card); box-shadow: 0 24px 60px rgba(23, 24, 26, .18); }
.bp-hub-folder-modal h3 { margin: 0; font-size: 15px; font-weight: 600; color: var(--bm-text-primary); }
.bp-hub-folder-modal input { height: 36px; padding: 0 12px; border: 1px solid var(--bm-border-default); border-radius: 10px; outline: none; background: var(--bm-bg-card); color: var(--bm-text-primary); font-size: 13px; }
.bp-hub-folder-modal input:focus { border-color: var(--bm-primary); box-shadow: 0 0 0 3px color-mix(in srgb, var(--bm-primary) 12%, transparent); }
.bp-hub-folder-modal-foot { display: flex; justify-content: flex-end; gap: 8px; }
.bp-chat-main.is-hub-landing { justify-content: center; padding-bottom: 8vh; }
.bp-chat-main.is-hub-landing > .bp-hub-landing-hero { display: flex; align-items: center; justify-content: center; width: 100%; margin-bottom: 24px; }
.bp-hub-landing-hero .bp-title-doodle { --bp-ink: #182338; display: block; height: clamp(78px, 10.5vh, 112px); width: auto; max-width: 100%; aspect-ratio: 560 / 136; margin: 0; overflow: visible; animation: bpTitleSettle .72s cubic-bezier(.22,.61,.36,1) both; }
.bp-hub-landing-hero .bp-title { --bp-ink: #182338; display: block; height: clamp(78px, 10.5vh, 112px); width: auto; max-width: 100%; aspect-ratio: 400 / 134; margin: 0; overflow: visible; fill: var(--bp-ink); font: 400 108px Didot,'Bodoni 72',Baskerville,'Hoefler Text',serif; letter-spacing: -.045em; animation: bpTitleSettle .7s cubic-bezier(.22,.61,.36,1) both; }
.bp-hub-landing-hero .bp-title .slant { font-style: italic; }
.bp-hub-landing-hero .bp-title .cut { clip-path: polygon(51% 39%, 98% 27%, 93% 95%, 55% 98%); fill: #f2c12e; }
.bp-hub-landing-hero .bp-d9 { --d9-paper: #F1EADC; --d9-ink: #1F405E; --d9-ht: #B4CBDC; --d9-dot: #86A8C2; --d9-tear: #F9F4E8; --d9-note: #42698A; --d9-rule: #9DB7CA; }
.bp-hub-landing-hero .bp-d4 .bp-d4-ai { fill: #E5482D; }
@keyframes bpTitleSettle { from { opacity: 0; transform: translateY(7px); } to { opacity: 1; transform: translateY(0); } }
@media (prefers-reduced-motion: reduce) { .bp-hub-landing-hero .bp-title, .bp-hub-landing-hero .bp-title-doodle { animation: none; } }
.bp-chat .bp-chat-main.is-hub-landing > .bp-kimi-composer { width: min(calc(100% - 48px), 760px) !important; max-width: 760px !important; margin: 0 auto !important; }
.bp-hub-side-sec { display: inline-flex; align-items: center; align-self: flex-start; gap: 4px; height: 28px; margin: 8px 0 4px 4px; padding: 0 8px; border: 0; border-radius: 8px; background: transparent; color: var(--bm-text-muted); font-size: 12px; font-weight: 600; cursor: pointer; }
.bp-hub-side-sec:first-child { margin-top: 0; }
.bp-hub-side-sec:hover { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.bp-hub-side-sec svg { width: 12px; height: 12px; transition: transform 160ms ease; }
.bp-hub-side-sec svg.collapsed { transform: rotate(-90deg); }
.bp-hub-side-folder { display: flex; align-items: center; gap: 4px; width: 100%; min-height: 36px; padding: 4px 8px; border: 0; border-radius: 8px; background: transparent; color: var(--bm-text-secondary); font-size: 13px; text-align: left; cursor: pointer; transition: background 150ms ease; }
.bp-hub-side-folder:hover { background: var(--bm-bg-hover); }
.bp-hub-side-folder-ico { width: 15px; height: 15px; flex: none; color: var(--bm-text-muted); }
.bp-hub-side-folder-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; color: var(--bm-text-primary); }
.bp-hub-side-folder-caret { width: 12px; height: 12px; flex: none; color: var(--bm-text-muted); transform: rotate(90deg); transition: transform 160ms ease; }
.bp-hub-side-folder-caret.collapsed { transform: rotate(0deg); }
.bp-chat-list .bp-chat-group.is-hub-child { padding-left: 16px; }
.bp-chat-list .bp-chat-group.is-hub-child .bp-chat-card strong { font-weight: 500; font-size: 13.5px; }
.bp-chat-list .bp-chat-group.is-hub-child .bp-chat-row.active .bp-chat-card strong { font-weight: 600; }
@media (prefers-reduced-motion: reduce) {
  .bp-hub-side-sec svg, .bp-hub-side-folder-caret, .bp-hub-side-folder { transition: none !important; }
}
.bp-dialog[aria-labelledby="chat-delete-title"] .bm-modal-header h2 { font: 600 16px/1.4 var(--bm-font-ui); color: var(--bm-text-primary); }
.bp-dialog[aria-labelledby="chat-delete-title"] .bm-modal-body { padding: 8px 24px 20px; }
.bp-dialog[aria-labelledby="chat-delete-title"] .bp-chat-fork-hint { margin: 0; color: var(--bm-text-secondary, #4b5563); font: 400 14px/1.6 var(--bm-font-ui); word-break: break-word; }
.bp-dialog[aria-labelledby="chat-delete-title"] .bm-btn { font: 500 13px/1 var(--bm-font-ui); }

/* 项目 AI 自定义分组（仅 !globalMode 渲染；不覆盖 .bp-chat-card 内部样式） */
.bp-proj-sep { position: relative; transition: background .14s ease, color .14s ease, box-shadow .14s ease; }
.bp-proj-sep-add { position: absolute; right: 0; top: 50%; transform: translateY(-50%); display: grid; place-items: center; width: 20px; height: 20px; padding: 0; border: 0; border-radius: 6px; background: transparent; color: var(--ink-5); opacity: 0; transition: opacity .14s ease, background .14s ease, color .14s ease; }
.bp-proj-sep:hover .bp-proj-sep-add, .bp-proj-sep-add:focus-visible { opacity: 1; }
.bp-proj-sep-add:hover { background: var(--surface-2); color: var(--ink); }
.bp-proj-sep-add svg { width: 13px; height: 13px; }
.bp-proj-sep.is-grp-drop-ungroup, .bp-proj-sep.is-grp-drop-header { justify-content: center; padding: 5px 10px; background: color-mix(in srgb, var(--bm-primary) 11%, transparent); color: var(--bm-primary); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--bm-primary) 32%, transparent); font-weight: 600; }
.bp-proj-sep.is-grp-drop-ungroup::before, .bp-proj-sep.is-grp-drop-ungroup::after, .bp-proj-sep.is-grp-drop-header::before, .bp-proj-sep.is-grp-drop-header::after { display: none; }

.bp-proj-grp-row { display: flex; align-items: center; gap: 5px; width: 100%; min-height: 36px; margin-bottom: 2px; padding: 4px 8px; border: 0; border-radius: 8px; background: transparent; color: var(--ink-2); font-size: 13.5px; text-align: left; cursor: pointer; user-select: none; position: relative; transition: background 150ms ease, box-shadow 150ms ease; }
.bp-proj-grp-row:hover { background: #fafafa; }
.bp-proj-grp-row:focus-visible { outline: 2px solid color-mix(in srgb, var(--bm-primary) 45%, transparent); outline-offset: -2px; }
.bp-proj-grp-caret { width: 12px; height: 12px; flex: none; color: var(--ink-5); transform: rotate(90deg); transition: transform 160ms ease; }
.bp-proj-grp-caret.collapsed { transform: rotate(0deg); }
.bp-proj-grp-ico { width: 16px; height: 16px; flex: none; color: var(--ink-4); }
.bp-proj-grp-emoji { width: 17px; height: 17px; flex: none; object-fit: contain; pointer-events: none; -webkit-user-drag: none; }
.bp-proj-grp-emoji-char { width: 16px; flex: none; font-size: 14px; line-height: 1; text-align: center; }
.bp-proj-grp-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13.5px; font-weight: 600; line-height: 1.35; color: var(--ink-2); }
.bp-proj-grp-pin { width: 12px; height: 12px; flex: none; display: inline-flex; color: var(--ink-5); }
.bp-proj-grp-pin svg { width: 12px; height: 12px; }
.bp-proj-grp-count { flex: none; color: var(--ink-5); font: 11px var(--font-mono); }
.bp-proj-grp-row.is-grp-drop { background: color-mix(in srgb, var(--bm-primary) 11%, #fff); box-shadow: inset 0 0 0 1.5px color-mix(in srgb, var(--bm-primary) 40%, transparent); }
.bp-proj-grp-row.is-grp-drop .bp-proj-grp-name { color: var(--bm-primary); }
.bp-proj-grp-row.is-grp-ins-before::before, .bp-proj-grp-row.is-grp-ins-after::after { content: ''; position: absolute; left: 8px; right: 8px; height: 2px; border-radius: 2px; background: var(--bm-primary); pointer-events: none; z-index: 2; }
.bp-proj-grp-row.is-grp-ins-before::before { top: -2px; }
.bp-proj-grp-row.is-grp-ins-after::after { bottom: -2px; }

.bp-chat-list .bp-chat-group.is-proj-grp-child { padding-left: 20px; }
.bp-chat-row.is-proj-dragging { opacity: .38; }
.bp-chat-row.is-grp-merge { background: color-mix(in srgb, var(--bm-primary) 11%, #fff); box-shadow: inset 0 0 0 1.5px color-mix(in srgb, var(--bm-primary) 40%, transparent); }
.bp-chat-row.is-grp-ins-before::before, .bp-chat-row.is-grp-ins-after::after { content: ''; position: absolute; left: 10px; right: 10px; height: 2px; border-radius: 2px; background: var(--bm-primary); pointer-events: none; z-index: 2; }
.bp-chat-row.is-grp-ins-before::before { top: -2px; }
.bp-chat-row.is-grp-ins-after::after { bottom: -2px; }

.bp-chat .bp-cmenu.bp-session-menu { overflow: visible; }
.bp-chat .bp-cmenu .bp-move-grp-sub > button { justify-content: flex-start; }
.bp-chat .bp-cmenu .bp-move-grp-sub > .submenu { display: none; width: 212px; max-height: min(320px, calc(100vh - 60px)); overflow-y: auto; left: calc(100% + 4px); top: -5px; }
body .bp-chat .bp-cmenu.bp-cmenu .bp-move-grp-sub.is-open > .submenu { display: block; }
.bp-chat .bp-cmenu .bp-move-grp-sub.is-flip-left > .submenu { left: auto; right: calc(100% + 4px); }
.bp-grp-sub-emoji { width: 16px; height: 16px; flex: none; object-fit: contain; font-size: 13px; line-height: 16px; text-align: center; }
.bp-chat .bp-cmenu .submenu .bp-grp-sub-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bp-chat .bp-cmenu .submenu .bp-grp-sub-check { margin-left: auto; color: var(--bm-primary); }

.bp-grp-drag-hint { position: fixed; z-index: 10000; pointer-events: none; display: inline-flex; align-items: center; max-width: 300px; height: 26px; padding: 0 11px; border-radius: 999px; background: rgba(24, 24, 23, .88); color: #fff; font-size: 11.5px; font-weight: 500; white-space: nowrap; box-shadow: 0 6px 20px rgba(0, 0, 0, .18); overflow: hidden; text-overflow: ellipsis; }

@media (prefers-reduced-motion: reduce) {
  .bp-proj-grp-caret, .bp-proj-grp-row, .bp-proj-sep { transition: none !important; }
}
</style>
