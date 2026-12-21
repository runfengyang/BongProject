import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const targetDir = path.join(root, 'vendor', 'darkline-web')
const tmpDir = path.join(root, 'vendor', '.darkline-web-tmp')
const BASE = 'https://anoma.ly/darkline/app/'
const MODEL_BASE = 'https://anoma.ly/release/darkline/files/'
const OCR_FILES = ['ocr/ocr-bridge.js', 'ocr/ocr-worker.js', 'ocr/ocr-storage.js', 'ocr/ocr.js', 'ocr/ocr_bg.wasm']

async function get(url) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`下载失败 ${url}: HTTP ${response.status}`)
  return Buffer.from(await response.arrayBuffer())
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex')
}

function write(relative, buffer) {
  const target = path.join(tmpDir, relative)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, buffer)
}

async function main() {
  if (!process.argv.includes('--force') && fs.existsSync(path.join(targetDir, 'index.html')) && fs.existsSync(path.join(targetDir, 'version.json'))) {
    console.log(`Darkline Web 已存在：${path.relative(root, targetDir)}（用 --force 重新下载）`)
    return
  }
  fs.rmSync(tmpDir, { recursive: true, force: true })
  fs.mkdirSync(tmpDir, { recursive: true })

  const swText = (await get(`${BASE}sw.js`)).toString('utf8')
  const version = /const VERSION = "([^"]+)"/.exec(swText)?.[1] || ''
  const filesMatch = /const FILES = (\[[\s\S]*?\]);/.exec(swText)
  if (!filesMatch) throw new Error('sw.js 中没有找到 FILES 清单')
  const files = JSON.parse(filesMatch[1])
  let total = 0
  for (const entry of files) {
    const relative = entry.path === './' ? 'index.html' : entry.path.replace(/^\.\//, '')
    const buffer = await get(`${BASE}${entry.path === './' ? '' : relative}`)
    const digest = sha256(buffer)
    if (entry.sha256 && digest !== entry.sha256) throw new Error(`${relative} SHA256 不匹配：${digest}`)
    write(relative, buffer)
    total += buffer.length
  }
  if (!fs.existsSync(path.join(tmpDir, 'index.html'))) throw new Error('Web 包缺少 index.html')

  const ocrStorage = (await get(`${BASE}ocr/ocr-storage.js`)).toString('utf8')
  const models = [...ocrStorage.matchAll(/model\("([^"]+)",\s*(\d+),\s*"([0-9a-f]{64})"\)/g)]
    .map(match => ({ filename: match[1], bytes: Number(match[2]), sha256: match[3] }))
  for (const relative of OCR_FILES) {
    const buffer = await get(`${BASE}${relative}`)
    write(relative, buffer)
    total += buffer.length
  }
  for (const model of models) {
    const buffer = await get(`${MODEL_BASE}${model.sha256}/${model.filename}`)
    if (buffer.length !== model.bytes) throw new Error(`${model.filename} 大小不匹配：${buffer.length}`)
    if (sha256(buffer) !== model.sha256) throw new Error(`${model.filename} SHA256 不匹配`)
    write(`ocr-models/${model.sha256}/${model.filename}`, buffer)
    total += buffer.length
  }

  write('version.json', Buffer.from(`${JSON.stringify({ version, product: 'Darkline Web' }, null, 2)}\n`))
  fs.rmSync(targetDir, { recursive: true, force: true })
  fs.renameSync(tmpDir, targetDir)
  console.log(`Darkline Web ${version} 已下载到 ${path.relative(root, targetDir)}（${files.length + OCR_FILES.length + models.length} 个文件，${(total / 1024 / 1024).toFixed(1)} MB）`)
}

main().catch(error => {
  fs.rmSync(tmpDir, { recursive: true, force: true })
  console.error(error?.message || error)
  process.exit(1)
})
