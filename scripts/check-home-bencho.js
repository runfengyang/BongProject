const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8')

test('explore token bars replay whenever the parent enters explore', () => {
  const overview = read('src/views/ProjectOverviewView.vue')
  const explore = read('src/views/ExploreView.vue')
  assert.match(overview, /watch\(view,/)
  assert.match(overview, /replayTokenMotion/)
  assert.match(explore, /const tokenMotionKey = ref\(0\)/)
  assert.match(explore, /<tbody :key="tokenMotionKey">/)
  assert.match(explore, /replayTokenMotion/)
})

test('overview primary buttons derive light colors from the current theme', () => {
  for (const file of ['src/views/ProjectOverviewView.vue', 'src/views/ExploreView.vue']) {
    const source = read(file)
    assert.match(source, /--bp-primary-bg:/)
    assert.match(source, /--bp-primary-hover:/)
    assert.match(source, /--bp-primary-text:/)
    assert.match(source, /var\(--bm-accent-blue\)/)
  }
})

test('archive icons are valid and unique per assignment', async () => {
  const { ARCHIVE_ICON_POOL, assignArchiveIcons } = await import('../src/utils/archive-icons.mjs')
  const keys = ['kimi', 'codex', 'hermes', 'opencode']
  const assigned = assignArchiveIcons(keys, () => 0.42)
  assert.deepEqual(Object.keys(assigned).sort(), [...keys].sort())
  assert.equal(new Set(Object.values(assigned)).size, keys.length)
  for (const icon of Object.values(assigned)) assert.ok(ARCHIVE_ICON_POOL.includes(icon))
})

test('split (dual-page) view persists per project across restart', () => {
  const source = read('src/views/ProjectWorkspaceView.vue')
  assert.match(source, /bongproject:workspace-split:/)
  assert.match(source, /function saveSplitState/)
  assert.match(source, /function restoreSplitState/)
  assert.match(source, /restoreSplitState\(\)/)
})

test('notes primary buttons follow the theme instead of hard-coded black', () => {
  const source = read('src/views/NotesView.vue')
  assert.match(source, /--np-primary-bg:/)
  assert.match(source, /var\(--bm-accent-blue\)/)
  assert.doesNotMatch(source, /\.note-btn\.is-primary \{[^}]*background: var\(--np-ink\)/)
})

test('archive ring has hover but no client filtering or source footnote', () => {
  const source = read('src/components/QuotaPanel.vue')
  assert.doesNotMatch(source, /@select="selectArchiveClient"/)
  assert.doesNotMatch(source, /selectedArchiveClient/)
  assert.doesNotMatch(source, /bp-archive-note/)
  assert.match(source, /archiveHover/)
  assert.match(source, /archiveRange/)
})

test('home submission card hides duplicate top filter when flipped to list', () => {
  const card = read('src/components/SubmissionCard.vue')
  assert.match(card, /<div v-if="!flipped" class="top-seg" role="tablist" aria-label="投稿状态筛选">/)
  assert.match(card, /<div class="top-seg back-seg" role="tablist" aria-label="列表状态筛选">/)
})
