function editableContextMenuTemplate(flags = {}, options = {}) {
  const template = []
  const word = String(options.misspelledWord || '')
  if (word) {
    const suggestions = Array.isArray(options.dictionarySuggestions) ? options.dictionarySuggestions : []
    if (suggestions.length) {
      for (const suggestion of suggestions) {
        template.push({
          label: suggestion,
          click: () => options.replaceMisspelling?.(suggestion)
        })
      }
    } else {
      template.push({ label: '没有拼写建议', enabled: false })
    }
    template.push({ type: 'separator' })
    if (typeof options.addToDictionary === 'function') {
      template.push({
        label: `将“${word}”添加到词典`,
        click: () => options.addToDictionary(word)
      })
      template.push({ type: 'separator' })
    }
  }
  template.push(
    { label: '撤销', role: 'undo', enabled: Boolean(flags.canUndo) },
    { label: '重做', role: 'redo', enabled: Boolean(flags.canRedo) },
    { type: 'separator' },
    { label: '剪切', role: 'cut', enabled: Boolean(flags.canCut) },
    { label: '复制', role: 'copy', enabled: Boolean(flags.canCopy) },
    { label: '粘贴', role: 'paste', enabled: Boolean(flags.canPaste) },
    { type: 'separator' },
    { label: '全选', role: 'selectAll', enabled: Boolean(flags.canSelectAll) }
  )
  return template
}

module.exports = { editableContextMenuTemplate }
