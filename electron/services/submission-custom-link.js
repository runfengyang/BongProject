'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { createHash } = require('node:crypto')
const WebSocket = require('ws')

const STATUS_ENUM = ['pending', 'accepted', 'rejected', 'withdrawn']
const CHROME_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

function classify(text) {
  const t = String(text || '').toLowerCase()
  if (/withdraw/.test(t)) return 'withdrawn'
  if (/desk.?reject|reject|declin/.test(t)) return 'rejected'
  if (/accept|published|in production|conditionally accept/.test(t)) return 'accepted'
  return 'pending'
}

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 }
const pad2 = n => String(n).padStart(2, '0')

function toIsoDate(value) {
  const s = String(value || '').trim()
  if (!s) return ''
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/)
  if (m) return `${m[1]}-${pad2(m[2])}-${pad2(m[3])}`
  m = s.match(/(\d{1,2})(?:st|nd|rd|th)?[-\s]([A-Za-z]{3,9})[-\s](\d{4})/i)
  if (m) {
    const mo = MONTHS[m[2].slice(0, 3).toLowerCase()]
    if (mo) return `${m[3]}-${pad2(mo)}-${pad2(m[1])}`
  }
  m = s.match(/([A-Za-z]{3,9})\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})/i)
  if (m) {
    const mo = MONTHS[m[1].slice(0, 3).toLowerCase()]
    if (mo) return `${m[3]}-${pad2(mo)}-${pad2(m[2])}`
  }
  const t = Date.parse(s)
  if (!Number.isNaN(t)) {
    const d = new Date(t)
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
  }
  return ''
}

function ensureSubmissionColumns(db) {
  const cols = new Set(db.prepare('PRAGMA table_info(submissions)').all().map(r => r.name))
  if (!cols.has('extract_script')) db.exec("ALTER TABLE submissions ADD COLUMN extract_script TEXT NOT NULL DEFAULT ''")
  if (!cols.has('title_manual')) db.exec('ALTER TABLE submissions ADD COLUMN title_manual INTEGER NOT NULL DEFAULT 0')
}

function decodeHtmlBuffer(buffer, contentType = '', url = '') {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || [])
  const header = String(contentType || '').toLowerCase()
  const sniff = buf.toString('latin1', 0, Math.min(4096, buf.length))
  const meta = sniff.match(/<meta[^>]+charset=["']?([a-z0-9_-]+)/i)?.[1]?.toLowerCase() || ''
  const label = (header.match(/charset=([a-z0-9_-]+)/i)?.[1] || meta || '').toLowerCase()
  if (label) {
    try { return new TextDecoder(label).decode(buf) } catch { /* fall through */ }
  }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf) } catch { /* not valid utf-8 */ }
  try { return new TextDecoder('windows-1252').decode(buf) } catch { return buf.toString('latin1') }
}

function fixMojibake(s) {
  const v = String(s || '')
  if (!/[ÃÂ]/.test(v)) return v
  try {
    const fixed = Buffer.from(v, 'latin1').toString('utf8')
    if (fixed && (fixed.match(/[ÃÂ]/g) || []).length < (v.match(/[ÃÂ]/g) || []).length) return fixed
  } catch { /* keep */ }
  return v
}

function decodeEntities(s) {
  return String(s || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
}

function parseEditorialHtml(html) {
  const clean = s => decodeEntities(String(s || '')).replace(/\s+/g, ' ').trim()
  const strip = String(html || '').replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ')
  const title = fixMojibake(clean(decodeEntities(String(html || '').match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '')))
  const body = clean(strip)
  const m = title.match(/^Status of submission\s+(\S+)\s+to\s+(.+)$/i)
  const status = fixMojibake(body.match(/This submission (?:is|has been)\s+([^.]+)\./i)?.[1]?.trim() || '')
  const submitted = body.match(/It was submitted on\s+([A-Za-z]+ \d{1,2}(?:st|nd|rd|th)?, \d{4})/i)?.[1]?.trim() || ''
  const editor = fixMojibake((body.match(/The editor in charge of your submission is\s+([^.;]*?)\.(?:\s|$)/i)?.[1] || '').replace(/^["'\s>]+|["'\s]+$/g, '').trim())
  return {
    manuscript: m ? m[1].trim() : '',
    journal: m ? m[2].trim() : '',
    status,
    submitted,
    editor,
    date: toIsoDate(submitted)
  }
}

function normalizeExtracted(input) {
  if (input === undefined || input === null || input === '') return {}
  let out = input
  if (typeof out === 'string') {
    const s = out.trim()
    if (!s) return {}
    try { const parsed = JSON.parse(s); out = parsed } catch { return { detail: s.slice(0, 200), status: classify(s) } }
  }
  if (Array.isArray(out) || typeof out !== 'object') throw new Error('提取脚本需返回对象、JSON 字符串或状态文字（例如 (() => ({ status: "Under Review", title: "..." }))()）')
  const norm = {}
  const pickStr = (val, max) => (val === undefined || val === null ? '' : String(val).replace(/\s+/g, ' ').trim().slice(0, max))
  const title = pickStr(out.title ?? out.paperTitle, 500)
  const venue = pickStr(out.venue ?? out.journal ?? out.publication, 200)
  const number = pickStr(out.number ?? out.manuscript ?? out.manuscriptNumber, 80)
  if (title) norm.title = title
  if (venue) norm.venue = venue
  if (number) norm.number = number
  if (out.date !== undefined || out.submitted !== undefined || out.submittedOn !== undefined) {
    const rawDate = out.date ?? out.submitted ?? out.submittedOn
    const iso = toIsoDate(rawDate)
    if (iso) norm.date = iso
  }
  const rawStatus = pickStr(out.status, 200)
  const explicitDetail = pickStr(out.detail, 200)
  if (STATUS_ENUM.includes(rawStatus.toLowerCase())) {
    norm.status = rawStatus.toLowerCase()
    if (explicitDetail) norm.detail = explicitDetail
    else if (norm.status !== 'pending') norm.detail = norm.status === 'accepted' ? 'Accepted' : norm.status === 'rejected' ? 'Rejected' : 'Withdrawn'
  } else if (rawStatus || explicitDetail) {
    norm.detail = explicitDetail || rawStatus
    norm.status = classify(norm.detail)
  }
  return norm
}

function isNonEmptyResult(v) {
  if (v === undefined || v === null || v === '') return false
  if (typeof v === 'string' && !v.trim()) return false
  if (typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0) return false
  return true
}

function findChromeBinary() {
  const candidates = [
    process.env.BONGPROJECT_CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
  ].filter(Boolean)
  if (process.platform === 'win32') {
    const pf = process.env['PROGRAMFILES'] || 'C:\\Program Files'
    const pf86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)'
    candidates.push(path.join(pf, 'Google/Chrome/Application/chrome.exe'), path.join(pf86, 'Google/Chrome/Application/chrome.exe'), path.join(pf, 'Microsoft/Edge/Application/msedge.exe'))
  }
  for (const p of candidates) {
    try { if (fs.existsSync(p)) return p } catch { /* ignore */ }
  }
  if (process.platform !== 'win32' && process.platform !== 'darwin') {
    try {
      const p = require('node:child_process').execFileSync('sh', ['-c', 'command -v google-chrome || command -v chromium || command -v chromium-browser || true'], { encoding: 'utf8' }).trim().split('\n')[0]
      if (p && fs.existsSync(p)) return p
    } catch { /* ignore */ }
  }
  throw new Error('未找到本机 Chrome / Chromium，无法在无应用窗口时执行自定义页面抓取（可设 BONGPROJECT_CHROME_PATH 指定浏览器路径）')
}

let chromeChain = Promise.resolve()
function enqueueChrome(fn) {
  const run = chromeChain.then(fn, fn)
  chromeChain = run.catch(() => {})
  return run
}

class CdpSession {
  constructor(ws) {
    this.ws = ws
    this.nextId = 1
    this.pending = new Map()
    this.listeners = new Map()
    ws.on('message', data => {
      let msg
      try { msg = JSON.parse(data.toString()) } catch { return }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject, timer } = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        clearTimeout(timer)
        if (msg.error) reject(new Error(msg.error.message || 'CDP 调用失败'))
        else resolve(msg.result || {})
        return
      }
      if (msg.method) {
        for (const cb of this.listeners.get(`${msg.sessionId || ''}:${msg.method}`) || []) {
          try { cb(msg.params || {}) } catch { /* ignore */ }
        }
      }
    })
  }
  on(sessionId, method, cb) {
    const key = `${sessionId || ''}:${method}`
    if (!this.listeners.has(key)) this.listeners.set(key, [])
    this.listeners.get(key).push(cb)
  }
  send(method, params = {}, sessionId, timeoutMs = 30000) {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`浏览器指令超时：${method}`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      try { this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })) } catch (e) { clearTimeout(timer); this.pending.delete(id); reject(e) }
    })
  }
  close() {
    for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(new Error('浏览器连接已关闭')) }
    this.pending.clear()
    try { this.ws.close() } catch { /* ignore */ }
  }
}

function connectWs(url, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { perMessageDeflate: false, maxPayload: 64 * 1024 * 1024 })
    const timer = setTimeout(() => { try { ws.terminate() } catch {} ; reject(new Error('连接浏览器调试端口超时')) }, timeoutMs)
    ws.once('open', () => { clearTimeout(timer); resolve(ws) })
    ws.once('error', err => { clearTimeout(timer); reject(err) })
  })
}

function launchBrowser(options = {}) {
  const bin = findChromeBinary()
  const persistentDir = options.userDataDir || ''
  const dir = persistentDir || fs.mkdtempSync(path.join(os.tmpdir(), 'bp-link-chrome-'))
  fs.mkdirSync(dir, { recursive: true })
  const args = [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--disable-extensions', '--disable-sync', '--disable-dev-shm-usage',
    '--remote-debugging-port=0', '--window-size=1360,960', `--user-data-dir=${dir}`, `--user-agent=${CHROME_UA}`,
    'about:blank'
  ]
  const proc = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'] })
  return new Promise((resolve, reject) => {
    let settled = false
    let stderrTail = ''
    const timer = setTimeout(() => fail(new Error('启动无头浏览器超时')), options.launchTimeout || 15000)
    const fail = err => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try { proc.kill('SIGKILL') } catch { /* ignore */ }
      if (!persistentDir) { try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ } }
      reject(err)
    }
    proc.stderr.on('data', chunk => {
      stderrTail = (stderrTail + chunk.toString()).slice(-16000)
      const m = stderrTail.match(/DevTools listening on (ws:\/\/\S+)/)
      if (m && !settled) {
        settled = true
        clearTimeout(timer)
        resolve({ proc, wsUrl: m[1], dir, persistent: Boolean(persistentDir) })
      }
    })
    proc.on('exit', code => fail(new Error(`无头浏览器提前退出（code=${code}）：${stderrTail.slice(-300)}`)))
  })
}

async function closeBrowserInstance(instance) {
  const { proc, dir, persistent } = instance
  try { proc.kill('SIGKILL') } catch { /* ignore */ }
  await new Promise(r => setTimeout(r, 120))
  if (!persistent) { try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ } }
}

async function withChromePage(url, fn, options = {}) {
  const run = async () => {
    const instance = await launchBrowser(options)
    let cdp = null
    let targetId = ''
    try {
      const ws = await connectWs(instance.wsUrl)
      cdp = new CdpSession(ws)
      const created = await cdp.send('Target.createTarget', { url: 'about:blank' })
      targetId = created.targetId
      const attached = await cdp.send('Target.attachToTarget', { targetId, flatten: true })
      const sessionId = attached.sessionId
      await cdp.send('Page.enable', {}, sessionId)
      await cdp.send('Runtime.enable', {}, sessionId).catch(() => {})

      const evaluate = async expression => {
        const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId, options.evalTimeout || 25000)
        if (r.exceptionDetails) {
          const ex = r.exceptionDetails.exception?.description || r.exceptionDetails.text || '脚本执行异常'
          throw new Error(String(ex).split('\n').slice(0, 4).join(' '))
        }
        return r.result?.value
      }

      const navTimeout = options.navTimeout || 20000
      const navErr = await new Promise(resolve => {
        let done = false
        const finish = err => { if (!done) { done = true; clearTimeout(timer); resolve(err || null) } }
        const timer = setTimeout(() => finish(null), navTimeout)
        cdp.on(sessionId, 'Page.loadEventFired', () => finish(null))
        cdp.send('Page.navigate', { url }, sessionId).then(res => {
          if (res.errorText && !/ERR_ABORTED/.test(res.errorText)) finish(new Error(`页面加载失败：${res.errorText}`))
        }).catch(err => finish(err))
      })

      const api = { evaluate, cdp, sessionId }
      if (navErr && options.strictNav !== false) throw navErr
      return await fn(api)
    } finally {
      if (cdp) {
        try { if (targetId) await Promise.race([cdp.send('Target.closeTarget', { targetId }), new Promise(r => setTimeout(r, 1500))]) } catch { /* ignore */ }
        cdp.close()
      }
      await closeBrowserInstance(instance)
    }
  }
  return enqueueChrome(run)
}

async function pollScriptInPage(api, script, options = {}) {
  const timeoutMs = options.timeoutMs || 22000
  const interval = options.interval || 800
  const started = Date.now()
  let lastValue = null
  let lastErr = null
  while (Date.now() - started < timeoutMs) {
    try {
      const v = await api.evaluate(script)
      lastValue = v
      lastErr = null
      if (isNonEmptyResult(v)) return { ok: true, value: v, timedOut: false }
    } catch (e) {
      lastErr = e
      if (!/Execution context was destroyed|Inspected target navigated|Cannot find context/i.test(String(e?.message || e))) {
        throw new Error(`自定义脚本执行报错：${String(e?.message || e).slice(0, 400)}`)
      }
    }
    await new Promise(r => setTimeout(r, interval))
  }
  return { ok: false, value: lastValue, error: lastErr ? String(lastErr.message || lastErr) : '', timedOut: true }
}

async function runScriptOnUrl(url, script, options = {}) {
  return withChromePage(url, async api => {
    const r = await pollScriptInPage(api, script, options)
    const page = await api.evaluate('({ url: location.href, title: document.title, login: Boolean(document.querySelector("input[type=password]")) })').catch(() => ({}))
    if (!r.ok) {
      const err = new Error(r.error
        ? `自定义脚本执行报错：${String(r.error).slice(0, 300)}`
        : `自定义脚本在限时内未返回非空结果（最后返回：${JSON.stringify(r.value ?? null)?.slice(0, 200)}）。可先调 submission_inspect_page 查看页面结构后调整脚本。`)
      err.lastValue = r.value
      err.page = page
      throw err
    }
    return { ...r, page }
  }, options)
}

function pageSummaryScript(maxChars) {
  return `(() => {
  const clean = s => String(s || '').replace(/\\s+/g, ' ').trim()
  const vis = el => !!(el && (el.innerText || el.textContent || '').trim() && el.getClientRects().length)
  const info = el => {
    const id = el.id ? '#' + el.id : ''
    const cls = [...(el.classList || [])].slice(0, 2).map(c => '.' + c).join('')
    return { tag: el.tagName.toLowerCase() + id + cls, text: clean(el.innerText || el.textContent).slice(0, 90) }
  };
  const headings = [...document.querySelectorAll('h1,h2,h3,[role="heading"]')].filter(vis).slice(0, 25).map(info);
  const tables = [...document.querySelectorAll('table')].slice(0, 5).map(t => ({
    selector: info(t).tag,
    headers: [...t.querySelectorAll('thead th, thead td, tr:first-child th')].map(c => clean(c.innerText || c.textContent)).slice(0, 12),
    rows: [...t.querySelectorAll('tbody tr, tr')].filter(r => r.querySelector('td')).slice(0, 4).map(r => [...r.querySelectorAll('td,th')].map(c => clean(c.innerText || c.textContent).slice(0, 80)).slice(0, 12))
  })).filter(t => t.headers.length || t.rows.length);
  const fields = [];
  for (const tr of document.querySelectorAll('tr')) {
    if (fields.length >= 30) break;
    if (tr.closest('thead')) continue;
    const cells = [...tr.children].filter(c => ['TD','TH'].includes(c.tagName));
    if (cells.length === 2) { const a = clean(cells[0].innerText), b = clean(cells[1].innerText); if (a && a.length < 50) fields.push(a.slice(0, 40) + ' => ' + b.slice(0, 120)) }
  }
  for (const dl of document.querySelectorAll('dl')) {
    const dts = [...dl.querySelectorAll('dt')], dds = [...dl.querySelectorAll('dd')];
    for (let i = 0; i < Math.min(dts.length, dds.length, 15) && fields.length < 45; i++) fields.push(clean(dts[i].innerText) + ' => ' + clean(dds[i].innerText));
  }
  const domHints = [...document.querySelectorAll('[id],[data-testid],[data-label],h1,h2,h3,article,[class*="status"],[class*="Status"],[class*="title"]')]
    .filter(vis).slice(0, 80).map(info);
  const links = [...document.querySelectorAll('a[href]')].filter(vis).slice(0, 35).map(a => ({ text: clean(a.innerText).slice(0, 60), href: a.href }));
  return {
    url: location.href, title: document.title,
    text: clean(document.body?.innerText).slice(0, ${maxChars}),
    hasPassword: Boolean(document.querySelector('input[type="password"]')),
    headings, tables, fields, domHints, links
  };
})()`
}

async function inspectPage(url, options = {}) {
  const maxChars = Math.max(1000, Math.min(20000, Number(options.maxChars) || 8000))
  return withChromePage(url, async api => {
    if (options.script) {
      const r = await pollScriptInPage(api, options.script, { timeoutMs: options.timeoutMs || 20000 })
      const page = await api.evaluate('({ url: location.href, title: document.title, login: Boolean(document.querySelector("input[type=password]")) })').catch(() => ({}))
      return {
        ok: r.ok, url, finalUrl: page.url || '', title: page.title || '', loginWall: Boolean(page.login),
        result: r.value ?? null,
        ...(r.ok ? {} : { error: r.error ? `脚本执行报错：${String(r.error).slice(0, 400)}` : '脚本在限时内返回空结果', hint: '根据页面结构修改脚本；用 (() => ({ title, venue, number, status, detail, date }))() 返回字段' })
      }
    }
    const summaryExpr = pageSummaryScript(maxChars)
    const summary = await api.evaluate(summaryExpr)
    return {
      ok: true,
      ...summary,
      loginWall: Boolean(summary?.hasPassword),
      scriptHint: '阅读 text/tables/fields/domHints 后，编写在页面上下文执行的 JS 表达式（如 (() => { ...; return { title, venue, number, status: "Under Review", date: "2026-10-14" } })()）。可先带 script 参数再次调用本工具试跑，确认 result 正确后用 submission_add_link(url, script) 或 submission_save(id, extractScript) 保存；status 可直接给 pending/accepted/rejected/withdrawn 或状态文字。'
    }
  }, options)
}

function linkIdForUrl(href) {
  return 'Link|' + createHash('sha1').update(href).digest('hex').slice(0, 20)
}

module.exports = {
  CHROME_UA,
  STATUS_ENUM,
  classify,
  toIsoDate,
  ensureSubmissionColumns,
  decodeHtmlBuffer,
  parseEditorialHtml,
  normalizeExtracted,
  findChromeBinary,
  withChromePage,
  runScriptOnUrl,
  inspectPage,
  linkIdForUrl
}
