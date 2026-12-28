import type {
  OrcaWindowOption,
  PanelBindingMode,
  PanelBindingState,
  SetPanelBindingInput,
  WorkspaceSnapshot,
} from './protocol.ts'

export interface OrcaWindowSnapshot {
  windowKey: string
  kind: string
  title: string
  focused: boolean
  live: boolean
  workspaceKey: string | null
  hostId: string | null
  activeRepoId: string | null
}

export interface WindowWorkspaceRowLike {
  id: string
  kind?: 'worktree' | 'folder'
  name: string
  project?: string | null
  projectId?: string | null
  path: string
  branch: string | null
  hostId: string | null
}

export interface PanelSessionRecord {
  panelId: string
  binding: PanelBindingState
  visible: boolean
  lastSeenAt: number
  explicit: boolean
  autoClaimTried: boolean
  confirmedMain: boolean
  initialProbeDone: boolean
  surface: 'panel' | 'editor'
  workspace: WorkspaceSnapshot | null
  lastWindowWorkspaceKey: string | null
  lastWindowHostId: string | null
}

export const PANEL_ACTIVE_IDLE_TTL_MS = 2 * 60_000
export const PANEL_RECORD_STALE_TTL_MS = 15 * 60_000

export function normalizePathForWindowMatch(rawPath: string | null | undefined): string {
  if (!rawPath) return ''
  let normalized = rawPath.trim().replace(/\\/g, '/').replace(/\/+$/, '')
  if (/^[A-Za-z]:$/.test(normalized)) normalized += '/'
  const isWinPath = /^[A-Za-z]:\//.test(normalized) || /^\/\/[^/]+\//.test(normalized)
  return isWinPath ? normalized.toLowerCase() : normalized
}

export function parseWindowWorkspaceKey(workspaceKey: string | null | undefined): {
  raw: string
  kind: 'worktree' | 'folder' | 'raw'
  repoId: string | null
  path: string | null
  folderId: string | null
} | null {
  const raw = typeof workspaceKey === 'string' ? workspaceKey.trim() : ''
  if (!raw) return null
  const sep = raw.indexOf('::')
  if (sep > 0) {
    const repoId = raw.slice(0, sep).trim()
    const wsPath = raw.slice(sep + 2).trim()
    if (wsPath) {
      return {
        raw,
        kind: 'worktree',
        repoId: repoId || null,
        path: wsPath,
        folderId: null,
      }
    }
  }
  const folderMatch = /^folder:(.+)$/i.exec(raw)
  if (folderMatch?.[1]) {
    return {
      raw,
      kind: 'folder',
      repoId: null,
      path: null,
      folderId: folderMatch[1].trim(),
    }
  }
  return {
    raw,
    kind: 'raw',
    repoId: null,
    path: null,
    folderId: null,
  }
}

function normalizeHostIdForCompare(hostId: string | null | undefined): string {
  const trimmed = typeof hostId === 'string' ? hostId.trim() : ''
  return trimmed || 'local'
}

function isHostCompatible(rowHostId: string | null | undefined, targetHostId: string | null | undefined): boolean {
  if (!targetHostId) return true
  const a = normalizeHostIdForCompare(rowHostId)
  const b = normalizeHostIdForCompare(targetHostId)
  return a === b
}

/**
 * Strict, path-aware matcher for Orca window workspaceKey -> workspace.list row.
 * Never falls back to bare repo UUID substring matching (which collides across
 * sibling worktrees of the same Git repository).
 */
export function matchWindowWorkspaceRow<T extends WindowWorkspaceRowLike>(
  workspaces: readonly T[],
  workspaceKey: string | null | undefined,
  hostId?: string | null,
): T | undefined {
  const parsed = parseWindowWorkspaceKey(workspaceKey)
  if (!parsed) return undefined

  // 1. Exact ID match (prefer host-compatible match)
  const exactHost = workspaces.find((ws) => ws.id === parsed.raw && isHostCompatible(ws.hostId, hostId))
  if (exactHost) return exactHost
  const exactAny = workspaces.find((ws) => ws.id === parsed.raw)
  if (exactAny && (!hostId || !exactAny.hostId)) return exactAny

  // 2. Worktree "<repoId>::<path>" normalized path match
  if (parsed.kind === 'worktree' && parsed.path) {
    const targetNorm = normalizePathForWindowMatch(parsed.path)
    if (targetNorm) {
      const byRepoAndPath = workspaces.find(
        (ws) =>
          isHostCompatible(ws.hostId, hostId) &&
          normalizePathForWindowMatch(ws.path) === targetNorm &&
          (!parsed.repoId || !ws.projectId || ws.projectId === parsed.repoId),
      )
      if (byRepoAndPath) return byRepoAndPath

      const byPathHost = workspaces.find(
        (ws) => isHostCompatible(ws.hostId, hostId) && normalizePathForWindowMatch(ws.path) === targetNorm,
      )
      if (byPathHost) return byPathHost
    }
  }

  // 3. Folder workspace key match ("folder:<id>")
  if (parsed.kind === 'folder' && parsed.folderId) {
    const fid = parsed.folderId
    const folderHit = workspaces.find(
      (ws) =>
        isHostCompatible(ws.hostId, hostId) &&
        ws.kind === 'folder' &&
        (ws.id === parsed.raw || ws.id === fid || ws.id.endsWith(`:${fid}`) || ws.id.endsWith(`::${fid}`)),
    )
    if (folderHit) return folderHit
  }

  return undefined
}

export function parseOrcaWindowListOutput(stdout: string): OrcaWindowSnapshot[] | null {
  const trimmed = String(stdout ?? '').trim()
  if (!trimmed) return null
  const jsonStart = trimmed.indexOf('{')
  const jsonEnd = trimmed.lastIndexOf('}')
  if (jsonStart < 0 || jsonEnd <= jsonStart) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed.slice(jsonStart, jsonEnd + 1))
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') return null
  const root = parsed as Record<string, unknown>
  if (root.ok === false) return null
  const result = root.result && typeof root.result === 'object'
    ? (root.result as Record<string, unknown>)
    : root
  if (!Array.isArray(result.windows)) return null

  const out: OrcaWindowSnapshot[] = []
  for (const item of result.windows) {
    if (!item || typeof item !== 'object') continue
    const row = item as Record<string, unknown>
    const windowKey = typeof row.windowKey === 'string' ? row.windowKey.trim() : ''
    if (!windowKey) continue
    const live = row.live !== false
    if (!live) continue
    const view = row.view && typeof row.view === 'object' ? (row.view as Record<string, unknown>) : null
    const activeWs = view?.activeWorkspace && typeof view.activeWorkspace === 'object'
      ? (view.activeWorkspace as Record<string, unknown>)
      : null
    const workspaceKey = typeof activeWs?.workspaceKey === 'string' && activeWs.workspaceKey.trim()
      ? activeWs.workspaceKey.trim()
      : null
    const hostId = typeof activeWs?.hostId === 'string' && activeWs.hostId.trim()
      ? activeWs.hostId.trim()
      : null
    const activeRepoId = typeof view?.activeRepoId === 'string' && view.activeRepoId.trim()
      ? view.activeRepoId.trim()
      : null
    out.push({
      windowKey,
      kind: typeof row.kind === 'string' ? row.kind.trim() : (windowKey === 'main' ? 'main' : 'secondary'),
      title: typeof row.title === 'string' ? row.title.trim() : '',
      focused: row.focused === true,
      live,
      workspaceKey,
      hostId,
      activeRepoId,
    })
  }
  return out
}

export function formatWorkspaceRowDisplayLabel(
  ws: Pick<WindowWorkspaceRowLike, 'project' | 'name' | 'branch' | 'path'> | null | undefined,
  fallbackKey?: string | null,
): string | null {
  if (ws) {
    const project = typeof ws.project === 'string' ? ws.project.trim() : ''
    const name = typeof ws.name === 'string' ? ws.name.trim() : ''
    const branch = typeof ws.branch === 'string' ? ws.branch.trim() : ''
    const pathBase = ws.path ? ws.path.trim().replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean).pop() ?? '' : ''
    const primary = project || (name && name !== branch ? name : '') || pathBase || name
    const sub = name && name !== primary && name !== branch ? name : (branch && branch !== primary ? branch : '')
    if (primary && sub) return `${primary} / ${sub}`
    if (primary) return primary
  }
  const parsed = parseWindowWorkspaceKey(fallbackKey)
  if (parsed?.path) {
    const base = parsed.path.replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean).pop()
    if (base) return base
  }
  return null
}

export function buildOrcaWindowOptions(
  windows: readonly OrcaWindowSnapshot[],
  workspaces: readonly WindowWorkspaceRowLike[],
): OrcaWindowOption[] {
  return windows.map((win) => {
    const matched = matchWindowWorkspaceRow(workspaces, win.workspaceKey, win.hostId)
    const wsLabel = formatWorkspaceRowDisplayLabel(matched, win.workspaceKey)
    return {
      windowKey: win.windowKey,
      kind: win.kind,
      title: win.title || (win.windowKey === 'main' ? 'Main Window' : win.windowKey.slice(0, 8)),
      focused: win.focused,
      live: win.live,
      workspaceKey: win.workspaceKey,
      hostId: win.hostId,
      workspaceId: matched?.id ?? null,
      workspaceLabel: wsLabel,
    }
  })
}

export class PanelBindingManager {
  private readonly records = new Map<string, PanelSessionRecord>()

  clear(): void {
    this.records.clear()
  }

  ensurePanel(panelId: string, now = Date.now(), surface?: 'panel' | 'editor'): PanelSessionRecord {
    let rec = this.records.get(panelId)
    if (!rec) {
      rec = {
        panelId,
        binding: { mode: 'main' },
        visible: true,
        lastSeenAt: now,
        explicit: false,
        autoClaimTried: false,
        confirmedMain: false,
        initialProbeDone: false,
        surface: surface ?? 'panel',
        workspace: null,
        lastWindowWorkspaceKey: null,
        lastWindowHostId: null,
      }
      this.records.set(panelId, rec)
    } else {
      rec.lastSeenAt = now
      if (surface) rec.surface = surface
    }
    return rec
  }

  getPanel(panelId: string): PanelSessionRecord | undefined {
    return this.records.get(panelId)
  }

  listPanels(): PanelSessionRecord[] {
    return Array.from(this.records.values())
  }

  getBinding(panelId: string): PanelBindingState {
    const rec = this.records.get(panelId)
    return rec ? { ...rec.binding } : { mode: 'main' }
  }

  setPanelWorkspace(panelId: string, ws: WorkspaceSnapshot | null, now = Date.now()): void {
    const rec = this.ensurePanel(panelId, now)
    rec.workspace = ws
  }

  /**
   * Conservative auto-claim (Q2 Option A):
   * - Never overrides explicit user binding or a panel already bound to a window/workspace.
   * - Never guesses when all windows have focused === false or when the panel itself is not visible.
   * - If only the main window exists when a sidebar panel first mounts, permanently confirms it as main
   *   (in Orca, each BrowserWindow has a distinct panel.id that never moves across windows).
   * - When a secondary split window IS OS-focused, allows claiming on initial mount even if the guest
   *   <webview> reports document.hasFocus() === false, as long as this panel wasn't already probed or
   *   confirmed as main; subsequent claims require confirmed focus or user interaction.
   */
  tryAutoClaim(
    panelId: string,
    windows: readonly OrcaWindowSnapshot[],
    opts?: { visible?: boolean; focused?: boolean; userAction?: boolean; now?: number; surface?: 'panel' | 'editor' },
  ): { claimed: boolean; binding: PanelBindingState } {
    const now = opts?.now ?? Date.now()
    const rec = this.ensurePanel(panelId, now, opts?.surface)
    if (typeof opts?.visible === 'boolean') {
      rec.visible = opts.visible
    }
    if (rec.surface === 'editor' || rec.explicit || rec.binding.mode !== 'main') {
      return { claimed: false, binding: { ...rec.binding } }
    }
    if (!rec.visible) {
      return { claimed: false, binding: { ...rec.binding } }
    }
    if (windows.length <= 1) {
      if (windows.length === 1 && windows[0]?.windowKey === 'main') {
        rec.confirmedMain = true
        rec.autoClaimTried = true
        rec.initialProbeDone = true
      }
      return { claimed: false, binding: { ...rec.binding } }
    }
    const wasInitialProbe = !rec.initialProbeDone
    const focusedWin = windows.find((w) => w.focused && w.live)
    if (!focusedWin) {
      // All windows unfocused (e.g. cold restore or user in another app): never guess.
      rec.initialProbeDone = true
      return { claimed: false, binding: { ...rec.binding } }
    }
    const panelConfirmedFocused = opts?.focused === true || opts?.userAction === true
    if (focusedWin.windowKey === 'main') {
      rec.initialProbeDone = true
      if (panelConfirmedFocused) {
        rec.confirmedMain = true
        rec.autoClaimTried = true
      }
      return { claimed: false, binding: { ...rec.binding } }
    }
    // Focused window is a secondary split window.
    // On initial mount inside a focused split window, Electron <webview> document.hasFocus()
    // is commonly false until the user clicks inside the guest frame — allow claiming on first
    // probe unless this panel is already confirmed as main; afterwards require explicit focus/action.
    const allowClaim = panelConfirmedFocused || (wasInitialProbe && !rec.autoClaimTried && !rec.confirmedMain)
    rec.initialProbeDone = true
    if (!allowClaim) {
      return { claimed: false, binding: { ...rec.binding } }
    }
    rec.autoClaimTried = true
    rec.confirmedMain = false
    rec.binding = {
      mode: 'window',
      windowKey: focusedWin.windowKey,
      windowTitle: focusedWin.title || null,
      autoBound: true,
    }
    rec.lastWindowWorkspaceKey = focusedWin.workspaceKey
    rec.lastWindowHostId = focusedWin.hostId
    return { claimed: true, binding: { ...rec.binding } }
  }

  /**
   * Pigeonhole deduction for 2-window setups:
   * Orca's PluginPanelController issues at most ONE panel.id per (BrowserWindow, contributionId).
   * If a sidebar panel is already confirmed in the main window, AND there is exactly ONE unbound
   * live secondary window AND exactly ONE other unconfirmed visible sidebar panel, that panel
   * mathematically belongs to that secondary window (even if the split window is not focused yet).
   */
  reconcilePigeonholeClaims(
    windows: readonly OrcaWindowSnapshot[],
    now = Date.now(),
  ): Array<{ panelId: string; window: OrcaWindowSnapshot; binding: PanelBindingState }> {
    const liveSecondary = windows.filter((w) => w.live && w.windowKey !== 'main')
    if (liveSecondary.length === 0) return []

    const hasConfirmedMain = Array.from(this.records.values()).some(
      (r) =>
        r.surface === 'panel' &&
        r.binding.mode === 'main' &&
        r.confirmedMain &&
        r.visible &&
        now - r.lastSeenAt <= PANEL_ACTIVE_IDLE_TTL_MS,
    )
    if (!hasConfirmedMain) return []

    const boundWindowKeys = new Set<string>()
    for (const r of this.records.values()) {
      if (r.binding.mode === 'window' && r.binding.windowKey) {
        boundWindowKeys.add(r.binding.windowKey)
      }
    }
    const unboundSecondary = liveSecondary.filter((w) => !boundWindowKeys.has(w.windowKey))
    if (unboundSecondary.length !== 1) return []

    const candidates = Array.from(this.records.values()).filter(
      (r) =>
        r.surface === 'panel' &&
        r.binding.mode === 'main' &&
        !r.explicit &&
        !r.confirmedMain &&
        r.visible &&
        now - r.lastSeenAt <= PANEL_ACTIVE_IDLE_TTL_MS,
    )
    if (candidates.length !== 1) return []

    const targetPanel = candidates[0]!
    const targetWin = unboundSecondary[0]!
    targetPanel.autoClaimTried = true
    targetPanel.initialProbeDone = true
    targetPanel.confirmedMain = false
    targetPanel.binding = {
      mode: 'window',
      windowKey: targetWin.windowKey,
      windowTitle: targetWin.title || null,
      autoBound: true,
    }
    targetPanel.lastWindowWorkspaceKey = targetWin.workspaceKey
    targetPanel.lastWindowHostId = targetWin.hostId
    return [{ panelId: targetPanel.panelId, window: targetWin, binding: { ...targetPanel.binding } }]
  }

  setBinding(
    panelId: string,
    input: SetPanelBindingInput,
    meta?: { windowTitle?: string | null; workspaceLabel?: string | null; now?: number },
  ): PanelBindingState {
    const now = meta?.now ?? Date.now()
    const rec = this.ensurePanel(panelId, now)
    rec.explicit = true
    rec.autoClaimTried = true
    rec.initialProbeDone = true
    const mode: PanelBindingMode =
      input.mode === 'window' || input.mode === 'workspace' ? input.mode : 'main'
    if (mode === 'window' && input.windowKey && input.windowKey !== 'main') {
      rec.confirmedMain = false
      rec.binding = {
        mode: 'window',
        windowKey: input.windowKey,
        windowTitle: meta?.windowTitle ?? null,
        autoBound: false,
      }
      rec.lastWindowWorkspaceKey = null
      rec.lastWindowHostId = null
    } else if (mode === 'workspace' && input.workspaceId) {
      rec.confirmedMain = false
      rec.binding = {
        mode: 'workspace',
        workspaceId: input.workspaceId,
        workspaceLabel: meta?.workspaceLabel ?? null,
        autoBound: false,
      }
      rec.lastWindowWorkspaceKey = null
      rec.lastWindowHostId = null
    } else {
      rec.confirmedMain = true
      rec.binding = { mode: 'main', autoBound: false }
      rec.lastWindowWorkspaceKey = null
      rec.lastWindowHostId = null
    }
    return { ...rec.binding }
  }

  reportVisibility(
    panelId: string,
    visible: boolean,
    now = Date.now(),
  ): PanelSessionRecord {
    const rec = this.ensurePanel(panelId, now)
    rec.visible = Boolean(visible)
    rec.lastSeenAt = now
    return rec
  }

  /**
   * Reconciles live windows against panel bindings:
   * - Falls back panels bound to closed windows back to 'main'.
   * - Updates windowTitle metadata when changed.
   * - Detects active workspace key changes on bound secondary windows.
   * - Prunes stale hidden records after PANEL_RECORD_STALE_TTL_MS.
   */
  reconcileWithWindows(
    windows: readonly OrcaWindowSnapshot[],
    now = Date.now(),
  ): {
    fallbackPanels: string[]
    changedWindowPanels: Array<{ panelId: string; window: OrcaWindowSnapshot }>
  } {
    const byKey = new Map<string, OrcaWindowSnapshot>()
    for (const w of windows) {
      if (w.live) byKey.set(w.windowKey, w)
    }
    const fallbackPanels: string[] = []
    const changedWindowPanels: Array<{ panelId: string; window: OrcaWindowSnapshot }> = []

    for (const [panelId, rec] of Array.from(this.records.entries())) {
      if (!rec.visible && now - rec.lastSeenAt > PANEL_RECORD_STALE_TTL_MS) {
        this.records.delete(panelId)
        continue
      }
      if (rec.binding.mode !== 'window' || !rec.binding.windowKey) continue
      const win = byKey.get(rec.binding.windowKey)
      if (!win) {
        rec.binding = { mode: 'main', autoBound: false }
        rec.explicit = false
        rec.lastWindowWorkspaceKey = null
        rec.lastWindowHostId = null
        fallbackPanels.push(panelId)
        continue
      }
      if (win.title && win.title !== rec.binding.windowTitle) {
        rec.binding = { ...rec.binding, windowTitle: win.title }
      }
      if (
        win.workspaceKey !== rec.lastWindowWorkspaceKey ||
        win.hostId !== rec.lastWindowHostId
      ) {
        rec.lastWindowWorkspaceKey = win.workspaceKey
        rec.lastWindowHostId = win.hostId
        changedWindowPanels.push({ panelId, window: win })
      }
    }

    return { fallbackPanels, changedWindowPanels }
  }

  hasActiveWindowWatchers(now = Date.now()): boolean {
    for (const rec of this.records.values()) {
      if (
        rec.binding.mode === 'window' &&
        rec.binding.windowKey &&
        rec.visible &&
        now - rec.lastSeenAt <= PANEL_ACTIVE_IDLE_TTL_MS
      ) {
        return true
      }
    }
    return false
  }

  getActivePanelIdsForMode(mode: PanelBindingMode): string[] {
    const ids: string[] = []
    for (const rec of this.records.values()) {
      if (rec.binding.mode === mode) ids.push(rec.panelId)
    }
    return ids
  }

  getPanelIdsMatchingWorkspaceRoot(
    targetRoot: string | null | undefined,
    mainWorkspace: WorkspaceSnapshot,
    sameRootFn: (a: string | null | undefined, b: string | null | undefined) => boolean,
  ): string[] {
    if (!targetRoot) return []
    const ids: string[] = []
    for (const rec of this.records.values()) {
      const ws = rec.binding.mode === 'main' ? mainWorkspace : rec.workspace
      if (ws?.path && sameRootFn(ws.path, targetRoot)) {
        ids.push(rec.panelId)
      }
    }
    return ids
  }

  getPanelIdsMatchingWorkspaceId(
    workspaceId: string | null | undefined,
    mainWorkspace: WorkspaceSnapshot,
  ): string[] {
    if (!workspaceId) return []
    const ids: string[] = []
    for (const rec of this.records.values()) {
      const ws = rec.binding.mode === 'main' ? mainWorkspace : rec.workspace
      if (ws?.workspaceId && ws.workspaceId === workspaceId) {
        ids.push(rec.panelId)
      }
    }
    return ids
  }

  /**
   * Returns all backend pool keys / workspace roots currently referenced by any visible active panel
   * (plus the main workspace when main panels exist), used to prevent idle eviction of active backends.
   */
  isWorkspaceRootActivelyReferenced(
    targetRoot: string | null | undefined,
    mainWorkspace: WorkspaceSnapshot,
    sameRootFn: (a: string | null | undefined, b: string | null | undefined) => boolean,
    now = Date.now(),
  ): boolean {
    if (!targetRoot) return false
    if (this.records.size === 0) {
      return Boolean(mainWorkspace.path && sameRootFn(mainWorkspace.path, targetRoot))
    }
    for (const rec of this.records.values()) {
      if (!rec.visible && now - rec.lastSeenAt > PANEL_ACTIVE_IDLE_TTL_MS) continue
      const ws = rec.binding.mode === 'main' ? mainWorkspace : rec.workspace
      if (ws?.path && sameRootFn(ws.path, targetRoot)) return true
    }
    return false
  }

  /**
   * Resolves the best single panel to receive a global command (e.g. Cmd+K / Refresh)
   * given the current focused window snapshot.
   */
  pickCommandTargetPanel(focusedWindowKey: string | null | undefined): string | null {
    if (focusedWindowKey && focusedWindowKey !== 'main') {
      const boundVisible = Array.from(this.records.values()).find(
        (r) => r.binding.mode === 'window' && r.binding.windowKey === focusedWindowKey && r.visible,
      )
      if (boundVisible) return boundVisible.panelId
      const boundAny = Array.from(this.records.values()).find(
        (r) => r.binding.mode === 'window' && r.binding.windowKey === focusedWindowKey,
      )
      if (boundAny) return boundAny.panelId
    }
    const mainVisible = Array.from(this.records.values()).find(
      (r) => r.binding.mode === 'main' && r.visible,
    )
    if (mainVisible) return mainVisible.panelId
    const mainAny = Array.from(this.records.values()).find((r) => r.binding.mode === 'main')
    if (mainAny) return mainAny.panelId
    return null
  }
}
