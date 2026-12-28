import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const argValue = flag => {
  const i = args.indexOf(flag)
  return i >= 0 ? args[i + 1] : ''
}

const appPath = path.resolve(argValue('--app') || '/Applications/BongProject.app')
const checkOnly = args.includes('--check-only')
const pkg = require(path.join(root, 'package.json'))
let zipPath = argValue('--zip')
if (!zipPath) {
  const build = spawnSync('node', [path.join(root, 'scripts', 'build-release.mjs'), '--variant=personal'], {
    cwd: root,
    stdio: 'inherit'
  })
  if (build.status !== 0) process.exit(build.status || 1)
  zipPath = path.join(root, 'dist-electron', `BongProject-${pkg.version}-personal-arm64-mac.zip`)
}
zipPath = path.resolve(zipPath)

async function main() {
  if (!fs.existsSync(zipPath)) throw new Error(`找不到个人安装包：${zipPath}`)
  if (!fs.existsSync(path.join(appPath, 'Contents'))) throw new Error(`找不到目标应用：${appPath}`)

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-asar-guard-'))
  try {
    execFileSync('/usr/bin/unzip', ['-o', '-q', zipPath, 'BongProject.app/Contents/Resources/app.asar', '-d', tmpDir], { stdio: 'ignore', maxBuffer: 16 * 1024 * 1024 })
    const tmpAsar = path.join(tmpDir, 'BongProject.app', 'Contents', 'Resources', 'app.asar')
    const asar = require('@electron/asar')
    const innerPkg = JSON.parse(asar.extractFile(tmpAsar, 'package.json').toString('utf8'))
    if (innerPkg.releaseMode === 'opencode') {
      throw new Error(`所选 zip 是公开版（releaseMode=opencode，使用线上 GitHub 更新渠道），拒绝覆盖个人版以免改变本机更新渠道：${zipPath}`)
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }

  console.log(`[install-personal] 校验通过（个人完整版）：${zipPath}`)
  if (checkOnly) return

  const expectedCmd = `${appPath}/Contents/MacOS/BongProject`
  const runningPids = () => {
    try {
      return execFileSync('ps', ['-ax', '-o', 'pid=,command='], { encoding: 'utf8' })
        .split('\n')
        .map(line => line.trim())
        .map(line => {
          const sp = line.indexOf(' ')
          return sp > 0 ? [Number(line.slice(0, sp)), line.slice(sp + 1).trim()] : [0, '']
        })
        .filter(([pid, cmd]) => pid > 0 && pid !== process.pid && cmd === expectedCmd)
        .map(([pid]) => pid)
    } catch {
      return []
    }
  }

  const oldPids = runningPids()
  if (oldPids.length) {
    console.log(`[install-personal] 正在退出运行中的 BongProject (pid: ${oldPids.join(', ')})`)
    if (appPath === '/Applications/BongProject.app') {
      try { execFileSync('/usr/bin/osascript', ['-e', 'tell application "BongProject" to quit'], { stdio: 'ignore' }) } catch {}
    }
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
    for (let i = 0; i < 20 && runningPids().length; i += 1) await sleep(500)
    for (const pid of runningPids()) { try { process.kill(pid, 'SIGTERM') } catch {} }
    for (let i = 0; i < 20 && runningPids().length; i += 1) await sleep(500)
    for (const pid of runningPids()) { try { process.kill(pid, 'SIGKILL') } catch {} }
    for (let i = 0; i < 20 && runningPids().length; i += 1) await sleep(500)
    if (runningPids().length) throw new Error(`旧进程未退出：${runningPids().join(', ')}`)
  }

  const { installFromZip } = require(path.join(root, 'electron/services/update-service.js'))
  await installFromZip(zipPath, {
    appPath,
    platform: 'darwin',
    pid: 999999,
    quit: false,
    openAfter: false,
    sender: null,
    runScript: scriptPath => execFileSync('/bin/sh', [scriptPath], { stdio: 'inherit' })
  })

  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', appPath])
  const installedVersion = execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', path.join(appPath, 'Contents', 'Info.plist')], { encoding: 'utf8' }).trim()
  execFileSync('/usr/bin/open', [appPath])
  console.log(`[install-personal] 已替换安装到 ${appPath}（版本 ${installedVersion}）并已重新打开`)
}

main().catch(error => {
  console.error(`[install-personal] 失败：${error?.message || error}`)
  process.exit(1)
})
