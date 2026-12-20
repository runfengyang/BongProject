const { execFile } = require('node:child_process')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { promisify } = require('node:util')

const run = promisify(execFile)

function bundledRoot() {
  const candidates = [
    path.join(process.resourcesPath || '', 'ocr'),
    path.join(__dirname, '..', '..', 'ocr-runtime')
  ]
  for (const candidate of candidates) {
    try {
      if (require('node:fs').statSync(candidate).isDirectory()) return candidate
    } catch { /* try the next location */ }
  }
  return ''
}

function ocrEnvironment(root) {
  if (!root) return { ...process.env }
  return {
    ...process.env,
    TESSDATA_PREFIX: path.join(root, 'share', 'tessdata'),
    FONTCONFIG_FILE: path.join(root, 'share', 'fonts', 'fonts.conf'),
    POPPLER_DATADIR: path.join(root, 'share', 'poppler')
  }
}

async function findTool(name, root) {
  if (root) {
    const bundled = path.join(root, 'bin', name)
    try {
      await fs.access(bundled, fs.constants.X_OK)
      return bundled
    } catch { /* fall back to PATH */ }
  }
  const pathEntries = String(process.env.PATH || '').split(path.delimiter)
  const extra = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin']
  for (const directory of [...pathEntries, ...extra]) {
    if (!directory) continue
    const candidate = path.join(directory, name)
    try {
      await fs.access(candidate, fs.constants.X_OK)
      return candidate
    } catch { /* keep looking */ }
  }
  return ''
}

async function requireTools() {
  const root = bundledRoot()
  const [pdftoppm, tesseract] = await Promise.all([findTool('pdftoppm', root), findTool('tesseract', root)])
  if (!pdftoppm || !tesseract) {
    throw new Error('OCR 工具缺失：应用包内没有 poppler/tesseract，本机 PATH 也没有安装')
  }
  return { pdftoppm, tesseract, env: ocrEnvironment(root) }
}

async function renderPages(pdftoppm, input, directory, dpi, env) {
  await run(pdftoppm, ['-r', String(dpi), '-png', input, path.join(directory, 'page')], { maxBuffer: 1024 * 1024 * 8, env })
  const files = (await fs.readdir(directory))
    .filter(name => /^page-\d+\.png$/.test(name))
    .sort((a, b) => Number(a.match(/\d+/)?.[0] || 0) - Number(b.match(/\d+/)?.[0] || 0))
  if (!files.length) throw new Error('没有从 PDF 中渲染出页面')
  return files.map(name => path.join(directory, name))
}

async function ocrPdf({ input, output, languages = 'eng+chi_sim', dpi = 300, engine }) {
  const { pdftoppm, tesseract, env } = await requireTools()
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bong-ocr-'))
  try {
    const images = await renderPages(pdftoppm, input, directory, dpi, env)
    const parts = []
    for (let index = 0; index < images.length; index += 1) {
      const base = path.join(directory, `ocr-${String(index + 1).padStart(4, '0')}`)
      await run(tesseract, [images[index], base, '-l', languages, 'pdf'], { maxBuffer: 1024 * 1024 * 16, env })
      parts.push(`${base}.pdf`)
    }
    await engine.request('merge', { inputs: parts, output })
    return { output, pages: images.length }
  } finally {
    await fs.rm(directory, { recursive: true, force: true }).catch(() => {})
  }
}

async function ocrText({ input, languages = 'eng+chi_sim', dpi = 300 }) {
  const { pdftoppm, tesseract, env } = await requireTools()
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bong-ocr-'))
  try {
    const images = await renderPages(pdftoppm, input, directory, dpi, env)
    const pages = []
    for (const image of images) {
      const { stdout } = await run(tesseract, [image, 'stdout', '-l', languages], { maxBuffer: 1024 * 1024 * 32, env })
      pages.push(stdout.trim())
    }
    return pages.join('\n\n').trim()
  } finally {
    await fs.rm(directory, { recursive: true, force: true }).catch(() => {})
  }
}

module.exports = { ocrPdf, ocrText }
