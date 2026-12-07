import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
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
  const triageStart = html.indexOf('function renderTriageTab(')
  const kbStart = html.indexOf('function renderKbTab(')
  assert.ok(triageStart !== -1 && kbStart > triageStart, 'panel.html must have triage and kb render blocks')
  const triageBlock = html.slice(triageStart, kbStart)
  assert.match(triageBlock, /panel\.(?:runAction|startAction)/, 'workflow unharvested/closeout harvest must invoke panel.runAction or panel.startAction')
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
      tooltip: 'Evolve Studio (evolve-orca)：4 项待处理',
      visible: true,
    },
  )
  assert.deepEqual(
    main.formatTriageStatusBar(
      { pendingChanges: 2, openConflicts: 1, openReminders: 0, pendingCloseouts: 0, unharvestedSessions: 1 },
      true,
      'evolve-orca',
      'en',
    ),
    {
      id: 'triage-badge',
      text: 'Evolve 4',
      icon: 'bell',
      tone: 'warning',
      tooltip: 'Evolve Studio (evolve-orca): 4 pending items',
      visible: true,
    },
  )
  assert.equal(main.formatTriageStatusBar({ pendingChanges: 0 }, true, 'evolve-orca', 'en').tooltip, 'Evolve Studio (evolve-orca): all clear')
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
  assert.match(res.reason ?? '', /不支持|does not support/i)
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

test('panel.html fixes all 5 upstream contract bugs and adds upstream parity without duplicating Orca host features', () => {
  const html = readFileSync(resolve(repoRoot, 'panel.html'), 'utf8')

  // Bug 1: Conflicts must read conflict_id (not c.id alone)
  assert.match(html, /c\.conflict_id/, 'conflict card must read ConflictRecord.conflict_id')

  // Bug 2: Candidate route enum must match backend CandidateRouteState
  for (const validRoute of ['skill-addition', 'skill-design', 'deterministic-check', 'rolled_back']) {
    assert.ok(html.includes(`value="${validRoute}"`), `candidate route form missing backend enum: ${validRoute}`)
  }
  assert.doesNotMatch(html, /<option value="ignore">/, 'invalid candidate route "ignore" must be removed')
  assert.doesNotMatch(html, /<option value="deferred">/, 'invalid candidate route status "deferred" must be removed')

  // Bug 3: Workflow artifacts must handle object dictionary (not Array.isArray only), pending decision_ref, and revisions
  assert.match(html, /Object\.keys\(s\.artifacts\)/, 'workflow detail must parse s.artifacts object map')
  assert.match(html, /st\.decision_ref/, 'workflow detail must detect pending step decision_ref')
  assert.match(html, /orchestration_revision/, 'workflow mutations must forward orchestration_revision')
  assert.match(html, /runRevision/, 'workflow transition must forward runRevision')

  // Bug 4: Doctor hooks configure must preserve other enabled hosts and support disabling via "off"
  assert.match(html, /nextList\.length \? nextList\.join\(','\) : 'off'/, 'hooks configure must toggle without wiping sibling hosts')

  // Bug 5: Triage closeout and hook jobs must surface last_error diagnostics
  assert.match(html, /cl\.last_error/, 'closeout queue must render last_error')
  assert.match(html, /j\.last_error/, 'hook jobs must render last_error')

  // Upstream parity features
  for (const needle of [
    '/api/v1/wiki/changes',
    'data-triage-filter',
    'data-kb-mode="context"',
    'data-wiki-quick="promote"',
    'data-wiki-quick="retire"',
    'btn-staged-apply',
    'data-kb-feedback="conflict"',
    'btn-sync-lint',
    'syncLint: true',
    '/api/v1/sessions/managed',
    '/api/v1/sessions/managed/interrupt',
    '/api/v1/sessions/managed/close',
    '/api/v1/sessions/host',
    'allProjects: true',
    'includeTools: true',
  ]) {
    assert.ok(html.includes(needle), `panel.html missing upstream parity feature: ${needle}`)
  }

  // Orca-native non-duplication boundaries: no redundant workspace switcher or agent/worktree launcher
  assert.doesNotMatch(html, /id="ws-picker-bar"/, 'workspace switching belongs to Orca host')
  assert.doesNotMatch(html, /id="ag-create-form"/, 'agent/worktree launching belongs to Orca host')
})

test('buildCliActionArgs validates kb-config and skill governance actions safely without leaking apiKey to CLI args', () => {
  const cfgArgs = main.buildCliActionArgs(
    {
      action: 'kb-config',
      scope: 'project',
      baseUrl: 'https://api.example.com/v1',
      model: 'gpt-4o-mini',
      apiKey: 'sk-super-secret-do-not-pass-to-argv',
      reasoningEffort: 'medium',
      temperature: 0.2,
      maxTokens: 2048,
      topP: 0.9,
      timeoutMs: 60000,
    },
    '/repo',
  )
  assert.deepEqual(cfgArgs, [
    'kb',
    'config',
    '--scope',
    'project',
    '--root',
    '/repo',
    '--yes',
    '--base-url',
    'https://api.example.com/v1',
    '--model',
    'gpt-4o-mini',
    '--reasoning-effort',
    'medium',
    '--temperature',
    '0.2',
    '--max-tokens',
    '2048',
    '--top-p',
    '0.9',
    '--timeout-ms',
    '60000',
  ])
  assert.ok(!cfgArgs.some((a) => a.includes('sk-super-secret')), 'apiKey must never appear in spawned CLI argv')

  assert.throws(
    () => main.buildCliActionArgs({ action: 'kb-config', baseUrl: 'file:///etc/passwd' }, '/repo'),
    /Invalid baseUrl/,
  )
  assert.throws(
    () => main.buildCliActionArgs({ action: 'kb-config', reasoningEffort: 'turbo' }, '/repo'),
    /Invalid reasoningEffort/,
  )
  assert.deepEqual(main.buildCliActionArgs({ action: 'kb-doctor-llm' }, '/repo'), [
    'kb',
    'doctor',
    '--llm',
    '--root',
    '/repo',
    '--format',
    'json',
  ])
  assert.deepEqual(main.buildCliActionArgs({ action: 'skill-validate' }, '/repo'), [
    'skill',
    'validate',
    '--all',
    '--working-tree',
    '--root',
    '/repo',
    '--format',
    'json',
  ])
  assert.deepEqual(
    main.buildCliActionArgs({ action: 'skill-learnings', entry: '.evolve/skills/ew-orchestrate/SKILL.md' }, '/repo'),
    ['skill', 'learnings', '.evolve/skills/ew-orchestrate/SKILL.md', '--root', '/repo', '--format', 'json'],
  )
  assert.throws(
    () => main.buildCliActionArgs({ action: 'skill-learnings', entry: '../outside/SKILL.md' }, '/repo'),
    /Invalid skill entry path/,
  )
  assert.throws(
    () => main.buildCliActionArgs({ action: 'skill-learnings', entry: '.evolve/config.json' }, '/repo'),
    /Invalid skill entry path/,
  )
})

test('slimSkillValidateOutput shrinks verbose skill validation payloads and computeActionFingerprint detects cacheable actions', () => {
  const verbose = JSON.stringify({
    total: 3,
    passed: 2,
    failed: 1,
    results: [
      { command: 'ew-analyze', ok: true, result: { working_tree_dirty: false, huge: 'x'.repeat(10_000) } },
      { command: 'ew-plan', ok: true, result: { working_tree_dirty: true, huge: 'y'.repeat(10_000) } },
      { command: 'ew-broken', ok: false, error: 'missing required link' },
    ],
  })
  const slimmed = JSON.parse(main.slimSkillValidateOutput(verbose)) as {
    total: number
    passed: number
    failed: number
    dirtyCommands: string[]
    failedResults: Array<{ command: string; error: string }>
  }
  assert.deepEqual(slimmed, {
    total: 3,
    passed: 2,
    failed: 1,
    dirtyCommands: ['ew-plan'],
    failedResults: [{ command: 'ew-broken', error: 'missing required link' }],
  })
  assert.ok(main.slimSkillValidateOutput(verbose).length < 500, 'slimmed validate payload should stay compact')

  const fp1 = main.computeActionFingerprint(repoRoot, { action: 'skill-status' })
  const fp2 = main.computeActionFingerprint(repoRoot, { action: 'skill-status' })
  assert.ok(typeof fp1 === 'string' && fp1.length > 0 && fp1 === fp2, 'cacheable actions must produce stable fingerprints')
  assert.equal(main.computeActionFingerprint(repoRoot, { action: 'harvest-pending' }), null)
})

test('panel.html includes the 4 high-value upstream features and smart tab/CLI caching', () => {
  const html = readFileSync(resolve(repoRoot, 'panel.html'), 'utf8')
  for (const needle of [
    'id="doctor-model-form"',
    'id="btn-llm-probe"',
    'data-doctor-section="skills"',
    'id="btn-skill-validate"',
    'id="btn-skill-link-apply"',
    'data-skill-learnings',
    'renderKnowledgeLineageSvg',
    'data-tel-graph-filter',
    'wf-timeline',
    'data-wf-step',
    'run.knowledge_reads',
    'markAllTabsDirty',
    'skillLearningsCache',
  ]) {
    assert.ok(html.includes(needle), `panel.html missing high-value feature or caching hook: ${needle}`)
  }
})

test('i18n supports auto/zh-CN/en locale resolution, manifest setting, and panel bilingual dictionary', () => {
  assert.equal(main.resolveUiLocale('zh-CN', 'en-US'), 'zh-CN')
  assert.equal(main.resolveUiLocale('en', 'zh-CN'), 'en')
  assert.equal(main.resolveUiLocale('auto', 'zh-Hans-CN'), 'zh-CN')
  assert.equal(main.resolveUiLocale('auto', 'en-US'), 'en')
  assert.equal(main.resolveUiLocale(undefined, 'en-GB'), 'en')

  const manifest = JSON.parse(readFileSync(resolve(repoRoot, 'orca-plugin.json'), 'utf8')) as {
    contributes?: {
      settings?: Array<{ key?: string; enum?: string[]; default?: string }>
    }
  }
  const langSetting = manifest.contributes?.settings?.find((s) => s.key === 'language')
  assert.ok(langSetting, 'orca-plugin.json must declare language setting')
  assert.deepEqual(langSetting?.enum, ['auto', 'zh-CN', 'en'])
  assert.equal(langSetting?.default, 'auto')

  const html = readFileSync(resolve(repoRoot, 'panel.html'), 'utf8')
  for (const needle of [
    'const ENUM_MAP =',
    'function resolveUiLang(',
    'function applyStaticI18n(',
    'function setUiLanguage(',
    'id="ui-lang-select"',
    "outdated: ['待更新', 'Outdated']",
    "retired: ['已移除', 'Retired']",
    "locally_modified: ['本地修改', 'Modified']",
    "up_to_date: ['最新', 'Up to date']",
  ]) {
    assert.ok(html.includes(needle), `panel.html missing bilingual i18n hook: ${needle}`)
  }
})

test('panel.html stays strictly in sync with modular src/panel/ sources via build-panel.mjs --check', () => {
  const buildScript = resolve(repoRoot, 'scripts/build-panel.mjs')
  if (!existsSync(buildScript)) return
  const out = execFileSync(process.execPath, [buildScript, '--check'], { cwd: repoRoot, encoding: 'utf8' })
  assert.match(out, /panel\.html is up to date/)
})

test('activity drawer detects live/stale external worker locks and registers panel task handlers', async () => {
  const tmpRoot = mkdtempSync(resolve(tmpdir(), 'evolve-orca-locks-'))
  try {
    mkdirSync(resolve(tmpRoot, '.evolve'), { recursive: true })
    writeFileSync(resolve(tmpRoot, '.evolve/closeout-worker.lock'), JSON.stringify({ pid: process.pid, token: 't1' }), 'utf8')
    writeFileSync(resolve(tmpRoot, '.evolve/memory-hook-worker.lock'), JSON.stringify({ pid: 99999999, token: 't2' }), 'utf8')
    writeFileSync(
      resolve(tmpRoot, '.evolve/config.json'),
      JSON.stringify({ model: 'test-model', baseUrl: 'http://127.0.0.1:9999/v1', reasoningEffort: 'none', apiKey: 'sk-secret-must-not-leak' }),
      'utf8',
    )

    const locks = main.inspectExternalWorkerLocks(tmpRoot)
    assert.equal(locks.length, 2)
    const closeoutLock = locks.find((l) => l.id === 'closeout-worker')
    const hookLock = locks.find((l) => l.id === 'memory-hook-worker')
    assert.equal(closeoutLock?.pid, process.pid)
    assert.equal(closeoutLock?.alive, true)
    assert.equal(hookLock?.pid, 99999999)
    assert.equal(hookLock?.alive, false)

    const modelSummary = main.readActiveModelSummary(tmpRoot)
    assert.equal(modelSummary?.model, 'test-model')
    assert.equal(modelSummary?.reasoningEffort, 'none')
    assert.equal('apiKey' in (modelSummary ?? {}), false, 'readActiveModelSummary must never include apiKey')
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true })
  }

  main.resetTrackedTasksForTest()
  const host = mockHost({
    results: {
      'workspace.readContext': null,
    },
  })
  const worker = await mountWorker(main, { host })
  const snap = await worker.request('panel.tasks', {})
  assert.deepEqual(snap.tasks, [])
  assert.deepEqual(snap.externalLocks, [])
  const cancelRes = await worker.request('panel.cancelTask', { taskId: 'missing-id' })
  assert.equal(cancelRes.cancelled, false)
  const clearRes = await worker.request('panel.clearTasks', {})
  assert.equal(clearRes.ok, true)
  await assert.rejects(
    () => worker.request('panel.startAction', { action: 'harvest-pending' }),
    /No active local Orca workspace/i,
  )
  await worker.deactivate()

  const html = readFileSync(resolve(repoRoot, 'panel.html'), 'utf8')
  for (const needle of [
    'id="btn-activity"',
    'id="activity-backdrop"',
    'function openActivityDrawer(',
    'function applyActivitySnapshot(',
    "plugin.request('panel.startAction'",
    "plugin.request('panel.tasks'",
    "plugin.request('panel.cancelTask'",
    "plugin.request('panel.clearTasks'",
  ]) {
    assert.ok(html.includes(needle), `panel.html missing activity drawer hook: ${needle}`)
  }
})

test('check-upstream-sync.mjs detects breaking routes, new routes, and missing enums accurately', () => {
  const scriptPath = resolve(repoRoot, 'scripts/check-upstream-sync.mjs')
  const skillPath = resolve(repoRoot, '.evolve/skills/orca-upstream-sync/SKILL.md')
  const matrixPath = resolve(repoRoot, '.evolve/skills/orca-upstream-sync/references/boundary-matrix.md')
  if (!existsSync(scriptPath)) return

  assert.ok(existsSync(skillPath), 'orca-upstream-sync SKILL.md must exist')
  assert.ok(existsSync(matrixPath), 'orca-upstream-sync boundary-matrix.md must exist')
  const skillSrc = readFileSync(skillPath, 'utf8')
  assert.match(skillSrc, /^---\r?\nname:\s*orca-upstream-sync\r?\n/)
  assert.match(skillSrc, /disable-model-invocation:\s*true/)
  assert.match(skillSrc, /session-mode:\s*none/)
  assert.ok(skillSrc.includes('references/boundary-matrix.md'))

  const mockUpstream = mkdtempSync(resolve(tmpdir(), 'evolve-mock-upstream-'))
  try {
    mkdirSync(resolve(mockUpstream, 'src/panel'), { recursive: true })
    mkdirSync(resolve(mockUpstream, 'src/cli'), { recursive: true })
    writeFileSync(resolve(mockUpstream, 'package.json'), JSON.stringify({ version: '9.9.9' }), 'utf8')
    writeFileSync(
      resolve(mockUpstream, 'src/panel/http-server.ts'),
      `const getRoutes = new Map([['/api/v1/health', () => {}], ['/api/v1/new-upstream-feature', () => {}]]);\nconst postRoutes = new Map([]);\n`,
      'utf8',
    )
    writeFileSync(
      resolve(mockUpstream, 'src/memory-reminders.ts'),
      `export type ReminderKind = 'evolve_signal' | 'brand_new_reminder_kind';\n`,
      'utf8',
    )
    writeFileSync(resolve(mockUpstream, 'src/cli/kb-ops.ts'), `export const ops = ['pending', 'session', 'config'];\n`, 'utf8')

    const rawOut = execFileSync(process.execPath, [scriptPath, '--upstream', mockUpstream, '--json'], {
      cwd: repoRoot,
      encoding: 'utf8',
    })
    const report = JSON.parse(rawOut) as {
      status: string
      brokenPluginRoutes: string[]
      unintegratedUpstreamRoutes: string[]
      missingEnums: Array<{ source: string; value: string }>
    }
    assert.equal(report.status, 'BREAKING_DRIFT')
    assert.ok(report.brokenPluginRoutes.includes('GET /api/v1/triage'))
    assert.ok(report.unintegratedUpstreamRoutes.includes('GET /api/v1/new-upstream-feature'))
    assert.ok(report.missingEnums.some((e) => e.source === 'ReminderKind' && e.value === 'brand_new_reminder_kind'))
  } finally {
    rmSync(mockUpstream, { recursive: true, force: true })
  }
})

test('spawnEvolveSubprocess resets idle timeout on serial stderr progress and times out when stalled', async () => {
  const controller = new AbortController()
  const progressScript = `
    let step = 0;
    const iv = setInterval(() => {
      step++;
      process.stderr.write('[harvest] demo extract ' + step + '/4 done\\n');
      if (step >= 4) {
        clearInterval(iv);
        process.stdout.write(JSON.stringify({ ok: true, steps: step }));
      }
    }, 110);
  `
  const res = await main.spawnEvolveSubprocess({
    command: process.execPath,
    cliArgs: ['-e', progressScript],
    cwd: repoRoot,
    signal: controller.signal,
    timeoutMs: 280,
    resetTimeoutOnOutput: true,
    maxTotalTimeoutMs: 5_000,
  })
  assert.equal(res.exitCode, 0)
  assert.ok(res.timeoutResets >= 3, `expected >=3 timeout resets, got ${res.timeoutResets}`)
  assert.deepEqual(JSON.parse(res.stdout), { ok: true, steps: 4 })

  await assert.rejects(
    () =>
      main.spawnEvolveSubprocess({
        command: process.execPath,
        cliArgs: ['-e', 'setTimeout(() => {}, 3000)'],
        cwd: repoRoot,
        signal: new AbortController().signal,
        timeoutMs: 220,
        resetTimeoutOnOutput: true,
        maxTotalTimeoutMs: 5_000,
      }),
    (err: Error & { code?: string }) => err.code === 'timeout' && /no progress/i.test(err.message),
  )
})

test('harvest-pending runs pending sessions serially with per-session timeout reset', async () => {
  assert.deepEqual(
    main.parsePendingCloseoutSessions(
      JSON.stringify({
        jobs: [
          { session_id: 'sess-done', state: 'done' },
          { session_id: 'sess-1', state: 'running' },
          { session_id: 'sess-1', state: 'failed' },
          { session_id: '--bad', state: 'pending' },
          { session_id: 'sess-2', state: 'pending' },
        ],
      }),
    ),
    ['sess-1', 'sess-2'],
  )
  assert.deepEqual(main.parsePendingCloseoutSessions('not-json'), [])

  const tmpRoot = mkdtempSync(resolve(tmpdir(), 'evolve-orca-serial-'))
  try {
    const mockCli = resolve(tmpRoot, 'mock-evolve.mjs')
    const logFile = resolve(tmpRoot, 'calls.log')
    writeFileSync(
      mockCli,
      `
        import { appendFileSync } from 'node:fs';
        const args = process.argv.slice(2);
        appendFileSync(${JSON.stringify(logFile)}, args.join(' ') + '\\n');
        if (args[0] === 'kb' && args[1] === 'closeouts') {
          process.stdout.write(JSON.stringify({
            jobs: [
              { session_id: 'sess-a', state: 'running' },
              { session_id: 'sess-b', state: 'failed' },
              { session_id: 'sess-done', state: 'done' },
            ],
          }));
        } else if (args[0] === 'kb' && args[1] === 'harvest' && args[2] === 'session') {
          process.stderr.write('[harvest] ' + args[3] + ' extract 1/1 done\\n');
          process.stdout.write(JSON.stringify({ session_id: args[3], candidates: [] }));
        } else {
          process.exit(1);
        }
      `,
      'utf8',
    )

    main.resetTrackedTasksForTest()
    const host = mockHost({
      settings: { evolveBin: `"${process.execPath}" "${mockCli}"` },
      results: {
        'workspace.readContext': {
          workspaceId: 'ws-serial',
          branch: 'main',
          displayName: 'serial-repo',
          terminals: [],
        },
        'workspace.list': {
          workspaces: [
            {
              id: 'ws-serial',
              kind: 'worktree',
              name: 'serial-repo',
              path: tmpRoot,
              branch: 'main',
              hostId: 'local',
            },
          ],
          truncated: false,
        },
        'statusBar.update': { ok: true },
      },
    })

    const worker = await mountWorker(main, { host })
    const started = await worker.request('panel.startAction', { action: 'harvest-pending' })
    assert.equal(started.started, true)

    const deadline = Date.now() + 10_000
    let finishedTask: { status?: string; error?: string; logs?: string[]; result?: unknown } | undefined
    while (Date.now() < deadline) {
      const snap = await worker.request('panel.tasks', {})
      const t = snap.tasks.find((item: { id: string }) => item.id === started.taskId)
      if (t && t.status !== 'running') {
        finishedTask = t
        break
      }
      await new Promise((r) => setTimeout(r, 50))
    }
    assert.equal(finishedTask?.status, 'ok', `unexpected task failure: ${finishedTask?.error ?? ''}\n${(finishedTask?.logs ?? []).join('\n')}`)
    assert.deepEqual(finishedTask?.result, {
      kind: 'harvest-pending',
      processed: 2,
      total: 2,
      candidates: 0,
      errors: 0,
      alreadyRunning: false,
    })
    const logs = (finishedTask?.logs ?? []).join('\n')
    assert.match(logs, /\[serial 1\/2\]/)
    assert.match(logs, /\[serial 2\/2\]/)
    const recordedCalls = readFileSync(logFile, 'utf8').trim().split(/\r?\n/)
    assert.equal(recordedCalls.length, 3)
    assert.match(recordedCalls[0] ?? '', /^kb closeouts --root /)
    assert.match(recordedCalls[1] ?? '', /^kb harvest session sess-a --root /)
    assert.match(recordedCalls[2] ?? '', /^kb harvest session sess-b --root /)
    await worker.deactivate()
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

test('resolveBackgroundStepTimeoutMs scales with configured timeoutMs and buildCliActionArgs forwards batchCompare/timeoutMs', () => {
  const tmpRoot = mkdtempSync(resolve(tmpdir(), 'evolve-orca-timeout-'))
  const prevEnv = process.env.AGENT_MEMORY_LLM_TIMEOUT_MS
  delete process.env.AGENT_MEMORY_LLM_TIMEOUT_MS
  try {
    assert.equal(main.resolveBackgroundStepTimeoutMs(tmpRoot), 300_000)
    mkdirSync(resolve(tmpRoot, '.evolve'), { recursive: true })
    writeFileSync(resolve(tmpRoot, '.evolve/config.json'), JSON.stringify({ timeoutMs: 600_000, batchCompare: true }), 'utf8')
    assert.equal(main.resolveBackgroundStepTimeoutMs(tmpRoot), 660_000)
    assert.equal(main.resolveBackgroundStepTimeoutMs(tmpRoot, 120_000), 300_000)
    assert.equal(main.readActiveModelSummary(tmpRoot)?.batchCompare, true)
  } finally {
    if (prevEnv !== undefined) process.env.AGENT_MEMORY_LLM_TIMEOUT_MS = prevEnv
    rmSync(tmpRoot, { recursive: true, force: true })
  }

  assert.deepEqual(
    main.buildCliActionArgs({ action: 'harvest-session', sessionId: 'ew-demo', timeoutMs: 600_000, batchCompare: true }, '/repo'),
    ['kb', 'harvest', 'session', 'ew-demo', '--root', '/repo', '--timeout-ms', '600000', '--batch-compare'],
  )
  assert.deepEqual(
    main.buildCliActionArgs({ action: 'kb-config', scope: 'project', timeoutMs: 600_000, batchCompare: false }, '/repo'),
    ['kb', 'config', '--scope', 'project', '--root', '/repo', '--yes', '--timeout-ms', '600000', '--no-batch-compare'],
  )
})

test('summarizeHarvestOutput and panel watched task notice format human-readable summaries without leaking raw JSON', async () => {
  assert.deepEqual(
    main.summarizeHarvestOutput('harvest-pending', '{"results":[],"errors":[],"already_running":false}'),
    { kind: 'harvest-pending', processed: 0, total: 0, candidates: 0, errors: 0, alreadyRunning: false },
  )
  assert.deepEqual(
    main.summarizeHarvestOutput('harvest-pending', '{"results":[],"errors":[],"already_running":true}'),
    { kind: 'harvest-pending', processed: 0, total: 0, candidates: 0, errors: 0, alreadyRunning: true },
  )
  assert.deepEqual(
    main.summarizeHarvestOutput(
      'harvest-pending',
      JSON.stringify({ results: [{ candidates: [{ id: 'c1' }, { id: 'c2' }] }], errors: [], already_running: false }),
    ),
    { kind: 'harvest-pending', processed: 1, total: 1, candidates: 2, errors: 0, alreadyRunning: false },
  )
  assert.deepEqual(
    main.summarizeHarvestOutput('harvest-session', JSON.stringify({ session_id: 's1', candidates: [{ id: 'c1' }] })),
    { kind: 'harvest-session', processed: 1, candidates: 1, alreadyRunning: false, skipped: false, sessionId: 's1' },
  )
  assert.equal(main.extractCliErrorMessage('{"error":"LLM timeout"}', '', 1), 'LLM timeout')

  const vm = await import('node:vm')
  const activitySrc = readFileSync(resolve(repoRoot, 'src/panel/core/activity.js'), 'utf8')
  const makeContext = (lang: 'zh-CN' | 'en') => {
    const ctx: Record<string, unknown> = {
      tr: (zh: string, en: string) => (lang === 'zh-CN' ? zh : en),
    }
    vm.runInNewContext(`${activitySrc}\nthis.__formatWatchedTaskNotice = formatWatchedTaskNotice;`, ctx)
    return ctx.__formatWatchedTaskNotice as (
      task: Record<string, unknown>,
      label: string,
    ) => { tone: string; title: string; detail: string }
  }

  const fmtZh = makeContext('zh-CN')
  const fmtEn = makeContext('en')

  const emptyJsonNotice = fmtZh(
    {
      action: 'harvest-pending',
      status: 'ok',
      logs: ['{"results":[],"errors":[],"already_running":false}'],
    },
    '批量提炼收尾队列',
  )
  assert.equal(emptyJsonNotice.tone, 'ok')
  assert.equal(emptyJsonNotice.title, '批量提炼收尾队列 完成')
  assert.equal(emptyJsonNotice.detail, '当前没有待提炼的收尾任务。')
  assert.doesNotMatch(emptyJsonNotice.detail, /[{}]/)

  const alreadyRunningNotice = fmtEn(
    {
      action: 'harvest-pending',
      status: 'ok',
      result: { kind: 'harvest-pending', processed: 0, total: 0, candidates: 0, errors: 0, alreadyRunning: true },
      logs: ['{"results":[],"errors":[],"already_running":true}'],
    },
    'Batch Harvest Closeouts',
  )
  assert.match(alreadyRunningNotice.title, /already running/i)
  assert.doesNotMatch(alreadyRunningNotice.detail, /[{}]/)

  const harvestedNotice = fmtZh(
    {
      action: 'harvest-pending',
      status: 'ok',
      result: { kind: 'harvest-pending', processed: 2, total: 2, candidates: 3, errors: 0, alreadyRunning: false },
      logs: ['[serial 2/2 ok] session=s2', '{"session_id":"s2","candidates":[]}'],
    },
    '批量提炼收尾队列',
  )
  assert.equal(harvestedNotice.detail, '已提炼 2 个收尾任务，生成 3 条知识候选，队列已刷新。')

  const truncatedFallbackNotice = fmtZh(
    {
      action: 'harvest-session',
      status: 'ok',
      logs: ['[stderr] [harvest] working', '{"session_id":"s1","candidates":[{"id":"c1","content":"truncated...'],
    },
    '提炼 s1',
  )
  assert.equal(truncatedFallbackNotice.detail, '已完成提炼并刷新队列。')
  assert.doesNotMatch(truncatedFallbackNotice.detail, /[{}]|\[stderr\]/)

  const errNotice = fmtZh(
    {
      action: 'harvest-session',
      status: 'error',
      error: '{"error":"模型请求超时"}',
      logs: [],
    },
    '提炼 s1',
  )
  assert.equal(errNotice.tone, 'err')
  assert.equal(errNotice.detail, '模型请求超时')
})

test('release.mjs validates manifest/tag/changelog consistency and computes SemVer bumps cleanly', async () => {
  const { pathToFileURL } = await import('node:url')
  const releaseMod = (await import(
    pathToFileURL(resolve(repoRoot, 'scripts/release.mjs')).href
  )) as {
    bumpSemver: (current: string, spec: string) => string
    extractChangelogNotes: (text: string, version: string) => string | null
    insertChangelogSection: (text: string, nextVersion: string, dateStr: string) => string
    validateReleaseState: (
      root: string,
      opts?: { tag?: string },
    ) => { ok: boolean; version: string | null; errors: string[] }
  }

  assert.equal(releaseMod.bumpSemver('0.1.0', 'patch'), '0.1.1')
  assert.equal(releaseMod.bumpSemver('0.1.0', 'minor'), '0.2.0')
  assert.equal(releaseMod.bumpSemver('0.1.0', 'major'), '1.0.0')
  assert.equal(releaseMod.bumpSemver('0.1.0', 'v1.2.3-rc.1'), '1.2.3-rc.1')
  assert.throws(() => releaseMod.bumpSemver('0.1.0', 'invalid'), /Unsupported bump target/)

  const sampleLog = '# Changelog\n\n## [Unreleased]\n\n## [0.1.0] - 2026-12-07\n\n### Added\n- Initial release\n'
  assert.match(releaseMod.extractChangelogNotes(sampleLog, 'v0.1.0') ?? '', /Initial release/)
  const inserted = releaseMod.insertChangelogSection(sampleLog, '0.2.0', '2026-12-08')
  assert.match(inserted, /## \[Unreleased\]\n\n## \[0\.2\.0\] - 2026-12-08/)

  const manifest = JSON.parse(readFileSync(resolve(repoRoot, 'orca-plugin.json'), 'utf8')) as {
    version: string
  }
  const okCheck = releaseMod.validateReleaseState(repoRoot, { tag: `v${manifest.version}` })
  assert.equal(okCheck.ok, true, okCheck.errors.join('; '))
  assert.equal(okCheck.version, manifest.version)

  const mismatchCheck = releaseMod.validateReleaseState(repoRoot, { tag: 'v9.9.9' })
  assert.equal(mismatchCheck.ok, false)
  assert.ok(mismatchCheck.errors.some((e) => /does not match/i.test(e)))
})

test('parseWindowsCmdNodeShim unwraps npm/mise Node shims directly and falls back safely for non-node batch files', () => {
  const shim = `@SETLOCAL
@SET NODE_PATH=%~dp0..;%~dp0..\\.mise\\node_modules
@IF EXIST "%~dp0\\node.exe" (
  "%~dp0\\node.exe" "%~dp0\\..\\dist\\workflow-cli.js" %*
) ELSE (
  node "%~dp0\\..\\dist\\workflow-cli.js" %*
)`
  const cmdPath = resolve(repoRoot, '.tmp-bin', 'evolve.cmd')
  const expectedScript = resolve(repoRoot, 'dist', 'workflow-cli.js')
  const expectedLocalNode = resolve(repoRoot, '.tmp-bin', 'node.exe')

  const withLocalNode = main.parseWindowsCmdNodeShim(cmdPath, shim, (p) => p === expectedScript || p === expectedLocalNode)
  assert.ok(withLocalNode)
  assert.equal(withLocalNode?.command, expectedLocalNode)
  assert.deepEqual(withLocalNode?.prefixArgs, [expectedScript])
  assert.match(withLocalNode?.extraEnv?.NODE_PATH ?? '', /\.mise[\\/]node_modules/)

  const withSystemNode = main.parseWindowsCmdNodeShim(cmdPath, shim, (p) => p === expectedScript)
  assert.equal(withSystemNode?.command, 'node')
  assert.deepEqual(withSystemNode?.prefixArgs, [expectedScript])

  assert.equal(main.parseWindowsCmdNodeShim(cmdPath, shim, () => false), null)
  assert.equal(main.parseWindowsCmdNodeShim(cmdPath, '@echo off\necho hello\n', () => true), null)
})

test('worker HTTP GET cache deduplicates concurrent in-flight requests, serves warm cache, and invalidates on POST', async () => {
  assert.equal(main.getHttpCacheTtlMs('/api/v1/exporters'), 300_000)
  assert.equal(main.getHttpCacheTtlMs('/api/v1/overview'), 15_000)
  assert.equal(main.getHttpCacheTtlMs('/api/v1/telemetry', { syncLint: true }), 0)

  const tmpRoot = mkdtempSync(resolve(tmpdir(), 'evolve-orca-httpcache-'))
  try {
    const mockServerCli = resolve(tmpRoot, 'mock-ui.mjs')
    writeFileSync(
      mockServerCli,
      `
        import { createServer } from 'node:http';
        const token = process.env.EVOLVE_PANEL_TOKEN || '';
        const hits = {};
        const server = createServer((req, res) => {
          const url = new URL(req.url || '/', 'http://127.0.0.1');
          const key = req.method + ' ' + url.pathname;
          hits[key] = (hits[key] || 0) + 1;
          if (req.headers['x-evolve-token'] !== token && url.searchParams.get('token') !== token) {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'unauthorized' }));
            return;
          }
          if (url.pathname === '/api/v1/events') {
            res.writeHead(200, { 'Content-Type': 'text/event-stream' });
            res.write(': connected\\n\\n');
            return;
          }
          if (url.pathname === '/api/v1/health') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, version: '0.10.0-test', apiVersion: 1, capabilities: ['kb'] }));
            return;
          }
          if (url.pathname === '/api/v1/kb/list') {
            setTimeout(() => {
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ results: [{ id: 'k1' }], hits: hits[key] }));
            }, 60);
            return;
          }
          if (url.pathname === '/api/v1/exporters') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ exporters: [{ name: 'json' }], hits: hits[key] }));
            return;
          }
          if (url.pathname === '/api/v1/overview') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ counts: { pendingChanges: 1 }, hits: hits[key] }));
            return;
          }
          if (req.method === 'POST' && url.pathname === '/api/v1/reminders/ack') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ acknowledged: 1, hits: hits[key] }));
            return;
          }
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'not found' }));
        });
        server.listen(0, '127.0.0.1', () => {
          const addr = server.address();
          process.stdout.write(JSON.stringify({ url: 'http://127.0.0.1:' + addr.port, root: process.cwd(), apiVersion: 1 }) + '\\n');
        });
      `,
      'utf8',
    )

    main.resetWorkerCachesForTest()
    main.resetTrackedTasksForTest()
    const host = mockHost({
      settings: { evolveBin: `"${process.execPath}" "${mockServerCli}"` },
      results: {
        'workspace.readContext': {
          workspaceId: 'ws-cache',
          branch: 'main',
          displayName: 'cache-repo',
          terminals: [],
        },
        'workspace.list': {
          workspaces: [
            {
              id: 'ws-cache',
              kind: 'worktree',
              name: 'cache-repo',
              path: tmpRoot,
              branch: 'main',
              hostId: 'local',
            },
          ],
          truncated: false,
        },
        'statusBar.update': { ok: true },
      },
    })

    const worker = await mountWorker(main, { host })
    const st = await worker.request('panel.status')
    assert.equal(st.state, 'connected')

    // Overview should only be fetched once (spawnBackend defers fallback sync to panel overview)
    const ov = await worker.request('panel.request', { method: 'GET', path: '/api/v1/overview' })
    assert.equal(ov.status, 200)
    assert.equal((ov.data as { hits?: number }).hits, 1)

    // 3 concurrent GET /api/v1/kb/list share 1 backend call (in-flight dedup)
    const [r1, r2, r3] = await Promise.all([
      worker.request('panel.request', { method: 'GET', path: '/api/v1/kb/list', query: { scope: 'local', page: 1 } }),
      worker.request('panel.request', { method: 'GET', path: '/api/v1/kb/list', query: { scope: 'local', page: 1 } }),
      worker.request('panel.request', { method: 'GET', path: '/api/v1/kb/list', query: { scope: 'local', page: 1 } }),
    ])
    assert.equal((r1.data as { hits?: number }).hits, 1)
    assert.equal((r2.data as { hits?: number }).hits, 1)
    assert.equal((r3.data as { hits?: number }).hits, 1)

    // Warm cache hit
    const warm = await worker.request('panel.request', { method: 'GET', path: '/api/v1/kb/list', query: { scope: 'local', page: 1 } })
    assert.equal((warm.data as { hits?: number }).hits, 1)

    // bypassCache forces fresh fetch
    const bypassed = await worker.request('panel.request', {
      method: 'GET',
      path: '/api/v1/kb/list',
      query: { scope: 'local', page: 1 },
      bypassCache: true,
    })
    assert.equal((bypassed.data as { hits?: number }).hits, 2)

    // Static exporters cached across POST mutations
    const exp1 = await worker.request('panel.request', { method: 'GET', path: '/api/v1/exporters' })
    assert.equal((exp1.data as { hits?: number }).hits, 1)

    // panel.bootstrap returns warm Worker-resident snapshots with fresh=true
    const bootFresh = await worker.request('panel.bootstrap')
    assert.equal(bootFresh.status.state, 'connected')
    assert.equal(bootFresh.fresh.overview, true)
    assert.ok(bootFresh.snapshot.overview)

    // POST marks dynamic read cache stale (retaining SWR snapshot for bootstrap) while preserving static exporters
    const ack = await worker.request('panel.request', { method: 'POST', path: '/api/v1/reminders/ack', body: {} })
    assert.equal(ack.status, 200)

    const bootStale = await worker.request('panel.bootstrap')
    assert.equal(bootStale.fresh.overview, false)
    assert.ok(bootStale.snapshot.overview, 'bootstrap should still serve stale SWR snapshot immediately after mutation')

    const afterPost = await worker.request('panel.request', { method: 'GET', path: '/api/v1/kb/list', query: { scope: 'local', page: 1 } })
    assert.equal((afterPost.data as { hits?: number }).hits, 3)

    const exp2 = await worker.request('panel.request', { method: 'GET', path: '/api/v1/exporters' })
    assert.equal((exp2.data as { hits?: number }).hits, 1)

    await worker.deactivate()
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

test('panel loading optimizations: domain-scoped mutation dirtying, SWR/prefetch hooks, and compact builder preserve nested templates', async () => {
  const vm = await import('node:vm')
  const apiSrc = readFileSync(resolve(repoRoot, 'src/panel/core/api.js'), 'utf8')
  const ctx: Record<string, unknown> = {
    state: {
      tabDirty: { triage: false, kb: false, telemetry: false, sessions: false, codegraph: false, doctor: false },
    },
  }
  vm.runInNewContext(`${apiSrc}\nthis.__markDirtyForMutation = markDirtyForMutation;`, ctx)
  const markDirty = ctx.__markDirtyForMutation as (data: unknown) => void
  const dirtyState = (ctx.state as { tabDirty: Record<string, boolean> }).tabDirty

  markDirty({ path: '/api/v1/reminders/ack' })
  assert.deepEqual(dirtyState, { triage: true, kb: false, telemetry: false, sessions: false, codegraph: false, doctor: false })

  dirtyState.triage = false
  markDirty({ path: '/api/v1/code/rebuild' })
  assert.deepEqual(dirtyState, { triage: false, kb: false, telemetry: false, sessions: false, codegraph: true, doctor: false })

  dirtyState.codegraph = false
  markDirty({ action: 'kb-config' })
  assert.deepEqual(dirtyState, { triage: false, kb: false, telemetry: false, sessions: false, codegraph: false, doctor: true })

  const { pathToFileURL } = await import('node:url')
  const buildMod = (await import(pathToFileURL(resolve(repoRoot, 'scripts/build-panel.mjs')).href)) as {
    compactCss: (css: string) => string
    compactJs: (js: string) => string
  }
  assert.equal(buildMod.compactCss('  /* comment */\n  .a { color: red; }\n\n'), '.a { color: red; }')
  const nestedSample = [
    '  // leading comment',
    '  function demo(ok) {',
    '    return `<div>',
    '      ${ok ? `<span>hi</span>` : ""}',
    '    </div>`;',
    '  }',
  ].join('\n')
  const compacted = buildMod.compactJs(nestedSample)
  assert.doesNotMatch(compacted, /leading comment/)
  new vm.Script(compacted)

  const html = readFileSync(resolve(repoRoot, 'panel.html'), 'utf8')
  for (const needle of [
    'function scheduleIdlePrefetch(',
    'function hydrateWorkspaceSnapshot(',
    'function applyBootstrapSnapshot(',
    'function markDirtyForMutation(',
    "plugin.request('panel.bootstrap')",
    'panelSnapshotsV1',
    'workspaceMemoryCache',
    'bypassCache: true',
  ]) {
    assert.ok(html.includes(needle), `panel.html missing loading optimization hook: ${needle}`)
  }
})

test('v0.11/v0.12 memory tiers, consolidate, and topics CLI actions and panel hooks', () => {
  assert.deepEqual(
    main.buildCliActionArgs(
      {
        action: 'kb-consolidate',
        scope: 'project',
        mode: 'extractive',
        dryRun: true,
        forceFold: true,
        minCluster: 4,
        maxFuzzyParents: 2,
      },
      '/repo',
    ),
    [
      'kb',
      'consolidate',
      '--root',
      '/repo',
      '--scope',
      'project',
      '--mode',
      'extractive',
      '--format',
      'json',
      '--dry-run',
      '--force-fold',
      '--min-cluster',
      '4',
      '--max-fuzzy-parents',
      '2',
    ],
  )
  assert.throws(
    () => main.buildCliActionArgs({ action: 'kb-consolidate', mode: 'bogus' as 'auto' }, '/repo'),
    /Invalid consolidate mode/,
  )
  assert.throws(
    () => main.buildCliActionArgs({ action: 'kb-consolidate', minCluster: 1 }, '/repo'),
    /minCluster/,
  )
  assert.deepEqual(
    main.buildCliActionArgs({ action: 'kb-topics', scope: 'local' }, '/repo'),
    ['kb', 'topics', '--root', '/repo', '--scope', 'local', '--format', 'json'],
  )

  const summary = main.summarizeConsolidateOutput(
    JSON.stringify({
      dry_run: true,
      mode: 'auto',
      effective_mode: 'extractive',
      summary: {
        fuzzy_created: 2,
        fuzzy_updated: 1,
        members_folded: 7,
        demoted_to_warm: 3,
        skipped_conflicts: 1,
      },
    }),
  )
  assert.deepEqual(summary, {
    kind: 'kb-consolidate',
    dryRun: true,
    mode: 'extractive',
    fuzzyCreated: 2,
    fuzzyUpdated: 1,
    foldedMembers: 7,
    demotedToWarm: 3,
    skippedConflicts: 1,
  })

  const html = readFileSync(resolve(repoRoot, 'panel.html'), 'utf8')
  for (const needle of [
    'renderMemoryTierBar',
    'data-kb-tier',
    'data-kb-topic',
    'data-drill-fuzzy',
    'data-lint-consolidate',
    'kb-consolidate',
    'kb-tiers',
    'isFeatureSupported',
    'doctor-feature-support-card',
    'consolidates',
    'promotes_tier',
    'includeMembers: true',
  ]) {
    assert.ok(html.includes(needle), `panel.html missing v0.11/v0.12 memory tier hook: ${needle}`)
  }
})

test('renderKbTab and renderTelemetryTab execute cleanly without runtime ReferenceError on tiered/fuzzy data', async () => {
  const vm = await import('node:vm')
  const makeStubEl = () => ({
    innerHTML: '',
    value: '',
    checked: false,
    disabled: false,
    hidden: false,
    textContent: '',
    dataset: {},
    style: {},
    classList: { toggle() {}, add() {}, remove() {}, contains() { return false } },
    addEventListener() {},
    querySelector() { return null },
    querySelectorAll() { return [] },
    getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 20, bottom: 20 } },
    closest() { return null },
    matches() { return false },
  })
  const domStub = makeStubEl()
  const ctx: Record<string, unknown> = {
    window: { orca: { locale: 'zh-CN' }, addEventListener() {}, innerWidth: 800, innerHeight: 600 },
    navigator: { language: 'zh-CN' },
    document: {
      documentElement: { lang: 'zh-CN' },
      getElementById() { return makeStubEl() },
      addEventListener() {},
      activeElement: null,
    },
    requestAnimationFrame(fn: () => void) { fn() },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Date,
    Math,
    JSON,
    Array,
    Object,
    Set,
    Map,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    Promise,
    URLSearchParams,
    console,
  }
  const files = [
    'src/panel/core/i18n.js',
    'src/panel/core/state.js',
    'src/panel/core/capabilities.js',
    'src/panel/core/api.js',
    'src/panel/core/navigation.js',
    'src/panel/core/charts.js',
    'src/panel/tabs/kb.js',
    'src/panel/tabs/telemetry.js',
  ]
  const combined = files.map((f) => readFileSync(resolve(repoRoot, f), 'utf8')).join('\n;\n')
  const kbBody = makeStubEl()
  const telBody = makeStubEl()
  const runFn = vm.runInNewContext(
    `(function(kbBody, telBody) {
      ${combined}
      function loadActiveTab() {}
      function renderBody() {}
      function renderTabs() {}
      function refreshAll() {}
      function loadActivityTasks() {}
      state.status = {
        state: 'connected',
        version: '0.12.0',
        apiVersion: 1,
        capabilities: ['triage', 'kb', 'kb-tiers', 'kb-consolidate', 'telemetry', 'sessions', 'codegraph', 'doctor', 'events'],
        workspace: { path: '/repo' },
      };
      state.kbTopics = [
        { topic: 'sqlite-wal', total: 4, hot: 1, warm: 0, fuzzy: 1, deep: 2, keywords: ['sqlite'], fuzzyIds: ['fuzzy-abc123'] },
        { topic: '演进事实-d5f10711-c497-42b7-8858-525a23617fc6-上游', total: 1, hot: 1, warm: 0, fuzzy: 0, deep: 0, keywords: [], fuzzyIds: [] },
      ];
      state.kbTopicDropdownOpen = true;
      state.kbDetail = {
        loading: false,
        error: null,
        id: 'fuzzy-abc123',
        data: {
          record: {
            id: 'fuzzy-abc123',
            rawId: 'fuzzy-abc123',
            kind: 'episodic',
            storageKind: 'memory',
            scope: 'project',
            status: 'active',
            title: 'fuzzy:sqlite-wal',
            tier: 'fuzzy',
            recordKind: 'fuzzy',
            topic: 'sqlite-wal',
            tags: ['sqlite', 'wal'],
            fuzzyMemberCount: 2,
            fuzzyMembers: [{ memberId: 'mem-1', state: 'folded', member: { tier: 'deep', content: 'Use WAL mode' } }],
            content: 'SQLite WAL outline',
            sources: [],
          },
          sources: [],
          history: [],
          backlinks: [],
          lineage: {
            supersedes: [],
            superseded_by: [],
            merges: [],
            merged_into: [],
            promotes_to: [],
            promoted_from: [],
            consolidates: [{ from_id: 'fuzzy-abc123', to_id: 'mem-1', relation: 'consolidates' }],
            consolidated_into: [],
            tier_promotions: [],
            conflicts: [],
          },
        },
      };
      renderKbTab(kbBody, {
        results: [
          {
            id: 'fuzzy-abc123',
            rawId: 'fuzzy-abc123',
            kind: 'episodic',
            storageKind: 'memory',
            scope: 'project',
            status: 'active',
            title: 'fuzzy:sqlite-wal',
            tier: 'fuzzy',
            recordKind: 'fuzzy',
            topic: 'sqlite-wal',
            fuzzyMemberCount: 2,
            expandedMembers: [{ id: 'mem-1', rawId: 'mem-1', tier: 'deep', content: 'Use WAL mode' }],
            content: 'SQLite WAL outline',
          },
          {
            id: 'mem-hot-1',
            rawId: 'mem-hot-1',
            kind: 'episodic',
            storageKind: 'memory',
            scope: 'project',
            status: 'active',
            title: 'verified_fix',
            tier: 'hot',
            recordKind: 'atomic',
            content: 'Verify hot memory renders cleanly',
          },
        ],
      }, {});
      state.data.kb = {
        results: [
          { id: 'entries/entry-22936d9616', rawId: 'entries/entry-22936d9616', kind: 'constraint', title: '插件架构与平台硬约束' },
        ],
      };
      renderTelemetryTab(telBody, {
        analytics: { queries: { total: 10, zero_hit_total: 1, top_queries: [] } },
        lint: {
          freshness: { wiki_avg: 0.9, episodic_avg: 0.7 },
          summary: { p0: 0, p1: 0, p2: 1, episodic_total: 4, episodic_hot: 1, episodic_warm: 0, episodic_fuzzy: 1, episodic_deep: 2 },
          findings: [{ category: 'consolidation_candidate', severity: 'P2', evidence: '3 cold memories', targets: ['mem-1'] }],
        },
        conflicts: [
          {
            conflict_id: 'c-1',
            left_id: 'candidate:46f977be:bbc615e6',
            right_id: 'entries/entry-22936d9616',
            left_kind: 'candidate',
            right_kind: 'wiki',
            relation: 'overlap',
            reason: 'Harvest candidate (constraint) overlap with entries/entry-22936d9616',
            status: 'open',
          },
        ],
        lineage: [{ from_id: 'fuzzy-abc123', to_id: 'mem-1', relation: 'consolidates' }],
      }, {});
    })`,
    { ...ctx, domStub },
  ) as (kb: unknown, tel: unknown) => void
  runFn(kbBody, telBody)
  assert.ok(kbBody.innerHTML.includes('sqlite-wal'), 'renderKbTab should render fuzzy topic')
  assert.ok(kbBody.innerHTML.includes('id="kb-topic-trigger"'), 'renderKbTab should render compact topic picker trigger')
  assert.ok(kbBody.innerHTML.includes('id="kb-topic-search"'), 'renderKbTab should render searchable topic dropdown when open')
  assert.ok(kbBody.innerHTML.includes('演进事实-上游'), 'renderKbTab should strip embedded UUIDs from topic display labels')
  assert.ok(kbBody.innerHTML.includes('data-kb-tier="fuzzy"'), 'renderKbTab should render tier filter chips')
  assert.ok(kbBody.innerHTML.includes('data-drill-fuzzy="fuzzy-abc123"'), 'renderKbTab should render fuzzy drill-down button')
  assert.ok(telBody.innerHTML.includes('data-lint-consolidate="dry"'), 'renderTelemetryTab should render consolidate quick action')
  assert.ok(telBody.innerHTML.includes('插件架构与平台硬约束'), 'renderTelemetryTab graph should resolve target Wiki title')
  assert.ok(telBody.innerHTML.includes('约束候选 #c615e6'), 'renderTelemetryTab graph should render distinct candidate fallback labels')
  assert.ok(telBody.innerHTML.includes('data-jump-triage-conflicts="1"'), 'renderTelemetryTab should provide jump-to-resolve conflict action')
  assert.ok(telBody.innerHTML.includes('data-tel-toggle-sec="queries"') && telBody.innerHTML.includes('id="btn-tel-toggle-all"'), 'renderTelemetryTab should render collapsible module sections and toggle-all control')
  assert.ok(telBody.innerHTML.includes('data-tel-move="queries"') && telBody.innerHTML.includes('draggable="true"'), 'renderTelemetryTab should render reorderable module controls matching CodeGraph')
})

test('CLI capability matrix dynamically enables/disables features across v0.10, plain v0.12, and PR #6 backends', async () => {
  const vm = await import('node:vm')
  const makeStubEl = () => ({
    innerHTML: '',
    value: '',
    checked: false,
    dataset: {},
    style: {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false } },
    addEventListener() {},
    focus() {},
    select() {},
    querySelector() { return null },
    querySelectorAll() { return [] },
    closest() { return null },
  })
  const domStub = makeStubEl()
  const ctx = {
    window: { addEventListener() {}, removeEventListener() {}, orca: { plugin: { request: async () => ({}) }, settings: { get: async () => '' }, storage: { get: async () => null, set: async () => {} } } },
    document: { getElementById: () => domStub, querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, removeEventListener() {}, body: domStub, documentElement: domStub, activeElement: null },
    navigator: { language: 'zh-CN' },
    setTimeout,
    clearTimeout,
    Date,
    Math,
    JSON,
    Array,
    Object,
    Set,
    Map,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    Promise,
    console,
  }
  const files = [
    'src/panel/core/i18n.js',
    'src/panel/core/state.js',
    'src/panel/core/capabilities.js',
    'src/panel/core/api.js',
    'src/panel/core/navigation.js',
    'src/panel/core/charts.js',
    'src/panel/tabs/kb.js',
    'src/panel/tabs/telemetry.js',
    'src/panel/tabs/doctor.js',
  ]
  const combined = files.map((f) => readFileSync(resolve(repoRoot, f), 'utf8')).join('\n;\n')
  const evalScenario = vm.runInNewContext(
    `(function(status, options) {
      ${combined}
      function loadActiveTab() {}
      function renderBody() {}
      function renderTabs() {}
      function refreshAll() {}
      function loadActivityTasks() {}
      function renderHeader() {}
      state.status = status;
      state.modelFormOpen = true;
      state.kbTier = 'fuzzy';
      state.kbTopic = 'sqlite-wal';
      state.kbWithinFuzzyId = 'fuzzy-1';
      state.kbExpandFuzzy = true;
      state.kbTopics = [{ topic: 'sqlite-wal', total: 3, hot: 1, warm: 0, fuzzy: 1, deep: 1 }];
      sanitizeUnsupportedFeatureState();
      const kbEl = options.makeEl();
      const telEl = options.makeEl();
      const docEl = options.makeEl();
      renderKbTab(kbEl, {
        results: [{ id: 'fuzzy-1', rawId: 'fuzzy-1', kind: 'episodic', storageKind: 'memory', scope: 'project', status: 'active', title: 'fuzzy:sqlite-wal', tier: 'fuzzy', recordKind: 'fuzzy', content: 'Summary' }],
      }, {});
      renderTelemetryTab(telEl, {
        analytics: { queries: { total: 1, zero_hit_total: 0, top_queries: [] } },
        lint: {
          freshness: { wiki_avg: 1, episodic_avg: 1 },
          summary: options.withLintTiers
            ? { p0: 0, p1: 0, p2: 0, episodic_total: 3, episodic_hot: 1, episodic_warm: 0, episodic_fuzzy: 1, episodic_deep: 1 }
            : { p0: 0, p1: 0, p2: 0 },
          findings: [],
        },
      }, {});
      renderDoctorTab(docEl, {
        storage: { hasEvolveDir: true },
        model: { model: 'gpt-4o-mini', modelConfigured: true, apiKeyConfigured: true },
      });
      return {
        flags: {
          kbTierFilter: isFeatureSupported('kbTierFilter'),
          memoryConsolidate: isFeatureSupported('memoryConsolidate'),
          kbClassificationFields: isFeatureSupported('kbClassificationFields'),
          harvestBatchCompare: isFeatureSupported('harvestBatchCompare'),
          codeOverview: isFeatureSupported('codeOverview'),
          panelEvents: isFeatureSupported('panelEvents'),
        },
        sanitizedState: {
          kbTier: state.kbTier,
          kbTopic: state.kbTopic,
          kbWithinFuzzyId: state.kbWithinFuzzyId,
          kbExpandFuzzy: state.kbExpandFuzzy,
        },
        kbHtml: kbEl.innerHTML,
        telHtml: telEl.innerHTML,
        docHtml: docEl.innerHTML,
      };
    })`,
    ctx,
  ) as (status: unknown, options: { makeEl: () => ReturnType<typeof makeStubEl>; withLintTiers: boolean }) => {
    flags: Record<string, boolean>
    sanitizedState: Record<string, unknown>
    kbHtml: string
    telHtml: string
    docHtml: string
  }

  // 1) Plain v0.12.0 (PR #5 merged, NO PR #6 kb-tiers capability)
  const plainV12 = evalScenario(
    {
      state: 'connected',
      version: '0.12.0',
      apiVersion: 1,
      capabilities: ['triage', 'kb', 'telemetry', 'sessions', 'codegraph', 'doctor', 'events'],
      workspace: { path: '/repo' },
    },
    { makeEl: makeStubEl, withLintTiers: true },
  )
  assert.equal(plainV12.flags.kbTierFilter, false, 'plain v0.12.0 without kb-tiers must disable KB tier/topic filters')
  assert.equal(plainV12.flags.memoryConsolidate, true, 'plain v0.12.0 supports CLI memory consolidation')
  assert.equal(plainV12.flags.harvestBatchCompare, true, 'plain v0.12.0 supports batchCompare')
  assert.equal(plainV12.flags.codeOverview, true, 'plain v0.12.0 supports code overview')
  assert.deepEqual({ ...plainV12.sanitizedState }, { kbTier: 'top', kbTopic: '', kbWithinFuzzyId: '', kbExpandFuzzy: false })
  assert.equal(plainV12.kbHtml.includes('data-kb-tier='), false, 'plain v0.12.0 must hide tier filter chips')
  assert.equal(plainV12.kbHtml.includes('id="kb-topic-trigger"'), false, 'plain v0.12.0 must hide topic dropdown')
  assert.ok(plainV12.telHtml.includes('id="btn-consolidate-run"'), 'plain v0.12.0 keeps CLI consolidate controls in Telemetry')
  assert.ok(plainV12.docHtml.includes('id="doctor-feature-support-card"') && plainV12.docHtml.includes('5/6'), 'Doctor card should show 5/6 enabled on plain v0.12.0')

  // 2) v0.12.0 + PR #6 (with kb-tiers and kb-consolidate)
  const pr6V12 = evalScenario(
    {
      state: 'connected',
      version: '0.12.0',
      apiVersion: 1,
      capabilities: ['triage', 'kb', 'kb-tiers', 'kb-consolidate', 'telemetry', 'sessions', 'codegraph', 'doctor', 'events'],
      workspace: { path: '/repo' },
    },
    { makeEl: makeStubEl, withLintTiers: true },
  )
  assert.equal(pr6V12.flags.kbTierFilter, true)
  assert.equal(pr6V12.sanitizedState.kbTier, 'fuzzy')
  assert.ok(pr6V12.docHtml.includes('6/6'), 'Doctor card should show 6/6 enabled when kb-tiers is present')

  // 3) Legacy v0.10.0 (no capabilities, no apiVersion)
  const legacyV10 = evalScenario(
    {
      state: 'connected',
      version: '0.10.0',
      apiVersion: null,
      capabilities: [],
      workspace: { path: '/repo' },
    },
    { makeEl: makeStubEl, withLintTiers: false },
  )
  assert.deepEqual({ ...legacyV10.flags }, {
    kbTierFilter: false,
    memoryConsolidate: false,
    kbClassificationFields: false,
    harvestBatchCompare: false,
    codeOverview: false,
    panelEvents: false,
  })
  assert.equal(legacyV10.telHtml.includes('id="btn-consolidate-run"'), false, 'legacy v0.10.0 must hide consolidate controls')
  assert.equal(legacyV10.docHtml.includes('name="batchCompare"'), false, 'legacy v0.10.0 must hide batchCompare setting')
  assert.ok(legacyV10.docHtml.includes('0/6'), 'Doctor card should report 0/6 enabled on legacy v0.10.0')
})
