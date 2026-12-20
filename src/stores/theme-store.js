import { computed, ref, watchEffect } from 'vue'

export const THEMES = {
  sketch: { name: '手绘白板', tone: '明亮 / 手绘', color: '#7da7d9', paper: '#f7f6f3', ink: '#37352f', accent: '#2eaadc' },
  times: { name: 'Bong Times', tone: '报纸 / 衬线', color: '#326891', paper: '#fdfcf8', ink: '#1a1a1a', accent: '#326891' },
  paper: { name: 'Claude Paper', tone: '暖纸 / 陶土', color: '#c96442', paper: '#faf9f5', ink: '#141413', accent: '#c96442' },
  focus: { name: 'Blue Focus', tone: '清爽 / 专注', color: '#5f93c7', paper: '#f3f7fb', ink: '#102033', accent: '#2f7dbd' }
}

const saved = localStorage.getItem('bongproject-theme')
const theme = ref(Object.hasOwn(THEMES, saved) ? saved : 'sketch')
const accent = computed(() => THEMES[theme.value]?.color || '#2eaadc')
const menuOpen = ref(false)

watchEffect(() => {
  document.documentElement.dataset.theme = theme.value
  localStorage.setItem('bongproject-theme', theme.value)
})

export function useThemeStore() {
  return {
    themes: THEMES,
    theme,
    accent,
    menuOpen,
    selectTheme(id) {
      if (Object.hasOwn(THEMES, id)) theme.value = id
    }
  }
}
