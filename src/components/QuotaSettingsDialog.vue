<script setup>
import { computed, nextTick, reactive, ref } from 'vue'
import { providerIcon, thirdPartyIcon } from '../utils/provider-icons.mjs'

const api = window.electronAPI
const dialog = ref(null)
const loading = ref(false)
const saving = ref(false)
const error = ref('')
const providers = ref([])
const expanded = ref(new Set())
const settings = reactive({ limitsEnabled: true, refreshMs: 300000, enabled: [], order: [], extras: {} })
const fieldValues = reactive({})
const secretInputs = reactive({})
const secretConfigured = reactive({})
const secretCleared = reactive({})
const profileRows = ref([])
const profileGroups = reactive({})

const refreshOptions = [
  { value: 60000, label: '1 分钟' },
  { value: 300000, label: '5 分钟' },
  { value: 600000, label: '10 分钟' },
  { value: 1800000, label: '30 分钟' }
]

const adapterOptions = [
  { value: 'sub2api', label: 'Sub2API' },
  { value: 'newapi-account', label: 'NewAPI（账号）' },
  { value: 'newapi-token', label: 'NewAPI（API Key）' },
  { value: 'custom', label: '自定义余额接口' }
]

const orderedProviders = computed(() => {
  const index = new Map((settings.order || []).map((id, position) => [id, position]))
  return [...providers.value].sort((a, b) => (index.get(a.id) ?? 1e9) - (index.get(b.id) ?? 1e9))
})

const enabledCount = computed(() => settings.enabled?.length || 0)


const fieldLabels = {
  kimiApiKey: 'API Key',
  kimiWebAccessToken: 'Web Access Token',
  deepseekApiKey: 'API Key',
  claudeWebCookie: 'Web Cookie',
  claudeWebOrganizationId: 'Organization ID',
  opencodeCookie: 'Cookie',
  copilotApiToken: 'API Token',
  copilotEnterpriseHost: 'Enterprise Host',
  zedCookie: 'Cookie',
  commandcodeCookie: 'Cookie',
  zaiApiKey: 'API Key',
  zaiApiRegion: 'API 区域',
  zaiTeamApiKey: 'API Key',
  zaiTeamOrganizationId: 'Organization ID',
  zaiTeamProjectId: 'Project ID',
  qoderCookie: 'Cookie',
  qoderSite: '站点',
  devinBearerToken: 'Bearer Token',
  devinOrganization: 'Organization',
  minimaxApiKey: 'API Key',
  minimaxApiRegion: 'API 区域',
  minimaxBillingMode: '计费模式',
  typesafeCookie: 'Cookie',
  volcengineAccessKeyId: 'Access Key ID',
  volcengineSecretAccessKey: 'Secret Access Key',
  volcengineRegion: '区域',
  volcengineAgentAccessKeyId: 'Agent Access Key ID',
  volcengineAgentSecretAccessKey: 'Agent Secret Access Key',
  volcengineAgentRegion: 'Agent 区域',
  ollamaCookie: 'Cookie',
  traeAccessToken: 'Access Token',
  traeDeviceId: 'Device ID',
  alibabaCookie: 'Cookie',
  alibabaVariant: '站点变体',
  stepfunToken: 'Token',
  notionCookie: 'Cookie',
  notionWorkspaceId: 'Workspace ID',
  clineApiKey: 'API Key',
  factoryApiKey: 'API Key',
  workbuddyAccessToken: 'Access Token',
  workbuddyUserId: 'User ID',
  workbuddyEnterpriseId: 'Enterprise ID',
  workbuddyDomain: 'Domain',
  workbuddyLocale: 'Locale',
  workbuddyDepartmentInfo: 'Department Info'
}

function fieldLabel(key) {
  if (fieldLabels[key]) return fieldLabels[key]
  return String(key)
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/\bApi\b/g, 'API')
    .replace(/\bId\b/g, 'ID')
    .replace(/\bUrl\b/g, 'URL')
}

function isExpanded(id) {
  return expanded.value.has(id)
}

function toggleExpand(id) {
  const next = new Set(expanded.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  expanded.value = next
}

function isEnabled(id) {
  return settings.enabled.includes(id)
}

function toggleEnabled(id) {
  settings.enabled = isEnabled(id)
    ? settings.enabled.filter(item => item !== id)
    : [...settings.enabled, id]
}

function moveProvider(id, delta) {
  const order = [...settings.order]
  const index = order.indexOf(id)
  if (index < 0) return
  let target = index + delta
  while (target >= 0 && target < order.length && !settings.enabled.includes(order[target])) target += delta
  if (target < 0 || target >= order.length) return
  const swap = order[index]
  order[index] = order[target]
  order[target] = swap
  settings.order = order
}

function clearSecret(key) {
  secretInputs[key] = ''
  secretCleared[key] = true
}

function undoClearSecret(key) {
  secretCleared[key] = false
}

function resetState() {
  error.value = ''
  expanded.value = new Set()
  providers.value = []
  profileRows.value = []
  for (const key of Object.keys(profileGroups)) delete profileGroups[key]
  for (const key of Object.keys(fieldValues)) delete fieldValues[key]
  for (const key of Object.keys(secretInputs)) delete secretInputs[key]
  for (const key of Object.keys(secretConfigured)) delete secretConfigured[key]
  for (const key of Object.keys(secretCleared)) delete secretCleared[key]
}

const extraDefaults = {
  claudePrepaidBalanceEnabled: true,
  opencodeLocalLimitsEnabled: false,
  opencodeAmbientEnabled: true
}

function applyData(data) {
  providers.value = data.providers || []
  Object.assign(settings, data.settings || {})
  settings.extras = { ...extraDefaults, ...(data.settings?.extras || {}) }
  const ids = providers.value.map(item => item.id)
  const order = (data.settings?.order || []).filter(id => ids.includes(id))
  for (const id of ids) if (!order.includes(id)) order.push(id)
  settings.order = order
  settings.enabled = (data.settings?.enabled || []).filter(id => ids.includes(id))
  for (const provider of providers.value) {
    for (const field of provider.fields || []) {
      if (field.kind === 'credential') {
        secretConfigured[field.key] = Boolean(field.configured)
        secretInputs[field.key] = ''
        secretCleared[field.key] = false
      } else if (field.kind === 'setting') {
        fieldValues[field.key] = field.value || ''
      }
    }
  }
  profileRows.value = (data.thirdPartyProfiles || []).map(profile => ({
    ...profile,
    accessToken: '',
    refreshToken: '',
    apiKey: '',
    authMode: profile.authMode || 'bearer',
    divisor: profile.divisor ?? 1
  }))
  for (const key of Object.keys(profileGroups)) delete profileGroups[key]
  for (const provider of providers.value) {
    for (const field of provider.fields || []) {
      if (field.kind === 'profiles' && field.key !== 'thirdPartyProfiles') {
        profileGroups[field.key] = (data.profileGroups?.[field.key] || []).map(profile => ({
          ...profile,
          cookie: '',
          apiKey: ''
        }))
      }
    }
  }
  for (const [key, list] of Object.entries(data.profileGroups || {})) {
    if (!Array.isArray(profileGroups[key])) profileGroups[key] = (list || []).map(profile => ({ ...profile, cookie: '', apiKey: '' }))
  }
}

async function load() {
  if (!api?.readQuotaSettings) return
  loading.value = true
  error.value = ''
  try {
    applyData(await api.readQuotaSettings())
  } catch (failure) {
    error.value = failure?.message || '读取额度设置失败'
  } finally {
    loading.value = false
  }
}

function open() {
  resetState()
  if (!dialog.value?.open) dialog.value.showModal()
  load()
}

function close() {
  if (!saving.value) dialog.value?.close()
}

function onCancel(event) {
  if (saving.value) event.preventDefault()
}

function addProfile() {
  profileRows.value.push({
    name: '',
    enabled: true,
    adapter: 'sub2api',
    baseUrl: '',
    userId: '',
    authMode: 'bearer',
    endpointPath: '/user/balance',
    remainingPath: '',
    usedPath: '',
    totalPath: '',
    divisor: 1,
    currency: 'USD',
    accessToken: '',
    refreshToken: '',
    apiKey: '',
    hasAccessToken: false,
    hasRefreshToken: false,
    hasApiKey: false
  })
}

function removeProfile(index) {
  profileRows.value.splice(index, 1)
}

function groupSecretKeys(key) {
  return key === 'opencodeProfiles' ? ['cookie', 'apiKey'] : ['apiKey']
}

function addGroupProfile(key) {
  const row = { name: '', enabled: true }
  for (const secret of groupSecretKeys(key)) row[secret] = ''
  if (!Array.isArray(profileGroups[key])) profileGroups[key] = []
  profileGroups[key].push(row)
}

function removeGroupProfile(key, index) {
  profileGroups[key].splice(index, 1)
}

async function openThirdParty() {
  if (!settings.enabled.includes('thirdparty')) settings.enabled = [...settings.enabled, 'thirdparty']
  const next = new Set(expanded.value)
  next.add('thirdparty')
  expanded.value = next
  await nextTick()
  document.getElementById('quota-provider-thirdparty')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
}

async function save() {
  if (saving.value) return
  const names = profileRows.value.map(profile => String(profile.name || '').trim())
  if (names.some(name => !name)) {
    error.value = '请先填写第三方额度账户名称，或删除空白的账户。'
    return
  }
  if (new Set(names).size !== names.length) {
    error.value = '第三方额度账户名称不能重复。'
    return
  }
  for (const rows of Object.values(profileGroups)) {
    if (!Array.isArray(rows)) continue
    const groupNames = rows.map(row => String(row.name || '').trim())
    if (groupNames.some(name => !name)) {
      error.value = '请先填写账户名称，或删除空白的账户。'
      return
    }
    if (new Set(groupNames).size !== groupNames.length) {
      error.value = '同一供应商下的账户名称不能重复。'
      return
    }
  }
  saving.value = true
  error.value = ''
  try {
    const credentials = {}
    for (const provider of providers.value) {
      for (const field of provider.fields || []) {
        if (field.kind === 'credential') {
          const value = String(secretInputs[field.key] || '').trim()
          if (value) credentials[field.key] = value
          else if (secretCleared[field.key]) credentials[field.key] = null
        } else if (field.kind === 'setting') {
          credentials[field.key] = String(fieldValues[field.key] ?? '')
        }
      }
    }
    const payload = {
      limitsEnabled: Boolean(settings.limitsEnabled),
      refreshMs: Number(settings.refreshMs),
      enabled: [...settings.enabled],
      order: [...settings.order],
      extras: JSON.parse(JSON.stringify(settings.extras || {})),
      credentials,
      profiles: profileRows.value.map(profile => ({
        name: profile.name,
        enabled: Boolean(profile.enabled),
        adapter: profile.adapter,
        baseUrl: profile.baseUrl,
        userId: profile.userId,
        authMode: profile.authMode,
        endpointPath: profile.endpointPath,
        remainingPath: profile.remainingPath,
        usedPath: profile.usedPath,
        totalPath: profile.totalPath,
        divisor: profile.divisor,
        currency: profile.currency,
        ...(profile.accessToken ? { accessToken: profile.accessToken } : {}),
        ...(profile.refreshToken ? { refreshToken: profile.refreshToken } : {}),
        ...(profile.apiKey ? { apiKey: profile.apiKey } : {})
      })),
      profileGroups: Object.fromEntries(Object.entries(profileGroups).map(([key, rows]) => [
        key,
        (rows || []).map(row => ({
          name: row.name,
          enabled: Boolean(row.enabled),
          ...(row.cookie ? { cookie: row.cookie } : {}),
          ...(row.apiKey ? { apiKey: row.apiKey } : {})
        }))
      ]))
    }
    const result = await api.saveQuotaSettings(JSON.parse(JSON.stringify(payload)))
    applyData(result)
    emit('saved')
    dialog.value?.close()
  } catch (failure) {
    error.value = failure?.message || '保存额度设置失败'
  } finally {
    saving.value = false
  }
}

const emit = defineEmits(['saved'])
defineExpose({ open })
</script>

<template>
  <dialog ref="dialog" class="bm-modal bp-quota-dialog" aria-labelledby="quota-settings-title" @cancel="onCancel">
    <form @submit.prevent="save">
      <header class="bm-modal-header">
        <div>
          <h2 id="quota-settings-title">额度设置</h2>
          <p class="bp-quota-dialog-sub">本地配置 · {{ enabledCount }} 个 provider 已启用 · 凭证只保存在本机</p>
        </div>
        <button type="button" class="bm-modal-close" aria-label="关闭" @click="close">×</button>
      </header>

      <div class="bm-modal-body bp-quota-dialog-body">
        <p v-if="error" class="bp-error" role="alert">{{ error }}</p>
        <p v-if="loading" class="bp-quota-field-note">正在读取额度设置…</p>

        <template v-else>
          <section class="bp-quota-options">
            <div class="bp-quota-options-row">
              <label class="bp-quota-refresh-field">自动刷新
                <select v-model.number="settings.refreshMs" class="bm-form-control">
                  <option v-for="option in refreshOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
                  <option v-if="!refreshOptions.some(option => option.value === settings.refreshMs)" :value="settings.refreshMs">{{ Math.round(settings.refreshMs / 60000) }} 分钟</option>
                </select>
              </label>
              <label class="bp-quota-inline"><input v-model="settings.limitsEnabled" type="checkbox" /> 显示额度面板</label>
              <span class="bp-quota-options-actions">
                <button type="button" class="bm-btn bm-btn-ghost" @click="openThirdParty">+ 添加第三方额度</button>
              </span>
            </div>
            <div class="bp-quota-options-row is-sub">
              <span class="bp-quota-options-label">附加显示</span>
              <label class="bp-quota-inline"><input v-model="settings.extras.claudePrepaidBalanceEnabled" type="checkbox" /> Claude 预付余额</label>
              <label class="bp-quota-inline"><input v-model="settings.extras.opencodeLocalLimitsEnabled" type="checkbox" /> OpenCode 本地额度</label>
              <label class="bp-quota-inline"><input v-model="settings.extras.opencodeAmbientEnabled" type="checkbox" /> OpenCode 环境凭证</label>
            </div>
          </section>

          <section class="bp-quota-provider-list" aria-label="Provider 列表">
            <article v-for="(provider, index) in orderedProviders" :id="provider.id === 'thirdparty' ? 'quota-provider-thirdparty' : undefined" :key="provider.id" class="bp-quota-provider" :class="{ 'is-enabled': isEnabled(provider.id), 'is-expanded': isExpanded(provider.id) }">
              <header class="bp-quota-provider-head">
                <span class="bp-quota-order">
                  <button type="button" :disabled="index === 0" aria-label="上移" @click="moveProvider(provider.id, -1)">↑</button>
                  <button type="button" :disabled="index === orderedProviders.length - 1" aria-label="下移" @click="moveProvider(provider.id, 1)">↓</button>
                </span>
                <img class="bp-quota-provider-icon" :src="providerIcon(provider.id)" alt="" />
                <strong>{{ provider.label }}</strong>
                <label class="bp-quota-inline bp-quota-enable"><input type="checkbox" :checked="isEnabled(provider.id)" @change="toggleEnabled(provider.id)" /> 启用</label>
                <button type="button" class="bm-btn bm-btn-ghost bp-quota-configure" @click="toggleExpand(provider.id)">{{ isExpanded(provider.id) ? '收起' : '配置' }}</button>
              </header>

              <div v-if="isExpanded(provider.id)" class="bp-quota-provider-body">
                <template v-for="field in provider.fields" :key="field.key">
                  <p v-if="field.kind === 'managed'" class="bp-quota-field-note">该账户由本机登录状态自动读取，无需在这里填写。</p>
                  <section v-else-if="field.kind === 'profiles' && field.key !== 'thirdPartyProfiles'" class="bp-quota-profiles">
                    <header class="bp-quota-profiles-head">
                      <strong>账户</strong>
                      <button type="button" class="bm-btn bm-btn-ghost" @click="addGroupProfile(field.key)">+ 添加账户</button>
                    </header>
                    <p v-if="!profileGroups[field.key]?.length" class="bp-quota-field-note">还没有账户。也可以留空，让它读取本机已有的登录状态。</p>
                    <article v-for="(row, index) in profileGroups[field.key]" :key="index" class="bp-quota-profile">
                      <header class="bp-quota-profile-head">
                        <input v-model="row.name" class="bm-form-control" placeholder="账户名称" />
                        <label class="bp-quota-inline"><input v-model="row.enabled" type="checkbox" /> 启用</label>
                        <button type="button" class="bm-btn bm-btn-ghost" @click="removeGroupProfile(field.key, index)">删除</button>
                      </header>
                      <div class="bp-quota-profile-grid">
                        <label v-if="field.key === 'opencodeProfiles'" class="bp-quota-field"><span>Cookie</span><input v-model="row.cookie" type="password" class="bm-form-control" :placeholder="row.hasCookie ? '已配置，留空保持不变' : '未配置'" autocomplete="off" /></label>
                        <label class="bp-quota-field"><span>API Key</span><input v-model="row.apiKey" type="password" class="bm-form-control" :placeholder="row.hasApiKey ? '已配置，留空保持不变' : '未配置'" autocomplete="off" /></label>
                      </div>
                    </article>
                  </section>
                  <label v-else-if="field.kind === 'credential'" class="bp-quota-field">
                    <span>{{ fieldLabel(field.key) }}</span>
                    <span class="bp-quota-secret">
                      <input v-model="secretInputs[field.key]" type="password" class="bm-form-control" :placeholder="secretConfigured[field.key] ? '已配置，留空保持不变' : '未配置'" autocomplete="off" @input="secretCleared[field.key] = false" />
                      <button v-if="secretConfigured[field.key] && !secretCleared[field.key]" type="button" class="bm-btn bm-btn-ghost" @click="clearSecret(field.key)">清除</button>
                      <button v-else-if="secretCleared[field.key]" type="button" class="bm-btn bm-btn-ghost" @click="undoClearSecret(field.key)">撤销</button>
                    </span>
                  </label>
                  <label v-else-if="field.kind === 'setting'" class="bp-quota-field">
                    <span>{{ fieldLabel(field.key) }}</span>
                    <input v-model="fieldValues[field.key]" class="bm-form-control" autocomplete="off" />
                  </label>
                </template>

                <template v-if="!provider.fields.length">
                  <p class="bp-quota-field-note">无需填写凭证，会自动读取本机登录状态。</p>
                </template>

                <section v-if="provider.id === 'thirdparty'" class="bp-quota-profiles" aria-label="第三方额度账户">
                  <header class="bp-quota-profiles-head">
                    <strong>第三方额度账户</strong>
                    <button type="button" class="bm-btn bm-btn-ghost" @click="addProfile">+ 添加账户</button>
                  </header>
                  <p v-if="!profileRows.length" class="bp-quota-field-note">还没有第三方额度账户。可以添加 Sub2API、NewAPI 或自定义余额接口。</p>
                  <p v-else class="bp-quota-field-note">Sub2API 的 refresh token 是一次性的，刷新后会自动更新并保存在本机。</p>
                  <article v-for="(profile, index) in profileRows" :key="index" class="bp-quota-profile">
                    <header class="bp-quota-profile-head">
                      <img class="bp-quota-provider-icon" :src="thirdPartyIcon(profile.adapter)" alt="" />
                      <input v-model="profile.name" class="bm-form-control" placeholder="账户名称，例如 Fast AI" />
                      <label class="bp-quota-inline"><input v-model="profile.enabled" type="checkbox" /> 启用</label>
                      <button type="button" class="bm-btn bm-btn-ghost" @click="removeProfile(index)">删除</button>
                    </header>
                    <div class="bp-quota-profile-grid">
                      <label class="bp-quota-field"><span>适配器</span>
                        <select v-model="profile.adapter" class="bm-form-control">
                          <option v-for="option in adapterOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
                        </select>
                      </label>
                      <label class="bp-quota-field"><span>Base URL</span><input v-model="profile.baseUrl" class="bm-form-control" placeholder="https://example.com" /></label>

                      <template v-if="profile.adapter === 'sub2api'">
                        <label class="bp-quota-field">
                          <span>Access Token</span>
                          <input v-model="profile.accessToken" type="password" class="bm-form-control" :placeholder="profile.hasAccessToken ? '已配置，留空保持不变' : '未配置'" autocomplete="off" />
                          <small class="bp-quota-field-hint">登录 Sub2API 控制台后按 F12 打开开发者工具 → Application（应用）→ Local Storage → 选中站点 → 复制 <code>auth_token</code> 的值粘贴到这里。</small>
                        </label>
                        <label class="bp-quota-field">
                          <span>Refresh Token（可选）</span>
                          <input v-model="profile.refreshToken" type="password" class="bm-form-control" :placeholder="profile.hasRefreshToken ? '已配置，留空保持不变' : '可选'" autocomplete="off" />
                          <small class="bp-quota-field-hint">在同一处 Local Storage 复制 <code>refresh_token</code> 的值。它是短期访问令牌续期用的；只填 Access Token 时过期后需重新获取。</small>
                        </label>
                      </template>
                      <template v-else-if="profile.adapter === 'newapi-account'">
                        <label class="bp-quota-field"><span>Access Token</span><input v-model="profile.accessToken" type="password" class="bm-form-control" :placeholder="profile.hasAccessToken ? '已配置，留空保持不变' : '未配置'" autocomplete="off" /></label>
                        <label class="bp-quota-field"><span>User ID</span><input v-model="profile.userId" class="bm-form-control" placeholder="可选" /></label>
                      </template>
                      <template v-else-if="profile.adapter === 'newapi-token'">
                        <label class="bp-quota-field"><span>API Key</span><input v-model="profile.apiKey" type="password" class="bm-form-control" :placeholder="profile.hasApiKey ? '已配置，留空保持不变' : '未配置'" autocomplete="off" /></label>
                      </template>
                      <template v-else-if="profile.adapter === 'custom'">
                        <label class="bp-quota-field"><span>认证方式</span>
                          <select v-model="profile.authMode" class="bm-form-control">
                            <option value="bearer">Bearer</option>
                            <option value="x-api-key">X-API-Key</option>
                          </select>
                        </label>
                        <label class="bp-quota-field"><span>API Key</span><input v-model="profile.apiKey" type="password" class="bm-form-control" :placeholder="profile.hasApiKey ? '已配置，留空保持不变' : '未配置'" autocomplete="off" /></label>
                        <label class="bp-quota-field"><span>余额接口路径</span><input v-model="profile.endpointPath" class="bm-form-control" placeholder="/user/balance" /></label>
                        <label class="bp-quota-field"><span>余额字段路径</span><input v-model="profile.remainingPath" class="bm-form-control" placeholder="data.balance" /></label>
                        <label class="bp-quota-field"><span>已用字段路径（可选）</span><input v-model="profile.usedPath" class="bm-form-control" placeholder="data.used" /></label>
                        <label class="bp-quota-field"><span>总额字段路径（可选）</span><input v-model="profile.totalPath" class="bm-form-control" placeholder="data.total" /></label>
                        <label class="bp-quota-field"><span>除数</span><input v-model.number="profile.divisor" type="number" min="0.000001" step="any" class="bm-form-control" /></label>
                        <label class="bp-quota-field"><span>货币</span><input v-model="profile.currency" class="bm-form-control" placeholder="USD" /></label>
                      </template>
                    </div>
                  </article>
                </section>
              </div>
            </article>
          </section>
        </template>
      </div>

      <footer class="bm-modal-footer">
        <button type="button" class="bm-btn bm-btn-ghost" :disabled="saving" @click="close">取消</button>
        <button class="bm-btn bm-btn-primary" :disabled="saving || loading">{{ saving ? '保存中…' : '保存额度设置' }}</button>
      </footer>
    </form>
  </dialog>
</template>

<style scoped>
.bp-quota-dialog { width: min(640px, 94vw); max-width: min(640px, 94vw); max-height: 86vh; margin: auto; padding: 0; overflow: hidden; border: 1px solid color-mix(in srgb, var(--bm-text-primary) 8%, transparent); border-radius: 16px; background: var(--bm-bg-card); color: var(--bm-text-primary); box-shadow: 0 24px 64px rgb(0 0 0 / .2), 0 4px 14px rgb(0 0 0 / .06); }
.bp-quota-dialog::before { display: none; }
.bp-quota-dialog::backdrop { background: rgb(15 15 15 / .34); backdrop-filter: blur(3px); -webkit-backdrop-filter: blur(3px); }
.bp-quota-dialog[open] { position: fixed; inset: 0; display: flex; flex-direction: column; height: fit-content; }
.bp-quota-dialog form { display: flex; flex: 1; flex-direction: column; min-height: 0; }
.bp-quota-dialog .bm-modal-header { align-items: flex-start; padding: 16px 20px 12px; border-bottom: 0; }
.bp-quota-dialog .bm-modal-header h2 { margin: 0; color: var(--bm-text-primary); font-family: var(--bm-font-ui); font-size: 17px; font-weight: 650; letter-spacing: -.015em; }
.bp-quota-dialog-sub { margin-top: 4px; color: var(--bm-text-muted); font: 400 10.5px/1.4 var(--bm-font-ui); }
.bp-quota-dialog .bm-modal-close { width: 26px; height: 26px; border-radius: 7px; font-size: 17px; }
.bp-quota-dialog-body { flex: 1; min-height: 0; overflow-y: auto; padding: 0 20px 12px; scrollbar-width: thin; }
.bp-quota-options { display: flex; flex-direction: column; gap: 4px; margin-bottom: 8px; padding: 8px 12px; border: 1px solid var(--bm-border-subtle); border-radius: 10px; background: color-mix(in srgb, var(--bm-bg-hover) 34%, var(--bm-bg-card)); }
.bp-quota-options-row { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 12px; }
.bp-quota-options-row.is-sub { gap: 4px 12px; padding-top: 4px; border-top: 1px solid color-mix(in srgb, var(--bm-border-subtle) 70%, transparent); }
.bp-quota-options-label { color: var(--bm-text-muted); font: 500 9.5px/1.2 var(--bm-font-ui); letter-spacing: .04em; white-space: nowrap; }
.bp-quota-refresh-field { display: inline-flex; align-items: center; gap: 4px; margin: 0; color: var(--bm-text-secondary); font-size: 10.5px; line-height: 1.2; white-space: nowrap; }
.bp-quota-refresh-field select { width: 78px; height: 24px; min-height: 0; padding: 0 4px; border: 1px solid var(--bm-border-subtle); border-radius: 6px; background: var(--bm-bg-card); color: var(--bm-text-primary); font-size: 10.5px; box-shadow: none; }
.bp-quota-inline { display: inline-flex; align-items: center; gap: 4px; margin: 0; color: var(--bm-text-secondary); font-size: 10.5px; line-height: 1.2; white-space: nowrap; cursor: pointer; }
.bp-quota-inline input[type="checkbox"] { width: 12px; height: 12px; margin: 0; flex: none; accent-color: var(--bm-text-primary); }
.bp-quota-options-actions { display: inline-flex; align-items: center; margin-left: auto; }
.bp-quota-options-actions .bm-btn { min-height: 22px; height: 22px; padding: 0 8px; border: 1px solid var(--bm-border-subtle); border-radius: 999px; background: var(--bm-bg-card); color: var(--bm-text-secondary); font-size: 10px; }
.bp-quota-options-actions .bm-btn:hover { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.bp-quota-provider-list { display: grid; border: 1px solid var(--bm-border-subtle); border-radius: 10px; background: var(--bm-bg-card); overflow: hidden; }
.bp-quota-provider { border: 0; border-radius: 0; background: transparent; }
.bp-quota-provider + .bp-quota-provider { border-top: 1px solid var(--bm-border-subtle); }
.bp-quota-provider:hover { background: color-mix(in srgb, var(--bm-bg-hover) 55%, transparent); }
.bp-quota-provider.is-expanded { background: color-mix(in srgb, var(--bm-bg-hover) 36%, var(--bm-bg-card)); }
.bp-quota-provider-head { display: flex; align-items: center; gap: 4px; min-height: 28px; padding: 4px 8px; }
.bp-quota-order { display: inline-flex; gap: 0; flex: none; width: 30px; opacity: 0; transition: opacity 120ms ease; }
.bp-quota-provider:hover .bp-quota-order, .bp-quota-provider:focus-within .bp-quota-order { opacity: 1; }
.bp-quota-order button { width: 15px; height: 16px; padding: 0; border: 0; border-radius: 4px; background: transparent; color: var(--bm-text-muted); font-size: 9px; line-height: 1; }
.bp-quota-order button:hover:not(:disabled) { background: var(--bm-bg-active); color: var(--bm-text-primary); }
.bp-quota-order button:disabled { opacity: .25; }
.bp-quota-provider-icon { width: 13px; height: 13px; flex: none; object-fit: contain; }
.bp-quota-provider-head > strong { min-width: 0; overflow: hidden; color: var(--bm-text-primary); font-size: 11.5px; font-weight: 550; text-overflow: ellipsis; white-space: nowrap; }
.bp-quota-provider:not(.is-enabled) .bp-quota-provider-head > strong,
.bp-quota-provider:not(.is-enabled) .bp-quota-provider-icon { opacity: .48; }
.bp-quota-enable { margin-left: auto; gap: 4px; color: var(--bm-text-muted); font-size: 9.5px; }
.bp-quota-enable input[type="checkbox"] { appearance: none; -webkit-appearance: none; position: relative; width: 24px; height: 14px; border: 0; border-radius: 999px; background: var(--bm-border-default); transition: background 140ms ease; cursor: pointer; }
.bp-quota-enable input[type="checkbox"]::after { content: ''; position: absolute; top: 2px; left: 2px; width: 10px; height: 10px; border-radius: 50%; background: var(--bm-bg-card); box-shadow: 0 1px 2px rgb(0 0 0 / .2); transition: transform 140ms ease; }
.bp-quota-enable input[type="checkbox"]:checked { background: var(--bm-primary); }
.bp-quota-enable input[type="checkbox"]:checked::after { transform: translateX(10px); }
.bp-quota-enable input[type="checkbox"]:focus-visible { outline: 2px solid color-mix(in srgb, var(--bm-accent-blue) 55%, transparent); outline-offset: 2px; }
.bp-quota-configure { min-height: 20px; padding: 4px 8px; border: 0; border-radius: 5px; background: transparent; color: var(--bm-text-muted); font-size: 9.5px; }
.bp-quota-configure:hover { background: var(--bm-bg-active); color: var(--bm-text-primary); }
.bp-quota-provider-body { display: grid; gap: 8px; padding: 8px 12px 12px; border-top: 1px solid var(--bm-border-subtle); }
.bp-quota-field { display: grid; gap: 4px; margin: 0; color: var(--bm-text-muted); font-size: 10px; }
.bp-quota-field input, .bp-quota-field select { height: 27px; min-height: 0; padding: 0 8px; border: 1px solid var(--bm-border-subtle); border-radius: 7px; background: var(--bm-bg-card); color: var(--bm-text-primary); font-size: 11px; box-shadow: none; }
.bp-quota-secret { display: flex; align-items: center; gap: 4px; }
.bp-quota-secret .bm-form-control { flex: 1; min-width: 0; }
.bp-quota-secret .bm-btn { min-height: 27px; padding: 0 8px; font-size: 10px; }
.bp-quota-field-note { margin: 0; color: var(--bm-text-muted); font-size: 10px; line-height: 1.5; }
.bp-quota-field-hint { color: var(--bm-text-muted); font: 400 9.5px/1.45 var(--bm-font-ui); }
.bp-quota-field-hint code { padding: 0 4px; border-radius: 3px; background: color-mix(in srgb, var(--bm-text-primary) 6%, transparent); font-family: var(--bm-font-mono); font-size: 9px; }
.bp-quota-profiles { margin-top: 4px; padding-top: 8px; border-top: 1px dashed var(--bm-border-subtle); }
.bp-quota-profiles-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 4px; }
.bp-quota-profiles-head strong { color: var(--bm-text-secondary); font-size: 10px; font-weight: 600; }
.bp-quota-profiles-head .bm-btn { min-height: 22px; padding: 0 8px; font-size: 10px; }
.bp-quota-profile { margin-top: 4px; padding: 8px; border: 1px solid var(--bm-border-subtle); border-radius: 8px; background: var(--bm-bg-card); }
.bp-quota-profile-head { display: flex; align-items: center; gap: 8px; }
.bp-quota-profile-head .bm-form-control { flex: 1; min-width: 0; height: 27px; min-height: 0; font-size: 11px; }
.bp-quota-profile-head .bm-btn { min-height: 24px; padding: 0 8px; font-size: 10px; }
.bp-quota-profile-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 4px; margin-top: 8px; }
.bp-quota-dialog .bm-modal-footer { gap: 8px; padding: 8px 20px 12px; border-top: 1px solid var(--bm-border-subtle); }
.bp-quota-dialog .bm-modal-footer .bm-btn { min-height: 32px; height: 32px; padding: 0 16px; border-radius: 999px; font: 500 12px var(--bm-font-ui); }
.bp-quota-dialog .bm-modal-footer .bm-btn-ghost { border: 0; background: transparent; color: var(--bm-text-secondary); }
.bp-quota-dialog .bm-modal-footer .bm-btn-ghost:hover:not(:disabled) { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.bp-quota-dialog .bm-modal-footer .bm-btn-primary { border: 0; background: var(--bm-primary); color: #fff; box-shadow: none; }
.bp-quota-dialog .bm-modal-footer .bm-btn-primary:hover:not(:disabled) { background: var(--bm-primary-hover); }
@media (max-width: 640px) { .bp-quota-profile-grid { grid-template-columns: 1fr; } .bp-quota-options-actions { margin-left: 0; } }
</style>
