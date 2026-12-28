<script setup>
import { useRouter } from 'vue-router'
import HabitView from './HabitView.vue'

const router = useRouter()
function goBack() {
  router.push({ name: 'Projects' })
}
</script>

<template>
  <section class="habit-hub-page bm-hub-scope" aria-label="习惯打卡页面">
    <header class="habit-hub-topbar">
      <button type="button" class="habit-hub-back" aria-label="返回项目概况" title="返回项目概况" @click="goBack">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M15 5l-7 7 7 7" />
        </svg>
        <span>返回</span>
      </button>
      <h1>习惯打卡</h1>
    </header>
    <div class="habit-hub-stage">
      <HabitView />
    </div>
  </section>
</template>

<style scoped>
.habit-hub-page {
  display: flex;
  flex-direction: column;
  gap: 16px;
  height: calc(100vh - var(--bm-navbar-height, 45px));
  padding: 24px;
  box-sizing: border-box;
  background: var(--bm-bg-page, #f7f6f3);
}
.habit-hub-topbar {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: none;
}
.habit-hub-topbar h1 {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
  color: var(--bm-text-primary);
  letter-spacing: -.02em;
}
.habit-hub-back {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 32px;
  padding: 0 12px;
  border: 1px solid var(--bm-border-default);
  border-radius: 999px;
  background: var(--bm-bg-card);
  color: var(--bm-text-primary);
  font-size: 12.5px;
  cursor: pointer;
  transition: background-color 140ms ease, transform 140ms ease;
}
.habit-hub-back:hover { background: var(--bm-bg-hover); }
.habit-hub-back:active { transform: scale(.96); }
.habit-hub-stage {
  flex: 1;
  min-height: 0;
}
.habit-hub-stage :deep(.habit-view) {
  height: 100%;
  padding: 0;
  background: transparent;
  font-family: var(--bm-font-family, inherit);
}
.habit-hub-stage :deep(.habit-shell) {
  height: 100%;
  max-width: none;
  gap: 16px;
}
.habit-hub-stage :deep(.habit-detail) {
  height: 100%;
  border-radius: 15px;
  padding: 16px;
}
</style>
