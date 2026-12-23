import assert from 'node:assert/strict'
import { createPinia, setActivePinia } from 'pinia'

const saved = { files: [], active: '', history: [], cursor: -1, bookmarks: [], bookmarkFolders: [], importedChromeUrls: [], webHistory: [], scroll: {} }
globalThis.window = {
  electronAPI: {
    getWorkbench: async () => JSON.parse(JSON.stringify(saved)),
    saveWorkbench: async (id, input) => { Object.assign(saved, JSON.parse(JSON.stringify(input))) }
  }
}
setActivePinia(createPinia())
const { useWorkbenchStore } = await import('../src/stores/workbench-store.js')
const store = useWorkbenchStore()

// 与本地书签重合的 Chrome 书签在导入时被跳过，但也要记入 importedChromeUrls，
// 否则删掉它后重新挂载工作台又会把它导入回来。
saved.bookmarks = [{ type: 'web', key: 'web:local-a', name: 'A', url: 'https://a.example/', kind: 'web' }]
saved.importedChromeUrls = []
const items = [{ name: 'A', url: 'https://a.example/' }, { name: 'B', url: 'https://b.example/' }]
await store.ensure(1)
assert.equal(store.importChromeBookmarks(1, items), 1)
assert.deepEqual([...store.state(1).importedChromeUrls].sort(), ['https://a.example/', 'https://b.example/'])
await store.saveNow(1)
assert.ok(saved.importedChromeUrls.includes('https://a.example/'))

for (const url of ['https://a.example/', 'https://b.example/']) {
  const item = store.state(1).bookmarks.find(entry => entry.url === url)
  if (item) store.removeBookmark(1, item.key)
}
assert.equal(store.state(1).bookmarks.length, 0)
assert.equal(store.importChromeBookmarks(1, items), 0)
assert.equal(store.state(1).bookmarks.length, 0)

// 嵌套文件夹导入、删除书签与删除文件夹后都不会再导入
const nested = [{ name: 'C', url: 'https://c.example/', folder: '书签栏 / 工作 / 子目录' }]
assert.equal(store.importChromeBookmarks(1, nested), 1)
const parent = store.state(1).bookmarkFolders.find(item => item.name === '工作')
const folder = store.state(1).bookmarkFolders.find(item => item.name === '子目录')
assert.equal(parent.id, folder.parentId)
const cBookmark = store.state(1).bookmarks.find(item => item.url === 'https://c.example/')
assert.equal(cBookmark.folderId, folder.id)
store.removeBookmark(1, cBookmark.key)
assert.equal(store.importChromeBookmarks(1, nested), 0)
store.removeBookmarkFolder(1, parent.id)
assert.equal(store.state(1).bookmarks.length, 0)
assert.equal(store.importChromeBookmarks(1, nested), 0)
console.log('bookmarks check passed')
