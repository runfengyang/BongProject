// Optical button spacing model (measured in browser against Paper Watch's real fonts & SVG icon boxes).
// Rules implemented:
// 01 Content-sized width for ordinary buttons; full-width bars/list rows keep their layout & click size.
// 02 Measure line box vs glyph ink: vertical CSS padding compensates glyph top/bottom leading separately.
// 03 Horizontal visual target tracks vertical visual whitespace (and font size).
// 04 Icon+text insets compensate measured SVG ink insets so icon-outer / icon-text / text-outer match visual targets.

export const CJK_METRICS = Object.freeze({
  13.5: Object.freeze({ L: 18.9, gTop: 3.272, gBot: 2.978, inkH: 12.65 }),
  12.5: Object.freeze({ L: 17.5, gTop: 2.9, gBot: 2.887, inkH: 11.713 }),
  13: Object.freeze({ L: 18.2, gTop: 3.362, gBot: 2.748, inkH: 12.09 }),
  12: Object.freeze({ L: 16.8, gTop: 2.988, gBot: 2.688, inkH: 11.124 })
})

export const ICON_INSETS = Object.freeze({
  14: Object.freeze({ l: 2.333, r: 2.333 }),
  12.5: Object.freeze({ l: 2.604, r: 2.604 })
})

export const EXTRA_INK_H = Object.freeze({ 10: 9.4, 10.5: 9.87, 11: 10.34, 11.5: 10.81, 14: 13.16 })

const round = (v, digits = 2) => Number(v.toFixed(digits))

function leadingFor(fontSize, lineHeight) {
  const m = CJK_METRICS[fontSize]
  if (m) {
    const L = lineHeight || m.L
    const d = (L - m.L) / 2
    const gTop = m.gTop + d
    const gBot = m.gBot + d
    return { L, gTop, gBot }
  }
  const inkH = EXTRA_INK_H[fontSize]
  if (!inkH) throw new Error(`missing metrics for fontSize ${fontSize}`)
  const L = lineHeight || round(fontSize * 1.4, 2)
  const g = (L - inkH) / 2
  return { L, gTop: g, gBot: g }
}

// Two paddings summing exactly to targetSum, with visual top/bottom whitespace equal (within rounding).
export function opticalVertical({ height, fontSize, border = 2, lineHeight }) {
  const m = leadingFor(fontSize, lineHeight)
  const sum = round(height - border - m.L, 4)
  if (sum < -1e-6) throw new Error(`non-positive vertical padding budget for height ${height}, L ${m.L}`)
  if (sum <= 1e-6) return { top: 0, bottom: 0, sum: 0, visualTop: round(m.gTop, 4), visualBot: round(m.gBot, 4), lineHeight: m.L }
  const pMid = sum / 2
  const top = round(pMid + (m.gBot - m.gTop) / 2)
  const bottom = round(sum - top)
  const visualTop = round(top + m.gTop, 4)
  const visualBot = round(bottom + m.gBot, 4)
  return { top, bottom, sum, visualTop, visualBot, lineHeight: m.L }
}

export function textButtonPadding({ height, fontSize, border = 2, lineHeight, inlineScale = 1 }) {
  const v = opticalVertical({ height, fontSize, border, lineHeight })
  // Rule 03: horizontal target visual whitespace = vertical visual whitespace (scale with V_target).
  const inline = round(((v.visualTop + v.visualBot) / 2) * inlineScale)
  return { top: v.top, bottom: v.bottom, left: inline, right: inline, visualVertical: round((v.visualTop + v.visualBot) / 2), lineHeight: v.lineHeight }
}

export function iconTextButtonPadding({ height, fontSize, border = 2, iconSize = 14, iconInset = null, lineHeight, scale = 1, trailing = false, iconOuter = 10, gap = 10, textOuter = 16 }) {
  const v = opticalVertical({ height, fontSize, border, lineHeight })
  const inset = iconInset || ICON_INSETS[iconSize]
  if (!inset) throw new Error(`missing icon inset for ${iconSize}`)
  const left = round(trailing ? textOuter * scale : iconOuter * scale - inset.l)
  const right = round(trailing ? iconOuter * scale - inset.r : textOuter * scale)
  const cssGap = round(gap * scale - (trailing ? inset.l : inset.r))
  return { top: v.top, bottom: v.bottom, left, right, gap: cssGap, lineHeight: v.lineHeight, visualGap: round(cssGap + inset.r, 3), visualIconOuter: round(left + inset.l, 3) }
}

const pad4 = p => `padding: ${p.top}px ${p.right}px ${p.bottom}px ${p.left}px;`
const padTB = (top, bottom, side) => `padding: ${top}px ${side}px ${bottom}px;`

export function buildPaperWatchButtonCss() {
  const btn32 = textButtonPadding({ height: 32, fontSize: 13.5 })
  const btn28 = textButtonPadding({ height: 28, fontSize: 12.5 })
  const search36 = textButtonPadding({ height: 36, fontSize: 13.5 })
  const btnIco32 = iconTextButtonPadding({ height: 32, fontSize: 13.5, iconSize: 14, scale: 1 })
  const btnIco28Scale = round(btn28.visualVertical / btn32.visualVertical, 4)
  const btnIco28 = iconTextButtonPadding({ height: 28, fontSize: 12.5, iconSize: 12.5, scale: btnIco28Scale })
  const textLink24 = opticalVertical({ height: 24, fontSize: 13, border: 0 })
  const seg24 = opticalVertical({ height: 24, fontSize: 13, border: 0 })
  const seg20 = opticalVertical({ height: 20, fontSize: 12, border: 0 })
  const chip24 = opticalVertical({ height: 24, fontSize: 12.5, border: 2 })
  const ds28 = opticalVertical({ height: 28, fontSize: 12.5, border: 2 })
  const pager24 = opticalVertical({ height: 24, fontSize: 12.5, border: 0 })
  const pop28 = opticalVertical({ height: 28, fontSize: 13, border: 0 })
  const facet28 = opticalVertical({ height: 28, fontSize: 12.5, border: 0 })

  return [
    '/* optical-buttons:start (generated by src/utils/optical-button.mjs — do not hand-edit) */',
    '/* 01/02/03: 普通按钮按内容定宽，保持原高度与点击范围；上下按实测行盒字形留白分配，左右跟随上下视觉留白。 */',
    `.pw-app .pw-btn { ${pad4(btn32)} line-height: ${btn32.lineHeight}px; height: 32px; }`,
    `.pw-app .pw-btn.sm { ${pad4(btn28)} line-height: ${btn28.lineHeight}px; height: 28px; }`,
    `.pw-app .pw-searchbar .pw-btn.primary { ${pad4(search36)} line-height: ${search36.lineHeight}px; height: 36px; }`,
    '',
    '/* 04: 图标+文字按钮按实测 SVG 墨迹内缩补偿：图标外侧、图文间距、文字外侧分别对应视觉目标。 */',
    `.pw-app .pw-btn:not(.icon):has(> .icon + span) { ${pad4(btnIco32)} line-height: ${btnIco32.lineHeight}px; gap: ${btnIco32.gap}px; }`,
    `.pw-app .pw-btn.sm:not(.icon):has(> .icon + span) { ${pad4(btnIco28)} line-height: ${btnIco28.lineHeight}px; gap: ${btnIco28.gap}px; }`,
    '/* 尾部图标（如外链 ↗）镜像：文字在左留文字外侧宽留白，图标在右留图标外侧紧凑留白。 */',
    `.pw-app .pw-btn:not(.icon):has(> span + .icon) { ${pad4(iconTextButtonPadding({ height: 32, fontSize: 13.5, iconSize: 14, trailing: true }))} line-height: ${btnIco32.lineHeight}px; gap: ${btnIco32.gap}px; }`,
    `.pw-app .pw-btn.sm:not(.icon):has(> span + .icon) { ${pad4(iconTextButtonPadding({ height: 28, fontSize: 12.5, iconSize: 12.5, scale: btnIco28Scale, trailing: true }))} line-height: ${btnIco28.lineHeight}px; gap: ${btnIco28.gap}px; }`,
    '',
    '/* 04: 纯图标按钮修正 .icon 同名碰撞导致的 display:block 左偏，保持原有点击尺寸并居中。 */',
    `.pw-app .pw-btn.icon { display: inline-flex; align-items: center; justify-content: center; padding: 0; line-height: 1; }`,
    `.pw-app .pw-btn.icon:not(.pw-res-follow) { width: 30px; height: 32px; }`,
    `.pw-app .pw-btn.icon.sm:not(.pw-res-follow) { width: 28px; height: 28px; }`,
    `.pw-app .pw-btn.pw-res-follow { display: inline-flex; align-items: center; justify-content: center; padding: 0; }`,
    `.pw-app .pw-modal-x { display: inline-flex; flex: none; align-items: center; justify-content: center; width: 28px; height: 28px; padding: 0; line-height: 1; }`,
    `.pw-app .pw-filter-pill button { display: inline-flex; align-items: center; justify-content: center; padding: 0; line-height: 1; }`,
    '',
    '/* 文字型次级按钮：保持 0 水平内边距以免错位列对齐，只优化行盒上下光学留白；带图标时间距按轮廓微调。 */',
    `.pw-app .pw-text-btn { ${padTB(textLink24.top, textLink24.bot, 0)} line-height: ${textLink24.lineHeight}px; height: 24px; }`,
    `.pw-app .pw-text-btn:has(.icon) { gap: 6px; }`,
    '',
    '/* 01: 分段控件、chip、分页、下拉菜单与通栏列表行保持原宽度/内边距布局，仅做光学垂直居中。 */',
    `.pw-app .pw-seg button { ${padTB(seg24.top, seg24.bot, 12)} line-height: ${seg24.lineHeight}px; height: 24px; }`,
    `.pw-app .pw-seg-xs button { ${padTB(seg20.top, seg20.bot, 8)} line-height: ${seg20.lineHeight}px; height: 20px; }`,
    `.pw-app .pw-chip { display: inline-flex; align-items: center; justify-content: center; ${padTB(chip24.top, chip24.bot, 8)} line-height: ${chip24.lineHeight}px; height: 24px; }`,
    `.pw-app .pw-dataset-pill { ${padTB(ds28.top, ds28.bot, 12)} line-height: ${ds28.lineHeight}px; height: 28px; }`,
    `.pw-app .pw-pager button { display: inline-flex; align-items: center; justify-content: center; min-width: 24px; ${padTB(pager24.top, pager24.bot, 8)} line-height: ${pager24.lineHeight}px; height: 24px; }`,
    `.pw-app .pw-popover button { display: flex; align-items: center; ${padTB(pop28.top, pop28.bot, 8)} line-height: ${pop28.lineHeight}px; height: 28px; text-align: left; }`,
    `.pw-app .pw-facet-row { ${padTB(facet28.top, facet28.bot, 8)} line-height: ${facet28.lineHeight}px; height: 28px; align-items: center; }`,
    `.pw-app .pw-save-project { align-items: center; }`,
    '',
    '/* 作者 chip：补足最小点击高度与紧凑内边距。 */',
    `.pw-app .pw-author-chip { display: inline-flex; align-items: center; justify-content: center; min-height: 24px; padding: 2px 7px; line-height: 15px; }`,
    `.pw-app .pw-d-authors .pw-author-chip { margin-right: 2px; }`,
    '/* optical-buttons:end */'
  ].join('\n')
}

// Selector contracts used by the check script.
export const PW_LAYOUT_INVARIANTS = Object.freeze([
  { selector: '.pw-app .pw-facet-row', expectWidth100: true },
  { selector: '.pw-app .pw-save-project', keepOriginalWidth: true },
  { selector: '.pw-app .pw-save-hub-row', keepOriginalWidth: true },
  { selector: '.pw-app .pw-tgl', mustNotAppear: true }
])
