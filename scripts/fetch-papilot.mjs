import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const VERSION = '0.18.0'
const targetDir = path.join(root, 'vendor', 'papilot')
const tmpDir = path.join(root, 'vendor', '.papilot-tmp')
const SOURCES = [
  `https://registry.npmmirror.com/papilot/-/papilot-${VERSION}.tgz`,
  `https://registry.npmjs.org/papilot/-/papilot-${VERSION}.tgz`
]

async function download(url) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return Buffer.from(await response.arrayBuffer())
}

async function main() {
  if (!process.argv.includes('--force') && fs.existsSync(path.join(targetDir, 'version.json')) && fs.existsSync(path.join(targetDir, 'node_modules', 'tsx'))) {
    console.log(`Papilot ${VERSION} 已存在：${path.relative(root, targetDir)}（用 --force 重新安装）`)
    return
  }
  fs.rmSync(tmpDir, { recursive: true, force: true })
  fs.mkdirSync(tmpDir, { recursive: true })

  let tarball = null
  let lastError = null
  for (const url of SOURCES) {
    try { tarball = await download(url); break } catch (error) { lastError = error }
  }
  if (!tarball) throw new Error(`下载 Papilot ${VERSION} 失败：${lastError?.message || lastError}`)
  const tgz = path.join(tmpDir, 'papilot.tgz')
  fs.writeFileSync(tgz, tarball)
  const extract = spawnSync('tar', ['-xzf', tgz, '-C', tmpDir, '--strip-components=1'], { stdio: 'inherit' })
  if (extract.status !== 0) throw new Error('解压 Papilot 失败')
  fs.rmSync(tgz, { force: true })

  const install = spawnSync('npm', ['install', '--omit=dev', '--no-audit', '--no-fund'], { cwd: tmpDir, stdio: 'inherit' })
  if (install.status !== 0) throw new Error('安装 Papilot 运行时依赖失败')

  // BongProject patch: a LaTeX folder inside a parent Git repository opens as its own project
  // (Papilot otherwise refuses it: "This folder belongs to a parent Git repository.").
  const importsFile = path.join(tmpDir, 'src', 'server', 'imports.ts')
  const importsText = fs.readFileSync(importsFile, 'utf8')
  const refuse = "  if (top && realPath(top) !== realPath(root)) throw new Error('This folder belongs to a parent Git repository. Select its root folder, or upload a copy.');\n"
  if (importsText.includes(refuse)) fs.writeFileSync(importsFile, importsText.replace(refuse, ''))
  // BongProject patch: a synced Overleaf import may be placed in a new folder the host chose
  // (the project's first source root) instead of the private papers directory (`imports.create`
  // gets an optional `destination`).
  let patchedImports = fs.readFileSync(importsFile, 'utf8')
  const importsDestination = [
    [
      "  async create(input: { path?: unknown; name?: unknown; zip?: unknown; files?: unknown; url?: unknown; sync?: unknown }, upload?: (root: string) => Promise<void>, signal?: AbortSignal) {\n    const id = randomUUID(); let root = '', copied = false, sourceName = '', overleaf: string | undefined, preset: { main?: string; compiler?: string } = {};\n",
      "  async create(input: { path?: unknown; name?: unknown; zip?: unknown; files?: unknown; url?: unknown; sync?: unknown; destination?: unknown }, upload?: (root: string) => Promise<void>, signal?: AbortSignal) {\n    const id = randomUUID(); let root = '', copied = false, sourceName = '', overleaf: string | undefined, preset: { main?: string; compiler?: string } = {};\n    // BongProject: a synced Overleaf import may be placed in a new folder the host chose\n    // (the project's source root) instead of the private papers directory.\n    const destination = typeof input.destination === 'string' && input.destination.trim() ? path.resolve(input.destination) : '';\n"
    ],
    [
      "        root = path.join(this.directory, 'papers', id); copied = true; fs.mkdirSync(root, { recursive: true, mode: 0o700 });\n        if (upload) await upload(root);\n",
      "        root = destination || path.join(this.directory, 'papers', id); copied = true; fs.mkdirSync(root, { recursive: true, mode: 0o700 });\n        if (upload) await upload(root);\n"
    ],
    [
      "      if (copied) fs.rmSync(path.join(this.directory, 'papers', id), { recursive: true, force: true });\n      if (overleaf) this.overleaf?.discard(overleaf);\n",
      "      if (copied) fs.rmSync(destination || path.join(this.directory, 'papers', id), { recursive: true, force: true });\n      if (overleaf) this.overleaf?.discard(overleaf);\n"
    ]
  ]
  for (const [find, replace] of importsDestination) {
    if (patchedImports.includes(find)) patchedImports = patchedImports.replace(find, replace)
  }
  fs.writeFileSync(importsFile, patchedImports)
  // The workspace accepts the same subfolder as a project root (`projectRoot`).
  const workspaceFile = path.join(tmpDir, 'src', 'server', 'workspace.ts')
  const workspaceText = fs.readFileSync(workspaceFile, 'utf8')
  const refuseRoot = "    if (realPath(git.stdout.trim()) !== root) throw new Error('Select the root directory of the Git repository.');\n"
  if (workspaceText.includes(refuseRoot)) fs.writeFileSync(workspaceFile, workspaceText.replace(refuseRoot, ''))
  // BongProject patch: a project folder with symlinks escaping it (virtual environments, tools,
  // data outside the paper) must still compile: skip such links in the build snapshot instead of
  // throwing "A link in the snapshot points outside the document".
  const gitFile = path.join(tmpDir, 'engine', 'src', 'core', 'git.ts')
  const gitText = fs.readFileSync(gitFile, 'utf8')
  const escapeLink = "          if (path.isAbsolute(link) || !resolved.startsWith(path.resolve(destination) + path.sep))\n            throw new GitError(`A link in the snapshot points outside the document: ${file}`);\n          links.push([target, link]);\n"
  if (gitText.includes(escapeLink)) fs.writeFileSync(gitFile, gitText.replace(escapeLink, '          if (path.isAbsolute(link) || !resolved.startsWith(path.resolve(destination) + path.sep)) continue;\n          links.push([target, link]);\n'))
  // BongProject patch: explicit main skips candidate enumeration; fallback documentFiles scan is budgeted
  // so large data repositories are never walked end to end on open.
  let importsBounded = fs.readFileSync(importsFile, 'utf8')
  const docFilesOrig = "export function documentFiles(root: string) {\n  const files: string[] = [], folders = [''];\n  while (folders.length) {\n    const folder = folders.pop()!;\n    for (const item of fs.readdirSync(path.join(root, folder), { withFileTypes: true })) {\n      if (skip(item.name) || ['build', 'out', 'output'].includes(item.name)) continue;\n      const file = path.posix.join(folder, item.name);\n      if (item.isDirectory()) folders.push(file);\n      else if (item.isFile() && DOCUMENT.test(file)) files.push(file);\n    }\n  }\n  return files.sort();\n}"
  const docFilesPatched = "export function documentFiles(root: string) {\n  // ponytail: BongProject folders can be data repositories with millions of entries; bound the fallback scan.\n  const files: string[] = [], folders = [''];\n  let visited = 0;\n  while (folders.length && files.length < 1000 && visited < 8000) {\n    const folder = folders.pop()!;\n    for (const item of fs.readdirSync(path.join(root, folder), { withFileTypes: true })) {\n      if (++visited > 8000) break;\n      if (skip(item.name) || ['build', 'out', 'output'].includes(item.name)) continue;\n      const file = path.posix.join(folder, item.name);\n      if (item.isDirectory()) folders.push(file);\n      else if (item.isFile() && DOCUMENT.test(file)) { files.push(file); if (files.length >= 1000) break; }\n    }\n  }\n  return files.sort();\n}"
  if (importsBounded.includes(docFilesOrig)) importsBounded = importsBounded.replace(docFilesOrig, docFilesPatched)
  const openFolderOrig = "  await repositoryRoot(root);\n  const detected = await inspectPaper(root);\n  if (detected.error) throw new Error(detected.error);\n  if (input.main === undefined && !detected.main) {\n    if (!detected.candidates.length) throw new Error('Select a folder containing the paper.');\n    return { name: path.basename(root), candidates: detected.candidates };\n  }\n  const main = input.main ?? detected.main;\n  if (!existingDocument(root, main)) throw new Error('Choose an existing TeX or Typst main file.');"
  const openFolderPatched = "  await repositoryRoot(root);\n  let main: string;\n  if (input.main !== undefined) {\n    if (!existingDocument(root, input.main)) throw new Error('Choose an existing TeX or Typst main file.');\n    main = input.main;\n  } else {\n    const detected = await inspectPaper(root);\n    if (detected.error) throw new Error(detected.error);\n    if (!detected.main) {\n      if (!detected.candidates.length) throw new Error('Select a folder containing the paper.');\n      return { name: path.basename(root), candidates: detected.candidates };\n    }\n    main = detected.main;\n  }"
  if (importsBounded.includes(openFolderOrig)) importsBounded = importsBounded.replace(openFolderOrig, openFolderPatched)
  fs.writeFileSync(importsFile, importsBounded)

  for (const file of ['dist/index.html', 'engine/dist/web/index.html', 'src/server/main.ts', 'node_modules/tsx/dist/cli.mjs']) {
    if (!fs.existsSync(path.join(tmpDir, file))) throw new Error(`Papilot 运行时不完整，缺少 ${file}`)
  }
  fs.writeFileSync(path.join(tmpDir, 'version.json'), JSON.stringify({ version: VERSION, product: 'Papilot', fetchedAt: new Date().toISOString() }, null, 2) + '\n')
  fs.rmSync(targetDir, { recursive: true, force: true })
  fs.renameSync(tmpDir, targetDir)
  console.log(`Papilot ${VERSION} 已安装到 ${path.relative(root, targetDir)}`)
}

main().catch(error => {
  fs.rmSync(tmpDir, { recursive: true, force: true })
  console.error(error?.message || error)
  process.exit(1)
})
