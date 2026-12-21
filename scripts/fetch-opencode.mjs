import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const targetDir = path.join(root, 'vendor', 'opencode-runtime')
const binary = path.join(targetDir, 'opencode')
const versionPath = path.join(targetDir, 'version.json')
const REGISTRIES = [
  process.env.OPENCODE_NPM_REGISTRY,
  'https://registry.npmmirror.com',
  'https://registry.npmjs.org'
].filter(Boolean)
const ok = value => /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.test(String(value || '').trim())

function platformPackage() {
  return `@opencode/cli-${process.platform}-${process.arch === 'x64' ? 'x64' : process.arch}`
}

async function fetchLatest() {
  const pkg = platformPackage()
  let lastError = null
  for (const registry of REGISTRIES) {
    try {
      const response = await fetch(`${registry.replace(/\/+$/, '')}/${pkg}/latest`, { headers: { accept: 'application/json' } })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const data = await response.json()
      const version = String(data?.version || '')
      const tarball = String(data?.dist?.tarball || '')
      const integrity = String(data?.dist?.integrity || '')
      if (!ok(version) || !tarball) throw new Error('元数据不完整')
      return { version, tarball, integrity, package: pkg }
    } catch (error) {
      lastError = error
    }
  }
  throw new Error(`检查 OpenCode 最新版本失败：${lastError?.message || '无法连接更新源'}`)
}

function verifyDigest(buffer, integrity) {
  if (!integrity) return true
  const [algorithm, expected] = integrity.split('-', 2)
  if (algorithm !== 'sha512' || !expected) return false
  return crypto.createHash('sha512').update(buffer).digest('base64') === expected
}

function readVersion() {
  try { return JSON.parse(fs.readFileSync(versionPath, 'utf8')) } catch { return null }
}

async function main() {
  const latest = await fetchLatest()
  const current = readVersion()
  if (!process.argv.includes('--force') && current?.version === latest.version && fs.existsSync(binary)) {
    console.log(`OpenCode ${latest.version} 已存在：vendor/opencode-runtime`)
    return
  }
  const response = await fetch(latest.tarball)
  if (!response.ok) throw new Error(`下载失败：HTTP ${response.status}`)
  const buffer = Buffer.from(await response.arrayBuffer())
  if (!verifyDigest(buffer, latest.integrity)) throw new Error('下载包校验失败')
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bong-opencode-fetch-'))
  try {
    const archive = path.join(tempDir, 'runtime.tgz')
    fs.writeFileSync(archive, buffer)
    const tar = spawnSync('tar', ['-xzf', archive, '-C', tempDir], { encoding: 'utf8' })
    if (tar.status !== 0) throw new Error(`解压失败：${String(tar.stderr || '').trim() || tar.status}`)
    const source = path.join(tempDir, 'package', 'bin', 'opencode')
    if (!fs.existsSync(source)) throw new Error('运行包内没有 opencode 二进制')
    fs.mkdirSync(targetDir, { recursive: true })
    const staging = path.join(targetDir, `.opencode-${latest.version}.tmp`)
    fs.copyFileSync(source, staging)
    fs.chmodSync(staging, 0o755)
    const check = spawnSync(staging, ['--version'], { encoding: 'utf8', timeout: 15000 })
    if (check.status !== 0 || !String(check.stdout || '').includes(latest.version)) {
      fs.rmSync(staging, { force: true })
      throw new Error('新版本运行时冒烟检查失败')
    }
    fs.renameSync(staging, binary)
    fs.writeFileSync(versionPath, `${JSON.stringify({
      version: latest.version,
      platform: process.platform,
      arch: process.arch,
      package: latest.package
    }, null, 2)}\n`)
    console.log(`OpenCode ${latest.version} 已更新：vendor/opencode-runtime`)
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
}

main().catch(error => {
  console.error(error?.message || error)
  process.exit(1)
})
