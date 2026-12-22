<script setup>
defineOptions({ name: 'BookmarkMenuItem' })
defineProps({
  node: { type: Object, required: true }
})
defineEmits(['open', 'context'])

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, '') } catch { return '' }
}
function faviconStyle(node) {
  const host = hostOf(node?.url || '')
  let hash = 0
  for (let i = 0; i < host.length; i++) hash = (hash * 31 + host.charCodeAt(i)) >>> 0
  const hue = [210, 4, 142, 262, 24, 188, 332, 96][hash % 8]
  return { background: `hsl(${hue} 62% 52%)` }
}
function faviconLetter(node) {
  const host = hostOf(node?.url || '')
  return (host || node?.name || '?').slice(0, 1).toUpperCase()
}
</script>

<template>
  <div v-if="node.type === 'folder'" class="wb-bm-folder">
    <button type="button" class="wb-bm-menu-row is-folder" role="menuitem">
      <svg class="wb-bm-folder-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/></svg>
      <span class="wb-bm-menu-name">{{ node.name || '文件夹' }}</span>
      <svg class="wb-bm-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>
    </button>
    <div class="wb-bm-submenu" role="menu">
      <template v-for="(child, index) in node.children || []" :key="`${index}:${child.url || child.name}`">
        <button v-if="!child" type="button" class="wb-bm-menu-row is-disabled" disabled></button>
        <BookmarkMenuItem v-else :node="child" @open="$emit('open', $event)" @context="(item, event) => $emit('context', item, event)" />
      </template>
      <p v-if="!(node.children || []).length" class="wb-bm-menu-empty">空文件夹</p>
    </div>
  </div>
  <button v-else type="button" class="wb-bm-menu-row is-url" role="menuitem" :title="node.url" @click.stop="$emit('open', node)" @contextmenu.prevent.stop="$emit('context', node, $event)">
    <span class="wb-bm-favicon" :style="faviconStyle(node)" aria-hidden="true">{{ faviconLetter(node) }}</span>
    <span class="wb-bm-menu-name">{{ node.name || hostOf(node.url) }}</span>
  </button>
</template>
