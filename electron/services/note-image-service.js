const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')

const SUPPORTED_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg']

class NoteImageService {
  constructor({ localBaseDir, linkedBaseDir }) {
    this.localBaseDir = localBaseDir
    this.linkedBaseDir = linkedBaseDir
  }

  baseDirFor(linked) {
    return linked ? this.linkedBaseDir : this.localBaseDir
  }

  fileBaseDir(linked) {
    const dir = this.baseDirFor(linked)
    fs.mkdirSync(dir, { recursive: true })
    return dir
  }

  saveImage(linked, noteId, imageData, ext) {
    try {
      if (noteId === null || noteId === undefined || String(noteId).trim() === '') {
        throw new Error('缺少便签 ID')
      }
      if (!imageData) throw new Error('缺少图片数据')
      let buffer = imageData
      if (Array.isArray(imageData)) buffer = Buffer.from(imageData)
      else if (typeof imageData === 'string') {
        const base64 = imageData.includes(',') ? imageData.split(',').pop() : imageData
        buffer = Buffer.from(base64, 'base64')
      }
      if (!Buffer.isBuffer(buffer) || !buffer.length) throw new Error('图片数据无效')

      const cleanExt = String(ext || '').replace(/^\./, '').toLowerCase()
      if (!SUPPORTED_EXTENSIONS.includes(cleanExt)) throw new Error(`不支持的图片格式：${ext}`)

      const safeNoteId = String(noteId).replace(/[^A-Za-z0-9_-]/g, '_')
      const noteDir = path.join(this.fileBaseDir(linked), 'notepad', safeNoteId)
      fs.mkdirSync(noteDir, { recursive: true })
      const filename = `${crypto.randomUUID()}.${cleanExt}`
      const fullPath = path.join(noteDir, filename)
      fs.writeFileSync(fullPath, buffer)
      return {
        success: true,
        relativePath: `/notepad/${safeNoteId}/${filename}`,
        fullPath,
        filename
      }
    } catch (failure) {
      return { success: false, error: String(failure?.message || failure) }
    }
  }
}

module.exports = { NoteImageService }
