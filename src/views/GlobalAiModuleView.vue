<script setup>
import { nextTick, onBeforeUnmount, reactive, ref } from 'vue'
import AiChatView from './AiChatView.vue'
import HubCapabilitiesView from '../hub/views/HubCapabilitiesView.vue'
import HubLibraryView from '../hub/views/HubLibraryView.vue'
import HubMyAiView from '../hub/views/HubMyAiView.vue'
import OpenCodeSettingsDialog from '../components/kimi/OpenCodeSettingsDialog.vue'

const TAB_IDS = new Set(['chat', 'tools', 'library', 'myai', 'settings'])
const savedTab = sessionStorage.getItem('bong:hub-ai-module-tab') || 'chat'
const activeTab = ref(TAB_IDS.has(savedTab) ? savedTab : 'chat')
const visited = reactive({
  tools: activeTab.value === 'tools',
  library: activeTab.value === 'library',
  myai: activeTab.value === 'myai',
  settings: activeTab.value === 'settings'
})

const chatRef = ref(null)
const toolsRef = ref(null)
const myaiRef = ref(null)
const toast = ref('')
let toastTimer = null

function showToast(text) {
  toast.value = String(text || '')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { toast.value = '' }, 2600)
}

function markVisited(id) {
  if (id in visited) visited[id] = true
}

async function switchTab(id) {
  if (!TAB_IDS.has(id)) return
  markVisited(id)
  activeTab.value = id
  try { sessionStorage.setItem('bong:hub-ai-module-tab', id) } catch { /* ignore */ }
  await nextTick()
  if (id === 'tools') toolsRef.value?.refreshOverview?.().catch(() => {})
  if (id === 'myai') myaiRef.value?.refresh?.().catch(() => {})
}

async function onOpenCapabilities(scope = 'installed') {
  markVisited('tools')
  activeTab.value = 'tools'
  try { sessionStorage.setItem('bong:hub-ai-module-tab', 'tools') } catch { /* ignore */ }
  await nextTick()
  toolsRef.value?.openSection?.('plugins', scope || 'installed')
  toolsRef.value?.refreshOverview?.().catch(() => {})
}

async function onLibraryOpenSession(sessionId) {
  await switchTab('chat')
  await new Promise(resolve => setTimeout(resolve, 60))
  const ok = await chatRef.value?.openHubSession?.(sessionId)
  if (!ok) showToast('未找到这条来源对话')
}

onBeforeUnmount(() => {
  clearTimeout(toastTimer)
})
</script>

<template>
  <div class="bp-hub-ai-module">
    <AiChatView
      ref="chatRef"
      :project-id="0"
      :global-mode="true"
      :hub-tab="activeTab"
      @update:hub-tab="switchTab"
      @open-capabilities="onOpenCapabilities"
    >
      <template #hub-panels>
        <div v-if="visited.tools" v-show="activeTab === 'tools'" class="bp-hub-ai-embed-scroll">
          <HubCapabilitiesView ref="toolsRef" />
        </div>
        <div v-if="visited.library" v-show="activeTab === 'library'" class="bp-hub-ai-embed-fill">
          <HubLibraryView @open-session="onLibraryOpenSession" />
        </div>
        <div v-if="visited.myai" v-show="activeTab === 'myai'" class="bp-hub-ai-embed-fill">
          <HubMyAiView ref="myaiRef" />
        </div>
        <div v-if="visited.settings" v-show="activeTab === 'settings'" class="bp-hub-ai-embed-fill">
          <OpenCodeSettingsDialog :open="true" :hub="true" :embedded="true" />
        </div>
      </template>
    </AiChatView>

    <div v-if="toast" class="bp-hub-ai-toast" role="status">{{ toast }}</div>
  </div>
</template>

<style>
.bp-hub-ai-module { position: relative; height: 100%; min-height: 0; overflow: hidden; background: #f5f6f8; }
.bp-hub-ai-module > .bp-chat { width: 100% !important; height: 100% !important; margin: 0 !important; padding: 12px !important; gap: 12px !important; background: #f5f6f8 !important; }
.bp-hub-ai-module > .bp-chat.is-rail-collapsed { gap: 0 !important; }
.bp-hub-ai-module .bp-chat .bp-chat-rail-toggle { left: calc(var(--bp-chat-rail-width) + 18px) !important; }
.bp-hub-ai-module .bp-chat.is-rail-collapsed .bp-chat-rail-toggle { left: 16px !important; }
.bp-hub-ai-embed-fill { height: 100%; min-height: 0; overflow: hidden; display: flex; flex-direction: column; background: #fff; }
.bp-hub-ai-embed-fill > * { flex: 1; min-height: 0; }
.bp-hub-ai-embed-scroll { height: 100%; min-height: 0; overflow-y: auto; overflow-x: hidden; background: #fff; }
.bp-hub-ai-embed-scroll .cap-page { background: #fff; }
.bp-hub-ai-toast { position: fixed; left: 50%; bottom: 32px; z-index: 2600; transform: translateX(-50%); padding: 8px 16px; border: 1px solid rgba(23, 24, 26, .08); border-radius: 999px; background: var(--bm-bg-card); color: var(--bm-text-primary); font-size: 12.5px; box-shadow: 0 8px 24px rgba(23, 24, 26, .12); }
</style>
