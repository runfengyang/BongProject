<script setup>
defineProps({ name: { type: String, required: true } })
</script>

<template>
  <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <g class="rail-glyph-default">
      <template v-if="name === 'detail'">
        <circle cx="12" cy="12" r="8.3" stroke="currentColor" stroke-width="1.7"/>
        <circle class="rail-i-dot" cx="12" cy="7.9" r="1.35" fill="#2383E2"/>
        <path d="M12 11v5.1" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/>
      </template>
      <template v-else-if="name === 'workbench'">
        <g class="rail-i-back"><rect x="7.1" y="3.7" width="12.2" height="9.2" rx="2.1" stroke="currentColor" stroke-width="1.55" opacity=".42"/></g>
        <rect x="3.8" y="8.1" width="13.7" height="9.6" rx="2.1" stroke="currentColor" stroke-width="1.75"/>
        <path d="M3.8 11.4h13.7" stroke="currentColor" stroke-width="1.35" opacity=".42"/>
        <path d="M6.3 13.9h4.4" stroke="#0F7B6C" stroke-width="1.8" stroke-linecap="round"/>
      </template>
      <template v-else-if="name === 'assets'">
        <path d="M3.8 7.7a2 2 0 0 1 2-2h3.1l1.8 1.8h7.5a2 2 0 0 1 2 2v6.9a2 2 0 0 1-2 2H5.8a2 2 0 0 1-2-2z" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round"/>
        <path class="rail-i-tab" d="M5.4 5.7h3.7l1.7 1.8H5.4z" fill="#B7791F"/>
      </template>
      <template v-else-if="name === 'literature'">
        <path d="M12 6.2C10 4.3 7.2 4.2 4.5 5.2v13.3c2.7-1 5.5-.9 7.5.9 2-1.8 4.8-1.9 7.5-.9V5.2c-2.7-1-5.5-.9-7.5 1Z" stroke="currentColor" stroke-width="1.65" stroke-linejoin="round"/>
        <path d="M12 6.2v13.2" stroke="currentColor" stroke-width="1.4" opacity=".42"/>
        <path class="rail-i-ribbon" d="M14.8 5.4v6.2l1.8-1.3 1.8 1.3V5.4" fill="#A33B3A" stroke="#A33B3A" stroke-width="1.1" stroke-linejoin="round"/>
      </template>
      <template v-else-if="name === 'tasks'">
        <path d="M20 8V5.5A1.5 1.5 0 0 0 18.5 4h-13A1.5 1.5 0 0 0 4 5.5v13A1.5 1.5 0 0 0 5.5 20h6" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" opacity=".38"/>
        <path class="rail-i-check" d="M9 12.2l3 3L20 7" stroke="#B7791F" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
      </template>
      <template v-else-if="name === 'notes'">
        <g class="rail-i-pencil">
          <path d="M5 19l1.2-4.6L16.4 4.2a2 2 0 0 1 2.8 0l.6.6a2 2 0 0 1 0 2.8L9.6 17.8z" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round"/>
          <path d="M15 5.6l3.4 3.4" stroke="currentColor" stroke-width="1.7"/>
          <path d="M5 19l4.6-1.2-3.4-3.4z" fill="#0F7B6C"/>
        </g>
      </template>
      <template v-else-if="name === 'chat'">
        <path class="rail-i-tail" d="M5 19.8c2.8-.5 4.1-1.7 4.7-4.2" stroke="currentColor" stroke-width="1.65" stroke-linecap="round"/>
        <path class="rail-i-spark" d="M13 3.4l1.8 5.2 5.2 1.8-5.2 1.8-1.8 5.2-1.8-5.2-5.2-1.8 5.2-1.8z" fill="#2383E2"/>
      </template>
    </g>

    <g class="rail-glyph-paper">
      <template v-if="name === 'detail'">
        <circle cx="12" cy="12" r="8.3" stroke="currentColor" stroke-width="1.8"/>
        <circle class="rail-i-knot" cx="12" cy="8.2" r="1.45" fill="#a33b3a"/>
        <path d="M12 11.5v5" stroke="#a33b3a" stroke-width="2" stroke-linecap="round"/>
      </template>
      <template v-else-if="name === 'workbench'">
        <rect x="3.8" y="3.8" width="7.2" height="7.2" rx="1.6" stroke="currentColor" stroke-width="1.75"/>
        <rect x="13" y="3.8" width="7.2" height="4.8" rx="1.5" stroke="currentColor" stroke-width="1.75" opacity=".5"/>
        <rect x="3.8" y="13" width="7.2" height="7.2" rx="1.6" stroke="currentColor" stroke-width="1.75" opacity=".5"/>
        <rect class="rail-i-pane" x="13" y="10.6" width="7.2" height="9.6" rx="1.6" fill="#a33b3a"/>
      </template>
      <template v-else-if="name === 'assets'">
        <path d="M3.7 7.5a2 2 0 0 1 2-2h3l1.8 1.8h7.8a2 2 0 0 1 2 2v7.2a2 2 0 0 1-2 2H5.7a2 2 0 0 1-2-2z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>
        <rect class="rail-i-label" x="6.4" y="11.1" width="7.2" height="2.2" rx="1.1" fill="#a33b3a"/>
      </template>
      <template v-else-if="name === 'literature'">
        <path d="M12 6.3C10.1 4.5 7.3 4.3 4.4 5.2v13c2.9-1 5.7-.8 7.6 1 1.9-1.8 4.7-2 7.6-1v-13c-2.9-.9-5.7-.7-7.6 1.1Z" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round"/>
        <path d="M12 6.3v12.9" stroke="currentColor" stroke-width="1.35" opacity=".4"/>
        <path class="rail-i-ribbon" d="M15 5.9v5.3l1.6-1.2 1.6 1.2V5.9z" fill="#a33b3a"/>
      </template>
      <template v-else-if="name === 'tasks'">
        <rect x="4" y="4" width="16" height="16" rx="2.4" stroke="currentColor" stroke-width="1.8"/>
        <path class="rail-i-check" d="M8 12.2l2.7 2.7L16.6 8.2" stroke="#a33b3a" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
      </template>
      <template v-else-if="name === 'notes'">
        <path d="M5 19l1.2-4.6L16.4 4.2a2 2 0 0 1 2.8 0l.6.6a2 2 0 0 1 0 2.8L9.6 17.8z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>
        <path d="M15 5.6l3.4 3.4" stroke="currentColor" stroke-width="1.6"/>
        <path class="rail-i-nib" d="M5 19l4.6-1.2-3.4-3.4z" fill="#a33b3a"/>
      </template>
      <template v-else-if="name === 'chat'">
        <path d="M5.6 4.6h12.8a2.2 2.2 0 0 1 2.2 2.2v6a2.2 2.2 0 0 1-2.2 2.2H10l-4.4 3.6v-3.6a2.2 2.2 0 0 1-2.2-2.2V6.8a2.2 2.2 0 0 1 2.2-2.2Z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>
        <circle cx="8.3" cy="9.8" r="1.05" fill="currentColor" opacity=".45"/>
        <circle class="rail-i-seal" cx="12" cy="9.8" r="1.3" fill="#a33b3a"/>
        <circle cx="15.7" cy="9.8" r="1.05" fill="currentColor" opacity=".45"/>
      </template>
    </g>
  </svg>
</template>
