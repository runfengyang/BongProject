import { ref } from 'vue'
import { createModalGuard } from './modal-guard.mjs'

export const nativeWebviewRect = ref(null)
// 任意模态弹窗打开期间为 true：工作台原生网页（BrowserPane）与 TeXCraft（LatexView）据此隐藏原生层并避让弹窗。
export const modalBlocksNative = ref(false)
let modalGuardStarted = false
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

export function startNativeViewModalGuard() {
  if (modalGuardStarted) return
  modalGuardStarted = true
  createModalGuard({
    doc: document,
    onChange: value => { modalBlocksNative.value = value }
  }).start()
}
