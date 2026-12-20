<script setup>
import { computed, ref, watch } from 'vue'
import * as XLSX from 'xlsx'

const props = defineProps({ data: { type: String, required: true }, name: { type: String, default: '' } })
const workbook = ref(null)
const sheetNames = ref([])
const activeSheet = ref('')
const error = ref('')

function parse() {
  try {
    const binary = atob(props.data)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
    workbook.value = XLSX.read(bytes, { type: 'array' })
    sheetNames.value = workbook.value.SheetNames
    activeSheet.value = sheetNames.value[0] || ''
  } catch (failure) {
    error.value = String(failure?.message || failure).slice(0, 300)
  }
}
const rows = computed(() => {
  if (!workbook.value || !activeSheet.value) return []
  const sheet = workbook.value.Sheets[activeSheet.value]
  const all = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', blankrows: false })
  return all.slice(0, 250).map(row => row.slice(0, 30))
})
const columnCount = computed(() => Math.max(1, ...rows.value.map(row => row.length)))
watch(() => props.data, parse, { immediate: true })
</script>

<template>
  <div class="wb-sheet">
    <p v-if="error" class="wb-viewer-error">{{ error }}</p>
    <template v-else>
      <div class="wb-sheet-grid-wrap">
        <table class="wb-sheet-table">
          <thead><tr><th class="corner" aria-hidden="true"></th><th v-for="col in columnCount" :key="col">{{ XLSX.utils.encode_col(col - 1) }}</th></tr></thead>
          <tbody>
            <tr v-for="(row, rowIndex) in rows" :key="rowIndex"><th scope="row">{{ rowIndex + 1 }}</th><td v-for="col in columnCount" :key="col">{{ row[col - 1] ?? '' }}</td></tr>
          </tbody>
        </table>
      </div>
      <div class="wb-sheet-tabs"><button v-for="name in sheetNames" :key="name" type="button" :class="{ active: name === activeSheet }" @click="activeSheet = name">{{ name }}</button></div>
    </template>
  </div>
</template>

<style scoped>
.wb-sheet { display: flex; flex-direction: column; height: 100%; min-height: 0; background: #fff; font: 11px var(--bm-font-data); }
.wb-sheet-grid-wrap { flex: 1; min-height: 0; overflow: auto; }
.wb-sheet-table { border-collapse: separate; border-spacing: 0; min-width: 100%; }
.wb-sheet-table th, .wb-sheet-table td { min-width: 74px; max-width: 230px; padding: 4px 6px; border-right: 1px solid #edf0ea; border-bottom: 1px solid #edf0ea; text-align: left; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.wb-sheet-table thead th { position: sticky; top: 0; z-index: 2; background: #f5f6f1; color: #737b72; font-weight: 600; text-align: center; }
.wb-sheet-table th[scope='row'] { position: sticky; left: 0; z-index: 1; min-width: 32px; width: 32px; background: #fafbf8; color: #9aa29a; text-align: center; font-weight: 400; }
.wb-sheet-table .corner { position: sticky; left: 0; top: 0; z-index: 3; min-width: 32px; width: 32px; }
.wb-sheet-table tbody tr:hover td { background: #f7faf7; }
.wb-sheet-tabs { display: flex; gap: 3px; overflow-x: auto; padding: 4px 7px; border-top: 1px solid #edf0ea; background: #fbfcf9; }
.wb-sheet-tabs button { padding: 2px 7px; border: 0; border-radius: 3px; background: none; color: #7d857c; font-size: 10px; white-space: nowrap; }
.wb-sheet-tabs button.active { background: #e8f2ea; color: #1d5d45; }
.wb-viewer-error { padding: 18px; color: #9a554b; text-align: center; font-size: 12px; }
</style>
