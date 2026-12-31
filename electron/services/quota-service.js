const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { QuotaSettingsStore } = require('./quota-settings')
const { attachQuotaHistory } = require('./quota-history')

const HOME = os.homedir()
const FETCH_TIMEOUT_MS = 12000
const PROVIDER_TIMEOUT_MS = 20000
const DEFAULT_REFRESH_MS = 5 * 60 * 1000
const MIN_REFRESH_MS = 60 * 1000
const MAX_REFRESH_MS = 30 * 60 * 1000

const VENDOR_ROOT = path.join(__dirname, '..', 'vendor', 'token-monitor', 'src')

const KIMI_USAGES_URL = 'https://api.kimi.com/coding/v1/usages'
const CODEX_USAGE_URL = 'https://chatgpt.com/backend-api/wham/usage'
const DEEPSEEK_BALANCE_URL = 'https://api.deepseek.com/user/balance'
const KIMI_CODE_CREDENTIALS = path.join(HOME, '.kimi-code', 'credentials', 'kimi-code.json')
const KIMI_CODE_CONFIG = path.join(HOME, '.kimi-code', 'config.toml')

const DETAIL_USED_KEYS = ['used', 'usedValue', 'used_value', 'usedAmount', 'used_amount', 'currentValue', 'current_value', 'consumed', 'consumedValue', 'consumed_value']
const DETAIL_LIMIT_KEYS = ['limit', 'limitValue', 'limit_value', 'total', 'totalValue', 'total_value', 'quota', 'quotaValue', 'quota_value', 'max', 'maxValue', 'max_value']
const DETAIL_REMAINING_KEYS = ['remaining', 'remainingValue', 'remaining_value']
const DETAIL_PERCENT_KEYS = ['percent', 'percentage', 'usedPercent', 'used_percent', 'usagePercentage', 'usage_percentage']
const DETAIL_RESET_KEYS = ['resetTime', 'reset_time', 'resetAt', 'reset_at']
const WINDOW_DURATION_KEYS = ['duration', 'windowDuration', 'window_duration', 'size', 'value', 'length']
const WINDOW_UNIT_KEYS = ['timeUnit', 'time_unit', 'unit', 'windowUnit', 'window_unit']
const LIMIT_ARRAY_KEYS = ['limits', 'limitInfos', 'limit_infos', 'rateLimits', 'rate_limits', 'windows']
const ENTRY_DETAIL_KEYS = ['detail', 'usage', 'quota']
const ENTRY_WINDOW_KEYS = ['window', 'period', 'rateLimit', 'rate_limit', 'timeWindow', 'time_window']

const WINDOW_LABELS = { session: 'Session', weekly: 'Weekly', daily: 'Daily', billing: 'Balance' }
const ADAPTER_LABELS = { sub2api: 'Sub2API', 'newapi-account': 'NewAPI', 'newapi-token': 'NewAPI', custom: 'Custom' }

let vendorCache
let balanceHistoryCache

function loadVendor() {
  if (vendorCache !== undefined) return vendorCache
  try {
    const providers = require(path.join(VENDOR_ROOT, 'shared', 'limits', 'providers'))
    const registry = require(path.join(VENDOR_ROOT, 'shared', 'limits', 'registry'))
    const accountSettings = require(path.join(VENDOR_ROOT, 'electron', 'limits', 'accountSettings'))
    const providerHelpers = require(path.join(VENDOR_ROOT, 'shared', 'limits', 'providerHelpers'))
    vendorCache = {
      providerIds: providers.LIMIT_PROVIDER_IDS,
      labels: providers.LIMIT_PROVIDER_LABELS,
      fetchers: registry.LIMIT_PROVIDER_FETCHERS,
      accountConfig: accountSettings.limitsAccountConfig,
      statusFromError: providerHelpers.providerStatusFromError
    }
  } catch {
    vendorCache = null
  }
  return vendorCache
}

function recordBalanceSpend(input) {
  if (balanceHistoryCache === undefined) {
    try {
      balanceHistoryCache = require(path.join(VENDOR_ROOT, 'shared', 'providers', 'deepseek', 'balanceHistory'))
    } catch {
      balanceHistoryCache = null
    }
  }
  return balanceHistoryCache ? balanceHistoryCache.recordConsumption(input) : null
}

function attachThirdPartySpend(row, dataDir) {
  if (row?.provider !== 'thirdparty' || row.status !== 'ok' || !row.balance) return row
  if (row.balance.todaySpend !== null && row.balance.todaySpend !== undefined) return row
  const amount = numberOrNull(row.balance.amount)
  const currency = String(row.balance.currency || '').trim().toUpperCase()
  const accountKey = String(row.accountKey || '').trim()
  if (amount === null || !currency || !accountKey || !dataDir) return row
  try {
    const spend = recordBalanceSpend({
      accountKey,
      currency,
      paid: amount,
      now: Date.now(),
      storePath: path.join(dataDir, 'quota-thirdparty-balance.json')
    })
    if (!spend) return row
    return {
      ...row,
      balance: {
        ...row.balance,
        todaySpend: spend.todaySpend,
        weekSpend: row.balance.weekSpend ?? spend.weekSpend,
        monthSpend: row.balance.monthSpend ?? spend.monthSpend,
        allTimeSpend: row.balance.allTimeSpend ?? spend.allTimeSpend,
        trackingSince: row.balance.trackingSince || spend.trackingSince
      }
    }
  } catch {
    return row
  }
}

function localDayKey(date) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function spendWindow(dailySpend, now, days) {
  const map = dailySpend && typeof dailySpend === 'object' ? dailySpend : {}
  let total = 0
  const series = []
  const base = new Date(now)
  base.setHours(0, 0, 0, 0)
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const date = new Date(base)
    date.setDate(date.getDate() - offset)
    const key = localDayKey(date)
    const amount = Math.max(0, Number(map[key]) || 0)
    total += amount
    series.push({ date: key, amount: Math.round(amount * 100) / 100 })
  }
  return { total: Math.round(total * 100) / 100, series }
}

function attachSpendHistory(row, dataDir) {
  if (!row?.balance || !row.accountKey || !dataDir) return row
  const file = row.provider === 'deepseek'
    ? 'quota-deepseek-balance.json'
    : row.provider === 'thirdparty' ? 'quota-thirdparty-balance.json' : ''
  if (!file) return row
  const store = readJson(path.join(dataDir, file))
  const entry = store && typeof store === 'object' ? store[row.accountKey] : null
  if (!entry || typeof entry !== 'object' || !entry.dailySpend) return row
  const now = Date.now()
  const today = spendWindow(entry.dailySpend, now, 1)
  const week = spendWindow(entry.dailySpend, now, 7)
  const month = spendWindow(entry.dailySpend, now, 30)
  return {
    ...row,
    balance: {
      ...row.balance,
      todaySpend: today.total,
      weekSpend: week.total,
      last7Spend: week.total,
      last30Spend: month.total,
      trackingSince: row.balance.trackingSince || new Date(Number(entry.trackingSince) || now).toISOString(),
      dailySpend: month.series,
      spendSource: row.balance.spendSource || 'snapshot'
    }
  }
}

function sub2apiSpendFromTrend(payload, now = new Date()) {
  if (Number(payload?.code) !== 0 || !Array.isArray(payload?.data?.trend)) return null
  const dates = []
  const base = new Date(now)
  base.setHours(0, 0, 0, 0)
  for (let offset = 29; offset >= 0; offset -= 1) {
    const date = new Date(base)
    date.setDate(date.getDate() - offset)
    dates.push(localDayKey(date))
  }
  const byDate = new Map()
  for (const item of payload.data.trend) {
    const date = String(item?.date || '')
    const amount = numberOrNull(item?.actual_cost)
    if (date && amount !== null) byDate.set(date, amount)
  }
  const dailySpend = dates.map(date => ({ date, amount: Math.round((byDate.get(date) || 0) * 1000000) / 1000000 }))
  const total = list => Math.round(list.reduce((sum, day) => sum + day.amount, 0) * 100) / 100
  const todaySpend = total(dailySpend.slice(-1))
  const last7Spend = total(dailySpend.slice(-7))
  const last30Spend = total(dailySpend)
  return {
    todaySpend,
    weekSpend: last7Spend,
    monthSpend: last30Spend,
    last7Spend,
    last30Spend,
    dailySpend,
    spendSource: 'api'
  }
}

async function fetchSub2apiSpend(profile) {
  const baseUrl = String(profile?.baseUrl || '').trim().replace(/\/+$/, '')
  const accessToken = String(profile?.accessToken || '').trim()
  if (!baseUrl || !accessToken) return null
  const now = new Date()
  const endDate = localDayKey(now)
  const start = new Date(now)
  start.setDate(start.getDate() - 29)
  const startDate = localDayKey(start)
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai'
  const query = new URLSearchParams({
    start_date: startDate,
    end_date: endDate,
    granularity: 'day',
    timezone: timeZone
  })
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
  try {
    const response = await fetch(`${baseUrl}/api/v1/usage/dashboard/trend?${query}`, {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
      signal: controller.signal
    })
    if (!response.ok) return null
    return sub2apiSpendFromTrend(await response.json(), now)
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

function cleanSecret(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function numberOrNull(value) {
  if (value === null || value === undefined || value === '') return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

function clampPercent(value) {
  return Math.max(0, Math.min(100, value))
}

function pickNumber(object, keys) {
  if (!object || typeof object !== 'object') return null
  for (const key of keys) {
    const value = numberOrNull(object[key])
    if (value !== null) return value
  }
  return null
}

function pickString(object, keys) {
  if (!object || typeof object !== 'object') return ''
  for (const key of keys) {
    const value = object[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return ''
}

function pickRaw(object, keys) {
  if (!object || typeof object !== 'object') return null
  for (const key of keys) {
    const value = object[key]
    if (value !== undefined && value !== null && value !== '') return value
  }
  return null
}

function firstArray(object, keys) {
  for (const key of keys) {
    if (Array.isArray(object?.[key])) return object[key]
  }
  return []
}

function firstObject(object, keys) {
  for (const key of keys) {
    if (object?.[key] && typeof object[key] === 'object') return object[key]
  }
  return object
}

function toIso(value) {
  if (value === null || value === undefined || value === '') return null
  if (typeof value === 'number' || /^\d+$/.test(String(value))) {
    const seconds = Number(value)
    if (!Number.isFinite(seconds) || seconds <= 0) return null
    return new Date(seconds * 1000).toISOString()
  }
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

function usedPercentFromDetail(detail) {
  if (!detail || typeof detail !== 'object') return null
  const used = pickNumber(detail, DETAIL_USED_KEYS)
  const limit = pickNumber(detail, DETAIL_LIMIT_KEYS)
  if (used !== null && limit !== null && limit > 0) return clampPercent((used / limit) * 100)
  const remaining = pickNumber(detail, DETAIL_REMAINING_KEYS)
  if (limit !== null && limit > 0 && remaining !== null) return clampPercent(((limit - remaining) / limit) * 100)
  const percent = pickNumber(detail, DETAIL_PERCENT_KEYS)
  return percent === null ? null : clampPercent(percent)
}

function kimiWindowMinutes(duration, unit) {
  const amount = numberOrNull(duration)
  if (amount === null || amount <= 0) return null
  const name = String(unit || '').toUpperCase()
  if (name.includes('MIN')) return amount
  if (name.includes('HOUR')) return amount * 60
  if (name.includes('DAY')) return amount * 24 * 60
  if (name.includes('WEEK')) return amount * 7 * 24 * 60
  if (name.includes('MONTH')) return amount * 30 * 24 * 60
  return null
}

function windowLabel(kind) {
  return WINDOW_LABELS[kind] || String(kind || '')
}

function kimiWindowKind(minutes) {
  if (minutes === null) return 'weekly'
  if (minutes <= 6 * 60) return 'session'
  if (minutes >= 28 * 24 * 60) return 'billing'
  return 'weekly'
}

function pushWindow(windows, seen, kind, usedPercent, resetsAt, label) {
  if (seen.has(kind) || usedPercent === null) return
  seen.add(kind)
  windows.push({
    kind,
    label: label || windowLabel(kind),
    usedPercent,
    remainingPercent: clampPercent(100 - usedPercent),
    resetsAt: resetsAt || null
  })
}

function parseKimiUsage(raw) {
  const body = raw?.data && typeof raw.data === 'object' ? raw.data : raw
  const windows = []
  const seen = new Set()
  const pools = body?.usages
  // 新版 Kimi Code 接口用 usages 池汇报额度（5 小时窗口 + 月总额度，旧账号可能还有 limit_7d）；
  // 顶层 usage 是已取消的周额度遗留字段（常驻 100/100），有池时不再读它。
  const hasPools = Boolean(pools && ['limit_5h', 'limit_7d', 'limit_month_total', 'limit_month_code'].some(key => pools[key] && typeof pools[key] === 'object'))

  const usage = body?.usage
  if (!hasPools && usage && typeof usage === 'object') {
    const name = pickString(usage, ['name', 'label', 'title'])
    const monthly = /(month|月)/i.test(name)
    const kind = monthly ? 'billing' : /(hour|小时|時間|시간)/i.test(name) ? 'session' : 'weekly'
    pushWindow(windows, seen, kind, usedPercentFromDetail(usage), toIso(pickRaw(usage, DETAIL_RESET_KEYS)), monthly ? 'Monthly' : undefined)
  }

  for (const entry of firstArray(body, LIMIT_ARRAY_KEYS)) {
    const detail = firstObject(entry, ENTRY_DETAIL_KEYS)
    const window = firstObject(entry, ENTRY_WINDOW_KEYS)
    const minutes = kimiWindowMinutes(
      pickNumber(window, WINDOW_DURATION_KEYS),
      pickString(window, WINDOW_UNIT_KEYS)
    )
    pushWindow(
      windows,
      seen,
      kimiWindowKind(minutes),
      usedPercentFromDetail(detail),
      toIso(pickRaw(detail, DETAIL_RESET_KEYS) ?? pickRaw(window, DETAIL_RESET_KEYS))
    )
  }

  for (const [key, kind, label] of [
    ['limit_5h', 'session', ''],
    ['limit_7d', 'weekly', ''],
    ['limit_month_total', 'billing', 'Monthly']
  ]) {
    const pool = pools?.[key]
    const ratio = numberOrNull(pool?.used_ratio ?? pool?.usedRatio)
    if (ratio === null || ratio < 0) continue
    pushWindow(windows, seen, kind, clampPercent(ratio * 100), toIso(pool.reset_time ?? pool.resetTime), label)
  }

  return windows.sort((a, b) => (a.kind === 'session' ? -1 : 1) - (b.kind === 'session' ? -1 : 1))
}

function codexResetIso(window) {
  const resetAt = numberOrNull(window?.reset_at ?? window?.resetAt)
  if (resetAt !== null && resetAt > 0) return new Date(resetAt * 1000).toISOString()
  const after = numberOrNull(window?.reset_after_seconds ?? window?.resetAfterSeconds)
  if (after !== null && after >= 0) return new Date(Date.now() + after * 1000).toISOString()
  return null
}

function codexPlan(value) {
  const raw = String(value || '').trim().toLowerCase()
  const names = {
    free: 'Free',
    plus: 'Plus',
    pro: 'Pro',
    prolite: 'Pro',
    pro_lite: 'Pro',
    'pro-lite': 'Pro',
    max: 'Max',
    team: 'Team',
    teams: 'Team',
    enterprise: 'Enterprise',
    business: 'Business'
  }
  if (names[raw]) return names[raw]
  return raw ? raw.charAt(0).toUpperCase() + raw.slice(1) : ''
}

function parseCodexUsage(payload) {
  const rate = payload?.rate_limit ?? payload?.rateLimit ?? {}
  const windows = []
  for (const [window, kind] of [
    [rate.primary_window ?? rate.primaryWindow, 'session'],
    [rate.secondary_window ?? rate.secondaryWindow, 'weekly']
  ]) {
    if (!window || typeof window !== 'object') continue
    const used = numberOrNull(window.used_percent ?? window.usedPercent)
    if (used === null) continue
    windows.push({
      kind,
      label: windowLabel(kind),
      usedPercent: clampPercent(used),
      remainingPercent: clampPercent(100 - used),
      resetsAt: codexResetIso(window)
    })
  }
  return { plan: codexPlan(payload?.plan_type ?? payload?.planType), windows }
}

function selectBalanceRow(rows) {
  const parsed = []
  for (const row of rows || []) {
    const amount = Number(row?.total_balance)
    const paid = Number(row?.topped_up_balance)
    const currency = String(row?.currency || '').trim().toUpperCase()
    if (!Number.isFinite(amount) || !Number.isFinite(paid) || !currency) continue
    parsed.push({ currency, amount, paid })
  }
  if (!parsed.length) return null
  const funded = parsed
    .filter(row => row.amount > 0)
    .sort((a, b) => (b.amount - a.amount) || (a.currency === 'USD' ? -1 : b.currency === 'USD' ? 1 : 0))
  const row = funded[0] || parsed.find(item => item.currency === 'USD') || parsed[0]
  return { amount: row.amount, currency: row.currency }
}

function parseDeepSeekBalance(payload) {
  return Array.isArray(payload?.balance_infos) ? selectBalanceRow(payload.balance_infos) : null
}

function parseSub2apiMe(payload) {
  if (Number(payload?.code) !== 0) return null
  const data = payload?.data
  const amount = Number(data?.balance)
  if (!data || !Number.isFinite(amount) || !/^[0-9]+$/.test(String(data.id ?? ''))) return null
  return { amount, currency: 'USD' }
}

function parseKimiCodeConfig(text, sectionName = 'providers.DeepSeek') {
  let current = ''
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const section = line.match(/^\[([^\]]+)\]$/)
    if (section) {
      current = section[1].trim()
      continue
    }
    if (current !== sectionName) continue
    const match = line.match(/^api_key\s*=\s*(.+)$/)
    if (!match) continue
    const value = match[1].trim().replace(/^["']|["']$/g, '').trim()
    if (value) return value
  }
  return ''
}

async function fetchJson(url, { headers = {} } = {}) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
  try {
    const response = await fetch(url, { headers, signal: controller.signal })
    if (!response.ok) {
      const error = new Error(`HTTP ${response.status}`)
      error.status = response.status
      throw error
    }
    return await response.json()
  } finally {
    clearTimeout(timer)
  }
}

function emptyProvider(id, name, plan = '') {
  return { id, name, plan, status: 'notConfigured', windows: [], balance: null }
}

function okProvider(id, name, plan, windows, balance = null) {
  return { id, name, plan: plan || '', status: 'ok', windows: windows || [], balance }
}

function failedProvider(id, name, plan, failure) {
  const unauthorized = failure?.status === 401 || failure?.status === 403
  return {
    id,
    name,
    plan: plan || '',
    status: unauthorized ? 'unauthorized' : 'error',
    windows: [],
    balance: null,
    error: unauthorized ? '登录已过期' : failure?.name === 'AbortError' ? '请求超时' : '暂时读不到额度'
  }
}

async function readKimi() {
  const credentials = readJson(KIMI_CODE_CREDENTIALS)
  const token = cleanSecret(credentials?.access_token)
  if (!token) return emptyProvider('kimi', 'Kimi')
  try {
    const payload = await fetchJson(KIMI_USAGES_URL, {
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/json',
        'user-agent': 'Kimi-Code/2.9.1'
      }
    })
    return okProvider('kimi', 'Kimi', '', parseKimiUsage(payload))
  } catch (failure) {
    return failedProvider('kimi', 'Kimi', '', failure)
  }
}

async function readCodex() {
  const auth = readJson(path.join(process.env.CODEX_HOME || path.join(HOME, '.codex'), 'auth.json'))
  const tokens = auth?.tokens || auth || {}
  const token = cleanSecret(tokens.access_token || tokens.accessToken)
  if (!token) return emptyProvider('codex', 'Codex')
  const accountId = cleanSecret(tokens.account_id || tokens.accountId)
  try {
    const payload = await fetchJson(CODEX_USAGE_URL, {
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/json',
        'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
        ...(accountId ? { 'chatgpt-account-id': accountId } : {})
      }
    })
    const parsed = parseCodexUsage(payload)
    return okProvider('codex', 'Codex', parsed.plan, parsed.windows)
  } catch (failure) {
    return failedProvider('codex', 'Codex', '', failure)
  }
}

async function readDeepSeek() {
  const key = parseKimiCodeConfig(readText(KIMI_CODE_CONFIG))
    || cleanSecret(process.env.DEEPSEEK_API_KEY)
    || cleanSecret(process.env.DEEPSEEK_KEY)
  if (!key) return emptyProvider('deepseek', 'DeepSeek', 'Pay-as-you-go')
  try {
    const payload = await fetchJson(DEEPSEEK_BALANCE_URL, {
      headers: { authorization: `Bearer ${key}`, accept: 'application/json' }
    })
    return okProvider('deepseek', 'DeepSeek', 'Pay-as-you-go', [], parseDeepSeekBalance(payload))
  } catch (failure) {
    return failedProvider('deepseek', 'DeepSeek', 'Pay-as-you-go', failure)
  }
}

function thirdPartyProfile(profiles) {
  if (!profiles || typeof profiles !== 'object') return null
  for (const profile of Object.values(profiles)) {
    if (!profile || profile.enabled === false) continue
    if (String(profile.adapter || '').toLowerCase() !== 'sub2api') continue
    const baseUrl = String(profile.baseUrl || '').trim().replace(/\/+$/, '')
    const accessToken = cleanSecret(profile.accessToken)
    if (!baseUrl || !accessToken) continue
    return { baseUrl, accessToken }
  }
  return null
}

async function readThirdParty(profiles) {
  const profile = thirdPartyProfile(profiles)
  if (!profile) return emptyProvider('thirdparty', 'Third-party APIs')
  const plan = 'Sub2API · Account'
  try {
    const payload = await fetchJson(`${profile.baseUrl}/api/v1/auth/me`, {
      headers: { authorization: `Bearer ${profile.accessToken}`, accept: 'application/json' }
    })
    return okProvider('thirdparty', 'Third-party APIs', plan, [], parseSub2apiMe(payload))
  } catch (failure) {
    return failedProvider('thirdparty', 'Third-party APIs', plan, failure)
  }
}

function normalizeRefreshMs(value) {
  const number = Number(value)
  if (!Number.isFinite(number)) return DEFAULT_REFRESH_MS
  return Math.max(MIN_REFRESH_MS, Math.min(MAX_REFRESH_MS, Math.round(number)))
}

function orderedProviders(settings, vendor) {
  const catalog = vendor.providerIds
  const enabled = Array.isArray(settings.enabled) ? settings.enabled : catalog
  const enabledSet = new Set(enabled.filter(id => catalog.includes(id)))
  const order = []
  for (const id of settings.order || []) {
    if (enabledSet.has(id) && !order.includes(id)) order.push(id)
  }
  for (const id of catalog) {
    if (enabledSet.has(id) && !order.includes(id)) order.push(id)
  }
  return order
}

function runWithTimeout(promise, ms) {
  let timer
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => {
      const error = new Error('quota provider timeout')
      error.status = 'timeout'
      reject(error)
    }, ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

function providerErrorText(status, providerId = '') {
  if (status === 'unauthorized') {
    return providerId === 'thirdparty' ? '登录已过期，请在额度设置中更新凭证' : '登录已过期'
  }
  if (status === 'rateLimited' || status === 'sourceRateLimited') return '请求太频繁'
  if (status === 'timeout') return '请求超时'
  return '暂时读不到额度'
}

function displayWindows(row) {
  const windows = []
  for (const window of row.windows || []) {
    const remaining = numberOrNull(window.remainingPercent)
      ?? (numberOrNull(window.usedPercent) !== null ? 100 - numberOrNull(window.usedPercent) : null)
    if (remaining === null) continue
    const kind = String(window.kind || '')
    // billing 类窗口（Kimi 月度额度 / 各类 credits）优先用供应商给的名字，避免一律显示成 Balance
    const label = window.label && (window.additional || kind === 'billing') ? String(window.label) : windowLabel(kind)
    windows.push({
      kind,
      label,
      remainingPercent: clampPercent(remaining),
      resetsAt: window.resetsAt || null
    })
  }
  return windows
}

function displayBalance(balance) {
  const amount = numberOrNull(balance?.amount)
  if (amount === null) return null
  const out = { amount, currency: String(balance?.currency || '').toUpperCase() }
  for (const key of ['todaySpend', 'weekSpend', 'monthSpend', 'allTimeSpend']) {
    const value = numberOrNull(balance?.[key])
    if (value !== null) out[key] = value
  }
  for (const key of ['last7Spend', 'last30Spend']) {
    const value = numberOrNull(balance?.[key])
    if (value !== null) out[key] = value
  }
  if (balance?.trackingSince) out.trackingSince = balance.trackingSince
  if (balance?.spendSource === 'api' || balance?.spendSource === 'snapshot') out.spendSource = balance.spendSource
  if (balance?.monthSinceTracking !== undefined) out.monthSinceTracking = Boolean(balance.monthSinceTracking)
  if (Array.isArray(balance?.dailySpend)) {
    out.dailySpend = balance.dailySpend
      .filter(day => day && typeof day.date === 'string' && numberOrNull(day.amount) !== null)
      .map(day => ({ date: day.date, amount: Number(day.amount) }))
  }
  return out
}

function displayPlan(row) {
  if (row.provider === 'deepseek') return 'Pay-as-you-go'
  if (row.provider === 'thirdparty') {
    const adapter = ADAPTER_LABELS[String(row.adapterId || '').toLowerCase()] || ''
    return [adapter, row.planLabel || 'Account'].filter(Boolean).join(' · ')
  }
  return String(row.planLabel || row.accountLabel || '').trim()
}

function displayProvider(row, vendor, counts, index) {
  const status = String(row?.status || 'ok')
  if (status === 'notConfigured' || status === 'disabled') return null
  const windows = displayWindows(row)
  const balance = displayBalance(row.balance)
  const error = status === 'ok' ? '' : providerErrorText(status, String(row?.provider || ''))
  if (!windows.length && !balance && !error) return null

  const id = String(row.provider || '')
  const name = vendor.labels[id] || id
  let displayName = name
  if (counts[id] > 1 && row.accountName && (id === 'thirdparty' || id === 'kimi' || id === 'deepseek')) {
    displayName = `${name} · ${row.accountName}`
  }
  const suffix = String(row.accountKey || row.accountName || row.accountLabel || '').trim()
  return {
    id: `${id || 'provider'}:${suffix || index}`,
    providerId: id,
    ...(row.adapterId ? { adapter: row.adapterId } : {}),
    name: displayName,
    plan: displayPlan(row),
    status,
    windows,
    balance,
    ...(error ? { error } : {})
  }
}

function normalizeVendoredRows(rows, vendor) {
  const counts = {}
  for (const row of rows) {
    const id = String(row?.provider || '')
    if (!id || row.status === 'notConfigured' || row.status === 'disabled') continue
    counts[id] = (counts[id] || 0) + 1
  }
  const seen = new Set()
  const providers = []
  rows.forEach((row, index) => {
    const provider = displayProvider(row, vendor, counts, index)
    if (!provider) return
    let key = provider.id
    let copy = 2
    while (seen.has(key)) key = `${provider.id}#${copy++}`
    seen.add(key)
    providers.push({ ...provider, id: key })
  })
  return providers
}

class QuotaService {
  constructor(options = {}) {
    this.dataDir = options.dataDir || path.join(os.tmpdir(), 'bongproject-quota')
    try { fs.mkdirSync(this.dataDir, { recursive: true }) } catch { /* 目录不可写时由 provider 自行降级 */ }
    this.settingsStore = new QuotaSettingsStore({ dataDir: this.dataDir })
    this.db = options.database || null
  }

  async read() {
    const vendor = loadVendor()
    const config = this.settingsStore.read()
    const result = config && vendor ? await this.readVendored(config, vendor) : await this.readDirect()
    if (this.db) {
      try { attachQuotaHistory(result, this.db) } catch { /* 历史档案可选 */ }
    }
    return result
  }

  sub2apiProfileFor(row) {
    if (row?.provider !== 'thirdparty' || String(row.adapterId || '').toLowerCase() !== 'sub2api') return null
    const profiles = this.settingsStore.readCredentials().thirdPartyProfiles || {}
    const profile = profiles[row.accountName]
    if (!profile || profile.enabled === false || String(profile.adapter || '').toLowerCase() !== 'sub2api') return null
    return { baseUrl: profile.baseUrl, accessToken: profile.accessToken }
  }

  async enrichRow(row) {
    if (row?.provider === 'thirdparty' && String(row.adapterId || '').toLowerCase() === 'sub2api' && row.status === 'ok' && row.balance) {
      const profile = this.sub2apiProfileFor(row)
      if (profile) {
        const spend = await fetchSub2apiSpend(profile)
        if (spend) return { ...row, balance: { ...row.balance, ...spend } }
      }
    }
    return attachSpendHistory(attachThirdPartySpend(row, this.dataDir), this.dataDir)
  }

  async readDirect() {
    const credentials = this.settingsStore.readCredentials()
    const providers = await Promise.all([
      readKimi(),
      readThirdParty(credentials.thirdPartyProfiles),
      readCodex(),
      readDeepSeek()
    ])
    return {
      updatedAt: new Date().toISOString(),
      refreshMs: DEFAULT_REFRESH_MS,
      source: 'direct',
      providers: providers.filter(item => item.status !== 'notConfigured')
    }
  }

  async readVendored({ settings, credentials }, vendor) {
    const updatedAt = new Date().toISOString()
    const refreshMs = normalizeRefreshMs(settings.refreshMs)
    if (settings.limitsEnabled === false) {
      return { updatedAt, refreshMs, source: 'bongproject', limitsEnabled: false, providers: [] }
    }
    const order = orderedProviders(settings, vendor)
    const options = {
      limitsEnabled: true,
      limitProviders: order.join(','),
      limitsRefreshMs: refreshMs,
      ...(settings.extras || {}),
      ...vendor.accountConfig({ ...settings, ...credentials })
    }
    const batches = await Promise.all(order.map(async providerId => {
      const fetcher = vendor.fetchers[providerId]
      if (!fetcher) return []
      try {
        const result = await runWithTimeout(
          Promise.resolve().then(() => fetcher(options, {
            env: process.env,
            now: Date.now,
            deepseekStorePath: path.join(this.dataDir, 'quota-deepseek-balance.json'),
            mimoStorePath: path.join(this.dataDir, 'quota-mimo-spend.json'),
            zaiBalanceStorePath: path.join(this.dataDir, 'quota-zai-balance.json'),
            onThirdPartyCredentialsRenewed: renewal => this.settingsStore.saveThirdPartyTokens(renewal),
            resolveThirdPartyCredentials: account => this.settingsStore.currentThirdPartyTokens(account.name)
          })),
          PROVIDER_TIMEOUT_MS
        )
        return (Array.isArray(result) ? result : [result]).filter(Boolean)
      } catch (failure) {
        return [{
          provider: providerId,
          status: vendor.statusFromError(failure),
          windows: []
        }]
      }
    }))
    const enrichedRows = await Promise.all(batches.flat().filter(Boolean).map(row => this.enrichRow(row)))
    return {
      updatedAt,
      refreshMs,
      source: 'bongproject',
      limitsEnabled: true,
      providers: normalizeVendoredRows(enrichedRows, vendor)
    }
  }
}

module.exports = {
  QuotaService,
  parseKimiUsage,
  parseCodexUsage,
  parseDeepSeekBalance,
  parseSub2apiMe,
  parseKimiCodeConfig,
  attachThirdPartySpend,
  attachSpendHistory,
  spendWindow,
  sub2apiSpendFromTrend,
  displayWindows
}
