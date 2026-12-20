<script setup>
import { computed } from 'vue'
import hljs from 'highlight.js/lib/core'
import matlab from 'highlight.js/lib/languages/matlab'
import python from 'highlight.js/lib/languages/python'
import r from 'highlight.js/lib/languages/r'
import stata from 'highlight.js/lib/languages/stata'

hljs.registerLanguage('matlab', matlab)
hljs.registerLanguage('python', python)
hljs.registerLanguage('r', r)
hljs.registerLanguage('stata', stata)

const props = defineProps({
  text: { type: String, required: true },
  name: { type: String, default: '' },
  ext: { type: String, default: '' }
})

const EDITORS = {
  matlab: { theme: 'matlab', label: 'MATLAB 编辑器', badge: 'MATLAB' },
  r: { theme: 'r', label: 'RStudio', badge: 'R' },
  stata: { theme: 'stata', label: 'Stata Do-file Editor', badge: 'STATA' },
  python: { theme: 'python', label: 'Spyder', badge: 'PYTHON' }
}
const LANGUAGES = { '.m': 'matlab', '.r': 'r', '.do': 'stata', '.ado': 'stata', '.py': 'python' }

const language = computed(() => LANGUAGES[String(props.ext || '').toLowerCase()] || '')
const editor = computed(() => EDITORS[language.value] || { theme: 'plain', label: '代码', badge: 'CODE' })
const lineCount = computed(() => String(props.text || '').split('\n').length)
const lineNumbers = computed(() => lineCount.value <= 8000 ? Array.from({ length: lineCount.value }, (_, index) => index + 1) : null)
const highlighted = computed(() => {
  const source = String(props.text || '')
  if (!language.value || source.length > 300000) return escapeHtml(source)
  try {
    const html = hljs.highlight(source, { language: language.value, ignoreIllegals: true }).value
    return language.value === 'r' ? highlightRFunctions(html) : html
  } catch {
    return escapeHtml(source)
  }
})

function highlightRFunctions(html) {
  const parts = html.split(/(<[^>]+>)/)
  const stack = []
  const blocked = /hljs-(string|comment|meta|title|built_in|keyword|number)/
  return parts.map((part, index) => {
    if (part.startsWith('<span')) {
      stack.push(blocked.test(part))
      return part
    }
    if (part === '</span>') {
      stack.pop()
      return part
    }
    if (part.startsWith('<') || stack.some(Boolean)) return part
    let output = part.replace(/(^|[^A-Za-z0-9_.])([A-Za-z.][A-Za-z0-9_.]*)(?=\s*\()/g, (match, prefix, name) => `${prefix}<span class="hljs-title function_">${name}</span>`)
    const next = parts[index + 1] || ''
    const nextText = parts[index + 2] || ''
    if (/^<span class="hljs-punctuation">/.test(next) && nextText.trim() === '(') {
      output = output.replace(/([A-Za-z.][A-Za-z0-9_.]*)(\s*)$/, (match, name, space) => `<span class="hljs-title function_">${name}</span>${space}`)
    }
    return output
  }).join('')
}

function escapeHtml(value) {
  const element = document.createElement('div')
  element.textContent = value
  return element.innerHTML
}
</script>

<template>
  <div class="wb-code" :class="`theme-${editor.theme}`">
    <header class="wb-code-head">
      <span class="wb-code-accent" aria-hidden="true"></span>
      <strong>{{ editor.label }}</strong>
      <span class="wb-code-badge">{{ editor.badge }}</span>
      <span class="wb-code-name" :title="name">{{ name }}</span>
      <span class="wb-code-meta">{{ lineCount }} 行 · 只读</span>
    </header>
    <div class="wb-code-body">
      <pre v-if="lineNumbers" class="wb-code-gutter" aria-hidden="true"><span v-for="number in lineNumbers" :key="number">{{ number }}</span></pre>
      <pre class="wb-code-pre"><code class="hljs" v-html="highlighted"></code></pre>
    </div>
  </div>
</template>

<style scoped>
.wb-code { --code-line: 20px; display: flex; flex-direction: column; height: 100%; min-height: 0; overflow: hidden; background: #fff; }
.wb-code-head { display: flex; align-items: center; gap: 8px; flex: none; min-height: 31px; padding: 0 12px; border-bottom: 1px solid var(--bm-border-subtle); background: #fbfaf7; color: var(--bm-text-secondary); }
.wb-code-accent { width: 3px; height: 14px; flex: none; border-radius: 2px; background: #8a9088; }
.wb-code-head strong { color: var(--bm-text-primary); font-size: 10.5px; font-weight: 650; letter-spacing: -.01em; }
.wb-code-badge { padding: 1px 4px; border-radius: 3px; background: #f0efea; color: var(--bm-text-muted); font: 600 8px var(--bm-font-data); letter-spacing: .04em; }
.wb-code-name { min-width: 0; overflow: hidden; color: var(--bm-text-muted); font: 9px var(--bm-font-data); text-overflow: ellipsis; white-space: nowrap; }
.wb-code-meta { margin-left: auto; flex: none; color: var(--bm-text-muted); font: 9px var(--bm-font-data); }
.wb-code-body { display: flex; align-items: flex-start; flex: 1; min-height: 0; overflow: auto; background: #fff; }
.wb-code-gutter { position: sticky; left: 0; z-index: 1; flex: none; min-width: 46px; margin: 0; padding: 12px 8px 24px; border-right: 1px solid #eeece6; background: #faf9f6; color: #a6a399; text-align: right; font: 11px/var(--code-line) var(--bm-font-mono); user-select: none; }
.wb-code-gutter span { display: block; }
.wb-code-pre { flex: 1; min-width: 0; margin: 0; padding: 12px 18px 24px; color: #1f2320; background: transparent; font: 12px/var(--code-line) var(--bm-font-mono); tab-size: 2; white-space: pre; }
.wb-code-pre code { padding: 0; background: none; color: inherit; font: inherit; }
.wb-code ::selection { background: rgba(38, 93, 136, .18); }

/* MATLAB editor */
.theme-matlab .wb-code-head { background: #eef3f7; }
.theme-matlab .wb-code-accent { background: #0072bd; }
.theme-matlab .wb-code-badge { background: #e3edf5; color: #005a96; }
.theme-matlab .wb-code-gutter { background: #f6f9fb; border-right-color: #e2eaf0; }
.theme-matlab .wb-code-pre { tab-size: 4; }
.theme-matlab :deep(.hljs-comment) { color: #228b22; font-style: normal; }
.theme-matlab :deep(.hljs-keyword) { color: #0000ff; }
.theme-matlab :deep(.hljs-string) { color: #a020f0; }
.theme-matlab :deep(.hljs-number) { color: #000000; }
.theme-matlab :deep(.hljs-built_in), .theme-matlab :deep(.hljs-title) { color: #0000ff; }
.theme-matlab :deep(.hljs-meta) { color: #a020f0; }

/* RStudio */
.theme-r .wb-code-head { background: #f3f8fc; }
.theme-r .wb-code-accent { background: #75aadb; }
.theme-r .wb-code-badge { background: #e5f0f9; color: #35678f; }
.theme-r .wb-code-gutter { background: #f8fbfd; border-right-color: #e3edf4; }
.theme-r :deep(.hljs-comment) { color: #808080; font-style: italic; }
.theme-r :deep(.hljs-keyword) { color: #0000ff; }
.theme-r :deep(.hljs-string) { color: #008000; }
.theme-r :deep(.hljs-number) { color: #0000ff; }
.theme-r :deep(.hljs-title), .theme-r :deep(.hljs-built_in) { color: #0000a0; }
.theme-r :deep(.hljs-literal) { color: #0000ff; }

/* Stata Do-file Editor */
.theme-stata .wb-code-head { background: #f2f4f7; }
.theme-stata .wb-code-accent { background: #1f3864; }
.theme-stata .wb-code-badge { background: #e5e9f0; color: #1f3864; }
.theme-stata .wb-code-gutter { background: #f7f8fa; border-right-color: #e5e7ec; }
.theme-stata .wb-code-pre { tab-size: 4; }
.theme-stata :deep(.hljs-comment) { color: #008000; font-style: normal; }
.theme-stata :deep(.hljs-keyword) { color: #0000ff; font-weight: 600; }
.theme-stata :deep(.hljs-string) { color: #a02020; }
.theme-stata :deep(.hljs-number) { color: #000000; }
.theme-stata :deep(.hljs-built_in) { color: #0000ff; }
.theme-stata :deep(.hljs-meta) { color: #800080; }

/* Spyder */
.theme-python .wb-code-head { background: #f6f5f5; }
.theme-python .wb-code-accent { background: #c0392b; }
.theme-python .wb-code-badge { background: #f6e7e5; color: #9b2f23; }
.theme-python .wb-code-gutter { background: #faf9f9; border-right-color: #ece8e7; }
.theme-python .wb-code-pre { tab-size: 4; }
.theme-python :deep(.hljs-comment) { color: #808080; font-style: italic; }
.theme-python :deep(.hljs-keyword) { color: #0000ff; font-weight: 650; }
.theme-python :deep(.hljs-string) { color: #00aa00; }
.theme-python :deep(.hljs-number) { color: #0000ff; }
.theme-python :deep(.hljs-title), .theme-python :deep(.hljs-built_in), .theme-python :deep(.hljs-literal) { color: #0000ff; }

/* 其他代码：中性、无语言着色 */
.theme-plain .wb-code-head { background: #f8f7f4; }
.theme-plain .wb-code-accent { background: #9aa39a; }
</style>
