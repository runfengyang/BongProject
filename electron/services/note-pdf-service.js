const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function sanitizePdfFilename(value) {
  const cleaned = String(value || '无标题便签')
    .replace(/[\\/:*?"<>|]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
  return cleaned.slice(0, 80) || '无标题便签'
}

function katexCss() {
  try {
    const cssPath = require.resolve('katex/dist/katex.min.css')
    const fontsDir = path.join(path.dirname(cssPath), 'fonts')
    return fs.readFileSync(cssPath, 'utf8').replace(
      /url\((['"]?)fonts\/([^'")]+)\1\)/g,
      (match, quote, file) => `url("${pathToFileURL(path.join(fontsDir, file)).href}")`
    )
  } catch {
    return ''
  }
}

function buildNotePrintHtml({ title, html }) {
  const safeTitle = escapeHtml(title || '无标题便签')
  const style = `
    ${katexCss()}
    body {
      margin: 0;
      color: #17202a;
      background: #ffffff;
      font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Segoe UI", sans-serif;
      font-size: 14px;
      line-height: 1.68;
      -webkit-font-smoothing: antialiased;
    }
    h1 { margin: 0 0 18px; font-size: 26px; line-height: 1.28; letter-spacing: -.01em; }
    h2 { margin: 22px 0 8px; font-size: 19px; line-height: 1.35; }
    h3 { margin: 18px 0 6px; font-size: 16px; line-height: 1.4; }
    h4, h5, h6 { margin: 14px 0 6px; font-size: 14px; line-height: 1.4; }
    p { margin: 8px 0; }
    blockquote { margin: 12px 0; padding: 4px 14px; border-left: 3px solid #d0d7de; color: #57606a; }
    code { padding: 0.15em 0.35em; border-radius: 4px; background: #f6f8fa; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.9em; }
    pre { padding: 12px; overflow-x: auto; border-radius: 6px; background: #f6f8fa; white-space: pre-wrap; word-break: break-word; }
    pre code { padding: 0; background: transparent; }
    table { width: 100%; margin: 14px 0; border-collapse: collapse; table-layout: auto; }
    th, td { padding: 7px 9px; border: 1px solid #d0d7de; text-align: left; vertical-align: top; }
    th { background: #f6f8fa; font-weight: 600; }
    img { max-width: 100%; height: auto; border-radius: 6px; }
    a { color: #1f6feb; text-decoration: none; }
    ul, ol { margin: 8px 0; padding-left: 24px; }
    li { margin: 3px 0; }
    input[type="checkbox"] { margin-right: 6px; }
    mark.bm-highlight-yellow, mark.note-mark-yellow { background: #fff2a8; }
    mark.bm-highlight-orange, mark.note-mark-orange { background: #ffd6a5; }
    mark.bm-highlight-pink, mark.note-mark-pink { background: #ffd1dc; }
    mark.bm-highlight-purple, mark.note-mark-purple { background: #eadcff; }
    mark.bm-highlight-blue, mark.note-mark-blue { background: #cfe8ff; }
    mark.bm-highlight-green, mark.note-mark-green { background: #d8f5d1; }
    mark { padding: 0.06em 0.2em; border-radius: 4px; color: inherit; }
    .katex-display { overflow-x: auto; overflow-y: hidden; }
    @media print {
      pre, blockquote, table, img, .katex-display { break-inside: avoid; }
      h1, h2, h3, h4 { break-after: avoid; }
    }
  `
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <title>${safeTitle}</title>
  <style>${style}</style>
</head>
<body>
  <h1>${safeTitle}</h1>
  ${html || '<p><br></p>'}
</body>
</html>`
}

module.exports = { buildNotePrintHtml, sanitizePdfFilename }
