<script setup>
import { ref } from 'vue'
import WorkClockCard from './work/WorkClockCard.vue'
import WorkAttendanceDrawer from './work/WorkAttendanceDrawer.vue'
import { useHubLiveSync } from '../composables/useHubLiveSync.js'
import { useWorkAttendanceStore } from '../stores/work-attendance-store.js'
import { useHabitStore } from '../stores/habit-store.js'

const drawerVisible = ref(false)
const drawerSettings = ref(false)
const store = useWorkAttendanceStore()
const habitStore = useHabitStore()

function openRecords() {
  drawerSettings.value = false
  drawerVisible.value = true
}
function openSettings() {
  drawerSettings.value = true
  drawerVisible.value = true
}
function closeDrawer() {
  drawerVisible.value = false
}

useHubLiveSync(async () => {
  if (drawerVisible.value) return
  await Promise.all([
    store.loadDashboard(),
    habitStore.fetchHabits(),
    habitStore.fetchCheckins()
  ])
})
</script>

<template>
  <div class="work-hub-wrap bm-hub-scope">
    <WorkClockCard @open-records="openRecords" @open-settings="openSettings" />
    <WorkAttendanceDrawer :show="drawerVisible" :open-settings="drawerSettings" @close="closeDrawer" />
  </div>
</template>

<style scoped>
.work-hub-wrap { width: 100%; }
</style>
