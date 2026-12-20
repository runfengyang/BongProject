type EventHandler = (event: { payload: any }) => void
export type UnlistenFn = () => void

const listeners = new Map<string, Set<EventHandler>>()
let subscribed = false

function ensureSubscribed() {
  if (subscribed) return
  subscribed = true
  window.electronAPI.paperWatch.onEvent((message: any) => {
    const handlers = listeners.get(message?.event)
    if (!handlers) return
    for (const handler of [...handlers]) handler({ payload: message.payload })
  })
}

export async function listen(name: string, handler: EventHandler): Promise<UnlistenFn> {
  ensureSubscribed()
  let handlers = listeners.get(name)
  if (!handlers) {
    handlers = new Set()
    listeners.set(name, handlers)
  }
  handlers.add(handler)
  return () => { handlers?.delete(handler) }
}

const DEFAULT_MODELS_KEY = 'bong:kimi:default-models'

function readChatDefaultModels(): string {
  try {
    return localStorage.getItem(DEFAULT_MODELS_KEY) || ''
  } catch {
    return ''
  }
}

export async function syncAiConfig(): Promise<any> {
  try {
    return await window.electronAPI.paperWatch.syncAi({ defaultModels: readChatDefaultModels() })
  } catch (error: any) {
    return { ok: false, error: String(error?.message || error) }
  }
}

export async function invoke<T = any>(command: string, args?: Record<string, any>): Promise<T> {
  if (command === 'ai_review_candidate' || command === 'ai_test') {
    const result = await syncAiConfig()
    if (!result?.ok) throw new Error(result?.error || '无法继承 AI 对话默认模型')
  }
  return window.electronAPI.paperWatch.invoke(command, args || {})
}

export function open(options?: Record<string, any>): Promise<any> {
  return window.electronAPI.paperWatch.openDialog(options || {})
}

export function save(options?: Record<string, any>): Promise<any> {
  return window.electronAPI.paperWatch.saveDialog(options || {})
}

export function openUrl(url: string): Promise<any> {
  return window.electronAPI.paperWatch.openExternal(url)
}

export function openPath(target: string): Promise<any> {
  return window.electronAPI.paperWatch.openPath(target)
}
