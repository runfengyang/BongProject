const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { TexcraftService, walkProject, detectTexEngine, runLatexmkBuild } = require('../electron/services/texcraft-service')

const b64 = text => Buffer.from(text, 'utf8').toString('base64')

function makeEntry(root) {
  const events = []
  const entry = {
    current: { root, bongProjectId: 1, main: 'main.tex', relative: 'main.tex', knownFiles: ['main.tex'] },
    seed: { name: 'paper', root, main: 'main.tex', files: [{ path: 'main.tex', b64: b64('OLD\n') }], review: [] },
    aiJob: null,
    contents: {
      isDestroyed: () => false,
      executeJavaScript: async code => { events.push(['js', String(code)]); return null },
      send: channel => { events.push(['send', channel]) }
    }
  }
  return { entry, events }
}

async function main() {
  // Guard packaging mapping: TeXCraft & Papilot runtimes must ship as extraResources (they live outside asar).
  const pkgForBuild = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'package.json'), 'utf8'))
  const mappings = pkgForBuild.build?.extraResources || []
  assert.ok(mappings.some(m => m.from === 'vendor/texcraft-web' && m.to === 'texcraft-web'), 'extraResources must map vendor/texcraft-web -> texcraft-web')
  assert.ok(mappings.some(m => m.from === 'vendor/papilot' && m.to === 'papilot'), 'extraResources must map vendor/papilot -> papilot')
  assert.ok(mappings.some(m => m.from === 'vendor/papilot/node_modules' && m.to === 'papilot/node_modules'), 'extraResources must map papilot/node_modules explicitly')
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-texcraft-check-'))
  try {
    const root = path.join(tmp, 'paper')
    fs.mkdirSync(root)
    fs.writeFileSync(path.join(root, 'main.tex'), 'NEW FROM AI\n')
    const service = new TexcraftService({ dataDir: path.join(tmp, 'data'), appRoot: path.resolve(__dirname, '..') })

    // 1. 默认 syncFromDiskFor 是「增量原地合并」：发 texcraft:external 让会话 file.edit 合并，绝不发 texcraft:sync 整页重载。
    const { entry, events } = makeEntry(root)
    entry.loaded = true
    entry.contents.isLoading = () => false
    entry.contents.send = (ch, payload) => { events.push(['send', ch, payload]) }
    await service.syncFromDiskFor(entry, { skip: ['main.tex'] })
    assert.equal(events.filter(item => item[1] === 'texcraft:sync').length, 0, 'default syncFromDiskFor never reloads the page')
    const extPush = events.find(item => item[1] === 'texcraft:external')
    assert.ok(extPush, 'disk change is pushed to page for in-place merge')
    assert.equal(Buffer.from(extPush[2].changed[0].b64, 'base64').toString('utf8'), 'NEW FROM AI\n')
    const seeded = Buffer.from(entry.seed.files.find(file => file.path === 'main.tex').b64, 'base64').toString('utf8')
    assert.equal(seeded, 'NEW FROM AI\n', 'project snapshot is updated to the merged disk content')
    // 显式 reload:true 的逃生通道仍然可用（先刷盘再刷新快照最后重载）。
    await service.syncFromDiskFor(entry, { reload: true, skip: ['main.tex'] })
    assert.ok(events.some(item => item[1] === 'texcraft:sync'), 'explicit reload:true still requests reload when asked')

    // 2. writeFiles：skip 里的文件（AI 修改 / 版本恢复刚写过的）不能被编辑器的旧快照盖回去。
    const skipped = await service.writeFiles(entry, { names: ['main.tex'], contents: [b64('OLD\n')], skip: ['main.tex'] })
    assert.equal(skipped.written, 0)
    assert.equal(fs.readFileSync(path.join(root, 'main.tex'), 'utf8'), 'NEW FROM AI\n')

    // 3. AI 修改进行中：AI 已经改过磁盘的文件，自动保存的旧文本不能覆盖；其他文件照常写。
    fs.writeFileSync(path.join(root, 'other.tex'), 'other old\n')
    entry.aiJob = { root, before: new Map([['main.tex', 'OLD\n']]) }
    const guarded = await service.writeFiles(entry, { names: ['main.tex', 'other.tex'], contents: [b64('OLD\n'), b64('other user edit\n')] })
    assert.equal(guarded.written, 1)
    assert.equal(fs.readFileSync(path.join(root, 'main.tex'), 'utf8'), 'NEW FROM AI\n', 'AI change survives an autosave')
    assert.equal(fs.readFileSync(path.join(root, 'other.tex'), 'utf8'), 'other user edit\n', 'unrelated user edit still saves')
    entry.aiJob = null

    // 4. 没有 AI 任务时，普通快照照常写盘。
    const normal = await service.writeFiles(entry, { names: ['other.tex'], contents: [b64('other second edit\n')] })
    assert.equal(normal.written, 1)
    assert.equal(fs.readFileSync(path.join(root, 'other.tex'), 'utf8'), 'other second edit\n')

    // 5. 内嵌 AI 修改走「只读会话 → 流式 assistant 文本 → TeXCraft 直接替换选区」：
    //    prompt 带完整选区与上下文、禁止代码围栏和写文件；权限 PATCH 为只读；流式 text 实时推送；
    //    异常 interrupted 转为 error（供编辑器还原原文），completed 发 done 且带最终替换文本。
    fs.mkdirSync(path.join(root, 'sections'), { recursive: true })
    fs.writeFileSync(path.join(root, 'sections', 'intro.tex'), 'old intro\n')
    fs.writeFileSync(path.join(root, 'main.tex'), 'main body\n')
    const patches = []
    const permModes = []
    const submitted = []
    const kernel = {
      sessionCache: new Map(),
      getSession: async () => null,
      createSession: async () => ({ id: 'ses_check' }),
      request: async (method, route, options) => { patches.push({ method, route, body: options?.body }); return {} },
      setPermissionMode: (id, mode) => { permModes.push([id, mode]) },
      subscribe: async () => true,
      submitPrompt: async (_id, input) => { submitted.push(input); return { prompt_id: input.promptId } },
      abortPrompt: async () => {},
      deleteSession: async () => ({ ok: true })
    }
    const aiService = new TexcraftService({ dataDir: path.join(tmp, 'data-ai'), appRoot: path.resolve(__dirname, '..'), getKernel: () => kernel })
    const aiEntry = makeEntry(root).entry
    aiEntry.current = { root, bongProjectId: 1, main: 'main.tex', relative: 'ml-with-equity-option-returns_idea.tex' }
    const aiPayloads = []
    aiEntry.contents = {
      isDestroyed: () => false,
      executeJavaScript: async () => null,
      send: (channel, payload) => { if (channel === 'texcraft:ai') aiPayloads.push(payload) }
    }
    const longSelection = `old intro ${'abc '.repeat(300)}`
    const started = await aiService.aiEdit(aiEntry, { id: 'job-1', path: 'sections/intro.tex', text: longSelection, beforeContext: 'BEFORE ', afterContext: ' AFTER', instruction: 'rewrite' })
    assert.equal(started.ok, true)
    assert.equal(aiEntry.aiJob.openPath, 'sections/intro.tex', 'AI target comes from the TeXCraft file the user is editing')
    const promptText = String(submitted[0]?.content?.[0]?.text || '')
    assert.ok(promptText.includes(longSelection), 'full selection (>400 chars) is included in prompt without truncation')
    assert.ok(promptText.includes('不要 Markdown 代码围栏') && promptText.includes('不要调用写文件'), 'prompt demands raw LaTeX only, no file tools')
    assert.ok(promptText.includes('BEFORE ') && promptText.includes(' AFTER'), 'surrounding context included for seamless splicing')
    assert.ok(patches.some(p => p.method === 'PATCH' && p.route === '/api/session/ses_check' && p.body?.permissions?.some(r => r.action === '*' && r.effect === 'deny')), 'AI session permissions are restricted to read-only')

    aiService.handleKernelEvent('ses_check', { type: 'item.delta', item_type: 'assistant_message', item_id: 'm1', delta: 'New ' })
    aiService.handleKernelEvent('ses_check', { type: 'item.delta', item_type: 'assistant_message', item_id: 'm1', delta: 'LaTeX' })
    assert.equal(aiPayloads.at(-1).text, 'New LaTeX', 'streamed deltas accumulate and are pushed live')
    assert.equal(aiPayloads.at(-1).status, 'running')
    aiService.handleKernelEvent('ses_check', { type: 'item.delta', item_type: 'assistant_message', item_id: 'm2', delta: 'Final LaTeX' })
    assert.equal(aiEntry.aiJob.text, 'Final LaTeX', 'a newer assistant text block replaces earlier chatter')
    aiService.handleKernelEvent('ses_check', { type: 'item.ended', item_id: 'm2', item: { type: 'assistant_message', text: 'Final LaTeX!' } })
    assert.equal(aiEntry.aiJob.text, 'Final LaTeX!', 'item.ended syncs exact text for the active item')

    aiService.handleKernelEvent('ses_check', { type: 'turn.ended', turn: { outcome: 'interrupted' } })
    assert.equal(aiEntry.aiJob, null, 'interrupted turn clears active job')
    assert.equal(aiPayloads.at(-1).status, 'error', 'unexpected interruption emits error so editor restores original text')
    assert.ok(String(aiPayloads.at(-1).error || '').length > 0)

    const started2 = await aiService.aiEdit(aiEntry, { id: 'job-2', path: 'sections/intro.tex', text: 'abc', instruction: 'expand' })
    assert.equal(started2.ok, true)
    aiService.handleKernelEvent('ses_check', { type: 'item.delta', item_type: 'assistant_message', item_id: 'm9', delta: 'Expanded text' })
    aiService.handleKernelEvent('ses_check', { type: 'turn.ended', turn: { outcome: 'completed' } })
    assert.equal(aiEntry.aiJob, null)
    assert.equal(aiPayloads.at(-1).status, 'done')
    assert.equal(aiPayloads.at(-1).text, 'Expanded text', 'done payload carries final replacement text')
    await aiService.aiAbort(aiEntry)

    // 6. AI 工作记录小行：真实内核事件 → 当前步骤文案 + 已完成步骤历史（供 TeXCraft 小行显示）。
    const { LatexAiProgress } = require('../electron/services/latex-ai-progress')
    const prog = new LatexAiProgress(root)
    assert.equal(prog.snapshot().activity, '已提交，正在连接模型…')
    assert.equal(prog.snapshot().icon, 'spin')

    prog.onFrame({ type: 'item.started', item_id: 'r1', item: { type: 'reasoning', text: '' } }, 1000)
    assert.match(prog.snapshot().activity, /^思考中/)
    prog.onFrame({ type: 'item.delta', item_type: 'reasoning', item_id: 'r1', delta: '先看期权选择的定义和引用位置。\n然后再考虑怎么精简。' }, 1100)
    assert.equal(prog.snapshot().activity, '思考中 · 先看期权选择的定义和引用位置')

    // 工具开始（input 先到一半）→ 参数完整 → 工具完成进历史打勾，当前回到思考。
    prog.onFrame({ type: 'item.started', item_id: 't1', item: { type: 'tool_call', name: 'Read', input: '' } }, 1200)
    prog.onFrame({ type: 'item.updated', item_id: 't1', set: { input: JSON.stringify({ file_path: path.join(root, 'sections/intro.tex') }) } }, 1250)
    assert.equal(prog.snapshot().activity, '读取 sections/intro.tex', 'relative path inside root')
    assert.equal(prog.snapshot().icon, 'doc')
    prog.onFrame({ type: 'item.started', item_id: 't1', item: { type: 'tool_call', name: 'Read', input: JSON.stringify({ file_path: path.join(root, 'sections/intro.tex') }) } }, 1255)
    assert.equal(prog.snapshot().steps.length, 0, 'duplicate tool start does not finish step early')
    prog.onFrame({ type: 'item.ended', item_id: 't1', item: { type: 'tool_call', name: 'Read', outcome: 'completed' } }, 1700)
    let snap = prog.snapshot()
    assert.equal(snap.steps.length, 1, 'finished tool goes into history')
    assert.equal(snap.steps[0].text, '读取 sections/intro.tex')
    assert.equal(snap.steps[0].icon, 'doc', 'history step carries its tool icon')
    assert.equal(snap.steps[0].secs, '0.5s')
    assert.equal(snap.steps[0].failed, false)
    assert.match(snap.activity, /^思考中/, 'after tool finishes, back to thinking')

    // Edit / Bash / 失败工具 / 长文本截断
    prog.onFrame({ type: 'item.started', item_id: 't2', item: { type: 'tool_call', name: 'Edit', input: JSON.stringify({ file_path: 'main.tex' }) } }, 2000)
    assert.equal(prog.snapshot().activity, '正在修改 main.tex')
    prog.onFrame({ type: 'item.ended', item_id: 't2', item: { type: 'tool_call', name: 'Edit', outcome: 'completed' } }, 2600)
    assert.equal(prog.snapshot().steps.at(-1).icon, 'edit')
    prog.onFrame({ type: 'item.started', item_id: 't3', item: { type: 'tool_call', name: 'Bash', input: JSON.stringify({ command: 'latexmk -xelatex -interaction=nonstopmode primary_results.tex' }) } }, 2700)
    assert.ok(prog.snapshot().activity.startsWith('运行 '), 'bash step starts with 运行')
    prog.onFrame({ type: 'item.ended', item_id: 't3', item: { type: 'tool_call', name: 'Bash', outcome: 'failed' } }, 3500)
    snap = prog.snapshot()
    assert.equal(snap.steps.at(-1).failed, true)
    assert.equal(snap.steps.length, 3)
    prog.onFrame({ type: 'item.started', item_id: 't4', item: { type: 'tool_call', name: 'Grep', input: JSON.stringify({ pattern: 'a'.repeat(120) }) } }, 3600)
    assert.ok(Array.from(prog.snapshot().activity).length <= 40, `long label truncated: ${prog.snapshot().activity}`)

    const doneSnap = prog.finish('done', '', prog.startedAt + 14000)
    assert.equal(doneSnap.activity, '正在把修改写入编辑器（流式替换）…')
    assert.equal(doneSnap.elapsed, 14)
    assert.equal(doneSnap.steps.length, 3, 'only completed tools enter history; running grep cleared on finish')
    prog.steps = [1, 2, 3, 4, 5].map(n => ({ text: `步骤 ${n}`, secs: '1s', failed: false }))
    prog.ended = true
    assert.deepEqual(prog.snapshot().steps.map(s => s.text), ['步骤 2', '步骤 3', '步骤 4', '步骤 5'], 'history capped to last 4')

    // 7. 左侧文件树操作真实应用到磁盘：改名/移动（prune=true）走 rename，删除移入废纸篓（测试环境直接删），
    //    而编译传来的子集快照（无 prune）绝不删没出现在快照里的磁盘文件。
    fs.writeFileSync(path.join(root, 'keep.tex'), 'keep content\n')
    fs.writeFileSync(path.join(root, 'moveme.tex'), 'same bytes\n')
    entry.current.knownFiles = ['main.tex', 'other.tex', 'keep.tex', 'moveme.tex']
    const pruned = await service.writeFiles(entry, {
      names: ['main.tex', 'renamed/intro.tex', 'other.tex', 'newfile.tex'],
      contents: [b64('NEW FROM AI\n'), b64('same bytes\n'), b64('other second edit\n'), b64('brand new\n')],
      prune: true
    })
    assert.equal(fs.existsSync(path.join(root, 'moveme.tex')), false, 'old name removed after rename')
    assert.equal(fs.readFileSync(path.join(root, 'renamed/intro.tex'), 'utf8'), 'same bytes\n', 'renamed file moved with content')
    assert.equal(fs.existsSync(path.join(root, 'keep.tex')), false, 'deleted file removed from folder')
    assert.equal(fs.readFileSync(path.join(root, 'newfile.tex'), 'utf8'), 'brand new\n', 'new file written')
    assert.equal(pruned.renamed, 1, 'old path was renamed on disk rather than copied')
    assert.equal(pruned.written, 2, 'only the two genuinely new/changed files are written (not the renamed one)')
    // 编译快照（无 prune）只写文件，不删除。
    await service.writeFiles(entry, { names: ['main.tex'], contents: [b64('compile body\n')] })
    assert.equal(fs.existsSync(path.join(root, 'other.tex')), true, 'compile payload never deletes files absent from payload')

    // 8. 编译出的 PDF 回写到项目目录替换旧 PDF，并且不会被 IndexedDB 里的旧 PDF 快照盖回去（本机编译，不走 Papilot）。
    fs.writeFileSync(path.join(root, 'main.pdf'), 'OLD PDF BYTES')
    let pdfVersion = 1
    const buildService = new TexcraftService({
      dataDir: path.join(tmp, 'data-pdf'),
      appRoot: path.resolve(__dirname, '..'),
      getPapilot: () => { throw new Error('compile must not call Papilot') }
    })
    buildService.runLocalCompile = async () => ({
      ok: true, status: 'ready', pdf: Buffer.from(`%PDF-1.4 NEW PDF v${pdfVersion}`).toString('base64'),
      synctex: b64('SyncTeX Version:1\n'), aux: '', output: '', log: '', seconds: 0.01, pages: 1, problems: []
    })
    const buildEntry = makeEntry(root).entry
    buildEntry.current.papilotId = 'pap-1'
    await buildService.compile(buildEntry, { names: ['main.tex'], contents: [b64('BODY 1\n')], main: 'main.tex' })
    assert.equal(fs.readFileSync(path.join(root, 'main.pdf'), 'utf8'), '%PDF-1.4 NEW PDF v1', 'compiled PDF replaces old PDF in project folder')
    pdfVersion = 2
    await buildService.compile(buildEntry, { names: ['main.tex'], contents: [b64('BODY 2\n')], main: 'main.tex' })
    assert.equal(fs.readFileSync(path.join(root, 'main.pdf'), 'utf8'), '%PDF-1.4 NEW PDF v2', 'next compile replaces PDF again')
    await buildService.writeFiles(buildEntry, { names: ['main.tex', 'main.pdf'], contents: [b64('BODY 2\n'), b64('OLD PDF BYTES')], prune: true })
    assert.equal(fs.readFileSync(path.join(root, 'main.pdf'), 'utf8'), '%PDF-1.4 NEW PDF v2', 'stale editor snapshot cannot overwrite compiled PDF')
    // 无本机 MacTeX 时返回 NO_TEXLIVE 供 bootstrap 切换 retex WASM 兜底，不报错终止。
    buildService.runLocalCompile = async () => ({ ok: false, code: 'NO_TEXLIVE', error: 'no texlive' })
    const noTexRes = await buildService.compile(buildEntry, { main: 'main.tex', names: [], contents: [] })
    assert.equal(noTexRes.ok, false)
    assert.equal(noTexRes.code, 'NO_TEXLIVE')

    // 8b. 子目录里的 beamer 主文档：Papilot 产物在 <build>/src/<子目录>/build/ 下，且接口返回的 build.key
    // 是 16 位 previewKey（不是缓存目录名）。必须精确定位本次构建并解析出可用的 SyncTeX 与 .aux。
    {
      const crypto = require('node:crypto')
      const zlib = require('node:zlib')
      const subRoot = path.join(tmp, 'beamer-parent')
      const buildKey32 = '3'.repeat(32)
      const bRoot = path.join(subRoot, '.git', 'papilot', 'cache', 'builds', buildKey32)
      const srcRoot = path.join(bRoot, 'src')
      const cwdDir = path.join(srcRoot, '第一章-导论')
      const outDir = path.join(cwdDir, 'build')
      fs.mkdirSync(path.join(cwdDir, 'frames'), { recursive: true })
      fs.mkdirSync(outDir, { recursive: true })
      fs.mkdirSync(path.join(subRoot, '第一章-导论'), { recursive: true })
      fs.writeFileSync(path.join(subRoot, '第一章-导论', '第一章-导论.tex'), '\\documentclass{beamer}\n\\begin{document}\\end{document}\n')
      const pdfName = '第一章-导论.pdf'
      fs.writeFileSync(path.join(outDir, pdfName), '%PDF-1.4 beamer')
      fs.writeFileSync(path.join(outDir, '第一章-导论.aux'), '\\newlabel{frame1}{{1}{1}{}{}{}}')
      const synText = [
        'SyncTeX Version:1',
        `Input:1:${cwdDir}/../../papilot-trace.tex`,
        `Input:2:${cwdDir}/./第一章-导论.tex`,
        `Input:3:${cwdDir}/./frames/a.tex`,
        `Input:4:${cwdDir}/./../shared/macros.tex`,
        `Input:5:${cwdDir}/build/第一章-导论.aux`,
        `Input:6:${outDir}/第一章-导论.bbl`,
        `Input:7:${outDir}/第一章-导论.ttt`,
        'Output:pdf',
        'Content:',
        '{1',
        '[2,1:100:200,300,400,0',
        'x2,5:100,0:100,100:0',
        ')',
        '}',
        ''
      ].join('\n')
      fs.writeFileSync(path.join(outDir, '第一章-导论.synctex.gz'), zlib.gzipSync(Buffer.from(synText, 'utf8')))
      fs.writeFileSync(path.join(bRoot, 'result.json'), JSON.stringify({ key: buildKey32, root: srcRoot, cwd: cwdDir, pdf: path.join(outDir, pdfName) }))
      const folderForPreview = path.dirname(srcRoot)
      const relPdfForPreview = path.relative(folderForPreview, path.join(outDir, pdfName)).replace(/\\/g, '/')
      const previewKey16 = crypto.createHash('sha256').update(`${buildKey32}:${relPdfForPreview}`).digest('hex').slice(0, 16)
      assert.notEqual(previewKey16, buildKey32.slice(0, 16), 'previewKey is a hash, not the folder name')

      fs.mkdirSync(path.join(subRoot, '第一章-导论'), { recursive: true })
      fs.mkdirSync(path.join(subRoot, 'shared'), { recursive: true })
      fs.writeFileSync(path.join(subRoot, 'shared', 'macros.tex'), '\\newcommand{\\x}{1}\n')
      const subMainRel = '第一章-导论/第一章-导论.tex'
      const { readSynctex, readAux } = require('../electron/services/texcraft-service')
      const gotSyn = Buffer.from(readSynctex(subRoot, subMainRel, previewKey16), 'base64').toString('utf8')
      assert.ok(gotSyn.includes('SyncTeX Version:1'), 'readSynctex finds synctex under src/<subdir>/build by previewKey')
      assert.ok(gotSyn.includes('Input:2:第一章-导论.tex\n'), 'main Input is cwd-relative name')
      assert.ok(gotSyn.includes('Input:3:frames/a.tex\n'), 'subfile Input is cwd-relative name')
      assert.ok(gotSyn.includes('Input:4:shared/macros.tex\n'), 'parent-relative Input is project-root-relative without ..')
      assert.ok(gotSyn.includes('Input:5:第一章-导论.tex\n'), 'outDir .aux Input mapped to main source name instead of outDir absolute path')
      assert.ok(gotSyn.includes('Input:6:第一章-导论.tex\n'), 'outDir .bbl Input mapped to main source name for PDF inverse lookup')
      assert.ok(gotSyn.includes('Input:7:第一章-导论.tex\n'), 'outDir .ttt Input mapped to main source name for PDF inverse lookup')
      assert.ok(!gotSyn.includes('Input:6:/'), 'outDir absolute path removed from Input lines')
      const gotAux = readAux(subRoot, subMainRel, previewKey16)
      assert.ok(gotAux.includes('frame1'), 'readAux finds aux under src/<subdir>/build by previewKey')

      const subService = new TexcraftService({
        dataDir: path.join(tmp, 'data-sub'),
        appRoot: path.resolve(__dirname, '..'),
        getPapilot: () => { throw new Error('compile must not call Papilot') }
      })
      subService.runLocalCompile = async () => ({
        ok: true, status: 'failed', pdf: Buffer.from('%PDF-1.4 beamer ok').toString('base64'),
        synctex: b64('SyncTeX Version:1\n'), aux: '\\newlabel{frame1}{{1}{1}{}{}{}}', output: '', log: 'beamer log', seconds: 0.1, pages: 1, problems: []
      })
      const subEntry = makeEntry(subRoot).entry
      subEntry.current.root = subRoot
      subEntry.current.main = subMainRel
      subEntry.current.relative = subMainRel
      const subCompiled = await subService.compile(subEntry, { dir: '第一章-导论', main: '第一章-导论.tex', names: [], contents: [] })
      assert.equal(subCompiled.ok, true)
      assert.ok(subCompiled.pdf, 'PDF is returned even when status is not ready')
      assert.ok(subCompiled.synctex, 'synctex is passed to TeXCraft whenever a PDF was produced, not only status==ready')
      assert.ok(subCompiled.aux.includes('frame1'), 'aux is returned for subfolder beamer build')
      const { pickInitialMain } = require('../electron/services/texcraft-service')
      const fakeData = [{ path: 'v202606.tex' }, { path: 'v20261003.tex' }]
      assert.equal(pickInitialMain({ requestedRootTex: 'v202606.tex', lastBuiltMain: 'v20261003.tex', existingDoc: 'v202606.tex', data: fakeData }), 'v202606.tex', 'explicit route file beats lastBuild main')
      assert.equal(pickInitialMain({ requestedRootTex: '', lastBuiltMain: 'v20261003.tex', existingDoc: 'v202606.tex', data: fakeData }), 'v20261003.tex', 'folder reopen prefers lastBuild main over Papilot existingDoc')
      assert.equal(pickInitialMain({ requestedRootTex: '', lastBuiltMain: 'deleted.tex', existingDoc: 'v202606.tex', data: fakeData }), 'v202606.tex', 'stale lastBuild main missing from files falls back to existingDoc')
    }

    // 8c. 真实本机 latexmk：外部 outDir 编译、aux/synctex/bibcite 回传、源目录零中间文件、零 .git，PDF 写回主稿旁。
    {
      const latexDir = path.join(tmp, 'real-latex-src')
      fs.mkdirSync(latexDir, { recursive: true })
      const mainTex = '\\documentclass{article}\n\\begin{document}\n\\section{Intro}\\label{sec:intro}\nSee section~\\ref{sec:intro} and \\cite{knuth84}.\n\\bibliographystyle{plain}\n\\bibliography{refs}\n\\end{document}\n'
      fs.writeFileSync(path.join(latexDir, 'main.tex'), mainTex)
      fs.writeFileSync(path.join(latexDir, 'refs.bib'), '@article{knuth84, title={Literate Programming}, author={Knuth, Donald}, year={1984}}\n')
      fs.writeFileSync(path.join(latexDir, 'font-paper.tex'), '\\documentclass{article}\n\\usepackage{fontspec}\n\\begin{document}x\\end{document}\n')
      fs.writeFileSync(path.join(latexDir, 'comment-font.tex'), '% \\usepackage{fontspec}\n\\documentclass{article}\n\\begin{document}x\\end{document}\n')
      assert.equal(detectTexEngine(path.join(latexDir, 'main.tex'), latexDir), 'pdflatex')
      assert.equal(detectTexEngine(path.join(latexDir, 'font-paper.tex'), latexDir), 'xelatex')
      assert.equal(detectTexEngine(path.join(latexDir, 'comment-font.tex'), latexDir), 'pdflatex', 'commented fontspec must not select xelatex')
      if (fs.existsSync('/Library/TeX/texbin/latexmk')) {
        const externalOut = path.join(tmp, 'external-latex-out')
        const rawBuild = await runLatexmkBuild({ root: fs.realpathSync(latexDir), mainAbs: fs.realpathSync(path.join(latexDir, 'main.tex')), outDir: externalOut })
        assert.equal(rawBuild.ok, true, rawBuild.error || rawBuild.log?.slice(-500))
        assert.equal(rawBuild.status, 'ready', 'real latexmk compile ready: ' + String(rawBuild.log || '').slice(-600))
        assert.ok(Buffer.from(rawBuild.pdf, 'base64').toString('latin1').startsWith('%PDF'), 'real PDF returned as base64')
        assert.ok(rawBuild.synctex && Buffer.from(rawBuild.synctex, 'base64').toString('utf8').includes('SyncTeX'), 'uncompressed synctex base64 returned')
        const rawSynText = Buffer.from(rawBuild.synctex, 'base64').toString('utf8')
        assert.ok(/^Input:\d+:main\.tex$/m.test(rawSynText), 'local synctex main Input is cwd-relative main.tex')
        assert.ok(!rawSynText.includes(externalOut), 'local synctex Input lines never expose external outDir absolute paths (.bbl etc. mapped to main source)')
        assert.ok(rawBuild.aux.includes('sec:intro'), 'aux contains resolved label after latexmk passes')
        assert.ok(rawBuild.aux.includes('knuth84') || rawBuild.aux.includes('\\bibcite'), 'aux contains bibliography citation')
        assert.deepEqual(fs.readdirSync(latexDir).sort(), ['comment-font.tex', 'font-paper.tex', 'main.tex', 'refs.bib'], 'source dir has no .aux/.log/.git/.bbl build junk')

        const realService = new TexcraftService({
          dataDir: path.join(tmp, 'data-real-latex'),
          appRoot: path.resolve(__dirname, '..'),
          getPapilot: () => { throw new Error('compile must not call Papilot') }
        })
        realService.ensureDiskWatch = () => {}
        const realEntry = makeEntry(fs.realpathSync(latexDir)).entry
        realEntry.current.root = fs.realpathSync(latexDir)
        realEntry.seed = { files: [{ path: 'main.tex', b64: b64(mainTex) }] }
        const compiled = await realService.compile(realEntry, { main: 'main.tex', names: ['main.tex'], contents: [b64(mainTex)] })
        assert.equal(compiled.ok, true, JSON.stringify(compiled).slice(0, 300))
        assert.equal(compiled.status, 'ready')
        assert.ok(fs.existsSync(path.join(latexDir, 'main.pdf')), 'compiled PDF written next to main.tex')
        assert.ok(!fs.existsSync(path.join(latexDir, '.git')), 'compile never creates .git in source dir')
        assert.ok(!fs.readdirSync(latexDir).some(name => /\.(aux|log|out|fls|fdb_latexmk|synctex\.gz|bbl)$/i.test(name)), 'no intermediate build files in source dir after service.compile')
      }
    }

    // 9. 外部 AI 对话改磁盘文件：宿主检测到并推给编辑器（texcraft:external），且旧编辑器快照不会把外部新内容盖回旧版。
    const extRoot = path.join(tmp, 'ext-paper')
    fs.mkdirSync(extRoot)
    fs.writeFileSync(path.join(extRoot, 'main.tex'), 'external old line\nkeep me line\n')
    fs.writeFileSync(path.join(extRoot, 'other.tex'), 'disk other v1\n')
    const extEvents = []
    const extEntry = makeEntry(extRoot).entry
    extEntry.current.root = extRoot
    extEntry.loaded = true
    extEntry.visible = true
    extEntry.seed = { name: 'ext', root: extRoot, main: 'main.tex', files: [{ path: 'main.tex', b64: b64('external old line\nkeep me line\n') }], review: [] }
    extEntry.contents = {
      isDestroyed: () => false,
      isLoading: () => false,
      executeJavaScript: async () => null,
      send: (ch, payload) => { extEvents.push([ch, payload]) }
    }
    buildService.entry = extEntry
    await buildService.refreshDiskStamps(extEntry)
    // 外部 AI 改了磁盘上的 main.tex；紧接着编辑器发来快照（只包含用户自己在编辑器改过的 changedPaths，外加旧的其他文件内容）。
    fs.writeFileSync(path.join(extRoot, 'main.tex'), 'EXTERNAL NEW LINE FROM AI CHAT\nkeep me line\n')
    await new Promise(resolve => setTimeout(resolve, 20))
    await buildService.checkExternalDisk(extEntry)
    const extMsg = extEvents.find(item => item[0] === 'texcraft:external')
    assert.ok(extMsg, 'external disk edit pushes texcraft:external to page')
    assert.equal(extMsg[1].changed[0].path, 'main.tex')
    assert.equal(Buffer.from(extMsg[1].changed[0].b64, 'base64').toString('utf8'), 'EXTERNAL NEW LINE FROM AI CHAT\nkeep me line\n')
    // 即使 IndexedDB 里 other.tex 还是旧文本，只要 changedPaths 不含它，就不会写回覆盖磁盘上刚被外部改过的 other.tex。
    fs.writeFileSync(path.join(extRoot, 'other.tex'), 'disk other v2 external\n')
    await buildService.writeFiles(extEntry, {
      names: ['main.tex', 'other.tex'],
      contents: [b64('EXTERNAL NEW LINE FROM AI CHAT\nkeep me line\n'), b64('disk other v1\n')],
      changedPaths: [],
      prune: true,
      removedPaths: []
    })
    assert.equal(fs.readFileSync(path.join(extRoot, 'other.tex'), 'utf8'), 'disk other v2 external\n', 'unchanged-in-editor files never overwrite external disk edits')
    // 用户在编辑器里改了 main.tex（changedPaths 包含 main.tex），正常写回磁盘。
    await buildService.writeFiles(extEntry, {
      names: ['main.tex', 'other.tex'],
      contents: [b64('USER EDIT IN EDITOR\n'), b64('disk other v1\n')],
      changedPaths: ['main.tex'],
      prune: true,
      removedPaths: []
    })
    assert.equal(fs.readFileSync(path.join(extRoot, 'main.tex'), 'utf8'), 'USER EDIT IN EDITOR\n', 'editor-edited file writes to disk')
    // 宿主自己 writeFiles 写盘后，下一次磁盘扫描不会误报成外部改动。
    extEvents.length = 0
    await buildService.checkExternalDisk(extEntry)
    assert.equal(extEvents.filter(item => item[0] === 'texcraft:external').length, 0, 'host own write does not echo as external change')


    // 10. setReviewsFor 增量写：只写 changed、只删 removed，绝不删除磁盘上其它未包含在增量里的评论文件。
    {
      const revRoot = path.join(tmp, 'review-preserve')
      fs.mkdirSync(path.join(revRoot, '.texcraft/review'), { recursive: true })
      fs.writeFileSync(path.join(revRoot, '.texcraft/review/A.json'), JSON.stringify({ version: 1, kind: 'thread', id: 'A', marker: 'oldA' }))
      fs.writeFileSync(path.join(revRoot, '.texcraft/review/B.json'), JSON.stringify({ version: 1, kind: 'thread', id: 'B' }))
      const fakeSender = {}
      const revSvc = new TexcraftService({ dataDir: path.join(tmp, 'data-rev'), appRoot: path.resolve(__dirname, '..'), getPapilot: () => null })
      const revEntry = makeEntry(revRoot).entry
      revEntry.contents = { isDestroyed: () => false, send: () => {}, executeJavaScript: async () => null }
      revSvc.entry = revEntry
      revSvc.entryForSender = sender => (sender === fakeSender ? revEntry : null)
      revSvc.setReviewsFor(fakeSender, { changed: { 'A.json': JSON.stringify({ version: 1, kind: 'thread', id: 'A', marker: 'newA' }) }, removed: [] })
      assert.equal(JSON.parse(fs.readFileSync(path.join(revRoot, '.texcraft/review/A.json'), 'utf8')).marker, 'newA')
      assert.equal(fs.existsSync(path.join(revRoot, '.texcraft/review/B.json')), true, 'delta setReviews must not delete B')
      // 外部又放进一个 C.json（IndexedDB 还没有）：下一帧增量回写不能把它删掉。
      fs.writeFileSync(path.join(revRoot, '.texcraft/review/C.json'), JSON.stringify({ version: 1, kind: 'thread', id: 'C' }))
      revSvc.setReviewsFor(fakeSender, { changed: { 'B.json': JSON.stringify({ version: 1, kind: 'thread', id: 'B', updated: true }) }, removed: [] })
      assert.equal(fs.existsSync(path.join(revRoot, '.texcraft/review/C.json')), true, 'external C.json is never deleted by page delta')
      revSvc.setReviewsFor(fakeSender, { changed: {}, removed: ['B.json'] })
      assert.equal(fs.existsSync(path.join(revRoot, '.texcraft/review/B.json')), false, 'explicit removed file is deleted')
      for (const timer of revSvc.reviewAutoPushTimers.values()) clearTimeout(timer)
      revSvc.reviewAutoPushTimers.clear()
    }

    // 11. MCP 桥接按目标 projectId 操作：编辑器打开项目 A 时，项目 B 的读/写/评论都落在 B 的目录，不串目录、不触发整页重载。
    {
      const rootA = path.join(tmp, 'projA')
      const rootB = path.join(tmp, 'projB')
      fs.mkdirSync(rootA, { recursive: true })
      fs.mkdirSync(rootB, { recursive: true })
      fs.writeFileSync(path.join(rootA, 'main.tex'), 'A body v1\n')
      fs.writeFileSync(path.join(rootB, 'main.tex'), 'B body v1\n')
      const fakePap = {
        readState: async () => ({ projects: [{ id: 'pap-a', path: rootA, document: 'main.tex' }, { id: 'pap-b', path: rootB, document: 'main.tex' }] }),
        overleafState: async () => ({ accounts: [], syncs: [] })
      }
      const svc = new TexcraftService({
        dataDir: path.join(tmp, 'data-target'),
        appRoot: path.resolve(__dirname, '..'),
        getPapilot: () => fakePap,
        listProjectFolders: pid => (Number(pid) === 2 ? [{ root: rootB, name: 'paperB' }] : [{ root: rootA, name: 'paperA' }]),
        listAllSources: null
      })
      const evA = []
      const entryA = makeEntry(rootA).entry
      entryA.loaded = true
      entryA.current = { root: rootA, bongProjectId: 1, main: 'main.tex', relative: 'main.tex', knownFiles: ['main.tex'], papilotId: 'pap-a' }
      entryA.seed = { name: 'paperA', root: rootA, main: 'main.tex', files: [{ path: 'main.tex', b64: b64('A body v1\n') }], review: [] }
      entryA.contents = {
        isDestroyed: () => false,
        isLoading: () => false,
        executeJavaScript: async () => null,
        send: (ch, payload) => evA.push([ch, payload])
      }
      svc.entry = entryA

      const stB = await svc.bridgeCall({ method: 'status', params: { projectId: 2 } })
      assert.equal(stB.root, fs.realpathSync(rootB))
      assert.equal(stB.projectId, 2)
      assert.equal(stB.editorShowsThisFolder, false, 'editor shows A, status says so honestly')
      assert.ok(stB.editorOpenRoot === rootA)
      const rfB = await svc.bridgeCall({ method: 'readFile', params: { projectId: 2, path: 'main.tex' } })
      assert.equal(rfB.text, 'B body v1\n')
      const wfB = await svc.bridgeCall({ method: 'writeFile', params: { projectId: 2, path: 'main.tex', content: 'B body v2 by MCP\n' } })
      assert.equal(wfB.ok, true)
      assert.equal(fs.readFileSync(path.join(rootB, 'main.tex'), 'utf8'), 'B body v2 by MCP\n')
      assert.equal(fs.readFileSync(path.join(rootA, 'main.tex'), 'utf8'), 'A body v1\n', 'writing B never touches A')
      assert.equal(evA.filter(e => e[0] === 'texcraft:sync').length, 0)
      assert.equal(evA.filter(e => e[0] === 'texcraft:external').length, 0, 'editor showing A is not modified when MCP writes B')

      const wfA = await svc.bridgeCall({ method: 'writeFile', params: { projectId: 1, path: 'main.tex', content: 'A body v2 by MCP\n' } })
      assert.equal(wfA.ok, true)
      assert.equal(fs.readFileSync(path.join(rootA, 'main.tex'), 'utf8'), 'A body v2 by MCP\n')
      assert.ok(evA.some(e => e[0] === 'texcraft:external'), 'writing currently open root pushes immediate in-place merge')
      assert.equal(evA.filter(e => e[0] === 'texcraft:sync').length, 0, 'writeFile never reloads page')

      evA.length = 0
      const rcB = await svc.bridgeCall({ method: 'reviewComment', params: { projectId: 2, path: 'main.tex', start: 2, end: 6, text: '给 B 的评论', author: 'AI' } })
      assert.equal(rcB.ok, true)
      assert.equal(rcB.overleaf, false)
      const bReviewFiles = fs.readdirSync(path.join(rootB, '.texcraft/review'))
      assert.equal(bReviewFiles.length, 1)
      assert.equal(fs.existsSync(path.join(rootA, '.texcraft/review')), false, 'comment for B not written into A')
      assert.equal(evA.filter(e => e[0] === 'texcraft:sync' || e[0] === 'texcraft:reviewState').length, 0, 'comment on non-open B does not touch open A page')

      const rcA = await svc.bridgeCall({ method: 'reviewSuggest', params: { projectId: 1, path: 'main.tex', start: 0, end: 1, text: 'AA', author: 'AI' } })
      assert.equal(rcA.ok, true)
      const revStateEvents = evA.filter(e => e[0] === 'texcraft:reviewState')
      assert.ok(revStateEvents.length >= 1, 'review on open A pushes review.import upserts to page without reload')
      assert.ok(revStateEvents.at(-1)[1].upserts.some(u => u.text.includes('suggestion')))
      assert.equal(evA.filter(e => e[0] === 'texcraft:sync').length, 0, 'reviewComment/reviewSuggest never reloads page')

      // 12. 布局切换只发 texcraft:layout（页面内 Rust 原地改 Layout），不重载页面。
      evA.length = 0
      assert.equal(svc.setLayoutMode('editor'), true)
      assert.deepEqual(evA, [['texcraft:layout', 'editor']])
      assert.equal(entryA.layout, 'editor')
    }

    // 13. PapilotService 接管复用健康运行中的 Papilot（不 spawn、不杀它），dispose 不杀接管进程；只清理自己 spawn 的进程树。
    {
      const http = require('node:http')
      const { spawn } = require('node:child_process')
      const { PapilotService } = require('../electron/services/papilot-service')
      const fakeServer = http.createServer((req, res) => {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ csrf: 'adopted-csrf', projects: [] }))
      })
      await new Promise(resolve => fakeServer.listen(0, '127.0.0.1', resolve))
      const port = fakeServer.address().port
      const dataDir = path.join(tmp, 'papilot-adopt-data')
      fs.mkdirSync(dataDir, { recursive: true })
      fs.writeFileSync(path.join(dataDir, 'server.json'), JSON.stringify({ pid: 99999999, port }))
      const ps = new PapilotService({ dataDir, appRoot: path.resolve(__dirname, '..'), resourcesPath: '/nonexistent-resources-dir' })
      const baseUrl = await ps.ensureServer()
      assert.equal(baseUrl, `http://127.0.0.1:${port}/`, 'ensureServer adopts running Papilot baseUrl')
      assert.equal(ps.adopted, true)
      assert.equal(ps.child, null, 'no new child spawned when adopting')
      ps.dispose()
      // dispose 后 fakeServer 仍然健康响应（没被当成 stale server 杀掉）。
      const after = await fetch(`http://127.0.0.1:${port}/api/state`)
      assert.equal(after.status, 200)
      await new Promise(resolve => fakeServer.close(resolve))

      // 自己 spawn 的进程树在 dispose 时会被清理。
      const dataDir2 = path.join(tmp, 'papilot-spawn-data')
      fs.mkdirSync(dataDir2, { recursive: true })
      const ps2 = new PapilotService({ dataDir: dataDir2, appRoot: path.resolve(__dirname, '..') })
      const child = spawn('/bin/sh', ['-c', 'sleep 25 & sleep 25 & wait'], { stdio: 'ignore' })
      await new Promise(resolve => setTimeout(resolve, 200))
      ps2.child = child
      ps2.adopted = false
      ps2.dispose()
      await new Promise(resolve => setTimeout(resolve, 1500))
      let alive = false
      try { process.kill(child.pid, 0); alive = true } catch { alive = false }
      assert.equal(alive, false, 'own spawned child killed by dispose')
    }

    // 14. 真实 MCP stdio 往返：_meta['ai.opencode/sessionID'] → chat_sessions 查 project_id → texcraft.sock 请求自动带上该 projectId。
    {
      const { DatabaseService } = require('../electron/services/database-service')
      const net = require('node:net')
      const { spawn } = require('node:child_process')
      const mcpUserData = path.join(tmp, 'mcp-userdata')
      fs.mkdirSync(mcpUserData, { recursive: true })
      const dbPath = path.join(mcpUserData, 'database.db')
      const database = new DatabaseService(dbPath)
      const proj1 = database.saveProject({ name: 'MCP项目甲', status: '进行中' })
      const proj2 = database.saveProject({ name: 'MCP项目乙', status: '进行中' })
      const now = Date.now()
      database.db.prepare(`INSERT INTO chat_sessions (id, source, source_session_id, title, cwd, model, project_id, link_mode, started_at, updated_at, message_count, file_path, file_size, file_mtime, indexed_at)
        VALUES (?, 'opencode', ?, 't', ?, '', ?, 'manual', ?, ?, 1, '', 0, 0, ?)`).run('opencode:ses_bongtest', 'ses_bongtest', '/sub/dir/cwd', proj2.id, now, now, now)
      database.db.close()

      const sockPath = path.join(mcpUserData, 'texcraft.sock')
      let receivedReq = null
      const bridgeServer = net.createServer(socket => {
        let buf = ''
        socket.on('data', chunk => {
          buf += chunk.toString('utf8')
          const nl = buf.indexOf('\n')
          if (nl === -1) return
          const req = JSON.parse(buf.slice(0, nl))
          receivedReq = req
          socket.end(JSON.stringify({ ok: true, method: req.method, params: req.params }) + '\n')
        })
      })
      await new Promise(resolve => bridgeServer.listen(sockPath, resolve))

      const child = spawn(process.execPath, [path.join(__dirname, '..', 'mcp', 'server.js')], {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', BONGPROJECT_USER_DATA: mcpUserData, BONGPROJECT_DB: dbPath, BONGMASTER_DB_PATH: path.join(tmp, 'no-bm.db') },
        stdio: ['pipe', 'pipe', 'pipe']
      })
      try {
        let outText = ''
        const stderrLines = []
        child.stderr.on('data', c => { stderrLines.push(String(c)); if (stderrLines.length > 20) stderrLines.shift() })
        const pending = new Map()
        child.stdout.on('data', chunk => {
          outText += chunk.toString('utf8')
          for (;;) {
            const nl = outText.indexOf('\n')
            if (nl === -1) break
            const line = outText.slice(0, nl).trim()
            outText = outText.slice(nl + 1)
            if (!line) continue
            try {
              const msg = JSON.parse(line)
              if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id) }
            } catch { /* ignore */ }
          }
        })
        let nextId = 1
        const callRpc = (method, params) => new Promise((resolve, reject) => {
          const id = nextId++
          const timer = setTimeout(() => reject(new Error('MCP RPC timeout: ' + method + ' stderr=' + stderrLines.join('').slice(-800))), 20000)
          pending.set(id, msg => { clearTimeout(timer); resolve(msg) })
          child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
        })
        await callRpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'texcraft-check', version: '1' } })
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
        const listed = await callRpc('tools/list', {})
        const latexTools = (listed.result?.tools || []).filter(t => t.name.startsWith('latex_'))
        assert.ok(latexTools.length >= 27, `expected >=27 latex tools, got ${latexTools.length}`)
        const called = await callRpc('tools/call', {
          name: 'latex_status',
          arguments: {},
          _meta: { 'ai.opencode/sessionID': 'ses_bongtest' }
        })
        assert.ok(!called.result?.isError, 'latex_status succeeded via MCP: ' + JSON.stringify(called.result).slice(0, 300))
        assert.ok(receivedReq, 'bridge socket received request')
        assert.equal(receivedReq.method, 'status')
        assert.equal(Number(receivedReq.params.projectId), Number(proj2.id), `MCP injected session's projectId (${proj2.id}) not editor project: got ${receivedReq.params.projectId}`)
        assert.equal(receivedReq.params.cwd, '/sub/dir/cwd', 'MCP also forwards session cwd to bridge')
        for (const name of ['latex_status', 'latex_read_file', 'latex_write_file', 'latex_compile', 'latex_review_comment', 'latex_review_suggest', 'latex_sync']) {
          const tool = latexTools.find(t => t.name === name)
          assert.ok(tool?.inputSchema?.properties?.root, `${name} exposes optional root parameter`)
        }
        const calledRoot = await callRpc('tools/call', {
          name: 'latex_write_file',
          arguments: { root: '/locked/paper/dir', path: 'main.tex', content: 'x' },
          _meta: { 'ai.opencode/sessionID': 'ses_bongtest' }
        })
        assert.ok(!calledRoot.result?.isError, 'latex_write_file with explicit root succeeds: ' + JSON.stringify(calledRoot.result).slice(0, 300))
        assert.equal(receivedReq.params.root, '/locked/paper/dir', 'explicit root is forwarded to bridge untouched')
        assert.equal(Number(receivedReq.params.projectId), Number(proj2.id))
        console.log('MCP stdio session→projectId/cwd/root injection verified for project', proj2.id, '(proj1 unused control:', proj1.id, ')')
      } finally {
        try { child.stdin.end() } catch { /* ignore */ }
        try { child.kill('SIGKILL') } catch { /* ignore */ }
        await new Promise(resolve => bridgeServer.close(resolve))
      }
    }

    // 15. 共享编辑器根目录被别的页面/会话切到「外层仓库根」或别的项目时，本项目 MCP 读写、编译、评论仍锁定本项目主稿目录。
    {
      const repoRoot = path.join(tmp, 'repo27')
      const paperDir = path.join(repoRoot, 'docs', 'paper')
      const otherRoot = path.join(tmp, 'other-repo')
      fs.mkdirSync(path.join(repoRoot, 'code'), { recursive: true })
      fs.mkdirSync(paperDir, { recursive: true })
      fs.mkdirSync(otherRoot, { recursive: true })
      const texHead = body => `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`
      fs.writeFileSync(path.join(paperDir, 'primary_results.tex'), texHead('PRIMARY v1'))
      fs.writeFileSync(path.join(paperDir, 'ml-idea.tex'), texHead('IDEA draft')) // detectMain 字母序会误选它，必须取 Papilot document
      fs.writeFileSync(path.join(otherRoot, 'other.tex'), texHead('OTHER v1'))
      const realRepo = fs.realpathSync(repoRoot)
      const realPaper = fs.realpathSync(paperDir)
      const realOther = fs.realpathSync(otherRoot)
      const openedArgs = []
      let headlessPdfVersion = 1
      const fakePap = {
        readState: async () => ({ projects: [{ id: 'pap-sub', path: realPaper }, { id: 'pap-other', path: realOther }] }),
        readMapping: () => ({ 'bong:27': { papilotId: 'pap-sub', root: realPaper } }),
        listFiles: async pid => (pid === 'pap-sub' ? { document: 'primary_results.tex' } : { document: 'other.tex' }),
        overleafState: async () => ({ accounts: [], syncs: [] }),
        openProject: async input => { openedArgs.push(input); return { root: input.sourceRoot, papilotId: 'pap-sub', document: input.sourceRoot === realPaper ? 'primary_results.tex' : 'other.tex' } },
        compile: async () => ({ build: { status: 'ready', key: 'b'.repeat(64), pages: [1, 2] }, problems: [] }),
        pdf: async () => new Uint8Array(Buffer.from(`%PDF HEADLESS v${headlessPdfVersion++}`)),
        manuscriptLog: async () => 'ok log'
      }
      const sourcesByPid = { 27: [{ root: repoRoot, name: 'repo' }], 2: [{ root: otherRoot, name: 'other' }] }
      const svc = new TexcraftService({
        dataDir: path.join(tmp, 'data-isolated-root'),
        appRoot: path.resolve(__dirname, '..'),
        getPapilot: () => fakePap,
        listProjectFolders: pid => sourcesByPid[Number(pid)] || [],
        findProjectByPath: p => {
          for (const [pid, list] of Object.entries(sourcesByPid)) {
            for (const s of list) { if (isInsidePath(s.root, p)) return { projectId: Number(pid) } }
          }
          return null
        }
      })
      function isInsidePath(dir, child) {
        const d = fs.realpathSync(dir)
        let c
        try { c = fs.realpathSync(child) } catch { c = path.resolve(child) }
        return c === d || c.startsWith(d + path.sep)
      }
      const ev = []
      const entry = makeEntry(otherRoot).entry
      entry.loaded = true
      entry.current = { root: otherRoot, bongProjectId: 2, main: 'other.tex', relative: 'other.tex', knownFiles: ['other.tex'], papilotId: 'pap-other' }
      entry.contents = {
        isDestroyed: () => false,
        isLoading: () => false,
        executeJavaScript: async () => null,
        send: (ch, payload) => ev.push([ch, payload])
      }
      svc.entry = entry

      // (a) 会话 cwd 是外层仓库根（顶层无 .tex）：默认落到 mapping 记录的主稿目录 paperDir，而不是仓库根或共享编辑器的 otherRoot。
      const st1 = await svc.bridgeCall({ method: 'status', params: { projectId: 27, cwd: repoRoot } })
      assert.equal(st1.root, realPaper, `expected manuscript root, got ${st1.root}`)
      assert.equal(st1.main, 'primary_results.tex', 'main comes from Papilot listFiles document, not alphabetical detectMain')
      assert.equal(st1.editorShowsThisFolder, false)

      // (b) 别的会话把共享编辑器切到「同一个项目的外层仓库根」：本项目默认目标仍是 paperDir。
      entry.current = { root: repoRoot, bongProjectId: 27, main: 'docs/paper/ml-idea.tex', relative: '', knownFiles: [], papilotId: 'pap-wrong' }
      const st2 = await svc.bridgeCall({ method: 'status', params: { projectId: 27, cwd: repoRoot } })
      assert.equal(st2.root, realPaper, 'repo root without top-level .tex never hijacks target root')
      assert.equal(st2.main, 'primary_results.tex')

      // (c) 别的会话把共享编辑器切到别的项目：读写、评论、编译都仍落在 paperDir。
      entry.current = { root: otherRoot, bongProjectId: 2, main: 'other.tex', relative: 'other.tex', knownFiles: ['other.tex'], papilotId: 'pap-other' }
      const rfRel = await svc.bridgeCall({ method: 'readFile', params: { projectId: 27, cwd: repoRoot, path: 'primary_results.tex' } })
      assert.equal(rfRel.ok, true, JSON.stringify(rfRel))
      assert.ok(rfRel.text.includes('PRIMARY v1'))
      assert.equal(rfRel.path, 'primary_results.tex')

      const absFile = path.join(paperDir, 'primary_results.tex')
      const rfAbs = await svc.bridgeCall({ method: 'readFile', params: { projectId: 27, path: absFile } })
      assert.equal(rfAbs.ok, true)
      assert.equal(rfAbs.absolutePath, fs.realpathSync(absFile))

      // 会话 cwd 直接在主稿子目录时，相对路径按该子目录解析。
      const rfCwdSub = await svc.bridgeCall({ method: 'readFile', params: { projectId: 27, cwd: paperDir, path: 'primary_results.tex' } })
      assert.equal(rfCwdSub.ok, true)
      assert.equal(rfCwdSub.root, realPaper)

      const wf = await svc.bridgeCall({ method: 'writeFile', params: { projectId: 27, path: 'sections/new_part.tex', content: 'SECTION BY MCP\n' } })
      assert.equal(wf.ok, true)
      assert.equal(wf.absolutePath, path.join(realPaper, 'sections', 'new_part.tex'))
      assert.equal(fs.readFileSync(path.join(realPaper, 'sections', 'new_part.tex'), 'utf8'), 'SECTION BY MCP\n')
      assert.equal(fs.existsSync(path.join(otherRoot, 'sections')), false, 'never writes into editor-open project B')
      assert.equal(fs.readFileSync(path.join(otherRoot, 'other.tex'), 'utf8'), texHead('OTHER v1'))

      // 显式 root 锁定：即使 projectId 传了别的项目，root 也优先。
      const stLocked = await svc.bridgeCall({ method: 'status', params: { projectId: 2, root: paperDir } })
      assert.equal(stLocked.root, realPaper)

      // 绝对路径越出显式 root：明确报错，不写错位置。
      const wfOutside = await svc.bridgeCall({ method: 'writeFile', params: { projectId: 27, root: paperDir, path: path.join(otherRoot, 'evil.tex'), content: 'bad' } })
      assert.equal(wfOutside.ok, false)
      assert.equal(fs.existsSync(path.join(otherRoot, 'evil.tex')), false)

      // 评论用绝对路径也归一到主稿目录，落在 paperDir/.texcraft/review。
      const rcAbs = await svc.bridgeCall({ method: 'reviewComment', params: { projectId: 27, path: absFile, start: 0, end: 5, text: 'anchored right' } })
      assert.equal(rcAbs.ok, true, JSON.stringify(rcAbs))
      assert.equal(fs.existsSync(path.join(otherRoot, '.texcraft')), false)
      assert.equal(fs.existsSync(path.join(repoRoot, '.texcraft')), false, 'review store not placed at outer repo root')
      const rl = await svc.bridgeCall({ method: 'reviewList', params: { projectId: 27 } })
      assert.equal(rl.items.at(-1).path, 'primary_results.tex')

      // 编译：编辑器开着别的目录 → 走 headless，本机编译 paperDir/primary_results.tex，PDF 写回主稿旁，不动共享编辑器，也不调 papilot.openProject。
      ev.length = 0
      const localArgs = []
      svc.runLocalCompile = async (root, mainAbs) => {
        localArgs.push({ root, mainAbs })
        return { ok: true, status: 'ready', pdf: Buffer.from('%PDF HEADLESS v1').toString('base64'), synctex: '', aux: '', output: '', log: 'ok log', seconds: 0.01, pages: 1, problems: [] }
      }
      const comp = await svc.bridgeCall({ method: 'compile', params: { projectId: 27, cwd: repoRoot } })
      assert.equal(comp.ok, true, JSON.stringify(comp))
      assert.equal(comp.root, realPaper)
      assert.equal(comp.main, 'primary_results.tex')
      assert.equal(localArgs.length, 1)
      assert.equal(localArgs[0].root, realPaper)
      assert.equal(localArgs[0].mainAbs, fs.realpathSync(absFile))
      assert.equal(openedArgs.length, 0, 'compile never calls papilot.openProject')
      assert.equal(fs.readFileSync(path.join(paperDir, 'primary_results.pdf'), 'utf8'), '%PDF HEADLESS v1')
      assert.equal(fs.existsSync(path.join(otherRoot, 'other.pdf')), false)
      assert.equal(entry.current.root, otherRoot, 'shared editor root untouched by headless compile')
      assert.equal(ev.filter(e => e[0] === 'texcraft:sync').length, 0)

      // 完全无上下文的内部调用仍兼容共享编辑器；指定了不存在来源的 projectId 则绝不借用共享编辑器目录。
      const stNoHint = await svc.bridgeCall({ method: 'status', params: {} })
      assert.equal(stNoHint.root, otherRoot)
      const stUnknown = await svc.bridgeCall({ method: 'status', params: { projectId: 999 } })
      assert.equal(stUnknown.root, '', 'unknown projectId without sources must not borrow shared editor root')
      const rfUnknown = await svc.bridgeCall({ method: 'readFile', params: { projectId: 999, path: 'other.tex' } })
      assert.equal(rfUnknown.ok, false)
    }

    // 16. 侧栏固定文件夹打开（file=''）与切回 tab 按 sourceRoot 重开命中同一规范化入口，不重复 loadURL；context 带实际打开的 file。
    {
      const dir = path.join(tmp, 'reuse-root')
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, 'main.tex'), 'MAIN BODY\n')
      const realDir = fs.realpathSync(dir)
      const mainAbs = path.join(realDir, 'main.tex')
      let openProjectCalls = 0
      let loadUrlCalls = 0
      const contextEvents = []
      const fakeMainWin = { isDestroyed: () => false, webContents: { send: (ch, payload) => { if (ch === 'texcraft:context') contextEvents.push(payload) } } }
      const fakePap = {
        openProject: async () => { openProjectCalls++; throw new Error('openNow must never call papilot.openProject') },
        readMapping: () => ({}),
        readState: async () => ({ projects: [] }),
        listFiles: async () => ({}),
        overleafState: async () => ({ accounts: [], syncs: [] })
      }
      const svc = new TexcraftService({
        dataDir: path.join(tmp, 'data-reuse'),
        appRoot: path.resolve(__dirname, '..'),
        getPapilot: () => fakePap,
        getMainWindow: () => fakeMainWin
      })
      svc.startServer = async () => 'http://127.0.0.1:0'
      svc.ensureDiskWatch = () => {}
      svc.ensureReviewWatch = () => {}
      svc.activate = () => {}
      svc.script = async () => null
      const entry = {
        view: null,
        current: null,
        seed: null,
        visible: false,
        loaded: false,
        bounds: {},
        aiJob: null,
        contents: {
          isDestroyed: () => false,
          isLoading: () => false,
          loadURL: async () => { loadUrlCalls++; entry.loaded = true },
          executeJavaScript: async () => null,
          send: () => {}
        }
      }
      svc.entry = entry

      const r1 = await svc.open({ projectId: 1, sourceRoot: dir, file: '' })
      assert.equal(r1.root, realDir)
      assert.equal(r1.file, '')
      assert.equal(contextEvents.at(-1).context.file, '', 'folder-only context has empty file')
      assert.ok(!fs.existsSync(path.join(dir, '.git')) && !fs.existsSync(path.join(dir, '.gitignore')), 'opening non-git folder creates neither .git nor .gitignore')
      assert.equal(r1.papilotId, '')

      // 同一目录的不同写法（带 /.）切回来 → 命中 reuse，不再 loadURL、不再 openProject
      const r2 = await svc.open({ projectId: 1, sourceRoot: path.join(dir, '.'), file: '' })
      assert.equal(r2.root, realDir)
      assert.equal(r2.file, '')
      assert.equal(openProjectCalls, 0, 'openNow never calls papilot.openProject (no git init / no project creation)')
      assert.equal(loadUrlCalls, 1, 'switching back to same folder never reloads TeXCraft')

      // 具体文件打开 → context.file 是绝对路径；随后相同文件的等价写法也命中复用
      const r3 = await svc.open({ projectId: 1, file: path.join(dir, 'main.tex'), sourceRoot: dir })
      assert.equal(r3.file, mainAbs)
      assert.equal(contextEvents.at(-1).context.file, mainAbs)
      assert.equal(loadUrlCalls, 2)
      const r4 = await svc.open({ projectId: 1, file: path.join(dir, '.', 'main.tex'), sourceRoot: '' })
      assert.equal(r4.file, mainAbs)
      assert.equal(loadUrlCalls, 2, 'same specific file via normalized file key reuses page')
      for (const t of svc.reviewAutoPushTimers?.values?.() || []) clearTimeout(t)
      if (svc.diskWatchTimer) clearInterval(svc.diskWatchTimer)
      svc.dispose?.()
    }

    // TeXCraft 原生视图可见性守卫：非 LaTeX 路由一律不可见；hide 无条件生效并阻止在途 open 结束后重新弹出。
    {
      const dir = path.join(tmp, 'overlay-guard')
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, 'main.tex'), '\\documentclass{article}\n')
      let currentUrl = 'file:///app/index.html#/projects/7/chat'
      const visibleCalls = []
      let releaseLoad = null
      const loadGate = new Promise(resolve => { releaseLoad = resolve })
      const fakeWin = {
        isDestroyed: () => false,
        getContentSize: () => [1380, 868],
        webContents: { getURL: () => currentUrl, send: () => {} }
      }
      const svc = new TexcraftService({
        dataDir: path.join(tmp, 'data-overlay-guard'),
        appRoot: path.resolve(__dirname, '..'),
        getWindow: () => fakeWin,
        getMainWindow: () => fakeWin
      })
      svc.startServer = async () => 'http://127.0.0.1:0'
      svc.ensureDiskWatch = () => {}
      svc.ensureReviewWatch = () => {}
      svc.script = async () => null
      svc.refreshReviewUiQuiet = async () => {}
      const view = {
        setBounds: () => {},
        setVisible: value => { visibleCalls.push(Boolean(value)) }
      }
      svc.entry = {
        view, current: { bongProjectId: 7, root: dir }, visible: true, loaded: true,
        bounds: { x: 57, y: 0, width: 1323, height: 868 }, layout: 'split'
      }
      svc.syncVisibility(svc.entry)
      assert.equal(visibleCalls.at(-1), false, 'non-latex route must keep native TeXCraft view hidden')

      currentUrl = 'file:///app/index.html#/projects/7/latex?file=main.tex'
      svc.syncVisibility(svc.entry)
      assert.equal(visibleCalls.at(-1), true, 'matching project latex route allows native view')

      currentUrl = 'file:///app/index.html#/projects/8/latex'
      svc.show({ projectId: 7 })
      assert.equal(visibleCalls.at(-1), false, 'project 7 editor must not show while route is on project 8')

      svc.hide({ projectId: 999 })
      assert.equal(svc.entry.visible, false, 'hide with mismatched projectId still hides shared native view')
      assert.equal(visibleCalls.at(-1), false)

      // 在途 open（loadURL 未完成）期间用户切走触发 hide：open 完成后也不得重新 activate。
      svc.entry.visible = false
      svc.entry.loaded = false
      svc.entry.current = null
      svc.entry.contents = {
        isDestroyed: () => false,
        isLoading: () => false,
        loadURL: async () => { await loadGate; svc.entry.loaded = true },
        executeJavaScript: async () => null,
        send: () => {}
      }
      const pendingOpen = svc.open({ projectId: 7, sourceRoot: dir, file: '', bounds: { x: 57, y: 0, width: 1323, height: 868 } })
      await new Promise(resolve => setTimeout(resolve, 20))
      svc.hide()
      currentUrl = 'file:///app/index.html#/projects/7/chat'
      releaseLoad()
      await pendingOpen
      assert.equal(svc.entry.visible, false, 'open finishing after hide must not re-activate native view')
      assert.equal(visibleCalls.at(-1), false)
      svc.dispose?.()
    }

    // walkProject：广度优先 + 预算限制（根目录优先、边遍历边限量）+ 过滤 TeXCraft ProjectPath 不接受的路径（含 ':'）。
    const bigDir = path.join(tmp, 'big-tree')
    fs.mkdirSync(path.join(bigDir, 'sub'), { recursive: true })
    fs.writeFileSync(path.join(bigDir, 'main_v6.tex'), '\\documentclass{article}\n\\begin{document}Hi\\end{document}\n')
    fs.writeFileSync(path.join(bigDir, 'bad:name.tex'), '\\documentclass{article}\n')
    for (let i = 0; i < 1500; i++) fs.writeFileSync(path.join(bigDir, 'sub', `f${String(i).padStart(4, '0')}.tex`), 'x')
    const walkStart = Date.now()
    const walked = walkProject(bigDir, { maxFiles: 50, maxScan: 500 })
    assert.ok(Date.now() - walkStart < 2000, 'walkProject respects scan budget quickly')
    assert.ok(walked.some(f => f.path === 'main_v6.tex'), 'root tex included before subfolders')
    assert.ok(!walked.some(f => f.path.includes(':')), 'colon paths excluded for TeXCraft ProjectPath')
    assert.ok(walked.length <= 50, 'maxFiles respected')

    console.log('texcraft sync check passed')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
