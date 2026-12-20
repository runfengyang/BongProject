import { onBeforeUnmount, ref } from 'vue'
import { createLevelHistory } from './voice-levels.mjs'

const TARGET_RATE = 16000
const SILENCE_MS = 1800
const VOICE_LEVEL = 0.012
const MIN_RECORD_MS = 600
const MAX_RECORD_MS = 150000
export const VOICE_WAVE_BARS = 173
export const VOICE_SIDE_WAVE_BARS = 53
const BAR_COUNT = VOICE_WAVE_BARS
const BAR_STEP_MS = 40
const NOISE_FLOOR = 0.005
const LOUD = 0.05
const LIVE_TICK_MS = 1300
const LIVE_MIN_SECONDS = 0.6
const LIVE_MAX_CHUNK_SECONDS = 8

const MIC_KEY = 'bong:voice:mic'
const MODEL_KEY = 'bong:voice:model'
export const DEFAULT_VOICE_MODEL = 'large-v3'

export function getSavedModel() {
  try {
    return localStorage.getItem(MODEL_KEY) || DEFAULT_VOICE_MODEL
  } catch {
    return DEFAULT_VOICE_MODEL
  }
}

export function saveModel(id) {
  try {
    if (!id || id === DEFAULT_VOICE_MODEL) localStorage.removeItem(MODEL_KEY)
    else localStorage.setItem(MODEL_KEY, String(id))
  } catch {
    /* storage can be disabled */
  }
}

export function getSavedMic() {
  try {
    const parsed = JSON.parse(localStorage.getItem(MIC_KEY) || 'null')
    return { id: String(parsed?.id || ''), label: String(parsed?.label || '') }
  } catch {
    return { id: '', label: '' }
  }
}

export function saveMic(device) {
  try {
    if (!device?.id) localStorage.removeItem(MIC_KEY)
    else localStorage.setItem(MIC_KEY, JSON.stringify({ id: String(device.id), label: String(device.label || '') }))
  } catch {
    /* storage can be disabled */
  }
}

export async function listMicrophones({ requestAccess = false } = {}) {
  if (!navigator.mediaDevices?.enumerateDevices) return []
  if (requestAccess) {
    try {
      const probe = await navigator.mediaDevices.getUserMedia({ audio: true })
      probe.getTracks().forEach(track => track.stop())
    } catch {
      /* permission denied: still list what the browser exposes */
    }
  }
  const devices = await navigator.mediaDevices.enumerateDevices()
  const seen = new Set()
  const result = []
  let index = 0
  for (const device of devices) {
    if (device.kind !== 'audioinput') continue
    index += 1
    if (!device.deviceId || seen.has(device.deviceId)) continue
    seen.add(device.deviceId)
    result.push({ id: device.deviceId, label: device.label || `麦克风 ${index}` })
  }
  return result
}

function api() {
  const voice = window.electronAPI?.voice
  if (!voice) throw new Error('语音模块不可用，请重启 BongProject')
  return voice
}

function toPcm(samples, sampleRate) {
  const ratio = sampleRate / TARGET_RATE
  const length = Math.max(1, Math.floor(samples.length / ratio))
  const pcm = new Int16Array(length)
  for (let i = 0; i < length; i += 1) {
    const start = Math.floor(i * ratio)
    const end = Math.max(start + 1, Math.min(samples.length, Math.floor((i + 1) * ratio)))
    let sum = 0
    for (let j = start; j < end; j += 1) sum += samples[j]
    const value = Math.max(-1, Math.min(1, sum / (end - start)))
    pcm[i] = value < 0 ? value * 0x8000 : value * 0x7fff
  }
  const threshold = 260
  let start = 0
  let end = pcm.length
  while (start < end && Math.abs(pcm[start]) < threshold) start += 1
  while (end > start && Math.abs(pcm[end - 1]) < threshold) end -= 1
  const pad = Math.round(TARGET_RATE * 0.15)
  return pcm.subarray(Math.max(0, start - pad), Math.min(pcm.length, end + pad))
}

function toWav(samples, sampleRate) {
  const trimmed = toPcm(samples, sampleRate)
  const view = new DataView(new ArrayBuffer(44 + trimmed.length * 2))
  const text = (offset, value) => [...value].forEach((char, index) => view.setUint8(offset + index, char.charCodeAt(0)))
  text(0, 'RIFF')
  view.setUint32(4, 36 + trimmed.length * 2, true)
  text(8, 'WAVEfmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, TARGET_RATE, true)
  view.setUint32(28, TARGET_RATE * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  text(36, 'data')
  view.setUint32(40, trimmed.length * 2, true)
  trimmed.forEach((sample, index) => view.setInt16(44 + index * 2, sample, true))
  return view.buffer
}

function peek(samples) {
  let peak = 0
  for (let i = 0; i < samples.length; i += 4) {
    const level = Math.abs(samples[i])
    if (level > peak) peak = level
  }
  return peak
}

function mergeText(left, right) {
  if (!left) return right
  if (!right) return left
  return /[\u4e00-\u9fa5，。！？、；：]$/.test(left) || /^[\u4e00-\u9fa5，。！？、；：]/.test(right)
    ? `${left}${right}`
    : `${left} ${right}`
}

export function useVoiceInput({ onText, onError, onCancel } = {}) {
  const phase = ref('idle')
  const elapsed = ref(0)
  const levelHistory = createLevelHistory(BAR_COUNT)
  const levelListeners = new Set()
  const progress = ref({ received: 0, total: 0 })
  const liveText = ref('')

  function publishLevels() {
    for (const listener of levelListeners) listener(levelHistory)
  }

  function subscribeLevels(listener) {
    levelListeners.add(listener)
    listener(levelHistory)
    return () => { levelListeners.delete(listener) }
  }

  let stream = null
  let context = null
  let recorder = null
  let processor = null
  let chunks = []
  let pcm = []
  let pcmTotal = 0
  let liveFrom = 0
  let liveCommitted = ''
  let livePreview = ''
  let liveTimer = null
  let liveJob = null
  let liveBusy = false
  let timer = null
  let frame = null
  let startedAt = 0
  let lastShift = 0
  let lastLevel = 0
  let lastVoiceAt = 0
  let spoke = false
  let cancelled = false
  let runToken = 0
  let unsubscribe = null
  let activeModel = DEFAULT_VOICE_MODEL

  function reset() {
    if (timer) clearInterval(timer)
    if (frame) cancelAnimationFrame(frame)
    if (liveTimer) clearTimeout(liveTimer)
    timer = null
    frame = null
    liveTimer = null
    elapsed.value = 0
    levelHistory.reset()
    publishLevels()
    lastLevel = 0
  }

  function teardown() {
    reset()
    if (recorder && recorder.state !== 'inactive') recorder.stop()
    processor?.disconnect()
    stream?.getTracks().forEach(track => track.stop())
    context?.close().catch(() => {})
    stream = null
    context = null
    recorder = null
    processor = null
    chunks = []
    pcm = []
    pcmTotal = 0
    liveFrom = 0
    liveCommitted = ''
    livePreview = ''
  }

  function concatFrom(from, length = Math.max(0, pcmTotal - from)) {
    const count = Math.max(0, Math.min(length, pcmTotal - from))
    const merged = new Float32Array(count)
    let cursor = 0
    let write = 0
    for (const chunk of pcm) {
      if (write >= count) break
      const end = cursor + chunk.length
      if (end > from) {
        const offset = Math.max(0, from - cursor)
        const take = Math.min(chunk.length - offset, count - write)
        merged.set(offset ? chunk.subarray(offset, offset + take) : chunk.subarray(0, take), write)
        write += take
      }
      cursor = end
    }
    return merged
  }

  function publishLive() {
    liveText.value = mergeText(liveCommitted, livePreview)
  }

  async function liveTick() {
    if (phase.value !== 'recording' || liveBusy) return
    const rate = context?.sampleRate || 48000
    const take = Math.min(pcmTotal - liveFrom, Math.floor(rate * LIVE_MAX_CHUNK_SECONDS))
    const tail = concatFrom(liveFrom, take)
    if (tail.length < rate * LIVE_MIN_SECONDS) return
    if (peek(tail) < NOISE_FLOOR) return
    const chunkEnd = liveFrom + tail.length
    liveBusy = true
    const job = (async () => {
      try {
        const text = await api().transcribe(toWav(tail, rate), { language: 'zh', model: activeModel })
        if (phase.value !== 'recording') return
        liveFrom = chunkEnd
        if (!text) return
        liveCommitted = mergeText(liveCommitted, text)
        livePreview = ''
        publishLive()
      } catch {
        if (phase.value === 'recording') liveFrom = chunkEnd
      } finally {
        liveBusy = false
        liveJob = null
      }
    })()
    liveJob = job
    await job
  }

  function scheduleLive() {
    if (liveTimer) clearTimeout(liveTimer)
    liveTimer = null
    if (phase.value !== 'recording') return
    liveTimer = setTimeout(async () => {
      liveTimer = null
      if (phase.value !== 'recording') return
      await liveTick()
      scheduleLive()
    }, LIVE_TICK_MS)
  }

  async function download(model) {
    phase.value = 'downloading'
    progress.value = { received: 0, total: 0 }
    unsubscribe = api().onProgress(payload => {
      if (!payload?.modelId || payload.modelId === model) progress.value = payload
    })
    try {
      await api().download(model)
    } finally {
      unsubscribe?.()
      unsubscribe = null
    }
  }

  async function start() {
    if (phase.value !== 'idle') return
    const token = ++runToken
    phase.value = 'starting'
    cancelled = false
    liveText.value = ''
    liveCommitted = ''
    livePreview = ''
    liveFrom = 0
    pcm = []
    pcmTotal = 0
    const stale = () => token !== runToken
    const releaseStream = value => value?.getTracks?.().forEach(track => track.stop())
    try {
      const granted = await api().ensurePermission()
      if (stale()) return
      if (!granted) throw new Error('需要在「系统设置 › 隐私与安全性 › 麦克风」中允许 BongProject')
      const requested = getSavedModel()
      const state = await api().status(requested)
      if (stale()) return
      activeModel = state.modelId || requested
      if (state.modelId && state.modelId !== requested) saveModel(activeModel)
      if (!state.cli) throw new Error('语音识别组件缺失，请重新安装 BongProject')
      if (!state.model) {
        await download(activeModel)
        if (stale()) return
      }

      const audio = { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
      const savedMic = getSavedMic()
      let nextStream = null
      if (savedMic.id) {
        try {
          nextStream = await navigator.mediaDevices.getUserMedia({ audio: { ...audio, deviceId: { exact: savedMic.id } } })
        } catch (error) {
          if (error?.name !== 'OverconstrainedError' && error?.name !== 'NotFoundError') throw error
        }
        if (stale()) { releaseStream(nextStream); return }
      }
      if (!nextStream) {
        nextStream = await navigator.mediaDevices.getUserMedia({ audio })
        if (stale()) { releaseStream(nextStream); return }
      }
      const nextContext = new AudioContext()
      if (nextContext.state === 'suspended') await nextContext.resume()
      if (stale()) {
        releaseStream(nextStream)
        nextContext.close().catch(() => {})
        return
      }
      stream = nextStream
      context = nextContext
      const analyser = context.createAnalyser()
      analyser.fftSize = 1024
      const source = context.createMediaStreamSource(stream)
      const sink = context.createGain()
      sink.gain.value = 0
      source.connect(analyser)
      analyser.connect(sink)
      sink.connect(context.destination)

      try {
        processor = context.createScriptProcessor(4096, 1, 1)
      } catch {
        processor = null
      }
      if (processor) {
        processor.onaudioprocess = event => {
          if (phase.value !== 'recording') return
          const channel = event.inputBuffer.getChannelData(0)
          const copy = new Float32Array(channel.length)
          copy.set(channel)
          pcm.push(copy)
          pcmTotal += copy.length
        }
        source.connect(processor)
        processor.connect(sink)
      }

      recorder = new MediaRecorder(stream, MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? { mimeType: 'audio/webm;codecs=opus' } : undefined)
      chunks = []
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data) }
      recorder.start()

      startedAt = performance.now()
      lastVoiceAt = startedAt
      lastShift = startedAt
      spoke = false
      phase.value = 'recording'

      const samples = new Uint8Array(analyser.fftSize)
      const tick = () => {
        if (phase.value !== 'recording') return
        analyser.getByteTimeDomainData(samples)
        let sum = 0
        for (let i = 0; i < samples.length; i += 1) {
          const value = (samples[i] - 128) / 128
          sum += value * value
        }
        const rms = Math.sqrt(sum / samples.length)
        const now = performance.now()
        const gain = rms <= NOISE_FLOOR ? 0 : Math.min(1, Math.pow((rms - NOISE_FLOOR) / LOUD, 0.6))
        lastLevel = Math.max(gain, lastLevel * 0.62)
        if (now - lastShift >= BAR_STEP_MS) {
          levelHistory.push(lastLevel)
          publishLevels()
          lastShift = now
        }
        if (rms > VOICE_LEVEL) {
          spoke = true
          lastVoiceAt = now
        }
        if ((spoke && now - lastVoiceAt > SILENCE_MS) || (!spoke && now - startedAt > 8000) || now - startedAt > MAX_RECORD_MS) stop()
        else frame = requestAnimationFrame(tick)
      }
      frame = requestAnimationFrame(tick)

      timer = setInterval(() => {
        elapsed.value = Math.round((performance.now() - startedAt) / 1000)
      }, 200)
      scheduleLive()
    } catch (error) {
      teardown()
      if (stale()) return
      phase.value = 'idle'
      if (!cancelled) onError?.(error?.message || '无法开始录音')
      cancelled = false
    }
  }

  function settle() {
    context = null
    recorder = null
    processor = null
    chunks = []
    pcm = []
    pcmTotal = 0
    liveFrom = 0
    liveCommitted = ''
    livePreview = ''
    phase.value = 'idle'
    cancelled = false
  }

  async function stop() {
    if (phase.value !== 'recording' || !recorder) return ''
    const duration = performance.now() - startedAt
    const audioContext = context
    const active = recorder
    reset()
    phase.value = 'transcribing'
    const blob = await new Promise(resolve => {
      if (active.state === 'inactive') return resolve(new Blob(chunks, { type: active.mimeType || 'audio/webm' }))
      active.onstop = () => resolve(new Blob(chunks, { type: active.mimeType || 'audio/webm' }))
      active.stop()
    })
    stream?.getTracks().forEach(track => track.stop())
    processor?.disconnect()
    if (cancelled) {
      audioContext?.close().catch(() => {})
      settle()
      return ''
    }
    let finalText = ''
    try {
      await liveJob
      if (duration < MIN_RECORD_MS) return ''
      const decoded = await audioContext.decodeAudioData(await blob.arrayBuffer())
      const samples = decoded.getChannelData(0)
      const peak = peek(samples)
      if (decoded.duration < 0.25 || peak < 0.008) {
        onError?.(`麦克风没有声音（${decoded.duration.toFixed(1)} 秒 / 峰值 ${peak.toFixed(3)}）`)
        return ''
      }
      finalText = await api().transcribe(toWav(samples, decoded.sampleRate), { language: 'zh', model: activeModel })
      if (finalText) onText?.(finalText)
    } catch (error) {
      onError?.(error?.message || '语音转写失败')
    } finally {
      audioContext?.close().catch(() => {})
      settle()
    }
    return finalText
  }

  function cancel() {
    if (phase.value === 'starting') {
      runToken += 1
      phase.value = 'idle'
      teardown()
      return
    }
    cancelled = true
    if (phase.value === 'downloading') {
      runToken += 1
      api().cancelDownload().catch(() => {})
      phase.value = 'idle'
      return
    }
    if (phase.value !== 'recording') {
      cancelled = false
      return
    }
    onCancel?.()
    stop()
  }

  function toggle() {
    if (phase.value === 'recording') stop()
    else if (phase.value === 'idle') start()
    else if (phase.value === 'downloading') cancel()
  }

  const onKeydown = event => {
    if (event.key === 'Escape' && (phase.value === 'recording' || phase.value === 'downloading')) {
      event.preventDefault()
      cancel()
    }
  }
  window.addEventListener('keydown', onKeydown)

  onBeforeUnmount(() => {
    window.removeEventListener('keydown', onKeydown)
    cancel()
    teardown()
  })

  return { phase, elapsed, subscribeLevels, progress, liveText, toggle, cancel, stop }
}
