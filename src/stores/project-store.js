import { defineStore } from 'pinia'
import { ref } from 'vue'

export const PROJECT_STATUSES = ['探索中', '进行中', '未开始', '已暂停', '已完成']
export const STATUS_COLORS = { 探索中: 'emerald', 进行中: 'blue', 未开始: 'slate', 已暂停: 'amber', 已完成: 'teal' }
export const FILE_KINDS = { paper: '文稿', data: '数据', code: '代码', output: '产出', other: '其他' }
export const FILE_STATES = { available: '可用', online: '在线未下载', offline: '来源离线', missing: '文件缺失' }
export const SOURCE_STATES = { available: '可用', offline: '离线', partial: '可用' }

export function errorMessage(error) {
  return String(error?.message || error)
    .replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
    .replace(/^[A-Za-z_$][\w$]*(?:Error|Exception): /, '')
}

const date = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
export const dateTime = value => value ? date.format(value) : '—'
export function fileSize(bytes) {
  if (bytes < 1024) return `${bytes} B`
  const unit = Math.min(4, Math.floor(Math.log(bytes) / Math.log(1024)))
  return `${Number((bytes / 1024 ** unit).toFixed(1))} ${['B', 'KB', 'MB', 'GB', 'TB'][unit]}`
}

export const useProjectStore = defineStore('projects', () => {
  const projects = ref([])
  async function load() { projects.value = await window.electronAPI.getProjects() }
  async function save(input) {
    const project = await window.electronAPI.saveProject(input)
    await load()
    return project
  }
  async function setFocus(id, focused) {
    const project = await window.electronAPI.setProjectFocus(id, focused)
    await load()
    return project
  }
  async function explore(id, action, reason) {
    const project = await window.electronAPI.exploreProject(id, action, reason)
    await load()
    return project
  }
  async function importProjects() {
    const result = await window.electronAPI.importBongMaster()
    if (result) await load()
    return result
  }
  async function syncProjects() {
    const result = await window.electronAPI.syncBongMaster()
    if (result) await load()
    return result
  }
  return { projects, load, save, setFocus, explore, importProjects, syncProjects }
})
