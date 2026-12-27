// The TeXCraft editor is a native WebContentsView above the renderer DOM: renderer menus that
// open over it (the rail's context menus) would be covered. Hide it while such a menu is open,
// then ask LatexView to sync it back when the menu closes.
export function hideLatexNative(projectId) {
  if (!projectId) return
  window.electronAPI?.texcraft?.hide?.({ projectId: Number(projectId) }).catch(() => {})
}

export function resumeLatexNative() {
  window.dispatchEvent(new Event('bp:latex-native-resume'))
}
