function editableContextMenuTemplate(flags = {}) {
  return [
    { label: '撤销', role: 'undo', enabled: Boolean(flags.canUndo) },
    { label: '重做', role: 'redo', enabled: Boolean(flags.canRedo) },
    { type: 'separator' },
    { label: '剪切', role: 'cut', enabled: Boolean(flags.canCut) },
    { label: '复制', role: 'copy', enabled: Boolean(flags.canCopy) },
    { label: '粘贴', role: 'paste', enabled: Boolean(flags.canPaste) },
    { type: 'separator' },
    { label: '全选', role: 'selectAll', enabled: Boolean(flags.canSelectAll) }
  ]
}

module.exports = { editableContextMenuTemplate }
