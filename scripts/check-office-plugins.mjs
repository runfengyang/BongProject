import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { HubCapabilitiesService } = require('../electron/services/hub-capabilities-service.js')

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
const sourceDir = path.join(repoRoot, 'bundled-plugins', 'office')
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-office-check-'))

function runProcess(file, args, opts = {}) {
  return new Promise(resolve => {
    const child = spawn(file, args, { ...opts, stdio: ['pipe', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    child.stdout.on('data', d => { out += d })
    child.stderr.on('data', d => { err += d })
    child.on('error', e => resolve({ code: 1, out, err: String(e) }))
    child.on('close', code => resolve({ code, out, err }))
    if (opts.input !== undefined) {
      child.stdin.write(opts.input)
      child.stdin.end()
    } else child.stdin.end()
  })
}

async function mcpExchange(python, scriptArgs, requests, extraEnv = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(python, scriptArgs, { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, ...extraEnv } })
    let buf = ''
    let errBuf = ''
    const results = new Map()
    const expectedIds = new Set(requests.filter(r => r.id !== undefined).map(r => r.id))
    let settled = false
    const finish = err => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try { child.stdin.end() } catch {}
      try { child.kill('SIGKILL') } catch {}
      if (err) reject(err)
      else resolve(results)
    }
    const timer = setTimeout(() => finish(new Error('MCP timeout, got ids: ' + [...results.keys()].join(',') + ' stderr: ' + errBuf.slice(-400))), 90000)
    child.stderr.on('data', d => { errBuf += d })
    child.stdout.on('data', d => {
      buf += d.toString('utf8')
      let idx = buf.indexOf('\n')
      while (idx !== -1) {
        const line = buf.slice(0, idx).trim()
        buf = buf.slice(idx + 1)
        if (line) {
          try {
            const msg = JSON.parse(line)
            if (msg.id !== undefined) results.set(msg.id, msg)
          } catch { /* ignore */ }
        }
        idx = buf.indexOf('\n')
      }
      if ([...expectedIds].every(id => results.has(id))) finish(null)
    })
    child.on('error', e => finish(e))
    child.on('close', () => { if (!settled) { if ([...expectedIds].every(id => results.has(id))) finish(null); else finish(new Error('MCP early exit: ' + errBuf.slice(-400))) } })
    child.stdin.write(requests.map(r => JSON.stringify(r)).join('\n') + '\n')
  })
}

async function main() {
  try {
    const service = new HubCapabilitiesService({ userData, kernel: null })
    const res = service.ensureBuiltinOfficePlugins({ sourceDir })
    assert.equal(res.ok, true)
    assert.equal(res.plugins.length, 6)
    assert.ok(fs.existsSync(res.slidesBin), 'kimi-slides 二进制已落到隔离插件目录')
    const config = JSON.parse(fs.readFileSync(path.join(service.workspaceDir, 'opencode.json'), 'utf8'))
    assert.equal(config.plugins.length, 6, '大总管 workspace 插件配置写入 6 个内置插件')

    const envOk = await service.officeEnvPromise
    assert.equal(envOk, true, 'office venv + Outlook npm 运行时 + kdocs-cli 安装全部成功: ' + JSON.stringify(service.officeRuntimeStatus))
    assert.deepEqual(service.officeRuntimeStatus, { venvOk: true, outlookOk: true, kdocsOk: true })
    const py = service.officePythonBin()
    assert.ok(fs.existsSync(py))

    // Word / Excel / PDF 核心脚本冒烟
    const wordScript = path.join(service.officePluginsRoot(), 'kimi-word', 'skills', 'kimi-word', 'scripts', 'docx.py')
    const wordHelp = await runProcess(py, [wordScript, '--help'])
    assert.equal(wordHelp.code, 0, 'word docx.py --help 通过: ' + (wordHelp.err || '').slice(0, 300))

    const xlsxMake = await runProcess(py, ['-c', `import openpyxl; wb=openpyxl.Workbook(); ws=wb.active; ws['A1']=2; ws['A2']=3; ws['A3']='=SUM(A1:A2)'; wb.save(${JSON.stringify(path.join(userData, 't.xlsx'))})`])
    assert.equal(xlsxMake.code, 0)
    const xlsxGate = path.join(service.officePluginsRoot(), 'kimi-excel', 'skills', 'kimi-excel', 'scripts', 'xlsx_tools.py')
    const xlsxVerify = await runProcess(py, [xlsxGate, 'verify', path.join(userData, 't.xlsx')])
    assert.equal(xlsxVerify.code, 0, 'excel xlsx_tools.py verify 可运行: ' + (xlsxVerify.err || '').slice(0, 300))

    const pdfScript = path.join(service.officePluginsRoot(), 'kimi-pdf', 'skills', 'kimi-pdf', 'scripts', 'pdf.py')
    const pdfHelp = await runProcess(py, [pdfScript, '--help'])
    assert.equal(pdfHelp.code, 0, 'pdf.py --help 通过: ' + (pdfHelp.err || '').slice(0, 300))

    // PPT MCP stdio 真调用：tools/list + ppt_create + ppt_outline + ppt_edit + ppt_render
    const mcpPy = path.join(service.officePluginsRoot(), 'kimi-ppt', 'mcp_server.py')
    const slidesBin = res.slidesBin
    const deckPath = path.join(userData, 'test-deck.pptx')
    const reqs = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'check', version: '1' } } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'ppt_create', arguments: { output: deckPath, title: '期权波动率专题', theme: { primary: '#1F4E79', accent: '#2E86DE' }, slides: [
        { layout: 'title', title: '期权波动率专题', subtitle: '内置插件离线生成测试' },
        { layout: 'content', title: '核心结论', bullets: ['隐含波动率曲面存在明显偏斜', { text: '期限结构反映风险溢价', level: 1 }, '用表格核对数据'], takeaway: '先看曲面再看期限结构' },
        { layout: 'table', title: '样本参数对照', headers: ['品种', 'IV', 'Skew'], rows: [['ETF期权', '18.5%', '-2.1'], ['股指期权', '19.2%', '-1.8']] },
        { layout: 'two_col', title: '双栏对比', left: { title: '策略A', bullets: ['低买高卖', '对冲尾部'] }, right: { title: '策略B', bullets: ['动态Delta', '控制保证金'] } }
      ] } } },
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'ppt_outline', arguments: { path: deckPath } } }
    ]
    const results = await mcpExchange(py, [mcpPy, '--dir', path.join(service.officePluginsRoot(), 'kimi-ppt'), '--slides-bin', slidesBin], reqs)
    assert.ok(results.get(1)?.result?.serverInfo?.name === 'kimi-ppt', 'MCP initialize 通过')
    assert.equal(results.get(2)?.result?.tools?.length, 4, 'MCP tools/list 返回 4 个工具')
    assert.equal(results.get(3).result.isError, false, 'ppt_create 成功时 MCP isError 必须为 false（OpenCode Code Mode 依此判定成败）')
    assert.equal(results.get(4)?.result?.isError, false, 'ppt_outline 成功时 isError 也必须为 false')
    const failExchange = await mcpExchange(py, [mcpPy, '--dir', path.join(service.officePluginsRoot(), 'kimi-ppt')], [
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ppt_outline', arguments: { path: '/nonexistent/no-such.pptx' } } }
    ])
    assert.equal(failExchange.get(1)?.result?.isError, true, '工具异常时 isError 必须为 true')
    const createRes = JSON.parse(results.get(3).result.content[0].text)
    assert.equal(createRes.ok, true, 'ppt_create 成功: ' + JSON.stringify(createRes))
    assert.equal(createRes.slides, 4)
    assert.ok(fs.existsSync(deckPath) && fs.statSync(deckPath).size > 10000)
    const outlineRes = JSON.parse(results.get(4).result.content[0].text)
    assert.equal(outlineRes.ok, true, 'ppt_outline 成功')
    assert.match(outlineRes.text, /期权波动率专题/)

    // CLI 模式调用 ppt_edit + ppt_render
    const editRes = await runProcess(py, [mcpPy, '--dir', path.join(service.officePluginsRoot(), 'kimi-ppt'), '--call', 'ppt_edit', '--json', JSON.stringify({ path: deckPath, ops: [{ slide: 1, find: '期权波动率专题', replace: '期权曲面精修报告' }] })])
    assert.equal(editRes.code, 0, 'ppt_edit CLI 通过: ' + editRes.out + editRes.err)
    const renderRes = await runProcess(py, [mcpPy, '--dir', path.join(service.officePluginsRoot(), 'kimi-ppt'), '--call', 'ppt_render', '--json', JSON.stringify({ path: deckPath, pages: '1-4', out_dir: path.join(userData, 'preview') })], { timeout: 60000 })
    assert.equal(renderRes.code, 0, 'ppt_render CLI 通过: ' + renderRes.out + renderRes.err)
    const renderJson = JSON.parse(renderRes.out.trim())
    assert.equal(renderJson.count, 4)
    for (const p of renderJson.images) assert.ok(fs.existsSync(p) && fs.statSync(p).size > 1000)

    // pluginsOverview 显示友好名称 + ready 状态
    const targetDirs = res.plugins
    service.kernel = {
      apiData: async (method, url) => {
        if (url === '/api/plugin') return targetDirs.map(d => {
          const pkg = JSON.parse(fs.readFileSync(path.join(d, 'package.json'), 'utf8'))
          return { id: pkg.name, source: { type: 'local', path: d }, state: { status: 'active' }, features: { server: true } }
        })
        if (url === '/api/mcp') return [{ name: 'kimi-ppt', status: { status: 'connected' } }, { name: 'outlook', status: { status: 'connected' } }]
        return []
      }
    }
    const ov = await service.pluginsOverview()
    const labels = ov.plugins.filter(p => p.builtinOffice).map(p => p.label).sort()
    assert.deepEqual(labels, ['Excel', 'PDF', 'PPT', 'Word', 'WPS云文档', 'Outlook'].sort(), '内置办公插件 label 为友好名称')
    assert.ok(ov.plugins.filter(p => p.builtinOffice).every(p => p.ready === true && !p.statusError), '4 个内置办公插件均 ready 且无错误: ' + JSON.stringify(ov.plugins.map(p => ({ l: p.label, r: p.ready, e: p.statusError }))))

    const keepDir = '/tmp/bp-office-verified'
    fs.rmSync(keepDir, { recursive: true, force: true })
    fs.mkdirSync(keepDir, { recursive: true })
    fs.copyFileSync(deckPath, path.join(keepDir, 'test-deck.pptx'))
    for (const p of renderJson.images) fs.copyFileSync(p, path.join(keepDir, path.basename(p)))
    // Outlook MCP stdio 真握手（未登录也应启动并暴露 login 工具）
    const olCfg = service.pluginMcpSpecsForDir(path.join(service.officePluginsRoot(), 'outlook'), JSON.parse(fs.readFileSync(path.join(service.officePluginsRoot(), 'outlook', 'package.json'), 'utf8'))).outlook
    const olHandshake = await mcpExchange(olCfg.command[0], [...olCfg.command.slice(1)], [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'check', version: '1' } } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' }
    ], olCfg.environment || {})
    const olTools = (olHandshake.get(2)?.result?.tools || []).map(t => t.name)
    assert.ok(olTools.includes('login') && olTools.length > 30, 'Outlook MCP 可启动并暴露 login 及大量邮件/日历工具: ' + olTools.slice(0, 8).join(','))

    console.log('office-plugins check passed:', { outlookTools: olTools.length, runtimeStatus: service.officeRuntimeStatus, previewCount: renderJson.count, labels })
    fs.rmSync(userData, { recursive: true, force: true })
  } catch (e) {
    console.error('office-plugins check failed (kept dir for debug):', userData)
    throw e
  }
}

main().catch(e => { console.error(e); process.exit(1) })
