<script setup lang="ts">
import { onBeforeUnmount, watch } from 'vue'
import Icon from './Icon.vue'

const props = defineProps<{ open: boolean; eyebrow?: string }>()
const emit = defineEmits<{ (event: 'close'): void }>()

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && props.open) emit('close')
}

watch(
  () => props.open,
  open => {
    if (open) window.addEventListener('keydown', onKeydown)
    else window.removeEventListener('keydown', onKeydown)
  },
  { immediate: true },
)

onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="pw-app pw-modal-host">
      <div class="pw-drawer-layer" @click.self="emit('close')">
        <aside class="pw-drawer-panel" role="dialog" aria-modal="true">
          <div class="pw-drawer-head" :class="{ 'is-plain': !eyebrow }">
            <span v-if="eyebrow" class="pw-eyebrow">{{ eyebrow }}</span>
            <button type="button" class="pw-modal-x" aria-label="关闭" @click="emit('close')">
              <Icon name="x" />
            </button>
          </div>
          <div class="pw-drawer-body">
            <slot />
          </div>
        </aside>
      </div>
    </div>
  </Teleport>
</template>
