const assert = require('node:assert/strict')
const fs = require('node:fs')
const { app, BrowserWindow } = require('electron')

function selectionPdf() {
  const stream = [
    'BT /F1 18 Tf 72 700 Td (First line of text) Tj ET',
    'BT /F1 18 Tf 72 660 Td (Second line with spaces) Tj ET',
    'BT /F1 18 Tf 72 620 Td (Third line should stay out) Tj ET'
  ].join('\n')
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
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
  return Buffer.from(pdf, 'ascii').toString('base64')
}

async function main() {
  await app.whenReady()
  const window = new BrowserWindow({
    width: 760,
    height: 880,
    show: false,
    webPreferences: { nodeIntegration: true, contextIsolation: false, sandbox: false }
  })
  try {
    const workerSource = fs.readFileSync(require.resolve('pdfjs-dist/build/pdf.worker.min.js')).toString('base64')
    const html = `<!doctype html><html><head><style>
      .textLayer { position:absolute; inset:0; overflow:hidden; line-height:1; text-align:initial; text-size-adjust:none; forced-color-adjust:none; transform-origin:0 0; caret-color:CanvasText; user-select:text; -webkit-user-select:text; }
      .textLayer span, .textLayer br { position:absolute; color:transparent; white-space:pre; cursor:text; user-select:text; -webkit-user-select:text; transform-origin:0% 0%; }
      .textLayer span.markedContent { top:0; height:0; }
      .textLayer span::selection { color:transparent; background:transparent; }
      .textLayer br::selection, .textLayer span.markedContent::selection { background:transparent; }
      .textLayer .endOfContent { display:block; position:absolute; inset:100% 0 0; z-index:-1; cursor:default; user-select:none; }
      .textLayer .endOfContent.active { top:0; }
    </style></head><body style="margin:0"><div id="page" style="position:relative;width:612px;height:792px"><div id="text" class="textLayer"></div></div><script>
      const pdfjsLib = require('pdfjs-dist')
      pdfjsLib.GlobalWorkerOptions.workerSrc = URL.createObjectURL(new Blob([atob('${workerSource}')], { type: 'text/javascript' }))
      window.run = async () => {
        const pdf = await pdfjsLib.getDocument({ data: Buffer.from('${selectionPdf()}', 'base64') }).promise
        const page = await pdf.getPage(1)
        const viewport = page.getViewport({ scale: 1 })
        const layer = document.querySelector('#text')
        layer.style.setProperty('--scale-factor', '1')
        await pdfjsLib.renderTextLayer({ textContentSource: page.streamTextContent(), container: layer, viewport, textDivs: [] }).promise
        const end = document.createElement('div')
        end.className = 'endOfContent'
        layer.append(end)
        layer.addEventListener('mousedown', event => {
          let adjustTop = event.target !== layer
          adjustTop &&= getComputedStyle(end).getPropertyValue('-moz-user-select') !== 'none'
          if (adjustTop) {
            const bounds = layer.getBoundingClientRect()
            const ratio = Math.max(0, (event.clientY - bounds.top) / bounds.height)
            end.style.top = (ratio * 100).toFixed(2) + '%'
          }
          end.classList.add('active')
        })
        layer.addEventListener('mouseup', () => {
          end.style.top = ''
          end.classList.remove('active')
        })
        return Array.from(layer.querySelectorAll('span')).map((span, index) => {
          const rect = span.getBoundingClientRect()
          return { index, text: span.textContent, left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom }
        }).filter(item => item.text.trim())
      }
    </script></body></html>`
    await window.loadURL(`data:text/html;base64,${Buffer.from(html).toString('base64')}`)
    window.showInactive()
    const lines = await window.webContents.executeJavaScript('window.run()')
    assert.ok(lines.length >= 3, JSON.stringify(lines))
    const first = lines.find(item => item.text.includes('First line'))
    const second = lines.find(item => item.text.includes('Second line'))
    assert.ok(first && second, JSON.stringify(lines))
    const start = { x: Math.round(first.right - 10), y: Math.round((first.top + first.bottom) / 2) }
    const end = { x: Math.round(second.right - 10), y: Math.round((second.top + second.bottom) / 2) }
    window.webContents.sendInputEvent({ type: 'mouseDown', ...start, button: 'left', clickCount: 1 })
    for (let index = 1; index <= 12; index += 1) {
      window.webContents.sendInputEvent({
        type: 'mouseMove',
        x: Math.round(start.x + (end.x - start.x) * index / 12),
        y: Math.round(start.y + (end.y - start.y) * index / 12),
        button: 'left'
      })
      await new Promise(resolve => setTimeout(resolve, 12))
    }
    window.webContents.sendInputEvent({ type: 'mouseUp', ...end, button: 'left', clickCount: 1 })
    await new Promise(resolve => setTimeout(resolve, 100))
    const selected = await window.webContents.executeJavaScript(`(() => {
      const selection = window.getSelection()
      return {
        text: selection.toString(),
        anchor: selection.anchorNode?.textContent,
        focus: selection.focusNode?.textContent,
        anchorOffset: selection.anchorOffset,
        focusOffset: selection.focusOffset,
        rangeCount: selection.rangeCount
      }
    })()`)
    console.log(JSON.stringify({ start, end, selected, lines }, null, 2))
    assert.doesNotMatch(selected.text, /Third line should stay out/)
    assert.match(selected.text, /Second line/)

    await window.webContents.executeJavaScript('window.getSelection().removeAllRanges()')
    const blankStart = { x: Math.round(second.left + 4), y: Math.round((second.top + second.bottom) / 2) }
    const blankEnd = { x: Math.round(second.right + 180), y: blankStart.y }
    window.webContents.sendInputEvent({ type: 'mouseDown', ...blankStart, button: 'left', clickCount: 1 })
    for (let index = 1; index <= 12; index += 1) {
      window.webContents.sendInputEvent({
        type: 'mouseMove',
        x: Math.round(blankStart.x + (blankEnd.x - blankStart.x) * index / 12),
        y: blankStart.y,
        button: 'left'
      })
      await new Promise(resolve => setTimeout(resolve, 12))
    }
    window.webContents.sendInputEvent({ type: 'mouseUp', ...blankEnd, button: 'left', clickCount: 1 })
    await new Promise(resolve => setTimeout(resolve, 100))
    const whitespaceSelection = await window.webContents.executeJavaScript('window.getSelection().toString()')
    console.log(JSON.stringify({ whitespaceSelection }, null, 2))
    assert.doesNotMatch(whitespaceSelection, /First line|Third line/)
    assert.match(whitespaceSelection, /Second line/)
    console.log('pdf selection check passed')
  } finally {
    window.destroy()
    app.quit()
  }
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
  app.quit()
})
