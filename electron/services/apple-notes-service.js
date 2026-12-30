// 推送便签至 macOS「备忘录」（Apple Notes）：移植自 BongMaster apple-notes-service.js 的格式与流程，
// 适配 BongProject 图片目录（note-images/notepad/...）与应用名（自动化权限报错）。
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { execFile } = require('node:child_process')
const { marked } = require('marked')
const katex = require('katex')

marked.use({ gfm: true, breaks: true })

class AppleNotesService {
  constructor(options = {}) {
    this.imageBaseDir = options.imageBaseDir || ''
    this.tempDir = options.tempDir || path.join(os.tmpdir(), 'bongproject-apple-notes')
  }

  buildPayload(note, options = {}) {
    const title = String(note.title || '').trim() || '无标题便签'
    const content = this.stripLeadingTitle(note.content || '', title)
    const contentHtml = this.renderMarkdown(content, options)
    const metadataHtml = this.buildMetadataHtml(note)
    return { title, body: this.wrapHtmlBody(contentHtml, metadataHtml) }
  }

  stripLeadingTitle(content, title) {
    const normalizedTitle = this.plainTitleLine(title)
    if (!normalizedTitle) return content
    const lines = String(content || '').split(/\r?\n/)
    const index = lines.findIndex(line => line.trim())
    if (index === -1) return content
    if (this.plainTitleLine(lines[index]) !== normalizedTitle) return content
    lines.splice(index, 1)
    if (lines[index] !== undefined && !lines[index].trim()) lines.splice(index, 1)
    return lines.join('\n')
  }

  plainTitleLine(line) {
    const text = String(line || '').trim()
    const heading = /^#{1,6}\s+(.*)$/.exec(text)
    const html = /^<h[1-6][^>]*>(.*?)<\/h[1-6]>$/i.exec(text)
    return String(heading?.[1] ?? html?.[1] ?? text)
      .replace(/<[^>]+>/g, '')
      .replace(/[*_`~]/g, '')
      .replace(/\s+#+\s*$/, '')
      .trim()
  }

  escapeHtml(text) {
    return String(text || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
  }

  renderMarkdown(content, options = {}) {
    if (!content || typeof content !== 'string') return '<p><br></p>'
    const withMath = options.mathMode === 'latex' ? this.replaceMathWithLatexCode(content) : this.replaceMathTokens(content)
    const processedContent = withMath.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (match, alt, src) => {
      if (/^(https?:|data:|file:)/i.test(src)) return match
      return `![${alt}](${this.resolveLocalImagePath(src)})`
    })
    try {
      return this.sanitizeHtml(marked.parse(processedContent))
    } catch {
      return `<p>${this.escapeHtml(content).replace(/\n/g, '<br>')}</p>`
    }
  }

  replaceMathWithLatexCode(content) {
    if (!content || typeof content !== 'string') return ''
    let processed = content.replace(/\$\$([\s\S]+?)\$\$/g, (_, tex) => `\n\n\`\`\`latex\n${String(tex || '').trim()}\n\`\`\`\n\n`)
    processed = processed.replace(/\\\[([\s\S]+?)\\\]/g, (_, tex) => `\n\n\`\`\`latex\n${String(tex || '').trim()}\n\`\`\`\n\n`)
    processed = processed.replace(/\\\(([^\n]+?)\\\)/g, (match, tex) => `\`${String(tex || '').trim()}\``)
    processed = processed.replace(/(^|[^\\$])\$([^\n$]+?)\$/g, (match, prefix, tex) => `${prefix}\`${String(tex || '').trim()}\``)
    return processed
  }

  replaceMathTokens(content, mode = 'apple-notes') {
    if (!content || typeof content !== 'string') return ''
    let processed = content.replace(/\$\$([\s\S]+?)\$\$/g, (_, tex) => `\n\n${this.renderMath(tex, true, mode)}\n\n`)
    processed = processed.replace(/\\\[([\s\S]+?)\\\]/g, (_, tex) => `\n\n${this.renderMath(tex, true, mode)}\n\n`)
    processed = processed.replace(/\\\(([^\n]+?)\\\)/g, (match, tex) => this.renderMath(tex, false, mode))
    processed = processed.replace(/(^|[^\\$])\$([^\n$]+?)\$/g, (match, prefix, tex) => `${prefix}${this.renderMath(tex, false, mode)}`)
    return processed
  }

  renderMath(tex, displayMode = false, mode = 'apple-notes') {
    const cleanTex = String(tex || '').trim()
    if (!cleanTex) return ''
    try {
      const output = mode === 'pdf' ? 'html' : 'mathml'
      const rendered = katex.renderToString(cleanTex, { displayMode, throwOnError: false, output })
      if (output === 'html') return rendered
      const style = displayMode ? 'display:block;margin:10px 0;overflow-x:auto;' : 'display:inline-block;vertical-align:middle;'
      return `<span style="${style}">${rendered}</span>`
    } catch {
      return displayMode ? `<pre>${this.escapeHtml(cleanTex)}</pre>` : `<code>${this.escapeHtml(cleanTex)}</code>`
    }
  }

  resolveLocalImagePath(src) {
    const raw = String(src || '').trim()
    const cleanSrc = raw.replace(/^\.?\//, '')
    if (this.imageBaseDir) {
      const base = path.resolve(this.imageBaseDir)
      const candidate = path.resolve(base, cleanSrc)
      const rel = path.relative(base, candidate)
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel) && (cleanSrc.startsWith('notepad/') || fs.existsSync(candidate))) {
        return pathToFileURL(candidate).href
      }
    }
    return pathToFileURL(path.resolve(raw)).href
  }

  buildMetadataHtml(note) {
    const rows = [
      '<strong>BongProject</strong>',
      `分类: ${this.escapeHtml(note.category || '无')}`,
      note.updated_at ? `BongProject 更新时间: ${this.escapeHtml(note.updated_at)}` : null
    ].filter(Boolean)
    return `<hr><p>${rows.join('<br>')}</p>`
  }

  wrapHtmlBody(contentHtml, metadataHtml) {
    return `${contentHtml || '<p><br></p>'}${metadataHtml || ''}`
  }

  sanitizeHtml(html) {
    return String(html || '')
      .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, '')
      .replace(/<style[\s\S]*?>[\s\S]*?<\/style>/gi, '')
      .replace(/<iframe[\s\S]*?>[\s\S]*?<\/iframe>/gi, '')
      .replace(/\son\w+="[^"]*"/gi, '')
      .replace(/\son\w+='[^']*'/gi, '')
      .replace(/\s(href|src)="javascript:[^"]*"/gi, ' $1="#"')
      .replace(/\s(href|src)='javascript:[^']*'/gi, " $1='#'")
  }

  hashSnapshot(title, body) {
    return crypto.createHash('sha256').update(`${title || ''}\0${body || ''}`).digest('hex')
  }

  async createNote(payload) {
    return this.runNotesScript('create', payload)
  }

  async getNote(appleNoteId) {
    return this.runNotesScript('get', { appleNoteId })
  }

  async updateNote(appleNoteId, payload) {
    return this.runNotesScript('update', { ...payload, appleNoteId })
  }

  async runNotesScript(action, data) {
    if (process.platform !== 'darwin') {
      return { success: false, status: 'unsupported', error: '推送到 Apple 备忘录仅支持 macOS。' }
    }

    fs.mkdirSync(this.tempDir, { recursive: true })
    const nonce = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}`
    const titlePath = path.join(this.tempDir, `${nonce}-title.txt`)
    const bodyPath = path.join(this.tempDir, `${nonce}-body.txt`)
    const outputTitlePath = path.join(this.tempDir, `${nonce}-out-title.txt`)
    const outputBodyPath = path.join(this.tempDir, `${nonce}-out-body.txt`)

    if (data.title !== undefined) fs.writeFileSync(titlePath, data.title || '', 'utf8')
    if (data.body !== undefined) fs.writeFileSync(bodyPath, data.body || '', 'utf8')

    const script = `
on readTextFile(posixPath)
  set fileRef to open for access (POSIX file posixPath) without write permission
  try
    set fileContents to read fileRef as «class utf8»
    close access fileRef
    return fileContents
  on error errMsg
    try
      close access fileRef
    end try
    error errMsg
  end try
end readTextFile

on writeTextFile(posixPath, fileContents)
  set fileRef to open for access (POSIX file posixPath) with write permission
  try
    set eof fileRef to 0
    write fileContents to fileRef as «class utf8»
    close access fileRef
  on error errMsg
    try
      close access fileRef
    end try
    error errMsg
  end try
end writeTextFile

on findNoteById(noteId)
  tell application "Notes"
    repeat with oneAccount in accounts
      repeat with oneFolder in folders of oneAccount
        try
          return first note of oneFolder whose id is noteId
        end try
      end repeat
    end repeat
  end tell
  return missing value
end findNoteById

on writeSnapshot(theNote, titleOutputPath, bodyOutputPath)
  tell application "Notes"
    set noteTitle to name of theNote
    set noteBody to body of theNote
    set noteId to id of theNote
  end tell
  my writeTextFile(titleOutputPath, noteTitle)
  my writeTextFile(bodyOutputPath, noteBody)
  return "OK" & tab & noteId
end writeSnapshot

on run argv
  set actionName to item 1 of argv
  set noteIdArg to item 2 of argv
  set titleInputPath to item 3 of argv
  set bodyInputPath to item 4 of argv
  set titleOutputPath to item 5 of argv
  set bodyOutputPath to item 6 of argv

  tell application "Notes"
    if actionName is "create" then
      set noteTitle to my readTextFile(titleInputPath)
      set noteBody to my readTextFile(bodyInputPath)
      try
        set targetFolder to folder "Notes"
        set newNote to make new note at targetFolder with properties {name:noteTitle, body:noteBody}
      on error
        set newNote to make new note with properties {name:noteTitle, body:noteBody}
      end try
      return my writeSnapshot(newNote, titleOutputPath, bodyOutputPath)
    end if
  end tell

  set targetNote to my findNoteById(noteIdArg)
  if targetNote is missing value then
    return "NOT_FOUND"
  end if

  if actionName is "get" then
    return my writeSnapshot(targetNote, titleOutputPath, bodyOutputPath)
  end if

  if actionName is "update" then
    set noteBody to my readTextFile(bodyInputPath)
    tell application "Notes"
      set body of targetNote to noteBody
    end tell
    return my writeSnapshot(targetNote, titleOutputPath, bodyOutputPath)
  end if

  return "ERROR" & tab & "Unknown action"
end run
`

    const args = ['-e', script, action, data.appleNoteId || '', titlePath, bodyPath, outputTitlePath, outputBodyPath]

    try {
      const stdout = await new Promise((resolve, reject) => {
        execFile('osascript', args, { timeout: 120000, killSignal: 'SIGKILL', maxBuffer: 10 * 1024 * 1024 }, (error, out, err) => {
          if (error) {
            reject(new Error(err || error.message))
            return
          }
          resolve(String(out || '').trim())
        })
      })

      if (stdout === 'NOT_FOUND') return { success: false, status: 'not_found' }
      if (stdout.startsWith('ERROR')) return { success: false, status: 'error', error: stdout }

      const [, appleNoteId] = stdout.split('\t')
      const title = fs.existsSync(outputTitlePath) ? fs.readFileSync(outputTitlePath, 'utf8') : ''
      const body = fs.existsSync(outputBodyPath) ? fs.readFileSync(outputBodyPath, 'utf8') : ''
      return { success: true, appleNoteId, title, body, appleHash: this.hashSnapshot(title, body) }
    } catch (error) {
      return { success: false, status: 'error', error: this.formatAutomationError(error.message) }
    } finally {
      for (const filePath of [titlePath, bodyPath, outputTitlePath, outputBodyPath]) {
        try { if (fs.existsSync(filePath)) fs.unlinkSync(filePath) } catch { /* ignore temp cleanup */ }
      }
    }
  }

  formatAutomationError(message) {
    if (/-1743|not authorized|not allowed|AppleEvent|automation/i.test(String(message || ''))) {
      return 'macOS 拒绝了 BongProject 控制「备忘录」（Apple Notes）。请在“系统设置 -> 隐私与安全性 -> 自动化”里允许 BongProject 控制 Notes（备忘录）。'
    }
    return message || 'Apple Notes 同步失败'
  }
}

// 与 BongMaster handleAppleNotesSync 相同的状态机：首次创建、按 appleHash 检测外部冲突、not_found 支持重建。
// 返回 { result, linkData }；linkData 非空时由调用方落库。
async function syncNoteToAppleNotes({ service, note, link, options = {} }) {
  const payload = service.buildPayload(note, { mathMode: 'latex' })
  const sourceHash = service.hashSnapshot(payload.title, payload.body)

  if (!link || options.recreate === true) {
    const created = await service.createNote(payload)
    if (!created.success) return { result: created, linkData: null }
    return {
      result: {
        success: true,
        status: link ? 'recreated' : 'created',
        appleNoteId: created.appleNoteId,
        syncedAt: new Date().toISOString()
      },
      linkData: {
        apple_note_id: created.appleNoteId,
        apple_note_title: created.title,
        last_synced_hash: sourceHash,
        last_synced_apple_hash: created.appleHash
      }
    }
  }

  const currentAppleNote = await service.getNote(link.apple_note_id)
  if (!currentAppleNote.success) return { result: currentAppleNote, linkData: null }

  if (options.force !== true && link.last_synced_apple_hash && currentAppleNote.appleHash !== link.last_synced_apple_hash) {
    return {
      result: {
        success: false,
        status: 'conflict',
        appleNoteId: link.apple_note_id,
        appleNoteTitle: currentAppleNote.title,
        error: 'Apple Notes 中的对应便签自上次同步后被修改过。'
      },
      linkData: null
    }
  }

  const updated = await service.updateNote(link.apple_note_id, payload)
  if (!updated.success) return { result: updated, linkData: null }

  return {
    result: {
      success: true,
      status: 'updated',
      appleNoteId: updated.appleNoteId,
      syncedAt: new Date().toISOString()
    },
    linkData: {
      apple_note_id: updated.appleNoteId,
      apple_note_title: updated.title,
      last_synced_hash: sourceHash,
      last_synced_apple_hash: updated.appleHash
    }
  }
}

module.exports = { AppleNotesService, syncNoteToAppleNotes }
