import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const packagePath = path.join(root, 'package.json')
const backup = fs.readFileSync(packagePath, 'utf8')

const run = (command, args, env = {}) => {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, ...env }
  })
  if (result.status !== 0) process.exit(result.status || 1)
}

try {
  // 打包时拉取最新的 OpenCode runtime
  run(process.execPath, [path.join(root, 'scripts', 'fetch-opencode.mjs')])
  run('npm', ['run', 'build:vite'], { VITE_BONGPROJECT_OPENCODE_ONLY: '1' })
  fs.rmSync(path.join(root, 'dist-electron'), { recursive: true, force: true })
  run('npx', ['electron-builder', '--mac', 'zip', '--arm64', '-c.extraMetadata.releaseMode=opencode', '--publish', 'never'], {
    VITE_BONGPROJECT_OPENCODE_ONLY: '1',
    CSC_IDENTITY_AUTO_DISCOVERY: 'false'
  })
} finally {
  // electron-builder rewrites package.json in place when extraMetadata is passed from the CLI
  fs.writeFileSync(packagePath, backup)
}
