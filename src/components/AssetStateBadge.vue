<script setup>
import { computed } from 'vue'

const props = defineProps({ state: { type: String, default: '' } })
const LABELS = { online: '在线，尚未下载', offline: '来源不可用', missing: '文件缺失' }
const label = computed(() => LABELS[props.state] || '')
</script>

<template>
  <span v-if="state && state !== 'available' && state !== 'partial'" class="bp-file-state" :class="state" :title="label" :aria-label="label">
    <svg v-if="state === 'online'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M7 17h9a3 3 0 0 0 .4-5.97A5 5 0 0 0 7.1 9.5 4 4 0 0 0 7 17Z" stroke-dasharray="2 2"/></svg>
    <svg v-else-if="state === 'offline'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M9 7V3M15 7V3M6 7h12v4a6 6 0 0 1-12 0Z"/><path d="M3 3l18 18"/></svg>
    <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/><path d="M11 12a1.5 1.5 0 1 1 2 1.4c-.7.3-1 .8-1 1.6M12 17h.01"/></svg>
  </span>
</template>

<style scoped>
.bp-file-state { display: inline-grid; place-items: center; width: 14px; height: 14px; margin-left: 4px; color: var(--bm-text-muted); vertical-align: -2px; }
.bp-file-state svg { width: 12px; height: 12px; }
.bp-file-state.online { color: #4f7f9d; }
.bp-file-state.offline, .bp-file-state.missing { color: var(--bm-accent-orange); }
</style>
