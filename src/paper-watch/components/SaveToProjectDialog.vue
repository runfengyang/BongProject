<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import Icon from './Icon.vue'
import Modal from './Modal.vue'
import { HUB_LITERATURE_PROJECT_ID, listBongProjects, savePaperToHub, savePaperToProject, type SavePaperPayload } from '../lib/project-library'
import { projectColor } from '../../utils/project-color'

const props = defineProps<{ open: boolean; paper: SavePaperPayload | null }>()
const emit = defineEmits<{
  (event: 'close'): void
  (event: 'saved', payload: { project: any; item: any; duplicate: boolean }): void
}>()

const projects = ref<any[]>([])
const hubCount = ref(0)
const loading = ref(false)
const error = ref('')
const query = ref('')
const savingId = ref<number | null>(null)
const searchInput = ref<HTMLInputElement | null>(null)

const filtered = computed(() => {
  const needle = query.value.trim().toLowerCase()
  if (!needle) return projects.value
  return projects.value.filter(project =>
    `${project.name || ''} ${project.status || ''} ${project.description || ''}`.toLowerCase().includes(needle),
  )
})

const metaLine = computed(() => {
  const paper = props.paper
  if (!paper) return ''
  const authors = paper.authors || []
  const head = authors.slice(0, 3).join('; ')
  const authorLine = authors.length > 3 ? `${head} et al.` : head
  return [paper.journal, paper.year, authorLine].filter(Boolean).join(' · ')
})

async function load() {
  loading.value = true
  error.value = ''
  try {
    const api = (window as any).electronAPI
    const [list, hubItems] = await Promise.all([
      listBongProjects(),
      api?.listLiterature ? api.listLiterature(HUB_LITERATURE_PROJECT_ID).catch(() => []) : Promise.resolve([]),
    ])
    projects.value = list
    hubCount.value = Array.isArray(hubItems) ? hubItems.length : 0
  } catch (caught: any) {
    error.value = String(caught?.message || caught)
  } finally {
    loading.value = false
  }
}

watch(
  () => props.open,
  async open => {
    if (!open) return
    query.value = ''
    error.value = ''
    savingId.value = null
    await load()
    await nextTick()
    searchInput.value?.focus()
  },
)

function close() {
  if (!savingId.value) emit('close')
}

async function choose(project: any) {
  if (savingId.value !== null || !props.paper) return
  savingId.value = Number(project.id)
  error.value = ''
  try {
    const result = await savePaperToProject(Number(project.id), props.paper)
    emit('saved', { project, ...result })
    emit('close')
  } catch (caught: any) {
    error.value = String(caught?.message || caught)
  } finally {
    savingId.value = null
  }
}

async function chooseHub() {
  if (savingId.value !== null || !props.paper) return
  savingId.value = HUB_LITERATURE_PROJECT_ID
  error.value = ''
  try {
    const result = await savePaperToHub(props.paper)
    emit('saved', { project: { id: HUB_LITERATURE_PROJECT_ID, name: '关注文献' }, ...result })
    emit('close')
  } catch (caught: any) {
    error.value = String(caught?.message || caught)
  } finally {
    savingId.value = null
  }
}

function countLabel(project: any) {
  const count = Number(project.literature_count || 0)
  return count ? `${count} 篇` : '空'
}
</script>

<template>
  <Modal :open="open" title="保存到文献库" @close="close">
    <div v-if="paper" class="pw-save-preview">
      <b>{{ paper.title }}</b>
      <span>{{ metaLine }}</span>
    </div>
    <button
      type="button"
      class="pw-save-hub-row"
      :disabled="savingId !== null"
      title="关注文献"
      @click="chooseHub"
    >
      <span class="pw-save-hub-icon"><Icon name="lit-star" /></span>
      <span class="pw-sp">关注文献</span>
      <span class="pw-cnt">{{ savingId === HUB_LITERATURE_PROJECT_ID ? '保存中…' : countLabel({ literature_count: hubCount }) }}</span>
    </button>
    <label class="pw-save-search">
      <Icon name="search" />
      <input ref="searchInput" v-model="query" type="search" placeholder="筛选项目…" aria-label="筛选项目" />
    </label>
    <div v-if="error" class="pw-notice error pw-form-error">{{ error }}</div>
    <div v-if="loading" class="pw-save-empty">正在读取项目…</div>
    <template v-else>
      <div v-if="!filtered.length" class="pw-save-empty">
        {{ projects.length ? '没有匹配的项目' : '当前没有可用项目' }}
      </div>
      <div v-else class="pw-save-projects" role="list">
        <button
          v-for="project in filtered"
          :key="project.id"
          type="button"
          class="pw-save-project"
          role="listitem"
          :disabled="savingId !== null"
          :title="project.status ? `${project.name} · ${project.status}` : project.name"
          @click="choose(project)"
        >
          <i class="pw-save-dot" :style="{ background: projectColor(project.id) }" />
          <span class="pw-sp">{{ project.name }}</span>
          <span class="pw-cnt">{{ savingId === Number(project.id) ? '保存中…' : countLabel(project) }}</span>
        </button>
      </div>
    </template>
  </Modal>
</template>
