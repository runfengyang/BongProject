import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import pkg from './package.json' with { type: 'json' }

export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: [
      ['@components', 'src/hub/components'],
      ['@stores', 'src/hub/stores'],
      ['@composables', 'src/hub/composables'],
      ['@utils', 'src/hub/utils'],
      ['@views', 'src/hub/views'],
      ['@services', 'src/hub/services'],
      ['@styles', 'src/hub/styles'],
      ['@assets', 'src/hub/assets']
    ].map(([find, dir]) => ({ find: new RegExp(`^${find}/`), replacement: `${fileURLToPath(new URL(`./${dir}`, import.meta.url))}/` }))
  },
  // package.json 的 submissionTracking 开关在构建时静态注入：为 false 时投稿进展模块整块从产物中移除。
  define: {
    'import.meta.env.VITE_BONGPROJECT_SUBMISSION_TRACKING': JSON.stringify(pkg.submissionTracking === true ? '1' : '')
  },
  base: './',
  build: {
    outDir: 'dist/renderer',
    emptyOutDir: true
  }
})
