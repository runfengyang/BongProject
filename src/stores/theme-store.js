import { computed, ref, watchEffect } from 'vue'

export const THEMES = {
  sketch: { name: '手绘白板', tone: '暖纸 / 撞色', color: '#0092dd', paper: '#f2efe7', ink: '#2b2a26', accent: '#0092dd' },
  times: { name: 'Bong Times', tone: '报纸 / 衬线', color: '#326891', paper: '#fdfcf8', ink: '#1a1a1a', accent: '#326891' },
  paper: { name: 'Claude Paper', tone: '暖纸 / 陶土', color: '#c96442', paper: '#faf9f5', ink: '#141413', accent: '#c96442' },
  focus: { name: 'Blue Focus', tone: '蓝图 / 普鲁士蓝', color: '#2456d6', paper: '#e9eff7', ink: '#0c1b33', accent: '#2456d6' },
  mono: { name: 'Mono', tone: '纯黑白灰', color: '#1a1a1a', paper: '#f5f5f5', ink: '#111111', accent: '#1a1a1a' }
}

const saved = localStorage.getItem('bongproject-theme')
const theme = ref(Object.hasOwn(THEMES, saved) ? saved : 'sketch')
const accent = computed(() => THEMES[theme.value]?.color || '#0092dd')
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
