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

export async function listBongProjects(): Promise<any[]> {
  const api = (window as any).electronAPI
  if (!api?.getProjects) return []
  const result = await api.getProjects()
  return Array.isArray(result) ? result : []
}

export async function savePaperToProject(projectId: number, paper: SavePaperPayload): Promise<{ item: any; duplicate: boolean }> {
  const api = (window as any).electronAPI
  const title = String(paper.title || '').trim()
  if (!title) throw new Error('标题为空，无法保存到文献库')
  const doi = String(paper.doi || '').trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '').replace(/^doi:\s*/i, '')
  const normalizeTitle = (value: string) => String(value || '').trim().toLowerCase().replace(/\s+/g, ' ')
  const existing = await api.listLiterature(projectId)
  const duplicate = (Array.isArray(existing) ? existing : []).find((item: any) => (
    (doi && item.doi && String(item.doi).toLowerCase() === doi.toLowerCase())
    || normalizeTitle(item.title) === normalizeTitle(title)
  ))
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
