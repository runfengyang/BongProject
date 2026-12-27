const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { installFromZip, isNewer, pickAsset, releasePayload, assetNameForVersion, tagFromReleaseUrl } = require('../electron/services/update-service')

function makeSignedApp(dir, marker) {
  const appDir = path.join(dir, 'BongProject.app')
  fs.mkdirSync(path.join(appDir, 'Contents', 'MacOS'), { recursive: true })
  fs.mkdirSync(path.join(appDir, 'Contents', 'Resources'), { recursive: true })
  fs.copyFileSync(fs.existsSync('/bin/true') ? '/bin/true' : '/usr/bin/true', path.join(appDir, 'Contents', 'MacOS', 'BongProject'))
  fs.chmodSync(path.join(appDir, 'Contents', 'MacOS', 'BongProject'), 0o755)
  fs.writeFileSync(path.join(appDir, 'Contents', 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>BongProject</string>
<key>CFBundleIdentifier</key><string>com.bongproject.updatetest</string>
<key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>\n`)
  fs.writeFileSync(path.join(appDir, 'Contents', 'Resources', 'marker.txt'), marker)
  execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', '--timestamp=none', appDir])
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', appDir])
  return appDir
}

function hasQuarantine(target) {
  const out = execFileSync('/usr/bin/xattr', ['-lr', target], { encoding: 'utf8' })
  return out.includes('com.apple.quarantine')
}

function checkChannelSelection() {
  assert.equal(assetNameForVersion('1.0.9', false), 'BongProject-1.0.9-arm64-mac.zip')
  assert.equal(assetNameForVersion('1.0.9', true), 'BongProject-1.0.9-personal-arm64-mac.zip')
  assert.equal(tagFromReleaseUrl('https://github.com/runfengyang/BongProject/releases/tag/v1.0.9'), 'v1.0.9')
  assert.equal(tagFromReleaseUrl('https://github.com/runfengyang/BongProject/releases/tag/v1.0.9?foo=1'), 'v1.0.9')
  assert.equal(tagFromReleaseUrl('https://github.com/runfengyang/BongProject/releases'), '')
  assert.equal(isNewer('1.0.10', '1.0.9'), true)
  assert.equal(isNewer('v1.0.9', '1.0.8'), true)
  assert.equal(isNewer('1.0.9', '1.0.9'), false)
  assert.equal(isNewer('1.0.9', '1.0.10'), false)
  const pub = { id: 1, name: 'BongProject-1.0.9-arm64-mac.zip', size: 100, url: 'https://api/pub', browser_download_url: 'https://dl/pub' }
  const per = { id: 2, name: 'BongProject-1.0.9-personal-arm64-mac.zip', size: 120, url: 'https://api/per', browser_download_url: 'https://dl/per' }
  assert.equal(pickAsset([per, pub], false).id, 1, 'public build never picks personal zip')
  assert.equal(pickAsset([pub, per], true).id, 2, 'personal build always picks personal zip')
  assert.equal(pickAsset([pub], true), null, 'personal build never falls back to public zip')
  assert.equal(pickAsset([per], false), null, 'public build never falls back to personal zip')
  const perMissing = releasePayload({ tag_name: 'v1.0.9', html_url: 'https://rel', body: '', assets: [pub] }, '1.0.8', { personal: true })
  assert.equal(perMissing.available, false)
  assert.equal(perMissing.versionNewer, true)
  assert.equal(perMissing.channel, 'personal')
  const pubHit = releasePayload({ tag_name: 'v1.0.9', html_url: 'https://rel', body: '', assets: [per, pub] }, '1.0.8', { personal: false })
  assert.equal(pubHit.available, true)
  assert.equal(pubHit.asset.downloadUrl, 'https://dl/pub')
  const upToDate = releasePayload({ tag_name: 'v1.0.9', html_url: 'https://rel', assets: [pub] }, '1.0.9', { personal: false })
  assert.equal(upToDate.available, false)
  assert.equal(upToDate.versionNewer, false)
}

async function main() {
  checkChannelSelection()
  if (process.platform !== 'darwin') {
    console.log('update check skipped (macOS only)')
    return
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-update-check-'))
  try {
    const srcDir = path.join(tmp, 'src')
    fs.mkdirSync(srcDir)
    const newBundle = makeSignedApp(srcDir, 'NEW VERSION')
    execFileSync('/usr/bin/xattr', ['-w', 'com.apple.quarantine', '0081;00000000;Safari;', path.join(newBundle, 'Contents', 'Resources', 'marker.txt')])
    const zipPath = path.join(tmp, 'pkg.zip')
    execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', newBundle, zipPath])

    const installedParent = path.join(tmp, 'installed with space')
    fs.mkdirSync(installedParent)
    const installedApp = makeSignedApp(installedParent, 'OLD VERSION')

    const progress = []
    const fakeSender = { isDestroyed: () => false, send: (channel, payload) => { if (channel === 'update:progress') progress.push(payload) } }
    await installFromZip(zipPath, {
      appPath: installedApp,
      platform: 'darwin',
      quit: false,
      openAfter: false,
      pid: 999999,
      sender: fakeSender,
      runScript: scriptPath => execFileSync('/bin/sh', [scriptPath])
    })

    assert.equal(fs.readFileSync(path.join(installedApp, 'Contents', 'Resources', 'marker.txt'), 'utf8'), 'NEW VERSION', 'new app installed at same path')
    assert.equal(hasQuarantine(installedApp), false, 'quarantine removed recursively from updated app')
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', installedApp])
    assert.ok(progress.some(p => p.phase === 'extracting') && progress.some(p => p.phase === 'installing'), 'progress phases reported')
    assert.ok(!fs.readdirSync(installedParent).some(name => name.includes('.old.')), 'backup bundle cleaned up')
    assert.equal(fs.existsSync(`${installedApp}.old.${process.pid}`), false)

    // 损坏签名的新包：必须在退出/替换前被拒绝，已安装的旧版本保持完好。
    const corruptExtract = path.join(tmp, 'corrupt-src')
    fs.mkdirSync(corruptExtract)
    execFileSync('/usr/bin/ditto', ['-x', '-k', zipPath, corruptExtract])
    fs.writeFileSync(path.join(corruptExtract, 'BongProject.app', 'Contents', 'Resources', 'marker.txt'), 'TAMPERED')
    const badZip = path.join(tmp, 'bad.zip')
    execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', path.join(corruptExtract, 'BongProject.app'), badZip])

    await assert.rejects(
      installFromZip(badZip, { appPath: installedApp, platform: 'darwin', quit: false, openAfter: false }),
      /签名校验失败/
    )
    assert.equal(fs.readFileSync(path.join(installedApp, 'Contents', 'Resources', 'marker.txt'), 'utf8'), 'NEW VERSION', 'working install untouched on bad zip')
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', installedApp])

    // 非 zip / 无 app 结构的 zip 也给出清晰错误
    const junkZip = path.join(tmp, 'junk.zip')
    fs.writeFileSync(junkZip, 'not a zip')
    await assert.rejects(
      installFromZip(junkZip, { appPath: installedApp, platform: 'darwin', quit: false, openAfter: false }),
      /Could not extract|ditto|签名校验失败|ENOENT|exited|退出|Command failed/i
    )

    console.log('update channel selection and local zip install check passed')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

main().catch(error => {
  console.error(error?.stack || error)
  process.exitCode = 1
})
