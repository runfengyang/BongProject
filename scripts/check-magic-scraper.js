const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { Client } = require('@modelcontextprotocol/sdk/client/index.js')
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js')
const { ensureMagicScraperEnv, magicScraperMcpServer, MAGIC_SCRAPER_REF } = require('../electron/services/magic-scraper-service')
const { OpenCodeKernelService } = require('../electron/services/opencode-kernel-service')

;(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bong-ms-check-'))
  try {
    const entry = ensureMagicScraperEnv({ userData: path.join(tmp, 'user-data') })
    assert.ok(entry && entry.command[1] === '--compact')
    assert.equal(entry.environment.MAGIC_SCRAPER_DATA_DIR, path.join(tmp, 'user-data', 'magic-scraper'))

    const kernel = new OpenCodeKernelService({
      profileDir: path.join(tmp, 'profile'),
      extraMcpServers: { 'magic-scraper': entry }
    })
    const config = { mcp: { custom: { type: 'local', command: ['true'] } } }
    assert.equal(kernel.ensureMcpConfig(config), true)
    assert.equal(kernel.ensureMcpConfig(config), false)
    assert.ok(config.mcp['magic-scraper'].command[0].endsWith('magic-scraper-mcp'))
    assert.deepEqual(config.mcp.custom.command, ['true'])
    kernel.dispose()

    const client = new Client({ name: 'bongproject-ms-check', version: '1' })
    await client.connect(new StdioClientTransport({
      command: entry.command[0],
      args: entry.command.slice(1),
      env: { ...process.env, ...entry.environment },
      stderr: 'pipe'
    }))
    try {
      const tools = await client.listTools()
      for (const name of ['scrape', 'scrape_batch', 'read_result', 'collect_site', 'collection_job', 'find_tools', 'run_tool']) {
        assert.ok(tools.tools.some(tool => tool.name === name), `missing compact tool ${name}`)
      }
    } finally {
      await client.close()
    }
    fs.rmSync(tmp, { recursive: true, force: true })
    console.log('magic-scraper check passed')
  } catch (error) {
    fs.rmSync(tmp, { recursive: true, force: true })
    throw error
  }
})().catch(error => {
  console.error(error)
  process.exitCode = 1
})
