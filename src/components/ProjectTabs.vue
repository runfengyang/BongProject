<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useTabsStore } from '../stores/tab-store'
import ProjectTabIcon from './ProjectTabIcon.vue'
import { projectColor } from '../utils/project-color'
import { useKimiLiveStore } from '../stores/kimi-live-store'
import { createFloatingTabDrag } from '../utils/tab-drag.mjs'

const route = useRoute()
const router = useRouter()
const store = useTabsStore()
const kimi = useKimiLiveStore()
const navRef = ref(null)
const tabRefs = ref({})
const gliderStyle = ref({ opacity: 0, width: '0px', transform: 'translateY(-50%)' })
const tooltip = ref({ text: '', x: 0, y: 0 })
let tooltipTimer = null
let sizeObserver = null
let tabDrag = null

function showTabTooltip(tab, event) {
  clearTimeout(tooltipTimer)
  const target = event.currentTarget
  const label = target?.querySelector?.('.bp-tab-name')
  if (label && label.scrollWidth <= label.clientWidth + 1) return
  tooltipTimer = window.setTimeout(() => {
    if (!target?.isConnected) return
    const rect = target.getBoundingClientRect()
    tooltip.value = { text: tab.name, x: rect.left + rect.width / 2, y: rect.bottom + 7 }
  }, 500)
}
function hideTabTooltip() {
  clearTimeout(tooltipTimer)
  if (tooltip.value.text) tooltip.value = { text: '', x: 0, y: 0 }
}

function alertCount(tab) {
  return Number(kimi.projectAlerts?.[tab.id]?.count) || 0
}
function failure(tab) {
  return Boolean(kimi.failureProjects?.[tab.id])
}
function tabState(tab) {
  if (isRunning(tab)) return 'running'
  if (failure(tab)) return 'error'
  if (alertCount(tab)) return 'done'
  return 'idle'
}
const errorTitle = '最近一次运行失败，打开对话查看'
function doneTitle(tab) {
  const count = alertCount(tab)
  return count ? `${count} 条新完成的对话，打开对话查看` : ''
}
function tabAria(tab) {
  const state = tabState(tab)
  if (state === 'running') return `${tab.name}，运行中`
  if (state === 'error') return `${tab.name}，最近一次运行失败`
  if (state === 'done') return `${tab.name}，${alertCount(tab)} 条新完成的对话`
  return tab.name
}
const isActive = tab => route.name === 'Project' && Number(route.params.id) === tab.id
const isRunning = tab => Boolean(kimi.runningProjects?.[tab.id])
const tabColor = tab => projectColor(tab.id)
const activeColor = computed(() => {
  const tab = store.tabs.find(item => item.id === Number(route.params.id))
  return tab ? tabColor(tab) : projectColor(0)
})

const setTabRef = (el, key) => {
  const node = el?.$el || el
  if (node) tabRefs.value[key] = node
}

function updateGlider() {
  const nav = navRef.value
  const key = route.name === 'Project' ? `project-${Number(route.params.id)}` : ''
  const active = nav && key ? tabRefs.value[key] : null
  if (!nav || !active) {
    gliderStyle.value = { opacity: 0, width: '0px', transform: 'translateY(-50%)' }
    return
  }
  const navRect = nav.getBoundingClientRect()
  const activeRect = active.getBoundingClientRect()
  gliderStyle.value = {
    width: `${activeRect.width}px`,
    transform: `translateX(${activeRect.left - navRect.left + nav.scrollLeft}px) translateY(-50%)`
  }
}

const scheduleGlider = () => nextTick(() => window.requestAnimationFrame(updateGlider))

function observeLayout() {
  if (!navRef.value) return
  if (!sizeObserver) sizeObserver = new ResizeObserver(scheduleGlider)
  sizeObserver.disconnect()
  sizeObserver.observe(navRef.value)
  const active = navRef.value.querySelector('.bp-tab-wrap.active')
  if (active) sizeObserver.observe(active)
}

function reorderProjectTabs(keys) {
  store.reorder(keys)
  return nextTick()
}

function closeTab(tab) {
  const index = store.tabs.findIndex(item => item.id === tab.id)
  const wasActive = isActive(tab)
  store.close(tab.id)
  if (!wasActive) return
  const next = store.tabs[index] || store.tabs[index - 1]
  if (next) router.push({ name: 'Project', params: { id: next.id, section: next.section || 'assets' } })
  else router.push({ name: 'Projects' })
}

watch(() => [route.name, route.params.id, store.tabs.map(tab => `${tab.id}:${tab.name}`).join('|')], () => {
  scheduleGlider()
  nextTick(observeLayout)
})
watch(() => [route.name, route.params.id], ([name, id]) => {
  if (name === 'Project' && id) kimi.clearProjectAlert(Number(id))
}, { immediate: true })
onMounted(() => {
  scheduleGlider()
  nextTick(observeLayout)
  window.addEventListener('resize', scheduleGlider)
  navRef.value?.addEventListener('scroll', updateGlider, { passive: true })
  navRef.value?.addEventListener('scroll', hideTabTooltip, { passive: true })
  tabDrag = createFloatingTabDrag(navRef.value, {
    itemSelector: '.bp-tab-wrap',
    ignoreSelector: '.bp-tab-close',
    getAccent: item => item.style.getPropertyValue('--tab-color') || '#2E6E8E',
    onDragStart: hideTabTooltip,
    onReorder: reorderProjectTabs,
    onCleanup: updateGlider
  })
})
onUnmounted(() => {
  tabDrag?.destroy()
  tabDrag = null
  sizeObserver?.disconnect()
  clearTimeout(tooltipTimer)
  window.removeEventListener('resize', scheduleGlider)
  navRef.value?.removeEventListener('scroll', updateGlider)
  navRef.value?.removeEventListener('scroll', hideTabTooltip)
})
</script>

<template>
  <nav ref="navRef" class="bp-tabs" :style="{ '--active-tab-color': activeColor }" aria-label="打开的项目">
    <span class="bp-nav-glider" :style="gliderStyle"></span>
    <span v-if="store.tabs.length" class="bp-tabs-sep" aria-hidden="true"></span>
    <div v-for="tab in store.tabs" :key="tab.id" :ref="el => setTabRef(el, `project-${tab.id}`)" class="bp-tab-wrap" :style="{ '--tab-color': tabColor(tab) }" :class="{ active: isActive(tab) }" :data-drag-key="tab.id" @mouseenter="showTabTooltip(tab, $event)" @mouseleave="hideTabTooltip">
      <RouterLink :to="{ name: 'Project', params: { id: tab.id, section: tab.section || 'assets' } }" class="bp-tab" :class="{ active: isActive(tab) }" :aria-label="tabAria(tab)" draggable="false" @click="hideTabTooltip">
        <span class="bp-tab-ico-wrap" :class="{ running: isRunning(tab) }">
          <ProjectTabIcon :project-id="tab.id" :color="tabColor(tab)" />
          <span v-if="tabState(tab) === 'running'" class="bp-tab-signal" aria-hidden="true">
            <i class="bp-tab-signal-dot d1"></i>
            <i class="bp-tab-signal-dot d2"></i>
            <i class="bp-tab-signal-dot d3"></i>
            <i class="bp-tab-signal-dot d4"></i>
            <i class="bp-tab-signal-ping p1"></i>
            <i class="bp-tab-signal-ping p2"></i>
            <i class="bp-tab-signal-ping p3"></i>
            <i class="bp-tab-signal-ping p4"></i>
          </span>
          <span v-if="tabState(tab) === 'error'" class="bp-tab-error" :title="errorTitle" aria-hidden="true">!</span>
          <span v-else-if="tabState(tab) === 'done'" class="bp-tab-done" :title="doneTitle(tab)" aria-hidden="true">{{ alertCount(tab) }}</span>
        </span>
        <span class="bp-tab-name">{{ tab.name }}</span>
      </RouterLink>
      <button type="button" class="bp-tab-close" :aria-label="`关闭 ${tab.name}`" @click.prevent.stop="closeTab(tab)">×</button>
    </div>
  </nav>
  <Teleport to="body">
    <div v-if="tooltip.text" class="bp-tab-tooltip" :style="{ left: `${tooltip.x}px`, top: `${tooltip.y}px` }" role="tooltip">{{ tooltip.text }}</div>
  </Teleport>
</template>

