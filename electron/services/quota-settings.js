const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const VENDOR_ROOT = path.join(__dirname, '..', 'vendor', 'token-monitor', 'src')
const DEFAULT_REFRESH_MS = 5 * 60 * 1000
const MIN_REFRESH_MS = 60 * 1000
const MAX_REFRESH_MS = 30 * 60 * 1000
const SETTINGS_VERSION = 1

function loadVendor() {
  try {
    const providers = require(path.join(VENDOR_ROOT, 'shared', 'limits', 'providers'))
    const accounts = require(path.join(VENDOR_ROOT, 'shared', 'limits', 'accounts'))
    const thirdparty = require(path.join(VENDOR_ROOT, 'shared', 'providers', 'thirdparty', 'limits'))
    return {
      providerIds: providers.LIMIT_PROVIDER_IDS,
      labels: providers.LIMIT_PROVIDER_LABELS,
      accounts: accounts.LIMIT_PROVIDER_ACCOUNTS,
      normalizeThirdPartyProfile: thirdparty.normalizeThirdPartyProfile
    }
  } catch {
    return null
  }
}

const vendor = loadVendor()

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

function writePrivateJson(file, value) {
  const temporary = `${file}.${process.pid}.tmp`
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
  fs.renameSync(temporary, file)
  try { fs.chmodSync(file, 0o600) } catch { /* 权限尽力而为 */ }
}

function normalizeRefreshMs(value) {
  const number = Number(value)
  if (!Number.isFinite(number)) return DEFAULT_REFRESH_MS
  return Math.max(MIN_REFRESH_MS, Math.min(MAX_REFRESH_MS, Math.round(number)))
}

function providerIds() {
  return vendor?.providerIds || []
}

function defaultSettings() {
  const ids = providerIds()
  return {
    version: SETTINGS_VERSION,
    limitsEnabled: true,
    refreshMs: DEFAULT_REFRESH_MS,
    enabled: ids.slice(),
    order: ids.slice(),
    extras: {
      claudePrepaidBalanceEnabled: true,
      opencodeLocalLimitsEnabled: false,
      opencodeAmbientEnabled: true
    }
  }
}

function uniqueProviders(list) {
  const known = new Set(providerIds())
  const out = []
  for (const id of list || []) {
    const value = String(id || '').trim()
    if (!value || !known.has(value) || out.includes(value)) continue
    out.push(value)
  }
  return out
}

function normalizeSettings(input) {
  const defaults = defaultSettings()
  const hasEnabled = Array.isArray(input?.enabled)
  const hasOrder = Array.isArray(input?.order)
  const enabled = uniqueProviders(hasEnabled ? input.enabled : [])
  const order = uniqueProviders(hasOrder ? input.order : [])
  return {
    version: SETTINGS_VERSION,
    limitsEnabled: input?.limitsEnabled !== false,
    refreshMs: normalizeRefreshMs(input?.refreshMs),
    enabled: hasEnabled ? enabled : defaults.enabled,
    order: hasOrder ? order : (hasEnabled ? enabled : defaults.order),
    extras: {
      claudePrepaidBalanceEnabled: input?.extras?.claudePrepaidBalanceEnabled !== false,
      opencodeLocalLimitsEnabled: input?.extras?.opencodeLocalLimitsEnabled === true,
      opencodeAmbientEnabled: input?.extras?.opencodeAmbientEnabled !== false
    }
  }
}

function accountFields() {
  return (vendor?.accounts || []).flatMap(entry => entry.fields.map(field => ({ ...field, provider: entry.id })))
}

function profileGroupKeys() {
  return accountFields()
    .filter(field => field.kind === 'profiles' && field.key !== 'thirdPartyProfiles')
    .map(field => field.key)
}

function profileGroupSecretKeys(key) {
  return key === 'opencodeProfiles' ? ['cookie', 'apiKey'] : ['apiKey']
}

function editableCredentialKeys() {
  return new Set(accountFields()
    .filter(field => field.kind === 'credential' || field.kind === 'setting')
    .map(field => field.key))
}

function hasValue(value) {
  if (typeof value === 'string') return value.trim().length > 0
  if (Array.isArray(value)) return value.length > 0
  return Boolean(value) && typeof value === 'object' && Object.keys(value).length > 0
}

function cleanSecret(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function redactProfiles(profiles) {
  if (!profiles || typeof profiles !== 'object') return []
  return Object.entries(profiles).map(([name, profile]) => ({
    name,
    enabled: profile?.enabled !== false,
    adapter: String(profile?.adapter || ''),
    baseUrl: String(profile?.baseUrl || ''),
    userId: String(profile?.userId || ''),
    authMode: String(profile?.authMode || ''),
    endpointPath: String(profile?.endpointPath || ''),
    remainingPath: String(profile?.remainingPath || ''),
    usedPath: String(profile?.usedPath || ''),
    totalPath: String(profile?.totalPath || ''),
    divisor: profile?.divisor ?? '',
    currency: String(profile?.currency || ''),
    hasAccessToken: Boolean(cleanSecret(profile?.accessToken)),
    hasRefreshToken: Boolean(cleanSecret(profile?.refreshToken)),
    hasApiKey: Boolean(cleanSecret(profile?.apiKey))
  }))
}

function redactNamedProfiles(profiles, secretKeys) {
  if (!isObject(profiles)) return []
  return Object.entries(profiles).map(([name, profile]) => {
    const row = { name, enabled: profile?.enabled !== false }
    for (const key of secretKeys) {
      row[`has${key.charAt(0).toUpperCase()}${key.slice(1)}`] = Boolean(cleanSecret(profile?.[key]))
    }
    if (profile?.useAmbientKey) row.useAmbientKey = true
    return row
  })
}

function catalog(credentials) {
  return (vendor?.accounts || []).map(entry => ({
    id: entry.id,
    label: vendor.labels[entry.id] || entry.id,
    fields: entry.fields.map(field => ({
      key: field.key,
      kind: field.kind,
      secret: field.kind === 'credential',
      configured: hasValue(credentials?.[field.key]),
      value: field.kind === 'setting' ? String(credentials?.[field.key] ?? '') : '',
      managed: field.kind === 'managed'
    }))
  }))
}

class QuotaSettingsStore {
  constructor(options = {}) {
    this.dataDir = options.dataDir || path.join(os.tmpdir(), 'bongproject-quota')
    this.settingsPath = path.join(this.dataDir, 'quota-settings.json')
    this.credentialsPath = path.join(this.dataDir, 'quota-credentials.json')
  }

  readSettings() {
    const value = readJson(this.settingsPath)
    return value ? normalizeSettings(value) : null
  }

  readCredentials() {
    const value = readJson(this.credentialsPath)
    return value?.credentials && typeof value.credentials === 'object' ? value.credentials : {}
  }

  read() {
    return {
      settings: this.readSettings() || defaultSettings(),
      credentials: this.readCredentials(),
      source: 'bongproject'
    }
  }

  currentThirdPartyTokens(name) {
    const profile = this.readCredentials().thirdPartyProfiles?.[cleanSecret(name)]
    const accessToken = cleanSecret(profile?.accessToken)
    return accessToken
      ? { accessToken, refreshToken: cleanSecret(profile?.refreshToken) }
      : null
  }

  // 额度请求遇到 401 时，vendor 会拿 refreshToken 换新凭证；Sub2API 的 refreshToken
  // 是一次性的，换到的凭证必须在下一轮读取前落盘，否则这次的刷新就白费了。
  saveThirdPartyTokens(renewal = {}) {
    const name = cleanSecret(renewal.accountName)
    const accessToken = cleanSecret(renewal.next?.accessToken)
    const refreshToken = cleanSecret(renewal.next?.refreshToken)
    if (!name || !accessToken) return false
    try {
      const credentials = this.readCredentials()
      const profile = credentials?.thirdPartyProfiles?.[name]
      if (!isObject(profile)) return false
      profile.accessToken = accessToken
      if (refreshToken) profile.refreshToken = refreshToken
      this.writeCredentials(credentials)
      return true
    } catch {
      return false
    }
  }

  getForRenderer() {
    const config = this.read()
    return {
      settings: config.settings,
      source: config.source,
      providers: catalog(config.credentials),
      thirdPartyProfiles: redactProfiles(config.credentials.thirdPartyProfiles),
      profileGroups: Object.fromEntries(profileGroupKeys().map(key => [
        key,
        redactNamedProfiles(config.credentials[key], profileGroupSecretKeys(key))
      ]))
    }
  }

  save(input = {}) {
    const currentSettings = this.readSettings() || defaultSettings()
    const settings = normalizeSettings({
      limitsEnabled: input.limitsEnabled ?? currentSettings.limitsEnabled,
      refreshMs: input.refreshMs ?? currentSettings.refreshMs,
      enabled: input.enabled ?? currentSettings.enabled,
      order: input.order ?? currentSettings.order,
      extras: input.extras ?? currentSettings.extras
    })
    const credentials = { ...this.readCredentials() }
    const allowed = editableCredentialKeys()
    for (const [key, value] of Object.entries(input.credentials || {})) {
      if (!allowed.has(key)) continue
      if (value === null || value === '') delete credentials[key]
      else credentials[key] = String(value)
    }
    if (Array.isArray(input.profiles)) {
      credentials.thirdPartyProfiles = this.mergeProfiles(credentials.thirdPartyProfiles, input.profiles)
    }
    if (isObject(input.profileGroups)) {
      for (const key of profileGroupKeys()) {
        if (Array.isArray(input.profileGroups[key])) {
          credentials[key] = this.mergeNamedProfiles(credentials[key], input.profileGroups[key], profileGroupSecretKeys(key))
        }
      }
    }
    this.write(settings, credentials)
    return this.getForRenderer()
  }

  mergeNamedProfiles(existing, incoming, secretKeys = ['cookie', 'apiKey']) {
    const previous = isObject(existing) ? existing : {}
    const out = Object.create(null)
    for (const profile of incoming) {
      const name = String(profile?.name || '').trim()
      if (!name) continue
      const before = isObject(previous[name]) ? previous[name] : {}
      const merged = { ...before, enabled: profile.enabled !== false }
      for (const key of secretKeys) {
        const value = cleanSecret(profile[key])
        if (value) merged[key] = value
      }
      out[name] = merged
    }
    return out
  }

  mergeProfiles(existing, incoming) {
    const previous = existing && typeof existing === 'object' ? existing : {}
    const out = {}
    for (const profile of incoming) {
      const name = String(profile?.name || '').trim()
      if (!name) continue
      const before = previous[name] && typeof previous[name] === 'object' ? previous[name] : {}
      const merged = {
        ...before,
        adapter: String(profile.adapter || before.adapter || '').trim(),
        baseUrl: String(profile.baseUrl || before.baseUrl || '').trim(),
        enabled: profile.enabled !== false,
        ...(profile.userId !== undefined ? { userId: String(profile.userId || '').trim() } : {}),
        ...(profile.authMode !== undefined ? { authMode: String(profile.authMode || '').trim() } : {}),
        ...(profile.endpointPath !== undefined ? { endpointPath: String(profile.endpointPath || '').trim() } : {}),
        ...(profile.remainingPath !== undefined ? { remainingPath: String(profile.remainingPath || '').trim() } : {}),
        ...(profile.usedPath !== undefined ? { usedPath: String(profile.usedPath || '').trim() } : {}),
        ...(profile.totalPath !== undefined ? { totalPath: String(profile.totalPath || '').trim() } : {}),
        ...(profile.divisor !== undefined ? { divisor: profile.divisor === '' ? 1 : profile.divisor } : {}),
        ...(profile.currency !== undefined ? { currency: String(profile.currency || '').trim() } : {})
      }
      for (const secret of ['accessToken', 'refreshToken', 'apiKey']) {
        const value = cleanSecret(profile[secret])
        if (value) merged[secret] = value
      }
      if (!merged.accessToken && before.accessToken) merged.accessToken = before.accessToken
      if (!merged.refreshToken && before.refreshToken) merged.refreshToken = before.refreshToken
      if (!merged.apiKey && before.apiKey) merged.apiKey = before.apiKey
      const normalized = vendor?.normalizeThirdPartyProfile?.(merged)
      if (!normalized) throw new Error(`第三方额度「${name}」的配置不完整`)
      out[name] = { ...merged, ...normalized }
    }
    return out
  }

  writeCredentials(credentials) {
    writePrivateJson(this.credentialsPath, { version: 1, credentials })
  }

  write(settings, credentials) {
    writePrivateJson(this.settingsPath, settings)
    this.writeCredentials(credentials)
  }
}

module.exports = {
  QuotaSettingsStore,
  defaultSettings
}
