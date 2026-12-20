import { ref } from 'vue'

export const nativeWebviewRect = ref(null)
// 拖动浮在原生网页视图上方的界面元素（如项目标签浮动按钮）时，临时隐藏原生视图，让指针事件回到渲染层。
export const nativeWebviewSuspended = ref(false)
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
