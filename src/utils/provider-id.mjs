export function uniqueCustomProviderId(base, takenIds = []) {
  const taken = takenIds instanceof Set ? takenIds : new Set(takenIds)
  const normalized = new Set([...taken].map(id => String(id || '').toLowerCase()))
  const slug = String(base || '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+|[^a-z0-9._-]+$/g, '')
  const clean = slug || 'relay'
  let id = clean
  let n = 2
  while (normalized.has(id)) id = `${clean}-${n++}`
  return id
}
