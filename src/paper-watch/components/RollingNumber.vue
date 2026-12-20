<script setup lang="ts">
import { computed, ref, watch } from 'vue'

const props = defineProps<{
  value: number | string | null | undefined
  format?: (value: any) => string
}>()

const display = computed(() => {
  if (props.value === null || props.value === undefined) return '—'
  if (props.format) return props.format(props.value)
  return typeof props.value === 'number' ? props.value.toLocaleString('en-US') : String(props.value)
})

const chars = computed(() => [...display.value])
const play = ref(0)

watch(display, () => {
  play.value += 1
})
</script>

<template>
  <span class="pw-roll" :aria-label="display">
    <span
      v-for="(ch, index) in chars"
      :key="`${play}-${index}`"
      class="pw-rc"
      :style="{ animationDelay: `${index * 18}ms` }"
      aria-hidden="true"
    >{{ ch === ' ' ? '\u00A0' : ch }}</span>
  </span>
</template>
