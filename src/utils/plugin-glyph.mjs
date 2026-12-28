export const PLUGIN_GLYPH_PRESETS = new Set(['pdf', 'excel', 'word', 'ppt', 'outlook', 'wps', 'generic'])

export function pluginGlyphKind(value) {
  const s = String(typeof value === 'object' && value !== null ? (value.packageName || value.label || value.name || '') : (value || '')).toLowerCase()
  if (/outlook/.test(s)) return 'outlook'
  if (/kdocs|wps|kingsoft/.test(s)) return 'wps'
  if (/excel|xlsx|spreadsheet/.test(s)) return 'excel'
  if (/pdf/.test(s)) return 'pdf'
  if (/word|docx/.test(s)) return 'word'
  if (/ppt|powerpoint|slides|deck/.test(s)) return 'ppt'
  return 'generic'
}
