export const EMPTY_TASK_SUMMARY = { doing: [], todo: [], done: 0, loading: true }

export function summarizeTasks(rows) {
  const doing = []
  const todo = []
  let done = 0
  for (const row of rows) {
    if (row.is_completed || row.status === '已完成') { done += 1; continue }
    const task = { id: row.id, title: row.title || row.name || '', date: row.date || row.due_date || '' }
    if (row.status === '进行中') doing.push(task)
    else todo.push(task)
  }
  const byDate = (a, b) => String(a.date || '9999').localeCompare(String(b.date || '9999'))
  doing.sort(byDate)
  todo.sort(byDate)
  return { doing, todo, done, loading: false }
}

export function shortTaskDate(value) {
  return value ? String(value).slice(5, 10).replace('-', '/') : ''
}
