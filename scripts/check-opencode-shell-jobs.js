const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Database = require('better-sqlite3')
const { OpenCodeKernelService } = require('../electron/services/opencode-kernel-service')

async function startKernel(profileDir) {
  const kernel = new OpenCodeKernelService({ profileDir, mediaDir: path.join(profileDir, 'media') })
  const status = await kernel.status(true)
  assert.equal(status.connected, true, 'opencode server starts')
  return kernel
}

async function stopKernel(kernel) {
  kernel.dispose()
  await new Promise(resolve => setTimeout(resolve, 300))
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bong-oc-shell-jobs-'))
  const profileDir = path.join(tmp, 'profile')
  let kernel = await startKernel(profileDir)
  await stopKernel(kernel)

  const dbPath = path.join(profileDir, 'data', 'opencode', 'opencode.db')
  const seed = new Database(dbPath)
  const now = Date.now()
  seed.prepare("INSERT INTO project (id, worktree, time_created, time_updated, sandboxes) VALUES ('p1', '/tmp', ?, ?, '[]')").run(now, now)
  seed.prepare("INSERT INTO session_v2 (id, project_id, slug, directory, title, version, time_created, time_updated) VALUES ('ses_stale', 'p1', 's', '/tmp', 't', '1', ?, ?)").run(now, now)
  const insertJob = seed.prepare("INSERT INTO job (notification_id, id, session_id, kind, title, status, recovery, time_created, time_updated) VALUES (?, ?, 'ses_stale', 'shell', ?, 'running', '{}', ?, ?)")
  insertJob.run('n1', 'sh_orphan_list', 'orphan listed', now, now)
  insertJob.run('n2', 'sh_orphan_stop', 'orphan stopped', now, now)
  seed.close()

  // Restart so the server loads the leftover 'running' rows from the previous process.
  kernel = await startKernel(profileDir)
  kernel.subscriptions.set('ses_stale', new Set(['main']))
  const frames = []
  kernel.onEvent = (sessionId, frame) => frames.push({ sessionId, frame })
  const check = new Database(dbPath, { readonly: true })
  const statusOf = id => check.prepare('SELECT status FROM job WHERE id = ?').get(id)?.status

  assert.equal(statusOf('sh_orphan_list'), 'running')
  const running = await kernel.listRunningShellJobs('ses_stale')
  assert.equal(running.length, 0, 'orphan shell job (unknown to this server) is not listed as running')
  assert.equal(statusOf('sh_orphan_list'), 'cancelled', 'orphan row is marked cancelled in the job table')

  await kernel.taskCommand('task.stop', { sessionId: 'ses_stale', taskId: 'sh_orphan_stop' })
  assert.equal(statusOf('sh_orphan_stop'), 'cancelled', 'stop on an orphan task marks it cancelled')
  const taskFrame = frames.map(item => item.frame).filter(frame => frame.type === 'task' && frame.task_id === 'sh_orphan_stop').pop()
  assert.ok(taskFrame, 'task frame emitted')
  assert.equal(taskFrame.status, 'ended', 'UI receives an ended task frame so the row disappears')

  check.close()
  await stopKernel(kernel)
  fs.rmSync(tmp, { recursive: true, force: true })
  console.log('opencode shell jobs check passed')
  process.exit(0)
}

main().catch(error => { console.error(error); process.exit(1) })
