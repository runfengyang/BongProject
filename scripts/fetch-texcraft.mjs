import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const VERSION = '0.40.2'
const targetDir = path.join(root, 'vendor', 'texcraft-web')
const stagingDir = path.join(root, 'vendor', '.texcraft-web-new')
const tmpDir = path.join(root, 'vendor', '.texcraft-web-tmp')
const RELEASE = `https://github.com/skadge/texcraft/releases/download/v${VERSION}`
const RAW = 'https://raw.githubusercontent.com/skadge/texcraft/main'
const ARCHIVE = `${RELEASE}/texcraft-web-${VERSION}.tar.gz`
const EXTRA = ['LICENSE-APACHE', 'LICENSE-MIT', 'NOTICE']

async function download(url) {
  const response = await fetch(url, { headers: { 'user-agent': 'bongproject-fetch' } })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return Buffer.from(await response.arrayBuffer())
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex')
}

async function main() {
  if (!process.argv.includes('--force') && fs.existsSync(path.join(targetDir, 'version.json')) && fs.existsSync(path.join(targetDir, 'index.html'))) {
    console.log(`TeXCraft Web ${VERSION} 已存在：${path.relative(root, targetDir)}（用 --force 重新安装）`)
    return
  }
  console.warn('注意：--force 会用未打补丁的上游 TeXCraft 覆盖 vendor/texcraft-web；本项目的构建含中文本地化、内联 AI 修改框、Overleaf 按钮等补丁（见 AGENTS.md），覆盖后需要重新应用补丁并重新构建。')
  fs.rmSync(tmpDir, { recursive: true, force: true })
  fs.rmSync(stagingDir, { recursive: true, force: true })
  fs.mkdirSync(tmpDir, { recursive: true })

  let checksum = ''
  try {
    const sums = (await download(`${RELEASE}/SHA256SUMS`)).toString('utf8')
    const line = sums.split('\n').find(entry => entry.includes(`texcraft-web-${VERSION}.tar.gz`))
    checksum = line ? line.trim().split(/\s+/)[0] : ''
  } catch { checksum = '' }

  const archive = await download(ARCHIVE)
  if (checksum && sha256(archive) !== checksum) throw new Error('TeXCraft Web 压缩包 SHA256 校验失败')
  const tgz = path.join(tmpDir, 'texcraft-web.tar.gz')
  fs.writeFileSync(tgz, archive)
  const unpack = path.join(tmpDir, 'unpack')
  fs.mkdirSync(unpack)
  const extracted = spawnSync('tar', ['-xzf', tgz, '-C', unpack], { stdio: 'inherit' })
  if (extracted.status !== 0) throw new Error('解压 TeXCraft Web 失败')
  const web = path.join(unpack, 'web')
  if (!fs.existsSync(path.join(web, 'index.html'))) throw new Error('TeXCraft Web 压缩包缺少 web/index.html')

  fs.mkdirSync(stagingDir, { recursive: true })
  for (const name of fs.readdirSync(web)) {
    if (name.endsWith('.br') || name.endsWith('.gz') || name === '.trunk-lock') continue
    fs.renameSync(path.join(web, name), path.join(stagingDir, name))
  }
  for (const file of EXTRA) {
    try { fs.writeFileSync(path.join(stagingDir, file), await download(`${RAW}/${file}`)) } catch { /* 许可文件缺失不阻断安装 */ }
  }
  fs.writeFileSync(path.join(stagingDir, 'version.json'), JSON.stringify({ version: VERSION, product: 'TeXCraft Web', fetchedAt: new Date().toISOString() }, null, 2) + '\n')

  const required = ['index.html', 'engine-worker-2f2cd11d538aa789_loader.js', 'texcraft-web-6afcf5cef25a86b0_bg.wasm']
  for (const file of required) {
    if (!fs.existsSync(path.join(stagingDir, file))) throw new Error(`TeXCraft Web 运行时不完整，缺少 ${file}`)
  }
  fs.rmSync(targetDir, { recursive: true, force: true })
  fs.renameSync(stagingDir, targetDir)
  fs.rmSync(tmpDir, { recursive: true, force: true })
  console.log(`TeXCraft Web ${VERSION} 已安装到 ${path.relative(root, targetDir)}`)
}

main().catch(error => {
  fs.rmSync(tmpDir, { recursive: true, force: true })
  fs.rmSync(stagingDir, { recursive: true, force: true })
  console.error(error?.message || error)
  process.exit(1)
})
