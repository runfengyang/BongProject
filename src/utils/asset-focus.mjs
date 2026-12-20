const pending = new Map()

export function requestAssetFocus(projectId, assetId) {
  const id = Number(projectId)
  const asset = Number(assetId)
  if (!Number.isSafeInteger(id) || id <= 0 || !Number.isSafeInteger(asset) || asset <= 0) return
  pending.set(id, { assetId: asset, at: Date.now() })
}

export function takeAssetFocus(projectId) {
  const id = Number(projectId)
  const value = pending.get(id) || null
  if (value) pending.delete(id)
  return value
}
