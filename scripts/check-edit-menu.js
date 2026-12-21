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

const replaced = []
const added = []
const withSuggestions = editableContextMenuTemplate(
  { canCopy: true, canSelectAll: true },
  {
    misspelledWord: 'recieve',
    dictionarySuggestions: ['receive', 'relieve'],
    replaceMisspelling: suggestion => replaced.push(suggestion),
    addToDictionary: word => added.push(word)
  }
)
assert.deepEqual(withSuggestions.slice(0, 4).map(item => item.label || item.type), ['receive', 'relieve', 'separator', '将“recieve”添加到词典'])
withSuggestions[0].click()
withSuggestions[3].click()
assert.deepEqual(replaced, ['receive'])
assert.deepEqual(added, ['recieve'])
assert.deepEqual(
  editableContextMenuTemplate({}, { misspelledWord: 'zzzz', dictionarySuggestions: [], addToDictionary: () => {} }).slice(0, 3).map(item => item.label || item.type),
  ['没有拼写建议', 'separator', '将“zzzz”添加到词典']
)
assert.ok(withSuggestions.some(item => item.role === 'copy'))
console.log('edit menu check passed')
