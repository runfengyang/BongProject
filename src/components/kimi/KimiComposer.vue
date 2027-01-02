<script setup>
import { computed, h, nextTick, onBeforeUnmount, onMounted, ref, render, watch } from 'vue'
import { useKimiLiveStore } from '../../stores/kimi-live-store'
import { errorMessage } from '../../stores/project-store'
import { useVoiceInput, VOICE_WAVE_BARS } from '../../utils/voice-input'
import KimiModelMenu from './KimiModelMenu.vue'
import VoiceWave from './VoiceWave.vue'
import KimiContextDialog from './KimiContextDialog.vue'
import KimiSlashMenu from './KimiSlashMenu.vue'
import KimiMentionMenu from './KimiMentionMenu.vue'
import KimiCommentChip from './KimiCommentChip.vue'
import KimiTextBlockChip from './KimiTextBlockChip.vue'
import PluginGlyph from './PluginGlyph.vue'
import { pluginGlyphKind } from '../../utils/plugin-glyph.mjs'
import { buildCommentMessage, COMMENT_CHAR_MAX, COMMENT_CHAR_MIN, ingestCommentSegments, isCommentTokenChar, stripExternalCommentChars } from '../../utils/chat-comment.mjs'
import { blockStats, formatCharCount, makePasteBlock, makeQuoteBlock, normalizeBlockText, shouldCollapsePaste } from '../../utils/paste-block.mjs'
import { extractSkillInvocation, replaceSlashToken, slashTokenAt } from '../../utils/slash-skill.mjs'
import { expandEditorTokens, formatPluginMarker, isPluginTokenChar, markersToEditorText, stripExternalPluginChars, stripPluginMarkers } from '../../utils/plugin-inline.mjs'

const props = defineProps({
  projectId: { type: Number, required: true },
  session: { type: Object, default: null },
  draftMode: { type: Boolean, default: false },
  draftOwner: { type: String, default: '' },
  pendingSessionId: { type: String, default: '' },
  roots: { type: Array, default: () => [] },
  disabled: { type: Boolean, default: false },
  hubMode: { type: Boolean, default: false }
})
const emit = defineEmits(['sent', 'error', 'fork', 'login', 'expand', 'preview-image', 'browse-plugins'])

const store = useKimiLiveStore()
const draftKernel = computed(() => store.kernelSource)
const text = ref('')
const tokenPlugins = ref(new Map())
const inlinePlugins = computed(() => {
  const list = []
  const map = tokenPlugins.value
  for (const ch of text.value) {
    if (map.has(ch)) list.push(map.get(ch))
  }
  return list
})
const inlinePluginCount = computed(() => inlinePlugins.value.length)
const tokenComments = ref(new Map())
const textBlocks = ref([])
const openBlockId = ref('')
const blockCopied = ref(false)
let textBlockSeq = 0
let blockCopiedTimer = null
const sending = ref(false)
const uploading = ref(0)
const localError = ref('')
const notice = ref('')
const menu = ref('')
const textarea = ref(null)
const fileInput = ref(null)
const modelButton = ref(null)
const dragging = ref(false)
const showTodo = ref(false)
const contextMenu = ref(null)
const contextOpen = ref(false)
const contextCompacting = ref(false)
const expanded = ref(false)
const canExpand = ref(false)
const showTasks = ref(false)
const openTaskId = ref('')
const taskClock = ref(Date.now())
let taskTimer = null
const slashQuery = ref('')
const slashActive = ref(0)
let caretPos = 0
const mentionStart = ref(-1)
const mentionQuery = ref('')
const mentionActive = ref(0)
const mentionItems = ref([])
const mentionLoading = ref(false)
const historyIndex = ref(-1)
const historyDraft = ref('')
let mentionTimer = null
let mentionSerial = 0
let saveTimer = null
let activeDraft = null
let suppressDictation = false
let noticeTimer = null
let localErrorTimer = null
const TIMEOUT_ERROR = /超时|timeout|abort/i
function clearTimeoutError() {
  if (localError.value && TIMEOUT_ERROR.test(localError.value)) localError.value = ''
}
watch(localError, value => {
  clearTimeout(localErrorTimer)
  localErrorTimer = null
  if (!value || !TIMEOUT_ERROR.test(value)) return
  localErrorTimer = setTimeout(() => {
    localErrorTimer = null
    if (localError.value === value) localError.value = ''
  }, 6000)
})
watch(() => [store.busy, store.streaming, store.messages.length], () => { clearTimeoutError() })

const connected = computed(() => Boolean(store.status?.authenticated))
const kernelLabel = computed(() => {
  if (!props.draftMode && props.session?.source === 'opencode') return 'AI'
  if (!props.draftMode && props.session?.source === 'kimi') return 'Kimi'
  return store.kernelLabel || 'Kimi'
})
const isKimiKernel = computed(() => (props.draftMode ? store.kernelMode === 'kimi' : props.session?.source === 'kimi'))
const draftSynced = computed(() => {
  if (!props.draftMode) return false
  if (store.draft.active) return store.draft.owner === props.draftOwner
  if (props.pendingSessionId && String(store.sessionId || '') === String(props.pendingSessionId)) return true
  return Boolean(store.sessionId) && store.draft.owner === props.draftOwner
})
const sessionSynced = computed(() => {
  if (props.draftMode) return draftSynced.value
  if (!props.session) return false
  const expected = String(props.session.source_session_id || '')
  if (!expected) return false
  return props.session.source === store.kernelSource && expected === String(store.sessionId || '')
})
const writable = computed(() => !props.disabled && connected.value && (props.draftMode ? sessionSynced.value : (sessionSynced.value && props.session?.agent_kind === 'main')))
const reason = computed(() => {
  if (props.disabled) return '从备份导入的历史对话，仅可查看'
  if (!connected.value) return store.status?.connected ? `${kernelLabel.value} 需要配置` : (store.status?.error || `${kernelLabel.value} 本地服务未启动`)
  if (props.draftMode) return sessionSynced.value ? '' : '正在恢复新对话…'
  if (!props.session) return `先选择一条 ${kernelLabel.value} 对话`
  if (props.session.source !== store.kernelSource) return '正在切换对话…'
  if (!sessionSynced.value) return '正在切换对话…'
  if (props.session.agent_kind !== 'main') return '子会话只读'
  return ''
})
const isBusy = computed(() => sessionSynced.value && (Boolean(store.prompts.active) || store.busy))
const attachments = computed(() => store.attachments || [])
const liveAgent = computed(() => {
  const agent = store.agent
  const session = String(props.session?.source_session_id || '')
  return agent && session && agent.session_id === session ? agent : null
})
const liveModel = computed(() => liveAgent.value?.model || '')
const modelId = computed(() => props.draftMode ? store.draft.model : (liveModel.value || props.session?.model || ''))
const thinking = computed(() => props.draftMode ? store.draft.thinking : (liveAgent.value?.thinking || ''))
const permissionMode = computed(() => props.draftMode ? store.draft.permissionMode : (liveAgent.value?.permission_mode || ''))
const planMode = computed(() => props.draftMode ? store.draft.planMode : Boolean(liveAgent.value?.plan_mode))
const swarmMode = computed(() => props.draftMode ? store.draft.swarmMode : Boolean(liveAgent.value?.swarm_mode))
const activeModel = computed(() => store.models.find(model => model.model === modelId.value)
  || (!modelId.value ? (store.kernelDefault || null) : null)
  || null)
const modelLabel = computed(() => activeModel.value?.display_name || modelId.value || activeModel.value?.model || '未加载模型')
// OpenCode 会话未指定 variant（'default'）时展示模型自带的默认档位，是什么就显示什么。
const effectiveThinking = computed(() => thinking.value || activeModel.value?.default_effort || '')
const modeLabel = computed(() => ({ manual: '请求批准', yolo: '帮我批准', auto: '完全访问' })[permissionMode.value || 'auto'] || '完全访问')
const effectivePermission = computed(() => permissionMode.value || 'auto')
const todoItems = computed(() => sessionSynced.value && Array.isArray(store.state.todo) ? store.state.todo : [])
const todoDone = computed(() => todoItems.value.filter(item => item.status === 'done').length)
const bgTasks = computed(() => sessionSynced.value && Array.isArray(store.backgroundTasks) ? store.backgroundTasks : [])
const thinkingLabel = computed(() => {
  const value = String(effectiveThinking.value || '')
  if (!value) return ''
  return value.length <= 4 ? value.charAt(0).toUpperCase() + value.slice(1) : value
})
const isMac = computed(() => /Mac|iPhone|iPad/.test(navigator.platform || ''))
const canSteer = computed(() => sessionSynced.value && Boolean(store.prompts.active))
const contextSummary = ref(null)
const contextSummaryTokens = computed(() => {
  const tokens = contextSummary.value?.tokens
  return tokens && typeof tokens === 'object' ? tokens : null
})
const contextTokens = computed(() => Number(contextSummaryTokens.value?.used ?? (sessionSynced.value ? store.state?.context?.tokens : 0)) || 0)
const contextMax = computed(() => Number(contextSummaryTokens.value?.max ?? (sessionSynced.value ? store.state?.context?.max : 0)) || Number(activeModel.value?.max_context_size) || 0)
const contextRatio = computed(() => (contextMax.value > 0 ? Math.min(1, contextTokens.value / contextMax.value) : 0))
const contextPct = computed(() => Math.round(contextRatio.value * 100))
const contextRingStyle = computed(() => ({ '--ring-fill': `${Math.min(100, Math.max(2, contextRatio.value * 100))}%` }))
const contextTip = computed(() => {
  if (!contextMax.value) return '上下文'
  const short = value => {
    const size = Math.max(0, Number(value) || 0)
    if (size >= 1000000) return `${(size / 1000000).toFixed(2).replace(/\.?0+$/, '')}M`
    if (size >= 1000) return `${(size / 1000).toFixed(1).replace(/\.?0+$/, '')}k`
    return String(Math.round(size))
  }
  return `使用 ${short(contextTokens.value)} / ${short(contextMax.value)} tokens (${contextPct.value}%)`
})
const contextSessionId = computed(() => props.draftMode ? '' : String(props.session?.source_session_id || ''))
const contextAgentId = computed(() => 'main')
const canCompactContext = computed(() => Boolean(contextSessionId.value) && !props.draftMode && !store.busy)
let contextSummarySerial = 0
let contextSummaryTimer = null
async function loadContextSummary() {
  const request = ++contextSummarySerial
  if (!contextSessionId.value || !store.api?.contextSummary) {
    contextSummary.value = null
    return
  }
  try {
    const data = await store.api.contextSummary(contextSessionId.value, contextAgentId.value)
    if (request !== contextSummarySerial) return
    contextSummary.value = data && typeof data === 'object' ? data : null
  } catch {
    if (request === contextSummarySerial) contextSummary.value = null
  }
}
function scheduleContextSummary() {
  if (contextSummaryTimer) clearTimeout(contextSummaryTimer)
  contextSummaryTimer = setTimeout(() => { contextSummaryTimer = null; loadContextSummary() }, 120)
}
watch(contextSessionId, () => { contextSummary.value = null })
watch([contextSessionId, () => modelId.value, () => store.busy, () => store.state.turns?.length, contextOpen], scheduleContextSummary, { immediate: true })
const queueCount = computed(() => sessionSynced.value && Array.isArray(store.prompts.queued) ? store.prompts.queued.length : 0)
const scope = computed(() => props.draftMode ? 'draft' : (props.session?.source_session_id || props.session?.id || 'none'))
const draftStorageKey = computed(() => `${props.projectId}:${draftKernel.value}:${scope.value}`)
const workspaceRoot = computed(() => props.draftMode ? store.draft.cwd : (props.session?.cwd || ''))
const rootOptions = computed(() => props.roots.length ? props.roots : (workspaceRoot.value ? [workspaceRoot.value] : []))

const BUILTINS = [
  { type: 'command', id: 'plan', name: 'plan', description: '开启或退出 Plan 模式', kimiOnly: true },
  { type: 'command', id: 'model', name: 'model', description: '切换模型与思考强度' },
  { type: 'command', id: 'permission', name: 'permission', description: '切换权限模式' },
  { type: 'command', id: 'compact', name: 'compact', description: '压缩当前上下文' },
  { type: 'command', id: 'fork', name: 'fork', description: '分叉这段对话' },
  { type: 'command', id: 'undo', name: 'undo', description: '撤销上一轮' }
]

const skillItems = computed(() => (store.skills || []).map(skill => ({
  type: 'skill',
  id: skill.name,
  name: skill.name,
  description: skill.description || '',
  source: skill.source || ''
})))

const slashItems = computed(() => {
  const needle = slashQuery.value.trim().toLowerCase()
  const builtins = BUILTINS.filter(item => !item.kimiOnly || isKimiKernel.value)
  const rows = [...builtins, ...skillItems.value]
  if (!needle) return rows.slice(0, 60)
  return rows.filter(item => item.name.toLowerCase().includes(needle) || item.description.toLowerCase().includes(needle)).slice(0, 80)
})

const permissionOptions = [
  { id: 'manual', label: '请求批准', hint: '编辑外部文件和使用互联网时始终询问' },
  { id: 'yolo', label: '帮我批准', hint: '仅对检测到的风险操作请求批准' },
  { id: 'auto', label: '完全访问权限', hint: '可不受限制地访问互联网和你电脑上的任何文件', danger: true }
]

function notify(message) {
  notice.value = message
  clearTimeout(noticeTimer)
  noticeTimer = setTimeout(() => { notice.value = '' }, 2600)
}

const COMPOSER_MAX_HEIGHT = 220
function resize() {
  const element = textarea.value
  if (!element) return
  element.style.height = 'auto'
  const contentHeight = element.scrollHeight
  canExpand.value = contentHeight > COMPOSER_MAX_HEIGHT + 1
  if (expanded.value && !text.value) expanded.value = false
  if (expanded.value) {
    element.style.height = '100%'
    return
  }
  element.style.height = `${Math.min(COMPOSER_MAX_HEIGHT, Math.max(44, contentHeight))}px`
}
function toggleExpanded() {
  if (!expanded.value && !canExpand.value) return
  expanded.value = !expanded.value
  nextTick(() => {
    const element = textarea.value
    if (!element) return
    resize()
    if (expanded.value) element.scrollTop = 0
    element.focus()
  })
}
watch(expanded, value => emit('expand', value))

function focus() {
  nextTick(() => textarea.value?.focus())
}

function syncCaret() {
  const element = textarea.value
  if (!element) return
  caretPos = readEditorSelection(element).start
}

function setCaret(position) {
  caretPos = Math.max(0, Number(position) || 0)
  nextTick(() => {
    const element = textarea.value
    if (!element) return
    syncEditorDomNow()
    element.focus()
    setEditorSelection(element, caretPos, caretPos)
    updateSlash()
    updateMention()
  })
}

function updateSlash() {
  const element = textarea.value
  const position = element ? readEditorSelection(element).start : caretPos
  caretPos = position
  const token = slashTokenAt(text.value, position)
  if (token) {
    if (slashQuery.value !== token.query) {
      slashQuery.value = token.query
      slashActive.value = 0
    }
    menu.value = 'slash'
    return
  }
  if (menu.value === 'slash') menu.value = ''
}

function onCaretChange(event) {
  if (event?.key === 'Escape') return
  syncCaret()
  updateSlash()
  updateMention()
}

function updateMention() {
  if (menu.value === 'slash') return
  const element = textarea.value
  if (!element) return
  const position = element ? readEditorSelection(element).start : caretPos
  const before = text.value.slice(0, position)
  const match = /(?:^|\s)@([^\s@]*)$/.exec(before)
  if (!match) {
    mentionStart.value = -1
    if (menu.value === 'mention') menu.value = ''
    return
  }
  mentionStart.value = before.lastIndexOf('@')
  mentionQuery.value = match[1]
  menu.value = 'mention'
  mentionActive.value = 0
  scheduleMention()
}

function scheduleMention() {
  clearTimeout(mentionTimer)
  mentionTimer = setTimeout(searchMentions, 140)
}

async function searchMentions() {
  const root = workspaceRoot.value
  if (!root || !store.api) { mentionItems.value = []; return }
  const serial = ++mentionSerial
  mentionLoading.value = true
  try {
    const result = await store.api.suggestFiles({ workspace: root, query: mentionQuery.value, limit: 30 })
    if (serial !== mentionSerial) return
    mentionItems.value = Array.isArray(result?.items) ? result.items : []
  } catch {
    if (serial === mentionSerial) mentionItems.value = []
  } finally {
    if (serial === mentionSerial) mentionLoading.value = false
  }
}

function pickMention(item) {
  if (!item?.path) return
  const element = textarea.value
  const caret = element ? readEditorSelection(element).start : text.value.length
  const start = mentionStart.value >= 0 ? mentionStart.value : caret
  const inserted = `@${item.path}${item.kind === 'dir' ? '/' : ''}`
  text.value = `${text.value.slice(0, start)}${inserted} ${text.value.slice(caret)}`
  mentionStart.value = -1
  menu.value = ''
  setCaret(start + inserted.length + 1)
}

function activeSlashToken() {
  const element = textarea.value
  const position = element ? readEditorSelection(element).start : caretPos
  return slashTokenAt(text.value, position)
}

function completeSlash(item) {
  if (!item) return
  const token = activeSlashToken()
  if (!token) return
  const next = replaceSlashToken(text.value, token, item.name)
  text.value = next.value
  menu.value = ''
  setCaret(next.caret)
}

function removeSlashToken(token) {
  if (!token) return 0
  const before = text.value.slice(0, token.start)
  const after = text.value.slice(token.end)
  const next = `${before}${after}`.replace(/[ \t]{2,}/g, ' ').replace(/^[ \t]+/, '')
  const caret = Math.min(before.replace(/[ \t]+$/, '').length, next.length)
  text.value = next
  setCaret(caret)
  return caret
}

function appendMention(value) {
  const target = String(value || '').trim()
  if (!target) return
  const piece = `@${target} `
  text.value = text.value ? `${text.value.replace(/\s*$/, '')} ${piece}` : piece
  menu.value = ''
  nextTick(() => {
    resize()
    setCaret(text.value.length)
  })
}

function insertDictation(value) {
  const piece = String(value || '').trim()
  if (!piece) return
  const element = textarea.value
  const selRange = readEditorSelection(element)
  const start = selRange.start
  const end = selRange.end
  const before = text.value.slice(0, start)
  const after = text.value.slice(end)
  const lead = before && !/\s$/.test(before) ? ' ' : ''
  text.value = `${before}${lead}${piece}${after}`
  menu.value = ''
  nextTick(() => {
    resize()
    setCaret((before + lead + piece).length)
  })
}

const voiceAnchor = ref(null)

function commitDictation(value) {
  if (suppressDictation) {
    suppressDictation = false
    return
  }
  const anchor = voiceAnchor.value
  const piece = String(value || '').trim()
  if (!anchor) {
    if (piece) insertDictation(piece)
    return
  }
  if (!piece) return
  const before = text.value.slice(0, anchor.start)
  const after = text.value.slice(anchor.end)
  const lead = before && !/\s$/.test(before) ? ' ' : ''
  const merged = `${lead}${piece}`
  text.value = `${before}${merged}${after}`
  anchor.end = anchor.start + merged.length
  nextTick(resize)
}

function clearDictation() {
  const anchor = voiceAnchor.value
  voiceAnchor.value = null
  if (!anchor) return
  text.value = text.value.slice(0, anchor.start) + text.value.slice(anchor.end)
  nextTick(() => {
    resize()
    setCaret(anchor.start)
  })
}

const {
  phase: voicePhase,
  elapsed: voiceElapsed,
  subscribeLevels: voiceSubscribeLevels,
  progress: voiceProgress,
  liveText: voiceLive,
  toggle: toggleVoice,
  cancel: cancelVoice,
  stop: stopVoice
} = useVoiceInput({
  onText: commitDictation,
  onError: message => notify(message),
  onCancel: clearDictation
})
const voiceClock = computed(() => `${Math.floor(voiceElapsed.value / 60)}:${String(voiceElapsed.value % 60).padStart(2, '0')}`)
const canSend = computed(() => writable.value && voicePhase.value === 'idle' && (Boolean(text.value.trim()) || textBlocks.value.length > 0 || attachments.value.length > 0 || inlinePluginCount.value > 0) && !sending.value && uploading.value === 0)
const voicePercent = computed(() => voiceProgress.value.total
  ? Math.max(1, Math.round((voiceProgress.value.received / voiceProgress.value.total) * 100))
  : 0)

watch(voicePhase, (next, previous) => {
  if (next === 'recording') {
    suppressDictation = false
    const element = textarea.value
    const caret = element ? readEditorSelection(element).start : text.value.length
    voiceAnchor.value = { start: caret, end: caret }
    liveSeen.value = 0
    return
  }
  if (previous === 'transcribing' && next === 'idle') {
    const anchor = voiceAnchor.value
    if (!anchor) return
    voiceAnchor.value = null
    nextTick(() => {
      resize()
      setCaret(anchor.end)
    })
  }
})

watch(voiceLive, (value, previous) => {
  liveSeen.value = Array.from(previous || '').length
  const anchor = voiceAnchor.value
  if (!anchor || voicePhase.value !== 'recording') return
  const before = text.value.slice(0, anchor.start)
  const after = text.value.slice(anchor.end)
  const lead = value && before && !/\s$/.test(before) ? ' ' : ''
  const merged = `${lead}${value}`
  text.value = `${before}${merged}${after}`
  anchor.end = anchor.start + merged.length
  nextTick(() => {
    resize()
    setCaret(anchor.end)
  })
})

function handleVoiceToggle() {
  if (voicePhase.value === 'recording') stopVoice()
  else toggleVoice()
}

const ghost = ref(null)
const liveSeen = ref(0)

const dictationGhost = computed(() => {
  const anchor = voiceAnchor.value
  if (!anchor) return { prefix: '', chars: [], suffix: '', styles: [] }
  const chars = Array.from(voiceLive.value || '')
  const windowSize = 24
  const cut = Math.max(0, chars.length - windowSize)
  const fresh = chars.slice(cut)
  const styles = fresh.map((_, index) => {
    const at = cut + index
    const weight = Math.round(((index + 1) / Math.max(1, fresh.length)) * 100)
    const delay = at >= liveSeen.value ? Math.min(360, (at - liveSeen.value) * 30) : 0
    return {
      color: `color-mix(in oklab, #2b7de9 ${weight}%, var(--bm-text-primary))`,
      animationDelay: `${delay}ms`
    }
  })
  return {
    prefix: text.value.slice(0, anchor.start) + chars.slice(0, cut).join(''),
    chars: fresh,
    suffix: text.value.slice(anchor.end),
    styles
  }
})

function syncGhost() {
  if (!ghost.value || !textarea.value) return
  ghost.value.scrollTop = textarea.value.scrollTop
}

async function sendVoice() {
  await stopVoice()
  await nextTick()
  await submit()
}

function appendText(value) {
  const piece = String(value || '').trim()
  if (!piece) return
  text.value = text.value ? `${text.value.replace(/\s*$/, '')}\n\n${piece}\n` : `${piece}\n`
  menu.value = ''
  nextTick(() => {
    resize()
    setCaret(text.value.length)
    focus()
  })
}

function allocCommentTokenChar() {
  for (let code = COMMENT_CHAR_MIN; code <= COMMENT_CHAR_MAX; code += 1) {
    const ch = String.fromCharCode(code)
    if (!text.value.includes(ch) && !tokenComments.value.has(ch)) return ch
  }
  return ''
}

function appendComment(value, body = '') {
  const quote = String(value || '').trim()
  if (!quote) return
  const ch = allocCommentTokenChar()
  if (!ch) return
  const comment = String(body || '').trim()
  const element = textarea.value
  const { start, end } = element ? readEditorSelection(element) : { start: text.value.length, end: text.value.length }
  const from = Math.max(0, Math.min(text.value.length, start))
  const to = Math.max(from, Math.min(text.value.length, end))
  const nextMap = new Map(tokenComments.value)
  nextMap.set(ch, { quote, comment })
  tokenComments.value = nextMap
  text.value = `${text.value.slice(0, from)}${ch}${text.value.slice(to)}`
  menu.value = ''
  syncEditorDomNow()
  scheduleSave()
  nextTick(() => { resize(); setCaret(from + 1); focus() })
}

function removeCommentToken(ch) {
  const index = text.value.indexOf(ch)
  if (index < 0) return
  text.value = `${text.value.slice(0, index)}${text.value.slice(index + 1)}`
  const nextMap = new Map(tokenComments.value)
  nextMap.delete(ch)
  tokenComments.value = nextMap
  syncEditorDomNow()
  menu.value = ''
  nextTick(() => { resize(); setCaret(index); focus() })
}

const activeBlock = computed(() => textBlocks.value.find(item => item.id === openBlockId.value) || null)
const activeBlockStats = computed(() => blockStats(activeBlock.value?.content || ''))
const activeBlockCharsLabel = computed(() => formatCharCount(activeBlockStats.value.chars))

function addPasteBlock(raw) {
  const block = makePasteBlock(raw)
  if (!block.content.trim()) return false
  textBlocks.value = [...textBlocks.value, { ...block, id: `tb-${Date.now()}-${++textBlockSeq}` }]
  scheduleSave()
  nextTick(() => { resize(); focus() })
  return true
}

function appendQuote(input = {}) {
  const block = makeQuoteBlock(input)
  if (!block.content.trim()) return
  textBlocks.value = [...textBlocks.value, { ...block, id: `tb-${Date.now()}-${++textBlockSeq}` }]
  menu.value = ''
  scheduleSave()
  nextTick(() => { resize(); focus() })
}

function removeTextBlock(id) {
  textBlocks.value = textBlocks.value.filter(item => item.id !== id)
  if (openBlockId.value === id) openBlockId.value = ''
  scheduleSave()
}

function onBlockModalKeydown(event) {
  if (event.key === 'Escape' && openBlockId.value) {
    event.preventDefault()
    openBlockId.value = ''
  }
}

watch(openBlockId, value => {
  if (blockCopiedTimer) { clearTimeout(blockCopiedTimer); blockCopiedTimer = null }
  blockCopied.value = false
  if (value) window.addEventListener('keydown', onBlockModalKeydown, true)
  else window.removeEventListener('keydown', onBlockModalKeydown, true)
})

function openTextBlock(id) {
  openBlockId.value = id
}

async function copyActiveBlock() {
  const value = activeBlock.value?.content || ''
  if (!value) return
  try {
    if (window.electronAPI?.writeClipboardText) await window.electronAPI.writeClipboardText(value)
    else await navigator.clipboard.writeText(value)
    blockCopied.value = true
    if (blockCopiedTimer) clearTimeout(blockCopiedTimer)
    blockCopiedTimer = setTimeout(() => { blockCopiedTimer = null; blockCopied.value = false }, 1800)
  } catch { /* 剪贴板不可用时忽略 */ }
}

// Undo in Kimi Code puts the withdrawn message back into the composer so it can
// be edited and sent again.
// ---- 行内插件 token 与 contenteditable 编辑器的纯 DOM 读写辅助（模型层 text 用单个 PUA 字符代表一个胶囊） ----
let composingText = false

function nodeModelLength(node) {
  if (!node) return 0
  if (node.nodeType === 3) return (node.nodeValue || '').length
  if (node.nodeType !== 1) return 0
  if (node.dataset?.tchar) return 1
  if (node.tagName === 'BR') return 1
  let sum = (node.tagName === 'DIV' || node.tagName === 'P') && node.previousSibling ? 1 : 0
  for (const child of node.childNodes) sum += nodeModelLength(child)
  return sum
}

function readNodeModelText(node) {
  if (!node) return ''
  if (node.nodeType === 3) return node.nodeValue || ''
  if (node.nodeType !== 1) return ''
  if (node.dataset?.tchar) return node.dataset.tchar
  if (node.tagName === 'BR') return '\n'
  let out = (node.tagName === 'DIV' || node.tagName === 'P') && node.previousSibling ? '\n' : ''
  for (const child of node.childNodes) out += readNodeModelText(child)
  return out
}

function readEditorText(element) {
  if (!element) return ''
  let out = ''
  for (const child of element.childNodes) out += readNodeModelText(child)
  return out
}

function readPointOffset(element, targetNode, targetOffset) {
  if (!element || !targetNode || !element.contains(targetNode)) return null
  const locate = current => {
    if (targetNode === current) {
      let s = 0
      const count = Math.min(targetOffset, current.childNodes.length)
      for (let i = 0; i < count; i += 1) s += nodeModelLength(current.childNodes[i])
      return s
    }
    let s = 0
    for (const child of current.childNodes) {
      if (child === targetNode || child.contains?.(targetNode)) {
        if (child.nodeType === 1 && child.dataset?.tchar) {
          if (targetNode === child && targetOffset === 0) return s
          return targetNode === child ? s + 1 : s
        }
        if (child.nodeType === 3) return s + Math.min(targetOffset, (child.nodeValue || '').length)
        const inner = locate(child)
        return inner == null ? null : s + inner
      }
      s += nodeModelLength(child)
    }
    return null
  }
  return locate(element)
}

function readEditorSelection(element) {
  const fallback = Math.max(0, Math.min(text.value.length, Number(caretPos) || 0))
  if (!element) return { start: fallback, end: fallback }
  const sel = window.getSelection()
  if (!sel || sel.rangeCount === 0 || !sel.anchorNode || !sel.focusNode || !element.contains(sel.anchorNode) || !element.contains(sel.focusNode)) {
    return { start: fallback, end: fallback }
  }
  const a = readPointOffset(element, sel.anchorNode, sel.anchorOffset)
  const b = readPointOffset(element, sel.focusNode, sel.focusOffset)
  if (a == null || b == null) return { start: fallback, end: fallback }
  return { start: Math.min(a, b), end: Math.max(a, b) }
}

function pointAtEditorOffset(element, targetOffset) {
  const total = readEditorText(element).length
  let remaining = Math.max(0, Math.min(Number(targetOffset) || 0, total))
  let prevBoundary = { node: element, offset: 0 }
  const children = [...element.childNodes]
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i]
    const len = nodeModelLength(child)
    prevBoundary = { node: element, offset: i }
    if (child.nodeType === 3) {
      if (remaining <= (child.nodeValue || '').length) return { node: child, offset: remaining }
      remaining -= (child.nodeValue || '').length
    } else {
      if (remaining === 0) return { node: element, offset: i }
      if (remaining < len) {
        const inner = pointAtEditorOffset(child, remaining)
        if (inner) return inner
      }
      remaining -= len
    }
  }
  return { node: element, offset: element.childNodes.length }
}

function setEditorSelection(element, start, end = start) {
  if (!element) return
  const max = readEditorText(element).length
  const a = Math.max(0, Math.min(max, Number(start) || 0))
  const b = Math.max(0, Math.min(max, Number(end) || 0))
  const p1 = pointAtEditorOffset(element, a)
  const p2 = pointAtEditorOffset(element, b)
  const sel = window.getSelection()
  if (!sel || !p1 || !p2) return
  try {
    const range = document.createRange()
    range.setStart(p1.node, p1.offset)
    range.setEnd(p2.node, p2.offset)
    sel.removeAllRanges()
    sel.addRange(range)
  } catch { /* ignore detached nodes */ }
}

function buildInlinePluginChip(ch) {
  const info = tokenPlugins.value.get(ch) || { label: '插件' }
  const label = String(info.label || info.packageName || '插件')
  const span = document.createElement('span')
  span.className = 'bp-kimi-inline-plugin'
  span.setAttribute('contenteditable', 'false')
  span.dataset.tchar = ch
  span.title = info.shortDescription ? `${label} · ${info.shortDescription}` : `已插入插件：${label}`

  const iconWrap = document.createElement('span')
  iconWrap.className = 'bp-kimi-inline-plugin-icon'
  render(h(PluginGlyph, { icon: info.icon || '', kind: pluginGlyphKind(info.packageName || label), size: 16 }), iconWrap)
  span.appendChild(iconWrap)

  const name = document.createElement('span')
  name.className = 'bp-kimi-inline-plugin-name'
  name.textContent = label
  span.appendChild(name)

  const remove = document.createElement('span')
  remove.className = 'bp-kimi-inline-plugin-x'
  remove.setAttribute('data-remove-token', '1')
  remove.setAttribute('role', 'button')
  remove.setAttribute('aria-label', `移除插件 ${label}`)
  remove.textContent = '×'
  span.appendChild(remove)
  return span
}

function buildInlineCommentChip(ch) {
  const info = tokenComments.value.get(ch) || { quote: '', comment: '' }
  const host = document.createElement('span')
  host.className = 'bp-kimi-inline-comment'
  host.setAttribute('contenteditable', 'false')
  host.dataset.tchar = ch
  render(h(KimiCommentChip, {
    quote: info.quote,
    comment: info.comment,
    variant: 'inline',
    removable: true,
    onRemove: () => removeCommentToken(ch)
  }), host)
  return host
}

function syncEditorDomNow() {
  const element = textarea.value
  if (!element || composingText) return
  for (const slot of element.querySelectorAll('.bp-kimi-inline-plugin-icon')) {
    try { render(null, slot) } catch { /* ignore unmount */ }
  }
  for (const slot of element.querySelectorAll('.bp-kimi-inline-comment')) {
    try { render(null, slot) } catch { /* ignore unmount */ }
  }
  element.replaceChildren()
  const map = tokenPlugins.value
  const value = String(text.value || '')
  let buffer = ''
  const flushText = () => {
    if (buffer) { element.appendChild(document.createTextNode(buffer)); buffer = '' }
  }
  for (const ch of value) {
    if (isPluginTokenChar(ch) && map.has(ch)) {
      flushText()
      element.appendChild(buildInlinePluginChip(ch))
    } else if (isCommentTokenChar(ch)) {
      if (tokenComments.value.has(ch)) {
        flushText()
        element.appendChild(buildInlineCommentChip(ch))
      }
    } else {
      buffer += ch
    }
  }
  flushText()
}

function pruneTokenMap(value) {
  if (tokenPlugins.value.size) {
    const next = new Map()
    let changed = false
    for (const [ch, info] of tokenPlugins.value) {
      if (value.includes(ch)) next.set(ch, info)
      else changed = true
    }
    if (changed) tokenPlugins.value = next
  }
  if (tokenComments.value.size) {
    const next = new Map()
    for (const [ch, info] of tokenComments.value) {
      if (value.includes(ch)) next.set(ch, info)
    }
    if (next.size !== tokenComments.value.size) tokenComments.value = next
  }
}

function allocTokenChar() {
  for (let code = 0xe000; code <= 0xe1ff; code += 1) {
    const ch = String.fromCharCode(code)
    if (!text.value.includes(ch) && !tokenPlugins.value.has(ch)) return ch
  }
  return ''
}

function resolvePluginInfo(label, hint = null) {
  const clean = String(label || '').trim()
  const catalogHit = (plusPlugins.value || []).find(p => p.label === clean || p.packageName === clean)
  const source = hint && (hint.label === clean || hint.packageName === clean) ? hint : (catalogHit || hint || {})
  const resolvedLabel = String(source.label || clean || '插件')
  return {
    packageName: String(source.packageName || clean || resolvedLabel),
    label: resolvedLabel,
    shortDescription: String(source.shortDescription || ''),
    icon: String(source.icon || '')
  }
}

// 把含 {{plugin:名称}} 的外部字符串转成编辑器 PUA 表示并登记插件信息（用于恢复草稿/撤回/历史/重试）。
function ingestMarkersIntoEditor(rawText, hintPlugins = []) {
  const hints = Array.isArray(hintPlugins) ? hintPlugins : []
  const nextMap = new Map(tokenPlugins.value)
  const used = new Set([...String(rawText || '')])
  const alloc = () => {
    for (let code = 0xe000; code <= 0xe1ff; code += 1) {
      const c = String.fromCharCode(code)
      if (!used.has(c) && !nextMap.has(c)) { used.add(c); return c }
    }
    return ''
  }
  const converted = markersToEditorText(String(rawText || ''), label => {
    const ch = alloc()
    if (ch) {
      const hint = hints.find(h => String(h?.label || '') === label || String(h?.packageName || '') === label)
      nextMap.set(ch, resolvePluginInfo(label, hint))
    }
    return ch
  })
  tokenPlugins.value = nextMap
  return converted.value
}

function removeInlineToken(ch) {
  const index = text.value.indexOf(ch)
  if (index < 0) return
  text.value = `${text.value.slice(0, index)}${text.value.slice(index + 1)}`
  const nextMap = new Map(tokenPlugins.value)
  nextMap.delete(ch)
  tokenPlugins.value = nextMap
  syncEditorDomNow()
  menu.value = ''
  nextTick(() => {
    resize()
    setCaret(index)
    focus()
  })
}

function onEditorMouseDown(event) {
  if (event.target?.closest?.('.bp-kimi-inline-comment button')) { event.preventDefault(); return }
  const removeBtn = event.target?.closest?.('[data-remove-token]')
  if (!removeBtn) return
  event.preventDefault()
  event.stopPropagation()
  const ch = removeBtn.closest('[data-tchar]')?.dataset?.tchar || ''
  if (ch) removeInlineToken(ch)
}

function onEditorInput() {
  const element = textarea.value
  if (!element || composingText) return
  const value = readEditorText(element)
  pruneTokenMap(value)
  text.value = value
  syncCaret()
  if (element.querySelector('div, p, br')) {
    nextTick(() => {
      if (textarea.value && !composingText && readEditorText(textarea.value) === value) syncEditorDomNow()
    })
  }
  if (!value && element.childNodes.length) {
    nextTick(() => {
      if (textarea.value && readEditorText(textarea.value) === '' && textarea.value.childNodes.length && !text.value) textarea.value.replaceChildren()
    })
  }
}

function onCompositionStart() {
  composingText = true
}

function onCompositionEnd() {
  composingText = false
  onEditorInput()
}

function insertPlainAtCaret(value) {
  const element = textarea.value
  if (!element) return
  const textToInsert = String(value || '')
  if (!textToInsert) return
  element.focus()
  if (textToInsert.includes('\n')) {
    // Chromium 的 insertText 遇 \n 会生成 <div> 块导致模型丢换行；直接插入带 pre-wrap 的纯文本节点保持单一 \n 字符。
    const { start, end } = readEditorSelection(element)
    const sel = window.getSelection()
    if (sel && sel.rangeCount) {
      try {
        sel.deleteFromDocument()
        const range = document.createRange()
        const point = pointAtEditorOffset(element, start)
        if (point) {
          range.setStart(point.node, point.offset)
          range.collapse(true)
          const node = document.createTextNode(textToInsert)
          range.insertNode(node)
          range.setStartAfter(node)
          range.collapse(true)
          sel.removeAllRanges()
          sel.addRange(range)
          onEditorInput()
          return
        }
      } catch { /* fall through */ }
    }
    text.value = `${text.value.slice(0, start)}${textToInsert}${text.value.slice(end)}`
    setCaret(start + textToInsert.length)
    return
  }
  const ok = document.execCommand('insertText', false, textToInsert)
  if (!ok) {
    const { start, end } = readEditorSelection(element)
    text.value = `${text.value.slice(0, start)}${textToInsert}${text.value.slice(end)}`
    setCaret(start + textToInsert.length)
  }
}

async function insertInlinePluginAtCaret(p) {
  if (!p) return
  let target = p
  if (!target.ready) {
    pluginBusyId.value = target.packageName
    plusPluginError.value = ''
    try {
      const res = await hubToolsApi.repairPlugin({ packageName: target.packageName })
      await loadPlusPlugins({ silent: true })
      if (res?.plugin?.ready || res?.ok) {
        target = { ...target, ...(res.plugin || {}), ready: true }
      } else {
        plusPluginError.value = res?.postinstall?.error || res?.plugin?.statusError || '插件未就绪，无法调用'
        return
      }
    } catch (failure) {
      plusPluginError.value = errorMessage(failure)
      return
    } finally {
      pluginBusyId.value = ''
    }
  }
  let ch = allocTokenChar()
  if (!ch) return
  const info = { packageName: target.packageName, label: target.label || target.packageName, shortDescription: target.shortDescription || '', icon: target.icon || '' }
  const nextMap = new Map(tokenPlugins.value)
  nextMap.set(ch, info)
  tokenPlugins.value = nextMap
  const element = textarea.value
  const { start, end } = element ? readEditorSelection(element) : { start: text.value.length, end: text.value.length }
  text.value = `${text.value.slice(0, start)}${ch}${text.value.slice(end)}`
  plusMenuOpen.value = false
  landingPluginMenuOpen.value = false
  plusPluginError.value = ''
  syncEditorDomNow()
  nextTick(() => {
    resize()
    setCaret(start + 1)
    focus()
    scheduleSave()
  })
}

function restoreDraft(draft = {}) {
  const incomingText = String(draft.text || '')
  const incomingAttachments = Array.isArray(draft.attachments) ? draft.attachments : []
  let baseText = incomingText
  if (!baseText.includes('{{plugin:') && draft.plugin && (draft.plugin.label || draft.plugin.packageName)) {
    baseText = `${formatPluginMarker(draft.plugin.label || draft.plugin.packageName)} ${baseText}`.trim()
  }
  const cleanedBase = stripExternalPluginChars(baseText)
  tokenPlugins.value = new Map()
  tokenComments.value = new Map()
  const usedCommentChars = new Set([...cleanedBase])
  const ingestedComments = ingestCommentSegments(cleanedBase, () => {
    for (let code = COMMENT_CHAR_MIN; code <= COMMENT_CHAR_MAX; code += 1) {
      const ch = String.fromCharCode(code)
      if (!usedCommentChars.has(ch)) { usedCommentChars.add(ch); return ch }
    }
    return ''
  })
  const nextComments = new Map()
  for (const item of ingestedComments.entries) nextComments.set(item.ch, { quote: item.quote, comment: item.comment })
  tokenComments.value = nextComments
  text.value = ingestMarkersIntoEditor(ingestedComments.text, [...(draft.plugins || []), ...(draft.plugin ? [draft.plugin] : [])])

  const merged = [...attachments.value]
  for (const item of incomingAttachments) {
    const fileId = String(item?.fileId || item?.file_id || '')
    if (!fileId || merged.some(existing => existing.fileId === fileId)) continue
    merged.push({
      fileId,
      name: String(item.name || '附件'),
      mediaType: String(item.mediaType || item.media_type || ''),
      size: Number(item.size) || 0,
      kind: String(item.kind || 'file'),
      previewUrl: String(item.previewUrl || item.src || '')
    })
  }
  store.attachments = merged
  menu.value = ''
  syncEditorDomNow()
  nextTick(() => {
    resize()
    setCaret(text.value.length)
    focus()
    scheduleSave()
  })
}

function restoreText(value) {
  restoreDraft({ text: String(value || '') })
}

defineExpose({ appendMention, appendText, appendQuote, appendComment, restoreText, restoreDraft, focus, flushDraft: () => saveDraftSnapshot(true) })
function toggleContext() {
  menu.value = ''
  contextOpen.value = !contextOpen.value
}

async function compactContext() {
  if (store.busy) { notify('正在运行中，无法压缩上下文'); return }
  if (contextCompacting.value || !canCompactContext.value) return
  contextCompacting.value = true
  try {
    await store.compact()
    notify('已开始压缩上下文')
    contextOpen.value = false
  } catch (failure) {
    localError.value = errorMessage(failure)
    emit('error', localError.value)
  } finally {
    contextCompacting.value = false
  }
}

function pickSlash(item) {
  if (!item) return
  const token = activeSlashToken()
  menu.value = ''
  if (item.type === 'skill') {
    if (!token) return
    const next = replaceSlashToken(text.value, token, item.name)
    text.value = next.value
    setCaret(next.caret)
    return
  }
  const before = token ? text.value.slice(0, token.start) : ''
  const after = token ? text.value.slice(token.end) : ''
  const inline = Boolean(token && `${before}${after}`.trim())
  if (inline) removeSlashToken(token)
  else text.value = ''
  runCommand(item.id, { clear: !inline })
}

async function runCommand(id, options = {}) {
  if (options.clear !== false) text.value = ''
  if (id === 'model') { menu.value = 'model'; return }
  if (id === 'permission') { menu.value = 'mode'; return }
  if (id === 'plan') { if (isKimiKernel.value) await toggleMode('plan_mode', !planMode.value); return }
  if (id === 'compact') {
    if (store.busy) { notify('正在运行中，无法压缩上下文'); return }
    try { await store.compact(); notify('已开始压缩上下文') } catch (failure) { localError.value = errorMessage(failure) }
    return
  }
  if (id === 'undo') {
    if (store.busy) { notify('正在运行中，无法撤回'); return }
    try {
      const result = await store.undo()
      restoreDraft(result?.restoredDraft || { text: result?.restoredText })
      emit('sent', { undo: true })
    } catch (failure) { localError.value = errorMessage(failure) }
    return
  }
  if (id === 'fork') { emit('fork'); return }
}

async function toggleMode(key, value) {
  try { await store.updateMode({ [key]: value }) } catch (failure) { localError.value = errorMessage(failure) }
}

async function setPermission(id) {
  try { await store.updateMode({ permission_mode: id }) } catch (failure) { localError.value = errorMessage(failure) }
}

async function pickModel(id) {
  try {
    const model = store.models.find(item => item.model === id)
    const efforts = Array.isArray(model?.support_efforts) ? model.support_efforts : []
    const patch = { model: id }
    if (efforts.length) {
      patch.thinking = efforts.includes(thinking.value) ? thinking.value : (model.default_effort || efforts[0])
    }
    await store.updateMode(patch)
  } catch (failure) { localError.value = errorMessage(failure) }
}

async function pickThinking(level) {
  try { await store.updateMode({ thinking: level }) } catch (failure) { localError.value = errorMessage(failure) }
}

async function changeRoot(event) {
  const root = event.target.value
  store.draft.cwd = root
  try {
    await store.ensureWorkspace(root)
    await store.loadSkills('')
  } catch { /* 目录暂不可用时仍可发送，创建会话会给出错误 */ }
}

function matchesSkill() {
  const invocation = extractSkillInvocation(text.value, store.skills || [])
  return invocation ? invocation.skill : null
}

async function submit(options = {}) {
  if (!canSend.value) return
  sending.value = true
  try {
    const prevText = text.value
    const prevPlugins = new Map(tokenPlugins.value)
    const prevComments = new Map(tokenComments.value)
    const expandPluginTokens = value => expandEditorTokens(value, ch => tokenPlugins.value.get(ch)?.label || '')
    const hasComments = [...text.value].some(ch => isCommentTokenChar(ch) && tokenComments.value.has(ch))
    const original = stripExternalCommentChars(expandPluginTokens(text.value)).trim()
    const commentBody = hasComments ? buildCommentMessage(text.value, ch => tokenComments.value.get(ch), expandPluginTokens) : ''
    const sentBlocks = [...textBlocks.value]
    const pluginItems = []
    const seenPluginKeys = new Set()
    for (const ch of text.value) {
      const info = tokenPlugins.value.get(ch)
      if (!info) continue
      const key = String(info.packageName || info.label)
      if (seenPluginKeys.has(key)) continue
      seenPluginKeys.add(key)
      pluginItems.push({ packageName: info.packageName || info.label, label: info.label, ...(info.icon ? { icon: info.icon } : {}) })
    }
    const activePlugin = pluginItems[0] || null
    if (!original && !commentBody && !sentBlocks.length && !attachments.value.length && !activePlugin) return
    localError.value = ''
    const command = !hasComments && !sentBlocks.length && /^\/(plan|model|permission|compact|fork|undo)\s*$/.exec(original)
    if (command) { await runCommand(command[1]); return }
    const invocation = hasComments || sentBlocks.length ? null : extractSkillInvocation(original, store.skills || [])
    const skill = invocation
      ? {
          name: invocation.skill.name,
          args: `${original.slice(0, invocation.start)}${original.slice(invocation.end)}`.trim() ? original : ''
        }
      : null
    const blocksPrompt = sentBlocks.map(block => block.promptText || block.content).filter(Boolean).join('\n\n')
    const composed = [blocksPrompt, original].filter(Boolean).join('\n\n')
    const plainOnly = stripPluginMarkers(original).trim()
    const effectiveText = plainOnly ? original : (activePlugin ? `${original ? `${original}\n` : ''}请使用选中的插件「${activePlugin.label}」协助我。` : original)
    const submission = hasComments
      ? [blocksPrompt, commentBody].filter(Boolean).join('\n\n')
      : (invocation ? invocation.text : composed) || effectiveText
    const steer = isBusy.value && canSteer.value && !options.queue
    clearTimeout(saveTimer)
    text.value = ''
    tokenPlugins.value = new Map()
    tokenComments.value = new Map()
    textBlocks.value = []
    openBlockId.value = ''
    historyIndex.value = -1
    store.dropDraft(draftStorageKey.value)
    nextTick(() => { syncEditorDomNow(); resize() })
    try {
      const pluginPayload = activePlugin
        ? { packageName: activePlugin.packageName, label: activePlugin.label, ...(activePlugin.icon ? { icon: activePlugin.icon } : {}) }
        : undefined
      const result = await store.send({ text: submission, steer, skill, sessionId: props.draftMode ? '' : String(props.session?.source_session_id || ''), ...(pluginPayload ? { plugin: pluginPayload } : {}), ...(pluginItems.length ? { plugins: pluginItems } : {}) })
      store.pushHistory(hasComments ? submission : original)
      emit('sent', result)
      focus()
    } catch (failure) {
      if (!text.value) {
        tokenPlugins.value = prevPlugins
        tokenComments.value = prevComments
        text.value = prevText
        syncEditorDomNow()
      }
      if (!textBlocks.value.length) textBlocks.value = sentBlocks
      localError.value = errorMessage(failure)
      emit('error', localError.value, failure)
      nextTick(() => { resize(); focus() })
    }
  } finally {
    sending.value = false
  }
}

const plusMenuOpen = ref(false)
const plusPlugins = ref([])
const plusPluginsLoading = ref(false)
const plusPluginError = ref('')
const pluginBusyId = ref('')
const hubToolsApi = window.electronAPI?.hubTools || null

let plusLoadSeq = 0
let plusRefreshTimer = null
let unsubscribePlusHubChange = null

async function loadPlusPlugins({ silent = false } = {}) {
  if (!hubToolsApi?.pluginsOverview) { plusPlugins.value = []; return }
  const seq = ++plusLoadSeq
  if (!silent) {
    plusPluginsLoading.value = true
    plusPluginError.value = ''
  }
  try {
    const res = await hubToolsApi.pluginsOverview()
    if (seq !== plusLoadSeq) return
    const all = Array.isArray(res?.plugins) ? res.plugins : []
    const list = all.filter(p => !p.disabled)
    list.sort((a, b) => Number(b.ready) - Number(a.ready) || String(a.label || a.packageName).localeCompare(String(b.label || b.packageName)))
    plusPlugins.value = list
    if (tokenPlugins.value.size) {
      const nextMap = new Map()
      for (const [ch, info] of tokenPlugins.value) {
        const cur = all.find(p => p.packageName === info.packageName)
        if (cur && !cur.disabled) nextMap.set(ch, { ...info, label: cur.label || info.label, shortDescription: cur.shortDescription || '', icon: cur.icon || '' })
        else nextMap.set(ch, info)
      }
      tokenPlugins.value = nextMap
    }
    plusPluginError.value = ''
  } catch (failure) {
    if (seq !== plusLoadSeq) return
    if (!silent || !plusPlugins.value.length) {
      plusPlugins.value = []
      plusPluginError.value = errorMessage(failure)
    }
  } finally {
    if (seq === plusLoadSeq) plusPluginsLoading.value = false
  }
}

function schedulePlusPluginsRefresh() {
  clearTimeout(plusRefreshTimer)
  plusRefreshTimer = setTimeout(() => {
    plusRefreshTimer = null
    loadPlusPlugins({ silent: true }).catch(() => {})
  }, 250)
}

function togglePlusMenu() {
  plusMenuOpen.value = !plusMenuOpen.value
  plusPluginError.value = ''
  if (plusMenuOpen.value) {
    menu.value = ''
    folderMenuOpen.value = false
    showTodo.value = false
    showTasks.value = false
    loadPlusPlugins({ silent: plusPlugins.value.length > 0 })
  }
}

async function choosePlusPlugin(p) {
  if (!p || pluginBusyId.value) return
  await insertInlinePluginAtCaret(p)
}

function browsePlugins(scope) {
  plusMenuOpen.value = false
  landingPluginMenuOpen.value = false
  emit('browse-plugins', scope || 'installed')
}

const landingPluginMenuOpen = ref(false)
const landingPluginMenuPos = ref({ left: 0, top: 0 })
const landingPluginMenuEl = ref(null)
const landingPluginBtnRef = ref(null)

const landingPluginTiles = computed(() => {
  return ['pdf', 'excel', 'word'].map(kind => {
    const hit = plusPlugins.value.find(p => pluginGlyphKind(p.packageName || p.label) === kind)
    return { kind, icon: hit?.icon || '', packageName: hit?.packageName || '' }
  })
})

function onLandingPluginWindowResize() {
  landingPluginMenuOpen.value = false
  folderMenuOpen.value = false
  resize()
}

function positionLandingPluginMenu() {
  const btn = landingPluginBtnRef.value
  if (!btn) return
  const rect = btn.getBoundingClientRect()
  const bar = btn.closest('.bp-kimi-hub-landing-bar')
  const anchor = (bar || btn).getBoundingClientRect()
  const width = 250
  const menuHeight = landingPluginMenuEl.value?.offsetHeight || 312
  const gap = 6
  const belowTop = anchor.bottom + gap
  const fitsBelow = belowTop + menuHeight <= window.innerHeight - 8
  const rawTop = fitsBelow ? belowTop : anchor.top - gap - menuHeight
  const top = Math.max(8, Math.min(window.innerHeight - menuHeight - 8, rawTop))
  landingPluginMenuPos.value = {
    left: Math.round(Math.max(8, Math.min(window.innerWidth - width - 8, rect.left - 14))),
    top: Math.round(top)
  }
}

function toggleLandingPluginMenu() {
  if (!props.hubMode || !props.draftMode) return
  if (landingPluginMenuOpen.value) { landingPluginMenuOpen.value = false; return }
  landingPluginMenuOpen.value = true
  plusMenuOpen.value = false
  folderMenuOpen.value = false
  menu.value = ''
  showTodo.value = false
  showTasks.value = false
  positionLandingPluginMenu()
  nextTick(positionLandingPluginMenu)
  loadPlusPlugins({ silent: plusPlugins.value.length > 0 }).then(() => {
    if (landingPluginMenuOpen.value) nextTick(positionLandingPluginMenu)
  }).catch(() => {})
}

const folderMenuOpen = ref(false)
const folderMenuBtnRef = ref(null)
const folderMenuEl = ref(null)
const folderMenuPos = ref({ left: 0, top: 0 })
const recentHubProjects = ref([])
let recentHubProjectsSeq = 0
const hubDefaultCwd = ref('')
const boundFolder = computed(() => (props.hubMode && props.draftMode ? String(store.draft.boundFolder || '') : ''))
const boundFolderName = computed(() => folderLabelOf(boundFolder.value))

function stripDirSlash(p) {
  const s = String(p || '').trim()
  return s === '/' ? s : s.replace(/\/+$/, '')
}
function folderLabelOf(p) {
  const s = stripDirSlash(p)
  return s.split('/').filter(Boolean).pop() || s || ''
}
async function loadHubDefaultCwd() {
  if (!hubToolsApi?.overview) return ''
  try {
    const res = await hubToolsApi.overview()
    hubDefaultCwd.value = String(res?.workspaceDir || '')
  } catch { /* ignore */ }
  return hubDefaultCwd.value
}
function recentProjectIdOrder() {
  try {
    const parsed = JSON.parse(localStorage.getItem('bongproject:recent-projects') || '[]')
    return Array.isArray(parsed) ? parsed.map(Number).filter(id => Number.isSafeInteger(id) && id > 0) : []
  } catch { return [] }
}
async function loadRecentHubProjects() {
  const seq = ++recentHubProjectsSeq
  try {
    const api = window.electronAPI
    if (!api?.getProjects) { recentHubProjects.value = []; return }
    const all = await api.getProjects().catch(() => [])
    const list = (Array.isArray(all) ? all : []).filter(p => Number(p?.id) > 0)
    const byId = new Map(list.map(p => [Number(p.id), p]))
    const ordered = []
    for (const id of recentProjectIdOrder()) if (byId.has(id) && !ordered.includes(byId.get(id))) ordered.push(byId.get(id))
    const rest = [...list].sort((a, b) => Number(b.updated_at || 0) - Number(a.updated_at || 0) || Number(b.id) - Number(a.id))
    for (const p of rest) if (ordered.length < 5 && !ordered.includes(p)) ordered.push(p)
    const top = ordered.slice(0, 5)
    const rows = await Promise.all(top.map(async p => {
      const ws = await api.getWorkspace?.(Number(p.id)).catch(() => null)
      const dir = (ws?.sources || []).find(s => s?.kind === 'directory' && s?.path)?.path || ''
      return { id: Number(p.id), name: String(p.name || folderLabelOf(dir) || `项目 ${p.id}`), path: stripDirSlash(dir) }
    }))
    if (seq !== recentHubProjectsSeq) return
    recentHubProjects.value = rows.filter(row => row.path)
  } catch {
    if (seq === recentHubProjectsSeq) recentHubProjects.value = []
  }
}
function toggleFolderMenu() {
  if (!props.hubMode || !props.draftMode) return
  folderMenuOpen.value = !folderMenuOpen.value
  if (folderMenuOpen.value) {
    menu.value = ''
    plusMenuOpen.value = false
    landingPluginMenuOpen.value = false
    showTodo.value = false
    showTasks.value = false
    if (!hubDefaultCwd.value) loadHubDefaultCwd()
    loadRecentHubProjects().then(() => nextTick(positionFolderMenu))
    positionFolderMenu()
  }
}
function positionFolderMenu() {
  const btn = folderMenuBtnRef.value
  if (!btn) return
  const bar = btn.closest('.bp-kimi-hub-landing-bar')
  const anchor = (bar || btn).getBoundingClientRect()
  const menuHeight = folderMenuEl.value?.offsetHeight || 380
  const gap = 6
  const belowTop = anchor.bottom + gap
  const fitsBelow = belowTop + menuHeight <= window.innerHeight - 8
  const rawTop = fitsBelow ? belowTop : anchor.top - gap - menuHeight
  const top = Math.max(8, Math.min(window.innerHeight - menuHeight - 8, rawTop))
  const left = Math.max(8, Math.min(window.innerWidth - 268 - 8, anchor.left + 8))
  folderMenuPos.value = { left: Math.round(left), top: Math.round(top) }
}
async function applyBoundFolder(dir) {
  const clean = stripDirSlash(dir)
  store.draft.boundFolder = clean
  const targetCwd = clean || hubDefaultCwd.value || (await loadHubDefaultCwd()) || store.draft.cwd
  if (targetCwd) {
    store.draft.cwd = targetCwd
    store.draft.roots = [targetCwd]
    await store.ensureWorkspace(targetCwd).catch(() => null)
    store.loadSkills('').catch(() => {})
  }
  folderMenuOpen.value = false
  saveDraftSnapshot(true)
  nextTick(focus)
}
async function chooseRecentProject(project) {
  await applyBoundFolder(project?.path || '')
}
async function pickBoundFolder() {
  folderMenuOpen.value = false
  try {
    const res = await window.electronAPI?.pickLocalDirectory?.(boundFolder.value || store.draft.cwd || hubDefaultCwd.value || '')
    if (res && !res.canceled && res.path) await applyBoundFolder(res.path)
  } catch (failure) {
    localError.value = errorMessage(failure)
  }
}
const createProjectOpen = ref(false)
const createProjectName = ref('')
const createProjectParent = ref('')
const createProjectBusy = ref(false)
const createProjectError = ref('')
const createProjectInput = ref(null)
const createProjectParentKey = 'bong:hub-project-parent'
const canCreateProject = computed(() => Boolean(createProjectName.value.trim() && createProjectParent.value.trim()) && !createProjectBusy.value)

async function openCreateProjectModal() {
  folderMenuOpen.value = false
  createProjectName.value = ''
  createProjectError.value = ''
  createProjectBusy.value = false
  let savedParent = ''
  try { savedParent = localStorage.getItem(createProjectParentKey) || '' } catch { savedParent = '' }
  createProjectParent.value = savedParent || String(await window.electronAPI?.projectDefaultParent?.().catch(() => '') || '')
  createProjectOpen.value = true
  nextTick(() => createProjectInput.value?.focus())
}
function closeCreateProject() {
  if (createProjectBusy.value) return
  createProjectOpen.value = false
}
async function pickCreateProjectParent() {
  if (createProjectBusy.value) return
  try {
    const res = await window.electronAPI?.pickLocalDirectory?.(createProjectParent.value)
    if (res && !res.canceled && res.path) {
      createProjectParent.value = res.path
      try { localStorage.setItem(createProjectParentKey, res.path) } catch { /* ignore */ }
    }
  } catch (failure) {
    createProjectError.value = errorMessage(failure)
  }
}
async function submitCreateProject() {
  if (!canCreateProject.value) return
  createProjectBusy.value = true
  createProjectError.value = ''
  try {
    const res = await window.electronAPI?.makeProjectFolder?.(createProjectParent.value, createProjectName.value)
    if (res?.path) {
      createProjectOpen.value = false
      await applyBoundFolder(res.path)
    }
  } catch (failure) {
    createProjectError.value = String(failure?.message || failure).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
  } finally {
    createProjectBusy.value = false
  }
}

function unbindFolder() {
  applyBoundFolder('').catch(() => {})
}

function onPlusGlobalKeydown(event) {
  if (event.key === 'Escape' && createProjectOpen.value) {
    event.preventDefault()
    closeCreateProject()
    return
  }
  if (event.key === 'Escape' && (plusMenuOpen.value || folderMenuOpen.value || landingPluginMenuOpen.value)) {
    event.preventDefault()
    plusMenuOpen.value = false
    folderMenuOpen.value = false
    landingPluginMenuOpen.value = false
  }
}

function openKimi() {
  if (store.status?.connected) {
    emit('login')
    return
  }
  store.api?.restartServer?.()
    .then(() => store.refreshStatus(true))
    .catch(failure => emit('error', errorMessage(failure)))
}

async function stop() {
  try {
    if (store.prompts.active?.prompt_id) await store.abort(store.prompts.active.prompt_id)
    else await store.cancel()
  } catch (failure) {
    localError.value = errorMessage(failure)
  }
}

async function addFiles(files) {
  const list = Array.from(files || [])
  if (!list.length) return
  const key = draftStorageKey.value
  localError.value = ''
  uploading.value += list.length
  for (const file of list) {
    try {
      const path = window.electronAPI?.getDroppedFilePath?.(file) || ''
      const previewUrl = file.type?.startsWith('image/') ? URL.createObjectURL(file) : ''
      const input = path
        ? { filePath: path, name: file.name, mediaType: file.type || '', previewUrl }
        : { buffer: await file.arrayBuffer(), name: file.name || 'attachment', mediaType: file.type || '', previewUrl }
      const added = await store.addAttachment(input)
      if (draftStorageKey.value !== key && added) {
        const index = (store.attachments || []).findIndex(item => item?.fileId === added.fileId)
        if (index >= 0) store.removeAttachment(index)
      }
    } catch (failure) {
      localError.value = errorMessage(failure)
    } finally {
      uploading.value -= 1
    }
  }
}

function pickFiles(event) {
  addFiles(event.target.files)
  event.target.value = ''
}

async function addPathAttachment(filePath, name = '') {
  const target = String(filePath || '')
  if (!target) return
  const key = draftStorageKey.value
  localError.value = ''
  uploading.value += 1
  try {
    const added = await store.addAttachment({ filePath: target, name: name || target.split('/').pop() || '附件' })
    if (draftStorageKey.value !== key && added) {
      const index = (store.attachments || []).findIndex(item => item?.fileId === added.fileId)
      if (index >= 0) store.removeAttachment(index)
    }
  } catch (failure) {
    localError.value = errorMessage(failure)
  } finally {
    uploading.value -= 1
  }
}

function folderReference(absPath) {
  const raw = String(absPath || '').trim().replace(/\/+$/, '')
  if (!raw.startsWith('/')) return ''
  const root = String(workspaceRoot.value || '').trim().replace(/\/+$/, '')
  if (root && raw.startsWith(`${root}/`)) {
    const relative = raw.slice(root.length + 1)
    if (relative) return relative
  }
  return raw
}

function insertFolderReference(absPath) {
  const reference = folderReference(absPath)
  if (!reference) return
  appendMention(`${reference}/`)
}

async function resolveDroppedReference(payload) {
  if (!payload || typeof payload !== 'object') return null
  const type = String(payload.type || '')
  if (type === 'asset') {
    const direct = String(payload.absolute || '')
    if (direct.startsWith('/')) return { kind: 'file', path: direct, name: String(payload.name || '') }
    const assetId = Number(payload.assetId)
    if (!Number.isSafeInteger(assetId) || assetId <= 0) return null
    try {
      const resolved = await window.electronAPI?.resolveWorkbenchFile?.(props.projectId, { type: 'asset', assetId })
      if (resolved?.path) return { kind: 'file', path: resolved.path, name: String(resolved.name || payload.name || '') }
    } catch { /* 资产已不可用时按无法附加处理 */ }
    return null
  }
  if (type === 'dir') {
    const target = String(payload.path || '')
    return target.startsWith('/') ? { kind: 'dir', path: target, name: String(payload.name || '') } : null
  }
  if (type === 'local' || type === 'path') {
    const target = String(payload.path || '').replace(/^file:\/\//, '')
    return target.startsWith('/') ? { kind: 'file', path: target, name: String(payload.name || '') } : null
  }
  if (type === 'chat-file') {
    const href = String(payload.path || '')
    if (!href) return null
    try {
      const resolved = await window.electronAPI?.resolveChatFile?.(props.projectId, payload.sessionId || '', href)
      const target = String(resolved?.absolute || '')
      if (target.startsWith('/')) return { kind: 'file', path: target, name: String(resolved.name || '') }
    } catch { /* 无法解析时忽略 */ }
  }
  return null
}

function readDroppedReference(event) {
  const dataTransfer = event.dataTransfer
  if (!dataTransfer) return null
  const parse = value => {
    try { return JSON.parse(value || 'null') } catch { return null }
  }
  const workbench = parse(dataTransfer.getData('application/x-bong-workbench-file'))
  if (workbench && typeof workbench === 'object') return workbench
  const local = parse(dataTransfer.getData('application/x-bong-local-asset'))
  if (local?.localPath) return { type: local.kind === 'folder' ? 'dir' : 'local', path: local.localPath, name: local.name || '' }
  return null
}

async function addDroppedFiles(files) {
  for (const file of Array.from(files || [])) {
    const target = window.electronAPI?.getDroppedFilePath?.(file) || ''
    if (target && window.electronAPI?.inspectLocalPaths) {
      const [info] = await window.electronAPI.inspectLocalPaths([target]).catch(() => [])
      if (info?.isDirectory) { insertFolderReference(info.path); continue }
    }
    await addFiles([file])
  }
}

function isImageAttachment(item) {
  return Boolean(item) && (item.kind === 'image' || String(item.mediaType || '').startsWith('image/'))
}

function attachmentImageNumber(index) {
  return attachments.value.slice(0, index + 1).filter(isImageAttachment).length
}

function previewAttachment(item) {
  const src = String(item?.previewUrl || '')
  if (!src) return
  emit('preview-image', { src, name: item.name || '图片' })
}

function mentionAttachment(item) {
  if (!item) return
  const element = textarea.value
  const selRange = readEditorSelection(element)
  const start = selRange.start
  const end = selRange.end
  const token = `@${String(item.name || '图片').trim()} `
  const before = text.value.slice(0, start)
  const after = text.value.slice(end)
  const lead = before && !/\s$/.test(before) ? ' ' : ''
  text.value = `${before}${lead}${token}${after}`
  menu.value = ''
  nextTick(() => {
    resize()
    setCaret((before + lead + token).length)
    scheduleSave()
  })
}

function onPaste(event) {
  const files = [...(event.clipboardData?.files || [])]
  if (files.length) {
    event.preventDefault()
    addFiles(files)
    return
  }
  const plain = event.clipboardData?.getData('text/plain') || ''
  if (plain && shouldCollapsePaste(plain)) {
    event.preventDefault()
    addPasteBlock(plain)
    return
  }
  event.preventDefault()
  if (plain) insertPlainAtCaret(stripExternalCommentChars(stripExternalPluginChars(plain)))
}

async function onDrop(event) {
  dragging.value = false
  const payload = readDroppedReference(event)
  if (payload) {
    event.preventDefault()
    const entry = await resolveDroppedReference(payload)
    if (!entry) { notify('无法附加这个项目'); return }
    if (entry.kind === 'dir') insertFolderReference(entry.path)
    else await addPathAttachment(entry.path, entry.name)
    return
  }
  const files = [...(event.dataTransfer?.files || [])]
  if (files.length) { event.preventDefault(); await addDroppedFiles(files) }
}

function onKeydown(event) {
  if (event.isComposing || event.keyCode === 229) return
  if (menu.value === 'slash' && slashItems.value.length) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      const length = slashItems.value.length
      slashActive.value = (slashActive.value + step + length) % length
      return
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      pickSlash(slashItems.value[slashActive.value])
      return
    }
    if (event.key === 'Tab' && !event.shiftKey) {
      event.preventDefault()
      completeSlash(slashItems.value[slashActive.value])
      return
    }
  }
  if (menu.value === 'mention' && mentionItems.value.length) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      const length = mentionItems.value.length
      mentionActive.value = (mentionActive.value + step + length) % length
      return
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      pickMention(mentionItems.value[mentionActive.value])
      return
    }
  }
  if (event.key === 'Escape') {
    if (menu.value) { event.preventDefault(); menu.value = ''; return }
    if (isBusy.value && text.value === '') { event.preventDefault(); stop(); return }
  }
  if (event.key === 'Enter' && expanded.value) {
    event.preventDefault()
    if (event.metaKey || event.ctrlKey) {
      submit({ queue: false })
    } else {
      insertPlainAtCaret('\n')
    }
    return
  }
  if (event.key === 'Enter') {
    event.preventDefault()
    if (!event.shiftKey) submit({ queue: event.metaKey || event.ctrlKey })
    else insertPlainAtCaret('\n')
    return
  }
  if (event.key === 'ArrowUp' && !text.value && !menu.value) {
    const rows = store.history()
    if (!rows.length) return
    event.preventDefault()
    if (historyIndex.value < 0) { historyDraft.value = text.value; historyIndex.value = 0 }
    else historyIndex.value = Math.min(rows.length - 1, historyIndex.value + 1)
    text.value = rows[historyIndex.value] || ''
    setCaret(text.value.length)
  }
  if (event.key === 'ArrowDown' && historyIndex.value >= 0 && !menu.value) {
    event.preventDefault()
    const rows = store.history()
    historyIndex.value -= 1
    if (historyIndex.value < 0) { text.value = historyDraft.value; historyIndex.value = -1 }
    else text.value = rows[historyIndex.value] || ''
    setCaret(text.value.length)
  }
}

function taskElapsed(task) {
  const started = Date.parse(task?.started_at || '') || 0
  if (!started) return ''
  const ended = Date.parse(task?.ended_at || '') || 0
  const seconds = Math.max(0, Math.round(((ended || taskClock.value) - started) / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  return `${minutes}m ${String(seconds % 60).padStart(2, '0')}s`
}

async function collapseTask() {
  const id = openTaskId.value
  openTaskId.value = ''
  if (id) await store.unwatchTask(id)
}

function stopTaskClock() {
  if (taskTimer) { clearInterval(taskTimer); taskTimer = null }
}

async function toggleTasks() {
  if (showTasks.value) {
    showTasks.value = false
    stopTaskClock()
    await collapseTask()
    return
  }
  showTasks.value = true
  taskClock.value = Date.now()
  if (!taskTimer) taskTimer = setInterval(() => { taskClock.value = Date.now() }, 1000)
}

async function toggleTask(task) {
  const id = String(task?.task_id || '')
  if (!id) return
  if (openTaskId.value === id) { await collapseTask(); return }
  await collapseTask()
  openTaskId.value = id
  try { await store.watchTask(id) } catch (failure) { notify(errorMessage(failure)) }
}

async function stopBgTask(task) {
  const id = String(task?.task_id || '')
  if (!id) return
  try {
    await store.stopTask(id)
    notify('已停止后台任务')
  } catch (failure) {
    notify(errorMessage(failure))
  }
}

function openComposerMenu(event) {
  if (!writable.value) return
  event.preventDefault()
  contextMenu.value = {
    x: Math.min(event.clientX, window.innerWidth - 232),
    y: Math.min(event.clientY, window.innerHeight - 248)
  }
}

function closeComposerMenu() {
  contextMenu.value = null
}

async function runComposerAction(action) {
  const element = textarea.value
  closeComposerMenu()
  if (!element) return
  element.focus()
  if (action === 'selectAll') { document.execCommand('selectAll'); return }
  if (action === 'paste') {
    let value = ''
    try { value = await (window.electronAPI?.readClipboardText?.() || Promise.resolve('')) } catch { value = '' }
    if (value) {
      if (shouldCollapsePaste(value)) { addPasteBlock(value); return }
      insertPlainAtCaret(stripExternalCommentChars(stripExternalPluginChars(value)))
    }
    return
  }
  document.execCommand(action)
}

function onDocumentClick(event) {
  if (!menu.value) return
  const target = event.target
  if (target?.closest?.('.bp-kimi-menu') || target?.closest?.('[data-menu]')) return
  menu.value = ''
}

function closeMenus(event) {
  const target = event?.target
  if (plusMenuOpen.value && !target?.closest?.('.bp-kimi-plus-menu') && !target?.closest?.('[data-menu="plus"]')) plusMenuOpen.value = false
  if (folderMenuOpen.value && !target?.closest?.('.bp-hub-bar-project-menu') && !target?.closest?.('[data-menu="folder"]')) folderMenuOpen.value = false
  if (landingPluginMenuOpen.value && !target?.closest?.('.bp-hub-bar-plugin-menu') && !target?.closest?.('[data-menu="landing-plugins"]')) landingPluginMenuOpen.value = false
  if (target?.closest?.('.bp-kimi-context-menu')) return
  if (contextMenu.value) contextMenu.value = null
  if (target?.closest?.('.bp-kimi-composer, .bp-kimi-menu, .bp-hub-bar-plugin-menu, .bp-hub-bar-project-menu, .bp-kimi-todo-pop, .bp-kimi-task-pop')) return
  if (menu.value) menu.value = ''
  if (showTodo.value) showTodo.value = false
  if (showTasks.value) { showTasks.value = false; stopTaskClock(); collapseTask() }
}

function draftOwnerNow() {
  return { key: draftStorageKey.value, scope: scope.value, kernel: draftKernel.value, draftMode: props.draftMode }
}

function saveDraftSnapshot(force = false, owner = activeDraft || draftOwnerNow()) {
  if (!force && !writable.value) return
  const ownerScope = String(owner?.scope ?? scope.value)
  const ownerKernel = String(owner?.kernel ?? draftKernel.value)
  const ownerDraft = Boolean(owner?.draftMode)
  const payload = {
    text: text.value,
    commentTokens: [...tokenComments.value.entries()]
      .filter(([ch]) => text.value.includes(ch))
      .map(([ch, info]) => ({ ch, quote: info.quote, comment: info.comment })),
    textBlocks: textBlocks.value.map(item => ({ ...item })),
    scope: ownerScope,
    kernel: ownerKernel,
    attachments: attachments.value.map(item => ({ fileId: item.fileId, name: item.name, mediaType: item.mediaType, size: item.size, kind: item.kind })),
    plugin: inlinePlugins.value[0] ? { packageName: inlinePlugins.value[0].packageName, label: inlinePlugins.value[0].label, icon: inlinePlugins.value[0].icon || '' } : null,
    pluginTokens: [...tokenPlugins.value.entries()].map(([ch, p]) => ({ ch, packageName: p.packageName || '', label: p.label || '', shortDescription: p.shortDescription || '', icon: p.icon || '' })),
    model: ownerDraft ? store.draft.model : '',
    thinking: ownerDraft ? store.draft.thinking : '',
    permissionMode: ownerDraft ? store.draft.permissionMode : '',
    planMode: ownerDraft ? store.draft.planMode : false,
    swarmMode: ownerDraft ? store.draft.swarmMode : false
  }
  store.saveDraft(owner?.key || draftStorageKey.value, payload)
}

function scheduleSave() {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(saveDraftSnapshot, 350)
}

function loadDraftSnapshot() {
  let saved = store.loadDraft(draftStorageKey.value)
  if (saved?.kernel && saved.kernel !== draftKernel.value) saved = null
  let rawSavedText = saved?.scope === scope.value ? String(saved.text || '') : ''
  const restoredMap = new Map()
  if (Array.isArray(saved?.pluginTokens)) {
    for (const item of saved.pluginTokens) {
      if (item?.ch && isPluginTokenChar(item.ch) && rawSavedText.includes(item.ch)) {
        restoredMap.set(item.ch, { packageName: String(item.packageName || ''), label: String(item.label || ''), shortDescription: String(item.shortDescription || ''), icon: String(item.icon || '') })
      }
    }
  }
  tokenPlugins.value = restoredMap
  const restoredComments = new Map()
  if (saved?.scope === scope.value) {
    if (Array.isArray(saved.commentTokens)) {
      for (const item of saved.commentTokens) {
        if (item?.ch && isCommentTokenChar(item.ch) && rawSavedText.includes(item.ch)) {
          restoredComments.set(item.ch, { quote: String(item.quote || ''), comment: String(item.comment || '') })
        }
      }
    } else if (saved.comment) {
      let legacyCh = ''
      for (let code = COMMENT_CHAR_MIN; code <= COMMENT_CHAR_MAX; code += 1) {
        const ch = String.fromCharCode(code)
        if (!rawSavedText.includes(ch)) { legacyCh = ch; break }
      }
      if (legacyCh) {
        restoredComments.set(legacyCh, { quote: String(saved.comment || ''), comment: String(saved.commentBody || '') })
        rawSavedText = `${legacyCh}${rawSavedText}`
      }
    }
  }
  tokenComments.value = restoredComments
  const legacyPrefix = !restoredMap.size && !rawSavedText.includes('{{plugin:') && saved?.scope === scope.value && saved?.plugin
    ? `${formatPluginMarker(saved.plugin.label || saved.plugin.packageName)} `
    : ''
  text.value = ingestMarkersIntoEditor(legacyPrefix + rawSavedText, saved?.plugin ? [saved.plugin] : [])
  textBlocks.value = saved?.scope === scope.value && Array.isArray(saved.textBlocks) ? saved.textBlocks.map(item => ({ ...item })) : []
  openBlockId.value = ''
  plusMenuOpen.value = false
  plusPluginError.value = ''
  landingPluginMenuOpen.value = false
  if (saved?.scope === scope.value) {
    store.attachments = Array.isArray(saved.attachments) ? saved.attachments.map(item => ({ ...item })) : []
    if (props.draftMode) {
      if (saved.model) {
        store.draft.model = saved.model
        store.draft.thinking = saved.thinking || ''
      } else if (saved.thinking) {
        store.draft.thinking = saved.thinking
      }
      if (saved.permissionMode) store.draft.permissionMode = saved.permissionMode
      store.draft.planMode = Boolean(saved.planMode)
      store.draft.swarmMode = Boolean(saved.swarmMode)
    }
  } else {
    store.clearAttachments()
  }
  nextTick(() => { syncEditorDomNow(); resize(); focus() })
}

watch(text, value => {
  nextTick(() => {
    if (textarea.value && !composingText && readEditorText(textarea.value) !== value) syncEditorDomNow()
  })
  resize(); updateSlash(); updateMention(); scheduleSave()
})
watch(tokenComments, () => { scheduleSave() }, { deep: true })
watch(textBlocks, () => { resize(); scheduleSave() }, { deep: true })
watch(bgTasks, list => {
  if (!list.length && showTasks.value) {
    showTasks.value = false
    stopTaskClock()
    collapseTask()
  }
})
watch(draftStorageKey, (nextKey, previousKey) => {
  if (previousKey && previousKey !== nextKey && activeDraft?.key === previousKey) {
    saveDraftSnapshot(true, activeDraft)
  }
  clearTimeout(saveTimer)
  saveTimer = null
  if (voicePhase.value !== 'idle') {
    if (voicePhase.value === 'transcribing') suppressDictation = true
    cancelVoice()
    voiceAnchor.value = null
  }
  loadDraftSnapshot()
  activeDraft = draftOwnerNow()
})
watch(() => store.attachments.length, scheduleSave)
watch(tokenPlugins, () => { scheduleSave() }, { deep: true })
watch(menu, value => { if (value) { plusMenuOpen.value = false; folderMenuOpen.value = false; landingPluginMenuOpen.value = false } })

onMounted(() => {
  if (props.hubMode) loadHubDefaultCwd()
  loadDraftSnapshot()
  activeDraft = draftOwnerNow()
  document.addEventListener('pointerdown', closeMenus)
  document.addEventListener('click', onDocumentClick)
  window.addEventListener('keydown', onPlusGlobalKeydown)
  window.addEventListener('resize', onLandingPluginWindowResize)
  nextTick(() => { syncEditorDomNow(); resize() })
  unsubscribePlusHubChange = window.electronAPI?.hub?.onChanged?.(payload => {
    if (payload?.scope !== 'hub-tools') return
    if (payload.domain && payload.domain !== 'plugins') return
    schedulePlusPluginsRefresh()
  }) || null
  loadPlusPlugins({ silent: true }).catch(() => {})
})

onBeforeUnmount(() => {
  if (expanded.value) emit('expand', false)
  unsubscribePlusHubChange?.()
  unsubscribePlusHubChange = null
  clearTimeout(plusRefreshTimer)
  plusRefreshTimer = null
  plusLoadSeq += 1
  clearTimeout(mentionTimer)
  clearTimeout(saveTimer)
  if (contextSummaryTimer) clearTimeout(contextSummaryTimer)
  clearTimeout(noticeTimer)
  clearTimeout(localErrorTimer)
  if (blockCopiedTimer) clearTimeout(blockCopiedTimer)
  window.removeEventListener('keydown', onBlockModalKeydown, true)
  stopTaskClock()
  if (openTaskId.value) store.unwatchTask(openTaskId.value)
  document.removeEventListener('pointerdown', closeMenus)
  document.removeEventListener('click', onDocumentClick)
  window.removeEventListener('keydown', onPlusGlobalKeydown)
  window.removeEventListener('resize', onLandingPluginWindowResize)
  saveDraftSnapshot(true)
  for (const item of attachments.value) if (item.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(item.previewUrl)
})
</script>

<template>
  <div class="bp-kimi-composer" :class="{ 'is-disabled': !writable, 'is-dragging': dragging, 'is-expanded': expanded, 'is-hub-landing-bar': hubMode && draftMode }" @paste="onPaste" @dragenter.prevent="dragging = true" @dragover.prevent="dragging = true" @dragleave.prevent="dragging = false" @drop="onDrop">
    <div v-if="notice" class="bp-kimi-compose-notice">{{ notice }}</div>
    <div v-if="localError" class="bp-kimi-compose-error" role="alert">{{ localError }}</div>
    <div v-if="!writable" class="bp-kimi-compose-blocked">
      <span>{{ reason }}</span>
      <button v-if="!connected" type="button" class="bp-kimi-compose-link" @click="openKimi">{{ store.status?.connected ? (isKimiKernel ? '登录 Kimi' : '配置') : '启动本地服务' }}</button>
    </div>
    <div v-if="(isKimiKernel && (planMode || swarmMode)) || todoItems.length || bgTasks.length" class="bp-kimi-context-row">
      <button v-if="isKimiKernel && planMode" type="button" class="bp-kimi-context-pill is-plan" title="退出 Plan 模式" aria-label="退出 Plan 模式" @click="toggleMode('plan_mode', false)">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 20h4L19 9l-4-4L4 16Z"/><path d="m13.5 6.5 4 4"/></svg>
        <span class="bp-kimi-pill-text">计划</span>
      </button>
      <button v-if="isKimiKernel && swarmMode" type="button" class="bp-kimi-context-pill" title="退出 Swarm 模式" aria-label="退出 Swarm 模式" @click="toggleMode('swarm_mode', false)">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="2"/><circle cx="5" cy="6" r="1.6"/><circle cx="19" cy="6" r="1.6"/><circle cx="5" cy="18" r="1.6"/><circle cx="19" cy="18" r="1.6"/><path d="m7 7 3.5 3.5M17 7l-3.5 3.5M7 17l3.5-3.5M17 17l-3.5-3.5"/></svg>
        <span class="bp-kimi-pill-text">Swarm</span>
      </button>
      <button v-if="todoItems.length" type="button" class="bp-kimi-context-pill" :class="{ active: showTodo }" :title="`当前进度 ${todoDone}/${todoItems.length}`" :aria-label="`当前进度 ${todoDone}/${todoItems.length}`" :aria-expanded="showTodo" @click="showTodo = !showTodo">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M9 6h11M9 12h11M9 18h11"/><path d="m3 6 1.5 1.5L7 5M3 12l1.5 1.5L7 11M3 18l1.5 1.5L7 17"/></svg>
        <span class="bp-kimi-pill-text">当前进度 {{ todoDone }}/{{ todoItems.length }}</span>
      </button>
      <button v-if="bgTasks.length" type="button" class="bp-kimi-context-pill is-task" :class="{ active: showTasks }" :title="`后台 Bash ${bgTasks.length}`" :aria-label="`后台 Bash ${bgTasks.length}`" :aria-expanded="showTasks" @click="toggleTasks">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="m7 9 3 3-3 3M13 15h4"/></svg>
        <span class="bp-kimi-pill-text">后台 Bash</span>
      </button>
    </div>
    <div v-if="showTodo && todoItems.length" class="bp-kimi-todo-pop">
      <p v-for="(item, index) in todoItems" :key="index" :class="`is-${item.status}`">
        <span class="bp-kimi-todo-icon" aria-hidden="true">{{ item.status === 'done' ? '✓' : item.status === 'in_progress' ? '●' : '○' }}</span>
        <span>{{ item.title }}</span>
      </p>
    </div>
    <div v-if="showTasks && bgTasks.length" class="bp-kimi-task-pop">
      <header class="bp-kimi-task-head">
        <span>后台任务</span>
        <span class="bp-kimi-task-sub">{{ bgTasks.length }} 个运行中</span>
      </header>
      <div v-for="task in bgTasks" :key="task.task_id" class="bp-kimi-task">
        <div class="bp-kimi-task-row">
          <span class="bp-kimi-task-dot" aria-hidden="true"></span>
          <code class="bp-kimi-task-cmd" :title="task.command || task.description || task.task_id">{{ task.command || task.description || task.task_id }}</code>
          <span class="bp-kimi-task-time">{{ taskElapsed(task) }}</span>
          <button type="button" class="bp-kimi-task-action" @click="toggleTask(task)">{{ openTaskId === task.task_id ? '收起' : '输出' }}</button>
          <button type="button" class="bp-kimi-task-action is-stop" @click="stopBgTask(task)">停止</button>
        </div>
        <pre v-if="openTaskId === task.task_id" class="bp-kimi-task-output">{{ (store.taskOutput[task.task_id] && store.taskOutput[task.task_id].text) || '等待输出…' }}</pre>
      </div>
    </div>
    <div class="bp-kimi-card">
    <button v-if="canExpand || expanded" type="button" class="bp-kimi-expand-btn" :class="{ 'is-expanded': expanded }" :title="expanded ? '收起编辑框' : '展开编辑'" :aria-label="expanded ? '收起编辑框' : '展开编辑'" :aria-pressed="expanded" @click="toggleExpanded">
      <svg v-if="!expanded" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 4h6v6M20 4l-6.5 6.5M10 20H4v-6M4 20l6.5-6.5"/></svg>
      <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 10h-6V4M14 10l6.5-6.5M4 14h6v6M10 14l-6.5 6.5"/></svg>
    </button>
    <div v-if="voicePhase === 'downloading' || voicePhase === 'starting' || voicePhase === 'transcribing'" class="bp-kimi-voice-strip" :class="`is-${voicePhase}`">
      <template v-if="voicePhase === 'downloading'">
        <span class="bp-kimi-voice-dot"></span>
        <span class="bp-kimi-voice-label">正在下载语音模型</span>
        <span class="bp-kimi-voice-track"><i :style="{ width: `${voicePercent}%` }"></i></span>
        <span class="bp-kimi-voice-meta">{{ voicePercent ? `${voicePercent}%` : '连接中' }}</span>
        <button type="button" class="bp-kimi-voice-action" @click="toggleVoice">取消</button>
      </template>
      <template v-else>
        <span class="bp-kimi-voice-dot is-busy"></span>
        <span class="bp-kimi-voice-label">{{ voicePhase === 'starting' ? '正在准备麦克风…' : '正在转写…' }}</span>
      </template>
    </div>
    <div v-if="textBlocks.length" class="bp-kimi-text-blocks">
      <KimiTextBlockChip v-for="block in textBlocks" :key="block.id" :block="block" @open="openTextBlock(block.id)" @remove="removeTextBlock(block.id)" />
    </div>
    <div v-if="attachments.length" class="bp-kimi-attachments">
      <template v-for="(item, index) in attachments" :key="`${item.fileId}-${index}`">
        <div v-if="isImageAttachment(item)" class="bp-kimi-attachment is-image" :title="item.name">
          <button type="button" class="bp-kimi-attachment-thumb" :aria-label="`查看图片 ${item.name}`" :title="`查看图片 ${item.name}`" @click="previewAttachment(item)">
            <img v-if="item.previewUrl" :src="item.previewUrl" :alt="item.name" draggable="false">
            <span v-else class="bp-kimi-attachment-kind">图片</span>
          </button>
          <em class="bp-kimi-attachment-index" :aria-label="`第 ${attachmentImageNumber(index)} 张图片`">{{ attachmentImageNumber(index) }}</em>
          <span class="bp-kimi-attachment-tools">
            <button type="button" class="bp-kimi-attachment-tool is-mention" :title="`引用 ${item.name}`" :aria-label="`引用 ${item.name}`" @click.stop="mentionAttachment(item)">@</button>
            <button type="button" class="bp-kimi-attachment-tool is-remove" :title="`移除 ${item.name}`" :aria-label="`移除 ${item.name}`" @click.stop="store.removeAttachment(index)">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V4.5h6V7M6.5 7l.8 12.2a1.5 1.5 0 0 0 1.5 1.3h6.4a1.5 1.5 0 0 0 1.5-1.3L17.5 7M10 11v5.5M14 11v5.5"/></svg>
            </button>
          </span>
        </div>
        <div v-else class="bp-kimi-attachment" :title="item.name">
          <img v-if="item.previewUrl" :src="item.previewUrl" :alt="item.name">
          <span v-else class="bp-kimi-attachment-kind">{{ item.kind === 'video' ? '视频' : '文件' }}</span>
          <span class="bp-kimi-attachment-name">{{ item.name }}</span>
          <button type="button" class="bp-kimi-attachment-remove" title="移除附件" @click="store.removeAttachment(index)">×</button>
        </div>
      </template>
    </div>
    <div class="bp-kimi-input-row">
      <div class="bp-kimi-dictation">
        <div v-if="voicePhase === 'recording'" ref="ghost" class="bp-kimi-ghost" aria-hidden="true"><span>{{ dictationGhost.prefix }}</span><span v-for="(char, index) in dictationGhost.chars" :key="index" class="bp-kimi-ghost-char" :style="dictationGhost.styles[index]">{{ char }}</span><span>{{ dictationGhost.suffix }}</span></div>
        <div
          ref="textarea"
          class="bp-kimi-textarea bp-kimi-editable"
          :class="{ 'is-dictating': voicePhase === 'recording', 'is-empty': !text }"
          :contenteditable="writable ? 'true' : 'false'"
          :data-placeholder="writable ? (sending ? '正在发送…' : (props.draftMode ? `向 ${kernelLabel} 提问…` : `继续这段 ${kernelLabel} 对话…`)) : reason"
          :aria-disabled="!writable"
          role="textbox"
          aria-multiline="true"
          aria-label="消息输入"
          spellcheck="true"
          @keydown="onKeydown"
          @input="onEditorInput"
          @keyup="onCaretChange"
          @mouseup="onCaretChange"
          @click="onCaretChange"
          @scroll="syncGhost"
          @mousedown="onEditorMouseDown"
          @compositionstart="onCompositionStart"
          @compositionend="onCompositionEnd"
          @contextmenu.prevent="openComposerMenu"
        ></div>
      </div>
    </div>
    <div v-if="voicePhase === 'recording'" class="bp-kimi-voice-bar">
      <button type="button" class="bp-kimi-voice-x" title="取消录音（Esc）" @click="cancelVoice">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="m6.4 6.4 11.2 11.2M17.6 6.4 6.4 17.6"/></svg>
      </button>
      <span class="bp-kimi-voice-wave" aria-hidden="true">
        <VoiceWave :subscribe="voiceSubscribeLevels" :capacity="VOICE_WAVE_BARS" :max-height="22" />
      </span>
      <span class="bp-kimi-voice-meta">{{ voiceClock }}</span>
      <button type="button" class="bp-kimi-round is-record-stop" title="停止录音" @click="stopVoice">
        <svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2.6"/></svg>
      </button>
      <button type="button" class="bp-kimi-round is-send" :disabled="!canSend" title="发送" @click="sendVoice">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 19V5m0 0-6 6m6-6 6 6"/></svg>
      </button>
    </div>
    <div v-else class="bp-kimi-toolbar">
      <button type="button" data-menu="plus" class="bp-kimi-tool bp-kimi-plus-btn" :class="{ 'is-open': plusMenuOpen }" :title="plusMenuOpen ? '收起菜单' : '添加文件或选择插件'" :aria-expanded="plusMenuOpen" aria-label="添加文件或选择插件" :disabled="!writable || uploading > 0" @click.stop="togglePlusMenu">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" class="bp-kimi-plus-icon" :class="{ rotated: plusMenuOpen }"><path d="M12 5v14M5 12h14"/></svg>
        <span v-if="uploading">{{ uploading }}</span>
      </button>
      <input ref="fileInput" type="file" multiple hidden @change="pickFiles">
      <button type="button" data-menu="mode" class="bp-kimi-tool bp-kimi-mode-btn" :class="{ 'is-danger': effectivePermission === 'auto' }" :disabled="!writable" :title="`权限：${modeLabel}`" :aria-label="`权限：${modeLabel}`" @click="menu = menu === 'mode' ? '' : 'mode'">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5"/><circle cx="12" cy="16.4" r=".9" fill="currentColor" stroke="none"/></svg>
        <span class="bp-kimi-tool-text">{{ modeLabel }}</span>
      </button>

      <span v-if="queueCount && isBusy" class="bp-kimi-queue-count">队列 {{ queueCount }}</span>
      <span class="bp-kimi-toolbar-spacer"></span>
      <button type="button" class="bp-kimi-context-btn" :class="{ 'is-busy': isBusy }" :style="contextRingStyle" :data-tip="contextTip" :aria-label="`${contextTip}，点击查看上下文详情`" @click="toggleContext">
        <span class="bp-kimi-model-ring" :class="{ 'is-busy': isBusy }" aria-hidden="true"></span>
      </button>
      <button ref="modelButton" type="button" data-menu="model" class="bp-kimi-tool is-model" :disabled="!writable" :title="`模型：${modelLabel}${thinkingLabel ? ` · ${thinkingLabel}` : ''}`" :aria-label="`模型：${modelLabel}${thinkingLabel ? ` · ${thinkingLabel}` : ''}`" @click="menu = menu === 'model' ? '' : 'model'">
        <svg class="bp-kimi-model-glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.5 14.1 9l5.4 2.1-5.4 2.1L12 18.7 9.9 13.2 4.5 11.1 9.9 9Z"/></svg>
        <span class="bp-kimi-tool-text">{{ modelLabel }}</span>
        <span v-if="thinkingLabel" class="bp-kimi-thinking">· {{ thinkingLabel }}</span>
        <svg class="bp-kimi-model-caret" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true"><path d="m6 10 6 6 6-6"/></svg>
      </button>
      <select v-if="props.draftMode && !hubMode && rootOptions.length > 1" class="bp-kimi-root" :value="store.draft.cwd" aria-label="新对话的工作目录" @change="changeRoot">
        <option v-for="root in rootOptions" :key="root" :value="root">{{ root }}</option>
      </select>
      <span v-else-if="props.draftMode && !hubMode" class="bp-kimi-root-label" :title="workspaceRoot">{{ workspaceRoot }}</span>
      <button type="button" class="bp-kimi-tool is-voice" :class="{ 'is-listening': voicePhase === 'recording' }" :disabled="!writable || voicePhase === 'starting' || voicePhase === 'transcribing'" :title="voicePhase === 'recording' ? '完成录音' : '语音输入'" @click="handleVoiceToggle">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round">
          <rect x="9" y="3.2" width="6" height="10.6" rx="3"/>
          <path d="M5.8 11.4a6.2 6.2 0 0 0 12.4 0M12 17.6V21"/>
        </svg>
      </button>
      <button v-if="isBusy" type="button" class="bp-kimi-round is-stop" title="停止" @click="stop">
        <svg viewBox="0 0 24 24" fill="currentColor"><rect x="5.5" y="5.5" width="13" height="13" rx="3.2"/></svg>
      </button>
      <button type="button" class="bp-kimi-round is-send" :disabled="!canSend" :title="expanded ? '发送' : (isBusy ? '发送（⌘+Enter 加入队列）' : '发送')" @click="submit">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 19V5m0 0-6 6m6-6 6 6"/></svg>
      </button>
    </div>
    <KimiSlashMenu :open="menu === 'slash'" :items="slashItems" :active-index="slashActive" :query="slashQuery" @pick="pickSlash" @hover="slashActive = $event" @close="menu = ''" />
    </div>

    <div v-if="hubMode && draftMode" class="bp-kimi-hub-landing-bar" role="toolbar" aria-label="选择项目与插件">
      <button ref="folderMenuBtnRef" type="button" data-menu="folder" class="bp-hub-bar-btn bp-hub-bar-project-btn" :class="{ 'is-open': folderMenuOpen, 'is-bound': Boolean(boundFolder) }" :title="boundFolder ? `工作目录：${boundFolder}` : '选择项目（最近项目或新建工作目录）'" :aria-expanded="folderMenuOpen" aria-haspopup="menu" @mousedown.prevent @click.stop="toggleFolderMenu">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.4 7.4a1.8 1.8 0 0 1 1.8-1.8h4.2l1.8 1.8h8.6a1.8 1.8 0 0 1 1.8 1.8v7.2a1.8 1.8 0 0 1-1.8 1.8H5.2a1.8 1.8 0 0 1-1.8-1.8Z"/></svg>
        <span class="bp-hub-bar-label">{{ boundFolder ? boundFolderName : '选择项目' }}</span>
      </button>
      <button ref="landingPluginBtnRef" type="button" data-menu="landing-plugins" class="bp-hub-bar-btn bp-hub-bar-plugins-btn" :class="{ 'is-open': landingPluginMenuOpen, 'has-plugin': inlinePluginCount > 0 }" title="选择插件插入到光标处" :aria-expanded="landingPluginMenuOpen" @mousedown.prevent @click.stop="toggleLandingPluginMenu">
        <span class="bp-hub-bar-tile-stack" aria-hidden="true">
          <span v-for="(tile, idx) in landingPluginTiles" :key="tile.kind" class="bp-hub-bar-mini-tile" :style="{ zIndex: 3 - idx }">
            <PluginGlyph :icon="tile.icon" :kind="tile.kind" :size="16" />
          </span>
        </span>
        <span class="bp-hub-bar-label">插件</span>
      </button>
    </div>

    <Teleport to="body">
      <div v-if="hubMode && draftMode && folderMenuOpen" ref="folderMenuEl" class="bp-hub-bar-project-menu" role="menu" aria-label="选择项目" :style="{ left: `${folderMenuPos.left}px`, top: `${folderMenuPos.top}px` }" @mousedown.prevent @pointerdown.stop @click.stop>
        <template v-if="recentHubProjects.length">
          <div class="bp-hub-bar-proj-list" role="group" aria-label="最近项目">
            <button v-for="p in recentHubProjects" :key="p.id" type="button" class="bp-hub-bar-plugin-row bp-hub-bar-proj-row" :class="{ 'is-selected': boundFolder === p.path }" role="menuitem" :title="p.path" @click="chooseRecentProject(p)">
              <span class="bp-hub-bar-row-icon bp-hub-bar-proj-icon" aria-hidden="true"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3.4 7.4a1.8 1.8 0 0 1 1.8-1.8h4.2l1.8 1.8h8.6a1.8 1.8 0 0 1 1.8 1.8v7.2a1.8 1.8 0 0 1-1.8 1.8H5.2a1.8 1.8 0 0 1-1.8-1.8Z"/></svg></span>
              <span class="bp-hub-bar-row-name">{{ p.name }}</span>
            </button>
          </div>
          <div class="bp-hub-bar-plugin-sep bp-hub-bar-proj-sep" role="separator"></div>
        </template>
        <button type="button" class="bp-hub-bar-plugin-row bp-hub-bar-proj-row" role="menuitem" @click="openCreateProjectModal">
          <span class="bp-hub-bar-row-icon bp-hub-bar-proj-icon" aria-hidden="true"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg></span>
          <span class="bp-hub-bar-row-name">新建空白项目</span>
        </button>
        <button type="button" class="bp-hub-bar-plugin-row bp-hub-bar-proj-row" role="menuitem" @click="pickBoundFolder">
          <span class="bp-hub-bar-row-icon bp-hub-bar-proj-icon" aria-hidden="true"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3.4 7.4a1.8 1.8 0 0 1 1.8-1.8h4.2l1.8 1.8h8.6a1.8 1.8 0 0 1 1.8 1.8v7.2a1.8 1.8 0 0 1-1.8 1.8H5.2a1.8 1.8 0 0 1-1.8-1.8Z"/><path d="M12 11.5v5M9.5 14h5"/></svg></span>
          <span class="bp-hub-bar-row-name">使用现有文件夹</span>
        </button>
        <button type="button" class="bp-hub-bar-plugin-row bp-hub-bar-proj-row" role="menuitem" @click="unbindFolder">
          <span class="bp-hub-bar-row-icon bp-hub-bar-proj-icon" aria-hidden="true"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3.4 7.4a1.8 1.8 0 0 1 1.8-1.8h4.2l1.8 1.8h8.6a1.8 1.8 0 0 1 1.8 1.8v7.2a1.8 1.8 0 0 1-1.8 1.8H5.2a1.8 1.8 0 0 1-1.8-1.8Z"/><path d="m10.4 12.4 3.2 3.2m0-3.2-3.2 3.2"/></svg></span>
          <span class="bp-hub-bar-row-name">不使用文件夹</span>
        </button>
      </div>
      <div v-if="landingPluginMenuOpen" ref="landingPluginMenuEl" class="bp-hub-bar-plugin-menu" role="menu" aria-label="已安装插件" :style="{ left: `${landingPluginMenuPos.left}px`, top: `${landingPluginMenuPos.top}px` }" @mousedown.prevent @pointerdown.stop @click.stop>
        <div class="bp-hub-bar-plugin-head">已安装</div>
        <div class="bp-hub-bar-plugin-list">
          <div v-if="plusPluginsLoading && !plusPlugins.length" class="bp-hub-bar-plugin-empty">正在读取…</div>
          <template v-else>
            <button v-for="p in plusPlugins" :key="p.packageName" type="button" class="bp-hub-bar-plugin-row" :class="{ 'is-selected': inlinePlugins.some(ip => ip.packageName === p.packageName), 'is-disabled-look': !p.ready && !pluginBusyId }" :disabled="Boolean(pluginBusyId)" role="menuitem" @click="insertInlinePluginAtCaret(p)">
              <span class="bp-hub-bar-row-icon" aria-hidden="true"><PluginGlyph :icon="p.icon || ''" :kind="pluginGlyphKind(p.packageName || p.label)" :size="20" /></span>
              <span class="bp-hub-bar-row-name">{{ p.label || p.packageName }}</span>
              <span v-if="pluginBusyId === p.packageName" class="bp-hub-bar-row-busy">…</span>
            </button>
            <div v-if="!plusPlugins.length" class="bp-hub-bar-plugin-empty">暂无已安装插件</div>
          </template>
        </div>
        <div class="bp-hub-bar-plugin-sep" role="separator"></div>
        <button type="button" class="bp-hub-bar-plugin-row is-manage" role="menuitem" @click="browsePlugins('installed')">
          <span class="bp-hub-bar-row-icon" aria-hidden="true"><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h8M16 7h4M4 17h3M11 17h9"/><circle cx="14" cy="7" r="2"/><circle cx="9" cy="17" r="2"/></svg></span>
          <span class="bp-hub-bar-row-name">管理插件</span>
        </button>
        <p v-if="plusPluginError" class="bp-plus-error" role="alert">{{ plusPluginError }}</p>
      </div>
    </Teleport>

    <Teleport to="body">
      <div v-if="createProjectOpen" class="bp-hub-create-mask" @mousedown.self="closeCreateProject" @click.self="closeCreateProject">
        <form class="bp-hub-create-modal" role="dialog" aria-modal="true" aria-labelledby="bp-hub-create-title" @submit.prevent="submitCreateProject" @mousedown.stop @click.stop>
          <header class="bp-hub-create-head">
            <h2 id="bp-hub-create-title">创建项目</h2>
            <button type="button" class="bp-hub-create-close" aria-label="关闭" :disabled="createProjectBusy" @click="closeCreateProject">
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>
            </button>
          </header>
          <label class="bp-hub-create-label" for="bp-hub-create-name">项目名称 <b aria-hidden="true">*</b></label>
          <input id="bp-hub-create-name" ref="createProjectInput" v-model="createProjectName" class="bp-hub-create-input" type="text" maxlength="80" placeholder="请输入文件夹名称" autocomplete="off" :disabled="createProjectBusy" />
          <label class="bp-hub-create-label">选择项目路径 <b aria-hidden="true">*</b></label>
          <button type="button" class="bp-hub-create-path" :title="`点击选择路径：${createProjectParent}`" :disabled="createProjectBusy" @click="pickCreateProjectParent">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.4 7.4a1.8 1.8 0 0 1 1.8-1.8h4.2l1.8 1.8h8.6a1.8 1.8 0 0 1 1.8 1.8v7.2a1.8 1.8 0 0 1-1.8 1.8H5.2a1.8 1.8 0 0 1-1.8-1.8Z"/></svg>
            <span>{{ createProjectParent || '点击选择文件夹' }}</span>
          </button>
          <p v-if="createProjectError" class="bp-hub-create-error" role="alert">{{ createProjectError }}</p>
          <footer class="bp-hub-create-foot">
            <button type="button" class="bp-hub-create-btn is-ghost" :disabled="createProjectBusy" @click="closeCreateProject">取消</button>
            <button type="submit" class="bp-hub-create-btn is-primary" :disabled="!canCreateProject">{{ createProjectBusy ? '创建中…' : '保存' }}</button>
          </footer>
        </form>
      </div>
    </Teleport>

    <Teleport to="body">
      <div v-if="contextMenu" class="bp-kimi-menu bp-kimi-context-menu bp-cmenu" role="menu" aria-label="输入框操作" :style="{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }">
        <button type="button" role="menuitem" @click="runComposerAction('undo')"><span>撤销</span><span class="bp-kimi-shortcut">{{ isMac ? '⌘Z' : 'Ctrl+Z' }}</span></button>
        <button type="button" role="menuitem" @click="runComposerAction('redo')"><span>重做</span><span class="bp-kimi-shortcut">{{ isMac ? '⇧⌘Z' : 'Ctrl+Y' }}</span></button>
        <span class="bp-kimi-context-sep"></span>
        <button type="button" role="menuitem" @click="runComposerAction('cut')"><span>剪切</span><span class="bp-kimi-shortcut">{{ isMac ? '⌘X' : 'Ctrl+X' }}</span></button>
        <button type="button" role="menuitem" @click="runComposerAction('copy')"><span>复制</span><span class="bp-kimi-shortcut">{{ isMac ? '⌘C' : 'Ctrl+C' }}</span></button>
        <button type="button" role="menuitem" @click="runComposerAction('paste')"><span>粘贴</span><span class="bp-kimi-shortcut">{{ isMac ? '⌘V' : 'Ctrl+V' }}</span></button>
        <span class="bp-kimi-context-sep"></span>
        <button type="button" role="menuitem" @click="runComposerAction('selectAll')"><span>全选</span><span class="bp-kimi-shortcut">{{ isMac ? '⌘A' : 'Ctrl+A' }}</span></button>
      </div>
    </Teleport>
    <KimiModelMenu :open="menu === 'model'" :models="store.models" :current="modelId || activeModel?.model || ''" :thinking="effectiveThinking" :anchor="modelButton" @pick="pickModel" @thinking="pickThinking" @close="menu = ''" />
    <KimiMentionMenu :open="menu === 'mention'" :items="mentionItems" :active-index="mentionActive" :loading="mentionLoading" @pick="pickMention" />
    <KimiContextDialog
      :open="contextOpen"
      :session-id="contextSessionId"
      :agent-id="contextAgentId"
      :model-label="modelLabel"
      :model-id="modelId"
      :models="store.models"
      :fallback-tokens="contextTokens"
      :fallback-max="contextMax"
      :compacting="contextCompacting || Boolean(store.compacting) || Boolean(store.autoCompacting)"
      :can-compact="canCompactContext"
      @close="contextOpen = false"
      @compact="compactContext"
      @pick-model="pickModel"
    />

    <div v-if="plusMenuOpen" class="bp-kimi-plus-menu" role="menu" aria-label="添加与插件" @click.stop>
      <button type="button" class="bp-plus-action-row" :disabled="!writable || uploading > 0" @click="fileInput?.click(); plusMenuOpen = false">
        <span class="bp-plus-action-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="m20 11-7.5 7.5a5 5 0 0 1-7-7L13 4a3.3 3.3 0 0 1 4.7 4.7l-7.5 7.5a1.7 1.7 0 0 1-2.4-2.4L14 7.5"/></svg>
        </span>
        <span class="bp-plus-action-title">添加文件与图片</span>
      </button>

      <div class="bp-plus-plugin-head">
        <span>插件</span>
        <button type="button" class="bp-plus-browse" @click="browsePlugins('installed')">浏览全部</button>
      </div>

      <div class="bp-plus-plugin-list">
        <div v-if="plusPluginsLoading && !plusPlugins.length" class="bp-plus-empty">正在读取插件…</div>
        <template v-else>
          <button v-for="p in plusPlugins" :key="p.packageName" type="button" class="bp-plus-plugin-row" :class="{ 'is-selected': inlinePlugins.some(ip => ip.packageName === p.packageName), 'is-disabled-look': !p.ready && !pluginBusyId }" :disabled="Boolean(pluginBusyId)" :title="p.statusError || p.description || p.packageName" @click="choosePlusPlugin(p)">
            <span class="bp-plus-plugin-avatar" aria-hidden="true"><PluginGlyph :icon="p.icon || ''" :kind="pluginGlyphKind(p.packageName || p.label)" :size="20" /></span>
            <span class="bp-plus-plugin-name">{{ p.label || p.packageName }}</span>
            <span v-if="pluginBusyId === p.packageName" class="bp-plus-plugin-desc">正在修复…</span>
            <span v-else-if="!p.ready" class="bp-plus-plugin-tag">未就绪</span>
            <span v-else-if="p.shortDescription" class="bp-plus-plugin-desc">{{ p.shortDescription }}</span>
            <span v-else></span>
          </button>
          <div v-if="!plusPlugins.length" class="bp-plus-empty">还没有启用中的插件</div>
        </template>
      </div>

      <button type="button" class="bp-plus-market-row" @click="browsePlugins('market')">
        <span class="bp-plus-action-icon is-accent" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="7" height="7" rx="1.6"/><rect x="13" y="4" width="7" height="7" rx="1.6"/><rect x="4" y="13" width="7" height="7" rx="1.6"/><path d="M16.5 13.5v6M13.5 16.5h6"/></svg>
        </span>
        <span class="bp-plus-action-title">安装插件</span>
      </button>

      <p v-if="plusPluginError" class="bp-plus-error" role="alert">{{ plusPluginError }}</p>
    </div>

    <div v-if="menu === 'mode'" class="bp-kimi-menu bp-kimi-mode-menu" role="menu" aria-label="权限与模式">
      <div class="bp-kimi-menu-body">
        <p class="bp-kimi-mode-head">应如何批准 {{ kernelLabel }} 操作？</p>
        <button v-for="option in permissionOptions" :key="option.id" type="button" role="menuitemradio" class="bp-kimi-mode-row" :class="{ active: effectivePermission === option.id, 'is-danger': option.danger }" :aria-checked="effectivePermission === option.id" @click="setPermission(option.id)">
          <span class="bp-kimi-mode-icon" :class="{ 'is-danger': option.danger }">
            <svg v-if="option.id === 'manual'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M18 11V6a2 2 0 0 0-4 0v5"/><path d="M14 10V4a2 2 0 0 0-4 0v2"/><path d="M10 10.5V6a2 2 0 0 0-4 0v8"/><path d="m7 15-1.76-1.76a2 2 0 0 0-2.83 2.82L6 20a6 6 0 0 0 4.24 1.76H14a6 6 0 0 0 6-6v-3a2 2 0 0 0-4 0"/></svg>
            <svg v-else-if="option.id === 'yolo'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/></svg>
            <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7.6v5.2"/><path d="M12 16.2h.01"/></svg>
          </span>
          <span class="bp-kimi-mode-copy">
            <span class="bp-kimi-mode-name">{{ option.label }}</span>
            <span class="bp-kimi-mode-hint">{{ option.hint }}</span>
          </span>
          <span v-if="effectivePermission === option.id" class="bp-kimi-mode-check" aria-hidden="true">✓</span>
        </button>
        <template v-if="isKimiKernel">
          <p class="bp-kimi-menu-label">工作模式</p>
          <button type="button" role="menuitemcheckbox" class="bp-kimi-mode-row" :class="{ active: planMode }" :aria-checked="planMode" @click="toggleMode('plan_mode', !planMode)">
            <span class="bp-kimi-mode-icon">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3z"/><path d="M9 3v15"/><path d="M15 6v15"/></svg>
            </span>
            <span class="bp-kimi-mode-copy">
              <span class="bp-kimi-mode-name">Plan</span>
              <span class="bp-kimi-mode-hint">先规划再执行</span>
            </span>
            <span v-if="planMode" class="bp-kimi-mode-check" aria-hidden="true">✓</span>
          </button>
          <button type="button" role="menuitemcheckbox" class="bp-kimi-mode-row" :class="{ active: swarmMode }" :aria-checked="swarmMode" @click="toggleMode('swarm_mode', !swarmMode)">
            <span class="bp-kimi-mode-icon">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="2"/><circle cx="5" cy="6" r="1.6"/><circle cx="19" cy="6" r="1.6"/><circle cx="5" cy="18" r="1.6"/><circle cx="19" cy="18" r="1.6"/><path d="m7 7 3.5 3.5M17 7l-3.5 3.5M7 17l3.5-3.5M17 17l-3.5-3.5"/></svg>
            </span>
            <span class="bp-kimi-mode-copy">
              <span class="bp-kimi-mode-name">Swarm</span>
              <span class="bp-kimi-mode-hint">并行子代理</span>
            </span>
            <span v-if="swarmMode" class="bp-kimi-mode-check" aria-hidden="true">✓</span>
          </button>
        </template>
      </div>
    </div>
    <Teleport to="body">
      <div v-if="activeBlock" class="bp-paste-modal-mask" @click.self="openBlockId = ''" @keydown.esc.stop="openBlockId = ''">
        <div class="bp-paste-modal" role="dialog" aria-modal="true" :aria-label="activeBlock.title || '粘贴的文本'">
          <div class="bp-paste-modal-head">
            <div class="bp-paste-modal-titles">
              <h3>{{ activeBlock.title || '粘贴的文本' }}</h3>
              <p>
                <span>{{ activeBlockStats.lines }} 行 · {{ activeBlockCharsLabel }} 个字符</span>
                <span v-if="activeBlock.originLabel" class="bp-paste-modal-origin"> · {{ activeBlock.originLabel }}</span>
              </p>
            </div>
            <button type="button" class="bp-paste-modal-x" aria-label="关闭" title="关闭" @click="openBlockId = ''">×</button>
          </div>
          <div class="bp-paste-modal-body">{{ activeBlock.content }}</div>
          <div class="bp-paste-modal-foot">
            <button type="button" class="bp-paste-modal-copy" @click="copyActiveBlock">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8" y="8" width="11" height="11" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>
              <span>{{ blockCopied ? '已复制' : '复制' }}</span>
            </button>
            <button type="button" class="bp-paste-modal-close" @click="openBlockId = ''">
              <span class="bp-paste-modal-close-x">×</span>
              <span>关闭</span>
            </button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.bp-kimi-composer { position: relative; flex: none; margin: 5px 12px 10px; padding: 0; container-type: inline-size; }
.bp-kimi-card { position: relative; padding: 7px 12px 4px; border: 1px solid var(--bm-border-default); border-radius: 32px; corner-shape: superellipse(1.5); background: color-mix(in srgb, var(--bm-bg-card) 94%, transparent); box-shadow: 0 5px 16px -4px rgb(0 0 0 / .07); transition: border-radius 180ms ease, box-shadow 180ms ease, border-color 180ms ease; }
.bp-kimi-composer.is-expanded { flex: 1; min-height: 0; display: flex; flex-direction: column; margin-top: 6px; }
.bp-kimi-composer.is-expanded .bp-kimi-card { flex: 1; min-height: 0; display: flex; flex-direction: column; padding-top: 10px; border-radius: 22px; border-color: var(--bm-border-strong); box-shadow: 0 12px 32px -12px rgb(0 0 0 / .18), 0 2px 8px rgb(0 0 0 / .04); }
.bp-kimi-composer.is-expanded .bp-kimi-input-row { flex: 1; min-height: 0; align-items: stretch; }
.bp-kimi-composer.is-expanded .bp-kimi-dictation { flex: 1; min-height: 0; align-items: stretch; }
.bp-kimi-composer.is-expanded .bp-kimi-textarea { height: 100% !important; max-height: none; min-height: 0; padding-right: 38px; }
.bp-kimi-expand-btn { position: absolute; top: 50%; right: 7px; transform: translateY(-50%); z-index: 5; display: grid; place-items: center; width: 28px; height: 28px; padding: 0; border: 0; border-radius: 8px; background: transparent; color: var(--bm-text-muted); cursor: pointer; transition: color 140ms ease, transform 140ms ease; }
.bp-kimi-expand-btn:hover { background: transparent; color: var(--bm-text-primary); }
.bp-kimi-expand-btn:active { transform: translateY(-50%) scale(.92); }
.bp-kimi-expand-btn svg { width: 14px; height: 14px; }
.bp-kimi-composer.is-expanded .bp-kimi-expand-btn { top: 15px; transform: none; }
.bp-kimi-composer.is-expanded .bp-kimi-expand-btn:active { transform: scale(.92); }
.bp-kimi-composer.is-dragging .bp-kimi-card { border-color: var(--bm-accent-blue); background: color-mix(in srgb, var(--bm-accent-blue) 6%, var(--bm-bg-card)); }
.bp-kimi-composer.is-disabled { opacity: .78; }
.bp-kimi-compose-blocked { display: flex; align-items: center; gap: 8px; padding: 0 16px 6px; color: var(--bm-text-muted); font-size: 11px; }
.bp-kimi-compose-link { border: 0; background: transparent; color: var(--bm-accent-blue); font-size: 11px; text-decoration: underline; }
.bp-kimi-compose-notice, .bp-kimi-compose-error { margin: 0; padding: 0 16px 6px; font-size: 12px; }
.bp-kimi-compose-notice { color: var(--bm-text-muted); }
.bp-kimi-compose-error { color: #b91c1c; }
.bp-kimi-context-row { display: flex; flex-wrap: wrap; gap: 5px; padding: 0 16px 4px; }
.bp-kimi-context-pill { display: inline-flex; align-items: center; gap: 5px; height: 26px; padding: 0 9px; border: 1px solid var(--bm-border-subtle); border-radius: 7px; background: var(--bm-bg-sidebar); color: var(--bm-text-secondary); font-size: 13px; transition: background var(--kimi-duration-fast) var(--kimi-ease-out), border-color var(--kimi-duration-fast) var(--kimi-ease-out), color var(--kimi-duration-fast) var(--kimi-ease-out); }
.bp-kimi-context-pill:hover { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.bp-kimi-context-pill.is-plan { border-color: color-mix(in srgb, var(--bm-accent-blue) 45%, var(--bm-border-subtle)); color: var(--bm-accent-blue); background: color-mix(in srgb, var(--bm-accent-blue) 6%, transparent); }
.bp-kimi-context-pill svg { width: 14px; height: 14px; flex: none; }
.bp-kimi-todo-pop { position: absolute; left: 8px; bottom: calc(100% + 8px); z-index: 35; width: min(360px, 84vw); max-height: 260px; overflow: auto; padding: 7px 9px; border: 1px solid var(--bm-border-default); border-radius: 10px; background: var(--bm-bg-card); box-shadow: var(--bm-shadow-md, 0 18px 50px rgb(0 0 0 / .18)); animation: kimi-menu-in var(--kimi-duration-base) var(--kimi-ease-out); }
.bp-kimi-todo-pop p { display: flex; align-items: flex-start; gap: 7px; margin: 0; padding: 5px 2px; color: var(--bm-text-secondary); font-size: 13px; line-height: 1.45; }
.bp-kimi-todo-pop p.is-done { color: var(--bm-text-muted); text-decoration: line-through; }
.bp-kimi-todo-pop p.is-in_progress { color: var(--bm-text-primary); }
.bp-kimi-todo-icon { flex: none; width: 13px; color: var(--bm-accent-blue); font: 10px var(--bm-font-data); }
.bp-kimi-context-pill.is-task { border-color: color-mix(in srgb, #0ea5e9 40%, var(--bm-border-subtle)); color: #0369a1; background: color-mix(in srgb, #0ea5e9 6%, transparent); }
.bp-kimi-task-pop { position: absolute; left: 8px; bottom: calc(100% + 8px); z-index: 35; width: min(540px, 92vw); max-height: 380px; overflow: auto; padding: 8px 10px; border: 1px solid var(--bm-border-default); border-radius: 12px; background: var(--bm-bg-card); box-shadow: var(--bm-shadow-md, 0 18px 50px rgb(0 0 0 / .18)); animation: kimi-menu-in var(--kimi-duration-base) var(--kimi-ease-out); }
.bp-kimi-task-head { display: flex; align-items: baseline; gap: 8px; padding: 2px 2px 7px; color: var(--bm-text-primary); font-size: 12.5px; font-weight: 600; }
.bp-kimi-task-sub { color: var(--bm-text-muted); font-weight: 400; font-size: 11.5px; }
.bp-kimi-task { padding: 5px 2px; border-top: 1px solid var(--bm-border-subtle); }
.bp-kimi-task-row { display: flex; align-items: center; gap: 7px; }
.bp-kimi-task-dot { flex: none; width: 7px; height: 7px; border-radius: 50%; background: #22c55e; box-shadow: 0 0 0 2px color-mix(in srgb, #22c55e 20%, transparent); }
.bp-kimi-task-cmd { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--bm-text-secondary); font: 12.5px var(--bm-font-data); }
.bp-kimi-task-time { flex: none; color: var(--bm-text-muted); font: 11.5px var(--bm-font-data); }
.bp-kimi-task-action { flex: none; height: 24px; padding: 0 8px; border: 1px solid var(--bm-border-subtle); border-radius: 6px; background: transparent; color: var(--bm-text-secondary); font-size: 12px; }
.bp-kimi-task-action:hover { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.bp-kimi-task-action.is-stop:hover { border-color: #dc2626; color: #dc2626; }
.bp-kimi-task-output { max-height: 180px; margin: 6px 0 2px; padding: 7px 8px; overflow: auto; border-radius: 7px; background: var(--bm-bg-sidebar); color: var(--bm-text-secondary); font: 11px/1.5 var(--bm-font-mono); white-space: pre-wrap; word-break: break-all; }
.bp-kimi-thinking { flex: none; color: var(--bm-accent-blue); font-size: 11px; }
.bp-kimi-mode-btn.is-danger { color: #dc2626; }
.bp-kimi-mode-btn.is-danger:hover:not(:disabled) { background: color-mix(in srgb, #dc2626 8%, transparent); color: #dc2626; }
.bp-kimi-context-btn { position: relative; display: grid; place-items: center; width: 28px; height: 28px; flex: none; padding: 0; border: 0; border-radius: 50%; background: transparent; cursor: pointer; transition: background 140ms ease, transform 120ms ease; }
.bp-kimi-context-btn:hover { background: var(--bm-bg-hover); }
.bp-kimi-context-btn:active { transform: scale(.94); }
.bp-kimi-context-btn:focus-visible { outline: 2px solid color-mix(in srgb, var(--bm-accent-blue) 55%, transparent); outline-offset: 1px; }
.bp-kimi-context-btn::after { content: attr(data-tip); position: absolute; left: 50%; bottom: calc(100% + 8px); z-index: 90; padding: 5px 10px; border-radius: 8px; background: #2b2a26; color: #fff; font: 500 12px/1.4 var(--bm-font-body); white-space: nowrap; pointer-events: none; opacity: 0; transform: translate(-50%, 3px); box-shadow: 0 6px 18px rgb(0 0 0 / .18); transition: opacity 110ms ease, transform 110ms ease; }
.bp-kimi-context-btn:hover::after, .bp-kimi-context-btn:focus-visible::after { opacity: 1; transform: translate(-50%, 0); }
.bp-kimi-model-ring { width: 16px; height: 16px; flex: none; border-radius: 50%; background: conic-gradient(from 180deg, var(--bm-accent-blue) 0 var(--ring-fill, 28%), var(--bm-border-default) var(--ring-fill, 28%) 100%); -webkit-mask: radial-gradient(farthest-side, transparent calc(100% - 2.6px), #000 calc(100% - 2.2px)); mask: radial-gradient(farthest-side, transparent calc(100% - 2.6px), #000 calc(100% - 2.2px)); }
.bp-kimi-model-ring.is-busy { animation: bp-kimi-ring-spin 1.15s linear infinite; }
@keyframes bp-kimi-ring-spin { to { transform: rotate(360deg); } }
.bp-kimi-round { display: grid; place-items: center; width: 32px; height: 32px; flex: none; padding: 0; border: 0; border-radius: 50%; background: var(--bm-bg-hover); color: var(--bm-text-muted); transition: background 140ms ease, color 140ms ease; }
.bp-kimi-round.is-send:not(:disabled) { background: var(--bm-primary); color: #fff; }
.bp-kimi-round.is-send:not(:disabled):hover { background: var(--bm-primary-hover); }
.bp-kimi-round.is-send:disabled { color: var(--bm-text-muted); }
.bp-kimi-round.is-send svg { width: 16px; height: 16px; }
.bp-kimi-round.is-stop { background: #f6e8e4; color: #a13a2f; }
.bp-kimi-round.is-stop:hover { background: #f0dbd5; color: #8b2f26; }
.bp-kimi-round.is-stop svg { width: 22px; height: 22px; }
.bp-kimi-round svg { width: 15px; height: 15px; }
.bp-kimi-queue-count { padding: 1px 5px; border-radius: 999px; background: var(--bm-bg-hover); color: var(--bm-text-muted); font-size: 10px; }
.bp-kimi-plugin-chip-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 12px 16px 0; }
.bp-kimi-plugin-chip { display: inline-flex; align-items: center; gap: 8px; height: 32px; padding: 4px 8px 4px 4px; border: 1px solid color-mix(in srgb, var(--bm-primary) 18%, var(--bm-border-default)); border-radius: 8px; background: color-mix(in srgb, var(--bm-primary) 7%, var(--bm-bg-card)); color: var(--bm-primary); font-size: 13px; font-weight: 600; }
.bp-kimi-plugin-chip-glyph { border-radius: 6px; }
.bp-kimi-plugin-chip-name { line-height: 1; }
.bp-kimi-plugin-chip-x { display: inline-grid; place-items: center; width: 20px; height: 20px; padding: 0; border: 0; border-radius: 999px; background: transparent; color: var(--bm-text-muted); cursor: pointer; }
.bp-kimi-plugin-chip-x:hover { background: color-mix(in srgb, var(--bm-primary) 12%, transparent); color: var(--bm-primary); }
.bp-kimi-plus-btn .bp-kimi-plus-icon { transition: transform 160ms ease; }
.bp-kimi-plus-btn .bp-kimi-plus-icon.rotated { transform: rotate(45deg); }
.bp-kimi-plus-menu { position: absolute; left: 8px; bottom: calc(100% + 8px); z-index: 45; width: min(300px, 88vw); padding: 6px; border: 1px solid var(--bm-border-default); border-radius: 14px; background: var(--bm-bg-card); box-shadow: var(--bm-shadow-md, 0 14px 36px rgb(0 0 0 / .16)); overflow: hidden; box-sizing: border-box; }
.bp-plus-action-row, .bp-plus-market-row { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 32px; padding: 4px 8px; border: 0; border-radius: 8px; background: transparent; color: var(--bm-text-primary); text-align: left; cursor: pointer; box-sizing: border-box; }
.bp-plus-action-row:hover, .bp-plus-market-row:hover { background: var(--bm-bg-hover); }
.bp-plus-action-icon { display: inline-grid; place-items: center; width: 20px; height: 20px; color: var(--bm-text-primary); flex: none; }
.bp-plus-action-icon svg { width: 16px; height: 16px; }
.bp-plus-action-icon.is-accent { color: var(--bm-primary); }
.bp-plus-action-title { font-size: 13px; font-weight: 500; line-height: 20px; }
.bp-plus-plugin-head { display: flex; align-items: center; justify-content: space-between; padding: 4px 8px 2px; color: var(--bm-text-muted); font-size: 11.5px; line-height: 18px; }
.bp-plus-browse { padding: 0; border: 0; background: transparent; color: var(--bm-text-muted); font-size: 11.5px; line-height: 18px; cursor: pointer; }
.bp-plus-browse:hover { color: var(--bm-primary); }
.bp-plus-plugin-list { max-height: 188px; overflow-y: auto; padding: 0; display: flex; flex-direction: column; gap: 2px; scrollbar-width: thin; }
.bp-plus-plugin-row { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 34px; padding: 2px 8px; border: 0; border-radius: 8px; background: transparent; text-align: left; cursor: pointer; box-sizing: border-box; }
.bp-plus-plugin-row:hover:not(:disabled), .bp-plus-plugin-row.is-selected { background: var(--bm-bg-hover); }
.bp-plus-plugin-avatar { display: inline-grid; place-items: center; width: 20px; height: 20px; background: transparent; flex: none; }
.bp-plus-plugin-name { color: var(--bm-text-primary); font-size: 13px; font-weight: 600; flex: none; max-width: 44%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; line-height: 18px; }
.bp-plus-plugin-desc { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--bm-text-muted); font-size: 11.5px; line-height: 18px; }
.bp-plus-plugin-tag { margin-left: auto; flex: none; padding: 0 6px; border-radius: 999px; background: color-mix(in srgb, #d97706 12%, transparent); color: #b45309; font-size: 10.5px; line-height: 16px; }
.bp-plus-plugin-desc:not(.bp-plus-plugin-tag) { flex: 1; }
.bp-plus-empty { padding: 8px 6px; color: var(--bm-text-muted); font-size: 12px; text-align: center; }
.bp-plus-market-row { margin-top: 4px; padding: 4px 8px; border-top: 1px solid var(--bm-border-subtle); border-radius: 0 0 8px 8px; }
.bp-plus-error { margin: 4px 0 0; padding: 6px 8px; border-radius: 8px; color: #b42318; font-size: 11.5px; line-height: 1.4; background: color-mix(in srgb, #ef4444 6%, transparent); }

.bp-kimi-attachments { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 8px; padding: 2px 2px 8px; }
.bp-kimi-attachment { display: inline-flex; align-items: center; gap: 5px; max-width: 240px; height: 28px; padding: 0 4px 0 5px; border: 1px solid var(--bm-border-subtle); border-radius: 7px; background: var(--bm-bg-sidebar); font-size: 12px; }
.bp-kimi-attachment img { width: 18px; height: 18px; border-radius: 4px; object-fit: cover; }
.bp-kimi-attachment.is-image { position: relative; display: block; width: 64px; height: 64px; max-width: none; padding: 0; border-radius: 12px; overflow: hidden; background: var(--bm-bg-sidebar); flex: none; }
.bp-kimi-attachment-thumb { display: grid; place-items: center; width: 100%; height: 100%; padding: 0; border: 0; border-radius: inherit; background: transparent; color: var(--bm-text-muted); cursor: zoom-in; }
.bp-kimi-attachment.is-image .bp-kimi-attachment-thumb img { display: block; width: 100%; height: 100%; border-radius: 0; object-fit: cover; }
.bp-kimi-attachment.is-image .bp-kimi-attachment-kind { font-size: 10px; }
.bp-kimi-attachment-index { position: absolute; right: 4px; bottom: 4px; z-index: 2; display: grid; place-items: center; min-width: 17px; height: 17px; padding: 0 4px; border-radius: 999px; background: rgba(23, 24, 26, .72); color: #fff; font: 600 9.5px/1 var(--font-mono, ui-monospace); font-style: normal; pointer-events: none; }
.bp-kimi-attachment-tools { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; gap: 5px; background: rgb(0 0 0 / .34); opacity: 0; pointer-events: none; transition: opacity 120ms ease; }
.bp-kimi-attachment.is-image:hover .bp-kimi-attachment-tools, .bp-kimi-attachment.is-image:focus-within .bp-kimi-attachment-tools { opacity: 1; }
.bp-kimi-attachment-tool { display: grid; place-items: center; width: 24px; height: 24px; padding: 0; border: 0; border-radius: 8px; background: rgb(24 24 24 / .78); color: #fff; font: 600 13px/1 var(--bm-font-data, var(--bm-font-body)); cursor: pointer; transition: background 120ms ease, scale 120ms ease; pointer-events: auto; }
.bp-kimi-attachment-tool:hover { background: rgb(24 24 24 / .95); }
.bp-kimi-attachment-tool:active { scale: .94; }
.bp-kimi-attachment-tool svg { width: 14px; height: 14px; }
.bp-kimi-attachment-kind { padding: 1px 4px; border-radius: 4px; background: var(--bm-bg-hover); color: var(--bm-text-muted); font-size: 9px; }
.bp-kimi-attachment-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--bm-text-secondary); }
.bp-kimi-attachment-remove { flex: none; width: 18px; height: 18px; padding: 0; border: 0; border-radius: 50%; background: transparent; color: var(--bm-text-muted); font-size: 14px; line-height: 1; }
.bp-kimi-attachment-remove:hover { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.bp-kimi-input-row { display: flex; align-items: flex-end; gap: 6px; }
.bp-kimi-dictation { position: relative; display: flex; flex: 1; min-width: 0; }
.bp-kimi-textarea { flex: 1; min-width: 0; min-height: 38px; max-height: 220px; padding: 6px 28px 6px 8px; border: 0; border-radius: 8px; background: transparent; color: var(--bm-text-primary); font: 14.5px/1.5 var(--bm-font-body); resize: none; outline: none; }
.bp-kimi-textarea.is-dictating { color: transparent; caret-color: var(--bm-text-primary); }
.bp-kimi-ghost { position: absolute; inset: 0; overflow: hidden; padding: 6px 8px; color: var(--bm-text-primary); font: 14.5px/1.5 var(--bm-font-body); white-space: pre-wrap; pointer-events: none; }
.bp-kimi-ghost-char { animation: bp-kimi-ghost-in 300ms ease both; transition: color 460ms ease; }
@keyframes bp-kimi-ghost-in { from { opacity: 0; } }
.bp-kimi-textarea::placeholder { color: var(--bm-text-muted); }
.bp-kimi-textarea:disabled { cursor: not-allowed; }
.bp-kimi-send { display: grid; place-items: center; width: 32px; height: 32px; flex: none; margin-bottom: 2px; padding: 0; border: 0; border-radius: 50%; background: var(--bm-primary); color: #fff; }
.bp-kimi-send:hover:not(:disabled) { filter: brightness(1.06); }
.bp-kimi-send:disabled { background: var(--bm-bg-hover); color: var(--bm-text-muted); }
.bp-kimi-send.is-stop { background: #dc2626; }
.bp-kimi-send svg { width: 17px; height: 17px; }
.bp-kimi-toolbar { display: flex; align-items: center; gap: 4px; min-width: 0; padding-top: 4px; }
.bp-kimi-tool { display: inline-flex; align-items: center; gap: 4px; height: 28px; padding: 0 8px; border: 0; border-radius: 6px; background: transparent; color: var(--bm-text-muted); font-size: 13.5px; }
.bp-kimi-tool:hover:not(:disabled) { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.bp-kimi-tool:disabled { opacity: .55; }
.bp-kimi-tool svg { width: 14px; height: 14px; }
.bp-kimi-tool.is-model { max-width: 250px; height: 28px; padding: 0 10px; border-radius: 999px; background: color-mix(in srgb, var(--bm-accent-blue) 9%, transparent); color: var(--bm-text-primary); }
.bp-kimi-tool.is-model:hover:not(:disabled) { background: color-mix(in srgb, var(--bm-accent-blue) 16%, transparent); color: var(--bm-text-primary); }
.bp-kimi-tool.is-model .bp-kimi-model-caret { width: 12px; height: 12px; flex: none; color: var(--bm-text-muted); }
.bp-kimi-tool-text { max-width: 120px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bp-kimi-model-glyph { display: none; flex: none; }
@container (max-width: 380px) {
  .bp-kimi-tool-text, .bp-kimi-thinking, .bp-kimi-pill-text, .bp-kimi-root-label { display: none; }
  .bp-kimi-mode-btn { width: 28px; padding: 0; justify-content: center; }
  .bp-kimi-tool.is-model { padding: 0 8px; gap: 3px; }
  .bp-kimi-model-glyph { display: block; width: 14px; height: 14px; }
  .bp-kimi-context-pill { padding: 0 6px; gap: 0; }
  .bp-kimi-context-row { gap: 4px; padding-left: 10px; padding-right: 10px; }
}
.bp-kimi-chip { padding: 1px 6px; border: 1px solid var(--bm-border-subtle); border-radius: 999px; color: var(--bm-text-muted); font-size: 9px; }
.bp-kimi-chip.is-plan { border-color: var(--bm-accent-blue); color: var(--bm-accent-blue); }
.bp-kimi-context-ring { position: relative; display: inline-grid; place-items: center; width: 18px; height: 18px; margin-left: 1px; flex: none; cursor: help; }
.bp-kimi-context-ring svg { width: 16px; height: 16px; transform: rotate(-90deg); }
.bp-kimi-context-ring circle { fill: none; stroke-width: 2.4; }
.bp-kimi-context-ring .track { stroke: color-mix(in srgb, var(--bm-text-muted) 26%, transparent); }
.bp-kimi-context-ring .fill { stroke: var(--bm-accent-blue); stroke-linecap: round; transition: stroke-dasharray 240ms ease; }
.bp-kimi-context-ring::after { content: attr(data-tooltip); position: absolute; right: -2px; bottom: calc(100% + 7px); z-index: 95; padding: 6px 9px; border-radius: 7px; background: var(--bm-text-primary); color: #fff; font: 10.5px/1.5 var(--bm-font-body); white-space: pre-line; text-align: left; opacity: 0; transform: translateY(2px); pointer-events: none; box-shadow: 0 4px 14px rgb(55 53 47 / .18); transition: opacity 120ms ease, transform 120ms ease; }
.bp-kimi-context-ring:hover::after { opacity: 1; transform: none; }
.bp-kimi-toolbar-spacer { flex: 1; }
.bp-kimi-tool.is-voice { width: 28px; padding: 0; justify-content: center; }
.bp-kimi-tool.is-voice svg { width: 15px; height: 15px; }
.bp-kimi-tool.is-voice.is-listening { color: var(--bm-accent-red); background: color-mix(in srgb, var(--bm-accent-red) 10%, transparent); }
.bp-kimi-tool.is-voice.is-listening svg { animation: bp-voice-breathe 1.5s ease-in-out infinite; }
.bp-kimi-voice-strip { display: flex; align-items: center; gap: 8px; padding: 3px 6px 7px; font-size: 11px; color: var(--bm-text-tertiary); }
.bp-kimi-voice-dot { flex: none; width: 6px; height: 6px; border-radius: 50%; background: var(--bm-accent-blue); }
.bp-kimi-voice-dot.is-busy { animation: bp-voice-pulse 1.1s ease-in-out infinite; }
.bp-kimi-voice-label { flex: none; color: var(--bm-text-primary); font-weight: 550; }
.bp-kimi-voice-meta { flex: none; color: var(--bm-text-secondary); font-variant-numeric: tabular-nums; }
.bp-kimi-voice-track { position: relative; flex: 1; min-width: 56px; height: 3px; border-radius: 99px; background: color-mix(in srgb, var(--bm-text-tertiary) 24%, transparent); overflow: hidden; }
.bp-kimi-voice-track i { position: absolute; inset: 0 auto 0 0; border-radius: inherit; background: var(--bm-accent-blue); transition: width .2s ease; }
.bp-kimi-voice-bar { display: flex; align-items: center; gap: 8px; padding: 2px 2px 4px; }
.bp-kimi-voice-x { display: grid; place-items: center; width: 28px; height: 28px; flex: none; padding: 0; border: 0; border-radius: 50%; background: var(--bm-bg-hover); color: var(--bm-text-secondary); cursor: pointer; transition: background 140ms ease, color 140ms ease; }
.bp-kimi-voice-x:hover { background: color-mix(in srgb, var(--bm-text-primary) 12%, transparent); color: var(--bm-text-primary); }
.bp-kimi-voice-x svg { width: 13px; height: 13px; }
.bp-kimi-voice-wave { display: block; flex: 1; min-width: 0; height: 26px; overflow: hidden; color: var(--bm-text-secondary); }
.bp-kimi-round.is-record-stop { background: color-mix(in srgb, var(--bm-text-primary) 9%, transparent); color: var(--bm-text-primary); }
.bp-kimi-round.is-record-stop:hover { background: color-mix(in srgb, var(--bm-text-primary) 15%, transparent); }
.bp-kimi-round.is-record-stop svg { width: 16px; height: 16px; }
.bp-kimi-voice-action { flex: none; height: 20px; padding: 0 9px; border: 1px solid color-mix(in srgb, var(--bm-accent-blue) 34%, transparent); border-radius: 99px; background: color-mix(in srgb, var(--bm-accent-blue) 8%, transparent); color: var(--bm-accent-blue); font: inherit; cursor: pointer; }
.bp-kimi-voice-action:hover { background: color-mix(in srgb, var(--bm-accent-blue) 16%, transparent); }
@keyframes bp-voice-pulse { 0%, 100% { opacity: .35; transform: scale(.85); } 50% { opacity: 1; transform: scale(1); } }
@keyframes bp-voice-breathe { 0%, 100% { opacity: .72; transform: scale(.94); } 50% { opacity: 1; transform: scale(1.07); } }
@media (prefers-reduced-motion: reduce) {
  .bp-kimi-voice-dot.is-busy, .bp-kimi-tool.is-voice.is-listening svg { animation: none; }

  .bp-kimi-ghost-char { animation: none; transition: none; }
}
.bp-kimi-queue-mode { height: 22px; padding: 0 7px; border: 1px solid var(--bm-border-subtle); border-radius: 999px; background: transparent; color: var(--bm-text-muted); font-size: 9px; }
.bp-kimi-queue-mode.active { border-color: var(--bm-accent-blue); color: var(--bm-accent-blue); background: color-mix(in srgb, var(--bm-accent-blue) 8%, transparent); }
.bp-kimi-root { max-width: 220px; height: 22px; padding: 0 4px; border: 1px solid var(--bm-border-subtle); border-radius: 6px; background: var(--bm-bg-card); color: var(--bm-text-muted); font-size: 9px; }
.bp-kimi-root-label { max-width: 220px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--bm-text-muted); font: 9px var(--bm-font-data); }
.bp-kimi-toolbar + .bp-kimi-menu:not(.bp-kimi-model-menu):not(.bp-kimi-context-menu), .bp-kimi-composer > .bp-kimi-menu:not(.bp-kimi-model-menu):not(.bp-kimi-context-menu) { bottom: calc(100% + 6px); }
.bp-kimi-menu.bp-kimi-context-menu { position: fixed; z-index: 60; width: 178px; padding: 4px; bottom: auto; }
.bp-kimi-context-menu button { display: flex; align-items: center; justify-content: space-between; width: 100%; height: 30px; padding: 0 9px; border: 0; border-radius: 5px; background: transparent; color: var(--bm-text-primary); text-align: left; font-size: 13px; }
.bp-kimi-context-menu button:hover { background: var(--bm-bg-hover); }
.bp-kimi-shortcut { color: var(--bm-text-muted); font: 11px var(--bm-font-data); }
.bp-kimi-context-sep { display: block; height: 1px; margin: 4px 6px; background: var(--bm-border-subtle); }
.bp-kimi-menu { position: absolute; z-index: 40; width: min(340px, 80vw); border: 1px solid var(--bm-border-default); border-radius: 10px; background: var(--bm-bg-card); box-shadow: var(--bm-shadow-md, 0 18px 50px rgb(0 0 0 / .18)); overflow: hidden; }
.bp-kimi-mode-menu { left: 8px; bottom: calc(100% + 8px); width: min(340px, 84vw); }
.bp-kimi-menu-body { max-height: 320px; overflow: auto; padding: 4px 6px 8px; }
.bp-kimi-mode-head { margin: 4px 8px 8px; color: var(--bm-text-secondary); font-size: 13px; font-weight: 600; }
.bp-kimi-menu-label { margin: 10px 6px 3px; color: var(--bm-text-muted); font: 600 9px var(--bm-font-data); letter-spacing: .06em; text-transform: uppercase; }
.bp-kimi-mode-row { display: grid; grid-template-columns: 24px minmax(0, 1fr) 14px; align-items: start; gap: 10px; width: 100%; padding: 8px; border: 0; border-radius: 9px; background: transparent; color: var(--bm-text-primary); text-align: left; cursor: pointer; }
.bp-kimi-mode-row:hover, .bp-kimi-mode-row.active { background: var(--bm-bg-hover); }
.bp-kimi-mode-icon { display: grid; place-items: center; width: 24px; height: 20px; color: var(--bm-text-secondary); }
.bp-kimi-mode-icon svg { width: 18px; height: 18px; }
.bp-kimi-mode-icon.is-danger { color: var(--bm-accent-red); }
.bp-kimi-mode-copy { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.bp-kimi-mode-name { font-size: 13px; font-weight: 600; line-height: 1.35; }
.bp-kimi-mode-hint { color: var(--bm-text-muted); font-size: 11.5px; line-height: 1.45; white-space: normal; }
.bp-kimi-mode-row.is-danger .bp-kimi-mode-name { color: var(--bm-accent-red); }
.bp-kimi-mode-row.is-danger .bp-kimi-mode-hint { color: color-mix(in srgb, var(--bm-accent-red) 62%, var(--bm-text-muted)); }
.bp-kimi-mode-check { color: var(--bm-text-primary); font-size: 12px; line-height: 20px; text-align: center; }

.bp-kimi-text-blocks { display: flex; flex-wrap: wrap; gap: 6px; padding: 2px 0 6px; }
.bp-paste-modal-mask { position: fixed; inset: 0; z-index: 1300; display: flex; align-items: center; justify-content: center; padding: 24px; background: rgb(0 0 0 / .32); }
.bp-paste-modal { display: flex; flex-direction: column; width: min(640px, 100%); max-height: min(80vh, 780px); padding: 22px 24px 20px; border-radius: 16px; background: var(--bm-bg-card); color: var(--bm-text-primary); box-shadow: 0 24px 64px rgb(0 0 0 / .28); font-family: var(--bm-font-ui); }
.bp-paste-modal-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; }
.bp-paste-modal-titles h3 { margin: 0; font: 650 17px/1.35 var(--bm-font-ui); }
.bp-paste-modal-titles p { margin: 5px 0 0; color: var(--bm-text-tertiary, var(--bm-text-muted)); font: 400 13px/1.45 var(--bm-font-ui); }
.bp-paste-modal-origin { overflow-wrap: anywhere; }
.bp-paste-modal-x { display: grid; place-items: center; width: 28px; height: 28px; padding: 0; border: 0; border-radius: 8px; background: transparent; color: var(--bm-text-secondary); font-size: 20px; line-height: 1; cursor: pointer; }
.bp-paste-modal-x:hover { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.bp-paste-modal-body { flex: 1; min-height: 180px; margin-top: 16px; padding: 14px 16px; overflow: auto; border: 1px solid color-mix(in srgb, var(--bm-accent-blue) 45%, var(--bm-border-default)); border-radius: 10px; background: var(--bm-bg-card); font: 400 13.5px/1.75 var(--bm-font-ui); white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; }
.bp-paste-modal-foot { display: flex; align-items: center; justify-content: flex-end; gap: 14px; margin-top: 16px; }
.bp-paste-modal-copy { display: inline-flex; align-items: center; gap: 6px; height: 34px; padding: 0 10px; border: 0; border-radius: 8px; background: transparent; color: var(--bm-text-primary); font: 500 13px/1 var(--bm-font-ui); cursor: pointer; }
.bp-paste-modal-copy:hover { background: var(--bm-bg-hover); }
.bp-paste-modal-copy svg { width: 15px; height: 15px; }
.bp-paste-modal-close { display: inline-flex; align-items: center; gap: 7px; height: 36px; padding: 0 18px; border: 0; border-radius: 9px; background: #1f1e1c; color: #fff; font: 500 13.5px/1 var(--bm-font-ui); cursor: pointer; }
.bp-paste-modal-close:hover { background: #353330; }
.bp-paste-modal-close-x { font-size: 16px; line-height: 1; }
</style>

<style>
.bp-kimi-composer.is-hub-landing-bar .bp-kimi-card { position: relative; z-index: 2; background: #ffffff; }
.bp-kimi-editable { box-sizing: border-box; overflow-y: auto; white-space: pre-wrap; overflow-wrap: break-word; word-break: break-word; cursor: text; }
.bp-kimi-editable.is-empty::before { content: attr(data-placeholder); color: var(--bm-text-muted); pointer-events: none; }
.bp-kimi-editable.is-dictating { color: transparent; }
.bp-kimi-editable.is-dictating .bp-kimi-inline-plugin { opacity: 0; }
.bp-kimi-inline-comment { display: inline-flex; align-items: baseline; max-width: 100%; margin: 0 2px; vertical-align: baseline; user-select: none; -webkit-user-select: none; }
.bp-kimi-editable.is-dictating .bp-kimi-inline-comment { opacity: 0; }
.bp-kimi-inline-plugin { display: inline-flex; align-items: center; gap: 5px; height: 22px; padding: 1px 6px 1px 3px; margin: 0 2px; border-radius: 6px; background: color-mix(in srgb, var(--bm-primary) 9%, transparent); color: var(--bm-primary); font-size: 13px; font-weight: 500; line-height: 20px; vertical-align: -4px; white-space: nowrap; user-select: none; -webkit-user-select: none; }
.bp-kimi-inline-plugin-icon { display: inline-grid; place-items: center; width: 16px; height: 16px; flex: none; }
.bp-kimi-inline-plugin-name { line-height: 20px; }
.bp-kimi-inline-plugin-x { display: inline-grid; place-items: center; width: 14px; height: 14px; margin-left: 1px; border-radius: 50%; color: var(--bm-text-muted); font-size: 13px; line-height: 1; cursor: pointer; }
.bp-kimi-inline-plugin-x:hover { background: color-mix(in srgb, var(--bm-primary) 16%, transparent); color: var(--bm-primary); }

.bp-kimi-hub-landing-bar { position: relative; z-index: 1; display: flex; align-items: center; gap: 24px; margin: -10px 18px 0; padding: 17px 18px 11px; border-radius: 18px; background: #f6f6f7; }
.bp-hub-bar-btn { display: inline-flex; align-items: center; gap: 8px; padding: 3px 6px; border: 0; border-radius: 8px; background: transparent; color: #333333; font-size: 14px; font-weight: 400; line-height: 20px; cursor: pointer; white-space: nowrap; transition: background 160ms ease; }
.bp-hub-bar-btn:hover, .bp-hub-bar-btn.is-open { background: rgba(0, 0, 0, .045); }
.bp-hub-bar-btn > svg { width: 18px; height: 18px; flex: none; color: #5a5a5a; }
.bp-hub-bar-btn.is-bound { color: var(--bm-primary); }
.bp-hub-bar-btn.is-bound > svg { color: var(--bm-primary); }
.bp-hub-bar-label { max-width: 150px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bp-hub-bar-plugins-btn { gap: 0; }
.bp-hub-bar-tile-stack { display: inline-flex; align-items: center; margin-right: 10px; margin-left: 1px; }
.bp-hub-bar-mini-tile { position: relative; display: grid; place-items: center; width: 24px; height: 24px; border-radius: 6px; background: #ffffff; box-shadow: 0 0 0 1px rgba(0, 0, 0, .07), 0 1px 2px rgba(0, 0, 0, .04); flex: none; }
.bp-hub-bar-mini-tile + .bp-hub-bar-mini-tile { margin-left: -4px; }

.bp-hub-bar-plugin-menu { position: fixed; z-index: 2400; width: 250px; padding: 8px; border-radius: 14px; border: 1px solid rgba(0, 0, 0, .06); background: #ffffff; box-shadow: 0 12px 36px rgba(0, 0, 0, .14), 0 2px 8px rgba(0, 0, 0, .05); color: #222222; }
.bp-hub-bar-plugin-head { padding: 4px 10px 8px; font-size: 12px; color: #8a8a8e; line-height: 16px; }
.bp-hub-bar-plugin-list { max-height: 224px; overflow-y: auto; display: flex; flex-direction: column; gap: 2px; scrollbar-width: thin; }
.bp-hub-bar-plugin-row { display: flex; align-items: center; gap: 10px; width: 100%; min-height: 36px; padding: 4px 10px; border: 0; border-radius: 8px; background: transparent; color: #222222; font-size: 14px; text-align: left; cursor: pointer; }
.bp-hub-bar-plugin-row:hover { background: #f5f5f6; }
.bp-hub-bar-plugin-row.is-selected { background: rgba(0, 0, 0, .035); }
.bp-hub-bar-plugin-row.is-disabled-look { color: #999999; }
.bp-hub-bar-row-icon { display: inline-grid; place-items: center; width: 24px; height: 24px; flex: none; }
.bp-hub-bar-row-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bp-hub-bar-row-busy { color: #999999; font-size: 12px; }
.bp-hub-bar-plugin-empty { padding: 12px 10px; color: #999999; font-size: 12px; }
.bp-hub-bar-plugin-sep { height: 1px; margin: 6px 4px; background: rgba(0, 0, 0, .08); }
.bp-hub-bar-plugin-row.is-manage .bp-hub-bar-row-icon { color: #4a4a4c; }
.bp-hub-bar-project-menu { position: fixed; z-index: 2400; width: 268px; padding: 10px; border-radius: 16px; border: 1px solid rgba(0, 0, 0, .07); background: #ffffff; box-shadow: 0 14px 38px rgba(0, 0, 0, .14), 0 2px 8px rgba(0, 0, 0, .05); color: #222222; animation: bpHubProjMenuIn .16s cubic-bezier(.22, 1, .36, 1) both; }
@keyframes bpHubProjMenuIn { from { opacity: 0; transform: translateY(-4px); } to { opacity: 1; transform: none; } }
.bp-hub-bar-proj-list { display: flex; flex-direction: column; gap: 2px; }
.bp-hub-bar-proj-row { min-height: 40px; padding: 6px 12px; font-size: 14px; border-radius: 10px; }
.bp-hub-bar-proj-icon { color: #333333; width: 22px; }
.bp-hub-bar-proj-sep { margin: 8px 8px; }
@media (prefers-reduced-motion: reduce) { .bp-hub-bar-project-menu { animation: none; } }

.bp-hub-create-mask { position: fixed; inset: 0; z-index: 2600; display: grid; place-items: center; background: rgba(0, 0, 0, .34); backdrop-filter: blur(2px); }
.bp-hub-create-modal { width: min(560px, calc(100vw - 40px)); padding: 28px 32px 24px; border-radius: 20px; background: #ffffff; box-shadow: 0 24px 64px rgba(0, 0, 0, .22); color: #222222; }
.bp-hub-create-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 22px; }
.bp-hub-create-head h2 { margin: 0; font-size: 20px; font-weight: 600; color: #1f1f21; }
.bp-hub-create-close { display: grid; place-items: center; width: 32px; height: 32px; border: 0; border-radius: 8px; background: transparent; color: #6e6e73; cursor: pointer; }
.bp-hub-create-close:hover { background: #f2f2f4; color: #222222; }
.bp-hub-create-label { display: block; margin: 18px 0 10px; font-size: 15px; font-weight: 600; color: #222222; }
.bp-hub-create-label b { color: #e5484d; font-weight: 600; }
.bp-hub-create-input { width: 100%; height: 48px; padding: 0 16px; border: 1px solid rgba(0, 0, 0, .1); border-radius: 12px; background: #f5f5f6; color: #222222; font-size: 15px; box-sizing: border-box; outline: none; transition: border-color .15s ease, box-shadow .15s ease; }
.bp-hub-create-input::placeholder { color: #a0a0a6; }
.bp-hub-create-input:focus { border-color: var(--bm-accent-blue); background: #ffffff; box-shadow: 0 0 0 3px color-mix(in srgb, var(--bm-accent-blue) 14%, transparent); }
.bp-hub-create-path { display: flex; align-items: center; gap: 12px; width: 100%; height: 52px; padding: 0 16px; border: 1px solid transparent; border-radius: 12px; background: #f5f5f6; color: #6e6e73; font-size: 15px; text-align: left; cursor: pointer; box-sizing: border-box; transition: background .15s ease, border-color .15s ease; }
.bp-hub-create-path:hover { background: #efeff1; border-color: rgba(0, 0, 0, .1); color: #333333; }
.bp-hub-create-path svg { flex: none; color: #5a5a5e; }
.bp-hub-create-path span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bp-hub-create-error { margin: 12px 0 0; font-size: 13px; color: #d9383a; }
.bp-hub-create-foot { display: flex; justify-content: flex-end; gap: 12px; margin-top: 28px; }
.bp-hub-create-btn { min-width: 88px; height: 40px; padding: 0 22px; border: 0; border-radius: 10px; font-size: 14px; font-weight: 500; cursor: pointer; transition: background .15s ease, color .15s ease; }
.bp-hub-create-btn.is-ghost { background: #f5f5f6; color: #222222; }
.bp-hub-create-btn.is-ghost:hover:not(:disabled) { background: #ececef; }
.bp-hub-create-btn.is-primary { background: var(--bm-primary); color: #ffffff; }
.bp-hub-create-btn.is-primary:hover:not(:disabled) { background: var(--bm-primary-hover); }
.bp-hub-create-btn:disabled { cursor: default; }
.bp-hub-create-btn.is-primary:disabled { background: #e6e6e9; color: #a2a2a8; }
</style>
