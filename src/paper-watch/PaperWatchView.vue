<script setup lang="ts">
import { computed, onActivated, onMounted, onUnmounted, ref } from 'vue'
import { RouterView, useRoute, useRouter } from 'vue-router'
import Icon from './components/Icon.vue'
import { useAppStore } from './stores/app'
import { syncAiConfig } from './lib/bridge'

const store = useAppStore()
const route = useRoute()
const router = useRouter()

const dockRef = ref<HTMLElement | null>(null)
const dockTip = ref({ show: false, text: '', left: 0, top: 0 })

const mainItems = [
  { view: 'search', label: '检索顶刊', path: '/paper-watch', icon: 'search' },
  { view: 'rr', label: 'R&R 管理', path: '/paper-watch/rr', icon: 'repeat' },
  { view: 'literature', label: '文献管理', path: '/paper-watch/literature', icon: 'lit-star' },
]
const settingsItem = { view: 'settings', label: '设置', path: '/paper-watch/settings', icon: 'sliders' }

const activeView = computed(() => {
  if (route.path.startsWith('/paper-watch/rr')) return 'rr'
  if (route.path.startsWith('/paper-watch/literature')) return 'literature'
  if (route.path.startsWith('/paper-watch/settings')) return 'settings'
  return 'search'
})

function navigate(path: string) {
  dockTip.value.show = false
  if (route.path !== path) router.push(path)
}

function onDockMove(event: PointerEvent) {
  const dock = dockRef.value
  if (!dock) return
  const buttons = [...dock.querySelectorAll<HTMLElement>('.pw-dock-btn')]
  const centers = buttons.map(button => {
    const rect = button.getBoundingClientRect()
    return rect.top + rect.height / 2
  })
  buttons.forEach((button, index) => {
    const distance = Math.abs(event.clientY - centers[index]) / 32
    const factor = distance < 2 ? (1 + Math.cos((Math.PI * distance) / 2)) / 2 : 0
    button.style.setProperty('--mag', (1 + 0.16 * factor).toFixed(3))
  })
}

function onDockLeave() {
  dockRef.value?.querySelectorAll<HTMLElement>('.pw-dock-btn').forEach(button => {
    button.style.setProperty('--mag', '1')
  })
  dockTip.value.show = false
}

function showTip(event: PointerEvent, label: string) {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  dockTip.value = {
    show: true,
    text: label,
    left: Math.round(rect.right + 8),
    top: Math.round(rect.top + rect.height / 2 - 12),
  }
}

async function refreshAiConfig() {
  await syncAiConfig()
  try {
    await store.loadSettings()
  } catch {
    /* 设置稍后仍可重试 */
  }
}

onMounted(async () => {
  try {
    await store.loadSettings()
  } catch (error) {
    store.notify(`设置读取失败：${String(error)}`, 'error')
  }
  try {
    await store.bootstrap()
  } catch (error) {
    store.notify(`初始化失败：${String(error)}`, 'error')
  }
  try {
    await store.initEvents()
  } catch (error) {
    store.notify(`事件订阅失败：${String(error)}`, 'error')
  }
  await refreshAiConfig()
})

onActivated(() => {
  refreshAiConfig().catch(() => {})
})

onUnmounted(() => {
  store.disposeEvents()
})
</script>

<template>
  <div class="pw-app">
    <div class="pw-dock-wrap">
      <nav
        ref="dockRef"
        class="pw-dock"
        aria-label="Paper Watch 导航"
        @pointermove="onDockMove"
        @pointerleave="onDockLeave"
      >
        <button
          v-for="item in mainItems"
          :key="item.view"
          type="button"
          class="pw-dock-btn"
          :class="{ on: activeView === item.view }"
          :aria-label="item.label"
          :aria-current="activeView === item.view ? 'page' : undefined"
          @pointerenter="showTip($event, item.label)"
          @click="navigate(item.path)"
        >
          <Icon :name="item.icon" />
        </button>
        <span class="pw-dock-sep" aria-hidden="true" />
        <button
          type="button"
          class="pw-dock-btn"
          :class="{ on: activeView === settingsItem.view }"
          :aria-label="settingsItem.label"
          :aria-current="activeView === settingsItem.view ? 'page' : undefined"
          @pointerenter="showTip($event, settingsItem.label)"
          @click="navigate(settingsItem.path)"
        >
          <Icon :name="settingsItem.icon" />
        </button>
      </nav>
      <div
        class="pw-dock-tip"
        :class="{ show: dockTip.show }"
        :style="{ left: `${dockTip.left}px`, top: `${dockTip.top}px` }"
        aria-hidden="true"
      >
        {{ dockTip.text }}
      </div>
    </div>

    <main class="pw-workspace" :class="{ 'is-literature': activeView === 'literature' }">
      <RouterView v-slot="{ Component }">
        <component :is="Component" />
      </RouterView>
    </main>

    <Transition name="pw-toast">
      <div v-if="store.toast" class="pw-toast" :class="`is-${store.toastKind}`">
        <span class="pw-toast-icon"><Icon :name="store.toastKind === 'error' ? 'x' : 'check'" /></span>
        <span>{{ store.toast }}</span>
      </div>
    </Transition>
  </div>
</template>
