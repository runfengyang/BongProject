<script>
const ICONS = {
  "tree": "<svg viewBox=\"0 0 24 26\" fill=\"currentColor\"><path d=\"M12 2.4c-3 0-4.9 1.5-5.5 3.4-2.2.3-3.6 2.3-2.9 4.4.6 1.8 2.3 2.7 4.8 2.6l1.7-.2v4.3c0 .8-.9 1.4-2.2 1.5h8.2c-1.3-.1-2.2-.7-2.2-1.5v-4.3l1.7.2c2.5.1 4.2-.8 4.8-2.6.7-2.1-.7-4.1-2.9-4.4-.6-1.9-2.5-3.4-5.5-3.4Z\"/><rect x=\"3.5\" y=\"21.8\" width=\"17\" height=\"1.8\" rx=\".9\"/></svg>",
  "cambridge": "<svg viewBox=\"0 0 20 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.5\" stroke-linejoin=\"round\"><path d=\"M2 2.5h16v9c0 5-4.2 8.2-8 9.8-3.8-1.6-8-4.8-8-9.8v-9Z\"/><path d=\"M10 2.8v18M2.2 10.5h15.6\" stroke-width=\"1.1\"/><path d=\"M4.6 5.5h2.2M13.2 5.5h2.2M4.6 14h2.2M13.2 14h2.2\" stroke-width=\"1.6\" stroke-linecap=\"round\"/></svg>",
  "horse": "<svg viewBox=\"0 0 22 22\" width=\"12\" height=\"12\"><path fill=\"#8a3103\" d=\"M4.8 16.2c-.8-2.6.1-5.6 1.8-7.8L4.7 6.7l2.8-.6 1.2-2.3 2 1.5c3.1.5 5.1 2.7 5.4 5.8l-2.8.9-1.4-1.3c-.5 2.3-1.6 3.8-3.5 5.3H4.8z\"/><rect x=\"4\" y=\"17.6\" width=\"13\" height=\"1.5\" fill=\"#8a3103\"/></svg>"
}

const JOURNALS = [
  {
    "j": "jfe",
    "key": "journal of financial economics",
    "alias": [
      "jfe"
    ],
    "short": "JFE",
    "name": "Journal of Financial Economics",
    "jc": "#e02a28"
  },
  {
    "j": "jf",
    "key": "journal of finance",
    "alias": [
      "journal of finance"
    ],
    "short": "JF",
    "name": "The Journal of Finance",
    "jc": "#6c2f1d"
  },
  {
    "j": "rfs",
    "key": "review of financial studies",
    "alias": [
      "rfs"
    ],
    "short": "RFS",
    "name": "Review of Financial Studies",
    "jc": "#0069aa"
  },
  {
    "j": "jfqa",
    "key": "journal of financial and quantitative",
    "alias": [
      "jfqa"
    ],
    "short": "JFQA",
    "name": "Journal of Financial and Quantitative Analysis",
    "jc": "#5f577c"
  },
  {
    "j": "raps",
    "key": "review of asset pricing",
    "alias": [
      "raps"
    ],
    "short": "RAPS",
    "name": "Review of Asset Pricing Studies",
    "jc": "#367c2b"
  },
  {
    "j": "jbf",
    "key": "journal of banking",
    "alias": [
      "jbf"
    ],
    "short": "JBF",
    "name": "Journal of Banking & Finance",
    "jc": "#0060b0"
  },
  {
    "j": "jfm",
    "key": "journal of financial markets",
    "alias": [
      "jfm"
    ],
    "short": "JFM",
    "name": "Journal of Financial Markets",
    "jc": "#b3780a"
  },
  {
    "j": "ms",
    "key": "management science",
    "alias": [
      "mnsc",
      "ms"
    ],
    "short": "MS",
    "name": "Management Science",
    "jc": "#5b5e8a"
  },
  {
    "j": "jemfin",
    "key": "journal of empirical finance",
    "alias": [
      "jemfin",
      "journal of empirical"
    ],
    "short": "JEmFin",
    "name": "Journal of Empirical Finance",
    "jc": "#0090d0"
  },
  {
    "j": "rf",
    "key": "review of finance",
    "alias": [
      "review of finance"
    ],
    "short": "RF",
    "name": "Review of Finance",
    "jc": "#1c4258"
  },
  {
    "j": "qf",
    "key": "quantitative finance",
    "alias": [
      "quantitative finance"
    ],
    "short": "QF",
    "name": "Quantitative Finance",
    "jc": "#d92b22"
  },
  {
    "j": "rast",
    "key": "review of accounting studies",
    "alias": [
      "rast"
    ],
    "short": "RAST",
    "name": "Review of Accounting Studies",
    "jc": "#8a3103"
  },
  {
    "j": "jbfa",
    "key": "journal of business finance",
    "alias": [
      "jbfa",
      "journal of business finance and accounting"
    ],
    "short": "JBFA",
    "name": "Journal of Business Finance & Accounting",
    "jc": "#4f6b6e"
  }
]

const FALLBACK = { j: 'other', short: 'JOUR', name: '其他期刊', jc: '#4f5964' }

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

function palOf(e) {
  const v = (e.venue || '').toLowerCase().replace(/&/g, '&').trim()
  for (const j of JOURNALS) {
    if (j.j === 'qf' && v.includes('review of quantitative')) continue
    if (v.includes(j.key) || (j.alias || []).some(a => v === a || v.includes(' ' + a + ' ') || v.startsWith(a + ' '))) return j
  }
  return FALLBACK
}

function absStars(abs) {
  return ({ '4*': '★★★★★', '4': '★★★★', '3': '★★★', '2': '★★', '1': '★' })[String(abs || '').trim()] || ''
}
function stageInfo(e) {
  const detail = String(e?.detail || '').trim()
  if (e?.status === 'withdrawn') return { cls: 'is-rejected', stamp: '撤稿', num: '04', name: '审稿决定', raw: detail || 'Withdrawn', stampCls: 'is-rejected' }
  if (e?.status === 'rejected') return { cls: 'is-rejected', stamp: '拒稿', num: '04', name: '审稿决定', raw: detail || 'Reject', stampCls: 'is-rejected' }
  if (e?.status === 'accepted') return { cls: 'is-accepted', stamp: '录用', num: '04', name: '审稿决定', raw: detail || 'Accepted', stampCls: 'is-accepted' }
  if (/revise|revision/i.test(detail)) return { cls: '', stamp: '返修', num: '03', name: '返修阶段', raw: detail || 'Revision', stampCls: 'is-revise' }
  if (/admin|processing|awaiting/i.test(detail)) return { cls: '', stamp: '初审', num: '02', name: '初审阶段', raw: detail || 'Admin check', stampCls: 'is-admin' }
  if (/with editor/i.test(detail)) return { cls: '', stamp: '初审', num: '02', name: '初审阶段', raw: detail || 'With editor', stampCls: 'is-admin' }
  return { cls: '', stamp: '外审', num: '03', name: '外审阶段', raw: detail || 'Under review', stampCls: 'is-review' }
}

let _cloudCache = ''
function jbfaCloudSvg() {
  if (_cloudCache) return _cloudCache
  const ctx = document.createElement('canvas').getContext('2d')
  const ctrl = [[4, 16], [4, 52], [6, 88], [12.5, 114], [21, 112], [25, 84], [24, 20]]
  const pts = []
  for (let i = 0; i < ctrl.length - 1; i++) {
    const p0 = ctrl[Math.max(0, i - 1)], p1 = ctrl[i], p2 = ctrl[i + 1], p3 = ctrl[Math.min(ctrl.length - 1, i + 2)]
    for (let t = 0; t < 24; t++) {
      const u = t / 24, u2 = u * u, u3 = u2 * u
      pts.push([
        0.5 * ((2 * p1[0]) + (-p0[0] + p2[0]) * u + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * u2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * u3),
        0.5 * ((2 * p1[1]) + (-p0[1] + p2[1]) * u + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * u2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * u3)
      ])
    }
  }
  pts.push(ctrl[ctrl.length - 1])
  const cum = [0]
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]))
  const total = cum[cum.length - 1]
  const at = s => {
    const target = Math.max(0, Math.min(total, s))
    let lo = 0, hi = cum.length - 1
    while (lo < hi - 1) { const m = (lo + hi) >> 1; if (cum[m] < target) lo = m; else hi = m }
    const seg = cum[hi] - cum[lo] || 1
    const k = (target - cum[lo]) / seg
    const x = pts[lo][0] + (pts[hi][0] - pts[lo][0]) * k
    const y = pts[lo][1] + (pts[hi][1] - pts[lo][1]) * k
    const ang = Math.atan2(pts[hi][1] - pts[lo][1], pts[hi][0] - pts[lo][0]) * 180 / Math.PI
    return { x, y, ang }
  }
  const pool = [
    ['firms', '#c5a24b', 800, 6.6], ['risk', '#1f3266', 800, 6.8], ['evidence', '#1f3266', 700, 5.4],
    ['find', '#47478c', 800, 6.2], ['earnings', '#c5a24b', 800, 5.8], ['audit', '#b0522e', 700, 5.4],
    ['results', '#47478c', 800, 5.4], ['debt', '#5f7fa3', 700, 6.2], ['credit', '#b0522e', 700, 5.3],
    ['equity', '#5f7fa3', 700, 5.2], ['CEO', '#b0522e', 800, 6], ['cash', '#5f7fa3', 700, 5.4],
    ['stock', '#1f3266', 700, 5.4], ['value', '#c5a24b', 700, 5.4], ['bank', '#47478c', 600, 5.4],
    ['study', '#1f3266', 600, 5.2], ['costs', '#b0522e', 600, 5.2], ['higher', '#c5a24b', 700, 5.2]
  ]
  const items = []
  let used = 0
  const gap = 3.2
  for (const [w, color, weight, fs] of pool) {
    ctx.font = `${weight} ${fs}px "Helvetica Neue", Arial, sans-serif`
    const len = ctx.measureText(w).width
    if (used + len > total - 4) continue
    items.push({ w, color, weight, fs, len, mid: used + len / 2 })
    used += len + gap
  }
  const offset = (total - (used - gap)) / 2
  const out = items.map(it => {
    const p = at(offset + it.mid)
    let ang = p.ang
    return `<text x="${p.x.toFixed(2)}" y="${p.y.toFixed(2)}" text-anchor="middle" dominant-baseline="central" font-size="${it.fs}" fill="${it.color}" font-weight="${it.weight}" transform="rotate(${ang.toFixed(1)} ${p.x.toFixed(2)} ${p.y.toFixed(2)})">${it.w}</text>`
  }).join('')
  _cloudCache = `<svg class="jbfa-cloud" viewBox="0 0 28 156" font-family="Helvetica Neue, Arial, sans-serif" aria-hidden="true">${out}</svg>`
  return _cloudCache
}

function spineInner(p, e) {
  switch (p.j) {
    case 'jfe':
      return `<div class="jfe-panel"><span class="jfe-tree">${ICONS.tree}</span><span class="v-lbl jfe-lbl">JFE</span><span class="jfe-econ">ECON</span></div>`
    case 'jf':
      return `<div class="jf-mast"><span class="jf-the">The</span><span class="jf-fin">JF</span></div>
        <div class="jf-vol"></div>
        <div class="jf-body">
          <i class="jf-row"></i><i class="jf-row fly-extra"></i>
          <span class="v-lbl jf-vert">Finance</span>
          <i class="jf-row fly-extra"></i><i class="jf-row"></i>
        </div>
        <div class="jf-foot"><span>AFA</span></div>`
    case 'rfs':
      return `<div class="sfs-words"><span class="v-lbl sfs-hl">RFS</span></div>
        <svg class="sp-wave" viewBox="0 0 32 36" preserveAspectRatio="none"><path d="M0 11 C8 22, 19 23, 32 10 L32 36 L0 36 Z" fill="#0069aa"/></svg>`
    case 'raps':
      return `<div class="sfs-words"><span class="v-lbl sfs-hl">RAPS</span></div>
        <svg class="sp-wave" viewBox="0 0 32 36" preserveAspectRatio="none"><path d="M0 11 C8 22, 19 23, 32 10 L32 36 L0 36 Z" fill="#367c2b"/></svg>`
    case 'jfqa':
      return `<span class="jfqa-ghost" aria-hidden="true"><span>J</span><span>F</span><span>Q</span></span><span class="jfqa-shield">${ICONS.cambridge}</span>
        <div class="jfqa-mid"><span class="v-lbl jfqa-lbl">JFQA</span></div><span class="jfqa-cup">CUP</span>`
    case 'jbf':
      return `<div class="ef-bar"></div>
        <svg class="ef-fold" viewBox="0 0 32 32" preserveAspectRatio="none"><polygon points="0,22 32,6 32,15 0,31" fill="#81a9de" opacity=".72"/><polygon points="0,28 32,12 32,32 0,32" fill="#006cbc"/></svg>
        <div class="ef-inner"><span class="ef-tree">${ICONS.tree}</span><div class="ef-mid"><span class="v-lbl ef-lbl">JBF</span><span class="v-lbl ef-sub">FINANCE</span></div></div>`
    case 'jemfin':
      return `<div class="ef-bar"></div>
        <svg class="ef-fold" viewBox="0 0 32 32" preserveAspectRatio="none"><polygon points="0,22 32,6 32,15 0,31" fill="#88cdf6" opacity=".8"/><polygon points="0,28 32,12 32,32 0,32" fill="#01a6e8"/></svg>
        <div class="ef-inner"><span class="ef-tree">${ICONS.tree}</span><div class="ef-mid"><span class="v-lbl ef-lbl">JEmFin</span><span class="v-lbl ef-sub">FINANCE</span></div></div>`
    case 'jfm':
      return `<div class="jfm-panel"><span class="jfm-treebox">${ICONS.tree}</span>
        <span class="jfm-rules"><i style="width:13px"></i><i style="width:10px"></i><i style="width:12px"></i></span>
        <span class="v-lbl jfm-lbl">JFM</span><span class="jfm-sd">SD</span></div>`
    case 'ms':
      return `<span class="ms-title">MS</span>
        <div class="ms-grid">${Array.from({ length: 24 }, (_, i) => `<i class="ms-tile ms-t${(i % 12) + 1}"></i>`).join('')}</div>
        <span class="ms-logo">informs</span>`
    case 'rf':
      return `<span class="rf-issn">ISSN</span><i class="rf-rule"></i>
        <div class="rf-mid"><span class="v-lbl rf-big">RF</span><span class="v-lbl rf-sm">Finance</span></div>
        <div class="rf-band"><span class="rf-efa">EFA</span></div>`
    case 'qf':
      return `<div class="qf-top"></div>
        <div class="qf-words"><span class="v-lbl qf-q">Quant.</span><span class="v-lbl qf-f">Finance</span></div>
        <div class="qf-spacer"></div>
        <div class="qf-vol"></div>
        <div class="qf-rt"><span class="qf-r">Routledge</span></div>`
    case 'rast':
      return `<div class="rast-bar"></div>
        <div class="rast-main">
          <div class="rast-top"><i class="rast-vline"></i><span class="v-lbl rast-lbl">RAST</span></div>
          <div class="rast-bot">
            <div class="rast-spbox">${ICONS.horse}</div>
            <i class="rast-step-a"></i><i class="rast-step-b"></i>
          </div>
        </div>`
    case 'jbfa':
      return `<div class="jbfa-top"><span class="jbfa-mint">JBFA</span></div><div class="jbfa-cloud-wrap">${jbfaCloudSvg()}</div><div class="jbfa-band"><span>WILEY</span></div>`
    default: {
      const abbr = (e.venue || 'J').split(/\s+/).filter(w => /^[A-Za-z]/.test(w) && !['of', 'and', 'the', 'in', 'for'].includes(w.toLowerCase())).map(w => w[0]).join('').slice(0, 4).toUpperCase() || 'J'
      return `<i class="other-rule"></i><span class="v-lbl other-lbl">${esc(abbr)}</span><i class="other-rule"></i>`
    }
  }
}
</script>
<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'

const props = defineProps({
  projectId: { type: Number, default: null },
  variant: { type: String, default: 'home' },
  projects: { type: Array, default: () => [] }
})

const api = window.electronAPI
const state = reactive({ submissions: [], accounts: [], lastSync: 0 })
const loading = ref(true)
const error = ref('')
const notice = ref('')
const busy = ref('')
const flipped = ref(false)
const statusFilter = ref('pending')
const query = ref('')

const PLATFORM_URLS = {
  OpenReview: 'https://openreview.net/',
  IEEE: 'https://ieee.submission.researchexchange.com/submission/dashboard?userRole=all',
  Elsevier: 'https://track.authorhub.elsevier.com/',
  'Springer Nature': 'https://link.springernature.com/home',
  'Editorial Express': 'https://editorialexpress.com/',
  'Editorial Manager': 'https://www.editorialmanager.com/',
  ScholarOne: 'https://mc.manuscriptcentral.com/'
}

const normTitle = t => String(t || '').toLowerCase().replace(/\s+/g, '').replace(/[^\p{L}\p{M}\p{N}]/gu, '')
const byDate = (a, b) => String(b.date || '').localeCompare(String(a.date || '')) || Number(b.updatedAt || 0) - Number(a.updatedAt || 0)
const all = computed(() => state.submissions || [])
const scoped = computed(() => props.projectId != null ? all.value.filter(s => Number(s.projectId) === Number(props.projectId)) : all.value)

const decorated = computed(() => {
  const list = scoped.value
  const groups = new Map()
  for (const s of list) {
    const key = normTitle(s.title)
    if (!key) continue
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(s)
  }
  const old = new Set()
  for (const rows of groups.values()) {
    if (rows.length < 2) continue
    const active = rows.filter(s => s.status === 'pending' || s.status === 'accepted')
    if (!active.length) continue
    const sorted = active.slice().sort(byDate)
    for (const s of rows) if (s !== sorted[0]) old.add(s.id)
  }
  return list.map(s => {
    const p = palOf(s)
    return { ...s, old: old.has(s.id), p, st: stageInfo(s), numShort: s.number ? String(s.number.length > 7 ? s.number.slice(-6) : s.number).replace(/^[-#\s]+/, '') : '' }
  })
})

const matchesStatus = (s, key) => {
  if (key === 'rejected') return s.status === 'rejected' || s.status === 'withdrawn'
  if (key === 'accepted') return !s.old && s.status === 'accepted'
  return !s.old && s.status === 'pending'
}
const filterRows = (key, qText) => {
  const q = qText.trim().toLowerCase()
  const rows = decorated.value.filter(s => matchesStatus(s, key)).sort(byDate)
  if (!q) return rows
  return rows.filter(s => [s.title, s.venue, s.number, s.projectName, s.source].some(v => String(v || '').toLowerCase().includes(q)))
}

const statusRows = computed(() => decorated.value.filter(s => matchesStatus(s, statusFilter.value)).sort(byDate))
const listStatus = ref('pending')
const backRows = computed(() => filterRows(listStatus.value, query.value))
const backGrouped = computed(() => {
  const map = new Map()
  for (const s of backRows.value) {
    const key = s.venue || s.source || '未注明期刊'
    if (!map.has(key)) map.set(key, [])
    map.get(key).push(s)
  }
  return [...map.entries()].map(([label, list]) => ({ key: label, label, jc: list[0].p.jc, list }))
})
const detailRows = computed(() => filterRows(statusFilter.value, query.value))

function setStatusFilter(k) {
  statusFilter.value = k
  if (k !== 'rejected') listStatus.value = k
  turn.value = 0
}
function setListStatus(k) {
  listStatus.value = k
}

const absStarsText = s => absStars(s)
const spineMarkup = (p, e) => spineInner(p, e)
const cardVars = e => `--jc:${e.p.jc};--jc-soft:${e.p.jc}1a`

let noticeTimer = 0
function toast(text) {
  notice.value = text || ''
  clearTimeout(noticeTimer)
  if (notice.value) noticeTimer = setTimeout(() => { notice.value = '' }, 2600)
}

/* carousel fan */
const PERIOD = [4.7, 5.9, 6.7, 5.3, 7.1, 6.1]
const CAR = { pull: 118, toss: 150, most: 2, base: 520 }
const turn = ref(0)
watch(statusRows, () => { turn.value = clampTurn(turn.value) })
let turnRaf = 0
let dragState = null
let dragEndAt = 0
let downCardId = ''
let downCardEl = null

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))
const mix = (a, b, t) => a + (b - a) * t
const still = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

function slotStyle(i) {
  const n = statusRows.value.length || 1
  // 不取模回绕：第一张左边、最后一张右边都不再出现卡片，两端就是尽头。
  const d = i - turn.value
  const ad = Math.abs(d)
  const x = d * 44
  const y = ad * 4
  const s = Math.max(0.82, 1 - ad * 0.045)
  const deg = d * 2.1
  const fadeEnd = Math.max(0.5, Math.min(3.35, n - 0.15))
  const fadeStart = fadeEnd * 0.72
  const op = ad >= fadeEnd ? 0 : Math.max(0, Math.min(1, (fadeEnd - ad) / Math.max(0.01, fadeEnd - fadeStart)))
  return {
    transform: `translate(-50%, -50%) translate(${x.toFixed(2)}px, ${y.toFixed(2)}px) rotate(${deg.toFixed(2)}deg) scale(${s.toFixed(3)})`,
    opacity: op.toFixed(3),
    zIndex: String(Math.round(200 - ad * 20)),
    pointerEvents: op < 0.05 ? 'none' : undefined,
    '--dur': `${PERIOD[i % PERIOD.length]}s`,
    '--delay': `-${(i * 1.13).toFixed(2)}s`,
    '--play': op < 0.05 ? 'paused' : 'running'
  }
}
const turnMax = () => Math.max(0, statusRows.value.length - 1)
// 转盘到首尾即停：拖过头只给一点阻尼位移（最多 0.35 张），不能一直朝一个方向无限转。
function clampTurn(raw) {
  const max = turnMax()
  if (raw < 0) return -Math.min(0.35, Math.sqrt(-raw) * 0.12)
  if (raw > max) return max + Math.min(0.35, Math.sqrt(raw - max) * 0.12)
  return raw
}
function glide(to) {
  to = clamp(Math.round(to), 0, turnMax())
  cancelAnimationFrame(turnRaf)
  const from = turn.value
  if (still() || from === to) { turn.value = to; return }
  const t0 = performance.now()
  const tick = now => {
    const p = Math.min(1, (now - t0) / CAR.base)
    turn.value = mix(from, to, 1 - (1 - p) ** 4)
    if (p < 1) turnRaf = requestAnimationFrame(tick)
  }
  turnRaf = requestAnimationFrame(tick)
}
function onStagePointerDown(e) {
  if (e.button !== undefined && e.button !== 0) return
  cancelAnimationFrame(turnRaf)
  downCardEl = e.target?.closest?.('.sp-card') || null
  downCardId = downCardEl?.dataset.subId || e.target?.closest?.('.car-slot')?.dataset.subId || ''
  dragState = { pointerId: e.pointerId, stageEl: e.currentTarget, x0: e.clientX, t0: turn.value, last: e.clientX, t: e.timeStamp, vx: 0, moved: false }
}
function onStagePointerMove(e) {
  if (!dragState) return
  const dx = e.clientX - dragState.x0
  if (!dragState.moved && Math.abs(dx) > 3) {
    dragState.moved = true
    try { dragState.stageEl.setPointerCapture(dragState.pointerId) } catch { /* not live pointer */ }
  }
  const dt = Math.max(1, e.timeStamp - dragState.t)
  dragState.vx = (dragState.vx + (e.clientX - dragState.last) / dt) / 2
  dragState.last = e.clientX
  dragState.t = e.timeStamp
  turn.value = clampTurn(dragState.t0 - dx / CAR.pull)
}
function onStagePointerUp() {
  if (!dragState) return
  const g = dragState
  dragState = null
  if (g.moved) {
    dragEndAt = performance.now()
    try { if (g.stageEl?.hasPointerCapture?.(g.pointerId)) g.stageEl.releasePointerCapture(g.pointerId) } catch { /* ignore */ }
  }
  const carry = clamp((-g.vx * CAR.toss) / CAR.pull, -CAR.most, CAR.most)
  glide(Math.round(turn.value + carry))
}
function onStageClick(e) {
  if (performance.now() - dragEndAt < 280) return
  const card = e.target?.closest?.('.sp-card') || (downCardEl && downCardEl.isConnected ? downCardEl : null)
  const slot = e.target?.closest?.('.car-slot')
  const id = card?.dataset.subId || slot?.dataset.subId || downCardId
  downCardId = ''
  downCardEl = null
  const entry = statusRows.value.find(s => s.id === id)
  if (entry) openFly(entry, card || slot)
}
function onStageKeydown(e) {
  const n = statusRows.value.length
  if (!n) return
  if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
    e.preventDefault()
    glide(Math.round(turn.value) + (e.key === 'ArrowRight' ? 1 : -1))
  } else if (e.key === 'Enter') {
    e.preventDefault()
    const idx = ((Math.round(turn.value) % n) + n) % n
    const entry = statusRows.value[idx]
    const el = document.querySelector(`.car-slot[data-sub-id="${CSS.escape(entry.id)}"] .sp-card`)
    openFly(entry, el)
  }
}

/* fly-out detail */
const flyEl = ref(null)
const flyEntryId = ref('')
const flyOpen = ref(false)
const flyAnim = ref(false)
const flyStyle = reactive({ display: 'none', left: '0px', top: '0px', width: '0px', height: '0px', borderRadius: '13px' })
const flyView = computed(() => decorated.value.find(s => s.id === flyEntryId.value) || null)
const flyCardVars = computed(() => flyView.value ? cardVars(flyView.value) : '')
let flyCloseTimer = 0
let flySourceEl = null
let flySourceId = ''

async function openFly(entry, sourceEl) {
  clearTimeout(flyCloseTimer)
  flyEntryId.value = entry.id
  flyOpen.value = false
  flySourceEl = sourceEl || null
  flySourceId = entry.id
  const src = sourceEl?.getBoundingClientRect?.()
  const from = src && src.width ? src : { left: innerWidth / 2 - 88, top: innerHeight / 2 - 98, width: 176, height: 197 }
  flyAnim.value = false
  Object.assign(flyStyle, { display: 'flex', left: `${from.left}px`, top: `${from.top}px`, width: `${from.width}px`, height: `${from.height}px`, borderRadius: '13px' })
  await nextTick()
  const node = flyEl.value
  if (!node) return
  const vw = innerWidth, vh = innerHeight
  const w = Math.min(404, vw - 32)
  flyStyle.width = `${w}px`
  flyStyle.height = 'auto'
  await nextTick()
  const h = Math.min(node.offsetHeight || 380, vh - 40)
  Object.assign(flyStyle, { left: `${from.left}px`, top: `${from.top}px`, width: `${from.width}px`, height: `${from.height}px`, borderRadius: '13px' })
  void node.offsetWidth
  flyAnim.value = true
  requestAnimationFrame(() => {
    if (!flyEntryId.value) return
    Object.assign(flyStyle, {
      left: `${Math.round((vw - w) / 2)}px`, top: `${Math.round((vh - h) / 2)}px`,
      width: `${w}px`, height: `${h}px`, borderRadius: '16px'
    })
    flyOpen.value = true
  })
}
function closeFly() {
  if (!flyEntryId.value) return
  const id = flySourceId
  flyOpen.value = false
  const el = (flySourceEl && flySourceEl.isConnected ? flySourceEl : document.querySelector(`.car-slot[data-sub-id="${CSS.escape(id)}"] .sp-card`))
  const r = el?.getBoundingClientRect?.()
  if (r && r.width) {
    Object.assign(flyStyle, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`, borderRadius: '13px' })
  }
  clearTimeout(flyCloseTimer)
  flyCloseTimer = setTimeout(() => {
    flyStyle.display = 'none'
    flyEntryId.value = ''
  }, still() ? 0 : 460)
}
function flyOpenLink() {
  const entry = flyView.value
  if (!entry) return
  const url = entry.statusUrl || PLATFORM_URLS[entry.source] || ''
  if (url) api.submissions.openUrl(url).catch(() => {})
}
async function flySave(patch) {
  const entry = flyView.value
  if (!entry) return
  try {
    await api.submissions.save({ id: entry.id, ...patch })
    await reload()
  } catch (e) { toast(e?.message || '保存失败') }
}
function flySetAbs(e) { flySave({ abs: e.target.value }) }
function flySetProject(e) { flySave({ projectId: Number(e.target.value) || null }) }
function flySetTitle(e) {
  const title = String(e.target.value || '').trim()
  if (title && title !== flyView.value?.title) flySave({ title })
}
function onGlobalKeydown(e) {
  if (e.key === 'Escape' && flyEntryId.value) {
    e.stopPropagation()
    closeFly()
  }
}

/* accounts & link dialogs */
const accountsDlg = ref(null)
const linkDlg = ref(null)
const linkText = ref('')
const linkTarget = ref(null)
const linkProject = ref('')
const emDlg = ref(null)
const emSite = ref('jbf')
const acctList = ref([])

function openAccounts() {
  acctList.value = state.accounts || []
  accountsDlg.value?.showModal()
}
async function doLogin(platform, site) {
  try { await api.submissions.login(platform, site || '') } catch (e) { toast(e?.message || '无法打开登录窗口') }
}
function openEMDialog(platform) {
  linkTarget.value = platform
  emSite.value = platform === 'ScholarOne' ? 'ms' : 'jbf'
  accountsDlg.value?.close()
  emDlg.value?.showModal()
}
async function submitEM() {
  const raw = emSite.value.trim()
  let site = raw.toLowerCase()
  try { const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`); const code = url.pathname.split('/').filter(Boolean)[0]; if (code && /^[a-z0-9-]+$/i.test(code)) site = code.toLowerCase() } catch { /* bare code */ }
  if (!/^[a-z0-9-]+$/i.test(site)) { toast(linkTarget.value === 'ScholarOne' ? '请填写期刊代码，如 ms' : '请填写期刊代码，如 jbf'); return }
  emDlg.value?.close()
  await doLogin(linkTarget.value, site)
  toast(`已打开 ${site.toUpperCase()} 登录窗口，登录后关闭即可`)
}
async function doLogout(platform) {
  busy.value = platform
  try { await api.submissions.logout(platform); await reload(); toast(`已退出 ${platform}`) } catch (e) { toast(e?.message || '退出失败') } finally { busy.value = '' }
}
function openLinkDialog(platform) {
  linkTarget.value = platform
  linkText.value = ''
  linkProject.value = props.projectId ? String(props.projectId) : ''
  accountsDlg.value?.close()
  linkDlg.value?.showModal()
}
async function submitLinks() {
  const lines = linkText.value.split(/\n+/).map(s => s.trim()).filter(Boolean)
  if (!lines.length) { toast('请粘贴状态链接'); return }
  busy.value = linkTarget.value
  try {
    for (const line of lines) await api.submissions.addLink(line, linkProject.value ? Number(linkProject.value) : null)
    linkDlg.value?.close()
    await reload()
    toast(`已添加 ${lines.length} 个状态链接`)
  } catch (e) { toast(e?.message || '链接无效') } finally { busy.value = '' }
}
async function refresh(platform) {
  busy.value = platform || 'all'
  try {
    const res = await api.submissions.refresh(platform || null)
    await reload()
    if (res?.error) toast(`部分平台读取失败：${res.error}`)
    else toast(platform ? `已刷新 ${platform}` : '已刷新全部平台')
  } catch (e) { toast(e?.message || '刷新失败') } finally { busy.value = '' }
}

let unsubscribe = null
async function reload() {
  if (!api?.submissions?.list) return
  try {
    const res = await api.submissions.list()
    state.submissions = res?.submissions || []
    state.accounts = res?.accounts || []
    state.lastSync = res?.lastSync || 0
    error.value = ''
  } catch (e) { error.value = e?.message || '读取投稿失败' } finally { loading.value = false }
}
onMounted(() => {
  reload()
  unsubscribe = api?.submissions?.onChanged?.(() => reload()) || null
  window.addEventListener('keydown', onGlobalKeydown, true)
})
onBeforeUnmount(() => {
  unsubscribe?.()
  cancelAnimationFrame(turnRaf)
  clearTimeout(flyCloseTimer)
  clearTimeout(noticeTimer)
  window.removeEventListener('keydown', onGlobalKeydown, true)
})
watch(() => props.projectId, () => { flyEntryId.value = ''; flyStyle.display = 'none' })
watch(() => statusFilter.value, () => { turn.value = 0 })
watch(() => flipped.value, v => { if (v) listStatus.value = statusFilter.value })
</script>

<template>
  <section class="bp-submission-card bp-spine-scope" :class="{ 'subs-card--home': variant === 'home', 'subs-card--embed': variant === 'detail' }" aria-label="投稿进展">
    <header class="subs-head">
      <template v-if="variant === 'home'">
        <h3 class="subs-title">
          <svg class="subs-glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12 20 5l-4.5 15-3.4-6.2L4 12Z"/><path d="m12.1 13.8 3.6-3.6"/></svg>
          投稿进展
        </h3>
        <div v-if="!flipped" class="top-seg" role="tablist" aria-label="投稿状态筛选">
          <button type="button" role="tab" :class="{ on: statusFilter === 'pending' }" :aria-selected="statusFilter === 'pending'" @click="setStatusFilter('pending')">在投</button>
          <button type="button" role="tab" :class="{ on: statusFilter === 'accepted' }" :aria-selected="statusFilter === 'accepted'" @click="setStatusFilter('accepted')">录用</button>
        </div>
        <div class="subs-actions">
          <button type="button" class="pill" :class="{ 'is-spinning': busy === 'all' }" title="重新读取投稿状态" @click="refresh(null)">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 5v6h-6"/></svg>
            {{ busy === 'all' ? '刷新中' : '刷新' }}
          </button>
          <button type="button" class="pill" @click="openAccounts">账号</button>
          <button type="button" class="pill" :aria-pressed="flipped" :title="flipped ? '翻回卡片' : '翻面看列表'" @click="flipped = !flipped">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h11a4 4 0 0 1 4 4v1"/><path d="m15 4 4 3-4 3"/><path d="M20 17H9a4 4 0 0 1-4-4v-1"/><path d="m9 20-4-3 4-3"/></svg>
            <span>{{ flipped ? '卡片' : '列表' }}</span>
          </button>
        </div>
      </template>
      <template v-else>
        <div class="top-seg" role="tablist" aria-label="投稿状态筛选">
          <button type="button" role="tab" :class="{ on: statusFilter === 'pending' }" :aria-selected="statusFilter === 'pending'" @click="setStatusFilter('pending')">在投</button>
          <button type="button" role="tab" :class="{ on: statusFilter === 'accepted' }" :aria-selected="statusFilter === 'accepted'" @click="setStatusFilter('accepted')">录用</button>
          <button type="button" role="tab" :class="{ on: statusFilter === 'rejected' }" :aria-selected="statusFilter === 'rejected'" @click="setStatusFilter('rejected')">拒稿</button>
        </div>
        <label class="embed-search">
          <input v-model="query" type="search" :placeholder="statusFilter === 'pending' ? '搜索在投标题或稿号' : statusFilter === 'accepted' ? '搜索录用标题或稿号' : '搜索拒稿标题或稿号'" aria-label="搜索投稿">
        </label>
        <div class="subs-actions">
          <button type="button" class="pill" :class="{ 'is-spinning': busy === 'all' }" @click="refresh(null)">刷新</button>
          <button type="button" class="pill" @click="openAccounts">账号</button>
        </div>
      </template>
    </header>

    <p v-if="error" class="subs-error" role="alert">{{ error }}</p>

    <div v-if="variant === 'home'" class="subs-flip" :class="{ flipped }">
      <div class="subs-flip-inner">
        <div class="subs-face subs-face-front" :inert="flipped">
          <div v-if="loading" class="car-empty">正在读取投稿…</div>
          <div v-else-if="!statusRows.length" class="car-empty">
            <b>{{ statusFilter === 'pending' ? '当前没有在投的投稿' : '当前还没有录用的投稿' }}</b>
            <span>{{ statusFilter === 'pending' ? '点「账号」登录平台或添加状态链接后会自动出现' : '可切回「在投」查看进行中的稿件' }}</span>
          </div>
          <div
            v-else
            class="car-stage" tabindex="0" role="group" aria-label="投稿卡片扇形转盘，拖动或使用左右方向键旋转，点击卡片查看详情"
            @pointerdown="onStagePointerDown" @pointermove="onStagePointerMove" @pointerup="onStagePointerUp" @pointercancel="onStagePointerUp"
            @click="onStageClick" @keydown="onStageKeydown"
          >
            <div class="car-track">
              <div v-for="(s, i) in statusRows" :key="s.id" class="car-slot" :data-src-id="s.id" :data-sub-id="s.id" :style="slotStyle(i)">
                <div class="car-float">
                  <div class="sp-card" role="button" :data-sub-id="s.id" :style="cardVars(s)">
                    <div class="sp-spine" :data-j="s.p.j" v-html="spineMarkup(s.p, s)"></div>
                    <div class="sp-paper">
                      <div class="sp-top">
                        <span class="sp-abs">ABS<b v-if="absStarsText(s.abs)">{{ absStarsText(s.abs) }}</b></span>
                        <span class="sp-stamp" :class="s.st.stampCls">{{ s.st.stamp }}</span>
                      </div>
                      <strong class="sp-title">{{ s.title || '未命名投稿' }}</strong>
                      <div class="sp-stage" :class="s.st.cls">
                        <span class="sp-stage-num">{{ s.st.num }}</span>
                        <span class="sp-stage-copy"><b>{{ s.st.name }}</b><em>{{ s.st.raw }}</em></span>
                      </div>
                      <div class="sp-meta"><span>{{ s.date || '—' }}</span><span v-if="s.numShort">#{{ s.numShort }}</span></div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div class="subs-face subs-face-back" :inert="!flipped">
          <div class="subs-bar">
            <div class="top-seg back-seg" role="tablist" aria-label="列表状态筛选">
              <button type="button" role="tab" :class="{ on: listStatus === 'pending' }" :aria-selected="listStatus === 'pending'" @click="setListStatus('pending')">在投</button>
              <button type="button" role="tab" :class="{ on: listStatus === 'accepted' }" :aria-selected="listStatus === 'accepted'" @click="setListStatus('accepted')">录用</button>
              <button type="button" role="tab" :class="{ on: listStatus === 'rejected' }" :aria-selected="listStatus === 'rejected'" @click="setListStatus('rejected')">拒稿</button>
            </div>
            <input v-model="query" class="search-mini" type="search" placeholder="搜索标题、期刊或稿号" aria-label="搜索投稿">
          </div>
          <div class="list-scroll">
            <div v-if="!backGrouped.length" class="subs-empty"><b>{{ listStatus === 'pending' ? '没有在投投稿' : listStatus === 'accepted' ? '没有录用投稿' : '没有拒稿记录' }}</b><span>{{ query ? '换个关键词试试' : '可切换上方分段查看其他状态' }}</span></div>
            <div v-for="g in backGrouped" :key="g.key" class="li-group" :style="{ '--jc': g.jc }">
              <div class="li-group-head">{{ g.label }}<span>{{ g.list.length }} 篇</span></div>
              <button v-for="s in g.list" :key="s.id" type="button" class="li-row" :data-src-id="s.id" @click="openFly(s, $event.currentTarget)">
                <span class="li-left">
                  <span class="li-title" :title="s.title">{{ s.title || '未命名投稿' }}</span>
                  <span class="li-meta mono">{{ s.date || '—' }}<template v-if="s.numShort"> · #{{ s.numShort }}</template><template v-if="s.abs"> · ABS {{ s.abs }}</template></span>
                </span>
                <span class="sp-stamp" :class="s.st.stampCls">{{ s.st.stamp }}</span>
              </button>
            </div>
          </div>
        </div>
      </div>
      <div v-if="notice" class="subs-toast" role="status">{{ notice }}</div>
    </div>

    <div v-else class="subs-embed">
      <div class="list-scroll embed-scroll">
        <div v-if="loading" class="subs-empty"><span>正在读取投稿…</span></div>
        <div v-else-if="!detailRows.length" class="subs-empty">
          <b>{{ statusFilter === 'pending' ? '这个项目当前没有在投投稿' : statusFilter === 'accepted' ? '这个项目当前没有录用投稿' : '这个项目当前没有拒稿记录' }}</b>
          <span>{{ query ? '没有匹配搜索词的记录' : '可切换上方「在投 / 录用 / 拒稿」，或到「账号」同步投稿平台' }}</span>
        </div>
        <div v-for="s in detailRows" :key="s.id" class="li-group" :style="{ '--jc': s.p.jc }">
          <div class="li-group-head">{{ s.venue || s.source || '未注明期刊' }}<span v-if="s.p.j !== 'other'">{{ s.p.short }}</span></div>
          <button type="button" class="li-row" :data-src-id="s.id" @click="openFly(s, $event.currentTarget)">
            <span class="li-left">
              <span class="li-title" :title="s.title">{{ s.title || '未命名投稿' }}</span>
              <span class="li-meta mono">{{ s.date || '—' }}<template v-if="s.numShort"> · #{{ s.numShort }}</template><template v-if="s.abs"> · ABS {{ s.abs }}</template></span>
            </span>
            <span class="sp-stamp" :class="s.st.stampCls">{{ s.st.stamp }}</span>
          </button>
        </div>
      </div>
      <div v-if="notice" class="subs-toast embed-toast" role="status">{{ notice }}</div>
    </div>

    <dialog ref="accountsDlg" class="sdlg" aria-labelledby="subs-acct-title">
      <header class="sdlg-head">
        <div><h3 id="subs-acct-title">投稿平台账号</h3><p>登录后自动读取投稿；Elsevier 与 Editorial Express 用状态链接录入。特殊状态页也可让 AI 通过 MCP 自定义抓取脚本录入。</p></div>
        <button type="button" class="sdlg-x" aria-label="关闭" @click="accountsDlg?.close()">×</button>
      </header>
      <div class="sdlg-body">
        <div class="acct-list">
          <div v-for="a in acctList" :key="a.id" class="acct" :class="{ off: !a.connected && !a.linkOnly }">
            <span class="acct-glyph"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12 20 5l-4.5 15-3.4-6.2L4 12Z"/><path d="m12.1 13.8 3.6-3.6"/></svg></span>
            <div style="min-width:0">
              <div class="acct-name">{{ a.name }}<em>{{ a.kind }}</em></div>
              <div class="acct-status">
                <template v-if="a.linkOnly">{{ a.count ? `${a.count} 个状态链接` : '尚未添加状态链接' }}</template>
                <template v-else-if="a.multiSite">{{ a.account ? `${a.account.replace(/,/g, ' · ').toUpperCase()}${a.count ? ' · ' + a.count + ' 篇' : ''}` : '未连接' }}</template>
                <template v-else>{{ a.connected ? `${a.account || '已登录'}${a.syncedAt ? ' · ' + new Date(a.syncedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) : ''}` : '未连接' }}</template>
                <template v-if="a.error"> · {{ a.error }}</template>
              </div>
            </div>
            <div class="acct-actions">
              <template v-if="a.linkOnly">
                <button type="button" class="pill primary" @click="openLinkDialog(a.id)">添加链接</button>
              </template>
              <template v-else-if="a.multiSite">
                <button type="button" class="pill" :disabled="busy === a.id" @click="refresh(a.id)">刷新</button>
                <button type="button" class="pill primary" @click="openEMDialog(a.id)">登录</button>
                <button v-if="a.connected" type="button" class="pill" :disabled="busy === a.id" @click="doLogout(a.id)">退出</button>
              </template>
              <template v-else-if="a.connected">
                <button type="button" class="pill" :disabled="busy === a.id" @click="refresh(a.id)">刷新</button>
                <button type="button" class="pill" :disabled="busy === a.id" @click="doLogout(a.id)">退出</button>
              </template>
              <button v-else type="button" class="pill primary" @click="doLogin(a.id)">登录</button>
            </div>
          </div>
        </div>
      </div>
      <footer class="sdlg-foot">
        <button type="button" class="pill" :disabled="Boolean(busy)" @click="refresh(null)">全部刷新</button>
        <span class="spacer"></span>
        <button type="button" class="pill" @click="accountsDlg?.close()">关闭</button>
      </footer>
    </dialog>

    <dialog ref="emDlg" class="sdlg" aria-labelledby="subs-em-title">
      <header class="sdlg-head">
        <div><h3 id="subs-em-title">登录 {{ linkTarget }}</h3><p v-if="linkTarget === 'ScholarOne'">ScholarOne（mc.manuscriptcentral.com/&lt;站点&gt;）：填入期刊代码（<b>ms</b> = Management Science，或粘贴站点链接），在打开的站点登录后按窗口提示完成读取。</p><p v-else>Editorial Manager（editorialmanager.com/&lt;站点&gt;）：填入期刊代码（如 <b>jbf</b> = Journal of Banking &amp; Finance，或粘贴站点链接），在打开的站点登录后关闭窗口即可自动读取。</p></div>
        <button type="button" class="sdlg-x" aria-label="关闭" @click="emDlg?.close()">×</button>
      </header>
      <div class="sdlg-body">
        <label class="field">期刊代码或站点链接
          <input v-model="emSite" class="em-input" :placeholder="linkTarget === 'ScholarOne' ? 'ms，或 https://mc.manuscriptcentral.com/ms' : 'jbf，或 https://www.editorialmanager.com/jbf/default.aspx'" spellcheck="false" @keydown.enter.prevent="submitEM">
        </label>
      </div>
      <footer class="sdlg-foot">
        <span class="spacer"></span>
        <button type="button" class="pill" @click="emDlg?.close()">取消</button>
        <button type="button" class="pill primary" @click="submitEM">打开登录页</button>
      </footer>
    </dialog>

    <dialog ref="linkDlg" class="sdlg" aria-labelledby="subs-link-title">
      <header class="sdlg-head">
        <div><h3 id="subs-link-title">添加{{ linkTarget }} 状态链接</h3><p>每篇一条状态链接，粘贴后自动读取状态。</p></div>
        <button type="button" class="sdlg-x" aria-label="关闭" @click="linkDlg?.close()">×</button>
      </header>
      <div class="sdlg-body">
        <label class="field">状态链接
          <textarea v-model="linkText" rows="4" spellcheck="false" :placeholder="linkTarget === 'Elsevier' ? 'https://track.authorhub.elsevier.com/?uuid=…' : 'https://editorialexpress.com/cgi-bin/e-editor/e-checksub.cgi?dbase=raps&user_id=…&manuscript=…&password=…'"></textarea>
        </label>
        <label v-if="variant === 'home' && projects.length" class="field">关联项目
          <select v-model="linkProject">
            <option value="">不关联</option>
            <option v-for="p in projects" :key="p.id" :value="String(p.id)">{{ p.name }}</option>
          </select>
        </label>
      </div>
      <footer class="sdlg-foot">
        <span class="spacer"></span>
        <button type="button" class="pill" @click="linkDlg?.close()">取消</button>
        <button type="button" class="pill primary" :disabled="Boolean(busy)" @click="submitLinks">{{ busy ? '读取中…' : '添加并读取' }}</button>
      </footer>
    </dialog>

    <Teleport to="body">
      <div v-if="flyView" class="bp-spine-scope bp-fly-scope">
        <div class="fly-veil" :class="{ show: flyOpen }" @click="closeFly"></div>
        <article ref="flyEl" class="fly-card" :class="{ 'is-open': flyOpen, 'no-anim': !flyAnim }" :style="[flyCardVars, flyStyle]" role="dialog" aria-modal="true" aria-label="投稿详情">
          <div class="sp-spine" :data-j="flyView.p.j" v-html="spineMarkup(flyView.p, flyView)"></div>
          <div class="fly-paper">
            <div class="sp-top">
              <span class="sp-abs">ABS<b v-if="absStarsText(flyView.abs)">{{ absStarsText(flyView.abs) }}</b><template v-if="flyView.abs">（{{ flyView.abs }}）</template></span>
              <span class="sp-stamp" :class="flyView.st.stampCls">{{ flyView.st.stamp }}</span>
            </div>
            <div class="fly-title">{{ flyView.title || '未命名投稿' }}</div>
            <div class="sp-stage" :class="flyView.st.cls">
              <span class="sp-stage-num">{{ flyView.st.num }}</span>
              <span class="sp-stage-copy"><b>{{ flyView.st.name }}</b><em>{{ flyView.st.raw }}</em></span>
            </div>
            <dl class="fly-dl">
              <div><dt>标题</dt><dd><input class="fly-input" :value="flyView.title" placeholder="填写论文标题" aria-label="论文标题" @change="flySetTitle"></dd></div>
              <div><dt>期刊</dt><dd>{{ flyView.venue || '—' }}</dd></div>
              <div><dt>投稿平台</dt><dd>{{ flyView.source || '—' }}</dd></div>
              <div><dt>稿件编号</dt><dd class="mono">{{ flyView.number ? '#' + flyView.number : '—' }}</dd></div>
              <div><dt>投稿日期</dt><dd class="mono">{{ flyView.date || '—' }}</dd></div>
              <div><dt>ABS 星级</dt><dd>
                <select class="fly-select" :value="flyView.abs || ''" aria-label="ABS 星级" @change="flySetAbs">
                  <option value="">未设置</option><option value="4*">4* ★★★★★</option><option value="4">4 ★★★★</option><option value="3">3 ★★★</option><option value="2">2 ★★</option><option value="1">1 ★</option>
                </select>
              </dd></div>
              <div v-if="variant === 'home' && projects.length"><dt>所属项目</dt><dd>
                <select class="fly-select" :value="flyView.projectId ? String(flyView.projectId) : ''" aria-label="所属项目" @change="flySetProject">
                  <option value="">未关联项目</option>
                  <option v-if="flyView.projectId && !projects.some(p => Number(p.id) === Number(flyView.projectId))" :value="String(flyView.projectId)">{{ flyView.projectName || '当前关联项目' }}</option>
                  <option v-for="p in projects" :key="p.id" :value="String(p.id)">{{ p.name }}</option>
                </select>
              </dd></div>
              <div v-else><dt>所属项目</dt><dd>{{ flyView.projectName || (projectId ? '当前项目' : '未关联项目') }}</dd></div>
            </dl>
            <div v-if="flyView.note" class="fly-note">{{ flyView.note }}</div>
            <div class="fly-foot">
              <button v-if="flyView.statusUrl || PLATFORM_URLS[flyView.source]" type="button" class="pill" @click="flyOpenLink">{{ flyView.statusUrl ? '打开状态页 ↗' : '在网站查看 ↗' }}</button>
              <span style="flex:1"></span>
              <button type="button" class="pill" @click="closeFly">关闭</button>
            </div>
          </div>
        </article>
      </div>
    </Teleport>
  </section>
</template>

<style>

.bp-spine-scope {
  --paper:#fdfcf8;--ink:#17181a;--ink-2:#3c3b37;--ink-4:#6f6e68;--ink-5:#85847e;--rust:#b8431c;--green:#15803d;
  --serif:"Iowan Old Style","Palatino Linotype","Book Antiqua",Georgia,serif;
  --mono:ui-monospace,"SFMono-Regular",Menlo,Consolas,monospace;
}
.bp-spine-scope *, .bp-spine-scope *::before, .bp-spine-scope *::after { box-sizing: border-box; }
.bp-submission-card { font-family: Inter,-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC",sans-serif; }
.bp-submission-card button, .bp-submission-card input, .bp-submission-card select, .bp-submission-card textarea,
.bp-spine-scope .fly-card button, .bp-spine-scope .fly-card input, .bp-spine-scope .fly-card select { font: inherit; color: inherit; }
.bp-submission-card button, .bp-spine-scope .fly-card button { cursor: pointer; }

.bp-submission-card.subs-card--home { display: flex; flex-direction: column; min-width: 0; min-height: 0; height: 100%; padding: 9px 11px 10px; overflow: hidden; border: 1px solid var(--bm-border-subtle, rgba(23,24,26,.09)); border-radius: 15px; background: var(--bm-bg-card, #fff); box-shadow: 0 1px 2px rgba(23,24,26,.02); color: var(--bm-text-primary, #17181a); font-size: 12px; }
.bp-submission-card.subs-card--embed { position: relative; border: 0; background: transparent; padding: 0; color: var(--bm-text-primary, #17181a); }
.bp-submission-card .subs-head { display: flex; align-items: center; flex-wrap: nowrap; gap: 6px; padding: 0 1px 8px; min-height: 28px; }
.bp-submission-card .subs-title { display: flex; align-items: center; gap: 4px; margin: 0; font-size: 12.5px; font-weight: 650; white-space: nowrap; flex: none; color: var(--bm-text-primary, #17181a); }
.bp-submission-card .subs-glyph { width: 13px; height: 13px; color: var(--bm-text-muted, #85847e); flex: none; }
.bp-submission-card .subs-actions { margin-left: auto; display: flex; align-items: center; gap: 4px; flex: none; }
.bp-submission-card .top-seg { display: inline-flex; padding: 2px; border-radius: 999px; background: var(--bm-bg-hover, #f1f1f0); flex: none; }
.bp-submission-card .top-seg button { height: 20px; padding: 0 9px; border: 0; border-radius: 999px; background: transparent; color: var(--bm-text-muted, #6f6e68); font-size: 10.5px; font-weight: 500; white-space: nowrap; }
.bp-submission-card .top-seg button.on { background: var(--bm-bg-card, #fff); color: var(--bm-text-primary, #17181a); font-weight: 650; box-shadow: 0 1px 2px rgba(23,24,26,.1); }
.bp-submission-card .pill { display: inline-flex; align-items: center; justify-content: center; gap: 3px; height: 23px; padding: 0 8px; border: 1px solid var(--bm-border-default, rgba(23,24,26,.09)); border-radius: 999px; background: var(--bm-bg-card, #fff); color: var(--bm-text-secondary, #5c5b56); font-size: 10px; font-weight: 500; white-space: nowrap; transition: background .15s, border-color .15s; }
.bp-submission-card .pill:hover { background: var(--bm-bg-hover, #f7f7f6); border-color: var(--bm-border-strong, rgba(23,24,26,.17)); }
.bp-submission-card .pill:disabled { opacity: .55; cursor: default; }
.bp-submission-card .pill svg { width: 11px; height: 11px; flex: none; }
.bp-submission-card .pill.is-spinning svg { animation: subsSpin 1s linear infinite; }
.bp-submission-card .pill.primary { background: color-mix(in srgb, var(--bm-accent-blue, #0092dd) 18%, var(--bm-bg-card, #fff)); border-color: color-mix(in srgb, var(--bm-accent-blue, #0092dd) 26%, transparent); color: color-mix(in srgb, var(--bm-accent-blue, #0092dd) 46%, var(--bm-text-primary, #17181a)); }
.bp-submission-card .subs-error { margin: 0 0 4px; color: #b8431c; font-size: 10.5px; }
@keyframes subsSpin { to { transform: rotate(360deg); } }

.bp-submission-card .subs-flip { position: relative; perspective: 2000px; flex: 1; min-height: 0; }
.bp-submission-card .subs-flip-inner { display: grid; grid-template-columns: minmax(0, 1fr); height: 100%; transform-style: preserve-3d; transition: transform 640ms cubic-bezier(.22,1,.36,1); }
.bp-submission-card .subs-flip.flipped .subs-flip-inner { transform: rotateY(180deg); }
.bp-submission-card .subs-face { min-width: 0; height: 100%; backface-visibility: hidden; -webkit-backface-visibility: hidden; }
.bp-submission-card .subs-face-front { position: relative; display: flex; flex-direction: column; align-items: center; justify-content: center; }
.bp-submission-card .subs-face-back { position: absolute; inset: 0; height: auto; overflow: hidden; transform: rotateY(180deg); pointer-events: none; display: flex; flex-direction: column; z-index: 2; }
.bp-submission-card .subs-face-front { z-index: 1; }
.bp-submission-card .subs-flip:not(.flipped) .subs-face-back { pointer-events: none; }
.bp-submission-card .subs-flip.flipped .subs-face-front { pointer-events: none; }
.bp-submission-card .subs-flip.flipped .subs-face-back { pointer-events: auto; }

.bp-submission-card .car-stage { position: relative; width: 100%; max-width: 384px; height: 239px; flex: none; cursor: grab; touch-action: pan-y; user-select: none; outline: none; }
.bp-submission-card .car-stage:active { cursor: grabbing; }
.bp-submission-card .car-stage:focus-visible { outline: 2px solid #2231dd; outline-offset: 2px; border-radius: 14px; }
.bp-submission-card .car-track { position: absolute; inset: 0; }
.bp-submission-card .car-slot { position: absolute; left: 50%; top: 47%; width: 176px; height: 197px; will-change: transform; }
.bp-submission-card .car-float { width: 100%; height: 100%; animation: subsCardFloat var(--dur, 6s) ease-in-out var(--delay, 0s) infinite alternate; animation-play-state: var(--play, running); }
.bp-submission-card .car-stage:active .car-float { animation-play-state: paused; }
@keyframes subsCardFloat { from { transform: translateY(-3px); } to { transform: translateY(5px); } }
.bp-submission-card .sp-card { font-family: Inter,-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif; user-select: none; -webkit-user-select: none; }
.bp-submission-card .car-empty { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 5px; height: 196px; padding: 0 14px; color: var(--bm-text-muted, #85847e); font-size: 11px; text-align: center; }
.bp-submission-card .car-empty b { font-size: 11.5px; color: var(--bm-text-secondary, #5c5b56); font-weight: 600; }

.bp-submission-card .subs-bar { display: flex; align-items: center; gap: 6px; padding-bottom: 6px; flex: none; }
.bp-submission-card .back-seg button { padding: 0 7px; font-size: 10px; }
.bp-submission-card .subs-bar .search-mini { flex: 1; min-width: 0; width: auto; }
.bp-submission-card .search-mini { width: 100%; height: 23px; padding: 0 9px; border: 1px solid var(--bm-border-default, rgba(23,24,26,.09)); border-radius: 999px; background: var(--bm-bg-card, #fff); color: var(--bm-text-primary, #17181a); font-size: 10.5px; outline: 0; }
.bp-submission-card .search-mini:focus { border-color: var(--bm-border-strong, rgba(23,24,26,.17)); }
.bp-submission-card .list-scroll { flex: 1; min-height: 0; overflow-y: auto; scrollbar-width: none; -ms-overflow-style: none; overscroll-behavior: contain; }
.bp-submission-card .list-scroll::-webkit-scrollbar { display: none; width: 0; height: 0; }
.bp-submission-card .li-group { margin-bottom: 5px; }
.bp-submission-card .li-group-head { display: flex; align-items: center; gap: 6px; padding: 3px 2px; color: var(--bm-text-secondary, #3c3b37); font-size: 10.5px; font-weight: 650; }
.bp-submission-card .li-group-head::before { content: ''; width: 3px; height: 11px; border-radius: 2px; background: var(--jc); flex: none; }
.bp-submission-card .li-group-head span { margin-left: auto; font-size: 9.5px; font-weight: 400; color: var(--bm-text-muted, #85847e); }
.bp-submission-card .li-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 6px; align-items: center; width: 100%; padding: 5px 8px; border: 1px solid var(--bm-border-subtle, rgba(23,24,26,.06)); border-radius: 8px; background: var(--bm-bg-card, #fff); text-align: left; }
.bp-submission-card .li-row + .li-row { margin-top: 3px; }
.bp-submission-card .li-row:hover { border-color: var(--bm-border-strong, rgba(23,24,26,.17)); }
.bp-submission-card .li-left { display: block; min-width: 0; }
.bp-submission-card .li-title { display: block; overflow: hidden; font: 600 10.5px/1.35 var(--serif, Georgia, serif); color: var(--bm-text-primary, #17181a); white-space: nowrap; text-overflow: ellipsis; }
.bp-submission-card .li-meta { display: block; margin-top: 2px; color: var(--bm-text-muted, #85847e); font-size: 9.5px; font-variant-numeric: tabular-nums; }
.bp-submission-card .li-row .sp-stamp { flex: none; }
.bp-submission-card .mono { font-family: ui-monospace,"SFMono-Regular",Menlo,Consolas,monospace; font-variant-numeric: tabular-nums; }
.bp-submission-card .subs-empty { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px; padding: 22px 12px; color: var(--bm-text-muted, #85847e); font-size: 10.5px; text-align: center; }
.bp-submission-card .subs-empty b { color: var(--bm-text-secondary, #5c5b56); font-size: 11px; font-weight: 600; }
.bp-submission-card .subs-toast { position: absolute; left: 50%; bottom: 6px; transform: translateX(-50%); z-index: 300; padding: 5px 11px; border-radius: 999px; background: rgba(23,24,26,.88); color: #fff; font-size: 10.5px; white-space: nowrap; pointer-events: none; max-width: 92%; overflow: hidden; text-overflow: ellipsis; }
.bp-submission-card .subs-embed .embed-toast { position: fixed; bottom: 22px; z-index: 1200; }
.bp-submission-card .embed-search { flex: 1; min-width: 60px; max-width: 200px; }
.bp-submission-card .embed-search input { width: 100%; height: 23px; padding: 0 9px; border: 1px solid var(--bm-border-default, rgba(23,24,26,.09)); border-radius: 999px; background: var(--bm-bg-card, #fff); color: var(--bm-text-primary, #17181a); font-size: 10.5px; outline: 0; }
.bp-submission-card .embed-scroll { max-height: 380px; padding-bottom: 2px; }

.bp-submission-card .sdlg { margin: auto; width: min(440px, calc(100% - 32px)); max-height: min(640px, calc(100% - 40px)); padding: 0; border: 1px solid var(--bm-border-default, rgba(23,24,26,.09)); border-radius: 16px; background: var(--bm-bg-card, #fff); color: var(--bm-text-primary, #17181a); box-shadow: 0 30px 80px -20px rgba(23,24,26,.4); overflow: hidden; font-family: Inter,-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif; }
.bp-submission-card .sdlg::backdrop { background: rgba(23,24,26,.28); backdrop-filter: blur(4px); }
.bp-submission-card .sdlg-head { display: flex; align-items: flex-start; gap: 10px; padding: 13px 14px 8px; }
.bp-submission-card .sdlg-head h3 { margin: 0; font-size: 14px; font-weight: 600; }
.bp-submission-card .sdlg-head p { margin: 2px 0 0; color: var(--bm-text-muted, #85847e); font-size: 10.5px; line-height: 1.5; }
.bp-submission-card .sdlg-x { margin-left: auto; display: grid; place-items: center; width: 22px; height: 22px; border: 0; border-radius: 999px; background: transparent; color: var(--bm-text-muted, #85847e); font-size: 16px; line-height: 1; flex: none; }
.bp-submission-card .sdlg-x:hover { background: var(--bm-bg-hover, #f7f7f6); }
.bp-submission-card .sdlg-body { padding: 2px 14px 8px; overflow-y: auto; max-height: min(470px, 60vh); display: grid; gap: 8px; }
.bp-submission-card .sdlg-foot { display: flex; align-items: center; gap: 6px; padding: 8px 14px 12px; border-top: 1px solid var(--bm-border-subtle, rgba(23,24,26,.06)); }
.bp-submission-card .sdlg-foot .spacer { flex: 1; }
.bp-submission-card .acct-list { display: grid; gap: 5px; }
.bp-submission-card .acct { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: 8px; align-items: center; padding: 7px 8px; border: 1px solid var(--bm-border-subtle, rgba(23,24,26,.06)); border-radius: 10px; background: var(--bm-bg-hover, #f7f7f6); }
.bp-submission-card .acct.off { background: var(--bm-bg-card, #fff); border-style: dashed; }
.bp-submission-card .acct-glyph { display: grid; place-items: center; width: 25px; height: 25px; border-radius: 8px; background: var(--bm-bg-card, #fff); border: 1px solid var(--bm-border-subtle, rgba(23,24,26,.06)); color: var(--bm-text-secondary, #5c5b56); flex: none; }
.bp-submission-card .acct-glyph svg { width: 13px; height: 13px; }
.bp-submission-card .acct-name { display: flex; align-items: center; gap: 5px; min-width: 0; font-size: 11px; font-weight: 600; }
.bp-submission-card .acct-name em { font: 9px ui-monospace, Menlo, monospace; font-style: normal; color: var(--bm-text-muted, #85847e); font-weight: 400; white-space: nowrap; }
.bp-submission-card .acct-status { margin-top: 1px; overflow: hidden; color: var(--bm-text-muted, #85847e); font-size: 9.5px; white-space: nowrap; text-overflow: ellipsis; }
.bp-submission-card .acct-actions { display: flex; align-items: center; gap: 4px; }
.bp-submission-card .field { display: grid; gap: 4px; color: var(--bm-text-muted, #85847e); font-size: 10px; font-weight: 500; }
.bp-submission-card .em-input, .bp-submission-card .field textarea, .bp-submission-card .field select { width: 100%; border: 1px solid var(--bm-border-default, rgba(23,24,26,.09)); border-radius: 9px; background: var(--bm-bg-hover, #f7f7f6); padding: 6px 8px; font: 11px/1.55 ui-monospace, Menlo, monospace; color: var(--bm-text-primary, #17181a); outline: 0; }
.bp-submission-card .em-input { height: 30px; }
.bp-submission-card .field textarea { resize: vertical; }
.bp-submission-card .field select { font-family: inherit; }

.bp-spine-scope .fly-veil { position: fixed; inset: 0; z-index: 1000; background: rgba(23,24,26,.24); backdrop-filter: blur(3px); opacity: 0; pointer-events: none; transition: opacity .25s ease; }
.bp-spine-scope .fly-veil.show { opacity: 1; pointer-events: auto; }
.bp-spine-scope .fly-card { position: fixed; z-index: 1001; flex-direction: row; overflow: hidden; border: 1px solid var(--bm-border-default, rgba(23,24,26,.14)); background: var(--bm-bg-card, #fff); color: var(--bm-text-primary, #17181a); box-shadow: 0 26px 64px -20px rgba(23,24,26,.36); transition: left .42s cubic-bezier(.22,1,.36,1), top .42s cubic-bezier(.22,1,.36,1), width .42s cubic-bezier(.22,1,.36,1), height .42s cubic-bezier(.22,1,.36,1), border-radius .42s cubic-bezier(.22,1,.36,1); will-change: left, top, width, height; font-family: Inter,-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif; text-align: left; cursor: default; }
.bp-spine-scope .fly-card.no-anim { transition: none; }
.bp-spine-scope .fly-paper { width: 358px; flex: none; min-width: 0; padding: 14px 15px 13px; display: flex; flex-direction: column; background: var(--bm-bg-card, #fdfcf8); opacity: 0; transition: opacity .2s ease; overflow-y: auto; scrollbar-width: none; }
.bp-spine-scope .fly-paper::-webkit-scrollbar { display: none; }
.bp-spine-scope .fly-card.is-open .fly-paper { opacity: 1; }
.bp-spine-scope .fly-title { margin-top: 9px; color: var(--bm-text-primary, #1d1c19); font-family: var(--serif); font-size: 1.04rem; line-height: 1.34; font-weight: 600; letter-spacing: -.01em; overflow-wrap: anywhere; }
.bp-spine-scope .fly-card .sp-stage { margin-top: 11px; min-height: 50px; padding: 6px 9px; }
.bp-spine-scope .fly-card .sp-stage-num { font-size: 1.8rem; min-width: 29px; }
.bp-spine-scope .fly-card .sp-stage-copy b { font-size: .74rem; }
.bp-spine-scope .fly-card .sp-stage-copy em { font-size: .62rem; }
.bp-spine-scope .fly-dl { display: grid; gap: 5px; margin: 11px 0 0; padding-top: 9px; border-top: 1px solid var(--bm-border-subtle, rgba(23,24,26,.06)); }
.bp-spine-scope .fly-dl > div { display: flex; align-items: baseline; gap: 9px; font-size: 11px; }
.bp-spine-scope .fly-dl dt { width: 52px; flex: none; color: var(--bm-text-muted, #85847e); }
.bp-spine-scope .fly-dl dd { margin: 0; min-width: 0; flex: 1; color: var(--bm-text-secondary, #3c3b37); line-height: 1.45; word-break: break-word; }
.bp-spine-scope .fly-dl .mono { font-family: var(--mono); font-variant-numeric: tabular-nums; }
.bp-spine-scope .fly-input { width: 100%; height: 23px; padding: 0 6px; border: 1px solid var(--bm-border-default, rgba(23,24,26,.1)); border-radius: 6px; background: var(--bm-bg-card, #fff); color: var(--bm-text-primary, #17181a); font-size: 10.5px; outline: 0; }
.bp-spine-scope .fly-select { max-width: 210px; height: 23px; padding: 0 5px; border: 1px solid var(--bm-border-default, rgba(23,24,26,.1)); border-radius: 6px; background: var(--bm-bg-card, #fff); color: var(--bm-text-secondary, #3c3b37); font-size: 10.5px; }
.bp-spine-scope .fly-input:focus, .bp-spine-scope .fly-select:focus { border-color: var(--bm-border-strong, rgba(23,24,26,.25)); }
.bp-spine-scope .fly-note { margin-top: 8px; padding: 6px 8px; border-radius: 8px; background: var(--bm-bg-hover, #f7f5ef); color: var(--bm-text-secondary, #5c5b56); font-size: 10px; line-height: 1.5; }
.bp-spine-scope .fly-foot { display: flex; align-items: center; gap: 6px; margin-top: 11px; }
.bp-spine-scope .fly-foot .pill { display: inline-flex; align-items: center; justify-content: center; height: 24px; padding: 0 10px; border: 1px solid var(--bm-border-default, rgba(23,24,26,.1)); border-radius: 999px; background: var(--bm-bg-card, #fff); color: var(--bm-text-secondary, #3c3b37); font-size: 10.5px; font-weight: 500; }

@media (prefers-reduced-motion: reduce) {
  .bp-submission-card .subs-flip-inner, .bp-spine-scope .fly-card, .bp-spine-scope .fly-veil { transition: none; }
  .bp-submission-card .car-float { animation: none; }
  .bp-submission-card .pill.is-spinning svg { animation: none; }
}

.bp-spine-scope .sp-card{ --jc:#545e68;--jc-soft:rgba(84,94,104,.1);
  display:flex;width:176px;height:197px;overflow:hidden;
  border:1px solid color-mix(in srgb,var(--jc) 26%,rgba(23,24,26,.14));
  border-radius:13px;background:var(--paper);
  box-shadow:0 1px 2px rgba(23,24,26,.05),0 12px 24px -16px rgba(23,24,26,.28);
  color:var(--ink);text-align:left;cursor:pointer;will-change:transform;
  container-type:inline-size;
  transition:border-color .18s ease; }
.bp-spine-scope .sp-card:hover{ border-color:color-mix(in srgb,var(--jc) 62%,transparent) }
.bp-spine-scope .sp-paper{ display:flex;flex-direction:column;flex:1;min-width:0;padding:9px 10px 8px 10px;background:linear-gradient(180deg,#fffefa 0%,#fbfaf5 100%) }
.bp-spine-scope .sp-top{ display:flex;align-items:center;justify-content:space-between;gap:4px;min-height:18px }
.bp-spine-scope .sp-abs{ font:500 .58rem/1 var(--mono);color:var(--ink-5);white-space:nowrap }
.bp-spine-scope .sp-abs b{ color:#946715;font-weight:700;letter-spacing:.3px;margin-left:2px }
.bp-spine-scope .sp-stamp{ display:inline-flex;align-items:center;height:18px;padding:0 5px;border:1px solid currentColor;border-radius:4px;font-size:.61rem;line-height:1;font-weight:650;white-space:nowrap }
.bp-spine-scope .sp-stamp.is-review{ background:rgba(138,106,37,.08);color:#7a5e20 }
.bp-spine-scope .sp-stamp.is-admin{ background:rgba(63,79,196,.08);color:#3a48b0 }
.bp-spine-scope .sp-stamp.is-revise{ background:rgba(63,79,196,.08);color:#3a48b0 }
.bp-spine-scope .sp-stamp.is-accepted{ background:rgba(21,128,61,.09);color:#12763a }
.bp-spine-scope .sp-stamp.is-rejected{ background:rgba(184,67,28,.09);color:#a83d19 }
.bp-spine-scope .sp-title{ display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden;min-height:5.12em;margin-top:6px;color:#1d1c19;font-family:var(--serif);font-size:.78rem;line-height:1.28;font-weight:600;letter-spacing:-.01em;overflow-wrap:anywhere;text-wrap:pretty }
.bp-spine-scope .sp-stage{ display:flex;align-items:center;gap:7px;min-height:44px;margin-top:7px;padding:5px 7px;border-left:2px solid var(--jc);border-radius:0 7px 7px 0;background:color-mix(in srgb,var(--jc) 8%,#f7f5ef) }
.bp-spine-scope .sp-stage-num{ min-width:24px;color:var(--jc);font:600 1.5rem/1 var(--serif);letter-spacing:-.05em;font-variant-numeric:lining-nums tabular-nums }
.bp-spine-scope .sp-stage.is-rejected .sp-stage-num{ color:var(--rust) }
.bp-spine-scope .sp-stage.is-accepted .sp-stage-num{ color:var(--green) }
.bp-spine-scope .sp-stage-copy{ display:grid;gap:2px;min-width:0 }
.bp-spine-scope .sp-stage-copy b{ overflow:hidden;color:var(--ink-2);font-size:.67rem;line-height:1.2;font-weight:650;white-space:nowrap;text-overflow:ellipsis }
.bp-spine-scope .sp-stage-copy em{ overflow:hidden;color:var(--ink-4);font:500 .58rem/1.2 var(--mono);font-style:normal;white-space:nowrap;text-overflow:ellipsis }
.bp-spine-scope .sp-stage.is-rejected .sp-stage-copy b, .bp-spine-scope .sp-stage.is-rejected .sp-stage-copy em{ color:#a83d19 }
.bp-spine-scope .sp-stage.is-accepted .sp-stage-copy b, .bp-spine-scope .sp-stage.is-accepted .sp-stage-copy em{ color:#12763a }
.bp-spine-scope .sp-meta{ display:flex;align-items:center;justify-content:space-between;gap:4px;margin-top:auto;padding-top:7px;color:var(--ink-5);font:500 .6rem/1.2 var(--mono);font-variant-numeric:tabular-nums;white-space:nowrap }
.bp-spine-scope .sp-spine{ position:relative;flex:none;width:32px;height:100%;overflow:hidden;border-right:1px solid rgba(23,24,26,.15);background:#4b5563 }
.bp-spine-scope .v-lbl{ writing-mode:vertical-rl;transform:rotate(180deg);display:block;white-space:nowrap }
.bp-spine-scope .sp-spine[data-j=jfe]{ background:#f62f2e;padding:6px 3px;display:flex }
.bp-spine-scope .jfe-panel{ flex:1;width:100%;background:#f1b107;border:1.5px solid #fddc99;border-radius:5px;display:flex;flex-direction:column;align-items:center;padding:6px 1px 7px }
.bp-spine-scope .jfe-tree{ width:13px;height:14px;color:#2a1900;flex:none }
.bp-spine-scope .jfe-tree svg{ width:100%;height:100% }
.bp-spine-scope .jfe-lbl{ font:700 13px/1 "Times New Roman",Times,serif;color:#fffdf4;letter-spacing:.1em;text-shadow:0 1px 0 rgba(156,98,0,.32);margin:auto 0 }
.bp-spine-scope .jfe-econ{ font:700 6px/1 "Times New Roman",Times,serif;color:#fffdf4;letter-spacing:.14em }
.bp-spine-scope .sp-spine[data-j=jf]{ background:#6c2f1d;display:flex;flex-direction:column }
.bp-spine-scope .jf-mast{ width:100%;height:47px;flex:none;display:flex;flex-direction:column;align-items:center;justify-content:center;color:#f5eee2 }
.bp-spine-scope .jf-the{ font:italic 400 8.5px/1 "Baskerville",Georgia,serif }
.bp-spine-scope .jf-fin{ margin-top:3px;font:700 12.5px/1 "Baskerville","Times New Roman",serif;letter-spacing:.2em;padding-left:.2em }
.bp-spine-scope .jf-vol{ width:100%;height:8px;flex:none;background:linear-gradient(90deg,transparent 16%,rgba(108,47,29,.65) 16% 28%,transparent 28% 41%,rgba(108,47,29,.65) 41% 60%,transparent 60% 74%,rgba(108,47,29,.65) 74% 84%,transparent 84%) center/100% 1px no-repeat,#fff;border-bottom:2px solid #6c2f1d }
.bp-spine-scope .jf-body{ flex:1;width:100%;background:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3.5px;padding:7px 0 }
.bp-spine-scope .jf-row{ display:block;width:13px;height:1px;background:#cfc9c0;border-radius:1px }
.bp-spine-scope .jf-vert{ font:600 10.5px/1 "Baskerville",Georgia,serif;color:#3d2115;letter-spacing:.05em;margin:4px 0 }
.bp-spine-scope .jf-foot{ height:16px;flex:none;width:100%;display:flex;align-items:center;justify-content:center }
.bp-spine-scope .jf-foot span{ font:italic 400 7px/1 "Baskerville",Georgia,serif;color:#f5eee2;letter-spacing:.12em }
.bp-spine-scope .sp-spine[data-j=rfs], .bp-spine-scope .sp-spine[data-j=raps]{ background:#e5e6e6;padding:10px 2px 0;display:flex;flex-direction:column;align-items:center }
.bp-spine-scope .sfs-words{ margin:auto 0;padding-bottom:20px;display:flex;flex-direction:column;align-items:center;position:relative;z-index:1 }
.bp-spine-scope .sfs-hl{ font:800 15.5px/1 "Helvetica Neue",Arial,sans-serif;letter-spacing:.09em }
.bp-spine-scope .sp-spine[data-j=rfs] .sfs-hl{ color:#0069aa }
.bp-spine-scope .sp-spine[data-j=raps] .sfs-hl{ color:#367c2b }
.bp-spine-scope .sp-wave{ position:absolute;left:0;bottom:0;width:100%;height:36px }
.bp-spine-scope .sp-spine[data-j=jfqa]{ background-color:#5f577c;background-image:conic-gradient(rgba(255,255,255,.045) 90deg,transparent 90deg 180deg,rgba(255,255,255,.045) 180deg 270deg,transparent 270deg);background-size:14px 14px;padding:10px 2px 10px;display:flex;flex-direction:column;align-items:center }
.bp-spine-scope .jfqa-shield{ width:14px;height:17px;color:#fff;flex:none;position:relative;z-index:1 }
.bp-spine-scope .jfqa-ghost{ position:absolute;right:-3px;top:40px;bottom:46px;display:flex;flex-direction:column;justify-content:space-evenly;font:700 26px/1 Georgia,"Times New Roman",serif;color:rgba(158,151,186,.34);pointer-events:none }
.bp-spine-scope .jfqa-mid{ margin-top:auto;position:relative;z-index:1;display:flex;flex-direction:column;align-items:center }
.bp-spine-scope .jfqa-lbl{ font:700 12px/1 "Helvetica Neue",Arial,sans-serif;color:#f0e080;letter-spacing:.09em }
.bp-spine-scope .jfqa-cup{ margin-top:10px;font:700 6.5px/1 "Helvetica Neue",Arial,sans-serif;letter-spacing:.16em;color:rgba(255,255,255,.94);position:relative;z-index:1 }
.bp-spine-scope .sp-spine[data-j=jbf], .bp-spine-scope .sp-spine[data-j=jemfin]{ background:#fff;border-right:1px solid rgba(0,108,188,.18) }
.bp-spine-scope .ef-bar{ position:absolute;top:0;bottom:0;right:0;width:7px;z-index:0 }
.bp-spine-scope .sp-spine[data-j=jbf] .ef-bar{ background:linear-gradient(180deg,#81a9de 0%,#528dcf 42%,#006cbc 100%) }
.bp-spine-scope .sp-spine[data-j=jemfin] .ef-bar{ background:linear-gradient(180deg,#a2e4fe 0%,#52bbf0 42%,#01a6e8 100%) }
.bp-spine-scope .ef-fold{ position:absolute;left:0;bottom:0;width:100%;height:32px;z-index:1 }
.bp-spine-scope .ef-inner{ position:relative;z-index:2;width:calc(100% - 7px);height:100%;display:flex;flex-direction:column;align-items:center;padding:11px 0 36px }
.bp-spine-scope .ef-tree{ width:13px;height:14px;flex:none }
.bp-spine-scope .sp-spine[data-j=jbf] .ef-tree{ color:#0060b0 }
.bp-spine-scope .sp-spine[data-j=jemfin] .ef-tree{ color:#00a0e0 }
.bp-spine-scope .ef-mid{ margin:auto 0;display:flex;flex-direction:column;align-items:center }
.bp-spine-scope .ef-lbl{ font-family:"Helvetica Neue",Arial,sans-serif }
.bp-spine-scope .sp-spine[data-j=jbf] .ef-lbl{ font-size:13px;font-weight:600;color:#0060b0;letter-spacing:.08em }
.bp-spine-scope .sp-spine[data-j=jemfin] .ef-lbl{ font-size:10.5px;font-weight:600;color:#00a0e0;letter-spacing:.01em }
.bp-spine-scope .ef-sub{ margin-top:10px;font:600 6px/1 "Helvetica Neue",Arial,sans-serif;letter-spacing:.16em }
.bp-spine-scope .sp-spine[data-j=jbf] .ef-sub{ color:#0060b0 }
.bp-spine-scope .sp-spine[data-j=jemfin] .ef-sub{ color:#00a0e0 }
.bp-spine-scope .sp-spine[data-j=jfm]{ background:#ade6ff;padding:6px 3px;display:flex }
.bp-spine-scope .jfm-panel{ flex:1;width:100%;background:#f5bb4f;border:1.5px solid #141414;border-radius:6px;display:flex;flex-direction:column;align-items:center;padding:6px 1px 7px }
.bp-spine-scope .jfm-treebox{ width:15px;height:15px;border:1px solid #111;display:flex;align-items:center;justify-content:center;padding:1px;color:#111;flex:none }
.bp-spine-scope .jfm-treebox svg{ width:100%;height:100% }
.bp-spine-scope .jfm-rules{ display:grid;gap:2.5px;justify-items:center;margin-top:6px }
.bp-spine-scope .jfm-rules i{ display:block;height:1px;background:#1b1b1b }
.bp-spine-scope .jfm-lbl{ font:700 13px/1 "Times New Roman",Georgia,serif;color:#111;letter-spacing:.08em;margin:auto 0;padding:4px 0 }
.bp-spine-scope .jfm-sd{ font:700 7px/1 "Helvetica Neue",Arial,sans-serif;color:#111 }
.bp-spine-scope .sp-spine[data-j=ms]{ background:#fff;padding:10px 3px 9px;display:flex;flex-direction:column;align-items:center }
.bp-spine-scope .ms-title{ font:700 14px/1 "Helvetica Neue",Arial,sans-serif;color:#8080b0;letter-spacing:.06em;flex:none }
.bp-spine-scope .ms-grid{ display:grid;grid-template-columns:repeat(2,10px);grid-auto-rows:10px;gap:2px;margin:auto 0 }
.bp-spine-scope .ms-tile{ border-radius:1px;display:block }
.bp-spine-scope .ms-tile:nth-child(n+11){ display:none }
.bp-spine-scope .ms-t1{ background:linear-gradient(135deg,#a6264c 0 50%,#23316d 50% 100%) }
.bp-spine-scope .ms-t2{ background:repeating-linear-gradient(45deg,#105076 0 2px,#7fa6bc 2px 3px) }
.bp-spine-scope .ms-t3{ background:radial-gradient(circle at 100% 100%,transparent 42%,#23316d 43% 58%,transparent 59%),#8a8db2 }
.bp-spine-scope .ms-t4{ background:linear-gradient(45deg,#8a8db2 0 46%,#23316d 46% 54%,#6080a0 54% 100%) }
.bp-spine-scope .ms-t5{ background:linear-gradient(135deg,#004060 0 50%,#0060a0 50% 100%) }
.bp-spine-scope .ms-t6{ background:repeating-linear-gradient(0deg,#23316d 0 2px,#ceb974 2px 4px) }
.bp-spine-scope .ms-t7{ background:conic-gradient(from 45deg,#23316d 0 25%,#8a8db2 0 50%,#004060 0 75%,#6080a0 0) }
.bp-spine-scope .ms-t8{ background:linear-gradient(315deg,#4a1d52 0 50%,#638eae 50% 100%) }
.bp-spine-scope .ms-t9{ background:radial-gradient(circle at 0 100%,transparent 40%,#a6264c 41% 60%,transparent 61%),#23316d }
.bp-spine-scope .ms-t10{ background:linear-gradient(45deg,#004080 0 50%,#8080b0 50% 100%) }
.bp-spine-scope .ms-t11{ background:repeating-linear-gradient(90deg,#004060 0 1.5px,#8ab4c8 1.5px 3.5px) }
.bp-spine-scope .ms-t12{ background:conic-gradient(from 135deg,#a6264c 0 25%,#ceb974 0 50%,#23316d 0 75%,#638eae 0) }
.bp-spine-scope .ms-logo{ font:700 7.2px/1 "Avenir Next","Helvetica Neue",sans-serif;color:#8f2448;letter-spacing:-.04em;flex:none }
.bp-spine-scope .sp-spine[data-j=rf]{ background:#9fad9e;display:flex;flex-direction:column;align-items:center }
.bp-spine-scope .rf-issn{ margin-top:10px;font:500 5.5px/1 "Helvetica Neue",Arial,sans-serif;letter-spacing:.14em;color:#103040 }
.bp-spine-scope .rf-rule{ width:14px;height:1px;background:#103040;margin-top:4px;opacity:.75 }
.bp-spine-scope .rf-mid{ flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding-bottom:4px }
.bp-spine-scope .rf-big{ font:300 21px/1 "Helvetica Neue",Arial,sans-serif;color:#103040 }
.bp-spine-scope .rf-sm{ font:300 8px/1 "Helvetica Neue",Arial,sans-serif;color:#103040;letter-spacing:.04em }
.bp-spine-scope .rf-band{ width:100%;height:38px;flex:none;border-top:1.5px solid rgba(255,255,255,.88);background:linear-gradient(90deg,#043464 0%,#526782 58%,#879c98 100%);display:flex;align-items:flex-end;justify-content:center;padding-bottom:6px }
.bp-spine-scope .rf-efa{ font:600 6.5px/1 "Helvetica Neue",Arial,sans-serif;letter-spacing:.14em;color:#eef3ef }
.bp-spine-scope .sp-spine[data-j=qf]{ background:#eef2f8;display:flex;flex-direction:column;align-items:center }
.bp-spine-scope .qf-top{ width:100%;height:8px;flex:none;background:#ed3226 }
.bp-spine-scope .qf-words{ margin-top:14px;display:flex;flex-direction:column;align-items:center }
.bp-spine-scope .qf-q{ font:700 10px/1 "Times New Roman",Times,serif;color:#141414;letter-spacing:.05em }
.bp-spine-scope .qf-f{ margin-top:5px;font:700 10.5px/1 "Times New Roman",Times,serif;color:#ed3226;letter-spacing:.04em }
.bp-spine-scope .qf-spacer{ flex:1 }
.bp-spine-scope .qf-vol{ width:100%;height:8px;flex:none;background:linear-gradient(90deg,transparent 20%,rgba(255,255,255,.92) 20% 80%,transparent 80%) center/100% 1px no-repeat,#181818 }
.bp-spine-scope .qf-rt{ height:22px;flex:none;display:flex;align-items:center;justify-content:center }
.bp-spine-scope .qf-r{ font:700 5.8px/1 Georgia,"Times New Roman",serif;color:#181818;letter-spacing:-.02em }
.bp-spine-scope .sp-spine[data-j=rast]{ background:#f3e2d8;display:flex }
.bp-spine-scope .rast-bar{ position:absolute;left:0;top:0;bottom:0;width:4px;background:#8a3103 }
.bp-spine-scope .rast-main{ position:relative;flex:1;height:100%;margin-left:4px;display:flex;flex-direction:column;align-items:center;padding-top:11px }
.bp-spine-scope .rast-top{ display:flex;align-items:stretch;gap:3px }
.bp-spine-scope .rast-vline{ width:1px;background:rgba(138,49,3,.5);margin:1px 0 }
.bp-spine-scope .rast-lbl{ font:700 12px/1 Palatino,"Times New Roman",serif;color:#8a3103;letter-spacing:.07em }
.bp-spine-scope .rast-bot{ position:relative;width:100%;height:64px;margin-top:auto }
.bp-spine-scope .rast-spbox{ position:absolute;right:3px;bottom:22px;width:22px;height:21px;background:#d9b096;box-shadow:-2px 2px 0 #8a3103;display:flex;align-items:center;justify-content:center }
.bp-spine-scope .rast-step-a{ position:absolute;left:0;bottom:0;width:24px;height:12px;background:#8a3103 }
.bp-spine-scope .rast-step-b{ position:absolute;left:0;bottom:12px;width:15px;height:7px;background:#b5724f }
.bp-spine-scope .sp-spine[data-j=jbfa]{ background:#fff;display:flex;flex-direction:column;align-items:center }
.bp-spine-scope .jbfa-top{ width:100%;padding:10px 2px 0 5px;display:flex;justify-content:flex-start }
.bp-spine-scope .jbfa-mint{ font:400 10.5px/1 "Times New Roman",Georgia,serif;color:#a9d6c0;letter-spacing:.02em }
.bp-spine-scope .jbfa-cloud-wrap{ flex:1;width:100%;min-height:0;overflow:hidden;display:flex;align-items:center;justify-content:center;padding:4px 2px }
.bp-spine-scope .jbfa-cloud{ width:23px;height:auto;flex:none }
.bp-spine-scope .jbfa-band{ width:100%;height:22px;flex:none;background:#8d9a9d;border-top:1.5px solid #2b3a55;display:flex;align-items:center;padding-left:4px }
.bp-spine-scope .jbfa-band span{ font:400 7px/1 "Times New Roman",serif;letter-spacing:.08em;color:#fff }
.bp-spine-scope .sp-spine[data-j=other]{ background:#4f5964;padding:10px 2px;display:flex;flex-direction:column;align-items:center }
.bp-spine-scope .other-rule{ width:14px;height:1px;background:rgba(255,255,255,.5) }
.bp-spine-scope .other-lbl{ margin:auto 0;font:600 12px/1 Georgia,serif;color:#f5f1e8;letter-spacing:.08em }
.bp-spine-scope .fly-card .sp-spine{ width:44px }
.bp-spine-scope .fly-card .jfe-panel{ border-width:2px;border-radius:7px;padding:10px 2px }
.bp-spine-scope .fly-card .jfe-tree{ width:19px;height:20px }
.bp-spine-scope .fly-card .jfe-lbl{ font-size:23px }
.bp-spine-scope .fly-card .jfe-econ{ font-size:9px }
.bp-spine-scope .fly-card .jf-mast{ height:72px }
.bp-spine-scope .fly-card .jf-the{ font-size:13px }
.bp-spine-scope .fly-card .jf-fin{ font-size:20px }
.bp-spine-scope .fly-card .jf-vol{ height:11px;border-bottom-width:2.5px }
.bp-spine-scope .fly-card .jf-vert{ font-size:17px }
.bp-spine-scope .fly-card .jf-row{ width:20px }
.bp-spine-scope .fly-card .fly-extra{ display:block }
.bp-spine-scope .fly-card .jf-foot{ height:24px }
.bp-spine-scope .fly-card .jf-foot span{ font-size:10.5px }
.bp-spine-scope .fly-card .sfs-words{ padding-bottom:34px }
.bp-spine-scope .fly-card .sfs-hl{ font-size:25px }
.bp-spine-scope .fly-card .sp-wave{ height:64px }
.bp-spine-scope .fly-card .jfqa-shield{ width:22px;height:26px }
.bp-spine-scope .fly-card .jfqa-ghost{ font-size:40px;right:0;top:56px;bottom:66px;color:rgba(158,151,186,.28) }
.bp-spine-scope .fly-card .jfqa-lbl{ font-size:20px }
.bp-spine-scope .fly-card .jfqa-cup{ font-size:10px;margin-top:14px }
.bp-spine-scope .fly-card .ef-bar{ width:10px }
.bp-spine-scope .fly-card .ef-inner{ width:calc(100% - 10px);padding:16px 0 52px }
.bp-spine-scope .fly-card .ef-tree{ width:20px;height:22px }
.bp-spine-scope .fly-card .sp-spine[data-j=jbf] .ef-lbl{ font-size:21px }
.bp-spine-scope .fly-card .sp-spine[data-j=jemfin] .ef-lbl{ font-size:16px }
.bp-spine-scope .fly-card .ef-sub{ font-size:9.5px;margin-top:14px }
.bp-spine-scope .fly-card .ef-fold{ height:46px }
.bp-spine-scope .fly-card .jfm-panel{ border-width:2px;padding:10px 2px }
.bp-spine-scope .fly-card .jfm-treebox{ width:22px;height:22px }
.bp-spine-scope .fly-card .jfm-lbl{ font-size:22px }
.bp-spine-scope .fly-card .jfm-sd{ font-size:10px }
.bp-spine-scope .fly-card .sp-spine[data-j=ms]{ justify-content:flex-start;padding-top:16px;padding-bottom:14px }
.bp-spine-scope .fly-card .ms-title{ font-size:24px }
.bp-spine-scope .fly-card .ms-logo{ margin-top:auto }
.bp-spine-scope .fly-card .ms-grid{ grid-template-columns:repeat(2,15px);grid-auto-rows:15px;gap:2.5px;margin:14px 0 }
.bp-spine-scope .fly-card .ms-tile:nth-child(n){ display:block }
.bp-spine-scope .fly-card .ms-logo{ font-size:11.5px }
.bp-spine-scope .fly-card .rf-issn{ font-size:8px;margin-top:16px }
.bp-spine-scope .fly-card .rf-rule{ width:20px;margin-top:6px }
.bp-spine-scope .fly-card .rf-big{ font-size:34px }
.bp-spine-scope .fly-card .rf-sm{ font-size:13px }
.bp-spine-scope .fly-card .rf-band{ height:62px;padding-bottom:11px }
.bp-spine-scope .fly-card .rf-efa{ font-size:10.5px }
.bp-spine-scope .fly-card .qf-top{ height:12px }
.bp-spine-scope .fly-card .qf-words{ margin-top:22px }
.bp-spine-scope .fly-card .qf-q{ font-size:14px }
.bp-spine-scope .fly-card .qf-f{ font-size:15px }
.bp-spine-scope .fly-card .qf-vol{ height:11px }
.bp-spine-scope .fly-card .qf-rt{ height:32px }
.bp-spine-scope .fly-card .qf-r{ font-size:8.4px }
.bp-spine-scope .fly-card .rast-bar{ width:6px }
.bp-spine-scope .fly-card .rast-main{ margin-left:6px;padding-top:18px }
.bp-spine-scope .fly-card .rast-lbl{ font-size:21px }
.bp-spine-scope .fly-card .rast-bot{ height:100px }
.bp-spine-scope .fly-card .rast-spbox{ width:34px;height:32px;right:3px;bottom:34px }
.bp-spine-scope .fly-card .rast-step-a{ width:36px;height:19px }
.bp-spine-scope .fly-card .rast-step-b{ width:23px;height:11px;bottom:19px }
.bp-spine-scope .fly-card .jbfa-top{ padding:16px 2px 0;justify-content:center }
.bp-spine-scope .fly-card .jbfa-mint{ font-size:12px }
.bp-spine-scope .fly-card .jbfa-cloud{ width:34px }
.bp-spine-scope .fly-card .jbfa-band{ padding-left:6px }
.bp-spine-scope .fly-card .jbfa-band{ height:34px;padding-left:6px }
.bp-spine-scope .fly-card .jbfa-band span{ font-size:9.5px;letter-spacing:.06em }
.bp-spine-scope .fly-extra{ display:none }
.bp-spine-scope .fly-card > .sp-spine{ height:auto;align-self:stretch }
</style>
