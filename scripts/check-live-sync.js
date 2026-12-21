const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { WorkbenchWatchService } = require('../electron/services/workbench-watch-service')

const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

;(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bong-live-sync-'))
  const service = new WorkbenchWatchService({ debounce: 40 })
  try {
    const file = path.join(tmp, 'note.md')
    fs.writeFileSync(file, 'one')
    const messages = []
    const sender = {
      send: (channel, payload) => messages.push({ channel, payload }),
      once: () => {},
      isDestroyed: () => false
    }
    const first = service.subscribe(sender, file, 'file')
    const second = service.subscribe(sender, file, 'file')
    assert.ok(first.id && second.id && first.id !== second.id, 'each subscribe returns its own id')
    assert.equal(service.groups.size, 1, 'same path shares one fs watcher group')
    await wait(120)
    fs.writeFileSync(file, 'two-two')
    await wait(260)
    const fileEvents = messages.filter(item => item.channel === 'workbench:path-changed')
    assert.ok(fileEvents.some(item => item.payload.id === first.id), 'first subscriber gets file change')
    assert.ok(fileEvents.some(item => item.payload.id === second.id), 'second subscriber gets file change')
    assert.equal(fileEvents.find(item => item.payload.id === first.id).payload.kind, 'file')

    messages.length = 0
    const dir = path.join(tmp, 'folder')
    fs.mkdirSync(dir)
    const dirSub = service.subscribe(sender, dir, 'dir')
    await wait(120)
    fs.writeFileSync(path.join(dir, 'new.txt'), 'x')
    await wait(260)
    assert.ok(messages.some(item => item.channel === 'workbench:path-changed' && item.payload.id === dirSub.id && item.payload.kind === 'dir'), 'directory change notifies dir watcher')

    messages.length = 0
    service.unsubscribe(dirSub.id)
    service.unsubscribe(first.id)
    assert.ok(service.subscriptions.has(second.id), 'other subscription on same path stays')
    service.unsubscribe(second.id)
    assert.equal(service.groups.size, 0, 'last unsubscribe disposes the watcher group')
    fs.writeFileSync(file, 'three-three-three')
    await wait(160)
    assert.equal(messages.length, 0, 'no events after unsubscribe')

    const preloadSource = fs.readFileSync(path.join(__dirname, '..', 'electron', 'preload.js'), 'utf8')
    for (const name of ['updateBongmasterNote', 'saveLiteratureItem', 'createLocalTask', 'createAssetFolder', 'refreshSources', 'saveProject']) {
      assert.ok(preloadSource.includes(name), `preload live mutation list covers ${name}`)
    }

    const fakeWindow = new EventTarget()
    globalThis.window = fakeWindow
    const live = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'utils', 'live-sync.mjs')).href)
    const seen = []
    const stop = live.onLiveChange(7, 'notes', detail => seen.push(detail))
    const anySeen = []
    const stopAll = live.onLiveChange(7, 'all', detail => anySeen.push(detail))
    fakeWindow.dispatchEvent(new CustomEvent('bp:live-mutation', { detail: JSON.stringify({ projectId: 7, entity: 'notes' }) }))
    fakeWindow.dispatchEvent(new CustomEvent('bp:live-mutation', { detail: JSON.stringify({ projectId: 8, entity: 'notes' }) }))
    fakeWindow.dispatchEvent(new CustomEvent('bp:live-mutation', { detail: JSON.stringify({ projectId: 7, entity: 'tasks' }) }))
    live.notifyLiveChange(7, 'notes', { origin: 'self' })
    assert.equal(seen.length, 2, 'only matching project/entity events reach notes subscriber')
    assert.ok(seen.every(detail => detail.origin), 'preload mutations are tagged')
    assert.equal(anySeen.length, 3, 'wildcard subscriber receives all entities of the project')
    const self = []
    const stopSelf = live.onLiveChange(7, 'notes', detail => self.push(detail), { origin: 'self' })
    live.notifyLiveChange(7, 'notes', { origin: 'self' })
    assert.equal(self.length, 0, 'own origin is ignored')
    stop(); stopAll(); stopSelf()

    console.log('live sync check passed')
  } finally {
    service.dispose()
    delete globalThis.window
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})().catch(error => {
  console.error(error)
  process.exitCode = 1
})
