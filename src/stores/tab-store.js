import { defineStore } from 'pinia'
import { ref } from 'vue'

const STORAGE_KEY = 'bongproject-open-tabs'
const SECTIONS = new Set(['workbench', 'assets', 'detail', 'literature', 'notes', 'chat', 'tasks', 'latex'])

function loadTabs() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY))
    if (!Array.isArray(saved)) return []
    return saved
      .filter(tab => Number.isSafeInteger(tab?.id) && tab.id > 0 && typeof tab?.name === 'string')
      .map(tab => ({
        id: tab.id,
        name: tab.name.slice(0, 120),
        status: typeof tab.status === 'string' ? tab.status : '进行中',
        section: SECTIONS.has(tab.section) ? tab.section : 'assets'
      }))
  } catch {
    return []
  }
}

export const useTabsStore = defineStore('tabs', () => {
  const tabs = ref(loadTabs())
  const persist = () => {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(tabs.value)) } catch { /* tabs still work for this session */ }
  }
  function open(project, section = null) {
    const existing = tabs.value.find(tab => tab.id === project.id)
    if (existing) {
      existing.name = project.name
      existing.status = project.status
      if (SECTIONS.has(section)) existing.section = section
    } else {
      tabs.value.push({
        id: project.id,
        name: project.name,
        status: project.status,
        section: SECTIONS.has(section) ? section : 'assets'
      })
    }
    persist()
    return tabs.value.find(tab => tab.id === project.id)
  }
  function setSection(id, section) {
    const tab = tabs.value.find(item => item.id === id)
    if (!tab || !SECTIONS.has(section) || tab.section === section) return
    tab.section = section
    persist()
  }
  function update(project) {
    const tab = tabs.value.find(item => item.id === project.id)
    if (!tab) return
    tab.name = project.name
    tab.status = project.status
    persist()
  }
  function move(id, targetId, after = false) {
    const from = tabs.value.findIndex(tab => tab.id === id)
    const target = tabs.value.findIndex(tab => tab.id === targetId)
    if (from < 0 || target < 0 || from === target) return
    const [tab] = tabs.value.splice(from, 1)
    let insertAt = target + (after ? 1 : 0)
    if (from < insertAt) insertAt -= 1
    tabs.value.splice(insertAt, 0, tab)
    persist()
  }
  function reorder(keys) {
    const byId = new Map(tabs.value.map(tab => [String(tab.id), tab]))
    const next = (Array.isArray(keys) ? keys : []).map(key => byId.get(String(key))).filter(Boolean)
    if (next.length !== tabs.value.length) return
    if (next.every((tab, index) => tab === tabs.value[index])) return
    tabs.value = next
    persist()
  }
  function close(id) {
    tabs.value = tabs.value.filter(tab => tab.id !== id)
    persist()
  }
  return { tabs, open, setSection, update, move, reorder, close }
})
