import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import vm from 'node:vm'
import { mockHost, mountWorker } from 'orca/testing'
import {
  buildOrcaWindowOptions,
  matchWindowWorkspaceRow,
  PanelBindingManager,
  parseOrcaWindowListOutput,
  type OrcaWindowSnapshot,
} from './window-binding.ts'
import * as main from './worker.ts'

test('Q6: parseOrcaWindowListOutput and matchWindowWorkspaceRow distinguish sibling worktrees of the same repo without bare UUID fallback', () => {
  const rawCliOutput = JSON.stringify({
    ok: true,
    result: {
      windows: [
        {
          windowKey: 'main',
          kind: 'main',
          title: '主窗口',
          focused: false,
          live: true,
          view: {
            activeWorkspace: {
              hostId: 'local',
              workspaceKey: '79070e06-72ad-4c7f-a608-e8b7c8eb560a::E:/proj/repo-wt-a',
            },
            activeRepoId: '79070e06-72ad-4c7f-a608-e8b7c8eb560a',
          },
        },
        {
          windowKey: 'win-split-2',
          kind: 'tab',
          title: 'OMP Chat',
          focused: true,
          live: true,
          view: {
            activeWorkspace: {
              hostId: 'local',
              workspaceKey: '79070e06-72ad-4c7f-a608-e8b7c8eb560a::e:/proj/repo-wt-b/',
            },
            activeRepoId: '79070e06-72ad-4c7f-a608-e8b7c8eb560a',
          },
        },
        {
          windowKey: 'win-closed',
          kind: 'tab',
          title: 'Closed',
          focused: false,
          live: false,
          view: {},
        },
      ],
    },
  })

  const windows = parseOrcaWindowListOutput(rawCliOutput)
  assert.ok(windows)
  assert.equal(windows.length, 2, 'dead windows with live=false must be filtered out')

  const workspaces = [
    {
      id: '79070e06-72ad-4c7f-a608-e8b7c8eb560a::E:\\proj\\repo-wt-a',
      kind: 'worktree' as const,
      name: 'wt-a',
      project: 'zjjg-zbgs',
      projectId: '79070e06-72ad-4c7f-a608-e8b7c8eb560a',
      path: 'E:\\proj\\repo-wt-a',
      branch: 'main',
      hostId: 'local',
    },
    {
      id: '79070e06-72ad-4c7f-a608-e8b7c8eb560a::E:\\proj\\repo-wt-b',
      kind: 'worktree' as const,
      name: 'wt-b',
      project: 'zjjg-zbgs',
      projectId: '79070e06-72ad-4c7f-a608-e8b7c8eb560a',
      path: 'E:\\proj\\repo-wt-b',
      branch: 'feat/split',
      hostId: 'local',
    },
    {
      id: 'folder:notes-1',
      kind: 'folder' as const,
      name: 'Notes',
      project: null,
      projectId: null,
      path: 'E:\\notes',
      branch: null,
      hostId: 'local',
    },
  ]

  // Must match wt-b despite slash & case differences, NOT collide with wt-a via shared repoId UUID
  const hitB = matchWindowWorkspaceRow(workspaces, windows[1]!.workspaceKey, windows[1]!.hostId)
  assert.equal(hitB?.name, 'wt-b')

  // Unknown third worktree of the same repo must return undefined instead of mis-matching wt-a
  const hitUnknown = matchWindowWorkspaceRow(
    workspaces,
    '79070e06-72ad-4c7f-a608-e8b7c8eb560a::E:/proj/repo-wt-unknown',
    'local',
  )
  assert.equal(hitUnknown, undefined)

  // Folder workspace key matches cleanly
  const hitFolder = matchWindowWorkspaceRow(workspaces, 'folder:notes-1', 'local')
  assert.equal(hitFolder?.id, 'folder:notes-1')

  const opts = buildOrcaWindowOptions(windows, workspaces)
  assert.equal(opts[1]?.workspaceLabel, 'zjjg-zbgs / wt-b')
})

test('Q2 & Q4: PanelBindingManager auto-claims conservatively, stops polling on hide, and falls back on window close', () => {
  const mgr = new PanelBindingManager()
  const unfocusedWindows: OrcaWindowSnapshot[] = [
    { windowKey: 'main', kind: 'main', title: 'Main', focused: false, live: true, workspaceKey: 'ws-a', hostId: 'local', activeRepoId: null },
    { windowKey: 'split-1', kind: 'tab', title: 'Split', focused: false, live: true, workspaceKey: 'ws-b', hostId: 'local', activeRepoId: null },
  ]

  // All windows unfocused -> never guess
  const c0 = mgr.tryAutoClaim('panel-1', unfocusedWindows, { visible: true, focused: true })
  assert.equal(c0.claimed, false)
  assert.equal(c0.binding.mode, 'main')

  // Main focused on panel-main -> locks autoClaimTried on main
  const mainFocused: OrcaWindowSnapshot[] = [
    { ...unfocusedWindows[0]!, focused: true },
    { ...unfocusedWindows[1]!, focused: false },
  ]
  const cMain = mgr.tryAutoClaim('panel-main', mainFocused, { visible: true, focused: true, userAction: true })
  assert.equal(cMain.claimed, false)
  assert.equal(mgr.getPanel('panel-main')?.autoClaimTried, true)

  // Secondary focused on visible panel-split -> auto-claims split-1 even when webview document.hasFocus() is false on initial mount
  const splitFocused: OrcaWindowSnapshot[] = [
    { ...unfocusedWindows[0]!, focused: false },
    { ...unfocusedWindows[1]!, focused: true },
  ]
  const cSplit = mgr.tryAutoClaim('panel-split', splitFocused, { visible: true, focused: false })
  assert.equal(cSplit.claimed, true)
  assert.equal(cSplit.binding.mode, 'window')
  assert.equal(cSplit.binding.windowKey, 'split-1')
  assert.equal(cSplit.binding.autoBound, true)
  assert.equal(mgr.hasActiveWindowWatchers(), true)

  // Main panel already confirmed on main must NEVER steal split-1 when refreshed in background
  const cMainNoSteal = mgr.tryAutoClaim('panel-main', splitFocused, { visible: true, focused: false })
  assert.equal(cMainNoSteal.claimed, false)
  assert.equal(cMainNoSteal.binding.mode, 'main')

  // Pigeonhole deduction: when both panels reload while main is focused, confirming panel-a in main
  // immediately deduces that the sole other visible unconfirmed panel-b belongs to the sole split window.
  const mgr2 = new PanelBindingManager()
  mgr2.tryAutoClaim('panel-a', mainFocused, { visible: true, focused: false })
  mgr2.tryAutoClaim('panel-b', mainFocused, { visible: true, focused: false })
  assert.equal(mgr2.reconcilePigeonholeClaims(mainFocused).length, 0, 'must not deduce before main panel is confirmed')
  mgr2.tryAutoClaim('panel-a', mainFocused, { visible: true, focused: true, userAction: true })
  const deduced = mgr2.reconcilePigeonholeClaims(mainFocused)
  assert.equal(deduced.length, 1)
  assert.equal(deduced[0]?.panelId, 'panel-b')
  assert.equal(deduced[0]?.window.windowKey, 'split-1')
  assert.equal(mgr2.getBinding('panel-b').mode, 'window')

  // Single-window mount immediately confirms panel as main so a later split panel deduces automatically
  const mgr3 = new PanelBindingManager()
  mgr3.tryAutoClaim('panel-only-main', [mainFocused[0]!], { visible: true, focused: false })
  assert.equal(mgr3.getPanel('panel-only-main')?.confirmedMain, true)
  mgr3.tryAutoClaim('panel-late-split', mainFocused, { visible: true, focused: false })
  const deducedLate = mgr3.reconcilePigeonholeClaims(mainFocused)
  assert.equal(deducedLate.length, 1)
  assert.equal(deducedLate[0]?.panelId, 'panel-late-split')
  assert.equal(deducedLate[0]?.window.windowKey, 'split-1')

  // Hiding panel-split immediately pauses window watcher polling
  mgr.reportVisibility('panel-split', false)
  assert.equal(mgr.hasActiveWindowWatchers(), false)
  mgr.reportVisibility('panel-split', true)
  assert.equal(mgr.hasActiveWindowWatchers(), true)

  // Switching workspace in split-1 is detected by reconcileWithWindows
  const switchedSplit: OrcaWindowSnapshot[] = [
    mainFocused[0]!,
    { ...splitFocused[1]!, workspaceKey: 'ws-c' },
  ]
  const rec1 = mgr.reconcileWithWindows(switchedSplit)
  assert.equal(rec1.fallbackPanels.length, 0)
  assert.deepEqual(rec1.changedWindowPanels.map((x) => x.panelId), ['panel-split'])

  // Closing split-1 gracefully falls back panel-split to main
  const rec2 = mgr.reconcileWithWindows([mainFocused[0]!])
  assert.deepEqual(rec2.fallbackPanels, ['panel-split'])
  assert.equal(mgr.getBinding('panel-split').mode, 'main')
  assert.equal(mgr.hasActiveWindowWatchers(), false)
})

test('Q1, Q5, Q8: multi-panel worker isolates parallel local backends, targeted broadcasts, preview leases, commands, and readRichAsset security gate', async () => {
  const tmpRoot = mkdtempSync(resolve(tmpdir(), 'evolve-multi-win-'))
  const repoA = resolve(tmpRoot, 'repo-a')
  const repoB = resolve(tmpRoot, 'repo-b')
  const repoC = resolve(tmpRoot, 'repo-c')
  mkdirSync(resolve(repoA, '.evolve'), { recursive: true })
  mkdirSync(resolve(repoB, '.evolve'), { recursive: true })
  mkdirSync(resolve(repoC, '.evolve'), { recursive: true })
  // Create a 1x1 valid PNG in repoB and repoC for Q8 readRichAsset testing
  const png1x1 = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  )
  writeFileSync(resolve(repoB, 'shot-b.png'), png1x1)
  writeFileSync(resolve(repoC, 'shot-c.png'), png1x1)

  const spawnLog = resolve(tmpRoot, 'spawns.log')
  const mockCliPath = resolve(tmpRoot, 'mock-multi-cli.cjs')
  writeFileSync(
    mockCliPath,
    `
      const fs = require('node:fs');
      const http = require('node:http');
      const rootIdx = process.argv.indexOf('--root');
      let currentRoot = rootIdx !== -1 ? process.argv[rootIdx + 1] : process.cwd();
      fs.appendFileSync(${JSON.stringify(spawnLog)}, currentRoot + '\\n');
      const token = process.env.EVOLVE_PANEL_TOKEN || '';
      const srv = http.createServer((req, res) => {
        if (req.headers['x-evolve-token'] !== token) { res.writeHead(401); res.end('no'); return; }
        const url = new URL(req.url || '/', 'http://127.0.0.1');
        if (url.pathname === '/api/v1/health') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ version: '0.14.1-multi', apiVersion: 2, capabilities: ['triage', 'kb'] }));
          return;
        }
        if (url.pathname === '/api/v1/events') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write(': ok\\n\\n');
          return;
        }
        if (url.pathname === '/api/v1/workspaces/select' && req.method === 'POST') {
          let body = '';
          req.on('data', (c) => { body += c; });
          req.on('end', () => {
            const parsed = JSON.parse(body || '{}');
            if (parsed.root) currentRoot = parsed.root;
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, root: currentRoot }));
          });
          return;
        }
        if (url.pathname === '/api/v1/overview') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ root: currentRoot, counts: { pendingChanges: 1 } }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ root: currentRoot }));
      });
      srv.listen(0, '127.0.0.1', () => {
        process.stdout.write(JSON.stringify({ url: 'http://127.0.0.1:' + srv.address().port, root: currentRoot, apiVersion: 2 }) + '\\n');
      });
    `,
    'utf8',
  )

  const workspaces = [
    { id: 'repo-1::' + repoA, kind: 'worktree' as const, name: 'repo-a', project: 'repo-a', path: repoA, branch: 'main', hostId: 'local' },
    { id: 'repo-2::' + repoB, kind: 'worktree' as const, name: 'repo-b', project: 'repo-b', path: repoB, branch: 'feat/b', hostId: 'local' },
    { id: 'repo-3::' + repoC, kind: 'worktree' as const, name: 'repo-c', project: 'repo-c', path: repoC, branch: 'feat/c', hostId: 'local' },
  ]
  let mainCtx = { workspaceId: workspaces[0]!.id, branch: 'main', displayName: 'repo-a', terminals: [] }
  let liveWindows: OrcaWindowSnapshot[] = [
    { windowKey: 'main', kind: 'main', title: 'Main', focused: true, live: true, workspaceKey: workspaces[0]!.id, hostId: 'local', activeRepoId: 'repo-1' },
    { windowKey: 'split-2', kind: 'tab', title: 'OMP Chat', focused: false, live: true, workspaceKey: workspaces[1]!.id, hostId: 'local', activeRepoId: 'repo-2' },
  ]

  main.resetWorkerCachesForTest()
  main.resetTrackedTasksForTest()
  main.setOrcaWindowListProviderForTest(async () => liveWindows)

  const host = mockHost({
    settings: { evolveBin: `"${process.execPath}" "${mockCliPath}"`, autoFollowWorkspace: true },
    results: {
      'workspace.readContext': () => mainCtx,
      'workspace.list': { workspaces, truncated: false },
      'editor.open': { opened: true },
      'statusBar.update': { ok: true },
    },
  })

  // Capture raw panel handlers so we can invoke with distinct panel.id callers (panel-main vs panel-split)
  const rawHandlers = new Map<string, (input: any, ctx: any) => any>()
  const targetedPosts: Array<{ event: string; payload: any; panel?: string }> = []
  const commands = new Map<string, (args?: any) => any>()
  const hostEvents = new Map<string, Array<(p: any) => any>>()
  const fakeOrca: any = {
    api: { major: 1, minor: 10 },
    grantedCapabilities: ['workspace:read', 'workspace:write', 'agent:read', 'settings:own', 'storage:own'],
    log: () => {},
    host: {
      has: (m: string) => ['workspace.readContext', 'workspace.list', 'editor.open', 'statusBar.update'].includes(m),
      call: async (m: string, params?: any) => {
        if (m === 'workspace.readContext') return mainCtx
        if (m === 'workspace.list') return { workspaces, truncated: false }
        if (m === 'editor.open') return { opened: true }
        if (m === 'statusBar.update') return { ok: true }
        return null
      },
    },
    settings: {
      get: async (k: string) => {
        if (k === 'evolveBin') return `"${process.execPath}" "${mockCliPath}"`
        if (k === 'autoFollowWorkspace') return true
        return ''
      },
      set: async () => {},
      onDidChange: () => ({ dispose() {} }),
    },
    storage: {
      get: async () => null,
      set: async () => {},
      delete: async () => {},
      keys: async () => [],
      onDidChange: () => ({ dispose() {} }),
    },
    secrets: { get: async () => null, set: async () => {}, delete: async () => {} },
    commands: {
      register: (id: string, fn: any) => {
        commands.set(id, fn)
        return { dispose() {} }
      },
    },
    events: {
      on: (ev: string, fn: any) => {
        const list = hostEvents.get(ev) ?? []
        list.push(fn)
        hostEvents.set(ev, list)
        return { dispose() {} }
      },
    },
    panels: {
      handle: (name: string, fn: any) => {
        rawHandlers.set(name, fn)
        return { dispose() {} }
      },
      post: (event: string, payload: any, options?: { panel?: string }) => {
        targetedPosts.push({ event, payload, panel: options?.panel })
      },
    },
  }
  void host
  void mountWorker

  try {
    main.default(fakeOrca)
    const callAs = (panelId: string, name: string, input?: any) =>
      rawHandlers.get(name)!(input, {
        panel: { id: panelId, surface: 'panel', contributionId: 'evolve' },
        signal: new AbortController().signal,
      })

    // 1. panel-main opens while main window is focused -> stays on mode='main' (repoA)
    const bootMain = await callAs('panel-main', 'panel.bootstrap', { tab: 'triage', visible: true, focused: true })
    assert.equal(bootMain.status.state, 'connected')
    assert.equal(bootMain.status.workspace.path, repoA)
    assert.equal(bootMain.status.binding?.mode, 'main')
    assert.equal(bootMain.status.windowCount, 2)

    // 2. User focuses split-2 and opens panel-split -> auto-claims split-2 (repoB) even with webview focused=false
    liveWindows = [
      { ...liveWindows[0]!, focused: false },
      { ...liveWindows[1]!, focused: true },
    ]
    const bootSplit = await callAs('panel-split', 'panel.bootstrap', { tab: 'triage', visible: true, focused: false })
    assert.equal(bootSplit.status.state, 'connected')
    assert.equal(bootSplit.status.workspace.path, repoB)
    assert.equal(bootSplit.status.binding?.mode, 'window')
    assert.equal(bootSplit.status.binding?.windowKey, 'split-2')

    // 3. Both panels query /api/v1/overview concurrently -> 2 distinct local backends, zero cross-talk
    const [ovMain, ovSplit] = await Promise.all([
      callAs('panel-main', 'panel.request', { method: 'GET', path: '/api/v1/overview' }),
      callAs('panel-split', 'panel.request', { method: 'GET', path: '/api/v1/overview' }),
    ])
    assert.equal((ovMain.data as { root: string }).root, repoA)
    assert.equal((ovSplit.data as { root: string }).root, repoB)
    const spawnedRoots = readFileSync(spawnLog, 'utf8').trim().split('\n')
    assert.equal(spawnedRoots.length, 2, 'split-window panel must run its own local backend process')

    // 4. Main window switches to repoC -> ONLY panel-main receives workspace.switched, panel-split remains on repoB
    targetedPosts.length = 0
    mainCtx = { workspaceId: workspaces[2]!.id, branch: 'feat/c', displayName: 'repo-c', terminals: [] }
    liveWindows = [
      { ...liveWindows[0]!, workspaceKey: workspaces[2]!.id },
      liveWindows[1]!,
    ]
    for (const fn of hostEvents.get('workspace.changed') ?? []) {
      await fn({ context: mainCtx })
    }
    const switchedEvents = targetedPosts.filter((p) => p.event === 'workspace.switched')
    assert.equal(switchedEvents.length, 1)
    assert.equal(switchedEvents[0]?.panel, 'panel-main')
    assert.equal(switchedEvents[0]?.payload?.path, repoC)

    const ovSplitAfterMainSwitch = await callAs('panel-split', 'panel.request', { method: 'GET', path: '/api/v1/overview' })
    assert.equal((ovSplitAfterMainSwitch.data as { root: string }).root, repoB)

    // 5. Q5: quickSearch targets focused split-2 panel; preview heartbeat/cleanup works for repoB even while main is on repoC
    targetedPosts.length = 0
    await commands.get('evolve.quickSearch')!()
    const cmdEvents = targetedPosts.filter((p) => p.event === 'panel.command')
    assert.equal(cmdEvents.length, 1)
    assert.equal(cmdEvents[0]?.panel, 'panel-split')

    const preview = await callAs('panel-split', 'panel.openMarkdownPreview', {
      id: 'split-doc',
      title: 'Split Doc',
      text: '# Hello from split window',
    })
    assert.equal(preview.opened, true)
    // Heartbeat without explicit workspacePath still finds repoB lease rather than failing on main's repoC
    const hb = await callAs('panel-editor-1', 'panel.previewHeartbeat', { path: preview.path })
    assert.equal(hb.ok, true)
    const cleaned = await callAs('panel-editor-1', 'panel.cleanupPreview', { path: preview.path })
    assert.equal(cleaned.removed, true)

    // 6. Concurrent bootstrap from both panels (regression test for idle-pool steal race)
    // Also verify split-window panel gets warm HTTP cache bootstrap even when main is on a different workspace (repoC != repoB)
    const [concMain, concSplit] = await Promise.all([
      callAs('panel-main', 'panel.bootstrap', { tab: 'triage', visible: true, focused: false }),
      callAs('panel-split', 'panel.bootstrap', { tab: 'triage', visible: true, focused: true }),
    ])
    assert.equal(concMain.status.state, 'connected')
    assert.equal(concMain.status.workspace.path, repoC)
    assert.equal(concSplit.status.state, 'connected')
    assert.equal(concSplit.status.workspace.path, repoB)
    assert.equal(
      (concSplit.snapshot?.overview as { root?: string } | undefined)?.root,
      repoB,
      'split-window bootstrap must reuse warm httpGetCache for its own workspace even when main is elsewhere',
    )
    assert.equal(concSplit.fresh?.overview, true)

    // 6b. Same-workspace reuse across two windows: switching panel-split to main->window on the SAME workspace (repoC)
    // must NOT spawn a duplicate backend and must NOT emit workspace.switched reload events.
    liveWindows = [
      { ...liveWindows[0]!, workspaceKey: workspaces[2]!.id, focused: false },
      { ...liveWindows[1]!, workspaceKey: workspaces[2]!.id, focused: true },
    ]
    const spawnsBeforeSameWs = readFileSync(spawnLog, 'utf8').trim().split('\n').length
    await callAs('panel-split', 'panel.setWindowBinding', { mode: 'main' })
    targetedPosts.length = 0
    const sameWsRebind = await callAs('panel-split', 'panel.setWindowBinding', {
      mode: 'window',
      windowKey: 'split-2',
    })
    assert.equal(sameWsRebind.state, 'connected')
    assert.equal(sameWsRebind.workspace.path, repoC)
    assert.equal(sameWsRebind.binding?.mode, 'window')
    assert.equal(
      targetedPosts.filter((p) => p.event === 'workspace.switched').length,
      0,
      'binding change onto the same workspace must not emit workspace.switched reload',
    )
    assert.equal(
      readFileSync(spawnLog, 'utf8').trim().split('\n').length,
      spawnsBeforeSameWs,
      'two windows on the same workspace must reuse the existing local backend process',
    )
    // Verify batch KB items RPC resolves multiple IDs in a single panel request
    const batchRes = await callAs('panel-split', 'panel.kbItemsBatch', {
      ids: ['kb-1', 'kb-2', 'kb-1'],
    })
    assert.equal(batchRes.items['kb-1']?.ok, true)
    assert.equal(batchRes.items['kb-2']?.ok, true)
    assert.equal(Object.keys(batchRes.items).length, 2)
    // Restore split-2 back to repoB for Q8 tests below
    liveWindows = [
      { ...liveWindows[0]!, workspaceKey: workspaces[2]!.id, focused: false },
      { ...liveWindows[1]!, workspaceKey: workspaces[1]!.id, focused: true },
    ]
    await callAs('panel-split', 'panel.setWindowBinding', { mode: 'window', windowKey: 'split-2' })

    // 7. Q8: panel.readRichAsset allows repoB on window-bound panel-split, refuses spoofed repoC, and refuses pinned mode
    const assetAllowed = await callAs('panel-split', 'panel.readRichAsset', {
      scope: { workspaceId: workspaces[1]!.id, path: repoB },
      source: { kind: 'file', path: 'shot-b.png' },
    })
    assert.equal(assetAllowed.ok, true)

    const assetSpoofed = await callAs('panel-split', 'panel.readRichAsset', {
      scope: { workspaceId: workspaces[2]!.id, path: repoC },
      source: { kind: 'file', path: 'shot-c.png' },
    })
    assert.equal(assetSpoofed.ok, false)
    assert.equal(assetSpoofed.reason, 'unavailable')

    // Switch panel-split to manual pin (mode='workspace') -> readRichAsset conservatively refuses
    const pinnedStatus = await callAs('panel-split', 'panel.setWindowBinding', {
      mode: 'workspace',
      workspaceId: workspaces[1]!.id,
    })
    assert.equal(pinnedStatus.binding?.mode, 'workspace')
    const assetPinnedRefused = await callAs('panel-split', 'panel.readRichAsset', {
      scope: { workspaceId: workspaces[1]!.id, path: repoB },
      source: { kind: 'file', path: 'shot-b.png' },
    })
    assert.equal(assetPinnedRefused.ok, false)
    assert.equal(assetPinnedRefused.reason, 'unavailable')
  } finally {
    main.setOrcaWindowListProviderForTest(null)
    await main.deactivate()
    rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

test('Q3: panel.html gates direct host workspace.changed broadcasts when bound to a split window', async () => {
  const html = readFileSync(resolve(process.cwd(), 'panel.html'), 'utf8')
  const scriptMatch = /<script>([\s\S]*)<\/script>/.exec(html)
  assert.ok(scriptMatch, 'panel.html must contain inline script')

  const elements = new Map<string, any>()
  const makeEl = (id: string) => {
    const el: any = {
      id,
      textContent: '',
      innerHTML: '',
      value: '',
      hidden: false,
      disabled: false,
      className: '',
      dataset: {},
      style: {},
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      setAttribute() {},
      removeAttribute() {},
      addEventListener() {},
      removeEventListener() {},
      querySelector: () => null,
      querySelectorAll: () => [],
      contains: () => false,
      focus() {},
    }
    elements.set(id, el)
    return el
  }
  const getEl = (id: string) => elements.get(id) ?? makeEl(id)

  const hostEvents = new Map<string, Array<(p: any) => void>>()
  const pluginEvents = new Map<string, Array<(p: any) => void>>()

  const unrefTimeout = (cb: (...args: any[]) => void, ms?: number, ...args: any[]) => {
    const t = setTimeout(cb, ms, ...args)
    if (typeof t.unref === 'function') t.unref()
    return t
  }
  const sandbox: any = {
    console,
    setTimeout: unrefTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    requestAnimationFrame: (cb: any) => cb(),
    cancelAnimationFrame: () => {},
    atob,
    btoa,
    Buffer,
    URL,
    Blob,
    TextDecoder,
    TextEncoder,
    document: {
      visibilityState: 'visible',
      hasFocus: () => true,
      getElementById: getEl,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
      removeEventListener() {},
      createElement: () => makeEl('dyn'),
      documentElement: { classList: { contains: () => true } },
    },
    window: null as any,
    navigator: { clipboard: { writeText: async () => {} } },
  }
  sandbox.window = sandbox
  sandbox.addEventListener = () => {}
  sandbox.removeEventListener = () => {}
  sandbox.orca = {
    locale: 'zh-CN',
    on: (ev: string, fn: any) => {
      const list = hostEvents.get(ev) ?? []
      list.push(fn)
      hostEvents.set(ev, list)
      return { dispose() {} }
    },
    settings: {
      get: async (k: string) => (k === 'autoFollowWorkspace' ? true : 'auto'),
      onDidChange: () => ({ dispose() {} }),
    },
    storage: {
      get: async () => null,
      set: async () => {},
    },
    plugin: {
      on: (ev: string, fn: any) => {
        const list = pluginEvents.get(ev) ?? []
        list.push(fn)
        pluginEvents.set(ev, list)
        return { dispose() {} }
      },
      request: async (name: string) => {
        if (name === 'panel.bootstrap') {
          return {
            status: {
              state: 'connected',
              version: '0.14.1',
              apiVersion: 2,
              capabilities: ['triage'],
              workspace: {
                workspaceId: 'ws-split-b',
                name: 'repo-b',
                project: 'repo-b',
                branch: 'feat/b',
                path: '/repo-b',
                hostId: 'local',
                remoteReason: null,
              },
              binding: { mode: 'window', windowKey: 'split-2', windowTitle: 'OMP Chat', autoBound: true },
              windowCount: 2,
              error: null,
            },
            snapshot: { overview: { root: '/repo-b', counts: {} }, triage: { pendingChanges: [] } },
            fresh: { overview: true, triage: true },
          }
        }
        return { status: 200, data: {} }
      },
    },
  }

  vm.runInNewContext(scriptMatch[1]!, sandbox)
  await new Promise((r) => setTimeout(r, 30))

  assert.equal(getEl('ws-name').textContent, 'repo-b')
  assert.equal(getEl('ws-bind-badge').hidden, false)

  // Host broadcasts main window switching to repo-a -> MUST be ignored by window-bound panel
  for (const fn of hostEvents.get('workspace.changed') ?? []) {
    fn({ context: { workspaceId: 'ws-main-a', displayName: 'repo-a', branch: 'main', terminals: [] } })
  }
  assert.equal(getEl('ws-name').textContent, 'repo-b', 'split-window panel must ignore main host workspace.changed')
})
