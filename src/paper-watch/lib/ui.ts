export function relativeTime(value?: string | null): string {
  if (!value) return '未同步'
  const time = new Date(value).getTime()
  if (!Number.isFinite(time)) return String(value)
  const diff = Date.now() - time
  if (diff < 0) return '刚刚'
  const mins = Math.floor(diff / 60000)
  if (mins < 1) return '刚刚'
  if (mins < 60) return `${mins} 分钟前`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours} 小时前`
  const days = Math.floor(hours / 24)
  if (days < 30) return `${days} 天前`
  return new Date(time).toLocaleDateString('zh-CN')
}

export function formatCount(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—'
  return Number(value).toLocaleString('en-US')
}

export function percent(part: number, total: number): string {
  if (!total) return '—'
  return `${((part / total) * 100).toFixed(1)}%`
}

export type ChipTone = 'ok' | 'gold' | 'rust' | 'info' | 'mut'

export function statusChip(status?: string | null): { tone: ChipTone; label: string } {
  const value = (status || '').trim()
  if (!value) return { tone: 'mut', label: '—' }
  const labels: Record<string, string> = {
    'R&R': 'R&R',
    'Invited revision': 'Invited revision',
    'Reject & Resubmit': 'Reject',
    'Accepted': 'Accepted',
    'Conditionally Accepted': 'Cond. Accepted',
    'Forthcoming': 'Forthcoming',
    'Published': 'Published',
    'Retired': 'Retired',
    'Unverified': '待审',
    'R&R active': 'R&R',
  }
  const tones: Record<string, ChipTone> = {
    'R&R': 'ok',
    'Invited revision': 'ok',
    'Reject & Resubmit': 'rust',
    'Accepted': 'ok',
    'Conditionally Accepted': 'ok',
    'Forthcoming': 'ok',
    'Published': 'ok',
    'Retired': 'mut',
    'Unverified': 'gold',
  }
  return { tone: tones[value] || 'mut', label: labels[value] || value }
}

export function hostOf(url?: string | null): string {
  if (!url) return ''
  try {
    return new URL(url).hostname
  } catch {
    return url
  }
}

export function scanStatusMeta(input: { active?: boolean; scan_status?: string; last_scanned?: string | null }): { tone: ChipTone; label: string } {
  if (input.active === false) return { tone: 'mut', label: '已暂停' }
  if (input.scan_status === 'failed') return { tone: 'rust', label: '失败' }
  if (input.scan_status === 'partial') return { tone: 'gold', label: '部分' }
  if (input.last_scanned) return { tone: 'ok', label: '已扫描' }
  return { tone: 'gold', label: '待扫描' }
}

export function runModeLabel(mode: string): string {
  return (
    {
      upstream: '上游同步',
      import: '首次导入',
      scan: '本地扫描',
      library: '顶刊同步',
    } as Record<string, string>
  )[mode] || mode
}

export function runStatusMeta(status: string): { tone: ChipTone; label: string } {
  return (
    {
      ok: { tone: 'ok', label: '成功' },
      error: { tone: 'rust', label: '错误' },
      running: { tone: 'gold', label: '运行中' },
      cancelled: { tone: 'mut', label: '已取消' },
    } as Record<string, { tone: ChipTone; label: string }>
  )[status] || { tone: 'mut', label: status }
}

export function runDuration(startedAt?: string, finishedAt?: string): string {
  if (!startedAt || !finishedAt) return '—'
  const start = new Date(startedAt).getTime()
  const end = new Date(finishedAt).getTime()
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return '—'
  const secs = Math.round((end - start) / 1000)
  if (secs < 60) return `${secs}s`
  const mins = Math.floor(secs / 60)
  const rest = secs % 60
  return `${mins}m ${rest}s`
}

export function formatDateTime(value?: string | null): string {
  if (!value) return '—'
  return String(value).replace('T', ' ').slice(0, 16)
}

export function shortDate(value?: string | null): string {
  if (!value) return '—'
  return String(value).slice(0, 10)
}

export const EVENT_META: Record<string, { label: string; tone: ChipTone }> = {
  discovered: { label: '新增', tone: 'ok' },
  status_changed: { label: '状态', tone: 'gold' },
  verified: { label: '核验', tone: 'info' },
  updated: { label: '更新', tone: 'mut' },
  upstream_removed: { label: '移除', tone: 'rust' },
  upstream_restored: { label: '恢复', tone: 'ok' },
  recheck_failed: { label: '待复核', tone: 'gold' },
}

export const FIELD_LABELS: Record<string, string> = {
  Finance: 'Finance',
  Economics: 'Economics',
  Statistics: 'Statistics',
  Econometrics: 'Econometrics',
  Accounting: 'Accounting',
  Management: 'Management',
  'Finance & Management': 'Finance & Mgmt',
  Extended: 'Extended',
}


export interface FieldTone {
  color: string
  soft: string
  ink: string
}

export const FIELD_TONES: Record<string, FieldTone> = {
  Finance: { color: '#7d9f8d', soft: '#eaf1ed', ink: '#4d6b5b' },
  Economics: { color: '#7a8fab', soft: '#ebeff4', ink: '#4b5f7a' },
  Statistics: { color: '#6f9c98', soft: '#e9f2f1', ink: '#436b67' },
  Econometrics: { color: '#9a7f92', soft: '#f2ecf0', ink: '#654f5d' },
  Accounting: { color: '#a58f61', soft: '#f3eee2', ink: '#6b5933' },
  Management: { color: '#b08a79', soft: '#f3ebe7', ink: '#775344' },
  'Finance & Management': { color: '#91829c', soft: '#efecf2', ink: '#5c4f66' },
  Extended: { color: '#9a9790', soft: '#f0efec', ink: '#5f5d58' },
}

export function fieldTone(field?: string | null): FieldTone {
  return FIELD_TONES[field || ''] || FIELD_TONES.Extended
}
