<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { SpreadsheetEditor } from 'xlsx-vue-viewer'
import { XLSX_COMPACT_CSS, applyEditorChrome, bytesFromBase64, cleanFileError, useOfficeStorage } from '../../composables/useOfficeFile'

const props = defineProps({
  data: { type: String, required: true },
  name: { type: String, default: '工作簿.xlsx' },
  projectId: { type: Number, required: true },
  file: { type: Object, required: true },
  paneKey: { type: String, default: 'main' },
  fileKey: { type: String, default: '' }
})

const root = ref(null)
const editor = ref(null)
const loading = ref(true)
const error = ref('')
const content = computed(() => bytesFromBase64(props.data))
const storage = useOfficeStorage(props.projectId, props.file, props.name, { paneKey: props.paneKey, fileKey: props.fileKey })
const editorKey = computed(() => `${props.data.length}:${props.data.slice(0, 48)}:${props.data.slice(-48)}`)
let stopChrome = null

function syncChrome() {
  stopChrome?.()
  stopChrome = applyEditorChrome(() => editor.value?.element || root.value?.querySelector('xlsx-editor'), 'xlsx', XLSX_COMPACT_CSS)
}
watch(() => props.data, () => { loading.value = true; error.value = ''; syncChrome() })
onMounted(() => syncChrome())
onBeforeUnmount(() => {
  stopChrome?.()
  stopChrome = null
})

function onReady() {
  loading.value = false
  syncChrome()
}
function onError(failure) {
  error.value = cleanFileError(failure)
  loading.value = false
}
</script>

<template>
  <div ref="root" class="wb-office">
    <SpreadsheetEditor
      ref="editor"
      :key="editorKey"
      class="wb-office-editor"
      :bytes="content"
      :file-name="name"
      :storage="storage"
      locale="zh-CN"
      theme="light"
      @ready="onReady"
      @workbook-error="onError"
    />
    <div v-if="loading" class="wb-office-status">正在载入工作簿…</div>
    <p v-if="error" class="wb-office-error">{{ error }}</p>
  </div>
</template>

<style scoped>
.wb-office { position: relative; height: 100%; min-height: 0; overflow: hidden; background: #f3f2ef; }
.wb-office-editor { height: 100%; min-height: 0; }
.wb-office-status { position: absolute; inset: 0; display: grid; place-items: center; background: #f3f2ef; color: var(--bm-text-secondary); font-size: 12px; }
.wb-office-error { position: absolute; left: 12px; right: 12px; bottom: 10px; margin: 0; padding: 6px 9px; border-radius: 5px; background: color-mix(in srgb, var(--bm-accent-danger) 10%, #fff); color: var(--bm-accent-danger); font-size: 11px; }
</style>
