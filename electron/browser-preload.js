const { ipcRenderer } = require('electron')

if (window.top === window) {
  let rememberedUsername = ''
  let lastFocusNotifyAt = 0

  function isVisible(input) {
    if (!input || input.disabled) return false
    const rect = input.getBoundingClientRect()
    if (rect.width === 0 && rect.height === 0) return false
    const style = window.getComputedStyle(input)
    return style.visibility !== 'hidden' && style.display !== 'none'
  }

  function passwordFields() {
    return Array.from(new Set(document.querySelectorAll('input[type="password"], input[autocomplete="current-password"]'))).filter(isVisible)
  }

  function inputType(input) {
    return String(input.getAttribute('type') || 'text').toLowerCase()
  }

  function isUsernameCandidate(input, { allowHidden = false } = {}) {
    if (!(input instanceof HTMLInputElement) || input.disabled || input.readOnly && !input.value) return false
    const type = inputType(input)
    if (!['text', 'email', 'tel', 'username'].includes(type)) return false
    const autocomplete = String(input.getAttribute('autocomplete') || '').toLowerCase()
    if (/new-password/.test(autocomplete)) return false
    if (!allowHidden && !isVisible(input)) return false
    return true
  }

  function usernameLabel(input) {
    return `${input.name || ''} ${input.id || ''} ${input.getAttribute('autocomplete') || ''} ${input.placeholder || ''} ${input.getAttribute('aria-label') || ''}`
  }

  function isNamedUsername(input) {
    return String(input.getAttribute('autocomplete') || '').toLowerCase() === 'username' || /user|email|login|account|phone|mobile|mail/i.test(usernameLabel(input))
  }

  function usernameFieldFor(password, extraTarget = null) {
    const forms = []
    if (extraTarget instanceof HTMLInputElement && extraTarget !== password && isUsernameCandidate(extraTarget, { allowHidden: true })) forms.push(extraTarget)
    const scope = password?.form || password?.closest?.('form') || null
    const collect = root => root ? Array.from(root.querySelectorAll('input')).filter(input => input !== password && isUsernameCandidate(input, { allowHidden: true })) : []
    const candidates = [...forms, ...collect(scope)]
    if (!candidates.length) candidates.push(...collect(document))

    const scored = candidates.map(input => {
      const value = String(input.value || '').trim()
      const visible = isVisible(input)
      const named = isNamedUsername(input)
      let score = 0
      if (visible && value) score = named ? 50 : 40
      else if (!visible && value && (named || input.readOnly)) score = 30
      else if (visible && !value) score = named ? 20 : 10
      return { input, score }
    }).filter(item => item.score > 0)
    scored.sort((a, b) => b.score - a.score)
    return scored[0]?.input || null
  }

  function setNativeValue(input, value) {
    try {
      const proto = Object.getPrototypeOf(input)
      const descriptor = Object.getOwnPropertyDescriptor(proto, 'value')
      if (descriptor?.set) descriptor.set.call(input, value)
      else input.value = value
    } catch {
      input.value = value
    }
    input.dispatchEvent(new Event('input', { bubbles: true, composed: true }))
    input.dispatchEvent(new Event('change', { bubbles: true, composed: true }))
  }

  function origin() {
    try {
      if (!['http:', 'https:'].includes(location.protocol)) return ''
      if (location.protocol === 'http:' && !['localhost', '127.0.0.1', '::1'].includes(location.hostname)) return ''
      return location.origin
    } catch { return '' }
  }

  const LOGIN_TEXT_RE = /log\s*in|sign\s*in|signin|login|登录|登入|登陆|提交|下一步|继续|continue|next|verify|验证/i
  const EYE_TOGGLE_RE = /show\s*password|hide\s*password|显示密码|隐藏密码|toggle[-_ ]?password|password[-_ ]?toggle/i

  function looksLikeLoginControl(target) {
    const el = target instanceof Element ? target.closest('button, input[type="submit"], input[type="button"], a, [role="button"]') : null
    if (!el) return null
    const cls = String(el.getAttribute('class') || '') + ' ' + String(el.id || '')
    const label = `${el.textContent || ''} ${el.value || ''} ${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''}`
    if (EYE_TOGGLE_RE.test(label) || EYE_TOGGLE_RE.test(cls)) return null
    const type = (el.getAttribute('type') || '').toLowerCase()
    const tag = el.tagName.toLowerCase()
    const text = String(el.textContent || el.value || '').trim()
    if ((tag === 'button' && type === 'button') || type === 'button' || tag === 'a' || el.getAttribute('role') === 'button') {
      if (!LOGIN_TEXT_RE.test(label)) return null
      return el
    }
    if (!text && !label.trim()) return null
    if (tag === 'button') {
      const form = el.form || el.closest('form')
      if (form && !form.querySelector('input[type="password"]') && !LOGIN_TEXT_RE.test(label)) return null
    }
    return el
  }

  // 同步快照：必须在事件当前回合读完 password/username，绝不放进 setTimeout 后再读 DOM（跳转/清空后就读不到）。
  function captureSnapshot(reason, el) {
    const originValue = origin()
    if (!originValue) return
    const pw = el instanceof HTMLInputElement && (el.type === 'password' || el.getAttribute('autocomplete') === 'current-password')
      ? el
      : (passwordFields().find(field => field.value) || passwordFields()[0] || null)
    const password = pw ? String(pw.value || '') : ''
    const userEl = usernameFieldFor(pw, el)
    let username = userEl ? String(userEl.value || '').trim() : ''
    if (!username && el instanceof HTMLInputElement && isUsernameCandidate(el, { allowHidden: true })) username = String(el.value || '').trim()
    if (!username) username = rememberedUsername
    if (username) rememberedUsername = username
    try {
      ipcRenderer.send('browser-password:candidate', {
        origin: originValue,
        username,
        password,
        reason,
        href: location.href
      })
    } catch { /* IPC 通道不可用时忽略 */ }
  }

  document.addEventListener('submit', event => {
    captureSnapshot('submit', event.target)
  }, true)

  document.addEventListener('click', event => {
    const control = looksLikeLoginControl(event.target)
    if (control) captureSnapshot('click', control)
  }, true)

  document.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return
    const target = event.target
    if (!(target instanceof HTMLInputElement)) return
    if (!['text', 'email', 'tel', 'username', 'password'].includes(inputType(target))) return
    captureSnapshot('enter', target)
  }, true)

  document.addEventListener('input', event => {
    const target = event.target
    if (target instanceof HTMLInputElement && isUsernameCandidate(target) && String(target.value || '').trim()) {
      rememberedUsername = String(target.value).trim()
    }
  }, true)

  document.addEventListener('focusin', event => {
    const target = event.target
    if (!(target instanceof HTMLInputElement) || !isVisible(target)) return
    const isPw = target.type === 'password' || target.getAttribute('autocomplete') === 'current-password'
    const isUser = !isPw && isUsernameCandidate(target) && isNamedUsername(target)
    if (!isPw && !isUser) return
    const now = Date.now()
    if (now - lastFocusNotifyAt < 350) return
    lastFocusNotifyAt = now
    const originValue = origin()
    if (!originValue) return
    try { ipcRenderer.send('browser-password:field-focus', { origin: originValue }) } catch { /* ignore */ }
  }, true)

  function fillCredential(cred, attempt = 0) {
    if (!cred || !cred.password) return
    const fields = passwordFields()
    const target = fields.find(el => el === document.activeElement) || fields.find(el => !el.value) || fields[0] || null
    if (!target) {
      if (attempt < 10) window.setTimeout(() => fillCredential(cred, attempt + 1), 200)
      return
    }
    if (cred.username) {
      const user = usernameFieldFor(target)
      if (user) setNativeValue(user, String(cred.username))
    }
    setNativeValue(target, String(cred.password))
  }

  ipcRenderer.on('browser-password:fill', (_event, cred) => {
    fillCredential(cred, 0)
  })
}
