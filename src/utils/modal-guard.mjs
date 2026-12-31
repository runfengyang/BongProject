export const MODAL_NATIVE_SELECTOR = 'dialog[open], [role="dialog"][aria-modal="true"], .bm-modal-overlay.show'

// 原生 WebContentsView 位于 renderer DOM 之上，任何模态弹窗打开时都必须暂时让位。
export function hasBlockingModal(doc) {
  if (!doc || !doc.documentElement) return false
  const view = doc.defaultView || globalThis
  for (const el of doc.querySelectorAll(MODAL_NATIVE_SELECTOR)) {
    if (!el || typeof el.getClientRects !== 'function') continue
    if (!el.getClientRects().length) continue
    if (typeof view?.getComputedStyle === 'function' && view.getComputedStyle(el).visibility === 'hidden') continue
    return true
  }
  return false
}

// 立即进入隐藏态；恢复前延迟一小段，避免「关 A 弹窗立刻开 B 弹窗」之间原生网页闪一下。
export function createModalGuard({ doc, onChange, restoreDelay = 160 } = {}) {
  let rafId = null
  let restoreTimer = null
  let current = false
  let stopped = false
  let observer = null

  const apply = next => {
    if (next === current) return
    current = next
    onChange?.(current)
  }

  const evaluate = () => {
    rafId = null
    if (stopped || !doc) return
    if (hasBlockingModal(doc)) {
      if (restoreTimer !== null) { clearTimeout(restoreTimer); restoreTimer = null }
      apply(true)
      return
    }
    if (current && restoreTimer === null) {
      restoreTimer = setTimeout(() => {
        restoreTimer = null
        if (!stopped && !hasBlockingModal(doc)) apply(false)
      }, restoreDelay)
    }
  }

  const schedule = () => {
    if (stopped || rafId !== null) return
    rafId = setTimeout(evaluate, 0)
  }

  return {
    start() {
      if (observer || stopped || !doc?.documentElement) return
      evaluate()
      const MutationObserverImpl = doc.defaultView?.MutationObserver || globalThis.MutationObserver
      if (MutationObserverImpl) {
        observer = new MutationObserverImpl(schedule)
        observer.observe(doc.documentElement, {
          subtree: true,
          childList: true,
          attributes: true,
          attributeFilter: ['open', 'class', 'style', 'aria-modal']
        })
      }
      doc.addEventListener?.('close', schedule, true)
      doc.addEventListener?.('cancel', schedule, true)
    },
    evaluate,
    stop() {
      stopped = true
      if (observer) { observer.disconnect(); observer = null }
      if (rafId !== null) { clearTimeout(rafId); rafId = null }
      if (restoreTimer !== null) { clearTimeout(restoreTimer); restoreTimer = null }
      doc?.removeEventListener?.('close', schedule, true)
      doc?.removeEventListener?.('cancel', schedule, true)
    }
  }
}
