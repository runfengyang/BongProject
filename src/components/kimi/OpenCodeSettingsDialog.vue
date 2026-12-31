<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useKimiLiveStore } from '../../stores/kimi-live-store'
import { errorMessage } from '../../stores/project-store'
import { uniqueCustomProviderId } from '../../utils/provider-id.mjs'
import VoiceSettingsPanel from './VoiceSettingsPanel.vue'

const props = defineProps({
  open: { type: Boolean, default: false },
  hub: { type: Boolean, default: false },
  embedded: { type: Boolean, default: false },
  projectId: { type: Number, default: 0 }
})
const emit = defineEmits(['close', 'codex-import'])
const store = useKimiLiveStore()
const settings = window.electronAPI?.opencode || null
const learning = window.electronAPI?.learning || null
const learningInfo = ref(null)
const keepLatexSessions = ref(false)
const latexThinking = ref('low')
const latexModel = ref('')
const latexThinkingOptions = [
  { id: 'low', label: '低（默认）' },
  { id: 'none', label: '关闭思考' },
  { id: 'high', label: '高' },
  { id: 'max', label: '最高' },
  { id: '', label: '跟随模型默认' }
]
const learningBusy = ref(false)

const tabs = computed(() => {
  if (props.hub) {
    return [
      { id: 'kernel', label: '内核' },
      { id: 'providers', label: 'Provider' },
      { id: 'models', label: '模型' },
      { id: 'permission', label: '权限' },
      { id: 'voice', label: '语音' }
    ]
  }
  return [
    { id: 'latex', label: 'LaTeX' },
    { id: 'skills', label: '技能' }
  ]
})
const permissionModes = [
  { id: 'manual', label: '请求批准', hint: '编辑外部文件和使用互联网时始终询问' },
  { id: 'yolo', label: '帮我批准', hint: '仅对检测到的风险操作请求批准' },
  { id: 'auto', label: '完全访问', hint: '可不受限制地访问互联网和你电脑上的任何文件' }
]
const tab = ref(props.hub ? 'kernel' : 'latex')
const info = ref(null)
const integrations = ref([])
const credentials = ref([])
const customProviders = ref([])
const skillSources = ref(null)
const loading = ref(false)
const busy = ref('')
const error = ref('')
const message = ref('')
const query = ref('')
const selectedId = ref('')
const keyInput = ref('')
const connectLabel = ref('')

const providerFormOpen = ref(false)
const editingProviderId = ref('')
const editingHasApiKey = ref(false)
const fallbackProviderId = ref('')
const providerBusy = ref(false)
const fetchingModels = ref(false)
const providerError = ref('')
const providerMessage = ref('')
const showApiKey = ref(false)
const providerForm = reactive({ id: '', name: '', protocol: 'openai_chat', baseURL: '', apiKey: '', attachments: true, models: [] })
const protocols = [
  { id: 'openai_chat', label: 'OpenAI 兼容 · Chat Completions' },
  { id: 'openai_responses', label: 'OpenAI 兼容 · Responses' },
  { id: 'openai', label: 'OpenAI 原生 · Responses' },
  { id: 'openai_chat_native', label: 'OpenAI 原生 · Chat Completions' },
  { id: 'deepseek', label: 'DeepSeek 原生 · Chat Completions' }
]
const DEFAULT_CONTEXT = 256000
function protocolLabel(id) {
  return protocols.find(item => item.id === id)?.label || String(id || '')
}
const takenProviderIds = computed(() => new Set([
  ...customProviders.value.map(item => String(item.id || '')),
  ...integrations.value.map(item => String(item.id || ''))
]))
const resolvedProviderId = computed(() => editingProviderId.value || uniqueCustomProviderId(providerForm.id.trim() || providerIdFrom(providerForm.name), takenProviderIds.value))
const providerInitial = computed(() => {
  const source = String(providerForm.name || 'P').trim()
  return (source.match(/[a-zA-Z0-9\u4e00-\u9fa5]/)?.[0] || 'P').toUpperCase()
})

const filtered = computed(() => {
  const needle = query.value.trim().toLowerCase()
  const rows = integrations.value.filter(item => item.preferred || needle)
  return rows
    .filter(item => !needle || item.id.toLowerCase().includes(needle) || item.name.toLowerCase().includes(needle))
    .slice(0, 40)
})
const selected = computed(() => integrations.value.find(item => item.id === selectedId.value) || null)
const connectedIds = computed(() => new Set(credentials.value.map(item => String(item.integrationID || item.integration_id || ''))))
const oauthMethods = computed(() => {
  const methods = Array.isArray(selected.value?.methods) ? selected.value.methods : []
  return methods.filter(method => method && method.type === 'oauth' && method.id)
})
const oauthAttempt = ref(null)
const oauthBusy = ref(false)
const oauthSubmitting = ref(false)
const oauthError = ref('')
const oauthNotice = ref('')
const oauthCode = ref('')
let oauthTimer = null
const OAUTH_METHOD_LABELS = {
  'chatgpt-token-sharing': '使用 ChatGPT 账号登录',
  'chatgpt-browser': 'ChatGPT 浏览器登录（旧版）',
  'chatgpt-headless': 'ChatGPT 设备码登录（旧版）'
}
function oauthMethodLabel(method) {
  return OAUTH_METHOD_LABELS[method.id] || method.label || '账号授权登录'
}
// OpenCode 的「Sign in with ChatGPT」用的是 OpenAI token-sharing 预览：账号为 Free 套餐时
// 换 token 会返回 400（OpenCode 只显示 Request failed: 400，不透出 OpenAI 的错误内容）。
function oauthFailureText(message) {
  const text = String(message || '')
  if (/Request failed:\s*400/i.test(text)) {
    return 'OpenAI 拒绝了授权（Request failed: 400）。常见原因是 ChatGPT 账号是 Free 套餐，该登录方式需要付费订阅；可以改用下方的「ChatGPT 浏览器登录（旧版）」'
  }
  return text || '授权失败，请重试'
}
function stopOAuthTimer() {
  if (oauthTimer) { clearTimeout(oauthTimer); oauthTimer = null }
}
async function cancelOAuth() {
  stopOAuthTimer()
  const attempt = oauthAttempt.value
  oauthAttempt.value = null
  oauthBusy.value = false
  oauthSubmitting.value = false
  oauthCode.value = ''
  oauthNotice.value = ''
  oauthError.value = ''
  if (attempt && settings?.oauthCancel) {
    await settings.oauthCancel(attempt.integrationID, attempt.attemptID).catch(() => {})
  }
}
async function refreshAfterOAuth() {
  await load()
  await new Promise(resolve => setTimeout(resolve, 800))
  await store.refreshStatus?.(true).catch(() => {})
  await store.loadModels?.()
}
async function pollOAuth() {
  const attempt = oauthAttempt.value
  if (!attempt || !settings) return
  if (Number(attempt.time?.expires) && Date.now() > Number(attempt.time.expires)) {
    await cancelOAuth()
    oauthError.value = '授权已超时，请重新发起登录'
    return
  }
  try {
    const result = await settings.oauthStatus(attempt.integrationID, attempt.attemptID)
    const state = String(result?.status || '')
    if (state === 'complete') {
      stopOAuthTimer()
      oauthAttempt.value = null
      oauthBusy.value = false
      oauthSubmitting.value = false
      oauthCode.value = ''
      oauthNotice.value = ''
      oauthError.value = ''
      message.value = `已连接 ${selected.value?.name || attempt.integrationID}`
      await refreshAfterOAuth()
      return
    }
    if (state === 'failed' || state === 'expired') {
      stopOAuthTimer()
      oauthAttempt.value = null
      oauthBusy.value = false
      oauthSubmitting.value = false
      oauthError.value = state === 'expired'
        ? '授权已过期，请重新发起登录'
        : oauthFailureText(result?.message || '授权失败，请重试')
      return
    }
  } catch (failure) {
    const text = errorMessage(failure)
    if (/not found/i.test(text)) {
      await cancelOAuth()
      oauthError.value = '授权已取消或已失效，请重新发起登录'
      return
    }
  }
  if (oauthAttempt.value) {
    stopOAuthTimer()
    oauthTimer = setTimeout(() => { pollOAuth() }, 1500)
  }
}
async function startOAuth(method) {
  if (!settings || oauthBusy.value || !selectedId.value) return
  await cancelOAuth()
  oauthBusy.value = true
  message.value = ''
  error.value = ''
  try {
    const attempt = await settings.connectOAuth(selectedId.value, method.id, {})
    if (!attempt?.attemptID) throw new Error('服务没有返回授权信息')
    oauthAttempt.value = { ...attempt, integrationID: selectedId.value, methodID: method.id }
    oauthNotice.value = attempt.instructions || '请在浏览器中完成授权'
    oauthError.value = attempt.openError ? `无法自动打开浏览器（${attempt.openError}），请点击「重新打开授权页面」` : ''
    oauthTimer = setTimeout(() => { pollOAuth() }, 1200)
  } catch (failure) {
    oauthBusy.value = false
    oauthError.value = errorMessage(failure)
  }
}
async function submitOAuthCode() {
  const attempt = oauthAttempt.value
  if (!attempt || !settings || oauthSubmitting.value) return
  const code = oauthCode.value.trim()
  if (!code) {
    oauthError.value = attempt.mode === 'code' ? '请填写授权码' : '请粘贴浏览器地址栏里的回调 URL'
    return
  }
  oauthSubmitting.value = true
  oauthError.value = ''
  try {
    await settings.oauthComplete(attempt.integrationID, attempt.attemptID, code)
    oauthCode.value = ''
    oauthNotice.value = '已提交授权信息，等待完成…'
    stopOAuthTimer()
    oauthTimer = setTimeout(() => { pollOAuth() }, 800)
  } catch (failure) {
    oauthError.value = errorMessage(failure)
  } finally {
    oauthSubmitting.value = false
  }
}
async function reopenOAuthUrl() {
  const url = oauthAttempt.value?.url
  if (url) await window.electronAPI?.openExternalUrl?.(url).catch(() => {})
}
const currentVersion = computed(() => info.value?.current || '—')
const bundledVersion = computed(() => info.value?.bundled || '—')
const canUpdate = computed(() => Boolean(info.value?.latest && info.value.updateAvailable))
const hubSkills = ref([])
const skillSystem = computed(() => props.hub ? [] : (Array.isArray(skillSources.value?.system) ? skillSources.value.system : []))
const skillCount = computed(() => props.hub ? hubSkills.value.length : (Array.isArray(store.skills) ? store.skills.length : 0))
const defaultOpenCodeModel = computed(() => store.defaultModels?.opencode || '')
const defaultOpenCodeThinking = computed(() => store.defaultModels?.thinking?.opencode || '')
const kernelDefaultModel = computed(() => store.kernelDefault || null)
const defaultOpenCodeModelInfo = computed(() => store.models.find(item => item.model === defaultOpenCodeModel.value) || null)
const defaultOpenCodeEfforts = computed(() => {
  const efforts = defaultOpenCodeModelInfo.value?.support_efforts
  return Array.isArray(efforts) ? efforts : []
})
const modelDefaultEffort = computed(() => String(defaultOpenCodeModelInfo.value?.default_effort || ''))
const effectiveDefaultModelInfo = computed(() => defaultOpenCodeModel.value ? defaultOpenCodeModelInfo.value : kernelDefaultModel.value)
const effectiveDefaultThinking = computed(() => defaultOpenCodeModel.value
  ? (defaultOpenCodeThinking.value || modelDefaultEffort.value)
  : String(kernelDefaultModel.value?.default_effort || ''))
function effortLabel(level) {
  const value = String(level || '')
  return value.length <= 4 ? value.charAt(0).toUpperCase() + value.slice(1) : value
}
const defaultModelLabel = computed(() => {
  const model = effectiveDefaultModelInfo.value
  const label = model?.display_name || model?.model || defaultOpenCodeModel.value || kernelDefaultModel.value?.model || '未加载模型'
  const thinking = effectiveDefaultThinking.value
  return thinking ? `${label} · ${effortLabel(thinking)}` : label
})
const defaultPermissionLabel = computed(() => permissionModes.find(item => item.id === store.defaultPermission)?.label || '完全访问')

function close() { emit('close') }

async function loadLatexAiSettings() {
  try {
    const value = await window.electronAPI?.texcraft?.aiSettings?.()
    keepLatexSessions.value = Boolean(value?.keepSessions)
    latexThinking.value = typeof value?.thinking === 'string' ? value.thinking : 'low'
    latexModel.value = typeof value?.model === 'string' ? value.model : ''
    store.loadModels?.().catch(() => {})
  } catch { keepLatexSessions.value = false; latexThinking.value = 'low'; latexModel.value = '' }
}

async function saveLatexAiSettings(patch = {}) {
  try {
    const saved = await window.electronAPI?.texcraft?.setAiSettings?.({
      keepSessions: keepLatexSessions.value,
      thinking: latexThinking.value,
      model: latexModel.value,
      ...patch
    })
    if (saved && typeof saved.keepSessions === 'boolean') keepLatexSessions.value = saved.keepSessions
    if (saved && typeof saved.thinking === 'string') latexThinking.value = saved.thinking
    if (saved && typeof saved.model === 'string') latexModel.value = saved.model
  } catch { /* ignore */ }
}

async function setKeepLatexSessions(value) {
  keepLatexSessions.value = Boolean(value)
  await saveLatexAiSettings()
}

async function setLatexThinking(value) {
  latexThinking.value = String(value || '')
  await saveLatexAiSettings()
}

async function setLatexModel(value) {
  latexModel.value = String(value || '')
  await saveLatexAiSettings()
}

async function load() {
  if (!settings) return
  loading.value = true
  error.value = ''
  try {
    const [version, providers, creds, custom, sources] = await Promise.all([
      settings.info(),
      settings.integrations().catch(() => []),
      settings.credentials().catch(() => []),
      settings.customProviders().catch(() => []),
      settings.skillSources(props.hub ? { hub: true } : {}).catch(() => null)
    ])
    info.value = version
    integrations.value = Array.isArray(providers) ? providers : []
    credentials.value = Array.isArray(creds) ? creds : []
    customProviders.value = Array.isArray(custom) ? custom : []
    skillSources.value = sources || null
    if (props.hub) await loadHubSkills()
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    loading.value = false
  }
}

watch(() => props.open, open => {
  if (!open && !props.embedded) {
    if (oauthAttempt.value) cancelOAuth().catch(() => {})
    return
  }
  message.value = ''
  error.value = ''
  providerMessage.value = ''
  providerError.value = ''
  keyInput.value = ''
  connectLabel.value = ''
  selectedId.value = ''
  query.value = ''
  resetProviderForm()
  if (!props.hub) loadLatexAiSettings()
  if (!tabs.value.some(item => item.id === tab.value)) tab.value = tabs.value[0]?.id || (props.hub ? 'kernel' : 'latex')
  load()
}, { immediate: true })
let unsubscribeLearningEvent = null
onMounted(() => {
  unsubscribeLearningEvent = learning?.onEvent?.(payload => {
    if (payload?.type === 'skills-changed' && props.open && tab.value === 'skills') loadLearning()
  }) || null
})
onBeforeUnmount(() => {
  unsubscribeLearningEvent?.()
  unsubscribeLearningEvent = null
  stopOAuthTimer()
  const attempt = oauthAttempt.value
  oauthAttempt.value = null
  if (attempt && settings?.oauthCancel) settings.oauthCancel(attempt.integrationID, attempt.attemptID).catch(() => {})
})

watch(tab, value => {
  if (value === 'skills') {
    if (props.hub) loadHubSkills()
    else store.loadSkills?.(store.sessionId || '').catch(() => {})
    loadLearning()
  }
  if (value === 'models') store.loadModels?.().catch(() => {})
})

async function loadHubSkills() {
  const api = window.electronAPI?.kimi
  if (!api?.workspaceSkills) { hubSkills.value = []; return }
  hubSkills.value = await api.workspaceSkills(skillSources.value?.workspace || '', { hub: true }).catch(() => [])
}

async function loadLearning() {
  if (!learning?.info) return
  learningInfo.value = await learning.info(props.hub ? { hub: true } : { projectId: props.projectId }).catch(() => null)
}

async function toggleLearning() {
  if (!learning?.setEnabled || !learningInfo.value || learningBusy.value) return
  learningBusy.value = true
  error.value = ''
  try {
    await learning.setEnabled(!learningInfo.value.enabled, { hub: props.hub, projectId: props.projectId })
    await loadLearning()
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    learningBusy.value = false
  }
}

async function removeLearnedSkill(name) {
  if (!learning?.deleteSkill || learningBusy.value) return
  learningBusy.value = true
  error.value = ''
  try {
    await learning.deleteSkill(name, { hub: props.hub, projectId: props.projectId })
    await loadLearning()
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    learningBusy.value = false
  }
}

async function clearLearningMemory(kind) {
  if (!learning?.clearMemory || learningBusy.value) return
  learningBusy.value = true
  error.value = ''
  try {
    await learning.clearMemory(kind, { hub: props.hub })
    await loadLearning()
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    learningBusy.value = false
  }
}

async function consolidateLearning() {
  if (!learning?.consolidate || learningBusy.value) return
  learningBusy.value = true
  error.value = ''
  message.value = ''
  try {
    const result = await learning.consolidate(false, { hub: props.hub })
    if (result?.skipped) message.value = '技能库已符合整理规则，无需整理'
    else if (result?.ok) message.value = result.summary || '技能库已整理'
    else if (result?.error) error.value = String(result.error)
    await loadLearning()
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    learningBusy.value = false
  }
}


async function checkUpdate() {
  if (!settings || busy.value) return
  busy.value = 'check'
  error.value = ''
  message.value = ''
  try {
    const next = await settings.checkUpdate()
    info.value = { ...info.value, ...next }
    message.value = info.value.updateAvailable ? `发现新版本 ${info.value.latest}` : '当前已是最新版本'
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    busy.value = ''
  }
}

async function applyUpdate() {
  if (!settings || busy.value) return
  busy.value = 'update'
  error.value = ''
  message.value = ''
  try {
    const next = await settings.update()
    info.value = { ...info.value, ...next }
    message.value = `已更新到 ${info.value.current}，内核已重启`
    await store.refreshStatus?.(true).catch(() => {})
    await load().catch(() => {})
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    busy.value = ''
  }
}

async function rollback() {
  if (!settings || busy.value) return
  busy.value = 'rollback'
  error.value = ''
  message.value = ''
  try {
    const next = await settings.rollback()
    info.value = { ...info.value, ...next }
    message.value = `已切回 ${info.value.current}`
    await store.refreshStatus?.(true).catch(() => {})
    await load().catch(() => {})
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    busy.value = ''
  }
}

async function connect() {
  if (!settings || busy.value || !selectedId.value) return
  const key = keyInput.value.trim()
  if (!key) { error.value = '请填写 API Key'; return }
  const label = connectLabel.value.trim()
  busy.value = 'connect'
  error.value = ''
  message.value = ''
  try {
    await settings.connectKey(selectedId.value, key, label ? { label } : {})
    keyInput.value = ''
    connectLabel.value = ''
    message.value = `已添加 ${selected.value?.name || selectedId.value} 账户（当前使用）`
    await load()
    await new Promise(resolve => setTimeout(resolve, 800))
    await store.refreshStatus?.(true).catch(() => {})
    await store.loadModels?.()
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    busy.value = ''
  }
}

function integrationNameOf(id) {
  const key = String(id || '')
  return integrations.value.find(item => item.id === key)?.name || key || 'Provider'
}

function integrationCredCount(id) {
  return credentials.value.filter(item => String(item.integrationID || item.integration_id || '') === String(id)).length
}

function credKeyTail(cred) {
  const key = String(cred?.value?.key || '')
  return key.length > 4 ? key.slice(-4) : ''
}

async function activateCredential(cred) {
  if (!settings || busy.value || !cred?.id || cred.active) return
  busy.value = 'activate'
  error.value = ''
  message.value = ''
  try {
    await settings.activateCredential(cred.id)
    message.value = `已切换当前使用账户：${cred.label || integrationNameOf(cred.integrationID || cred.integration_id)}`
    await load()
    await store.refreshStatus?.(true).catch(() => {})
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    busy.value = ''
  }
}

async function removeCredential(id) {
  if (!settings || busy.value) return
  busy.value = 'remove'
  error.value = ''
  message.value = ''
  try {
    await settings.removeCredential(id)
    message.value = '已移除凭据'
    await load()
    await new Promise(resolve => setTimeout(resolve, 600))
    await store.refreshStatus?.(true).catch(() => {})
    await store.loadModels?.()
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    busy.value = ''
  }
}

function pickProvider(id) {
  if (oauthAttempt.value) cancelOAuth().catch(() => {})
  selectedId.value = selectedId.value === id ? '' : id
  error.value = ''
  message.value = ''
}

function effortsText(value) {
  if (Array.isArray(value)) return value.join(',')
  return String(value || '')
}
function parseEfforts(value) {
  const source = Array.isArray(value) ? value : String(value || '').split(/[,，\s]+/)
  const values = []
  for (const raw of source) {
    const effort = String(raw || '').trim().toLowerCase()
    if (!effort || !/^[a-z0-9][a-z0-9._-]*$/.test(effort) || values.includes(effort)) continue
    values.push(effort)
  }
  return values
}
function newModelRow(row = {}) {
  return {
    id: String(row.id || ''),
    context: String(row.context || DEFAULT_CONTEXT),
    efforts: effortsText(row.efforts),
    name: String(row.name && row.name !== row.id ? row.name : '')
  }
}

function resetProviderForm() {
  editingProviderId.value = ''
  editingHasApiKey.value = false
  fallbackProviderId.value = ''
  providerForm.id = ''
  providerForm.name = ''
  providerForm.protocol = 'openai_chat'
  providerForm.baseURL = ''
  providerForm.apiKey = ''
  providerForm.attachments = true
  providerForm.models = []
  showApiKey.value = false
  providerError.value = ''
  providerFormOpen.value = false
}

function openAddCustomProvider() {
  resetProviderForm()
  fallbackProviderId.value = `relay-${Date.now().toString(36)}`
  providerForm.models = [newModelRow()]
  providerFormOpen.value = true
}

function editCustomProvider(provider) {
  editingProviderId.value = provider.id
  editingHasApiKey.value = Boolean(provider.hasApiKey)
  providerForm.id = provider.id
  providerForm.name = provider.name || provider.id
  providerForm.protocol = protocols.some(item => item.id === provider.protocol) ? provider.protocol : 'openai_chat'
  providerForm.baseURL = provider.baseURL || ''
  providerForm.apiKey = ''
  providerForm.attachments = provider.attachments !== false
  providerForm.models = (provider.models || []).map(row => newModelRow(row))
  showApiKey.value = false
  providerError.value = ''
  providerMessage.value = ''
  providerFormOpen.value = true
}

function addModelRow() {
  providerForm.models.push(newModelRow())
}

function removeModelRow(index) {
  providerForm.models.splice(index, 1)
}

function providerIdFrom(name) {
  const ascii = String(name || '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')
  return ascii || fallbackProviderId.value || 'relay'
}

async function fetchModels() {
  if (!settings || fetchingModels.value) return
  providerError.value = ''
  providerMessage.value = ''
  if (!providerForm.baseURL.trim()) { providerError.value = '先填写 Base URL'; return }
  if (!providerForm.apiKey.trim() && !editingHasApiKey.value) { providerError.value = '先填写 API Key'; return }
  fetchingModels.value = true
  try {
    const result = await settings.fetchModels({
      baseURL: providerForm.baseURL.trim(),
      apiKey: providerForm.apiKey.trim(),
      providerId: editingProviderId.value || undefined,
      protocol: providerForm.protocol
    })
    const rows = Array.isArray(result?.rows)
      ? result.rows
      : (Array.isArray(result?.models) ? result.models : []).map(id => ({ id }))
    if (rows.length) {
      const previous = new Map(providerForm.models.filter(row => row.id.trim()).map(row => [row.id.trim(), row]))
      providerForm.models = rows.map(row => {
        const prev = previous.get(row.id)
        return {
          id: row.id,
          context: String(prev?.context || row.context || DEFAULT_CONTEXT),
          efforts: prev?.efforts || effortsText(row.efforts),
          name: prev?.name || ''
        }
      })
    }
    providerMessage.value = `已从接口读取 ${rows.length} 个模型`
  } catch (failure) {
    providerError.value = errorMessage(failure)
  } finally {
    fetchingModels.value = false
  }
}

async function saveCustomProvider() {
  if (!settings || providerBusy.value) return
  providerError.value = ''
  providerMessage.value = ''
  if (!providerForm.name.trim()) { providerError.value = '请填写名称'; return }
  if (!providerForm.apiKey.trim() && !editingHasApiKey.value) { providerError.value = '请填写 API Key'; return }
  if (!providerForm.baseURL.trim()) { providerError.value = '请填写 Base URL'; return }
  const models = providerForm.models
    .map(row => ({ id: row.id.trim(), context: Number(String(row.context).replace(/[^0-9]/g, '')) || 0, efforts: parseEfforts(row.efforts), name: row.name.trim() }))
    .filter(row => row.id)
  if (!models.length) { providerError.value = '请至少填写一个模型 ID'; return }
  if (models.some(row => !row.context || row.context < 1024)) { providerError.value = '请为每个模型填写有效的上下文长度'; return }
  providerBusy.value = true
  try {
    await settings.saveCustomProvider({
      id: resolvedProviderId.value,
      createOnly: !editingProviderId.value,
      name: providerForm.name.trim(),
      protocol: providerForm.protocol,
      baseURL: providerForm.baseURL.trim(),
      apiKey: providerForm.apiKey.trim(),
      attachments: providerForm.attachments,
      models
    })
    message.value = editingProviderId.value ? '已更新自定义 Provider，内核已重启' : '已添加自定义 Provider，内核已重启'
    resetProviderForm()
    await load()
    await new Promise(resolve => setTimeout(resolve, 700))
    await store.refreshStatus?.(true).catch(() => {})
    await store.loadModels?.()
  } catch (failure) {
    providerError.value = errorMessage(failure)
  } finally {
    providerBusy.value = false
  }
}

async function removeCustomProvider(provider) {
  if (!settings || providerBusy.value) return
  if (!window.confirm(`删除自定义 Provider「${provider.name || provider.id}」？`)) return
  providerError.value = ''
  providerMessage.value = ''
  providerBusy.value = true
  try {
    await settings.removeCustomProvider(provider.id)
    message.value = '已删除自定义 Provider'
    if (editingProviderId.value === provider.id) resetProviderForm()
    await load()
    await new Promise(resolve => setTimeout(resolve, 700))
    await store.refreshStatus?.(true).catch(() => {})
    await store.loadModels?.()
  } catch (failure) {
    providerError.value = errorMessage(failure)
  } finally {
    providerBusy.value = false
  }
}

async function openSkillsFolder() {
  if (!settings?.openSkillsFolder) return
  error.value = ''
  try { await settings.openSkillsFolder(props.hub ? { hub: true } : {}) } catch (failure) { error.value = errorMessage(failure) }
}

async function refreshSkills() {
  message.value = ''
  try {
    if (props.hub) {
      await loadHubSkills()
      message.value = `已刷新技能列表（${hubSkills.value.length} 个）`
      return
    }
    if (!store.loadSkills) return
    const list = await store.loadSkills(store.sessionId || '')
    message.value = `已刷新技能列表（${Array.isArray(list) ? list.length : store.skills?.length || 0} 个）`
  } catch (failure) {
    error.value = errorMessage(failure)
  }
}

async function restartKernel() {
  if (busy.value) return
  busy.value = 'restart'
  error.value = ''
  message.value = ''
  try {
    await window.electronAPI?.kimi?.restartServer?.()
    await store.refreshStatus?.(true).catch(() => {})
    await load()
    message.value = '内核已重启'
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    busy.value = ''
  }
}
</script>

<template>
  <div v-if="embedded || open" :class="embedded ? 'bp-kimi-settings-embedded' : 'bp-kimi-settings-overlay'" @click.self="embedded ? undefined : close()">
    <section class="bp-kimi-settings" :class="{ 'is-embedded': embedded }" role="dialog" aria-label="对话设置">
      <header class="bp-kimi-settings-head">
        <h2>{{ embedded ? 'AI 设置' : '对话设置' }}</h2>
        <div class="bp-kimi-settings-head-actions">
          <button v-if="!hub" type="button" class="bp-kimi-settings-codex" title="从 Codex 导入对话" aria-label="从 Codex 导入对话" @click="emit('codex-import')">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v11"/><path d="m7.5 10 4.5 4 4.5-4"/><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/></svg>
            <span>Codex 导入</span>
          </button>
          <button v-if="!embedded" type="button" class="bp-kimi-settings-close" aria-label="关闭" @click="close">×</button>
        </div>
      </header>
      <nav class="bp-kimi-settings-tabs">
        <button v-for="item in tabs" :key="item.id" type="button" :class="{ active: tab === item.id }" @click="tab = item.id">{{ item.label }}</button>
      </nav>
      <div class="bp-kimi-settings-body">
        <template v-if="tab === 'kernel' && hub">
          <div class="bp-kimi-settings-group">
            <div class="bp-kimi-settings-row">
              <span>内核版本</span>
              <strong>{{ currentVersion }}<template v-if="bundledVersion && bundledVersion !== currentVersion">（内置 {{ bundledVersion }}）</template></strong>
            </div>
            <div class="bp-kimi-settings-row">
              <span>运行状态</span>
              <strong>{{ info?.kernel?.connected ? '运行中' : '未启动' }}</strong>
            </div>
            <p v-if="info?.latest" class="bp-kimi-settings-note">最新版本：{{ info.latest }}{{ canUpdate ? '（可更新）' : '' }}</p>
            <div class="bp-kimi-settings-actions">
              <button type="button" class="bm-btn" :disabled="Boolean(busy) || loading" @click="checkUpdate">{{ busy === 'check' ? '检查中…' : '检查更新' }}</button>
              <button v-if="canUpdate" type="button" class="bm-btn bm-btn-primary" :disabled="Boolean(busy)" @click="applyUpdate">{{ busy === 'update' ? '更新中…' : `更新到 ${info.latest}` }}</button>
              <button v-if="info?.current && info.current !== info?.bundled" type="button" class="bm-btn" :disabled="Boolean(busy)" @click="rollback">{{ busy === 'rollback' ? '切换中…' : '回滚内置版本' }}</button>
              <button type="button" class="bm-btn" :disabled="Boolean(busy)" @click="restartKernel">{{ busy === 'restart' ? '重启中…' : '重启内核' }}</button>
            </div>
          </div>
        </template>

        <template v-else-if="tab === 'latex' && !hub">
          <div class="bp-kimi-settings-group">
            <label class="bp-oc-toggle-row">
              <input type="checkbox" :checked="keepLatexSessions" @change="setKeepLatexSessions($event.target.checked)">
              <span>保留 LaTeX AI 修改的对话记录</span>
            </label>
            <div class="bp-oc-latex-thinking">
              <span>LaTeX AI 修改的模型</span>
              <select class="bm-form-control" :value="latexModel" @change="setLatexModel($event.target.value)">
                <option value="">跟随 AI 对话默认</option>
                <option v-for="model in store.models" :key="model.model" :value="model.model">{{ model.display_name || model.model }}{{ model.provider_name ? ` · ${model.provider_name}` : '' }}</option>
              </select>
            </div>
            <div class="bp-oc-latex-thinking">
              <span>LaTeX AI 修改的思考强度</span>
              <select class="bm-form-control" :value="latexThinking" @change="setLatexThinking($event.target.value)">
                <option v-for="item in latexThinkingOptions" :key="item.id" :value="item.id">{{ item.label }}</option>
              </select>
            </div>
            <p v-if="!store.models.length" class="bp-kimi-settings-note">模型列表尚未加载</p>
          </div>
        </template>

        <template v-else-if="tab === 'providers'">
          <div v-if="providerFormOpen" class="bp-oc-editor">
            <div class="bp-oc-editor-head">
              <button type="button" class="bp-oc-back" aria-label="返回 Provider 列表" @click="resetProviderForm">←</button>
              <span class="bp-oc-avatar" aria-hidden="true">{{ providerInitial }}</span>
              <strong class="bp-oc-editor-name">{{ providerForm.name || '添加自定义 Provider' }}</strong>
              <span class="bp-oc-protocol-pill" :title="protocolLabel(providerForm.protocol)">{{ protocolLabel(providerForm.protocol) }}</span>
            </div>
            <form class="bp-oc-editor-form" @submit.prevent="saveCustomProvider">
              <label class="bp-oc-field">
                <span class="bp-oc-label">名称 <i>*</i></span>
                <input v-model="providerForm.name" class="bm-form-control" placeholder="例如 fast-api" autocomplete="off">
              </label>
              <div class="bp-oc-id-row">
                <span>ID</span>
                <svg class="bp-oc-info" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/></svg>
                <code>{{ resolvedProviderId }}</code>
              </div>
              <label class="bp-oc-field">
                <span class="bp-oc-label">API 协议 <i>*</i></span>
                <select v-model="providerForm.protocol" class="bm-form-control">
                  <option v-for="item in protocols" :key="item.id" :value="item.id">{{ item.label }}</option>
                </select>
              </label>
              <label class="bp-oc-field">
                <span class="bp-oc-label">API Key <i>*</i></span>
                <span class="bp-oc-secret">
                  <input
                    v-model="providerForm.apiKey"
                    class="bm-form-control"
                    :type="showApiKey ? 'text' : 'password'"
                    :placeholder="editingHasApiKey ? '已保存，留空保持不变' : 'sk-…'"
                    autocomplete="new-password"
                  >
                  <button type="button" class="bp-oc-eye" :aria-label="showApiKey ? '隐藏 API Key' : '显示 API Key'" @click="showApiKey = !showApiKey">
                    <svg v-if="showApiKey" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9.9 5.2A10.6 10.6 0 0 1 12 5c5 0 9 4.5 10 7-.4 1-1.5 2.5-3.1 4M6.2 6.8C4 8.2 2.6 10.2 2 12c1 2.5 5 7 10 7 1.2 0 2.4-.3 3.4-.7"/></svg>
                    <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M2 12c1-2.5 5-7 10-7s9 4.5 10 7c-1 2.5-5 7-10 7S3 14.5 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>
                  </button>
                </span>
              </label>
              <label class="bp-oc-field">
                <span class="bp-oc-label">Base URL <i>*</i></span>
                <input v-model="providerForm.baseURL" class="bm-form-control" placeholder="https://api.example.com" autocomplete="off">
              </label>

              <label class="bp-oc-check">
                <input v-model="providerForm.attachments" type="checkbox">
                <span>支持图片 / PDF 附件输入</span>
                <small>关闭后模型只声明文字输入</small>
              </label>

              <div class="bp-oc-models-head">
                <span class="bp-oc-label">模型 <i>*</i><small>{{ providerForm.models.length }} 个模型</small></span>
                <button type="button" class="bm-btn" :disabled="fetchingModels" @click="fetchModels">{{ fetchingModels ? '读取中…' : '获取模型列表' }}</button>
              </div>
              <div class="bp-oc-model-labels">
                <span>模型 ID <i>*</i></span>
                <span>上下文 <i>*</i></span>
                <span>思考档位</span>
                <span>显示名</span>
                <span></span>
              </div>
              <div v-for="(row, index) in providerForm.models" :key="index" class="bp-oc-model-row">
                <input v-model="row.id" class="bm-form-control" placeholder="模型 ID" aria-label="模型 ID" autocomplete="off">
                <input v-model="row.context" class="bm-form-control" inputmode="numeric" placeholder="256000" aria-label="上下文长度" autocomplete="off">
                <input v-model="row.efforts" class="bm-form-control" placeholder="默认" aria-label="思考档位" title="用逗号分隔，例如 low,high,max；留空使用内核默认" autocomplete="off">
                <input v-model="row.name" class="bm-form-control" placeholder="可选" aria-label="显示名" autocomplete="off">
                <button type="button" class="bp-oc-trash" aria-label="删除模型" @click="removeModelRow(index)">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M4 7h16M9 7V4.8h6V7m-8 0 .8 12.2h8.4L18 7M10 11v5m4-5v5"/></svg>
                </button>
              </div>
              <button type="button" class="bp-oc-add-model" @click="addModelRow">＋ 添加模型</button>

              <p v-if="providerError" class="bp-kimi-settings-error" role="alert">{{ providerError }}</p>
              <p v-if="providerMessage" class="bp-kimi-settings-note">{{ providerMessage }}</p>

              <footer class="bp-oc-editor-foot">
                <button v-if="editingProviderId" type="button" class="bp-oc-delete" :disabled="providerBusy" @click="removeCustomProvider({ id: editingProviderId, name: providerForm.name })">删除供应商</button>
                <span class="bp-oc-foot-spacer"></span>
                <button type="button" class="bm-btn" :disabled="providerBusy" @click="resetProviderForm">取消</button>
                <button type="submit" class="bm-btn bm-btn-primary" :disabled="providerBusy">{{ providerBusy ? '保存中…' : '保存' }}</button>
              </footer>
            </form>
          </div>

          <template v-else>
            <p v-if="providerError" class="bp-kimi-settings-error" role="alert">{{ providerError }}</p>
            <div class="bp-kimi-settings-group">
              <div class="bp-kimi-settings-row">
                <span>已连接账户</span>
                <strong>{{ credentials.length }} 个</strong>
              </div>
              <div v-for="cred in credentials" :key="cred.id" class="bp-oc-cred-row">
                <div class="bp-oc-cred-main">
                  <strong>{{ integrationNameOf(cred.integrationID || cred.integration_id) }}</strong>
                  <small v-if="cred.label">{{ cred.label }}<template v-if="credKeyTail(cred)"> · …{{ credKeyTail(cred) }}</template></small>
                  <em v-if="cred.active" class="bp-oc-active-pill">当前使用</em>
                </div>
                <div class="bp-oc-cred-actions">
                  <button v-if="!cred.active" type="button" class="bm-btn" :disabled="Boolean(busy)" @click="activateCredential(cred)">设为当前</button>
                  <button type="button" class="bm-btn" :disabled="Boolean(busy)" @click="removeCredential(cred.id)">移除</button>
                </div>
              </div>
              <p v-if="!credentials.length" class="bp-kimi-settings-note">还没有连接 Provider</p>
            </div>

            <div class="bp-kimi-settings-group">
              <div class="bp-kimi-settings-row">
                <span>添加内置 Provider</span>
                <strong>{{ selected?.name || '选择下方列表' }}</strong>
              </div>
              <input v-model="query" type="search" class="bm-form-control" placeholder="搜索 Provider（如 deepseek、moonshot、openai）" aria-label="搜索 Provider">
              <div class="bp-oc-provider-list">
                <button
                  v-for="item in filtered"
                  :key="item.id"
                  type="button"
                  class="bp-oc-provider"
                  :class="{ active: selectedId === item.id, connected: connectedIds.has(item.id) }"
                  @click="pickProvider(item.id)"
                >
                  <span>{{ item.name }}</span>
                  <small>{{ item.id }}<template v-if="integrationCredCount(item.id)"> · 已连接 {{ integrationCredCount(item.id) }} 个</template></small>
                </button>
              </div>
              <div v-if="selected" class="bp-oc-connect">
                <template v-if="oauthMethods.length">
                  <div class="bp-kimi-settings-actions">
                    <button
                      v-for="(method, index) in oauthMethods"
                      :key="method.id"
                      type="button"
                      class="bm-btn"
                      :class="{ 'bm-btn-primary': index === 0 }"
                      :disabled="oauthBusy || Boolean(busy)"
                      @click="startOAuth(method)"
                    >
                      {{ oauthBusy && oauthAttempt?.methodID === method.id ? '等待授权…' : oauthMethodLabel(method) }}
                    </button>
                  </div>
                  <div v-if="oauthAttempt" class="bp-oc-oauth-box">
                    <p class="bp-kimi-settings-note">{{ oauthNotice }}</p>
                    <div class="bp-kimi-settings-actions">
                      <button type="button" class="bm-btn" @click="reopenOAuthUrl">重新打开授权页面</button>
                      <button type="button" class="bm-btn" @click="cancelOAuth">取消登录</button>
                    </div>
                    <template v-if="oauthAttempt.paste || oauthAttempt.mode === 'code'">
                      <input
                        v-model="oauthCode"
                        class="bm-form-control"
                        :placeholder="oauthAttempt.mode === 'code' ? '粘贴授权码' : '粘贴浏览器地址栏里的回调 URL'"
                        @keydown.enter.prevent="submitOAuthCode"
                      >
                      <div class="bp-kimi-settings-actions">
                        <button type="button" class="bm-btn" :disabled="oauthSubmitting" @click="submitOAuthCode">{{ oauthSubmitting ? '提交中…' : '提交授权信息' }}</button>
                      </div>
                    </template>
                  </div>
                  <p v-if="oauthError" class="bp-kimi-settings-error" role="alert">{{ oauthError }}</p>
                  <div class="bp-oc-divider">或填写 API Key</div>
                </template>
                <p class="bp-kimi-settings-note">为 {{ selected.name }} 添加 API Key（可添加多个账户）</p>
                <input v-model="connectLabel" class="bm-form-control" placeholder="账户备注（可选，如：主号 / 备用号）" autocomplete="off">
                <input v-model="keyInput" type="password" class="bm-form-control" :placeholder="`${selected.name} API Key`" @keydown.enter.prevent="connect">
                <div class="bp-kimi-settings-actions">
                  <button type="button" class="bm-btn bm-btn-primary" :disabled="Boolean(busy)" @click="connect">{{ busy === 'connect' ? '添加中…' : '添加账户' }}</button>
                </div>
              </div>
            </div>

            <div class="bp-kimi-settings-group">
              <div class="bp-kimi-settings-row">
                <span>自定义 Provider（第三方 / 中转）</span>
                <strong>{{ customProviders.length }} 个</strong>
              </div>
              <div v-for="provider in customProviders" :key="provider.id" class="bp-kimi-provider">
                <div class="bp-kimi-provider-main">
                  <strong>{{ provider.name || provider.id }}</strong>
                  <span>{{ provider.id }} · {{ provider.baseURL }}</span>
                  <small>{{ (provider.models || []).length }} 个模型 · {{ protocolLabel(provider.protocol) }} · {{ provider.hasApiKey ? '已有 Key' : '未填写 Key' }}</small>
                </div>
                <div class="bp-kimi-provider-actions">
                  <button type="button" class="bm-btn" :disabled="providerBusy" @click="editCustomProvider(provider)">编辑</button>
                  <button type="button" class="bm-btn" :disabled="providerBusy" @click="removeCustomProvider(provider)">删除</button>
                </div>
              </div>
              <div class="bp-kimi-settings-actions">
                <button type="button" class="bm-btn bm-btn-primary" @click="openAddCustomProvider">＋ 添加自定义 Provider</button>
              </div>
            </div>
          </template>
        </template>

        <template v-else-if="tab === 'models'">
          <div class="bp-kimi-settings-group">
            <div class="bp-kimi-settings-row">
              <span>默认模型</span>
              <strong>{{ defaultModelLabel }}</strong>
            </div>
            <div class="bp-kimi-settings-row">
              <span>新建对话时使用</span>
              <button type="button" class="bm-btn" :disabled="!info?.kernel?.connected" @click="store.loadModels?.().catch(() => {})">刷新列表</button>
            </div>
            <div class="bp-oc-provider-list" role="radiogroup" aria-label="默认模型">
              <button
                type="button"
                class="bp-oc-provider"
                :class="{ active: !defaultOpenCodeModel }"
                role="radio"
                :aria-checked="!defaultOpenCodeModel"
                @click="store.setDefaultModel('opencode', '')"
              >
                <span>跟随内核默认</span>
                <small>{{ kernelDefaultModel?.display_name || kernelDefaultModel?.model || '自动选择' }}</small>
              </button>
              <button
                v-for="model in store.models"
                :key="model.model"
                type="button"
                class="bp-oc-provider"
                :class="{ active: defaultOpenCodeModel === model.model }"
                role="radio"
                :aria-checked="defaultOpenCodeModel === model.model"
                @click="store.setDefaultModel('opencode', model.model)"
              >
                <span>{{ model.display_name || model.model }}</span>
                <small>{{ model.provider_name || model.provider }}</small>
              </button>
            </div>
            <p v-if="!store.models.length" class="bp-kimi-settings-note">暂无可选模型</p>
          </div>
          <div v-if="defaultOpenCodeModel" class="bp-kimi-settings-group">
            <div class="bp-kimi-settings-row">
              <span>默认思考强度</span>
              <strong>{{ effectiveDefaultThinking ? effortLabel(effectiveDefaultThinking) : '—' }}</strong>
            </div>
            <div v-if="defaultOpenCodeEfforts.length" class="bp-oc-provider-list" role="radiogroup" aria-label="默认思考强度">
              <button
                type="button"
                class="bp-oc-provider"
                :class="{ active: !defaultOpenCodeThinking }"
                role="radio"
                :aria-checked="!defaultOpenCodeThinking"
                @click="store.setDefaultThinking('opencode', '')"
              >
                <span>{{ modelDefaultEffort ? effortLabel(modelDefaultEffort) : '不指定' }}</span>
                <small>{{ modelDefaultEffort ? '未单独指定时采用' : '由内核决定' }}</small>
              </button>
              <button
                v-for="level in defaultOpenCodeEfforts"
                :key="level"
                type="button"
                class="bp-oc-provider"
                :class="{ active: defaultOpenCodeThinking === level }"
                role="radio"
                :aria-checked="defaultOpenCodeThinking === level"
                @click="store.setDefaultThinking('opencode', level)"
              >
                <span>{{ effortLabel(level) }}</span>
                <small>{{ level }}</small>
              </button>
            </div>
            <p v-else class="bp-kimi-settings-note">{{ store.models.length ? '当前默认模型没有可选思考强度。' : '模型列表尚未加载，刷新后可选思考强度。' }}</p>
          </div>
        </template>

        <template v-else-if="tab === 'permission'">
          <div class="bp-kimi-settings-group">
            <div class="bp-kimi-settings-row">
              <span>默认权限</span>
              <strong>{{ defaultPermissionLabel }}</strong>
            </div>
            <div class="bp-oc-provider-list bp-oc-permission-list" role="radiogroup" aria-label="默认权限">
              <button
                v-for="option in permissionModes"
                :key="option.id"
                type="button"
                class="bp-oc-provider"
                :class="{ active: store.defaultPermission === option.id }"
                role="radio"
                :aria-checked="store.defaultPermission === option.id"
                @click="store.setDefaultPermission(option.id)"
              >
                <span>{{ option.label }}</span>
                <small>{{ option.hint }}</small>
              </button>
            </div>
          </div>
        </template>

        <template v-else-if="tab === 'skills'">
          <div class="bp-kimi-settings-group">
            <div class="bp-kimi-settings-row">
              <span>技能读取范围</span>
              <strong>{{ hub ? '大总管 + 学习 + 内置' : '内置 + 项目全局 + 本项目专属' }}</strong>
            </div>
            <div class="bp-kimi-settings-row">
              <span>{{ hub ? '当前可用' : '当前会话可用' }}</span>
              <strong>{{ skillCount }} 个</strong>
            </div>
            <template v-if="!hub">
              <div v-for="source in skillSystem" :key="source.path" class="bp-oc-skill-source">
                <span>{{ source.label }}</span>
                <code :title="source.path">{{ source.path }}</code>
              </div>
              <p v-if="!skillSystem.length" class="bp-kimi-settings-note">没有发现系统级技能目录。</p>
            </template>
            <div v-if="skillSources" class="bp-oc-skill-source">
              <span>{{ hub ? '大总管技能目录' : '用户技能目录' }}</span>
              <code :title="skillSources.user">{{ skillSources.user }}</code>
            </div>
            <div v-if="hub && skillSources?.learned" class="bp-oc-skill-source">
              <span>学习技能目录</span>
              <code :title="skillSources.learned">{{ skillSources.learned }}</code>
            </div>
            <div v-if="skillSources?.bundled" class="bp-oc-skill-source">
              <span>内置技能目录</span>
              <code :title="skillSources.bundled">{{ skillSources.bundled }}</code>
            </div>
            <div class="bp-kimi-settings-actions">
              <button type="button" class="bm-btn" @click="openSkillsFolder">{{ hub ? '打开大总管技能目录' : '打开用户技能目录' }}</button>
              <button type="button" class="bm-btn" @click="refreshSkills">重新读取技能列表</button>
            </div>
          </div>

          <div class="bp-kimi-settings-group">
            <div class="bp-kimi-settings-row">
              <span>自动学习（回合后复盘）</span>
              <label class="bp-oc-learning-toggle">
                <input type="checkbox" :checked="Boolean(learningInfo?.enabled)" :disabled="learningBusy || !learning" @change="toggleLearning">
                <span>{{ learningInfo?.enabled ? '已开启' : '已关闭' }}</span>
              </label>
            </div>
            <div v-if="learningInfo" class="bp-kimi-settings-row">
              <span>今日复盘</span>
              <strong>{{ learningInfo.todayCount }} / {{ learningInfo.config.maxPerDay }}</strong>
            </div>
            <div v-if="learningInfo?.recent?.length" class="bp-kimi-settings-row">
              <span>最近一次复盘</span>
              <strong class="bp-oc-learning-summary" :title="learningInfo.recent[0].summary">{{ learningInfo.recent[0].summary || (learningInfo.recent[0].ok ? '已完成' : '未完成') }}</strong>
            </div>
            <div v-if="learningInfo && (learningInfo.memory?.user || learningInfo.memory?.memory)" class="bp-oc-learning-block">
              <div class="bp-oc-learning-head">
                <span>已记住的偏好与记忆</span>
                <button type="button" class="bm-btn" :disabled="learningBusy" @click="clearLearningMemory('all')">清空记忆</button>
              </div>
              <pre v-if="learningInfo.memory.user" class="bp-oc-learning-pre">{{ learningInfo.memory.user }}</pre>
              <pre v-if="learningInfo.memory.memory" class="bp-oc-learning-pre">{{ learningInfo.memory.memory }}</pre>
            </div>
            <div v-if="learningInfo" class="bp-oc-learning-block">
              <div class="bp-oc-learning-head">
                <span>AI 学到的技能（{{ learningInfo.learned.length }}）</span>
                <button type="button" class="bm-btn" :disabled="learningBusy || learningInfo.reviewing" :title="learningInfo.lintTotal ? `按 lint 规则整理：${learningInfo.lintTotal} 项可改进` : '整理技能（重排章节、压缩 description、拆分超长正文）'" @click="consolidateLearning">整理技能</button>
              </div>
              <div v-for="item in learningInfo.learned" :key="item.dir" class="bp-oc-cred-row">
                <span :title="item.description">{{ item.title || item.name }}<small v-if="item.description"> · {{ item.description }}</small><small v-if="item.findings?.length" class="bp-oc-learning-warn" :title="item.findings.map(finding => finding.message).join('\n')"> · 可改进 {{ item.findings.length }}</small></span>
                <div class="bp-oc-skill-row-actions">
                  <small v-if="!hub" class="bp-oc-scope-tag" title="由 AI 在复盘时自动判定作用范围">{{ item.scope === 'project' ? '项目专属' : '项目全局' }}</small>
                  <button type="button" class="bp-oc-icon-x" title="删除" :aria-label="`删除 ${item.title || item.name}`" :disabled="learningBusy" @click="removeLearnedSkill(item.dir)">
                    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </template>

        <VoiceSettingsPanel v-else-if="tab === 'voice'" />

        <p v-if="message" class="bp-kimi-settings-note">{{ message }}</p>
        <p v-if="error" class="bp-kimi-settings-error" role="alert">{{ error }}</p>
        <p v-if="loading" class="bp-kimi-settings-note">正在读取内核状态…</p>
      </div>
    </section>
  </div>
</template>

<style scoped>
.bp-kimi-settings-embedded { display: flex; height: 100%; min-height: 0; overflow: hidden; padding: 0; background: #fff; }
.bp-kimi-settings-embedded .bp-kimi-settings.is-embedded { --oc-set-pad: 24px; width: 100%; max-width: none; height: 100%; max-height: none; border: 0 !important; border-radius: 0 !important; box-shadow: none !important; background: transparent !important; }
.bp-kimi-settings-embedded .bp-kimi-settings.is-embedded .bp-kimi-settings-head { padding: 24px var(--oc-set-pad) 0; }
.bp-kimi-settings-embedded .bp-kimi-settings.is-embedded .bp-kimi-settings-head h2 { font-size: 16px; }
.bp-kimi-settings-embedded .bp-kimi-settings.is-embedded .bp-kimi-settings-tabs { align-self: flex-start; gap: 4px; margin: 16px var(--oc-set-pad) 0; padding: 4px; border-bottom: 0; border-radius: 999px; background: #f3f4f6; }
.bp-kimi-settings-embedded .bp-kimi-settings.is-embedded .bp-kimi-settings-tabs button { height: 32px; padding: 0 16px; border-radius: 999px; background: transparent; color: var(--bm-text-secondary); font-size: 12.5px; }
.bp-kimi-settings-embedded .bp-kimi-settings.is-embedded .bp-kimi-settings-tabs button.active { background: var(--bm-primary); color: #fff; font-weight: 600; box-shadow: none; }
.bp-kimi-settings-embedded .bp-kimi-settings.is-embedded .bp-kimi-settings-body { flex: 1; gap: 0; padding: 16px var(--oc-set-pad) 24px; }
.bp-kimi-settings-embedded .bp-kimi-settings.is-embedded .bp-kimi-settings-group { padding: 16px 0; border: 0; border-top: 1px solid var(--bm-border-subtle); border-radius: 0; }
.bp-kimi-settings-embedded .bp-kimi-settings.is-embedded .bp-kimi-settings-group:first-child { border-top: 0; padding-top: 4px; }
.bp-kimi-settings-embedded .bp-kimi-settings.is-embedded .bp-kimi-settings-row { font-size: 12.5px; padding: 8px 0; }
.bp-kimi-settings-overlay { position: fixed; inset: 0; z-index: 220; display: grid; place-items: center; padding: 20px; background: rgb(20 19 16 / .32); backdrop-filter: blur(3px); }
.bp-kimi-settings { display: flex; width: min(600px, 94vw); max-height: min(700px, 88vh); flex-direction: column; overflow: hidden; border: 1px solid var(--bm-border-default); border-radius: 12px; background: var(--bm-bg-card); box-shadow: 0 24px 70px rgb(28 25 20 / .24); }
.bp-kimi-settings-head { display: flex; align-items: center; justify-content: space-between; padding: 12px 16px 8px; }
.bp-kimi-settings-head h2 { margin: 0; font: 600 14px/1.2 var(--bm-font-display); letter-spacing: -.01em; }
.bp-kimi-settings-head-actions { display: flex; align-items: center; gap: 8px; }
.bp-kimi-settings-codex { display: inline-flex; align-items: center; gap: 4px; height: 24px; padding: 0 8px; border: 1px solid var(--bm-border-subtle); border-radius: 999px; background: transparent; color: var(--bm-text-secondary); font-size: 11px; line-height: 1; white-space: nowrap; }
.bp-kimi-settings-codex svg { width: 12px; height: 12px; flex: none; }
.bp-kimi-settings-codex:hover { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.bp-kimi-settings-close { display: grid; place-items: center; width: 24px; height: 24px; border: 1px solid var(--bm-border-subtle); border-radius: 50%; background: transparent; color: var(--bm-text-secondary); font-size: 16px; line-height: 1; }
.bp-kimi-settings-close:hover { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.bp-kimi-settings-tabs { display: flex; gap: 4px; padding: 0 16px 8px; border-bottom: 1px solid var(--bm-border-subtle); }
.bp-kimi-settings-tabs button { height: 25px; padding: 0 12px; border: 0; border-radius: 6px; background: transparent; color: var(--bm-text-secondary); font-size: 11.5px; }
.bp-kimi-settings-tabs button:hover { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.bp-kimi-settings-tabs button.active { background: var(--bm-bg-hover); color: var(--bm-text-primary); font-weight: 650; }
.bp-kimi-settings-body { display: flex; min-height: 0; flex-direction: column; gap: 12px; overflow: auto; padding: 12px 16px 16px; }
.bp-kimi-settings-group { display: flex; flex-direction: column; gap: 8px; padding: 8px 12px; border: 1px solid var(--bm-border-subtle); border-radius: 10px; }
.bp-kimi-settings-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 4px 0; border-bottom: 1px solid var(--bm-border-subtle); font-size: 11.5px; }
.bp-kimi-settings-row span { color: var(--bm-text-secondary); }
.bp-kimi-settings-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.bp-kimi-settings-note { margin: 0; color: var(--bm-text-muted); font-size: 10.5px; line-height: 1.5; }
.bp-oc-toggle-row { display: flex; align-items: center; gap: 8px; color: var(--bm-text-primary); font-size: 12.5px; cursor: pointer; }
.bp-oc-toggle-row input { width: 14px; height: 14px; accent-color: var(--bm-accent, #2557d6); }
.bp-oc-latex-thinking { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 8px; color: var(--bm-text-primary); font-size: 12.5px; }
.bp-oc-latex-thinking select { width: 150px; height: 30px; padding: 4px 8px; border: 1px solid var(--bm-border-default); border-radius: 8px; background: var(--bm-bg-card); font-size: 12px; }
.bp-kimi-settings-error { margin: 0; color: #b91c1c; font-size: 11px; }
.bp-oc-provider-list { display: flex; max-height: 170px; flex-direction: column; gap: 4px; overflow: auto; }
.bp-oc-provider { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; padding: 4px 8px; border: 1px solid transparent; border-radius: 7px; background: transparent; text-align: left; font-size: 11.5px; }
.bp-oc-provider:hover { background: var(--bm-bg-hover); }
.bp-oc-provider.active { border-color: var(--bm-accent-blue); background: color-mix(in srgb, var(--bm-accent-blue) 7%, transparent); }
.bp-oc-provider small { color: var(--bm-text-muted); font: 9.5px var(--bm-font-data); }
.bp-oc-permission-list { max-height: none; }
.bp-oc-permission-list .bp-oc-provider { flex-direction: column; align-items: flex-start; gap: 4px; padding: 8px 8px; }
.bp-oc-permission-list .bp-oc-provider small { font: 10.5px/1.5 var(--bm-font-body); }
.bp-oc-connect { display: flex; flex-direction: column; gap: 8px; padding-top: 4px; }
.bp-oc-oauth-box { display: flex; flex-direction: column; gap: 8px; padding: 8px 8px; border: 1px solid var(--bm-border-subtle); border-radius: 8px; background: var(--bm-bg-sidebar); }
.bp-oc-divider { display: flex; align-items: center; gap: 8px; color: var(--bm-text-muted); font-size: 10.5px; }
.bp-oc-divider::before, .bp-oc-divider::after { content: ''; height: 1px; flex: 1; background: var(--bm-border-subtle); }
.bp-oc-cred-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 11.5px; }
.bp-oc-icon-x { width: 24px; height: 24px; flex: none; display: inline-grid; place-items: center; padding: 0; margin: 0; border: 0; border-radius: 999px; background: transparent; color: var(--bm-text-muted); cursor: pointer; transition: background 140ms ease, color 140ms ease; }
.bp-oc-icon-x:hover:not(:disabled) { background: var(--bm-bg-hover); color: var(--bm-accent-red); }
.bp-oc-icon-x:disabled { opacity: .4; cursor: default; }
.bp-oc-cred-row small { color: var(--bm-text-muted); font-weight: 400; }
.bp-oc-cred-row > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bp-oc-cred-main { display: flex; align-items: center; gap: 6px; min-width: 0; overflow: hidden; white-space: nowrap; }
.bp-oc-cred-main > strong { flex: none; font-weight: 550; }
.bp-oc-cred-main > small { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.bp-oc-active-pill { flex: none; padding: 1px 6px; border-radius: 999px; background: color-mix(in srgb, #2f8f5b 12%, transparent); color: #2f8f5b; font-size: 10px; font-style: normal; }
.bp-oc-cred-actions { display: flex; align-items: center; gap: 4px; flex: none; }
.bp-oc-skill-row-actions { display: flex; flex: none; align-items: center; gap: 8px; }
.bp-oc-scope-tag { flex: none; color: var(--bm-text-muted); font-size: 11px; font-weight: 400; }
.bp-oc-learning-toggle { display: inline-flex; align-items: center; gap: 8px; color: var(--bm-text-secondary); font-size: 11.5px; cursor: pointer; }
.bp-oc-learning-toggle input { width: 14px; height: 14px; margin: 0; accent-color: var(--bm-accent-blue); }
.bp-oc-learning-summary { max-width: 60%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: right; }
.bp-oc-learning-block { display: flex; flex-direction: column; gap: 8px; }
.bp-oc-learning-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; color: var(--bm-text-secondary); font-size: 11.5px; }
.bp-oc-learning-head .bm-btn { height: 24px; padding: 0 8px; font-size: 11px; }
.bp-oc-learning-pre { margin: 0; padding: 8px 12px; max-height: 120px; overflow: auto; white-space: pre-wrap; word-break: break-word; border-radius: 8px; background: color-mix(in srgb, var(--bm-bg-card) 90%, var(--bm-text-primary) 5%); color: var(--bm-text-secondary); font: 11px/1.5 var(--bm-font-data, ui-monospace, monospace); }
.bp-oc-learning-warn { color: var(--bm-accent-orange, #b45309); }
.bp-oc-skill-source { display: flex; flex-direction: column; gap: 4px; padding: 4px 8px; border-radius: 6px; background: var(--bm-bg-sidebar); font-size: 10.5px; }
.bp-oc-skill-source span { color: var(--bm-text-secondary); }
.bp-oc-skill-source code { overflow: hidden; color: var(--bm-text-muted); font: 10px var(--bm-font-mono, ui-monospace, monospace); text-overflow: ellipsis; white-space: nowrap; }
.bp-kimi-provider { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 8px; border: 1px solid var(--bm-border-subtle); border-radius: 7px; }
.bp-kimi-provider-main { display: flex; min-width: 0; flex-direction: column; gap: 4px; }
.bp-kimi-provider-main strong { font-size: 11.5px; }
.bp-kimi-provider-main span, .bp-kimi-provider-main small { overflow: hidden; color: var(--bm-text-muted); font-size: 9.5px; text-overflow: ellipsis; white-space: nowrap; }
.bp-kimi-provider-actions { display: flex; flex: none; align-items: center; gap: 4px; }
.bp-kimi-provider-form { display: flex; flex-direction: column; gap: 8px; padding: 8px 12px; border: 1px solid var(--bm-border-default); border-radius: 8px; background: var(--bm-bg-sidebar); }
.bp-kimi-provider-form h3 { margin: 0; font-size: 12px; }
.bp-kimi-provider-form label { display: flex; flex-direction: column; gap: 4px; color: var(--bm-text-secondary); font-size: 10.5px; }
.bp-kimi-form-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.bp-kimi-models-input { height: auto; min-height: 74px; padding: 8px 8px; resize: vertical; font-family: var(--bm-font-mono, ui-monospace, monospace); font-size: 10.5px; line-height: 1.5; }

/* Custom provider editor */
.bp-oc-editor { display: flex; flex-direction: column; gap: 16px; padding: 4px 4px 4px; }
.bp-oc-editor-head { display: flex; align-items: center; gap: 8px; }
.bp-oc-back { display: grid; width: 24px; height: 24px; place-items: center; border: 0; border-radius: 6px; background: transparent; color: var(--bm-text-secondary); font-size: 15px; line-height: 1; }
.bp-oc-back:hover { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.bp-oc-avatar { display: grid; width: 26px; height: 26px; place-items: center; border-radius: 7px; background: color-mix(in srgb, var(--bm-text-primary) 8%, transparent); color: var(--bm-text-secondary); font-size: 12px; font-weight: 600; }
.bp-oc-editor-name { max-width: 320px; overflow: hidden; font-size: 13px; font-weight: 650; text-overflow: ellipsis; white-space: nowrap; }
.bp-oc-protocol-pill { max-width: 210px; overflow: hidden; padding: 4px 8px; border: 1px solid var(--bm-border-default); border-radius: 999px; color: var(--bm-text-secondary); font: 9.5px/1.35 var(--bm-font-mono, ui-monospace, monospace); text-overflow: ellipsis; white-space: nowrap; }
.bp-oc-editor-form { display: flex; flex-direction: column; gap: 12px; }
.bp-oc-field { display: flex; flex-direction: column; gap: 4px; }
.bp-oc-label { display: inline-flex; align-items: baseline; gap: 4px; color: var(--bm-text-secondary); font-size: 11.5px; }
.bp-oc-label i, .bp-oc-model-labels i { color: #dc2626; font-style: normal; }
.bp-oc-label small { margin-left: 4px; color: var(--bm-text-muted); font-size: 10.5px; }
.bp-oc-editor .bm-form-control { width: 100%; height: 34px; padding: 8px 12px; border: 1px solid var(--bm-border-default); border-radius: 8px; background: var(--bm-bg-card); font-size: 12.5px; }
.bp-oc-editor .bm-form-control:focus { border-color: color-mix(in srgb, var(--bm-text-primary) 26%, transparent); box-shadow: 0 0 0 3px rgb(13 13 13 / .05); }
.bp-oc-id-row { display: flex; align-items: center; gap: 4px; margin-top: -4px; color: var(--bm-text-secondary); font-size: 11px; }
.bp-oc-info { width: 12px; height: 12px; color: var(--bm-text-muted); }
.bp-oc-id-row code { color: var(--bm-text-secondary); font: 10.5px var(--bm-font-mono, ui-monospace, monospace); }
.bp-oc-secret { position: relative; display: block; }
.bp-oc-secret .bm-form-control { padding-right: 36px; }
.bp-oc-eye { position: absolute; top: 50%; right: 5px; display: grid; width: 26px; height: 26px; transform: translateY(-50%); place-items: center; border: 0; border-radius: 6px; background: transparent; color: var(--bm-text-muted); }
.bp-oc-eye:hover { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.bp-oc-eye svg { width: 15px; height: 15px; }
.bp-oc-check { display: flex; align-items: center; gap: 8px; color: var(--bm-text-secondary); font-size: 12px; }
.bp-oc-check input { width: 14px; height: 14px; margin: 0; accent-color: var(--bm-accent-blue); }
.bp-oc-check small { color: var(--bm-text-muted); font-size: 10.5px; }
.bp-oc-models-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.bp-oc-models-head .bm-btn { height: 26px; padding: 0 12px; font-size: 11px; }
.bp-oc-model-labels, .bp-oc-model-row { display: grid; grid-template-columns: minmax(0, 1.25fr) minmax(0, 0.72fr) minmax(0, 0.9fr) minmax(0, 0.9fr) 26px; gap: 8px; align-items: center; }
.bp-oc-model-labels { margin-bottom: -8px; color: var(--bm-text-secondary); font-size: 11px; }
.bp-oc-model-row .bm-form-control { height: 32px; padding: 4px 8px; font-size: 12px; }
.bp-oc-trash { display: grid; width: 26px; height: 26px; place-items: center; border: 0; border-radius: 6px; background: transparent; color: var(--bm-text-muted); }
.bp-oc-trash:hover { background: var(--bm-bg-hover); color: #b91c1c; }
.bp-oc-trash svg { width: 14px; height: 14px; }
.bp-oc-add-model { align-self: flex-start; height: 26px; padding: 0 8px; border: 1px solid var(--bm-border-default); border-radius: 7px; background: transparent; color: var(--bm-text-secondary); font-size: 11px; }
.bp-oc-add-model:hover { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.bp-oc-editor-foot { display: flex; align-items: center; gap: 8px; margin-top: 4px; padding-top: 12px; border-top: 1px solid var(--bm-border-subtle); }
.bp-oc-foot-spacer { flex: 1; }
.bp-oc-delete { height: 30px; padding: 0 12px; border: 0; border-radius: 7px; background: transparent; color: #b91c1c; font-size: 12px; }
.bp-oc-delete:hover:not(:disabled) { background: color-mix(in srgb, #dc2626 9%, transparent); }
.bp-oc-editor-foot .bm-btn { height: 30px; padding: 0 16px; border-radius: 7px; font-size: 12px; }
</style>
