const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Database = require('better-sqlite3')
const { BongMasterService } = require('../electron/services/bongmaster-service')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bong-events-'))
const bongPath = path.join(dir, 'database.db')
const bongDb = new Database(bongPath)
bongDb.exec(`
  CREATE TABLE desktop_notes (id INTEGER PRIMARY KEY);
  CREATE TABLE calendar_calendars (id INTEGER PRIMARY KEY, name TEXT, color TEXT, is_visible INTEGER DEFAULT 1, sort_order INTEGER DEFAULT 0);
  CREATE TABLE calendar_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    calendar_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    kind TEXT DEFAULT 'event',
    start_date DATE NOT NULL,
    end_date DATE NOT NULL,
    start_time TEXT,
    end_time TEXT,
    all_day BOOLEAN DEFAULT 0,
    location TEXT DEFAULT '',
    notes TEXT DEFAULT '',
    recurrence_type TEXT DEFAULT 'none',
    recurrence_value TEXT DEFAULT '',
    recurrence_end_date DATE,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  INSERT INTO calendar_calendars (id, name, color) VALUES (1, '日程', '#3b82f6');
`)
bongDb.close()

const bongmaster = new BongMasterService(bongPath)
try {
  const project = { name: '量化投资平台搭建' }
  const event = bongmaster.createEvent(
    { title: '和Aurelio 开会', start_date: '2026-12-22', end_date: '2026-12-22', calendar_id: 1, all_day: true },
    project
  )
  assert.equal(event.notes, '#量化投资平台搭建')
  assert.equal(bongmaster.listProjectEvents(project).length, 1)
  assert.equal(bongmaster.listProjectEvents({ name: '其他项目' }).length, 0)

  const tagged = bongmaster.createEvent(
    { title: '讨论', start_date: '2026-12-23', end_date: '2026-12-23', calendar_id: 1, notes: '已有备注 #量化投资平台搭建' },
    project
  )
  assert.equal(tagged.notes, '已有备注 #量化投资平台搭建')
  bongmaster.createEvent({ title: '无关日程', start_date: '2026-12-24', end_date: '2026-12-24', calendar_id: 1 })
  assert.equal(bongmaster.listProjectEvents(project).length, 2)
  console.log('bongmaster events check passed')
} finally {
  bongmaster.close()
  fs.rmSync(dir, { recursive: true, force: true })
}
