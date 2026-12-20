<script setup>
import { computed, onActivated, ref } from 'vue'
import WorkbenchFileView from './WorkbenchFileView.vue'

const props = defineProps({ projectId: { type: Number, required: true }, file: { type: Object, required: true }, paneKey: { type: String, default: 'main' }, chrome: { type: Boolean, default: false }, reloadToken: { type: Number, default: 0 } })
const emit = defineEmits(['close'])
const error = ref('')
const activationTick = ref(0)

onActivated(() => { activationTick.value += 1 })

const extension = computed(() => {
  const name = props.file.name || ''
  const value = name.includes('.') ? name.split('.').pop() : ''
  return value ? value.toUpperCase().slice(0, 4) : 'FILE'
})

async function openExternal() {
  error.value = ''
  try {
    if (props.file.type === 'asset') await window.electronAPI.openAsset(props.projectId, props.file.assetId, 'open')
    else if (props.file.type === 'literature') await window.electronAPI.openLiteratureAttachment(props.projectId, props.file.itemId, 'open', props.file.attachmentId)
    else await window.electronAPI.openLocalPath(props.file.path)
  } catch (failure) {
    error.value = String(failure?.message || failure).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
  }
}
</script>

<template>
  <section class="wb-pane" :class="{ 'is-chrome': chrome }" :data-file="file.key">
    <header v-if="!chrome" class="wb-pane-head">
      <span class="wb-pane-icon">{{ extension }}</span>
      <span class="wb-pane-name" :title="file.name">{{ file.name }}</span>
      <button type="button" class="wb-pane-action" title="用系统应用打开" aria-label="用系统应用打开" @click="openExternal">↗</button>
      <button type="button" class="wb-pane-action" title="从工作台移除" aria-label="从工作台移除" @click="emit('close', file.key)">×</button>
    </header>
    <p v-if="error" class="wb-pane-error" role="alert">{{ error }}</p>
    <div class="wb-pane-body"><WorkbenchFileView :project-id="projectId" :file="file" :pane-key="paneKey" :reload-token="reloadToken" :activation-token="activationTick" /></div>
  </section>
</template>

<style scoped>
.wb-pane { display: flex; flex-direction: column; min-width: 0; min-height: 0; overflow: hidden; border: 1px solid var(--bm-border-default); border-radius: 6px; background: var(--bm-bg-card); }
.wb-pane.is-chrome { border: 0; border-radius: 0; }
.wb-pane-head { display: flex; align-items: center; gap: 6px; flex: none; min-height: 31px; padding: 3px 5px 3px 7px; border-bottom: 1px solid var(--bm-border-subtle); background: var(--bm-bg-sidebar); }
.wb-pane-icon { display: grid; place-items: center; min-width: 24px; height: 18px; padding: 0 3px; border: 1px solid var(--bm-border-default); border-radius: 3px; color: var(--bm-text-secondary); font: 7px var(--bm-font-data); }
.wb-pane-name { min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--bm-text-primary); font-size: 10.5px; }
.wb-pane-action { display: grid; place-items: center; width: 22px; height: 22px; padding: 0; border: 0; border-radius: 4px; background: none; color: var(--bm-text-tertiary); font-size: 13px; }
.wb-pane-action:hover { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.wb-pane-error { margin: 5px 7px 0; padding: 4px 6px; border-radius: 4px; color: var(--bm-accent-danger); background: color-mix(in srgb, var(--bm-accent-danger) 8%, transparent); font-size: 10.5px; }
.wb-pane-body { flex: 1; min-height: 0; overflow: hidden; }
</style>
