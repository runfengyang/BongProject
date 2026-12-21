const FILE_GLYPHS = {
  pdf: ['PDF', '#e5484d', '#fff'], xlsx: ['XLS', '#2f9e44', '#fff'], xls: ['XLS', '#2f9e44', '#fff'], csv: ['CSV', '#2f9e44', '#fff'],
  docx: ['DOC', '#2b579a', '#fff'], doc: ['DOC', '#2b579a', '#fff'], pptx: ['PPT', '#d24726', '#fff'], ppt: ['PPT', '#d24726', '#fff'],
  py: ['PY', '#3572b0', '#fff'], ipynb: ['NB', '#f57c00', '#fff'], r: ['R', '#276dc3', '#fff'], do: ['DO', '#4b6cb7', '#fff'],
  m: ['M', '#c26b2b', '#fff'], jl: ['JL', '#9558b2', '#fff'], c: ['C', '#5c6bc0', '#fff'], cpp: ['C++', '#5c6bc0', '#fff'],
  js: ['JS', '#f7df1e', '#1d1d1f'], mjs: ['JS', '#f7df1e', '#1d1d1f'], ts: ['TS', '#3178c6', '#fff'], tsx: ['TS', '#3178c6', '#fff'],
  html: ['<>', '#e8590c', '#fff'], htm: ['<>', '#e8590c', '#fff'], css: ['#', '#8b5cf6', '#fff'], scss: ['#', '#c6538c', '#fff'],
  json: ['{}', '#b08900', '#fff'], yaml: ['YML', '#6b7280', '#fff'], yml: ['YML', '#6b7280', '#fff'], toml: ['TML', '#6b7280', '#fff'],
  md: ['MD', '#6b7280', '#fff'], markdown: ['MD', '#6b7280', '#fff'], qmd: ['MD', '#6b7280', '#fff'], rmd: ['MD', '#6b7280', '#fff'],
  tex: ['TEX', '#3f6f8f', '#fff'], bib: ['BIB', '#6b7a8f', '#fff'], txt: ['TXT', '#6b7280', '#fff'],
  png: ['IMG', '#b7791f', '#fff'], jpg: ['IMG', '#b7791f', '#fff'], jpeg: ['IMG', '#b7791f', '#fff'], gif: ['IMG', '#b7791f', '#fff'], webp: ['IMG', '#b7791f', '#fff'], svg: ['SVG', '#b7791f', '#fff'],
  zip: ['ZIP', '#6b7280', '#fff'], tar: ['TAR', '#6b7280', '#fff'], gz: ['GZ', '#6b7280', '#fff'], parquet: ['PQ', '#2f9e44', '#fff'], dta: ['DTA', '#2f9e44', '#fff']
}
const KIND_GLYPHS = { paper: ['PDF', '#e5484d', '#fff'], data: ['DATA', '#2f9e44', '#fff'], code: ['PY', '#3572b0', '#fff'], output: ['OUT', '#b7791f', '#fff'], other: ['FILE', '#6b7280', '#fff'] }

export function fileGlyph(file) {
  const name = file?.name || ''
  const ext = name.includes('.') ? name.split('.').pop().toLowerCase() : ''
  const [label, background, color] = FILE_GLYPHS[ext] || KIND_GLYPHS[file?.kind] || KIND_GLYPHS.other
  return { label, style: { background, color } }
}
