<template>
  <div ref="rootRef" class="notepad-view">
    <!-- Two-column layout like Apple Notes -->
    <div class="notepad-container" :class="{ 'is-sidebar-collapsed': sidebarCollapsed, 'is-list-motion-muted': listMotionMuted }">
      <!-- Left Sidebar - Note List -->
      <div
        class="notepad-sidebar"
        :class="{ 'is-mode-switching': sidebarSwitchingMode, 'is-list-motion-muted': listMotionMuted, 'is-collapsed': sidebarCollapsed }"
        :inert="sidebarCollapsed"
        :aria-hidden="sidebarCollapsed ? 'true' : undefined"
        :style="{ width: sidebarCollapsed ? '0px' : sidebarWidth + 'px' }"
      >
        <div class="sidebar-topbar">
          <div class="archive-switch" role="tablist" aria-label="便签归档视图">
            <span class="archive-switch-thumb" aria-hidden="true"></span>
            <button
              type="button"
              class="archive-switch-btn"
              :class="{ active: noteArchiveMode === 'active' }"
              @click="setNoteArchiveMode('active')"
              title="当前便签"
              aria-label="当前便签"
            >
              <i class="np-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 4h12v16H6z"/><path d="M9 8h6M9 12h6M9 16h4"/></svg></i>
              <strong>{{ activeNoteCount }}</strong>
            </button>
            <button
              type="button"
              class="archive-switch-btn"
              :class="{ active: noteArchiveMode === 'archived' }"
              @click="setNoteArchiveMode('archived')"
              title="归档箱"
              aria-label="归档箱"
            >
              <i class="np-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16v13H4zM3 4h18v3H3zM9 11h6"/></svg></i>
              <strong>{{ archivedNoteCount }}</strong>
            </button>
          </div>

          <div class="sidebar-topbar-actions">
            <button
              class="btn-filter-toggle"
              type="button"
              :class="{ 'is-collapsed': filtersCollapsed }"
              :title="filtersCollapsed ? '展开筛选与搜索' : '收起筛选与搜索'"
              :aria-expanded="!filtersCollapsed"
              @click="toggleFilters"
            >
              <i class="np-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M7 12h10M10 17h4"/></svg></i>
            </button>
            <button class="btn-new" :disabled="!canUseNotes" @click="createNewNote" title="新建便签" aria-label="新建便签">
              <i class="np-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg></i>
            </button>
          </div>
        </div>

        <transition name="filters-fold">
          <div v-show="!filtersCollapsed" class="sidebar-filters">
            <!-- Category Filter -->
            <div class="sidebar-category">
              <select v-model="selectedCategory" class="category-select" title="按分类筛选">
                <option value="">全部分类</option>
                <option value="__none__">无分类</option>
                <option v-for="cat in allCategories" :key="cat" :value="cat">
                  {{ cat }}
                </option>
              </select>
            </div>

            <div class="sidebar-search">
              <div class="search-box">
                <i class="np-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 4 4"/></svg></i>
                <input
                  type="text"
                  v-model="searchQuery"
                  :placeholder="searchPlaceholder"
                />
                <button v-if="searchQuery" class="btn-clear" @click="searchQuery = ''">
                  <i class="np-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></i>
                </button>
              </div>
            </div>
          </div>
        </transition>

        <div v-if="filtersCollapsed && hasActiveFilters" class="sidebar-filter-hint">
          <button type="button" class="btn-filter-chip" title="展开筛选与搜索" @click="toggleFilters">
            <i class="np-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M7 12h10M10 17h4"/></svg></i>
            <span>已筛选</span>
          </button>
        </div>

        <div class="sidebar-list" ref="listRef">
          <span
            ref="indicatorRef"
            v-if="filteredNotes.length"
            class="note-list-indicator"
            :style="noteIndicatorStyle"
            aria-hidden="true"
          ></span>
          <transition-group name="note-list-motion" tag="div" class="note-list-inner">
          <div
            v-for="note in filteredNotes"
            :key="note.id"
            class="note-item"
            :class="{ active: selectedNote?.id === note.id, selected: selectedNoteIds.includes(note.id), pinned: note.is_pinned, archived: note.is_archived, 'context-open': noteContextMenu.visible && noteContextMenu.note?.id === note.id }"
            @click="onNoteItemClick(note, $event)"
            @contextmenu.prevent="openNoteContextMenu(note, $event)"
          >
            <!-- Pin indicator -->
            <div v-if="note.is_pinned" class="pin-indicator">
              <i class="np-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m8 4 8 0-1 6 3 3v2H6v-2l3-3Z"/><path d="M12 15v5"/></svg></i>
            </div>

            <div class="note-preview">
              <div class="note-title-row">
                <span class="note-title">{{ note.title || '无标题' }}</span>
                <span v-if="note.is_archived" class="note-archive-badge">已归档</span>
              </div>
              <div class="note-meta-row">
                <span class="note-date">{{ formatDate(note.updated_at) }}</span>
                <span class="note-content-preview">{{ renderMarkdownPreview(note) || '无附加文本' }}</span>
              </div>
              <div class="note-folder-row">
                <span class="note-folder-name">{{ note.category || '备忘录' }}</span>
              </div>
            </div>
          </div>

        </transition-group>

          <!-- Empty state in sidebar -->
          <div v-if="filteredNotes.length === 0" class="sidebar-empty">
            <i class="np-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 4h12v16H6z"/><path d="M9 8h6M9 12h6M9 16h4"/></svg></i>
            <p>{{ sidebarEmptyText }}</p>
          </div>
        </div>

        <div class="sidebar-footer">
          <button type="button" class="sidebar-footer-btn" :disabled="!canUseNotes" @click="showCategoryManager = true">
            <i class="np-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/></svg></i>
            <span>管理分类</span>
            <em v-if="categories.length">{{ categories.length }}</em>
          </button>
          <p v-if="sidebarStatusText" class="sidebar-status-text">{{ sidebarStatusText }}</p>
        </div>

        <Teleport to="body">
        <div
          v-if="noteContextMenu.visible"
          class="note-context-menu"
          :style="{ left: `${noteContextMenu.x}px`, top: `${noteContextMenu.y}px` }"
          role="menu"
          @click.stop
        >
          <p v-if="menuTargetNotes.length > 1" class="context-menu-count">已选 {{ menuTargetNotes.length }} 条便签</p>
          <button v-if="menuTargetNotes.length === 1" type="button" class="context-menu-item" @click="copyContextNoteContent">
            <i class="np-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="1.5"/><path d="M16 8V5.5A1.5 1.5 0 0 0 14.5 4h-9A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16H8"/></svg></i>
            <span>复制内容</span>
          </button>
          <button v-if="menuTargetNotes.length === 1" type="button" class="context-menu-item" @click="duplicateContextNote">
            <i class="np-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="1.5"/><path d="M16 8V5.5A1.5 1.5 0 0 0 14.5 4h-9A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16H8"/><path d="M14 11.5v5M11.5 14h5"/></svg></i>
            <span>创建副本</span>
          </button>
          <button v-if="menuTargetNotes.length === 1 && canOpenNoteInClone" type="button" class="context-menu-item" @click="openContextNoteInClone">
            <i class="np-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="5" width="16" height="14" rx="2.2"/><path d="M12 5v14"/></svg></i>
            <span>在分身打开</span>
          </button>
          <button v-if="menuTargetNotes.length === 1" type="button" class="context-menu-item" :disabled="exportingPdf" @click="exportContextNoteToPdf">
            <i class="np-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5"/><path d="M12 12v5m0 0 2-2m-2 2-2-2"/></svg></i>
            <span>导出为 PDF</span>
          </button>
          <div v-if="menuTargetNotes.length === 1" class="context-menu-divider" role="separator"></div>
          <button type="button" class="context-menu-item" @click="toggleContextNotePin">
            <i class="np-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m8 4 8 0-1 6 3 3v2H6v-2l3-3Z"/><path d="M12 15v5"/></svg></i>
            <span>{{ contextAllPinned ? '取消置顶' : '置顶便签' }}</span>
          </button>
          <button type="button" class="context-menu-item" @click="toggleContextNoteArchive">
            <i class="np-ic"><svg v-if="contextAllArchived" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/></svg><svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16v13H4zM3 4h18v3H3zM9 11h6"/></svg></i>
            <span>{{ contextAllArchived ? '恢复便签' : '归档便签' }}</span>
          </button>
          <div class="context-menu-divider" role="separator"></div>
          <button type="button" class="context-menu-item danger" @click="deleteContextNote">
            <i class="np-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5"/></svg></i>
            <span>{{ menuTargetNotes.length > 1 ? `删除 ${menuTargetNotes.length} 条便签` : '删除便签' }}</span>
          </button>
        </div>
        </Teleport>
      </div>

      <!-- Sidebar Resizer -->
      <div
        v-if="!sidebarCollapsed"
        class="sidebar-resizer"
        :class="{ resizing: isResizing }"
        @mousedown="startResize"
      ></div>

      <button
        type="button"
        class="np-rail-toggle"
        :style="{ left: sidebarCollapsed ? '14px' : `${sidebarWidth}px` }"
        :title="sidebarCollapsed ? '展开便签列表' : '收起便签列表'"
        :aria-label="sidebarCollapsed ? '展开便签列表' : '收起便签列表'"
        :aria-expanded="!sidebarCollapsed"
        @click="toggleSidebarCollapsed"
      >
        <svg class="np-rail-toggle-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m14.5 6-6 6 6 6"/></svg>
        <span class="np-rail-toggle-label np-rail-toggle-open">收起</span>
        <span class="np-rail-toggle-label np-rail-toggle-close">展开</span>
      </button>

      <!-- Right Editor Area -->
      <div class="notepad-editor-area">
        <!-- Empty state when no note selected -->
        <div v-if="!selectedNote" class="editor-empty">
          <div v-if="loading" class="empty-content"><p>正在读取便签…</p></div>
          <div v-else-if="!status.available" class="empty-content">
            <i class="np-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 4h12v16H6z"/><path d="M9 8h6M9 12h6M9 16h4"/></svg></i>
            <p>便签暂时不可用</p>
            <span>{{ status.error }}</span>
          </div>
          <div v-else-if="!status.linked && !status.local" class="empty-content">
            <i class="np-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 4h12v16H6z"/><path d="M9 8h6M9 12h6M9 16h4"/></svg></i>
            <p>便签暂时不可用</p>
          </div>
          <div v-else class="empty-content">
            <i class="np-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 4h12v16H6z"/><path d="M9 8h6M9 12h6M9 16h4"/></svg></i>
            <p>选择一个便签开始编辑</p>
            <span>或</span>
            <button class="btn-create" @click="createNewNote">
              <i class="np-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg></i>
              创建新便签
            </button>
          </div>
        </div>

        <!-- Editor when note selected -->
        <template v-else>
          <div class="editor-header">
            <div class="editor-toolbar">
              <div ref="editorModeRef" class="editor-mode-switch" role="tablist" aria-label="编辑模式">
                <span class="editor-mode-thumb" :style="editorThumbStyle" aria-hidden="true"></span>
                <button
                  type="button"
                  class="toolbar-btn mode-btn"
                  :class="{ active: editorMode === 'edit' }"
                  @click="setEditorMode('edit')"
                  title="编辑"
                >
                  <i class="np-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4l10-10-4-4L4 16Z"/><path d="m13.5 6.5 4 4"/></svg></i>
                  <span>编辑</span>
                </button>
                <button
                  type="button"
                  class="toolbar-btn mode-btn"
                  :class="{ active: editorMode === 'split' }"
                  @click="setEditorMode('split')"
                  title="分屏"
                >
                  <i class="np-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="15" rx="1.5"/><path d="M12 4.5v15"/></svg></i>
                  <span>分屏</span>
                </button>
                <button
                  type="button"
                  class="toolbar-btn mode-btn"
                  :class="{ active: editorMode === 'preview' }"
                  @click="setEditorMode('preview')"
                  title="预览"
                >
                  <i class="np-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="2.6"/></svg></i>
                  <span>预览</span>
                </button>
              </div>

              <button
                class="toolbar-btn pin-btn"
                :class="{ active: selectedNote.is_pinned }"
                @click="togglePin"
                :title="selectedNote.is_pinned ? '取消置顶' : '置顶'"
              >
                <i class="np-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m8 4 8 0-1 6 3 3v2H6v-2l3-3Z"/><path d="M12 15v5"/></svg></i>
              </button>

              <!-- Category selector for note -->
              <div class="note-category-selector">
                <select v-model="selectedNoteCategory" @change="updateNoteCategory" class="category-dropdown">
                  <option value="">无分类</option>
                  <option v-for="cat in allCategories" :key="cat" :value="cat">
                    {{ cat }}
                  </option>
                </select>
              </div>

              <div class="toolbar-spacer"></div>

              <button
                v-if="projectId === 0 && isMacPlatform"
                type="button"
                class="toolbar-btn apple-notes-btn"
                :class="{ active: Boolean(selectedNote?.apple_note_id) }"
                :disabled="syncingAppleNotes || !selectedNote"
                @click="syncCurrentNoteToAppleNotes"
                :title="appleNotesButtonTitle"
                :aria-label="appleNotesButtonTitle"
              >
                <i class="np-ic"><svg v-if="!syncingAppleNotes" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V4"/><path d="m8 7 4-4 4 4"/><path d="M5 12v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/></svg><svg v-else class="np-spin-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 3a9 9 0 1 0 9 9"/></svg></i>
              </button>

              <button
                class="toolbar-btn pdf-export-btn"
                :disabled="exportingPdf"
                @click="exportCurrentNoteToPdf"
                :title="exportingPdf ? '正在导出 PDF…' : '导出为 PDF'"
                aria-label="导出为 PDF"
              >
                <i class="np-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5"/><path d="M12 12v5m0 0 2-2m-2 2-2-2"/></svg></i>
              </button>

              <button
                class="toolbar-btn archive-btn"
                @click="toggleArchiveCurrentNote"
                :title="selectedNote.is_archived ? '恢复便签' : '归档便签'"
              >
                <i class="np-ic"><svg v-if="selectedNote.is_archived" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/></svg><svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16v13H4zM3 4h18v3H3zM9 11h6"/></svg></i>
              </button>

              <button
                v-if="canNativeShare"
                class="toolbar-btn share-native-btn"
                @click="shareNoteToNative"
                title="分享到系统备忘录"
                aria-label="分享到系统备忘录"
              >
                <i class="np-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V4"/><path d="m8 7 4-4 4 4"/><path d="M5 12v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/></svg></i>
              </button>
              <button class="toolbar-btn delete-btn" @click="deleteCurrentNote" title="删除">
                <i class="np-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5"/></svg></i>
              </button>
            </div>

            <div class="editor-formatbar" :class="{ 'is-collapsed': toolbarCollapsed }">
              <div class="formatbar-wrap">
                <div class="markdown-toolbar" aria-label="Markdown 快速格式">
                  <button type="button" class="toolbar-btn markdown-btn markdown-text-btn" @mousedown.prevent @click="applyMarkdownCommand('heading1')" title="一级标题">
                    H1
                  </button>
                  <button type="button" class="toolbar-btn markdown-btn markdown-text-btn" @mousedown.prevent @click="applyMarkdownCommand('heading2')" title="二级标题">
                    H2
                  </button>
                  <button type="button" class="toolbar-btn markdown-btn markdown-text-btn" @mousedown.prevent @click="applyMarkdownCommand('heading3')" title="三级标题">
                    H3
                  </button>
                  <span class="toolbar-divider"></span>
                  <button type="button" class="toolbar-btn markdown-btn" @mousedown.prevent @click="applyMarkdownCommand('bold')" title="加粗">
                    <strong>B</strong>
                  </button>
                  <button type="button" class="toolbar-btn markdown-btn" @mousedown.prevent @click="applyMarkdownCommand('italic')" title="斜体">
                    <em>I</em>
                  </button>
                  <button type="button" class="toolbar-btn markdown-btn" @mousedown.prevent @click="applyMarkdownCommand('strikethrough')" title="删除线">
                    <s>S</s>
                  </button>
                  <button type="button" class="toolbar-btn markdown-btn" @mousedown.prevent @click="applyMarkdownCommand('underline')" title="下划线">
                    <u>U</u>
                  </button>
                  <button type="button" class="toolbar-btn markdown-btn markdown-math-btn" @mousedown.prevent @click="applyMarkdownCommand('inlineMath')" title="行内公式">
                    fx
                  </button>
                  <button type="button" class="toolbar-btn markdown-btn markdown-math-btn" @mousedown.prevent @click="applyMarkdownCommand('displayMath')" title="块级公式">
                    $$
                  </button>
                  <button type="button" class="toolbar-btn markdown-btn" @mousedown.prevent @click="applyMarkdownCommand('table')" title="插入表格">
                    <span aria-hidden="true">▦</span>
                  </button>
                  <span class="toolbar-divider"></span>
                  <button type="button" class="toolbar-btn markdown-btn markdown-color-btn" @mousedown.prevent @click="applyMarkdownCommand('highlightYellow')" title="黄色色块">
                    <span class="color-swatch color-swatch-yellow"></span>
                  </button>
                  <button type="button" class="toolbar-btn markdown-btn markdown-color-btn" @mousedown.prevent @click="applyMarkdownCommand('highlightOrange')" title="橙色色块">
                    <span class="color-swatch color-swatch-orange"></span>
                  </button>
                  <button type="button" class="toolbar-btn markdown-btn markdown-color-btn" @mousedown.prevent @click="applyMarkdownCommand('highlightPink')" title="粉色色块">
                    <span class="color-swatch color-swatch-pink"></span>
                  </button>
                  <button type="button" class="toolbar-btn markdown-btn markdown-color-btn" @mousedown.prevent @click="applyMarkdownCommand('highlightPurple')" title="紫色色块">
                    <span class="color-swatch color-swatch-purple"></span>
                  </button>
                  <button type="button" class="toolbar-btn markdown-btn markdown-color-btn" @mousedown.prevent @click="applyMarkdownCommand('highlightBlue')" title="蓝色色块">
                    <span class="color-swatch color-swatch-blue"></span>
                  </button>
                  <button type="button" class="toolbar-btn markdown-btn markdown-color-btn" @mousedown.prevent @click="applyMarkdownCommand('highlightGreen')" title="绿色色块">
                    <span class="color-swatch color-swatch-green"></span>
                  </button>
                  <span class="toolbar-divider"></span>
                  <button type="button" class="toolbar-btn markdown-btn" @mousedown.prevent @click="applyMarkdownCommand('bulletList')" title="无序列表">
                    <span aria-hidden="true">•</span>
                  </button>
                  <button type="button" class="toolbar-btn markdown-btn" @mousedown.prevent @click="applyMarkdownCommand('orderedList')" title="有序列表">
                    <span aria-hidden="true">1.</span>
                  </button>
                  <button type="button" class="toolbar-btn markdown-btn" @mousedown.prevent @click="applyMarkdownCommand('todo')" title="待办列表">
                    <span aria-hidden="true">☑</span>
                  </button>
                  <button type="button" class="toolbar-btn markdown-btn" @mousedown.prevent @click="applyMarkdownCommand('quote')" title="引用">
                    <span aria-hidden="true">❝</span>
                  </button>
                  <span class="toolbar-divider"></span>
                  <button type="button" class="toolbar-btn markdown-btn" @mousedown.prevent @click="applyMarkdownCommand('outdent')" title="减少缩进">
                    <span aria-hidden="true">⇤</span>
                  </button>
                  <button type="button" class="toolbar-btn markdown-btn" @mousedown.prevent @click="applyMarkdownCommand('indent')" title="增加缩进">
                    <span aria-hidden="true">⇥</span>
                  </button>
                </div>
              </div>
              <button
                type="button"
                class="toolbar-collapse-btn"
                :class="{ 'is-collapsed': toolbarCollapsed }"
                :title="toolbarCollapsed ? '展开格式工具栏' : '收起格式工具栏'"
                :aria-expanded="!toolbarCollapsed"
                @click="toggleToolbar"
              >
                <i class="np-ic" aria-hidden="true"><svg v-if="toolbarCollapsed" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m6 10 6 6 6-6"/></svg><svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m6 14 6-6 6 6"/></svg></i>
              </button>
            </div>
          </div>

          <p v-if="notice" class="note-notice" role="alert">
            <span>{{ notice }}</span>
            <button type="button" class="note-notice-close" aria-label="关闭提示" @click="notice = ''">×</button>
          </p>
          <div v-if="conflict" class="note-conflict" role="alert">
            <span>这条便签已被其他窗口修改。</span>
            <button type="button" class="note-btn" @click="loadRemote">载入新版</button>
            <button type="button" class="note-btn is-primary" @click="overwriteRemote">用我的覆盖</button>
          </div>

          <div class="editor-body">
            <div ref="workspaceRef" class="editor-workspace" :class="`mode-${editorMode}`">
              <transition name="editor-mode-panel">
                <MarkdownTextareaEditor
                  v-if="editorMode !== 'preview'"
                  ref="contentRef"
                  v-model:title="editTitle"
                  v-model="editContent"
                  :note-id="selectedNote?.id"
                  :project-id="projectId"
                  placeholder="开始写作..."
                  :font-size="editorFontSize"
                  :style="editorMode === 'split' ? { flex: `${splitRatio} 1 0%`, minWidth: '0' } : { flex: '1 1 0%', minWidth: '0' }"
                  @input="onEditorInput"
                  @save="flushPendingSave"
                  @locate-request="handleEditorLocateRequest"
                  @pointerenter="activeZoomPane = 'editor'"
                  @focusin="activeZoomPane = 'editor'"
                  @wheel="handleZoomWheel('editor', $event)"
                />
              </transition>
              <div
                v-if="editorMode === 'split'"
                class="editor-split-resizer"
                @mousedown="startResizeSplit"
              >
                <div class="resizer-grip"></div>
              </div>
              <transition name="editor-mode-panel">
                <MarkdownPreviewPane
                  v-if="editorMode !== 'edit'"
                  ref="previewRef"
                  :content="editContent"
                  :editable="editorMode === 'preview'"
                  :image-base-dir="imageBaseDir"
                  :font-size="previewFontSize"
                  :style="editorMode === 'split' ? { flex: `${1 - splitRatio} 1 0%`, minWidth: '0' } : { flex: '1 1 0%', minWidth: '0' }"
                  @update:content="editContent = $event"
                  @input="onEditorInput"
                  @jump-to-line="handleJumpToLine"
                  @selection-change="handlePreviewSelectionChange"
                  @locate-request="handlePreviewLocateRequest"
                  @pointerenter="activeZoomPane = 'preview'"
                  @focusin="activeZoomPane = 'preview'"
                  @wheel="handleZoomWheel('preview', $event)"
                >
                  <template #preview-header>
                    <div v-if="showPreviewHeader" class="preview-note-head">
                      <div class="preview-note-head-inner">
                        <h1 class="preview-note-title">{{ editTitle || '无标题便签' }}</h1>
                        <div class="preview-note-meta">
                          <span class="meta-pill" :class="{ empty: !selectedNoteCategory }">{{ selectedNoteCategory || '未分类' }}</span>
                          <span v-if="projectId > 0" class="meta-pill link">{{ projectName }}</span>
                          <span class="meta-time">更新于 {{ formatFullDate(selectedNote.updated_at) }}</span>
                        </div>
                      </div>
                    </div>
                  </template>
                </MarkdownPreviewPane>
              </transition>
            </div>
          </div>

          <div class="editor-footer">
            <div class="footer-left">
              <transition name="save-status" mode="out-in">
                <span
                  v-if="saveStatusText"
                  :key="saveState"
                  class="save-status-text"
                  :class="`state-${saveState}`"
                  :role="saveState === 'error' ? 'button' : undefined"
                  :tabindex="saveState === 'error' ? 0 : undefined"
                  @click="saveState === 'error' && flushPendingSave()"
                  @keydown.enter="saveState === 'error' && flushPendingSave()"
                >
                  {{ saveStatusText }}
                </span>
              </transition>
            </div>
            <div class="footer-right">
              <span v-if="editorZoom !== 1 || previewZoom !== 1" class="zoom-status" title="点击重置缩放" @click="resetNoteZoom(resolveZoomPane())">
                编辑 {{ Math.round(editorZoom * 100) }}% · 预览 {{ Math.round(previewZoom * 100) }}%
              </span>
              <span>{{ charCount }} 字</span>
              <span>{{ formatFullDate(selectedNote.updated_at) }}</span>
            </div>
          </div>
        </template>
      </div>
    </div>
    <transition name="note-toast-fade">
      <div v-if="toastMessage" class="note-toast" role="status">{{ toastMessage }}</div>
    </transition>
        <!-- Category Manager Modal -->
        <Teleport to="body">
        <transition name="category-modal-motion">
          <div v-if="showCategoryManager" class="category-modal" @click.self="closeCategoryManager">
            <div class="category-modal-content">
              <div class="category-modal-header">
                <h3>管理分类</h3>
                <button type="button" class="category-modal-close" @click="closeCategoryManager" aria-label="关闭">×</button>
              </div>
              <div class="category-modal-body">
                <div class="new-category-form">
                  <input
                    v-model="newCategoryName"
                    type="text"
                    placeholder="新分类名称"
                    class="category-input"
                    @keydown.enter="createCategory"
                  />
                  <button class="btn-add-category" @click="createCategory" :disabled="!newCategoryName.trim()">
                    <i class="np-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg></i> 添加
                  </button>
                </div>
                <div class="category-list">
                  <div v-for="cat in allCategories" :key="cat" class="category-item">
                    <span class="category-name">{{ cat }}</span>
                    <button class="btn-delete-category" @click="deleteCategory(cat)" title="删除分类">
                      <i class="np-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5"/></svg></i>
                    </button>
                  </div>
                  <div v-if="categories.length === 0" class="category-empty">
                    暂无分类
                  </div>
                </div>
              </div>
            </div>
          </div>
        </transition>
        </Teleport>
    </div>
</template>

<script setup>
import { ref, computed, inject, onMounted, onBeforeUnmount, onUnmounted, watch, nextTick } from 'vue'
import { useSlidingThumb } from '../composables/useSlidingThumb'
import { useUndoStore } from '../stores/undo-store'
import { errorMessage } from '../stores/project-store'
import { extractPreview, renderMarkdown } from '../utils/markdown.js'
import { applyMarkdownCommandToValue } from '../composables/useMarkdownCommands.js'
import MarkdownTextareaEditor from '../components/MarkdownTextareaEditor.vue'
import MarkdownPreviewPane from '../components/MarkdownPreviewPane.vue'
import { onLiveChange } from '../utils/live-sync.mjs'
import { capability } from '../utils/platform-capabilities'

const props = defineProps({
  projectId: { type: Number, required: true },
  projectName: { type: String, default: '当前项目' },
  paneKey: { type: String, default: 'main' },
  openRequest: { type: Object, default: null }
})

const api = window.electronAPI
const undoStore = useUndoStore()
const parallelView = inject('projectParallelView', null)

const UI_STATE_KEY = 'bongproject:notes-ui-state'
const EDITOR_MODES = ['edit', 'split', 'preview']
const FILTERS_COLLAPSED_KEY = 'bongproject:notes-filters-collapsed'
const SIDEBAR_COLLAPSED_KEY = 'bongproject:notes-sidebar-collapsed'
const TOOLBAR_COLLAPSED_KEY = 'bongproject:notes-toolbar'
const ZOOM_KEY = 'bongproject:notes-zoom'

const notes = ref([])
const categories = ref([])
const status = ref({ available: true, linked: true, local: false, error: '', path: '' })
const canNativeShare = computed(() => capability('nativeShare') && Boolean(window.electronAPI?.harmony?.shareText))
async function shareNoteToNative() {
  const note = selectedNote.value
  if (!note) return
  try {
    await runSave()
    const title = String(selectedNote.value?.title || '未命名便签').trim() || '未命名便签'
    const content = String(selectedNote.value?.content || '').trim()
    await window.electronAPI.harmony.shareText(title, content ? `${title}\n\n${content}` : title)
  } catch (failure) {
    notice.value = errorMessage(failure)
  }
}
const exportingPdf = ref(false)
const isMacPlatform = window.electronAPI?.hub?.platform === 'darwin' || navigator.platform.includes('Mac')
const syncingAppleNotes = ref(false)
const appleNotesButtonTitle = computed(() => {
  if (syncingAppleNotes.value) return '正在同步 Apple Notes…'
  return selectedNote.value?.apple_note_id ? '更新 Apple Notes' : '迁移到 Apple Notes'
})

async function runAppleNotesSync(noteId, options = {}) {
  return api.syncHubNoteToAppleNotes(noteId, options)
}

async function syncCurrentNoteToAppleNotes() {
  if (!selectedNote.value || syncingAppleNotes.value || props.projectId !== 0) return
  syncingAppleNotes.value = true
  notice.value = ''
  try {
    await flushPendingSave()
    const noteId = selectedNote.value.id
    let result = await runAppleNotesSync(noteId, {})
    if (result?.status === 'conflict') {
      if (confirm('Apple Notes（备忘录）中的对应便签自上次同步后被修改过。是否用当前便签内容覆盖 Apple Notes？')) {
        result = await runAppleNotesSync(noteId, { force: true })
      }
    } else if (result?.status === 'not_found') {
      if (confirm('Apple Notes（备忘录）中的对应便签已被删除或找不到。是否重新创建一条 Apple Notes 便签？')) {
        result = await runAppleNotesSync(noteId, { recreate: true })
      }
    }
    if (result?.success && result.note) {
      replaceNote(result.note)
      selectedNote.value = { ...selectedNote.value, ...result.note }
      showToast(result.status === 'created' || result.status === 'recreated' ? '已推送到 Apple 备忘录' : '已更新 Apple 备忘录')
    } else if (result && !result.success && result.status !== 'conflict' && result.status !== 'not_found') {
      notice.value = `推送 Apple 备忘录失败：${result.error || '未知错误'}`
    }
  } catch (failure) {
    notice.value = `推送 Apple 备忘录失败：${errorMessage(failure)}`
  } finally {
    syncingAppleNotes.value = false
  }
}
const toastMessage = ref('')
let toastTimer = null
function showToast(message) {
  toastMessage.value = message
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { toastMessage.value = '' }, 2800)
}
function currentNoteDraft(note) {
  if (!note) return null
  const active = selectedNote.value?.id === note.id
  return {
    title: (active ? editTitle.value : note.title) || '无标题便签',
    content: String((active ? editContent.value : note.content) || '')
  }
}
async function exportNoteToPdf(note) {
  if (!note || exportingPdf.value) return
  exportingPdf.value = true
  try {
    if (selectedNote.value?.id === note.id) await flushPendingSave()
    const draft = currentNoteDraft(note)
    if (!draft) return
    const html = renderMarkdown(draft.content, imageBaseDir.value)
    const result = await api.exportNoteToPdf(props.projectId, { title: draft.title, html })
    if (result?.cancelled) return
    if (!result?.success) throw new Error(result?.error || '导出 PDF 失败')
    showToast(`PDF 已导出：${result.filePath}`)
  } catch (failure) {
    notice.value = errorMessage(failure)
  } finally {
    exportingPdf.value = false
  }
}
function exportCurrentNoteToPdf() {
  if (selectedNote.value) exportNoteToPdf(selectedNote.value)
}
function exportContextNoteToPdf() {
  const note = getContextNote()
  closeNoteContextMenu()
  if (note) exportNoteToPdf(note)
}
const loading = ref(true)
const notice = ref('')
const conflict = ref(null)
const baselineHash = ref('')
const dirty = ref(false)
const saving = ref(false)
const saveState = ref('idle')

const sidebarWidth = ref(260)
const isClonePane = computed(() => props.paneKey === 'clone')
const sidebarCollapsedStorageKey = () => (isClonePane.value ? `${SIDEBAR_COLLAPSED_KEY}:clone` : SIDEBAR_COLLAPSED_KEY)
const sidebarCollapsed = ref(localStorage.getItem(sidebarCollapsedStorageKey()) === '1')
const isResizing = ref(false)
function toggleSidebarCollapsed() {
  sidebarCollapsed.value = !sidebarCollapsed.value
  try {
    localStorage.setItem(sidebarCollapsedStorageKey(), sidebarCollapsed.value ? '1' : '0')
  } catch { /* storage can be disabled */ }
  nextTick(() => updateNoteIndicator())
}
const rootRef = ref(null)
const listRef = ref(null)
const indicatorRef = ref(null)
const searchQuery = ref('')
const noteArchiveMode = ref('active')
const filtersCollapsed = ref(localStorage.getItem(FILTERS_COLLAPSED_KEY) === '1')
const selectedCategory = ref('')
const showCategoryManager = ref(false)
const newCategoryName = ref('')
const toolbarCollapsed = ref(localStorage.getItem(TOOLBAR_COLLAPSED_KEY) === '0')
const sidebarSwitchingMode = ref(false)
// 首次加载（尤其是分身每次重新挂载）时不播放列表入场动画，避免便签条目先下沉再回位。
const listMotionMuted = ref(true)
let listMotionTimer = null
function muteListMotion() {
  if (listMotionTimer) {
    window.clearTimeout(listMotionTimer)
    listMotionTimer = null
  }
  listMotionMuted.value = true
}
function releaseListMotion() {
  if (listMotionTimer) window.clearTimeout(listMotionTimer)
  listMotionTimer = window.setTimeout(() => {
    listMotionMuted.value = false
    listMotionTimer = null
  }, 380)
}
// 便签界面被 v-show 隐藏再显示时，指示条、分段滑块与图标动画会从 0 重新量测并重播；
// 观察根节点的可见性，隐藏期间保持静音，重新显示时等量测完成再放开过渡，便签直接出现。
let revealObserver = null
function observeReveal() {
  if (typeof IntersectionObserver === 'undefined' || !rootRef.value) return
  revealObserver = new IntersectionObserver(entries => {
    const visible = entries.some(entry => entry.isIntersecting)
    if (!visible) {
      muteListMotion()
    } else if (listMotionMuted.value) {
      releaseListMotion()
    }
  }, { threshold: 0 })
  revealObserver.observe(rootRef.value)
}

const selectedNote = ref(null)
const archiveModeSelection = { active: null, archived: null }
const editTitle = ref('')
const editContent = ref('')
const selectedNoteCategory = ref('')
const contentRef = ref(null)
const previewRef = ref(null)
const workspaceRef = ref(null)
const previewSelection = ref(null)
const noteContextMenu = ref({ visible: false, x: 0, y: 0, note: null, targets: [] })
const selectedNoteIds = ref([])
const noteSelectionAnchorId = ref('')
const menuTargetNotes = computed(() => {
  const ids = noteContextMenu.value.targets?.length
    ? noteContextMenu.value.targets.map(item => item.id)
    : (noteContextMenu.value.note ? [noteContextMenu.value.note.id] : [])
  return ids.map(id => notes.value.find(item => item.id === id)).filter(Boolean)
})
const contextAllPinned = computed(() => menuTargetNotes.value.length > 0 && menuTargetNotes.value.every(note => note.is_pinned))
const contextAllArchived = computed(() => menuTargetNotes.value.length > 0 && menuTargetNotes.value.every(note => note.is_archived))
const imageBaseDir = ref('')
const splitRatio = ref(0.5)
const editorMode = ref('preview')
const editorModeRef = ref(null)
const editorModeIndex = computed(() => ({ edit: 0, split: 1, preview: 2 }[editorMode.value] ?? 0))
const { thumbStyle: editorThumbStyle } = useSlidingThumb(editorModeRef, editorModeIndex)
const noteIndicatorStyle = ref({ opacity: 0 })

const NOTE_FONT_SIZE = 13
const ZOOM_MIN = 0.75
const ZOOM_MAX = 2.5
const readZoomMap = () => {
  try {
    const parsed = JSON.parse(localStorage.getItem(ZOOM_KEY) || '{}')
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}
const zoomByNote = readZoomMap()
const editorZoom = ref(1)
const previewZoom = ref(1)
const activeZoomPane = ref('editor')
const editorFontSize = computed(() => Math.round(NOTE_FONT_SIZE * editorZoom.value * 10) / 10)
const previewFontSize = computed(() => Math.round(NOTE_FONT_SIZE * previewZoom.value * 10) / 10)
const clampZoom = value => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(Number(value) * 100) / 100))

let saveTimer = null
let savePromise = null
let saveSeq = 0
let saveStateTimer = null
let reloadTimer = null
let loadToken = 0
let unsubscribe = null
let unsubscribeHubNotes = null
let unsubscribeProject = null
let unsubscribeNotesLive = null
let sidebarSwitchTimer = null
let persistTimer = null
let noteRefreshTimer = null
let listResizeObserver = null

const canUseNotes = computed(() => status.value.available && (status.value.local || status.value.linked))
const sidebarStatusText = computed(() => {
  if (!status.value.available) return status.value.error || '便签暂时不可用'
  if (!status.value.linked && !status.value.local) return '便签暂时不可用'
  return ''
})
const allCategories = computed(() => {
  const set = new Set([...categories.value, ...notes.value.map(note => note.category).filter(Boolean)])
  return [...set].sort((a, b) => a.localeCompare(b, 'zh-CN'))
})
const hasActiveFilters = computed(() => Boolean(selectedCategory.value || searchQuery.value.trim()))
const toggleFilters = () => {
  filtersCollapsed.value = !filtersCollapsed.value
  try { localStorage.setItem(FILTERS_COLLAPSED_KEY, filtersCollapsed.value ? '1' : '0') } catch { /* storage can be disabled */ }
}
const toggleToolbar = () => {
  toolbarCollapsed.value = !toolbarCollapsed.value
  try { localStorage.setItem(TOOLBAR_COLLAPSED_KEY, toolbarCollapsed.value ? '0' : '1') } catch { /* storage can be disabled */ }
}

const sortedNotes = computed(() => [...notes.value].sort((a, b) => {
  const pinned = Number(Boolean(b.is_pinned)) - Number(Boolean(a.is_pinned))
  if (pinned) return pinned
  const byTime = String(b.updated_at || '').localeCompare(String(a.updated_at || ''))
  if (byTime) return byTime
  return Number(b.id) - Number(a.id)
}))
const activeNoteCount = computed(() => sortedNotes.value.filter(note => !note.is_archived).length)
const archivedNoteCount = computed(() => sortedNotes.value.filter(note => note.is_archived).length)

const filteredNotes = computed(() => {
  const list = noteArchiveMode.value === 'archived'
    ? sortedNotes.value.filter(note => note.is_archived)
    : sortedNotes.value.filter(note => !note.is_archived)
  const byCategory = selectedCategory.value
    ? list.filter(note => selectedCategory.value === '__none__' ? !note.category : note.category === selectedCategory.value)
    : list
  const needle = searchQuery.value.trim().toLowerCase()
  if (!needle) return byCategory
  return byCategory.filter(note =>
    (note.title && String(note.title).toLowerCase().includes(needle)) ||
    (note.content && String(note.content).toLowerCase().includes(needle))
  )
})

const sidebarEmptyText = computed(() => {
  if (!status.value.available) return '便签暂时不可用'
  if (!status.value.linked && !status.value.local) return '便签暂时不可用'
  if (searchQuery.value) return '没有找到匹配的便签'
  return noteArchiveMode.value === 'archived' ? '归档箱是空的' : '还没有便签'
})

const searchPlaceholder = computed(() =>
  noteArchiveMode.value === 'archived' ? '搜索归档便签...' : '搜索便签...'
)

const charCount = computed(() => editContent.value?.length || 0)

const saveStatusText = computed(() => ({
  saving: '保存中...',
  saved: '已保存',
  dirty: '未保存',
  error: '保存失败，点击重试',
  conflict: '有冲突'
}[saveState.value] || ''))

const showPreviewHeader = computed(() => {
  if (editorMode.value !== 'preview' && editorMode.value !== 'split') return false
  const content = editContent.value || ''
  const firstLine = content.split('\n').find(line => line.trim() !== '') || ''
  if (/^\s{0,3}#\s+\S/.test(firstLine)) return false
  if (/^\s*<h1[\s>]/i.test(firstLine)) return false
  return true
})

function loadZoomForNote(id) {
  const saved = id ? zoomByNote[String(id)] : null
  editorZoom.value = clampZoom(saved?.editor ?? 1)
  previewZoom.value = clampZoom(saved?.preview ?? 1)
}
function persistZoomForNote() {
  const id = selectedNote.value?.id
  if (!id) return
  zoomByNote[String(id)] = { editor: editorZoom.value, preview: previewZoom.value }
  try { localStorage.setItem(ZOOM_KEY, JSON.stringify(zoomByNote)) } catch { /* storage can be disabled */ }
}
function resolveZoomPane() {
  if (editorMode.value === 'edit') return 'editor'
  if (editorMode.value === 'preview') return 'preview'
  return activeZoomPane.value
}
function applyNoteZoom(pane, delta) {
  if (pane === 'editor') editorZoom.value = clampZoom(editorZoom.value + delta)
  else previewZoom.value = clampZoom(previewZoom.value + delta)
  persistZoomForNote()
}
function resetNoteZoom(pane) {
  if (pane === 'editor') editorZoom.value = 1
  else previewZoom.value = 1
  persistZoomForNote()
}
let lastWheelZoomAt = 0
function handleZoomWheel(pane, event) {
  if (!(event.ctrlKey || event.metaKey)) return
  event.preventDefault()
  event.stopPropagation()
  if (!event.deltaY) return
  const now = Date.now()
  if (now - lastWheelZoomAt < 50) return
  lastWheelZoomAt = now
  activeZoomPane.value = pane
  applyNoteZoom(pane, event.deltaY < 0 ? 0.1 : -0.1)
}
function handleZoomKey(event) {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return false
  const key = event.key
  const code = event.code
  const zoomIn = key === '+' || key === '=' || code === 'Equal' || code === 'NumpadAdd'
  const zoomOut = key === '-' || key === '_' || code === 'Minus' || code === 'NumpadSubtract'
  const zoomReset = key === '0' || code === 'Digit0' || code === 'Numpad0'
  if (!zoomIn && !zoomOut && !zoomReset) return false
  event.preventDefault()
  event.stopPropagation()
  const pane = resolveZoomPane()
  if (zoomIn) applyNoteZoom(pane, 0.1)
  else if (zoomOut) applyNoteZoom(pane, -0.1)
  else resetNoteZoom(pane)
  return true
}

watch(() => selectedNote.value?.id, id => loadZoomForNote(id), { immediate: true })

function formatDate(value) {
  if (!value) return ''
  const date = new Date(String(value).includes('T') ? value : String(value).replace(' ', 'T'))
  if (Number.isNaN(date.getTime())) return String(value).slice(5, 16)
  const now = new Date()
  if (date.toDateString() === now.toDateString()) return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  if (date.toDateString() === new Date(now - 86400000).toDateString()) return '昨天'
  return `${date.getMonth() + 1}月${date.getDate()}日`
}
function formatFullDate(value) {
  if (!value) return ''
  const date = new Date(String(value).includes('T') ? value : String(value).replace(' ', 'T'))
  if (Number.isNaN(date.getTime())) return String(value).slice(0, 16)
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}
const previewTextCache = new Map()
function renderMarkdownPreview(note) {
  const content = note?.content
  if (!content) return '无内容'
  const key = `${note.id || ''}:${note.content_hash || note.updated_at || ''}:${String(content).length}`
  const cached = previewTextCache.get(key)
  if (cached !== undefined) return cached
  // List rows only need the first sentence; long notes can be megabytes.
  const text = extractPreview(String(content).slice(0, 2000), 120)
  if (previewTextCache.size > 600) previewTextCache.clear()
  previewTextCache.set(key, text)
  return text
}

/* ------------------------------------------------------------------ */
/* notes data + saving                                                 */
/* ------------------------------------------------------------------ */

function listSignature(list) {
  return (list || []).map(note => [note.id, note.title, note.content_hash, note.category, note.is_pinned ? 1 : 0, note.is_archived ? 1 : 0, note.updated_at].join('\u0001')).join('\u0002')
}
function ensureLocalCategory(name) {
  const value = String(name || '').trim()
  if (!value) return
  if (!categories.value.includes(value)) categories.value = [...categories.value, value].sort((a, b) => a.localeCompare(b, 'zh-CN'))
}
async function fetchCategories() {
  try {
    const result = await api.listBongmasterCategories(props.projectId)
    categories.value = (Array.isArray(result) ? result : []).map(item => String(item)).filter(Boolean)
  } catch {
    categories.value = []
  }
}
function replaceNote(note) {
  if (!note) return
  const index = notes.value.findIndex(item => item.id === note.id)
  if (index === -1) notes.value = [note, ...notes.value]
  else notes.value = notes.value.map(item => item.id === note.id ? note : item)
}
function scheduleIdleSaveState() {
  clearTimeout(saveStateTimer)
  saveStateTimer = setTimeout(() => { if (saveState.value === 'saved') saveState.value = 'idle' }, 2000)
}
function cancelPendingSave() {
  clearTimeout(saveTimer)
  saveTimer = null
  if (!saving.value && dirty.value && !conflict.value) {
    dirty.value = false
    saveState.value = 'idle'
  }
}
function markDirty() {
  if (!selectedNote.value) return
  dirty.value = true
  if (saveState.value !== 'conflict') saveState.value = 'dirty'
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => { runSave() }, 900)
}
function saveSnapshot() {
  return {
    noteId: selectedNote.value?.id ?? null,
    title: editTitle.value,
    content: editContent.value,
    category: selectedNoteCategory.value,
    is_pinned: selectedNote.value?.is_pinned ?? false,
    is_archived: selectedNote.value?.is_archived ?? false
  }
}
async function runSave() {
  clearTimeout(saveTimer)
  saveTimer = null
  if (!selectedNote.value || !dirty.value || saving.value || conflict.value) return { saved: false }
  const seq = ++saveSeq
  const noteId = selectedNote.value.id
  const data = saveSnapshot()
  saving.value = true
  saveState.value = 'saving'
  notice.value = ''
  savePromise = (async () => {
    try {
      const result = await api.updateBongmasterNote(props.projectId, noteId, {
        title: data.title,
        content: data.content,
        category: data.category,
        is_pinned: data.is_pinned,
        is_archived: data.is_archived
      }, baselineHash.value)
      if (result?.conflict) {
        conflict.value = result.note
        saveState.value = 'conflict'
        return { saved: false, conflict: true }
      }
      if (seq < saveSeq) return { saved: false, stale: true }
      const saved = result?.note
      if (!saved) throw new Error('保存返回空结果')
      replaceNote(saved)
      if (saved.category) ensureLocalCategory(saved.category)
      if (selectedNote.value?.id === noteId) {
        baselineHash.value = saved.content_hash || ''
        const unchanged = editTitle.value === data.title &&
          editContent.value === data.content &&
          selectedNoteCategory.value === data.category &&
          Boolean(selectedNote.value.is_pinned) === Boolean(data.is_pinned) &&
          Boolean(selectedNote.value.is_archived) === Boolean(data.is_archived)
        if (unchanged) {
          selectedNote.value = { ...saved }
          dirty.value = false
          saveState.value = 'saved'
          scheduleIdleSaveState()
        } else {
          markDirty()
        }
      }
      return { saved: true, note: saved }
    } catch (failure) {
      saveState.value = 'error'
      notice.value = errorMessage(failure)
      return { saved: false, error: true }
    } finally {
      saving.value = false
      savePromise = null
    }
  })()
  return savePromise
}
async function flushPendingSave() {
  clearTimeout(saveTimer)
  saveTimer = null
  if (savePromise) await savePromise
  if (dirty.value && !conflict.value) return runSave()
  return { saved: false }
}
async function updateSelectedFields(patch = {}) {
  if (!selectedNote.value) return null
  await flushPendingSave()
  if (conflict.value) return null
  const note = selectedNote.value
  const payload = {
    title: editTitle.value,
    content: editContent.value,
    category: selectedNoteCategory.value,
    is_pinned: Boolean(note.is_pinned),
    is_archived: Boolean(note.is_archived),
    ...patch
  }
  try {
    const result = await api.updateBongmasterNote(props.projectId, note.id, payload, baselineHash.value)
    if (result?.conflict) {
      conflict.value = result.note
      saveState.value = 'conflict'
      return null
    }
    const saved = result?.note
    if (!saved) throw new Error('保存返回空结果')
    replaceNote(saved)
    if (saved.category) ensureLocalCategory(saved.category)
    if (selectedNote.value?.id === saved.id) selectedNote.value = { ...selectedNote.value, ...saved }
    baselineHash.value = saved.content_hash || ''
    dirty.value = false
    saveState.value = 'saved'
    scheduleIdleSaveState()
    return saved
  } catch (failure) {
    saveState.value = 'error'
    notice.value = errorMessage(failure)
    return null
  }
}

function applyNoteSelection(note) {
  selectedNote.value = note ? { ...note } : null
  editTitle.value = note?.title || ''
  editContent.value = note?.content || ''
  selectedNoteCategory.value = note?.category || ''
  baselineHash.value = note?.content_hash || ''
  previewSelection.value = null
  conflict.value = null
  dirty.value = false
  saveState.value = 'idle'
  clearTimeout(saveTimer)
  saveTimer = null
  clearTimeout(saveStateTimer)
}
function clearSelection() {
  applyNoteSelection(null)
}
function rememberNoteSelection(note) {
  if (!note || note.id == null) return
  archiveModeSelection[note.is_archived ? 'archived' : 'active'] = note.id
}
function forgetNoteSelection(noteId) {
  if (archiveModeSelection.active === noteId) archiveModeSelection.active = null
  if (archiveModeSelection.archived === noteId) archiveModeSelection.archived = null
}
function beginArchiveSwitch() {
  sidebarSwitchingMode.value = true
  if (sidebarSwitchTimer !== null) window.clearTimeout(sidebarSwitchTimer)
  sidebarSwitchTimer = window.setTimeout(() => {
    sidebarSwitchingMode.value = false
    sidebarSwitchTimer = null
  }, 360)
}

async function load({ silent = false } = {}) {
  const current = ++loadToken
  if (!silent) {
    loading.value = true
    notice.value = ''
  }
  try {
    const result = await api.listBongmasterNotes(props.projectId)
    if (current !== loadToken) return
    const nextStatus = {
      available: result?.available !== false,
      linked: result?.linked !== false,
      local: result?.local === true,
      error: result?.error || '',
      path: result?.path || ''
    }
    if (JSON.stringify(nextStatus) !== JSON.stringify(status.value)) status.value = nextStatus
    if (!nextStatus.available || (!nextStatus.linked && !nextStatus.local)) {
      notes.value = []
      clearSelection()
      fetchCategories()
      return
    }
    const nextNotes = Array.isArray(result?.notes) ? result.notes : []
    const changed = listSignature(nextNotes) !== listSignature(notes.value)
    if (changed) {
      notes.value = nextNotes
      const known = new Set(nextNotes.map(note => note.id))
      selectedNoteIds.value = selectedNoteIds.value.filter(id => known.has(id))
      if (noteSelectionAnchorId.value !== '' && noteSelectionAnchorId.value != null && !known.has(noteSelectionAnchorId.value)) {
        noteSelectionAnchorId.value = ''
      }
      fetchCategories()
    }
    if (selectedNote.value) {
      const updated = notes.value.find(note => note.id === selectedNote.value.id)
      if (!updated) {
        clearSelection()
      } else if (Boolean(updated.is_archived) !== (noteArchiveMode.value === 'archived')) {
        clearSelection()
      } else if (!dirty.value && !saving.value && !conflict.value) {
        const same = updated.content_hash === baselineHash.value &&
          updated.title === editTitle.value &&
          updated.category === selectedNoteCategory.value &&
          Boolean(updated.is_pinned) === Boolean(selectedNote.value.is_pinned) &&
          Boolean(updated.is_archived) === Boolean(selectedNote.value.is_archived)
        if (!same) applyNoteSelection(updated)
      } else if (dirty.value && updated.content_hash !== baselineHash.value) {
        conflict.value = updated
        saveState.value = 'conflict'
      }
    }
  } catch (failure) {
    if (current === loadToken) notice.value = errorMessage(failure)
  } finally {
    if (current === loadToken) loading.value = false
  }
}
function scheduleReload() {
  if (dirty.value || saving.value) return
  clearTimeout(reloadTimer)
  reloadTimer = window.setTimeout(() => { load({ silent: true }) }, 200)
}
function onVisibility() {
  if (document.hidden) {
    if (dirty.value) flushPendingSave()
  } else {
    scheduleReload()
  }
}

async function selectNote(note, options = {}) {
  closeNoteContextMenu()
  if (!note) return
  if (selectedNote.value?.id === note.id) {
    if (options.mode && options.mode !== editorMode.value) setEditorMode(options.mode)
    return
  }
  await flushPendingSave()
  if (conflict.value) return
  if (selectedNote.value) {
    const position = captureContentPosition()
    if (position) scrollPositions.set(selectedNote.value.id, position)
  }
  const noteChanged = selectedNote.value?.id !== note.id
  if (noteChanged && !options.keepMode) {
    editorMode.value = options.mode || 'preview'
  }
  applyNoteSelection(note)
  rememberNoteSelection(note)
  if (options.focus === false) return
  nextTick(() => {
    if (contentRef.value) contentRef.value.focus()
    if (noteChanged) restoreNoteScroll(note.id)
  })
}

async function createNewNote() {
  if (!canUseNotes.value) return
  await flushPendingSave()
  if (conflict.value) return
  if (noteArchiveMode.value === 'archived') {
    noteArchiveMode.value = 'active'
    beginArchiveSwitch()
  }
  const category = selectedCategory.value && selectedCategory.value !== '__none__' ? selectedCategory.value : ''
  try {
    const note = await api.createBongmasterNote(props.projectId, { title: '', content: '', category })
    if (!note) return
    if (category) ensureLocalCategory(category)
    notes.value = [note, ...notes.value]
    await selectNote(note, { mode: 'edit' })
    nextTick(() => { contentRef.value?.focusTitle?.() })
  } catch (failure) {
    notice.value = errorMessage(failure)
  }
}

async function setNoteArchiveMode(mode) {
  if (mode !== 'active' && mode !== 'archived') return
  if (noteArchiveMode.value === mode) return
  if (selectedNote.value) rememberNoteSelection(selectedNote.value)
  await flushPendingSave()
  if (conflict.value) return
  beginArchiveSwitch()
  noteArchiveMode.value = mode
  selectedNoteIds.value = []
  noteSelectionAnchorId.value = ''
  const visibleNotes = filteredNotes.value
  const rememberedId = archiveModeSelection[mode]
  const target = visibleNotes.find(note => note.id === rememberedId) || visibleNotes[0] || null
  if (target) {
    await selectNote(target, { keepMode: true, focus: false })
    return
  }
  clearSelection()
}

async function updateNoteCategory() {
  if (!selectedNote.value) return
  if (selectedNoteCategory.value) ensureLocalCategory(selectedNoteCategory.value)
  markDirty()
  await runSave()
}

async function togglePin() {
  if (!selectedNote.value) return
  const nextPinned = !selectedNote.value.is_pinned
  await updateSelectedFields({ is_pinned: nextPinned })
}

async function toggleArchiveCurrentNote() {
  if (!selectedNote.value) return
  const shouldArchive = !selectedNote.value.is_archived
  const noteId = selectedNote.value.id
  const saved = await updateSelectedFields({ is_archived: shouldArchive })
  if (!saved) return
  forgetNoteSelection(noteId)
  archiveModeSelection[shouldArchive ? 'archived' : 'active'] = noteId
  clearSelection()
}

async function deleteNoteWithUndo(note) {
  if (!note) return false
  return deleteNotesWithUndo([note])
}

async function deleteCurrentNote() {
  if (!selectedNote.value) return
  const deleted = await deleteNoteWithUndo(selectedNote.value)
  if (deleted) clearSelection()
}

async function createCategory() {
  const name = newCategoryName.value.trim()
  if (!name || !canUseNotes.value) return
  try {
    const result = await api.createBongmasterCategory(props.projectId, name)
    if (typeof result !== 'string') await fetchCategories()
    else categories.value = result
    newCategoryName.value = ''
  } catch (failure) {
    alert('创建分类失败: ' + errorMessage(failure))
  }
}
async function deleteCategory(name) {
  if (!name) return
  if (!confirm(`确定要删除分类 "${name}" 吗？该分类下的便签将变为无分类。`)) return
  try {
    await api.deleteBongmasterCategory(props.projectId, name)
    await fetchCategories()
    if (selectedCategory.value === name) selectedCategory.value = ''
    notes.value = notes.value.map(note => note.category === name ? { ...note, category: '' } : note)
    if (selectedNoteCategory.value === name) selectedNoteCategory.value = ''
    if (selectedNote.value?.category === name) selectedNote.value = { ...selectedNote.value, category: '' }
    await load({ silent: true })
  } catch (failure) {
    alert('删除分类失败: ' + errorMessage(failure))
  }
}
function closeCategoryManager() {
  showCategoryManager.value = false
  newCategoryName.value = ''
}

function loadRemote() {
  if (!conflict.value) return
  const remote = conflict.value
  replaceNote(remote)
  applyNoteSelection(remote)
}
async function overwriteRemote() {
  if (!conflict.value || !selectedNote.value) return
  conflict.value = null
  baselineHash.value = ''
  dirty.value = true
  saveState.value = 'dirty'
  await runSave()
}
function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function appendMappedChar(target, char, sourceIndex) {
  target.text += char
  target.map.push(sourceIndex)
}

function findClosingParen(source, start) {
  let depth = 0
  for (let i = start; i < source.length; i++) {
    if (source[i] === '\\') {
      i += 1
      continue
    }
    if (source[i] === '(') depth += 1
    if (source[i] === ')') {
      if (depth === 0) return i
      depth -= 1
    }
  }
  return -1
}

function getMarkdownLinePrefixLength(line) {
  const heading = line.match(/^#{1,6}\s+/)
  if (heading) return heading[0].length

  const quote = line.match(/^>\s?/)
  if (quote) return quote[0].length

  const task = line.match(/^\s{0,3}[-*+]\s+\[[ xX]\]\s+/)
  if (task) return task[0].length

  const unordered = line.match(/^\s{0,3}[-*+]\s+/)
  if (unordered) return unordered[0].length

  const ordered = line.match(/^\s{0,3}\d+\.\s+/)
  if (ordered) return ordered[0].length

  return 0
}

function isTableSeparatorLine(line) {
  return /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line)
}

function buildMarkdownPlainTextMap(source) {
  const result = { text: '', map: [] }
  let i = 0
  let isLineStart = true
  let inFence = false
  let fenceMarker = ''

  while (i < source.length) {
    if (isLineStart) {
      const lineEnd = source.indexOf('\n', i)
      const end = lineEnd === -1 ? source.length : lineEnd
      const line = source.slice(i, end)
      const fence = line.match(/^\s*(`{3,}|~{3,})/)

      if (fence) {
        const marker = fence[1][0]
        if (!inFence) {
          inFence = true
          fenceMarker = marker
        } else if (marker === fenceMarker) {
          inFence = false
          fenceMarker = ''
        }
        i = lineEnd === -1 ? source.length : lineEnd + 1
        isLineStart = true
        continue
      }

      if (!inFence && isTableSeparatorLine(line)) {
        i = lineEnd === -1 ? source.length : lineEnd + 1
        isLineStart = true
        continue
      }

      if (!inFence) {
        i += getMarkdownLinePrefixLength(line)
      }
    }

    const char = source[i]

    if (char === '\n') {
      appendMappedChar(result, char, i)
      i += 1
      isLineStart = true
      continue
    }

    isLineStart = false

    if (!inFence && char === '\\' && /[\\`*_[\]()>#+\-.!|{}]/.test(source[i + 1] || '')) {
      appendMappedChar(result, source[i + 1], i + 1)
      i += 2
      continue
    }

    if (!inFence && source.startsWith('![', i)) {
      const altEnd = source.indexOf(']', i + 2)
      if (altEnd !== -1 && source[altEnd + 1] === '(') {
        const imageEnd = findClosingParen(source, altEnd + 2)
        if (imageEnd !== -1) {
          i = imageEnd + 1
          continue
        }
      }
    }

    if (!inFence && char === '[') {
      const labelEnd = source.indexOf(']', i + 1)
      if (labelEnd !== -1 && source[labelEnd + 1] === '(') {
        i += 1
        continue
      }
    }

    if (!inFence && char === ']' && source[i + 1] === '(') {
      const linkEnd = findClosingParen(source, i + 2)
      if (linkEnd !== -1) {
        i = linkEnd + 1
        continue
      }
    }

    if (!inFence && char === '<') {
      const tagEnd = source.indexOf('>', i + 1)
      const tag = tagEnd !== -1 ? source.slice(i, tagEnd + 1) : ''
      if (/^<\/?[A-Za-z][^>]*>$/.test(tag) || /^<!--[\s\S]*-->$/.test(tag)) {
        i = tagEnd + 1
        continue
      }
    }

    if (!inFence) {
      const twoCharMarker = source.slice(i, i + 2)
      if ((twoCharMarker === '**' || twoCharMarker === '__' || twoCharMarker === '~~') && source.indexOf(twoCharMarker, i + 2) !== -1) {
        i += 2
        continue
      }
      if ((char === '*' || char === '_' || char === '`' || char === '$') && source.indexOf(char, i + 1) !== -1) {
        i += 1
        continue
      }
      if (char === '|' && source.slice(source.lastIndexOf('\n', i) + 1, source.indexOf('\n', i) === -1 ? source.length : source.indexOf('\n', i)).includes('|')) {
        i += 1
        continue
      }
    }

    appendMappedChar(result, char, i)
    i += 1
  }

  return result
}

function normalizePreviewText(value) {
  return (value || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim()
}

function findMappedPreviewRange(plainText, { selectedText, before, after, startOffset, endOffset }) {
  const hasOffsets = Number.isInteger(startOffset) && Number.isInteger(endOffset)
  if (hasOffsets && startOffset >= 0 && endOffset > startOffset && endOffset <= plainText.length) {
    const candidate = plainText.slice(startOffset, endOffset)
    if (normalizePreviewText(candidate) === normalizePreviewText(selectedText)) {
      return { start: startOffset, end: endOffset }
    }
  }

  const selected = selectedText || ''
  const needles = [selected, selected.trim()].filter(Boolean)
  const candidates = []

  for (const needle of [...new Set(needles)]) {
    let idx = plainText.indexOf(needle)
    while (idx !== -1) {
      candidates.push({ start: idx, end: idx + needle.length })
      idx = plainText.indexOf(needle, idx + Math.max(1, needle.length))
    }
  }

  if (!candidates.length && selected.trim()) {
    const pattern = new RegExp(escapeRegExp(selected.trim()).replace(/\s+/g, '\\s+'), 'g')
    let match
    while ((match = pattern.exec(plainText)) !== null) {
      candidates.push({ start: match.index, end: match.index + match[0].length })
    }
  }

  if (!candidates.length) return null

  let best = candidates[0]
  let bestScore = -1
  for (const candidate of candidates) {
    const ctxBefore = plainText.slice(Math.max(0, candidate.start - 40), candidate.start)
    const ctxAfter = plainText.slice(candidate.end, candidate.end + 40)
    let score = 0
    const beforeHint = before ? before.slice(-20) : ''
    const afterHint = after ? after.slice(0, 20) : ''
    if (beforeHint && ctxBefore.endsWith(beforeHint)) score += beforeHint.length
    if (afterHint && ctxAfter.startsWith(afterHint)) score += afterHint.length
    if (hasOffsets) score -= Math.abs(candidate.start - startOffset) / 100
    if (score > bestScore) {
      bestScore = score
      best = candidate
    }
  }

  return best
}

function mapPreviewSelectionToMarkdown(content, selection) {
  const plain = buildMarkdownPlainTextMap(content)
  const previewRange = findMappedPreviewRange(plain.text, selection)
  if (!previewRange) return null

  const start = plain.map[previewRange.start]
  const end = plain.map[Math.max(previewRange.start, previewRange.end - 1)] + 1
  if (!Number.isInteger(start) || !Number.isInteger(end) || end <= start) return null

  return { start, end }
}

function mapPreviewPointToMarkdown(content, selection) {
  const plain = buildMarkdownPlainTextMap(content)
  const previewRange = findMappedPreviewRange(plain.text, selection)
  if (!previewRange) return null

  const localOffset = Math.max(
    0,
    Math.min(selection.localOffset || 0, previewRange.end - previewRange.start)
  )
  const previewOffset = Math.min(
    plain.map.length - 1,
    previewRange.start + localOffset
  )
  const markdownOffset = plain.map[previewOffset]
  return Number.isInteger(markdownOffset) ? markdownOffset : null
}

function buildPreviewLocateContext(content, markdownOffset) {
  const plain = buildMarkdownPlainTextMap(content)
  if (!plain.text.length || !plain.map.length) return null

  let previewOffset = plain.map.findIndex(sourceOffset => sourceOffset >= markdownOffset)
  if (previewOffset === -1) {
    previewOffset = plain.map.length - 1
  }

  return {
    before: plain.text.slice(Math.max(0, previewOffset - 64), previewOffset),
    after: plain.text.slice(previewOffset, previewOffset + 64),
    offsetRatio: previewOffset / Math.max(1, plain.text.length - 1)
  }
}

const handleJumpToLine = ({ type, text }) => {
  if (type !== 'heading' || !text || editorMode.value === 'preview') return
  const lines = editContent.value.split('\n')
  const pattern = new RegExp(`^#{1,6}\\s+${escapeRegExp(text)}\\s*$`)
  const lineIndex = lines.findIndex(line => pattern.test(line.trim()))
  if (lineIndex !== -1) {
    nextTick(() => {
      contentRef.value?.scrollToLine(lineIndex)
    })
  }
}

const handlePreviewSelectionChange = ({ selectedText, before, after, startOffset, endOffset }) => {
  if (!selectedText || editorMode.value === 'edit') return

  const content = editContent.value
  if (!content || !selectedNote.value) return

  const mappedRange = mapPreviewSelectionToMarkdown(content, { selectedText, before, after, startOffset, endOffset })
  if (!mappedRange) return

  previewSelection.value = {
    noteId: selectedNote.value.id,
    start: mappedRange.start,
    end: mappedRange.end
  }

  if (editorMode.value === 'split') {
    nextTick(() => {
      contentRef.value?.setSelection(mappedRange.start, mappedRange.end)
    })
  }
}

const handleEditorLocateRequest = ({ offset }) => {
  if (!Number.isInteger(offset)) return
  const locateContext = buildPreviewLocateContext(editContent.value, offset)
  if (!locateContext) return

  if (editorMode.value === 'edit') {
    editorMode.value = 'split'
  }
  nextTick(() => {
    previewRef.value?.locateTextContext?.(locateContext)
  })
}

const handlePreviewLocateRequest = (selection) => {
  const markdownOffset = mapPreviewPointToMarkdown(editContent.value, selection)
  if (!Number.isInteger(markdownOffset)) return

  if (editorMode.value !== 'split') return
  nextTick(() => {
    contentRef.value?.locateOffset?.(markdownOffset)
  })
}


async function applyMarkdownCommand(command) {
  if (editorMode.value === 'preview') {
    previewRef.value?.applyCommand?.(command)
    return
  }
  if (contentRef.value) {
    contentRef.value.applyCommand?.(command)
    return
  }
  const selection = previewSelection.value
  if (!selection || selection.noteId !== selectedNote.value?.id) return
  const result = applyMarkdownCommandToValue(editContent.value, selection.start, selection.end, command)
  if (result.value === editContent.value) return
  editContent.value = result.value
  previewSelection.value = { noteId: selection.noteId, start: result.selectionStart, end: result.selectionEnd }
  markDirty()
}

function closeNoteContextMenu() {
  noteContextMenu.value = { visible: false, x: 0, y: 0, note: null, targets: [] }
}
function onNoteItemClick(note, event) {
  if (!note) return
  if (event?.shiftKey && noteSelectionAnchorId.value !== '' && noteSelectionAnchorId.value != null) {
    const ids = filteredNotes.value.map(item => item.id)
    const anchor = ids.indexOf(noteSelectionAnchorId.value)
    const target = ids.indexOf(note.id)
    if (anchor >= 0 && target >= 0) {
      const [start, end] = anchor <= target ? [anchor, target] : [target, anchor]
      selectedNoteIds.value = ids.slice(start, end + 1)
      closeNoteContextMenu()
      return
    }
  }
  selectedNoteIds.value = [note.id]
  noteSelectionAnchorId.value = note.id
  selectNote(note)
}
async function openNoteContextMenu(note, event) {
  const menuWidth = 204
  const menuHeight = 340
  const x = Math.max(8, Math.min(event.clientX, window.innerWidth - menuWidth - 8))
  const y = Math.max(8, Math.min(event.clientY, window.innerHeight - menuHeight - 8))
  if (selectedNoteIds.value.includes(note.id) && selectedNoteIds.value.length > 1) {
    const targets = notes.value.filter(item => selectedNoteIds.value.includes(item.id))
    noteContextMenu.value = { visible: true, x, y, note: targets.find(item => item.id === note.id) || note, targets }
    return
  }
  selectedNoteIds.value = [note.id]
  noteSelectionAnchorId.value = note.id
  if (selectedNote.value?.id !== note.id) {
    await selectNote(note, { focus: false, keepMode: true })
    if (selectedNote.value?.id !== note.id) return
  }
  noteContextMenu.value = { visible: true, x, y, note: notes.value.find(item => item.id === note.id) || note, targets: [note] }
}
function getContextNote() {
  const note = noteContextMenu.value.note
  return note && selectedNote.value?.id === note.id ? note : null
}
async function copyContextNoteContent() {
  const note = getContextNote()
  if (!note) return closeNoteContextMenu()
  await flushPendingSave()
  const content = selectedNote.value?.id === note.id ? editContent.value : (note.content || '')
  try {
    await navigator.clipboard.writeText(content)
  } catch {
    const textarea = document.createElement('textarea')
    textarea.value = content
    document.body.appendChild(textarea)
    textarea.select()
    document.execCommand('copy')
    textarea.remove()
  }
  closeNoteContextMenu()
}
const canOpenNoteInClone = computed(() => !isClonePane.value && typeof parallelView?.openNoteInClone === 'function')
function openContextNoteInClone() {
  const note = getContextNote()
  if (!note) return closeNoteContextMenu()
  const noteId = note.id
  closeNoteContextMenu()
  parallelView?.openNoteInClone?.(noteId)
}
async function duplicateContextNote() {
  const note = getContextNote()
  if (!note) return closeNoteContextMenu()
  await flushPendingSave()
  try {
    const duplicate = await api.createBongmasterNote(props.projectId, {
      title: `${editTitle.value || note.title || '无标题'} 副本`,
      content: editContent.value || note.content || '',
      category: selectedNoteCategory.value || note.category || ''
    })
    closeNoteContextMenu()
    if (duplicate) {
      if (duplicate.category) ensureLocalCategory(duplicate.category)
      notes.value = [duplicate, ...notes.value]
      noteArchiveMode.value = 'active'
      await selectNote(duplicate, { focus: false })
    }
  } catch (failure) {
    notice.value = errorMessage(failure)
    closeNoteContextMenu()
  }
}
async function applyNotesPatch(targets, patch) {
  const rows = (targets || []).filter(Boolean)
  if (!rows.length) return []
  const touchesSelected = rows.some(item => item.id === selectedNote.value?.id)
  if (touchesSelected) {
    await flushPendingSave()
    if (conflict.value) return []
  }
  const updated = []
  for (const target of rows) {
    try {
      const result = await api.updateBongmasterNote(props.projectId, target.id, patch)
      if (result?.conflict || !result?.note) continue
      replaceNote(result.note)
      updated.push(result.note)
    } catch (failure) {
      notice.value = errorMessage(failure)
    }
  }
  const currentSaved = updated.find(item => item.id === selectedNote.value?.id)
  if (currentSaved) {
    selectedNote.value = { ...selectedNote.value, ...currentSaved }
    baselineHash.value = currentSaved.content_hash || baselineHash.value
  }
  return updated
}
async function toggleContextNotePin() {
  const targets = menuTargetNotes.value
  if (!targets.length) return closeNoteContextMenu()
  const pinned = !contextAllPinned.value
  closeNoteContextMenu()
  await applyNotesPatch(targets, { is_pinned: pinned })
}
async function toggleContextNoteArchive() {
  const targets = menuTargetNotes.value
  if (!targets.length) return closeNoteContextMenu()
  const shouldArchive = !contextAllArchived.value
  const ids = targets.map(item => item.id)
  closeNoteContextMenu()
  const updated = await applyNotesPatch(targets, { is_archived: shouldArchive })
  for (const saved of updated) {
    forgetNoteSelection(saved.id)
    archiveModeSelection[shouldArchive ? 'archived' : 'active'] = saved.id
  }
  if (selectedNote.value && ids.includes(selectedNote.value.id) && shouldArchive !== (noteArchiveMode.value === 'archived')) {
    clearSelection()
  }
  selectedNoteIds.value = selectedNoteIds.value.filter(id => !updated.some(item => item.id === id))
}
async function deleteNotesWithUndo(targets) {
  const rows = (targets || []).filter(Boolean)
  if (!rows.length) return false
  const snapshots = rows.map(note => note.id === selectedNote.value?.id
    ? { ...note, title: editTitle.value, content: editContent.value, category: selectedNoteCategory.value }
    : { ...note })
  const includesSelected = snapshots.some(item => item.id === selectedNote.value?.id)
  if (includesSelected) cancelPendingSave()
  const deleted = []
  for (const snapshot of snapshots) {
    try {
      const result = await api.deleteBongmasterNote(props.projectId, snapshot.id)
      if (result && result.deleted === false) continue
      deleted.push(snapshot)
      notes.value = notes.value.filter(item => item.id !== snapshot.id)
      forgetNoteSelection(snapshot.id)
    } catch (failure) {
      notice.value = errorMessage(failure)
    }
  }
  if (!deleted.length) return false
  selectedNoteIds.value = selectedNoteIds.value.filter(id => !deleted.some(item => item.id === id))
  undoStore.showUndo({
    message: deleted.length === 1 ? `已删除便签「${deleted[0].title || '未命名'}」` : `已删除 ${deleted.length} 条便签`,
    undo: async () => {
      try {
        for (const snapshot of deleted) await api.restoreBongmasterNote(props.projectId, snapshot.id)
        await load({ silent: true })
      } catch (failure) {
        notice.value = errorMessage(failure)
      }
    }
  })
  return true
}
async function deleteContextNote() {
  const targets = menuTargetNotes.value
  if (!targets.length) return closeNoteContextMenu()
  const selectedId = selectedNote.value?.id
  closeNoteContextMenu()
  const deleted = await deleteNotesWithUndo(targets)
  if (deleted && selectedId != null && !notes.value.some(item => item.id === selectedId)) {
    clearSelection()
  }
}

function handleKeydown(event) {
  if (handleZoomKey(event)) return
  if (event.key === 'Escape') {
    closeNoteContextMenu()
    if (selectedNoteIds.value.length > 1) {
      selectedNoteIds.value = []
      noteSelectionAnchorId.value = ''
    }
    if (showCategoryManager.value) closeCategoryManager()
    return
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
    event.preventDefault()
    flushPendingSave()
  }
}
function handleDocumentClick(event) {
  if (noteContextMenu.value.visible && !event.target?.closest?.('.note-context-menu')) {
    closeNoteContextMenu()
  }
  if (selectedNoteIds.value.length && !event.target?.closest?.('.note-item') && !event.target?.closest?.('.note-context-menu')) {
    selectedNoteIds.value = []
    noteSelectionAnchorId.value = ''
  }
}
function handleContextMenuDismiss(event) {
  if (event?.target?.closest?.('.sidebar-list')) {
    closeNoteContextMenu()
  }
}

function startResize(event) {
  if (event.button !== 0 || sidebarCollapsed.value) return
  event.preventDefault()
  isResizing.value = true
  const startX = event.clientX
  const startWidth = sidebarWidth.value
  const onMouseMove = moveEvent => {
    sidebarWidth.value = Math.max(240, Math.min(480, startWidth + moveEvent.clientX - startX))
    updateNoteIndicator()
  }
  const onMouseUp = () => {
    isResizing.value = false
    document.removeEventListener('mousemove', onMouseMove)
    document.removeEventListener('mouseup', onMouseUp)
    updateNoteIndicator()
  }
  document.addEventListener('mousemove', onMouseMove)
  document.addEventListener('mouseup', onMouseUp)
}
function startResizeSplit(event) {
  if (event.button !== 0 || !workspaceRef.value) return
  event.preventDefault()
  const workspace = workspaceRef.value
  const rect = workspace.getBoundingClientRect()
  const resizerWidth = 12
  const onMouseMove = moveEvent => {
    const x = moveEvent.clientX - rect.left - resizerWidth / 2
    const ratio = x / Math.max(1, rect.width - resizerWidth)
    splitRatio.value = Math.max(0.25, Math.min(0.75, ratio))
  }
  const onMouseUp = () => {
    document.removeEventListener('mousemove', onMouseMove)
    document.removeEventListener('mouseup', onMouseUp)
  }
  document.addEventListener('mousemove', onMouseMove)
  document.addEventListener('mouseup', onMouseUp)
}

function updateNoteIndicator() {
  const list = listScrollEl()
  if (!list) return
  const active = list.querySelector('.note-item.active')
  if (!active) {
    noteIndicatorStyle.value = { opacity: 0 }
    return
  }
  const parent = indicatorRef.value?.offsetParent instanceof Element ? indicatorRef.value.offsetParent : list
  const parentRect = parent.getBoundingClientRect()
  const itemRect = active.getBoundingClientRect()
  // The indicator is absolutely positioned inside the scrolling list, so its
  // translate lives in content coordinates: add the container's scroll offset
  // back in, otherwise it drifts by scrollTop whenever the active row changes.
  const scrollLeft = Number(parent.scrollLeft) || 0
  const scrollTop = Number(parent.scrollTop) || 0
  noteIndicatorStyle.value = {
    opacity: 1,
    width: `${itemRect.width}px`,
    height: `${itemRect.height}px`,
    transform: `translate(${itemRect.left - parentRect.left - parent.clientLeft + scrollLeft}px, ${itemRect.top - parentRect.top - parent.clientTop + scrollTop}px)`
  }
}
function attachListObserver() {
  listResizeObserver?.disconnect()
  listResizeObserver = null
  if (typeof ResizeObserver === 'undefined') return
  const list = listScrollEl()
  if (!list) return
  listResizeObserver = new ResizeObserver(() => updateNoteIndicator())
  listResizeObserver.observe(list)
  const inner = list.querySelector('.note-list-inner')
  if (inner) listResizeObserver.observe(inner)
  const active = list.querySelector('.note-item.active')
  if (active) listResizeObserver.observe(active)
}
function refreshNoteIndicator() {
  nextTick(() => {
    attachListObserver()
    updateNoteIndicator()
    window.setTimeout(updateNoteIndicator, 160)
    // 保存后便签按 updated_at 重新排序，列表会有 320ms 的移动过渡；过渡结束再对一次位置。
    window.setTimeout(updateNoteIndicator, 380)
  })
}
watch(() => selectedNote.value?.id, refreshNoteIndicator)
watch(filteredNotes, refreshNoteIndicator, { flush: 'post' })

function currentUiStateKey() {
  return `${UI_STATE_KEY}:${props.projectId}${isClonePane.value ? ':clone' : ''}`
}
function readUiState() {
  try {
    const raw = window.localStorage.getItem(currentUiStateKey())
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}
function listScrollEl() {
  const list = listRef.value
  const el = list?.$el || (list instanceof Element ? list : null)
  if (el instanceof Element) return el
  return null
}
function previewScrollEl() {
  return previewRef.value?.$el?.querySelector?.('.markdown-preview-scroll') || null
}
function persistUiState() {
  try {
    const state = {
      noteId: selectedNote.value?.id ?? null,
      noteArchiveMode: noteArchiveMode.value,
      selectedCategory: selectedCategory.value,
      searchQuery: searchQuery.value,
      editorMode: editorMode.value,
      sidebarWidth: sidebarWidth.value,
      sidebarCollapsed: sidebarCollapsed.value,
      splitRatio: splitRatio.value
    }
    const listEl = listScrollEl()
    if (listEl) state.listScrollTop = listEl.scrollTop
    const pane = previewScrollEl()
    if (pane) state.previewScrollTop = pane.scrollTop
    window.localStorage.setItem(currentUiStateKey(), JSON.stringify(state))
  } catch { /* storage can be disabled */ }
}
function schedulePersistUiState() {
  if (persistTimer) return
  persistTimer = window.setTimeout(() => {
    persistTimer = null
    persistUiState()
  }, 300)
}
function restoreUiState(state) {
  if (!state) return
  if (Number.isFinite(state.sidebarWidth)) sidebarWidth.value = Math.max(240, Math.min(480, state.sidebarWidth))
  if (typeof state.sidebarCollapsed === 'boolean') sidebarCollapsed.value = state.sidebarCollapsed
  if (Number.isFinite(state.splitRatio)) splitRatio.value = Math.max(0.25, Math.min(0.75, state.splitRatio))
  if (EDITOR_MODES.includes(state.editorMode)) editorMode.value = state.editorMode
  if (state.noteArchiveMode === 'active' || state.noteArchiveMode === 'archived') noteArchiveMode.value = state.noteArchiveMode
  if (typeof state.selectedCategory === 'string') selectedCategory.value = state.selectedCategory
  if (typeof state.searchQuery === 'string') searchQuery.value = state.searchQuery
}
function applySavedScroll(state) {
  const listEl = listScrollEl()
  if (listEl && Number.isFinite(state.listScrollTop)) listEl.scrollTop = state.listScrollTop
  const pane = previewScrollEl()
  if (pane && Number.isFinite(state.previewScrollTop)) pane.scrollTop = state.previewScrollTop
}
function listScrollRange() {
  const listEl = listScrollEl()
  return listEl ? listEl.scrollHeight - listEl.clientHeight : null
}
function previewScrollRange() {
  const pane = previewScrollEl()
  return pane ? pane.scrollHeight - pane.clientHeight : null
}
function scrollRestored(state) {
  const listEl = listScrollEl()
  if (listEl && Number.isFinite(state.listScrollTop) && listEl.scrollTop !== state.listScrollTop) return false
  const pane = previewScrollEl()
  if (pane && Number.isFinite(state.previewScrollTop) && pane.scrollTop !== state.previewScrollTop) return false
  return true
}
let cancelScrollRestore = null
function stopScrollRestore() {
  if (cancelScrollRestore) {
    cancelScrollRestore()
    cancelScrollRestore = null
  }
  cancelScheduledScrollSync()
}
function restoreScroll(state) {
  if (!state) return
  stopScrollRestore()
  nextTick(() => {
    applySavedScroll(state)
    let lastRange = null
    let stableFrames = 0
    let frames = 0
    let stopped = false
    cancelScrollRestore = () => { stopped = true }
    const step = () => {
      if (stopped) return
      const range = `${listScrollRange()}|${previewScrollRange()}`
      if (range !== lastRange || !scrollRestored(state)) {
        applySavedScroll(state)
        stableFrames = 0
      } else {
        stableFrames += 1
      }
      lastRange = range
      frames += 1
      if ((stableFrames >= 30 && scrollRestored(state)) || frames >= 180) return
      requestAnimationFrame(step)
    }
    requestAnimationFrame(step)
  })
}

const scrollPositions = new Map()
let scrollSyncRaf = null
let scrollSyncTimer = null
function clampRatio(ratio) {
  return Number.isFinite(ratio) ? Math.max(0, Math.min(1, ratio)) : 0
}
function cancelScheduledScrollSync() {
  if (scrollSyncRaf !== null) {
    cancelAnimationFrame(scrollSyncRaf)
    scrollSyncRaf = null
  }
  if (scrollSyncTimer !== null) {
    window.clearTimeout(scrollSyncTimer)
    scrollSyncTimer = null
  }
}
function previewAnchorToSourceOffset(anchor) {
  if (!anchor?.selectedText) return null
  const content = editContent.value
  const hint = Math.round(clampRatio(anchor.offsetRatio) * content.length)
  const mapped = mapPreviewSelectionToMarkdown(content, {
    selectedText: anchor.selectedText,
    before: anchor.before,
    after: anchor.after,
    startOffset: hint,
    endOffset: hint + anchor.selectedText.length
  })
  return mapped ? mapped.start : null
}
function captureContentPosition() {
  const position = { editorRatio: null, previewRatio: null, offset: null, anchor: null }
  const editor = contentRef.value
  if (editor) {
    position.editorRatio = editor.getScrollRatio?.() ?? null
    const offset = editor.getTopOffset?.()
    if (Number.isInteger(offset)) position.offset = offset
  }
  const preview = previewRef.value
  if (preview) {
    const anchor = preview.captureTopAnchor?.() || null
    position.anchor = anchor
    position.previewRatio = anchor?.ratio ?? preview.getScrollRatio?.() ?? null
    if (position.offset === null) position.offset = previewAnchorToSourceOffset(anchor)
  }
  return position
}
function applyScrollPosition(position) {
  if (!position) return
  const editor = contentRef.value
  if (editor) {
    if (Number.isInteger(position.offset)) editor.scrollToOffset?.(position.offset)
    else editor.scrollToRatio?.(clampRatio(position.editorRatio ?? position.previewRatio ?? 0))
  }
  const preview = previewRef.value
  if (preview) {
    if (position.anchor && preview.restoreTopAnchor?.(position.anchor)) return
    if (Number.isInteger(position.offset)) {
      const locateContext = buildPreviewLocateContext(editContent.value, position.offset)
      if (locateContext) {
        preview.locateTextContext?.({ ...locateContext, align: 'start' })
        return
      }
    }
    preview.scrollToRatio?.(clampRatio(position.previewRatio ?? position.editorRatio ?? 0))
  }
}
function applyScrollPositionSoon(position) {
  if (!position) return
  cancelScheduledScrollSync()
  nextTick(() => {
    applyScrollPosition(position)
    scrollSyncRaf = requestAnimationFrame(() => {
      scrollSyncRaf = null
      applyScrollPosition(position)
      scrollSyncTimer = window.setTimeout(() => {
        scrollSyncTimer = null
        applyScrollPosition(position)
      }, 180)
    })
  })
}
function setEditorMode(mode) {
  if (!EDITOR_MODES.includes(mode) || mode === editorMode.value) return
  stopScrollRestore()
  const position = captureContentPosition()
  if (selectedNote.value && position) scrollPositions.set(selectedNote.value.id, position)
  editorMode.value = mode
  applyScrollPositionSoon(position)
}
const EMPTY_SCROLL_POSITION = { editorRatio: 0, previewRatio: 0, offset: null, anchor: null }
function restoreNoteScroll(noteId) {
  applyScrollPositionSoon(scrollPositions.get(noteId) || EMPTY_SCROLL_POSITION)
}
function handleWindowResize() {
  if (window.innerWidth < 1200 && editorMode.value === 'split') {
    setEditorMode('edit')
  }
  updateNoteIndicator()
}
function onEditorInput() {
  markDirty()
}

const savedUiState = readUiState()
restoreUiState(savedUiState)

// 从笔记右键「在分身打开」传入：分身 NotesView 以预览模式打开指定便签并收起侧边栏。
let appliedOpenToken = ''
async function applyOpenRequest() {
  const request = props.openRequest
  if (!request || request.noteId == null) return
  const token = String(request.token ?? request.noteId)
  if (!token || token === appliedOpenToken || loading.value) return
  const note = notes.value.find(item => String(item.id) === String(request.noteId))
  if (!note) { appliedOpenToken = token; return }
  appliedOpenToken = token
  sidebarCollapsed.value = true
  try { localStorage.setItem(sidebarCollapsedStorageKey(), '1') } catch { /* storage can be disabled */ }
  noteArchiveMode.value = note.is_archived ? 'archived' : 'active'
  editorMode.value = 'preview'
  selectedCategory.value = ''
  searchQuery.value = ''
  await selectNote(note, { focus: false, mode: 'preview' })
  nextTick(() => updateNoteIndicator())
}
watch([() => props.openRequest, loading], () => { applyOpenRequest() })

async function loadImageBaseDir() {
  if (!api.getNoteImageBaseDir) return
  try {
    imageBaseDir.value = await api.getNoteImageBaseDir(props.projectId) || ''
  } catch {
    imageBaseDir.value = ''
  }
}

onMounted(async () => {
  observeReveal()
  await Promise.all([load(), fetchCategories()])
  await loadImageBaseDir()
  const savedNoteId = Number(savedUiState?.noteId)
  if (savedNoteId && !props.openRequest) {
    const target = notes.value.find(note => note.id === savedNoteId)
    if (target) {
      noteArchiveMode.value = target.is_archived ? 'archived' : 'active'
      await selectNote(target, { focus: false, keepMode: true })
    }
  }
  await applyOpenRequest()
  handleWindowResize()
  restoreScroll(savedUiState)
  updateNoteIndicator()
  window.setTimeout(updateNoteIndicator, 200)
  releaseListMotion()
  document.addEventListener('keydown', handleKeydown)
  document.addEventListener('click', handleDocumentClick)
  document.addEventListener('scroll', handleContextMenuDismiss, true)
  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener('resize', handleWindowResize)
  window.addEventListener('wheel', stopScrollRestore, { passive: true, capture: true })
  window.addEventListener('pointerdown', stopScrollRestore, { passive: true, capture: true })
  window.addEventListener('keydown', stopScrollRestore, true)
  unsubscribe = api.onBongmasterChange?.(scheduleReload)
  unsubscribeProject = api.onProjectDbChange?.(scheduleReload)
  unsubscribeNotesLive = onLiveChange(props.projectId, 'notes', scheduleReload)
  unsubscribeHubNotes = props.projectId === 0
    ? api.hub?.onChanged?.(payload => {
      if (payload?.scope === 'hub-tools' && (!payload?.domain || payload?.domain === 'notes')) scheduleReload()
    })
    : null
  nextTick(() => {
    const listEl = listScrollEl()
    listEl?.addEventListener('scroll', schedulePersistUiState, { passive: true })
    listEl?.addEventListener('transitionend', updateNoteIndicator, true)
    attachListObserver()
  })
  noteRefreshTimer = window.setInterval(() => {
    if (!document.hidden) scheduleReload()
  }, 3000)
})

watch(
  [noteArchiveMode, selectedCategory, searchQuery, editorMode, sidebarWidth, splitRatio, () => selectedNote.value?.id],
  schedulePersistUiState
)

watch(() => props.projectId, async () => {
  await flushPendingSave().catch(() => {})
  muteListMotion()
  notes.value = []
  categories.value = []
  scrollPositions.clear()
  appliedOpenToken = ''
  clearSelection()
  closeNoteContextMenu()
  const state = readUiState()
  restoreUiState(state)
  await Promise.all([load(), fetchCategories()])
  await loadImageBaseDir()
  const savedNoteId = Number(state?.noteId)
  if (savedNoteId) {
    const target = notes.value.find(note => note.id === savedNoteId)
    if (target) {
      noteArchiveMode.value = target.is_archived ? 'archived' : 'active'
      await selectNote(target, { focus: false, keepMode: true })
    }
  }
  await applyOpenRequest()
  releaseListMotion()
  nextTick(() => {
    attachListObserver()
    updateNoteIndicator()
    if (state) restoreScroll(state)
  })
})

onBeforeUnmount(() => {
  if (dirty.value) flushPendingSave()
  if (persistTimer) {
    window.clearTimeout(persistTimer)
    persistTimer = null
  }
  persistUiState()
})

onUnmounted(() => {
  clearTimeout(saveTimer)
  clearTimeout(toastTimer)
  clearTimeout(saveStateTimer)
  clearTimeout(reloadTimer)
  if (sidebarSwitchTimer !== null) window.clearTimeout(sidebarSwitchTimer)
  if (listMotionTimer !== null) {
    window.clearTimeout(listMotionTimer)
    listMotionTimer = null
  }
  if (noteRefreshTimer) {
    window.clearInterval(noteRefreshTimer)
    noteRefreshTimer = null
  }
  unsubscribe?.()
  unsubscribeHubNotes?.()
  unsubscribeHubNotes = null
  unsubscribeProject?.()
  unsubscribeNotesLive?.()
  unsubscribeNotesLive = null
  document.removeEventListener('keydown', handleKeydown)
  document.removeEventListener('click', handleDocumentClick)
  document.removeEventListener('scroll', handleContextMenuDismiss, true)
  document.removeEventListener('visibilitychange', onVisibility)
  window.removeEventListener('resize', handleWindowResize)
  window.removeEventListener('wheel', stopScrollRestore, { capture: true })
  window.removeEventListener('pointerdown', stopScrollRestore, { capture: true })
  window.removeEventListener('keydown', stopScrollRestore, true)
  stopScrollRestore()
  revealObserver?.disconnect()
  revealObserver = null
  listResizeObserver?.disconnect()
  listResizeObserver = null
  const listEl = listScrollEl()
  listEl?.removeEventListener('scroll', schedulePersistUiState)
  listEl?.removeEventListener('transitionend', updateNoteIndicator, true)
  closeNoteContextMenu()
})
</script>

<style scoped>
/* ============================================================
   Bencho × Finance visual language, scoped to the notepad page
   ============================================================ */
.notepad-view,
.category-modal,
.note-context-menu {
  --np-font-ui: var(--bm-font-ui);
  --np-font-read: var(--bm-font-ui);
  --np-font-mono: var(--bm-font-mono);
  --np-bg: #ffffff;
  --np-canvas: #f7f6f3;
  --np-surface: #f7f7f6;
  --np-surface-2: #f1f1f0;
  --np-surface-3: #ecebe7;
  --np-ink: #17181a;
  --np-ink-2: #3c3b37;
  --np-ink-3: #5c5b56;
  --np-ink-4: #6f6e68;
  --np-ink-5: #85847e;
  --np-edge: rgba(23, 24, 26, 0.08);
  --np-edge-strong: rgba(23, 24, 26, 0.14);
  --np-line-soft: rgba(23, 24, 26, 0.055);
  --np-primary-bg: color-mix(in srgb, var(--bm-accent-blue) 18%, #fff);
  --np-primary-bg-hover: color-mix(in srgb, var(--bm-accent-blue) 28%, #fff);
  --np-primary-text: color-mix(in srgb, var(--bm-accent-blue) 46%, #17181a);
  --np-primary-border: color-mix(in srgb, var(--bm-accent-blue) 26%, transparent);
  --np-ok: #15803d;
  --np-ok-soft: #e9f5ee;
  --np-ember: #b8431c;
  --np-ember-soft: #fbeee8;
  --np-gold: #8a6a25;
  --np-gold-soft: #f8f1e2;
  --np-info: #3f4fc4;
  --np-info-soft: #eef1ff;
  --np-r-card: 15px;
  --np-r-inner: 11px;
  --np-r-pill: 999px;
}

.notepad-view *,
.notepad-view *::before,
.notepad-view *::after,
.category-modal *,
.category-modal *::before,
.category-modal *::after,
.note-context-menu *,
.note-context-menu *::before,
.note-context-menu *::after {
  box-sizing: border-box;
}

/* Hide scrollbars across the whole notepad experience (scrolling still works) */
.notepad-view,
.category-modal,
.note-context-menu,
.notepad-view *,
.category-modal *,
.note-context-menu * {
  scrollbar-width: none;
  -ms-overflow-style: none;
}

.notepad-view::-webkit-scrollbar,
.category-modal::-webkit-scrollbar,
.note-context-menu::-webkit-scrollbar,
.notepad-view *::-webkit-scrollbar,
.category-modal *::-webkit-scrollbar,
.note-context-menu *::-webkit-scrollbar {
  width: 0;
  height: 0;
  display: none;
}

.notepad-view {
  height: 100%;
  min-height: 0;
  padding: 24px;
  background: var(--np-canvas);
  color: var(--np-ink);
  font-family: var(--np-font-ui);
  font-size: 13px;
  line-height: 1.4;
  overflow: hidden;
  -webkit-font-smoothing: antialiased;
}

.notepad-container {
  position: relative;
  display: flex;
  gap: 0;
  height: 100%;
  min-height: 0;
}

button,
input,
select,
textarea {
  font-family: inherit;
}

/* ============================================================
   Sidebar
   ============================================================ */
.notepad-sidebar {
  position: relative;
  flex-shrink: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--np-bg);
  border: 1px solid var(--np-edge);
  border-radius: var(--np-r-card);
  box-shadow: 0 1px 2px rgba(23, 24, 26, 0.02);
  overflow: hidden;
  transition: width 180ms cubic-bezier(0.2, 0.7, 0.3, 1), opacity 140ms ease, border-color 160ms ease;
}

.notepad-sidebar.is-collapsed {
  border-color: transparent;
  opacity: 0;
  pointer-events: none;
}

.notepad-container.is-sidebar-collapsed .notepad-editor-area {
  margin-left: 24px;
}

.np-rail-toggle {
  position: absolute;
  z-index: 8;
  top: 38%;
  transform: translate(-50%, -50%);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0;
  width: 20px;
  height: 34px;
  padding: 0;
  border: 1px solid var(--np-edge-strong);
  border-radius: 999px;
  background: color-mix(in srgb, var(--np-bg) 94%, transparent);
  color: var(--np-ink-3);
  box-shadow: 0 2px 7px rgba(23, 24, 26, 0.1), inset 0 1px 0 #fff;
  cursor: pointer;
  overflow: hidden;
  transition: left 180ms cubic-bezier(0.2, 0.7, 0.3, 1), width 180ms cubic-bezier(0.2, 0.7, 0.3, 1), background 140ms ease, color 140ms ease, border-color 140ms ease, box-shadow 140ms ease;
}

.np-rail-toggle-chevron {
  width: 12px;
  height: 12px;
  flex: none;
  transition: transform 180ms ease;
}

.np-rail-toggle:hover {
  width: 54px;
  flex-direction: row;
  gap: 4px;
  color: var(--np-ink);
  border-color: var(--np-edge-strong);
  background: var(--np-bg);
  box-shadow: 0 4px 12px rgba(23, 24, 26, 0.14), inset 0 1px 0 #fff;
}

.np-rail-toggle-label {
  max-width: 0;
  opacity: 0;
  overflow: hidden;
  white-space: nowrap;
  font-size: 10px;
  line-height: 1;
  transition: max-width 180ms ease, opacity 140ms ease;
}

.np-rail-toggle:hover .np-rail-toggle-label {
  max-width: 28px;
  opacity: 1;
}

.np-rail-toggle-close {
  display: none;
}

.notepad-container.is-sidebar-collapsed .np-rail-toggle-chevron {
  transform: rotate(180deg);
}

.notepad-container.is-sidebar-collapsed .np-rail-toggle-open {
  display: none;
}

.notepad-container.is-sidebar-collapsed .np-rail-toggle-close {
  display: inline;
}

.notepad-sidebar > * {
  position: relative;
  z-index: 1;
}

.sidebar-topbar {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 12px 8px;
  container-type: inline-size;
}

.sidebar-topbar-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
}

/* Narrow sidebar: compact the segmented switch so all controls fit one row. */
@container (max-width: 300px) {
  .archive-switch-btn {
    gap: 4px;
    padding: 0 8px;
  }
}

.btn-filter-toggle {
  width: 34px;
  height: 34px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  background: transparent;
  border: 0;
  border-radius: var(--np-r-pill);
  color: var(--np-ink-2);
  font-size: 17px;
  cursor: pointer;
  transition: background 150ms ease, color 150ms ease, transform 220ms cubic-bezier(0.34, 1.56, 0.64, 1);
}

.btn-filter-toggle:hover {
  background: var(--np-surface);
  color: var(--np-ink);
}

.btn-filter-toggle:active {
  transform: scale(0.88);
}

.btn-filter-toggle.is-collapsed {
  background: var(--np-surface);
  color: var(--np-ink);
  box-shadow: inset 0 0 0 1px var(--np-edge);
}

.btn-new {
  width: 34px;
  height: 34px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  background: var(--np-primary-bg);
  color: var(--np-primary-text);
  border: 0;
  border-radius: var(--np-r-pill);
  cursor: pointer;
  box-shadow: none;
  transition: background 150ms ease, transform 220ms cubic-bezier(0.34, 1.56, 0.64, 1);
}

.btn-new i {
  font-size: 16px;
  transition: transform 260ms cubic-bezier(0.34, 1.56, 0.64, 1);
}

.btn-new i svg {
  stroke-width: 2.2;
}

.btn-filter-toggle i svg {
  stroke-width: 2.1;
}

.btn-new:hover {
  background: var(--np-primary-bg-hover);
  color: var(--np-ink);
  box-shadow: none;
  animation: none;
  transform: none;
}

.btn-new:hover i {
  transform: scale(1.18) rotate(90deg);
}

.btn-new:active {
  transform: scale(0.94);
  box-shadow: none;
}

/* Archive segmented switch with sliding thumb */
.archive-switch {
  position: relative;
  flex: 1 1 auto;
  min-width: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 4px;
  margin: 0;
  padding: 4px;
  background: var(--np-surface);
  border: 0;
  border-radius: var(--np-r-pill);
}

.archive-switch-thumb {
  position: absolute;
  top: 2px;
  bottom: 2px;
  left: 2px;
  width: calc(50% - 3px);
  border-radius: var(--np-r-pill);
  background: #fff;
  box-shadow: 0 1px 2px rgba(23, 24, 26, 0.08), 0 0 0 1px rgba(23, 24, 26, 0.04);
  transition: transform 320ms cubic-bezier(0.22, 1, 0.36, 1);
  pointer-events: none;
  z-index: 0;
}

.archive-switch:has(.archive-switch-btn:last-child.active) .archive-switch-thumb {
  transform: translateX(calc(100% + 2px));
}

.archive-switch-btn {
  position: relative;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-width: 0;
  height: 30px;
  padding: 0 8px;
  border: 0;
  border-radius: var(--np-r-pill);
  background: transparent;
  color: var(--np-ink-4);
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  box-shadow: none;
  transition: color 180ms ease;
}

.archive-switch-btn i {
  font-size: 16px;
  opacity: 0.9;
  transition: transform 280ms cubic-bezier(0.34, 1.56, 0.64, 1);
}

.archive-switch-btn i svg {
  stroke-width: 2.1;
}

.archive-switch-btn span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.archive-switch-btn strong {
  display: inline-block;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--np-ink-5);
  font-variant-numeric: tabular-nums;
  transition: color 180ms ease;
}

.archive-switch-btn:hover {
  background: transparent;
  border-color: transparent;
  color: var(--np-ink);
}

.archive-switch-btn.active {
  background: transparent;
  border-color: transparent;
  color: var(--np-ink);
  box-shadow: none;
}

.archive-switch-btn.active i {
  opacity: 1;
}

.archive-switch-btn.active strong {
  color: var(--np-ink-3);
}

/* Filters + search */
.sidebar-filters {
  overflow: hidden;
  flex: none;
}

.filters-fold-enter-active,
.filters-fold-leave-active {
  overflow: hidden;
  transition: max-height 280ms cubic-bezier(0.22, 1, 0.36, 1), opacity 200ms ease;
}

.filters-fold-enter-from,
.filters-fold-leave-to {
  max-height: 0;
  opacity: 0;
}

.filters-fold-enter-to,
.filters-fold-leave-from {
  max-height: 220px;
  opacity: 1;
}

.sidebar-category {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 16px 0;
}

.category-select {
  flex: 1 1 0;
  min-width: 0;
  height: 30px;
  padding: 0 24px 0 12px;
  border: 1px solid var(--np-edge);
  border-radius: 9px;
  background-color: var(--np-surface);
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='10' viewBox='0 0 10 10'%3E%3Cpath d='M2 3.6 5 6.6l3-3' fill='none' stroke='%2385847e' stroke-width='1.3' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 9px center;
  color: var(--np-ink-3);
  font-size: 12px;
  outline: none;
  cursor: pointer;
  appearance: none;
  -webkit-appearance: none;
  transition: background-color 150ms ease, border-color 150ms ease, color 150ms ease, box-shadow 180ms ease;
}

.category-select:hover {
  background-color: var(--np-surface-2);
  border-color: var(--np-edge-strong);
  color: var(--np-ink);
}

.category-select:focus {
  border-color: var(--np-ink);
  background-color: #fff;
  color: var(--np-ink);
  box-shadow: 0 0 0 3px rgba(23, 24, 26, 0.05);
}

.project-filter-select {
  margin-top: 0;
}

.sidebar-search {
  padding: 8px 16px;
}

.search-box {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 32px;
  padding: 0 12px;
  background: var(--np-surface);
  border: 1px solid var(--np-edge);
  border-radius: 9px;
  transition: border-color 150ms ease, box-shadow 180ms ease, background 150ms ease;
}

.search-box:focus-within {
  border-color: var(--np-ink);
  background: #fff;
  box-shadow: 0 0 0 3px rgba(23, 24, 26, 0.05);
}

.search-box i {
  color: var(--np-ink-5);
  font-size: 12px;
}

.search-box input {
  flex: 1;
  min-width: 0;
  background: transparent;
  border: none;
  outline: none;
  font-size: 12.5px;
  color: var(--np-ink);
}

.search-box input::placeholder {
  color: var(--np-ink-5);
}

.btn-clear {
  width: 20px;
  height: 20px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--np-surface-3);
  color: var(--np-ink-4);
  border: none;
  border-radius: 50%;
  font-size: 9px;
  cursor: pointer;
  opacity: 0.85;
  transition: opacity 150ms ease, transform 180ms ease;
}

.btn-clear:hover {
  opacity: 1;
  transform: scale(1.08);
}

.sidebar-filter-hint {
  display: flex;
  align-items: center;
  padding: 0 16px 8px;
}

.btn-filter-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 12px;
  border: 1px solid var(--np-edge);
  border-radius: var(--np-r-pill);
  background: var(--np-surface);
  color: var(--np-ink-3);
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  transition: background 150ms ease, color 150ms ease;
}

.btn-filter-chip:hover {
  background: var(--np-surface-2);
  color: var(--np-ink);
}

/* Note list */
.sidebar-list {
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 8px;
}

.note-list-inner {
  position: relative;
  z-index: 1;
}

.note-list-indicator {
  position: absolute;
  left: 0;
  top: 0;
  z-index: 0;
  border-radius: var(--np-r-inner);
  background: var(--np-surface);
  box-shadow: inset 0 0 0 1px var(--np-edge);
  transition: transform 320ms cubic-bezier(0.22, 1, 0.36, 1), width 320ms cubic-bezier(0.22, 1, 0.36, 1), height 320ms cubic-bezier(0.22, 1, 0.36, 1);
  pointer-events: none;
}

.note-item {
  position: relative;
  z-index: 1;
  overflow: hidden;
  display: flex;
  align-items: flex-start;
  gap: 8px;
  min-height: 78px;
  padding: 12px 12px;
  border-radius: var(--np-r-inner);
  cursor: pointer;
  user-select: none;
  -webkit-user-select: none;
  transition: background 150ms ease, opacity 220ms ease;
}

.note-item + .note-item::before {
  display: none;
  content: none;
}

.note-item:hover {
  background: rgba(23, 24, 26, 0.028);
}

.note-item.active {
  background: transparent;
}

.note-item.active:hover {
  background: transparent;
}

.note-item.context-open {
  background: #fff;
  box-shadow: 0 0 0 1.5px var(--np-gold);
}

.note-item.archived {
  opacity: 0.88;
}

.note-item.selected:not(.active) {
  background: rgba(23, 24, 26, 0.07);
}

.note-item.selected:not(.active):hover {
  background: rgba(23, 24, 26, 0.09);
}

.pin-indicator {
  padding-top: 0px;
  color: var(--np-gold);
  font-size: 11px;
  flex: none;
  display: flex;
}

.note-item:hover .pin-indicator i {
  animation: npPinWiggle 560ms cubic-bezier(0.34, 1.56, 0.64, 1);
}

.note-preview {
  position: relative;
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.note-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.note-title {
  font-weight: 500;
  font-size: 13.5px;
  letter-spacing: -0.005em;
  color: var(--np-ink);
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  transition: transform 240ms cubic-bezier(0.22, 1, 0.36, 1);
}

.note-item:hover .note-title {
  transform: translateX(1px);
}

.note-item.active .note-title {
  font-weight: 600;
}

.note-meta-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin-top: 0;
  min-width: 0;
  overflow: hidden;
}

.note-date {
  font-size: 11px;
  color: var(--np-ink-5);
  flex-shrink: 0;
  font-variant-numeric: tabular-nums;
}

.note-content-preview {
  font-size: 12px;
  line-height: 1.45;
  color: var(--np-ink-4);
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.note-item:hover .note-content-preview {
  color: var(--np-ink-3);
}

.note-folder-row {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-top: 0px;
  min-width: 0;
  color: var(--np-ink-5);
  font-size: 10.5px;
}

.note-folder-name {
  flex: none;
  max-width: 100%;
  display: inline-flex;
  align-items: center;
  height: 19px;
  padding: 0 8px;
  border-radius: var(--np-r-pill);
  background: rgba(23, 24, 26, 0.055);
  color: var(--np-ink-3);
  font-size: 10.5px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.note-folder-project {
  min-width: 0;
  color: var(--np-ink-5);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.note-archive-badge {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  height: 19px;
  padding: 0 8px;
  border: 0;
  border-radius: var(--np-r-pill);
  background: var(--np-surface-2);
  color: var(--np-ink-4);
  font-size: 10px;
  font-weight: 500;
  line-height: 1;
}

.note-list-motion-move,
.note-list-motion-enter-active,
.note-list-motion-leave-active {
  transition: opacity 220ms ease, transform 320ms cubic-bezier(0.22, 1, 0.36, 1);
}

.note-list-motion-enter-from,
.note-list-motion-leave-to {
  opacity: 0;
  transform: translateY(8px) scale(0.99);
}

/* Switching 当前/归档: skip sidebar list, indicator and switch anim so the
   new list appears immediately instead of waiting on leave transitions. */
.notepad-sidebar.is-mode-switching .note-list-motion-move,
.notepad-sidebar.is-mode-switching .note-list-motion-enter-active,
.notepad-sidebar.is-mode-switching .note-list-motion-leave-active,
.notepad-sidebar.is-list-motion-muted .note-list-motion-move,
.notepad-sidebar.is-list-motion-muted .note-list-motion-enter-active,
.notepad-sidebar.is-list-motion-muted .note-list-motion-leave-active {
  transition: none !important;
  animation: none !important;
}

.notepad-sidebar.is-mode-switching .note-list-motion-enter-from,
.notepad-sidebar.is-mode-switching .note-list-motion-leave-to,
.notepad-sidebar.is-list-motion-muted .note-list-motion-enter-from,
.notepad-sidebar.is-list-motion-muted .note-list-motion-leave-to {
  opacity: 1;
  transform: none;
}

.notepad-sidebar.is-mode-switching .note-list-indicator,
.notepad-sidebar.is-mode-switching .archive-switch-thumb,
.notepad-sidebar.is-list-motion-muted .note-list-indicator {
  transition: none !important;
}

.notepad-sidebar.is-mode-switching .archive-switch-btn.active i {
  animation: none !important;
}

/* 载入/重新显示时不要重播分段滑块动画：量测完再放开（列表与指示条已有同样的静音规则）。 */
.notepad-container.is-list-motion-muted .archive-switch-thumb,
.notepad-container.is-list-motion-muted .editor-mode-thumb {
  transition: none !important;
}

.sidebar-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 44px 16px;
  color: var(--np-ink-5);
}

.sidebar-empty i {
  font-size: 28px;
  margin: 0;
  opacity: 0.5;
  animation: none;
}

.sidebar-empty p {
  margin: 0;
  font-size: 12.5px;
  color: var(--np-ink-5);
}

/* Sidebar footer */
.sidebar-footer {
  flex: none;
  padding: 8px 12px 12px;
  border-top: 1px solid var(--np-line-soft);
}

.sidebar-footer-btn {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  height: 32px;
  padding: 0 8px;
  border: 0;
  border-radius: 9px;
  background: transparent;
  color: var(--np-ink-4);
  font-size: 12.5px;
  text-align: left;
  cursor: pointer;
  transition: background 150ms ease, color 150ms ease;
}

.sidebar-footer-btn i {
  width: 15px;
  color: var(--np-ink-5);
  font-size: 13px;
  text-align: center;
}

.sidebar-footer-btn:hover {
  background: var(--np-surface);
  color: var(--np-ink);
}

.sidebar-footer-btn em {
  margin-left: auto;
  height: 19px;
  min-width: 22px;
  padding: 0 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--np-r-pill);
  background: var(--np-surface);
  color: var(--np-ink-5);
  font-size: 10.5px;
  font-style: normal;
  font-variant-numeric: tabular-nums;
}

/* Sidebar resizer */
.sidebar-resizer {
  position: relative;
  width: 9px;
  flex-shrink: 0;
  margin: 0;
  background: transparent;
  cursor: col-resize;
  transition: background 150ms ease;
}

.sidebar-resizer::after {
  content: '';
  position: absolute;
  top: 50%;
  left: 50%;
  width: 2px;
  height: 28px;
  border-radius: var(--np-r-pill);
  background: var(--np-ink-5);
  transform: translate(-50%, -50%);
  opacity: 0;
  transition: opacity 150ms ease;
  pointer-events: none;
}

.sidebar-resizer:hover::after,
.sidebar-resizer.resizing::after {
  opacity: 0.55;
}

/* ============================================================
   Note context menu
   ============================================================ */
.note-context-menu {
  position: fixed;
  z-index: 1200;
  min-width: 143px;
  padding: 4px;
  border: 1px solid var(--np-edge);
  border-radius: 14px;
  background: #fff;
  box-shadow: 0 14px 38px rgba(23, 24, 26, 0.14), 0 2px 6px rgba(23, 24, 26, 0.06);
  animation: noteMenuIn 220ms cubic-bezier(0.22, 1.36, 0.5, 1);
  font-family: var(--np-font-ui);
}

.context-menu-item {
  width: 100%;
  height: 34px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 8px;
  border: 0;
  border-radius: 9px;
  background: transparent;
  color: var(--np-ink-2);
  font-size: 12.5px;
  line-height: 1.35;
  text-align: left;
  cursor: pointer;
  transition: background 140ms ease, color 140ms ease;
}

.context-menu-item i {
  width: 15px;
  flex: 0 0 15px;
  color: var(--np-ink-4);
  font-size: 12px;
  text-align: center;
}

.context-menu-item:hover {
  background: var(--np-surface);
  color: var(--np-ink);
}

.context-menu-item.danger {
  color: var(--np-ember);
}

.context-menu-item.danger i {
  color: var(--np-ember);
}

.context-menu-item.danger:hover {
  background: var(--np-ember-soft);
}

.context-menu-divider {
  height: 1px;
  margin: 4px 8px;
  background: var(--np-line-soft);
}

.context-menu-count {
  margin: 0 0 4px;
  padding: 4px 12px 4px;
  color: var(--np-ink-5);
  font-size: 11px;
}

@keyframes noteMenuIn {
  from { opacity: 0; transform: translateY(-4px) scale(0.97); }
  to { opacity: 1; transform: none; }
}

/* ============================================================
   Category manager modal (teleported to body)
   ============================================================ */
.category-modal {
  position: fixed;
  inset: 0;
  z-index: 1400;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(23, 24, 26, 0.28);
  -webkit-backdrop-filter: blur(3px);
  backdrop-filter: blur(3px);
  font-family: var(--np-font-ui);
  color: var(--np-ink);
}

.category-modal-motion-enter-active,
.category-modal-motion-leave-active {
  transition: opacity 180ms ease;
}

.category-modal-motion-enter-active .category-modal-content,
.category-modal-motion-leave-active .category-modal-content {
  transition:
    transform 340ms cubic-bezier(0.34, 1.45, 0.64, 1),
    opacity 220ms ease;
}

.category-modal-motion-enter-from,
.category-modal-motion-leave-to {
  opacity: 0;
}

.category-modal-motion-enter-from .category-modal-content,
.category-modal-motion-leave-to .category-modal-content {
  opacity: 0.4;
  transform: translateY(10px) scale(0.96);
}

.category-modal-content {
  width: 404px;
  max-width: calc(100vw - 40px);
  max-height: min(78vh, 560px);
  display: flex;
  flex-direction: column;
  background: #fff;
  border: 1px solid var(--np-edge);
  border-radius: 20px;
  box-shadow: 0 26px 64px rgba(23, 24, 26, 0.2), 0 2px 8px rgba(23, 24, 26, 0.06);
  overflow: hidden;
}

.category-modal-header {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 20px 20px 16px;
  border-bottom: 0;
}

.category-modal-header h3 {
  margin: 0;
  font-family: var(--np-font-ui);
  font-size: 15.5px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--np-ink);
}

.category-modal-close {
  width: 30px;
  height: 30px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--np-ink-4);
  font-size: 19px;
  line-height: 1;
  cursor: pointer;
  transition: background 150ms ease, color 150ms ease, transform 280ms cubic-bezier(0.34, 1.56, 0.64, 1);
}

.category-modal-close:hover {
  background: var(--np-surface);
  color: var(--np-ink);
  transform: rotate(90deg);
}

.category-modal-body {
  flex: 1;
  overflow-y: auto;
  padding: 0 20px 16px;
}

.new-category-form {
  display: flex;
  gap: 8px;
  margin-bottom: 16px;
}

.category-input {
  flex: 1;
  min-width: 0;
  height: 34px;
  padding: 0 12px;
  border: 1px solid var(--np-edge);
  border-radius: 11px;
  background: var(--np-surface);
  color: var(--np-ink);
  font-family: inherit;
  font-size: 12.5px;
  outline: none;
  transition: border-color 150ms ease, background 150ms ease, box-shadow 180ms ease;
}

.category-input::placeholder {
  color: var(--np-ink-5);
}

.category-input:focus {
  border-color: var(--np-ink);
  background: #fff;
  box-shadow: 0 0 0 3px rgba(23, 24, 26, 0.05);
}

.btn-add-category {
  flex: none;
  height: 34px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 0 16px;
  border: 0;
  border-radius: var(--np-r-pill);
  background: var(--np-primary-bg);
  color: var(--np-primary-text);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background 150ms ease, opacity 150ms ease, transform 220ms cubic-bezier(0.34, 1.56, 0.64, 1);
}

.btn-add-category i {
  font-size: 10px;
}

.btn-add-category:hover:not(:disabled) {
  background: var(--np-primary-bg-hover);
  color: var(--np-ink);
}

.btn-add-category:active:not(:disabled) {
  transform: scale(0.94);
}

.btn-add-category:disabled {
  opacity: 0.38;
  cursor: default;
}

.category-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.category-item {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 38px;
  padding: 0 4px 0 12px;
  border-radius: 9px;
  transition: background 140ms ease;
}

.category-item:hover {
  background: var(--np-surface);
}

.category-name {
  font-size: 13px;
  color: var(--np-ink-2);
}

.btn-delete-category {
  margin-left: auto;
  width: 30px;
  height: 30px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: var(--np-r-pill);
  background: transparent;
  color: var(--np-ink-5);
  font-size: 12px;
  cursor: pointer;
  transition: background 140ms ease, color 140ms ease, transform 200ms cubic-bezier(0.34, 1.56, 0.64, 1);
}

.btn-delete-category:hover {
  background: var(--np-ember-soft);
  color: var(--np-ember);
}

.btn-delete-category:active {
  transform: scale(0.86);
}

.category-empty {
  padding: 20px 8px;
  text-align: center;
  font-size: 12px;
  color: var(--np-ink-5);
}

/* ============================================================
   Editor shell
   ============================================================ */
.notepad-editor-area {
  position: relative;
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--np-bg);
  border: 1px solid var(--np-edge);
  border-radius: var(--np-r-card);
  box-shadow: 0 1px 2px rgba(23, 24, 26, 0.02);
  overflow: hidden;
  transition: margin-left 180ms cubic-bezier(0.2, 0.7, 0.3, 1);
}

.notepad-editor-area::before {
  display: none;
  content: none;
}

.notepad-editor-area > * {
  position: relative;
  z-index: 1;
}

/* Empty state */
.editor-empty {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
}

.empty-content {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  color: var(--np-ink-5);
}

.empty-content > i {
  width: 52px;
  height: 52px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 15px;
  background: var(--np-surface);
  color: var(--np-ink-5);
  font-size: 23px;
  opacity: 1;
  margin-bottom: 4px;
}

.empty-content p {
  margin: 0;
  font-size: 14px;
  font-weight: 500;
  color: var(--np-ink-2);
}

.empty-content span {
  font-size: 12px;
  color: var(--np-ink-5);
}

.btn-create {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  height: 34px;
  margin-top: 8px;
  padding: 0 16px;
  background: var(--np-primary-bg);
  color: var(--np-primary-text);
  border: 0;
  border-radius: var(--np-r-pill);
  font-size: 12.5px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  box-shadow: none;
  transition: background 150ms ease, transform 220ms cubic-bezier(0.34, 1.56, 0.64, 1);
}

.btn-create i {
  width: auto;
  height: auto;
  margin: 0;
  padding: 0;
  border-radius: 0;
  background: transparent;
  font-size: 11px;
  color: #fff;
  display: inline-block;
}

.btn-create:hover {
  background: var(--np-primary-bg-hover);
  color: var(--np-ink);
  box-shadow: none;
  animation: none;
  transform: none;
}

.btn-create:active {
  transform: scale(0.94);
}

/* Header */
.editor-header {
  position: relative;
  z-index: 10;
  flex: none;
  padding: 8px 12px 0;
  border-bottom: 1px solid var(--np-line-soft);
}

.editor-header::after {
  display: none;
  content: none;
}

.editor-toolbar {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: nowrap;
  min-width: 0;
  padding-bottom: 8px;
}

.editor-toolbar .np-ic {
  font-size: 15px;
}

.editor-toolbar .mode-btn i {
  font-size: 14.5px;
}

.toolbar-btn {
  width: 34px;
  height: 34px;
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 0;
  background: transparent;
  border: 0;
  border-radius: var(--np-r-pill);
  color: var(--np-ink-4);
  font-size: 13px;
  cursor: pointer;
  transition: background 150ms ease, color 150ms ease, transform 200ms cubic-bezier(0.34, 1.56, 0.64, 1), box-shadow 140ms ease;
}

.toolbar-btn:hover {
  background: var(--np-surface);
  color: var(--np-ink);
}

.toolbar-btn:active {
  transform: scale(0.88);
}

.toolbar-btn:disabled {
  cursor: progress;
  opacity: 0.6;
}

.toolbar-btn.active {
  background: var(--np-surface-2);
  color: var(--np-ink);
}

.pin-btn.active {
  background: var(--np-gold-soft);
  color: var(--np-gold);
}

.pin-btn:hover i {
  transform: rotate(-14deg) scale(1.06);
}

.pin-btn i {
  transition: transform 280ms cubic-bezier(0.34, 1.56, 0.64, 1);
}

.pin-btn.active i {
  animation: npPinWiggle 520ms cubic-bezier(0.34, 1.56, 0.64, 1);
}

.note-category-selector {
  display: flex;
  align-items: center;
  min-width: 0;
}

.category-dropdown {
  height: 30px;
  max-width: 124px;
  padding: 0 24px 0 12px;
  border: 0;
  border-radius: var(--np-r-pill);
  background-color: var(--np-surface);
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='10' viewBox='0 0 10 10'%3E%3Cpath d='M2 3.6 5 6.6l3-3' fill='none' stroke='%2385847e' stroke-width='1.3' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 9px center;
  color: var(--np-ink-3);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  outline: none;
  appearance: none;
  -webkit-appearance: none;
  transition: background-color 150ms ease, color 150ms ease, box-shadow 180ms ease;
}

.category-dropdown:hover {
  background-color: var(--np-surface-2);
  color: var(--np-ink);
}

.category-dropdown:focus {
  box-shadow: 0 0 0 2px var(--np-edge-strong);
}

.note-project-selector {
  position: relative;
  min-width: 0;
}

.project-selector-btn {
  height: 30px;
  max-width: 164px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0 12px;
  border: 0;
  border-radius: var(--np-r-pill);
  background: var(--np-surface);
  color: var(--np-ink-3);
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: background 150ms ease, color 150ms ease;
}

.project-selector-btn i {
  font-size: 11px;
  color: var(--np-ink-5);
  transition: color 150ms ease;
}

.project-selector-btn span {
  overflow: hidden;
  text-overflow: ellipsis;
}

.project-selector-btn:hover {
  background: var(--np-surface-2);
  color: var(--np-ink);
}

.project-selector-btn.active {
  background: var(--np-info-soft);
  color: var(--np-info);
}

.project-selector-btn.active i {
  color: var(--np-info);
  opacity: 0.85;
}

.project-selector-panel {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  z-index: 40;
  min-width: 200px;
  padding: 8px;
  background: #fff;
  border: 1px solid var(--np-edge);
  border-radius: 14px;
  box-shadow: 0 14px 38px rgba(23, 24, 26, 0.14), 0 2px 6px rgba(23, 24, 26, 0.06);
  animation: selectorPanelDrop 220ms cubic-bezier(0.22, 1.36, 0.5, 1);
}

.selector-panel-title {
  padding: 4px 12px 8px;
  font-size: 10.5px;
  font-weight: 500;
  letter-spacing: 0.07em;
  color: var(--np-ink-5);
  text-transform: uppercase;
}

.project-option {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 34px;
  padding: 0 12px;
  border-radius: 9px;
  color: var(--np-ink-2);
  font-size: 12.5px;
  cursor: pointer;
  transition: background 140ms ease, color 140ms ease;
}

.project-option:hover {
  background: var(--np-surface);
  color: var(--np-ink);
}

.project-option input {
  width: 14px;
  height: 14px;
  margin: 0;
  accent-color: var(--np-ink);
  cursor: pointer;
}

.project-selector-empty {
  padding: 8px 12px;
  font-size: 12px;
  color: var(--np-ink-5);
}

@keyframes selectorPanelDrop {
  from { opacity: 0; transform: translateY(-4px) scale(0.97); }
  to { opacity: 1; transform: none; }
}

.toolbar-spacer {
  flex: 1;
  min-width: 0;
}

/* Mode switch */
.editor-mode-switch {
  position: relative;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px;
  flex: none;
  background: var(--np-surface);
  border: 0;
  border-radius: var(--np-r-pill);
}

.editor-mode-thumb {
  position: absolute;
  left: 0;
  top: 0;
  border-radius: var(--np-r-pill);
  background: #fff;
  border: 0;
  box-shadow: 0 1px 2px rgba(23, 24, 26, 0.08), 0 0 0 1px rgba(23, 24, 26, 0.04);
  transition: transform 320ms cubic-bezier(0.22, 1, 0.36, 1), width 320ms cubic-bezier(0.22, 1, 0.36, 1);
  pointer-events: none;
}

.mode-btn {
  position: relative;
  z-index: 1;
  width: auto;
  height: 30px;
  padding: 0 12px;
  border: 0;
  border-radius: var(--np-r-pill);
  background: transparent;
  color: var(--np-ink-4);
  font-size: 11.5px;
  font-weight: 500;
  white-space: nowrap;
}

.mode-btn:hover {
  background: transparent;
  color: var(--np-ink);
}

.mode-btn i {
  font-size: 12px;
  opacity: 0.75;
  transition: opacity 180ms ease, transform 260ms cubic-bezier(0.34, 1.56, 0.64, 1);
}

.mode-btn.active {
  background: transparent;
  color: var(--np-ink);
}

.mode-btn.active i {
  opacity: 1;
}




.delete-btn:hover {
  background: var(--np-ember-soft);
  color: var(--np-ember);
}

/* Format toolbar row */
.editor-formatbar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 0;
  border-top: 1px solid var(--np-line-soft);
  transition: padding 280ms cubic-bezier(0.22, 1, 0.36, 1);
}

.formatbar-wrap {
  flex: 1;
  min-width: 0;
  display: grid;
  grid-template-rows: 1fr;
  transition: grid-template-rows 300ms cubic-bezier(0.22, 1, 0.36, 1), opacity 220ms ease;
}

.markdown-toolbar {
  min-width: 0;
  min-height: 0;
  display: flex;
  align-items: center;
  gap: 0px;
  padding: 4px;
  background: var(--np-surface);
  border: 0;
  border-radius: 11px;
  box-shadow: none;
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: none;
  transition: transform 280ms cubic-bezier(0.22, 1, 0.36, 1);
}

.markdown-toolbar::-webkit-scrollbar {
  display: none;
}

.editor-formatbar.is-collapsed {
  padding: 4px 0;
}

.editor-formatbar.is-collapsed .formatbar-wrap {
  grid-template-rows: 0fr;
  opacity: 0;
  pointer-events: none;
}

.editor-formatbar.is-collapsed .markdown-toolbar {
  transform: translateY(-5px);
}

.markdown-btn {
  width: 30px;
  height: 30px;
  border: 0;
  border-radius: 9px;
  background: transparent;
  font-size: 11.5px;
  font-weight: 500;
  color: var(--np-ink-3);
}

.markdown-btn:hover {
  background: #fff;
  color: var(--np-ink);
  box-shadow: 0 1px 2px rgba(23, 24, 26, 0.07);
}

.markdown-text-btn {
  font-weight: 600;
  font-size: 11.5px;
  letter-spacing: 0;
  font-family: var(--np-font-ui);
}

.markdown-math-btn {
  font-size: 11.5px;
  font-weight: 600;
}

.markdown-color-btn {
  width: 30px;
  padding: 0;
}

.color-swatch {
  width: 13px;
  height: 13px;
  display: block;
  border-radius: 4px;
  border: 0;
  box-shadow: inset 0 0 0 1px rgba(23, 24, 26, 0.12), inset 0 0 0 2px rgba(255, 255, 255, 0.35);
  transition: transform 200ms cubic-bezier(0.34, 1.56, 0.64, 1);
}

.markdown-color-btn:hover .color-swatch {
  transform: scale(1.16);
}

.color-swatch-yellow { background: #fff2a8; }
.color-swatch-orange { background: #ffd6a5; }
.color-swatch-pink { background: #ffd1dc; }
.color-swatch-purple { background: #eadcff; }
.color-swatch-blue { background: #cfe8ff; }
.color-swatch-green { background: #d8f5d1; }

.toolbar-divider {
  width: 1px;
  height: 16px;
  margin: 0 4px;
  background: var(--np-edge);
  flex: none;
}

.toolbar-collapse-btn {
  width: 30px;
  height: 30px;
  flex: 0 0 30px;
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 0;
  border-radius: 9px;
  background: transparent;
  color: var(--np-ink-5);
  font-size: 11px;
  cursor: pointer;
  transition: background 150ms ease, color 150ms ease;
}

.toolbar-collapse-btn:hover {
  background: var(--np-surface);
  color: var(--np-ink);
}

.toolbar-collapse-btn.is-collapsed {
  background: var(--np-surface);
  color: var(--np-ink);
}

/* ============================================================
   Editor body + preview/editor panes
   ============================================================ */
.editor-body {
  position: relative;
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
  padding: 0;
  overflow: visible;
}

.editor-body::before {
  display: none;
  content: none;
}

.preview-note-head {
  flex: none;
  padding: 12px 0 16px;
}

.preview-note-head-inner {
  max-width: none;
  margin: 0;
}

.preview-note-title {
  margin: 0;
  font-family: var(--np-font-read);
  font-size: 26px;
  font-weight: 600;
  line-height: 1.3;
  letter-spacing: -0.015em;
  color: var(--np-ink);
  overflow-wrap: anywhere;
}

.preview-note-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 8px;
  font-size: 11.5px;
  color: var(--np-ink-5);
  font-variant-numeric: tabular-nums;
}

.meta-pill {
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 8px;
  border-radius: var(--np-r-pill);
  background: var(--np-surface);
  color: var(--np-ink-4);
  font-size: 11px;
  font-weight: 500;
}

.meta-pill.link {
  background: var(--np-info-soft);
  color: var(--np-info);
}

.meta-pill.empty {
  color: var(--np-ink-5);
}

.meta-time {
  margin-left: 4px;
}

.editor-workspace {
  position: relative;
  min-height: 0;
  flex: 1;
  display: flex;
  flex-direction: row;
  overflow: hidden;
  background: transparent;
}

.editor-workspace.mode-edit,
.editor-workspace.mode-preview {
  display: flex;
}

.editor-split-resizer {
  width: 12px;
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  border-left: 1px solid var(--np-line-soft);
  border-right: 1px solid var(--np-line-soft);
  cursor: col-resize;
  user-select: none;
  transition: background 150ms ease;
}

.editor-split-resizer:hover {
  background: var(--np-surface);
}

.resizer-grip {
  width: 3px;
  height: 34px;
  border-radius: 2px;
  background: var(--np-edge-strong);
  transition: height 180ms cubic-bezier(0.22, 1, 0.36, 1), background 150ms ease;
}

.editor-split-resizer:hover .resizer-grip {
  height: 44px;
  background: var(--np-ink-5);
}

.editor-mode-panel-enter-active,
.editor-mode-panel-leave-active {
  transition:
    opacity 200ms ease,
    transform 320ms cubic-bezier(0.22, 1, 0.36, 1),
    filter 320ms ease;
}

.editor-mode-panel-leave-active {
  position: absolute;
  inset: 0;
  pointer-events: none;
}

.editor-mode-panel-enter-from,
.editor-mode-panel-leave-to {
  opacity: 0;
  transform: translateY(6px);
  filter: blur(1.5px);
}

/* Markdown preview pane (child component) */
.notepad-editor-area :deep(.markdown-preview-pane) {
  background: transparent;
  color: var(--np-ink);
  font-family: var(--np-font-ui);
}

.notepad-editor-area :deep(.markdown-preview-scroll) {
  padding: 12px 40px 64px;
}

.notepad-editor-area :deep(.markdown-preview-content) {
  max-width: none;
  margin: 0;
  font-family: var(--np-font-read);
  line-height: 1.8;
  color: #222324;
  caret-color: var(--np-ink);
}

.notepad-editor-area :deep(.markdown-preview-content h1),
.notepad-editor-area :deep(.markdown-preview-content h2),
.notepad-editor-area :deep(.markdown-preview-content h3) {
  font-family: var(--np-font-read);
  color: var(--np-ink);
  line-height: 1.42;
  letter-spacing: -0.01em;
}

.notepad-editor-area :deep(.markdown-preview-content h1) {
  font-size: 1.65em;
  margin: 1.05em 0 0.45em;
}

.notepad-editor-area :deep(.markdown-preview-content h2) {
  font-size: 1.28em;
  margin: 1.5em 0 0.5em;
}

.notepad-editor-area :deep(.markdown-preview-content h3) {
  font-size: 1.12em;
  margin: 1.35em 0 0.4em;
}

.notepad-editor-area :deep(.markdown-preview-content h1:hover),
.notepad-editor-area :deep(.markdown-preview-content h2:hover),
.notepad-editor-area :deep(.markdown-preview-content h3:hover) {
  color: var(--np-ink);
}

.notepad-editor-area :deep(.markdown-preview-content p) {
  margin: 0.62em 0;
}

.notepad-editor-area :deep(.markdown-preview-content ul),
.notepad-editor-area :deep(.markdown-preview-content ol) {
  margin: 0.6em 0;
  padding-left: 1.35em;
}

.notepad-editor-area :deep(.markdown-preview-content li) {
  margin: 0.28em 0;
}

.notepad-editor-area :deep(.markdown-preview-content li::marker) {
  color: var(--np-ink-5);
}

.notepad-editor-area :deep(.markdown-preview-content input[type="checkbox"]) {
  width: 13px;
  height: 13px;
  margin: 0 0.45em 0 0;
  vertical-align: -2px;
  accent-color: var(--np-ink);
}

.notepad-editor-area :deep(.markdown-preview-content blockquote) {
  margin: 1.05em 0;
  padding: 12px 16px;
  border-left: 2px solid var(--np-ink);
  border-radius: 0 10px 10px 0;
  background: var(--np-surface);
  color: var(--np-ink-3);
  font-size: 0.95em;
}

.notepad-editor-area :deep(.markdown-preview-content blockquote p) {
  margin: 0.12em 0;
}

.notepad-editor-area :deep(.markdown-preview-content code) {
  font-family: var(--np-font-mono);
  font-size: 0.9em;
  padding: 0px 4px;
  border-radius: 5px;
  background: var(--np-surface);
  border: 1px solid var(--np-line-soft);
  color: var(--np-ink-2);
}

.notepad-editor-area :deep(.markdown-preview-content pre) {
  margin: 0.9em 0;
  padding: 12px 16px;
  border-radius: 12px;
  background: var(--np-surface);
  border: 1px solid var(--np-edge);
  overflow-x: auto;
}

.notepad-editor-area :deep(.markdown-preview-content pre code) {
  padding: 0;
  border: 0;
  background: transparent;
  font-size: 0.9em;
  line-height: 1.65;
}

.notepad-editor-area :deep(.markdown-preview-content table) {
  width: 100%;
  margin: 1.05em 0;
  border-collapse: collapse;
  font-family: var(--np-font-ui);
  font-size: 0.92em;
  line-height: 1.5;
}

.notepad-editor-area :deep(.markdown-preview-content th) {
  padding: 0 12px 8px 0;
  border: 0;
  border-bottom: 1px solid var(--np-edge-strong);
  background: transparent;
  color: var(--np-ink-5);
  font-size: 0.78em;
  font-weight: 500;
  letter-spacing: 0.04em;
  text-align: left;
  white-space: nowrap;
}

.notepad-editor-area :deep(.markdown-preview-content td) {
  padding: 8px 12px 8px 0;
  border: 0;
  border-bottom: 1px solid var(--np-line-soft);
  color: var(--np-ink-2);
  vertical-align: top;
  word-break: break-word;
}

.notepad-editor-area :deep(.markdown-preview-content tr:last-child td) {
  border-bottom: 0;
}

.notepad-editor-area :deep(.markdown-preview-content hr) {
  border: none;
  border-top: 1px solid var(--np-edge);
  margin: 1.4em 0;
}

.notepad-editor-area :deep(.markdown-preview-content del),
.notepad-editor-area :deep(.markdown-preview-content s) {
  text-decoration-thickness: 1.5px;
  opacity: 0.72;
}

.notepad-editor-area :deep(.markdown-preview-content u) {
  text-decoration-thickness: 1.5px;
  text-underline-offset: 0.16em;
}

.notepad-editor-area :deep(.markdown-preview-content a) {
  color: var(--np-info);
  text-decoration: none;
}

.notepad-editor-area :deep(.markdown-preview-content a:hover) {
  text-decoration: underline;
}

.notepad-editor-area :deep(.markdown-preview-content img) {
  border-radius: 10px;
}

.notepad-editor-area :deep(.markdown-preview-empty) {
  color: var(--np-ink-5);
  font-size: 12px;
}

/* 正文滚到标题下沿时按自身滚动进度渐隐——用滚动驱动动画淡出真实文本，
   不叠加渐变遮罩，也不影响选中、点击与编辑。 */
@supports (animation-timeline: view()) {
  .notepad-editor-area :deep(.markdown-preview-content > *),
  .preview-note-head {
    animation: npScrollFadeOut linear both;
    animation-timeline: view(block);
    animation-range: exit 0% exit 100%;
  }
}

@keyframes npScrollFadeOut {
  from { opacity: 1; }
  to { opacity: 0; }
}

/* Preview outline */
.notepad-editor-area :deep(.markdown-preview-outline) {
  padding: 16px 12px 16px 4px;
}

.notepad-editor-area :deep(.markdown-preview-outline-resizer::after) {
  background: var(--np-line-soft);
}

.notepad-editor-area :deep(.markdown-preview-outline-resizer:hover::after),
.notepad-editor-area :deep(.markdown-preview-outline-resizer:active::after) {
  background: var(--np-ink-5);
}

.notepad-editor-area :deep(.markdown-preview-outline-title) {
  font-size: 10.5px;
  font-weight: 500;
  letter-spacing: 0.08em;
  color: var(--np-ink-5);
}

.notepad-editor-area :deep(.markdown-preview-outline-toggle) {
  border-radius: 8px;
  color: var(--np-ink-5);
}

.notepad-editor-area :deep(.markdown-preview-outline-toggle:hover) {
  background: var(--np-surface);
  color: var(--np-ink);
}

.notepad-editor-area :deep(.markdown-preview-outline-item) {
  padding: 8px 8px;
  border-radius: 8px;
  color: var(--np-ink-4);
  font-size: 12px;
  line-height: 1.35;
  transition: background 150ms ease, color 150ms ease;
}

.notepad-editor-area :deep(.markdown-preview-outline-item:hover) {
  background: var(--np-surface);
  color: var(--np-ink);
}

.notepad-editor-area :deep(.markdown-preview-outline-item.active) {
  background: var(--np-surface);
  color: var(--np-ink);
  font-weight: 500;
}

.notepad-editor-area :deep(.markdown-preview-outline-restore) {
  border: 1px solid var(--np-edge);
  border-radius: 9px;
  background: #fff;
  color: var(--np-ink-4);
}

.notepad-editor-area :deep(.markdown-preview-outline-restore:hover) {
  border-color: var(--np-edge-strong);
  color: var(--np-ink);
}

.editor-workspace.mode-split :deep(.markdown-preview-scroll),
.editor-workspace.mode-split :deep(.markdown-title-input),
.editor-workspace.mode-split :deep(.markdown-body-textarea) {
  padding-left: 24px;
  padding-right: 24px;
}

/* Markdown editor pane (child component) */
.notepad-editor-area :deep(.markdown-title-input) {
  width: 100%;
  justify-self: stretch;
  margin: 0;
  padding: 24px 40px 8px;
  font-family: var(--np-font-mono);
  font-size: 26px;
  font-weight: 600;
  line-height: 1.3;
  letter-spacing: -0.015em;
  color: var(--np-ink);
  border-bottom: 1px solid var(--np-line-soft);
  transition: border-color 200ms ease;
}

.notepad-editor-area :deep(.markdown-title-input::placeholder) {
  color: var(--np-ink-5);
}

.notepad-editor-area :deep(.markdown-title-input:focus) {
  border-bottom-color: var(--np-ink-5);
  box-shadow: none;
}

.notepad-editor-area :deep(.markdown-body-textarea) {
  width: 100%;
  justify-self: stretch;
  margin: 0;
  padding: 16px 40px 64px;
  font-family: var(--np-font-mono);
  font-size: 13.5px;
  line-height: 1.85;
  color: var(--np-ink-2);
  caret-color: var(--np-ink);
}

.notepad-editor-area :deep(.markdown-body-textarea::placeholder) {
  color: var(--np-ink-5);
}

/* ============================================================
   Footer / status bar
   ============================================================ */
.editor-footer {
  position: relative;
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 16px;
  border-top: 1px solid var(--np-line-soft);
  background: #fcfcfb;
  font-size: 11.5px;
  color: var(--np-ink-5);
  font-variant-numeric: tabular-nums;
}

.editor-footer::before {
  display: none;
  content: none;
}

.footer-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.footer-right {
  display: flex;
  align-items: center;
  gap: 12px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.save-status-text {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  color: var(--np-ink-4);
  font-size: 11.5px;
}

.save-status-text::before {
  content: '';
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--np-ok);
  transition: background 200ms ease;
}

.save-status-text.state-dirty {
  color: var(--np-gold);
}

.save-status-text.state-dirty::before {
  background: var(--np-gold);
  animation: npDotPulse 1s ease-in-out infinite;
}

.save-status-text.state-saving {
  color: var(--np-info);
}

.save-status-text.state-saving::before {
  background: var(--np-info);
  animation: npDotPulse 0.65s ease-in-out infinite;
}

.save-status-text.state-saved::before {
  background: var(--np-ok);
  animation: npDotPop 420ms cubic-bezier(0.34, 1.56, 0.64, 1);
}

.save-status-text.state-error {
  cursor: pointer;
  color: var(--np-ember);
}

.save-status-text.state-error::before {
  background: var(--np-ember);
}

.save-status-enter-active,
.save-status-leave-active {
  transition: opacity 180ms ease, transform 240ms cubic-bezier(0.22, 1, 0.36, 1);
}

.save-status-enter-from,
.save-status-leave-to {
  opacity: 0;
  transform: translateY(4px);
}



.zoom-status {
  color: var(--np-ink-5);
  white-space: nowrap;
}

/* ============================================================
   Icons + status
   ============================================================ */
.notepad-view .np-ic,
.category-modal .np-ic,
.note-context-menu .np-ic {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-style: normal;
  line-height: 1;
  vertical-align: middle;
}

.notepad-view .np-ic svg,
.category-modal .np-ic svg,
.note-context-menu .np-ic svg {
  width: 1em;
  height: 1em;
  flex: none;
  display: block;
}

.sidebar-status-text {
  margin: 8px 8px 0;
  color: var(--np-ink-5);
  font-size: 10.5px;
  line-height: 1.45;
}

.note-toast {
  position: fixed;
  left: 50%;
  bottom: 56px;
  z-index: 1400;
  display: flex;
  align-items: center;
  justify-content: center;
  height: 30px;
  max-width: min(720px, 80vw);
  padding: 0 16px;
  transform: translateX(-50%);
  border-radius: 999px;
  background: var(--np-ink);
  color: #fff;
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  pointer-events: none;
  box-shadow: 0 8px 22px -8px rgba(23, 24, 26, .4);
}
.note-toast-fade-enter-active, .note-toast-fade-leave-active { transition: opacity .18s ease, transform .22s cubic-bezier(.34, 1.4, .64, 1); }
.note-toast-fade-enter-from, .note-toast-fade-leave-to { opacity: 0; transform: translate(-50%, 10px) scale(.95); }

.note-notice {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex: none;
  margin: 8px 16px 0;
  padding: 8px 12px;
  border-radius: 10px;
  background: var(--np-ember-soft);
  color: var(--np-ember);
  font-size: 12px;
}

.note-notice span {
  min-width: 0;
  overflow-wrap: anywhere;
}

.note-notice-close {
  flex: none;
  width: 20px;
  height: 20px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: inherit;
  font-size: 15px;
  line-height: 1;
}

.note-notice-close:hover {
  background: color-mix(in srgb, var(--np-ember) 12%, transparent);
}

.note-conflict {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex: none;
  margin: 8px 16px 0;
  padding: 8px 12px;
  border-radius: 10px;
  background: var(--np-gold-soft);
  color: var(--np-gold);
  font-size: 12px;
}

.note-conflict > span {
  flex: 1;
  min-width: 0;
}

.note-btn {
  flex: none;
  height: 26px;
  padding: 0 12px;
  border: 1px solid var(--np-edge-strong);
  border-radius: var(--np-r-pill);
  background: #fff;
  color: var(--np-ink-2);
  font-size: 11.5px;
  cursor: pointer;
}

.note-btn:hover {
  background: var(--np-surface);
  color: var(--np-ink);
}

.note-btn.is-primary {
  border: 0;
  background: var(--np-primary-bg);
  color: var(--np-primary-text);
}

.note-btn.is-primary:hover {
  background: var(--np-primary-bg-hover);
  color: var(--np-ink);
}

.save-status-text.state-conflict {
  color: var(--np-gold);
}

.save-status-text.state-conflict::before {
  background: var(--np-gold);
}

/* ============================================================
   Motion
   ============================================================ */
@keyframes npCardIn {
  from { opacity: 0; transform: translateY(10px) scale(0.995); }
  to { opacity: 1; transform: none; }
}

@keyframes npPinWiggle {
  0% { transform: rotate(0) scale(1); }
  35% { transform: rotate(-18deg) scale(1.18); }
  70% { transform: rotate(9deg) scale(1.04); }
  100% { transform: rotate(0) scale(1); }
}

@keyframes npDotPulse {
  0%, 100% { opacity: 0.45; transform: scale(0.9); }
  50% { opacity: 1; transform: scale(1.1); }
}

@keyframes npDotPop {
  0% { transform: scale(0.6); }
  55% { transform: scale(1.45); }
  100% { transform: scale(1); }
}

/* ============================================================
   Responsive
   ============================================================ */
@media (max-width: 1360px) {
  .notepad-editor-area :deep(.markdown-preview-scroll),
  .notepad-editor-area :deep(.markdown-title-input),
  .notepad-editor-area :deep(.markdown-body-textarea) {
    padding-left: 32px;
    padding-right: 32px;
  }
}

@media (max-width: 1120px) {
  .mode-btn span {
    display: none;
  }

  .mode-btn {
    padding: 0 8px;
  }

  .project-selector-btn {
    max-width: 110px;
  }
}

@media (max-width: 900px) {
  .notepad-view {
    padding: 8px;
  }

  .sidebar-resizer {
    width: 6px;
  }

  .btn-new {
    width: 30px;
    height: 30px;
  }

  .preview-note-title {
    font-size: 22px;
  }

  .notepad-editor-area :deep(.markdown-preview-scroll),
  .notepad-editor-area :deep(.markdown-title-input),
  .notepad-editor-area :deep(.markdown-body-textarea) {
    padding-left: 20px;
    padding-right: 20px;
  }

  .editor-formatbar {
    display: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .notepad-view *,
  .notepad-view *::before,
  .notepad-view *::after,
  .category-modal *,
  .category-modal *::before,
  .category-modal *::after {
    animation: none !important;
    transition: none !important;
  }
}
</style>

<style scoped>
@keyframes npAppleSpin {
  to { transform: rotate(360deg); }
}
.apple-notes-btn .np-spin-icon {
  animation: npAppleSpin .85s linear infinite;
}
@media (prefers-reduced-motion: reduce) {
  .apple-notes-btn .np-spin-icon { animation: none; }
}
</style>
