import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const packagePath = path.join(root, 'package.json')
const backup = fs.readFileSync(packagePath, 'utf8')
const pkg = JSON.parse(backup)
const version = pkg.version
const distDir = path.join(root, 'dist-electron')
const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-release-assets-'))

const argVariant = process.argv.find(arg => arg.startsWith('--variant='))?.split('=')[1]
  || (process.argv.includes('--personal') ? 'personal' : process.argv.includes('--public') ? 'public' : 'both')

const run = (command, args, env = {}) => {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, ...env }
  })
  if (result.status !== 0) process.exit(result.status || 1)
}

const buildVariant = variant => {
  const isPublic = variant === 'public'
  const viteEnv = isPublic ? { VITE_BONGPROJECT_OPENCODE_ONLY: '1' } : { VITE_BONGPROJECT_OPENCODE_ONLY: '0' }
  run('npm', ['run', 'build:vite'], viteEnv)
  const electronArgs = ['electron-builder', '--mac', 'zip', '--arm64', '--publish', 'never']
  if (isPublic) electronArgs.push('-c.extraMetadata.releaseMode=opencode')
  run('npx', electronArgs, { ...viteEnv, CSC_IDENTITY_AUTO_DISCOVERY: 'false' })
  const builtZip = path.join(distDir, `BongProject-${version}-arm64-mac.zip`)
  if (!fs.existsSync(builtZip)) throw new Error(`未找到 electron-builder 产物：${builtZip}`)
  const targetName = isPublic ? `BongProject-${version}-arm64-mac.zip` : `BongProject-${version}-personal-arm64-mac.zip`
  fs.copyFileSync(builtZip, path.join(staging, targetName))
  console.log(`[build-release] ${targetName} ready`)
}

try {
  run(process.execPath, [path.join(root, 'scripts', 'fetch-opencode.mjs')])
  run(process.execPath, [path.join(root, 'scripts', 'fetch-papilot.mjs')])
  fs.rmSync(distDir, { recursive: true, force: true })
  if (argVariant === 'public' || argVariant === 'both') buildVariant('public')
  if (argVariant === 'personal' || argVariant === 'both') buildVariant('personal')
  for (const file of fs.readdirSync(staging)) {
    fs.copyFileSync(path.join(staging, file), path.join(distDir, file))
  }
  fs.rmSync(path.join(distDir, 'mac-arm64'), { recursive: true, force: true })
} finally {
  // electron-builder rewrites package.json in place when extraMetadata is passed from the CLI
  fs.writeFileSync(packagePath, backup)
  fs.rmSync(staging, { recursive: true, force: true })
}

// 工作区 dist/ 恢复为个人版前端（公开版构建注入了 VITE_BONGPROJECT_OPENCODE_ONLY=1）
run('npm', ['run', 'build:vite'])
console.log(`[build-release] done (variant=${argVariant})`)
