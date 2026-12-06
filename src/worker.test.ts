import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assert, hostError, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)))

test('parseCommandSpec splits binary and quoted script arguments cleanly', () => {
  assert.deepEqual(main.parseCommandSpec('node "C:/Program Files/evolve/dist/workflow-cli.js"'), {
    command: 'node',
    prefixArgs: ['C:/Program Files/evolve/dist/workflow-cli.js'],
  })
})

test('detects remote SSH and WSL workspaces cleanly without starting local backend', async () => {
  const host = mockHost({
    results: {
      'workspace.readContext': {
        workspaceId: 'ws-ssh',
        branch: 'main',
        displayName: 'remote-repo',
        terminals: [],
      },
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-ssh',
            kind: 'worktree',
            name: 'remote-repo',
            path: '/srv/remote-repo',
            branch: 'main',
            hostId: 'ssh:prod-box',
          },
        ],
        truncated: false,
      },
    },
  })

  const worker = await mountWorker(main, { host })
  const status = await worker.request('panel.status')
  assert.equal(status.state, 'disconnected')
  assert.match(status.error ?? '', /remote host/i)
  assert.equal(status.workspace.hostId, 'ssh:prod-box')
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('rejects invalid panel proxy paths outside /api/v1/', async () => {
  const host = mockHost({
    results: {
      'workspace.readContext': null,
    },
  })
  const worker = await mountWorker(main, { host })
  await assert.rejects(
    () => worker.request('panel.request', { method: 'GET', path: '/etc/passwd' }),
    /invalid_params|Unsupported panel API path/i,
  )
  await worker.deactivate()
})

test('forwards editor.open through panel.openFile', async () => {
  const host = mockHost({
    results: {
      'workspace.readContext': {
        workspaceId: 'ws-1',
        branch: 'main',
        displayName: 'demo',
        terminals: [],
      },
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-1',
            kind: 'worktree',
            name: 'demo',
            path: '/tmp/demo',
            branch: 'main',
            hostId: 'local',
          },
        ],
        truncated: false,
      },
      'editor.open': { opened: true },
    },
  })

  const worker = await mountWorker(main, { host })
  const res = await worker.request('panel.openFile', { workspaceId: 'ws-1', path: 'src/index.ts' })
  assert.deepEqual(res, { opened: true })
  assert.equal(host.callsOf('editor.open').length, 1)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('buildCliActionArgs builds allowlisted harvest args and rejects unsafe session ids', () => {
  assert.deepEqual(main.buildCliActionArgs({ action: 'harvest-pending' }, '/repo'), [
    'kb',
    'harvest',
    'pending',
    '--root',
    '/repo',
  ])
  assert.deepEqual(main.buildCliActionArgs({ action: 'harvest-session', sessionId: 'ew-batch-a' }, '/repo'), [
    'kb',
    'harvest',
    'session',
    'ew-batch-a',
    '--root',
    '/repo',
  ])
  assert.throws(
    () => main.buildCliActionArgs({ action: 'harvest-session', sessionId: '--evil-flag' }, '/repo'),
    /Invalid sessionId/,
  )
  assert.throws(
    () => main.buildCliActionArgs({ action: 'harvest-session', sessionId: 'a; rm -rf /' }, '/repo'),
    /Invalid sessionId/,
  )
})

test('panel.html stays self-contained inline and honors Orca isolated-frame and API contracts', () => {
  const html = readFileSync(resolve(repoRoot, 'panel.html'), 'utf8')
  assert.ok(Buffer.byteLength(html, 'utf8') < 10 * 1024 * 1024, 'panel.html must stay under Orca 10 MiB limit')
  assert.doesNotMatch(html, /<script\b[^>]*\bsrc\s*=/i, 'panel.html must not load external scripts')
  assert.doesNotMatch(
    html,
    /<link\b[^>]*rel\s*=\s*["']stylesheet["']/i,
    'panel.html must not load external stylesheets',
  )
  assert.match(html, /--orca-background/, 'panel.html must style with Orca theme tokens')
  assert.doesNotMatch(html, /\bfetch\s*\(/, 'isolated frame must not call fetch() directly; use panel.request')
  assert.doesNotMatch(
    html,
    /\bnew\s+EventSource\s*\(/,
    'isolated frame must not open EventSource directly; use worker SSE events',
  )
  const triageStart = html.indexOf("if (state.tab === 'triage')")
  const kbStart = html.indexOf("if (state.tab === 'kb')")
  assert.ok(triageStart !== -1 && kbStart > triageStart, 'panel.html must have triage and kb render blocks')
  const triageBlock = html.slice(triageStart, kbStart)
  assert.match(triageBlock, /panel\.runAction/, 'workflow unharvested/closeout harvest must invoke panel.runAction')
  assert.doesNotMatch(
    triageBlock,
    /\/api\/v1\/sessions\/host\/harvest/,
    'workflow sessions in triage must harvest via allowlisted panel.runAction, never host/harvest',
  )
  assert.doesNotMatch(
    html,
    /plugin\.request\([^)]*(?:query|body)\s*:\s*undefined/,
    'never pass keys with undefined values into Orca strict plugin.request validator',
  )
  assert.match(html, /\bd\.conflicts\b/, 'triage view must read /api/v1/triage conflicts field')
  assert.match(html, /\bd\.unharvested\b/, 'triage view must render unharvested sessions')
  assert.match(html, /\bd\.closeoutJobs\b/, 'triage view must render closeoutJobs queue')
})

test('worker.ts avoids shell: true to prevent Windows DEP0190 deprecation warnings', () => {
  const src = readFileSync(resolve(repoRoot, 'src/worker.ts'), 'utf8')
  assert.doesNotMatch(src, /shell\s*:\s*true/, 'spawn must use explicit cmd.exe /d /s /c instead of shell: true')
})

test('formatTriageStatusBar computes pending badge tone and tooltip cleanly', () => {
  assert.deepEqual(main.formatTriageStatusBar(null, false, 'evolve-orca'), {
    id: 'triage-badge',
    text: 'Evolve',
    icon: 'layers',
    tone: 'neutral',
    tooltip: 'Evolve Studio 未连接 (evolve-orca)',
    visible: true,
  })
  assert.deepEqual(
    main.formatTriageStatusBar(
      { pendingChanges: 2, openConflicts: 1, openReminders: 0, pendingCloseouts: 0, unharvestedSessions: 1 },
      true,
      'evolve-orca',
    ),
    {
      id: 'triage-badge',
      text: 'Evolve 4',
      icon: 'bell',
      tone: 'warning',
      tooltip: 'Evolve Studio (evolve-orca)：4 项待审',
      visible: true,
    },
  )
  assert.equal(main.formatTriageStatusBar({ pendingChanges: 0 }, true, 'evolve-orca').tone, 'success')
})

test('commands register quickSearch and refreshStatus and update statusBar gracefully', async () => {
  const host = mockHost({
    results: {
      'workspace.readContext': null,
      'statusBar.update': { ok: true },
    },
  })
  const worker = await mountWorker(main, { host })

  const searchMsg = await worker.command('evolve.quickSearch')
  assert.match(String(searchMsg), /quick search/i)
  assert.ok(
    worker.posts.some(
      (p) => p.event === 'panel.command' && (p.payload as { command?: string })?.command === 'quick-search',
    ),
  )

  const refreshMsg = await worker.command('evolve.refreshStatus')
  assert.match(String(refreshMsg), /Evolve Studio/)
  assert.ok(
    worker.posts.some(
      (p) => p.event === 'panel.command' && (p.payload as { command?: string })?.command === 'focus-triage',
    ),
  )
  assert.ok(host.callsOf('statusBar.update').length >= 1)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('statusBar.update degrades gracefully when unsupported on non-desktop host', async () => {
  const host = mockHost({
    results: {
      'workspace.readContext': null,
      'statusBar.update': () => {
        throw hostError('not_supported', 'Desktop app only')
      },
    },
  })
  const worker = await mountWorker(main, { host })
  const msg = await worker.command('evolve.refreshStatus')
  assert.match(String(msg), /Evolve Studio/)
  assert.equal(host.callsOf('statusBar.update').length, 1)
  await worker.deactivate()
})

test('panel.openFile degrades gracefully with reason on mobile/browser clients', async () => {
  const host = mockHost({
    results: {
      'workspace.readContext': {
        workspaceId: 'ws-1',
        branch: 'main',
        displayName: 'demo',
        terminals: [],
      },
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-1',
            kind: 'worktree',
            name: 'demo',
            path: '/tmp/demo',
            branch: 'main',
            hostId: 'local',
          },
        ],
        truncated: false,
      },
      'editor.open': () => {
        throw hostError('not_supported', 'Desktop app only')
      },
    },
  })
  const worker = await mountWorker(main, { host })
  const res = await worker.request('panel.openFile', { workspaceId: 'ws-1', path: 'src/worker.ts' })
  assert.equal(res.opened, false)
  assert.match(res.reason ?? '', /不支持/)
  await worker.deactivate()
})

test('orca-plugin.json and panel.html satisfy G1-G5 workbench contracts', () => {
  const manifest = JSON.parse(readFileSync(resolve(repoRoot, 'orca-plugin.json'), 'utf8')) as {
    engines?: { orca?: string }
    contributes?: {
      statusBarItems?: Array<{ id?: string; command?: string }>
      commands?: Array<{ id?: string }>
      mcpServers?: Array<{ name?: string; command?: string; args?: string[] }>
    }
  }
  assert.equal(manifest.engines?.orca, '>=1.4.276')
  assert.ok(manifest.contributes?.statusBarItems?.some((i) => i.id === 'triage-badge' && i.command === 'evolve.refreshStatus'))
  assert.ok(manifest.contributes?.commands?.some((c) => c.id === 'evolve.refreshStatus'))
  assert.ok(manifest.contributes?.commands?.some((c) => c.id === 'evolve.quickSearch'))
  assert.ok(
    manifest.contributes?.mcpServers?.some((m) => m.name === 'evolve' && m.command === 'evolve' && m.args?.includes('mcp')),
  )

  const html = readFileSync(resolve(repoRoot, 'panel.html'), 'utf8')
  for (const needle of [
    '/api/v1/wiki/apply',
    '/api/v1/candidates/publish',
    '/api/v1/candidates/route',
    '/api/v1/conflicts/resolve',
    '/api/v1/kb/item',
    '/api/v1/kb/feedback',
    '/api/v1/kb/episodic',
    '/api/v1/kb/episodic/update',
    '/api/v1/kb/episodic/delete',
    '/api/v1/wiki/propose',
    'openCommandBar',
    '/api/v1/code/overview',
    '/api/v1/code/symbol',
    '/api/v1/code/neighbors',
    'renderCallGraphSvg',
    'renderKindDistributionSvg',
    'renderFileDepGraphSvg',
    '/api/v1/exporters',
    '/api/v1/export',
    'data-lint-target',
    '/api/v1/sessions/workflow',
    '/api/v1/sessions/artifact',
    '/api/v1/sessions/workflow/decide',
    '/api/v1/sessions/workflow/transition',
    '/api/v1/sessions/workflow/complete',
    '/api/v1/sessions/host/sync',
    '/api/v1/sessions/host/search',
    '/api/v1/sessions/host/show',
    '/api/v1/sessions/host/harvest',
    '/api/v1/hooks/configure',
    "plugin.on('panel.command'",
    'viewport-fit=cover',
    'safe-area-inset-bottom',
    '@media (pointer: coarse)',
    'touch-action: manipulation',
    'openFileInOrca',
  ]) {
    assert.ok(html.includes(needle), `panel.html missing expected G1-G5 hook/route: ${needle}`)
  }
})
