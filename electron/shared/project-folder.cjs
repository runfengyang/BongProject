const fs = require('node:fs')
const path = require('node:path')

function defaultProjectParent(documentsDir) {
  return path.join(String(documentsDir || ''), 'BongProject')
}

function makeProjectFolderAt(parentPath, rawName, fallbackParent = '') {
  const name = String(rawName || '').trim()
  if (!name || name.length > 80 || name === '.' || name === '..' || /[/\\:\0]/.test(name)) {
    throw new Error('请输入有效的项目名称（不能包含 / \\ : 等符号）')
  }
  const base = String(parentPath || '').trim() || String(fallbackParent || '').trim()
  if (!base) throw new Error('项目路径不能为空')
  const parent = path.resolve(base)
  const target = path.join(parent, name)
  if (path.dirname(target) !== parent) throw new Error('项目路径无效')
  fs.mkdirSync(parent, { recursive: true })
  if (fs.existsSync(target)) {
    if (!fs.statSync(target).isDirectory()) throw new Error('该路径下已有同名文件，请换一个名称')
    if (fs.readdirSync(target).length) throw new Error('同名文件夹已存在且不为空，请换一个名称')
  }
  fs.mkdirSync(target, { recursive: true })
  return target
}

// 主页 AI（hub）未绑定外部文件夹的新会话：分配到 hubRoot/chats/<时间戳-随机>/ 独立目录，避免多会话产物堆在根目录互相串读。
function allocateHubSessionDir(hubRoot, { boundFolder = '', cwd = '' } = {}) {
  const root = path.resolve(String(hubRoot || '').trim())
  if (!String(hubRoot || '').trim()) throw new Error('hub 工作目录不能为空')
  const bound = String(boundFolder || '').trim()
  const cwdAbs = cwd ? path.resolve(String(cwd)) : ''
  if (bound || (cwdAbs && cwdAbs !== root)) return { dir: cwdAbs || path.resolve(bound), isolated: false }
  const d = new Date()
  const pad = n => String(n).padStart(2, '0')
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
  const suffix = Math.random().toString(36).slice(2, 6)
  const dir = path.join(root, 'chats', `${stamp}-${suffix}`)
  fs.mkdirSync(dir, { recursive: true })
  return { dir, isolated: true }
}

module.exports = { defaultProjectParent, makeProjectFolderAt, allocateHubSessionDir }
