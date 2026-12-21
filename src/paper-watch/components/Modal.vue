<script setup lang="ts">
import { onBeforeUnmount, watch } from 'vue'
import Icon from './Icon.vue'

const props = defineProps<{ open: boolean; title: string; wide?: boolean }>()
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
    <Transition name="pw-modal-tx">
      <div v-if="open" class="pw-app pw-modal-host">
        <div class="pw-modal-layer" @click.self="emit('close')">
          <section class="pw-modal-card" :class="{ wide }" role="dialog" aria-modal="true" :aria-label="title">
            <header class="pw-modal-head">
              <h3>{{ title }}</h3>
              <button type="button" class="pw-modal-x" aria-label="关闭" @click="emit('close')">
                <Icon name="x" />
              </button>
            </header>
            <div class="pw-modal-body">
              <slot />
            </div>
            <footer v-if="$slots.footer" class="pw-modal-foot">
              <slot name="footer" />
            </footer>
          </section>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>
