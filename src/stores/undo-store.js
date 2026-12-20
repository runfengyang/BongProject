import { defineStore } from 'pinia'
import { ref } from 'vue'

export const useUndoStore = defineStore('undo', () => {
  const message = ref('')
  const visible = ref(false)
  const busy = ref(false)
  let action = null
  let timer = null

  const clearTimer = () => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
  }
  const dismiss = () => {
    clearTimer()
    visible.value = false
    action = null
  }
  const showUndo = ({ message: text = '已删除', undo = null, duration = 5000 } = {}) => {
    clearTimer()
    message.value = text
    action = typeof undo === 'function' ? undo : null
    visible.value = true
    if (duration > 0) {
      timer = setTimeout(() => { if (visible.value) dismiss() }, duration)
    }
  }
  const undo = async () => {
    if (!action || busy.value) return
    busy.value = true
    clearTimer()
    const run = action
    visible.value = false
    action = null
    try { await run() } catch { /* the page reports its own error */ } finally { busy.value = false }
  }

  return { message, visible, busy, showUndo, dismiss, undo }
})
