const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const MAGIC_SCRAPER_REF = '8206d57c63ef3b7e45a15d1e35d990f7049a76a2'
const SPEC = `magic-scraper-v3[browser-capture] @ git+https://github.com/Abomination81/magic-scraper.git@${MAGIC_SCRAPER_REF}`
const ENV_REV = `${MAGIC_SCRAPER_REF}+browser-capture`

function findUv() {
  const home = os.homedir()
  const candidates = [
    process.env.UV_BIN,
    path.join(home, '.local', 'bin', 'uv'),
    '/opt/homebrew/bin/uv',
    '/usr/local/bin/uv'
  ].filter(Boolean)
  for (const candidate of candidates) {
    try { if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate } catch { /* next */ }
  }
  const probe = spawnSync('uv', ['--version'], { encoding: 'utf8' })
  return probe.status === 0 ? 'uv' : ''
}

function findPython() {
  const home = os.homedir()
  const uvPythonRoot = path.join(home, '.local', 'share', 'uv', 'python')
  const uvPythons = []
  try {
    for (const entry of fs.readdirSync(uvPythonRoot)) {
      const match = /^cpython-3\.(1[1-9])\./.exec(entry)
      if (!match) continue
      const bin = path.join(uvPythonRoot, entry, 'bin', 'python3')
      if (fs.existsSync(bin)) uvPythons.push({ minor: Number(match[1]), bin })
    }
  } catch { /* uv python dir absent */ }
  uvPythons.sort((a, b) => b.minor - a.minor)
  const candidates = [
    process.env.MAGIC_SCRAPER_PYTHON,
    ...uvPythons.map(item => item.bin),
    path.join(home, '.local', 'bin', 'python3.12'),
    path.join(home, '.local', 'bin', 'python3.11'),
    '/opt/anaconda3/bin/python3.12',
    '/opt/homebrew/bin/python3.12',
    '/opt/homebrew/bin/python3.13',
    '/usr/local/bin/python3.12',
    '/opt/homebrew/bin/python3.11'
  ].filter(Boolean)
  for (const candidate of candidates) {
    try { if (fs.existsSync(candidate)) return candidate } catch { /* next */ }
  }
  return ''
}

function magicScraperPaths(userData) {
  const venvDir = path.join(userData, 'magic-scraper-venv')
  return {
    venvDir,
    marker: path.join(venvDir, '.bong-ref'),
    python: path.join(venvDir, 'bin', 'python'),
    binary: path.join(venvDir, 'bin', 'magic-scraper-mcp'),
    dataDir: path.join(userData, 'magic-scraper')
  }
}

function ensureMagicScraperEnv({ userData, install = true } = {}) {
  if (!userData) return null
  const paths = magicScraperPaths(userData)
  const ready = fs.existsSync(paths.binary) && (() => {
    try { return fs.readFileSync(paths.marker, 'utf8').trim() === ENV_REV } catch { return false }
  })()
  if (ready) {
    fs.mkdirSync(paths.dataDir, { recursive: true })
    return { command: [paths.binary, '--compact'], environment: { MAGIC_SCRAPER_DATA_DIR: paths.dataDir } }
  }
  if (!install) return null
  const uv = findUv()
  const py = findPython()
  if (!uv || !py) throw new Error('magic-scraper 需要 uv 和 Python 3.11+ 来初始化运行环境')
  fs.mkdirSync(userData, { recursive: true })
  fs.rmSync(paths.venvDir, { recursive: true, force: true })
  const v = spawnSync(uv, ['venv', '--python', py, paths.venvDir], { encoding: 'utf8', timeout: 120000 })
  if (v.status !== 0) throw new Error(`magic-scraper venv 创建失败：${(v.stderr || v.stdout || '').slice(-600)}`)
  const i = spawnSync(uv, ['pip', 'install', '--python', paths.python, SPEC], {
    encoding: 'utf8',
    timeout: 300000,
    env: { ...process.env, PATH: `${path.dirname(uv)}:${process.env.PATH || ''}` }
  })
  if (i.status !== 0 || !fs.existsSync(paths.binary)) {
    throw new Error(`magic-scraper 安装失败：${(i.stderr || i.stdout || '').slice(-600)}`)
  }
  fs.writeFileSync(paths.marker, ENV_REV, 'utf8')
  fs.mkdirSync(paths.dataDir, { recursive: true })
  return { command: [paths.binary, '--compact'], environment: { MAGIC_SCRAPER_DATA_DIR: paths.dataDir } }
}

function magicScraperMcpServer(userData) {
  try {
    return ensureMagicScraperEnv({ userData })
  } catch (error) {
    console.error('[magic-scraper] 初始化失败：', error?.message || error)
    return null
  }
}

module.exports = { MAGIC_SCRAPER_REF, magicScraperPaths, ensureMagicScraperEnv, magicScraperMcpServer }
