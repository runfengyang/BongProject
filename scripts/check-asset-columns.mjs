import assert from 'node:assert/strict'
import { assetTypeLabel, buildAssetTree, findAssetNode, normalizeAssetBrowserState, pruneAssetHistory, sortAssetRows } from '../src/utils/asset-browser.mjs'

const rows = [
  { type: 'folder', name: 'z-folder', path: 'z-folder', modified_at: 5 },
  { type: 'file', name: 'notes.md', file: { name: 'notes.md', kind: 'paper', size: 10, modified_at: 2 } },
  { type: 'file', name: 'paper.pdf', file: { name: 'paper.pdf', kind: 'paper', size: 30, modified_at: 1 } },
  { type: 'file', name: 'panel.csv', file: { name: 'panel.csv', kind: 'data', size: 20, modified_at: 3 } }
]

assert.equal(assetTypeLabel(rows[1].file), 'Markdown')
assert.equal(assetTypeLabel(rows[3].file), 'CSV')
assert.deepEqual(sortAssetRows(rows, 'kind', 'asc').map(row => row.name), ['z-folder', 'panel.csv', 'notes.md', 'paper.pdf'])
assert.deepEqual(sortAssetRows(rows, 'name', 'asc').map(row => row.name), ['notes.md', 'panel.csv', 'paper.pdf', 'z-folder'])
assert.deepEqual(sortAssetRows(rows, 'size', 'desc').map(row => row.name), ['paper.pdf', 'panel.csv', 'notes.md', 'z-folder'])
assert.deepEqual(sortAssetRows(rows, 'modified', 'asc').map(row => row.name), ['paper.pdf', 'notes.md', 'panel.csv', 'z-folder'])
const tree = buildAssetTree([{ id: 1, name: 'src', kind: 'directory' }], [], [{ source_id: 1, path: 'nested/deep', name: 'deep', modified_at: 12345 }])
assert.equal(findAssetNode(tree, 1, 'nested').modified_at, 0)
assert.equal(findAssetNode(tree, 1, 'nested/deep').modified_at, 12345)
assert.deepEqual(normalizeAssetBrowserState({ favorites: ['folder:3:', 'folder:4:paper', 'folder:1:..'] }).favorites, ['folder:3:', 'folder:4:paper'])
assert.deepEqual(normalizeAssetBrowserState({ favorites: ['local-dir:/tmp/folder', 'local-file:/tmp/a.txt', 'local-dir:relative', 'local-file:/tmp/x\0y'] }).favorites, ['local-dir:/tmp/folder', 'local-file:/tmp/a.txt'])
assert.deepEqual(pruneAssetHistory([{ localPath: '/tmp' }, { sourceId: 99, path: '' }], []), [{ localPath: '/tmp' }])
console.log('asset columns check passed')
