import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import pkg from './package.json' with { type: 'json' }

export default defineConfig({
  plugins: [vue()],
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
