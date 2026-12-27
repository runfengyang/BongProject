import { reactive } from 'vue'

// LaTeX AI 每个项目的工作状态：running（工作中）/ done（已完成、尚未查看）。
// 只在侧边栏 LaTeX 图标上显示一个跟随主题色的圆点。
const states = reactive({})
let listening = false

export function initLatexAiStatus() {
  if (listening) return
  listening = true
  window.electronAPI?.texcraft?.onAiStatus?.(payload => {
    const id = Number(payload?.projectId)
    if (!id) return
    const status = String(payload?.status || '')
    if (status === 'running' || status === 'done') states[id] = status
    else delete states[id]
  })
}

export function latexAiStatus(projectId) {
  return states[Number(projectId)] || ''
}

export function clearLatexAiStatus(projectId) {
  delete states[Number(projectId)]
}
