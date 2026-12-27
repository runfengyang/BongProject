const fs = require('node:fs')

// pdfjs-dist 的 legacy 构建在 Node/Electron 主进程里可以直接解析元数据、书签和页面文字；
// 它在 require 时会因为缺少 canvas 用 console.log 打两条 polyfill 警告，这里静音。
let pdfjsPromise = null
function loadPdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = Promise.resolve().then(() => {
      const log = console.log
      console.log = () => {}
      try {
        return require('pdfjs-dist/legacy/build/pdf.js')
      } finally {
        console.log = log
      }
    })
  }
  return pdfjsPromise
}

const PDF_METADATA_MAX_BYTES = 80 * 1024 * 1024
const FRONT_PAGES = 8

function cleanText(value, max = 500) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  return text.length > max ? text.slice(0, max).trim() : text
}

function valueOf(raw) {
  if (Array.isArray(raw)) return raw.map(item => cleanText(item)).filter(Boolean).join('; ')
  return cleanText(raw)
}

function titleFromFilename(name) {
  let base = String(name || '').replace(/^.*\//, '').replace(/\.pdf$/i, '')
  try { base = decodeURIComponent(base) } catch { /* 保留原文件名 */ }
  return cleanText(base.replace(/[_]+/g, ' ').replace(/\s+/g, ' '), 200)
}

function parseSubject(subject) {
  const text = cleanText(subject, 500)
  const result = { journal: '', year: null, doi: '' }
  if (!text) return result
  const doi = text.match(/10\.\d{4,9}\/[^\s"'<>]+/i)
  if (doi) result.doi = doi[0].replace(/[.,;]+$/, '')
  const cite = text.match(/^(.+?)[,.]?\s+\d+(?:\.\d+)?\s*\((\d{4})\)/)
  if (cite) {
    result.journal = cleanText(cite[1].replace(/[.,;]$/, ''), 200)
    result.year = Number(cite[2]) || null
  }
  return result
}

// 页面上的文字按行聚合：pdfjs 每个 text item 可能只是一个词或一小段，需要按 y 坐标合并成整行，
// 并记录该行最大字号，用来区分标题 / 作者 / 正文 / 版权页。
async function pageRows(doc, pageNumber) {
  let page
  try {
    page = await doc.getPage(pageNumber)
    const content = await page.getTextContent()
    const lines = []
    for (const item of content.items || []) {
      const str = String(item?.str || '')
      if (!str.trim()) continue
      const transform = item.transform || []
      const size = Math.hypot(Number(transform[2]) || 0, Number(transform[3]) || 0) || Number(item.height) || 0
      const x = Number(transform[4]) || 0
      const y = Number(transform[5]) || 0
      let line = lines.find(entry => Math.abs(entry.y - y) <= 2.5)
      if (!line) {
        line = { y, size: 0, parts: [] }
        lines.push(line)
      }
      line.size = Math.max(line.size, size)
      line.parts.push({ x, str })
    }
    return lines
      .map(line => ({
        y: line.y,
        size: Math.round(line.size * 100) / 100,
        text: cleanText(line.parts.sort((a, b) => a.x - b.x).map(part => part.str).join(' '), 240)
      }))
      .filter(line => line.text)
      .sort((a, b) => b.y - a.y)
  } catch {
    return []
  } finally {
    page?.cleanup?.()
  }
}

const NON_NAME = /\b(University|Universit|Department|Dept|Institute|Laborator|Lab|College|School|Center|Centre|Press|Publishing|Verlag|Inc|Ltd|Corporation|Company|Academy|Society|Foundation|Research|Street|Avenue|Road|http|www|Abstract|Introduction|Contents|Chapter|Keyword|Email|E-mail|Corresponding|Equal|Contribution|Copyright|ISBN|Vol|Volume|Issue|Proceedings|Conference|Journal|Society)\b/i
const NAME_WORD = /^(?:[A-ZÀ-ÖØ-Þ][A-Za-zÀ-ÖØ-öø-ÿ'’.-]*\.?|[A-Z]\.)$/

function looksLikePerson(value) {
  const text = cleanText(value, 80)
    .replace(/[\d*†‡§¶¹²³⁴⁵⁶⁷⁸⁹⁰⁺]+$/g, '')
    .replace(/\s+[¹²³⁴⁵⁶⁷⁸⁹⁰⁺]+(?=\s|$)/g, ' ')
    .trim()
  if (!text || text.length < 4 || text.length > 60) return false
  if (NON_NAME.test(text)) return false
  const words = text.split(/\s+/)
  if (words.length < 2 || words.length > 5) return false
  return words.every(word => NAME_WORD.test(word))
}

function splitAuthorLine(text) {
  return cleanText(text, 400)
    .split(/\s*(?:,|;|&|\band\b|·|\u00b7)\s*/i)
    .map(part => part.replace(/^and\s+/i, '').trim())
    .filter(part => looksLikePerson(part))
    .map(part => cleanText(part.replace(/[\d*†‡§¶¹²³⁴⁵⁶⁷⁸⁹⁰⁺]+$/g, ''), 60))
}

function findAuthorsOnPage(rows, titleSize, titleRow) {
  const names = []
  let afterTitle = !titleRow
  for (const row of rows) {
    if (titleRow && row === titleRow) { afterTitle = true; continue }
    if (!afterTitle) continue
    if (row.size >= titleSize * 0.98) continue
    if (row.size < Math.max(7, titleSize * 0.32) && row.size < 9) continue
    // 作者名一般紧跟在标题下方：字号比正文大或接近标题，且明显小于标题
    if (row.size > titleSize * 0.92) continue
    const found = splitAuthorLine(row.text)
    if (found.length && found.length === row.text.split(/\s*(?:,|;|&|\band\b|·|\u00b7)\s*/i).map(part => part.trim()).filter(Boolean).length) {
      for (const name of found) if (!names.includes(name)) names.push(name)
    }
  }
  return names
}

const PUBLISHER_PATTERN = /\b((?:[A-Z][\w&.'-]*\s+){0,5}(?:University Press|University Press [A-Z][a-z]+|Press|Verlag|Publishing|Publishers|Publications|Springer|Elsevier|Wiley|Routledge|Pearson|Macmillan|Palgrave|McGraw[- ]?Hill)\b(?:\s+[A-Z][\w&.'-]*)*)/

function extractFrontMatterMeta(front, embedded) {
  const result = { title: '', authors: '', year: null, journal: '', kind: '', isbn: '' }
  // 1) 标题：内嵌元数据优先，否则取前置页里字号最大的一行（书名页通常比封面字号还大）
  let titleRow = null
  let titlePageIndex = -1
  let titleSize = 0
  if (!embedded.title) {
    for (let index = 0; index < front.length; index += 1) {
      for (const row of front[index].rows) {
        if (row.text.length < 3 || row.text.length > 160) continue
        if (/^(https?:\/\/|www\.|doi:|arxiv:|\d+$)/i.test(row.text)) continue
        if (row.size > titleSize) { titleSize = row.size; titleRow = row; titlePageIndex = index }
      }
    }
  }
  // 书名 / 标题可能折成两三行：把标题行相邻、字号相同的行接起来
  let titleText = titleRow?.text || ''
  if (!embedded.title && titleRow && titlePageIndex >= 0) {
    const rows = front[titlePageIndex].rows
    const same = rows
      .filter(row => row.size >= titleRow.size * 0.95 && Math.abs(row.y - titleRow.y) <= titleRow.size * 2.7)
      .sort((a, b) => b.y - a.y)
    if (same.length > 1) titleText = same.map(row => row.text).join(' ')
  }
  const title = embedded.title || titleText
  result.title = cleanText(title, 300)

  // 2) 作者：内嵌元数据优先；缺失时从标题所在页找“像人名”的行（过滤院系 / 机构行）
  let authors = embedded.authors
  if (!authors && titlePageIndex >= 0) {
    const names = findAuthorsOnPage(front[titlePageIndex].rows, titleSize, titleRow)
    if (names.length) authors = names.join('; ')
  }
  if (!authors && embedded.title) {
    // 标题来自内嵌元数据（如期刊 PDF）：在包含标题的页或第一页找作者行
    for (const page of front.slice(0, 3)) {
      const row = page.rows.find(entry => entry.text && title.toLowerCase().includes(entry.text.toLowerCase().slice(0, Math.min(24, entry.text.length))))
      const size = row?.size || Math.max(...page.rows.map(entry => entry.size), 0)
      const names = findAuthorsOnPage(page.rows, size || 1, row || null)
      if (names.length) { authors = names.join('; '); break }
    }
  }
  result.authors = cleanText(authors, 500)

  // 3) 版权 / 出版信息（ISBN、出版年、出版社、类型）
  const frontText = front.flatMap(page => page.rows.map(row => row.text))
  const joined = frontText.join('\n')
  const isbnMatch = [...joined.matchAll(/ISBN(?:-1[03])?:?\s*((?:97[89][-\s]?)?[\d-]{9,17}[\dXx])/gi)]
  if (isbnMatch.length) {
    const best = isbnMatch.map(match => match[1].replace(/\s+/g, '-').replace(/^-+|-+$/g, '')).sort((a, b) => b.replace(/-/g, '').length - a.replace(/-/g, '').length)[0]
    result.isbn = best
  }
  let year = embedded.year || null
  if (!year) {
    const yearPatterns = [
      /(?:©|\(c\)|copyright)\s*(?:[^0-9\n]{0,60}?)((?:18|19|20)\d{2})/i,
      /(?:first published|first edition|published|printed|printing|edition)\D{0,30}?((?:18|19|20)\d{2})/i,
      /\b(?:Press|Publishing|Verlag|Publisher)\D{0,20}?((?:18|19|20)\d{2})\b/i
    ]
    for (const pattern of yearPatterns) {
      const match = joined.match(pattern)
      if (match) { year = Number(match[1]); break }
    }
  }
  result.year = Number.isInteger(year) && year >= 1000 && year <= 3000 ? year : null

  // 出版社 / 期刊名：书籍取版权页上的出版社，文章取内嵌 Subject 里解析出的期刊名
  let publisher = ''
  for (const row of front.flatMap(page => page.rows).slice(0, 80)) {
    if (!/\b(ISBN|copyright|©|published|printed|edition|press|verlag|publishing)\b/i.test(row.text)) continue
    const match = row.text.replace(/\s+(?:18|19|20)\d{2}\b.*$/, '').match(PUBLISHER_PATTERN)
    if (match && match[1] && !/^(The |A |An )?\d/.test(match[1])) { publisher = cleanText(match[1], 200); break }
  }
  if (!publisher) {
    for (const row of front.flatMap(page => page.rows).slice(0, 80)) {
      const match = row.text.match(PUBLISHER_PATTERN)
      if (match && match[1] && match[1].split(/\s+/).length >= 2) { publisher = cleanText(match[1], 200); break }
    }
  }
  result.journal = embedded.journal || publisher

  // 4) 类型：有 ISBN / 版权页书籍特征 → 书籍；arXiv → 预印本；有 DOI 或期刊名 → 期刊文章；其余按普通 PDF
  const bookSignals = Boolean(result.isbn) || /\b(first published|library of congress|cataloguing-in-publication|cataloging-in-publication|hardback|paperback)\b/i.test(joined)
  const hasDoi = Boolean(embedded.doi)
  if (bookSignals) result.kind = 'book'
  else if (/\barxiv\b/i.test(joined) || /arxiv\.org/i.test(embedded.url || '')) result.kind = 'preprint'
  else if (hasDoi || (embedded.journal && embedded.journal !== publisher)) result.kind = 'article'
  else result.kind = 'pdf'
  return result
}

async function readPdfMetadata(filePath) {
  try {
    const stat = await fs.promises.stat(filePath)
    if (!stat.size || stat.size > PDF_METADATA_MAX_BYTES) return null
    const data = new Uint8Array(await fs.promises.readFile(filePath))
    const pdfjs = await loadPdfjs()
    const doc = await pdfjs.getDocument({ data, verbosity: 0, isEvalSupported: false, disableFontFace: true, useSystemFonts: false }).promise
    try {
      const meta = await doc.getMetadata().catch(() => ({}))
      const info = meta?.info || {}
      const xmp = meta?.metadata || null
      const xmpGet = name => {
        try { return xmp?.get?.(name) ?? '' } catch { return '' }
      }
      const infoTitle = cleanText(info.Title, 300)
      const xmpTitle = valueOf(xmpGet('dc:title'))
      const infoAuthors = cleanText(info.Author, 500)
      const xmpAuthors = valueOf(xmpGet('dc:creator'))
      const authorCandidates = [infoAuthors, xmpAuthors].filter(Boolean).sort((a, b) => b.split(';').length - a.split(';').length || b.length - a.length)
      const subject = cleanText(info.Subject, 500) || valueOf(xmpGet('dc:description'))
      const citation = parseSubject(subject)
      const keywords = cleanText(info.Keywords, 500) || valueOf(xmpGet('pdf:Keywords'))

      let embedded = {
        title: infoTitle || xmpTitle,
        authors: cleanText(authorCandidates[0] || '', 500),
        year: citation.year,
        journal: citation.journal,
        doi: citation.doi,
        url: ''
      }
      // 前置页（封面 / 书名页 / 版权页）最多 8 页，遇到目录页就停
      const front = []
      for (let pageNumber = 1; pageNumber <= Math.min(FRONT_PAGES, doc.numPages); pageNumber += 1) {
        const rows = await pageRows(doc, pageNumber)
        if (pageNumber > 1 && rows.some(row => /^(contents|table of contents)$/i.test(row.text))) break
        front.push({ page: pageNumber, rows })
      }
      const frontMeta = extractFrontMatterMeta(front, embedded)
      if (!embedded.doi) {
        const frontDoi = front.flatMap(page => page.rows.map(row => row.text)).join(' ').match(/10\.\d{4,9}\/[^\s"'<>]+/i)
        if (frontDoi) frontMeta.doi = frontDoi[0].replace(/[.,;]+$/, '')
      } else {
        frontMeta.doi = embedded.doi
      }
      if (frontMeta.doi && frontMeta.kind === 'pdf') frontMeta.kind = 'article'
      // 作者若内嵌信息里已有则保留更完整的那个（前置页推断只在缺失时用）
      const authors = embedded.authors && embedded.authors.split(';').length >= (frontMeta.authors || '').split(';').length
        ? embedded.authors
        : (frontMeta.authors || embedded.authors)
      const tags = keywords.split(/[,;]/).map(item => cleanText(item, 80)).filter(Boolean).slice(0, 20).join(', ')
      return {
        title: embedded.title || frontMeta.title,
        authors,
        year: embedded.year || frontMeta.year,
        journal: embedded.journal || frontMeta.journal,
        doi: frontMeta.doi,
        abstract: '',
        tags,
        kind: frontMeta.kind,
        isbn: frontMeta.isbn
      }
    } finally {
      await doc.destroy().catch(() => {})
    }
  } catch {
    return null
  }
}

module.exports = { readPdfMetadata, titleFromFilename, parseSubject }
