import { defineStore } from 'pinia'
import { listen, type UnlistenFn } from '../lib/bridge'
import { api } from '../lib/api'
import type { Dashboard, Progress, ScanScope, ScanSummary, Settings, SyncSummary } from '../lib/types'

type ToastKind = 'info' | 'success' | 'error'

export const useAppStore = defineStore('paper-watch', {
  state: () => ({
    settings: null as Settings | null,
    dashboard: null as Dashboard | null,
    syncing: false,
    scanning: false,
    syncProgress: null as Progress | null,
    scanProgress: null as Progress | null,
    toast: '',
    toastKind: 'info' as ToastKind,
    dataDir: '',
    ready: false,
    unlisteners: [] as UnlistenFn[],
    toastTimer: 0 as number,
  }),
  actions: {
    notify(message: string, kind: ToastKind = 'info') {
      this.toast = message
      this.toastKind = kind
      window.clearTimeout(this.toastTimer)
      this.toastTimer = window.setTimeout(() => {
        this.toast = ''
      }, 4200)
    },
    async loadSettings() {
      this.settings = await api.getSettings()
      this.dataDir = await api.dataDir()
    },
    async loadDashboard() {
      this.dashboard = await api.getDashboard()
      this.ready = true
    },
    async bootstrap() {
      try {
        const result = await api.bootstrap()
        if (!result.message.includes('已有数据')) {
          this.notify(result.message, result.ok ? 'success' : 'error')
        }
        await this.loadDashboard()
      } catch (error) {
        this.notify(String(error), 'error')
      }
    },
    async syncNow() {
      if (this.syncing) return
      this.syncing = true
      this.syncProgress = null
      try {
        const summary: SyncSummary = await api.syncNow()
        this.notify(summary.message, 'success')
        await this.loadDashboard()
      } catch (error) {
        this.notify(String(error), 'error')
      } finally {
        this.syncing = false
        this.syncProgress = null
      }
    },
    async startScan(scope?: ScanScope) {
      if (this.scanning) return
      this.scanning = true
      this.scanProgress = null
      try {
        const result = await api.startScan(scope)
        this.notify(result.message, 'success')
      } catch (error) {
        this.scanning = false
        this.notify(String(error), 'error')
      }
    },
    async scanOne(authorId: number) {
      if (this.scanning) return
      this.scanning = true
      this.scanProgress = null
      try {
        const summary: ScanSummary = await api.scanOne(authorId)
        this.notify(summary.message, 'success')
        await this.loadDashboard()
      } catch (error) {
        this.notify(String(error), 'error')
      } finally {
        this.scanning = false
        this.scanProgress = null
      }
    },
    async cancelScan() {
      try {
        const result = await api.cancelScan()
        this.notify(result.message)
        return true
      } catch (error) {
        this.notify(String(error), 'error')
        return false
      }
    },
    async exportData(format: 'csv' | 'xlsx', path = '') {
      try {
        const result = await api.exportData(format, path)
        this.notify(result.message, 'success')
      } catch (error) {
        this.notify(String(error), 'error')
      }
    },
    async initEvents() {
      const disposers: UnlistenFn[] = []
      disposers.push(
        await listen<Progress>('sync-progress', event => {
          this.syncProgress = event.payload
        }),
      )
      disposers.push(
        await listen<SyncSummary>('sync-done', event => {
          this.syncing = false
          this.syncProgress = null
          this.notify(event.payload.message, 'success')
          this.loadDashboard().catch(() => {})
        }),
      )
      disposers.push(
        await listen<string>('sync-error', event => {
          this.syncing = false
          this.syncProgress = null
          this.notify(event.payload, 'error')
        }),
      )
      disposers.push(
        await listen<Progress>('scan-progress', event => {
          this.scanProgress = event.payload
        }),
      )
      disposers.push(
        await listen<ScanSummary>('scan-done', event => {
          this.scanning = false
          this.scanProgress = null
          this.notify(event.payload.message, 'success')
          this.loadDashboard().catch(() => {})
        }),
      )
      disposers.push(
        await listen<string>('scan-error', event => {
          this.scanning = false
          this.scanProgress = null
          this.notify(event.payload, 'error')
        }),
      )
      this.unlisteners = disposers
    },
    disposeEvents() {
      for (const unlisten of this.unlisteners) unlisten()
      this.unlisteners = []
    },
  },
})
