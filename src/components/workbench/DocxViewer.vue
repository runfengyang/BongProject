<script setup>
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { WordEditor } from 'docx-vue-viewer'
import { DOCX_COMPACT_CSS, applyEditorChrome, bytesFromBase64, cleanFileError, useOfficeStorage } from '../../composables/useOfficeFile'

const props = defineProps({
  data: { type: String, required: true },
  name: { type: String, default: '文档.docx' },
  projectId: { type: Number, required: true },
  file: { type: Object, required: true },
  paneKey: { type: String, default: 'main' },
  fileKey: { type: String, default: '' },
  readOnly: { type: Boolean, default: false }
})

const root = ref(null)
const editor = ref(null)
const loading = ref(true)
const error = ref('')
let mounted = false
let token = 0
let stopChrome = null

const storage = useOfficeStorage(props.projectId, props.file, props.name, { paneKey: props.paneKey, fileKey: props.fileKey })

function syncChrome() {
  stopChrome?.()
  stopChrome = applyEditorChrome(() => editor.value?.element || root.value?.querySelector('docx-editor'), 'docx', DOCX_COMPACT_CSS)
}

async function loadDocument() {
  const current = ++token
  loading.value = true
  error.value = ''
  try {
    const bytes = bytesFromBase64(props.data)
    await editor.value?.load(bytes)
    if (current !== token) return
  } catch (failure) {
    if (current === token) error.value = cleanFileError(failure)
  } finally {
    if (current === token) loading.value = false
  }
}
function onDocumentError(failure) {
  error.value = cleanFileError(failure)
}

watch(() => props.data, () => { if (mounted) { loadDocument(); syncChrome() } })
onMounted(() => {
  mounted = true
  syncChrome()
  loadDocument()
})
onBeforeUnmount(() => {
  stopChrome?.()
  stopChrome = null
})
</script>

<template>
  <div ref="root" class="wb-docx">
    <WordEditor
      ref="editor"
      class="wb-docx-editor"
      :file-name="name"
      :storage="readOnly ? null : storage"
      :read-only="readOnly"
      :show-thumbnails="false"
      locale="zh"
      theme="light"
      @document-error="onDocumentError"
    />
    <div v-if="loading" class="wb-docx-status">正在载入 Word 文档…</div>
    <p v-if="error" class="wb-docx-error">{{ error }}</p>
  </div>
</template>

<style scoped>
.wb-docx { position: relative; height: 100%; min-height: 0; overflow: hidden; background: #f3f2ef; }
.wb-docx-editor { height: 100%; min-height: 0; }
.wb-docx-status { position: absolute; inset: 0; display: grid; place-items: center; background: #f3f2ef; color: var(--bm-text-secondary); font-size: 12px; }
.wb-docx-error { position: absolute; left: 12px; right: 12px; bottom: 10px; margin: 0; padding: 6px 9px; border-radius: 5px; background: color-mix(in srgb, var(--bm-accent-danger) 10%, #fff); color: var(--bm-accent-danger); font-size: 11px; }
</style>
