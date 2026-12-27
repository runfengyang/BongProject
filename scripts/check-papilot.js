const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { PapilotService, resolveProjectRoot, parseServerUrl, relativeToRoot } = require('../electron/services/papilot-service')

const root = path.resolve(__dirname, '..')

function assertHelpers() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-papilot-helpers-'))
  try {
    const dir = path.join(tmp, 'paper')
    fs.mkdirSync(path.join(dir, 'sections'), { recursive: true })
    const file = path.join(dir, 'sections', 'intro.tex')
    fs.writeFileSync(file, '\\documentclass{article}')
    const resolved = resolveProjectRoot({ file })
    assert.equal(resolved.root, fs.realpathSync(path.dirname(file)))
    assert.equal(resolved.relative, 'intro.tex')
    const fallback = resolveProjectRoot({ file: path.join(tmp, 'missing.tex'), sourceRoot: tmp })
    assert.equal(fallback.root, fs.realpathSync(tmp))
    assert.equal(fallback.relative, 'missing.tex')
    const onlyRoot = resolveProjectRoot({ sourceRoot: tmp })
    assert.equal(onlyRoot.root, fs.realpathSync(tmp))
    // 显式 sourceRoot（子文件夹）优先于外层 Git 根，避免子文件夹评论目录被外层目录顶替。
    const repoDir = path.join(tmp, 'repo')
    const subDir = path.join(repoDir, 'sub')
    fs.mkdirSync(subDir, { recursive: true })
    execFileSync('git', ['init', '-q', repoDir])
    const subFile = path.join(subDir, 'chap.tex')
    fs.writeFileSync(subFile, 'x')
    assert.equal(resolveProjectRoot({ file: subFile }).root, fs.realpathSync(repoDir), 'no sourceRoot still falls back to git root')
    const subResolved = resolveProjectRoot({ file: subFile, sourceRoot: subDir })
    assert.equal(subResolved.root, fs.realpathSync(subDir), 'explicit sourceRoot subfolder wins over git root')
    assert.equal(subResolved.relative, 'chap.tex')
    // 外层 Git 仓库内的 Overleaf 子目录：含 \documentclass 的主文档与子文件都落在自己的小目录，不跳外层仓库。
    const ovDir = path.join(repoDir, 'overleaf', 'projects', 'ov-665c')
    fs.mkdirSync(path.join(ovDir, 'sections'), { recursive: true })
    const ovMain = path.join(ovDir, 'main_v6.tex')
    fs.writeFileSync(ovMain, '\\documentclass[12pt]{article}\n\\begin{document}\nHi\n\\end{document}\n')
    const ovSub = path.join(ovDir, 'sections', 'chap.tex')
    fs.writeFileSync(ovSub, 'sub text without documentclass')
    assert.equal(resolveProjectRoot({ file: ovMain }).root, fs.realpathSync(ovDir), 'root doc inside outer git repo uses its own folder')
    assert.equal(resolveProjectRoot({ file: ovMain }).relative, 'main_v6.tex')
    assert.equal(resolveProjectRoot({ file: ovSub }).root, fs.realpathSync(ovDir), 'subfile finds nearest ancestor folder with root doc before outer git')
    const relResolved = resolveProjectRoot({ file: 'main_v6.tex', sourceRoot: ovDir })
    assert.equal(relResolved.root, fs.realpathSync(ovDir))
    assert.equal(relResolved.file, fs.realpathSync(ovMain))
    assert.equal(relativeToRoot(dir, path.join(tmp, 'else')), '')
    assert.equal(parseServerUrl('Papilot is running at http://127.0.0.1:58717'), 'http://127.0.0.1:58717/')
    assert.equal(parseServerUrl('nothing'), '')
    console.log('papilot helpers passed')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

function makePaper(dir) {
  fs.writeFileSync(path.join(dir, 'main.tex'), '\\documentclass{article}\n\\begin{document}\nHello Papilot.\n\\end{document}\n')
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { stdio: 'pipe', encoding: 'utf8' })
  execFileSync('git', ['init', '-q', dir], { stdio: 'pipe' })
  git('add', '-A')
  git('-c', 'user.name=Check', '-c', 'user.email=check@localhost', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'init')
}

async function assertService() {
  const runtime = path.join(root, 'vendor', 'papilot')
  if (!fs.existsSync(path.join(runtime, 'dist', 'index.html'))) {
    console.log('Papilot 运行时未安装，跳过服务检查（运行 npm run fetch:papilot 后可执行）')
    return
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-papilot-check-'))
  const paper = path.join(tmp, 'paper')
  const dataDir = path.join(tmp, 'data')
  fs.mkdirSync(paper)
  makePaper(paper)
  const service = new PapilotService({ dataDir, appRoot: root })
  try {
    const opened = await service.openProject({ projectId: 1, file: path.join(paper, 'main.tex') })
    assert.equal(opened.root, fs.realpathSync(paper))
    assert.equal(opened.relative, 'main.tex')
    assert.ok(opened.papilotId, 'papilotId')
    assert.ok(opened.files.some(item => (item.path || item) === 'main.tex'), 'file list contains main.tex')
    const first = await service.compile(opened.papilotId)
    assert.equal(first.build?.status, 'ready', `build failed: ${JSON.stringify(first.build).slice(0, 400)}`)
    assert.ok(first.build.key, 'build.key')
    const pdf = await service.pdf(opened.papilotId, first.build.key)
    assert.ok(pdf instanceof Uint8Array && pdf.length > 100, 'pdf bytes')
    assert.equal(Buffer.from(pdf.subarray(0, 4)).toString('latin1'), '%PDF', 'pdf header')
    const source = await service.readSource(opened.papilotId, 'main.tex')
    assert.ok(source.text.includes('\\documentclass'), 'source text')
    assert.match(source.revision, /^[0-9a-f]{64}$/)
    const edited = source.text.replace('Hello Papilot.', 'Hello again.')
    const saved = await service.saveSource(opened.papilotId, { id: 'check-edit-1', file: 'main.tex', revision: source.revision, text: edited })
    assert.notEqual(saved.source.revision, source.revision, 'revision changes after save')
    assert.ok(saved.source.text.includes('Hello again.'), 'saved text')
    const second = await service.compile(opened.papilotId)
    assert.equal(second.build?.status, 'ready', 'second compile ready')
    // 新增 Overleaf 双向审阅与 tracked-changes 路由已注册（未关联项目返回业务错误 not linked，而不是 404）。
    for (const call of [
      () => service.overleafReviewPull(opened.papilotId),
      () => service.overleafReviewSync(opened.papilotId),
      () => service.overleafTrackedChanges(opened.papilotId),
      () => service.overleafChangeAction(opened.papilotId, { docId: 'doc1', changeId: 'c1', action: 'accept' })
    ]) {
      await assert.rejects(call, error => /not linked/i.test(String(error?.message || error)))
    }
    console.log(`papilot service check passed (project ${opened.papilotId}, ${pdf.length} bytes pdf)`)
  } finally {
    service.dispose()
    await new Promise(resolve => setTimeout(resolve, 800))
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}


async function assertReviewSync() {
  const assert = require('node:assert/strict')
  const os = require('node:os')
  const { pushReview, pullReview, ulidFromSeed } = require('../vendor/papilot/src/server/overleaf/review.ts')
  const ULID_RE = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/
  assert.ok(ULID_RE.test(ulidFromSeed('seed-a')))
  assert.equal(ulidFromSeed('seed-a'), ulidFromSeed('seed-a'))

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-review-unit-'))
  try {
    const text = 'Hello world. Second sentence.\n'
    fs.writeFileSync(path.join(dir, 'main.tex'), text)
    const revDir = path.join(dir, '.texcraft/review')
    fs.mkdirSync(revDir, { recursive: true })
    const id1 = ulidFromSeed('t1'), id2 = ulidFromSeed('s1')
    fs.writeFileSync(path.join(revDir, id1 + '.json'), JSON.stringify({
      version: 1, kind: 'thread', id: id1,
      anchor: { path: 'main.tex', start: 6, end: 11, quote: { exact: 'world', prefix: 'Hello ', suffix: '. Se', line: 1 } },
      state: { state: 'open' },
      messages: [{ id: ulidFromSeed('m1'), author: { name: 'Jerry', key: '' }, time: new Date().toISOString(), text: '本地评论' }]
    }, null, 2) + '\n')
    fs.writeFileSync(path.join(revDir, id2 + '.json'), JSON.stringify({
      version: 1, kind: 'suggestion', id: id2,
      anchor: { path: 'main.tex', start: 13, end: 19, quote: { exact: 'Second', prefix: 'ld. ', suffix: ' sent', line: 1 } },
      state: { state: 'open' },
      suggestion: { author: { name: 'Agent', key: '' }, time: new Date().toISOString(), replacement: 'First' },
      messages: []
    }, null, 2) + '\n')

    const remoteThreads = {}
    const http = {
      json: async (url, opts = {}) => {
        if (url.endsWith('/threads')) return remoteThreads
        let m = url.match(/\/thread\/([0-9a-f]+)\/messages$/)
        if (m) {
          const tid = m[1]
          remoteThreads[tid] = remoteThreads[tid] || { messages: [] }
          remoteThreads[tid].messages.push({ id: 'om' + remoteThreads[tid].messages.length, content: opts.body.json.content, timestamp: Date.now(), user: { first_name: 'jerry-yang' } })
          return {}
        }
        m = url.match(/\/thread\/([0-9a-f]+)\/(resolve|reopen)$/)
        if (m) { remoteThreads[m[1]].resolved = m[2] === 'resolve'; return {} }
        return {}
      },
      request: async () => ({})
    }
    const rangesByDoc = []
    const hooks = {
      addComment: async (file, threadId, pos, length, quote) => { rangesByDoc.push({ id: threadId, p: pos, c: text.slice(pos, pos + quote.length), length: quote.length }) },
      docIdOf: () => 'doc1',
      suggestEdit: async (file, st, en, q, r) => { assert.equal(q, 'Second'); assert.equal(r, 'First'); return { ok: true } }
    }
    const rep = await pushReview(dir, 'ol1', http, hooks)
    assert.equal(rep.failedCount, 0)
    assert.equal(rep.pushedCount, 2)
    assert.equal(rep.updated.length, 1)
    assert.equal(JSON.parse(fs.readFileSync(path.join(revDir, id1 + '.json'), 'utf8')).overleaf, undefined)
    const tid1 = Object.keys(remoteThreads)[0]
    assert.equal(remoteThreads[tid1].messages.length, 1)

    remoteThreads[tid1].messages.push({ id: 'om_remote_1', content: '协作者回复', timestamp: Date.now() + 10, user: { first_name: 'may' } })
    const tidRemote = '694cf365b9c1a07f77000001'
    remoteThreads[tidRemote] = { messages: [{ id: 'om_r1', content: '远端新评论', timestamp: Date.now(), user: { first_name: 'may' } }] }
    const docs = [{ path: 'main.tex', docId: 'doc1', text, commentRanges: [...rangesByDoc, { id: tidRemote, p: 25, c: 'sentence', length: 8 }] }]
    const pull1 = await pullReview(dir, 'ol1', http, docs)
    assert.equal(pull1.upserts.length, 2)
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(revDir, id1 + '.json'), 'utf8')).messages.map(m => m.text), ['本地评论', '协作者回复'])
    assert.equal((await pullReview(dir, 'ol1', http, docs)).upserts.length, 0, 'second pull is idempotent')
    assert.equal((await pushReview(dir, 'ol1', http, hooks)).pushedCount, 0, 'no echo push after pull')

    // 本地回复拉来的 Overleaf 评论：只发该回复到原 Overleaf 线程，不新建重复线程。
    const pureName = pull1.upserts.map(u => u.name).find(n => n !== id1 + '.json')
    const purePath = path.join(revDir, pureName)
    const pureObj = JSON.parse(fs.readFileSync(purePath, 'utf8'))
    pureObj.messages.push({ id: ulidFromSeed('local-reply'), author: { name: 'Jerry', key: '' }, time: new Date().toISOString(), text: '本地回复远端评论' })
    fs.writeFileSync(purePath, JSON.stringify(pureObj, null, 2) + '\n')
    const threadCountBefore = Object.keys(remoteThreads).length
    const rep3 = await pushReview(dir, 'ol1', http, hooks)
    assert.equal(rep3.pushedCount, 1)
    assert.equal(Object.keys(remoteThreads).length, threadCountBefore)
    await pullReview(dir, 'ol1', http, docs)
    assert.equal(JSON.parse(fs.readFileSync(purePath, 'utf8')).messages.filter(m => m.text === '本地回复远端评论').length, 1)
    assert.equal((await pullReview(dir, 'ol1', http, docs)).upserts.length, 0)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

;(async () => {
  assertHelpers()
  await assertReviewSync()
  await assertService()
})().catch(error => {
  console.error(error?.stack || error)
  process.exitCode = 1
})
