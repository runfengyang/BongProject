const assert = require('node:assert/strict')
const {
  parseKimiUsage,
  parseCodexUsage,
  parseDeepSeekBalance,
  parseSub2apiMe,
  parseKimiCodeConfig,
  attachThirdPartySpend,
  attachSpendHistory,
  sub2apiSpendFromTrend,
  displayWindows
} = require('../electron/services/quota-service')

// Kimi 取消周额度后的接口形状：usages 池提供 5 小时窗口和月总额度，顶层 usage 是遗留的周字段（常驻 100/100）
const kimiPools = {
  usage: { limit: '100', remaining: '100', resetTime: '2027-01-02T02:07:11.377061Z' },
  limits: [{
    window: { duration: 300, timeUnit: 'TIME_UNIT_MINUTE' },
    detail: { limit: '100', used: '42', remaining: '58', resetTime: '2026-12-27T07:07:11.377061Z' }
  }],
  usages: {
    limit_5h: { used_ratio: 0.4163, reset_time: '2026-12-27T07:07:11Z' },
    limit_month_total: { used_ratio: 0.5096, reset_time: '2027-01-16T02:07:11Z' },
    limit_month_code: { used_ratio: 0.5039, reset_time: '2027-01-16T02:07:11Z' }
  }
}
const kimi = parseKimiUsage(kimiPools)
assert.deepEqual(kimi.map(window => window.kind), ['session', 'billing'])
assert.equal(Math.round(kimi[0].remainingPercent), 58)
assert.equal(kimi[0].resetsAt, '2026-12-27T07:07:11.377Z')
assert.equal(kimi[1].label, 'Monthly')
assert.equal(Math.round(kimi[1].remainingPercent), 49)
assert.equal(kimi[1].resetsAt, '2027-01-16T02:07:11.000Z')

// 卡片实际走 vendor(token-monitor) 解析；没有周额度后不能再出现 Weekly 窗口
const { parseKimiUsage: parseVendorKimiUsage } = require('../electron/vendor/token-monitor/src/shared/providers/kimi/limits')
const vendorKimi = parseVendorKimiUsage(kimiPools).windows
assert.deepEqual(vendorKimi.map(window => window.kind), ['session', 'billing'])
assert.equal(vendorKimi[1].label, 'Monthly')
assert.equal(vendorKimi[1].resetsAt, '2027-01-16T02:07:11.000Z')
const kimiCard = displayWindows({ windows: vendorKimi })
assert.deepEqual(kimiCard.map(window => window.label), ['Session', 'Monthly'])
assert.equal(Math.round(kimiCard[1].remainingPercent), 49)

// 没有 usages 池的旧形状仍按顶层 usage 解析出周窗口
const kimiLegacy = parseKimiUsage({
  usage: { limit: '100', used: '100', resetTime: '2026-12-12T02:07:11.377061Z' },
  limits: [{
    window: { duration: 300, timeUnit: 'TIME_UNIT_MINUTE' },
    detail: { limit: '100', remaining: '100', resetTime: '2026-12-11T06:07:11.377061Z' }
  }]
})
assert.deepEqual(kimiLegacy.map(window => window.kind), ['session', 'weekly'])
assert.equal(kimiLegacy[0].remainingPercent, 100)
assert.equal(kimiLegacy[0].resetsAt, '2026-12-11T06:07:11.377Z')
assert.equal(kimiLegacy[1].remainingPercent, 0)
assert.equal(kimiLegacy[1].resetsAt, '2026-12-12T02:07:11.377Z')

const kimiPoolOnly = parseKimiUsage({ usages: { limit_5h: { used_ratio: 0.4 } } })
assert.equal(kimiPoolOnly.length, 1)
assert.equal(kimiPoolOnly[0].kind, 'session')
assert.equal(Math.round(kimiPoolOnly[0].remainingPercent), 60)

// 仍带 limit_7d 的账号保留周窗口
const kimiWeeklyAccount = parseKimiUsage({ usages: { limit_5h: { used_ratio: 0.4 }, limit_7d: { used_ratio: 1, reset_time: '2026-12-12T02:07:11Z' } } })
assert.deepEqual(kimiWeeklyAccount.map(window => window.kind), ['session', 'weekly'])

const codex = parseCodexUsage({
  plan_type: 'plus',
  rate_limit: {
    primary_window: { used_percent: 15, limit_window_seconds: 18000, reset_at: 1796977472 },
    secondary_window: { used_percent: 70, limit_window_seconds: 604800, reset_at: 1797141882 }
  }
})
assert.equal(codex.plan, 'Plus')
assert.deepEqual(codex.windows.map(window => window.kind), ['session', 'weekly'])
assert.equal(codex.windows[0].remainingPercent, 85)
assert.equal(codex.windows[1].remainingPercent, 30)
assert.ok(codex.windows[0].resetsAt.endsWith('Z'))

assert.deepEqual(parseDeepSeekBalance({
  balance_infos: [
    { currency: 'CNY', total_balance: '385.71', granted_balance: '0.00', topped_up_balance: '385.71' }
  ]
}), { amount: 385.71, currency: 'CNY' })
assert.deepEqual(parseDeepSeekBalance({
  balance_infos: [
    { currency: 'CNY', total_balance: '0.00', topped_up_balance: '0.00' },
    { currency: 'USD', total_balance: '2.50', topped_up_balance: '2.50' }
  ]
}), { amount: 2.5, currency: 'USD' })
assert.equal(parseDeepSeekBalance({ balance_infos: [] }), null)

assert.deepEqual(parseSub2apiMe({ code: 0, data: { id: 167, balance: 25.25397511 } }), { amount: 25.25397511, currency: 'USD' })
assert.equal(parseSub2apiMe({ code: 1, data: { id: 167, balance: 25 } }), null)

const config = `
[providers.Other]
api_key = "wrong"
[providers.DeepSeek]
base_url = "https://api.deepseek.com"
api_key = "sk-deepseek"
[providers.csu-api]
api_key = "another"
`
assert.equal(parseKimiCodeConfig(config), 'sk-deepseek')
assert.equal(parseKimiCodeConfig('[providers.Other]\napi_key = "x"\n'), '')

const vendorProviders = require('../electron/vendor/token-monitor/src/shared/limits/providers')
for (const provider of ['kimi', 'codex', 'deepseek', 'thirdparty']) {
  assert.ok(vendorProviders.LIMIT_PROVIDER_IDS.includes(provider), `vendor provider ${provider}`)
}
const vendorRegistry = require('../electron/vendor/token-monitor/src/shared/limits/registry')
assert.equal(typeof vendorRegistry.LIMIT_PROVIDER_FETCHERS.kimi, 'function')
assert.equal(typeof vendorRegistry.LIMIT_PROVIDER_FETCHERS.thirdparty, 'function')

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { QuotaSettingsStore } = require('../electron/services/quota-settings')
const settingsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bong-quota-settings-'))
fs.writeFileSync(path.join(settingsDir, 'quota-settings.json'), JSON.stringify({
  version: 1,
  limitsEnabled: true,
  refreshMs: 300000,
  enabled: [],
  order: [],
  extras: {}
}))
fs.writeFileSync(path.join(settingsDir, 'quota-credentials.json'), JSON.stringify({
  version: 1,
  credentials: {
    kimiApiKey: 'secret-kimi',
    deepseekApiKey: 'secret-deepseek',
    thirdPartyProfiles: {
      Test: {
        adapter: 'sub2api',
        baseUrl: 'https://sub2api.example.com',
        accessToken: 'secret-access',
        refreshToken: 'secret-refresh',
        enabled: true
      }
    },
    opencodeProfiles: {
      Work: { cookie: 'secret-cookie', apiKey: 'secret-opencode', enabled: true }
    },
    openrouterProfiles: {
      OR: { apiKey: 'secret-or', enabled: false }
    }
  }
}))
const store = new QuotaSettingsStore({ dataDir: settingsDir })
const rendered = store.getForRenderer()
assert.equal(rendered.providers.length, 30)
assert.equal(rendered.providers.find(provider => provider.id === 'kimi').fields.find(field => field.key === 'kimiApiKey').configured, true)
assert.equal(JSON.stringify(rendered).includes('secret-kimi'), false)
assert.equal(JSON.stringify(rendered).includes('secret-access'), false)
assert.equal(rendered.thirdPartyProfiles[0].hasAccessToken, true)
assert.equal(JSON.stringify(rendered).includes('secret-cookie'), false)
assert.deepEqual(rendered.profileGroups.opencodeProfiles, [
  { name: 'Work', enabled: true, hasCookie: true, hasApiKey: true }
])
assert.deepEqual(rendered.profileGroups.openrouterProfiles, [
  { name: 'OR', enabled: false, hasApiKey: true }
])

store.save({
  enabled: [],
  order: [],
  refreshMs: 600000,
  credentials: { deepseekApiKey: 'new-secret' },
  profiles: rendered.thirdPartyProfiles,
  profileGroups: {
    opencodeProfiles: [{ name: 'Work', enabled: true, apiKey: 'new-opencode' }],
    openrouterProfiles: []
  }
})
const savedSettings = JSON.parse(fs.readFileSync(path.join(settingsDir, 'quota-settings.json'), 'utf8'))
const savedCredentials = JSON.parse(fs.readFileSync(path.join(settingsDir, 'quota-credentials.json'), 'utf8'))
assert.deepEqual(savedSettings.enabled, [])
assert.equal(savedSettings.refreshMs, 600000)
assert.equal(savedCredentials.credentials.deepseekApiKey, 'new-secret')
assert.equal(savedCredentials.credentials.thirdPartyProfiles.Test.accessToken, 'secret-access')
assert.equal(savedCredentials.credentials.opencodeProfiles.Work.cookie, 'secret-cookie')
assert.equal(savedCredentials.credentials.opencodeProfiles.Work.apiKey, 'new-opencode')
assert.deepEqual(savedCredentials.credentials.openrouterProfiles, {})
assert.equal((fs.statSync(path.join(settingsDir, 'quota-credentials.json')).mode & 0o777).toString(8), '600')

// 额度请求刷新凭证后，新的 access/refresh 要写回本地凭证
assert.equal(store.saveThirdPartyTokens({
  accountName: 'Test',
  next: { accessToken: 'renewed-access', refreshToken: 'renewed-refresh' }
}), true)
assert.equal(store.currentThirdPartyTokens('Test').accessToken, 'renewed-access')
const renewedLocal = JSON.parse(fs.readFileSync(path.join(settingsDir, 'quota-credentials.json'), 'utf8'))
assert.equal(renewedLocal.credentials.thirdPartyProfiles.Test.accessToken, 'renewed-access')
assert.equal(renewedLocal.credentials.thirdPartyProfiles.Test.refreshToken, 'renewed-refresh')

// 401 后先采用本地已轮换的新凭证重试，不消耗 refresh token
const { fetchThirdPartyAccount } = require('../electron/vendor/token-monitor/src/shared/providers/thirdparty/limits')
const thirdPartyAccount = {
  name: 'Test',
  adapter: 'sub2api',
  baseUrl: 'https://sub2api.example.com',
  accessToken: 'old-access',
  refreshToken: 'old-refresh',
  enabled: true
}
function fakeFetch(calls, acceptedToken) {
  return async (url, options = {}) => {
    const target = String(url)
    calls.push(target)
    if (target.endsWith('/api/v1/auth/me')) {
      const token = String(options.headers?.Authorization || '').replace(/^Bearer /, '')
      if (token === acceptedToken) {
        return { ok: true, status: 200, json: async () => ({ code: 0, data: { id: 167, balance: 25 } }) }
      }
      return { ok: false, status: 401, json: async () => ({ code: 'TOKEN_EXPIRED' }) }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  }
}

async function main() {
  let renewed = false
  const retried = await fetchThirdPartyAccount(thirdPartyAccount, {
    fetch: fakeFetch([], 'renewed-access'),
    resolveThirdPartyCredentials: () => store.currentThirdPartyTokens('Test'),
    onThirdPartyCredentialsRenewed: () => { renewed = true; return true }
  })
  assert.equal(retried.status, 'ok')
  assert.equal(retried.balance.amount, 25)
  assert.equal(renewed, false)

  const spendDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bong-quota-spend-'))
  try {
    const baseRow = {
      provider: 'thirdparty',
      status: 'ok',
      accountKey: 'acct-test',
      adapterId: 'sub2api',
      balance: { amount: 20, currency: 'USD', todaySpend: null, weekSpend: null, monthSpend: 5, allTimeSpend: 10 }
    }
    const first = attachThirdPartySpend(baseRow, spendDir)
    assert.equal(first.balance.todaySpend, 0)
    assert.equal(first.balance.monthSpend, 5)
    assert.equal(first.balance.allTimeSpend, 10)
    const second = attachThirdPartySpend({ ...baseRow, balance: { ...baseRow.balance, amount: 17.5 } }, spendDir)
    assert.equal(second.balance.todaySpend, 2.5)

    const { localDayKey } = (() => {
      const key = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
      return { localDayKey: key }
    })()
    const today = new Date()
    const dayOffset = offset => {
      const date = new Date(today)
      date.setHours(0, 0, 0, 0)
      date.setDate(date.getDate() - offset)
      return localDayKey(date)
    }
    fs.writeFileSync(path.join(spendDir, 'quota-thirdparty-balance.json'), JSON.stringify({
      'acct-hist': {
        version: 2,
        currency: 'USD',
        trackingSince: Date.now() - 40 * 86400000,
        lastPaid: 10,
        allTimeSpend: 0,
        dailySpend: {
          [dayOffset(0)]: 1,
          [dayOffset(6)]: 2,
          [dayOffset(7)]: 4,
          [dayOffset(29)]: 8,
          [dayOffset(30)]: 16
        }
      }
    }))
    const history = attachSpendHistory({ ...baseRow, accountKey: 'acct-hist' }, spendDir)
    assert.equal(history.balance.todaySpend, 1)
    assert.equal(history.balance.last7Spend, 3)
    assert.equal(history.balance.last30Spend, 15)
    assert.equal(history.balance.dailySpend.length, 30)
    assert.equal(history.balance.dailySpend.at(-1).amount, 1)
  } finally {
    fs.rmSync(spendDir, { recursive: true, force: true })
  }
  const now = new Date(2026, 11, 18, 12, 0, 0)
  const trend = sub2apiSpendFromTrend({
    code: 0,
    data: {
      trend: [
        { date: '2026-11-18', actual_cost: 99 },
        { date: '2026-11-20', actual_cost: 3 },
        { date: '2026-12-12', actual_cost: 2.5 },
        { date: '2026-12-18', actual_cost: 0.5 }
      ]
    }
  }, now)
  assert.equal(trend.todaySpend, 0.5)
  assert.equal(trend.last7Spend, 3)
  assert.equal(trend.last30Spend, 6)
  assert.equal(trend.dailySpend.length, 30)
  assert.equal(trend.dailySpend[0].date, '2026-11-19')
  assert.equal(trend.dailySpend.at(-1).date, '2026-12-18')
  assert.equal(trend.spendSource, 'api')
  assert.equal(sub2apiSpendFromTrend({ code: 1, data: { trend: [] } }, now), null)

  // 同一供应商多账户额度（kimi / deepseek）：存储脱敏、传参进 limitsAccountConfig、多行输出与旧单 Key 兼容
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bong-quota-profiles-'))
  try {
    const pStore = new QuotaSettingsStore({ dataDir: profileDir })
    pStore.save({
      enabled: ['kimi', 'deepseek'],
      order: ['kimi', 'deepseek'],
      profileGroups: {
        kimiProfiles: [
          { name: '主号', enabled: true, apiKey: 'sk-kimi-main' },
          { name: '副号', enabled: true, apiKey: 'sk-kimi-sub' },
          { name: '停用号', enabled: false, apiKey: 'sk-kimi-off' }
        ],
        deepseekProfiles: [
          { name: 'DS1', enabled: true, apiKey: 'sk-ds-1' },
          { name: 'DS2', enabled: true, apiKey: 'sk-ds-2' }
        ]
      }
    })
    const redacted = pStore.getForRenderer()
    assert.equal(redacted.profileGroups.kimiProfiles.length, 3)
    assert.equal(redacted.profileGroups.kimiProfiles[0].hasApiKey, true)
    assert.ok(!JSON.stringify(redacted).includes('sk-kimi-main'), 'profile api keys never cross renderer bridge')
    const savedCreds = pStore.readCredentials()
    assert.equal(savedCreds.kimiProfiles['主号'].apiKey, 'sk-kimi-main')
    const accountSettings = require('../electron/vendor/token-monitor/src/electron/limits/accountSettings')
    const limitsOpts = accountSettings.limitsAccountConfig({ ...pStore.readSettings(), ...pStore.readCredentials() })
    assert.equal(limitsOpts.kimiProfiles['主号'].apiKey, 'sk-kimi-main', 'limitsAccountConfig passes profiles into fetcher options')

    // 未传新 secret 的再次保存保留已有 key
    pStore.save({ profileGroups: { kimiProfiles: [{ name: '主号', enabled: true, apiKey: '' }] } })
    assert.equal(pStore.readCredentials().kimiProfiles['主号'].apiKey, 'sk-kimi-main')

    const kimiLimits = require('../electron/vendor/token-monitor/src/shared/providers/kimi/limits')
    assert.deepEqual(kimiLimits.kimiMultiAccounts(limitsOpts, {}), [
      { name: '主号', apiKey: 'sk-kimi-main', webToken: '' },
      { name: '副号', apiKey: 'sk-kimi-sub', webToken: '' }
    ], 'disabled and empty profiles are skipped')

    const kimiFakeFetch = async (url, opts = {}) => {
      const token = String(opts.headers?.Authorization || '').replace(/^Bearer /, '')
      const ratio = token === 'sk-kimi-main' ? 0.2 : 0.6
      return {
        ok: true,
        status: 200,
        json: async () => ({ usages: { limit_5h: { used_ratio: ratio }, limit_month_total: { used_ratio: ratio } } })
      }
    }
    const kimiRows = await kimiLimits.fetchKimiLimits(limitsOpts, { fetch: kimiFakeFetch, env: {} })
    assert.ok(Array.isArray(kimiRows) && kimiRows.length === 2, 'multi-account Kimi returns two rows')
    assert.deepEqual(kimiRows.map(r => r.accountName), ['主号', '副号'])
    assert.equal(kimiRows[0].status, 'ok')
    assert.equal(Math.round(kimiRows[0].windows.find(w => w.kind === 'session').remainingPercent), 80)
    assert.equal(Math.round(kimiRows[1].windows.find(w => w.kind === 'session').remainingPercent), 40)
    assert.notEqual(kimiRows[0].accountKey, kimiRows[1].accountKey)

    const singleKimi = await kimiLimits.fetchKimiLimits({ kimiApiKey: 'sk-kimi-main' }, { fetch: kimiFakeFetch, env: {} })
    assert.ok(!Array.isArray(singleKimi) && singleKimi.provider === 'kimi' && singleKimi.status === 'ok', 'legacy single kimiApiKey still returns one row object')

    const dsLimits = require('../electron/vendor/token-monitor/src/shared/providers/deepseek/limits')
    const dsFakeFetch = async (url, opts = {}) => {
      const token = String(opts.headers?.Authorization || '').replace(/^Bearer /, '')
      const amt = token === 'sk-ds-1' ? '111.00' : '222.00'
      return { ok: true, status: 200, json: async () => ({ balance_infos: [{ currency: 'CNY', total_balance: amt, topped_up_balance: amt }] }) }
    }
    const dsRows = await dsLimits.fetchDeepSeekLimits(limitsOpts, { fetch: dsFakeFetch, env: {}, probe: true, deepseekStorePath: path.join(profileDir, 'ds.json') })
    assert.ok(Array.isArray(dsRows) && dsRows.length === 2, 'multi-account DeepSeek returns two rows')
    assert.deepEqual(dsRows.map(r => r.accountName), ['DS1', 'DS2'])
    assert.deepEqual(dsRows.map(r => r.balance.amount), [111, 222])
    const singleDs = await dsLimits.fetchDeepSeekLimits({ deepseekApiKey: 'sk-ds-1' }, { fetch: dsFakeFetch, env: {}, probe: true, deepseekStorePath: path.join(profileDir, 'ds.json') })
    assert.ok(!Array.isArray(singleDs) && singleDs.balance.amount === 111, 'legacy single deepseekApiKey returns one row')
  } finally {
    fs.rmSync(profileDir, { recursive: true, force: true })
  }

  fs.rmSync(settingsDir, { recursive: true, force: true })
  console.log('quota check passed')
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
