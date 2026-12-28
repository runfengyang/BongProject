<script setup>
import { computed } from 'vue'
import outlookIconUrl from '../../assets/plugins/outlook.png'
import wpsIconUrl from '../../assets/plugins/wps.png'
import { PLUGIN_GLYPH_PRESETS } from '../../utils/plugin-glyph.mjs'

const props = defineProps({
  kind: { type: String, default: 'generic' },
  icon: { type: String, default: '' },
  size: { type: Number, default: 24 }
})

const customIcon = computed(() => String(props.icon || '').trim())
const isImageIcon = computed(() => customIcon.value.startsWith('data:image/'))
const presetKind = computed(() => {
  if (!customIcon.value || isImageIcon.value) return ''
  const lower = customIcon.value.toLowerCase()
  return PLUGIN_GLYPH_PRESETS.has(lower) ? lower : ''
})
const effectiveKind = computed(() => presetKind.value || props.kind)
const emojiIcon = computed(() => (customIcon.value && !isImageIcon.value && !presetKind.value ? customIcon.value : ''))
</script>

<template>
  <img v-if="isImageIcon" class="bp-plugin-glyph bp-plugin-glyph-img" :src="customIcon" :style="{ width: size + 'px', height: size + 'px' }" alt="" />
  <span v-else-if="emojiIcon" class="bp-plugin-glyph bp-plugin-glyph-emoji" :style="{ width: size + 'px', height: size + 'px', fontSize: Math.round(size * 0.72) + 'px' }" aria-hidden="true">{{ emojiIcon }}</span>
  <img v-else-if="effectiveKind === 'outlook' || effectiveKind === 'wps'" class="bp-plugin-glyph bp-plugin-glyph-img" :src="effectiveKind === 'outlook' ? outlookIconUrl : wpsIconUrl" :style="{ width: size + 'px', height: size + 'px' }" alt="" />
  <svg v-else class="bp-plugin-glyph" :width="size" :height="size" viewBox="0 0 32 32" fill="none" aria-hidden="true">
    <template v-if="effectiveKind === 'pdf'">
      <rect width="32" height="32" rx="8" fill="#fdece8" />
      <path d="M10 6.5h8l4.5 4.5v13a1.5 1.5 0 0 1-1.5 1.5H10a1.5 1.5 0 0 1-1.5-1.5V8a1.5 1.5 0 0 1 1.5-1.5z" fill="#fff" stroke="#f7d5ce" stroke-width=".7"/>
      <path d="M18 6.5V11h4.5z" fill="#f26b5e" />
      <text x="15.5" y="21.2" text-anchor="middle" font-family="system-ui, -apple-system, sans-serif" font-size="6.4" font-weight="800" fill="#e25346">PDF</text>
    </template>
    <template v-else-if="effectiveKind === 'excel'">
      <rect width="32" height="32" rx="8" fill="#e4f6ec" />
      <path d="M10 6.5h8l4.5 4.5v13a1.5 1.5 0 0 1-1.5 1.5H10a1.5 1.5 0 0 1-1.5-1.5V8a1.5 1.5 0 0 1 1.5-1.5z" fill="#fff" stroke="#c9edd9" stroke-width=".7"/>
      <path d="M18 6.5V11h4.5z" fill="#24b86a" />
      <rect x="10.4" y="13.8" width="10.8" height="9.4" rx="1.2" fill="#d8f5e5" stroke="#27b569" stroke-width="1" />
      <path d="M13.9 13.8v9.4M17.6 13.8v9.4M10.4 17h10.8M10.4 20.2h10.8" stroke="#27b569" stroke-width=".85" />
    </template>
    <template v-else-if="effectiveKind === 'word'">
      <rect width="32" height="32" rx="8" fill="#e7f1fd" />
      <path d="M10 6.5h8l4.5 4.5v13a1.5 1.5 0 0 1-1.5 1.5H10a1.5 1.5 0 0 1-1.5-1.5V8a1.5 1.5 0 0 1 1.5-1.5z" fill="#fff" stroke="#cfe3fa" stroke-width=".7"/>
      <path d="M18 6.5V11h4.5z" fill="#4b8df8" />
      <rect x="10.6" y="14.2" width="10.4" height="1.9" rx=".95" fill="#4b8df8" />
      <rect x="10.6" y="17.5" width="8.2" height="1.9" rx=".95" fill="#4b8df8" />
      <rect x="10.6" y="20.8" width="9.2" height="1.9" rx=".95" fill="#4b8df8" />
    </template>
    <template v-else-if="effectiveKind === 'ppt'">
      <rect width="32" height="32" rx="8" fill="#fff0e4" />
      <path d="M10 6.5h8l4.5 4.5v13a1.5 1.5 0 0 1-1.5 1.5H10a1.5 1.5 0 0 1-1.5-1.5V8a1.5 1.5 0 0 1 1.5-1.5z" fill="#fff" stroke="#f9d9c4" stroke-width=".7"/>
      <path d="M18 6.5V11h4.5z" fill="#f27a2e" />
      <rect x="10" y="13.8" width="11.5" height="8.4" rx="1.3" fill="#ffe5d2" stroke="#f27a2e" stroke-width="1" />
      <path d="M12 20h2M15 18h2M18 15.8h1.2" stroke="#f27a2e" stroke-width="1.35" stroke-linecap="round" />
    </template>
    <template v-else>
      <rect width="32" height="32" rx="8" class="bp-plugin-glyph-generic-bg" />
      <path d="M13.2 7.5h4.6v3.1a1.7 1.7 0 0 0 3.4 0V7.5h3.3v4.5h-3.1a1.7 1.7 0 0 0 0 3.4h3.1v4.5h-4.5v-3.1a1.7 1.7 0 0 0-3.4 0v3.1H9.5v-4.5h3.1a1.7 1.7 0 0 0 0-3.4H9.5V7.5h3.7z" transform="translate(1.5 2.5) scale(.92)" class="bp-plugin-glyph-generic-icon" />
    </template>
  </svg>
</template>

<style scoped>
.bp-plugin-glyph { display: block; flex: none; }
.bp-plugin-glyph-img { object-fit: contain; border-radius: 4px; }
.bp-plugin-glyph-emoji { display: inline-grid; place-items: center; line-height: 1; border-radius: 8px; background: color-mix(in srgb, var(--bm-primary) 8%, var(--bm-bg-card, #fff)); }
.bp-plugin-glyph-generic-bg { fill: color-mix(in srgb, var(--bm-primary) 10%, #ffffff); }
.bp-plugin-glyph-generic-icon { fill: none; stroke: var(--bm-primary); stroke-width: 1.8; stroke-linejoin: round; }
</style>
