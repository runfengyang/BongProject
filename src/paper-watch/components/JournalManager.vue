<script setup lang="ts">
import { computed, ref } from 'vue'
import Modal from './Modal.vue'
import { api } from '../lib/api'
import type { JournalOverview } from '../lib/types'
import { useAppStore } from '../stores/app'
import { FIELD_LABELS, fieldTone, formatCount } from '../lib/ui'

const emit = defineEmits<{ (event: 'changed'): void }>()

const store = useAppStore()
const open = ref(false)
const overview = ref<JournalOverview[]>([])
const loading = ref(false)
const saving = ref('')

const FIELD_ORDER = ['Finance', 'Economics', 'Statistics', 'Econometrics', 'Accounting', 'Management', 'Finance & Management', 'Extended']

const groups = computed(() => {
  const buckets = new Map<string, JournalOverview[]>()
  for (const item of overview.value) {
    const key = item.field || 'Extended'
    if (!buckets.has(key)) buckets.set(key, [])
    buckets.get(key)!.push(item)
  }
  const fields = [...buckets.keys()].sort((a, b) => {
    const orderA = FIELD_ORDER.indexOf(a)
    const orderB = FIELD_ORDER.indexOf(b)
    if (orderA === -1 && orderB === -1) return a.localeCompare(b)
    if (orderA === -1) return 1
    if (orderB === -1) return -1
    return orderA - orderB
  })
  return fields.map(field => {
    const items = [...buckets.get(field)!].sort(
      (a, b) => Number(b.core) - Number(a.core) || a.name.localeCompare(b.name),
    )
    const enabledCount = items.filter(item => item.enabled).length
    return { field, items, enabledCount, allEnabled: enabledCount === items.length }
  })
})

async function load() {
  loading.value = true
  try {
    overview.value = await api.journalOverview()
  } catch (caught) {
    store.notify(String(caught), 'error')
  } finally {
    loading.value = false
  }
}

function openManager() {
  open.value = true
  load()
}

async function toggleJournal(item: JournalOverview) {
  if (saving.value) return
  saving.value = item.code
  try {
    overview.value = await api.setJournalEnabled(item.code, !item.enabled)
    emit('changed')
  } catch (caught) {
    store.notify(String(caught), 'error')
  } finally {
    saving.value = ''
  }
}

async function toggleGroup(group: { field: string; items: JournalOverview[]; allEnabled: boolean }) {
  if (saving.value) return
  const codes = group.items.map(item => item.code)
  const next = !group.allEnabled
  saving.value = `field:${group.field}`
  try {
    overview.value = await api.setJournalsEnabled(codes, next)
    emit('changed')
  } catch (caught) {
    store.notify(String(caught), 'error')
  } finally {
    saving.value = ''
  }
}

defineExpose({ open: openManager })
</script>

<template>
  <Modal :open="open" title="期刊管理" wide @close="open = false">
    <p class="pw-jm-hint">停用的期刊不出现在检索结果、领域/期刊计数和 MCP 检索中，同步也会跳过；已有论文保留，重新启用即可恢复。</p>
    <div v-if="loading && !overview.length" class="pw-loading-line">正在读取期刊…</div>
    <div v-else class="pw-jm-groups">
      <section v-for="group in groups" :key="group.field" class="pw-jm-group">
        <header class="pw-jm-group-head">
          <i class="pw-jm-dot" :style="{ background: fieldTone(group.field).color }" />
          <h4>{{ FIELD_LABELS[group.field] || group.field }}</h4>
          <span class="pw-jm-group-n">{{ group.enabledCount }}/{{ group.items.length }}</span>
          <button
            type="button"
            class="pw-text-btn pw-jm-group-btn"
            :disabled="saving === `field:${group.field}`"
            @click="toggleGroup(group)"
          >
            {{ group.allEnabled ? '全部停用' : '全部启用' }}
          </button>
        </header>
        <div class="pw-jm-list">
          <div v-for="item in group.items" :key="item.code" class="pw-jm-row" :class="{ off: !item.enabled }">
            <span class="pw-jm-code">{{ item.code }}</span>
            <span class="pw-jm-name" :title="item.name">{{ item.name }}</span>
            <span class="pw-jm-meta">{{ formatCount(item.library_count) }} 篇</span>
            <button
              type="button"
              class="pw-tgl"
              :class="{ on: item.enabled }"
              :aria-pressed="item.enabled"
              :aria-label="`${item.enabled ? '停用' : '启用'} ${item.name}`"
              :disabled="Boolean(saving)"
              @click="toggleJournal(item)"
            />
          </div>
        </div>
      </section>
    </div>
  </Modal>
</template>
