# Homepage Bencho UI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Apply the approved Bencho visual system to the existing project overview and explore pages without changing their information architecture or behavior.

**Architecture:** Keep the current Vue templates and component structure. Change scoped presentation in `ProjectOverviewView.vue`, `ExploreView.vue`, and `QuotaPanel.vue`; add only a replay hook for explore bar motion and a per-load random icon assignment for the existing archive ring.

**Tech Stack:** Vue 3 SFCs, scoped CSS, existing theme tokens, existing `ArcRing.vue`, Vite, Electron QA.

**Spec:** `sketches/032-home-bencho-portfolio/index.html` and `sketches/032-home-bencho-portfolio/README.md`.

## Global Constraints

- Preserve the current project overview order: stats → quota → focus cards → grouped remaining projects.
- Preserve the current explore tables, quota front/back layout, dialogs, menus, search, and range controls.
- Do not add dependencies or restructure components.
- Primary buttons use a light, low-saturation color derived from the current theme accent; do not hard-code black.
- Remove archive client filtering and the archive source footnote; keep hover/focus ring interactions.
- Do not commit, push, package, or replace the installed app unless separately requested.

## Review Focus

- Switching project → explore must replay token bar growth; reduced-motion users must see final bars immediately.
- Theme changes must recolor primary buttons without changing text contrast.
- Random archive icons must be valid `GLYPHS` keys, unique per render when enough icons exist, and must not change archive data.
- Removing archive filtering must leave range switching, hover readouts, and ring hover/focus intact.
- The existing explore pie wrapper must keep bars, model composition, and numeric readouts on one row at desktop width.

---

### Task 1: Apply the approved visual system and replay explore bars

**Files:**
- Modify: `src/views/ProjectOverviewView.vue`
- Modify: `src/views/ExploreView.vue`

**Interfaces:**
- Consumes: existing `view` ref and `exploreRef` in `ProjectOverviewView.vue`; existing token bar rendering in `ExploreView.vue`.
- Produces: `replayTokenMotion(): void` exposed by `ExploreView.vue`; parent watches `view` and calls it on explore entry.

- [ ] **Step 1: Add the motion replay hook**

Add a numeric `tokenMotionKey` ref, key the active explore `<tbody>` with it, expose `replayTokenMotion()`, and watch `view` in the parent so entering explore increments the key. Keep reduced-motion CSS intact.

- [ ] **Step 2: Apply scoped Bencho styling**

Use the existing theme tokens for 15px cards, 13px KPI surfaces, hairlines, pill controls, and light low-saturation primary buttons. Do not change template layout. Define primary background/hover/text/border with `color-mix()` from `--bm-accent-blue` and the current card/text colors; keep danger confirmation red.

- [ ] **Step 3: Compile and visually verify**

Run the Vite build. In an isolated Electron profile, verify project/explore switching, right-click menus, search/group collapse, new-project and fail dialogs, one-row token layout, replayed bar animation, and reduced-motion behavior.

### Task 2: Preserve the original quota layout while removing filter/noise and randomizing icons

**Files:**
- Modify: `src/components/QuotaPanel.vue`
- Modify: `AGENTS.md`

**Interfaces:**
- Consumes: existing `archiveRingEntries`, `archiveRange`, `archiveHover`, `archivePoints`, and `ArcRing.vue` entries/icons.
- Produces: valid unique icon names from `GLYPHS` for each archive ring entry; no archive client selection API in the template.

- [ ] **Step 1: Remove archive client filtering and the source note**

Remove the `ArcRing @select` wiring, selected-client state/filter chip, and related filtering in `archivePoints`. Keep 30-day/all range switching, hover readouts, and ring hover/focus behavior. Delete the archive footnote text and its now-unused CSS.

- [ ] **Step 2: Randomize ring icons per archive data render**

Replace the fixed client→icon map with a shuffled pool of existing keys (`sparkles`, `runs`, `link`, `doc`, `library`, `book`, `dashboard`, `review`). Assign unique icons to the current entries on each archive data refresh; do not alter entries, colors, or values.

- [ ] **Step 3: Verify quota interactions and update documentation**

Run `npm run check:quota` and `npm run check:token-monitor-archive`. In the isolated app, verify front/back flip, provider spend dialogs, four archive stat cards, ring/legend hover, 30/all ranges, random valid icons, and absence of the source note. Document the homepage visual rules and motion hook in `AGENTS.md`.

### Final verification

- [ ] Run `npm run build:vite`, `npm run check:quota`, and `npm run check:token-monitor-archive` with zero failures.
- [ ] Compare project, explore, and Token archive views against the approved original-layout prototype at 1440×900.
- [ ] Confirm no files outside the three Vue components and `AGENTS.md` were changed by this implementation.
