<script setup>
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { useKimiLiveStore } from '../../stores/kimi-live-store'
import { errorMessage } from '../../stores/project-store'
import { DEFAULT_VOICE_MODEL, getSavedMic, getSavedModel, listMicrophones, saveMic, saveModel } from '../../utils/voice-input'

const props = defineProps({
  open: { type: Boolean, default: false },
  initialTab: { type: String, default: 'account' }
})
const emit = defineEmits(['close'])

const store = useKimiLiveStore()
const api = store.api
const tab = ref('account')
const providers = ref([])
const providersLoading = ref(false)
const providersError = ref('')
const usage = ref(null)
const auth = ref(null)
const busy = ref(false)
const actionError = ref('')
const login = reactive({ state: 'idle', flowId: '', userCode: '', verificationUri: '', verificationUriComplete: '', error: '', expiresAt: '' })
let pollTimer = null

const mics = ref([])
const micId = ref('')
const micMissing = ref(null)
const micBusy = ref(false)

const voiceModels = ref([])
const voiceModelId = ref(getSavedModel())
const voiceModelsLoading = ref(false)
const voiceModelError = ref('')
const voiceDownloadingId = ref('')
let voiceProgressOff = null

function formatModelSize(bytes) {
  const value = Number(bytes || 0)
  if (!value) return '未知大小'
  if (value >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(1)} GB`
  return `${Math.round(value / 1_000_000)} MB`
}

function modelProgressPercent(model) {
  const total = Number(model.progress?.total || model.sizeBytes || 0)
  const received = Number(model.progress?.received || 0)
  return total ? Math.min(100, Math.max(0, Math.round((received / total) * 100))) : 0
}

function attachVoiceProgress() {
  if (voiceProgressOff) return
  const voice = window.electronAPI?.voice
  if (!voice?.onProgress) return
  voiceProgressOff = voice.onProgress(payload => {
    if (!payload?.modelId) return
    const model = voiceModels.value.find(item => item.id === payload.modelId)
    if (!model) return
    model.downloading = true
    model.progress = { received: payload.received, total: payload.total }
  })
}

function detachVoiceProgress() {
  voiceProgressOff?.()
  voiceProgressOff = null
}

async function loadVoiceModels() {
  const voice = window.electronAPI?.voice
  if (!voice?.models) return
  voiceModelsLoading.value = true
  voiceModelError.value = ''
  try {
    const list = await voice.models()
    voiceModels.value = list
    if (!list.some(model => model.id === voiceModelId.value)) {
      voiceModelId.value = DEFAULT_VOICE_MODEL
      saveModel(DEFAULT_VOICE_MODEL)
    }
  } catch (failure) {
    voiceModelError.value = errorMessage(failure)
  } finally {
    voiceModelsLoading.value = false
  }
}

function openVoiceSection() {
  voiceModelId.value = getSavedModel()
  attachVoiceProgress()
  loadMics()
  loadVoiceModels()
}

function chooseVoiceModel(model) {
  voiceModelId.value = model.id
  saveModel(model.id)
}

async function downloadVoiceModel(model) {
  const voice = window.electronAPI?.voice
  if (!voice || model.downloading || model.downloaded || voiceDownloadingId.value) return
  voiceModelError.value = ''
  voiceDownloadingId.value = model.id
  attachVoiceProgress()
  model.downloading = true
  model.progress = { received: 0, total: model.sizeBytes || 0 }
  try {
    await voice.download(model.id)
  } catch (failure) {
    const message = errorMessage(failure)
    if (!/取消/.test(message)) voiceModelError.value = message
  } finally {
    voiceDownloadingId.value = ''
    await loadVoiceModels()
  }
}

async function cancelVoiceDownload(model) {
  try {
    await window.electronAPI?.voice?.cancelDownload(model.id)
  } catch { /* ignore */ }
}

async function loadMics(requestAccess = false) {
  micBusy.value = true
  try {
    const devices = await listMicrophones({ requestAccess })
    mics.value = devices
    const saved = getSavedMic()
    micId.value = saved.id
    micMissing.value = saved.id && !devices.some(device => device.id === saved.id)
      ? { id: saved.id, label: saved.label || '已选麦克风' }
      : null
  } catch {
    mics.value = []
  } finally {
    micBusy.value = false
  }
}

function chooseMic(event) {
  const id = event.target.value
  const device = mics.value.find(item => item.id === id)
  if (id && !device) return
  saveMic(device || { id: '', label: '' })
  micId.value = id
  micMissing.value = null
}

const providerFormOpen = ref(false)
const providerEditing = ref('')
const providerBusy = ref(false)
const providerFormError = ref('')
const providerForm = reactive({ id: '', displayName: '', type: 'openai', baseUrl: '', apiKey: '', models: [] })
const providerModelMeta = ref({})
const DEFAULT_CONTEXT = 256000
const providerTypes = [
  { id: 'kimi', label: 'Kimi' },
  { id: 'openai', label: 'OpenAI' },
  { id: 'openai_responses', label: 'OpenAI Responses' },
  { id: 'anthropic', label: 'Anthropic' },
  { id: 'google-genai', label: 'Google GenAI' },
  { id: 'vertexai', label: 'Vertex AI' },
  { id: 'bedrock', label: 'Amazon Bedrock' }
]
function providerTypeLabel(id) {
  return providerTypes.find(item => item.id === id)?.label || String(id || '')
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
function newKimiModelRow(row = {}) {
  return {
    model: String(row.model || ''),
    context: String(row.context || DEFAULT_CONTEXT),
    efforts: effortsText(row.efforts),
    name: String(row.name || '')
  }
}

const status = computed(() => store.status)
const connected = computed(() => Boolean(status.value?.authenticated))
const managedLoggedIn = computed(() => auth.value?.managed_provider?.status === 'authenticated')
const defaultKimiModel = computed(() => store.defaultModels?.kimi || '')
const defaultModelLabel = computed(() => {
  if (!defaultKimiModel.value) return '跟随 Kimi 内核默认'
  const model = store.models.find(item => item.model === defaultKimiModel.value)
  return model?.display_name || model?.model || defaultKimiModel.value
})
const accountLabel = computed(() => {
  if (!status.value) return '检查中…'
  if (status.value.authenticated) return status.value.product === 'kimi-code-cli' || status.value.product === 'bongproject-spawned' ? 'Kimi 本地内核已连接' : 'Kimi 已连接'
  if (status.value.connected) return 'Kimi 需要登录'
  return '本地服务未启动'
})
const usageRows = computed(() => {
  const usages = usage.value?.quota?.usages || {}
  return Object.entries(usages).map(([key, value]) => ({
    key,
    label: key === 'limit5h' ? '5 小时' : key === 'limit7d' ? '7 天' : key,
    percent: Math.round(Number(value?.usedRatio || 0) * 100),
    resetAt: value?.resetAt ? new Date(value.resetAt).toLocaleString('zh-CN') : ''
  }))
})

function stopPolling() {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null }
}

function resetLogin() {
  stopPolling()
  login.state = 'idle'
  login.flowId = ''
  login.userCode = ''
  login.verificationUri = ''
  login.verificationUriComplete = ''
  login.error = ''
  login.expiresAt = ''
}

async function loadProviders() {
  if (!api) return
  providersLoading.value = true
  providersError.value = ''
  try {
    providers.value = await api.providers()
  } catch (failure) {
    providersError.value = errorMessage(failure)
  } finally {
    providersLoading.value = false
  }
}

async function loadUsage() {
  if (!api || !connected.value) { usage.value = null; return }
  try { usage.value = await api.usage() } catch { usage.value = null }
}

async function loadAuth() {
  if (!api || !connected.value) { auth.value = null; return }
  try { auth.value = await api.authStatus() } catch { auth.value = null }
}

function resetProviderForm() {
  providerEditing.value = ''
  providerForm.id = ''
  providerForm.displayName = ''
  providerForm.type = 'openai'
  providerForm.baseUrl = ''
  providerForm.apiKey = ''
  providerForm.models = []
  providerFormError.value = ''
  providerModelMeta.value = {}
  providerFormOpen.value = false
}

function openAddProvider() {
  resetProviderForm()
  providerForm.models = [newKimiModelRow()]
  providerFormOpen.value = true
}

function addModelRow() {
  providerForm.models.push(newKimiModelRow())
}

function removeModelRow(index) {
  providerForm.models.splice(index, 1)
}

function modelAliasId(providerId, alias) {
  const prefix = `${providerId}/`
  return String(alias || '').startsWith(prefix) ? String(alias).slice(prefix.length) : String(alias || '')
}

function modelsOfProvider(providerId) {
  return store.models.filter(item => String(item.provider || '') === String(providerId))
}

async function openEditProvider(provider) {
  await store.loadModels().catch(() => {})
  const rows = modelsOfProvider(provider.id)
  const meta = {}
  for (const item of rows) {
    const id = modelAliasId(provider.id, item.model)
    meta[id] = {
      max_context_size: Number(item.max_context_size) || DEFAULT_CONTEXT,
      capabilities: Array.isArray(item.capabilities) ? item.capabilities.map(String) : [],
      support_efforts: Array.isArray(item.support_efforts) ? item.support_efforts.map(String) : []
    }
  }
  providerModelMeta.value = meta
  providerEditing.value = provider.id
  providerForm.id = provider.id
  providerForm.displayName = provider.display_name || provider.id
  providerForm.type = provider.type || 'openai'
  providerForm.baseUrl = provider.base_url || ''
  providerForm.apiKey = ''
  providerForm.models = rows.length
    ? rows.map(item => {
      const id = modelAliasId(provider.id, item.model)
      const name = item.display_name && item.display_name !== id && item.display_name !== item.model ? item.display_name : ''
      return newKimiModelRow({
        model: id,
        context: item.max_context_size || DEFAULT_CONTEXT,
        efforts: item.support_efforts,
        name
      })
    })
    : (provider.models || []).map(alias => newKimiModelRow({ model: modelAliasId(provider.id, alias) }))
  providerFormError.value = ''
  providerFormOpen.value = true
}

function providerIdFrom(name) {
  const ascii = String(name || '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')
  return ascii || `provider-${Date.now().toString(36)}`
}

function buildProviderModels() {
  const rows = []
  const seen = new Set()
  for (const entry of providerForm.models) {
    const id = String(entry.model || '').trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    const meta = providerModelMeta.value[id] || {}
    const contextValue = Number(String(entry.context || '').replace(/[^0-9]/g, '')) || Number(meta.max_context_size) || DEFAULT_CONTEXT
    const row = {
      model: id,
      max_context_size: Math.max(1024, contextValue),
      display_name: String(entry.name || '').trim() || id
    }
    if (Array.isArray(meta.capabilities) && meta.capabilities.length) row.capabilities = meta.capabilities.map(String)
    const efforts = parseEfforts(entry.efforts)
    if (efforts.length) row.support_efforts = [...efforts]
    rows.push(row)
  }
  return rows
}

async function saveProvider() {
  providerFormError.value = ''
  const models = buildProviderModels()
  if (!models.length) { providerFormError.value = '至少填写一个模型'; return }
  const id = providerForm.id.trim() || providerIdFrom(providerForm.displayName || models[0].model)
  const body = {
    id,
    type: providerForm.type,
    base_url: providerForm.baseUrl.trim(),
    display_name: providerForm.displayName.trim() || id,
    models
  }
  if (!body.base_url) { providerFormError.value = '请填写 Base URL'; return }
  if (providerForm.apiKey.trim()) body.api_key = providerForm.apiKey.trim()
  providerBusy.value = true
  try {
    await api.providerSave({ ...body, editing: Boolean(providerEditing.value) })
    await Promise.all([loadProviders(), store.loadModels().catch(() => {}), loadAuth()])
    resetProviderForm()
  } catch (failure) {
    providerFormError.value = errorMessage(failure)
  } finally {
    providerBusy.value = false
  }
}

async function removeProvider(provider) {
  if (String(provider.id || '').startsWith('managed:')) {
    providerFormError.value = '托管的 Kimi Provider 不能删除'
    return
  }
  if (!window.confirm(`删除 Provider「${provider.display_name || provider.id}」？`)) return
  providerBusy.value = true
  providerFormError.value = ''
  try {
    await api.providerDelete(provider.id)
    await Promise.all([loadProviders(), store.loadModels().catch(() => {})])
  } catch (failure) {
    providerFormError.value = errorMessage(failure)
  } finally {
    providerBusy.value = false
  }
}

async function refreshAll() {
  await store.refreshStatus(true)
  await Promise.all([loadProviders(), loadUsage(), loadAuth()])
  if (connected.value) store.loadModels().catch(() => {})
}

async function afterLogin() {
  resetLogin()
  login.state = 'success'
  await store.refreshStatus(true)
  await Promise.all([loadUsage(), loadAuth(), loadProviders()])
  store.loadModels().catch(() => {})
}

async function startLogin() {
  if (!api) return
  actionError.value = ''
  busy.value = true
  resetLogin()
  try {
    const result = await api.oauthStart()
    if (result?.status === 'authenticated') {
      await afterLogin()
      return
    }
    login.state = 'pending'
    login.flowId = result?.flow_id || ''
    login.userCode = result?.user_code || ''
    login.verificationUri = result?.verification_uri || ''
    login.verificationUriComplete = result?.verification_uri_complete || login.verificationUri
    login.expiresAt = result?.expires_at || ''
    if (login.verificationUriComplete) {
      try { await window.electronAPI?.openExternalUrl?.(login.verificationUriComplete) } catch { /* 用户仍可复制链接 */ }
    }
    const interval = Math.max(2, Number(result?.interval) || 5) * 1000
    pollTimer = setInterval(pollLogin, interval)
  } catch (failure) {
    login.state = 'error'
    login.error = errorMessage(failure)
  } finally {
    busy.value = false
  }
}

async function pollLogin() {
  if (!api) return
  try {
    const result = await api.oauthPoll()
    if (!result) return
    if (result.status === 'authenticated') {
      await afterLogin()
      return
    }
    if (['denied', 'expired', 'cancelled'].includes(result.status)) {
      stopPolling()
      login.state = result.status === 'denied' ? 'denied' : 'expired'
      login.error = result.error_message || ''
    }
  } catch (failure) {
    stopPolling()
    login.state = 'error'
    login.error = errorMessage(failure)
  }
}

async function cancelLogin() {
  try { await api?.oauthCancel?.() } catch { /* 取消失败也关闭本地流程 */ }
  resetLogin()
}

async function logout() {
  if (!window.confirm('退出当前 Kimi 账号？')) return
  busy.value = true
  actionError.value = ''
  try {
    await api.logout()
    usage.value = null
    auth.value = null
    await store.refreshStatus(true)
  } catch (failure) {
    actionError.value = errorMessage(failure)
  } finally {
    busy.value = false
  }
}

async function restartServer() {
  busy.value = true
  actionError.value = ''
  try {
    await api.restartServer()
    await refreshAll()
  } catch (failure) {
    actionError.value = errorMessage(failure)
  } finally {
    busy.value = false
  }
}

async function openSettingsPage() {
  actionError.value = ''
  try {
    await api.openSettings()
  } catch (failure) {
    actionError.value = errorMessage(failure)
  }
}

async function copyCode() {
  if (!login.userCode) return
  try { await window.electronAPI?.writeClipboardText?.(login.userCode) } catch {
    try { await navigator.clipboard.writeText(login.userCode) } catch { /* ignore */ }
  }
}

async function openVerification() {
  const url = login.verificationUriComplete || login.verificationUri
  if (!url) return
  try { await window.electronAPI?.openExternalUrl?.(url) } catch { /* 用户仍可复制链接 */ }
}

function close() {
  if (login.state === 'pending') cancelLogin()
  emit('close')
}

watch(() => props.open, value => {
  if (!value) {
    detachVoiceProgress()
    return
  }
  tab.value = props.initialTab
  resetLogin()
  resetProviderForm()
  if (tab.value === 'voice') openVoiceSection()
  refreshAll().catch(() => {})
})

watch(() => props.initialTab, value => {
  if (props.open) tab.value = value
})

watch(tab, value => {
  if (value === 'voice') openVoiceSection()
  else detachVoiceProgress()
  if (value === 'models') store.loadModels().catch(() => {})
})

onBeforeUnmount(() => {
  stopPolling()
  detachVoiceProgress()
})
</script>

<template>
  <div v-if="open" class="bp-kimi-settings-overlay" @click.self="close">
    <section class="bp-kimi-settings" role="dialog" aria-label="Kimi 设置">
      <header class="bp-kimi-settings-head">
        <h2>Kimi 设置</h2>
        <button type="button" class="bp-kimi-settings-close" aria-label="关闭" @click="close">×</button>
      </header>
      <nav class="bp-kimi-settings-tabs">
        <button type="button" :class="{ active: tab === 'account' }" @click="tab = 'account'">账号</button>
        <button type="button" :class="{ active: tab === 'providers' }" @click="tab = 'providers'">Provider</button>
        <button type="button" :class="{ active: tab === 'models' }" @click="tab = 'models'">模型</button>
        <button type="button" :class="{ active: tab === 'voice' }" @click="tab = 'voice'">语音</button>
      </nav>

      <div v-if="tab === 'account'" class="bp-kimi-settings-body">
        <div class="bp-kimi-account-card">
          <div class="bp-kimi-account-main">
            <strong>{{ accountLabel }}</strong>
            <span v-if="status">{{ [status.product, status.version, status.host && `${status.host}:${status.port}`].filter(Boolean).join(' · ') || '本地服务' }}</span>
            <span v-if="status?.error" class="bp-kimi-settings-error">{{ status.error }}</span>
          </div>
          <div class="bp-kimi-account-actions">
            <button type="button" class="bm-btn" :disabled="busy" @click="restartServer">重启本地服务</button>
            <button type="button" class="bm-btn" @click="openSettingsPage">打开完整设置页</button>
          </div>
        </div>

        <div v-if="connected" class="bp-kimi-settings-group">
          <div class="bp-kimi-settings-row">
            <span>Provider</span>
            <strong>{{ auth?.providers_count ?? providers.length }} 个</strong>
          </div>
          <div class="bp-kimi-settings-row">
            <span>模型</span>
            <strong>{{ store.models.length }} 个</strong>
          </div>
          <div class="bp-kimi-settings-row">
            <span>Kimi 账号</span>
            <strong>{{ managedLoggedIn ? '已登录' : '未登录' }}</strong>
          </div>
          <div v-if="usageRows.length" class="bp-kimi-usage">
            <div v-for="row in usageRows" :key="row.key" class="bp-kimi-usage-row">
              <span>{{ row.label }}额度</span>
              <div class="bp-kimi-usage-bar"><i :style="{ width: `${Math.min(100, row.percent)}%` }"></i></div>
              <strong>{{ row.percent }}%</strong>
            </div>
            <p v-if="usageRows[0]?.resetAt" class="bp-kimi-settings-note">重置于 {{ usageRows[0].resetAt }}</p>
          </div>
          <div v-if="managedLoggedIn" class="bp-kimi-settings-actions">
            <button type="button" class="bm-btn" :disabled="busy" @click="logout">退出登录</button>
          </div>
        </div>

        <div class="bp-kimi-settings-group">
          <p class="bp-kimi-settings-note">登录使用 Kimi Code CLI 的设备码流程，凭据保存在 ~/.kimi-code，与命令行共用。</p>

          <div v-if="login.state === 'pending'" class="bp-kimi-login-box">
            <p>在浏览器中打开以下链接并确认：</p>
            <div class="bp-kimi-login-link">
              <code>{{ login.verificationUriComplete || login.verificationUri }}</code>
              <button type="button" class="bm-btn" @click="openVerification">打开</button>
            </div>
            <p v-if="login.userCode" class="bp-kimi-login-code">验证码 <strong>{{ login.userCode }}</strong><button type="button" class="bm-btn" @click="copyCode">复制</button></p>
            <p class="bp-kimi-settings-note">等待授权中… 完成后会自动刷新。</p>
            <button type="button" class="bm-btn" @click="cancelLogin">取消登录</button>
          </div>

          <div v-else-if="login.state === 'success'" class="bp-kimi-login-box is-success">
            <p>登录成功，已连接 Kimi。</p>
            <button type="button" class="bm-btn" @click="resetLogin">关闭</button>
          </div>

          <div v-else-if="login.state === 'error' || login.state === 'expired' || login.state === 'denied'" class="bp-kimi-login-box is-error">
            <p>{{ login.state === 'denied' ? '授权被拒绝' : login.state === 'expired' ? '设备码已过期，请重新登录' : (login.error || '登录失败') }}</p>
            <button type="button" class="bm-btn bm-btn-primary" :disabled="busy" @click="startLogin">重新登录</button>
          </div>

          <div v-else-if="!managedLoggedIn" class="bp-kimi-settings-actions">
            <button type="button" class="bm-btn bm-btn-primary" :disabled="busy" @click="startLogin">登录 Kimi</button>
          </div>
        </div>

        <p v-if="actionError" class="bp-kimi-settings-error" role="alert">{{ actionError }}</p>
        <p class="bp-kimi-settings-note">高级设置（Agent、Skills、MCP、插件）在「打开完整设置页」中管理。</p>
      </div>

      <div v-else-if="tab === 'providers'" class="bp-kimi-settings-body">
        <div class="bp-kimi-settings-actions">
          <button type="button" class="bm-btn bm-btn-primary" @click="openAddProvider">＋ 添加 Provider</button>
          <button type="button" class="bm-btn" :disabled="providersLoading" @click="loadProviders">刷新列表</button>
          <button type="button" class="bm-btn" @click="openSettingsPage">完整设置页</button>
        </div>
        <p v-if="providerFormError" class="bp-kimi-settings-error" role="alert">{{ providerFormError }}</p>
        <form v-if="providerFormOpen" class="bp-kimi-provider-form" @submit.prevent="saveProvider">
          <h3>{{ providerEditing ? '编辑 Provider' : '添加 Provider' }}</h3>
          <div class="bp-kimi-form-grid">
            <label>名称<input v-model="providerForm.displayName" class="bm-form-control" placeholder="例如 DeepSeek"></label>
            <label>ID<input v-model="providerForm.id" class="bm-form-control" :disabled="Boolean(providerEditing)" placeholder="自动生成"></label>
          </div>
          <div class="bp-kimi-form-grid">
            <label>类型
              <select v-model="providerForm.type" class="bm-form-control">
                <option v-for="item in providerTypes" :key="item.id" :value="item.id">{{ item.label }}</option>
              </select>
            </label>
            <label>Base URL<input v-model="providerForm.baseUrl" class="bm-form-control" placeholder="https://api.example.com/v1"></label>
          </div>
          <label>API Key<input v-model="providerForm.apiKey" class="bm-form-control" type="password" :placeholder="providerEditing ? '留空表示不修改' : 'sk-…'"></label>
          <div class="bp-kimi-pmodel-head">
            <span class="bp-kimi-pmodel-title">模型 <i>*</i><small>{{ providerForm.models.length }} 个模型</small></span>
            <button type="button" class="bm-btn" @click="addModelRow">＋ 添加模型</button>
          </div>
          <div class="bp-kimi-pmodel-labels">
            <span>模型 ID <i>*</i></span>
            <span>上下文 <i>*</i></span>
            <span>思考档位</span>
            <span>显示名</span>
            <span></span>
          </div>
          <div v-for="(row, index) in providerForm.models" :key="index" class="bp-kimi-pmodel-row">
            <input v-model="row.model" class="bm-form-control" placeholder="模型 ID" aria-label="模型 ID" autocomplete="off">
            <input v-model="row.context" class="bm-form-control" inputmode="numeric" placeholder="256000" aria-label="上下文长度" autocomplete="off">
            <input v-model="row.efforts" class="bm-form-control" placeholder="默认" aria-label="思考档位" title="用逗号分隔，例如 low,high,max；留空使用 Kimi/模型默认" autocomplete="off">
            <input v-model="row.name" class="bm-form-control" placeholder="可选" aria-label="显示名" autocomplete="off">
            <button type="button" class="bp-kimi-provider-trash" aria-label="删除模型" @click="removeModelRow(index)">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M4 7h16M9 7V4.8h6V7m-8 0 .8 12.2h8.4L18 7M10 11v5m4-5v5"/></svg>
            </button>
          </div>
          <p class="bp-kimi-settings-note">思考档位用逗号分隔，例如 low,high,max；留空使用 Kimi/模型默认。编辑时会保留模型的能力设置。</p>
          <div class="bp-kimi-settings-actions">
            <button type="submit" class="bm-btn bm-btn-primary" :disabled="providerBusy">保存</button>
            <button type="button" class="bm-btn" @click="resetProviderForm">取消</button>
          </div>
        </form>
        <p v-if="providersError" class="bp-kimi-settings-error" role="alert">{{ providersError }}</p>
        <div v-for="provider in providers" :key="provider.id" class="bp-kimi-provider">
          <div class="bp-kimi-provider-main">
            <strong>{{ provider.display_name || provider.id }}</strong>
            <span>{{ provider.id }} · {{ providerTypeLabel(provider.type) }} · {{ provider.base_url }}</span>
            <small>{{ (provider.models || []).length }} 个模型 · {{ provider.id === 'managed:kimi-code' ? 'OAuth 托管' : (provider.has_api_key ? '已有 Key' : '缺少 Key') }} · {{ provider.status }}</small>
          </div>
          <div class="bp-kimi-provider-actions">
            <span v-if="provider.id === 'managed:kimi-code' && connected" class="bp-kimi-provider-badge">已登录</span>
            <template v-else>
              <button type="button" class="bm-btn" :disabled="providerBusy" @click="openEditProvider(provider)">编辑</button>
              <button type="button" class="bm-btn" :disabled="providerBusy" @click="removeProvider(provider)">删除</button>
            </template>
          </div>
        </div>
        <p v-if="!providers.length && !providersLoading" class="bp-kimi-settings-note">还没有配置 Provider。</p>
        <p class="bp-kimi-settings-note">模型的能力、思考强度等高级属性可在「完整设置页」里调整。</p>
      </div>

      <div v-else-if="tab === 'models'" class="bp-kimi-settings-body">
        <div class="bp-kimi-settings-group">
          <div class="bp-kimi-settings-row">
            <span>默认模型</span>
            <strong>{{ defaultModelLabel }}</strong>
          </div>
          <div class="bp-kimi-voice-section-head">
            <span>新建 Kimi 对话时使用</span>
            <button type="button" class="bm-btn" :disabled="!connected" @click="loadProviders(); store.loadModels().catch(() => {})">刷新列表</button>
          </div>
          <div class="bp-kimi-model-list" role="radiogroup" aria-label="默认模型">
            <div
              class="bp-kimi-model-row"
              :class="{ 'is-active': !defaultKimiModel }"
              role="radio"
              tabindex="0"
              :aria-checked="!defaultKimiModel"
              @click="store.setDefaultModel('kimi', '')"
              @keydown.enter.prevent="store.setDefaultModel('kimi', '')"
              @keydown.space.prevent="store.setDefaultModel('kimi', '')"
            >
              <span class="bp-kimi-model-radio" aria-hidden="true"></span>
              <div class="bp-kimi-model-main">
                <div class="bp-kimi-model-title"><strong>跟随 Kimi 内核默认</strong></div>
                <span class="bp-kimi-model-summary">不指定默认模型，由 Kimi 内核决定</span>
              </div>
            </div>
            <div
              v-for="model in store.models"
              :key="model.model"
              class="bp-kimi-model-row"
              :class="{ 'is-active': defaultKimiModel === model.model }"
              role="radio"
              tabindex="0"
              :aria-checked="defaultKimiModel === model.model"
              @click="store.setDefaultModel('kimi', model.model)"
              @keydown.enter.prevent="store.setDefaultModel('kimi', model.model)"
              @keydown.space.prevent="store.setDefaultModel('kimi', model.model)"
            >
              <span class="bp-kimi-model-radio" aria-hidden="true"></span>
              <div class="bp-kimi-model-main">
                <div class="bp-kimi-model-title"><strong>{{ model.display_name || model.model }}</strong></div>
                <span class="bp-kimi-model-summary">{{ model.provider_name || model.provider }}{{ model.max_context_size ? ` · ${Math.round(Number(model.max_context_size) / 1000)}K` : '' }}</span>
              </div>
            </div>
          </div>
          <p v-if="!store.models.length" class="bp-kimi-settings-note">暂无可选模型，请先登录 Kimi 或配置 Provider。</p>
          <p class="bp-kimi-settings-note">默认模型只影响新建对话；已有对话继续使用各自当前的模型。</p>
        </div>
      </div>

      <div v-else class="bp-kimi-settings-body">
        <div class="bp-kimi-settings-group">
          <div class="bp-kimi-voice-section-head">
            <span>识别模型</span>
            <button type="button" class="bm-btn" :disabled="voiceModelsLoading" @click="loadVoiceModels">{{ voiceModelsLoading ? '读取中…' : '刷新' }}</button>
          </div>
          <div class="bp-kimi-model-list" role="radiogroup" aria-label="语音识别模型">
            <div
              v-for="model in voiceModels"
              :key="model.id"
              class="bp-kimi-model-row"
              :class="{ 'is-active': voiceModelId === model.id, 'is-downloading': model.downloading }"
              role="radio"
              tabindex="0"
              :aria-checked="voiceModelId === model.id"
              @click="chooseVoiceModel(model)"
              @keydown.enter.prevent="chooseVoiceModel(model)"
              @keydown.space.prevent="chooseVoiceModel(model)"
            >
              <span class="bp-kimi-model-radio" aria-hidden="true"></span>
              <div class="bp-kimi-model-main">
                <div class="bp-kimi-model-title">
                  <strong>{{ model.label }}</strong>
                  <span v-if="model.default" class="bp-kimi-model-tag">默认</span>
                  <span v-if="model.downloaded" class="bp-kimi-model-tag is-ready">已下载</span>
                </div>
                <span class="bp-kimi-model-summary">{{ model.summary }} · {{ formatModelSize(model.downloaded ? model.bytes : model.sizeBytes) }}</span>
                <div v-if="model.downloading" class="bp-kimi-model-progress">
                  <span class="bp-kimi-model-progress-track"><i :style="{ width: `${modelProgressPercent(model)}%` }"></i></span>
                  <span class="bp-kimi-model-progress-meta">{{ modelProgressPercent(model) }}%</span>
                  <button type="button" class="bm-btn" @click.stop="cancelVoiceDownload(model)">取消</button>
                </div>
              </div>
              <button
                v-if="!model.downloaded && !model.downloading"
                type="button"
                class="bm-btn bp-kimi-model-download"
                :disabled="Boolean(voiceDownloadingId)"
                @click.stop="downloadVoiceModel(model)"
              >{{ voiceDownloadingId === model.id ? '下载中…' : '下载' }}</button>
            </div>
          </div>
          <p v-if="voiceModelError" class="bp-kimi-settings-error" role="alert">{{ voiceModelError }}</p>
          <p v-if="!voiceModels.length && !voiceModelsLoading && !voiceModelError" class="bp-kimi-settings-note">暂无可选模型。</p>
          <p class="bp-kimi-settings-note">默认模型为 Whisper large-v3；其它模型来自 whisper.cpp 官方 GGML 仓库，免费下载。已下载的模型切换时直接复用，不会重复下载；首次使用未下载的模型也会自动下载。</p>
        </div>
        <div class="bp-kimi-settings-group">
          <label class="bp-kimi-mic-field">输入设备
            <select class="bm-form-control" :value="micId" :disabled="micBusy" @change="chooseMic">
              <option value="">系统默认</option>
              <option v-if="micMissing" :value="micMissing.id">{{ micMissing.label }}（未连接）</option>
              <option v-for="device in mics" :key="device.id" :value="device.id">{{ device.label }}</option>
            </select>
          </label>
          <div class="bp-kimi-settings-actions">
            <button type="button" class="bm-btn" :disabled="micBusy" @click="loadMics(true)">{{ micBusy ? '读取中…' : '刷新设备' }}</button>
          </div>
          <p class="bp-kimi-settings-note">合盖或内置麦克风不可用时，可在这里改选外接麦克风；选择立即保存，之后每次语音输入都会使用它。所选设备不在线时会回退到系统默认。</p>
          <p class="bp-kimi-settings-note">首次列出设备名称需要麦克风权限（系统设置 › 隐私与安全性 › 麦克风）。</p>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.bp-kimi-settings-overlay { position: fixed; inset: 0; z-index: 220; display: grid; place-items: center; padding: 20px; background: rgb(20 19 16 / .32); backdrop-filter: blur(3px); }
.bp-kimi-settings { display: flex; width: min(600px, 94vw); max-height: min(700px, 88vh); flex-direction: column; overflow: hidden; border: 1px solid var(--bm-border-default); border-radius: 12px; background: var(--bm-bg-card); box-shadow: 0 24px 70px rgb(28 25 20 / .24); }
.bp-kimi-settings-head { display: flex; align-items: center; justify-content: space-between; padding: 12px 16px 8px; }
.bp-kimi-settings-head h2 { margin: 0; font: 600 14px/1.2 var(--bm-font-display); letter-spacing: -.01em; }
.bp-kimi-settings-close { display: grid; place-items: center; width: 24px; height: 24px; border: 1px solid var(--bm-border-subtle); border-radius: 50%; background: transparent; color: var(--bm-text-secondary); font-size: 16px; line-height: 1; }
.bp-kimi-settings-close:hover { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.bp-kimi-settings-tabs { display: flex; gap: 4px; padding: 0 16px 8px; border-bottom: 1px solid var(--bm-border-subtle); }
.bp-kimi-settings-tabs button { height: 25px; padding: 0 12px; border: 0; border-radius: 6px; background: transparent; color: var(--bm-text-secondary); font-size: 11.5px; }
.bp-kimi-settings-tabs button:hover { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.bp-kimi-settings-tabs button.active { background: var(--bm-bg-hover); color: var(--bm-text-primary); font-weight: 650; }
.bp-kimi-settings-body { display: flex; min-height: 0; flex-direction: column; gap: 8px; overflow: auto; padding: 12px 16px 16px; }
.bp-kimi-account-card { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 12px; border: 1px solid var(--bm-border-subtle); border-radius: 8px; background: var(--bm-bg-sidebar); }
.bp-kimi-account-main { display: flex; min-width: 0; flex-direction: column; gap: 4px; }
.bp-kimi-account-main strong { font-size: 12px; }
.bp-kimi-account-main span { color: var(--bm-text-muted); font-size: 10px; }
.bp-kimi-account-actions { display: flex; flex: none; gap: 4px; }
.bp-kimi-settings-group { display: flex; flex-direction: column; gap: 8px; }
.bp-kimi-settings-row { display: flex; align-items: center; justify-content: space-between; padding: 4px 0; border-bottom: 1px solid var(--bm-border-subtle); font-size: 11.5px; }
.bp-kimi-settings-row span { color: var(--bm-text-secondary); }
.bp-kimi-settings-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.bp-kimi-settings-note { margin: 0; color: var(--bm-text-muted); font-size: 10px; line-height: 1.5; }
.bp-kimi-settings-error { margin: 0; color: #b91c1c; font-size: 10.5px; line-height: 1.5; }
.bp-kimi-usage { display: flex; flex-direction: column; gap: 4px; padding: 4px 0; }
.bp-kimi-usage-row { display: grid; grid-template-columns: 64px 1fr 36px; align-items: center; gap: 8px; font-size: 10.5px; color: var(--bm-text-secondary); }
.bp-kimi-usage-bar { height: 5px; overflow: hidden; border-radius: 999px; background: var(--bm-bg-hover); }
.bp-kimi-usage-bar i { display: block; height: 100%; border-radius: inherit; background: var(--bm-accent-blue); }
.bp-kimi-usage-row strong { text-align: right; color: var(--bm-text-primary); font-size: 10.5px; }
.bp-kimi-login-box { display: flex; flex-direction: column; gap: 8px; padding: 8px 12px; border: 1px solid var(--bm-border-subtle); border-radius: 8px; background: var(--bm-bg-sidebar); font-size: 11px; }
.bp-kimi-login-box p { margin: 0; }
.bp-kimi-login-box.is-success { border-color: color-mix(in srgb, #22c55e 40%, var(--bm-border-subtle)); }
.bp-kimi-login-box.is-error { border-color: color-mix(in srgb, #ef4444 40%, var(--bm-border-subtle)); }
.bp-kimi-login-link { display: flex; align-items: center; gap: 8px; }
.bp-kimi-login-link code { min-width: 0; flex: 1; overflow: hidden; padding: 4px 8px; border-radius: 5px; background: var(--bm-bg-card); color: var(--bm-text-secondary); font: 10px/1.4 var(--bm-font-mono, monospace); text-overflow: ellipsis; white-space: nowrap; }
.bp-kimi-login-code { display: flex; align-items: center; gap: 8px; }
.bp-kimi-login-code strong { padding: 4px 8px; border-radius: 4px; background: var(--bm-bg-card); font: 600 12px/1.4 var(--bm-font-mono, monospace); letter-spacing: .08em; }
.bp-kimi-mic-field { display: flex; flex-direction: column; gap: 4px; color: var(--bm-text-secondary); font-size: 11px; }
.bp-kimi-voice-section-head { display: flex; align-items: center; justify-content: space-between; color: var(--bm-text-secondary); font-size: 11px; }
.bp-kimi-voice-section-head .bm-btn { min-height: 22px; height: 22px; padding: 0 8px; font-size: 10px; }
.bp-kimi-model-list { display: flex; flex-direction: column; gap: 4px; }
.bp-kimi-model-row { display: flex; align-items: center; gap: 8px; padding: 8px 8px; border: 1px solid var(--bm-border-subtle); border-radius: 8px; background: var(--bm-bg-card); cursor: pointer; outline: none; transition: border-color 140ms ease, background 140ms ease; }
.bp-kimi-model-row:hover { background: var(--bm-bg-hover); }
.bp-kimi-model-row:focus-visible { border-color: var(--bm-accent-blue); }
.bp-kimi-model-row.is-active { border-color: color-mix(in srgb, var(--bm-accent-blue) 44%, var(--bm-border-subtle)); background: color-mix(in srgb, var(--bm-accent-blue) 5%, var(--bm-bg-card)); }
.bp-kimi-model-radio { display: grid; flex: none; place-items: center; width: 14px; height: 14px; border: 1px solid var(--bm-border-default); border-radius: 50%; background: var(--bm-bg-card); }
.bp-kimi-model-row.is-active .bp-kimi-model-radio { border-color: var(--bm-accent-blue); }
.bp-kimi-model-row.is-active .bp-kimi-model-radio::after { content: ''; width: 7px; height: 7px; border-radius: 50%; background: var(--bm-accent-blue); }
.bp-kimi-model-main { display: flex; min-width: 0; flex: 1; flex-direction: column; gap: 4px; }
.bp-kimi-model-title { display: flex; align-items: center; gap: 4px; min-width: 0; }
.bp-kimi-model-title strong { overflow: hidden; font-size: 11.5px; text-overflow: ellipsis; white-space: nowrap; }
.bp-kimi-model-tag { flex: none; padding: 4px 4px; border-radius: 999px; background: var(--bm-bg-hover); color: var(--bm-text-secondary); font-size: 9px; line-height: 1.45; }
.bp-kimi-model-tag.is-ready { background: color-mix(in srgb, #22c55e 14%, transparent); color: #15803d; }
.bp-kimi-model-summary { overflow: hidden; color: var(--bm-text-muted); font-size: 9.5px; text-overflow: ellipsis; white-space: nowrap; }
.bp-kimi-model-download { flex: none; min-height: 22px; height: 22px; padding: 0 8px; font-size: 10px; }
.bp-kimi-model-progress { display: flex; align-items: center; gap: 8px; margin-top: 4px; }
.bp-kimi-model-progress-track { position: relative; flex: 1; min-width: 40px; height: 4px; overflow: hidden; border-radius: 999px; background: var(--bm-bg-hover); }
.bp-kimi-model-progress-track i { position: absolute; inset: 0 auto 0 0; border-radius: inherit; background: var(--bm-accent-blue); transition: width 180ms ease; }
.bp-kimi-model-progress-meta { flex: none; color: var(--bm-text-secondary); font-size: 9.5px; font-variant-numeric: tabular-nums; }
.bp-kimi-model-progress .bm-btn { flex: none; min-height: 20px; height: 20px; padding: 0 8px; font-size: 9.5px; }
.bp-kimi-provider { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 8px; border: 1px solid var(--bm-border-subtle); border-radius: 7px; }
.bp-kimi-provider-main { display: flex; min-width: 0; flex-direction: column; gap: 4px; }
.bp-kimi-provider-main strong { font-size: 11.5px; }
.bp-kimi-provider-main span, .bp-kimi-provider-main small { overflow: hidden; color: var(--bm-text-muted); font-size: 9.5px; text-overflow: ellipsis; white-space: nowrap; }
.bp-kimi-provider-badge { flex: none; padding: 4px 8px; border-radius: 999px; background: color-mix(in srgb, #22c55e 14%, transparent); color: #15803d; font-size: 9.5px; }
.bp-kimi-provider-actions { display: flex; flex: none; align-items: center; gap: 4px; }
.bp-kimi-provider-form { display: flex; flex-direction: column; gap: 8px; padding: 8px 12px; border: 1px solid var(--bm-border-default); border-radius: 8px; background: var(--bm-bg-sidebar); }
.bp-kimi-provider-form h3 { margin: 0; font-size: 12px; }
.bp-kimi-provider-form label { display: flex; flex-direction: column; gap: 4px; color: var(--bm-text-secondary); font-size: 10.5px; }
.bp-kimi-form-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.bp-kimi-pmodel-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.bp-kimi-pmodel-head .bm-btn { height: 26px; padding: 0 12px; font-size: 11px; }
.bp-kimi-pmodel-title { display: inline-flex; align-items: baseline; gap: 4px; color: var(--bm-text-secondary); font-size: 10.5px; }
.bp-kimi-pmodel-title i, .bp-kimi-pmodel-labels i { color: #dc2626; font-style: normal; }
.bp-kimi-pmodel-title small { margin-left: 4px; color: var(--bm-text-muted); font-size: 10px; }
.bp-kimi-pmodel-labels, .bp-kimi-pmodel-row { display: grid; grid-template-columns: minmax(0, 1.25fr) minmax(0, 0.72fr) minmax(0, 0.9fr) minmax(0, 0.9fr) 26px; gap: 8px; align-items: center; }
.bp-kimi-pmodel-labels { margin-bottom: -4px; color: var(--bm-text-secondary); font-size: 11px; }
.bp-kimi-pmodel-row .bm-form-control { width: 100%; height: 32px; padding: 4px 8px; border: 1px solid var(--bm-border-default); border-radius: 8px; background: var(--bm-bg-card); font-size: 12px; }
.bp-kimi-provider-trash { display: grid; width: 26px; height: 26px; place-items: center; border: 0; border-radius: 6px; background: transparent; color: var(--bm-text-muted); }
.bp-kimi-provider-trash:hover { background: var(--bm-bg-hover); color: #b91c1c; }
.bp-kimi-provider-trash svg { width: 14px; height: 14px; }
</style>
