import { ref } from 'vue'

export const nativeWebviewRect = ref(null)
let owner = ''

export function setNativeWebviewRect(paneId, rect) {
  if (rect) {
    owner = paneId
    nativeWebviewRect.value = rect
    return
  }
  if (owner !== paneId) return
  owner = ''
  nativeWebviewRect.value = null
}
