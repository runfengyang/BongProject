const trees = new Map()
const icons = new Map()

export function readAssetTree(projectId) {
  return trees.get(projectId) || null
}

export function writeAssetTree(projectId, tree) {
  if (!projectId || !tree) return
  trees.set(projectId, { tree, at: Date.now() })
}

export function readAssetIcons(projectId) {
  return icons.get(projectId) || null
}

export function writeAssetIcons(projectId, entries) {
  if (!projectId || !entries) return
  let map = icons.get(projectId)
  if (!map) { map = new Map(); icons.set(projectId, map) }
  for (const [id, value] of Object.entries(entries)) map.set(Number(id), value)
}
