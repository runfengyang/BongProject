<script setup>
import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import { errorMessage } from '../stores/project-store'
import { onLiveChange } from '../utils/live-sync.mjs'

const props = defineProps({ projectId: { type: Number, required: true }, projectName: { type: String, default: '' }, projectStatus: { type: String, default: '' } })
const api = window.electronAPI
const tasks = ref([])
const events = ref([])
const lists = ref([])
const calendars = ref([])
const state = ref({ available: true, linked: false, localMode: false, error: '', projectName: props.projectName })
const loading = ref(true)
const saving = ref(false)
const detailBusy = ref(false)
const error = ref('')
const notice = ref('')
let noticeTimer = null
const formOpen = ref(false)
const page = ref('tasks')
const pageSwitchRef = ref(null)
const pageButtons = ref({})
const pageGliderStyle = ref({ opacity: 0, width: '0px', height: '0px', transform: 'translate(0px, 0px)' })
const filter = ref('all')
const query = ref('')
const draft = ref({ kind: 'task', title: '', date: today(), list_id: null, calendar_id: null })
const calCursor = ref(new Date(new Date().getFullYear(), new Date().getMonth(), 1))
const selectedDate = ref(today())
const detail = ref(null)
const edit = ref(null)
const subtaskDraft = ref('')
const subtaskInput = ref(null)
const menu = ref({ visible: false, x: 0, y: 0, item: null })
const inlineAdd = ref(false)
const inlineTitle = ref('')
const inlineNotes = ref('')
const inlineTags = ref('')
const inlineDate = ref('')
const inlineDueTime = ref('')
const inlineRemindTime = ref('')
const inlinePriority = ref('中')
const inlineFlagged = ref(false)
const inlineDateOpen = ref(false)
const inlineListId = ref(null)
const inlineTaskStatus = ref('待办')
const inlineAssignee = ref('')
const inlineBusy = ref(false)
const inlineInput = ref(null)
let unsubscribe = null
let unsubscribeTasksLive = null
let tasksLiveTimer = null
let tasksViewActive = true
async function refreshTasksLive() {
  await load({ silent: true })
  const current = detail.value?.task
  if (!current || saving.value || detailBusy.value) return
  const focused = document.activeElement instanceof Element && document.activeElement.closest('.bp-task-detail')
  if (focused) return
  const fresh = [...taskItems.value, ...reminderItems.value, ...events.value].find(item => item.id === current.id && item.source === detail.value?.source)
  if (fresh) await selectTask(fresh)
  else closeDetail()
}
function scheduleTasksLiveReload() {
  if (!tasksViewActive || saving.value || inlineBusy.value) return
  clearTimeout(tasksLiveTimer)
  tasksLiveTimer = setTimeout(() => { tasksLiveTimer = null; if (tasksViewActive) refreshTasksLive().catch(() => {}) }, 160)
}

function today() { return new Date().toLocaleDateString('sv-SE') }
function showNotice(text) {
  clearTimeout(noticeTimer)
  notice.value = String(text || '')
  if (!notice.value) return
  noticeTimer = setTimeout(() => { notice.value = '' }, 3600)
}
function reminderSchedule(action) {
  const now = new Date()
  if (action === 'remind-tomorrow') {
    const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
    return { date: next.toLocaleDateString('sv-SE'), time: '09:00' }
  }
  const later = new Date(now.getTime() + 3600e3)
  return { date: later.toLocaleDateString('sv-SE'), time: `${String(later.getHours()).padStart(2, '0')}:${String(later.getMinutes()).padStart(2, '0')}` }
}
const isExplore = computed(() => props.projectStatus === '探索中')
const localTaskMode = computed(() => isExplore.value || !state.value.linked || state.value.localMode || !state.value.available)
const taskItems = computed(() => tasks.value.filter(item => item.source === 'local' || item.source === 'bm-task'))
const reminderItems = computed(() => tasks.value.filter(item => item.source === 'bongmaster' && item.list_id))
const activeTaskCount = computed(() => taskItems.value.filter(item => !item.is_completed).length)
const activeReminderCount = computed(() => reminderItems.value.filter(item => !item.is_completed).length)
const eventCount = computed(() => events.value.filter(event => String(event.end_date || event.start_date || '') >= today()).length)
const pageItems = computed(() => page.value === 'tasks' ? taskItems.value : page.value === 'reminders' ? reminderItems.value : [])
const openCount = computed(() => taskItems.value.filter(task => !task.is_completed).length)
const filtered = computed(() => {
  const needle = query.value.trim().toLowerCase()
  return pageItems.value.filter(item => {
    if (filter.value === 'all' && item.is_completed) return false
    if (filter.value === 'open' && item.is_completed) return false
    if (filter.value === 'done' && !item.is_completed) return false
    return !needle || `${item.title} ${item.tags || ''}`.toLowerCase().includes(needle)
  })
})
const monthLabel = computed(() => `${calCursor.value.getFullYear()} 年 ${calCursor.value.getMonth() + 1} 月`)
const remView = ref('all')
const reminderTags = computed(() => {
  const counts = new Map()
  for (const item of reminderItems.value) {
    if (item.is_completed) continue
    for (const tag of String(item.tags || '').split(/[,，]/).map(value => value.trim()).filter(Boolean)) {
      counts.set(tag, (counts.get(tag) || 0) + 1)
    }
  }
  return [...counts.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN')).slice(0, 10)
})
const reminderListCounts = computed(() => {
  const counts = new Map()
  for (const item of reminderItems.value) {
    if (!item.is_completed && item.list_id) counts.set(item.list_id, (counts.get(item.list_id) || 0) + 1)
  }
  return counts
})
function dateBucket(date) {
  if (!date) return '无日期'
  const diff = Math.round((new Date(`${date}T00:00:00`) - new Date(`${today()}T00:00:00`)) / 86400000)
  if (diff < 0) return '已逾期'
  if (diff === 0) return '今天'
  if (diff === 1) return '明天'
  if (diff <= 7) return '本周'
  return '以后'
}
const reminderFiltered = computed(() => {
  const needle = query.value.trim().toLowerCase()
  return reminderItems.value.filter(item => {
    if (remView.value === 'all' && item.is_completed) return false
    if (remView.value === 'today' && (item.date !== today() || item.is_completed)) return false
    if (remView.value === 'flagged' && (!item.is_flagged || item.is_completed)) return false
    if (remView.value === 'done' && !item.is_completed) return false
    if (remView.value.startsWith('list:') && item.list_id !== Number(remView.value.slice(5))) return false
    if (remView.value.startsWith('tag:')) {
      const tags = String(item.tags || '').split(/[,，]/).map(value => value.trim())
      if (!tags.includes(remView.value.slice(4))) return false
    }
    return !needle || `${item.title} ${item.tags || ''}`.toLowerCase().includes(needle)
  })
})
const reminderGroups = computed(() => {
  const map = new Map()
  for (const item of reminderFiltered.value) {
    const bucket = item.is_completed ? '已完成' : dateBucket(item.date)
    if (!map.has(bucket)) map.set(bucket, [])
    map.get(bucket).push(item)
  }
  return ['今天', '明天', '本周', '已逾期', '以后', '无日期', '已完成'].filter(key => map.has(key)).map(key => ({ name: key, items: map.get(key) }))
})
const remTitle = computed(() => {
  if (remView.value === 'today') return '今天'
  if (remView.value === 'flagged') return '有旗标'
  if (remView.value === 'done') return '已完成'
  if (remView.value.startsWith('list:')) return lists.value.find(list => list.id === Number(remView.value.slice(5)))?.name || '提醒'
  if (remView.value.startsWith('tag:')) return `#${remView.value.slice(4)}`
  return '全部提醒'
})
function selectRemView(view) { remView.value = view }
const eventDates = computed(() => {
  const map = new Map()
  for (const event of events.value) {
    if (!event.start_date) continue
    const cursor = new Date(`${event.start_date}T00:00:00`)
    const last = new Date(`${event.end_date || event.start_date}T00:00:00`)
    let guard = 0
    while (cursor <= last && guard < 62) {
      const key = cursor.toLocaleDateString('sv-SE')
      if (!map.has(key)) map.set(key, [])
      map.get(key).push(event)
      cursor.setDate(cursor.getDate() + 1)
      guard += 1
    }
  }
  return map
})
const monthCells = computed(() => {
  const first = new Date(calCursor.value)
  const offset = (first.getDay() + 6) % 7
  const start = new Date(first)
  start.setDate(first.getDate() - offset)
  const todayKey = today()
  return Array.from({ length: 42 }, (_, index) => {
    const date = new Date(start)
    date.setDate(start.getDate() + index)
    const key = date.toLocaleDateString('sv-SE')
    return { key, day: date.getDate(), inMonth: date.getMonth() === first.getMonth(), isToday: key === todayKey, events: eventDates.value.get(key) || [] }
  })
})
const calendarSelectedId = ref(0)
const selectedCalendarEvent = computed(() => events.value.find(event => event.id === calendarSelectedId.value) || null)
const dayEvents = computed(() => [...(eventDates.value.get(selectedDate.value) || [])]
  .sort((a, b) => Number(Boolean(b.all_day)) - Number(Boolean(a.all_day)) || String(a.start_time || '99:99').localeCompare(String(b.start_time || '99:99'))))
const weekdayNames = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
const selectedDayLabel = computed(() => {
  const date = new Date(`${selectedDate.value}T00:00:00`)
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日 · ${weekdayNames[date.getDay()]}`
})
const selectedDayDate = computed(() => new Date(`${selectedDate.value}T00:00:00`))
const selectedDayWeekday = computed(() => `${weekdayNames[selectedDayDate.value.getDay()]}${selectedDate.value === today() ? ' · 今天' : ''}`)
const selectedMonthLabel = computed(() => `${selectedDayDate.value.getFullYear()} 年 ${selectedDayDate.value.getMonth() + 1} 月`)
const dayFirstStart = computed(() => dayEvents.value.find(event => !event.all_day)?.start_time || '')
const isCurrentCalendarMonth = computed(() => {
  const now = new Date()
  return calCursor.value.getFullYear() === now.getFullYear() && calCursor.value.getMonth() === now.getMonth()
})
const calendarMonthCount = computed(() => events.value.filter(event => {
  if (!event.start_date) return false
  const date = new Date(`${event.start_date}T00:00:00`)
  return date.getFullYear() === calCursor.value.getFullYear() && date.getMonth() === calCursor.value.getMonth()
}).length)
const upcomingEvents = computed(() => events.value
  .filter(event => event.start_date && event.start_date > today())
  .sort((a, b) => String(a.start_date || '').localeCompare(String(b.start_date || '')) || String(a.start_time || '99:99').localeCompare(String(b.start_time || '99:99')))
  .slice(0, 4))
function shiftMonth(delta) { calCursor.value = new Date(calCursor.value.getFullYear(), calCursor.value.getMonth() + delta, 1) }
function selectDay(key) {
  selectedDate.value = key
  const dayList = eventDates.value.get(key) || []
  if (!dayList.some(event => event.id === calendarSelectedId.value)) calendarSelectedId.value = dayList[0]?.id || 0
}
function selectCalendarEvent(event) { calendarSelectedId.value = event?.id || 0 }
function jumpToCalendarEvent(event) {
  if (!event?.start_date) return
  selectedDate.value = event.start_date
  calendarSelectedId.value = event.id
  const date = new Date(`${event.start_date}T00:00:00`)
  calCursor.value = new Date(date.getFullYear(), date.getMonth(), 1)
}
function openNewEvent(date = selectedDate.value) {
  selectedDate.value = date
  draft.value = { ...draft.value, kind: 'event', title: '', date }
  formOpen.value = true
}
function calendarTimeLabel(event) {
  if (event.all_day) return '全天'
  return [event.start_time, event.end_time].filter(Boolean).join('–') || '—'
}
function calendarDateLabel(event) {
  const date = new Date(`${event.start_date}T00:00:00`)
  return `${date.getFullYear()} 年 ${date.getMonth() + 1} 月 ${date.getDate()} 日 · ${weekdayNames[date.getDay()]}`
}
function calendarDateBits(event) {
  const date = new Date(`${event.start_date}T00:00:00`)
  return { month: `${date.getMonth() + 1} 月`, day: date.getDate() }
}
function calendarNotesLines(event) {
  return String(event?.notes || '').split(/\n+/).map(line => line.trim()).filter(Boolean)
}
function eventColor(event) { return event.calendar_color || '#3b82f6' }

async function load({ silent = false } = {}) {
  if (!silent) { loading.value = true; error.value = '' }
  try {
    const next = await api.listBongmasterTasks(props.projectId)
    const remote = (next.tasks || []).map(task => ({ ...task, source: 'bongmaster' }))
    let merged
    if (isExplore.value || !next.linked) {
      const localRows = await api.listLocalTasks(props.projectId)
      merged = [...localRows.map(task => ({ ...task, source: 'local' })), ...remote.filter(task => task.list_id)]
    } else {
      const formal = await api.listBongmasterFormalTasks(props.projectId)
      merged = [...(formal.tasks || []).map(task => ({ ...task, source: 'bm-task' })), ...remote.filter(task => task.list_id)]
    }
    merged.sort((a, b) => Number(a.is_completed) - Number(b.is_completed) || String(a.date || '9999').localeCompare(String(b.date || '9999')))
    tasks.value = merged
    lists.value = next.lists || []
    events.value = next.available ? (await api.listBongmasterEvents(props.projectId)) : []
    calendars.value = next.available ? (await api.listBongmasterCalendars()) : []
    state.value = { available: next.available, linked: next.linked, localMode: next.localMode === true, error: next.error || '', projectName: next.projectName || props.projectName }
    if (!draft.value.list_id && lists.value.length) draft.value.list_id = lists.value[0].id
    if (!draft.value.calendar_id && calendars.value.length) draft.value.calendar_id = calendars.value[0].id
    if (!events.value.some(event => event.id === calendarSelectedId.value)) {
      const dayList = eventDates.value.get(selectedDate.value) || []
      calendarSelectedId.value = dayList[0]?.id || 0
    }
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    if (!silent) loading.value = false
  }
}
function switchPage(next) {
  page.value = next
  filter.value = 'all'
  formOpen.value = false
  cancelInlineAdd()
  closeDetail()
  if (next === 'calendar') {
    const date = new Date(`${selectedDate.value}T00:00:00`)
    calCursor.value = new Date(date.getFullYear(), date.getMonth(), 1)
  }
}

function setPageButton(el, key) {
  const node = el?.$el || el
  if (node) pageButtons.value[key] = node
}
function updatePageGlider() {
  const container = pageSwitchRef.value
  const button = pageButtons.value[page.value]
  if (!container || !button) {
    pageGliderStyle.value = { opacity: 0, width: '0px', height: '0px', transform: 'translate(0px, 0px)' }
    return
  }
  const containerRect = container.getBoundingClientRect()
  const buttonRect = button.getBoundingClientRect()
  pageGliderStyle.value = {
    opacity: 1,
    width: `${buttonRect.width}px`,
    height: `${buttonRect.height}px`,
    transform: `translate(${buttonRect.left - containerRect.left - container.clientLeft}px, ${buttonRect.top - containerRect.top - container.clientTop}px)`
  }
}
function schedulePageGlider() {
  nextTick(() => window.requestAnimationFrame(updatePageGlider))
}
watch([page, loading, activeTaskCount, activeReminderCount, eventCount], schedulePageGlider)
function openInlineAdd() {
  if (inlineAdd.value) { cancelInlineAdd(); return }
  inlineListId.value = remView.value.startsWith('list:') ? Number(remView.value.slice(5)) : (lists.value[0]?.id ?? null)
  inlinePriority.value = '中'
  inlineTaskStatus.value = '待办'
  inlineAdd.value = true
  nextTick(() => inlineInput.value?.focus())
}
function onListBackgroundClick(event) {
  if (event.target.closest('.rm-row, .bp-rem-group, .bp-inline-composer, .bp-inline-placeholder, button, input, select, textarea, a')) return
  openInlineAdd()
}
function cancelInlineAdd() {
  inlineAdd.value = false
  inlineTitle.value = ''
  inlineNotes.value = ''
  inlineTags.value = ''
  inlineDate.value = ''
  inlineDueTime.value = ''
  inlineRemindTime.value = ''
  inlinePriority.value = '中'
  inlineFlagged.value = false
  inlineDateOpen.value = false
  inlineTaskStatus.value = '待办'
  inlineAssignee.value = ''
}
async function commitInlineAdd() {
  if (inlineBusy.value) return
  const title = inlineTitle.value.trim()
  if (!title) { cancelInlineAdd(); return }
  const targetPage = page.value
  inlineBusy.value = true
  error.value = ''
  try {
    if (targetPage === 'tasks') {
      const payload = { title, date: inlineDate.value, notes: inlineNotes.value, tags: inlineTags.value, priority: inlinePriority.value }
      if (localTaskMode.value) await api.createLocalTask(props.projectId, payload)
      else await api.createBongmasterFormalTask(props.projectId, { ...payload, status: inlineTaskStatus.value, assignee: inlineAssignee.value })
    } else {
      await api.createBongmasterTask(props.projectId, {
        kind: 'reminder',
        title,
        date: inlineDate.value,
        list_id: inlineListId.value,
        notes: inlineNotes.value,
        tags: inlineTags.value,
        priority: inlinePriority.value,
        is_flagged: inlineFlagged.value,
        due_time: inlineDueTime.value,
        remind_time: inlineRemindTime.value
      })
    }
    cancelInlineAdd()
    await load({ silent: true })
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    inlineBusy.value = false
  }
}
async function createItem() {
  if (saving.value) return
  const title = draft.value.title.trim()
  if (!title) { error.value = '请填写标题'; return }
  saving.value = true
  error.value = ''
  try {
    if (draft.value.kind === 'event') {
      const created = await api.createBongmasterEvent(props.projectId, {
        title,
        kind: 'event',
        start_date: draft.value.date || today(),
        end_date: draft.value.date || today(),
        calendar_id: draft.value.calendar_id,
        all_day: true
      })
      selectedDate.value = draft.value.date || today()
      calendarSelectedId.value = created?.id || 0
      const date = new Date(`${selectedDate.value}T00:00:00`)
      calCursor.value = new Date(date.getFullYear(), date.getMonth(), 1)
    } else {
      const useLocal = localTaskMode.value && draft.value.kind === 'task'
      const created = useLocal
        ? await api.createLocalTask(props.projectId, { title, date: draft.value.date, tags: state.value.projectName || props.projectName })
        : draft.value.kind === 'task'
          ? await api.createBongmasterFormalTask(props.projectId, { title, date: draft.value.date })
          : await api.createBongmasterTask(props.projectId, { kind: draft.value.kind, title, date: draft.value.date, list_id: draft.value.list_id })
      await selectTask({ ...created, source: useLocal ? 'local' : draft.value.kind === 'task' ? 'bm-task' : 'bongmaster' })
    }
    formOpen.value = false
    draft.value = { ...draft.value, title: '' }
    await load({ silent: true })
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    saving.value = false
  }
}
async function selectTask(item) {
  if (!item) { detail.value = null; edit.value = null; return }
  detailBusy.value = true
  try {
    if (item.source === 'calendar') {
      calendarSelectedId.value = item.id
      detail.value = { task: item, subtasks: [], attachments: [], source: 'calendar' }
      edit.value = {
        id: item.id,
        source: 'calendar',
        title: item.title,
        calendar_id: item.calendar_id,
        start_date: item.start_date,
        end_date: item.end_date,
        start_time: item.start_time || '',
        end_time: item.end_time || '',
        all_day: Boolean(item.all_day),
        location: item.location || '',
        notes: item.notes || '',
        recurrence_type: item.recurrence_type || 'none',
        recurrence_value: item.recurrence_value || '',
        recurrence_end_date: item.recurrence_end_date || ''
      }
    } else {
      const bundle = item.source === 'local'
        ? await api.getLocalTask(props.projectId, item.id)
        : item.source === 'bm-task'
          ? { task: await api.getBongmasterFormalTask(props.projectId, item.id), subtasks: [], attachments: [] }
          : await api.getBongmasterTask(props.projectId, item.id)
      detail.value = { ...bundle, source: item.source }
      edit.value = {
        id: bundle.task.id,
        source: item.source,
        title: bundle.task.title,
        notes: bundle.task.notes || '',
        tags: bundle.task.tags || '',
        date: bundle.task.date || '',
        due_time: bundle.task.due_time || '',
        remind_time: bundle.task.remind_time || '',
        list_id: bundle.task.list_id || null,
        status: bundle.task.status || (bundle.task.is_completed ? '已完成' : '待办'),
        priority: bundle.task.priority || '中',
        assignee: bundle.task.assignee || '',
        is_flagged: Boolean(bundle.task.is_flagged),
        url: bundle.task.url || '',
        recurrence_type: bundle.task.recurrence_type || 'none',
        recurrence_value: bundle.task.recurrence_value || '',
        recurrence_end_date: bundle.task.recurrence_end_date || '',
        repeat_from_completion: Boolean(bundle.task.repeat_from_completion),
        is_completed: Boolean(bundle.task.is_completed)
      }
    }
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    detailBusy.value = false
  }
}
function closeDetail() { detail.value = null; edit.value = null }
async function saveTask() {
  if (!edit.value || saving.value) return
  saving.value = true
  error.value = ''
  try {
    const { id, source, ...patch } = edit.value
    if (source === 'calendar') {
      await api.updateBongmasterEvent(props.projectId, id, patch)
    } else if (source === 'bm-task') {
      const { is_completed, ...fields } = patch
      await api.updateBongmasterFormalTask(props.projectId, id, { ...fields, status: fields.status || (is_completed ? '已完成' : '待办') })
    } else {
      const { is_completed, ...fields } = patch
      const updated = source === 'local'
        ? await api.updateLocalTask(props.projectId, id, fields)
        : await api.updateBongmasterTask(props.projectId, id, fields)
      if (is_completed !== Boolean(updated.is_completed)) {
        if (source === 'local') await api.setLocalTaskCompleted(props.projectId, id, is_completed)
        else await api.setBongmasterTaskCompleted(props.projectId, id, is_completed)
      }
    }
    await load({ silent: true })
    const fresh = [...taskItems.value, ...reminderItems.value, ...events.value].find(item => item.id === id && item.source === source)
    if (fresh) await selectTask(fresh)
    else closeDetail()
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    saving.value = false
  }
}
async function toggleTask(item) {
  if (saving.value || item.source === 'calendar') return
  const next = !item.is_completed
  item.is_completed = next
  if (item.source === 'bm-task') item.status = next ? '已完成' : '待办'
  saving.value = true
  error.value = ''
  try {
    if (item.source === 'local') await api.setLocalTaskCompleted(props.projectId, item.id, next)
    else if (item.source === 'bm-task') await api.updateBongmasterFormalTask(props.projectId, item.id, { status: next ? '已完成' : '待办' })
    else await api.setBongmasterTaskCompleted(props.projectId, item.id, next)
    await load({ silent: true })
    if (detail.value?.task.id === item.id) await selectTask({ ...item, is_completed: next })
  } catch (failure) {
    item.is_completed = !next
    error.value = errorMessage(failure)
    await load({ silent: true })
  } finally {
    saving.value = false
  }
}
async function removeItem(item) {
  if (saving.value) return
  saving.value = true
  error.value = ''
  try {
    if (item.source === 'calendar') await api.deleteBongmasterEvent(props.projectId, item.id)
    else if (item.source === 'local') await api.deleteLocalTask(props.projectId, item.id)
    else if (item.source === 'bm-task') await api.deleteBongmasterFormalTask(props.projectId, item.id)
    else await api.deleteBongmasterTask(props.projectId, item.id)
    if (detail.value?.task.id === item.id) closeDetail()
    if (calendarSelectedId.value === item.id) calendarSelectedId.value = 0
    await load({ silent: true })
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    saving.value = false
  }
}
async function addSubtask() {
  const title = subtaskDraft.value.trim()
  if (!title || !detail.value) return
  detailBusy.value = true
  try {
    if (detail.value.source === 'local') await api.createLocalSubtask(props.projectId, detail.value.task.id, title)
    else await api.createBongmasterSubtask(props.projectId, detail.value.task.id, title)
    subtaskDraft.value = ''
    await selectTask(detail.value.task)
    await load({ silent: true })
  } catch (failure) { error.value = errorMessage(failure) } finally { detailBusy.value = false }
}
async function toggleSubtask(subtask) {
  detailBusy.value = true
  try {
    if (detail.value.source === 'local') await api.updateLocalSubtask(props.projectId, subtask.id, { is_completed: !subtask.is_completed })
    else await api.updateBongmasterSubtask(props.projectId, subtask.id, { is_completed: !subtask.is_completed })
    await selectTask(detail.value.task)
  } catch (failure) { error.value = errorMessage(failure) } finally { detailBusy.value = false }
}
async function removeSubtask(subtask) {
  detailBusy.value = true
  try {
    if (detail.value.source === 'local') await api.deleteLocalSubtask(props.projectId, subtask.id)
    else await api.deleteBongmasterSubtask(props.projectId, subtask.id)
    await selectTask(detail.value.task)
    await load({ silent: true })
  } catch (failure) { error.value = errorMessage(failure) } finally { detailBusy.value = false }
}
async function addAttachment() {
  if (!detail.value) return
  detailBusy.value = true
  try {
    const added = detail.value.source === 'local'
      ? await api.addLocalAttachment(props.projectId, detail.value.task.id)
      : await api.addBongmasterAttachment(props.projectId, detail.value.task.id)
    if (added) { await selectTask(detail.value.task); await load({ silent: true }) }
  } catch (failure) { error.value = errorMessage(failure) } finally { detailBusy.value = false }
}
async function openAttachment(attachment) {
  try {
    if (detail.value.source === 'local') await api.openLocalAttachment(props.projectId, attachment.id)
    else await api.openBongmasterAttachment(props.projectId, attachment.id)
  } catch (failure) { error.value = errorMessage(failure) }
}
async function removeAttachment(attachment) {
  detailBusy.value = true
  try {
    if (detail.value.source === 'local') await api.deleteLocalAttachment(props.projectId, attachment.id)
    else await api.deleteBongmasterAttachment(props.projectId, attachment.id)
    await selectTask(detail.value.task)
    await load({ silent: true })
  } catch (failure) { error.value = errorMessage(failure) } finally { detailBusy.value = false }
}
function openMenu(event, item) {
  event.preventDefault()
  event.stopPropagation()
  menu.value = {
    visible: true,
    item,
    x: Math.max(8, Math.min(event.clientX, window.innerWidth - 236)),
    y: Math.max(8, Math.min(event.clientY, window.innerHeight - 430))
  }
}
function openDayMenu(event, date) {
  event.preventDefault()
  event.stopPropagation()
  menu.value = {
    visible: true,
    item: { source: 'day', date },
    x: Math.max(8, Math.min(event.clientX, window.innerWidth - 236)),
    y: Math.max(8, Math.min(event.clientY, window.innerHeight - 200))
  }
}
function closeMenu() { menu.value = { ...menu.value, visible: false } }
async function patchItem(item, patch) {
  if (saving.value) return
  saving.value = true
  error.value = ''
  try {
    if (item.source === 'calendar') await api.updateBongmasterEvent(props.projectId, item.id, patch)
    else if (item.source === 'local') await api.updateLocalTask(props.projectId, item.id, patch)
    else if (item.source === 'bm-task') await api.updateBongmasterFormalTask(props.projectId, item.id, patch)
    else await api.updateBongmasterTask(props.projectId, item.id, patch)
    await load({ silent: true })
    if (detail.value?.task.id === item.id && detail.value.source === item.source) await selectTask(item)
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    saving.value = false
  }
}
async function remindItem(item, action) {
  if (saving.value) return
  const schedule = reminderSchedule(action)
  if (item.source === 'bongmaster') {
    return patchItem(item, { date: schedule.date, remind_time: schedule.time })
  }
  saving.value = true
  error.value = ''
  try {
    let source = item
    let subtasks = []
    if (item.source === 'local') {
      const bundle = await api.getLocalTask(props.projectId, item.id)
      source = bundle.task || item
      subtasks = bundle.subtasks || []
    }
    const created = await api.createBongmasterTask(props.projectId, {
      kind: 'reminder',
      title: source.title,
      notes: source.notes || '',
      tags: source.tags || '',
      priority: source.priority || '中',
      is_flagged: Boolean(source.is_flagged),
      url: source.url || '',
      date: schedule.date,
      remind_time: schedule.time,
      list_id: lists.value[0]?.id ?? null
    })
    for (const subtask of subtasks) {
      if (!subtask?.title) continue
      try { await api.createBongmasterSubtask(props.projectId, created.id, subtask.title) } catch { /* 单个子任务复制失败不影响提醒创建 */ }
    }
    await load({ silent: true })
    showNotice(`已复制为提醒「${created.title}」· ${schedule.date} ${schedule.time}`)
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    saving.value = false
  }
}
async function duplicateItem(item) {
  if (saving.value) return
  saving.value = true
  error.value = ''
  try {
    const title = `${item.title}（副本）`
    let createdCalendarId = 0
    if (item.source === 'calendar') {
      const created = await api.createBongmasterEvent(props.projectId, { title, kind: item.kind, start_date: item.start_date, end_date: item.end_date, start_time: item.start_time, end_time: item.end_time, all_day: item.all_day, calendar_id: item.calendar_id, location: item.location, notes: item.notes })
      createdCalendarId = created?.id || 0
    } else if (item.source === 'local') {
      await api.createLocalTask(props.projectId, { title, date: item.date, tags: item.tags, priority: item.priority, notes: item.notes })
    } else if (item.source === 'bm-task') {
      await api.createBongmasterFormalTask(props.projectId, { title, date: item.date, tags: item.tags, priority: item.priority, notes: item.notes })
    } else {
      await api.createBongmasterTask(props.projectId, { kind: item.list_id ? 'reminder' : 'task', title, date: item.date, list_id: item.list_id, tags: item.tags, priority: item.priority, notes: item.notes })
    }
    await load({ silent: true })
    if (createdCalendarId) calendarSelectedId.value = createdCalendarId
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    saving.value = false
  }
}
async function runMenu(action, payload) {
  const item = menu.value.item
  closeMenu()
  if (!item) return
  if (action === 'detail') return selectTask(item)
  if (action === 'complete') return toggleTask(item)
  if (action === 'flag') return patchItem(item, { is_flagged: !item.is_flagged })
  if (action === 'priority') return patchItem(item, { priority: payload })
  if (action === 'status') return patchItem(item, { status: payload })
  if (action === 'date-today') return patchItem(item, { date: today() })
  if (action === 'date-tomorrow') {
    const date = new Date()
    date.setDate(date.getDate() + 1)
    return patchItem(item, { date: date.toLocaleDateString('sv-SE') })
  }
  if (action === 'date-clear') return patchItem(item, { date: '' })
  if (action === 'remind-1h') return remindItem(item, action)
  if (action === 'remind-tomorrow') return remindItem(item, action)
  if (action === 'remind-clear') return patchItem(item, { remind_time: '' })
  if (action === 'move-list') return patchItem(item, { list_id: payload })
  if (action === 'add-subtask') {
    await selectTask(item)
    nextTick(() => subtaskInput.value?.focus())
    return
  }
  if (action === 'add-attachment') {
    await selectTask(item)
    await addAttachment()
    return
  }
  if (action === 'duplicate') return duplicateItem(item)
  if (action === 'delete') return removeItem(item)
  if (action === 'new-event-day') {
    selectedDate.value = item.date
    const date = new Date(`${item.date}T00:00:00`)
    calCursor.value = new Date(date.getFullYear(), date.getMonth(), 1)
    draft.value = { ...draft.value, kind: 'event', title: '', date: item.date }
    formOpen.value = true
    return
  }
}
function onMenuOutside(event) {
  if (!event.target.closest?.('.bp-task-menu')) closeMenu()
  if (!detail.value) return
  if (event.target.closest?.('.bp-task-detail, .rm-row, .bp-cal-item, .bp-task-menu')) return
  closeDetail()
}
function onMenuKeydown(event) { if (event.key === 'Escape') { closeMenu(); if (detail.value) closeDetail() } }
function onMenuScroll() { closeMenu() }

function meta(item) {
  if (item.source === 'calendar') {
    const time = item.all_day ? '全天' : [item.start_time, item.end_time].filter(Boolean).join('–')
    return [item.start_date, time, item.calendar_name, item.location].filter(Boolean).join(' · ')
  }
  if (item.source === 'bm-task') {
    return [item.status, item.date, item.assignee, item.tags].filter(Boolean).join(' · ')
  }
  const parts = []
  if (item.source === 'bongmaster' && item.list_name) parts.push(item.list_name)
  if (item.date) {
    const time = item.source === 'bongmaster' ? (item.remind_time || item.due_time) : ''
    parts.push(time ? `${item.date} ${time}` : item.date)
  }
  if (item.tags) parts.push(item.tags)
  if (item.subtask_count) parts.push(`${item.subtask_count} 子任务`)
  if (item.attachment_count) parts.push(`${item.attachment_count} 附件`)
  return parts.join(' · ')
}
function fileSize(bytes) {
  const size = Number(bytes) || 0
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / 1024 / 1024).toFixed(1)} MB`
}

onMounted(() => {
  load()
  schedulePageGlider()
  window.addEventListener('resize', schedulePageGlider)
  document.fonts?.ready.then(schedulePageGlider)
  unsubscribe = api.onBongmasterChange(() => load({ silent: true }))
  unsubscribeTasksLive = onLiveChange(props.projectId, 'tasks', scheduleTasksLiveReload)
  document.addEventListener('click', onMenuOutside)
  document.addEventListener('keydown', onMenuKeydown)
  document.addEventListener('scroll', onMenuScroll, true)
})
onActivated(() => { tasksViewActive = true })
onDeactivated(() => { tasksViewActive = false })
onBeforeUnmount(() => {
  clearTimeout(noticeTimer)
  clearTimeout(tasksLiveTimer)
  tasksLiveTimer = null
  unsubscribeTasksLive?.()
  unsubscribeTasksLive = null
  unsubscribe?.()
  window.removeEventListener('resize', schedulePageGlider)
  document.removeEventListener('click', onMenuOutside)
  document.removeEventListener('keydown', onMenuKeydown)
  document.removeEventListener('scroll', onMenuScroll, true)
})
watch(() => props.projectId, () => { closeDetail(); calendarSelectedId.value = 0; load() })
</script>

<template>
  <div class="bp-tasks">
    <header class="bp-tasks-head">
      <div ref="pageSwitchRef" class="bp-task-pages" role="tablist" aria-label="任务视图">
        <span class="bp-task-pages-glider" :style="pageGliderStyle" aria-hidden="true"></span>
        <button type="button" :ref="el => setPageButton(el, 'tasks')" :class="{ active: page === 'tasks' }" :aria-selected="page === 'tasks'" @click="switchPage('tasks')">任务 <span>{{ activeTaskCount }}</span></button>
        <button type="button" :ref="el => setPageButton(el, 'reminders')" :class="{ active: page === 'reminders' }" :aria-selected="page === 'reminders'" @click="switchPage('reminders')">提醒 <span>{{ activeReminderCount }}</span></button>
        <button type="button" :ref="el => setPageButton(el, 'calendar')" :class="{ active: page === 'calendar' }" :aria-selected="page === 'calendar'" @click="switchPage('calendar')">日程 <span>{{ eventCount }}</span></button>
      </div>
    </header>

    <form v-if="formOpen" class="bp-task-form" :class="{ 'bp-cal-form': draft.kind === 'event' }" @submit.prevent="createItem">
      <input v-model="draft.title" class="bm-form-control bp-task-title" :placeholder="draft.kind === 'event' ? '日程标题' : draft.kind === 'reminder' ? '提醒标题' : '要做什么？'" aria-label="标题">
      <input v-if="draft.kind !== 'reminder'" v-model="draft.date" type="date" class="bm-form-control bp-task-date" aria-label="日期">
      <template v-else>
        <select v-model.number="draft.list_id" class="bm-form-control bp-task-list" aria-label="提醒列表">
          <option v-for="list in lists" :key="list.id" :value="list.id">{{ list.name }}</option>
        </select>
        <input v-model="draft.date" type="date" class="bm-form-control bp-task-date" aria-label="到期日期">
      </template>
      <select v-if="draft.kind === 'event'" v-model.number="draft.calendar_id" class="bm-form-control bp-task-list" aria-label="日历">
        <option v-for="calendar in calendars" :key="calendar.id" :value="calendar.id">{{ calendar.name }}</option>
      </select>
      <button type="submit" class="bm-btn bm-btn-primary" :disabled="saving">{{ saving ? (state.localMode ? '创建中…' : '同步中…') : (state.localMode || (draft.kind === 'task' && localTaskMode)) ? '创建到本地' : '创建并同步' }}</button>
      <button type="button" class="bm-btn bm-btn-ghost" @click="formOpen = false">取消</button>
    </form>

    <p v-if="error" class="bp-error" role="alert">{{ error }}</p>
    <p v-if="notice" class="bp-notice" role="status">{{ notice }}</p>

    <div class="bp-task-workspace">
      <section v-if="page === 'calendar'" class="bp-task-panel bp-calendar-panel" aria-label="日程日历">
        <section class="bp-cal-card bp-cal-month">
          <header class="bp-cal-head">
            <div>
              <h2>{{ monthLabel }} <span v-if="isCurrentCalendarMonth" class="bp-cal-monthnow">本月</span></h2>
              <p>点击日期查看安排 · 右键任意日期新建日程</p>
            </div>
            <div class="bp-cal-nav">
              <button type="button" title="上个月" aria-label="上个月" @click="shiftMonth(-1)"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14.5 5-7 7 7 7"/></svg></button>
              <button type="button" title="下个月" aria-label="下个月" @click="shiftMonth(1)"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9.5 5 7 7-7 7"/></svg></button>
              <button type="button" class="bp-cal-today" @click="selectDay(today()); calCursor = new Date(new Date().getFullYear(), new Date().getMonth(), 1)">今天</button>
            </div>
          </header>
          <div class="bp-cal-weekdays" aria-hidden="true"><span v-for="day in ['一', '二', '三', '四', '五', '六', '日']" :key="day">{{ day }}</span></div>
          <div class="bp-cal-grid">
            <div v-for="(cell, cellIndex) in monthCells" :key="cell.key" class="bp-cal-day" :class="{ outside: !cell.inMonth, today: cell.isToday, selected: cell.key === selectedDate }" :style="{ '--day-i': cellIndex }" tabindex="0" role="button" @click="selectDay(cell.key)" @keydown.enter.prevent="selectDay(cell.key)" @contextmenu.prevent.stop="openDayMenu($event, cell.key)">
              <span class="bp-cal-top"><span class="num">{{ cell.day }}</span><i class="bp-cal-daydot"></i></span>
              <div class="bp-cal-chips">
                <button v-for="event in cell.events.slice(0, 2)" :key="event.id" type="button" class="chip" :class="{ active: calendarSelectedId === event.id }" :style="{ '--event': eventColor(event) }" :title="`${calendarTimeLabel(event)} · ${event.title}`" @click.stop="selectCalendarEvent(event)" @dblclick.stop="selectTask(event)" @contextmenu.prevent.stop="openMenu($event, event)">
                  <i class="bp-cal-chipline"></i><span class="bp-cal-chiptitle">{{ event.title }}</span>
                </button>
                <span v-if="cell.events.length > 2" class="bp-cal-more">+{{ cell.events.length - 2 }}</span>
              </div>
            </div>
          </div>
          <footer class="bp-cal-foot">
            <span>共 {{ calendarMonthCount }} 项日程</span>
            <div class="bp-cal-legend">
              <span v-for="calendar in calendars" :key="calendar.id"><i :style="{ '--event': calendar.color || '#3b82f6' }"></i>{{ calendar.name }}</span>
            </div>
          </footer>
        </section>

        <aside class="bp-cal-side">
          <section class="bp-cal-card bp-cal-daycard" aria-label="当日日程">
            <header class="bp-cal-dayhead">
              <div class="bp-cal-daydate">
                <span class="bp-cal-daybig num">{{ selectedDayDate.getDate() }}</span>
                <div class="bp-cal-daymeta">
                  <strong>{{ selectedDayWeekday }}</strong>
                  <p>{{ selectedMonthLabel }}</p>
                </div>
              </div>
              <button type="button" class="bp-cal-iconbtn" title="在这一天新建日程" aria-label="在这一天新建日程" @click="openNewEvent()"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg></button>
            </header>
            <div class="bp-cal-daysub">
              <b>{{ dayEvents.length }} 项日程</b>
              <template v-if="dayFirstStart"><span>·</span><span>{{ dayFirstStart }} 开始</span></template>
              <span v-if="selectedDate === today()" class="bp-cal-todaypill">今天</span>
            </div>
            <div v-if="!dayEvents.length" class="bp-cal-empty">
              <strong>这一天还没有日程</strong>
              内容留白，方便临时插入安排
              <button type="button" class="bp-cal-btn" @click="openNewEvent()">＋ 在这天新建</button>
            </div>
            <div v-else class="bp-cal-items">
              <button v-for="(event, index) in dayEvents" :key="event.id" type="button" class="bp-cal-item" :class="{ selected: calendarSelectedId === event.id }" :style="{ '--i': index }" @click="selectCalendarEvent(event)" @dblclick="selectTask(event)" @contextmenu.prevent.stop="openMenu($event, event)">
                <span class="time num" :class="{ all: event.all_day }">{{ event.all_day ? '全天' : (event.start_time || '—') }}</span>
                <span class="bar" :style="{ background: eventColor(event) }"></span>
                <span class="copy"><strong>{{ event.title }}</strong><small>{{ event.calendar_name }}{{ event.location ? ` · ${event.location}` : '' }}</small></span>
                <svg class="bp-cal-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="m9.5 5 7 7-7 7"/></svg>
              </button>
            </div>
          </section>

          <section class="bp-cal-card bp-cal-detailcard" aria-label="日程详情">
            <div class="bp-cal-detailhead">
              <span class="bp-cal-eyebrow">日程详情</span>
              <span v-if="selectedCalendarEvent" class="bp-cal-pill"><i :style="{ '--event': eventColor(selectedCalendarEvent) }"></i>{{ selectedCalendarEvent.calendar_name }}</span>
            </div>
            <template v-if="selectedCalendarEvent">
              <h3 class="bp-cal-detailtitle">{{ selectedCalendarEvent.title }}</h3>
              <div class="bp-cal-detailrows">
                <div class="bp-cal-detailrow">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5" width="16" height="15" rx="3"/><path d="M4 10h16M8.5 3.5v3M15.5 3.5v3"/></svg>
                  <span>{{ calendarDateLabel(selectedCalendarEvent) }}</span>
                </div>
                <div class="bp-cal-detailrow">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8"/><path d="M12 7.5V12l3 1.8"/></svg>
                  <span>{{ calendarTimeLabel(selectedCalendarEvent) }}</span>
                </div>
                <div v-if="selectedCalendarEvent.location" class="bp-cal-detailrow">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s6-5.3 6-10.2A6 6 0 0 0 6 10.8C6 15.7 12 21 12 21Z"/><circle cx="12" cy="10.6" r="2.1"/></svg>
                  <span>{{ selectedCalendarEvent.location }}</span>
                </div>
              </div>
              <div v-if="calendarNotesLines(selectedCalendarEvent).length" class="bp-cal-notes">
                <template v-for="(line, lineIndex) in calendarNotesLines(selectedCalendarEvent)" :key="lineIndex">
                  <span v-if="line.startsWith('#')" class="bp-cal-tagchip">{{ line }}</span>
                  <p v-else>{{ line }}</p>
                </template>
              </div>
              <div class="bp-cal-detailactions">
                <button type="button" class="bp-cal-btn sm" :disabled="saving" @click="selectTask(selectedCalendarEvent)">编辑</button>
                <button type="button" class="bp-cal-btn sm" :disabled="saving" @click="duplicateItem(selectedCalendarEvent)">复制</button>
                <span class="spacer"></span>
                <button type="button" class="bp-cal-btn sm ghost danger" :disabled="saving" @click="removeItem(selectedCalendarEvent)">删除</button>
              </div>
            </template>
            <div v-else class="bp-cal-detailempty">选择一项日程查看时间、地点与备注。</div>
          </section>

          <section class="bp-cal-card bp-cal-upcoming" aria-label="即将到来">
            <header class="bp-cal-uphead">
              <div>
                <h2>即将到来</h2>
                <p>接下来的日程</p>
              </div>
              <button v-if="upcomingEvents.length" type="button" class="bp-cal-textbtn" @click="jumpToCalendarEvent(upcomingEvents[0])">下一项</button>
            </header>
            <div v-if="!upcomingEvents.length" class="bp-cal-empty small">
              <strong>接下来没有日程</strong>可以右键月历日期快速新建
            </div>
            <div v-else class="bp-cal-uplist">
              <button v-for="event in upcomingEvents" :key="event.id" type="button" class="bp-cal-upitem" @click="jumpToCalendarEvent(event)">
                <span class="bp-cal-update"><small>{{ calendarDateBits(event).month }}</small><b>{{ calendarDateBits(event).day }}</b></span>
                <span class="bp-cal-upcopy"><strong>{{ event.title }}</strong><small>{{ calendarTimeLabel(event) }} · {{ event.calendar_name }}</small></span>
                <svg class="bp-cal-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="m9.5 5 7 7-7 7"/></svg>
              </button>
            </div>
          </section>
        </aside>
      </section>

      <div v-else-if="page === 'reminders'" class="bp-rem-layout">
        <aside class="bp-rem-side" aria-label="提醒列表与标签">
          <p class="bp-rem-label">智能列表</p>
          <button type="button" class="bp-rem-filter" :class="{ active: remView === 'all' }" @click="selectRemView('all')"><span>全部</span><em>{{ activeReminderCount }}</em></button>
          <button type="button" class="bp-rem-filter" :class="{ active: remView === 'today' }" @click="selectRemView('today')"><span>今天</span><em>{{ reminderItems.filter(item => item.date === today() && !item.is_completed).length }}</em></button>
          <button type="button" class="bp-rem-filter" :class="{ active: remView === 'flagged' }" @click="selectRemView('flagged')"><span>有旗标</span><em>{{ reminderItems.filter(item => item.is_flagged && !item.is_completed).length }}</em></button>
          <button type="button" class="bp-rem-filter" :class="{ active: remView === 'done' }" @click="selectRemView('done')"><span>已完成</span><em>{{ reminderItems.filter(item => item.is_completed).length }}</em></button>
          <template v-if="lists.length">
            <p class="bp-rem-label">列表</p>
            <button v-for="list in lists" :key="list.id" type="button" class="bp-rem-filter" :class="{ active: remView === `list:${list.id}` }" @click="selectRemView(`list:${list.id}`)"><span>{{ list.name }}</span><em>{{ reminderListCounts.get(list.id) || 0 }}</em></button>
          </template>
          <template v-if="reminderTags.length">
            <p class="bp-rem-label">标签</p>
            <button v-for="tag in reminderTags" :key="tag.name" type="button" class="bp-rem-filter" :class="{ active: remView === `tag:${tag.name}` }" @click="selectRemView(`tag:${tag.name}`)"><span>#{{ tag.name }}</span><em>{{ tag.count }}</em></button>
          </template>
        </aside>
        <section class="bp-rem-main" aria-label="提醒列表">
          <div class="bp-rem-toolbar"><strong>{{ remTitle }}</strong><span>{{ reminderFiltered.length }} 条</span></div>
          <p v-if="!state.available" class="bp-task-empty">BongMaster 数据库不可用{{ state.error ? `：${state.error}` : '' }}</p>
          <div v-else class="rm-list" @click="onListBackgroundClick">
            <p v-if="!reminderFiltered.length" class="bp-task-empty">这个视图下还没有提醒。</p>
            <div v-if="reminderFiltered.length">
              <template v-for="group in reminderGroups" :key="group.name">
                <p class="bp-rem-group">{{ group.name }} <span>{{ group.items.length }}</span></p>
                <div v-for="item in group.items" :key="item.id" class="rm-row" :class="{ completed: item.is_completed, selected: detail?.task.id === item.id && detail?.source === item.source }" @click="selectTask(item)" @contextmenu.prevent.stop="openMenu($event, item)">
                  <div class="rm-row-main">
                    <button type="button" class="rm-check" :class="{ checked: item.is_completed }" :disabled="saving" :aria-label="item.is_completed ? '标记为未完成' : '标记为完成'" @click.stop="toggleTask(item)">
                      <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3.5 8.5 3 3 6-7"/></svg>
                    </button>
                    <div class="rm-row-copy">
                      <div class="rm-row-title-line">
                        <span v-if="item.is_flagged" class="rm-flag" title="已加旗标">⚑</span>
                        <span v-if="item.priority === '高'" class="rm-priority" title="高优先级">!!</span>
                        <span class="rm-row-title" :title="item.title">{{ item.title }}</span>
                      </div>
                      <div v-if="meta(item)" class="rm-row-meta"><span class="rm-meta-text">{{ meta(item) }}</span></div>
                    </div>
                    <div class="rm-row-actions">
                      <button type="button" class="rm-task-delete" title="删除" aria-label="删除" @click.stop="removeItem(item)">×</button>
                    </div>
                  </div>
                </div>
              </template>
            </div>
            <div v-if="inlineAdd" class="bp-inline-composer" @click.stop>
              <input ref="inlineInput" v-model="inlineTitle" class="bp-inline-title" placeholder="新提醒事项" aria-label="提醒标题" @keydown.enter.prevent="commitInlineAdd" @keydown.esc.prevent="cancelInlineAdd">
              <input v-model="inlineNotes" class="bp-inline-notes" placeholder="备注" aria-label="备注">
              <input v-model="inlineTags" class="bp-inline-tags" placeholder="添加标签，用逗号分隔" aria-label="标签">
              <div class="bp-inline-toolbar">
                <button type="button" class="bp-inline-pill" :class="{ active: inlineDate }" @click="inlineDateOpen = !inlineDateOpen">
                  <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><rect x="2" y="3" width="12" height="11" rx="2" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M2 6.5h12M5 1.8v2.4M11 1.8v2.4" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>
                  {{ inlineDate || '添加日期' }}
                </button>
                <select v-model.number="inlineListId" class="bp-inline-select" aria-label="列表">
                  <option v-for="list in lists" :key="list.id" :value="list.id">{{ list.name }}</option>
                </select>
                <select v-model="inlinePriority" class="bp-inline-select" aria-label="优先级">
                  <option value="无">无</option><option value="低">低</option><option value="中">中</option><option value="高">高</option>
                </select>
                <button type="button" class="bp-inline-pill" :class="{ active: inlineFlagged }" :aria-pressed="inlineFlagged" @click="inlineFlagged = !inlineFlagged">
                  <span aria-hidden="true">⚑</span> 旗标
                </button>
                <button type="button" class="bp-inline-pill" :class="{ active: inlineRemindTime }" @click="inlineDateOpen = !inlineDateOpen">
                  <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M8 4.5V8l2.4 1.6" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>
                  {{ inlineRemindTime || '提醒我' }}
                </button>
              </div>
              <div v-if="inlineDateOpen" class="bp-inline-dates">
                <label>日期 <input v-model="inlineDate" type="date"></label>
                <label>时间 <input v-model="inlineDueTime" type="time"></label>
                <label>提醒 <input v-model="inlineRemindTime" type="time"></label>
                <button type="button" class="bp-inline-clear" @click="inlineDate = ''; inlineDueTime = ''; inlineRemindTime = ''">清除</button>
              </div>
              <div class="bp-inline-actions">
                <button type="button" class="bm-btn bm-btn-primary" :disabled="inlineBusy" @click="commitInlineAdd">{{ inlineBusy ? '添加中…' : '添加' }}</button>
                <button type="button" class="bm-btn bm-btn-ghost" @click="cancelInlineAdd">取消</button>
              </div>
            </div>
            <button v-else-if="!reminderFiltered.length" type="button" class="bp-inline-placeholder" @click.stop="openInlineAdd()">
              <span class="bp-inline-plus" aria-hidden="true">+</span>新提醒事项
            </button>
          </div>
        </section>
      </div>

      <section v-else class="bp-task-panel" aria-label="列表">
        <div class="bp-task-filters" role="tablist" aria-label="筛选">
          <button type="button" :class="{ active: filter === 'all' }" @click="filter = 'all'">全部</button>
          <button type="button" :class="{ active: filter === 'open' }" @click="filter = 'open'">未完成</button>
          <button type="button" :class="{ active: filter === 'done' }" @click="filter = 'done'">已完成</button>
        </div>

        <p v-if="loading" class="bp-task-empty">正在读取 BongMaster…</p>
        <p v-else-if="!state.available" class="bp-task-empty">BongMaster 数据库不可用{{ state.error ? `：${state.error}` : '' }}</p>
        <div v-else class="rm-list" @click="onListBackgroundClick">
          <p v-if="!filtered.length" class="bp-task-empty">
            {{ page === 'tasks' ? (localTaskMode ? '还没有本地任务。' : '这个项目在 BongMaster 还没有正式任务。') : `还没有和「${state.projectName || projectName}」相关的提醒。` }}
          </p>
          <div v-for="item in filtered" :key="`${item.source}:${item.id}`" class="rm-row" :class="{ completed: item.is_completed, selected: detail?.task.id === item.id && detail?.source === item.source }" @click="selectTask(item)" @contextmenu.prevent.stop="openMenu($event, item)">
            <div class="rm-row-main">
              <button v-if="item.source !== 'calendar'" type="button" class="rm-check" :class="{ checked: item.is_completed }" :disabled="saving" :aria-label="item.is_completed ? '标记为未完成' : '标记为完成'" @click.stop="toggleTask(item)">
                <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3.5 8.5 3 3 6-7"/></svg>
              </button>
              <span v-else class="rm-event-dot" aria-hidden="true">▦</span>
              <div class="rm-row-copy">
                <div class="rm-row-title-line">
                  <span v-if="item.is_flagged" class="rm-flag" title="已加旗标">⚑</span>
                  <span v-if="item.priority === '高'" class="rm-priority" title="高优先级">!!</span>
                  <span class="rm-row-title" :title="item.title">{{ item.title }}</span>
                </div>
                <div v-if="meta(item)" class="rm-row-meta">
                  <span class="rm-meta-text">{{ meta(item) }}</span>
                </div>
              </div>
              <div class="rm-row-actions">
                <button type="button" class="rm-task-delete" title="删除" aria-label="删除" @click.stop="removeItem(item)">×</button>
              </div>
            </div>
          </div>
          <div v-if="inlineAdd" class="bp-inline-composer" @click.stop>
            <input ref="inlineInput" v-model="inlineTitle" class="bp-inline-title" placeholder="新任务" aria-label="任务名称" @keydown.enter.prevent="commitInlineAdd" @keydown.esc.prevent="cancelInlineAdd">
            <input v-model="inlineNotes" class="bp-inline-notes" placeholder="备注" aria-label="备注">
            <input v-model="inlineTags" class="bp-inline-tags" placeholder="添加标签，用逗号分隔" aria-label="标签">
            <div class="bp-inline-toolbar">
              <template v-if="!localTaskMode">
                <select v-model="inlineTaskStatus" class="bp-inline-select" aria-label="状态">
                  <option value="待办">待办</option><option value="进行中">进行中</option><option value="已完成">已完成</option>
                </select>
                <input v-model="inlineAssignee" class="bp-inline-assignee" placeholder="负责人" aria-label="负责人">
              </template>
              <select v-model="inlinePriority" class="bp-inline-select" aria-label="优先级">
                <option value="高">高</option><option value="中">中</option><option value="低">低</option>
              </select>
              <input v-model="inlineDate" type="date" class="bp-inline-date" aria-label="截止日期">
            </div>
            <div class="bp-inline-actions">
              <button type="button" class="bm-btn bm-btn-primary" :disabled="inlineBusy" @click="commitInlineAdd">{{ inlineBusy ? '添加中…' : '添加' }}</button>
              <button type="button" class="bm-btn bm-btn-ghost" @click="cancelInlineAdd">取消</button>
            </div>
          </div>
          <button v-else-if="!filtered.length" type="button" class="bp-inline-placeholder" @click.stop="openInlineAdd()">
            <span class="bp-inline-plus" aria-hidden="true">+</span>新任务
          </button>
        </div>
      </section>
    </div>

    <Teleport to="body">
      <div v-if="detail && edit" class="bp-task-detail-overlay" @click.self="closeDetail">
      <aside class="bp-task-detail bp-task-detail-pop" :class="{ 'is-calendar': edit.source === 'calendar' }" aria-label="详情">
        <header class="bp-task-detail-head">
          <div><p class="bp-eyebrow">{{ edit.source === 'calendar' ? '日程详情' : edit.source === 'bm-task' ? '项目任务' : '提醒详情' }}</p><strong>{{ edit.source === 'calendar' ? (edit.all_day ? '全天' : edit.start_date) : edit.source === 'bm-task' ? (edit.status || '待办') : edit.is_completed ? '已完成' : '进行中' }}</strong></div>
          <button type="button" class="rm-task-delete" title="关闭" aria-label="关闭详情" @click="closeDetail">×</button>
        </header>

        <div class="bp-task-detail-body">
          <label class="bp-task-field"><span>标题</span><input v-model="edit.title" class="bm-form-control" @keydown.enter.prevent="saveTask"></label>

          <template v-if="edit.source === 'calendar'">
            <div class="bp-task-grid">
              <label class="bp-task-field"><span>日历</span>
                <select v-model.number="edit.calendar_id" class="bm-form-control">
                  <option v-for="calendar in calendars" :key="calendar.id" :value="calendar.id">{{ calendar.name }}</option>
                </select>
              </label>
              <label class="bp-check-line"><input v-model="edit.all_day" type="checkbox"> 全天</label>
              <label class="bp-task-field"><span>开始日期</span><input v-model="edit.start_date" type="date" class="bm-form-control"></label>
              <label class="bp-task-field"><span>结束日期</span><input v-model="edit.end_date" type="date" class="bm-form-control"></label>
              <label v-if="!edit.all_day" class="bp-task-field"><span>开始时间</span><input v-model="edit.start_time" type="time" class="bm-form-control"></label>
              <label v-if="!edit.all_day" class="bp-task-field"><span>结束时间</span><input v-model="edit.end_time" type="time" class="bm-form-control"></label>
              <label class="bp-task-field"><span>地点</span><input v-model="edit.location" class="bm-form-control"></label>
              <label class="bp-task-field"><span>重复</span>
                <select v-model="edit.recurrence_type" class="bm-form-control">
                  <option value="none">不重复</option><option value="daily">每天</option><option value="weekdays">工作日</option>
                  <option value="weekly">每周</option><option value="monthly">每月</option><option value="yearly">每年</option>
                </select>
              </label>
              <label v-if="edit.recurrence_type !== 'none'" class="bp-task-field"><span>重复截止</span><input v-model="edit.recurrence_end_date" type="date" class="bm-form-control"></label>
            </div>
            <label class="bp-task-field"><span>备注</span><textarea v-model="edit.notes" class="bm-form-control" rows="5"></textarea></label>
          </template>

          <template v-else>
            <div v-if="edit.source !== 'bm-task'" class="bp-task-checks">
              <label class="bp-check-line"><input v-model="edit.is_completed" type="checkbox" :disabled="saving" @change="saveTask"> 已完成</label>
              <label class="bp-check-line"><input v-model="edit.is_flagged" type="checkbox"> 加旗标</label>
            </div>
            <div class="bp-task-grid">
              <label v-if="edit.source === 'bm-task'" class="bp-task-field"><span>状态</span>
                <select v-model="edit.status" class="bm-form-control">
                  <option value="待办">待办</option><option value="进行中">进行中</option><option value="已完成">已完成</option>
                </select>
              </label>
              <label class="bp-task-field"><span>日期</span><input v-model="edit.date" type="date" class="bm-form-control"></label>
              <label v-if="edit.source !== 'bm-task'" class="bp-task-field"><span>截止时间</span><input v-model="edit.due_time" type="time" class="bm-form-control"></label>
              <label v-if="edit.source !== 'bm-task'" class="bp-task-field"><span>提醒时间</span><input v-model="edit.remind_time" type="time" class="bm-form-control"></label>
              <label v-if="edit.source === 'bm-task'" class="bp-task-field"><span>负责人</span><input v-model="edit.assignee" class="bm-form-control" placeholder="可选"></label>
              <label v-if="edit.source === 'bongmaster'" class="bp-task-field"><span>列表</span>
                <select v-model="edit.list_id" class="bm-form-control">
                  <option :value="null">（任务，不在列表）</option>
                  <option v-for="list in lists" :key="list.id" :value="list.id">{{ list.name }}</option>
                </select>
              </label>
              <label class="bp-task-field"><span>优先级</span>
                <select v-model="edit.priority" class="bm-form-control">
                  <option value="无">无</option><option value="低">低</option><option value="中">中</option><option value="高">高</option>
                </select>
              </label>
              <label v-if="edit.source !== 'bm-task'" class="bp-task-field"><span>重复</span>
                <select v-model="edit.recurrence_type" class="bm-form-control">
                  <option value="none">不重复</option><option value="daily">每天</option><option value="weekdays">工作日</option>
                  <option value="weekly">每周</option><option value="monthly">每月</option><option value="yearly">每年</option><option value="custom">自定义</option>
                </select>
              </label>
              <label v-if="edit.source !== 'bm-task' && edit.recurrence_type !== 'none'" class="bp-task-field"><span>重复参数</span><input v-model="edit.recurrence_value" class="bm-form-control" placeholder="如 1,3,5 或 15"></label>
              <label v-if="edit.source !== 'bm-task' && edit.recurrence_type !== 'none'" class="bp-task-field"><span>重复截止</span><input v-model="edit.recurrence_end_date" type="date" class="bm-form-control"></label>
            </div>
            <label v-if="edit.source !== 'bm-task' && edit.recurrence_type !== 'none'" class="bp-check-line"><input v-model="edit.repeat_from_completion" type="checkbox"> 完成后才开始下一次</label>
            <label class="bp-task-field"><span>标签</span><input v-model="edit.tags" class="bm-form-control" placeholder="用逗号分隔"></label>
            <label v-if="edit.source !== 'bm-task'" class="bp-task-field"><span>链接</span><input v-model="edit.url" class="bm-form-control" placeholder="https://"></label>
            <label class="bp-task-field"><span>备注</span><textarea v-model="edit.notes" class="bm-form-control" rows="2"></textarea></label>
          </template>

          <div class="bp-task-detail-actions">
            <button type="button" class="bm-btn bm-btn-primary" :disabled="saving" @click="saveTask">{{ saving ? '保存中…' : '保存并同步' }}</button>
          </div>

          <template v-if="edit.source !== 'calendar' && edit.source !== 'bm-task'">
            <section class="bp-task-subsection" aria-label="子任务">
              <h3>子任务</h3>
              <div v-if="detail.subtasks.length" class="bp-subtask-list">
                <div v-for="subtask in detail.subtasks" :key="subtask.id" class="bp-subtask" :class="{ completed: subtask.is_completed }">
                  <button type="button" class="rm-check" :class="{ checked: subtask.is_completed }" :disabled="detailBusy" :aria-label="subtask.is_completed ? '标记子任务未完成' : '标记子任务完成'" @click="toggleSubtask(subtask)">
                    <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3.5 8.5 3 3 6-7"/></svg>
                  </button>
                  <span>{{ subtask.title }}</span>
                  <button type="button" class="rm-task-delete" aria-label="删除子任务" @click="removeSubtask(subtask)">×</button>
                </div>
              </div>
              <div class="bp-subtask-add">
                <input ref="subtaskInput" v-model="subtaskDraft" class="bm-form-control" placeholder="添加子任务，回车确认" @keydown.enter.prevent="addSubtask">
                <button type="button" class="bm-btn bm-btn-ghost" :disabled="detailBusy || !subtaskDraft.trim()" @click="addSubtask">添加</button>
              </div>
            </section>

            <section class="bp-task-subsection" aria-label="附件">
              <h3>附件</h3>
              <div v-if="detail.attachments.length" class="bp-attachment-list">
                <div v-for="attachment in detail.attachments" :key="attachment.id" class="bp-attachment">
                  <button type="button" class="bp-attachment-open" :title="attachment.original_filename" @click="openAttachment(attachment)">
                    {{ attachment.original_filename }} <small>{{ fileSize(attachment.file_size) }}</small>
                  </button>
                  <button type="button" class="rm-task-delete" aria-label="删除附件" @click="removeAttachment(attachment)">×</button>
                </div>
              </div>
              <button type="button" class="bm-btn bm-btn-ghost" :disabled="detailBusy" @click="addAttachment">＋ 添加附件</button>
            </section>
          </template>
        </div>
      </aside>
      </div>
    </Teleport>

    <footer class="bp-tasks-foot">{{ state.localMode ? '本地模式：任务、提醒与日程均保存在本机（未使用 BongMaster）。' : isExplore ? '探索项目：任务仅保存在本地；提醒与日程写回 BongMaster。' : state.linked ? '项目任务直接读写 BongMaster 的正式任务；提醒与日程也同步到 BongMaster。' : '本地项目：任务保存在本地；提醒与日程写回 BongMaster。' }}</footer>

    <div v-if="menu.visible" class="bp-task-menu bp-cmenu" :style="{ left: `${menu.x}px`, top: `${menu.y}px` }" role="menu" @click.stop @contextmenu.prevent>
      <template v-if="menu.item?.source === 'day'">
        <button type="button" @click="runMenu('new-event-day')">在这天新建日程</button>
      </template>
      <template v-else-if="menu.item?.source === 'calendar'">
        <button type="button" @click="runMenu('detail')">编辑日程</button>
        <button type="button" @click="runMenu('duplicate')">复制</button>
        <div class="sep"></div>
        <button type="button" class="danger" @click="runMenu('delete')">删除</button>
      </template>
      <template v-else>
        <button type="button" @click="runMenu('detail')">详细信息</button>
        <button type="button" @click="runMenu('complete')">{{ menu.item?.is_completed ? '标记为未完成' : '标记为完成' }}</button>
        <div v-if="menu.item?.source === 'bm-task'" class="has-sub">
          <button type="button">状态 <span>›</span></button>
          <div class="submenu">
            <button type="button" @click="runMenu('status', '待办')">待办</button>
            <button type="button" @click="runMenu('status', '进行中')">进行中</button>
            <button type="button" @click="runMenu('status', '已完成')">已完成</button>
          </div>
        </div>
        <button v-if="menu.item?.source !== 'bm-task'" type="button" @click="runMenu('flag')">{{ menu.item?.is_flagged ? '移除旗标' : '旗标' }}</button>
        <div class="sep"></div>
        <div class="has-sub">
          <button type="button">优先级 <span>›</span></button>
          <div class="submenu">
            <button v-for="priority in ['无', '低', '中', '高']" :key="priority" type="button" @click="runMenu('priority', priority)">{{ priority }}</button>
          </div>
        </div>
        <div class="has-sub">
          <button type="button">日期 <span>›</span></button>
          <div class="submenu">
            <button type="button" @click="runMenu('date-today')">今天</button>
            <button type="button" @click="runMenu('date-tomorrow')">明天</button>
            <button type="button" @click="runMenu('date-clear')">移除日期</button>
          </div>
        </div>
        <div v-if="menu.item?.source !== 'bm-task'" class="has-sub">
          <button type="button">提醒我 <span>›</span></button>
          <div class="submenu">
            <button type="button" @click="runMenu('remind-1h')">1 小时后</button>
            <button type="button" @click="runMenu('remind-tomorrow')">明天 09:00</button>
            <button v-if="menu.item?.source === 'bongmaster'" type="button" @click="runMenu('remind-clear')">清除提醒时间</button>
          </div>
        </div>
        <div v-if="menu.item?.source === 'bongmaster'" class="has-sub">
          <button type="button">移动到列表 <span>›</span></button>
          <div class="submenu">
            <button v-for="list in lists" :key="list.id" type="button" @click="runMenu('move-list', list.id)">{{ list.name }}</button>
          </div>
        </div>
        <div class="sep"></div>
        <template v-if="menu.item?.source !== 'bm-task'">
          <button type="button" @click="runMenu('add-subtask')">添加子任务</button>
          <button type="button" @click="runMenu('add-attachment')">添加附件</button>
          <div class="sep"></div>
        </template>
        <button type="button" @click="runMenu('duplicate')">复制</button>
        <button type="button" class="danger" @click="runMenu('delete')">删除</button>
      </template>
    </div>
  </div>
</template>

<style scoped>
.bp-tasks { flex: 1; min-height: 0; display: flex; flex-direction: column; padding: 24px 24px 16px; overflow: hidden; }
.bp-tasks-head { display: flex; align-items: center; justify-content: flex-start; gap: 16px; flex-wrap: wrap; flex: none; }
.bp-tasks-head h1 { display: inline-block; margin: 0; color: var(--bm-text-primary); font: 600 19px/1.15 var(--bm-font-display); letter-spacing: -.02em; transform-origin: left bottom; transition: transform 260ms cubic-bezier(.34, 1.56, .64, 1), color 180ms ease; }
.bp-tasks-head h1:hover { transform: rotate(-2deg) scale(1.03); color: color-mix(in srgb, var(--bm-text-primary) 78%, var(--bm-accent-blue)); }
.bp-tasks-actions { display: flex; align-items: center; gap: 8px; }
.bp-tasks-search { width: 196px; height: 29px; display: flex; align-items: center; gap: 8px; padding: 0 8px; border: 1px solid var(--bm-border-default); border-radius: 6px; background: var(--bm-bg-card); color: var(--bm-text-muted); }
.bp-tasks-search svg { width: 13px; height: 13px; flex: none; }
.bp-tasks-search input { min-width: 0; width: 100%; border: 0; outline: 0; background: none; font-size: 13px; }
.bp-task-pages { position: relative; flex: none; display: flex; gap: 4px; padding: 4px; border-radius: 8px; background: var(--bm-bg-hover); align-self: center; }
.bp-task-pages-glider { position: absolute; left: 0; top: 0; z-index: 0; border-radius: 6px; background: var(--bm-bg-card); box-shadow: 0 0 0 .5px var(--bm-border-default), 0 1px 2px rgb(0 0 0 / .05); pointer-events: none; will-change: transform, width, height; transition: transform 320ms cubic-bezier(.34, 1.45, .64, 1), width 320ms cubic-bezier(.34, 1.45, .64, 1), height 320ms cubic-bezier(.34, 1.45, .64, 1), opacity 160ms ease; }
.bp-task-pages button { position: relative; z-index: 1; display: flex; align-items: center; gap: 8px; padding: 4px 12px; border: 0; border-radius: 6px; background: none; color: var(--bm-text-secondary); font-size: 13.5px; transition: color 160ms ease; }
.bp-task-pages button.active { background: transparent; color: var(--bm-text-primary); font-weight: 600; box-shadow: none; }
.bp-task-pages button:hover { background: transparent; color: var(--bm-text-primary); }
.bp-task-pages button span { color: var(--bm-text-muted); font: 11px var(--bm-font-data); }
.bp-task-form { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; flex: none; margin-top: 8px; padding: 8px; border: 1px solid var(--bm-border-default); border-radius: 8px; background: var(--bm-bg-card); }
.bp-task-kind { display: flex; gap: 0px; padding: 4px; border-radius: 6px; background: var(--bm-bg-hover); }
.bp-task-kind button { padding: 4px 8px; border: 0; border-radius: 5px; background: none; color: var(--bm-text-secondary); font-size: 13px; }
.bp-task-kind button.active { background: var(--bm-bg-card); color: var(--bm-text-primary); font-weight: 600; box-shadow: 0 0 0 .5px var(--bm-border-default), 0 1px 1px rgb(0 0 0 / .04); }
.bp-task-title { flex: 1; min-width: 160px; }
.bp-task-date { width: 130px; }
.bp-task-list { width: 110px; }
.bp-task-workspace { flex: 1; min-height: 0; display: flex; gap: 16px; margin-top: 16px; }
.bp-task-panel { flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; border: 1px solid var(--bm-border-default); border-radius: 9px; background: var(--bm-bg-card); overflow: hidden; }
.bp-task-filters { display: flex; gap: 4px; flex: none; padding: 8px 8px; border-bottom: 1px solid var(--bm-border-subtle); background: #fbfaf8; }
.bp-task-filters button { padding: 4px 8px; border: 0; border-radius: 5px; background: none; color: var(--bm-text-secondary); font-size: 12.5px; }
.bp-task-filters button:hover { background: var(--bm-bg-hover); }
.bp-task-filters button.active { background: var(--bm-bg-active); color: var(--bm-text-primary); font-weight: 600; }
.bp-task-empty { margin: 24px 20px; color: var(--bm-text-muted); font-size: 14px; line-height: 1.8; }
.rm-list { flex: 1; min-height: 0; overflow: auto; padding: 8px 8px 12px; }
.bp-inline-composer { display: flex; flex-direction: column; gap: 4px; margin: 4px 8px 8px; padding: 12px 12px; border: 1px solid var(--bm-border-subtle); border-radius: 10px; background: var(--bm-bg-card); box-shadow: 0 6px 18px rgba(0,0,0,.06); overflow: hidden; animation: bpInlineIn 220ms cubic-bezier(.2,.8,.2,1); }
.bp-inline-title { padding: 0px 0; border: 0; outline: 0; background: none; color: var(--bm-text-primary); font: 600 15.5px/1.3 var(--bm-font-ui); }
.bp-inline-notes, .bp-inline-tags { padding: 4px 0; border: 0; outline: 0; background: none; color: var(--bm-text-secondary); font-size: 13px; }
.bp-inline-title::placeholder, .bp-inline-notes::placeholder, .bp-inline-tags::placeholder { color: var(--bm-text-muted); }
.bp-inline-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; padding-top: 8px; }
.bp-inline-pill { display: inline-flex; align-items: center; gap: 4px; padding: 4px 8px; border: 1px solid var(--bm-border-default); border-radius: 999px; background: var(--bm-bg-card); color: var(--bm-text-secondary); font-size: 12.5px; }
.bp-inline-pill:hover { background: var(--bm-bg-hover); }
.bp-inline-pill.active { border-color: color-mix(in srgb, var(--bm-accent-blue) 45%, var(--bm-border-default)); background: color-mix(in srgb, var(--bm-accent-blue) 9%, var(--bm-bg-card)); color: var(--bm-accent-blue-hover); }
.bp-inline-select, .bp-inline-assignee, .bp-inline-date { height: 24px; padding: 0 8px; border: 1px solid var(--bm-border-default); border-radius: 6px; background: var(--bm-bg-card); color: var(--bm-text-secondary); font-size: 12.5px; }
.bp-inline-assignee { width: 92px; }
.bp-inline-date { width: 122px; }
.bp-inline-dates { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 4px 0; color: var(--bm-text-muted); font-size: 12.5px; }
.bp-inline-dates label { display: inline-flex; align-items: center; gap: 4px; }
.bp-inline-dates input { height: 24px; padding: 0 4px; border: 1px solid var(--bm-border-default); border-radius: 6px; background: var(--bm-bg-card); color: var(--bm-text-secondary); font-size: 12.5px; }
.bp-inline-clear { border: 0; background: none; color: var(--bm-accent-blue-hover); font-size: 12.5px; }
.bp-inline-actions { display: flex; justify-content: flex-end; gap: 8px; padding-top: 4px; }
.bp-inline-placeholder { display: flex; align-items: center; gap: 8px; width: 100%; padding: 8px 12px; border: 0; border-radius: 8px; background: none; color: var(--bm-text-muted); font-size: 14px; text-align: left; }
.bp-inline-placeholder:hover { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.bp-inline-plus { display: grid; place-items: center; flex: none; width: 18px; height: 18px; border: 1.4px dashed var(--bm-border-strong); border-radius: 50%; font-size: 14px; line-height: 1; }
@keyframes bpInlineIn { from { opacity: 0; max-height: 0; transform: translateY(-6px); } to { opacity: 1; max-height: 320px; transform: translateY(0); } }
.rm-row { padding: 0 12px; border-radius: 8px; cursor: pointer; transition: background 120ms ease, opacity 160ms ease; }
.rm-row:hover { background: var(--bm-bg-hover); }
.rm-row.selected { background: var(--bm-bg-active); }
.rm-row.completed { opacity: .62; }
.rm-row-main { display: flex; align-items: flex-start; gap: 8px; min-height: 40px; padding: 8px 0; }
.rm-check { position: relative; display: grid; place-items: center; width: 18px; height: 18px; margin-top: 0px; padding: 0; border: 1.5px solid var(--bm-border-strong); border-radius: 50%; background: transparent; color: transparent; cursor: pointer; flex: 0 0 auto; transition: border-color 120ms ease, background 120ms ease, color 120ms ease; }
.rm-check:hover { border-color: var(--bm-text-muted); color: var(--bm-border-strong); }
.rm-check.checked { border-color: var(--bm-text-muted); background: var(--bm-text-muted); color: #fff; }
.rm-check:disabled { cursor: default; opacity: .7; }
.rm-check svg { width: 11px; height: 11px; fill: none; stroke: currentColor; stroke-width: 2.6; stroke-linecap: round; stroke-linejoin: round; opacity: 0; transform: scale(.6); transition: opacity 140ms ease, transform 200ms cubic-bezier(.2, .8, .2, 1); }
.rm-check:hover svg { opacity: 1; }
.rm-check.checked svg { opacity: 1; transform: scale(1); }
.rm-event-dot { width: 18px; height: 18px; display: grid; place-items: center; flex: 0 0 auto; margin-top: 0px; border-radius: 4px; background: color-mix(in srgb, var(--bm-accent-blue) 12%, var(--bm-bg-card)); color: var(--bm-accent-blue-hover); font-size: 11px; }
.rm-row-copy { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 0px; }
.rm-row-title-line { display: flex; align-items: center; gap: 4px; min-width: 0; }
.rm-priority { color: var(--bm-accent-danger); font-size: 14px; font-weight: 800; letter-spacing: -.06em; flex: 0 0 auto; }
.rm-flag { color: var(--bm-accent-orange); font-size: 14px; flex: 0 0 auto; }
.rm-row-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--bm-text-primary); font-size: 15.5px; line-height: 1.3; letter-spacing: -.01em; }
.rm-row.completed .rm-row-title { color: var(--bm-text-muted); text-decoration: line-through; text-decoration-thickness: 1px; }
.rm-row-meta { display: flex; align-items: center; gap: 4px; min-width: 0; color: var(--bm-text-muted); font-size: 12.5px; line-height: 1.35; }
.rm-meta-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rm-row-actions { display: flex; align-items: center; gap: 4px; flex: none; opacity: 0; transition: opacity 120ms ease; }
.rm-row:hover .rm-row-actions, .rm-row:focus-within .rm-row-actions, .rm-row.selected .rm-row-actions { opacity: 1; }
.rm-task-delete { width: 24px; height: 24px; display: grid; place-items: center; padding: 0; border: 0; border-radius: 5px; background: none; color: var(--bm-text-muted); font-size: 17px; line-height: 1; }
.rm-task-delete:hover { background: color-mix(in srgb, var(--bm-accent-danger) 12%, var(--bm-bg-card)); color: var(--bm-accent-danger); }
.bp-task-detail { flex: none; width: 340px; min-height: 0; display: flex; flex-direction: column; border: 1px solid var(--bm-border-default); border-radius: 9px; background: var(--bm-bg-card); overflow: hidden; }
.bp-task-detail-overlay { position: fixed; inset: 0; z-index: 1200; display: grid; place-items: center; padding: 16px; background: rgba(20, 21, 18, .18); }
.bp-task-detail-pop { width: min(384px, calc(100vw - 24px)); max-height: min(680px, calc(100vh - 32px)); border-radius: 12px; box-shadow: 0 24px 64px rgba(0,0,0,.22), 0 0 0 .5px rgba(0,0,0,.05); animation: bpTaskDetailIn 200ms cubic-bezier(.2,.8,.2,1); }
@keyframes bpTaskDetailIn { from { opacity: 0; transform: translateY(10px) scale(.98); } to { opacity: 1; transform: translateY(0) scale(1); } }
.bp-task-detail-head { flex: none; display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 12px 12px; border-bottom: 1px solid var(--bm-border-subtle); background: #fbfaf8; }
.bp-task-detail-head strong { font-size: 14px; }
.bp-task-detail-head .bp-eyebrow { font-size: 12px; }
.bp-task-detail-body { flex: 1; min-height: 0; overflow: auto; display: flex; flex-direction: column; gap: 8px; padding: 12px; }
.bp-task-field { display: grid; gap: 4px; font-size: 12px; color: var(--bm-text-secondary); font-weight: 600; }
.bp-task-field .bm-form-control { font-size: 13px; font-weight: 400; }
.bp-task-field textarea { resize: vertical; }
.bp-task-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.bp-check-line { display: flex; align-items: center; gap: 8px; color: var(--bm-text-secondary); font-size: 13px; }
.bp-check-line input { width: auto; }
.bp-task-checks { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 16px; }
.bp-task-detail-actions { display: flex; justify-content: flex-end; }
.bp-task-subsection { display: grid; gap: 8px; padding-top: 8px; border-top: 1px solid var(--bm-border-subtle); }
.bp-task-subsection h3 { margin: 0; font-size: 13px; color: var(--bm-text-secondary); }
.bp-task-detail-pop:not(.is-calendar) .bp-task-detail-head { padding: 8px 8px 8px 12px; gap: 8px; }
.bp-task-detail-pop:not(.is-calendar) .bp-task-detail-head > div { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.bp-task-detail-pop:not(.is-calendar) .bp-task-detail-head .bp-eyebrow { margin: 0; font-size: 11px; font-weight: 500; letter-spacing: .04em; color: var(--bm-text-muted); }
.bp-task-detail-pop:not(.is-calendar) .bp-task-detail-head strong { font-size: 13px; font-weight: 600; }
.bp-task-detail-pop:not(.is-calendar) .bp-task-detail-head .rm-task-delete { width: 22px; height: 22px; font-size: 15px; }
.bp-task-detail-pop:not(.is-calendar) .bp-task-detail-body { gap: 4px; padding: 8px 12px 12px; }
.bp-task-detail-pop:not(.is-calendar) .bp-task-field { gap: 4px; font-size: 11px; font-weight: 500; line-height: 1.3; }
.bp-task-detail-pop:not(.is-calendar) .bm-form-control { height: 30px; padding: 4px 8px; border-radius: 7px; font-size: 12.5px; line-height: 1.3; }
.bp-task-detail-pop:not(.is-calendar) select.bm-form-control { padding-right: 24px; background-position: right 8px center; background-size: 10px 10px; }
.bp-task-detail-pop:not(.is-calendar) textarea.bm-form-control { height: auto; min-height: 44px; padding: 8px 8px; line-height: 1.45; }
.bp-task-detail-pop:not(.is-calendar) .bp-task-grid { gap: 4px 8px; }
.bp-task-detail-pop:not(.is-calendar) .bp-check-line { font-size: 12px; gap: 4px; }
.bp-task-detail-pop:not(.is-calendar) .bp-check-line input { width: 13px; height: 13px; accent-color: var(--bm-text-primary); }
.bp-task-detail-pop:not(.is-calendar) .bp-task-detail-actions .bm-btn { height: 27px; padding: 0 12px; border-radius: 7px; font-size: 12px; }
.bp-task-detail-pop:not(.is-calendar) .bp-task-subsection { gap: 4px; padding-top: 8px; }
.bp-task-detail-pop:not(.is-calendar) .bp-task-subsection h3 { font-size: 11px; font-weight: 600; letter-spacing: .02em; color: var(--bm-text-muted); }
.bp-task-detail-pop:not(.is-calendar) .bp-subtask { font-size: 12.5px; padding: 0px 4px; }
.bp-task-detail-pop:not(.is-calendar) .bp-subtask-add .bm-form-control { height: 26px; font-size: 12px; }
.bp-task-detail-pop:not(.is-calendar) .bp-subtask-add .bm-btn,
.bp-task-detail-pop:not(.is-calendar) .bp-task-subsection > .bm-btn { height: 26px; padding: 0 8px; font-size: 11.5px; }
.bp-subtask-list, .bp-attachment-list { display: grid; gap: 4px; }
.bp-subtask { display: flex; align-items: center; gap: 8px; padding: 4px; font-size: 13.5px; }
.bp-subtask.completed span { color: var(--bm-text-muted); text-decoration: line-through; }
.bp-subtask span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bp-subtask .rm-task-delete, .bp-attachment .rm-task-delete { opacity: 0; }
.bp-subtask:hover .rm-task-delete, .bp-attachment:hover .rm-task-delete { opacity: 1; }
.bp-subtask-add { display: flex; gap: 4px; }
.bp-subtask-add .bm-form-control { flex: 1; min-width: 0; }
.bp-attachment { display: flex; align-items: center; gap: 8px; }
.bp-attachment-open { flex: 1; min-width: 0; overflow: hidden; padding: 4px 0; border: 0; background: none; color: var(--bm-accent-blue-hover); font-size: 13.5px; text-align: left; text-overflow: ellipsis; white-space: nowrap; }
.bp-attachment-open:hover { text-decoration: underline; text-underline-offset: 2px; }
.bp-attachment-open small { color: var(--bm-text-muted); margin-inline-start: 4px; }
.bp-tasks > .bp-error { font-size: 14px; }
.bp-tasks-foot { margin-top: 8px; color: var(--bm-text-muted); font-size: 11.5px; flex: none; }
.bp-calendar-panel {
  --cal-surface: #f7f7f6;
  --cal-surface-2: #f1f1f0;
  --cal-ink: #17181a;
  --cal-ink-2: #3c3b37;
  --cal-ink-3: #5c5b56;
  --cal-ink-4: #6f6e68;
  --cal-ink-5: #85847e;
  --cal-edge: rgba(23, 24, 26, .08);
  --cal-edge-strong: rgba(23, 24, 26, .14);
  --cal-line: rgba(23, 24, 26, .055);
  --cal-ember: #b8431c;
  --cal-ember-soft: #fbeee8;
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(0, 1.55fr) minmax(340px, .85fr);
  gap: 8px;
  align-items: start;
  padding: 0 0 12px;
  border: 0;
  border-radius: 0;
  background: #fff;
  overflow: auto;
  color: var(--cal-ink);
  font-family: var(--bm-font-ui), -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'PingFang SC', sans-serif;
}
.bp-cal-card {
  min-width: 0;
  border: 1px solid var(--cal-edge);
  border-radius: 15px;
  background: #fff;
  box-shadow: 0 1px 2px rgba(23, 24, 26, .02);
  animation: bpCalRise .55s cubic-bezier(.22, 1, .36, 1) both;
}
.bp-cal-month { display: flex; flex-direction: column; overflow: hidden; animation-delay: 60ms; }
.bp-cal-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 16px 16px 12px; }
.bp-cal-head h2 { margin: 0; display: flex; align-items: center; gap: 8px; font-size: 15px; font-weight: 500; letter-spacing: -.01em; }
.bp-cal-monthnow { display: inline-flex; align-items: center; height: 20px; padding: 0 8px; border-radius: 999px; background: var(--cal-surface); color: var(--cal-ink-4); font-size: 11px; font-weight: 500; }
.bp-cal-head p { margin: 4px 0 0; color: var(--cal-ink-5); font-size: 12px; }
.bp-cal-nav { display: flex; align-items: center; gap: 4px; }
.bp-cal-nav button { width: 30px; height: 30px; display: grid; place-items: center; padding: 0; border: 1px solid var(--cal-edge); border-radius: 50%; background: #fff; color: var(--cal-ink-3); transition: background .15s, border-color .15s, color .15s, transform .22s cubic-bezier(.34, 1.56, .64, 1); }
.bp-cal-nav button:hover { background: var(--cal-surface); border-color: var(--cal-edge-strong); color: var(--cal-ink); }
.bp-cal-nav button:active { transform: scale(.9); }
.bp-cal-nav button svg { width: 15px; height: 15px; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; }
.bp-cal-nav button.bp-cal-today { width: auto; padding: 0 12px; border-radius: 999px; font-size: 12px; font-weight: 500; }
.bp-cal-weekdays { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 4px; padding: 0 16px 8px; color: var(--cal-ink-5); font-size: 11.5px; font-weight: 500; letter-spacing: .04em; text-align: center; }
.bp-cal-grid { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); grid-auto-rows: minmax(96px, 1fr); gap: 4px; padding: 0 16px 16px; }
.bp-cal-day { position: relative; display: flex; flex-direction: column; align-items: stretch; gap: 4px; min-width: 0; min-height: 0; padding: 8px 8px 8px; border: 1px solid transparent; border-radius: 11px; background: #fff; text-align: left; overflow: hidden; cursor: pointer; transition: background .15s ease, border-color .18s ease, box-shadow .2s ease, transform .2s cubic-bezier(.22, 1, .36, 1); animation: bpCalCellIn .42s cubic-bezier(.22, 1, .36, 1) both; animation-delay: calc(var(--day-i, 0) * 9ms); }
.bp-cal-day:hover { background: var(--cal-surface); }
.bp-cal-day:active { transform: scale(.985); }
.bp-cal-day.outside { background: #fbfbfa; }
.bp-cal-day.outside .num { color: var(--cal-ink-5); }
.bp-cal-day.outside .chip { opacity: .62; }
.bp-cal-day.today .num { background: var(--cal-ink); color: #fff; font-weight: 600; }
.bp-cal-day.selected { border-color: var(--cal-ink); background: #fff; box-shadow: 0 0 0 1px var(--cal-ink), 0 4px 12px rgba(23, 24, 26, .05); }
.bp-cal-top { display: flex; align-items: center; justify-content: space-between; gap: 4px; min-height: 24px; }
.bp-cal-day .num { display: inline-grid; place-items: center; width: 24px; height: 24px; border-radius: 999px; color: var(--cal-ink-2); font-size: 12.5px; font-weight: 500; font-variant-numeric: tabular-nums; transition: background .18s ease, color .18s ease; }
.bp-cal-daydot { width: 5px; height: 5px; border-radius: 50%; background: var(--cal-ink); opacity: 0; transition: opacity .18s ease; }
.bp-cal-day.selected .bp-cal-daydot { opacity: 1; }
.bp-cal-chips { display: flex; flex-direction: column; gap: 4px; min-height: 0; overflow: hidden; }
.bp-cal-day .chip { display: flex; align-items: center; gap: 4px; width: 100%; min-height: 24px; padding: 4px 8px; border: 0; border-radius: 7px; background: var(--cal-surface); color: var(--cal-ink-3); font-size: 12px; line-height: 1.4; text-align: left; overflow: hidden; transition: background .14s ease, color .14s ease, transform .18s cubic-bezier(.34, 1.56, .64, 1); }
.bp-cal-day .chip:hover { background: var(--cal-surface-2); color: var(--cal-ink); }
.bp-cal-day .chip:active { transform: scale(.96); }
.bp-cal-day .chip.active { background: var(--cal-ink); color: #fff; }
.bp-cal-chipline { width: 2.5px; height: 14px; flex: none; border-radius: 99px; background: var(--event, #3f4fc4); }
.bp-cal-chiptitle { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bp-cal-more { padding: 0 4px; color: var(--cal-ink-5); font-size: 11px; white-space: nowrap; }
.bp-cal-foot { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 16px; border-top: 1px solid var(--cal-line); color: var(--cal-ink-5); font-size: 11.5px; }
.bp-cal-legend { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.bp-cal-legend span { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }
.bp-cal-legend i { width: 2.5px; height: 11px; border-radius: 99px; background: var(--event, #3b82f6); }
.bp-cal-side { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.bp-cal-daycard { overflow: hidden; animation-delay: 100ms; }
.bp-cal-dayhead { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 16px 16px 0; }
.bp-cal-daydate { display: flex; align-items: center; gap: 8px; min-width: 0; }
.bp-cal-daybig { font-size: 24px; font-weight: 500; letter-spacing: -.03em; line-height: 1; font-variant-numeric: tabular-nums; }
.bp-cal-daymeta strong { display: block; font-size: 15px; font-weight: 500; letter-spacing: -.01em; }
.bp-cal-daymeta p { margin: 0px 0 0; color: var(--cal-ink-5); font-size: 11.5px; }
.bp-cal-iconbtn { width: 30px; height: 30px; flex: none; display: grid; place-items: center; padding: 0; border: 1px solid var(--cal-edge); border-radius: 50%; background: #fff; color: var(--cal-ink-3); transition: background .15s, border-color .15s, color .15s, transform .22s cubic-bezier(.34, 1.56, .64, 1); }
.bp-cal-iconbtn:hover { background: var(--cal-surface); border-color: var(--cal-edge-strong); color: var(--cal-ink); }
.bp-cal-iconbtn:active { transform: scale(.9); }
.bp-cal-iconbtn svg { width: 15px; height: 15px; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; }
.bp-cal-daysub { display: flex; align-items: center; gap: 8px; padding: 8px 16px 0; color: var(--cal-ink-5); font-size: 11.5px; }
.bp-cal-daysub b { color: var(--cal-ink-3); font-weight: 500; }
.bp-cal-todaypill { display: inline-flex; align-items: center; height: 20px; padding: 0 8px; border-radius: 999px; background: var(--cal-surface); color: var(--cal-ink-3); font-size: 10.5px; font-weight: 500; }
.bp-cal-items { display: flex; flex-direction: column; gap: 4px; padding: 8px 8px 12px; }
.bp-cal-item { display: flex; align-items: center; gap: 8px; width: 100%; padding: 8px; border: 0; border-radius: 10px; background: transparent; text-align: left; transition: background .15s ease, transform .2s cubic-bezier(.34, 1.56, .64, 1); animation: bpCalItemIn .3s cubic-bezier(.22, 1, .36, 1) both; animation-delay: calc(var(--i, 0) * 35ms); }
.bp-cal-item:hover { background: var(--cal-surface); }
.bp-cal-item:active { transform: scale(.985); }
.bp-cal-item.selected { background: var(--cal-surface); }
.bp-cal-item .time { width: 48px; flex: none; color: var(--cal-ink-4); font-size: 12px; font-variant-numeric: tabular-nums; }
.bp-cal-item .time.all { font-size: 11px; color: var(--cal-ink-5); }
.bp-cal-item .bar { width: 3px; height: 30px; flex: none; border-radius: 99px; }
.bp-cal-item .copy { flex: 1; min-width: 0; }
.bp-cal-item strong { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--cal-ink); font-size: 13.5px; font-weight: 500; }
.bp-cal-item small { display: block; margin-top: 0px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--cal-ink-5); font-size: 11.5px; }
.bp-cal-chev { width: 13px; height: 13px; flex: none; color: var(--cal-ink-5); opacity: .65; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
.bp-cal-empty { padding: 24px 16px 28px; text-align: center; color: var(--cal-ink-5); font-size: 12px; }
.bp-cal-empty strong { display: block; margin-bottom: 4px; color: var(--cal-ink-2); font-size: 13px; font-weight: 500; }
.bp-cal-empty.small { padding: 16px 12px 20px; }
.bp-cal-empty .bp-cal-btn { display: flex; width: max-content; margin: 11px auto 0; }
.bp-cal-btn { display: inline-flex; align-items: center; justify-content: center; gap: 4px; height: 31px; padding: 0 12px; border: 1px solid var(--cal-edge); border-radius: 999px; background: #fff; color: var(--cal-ink-2); font-size: 12.5px; font-weight: 500; white-space: nowrap; transition: background .15s, border-color .15s, color .15s, transform .22s cubic-bezier(.34, 1.56, .64, 1); }
.bp-cal-btn:hover { background: var(--cal-surface); border-color: var(--cal-edge-strong); color: var(--cal-ink); }
.bp-cal-btn:active { transform: scale(.95); }
.bp-cal-btn:disabled { opacity: .5; }
.bp-cal-btn.sm { height: 27px; padding: 0 12px; font-size: 12px; }
.bp-cal-btn.ghost { border-color: transparent; background: transparent; color: var(--cal-ink-4); }
.bp-cal-btn.ghost:hover { background: var(--cal-surface); color: var(--cal-ink); }
.bp-cal-btn.danger { color: var(--cal-ember); }
.bp-cal-btn.danger:hover { background: var(--cal-ember-soft); border-color: transparent; }
.bp-cal-detailcard { padding: 12px 16px; overflow: hidden; animation-delay: 140ms; }
.bp-cal-detailhead { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; margin-bottom: 8px; }
.bp-cal-eyebrow { color: var(--cal-ink-5); font-size: 11px; font-weight: 500; letter-spacing: .06em; }
.bp-cal-pill { display: inline-flex; align-items: center; gap: 4px; padding: 4px 8px; border-radius: 999px; background: var(--cal-surface); color: var(--cal-ink-3); font-size: 11px; font-weight: 500; white-space: nowrap; }
.bp-cal-pill i { width: 2.5px; height: 11px; border-radius: 99px; background: var(--event, #3b82f6); }
.bp-cal-detailtitle { margin: 0 0 12px; font-size: 17px; font-weight: 500; letter-spacing: -.015em; line-height: 1.3; }
.bp-cal-detailrows { display: grid; gap: 8px; margin-bottom: 12px; }
.bp-cal-detailrow { display: flex; align-items: flex-start; gap: 8px; color: var(--cal-ink-3); font-size: 12.5px; }
.bp-cal-detailrow svg { width: 14px; height: 14px; flex: none; margin-top: 0px; color: var(--cal-ink-5); fill: none; stroke: currentColor; stroke-width: 1.65; stroke-linecap: round; stroke-linejoin: round; }
.bp-cal-notes { margin-bottom: 12px; padding: 8px 12px; border-radius: 10px; background: var(--cal-surface); color: var(--cal-ink-3); font-size: 12px; line-height: 1.6; word-break: break-word; }
.bp-cal-notes p { margin: 0; white-space: pre-wrap; }
.bp-cal-tagchip { display: inline-flex; align-items: center; margin-top: 4px; padding: 4px 8px; border: 1px solid var(--cal-edge); border-radius: 5px; background: #fff; color: var(--cal-ink-3); font-size: 11px; font-weight: 500; }
.bp-cal-detailactions { display: flex; align-items: center; gap: 8px; padding-top: 12px; border-top: 1px solid var(--cal-line); }
.bp-cal-detailactions .spacer { flex: 1; }
.bp-cal-detailempty { padding: 8px 0 4px; color: var(--cal-ink-5); font-size: 12px; }
.bp-cal-upcoming { overflow: hidden; animation-delay: 180ms; }
.bp-cal-uphead { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 12px 16px 4px; }
.bp-cal-uphead h2 { margin: 0; font-size: 15px; font-weight: 500; letter-spacing: -.01em; }
.bp-cal-uphead p { margin: 4px 0 0; color: var(--cal-ink-5); font-size: 12px; }
.bp-cal-textbtn { padding: 0; border: 0; background: none; color: var(--cal-ink-4); font-size: 12px; font-weight: 500; }
.bp-cal-textbtn:hover { color: var(--cal-ink); }
.bp-cal-uplist { display: flex; flex-direction: column; gap: 0px; padding: 4px 8px 8px; }
.bp-cal-upitem { display: flex; align-items: center; gap: 8px; width: 100%; padding: 8px 8px; border: 0; border-radius: 10px; background: transparent; text-align: left; transition: background .15s ease, transform .2s cubic-bezier(.34, 1.56, .64, 1); }
.bp-cal-upitem:hover { background: var(--cal-surface); }
.bp-cal-upitem:active { transform: scale(.985); }
.bp-cal-update { width: 36px; height: 36px; flex: none; display: flex; flex-direction: column; align-items: center; justify-content: center; border-radius: 10px; background: var(--cal-surface); line-height: 1; }
.bp-cal-update small { color: var(--cal-ink-5); font-size: 9.5px; font-weight: 500; }
.bp-cal-update b { color: var(--cal-ink-2); font-size: 13px; font-weight: 500; font-variant-numeric: tabular-nums; }
.bp-cal-upcopy { flex: 1; min-width: 0; }
.bp-cal-upcopy strong { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--cal-ink); font-size: 13px; font-weight: 500; }
.bp-cal-upcopy small { display: block; margin-top: 0px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--cal-ink-5); font-size: 11px; }
@keyframes bpCalRise { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
@keyframes bpCalCellIn { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
@keyframes bpCalItemIn { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
@media (max-width: 1120px) {
  .bp-calendar-panel { grid-template-columns: 1fr; }
  .bp-cal-side { display: grid; grid-template-columns: 1fr 1fr; align-items: start; }
  .bp-cal-daycard { grid-column: span 2; }
}
@media (max-width: 720px) {
  .bp-cal-grid { grid-auto-rows: minmax(74px, 1fr); gap: 4px; padding: 0 8px 12px; }
  .bp-cal-day { padding: 4px 4px 4px; border-radius: 8px; }
  .bp-cal-side { display: flex; }
}
@media (prefers-reduced-motion: reduce) {
  .bp-cal-card, .bp-cal-day, .bp-cal-item { animation: none; transition: none; }
}
.bp-task-detail.is-calendar {
  width: min(432px, calc(100vw - 28px));
  border: 1px solid rgba(23, 24, 26, .1);
  border-radius: 22px;
  background: #fff;
  color: #17181a;
  box-shadow: 0 24px 70px rgba(23, 24, 26, .22), 0 2px 8px rgba(23, 24, 26, .06);
  font-family: var(--bm-font-ui), -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'PingFang SC', sans-serif;
  animation: bpCalDetailIn .32s cubic-bezier(.34, 1.45, .64, 1);
}
@keyframes bpCalDetailIn { from { opacity: 0; transform: translateY(12px) scale(.96); } to { opacity: 1; transform: none; } }
.bp-task-detail.is-calendar .bp-task-detail-head { align-items: flex-start; padding: 16px 16px 12px; border-bottom: 1px solid rgba(23, 24, 26, .055); background: #fff; }
.bp-task-detail.is-calendar .bp-task-detail-head .bp-eyebrow { margin: 0 0 4px; color: #85847e; font-size: 11px; font-weight: 500; letter-spacing: .06em; }
.bp-task-detail.is-calendar .bp-task-detail-head strong { color: #17181a; font-size: 15px; font-weight: 500; letter-spacing: -.01em; }
.bp-task-detail.is-calendar .bp-task-detail-head .rm-task-delete { width: 30px; height: 30px; margin-top: 0px; border: 1px solid rgba(23, 24, 26, .08); border-radius: 50%; background: #fff; color: #6f6e68; font-size: 18px; opacity: 1; transition: background .15s, color .15s, transform .22s cubic-bezier(.34, 1.56, .64, 1); }
.bp-task-detail.is-calendar .bp-task-detail-head .rm-task-delete:hover { background: #f7f7f6; color: #17181a; }
.bp-task-detail.is-calendar .bp-task-detail-head .rm-task-delete:active { transform: scale(.9); }
.bp-task-detail.is-calendar .bp-task-detail-body { gap: 12px; padding: 16px 16px 16px; }
.bp-task-detail.is-calendar .bp-task-field { gap: 4px; color: #6f6e68; font-size: 11.5px; font-weight: 500; }
.bp-task-detail.is-calendar .bp-task-field .bm-form-control {
  width: 100%;
  height: 36px;
  padding: 0 12px;
  border: 1px solid rgba(23, 24, 26, .08);
  border-radius: 10px;
  background: #f7f7f6;
  color: #17181a;
  font-size: 13px;
  font-weight: 400;
  box-shadow: none;
  transition: border-color .16s, box-shadow .16s, background .16s;
}
.bp-task-detail.is-calendar .bp-task-field textarea.bm-form-control { height: auto; padding: 8px 12px; line-height: 1.55; resize: vertical; }
.bp-task-detail.is-calendar .bp-task-field .bm-form-control:focus { border-color: #17181a; background: #fff; box-shadow: 0 0 0 3px rgba(23, 24, 26, .07); }
.bp-task-detail.is-calendar .bp-task-grid { gap: 8px; }
.bp-task-detail.is-calendar .bp-check-line { min-height: 34px; padding: 0 12px; border: 1px solid rgba(23, 24, 26, .08); border-radius: 10px; background: #f7f7f6; color: #3c3b37; font-size: 12.5px; }
.bp-task-detail.is-calendar .bp-check-line input { width: 15px; height: 15px; accent-color: #17181a; }
.bp-task-detail.is-calendar .bp-task-detail-actions { padding-top: 4px; }
.bp-task-detail.is-calendar .bp-task-detail-actions .bm-btn-primary {
  height: 31px;
  padding: 0 16px;
  border: 0;
  border-radius: 999px;
  background: var(--bm-primary);
  color: #fff;
  font-size: 12.5px;
  font-weight: 500;
  transition: background .15s, transform .22s cubic-bezier(.34, 1.56, .64, 1);
}
.bp-task-detail.is-calendar .bp-task-detail-actions .bm-btn-primary:hover { background: var(--bm-primary-hover); }
.bp-task-detail.is-calendar .bp-task-detail-actions .bm-btn-primary:active { transform: scale(.95); }
.bp-task-detail.is-calendar .bp-task-detail-actions .bm-btn-primary:disabled { opacity: .5; }
@media (prefers-reduced-motion: reduce) {
  .bp-task-detail.is-calendar { animation: none; }
}
.bp-task-form.bp-cal-form {
  align-items: center;
  gap: 8px;
  margin-top: 8px;
  padding: 12px;
  border: 1px solid rgba(23, 24, 26, .08);
  border-radius: 15px;
  background: #fff;
  box-shadow: 0 1px 2px rgba(23, 24, 26, .02);
  font-family: var(--bm-font-ui), -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'PingFang SC', sans-serif;
}
.bp-cal-form .bp-task-title { flex: 1; min-width: 220px; }
.bp-cal-form .bp-task-date { width: 150px; }
.bp-cal-form .bp-task-list { width: 132px; }
.bp-cal-form .bm-form-control {
  height: 36px;
  padding: 0 12px;
  border: 1px solid rgba(23, 24, 26, .08);
  border-radius: 10px;
  background: #f7f7f6;
  color: #17181a;
  font-size: 13px;
  box-shadow: none;
  transition: border-color .16s, box-shadow .16s, background .16s;
}
.bp-cal-form .bm-form-control:focus {
  border-color: #17181a;
  background: #fff;
  box-shadow: 0 0 0 3px rgba(23, 24, 26, .07);
  outline: none;
}
.bp-cal-form .bm-btn {
  height: 31px;
  padding: 0 16px;
  border: 1px solid rgba(23, 24, 26, .08);
  border-radius: 999px;
  background: #fff;
  color: #3c3b37;
  font-size: 12.5px;
  font-weight: 500;
  transition: background .15s, border-color .15s, color .15s, transform .22s cubic-bezier(.34, 1.56, .64, 1);
}
.bp-cal-form .bm-btn:hover { background: #f7f7f6; border-color: rgba(23, 24, 26, .14); color: #17181a; }
.bp-cal-form .bm-btn:active { transform: scale(.95); }
.bp-cal-form .bm-btn-primary { border-color: var(--bm-primary); background: var(--bm-primary); color: #fff; }
.bp-cal-form .bm-btn-primary:hover { border-color: var(--bm-primary-hover); background: var(--bm-primary-hover); color: #fff; }
.bp-cal-form .bm-btn-primary:disabled { opacity: .5; }
.bp-cal-form .bm-btn-ghost { border-color: transparent; background: transparent; color: #6f6e68; }
.bp-cal-form .bm-btn-ghost:hover { background: #f7f7f6; color: #17181a; }
@media (max-width: 720px) {
  .bp-cal-form .bp-task-title { min-width: 100%; }
  .bp-cal-form .bp-task-date, .bp-cal-form .bp-task-list { flex: 1; width: auto; }
}
.bp-rem-layout { flex: 1; min-width: 0; min-height: 0; display: flex; gap: 12px; }
.bp-rem-side { width: 168px; flex: none; min-height: 0; overflow: auto; padding: 8px 8px 12px; border: 1px solid var(--bm-border-default); border-radius: 9px; background: var(--bm-bg-card); }
.bp-rem-label { margin: 8px 8px 4px; color: var(--bm-text-muted); font: 650 10.5px var(--bm-font-data); letter-spacing: .08em; }
.bp-rem-filter { width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 4px 8px; border: 0; border-radius: 5px; background: none; color: var(--bm-text-secondary); font-size: 13px; text-align: left; }
.bp-rem-filter:hover { background: var(--bm-bg-hover); }
.bp-rem-filter.active { background: var(--bm-bg-active); color: var(--bm-text-primary); font-weight: 600; }
.bp-rem-filter > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bp-rem-filter em { flex: none; color: var(--bm-text-muted); font: 11px var(--bm-font-data); font-style: normal; }
.bp-rem-main { flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; border: 1px solid var(--bm-border-default); border-radius: 9px; background: var(--bm-bg-card); overflow: hidden; }
.bp-rem-toolbar { flex: none; display: flex; align-items: center; justify-content: space-between; padding: 8px 12px; border-bottom: 1px solid var(--bm-border-subtle); background: #fbfaf8; }
.bp-rem-toolbar strong { font-size: 13.5px; }
.bp-rem-toolbar span { color: var(--bm-text-muted); font-size: 11.5px; }
.bp-rem-group { position: sticky; top: 0; z-index: 1; margin: 0; padding: 8px 12px 4px; background: var(--bm-bg-card); color: var(--bm-text-muted); font: 650 11px var(--bm-font-data); letter-spacing: .06em; }
.bp-rem-group span { margin-left: 4px; opacity: .7; }
@media (max-width: 1080px) {
  .bp-rem-side { width: 146px; }
}
.bp-task-menu { position: fixed; z-index: 1500; width: 216px; padding: 4px; border: 1px solid rgba(0,0,0,.12); border-radius: 9px; background: var(--bm-bg-card); box-shadow: 0 12px 32px rgba(0,0,0,.18), 0 0 0 .5px rgba(0,0,0,.05); }
.bp-task-menu button { width: 100%; display: flex; align-items: center; gap: 8px; padding: 4px 8px; border: 0; border-radius: 5px; background: none; color: var(--bm-text-primary); font-size: 13px; text-align: left; }
.bp-task-menu button:hover { background: var(--bm-primary); color: #fff; }
.bp-task-menu button.danger { color: var(--bm-accent-danger); }
.bp-task-menu button.danger:hover { background: var(--bm-accent-danger); color: #fff; }
.bp-task-menu .sep { height: 1px; margin: 4px 8px; background: var(--bm-border-subtle); }
.bp-task-menu .has-sub { position: relative; }
.bp-task-menu .has-sub > button { justify-content: space-between; }
.bp-task-menu .submenu { display: none; position: absolute; left: 100%; top: -5px; width: 168px; padding: 4px; border: 1px solid rgba(0,0,0,.12); border-radius: 8px; background: var(--bm-bg-card); box-shadow: 0 10px 26px rgba(0,0,0,.16); }
.bp-task-menu .has-sub:hover > .submenu { display: block; }
@media (max-width: 980px) {
  .bp-task-detail { width: 300px; }
  .bp-task-grid { grid-template-columns: 1fr; }
}
@media (prefers-reduced-motion: reduce) {
  .bp-tasks-head h1 { transition: color 180ms ease; }
  .bp-tasks-head h1:hover { transform: none; }
  .bp-task-detail-pop, .bp-inline-composer { animation: none; }
}
</style>
