<script setup>
import { computed, nextTick, onBeforeUnmount, ref } from 'vue'

const emit = defineEmits(['saved', 'imported', 'close', 'open'])
const dialog = ref(null)
const tab = ref('search')
const settings = ref({ searchEngine: 'google', homepage: '', downloadDir: '', engines: [] })
const browsers = [
  { id: 'chrome', name: 'Google Chrome', short: 'Chrome' },
  { id: 'edge', name: 'Microsoft Edge', short: 'Edge' }
]
const browser = ref('chrome')
const browserMeta = computed(() => browsers.find(item => item.id === browser.value) || browsers[0])
const chromeState = ref({ browser: 'Chrome', profile: '', bookmarks: [], tree: [], settingsManaged: false, importedAt: 0, syncedAt: 0 })
const profiles = ref([])
const profileRestricted = ref(false)
const profileError = ref('')
const loading = ref(false)
const importing = ref(false)
const picking = ref(false)
const notice = ref('')
const selectedProfile = ref('')
const importBookmarks = ref(true)
const importSettings = ref(true)
let offChromeState = null

const tabs = [
  { id: 'search', label: '搜索引擎' },
  { id: 'chrome', label: '收藏夹与导入' },
  { id: 'download', label: '下载内容' }
]
const activeEngine = computed(() => (settings.value.engines || []).find(item => item.id === settings.value.searchEngine) || { id: 'google', name: 'Google', url: '' })
const bookmarkCount = computed(() => chromeState.value.bookmarks?.length || 0)
const selectedProfileInfo = computed(() => profiles.value.find(item => item.dir === selectedProfile.value) || null)
const cleanError = failure => String(failure?.message || failure).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')

async function load() {
  settings.value = await window.electronAPI.browser.settings.get()
  await loadBrowser()
}
async function loadBrowser() {
  profileError.value = ''
  const current = browser.value
  try {
    const [nextState, result] = await Promise.all([
      window.electronAPI.browser.imports.browserState(current),
      window.electronAPI.browser.imports.profiles(current)
    ])
    if (current !== browser.value) return
    chromeState.value = nextState
    profileRestricted.value = Boolean(result?.restricted)
    profiles.value = Array.isArray(result?.profiles) ? result.profiles : []
    if (chromeState.value.profileDir) selectedProfile.value = chromeState.value.profileDir
    else if (!profiles.value.some(item => item.dir === selectedProfile.value)) selectedProfile.value = profiles.value[0]?.dir || ''
  } catch (failure) {
    if (current !== browser.value) return
    profiles.value = []
    profileRestricted.value = false
    profileError.value = cleanError(failure)
  }
}
function chooseBrowser(id) {
  if (id === browser.value) return
  browser.value = id
  selectedProfile.value = ''
  notice.value = ''
  loadBrowser()
}
async function saveSettings(patch) {
  try {
    const payload = {
      searchEngine: patch.searchEngine ?? settings.value.searchEngine,
      homepage: patch.homepage ?? settings.value.homepage,
      downloadDir: patch.downloadDir ?? settings.value.downloadDir
    }
    settings.value = await window.electronAPI.browser.settings.save(payload)
    notice.value = '设置已保存'
    emit('saved', settings.value)
  } catch (failure) { notice.value = cleanError(failure) }
}
function chooseEngine(id) {
  if (id === settings.value.searchEngine) return
  settings.value.searchEngine = id
  saveSettings({ searchEngine: id })
}
async function chooseDownloadDir() {
  const directory = await window.electronAPI.browser.settings.pickDownloadDir().catch(() => '')
  if (!directory) return
  await saveSettings({ downloadDir: directory })
}
function resetDownloadDir() {
  saveSettings({ downloadDir: '' })
}
async function importChrome() {
  if (!selectedProfile.value || importing.value) return
  importing.value = true
  notice.value = ''
  try {
    const result = await window.electronAPI.browser.imports.import(browser.value, selectedProfile.value, {
      bookmarks: importBookmarks.value,
      settings: importSettings.value
    })
    chromeState.value = result
    await loadBrowser()
    settings.value = await window.electronAPI.browser.settings.get()
    notice.value = `已从 ${browserMeta.value.short} 导入 ${result.importedBookmarks} 个收藏${importSettings.value ? '，并同步了搜索引擎与下载设置' : ''}`
    emit('saved', settings.value)
    if (importBookmarks.value) emit('imported', { source: browser.value, bookmarks: result.bookmarks || [] })
  } catch (failure) { notice.value = cleanError(failure) }
  finally { importing.value = false }
}
async function syncChrome() {
  importing.value = true
  notice.value = ''
  try {
    const result = await window.electronAPI.browser.imports.sync(browser.value)
    chromeState.value = result
    settings.value = await window.electronAPI.browser.settings.get()
    notice.value = `已与 ${browserMeta.value.short} 同步`
    emit('saved', settings.value)
    emit('imported', { source: browser.value, bookmarks: result.bookmarks || [] })
  } catch (failure) { notice.value = cleanError(failure) }
  finally { importing.value = false }
}
async function pickBookmarks() {
  if (picking.value) return
  picking.value = true
  notice.value = ''
  try {
    const result = await window.electronAPI.browser.imports.pick(browser.value)
    if (!result) return
    chromeState.value = result
    selectedProfile.value = result.profileDir
    notice.value = `已手动导入 ${result.importedBookmarks ?? result.bookmarks?.length ?? 0} 个收藏`
    emit('saved', settings.value)
    emit('imported', { source: browser.value, bookmarks: result.bookmarks || [] })
  } catch (failure) {
    notice.value = cleanError(failure)
  } finally {
    picking.value = false
  }
}
function revealApp() {
  window.electronAPI.browser.imports.revealApp()
}
async function clearChrome() {
  if (!window.confirm(`清除从 ${browserMeta.value.short} 导入的收藏镜像？不影响 ${browserMeta.value.short} 本身，也不影响项目内的收藏。`)) return
  chromeState.value = await window.electronAPI.browser.imports.clear(browser.value)
  notice.value = `已清除 ${browserMeta.value.short} 导入数据`
}
function openPermission() {
  window.electronAPI.browser.imports.openPermission()
}
async function show(tabId = 'search') {
  tab.value = tabs.some(item => item.id === tabId) ? tabId : 'search'
  notice.value = ''
  loading.value = true
  try { await load() } catch (failure) { notice.value = cleanError(failure) }
  finally { loading.value = false }
  await nextTick()
  if (!dialog.value?.open) dialog.value?.showModal()
  emit('open')
  if (!offChromeState) offChromeState = window.electronAPI.browser.onImportState(() => { if (dialog.value?.open) loadBrowser() })
}
function hide() {
  dialog.value?.close()
}
onBeforeUnmount(() => { offChromeState?.() })
defineExpose({ show, hide })
</script>

<template>
  <dialog ref="dialog" class="bm-modal bp-dialog bs-dialog" aria-labelledby="bs-title" @close="emit('close')">
    <div class="bs-shell">
      <aside class="bs-nav">
        <h2>设置</h2>
        <button v-for="item in tabs" :key="item.id" type="button" class="bs-nav-item" :class="{ active: tab === item.id }" @click="tab = item.id">{{ item.label }}</button>
      </aside>
      <section class="bs-main">
        <header class="bs-head">
          <h3 id="bs-title">{{ tabs.find(item => item.id === tab)?.label }}</h3>
          <button type="button" class="bs-close" aria-label="关闭" @click="hide">×</button>
        </header>

        <p v-if="notice" class="bs-notice">{{ notice }}</p>

        <div v-if="tab === 'search'" class="bs-panel">
          <p class="bs-lead">地址栏中输入的内容不是网址时，会使用下面的搜索引擎。</p>
          <label v-for="engine in settings.engines" :key="engine.id" class="bs-radio" :class="{ active: settings.searchEngine === engine.id }" @click="chooseEngine(engine.id)">
            <input type="radio" name="bs-engine" :value="engine.id" :checked="settings.searchEngine === engine.id" @change="chooseEngine(engine.id)">
            <span class="bs-radio-dot" aria-hidden="true"></span>
            <span class="bs-engine-name">{{ engine.name }}</span>
            <span class="bs-engine-host">{{ engine.id === 'google' ? 'www.google.com' : 'www.bing.com' }}</span>
            <span v-if="settings.searchEngine === engine.id" class="bs-engine-current">默认</span>
          </label>
          <div class="bs-field">
            <label for="bs-homepage">主页</label>
            <div class="bs-field-row">
              <input id="bs-homepage" :value="settings.homepage" class="bm-form-control" placeholder="留空则使用新标签页" @change="saveSettings({ homepage: $event.target.value })">
              <span class="bs-field-hint">“更多 → 打开主页”会打开这个地址</span>
            </div>
          </div>
        </div>

        <div v-else-if="tab === 'chrome'" class="bs-panel">
          <p class="bs-lead">导入 Google Chrome 或 Microsoft Edge 的收藏夹和部分浏览器设置，单向导入到 BongProject（不会自动同步，需要更新时点「立即同步」；本应用不会写回浏览器）。</p>
          <div class="bs-browsers" role="tablist" aria-label="选择浏览器">
            <button
              v-for="item in browsers"
              :key="item.id"
              type="button"
              class="bs-browser"
              :class="{ active: browser === item.id }"
              role="tab"
              :aria-selected="browser === item.id"
              @click="chooseBrowser(item.id)"
            >{{ item.name }}</button>
          </div>
          <div v-if="profileError" class="bs-error">
            <p>{{ profileError }}</p>
            <div class="bs-error-actions">
              <button type="button" class="bm-btn bm-btn-ghost" @click="revealApp">在 Finder 中显示 App</button>
              <button type="button" class="bm-btn bm-btn-ghost" @click="openPermission">打开系统设置</button>
              <button type="button" class="bm-btn bm-btn-ghost" @click="loadBrowser">重试</button>
            </div>
          </div>
          <div v-else-if="profileRestricted" class="bs-restricted">
            <p v-if="browser === 'edge'">在 Microsoft Edge 中打开 edge://favorites/（收藏夹），点击右上角「…」→「导出收藏夹」，保存为 .html 文件。</p>
            <p v-else>在 Chrome 中按 ⌘+Option+B 打开书签管理器，点击右上角「三点」→「导出书签」，保存为 .html 文件。</p>
          </div>
          <template v-else>
            <p v-if="!profiles.length" class="bs-empty">没有找到 {{ browserMeta.short }} 配置。请确认已安装 {{ browserMeta.name }} 并至少创建过一个配置文件。</p>
            <label v-for="profile in profiles" :key="profile.dir" class="bs-radio" :class="{ active: selectedProfile === profile.dir }" @click="selectedProfile = profile.dir">
              <input v-model="selectedProfile" type="radio" name="bs-profile" :value="profile.dir">
              <span class="bs-radio-dot" aria-hidden="true"></span>
              <span class="bs-profile-name">{{ profile.name }}</span>
              <span class="bs-engine-host">{{ profile.bookmarks }} 个收藏</span>
            </label>
            <div v-if="profiles.length" class="bs-checks">
              <label><input v-model="importBookmarks" type="checkbox"> 导入收藏夹</label>
              <label><input v-model="importSettings" type="checkbox"> 导入搜索引擎、主页与下载位置</label>
            </div>
            <div v-if="profiles.length" class="bs-actions">
              <button type="button" class="bm-btn bm-btn-primary" :disabled="!selectedProfile || importing" @click="importChrome">{{ importing ? '处理中…' : `导入 ${browserMeta.short} 数据` }}</button>
              <button v-if="chromeState.profileDir" type="button" class="bm-btn bm-btn-ghost" :disabled="importing" @click="syncChrome">立即同步</button>
              <button v-if="chromeState.profileDir" type="button" class="bm-btn bm-btn-ghost" :disabled="importing" @click="clearChrome">清除导入</button>
            </div>
            <p v-if="chromeState.profileDir" class="bs-status">
              「{{ chromeState.profile }}」· {{ bookmarkCount }} 个收藏<span v-if="chromeState.syncedAt"> · 上次同步 {{ new Date(chromeState.syncedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) }}</span>
            </p>
            <p class="bs-hint">密码、Cookie 和浏览器扩展不会被导入：浏览器对它们做了系统级加密，Electron 内嵌浏览器也无法运行 Chrome 扩展。</p>
          </template>
          <div v-if="!profiles.length || profileRestricted" class="bs-manual">
            <button type="button" class="bm-btn bm-btn-primary" :disabled="picking" @click="pickBookmarks">{{ picking ? '选择中…' : '选择 Bookmarks 或书签 HTML' }}</button>
            <p class="bs-hint">选择刚才导出的 .html 文件（或 {{ browserMeta.short }} 配置目录里的 Bookmarks 文件）即可导入。</p>
          </div>
          <div v-else class="bs-manual is-secondary">
            <button type="button" class="bm-btn bm-btn-ghost" :disabled="picking" @click="pickBookmarks">{{ picking ? '选择中…' : '手动选择 Bookmarks 或书签 HTML' }}</button>
          </div>
        </div>

        <div v-else class="bs-panel">
          <p class="bs-lead">网页下载会先询问保存位置，默认使用下面的文件夹。</p>
          <div class="bs-field">
            <label>下载位置</label>
            <div class="bs-field-row">
              <input :value="settings.downloadDir || '系统默认下载文件夹'" class="bm-form-control" readonly>
              <button type="button" class="bm-btn bm-btn-ghost" @click="chooseDownloadDir">更改</button>
              <button type="button" class="bm-btn bm-btn-ghost" @click="resetDownloadDir">恢复默认</button>
            </div>
          </div>
        </div>
      </section>
    </div>
  </dialog>
</template>

<style scoped>
.bs-dialog { width: min(680px, 92vw); max-width: min(680px, 92vw); max-height: min(560px, 84vh); padding: 0; overflow: hidden; border: 1px solid color-mix(in srgb, var(--bm-text-primary) 8%, transparent); border-radius: 16px; box-shadow: 0 24px 64px rgb(0 0 0 / .2), 0 4px 14px rgb(0 0 0 / .06); }
.bs-dialog::before { display: none; }
.bs-dialog::backdrop { background: rgb(15 15 15 / .34); backdrop-filter: blur(3px); -webkit-backdrop-filter: blur(3px); }
.bs-shell { display: flex; min-height: 0; max-height: inherit; overflow: hidden; }
.bs-nav { width: 172px; flex: none; padding: 14px 10px; border-right: 1px solid var(--bm-border-subtle); background: var(--bm-bg-sidebar, #f7f7f7); }
.bs-nav h2 { margin: 2px 8px 12px; color: var(--bm-text-primary); font-family: var(--bm-font-ui); font-size: 15px; font-weight: 650; letter-spacing: -.01em; }
.bs-nav-item { display: block; width: 100%; padding: 6px 10px; border: 0; border-radius: 999px; background: transparent; color: var(--bm-text-secondary); font-family: var(--bm-font-ui); font-size: 12.5px; text-align: left; cursor: pointer; }
.bs-nav-item:hover { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.bs-nav-item.active { background: color-mix(in srgb, var(--bm-text-primary) 7%, transparent); color: var(--bm-text-primary); font-weight: 600; }
.bs-main { flex: 1; min-width: 0; min-height: 0; overflow-y: auto; padding: 14px 18px 16px; }
.bs-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; }
.bs-head h3 { margin: 0; color: var(--bm-text-primary); font-family: var(--bm-font-ui); font-size: 15px; font-weight: 650; letter-spacing: -.01em; }
.bs-close { display: inline-grid; place-items: center; width: 24px; height: 24px; padding: 0; border: 0; border-radius: 7px; background: transparent; color: var(--bm-text-muted); font-size: 17px; line-height: 1; cursor: pointer; }
.bs-close:hover { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.bs-panel { display: flex; flex-direction: column; gap: 7px; }
.bs-lead { margin: 0 0 2px; color: var(--bm-text-secondary); font-family: var(--bm-font-ui); font-size: 11.5px; line-height: 1.5; }
.bs-browsers { display: flex; gap: 6px; margin: 2px 0 4px; }
.bs-browser { flex: 1; min-height: 30px; padding: 0 10px; border: 1px solid color-mix(in srgb, var(--bm-text-primary) 11%, transparent); border-radius: 9px; background: transparent; color: var(--bm-text-secondary); font: 500 12px var(--bm-font-ui); cursor: pointer; transition: border-color 130ms ease, background 130ms ease, color 130ms ease; }
.bs-browser:hover { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.bs-browser.active { border-color: color-mix(in srgb, var(--bm-text-primary) 32%, transparent); background: color-mix(in srgb, var(--bm-text-primary) 5%, transparent); color: var(--bm-text-primary); font-weight: 600; }
.bs-radio { position: relative; display: flex; align-items: center; gap: 8px; padding: 7px 10px; border: 1px solid color-mix(in srgb, var(--bm-text-primary) 11%, transparent); border-radius: 10px; cursor: pointer; transition: border-color 130ms ease, background 130ms ease; }
.bs-radio:hover { background: var(--bm-bg-hover); }
.bs-radio.active { border-color: color-mix(in srgb, var(--bm-text-primary) 32%, transparent); background: color-mix(in srgb, var(--bm-text-primary) 3%, transparent); box-shadow: 0 0 0 1px color-mix(in srgb, var(--bm-text-primary) 20%, transparent) inset; }
.bs-radio input { position: absolute; opacity: 0; pointer-events: none; }
.bs-radio-dot { width: 14px; height: 14px; flex: none; border: 1.5px solid #9aa0a6; border-radius: 50%; }
.bs-radio.active .bs-radio-dot { border-color: #111; border-width: 4px; }
.bs-engine-name, .bs-profile-name { color: var(--bm-text-primary); font-family: var(--bm-font-ui); font-size: 12.5px; font-weight: 550; }
.bs-engine-host { margin-left: auto; color: var(--bm-text-muted); font-family: var(--bm-font-ui); font-size: 11px; }
.bs-engine-current { margin-left: 8px; padding: 1px 7px; border-radius: 999px; background: color-mix(in srgb, var(--bm-text-primary) 7%, transparent); color: var(--bm-text-secondary); font-size: 10px; font-weight: 500; }
.bs-field { margin-top: 4px; }
.bs-field > label { display: block; margin-bottom: 5px; color: var(--bm-text-secondary); font-family: var(--bm-font-ui); font-size: 11.5px; font-weight: 500; }
.bs-field-row { display: flex; align-items: center; gap: 8px; }
.bs-field-row .bm-form-control { flex: 1; min-width: 0; height: 34px; padding: 6px 10px; border: 1px solid color-mix(in srgb, var(--bm-text-primary) 11%, transparent); border-radius: 9px; background: color-mix(in srgb, var(--bm-bg-card) 96%, var(--bm-text-primary)); font: 400 12.5px/1.3 var(--bm-font-ui); box-shadow: none; }
.bs-field-row .bm-form-control:focus { outline: none; border-color: color-mix(in srgb, var(--bm-text-primary) 26%, transparent); box-shadow: 0 0 0 3px rgb(13 13 13 / .05); }
.bs-field-hint { color: var(--bm-text-muted); font-family: var(--bm-font-ui); font-size: 10.5px; }
.bs-checks { display: flex; flex-direction: column; gap: 5px; margin: 2px 0; color: var(--bm-text-secondary); font-family: var(--bm-font-ui); font-size: 11.5px; }
.bs-checks label { display: flex; align-items: center; gap: 7px; }
.bs-actions { display: flex; gap: 6px; margin-top: 4px; }
.bs-manual { display: flex; flex-direction: column; align-items: flex-start; gap: 6px; margin-top: 10px; padding-top: 10px; border-top: 1px dashed var(--bm-border-subtle); }
.bs-manual .bs-hint { margin: 0; }
.bs-manual.is-secondary { align-items: flex-start; }
.bs-restricted { padding: 9px 11px; border-radius: 9px; background: color-mix(in srgb, var(--bm-text-primary) 4%, transparent); color: var(--bm-text-secondary); font-family: var(--bm-font-ui); font-size: 11.5px; line-height: 1.55; }
.bs-restricted p { margin: 0; }
.bs-restricted strong { color: var(--bm-text-primary); font-weight: 600; }
.bs-status { margin: 2px 0 0; color: #1a73e8; font-family: var(--bm-font-ui); font-size: 11px; }
.bs-hint { margin: 6px 0 0; color: var(--bm-text-muted); font-family: var(--bm-font-ui); font-size: 10.5px; line-height: 1.5; }
.bs-empty { color: var(--bm-text-muted); font-family: var(--bm-font-ui); font-size: 11.5px; }
.bs-error { padding: 8px 10px; border-radius: 9px; background: color-mix(in srgb, #d93025 8%, var(--bm-bg-card)); color: #b42318; font-family: var(--bm-font-ui); font-size: 11.5px; }
.bs-error p { margin: 0 0 6px; line-height: 1.5; }
.bs-error-actions { display: flex; gap: 6px; }
.bs-notice { margin: 0 0 8px; padding: 6px 9px; border-radius: 8px; background: color-mix(in srgb, var(--bm-text-primary) 6%, transparent); color: var(--bm-text-secondary); font-family: var(--bm-font-ui); font-size: 11.5px; }
.bs-dialog .bm-btn { min-height: 30px; padding: 0 12px; border-radius: 999px; font: 500 11.5px var(--bm-font-ui); }
.bs-dialog .bm-btn-ghost { border: 0; background: transparent; color: var(--bm-text-secondary); }
.bs-dialog .bm-btn-ghost:hover:not(:disabled) { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.bs-dialog .bm-btn-primary { border: 0; background: var(--bm-primary); color: #fff; box-shadow: none; }
.bs-dialog .bm-btn-primary:hover:not(:disabled) { background: var(--bm-primary-hover); }
</style>
