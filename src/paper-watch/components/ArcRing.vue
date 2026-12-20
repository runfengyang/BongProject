<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { GLYPHS } from '../lib/icons'
import { formatCount } from '../lib/ui'

export interface ArcRingEntry {
  key: string
  label: string
  value: number
  color: string
  icon?: string
}

const props = defineProps<{
  entries: ArcRingEntry[]
  baseLabel?: string
  emptyText?: string
  ariaLabel?: string
  baseUnit?: string
  formatValue?: (value: number) => string
}>()
const emit = defineEmits<{ (event: 'select', key: string): void }>()

const wrap = ref<HTMLElement | null>(null)
const legend = ref<HTMLElement | null>(null)
let animRaf = 0
let measureCtx: CanvasRenderingContext2D | null = null

const fmt = (value: number) => (props.formatValue ? props.formatValue(value) : formatCount(value))
const hasEntries = computed(() => props.entries.some(entry => entry.value > 0))
const signature = computed(() => {
  const list = props.entries.map(entry => `${entry.key}:${entry.value}:${entry.color}:${entry.icon || ''}:${entry.label}`).join('|')
  return `${list}||${props.baseLabel || ''}||${props.baseUnit || ''}||${props.emptyText || ''}||${props.ariaLabel || ''}`
})

function esc(value: string) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch] as string))
}

function reduceMotion() {
  return typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches)
}

function measureText(text: string, fontSize: number) {
  if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d')
  if (!measureCtx) return 0
  measureCtx.font = `500 ${fontSize}px Inter, -apple-system, sans-serif`
  return measureCtx.measureText(text).width
}

function rollDigits(el: HTMLElement | null, text: string, animate: boolean) {
  if (!el) return
  const previous = el.dataset.text || ''
  el.dataset.text = text
  const chars = [...text]
  if (!animate || reduceMotion()) {
    el.innerHTML = chars.map(ch => `<span class="fpr-wheel"><span class="fpr-digit">${esc(ch)}</span></span>`).join('')
    return
  }
  const prevChars = [...previous]
  const changedAll = previous.length !== text.length
  el.innerHTML = chars
    .map((ch, i) => {
      const changed = changedAll || prevChars[i] !== ch
      return `<span class="fpr-wheel"><span class="fpr-digit${changed ? ' roll-in' : ''}" style="--d:${i}">${esc(ch)}</span></span>`
    })
    .join('')
}

function swapLabel(el: HTMLElement | null, text: string) {
  if (!el || el.textContent === text) return
  el.textContent = text
  if (reduceMotion()) return
  el.classList.remove('swap')
  void el.offsetWidth
  el.classList.add('swap')
}

function iconSvg(name?: string) {
  const glyph = GLYPHS[name || 'book'] || GLYPHS.book
  return `<svg class="fpr-icon" x="-8" y="-8" width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">${glyph}</svg>`
}

function render() {
  cancelAnimationFrame(animRaf)
  const wrapEl = wrap.value
  const legendEl = legend.value
  if (!wrapEl || !legendEl) return

  const entries = [...props.entries].filter(entry => entry.value > 0).sort((a, b) => b.value - a.value)
  const baseLabel = props.baseLabel || '总记录'
  if (!entries.length) {
    wrapEl.innerHTML = `<div class="ring-empty">${esc(props.emptyText || '暂无数据')}</div>`
    legendEl.innerHTML = ''
    return
  }

  const R = 102
  const SW = 38
  const SIZE = 268
  const C = 134
  const GAP_ANGLE = 44 / R
  const totalValue = entries.reduce((sum, entry) => sum + entry.value, 0)
  const shares = entries.map(entry => entry.value / totalValue)
  const n = entries.length
  const S = Math.PI * 2 - n * GAP_ANGLE
  let baseSweeps = shares.map(share => Math.max(0.015, share * S))
  const sumBase = baseSweeps.reduce((a, b) => a + b, 0)
  baseSweeps = baseSweeps.map(value => (value * S) / sumBase)

  const NUM_FONT = 14
  const numTexts = entries.map(entry => fmt(entry.value))
  const numWidths = numTexts.map(text => measureText(text, NUM_FONT))
  const minLens = numWidths.map(width => Math.max((width / 2 + 13) / 0.8, width / 2 - 17 > 0 ? 20 * (width / 2 - 17) : 0) + 1)
  const baseUnit = props.baseUnit || `共 ${n} 类状态`

  function sweepsFor(hoverIdx: number | null, factor = 1.3) {
    let sweeps = baseSweeps.slice()
    if (hoverIdx !== null && hoverIdx >= 0 && hoverIdx < n) {
      const baseHot = baseSweeps[hoverIdx]
      const hot = Math.min(S * 0.92, baseHot * factor)
      const rest = Math.max(0.001, S - hot)
      const otherSum = S - baseHot || 1
      sweeps = baseSweeps.map((base, i) => (i === hoverIdx ? hot : Math.max(0.012, (base / otherSum) * rest)))
      const sum = sweeps.reduce((a, b) => a + b, 0)
      sweeps = sweeps.map(value => (value * S) / sum)
    }
    return sweeps
  }

  function anglesFromSweeps(sweeps: number[]) {
    const out: { a0: number; a1: number }[] = []
    let cursor = -Math.PI / 2
    for (let i = 0; i < n; i += 1) {
      const a0 = cursor + GAP_ANGLE / 2
      const a1 = a0 + sweeps[i]
      out.push({ a0, a1 })
      cursor += sweeps[i] + GAP_ANGLE
    }
    return out
  }

  const partsHtml = entries
    .map(
      (entry, i) => `
      <g class="fpr-part" data-ring-part="${i}" style="--c:${entry.color};--k:${i};--thick:${SW}px">
        <path class="fpr-arc" pathLength="1" d=""></path>
        <g class="fpr-ic" data-ring-ic="${i}">${iconSvg(entry.icon)}</g>
        <g class="fpr-num-g" data-ring-num="${i}"><text class="fpr-num" x="0" y="4" text-anchor="middle">${esc(numTexts[i])}</text></g>
      </g>`,
    )
    .join('')

  wrapEl.innerHTML = `
    <svg class="ring-svg" viewBox="-${C} -${C} ${SIZE} ${SIZE}" role="img" aria-label="${esc(props.ariaLabel || `${baseLabel}环形图`)}">
      ${partsHtml}
    </svg>
    <div class="fpr-mid">
      <span class="fpr-mid-label">${esc(baseLabel)}</span>
      <span class="fpr-mid-num"><span class="fpr-roll" data-text=""></span></span>
      <span class="fpr-mid-unit">${esc(baseUnit)}</span>
    </div>`

  legendEl.innerHTML = entries
    .map((entry, i) => {
      const share = shares[i]
      const textColor = `color-mix(in srgb, ${entry.color} 72%, #17181a)`
      return `<div class="ring-row" data-ring-row="${i}" tabindex="0" role="button" aria-label="${esc(entry.label)} ${esc(fmt(entry.value))}">
        <span class="nm" style="color:${textColor}">${esc(entry.label)}</span>
        <span class="amt">${esc(fmt(entry.value))}</span>
        <span class="pct">${(share * 100).toFixed(share < 0.1 ? 1 : 0)}%</span>
      </div>`
    })
    .join('')

  const centerLabel = wrapEl.querySelector<HTMLElement>('.fpr-mid-label')
  const centerRoll = wrapEl.querySelector<HTMLElement>('.fpr-roll')
  const centerSub = wrapEl.querySelector<HTMLElement>('.fpr-mid-unit')
  const setCenter = (label: string, amountText: string, sub: string, animate = true) => {
    swapLabel(centerLabel, label)
    rollDigits(centerRoll, amountText, animate)
    swapLabel(centerSub, sub)
  }

  const parts = [...wrapEl.querySelectorAll<SVGGElement>('.fpr-part')]
  const rows = [...legendEl.querySelectorAll<HTMLElement>('.ring-row')]
  const paths = parts.map(part => part.querySelector<SVGPathElement>('.fpr-arc')!)
  const icons = parts.map(part => part.querySelector<SVGGElement>('.fpr-ic')!)
  const nums = parts.map(part => part.querySelector<SVGGElement>('.fpr-num-g')!)

  function applyAngles(angles: { a0: number; a1: number }[]) {
    for (let i = 0; i < n; i += 1) {
      const { a0, a1 } = angles[i]
      const sweep = Math.max(0.001, a1 - a0)
      const x0 = R * Math.cos(a0)
      const y0 = R * Math.sin(a0)
      const x1 = R * Math.cos(a1)
      const y1 = R * Math.sin(a1)
      const large = sweep > Math.PI ? 1 : 0
      paths[i].setAttribute('d', `M${x0.toFixed(2)},${y0.toFixed(2)}A${R},${R} 0 ${large} 1 ${x1.toFixed(2)},${y1.toFixed(2)}`)
      const arcLen = sweep * R
      const showNum = arcLen >= minLens[i]
      const iconAngle = showNum ? a0 + sweep * 0.95 : (a0 + a1) / 2
      const numAngle = a0 + sweep * 0.05
      const ix = R * Math.cos(iconAngle)
      const iy = R * Math.sin(iconAngle)
      const nx = R * Math.cos(numAngle)
      const ny = R * Math.sin(numAngle)
      icons[i].setAttribute('transform', `translate(${ix.toFixed(2)},${iy.toFixed(2)})`)
      nums[i].setAttribute('transform', `translate(${nx.toFixed(2)},${ny.toFixed(2)})`)
      nums[i].style.opacity = showNum ? '1' : '0'
    }
  }

  let currentSweeps = baseSweeps.slice()
  applyAngles(anglesFromSweeps(currentSweeps))
  const SWEEP_DUR = 320
  const smooth = (u: number) => u * u * (3 - 2 * u)

  function animateAngles(hoverIdx: number | null) {
    const targetSweeps = sweepsFor(hoverIdx)
    const hasHot = hoverIdx !== null && hoverIdx >= 0 && hoverIdx < n
    const overshootSweeps = hasHot ? sweepsFor(hoverIdx, 1.34) : null
    if (reduceMotion()) {
      currentSweeps = targetSweeps
      applyAngles(anglesFromSweeps(currentSweeps))
      return
    }
    const from = currentSweeps.slice()
    const startTs = performance.now()
    const TP = 0.42
    cancelAnimationFrame(animRaf)
    const step = (now: number) => {
      const t = Math.min(1, (now - startTs) / SWEEP_DUR)
      let sweeps: number[]
      if (overshootSweeps) {
        if (t <= TP) {
          const e = smooth(t / TP)
          sweeps = from.map((value, i) => value + (overshootSweeps[i] - value) * e)
        } else {
          const e = smooth((t - TP) / (1 - TP))
          sweeps = overshootSweeps.map((value, i) => value + (targetSweeps[i] - value) * e)
        }
      } else {
        const e = smooth(t)
        sweeps = from.map((value, i) => value + (targetSweeps[i] - value) * e)
      }
      currentSweeps = sweeps
      applyAngles(anglesFromSweeps(currentSweeps))
      if (t < 1) animRaf = requestAnimationFrame(step)
      else {
        currentSweeps = targetSweeps
        applyAngles(anglesFromSweeps(currentSweeps))
      }
    }
    animRaf = requestAnimationFrame(step)
  }

  rollDigits(centerRoll, fmt(totalValue), true)

  const focusIndex = (idx: number) => {
    const entry = entries[idx]
    if (!entry) return
    parts.forEach((el, i) => {
      if (i === idx) {
        el.setAttribute('data-hot', '')
        el.removeAttribute('data-dim')
      } else {
        el.removeAttribute('data-hot')
        el.setAttribute('data-dim', '')
      }
    })
    rows.forEach((el, i) => el.classList.toggle('hot', i === idx))
    animateAngles(idx)
    setCenter(entry.label, fmt(entry.value), `${(shares[idx] * 100).toFixed(1)}%`, true)
  }

  const clearFocus = () => {
    parts.forEach(el => {
      el.removeAttribute('data-hot')
      el.removeAttribute('data-dim')
    })
    rows.forEach(el => el.classList.remove('hot'))
    animateAngles(null)
    setCenter(baseLabel, fmt(totalValue), baseUnit, true)
  }

  const pick = (idx: number) => {
    const entry = entries[idx]
    if (entry) emit('select', entry.key)
  }

  parts.forEach((el, idx) => {
    el.addEventListener('mouseenter', () => focusIndex(idx))
    el.addEventListener('mouseleave', clearFocus)
    el.addEventListener('click', () => pick(idx))
  })
  rows.forEach((el, idx) => {
    el.addEventListener('mouseenter', () => focusIndex(idx))
    el.addEventListener('mouseleave', clearFocus)
    el.addEventListener('focus', () => focusIndex(idx))
    el.addEventListener('blur', clearFocus)
    el.addEventListener('click', () => pick(idx))
    el.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        pick(idx)
      }
    })
  })
}

onMounted(render)
watch(signature, render)
onBeforeUnmount(() => cancelAnimationFrame(animRaf))
</script>

<template>
  <div class="pw-arc-ring" :class="{ 'is-empty': !hasEntries }">
    <div ref="wrap" class="ring-wrap" />
    <div ref="legend" class="ring-legend" />
  </div>
</template>
