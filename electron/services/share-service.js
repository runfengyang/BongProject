const fs = require('node:fs')
const path = require('node:path')
const { spawn, execFileSync } = require('node:child_process')

const SHARE_DIR = __dirname + path.sep + '..'
const SCRIPT_LIST = path.join(SHARE_DIR, 'share-list.jxa.js')
const SCRIPT_SEND = path.join(SHARE_DIR, 'share-send.jxa.js')

function cleanPaths(input) {
  return (Array.isArray(input) ? input : [input])
    .map(item => String(item || '').trim())
    .filter((item, index, list) => item && list.indexOf(item) === index && fs.existsSync(item))
}

function readScript(file) {
  try { return fs.readFileSync(file, 'utf8') } catch (failure) { return '' }
}

// 同步获取当前可用的 macOS 共享服务（隔空投送 / 信息 / 备忘录 / 快捷指令 …），供应用内子菜单展示。
function listShareServices(input) {
  const paths = cleanPaths(input)
  if (!paths.length) return { ok: false, error: '找不到要共享的文件', services: [] }
  if (process.platform !== 'darwin') return { ok: false, error: '仅 macOS 支持系统共享', services: [] }
  const script = readScript(SCRIPT_LIST)
  if (!script) return { ok: false, error: '读取共享脚本失败', services: [] }
  try {
    const output = execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-', JSON.stringify(paths)], {
      input: script,
      timeout: 6000,
      encoding: 'utf8'
    })
    const services = JSON.parse(String(output || '').trim() || '[]')
    return { ok: true, services: Array.isArray(services) ? services : [] }
  } catch (failure) {
    return { ok: false, error: failure.message, services: [] }
  }
}

// 在后台调用指定的共享服务（独立进程，不阻塞主进程；隔空投送等服务窗口由系统面板负责显示）。
function shareWithService(input) {
  const paths = cleanPaths(input?.paths)
  const serviceName = String(input?.service || '').trim()
  if (!paths.length) return { ok: false, error: '找不到要共享的文件' }
  if (!serviceName) return { ok: false, error: '未指定共享方式' }
  if (process.platform !== 'darwin') return { ok: false, error: '仅 macOS 支持系统共享' }
  const script = readScript(SCRIPT_SEND)
  if (!script) return { ok: false, error: '读取共享脚本失败' }
  try {
    const child = spawn('/usr/bin/osascript', ['-l', 'JavaScript', '-', JSON.stringify(paths), serviceName], {
      detached: true,
      stdio: ['pipe', 'ignore', 'ignore']
    })
    child.on('error', () => {})
    child.stdin.on('error', () => {})
    child.stdin.end(script)
    child.unref()
  } catch (failure) {
    return { ok: false, error: failure.message }
  }
  return { ok: true, count: paths.length, service: serviceName }
}

module.exports = { listShareServices, shareWithService }
