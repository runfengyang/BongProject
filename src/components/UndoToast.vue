<script setup>
import { useUndoStore } from '../stores/undo-store'

const undoStore = useUndoStore()
</script>

<template>
  <Transition name="bp-undo">
    <div v-if="undoStore.visible" class="bp-undo" role="status" aria-live="polite">
      <svg class="bp-undo-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5"/></svg>
      <span class="bp-undo-message" :title="undoStore.message">{{ undoStore.message }}</span>
      <button type="button" class="bp-undo-action" :disabled="undoStore.busy" @click="undoStore.undo()">撤回</button>
      <button type="button" class="bp-undo-close" aria-label="关闭" title="关闭" @click="undoStore.dismiss()">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>
      </button>
    </div>
  </Transition>
</template>

<style scoped>
.bp-undo { position: fixed; top: calc(var(--bm-navbar-height) + 14px); left: 50%; z-index: 1200; display: flex; align-items: center; gap: 8px; max-width: min(560px, calc(100vw - 48px)); padding: 8px 10px 8px 14px; border: 1px solid var(--bm-border-default); border-radius: 999px; background: var(--bm-bg-card); box-shadow: var(--bm-shadow-md); transform: translateX(-50%); }
.bp-undo-icon { width: 13px; height: 13px; flex: none; color: var(--bm-text-muted); }
.bp-undo-message { flex: 1; min-width: 0; overflow: hidden; color: var(--bm-text-primary); font-size: 12px; white-space: nowrap; text-overflow: ellipsis; }
.bp-undo-action { flex: none; padding: 4px 12px; border: 0; border-radius: 999px; background: color-mix(in srgb, var(--bm-accent-blue) 14%, transparent); color: var(--bm-accent-blue); font-size: 12px; font-weight: 650; }
.bp-undo-action:hover:not(:disabled) { background: color-mix(in srgb, var(--bm-accent-blue) 24%, transparent); }
.bp-undo-action:disabled { opacity: .55; }
.bp-undo-close { display: grid; place-items: center; width: 24px; height: 24px; flex: none; padding: 0; border: 0; border-radius: 50%; background: transparent; color: var(--bm-text-muted); }
.bp-undo-close svg { width: 10px; height: 10px; }
.bp-undo-close:hover { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.bp-undo-enter-active, .bp-undo-leave-active { transition: opacity 180ms ease, transform 180ms cubic-bezier(.22, 1, .36, 1); }
.bp-undo-enter-from, .bp-undo-leave-to { opacity: 0; transform: translateX(-50%) translateY(-10px); }
</style>
