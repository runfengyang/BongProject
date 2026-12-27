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

<style>
/* PowerPoint 编辑器 chrome（标题栏 / 功能区）紧凑化：组件 token 在 pptx-ui-* 的 :host 里声明，需用外层规则覆盖。 */
.wb-office .pptx-vue-viewer {
  --office-command-large-height: 50px;
  --office-command-large-icon: 22px;
  --office-command-large-min-width: 40px;
  --office-command-tall-height: 44px;
  --office-command-tall-icon: 20px;
  --office-command-small-icon: 15px;
  --office-ribbon-row-height: 19px;
  --office-control-height-md: 24px;
  --office-control-height-sm: 22px;
  --office-control-height-xs: 20px;
  --office-icon-size: 15px;
  --office-icon-size-md: 14px;
}
.wb-office .pptx-vue-viewer pptx-ui-title-bar { --office-title-bar-height: 30px; }
.wb-office .pptx-vue-viewer pptx-ui-ribbon-tabs { --office-ribbon-tab-height: 30px; --office-font-size: 12px; }
.wb-office .pptx-vue-viewer pptx-ui-ribbon-group { --office-ribbon-group-height: 64px; --office-ribbon-caption-size: 10px; --office-ribbon-caption-line-height: 13px; --office-ribbon-group-padding: 2px 6px 0; }

/* 开始选项卡的功能区是 light DOM（.group / button.b） */
.wb-office .pptx-vue-viewer [class~="min-h-[82px]"] { min-height: 0 !important; }
.wb-office .pptx-vue-viewer .group { min-height: 64px !important; padding: 2px 6px 0 !important; }
.wb-office .pptx-vue-viewer .caption { font-size: 10px !important; line-height: 13px !important; }
.wb-office .pptx-vue-viewer button.b:not([data-size]) { height: 21px !important; min-height: 21px !important; font-size: 11.5px !important; padding: 0 5px !important; gap: 5px !important; line-height: 14px !important; }
.wb-office .pptx-vue-viewer button.b:not([data-size]) svg { width: 15px !important; height: 15px !important; }
.wb-office .pptx-vue-viewer button.b:not([data-size]) svg.chev { width: 9px !important; height: 9px !important; }
.wb-office .pptx-vue-viewer .cluster[data-stack] > button.b { height: 19px !important; min-height: 19px !important; }
.wb-office .pptx-vue-viewer button.b[data-size=large] { height: 50px !important; min-height: 50px !important; min-width: 44px !important; padding: 2px 4px !important; line-height: 13px !important; gap: 1px !important; }
.wb-office .pptx-vue-viewer button.b[data-size=large] svg:not(.chev) { width: 22px !important; height: 22px !important; }
.wb-office .pptx-vue-viewer button.b[data-size=large] svg.chev { width: 8px !important; height: 8px !important; }
.wb-office .pptx-vue-viewer .slot > button.b[data-pptx-chrome=split-main][data-size=large] { height: 38px !important; min-height: 38px !important; min-width: 48px !important; }
.wb-office .pptx-vue-viewer .slot > button.b[data-pptx-chrome=split-caret][data-size=caret] { height: 18px !important; border-bottom-width: 8px !important; margin-bottom: -8px !important; }
.wb-office .pptx-vue-viewer input.num { height: 22px !important; width: 46px !important; }
</style>
