<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

const props = defineProps({
  pid: { type: String, required: true },
  projectId: { type: Number, default: 0 },
  projectName: { type: String, default: '' }
})
const emit = defineEmits(['close', 'changed', 'imported'])

const api = window.electronAPI.latex
const DEFAULT_ORIGIN = 'https://www.overleaf.com'
const OVERLEAF_ERRORS = {
  'Another paper is already synced with this Overleaf project.': '这个 Overleaf 项目已经和另一个项目同步了。',
  'This paper is already synced with Overleaf.': '这个文件夹已经和 Overleaf 同步了。',
  'Sign in to Overleaf first.': '请先登录 Overleaf。',
  'Sign in to Overleaf to keep this paper in sync.': '请先登录 Overleaf。',
  'Sign in to this Overleaf server first.': '请先登录 Overleaf。',
  'This paper is not synced with Overleaf.': '这个文件夹还没有和 Overleaf 同步。'
}
const origin = ref(DEFAULT_ORIGIN)
const state = ref({ accounts: [], syncs: [] })
const loading = ref(true)
const busy = ref('')
const error = ref('')
const notice = ref('')
const projects = ref(null)
const filter = ref('')
const signInOrigin = ref('')
const browsers = ref([])
const cookies = ref('')
const account = ref({ signedIn: false, email: '' })
let autoListed = false
const reviewBusy = ref(false)
const reviewMessage = ref('')
const trackedChanges = ref([])
const linkInput = ref('')
const pendingUrl = ref('')
const loginWindowOpen = ref(false)
let loginPoll = null
let offChanged = null

const sync = computed(() => (state.value.syncs || []).find(item => item.projectId === props.pid) || null)
const filteredProjects = computed(() => {
  const list = Array.isArray(projects.value) ? projects.value : []
  const needle = filter.value.trim().toLowerCase()
  return needle ? list.filter(item => String(item.name || '').toLowerCase().includes(needle)) : list
})
const syncLabel = computed(() => ({
  connecting: '正在连接 Overleaf…',
  syncing: '正在同步…',
  synced: '已同步',
  offline: '离线，正在重试',
  paused: '已暂停',
  'signed-out': 'Overleaf 登录已失效',
  'no-access': '没有访问权限'
}[sync.value?.state] || sync.value?.state || ''))

function clean(message) {
  return String(message || '').replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
}

async function call(fn) {
  try { return await fn() } catch (failure) { return { ok: false, error: clean(failure?.message || failure) } }
}

async function loadAccount() {
  const result = await call(() => api.overleafSettings?.())
  if (result?.ok) account.value = { signedIn: Boolean(result.value?.signedIn), email: String(result.value?.email || '') }
}

async function loadState() {
  loading.value = true
  error.value = ''
  const [result] = await Promise.all([call(() => api.overleafState()), loadAccount()])
  loading.value = false
  if (!result?.ok) { error.value = result?.error || 'Overleaf 状态读取失败'; return }
  state.value = result.value || { accounts: [], syncs: [] }
  const linked = (state.value.accounts || []).find(item => item?.email)
  if (linked) account.value = { signedIn: true, email: String(linked.email) }
  // 已登录且这个项目还没有关联 Overleaf 时，直接列出账号里的 Overleaf 项目。
  if (!autoListed && !sync.value && !projects.value && account.value.signedIn) {
    autoListed = true
    await loadProjects()
  }
}

// 登录成功后（应用内登录窗或本机浏览器会话）：刷新状态，并按待绑定的链接继续。
async function afterSignIn() {
  signInOrigin.value = ''
  autoListed = false
  await loadState()
  const url = pendingUrl.value.trim()
  if (url) {
    pendingUrl.value = ''
    linkInput.value = url
    await bind(url)
    return
  }
  if (!sync.value && !projects.value) await loadProjects()
}

async function loadProjects() {
  busy.value = 'projects'
  error.value = ''
  const result = await call(() => api.overleafProjects(origin.value))
  busy.value = ''
  if (result?.ok) { projects.value = result.value?.projects || []; return }
  if (result?.signIn) { await startSignIn(result.signIn); return }
  error.value = result?.error || 'Overleaf 项目读取失败'
}

async function startSignIn(target, auto = true) {
  signInOrigin.value = target || origin.value
  error.value = ''
  busy.value = 'browsers'
  const result = await call(() => api.overleafBrowsers(signInOrigin.value))
  if (result?.ok) browsers.value = result.value?.sessions || []
  else browsers.value = []
  // 本应用的浏览器（工作台内嵌浏览器 / 应用内登录窗）里登录过 Overleaf 时直接读取，不用手动找 Cookie。
  const stored = auto ? await call(() => api.overleafCookies?.()) : { ok: false }
  const jar = stored?.ok ? stored.value?.cookies : ''
  busy.value = ''
  if (!result?.ok && !jar) error.value = result?.error || '读取本机浏览器登录状态失败，可以改用粘贴 Cookie'
  if (jar) {
    busy.value = 'cookies'
    const signed = await call(() => api.overleafSignIn({ origin: signInOrigin.value, cookies: jar }))
    busy.value = ''
    if (signed?.ok) { await afterSignIn(); return }
  }
}

function stopLoginWindow() {
  if (loginPoll) { clearInterval(loginPoll); loginPoll = null }
  if (loginWindowOpen.value) {
    loginWindowOpen.value = false
    api?.overleafLoginStop?.().catch?.(() => {})
  }
}

// 应用内登录窗口由主进程管理：登录成功后主进程自动读 Cookie 并登录，这里轮询账号状态。
async function openInAppLogin() {
  error.value = ''
  const started = await call(() => api.overleafLoginStart?.())
  if (!started?.ok) { error.value = started?.error || '无法打开 Overleaf 登录窗口'; return }
  loginWindowOpen.value = true
  if (loginPoll) clearInterval(loginPoll)
  loginPoll = setInterval(async () => {
    // The account state (Papilot's own state) is authoritative: the window closes right after the
    // sign-in succeeds, so a cached settings answer alone can still say "not signed in".
    const [state, settings] = await Promise.all([
      call(() => api.overleafState?.()),
      call(() => api.overleafSettings?.())
    ])
    const accounts = state?.ok ? state.value?.accounts || [] : []
    const info = settings?.ok ? settings.value : null
    if (accounts.length) {
      if (loginPoll) { clearInterval(loginPoll); loginPoll = null }
      loginWindowOpen.value = false
      cookies.value = ''
      await afterSignIn()
      return
    }
    if (info && !info.loginOpen && info.busy === '') {
      if (loginPoll) { clearInterval(loginPoll); loginPoll = null }
      loginWindowOpen.value = false
      if (info.error) error.value = info.error
    }
  }, 1200)
}

// 绑定 Overleaf：在项目第一个来源根目录下新建文件夹，把 Overleaf 项目下载进去并建立同步
// （独立文件夹，不和本地目录比较/合并）。
async function bind(url) {
  const value = String(url || linkInput.value || '').trim()
  if (!value) { error.value = '请输入 Overleaf 项目链接'; return }
  if (!/^https?:\/\//i.test(value) && !/overleaf\.com\/project\//i.test(value)) { error.value = '请粘贴 Overleaf 项目链接，例如 https://www.overleaf.com/project/...'; return }
  pendingUrl.value = value
  busy.value = 'bind'
  error.value = ''
  notice.value = ''
  const result = await call(() => api.overleafImport(props.projectId, value))
  busy.value = ''
  if (!result?.ok) {
    const message = String(result?.error || '')
    if (result?.signIn || /sign in|signed out|登录/i.test(message)) { await startSignIn(result?.signIn || ''); return }
    error.value = OVERLEAF_ERRORS[message] || message || '绑定 Overleaf 失败'; return
  }
  pendingUrl.value = ''
  linkInput.value = ''
  emit('imported', result.value || {})
}

async function syncAction(route, key = '') {
  busy.value = key || route
  error.value = ''
  const run = route === 'retry' ? () => api.overleafRetry(props.pid)
    : route === 'unlink' ? () => api.overleafUnlink(props.pid)
      : route === 'use-mine' ? () => api.overleafConflict(props.pid, key, 'use-mine')
        : () => api.overleafConflict(props.pid, key, 'dismiss')
  const result = await call(run)
  busy.value = ''
  if (!result?.ok) { error.value = result?.error || '操作失败'; return }
  state.value = result.value || state.value
  emit('changed')
}

function cancelSignIn() { stopLoginWindow(); signInOrigin.value = '' }

function openExternal(url) { window.electronAPI?.openExternalUrl?.(url).catch(() => {}) }

async function loadTrackedChanges(fresh = false) {
  if (!props.pid || !api.overleafTrackedChanges) return
  const result = await call(() => api.overleafTrackedChanges(props.pid, fresh))
  if (result?.ok && result.changes) trackedChanges.value = result.changes
}

async function syncReviewComments(type = 'sync') {
  if (reviewBusy.value) return
  reviewBusy.value = true
  reviewMessage.value = ''
  const result = await call(() => api.overleafReviewAction?.(props.projectId, { type, papilotId: props.pid }))
  reviewBusy.value = false
  if (!result?.ok && !result?.message) { reviewMessage.value = result?.error || '评论同步失败'; return }
  reviewMessage.value = result.message || result.error || '已同步'
  await loadTrackedChanges(true)
}

function formatTime(value) {
  if (!value) return ''
  const date = new Date(value)
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}:${String(date.getSeconds()).padStart(2, '0')}`
}

onMounted(() => {
  void loadState()
  void loadTrackedChanges(false)
  offChanged = api?.onOverleafChanged?.(() => {
    if (loading.value || signInOrigin.value) return
    void loadState()
    void loadTrackedChanges(false)
  }) || null
})
onBeforeUnmount(() => {
  stopLoginWindow()
  offChanged?.()
  offChanged = null
})
</script>

<template>
  <section class="bp-ol-panel" role="region" aria-label="Overleaf">
      <header class="bp-ol-head">
        <div class="bp-ol-head-main">
          <button type="button" class="bp-ol-back" aria-label="返回 LaTeX 编辑器" @click="emit('close')">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m14.5 6-6 6 6 6"/></svg>
            <span>返回 LaTeX 编辑器</span>
          </button>
          <div>
            <h2>Overleaf</h2>
            <p class="bp-ol-sub">{{ projectName }}</p>
          </div>
        </div>
        <div class="bp-ol-head-side">
          <span class="bp-ol-account" :title="account.signedIn ? 'Overleaf 账号（可在 TeXCraft 设置 → Overleaf 管理）' : '未登录 Overleaf'">
            <span class="bp-ol-account-dot" :class="{ on: account.signedIn }" aria-hidden="true"></span>
            {{ account.signedIn ? account.email : '未登录' }}
          </span>
          <button type="button" class="bp-ol-btn" :disabled="loading" @click="autoListed = false; loadState()">刷新</button>
        </div>
      </header>

      <div class="bp-ol-body">
        <p v-if="error" class="bp-ol-alert is-error" role="alert">{{ error }}</p>
        <p v-if="notice" class="bp-ol-alert" role="status">{{ notice }}</p>

        <div v-if="!loading && !signInOrigin && !sync" class="bp-ol-paste">
          <label class="bp-ol-label" for="bp-ol-paste-url">粘贴 Overleaf 项目链接</label>
          <div class="bp-ol-row">
            <input id="bp-ol-paste-url" v-model="linkInput" class="bp-ol-input" placeholder="https://www.overleaf.com/project/..." :disabled="busy === 'bind'" @keydown.enter.prevent="bind()">
            <button type="button" class="bp-ol-btn is-primary" :disabled="Boolean(busy) || !linkInput.trim()" @click="bind()">{{ busy === 'bind' ? '绑定中…' : '绑定 Overleaf' }}</button>
          </div>
          <p class="bp-ol-lead bp-ol-hint">绑定后会在项目第一个来源的根目录下新建一个文件夹，把 Overleaf 项目下载进去并保持同步（不会和本地目录合并）；未登录时会先登录，登录后自动继续。</p>
          <div v-if="busy === 'bind'" class="bp-ol-quiet"><span class="bp-ol-spinner" aria-hidden="true"></span>正在下载 Overleaf 项目并建立同步…首次需要编译一次，请稍候</div>
          <div class="bp-ol-actions">
            <button v-if="!account.signedIn" type="button" class="bp-ol-btn" :disabled="Boolean(busy)" @click="startSignIn(origin)">登录 Overleaf</button>
            <span v-else class="bp-ol-hint">已登录：{{ account.email }}</span>
          </div>
        </div>

        <div v-if="loading" class="bp-ol-quiet"><span class="bp-ol-spinner" aria-hidden="true"></span>正在读取 Overleaf 状态…</div>


        <template v-if="!loading && signInOrigin">
          <h3 class="bp-ol-title">登录 Overleaf</h3>
          <p class="bp-ol-lead">登录后会自动读取登录状态，不需要自己找 Cookie。</p>
          <p v-if="pendingUrl" class="bp-ol-alert">登录后会自动继续绑定：{{ pendingUrl }}</p>
          <div v-if="busy && !busy.startsWith('browser:') && busy !== 'cookies'" class="bp-ol-quiet"><span class="bp-ol-spinner" aria-hidden="true"></span>正在读取登录状态…</div>
          <div class="bp-ol-actions">
            <button type="button" class="bp-ol-btn is-primary" :disabled="Boolean(busy)" @click="openInAppLogin">{{ loginWindowOpen ? '等待在登录窗口中完成登录…' : '在应用内登录 Overleaf' }}</button>
            <button v-if="loginWindowOpen" type="button" class="bp-ol-btn" @click="stopLoginWindow">停止等待</button>
          </div>
          <p v-if="loginWindowOpen" class="bp-ol-quiet">登录窗口已打开；登录完成后会自动读取登录状态并关闭窗口。</p>
          <div v-if="browsers.length" class="bp-ol-browsers">
            <button v-for="session in browsers" :key="session.id" type="button" class="bp-ol-btn is-wide" :disabled="Boolean(busy)" @click="signInWithBrowser(session)">
              {{ busy === `browser:${session.id}` ? '登录中…' : `使用 ${session.browser}${session.profile ? ` · ${session.profile}` : ''} 的登录会话` }}
            </button>
          </div>
          <p v-else class="bp-ol-hint">本机浏览器里没有找到可直接复用的登录会话。</p>
          <label class="bp-ol-label" for="bp-ol-cookies">或手动粘贴 Cookie</label>
          <textarea id="bp-ol-cookies" v-model="cookies" class="bp-ol-input bp-ol-textarea" rows="3" placeholder="overleaf_session2=..."></textarea>
          <p class="bp-ol-hint">在哪里找：在浏览器登录 Overleaf 后按 F12 → Application（应用）→ Cookies → https://www.overleaf.com → 复制 <code>overleaf_session2</code> 的 Value（或整行 <code>overleaf_session2=...</code>）。</p>
          <div class="bp-ol-actions">
            <button type="button" class="bp-ol-btn is-primary" :disabled="Boolean(busy)" @click="signInWithCookies">{{ busy === 'cookies' ? '登录中…' : '用 Cookie 登录' }}</button>
            <button type="button" class="bp-ol-btn" @click="cancelSignIn">取消</button>
          </div>
        </template>

        <template v-else-if="!loading && sync">
          <div class="bp-ol-sync-head">
            <span class="bp-ol-dot" :class="`is-${sync.state}`" aria-hidden="true"></span>
            <strong>{{ sync.name || sync.overleafId }}</strong>
            <span class="bp-ol-state">{{ syncLabel }}</span>
          </div>
          <p class="bp-ol-lead">
            <a :href="sync.url" target="_blank" rel="noreferrer" @click.prevent="openExternal(sync.url)">{{ sync.url }}</a>
            <template v-if="sync.syncedAt"> · 上次同步 {{ formatTime(sync.syncedAt) }}</template>
            <template v-if="sync.pending"> · {{ sync.pending }} 个文件待同步</template>
          </p>
          <p v-if="sync.message" class="bp-ol-alert">{{ sync.message }}</p>
          <div v-if="sync.collaborators?.length" class="bp-ol-collab">
            <span>协作者：</span>
            <span v-for="person in sync.collaborators" :key="person.id" class="bp-ol-chip">{{ person.name || '未知' }}{{ person.you ? '（你）' : '' }}</span>
          </div>
          <div v-if="sync.conflicts?.length" class="bp-ol-conflicts">
            <h3 class="bp-ol-title">需要处理的冲突（{{ sync.conflicts.length }}）</h3>
            <ul class="bp-ol-list">
              <li v-for="conflict in sync.conflicts" :key="conflict.id" class="bp-ol-conflict">
                <div class="bp-ol-conflict-info">
                  <strong>{{ conflict.path }}</strong>
                  <span>{{ conflict.kind === 'text' ? '两边都修改了同一处' : '本地版本被另存' }}</span>
                </div>
                <div class="bp-ol-actions">
                  <button type="button" class="bp-ol-btn" :disabled="Boolean(busy)" @click="syncAction('dismiss', conflict.id)">保留 Overleaf 的</button>
                  <button type="button" class="bp-ol-btn is-primary" :disabled="Boolean(busy)" @click="syncAction('use-mine', conflict.id)">保留我的</button>
                </div>
              </li>
            </ul>
          </div>
          <div class="bp-ol-review-card">
            <h3 class="bp-ol-title">评论与修改建议（Overleaf 审阅）</h3>
            <p class="bp-ol-lead bp-ol-hint">
              已自动双向同步：本地新评论/建议会自动推到 Overleaf（建议以 tracked change 显示），Overleaf 上的新评论与回复也会自动拉回。
              在编辑器左侧侧栏顶部的「审阅」气泡图标下方列表查看、回复或接受/拒绝建议。
            </p>
            <p class="bp-ol-lead">Overleaf 当前待处理修订（tracked changes）：<strong>{{ trackedChanges.length }}</strong> 条</p>
            <div class="bp-ol-actions">
              <button type="button" class="bp-ol-btn is-primary" :disabled="reviewBusy" @click="syncReviewComments('sync')">{{ reviewBusy ? '同步中…' : '立即同步评论与建议' }}</button>
              <button type="button" class="bp-ol-btn" :disabled="reviewBusy" @click="syncReviewComments('pull')">只拉取 Overleaf 评论</button>
              <button type="button" class="bp-ol-btn" :disabled="reviewBusy" @click="syncReviewComments('push')">只推送到 Overleaf</button>
            </div>
            <p v-if="reviewMessage" class="bp-ol-lead bp-ol-hint" role="status">{{ reviewMessage }}</p>
          </div>
          <div class="bp-ol-actions is-bottom">
            <button v-if="sync.state === 'offline' || sync.state === 'no-access' || sync.state === 'signed-out'" type="button" class="bp-ol-btn" :disabled="Boolean(busy)" @click="syncAction('retry')">{{ busy === 'retry' ? '处理中…' : '重试' }}</button>
            <button type="button" class="bp-ol-btn is-danger" :disabled="Boolean(busy)" @click="syncAction('unlink')">{{ busy === 'unlink' ? '处理中…' : '停止同步' }}</button>
          </div>
        </template>

        <template v-else-if="!loading">
          <template v-if="projects === null">
            <div class="bp-ol-actions">
              <button type="button" class="bp-ol-btn is-wide" :disabled="Boolean(busy)" @click="loadProjects">{{ busy === 'projects' ? '正在读取 Overleaf 项目列表…' : '或：从 Overleaf 项目列表选择' }}</button>
            </div>
          </template>
          <template v-else>
            <h3 class="bp-ol-title">选择要绑定的 Overleaf 项目</h3>
            <p class="bp-ol-lead">选中后会在项目第一个来源的根目录下新建一个文件夹，把该项目下载进去并保持同步。</p>
            <div class="bp-ol-projects-head">
              <input v-model="filter" type="search" class="bp-ol-input" aria-label="搜索 Overleaf 项目" placeholder="搜索项目…">
              <button type="button" class="bp-ol-btn" :disabled="Boolean(busy)" @click="loadProjects">刷新</button>
            </div>
            <ul v-if="filteredProjects.length" class="bp-ol-list bp-ol-projects">
              <li v-for="project in filteredProjects" :key="project.id">
                <button type="button" class="bp-ol-project" :disabled="Boolean(busy)" @click="bind(`${origin}/project/${project.id}`)">
                  <span class="bp-ol-project-name">{{ project.name }}</span>
                  <span class="bp-ol-project-meta">{{ project.owner }}{{ project.access ? ` · ${project.access}` : '' }}</span>
                </button>
              </li>
            </ul>
            <p v-else class="bp-ol-quiet">没有匹配的项目。</p>
            <div class="bp-ol-actions is-bottom">
              <button type="button" class="bp-ol-btn" @click="startSignIn(origin, false)">使用其他账号登录</button>
            </div>
          </template>
        </template>
      </div>
  </section>
</template>

<style scoped>
.bp-ol-panel { display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 0; background: #fff; color: #1b1e23; }
.bp-ol-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex: none; padding: 12px 24px; border-bottom: 1px solid #eef0f3; }
.bp-ol-head-main { display: flex; align-items: center; gap: 16px; min-width: 0; }
.bp-ol-head-side { display: flex; align-items: center; gap: 12px; }
.bp-ol-account { display: inline-flex; align-items: center; gap: 8px; color: #5b626c; font-size: 12px; white-space: nowrap; }
.bp-ol-account-dot { width: 7px; height: 7px; border-radius: 999px; background: #b4bac3; }
.bp-ol-account-dot.on { background: #1e9e5a; }
.bp-ol-back { display: inline-flex; align-items: center; gap: 4px; height: 30px; padding: 0 12px 0 4px; border: 1px solid #cfd4db; border-radius: 6px; background: #fff; color: #1b1e23; font: inherit; font-size: 12.5px; cursor: pointer; }
.bp-ol-back:hover { background: #f4f5f7; }
.bp-ol-back svg { width: 16px; height: 16px; }
.bp-ol-head h2 { margin: 0; font-size: 15px; font-weight: 600; }
.bp-ol-sub { margin: 4px 0 0; color: #5b626c; font-size: 12px; }
.bp-ol-body { flex: 1; min-height: 0; overflow: auto; padding: 20px 24px 28px; width: min(760px, 100%); box-sizing: border-box; margin: 0 auto; }
.bp-ol-title { margin: 0 0 8px; font-size: 13px; font-weight: 600; }
.bp-ol-lead { margin: 0 0 12px; color: #5b626c; font-size: 12.5px; line-height: 1.55; }
.bp-ol-lead a { color: #2557d6; }
.bp-ol-label { display: block; margin: 12px 0 4px; color: #5b626c; font-size: 12px; }
.bp-ol-input { width: 100%; box-sizing: border-box; height: 32px; padding: 0 12px; border: 1px solid #cfd4db; border-radius: 6px; background: #fff; color: #1b1e23; font: inherit; font-size: 12.5px; }
.bp-ol-input:focus { outline: none; border-color: #2557d6; box-shadow: 0 0 0 3px rgba(37, 87, 214, .12); }
.bp-ol-textarea { height: auto; padding: 8px 12px; resize: vertical; font-family: var(--bm-font-mono, ui-monospace, monospace); }
.bp-ol-row { display: flex; gap: 8px; }
.bp-ol-row .bp-ol-input { flex: 1; }
.bp-ol-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
.bp-ol-actions.is-bottom { justify-content: flex-end; margin-top: 16px; padding-top: 12px; border-top: 1px solid #eef0f3; }
.bp-ol-btn { height: 30px; padding: 0 12px; border: 1px solid #cfd4db; border-radius: 6px; background: #fff; color: #1b1e23; font: inherit; font-size: 12.5px; cursor: pointer; }
.bp-ol-btn:hover:not(:disabled) { background: #f4f5f7; }
.bp-ol-btn:disabled { opacity: .55; cursor: default; }
.bp-ol-btn.is-primary { border-color: #2557d6; background: #2557d6; color: #fff; }
.bp-ol-btn.is-primary:hover:not(:disabled) { background: #1e49b8; }
.bp-ol-btn.is-danger { border-color: #e3b7b2; color: #b0261a; }
.bp-ol-btn.is-wide { width: 100%; height: 34px; text-align: left; margin-bottom: 8px; }
.bp-ol-alert { margin: 0 0 12px; padding: 8px 12px; border: 1px solid #dbe6d9; border-radius: 6px; background: #f2f8f1; color: #17683b; font-size: 12.5px; }
.bp-ol-alert.is-error { border-color: #efc9c4; background: #fdf2f0; color: #b0261a; }
.bp-ol-quiet { display: flex; align-items: center; gap: 8px; margin: 8px 0; color: #5b626c; font-size: 12.5px; }
.bp-ol-spinner { width: 14px; height: 14px; border: 2px solid rgba(37, 87, 214, .22); border-top-color: #2557d6; border-radius: 50%; animation: bp-ol-spin .8s linear infinite; }
@keyframes bp-ol-spin { to { transform: rotate(360deg); } }
.bp-ol-projects-head { display: flex; gap: 8px; margin-bottom: 8px; }
.bp-ol-projects-head .bp-ol-input { flex: 1; }
.bp-ol-list { margin: 0; padding: 0; list-style: none; }
.bp-ol-projects { max-height: 230px; overflow: auto; border: 1px solid #e1e4e8; border-radius: 8px; }
.bp-ol-projects li + li { border-top: 1px solid #eef0f3; }
.bp-ol-project { display: flex; flex-direction: column; gap: 4px; width: 100%; padding: 8px 12px; border: 0; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.bp-ol-project:hover:not(:disabled) { background: #f4f7ff; }
.bp-ol-project-name { font-size: 12.5px; font-weight: 500; }
.bp-ol-project-meta { color: #5b626c; font-size: 11.5px; }
.bp-ol-paste { margin: 0 0 16px; padding: 12px 12px; border: 1px solid #e1e4e8; border-radius: 8px; background: #fafbfc; }
.bp-ol-paste .bp-ol-label { margin-top: 0; }
.bp-ol-hint { margin: 8px 0 0; font-size: 11.5px; }
.bp-ol-sync-head { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; font-size: 13.5px; }
.bp-ol-dot { width: 8px; height: 8px; border-radius: 50%; background: #9aa1ab; }
.bp-ol-dot.is-synced { background: #17683b; }
.bp-ol-dot.is-syncing, .bp-ol-dot.is-connecting { background: #2557d6; animation: bp-ol-pulse 1.2s ease-in-out infinite; }
.bp-ol-dot.is-offline, .bp-ol-dot.is-no-access, .bp-ol-dot.is-signed-out { background: #b0261a; }
.bp-ol-dot.is-paused { background: #7f5200; }
@keyframes bp-ol-pulse { 50% { opacity: .35; } }
.bp-ol-state { margin-left: auto; color: #5b626c; font-size: 12px; }
.bp-ol-collab { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 8px 0; color: #5b626c; font-size: 12px; }
.bp-ol-chip { padding: 4px 8px; border-radius: 999px; background: #f1f3f6; color: #1b1e23; font-size: 11.5px; }
.bp-ol-conflicts { margin-top: 12px; }
.bp-ol-review-card { margin-top: 16px; padding: 12px 16px; border: 1px solid #e5e8ee; border-radius: 10px; background: #fafbfd; }
.bp-ol-conflict { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 8px 12px; border: 1px solid #e1e4e8; border-radius: 8px; margin-bottom: 8px; }
.bp-ol-conflict-info { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.bp-ol-conflict-info strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12.5px; }
.bp-ol-conflict-info span { color: #5b626c; font-size: 11.5px; }
</style>
