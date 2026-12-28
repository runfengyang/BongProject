export const platform = typeof window !== 'undefined' ? ((window.electronAPI?.hub?.platform || (/Mac/i.test(navigator.userAgent || '') ? 'darwin' : ''))) : ''
export const isMac = platform === 'darwin'
