import { reactive } from 'vue'

// 左侧 LaTeX tab 图标的编译状态：compiling（花瓣轮转）/ done（中心符号切成对勾，停留一会儿）。
// 由主进程 TeXCraft 编译开始/结束时广播（texcraft:compile-status）。
const states = reactive({})
const timers = new Map()
let listening = false

export function initLatexCompileStatus() {
  if (listening) return
  listening = true
  window.electronAPI?.texcraft?.onCompileStatus?.(payload => {
    const id = Number(payload?.projectId)
    if (!id) return
    const status = String(payload?.status || '')
    if (timers.has(id)) { clearTimeout(timers.get(id)); timers.delete(id) }
    if (status === 'compiling') {
      states[id] = 'compiling'
    } else if (status === 'done') {
      states[id] = 'done'
      timers.set(id, setTimeout(() => {
        timers.delete(id)
        if (states[id] === 'done') delete states[id]
      }, 1800))
    } else if (status === 'error') {
      delete states[id]
    }
  })
}

export function latexCompileState(projectId) {
  return states[Number(projectId)] || ''
}
