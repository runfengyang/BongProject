const { LocalNotesService } = require('./local-notes-service')

const SYNC_STATUSES = ['未开始', '进行中', '已暂停', '已完成']
const SYNC_PRIORITIES = ['高', '中', '低']
const SYNC_FIELDS = ['name', 'description', 'status', 'priority', 'start_date', 'due_date', 'overview', 'progress']

function syncDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null
}

function syncFields(row) {
  return {
    name: String(row?.name ?? '').trim().slice(0, 120),
    description: String(row?.description ?? '').trim().slice(0, 2000),
    status: SYNC_STATUSES.includes(row?.status) ? row.status : '未开始',
    priority: SYNC_PRIORITIES.includes(row?.priority) ? row.priority : '中',
    start_date: syncDate(row?.start_date),
    due_date: syncDate(row?.due_date),
    overview: String(row?.overview ?? '').slice(0, 50000),
    progress: String(row?.progress ?? '').slice(0, 50000)
  }
}

function remoteUpdatedAt(value) {
  if (!value) return 0
  const text = String(value)
  const parsed = Date.parse(text.includes('T') ? text : `${text.replace(' ', 'T')}Z`)
  return Number.isFinite(parsed) ? parsed : 0
}

const sameSyncFields = (local, remote) => SYNC_FIELDS.every(key => String(local?.[key] ?? '') === String(remote?.[key] ?? ''))
const isExploring = project => project?.status === '探索中' || project?.explore_state === 'exploring'

// 项目关联 BongMaster 后，便签统一读写 BongMaster；把仍在 local_notes 里的便签补迁过去再清掉本地副本。
function migrateProjectNotes(database, bongmaster, project) {
  const remoteId = Number(project?.bongmaster_id)
  if (!Number.isSafeInteger(remoteId) || remoteId <= 0) return 0
  const localNotes = new LocalNotesService(database.db)
  const notes = localNotes.listNotes(project.id)
  if (!notes.length) return 0
  const categories = localNotes.listCategories(project.id)
  for (const name of categories) bongmaster.ensureCategory(name)
  bongmaster.importNotes(remoteId, notes)
  database.db.prepare('DELETE FROM local_notes WHERE project_id = ? AND deleted_at IS NULL').run(project.id)
  database.db.prepare('DELETE FROM local_note_categories WHERE project_id = ?').run(project.id)
  return notes.length
}

function syncProjects(database, bongmaster) {
  const remoteRows = bongmaster.listProjectsForSync()
  const remoteById = new Map(remoteRows.map(row => [Number(row.id), row]))
  const localProjects = database.listProjects()
  const localByRemote = new Map()
  for (const project of localProjects) {
    if (Number.isInteger(project.bongmaster_id)) localByRemote.set(project.bongmaster_id, project)
  }
  let pulledNew = 0
  let pulledUpdated = 0
  let pushedNew = 0
  let pushedUpdated = 0
  let skippedExploring = 0
  let skipped = 0
  let notesMigrated = 0
  const countedExploring = new Set()

  for (const remote of remoteRows) {
    if (remote.status === '探索中') { skippedExploring += 1; continue }
    const local = localByRemote.get(Number(remote.id))
    if (!local) {
      if (database.importProjectRow(remote)) pulledNew += 1
      else skipped += 1
      continue
    }
    if (isExploring(local)) {
      if (!countedExploring.has(local.id)) { skippedExploring += 1; countedExploring.add(local.id) }
      continue
    }
    try { notesMigrated += migrateProjectNotes(database, bongmaster, local) } catch { /* 便签迁移失败不阻塞项目同步 */ }
    if (sameSyncFields(local, remote)) { skipped += 1; continue }
    if (remoteUpdatedAt(remote.updated_at) > Number(local.updated_at || 0)) {
      database.saveProject({ id: local.id, ...syncFields(remote) })
      pulledUpdated += 1
    } else {
      bongmaster.updateProject(remote.id, { ...syncFields(local), is_ongoing: Boolean(local.focus) })
      pushedUpdated += 1
    }
  }

  for (const local of localProjects) {
    if (isExploring(local)) {
      if (!countedExploring.has(local.id)) { skippedExploring += 1; countedExploring.add(local.id) }
      continue
    }
    if (local.bongmaster_id) {
      if (!remoteById.has(Number(local.bongmaster_id))) skipped += 1
      continue
    }
    try {
      const remoteId = bongmaster.insertProject({ ...syncFields(local), is_ongoing: Boolean(local.focus) })
      const linked = database.linkBongmasterProject(local.id, remoteId)
      pushedNew += 1
      try { notesMigrated += migrateProjectNotes(database, bongmaster, linked) } catch { /* 项目已推送，便签下次同步/打开时再迁移 */ }
    } catch {
      skipped += 1
    }
  }

  return {
    pulled: pulledNew + pulledUpdated,
    pulledNew,
    pulledUpdated,
    pushed: pushedNew + pushedUpdated,
    pushedNew,
    pushedUpdated,
    skippedExploring,
    skipped,
    notesMigrated
  }
}

module.exports = { syncProjects, migrateProjectNotes }
