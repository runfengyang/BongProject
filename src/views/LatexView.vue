<script setup>
import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import LatexOverleafDialog from '../components/latex/LatexOverleafDialog.vue'
import LatexFolderPicker from '../components/latex/LatexFolderPicker.vue'
import { useThemeStore } from '../stores/theme-store'
import { modalBlocksNative } from '../utils/native-webview.mjs'

const props = defineProps({
  projectId: { type: Number, required: true },
  visible: { type: Boolean, default: true },
  file: { type: String, default: '' },
  sourceRoot: { type: String, default: '' },
  // 是否只用「仅编辑器」布局（默认 false 为 编辑器+PDF 分屏），切换原地生效不重载。
  editorOnly: { type: Boolean, default: false }
})
const emit = defineEmits(['target-change'])

const api = window.electronAPI?.texcraft
const latexApi = window.electronAPI?.latex
const { theme: hostTheme } = useThemeStore()

// 把当前主题的主色（--bm-primary）传给 TeXCraft：激活的图标按钮用它做底色，
// 与 AI 对话界面「新建对话」按钮的底色逻辑一致。
function probeCssColor(token) {
  const probe = document.createElement('span')
  probe.style.cssText = `position:absolute;left:-9999px;top:-9999px;visibility:hidden;pointer-events:none;color:var(${token})`
  document.documentElement.appendChild(probe)
  const value = getComputedStyle(probe).color
  probe.remove()
  // color-mix() computes to `color(srgb r g b)` with 0–1 floats; plain colours to `rgb(r, g, b)`.
  let rgb = null
  const srgb = value.match(/^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/)
  const plain = value.match(/^rgba?\(([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/)
  if (srgb) rgb = [srgb[1], srgb[2], srgb[3]].map(v => Math.round(Math.min(1, Math.max(0, Number(v))) * 255))
  else if (plain) rgb = [plain[1], plain[2], plain[3]].map(v => Math.round(Math.min(255, Math.max(0, Number(v)))))
  if (!rgb || rgb.some(v => !Number.isFinite(v))) return ''
  return '#' + rgb.map(v => v.toString(16).padStart(2, '0')).join('')
}
function pushTheme() {
  if (!api?.setTheme) return
  api.setTheme({
    theme: hostTheme.value,
    primary: probeCssColor('--bm-primary'),
    accent: probeCssColor('--bm-accent-blue'),
    text: probeCssColor('--bm-text-primary')
  }).catch(() => {})
}
watch(hostTheme, () => nextTick(pushTheme), { immediate: true })
const router = useRouter()
const host = ref(null)
const status = ref('empty')
const error = ref('')
const context = ref(null)
const overleafOpen = ref(false)
const notice = ref('')
const noticeKind = ref('info')
// 空状态里的「添加 Overleaf 项目」：先展开链接输入，再导入并打开。
const importOpen = ref(false)
const importUrl = ref('')
const importBusy = ref(false)
const importMessage = ref('')
const folderPicker = ref(null)

let observer = null
let scheduled = false
let token = 0
let active = true
let openedKey = ''
let opening = null
let failedKey = ''
let noticeTimer = null
let overleafTimer = null
let overleafTimer2 = null
let unsubscribeOverleaf = null
let unsubscribeError = null
let unsubscribeContext = null

const projectName = computed(() => context.value?.name || 'LaTeX')

function clean(message) {
  return String(message || '').replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
}

const OVERLEAF_ERRORS = {
  'Another paper is already synced with this Overleaf project.': '这个 Overleaf 项目已经和另一个本地项目同步了。',
  'This paper is already synced with Overleaf.': '这个本地项目已经和 Overleaf 同步了。',
  'Sign in to Overleaf first.': '请先登录 Overleaf。',
  'This paper is not synced with Overleaf.': '这个项目还没有和 Overleaf 同步。'
}
function translateOverleafError(message) {
  const text = String(message || '')
  return OVERLEAF_ERRORS[text] || text
}

function toast(message, kind = 'info') {
  notice.value = String(message || '')
  noticeKind.value = kind
  clearTimeout(noticeTimer)
  if (notice.value) noticeTimer = setTimeout(() => { notice.value = '' }, 5000)
}

function navbarOffset() {
  if (!document.body.classList.contains('bp-navbar-open')) return 0
  const value = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--bm-navbar-height'))
  return Number.isFinite(value) ? value : 45
}

function boundsFor() {
  if (!host.value) return null
  const rect = host.value.getBoundingClientRect()
  const offset = Math.min(rect.height, navbarOffset())
  return {
    x: rect.x,
    y: rect.y + offset,
    width: rect.width,
    height: Math.max(0, rect.height - offset)
  }
}

function shouldShowNative() {
  if (modalBlocksNative.value || !active || !props.visible || overleafOpen.value || !(props.file || props.sourceRoot)) return false
  const el = host.value
  if (!el || !el.isConnected) return false
  const rect = el.getBoundingClientRect()
  return rect.width > 0 && rect.height > 0
}

async function sync() {
  // The Overleaf dialog is renderer DOM: the native TeXCraft view would cover it, so hide the
  // view while the dialog is open.
  const hasTarget = Boolean(props.file || props.sourceRoot)
  if (!api || !shouldShowNative()) {
    // 无明确目标时停留在开始界面，绝不调用 api.open 触发后端的目录兜底。
    // 切走（别的项目、别的分区、Overleaf 视图）后，编辑器由别的页面接管；回来时要重新让宿主打开本项目。
    openedKey = ''
    if (!hasTarget && props.visible) {
      status.value = 'empty'
      error.value = ''
    }
    if (api) api.hide({ projectId: props.projectId }).catch(() => {})
    return
  }
  const current = ++token
  await nextTick()
  if (current !== token || !shouldShowNative()) return
  const bounds = boundsFor()
  if (!bounds || bounds.width <= 0 || bounds.height <= 0) { api.hide({ projectId: props.projectId }).catch(() => {}); return }
  const key = `${props.projectId}:${props.file || props.sourceRoot}`
  if (failedKey === key && status.value === 'error') return
  try {
    error.value = ''
    // 所有项目共用一个 TeXCraft 编辑器：每次切回来都让宿主打开本项目/文件夹（同一个入口宿主直接
    // 返回、不重新载入；换了项目则写入新快照并重新载入，约 1 秒）。
    if (openedKey !== key) {
      if (status.value !== 'ready') status.value = 'loading'
      if (!opening || opening.key !== key) {
        const mine = {
          key,
          promise: api.open({ projectId: props.projectId, file: props.file, sourceRoot: props.sourceRoot, bounds, layout: props.editorOnly ? 'editor' : 'split' })
        }
        opening = mine
        const clear = () => { if (opening === mine) opening = null }
        mine.promise.then(clear, clear)
      }
      const result = await opening.promise
      if (current !== token) return
      if (!shouldShowNative()) {
        api.hide({ projectId: props.projectId }).catch(() => {})
        return
      }
      openedKey = key
      failedKey = ''
      if (!context.value || context.value.root !== result.root || context.value.main !== result.main || context.value.papilotId !== result.papilotId || (context.value.boundPapilotId || '') !== (result.boundPapilotId || '') || context.value.name !== result.name || (context.value.relative || '') !== (result.relative || '')) {
        context.value = result
      }
      status.value = 'ready'
    }
    if (current !== token || !shouldShowNative()) return
    const freshBounds = boundsFor()
    if (!freshBounds || freshBounds.width <= 0 || freshBounds.height <= 0) { api.hide({ projectId: props.projectId }).catch(() => {}); return }
    await api.setBounds(freshBounds, { projectId: props.projectId }).catch(() => {})
    if (current !== token || !shouldShowNative()) return
    await api.show({ projectId: props.projectId }).catch(() => {})
  } catch (failure) {
    if (opening?.key === key) opening = null
    if (current !== token) return
    openedKey = ''
    api.hide({ projectId: props.projectId }).catch(() => {})
    const message = clean(failure?.message || failure)
    if (!props.file && !props.sourceRoot && /无法定位 LaTeX 项目目录/.test(message)) {
      status.value = 'empty'
      return
    }
    failedKey = key
    status.value = 'error'
    error.value = message
  }
}

function schedule() {
  if (scheduled) return
  scheduled = true
  window.requestAnimationFrame(() => { scheduled = false; void sync() })
}

function retry() {
  failedKey = ''
  openedKey = ''
  opening = null
  status.value = 'loading'
  error.value = ''
  schedule()
}

async function waitForOverleafSignIn() {
  for (let i = 0; i < 240; i++) {
    const settings = await latexApi.overleafSettings().catch(() => null)
    if (settings?.signedIn) return true
    if (!settings?.loginOpen && settings?.busy === '' && i > 2) return false
    await new Promise(resolve => setTimeout(resolve, 1000))
  }
  return false
}

async function runOverleafImport() {
  const url = importUrl.value.trim()
  if (!url || importBusy.value) return
  importBusy.value = true
  importMessage.value = ''
  try {
    if (!latexApi?.overleafImport) throw new Error('Overleaf 服务尚未就绪')
    let result = await latexApi.overleafImport(props.projectId, url).catch(failure => ({ ok: false, error: clean(failure?.message || failure), signIn: /sign in|signed out|登录/i.test(String(failure?.message || failure)) }))
    if (!result?.ok && (result.signIn || !(await latexApi.overleafSettings().catch(() => ({})))?.signedIn)) {
      // 未登录：先打开应用内登录窗，登录完成后再自动导入。
      importMessage.value = '请在弹出的窗口中登录 Overleaf…'
      await latexApi.overleafLoginStart().catch(() => {})
      const signed = await waitForOverleafSignIn()
      if (!signed) throw new Error('还没有登录 Overleaf')
      importMessage.value = '正在从 Overleaf 导入项目…'
      result = await latexApi.overleafImport(props.projectId, url)
    }
    if (!result?.ok) throw new Error(translateOverleafError(result?.error) || 'Overleaf 项目导入失败')
    const target = result.value || {}
    importOpen.value = false
    importUrl.value = ''
    importMessage.value = ''
    await router.push({ name: 'Project', params: { id: props.projectId, section: 'latex' }, query: { file: target.file, root: target.root } })
  } catch (failure) {
    importMessage.value = clean(failure?.message || failure)
  } finally {
    importBusy.value = false
  }
}

function pickLocalFolder() {
  folderPicker.value?.open()
}

function onFolderSelected(target) {
  const dir = String(target?.root || '')
  if (!dir) return
  openedKey = ''
  failedKey = ''
  importMessage.value = ''
  const query = { ...(router.currentRoute?.value?.query || {}), root: dir }
  delete query.file
  router.push({ name: 'Project', params: { id: props.projectId, section: 'latex' }, query }).catch(() => {})
}

function openOverleafDialog() {
  overleafOpen.value = true
  api?.hide?.({ projectId: props.projectId }).catch(() => {})
}

// 绑定 Overleaf 成功（新建了 Overleaf 文件夹）：关掉 Overleaf 面板，直接打开新文件夹里的主文档。
function onOverleafImported(target) {
  overleafOpen.value = false
  const root = String(target?.root || '')
  if (!root) { schedule(); return }
  router.push({ name: 'Project', params: { id: props.projectId, section: 'latex' }, query: { file: String(target?.file || root), root } }).catch(() => {})
}

function closeOverleafDialog() {
  overleafOpen.value = false
  schedule()
}

function onOverleafChanged() {
  toast('已更新 Overleaf 同步；磁盘上的改动会自动原地合并进编辑器，不会整页重载')
  clearTimeout(overleafTimer)
  clearTimeout(overleafTimer2)
  // syncFromDisk 现在只做增量原地合并（不 reload 页面）。
  overleafTimer = setTimeout(() => { void api?.syncFromDisk?.().catch(() => {}) }, 2000)
}

function onOverleafClosed() {
  closeOverleafDialog()
  clearTimeout(overleafTimer)
  overleafTimer = setTimeout(() => { void api?.syncFromDisk?.().catch(() => {}) }, 1500)
}

// editorOnly 变化时原地切换「仅编辑器 / 分屏」，不重载页面。
watch(() => props.editorOnly, value => {
  if (!props.visible || status.value !== 'ready') return
  api?.setLayout?.(value ? 'editor' : 'split').catch(() => {})
})

watch(() => [props.visible, props.file, props.sourceRoot, props.projectId, modalBlocksNative.value], () => {
  if (!props.visible) { api?.hide?.({ projectId: props.projectId }).catch(() => {}); return }
  schedule()
}, { immediate: true })
watch(overleafOpen, open => {
  if (open) api?.hide?.({ projectId: props.projectId }).catch(() => {})
  else schedule()
})
watch(() => props.projectId, () => {
  failedKey = ''
  openedKey = ''
  opening = null
  context.value = null
  status.value = 'empty'
})

onMounted(() => {
  observer = new ResizeObserver(schedule)
  if (host.value) observer.observe(host.value)
  window.addEventListener('resize', schedule)
  window.addEventListener('bp:navbar', schedule)
  window.addEventListener('bp:latex-native-resume', schedule)
  document.addEventListener('scroll', schedule, true)
  unsubscribeOverleaf = api?.onOverleafOpen?.(() => {
    // 本地模式打开别的目录时 papilotId 为空，退回用项目绑定的 Overleaf 文件夹的 Papilot 项目。
    if (context.value?.papilotId || context.value?.boundPapilotId) openOverleafDialog()
    else schedule()
  }) || null
  unsubscribeError = api?.onError?.(payload => {
    if (props.visible && payload?.message) toast(String(payload.message), 'error')
  }) || null
  // 在 TeXCraft 侧栏切文件夹/固定文件夹打开时，宿主直接切换了共享编辑器，不经过 Vue 路由：
  // 除更新本地 context 外，把实际打开的 root/file 上报给父组件记入 rememberedLatex，切 tab 回来才不会跳回默认主页。
  unsubscribeContext = api?.onContext?.(payload => {
    if (Number(payload?.projectId) !== props.projectId || !payload?.context) return
    context.value = payload.context
    emit('target-change', { file: String(payload.context.file || ''), root: String(payload.context.root || '') })
  }) || null
  schedule()
})
onActivated(() => {
  active = true
  schedule()
})
onDeactivated(() => {
  active = false
  token += 1
  openedKey = ''
  api?.hide?.({ projectId: props.projectId }).catch(() => {})
})
onBeforeUnmount(() => {
  active = false
  token += 1
  api?.hide?.({ projectId: props.projectId }).catch(() => {})
  observer?.disconnect()
  window.removeEventListener('resize', schedule)
  window.removeEventListener('bp:navbar', schedule)
  window.removeEventListener('bp:latex-native-resume', schedule)
  document.removeEventListener('scroll', schedule, true)
  unsubscribeOverleaf?.()
  unsubscribeError?.()
  unsubscribeContext?.()
  clearTimeout(noticeTimer)
  clearTimeout(overleafTimer)
  clearTimeout(overleafTimer2)
})
</script>

<template>
  <section class="bp-tc-view">
    <div class="bp-tc-body">
      <div v-if="status === 'empty' || status === 'error'" class="bp-tc-state">
        <template v-if="status === 'error'">
          <strong>LaTeX 工作区未能打开</strong>
          <p>{{ error }}</p>
          <div class="bp-tc-state-actions">
            <button type="button" class="bp-tc-btn is-primary" @click="retry">重试</button>
            <button v-if="!importOpen" type="button" class="bp-tc-btn" @click="importOpen = true">添加 Overleaf 项目</button>
          </div>
          <template v-if="importOpen">
            <div class="bp-tc-import">
              <input v-model="importUrl" class="bp-tc-input" type="url" placeholder="https://www.overleaf.com/project/..." aria-label="Overleaf 项目链接" :disabled="importBusy" @keydown.enter.prevent="runOverleafImport">
              <button type="button" class="bp-tc-btn is-primary" :disabled="importBusy || !importUrl.trim()" @click="runOverleafImport">{{ importBusy ? '导入中…' : '导入' }}</button>
              <button type="button" class="bp-tc-btn" :disabled="importBusy" @click="importOpen = false; importMessage = ''">取消</button>
            </div>
            <p v-if="importMessage" class="bp-tc-import-msg" role="status">{{ importMessage }}</p>
          </template>
        </template>
        <template v-else>
          <div class="bp-tc-start">
            <h2 class="bp-tc-start-title">LaTeX 工作区</h2>
            <div class="bp-tc-start-cards">
              <div class="bp-tc-start-card">
                <div class="bp-tc-start-copy">
                  <strong>打开本地文件夹</strong>
                  <p>选择一个 LaTeX 目录在 TeXCraft 中打开</p>
                </div>
                <div class="bp-tc-start-actions">
                  <button type="button" class="bp-tc-btn is-primary bp-tc-start-btn" :disabled="!projectId" @click="pickLocalFolder">
                    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/></svg>
                    <span>选择文件夹</span>
                  </button>
                </div>
              </div>
              <div class="bp-tc-start-card">
                <div class="bp-tc-start-copy">
                  <strong>绑定 Overleaf 项目</strong>
                  <p>导入 Overleaf 链接到本机并建立同步</p>
                </div>
                <div class="bp-tc-start-actions">
                  <input v-model="importUrl" class="bp-tc-input bp-tc-start-input" type="url" placeholder="https://www.overleaf.com/project/..." aria-label="Overleaf 项目链接" :disabled="importBusy" @keydown.enter.prevent="runOverleafImport">
                  <button type="button" class="bp-tc-btn is-primary bp-tc-start-btn" :disabled="importBusy || !importUrl.trim()" @click="runOverleafImport">
                    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.07 0l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.07 0l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>
                    <span>{{ importBusy ? '导入中…' : '导入并绑定' }}</span>
                  </button>
                  <p v-if="importMessage" class="bp-tc-start-msg" role="status">{{ importMessage }}</p>
                </div>
              </div>
            </div>
          </div>
        </template>
      </div>
      <div v-if="status === 'loading'" class="bp-tc-loading" role="status">
        <span class="bp-tc-spinner" aria-hidden="true"></span>
        <span>正在启动 TeXCraft 工作区并载入项目…</span>
      </div>
      <div ref="host" class="bp-tc-host" aria-label="TeX 编辑器"></div>
      <div v-if="notice" class="bp-tc-toast" :class="`is-${noticeKind}`" role="status">{{ notice }}</div>
    </div>

    <div v-if="overleafOpen && (context?.boundPapilotId || context?.papilotId)" class="bp-tc-overleaf-layer">
      <LatexOverleafDialog :pid="context.boundPapilotId || context.papilotId" :project-id="projectId" :project-name="projectName" @close="onOverleafClosed" @changed="onOverleafChanged" @imported="onOverleafImported" />
    </div>
    <LatexFolderPicker ref="folderPicker" :project-id="projectId" @select="onFolderSelected" />
  </section>
</template>

<style scoped>
.bp-tc-view { position: relative; display: flex; flex-direction: column; flex: 1; min-width: 0; min-height: 0; height: 100%; overflow: hidden; background: #f4f5f7; color: #1b1e23; }
.bp-tc-overleaf-layer { position: absolute; inset: 0; z-index: 5; display: flex; background: #fff; }
.bp-tc-body { position: relative; flex: 1; min-height: 0; min-width: 0; background: #f4f5f7; }
.bp-tc-host { position: absolute; inset: 0; }
.bp-tc-state { position: absolute; inset: 0; z-index: 2; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; padding: 32px; color: #5b626c; text-align: center; background: #f4f5f7; }
.bp-tc-state:has(.bp-tc-start) { padding: 24px; }
.bp-tc-state strong { color: #1b1e23; font-size: 14px; font-weight: 600; }
.bp-tc-state p { max-width: 440px; margin: 0; font-size: 12.5px; line-height: 1.6; }
.bp-tc-loading { position: absolute; inset: 0; z-index: 3; display: flex; align-items: center; justify-content: center; gap: 8px; color: #5b626c; font-size: 12.5px; background: #f4f5f7; }
.bp-tc-spinner { width: 18px; height: 18px; border: 2px solid rgba(37, 87, 214, .25); border-top-color: #2557d6; border-radius: 50%; animation: bp-tc-spin .8s linear infinite; }
@keyframes bp-tc-spin { to { transform: rotate(360deg); } }
.bp-tc-toast { position: absolute; z-index: 4; top: 10px; left: 50%; transform: translateX(-50%); max-width: 70%; padding: 4px 12px; border: 1px solid #e1e4e8; border-radius: 999px; background: rgba(255, 255, 255, .96); color: #1b1e23; box-shadow: 0 4px 16px rgba(15, 18, 22, .12); font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; pointer-events: none; }
.bp-tc-toast.is-ok { color: #17683b; }
.bp-tc-toast.is-error { color: #b0261a; }
.bp-tc-btn { height: 26px; padding: 0 12px; border: 1px solid #cfd4db; border-radius: 6px; background: #fff; color: #1b1e23; font: inherit; font-size: 12px; cursor: pointer; }
.bp-tc-btn:hover:not(:disabled) { background: #f1f3f6; }
.bp-tc-btn.is-primary { border-color: #2557d6; background: #2557d6; color: #fff; }
.bp-tc-import-btn { margin-top: 4px; }
.bp-tc-state-actions { display: flex; gap: 8px; }
.bp-tc-import { display: flex; gap: 8px; align-items: center; width: min(460px, 100%); }
.bp-tc-input { flex: 1; min-width: 0; height: 30px; padding: 0 12px; border: 1px solid #cfd4db; border-radius: 6px; background: #fff; color: #1b1e23; font: inherit; font-size: 12.5px; }
.bp-tc-input:focus { outline: none; border-color: #2557d6; box-shadow: 0 0 0 3px rgba(37, 87, 214, .12); }
.bp-tc-import-msg { color: #1b1e23; }
.bp-tc-import-hint { color: #8a919b; font-size: 11.5px; }
.bp-tc-start { width: min(640px, 100%); display: flex; flex-direction: column; gap: 16px; text-align: left; }
.bp-tc-start * { margin: 0; }
.bp-tc-start-title { color: #1b1e23; font-size: 18px; font-weight: 600; line-height: 24px; }
.bp-tc-start-cards { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
.bp-tc-start-card { display: flex; flex-direction: column; gap: 16px; padding: 16px; border: 1px solid #e3e6eb; border-radius: 12px; background: #fff; }
.bp-tc-start-copy { display: flex; flex-direction: column; gap: 8px; }
.bp-tc-start-copy strong { color: #1b1e23; font-size: 13px; font-weight: 600; line-height: 20px; }
.bp-tc-start-copy p { color: #6a717c; font-size: 12px; line-height: 18px; }
.bp-tc-start-actions { margin-top: auto; display: flex; flex-direction: column; gap: 8px; }
.bp-tc-start-btn { width: 100%; height: 32px; padding: 0 12px; border-radius: 8px; display: inline-flex; align-items: center; justify-content: center; gap: 4px; font-size: 12.5px; line-height: 16px; }
.bp-tc-btn.bp-tc-start-btn.is-primary { border: 0; background: color-mix(in srgb, var(--bm-accent-blue) 18%, var(--bm-bg-card)); color: color-mix(in srgb, var(--bm-accent-blue) 46%, var(--bm-text-primary)); box-shadow: none; }
.bp-tc-btn.bp-tc-start-btn.is-primary:hover:not(:disabled) { border: 0; background: color-mix(in srgb, var(--bm-accent-blue) 28%, var(--bm-bg-card)); color: var(--bm-text-primary); }
.bp-tc-start-btn:disabled, .bp-tc-btn.bp-tc-start-btn.is-primary:disabled { opacity: .45; cursor: default; }
.bp-tc-start-input { width: 100%; height: 32px; padding: 0 12px; border-radius: 8px; font-size: 12px; line-height: 16px; }
.bp-tc-start-msg { color: #b0261a; font-size: 12px; line-height: 16px; }
</style>
