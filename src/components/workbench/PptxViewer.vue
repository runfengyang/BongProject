<script setup>
import { computed, ref, watch } from 'vue'
import { PowerPointViewer } from 'pptx-vue-viewer'
import { bytesFromBase64, cleanFileError, useOfficeStorage } from '../../composables/useOfficeFile'

const props = defineProps({
  data: { type: String, required: true },
  name: { type: String, default: '演示文稿.pptx' },
  projectId: { type: Number, required: true },
  file: { type: Object, required: true },
  paneKey: { type: String, default: 'main' },
  fileKey: { type: String, default: '' }
})

const loading = ref(true)
const error = ref('')
const content = computed(() => bytesFromBase64(props.data))
const storage = useOfficeStorage(props.projectId, props.file, props.name, { paneKey: props.paneKey, fileKey: props.fileKey })
const editorKey = computed(() => `${props.data.length}:${props.data.slice(0, 48)}:${props.data.slice(-48)}`)
watch(() => props.data, () => { loading.value = true; error.value = '' })

function onLoad() {
  loading.value = false
}
function onError(failure) {
  error.value = cleanFileError(failure)
  loading.value = false
}
</script>

<template>
  <div class="wb-office">
    <PowerPointViewer
      :key="editorKey"
      class="wb-office-editor"
      :content="content"
      :storage="storage"
      can-edit
      :autosave="false"
      default-locale="zh-CN"
      theme="light"
      @load="onLoad"
      @error="onError"
    />
    <div v-if="loading" class="wb-office-status">正在载入演示文稿…</div>
    <p v-if="error" class="wb-office-error">{{ error }}</p>
  </div>
</template>

<style scoped>
.wb-office { position: relative; height: 100%; min-height: 0; overflow: hidden; background: #f3f2ef; }
.wb-office-editor { height: 100%; min-height: 0; }
.wb-office-status { position: absolute; inset: 0; display: grid; place-items: center; background: #f3f2ef; color: var(--bm-text-secondary); font-size: 12px; }
.wb-office-error { position: absolute; left: 12px; right: 12px; bottom: 10px; margin: 0; padding: 6px 9px; border-radius: 5px; background: color-mix(in srgb, var(--bm-accent-danger) 10%, #fff); color: var(--bm-accent-danger); font-size: 11px; }
</style>
