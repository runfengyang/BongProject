<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'

const open = ref(false)
const checking = ref(false)
const currentVersion = ref('')
const result = ref(null)
const installError = ref('')
const progress = ref({ phase: 'idle', percent: 0 })
let offProgress = null
let offOpen = null
let offAvailable = null
let checkTimer = null
let initialTimer = null

const available = computed(() => Boolean(result.value?.available))
const busy = computed(() => ['downloading', 'extracting', 'installing'].includes(progress.value.phase))
const visible = computed(() => available.value || busy.value || open.value)
const pillLabel = computed(() => {
  if (progress.value.phase === 'downloading') return `下载中 ${progress.value.percent || 0}%`
  if (progress.value.phase === 'extracting') return '正在解压'
  if (progress.value.phase === 'installing') return '正在安装'
  return '更新'
})
const channelLabel = computed(() => (result.value?.channel === 'personal' ? '个人版' : result.value?.channel === 'release' ? '公开版' : ''))
const canInstall = computed(() => Boolean(
  result.value?.packaged
  && result.value?.platform === 'darwin'
  && (result.value?.asset || result.value?.parts?.length)
))
const buttonTitle = computed(() => (
  available.value ? `发现新版本 v${result.value?.latestVersion}` : '检查更新'
))

const checkNow = async (force = false) => {
  if (checking.value) return
  checking.value = true
  installError.value = ''
  if (!busy.value) progress.value = { phase: 'idle', percent: 0 }
  try {
    result.value = await window.electronAPI.checkForUpdates(force)
  } catch (error) {
    installError.value = error.message || '检查更新失败'
  } finally {
    checking.value = false
  }
}

const openManual = () => {
  open.value = true
  checkNow(true)
}

const install = async () => {
  if (!canInstall.value || busy.value) return
  installError.value = ''
  progress.value = { phase: 'downloading', percent: 0 }
  try {
    await window.electronAPI.downloadUpdate()
  } catch (error) {
    installError.value = error.message || '更新失败'
    progress.value = { phase: 'idle', percent: 0 }
  }
}

const installLocal = async () => {
  installError.value = ''
  try {
    await window.electronAPI.installLocalUpdate?.()
  } catch {
    // 主进程已弹出原生错误对话框
  }
}

const openRelease = () => {
  const url = result.value?.releaseUrl
  if (url) window.electronAPI.openExternalUrl(url)
}

const toggle = () => {
  open.value = !open.value
  if (open.value && !result.value && !checking.value) checkNow(true)
}

const onDocumentClick = event => {
  if (open.value && !event.target?.closest?.('.update-wrap')) open.value = false
}

const onKeydown = event => {
  if (event.key === 'Escape' && open.value) open.value = false
}

watch(open, value => {
  window.dispatchEvent(new CustomEvent('bp:update-panel', { detail: { open: value } }))
})

onMounted(async () => {
  try {
    currentVersion.value = await window.electronAPI.getAppVersion()
  } catch {}
  offProgress = window.electronAPI.onUpdateProgress?.(payload => {
    progress.value = payload || { phase: 'idle', percent: 0 }
    if (payload?.phase === 'error') installError.value = payload.message || '更新失败'
  }) || null
  offOpen = window.electronAPI.onUpdateOpen?.(() => openManual()) || null
  offAvailable = window.electronAPI.onUpdateAvailable?.(payload => {
    if (!busy.value && payload) result.value = payload
  }) || null
  document.addEventListener('click', onDocumentClick)
  document.addEventListener('keydown', onKeydown)
  initialTimer = window.setTimeout(() => checkNow(false), 1500)
  checkTimer = window.setInterval(() => checkNow(false), 30 * 60 * 1000)
})

onUnmounted(() => {
  document.removeEventListener('click', onDocumentClick)
  document.removeEventListener('keydown', onKeydown)
  if (initialTimer) window.clearTimeout(initialTimer)
  if (checkTimer) window.clearInterval(checkTimer)
  if (offProgress) offProgress()
  if (offOpen) offOpen()
  if (offAvailable) offAvailable()
})
</script>

<template>
  <div v-if="visible" class="update-wrap" :class="{ 'is-open': open }">
    <button
      type="button"
      class="bp-update-pill"
      :class="{ busy }"
      :title="buttonTitle"
      aria-label="有新版本可用，打开更新"
      :aria-expanded="open"
      @click.stop="toggle"
    >
      <svg v-if="!busy" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="8.5"/><path d="M12 7.6v8.4M8.2 12.2 12 16l3.8-3.8"/>
      </svg>
      <svg v-else class="spinner" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
        <path d="M12 3a9 9 0 1 0 9 9"/>
      </svg>
      <span>{{ pillLabel }}</span>
    </button>

    <Transition name="update-pop">
      <section v-if="open" class="update-panel" role="dialog" aria-label="软件更新" @click.stop>
        <header class="update-head">
          <div>
            <strong>{{ available ? `发现新版本 v${result.latestVersion}` : '软件更新' }}</strong>
            <small>当前版本 v{{ currentVersion || result?.currentVersion || '—' }}<template v-if="channelLabel"> · {{ channelLabel }}</template></small>
          </div>
          <button type="button" class="update-close" aria-label="关闭" @click="open = false">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>
          </button>
        </header>

        <div v-if="checking && progress.phase === 'idle'" class="update-state">正在检查更新…</div>

        <div v-else-if="progress.phase === 'downloading'" class="update-state">
          <div class="update-progress-label">
            <span>正在下载新版本</span>
            <span>{{ progress.percent || 0 }}%</span>
          </div>
          <div class="update-bar"><span :style="{ width: `${progress.percent || 0}%` }"></span></div>
        </div>

        <div v-else-if="progress.phase === 'extracting'" class="update-state">正在解压并校验更新包…</div>
        <div v-else-if="progress.phase === 'installing'" class="update-state">正在安装，应用即将自动重启…</div>

        <template v-else>
          <div v-if="installError" class="update-state error">{{ installError }}</div>
          <div v-else-if="result?.error" class="update-state error">{{ result.error }}</div>
          <div v-else-if="result?.reason === 'personal-build'" class="update-available">
            <p class="update-hint" style="margin-top: 0">个人完整版在本地构建后直接替换安装更新（包含 BongMaster 模块），不参与线上推送。也可手动选择 zip 覆盖更新。</p>
            <div class="update-actions">
              <button type="button" class="update-primary" @click="installLocal">选择本地 zip 更新…</button>
            </div>
          </div>
          <div v-else-if="result?.reason === 'no-release'" class="update-state">还没有可用的 Release。</div>
          <div v-else-if="result?.available" class="update-available">
            <div class="update-version">
              <span class="update-badge">新版本</span>
              <strong>v{{ result.latestVersion }}</strong>
            </div>
            <div v-if="result.notes" class="update-notes">{{ result.notes }}</div>
            <p v-if="!canInstall" class="update-hint">
              {{ result.platform !== 'darwin' ? '请前往 Release 页面下载对应平台的安装包。' : '开发模式不自动安装，请前往 Release 下载。' }}
            </p>
            <div class="update-actions">
              <button v-if="canInstall" type="button" class="update-primary" @click="install">
                下载并更新
              </button>
              <button type="button" class="update-secondary" @click="openRelease">
                {{ canInstall ? '查看 Release' : '前往 Release 下载' }}
              </button>
            </div>
          </div>
          <div v-else-if="result?.versionNewer" class="update-available">
            <div class="update-version">
              <span class="update-badge">新版本</span>
              <strong>v{{ result.latestVersion }}</strong>
            </div>
            <p class="update-hint">已发布新版本，但当前通道（{{ channelLabel || '当前版本' }}）的安装包尚未上传完成，请稍后再检查或前往 Release 页面。</p>
            <div class="update-actions">
              <button type="button" class="update-secondary" @click="openRelease">前往 Release 查看</button>
            </div>
          </div>
          <div v-else-if="result" class="update-state">已是最新版本 v{{ result.currentVersion || currentVersion }}</div>
          <div v-else class="update-state">暂时无法获取版本信息。</div>
        </template>

        <footer v-if="!checking && progress.phase === 'idle'" class="update-footer">
          <button type="button" class="update-link" @click="checkNow(true)">重新检查</button>
          <button v-if="result?.releaseUrl" type="button" class="update-link" @click="openRelease">Releases</button>
          <button type="button" class="update-link" @click="installLocal">本地 zip 更新…</button>
        </footer>
      </section>
    </Transition>
  </div>
</template>

<style scoped>
.update-wrap {
  position: relative;
  display: flex;
  align-items: center;
}

.bp-update-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 10px;
  border: 1px solid color-mix(in srgb, var(--bm-accent-blue) 26%, var(--bm-border-default));
  border-radius: 999px;
  background: color-mix(in srgb, var(--bm-accent-blue) 9%, var(--bm-bg-card));
  color: var(--bm-accent-blue);
  font: inherit;
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  transition: background 140ms ease, border-color 140ms ease;
}

.bp-update-pill:hover {
  background: color-mix(in srgb, var(--bm-accent-blue) 15%, var(--bm-bg-card));
}

.bp-update-pill.busy {
  border-color: var(--bm-border-default);
  background: var(--bm-bg-hover);
  color: var(--bm-text-secondary);
}

.bp-update-pill svg {
  width: 13px;
  height: 13px;
  flex: none;
}

.bp-update-pill .spinner {
  animation: update-spin 900ms linear infinite;
}

@keyframes update-spin {
  to { transform: rotate(360deg); }
}

.update-panel {
  position: absolute;
  top: calc(100% + 12px);
  right: 0;
  z-index: 1400;
  width: 340px;
  max-width: calc(100vw - 28px);
  padding: 12px;
  border: 1px solid var(--bm-border-default);
  border-radius: 11px;
  background: var(--bm-bg-card);
  color: var(--bm-text-primary);
  box-shadow: 0 16px 40px rgb(0 0 0 / 0.18);
}

.update-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--bm-border-subtle);
}

.update-head strong {
  display: block;
  font-size: 13px;
}

.update-head small {
  display: block;
  margin-top: 2px;
  color: var(--bm-text-muted);
  font-size: 10.5px;
}

.update-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--bm-text-muted);
  cursor: pointer;
}

.update-close svg {
  width: 13px;
  height: 13px;
}

.update-close:hover {
  background: var(--bm-bg-hover);
  color: var(--bm-text-primary);
}

.update-state {
  padding: 14px 2px;
  color: var(--bm-text-secondary);
  font-size: 12px;
}

.update-state.error {
  color: #d70015;
}

.update-progress-label {
  display: flex;
  justify-content: space-between;
  margin-bottom: 7px;
  font-size: 11.5px;
}

.update-bar {
  height: 6px;
  overflow: hidden;
  border-radius: 999px;
  background: var(--bm-bg-hover);
}

.update-bar span {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--bm-accent-blue);
  transition: width 160ms ease;
}

.update-available {
  padding-top: 10px;
}

.update-version {
  display: flex;
  align-items: center;
  gap: 7px;
  margin-bottom: 8px;
  font-size: 13px;
}

.update-badge {
  padding: 1px 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--bm-accent-blue) 13%, transparent);
  color: var(--bm-accent-blue);
  font-size: 10px;
  font-weight: 600;
}

.update-notes {
  max-height: 210px;
  overflow: auto;
  padding: 8px 9px;
  border: 1px solid var(--bm-border-subtle);
  border-radius: 8px;
  background: color-mix(in srgb, var(--bm-bg-hover) 46%, transparent);
  color: var(--bm-text-secondary);
  font-size: 11px;
  line-height: 1.55;
  white-space: pre-wrap;
}

.update-hint {
  margin: 7px 0 0;
  color: var(--bm-text-muted);
  font-size: 10.5px;
  line-height: 1.5;
}

.update-actions {
  display: flex;
  gap: 7px;
  margin-top: 10px;
}

.update-primary,
.update-secondary {
  height: 29px;
  padding: 0 11px;
  border-radius: 7px;
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}

.update-primary {
  border: 1px solid var(--bm-primary);
  background: var(--bm-primary);
  color: #fff;
}

.update-primary:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.update-secondary {
  border: 1px solid var(--bm-border-default);
  background: var(--bm-bg-card);
  color: var(--bm-text-secondary);
}

.update-secondary:hover,
.update-close:hover {
  background: var(--bm-bg-hover);
}

.update-footer {
  display: flex;
  gap: 12px;
  margin-top: 9px;
  padding-top: 8px;
  border-top: 1px solid var(--bm-border-subtle);
}

.update-link {
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--bm-accent-blue);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}

.update-pop-enter-active,
.update-pop-leave-active {
  transition: opacity 120ms ease, transform 120ms ease;
}

.update-pop-enter-from,
.update-pop-leave-to {
  opacity: 0;
  transform: translateY(-4px);
}
</style>
