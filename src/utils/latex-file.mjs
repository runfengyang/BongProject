export function isTexFile(name) {
  return /\.tex$/i.test(String(name || ''))
}

// A workbench file reference (asset/literature/local/...) whose name or path is a .tex file.
export function isTexRef(file) {
  return isTexFile(file?.name) || isTexFile(file?.path)
}

export async function resolveLatexPath(projectId, file) {
  if (!file) return ''
  if (file.type === 'asset' || file.type === 'literature') {
    try {
      const resolved = await window.electronAPI.resolveWorkbenchFile(projectId, {
        type: file.type,
        assetId: file.assetId,
        itemId: file.itemId,
        attachmentId: file.attachmentId
      })
      return resolved?.path || ''
    } catch {
      return ''
    }
  }
  return file.path || ''
}

export async function openInLatex(router, projectId, file, { root = '' } = {}) {
  if (!window.electronAPI?.latex) return false
  if (!isTexRef(file)) return false
  const path = await resolveLatexPath(projectId, file)
  if (!path) return false
  await router.push({
    name: 'Project',
    params: { id: projectId, section: 'latex' },
    query: { file: path, ...(root ? { root } : {}) }
  })
  return true
}
