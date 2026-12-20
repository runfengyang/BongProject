<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { errorMessage } from '../../stores/project-store'
import { DEFAULT_VOICE_MODEL, getSavedMic, getSavedModel, listMicrophones, saveMic, saveModel } from '../../utils/voice-input'

const mics = ref([])
const micId = ref('')
const micMissing = ref(null)
const micBusy = ref(false)

const voiceModels = ref([])
const voiceModelId = ref(getSavedModel())
const voiceModelsLoading = ref(false)
const voiceModelError = ref('')
const voiceDownloadingId = ref('')
let voiceProgressOff = null

function formatModelSize(bytes) {
  const value = Number(bytes || 0)
  if (!value) return '未知大小'
  if (value >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(1)} GB`
  return `${Math.round(value / 1_000_000)} MB`
}

function modelProgressPercent(model) {
  const total = Number(model.progress?.total || model.sizeBytes || 0)
  const received = Number(model.progress?.received || 0)
  return total ? Math.min(100, Math.max(0, Math.round((received / total) * 100))) : 0
}

function attachVoiceProgress() {
  if (voiceProgressOff) return
  const voice = window.electronAPI?.voice
  if (!voice?.onProgress) return
  voiceProgressOff = voice.onProgress(payload => {
    if (!payload?.modelId) return
    const model = voiceModels.value.find(item => item.id === payload.modelId)
    if (!model) return
    model.downloading = true
    model.progress = { received: payload.received, total: payload.total }
  })
}

function detachVoiceProgress() {
  voiceProgressOff?.()
  voiceProgressOff = null
}

async function loadVoiceModels() {
  const voice = window.electronAPI?.voice
  if (!voice?.models) return
  voiceModelsLoading.value = true
  voiceModelError.value = ''
  try {
    const list = await voice.models()
    voiceModels.value = list
    if (!list.some(model => model.id === voiceModelId.value)) {
      voiceModelId.value = DEFAULT_VOICE_MODEL
      saveModel(DEFAULT_VOICE_MODEL)
    }
  } catch (failure) {
    voiceModelError.value = errorMessage(failure)
  } finally {
    voiceModelsLoading.value = false
  }
}

function chooseVoiceModel(model) {
  voiceModelId.value = model.id
  saveModel(model.id)
}

async function downloadVoiceModel(model) {
  const voice = window.electronAPI?.voice
  if (!voice || model.downloading || model.downloaded || voiceDownloadingId.value) return
  voiceModelError.value = ''
  voiceDownloadingId.value = model.id
  attachVoiceProgress()
  model.downloading = true
  model.progress = { received: 0, total: model.sizeBytes || 0 }
  try {
    await voice.download(model.id)
  } catch (failure) {
    const message = errorMessage(failure)
    if (!/取消/.test(message)) voiceModelError.value = message
  } finally {
    voiceDownloadingId.value = ''
    await loadVoiceModels()
  }
}

async function cancelVoiceDownload(model) {
  try {
    await window.electronAPI?.voice?.cancelDownload(model.id)
  } catch { /* ignore */ }
}

async function loadMics(requestAccess = false) {
  micBusy.value = true
  try {
    const devices = await listMicrophones({ requestAccess })
    mics.value = devices
    const saved = getSavedMic()
    micId.value = saved.id
    micMissing.value = saved.id && !devices.some(device => device.id === saved.id)
      ? { id: saved.id, label: saved.label || '已选麦克风' }
      : null
  } catch {
    mics.value = []
  } finally {
    micBusy.value = false
  }
}

function chooseMic(event) {
  const id = event.target.value
  const device = mics.value.find(item => item.id === id)
  if (id && !device) return
  saveMic(device || { id: '', label: '' })
  micId.value = id
  micMissing.value = null
}

onMounted(() => {
  voiceModelId.value = getSavedModel()
  attachVoiceProgress()
  loadMics()
  loadVoiceModels()
})

onBeforeUnmount(detachVoiceProgress)
</script>

<template>
  <div class="bp-voice-panel">
    <div class="bp-kimi-settings-group">
      <div class="bp-kimi-voice-section-head">
        <span>识别模型</span>
        <button type="button" class="bm-btn" :disabled="voiceModelsLoading" @click="loadVoiceModels">{{ voiceModelsLoading ? '读取中…' : '刷新' }}</button>
      </div>
      <div class="bp-kimi-model-list" role="radiogroup" aria-label="语音识别模型">
        <div
          v-for="model in voiceModels"
          :key="model.id"
          class="bp-kimi-model-row"
          :class="{ 'is-active': voiceModelId === model.id, 'is-downloading': model.downloading }"
          role="radio"
          tabindex="0"
          :aria-checked="voiceModelId === model.id"
          @click="chooseVoiceModel(model)"
          @keydown.enter.prevent="chooseVoiceModel(model)"
          @keydown.space.prevent="chooseVoiceModel(model)"
        >
          <span class="bp-kimi-model-radio" aria-hidden="true"></span>
          <div class="bp-kimi-model-main">
            <div class="bp-kimi-model-title">
              <strong>{{ model.label }}</strong>
              <span v-if="model.default" class="bp-kimi-model-tag">默认</span>
              <span v-if="model.downloaded" class="bp-kimi-model-tag is-ready">已下载</span>
            </div>
            <span class="bp-kimi-model-summary">{{ model.summary }} · {{ formatModelSize(model.downloaded ? model.bytes : model.sizeBytes) }}</span>
            <div v-if="model.downloading" class="bp-kimi-model-progress">
              <span class="bp-kimi-model-progress-track"><i :style="{ width: `${modelProgressPercent(model)}%` }"></i></span>
              <span class="bp-kimi-model-progress-meta">{{ modelProgressPercent(model) }}%</span>
              <button type="button" class="bm-btn" @click.stop="cancelVoiceDownload(model)">取消</button>
            </div>
          </div>
          <button
            v-if="!model.downloaded && !model.downloading"
            type="button"
            class="bm-btn bp-kimi-model-download"
            :disabled="Boolean(voiceDownloadingId)"
            @click.stop="downloadVoiceModel(model)"
          >{{ voiceDownloadingId === model.id ? '下载中…' : '下载' }}</button>
        </div>
      </div>
      <p v-if="voiceModelError" class="bp-kimi-settings-error" role="alert">{{ voiceModelError }}</p>
      <p v-if="!voiceModels.length && !voiceModelsLoading && !voiceModelError" class="bp-kimi-settings-note">暂无可选模型。</p>
      <p class="bp-kimi-settings-note">默认模型为 Whisper large-v3；其它模型来自 whisper.cpp 官方 GGML 仓库，免费下载。已下载的模型切换时直接复用，不会重复下载；首次使用未下载的模型也会自动下载。这里与 Kimi 设置共用同一份语音配置。</p>
    </div>
    <div class="bp-kimi-settings-group">
      <label class="bp-kimi-mic-field">输入设备
        <select class="bm-form-control" :value="micId" :disabled="micBusy" @change="chooseMic">
          <option value="">系统默认</option>
          <option v-if="micMissing" :value="micMissing.id">{{ micMissing.label }}（未连接）</option>
          <option v-for="device in mics" :key="device.id" :value="device.id">{{ device.label }}</option>
        </select>
      </label>
      <div class="bp-kimi-settings-actions">
        <button type="button" class="bm-btn" :disabled="micBusy" @click="loadMics(true)">{{ micBusy ? '读取中…' : '刷新设备' }}</button>
      </div>
      <p class="bp-kimi-settings-note">合盖或内置麦克风不可用时，可在这里改选外接麦克风；选择立即保存，之后每次语音输入都会使用它。所选设备不在线时会回退到系统默认。</p>
      <p class="bp-kimi-settings-note">首次列出设备名称需要麦克风权限（系统设置 › 隐私与安全性 › 麦克风）。</p>
    </div>
  </div>
</template>

<style scoped>
.bp-voice-panel { display: flex; flex-direction: column; gap: 12px; }
.bp-kimi-settings-group { display: flex; flex-direction: column; gap: 7px; padding: 9px 10px; border: 1px solid var(--bm-border-subtle); border-radius: 10px; }
.bp-kimi-settings-actions { display: flex; flex-wrap: wrap; gap: 6px; }
.bp-kimi-settings-note { margin: 0; color: var(--bm-text-muted); font-size: 10.5px; line-height: 1.5; }
.bp-kimi-settings-error { margin: 0; color: #b91c1c; font-size: 11px; }
.bp-kimi-mic-field { display: flex; flex-direction: column; gap: 4px; color: var(--bm-text-secondary); font-size: 11px; }
.bp-kimi-voice-section-head { display: flex; align-items: center; justify-content: space-between; color: var(--bm-text-secondary); font-size: 11px; }
.bp-kimi-voice-section-head .bm-btn { min-height: 22px; height: 22px; padding: 0 8px; font-size: 10px; }
.bp-kimi-model-list { display: flex; flex-direction: column; gap: 5px; }
.bp-kimi-model-row { display: flex; align-items: center; gap: 8px; padding: 7px 9px; border: 1px solid var(--bm-border-subtle); border-radius: 8px; background: var(--bm-bg-card); cursor: pointer; outline: none; transition: border-color 140ms ease, background 140ms ease; }
.bp-kimi-model-row:hover { background: var(--bm-bg-hover); }
.bp-kimi-model-row:focus-visible { border-color: var(--bm-accent-blue); }
.bp-kimi-model-row.is-active { border-color: color-mix(in srgb, var(--bm-accent-blue) 44%, var(--bm-border-subtle)); background: color-mix(in srgb, var(--bm-accent-blue) 5%, var(--bm-bg-card)); }
.bp-kimi-model-radio { display: grid; flex: none; place-items: center; width: 14px; height: 14px; border: 1px solid var(--bm-border-default); border-radius: 50%; background: var(--bm-bg-card); }
.bp-kimi-model-row.is-active .bp-kimi-model-radio { border-color: var(--bm-accent-blue); }
.bp-kimi-model-row.is-active .bp-kimi-model-radio::after { content: ''; width: 7px; height: 7px; border-radius: 50%; background: var(--bm-accent-blue); }
.bp-kimi-model-main { display: flex; min-width: 0; flex: 1; flex-direction: column; gap: 2px; }
.bp-kimi-model-title { display: flex; align-items: center; gap: 5px; min-width: 0; }
.bp-kimi-model-title strong { overflow: hidden; font-size: 11.5px; text-overflow: ellipsis; white-space: nowrap; }
.bp-kimi-model-tag { flex: none; padding: 1px 5px; border-radius: 999px; background: var(--bm-bg-hover); color: var(--bm-text-secondary); font-size: 9px; line-height: 1.45; }
.bp-kimi-model-tag.is-ready { background: color-mix(in srgb, #22c55e 14%, transparent); color: #15803d; }
.bp-kimi-model-summary { overflow: hidden; color: var(--bm-text-muted); font-size: 9.5px; text-overflow: ellipsis; white-space: nowrap; }
.bp-kimi-model-download { flex: none; min-height: 22px; height: 22px; padding: 0 8px; font-size: 10px; }
.bp-kimi-model-progress { display: flex; align-items: center; gap: 6px; margin-top: 2px; }
.bp-kimi-model-progress-track { position: relative; flex: 1; min-width: 40px; height: 4px; overflow: hidden; border-radius: 999px; background: var(--bm-bg-hover); }
.bp-kimi-model-progress-track i { position: absolute; inset: 0 auto 0 0; border-radius: inherit; background: var(--bm-accent-blue); transition: width 180ms ease; }
.bp-kimi-model-progress-meta { flex: none; color: var(--bm-text-secondary); font-size: 9.5px; font-variant-numeric: tabular-nums; }
.bp-kimi-model-progress .bm-btn { flex: none; min-height: 20px; height: 20px; padding: 0 7px; font-size: 9.5px; }
</style>
