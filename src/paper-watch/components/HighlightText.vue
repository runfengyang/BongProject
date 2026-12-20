<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{ text: string; terms: string[] }>()

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function termPattern(term: string) {
  const escaped = escapeRegExp(term)
  if (/\s/.test(term) || !/^[a-z0-9]+$/i.test(term)) return escaped
  if (term.length <= 2) return `\\b${escaped}\\b`
  return `\\b${escaped}\\w*`
}

const parts = computed(() => {
  const terms = props.terms.map(term => term.trim()).filter(Boolean)
  if (!terms.length || !props.text) return [{ text: props.text, hit: false }]
  const pattern = terms
    .sort((a, b) => b.length - a.length)
    .map(termPattern)
    .filter(Boolean)
    .join('|')
  if (!pattern) return [{ text: props.text, hit: false }]
  const re = new RegExp(`(${pattern})`, 'gi')
  const out: { text: string; hit: boolean }[] = []
  let last = 0
  for (const match of props.text.matchAll(re)) {
    const index = match.index ?? 0
    if (index > last) out.push({ text: props.text.slice(last, index), hit: false })
    out.push({ text: match[0], hit: true })
    last = index + match[0].length
  }
  if (last < props.text.length) out.push({ text: props.text.slice(last), hit: false })
  return out
})
</script>

<template>
  <template v-for="(part, index) in parts" :key="index">
    <mark v-if="part.hit">{{ part.text }}</mark>
    <template v-else>{{ part.text }}</template>
  </template>
</template>
