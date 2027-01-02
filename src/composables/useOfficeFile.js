export function bytesFromBase64(value) {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

export function base64FromBytes(bytes) {
  let binary = ''
  const chunk = 0x8000
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk))
  }
  return btoa(binary)
}

export function cleanFileError(failure) {
  return String(failure?.message || failure).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '').slice(0, 300)
}

export function useOfficeStorage(projectId, file, fileName, options = {}) {
  const detail = { projectId, fileKey: String(options.fileKey || ''), paneKey: String(options.paneKey || 'main') }
  return {
    save: async bytes => {
      window.dispatchEvent(new CustomEvent('bp:workbench-file-saved', { detail: { ...detail, pending: true } }))
      await window.electronAPI.writeWorkbenchFile(projectId, { type: file.type, assetId: file.assetId, itemId: file.itemId, attachmentId: file.attachmentId, path: file.path }, base64FromBytes(bytes))
      window.dispatchEvent(new CustomEvent('bp:workbench-file-saved', { detail }))
      return { fileName }
    }
  }
}

// ooxml 编辑器的标题栏 / 功能区尺寸写死在 shadow root 内（--office-* token 只覆盖了一部分），
// 工作台里 860px 高的面板装不下 40 + 145px 的原生 chrome，所以用一份紧凑样式覆盖。
export const DOCX_COMPACT_CSS = `
.dve-titlebar { --office-title-bar-height: 32px !important; }
.dve-ribbon { --office-ribbon-tab-height: 30px !important; --office-font-size: 12px !important; }
.dve-status { --office-status-bar-height: 24px !important; }
.ribbon-panel { height: 86px !important; padding: 4px 8px 2px !important; gap: 2px !important; }
.ribbon-group { padding: 2px 8px 16px 2px !important; gap: 2px !important; }
.ribbon-group::after { font-size: 9.5px !important; bottom: 1px !important; }
.ribbon-group button { height: 24px !important; font-size: 12px !important; padding: 0 3px !important; }
.ribbon-group button.ribbon-small { width: 24px !important; min-width: 24px !important; height: 24px !important; }
.ribbon-group select { height: 24px !important; font-size: 11.5px !important; padding: 0 5px !important; }
.ribbon-combo { height: 24px !important; }
.ribbon-combo input { font-size: 11.5px !important; }
.ribbon-combo-caret { height: 100% !important; }
.ribbon-group .ribbon-command-split { height: 24px !important; }
.ribbon-stack { gap: 1px !important; }
.ribbon-group .ribbon-stack > button, .ribbon-group .ribbon-stack .ribbon-small, .ribbon-group .ribbon-stack button.ribbon-inline { height: 20px !important; }
.ribbon-group .ribbon-split-inline:not(.ribbon-command-split) { height: 20px !important; }
.ribbon-group .ribbon-split-inline:not(.ribbon-command-split) button.ribbon-inline { height: 20px !important; }
.ribbon-group button.ribbon-inline { font-size: 11.5px !important; }
.ribbon-menu-compact { height: 24px !important; }
.ribbon-menu-inline { height: 20px !important; }
.ribbon-group button.ribbon-large { width: 54px !important; height: 52px !important; min-height: 52px !important; padding: 3px 2px 1px !important; font-size: 10.5px !important; gap: 2px !important; }
.ribbon-panel[data-panel='Home'] .ribbon-group[data-label='Clipboard'] button.ribbon-large:not(.ribbon-overflow-button) { width: 54px !important; }
.ribbon-group .ribbon-command-split-large .ribbon-large { height: 44px !important; min-height: 44px !important; }
.ribbon-command-split-large .ribbon-menu.ribbon-menu-caret { height: 14px !important; font-size: 10px !important; }
.ribbon-menu:not(.ribbon-menu-compact, .ribbon-menu-caret, .ribbon-menu-inline, .dve-table-inline-menu) { height: 54px !important; font-size: 10.5px !important; }
.ribbon-large > svg, .ribbon-menu > svg { width: 22px !important; height: 22px !important; }
.ribbon-gallery { height: 54px !important; }
.ribbon-group .ribbon-gallery .style-tile { height: 46px !important; }
.ribbon-group .ribbon-launcher { width: 13px !important; min-width: 13px !important; height: 13px !important; }
`

export const XLSX_COMPACT_CSS = `
.xve-titlebar { --office-title-bar-height: 32px !important; }
.xve-ribbon { --office-ribbon-tab-height: 30px !important; --office-font-size: 12px !important; }
.xve-status { --office-status-bar-height: 24px !important; }
.ribbon-panel { height: 86px !important; padding: 4px 8px 2px !important; gap: 2px !important; }
.ribbon-group { padding: 2px 8px 16px 2px !important; gap: 2px !important; }
.ribbon-group::after { font-size: 9.5px !important; bottom: 1px !important; }
.ribbon-group button { height: 24px !important; font-size: 11.5px !important; padding: 0 3px !important; }
.ribbon-group button.ribbon-small { height: 21px !important; }
.ribbon-group button.ribbon-large { height: 58px !important; min-width: 44px !important; padding: 2px 3px 1px !important; font-size: 10.5px !important; gap: 1px !important; }
.ribbon-group button.ribbon-large > svg { width: 22px !important; height: 22px !important; }
.ribbon-group .ribbon-split-large { height: 58px !important; }
.ribbon-group .ribbon-split-large > .ribbon-large { height: 30px !important; }
.ribbon-group .ribbon-split-large > .ribbon-caret { height: 28px !important; font-size: 10.5px !important; }
.ribbon-group .ribbon-split-large > .ribbon-caret > svg { width: 12px !important; height: 12px !important; }
.xve-ribbon-gallery[data-office-gallery] .trigger { height: 58px !important; font-size: 10.5px !important; }
.xve-ribbon-gallery[data-office-gallery] .trigger > svg { width: 22px !important; height: 22px !important; }
.ribbon-combo { height: 22px !important; }
.ribbon-combo input { font-size: 11.5px !important; }
.ribbon-group select.ribbon-select { height: 22px !important; font-size: 11.5px !important; }
.ribbon-group .ribbon-command-split { height: 24px !important; }
.ribbon-group button.ribbon-inline { font-size: 11.5px !important; }
.ribbon-combo-caret { height: 100% !important; }
.ribbon-stack { gap: 1px !important; }
.ribbon-group .ribbon-stack > button, .ribbon-group .ribbon-stack .ribbon-small, .ribbon-group .ribbon-stack button.ribbon-inline { height: 21px !important; }
.ribbon-group .ribbon-split-inline:not(.ribbon-command-split) { height: 21px !important; }
.ribbon-group .ribbon-split-inline:not(.ribbon-command-split) button.ribbon-inline { height: 21px !important; }
.ribbon-gallery-preview { height: 28px !important; line-height: 28px !important; }
.ribbon-group .ribbon-launcher { width: 13px !important; min-width: 13px !important; height: 13px !important; }
`

export function installShadowStyle(host, id, css) {
  const root = host?.shadowRoot
  if (!root) return false
  let style = root.querySelector(`style[data-bp-chrome="${id}"]`)
  if (!style) {
    style = document.createElement('style')
    style.dataset.bpChrome = id
    root.appendChild(style)
  }
  if (style.textContent !== css) style.textContent = css
  return true
}

// 编辑器自定义元素挂载后 shadow root 才可写；短时间内轮询到成功为止，返回取消函数。
export function applyEditorChrome(getHost, id, css, timeout = 6000) {
  let stopped = false
  const started = performance.now()
  const tick = () => {
    if (stopped) return
    const host = getHost()
    if (host && installShadowStyle(host, id, css)) return
    if (performance.now() - started > timeout) return
    requestAnimationFrame(tick)
  }
  tick()
  return () => { stopped = true }
}
