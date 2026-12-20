<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useThemeStore } from '../stores/theme-store'

const { themes, theme, accent, selectTheme, menuOpen } = useThemeStore()
const open = menuOpen
const root = ref(null)

const toggle = () => {
  open.value = !open.value
}
const choose = id => {
  selectTheme(id)
  open.value = false
}
const onDocClick = event => {
  if (open.value && root.value && !root.value.contains(event.target)) open.value = false
}
onMounted(() => document.addEventListener('click', onDocClick))
onBeforeUnmount(() => {
  document.removeEventListener('click', onDocClick)
  open.value = false
})
</script>

<template>
  <div ref="root" class="bp-theme-dock" :class="{ 'is-open': open }" @keydown.esc.stop="open = false">
    <transition name="bp-theme-pop">
      <div v-if="open" class="bp-theme-menu" role="menu" aria-label="选择主题" @click.stop>
        <div class="bp-theme-head">
          <span class="bp-theme-eyebrow">外观</span>
          <span class="bp-theme-current">{{ themes[theme]?.name }}</span>
        </div>
        <div class="bp-theme-grid">
          <button v-for="(item, id, index) in themes" :key="id" type="button" role="menuitemradio" :aria-checked="theme === id" class="bp-theme-option" :class="{ active: theme === id }" :style="{ '--sw-paper': item.paper, '--sw-ink': item.ink, '--sw-accent': item.accent, '--i': index }" @click="choose(id)">
            <span class="bp-theme-preview" aria-hidden="true">
              <span class="bp-theme-line"></span>
              <span class="bp-theme-line is-short"></span>
              <span class="bp-theme-glint"></span>
            </span>
            <span class="bp-theme-meta">
              <span class="bp-theme-name">{{ item.name }}</span>
              <span class="bp-theme-tone">{{ item.tone }}</span>
            </span>
            <span class="bp-theme-check" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.2 4.2L19 6.5"/></svg>
            </span>
          </button>
        </div>
      </div>
    </transition>
    <button type="button" class="bp-theme-toggle" :class="{ 'is-open': open }" :style="{ '--dock-accent': accent }" title="切换主题" aria-label="切换主题" aria-haspopup="menu" :aria-expanded="open" @click.stop="toggle">
      <svg class="bp-theme-glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <g class="bp-theme-card is-back"><rect x="7" y="6.4" width="10" height="12.6" rx="1.8" fill="var(--bm-bg-card)"/></g>
        <g class="bp-theme-card is-mid"><rect x="7" y="6.4" width="10" height="12.6" rx="1.8" fill="var(--bm-bg-card)"/></g>
        <g class="bp-theme-card is-front">
          <rect x="7" y="6.4" width="10" height="12.6" rx="1.8" fill="var(--bm-bg-card)"/>
          <rect x="7" y="6.4" width="10" height="3.4" rx="1.8" fill="var(--dock-accent, currentColor)" stroke="none"/>
        </g>
      </svg>
    </button>
  </div>
</template>
