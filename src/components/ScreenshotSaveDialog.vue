<template>
  <dialog ref="dialogRef" class="bm-modal bp-dialog wb-picker ss-save-dialog" aria-labelledby="ss-save-title" @cancel.prevent="cancel" @close="onDialogClosed">
    <header class="bm-modal-header wb-picker-head">
      <h2 id="ss-save-title">保存截图</h2>
      <button type="button" class="bm-modal-close" aria-label="关闭" @click="cancel">×</button>
    </header>
    <div class="wb-picker-finder bp-asset-finder">
      <section class="bp-finder" aria-label="选择保存位置">
        <aside class="bp-finder-sidebar" aria-label="位置">
          <section v-if="projectPlaces.length" class="bp-finder-side-section">
            <div class="bp-finder-side-head"><h2 class="bp-finder-side-title">项目目录</h2></div>
            <button
              v-for="place in projectPlaces"
              :key="`p-${place.path}`"
              type="button"
              class="bp-finder-source"
              :class="{ active: currentPath === place.path }"
              :title="place.path"
              @click="goDir(place.path)"
            >
              <span class="bp-finder-folder-icon" aria-hidden="true"><svg viewBox="0 0 16 16"><path d="M1.6 3.9c0-.7.6-1.3 1.3-1.3h2.9l1.5 1.7h5.4c.7 0 1.3.6 1.3 1.3v6.1c0 .7-.6 1.3-1.3 1.3H2.9c-.7 0-1.3-.6-1.3-1.3Z"/></svg></span>
              <span>{{ place.label }}</span>
            </button>
          </section>
          <section class="bp-finder-side-section">
            <div class="bp-finder-side-head"><h2 class="bp-finder-side-title">位置</h2></div>
            <button
              v-for="place in commonPlaces"
              :key="`c-${place.path}`"
              type="button"
              class="bp-finder-source"
              :class="{ active: currentPath === place.path }"
              :title="place.path"
              @click="goDir(place.path)"
            >
              <span class="bp-finder-folder-icon" aria-hidden="true"><svg viewBox="0 0 16 16"><path d="M1.6 3.9c0-.7.6-1.3 1.3-1.3h2.9l1.5 1.7h5.4c.7 0 1.3.6 1.3 1.3v6.1c0 .7-.6 1.3-1.3 1.3H2.9c-.7 0-1.3-.6-1.3-1.3Z"/></svg></span>
              <span>{{ place.label }}</span>
            </button>
          </section>
        </aside>
        <div class="bp-finder-content">
          <header class="bp-finder-toolbar">
            <div class="bp-finder-nav">
              <button type="button" class="bp-finder-tool" title="返回上一级" aria-label="返回上一级" :disabled="!listing.parent" @click="goUp">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="m5 14.5 7-7 7 7"/></svg>
              </button>
            </div>
            <div class="bp-finder-breadcrumb" aria-label="当前位置">
              <template v-for="(crumb, index) in crumbs" :key="crumb.path">
                <span v-if="index" aria-hidden="true">›</span>
                <button v-if="!crumb.current" type="button" :title="`回到 ${crumb.name}`" @click="goDir(crumb.path)">{{ crumb.name }}</button>
                <button v-else type="button" aria-current="location">{{ crumb.name }}</button>
              </template>
            </div>
            <span class="ss-save-dims" v-if="request">{{ request.width }} × {{ request.height }}</span>
          </header>
          <p v-if="error" class="bp-notice wb-picker-notice" role="status">{{ error }}</p>
          <div class="bp-finder-main">
            <section class="bp-finder-list" aria-label="文件夹列表">
              <div class="bp-finder-list-body">
                <div class="bp-finder-table-wrap">
                  <table v-if="folderEntries.length" class="bp-finder-table">
                    <colgroup><col><col style="width: 132px"></colgroup>
                    <thead>
                      <tr>
                        <th scope="col" class="bp-col-name">名称</th>
                        <th scope="col" class="bp-col-time">修改时间</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr
                        v-for="entry in folderEntries"
                        :key="entry.path"
                        :class="{ selected: selectedPath === entry.path }"
                        @click="selectedPath = entry.path"
                        @dblclick="enterFolder(entry)"
                      >
                        <td class="bp-col-name">
                          <span class="bp-finder-name" :title="entry.path">
                            <span class="bp-finder-folder-icon" aria-hidden="true"><svg viewBox="0 0 16 16"><path d="M1.6 3.9c0-.7.6-1.3 1.3-1.3h2.9l1.5 1.7h5.4c.7 0 1.3.6 1.3 1.3v6.1c0 .7-.6 1.3-1.3 1.3H2.9c-.7 0-1.3-.6-1.3-1.3Z"/></svg></span>
                            <span>{{ entry.name }}</span>
                          </span>
                        </td>
                        <td class="bp-col-time bp-mono">{{ formatTime(entry.modifiedAt) }}</td>
                      </tr>
                    </tbody>
                  </table>
                  <div v-else class="bp-empty bp-finder-empty">
                    <template v-if="loading">正在读取…</template>
                    <template v-else>此文件夹暂无子文件夹</template>
                  </div>
                </div>
              </div>
              <footer class="bp-finder-status bp-finder-addressbar" role="navigation" aria-label="当前路径">
                <span class="bp-finder-address-home" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M4 7h16v12H4zM4 7l3-3h5l2 3"/></svg></span>
                <div class="bp-finder-address-path">
                  <template v-for="(crumb, index) in crumbs" :key="`path-${crumb.path}`">
                    <span v-if="index" class="bp-finder-address-sep" aria-hidden="true">›</span>
                    <button v-if="!crumb.current" type="button" class="bp-finder-address-seg" :title="`跳转到 ${crumb.name}`" @click="goDir(crumb.path)">{{ crumb.name }}</button>
                    <span v-else class="bp-finder-address-seg is-current" aria-current="location">{{ crumb.name }}</span>
                  </template>
                </div>
                <div class="bp-finder-status-side"><span>双击进入文件夹</span></div>
              </footer>
            </section>
          </div>
        </div>
      </section>
    </div>
    <footer class="bm-modal-footer wb-picker-foot ss-save-foot">
      <label class="ss-save-name">
        <span>文件名</span>
        <input v-model="fileName" type="text" spellcheck="false" autocomplete="off" aria-label="文件名" @keydown.enter.prevent="confirmSave" @keydown.stop>
      </label>
      <span class="ss-save-path" :title="targetPath">{{ targetPath }}</span>
      <button type="button" class="bm-btn bm-btn-ghost" @click="cancel">取消</button>
      <button type="button" class="bm-btn bm-btn-primary" :disabled="!canSave" @click="confirmSave">保存</button>
    </footer>
  </dialog>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, nextTick, ref } from 'vue'

const api = window.electronAPI
const dialogRef = ref(null)
const request = ref(null)
const currentPath = ref('')
const listing = ref({ name: '', parent: '', entries: [] })
const selectedPath = ref('')
const fileName = ref('')
const loading = ref(false)
const error = ref('')
let unsubscribe = null

const projectPlaces = computed(() => (request.value?.places || []).filter(place => place.kind === 'project'))
const commonPlaces = computed(() => (request.value?.places || []).filter(place => place.kind !== 'project'))
const folderEntries = computed(() => (listing.value.entries || []).filter(entry => entry.isDirectory))

const crumbs = computed(() => {
  const full = String(currentPath.value || '')
  if (!full) return []
  const parts = full.split('/').filter(Boolean)
  const result = [{ name: '/', path: '/', current: false }]
  let cursor = ''
  parts.forEach((part, index) => {
    cursor += `/${part}`
    result.push({ name: part, path: cursor, current: index === parts.length - 1 })
  })
  return result
})

const safeName = computed(() => {
  const cleaned = String(fileName.value || '').replace(/[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim()
  if (!cleaned) return ''
  return /\.png$/i.test(cleaned) ? cleaned : `${cleaned}.png`
})
const canSave = computed(() => Boolean(currentPath.value && safeName.value && !loading.value))
const targetPath = computed(() => {
  if (!currentPath.value) return ''
  return `${currentPath.value.replace(/\/+$/, '')}/${safeName.value || ''}`
})

function formatTime(value) {
  const date = new Date(Number(value) || 0)
  if (Number.isNaN(date.getTime()) || !value) return ''
  const pad = n => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

async function loadDir(dir) {
  if (!dir) return
  loading.value = true
  error.value = ''
  selectedPath.value = ''
  try {
    const data = await api.readLocalDirectory(dir)
    listing.value = data || { name: '', parent: '', entries: [] }
    currentPath.value = listing.value.path || dir
  } catch (failure) {
    error.value = String(failure?.message || '无法读取该文件夹')
    const parent = listing.value.parent
    if (parent && parent !== dir) {
      try {
        const data = await api.readLocalDirectory(parent)
        listing.value = data || { name: '', parent: '', entries: [] }
        currentPath.value = listing.value.path || parent
      } catch { /* 保留错误提示 */ }
    }
  } finally {
    loading.value = false
  }
}

function goDir(path) {
  if (path) loadDir(path)
}
function goUp() {
  if (listing.value.parent) loadDir(listing.value.parent)
}
function enterFolder(entry) {
  if (entry?.isDirectory) loadDir(entry.path)
}

function close() {
  request.value = null
  error.value = ''
  if (dialogRef.value?.open) dialogRef.value.close()
}

function cancel() {
  const pending = request.value
  close()
  if (pending?.id) api.finishScreenshotSave?.({ id: pending.id, canceled: true })
}

function confirmSave() {
  if (!canSave.value) return
  const pending = request.value
  const target = targetPath.value
  if (!pending?.id || !target) return
  close()
  api.finishScreenshotSave?.({ id: pending.id, path: target })
}

function onDialogClosed() {
  // 对话框被系统 Esc/关闭时按取消处理
  if (request.value) cancel()
}

function openRequest(payload) {
  if (!payload?.id) return
  request.value = payload
  fileName.value = payload.defaultName || 'screenshot.png'
  selectedPath.value = ''
  error.value = ''
  currentPath.value = payload.startDir || ''
  listing.value = { name: '', parent: '', entries: [] }
  if (dialogRef.value && !dialogRef.value.open) {
    try { dialogRef.value.showModal() } catch { /* ignore */ }
  }
  nextTick(() => {
    if (payload.startDir) loadDir(payload.startDir)
  })
}

onMounted(() => {
  unsubscribe = api?.onScreenshotSaveRequest?.(openRequest) || null
})
onBeforeUnmount(() => {
  unsubscribe?.()
  unsubscribe = null
})
</script>

<style scoped>
.ss-save-foot { align-items: center; gap: 8px; }
.ss-save-name { display: flex; align-items: center; gap: 6px; min-width: 0; color: var(--bm-text-secondary); font-size: 11.5px; }
.ss-save-name input { width: 220px; height: 28px; padding: 0 9px; border: 1px solid var(--bm-border-default); border-radius: 7px; background: var(--bm-bg-card); color: var(--bm-text-primary); font: 12px var(--bm-font-ui); outline: none; }
.ss-save-name input:focus { border-color: color-mix(in srgb, var(--bm-accent-blue) 55%, var(--bm-border-default)); box-shadow: 0 0 0 2px color-mix(in srgb, var(--bm-accent-blue) 16%, transparent); }
.ss-save-path { flex: 1; min-width: 0; overflow: hidden; color: var(--bm-text-muted); font: 11px var(--bm-font-data); white-space: nowrap; text-overflow: ellipsis; direction: rtl; text-align: left; }
.ss-save-dims { flex: none; margin-left: auto; color: var(--bm-text-muted); font: 10.5px var(--bm-font-data); }
.ss-save-foot .bm-btn { flex: none; min-height: 28px; height: 28px; padding: 0 14px; border-radius: 999px; font: 500 12px var(--bm-font-ui); }
</style>
