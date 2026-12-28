import { onActivated, onDeactivated, onMounted, onUnmounted } from 'vue'

export function useHubLiveSync(onRefresh) {
  let active = false
  let timer = null
  let unsubscribe = null

  const run = reason => {
    if (reason !== 'activate' && !active) return
    Promise.resolve(onRefresh?.({ reason })).catch(() => {})
  }

  const schedule = () => {
    if (!active) return
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => { timer = null; run('push') }, 180)
  }

  onMounted(() => {
    active = true
    const api = window.electronAPI?.hub
    if (api?.onChanged) unsubscribe = api.onChanged(schedule)
    window.addEventListener('bp:live-mutation', schedule)
  })
  onActivated(() => { active = true; run('activate') })
  onDeactivated(() => { active = false; if (timer) { clearTimeout(timer); timer = null } })
  onUnmounted(() => {
    active = false
    if (timer) clearTimeout(timer)
    unsubscribe?.()
    unsubscribe = null
    window.removeEventListener('bp:live-mutation', schedule)
  })
}
