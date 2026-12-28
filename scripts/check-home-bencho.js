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

test('submission status stamps have 5 distinct colors and larger designed pills', () => {
  const card = read('src/components/SubmissionCard.vue')
  const colors = ['is-admin', 'is-review', 'is-revise', 'is-accepted', 'is-rejected'].map(cls => {
    const m = card.match(new RegExp(`\\.bp-spine-scope \\.sp-stamp\\.${cls}\\{[^}]*--st-c:([^;\\s}]+)`))
    assert.ok(m, `${cls} must define --st-c`)
    return m[1]
  })
  assert.equal(new Set(colors).size, 5, '五种状态颜色互不相同（初审/外审/返修不再共用蓝色）')
  assert.match(card, /\.sp-stamp::before\{ content:''/)
  assert.match(card, /\.sp-stamp\{ --st-c:[^}]*font-size:11\.5px/)
})

test('carousel inner cards grow 15% while outer submission panel keeps original height', () => {
  const overview = read('src/views/ProjectOverviewView.vue')
  assert.match(overview, /\.bp-home-subs \{ position: absolute; inset-block: 0; inset-inline-end: 0; width: var\(--bp-subs-width\); min-width: 0; height: auto; \}/)
  assert.doesNotMatch(overview, /height: 115%/)
  const card = read('src/components/SubmissionCard.vue')
  assert.match(card, /\.car-slot \{ position: absolute; left: 50%; top: 50%; width: 176px; height: 226\.55px;/)
  assert.match(card, /display:flex;width:176px;height:226\.55px;overflow:hidden/)
  assert.match(card, /\.car-stage \{ position: relative; width: 100%; max-width: 384px; height: 239px;/)
})

test('mono theme desaturates reminder and habit icons to low saturation', () => {
  const css = read('src/styles/bongmaster.css')
  assert.match(css, /html\[data-theme='mono'\] \.rm-list-badge,[^}]*filter: saturate\(\.22\) !important/)
  assert.match(css, /html\[data-theme='mono'\] \.work-habit-icon,[^}]*filter: saturate\(\.2\) !important/)
})

test('hub AI landing uses 6 random doodle title variants', () => {
  const view = read('src/views/AiChatView.vue')
  assert.match(view, /const BONG_AI_TITLE_VARIANTS = \['03', '04', '06', '09', '3A', '3C'\]/)
  assert.match(view, /watch\(hubLanding, visible => \{ if \(visible\) pickBongTitleVariant\(\) \}, \{ immediate: true \}\)/)
  assert.doesNotMatch(view, /class="bp-hub-landing-word"/)
  for (const marker of ['d3-p1', 'bp-d4', 'bp-d6', 'd9-halftone', 'bongTitleVariant === \'3A\'', 'd="M8 31 277 3 228 110 25 99Z"']) {
    assert.ok(view.includes(marker), `title variant marker ${marker} present`)
  }
})
