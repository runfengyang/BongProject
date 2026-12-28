// 工具活动按规则计数（每条工具只归入第一条命中的规则），流式追加时增量更新，避免每加一个
// 工具就对整组 items 反复 filter 扫描（原来单轮 2000 个工具是 O(n²)，实测 400ms+）。
const ACTIVITY_RULES = [
  { match: name => ['Bash', 'exec', 'exec_command', 'shell', 'local_shell'].includes(name), label: count => `运行了 ${count} 条命令` },
  { match: name => ['Read', 'read_file', 'view_image'].includes(name), label: count => `读取了 ${count} 个文件` },
  { match: name => ['Edit', 'Write', 'MultiEdit', 'apply_patch', 'patch'].includes(name), label: count => `编辑了 ${count} 处` },
  { match: name => ['Grep', 'Glob', 'web_search', 'search'].includes(name), label: count => `搜索了 ${count} 次` },
  { match: name => ['Agent', 'spawn_agent', 'agent'].includes(name), label: count => `执行了 ${count} 次代理任务` },
  { match: name => ['update_plan', 'update_todo'].includes(name), label: count => `更新了 ${count} 次计划` },
  { match: name => ['Skill', 'skill'].includes(name), label: count => `使用了 ${count} 个 Skill` }
]

function createActivityCounts() {
  return { rules: new Array(ACTIVITY_RULES.length).fill(0), other: 0, failed: 0 }
}

function addActivity(counts, message) {
  if (message.role === 'tool') {
    const name = String(message.tool_name || '')
    let index = -1
    for (let cursor = 0; cursor < ACTIVITY_RULES.length; cursor += 1) {
      if (ACTIVITY_RULES[cursor].match(name)) { index = cursor; break }
    }
    if (index >= 0) counts.rules[index] += 1
    else counts.other += 1
  }
  if (message.metadata?.status === 'error') counts.failed += 1
}

function activitySummary(counts) {
  const parts = []
  for (let index = 0; index < ACTIVITY_RULES.length; index += 1) {
    if (counts.rules[index]) parts.push(ACTIVITY_RULES[index].label(counts.rules[index]))
  }
  if (counts.other) parts.push(`执行了 ${counts.other} 次工具调用`)
  const summary = parts.join(' · ') || '工具输出'
  return counts.failed ? `${summary}（${counts.failed} 失败）` : summary
}

export function selectChatRange(ids, anchorId, targetId) {
  const anchor = ids.indexOf(anchorId)
  const target = ids.indexOf(targetId)
  if (anchor < 0 || target < 0) return [targetId]
  const [start, end] = anchor <= target ? [anchor, target] : [target, anchor]
  return ids.slice(start, end + 1)
}

const CONTENT_ANCHOR_MIN = 12
const DUPLICATE_TIME_WINDOW = 5000

function turnKey(message) {
  return Number(message?.metadata?.ordinal ?? message?.metadata?.turnId) || 0
}

const CONTENT_NORM_CACHE_LIMIT = 2000
const contentNormCache = new Map()

function normalizedString(raw) {
  const cached = contentNormCache.get(raw)
  if (cached !== undefined) return cached
  const value = raw.replace(/\s+/g, ' ').trim()
  if (raw.length <= 20000) {
    if (contentNormCache.size >= CONTENT_NORM_CACHE_LIMIT) contentNormCache.delete(contentNormCache.keys().next().value)
    contentNormCache.set(raw, value)
  }
  return value
}

function normalizedContent(message) {
  const raw = message?.content
  const value = typeof raw === 'string' ? raw : String(raw || '')
  return normalizedString(value)
}

function bodyKeyOf(role, content, turn, step) {
  if (role !== 'assistant' && role !== 'reasoning' && role !== 'tool' && role !== 'error' && role !== 'compaction') return ''
  if (!content) return ''
  // 撤回后本地索引的 turnId 会和服务端 ordinal 错位，长内容改为按内容对齐，避免同一段话显示两遍
  if (content.length >= CONTENT_ANCHOR_MIN) return `${role}|${step}|${content}`
  return turn ? `${role}|${turn}|${step}|${content}` : ''
}

function userKeyOf(message, content) {
  const pills = userPillKey(message)
  if (content.length >= CONTENT_ANCHOR_MIN) return `user|${content}`
  if (pills !== '|') return `user-chip|${content}|${pills}`
  return `${turnKey(message)}:${content}`
}

function isInterruptedStepMessage(message) {
  const code = String(message?.metadata?.code || '').toLowerCase()
  const content = normalizedContent(message)
  if (code === 'aborted' && /^step interrupted$/i.test(content)) return true
  return /^step interrupted$/i.test(content)
}

function userPillKey(message) {
  const metadata = message?.metadata || {}
  const attachments = Array.isArray(metadata.attachments)
    ? metadata.attachments.map(item => String(item?.name || '')).filter(Boolean).join(',')
    : ''
  const skills = Array.isArray(metadata.skills)
    ? metadata.skills.map(item => String(typeof item === 'string' ? item : item?.name || item?.id || '')).filter(Boolean).join(',')
    : ''
  return `${attachments}|${skills}`
}

// 同一条消息（历史克隆对象、实时克隆对象）在每次 flush 时键都不变：按对象缓存 body/user key，
// 内容或 metadata 换了才重算。历史数组 / 实时克隆对象保持引用稳定时，整段去重几乎是纯查表。
const messageInfoCache = new WeakMap()

function stepIdOf(message) {
  const direct = String(message?.metadata?.stepId || '').trim()
  if (direct) return direct
  const match = String(message?.metadata?.itemId || '').match(/^(.*):(?:text|reasoning|tool):/)
  return match ? match[1] : ''
}

function messageInfo(message) {
  const cached = messageInfoCache.get(message)
  if (cached && cached.content === message?.content && cached.metadata === message?.metadata) return cached
  const role = String(message?.role || '')
  const normalized = normalizedContent(message)
  const turn = turnKey(message)
  const step = Number(message?.metadata?.step) || 0
  const info = {
    content: message?.content,
    metadata: message?.metadata,
    role,
    normalized,
    blank: isBlankContent(message?.content),
    bodyKey: bodyKeyOf(role, normalized, turn, step),
    userKey: role === 'user' ? userKeyOf(message, normalized) : '',
    itemId: role === 'user' ? '' : String(message?.metadata?.itemId || '').trim(),
    stepId: stepIdOf(message)
  }
  messageInfoCache.set(message, info)
  return info
}

const historyKeyCache = new WeakMap()

const NON_BLANK_CONTENT = /[^\s\u200B-\u200D\uFEFF]/

export function isBlankContent(value) {
  return !NON_BLANK_CONTENT.test(String(value || ''))
}

function conversationWeight(message) {
  if (!message) return 0
  const role = message.role
  if (role === 'user') return 1
  if (role === 'assistant') {
    if (message.metadata?.phase === 'commentary') return 0
    return isBlankContent(message.content) ? 0 : 1
  }
  if (role === 'compaction' || role === 'error') return isBlankContent(message.content) ? 0 : 1
  return 0
}

export function countConversationMessages(messages = []) {
  let count = 0
  for (const message of messages || []) count += conversationWeight(message)
  return count
}

export function selectMessageWindow(messages = [], { budget = 24, pinned = 0 } = {}) {
  const list = messages || []
  const total = list.length
  const tail = Math.max(0, Math.min(total, Number(pinned) || 0))
  const end = total - tail
  let start = end
  let count = 0
  let turnEnd = end
  while (turnEnd > 0 && count < budget) {
    let cursor = turnEnd - 1
    while (cursor >= 0 && list[cursor]?.role !== 'user') cursor -= 1
    const turnStart = cursor >= 0 ? cursor : 0
    for (let index = turnStart; index < turnEnd; index += 1) count += conversationWeight(list[index])
    start = turnStart
    turnEnd = turnStart
  }
  const hidden = start > 0 ? list.slice(0, start) : []
  return { messages: start > 0 ? list.slice(start) : list, hiddenCount: countConversationMessages(hidden) }
}

export function mergeChatMessages(history = [], live = []) {
  const rows = history || []
  const cached = historyKeyCache.get(rows)
  let keys = cached && cached.count === rows.length ? cached : null
  const remember = (map, key, message) => {
    if (!key) return
    const at = Number(message?.created_at) || 0
    const list = map.get(key)
    if (list) list.push(at)
    else map.set(key, [at])
  }
  if (!keys) {
    const seenUsers = new Map()
    const seenBody = new Map()
    const seenItemIds = new Set()
    for (const message of rows) {
      const info = messageInfo(message)
      if (info.role === 'user') remember(seenUsers, info.userKey, message)
      remember(seenBody, info.bodyKey, message)
      if (info.itemId) seenItemIds.add(info.itemId)
    }
    keys = { count: rows.length, seenUsers, seenBody, seenItemIds }
    historyKeyCache.set(rows, keys)
  }
  const seen = (map, key, message) => {
    const list = map.get(key)
    if (!list) return false
    const at = Number(message?.created_at) || 0
    if (!at || list.some(time => !time)) return true
    return list.some(time => Math.abs(at - time) < DUPLICATE_TIME_WINDOW)
  }
  const seenItemIds = new Set(keys.seenItemIds)
  const liveBody = new Map()
  const merged = []
  for (const message of live || []) {
    if (!message) continue
    const info = messageInfo(message)
    if (info.role === 'user') {
      if (!seen(keys.seenUsers, info.userKey, message)) merged.push(message)
      continue
    }
    if (info.itemId && seenItemIds.has(info.itemId)) continue
    if (info.bodyKey && (seen(keys.seenBody, info.bodyKey, message) || seen(liveBody, info.bodyKey, message))) {
      if (info.itemId) seenItemIds.add(info.itemId)
      continue
    }
    if (info.itemId) seenItemIds.add(info.itemId)
    merged.push(message)
    remember(liveBody, info.bodyKey, message)
  }
  return rows.length ? rows.concat(merged) : merged
}

const PROCESS_GROUP_TYPES = new Set(['reasoning-group', 'activity'])

// 回合结束后把同一回合内连续的思考/工具卡片折成一条「执行过程」摘要。
// 头部作为普通 transcript 项放在最前，子项保留在原位置并带 foldKey（视图按 openGroups[foldKey] 控制显隐），
// 因此 turnActions / Markdown 导出 / fileChanges / endTimeLabel 等遍历 transcript 的逻辑完全不受影响。
function foldProcessRuns(items, busy) {
  const lastUserIndex = busy ? items.findLastIndex(item => item.type === 'user') : -1
  const out = []
  let run = []
  let runStartIndex = -1
  let runTurnId = ''
  const runTurnOf = item => String((item.items || [])[0]?.metadata?.turnId || '')

  const flush = () => {
    if (!run.length) return
    const foldable = run.length >= 2 && !(busy && lastUserIndex >= 0 && runStartIndex > lastUserIndex)
    if (!foldable) {
      out.push(...run)
      run = []
      return
    }
    const key = `process-fold-${run[0].key}`
    const counts = createActivityCounts()
    let reasoningCount = 0
    const flatItems = []
    const hasTools = run.some(group => group.type === 'activity')
    for (const group of run) {
      for (const entry of group.items || []) {
        flatItems.push(entry)
        if (group.type === 'reasoning-group') reasoningCount += 1
        else addActivity(counts, entry)
      }
    }
    const parts = []
    if (reasoningCount) parts.push(`思考 ${reasoningCount} 段`)
    if (hasTools) parts.push(activitySummary(counts))
    out.push({ type: 'process-fold', key, summary: parts.join(' · ') || '过程记录', items: flatItems })
    for (const group of run) out.push({ ...group, foldKey: key })
    run = []
  }

  items.forEach((item, index) => {
    if (!PROCESS_GROUP_TYPES.has(item.type)) {
      flush()
      out.push(item)
      return
    }
    const turnId = runTurnOf(item)
    if (run.length && turnId !== runTurnId) flush()
    if (!run.length) {
      runStartIndex = index
      runTurnId = turnId
    }
    run.push(item)
  })
  flush()
  return out
}

export function buildChatTranscript(messages, options = {}) {
  const transcript = []
  const reasoningByTurn = new Map()
  const commentaryByTurn = new Map()
  const activityByTurn = new Map()
  for (const message of messages || []) {
    if (!message) continue
    const info = messageInfo(message)
    if (!['user', 'assistant', 'reasoning', 'tool', 'tool_result', 'compaction', 'error'].includes(info.role)) continue
    if (info.role === 'tool' && ['sleep'].includes(message.tool_name)) continue
    // CLI 会为工具边界插入仅含零宽空格的占位消息，渲染出来是一段段空白
    if ((info.role === 'assistant' || info.role === 'reasoning') && info.blank) continue
    if (info.role === 'compaction') {
      transcript.push({ type: 'compaction', key: `compaction-${message.seq}`, message })
      continue
    }
    if (info.role === 'error') {
      if (isInterruptedStepMessage(message)) continue
      transcript.push({ type: 'error', key: `error-${message.seq}`, message })
      continue
    }
    if (info.role === 'reasoning') {
      const turnId = String(message.metadata?.turnId || '')
      // 有 stepId（OpenCode 单条 assistant 消息）时按 LLM 步分组，插在它自己的文本/工具位置；
      // 没有 stepId 的旧数据回退按 turnId 合并，保持原有行为。
      const key = info.stepId || turnId || `seq:${message.seq}`
      const existing = reasoningByTurn.get(key)
      if (existing) {
        existing.items.push(message)
        existing.summary = `思考过程 · ${existing.items.length} 段`
        continue
      }
      const group = { type: 'reasoning-group', key: `reasoning-${info.stepId || turnId || message.seq}`, items: [message], summary: '思考过程' }
      reasoningByTurn.set(key, group)
      transcript.push(group)
      continue
    }
    if (info.role === 'assistant' && message.metadata?.phase === 'commentary') {
      const turnId = String(message.metadata?.turnId || '')
      const key = turnId || `commentary-${message.seq}`
      const existing = commentaryByTurn.get(key)
      if (existing) {
        existing.items.push(message)
        existing.summary = `过程更新 · ${existing.items.length} 条`
        continue
      }
      const group = { type: 'commentary-group', key: `commentary-${turnId || message.seq}`, items: [message], summary: '过程更新' }
      commentaryByTurn.set(key, group)
      transcript.push(group)
      continue
    }
    if (info.role === 'tool' || info.role === 'tool_result') {
      const turnId = String(message.metadata?.turnId || '')
      const step = Number(message.metadata?.step) || 0
      const groupKey = info.stepId || turnId || `step:${step || message.seq}`
      const createdAt = message.created_at || message.metadata?.createdAt || null
      const previous = activityByTurn.get(groupKey)
      if (previous) {
        previous.group.items.push(message)
        addActivity(previous.counts, message)
        previous.group.summary = activitySummary(previous.counts)
        previous.group.lastAt = createdAt || previous.group.lastAt
      } else {
        const counts = createActivityCounts()
        addActivity(counts, message)
        const group = {
          type: 'activity',
          key: `activity-${groupKey}`,
          groupKey,
          items: [message],
          summary: activitySummary(counts),
          lastAt: createdAt
        }
        activityByTurn.set(groupKey, { group, counts })
        transcript.push(group)
      }
      continue
    }
    transcript.push({ type: info.role, key: `${info.role}-${message.seq}`, message })
  }
  const last = transcript[transcript.length - 1]
  const visible = transcript.filter(item => item.type !== 'error' || item === last)
  return foldProcessRuns(visible, Boolean(options?.busy))
}
