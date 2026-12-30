import { createRouter, createWebHashHistory } from 'vue-router'
import ProjectOverviewView from '../views/ProjectOverviewView.vue'
import ProjectWorkspaceView from '../views/ProjectWorkspaceView.vue'
import PaperWatchView from '../paper-watch/PaperWatchView.vue'
import PaperWatchSearchView from '../paper-watch/views/SearchView.vue'
import PaperWatchRrLayout from '../paper-watch/components/RrLayout.vue'
import PaperWatchRrView from '../paper-watch/views/RrView.vue'
import PaperWatchPapersView from '../paper-watch/views/PapersView.vue'
import PaperWatchReviewView from '../paper-watch/views/ReviewView.vue'
import PaperWatchAuthorsView from '../paper-watch/views/AuthorsView.vue'
import PaperWatchRunsView from '../paper-watch/views/RunsView.vue'
import PaperWatchSettingsView from '../paper-watch/views/SettingsView.vue'
import HubLiteratureView from '../hub/views/HubLiteratureView.vue'
import { capability } from '../utils/platform-capabilities'

const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', name: 'Projects', component: ProjectOverviewView },
    { path: '/explore', redirect: '/' },
    { path: '/hub/calendar', name: 'HubCalendar', component: () => import('../hub/views/CalendarView.vue'), meta: { hub: true } },
    { path: '/hub/reminders', name: 'HubReminders', component: () => import('../hub/views/RemindersView.vue'), meta: { hub: true } },
    { path: '/hub/tasks', name: 'HubTasks', component: () => import('../hub/views/TaskBoardView.vue'), meta: { hub: true } },
    { path: '/hub/notes', name: 'HubNotes', component: () => import('../hub/views/HubNotesView.vue'), meta: { hub: true } },
    { path: '/hub/ai', name: 'HubAi', component: () => import('../views/GlobalAiModuleView.vue'), meta: { hub: true } },
    { path: '/hub/tools', redirect: '/hub/ai' },
    { path: '/habit', name: 'HabitHub', component: () => import('../hub/views/HabitHubView.vue'), meta: { hub: true } },
    { path: '/projects/:id(\\d+)/:section(workbench|assets|detail|literature|notes|chat|tasks|latex)?', name: 'Project', component: ProjectWorkspaceView, props: route => ({ projectId: Number(route.params.id), section: route.params.section || 'assets' }) },
    {
      path: '/paper-watch',
      component: PaperWatchView,
      children: [
        { path: '', name: 'PaperWatchSearch', component: PaperWatchSearchView },
        {
          path: 'rr',
          component: PaperWatchRrLayout,
          children: [
            { path: '', name: 'PaperWatchRr', component: PaperWatchRrView },
            { path: 'records', name: 'PaperWatchRrRecords', component: PaperWatchPapersView },
            { path: 'review', name: 'PaperWatchRrReview', component: PaperWatchReviewView },
            { path: 'authors', name: 'PaperWatchRrAuthors', component: PaperWatchAuthorsView },
            { path: 'runs', name: 'PaperWatchRrRuns', component: PaperWatchRunsView }
          ]
        },
        { path: 'literature', name: 'PaperWatchLiterature', component: HubLiteratureView },
        { path: 'settings', name: 'PaperWatchSettings', component: PaperWatchSettingsView }
      ]
    },
    { path: '/:pathMatch(.*)*', redirect: '/' }
  ]
})

router.beforeEach(to => {
  if (to.path.startsWith('/paper-watch') && !capability('paperWatch')) return { path: '/' }
  return true
})

export default router
