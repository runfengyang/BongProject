<script setup>
import LiteratureView from '../../views/LiteratureView.vue'
</script>

<template>
  <div class="hub-literature-page">
    <LiteratureView :project-id="0" />
  </div>
</template>

<style scoped>
.hub-literature-page {
  height: 100%;
  min-height: 0;
  overflow: hidden;
}
</style>
