'use strict'
const { BrowserWindow, session, shell } = require('electron')
const portals = require('./submission-portals')
const { ensureSubmissionColumns, normalizeExtracted } = require('./submission-custom-link')

const PARTITION = 'persist:submissions'
const CHROME_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const AUTO_SYNC_MS = 60 * 60 * 1000

const PLATFORMS = [
  { id: 'OpenReview', name: 'OpenReview', kind: '会议投稿', url: 'https://openreview.net/', domains: ['openreview.net'] },
  { id: 'IEEE', name: 'IEEE Research Exchange', kind: '期刊投稿', url: 'https://ieee.submission.researchexchange.com/submission/dashboard?userRole=all', domains: ['researchexchange.com', 'ieee.org'] },
  { id: 'Elsevier', name: 'Elsevier', kind: '稿件追踪', url: 'https://track.authorhub.elsevier.com/', domains: ['authorhub.elsevier.com', 'elsevier.com'], linkOnly: true },
  { id: 'Springer Nature', name: 'Springer Nature', kind: '期刊投稿', url: 'https://link.springernature.com/home', domains: ['springernature.com'], experimental: true },
  { id: 'Editorial Express', name: 'Editorial Express', kind: '状态链接', url: 'https://editorialexpress.com/', domains: ['editorialexpress.com'], linkOnly: true },
  { id: 'Editorial Manager', name: 'Editorial Manager', kind: '期刊投稿', url: 'https://www.editorialmanager.com/', domains: ['editorialmanager.com'], multiSite: true },
  { id: 'ScholarOne', name: 'ScholarOne', kind: '期刊投稿', url: 'https://mc.manuscriptcentral.com/', domains: ['manuscriptcentral.com'], multiSite: true }
]

const ABS_BY_JOURNAL = {
  'journal of finance': '4*', 'journal of financial economics': '4*', 'review of financial studies': '4*',
  'management science': '4*', 'journal of financial and quantitative analysis': '4', 'review of finance': '4',
  'review of asset pricing studies': '3', 'journal of banking & finance': '3', 'journal of corporate finance': '3',
  'annals of operations research': '3', 'ecological economics': '3', 'journal of accounting and economics': '4*',
  'journal of monetary economics': '4', 'economic journal': '4', 'review of economics and statistics': '4*'
}

// Author Main Menu：作者文件夹链接与计数；未登录时会跳到登录页或没有菜单项。
const EM_MENU = String.raw`(() => {
  const clean = s => String(s || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim()
  // 作者菜单在 Default.aspx 的 #content iframe 里（同源，可直接读 contentDocument）
  const pickDoc = () => {
    try {
      const frames = [...document.querySelectorAll('iframe')].map(f => f.id || f.name)
      const f = document.getElementById('content') || document.querySelector('iframe[name="content"]')
      const d = f && f.contentDocument
      if (d && d.body && d.querySelectorAll('a[href]').length) return d
    } catch (e) {}
    return document
  }
  const doc = pickDoc()
  const text = clean(doc.body ? doc.body.innerText : '')
  const folders = []
  for (const link of doc.querySelectorAll('a[href]')) {
    const label = clean(link.textContent)
    const href = link.getAttribute('href') || ''
    if (!label || !/\.asp/i.test(href) || !/submission|revision/i.test(label)) continue
    let count = 0
    let countText = ''
    let sib = link.nextElementSibling
    for (let k = 0; sib && k < 3; k += 1, sib = sib.nextElementSibling) {
      if (sib.tagName === 'A') break
      const t = clean(sib.textContent)
      if (sib.classList && sib.classList.contains('count')) { countText = t; break }
      if (/^\(\d+\)$/.test(t)) { countText = t; break }
    }
    if (!countText) {
      const holder = link.parentElement
      if (holder && holder.querySelectorAll('a[href]').length === 1) {
        const el = holder.querySelector('.count')
        if (el) countText = clean(el.textContent)
      }
    }
    const m = countText.match(/\((\d+)\)/)
    if (m) count = Number(m[1])
    folders.push({ label, url: href, count })
  }
  const topText = clean(document.body ? document.body.innerText : '')
  const loggedIn = /Logout/i.test(topText) || /Logout/i.test(text) || folders.length > 0
  return JSON.stringify({ loggedIn, folders, frame: doc === document ? 'top' : 'content' })
})()`

const S1_READ = String.raw`(() => {
  const clean = s => String(s || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim()
  const plain = el => {
    if (!el) return ''
    const copy = el.cloneNode(true)
    copy.querySelectorAll('a,script,style').forEach(n => n.remove())
    copy.querySelectorAll('nobr').forEach(n => { if (/^[A-Za-z-]{2,8}:\s*/.test(clean(n.textContent))) n.remove() })
    return clean(copy.textContent)
  }
  if (document.querySelector('input[type=password], input[type=PASSWORD]')) return JSON.stringify({ kind: 'login' })
  const table = document.getElementById('authorDashboardQueue')
  if (table) {
    const rows = []
    for (const tr of table.querySelectorAll('tr')) {
      const cells = {}
      for (const td of tr.querySelectorAll('td')) {
        const label = (td.getAttribute('data-label') || '').toLowerCase()
        if (label) cells[label] = td
      }
      if (!cells.id) continue
      const id = clean(cells.id.textContent).replace(/\s*\(.*$/, '')
      const title = plain(cells.title)
      if (!id || !title) continue
      const status = plain(cells.status).replace(/Contact Journal.*$/i, '').trim()
      rows.push({ id, title, status, created: clean(cells.created ? cells.created.textContent : ''), submitted: clean(cells.submitted ? cells.submitted.textContent : ''), decisioned: clean(cells.decisioned ? cells.decisioned.textContent : '') })
    }
    return JSON.stringify({ kind: 'dashboard', rows })
  }
  const link = [...document.querySelectorAll('a')].find(a => /AUTHOR_VIEW_MANUSCRIPTS/.test(a.getAttribute('href') || ''))
  if (link) { try { link.click() } catch (e) {} ; return JSON.stringify({ kind: 'opening' }) }
  return JSON.stringify({ kind: 'home', title: document.title || '', text: clean(document.body ? document.body.innerText : '').slice(0, 240) })
})()`


function mergeScholarOneRows(groups) {
  const chosen = new Map()
  const decisionScore = row => /reject|declin|accept|withdraw|decision/i.test(String(row.status || '')) ? 10 : 0
  for (const group of groups || []) {
    const queueWeight = /decision|reject|complete|withdraw|closed|history/i.test(String(group.label || '')) ? 4 : 0
    for (const row of group.rows || []) {
      if (!row || !row.id) continue
      const score = decisionScore(row) + queueWeight
      const previous = chosen.get(row.id)
      if (!previous || score > previous.score) chosen.set(row.id, { row, score })
    }
  }
  return [...chosen.values()].map(item => item.row)
}

const S1_STATE = String.raw`(() => {
  const clean = s => String(s || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim()
  const plain = el => {
    if (!el) return ''
    const copy = el.cloneNode(true)
    copy.querySelectorAll('a,script,style').forEach(n => n.remove())
    return clean(copy.textContent)
  }
  if (document.querySelector('input[type=password], input[type=PASSWORD]')) return JSON.stringify({ kind: 'login' })
  const current = [...document.querySelectorAll('input[name="MS_LIST_TO_DISPLAY"]')].map(el => el.value).find(v => v !== undefined) || ''
  const queues = []
  const seen = new Set()
  const skip = /draft|unsubmitted|e-?mail|incomplete|invited|invitation|new submission|instruction/i
  for (const a of document.querySelectorAll('a[href*="MS_LIST_TO_DISPLAY"]')) {
    const href = a.getAttribute('href') || ''
    const value = (href.match(/MS_LIST_TO_DISPLAY'\s*,\s*'?([^'")]+)'?/) || href.match(/MS_LIST_TO_DISPLAY=([^&#"']+)/) || [])[1]
    if (!value || seen.has(value)) continue
    seen.add(value)
    const label = clean(a.textContent).replace(/^\d+\s+/, '')
    if (!skip.test(label)) queues.push({ value: String(value), label: label || value })
  }
  const table = document.getElementById('authorDashboardQueue')
  if (table) {
    const bodyRows = [...(table.querySelectorAll('tbody tr').length ? table.querySelectorAll('tbody tr') : table.querySelectorAll('tr'))]
    const isMain = tr => Boolean(tr.querySelector('td[data-label="ID"], td[data-label="id"]'))
    const cellByLabel = (tr, name) => [...tr.querySelectorAll('td')].find(td => (td.getAttribute('data-label') || '').toLowerCase() === name)
    const rows = []
    for (let i = 0; i < bodyRows.length; i += 1) {
      const tr = bodyRows[i]
      if (!isMain(tr)) continue
      const id = clean(cellByLabel(tr, 'id')?.textContent || '').replace(/\s*\(.*$/, '')
      const title = plain(cellByLabel(tr, 'title'))
      if (!id || !title) continue
      const statusLines = []
      for (let j = i + 1; j < bodyRows.length && !isMain(bodyRows[j]); j += 1) {
        for (const el of bodyRows[j].querySelectorAll('.pagecontents')) {
          const value = clean(el.textContent)
          if (value && !statusLines.includes(value)) statusLines.push(value)
        }
      }
      const fallback = plain(cellByLabel(tr, 'status')).replace(/Contact Journal/gi, '')
      const status = (statusLines.length ? statusLines.join(' / ') : clean(fallback)) || ''
      rows.push({ id, title, status, created: clean(cellByLabel(tr, 'created')?.textContent || ''), submitted: clean(cellByLabel(tr, 'submitted')?.textContent || ''), decisioned: clean(cellByLabel(tr, 'decisioned')?.textContent || '') })
    }
    const signature = rows.map(r => r.id + ':' + r.status).join('|')
    return JSON.stringify({ kind: 'dashboard', current, signature, queues, rows })
  }
  return JSON.stringify({ kind: 'menu', current, queues })
})()`

const SOURCE_LABELS = {
  OpenReview: 'OpenReview',
  IEEE: 'IEEE',
  Elsevier: 'Elsevier',
  'Springer Nature': 'Springer Nature',
  'Editorial Express': 'Editorial Express',
  'Editorial Manager': 'Editorial Manager'
}

const EM_JOURNALS = {
  jbf: 'Journal of Banking & Finance', jfqa: 'Journal of Financial and Quantitative Analysis',
  jf: 'Journal of Finance', rfs: 'Review of Financial Studies', jfe: 'Journal of Financial Economics',
  rf: 'Review of Finance', jcf: 'Journal of Corporate Finance', ms: 'Management Science'
}

// Editorial Manager 每个期刊一个站点（editorialmanager.com/<code>/），登录窗口和读者都按 code 定位。
function normalizeEMSite(input) {
  const raw = String(input || '').trim()
  if (!raw) return ''
  if (/^[a-z0-9-]+$/i.test(raw)) return raw.toLowerCase()
  try {
    const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`)
    if (!/(^|\.)editorialmanager\.com$/i.test(url.hostname)) return ''
    const code = url.pathname.split('/').filter(Boolean)[0] || ''
    return /^[a-z0-9-]+$/i.test(code) ? code.toLowerCase() : ''
  } catch { return '' }
}

function normalizeS1Site(input) {
  const raw = String(input || '').trim()
  if (!raw) return ''
  if (/^[a-z0-9-]+$/i.test(raw)) return raw.toLowerCase()
  try {
    const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`)
    if (!/(^|\.)manuscriptcentral\.com$/i.test(url.hostname)) return ''
    const code = url.pathname.split('/').filter(Boolean)[0] || ''
    return /^[a-z0-9-]+$/i.test(code) ? code.toLowerCase() : ''
  } catch { return '' }
}

const SCHOLARONE_JOURNALS = {
  ms: 'Management Science', mnsc: 'Management Science', opre: 'Operations Research',
  isre: 'Information Systems Research', mksc: 'Marketing Science', ijoc: 'INFORMS Journal on Computing',
  decsci: 'Decision Sciences', pom: 'Production and Operations Management'
}

function parseEMDate(value) {
  const text = String(value || '').trim()
  const months = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 }
  let day = '', monthName = '', year = ''
  let match = text.match(/^(\d{1,2})[\s-]([A-Za-z]{3,9})[\s-](\d{4})$/)
  if (match) { [, day, monthName, year] = match }
  else if ((match = text.match(/^([A-Za-z]{3,9})\s+(\d{1,2}),\s+(\d{4})$/))) { [, monthName, day, year] = match }
  const month = months[monthName.slice(0, 3).toLowerCase()]
  if (!month || !day || !year) return ''
  return `${year}-${String(month).padStart(2, '0')}-${String(Number(day)).padStart(2, '0')}`
}


// 在 Editorial Manager 的作者页（auth_pendSubmissions.asp / auth_compSubmissions.asp）里读稿件表。
const EM_TABLE = String.raw`(() => {
  const clean = s => String(s || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim()
  const pickDoc = () => {
    try {
      const f = document.getElementById('content') || document.querySelector('iframe[name="content"]')
      const d = f && f.contentDocument
      if (d && d.body) {
        const t = d.querySelector('table#datatable') || [...d.querySelectorAll('table')].find(x => /Manuscript Number/i.test(x.innerText || ''))
        if (t) return d
      }
    } catch (e) {}
    return document
  }
  const doc = pickDoc()
  const tables = [...doc.querySelectorAll('table')]
  const table = doc.querySelector('table#datatable') || tables.find(t => /Manuscript Number/i.test(t.innerText || '') && /Current Status/i.test(t.innerText || ''))
  if (!table) return ''
  const heads = [...table.querySelectorAll('thead th, thead td')].map(th => clean(th.innerText))
  if (!heads.some(h => /Manuscript Number/i.test(h))) return ''
  const col = name => {
    const exact = heads.findIndex(h => h.toLowerCase() === name.toLowerCase())
    return exact >= 0 ? exact : heads.findIndex(h => new RegExp(name, 'i').test(h))
  }
  const iNum = col('Manuscript Number'), iTitle = col('Title'), iInit = col('Initial Date Submitted'), iStatusDate = col('Status Date'), iStatus = col('Current Status'), iFinal = col('Final Disposition')
  const rows = [...table.querySelectorAll('tbody tr, tr')].map(tr => [...tr.querySelectorAll('td')].map(td => clean(td.innerText))).filter(cells => cells.length >= 4)
  const out = []
  for (const cells of rows) {
    const number = iNum >= 0 ? cells[iNum] : ''
    const title = iTitle >= 0 ? cells[iTitle] : ''
    if (!number || !title) continue
    out.push({
      number, title,
      submitted: iInit >= 0 ? cells[iInit] || '' : '',
      statusDate: iStatusDate >= 0 ? cells[iStatusDate] || '' : '',
      status: iStatus >= 0 ? cells[iStatus] || '' : '',
      final: iFinal >= 0 ? cells[iFinal] || '' : ''
    })
  }
  const pages = Math.max(1, ...[...doc.querySelectorAll('a[href*="currentPage="]')].map(a => Number(((a.getAttribute('href') || '').match(/currentPage=(\d+)/) || [])[1] || 0)).filter(Boolean))
  return JSON.stringify({ rows: out, pages: Math.min(pages, 10) })
})()`

function nowMs() { return Date.now() }

function classify(statusText) {
  const t = String(statusText || '').toLowerCase()
  if (/withdraw/.test(t)) return 'withdrawn'
  if (/desk.?reject|reject|declin/.test(t)) return 'rejected'
  if (/accept|published|in production|conditionally accept/.test(t)) return 'accepted'
  return 'pending'
}

function absFor(venue) {
  return ABS_BY_JOURNAL[String(venue || '').toLowerCase()] || ''
}

function venueFromConsole(consoleID) {
  const parts = String(consoleID || '').replace(/\/Authors$/i, '').split('/').filter(Boolean)
  if (!parts.length) return 'OpenReview'
  const year = parts.find(part => /^\d{4}$/.test(part))
  const head = parts[0].replace(/\.(cc|org|com|edu)$/i, '')
  if (year) {
    const middle = parts.slice(1, parts.indexOf(year)).filter(part => !/^conference$/i.test(part))
    const tail = parts[parts.indexOf(year) + 1]
    const extra = tail && !/^conference$/i.test(tail) ? ` ${tail}` : ''
    return [head.toUpperCase() === 'ACL' ? 'ACL' : head, ...middle.map(part => part.toUpperCase()), year, extra.trim()].filter(Boolean).join(' ').replace(/\s+/g, ' ')
  }
  return parts.join(' ')
}

function parseDate(value) {
  if (!value) return ''
  const text = String(value).trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text
  const date = new Date(text)
  if (Number.isNaN(date.getTime())) return ''
  const pad = n => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

class SubmissionService {
  constructor(database, options = {}) {
    this.db = database.db
    this.getWindow = options.getWindow || (() => null)
    this.onChanged = options.onChanged || (() => {})
    this.userData = options.userData || ''
    this.loginWindows = new Map()
    this.chains = new Map()
    this.init()
  }

  /* ── 会话 cookie 持久化：session cookie 写回持久分区，避免手工重建丢域属性/上下文 ── */
  async persistCookies() {
    try {
      const ses = session.fromPartition(PARTITION)
      const cookies = await ses.cookies.get({})
      const expiry = Math.floor(Date.now() / 1000) + 30 * 86400
      for (const cookie of cookies) {
        if (cookie.expirationDate) continue
        const domain = String(cookie.domain || '')
        const bare = domain.replace(/^\./, '')
        if (!PLATFORMS.some(p => p.domains.some(d => bare === d || bare.endsWith('.' + d)))) continue
        const options = {
          url: `https://${bare}${cookie.path || '/'}`,
          name: cookie.name, value: cookie.value, path: cookie.path || '/',
          secure: Boolean(cookie.secure), httpOnly: Boolean(cookie.httpOnly),
          sameSite: ['no_restriction', 'lax', 'strict'].includes(cookie.sameSite) ? cookie.sameSite : 'unspecified',
          expirationDate: expiry
        }
        if (domain.startsWith('.')) options.domain = domain
        try { await ses.cookies.set(options) } catch { /* ignore */ }
      }
      await ses.flushStorageData()
    } catch { /* ignore */ }
  }

  init() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS submissions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT '',
        venue TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending',
        number TEXT NOT NULL DEFAULT '',
        detail TEXT NOT NULL DEFAULT '',
        roles_json TEXT NOT NULL DEFAULT '[]',
        date TEXT NOT NULL DEFAULT '',
        note TEXT NOT NULL DEFAULT '',
        abs TEXT NOT NULL DEFAULT '',
        status_url TEXT NOT NULL DEFAULT '',
        project_id INTEGER,
        raw_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS submission_accounts (
        platform TEXT PRIMARY KEY,
        account TEXT NOT NULL DEFAULT '',
        connected INTEGER NOT NULL DEFAULT 0,
        synced_at INTEGER,
        error TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_submissions_project ON submissions(project_id);
    `)
    ensureSubmissionColumns(this.db)
  }

  row(r) {
    if (!r) return null
    return {
      id: r.id, title: r.title, venue: r.venue, source: r.source, status: r.status, number: r.number,
      detail: r.detail, roles: JSON.parse(r.roles_json || '[]'), date: r.date, note: r.note, abs: r.abs,
      statusUrl: r.status_url, extractScript: r.extract_script || '', projectId: r.project_id || null, updatedAt: r.updated_at
    }
  }

  submissions() {
    return this.db.prepare('SELECT * FROM submissions ORDER BY updated_at DESC').all().map(row => this.row(row))
  }

  accounts() {
    const rows = this.db.prepare('SELECT * FROM submission_accounts').all()
    const map = new Map(rows.map(row => [row.platform, row]))
    const counts = new Map()
    for (const row of this.db.prepare('SELECT source, COUNT(*) AS n FROM submissions GROUP BY source').all()) counts.set(row.source, row.n)
    return PLATFORMS.map(platform => {
      const row = map.get(platform.id)
      return {
        id: platform.id, name: platform.name, kind: platform.kind, url: platform.url,
        linkOnly: Boolean(platform.linkOnly), experimental: Boolean(platform.experimental), multiSite: Boolean(platform.multiSite),
        connected: Boolean(row?.connected), account: row?.account || '', syncedAt: row?.synced_at || 0,
        error: row?.error || '', count: counts.get(platform.id) || 0
      }
    })
  }

  list() {
    const last = this.db.prepare('SELECT MAX(synced_at) AS at FROM submission_accounts').get()
    return { submissions: this.submissions(), accounts: this.accounts(), lastSync: last?.at || 0 }
  }

  emit() {
    try { this.onChanged() } catch { /* ignore */ }
  }

  save(patch = {}) {
    const id = String(patch.id || '')
    const existing = this.db.prepare('SELECT * FROM submissions WHERE id = ?').get(id)
    if (!existing) throw new Error('投稿记录不存在')
    const fields = {
      title: patch.title !== undefined ? String(patch.title).trim().slice(0, 500) : existing.title,
      venue: patch.venue !== undefined ? String(patch.venue).trim().slice(0, 200) : existing.venue,
      number: patch.number !== undefined ? String(patch.number).trim().slice(0, 80) : existing.number,
      abs: patch.abs !== undefined ? String(patch.abs).trim().slice(0, 4) : existing.abs,
      note: patch.note !== undefined ? String(patch.note).slice(0, 2000) : existing.note,
      extract_script: patch.extractScript !== undefined ? String(patch.extractScript || '').slice(0, 20000) : (existing.extract_script || ''),
      title_manual: patch.title !== undefined && String(patch.title).trim() ? 1 : (existing.title_manual || 0),
      project_id: patch.projectId !== undefined ? (patch.projectId ? Number(patch.projectId) : null) : existing.project_id
    }
    this.db.prepare(`UPDATE submissions SET title = ?, venue = ?, number = ?, abs = ?, note = ?, extract_script = ?, title_manual = ?, project_id = ?, updated_at = ? WHERE id = ?`)
      .run(fields.title, fields.venue, fields.number, fields.abs, fields.note, fields.extract_script, fields.title_manual, fields.project_id, nowMs(), id)
    this.emit()
    return this.row(this.db.prepare('SELECT * FROM submissions WHERE id = ?').get(id))
  }

  remove(id) {
    this.db.prepare('DELETE FROM submissions WHERE id = ?').run(String(id || ''))
    this.emit()
    return true
  }

  upsert(sub) {
    const existing = this.db.prepare('SELECT * FROM submissions WHERE id = ?').get(sub.id)
    const now = nowMs()
    const venue = sub.venue || existing?.venue || ''
    const detail = sub.detail || existing?.detail || ''
    const abs = existing?.abs || sub.abs || absFor(venue)
    this.db.prepare(`
      INSERT INTO submissions (id, title, venue, source, status, number, detail, roles_json, date, note, abs, status_url, project_id, raw_json, created_at, updated_at)
      VALUES (@id, @title, @venue, @source, @status, @number, @detail, @roles_json, @date, @note, @abs, @status_url, @project_id, @raw_json, @created_at, @updated_at)
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title, venue = excluded.venue, source = excluded.source, status = excluded.status,
        number = excluded.number, detail = excluded.detail, roles_json = excluded.roles_json,
        date = excluded.date, abs = excluded.abs, status_url = excluded.status_url,
        project_id = COALESCE(excluded.project_id, submissions.project_id),
        raw_json = excluded.raw_json, updated_at = excluded.updated_at
    `).run({
      id: sub.id, title: existing?.title_manual ? existing.title : (sub.title || existing?.title || ''), venue,
      source: sub.source || existing?.source || '', status: sub.status || 'pending',
      number: sub.number || existing?.number || '', detail, roles_json: JSON.stringify(sub.roles || []),
      date: sub.date || existing?.date || '', note: existing?.note || '',
      abs, status_url: sub.statusUrl || existing?.status_url || '',
      project_id: sub.projectId ?? existing?.project_id ?? null,
      raw_json: JSON.stringify(sub.raw || {}), created_at: existing?.created_at || now, updated_at: now
    })
  }

  /* ── links（Elsevier track / Editorial Express 状态页） ── */
  parseLink(rawUrl) {
    let url
    try { url = new URL(String(rawUrl || '').trim()) } catch { throw new Error('无效的链接') }
    if (!/^https:$/.test(url.protocol)) throw new Error('只支持 https 链接')
    if (/(^|\.)editorialexpress\.com$/i.test(url.hostname) && /e-checksub/i.test(url.pathname)) {
      const manuscript = url.searchParams.get('manuscript') || ''
      const dbase = (url.searchParams.get('dbase') || '').toLowerCase()
      if (!manuscript) throw new Error('状态链接缺少 manuscript 参数')
      const venue = { raps: 'Review of Asset Pricing Studies', jf: 'Journal of Finance', rfs: 'Review of Financial Studies', jfe: 'Journal of Financial Economics', jfqa: 'Journal of Financial and Quantitative Analysis', rf: 'Review of Finance' }[dbase] || (dbase ? dbase.toUpperCase() : '')
      return { source: 'Editorial Express', id: `Editorial Express|${dbase}|${manuscript}`, number: manuscript, venue, url: url.href }
    }
    if (/(^|\.)authorhub\.elsevier\.com$/i.test(url.hostname)) {
      const uuid = url.searchParams.get('uuid') || ''
      if (!uuid) throw new Error('Elsevier 追踪链接缺少 uuid 参数')
      return { source: 'Elsevier', id: `Elsevier|${uuid}`, number: '', venue: '', url: url.href }
    }
    throw new Error('仅支持 Editorial Express 状态链接（e-checksub）与 Elsevier Track your submission 链接')
  }

  addLink(rawUrl, projectId = null) {
    const parsed = this.parseLink(rawUrl)
    const existing = this.db.prepare('SELECT * FROM submissions WHERE id = ?').get(parsed.id)
    this.upsert({
      id: parsed.id, title: existing?.title || `${parsed.venue || parsed.source} 投稿 ${parsed.number || ''}`.trim(), venue: parsed.venue, source: parsed.source,
      status: existing?.status || 'pending', number: parsed.number, statusUrl: parsed.url, projectId
    })
    const row = this.db.prepare('SELECT * FROM submissions WHERE id = ?').get(parsed.id)
    this.emit()
    this.fetchLinkById(parsed.id).then(() => this.emit()).catch(() => {})
    return this.row(row)
  }

  /* ── account login / logout ─────────────────────────── */
  async cookieCount(platform) {
    const cookies = await session.fromPartition(PARTITION).cookies.get({})
    return cookies.filter(cookie => platform.domains.some(domain => cookie.domain.replace(/^\./, '').endsWith(domain))).length
  }

  async login(platformId, site) {
    const platform = PLATFORMS.find(item => item.id === platformId)
    if (!platform) throw new Error('未知的投稿平台')
    if (platform.linkOnly) throw new Error('该平台通过粘贴状态链接录入')
    let targetUrl = platform.url
    let emSite = ''
    if (platform.multiSite) {
      if (platform.id === 'ScholarOne') {
        emSite = normalizeS1Site(site)
        if (!emSite) throw new Error('请填写 ScholarOne 的期刊代码（如 ms，或粘贴期刊站点链接）')
        targetUrl = `https://mc.manuscriptcentral.com/${emSite}`
      } else {
        emSite = normalizeEMSite(site)
        if (!emSite) throw new Error('请填写 Editorial Manager 的期刊代码（如 jbf，或粘贴期刊站点链接）')
        targetUrl = `https://www.editorialmanager.com/${emSite}/default.aspx`
      }
    }
    const windowKey = emSite ? `${platformId}:${emSite}` : platformId
    const existing = this.loginWindows.get(windowKey)
    if (existing && !existing.isDestroyed()) { existing.show(); existing.focus(); return { opened: true } }
    const win = new BrowserWindow({
      width: 1040, height: 780, title: `登录 ${platform.name}${emSite ? ' · ' + emSite : ''} — 登录后关闭窗口即可自动读取`,
      parent: this.getWindow() || undefined,
      webPreferences: { partition: PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false }
    })
    win.webContents.setUserAgent(CHROME_UA)
    this.loginWindows.set(windowKey, win)
    win.loadURL(targetUrl).catch(() => {})
    if (platform.id === 'ScholarOne') {
      let verified = false
      let reading = false
      let doneReading = false
      let allowClose = false
      win.on('close', event => {
        if (!doneReading || allowClose) return
        event.preventDefault()
        if (!win.isDestroyed()) { win.setTitle('正在读取全部投稿队列，完成后会提示可关闭…'); win.show(); win.focus() }
      })
      const timer = setInterval(async () => {
        if (win.isDestroyed() || reading) return
        reading = true
        try {
          const raw = await win.webContents.executeJavaScript(S1_READ).catch(() => '')
          let state = null
          try { state = JSON.parse(raw || 'null') } catch { state = null }
          if (state && state.kind === 'dashboard' && !doneReading) {
            doneReading = true
            clearInterval(timer)
            let all = null
            try { all = await this.readScholarOneQueuesInWindow(win) } catch { all = null }
            const rows = all?.rows?.length ? all.rows : (state.rows || [])
            verified = true
            await this.persistCookies()
            this.saveScholarOneRows(emSite, rows)
            this.markAccountSynced('ScholarOne', emSite)
            allowClose = true
            if (!win.isDestroyed()) win.setTitle(`已同步 ${rows.length} 篇 · ${all?.queueNames?.length || 1} 个队列${all?.errors ? '（部分超时）' : ''} · 可关闭`)
            this.emit()
          }
        } finally { reading = false }
      }, 1200)
      win.on('closed', async () => {
        clearInterval(timer)
        this.loginWindows.delete(windowKey)
        await this.persistCookies()
        if (verified) this.markAccountSynced('ScholarOne', emSite)
      })
      return { opened: true }
    }
    win.on('closed', async () => {
      this.loginWindows.delete(windowKey)
      try {
        await this.persistCookies()
        const count = await this.cookieCount(platform)
        if (count <= 0) return
        if (platform.multiSite) {
          const previous = this.db.prepare('SELECT * FROM submission_accounts WHERE platform = ?').get(platformId)
          const sites = [...new Set([...(previous?.account || '').split(',').map(item => item.trim()).filter(Boolean), emSite])]
          this.db.prepare(`INSERT INTO submission_accounts (platform, account, connected, synced_at, error) VALUES (?, ?, 1, ?, '')
            ON CONFLICT(platform) DO UPDATE SET account = excluded.account, connected = 1, error = ''`).run(platformId, sites.join(','), previous?.synced_at || null)
          this.emit()
          this.refresh(platformId).catch(() => {})
          return
        }
        const previous = this.db.prepare('SELECT * FROM submission_accounts WHERE platform = ?').get(platformId)
        this.db.prepare(`INSERT INTO submission_accounts (platform, account, connected, synced_at, error) VALUES (?, ?, 1, ?, '')
          ON CONFLICT(platform) DO UPDATE SET account = excluded.account, connected = 1, error = ''`).run(platformId, platform.domains[0], previous?.synced_at || null)
        this.emit()
        this.refresh(platformId).catch(() => {})
      } catch { /* ignore */ }
    })
    return { opened: true }
  }

  async logout(platformId) {
    const platform = PLATFORMS.find(item => item.id === platformId)
    if (!platform) throw new Error('未知的投稿平台')
    const ses = session.fromPartition(PARTITION)
    const cookies = await ses.cookies.get({})
    for (const cookie of cookies) {
      const domain = cookie.domain.replace(/^\./, '')
      if (!platform.domains.some(item => domain.endsWith(item))) continue
      const host = `${cookie.secure ? 'https' : 'http'}://${domain}${cookie.path || '/'}`
      try { await ses.cookies.remove(host, cookie.name) } catch { /* ignore */ }
    }
    try { await ses.clearStorageData({ origins: platform.domains.map(domain => `https://${domain}`) }) } catch { /* ignore */ }
    this.db.prepare('UPDATE submission_accounts SET connected = 0, account = ?, error = ? WHERE platform = ?').run('', '已退出登录，历史记录保留', platformId)
    this.persistCookies().catch(() => {})
    this.emit()
    return this.accounts()
  }

  /* ── refresh ─────────────────────────────────────────── */
  refresh(platformId) {
    const key = platformId || '__all__'
    if (this.chains.has(key)) return this.chains.get(key)
    const task = (async () => {
      const targets = platformId ? [platformId] : this.accounts().filter(item => item.connected && !item.linkOnly).map(item => item.id)
      let synced = 0
      let error = ''
      await this.withHidden(async win => {
        if (targets.includes('OpenReview')) { try { await this.fetchOpenReview(win); synced += 1 } catch (e) { error = String(e.message || e); await this.markError('OpenReview', error) } }
        if (targets.includes('IEEE')) { try { await this.fetchIEEE(win); synced += 1 } catch (e) { error = String(e.message || e); await this.markError('IEEE', error) } }
        if (targets.includes('Springer Nature')) { try { await this.fetchSpringer(win); synced += 1 } catch (e) { error = String(e.message || e); await this.markError('Springer Nature', error) } }
        if (targets.includes('Editorial Manager')) { try { await this.fetchEditorialManager(win); synced += 1 } catch (e) { error = String(e.message || e); await this.markError('Editorial Manager', error) } }
        if (targets.includes('ScholarOne')) { try { await this.fetchScholarOne(win); synced += 1 } catch (e) { error = String(e.message || e); await this.markError('ScholarOne', error) } }
      })
      await this.fetchAllLinks()
      for (const id of targets) {
        const platform = PLATFORMS.find(item => item.id === id)
        if (!platform) continue
        const row = this.db.prepare('SELECT * FROM submission_accounts WHERE platform = ?').get(id)
        if (row && (!row.error || row.error === error)) {
          this.db.prepare('UPDATE submission_accounts SET synced_at = ? WHERE platform = ?').run(nowMs(), id)
        }
      }
      this.emit()
      this.persistCookies().catch(() => {})
      return { synced, error }
    })()
    this.chains.set(key, task)
    task.finally(() => { this.chains.delete(key) })
    return task
  }

  async markError(platformId, message) {
    const row = this.db.prepare('SELECT * FROM submission_accounts WHERE platform = ?').get(platformId)
    if (row) this.db.prepare('UPDATE submission_accounts SET error = ?, synced_at = ? WHERE platform = ?').run(message || '', nowMs(), platformId)
  }

  async maybeAutoSync() {
    const stale = this.accounts().some(item => item.connected && !item.linkOnly && nowMs() - (item.syncedAt || 0) > AUTO_SYNC_MS)
    if (stale && !this.chains.size) this.refresh().catch(() => {})
    const links = this.db.prepare("SELECT COUNT(*) AS n FROM submissions WHERE status_url <> '' AND updated_at < ?").get(nowMs() - AUTO_SYNC_MS)
    if (links?.n && !this.chains.size) {
      this.chains.set('__links__', true)
      this.fetchAllLinks().then(() => this.emit()).catch(() => {}).finally(() => this.chains.delete('__links__'))
    }
  }

  /* ── hidden window helpers ──────────────────────────── */
  async withHidden(fn) {
    const win = new BrowserWindow({
      show: false, width: 1280, height: 900,
      webPreferences: { partition: PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false }
    })
    win.webContents.setUserAgent(CHROME_UA)
    try { return await fn(win) } finally { if (!win.isDestroyed()) win.destroy() }
  }

  loadPage(win, url, timeout = 30000) {
    return new Promise((resolve, reject) => {
      let done = false
      const timer = setTimeout(() => finish(new Error(`加载超时：${url}`)), timeout)
      const finish = err => {
        if (done) return
        done = true
        clearTimeout(timer)
        win.webContents.removeListener('did-finish-load', onLoad)
        win.webContents.removeListener('did-fail-load', onFail)
        if (err) reject(err)
        else resolve()
      }
      const onLoad = () => finish()
      const onFail = (_e, code, desc, _url, isMainFrame) => { if (isMainFrame !== false && code !== -3) finish(new Error(desc || '加载失败')) }
      win.webContents.on('did-finish-load', onLoad)
      win.webContents.on('did-fail-load', onFail)
      win.loadURL(url).catch(err => {
        // 服务器 302 链（如 Editorial Manager 先跳 Default.aspx）会让 loadURL 以 ERR_ABORTED 拒绝；等 did-finish-load 即可
        if (err?.errno === -3 || /ERR_ABORTED/.test(String(err?.message || err || ''))) return
        finish(err)
      })
    })
  }

  async pollScript(win, script, { timeout = 40000, interval = 1200, accept } = {}) {
    const started = Date.now()
    let last = ''
    while (Date.now() - started < timeout) {
      await new Promise(resolve => setTimeout(resolve, interval))
      if (win.isDestroyed() || win.webContents.isDestroyed()) throw new Error('页面已关闭')
      let value = ''
      try { value = await win.webContents.executeJavaScript(script) } catch { continue }
      if (typeof value !== 'string' || !value) continue
      if (value === 'rate-limited') throw new Error('平台请求过于频繁，请稍后再试')
      if (value.startsWith('filtered:') || value === 'incomplete') { last = value; continue }
      if (accept ? accept(value) : (value.startsWith('[') || value.startsWith('{'))) {
        try { return JSON.parse(value) } catch { continue }
      }
      last = value
    }
    throw new Error(last === 'incomplete' ? '平台页面数据还不完整，请稍后重试' : '读取超时，请稍后重试')
  }

  /* ── OpenReview ─────────────────────────────────────── */
  async fetchOpenReview(win) {
    await this.loadPage(win, 'https://openreview.net/')
    const links = await win.webContents.executeJavaScript(`(() => {
      const set = new Set();
      for (const a of document.querySelectorAll('a[href]')) {
        const href = a.getAttribute('href') || '';
        const m = href.match(/\\/group\\?id=([^&#]+)/);
        if (m) { const id = decodeURIComponent(m[1]); if (/\\/Authors$/.test(id)) set.add(id); }
      }
      return JSON.stringify([...set]);
    })()`).catch(() => '[]')
    let consoles = []
    try { consoles = JSON.parse(links || '[]') } catch { consoles = [] }
    // fallback: global query on the API using the logged-in profile
    if (!consoles.length) consoles = ['__global__']
    for (const consoleID of consoles) {
      let raw = ''
      try {
        raw = await win.webContents.executeJavaScript(
          consoleID === '__global__'
            ? `(async () => {
                const cookie = document.cookie.split(';').map(s => s.trim()).find(s => s.startsWith('openreview.user='));
                if (!cookie) return JSON.stringify({ error: 'OpenReview 未登录' });
                let id = '';
                try { id = JSON.parse(decodeURIComponent(cookie.slice('openreview.user='.length))).profile?.id || ''; } catch {}
                if (!id) return JSON.stringify({ error: '未找到 OpenReview 账号' });
                const res = await fetch('https://api2.openreview.net/notes?content.authorids=' + encodeURIComponent(id) + '&details=directReplies&limit=1000', { credentials: 'include' });
                if (!res.ok) return JSON.stringify({ error: 'OpenReview 接口 HTTP ' + res.status });
                const data = await res.json();
                const field = (c, n) => c && c[n] ? c[n].value : undefined;
                return JSON.stringify({ papers: (data.notes || []).filter(n => n.id === n.forum).map(n => ({
                  number: String(n.number || ''), title: String(field(n.content, 'title') || '').trim(),
                  submittedAt: n.cdate ? n.cdate / 1000 : null,
                  status: /withdraw/i.test(field(n.content, 'venueid') || '') ? 'withdrawn' : /reject/i.test(field(n.content, 'venueid') || '') ? 'rejected' : /accept/i.test(field(n.content, 'venueid') || '') ? 'accepted' : 'pending',
                  averageRating: null, authors: field(n.content, 'authors') || [],
                  venue: field(n.content, 'venue') || field(n.content, 'venueid') || 'OpenReview'
                })) });
              })()`
            : `${portals.OPENREVIEW}(${JSON.stringify(consoleID)})`
        )
      } catch { continue }
      let data
      try { data = JSON.parse(raw || '{}') } catch { continue }
      if (data.error) continue
      for (const paper of (data.papers || [])) {
        if (!paper || !paper.title) continue
        const venue = consoleID === '__global__' ? (paper.venue || 'OpenReview') : venueFromConsole(consoleID)
        const status = paper.status === 'deskRejected' ? 'rejected' : paper.status
        const roles = []
        this.upsert({
          id: `OpenReview|${consoleID}|${paper.number}`, title: paper.title, venue, source: 'OpenReview',
          status: ['pending', 'accepted', 'rejected', 'withdrawn'].includes(status) ? status : 'pending',
          number: paper.number ? String(paper.number) : '',
          date: paper.submittedAt ? parseDate(new Date(paper.submittedAt * 1000)) : '',
          roles,
          raw: { rating: paper.averageRating, assessments: paper.overallAssessments, reviews: paper.reviews, authors: paper.authors, corresponding: paper.correspondingAuthors }
        })
      }
    }
  }

  /* ── IEEE ───────────────────────────────────────────── */
  async fetchIEEE(win) {
    await this.loadPage(win, 'https://ieee.submission.researchexchange.com/submission/dashboard?userRole=all')
    const rows = await this.pollScript(win, portals.IEEE, { timeout: 50000, interval: 1300, accept: value => value.startsWith('[') })
    for (const row of rows) {
      if (!row || !row.title) continue
      this.upsert({
        id: `IEEE|${row.number}`, title: row.title, venue: row.publication || '', source: 'IEEE',
        status: classify(row.status), number: row.number, detail: row.status || '',
        date: row.submittedAt ? parseDate(new Date(row.submittedAt * 1000)) : '',
        statusUrl: row.overview || '',
        raw: { status: row.status }
      })
    }
  }

  /* ── Springer Nature ────────────────────────────────── */
  async fetchSpringer(win) {
    await this.loadPage(win, 'https://link.springernature.com/home')
    const rows = await this.pollScript(win, portals.SPRINGER, { timeout: 45000, interval: 1500, accept: value => value.startsWith('[') })
    for (const row of rows) {
      if (!row || !row.title) continue
      this.upsert({
        id: `Springer Nature|${row.number || 'pending:' + row.title}`, title: row.title, venue: row.publication || '', source: 'Springer Nature',
        status: classify(row.status), number: row.number, detail: row.status || '',
        date: row.submittedAt ? parseDate(new Date(row.submittedAt * 1000)) : ''
      })
    }
  }

  /* ── Editorial Manager（每个期刊一个站点：editorialmanager.com/<code>/） ── */
  async fetchEditorialManager(win) {
    const row = this.db.prepare("SELECT * FROM submission_accounts WHERE platform = 'Editorial Manager'").get()
    const sites = [...new Set((row?.account || '').split(',').map(item => normalizeEMSite(item)).filter(Boolean))]
    if (!sites.length) throw new Error('还没有添加 Editorial Manager 期刊站点')
    let lastError = ''
    for (const site of sites) {
      try { await this.fetchEMSite(win, site) } catch (e) { lastError = `${site}: ${e.message || e}` }
    }
    if (lastError) throw new Error(lastError)
  }

  async readEMTable(win) {
    for (let i = 0; i < 20; i += 1) {
      await new Promise(resolve => setTimeout(resolve, 350))
      if (win.isDestroyed()) throw new Error('窗口已关闭')
      const raw = await win.webContents.executeJavaScript(EM_TABLE).catch(() => '')
      let parsed = null
      try { parsed = JSON.parse(raw || 'null') } catch { parsed = null }
      if (parsed && Array.isArray(parsed.rows)) return parsed
    }
    return null
  }

  async fetchEMSite(win, site) {
    const base = `https://www.editorialmanager.com/${site}/`
    // 登录后 Default.aspx 是带 #content iframe 的框架页；iframe 里是 AuthorMainMenu.aspx
    await this.loadPage(win, base + 'Default.aspx')
    let menu = null
    for (let i = 0; i < 60; i += 1) {
      await new Promise(resolve => setTimeout(resolve, 500))
      if (win.isDestroyed()) throw new Error('窗口已关闭')
      const raw = await win.webContents.executeJavaScript(EM_MENU).catch(() => '')
      try { menu = JSON.parse(raw || 'null') } catch { menu = null }
      if (menu && menu.loggedIn && menu.folders.length) break
    }
    if (!menu || !menu.loggedIn) throw new Error('Editorial Manager 未登录或会话已过期，请在「账号」里重新登录 Editorial Manager')
    // 主菜单里的文件夹链接（Submissions Being Processed / Submissions Needing Revision / Submissions with a Decision …）
    const folders = (menu.folders || []).filter(item => item.url && item.count > 0)
    if (!folders.length) folders.push({ label: 'Submissions Being Processed', url: 'auth_pendSubmissions.asp' }, { label: 'Submissions with a Decision', url: 'auth_compSubmissions.asp' })
    const collected = []
    for (const folder of folders) {
      try {
        const url = new URL(folder.url, base)
        url.searchParams.set('currentPage', '1')
        await this.loadPage(win, url.href)
        const first = await this.readEMTable(win)
        if (!first) continue
        const rows = (first.rows || []).map(row => ({ ...row, folder: folder.label }))
        for (let page = 2; page <= (first.pages || 1); page += 1) {
          const next = new URL(folder.url, base)
          next.searchParams.set('currentPage', String(page))
          await this.loadPage(win, next.href)
          const again = await this.readEMTable(win)
          if (again) rows.push(...(again.rows || []).map(row => ({ ...row, folder: folder.label })))
        }
        collected.push(...rows)
      } catch { /* skip folder */ }
    }
    const byNumber = new Map()
    for (const paper of collected) {
      if (!paper.number || !paper.title) continue
      const previous = byNumber.get(paper.number)
      const stamp = parseEMDate(paper.statusDate || paper.submitted || '')
      const prevStamp = previous ? parseEMDate(previous.statusDate || previous.submitted || '') : ''
      if (!previous || stamp >= prevStamp) byNumber.set(paper.number, paper)
    }
    for (const paper of byNumber.values()) {
      const decided = paper.final || (paper.folder && /Decision|Production/i.test(paper.folder) ? paper.status : '')
      const statusText = decided || paper.status || ''
      this.upsert({
        id: `Editorial Manager|${site}|${paper.number}`,
        title: paper.title,
        venue: EM_JOURNALS[site] || site.toUpperCase(),
        source: 'Editorial Manager',
        status: classify(statusText || 'pending'),
        number: paper.number,
        detail: statusText,
        date: parseEMDate(paper.submitted) || '',
        raw: { site, folder: paper.folder, status: paper.status, final: paper.final, statusDate: paper.statusDate }
      })
    }
  }

  async s1PageState(win) {
    if (win.isDestroyed() || win.webContents.isDestroyed()) return null
    try { return JSON.parse(await win.webContents.executeJavaScript(S1_STATE) || 'null') } catch { return null }
  }

  async clickS1Queue(win, value) {
    if (win.isDestroyed()) return false
    const q = String(value)
    const arg = /^\d+$/.test(q) ? q : JSON.stringify(q)
    const script = `(() => {
      const target = ${JSON.stringify(q)}
      if (typeof setDataAndNextPage === 'function') {
        setDataAndNextPage('MS_LIST_TO_DISPLAY', ${arg}, 'AUTHOR_VIEW_MANUSCRIPTS')
        return true
      }
      for (const a of document.querySelectorAll('a[href*="MS_LIST_TO_DISPLAY"]')) {
        if ((a.getAttribute('href') || '').includes(',${arg},')) { a.click(); return true }
      }
      return false
    })()`
    try { return Boolean(await win.webContents.executeJavaScript(script)) } catch { return false }
  }

  async waitS1Queue(win, value, timeoutMs = 12000) {
    const started = Date.now()
    let latest = null
    while (Date.now() - started < timeoutMs) {
      await new Promise(resolve => setTimeout(resolve, 600))
      const state = await this.s1PageState(win)
      if (win.isDestroyed()) return null
      if (state) latest = state
      if (state && state.kind === 'dashboard' && (!value || state.current === String(value))) return state
    }
    return latest && latest.kind === 'dashboard' ? latest : null
  }

  async readScholarOneQueuesInWindow(win) {
    const initial = await this.s1PageState(win)
    if (!initial || initial.kind !== 'dashboard') return { rows: initial?.rows || [], queueNames: [], errors: 1 }
    const queues = initial.queues?.length ? initial.queues.slice(0, 15) : [{ value: initial.current || '', label: '当前看板' }]
    const groups = [{ label: `当前队列 ${initial.current || '默认'}`, rows: initial.rows || [] }]
    let errors = 0
    for (let index = 0; index < queues.length; index += 1) {
      const q = queues[index]
      if (!win.isDestroyed()) win.setTitle(`正在读取队列 ${index + 1}/${queues.length} · ${q.label}`)
      let state = initial
      if (index > 0 || (q.value && String(initial.current) !== String(q.value))) {
        await this.clickS1Queue(win, q.value)
        state = await this.waitS1Queue(win, q.value, 12000)
      } else {
        state = await this.waitS1Queue(win, q.value, 3000) || initial
      }
      if (state && state.kind === 'dashboard') groups.push({ label: q.label, rows: state.rows || [] })
      else errors += 1
      if (win.isDestroyed()) break
    }
    return { rows: mergeScholarOneRows(groups), queueNames: groups.map(group => group.label), errors }
  }

  markAccountSynced(platformId, site) {
    const previous = this.db.prepare('SELECT * FROM submission_accounts WHERE platform = ?').get(platformId)
    const sites = [...new Set([...(previous?.account || '').split(',').map(item => item.trim()).filter(Boolean), site])]
    this.db.prepare(`INSERT INTO submission_accounts (platform, account, connected, synced_at, error) VALUES (?, ?, 1, ?, '')
      ON CONFLICT(platform) DO UPDATE SET account = excluded.account, connected = 1, synced_at = excluded.synced_at, error = ''`).run(platformId, sites.join(','), nowMs())
  }

  saveScholarOneRows(site, rows) {
    for (const paper of rows || []) {
      if (!paper || !paper.id || !paper.title) continue
      const statusText = paper.status || ''
      const shortStatus = statusText.replace(/\s*\([^)]*\)\s*$/, '').trim() || statusText
      this.upsert({
        id: `ScholarOne|${site}|${paper.id}`,
        title: paper.title,
        venue: SCHOLARONE_JOURNALS[site] || site.toUpperCase(),
        source: 'ScholarOne',
        status: classify(statusText),
        number: paper.id,
        detail: shortStatus,
        date: parseEMDate(paper.submitted) || '',
        raw: { site, status: paper.status, decisioned: paper.decisioned, submitted: paper.submitted }
      })
    }
  }

  /* ── ScholarOne / Manuscript Central（mc.manuscriptcentral.com/<site>/） ── */
  async fetchScholarOne(win) {
    const row = this.db.prepare("SELECT * FROM submission_accounts WHERE platform = 'ScholarOne'").get()
    const sites = [...new Set((row?.account || '').split(',').map(item => normalizeS1Site(item)).filter(Boolean))]
    if (!sites.length) throw new Error('还没有添加 ScholarOne 期刊站点')
    let lastError = ''
    for (const site of sites) {
      try { await this.fetchScholarOneSite(win, site) } catch (e) { lastError = `${site}: ${e.message || e}` }
    }
    if (lastError) throw new Error(lastError)
  }

  async fetchScholarOneSite(win, site) {
    const base = `https://mc.manuscriptcentral.com/${site}`
    await this.loadPage(win, base)
    let state = null
    for (let i = 0; i < 50; i += 1) {
      await new Promise(resolve => setTimeout(resolve, 700))
      if (win.isDestroyed()) throw new Error('窗口已关闭')
      const raw = await win.webContents.executeJavaScript(S1_READ).catch(() => '')
      try { state = JSON.parse(raw || 'null') } catch { state = null }
      if (state && state.kind === 'dashboard') break
      if (state && state.kind === 'login' && i > 20) throw new Error('ScholarOne 未登录或会话已过期，请在「账号」里重新登录 ScholarOne')
    }
    if (!state || state.kind === 'login') throw new Error('ScholarOne 未登录或会话已过期，请在「账号」里重新登录 ScholarOne')
    if (state.kind !== 'dashboard') throw new Error('ScholarOne 页面未出现作者看板（请重新登录后再试）')
    let rows = state.rows || []
    try {
      const all = await this.readScholarOneQueuesInWindow(win)
      if (Array.isArray(all.rows) && all.rows.length) rows = all.rows
    } catch { /* 至少保留当前看板 */ }
    this.saveScholarOneRows(site, rows)
  }

  /* ── status links ───────────────────────────────────── */
  async fetchAllLinks() {
    const linkRows = this.db.prepare("SELECT id FROM submissions WHERE status_url <> ''").all()
    for (const row of linkRows) await this.fetchLinkById(row.id)
  }

  async fetchLinkById(id) {
    const row = this.db.prepare('SELECT * FROM submissions WHERE id = ?').get(id)
    if (!row || !row.status_url) return
    await this.withHidden(async win => {
      try {
        await this.loadPage(win, row.status_url, 25000)
        if (String(row.extract_script || '').trim()) {
          await this.fetchCustomScriptInWindow(win, row)
        } else if (row.source === 'Elsevier') {
          const raw = await win.webContents.executeJavaScript(portals.ELSEVIER)
          const data = JSON.parse(raw || 'null')
          if (data?.paper) {
            const paper = data.paper
            this.upsert({
              id: row.id, title: paper.title || row.title, venue: paper.publication || row.venue, source: 'Elsevier',
              status: classify(paper.status), number: paper.number || row.number, detail: paper.status || '',
              date: parseDate(paper.submittedOn) || row.date, statusUrl: row.status_url,
              raw: paper
            })
          }
        } else if (row.source === 'Editorial Express') {
          const raw = await win.webContents.executeJavaScript(portals.EDITORIAL)
          const data = JSON.parse(raw || 'null')
          if (data) {
            this.upsert({
              id: row.id, title: row.title, venue: data.journal || row.venue, source: 'Editorial Express',
              status: classify(data.status), number: data.manuscript || row.number, detail: data.status || '',
              date: parseDate(data.submitted) || row.date, statusUrl: row.status_url,
              raw: { ...data, editor: data.editor || '' }
            })
            if (data.editor && !row.note) {
              let editor = data.editor
              if (/[ÃÂ]/.test(editor)) { try { editor = Buffer.from(editor, 'latin1').toString('utf8') } catch { /* keep */ } }
              this.db.prepare('UPDATE submissions SET note = ? WHERE id = ?').run(`Editor in charge: ${editor}`, row.id)
            }
          }
        }
      } catch { /* keep previous state */ }
    })
  }

  async fetchCustomScriptInWindow(win, row) {
    const started = Date.now()
    while (Date.now() - started < 25000) {
      await new Promise(r => setTimeout(r, 800))
      if (win.isDestroyed() || win.webContents.isDestroyed()) throw new Error('页面已关闭')
      let value = null
      try {
        value = await win.webContents.executeJavaScript(row.extract_script, true)
      } catch (e) {
        if (!/Execution context was destroyed|frame was detached/i.test(String(e?.message || e))) throw e
        continue
      }
      const ex = normalizeExtracted(value)
      if (Object.keys(ex).length) {
        this.upsert({
          id: row.id, title: ex.title || row.title, venue: ex.venue || row.venue, source: row.source || '状态链接',
          status: ex.status || row.status, number: ex.number || row.number,
          detail: ex.detail !== undefined ? ex.detail : row.detail, date: ex.date || row.date, statusUrl: row.status_url,
          raw: { customScript: true }
        })
        const editor = value && typeof value === 'object' ? String(value.editor || '').trim() : ''
        if (editor && !row.note) this.db.prepare('UPDATE submissions SET note = ? WHERE id = ?').run(`Editor in charge: ${editor}`, row.id)
        return true
      }
    }
    throw new Error('自定义脚本超时未返回有效字段')
  }

  openUrl(url) {
    const value = String(url || '')
    if (!/^https?:\/\//i.test(value)) throw new Error('无效的链接')
    return shell.openExternal(value)
  }

  dispose() {
    for (const win of this.loginWindows.values()) { try { if (!win.isDestroyed()) win.destroy() } catch { /* ignore */ } }
    this.loginWindows.clear()
  }
}

module.exports = { SubmissionService, PLATFORMS, classify, normalizeEMSite, normalizeS1Site, parseEMDate, EM_TABLE, mergeScholarOneRows, S1_STATE }
