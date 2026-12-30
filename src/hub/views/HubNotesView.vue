<script setup>
import NotesView from '../../views/NotesView.vue'
</script>

<template>
  <div class="hub-notes-page">
    <NotesView :project-id="0" project-name="主页便签" />
  </div>
</template>

<style scoped>
.hub-notes-page {
  height: calc(100vh - var(--bm-navbar-height, 45px));
  min-height: 0;
  overflow: hidden;
}
</style>
