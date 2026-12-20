<script setup lang="ts">
import { computed } from 'vue'
import { GLYPHS } from '../lib/icons'

const props = defineProps<{ name: string }>()
const glyph = computed(() => GLYPHS[props.name] || GLYPHS.book)
</script>

<template>
  <svg class="icon" viewBox="0 0 24 24" aria-hidden="true" v-html="glyph" />
</template>
