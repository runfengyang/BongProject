<script setup>
import { ref } from 'vue'
import AiChatView from './AiChatView.vue'
import HubCapabilitiesView from '../hub/views/HubCapabilitiesView.vue'

const toolsOpen = ref(false)
const toolsVisited = ref(false)
const toolsRef = ref(null)

function openTools() {
  toolsVisited.value = true
  toolsOpen.value = true
  toolsRef.value?.refreshOverview?.()
}
function closeTools() {
  toolsOpen.value = false
}
</script>

<template>
  <div class="bp-hub-ai-module">
    <div v-show="!toolsOpen" class="bp-hub-ai-chat-wrap">
      <AiChatView :project-id="0" :global-mode="true" @open-capabilities="openTools" />
    </div>
    <div v-if="toolsVisited" v-show="toolsOpen" class="bp-hub-ai-tools-wrap">
      <HubCapabilitiesView ref="toolsRef" @close="closeTools" />
    </div>
  </div>
</template>

<style>
.bp-hub-ai-module { position: relative; height: 100%; min-height: 0; overflow: hidden; background: var(--bm-bg-page); }
.bp-hub-ai-module .bp-hub-ai-chat-wrap, .bp-hub-ai-module .bp-hub-ai-tools-wrap { height: 100%; min-height: 0; }
.bp-hub-ai-module .bp-hub-ai-chat-wrap > .bp-chat { width: calc(100% - 24px) !important; height: calc(100% - 20px) !important; margin: 10px 12px !important; }
.bp-hub-ai-module .bp-hub-ai-tools-wrap { overflow-y: auto; overflow-x: hidden; }
</style>
