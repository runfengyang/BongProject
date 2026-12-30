// 行内插件标记与编辑器单字符 token 的纯转换工具。
// 外部表示（消息正文 / 草稿 / 上送模型）：{{plugin:名称}}，跟在句子的原位置。
// 编辑器内部（text.value）：私有使用区单个字符（BMP 内 1 个 code unit），在 DOM 中对应一个 contenteditable=false 原子胶囊，
// 因此 Backspace/Delete/方向键/原生选区天然按原子处理，不会删出半个标记。
export const PLUGIN_CHAR_MIN = 0xe000
export const PLUGIN_CHAR_MAX = 0xe1ff

const MARKER_RE = /\{\{plugin:([^{}]+)\}\}/g

export function isPluginTokenChar(ch) {
  if (!ch || ch.length !== 1) return false
  const code = ch.charCodeAt(0)
  return code >= PLUGIN_CHAR_MIN && code <= PLUGIN_CHAR_MAX
}

export function cleanPluginLabel(value) {
  return String(value || '').replace(/[{}]/g, '').trim().slice(0, 80)
}

export function formatPluginMarker(label) {
  const clean = cleanPluginLabel(label)
  return clean ? `{{plugin:${clean}}}` : ''
}

export function splitPluginMarkers(text, resolvePlugin) {
  const source = String(text || '')
  const resolve = typeof resolvePlugin === 'function'
    ? resolvePlugin
    : label => ({ packageName: label, label })
  const segments = []
  let last = 0
  const re = new RegExp(MARKER_RE.source, 'g')
  let match = re.exec(source)
  while (match) {
    if (match.index > last) segments.push({ type: 'text', text: source.slice(last, match.index) })
    const label = cleanPluginLabel(match[1])
    if (label) segments.push({ type: 'plugin', plugin: resolve(label) })
    last = re.lastIndex
    match = re.exec(source)
  }
  if (last < source.length) segments.push({ type: 'text', text: source.slice(last) })
  return segments
}

// 把含 {{plugin:名称}} 的字符串转成编辑器内部单字符表示，返回 { value, entries: [{ ch, label }] }。
// allocChar(ch) 由调用方分配一个未被占用的单字符（返回 '' 表示没分配到，则原样保留标记文本）。
export function markersToEditorText(text, allocChar) {
  let out = ''
  const entries = []
  const re = new RegExp(MARKER_RE.source, 'g')
  let last = 0
  let match = re.exec(String(text || ''))
  const source = String(text || '')
  while (match) {
    out += source.slice(last, match.index)
    const label = cleanPluginLabel(match[1])
    const ch = label ? String(allocChar?.(label) || '') : ''
    if (label && isPluginTokenChar(ch)) {
      out += ch
      entries.push({ ch, label })
    } else {
      out += match[0]
    }
    last = re.lastIndex
    match = re.exec(source)
  }
  out += source.slice(last)
  return { value: out, entries }
}

// 把编辑器内部单字符 token 展开回 {{plugin:名称}} 供上送模型 / 消息正文展示；孤立未识别的 PUA 字符一并清掉。
export function expandEditorTokens(text, labelForChar) {
  const source = String(text || '')
  let out = ''
  for (const ch of source) {
    if (!isPluginTokenChar(ch)) { out += ch; continue }
    const label = cleanPluginLabel(labelForChar?.(ch) || '')
    out += label ? formatPluginMarker(label) : ''
  }
  return out
}

export function stripExternalPluginChars(text) {
  const re = new RegExp(`[${String.fromCharCode(PLUGIN_CHAR_MIN)}-${String.fromCharCode(PLUGIN_CHAR_MAX)}]`, 'g')
  return String(text || '').replace(re, '')
}

export function stripPluginMarkers(text) {
  return String(text || '').replace(MARKER_RE, '')
}
