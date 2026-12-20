<script setup lang="ts">
import { computed } from 'vue'
import Icon from './Icon.vue'

const props = defineProps<{ page: number; total: number; pageSize: number }>()
const emit = defineEmits<{ (event: 'change', page: number): void }>()
const pages = computed(() => Math.max(1, Math.ceil(props.total / props.pageSize)))

const items = computed<(number | '…')[]>(() => {
  const last = pages.value
  const current = props.page
  if (last <= 7) return Array.from({ length: last }, (_, index) => index + 1)
  const list: (number | '…')[] = [1]
  const start = Math.max(2, current - 1)
  const end = Math.min(last - 1, current + 1)
  if (start > 2) list.push('…')
  for (let value = start; value <= end; value += 1) list.push(value)
  if (end < last - 1) list.push('…')
  list.push(last)
  return list
})
</script>

<template>
  <div class="pw-pager" role="navigation" aria-label="分页">
    <button type="button" :disabled="page <= 1" aria-label="上一页" @click="emit('change', page - 1)">
      <Icon name="chevron-left" />
    </button>
    <button
      v-for="(item, index) in items"
      :key="`${item}-${index}`"
      type="button"
      :class="{ on: item === page }"
      :disabled="item === '…'"
      @click="typeof item === 'number' && emit('change', item)"
    >
      {{ item }}
    </button>
    <button type="button" :disabled="page >= pages" aria-label="下一页" @click="emit('change', page + 1)">
      <Icon name="chevron-right" />
    </button>
  </div>
</template>
