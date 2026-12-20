const { execFile } = require('node:child_process')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { promisify } = require('node:util')
const { app } = require('electron')

const run = promisify(execFile)

const REPO = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main'

const MODELS = [
  {
    id: 'large-v3',
    file: 'ggml-large-v3.bin',
    label: 'Whisper large-v3',
    summary: '默认模型 · 中文精度最高',
    bytes: 3_095_033_483,
    url: `${REPO}/ggml-large-v3.bin`
  },
  {
    id: 'large-v3-turbo',
    file: 'ggml-large-v3-turbo.bin',
    label: 'Whisper large-v3 Turbo',
    summary: '速度快数倍 · 精度接近 large-v3',
    bytes: 1_624_555_275,
    url: `${REPO}/ggml-large-v3-turbo.bin`
  },
  {
    id: 'small',
    file: 'ggml-small.bin',
    label: 'Whisper small',
    summary: '轻量 · 适合日常口述',
    bytes: 487_601_967,
    url: `${REPO}/ggml-small.bin`
  },
  {
    id: 'base',
    file: 'ggml-base.bin',
    label: 'Whisper base',
    summary: '更小更快 · 中文准确率一般',
    bytes: 147_951_465,
    url: `${REPO}/ggml-base.bin`
  },
  {
    id: 'tiny',
    file: 'ggml-tiny.bin',
    label: 'Whisper tiny',
    summary: '最小 · 仅适合应急',
    bytes: 77_691_713,
    url: `${REPO}/ggml-tiny.bin`
  }
]

const DEFAULT_MODEL_ID = MODELS[0].id

const MAX_SECONDS = 150

function runtimeRoot() {
  const candidates = [
    path.join(process.resourcesPath || '', 'voice'),
    path.join(__dirname, '..', '..', 'voice-runtime')
  ]
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isDirectory()) return candidate
    } catch { /* try the next location */ }
  }
  return ''
}

function cliPath() {
  const root = runtimeRoot()
  return root ? path.join(root, 'bin', 'whisper-cli') : ''
}

function modelDir() {
  return path.join(app.getPath('userData'), 'voice-models')
}

function resolveModel(modelId) {
  return MODELS.find(model => model.id === modelId) || MODELS[0]
}

function modelPath(model) {
  return path.join(modelDir(), model.file)
}

function modelSize(model) {
  try {
    return fs.statSync(modelPath(model)).size
  } catch {
    return 0
  }
}

function hasMagic(model) {
  try {
    const fd = fs.openSync(modelPath(model), 'r')
    const head = Buffer.alloc(4)
    fs.readSync(fd, head, 0, 4, 0)
    fs.closeSync(fd)
    return head.readUInt32LE(0) === 0x67676d6c
  } catch {
    return false
  }
}

function isReady(model) {
  return modelSize(model) > 0 && hasMagic(model)
}

let download = null

function models() {
  return MODELS.map(model => {
    const size = modelSize(model)
    const active = download && download.modelId === model.id ? download : null
    return {
      id: model.id,
      label: model.label,
      summary: model.summary,
      sizeBytes: model.bytes,
      default: model.id === DEFAULT_MODEL_ID,
      downloaded: size > 0 && hasMagic(model),
      bytes: size,
      downloading: Boolean(active),
      progress: active ? { received: active.received, total: active.total } : null
    }
  })
}

function status(modelId) {
  const model = resolveModel(modelId)
  const cli = cliPath()
  const size = modelSize(model)
  const active = download && download.modelId === model.id ? download : null
  return {
    cli: Boolean(cli) && fs.existsSync(cli),
    model: size > 0 && hasMagic(model),
    modelId: model.id,
    modelLabel: model.label,
    modelBytes: size,
    expectedBytes: model.bytes,
    downloading: Boolean(active),
    downloadModelId: active ? active.modelId : '',
    downloaded: active ? active.received : 0,
    total: active ? active.total : 0
  }
}

function cancelDownload(modelId) {
  if (!download) return false
  if (modelId && download.modelId !== resolveModel(modelId).id) return false
  download.controller.abort()
  return true
}

async function ensureModel(modelId, onProgress = () => {}) {
  const model = resolveModel(modelId)
  if (isReady(model)) return true
  if (download) {
    if (download.modelId === model.id) return download.promise
    throw new Error('语音模型正在下载中')
  }
  await fsp.mkdir(modelDir(), { recursive: true })
  const target = modelPath(model)
  const part = `${target}.part`
  const controller = new AbortController()
  const state = { modelId: model.id, controller, received: 0, total: 0, promise: null }
  download = state

  state.promise = (async () => {
    try {
      const response = await fetch(model.url, { signal: controller.signal })
      if (!response.ok || !response.body) throw new Error(`模型下载失败（HTTP ${response.status}）`)
      const total = Number(response.headers.get('content-length') || 0)
      state.total = total
      const handle = fs.createWriteStream(part)
      try {
        for await (const chunk of response.body) {
          state.received += chunk.length
          if (!handle.write(chunk)) await new Promise(resolve => handle.once('drain', resolve))
          onProgress({ modelId: model.id, received: state.received, total })
        }
        await new Promise((resolve, reject) => handle.end(error => error ? reject(error) : resolve()))
      } catch (error) {
        handle.destroy()
        throw error
      }
      if (total && state.received !== total) throw new Error('模型下载不完整，请重试')
      await fsp.rename(part, target)
      if (!isReady(model)) throw new Error('模型文件损坏，请重试')
      return true
    } catch (error) {
      await fsp.rm(part, { force: true })
      if (error.name === 'AbortError') throw new Error('已取消下载')
      throw error
    } finally {
      if (download === state) download = null
    }
  })()
  return state.promise
}

const NOISE = /^[\[(（].*[\])）]$/
const HALLUCINATION = [
  /优优独播剧场/i,
  /yoyo television/i,
  /请不吝点赞/,
  /未经许可[，,]?\s*不得翻唱/,
  /字幕由.{0,16}(提供|制作)/,
  /明镜与点点/,
  /amara\.org/i,
  /^(感谢|谢谢)观看[。！!]?$/,
  /^thanks? (you )?(so much )?for watching[.!]?$/i,
  /^thank you[.!]?$/i
]

function cleanupTranscript(raw) {
  return String(raw || '')
    .split('\n')
    .map(line => line.trim())
    .filter(line => line && !NOISE.test(line) && !HALLUCINATION.some(rule => rule.test(line)))
    .join(' ')
    .replace(/\s+([，。！？、；：])/g, '$1')
    .replace(/([，。！？、；：])\s+(?=[\u4e00-\u9fa5])/g, '$1')
    .replace(/([\u4e00-\u9fa5])\s*,\s*(?=[\u4e00-\u9fa5])/g, '$1，')
    .trim()
}

async function transcribe(buffer, options = {}) {
  const cli = cliPath()
  if (!cli || !fs.existsSync(cli)) throw new Error('语音识别组件缺失，请重新安装 BongProject')
  const model = resolveModel(options.model)
  if (!isReady(model)) throw new Error(`语音模型「${model.label}」尚未就绪`)
  if (!buffer || buffer.length < 1600) return ''

  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'bong-voice-'))
  const wav = path.join(dir, 'audio.wav')
  const out = path.join(dir, 'out')
  try {
    await fsp.writeFile(wav, buffer)
    const args = [
      '-m', modelPath(model),
      '-f', wav,
      '-l', options.language || 'zh',
      '-t', String(Math.max(2, Math.min(8, os.cpus().length - 1))),
      '-nt',
      '-np',
      '-otxt',
      '-of', out
    ]
    if (options.prompt) args.push('--prompt', String(options.prompt))
    else if ((options.language || 'zh') === 'zh') args.push('--prompt', '以下是普通话的句子，请用简体中文转写。')
    await run(cli, args, { maxBuffer: 32 * 1024 * 1024, timeout: 120_000 })
    return cleanupTranscript(await fsp.readFile(`${out}.txt`, 'utf8'))
  } finally {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

module.exports = {
  status,
  models,
  ensureModel,
  cancelDownload,
  transcribe,
  cleanupTranscript,
  MAX_SECONDS,
  MODELS,
  DEFAULT_MODEL_ID,
  resolveModel
}
