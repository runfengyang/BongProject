export interface SavePaperPayload {
  title: string
  authors?: string[]
  journal?: string
  year?: number | null
  doi?: string
  url?: string
  abstract?: string
  tags?: string
}

export const HUB_LITERATURE_PROJECT_ID = 0

export function findMatchingLiteratureItem(items: any[], paper: { title?: string; doi?: string }): any | null {
  const title = String(paper?.title || '').trim()
  const doi = String(paper?.doi || '').trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '').replace(/^doi:\s*/i, '')
  const normalizeTitle = (value: string) => String(value || '').trim().toLowerCase().replace(/\s+/g, ' ')
  if (!title && !doi) return null
  return (Array.isArray(items) ? items : []).find((item: any) => (
    (doi && item.doi && String(item.doi).toLowerCase() === doi.toLowerCase())
    || (title && normalizeTitle(item.title) === normalizeTitle(title))
  )) || null
}

export async function removePaperFromHub(paper: { title?: string; doi?: string }): Promise<boolean> {
  const api = (window as any).electronAPI
  if (!api?.listLiterature || !api?.deleteLiteratureItem) return false
  const items = await api.listLiterature(HUB_LITERATURE_PROJECT_ID).catch(() => [])
  const hit = findMatchingLiteratureItem(items, paper)
  if (!hit) return false
  await api.deleteLiteratureItem(HUB_LITERATURE_PROJECT_ID, hit.id)
  return true
}

export async function listBongProjects(): Promise<any[]> {
  const api = (window as any).electronAPI
  if (!api?.getProjects) return []
  const result = await api.getProjects()
  return Array.isArray(result) ? result : []
}

async function savePaperToScope(projectId: number, paper: SavePaperPayload): Promise<{ item: any; duplicate: boolean }> {
  const api = (window as any).electronAPI
  const title = String(paper.title || '').trim()
  if (!title) throw new Error('标题为空，无法保存到文献库')
  const doi = String(paper.doi || '').trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '').replace(/^doi:\s*/i, '')
  const existing = await api.listLiterature(projectId)
  const duplicate = findMatchingLiteratureItem(existing, { title, doi })
  if (duplicate) return { item: duplicate, duplicate: true }
  const authors = Array.isArray(paper.authors) ? paper.authors.join('; ') : String(paper.authors || '')
  const url = String(paper.url || '').trim() || (doi ? `https://doi.org/${doi}` : '')
  const item = await api.saveLiteratureItem(projectId, {
    title,
    authors,
    year: paper.year ?? null,
    journal: String(paper.journal || ''),
    doi,
    url,
    abstract: String(paper.abstract || ''),
    tags: String(paper.tags || 'Paper Watch'),
    notes: '',
    collection_ids: [],
  })
  return { item, duplicate: false }
}

export function savePaperToProject(projectId: number, paper: SavePaperPayload): Promise<{ item: any; duplicate: boolean }> {
  return savePaperToScope(projectId, paper)
}

export function savePaperToHub(paper: SavePaperPayload): Promise<{ item: any; duplicate: boolean }> {
  return savePaperToScope(HUB_LITERATURE_PROJECT_ID, paper)
}
