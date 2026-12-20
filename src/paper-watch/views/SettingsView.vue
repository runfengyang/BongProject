<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { open as openDirectory, openPath, save as saveFile, syncAiConfig } from '../lib/bridge'
import Icon from '../components/Icon.vue'
import { api } from '../lib/api'
import type { Settings } from '../lib/types'
import { useAppStore } from '../stores/app'
import { hostOf } from '../lib/ui'

const store = useAppStore()
const form = reactive<Settings>({
  repo: 'lafeloder/TianTao',
  branch: 'main',
  source_mode: 'auto',
  clone_path: '',
  github_token: '',
  concurrency: 8,
  timeout_secs: 20,
  max_pages_per_author: 8,
  stale_days: 7,
  auto_sync_on_launch: true,
  daily_check: true,
  notification: true,
  export_dir: '',
  auto_approve: true,
  auto_approve_score: 6,
  ai_base_url: 'https://api.moonshot.cn/v1',
  ai_api_key: '',
  ai_model: 'kimi-k2-0905-preview',
  ai_temperature: 0.2,
  ai_confidence: 0.7,
  ai_auto_approve: false,
  ai_api_type: 'openai',
})

const aiStatus = ref<any>(null)
const aiSyncing = ref(false)
const loading = ref(true)
const saving = ref(false)
const error = ref('')
const advancedOpen = ref(false)

const aiMeta = computed(() => {
  const status = aiStatus.value
  if (!status?.ok) return { name: '', line: '' }
  const parts = [status.provider || status.mode || 'AI', status.model || '', status.baseUrl || hostOf(status.baseUrl || '')].filter(Boolean)
  return { name: status.displayName || status.model || '默认模型', line: parts.join(' · ') }
})

async function refreshAi() {
  aiSyncing.value = true
  try {
    aiStatus.value = await syncAiConfig()
    if (aiStatus.value?.ok) {
      const fresh = await api.getSettings()
      Object.assign(form, fresh)
    }
  } finally {
    aiSyncing.value = false
  }
}

async function loadSettings() {
  loading.value = true
  try {
    const value = await api.getSettings()
    Object.assign(form, value)
  } catch (caught) {
    error.value = String(caught)
  } finally {
    loading.value = false
  }
}

async function save() {
  saving.value = true
  error.value = ''
  try {
    await syncAiConfig()
    const fresh = await api.getSettings()
    form.ai_base_url = fresh.ai_base_url
    form.ai_api_key = fresh.ai_api_key
    form.ai_model = fresh.ai_model
    form.ai_api_type = fresh.ai_api_type
    await api.saveSettings({ ...form })
    await store.loadSettings()
    store.notify('设置已保存', 'success')
  } catch (caught) {
    error.value = String(caught)
    store.notify(error.value, 'error')
  } finally {
    saving.value = false
  }
}

async function importDirectory() {
  const path = await openDirectory({ directory: true, title: '选择含 content/watchlists 的 TianTao 目录' })
  if (!path) return
  try {
    const result = await api.importFromDir(String(path))
    store.notify(result.message, 'success')
    await store.loadDashboard()
  } catch (caught) {
    store.notify(String(caught), 'error')
  }
}

async function exportCsv() {
  const directory = await openDirectory({ directory: true, title: '选择 CSV 导出目录' })
  if (!directory) return
  await store.exportData('csv', String(directory))
}

async function exportXlsx() {
  const path = await saveFile({
    title: '导出 Excel',
    defaultPath: 'top5rr.xlsx',
    filters: [{ name: 'Excel', extensions: ['xlsx'] }],
  })
  if (!path) return
  await store.exportData('xlsx', path)
}

function openDataDir() {
  if (store.dataDir) openPath(store.dataDir).catch(() => {})
}

function toggle(key: 'auto_sync_on_launch' | 'daily_check' | 'notification' | 'auto_approve' | 'ai_auto_approve') {
  form[key] = !form[key]
}

onMounted(async () => {
  await loadSettings()
  await refreshAi()
})
</script>

<template>
  <section class="pw-settings-view">
    <header class="pw-page-head">
      <div class="pw-ph-l">
        <h1>设置</h1>
        <div class="pw-ph-meta">
          <span>本地数据库与上游同步</span><i class="pw-sep-dot" />
          <span class="pw-mono" :title="store.dataDir">{{ store.dataDir ? `…/${store.dataDir.split('/').slice(-2).join('/')}` : '…' }}</span>
        </div>
      </div>
      <div class="pw-ph-actions">
        <button type="button" class="pw-btn primary" :disabled="saving || loading" @click="save">
          {{ saving ? '保存中…' : '保存更改' }}
        </button>
      </div>
    </header>

    <div v-if="error" class="pw-notice error">{{ error }}</div>
    <div v-if="loading" class="pw-loading-line">正在读取设置…</div>

    <div v-else class="pw-settings-grid">
      <section class="pw-card">
        <div class="pw-card-head">
          <div>
            <h2>上游同步</h2>
            <p class="pw-card-sub">Paper Watch watchlists 与论文镜像</p>
          </div>
        </div>
        <div class="pw-form-row">
          <div class="pw-form-label"><b>上游仓库</b><span>GitHub owner/repo，留空则仅本地</span></div>
          <input v-model="form.repo" class="pw-inp pw-mono" style="width: 250px" placeholder="owner/repo" />
        </div>
        <div class="pw-form-row">
          <div class="pw-form-label"><b>分支</b></div>
          <input v-model="form.branch" class="pw-inp pw-mono" style="width: 120px" />
        </div>
        <div v-if="advancedOpen">
          <div class="pw-form-row">
            <div class="pw-form-label"><b>来源模式</b><span>自动会优先使用本地 clone</span></div>
            <select v-model="form.source_mode" class="pw-inp" style="width: 190px">
              <option value="auto">自动（优先本地 clone）</option>
              <option value="clone">本地 clone</option>
              <option value="github">GitHub HTTP</option>
            </select>
          </div>
          <div class="pw-form-row">
            <div class="pw-form-label"><b>clone 路径</b><span>本地 TianTao 仓库目录</span></div>
            <input v-model="form.clone_path" class="pw-inp pw-mono" style="width: 250px" />
          </div>
          <div class="pw-form-row">
            <div class="pw-form-label"><b>GitHub token</b><span>可选，提高 API 限额</span></div>
            <input v-model="form.github_token" class="pw-inp" type="password" autocomplete="off" style="width: 250px" />
          </div>
        </div>
        <div class="pw-form-row">
          <div class="pw-form-label">
            <b>高级选项</b>
            <span>来源模式、clone 路径与 GitHub token</span>
          </div>
          <button type="button" class="pw-text-btn" @click="advancedOpen = !advancedOpen">
            {{ advancedOpen ? '收起' : '展开' }}
          </button>
        </div>
        <div class="pw-form-row">
          <div class="pw-form-label"><b>启动时自动同步</b><span>打开 Paper Watch 时检查上游更新</span></div>
          <button type="button" class="pw-tgl" :class="{ on: form.auto_sync_on_launch }" :aria-pressed="form.auto_sync_on_launch" aria-label="启动时自动同步" @click="toggle('auto_sync_on_launch')" />
        </div>
        <div class="pw-form-row">
          <div class="pw-form-label"><b>每日检查</b><span>每天后台扫描一次关注作者</span></div>
          <button type="button" class="pw-tgl" :class="{ on: form.daily_check }" :aria-pressed="form.daily_check" aria-label="每日检查" @click="toggle('daily_check')" />
        </div>
        <div class="pw-form-row">
          <div class="pw-form-label"><b>系统通知</b><span>有新 R&amp;R 或待审论文时提醒</span></div>
          <button type="button" class="pw-tgl" :class="{ on: form.notification }" :aria-pressed="form.notification" aria-label="系统通知" @click="toggle('notification')" />
        </div>
      </section>

      <section class="pw-card">
        <div class="pw-card-head">
          <div>
            <h2>本地抓取</h2>
            <p class="pw-card-sub">只访问公开 HTTPS 主页</p>
          </div>
        </div>
        <div class="pw-inputs-4">
          <div class="pw-field"><label>并发数</label><input v-model.number="form.concurrency" class="pw-inp" type="number" min="1" max="24" /></div>
          <div class="pw-field"><label>超时（秒）</label><input v-model.number="form.timeout_secs" class="pw-inp" type="number" min="5" max="120" /></div>
          <div class="pw-field"><label>每作者最多页数</label><input v-model.number="form.max_pages_per_author" class="pw-inp" type="number" min="1" max="20" /></div>
          <div class="pw-field"><label>过期天数</label><input v-model.number="form.stale_days" class="pw-inp" type="number" min="0" max="365" /></div>
        </div>
      </section>

      <section class="pw-card">
        <div class="pw-card-head">
          <div>
            <h2>机器审核</h2>
            <p class="pw-card-sub">固定规则先过一遍</p>
          </div>
        </div>
        <div class="pw-form-row">
          <div class="pw-form-label"><b>启用机器自动审核</b><span>同站主页、非 PDF、核心期刊、标题 ≥ 4 词、有论文链接</span></div>
          <button type="button" class="pw-tgl" :class="{ on: form.auto_approve }" :aria-pressed="form.auto_approve" aria-label="启用机器自动审核" @click="toggle('auto_approve')" />
        </div>
        <div class="pw-form-row">
          <div class="pw-form-label"><b>自动通过分数线</b><span>默认 6 · 分数 ≥ 分数线自动入库</span></div>
          <input v-model.number="form.auto_approve_score" class="pw-inp" type="number" min="1" max="12" style="width: 76px; text-align: right" />
        </div>
      </section>

      <section class="pw-card">
        <div class="pw-card-head">
          <div>
            <h2>AI 审核</h2>
            <p class="pw-card-sub">继承「AI 对话」当前默认模型</p>
          </div>
        </div>
        <div class="pw-ai-card">
          <div class="pw-ai-ico"><Icon name="sparkles" /></div>
          <div class="pw-ai-meta">
            <template v-if="aiStatus?.ok">
              <b>{{ aiMeta.name }}</b>
              <span :title="aiMeta.line">{{ aiMeta.line }}</span>
            </template>
            <template v-else>
              <b>{{ aiSyncing ? '正在读取默认模型…' : '未获取到默认模型' }}</b>
              <span>{{ aiStatus?.error || '在 AI 对话中设置默认模型后会自动同步' }}</span>
            </template>
          </div>
          <button type="button" class="pw-btn sm" :disabled="aiSyncing" @click="refreshAi">
            <Icon name="refresh" />重新同步
          </button>
        </div>
        <div class="pw-ai-hint">
          <Icon name="check" />
          <span>无需在这里再配 API Key；AI 对话切换默认模型后会自动跟随。</span>
        </div>
        <div class="pw-form-row">
          <div class="pw-form-label"><b>自动通过</b><span>AI 置信度高于阈值时自动加入 R&amp;R</span></div>
          <button type="button" class="pw-tgl" :class="{ on: form.ai_auto_approve }" :aria-pressed="form.ai_auto_approve" aria-label="AI 审核自动通过" @click="toggle('ai_auto_approve')" />
        </div>
        <div class="pw-form-row">
          <div class="pw-form-label"><b>置信度阈值</b><span>0.70 – 0.95</span></div>
          <input v-model.number="form.ai_confidence" class="pw-inp" type="number" min="0" max="1" step="0.05" style="width: 76px; text-align: right" />
        </div>
      </section>

      <section class="pw-card">
        <div class="pw-card-head">
          <div><h2>数据与导出</h2></div>
        </div>
        <div class="pw-form-row">
          <div class="pw-form-label"><b>默认导出目录</b><span>留空使用默认导出目录</span></div>
          <input v-model="form.export_dir" class="pw-inp pw-mono" style="width: 250px" />
        </div>
        <div class="pw-form-row">
          <div class="pw-form-label">
            <b>本地数据库</b>
            <span class="pw-mono" style="font-size: 12.5px" :title="store.dataDir">{{ store.dataDir || '…' }}</span>
          </div>
          <button type="button" class="pw-btn sm" @click="openDataDir">打开目录</button>
        </div>
        <div class="pw-form-row">
          <div class="pw-form-label"><b>导出 / 导入</b><span>全部 R&amp;R 记录与作者镜像</span></div>
          <div style="display: flex; gap: 6px; flex-wrap: wrap; justify-content: flex-end">
            <button type="button" class="pw-btn sm" @click="importDirectory">从本地目录导入</button>
            <button type="button" class="pw-btn sm" @click="exportCsv">导出 CSV</button>
            <button type="button" class="pw-btn sm" @click="exportXlsx">导出 XLSX</button>
          </div>
        </div>
      </section>
    </div>
  </section>
</template>
