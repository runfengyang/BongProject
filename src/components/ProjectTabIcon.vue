<script setup>
import { computed } from 'vue'

const props = defineProps({
  projectId: { type: Number, required: true },
  color: { type: String, default: '#0092DD' }
})

const VARIANTS = ['f1', 'f3', 'f4', 'f5', 'f6']

function hashId(value) {
  let hash = Math.imul(Number(value) || 0, 2654435761)
  hash ^= hash >>> 13
  hash = Math.imul(hash, 1597334677)
  hash ^= hash >>> 16
  return Math.abs(hash)
}

const variant = computed(() => VARIANTS[hashId(props.projectId) % VARIANTS.length])
</script>

<template>
  <svg class="bp-tab-ico" viewBox="0 0 24 24" fill="none" :style="{ '--tab-accent': color }" aria-hidden="true">
    <template v-if="variant === 'f1'">
      <path d="M3.6 7.4a2 2 0 0 1 2-2h3.2l2 2h7.6a2 2 0 0 1 2 2v6.8a2 2 0 0 1-2 2H5.6a2 2 0 0 1-2-2z" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round"/>
      <path class="tab-accent tab-folder-tab" d="M5 5.2h4.4l2.2 2.2H5z"/>
      <path d="M7.4 12.4h9.2" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" opacity=".35"/>
    </template>
    <template v-else-if="variant === 'f3'">
      <path class="tab-folder-page" d="M5.2 5.6h11.4a2 2 0 0 1 2 2v1.2" stroke="currentColor" stroke-width="1.55" opacity=".4" stroke-linecap="round"/>
      <rect x="3.8" y="7.4" width="16.4" height="9.4" rx="2" stroke="currentColor" stroke-width="1.75"/>
      <rect class="tab-accent tab-folder-index" x="15.2" y="3.2" width="5" height="5" rx="1.4"/>
      <path d="M7.4 12.4h7" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" opacity=".35"/>
    </template>
    <template v-else-if="variant === 'f4'">
      <path d="M3.6 7.4a2 2 0 0 1 2-2h12.6l2.4 2.4v8.4a2 2 0 0 1-2 2H5.6a2 2 0 0 1-2-2z" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round"/>
      <path d="M13.8 5.4l6.8 6.8" stroke="currentColor" stroke-width="1.35" opacity=".28"/>
      <circle class="tab-accent tab-folder-dot" cx="16.7" cy="14.7" r="2.1"/>
    </template>
    <template v-else-if="variant === 'f5'">
      <path d="M3.6 7.4a2 2 0 0 1 2-2h3.2l2 2h7.6a2 2 0 0 1 2 2v6.8a2 2 0 0 1-2 2H5.6a2 2 0 0 1-2-2z" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round"/>
      <path d="M3.8 12.6h16.4" stroke="currentColor" stroke-width="1.35" opacity=".3"/>
      <path class="tab-accent tab-folder-pocket" d="M8.8 13.2a3.2 3.2 0 0 0 6.4 0z"/>
    </template>
    <template v-else>
      <path d="M3.6 7.4a2 2 0 0 1 2-2h3.2l2 2h7.6a2 2 0 0 1 2 2v6.8a2 2 0 0 1-2 2H5.6a2 2 0 0 1-2-2z" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round"/>
      <path class="tab-accent-stroke tab-folder-band" d="M3.8 11.2h16.4" stroke-width="2.4"/>
      <circle class="tab-accent tab-folder-knot" cx="12" cy="11.2" r="1.9"/>
    </template>
  </svg>
</template>
