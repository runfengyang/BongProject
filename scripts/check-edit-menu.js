const assert = require('node:assert/strict')
const { editableContextMenuTemplate } = require('../electron/services/edit-context-menu')

const all = editableContextMenuTemplate({
  canUndo: true,
  canRedo: true,
  canCut: true,
  canCopy: true,
  canPaste: true,
  canSelectAll: true
})
const items = all.filter(item => item.role)
assert.deepEqual(items.map(item => item.role), ['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll'])
assert.ok(items.every(item => item.enabled))
assert.deepEqual(
  editableContextMenuTemplate({ canCopy: true, canSelectAll: true }).filter(item => item.role && item.enabled).map(item => item.role),
  ['copy', 'selectAll']
)
console.log('edit menu check passed')
