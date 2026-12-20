const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { ChromeImportService, buildBookmarkTree, treeFromFlat, mergeImportStates } = require('../electron/services/chrome-import-service')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bong-chrome-import-'))
fs.writeFileSync(path.join(dir, 'Bookmarks'), JSON.stringify({
  roots: {
    bookmark_bar: {
      children: [
        { type: 'url', name: 'A', url: 'https://a.example/' },
        {
          type: 'folder',
          name: 'Work',
          children: [
            { type: 'url', name: 'B', url: 'https://b.example/' },
            {
              type: 'folder',
              name: 'Deep',
              children: [{ type: 'url', name: 'C', url: 'javascript:alert(1)' }]
            }
          ]
        }
      ]
    },
    other: {
      children: [{ type: 'url', name: 'D', url: 'https://d.example/' }]
    }
  }
}))

const { flat, tree } = buildBookmarkTree(dir)
assert.equal(flat.length, 3)
assert.deepEqual(flat.map(item => item.name), ['A', 'B', 'D'])
assert.equal(flat[1].folder, '书签栏 / Work')
assert.equal(tree.length, 2)
assert.equal(tree[0].name, '书签栏')
assert.equal(tree[0].children[1].name, 'Work')
assert.equal(tree[0].children[1].children[0].name, 'B')

const rebuilt = treeFromFlat(flat)
assert.equal(rebuilt[0].children.length, 2)
assert.equal(rebuilt[0].children[1].name, 'Work')
assert.equal(rebuilt[0].children[1].children[0].name, 'B')

// Edge: same Bookmarks format, 收藏夹 labels, isolated state file and merged tree.
const edgeRoot = path.join(dir, 'edge-root')
fs.mkdirSync(path.join(edgeRoot, 'Default'), { recursive: true })
fs.writeFileSync(path.join(edgeRoot, 'Local State'), JSON.stringify({ profile: { info_cache: { Default: { name: 'Default' } } } }))
fs.writeFileSync(path.join(edgeRoot, 'Default', 'Bookmarks'), JSON.stringify({
  roots: {
    bookmark_bar: {
      children: [
        { type: 'url', name: 'E1', url: 'https://e1.example/' },
        { type: 'folder', name: '收藏夹', children: [{ type: 'url', name: 'E2', url: 'https://e2.example/' }] }
      ]
    },
    other: { children: [{ type: 'url', name: 'E3', url: 'https://e3.example/' }] }
  }
}))
const userData = path.join(dir, 'user-data')
const savedSettings = {}
const service = new ChromeImportService({
  userData,
  browser: 'edge',
  root: edgeRoot,
  settings: {
    get: () => ({ searchEngine: 'google', homepage: '', downloadDir: '', ...savedSettings }),
    save: patch => Object.assign(savedSettings, patch)
  }
})
const edgeProfiles = service.profiles()
assert.equal(edgeProfiles.restricted, false)
assert.equal(edgeProfiles.profiles.length, 1)
assert.equal(edgeProfiles.profiles[0].bookmarks, 3)
const edgeResult = service.importProfile(edgeProfiles.profiles[0].dir, { bookmarks: true, settings: false })
assert.equal(edgeResult.browser, 'Edge')
assert.equal(edgeResult.importedBookmarks, 3)
assert.equal(edgeResult.tree[0].name, '收藏夹栏')
assert.equal(edgeResult.bookmarks.find(item => item.name === 'E2').folder, '收藏夹栏 / 收藏夹')
assert.ok(fs.existsSync(path.join(userData, 'edge-import.json')), 'edge state should use its own file')
assert.ok(!fs.existsSync(path.join(userData, 'chrome-import.json')), 'edge import must not overwrite chrome state')
const edgeHtml = path.join(dir, 'edge-favorites.html')
fs.writeFileSync(edgeHtml, '<DL><DT><H3>收藏夹栏</H3><DL><DT><A HREF="https://edge.example/">Edge Bookmark</A></DL></DL>')
const fromHtml = service.importFromFile(edgeHtml)
assert.equal(fromHtml.profile, 'Edge 收藏夹导出')
assert.equal(fromHtml.importedBookmarks, 1)
const merged = mergeImportStates([
  { browser: 'Chrome', profile: 'Default', profileDir: '/chrome', bookmarks: flat, tree, importedAt: 1, syncedAt: 1 },
  { ...edgeResult }
])
assert.equal(merged.tree.length, 4)
assert.equal(merged.tree[0].name, 'Chrome · 书签栏')
assert.equal(merged.tree[2].name, 'Edge · 收藏夹栏')
assert.equal(merged.bookmarks.find(item => item.name === 'E2').folder, 'Edge · 收藏夹栏 / 收藏夹')
assert.deepEqual(merged.browsers, ['Chrome', 'Edge'])
assert.equal(mergeImportStates([edgeResult]).tree[0].name, '收藏夹栏', 'single browser keeps original root label')
assert.deepEqual(mergeImportStates([]).bookmarks, [])
service.dispose()

fs.rmSync(dir, { recursive: true, force: true })
console.log('chrome import check passed')
