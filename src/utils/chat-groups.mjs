export const PROJ_GROUPS_STORAGE_KEY = 'bong:project-chat-groups-v1'
export const UNGROUPED_ORDER_STORAGE_KEY = 'bong:project-chat-ungrouped-order-v1'

function cleanName(value) {
  const s = String(value || '').trim()
  return (s || '未命名分组').slice(0, 80)
}

// 清洗持久化数据：组内去重，跨组同一会话只归属最先出现的分组。
export function sanitizeGroups(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  const seenGroupIds = new Set()
  const seenMembers = new Set()
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const id = String(item.id || '').trim()
    if (!id || seenGroupIds.has(id)) continue
    seenGroupIds.add(id)
    const members = []
    for (const rawMid of Array.isArray(item.members) ? item.members : []) {
      const mid = String(rawMid || '').trim()
      if (!mid || seenMembers.has(mid)) continue
      seenMembers.add(mid)
      members.push(mid)
    }
    out.push({
      id,
      name: cleanName(item.name),
      emoji: String(item.emoji || ''),
      pinned: Boolean(item.pinned),
      collapsed: Boolean(item.collapsed),
      members
    })
  }
  return out
}

export function loadProjectGroups(storage, projectId) {
  const pid = Number(projectId)
  if (!storage || !Number.isSafeInteger(pid) || pid <= 0) return []
  try {
    const all = JSON.parse(storage.getItem(PROJ_GROUPS_STORAGE_KEY) || '{}')
    return sanitizeGroups(all?.[String(pid)])
  } catch { return [] }
}

export function saveProjectGroups(storage, projectId, groups) {
  const pid = Number(projectId)
  if (!storage || !Number.isSafeInteger(pid) || pid <= 0) return
  try {
    let all = {}
    try { all = JSON.parse(storage.getItem(PROJ_GROUPS_STORAGE_KEY) || '{}') || {} } catch { all = {} }
    if (!all || typeof all !== 'object' || Array.isArray(all)) all = {}
    all[String(pid)] = sanitizeGroups(groups)
    storage.setItem(PROJ_GROUPS_STORAGE_KEY, JSON.stringify(all))
  } catch { /* 存储不可用时保持内存状态 */ }
}

function sanitizeOrderMap(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out = {}
  for (const [k, v] of Object.entries(raw)) {
    if (k && typeof v === 'number' && Number.isFinite(v)) out[k] = v
  }
  return out
}

export function loadUngroupedOrder(storage, projectId) {
  const pid = Number(projectId)
  if (!storage || !Number.isSafeInteger(pid) || pid <= 0) return {}
  try {
    const all = JSON.parse(storage.getItem(UNGROUPED_ORDER_STORAGE_KEY) || '{}')
    return sanitizeOrderMap(all?.[String(pid)])
  } catch { return {} }
}

export function saveUngroupedOrder(storage, projectId, orderMap) {
  const pid = Number(projectId)
  if (!storage || !Number.isSafeInteger(pid) || pid <= 0) return
  try {
    let all = {}
    try { all = JSON.parse(storage.getItem(UNGROUPED_ORDER_STORAGE_KEY) || '{}') || {} } catch { all = {} }
    if (!all || typeof all !== 'object' || Array.isArray(all)) all = {}
    all[String(pid)] = sanitizeOrderMap(orderMap)
    storage.setItem(UNGROUPED_ORDER_STORAGE_KEY, JSON.stringify(all))
  } catch { /* 存储不可用时保持内存状态 */ }
}

function ungroupedSort(orderMap) {
  const map = orderMap || {}
  return (a, b) => {
    if (Boolean(a.is_pinned) !== Boolean(b.is_pinned)) return Number(Boolean(b.is_pinned)) - Number(Boolean(a.is_pinned))
    const pa = map[a.id]
    const pb = map[b.id]
    const ha = typeof pa === 'number'
    const hb = typeof pb === 'number'
    if (ha && hb) return pa - pb
    if (ha !== hb) return ha ? 1 : -1
    return 0
  }
}

// 在未分组列表中插入/移动到指定位置（anchorId 为空或 atStart=true 放到最前），返回新的 orderMap。
export function placeInUngrouped(orderMap, currentUngroupedIds, sessionIds, { anchorId = '', before = false, atStart = false } = {}) {
  const ids = [...new Set((sessionIds || []).map(String).filter(Boolean))]
  const next = sanitizeOrderMap(orderMap)
  if (!ids.length) return next
  const idSet = new Set(ids)
  const baseIds = [...new Set((currentUngroupedIds || []).map(String).filter(Boolean))].filter(id => !idSet.has(id))
  let insertIdx = 0
  if (!atStart && anchorId) {
    const idx = baseIds.indexOf(String(anchorId))
    insertIdx = idx < 0 ? baseIds.length : (before ? idx : idx + 1)
  }
  const ordered = [...baseIds.slice(0, insertIdx), ...ids, ...baseIds.slice(insertIdx)]
  ordered.forEach((id, i) => { next[id] = (i + 1) * 10 })
  return next
}

export function assignedIdsSet(groups) {
  const set = new Set()
  for (const g of groups || []) for (const id of g.members || []) set.add(id)
  return set
}

function makeGroupId(existing) {
  const ids = new Set((existing || []).map(g => g.id))
  for (let i = 0; i < 100; i += 1) {
    const id = `cg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}${i || ''}`
    if (!ids.has(id)) return id
  }
  return `cg_${Date.now().toString(36)}_fallback`
}

// targetGroupId 为空字符串时把 sessionIds 移出所有分组；非空则只移入该组（追加到末尾，已在组内的保持原位）。
export function moveToGroup(groups, sessionIds, targetGroupId = '') {
  const list = sanitizeGroups(groups)
  const ids = [...new Set((sessionIds || []).map(String).filter(Boolean))]
  if (!ids.length) return list
  const gid = String(targetGroupId || '')
  if (gid && !list.some(g => g.id === gid)) return list
  const idSet = new Set(ids)
  const out = list.map(g => ({
    ...g,
    members: g.id === gid ? [...g.members] : g.members.filter(id => !idSet.has(id)),
    ...(g.id === gid ? { collapsed: false } : {})
  }))
  if (gid) {
    const target = out.find(g => g.id === gid)
    const already = new Set(target.members)
    for (const id of ids) if (!already.has(id)) { target.members.push(id); already.add(id) }
  }
  return out
}

export function createGroup(groups, { name = '', emoji = '', memberIds = [] } = {}) {
  const list = sanitizeGroups(groups)
  const id = makeGroupId(list)
  const group = { id, name: cleanName(name), emoji: String(emoji || ''), pinned: false, collapsed: false, members: [] }
  const nextGroups = moveToGroup([...list, group], memberIds, id)
  return { groups: nextGroups, group: nextGroups.find(g => g.id === id) }
}

export function renameGroup(groups, groupId, name) {
  const clean = String(name || '').trim()
  if (!clean) return sanitizeGroups(groups)
  return sanitizeGroups(groups).map(g => g.id === groupId ? { ...g, name: clean.slice(0, 80) } : g)
}

export function setGroupEmoji(groups, groupId, emoji) {
  return sanitizeGroups(groups).map(g => g.id === groupId ? { ...g, emoji: String(emoji || '') } : g)
}

export function setGroupPinned(groups, groupId, pinned) {
  const list = sanitizeGroups(groups)
  const target = list.find(g => g.id === groupId)
  if (!target) return list
  if (!pinned) return list.map(g => g.id === groupId ? { ...g, pinned: false } : g)
  return [{ ...target, pinned: true }, ...list.filter(g => g.id !== groupId)]
}

export function toggleGroupCollapsed(groups, groupId, force) {
  return sanitizeGroups(groups).map(g => g.id === groupId ? { ...g, collapsed: force !== undefined ? Boolean(force) : !g.collapsed } : g)
}

export function dissolveGroup(groups, groupId) {
  const list = sanitizeGroups(groups)
  const target = list.find(g => g.id === groupId)
  return { groups: list.filter(g => g.id !== groupId), memberIds: target ? [...target.members] : [] }
}

// 两条对话重叠合并成新组（target 在前，拖来的依次跟后）。
export function mergeIntoNewGroup(groups, targetSessionId, draggedIds = [], name = '未命名分组') {
  const ordered = [String(targetSessionId), ...(draggedIds || []).map(String)].filter((id, i, arr) => id && arr.indexOf(id) === i)
  return createGroup(groups, { name, memberIds: ordered })
}

// 拖入目标组内并精确插到 anchorSessionId 前/后（用于跨组拖动到边缘）。
export function insertSessionsNearInGroup(groups, sessionIds, targetGroupId, anchorSessionId, before = true) {
  const list = sanitizeGroups(groups)
  const gid = String(targetGroupId || '')
  const targetGroup = list.find(g => g.id === gid)
  if (!targetGroup) return moveToGroup(groups, sessionIds, '')
  const movingIds = [...new Set((sessionIds || []).map(String).filter(Boolean))].filter(id => id !== String(anchorSessionId))
  if (!movingIds.length) return list
  const removedAll = list.map(g => ({ ...g, members: g.members.filter(id => !movingIds.includes(id)) }))
  const target = removedAll.find(g => g.id === gid)
  const anchorIdx = target.members.indexOf(String(anchorSessionId))
  const insertAt = anchorIdx < 0 ? target.members.length : (before ? anchorIdx : anchorIdx + 1)
  target.members.splice(insertAt, 0, ...movingIds)
  target.collapsed = false
  return removedAll
}

// 组内发起的对话拖动：落到对话行只做排序（同组组内排序、跨组插入目标组、落未分组行则移出分组并插入），永不 merge-new/into-group；
// 同时允许拖到其他分组头移入该组、拖到「其他对话」分隔条移出分组。ratio<=0.5 插到目标前，否则插到目标后。
export function groupedDragDropIntent(groups, { sourceGroupId = '', draggedIds = [], targetKind = '', targetId = '', ratio = 0.5 } = {}) {
  const gid = String(sourceGroupId || '')
  const list = groups || []
  if (!gid || !list.some(g => g.id === gid)) return null
  const ids = [...new Set((draggedIds || []).map(String).filter(Boolean))]
  if (!ids.length) return null
  const dragSet = new Set(ids)
  const tid = String(targetId || '')
  const before = Number(ratio) <= 0.5

  if (targetKind === 'row') {
    if (!tid || dragSet.has(tid)) return null
    const tg = list.find(g => g.members.includes(tid))
    if (tg) return { type: 'insert-session', gid: tg.id, targetId: tid, before, text: before ? '排在前面' : '排在后面' }
    return { type: 'ungroup-place', targetId: tid, before, text: before ? '移出并排在前面' : '移出并排在后面' }
  }
  if (targetKind === 'ungroup-sep') return { type: 'ungroup', text: '移出分组' }
  if (targetKind === 'group-header') {
    if (!tid || tid === gid) return null
    const g2 = list.find(g => g.id === tid)
    return g2 ? { type: 'to-group', gid: g2.id, text: `移入「${g2.name}」` } : null
  }
  if (targetKind === 'custom-sep') return { type: 'new-group-from-drop', text: '新建分组并命名' }
  return null
}

export function reorderGroup(groups, dragGroupId, targetGroupId, before = true) {
  const list = sanitizeGroups(groups)
  if (dragGroupId === targetGroupId) return list
  const idx = list.findIndex(g => g.id === dragGroupId)
  if (idx < 0 || !list.some(g => g.id === targetGroupId)) return list
  const next = list.slice()
  const [moving] = next.splice(idx, 1)
  const targetIdx = next.findIndex(g => g.id === targetGroupId)
  next.splice(before ? targetIdx : targetIdx + 1, 0, moving)
  return next
}

function legacyGroupEntries(grouped) {
  return grouped.map((group, index) => ({
    kind: 'group',
    key: `g:${group.id}`,
    group,
    depth: 0,
    pinSep: index > 0 && !group.is_pinned && Boolean(grouped[index - 1].is_pinned),
    inProjGroup: false
  }))
}

// 项目 AI（非 globalMode）侧栏 entries：零分组时与历史平铺完全一致。
// 「进行中」tab（hideEmptyGroups=false）分组常驻，归档后分组不消失；「已完成」tab（hideEmptyGroups=true）只显示有当前 tab 成员的分组。
export function buildProjectSidebarEntries({ grouped = [], groups = [], queryActive = false, isRunning = () => false, forceUngroupSep = false, hideEmptyGroups = false, ungroupedOrder = {} } = {}) {
  const clean = sanitizeGroups(groups)
  if (queryActive) return legacyGroupEntries(grouped)
  const sortUngrouped = ungroupedSort(ungroupedOrder)
  if (!clean.length) return legacyGroupEntries(grouped.slice().sort(sortUngrouped))

  const groupData = clean.map(g => {
    const memberSet = new Set(g.members)
    const memberIndex = new Map(g.members.map((id, i) => [id, i]))
    const memberItems = grouped
      .filter(item => memberSet.has(item.id))
      .sort((a, b) => (memberIndex.get(a.id) ?? 0) - (memberIndex.get(b.id) ?? 0))
    return { g, memberItems }
  })
  const visibleGroups = hideEmptyGroups ? groupData.filter(item => item.memberItems.length > 0) : groupData
  if (!visibleGroups.length) return legacyGroupEntries(grouped.slice().sort(sortUngrouped))

  const assigned = assignedIdsSet(visibleGroups.map(item => item.g))
  const ungrouped = grouped.filter(item => !assigned.has(item.id)).slice().sort(sortUngrouped)
  const pinnedUngrouped = ungrouped.filter(item => item.is_pinned)
  const restUngrouped = ungrouped.filter(item => !item.is_pinned)

  const asGroupEntry = (item, inProjGroup) => ({ kind: 'group', key: `g:${item.id}`, group: item, depth: 0, pinSep: false, inProjGroup })
  const out = []
  for (const item of pinnedUngrouped) out.push(asGroupEntry(item, false))

  out.push({ kind: 'proj-sep', key: 'psep:custom-groups', sectionKey: 'custom-groups', label: '分组', canAdd: !hideEmptyGroups, isUngroupTarget: false })

  for (const { g, memberItems } of visibleGroups) {
    out.push({
      kind: 'custom-group',
      key: `cg:${g.id}`,
      gid: g.id,
      label: g.name,
      emoji: g.emoji || '',
      pinned: Boolean(g.pinned),
      collapsed: Boolean(g.collapsed),
      count: g.members.length,
      visibleCount: memberItems.length,
      running: memberItems.some(item => Boolean(isRunning(item)))
    })
    if (!g.collapsed) for (const item of memberItems) out.push(asGroupEntry(item, true))
  }

  if (restUngrouped.length || forceUngroupSep) {
    out.push({ kind: 'proj-sep', key: 'psep:ungrouped', sectionKey: 'ungrouped', label: '其他对话', canAdd: false, isUngroupTarget: true })
    for (const item of restUngrouped) out.push(asGroupEntry(item, false))
  }
  return out
}
