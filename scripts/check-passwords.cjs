const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Module = require('node:module')

const PREFIX = 'SAFEENC:'
const fakeSafeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: value => Buffer.from(PREFIX + Buffer.from(String(value), 'utf8').toString('base64'), 'utf8'),
  decryptString: buffer => {
    const raw = buffer.toString('utf8')
    if (!raw.startsWith(PREFIX)) throw new Error('invalid ciphertext')
    return Buffer.from(raw.slice(PREFIX.length), 'base64').toString('utf8')
  }
}
let touchCalls = 0
let touchReject = false
const fakeSystemPreferences = {
  canPromptTouchID: () => true,
  promptTouchID: async () => {
    touchCalls += 1
    if (touchReject) throw new Error('user cancelled')
  }
}

const originalLoad = Module._load
Module._load = function patchedLoad(request, parent, isMain) {
  if (request === 'electron') return { safeStorage: fakeSafeStorage, systemPreferences: fakeSystemPreferences, app: {} }
  return originalLoad.call(this, request, parent, isMain)
}
const { PasswordService, normalizeOrigin, isSavableUrl } = require('../electron/services/password-service')
const { siteKeyFor, matchEntriesForUrl } = require('../electron/shared/password-rules.cjs')
Module._load = originalLoad

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-passwords-check-'))

async function run() {
  try {
    assert.equal(normalizeOrigin('Example.COM:443/login?x=1'), 'https://example.com')
    assert.equal(normalizeOrigin('foo.org/login'), 'https://foo.org')
    assert.equal(normalizeOrigin('ftp://foo.org'), '')
    assert.equal(isSavableUrl('https://example.com'), true)
    assert.equal(isSavableUrl('http://localhost:3456'), true)
    assert.equal(isSavableUrl('http://example.com'), false)
    assert.equal(siteKeyFor('https://login.example.com/a'), 'example.com')
    assert.equal(siteKeyFor('https://sub.example.com.cn/a'), 'example.com.cn')

    const svc = new PasswordService({ userData: tmp })
    assert.equal(svc.candidateKind({ origin: 'https://example.com', username: 'alice', password: 'P1!' }), 'new')
    assert.equal(svc.save('https://example.com', 'alice', 'P1!'), true)

    const rawOnDisk = fs.readFileSync(path.join(tmp, 'passwords.json'), 'utf8')
    assert.ok(!rawOnDisk.includes('P1!'), 'plaintext password must never be written to disk')
    assert.equal(fs.statSync(path.join(tmp, 'passwords.json')).mode & 0o777, 0o600, 'passwords.json uses 0600 permissions')
    assert.equal(svc.candidateKind({ origin: 'https://example.com', username: 'alice', password: 'P1!' }), 'skip', 'identical saved password skipped')
    assert.equal(svc.candidateKind({ origin: 'https://example.com', username: 'alice', password: 'P2!' }), 'update', 'changed password yields update prompt')
    svc.dismissCandidate({ origin: 'https://example.com', username: 'alice', password: 'P3!' })
    assert.equal(svc.candidateKind({ origin: 'https://example.com', username: 'alice', password: 'P3!' }), 'skip', 'session dismiss suppresses same candidate')

    svc.save('https://login.example.com', 'bob', 'B0b!123')
    svc.save('https://unrelated.org', 'mallory', 'Mallory!1')
    svc.save('https://accounts.example.com.cn', 'cnuser', 'Cn!23456')

    const accounts = svc.accountsForUrl('https://example.com/auth')
    assert.equal(accounts.origin, 'https://example.com')
    assert.equal(accounts.items[0].username, 'alice')
    assert.equal(accounts.items[0].exact, true)
    const wwwAccounts = svc.accountsForUrl('https://www.example.com/auth')
    assert.ok(wwwAccounts.items.filter(i => i.username === 'alice' || i.username === 'bob').every(i => i.exact === false), 'cross-subdomain entries all marked non-exact')
    assert.ok(!wwwAccounts.items.some(i => i.username === 'mallory'), 'unrelated domain excluded on www lookup')
    assert.ok(accounts.items.some(i => i.username === 'bob' && i.exact === false), 'subdomain account listed as related non-exact')
    assert.ok(!accounts.items.some(i => i.username === 'mallory'), 'unrelated domain never offered')
    assert.ok(!accounts.items.some(i => i.username === 'cnuser'), 'com.cn public suffix boundary respected')
    assert.ok(accounts.items.every(i => !('password' in i)), 'accounts metadata never exposes password field')
    assert.ok(svc.listAll().items.every(i => !('password' in i)), 'listAll never exposes password field')

    const aliceId = accounts.items.find(i => i.username === 'alice').id
    const cred1 = await svc.credentialById(aliceId)
    assert.equal(cred1.password, 'P1!')
    assert.equal(cred1.username, 'alice')
    assert.equal(touchCalls, 1, 'Touch ID prompted once on first unlock')
    await svc.credentialById(aliceId)
    assert.equal(touchCalls, 1, 'second fill within 5-min TTL skips Touch ID')
    svc.lock()
    touchReject = true
    const denied = await svc.credentialById(aliceId)
    assert.equal(denied, null, 'cancelled Touch ID never returns password')
    touchReject = false

    svc.setNeverSave('https://example.com/some/path', true)
    const reloaded = new PasswordService({ userData: tmp })
    assert.equal(reloaded.accountsForUrl('https://example.com/login').neverSave, true)
    assert.equal(reloaded.candidateKind({ origin: 'https://example.com', username: 'newuser', password: 'NewP!123' }), 'skip', 'neverSave survives restart and blocks save prompts')
    reloaded.setNeverSave('https://example.com', false)
    assert.equal(reloaded.candidateKind({ origin: 'https://example.com', username: 'newuser', password: 'NewP!123' }), 'new', 'clearing neverSave restores prompts')

    const added = reloaded.addManual({ origin: 'manual.example.org/login', username: 'm@example.org', password: 'Manual!9' })
    assert.equal(added.ok, true, added.error)
    assert.equal(added.item.origin, 'https://manual.example.org')
    assert.equal(reloaded.listAll().items.some(i => i.id === added.item.id), true)
    assert.equal(reloaded.remove(added.item.id), true)
    assert.equal(reloaded.listAll().items.some(i => i.id === added.item.id), false)

    const matchEmpty = matchEntriesForUrl([], 'not a url')
    assert.deepEqual(matchEmpty.items, [])

    console.log('password check passed')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

run().catch(error => { console.error(error); process.exit(1) })
