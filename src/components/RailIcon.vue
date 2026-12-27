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
      <template v-else-if="name === 'latex'">
        <g class="rail-i-bloom">
          <path class="rail-i-bloom-rotor" d="M21.25 12C21.25 12.38 21.03 12.82 20.74 13.15C20.44 13.48 19.91 13.77 19.49 14.01C19.06 14.24 18.53 14.37 18.18 14.56C17.83 14.75 17.56 14.87 17.41 15.12C17.27 15.38 17.3 15.68 17.31 16.07C17.32 16.46 17.47 16.99 17.48 17.48C17.49 17.97 17.51 18.57 17.36 18.99C17.22 19.41 16.96 19.82 16.62 20.01C16.29 20.2 15.81 20.23 15.37 20.14C14.94 20.05 14.42 19.74 14.01 19.49C13.59 19.23 13.21 18.84 12.87 18.63C12.54 18.43 12.29 18.25 12 18.25C11.71 18.25 11.46 18.43 11.13 18.63C10.79 18.84 10.41 19.23 9.99 19.49C9.58 19.74 9.06 20.05 8.63 20.14C8.19 20.23 7.71 20.2 7.38 20.01C7.04 19.82 6.78 19.41 6.64 18.99C6.49 18.57 6.51 17.97 6.52 17.48C6.53 16.99 6.68 16.46 6.69 16.07C6.7 15.68 6.73 15.38 6.59 15.12C6.44 14.87 6.17 14.75 5.82 14.56C5.47 14.37 4.94 14.24 4.51 14.01C4.09 13.77 3.56 13.48 3.26 13.15C2.97 12.82 2.75 12.38 2.75 12C2.75 11.62 2.97 11.18 3.26 10.85C3.56 10.52 4.09 10.23 4.51 9.99C4.94 9.76 5.47 9.63 5.82 9.44C6.17 9.25 6.44 9.13 6.59 8.88C6.73 8.62 6.7 8.32 6.69 7.93C6.68 7.54 6.53 7.01 6.52 6.52C6.51 6.03 6.49 5.43 6.64 5.01C6.78 4.59 7.04 4.18 7.37 3.99C7.71 3.8 8.19 3.77 8.63 3.86C9.06 3.95 9.58 4.26 9.99 4.51C10.41 4.77 10.79 5.16 11.13 5.37C11.46 5.57 11.71 5.75 12 5.75C12.29 5.75 12.54 5.57 12.87 5.37C13.21 5.16 13.59 4.77 14.01 4.51C14.42 4.26 14.94 3.95 15.37 3.86C15.81 3.77 16.29 3.8 16.62 3.99C16.96 4.18 17.22 4.59 17.36 5.01C17.51 5.43 17.49 6.03 17.48 6.52C17.47 7.01 17.32 7.54 17.31 7.93C17.3 8.32 17.27 8.62 17.41 8.87C17.56 9.13 17.83 9.25 18.18 9.44C18.53 9.63 19.06 9.76 19.49 9.99C19.91 10.23 20.44 10.52 20.74 10.85C21.03 11.18 21.25 11.62 21.25 12" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/>
          <path class="rail-i-bloom-slot" d="M10.59 8.14H9.8C9.1 8.14 8.66 8.6 8.66 9.33V10.71C8.66 11.36 8.3 11.82 7.78 12C8.3 12.18 8.66 12.64 8.66 13.29V14.67C8.66 15.4 9.1 15.86 9.8 15.86H10.59M13.41 8.14H14.2C14.9 8.14 15.34 8.6 15.34 9.33V10.71C15.34 11.36 15.7 11.82 16.22 12C15.7 12.18 15.34 12.64 15.34 13.29V14.67C15.34 15.4 14.9 15.86 14.2 15.86H13.41" fill="none" stroke="#2383E2" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
          <path class="rail-i-bloom-check" d="M8.8 12.2 11.2 14.6 15.9 9.2" fill="none" stroke="#2383E2" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>
        </g>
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
      <template v-else-if="name === 'latex'">
        <g class="rail-i-bloom">
          <path class="rail-i-bloom-rotor" d="M21.25 12C21.25 12.38 21.03 12.82 20.74 13.15C20.44 13.48 19.91 13.77 19.49 14.01C19.06 14.24 18.53 14.37 18.18 14.56C17.83 14.75 17.56 14.87 17.41 15.12C17.27 15.38 17.3 15.68 17.31 16.07C17.32 16.46 17.47 16.99 17.48 17.48C17.49 17.97 17.51 18.57 17.36 18.99C17.22 19.41 16.96 19.82 16.62 20.01C16.29 20.2 15.81 20.23 15.37 20.14C14.94 20.05 14.42 19.74 14.01 19.49C13.59 19.23 13.21 18.84 12.87 18.63C12.54 18.43 12.29 18.25 12 18.25C11.71 18.25 11.46 18.43 11.13 18.63C10.79 18.84 10.41 19.23 9.99 19.49C9.58 19.74 9.06 20.05 8.63 20.14C8.19 20.23 7.71 20.2 7.38 20.01C7.04 19.82 6.78 19.41 6.64 18.99C6.49 18.57 6.51 17.97 6.52 17.48C6.53 16.99 6.68 16.46 6.69 16.07C6.7 15.68 6.73 15.38 6.59 15.12C6.44 14.87 6.17 14.75 5.82 14.56C5.47 14.37 4.94 14.24 4.51 14.01C4.09 13.77 3.56 13.48 3.26 13.15C2.97 12.82 2.75 12.38 2.75 12C2.75 11.62 2.97 11.18 3.26 10.85C3.56 10.52 4.09 10.23 4.51 9.99C4.94 9.76 5.47 9.63 5.82 9.44C6.17 9.25 6.44 9.13 6.59 8.88C6.73 8.62 6.7 8.32 6.69 7.93C6.68 7.54 6.53 7.01 6.52 6.52C6.51 6.03 6.49 5.43 6.64 5.01C6.78 4.59 7.04 4.18 7.37 3.99C7.71 3.8 8.19 3.77 8.63 3.86C9.06 3.95 9.58 4.26 9.99 4.51C10.41 4.77 10.79 5.16 11.13 5.37C11.46 5.57 11.71 5.75 12 5.75C12.29 5.75 12.54 5.57 12.87 5.37C13.21 5.16 13.59 4.77 14.01 4.51C14.42 4.26 14.94 3.95 15.37 3.86C15.81 3.77 16.29 3.8 16.62 3.99C16.96 4.18 17.22 4.59 17.36 5.01C17.51 5.43 17.49 6.03 17.48 6.52C17.47 7.01 17.32 7.54 17.31 7.93C17.3 8.32 17.27 8.62 17.41 8.87C17.56 9.13 17.83 9.25 18.18 9.44C18.53 9.63 19.06 9.76 19.49 9.99C19.91 10.23 20.44 10.52 20.74 10.85C21.03 11.18 21.25 11.62 21.25 12" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/>
          <path class="rail-i-bloom-slot" d="M10.59 8.14H9.8C9.1 8.14 8.66 8.6 8.66 9.33V10.71C8.66 11.36 8.3 11.82 7.78 12C8.3 12.18 8.66 12.64 8.66 13.29V14.67C8.66 15.4 9.1 15.86 9.8 15.86H10.59M13.41 8.14H14.2C14.9 8.14 15.34 8.6 15.34 9.33V10.71C15.34 11.36 15.7 11.82 16.22 12C15.7 12.18 15.34 12.64 15.34 13.29V14.67C15.34 15.4 14.9 15.86 14.2 15.86H13.41" fill="none" stroke="#a33b3a" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
          <path class="rail-i-bloom-check" d="M8.8 12.2 11.2 14.6 15.9 9.2" fill="none" stroke="#a33b3a" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>
        </g>
      </template>
    </g>
  </svg>
</template>
