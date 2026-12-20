<script setup lang="ts">
import Icon from './Icon.vue'

defineProps<{ title: string; text?: string; icon?: string; compact?: boolean }>()
</script>

<template>
  <div class="pw-empty" :class="{ compact }">
    <div class="pw-empty-ico"><Icon :name="icon || 'papers'" /></div>
    <b>{{ title }}</b>
    <p v-if="text">{{ text }}</p>
    <slot />
  </div>
</template>
