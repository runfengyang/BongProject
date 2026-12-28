export const OTHER_CATEGORY_PARENT = 'Other'

// 分类表移植自 Hermes desktop `catalog/skills-category-groups.ts`（MIT），把变体归并到 11 个父分类。
export const SKILLS_CATEGORY_PARENTS = [
  ['Science & research', ['science', 'Simulation and Modeling', 'Data Science', 'Robotics', 'research', 'Robotics Simulation', 'Quantum Computing', 'reference', 'AV Simulation', 'In-Vehicle Computing', 'photonics', 'industrial-automation', 'archives', 'knowledge', 'geoscience', 'open-data', 'knowledge-graph', 'astronomy']],
  ['AI', ['Training AI', 'Vision AI', 'GPU Development', 'Inference AI', 'Physical AI', 'Agentic AI', 'Conversational AI', 'AI Factory', 'Decision Optimization', 'AI Storage', 'Digital Twins', 'ml-platforms', 'ai-models', 'ai-agents', 'ai-content-generation', 'image-generation', 'ai-tooling', 'prompt-engineering']],
  ['Developer tools', ['Networking', 'Infrastructure', 'browser', 'developer-tools', 'Cybersecurity', 'developer-docs', 'search', 'testing', 'telecom', 'content-monitoring', 'web-monitoring', 'app-builders', 'domains', 'site-navigation', 'document-intelligence', 'personal-site', 'media-monitoring', 'documentation', 'security-compliance', 'data-scraping', 'data-extraction']],
  ['Travel & places', ['real-estate', 'travel', 'logistics', 'automotive', 'transportation', 'weather', 'directory', 'events', 'tickets', 'vacation-rentals', 'car-rental', 'home-services', 'ev-charging', 'transit', 'local-business', 'ticketing', 'aviation', 'navigation', 'appointments', 'lodging', 'pets', 'repair']],
  ['Shopping', ['marketplace', 'ecommerce', 'shopping', 'retail', 'grocery', 'luxury-retail', 'procurement', 'e-commerce', 'auctions', 'ecommerce-tools', 'ecommerce-marketplace', 'groceries', 'shopping-research', 'ecommerce-electronics', 'cause-commerce', 'electronics-sourcing', 'ecommerce-procurement', 'jewelry', 'reviews', 'electronics-distribution', 'product-discovery', 'b2b-marketplace', 'wholesale-ordering', 'agent-commerce', 'agent-marketplace', 'product-search', 'quick-commerce', 'wholesale', 'product-research']],
  ['Money & business', ['finance', 'legal', 'lead-generation', 'account-management', 'analytics', 'licensing-verification', 'personal-finance', 'compliance', 'payments', 'support', 'seo-aeo', 'advertising', 'credit-cards', 'insurance', 'corporate-data', 'tech-support', 'crypto-data', 'business-intelligence', 'smb-finance', 'accounting', 'legal-research', 'trading', 'prediction-markets', 'trade-data', 'author-marketing', 'economic-data', 'trade-shows', 'business-data', 'market-research', 'financial-news', 'fintech', 'crypto', 'investing', 'licensing', 'banking']],
  ['Entertainment', ['sports', 'news', 'entertainment', 'Gaming', 'media', 'music', 'outdoors', 'content', 'social', 'publishing', 'social-media', 'hunting-and-wildlife', 'streaming', 'pinball', 'video', 'books', 'communications', 'news-aggregator', 'photo-editing', 'games', 'community', 'architecture', 'chess', 'news-blog', 'climbing', 'outdoor-recreation', 'recreation']],
  ['Government', ['government', 'government-grants', 'government-benefits', 'veterans-services', 'government-records', 'government-forms', 'government-directory', 'volunteering', 'civic', 'government-trade', 'civic-data', 'government-data']],
  ['Food & dining', ['restaurants', 'food-delivery', 'food-recipes', 'food-and-drink', 'food-ordering', 'food-and-cooking', 'recipes', 'food']],
  ['Jobs & learning', ['jobs', 'productivity', 'careers', 'education', 'job-search', 'career-assessment', 'employer-reviews', 'ats', 'freelancing', 'educacion']],
  ['Health & fitness', ['healthcare', 'fitness', 'health', 'fitness-wellness', 'health-benefits', 'wellness', 'health-recovery']]
]

const PARENT_ORDER = new Map(SKILLS_CATEGORY_PARENTS.map(([parent], index) => [parent, index]))
const KEY_ALIASES = { educacion: 'education' }
const ACRONYM_WORDS = new Map(['aeo', 'ai', 'api', 'ats', 'av', 'b2b', 'cms', 'crm', 'erp', 'ev', 'gpu', 'http', 'json', 'llm', 'ml', 'ocr', 'saas', 'seo', 'smb', 'sms', 'sql', 'tts', 'ui', 'url', 'ux'].map(word => [word, word.toUpperCase()]))
const LABEL_OVERRIDES = {
  ai: 'AI',
  'ai agents': 'AI Agents',
  'ai content generation': 'AI Content Generation',
  'ai models': 'AI Models',
  'ai tooling': 'AI Tooling',
  ats: 'ATS',
  'av simulation': 'AV Simulation',
  'b2b marketplace': 'B2B Marketplace',
  'e commerce': 'E-commerce',
  'e commerce electronics': 'E-commerce Electronics',
  'e commerce marketplace': 'E-commerce Marketplace',
  'e commerce procurement': 'E-commerce Procurement',
  'e commerce tools': 'E-commerce Tools',
  'ev charging': 'EV Charging',
  'gpu development': 'GPU Development',
  'ml platforms': 'ML Platforms',
  'seo aeo': 'SEO & AEO',
  'smb finance': 'SMB Finance'
}

export function categoryKey(value) {
  const normalized = String(value || '')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\becommerce\b/g, 'e commerce')
    .replace(/\s+/g, ' ')
    .trim()
  return KEY_ALIASES[normalized] ?? normalized
}

export function categoryLabel(value) {
  const key = categoryKey(value)
  if (LABEL_OVERRIDES[key]) return LABEL_OVERRIDES[key]
  const raw = String(value || '')
  const label = /[A-Z]/.test(raw) && !/^[a-z0-9]+(?:[-_][a-z0-9]+)+$/.test(raw)
    ? raw.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim()
    : raw.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/\b\w/g, ch => ch.toUpperCase())
  return label.split(' ').map(word => ACRONYM_WORDS.get(word.toLowerCase().replace(/[^a-z0-9]/g, '')) ?? word).join(' ')
}

export function sourceDisplayLabel(value) {
  const raw = String(value || '').trim()
  return raw.includes('.') ? raw : raw.replace(/[-_]+/g, ' ').replace(/\b\w/g, ch => ch.toUpperCase())
}

const TAXONOMY = new Map()
for (const [parent, names] of SKILLS_CATEGORY_PARENTS) {
  for (const name of names) {
    const key = categoryKey(name)
    if (!TAXONOMY.has(key)) TAXONOMY.set(key, { parent, label: categoryLabel(name) })
  }
}

export function skillCategoryGrouping(rows) {
  const categories = new Map()
  for (const [value, meta] of rows) {
    const key = categoryKey(meta.label || value)
    const existing = categories.get(key)
    if (existing) {
      existing.count += meta.count
      if (!existing.values.includes(value)) existing.values.push(value)
      continue
    }
    const taxonomy = TAXONOMY.get(key)
    categories.set(key, {
      key,
      label: taxonomy?.label ?? categoryLabel(meta.label || value),
      parent: taxonomy?.parent ?? OTHER_CATEGORY_PARENT,
      values: [value],
      count: meta.count
    })
  }

  const byParent = new Map()
  for (const category of categories.values()) {
    const list = byParent.get(category.parent)
    if (list) list.push(category)
    else byParent.set(category.parent, [category])
  }

  const groups = [...byParent]
    .map(([label, list]) => {
      const sorted = [...list].sort((a, b) => a.label.localeCompare(b.label))
      return {
        label,
        categories: [...list].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
        count: sorted.reduce((sum, category) => sum + category.count, 0),
        values: sorted.flatMap(category => category.values)
      }
    })
    .sort((a, b) => {
      if (a.label === OTHER_CATEGORY_PARENT) return 1
      if (b.label === OTHER_CATEGORY_PARENT) return -1
      return b.count - a.count || (PARENT_ORDER.get(a.label) ?? Number.MAX_SAFE_INTEGER) - (PARENT_ORDER.get(b.label) ?? Number.MAX_SAFE_INTEGER)
    })

  return { groups, categories: groups.flatMap(group => group.categories), total: categories.size }
}

export function categoryCheckState(values, selected) {
  const selectedSet = new Set(selected)
  const picked = values.reduce((count, value) => count + Number(selectedSet.has(value)), 0)
  return picked === 0 ? 'unchecked' : picked === values.length ? 'checked' : 'mixed'
}
