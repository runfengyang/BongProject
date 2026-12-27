<script setup>
import { ref, reactive } from 'vue'
import { errorMessage, PROJECT_STATUSES, useProjectStore } from '../stores/project-store'

const store = useProjectStore()
const dialog = ref(null)
const form = reactive({ id: null, name: '', description: '', status: '探索中', priority: '中', start_date: '', due_date: '' })
const pending = ref(false)
const error = ref('')
const emit = defineEmits(['saved'])

function open(project) {
  if (dialog.value.open) return
  Object.assign(form, { id: project?.id ?? null, name: project?.name ?? '', description: project?.description ?? '', status: project?.status ?? '探索中', priority: project?.priority ?? '中', start_date: project?.start_date ?? '', due_date: project?.due_date ?? '' })
  error.value = ''
  dialog.value.showModal()
}
async function submit() {
  if (pending.value) return
  pending.value = true
  error.value = ''
  try {
    const created = form.id == null
    const project = await store.save({ ...form })
    dialog.value.close()
    emit('saved', project, created)
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    pending.value = false
  }
}

defineExpose({ open })
</script>

<template>
  <dialog ref="dialog" class="bm-modal bp-dialog bp-project-dialog" aria-labelledby="project-dialog-title" @cancel="pending && $event.preventDefault()">
    <form @submit.prevent="submit">
      <header class="bm-modal-header"><h2 id="project-dialog-title">{{ form.id ? '编辑项目' : '新建项目' }}</h2></header>
      <div class="bm-modal-body bp-fields">
        <label>项目名称 <input v-model="form.name" class="bm-form-control" required maxlength="120" autofocus placeholder="例如：供应链韧性" /></label>
        <label>项目简介 <textarea v-model="form.description" class="bm-form-control" rows="3" maxlength="2000" placeholder="选填" /></label>
        <div class="bp-field-row"><label>状态 <select v-model="form.status" class="bm-form-control"><option v-for="status in PROJECT_STATUSES" :key="status">{{ status }}</option></select></label><label>优先级 <select v-model="form.priority" class="bm-form-control"><option>高</option><option>中</option><option>低</option></select></label></div>
        <div class="bp-field-row"><label>开始日期 <input v-model="form.start_date" type="date" class="bm-form-control" /></label><label>截止日期 <input v-model="form.due_date" type="date" class="bm-form-control" /></label></div>
        <p v-if="error" class="bp-error" role="alert">{{ error }}</p>
      </div>
      <footer class="bm-modal-footer"><button type="button" class="bm-btn bm-btn-ghost" :disabled="pending" @click="dialog.close()">取消</button><button class="bm-btn bm-btn-primary" :disabled="pending">{{ pending ? '保存中…' : '保存项目' }}</button></footer>
    </form>
  </dialog>
</template>

<style scoped>
.bp-dialog.bp-project-dialog { width: min(92vw, 560px); max-width: 560px; padding: 0; overflow: auto; border: 1px solid color-mix(in srgb, var(--bm-text-primary) 8%, transparent); border-radius: 18px; background: var(--bm-bg-card); box-shadow: 0 24px 64px rgb(0 0 0 / .2), 0 4px 14px rgb(0 0 0 / .06); }
.bp-dialog.bp-project-dialog::before { display: none; }
.bp-project-dialog::backdrop { background: rgb(15 15 15 / .34); backdrop-filter: blur(3px); -webkit-backdrop-filter: blur(3px); }
.bp-project-dialog .bm-modal-header { padding: 20px 24px 12px; border-bottom: 0; }
.bp-project-dialog .bm-modal-header h2 { color: var(--bm-text-primary); font-family: var(--bm-font-ui); font-size: 17px; font-weight: 650; letter-spacing: -.015em; }
.bp-project-dialog .bm-modal-body { padding: 0 24px 20px; }
.bp-project-dialog .bp-fields { gap: 16px; }
.bp-project-dialog .bp-fields label { gap: 8px; color: var(--bm-text-secondary); font-family: var(--bm-font-ui); font-size: 12.5px; font-weight: 500; }
.bp-project-dialog .bp-field-row { gap: 16px; }
.bp-project-dialog .bm-form-control { width: 100%; min-height: 40px; padding: 8px 12px; border: 1px solid color-mix(in srgb, var(--bm-text-primary) 12%, transparent); border-radius: 10px; background: color-mix(in srgb, var(--bm-bg-card) 96%, var(--bm-text-primary)); color: var(--bm-text-primary); font: 400 13.5px/1.4 var(--bm-font-ui); box-shadow: none; transition: border-color 140ms ease, box-shadow 140ms ease; }
.bp-project-dialog textarea.bm-form-control { min-height: 92px; resize: vertical; }
.bp-project-dialog .bm-form-control:focus { outline: none; border-color: color-mix(in srgb, var(--bm-text-primary) 26%, transparent); box-shadow: 0 0 0 3px rgb(13 13 13 / .06); }
.bp-project-dialog select.bm-form-control { appearance: none; padding-right: 36px; background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%238a8a8e' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E"); background-repeat: no-repeat; background-position: right 12px center; }
.bp-project-dialog .bm-modal-footer { gap: 8px; padding: 0 24px 20px; border-top: 0; }
.bp-project-dialog .bm-btn { min-height: 38px; padding: 0 16px; border: 0; border-radius: 999px; font: 500 13px var(--bm-font-ui); white-space: nowrap; }
.bp-project-dialog .bm-btn-ghost { background: transparent; color: var(--bm-text-secondary); }
.bp-project-dialog .bm-btn-ghost:hover:not(:disabled) { background: var(--bm-bg-hover); color: var(--bm-text-primary); }
.bp-project-dialog .bm-btn-primary { background: var(--bm-primary); color: #fff; box-shadow: none; }
.bp-project-dialog .bm-btn-primary:hover:not(:disabled) { background: var(--bm-primary-hover); }
.bp-project-dialog .bm-btn:disabled { opacity: .5; }
</style>
