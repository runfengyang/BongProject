import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const targetDir = path.join(root, 'vendor', 'darkline')
const appDir = path.join(targetDir, 'Darkline.app')
const binary = path.join(appDir, 'Contents', 'MacOS', 'Darkline')

const VERSION = '1.3.1'
const ZIP_NAME = `Darkline-${VERSION}-macos-universal.zip`
const URL = `https://anoma.ly/release/darkline/files/c19ae9f4d9cdd9fbfcdd443067a81205feb485177100b426bc4dcc6d76f03e78/${ZIP_NAME}`
const SHA256 = 'c19ae9f4d9cdd9fbfcdd443067a81205feb485177100b426bc4dcc6d76f03e78'

if (process.platform !== 'darwin') {
  console.error('fetch-darkline: 只支持 macOS')
  process.exit(1)
}
if (fs.existsSync(binary) && !process.argv.includes('--force')) {
  console.log(`Darkline ${VERSION} 已存在：${path.relative(root, appDir)}`)
  process.exit(0)
}

const tmpZip = path.join(os.tmpdir(), ZIP_NAME)
console.log(`下载 ${URL}`)
const response = await fetch(URL)
if (!response.ok) {
  console.error(`下载失败：HTTP ${response.status}`)
  process.exit(1)
}
fs.writeFileSync(tmpZip, Buffer.from(await response.arrayBuffer()))
const digest = crypto.createHash('sha256').update(fs.readFileSync(tmpZip)).digest('hex')
if (digest !== SHA256) {
  fs.rmSync(tmpZip, { force: true })
  console.error(`SHA256 不匹配：${digest}`)
  process.exit(1)
}

fs.rmSync(targetDir, { recursive: true, force: true })
fs.mkdirSync(targetDir, { recursive: true })
const result = spawnSync('/usr/bin/ditto', ['-x', '-k', tmpZip, targetDir], { stdio: 'inherit' })
fs.rmSync(tmpZip, { force: true })
if (result.status !== 0) {
  console.error('解压 Darkline 失败')
  process.exit(result.status || 1)
}
console.log(`Darkline ${VERSION} 已解压到 ${path.relative(root, appDir)}`)
