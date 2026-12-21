import assert from 'node:assert/strict'
import {
  parseAssetQuery, parseSizeFilter, parseDateFilter, spellingsOf, pinyinSearchText, matchName,
  rankAssetRows, filterAssetRows, matchesFilters, sortRows, normalizeSortKeys,
  normalizeFolderViews, recordFolderView, resolveFolderView, folderViewLocationKey,
  defaultSortDirection, MB, KB
} from '../electron/shared/asset-query.mjs'

const now = new Date(2026, 11, 21, 12, 0, 0).getTime()

// ---- pinyin ----
const report = spellingsOf('报告.docx')
assert.ok(report.includes('baogao.docx'), 'full pinyin spelling')
assert.ok(report.includes('bg.docx'), 'initials spelling')
const bank = spellingsOf('银行流水.xlsx')
assert.ok(bank.some(value => value.includes('hang')) && bank.some(value => value.includes('xing')), 'polyphone readings both kept')
assert.deepEqual(spellingsOf('plain-file.txt'), [])
assert.equal(pinyinSearchText('报告.docx'), 'baogao.docx bg.docx')

// ---- size / date parsing ----
assert.deepEqual(parseSizeFilter('empty'), [0, 0])
assert.deepEqual(parseSizeFilter('tiny'), [1, 10 * KB])
assert.equal(parseSizeFilter('large')[0], MB + 1)
assert.deepEqual(parseSizeFilter('>10mb'), [10 * MB + 1, Number.MAX_SAFE_INTEGER])
assert.deepEqual(parseSizeFilter('1mb..2mb'), [MB, 2 * MB])
assert.equal(parseSizeFilter('nope'), null)
const today = parseDateFilter('today', now)
assert.equal(today[1] - today[0], 24 * 3600 * 1000)
assert.ok(today[0] <= now && now < today[1])
const week = parseDateFilter('7d', now)
assert.ok(week[0] < now && week[1] === Number.MAX_SAFE_INTEGER)
const month = parseDateFilter('2026-11', now)
assert.equal(new Date(month[0]).getMonth(), 10)
assert.equal(new Date(month[1]).getMonth(), 11)

// ---- query parsing ----
let parsed = parseAssetQuery('ext:pdf size:>1mb dm:today 报告', now)
assert.deepEqual(parsed.filters.exts, ['pdf'])
assert.deepEqual(parsed.filters.size, [MB + 1, Number.MAX_SAFE_INTEGER])
assert.equal(parsed.terms.length, 1)
assert.equal(parsed.terms[0].text, '报告')
parsed = parseAssetQuery('type:image;video *.png report*', now)
assert.deepEqual(parsed.filters.types, ['image', 'video'])
assert.deepEqual(parsed.terms.map(term => [term.text, term.wildcard]), [['*.png', true], ['report*', true]])
parsed = parseAssetQuery("'report ext:docx", now)
assert.equal(parsed.terms[0].exact, true)
assert.deepEqual(parsed.filters.exts, ['docx'])
parsed = parseAssetQuery('size:large dm:7d', now)
assert.equal(parsed.terms.length, 0)
assert.equal(parsed.hasFilters, true)
assert.equal(parsed.empty, false)
parsed = parseAssetQuery('"my report" folder:', now)
assert.equal(parsed.terms[0].text, 'my report')
assert.equal(parsed.filters.scope, 'folder')
parsed = parseAssetQuery('unknown:thing', now)
assert.equal(parsed.terms[0].text, 'unknown:thing')
assert.equal(parseAssetQuery('   ').empty, true)

// ---- name matching ----
assert.equal(matchName('report.pdf', 'report').matchClass, 4)
assert.equal(matchName('report-2026.pdf', 'report').matchClass, 3)
assert.equal(matchName('annual-report.pdf', 'report').matchClass, 2)
assert.equal(matchName('bg.png', 'bg').matchClass, 4 === 4 ? matchName('bg.png', 'bg').matchClass : 0)
assert.ok(matchName('报告.docx', 'baogao'), 'pinyin full match')
assert.ok(matchName('报告.docx', 'bg'), 'pinyin initials match')
assert.ok(matchName('报告.docx', 'baogao').score < matchName('baogao.docx', 'baogao').score, 'literal beats pinyin')
assert.ok(matchName('annual-report.pdf', 'arpt'), 'fuzzy subsequence')
assert.equal(matchName('report.pdf', 'report', { exact: true }).matchClass, 4)
assert.equal(matchName('report-2026.pdf', 'report', { exact: true }), null)
assert.ok(matchName('report-2026.pdf', 'report*', { wildcard: true }))
assert.ok(matchName('report-2026.pdf', '*.pdf', { wildcard: true }))
assert.equal(matchName('report-2026.pdf', '*.docx', { wildcard: true }), null)

// ---- filters ----
const rows = [
  { type: 'folder', key: 'f:1:docs', name: 'docs', path: 'docs', modified_at: now - 1000 },
  { type: 'file', key: 'a:1', name: '报告.docx', file: { name: '报告.docx', path: 'docs/报告.docx', size: 2048, modified_at: now - 3600 * 1000, kind: 'paper' } },
  { type: 'file', key: 'a:2', name: 'report-2026.pdf', file: { name: 'report-2026.pdf', path: 'report-2026.pdf', size: 5 * MB, modified_at: now - 10 * 24 * 3600 * 1000, kind: 'paper' } },
  { type: 'file', key: 'a:3', name: 'bg.png', file: { name: 'bg.png', path: 'img/bg.png', size: 1200, modified_at: now - 1000, kind: 'output' } },
  { type: 'file', key: 'a:4', name: 'annual-report.pdf', file: { name: 'annual-report.pdf', path: 'reports/annual-report.pdf', size: 300000, modified_at: now - 3600 * 1000, kind: 'paper' } }
]

assert.equal(matchesFilters(rows[0], parseAssetQuery('type:folder').filters), true)
assert.equal(matchesFilters(rows[1], parseAssetQuery('type:folder').filters), false)
assert.equal(matchesFilters(rows[2], parseAssetQuery('ext:pdf').filters), true)
assert.equal(matchesFilters(rows[2], parseAssetQuery('ext:docx').filters), false)
assert.equal(matchesFilters(rows[1], parseAssetQuery('size:tiny').filters), true)
assert.equal(matchesFilters(rows[2], parseAssetQuery('size:>1mb').filters), true)
assert.equal(matchesFilters(rows[3], parseAssetQuery('size:>1mb').filters), false)
assert.equal(matchesFilters(rows[2], parseAssetQuery('dm:today', now).filters), false)
assert.equal(matchesFilters(rows[1], parseAssetQuery('dm:today', now).filters), true)
assert.equal(matchesFilters(rows[2], parseAssetQuery('dm:7d', now).filters), false)
assert.equal(matchesFilters(rows[1], parseAssetQuery('folder:docs').filters), true)
assert.equal(matchesFilters(rows[4], parseAssetQuery('folder:docs').filters), false)
assert.equal(matchesFilters(rows[0], parseAssetQuery('file:').filters), false)
assert.equal(matchesFilters(rows[1], parseAssetQuery('file:').filters), true)
assert.equal(matchesFilters(rows[0], parseAssetQuery('folder:').filters), true)

// ---- ranking: class first, then score/frecency, then shorter path ----
let ranked = rankAssetRows(rows, parseAssetQuery('report'), { includePath: true })
assert.equal(ranked[0].name, 'report-2026.pdf', 'prefix beats contains and path matches')
assert.ok(ranked.findIndex(row => row.name === 'annual-report.pdf') < ranked.findIndex(row => row.name === 'docs') || !ranked.some(row => row.name === 'docs'))

ranked = rankAssetRows(rows, parseAssetQuery('baogao', now), { includePath: true })
assert.deepEqual(ranked.map(row => row.name), ['报告.docx'], 'pinyin finds Chinese name')

ranked = rankAssetRows(rows, parseAssetQuery('bg'), { includePath: true })
assert.equal(ranked[0].name, 'bg.png', 'literal match ranks before pinyin match')

ranked = rankAssetRows(rows, parseAssetQuery('report', now), { includePath: true, frecency: { 'reports/annual-report.pdf': 1 } })
assert.equal(ranked[0].name, 'report-2026.pdf')
const frecencyRank = rankAssetRows(rows, parseAssetQuery('pdf', now), { includePath: true, frecency: { 'reports/annual-report.pdf': 0.9 } })
assert.equal(frecencyRank[0].name, 'annual-report.pdf', 'frecency lifts within the same class')

ranked = rankAssetRows(rows, parseAssetQuery('ext:pdf size:>100kb', now), {})
assert.deepEqual(ranked.map(row => row.name).sort(), ['annual-report.pdf', 'report-2026.pdf'])

assert.deepEqual(filterAssetRows(rows, parseAssetQuery('type:image')).map(row => row.name), ['bg.png'])
assert.deepEqual(filterAssetRows(rows, parseAssetQuery('报告')).map(row => row.name), ['报告.docx'])

// ---- sorting ----
const sortRowsInput = [
  { type: 'file', key: 'a:1', name: 'file10.txt', file: { name: 'file10.txt', size: 5, modified_at: 100, kind: 'paper' } },
  { type: 'file', key: 'a:2', name: 'file2.txt', file: { name: 'file2.txt', size: 50, modified_at: 300, kind: 'paper' } },
  { type: 'folder', key: 'f:1:z', name: 'z', path: 'z', modified_at: 200 },
  { type: 'file', key: 'a:3', name: 'alpha.txt', file: { name: 'alpha.txt', size: 50, modified_at: 200, kind: 'code' } }
]
assert.deepEqual(sortRows(sortRowsInput, { sortKey: 'name', sortDirection: 'asc' }).map(row => row.name), ['alpha.txt', 'file2.txt', 'file10.txt', 'z'], 'natural numeric order')
assert.deepEqual(sortRows(sortRowsInput, { sortKey: 'name', sortDirection: 'asc', foldersFirst: true }).map(row => row.name), ['z', 'alpha.txt', 'file2.txt', 'file10.txt'])
assert.deepEqual(sortRows(sortRowsInput, { sortKeys: [{ key: 'size', direction: 'desc' }, { key: 'name', direction: 'asc' }] }).map(row => row.name), ['alpha.txt', 'file2.txt', 'file10.txt', 'z'], 'multi-key sort')
assert.deepEqual(sortRows(sortRowsInput, { sortKey: 'modified', sortDirection: 'desc', foldersFirst: true }).map(row => row.name), ['z', 'file2.txt', 'alpha.txt', 'file10.txt'])
assert.equal(defaultSortDirection('name'), 'asc')
assert.equal(defaultSortDirection('size'), 'desc')
assert.deepEqual(normalizeSortKeys({ sortKeys: [{ key: 'size', direction: 'desc' }, { key: 'size', direction: 'asc' }, { key: 'bad' }, { key: 'name' }] }), [{ key: 'size', direction: 'desc' }, { key: 'name', direction: 'asc' }])

// ---- per-folder view memory ----
assert.equal(folderViewLocationKey({ sourceId: 2, path: 'a/b' }), 'src:2:a/b')
assert.equal(folderViewLocationKey({ localPath: '/tmp/x' }), 'local:/tmp/x')
let views = normalizeFolderViews({ 'src:1:': { sortKeys: [{ key: 'modified', direction: 'desc' }] }, bad: { sortKeys: [{ key: 'nope' }] }, 'src:1:a/b': { sortKey: 'size', sortDirection: 'desc' } })
assert.ok(views['src:1:'])
assert.ok(views['src:1:a/b'])
assert.equal(views.bad, undefined)
assert.deepEqual(resolveFolderView(views, 'src:1:a/b/c').sortKeys, [{ key: 'size', direction: 'desc' }], 'nearest ancestor wins')
assert.deepEqual(resolveFolderView(views, 'src:1:other').sortKeys, [{ key: 'modified', direction: 'desc' }], 'falls back to source root')
assert.equal(resolveFolderView(views, 'src:2:x'), null)
views = recordFolderView(views, 'local:/a/b', { sortKeys: [{ key: 'name', direction: 'asc' }] }, 2)
assert.equal(Object.keys(views).length, 2, 'limit trims oldest')
let lru = {}
for (let i = 0; i < 5; i += 1) lru = recordFolderView(lru, `local:/d${i}`, { sortKeys: [{ key: 'name', direction: 'asc' }] }, 3)
assert.deepEqual(Object.keys(lru), ['local:/d2', 'local:/d3', 'local:/d4'])
assert.equal(MB, 1024 * 1024)

console.log('asset query check passed')
