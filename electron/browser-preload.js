const { ipcRenderer } = require('electron')

if (window.top === window) {
  let autofillAttempts = 0
  let autofillDone = false
  let lastLookupUrl = ''

  function isVisible(input) {
    if (!input || input.disabled || input.readOnly) return false
    const rect = input.getBoundingClientRect()
    if (rect.width === 0 && rect.height === 0) return false
    const style = window.getComputedStyle(input)
    return style.visibility !== 'hidden' && style.display !== 'none'
  }

  function passwordFields() {
    return Array.from(document.querySelectorAll('input[type="password"]')).filter(isVisible)
  }

  function usernameFieldFor(password) {
    const form = password.form || password.closest('form')
    const scope = form || document
    const candidates = Array.from(scope.querySelectorAll('input')).filter(input => {
      if (input === password || !isVisible(input)) return false
      const type = String(input.getAttribute('type') || 'text').toLowerCase()
      if (!['text', 'email', 'tel', 'username'].includes(type)) return false
      const autocomplete = String(input.getAttribute('autocomplete') || '').toLowerCase()
      if (/new-password/.test(autocomplete)) return false
      return true
    })
    const named = candidates.find(input => /user|email|login|account|phone|mobile|mail/i.test(`${input.name || ''} ${input.id || ''} ${input.getAttribute('autocomplete') || ''} ${input.placeholder || ''}`))
    if (named) return named
    return candidates[0] || null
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
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
  }

  function origin() {
    try {
      if (!['http:', 'https:'].includes(location.protocol)) return ''
      if (location.protocol === 'http:' && !['localhost', '127.0.0.1', '::1'].includes(location.hostname)) return ''
      return location.origin
    } catch { return '' }
  }

  async function tryAutofill() {
    if (autofillDone) return
    const originValue = origin()
    if (!originValue) return
    if (passwordFields().length === 0) return
    if (location.href === lastLookupUrl) return
    lastLookupUrl = location.href
    let credential = null
    try { credential = await ipcRenderer.invoke('browser-password:lookup', { origin: originValue }) } catch { credential = null }
    if (!credential || !credential.password) return
    const password = passwordFields().find(field => !field.value) || passwordFields()[0]
    if (!password) return
    if (!password.value) setNativeValue(password, credential.password)
    const username = usernameFieldFor(password)
    if (username && credential.username && !String(username.value || '').trim()) setNativeValue(username, credential.username)
    autofillDone = true
  }

  function scheduleAutofill() {
    tryAutofill()
    if (autofillDone || autofillAttempts > 24) return
    autofillAttempts += 1
    window.setTimeout(scheduleAutofill, 400)
  }

  function captureCredentials() {
    if (window.top !== window) return
    const originValue = origin()
    if (!originValue) return
    const password = passwordFields().find(field => field.value)
    if (!password) return
    const username = usernameFieldFor(password)
    ipcRenderer.send('browser-password:capture', {
      origin: originValue,
      username: username ? String(username.value || '').trim() : '',
      password: String(password.value || '')
    })
  }

  document.addEventListener('submit', () => { window.setTimeout(captureCredentials, 0) }, true)
  document.addEventListener('click', event => {
    const target = event.target instanceof Element ? event.target.closest('button, input[type="submit"], [role="button"]') : null
    if (!target) return
    if (passwordFields().some(field => field.value)) window.setTimeout(captureCredentials, 120)
  }, true)
  document.addEventListener('keydown', event => {
    if (event.key !== 'Enter') return
    if (passwordFields().some(field => field.value)) window.setTimeout(captureCredentials, 120)
  }, true)

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', scheduleAutofill, { once: true })
  else scheduleAutofill()
  window.addEventListener('load', () => { window.setTimeout(tryAutofill, 300) }, { once: true })
}
