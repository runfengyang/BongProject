const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { buildBookmarkTree, treeFromFlat } = require('../electron/services/chrome-import-service')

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

fs.rmSync(dir, { recursive: true, force: true })
console.log('chrome import check passed')
