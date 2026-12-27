const { app } = require('electron')
const fs = require('fs')
const fsp = require('fs/promises')
const os = require('os')
const path = require('path')
const { spawn, execFile } = require('child_process')
const { promisify } = require('util')
const { Readable } = require('stream')
const { finished } = require('stream/promises')

const REPO_OWNER = 'runfengyang'
const REPO_NAME = 'BongProject'
const RELEASE_API = `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/releases/latest`
const RELEASE_PAGE = `https://github.com/${REPO_OWNER}/${REPO_NAME}/releases`
const USER_AGENT = 'BongProject-Updater'
const REQUEST_TIMEOUT_MS = 20000

let latestRelease = null
let lastCheck = null

const parseVersion = value => String(value || '')
  .replace(/^v/i, '')
  .split(/[.+-]/)
  .map(part => Number.parseInt(part, 10) || 0)

const isNewer = (latest, current) => {
  const a = parseVersion(latest)
  const b = parseVersion(current)
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    if ((a[i] || 0) > (b[i] || 0)) return true
    if ((a[i] || 0) < (b[i] || 0)) return false
  }
  return false
}

const fetchWithTimeout = async (url, options = {}) => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: {
        'User-Agent': USER_AGENT,
        ...(options.headers || {})
      }
    })
  } finally {
    clearTimeout(timer)
  }
}

const isPersonalBuild = () => {
  if (process.env.BONGPROJECT_OPENCODE_ONLY === '1') return false
  try { return require('../../package.json').releaseMode !== 'opencode' } catch { return true }
}

const isWholeZip = name => !/blockmap|\.yml$|\.part\d+$/i.test(name || '')

const pickAsset = (assets, personal = isPersonalBuild()) => {
  const list = Array.isArray(assets) ? assets : []
  if (personal) {
    return list.find(asset => /personal.*-mac\.zip$/i.test(asset.name) && isWholeZip(asset.name)) || null
  }
  return list.find(asset => /arm64.*-mac\.zip$/i.test(asset.name) && !/personal/i.test(asset.name) && isWholeZip(asset.name))
    || list.find(asset => /-mac\.zip$/i.test(asset.name) && !/personal/i.test(asset.name) && isWholeZip(asset.name))
    || null
}

const pickParts = (assets, personal = isPersonalBuild()) => (Array.isArray(assets) ? assets : [])
  .filter(asset => (personal ? /personal.*-mac\.zip\.part\d+$/i : /(?<!personal)-mac\.zip\.part\d+$/i).test(asset.name || ''))
  .filter(asset => personal || !/personal/i.test(asset.name || ''))
  .sort((a, b) => String(a.name).localeCompare(String(b.name)))

const LATEST_RELEASE_PAGE_URL = `https://github.com/${REPO_OWNER}/${REPO_NAME}/releases/latest`
const ATOM_RELEASES_URL = `https://github.com/${REPO_OWNER}/${REPO_NAME}/releases.atom`

const assetNameForVersion = (version, personal = isPersonalBuild()) => (
  personal ? `BongProject-${version}-personal-arm64-mac.zip` : `BongProject-${version}-arm64-mac.zip`
)

const tagFromReleaseUrl = url => {
  const m = String(url || '').match(/\/releases\/tag\/([^/?#]+)/)
  return m ? decodeURIComponent(m[1]) : ''
}

const decodeBasicEntities = text => String(text || '')
  .replace(/&amp;/g, '&')
  .replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"')
  .replace(/&#39;|&#x27;/g, "'")
  .replace(/&nbsp;/g, ' ')

// api.github.com 未认证限流（60 次/小时/IP，代理共享出口常被打满）时，改走不受 API 限流约束的网页跳转与 atom feed。
const fetchLatestReleaseViaWeb = async () => {
  let tag = ''
  let releaseUrl = ''
  try {
    const response = await fetchWithTimeout(LATEST_RELEASE_PAGE_URL, { redirect: 'manual' })
    const location = response.headers.get('location') || ''
    const absolute = location.startsWith('/') ? `https://github.com${location}` : location
    tag = tagFromReleaseUrl(absolute)
    releaseUrl = tag ? `https://github.com/${REPO_OWNER}/${REPO_NAME}/releases/tag/${tag}` : ''
  } catch { /* try follow redirect below */ }
  if (!tag) {
    const response = await fetchWithTimeout(LATEST_RELEASE_PAGE_URL)
    tag = tagFromReleaseUrl(response.url)
    releaseUrl = response.url
  }
  if (!tag) throw new Error('无法从 GitHub Releases 页面解析最新版本号')
  const version = tag.replace(/^v/i, '')

  let notes = ''
  let publishedAt = ''
  try {
    const atom = await fetchWithTimeout(ATOM_RELEASES_URL, { headers: { Accept: 'application/atom+xml' } })
    if (atom.ok) {
      const xml = await atom.text()
      for (const entry of xml.split('<entry>').slice(1)) {
        const link = (entry.match(/<link[^>]*href="([^"]+)"/) || [])[1] || ''
        if (tagFromReleaseUrl(link) !== tag) continue
        const rawContent = (entry.match(/<content[^>]*>([\s\S]*?)<\/content>/) || [])[1] || ''
        const html = decodeBasicEntities(rawContent)
        notes = decodeBasicEntities(html.replace(/<[^>]+>/g, '\n').replace(/\n{3,}/g, '\n\n').trim())
        publishedAt = (entry.match(/<updated>([^<]+)<\/updated>/) || [])[1] || ''
        break
      }
    }
  } catch { /* 更新说明可空，不影响版本检测与下载 */ }

  const name = assetNameForVersion(version, isPersonalBuild())
  const downloadUrl = `https://github.com/${REPO_OWNER}/${REPO_NAME}/releases/download/${tag}/${name}`
  return {
    tag_name: tag,
    html_url: releaseUrl || RELEASE_PAGE,
    body: notes,
    published_at: publishedAt,
    assets: [{ id: 0, name, size: 0, url: downloadUrl, browser_download_url: downloadUrl }]
  }
}

const currentAppVersion = () => {
  try { if (typeof app?.getVersion === 'function') return app.getVersion() } catch {}
  return require('../../package.json').version
}

const releasePayload = (release, currentVersion, options = {}) => {
  const personal = options.personal ?? isPersonalBuild()
  const latestVersion = String(release.tag_name || release.name || '').replace(/^v/i, '')
  const asset = pickAsset(release.assets, personal)
  const parts = asset ? [] : pickParts(release.assets, personal)
  const versionNewer = Boolean(latestVersion && isNewer(latestVersion, currentVersion))
  const available = Boolean(versionNewer && (asset || parts.length))
  return {
    available,
    versionNewer,
    channel: personal ? 'personal' : 'release',
    currentVersion,
    latestVersion,
    releaseUrl: release.html_url || RELEASE_PAGE,
    notes: release.body || '',
    publishedAt: release.published_at || '',
    asset: asset
      ? {
          id: asset.id,
          name: asset.name,
          size: asset.size,
          url: asset.url,
          downloadUrl: asset.browser_download_url || asset.url
        }
      : null,
    parts: parts.map(part => ({
      id: part.id,
      name: part.name,
      size: part.size,
      url: part.browser_download_url || part.url
    })),
    packaged: Boolean(app?.isPackaged),
    platform: process.platform
  }
}

const checkForUpdates = async (options = {}) => {
  const force = options === true || Boolean(options?.force)
  if (!force && lastCheck && Date.now() - lastCheck.at < 60 * 1000) return lastCheck.result
  const currentVersion = options.currentVersion || currentAppVersion()
  let apiFailure = ''
  try {
    const response = await fetchWithTimeout(RELEASE_API, {
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28'
      }
    })
    if (response.status === 404) {
      const result = {
        available: false,
        currentVersion,
        latestVersion: '',
        releaseUrl: RELEASE_PAGE,
        notes: '',
        asset: null,
        parts: [],
        packaged: Boolean(app?.isPackaged),
        platform: process.platform,
        reason: 'no-release'
      }
      lastCheck = { at: Date.now(), result }
      return result
    }
    if (response.ok) {
      const release = await response.json()
      const result = releasePayload(release, currentVersion)
      latestRelease = result
      lastCheck = { at: Date.now(), result }
      return result
    }
    apiFailure = `GitHub API 返回 ${response.status}`
  } catch (error) {
    apiFailure = error?.message || 'GitHub API 请求失败'
  }

  try {
    const release = await fetchLatestReleaseViaWeb()
    const result = { ...releasePayload(release, currentVersion), viaWebFallback: true }
    latestRelease = result
    lastCheck = { at: Date.now(), result }
    return result
  } catch (error) {
    const result = {
      available: false,
      currentVersion,
      latestVersion: '',
      releaseUrl: RELEASE_PAGE,
      notes: '',
      asset: null,
      parts: [],
      packaged: Boolean(app?.isPackaged),
      platform: process.platform,
      error: error.message || apiFailure || '检查更新失败'
    }
    lastCheck = { at: Date.now(), result }
    return result
  }
}

const sendProgress = (sender, payload) => {
  try {
    if (sender && !sender.isDestroyed()) sender.send('update:progress', payload)
  } catch {}
}

const bundlePathFor = () => {
  const executable = app.getPath('exe')
  return path.resolve(path.dirname(executable), '../..')
}

const downloadToFile = async (url, target, expectedSize = 0) => {
  const response = await fetch(url, {
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'application/octet-stream'
    }
  })
  if (!response.ok || !response.body) throw new Error(`下载失败 (${response.status})`)
  const stream = Readable.fromWeb(response.body)
  const file = fs.createWriteStream(target)
  stream.pipe(file)
  await finished(file)
  const stat = await fsp.stat(target)
  if (expectedSize && stat.size !== expectedSize) {
    throw new Error(`分段大小不一致 (${stat.size}/${expectedSize})`)
  }
  return stat.size
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const execFileAsync = promisify(execFile)
const shq = value => `'${String(value).replace(/'/g, `'\\''`)}'`

// 在退出旧应用之前完成解压与签名校验：坏包直接报错，绝不把旧应用换成坏包或白重启一次。
async function extractVerifiedApp(zipPath, workDir, execFileImpl = execFileAsync) {
  const extractDir = path.join(workDir, 'extract')
  await fsp.rm(extractDir, { recursive: true, force: true })
  await fsp.mkdir(extractDir, { recursive: true })
  await execFileImpl('/usr/bin/ditto', ['-x', '-k', zipPath, extractDir], { maxBuffer: 8 * 1024 * 1024 })
  let newApp = path.join(extractDir, 'BongProject.app')
  if (!fs.existsSync(path.join(newApp, 'Contents'))) {
    const entries = await fsp.readdir(extractDir)
    const candidates = entries.filter(name => name.endsWith('.app')).map(name => path.join(extractDir, name))
    newApp = candidates.find(item => fs.existsSync(path.join(item, 'Contents'))) || ''
  }
  if (!newApp || !fs.existsSync(path.join(newApp, 'Contents', 'Info.plist'))) {
    throw new Error('安装包里找不到完整的 BongProject.app（请选择 macOS 版 zip 安装包）')
  }
  await Promise.resolve(execFileImpl('/usr/bin/xattr', ['-dr', 'com.apple.quarantine', newApp], { maxBuffer: 1024 * 1024 })).catch(() => {})
  try {
    await execFileImpl('/usr/bin/codesign', ['--verify', '--deep', '--strict', newApp], { maxBuffer: 8 * 1024 * 1024 })
  } catch {
    throw new Error('安装包签名校验失败（文件不完整或已损坏），已取消更新，当前应用未受影响')
  }
  return newApp
}

function buildInstallScript({ appPath, newApp, root, backupPath, pid, openAfter = true }) {
  const openCmd = openAfter ? '/usr/bin/open "$APP"' : 'true'
  return `#!/bin/sh
APP=${shq(appPath)}
NEW=${shq(newApp)}
ROOT=${shq(root)}
BACKUP=${shq(backupPath)}
PID=${shq(pid)}
for i in $(seq 1 30); do
  if ! kill -0 "$PID" 2>/dev/null; then break; fi
  sleep 1
done
rm -rf "$BACKUP"
if [ -d "$APP" ]; then
  if ! mv "$APP" "$BACKUP"; then
    ${openCmd}
    rm -rf "$ROOT"
    exit 1
  fi
fi
if /usr/bin/ditto "$NEW" "$APP"; then
  /usr/bin/xattr -dr com.apple.quarantine "$APP" >/dev/null 2>&1 || true
  if /usr/bin/codesign --verify --deep "$APP" >/dev/null 2>&1; then
    rm -rf "$BACKUP"
    rm -rf "$ROOT"
    ${openCmd}
    exit 0
  fi
fi
rm -rf "$APP"
if [ -d "$BACKUP" ]; then
  mv "$BACKUP" "$APP"
  ${openCmd}
fi
rm -rf "$ROOT"
exit 1
`
}

const downloadParts = async (sender, parts, zipPath) => {
  const total = parts.reduce((sum, part) => sum + Number(part.size || 0), 0)
  const partPaths = []
  let received = 0
  sendProgress(sender, { phase: 'downloading', percent: 0, received: 0, total })
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i]
    const target = `${zipPath}.part${String(i + 1).padStart(2, '0')}`
    let lastError = null
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      try {
        await downloadToFile(part.url, target, Number(part.size || 0))
        lastError = null
        break
      } catch (error) {
        lastError = error
        await fsp.rm(target, { force: true })
        await sleep(600 * attempt)
      }
    }
    if (lastError) throw lastError
    partPaths.push(target)
    received += Number(part.size || 0)
    sendProgress(sender, {
      phase: 'downloading',
      percent: total ? Math.min(99, Math.round((received / total) * 100)) : 0,
      received,
      total,
      part: i + 1,
      parts: parts.length
    })
  }
  const output = fs.createWriteStream(zipPath)
  for (const partPath of partPaths) {
    for await (const chunk of fs.createReadStream(partPath)) {
      if (!output.write(chunk)) await new Promise(resolve => output.once('drain', resolve))
    }
  }
  await new Promise((resolve, reject) => {
    output.end(resolve)
    output.on('error', reject)
  })
  const stat = await fsp.stat(zipPath)
  if (total && stat.size !== total) throw new Error(`合并后的安装包大小不一致 (${stat.size}/${total})`)
  sendProgress(sender, { phase: 'downloading', percent: 100, received: total, total })
  return total
}

const downloadAndInstall = async sender => {
  if (!app.isPackaged) throw new Error('开发模式不安装更新，请在打包版本中测试')
  if (process.platform !== 'darwin') throw new Error('当前更新器仅支持 macOS')
  const release = latestRelease || await checkForUpdates({ force: true })
  if (!release?.available || (!release.asset && !release.parts?.length)) throw new Error('当前没有可安装的新版本')

  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'bongproject-update-'))
  const zipPath = path.join(root, 'BongProject.zip')
  try {
    if (release.parts?.length) {
      await downloadParts(sender, release.parts, zipPath)
    } else {
      sendProgress(sender, { phase: 'downloading', percent: 0, received: 0, total: Number(release.asset.size) || 0 })
      const response = await fetch(release.asset.downloadUrl || release.asset.url, {
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'application/octet-stream'
        }
      })
      if (!response.ok || !response.body) throw new Error(`下载失败 (${response.status})`)
      const total = Number(response.headers.get('content-length')) || Number(release.asset.size) || 0
      let received = 0
      const file = fs.createWriteStream(zipPath)
      const stream = Readable.fromWeb(response.body)
      stream.on('data', chunk => {
        received += chunk.length
        sendProgress(sender, {
          phase: 'downloading',
          percent: total ? Math.min(100, Math.round((received / total) * 100)) : 0,
          received,
          total
        })
      })
      stream.pipe(file)
      await finished(file)
      const expected = Number(release.asset.size) || Number(response.headers.get('content-length')) || 0
      if (expected && (await fsp.stat(zipPath)).size !== expected) throw new Error('下载的安装包大小不一致，请重试')
    }
  } catch (error) {
    sendProgress(sender, { phase: 'error', message: error.message || '下载失败' })
    fs.rm(root, { recursive: true, force: true }, () => {})
    throw error
  }
  return installFromZip(zipPath, { sender, workRoot: root })
}

// 本地 zip 更新（个人完整版和公开版都可用）：不触发在线更新开关，也不受个人版禁用在线更新的限制。
// 在 App 内已越过 Gatekeeper 的前提下完成覆盖、去 quarantine 和签名校验，因此不会再弹“恶意软件”或重新授权。
const installFromZip = async (zipPath, options = {}) => {
  const platform = options.platform || process.platform
  if (platform !== 'darwin') throw new Error('当前更新器仅支持 macOS')
  if (!options.appPath && !app.isPackaged) throw new Error('开发模式不安装更新，请使用打包版本')
  const zip = path.resolve(String(zipPath || ''))
  if (!zip.toLowerCase().endsWith('.zip') || !fs.existsSync(zip)) throw new Error('请选择有效的 macOS zip 安装包')

  const sender = options.sender || null
  let appPath = options.appPath || bundlePathFor()
  if (!options.appPath) {
    try { appPath = fs.realpathSync(appPath) } catch { /* keep */ }
    // 从 zip 直接双击运行会被 macOS 放进 App Translocation 沙盒路径：更新时落回 /Applications，避免权限和更新丢失。
    if (appPath.includes('/AppTranslocation/')) appPath = '/Applications/BongProject.app'
  }
  if (!options.appPath && !fs.existsSync(path.join(appPath, 'Contents'))) throw new Error('找不到当前应用安装位置')

  const workRoot = options.workRoot || await fsp.mkdtemp(path.join(os.tmpdir(), 'bongproject-update-'))
  try {
    sendProgress(sender, { phase: 'extracting', percent: 0 })
    const newApp = await extractVerifiedApp(zip, workRoot, options.execFile || execFileAsync)
    const scriptPath = path.join(workRoot, 'install.sh')
    const script = buildInstallScript({
      appPath,
      newApp,
      root: workRoot,
      backupPath: `${appPath}.old.${process.pid}`,
      pid: options.pid || process.pid,
      openAfter: options.openAfter !== false
    })
    await fsp.writeFile(scriptPath, script, { mode: 0o755 })
    if (options.runScript) {
      await options.runScript(scriptPath)
    } else {
      const spawnImpl = options.spawn || spawn
      const child = spawnImpl('/bin/sh', [scriptPath], { detached: true, stdio: 'ignore' })
      child.unref()
    }
    sendProgress(sender, { phase: 'installing', percent: 100 })
    if (options.quit !== false) setTimeout(() => (options.quitApp || app.quit)(), 1200)
    return { ok: true, path: appPath }
  } catch (error) {
    sendProgress(sender, { phase: 'error', message: error.message || '更新失败' })
    fs.rm(workRoot, { recursive: true, force: true }, () => {})
    throw error
  }
}

module.exports = {
  checkForUpdates,
  downloadAndInstall,
  installFromZip,
  extractVerifiedApp,
  buildInstallScript,
  isNewer,
  isPersonalBuild,
  pickAsset,
  releasePayload,
  assetNameForVersion,
  tagFromReleaseUrl,
  fetchLatestReleaseViaWeb
}
