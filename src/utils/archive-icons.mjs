export const ARCHIVE_ICON_POOL = ['sparkles', 'runs', 'link', 'doc', 'library', 'book', 'dashboard', 'review']

export function assignArchiveIcons(keys, random = Math.random) {
  const pool = [...ARCHIVE_ICON_POOL]
  for (let i = pool.length - 1; i > 0; i -= 1) {
    const j = Math.max(0, Math.min(i, Math.floor(random() * (i + 1))))
    ;[pool[i], pool[j]] = [pool[j], pool[i]]
  }
  const unique = [...new Set(keys.map(String))]
  return Object.fromEntries(unique.map((key, index) => [key, pool[index % pool.length]]))
}
