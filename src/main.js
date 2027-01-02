import { createApp } from 'vue'
import { createPinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import { keyToLabel, toVueI18nSyntax, translationsEn } from 'pptx-vue-viewer/i18n'
import { translationsZhCN } from 'pptx-vue-viewer/i18n/zh-CN'
import 'pptx-vue-viewer/styles'
import App from './App.vue'
import router from './router'
import './styles/bongmaster.css'
import './styles/workspace.css'
import './styles/kimi-motion.css'
import './styles/context-menu.css'
import './styles/paper-watch.css'
import '@fortawesome/fontawesome-free/css/all.min.css'
import './hub/styles/scope-tokens.css'
import './styles/hub-button-spacing.css'
import './styles/project-button-spacing.css'
import { startNativeViewModalGuard } from './utils/native-webview.mjs'

const i18n = createI18n({
  legacy: false,
  locale: 'zh-CN',
  fallbackLocale: 'en',
  messages: { en: translationsEn, 'zh-CN': toVueI18nSyntax(translationsZhCN) },
  missing: (_locale, key) => keyToLabel(key)
})

startNativeViewModalGuard()
createApp(App).use(createPinia()).use(router).use(i18n).mount('#app')
