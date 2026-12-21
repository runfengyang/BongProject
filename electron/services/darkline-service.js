const { spawn } = require('node:child_process')
const crypto = require('node:crypto')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')

const APP_NAME = 'Darkline.app'
const BINARY_NAME = 'Darkline'
const BUNDLE_ID = 'anomaly.darkline'
const SETTINGS_PATH = ['config', BUNDLE_ID, 'settings.toml']
const AGENT_PREF_LINE = 'agents.local = true'
// macOS caps Unix socket paths at 104 bytes. Darkline puts its agent socket at
// <root>/cache/anomaly.darkline/agents/mcp.sock, so the RUNE_DIRS_ROOT must stay short.
const ROOT_DIR_NAME = 'dl'
const SOCKET_LIMIT = 104

function darklineRoot(userData) {
  const root = path.join(userData, ROOT_DIR_NAME)
  const socket = path.join(root, 'cache', BUNDLE_ID, 'agents', 'mcp.sock')
  if (Buffer.byteLength(socket) >= SOCKET_LIMIT) throw new Error('BongProject 用户数据目录路径过长，无法创建 Darkline 的 MCP 套接字')
  return root
}

function resolveBinary(options = {}) {
  const candidates = [
    path.join(options.resourcesPath || '', 'darkline', APP_NAME, 'Contents', 'MacOS', BINARY_NAME),
    path.join(options.appRoot || '', 'vendor', 'darkline', APP_NAME, 'Contents', 'MacOS', BINARY_NAME)
  ]
  for (const candidate of candidates) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK)
      return candidate
    } catch { /* try the next location */ }
  }
  return ''
}

async function sha256(filePath) {
  const hash = crypto.createHash('sha256')
  await new Promise((resolve, reject) => {
    const stream = fs.createReadStream(filePath)
    stream.on('data', chunk => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', resolve)
  })
  return hash.digest('hex')
}

async function prepareWorkingCopy(original, tempDir) {
  await fsp.mkdir(tempDir, { recursive: true })
  const stamp = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
  const target = path.join(tempDir, `${stamp}-${path.basename(original)}`)
  await fsp.copyFile(original, target)
  return target
}

function clearSession(root) {
  try { fs.rmSync(path.join(root, 'state', BUNDLE_ID, 'session.json'), { force: true }) } catch { /* ignore */ }
}

function ensureAgentPref(root) {
  const filePath = path.join(root, ...SETTINGS_PATH)
  let content = ''
  try { content = fs.readFileSync(filePath, 'utf8') } catch { content = '' }
  const enabled = /^\s*agents\.local\s*=\s*true\b/m.test(content)
    || /^\s*\[agents\]\s*$[\s\S]*?^\s*local\s*=\s*true\b/m.test(content)
  if (enabled) return filePath
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const next = content
    ? `${AGENT_PREF_LINE}\n${content}`
    : `version = 1\n${AGENT_PREF_LINE}\n`
  fs.writeFileSync(filePath, next, 'utf8')
  return filePath
}

function launch(binary, filePath, root, env = process.env) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, [filePath], {
      stdio: 'ignore',
      env: { ...env, RUNE_DIRS_ROOT: root, READER_DISABLE_UPDATES: '1' }
    })
    child.once('error', reject)
    child.once('exit', (code, signal) => resolve({ code: code ?? 0, signal }))
  })
}

async function promptSaveChoice(dialog, options) {
  const { name, defaultOutput } = options
  const { response } = await dialog.showMessageBox({
    type: 'question',
    title: '保存修改',
    message: `「${name}」已被修改`,
    detail: '覆盖原文件会立即写回项目中的 PDF；也可以另存为新的副本。',
    buttons: ['覆盖原文件', '另存为副本…', '放弃修改'],
    defaultId: 0,
    cancelId: 2,
    noLink: true
  })
  if (response === 2) return { action: 'discard' }
  if (response === 0) return { action: 'overwrite' }
  const { canceled, filePath } = await dialog.showSaveDialog({
    title: '另存编辑后的 PDF',
    defaultPath: defaultOutput,
    filters: [{ name: 'PDF', extensions: ['pdf'] }]
  })
  if (canceled || !filePath) return { action: 'discard' }
  return { action: 'saveAs', target: filePath }
}

function samePath(a, b) {
  return path.resolve(a) === path.resolve(b)
}

async function finishEdit(options) {
  const { original, workingCopy, dialog, binary, root, tempDir, launchFile = launch } = options
  await clearSession(root)
  await launchFile(binary, workingCopy, root)
  const changed = await sha256(workingCopy) !== await sha256(original)
  if (!changed) return { changed: false }
  const base = path.basename(original, path.extname(original))
  const choice = await promptSaveChoice(dialog, {
    name: path.basename(original),
    defaultOutput: path.join(path.dirname(original), `${base}-edited.pdf`)
  })
  if (choice.action === 'discard') return { changed: false, discarded: true }
  if (choice.action === 'overwrite') {
    await fsp.copyFile(workingCopy, original)
    return { changed: true, saved: original, replaced: true }
  }
  if (samePath(choice.target, original)) throw new Error('不能覆盖原文件，请选择其他输出路径')
  const target = /\.pdf$/i.test(choice.target) ? choice.target : `${choice.target}.pdf`
  await fsp.copyFile(workingCopy, target)
  return { changed: true, saved: target, replaced: false }
}

async function editPdf(options) {
  const { original, userData, resourcesPath, appRoot, dialog, launchFile } = options
  const binary = options.binary || resolveBinary({ resourcesPath, appRoot })
  if (!binary) throw new Error('Darkline 尚未打包：请先运行 npm run fetch:darkline')
  if (path.extname(original).toLowerCase() !== '.pdf') throw new Error('该文件不是 PDF')
  const root = darklineRoot(userData)
  const tempDir = path.join(userData, 'darkline-edit')
  ensureAgentPref(root)
  const workingCopy = await prepareWorkingCopy(original, tempDir)
  try {
    return await finishEdit({ original, workingCopy, dialog, binary, root, tempDir, launchFile })
  } finally {
    await fsp.rm(workingCopy, { force: true }).catch(() => {})
  }
}

module.exports = { resolveBinary, darklineRoot, sha256, prepareWorkingCopy, clearSession, ensureAgentPref, launch, promptSaveChoice, finishEdit, editPdf }
