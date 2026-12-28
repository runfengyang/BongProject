import { defineStore } from 'pinia'
import { computed, ref } from 'vue'

// Hub 的项目列表直接来自 BongProject 项目表（id 即 BongProject project.id）。
export const useProjectStore = defineStore('hub-projects', () => {
  const projects = ref([])
  const currentProject = ref(null)
  const loading = ref(false)
  const error = ref(null)

  const inProgressProjects = computed(() => projects.value.filter(p => p.status === '进行中' || p.status === '未开始' || p.status === '探索中'))

  const fetchProjects = async () => {
    loading.value = true
    error.value = null
    try {
      projects.value = await window.electronAPI.hub.getAllProjects()
      return projects.value
    } catch (err) {
      error.value = err.message
      return []
    } finally {
      loading.value = false
    }
  }

  const fetchProjectById = async id => {
    try {
      currentProject.value = await window.electronAPI.hub.getProjectById(id)
      return currentProject.value
    } catch (err) {
      return null
    }
  }

  return { projects, currentProject, loading, error, inProgressProjects, fetchProjects, fetchProjectById }
})
