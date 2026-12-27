const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { readPdfMetadata, titleFromFilename, parseSubject } = require('../electron/services/pdf-metadata')

function samplePdf(title, author, pageText) {
  const stream = `BT /F1 24 Tf 72 720 Td (${pageText}) Tj ET`
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Title (${title}) /Author (${author}) >>`
  ]
  let pdf = '%PDF-1.4\n'
  const offsets = [0]
  objects.forEach((object, index) => {
    offsets.push(pdf.length)
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`
  })
  const xref = pdf.length
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (let index = 1; index <= objects.length; index += 1) pdf += `${String(offsets[index]).padStart(10, '0')} 00000 n \n`
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xref}\n%%EOF`
  return Buffer.from(pdf, 'latin1')
}

function samplePdfLines(firstPage, secondPage = []) {
  // 两页 PDF：第一页放书名页的行，第二页放版权页的行
  const pageStream = lines => lines
    .map((line, index) => `BT /F1 ${line.size} Tf 72 ${720 - index * Math.round(line.size * 1.7)} Td (${line.text}) Tj ET`)
    .join('\n')
  const streams = [pageStream(firstPage), pageStream(secondPage)]
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 6 0 R] /Count 2 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>`,
    `<< /Length ${streams[0].length} >>\nstream\n${streams[0]}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>`,
    `<< /Length ${streams[1].length} >>\nstream\n${streams[1]}\nendstream`
  ]
  let pdf = '%PDF-1.4\n'
  const offsets = [0]
  objects.forEach((object, index) => {
    offsets.push(pdf.length)
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`
  })
  const xref = pdf.length
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (let index = 1; index <= objects.length; index += 1) pdf += `${String(offsets[index]).padStart(10, '0')} 00000 n \n`
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`
  return Buffer.from(pdf, 'latin1')
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bong-pdf-meta-'))
  try {
    const withInfo = path.join(dir, 'with-info.pdf')
    fs.writeFileSync(withInfo, samplePdf('Deep Learning for Test', 'Ada Lovelace; Alan Turing', 'Sample Paper Title'))
    let meta = await readPdfMetadata(withInfo)
    assert.equal(meta.title, 'Deep Learning for Test')
    assert.equal(meta.authors, 'Ada Lovelace; Alan Turing')
    assert.equal(meta.kind, 'pdf')

    // 没有内嵌标题的 PDF（例如重新导出的讲义）：退回首页最大字号的一行
    const noInfo = path.join(dir, 'no-info.pdf')
    fs.writeFileSync(noInfo, samplePdf('', '', 'Convex Optimization'))
    meta = await readPdfMetadata(noInfo)
    assert.equal(meta.title, 'Convex Optimization')

    // 书籍类 PDF：封面只有书名，书名页有作者，版权页有出版社 / 年份 / ISBN
    const book = path.join(dir, 'book.pdf')
    fs.writeFileSync(book, samplePdfLines([
      { text: 'Convex Optimization', size: 24 },
      { text: 'Stephen Boyd', size: 14 },
      { text: 'Department of Electrical Engineering', size: 14 },
      { text: 'Stanford University', size: 14 },
      { text: 'Lieven Vandenberghe', size: 14 },
      { text: 'University of California, Los Angeles', size: 14 }
    ], [
      { text: 'Cambridge University Press', size: 9 },
      { text: 'First published 2004', size: 9 },
      { text: 'ISBN 978-0-521-83378-3 hardback', size: 9 }
    ]))
    meta = await readPdfMetadata(book)
    assert.equal(meta.title, 'Convex Optimization')
    assert.equal(meta.authors, 'Stephen Boyd; Lieven Vandenberghe')
    assert.equal(meta.year, 2004)
    assert.equal(meta.journal, 'Cambridge University Press')
    assert.equal(meta.isbn, '978-0-521-83378-3')
    assert.equal(meta.kind, 'book')

    assert.equal(titleFromFilename('bv_cvxbook.pdf'), 'bv cvxbook')
    assert.deepEqual(parseSubject('Journal of Corporate Finance, 66 (2021) 101826. doi:10.1016/j.jcorpfin.2020.101826'), {
      journal: 'Journal of Corporate Finance',
      year: 2021,
      doi: '10.1016/j.jcorpfin.2020.101826'
    })
    console.log('pdf metadata check passed')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
