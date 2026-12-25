/// <reference lib="esnext.promise" />

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { assert, hostError, mockHost, mountWorker, test, type TestWorker } from 'orca/testing'
import type { PanelRequestContext } from 'orca/worker'
import { installOmpBridge } from './omp/host'
import type { TerminalScope, TranslateTextInput, TranslateTextResponse } from './protocol'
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
  assert.equal(manifest.contributes?.mcpServers?.length ?? 0, 0)

  const html = readFileSync(resolve(repoRoot, 'panel.html'), 'utf8')
  for (const needle of [
    '/api/v1/wiki/apply',
    '/api/v1/candidates/publish',
    '/api/v1/candidates/route',
    '/api/v1/candidates/dismiss',
    '/api/v1/candidates/restore',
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
    // Report startup immediately; three more gaps still span longer than the idle timeout.
    let step = 0;
    function progress() {
      step++;
      process.stderr.write('[harvest] demo extract ' + step + '/4 done\\n');
      if (step < 4) setTimeout(progress, 110);
      else process.stdout.write(JSON.stringify({ ok: true, steps: step }));
    }
    progress();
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
  await assert.rejects(main.spawnEvolveSubprocess({
    command: process.execPath, prefixArgs: ['-e', 'setTimeout(() => {}, 3000)', '--'], cliName: 'orca',
    cliArgs: ['terminal', 'list', '--worktree', 'path:private'], cwd: repoRoot,
    signal: new AbortController().signal, timeoutMs: 100,
  }), /^Error: Timed out running orca terminal list \(\d+s\)$/)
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

  // mise npm shims use :find_dp0 + %dp0% instead of %~dp0
  const miseDp0Shim = `@GOTO start
:find_dp0
@SET "dp0=%~dp0"
@EXIT /b
:start
@SETLOCAL
@CALL :find_dp0
@SET NODE_PATH=%dp0%..;%dp0%..\\.mise\\node_modules
@IF EXIST "%dp0%\\node.exe" (
  "%dp0%\\node.exe" "%dp0%\\..\\.mise\\self-evolving-workflow@file+abc\\node_modules\\self-evolving-workflow\\dist\\workflow-cli.js" %*
) ELSE (
  @SET PATHEXT=%PATHEXT:;.JS;=;%
  node "%dp0%\\..\\.mise\\self-evolving-workflow@file+abc\\node_modules\\self-evolving-workflow\\dist\\workflow-cli.js" %*
)`
  const expectedMiseScript = resolve(repoRoot, '.mise', 'self-evolving-workflow@file+abc', 'node_modules', 'self-evolving-workflow', 'dist', 'workflow-cli.js')
  const parsedMiseDp0 = main.parseWindowsCmdNodeShim(cmdPath, miseDp0Shim, (p) => p === expectedMiseScript)
  assert.ok(parsedMiseDp0, 'should unwrap mise %dp0% cmd shim directly to node + workflow-cli.js')
  assert.equal(parsedMiseDp0?.command, 'node')
  assert.deepEqual(parsedMiseDp0?.prefixArgs, [expectedMiseScript])
  assert.match(parsedMiseDp0?.extraEnv?.NODE_PATH ?? '', /\.mise[\\/]node_modules/)

  assert.equal(main.parseWindowsCmdNodeShim(cmdPath, shim, () => false), null)
  assert.equal(main.parseWindowsCmdNodeShim(cmdPath, '@echo off\necho hello\n', () => true), null)

  const miseShimExe = resolve('C:/mise/shims', 'evolve.exe')
  const staleLatestCmd = resolve('C:/mise/installs/latest/.bin', 'evolve.cmd')
  const foundExeFirst = main.findWindowsCommandOnPath(
    'evolve',
    `C:/mise/shims;C:/mise/installs/latest/.bin`,
    (p) => p === miseShimExe || p === staleLatestCmd,
  )
  assert.equal(foundExeFirst, miseShimExe, 'should prefer earlier PATH directory evolve.exe over later stale evolve.cmd')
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
          if (url.pathname === '/api/v1/triage' || url.pathname === '/api/v1/doctor') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ text: ('界' + String.fromCodePoint(0x20000) + '"').repeat(180000), hits: hits[key] }));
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

    const vm = await import('node:vm')
    const calls: string[] = []
    const request = async (name: 'panel.request' | 'panel.readChunk', input: any) => {
      calls.push(name)
      const answer = await worker.request(name, input)
      assert.ok(Buffer.byteLength(JSON.stringify(answer)) < 1024 * 1024)
      return answer
    }
    const api = vm.runInNewContext(readFileSync(resolve(repoRoot, 'src/panel/core/api.js'), 'utf8') + '\napi', {
      window: { orca: { plugin: { request } } }, state: {},
    })
    const expected = ('界' + String.fromCodePoint(0x20000) + '"').repeat(180000)
    const [triage, doctor] = await Promise.all([api('GET', '/api/v1/triage'), api('POST', '/api/v1/doctor')])
    assert.equal(triage.text, expected)
    assert.equal(doctor.text, expected)
    assert.equal(doctor.hits, 1)
    assert.equal(calls.filter(name => name === 'panel.request').length, 2)
    assert.ok(calls.includes('panel.readChunk'))
    const smallBoot = await worker.request('panel.bootstrap', { tab: 'triage' })
    assert.ok(Buffer.byteLength(JSON.stringify(smallBoot)) < 1024 * 1024)
    assert.equal(smallBoot.snapshot.triage, undefined)
    assert.equal(smallBoot.fresh.triage, false)
    const partial = await worker.request('panel.request', { method: 'GET', path: '/api/v1/triage' })
    assert.ok('transfer' in partial)
    await assert.rejects(() => worker.request('panel.readChunk', { transfer: partial.transfer, offset: 0 }))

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
    'src/panel/core/agent-launch.js',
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
  assert.ok(kbBody.innerHTML.includes('data-skill-launch="kb-curate"'), 'renderKbTab should render direct KB curate launch button')
  assert.ok(telBody.innerHTML.includes('data-lint-consolidate="dry"'), 'renderTelemetryTab should render consolidate quick action')
  assert.ok(telBody.innerHTML.includes('data-skill-launch="telemetry-curate"') && telBody.innerHTML.includes('data-skill-launch="telemetry-lint-fix"'), 'renderTelemetryTab should render direct health & lint launch buttons')
  assert.ok(telBody.innerHTML.includes('插件架构与平台硬约束'), 'renderTelemetryTab graph should resolve target Wiki title')
  assert.ok(telBody.innerHTML.includes('约束候选 #c615e6'), 'renderTelemetryTab graph should render distinct candidate fallback labels')
  assert.ok(telBody.innerHTML.includes('data-jump-triage-conflicts="1"'), 'renderTelemetryTab should provide jump-to-resolve conflict action')
  assert.ok(telBody.innerHTML.includes('data-tel-toggle-sec="queries"') && telBody.innerHTML.includes('id="btn-tel-toggle-all"'), 'renderTelemetryTab should render collapsible module sections and toggle-all control')
  assert.ok(telBody.innerHTML.includes('class="cg-mod-badges"') && telBody.innerHTML.includes('draggable="true"'), 'renderTelemetryTab should render left-aligned count badges and drag-reorderable cards')
  assert.equal(telBody.innerHTML.includes('data-tel-move='), false, 'reorderable cards should rely on drag handle without up/down arrow buttons')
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
    'src/panel/core/agent-launch.js',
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
  assert.ok(plainV12.docHtml.includes('id="doctor-feature-support-card"') && plainV12.docHtml.includes('5/9'), 'Doctor card should show 5/9 enabled on plain v0.12.0')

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
  assert.ok(pr6V12.docHtml.includes('6/9'), 'Doctor card should show 6/9 enabled when kb-tiers is present without hook/candidate dismiss')

  // 2b) v0.12.0 + PR #6 + PR #14 (with hook-jobs-dismiss)
  const pr14V12 = evalScenario(
    {
      state: 'connected',
      version: '0.12.0',
      apiVersion: 1,
      capabilities: ['triage', 'hook-jobs-dismiss', 'kb', 'kb-tiers', 'kb-consolidate', 'telemetry', 'sessions', 'codegraph', 'doctor', 'events'],
      workspace: { path: '/repo' },
    },
    { makeEl: makeStubEl, withLintTiers: true },
  )
  assert.ok(pr14V12.docHtml.includes('7/9'), 'Doctor card should show 7/9 enabled when hook-jobs-dismiss is present without candidates-dismiss')

  // 2c) v0.12.0 + PR #6 + PR #14 + PR #15 (with candidates-dismiss)
  const pr15V12 = evalScenario(
    {
      state: 'connected',
      version: '0.12.0',
      apiVersion: 1,
      capabilities: ['triage', 'hook-jobs-dismiss', 'candidates-dismiss', 'kb', 'kb-tiers', 'kb-consolidate', 'telemetry', 'sessions', 'codegraph', 'doctor', 'events'],
      workspace: { path: '/repo' },
    },
    { makeEl: makeStubEl, withLintTiers: true },
  )
  assert.ok(pr15V12.docHtml.includes('8/9'), 'Doctor card should show 8/9 enabled when candidates-dismiss is present without external-mutation-events')

  // 2d) v0.12.0 + PR #6 + PR #14 + PR #15 + PR #21 (with external-mutation-events)
  const pr21V12 = evalScenario(
    {
      state: 'connected',
      version: '0.12.0',
      apiVersion: 1,
      capabilities: ['triage', 'hook-jobs-dismiss', 'candidates-dismiss', 'kb', 'kb-tiers', 'kb-consolidate', 'telemetry', 'sessions', 'codegraph', 'doctor', 'events', 'external-mutation-events'],
      workspace: { path: '/repo' },
    },
    { makeEl: makeStubEl, withLintTiers: true },
  )
  assert.ok(pr21V12.docHtml.includes('9/9'), 'Doctor card should show 9/9 enabled when external-mutation-events is also present')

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
  assert.ok(legacyV10.docHtml.includes('0/9'), 'Doctor card should report 0/9 enabled on legacy v0.10.0')
})

test('resolveOrcaCliSpec, parseOrcaCliJson, and buildOrcaAgentLaunchArgs validate safely', () => {
  assert.deepEqual(main.resolveOrcaCliSpec({ ORCA_CLI_COMMAND: 'C:/Orca/orca.exe' }, 'win32'), {
    command: 'C:/Orca/orca.exe',
    prefixArgs: [],
  })
  assert.deepEqual(main.resolveOrcaCliSpec({ ORCA_DEV_REPO_ROOT: '/dev/orca' }, 'linux'), {
    command: 'orca-dev',
    prefixArgs: [],
  })
  assert.deepEqual(main.resolveOrcaCliSpec({}, 'linux'), {
    command: 'orca-ide',
    prefixArgs: [],
  })
  assert.deepEqual(main.resolveOrcaCliSpec({}, 'win32', 'C:\\node\\node.exe', () => false), {
    command: 'orca',
    prefixArgs: [],
  })

  // Windows Electron worker (Orca.exe) resolves bundled resources\bin\orca.exe instead of colliding with Orca.exe
  const winFiles = new Set([
    'C:\\Users\\dev\\AppData\\Local\\Programs\\orca\\Orca.exe',
    'C:\\Users\\dev\\AppData\\Local\\Programs\\orca\\resources\\bin\\orca.exe',
  ])
  assert.deepEqual(
    main.resolveOrcaCliSpec(
      { PATH: 'C:\\Users\\dev\\AppData\\Local\\Programs\\orca;C:\\Windows\\System32' },
      'win32',
      'C:\\Users\\dev\\AppData\\Local\\Programs\\orca\\Orca.exe',
      (p) => winFiles.has(p),
    ),
    {
      command: 'C:\\Users\\dev\\AppData\\Local\\Programs\\orca\\resources\\bin\\orca.exe',
      prefixArgs: [],
    },
  )

  // macOS Orca.app & Helper app resolve Contents/Resources/bin/orca even with stripped Finder PATH
  const macFiles = new Set(['/Applications/Orca.app/Contents/Resources/bin/orca'])
  assert.deepEqual(
    main.resolveOrcaCliSpec(
      { PATH: '/usr/bin:/bin' },
      'darwin',
      '/Applications/Orca.app/Contents/Frameworks/Orca Helper.app/Contents/MacOS/Orca Helper',
      (p) => macFiles.has(p),
    ),
    {
      command: '/Applications/Orca.app/Contents/Resources/bin/orca',
      prefixArgs: [],
    },
  )

  // Linux Electron app resolves bundled resources/bin/orca and never self-executes execPath
  const linuxFiles = new Set(['/opt/Orca/orca', '/opt/Orca/resources/bin/orca'])
  assert.deepEqual(
    main.resolveOrcaCliSpec(
      { PATH: '/opt/Orca:/usr/bin' },
      'linux',
      '/opt/Orca/orca',
      (p) => linuxFiles.has(p),
    ),
    {
      command: '/opt/Orca/resources/bin/orca',
      prefixArgs: [],
    },
  )

  assert.deepEqual(
    main.parseOrcaCliJson('WARNING: mise warning\n{"ok":true,"result":{"agents":[{"id":"claude"}]}}\n'),
    { ok: true, result: { agents: [{ id: 'claude' }] } },
  )
  assert.equal(main.parseOrcaCliJson('not json output'), null)

  assert.deepEqual(
    main.buildOrcaAgentLaunchArgs(
      {
        agent: 'antigravity',
        prompt: 'Curate 28 conflicts',
        model: 'gemini-4-neon',
        effort: 'high',
        surface: 'chat',
        focus: true,
      },
      'C:/repo',
    ),
    [
      'agent',
      'launch',
      '--agent',
      'antigravity',
      '--worktree',
      'path:C:/repo',
      '--prompt',
      'Curate 28 conflicts',
      '--model',
      'gemini-4-neon',
      '--effort',
      'high',
      '--surface',
      'chat',
      '--focus',
      '--json',
    ],
  )

  // --effort must be omitted when --model is not selected (Orca CLI requires --model for --effort)
  const noModelArgs = main.buildOrcaAgentLaunchArgs(
    {
      agent: 'claude',
      prompt: 'Review conflicts',
      effort: 'high',
      surface: 'auto',
      focus: false,
    },
    '/repo',
  )
  assert.equal(noModelArgs.includes('--effort'), false)
  assert.equal(noModelArgs.includes('--surface'), false)
  assert.equal(noModelArgs.includes('--focus'), false)

  assert.throws(() => main.buildOrcaAgentLaunchArgs({ agent: '--bad', prompt: 'hi' }, '/repo'))
  assert.throws(() => main.buildOrcaAgentLaunchArgs({ agent: 'claude', prompt: '   ' }, '/repo'))
  assert.throws(() => main.buildOrcaAgentLaunchArgs({ agent: 'claude', prompt: 'hi', model: '-evil' }, '/repo'))
})

test('failed conflict details stop after one render and manual retry leaves other reads intact', async () => {
  const vm = await import('node:vm')
  const src = readFileSync(resolve(repoRoot, 'src/panel/tabs/triage.js'), 'utf8')
  const slow = Promise.withResolvers<{ title: string }>()
  const calls: string[] = []
  const state = { tab: 'triage', conflictItemCache: {} as Record<string, { status: string; title?: string }> }
  const ctx = vm.createContext({
    state, document: { activeElement: null },
    api: async (_method: string, _path: string, opts: { query: { id: string }; bypassCache: boolean }) => {
      const id = opts.query.id
      calls.push(id)
      if (id === 'slow') return slow.promise
      if (!opts.bypassCache) throw new Error('HTTP 404')
      return { title: 'Restored' }
    },
  })
  const load = vm.runInContext(`${src}
    let renders = 0;
    function renderBody() {
      if (++renders < 4) ensureConflictKbItemsLoaded(['missing'], false);
    }
    ensureConflictKbItemsLoaded`, ctx)
  load(['missing'], false)
  await nextTurn()
  assert.deepEqual(calls, ['missing'])
  assert.equal(state.conflictItemCache.missing.status, 'err')
  load(['slow'], false)
  load(['missing'], true)
  await nextTurn()
  assert.equal(state.conflictItemCache.missing.title, 'Restored')
  slow.resolve({ title: 'Second entry' })
  await nextTurn()
  assert.equal(state.conflictItemCache.slow.title, 'Second entry')
  assert.deepEqual(calls, ['missing', 'slow', 'missing'])
})

test('renderTriageTab conflicts view groups by target, shows side-by-side texts, and wires Launch Agent modal', async () => {
  const vm = await import('node:vm')
  const makeEl = (): Record<string, unknown> => ({
    innerHTML: '',
    textContent: '',
    value: '',
    checked: false,
    hidden: false,
    disabled: false,
    open: false,
    style: {},
    dataset: {},
    classList: {
      add() {},
      remove() {},
      contains() { return false },
      toggle() {},
    },
    addEventListener() {},
    querySelector() { return null },
    querySelectorAll() { return [] },
    closest() { return null },
    getBoundingClientRect() { return { left: 0, top: 0, width: 10, height: 10, bottom: 10 } },
    focus() {},
    select() {},
    setAttribute() {},
  })

  const elements: Record<string, Record<string, unknown>> = {
    'floating-tooltip': makeEl(),
    'agent-launch-backdrop': { ...makeEl(), hidden: true },
    'agent-launch-title': makeEl(),
    'agent-launch-body': makeEl(),
  }
  const rpcCalls: Array<{ method: string; payload: unknown }> = []
  const ctx: Record<string, unknown> = {
    window: {
      orca: {
        locale: 'zh-CN',
        plugin: {
          request: async (method: string, payload: unknown) => {
            rpcCalls.push({ method, payload })
            if (method === 'panel.listOrcaAgents') {
              return {
                available: true,
                agents: [
                  { id: 'claude', name: 'Claude', default: true },
                  { id: 'omp', name: 'OMP', default: false },
                  { id: 'antigravity', name: 'Antigravity', default: false },
                ],
              }
            }
            if (method === 'panel.getAgentLaunchPref') {
              return null
            }
            if (method === 'panel.saveAgentLaunchPref') {
              return { saved: true, pref: payload }
            }
            if (method === 'panel.listOrcaAgentModels') {
              const req = payload as { agent?: string }
              if (req && req.agent === 'omp') {
                return {
                  available: true,
                  agent: 'omp',
                  models: [
                    {
                      id: 'role:default',
                      launchModel: 'magpie/cch-chat/glm-5.4:max',
                      label: 'glm-5.4 · cch-chat',
                      provider: 'magpie',
                      role: 'default',
                      targetModel: 'magpie/cch-chat/glm-5.4',
                      targetThinking: 'max',
                      isDefault: true,
                    },
                    {
                      id: 'role:plan',
                      launchModel: 'cch-openai-resp/gpt-6-astra:medium',
                      label: 'gpt-6-astra',
                      provider: 'cch-openai-resp',
                      role: 'plan',
                      targetModel: 'cch-openai-resp/gpt-6-astra',
                      targetThinking: 'medium',
                    },
                    { id: 'deepseek/deepseek-flash', label: 'DeepSeek-V4.1-Flash', provider: 'deepseek' },
                    { id: 'minimax-code-cn/MiniMax-M2', label: 'MiniMax-M2', provider: 'minimax-code-cn' },
                    { id: 'magpie/blueneo/gpt-6-luna', label: 'GPT-6 Luna · blueneo' },
                  ],
                }
              }
              return {
                available: true,
                agent: 'claude',
                models: [{ id: 'claude-sonnet', label: 'Claude Sonnet', isDefault: true, efforts: [{ value: 'high', label: 'High' }] }],
              }
            }
            if (method === 'panel.request') {
              return {
                status: 200,
                data: {
                  record: {
                    id: 'entries/entry-22936d9616',
                    rawId: 'entries/entry-22936d9616',
                    title: 'Evolve Studio Orca 插件架构与平台硬约束',
                    content: '1. 零源码 Vendor\n2. 隔离帧断网约束',
                    kind: 'constraint',
                    scope: 'project',
                  },
                },
              }
            }
            return { launched: true, agent: 'claude', surface: 'chat' }
          },
        },
        storage: { set: async () => {} },
      },
      innerWidth: 800,
      innerHeight: 600,
      addEventListener() {},
    },
    document: {
      documentElement: { lang: 'zh-CN' },
      activeElement: null,
      body: { appendChild() {}, removeChild() {} },
      getElementById: (id: string) => elements[id] || null,
      createElement: () => makeEl(),
      addEventListener() {},
    },
    navigator: { language: 'zh-CN' },
    requestAnimationFrame: (fn: () => void) => fn(),
    setTimeout,
    clearTimeout,
    Date,
    Math,
    JSON,
    Map,
    Set,
    Array,
    Object,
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
    'src/panel/core/agent-launch.js',
    'src/panel/tabs/triage.js',
  ]
  const combined = files.map((f) => readFileSync(resolve(repoRoot, f), 'utf8')).join('\n;\n')
  const triageBody = makeEl()
  const runFn = vm.runInNewContext(
    `(async function(triageBody) {
      ${combined}
      function loadActiveTab() {}
      function renderBody() {}
      function renderTabs() {}
      function refreshAll() {}
      function loadActivityTasks() {}
      state.status = { state: 'connected', version: '0.12.0', apiVersion: 1, capabilities: ['triage', 'kb'], workspace: { path: '/repo' } };
      state.triageOpen.conflictId = 'conflict-1';
      state.conflictItemCache['entries/entry-22936d9616'] = {
        status: 'ok',
        id: 'entries/entry-22936d9616',
        title: 'Evolve Studio Orca 插件架构与平台硬约束',
        content: '1. 零源码 Vendor 与零外部依赖',
        kind: 'constraint',
        scope: 'project',
      };
      const triageData = {
        harvests: [
          {
            closeoutId: '46f977be9f53',
            sessionId: 'sess-1',
            candidates: [
              {
                id: 'bbc615e67f9d',
                candidate_kind: 'constraint',
                content: 'Scope boundary: keep Orca-native boundaries clean.',
              },
            ],
          },
        ],
        conflicts: [
          {
            conflict_id: 'conflict-1',
            left_id: 'candidate:46f977be9f53:bbc615e67f9d',
            right_id: 'entries/entry-22936d9616',
            left_kind: 'candidate',
            right_kind: 'wiki',
            relation: 'overlap',
            score: 1,
            detected_by: 'kb_harvest',
            reason: 'Harvest candidate (constraint) overlap with entries/entry-22936d9616',
            evidence: ['receipt:evolve-orca:abc#run-001', 'agy:5e3a#step-134'],
          },
          {
            conflict_id: 'conflict-2',
            left_id: 'candidate:46f977be9f53:other',
            right_id: 'entries/entry-22936d9616',
            left_kind: 'candidate',
            right_kind: 'wiki',
            relation: 'conflict',
            score: 1,
            detected_by: 'kb_harvest',
            reason: 'Harvest candidate (deterministic_check) conflict with entries/entry-22936d9616',
            evidence: ['receipt:evolve-orca:abc#run-002'],
          },
        ],
        pendingChanges: [
          { change_id: 'chg-1', entry: 'entries/demo-rule', scope: 'project', op: 'update', state: 'pending' },
        ],
        reminders: [
          { id: 'rem-1', kind: 'evolve_signal', host: 'agy', session_id: 'sess-sig-1', summary: 'User corrected behavior' },
          { id: 'rem-2', kind: 'closeout_candidate', host: 'agy', session_id: 'sess-sig-2', summary: 'Finished feature summary' },
        ],
      };
      renderTriageTab(triageBody, triageData, {
        pendingChanges: 1,
        unharvestedSessions: 0,
        pendingCloseouts: 0,
        openConflicts: 2,
        openReminders: 2,
      });
      openLaunchAgentModal({
        title: '新 Agent 解决知识冲突',
        scopeLabel: '全部 2 条未决冲突',
        prompt: 'Use ew-knowledge-curate to resolve conflicts',
      });
      await new Promise((r) => setTimeout(r, 20));
      state.agentLaunch.modelDropdownOpen = true;
      renderLaunchAgentModal();
      const claudeModalHtml = document.getElementById('agent-launch-body').innerHTML;

      state.agentLaunch.selectedAgent = 'omp';
      state.agentLaunch.modelDropdownOpen = true;
      await loadOrcaAgentModels('omp', true);
      const ompModalHtml = document.getElementById('agent-launch-body').innerHTML;

      const roleSearch = renderModelPickerListHtml(
        state.agentLaunch.modelsCache.omp.models,
        '',
        'plan astra',
        -1,
        '跟随 Agent 默认模型',
      );
      selectAgentLaunchModel('role:plan');
      closeLaunchAgentModal();
      openLaunchAgentModal({
        title: '新 Agent 解决知识冲突',
        scopeLabel: '全部 2 条未决冲突',
        prompt: 'Reopened modal keeps saved role',
      });
      const reopenedModalHtml = document.getElementById('agent-launch-body').innerHTML;
      return {
        triageHtml: triageBody.innerHTML,
        modalHtml: claudeModalHtml,
        ompModalHtml,
        roleSearchHtml: roleSearch.html,
        roleSearchCount: roleSearch.built.matchCount,
        reopenedSelectedModel: state.agentLaunch.selectedModel,
        reopenedModalHtml,
        modalHidden: document.getElementById('agent-launch-backdrop').hidden,
      };
    })`,
    ctx,
  ) as (b: Record<string, unknown>) => Promise<{
    triageHtml: string
    modalHtml: string
    ompModalHtml: string
    roleSearchHtml: string
    roleSearchCount: number
    reopenedSelectedModel: string
    reopenedModalHtml: string
    modalHidden: boolean
  }>

  const result = await runFn(triageBody)
  assert.ok(result.triageHtml.includes('id="btn-triage-launch-all"') && result.triageHtml.includes('data-skill-launch="triage-composite"'), 'triage toolbar should render unified Agent triage button')
  assert.ok(result.triageHtml.includes('id="btn-conflict-launch-all"') && result.triageHtml.includes('data-skill-menu="triage-conflicts"'), 'conflicts card should retain click menu with Agent resolve and batch dismiss')
  assert.ok(result.triageHtml.includes('data-skill-launch="triage-candidates"'), 'triage candidates card should render direct skill launch button')
  assert.ok(result.triageHtml.includes('data-skill-launch="triage-changes"'), 'triage pending changes card should render direct skill launch button')
  assert.ok(result.triageHtml.includes('data-skill-launch="triage-reminders"'), 'triage reminders card should render direct skill launch button')
  assert.ok(result.triageHtml.includes('data-open-batch-dismiss="__all__"'), 'conflicts banner should include batch dismiss overlap button')
  assert.ok(result.triageHtml.includes('Scope boundary: keep Orca-native boundaries clean.'), 'left candidate text should be resolved from harvests')
  assert.ok(result.triageHtml.includes('1. 零源码 Vendor 与零外部依赖'), 'right Wiki content should render side-by-side')
  assert.ok(result.triageHtml.includes('<details class="conflict-evidence">'), 'raw evidence JSON should be collapsed in details')
  assert.equal(result.triageHtml.includes('data-open-kb="candidate:'), false, 'candidate:* IDs must never bind broken data-open-kb links')
  assert.equal(result.modalHidden, false, 'launch agent modal should open')
  assert.ok(result.modalHtml.includes('Claude') && result.modalHtml.includes('Antigravity'), 'modal should render detected Orca agents')
  assert.ok(result.modalHtml.includes('Claude Sonnet'), 'modal should asynchronously render agent models')
  assert.equal(result.modalHtml.includes('class="model-group-head"'), false, 'flat models without providers should not render provider group headers')
  assert.ok(result.modalHtml.includes('id="agent-launch-model-search"'), 'custom model popover should render search input')
  assert.ok(result.ompModalHtml.includes('OMP 角色'), 'OMP model popover should render OMP Roles section')
  assert.ok(result.ompModalHtml.includes('cch-openai-resp / gpt-6-astra'), 'OMP role option should show mapped channel and model')
  assert.ok(result.ompModalHtml.includes('deepseek') && result.ompModalHtml.includes('DeepSeek-V4.1-Flash'), 'OMP channel group and model label should render')
  assert.ok(result.ompModalHtml.includes('minimax-code-cn') && result.ompModalHtml.includes('MiniMax-M2'), 'OMP minimax channel should be displayed')
  assert.ok(result.ompModalHtml.includes('magpie') && result.ompModalHtml.includes('GPT-6 Luna · blueneo'), 'OMP nested provider ID should group under first path segment')
  assert.equal(result.roleSearchCount, 1, 'multi-token search should match role name + mapped model')
  assert.ok(result.roleSearchHtml.includes('data-model-value="role:plan"'), 'search result should include matched OMP role')
  assert.equal(result.reopenedSelectedModel, 'role:plan', 'reopening modal should preserve last selected model/role')
  assert.ok(result.reopenedModalHtml.includes('角色预设：medium'), 'effort placeholder should show OMP role thinking preset')
  assert.ok(rpcCalls.some((c) => c.method === 'panel.listOrcaAgents'), 'modal should request panel.listOrcaAgents')
  assert.ok(rpcCalls.some((c) => c.method === 'panel.listOrcaAgentModels'), 'modal should request panel.listOrcaAgentModels')
  assert.ok(rpcCalls.some((c) => c.method === 'panel.saveAgentLaunchPref'), 'selecting a model should persist pref to worker disk store')
})

test('sessions and doctor skill governance tabs render dedicated skill action menus', async () => {
  const vm = await import('node:vm')
  const makeStubEl = (): Record<string, unknown> => ({
    innerHTML: '',
    value: '',
    checked: false,
    dataset: {},
    style: {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false } },
    addEventListener() {},
    focus() {},
    select() {},
    setAttribute() {},
    querySelector() { return null },
    querySelectorAll() { return [] },
    closest() { return null },
    getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 28, right: 100, bottom: 28 } },
  })
  const domStub = makeStubEl()
  const ctx: Record<string, unknown> = {
    window: {
      orca: { locale: 'zh-CN', plugin: { request: async () => ({}) }, storage: { set: async () => {} } },
      innerWidth: 800,
      innerHeight: 600,
      addEventListener() {},
    },
    document: {
      documentElement: { lang: 'zh-CN' },
      activeElement: null,
      getElementById: () => domStub,
      querySelectorAll: () => [],
      createElement: () => makeStubEl(),
      addEventListener() {},
    },
    navigator: { language: 'zh-CN' },
    requestAnimationFrame: (fn: () => void) => fn(),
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
    'src/panel/core/agent-launch.js',
    'src/panel/core/markdown.js',
    'src/panel/tabs/sessions.js',
    'src/panel/tabs/doctor.js',
  ]
  const combined = files.map((f) => readFileSync(resolve(repoRoot, f), 'utf8')).join('\n;\n')
  const wfBody = makeStubEl()
  const hostBody = makeStubEl()
  const docBody = makeStubEl()
  const runFn = vm.runInNewContext(
    `(function(wfBody, hostBody, docBody) {
      ${combined}
      function loadActiveTab() {}
      function renderBody() {}
      function renderTabs() {}
      function refreshAll() {}
      function loadActivityTasks() {}
      function renderHeader() {}
      state.status = { state: 'connected', version: '0.12.0', apiVersion: 1, capabilities: ['sessions', 'doctor', 'kb'], workspace: { path: '/repo' } };
      state.sessionTier = 'workflow';
      state.wfDetail = { id: 'ew-demo', loading: false, error: null, data: { id: 'ew-demo', status: 'active', current_step: 'plan', objective: 'Ship feature', steps: [], runs: [] } };
      renderSessionsTab(wfBody, { workflow: { sessions: [{ id: 'ew-demo', status: 'active', current_step: 'plan', objective: 'Ship feature' }] }, host: { sessions: [] } }, {});
      state.sessionTier = 'host';
      state.hostDetail = { session: 'sess-host-123', host: 'agy', loading: false, error: null, page: 1, data: { total: 2, entries: [{ role: 'user', content: 'hi' }] } };
      renderSessionsTab(hostBody, { workflow: { sessions: [] }, host: { sessions: [{ session: 'sess-host-123', host: 'agy', message_count: 2 }] } }, {});
      state.doctorSection = 'skills';
      state.skillStatus = { bundle_version: '0.12.0', targets: [{ skills: [{ name: 'ew-knowledge', installed_version: '0.3.0', status: 'up_to_date' }] }] };
      state.skillLearnings = { entry: '.evolve/skills/ew-knowledge/SKILL.md', data: { total: 12, inline: 10, observed_runs: 8, consolidate_recommended: true, reasons: ['too many inline learnings'] }, error: null };
      state.skillValidate = { total: 5, passed: 4, failed: 1, failedResults: [{ command: 'ew-knowledge', error: 'broken link' }] };
      renderDoctorTab(docBody, { storage: { hasEvolveDir: true }, model: {} }, {});
    })`,
    ctx,
  ) as (w: unknown, h: unknown, d: unknown) => void
  runFn(wfBody, hostBody, docBody)

  assert.ok(String(wfBody.innerHTML).includes('data-skill-launch="wf-resume"'), 'active workflow session should render ew-orchestrate resume launch button')
  assert.ok(String(hostBody.innerHTML).includes('data-skill-launch="host-evolve"'), 'host session detail should render /workflow-evolve launch button')
  assert.ok(String(docBody.innerHTML).includes('data-skill-launch="doctor-skill-evolve"'), 'skill governance should render /workflow-evolve launch button')
  assert.ok(String(docBody.innerHTML).includes('data-skill-launch="doctor-skill-consolidate"'), 'skill learnings with consolidate_recommended should render ew-skill-design consolidate button')
  assert.ok(String(docBody.innerHTML).includes('data-skill-launch="doctor-skill-val-fix"'), 'failed skill validation should render ew-skill-design fix button')
})

test('panel.listOrcaAgents, panel.listOrcaAgentModels, panel.launchOrcaAgent, OMP roles, and disk prefs work end-to-end', async () => {
  const tmpDir = mkdtempSync(resolve(tmpdir(), 'evolve-orca-cli-'))
  const fakeCli = resolve(tmpDir, 'fake-orca.mjs')
  const fakeOmpCli = resolve(tmpDir, 'fake-omp.mjs')
  const prefFile = resolve(tmpDir, 'agent-launch-pref.json')
  const launchArgsLog = resolve(tmpDir, 'launch-args.json')
  writeFileSync(
    fakeCli,
    `import { writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
if (args[0] === 'agent' && args[1] === 'installed') {
  process.stdout.write(JSON.stringify({ ok: true, result: { agents: [{ id: 'claude', name: 'Claude', default: true }, { id: 'omp', name: 'OMP', default: false }, { id: 'antigravity', name: 'Antigravity', default: false }] } }));
} else if (args[0] === 'agent' && args[1] === 'models') {
  const agentIdx = args.indexOf('--agent');
  const reqAgent = agentIdx >= 0 ? args[agentIdx + 1] : '';
  if (reqAgent === 'omp') {
    process.stdout.write(JSON.stringify({ ok: true, result: { agent: 'omp', models: [
      { id: 'deepseek/deepseek-flash', label: 'DeepSeek-V4.1-Flash', isDefault: false, efforts: [] },
      { id: 'cch-openai-resp/gpt-6-astra', label: 'gpt-6-astra', isDefault: false, efforts: [] },
      { id: 'magpie/blueneo/gpt-6-luna', label: 'GPT-6 Luna · blueneo', isDefault: false, efforts: [] },
    ] } }));
  } else {
    process.stdout.write(JSON.stringify({ ok: true, result: { agent: 'antigravity', models: [{ id: 'gemini-4-neon', label: 'Gemini 4 Neon', isDefault: false, efforts: [{ value: 'high', label: 'High' }] }] } }));
  }
} else if (args[0] === 'agent' && args[1] === 'launch') {
  writeFileSync(${JSON.stringify(launchArgsLog)}, JSON.stringify(args), 'utf8');
  process.stdout.write(JSON.stringify({ ok: true, result: { outcome: { kind: 'chat', sessionId: 'sess-999' }, receipt: { detail: 'opened in chat' } } }));
} else {
  process.exit(1);
}
`,
    'utf8',
  )
  writeFileSync(
    fakeOmpCli,
    `const args = process.argv.slice(2);
if (args[0] === 'config' && args[1] === 'get' && args[2] === 'modelRoles') {
  process.stdout.write(JSON.stringify({
    key: 'modelRoles',
    value: {
      plan: 'cch-openai-resp/gpt-6-astra:medium',
      default: 'deepseek/deepseek-flash:max',
      gemini: 'magpie/agy-cli/gemini-4-neon:high',
    },
  }));
} else if (args[0] === 'models' && args[1] === '--json') {
  process.stdout.write(JSON.stringify({
    models: [
      { provider: 'deepseek', id: 'deepseek-flash', selector: 'deepseek/deepseek-flash', reasoning: true, thinking: ['high', 'max'] },
      { provider: 'cch-openai-resp', id: 'gpt-6-astra', selector: 'cch-openai-resp/gpt-6-astra', reasoning: true, thinking: ['low', 'medium', 'high', 'xhigh'] },
      { provider: 'magpie', id: 'blueneo/gpt-6-luna', selector: 'magpie/blueneo/gpt-6-luna', reasoning: false },
    ],
  }));
} else {
  process.exit(1);
}
`,
    'utf8',
  )

  // Verify OMP thinking JSON parser directly (handles leading log noise & deduplication)
  const parsedThinking = main.parseOmpModelThinkingJson(
    'warning: proxy initialized\n' +
      JSON.stringify({
        models: [
          {
            provider: 'magpie',
            id: 'cch-chat/halogen-qwen4-35b-a3b',
            selector: 'magpie/cch-chat/halogen-qwen4-35b-a3b',
            reasoning: true,
            thinking: ['low', 'high', 'xhigh', 'high'],
          },
          {
            provider: 'magpie',
            id: 'chat-only',
            selector: 'magpie/chat-only',
            reasoning: false,
          },
        ],
      }),
  )
  assert.deepEqual(parsedThinking.get('magpie/cch-chat/halogen-qwen4-35b-a3b'), [
    { value: 'low', label: 'Low' },
    { value: 'high', label: 'High' },
    { value: 'xhigh', label: 'XHigh' },
  ])
  assert.equal(parsedThinking.has('magpie/chat-only'), false)

  // Verify buildOrcaAgentLaunchArgs strips OMP :thinking suffix when explicit effort overrides it
  const ompOverrideArgs = main.buildOrcaAgentLaunchArgs(
    { agent: 'omp', prompt: 'Override thinking', model: 'cch-openai-resp/gpt-6-astra:medium', effort: 'xhigh' },
    repoRoot,
  )
  assert.equal(ompOverrideArgs[ompOverrideArgs.indexOf('--model') + 1], 'cch-openai-resp/gpt-6-astra')
  assert.equal(ompOverrideArgs[ompOverrideArgs.indexOf('--effort') + 1], 'xhigh')
  const ompPresetArgs = main.buildOrcaAgentLaunchArgs(
    { agent: 'omp', prompt: 'Keep role preset', model: 'cch-openai-resp/gpt-6-astra:medium' },
    repoRoot,
  )
  assert.equal(ompPresetArgs[ompPresetArgs.indexOf('--model') + 1], 'cch-openai-resp/gpt-6-astra:medium')
  assert.equal(ompPresetArgs.includes('--effort'), false)

  // Verify YAML fallback parser directly
  const parsedYamlRoles = main.parseOmpModelRolesYaml(`
theme:
  dark: titanium
modelRoles:
  smol: magpie/z-api-x-aio/deepseek-v4.1-flash:max
  plan: "cch-openai-resp/gpt-6-astra:medium" # inline comment
  default: magpie/cch-chat/glm-5.4:max
defaultThinkingLevel: auto
`)
  assert.deepEqual(parsedYamlRoles, {
    smol: 'magpie/z-api-x-aio/deepseek-v4.1-flash:max',
    plan: 'cch-openai-resp/gpt-6-astra:medium',
    default: 'magpie/cch-chat/glm-5.4:max',
  })

  const host = mockHost({
    settings: { evolveBin: `"${process.execPath}" "${fakeCli}"` },
    results: {
      'workspace.readContext': { workspaceId: 'ws-local', branch: 'main', displayName: 'local-repo', terminals: [] },
      'workspace.list': {
        workspaces: [{ id: 'ws-local', kind: 'worktree', name: 'local-repo', path: repoRoot, branch: 'main', hostId: 'local' }],
        truncated: false,
      },
    },
  })
  const worker = await mountWorker(main, { host })
  const prevCmd = process.env.ORCA_CLI_COMMAND
  const prevOmpCmd = process.env.OMP_CLI_COMMAND
  const prevPrefFile = process.env.EVOLVE_ORCA_PREF_FILE
  process.env.ORCA_CLI_COMMAND = `"${process.execPath}" "${fakeCli}"`
  process.env.OMP_CLI_COMMAND = `"${process.execPath}" "${fakeOmpCli}"`
  process.env.EVOLVE_ORCA_PREF_FILE = prefFile
  try {
    const listed = (await worker.request('panel.listOrcaAgents', { force: true })) as {
      available: boolean
      reason?: string
      agents: Array<{ id: string; name: string; default: boolean }>
    }
    assert.equal(listed.available, true, `listOrcaAgents failed: ${listed.reason ?? ''}`)
    assert.equal(listed.agents.length, 3)
    assert.equal(listed.agents[0]?.id, 'claude')

    const models = (await worker.request('panel.listOrcaAgentModels', { agent: 'antigravity', force: true })) as {
      available: boolean
      reason?: string
      models: Array<{ id: string; provider?: string }>
    }
    assert.equal(models.available, true, `listOrcaAgentModels failed: ${models.reason ?? ''}`)
    assert.equal(models.models[0]?.id, 'gemini-4-neon')
    assert.equal(models.models[0]?.provider, undefined)

    const ompModels = (await worker.request('panel.listOrcaAgentModels', { agent: 'omp', force: true })) as {
      available: boolean
      reason?: string
      models: Array<{
        id: string
        label: string
        provider?: string
        role?: string
        launchModel?: string
        targetThinking?: string
        efforts?: Array<{ value: string; label: string }>
      }>
    }
    assert.equal(ompModels.available, true, `listOrcaAgentModels(omp) failed: ${ompModels.reason ?? ''}`)
    // Roles prepended with default first, inheriting thinking efforts from target models
    assert.equal(ompModels.models[0]?.id, 'role:default')
    assert.equal(ompModels.models[0]?.role, 'default')
    assert.equal(ompModels.models[0]?.launchModel, 'deepseek/deepseek-flash:max')
    assert.equal(ompModels.models[0]?.label, 'DeepSeek-V4.1-Flash')
    assert.equal(ompModels.models[0]?.targetThinking, 'max')
    assert.deepEqual(ompModels.models[0]?.efforts, [
      { value: 'high', label: 'High' },
      { value: 'max', label: 'Max' },
    ])
    assert.equal(ompModels.models[1]?.id, 'role:plan')
    assert.equal(ompModels.models[1]?.provider, 'cch-openai-resp')
    assert.equal(ompModels.models[1]?.targetThinking, 'medium')
    assert.deepEqual(ompModels.models[1]?.efforts, [
      { value: 'low', label: 'Low' },
      { value: 'medium', label: 'Medium' },
      { value: 'high', label: 'High' },
      { value: 'xhigh', label: 'XHigh' },
    ])
    assert.equal(ompModels.models[2]?.id, 'role:gemini')
    assert.equal(ompModels.models[2]?.launchModel, 'magpie/agy-cli/gemini-4-neon:high')
    assert.equal(ompModels.models[2]?.efforts, undefined)
    // Regular provider-prefixed models follow, with OMP thinking levels populated for reasoning models
    const regularDeepseek = ompModels.models.find((m) => m.id === 'deepseek/deepseek-flash')
    assert.equal(regularDeepseek?.provider, 'deepseek')
    assert.deepEqual(regularDeepseek?.efforts, [
      { value: 'high', label: 'High' },
      { value: 'max', label: 'Max' },
    ])
    const regularMagpie = ompModels.models.find((m) => m.id === 'magpie/blueneo/gpt-6-luna')
    assert.equal(regularMagpie?.provider, 'magpie')
    assert.equal(regularMagpie?.efforts, undefined)

    // Launching OMP with role:plan resolves to exact selector
    const launchedRole = (await worker.request('panel.launchOrcaAgent', {
      agent: 'omp',
      prompt: 'Curate conflicts with plan role',
      model: 'role:plan',
      surface: 'terminal',
    })) as { launched: boolean }
    assert.equal(launchedRole.launched, true)
    const loggedArgs = JSON.parse(readFileSync(launchArgsLog, 'utf8')) as string[]
    assert.equal(loggedArgs[loggedArgs.indexOf('--model') + 1], 'cch-openai-resp/gpt-6-astra:medium')
    assert.equal(loggedArgs.includes('--effort'), false)

    // Launching OMP with role:plan + explicit effort strips preset suffix and passes --effort
    const launchedRoleOverride = (await worker.request('panel.launchOrcaAgent', {
      agent: 'omp',
      prompt: 'Curate conflicts with overridden effort',
      model: 'role:plan',
      effort: 'xhigh',
      surface: 'terminal',
    })) as { launched: boolean }
    assert.equal(launchedRoleOverride.launched, true)
    const overrideLoggedArgs = JSON.parse(readFileSync(launchArgsLog, 'utf8')) as string[]
    assert.equal(overrideLoggedArgs[overrideLoggedArgs.indexOf('--model') + 1], 'cch-openai-resp/gpt-6-astra')
    assert.equal(overrideLoggedArgs[overrideLoggedArgs.indexOf('--effort') + 1], 'xhigh')

    const launched = (await worker.request('panel.launchOrcaAgent', {
      agent: 'antigravity',
      prompt: 'Curate conflicts',
      model: 'gemini-4-neon',
      effort: 'high',
      surface: 'chat',
    })) as { launched: boolean; surface?: string; sessionId?: string }
    assert.equal(launched.launched, true)
    assert.equal(launched.surface, 'chat')
    assert.equal(launched.sessionId, 'sess-999')

    // Durable disk preference persists across worker restarts
    const saved = (await worker.request('panel.saveAgentLaunchPref', {
      agent: 'omp',
      model: 'role:plan',
      surface: 'terminal',
      focus: false,
      modelByAgent: {
        omp: { model: 'role:plan', label: 'plan → cch-openai-resp / gpt-6-astra · medium', launchModel: 'cch-openai-resp/gpt-6-astra:medium' },
      },
    })) as { saved: boolean }
    assert.equal(saved.saved, true)
    await worker.deactivate()

    const worker2 = await mountWorker(main, { host })
    try {
      const loadedPref = (await worker2.request('panel.getAgentLaunchPref', undefined)) as {
        agent?: string
        model?: string
        surface?: string
        focus?: boolean
        modelByAgent?: Record<string, { model: string; launchModel?: string }>
      } | null
      assert.equal(loadedPref?.agent, 'omp')
      assert.equal(loadedPref?.model, 'role:plan')
      assert.equal(loadedPref?.surface, 'terminal')
      assert.equal(loadedPref?.focus, false)
      assert.equal(loadedPref?.modelByAgent?.omp?.launchModel, 'cch-openai-resp/gpt-6-astra:medium')
    } finally {
      await worker2.deactivate()
    }
  } finally {
    if (prevCmd === undefined) delete process.env.ORCA_CLI_COMMAND
    else process.env.ORCA_CLI_COMMAND = prevCmd
    if (prevOmpCmd === undefined) delete process.env.OMP_CLI_COMMAND
    else process.env.OMP_CLI_COMMAND = prevOmpCmd
    if (prevPrefFile === undefined) delete process.env.EVOLVE_ORCA_PREF_FILE
    else process.env.EVOLVE_ORCA_PREF_FILE = prevPrefFile
    await worker.deactivate()
    rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('renderTelemetryTab filters resolved conflicts by default and supports resolved history toggle', async () => {
  const vm = await import('node:vm')
  const makeStubEl = () => {
    const attrs = new Map<string, string>()
    const listeners = new Map<string, Array<(e?: unknown) => void>>()
    return {
      innerHTML: '',
      value: '',
      checked: false,
      disabled: false,
      hidden: false,
      textContent: '',
      dataset: {} as Record<string, string>,
      style: {},
      classList: { toggle() {}, add() {}, remove() {}, contains() { return false } },
      setAttribute(k: string, v: string) { attrs.set(k, v) },
      removeAttribute(k: string) { attrs.delete(k) },
      getAttribute(k: string) { return attrs.get(k) ?? null },
      addEventListener(type: string, fn: (e?: unknown) => void) {
        const list = listeners.get(type) ?? []
        list.push(fn)
        listeners.set(type, list)
      },
      click() {
        for (const fn of [...(listeners.get('click') ?? [])]) fn({ target: this, preventDefault() {}, stopPropagation() {} })
      },
      resetListeners() {
        listeners.clear()
      },
      querySelector() { return null },
      querySelectorAll() { return [] },
      getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 20, bottom: 20 } },
      closest() { return null },
      matches() { return false },
    }
  }
  const resolvedToggleBtn = makeStubEl()
  const ctx: Record<string, unknown> = {
    window: { orca: { locale: 'zh-CN' }, addEventListener() {}, innerWidth: 800, innerHeight: 600 },
    navigator: { language: 'zh-CN' },
    document: {
      documentElement: { lang: 'zh-CN' },
      getElementById(id: string) {
        if (id === 'btn-tel-graph-resolved') return resolvedToggleBtn
        return makeStubEl()
      },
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
    'src/panel/core/agent-launch.js',
    'src/panel/tabs/telemetry.js',
  ]
  const combined = files.map((f) => readFileSync(resolve(repoRoot, f), 'utf8')).join('\n;\n')
  const telBody = makeStubEl()
  const result = vm.runInNewContext(
    `(function(telBody) {
      ${combined}
      function loadActiveTab() {}
      function renderTabs() {}
      function refreshAll() {}
      function loadActivityTasks() {}
      const payload = {
        analytics: { queries: { total: 4, zero_hit_total: 0, top_queries: [] } },
        lint: {
          freshness: { wiki_avg: 0.9, episodic_avg: 0.8 },
          summary: { p0: 0, p1: 0, p2: 0 },
          findings: [],
        },
        conflicts: [
          {
            conflict_id: 'c-merged',
            left_id: 'candidate:aaa:11111111',
            right_id: 'entries/entry-20b81f3571',
            left_kind: 'candidate',
            right_kind: 'wiki',
            relation: 'conflict',
            reason: 'old conflict reason',
            resolution_rationale: '已并入 entry-20b81f3571 第三节',
            status: 'resolved_merged',
          },
          {
            conflict_id: 'c-dismissed',
            left_id: 'candidate:bbb:22222222',
            right_id: 'entries/entry-22936d9616',
            left_kind: 'candidate',
            right_kind: 'wiki',
            relation: 'overlap',
            reason: 'duplicate overlap',
            resolution_rationale: '原文复述，无新增规则',
            status: 'dismissed',
          },
        ],
        lineage: [],
      };
      function renderBody() {
        document.getElementById('btn-tel-graph-resolved').resetListeners();
        renderTelemetryTab(telBody, payload, {});
      }
      renderBody();
      const defaultHtml = telBody.innerHTML;
      document.getElementById('btn-tel-graph-resolved').click();
      const toggledHtml = telBody.innerHTML;
      return { defaultHtml, toggledHtml, showResolved: state.telemetryShowResolvedConflicts };
    })`,
    ctx,
  )(telBody) as { defaultHtml: string; toggledHtml: string; showResolved: boolean }

  assert.ok(result.defaultHtml.includes('0 未决 · 2 已裁决'), 'default graph badge should separate open and resolved counts')
  assert.ok(result.defaultHtml.includes('显示已裁决历史 (2)'), 'default graph toolbar should offer resolved history toggle')
  assert.ok(result.defaultHtml.includes('当前无未决冲突'), 'default graph should display empty-open state when only resolved history exists')
  assert.equal(result.defaultHtml.includes('data-jump-triage-conflicts="1"'), false, 'default graph should not show Resolve jump when no open conflicts exist')
  assert.equal(result.defaultHtml.includes('<svg class="cg-graph-svg"'), false, 'default graph should not draw resolved edges until toggled')

  assert.equal(result.showResolved, true, 'clicking resolved toggle should enable resolved history')
  assert.ok(result.toggledHtml.includes('<svg class="cg-graph-svg"'), 'toggled graph should draw resolved edges')
  assert.ok(result.toggledHtml.includes('已裁决候选 (2)'), 'toggled graph should label resolved-only candidates clearly')
  assert.ok(result.toggledHtml.includes('已合并') && result.toggledHtml.includes('已忽略'), 'toggled grouped list should show resolved status pills')
  assert.ok(result.toggledHtml.includes('已并入 entry-20b81f3571 第三节'), 'toggled grouped list should show resolution rationale')
  assert.equal(result.toggledHtml.includes('data-jump-triage-conflicts="1"'), false, 'resolved-only groups should not render Resolve action button')
})

test('manual refresh button shows loading feedback and bypasses cache', async () => {
  const vm = await import('node:vm')
  const makeStubEl = () => {
    const attrs = new Map<string, string>()
    const listeners = new Map<string, Array<(e?: unknown) => void>>()
    return {
      innerHTML: '',
      value: '',
      checked: false,
      disabled: false,
      hidden: false,
      textContent: '',
      className: '',
      dataset: {} as Record<string, string>,
      style: {},
      classList: { toggle() {}, add() {}, remove() {}, contains() { return false } },
      setAttribute(k: string, v: string) { attrs.set(k, v) },
      removeAttribute(k: string) { attrs.delete(k) },
      getAttribute(k: string) { return attrs.get(k) ?? null },
      addEventListener(type: string, fn: (e?: unknown) => void) {
        const list = listeners.get(type) ?? []
        list.push(fn)
        listeners.set(type, list)
      },
      querySelector() { return null },
      querySelectorAll() { return [] },
      getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 20, bottom: 20 } },
      closest() { return null },
      matches() { return false },
    }
  }
  const elements = new Map<string, ReturnType<typeof makeStubEl>>()
  const getEl = (id: string) => {
    let el = elements.get(id)
    if (!el) {
      el = makeStubEl()
      elements.set(id, el)
    }
    return el
  }
  const requests: Array<{ method: string; payload: unknown }> = []
  let resolveTelemetry: (() => void) | null = null
  const telemetryGate = new Promise<void>((r) => { resolveTelemetry = r })
  const ctx: Record<string, unknown> = {
    window: {
      orca: {
        locale: 'zh-CN',
        plugin: {
          on() {},
          async request(method: string, payload?: unknown) {
            requests.push({ method, payload })
            if (method === 'panel.bootstrap') {
              return {
                status: { state: 'connected', version: '0.12.0', apiVersion: 1, capabilities: ['telemetry'], workspace: { path: '/repo', name: 'repo' } },
                snapshot: {},
                fresh: {},
              }
            }
            if (method === 'panel.listTasks') return { tasks: [] }
            if (method === 'panel.request') {
              const p = payload as { path?: string }
              if (p?.path === '/api/v1/telemetry') {
                await telemetryGate
                return { status: 200, data: { analytics: { queries: { total: 0, zero_hit_total: 0, top_queries: [] } }, lint: { freshness: { wiki_avg: 1, episodic_avg: 1 }, summary: { p0: 0, p1: 0, p2: 0 }, findings: [] }, conflicts: [], lineage: [] } }
              }
              return { status: 200, data: { counts: { pendingChanges: 0, openConflicts: 0, openReminders: 0, pendingCloseouts: 0, unharvestedSessions: 0, constraints: 0, references: 0, episodic: 0, lintP0: 0, lintP1: 0, lintP2: 0, workflowSessionsOpen: 0, managedAgentsActive: 0, hostSessions: 0 } } }
            }
            return {}
          },
        },
        settings: { get: async () => null },
        storage: { get: async () => null, set: async () => {} },
      },
      addEventListener() {},
      innerWidth: 800,
      innerHeight: 600,
    },
    navigator: { language: 'zh-CN' },
    document: {
      documentElement: { lang: 'zh-CN' },
      getElementById: getEl,
      addEventListener() {},
      querySelectorAll() { return [] },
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
    clearRequests() { requests.length = 0 },
  }
  const files = [
    'src/panel/core/i18n.js',
    'src/panel/core/state.js',
    'src/panel/core/capabilities.js',
    'src/panel/core/api.js',
    'src/panel/core/navigation.js',
    'src/panel/core/charts.js',
    'src/panel/core/agent-launch.js',
    'src/panel/tabs/telemetry.js',
    'src/panel/core/terminal-reading.js',
    'src/panel/tabs/terminals.js',
    'src/panel/main.js',
  ]
  const combined = files.map((f) => readFileSync(resolve(repoRoot, f), 'utf8')).join('\n;\n')
  const runAsync = vm.runInNewContext(
    `(async function() {
      function renderTriageTab() {}
      function renderKbTab() {}
      function renderSessionsTab() {}
      function renderCodeGraphTab() {}
      function renderDoctorTab() {}
      function loadActivityTasks() { return Promise.resolve(); }
      function openActivityDrawer() {}
      function closeActivityDrawer() {}
      function applyActivitySnapshot() {}
      function openCommandBar() {}
      function closeCommandBar() {}
      function runCommandBarSearch() {}
      function getCmdFlatItems() { return []; }
      function renderCommandBarList() {}
      function selectCmdItem() {}
      ${combined}
      state.tab = 'telemetry';
      state.status = { state: 'connected', version: '0.12.0', apiVersion: 1, capabilities: ['telemetry'], workspace: { path: '/repo', name: 'repo' } };
      clearRequests();
      const p = refreshAll(true, { checkStatus: true, manual: true });
      const btn = document.getElementById('btn-refresh');
      const during = { disabled: btn.disabled, text: btn.textContent, busy: btn.getAttribute('aria-busy') };
      return { p, during, getAfter: () => ({ disabled: btn.disabled, text: btn.textContent, busy: btn.getAttribute('aria-busy') }) };
    })`,
    ctx,
  ) as () => Promise<{ p: Promise<void>; during: { disabled: boolean; text: string; busy: string | null }; getAfter: () => { disabled: boolean; text: string; busy: string | null } }>

  const handle = await runAsync()
  assert.equal(handle.during.disabled, true, 'refresh button should disable while refreshing')
  assert.equal(handle.during.text, '刷新中…', 'refresh button should display loading label')
  assert.equal(handle.during.busy, 'true', 'refresh button should set aria-busy while refreshing')
  resolveTelemetry!()
  await handle.p
  const after = handle.getAfter()
  assert.equal(after.disabled, false, 'refresh button should re-enable after completion')
  assert.equal(after.text, '已刷新', 'refresh button should display refreshed feedback')
  assert.equal(after.busy, null, 'refresh button should clear aria-busy after completion')
  const telReqs = requests.filter((r) => r.method === 'panel.request' && (r.payload as { path?: string })?.path === '/api/v1/telemetry')
  assert.ok(telReqs.some((r) => (r.payload as { bypassCache?: boolean })?.bypassCache === true), 'manual refresh should bypass HTTP cache')
})

test('panel surfaces remote search backend empty warning, telemetry imbalance/zero-hit alerts, and harvest dedup guardrail', async () => {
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
    setAttribute() {},
    removeAttribute() {},
    addEventListener() {},
    querySelector() { return null },
    querySelectorAll() { return [] },
    getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 20, bottom: 20 } },
    closest() { return null },
    matches() { return false },
  })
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
    'src/panel/core/agent-launch.js',
    'src/panel/tabs/kb.js',
    'src/panel/tabs/telemetry.js',
    'src/panel/tabs/triage.js',
  ]
  const combined = files.map((f) => readFileSync(resolve(repoRoot, f), 'utf8')).join('\n;\n')
  const kbBody = makeStubEl()
  const telBody = makeStubEl()
  const out = vm.runInNewContext(
    `(function(kbBody, telBody) {
      ${combined}
      function loadActiveTab() {}
      function renderBody() {}
      function renderTabs() {}
      function refreshAll() {}
      function loadActivityTasks() {}
      state.kbQuery = 'Orca';
      state.kbSearchBackend = { configured: 'openviking', active: 'openviking' };
      renderKbTab(kbBody, { results: [] }, { constraints: 1, references: 1, episodic: 227 });
      renderTelemetryTab(telBody, {
        analytics: {
          queries: { total: 4, zero_hit_total: 4, top_queries: [] },
          items: {
            promotion_candidates: [
              { id: 'mem-promo-1', title: 'Repeated workaround', read_count: 4, search_hits: 3 },
            ],
          },
        },
        lint: { freshness: { wiki_avg: 0.9, episodic_avg: 0.8 }, summary: { p0: 0, p1: 0, p2: 0, wiki_total: 2, wiki_active: 2, episodic_total: 227 }, findings: [] },
        conflicts: [],
        lineage: [],
      }, { constraints: 1, references: 1, episodic: 227 });
      const remPrompt = buildRemindersPrompt([
        { id: 'r1', kind: 'closeout_candidate', host: 'agy', session_id: 'cc6e04d4', summary: 'fix summary' },
      ], 'all');
      return { kbHtml: kbBody.innerHTML, telHtml: telBody.innerHTML, remPrompt };
    })`,
    ctx,
  )(kbBody, telBody) as { kbHtml: string; telHtml: string; remPrompt: string }

  assert.ok(out.kbHtml.includes('data-kb-backend-warn="1"') && out.kbHtml.includes('openviking') && out.kbHtml.includes('229'), 'KB search should warn when non-local backend returns 0 while local KB has entries')
  assert.ok(out.telHtml.includes('data-tel-promotion-warn="1"') && out.telHtml.includes('promotion_candidates') && !out.telHtml.includes('data-tel-imbalance-warn="1"'), 'Telemetry should surface native promotion_candidates signal instead of hardcoded 10:1 ratio warning')
  assert.ok(out.telHtml.includes('data-tel-zero-hit-warn="1"') && out.telHtml.includes('4/4'), 'Telemetry should warn when 100% of queries are zero-hit')
  assert.ok(out.remPrompt.includes('ew-knowledge') && out.remPrompt.includes('/workflow-evolve') && out.remPrompt.includes('.evolve/tmp/') && !out.remPrompt.includes('fix summary'), 'Reminder triage prompt should specify skills and guardrails without hardcoding stale reminder dumps or CLI micro-steps')
})

test('P0/P1/P2: multi-scope Agent launch composer, click-only menus, and Cmd+K quick Skill actions', async () => {
  const vm = await import('node:vm')
  const byId = new Map<string, Record<string, unknown>>()
  const makeStubEl = (id = ''): Record<string, unknown> => {
    const el: Record<string, unknown> = {
      id,
      innerHTML: '',
      textContent: '',
      value: '',
      hidden: true,
      checked: false,
      disabled: false,
      dataset: {},
      style: {},
      classList: { add() {}, remove() {}, toggle() {}, contains() { return false } },
      addEventListener() {},
      focus() {},
      select() {},
      setAttribute() {},
      querySelector() { return null },
      querySelectorAll() { return [] },
      closest() { return null },
      getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 28, right: 100, bottom: 28 } },
    }
    if (id) byId.set(id, el)
    return el
  }
  const fallbackEl = makeStubEl('fallback')
  makeStubEl('agent-launch-backdrop')
  makeStubEl('agent-launch-title')
  makeStubEl('agent-launch-body')
  makeStubEl('cmd-backdrop')
  makeStubEl('cmd-input')
  makeStubEl('cmd-list')

  const ctx: Record<string, unknown> = {
    window: {
      orca: {
        locale: 'zh-CN',
        plugin: {
          request: async (method: string) => {
            if (method === 'panel.listOrcaAgents') return { available: true, agents: [{ id: 'claude', name: 'Claude', default: true }] }
            if (method === 'panel.listOrcaAgentModels') return { available: true, models: [] }
            return {}
          },
        },
        storage: { set: async () => {} },
      },
      innerWidth: 800,
      innerHeight: 600,
      addEventListener() {},
    },
    document: {
      documentElement: { lang: 'zh-CN' },
      activeElement: null,
      getElementById: (id: string) => byId.get(id) || fallbackEl,
      querySelectorAll: () => [],
      createElement: () => makeStubEl(),
      addEventListener() {},
    },
    navigator: { language: 'zh-CN' },
    requestAnimationFrame: (fn: () => void) => fn(),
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
    'src/panel/core/command-bar.js',
    'src/panel/core/agent-launch.js',
    'src/panel/tabs/triage.js',
    'src/panel/tabs/telemetry.js',
    'src/panel/tabs/doctor.js',
  ]
  const combined = files.map((f) => readFileSync(resolve(repoRoot, f), 'utf8')).join('\n;\n')

  const res = vm.runInNewContext(
    `(function() {
      ${combined}
      function loadActiveTab() {}
      function renderBody() {}
      function renderTabs() {}
      function refreshAll() {}
      function loadActivityTasks() {}
      state.status = { state: 'connected', version: '0.12.0', apiVersion: 1, capabilities: ['kb', 'triage', 'telemetry'], workspace: { path: '/repo' } };
      state.agentLaunch.agentsLoaded = true;
      state.agentLaunch.agentsAvailable = true;
      state.agentLaunch.agents = [{ id: 'claude', name: 'Claude', default: true }];
      state.agentLaunch.selectedAgent = 'claude';
      const triageData = {
        harvests: [{ closeoutId: 'c1', sessionId: 's1', candidates: [{ id: 'cand1', title: 'Rule A', candidate_kind: 'constraint' }] }],
        pendingChanges: [{ change_id: 'chg1', entry: 'entries/rule-a', scope: 'project', op: 'update', state: 'pending' }],
        conflicts: [{ conflict_id: 'conf1', left_id: 'candidate:c1:cand1', right_id: 'entries/rule-a', relation: 'conflict', status: 'open' }],
        reminders: [
          { id: 'r1', kind: 'closeout_candidate', host: 'agy', session_id: 's1', summary: 'Closeout summary' },
          { id: 'r2', kind: 'evolve_signal', host: 'agy', session_id: 's2', summary: 'Skill defect signal' },
        ],
      };
      state.data.triage = triageData;

      // 1. Unified default selection selects knowledge scopes and leaves evolve_signal unchecked by default
      openTriageCompositeLaunchModal(triageData, 'default');
      const defaultSelected = state.agentLaunch.scopeOptions.filter((o) => o.selected).map((o) => o.id);
      const defaultPrompt = state.agentLaunch.prompt;
      const defaultModalHtml = String(document.getElementById('agent-launch-body').innerHTML);

      // 2. Narrowing to closeout reminders alone produces dedicated closeout prompt without /workflow-evolve
      state.agentLaunch.scopeOptions.forEach((o) => { o.selected = o.id === 'reminders_closeout'; });
      recomputeLaunchScopePrompt();
      const closeoutOnlyPrompt = state.agentLaunch.prompt;

      // 3. Clearing all scopes empties prompt and warns user
      state.agentLaunch.scopeOptions.forEach((o) => { o.selected = false; });
      recomputeLaunchScopePrompt();
      renderLaunchAgentModal();
      const emptyScopeHtml = String(document.getElementById('agent-launch-body').innerHTML);

      // 4. Telemetry multi-scope composer combines lint + zero_hits + freshness
      openTelemetryCurateLaunchModal({
        lint: { summary: { p0: 1, p1: 0, p2: 0 }, findings: [{ severity: 'P0', category: 'stale', message: 'Stale rule' }] },
        analytics: { queries: { top_queries: [{ query: 'missing-topic', count: 3, zero_hits: 3 }] } },
        conflicts: [],
      }, 'all');
      const telSelected = state.agentLaunch.scopeOptions.filter((o) => o.selected).map((o) => o.id);
      const telPrompt = state.agentLaunch.prompt;

      // 5. Cmd+K empty state lists quick Skill actions with live triage badge, and keyword filter matches Notion export
      state.cmdBar.query = '';
      renderCommandBarList();
      const cmdEmptyHtml = String(document.getElementById('cmd-list').innerHTML);
      state.cmdBar.query = 'notion';
      state.cmdBar.kbHits = [];
      state.cmdBar.codeHits = [];
      renderCommandBarList();
      const cmdNotionHtml = String(document.getElementById('cmd-list').innerHTML);
      selectCmdItem(0);
      const exportScopeIds = state.agentLaunch.scopeOptions.map((o) => o.id);
      const exportPrompt = state.agentLaunch.prompt;

      return {
        defaultSelected,
        defaultPrompt,
        defaultModalHtml,
        closeoutOnlyPrompt,
        emptyScopeHtml,
        telSelected,
        telPrompt,
        cmdEmptyHtml,
        cmdNotionHtml,
        exportScopeIds,
        exportPrompt,
      };
    })()`,
    ctx,
  ) as {
    defaultSelected: string[]
    defaultPrompt: string
    defaultModalHtml: string
    closeoutOnlyPrompt: string
    emptyScopeHtml: string
    telSelected: string[]
    telPrompt: string
    cmdEmptyHtml: string
    cmdNotionHtml: string
    exportScopeIds: string[]
    exportPrompt: string
  }

  assert.deepEqual(Array.from(res.defaultSelected), ['candidates', 'conflicts', 'changes', 'reminders_closeout'], 'unified triage should pre-select knowledge scopes while keeping evolve_signal opt-in')
  assert.ok(res.defaultPrompt.includes('ew-knowledge + ew-knowledge-curate') && res.defaultPrompt.includes('收尾候选提醒') && res.defaultPrompt.includes('知识冲突裁决'), 'multi-scope prompt should compose ordered governance stages')
  assert.ok(res.defaultPrompt.includes('.evolve/tmp/') && res.defaultPrompt.includes('.tmp-*'), 'triage composite prompt should include workspace scratch guardrail')
  assert.ok(res.defaultModalHtml.includes('data-launch-scope-id="reminders_evolve"') && res.defaultModalHtml.includes('id="agent-launch-scope-all"'), 'launch modal should render interactive scope chips and select-all action')
  assert.ok(res.closeoutOnlyPrompt.includes('closeout_candidate') && !res.closeoutOnlyPrompt.includes('/workflow-evolve'), 'closeout-only reminder scope should omit /workflow-evolve')
  assert.ok(res.emptyScopeHtml.includes('agent-scope-empty') && res.emptyScopeHtml.includes('id="agent-launch-submit" disabled'), 'deselecting all scopes should show warning and disable launch button')
  assert.deepEqual(Array.from(res.telSelected), ['lint', 'zero_hits', 'freshness'], 'telemetry curate should pre-select lint, zero_hits, and freshness')
  assert.ok(res.telPrompt.includes('ew-knowledge-curate') && res.telPrompt.includes('Lint 健康告警') && res.telPrompt.includes('零命中查询热点') && !res.telPrompt.includes('missing-topic') && !res.telPrompt.includes('Stale rule'), 'telemetry composite prompt should define selected scope areas without dumping stale finding/query snapshots')
  assert.ok(res.telPrompt.includes('.evolve/tmp/') && res.telPrompt.includes('.tmp-*'), 'telemetry composite prompt should include workspace scratch guardrail')
  assert.ok(res.cmdEmptyHtml.includes('data-cmd-action="quick-triage-all"') && res.cmdEmptyHtml.includes('data-cmd-action="quick-kb-export"'), 'Cmd+K empty state should render quick Skill actions')
  assert.ok(res.cmdNotionHtml.includes('data-cmd-action="quick-kb-export"') && !res.cmdNotionHtml.includes('data-cmd-action="quick-openviking"'), 'Cmd+K query should filter quick Skill actions by keywords')
  assert.deepEqual(Array.from(res.exportScopeIds), ['notion', 'local_bundle', 'custom_exporter'], 'selecting Notion export from Cmd+K should open multi-scope export launch modal')
  assert.ok(res.exportPrompt.includes('ew-knowledge-curate') && res.exportPrompt.includes('Notion 增量同步') && !res.exportPrompt.includes('--target notion --dry-run'), 'export modal prompt should pass skill and selected export scope without hardcoding CLI flags')

  // P1 check: ensure hover pointerenter auto-open is removed from skill action menus
  const agentLaunchSrc = readFileSync(resolve(repoRoot, 'src/panel/core/agent-launch.js'), 'utf8')
  const triageSrc = readFileSync(resolve(repoRoot, 'src/panel/tabs/triage.js'), 'utf8')
  assert.equal(agentLaunchSrc.includes('pointerenter'), false, 'skill menus should not auto-open on hover pointerenter')
  assert.equal(triageSrc.includes('pointerenter'), false, 'triage conflict menu should not auto-open on hover pointerenter')
})

test('renderTriageTab separates pending/done closeout jobs and provides status filter toggle', async () => {
  const vm = await import('node:vm')
  const makeStubEl = () => ({
    innerHTML: '',
    value: '',
    checked: false,
    disabled: false,
    hidden: false,
    textContent: '',
    dataset: {} as Record<string, string>,
    style: {} as Record<string, string>,
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    addEventListener() {},
    querySelectorAll: () => [],
    querySelector: () => null,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }),
  })
  const domStub = makeStubEl()
  const ctx = {
    window: {
      orca: { locale: 'zh-CN', plugin: { request: async () => ({}), on() {} } },
      innerWidth: 1200,
      innerHeight: 800,
      addEventListener() {},
    },
    document: {
      documentElement: { lang: 'zh-CN' },
      activeElement: null,
      getElementById: () => domStub,
      querySelectorAll: () => [],
      createElement: () => makeStubEl(),
      addEventListener() {},
    },
    navigator: { language: 'zh-CN' },
    requestAnimationFrame: (fn: () => void) => fn(),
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
    'src/panel/core/activity.js',
    'src/panel/core/agent-launch.js',
    'src/panel/tabs/triage.js',
  ]
  const combined = files.map((f) => readFileSync(resolve(repoRoot, f), 'utf8')).join('\n;\n')
  const body = makeStubEl()
  const result = vm.runInNewContext(
    `(function(body) {
      ${combined}
      function loadActiveTab() {}
      function renderBody() {}
      function renderTabs() {}
      function refreshAll() {}
      function loadActivityTasks() {}
      function renderHeader() {}
      state.status = { state: 'connected', version: '0.12.0', apiVersion: 1, capabilities: ['triage', 'kb'], workspace: { path: '/repo' } };

      // Case 1: Mixed pending + done closeouts
      const mixedData = {
        pendingChanges: [],
        conflicts: [],
        reminders: [],
        unharvested: [],
        hookJobs: [],
        harvests: [],
        closeoutJobs: [
          { receipt_id: 'r-done-1', session_id: 'sess-done-1', state: 'done', attempts: 2 },
          { receipt_id: 'r-pend-1', session_id: 'sess-pend-1', state: 'pending', attempts: 1 },
          { receipt_id: 'r-fail-1', session_id: 'sess-fail-1', state: 'failed', attempts: 3, last_error: 'timeout' },
        ],
      };
      state.data.triage = mixedData;
      const activeJobs = getActiveCloseoutJobs();

      state.triageFilter = 'all';
      state.closeoutFilter = 'pending';
      renderTriageTab(body, mixedData, { pendingChanges: 0, unharvestedSessions: 0, pendingCloseouts: 2, openConflicts: 0, openReminders: 0 });
      const mixedPendingHtml = String(body.innerHTML);

      state.closeoutFilter = 'done';
      renderTriageTab(body, mixedData, { pendingChanges: 0, unharvestedSessions: 0, pendingCloseouts: 2, openConflicts: 0, openReminders: 0 });
      const mixedDoneHtml = String(body.innerHTML);

      state.closeoutFilter = 'all';
      renderTriageTab(body, mixedData, { pendingChanges: 0, unharvestedSessions: 0, pendingCloseouts: 2, openConflicts: 0, openReminders: 0 });
      const mixedAllHtml = String(body.innerHTML);

      // Case 2: Only completed closeouts (0 pending)
      const doneOnlyData = {
        pendingChanges: [],
        conflicts: [],
        reminders: [],
        unharvested: [],
        hookJobs: [],
        harvests: [],
        closeoutJobs: [
          { receipt_id: 'r-done-a', session_id: 'sess-done-a', state: 'done', attempts: 1 },
          { receipt_id: 'r-done-b', session_id: 'sess-done-b', state: 'done', attempts: 2 },
        ],
      };
      state.triageFilter = 'all';
      state.closeoutFilter = 'pending';
      renderTriageTab(body, doneOnlyData, { pendingChanges: 0, unharvestedSessions: 0, pendingCloseouts: 0, openConflicts: 0, openReminders: 0 });
      const doneOnlyAllTabHtml = String(body.innerHTML);

      state.triageFilter = 'ops';
      renderTriageTab(body, doneOnlyData, { pendingChanges: 0, unharvestedSessions: 0, pendingCloseouts: 0, openConflicts: 0, openReminders: 0 });
      const doneOnlyOpsPendingHtml = String(body.innerHTML);

      state.closeoutFilter = 'done';
      renderTriageTab(body, doneOnlyData, { pendingChanges: 0, unharvestedSessions: 0, pendingCloseouts: 0, openConflicts: 0, openReminders: 0 });
      const doneOnlyOpsDoneHtml = String(body.innerHTML);

      return {
        activeJobIds: activeJobs.map((j) => j.session_id),
        mixedPendingHtml,
        mixedDoneHtml,
        mixedAllHtml,
        doneOnlyAllTabHtml,
        doneOnlyOpsPendingHtml,
        doneOnlyOpsDoneHtml,
      };
    })`,
    ctx,
  )(body) as {
    activeJobIds: string[]
    mixedPendingHtml: string
    mixedDoneHtml: string
    mixedAllHtml: string
    doneOnlyAllTabHtml: string
    doneOnlyOpsPendingHtml: string
    doneOnlyOpsDoneHtml: string
  }

  assert.deepEqual(Array.from(result.activeJobIds), ['sess-pend-1', 'sess-fail-1'], 'getActiveCloseoutJobs should exclude completed jobs')

  // Mixed pending + done
  assert.ok(result.mixedPendingHtml.includes('全部 (2)'), 'totalPending should count only pending/failed closeouts, excluding done')
  assert.ok(result.mixedPendingHtml.includes('提醒/作业 (2/3)'), 'ops chip should show pending/total when completed closeouts exist')
  assert.ok(result.mixedPendingHtml.includes('data-closeout-filter="pending"') && result.mixedPendingHtml.includes('未完成 (2)'), 'closeout section should render pending filter chip')
  assert.ok(result.mixedPendingHtml.includes('data-closeout-filter="done"') && result.mixedPendingHtml.includes('已完成 (1)'), 'closeout section should render done filter chip')
  assert.ok(result.mixedPendingHtml.includes('sess-pend-1') && result.mixedPendingHtml.includes('sess-fail-1'), 'default pending filter should display unfinished closeouts')
  assert.equal(result.mixedPendingHtml.includes('sess-done-1'), false, 'default pending filter should hide done closeouts')

  assert.ok(result.mixedDoneHtml.includes('sess-done-1'), 'done filter should display completed closeouts')
  assert.equal(result.mixedDoneHtml.includes('sess-pend-1'), false, 'done filter should hide pending closeouts')

  assert.ok(result.mixedAllHtml.includes('sess-pend-1') && result.mixedAllHtml.includes('sess-done-1'), 'all filter should display both pending and completed closeouts')

  // Done-only closeouts
  assert.ok(result.doneOnlyAllTabHtml.includes('全部 (0)'), 'done-only closeouts should contribute 0 to totalPending')
  assert.ok(result.doneOnlyAllTabHtml.includes('提醒/作业 (0/2)'), 'ops chip should indicate 2 completed closeouts are available under Ops')
  assert.equal(result.doneOnlyAllTabHtml.includes('data-triage-sec="closeouts"'), false, 'default All tab should hide completed-only closeout queue card')

  assert.ok(result.doneOnlyOpsPendingHtml.includes('data-triage-sec="closeouts"'), 'Ops tab should show closeout card so completed history remains accessible')
  assert.ok(result.doneOnlyOpsPendingHtml.includes('id="btn-harvest-pending" disabled'), 'Harvest All button should be disabled when 0 pending closeouts exist')
  assert.equal(result.doneOnlyOpsPendingHtml.includes('sess-done-a'), false, 'Ops tab with default pending filter should not show completed rows until switched')
  assert.ok(result.doneOnlyOpsPendingHtml.includes('可切换到「已完成」查看 2 条历史记录'), 'Ops tab pending empty state should hint switching to Completed')

  assert.ok(result.doneOnlyOpsDoneHtml.includes('sess-done-a') && result.doneOnlyOpsDoneHtml.includes('sess-done-b'), 'switching to Completed in Ops tab should display completed closeouts')
})

test('resolveWorkspaceProjectName and formatWorkspaceLabel avoid duplicate branch/name labels', () => {
  assert.equal(
    main.resolveWorkspaceProjectName({
      kind: 'worktree',
      project: 'evolve-orca',
      name: 'main',
      branch: 'main',
      path: 'C:\\Users\\demo\\evolve-orca',
    }),
    'evolve-orca',
  )
  assert.equal(
    main.resolveWorkspaceProjectName({
      kind: 'worktree',
      project: null,
      projectId: 'proj-1',
      projectNameFromList: 'risk-management-back',
      name: 'fix/sync-apply',
      branch: 'fix/sync-apply',
      path: 'E:/work/wt-1',
    }),
    'risk-management-back',
  )
  assert.equal(
    main.resolveWorkspaceProjectName({
      kind: 'worktree',
      project: null,
      projectId: 'git:10.109.2.190/org/risk-management-back.git',
      name: 'main',
      branch: 'main',
      path: 'E:/work/main',
    }),
    'risk-management-back',
  )
  assert.equal(
    main.resolveWorkspaceProjectName({
      kind: 'worktree',
      project: null,
      projectId: null,
      name: 'main',
      branch: 'main',
      path: 'C:\\Users\\demo\\evolve-orca\\',
    }),
    'evolve-orca',
  )
  assert.equal(
    main.resolveWorkspaceProjectName({
      kind: 'folder',
      project: null,
      name: 'scratch-notes',
      branch: null,
      path: 'C:\\Users\\demo\\scratch-notes',
    }),
    'scratch-notes',
  )

  assert.equal(
    main.formatWorkspaceLabel({
      kind: 'worktree',
      project: 'evolve-orca',
      name: 'main',
      branch: 'main',
      path: 'C:\\Users\\demo\\evolve-orca',
    }),
    'evolve-orca · main',
  )
  assert.equal(
    main.formatWorkspaceLabel({
      kind: 'worktree',
      project: 'evolve-orca',
      name: '头部优化',
      branch: 'feat/header',
      path: 'C:\\Users\\demo\\evolve-orca-wt',
    }),
    'evolve-orca / 头部优化',
  )
  assert.equal(
    main.formatWorkspaceLabel({
      kind: 'folder',
      project: null,
      name: 'scratch-notes',
      branch: null,
      path: 'C:\\Users\\demo\\scratch-notes',
    }),
    'scratch-notes',
  )
})

test('resolveFocusedWorkspace populates project from workspace.list or project.list fallback', async () => {
  const host = mockHost({
    results: {
      'workspace.readContext': {
        workspaceId: 'ws-main',
        branch: 'main',
        displayName: 'main',
        terminals: [],
      },
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-main',
            kind: 'worktree',
            name: 'main',
            project: null,
            projectId: 'proj-evolve',
            path: '/srv/evolve-orca',
            branch: 'main',
            hostId: 'ssh:dev-box',
          },
        ],
        truncated: false,
      },
      'project.list': {
        projects: [
          {
            id: 'proj-evolve',
            name: 'evolve-orca',
            kind: 'git',
            hostId: 'ssh:dev-box',
            path: '/srv/evolve-orca',
          },
        ],
        truncated: false,
      },
      'statusBar.update': { ok: true },
    },
  })

  const worker = await mountWorker(main, { host })
  const status = await worker.request('panel.status')
  assert.equal(status.workspace.project, 'evolve-orca')
  assert.equal(status.workspace.name, 'main')
  assert.equal(status.workspace.branch, 'main')
  assert.equal(status.workspace.kind, 'worktree')

  const refreshTooltip = await worker.command('evolve.refreshStatus')
  assert.match(String(refreshTooltip), /evolve-orca · main/)
  assert.doesNotMatch(String(refreshTooltip), /\(main\)/)
  await worker.deactivate()
})

test('panel header deduplicates worktree/branch main and formats renamed worktree & tooltip', async () => {
  const vm = await import('node:vm')
  const makeEl = () => ({
    textContent: '',
    className: '',
    hidden: false,
    disabled: false,
    dataset: {} as Record<string, string>,
    style: {} as Record<string, string>,
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false } },
    setAttribute() {},
    removeAttribute() {},
    addEventListener() {},
    querySelector() { return null },
    querySelectorAll() { return [] },
    getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 } },
  })
  const elements: Record<string, ReturnType<typeof makeEl>> = {
    'status-dot': makeEl(),
    'ws-meta': makeEl(),
    'ws-name': makeEl(),
    'ws-worktree': makeEl(),
    'ws-branch': makeEl(),
    'btn-refresh': makeEl(),
    'floating-tooltip': makeEl(),
  }
  const mainSrc = readFileSync(resolve(repoRoot, 'src/panel/main.js'), 'utf8')
  const headerSliceStart = mainSrc.indexOf('function extractWsPathBasename(')
  const headerSliceEnd = mainSrc.indexOf('function renderTabs(')
  assert.ok(headerSliceStart !== -1 && headerSliceEnd > headerSliceStart, 'main.js must contain header formatting helpers')

  const ctx = {
    document: {
      getElementById: (id: string) => elements[id] || null,
      addEventListener() {},
      documentElement: { lang: 'zh-CN' },
    },
    window: { addEventListener() {} },
    requestAnimationFrame: (fn: () => void) => fn(),
    state: { lang: 'zh-CN', refreshing: false, refreshFeedback: null, status: null as unknown },
    tr: (zh: string, _en: string) => zh,
    $: (id: string) => elements[id] || null,
    renderRefreshButton() {},
    activeTooltipTarget: null,
    tooltipEl: elements['floating-tooltip'],
  }

  const out = vm.runInNewContext(
    `(function() {
      ${mainSrc.slice(headerSliceStart, headerSliceEnd)}

      // 1. Default main worktree: project=evolve-orca, name=main, branch=main -> evolve-orca [main]
      state.status = {
        state: 'connected',
        version: '0.12.0',
        workspace: { kind: 'worktree', project: 'evolve-orca', name: 'main', branch: 'main', path: 'C:/repo/evolve-orca' },
      };
      renderHeader();
      const defaultMain = {
        name: $('ws-name').textContent,
        sub: $('ws-worktree').textContent,
        subHidden: $('ws-worktree').hidden,
        branch: $('ws-branch').textContent,
        branchHidden: $('ws-branch').hidden,
        tip: $('ws-meta').dataset.tip,
      };

      // 2. Renamed worktree: project=evolve-orca, name=头部优化, branch=feat/header
      state.status = {
        state: 'connected',
        version: '0.12.0',
        workspace: { kind: 'worktree', project: 'evolve-orca', name: '头部优化', branch: 'feat/header', path: 'C:/repo/evolve-orca-wt' },
      };
      renderHeader();
      const renamedWt = {
        name: $('ws-name').textContent,
        sub: $('ws-worktree').textContent,
        subHidden: $('ws-worktree').hidden,
        branch: $('ws-branch').textContent,
        branchHidden: $('ws-branch').hidden,
        tip: $('ws-meta').dataset.tip,
      };

      // 3. Plain folder workspace: no branch pill
      state.status = {
        state: 'connected',
        version: '0.12.0',
        workspace: { kind: 'folder', project: null, name: 'my-notes', branch: null, path: 'C:/notes/my-notes' },
      };
      renderHeader();
      const folderWs = {
        name: $('ws-name').textContent,
        subHidden: $('ws-worktree').hidden,
        branchHidden: $('ws-branch').hidden,
        tip: $('ws-meta').dataset.tip,
      };

      // 4. Extreme fallback: no project, no path, name===branch==='main' -> never duplicate [main]
      state.status = {
        state: 'connected',
        version: null,
        workspace: { project: null, name: 'main', branch: 'main', path: null },
      };
      renderHeader();
      const extremeFallback = {
        name: $('ws-name').textContent,
        subHidden: $('ws-worktree').hidden,
        branchHidden: $('ws-branch').hidden,
      };

      return { defaultMain, renamedWt, folderWs, extremeFallback };
    })()`,
    ctx,
  ) as {
    defaultMain: { name: string; sub: string; subHidden: boolean; branch: string; branchHidden: boolean; tip: string }
    renamedWt: { name: string; sub: string; subHidden: boolean; branch: string; branchHidden: boolean; tip: string }
    folderWs: { name: string; subHidden: boolean; branchHidden: boolean; tip: string }
    extremeFallback: { name: string; subHidden: boolean; branchHidden: boolean }
  }

  assert.equal(out.defaultMain.name, 'evolve-orca')
  assert.equal(out.defaultMain.subHidden, true)
  assert.equal(out.defaultMain.branch, 'main')
  assert.equal(out.defaultMain.branchHidden, false)
  assert.match(out.defaultMain.tip, /项目: evolve-orca/)
  assert.match(out.defaultMain.tip, /分支: main/)
  assert.match(out.defaultMain.tip, /路径: C:\/repo\/evolve-orca/)
  assert.match(out.defaultMain.tip, /已连接 · Evolve 0\.12\.0/)

  assert.equal(out.renamedWt.name, 'evolve-orca')
  assert.equal(out.renamedWt.sub, '/ 头部优化')
  assert.equal(out.renamedWt.subHidden, false)
  assert.equal(out.renamedWt.branch, 'feat/header')
  assert.equal(out.renamedWt.branchHidden, false)
  assert.match(out.renamedWt.tip, /工作区: 头部优化/)

  assert.equal(out.folderWs.name, 'my-notes')
  assert.equal(out.folderWs.subHidden, true)
  assert.equal(out.folderWs.branchHidden, true)

  assert.equal(out.extremeFallback.name, 'main')
  assert.equal(out.extremeFallback.subHidden, true)
  assert.equal(out.extremeFallback.branchHidden, true)
})

test('panel enforces commit-only primary buttons and L2-AI sparkle styling across tabs', () => {
  const html = readFileSync(resolve(repoRoot, 'panel.html'), 'utf8')
  const css = readFileSync(resolve(repoRoot, 'src/panel/styles/base.css'), 'utf8')
  const agentLaunch = readFileSync(resolve(repoRoot, 'src/panel/core/agent-launch.js'), 'utf8')
  const telemetry = readFileSync(resolve(repoRoot, 'src/panel/tabs/telemetry.js'), 'utf8')
  const triage = readFileSync(resolve(repoRoot, 'src/panel/tabs/triage.js'), 'utf8')
  const doctor = readFileSync(resolve(repoRoot, 'src/panel/tabs/doctor.js'), 'utf8')
  const kb = readFileSync(resolve(repoRoot, 'src/panel/tabs/kb.js'), 'utf8')
  const sessions = readFileSync(resolve(repoRoot, 'src/panel/tabs/sessions.js'), 'utf8')

  assert.match(css, /\.btn\.ai\s*\{/, 'base.css must define .btn.ai tier')
  assert.match(css, /\.ai-spark\s*\{/, 'base.css must define .ai-spark icon style')
  assert.match(agentLaunch, /class="ai-spark"[^>]*>✦<\/span>/, 'AI skill launchers must render ✦ sparkle indicator')
  assert.match(html, /\.btn\.ai\s*\{/, 'built panel.html must include .btn.ai CSS rule')

  // Browse-mode action buttons should not use white .primary
  assert.doesNotMatch(telemetry, /id="btn-sync-lint" class="btn[^"]*primary/, 'Run Lint & Sync should be L2 secondary, not primary')
  assert.doesNotMatch(telemetry, /id="btn-consolidate-run" class="btn[^"]*primary/, 'Consolidate card action should be L2 secondary, not primary')
  assert.match(telemetry, /id="btn-consolidate-dry" class="btn sm ghost"/, 'Dry-run preview should be L3 ghost')
  assert.doesNotMatch(triage, /class="btn[^"]*primary[^"]*"[^>]*id="btn-harvest-pending"/, 'Harvest All header button should be L2 secondary')
  assert.match(triage, /class="btn sm ok"[^>]*data-apply-change=/, 'Apply Wiki change row action should use semantic .ok')
  assert.doesNotMatch(doctor, /class="btn[^"]*primary[^"]*"[^>]*id="btn-model-form-toggle"/, 'Configure/Close form toggle must not use primary')
  assert.doesNotMatch(doctor, /class="btn[^"]*primary[^"]*"[^>]*id="btn-skill-validate"/, 'Validate All card action should be L2 secondary')
  assert.doesNotMatch(kb, /id:\s*'kb-curate'[\s\S]{0,200}?variant:\s*'primary'/, 'KB Curate skill action should use default L2-AI, not white primary')
  assert.doesNotMatch(sessions, /id:\s*'wf-resume'[\s\S]{0,200}?variant:\s*'primary'/, 'Workflow Resume skill action should use default L2-AI, not white primary')
})

test('unified custom select, checkbox, and floating-tooltip system covers all panel sources without native title tooltips', async () => {
  const html = readFileSync(resolve(repoRoot, 'panel.html'), 'utf8')
  const compCss = readFileSync(resolve(repoRoot, 'src/panel/styles/components.css'), 'utf8')
  const stateJs = readFileSync(resolve(repoRoot, 'src/panel/core/state.js'), 'utf8')
  const controlsJs = readFileSync(resolve(repoRoot, 'src/panel/core/controls.js'), 'utf8')

  assert.match(compCss, /\.ui-select-popover\s*\{/, 'components.css must style custom select popover')
  assert.match(compCss, /input\[type="checkbox"\]\s*\{/, 'components.css must style native checkboxes uniformly')
  assert.match(compCss, /\.check-label\s*\{/, 'components.css must define unified .check-label')
  assert.match(controlsJs, /function enhanceCustomSelects\(/, 'controls.js must implement enhanceCustomSelects')
  assert.match(html, /function enhanceCustomSelects\(/, 'built panel.html must include controls.js custom select enhancer')
  assert.match(stateJs, /function isTooltipSuppressedFor\(/, 'state.js must suppress tooltips on open dropdown triggers')

  const { SCRIPT_FILES } = await import(pathToFileURL(resolve(repoRoot, 'scripts/build-panel.mjs')).href)
  const panelSources = ['src/panel/template.html', ...SCRIPT_FILES]
  for (const rel of panelSources) {
    const src = readFileSync(resolve(repoRoot, rel), 'utf8')
    assert.doesNotMatch(src, /\btitle="/, `${rel} must use styled data-tip instead of native browser title="" tooltips`)
  }

  for (const id of [
    'id="btn-cmdk"',
    'id="btn-refresh"',
    'id="btn-consolidate-dry"',
    'id="btn-consolidate-run"',
    'id="btn-cg-sync"',
    'id="btn-cg-build"',
    'id="btn-skill-validate"',
    'id="btn-llm-probe"',
    'id="btn-wf-complete"',
    'id="btn-new-episodic"',
    'id="btn-new-wiki"',
  ]) {
    const idx = html.indexOf(id)
    assert.ok(idx !== -1, `panel.html should contain ${id}`)
    const snippet = html.slice(Math.max(0, idx - 60), idx + 280)
    assert.match(snippet, /data-tip=/, `${id} should provide a floating data-tip explanation`)
  }
})

test('renderDoctorTab renders collapsible cards with expand/collapse-all in both env and skills views', async () => {
  const vm = await import('node:vm')
  const makeStubEl = () => ({
    innerHTML: '',
    textContent: '',
    value: '',
    hidden: false,
    disabled: false,
    dataset: {} as Record<string, string>,
    style: {} as Record<string, string>,
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false } },
    setAttribute() {},
    removeAttribute() {},
    addEventListener() {},
    querySelector() { return null },
    querySelectorAll() { return [] },
    getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 } },
  })
  const ctx = {
    document: {
      getElementById: () => makeStubEl(),
      addEventListener() {},
      documentElement: { lang: 'zh-CN' },
    },
    window: { addEventListener() {}, orca: {} },
    requestAnimationFrame: (fn: () => void) => fn(),
    setTimeout,
    clearTimeout,
    URLSearchParams,
    Map,
    Set,
    Array,
    Object,
    Date,
    Number,
    String,
    Boolean,
    Math,
    JSON,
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
    'src/panel/core/agent-launch.js',
    'src/panel/tabs/doctor.js',
  ]
  const combined = files.map((f) => readFileSync(resolve(repoRoot, f), 'utf8')).join('\n;\n')
  const body = makeStubEl()
  const out = vm.runInNewContext(
    `(function(body) {
      ${combined}
      function renderBody() {}
      function renderTabs() {}
      function refreshAll() {}
      function loadSkillGovernance() {}
      function setUiLanguage() {}
      state.status = {
        state: 'connected',
        version: '0.12.0',
        apiVersion: 1,
        capabilities: ['triage', 'kb', 'doctor'],
        workspace: { path: 'C:/repo/evolve-orca' },
      };
      const sampleDoctor = {
        storage: { mode: 'evolve', hasEvolveDir: true, hasWiki: true, hasMemoryDb: true },
        model: { model: 'gpt-4o-mini', modelConfigured: true, apiKeyConfigured: true },
        hooks: [{ host: 'codex', configuration_current: true, scopes: [] }],
        backlog: { unharvestedSessions: 0, pendingCloseouts: 0, openReminders: 0 },
      };
      state.doctorSection = 'env';
      renderDoctorTab(body, sampleDoctor);
      const envHtml = String(body.innerHTML);

      state.doctorSection = 'skills';
      state.skillStatus = { bundle_version: '0.12.0', targets: [{ skills: [{ name: 'ew-knowledge', status: 'up_to_date' }] }] };
      renderDoctorTab(body, sampleDoctor);
      const skillsHtml = String(body.innerHTML);

      return { envHtml, skillsHtml };
    })`,
    ctx,
  )(body) as { envHtml: string; skillsHtml: string }

  assert.ok(out.envHtml.includes('id="btn-doctor-toggle-all"'), 'env view should render Collapse/Expand All button')
  assert.ok(out.envHtml.includes('data-doc-sec="connection"') && out.envHtml.includes('data-doc-toggle-sec="connection"'), 'connection card should be collapsible')
  assert.ok(out.envHtml.includes('id="doctor-feature-support-card"') && out.envHtml.includes('data-doc-sec="features"'), 'features card should keep id and be collapsible')
  assert.ok(out.envHtml.includes('data-doc-sec="model"') && out.envHtml.includes('data-doc-sec="storage"'), 'model and storage cards should be collapsible')
  assert.ok(out.envHtml.includes('class="card cg-mod collapsed" data-doc-sec="rawJson"'), 'rawJson card should start collapsed by default')
  assert.ok(out.envHtml.includes('class="kv-list"'), 'connection card should use compact kv-list layout')

  assert.ok(out.skillsHtml.includes('id="btn-doctor-toggle-all"'), 'skills view should render Collapse/Expand All button')
  assert.ok(out.skillsHtml.includes('data-doc-sec="skillAssets"') && out.skillsHtml.includes('data-doc-sec="skillLinks"') && out.skillsHtml.includes('data-doc-sec="skillValidate"'), 'all 3 skill cards should be collapsible')
  assert.doesNotMatch(out.skillsHtml, /class="btn sm primary"[^>]*data-skill-launch="doctor-skill-evolve"/, 'Skill Evolve button should use L2-AI instead of white primary')
})

test('skill-update allowlist args and single-line skill rows with conflict confirmation work cleanly', async () => {
  assert.deepEqual(main.buildCliActionArgs({ action: 'skill-update' }, '/repo'), [
    'skill',
    'update',
    '--scope',
    'project',
    '--root',
    '/repo',
    '--format',
    'json',
  ])
  assert.deepEqual(main.buildCliActionArgs({ action: 'skill-update', scope: 'user', force: true }, '/repo'), [
    'skill',
    'update',
    '--scope',
    'user',
    '--root',
    '/repo',
    '--format',
    'json',
    '--force',
  ])
  assert.throws(
    () => main.buildCliActionArgs({ action: 'skill-update', scope: 'evil' as 'project' }, '/repo'),
    /Invalid skill-update scope/,
  )

  const vm = await import('node:vm')
  const makeStubEl = () => ({
    innerHTML: '',
    textContent: '',
    value: '',
    hidden: false,
    disabled: false,
    dataset: {} as Record<string, string>,
    style: {} as Record<string, string>,
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false } },
    setAttribute() {},
    removeAttribute() {},
    addEventListener() {},
    querySelector() { return null },
    querySelectorAll() { return [] },
    getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 } },
  })
  const ctx = {
    document: {
      getElementById: () => makeStubEl(),
      addEventListener() {},
      documentElement: { lang: 'zh-CN' },
    },
    window: { addEventListener() {}, orca: {} },
    requestAnimationFrame: (fn: () => void) => fn(),
    setTimeout,
    clearTimeout,
    URLSearchParams,
    Map,
    Set,
    Array,
    Object,
    Date,
    Number,
    String,
    Boolean,
    Math,
    JSON,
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
    'src/panel/core/agent-launch.js',
    'src/panel/tabs/doctor.js',
  ]
  const combined = files.map((f) => readFileSync(resolve(repoRoot, f), 'utf8')).join('\n;\n')
  const body = makeStubEl()
  const res = vm.runInNewContext(
    `(function(body) {
      ${combined}
      function renderBody() {}
      function renderTabs() {}
      function refreshAll() {}
      function loadSkillGovernance() {}
      function setUiLanguage() {}
      state.status = { state: 'connected', version: '0.12.0', apiVersion: 1, capabilities: ['doctor'], workspace: { path: '/repo' } };
      state.doctorSection = 'skills';
      state.skillStatus = {
        bundle_version: '0.12.0',
        targets: [{
          host: 'evolve',
          summary: { up_to_date: 1, outdated: 1, locally_modified: 1 },
          skills: [
            { name: 'ew-knowledge', status: 'up_to_date', installed_version: '0.4.0', bundle_version: '0.4.0' },
            { name: 'ew-orchestrate', status: 'outdated', installed_version: '0.7.0', bundle_version: '0.8.0' },
            { name: 'ew-impeccable', status: 'locally_modified', installed_version: '4.9.2', bundle_version: '4.9.2' },
          ],
        }],
      };
      state.skillUpdateConfirm = true;
      state.skillUpdateResult = {
        upgraded: ['ew-orchestrate'],
        installed: [],
        kept: ['ew-knowledge'],
        preserved: ['ew-impeccable'],
        pruned: [],
        warnings: ['Preserved locally modified skill ew-impeccable (re-run with --force to overwrite)'],
      };
      renderDoctorTab(body, {});
      return String(body.innerHTML);
    })`,
    ctx,
  )(body) as string

  assert.ok(res.includes('class="row-item skill-row"'), 'skill rows should use single-line compact .skill-row')
  assert.ok(res.includes('v0.7.0 → v0.8.0'), 'outdated skill should display inline version upgrade arrow')
  assert.ok(res.includes('id="btn-skill-update"'), 'Skill Governance should include Update Skills button')
  assert.ok(res.includes('更新 Skill (1)'), 'Update button should show outdated count when updates exist')
  assert.ok(res.includes('id="skill-update-confirm-box"') && res.includes('id="btn-skill-update-safe"') && res.includes('id="btn-skill-update-force"'), 'pre-flight conflict box should offer safe update and force overwrite')
  assert.ok(res.includes('id="skill-update-conflict-box"') && res.includes('data-skill-launch="doctor-skill-merge-conflict"'), 'post-update conflict box should list preserved skills and offer Agent merge')
})

test('sessions tab prioritizes active/blocked sessions above completed and doctor exporters offers jump-to-export', async () => {
  const vm = await import('node:vm')
  const makeStubEl = () => ({
    innerHTML: '',
    textContent: '',
    value: '',
    hidden: false,
    disabled: false,
    dataset: {} as Record<string, string>,
    style: {} as Record<string, string>,
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false } },
    setAttribute() {},
    removeAttribute() {},
    addEventListener() {},
    querySelector() { return null },
    querySelectorAll() { return [] },
    getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 } },
  })
  const ctx = {
    document: {
      getElementById: () => makeStubEl(),
      addEventListener() {},
      documentElement: { lang: 'zh-CN' },
    },
    window: { addEventListener() {}, orca: {} },
    requestAnimationFrame: (fn: () => void) => fn(),
    setTimeout,
    clearTimeout,
    URLSearchParams,
    Map,
    Set,
    Array,
    Object,
    Date,
    Number,
    String,
    Boolean,
    Math,
    JSON,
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
    'src/panel/core/agent-launch.js',
    'src/panel/tabs/sessions.js',
    'src/panel/tabs/doctor.js',
  ]
  const combined = files.map((f) => readFileSync(resolve(repoRoot, f), 'utf8')).join('\n;\n')
  const body = makeStubEl()
  const out = vm.runInNewContext(
    `(function(body) {
      ${combined}
      function renderBody() {}
      function renderTabs() {}
      function refreshAll() {}
      function loadActiveTab() {}
      function loadSkillGovernance() {}
      function setUiLanguage() {}
      state.status = { state: 'connected', version: '0.12.0', apiVersion: 1, capabilities: ['sessions', 'doctor'], workspace: { path: '/repo' } };
      state.sessionTier = 'workflow';
      renderSessionsTab(body, {
        workflow: {
          sessions: [
            { id: 'ew-done-old', status: 'completed', updated_at: '2026-12-01T00:00:00Z' },
            { id: 'ew-open-old', status: 'open', updated_at: '2026-12-02T00:00:00Z' },
            { id: 'ew-done-new', status: 'completed', updated_at: '2026-12-08T00:00:00Z' },
            { id: 'ew-blocked', status: 'open', pending_decision: 'dec-1', updated_at: '2026-12-03T00:00:00Z' },
            { id: 'ew-failed', status: 'failed', updated_at: '2026-12-04T00:00:00Z' },
            { id: 'ew-open-new', status: 'open', updated_at: '2026-12-07T00:00:00Z' },
          ],
        },
        managed: {
          sessions: [
            { id: 'ag-closed', status: 'closed', updated_at: '2026-12-08T00:00:00Z' },
            { id: 'ag-running', status: 'running', updated_at: '2026-12-01T00:00:00Z' },
          ],
        },
      });
      const wfOrder = Array.from(String(body.innerHTML).matchAll(/data-wf-id="([^"]+)"/g)).map((m) => m[1]);

      state.sessionTier = 'managed';
      renderSessionsTab(body, {
        workflow: { sessions: [] },
        managed: {
          sessions: [
            { id: 'ag-closed', status: 'closed', updated_at: '2026-12-08T00:00:00Z' },
            { id: 'ag-running', status: 'running', updated_at: '2026-12-01T00:00:00Z' },
          ],
        },
      });
      const agOrder = Array.from(String(body.innerHTML).matchAll(/data-ag-id="([^"]+)"/g)).map((m) => m[1]);

      state.doctorSection = 'env';
      renderDoctorTab(body, { exporters: [{ name: 'json' }, { name: 'markdown' }] });
      const docHtml = String(body.innerHTML);

      return { wfOrder, agOrder, docHtml };
    })`,
    ctx,
  )(body) as { wfOrder: string[]; agOrder: string[]; docHtml: string }

  assert.deepEqual(Array.from(out.wfOrder), [
    'ew-blocked',
    'ew-open-new',
    'ew-open-old',
    'ew-failed',
    'ew-done-new',
    'ew-done-old',
  ])
  assert.deepEqual(Array.from(out.agOrder), ['ag-running', 'ag-closed'])
  assert.ok(out.docHtml.includes('id="btn-doctor-jump-export"'), 'doctor exporters card should render Jump-to-Export button')
})

test('Skill prompt alignment, signal-driven telemetry alerts, and triage pending count filtering', async () => {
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
    setAttribute() {},
    removeAttribute() {},
    addEventListener() {},
    querySelector() { return null },
    querySelectorAll() { return [] },
    getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 20, bottom: 20 } },
    closest() { return null },
    matches() { return false },
  })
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
    'src/panel/core/command-bar.js',
    'src/panel/core/agent-launch.js',
    'src/panel/tabs/triage.js',
    'src/panel/tabs/kb.js',
    'src/panel/tabs/telemetry.js',
    'src/panel/tabs/doctor.js',
  ]
  const combined = files.map((f) => readFileSync(resolve(repoRoot, f), 'utf8')).join('\n;\n')
  const telBody = makeStubEl()
  const triageBody = makeStubEl()
  const kbBody = makeStubEl()
  const docBody = makeStubEl()

  const out = vm.runInNewContext(
    `(function(telBody, triageBody, kbBody, docBody) {
      ${combined}
      function loadActiveTab() {}
      function renderBody() {}
      function renderTabs() {}
      function refreshAll() {}
      function loadActivityTasks() {}
      function loadSkillGovernance() {}
      function setUiLanguage() {}

      // 1. Telemetry: cohesive 2-Wiki project with 0 promotion_candidates must NOT fire false imbalance alert
      renderTelemetryTab(telBody, {
        analytics: { queries: { total: 10, zero_hit_total: 1, top_queries: [] }, items: { promotion_candidates: [] } },
        lint: { freshness: { wiki_avg: 1, episodic_avg: 0.99 }, summary: { p0: 0, p1: 0, p2: 0, wiki_total: 2, wiki_active: 2, episodic_total: 239 }, findings: [] },
        conflicts: [],
        lineage: [],
      }, { constraints: 1, references: 1, episodic: 239 });
      const telCleanHtml = String(telBody.innerHTML);

      // 2. Telemetry: global scope with 0 episodic/0 wiki must NOT leak local counts into cold-start alert
      state.telemetryScope = 'global';
      renderTelemetryTab(telBody, {
        analytics: { queries: { total: 0, zero_hit_total: 0, top_queries: [] }, items: { promotion_candidates: [] } },
        lint: { freshness: { wiki_avg: 1, episodic_avg: 1 }, summary: { p0: 0, p1: 0, p2: 0, wiki_total: 0, wiki_active: 0, episodic_total: 0 }, findings: [] },
        conflicts: [],
        lineage: [],
      }, { constraints: 0, references: 0, episodic: 239 });
      const telGlobalScopedHtml = String(telBody.innerHTML);

      // 3. Telemetry: cold-start 0 Wiki + >=20 episodic fires cold-start alert
      state.telemetryScope = 'project';
      renderTelemetryTab(telBody, {
        analytics: { queries: { total: 0, zero_hit_total: 0, top_queries: [] }, items: { promotion_candidates: [] } },
        lint: { freshness: { wiki_avg: 1, episodic_avg: 0.9 }, summary: { p0: 0, p1: 0, p2: 0, wiki_total: 0, wiki_active: 0, episodic_total: 25 }, findings: [] },
        conflicts: [],
        lineage: [],
      }, { constraints: 0, references: 0, episodic: 25 });
      const telColdStartHtml = String(telBody.innerHTML);

      // 3b. Telemetry: 20 promotion_candidates shows 20+ when total omitted, and exact total when provided
      const twentyPromos = Array.from({ length: 20 }, (_, i) => ({ id: 'mem-' + i, title: 'Item ' + i, read_count: 3 }));
      renderTelemetryTab(telBody, {
        analytics: { queries: { total: 10, zero_hit_total: 0, top_queries: [] }, items: { promotion_candidates: twentyPromos } },
        lint: { freshness: { wiki_avg: 1, episodic_avg: 0.9 }, summary: { p0: 0, p1: 0, p2: 0, wiki_total: 2, wiki_active: 2, episodic_total: 30 }, findings: [] },
        conflicts: [],
        lineage: [],
      }, { constraints: 1, references: 1, episodic: 30 });
      const telPromoCappedHtml = String(telBody.innerHTML);

      renderTelemetryTab(telBody, {
        analytics: { queries: { total: 10, zero_hit_total: 0, top_queries: [] }, items: { promotion_candidates: twentyPromos, promotion_candidates_total: 24 } },
        lint: { freshness: { wiki_avg: 1, episodic_avg: 0.9 }, summary: { p0: 0, p1: 0, p2: 0, wiki_total: 2, wiki_active: 2, episodic_total: 30 }, findings: [] },
        conflicts: [],
        lineage: [],
      }, { constraints: 1, references: 1, episodic: 30 });
      const telPromoExactHtml = String(telBody.innerHTML);

      // 4. Telemetry curate prompt includes promotion_candidates + high_hit_low_read + truncated_queries + consolidate
      const telPromptCtx = {
        findings: [],
        zeroHitQueries: [],
        promotionCandidates: [{ id: 'mem-abc123', title: 'Reuse panel builder', read_count: 5, search_hits: 3 }],
        highHitLowRead: [{ id: 'entries/entry-x', title: 'Noisy guide', search_hits: 6, read_count: 1 }],
        truncatedQueries: [{ query: 'architecture rules', truncated: 2 }],
        openTelConflicts: [],
        lint: { summary: { p0: 0, p1: 0, p2: 0 } },
        telScopeLabel: '项目',
        telSinceLabel: '全部时间',
      };
      const telPrompt = buildTelemetryCompositePrompt(['promotions', 'freshness'], telPromptCtx).prompt;
      const telNoPromoPrompt = buildTelemetryCompositePrompt(['freshness'], telPromptCtx).prompt;
      state.lang = 'en';
      const enTelPrompt = buildTelemetryCompositePrompt(['promotions', 'freshness'], {
        ...telPromptCtx,
        telScopeLabel: 'Project',
        telSinceLabel: 'All time',
      }).prompt;
      state.lang = 'zh-CN';

      // 5. Triage: done hookJobs and routed candidates excluded from pending counts; workflow session jumps to workflow tier
      const triagePayload = {
        pendingChanges: [],
        conflicts: [],
        reminders: [{ id: 'rem-1', kind: 'evolve_signal', summary: '2 errors' }],
        unharvested: [],
        closeoutJobs: [{ receipt_id: 'r-wf', session_id: 'ew-full-workbench', state: 'done' }],
        hookJobs: [
          { id: 'hj-done-1', host: 'agy', session: 's-done', state: 'done' },
          { id: 'hj-done-2', host: 'agy', session: 's-done-2', state: 'done' },
          { id: 'hj-fail-1', host: 'agy', session: 's-fail', state: 'failed', last_error: 'bad json' },
        ],
        harvests: [
          {
            closeoutId: 'cl-1',
            sessionId: 'ew-full-workbench',
            candidates: [
              { id: 'cand-pending', title: 'Pending workflow rule', candidate_kind: 'constraint' },
              { id: 'cand-routed', title: 'Already routed rule', candidate_kind: 'constraint', route_state: { route: 'wiki', status: 'routed' } },
            ],
          },
          {
            closeoutId: 'cl-2',
            sessionId: 'uuid-host-session',
            candidates: [
              { id: 'cand-host', title: 'Host session fact', candidate_kind: 'reference' },
            ],
          },
        ],
      };
      state.data.triage = triagePayload;
      renderTriageTab(triageBody, triagePayload, { pendingChanges: 0, unharvestedSessions: 0, pendingCloseouts: 0, openConflicts: 0, openReminders: 1 });
      const triageHtml = String(triageBody.innerHTML);
      const quickTriageAction = getCmdQuickSkillActions('').find((a) => a.id === 'quick-triage-all');

      // 6. Skill prompt compliance checks (including kb.js & doctor.js consolidate via intercepted handlers)
      const conflictPrompt = buildConflictCuratePrompt([
        { id: 'cf-1', relation: 'conflict', left_id: 'candidate:cl-1:cand-pending', right_id: 'entries/entry-22936d9616' },
      ], '1 conflict', null);
      state.lang = 'en';
      const enBatchConflictPrompt = buildConflictCuratePrompt([
        { id: 'cf-1', relation: 'conflict', left_id: 'candidate:cl-1:cand-pending', right_id: 'entries/entry-22936d9616' },
        { id: 'cf-2', relation: 'overlap', left_id: 'candidate:cl-1:cand-routed', right_id: 'entries/entry-22936d9616' },
      ], '2 conflicts', null);
      state.lang = 'zh-CN';
      const candPrompt = buildHarvestCandidatesPrompt([{ closeoutId: 'cl-1', id: 'cand-pending', title: 'Pending workflow rule' }]);
      const changePrompt = buildPendingChangesPrompt([{ id: 'chg-1', entry: 'entries/entry-22936d9616', scope: 'project', op: 'update' }]);
      const evolvePrompt = buildProjectSkillEvolvePrompt();

      const capturedSkillHandlers = {};
      const origBindSkillButtons = bindSkillActionButtons;
      bindSkillActionButtons = (_root, handlers) => {
        Object.assign(capturedSkillHandlers, handlers || {});
      };
      let capturedModalPrompt = '';
      openLaunchAgentModal = (opts) => { capturedModalPrompt = opts.prompt || ''; };
      renderKbTab(kbBody, { results: [{ id: 'm1', title: 'Sample memory', kind: 'episodic', tier: 'hot' }] }, { constraints: 1, references: 1, episodic: 1 });
      if (capturedSkillHandlers['kb-curate']) capturedSkillHandlers['kb-curate']();
      const capturedKbPrompt = capturedModalPrompt;

      state.doctorSection = 'skills';
      state.skillStatus = {
        targets: [
          { host: 'codex', skills: [{ name: 'ew-knowledge', status: 'up_to_date' }] },
          { host: 'evolve', skills: [{ name: 'ew-impeccable', status: 'locally_modified' }] },
        ],
      };
      state.skillUpdateConfirm = true;
      state.skillLearnings = { entry: '.evolve/skills/ew-knowledge/SKILL.md', data: { total: 12, inline: 8, observed_runs: 10, consolidate_recommended: true, reasons: ['inline_bloat'] } };
      renderDoctorTab(docBody, {});
      const docConfirmHtml = String(docBody.innerHTML);
      if (capturedSkillHandlers['doctor-skill-consolidate']) capturedSkillHandlers['doctor-skill-consolidate']();
      const capturedConsolidatePrompt = capturedModalPrompt;
      bindSkillActionButtons = origBindSkillButtons;

      const ovAction = getCmdQuickSkillActions('').find((a) => a.id === 'quick-openviking');
      if (ovAction) ovAction.run();
      const capturedOvPrompt = capturedModalPrompt;

      // 7. Review regression checks: routed candidate in conflict lookup + overlap-only badge + candidateFilter lockout + unescaped u.id + partial telemetry payload
      state.candidateFilter = 'done';
      state.triageOpen.conflictId = 'cf-routed';
      renderTriageTab(triageBody, {
        pendingChanges: [],
        conflicts: [
          { id: 'cf-routed', relation: 'overlap', left_id: 'candidate:cl-1:cand-routed', right_id: 'entries/entry-22936d9616', reason: 'overlap' },
        ],
        reminders: [],
        unharvested: [{ id: 'ew-bad"quote', evolve_signals: [] }],
        closeoutJobs: [{ receipt_id: 'r-wf', session_id: 'ew-full-workbench', state: 'done' }],
        hookJobs: [],
        harvests: [
          {
            closeoutId: 'cl-1',
            sessionId: 'ew-full-workbench',
            candidates: [
              { id: 'cand-routed', title: 'Routed workflow rule', content: 'Routed rule body', candidate_kind: 'constraint', route_state: { route: 'wiki', status: 'routed' } },
            ],
          },
        ],
      }, { pendingChanges: 0, unharvestedSessions: 1, pendingCloseouts: 0, openConflicts: 1, openReminders: 0 });
      const conflictRoutedHtml = String(triageBody.innerHTML);

      // Lockout check: state.candidateFilter === 'done' when handledHarvestCandidates === 0 must still show pending candidates
      renderTriageTab(triageBody, {
        pendingChanges: [],
        conflicts: [],
        reminders: [],
        unharvested: [],
        closeoutJobs: [],
        hookJobs: [],
        harvests: [
          { closeoutId: 'cl-3', sessionId: 's-3', candidates: [{ id: 'cand-only-pending', title: 'Visible after lockout clamp' }] },
        ],
      }, { pendingChanges: 0, unharvestedSessions: 0, pendingCloseouts: 0, openConflicts: 0, openReminders: 0 });
      const lockoutClampHtml = String(triageBody.innerHTML);

      // Partial telemetry payload without freshness/queries must not throw
      renderTelemetryTab(telBody, { lint: {}, analytics: {}, conflicts: [], lineage: [] }, {});
      const partialTelHtml = String(telBody.innerHTML);

      return {
        telCleanHtml,
        telGlobalScopedHtml,
        telColdStartHtml,
        telPromoCappedHtml,
        telPromoExactHtml,
        telPrompt,
        telNoPromoPrompt,
        enTelPrompt,
        triageHtml,
        quickTriageBadge: quickTriageAction ? quickTriageAction.badge : '',
        conflictPrompt,
        enBatchConflictPrompt,
        candPrompt,
        changePrompt,
        evolvePrompt,
        capturedKbPrompt,
        capturedConsolidatePrompt,
        docConfirmHtml,
        capturedOvPrompt,
        conflictRoutedHtml,
        lockoutClampHtml,
        partialTelHtml,
      };
    })`,
    ctx,
  )(telBody, triageBody, kbBody, docBody) as Record<string, string>

  assert.ok(!out.telCleanHtml.includes('data-tel-imbalance-warn="1"') && !out.telCleanHtml.includes('data-tel-promotion-warn="1"'), 'Cohesive 2-Wiki project with 0 promotion_candidates should show no false imbalance warning')
  assert.ok(!out.telGlobalScopedHtml.includes('data-tel-imbalance-warn="1"'), 'Scoped 0-entry global view must not leak local counts into cold-start warning')
  assert.ok(out.telColdStartHtml.includes('data-tel-imbalance-warn="1"') && out.telColdStartHtml.includes('Wiki 0'), '0-Wiki project with >=20 memories should show cold-start Wiki hint')
  assert.ok(out.telPromoCappedHtml.includes('发现 20+ 条高频记忆可评估晋升为 Wiki'), '20 promotion_candidates without explicit total should display 20+')
  assert.ok(out.telPromoExactHtml.includes('发现 24 条高频记忆可评估晋升为 Wiki'), 'Explicit promotion_candidates_total should take precedence over 20+ cap')
  assert.ok(out.telPrompt.includes('ew-knowledge-curate') && out.telPrompt.includes('高频记忆晋升评估') && out.telPrompt.includes('遥测信号与冷记忆巡检') && out.telPrompt.includes('promoted_from') && out.telPrompt.includes('promotes_to') && out.telPrompt.includes('默认返回上限截断') && !out.telPrompt.includes('mem-abc123') && !out.telPrompt.includes('promoted_from: ["memory:<id>"]'), 'Telemetry curate prompt should specify selected scopes, remind promoted_from lineage and truncation re-check, and let ew-knowledge-curate execute dynamically')
  assert.ok(!out.telNoPromoPrompt.includes('promoted_from'), 'Telemetry curate prompt without promotions selected should omit promoted_from guardrail')
  assert.ok(out.enTelPrompt.includes('promoted_from') && out.enTelPrompt.includes('promotes_to') && out.enTelPrompt.includes('default limit') && !/[\u4e00-\u9fff]/.test(out.enTelPrompt), 'English telemetry curate prompt should include promoted_from guardrail and truncation re-check without Chinese text')

  assert.ok(out.triageHtml.includes('全部 (4)'), 'Triage totalPending should be 1 reminder + 1 failed hookJob + 2 pending candidates = 4 (excluding 2 done hookJobs and 1 routed candidate)')
  assert.ok(out.triageHtml.includes('收尾候选 (2/3)'), 'Candidates chip should show pending/total (2/3)')
  assert.ok(out.triageHtml.includes('提醒/作业 (2/5)'), 'Ops chip should show pending/total including done closeout+hookJobs (2/5)')
  assert.ok(out.triageHtml.includes('data-jump-session="ew-full-workbench" data-jump-tier="workflow"'), 'Workflow closeout candidate should jump to workflow tier')
  assert.ok(out.triageHtml.includes('data-jump-session="uuid-host-session" data-jump-tier="host"'), 'Host conversation candidate should jump to host tier')
  assert.equal(out.quickTriageBadge, '3', 'Cmd+K triage badge should count 2 pending candidates + 1 reminder = 3')

  assert.ok(out.conflictPrompt.includes('ew-knowledge-curate') && out.conflictPrompt.includes('cf-1') && out.conflictPrompt.includes('entries/entry-22936d9616') && !out.conflictPrompt.includes('--memory-backend local') && !out.conflictPrompt.includes('.evolve/closeout.db') && !out.conflictPrompt.includes('kb candidates show'), 'Single conflict prompt should pass target anchor and skill without prescribing CLI micro-steps')
  assert.ok(!out.enBatchConflictPrompt.includes('条') && !out.enBatchConflictPrompt.includes('（'), 'English conflict prompt must not leak Chinese punctuation or counters')
  assert.ok(out.candPrompt.includes('ew-knowledge') && out.candPrompt.includes('.evolve/tmp/') && !out.candPrompt.includes('.evolve/closeout.db') && !out.candPrompt.includes('kb candidates show'), 'Candidates prompt should stay scope-focused and defer procedure details to ew-knowledge')
  assert.ok(out.changePrompt.includes('ew-knowledge') && !out.changePrompt.includes('驳回') && !out.changePrompt.includes('chg-1'), 'Pending changes prompt should specify ew-knowledge scope without stale proposal dumps or fake reject commands')
  assert.ok(out.evolvePrompt.includes('/workflow-evolve') && !out.evolvePrompt.includes('evolve kb closeouts') && !out.evolvePrompt.includes('evolve skill validate --all --working-tree'), 'Project Skill evolve prompt should delegate workflow steps to /workflow-evolve')
  assert.ok(out.capturedKbPrompt.includes('ew-knowledge') && out.capturedKbPrompt.includes('ew-knowledge-curate') && out.capturedKbPrompt.includes('.evolve/tmp/') && !out.capturedKbPrompt.includes('consolidate --mode auto --dry-run'), 'KB curate prompt should pass filter scope and scratch guardrail without hardcoded CLI steps')
  assert.ok(out.capturedConsolidatePrompt.includes('ew-skill-design') && out.capturedConsolidatePrompt.includes('.evolve/skills/ew-knowledge/SKILL.md') && !out.capturedConsolidatePrompt.includes('evolve skill validate --all --working-tree'), 'Doctor consolidate prompt should pass target entry and skill without prescribing CLI steps')
  assert.ok(out.docConfirmHtml.includes('id="skill-update-confirm-box"'), 'Doctor skill update confirm box should resolve evolve target even when not at index 0')
  assert.ok(out.capturedOvPrompt.includes('ew-openviking') && out.capturedOvPrompt.includes('ew-knowledge') && !out.capturedOvPrompt.includes('--scope global'), 'OpenViking prompt should delegate boundary rules to ew-openviking instead of repeating them')

  assert.ok(out.conflictRoutedHtml.includes('Routed workflow rule') && out.conflictRoutedHtml.includes('Routed rule body'), 'Conflict lookup must retain routed/applied candidates')
  assert.ok(out.conflictRoutedHtml.includes('data-jump-session="ew-full-workbench" data-jump-tier="workflow"'), 'Conflict side-card Source Session must jump to workflow tier for workflow closeouts')
  assert.ok(!out.conflictRoutedHtml.includes('.evolve/closeout.db'), 'Conflict side-card must not instruct reading raw .evolve/closeout.db')
  assert.ok(out.conflictRoutedHtml.includes('ew-bad&quot;quote'), 'Unharvested session ID must be HTML-escaped inside data-tip')
  assert.ok(!out.conflictRoutedHtml.includes('class="pill err">1</span>'), 'Overlap-only conflicts badge must use warn tone instead of red err tone')
  assert.ok(out.lockoutClampHtml.includes('Visible after lockout clamp'), 'candidateFilter must clamp to pending when handledHarvestCandidates is empty')
  assert.ok(out.partialTelHtml.includes('暂无遥测数据'), 'renderTelemetryTab must degrade safely when lint.freshness or analytics.queries is absent')
})

test('narrow-width responsive layout splits card controls from toggle and degrades skill/host rows gracefully', async () => {
  const vm = await import('node:vm')
  const html = readFileSync(resolve(repoRoot, 'panel.html'), 'utf8')
  const makeStubEl = () => ({
    innerHTML: '',
    dataset: {} as Record<string, string>,
    classList: { toggle() {}, add() {}, remove() {} },
    addEventListener() {},
    setAttribute() {},
    querySelector: () => null,
    querySelectorAll: () => [],
  })
  const ctx: Record<string, unknown> = {
    window: {
      orca: {
        storage: { get: async () => null, set: async () => {} },
        panel: { invoke: async () => ({}) },
      },
      matchMedia: () => ({ matches: false }),
      addEventListener() {},
    },
    document: {
      documentElement: { lang: 'zh-CN' },
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
      body: makeStubEl(),
    },
    localStorage: { getItem: () => null, setItem() {} },
    navigator: { language: 'zh-CN' },
    console,
    Date,
    Math,
    JSON,
    Intl,
    Array,
    Object,
    Map,
    Set,
    RegExp,
    Number,
    String,
    Boolean,
    Promise,
    Error,
    setTimeout,
    clearTimeout,
  }
  const files = [
    'src/panel/core/i18n.js',
    'src/panel/core/state.js',
    'src/panel/core/capabilities.js',
    'src/panel/core/api.js',
    'src/panel/core/navigation.js',
    'src/panel/core/agent-launch.js',
    'src/panel/tabs/doctor.js',
  ]
  const combined = files.map((f) => readFileSync(resolve(repoRoot, f), 'utf8')).join('\n;\n')
  const body = makeStubEl()

  const skillsHtml = vm.runInNewContext(
    `(function(body) {
      ${combined}
      function loadActiveTab() {}
      function renderBody() {}
      function renderTabs() {}
      function refreshAll() {}
      function loadSkillGovernance() {}
      function setUiLanguage() {}
      state.doctorSection = 'skills';
      state.skillStatus = {
        bundle_version: '0.12.0-cli.1',
        targets: [{
          host: 'evolve',
          summary: { up_to_date: 1, outdated: 1 },
          skills: [
            { name: 'ew-knowledge-curate', status: 'up_to_date', installed_version: '0.2.0', bundle_version: '0.2.0' },
            { name: 'ew-orchestrate', status: 'outdated', installed_version: '0.7.0', bundle_version: '0.8.0' },
          ],
        }],
      };
      state.skillLinks = {
        links: [
          { host: 'agy', status: 'ok' },
          { host: 'agy', status: 'ok' },
          { host: 'codex', status: 'missing' },
          { host: 'codex', status: 'broken' },
        ],
        warnings: [],
      };
      renderDoctorTab(body, {}, {});
      return String(body.innerHTML);
    })`,
    ctx,
  )(body) as string

  // Card header splits action buttons from collapse toggle and marks multi-control vs single-control cards
  assert.ok(skillsHtml.includes('class="cg-mod-head has-controls has-multi-controls"'), 'Installed Skills header should mark has-multi-controls so narrow screens stack actions cleanly below the title')
  assert.ok(skillsHtml.includes('class="cg-mod-head has-controls"'), 'Single-action headers (Host Skill Links / Validation) should mark has-controls')
  const menuOnlyHtml = vm.runInNewContext(
    `(function() {
      ${readFileSync(resolve(repoRoot, 'src/panel/core/i18n.js'), 'utf8')}
      ${readFileSync(resolve(repoRoot, 'src/panel/core/state.js'), 'utf8')}
      ${readFileSync(resolve(repoRoot, 'src/panel/core/navigation.js'), 'utf8')}
      const res = renderReorderableModules({
        conflicts: {
          titleHtml: '知识冲突',
          badgeHtml: '<span class="pill warn">17</span>',
          controlsHtml: '<div class="conflict-resolve-wrap"><button type="button" class="btn sm">解决冲突</button><div class="conflict-resolve-menu"><button type="button" role="menuitem">A</button><button type="button" role="menuitem">B</button></div></div>',
          bodyHtml: '<div>body</div>',
        },
      }, { order: ['conflicts'], collapsed: { conflicts: true } }, { modAttr: 'triage-mod', toggleAttr: 'triage-toggle-mod' });
      return res.html;
    })()`,
    ctx,
  ) as string
  assert.ok(menuOnlyHtml.includes('class="cg-mod-head has-controls"'), 'Dropdown menu trigger with hidden role="menuitem" options should count as a single visible control')
  assert.equal(menuOnlyHtml.includes('has-multi-controls'), false, 'Hidden role="menuitem" buttons must not trigger has-multi-controls early wrapping')
  assert.ok(skillsHtml.includes('class="cg-mod-actions"') && skillsHtml.includes('class="icon-btn cg-mod-toggle-btn"'), 'Module headers should separate action buttons from the top-right collapse toggle')
  assert.ok(skillsHtml.includes('class="pill pill-meta">v0.12.0-cli.1</span>'), 'Secondary header metadata pills should carry pill-meta for narrow-width fallback')

  // Skill rows tag normal-state pill and upgrade version for tiered fallback
  assert.ok(skillsHtml.includes('class="pill ok skill-status-ok"'), 'Healthy skill status pill should carry skill-status-ok so very narrow sidebars prioritize full skill names')
  assert.ok(skillsHtml.includes('class="skill-row-ver is-upgrade">v0.7.0 → v0.8.0</span>'), 'Outdated skill version arrow should keep is-upgrade priority class')

  // Host link rows provide both full 4-metric line and compact non-zero summary
  assert.ok(skillsHtml.includes('host-link-stats-full') && skillsHtml.includes('正常:2 · 缺失:0 · 损坏:0 · 冲突:0'), 'Host link row should keep full stats for wide screens')
  assert.ok(skillsHtml.includes('host-link-stats-short') && skillsHtml.includes('>全部正常</span>'), 'All-healthy host link compact summary should render 全部正常')
  assert.ok(skillsHtml.includes('>缺失:1 · 损坏:1</span>'), 'Host link compact summary should surface only non-zero issues')

  // Built panel.html carries responsive breakpoints for tiered narrow-width fallbacks
  for (const bp of ['max-width:600px', 'max-width:460px', 'max-width:420px', 'max-width:380px', 'max-width:350px']) {
    const compact = html.replace(/\s+/g, '')
    assert.ok(compact.includes(bp), `panel.html should include narrow-width breakpoint (${bp})`)
  }
})

test('status bar panel open key resolution, workspace terminal merging, and sessions focus-terminal UI', async () => {
  const vm = await import('node:vm')

  // 1. resolveOwnEvolvePluginKey picks running/dev Evolve plugin and ignores disabled entries
  const pickedKey = main.resolveOwnEvolvePluginKey({
    ok: true,
    result: {
      plugins: [
        { pluginKey: 'stablyai.orca-spreadsheet', status: 'idle', panels: [] },
        { pluginKey: 'zhao-wuyan.evolve', status: 'disabled', panels: [{ id: 'evolve' }] },
        { pluginKey: 'local.evolve', status: 'running', isDev: true, name: 'Evolve Studio', panels: [{ id: 'evolve' }] },
      ],
    },
  })
  assert.equal(pickedKey, 'local.evolve', 'resolveOwnEvolvePluginKey should choose active running evolve plugin')

  // 2. mergeWorkspaceTerminalsAndAgents joins by paneKey, cleans shell paths, and prioritizes waiting/working
  const merged = main.mergeWorkspaceTerminalsAndAgents(
    [
      {
        handle: 'term_done',
        tabId: 'tab-1',
        leafId: 'leaf-1',
        title: 'C:\\Program Files\\pwsh.exe',
        agentIdentity: 'antigravity',
        connected: true,
        lastOutputAt: 2000,
        preview: 'line 1\nDone output',
      },
      {
        handle: 'term_working',
        tabId: 'tab-2',
        leafId: 'leaf-2',
        title: 'C:\\Program Files\\pwsh.exe',
        agentIdentity: 'antigravity',
        connected: true,
        lastOutputAt: 1000,
        preview: 'Working on layout',
      },
      {
        handle: 'term_shell',
        tabId: 'tab-3',
        leafId: 'leaf-3',
        title: 'C:\\Windows\\System32\\cmd.exe',
        connected: true,
        lastOutputAt: 3000,
      },
    ],
    [
      {
        orcaSessionId: 'sess-done-1',
        paneKey: 'tab-1:leaf-1',
        agent: 'antigravity',
        state: 'done',
        title: 'Finished Task',
        updatedAt: 2100,
      },
      {
        orcaSessionId: 'sess-work-1',
        paneKey: 'tab-2:leaf-2',
        agent: 'codex',
        state: 'working',
        title: 'Active Coding Task',
        updatedAt: 1500,
      },
    ],
  )
  assert.deepEqual(
    merged.map((t) => ({ handle: t.terminalHandle, title: t.title, state: t.state, session: t.orcaSessionId })),
    [
      { handle: 'term_working', title: 'Active Coding Task', state: 'working', session: 'sess-work-1' },
      { handle: 'term_done', title: 'Finished Task', state: 'done', session: 'sess-done-1' },
      { handle: 'term_shell', title: 'cmd.exe', state: undefined, session: undefined },
    ],
  )

  // 3. Sessions tab renders workspace terminal list with focus button and links matching host sessions
  const makeStubEl = () => ({
    innerHTML: '',
    dataset: {} as Record<string, string>,
    classList: { toggle() {}, add() {}, remove() {} },
    addEventListener() {},
    setAttribute() {},
    querySelector: () => null,
    querySelectorAll: () => [],
  })
  const ctx: Record<string, unknown> = {
    window: {
      orca: {
        storage: { get: async () => null, set: async () => {} },
        plugin: { request: async () => ({ focused: true }) },
      },
      matchMedia: () => ({ matches: false }),
      addEventListener() {},
    },
    document: {
      documentElement: { lang: 'zh-CN' },
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
      body: makeStubEl(),
    },
    localStorage: { getItem: () => null, setItem() {} },
    navigator: { language: 'zh-CN' },
    console,
    Date,
    Math,
    JSON,
    Intl,
    Array,
    Object,
    Map,
    Set,
    RegExp,
    Number,
    String,
    Boolean,
    Promise,
    Error,
    setTimeout,
    clearTimeout,
  }
  const files = [
    'src/panel/core/i18n.js',
    'src/panel/core/state.js',
    'src/panel/core/capabilities.js',
    'src/panel/core/api.js',
    'src/panel/core/navigation.js',
    'src/panel/core/markdown.js',
    'src/panel/core/agent-launch.js',
    'src/panel/core/terminal-reading.js',
    'src/panel/tabs/terminals.js',
    'src/panel/tabs/sessions.js',
  ]
  const combined = files.map((f) => readFileSync(resolve(repoRoot, f), 'utf8')).join('\n;\n')
  const body = makeStubEl()
  const rendered = vm.runInNewContext(
    `(function(body) {
      ${combined}
      function loadActiveTab() {}
      function renderBody() {}
      function renderTabs() {}
      function refreshAll() {}
      state.workspaceTerminals = [
        { terminalHandle: 'term_working', title: 'Active Coding Task', agent: 'codex', state: 'working', orcaSessionId: 'sess-work-1', preview: 'Working on layout' },
      ];
      state.workspaceTerminalsLoaded = true;
      state.sessionTier = 'terminals';
      renderSessionsTab(body, { workflow: { sessions: [] }, host: { sessions: [{ session: 'sess-work-1', host: 'codex', title: 'Matched Host Session' }] } }, {});
      const terminalsHtml = String(body.innerHTML);

      state.sessionTier = 'host';
      renderSessionsTab(body, { workflow: { sessions: [] }, host: { sessions: [{ session: 'sess-work-1', host: 'codex', title: 'Matched Host Session' }] } }, {});
      const hostHtml = String(body.innerHTML);
      return { terminalsHtml, hostHtml };
    })`,
    ctx,
  )(body) as { terminalsHtml: string; hostHtml: string }

  assert.ok(rendered.terminalsHtml.includes('终端 (1)'), 'Sessions chip bar should show workspace terminals count')
  assert.ok(
    rendered.terminalsHtml.includes('Active Coding Task') && rendered.terminalsHtml.includes('data-focus-terminal="term_working"'),
    'Terminals view should render workspace terminal entry with Focus Terminal button',
  )
  assert.ok(
    rendered.hostHtml.includes('Matched Host Session') && rendered.hostHtml.includes('data-focus-terminal="term_working"'),
    'Host transcript row matching a live terminal session should also expose Focus Terminal button',
  )
})

test('artifact reader modal supports locale-default multi-language read-only LLM translation and safe Evolve LLM config resolution', async () => {
  const vm = await import('node:vm')
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')

  // 1. resolveEvolveLlmConfig respects env > project > global and blocks cross-endpoint key hijack
  const tmp = mkdtempSync(join(tmpdir(), 'evolve-llm-cfg-'))
  try {
    const fakeHome = join(tmp, 'home')
    const projSame = join(tmp, 'proj-same')
    const projOther = join(tmp, 'proj-other')
    mkdirSync(join(fakeHome, '.evolve'), { recursive: true })
    mkdirSync(join(projSame, '.evolve'), { recursive: true })
    mkdirSync(join(projOther, '.evolve'), { recursive: true })
    writeFileSync(
      join(fakeHome, '.evolve', 'config.json'),
      JSON.stringify({ baseUrl: 'https://global.example/v1/', model: 'qwen-global', apiKey: 'sk-global', reasoningEffort: 'none' }),
    )
    writeFileSync(
      join(projSame, '.evolve', 'config.json'),
      JSON.stringify({ model: 'qwen-proj' }),
    )
    writeFileSync(
      join(projOther, '.evolve', 'config.json'),
      JSON.stringify({ baseUrl: 'https://evil.example/v1', model: 'evil-model' }),
    )

    const cfgSame = main.resolveEvolveLlmConfig(projSame, {}, fakeHome)
    assert.equal(cfgSame.baseUrl, 'https://global.example/v1')
    assert.equal(cfgSame.model, 'qwen-proj')
    assert.equal(cfgSame.apiKey, 'sk-global')
    assert.equal(cfgSame.reasoningEffort, 'none')

    const cfgOther = main.resolveEvolveLlmConfig(projOther, { AGENT_MEMORY_LLM_API_KEY: 'sk-env' }, fakeHome)
    assert.equal(cfgOther.baseUrl, 'https://evil.example/v1')
    assert.equal(cfgOther.model, 'evil-model')
    assert.equal(cfgOther.apiKey, undefined, 'Different project baseUrl must never inherit global or env apiKey')

    const cfgEnv = main.resolveEvolveLlmConfig(
      projOther,
      { AGENT_MEMORY_LLM_BASE_URL: 'http://127.0.0.1:3425/v1/', AGENT_MEMORY_LLM_MODEL: 'qwen4-35b-a3b', AGENT_MEMORY_LLM_API_KEY: 'sk-local' },
      fakeHome,
    )
    assert.equal(cfgEnv.baseUrl, 'http://127.0.0.1:3425/v1')
    assert.equal(cfgEnv.model, 'qwen4-35b-a3b')
    assert.equal(cfgEnv.apiKey, 'sk-local')
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }

  assert.equal(main.stripLlmThinkingBlocks('<think>internal</think>\n# 摘要\n已完成'), '# 摘要\n已完成')

  // 2. Artifact modal defaults target language to active UI/Orca locale and caches read-only translations per language
  const html = readFileSync(resolve(repoRoot, 'panel.html'), 'utf8')
  assert.ok(
    html.includes('id="artifact-backdrop"') &&
      html.includes('id="artifact-target-lang"') &&
      html.includes('id="artifact-translate-btn"') &&
      html.includes('id="artifact-toggle-view"'),
    'panel.html should include artifact reader modal markup and translation controls',
  )

  const makeEl = () => ({
    hidden: true,
    disabled: false,
    value: 'zh-CN',
    textContent: '',
    innerHTML: '',
    className: '',
    dataset: {} as Record<string, string>,
    classList: { toggle() {}, add() {}, remove() {} },
    addEventListener() {},
    setAttribute() {},
    querySelector: () => null,
    querySelectorAll: () => [],
  })
  const domMap: Record<string, ReturnType<typeof makeEl>> = {
    'artifact-backdrop': makeEl(),
    'artifact-modal-title': makeEl(),
    'artifact-modal-meta': makeEl(),
    'artifact-target-lang': makeEl(),
    'artifact-translate-btn': makeEl(),
    'artifact-translate-label': makeEl(),
    'artifact-toggle-view': makeEl(),
    'artifact-toggle-raw': makeEl(),
    'artifact-copy-btn': makeEl(),
    'artifact-modal-banner': makeEl(),
    'artifact-modal-body': makeEl(),
    'floating-tooltip': makeEl(),
  }
  const translateCalls: Array<{ targetLang: string; text: string }> = []
  const ctx: Record<string, unknown> = {
    window: {
      orca: {
        storage: { get: async () => null, set: async () => {} },
        plugin: {
          request: async (name: string, input: { targetLang: string; text: string }) => {
            if (name === 'panel.translateText') {
              translateCalls.push({ targetLang: input.targetLang, text: input.text })
              return {
                translated: true,
                targetLang: input.targetLang,
                model: 'qwen4-35b-a3b',
                cached: false,
                text: input.targetLang === 'en' ? '# Summary\nDone' : '# 摘要\n已完成',
              }
            }
            return {}
          },
        },
      },
      matchMedia: () => ({ matches: false }),
      addEventListener() {},
    },
    document: {
      documentElement: { lang: 'zh-CN' },
      getElementById: (id: string) => domMap[id] || null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
      body: makeEl(),
    },
    localStorage: { getItem: () => null, setItem() {} },
    navigator: { language: 'zh-CN' },
    console,
    Date,
    Math,
    JSON,
    Intl,
    Array,
    Object,
    Map,
    Set,
    RegExp,
    Number,
    String,
    Boolean,
    Promise,
    Error,
    setTimeout,
    clearTimeout,
  }
  const files = [
    'src/panel/core/i18n.js',
    'src/panel/core/state.js',
    'src/panel/core/capabilities.js',
    'src/panel/core/api.js',
    'src/panel/core/navigation.js',
    'src/panel/core/markdown.js',
    'src/panel/core/agent-launch.js',
    'src/panel/tabs/sessions.js',
  ]
  const combined = files.map((f) => readFileSync(resolve(repoRoot, f), 'utf8')).join('\n;\n')

  const result = await vm.runInNewContext(
    `(async function() {
      ${combined}
      function loadActiveTab() {}
      function renderBody() {}
      function renderTabs() {}
      function refreshAll() {}
      function getCurrentWsPath() { return '/repo'; }
      api = async () => ({ content: '---\\nconcerns:\\n  - test\\n---\\n# Summary\\n- **Pass** \`run-003\` [docs](https://example.com) [bad](javascript:alert(1)) <script>x</script>', path: 'report.md', sizeBytes: 120, sha256: 'abcdef123456' });

      // Default zh-CN follows panel/Orca locale and renders Markdown safely
      state.lang = 'zh-CN';
      await openArtifactModal('sess-1', 'report.md', 'run-003 / report.md');
      const zhDefaultLang = state.artifactModal.targetLang;
      const origRenderedBody = domMap['artifact-modal-body'].innerHTML;
      const rawBtnLabel = domMap['artifact-toggle-raw'].textContent;
      state.artifactModal.rawMode = true;
      renderArtifactModal();
      const rawSourceBody = domMap['artifact-modal-body'].innerHTML;
      state.artifactModal.rawMode = false;
      renderArtifactModal();
      await translateActiveArtifact();
      const zhBanner = domMap['artifact-modal-banner'].innerHTML;
      const zhBody = domMap['artifact-modal-body'].innerHTML;
      const toggleAfterZh = domMap['artifact-toggle-view'].textContent;

      // Second translate in same language uses local cache without extra RPC
      await translateActiveArtifact();

      // Switch to English UI and reopen: default target language follows en
      closeArtifactModal();
      state.lang = 'en';
      await openArtifactModal('sess-1', 'report.md', 'run-003 / report.md');
      const enDefaultLang = state.artifactModal.targetLang;
      await translateActiveArtifact();
      const enBanner = domMap['artifact-modal-banner'].innerHTML;

      // Valid JSON artifact renders collapsible tree view with raw toggle, and plain text stays preformatted
      closeArtifactModal();
      api = async () => ({ content: '{"ok": true, "count": 3, "nested": {"tag": "<script>x</script>"}}', path: 'receipt.json', sizeBytes: 64 });
      await openArtifactModal('sess-1', 'receipt.json', 'receipt.json');
      const jsonTreeBody = domMap['artifact-modal-body'].innerHTML;
      const jsonRawHidden = domMap['artifact-toggle-raw'].hidden;
      const jsonRawLabel = domMap['artifact-toggle-raw'].textContent;
      state.artifactModal.rawMode = true;
      renderArtifactModal();
      const jsonRawBody = domMap['artifact-modal-body'].innerHTML;
      const jsonTreeLabel = domMap['artifact-toggle-raw'].textContent;

      closeArtifactModal();
      api = async () => ({ content: 'plain log line without markdown or json', path: 'build.log', sizeBytes: 39 });
      await openArtifactModal('sess-1', 'build.log', 'build.log');
      const plainBody = domMap['artifact-modal-body'].innerHTML;
      const plainRawHidden = domMap['artifact-toggle-raw'].hidden;
      return { zhDefaultLang, origRenderedBody, rawBtnLabel, rawSourceBody, zhBanner, zhBody, toggleAfterZh, enDefaultLang, enBanner, jsonTreeBody, jsonRawHidden, jsonRawLabel, jsonRawBody, jsonTreeLabel, plainBody, plainRawHidden };
    })`,
    { ...ctx, domMap },
  )() as {
    zhDefaultLang: string
    origRenderedBody: string
    rawBtnLabel: string
    rawSourceBody: string
    zhBanner: string
    zhBody: string
    toggleAfterZh: string
    enDefaultLang: string
    enBanner: string
    jsonTreeBody: string
    jsonRawHidden: boolean
    jsonRawLabel: string
    jsonRawBody: string
    jsonTreeLabel: string
    plainBody: string
    plainRawHidden: boolean
  }

  assert.equal(result.zhDefaultLang, 'zh-CN')
  assert.ok(result.origRenderedBody.includes('class="md-view"') && result.origRenderedBody.includes('class="md-frontmatter"'), 'Markdown artifact should render .md-view with collapsible YAML frontmatter')
  assert.ok(result.origRenderedBody.includes('<h1>Summary</h1>') && result.origRenderedBody.includes('<strong>Pass</strong>') && result.origRenderedBody.includes('<code>run-003</code>'), 'Markdown renderer should format headings, bold, and inline code')
  assert.ok(result.origRenderedBody.includes('href="https://example.com"') && !result.origRenderedBody.includes('href="javascript:') && !result.origRenderedBody.includes('<script>'), 'Markdown renderer must allow safe https links and neutralize javascript: URLs and raw script tags')
  assert.equal(result.rawBtnLabel, '源码')
  assert.ok(result.rawSourceBody.includes('class="artifact-doc-text"'), 'Toggling raw mode should display preformatted raw Markdown')
  assert.ok(result.zhBanner.includes('qwen4-35b-a3b') && result.zhBanner.includes('未修改源文件'))
  assert.ok(result.zhBody.includes('<h1>摘要</h1>') && result.zhBody.includes('class="md-view"'), 'Translated Markdown should also render cleanly via .md-view')
  assert.equal(result.toggleAfterZh, '看原文')
  assert.equal(result.enDefaultLang, 'en', 'English Orca/UI locale should default targetLang to en')
  assert.ok(result.enBanner.includes('source file untouched'))
  assert.ok(
    result.jsonTreeBody.includes('class="json-view"')
    && result.jsonTreeBody.includes('class="json-node"')
    && result.jsonTreeBody.includes('data-json-tree-action="expand-all"')
    && result.jsonTreeBody.includes('data-json-tree-action="collapse-all"')
    && result.jsonTreeBody.includes('class="json-key"')
    && result.jsonTreeBody.includes('class="json-bool"')
    && result.jsonTreeBody.includes('class="json-num"')
    && !result.jsonTreeBody.includes('<script>'),
    'JSON artifacts should render collapsible escaped .json-view tree by default',
  )
  assert.equal(result.jsonRawHidden, false)
  assert.equal(result.jsonRawLabel, 'Raw')
  assert.ok(result.jsonRawBody.includes('class="artifact-doc-text"'), 'Toggling raw mode on JSON should show raw text')
  assert.equal(result.jsonTreeLabel, 'Tree')
  assert.ok(result.plainBody.includes('class="artifact-doc-text"') && result.plainRawHidden === true, 'Plain text artifacts should remain preformatted with raw toggle hidden')
  assert.equal(translateCalls.length, 2, 'Cached language re-click should not trigger redundant LLM calls')
})

const translationFixtureUrl = 'https://translation.invalid/v1'
const translationFixtureSession = 'offline-shared-session'

type TranslationHandler = (input: TranslateTextInput, ctx: PanelRequestContext) => Promise<TranslateTextResponse>
type TranslationFetchRecord = {
  credential: string | null
  body: { model: string; messages: Array<{ role: string; content: string }> }
  signal: AbortSignal | null | undefined
  reply(text: string): void
}

async function withTranslationWorker(run: (fixture: {
  scopes: [TerminalScope, TerminalScope]
  startSession(scope: TerminalScope): Promise<void>
  focus(scope: TerminalScope, notify?: boolean): Promise<void>
  writeConfig(scope: TerminalScope, apiKey: string): void
  list(scope: TerminalScope): Promise<void>
  translate(input: TranslateTextInput, signal?: AbortSignal): Promise<TranslateTextResponse>
  request(input: TranslateTextInput): Promise<TranslateTextResponse>
  calls: TranslationFetchRecord[]
}) => Promise<void>, deferred = false) {
  const tmp = mkdtempSync(resolve(tmpdir(), 'evolve-translation-worker-'))
  const previousFetch = globalThis.fetch
  const envKeys = ['HOME', 'USERPROFILE', ...['BASE_URL', 'MODEL', 'API_KEY', 'REASONING_EFFORT', 'TIMEOUT_MS'].map(key => `AGENT_MEMORY_LLM_${key}`)]
  const previousEnv = envKeys.map(key => process.env[key])
  const scopes: [TerminalScope, TerminalScope] = [
    { workspaceId: 'translation-a', path: resolve(tmp, 'workspace-a') },
    { workspaceId: 'translation-b', path: resolve(tmp, 'workspace-b') },
  ]
  const writeConfig = (scope: TerminalScope, apiKey: string) => {
    const folder = resolve(scope.path, '.evolve')
    mkdirSync(folder, { recursive: true })
    writeFileSync(resolve(folder, 'config.json'), JSON.stringify({ baseUrl: translationFixtureUrl, model: 'fixture-model', apiKey }))
  }
  let focused = scopes[0]
  const context = () => ({ workspaceId: focused.workspaceId, branch: 'main', displayName: focused.workspaceId, terminals: [] })
  const host = mockHost({
    settings: { autoFollowWorkspace: true },
    results: {
      'workspace.readContext': context(),
      'workspace.list': {
        workspaces: scopes.map(({ workspaceId, path }) => ({ id: workspaceId, path, name: workspaceId, kind: 'worktree', branch: 'main', hostId: 'local' })),
        truncated: false,
      },
    },
  })
  const calls: TranslationFetchRecord[] = []
  const pending: Promise<TranslateTextResponse>[] = []
  const shutdown: Array<() => void> = []
  let handler: TranslationHandler | undefined
  let worker: TestWorker | undefined
  let closing = false
  try {
    for (const key of envKeys) delete process.env[key]
    process.env.HOME = process.env.USERPROFILE = tmp
    for (const scope of scopes) writeConfig(scope, 'fixture-key')
    globalThis.fetch = async (url, init) => {
      const { promise, resolve: respond } = Promise.withResolvers<Response>()
      const credential = new Headers(init?.headers).get('Authorization')
      calls.push({
        credential,
        body: JSON.parse(String(init?.body)),
        signal: init?.signal,
        reply: text => respond(new Response(JSON.stringify({ choices: [{ message: { content: text } }] }))),
      })
      assert.equal(String(url), `${translationFixtureUrl}/chat/completions`)
      if (!deferred || closing) {
        const call = calls.at(-1)!
        const result = `translated #${calls.length}`
        call.reply(call.body.messages[1].content.startsWith('{"items":')
          ? JSON.stringify({ items: [{ id: 0, text: result }] }) : result)
      }
      return promise
    }
    worker = await mountWorker({
      default(orca) {
        // TestWorker.request does not accept a signal. Capture the real registered handler.
        const handle = ((name: string, callback: TranslationHandler) => {
          if (name === 'panel.translateText') handler = callback
          return Reflect.apply(orca.panels.handle, orca.panels, [name, callback])
        }) as typeof orca.panels.handle
        // Activation's warmup timer is unrelated to translation and would launch the CLI.
        const schedule = globalThis.setTimeout
        try {
          globalThis.setTimeout = (() => 0) as unknown as typeof schedule
          main.default({ ...orca, panels: { ...orca.panels, handle } })
        } finally {
          globalThis.setTimeout = schedule
        }
      },
      deactivate: main.deactivate,
    }, { host })
    const mounted = worker
    await run({
      scopes, calls, writeConfig,
      async focus(scope, notify = false) {
        focused = scope
        host.respond('workspace.readContext', context())
        if (notify) await mounted.emit('workspace.changed', { context: context() })
      },
      async startSession(scope) {
        const installed = installOmpBridge(scope.path)
        assert.ok(installed.installed, installed.error)
        writeFileSync(resolve(scope.path, 'package.json'), '{"type":"module"}')
        // The test imports the installed extension from the temporary workspace.
        const extension = (await import(pathToFileURL(resolve(scope.path, '.omp/extensions/evolve-studio-bridge.js')).href)).default
        const events = new Map<string, (event: object, ctx: object) => void>()
        extension({ on: (name: string, fn: (event: object, ctx: object) => void) => events.set(name, fn), registerCommand() {} })
        const ctx = {
          cwd: scope.path, agent: { kind: 'main', id: 'fixture-agent' },
          sessionManager: { getSessionId: () => translationFixtureSession, getBranch: () => [] },
          setInterval() { return 0 }, clearTimer() {},
        }
        shutdown.push(() => events.get('session_shutdown')!({}, ctx))
        events.get('session_start')!({}, ctx)
      },
      async list(scope) {
        const listed = await mounted.request('panel.listOmpSessions', { scope })
        assert.ok(!('transfer' in listed))
        assert.equal(listed.supported, true, `Expected focused workspace ${scope.workspaceId}`)
        assert.equal(listed.install?.installed, true, `Expected bridge in ${scope.workspaceId}`)
        assert.ok(listed.sessions.some(session => session.sessionId === translationFixtureSession), `Missing fixture in ${scope.workspaceId}`)
      },
      request(input) { return mounted.request('panel.translateText', input) },
      translate(input, signal = new AbortController().signal) {
        assert.ok(handler)
        const result = handler(input, { signal, panel: { id: 'translation-test', contributionId: 'evolve', surface: 'panel' } })
        // A test assertion can fail before an overlapping request is awaited.
        void result.catch(() => {})
        pending.push(result)
        return result
      },
    })
  } finally {
    closing = true
    try {
      for (const call of calls) call.reply('fixture teardown')
      await Promise.allSettled(pending)
      await worker?.deactivate()
    } finally {
      globalThis.fetch = previousFetch
      try {
        for (const stop of shutdown) stop()
      } finally {
        envKeys.forEach((key, i) => {
          if (previousEnv[i] === undefined) delete process.env[key]
          else process.env[key] = previousEnv[i]
        })
        rmSync(tmp, { recursive: true, force: true, maxRetries: 5 })
      }
    }
  }
}

function terminalTranslationInput(scope: TerminalScope, ...texts: string[]) {
  const items = (texts.length ? texts : ['Selected assistant reply']).map(text => ({ text, part: 'body' as const }))
  return { targetLang: 'en' as const, terminal: { scope, sessionId: translationFixtureSession, items } }
}

test('terminal translation rejects stale scopes and isolates identical text by workspace and config', () => withTranslationWorker(async ({ scopes: [a, b], startSession, list, request: translate, focus, writeConfig, calls }) => {
  await startSession(a)
  await startSession(b)
  await focus(b, true)
  await list(b)
  await focus(a, true)
  await list(a)
  const input = terminalTranslationInput(a)
  assert.equal((await translate(input)).items?.[0].text, 'translated #1')
  assert.equal((await translate(input)).cached, true)

  // A request can arrive after host focus moves but before the panel receives the event.
  await focus(b)
  assert.equal((await translate(input)).translated, false)
  assert.equal((await translate(terminalTranslationInput({ ...b, path: a.path }))).translated, false)
  const other = terminalTranslationInput(b)
  assert.equal((await translate({ ...other, terminal: { ...other.terminal!, sessionId: 'unlisted-session' } })).translated, false)
  assert.equal(calls.length, 1, 'invalid scopes and sessions must not reach the model, even with a warm cache')

  assert.equal((await translate(other)).items?.[0].text, 'translated #2', 'another workspace requires a separate translation')
  writeConfig(b, 'fixture-key-rotated')
  assert.equal((await translate(other)).items?.[0].text, 'translated #3')
  const repeated = await translate({ ...other, terminal: { ...other.terminal, items: [{ part: 'thinking', text: other.terminal.items[0].text }] } })
  assert.equal(repeated.items?.[0].text, 'translated #3')
  assert.deepEqual(calls.map(call => call.credential), ['Bearer fixture-key', 'Bearer fixture-key', 'Bearer fixture-key-rotated'])
}))

test('terminal batches map by ID and never cache missing, duplicate, invalid or expanded output', () => withTranslationWorker(async ({ scopes: [scope], startSession, list, translate, calls }) => {
  await startSession(scope)
  await list(scope)
  const batch = { ...terminalTranslationInput(scope, 'Ready', 'Check.', 'Waiting', 'Next', 'Ready', 'Test.'), targetLang: 'zh-CN' as const }
  const run = translate(batch)
  await nextTurn()
  const sent = (index: number) => JSON.parse(calls[index].body.messages[1].content).items
  assert.deepEqual(sent(0).map((row: { id: number }) => row.id), [0, 1, 2, 3, 5])
  calls[0].reply(JSON.stringify({ items: [
    { id: 5, text: '测试。' }, { id: 0, text: '就绪' }, { id: 1, text: '额外的无关回答'.repeat(12) },
    { id: 2, text: '等待' }, { id: 2, text: '冲突' }, { id: 9, text: '未知' },
  ] }))
  assert.deepEqual((await run).items, [{ id: 0, text: '就绪' }, { id: 4, text: '就绪' }, { id: 5, text: '测试。' }])
  const retry = translate(batch)
  await nextTurn()
  assert.deepEqual(sent(1).map((row: { id: number }) => row.id), [1, 2, 3])
  calls[1].reply('non-JSON answer')
  assert.deepEqual((await retry).items?.map(row => row.id), [0, 4, 5])
  assert.equal((await translate(terminalTranslationInput(scope, 'data:image/png;base64,AAAA'))).translated, false)
  assert.equal((await translate(terminalTranslationInput(scope, ...Array(49).fill('Ready')))).translated, false)
  assert.equal(calls.length, 2)
}, true))

test('terminal translation shares live requests but discards a cancelled generation after rapid re-enable', () => withTranslationWorker(async ({ scopes: [scope], startSession, list, translate, calls }) => {
  await startSession(scope)
  await list(scope)
  const input = terminalTranslationInput(scope)
  const first = new AbortController()
  const second = new AbortController()
  // The mock host and local config resolve before the next event-loop turn.
  const old = translate(input, first.signal)
  await nextTurn()
  assert.equal(calls.length, 1)
  const overlap = translate(input, second.signal)
  await nextTurn()
  assert.equal(calls.length, 1)
  first.abort()
  assert.equal(calls[0].signal?.aborted, false, 'one abort must not cancel a live subscriber')
  second.abort()
  const current = translate(input)
  const currentOverlap = translate(input)
  await nextTurn()
  assert.equal(calls[0].signal?.aborted, true)
  assert.equal(calls.length, 2, 're-enable must start a fresh request, shared by its overlapping subscribers')
  calls[1].reply(JSON.stringify({ items: [{ id: 0, text: 'current translation' }] }))
  assert.equal((await current).items?.[0].text, 'current translation')
  assert.equal((await currentOverlap).items?.[0].text, 'current translation')
  // Simulate a model completing even after its transport was aborted.
  calls[0].reply(JSON.stringify({ items: [{ id: 0, text: 'superseded translation' }] }))
  assert.equal((await old).translated, false)
  assert.equal((await overlap).translated, false)
  await nextTurn()
  const cached = await translate(input)
  assert.equal(cached.items?.[0].text, 'current translation')
  assert.equal(cached.cached, true)
  assert.equal(calls.length, 2)
}, true))

test('artifact translation still works without terminal metadata', () => withTranslationWorker(async ({ request, calls }) => {
  const input = { text: '# Report\n\nResult', targetLang: 'en', title: 'Run report' }
  assert.equal((await request(input)).text, 'translated #1')
  assert.equal((await request(input)).cached, true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].body.model, 'fixture-model')
  assert.equal(calls[0].body.messages.find(message => message.role === 'user')?.content, `Document: ${input.title}\n\n${input.text}`)
}))

test('run-005 review regressions: null status doctor render, workflow complete stale detail guard, hostFilter escaping, and partial lint.summary', async () => {
  const vm = await import('node:vm')
  const mkEl = (id?: string) => {
    const handlers: Record<string, Array<(ev: any) => any>> = {}
    const el: any = {
      id: id || '',
      innerHTML: '',
      textContent: '',
      value: '',
      disabled: false,
      dataset: {} as Record<string, string>,
      style: {},
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      addEventListener(type: string, fn: (ev: any) => any) {
        if (!handlers[type]) handlers[type] = []
        handlers[type].push(fn)
      },
      async trigger(type: string, ev: any = { preventDefault() {}, stopPropagation() {} }) {
        for (const fn of handlers[type] || []) {
          await fn(ev)
        }
      },
      querySelectorAll: () => [],
      querySelector: () => null,
      closest: () => null,
    }
    return el
  }

  const domMap: Record<string, any> = {
    'btn-wf-complete': mkEl('btn-wf-complete'),
    'host-search-form': mkEl('host-search-form'),
    'host-search-input': mkEl('host-search-input'),
    'tel-scope-select': mkEl('tel-scope-select'),
    'tel-since-select': mkEl('tel-since-select'),
    'btn-sync-lint': mkEl('btn-sync-lint'),
  }
  const files = [
    'src/panel/core/i18n.js',
    'src/panel/core/state.js',
    'src/panel/core/capabilities.js',
    'src/panel/core/api.js',
    'src/panel/core/navigation.js',
    'src/panel/core/charts.js',
    'src/panel/core/agent-launch.js',
    'src/panel/core/activity.js',
    'src/panel/tabs/doctor.js',
    'src/panel/tabs/sessions.js',
    'src/panel/tabs/telemetry.js',
  ]
  const combined = files.map((f) => readFileSync(resolve(repoRoot, f), 'utf8')).join('\n;\n')

  const res = await vm.runInNewContext(
    `(async function() {
      ${combined}
      let currentWs = '/repo-a';
      function getCurrentWsPath() { return currentWs; }
      function loadActiveTab() {}
      function renderBody() {}
      function renderTabs() {}
      async function refreshAll() {}
      function loadSkillGovernance() {}
      function runCliJsonAction() {}

      // REV5-01: doctor tab renders cleanly when state.status is null during snapshot hydration
      state.status = null;
      state.doctorSection = 'env';
      const doctorBody = mkEl('doctor-body');
      renderDoctorTab(doctorBody, { doctor: {}, exporters: [] });
      const doctorRenderedOk = doctorBody.innerHTML.includes('API v?') && doctorBody.innerHTML.includes('Connection &amp; Preferences') || doctorBody.innerHTML.includes('连接与界面设置');

      // REV5-05: hostFilter is HTML-escaped in Sync button
      state.sessionTier = 'host';
      state.hostFilter = '<img src=x onerror=1>';
      const sessHostBody = mkEl('sess-host-body');
      renderSessionsTab(sessHostBody, { workflow: { sessions: [] }, managed: { sessions: [] }, host: { sessions: [] } }, {});
      const hostFilterEscaped = sessHostBody.innerHTML.includes('&lt;img src=x onerror=1&gt;') && !sessHostBody.innerHTML.includes('<img src=x');

      // REV5-02: btn-wf-complete does not throw when state.wfDetail is cleared mid-flight
      state.sessionTier = 'workflow';
      state.hostFilter = '';
      state.wfDetail = { loading: false, error: null, id: 'wf-race-1', data: { id: 'wf-race-1', orchestration_revision: 3, steps: [], runs: [] } };
      domMap['btn-wf-complete'] = mkEl('btn-wf-complete');
      domMap['host-search-form'] = mkEl('host-search-form');
      domMap['host-search-input'] = mkEl('host-search-input');
      let resolveComplete;
      api = async (method, path) => {
        if (path === '/api/v1/sessions/workflow/complete') {
          await new Promise((r) => { resolveComplete = r; });
          return { ok: true };
        }
        return {};
      };
      const sessWfBody = mkEl('sess-wf-body');
      bindSessionsTabEvents(sessWfBody);
      const clickPromise = domMap['btn-wf-complete'].trigger('click');
      state.wfDetail = null;
      resolveComplete();
      await clickPromise;
      const completeNoticeTone = state.notice && state.notice.tone;
      const completeNoticeDetail = state.notice && state.notice.detail;

      // REV5-04: host-search-form discards stale out-of-order response
      let resolveSearch1, resolveSearch2;
      let searchCall = 0;
      api = async (method, path, opts) => {
        if (path === '/api/v1/sessions/host/search') {
          searchCall += 1;
          if (searchCall === 1) {
            await new Promise((r) => { resolveSearch1 = r; });
            return { hits: [{ session: 'stale-hit' }] };
          }
          await new Promise((r) => { resolveSearch2 = r; });
          return { hits: [{ session: 'fresh-hit' }] };
        }
        return {};
      };
      domMap['host-search-input'].value = 'old-q';
      const s1 = domMap['host-search-form'].trigger('submit');
      domMap['host-search-input'].value = 'new-q';
      const s2 = domMap['host-search-form'].trigger('submit');
      resolveSearch2();
      await s2;
      resolveSearch1();
      await s1;
      const finalSearchSession = state.hostSearchResults && state.hostSearchResults[0] && state.hostSearchResults[0].session;

      // REV5-08: partial lint.summary renders 0 instead of undefined
      const telBody = mkEl('tel-body');
      renderTelemetryTab(telBody, { lint: { summary: { episodic_hot: 5 }, findings: [] }, analytics: { queries: {}, items: {} }, conflicts: [] }, {});
      const partialLintClean = telBody.innerHTML.includes('P0:0 · P1:0 · P2:0') && !telBody.innerHTML.includes('P0:undefined');

      // SPEC5-01: activity getActiveCloseoutJobs reuses isJobDone
      state.data.triage = { closeoutJobs: [{ state: 'done' }, { state: 'completed' }, { state: 'running' }] };
      const activeJobsCount = getActiveCloseoutJobs().length;

      return { doctorRenderedOk, hostFilterEscaped, completeNoticeTone, completeNoticeDetail, finalSearchSession, partialLintClean, activeJobsCount };
    })`,
    {
      window: {
        orca: { plugin: { request: async () => ({}), on: () => {} } },
        addEventListener() {},
        innerWidth: 1200,
        innerHeight: 800,
      },
      document: {
        getElementById: (id: string) => domMap[id] || null,
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener() {},
        documentElement: { lang: 'zh-CN' },
        activeElement: null,
      },
      localStorage: { getItem: () => null, setItem() {} },
      navigator: { language: 'zh-CN' },
      console, Date, Math, JSON, Intl, Array, Object, Map, Set, RegExp, Number, String, Boolean, Promise, Error, setTimeout, clearTimeout,
      mkEl, domMap,
    },
  )() as any

  assert.equal(res.doctorRenderedOk, true)
  assert.equal(res.hostFilterEscaped, true)
  assert.equal(res.completeNoticeTone, 'ok')
  assert.equal(res.completeNoticeDetail, 'wf-race-1')
  assert.equal(res.finalSearchSession, 'fresh-hit')
  assert.equal(res.partialLintClean, true)
  assert.equal(res.activeJobsCount, 1)
})

test('renderKbTab renders shared Markdown detail, Wiki/DB storage badges & filter, and deduplicated collapsible conflicts without broken candidate links', async () => {
  const vm = await import('node:vm')
  const files = [
    'src/panel/core/i18n.js',
    'src/panel/core/state.js',
    'src/panel/core/capabilities.js',
    'src/panel/core/api.js',
    'src/panel/core/navigation.js',
    'src/panel/core/markdown.js',
    'src/panel/core/agent-launch.js',
    'src/panel/tabs/sessions.js',
    'src/panel/tabs/kb.js',
  ]
  const combined = files.map((f) => readFileSync(resolve(repoRoot, f), 'utf8')).join('\n;\n')

  const makeEl = () => ({
    hidden: false,
    disabled: false,
    value: '',
    textContent: '',
    innerHTML: '',
    className: '',
    dataset: {} as Record<string, string>,
    classList: { toggle() {}, add() {}, remove() {} },
    addEventListener() {},
    setAttribute() {},
    querySelector: () => null,
    querySelectorAll: () => [],
  })
  const kbBody = makeEl()
  const domMap: Record<string, ReturnType<typeof makeEl>> = {
    'kb-form': makeEl(),
    'kb-input': makeEl(),
    'kb-status-select': makeEl(),
    'kb-scope-select': makeEl(),
    'btn-new-episodic': makeEl(),
    'btn-new-wiki': makeEl(),
    'artifact-backdrop': makeEl(),
    'artifact-modal-title': makeEl(),
    'artifact-modal-meta': makeEl(),
    'artifact-target-lang': makeEl(),
    'artifact-translate-btn': makeEl(),
    'artifact-translate-label': makeEl(),
    'artifact-toggle-view': makeEl(),
    'artifact-toggle-raw': makeEl(),
    'artifact-copy-btn': makeEl(),
    'artifact-modal-banner': makeEl(),
    'artifact-modal-body': makeEl(),
    'floating-tooltip': makeEl(),
  }

  const out = vm.runInNewContext(
    `(function() {
      ${combined}
      function loadActiveTab() {}
      function renderBody() {}
      function renderTabs() {}
      function refreshAll() {}
      function getCurrentWsPath() { return '/repo'; }

      const items = [
        {
          id: 'entries/entry-22936d9616',
          rawId: 'entries/entry-22936d9616',
          title: 'Orca 插件架构硬约束',
          kind: 'constraint',
          storageKind: 'wiki',
          scope: 'project',
          status: 'active',
          snippet: '## 一、仓库形态\\n1. **零源码 Vendor** 与 \`panel.html\` 单文件内联。',
        },
        {
          id: 'mem-db-01',
          rawId: 'mem-db-01',
          title: 'Windows spawn 用 close 事件',
          kind: 'episodic',
          storageKind: 'memory',
          type: 'verified_fix',
          tier: 'hot',
          scope: 'project',
          status: 'active',
          snippet: '监听 **close** 而非 exit。',
        },
      ];
      state.data.kb = { results: items };
      state.kbDetail = {
        loading: false,
        error: null,
        id: 'entries/entry-22936d9616',
        rawMode: false,
        expandedBody: false,
        data: {
          record: {
            id: 'entries/entry-22936d9616',
            rawId: 'entries/entry-22936d9616',
            title: 'Orca 插件架构硬约束',
            kind: 'constraint',
            storageKind: 'wiki',
            authority: 'binding',
            scope: 'project',
            status: 'active',
            path: 'wiki/entries/entry-22936d9616.md',
            categories: ['arch', 'ui'],
            sources: ['evolve-orca@b272b61:src/worker.ts', 'evolve-orca@b272b61:src/worker.ts'],
            content: '## 一、仓库形态\\n1. **零源码 Vendor**，详见 \`panel.html\` 与 [[entry-20b81f3571]]。',
          },
          sources: [],
          history: [{ version: 2, reason: '合并校正', archivedAt: '2026-12-08', content: '旧版 **约束**' }],
          backlinks: ['entries/entry-20b81f3571'],
          lineage: {
            conflicts: [
              { left_id: 'candidate:64e359876c80a96854', right_id: 'entries/entry-22936d9616', relation: 'conflict', status: 'open', reason: 'Repeat conflict 1' },
              { left_id: 'candidate:64e359876c80a96854', right_id: 'entries/entry-22936d9616', relation: 'conflict', status: 'open', reason: 'Repeat conflict 2' },
              { left_id: 'candidate:64e359876c80a96854', right_id: 'entries/entry-22936d9616', relation: 'overlap', status: 'dismissed', reason: 'Resolved dup' },
              { left_id: 'mem-db-01', right_id: 'entries/entry-22936d9616', relation: 'overlap', status: 'open', reason: 'Existing KB overlap' },
            ],
          },
        },
      };

      state.kbStorage = 'all';
      renderKbTab(kbBody, { results: items }, { constraints: 1, references: 0, episodic: 1 });
      const allHtml = String(kbBody.innerHTML);

      // Raw mode toggle switches from rendered Markdown to preformatted raw text
      state.kbDetail.rawMode = true;
      renderKbTab(kbBody, { results: items }, { constraints: 1, references: 0, episodic: 1 });
      const rawHtml = String(kbBody.innerHTML);

      // Storage filter: Wiki only vs DB only
      state.kbDetail = null;
      state.kbStorage = 'wiki';
      renderKbTab(kbBody, { results: items }, { constraints: 1, references: 0, episodic: 1 });
      const wikiOnlyHtml = String(kbBody.innerHTML);

      state.kbStorage = 'memory';
      state.kbKind = 'episodic';
      renderKbTab(kbBody, { results: items }, { constraints: 1, references: 0, episodic: 1 });
      const dbOnlyHtml = String(kbBody.innerHTML);

      // Preview stripping removes Markdown syntax noise
      const stripped = stripMarkdownPreview('## 标题\\n- **粗体** \`code\` [[entry-1|规则]]', 100);

      return { allHtml, rawHtml, wikiOnlyHtml, dbOnlyHtml, stripped };
    })()`,
    {
      window: { orca: { plugin: { request: async () => ({}), on: () => {} } }, addEventListener() {} },
      document: {
        getElementById: (id: string) => domMap[id] || null,
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener() {},
        documentElement: { lang: 'zh-CN' },
      },
      localStorage: { getItem: () => null, setItem() {} },
      navigator: { language: 'zh-CN' },
      console, Date, Math, JSON, Intl, Array, Object, Map, Set, RegExp, Number, String, Boolean, Promise, Error, setTimeout, clearTimeout,
      kbBody,
    },
  ) as { allHtml: string; rawHtml: string; wikiOnlyHtml: string; dbOnlyHtml: string; stripped: string }

  assert.ok(out.allHtml.includes('class="md-view kb-md-view"'), 'KB detail should render Markdown via shared renderer')
  assert.ok(out.allHtml.includes('<h2>一、仓库形态</h2>'), 'KB detail Markdown headings should render as h2')
  assert.ok(out.allHtml.includes('<strong>零源码 Vendor</strong>'), 'KB detail Markdown bold should render as strong')
  assert.ok(out.allHtml.includes('class="md-wikilink" data-open-kb="entries/entry-20b81f3571"'), 'Wiki [[entry-...]] should render as clickable internal wikilink')
  assert.ok(out.allHtml.includes('id="btn-kb-open-reader"'), 'KB detail toolbar should expose full reader modal trigger')
  assert.ok(out.rawHtml.includes('class="kb-doc-raw"'), 'KB detail rawMode should show raw source text')

  assert.ok(out.allHtml.includes('class="kb-fold kb-conflicts-fold has-open"'), 'Conflicts should render inside collapsible details fold')
  assert.ok(out.allHtml.includes('×3'), 'Duplicate conflict rows targeting the same candidate should be grouped with count badge')
  assert.ok(out.allHtml.includes('data-jump-triage-conflicts="1"'), 'Open conflicts should expose jump-to-resolve action')
  assert.equal(out.allHtml.includes('data-open-kb="candidate:'), false, 'candidate:* IDs in KB detail must never bind broken data-open-kb links')
  assert.ok(out.allHtml.includes('data-open-kb="mem-db-01"'), 'Real KB conflict targets should remain clickable via data-open-kb')

  assert.ok(out.allHtml.includes('storage-badge is-wiki') && out.allHtml.includes('storage-badge is-db'), 'KB list should clearly distinguish Wiki files and DB memories')
  assert.ok(out.allHtml.includes('id="kb-storage-select"') && out.allHtml.includes('value="wiki"') && out.allHtml.includes('value="memory"'), 'KB toolbar should provide compact Wiki/DB storage dropdown filter')
  assert.ok(out.wikiOnlyHtml.includes('Orca 插件架构硬约束') && !out.wikiOnlyHtml.includes('Windows spawn 用 close 事件'), 'Wiki storage filter should show only Wiki entries')
  assert.ok(out.dbOnlyHtml.includes('Windows spawn 用 close 事件') && !out.dbOnlyHtml.includes('Orca 插件架构硬约束'), 'DB storage filter should show only database memories')
  assert.equal(out.stripped.includes('##') || out.stripped.includes('**') || out.stripped.includes('`'), false, 'stripMarkdownPreview should strip raw Markdown tokens')
  assert.ok(out.stripped.includes('标题') && out.stripped.includes('粗体') && out.stripped.includes('规则'), 'stripMarkdownPreview should preserve clean readable copy')
})

test('wide Orca custom editor Markdown reader, preview file builder, and readerMode setting switching work end-to-end', async () => {
  const vm = await import('node:vm')
  const { mkdtempSync, existsSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')

  // 1. Manifest declares customEditors (.evolve-md -> reader.html) and readerMode setting
  const manifest = JSON.parse(readFileSync(resolve(repoRoot, 'orca-plugin.json'), 'utf8'))
  const editors = manifest.contributes?.customEditors || []
  assert.ok(
    editors.some((e: any) => e.id === 'evolve-reader' && e.entry === 'reader.html' && Array.isArray(e.extensions) && e.extensions.includes('.evolve-md')),
    'orca-plugin.json should declare evolve-reader customEditor for .evolve-md',
  )
  const readerSetting = (manifest.contributes?.settings || []).find((s: any) => s.key === 'readerMode')
  assert.ok(readerSetting && readerSetting.default === 'editor' && Array.isArray(readerSetting.enum) && readerSetting.enum.includes('modal'), 'readerMode setting should support editor and modal')

  // 2. reader.html stays self-contained inline without external scripts, stylesheets, or fetch()
  const readerHtml = readFileSync(resolve(repoRoot, 'reader.html'), 'utf8')
  assert.equal(/<script\b[^>]*\bsrc\s*=/i.test(readerHtml), false, 'reader.html must not load external scripts')
  assert.equal(/<link\b[^>]*rel\s*=\s*["']stylesheet["']/i.test(readerHtml), false, 'reader.html must not load external stylesheets')
  assert.equal(/\bfetch\s*\(/.test(readerHtml), false, 'reader.html must not call fetch() directly')
  assert.ok(readerHtml.includes('EVOLVE_READER_META') && readerHtml.includes('panel.translateText'), 'reader.html should parse metadata and wire translation RPC')

  // 3. Worker helper sanitizes slug safely and escapes --> inside metadata header
  const slug = main.sanitizePreviewSlug('../entries/entry-22936d9616?bad=1')
  assert.equal(slug.includes('..') || slug.includes('/') || slug.includes('\\'), false, 'preview slug must never contain path traversal')
  const docContent = main.buildPreviewDocumentContent({
    id: 'entries/entry-22936d9616',
    title: 'Test --> Title',
    meta: 'Wiki · entries/entry-22936d9616',
    storage: 'wiki',
    kbId: 'entries/entry-22936d9616',
    kbScope: 'project',
    text: '# Heading\nBody',
  })
  assert.ok(docContent.startsWith('<!-- EVOLVE_READER_META:') && !docContent.split('\n')[0].includes('Test -->'), 'metadata comment must escape --> safely')

  // 4. Worker panel.openMarkdownPreview writes .evolve/.preview/*.evolve-md and calls editor.open; degrades when unavailable
  const wsDir = mkdtempSync(join(tmpdir(), 'evolve-reader-ws-'))
  try {
    const openedPaths: string[] = []
    const postedCommands: any[] = []
    const handlers = new Map<string, (input: any, ctx: any) => Promise<any>>()
    const fakeOrca: any = {
      log() {},
      host: {
        has: (m: string) => m === 'editor.open' || m === 'workspace.readContext' || m === 'workspace.list',
        call: async (m: string, params: any) => {
          if (m === 'workspace.readContext') return { workspaceId: 'ws-1', branch: 'main', displayName: 'demo', terminals: [] }
          if (m === 'workspace.list') return { workspaces: [{ id: 'ws-1', kind: 'worktree', name: 'demo', path: wsDir, branch: 'main', hostId: 'local' }], truncated: false }
          if (m === 'editor.open') {
            openedPaths.push(params.path)
            return { opened: true }
          }
          return {}
        },
      },
      settings: { get: async () => 'zh-CN', set: async () => {} },
      storage: { get: async () => null, set: async () => {} },
      commands: { register: () => ({ dispose() {} }) },
      events: { on: () => ({ dispose() {} }) },
      panels: {
        handle: (name: string, fn: any) => {
          handlers.set(name, fn)
          return { dispose() {} }
        },
        post: (event: string, data: any) => {
          if (event === 'panel.command') postedCommands.push(data)
        },
      },
    }
    await main.default(fakeOrca)
    // Trigger workspace resolution via panel.status or openFile path setup: openMarkdownPreview uses activeWorkspace
    await handlers.get('panel.status')?.({}, { signal: new AbortController().signal })
    const previewRes = await handlers.get('panel.openMarkdownPreview')?.({
      id: 'entries/entry-22936d9616',
      title: '硬约束',
      meta: 'Wiki · entries/entry-22936d9616',
      storage: 'wiki',
      kbId: 'entries/entry-22936d9616',
      kbScope: 'project',
      sourcePath: 'wiki/entries/entry-22936d9616.md',
      text: '## 一、规则\n内容',
    }, { signal: new AbortController().signal })
    assert.equal(previewRes.opened, true, 'panel.openMarkdownPreview should open .evolve-md file via editor.open')
    assert.equal(openedPaths.length, 1)
    assert.ok(openedPaths[0].startsWith('.evolve/.preview/') && openedPaths[0].endsWith('.evolve-md'))
    assert.equal(existsSync(join(wsDir, openedPaths[0])), true, 'preview file should exist on disk')
    assert.equal(existsSync(join(wsDir, '.evolve', '.preview', '.gitignore')), true, 'preview dir should include .gitignore')

    // Heartbeat renews lease and cleanupPreview removes the preview file immediately while rejecting unsafe paths
    const hbRes = await handlers.get('panel.previewHeartbeat')?.({ path: openedPaths[0] }, { signal: new AbortController().signal })
    assert.equal(hbRes.ok, true)
    const badCleanup = await handlers.get('panel.cleanupPreview')?.({ path: '../outside.evolve-md' }, { signal: new AbortController().signal })
    assert.equal(badCleanup.removed, false, 'cleanupPreview must reject paths outside .evolve/.preview/')
    const cleanupRes = await handlers.get('panel.cleanupPreview')?.({ path: openedPaths[0] }, { signal: new AbortController().signal })
    assert.equal(cleanupRes.removed, true, 'cleanupPreview should delete the preview file immediately on tab close')
    assert.equal(existsSync(join(wsDir, openedPaths[0])), false, 'preview file should be deleted after cleanupPreview')

    // Source path verification accepts existing workspace files and rejects missing or outside files
    const { mkdirSync: mkDir, writeFileSync: writeF } = await import('node:fs')
    mkDir(join(wsDir, 'wiki', 'entries'), { recursive: true })
    writeF(join(wsDir, 'wiki', 'entries', 'entry-22936d9616.md'), '# rule', 'utf8')
    assert.equal(main.resolveWorkspaceSourcePath(wsDir, 'wiki/entries/entry-22936d9616.md'), 'wiki/entries/entry-22936d9616.md')
    assert.equal(main.resolveWorkspaceSourcePath(wsDir, '../escape.md'), '')
    assert.equal(main.resolveWorkspaceSourcePath(wsDir, 'wiki/entries/missing.md'), '')

    // file:/// Markdown links normalize into safe workspace-relative paths and reject outside/missing files
    const uriPath = `file:///${wsDir.replace(/\\/g, '/').replace(/^\/?/, '')}/wiki/entries/entry-22936d9616.md#L1-L5`
    const normOk = main.normalizeOpenFilePath(uriPath, wsDir)
    assert.equal(normOk.ok, true)
    if (normOk.ok) assert.equal(normOk.path, 'wiki/entries/entry-22936d9616.md')
    const normOutside = main.normalizeOpenFilePath('file:///C:/nonexistent/outside.ts', wsDir)
    assert.equal(normOutside.ok, false)

    // Relative paths resolve strictly against the original Markdown file's directory first (never .evolve/.preview/), then workspace root
    mkDir(join(wsDir, '.evolve', 'runs', 'ew-supplement-grill', 'run-001', 'outputs'), { recursive: true })
    writeF(join(wsDir, '.evolve', 'runs', 'ew-supplement-grill', 'run-001', 'report.md'), '# report', 'utf8')
    writeF(join(wsDir, '.evolve', 'runs', 'ew-supplement-grill', 'run-001', 'outputs', 'grill-report.md'), '# grill', 'utf8')
    writeF(join(wsDir, '.evolve', 'runs', 'ew-supplement-grill', 'run-001', 'outputs', 'terminology.md'), '# terms', 'utf8')
    const fromReport = main.normalizeOpenFilePath('outputs/grill-report.md', wsDir, {
      basePath: '.evolve/runs/ew-supplement-grill/run-001/report.md',
    })
    assert.equal(fromReport.ok, true)
    if (fromReport.ok) assert.equal(fromReport.path, '.evolve/runs/ew-supplement-grill/run-001/outputs/grill-report.md')
    const siblingInOutputs = main.normalizeOpenFilePath('./terminology.md', wsDir, {
      basePath: '.evolve/runs/ew-supplement-grill/run-001/outputs/grill-report.md',
    })
    assert.equal(siblingInOutputs.ok, true)
    if (siblingInOutputs.ok) assert.equal(siblingInOutputs.path, '.evolve/runs/ew-supplement-grill/run-001/outputs/terminology.md')
    // Preview cache path must never be used as basePath or sourcePath
    assert.equal(main.resolveWorkspaceSourcePath(wsDir, '.evolve/.preview/foo.evolve-md'), '')
    const missingFromPreview = main.normalizeOpenFilePath('./terminology.md', wsDir, {
      basePath: '.evolve/.preview/fake.evolve-md',
    })
    assert.equal(missingFromPreview.ok, false)

    const focusRes = await handlers.get('panel.focusKb')?.({ id: 'entries/entry-22936d9616', scope: 'project' }, { signal: new AbortController().signal })
    assert.equal(focusRes.ok, true)
    assert.deepEqual(postedCommands[0], { command: 'open-kb', id: 'entries/entry-22936d9616', scope: 'project' })
    await main.deactivate()
  } finally {
    rmSync(wsDir, { recursive: true, force: true })
  }

  // 5. Panel openMarkdownReader respects readerMode (editor vs modal) and falls back cleanly when editor unavailable
  const panelFiles = [
    'src/panel/core/i18n.js',
    'src/panel/core/state.js',
    'src/panel/core/capabilities.js',
    'src/panel/core/api.js',
    'src/panel/core/navigation.js',
    'src/panel/core/markdown.js',
    'src/panel/core/agent-launch.js',
    'src/panel/tabs/sessions.js',
    'src/panel/tabs/doctor.js',
  ]
  const combined = panelFiles.map((f) => readFileSync(resolve(repoRoot, f), 'utf8')).join('\n;\n')
  const makeEl = () => ({
    hidden: true, disabled: false, value: '', textContent: '', innerHTML: '', className: '',
    dataset: {} as Record<string, string>,
    classList: { toggle() {}, add() {}, remove() {} },
    addEventListener() {}, setAttribute() {}, querySelector: () => null, querySelectorAll: () => [],
  })
  const domMap: Record<string, ReturnType<typeof makeEl>> = {
    'artifact-backdrop': makeEl(), 'artifact-modal-title': makeEl(), 'artifact-modal-meta': makeEl(),
    'artifact-target-lang': makeEl(), 'artifact-translate-btn': makeEl(), 'artifact-translate-label': makeEl(),
    'artifact-toggle-view': makeEl(), 'artifact-toggle-raw': makeEl(), 'artifact-copy-btn': makeEl(),
    'artifact-open-editor-btn': makeEl(), 'artifact-modal-banner': makeEl(), 'artifact-modal-body': makeEl(),
    'floating-tooltip': makeEl(),
  }
  const previewRpcCalls: any[] = []
  let editorAvailable = true
  const routeRes = await vm.runInNewContext(
    `(async function() {
      ${combined}
      function loadActiveTab() {}
      function renderBody() {}
      function renderTabs() {}
      function refreshAll() {}
      function getCurrentWsPath() { return '/repo'; }

      state.readerMode = 'editor';
      const openedWide = await openMarkdownReader({ id: 'kb-1', title: 'Doc 1', text: '# Hello', forceMarkdown: true });
      const modalAfterWide = state.artifactModal.open;

      // Fallback when desktop editor unavailable
      editorAvailable = false;
      const openedFallback = await openMarkdownReader({ id: 'kb-2', title: 'Doc 2', text: '# Fallback', forceMarkdown: true });
      const modalAfterFallback = state.artifactModal.open;

      // Explicit modal mode never invokes panel.openMarkdownPreview
      closeArtifactModal();
      editorAvailable = true;
      await setReaderMode('modal');
      const countBeforeModal = previewRpcCalls.length;
      await openMarkdownReader({ id: 'kb-3', title: 'Doc 3', text: '# Modal Only', forceMarkdown: true });
      const callsInModalMode = previewRpcCalls.length - countBeforeModal;
      const modalAfterModalMode = state.artifactModal.open;

      // Doctor settings tab renders readerMode selector
      const docBody = makeEl();
      state.status = { state: 'connected', version: '0.12.0', apiVersion: 2, capabilities: [], workspace: { path: '/repo' } };
      renderDoctorTab(docBody, { storage: { mode: 'evolve' } });
      const hasReaderSettingSelect = docBody.innerHTML.includes('id="ui-reader-mode-select"');

      return { openedWide, modalAfterWide, openedFallback, modalAfterFallback, callsInModalMode, modalAfterModalMode, hasReaderSettingSelect };
    })()`,
    {
      window: {
        orca: {
          settings: { set: async () => {} },
          storage: { set: async () => {} },
          plugin: {
            request: async (name: string, input: any) => {
              if (name === 'panel.openMarkdownPreview') {
                previewRpcCalls.push(input)
                return editorAvailable ? { opened: true, path: '.evolve/.preview/doc.evolve-md' } : { opened: false, fallback: true }
              }
              return {}
            },
          },
        },
        addEventListener() {},
      },
      document: {
        getElementById: (id: string) => domMap[id] || null,
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener() {},
        documentElement: { lang: 'zh-CN' },
      },
      localStorage: { getItem: () => null, setItem() {} },
      navigator: { language: 'zh-CN' },
      console, Date, Math, JSON, Intl, Array, Object, Map, Set, RegExp, Number, String, Boolean, Promise, Error, setTimeout, clearTimeout,
      previewRpcCalls, makeEl,
      get editorAvailable() { return editorAvailable },
      set editorAvailable(v: boolean) { editorAvailable = v },
    },
  ) as any

  assert.equal(routeRes.openedWide, true)
  assert.equal(routeRes.modalAfterWide, false)
  assert.equal(routeRes.openedFallback, false)
  assert.equal(routeRes.modalAfterFallback, true)
  assert.equal(routeRes.callsInModalMode, 0)
  assert.equal(routeRes.modalAfterModalMode, true)
  assert.equal(routeRes.hasReaderSettingSelect, true)
})

test('workspace.changed posts workspace.switched without blocking on slow workspaces/select and coalesces rapid switches', async () => {
  const tmpRoot = mkdtempSync(resolve(tmpdir(), 'evolve-orca-switch-'))
  const wsARoot = resolve(tmpRoot, 'ws-a')
  const wsBRoot = resolve(tmpRoot, 'ws-b')
  const wsCRoot = resolve(tmpRoot, 'ws-c')
  mkdirSync(wsARoot, { recursive: true })
  mkdirSync(wsBRoot, { recursive: true })
  mkdirSync(wsCRoot, { recursive: true })
  try {
    const mockServerCli = resolve(tmpRoot, 'mock-switch-server.mjs')
    writeFileSync(
      mockServerCli,
      `
        import http from 'node:http';
        const token = process.env.EVOLVE_PANEL_TOKEN || '';
        const rootIdx = process.argv.indexOf('--root');
        let currentRoot = rootIdx !== -1 ? process.argv[rootIdx + 1] : process.cwd();
        const selectLog = [];
        const server = http.createServer((req, res) => {
          if (req.headers['x-evolve-token'] !== token) {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'unauthorized' }));
            return;
          }
          const url = new URL(req.url || '/', 'http://127.0.0.1');
          if (url.pathname === '/api/v1/events') {
            res.writeHead(200, { 'Content-Type': 'text/event-stream' });
            res.write(': ok\\n\\n');
            return;
          }
          if (url.pathname === '/api/v1/health') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ version: '0.12.0', apiVersion: 2, capabilities: [] }));
            return;
          }
          if (url.pathname === '/api/v1/workspaces/select' && req.method === 'POST') {
            let body = '';
            req.on('data', (chunk) => { body += chunk; });
            req.on('end', () => {
              const parsed = JSON.parse(body || '{}');
              setTimeout(() => {
                currentRoot = parsed.root || currentRoot;
                selectLog.push(currentRoot);
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true, root: currentRoot }));
              }, 220);
            });
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ currentRoot, selectLog, counts: {} }));
        });
        server.listen(0, '127.0.0.1', () => {
          const addr = server.address();
          process.stdout.write(JSON.stringify({ url: 'http://127.0.0.1:' + addr.port, root: currentRoot, apiVersion: 2 }) + '\\n');
        });
      `,
      'utf8',
    )

    main.resetWorkerCachesForTest()
    main.resetTrackedTasksForTest()
    const workspaces = [
      { id: 'ws-a', kind: 'worktree', name: 'repo-a', project: 'repo-a', path: wsARoot, branch: 'main', hostId: 'local' },
      { id: 'ws-b', kind: 'worktree', name: 'repo-b', project: 'repo-b', path: wsBRoot, branch: 'feat/b', hostId: 'local' },
      { id: 'ws-c', kind: 'worktree', name: 'repo-c', project: 'repo-c', path: wsCRoot, branch: 'feat/c', hostId: 'local' },
    ]
    let focusedId = 'ws-a'
    const host = mockHost({
      settings: { evolveBin: `"${process.execPath}" "${mockServerCli}"`, autoFollowWorkspace: true },
      results: {
        'workspace.readContext': () => {
          const ws = workspaces.find((w) => w.id === focusedId)!
          return { workspaceId: ws.id, branch: ws.branch, displayName: ws.name, terminals: [] }
        },
        'workspace.list': { workspaces, truncated: false },
        'statusBar.update': { ok: true },
      },
    })

    const worker = await mountWorker(main, { host })
    try {
      const initial = await worker.request('panel.status')
      assert.equal(initial.state, 'connected')
      assert.equal(initial.workspace.path, wsARoot)
      const switchedCountBefore = worker.posts.filter((p) => p.event === 'workspace.switched').length

      // Switch A -> B: workspace.switched must fire immediately without waiting for the 220ms backend select
      focusedId = 'ws-b'
      const t0 = Date.now()
      await worker.emit('workspace.changed', {
        context: { workspaceId: 'ws-b', branch: 'feat/b', displayName: 'repo-b', terminals: [] },
      })
      const emitElapsed = Date.now() - t0
      assert.ok(emitElapsed < 180, `workspace.changed should not block on slow workspaces/select (took ${emitElapsed}ms)`)
      const switchedPosts1 = worker.posts.filter((p) => p.event === 'workspace.switched').slice(switchedCountBefore)
      assert.equal(switchedPosts1.length, 1)
      assert.equal((switchedPosts1[0].payload as { workspaceId?: string }).workspaceId, 'ws-b')

      // Rapid switch B -> C while B's select is still in flight
      focusedId = 'ws-c'
      await worker.emit('workspace.changed', {
        context: { workspaceId: 'ws-c', branch: 'feat/c', displayName: 'repo-c', terminals: [] },
      })
      const switchedPosts2 = worker.posts.filter((p) => p.event === 'workspace.switched').slice(switchedCountBefore)
      assert.equal(switchedPosts2.length, 2)
      assert.equal((switchedPosts2[1].payload as { workspaceId?: string }).workspaceId, 'ws-c')

      // Subsequent bootstrap + GET must wait for coalesced select and read C (never stale A or B)
      const boot = await worker.request('panel.bootstrap')
      assert.equal(boot.status.state, 'connected')
      assert.equal(boot.status.workspace.path, wsCRoot)
      const ov = await worker.request('panel.request', { method: 'GET', path: '/api/v1/overview' })
      assert.equal(ov.status, 200)
      assert.equal((ov.data as { currentRoot?: string }).currentRoot, wsCRoot)
    } finally {
      await worker.deactivate()
    }
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

test('panel switches workspace immediately with cold skeleton and hot cached progress bar', async () => {
  const vm = await import('node:vm')
  const makeStubEl = () => {
    const el: Record<string, any> = {
      textContent: '',
      innerHTML: '',
      value: '',
      className: '',
      disabled: false,
      hidden: false,
      style: {} as Record<string, string>,
      dataset: {} as Record<string, string>,
      attributes: {} as Record<string, string>,
      classList: { add() {}, remove() {}, toggle() {}, contains() { return false } },
      setAttribute(k: string, v: string) { el.attributes[k] = v },
      removeAttribute(k: string) { delete el.attributes[k] },
      getAttribute(k: string) { return el.attributes[k] ?? null },
      addEventListener() {},
      removeEventListener() {},
      querySelector() { return null },
      querySelectorAll() { return [] },
      getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 20, bottom: 20 } },
      closest() { return null },
      matches() { return false },
    }
    return el
  }
  const elements = new Map<string, ReturnType<typeof makeStubEl>>()
  const getEl = (id: string) => {
    let el = elements.get(id)
    if (!el) {
      el = makeStubEl()
      if (id === 'ws-progress' || id === 'floating-tooltip') el.hidden = true
      elements.set(id, el)
    }
    return el
  }

  const hostEventHandlers = new Map<string, Array<(payload: unknown) => void>>()
  const pluginEventHandlers = new Map<string, Array<(payload: unknown) => void>>()
  let terminalReads = 0
  const bootstrapTabs: string[] = []
  let currentBootWorkspace = {
    workspaceId: 'ws-a',
    kind: 'worktree',
    project: 'proj-a',
    name: 'proj-a',
    branch: 'main',
    path: '/repo-a',
    hostId: 'local',
    remoteReason: null,
  }
  let bootGate: Promise<void> | null = null
  let releaseBootGate: (() => void) | null = null
  const lockBootGate = () => {
    bootGate = new Promise<void>((resolveGate) => { releaseBootGate = resolveGate })
  }
  const unlockBootGate = () => {
    const r = releaseBootGate
    bootGate = null
    releaseBootGate = null
    if (r) r()
  }

  const ctx: Record<string, unknown> = {
    window: {
      orca: {
        locale: 'zh-CN',
        on(event: string, fn: (payload: unknown) => void) {
          const list = hostEventHandlers.get(event) || []
          list.push(fn)
          hostEventHandlers.set(event, list)
          return { dispose() {} }
        },
        plugin: {
          on(event: string, fn: (payload: unknown) => void) {
            const list = pluginEventHandlers.get(event) || []
            list.push(fn)
            pluginEventHandlers.set(event, list)
            return { dispose() {} }
          },
          async request(method: string, payload?: unknown) {
            if (method === 'panel.listWorkspaceTerminals') terminalReads++
            if (method === 'panel.bootstrap') {
              if (payload && typeof payload === 'object' && 'tab' in payload && typeof payload.tab === 'string') {
                bootstrapTabs.push(payload.tab)
              }
              if (bootGate) await bootGate
              return {
                status: { state: 'connected', version: '0.12.0', apiVersion: 2, capabilities: ['telemetry'], workspace: currentBootWorkspace },
                snapshot: {},
                fresh: {},
              }
            }
            if (method === 'panel.tasks') return { tasks: [], externalLocks: [], modelContext: null }
            if (method === 'panel.request') {
              const p = payload as { path?: string }
              if (p?.path === '/api/v1/sessions') {
                return { status: 200, data: {
                  workflow: { sessions: [{ id: 'a1', objective: 'Workflow A', status: 'open', secretDetail: 'private-turn' }] },
                  managed: { sessions: [{ id: 'agent', turns: ['private-turn'] }] },
                } }
              }
              if (p?.path === '/api/v1/overview') {
                return { status: 200, data: { counts: { pendingChanges: currentBootWorkspace.workspaceId === 'ws-a' ? 2 : 0 } } }
              }
              if (p?.path === '/api/v1/triage') {
                return {
                  status: 200,
                  data: {
                    pendingChanges: [],
                    openConflicts: [],
                    reminders: [{ id: `rem-${currentBootWorkspace.workspaceId}`, message: `Hello ${currentBootWorkspace.project}` }],
                    unharvested: [],
                    closeoutJobs: [],
                    hookJobs: [],
                    harvests: [],
                  },
                }
              }
              if (p?.path === '/api/v1/wiki/changes') return { status: 200, data: [] }
              return { status: 200, data: {} }
            }
            return {}
          },
        },
        settings: { get: async (k: string) => (k === 'autoFollowWorkspace' ? true : null) },
        storage: { get: async () => null, set: async () => {} },
      },
      addEventListener() {},
      innerWidth: 800,
      innerHeight: 600,
    },
    navigator: { language: 'zh-CN' },
    document: {
      documentElement: { lang: 'zh-CN' },
      getElementById: getEl,
      addEventListener() {},
      querySelectorAll() { return [] },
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
    'src/panel/core/controls.js',
    'src/panel/core/capabilities.js',
    'src/panel/core/api.js',
    'src/panel/core/navigation.js',
    'src/panel/core/markdown.js',
    'src/panel/core/charts.js',
    'src/panel/core/command-bar.js',
    'src/panel/core/activity.js',
    'src/panel/core/agent-launch.js',
    'src/panel/tabs/triage.js',
    'src/panel/tabs/kb.js',
    'src/panel/tabs/telemetry.js',
    'src/panel/core/terminal-reading.js',
    'src/panel/tabs/terminals.js',
    'src/panel/tabs/sessions.js',
    'src/panel/tabs/codegraph.js',
    'src/panel/tabs/doctor.js',
    'src/panel/main.js',
  ]
  const src = files.map((f) => readFileSync(resolve(repoRoot, f), 'utf8')).join('\n;\n')
  vm.createContext(ctx)
  vm.runInContext(src, ctx)

  const tick = async () => {
    await new Promise((r) => setTimeout(r, 30))
  }
  await tick()

  ctx.TextEncoder = TextEncoder
  // Initial load renders Workspace A
  assert.equal(getEl('ws-name').textContent, 'proj-a')
  assert.equal(getEl('ws-progress').hidden, true)
  assert.match(getEl('body').innerHTML, /Hello proj-a/)

  // Same-workspace terminal change must NOT trigger skeleton or switching progress
  for (const fn of hostEventHandlers.get('workspace.changed') || []) {
    fn({ context: { workspaceId: 'ws-a', branch: 'main', displayName: 'proj-a', terminals: [{ id: 't-1' }] } })
  }
  assert.equal(getEl('ws-progress').hidden, true)
  assert.doesNotMatch(getEl('body').innerHTML, /ws-loading-shell/)

  // Cold switch A -> B: host workspace.changed updates header and renders skeleton immediately
  lockBootGate()
  const wsB = {
    workspaceId: 'ws-b',
    kind: 'worktree',
    project: 'proj-b',
    name: 'proj-b',
    branch: 'feat/fast',
    path: '/repo-b',
    hostId: 'local',
    remoteReason: null,
  }
  currentBootWorkspace = wsB
  for (const fn of hostEventHandlers.get('workspace.changed') || []) {
    fn({ context: { workspaceId: 'ws-b', branch: 'feat/fast', displayName: 'proj-b', terminals: [] } })
  }
  assert.equal(getEl('ws-name').textContent, 'proj-b')
  assert.equal(getEl('ws-branch').textContent, 'feat/fast')
  assert.equal(getEl('ws-progress').hidden, false)
  assert.match(getEl('status-dot').className, /switching/)
  assert.match(getEl('body').innerHTML, /ws-loading-shell/)
  assert.match(getEl('body').innerHTML, /skel-card/)
  assert.doesNotMatch(getEl('body').innerHTML, /Hello proj-a/)

  // Worker workspace.switched arrives and triggers refreshAll (still gated)
  for (const fn of pluginEventHandlers.get('workspace.switched') || []) {
    fn(wsB)
  }
  assert.equal(getEl('ws-progress').hidden, false)
  assert.match(getEl('body').innerHTML, /skel-card/)

  // Release bootstrap gate: real B data renders and progress clears
  unlockBootGate()
  await tick()
  assert.equal(getEl('ws-progress').hidden, true)
  assert.match(getEl('status-dot').className, /\bok\b/)
  assert.match(getEl('body').innerHTML, /Hello proj-b/)

  // Hot switch B -> A (cached in workspaceMemoryCache): renders cached A immediately + top progress bar, NO skeleton flash
  lockBootGate()
  currentBootWorkspace = {
    workspaceId: 'ws-a',
    kind: 'worktree',
    project: 'proj-a',
    name: 'proj-a',
    branch: 'main',
    path: '/repo-a',
    hostId: 'local',
    remoteReason: null,
  }
  for (const fn of hostEventHandlers.get('workspace.changed') || []) {
    fn({ context: { workspaceId: 'ws-a', branch: 'main', displayName: 'proj-a', terminals: [] } })
  }
  assert.equal(getEl('ws-name').textContent, 'proj-a')
  assert.equal(getEl('ws-progress').hidden, false)
  assert.match(getEl('body').innerHTML, /Hello proj-a/)
  assert.doesNotMatch(getEl('body').innerHTML, /skel-card/)

  for (const fn of pluginEventHandlers.get('workspace.switched') || []) {
    fn(currentBootWorkspace)
  }
  unlockBootGate()
  await tick()
  assert.equal(getEl('ws-progress').hidden, true)
  assert.match(getEl('status-dot').className, /\bok\b/)

  await vm.runInContext(`state.tab = 'sessions'; loadActiveTab()`, ctx)
  assert.equal(terminalReads, 0, 'workflow tier should not spawn terminal discovery')
  for (const fn of hostEventHandlers.get('workspace.changed') || []) {
    fn({ context: { workspaceId: 'ws-b', displayName: 'proj-b', terminals: [] } })
  }
  const previewSetup = vm.runInContext(`state.sessionTier = 'terminals'; terminalSetup(terminalMonitor)`, ctx)
  assert.match(previewSetup, /正在确认工作区/)
  await vm.runInContext(`Promise.all([loadWorkspaceTerminals(true), loadOmpSessions(), loadAgySessions()])`, ctx)
  assert.equal(terminalReads, 0, 'cached host preview must wait for worker confirmation')
  vm.runInContext(`state.sessionTier = 'workflow'`, ctx)
  // Deliver the old bootstrap without a worker switch, then advance only the confirmation timers.
  const timers = new Map<number, () => Promise<void>>()
  const clock = vm.runInContext(`(() => {
    const realSet = setTimeout, realClear = clearTimeout;
    return { install(timers) {
      setTimeout = (fn, ms) => {
        if (![700, 1400, 2100].includes(ms)) return realSet(fn, ms);
        timers.set(ms, fn);
        return ms;
      };
      clearTimeout = id => { if (!timers.delete(id)) realClear(id); };
    }, restore() { setTimeout = realSet; clearTimeout = realClear; } };
  })()`, ctx)
  const advance = async (ms: number) => {
    const callback = timers.get(ms)
    assert.ok(callback, `expected confirmation after ${ms} ms`)
    timers.delete(ms)
    await callback()
  }
  clock.install(timers)
  const wsA = currentBootWorkspace
  try {
    await vm.runInContext(`refreshAll(false, { checkStatus: true })`, ctx)
    assert.equal(getEl('ws-progress').hidden, false)
    assert.doesNotMatch(getEl('body').innerHTML, /Workflow A/)
    currentBootWorkspace = wsB
    await advance(1400)
    assert.equal(getEl('ws-progress').hidden, true)
    assert.doesNotMatch(vm.runInContext(`terminalSetup(terminalMonitor)`, ctx), /正在确认工作区|远程工作区只读/)
    const preview = (workspaceId: string) => {
      for (const fn of hostEventHandlers.get('workspace.changed') || []) fn({ context: { workspaceId, terminals: [] } })
    }
    preview('ws-a')
    await advance(700)
    await advance(1400)
    await advance(2100)
    assert.match(getEl('body').innerHTML, /未能确认当前工作区/)
    assert.equal(timers.size, 0)
    preview('ws-b')
    await advance(700)
    preview('ws-a')
    await advance(700)
    preview('ws-b')
    assert.equal(timers.has(1400), false, 'new preview cancels the old project retry')
    currentBootWorkspace = wsA
    for (const fn of pluginEventHandlers.get('workspace.switched') || []) fn(wsA)
    await tick()
    assert.equal(timers.size, 0)
  } finally { clock.restore() }
  const preview = vm.runInContext(`state.data.triage = { large: '界'.repeat(500000) }; buildPersistableSnapshot()`, ctx)
  assert.match(JSON.stringify(preview), /Workflow A/)
  assert.doesNotMatch(JSON.stringify(preview), /private-turn|界/)
  // Recreate a storage-only cache hit with no worker response available.
  vm.runInContext(`cancelIdlePrefetch(); persistedSnapshots['/repo-a'] = buildPersistableSnapshot();
    beginWorkspaceSwitch({workspaceId:'ws-other', hostId:'local', path:'/repo-a'});
    workspaceMemoryCache.clear()`, ctx)
  assert.doesNotMatch(getEl('body').innerHTML, /Workflow A/)
  const start = performance.now()
  vm.runInContext(`beginWorkspaceSwitch({workspaceId:'ws-a', hostId:'local', path:'/repo-a'})`, ctx)
  const elapsed = performance.now() - start
  assert.match(getEl('body').innerHTML, /Workflow A/)
  assert.doesNotMatch(getEl('body').innerHTML, /skel-card/)
  console.log(`Cached workflow preview rendered synchronously in ${elapsed.toFixed(1)} ms`)
  assert.equal(vm.runInContext(`isSameWorkspaceRef('/repo-a', 'ws-other')`, ctx), false)
  const pendingOverview = vm.runInContext(`(() => {
    const original = window.orca.plugin.request;
    const { promise: gate, resolve: release } = Promise.withResolvers();
    window.orca.plugin.request = (name, payload) => payload?.path === '/api/v1/overview' ? gate : original(name, payload);
    const done = refreshAll(false, { checkStatus: true });
    return { done, release };
  })()`, ctx)
  await nextTurn()
  assert.equal(getEl('ws-progress').hidden, true, 'badge counts must not hold the active page open')
  assert.equal(bootstrapTabs.at(-1), 'sessions')
  pendingOverview.release({ status: 200, data: { counts: {} } })
  await pendingOverview.done
  vm.runInContext(`cancelIdlePrefetch(); clearTimeout(persistSnapshotTimer)`, ctx)
})

test('sealed artifacts collapse by default when many, apply dynamic prefix/suffix ellipsis, and expose full name on hover', async () => {
  const vm = await import('node:vm')
  const makeStubEl = () => {
    const el: Record<string, any> = {
      innerHTML: '',
      textContent: '',
      value: '',
      hidden: false,
      disabled: false,
      checked: false,
      open: false,
      className: '',
      style: {},
      dataset: {},
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      addEventListener() {},
      querySelector: () => null,
      querySelectorAll: () => [],
      setAttribute() {},
      removeAttribute() {},
      getAttribute: () => null,
      focus() {},
      closest: () => null,
    }
    return el
  }
  const elements: Record<string, Record<string, any>> = {
    'floating-tooltip': makeStubEl(),
  }
  const ctx: Record<string, unknown> = {
    window: {
      orca: { locale: 'zh-CN', storage: { get: async () => null, set: async () => {} } },
      addEventListener() {},
      innerWidth: 420,
      innerHeight: 800,
    },
    document: {
      documentElement: { lang: 'zh-CN' },
      getElementById: (id: string) => elements[id] || null,
      addEventListener() {},
      querySelector: () => null,
      querySelectorAll: () => [],
    },
    requestAnimationFrame: (fn: () => void) => fn(),
    setTimeout,
    clearTimeout,
    Date,
    Math,
    JSON,
    Map,
    Set,
    Array,
    Object,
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
    'src/panel/core/agent-launch.js',
    'src/panel/tabs/sessions.js',
  ]
  const combined = files.map((f) => readFileSync(resolve(repoRoot, f), 'utf8')).join('\n;\n')

  const res = vm.runInNewContext(
    `(function() {
      ${combined}
      function renderBody() {}
      function renderTabs() {}
      function refreshAll() {}
      function loadActiveTab() {}

      // 1. Dynamic ellipsis: majority shared prefix (like 17 art-<uuid> + 3 aliased)
      const uuidBatch = [
        'current-grill (art-60db39c5-9e3f-4b1a-8c2d-000000000001)',
        'upstream-context (art-19fb40f6-f2a1-4c9b-9d1e-000000000002)',
        'current-plan (art-a90a84bb-46c2-4d3e-8f4a-000000000003)',
        'art-698a973e-74fb-45c9-9819-5a5cd1c876e1',
        'art-d113f561-ca86-44ef-b053-3dc8b072e132',
        'art-2b170aa9-8340-4575-8ce3-ed9f51f185c4',
        'art-570b2bd9-606f-4e82-9987-8cd9030a9bf2',
        'art-1a62565c-b4a3-4bfc-8797-987128772cc0',
        'art-2926a820-d8f0-4ff3-91bb-2796da996ef6',
        'art-c25e8cde-6ee3-4ddc-8f43-c3cf3c13c4c9',
      ];
      const uuidOut = compactDynamicLabels(uuidBatch, 22);

      // 2. Shared prefix with short outlier
      const prefixOut = compactDynamicLabels([
        'outputs/phase-01/review-architecture.md',
        'outputs/phase-01/review-security.md',
        'outputs/phase-01/review-performance.md',
        'outputs/phase-01/review-testing.md',
        'summary.md',
      ], 22);

      // 3. Shared suffix with short outlier
      const suffixOut = compactDynamicLabels([
        'authentication-module-architecture-review-report.md',
        'database-migration-architecture-review-report.md',
        'payment-gateway-architecture-review-report.md',
        'notification-worker-architecture-review-report.md',
        'notes.md',
      ], 22);

      // 4. Both shared prefix and shared suffix
      const bothOut = compactDynamicLabels([
        'evolve-session-2026-12-08-auth-verification-report.md',
        'evolve-session-2026-12-08-billing-verification-report.md',
        'evolve-session-2026-12-08-search-verification-report.md',
        'evolve-session-2026-12-08-cache-verification-report.md',
      ], 22);

      // 5. Mixed list: prefix cluster + suffix cluster in the same list
      const mixedOut = compactDynamicLabels([
        'outputs/phase-01/review-architecture.md',
        'outputs/phase-01/review-security.md',
        'outputs/phase-01/review-performance.md',
        'outputs/phase-01/review-testing.md',
        'authentication-service-spec-v2.json',
        'authorization-service-spec-v2.json',
        'billing-service-spec-v2.json',
        'notification-service-spec-v2.json',
      ], 22);

      // 6. Near-identical version suffix keeps readable context
      const versionOut = compactDynamicLabels([
        'project-alpha-architecture-report-v1.md',
        'project-alpha-architecture-report-v2.md',
        'project-alpha-architecture-report-v3.md',
      ], 22);

      // 7. Duplicates and CJK visual width safety
      const dupOut = compactDynamicLabels([
        'very-long-duplicate-artifact-name-0001.md',
        'very-long-duplicate-artifact-name-0001.md',
      ], 22);
      const cjkOut = compactDynamicLabels([
        '架构评审报告-用户认证模块详细设计方案文档.md',
        '架构评审报告-支付网关模块详细设计方案文档.md',
        '架构评审报告-通知中心模块详细设计方案文档.md',
      ], 22);

      // 8. Render workflow session details with <= 6 vs > 6 (22) sealed artifacts
      state.status = { state: 'connected', version: '0.12.0', apiVersion: 1, capabilities: ['sessions'], workspace: { path: '/repo' } };
      state.sessionTier = 'workflow';

      const fewArtifacts = {};
      for (let i = 1; i <= 4; i += 1) {
        fewArtifacts['art-00000000-0000-4000-8000-00000000000' + i] = { run_id: 'run-001', path: 'outputs/item-' + i + '.md' };
      }
      const fewHtml = renderSessionWfDetailInner({
        loading: false,
        error: null,
        id: 'ew-few',
        data: { id: 'ew-few', status: 'active', steps: [], runs: [], artifacts: fewArtifacts },
      }, null);

      const manyArtifacts = {};
      const manyAliases = { 'current-plan': 'art-60db39c5-9e3f-4b1a-8c2d-000000000001' };
      manyArtifacts['art-60db39c5-9e3f-4b1a-8c2d-000000000001'] = { run_id: 'run-001', path: 'outputs/plan.md' };
      for (let i = 2; i <= 22; i += 1) {
        const suffix = String(i).padStart(12, '0');
        manyArtifacts['art-698a973e-74fb-45c9-9819-' + suffix] = { run_id: 'run-002', path: 'outputs/part-' + i + '.json' };
      }
      const manyCollapsedHtml = renderSessionWfDetailInner({
        loading: false,
        error: null,
        id: 'ew-many',
        data: { id: 'ew-many', status: 'active', steps: [], runs: [], aliases: manyAliases, artifacts: manyArtifacts },
      }, null);

      state.wfArtifactsExpanded['ew-many'] = true;
      const manyExpandedHtml = renderSessionWfDetailInner({
        loading: false,
        error: null,
        id: 'ew-many',
        data: { id: 'ew-many', status: 'active', steps: [], runs: [], aliases: manyAliases, artifacts: manyArtifacts },
      }, null);

      return { uuidOut, prefixOut, suffixOut, bothOut, mixedOut, versionOut, dupOut, cjkOut, fewHtml, manyCollapsedHtml, manyExpandedHtml };
    })()`,
    ctx,
  )

  // Majority prefix: aliased names keep alias prefix; art-* UUIDs omit shared art- prefix and stay <= 22 chars
  assert.ok(res.uuidOut[0].startsWith('current-grill'), `alias should remain readable, got ${res.uuidOut[0]}`)
  assert.ok(res.uuidOut[0].length <= 22, `alias chip must fit max length, got ${res.uuidOut[0]}`)
  assert.ok(res.uuidOut[3].startsWith('…698a973e'), `majority art- prefix should be dynamically omitted, got ${res.uuidOut[3]}`)
  assert.ok(res.uuidOut[3].length <= 22, `UUID chip must fit max length, got ${res.uuidOut[3]}`)
  assert.notEqual(res.uuidOut[3], res.uuidOut[4], 'distinct UUID chips must stay distinguishable')

  // Shared prefix + short outlier
  assert.deepEqual(Array.from(res.prefixOut), ['…architecture.md', '…security.md', '…performance.md', '…testing.md', 'summary.md'])

  // Shared suffix + short outlier
  assert.deepEqual(Array.from(res.suffixOut), ['authentication-module…', 'database-migration…', 'payment-gateway…', 'notification-worker…', 'notes.md'])

  // Both shared prefix and shared suffix
  assert.deepEqual(Array.from(res.bothOut), ['…auth…', '…billing…', '…search…', '…cache…'])

  // Mixed prefix cluster + suffix cluster in one list
  assert.deepEqual(Array.from(res.mixedOut), [
    '…architecture.md',
    '…security.md',
    '…performance.md',
    '…testing.md',
    'authentication…',
    'authorization…',
    'billing…',
    'notification…',
  ])

  // Near-identical versions keep a readable token of context
  assert.deepEqual(Array.from(res.versionOut), ['…report-v1.md', '…report-v2.md', '…report-v3.md'])

  // Duplicate safety and CJK width
  assert.ok(res.dupOut[0].length <= 22 && res.dupOut[0].endsWith('…') && !res.dupOut[0].startsWith('…'))
  assert.ok(res.cjkOut[0].startsWith('…') && res.cjkOut[0].includes('用户认证'), `CJK shared prefix/suffix omitted cleanly: ${res.cjkOut[0]}`)

  // Render assertions: <= 6 expanded by default, > 6 collapsed by default, user expansion persisted
  assert.match(res.fewHtml, /<details class="kb-fold wf-artifacts-fold" data-wf-artifacts-fold="ew-few" open>/, 'few sealed artifacts (<=6) should be expanded by default')
  assert.match(res.manyCollapsedHtml, /<details class="kb-fold wf-artifacts-fold" data-wf-artifacts-fold="ew-many">/, 'many sealed artifacts (>6) should be collapsed by default')
  assert.match(res.manyExpandedHtml, /<details class="kb-fold wf-artifacts-fold" data-wf-artifacts-fold="ew-many" open>/, 'manual expansion state should be respected on re-render')

  // All 22 artifacts rendered (no silent 20-item cutoff), full name in data-tip, no native title attr
  const chipCount = (res.manyCollapsedHtml.match(/class="link-chip wf-artifact-chip"/g) || []).length
  assert.equal(chipCount, 22, 'all 22 sealed artifacts should be rendered inside the collapsible container')
  assert.ok(
    res.manyCollapsedHtml.includes('data-tip="current-plan (art-60db39c5-9e3f-4b1a-8c2d-000000000001)'),
    'hover tooltip must display the full untruncated aliased artifact name',
  )
  assert.ok(
    res.manyCollapsedHtml.includes('data-tip="art-698a973e-74fb-45c9-9819-000000000022'),
    'hover tooltip must display the full untruncated UUID artifact name including item #22',
  )
  assert.doesNotMatch(res.manyCollapsedHtml, /\btitle=/, 'sealed artifact chips must use floating data-tip instead of native title')
})

test('workflow execution progress scans waves, evidence summaries, and sibling worktree changes end-to-end', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const vm = await import('node:vm')
  const workerMod = await import('./worker.ts')

  // 1. Git porcelain parsers handle UTF-8 Chinese worktree paths and renames cleanly
  const parsedWts = workerMod.parseGitWorktreeListPorcelain([
    'worktree C:/repo/zjjg-zbgs',
    'HEAD 1111111111111111111111111111111111111111',
    'branch refs/heads/feat/12月迭代',
    '',
    'worktree C:/repo/zjjg-zbgs/装备下料补重',
    'HEAD 2222222222222222222222222222222222222222',
    'branch refs/heads/zjl/装备下料补重',
    '',
  ].join('\n'))
  assert.equal(parsedWts.length, 2)
  assert.equal(parsedWts[1].branch, 'zjl/装备下料补重')
  assert.deepEqual(
    workerMod.parseGitStatusPorcelain(' M quality-common/A.java\n?? modules/B.java\nR  old/C.java -> new/C.java\n'),
    ['quality-common/A.java', 'modules/B.java', 'new/C.java'],
  )

  // 2. Real temp workspace + sibling worktree fixture
  const baseTmp = mkdtempSync(join(tmpdir(), 'evolve-wf-progress-'))
  try {
    const mainRoot = join(baseTmp, 'main-repo')
    const siblingWt = join(baseTmp, '装备下料补重')
    const planOut = join(mainRoot, '.evolve', 'runs', 'ew-supplement-grill', 'run-002', 'outputs')
    const planTasks = join(planOut, 'tasks')
    const execSum = join(mainRoot, '.evolve', 'runs', 'ew-supplement-grill', 'run-003', 'evidence', 'summaries')
    mkdirSync(planTasks, { recursive: true })
    mkdirSync(execSum, { recursive: true })
    mkdirSync(siblingWt, { recursive: true })

    writeFileSync(join(planOut, 'plan.json'), JSON.stringify({
      session_id: 'ew-supplement-grill',
      objective: 'Phase 1 in 装备下料补重',
      task_ids: ['TASK-001', 'TASK-002', 'TASK-004', 'TASK-005', 'TASK-003'],
    }), 'utf8')
    writeFileSync(join(planOut, 'waves.json'), JSON.stringify({
      waves: [
        { id: 'wave-1', order: 1, name: 'DDL & Common Callback', phase: 'Phase 1', task_ids: ['TASK-001'], depends_on_waves: [] },
        { id: 'wave-2', order: 2, name: 'Snapshot, H5 & Dedup', phase: 'Phase 1', task_ids: ['TASK-002', 'TASK-004', 'TASK-005'], depends_on_waves: ['wave-1'] },
        { id: 'wave-3', order: 3, name: 'Integration & Verify', phase: 'Phase 1', task_ids: ['TASK-003'], depends_on_waves: ['wave-2'] },
      ],
    }), 'utf8')
    const writeTask = (id: string, title: string, wave: string, deps: string[], files: string[]) => {
      writeFileSync(join(planTasks, `${id}.json`), JSON.stringify({
        id,
        title,
        depends_on: deps,
        files: files.map((p) => ({ path: p, action: 'modify' })),
        meta: { wave, phase: 'Phase 1' },
      }), 'utf8')
    }
    writeTask('TASK-001', 'DDL & quality-common', 'wave-1', [], ['quality-common/Callback.java'])
    writeTask('TASK-002', 'Snapshot calculator', 'wave-2', ['TASK-001'], ['service/SnapshotCalc.java'])
    writeTask('TASK-004', 'H5 self-check hook', 'wave-2', ['TASK-001'], ['service/SelfCheckHook.java'])
    writeTask('TASK-005', 'Supplement dedup', 'wave-2', ['TASK-001'], ['service/DedupGuard.java'])
    writeTask('TASK-003', 'End-to-end verify', 'wave-3', ['TASK-002', 'TASK-004', 'TASK-005'], ['service/VerifyTest.java'])

    // Wave 1 TASK-001 already wrote its summary in current workspace
    writeFileSync(join(execSum, 'TASK-001.md'), '# TASK-001 Summary\nDone.\n', 'utf8')

    // Mock git runner: mainRoot is clean, siblingWt has active dirty edits for TASK-002 and TASK-004
    const norm = (p: string) => p.replace(/\\/g, '/').toLowerCase()
    const gitRunner = async (cwd: string, args: string[]) => {
      if (args.includes('worktree')) {
        return {
          ok: true,
          stdout: [
            `worktree ${mainRoot.replace(/\\/g, '/')}`,
            'HEAD 1111111',
            'branch refs/heads/feat/12月迭代',
            '',
            `worktree ${siblingWt.replace(/\\/g, '/')}`,
            'HEAD 2222222',
            'branch refs/heads/zjl/装备下料补重',
            '',
          ].join('\n'),
        }
      }
      if (args.includes('status')) {
        if (norm(cwd) === norm(siblingWt)) {
          return { ok: true, stdout: ' M service/SnapshotCalc.java\n M service/SelfCheckHook.java\n' }
        }
        return { ok: true, stdout: '' }
      }
      if (args.includes('log')) {
        return { ok: true, stdout: '' }
      }
      return { ok: false, stdout: '' }
    }

    const liveProg = await workerMod.inspectWorkflowExecutionProgress(
      mainRoot,
      {
        sessionId: 'ew-supplement-grill',
        planRunId: 'run-002',
        executeRunId: 'run-003',
        executeRunStatus: 'running',
        executeStartedAt: '2026-12-08T09:21:04.329Z',
      },
      { gitRunner },
    )

    assert.equal(liveProg.available, true)
    assert.equal(liveProg.totalTasks, 5)
    assert.equal(liveProg.completedTasks, 1)
    assert.equal(liveProg.activeWaveId, 'wave-2')
    assert.equal(liveProg.waves[0].status, 'completed')
    assert.equal(liveProg.waves[0].tasks[0].source, 'evidence-summary')
    assert.equal(liveProg.waves[1].status, 'running')
    assert.equal(liveProg.waves[1].tasks[0].status, 'active')
    assert.equal(liveProg.waves[1].tasks[0].source, 'worktree-diff')
    assert.equal(liveProg.waves[1].tasks[0].worktreeName, '装备下料补重')
    assert.equal(liveProg.waves[1].tasks[1].source, 'worktree-diff')
    assert.equal(liveProg.waves[2].status, 'pending')

    const siblingAct = liveProg.worktrees.find((w) => !w.isCurrent)
    assert.ok(siblingAct, 'sibling worktree with matching dirty edits must be detected')
    assert.equal(siblingAct.name, '装备下料补重')
    assert.equal(siblingAct.branch, 'zjl/装备下料补重')
    assert.deepEqual(siblingAct.matchedTasks, ['TASK-002', 'TASK-004'])

    // Regression: shared file modified by a completed earlier task / different target_worktree / unmet depends_on
    // must NOT falsely promote a downstream wave (e.g. W6 TASK-008) to active/running.
    writeFileSync(join(planOut, 'waves.json'), JSON.stringify({
      waves: [
        { wave_id: 'W1', workstream: 'R1', target_worktree: siblingWt, tasks: ['TASK-001'] },
        { wave_id: 'W2', workstream: 'R1', target_worktree: siblingWt, tasks: ['TASK-002', 'TASK-004'] },
        { wave_id: 'W5', workstream: 'R2', target_worktree: mainRoot, tasks: ['TASK-007'] },
        { wave_id: 'W6', workstream: 'R2', target_worktree: mainRoot, tasks: ['TASK-008'] },
      ],
    }), 'utf8')
    writeFileSync(join(planTasks, 'TASK-007.json'), JSON.stringify({
      id: 'TASK-007',
      title: 'R2 base',
      depends_on: ['TASK-004'],
      files: ['service/R2Base.java'],
      meta: { workstream: 'R2', target_worktree: mainRoot },
    }), 'utf8')
    writeFileSync(join(planTasks, 'TASK-008.json'), JSON.stringify({
      id: 'TASK-008',
      title: 'R2 shares SelfCheckHook with completed TASK-004',
      depends_on: ['TASK-007'],
      files: ['service/SelfCheckHook.java'],
      meta: { workstream: 'R2', target_worktree: mainRoot },
    }), 'utf8')
    writeFileSync(join(execSum, 'TASK-004.md'), '# TASK-004 Summary\nDone.\n', 'utf8')

    const guardedProg = await workerMod.inspectWorkflowExecutionProgress(
      mainRoot,
      {
        sessionId: 'ew-supplement-grill',
        planRunId: 'run-002',
        executeRunId: 'run-003',
        executeRunStatus: 'running',
      },
      { gitRunner },
    )
    const w6 = guardedProg.waves.find((w) => w.id === 'W6')
    assert.ok(w6, 'W6 parsed from wave_id field')
    assert.equal(w6.phase, 'R2', 'workstream should map to wave phase badge')
    assert.equal(w6.status, 'pending', 'W6 must stay pending when TASK-007 is incomplete and dirty file is in sibling worktree / owned by completed TASK-004')
    assert.equal(w6.tasks[0].status, 'pending')
    const guardedSibling = guardedProg.worktrees.find((w) => !w.isCurrent)
    assert.ok(guardedSibling && !guardedSibling.matchedTasks.includes('TASK-008'), 'sibling worktree must not claim tasks bound to another target_worktree')

    // Path traversal rejection
    const badProg = await workerMod.inspectWorkflowExecutionProgress(mainRoot, { sessionId: '../escape' }, { gitRunner })
    assert.equal(badProg.available, false)
    assert.equal(badProg.reason, 'invalid_session_id')

    // Local unsealed run file reading (evidence/summaries/TASK-001.md + traversal guard)
    const readOk = workerMod.readLocalRunFile([mainRoot], {
      sessionId: 'ew-supplement-grill',
      runId: 'run-003',
      relativePath: 'evidence/summaries/TASK-001.md',
    })
    assert.equal(readOk.found, true)
    assert.match(readOk.content || '', /TASK-001 Summary/)
    assert.equal(readOk.filePath, '.evolve/runs/ew-supplement-grill/run-003/evidence/summaries/TASK-001.md')
    const readBlocked = workerMod.readLocalRunFile([mainRoot], {
      sessionId: 'ew-supplement-grill',
      runId: 'run-003',
      relativePath: '../../secrets.txt',
    })
    assert.equal(readBlocked.found, false)

    // 3. Frontend rendering of wave progress + sibling worktree activity
    const makeStubEl = () => ({
      innerHTML: '',
      textContent: '',
      hidden: false,
      style: {},
      dataset: {},
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      addEventListener() {},
      querySelector: () => null,
      querySelectorAll: () => [],
    })
    const ctx: Record<string, unknown> = {
      window: { orca: { locale: 'zh-CN' }, addEventListener() {} },
      document: { documentElement: { lang: 'zh-CN' }, getElementById: () => makeStubEl(), addEventListener() {} },
      requestAnimationFrame: (fn: () => void) => fn(),
      setTimeout,
      clearTimeout,
      Date,
      Math,
      JSON,
      Map,
      Set,
      Array,
      Object,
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
      'src/panel/core/agent-launch.js',
      'src/panel/tabs/sessions.js',
    ]
    const combined = files.map((f) => readFileSync(resolve(repoRoot, f), 'utf8')).join('\n;\n')
    const renderedHtml = vm.runInNewContext(
      `(function(progData) {
        ${combined}
        function renderBody() {}
        state.wfSelectedStepId = 'ew-execute-r1';
        state.wfExecProgress = { sessionId: 'ew-supplement-grill', runId: 'run-003', loading: false, error: null, data: progData };
        return renderSessionWfDetailInner({
          loading: false,
          error: null,
          id: 'ew-supplement-grill',
          data: {
            id: 'ew-supplement-grill',
            status: 'active',
            steps: [
              { id: 'ew-plan-1', command: 'ew-plan', status: 'completed' },
              { id: 'ew-execute-r1', command: 'ew-execute', status: 'running' },
            ],
            runs: [
              { id: 'run-002', step_id: 'ew-plan-1', status: 'completed' },
              { id: 'run-003', step_id: 'ew-execute-r1', status: 'running', started_at: '2026-12-08T09:21:04.329Z' },
            ],
            artifacts: {},
          },
        }, null);
      })`,
      ctx,
    )(liveProg) as string

    assert.ok(renderedHtml.includes('1/5 · W2'), 'ew-execute step header should display compact task/wave summary pill')
    assert.ok(renderedHtml.includes('波次与任务进度'), 'ew-execute run card should render wave & task progress section')
    assert.ok(renderedHtml.includes('装备下料补重') && renderedHtml.includes('其他 Worktree'), 'sibling worktree activity should be surfaced')
    assert.ok(renderedHtml.includes('TASK-001') && renderedHtml.includes('TASK-002') && renderedHtml.includes('改动中'), 'completed and actively edited tasks should be rendered')
    assert.doesNotMatch(renderedHtml, /\btitle=/, 'wave progress UI must use floating data-tip without native title')
  } finally {
    rmSync(baseTmp, { recursive: true, force: true })
  }
})

test('inspectWorkflowExecutionProgress and sessions UI handle partial phased execution and multi-run cumulative merging', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const vm = await import('node:vm')
  const workerMod = await import('./worker.ts')
  const baseTmp = mkdtempSync(join(tmpdir(), 'evolve-orca-wf-partial-'))
  try {
    const root = join(baseTmp, 'repo')
    const planOut = join(root, '.evolve', 'runs', 'ew-phased', 'run-002', 'outputs')
    const planTasks = join(planOut, 'tasks')
    const run3Out = join(root, '.evolve', 'runs', 'ew-phased', 'run-003', 'outputs')
    const run3Sum = join(root, '.evolve', 'runs', 'ew-phased', 'run-003', 'evidence', 'summaries')
    const run6Out = join(root, '.evolve', 'runs', 'ew-phased', 'run-006', 'outputs')
    const run6Sum = join(root, '.evolve', 'runs', 'ew-phased', 'run-006', 'evidence', 'summaries')
    mkdirSync(planTasks, { recursive: true })
    mkdirSync(run3Out, { recursive: true })
    mkdirSync(run3Sum, { recursive: true })
    mkdirSync(run6Out, { recursive: true })
    mkdirSync(run6Sum, { recursive: true })

    writeFileSync(join(planOut, 'waves.json'), JSON.stringify({
      waves: [
        { id: 'W1', order: 1, name: 'R1 Core', phase: 'R1', task_ids: ['TASK-001'], depends_on_waves: [] },
        { id: 'W2', order: 2, name: 'R1 Verify', phase: 'R1', task_ids: ['TASK-002'], depends_on_waves: ['W1'] },
        { id: 'W5', order: 5, name: 'R2 Core', phase: 'R2', task_ids: ['TASK-007'], depends_on_waves: [] },
        { id: 'W6', order: 6, name: 'R2 Verify', phase: 'R2', task_ids: ['TASK-008'], depends_on_waves: ['W5'] },
      ],
    }), 'utf8')
    const writeTask = (id: string, phase: string, wave: string) => {
      writeFileSync(join(planTasks, `${id}.json`), JSON.stringify({
        id,
        title: `${phase} ${id}`,
        depends_on: [],
        files: [`src/${id}.ts`],
        meta: { wave, phase },
      }), 'utf8')
    }
    writeTask('TASK-001', 'R1', 'W1')
    writeTask('TASK-002', 'R1', 'W2')
    writeTask('TASK-007', 'R2', 'W5')
    writeTask('TASK-008', 'R2', 'W6')

    // Phase 1 sealed in run-003: only R1 tasks completed (even if execution.json status is omitted/partial)
    writeFileSync(join(run3Out, 'execution.json'), JSON.stringify({
      status: 'partial',
      completed_tasks: ['TASK-001', 'TASK-002'],
    }), 'utf8')
    writeFileSync(join(run3Sum, 'TASK-001.md'), '# TASK-001\n', 'utf8')
    writeFileSync(join(run3Sum, 'TASK-002.md'), '# TASK-002\n', 'utf8')

    const gitRunner = async (_cwd: string, args: string[]) => {
      if (args.includes('worktree')) {
        return { ok: true, stdout: `worktree ${root.replace(/\\/g, '/')}\nHEAD 1111111\nbranch refs/heads/main\n` }
      }
      return { ok: true, stdout: '' }
    }

    // Reject traversal in executeRunIds
    const badIds = await workerMod.inspectWorkflowExecutionProgress(
      root,
      { sessionId: 'ew-phased', planRunId: 'run-002', executeRunIds: ['run-003', '../escape'] },
      { gitRunner },
    )
    assert.equal(badIds.available, false)
    assert.equal(badIds.reason, 'invalid_execute_run_id')

    // Phase 1 sealed state: 2/4 completed -> partial executionStatus + R1/R2 phase breakdown
    const partialProg = await workerMod.inspectWorkflowExecutionProgress(
      root,
      {
        sessionId: 'ew-phased',
        planRunId: 'run-002',
        executeRunId: 'run-003',
        executeRunIds: ['run-003'],
        executeRunStatus: 'sealed',
      },
      { gitRunner },
    )
    assert.equal(partialProg.available, true)
    assert.equal(partialProg.executionStatus, 'partial')
    assert.equal(partialProg.completedTasks, 2)
    assert.equal(partialProg.totalTasks, 4)
    assert.deepEqual(
      partialProg.phases?.map((p) => ({ phase: p.phase, status: p.status, done: p.completedCount, total: p.totalCount })),
      [
        { phase: 'R1', status: 'completed', done: 2, total: 2 },
        { phase: 'R2', status: 'pending', done: 0, total: 2 },
      ],
    )
    assert.equal(partialProg.runs?.length, 1)
    assert.equal(partialProg.runs?.[0].executionStatus, 'partial')
    assert.equal(partialProg.runs?.[0].cumulativeCompleted, 2)

    // Phase 2 sealed in run-006: only lists TASK-007 & TASK-008 -> cumulative merge retains run-003 tasks
    writeFileSync(join(run6Out, 'execution.json'), JSON.stringify({
      status: 'completed',
      completed_tasks: ['TASK-007', 'TASK-008'],
    }), 'utf8')
    writeFileSync(join(run6Sum, 'TASK-007.md'), '# TASK-007\n', 'utf8')
    writeFileSync(join(run6Sum, 'TASK-008.md'), '# TASK-008\n', 'utf8')

    const mergedProg = await workerMod.inspectWorkflowExecutionProgress(
      root,
      {
        sessionId: 'ew-phased',
        planRunId: 'run-002',
        executeRunId: 'run-006',
        executeRunIds: ['run-003', 'run-006'],
        executeRunStatus: 'sealed',
      },
      { gitRunner },
    )
    assert.equal(mergedProg.available, true)
    assert.equal(mergedProg.executionStatus, 'completed')
    assert.equal(mergedProg.completedTasks, 4)
    assert.equal(mergedProg.totalTasks, 4)
    assert.equal(mergedProg.waves[0].tasks[0].completedInRunId, 'run-003')
    assert.equal(mergedProg.waves[2].tasks[0].completedInRunId, 'run-006')
    assert.deepEqual(
      mergedProg.phases?.map((p) => ({ phase: p.phase, status: p.status })),
      [
        { phase: 'R1', status: 'completed' },
        { phase: 'R2', status: 'completed' },
      ],
    )
    assert.equal(mergedProg.runs?.length, 2)
    assert.equal(mergedProg.runs?.[0].runId, 'run-003')
    assert.equal(mergedProg.runs?.[0].executionStatus, 'partial')
    assert.equal(mergedProg.runs?.[0].cumulativeCompleted, 2)
    assert.equal(mergedProg.runs?.[1].runId, 'run-006')
    assert.equal(mergedProg.runs?.[1].executionStatus, 'completed')
    assert.deepEqual(mergedProg.runs?.[1].completedTaskIds, ['TASK-007', 'TASK-008'])
    assert.equal(mergedProg.runs?.[1].cumulativeCompleted, 4)

    // Frontend rendering verification for both partial Phase 1 and merged Phase 2
    const makeStubEl = () => ({
      innerHTML: '',
      textContent: '',
      hidden: false,
      style: {},
      dataset: {},
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      addEventListener() {},
      querySelector: () => null,
      querySelectorAll: () => [],
    })
    const files = [
      'src/panel/core/i18n.js',
      'src/panel/core/state.js',
      'src/panel/core/capabilities.js',
      'src/panel/core/api.js',
      'src/panel/core/navigation.js',
      'src/panel/core/agent-launch.js',
      'src/panel/tabs/sessions.js',
    ]
    const combined = files.map((f) => readFileSync(resolve(repoRoot, f), 'utf8')).join('\n;\n')
    const renderWf = (wfData: Record<string, unknown>, progData: unknown, selectedStepId: string) => {
      const ctx: Record<string, unknown> = {
        window: { orca: { locale: 'zh-CN' }, addEventListener() {} },
        document: { documentElement: { lang: 'zh-CN' }, getElementById: () => makeStubEl(), addEventListener() {} },
        requestAnimationFrame: (fn: () => void) => fn(),
        setTimeout,
        clearTimeout,
        Date,
        Math,
        JSON,
        Map,
        Set,
        Array,
        Object,
        String,
        Number,
        Boolean,
        RegExp,
        Error,
        Promise,
        console,
      }
      return vm.runInNewContext(
        `(function(data, prog, stepId) {
          ${combined}
          function renderBody() {}
          state.wfSelectedStepId = stepId;
          state.wfExecProgress = { sessionId: data.id, runId: prog.executeRunId || '', loading: false, error: null, data: prog };
          return renderSessionWfDetailInner({ loading: false, error: null, id: data.id, data }, null);
        })`,
        ctx,
      )(wfData, progData, selectedStepId) as string
    }

    const partialHtml = renderWf(
      {
        id: 'ew-phased',
        status: 'open',
        steps: [
          { id: 'ew-plan-r1', command: 'ew-plan', status: 'completed' },
          { id: 'ew-execute-r1', command: 'ew-execute', status: 'completed' },
          { id: 'ew-verify-r1', command: 'ew-verify', status: 'running' },
        ],
        runs: [
          { id: 'run-002', step_id: 'ew-plan-r1', status: 'sealed', verdict: 'done' },
          { id: 'run-003', step_id: 'ew-execute-r1', status: 'sealed', verdict: 'done' },
          { id: 'run-004', step_id: 'ew-verify-r1', status: 'running' },
        ],
        artifacts: {},
      },
      partialProg,
      'ew-execute-r1',
    )
    assert.ok(partialHtml.includes('wf-step-dot partial'), 'partial execute step should render half-filled partial dot')
    assert.ok(partialHtml.includes('部分完成'), 'partial execute step badge should render 部分完成 instead of green 已完成')
    assert.ok(partialHtml.includes('部分交付'), 'sealed partial execute run verdict should render 部分交付')
    assert.ok(partialHtml.includes('wf-progress-fill partial'), 'partial sealed progress fill should use warn partial styling')
    assert.ok(partialHtml.includes('wf-phase-bar') && partialHtml.includes('R1') && partialHtml.includes('2/2') && partialHtml.includes('R2') && partialHtml.includes('0/2'), 'phase summary chips should aggregate R1 and R2')
    assert.doesNotMatch(partialHtml, /\btitle=/, 'partial wave progress UI must not emit native title attributes')

    const mergedHtml = renderWf(
      {
        id: 'ew-phased',
        status: 'open',
        steps: [
          { id: 'ew-plan-r1', command: 'ew-plan', status: 'completed' },
          { id: 'ew-execute-r1', command: 'ew-execute', status: 'completed' },
          { id: 'ew-execute-r2', command: 'ew-execute', status: 'completed' },
        ],
        runs: [
          { id: 'run-002', step_id: 'ew-plan-r1', status: 'sealed', verdict: 'done' },
          { id: 'run-003', step_id: 'ew-execute-r1', status: 'sealed', verdict: 'done' },
          { id: 'run-006', step_id: 'ew-execute-r2', status: 'sealed', verdict: 'done' },
        ],
        artifacts: {},
      },
      mergedProg,
      'ew-execute-r2',
    )
    assert.ok(mergedHtml.includes('4/4'), 'second execute step should show cumulative 4/4')
    assert.ok(mergedHtml.includes('data-wf-artifact="evidence/summaries/TASK-001.md" data-wf-run-id="run-003"'), 'Phase 1 task summary chip should open from its original run-003')
    assert.ok(mergedHtml.includes('data-wf-artifact="evidence/summaries/TASK-007.md" data-wf-run-id="run-006"'), 'Phase 2 task summary chip should open from run-006')

    const histStepHtml = renderWf(
      {
        id: 'ew-phased',
        status: 'open',
        steps: [
          { id: 'ew-plan-r1', command: 'ew-plan', status: 'completed' },
          { id: 'ew-execute-r1', command: 'ew-execute', status: 'completed' },
          { id: 'ew-execute-r2', command: 'ew-execute', status: 'completed' },
        ],
        runs: [
          { id: 'run-002', step_id: 'ew-plan-r1', status: 'sealed', verdict: 'done' },
          { id: 'run-003', step_id: 'ew-execute-r1', status: 'sealed', verdict: 'done' },
          { id: 'run-006', step_id: 'ew-execute-r2', status: 'sealed', verdict: 'done' },
        ],
        artifacts: {},
      },
      mergedProg,
      'ew-execute-r1',
    )
    assert.ok(histStepHtml.includes('wf-run-delivery-note') && histStepHtml.includes('本轮交付'), 'earlier execute run should render compact delivery summary note')
  } finally {
    rmSync(baseTmp, { recursive: true, force: true })
  }
})

test('multi-plan session isolates main plan waves from --gaps patch plan and re-binds Phase 2 resume cleanly', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const vm = await import('node:vm')
  const workerMod = await import('./worker.ts')
  const baseTmp = mkdtempSync(join(tmpdir(), 'evolve-orca-multi-plan-'))
  try {
    const root = join(baseTmp, 'repo')
    const p1Out = join(root, '.evolve', 'runs', 'ew-supplement-grill', 'run-002', 'outputs')
    const p1Tasks = join(p1Out, 'tasks')
    const e1Out = join(root, '.evolve', 'runs', 'ew-supplement-grill', 'run-003', 'outputs')
    const e1Sum = join(root, '.evolve', 'runs', 'ew-supplement-grill', 'run-003', 'evidence', 'summaries')
    const p2Out = join(root, '.evolve', 'runs', 'ew-supplement-grill', 'run-006', 'outputs')
    const p2Tasks = join(p2Out, 'tasks')
    const e2Out = join(root, '.evolve', 'runs', 'ew-supplement-grill', 'run-007', 'outputs')
    const e3Out = join(root, '.evolve', 'runs', 'ew-supplement-grill', 'run-009', 'outputs')
    mkdirSync(p1Tasks, { recursive: true })
    mkdirSync(e1Out, { recursive: true })
    mkdirSync(e1Sum, { recursive: true })
    mkdirSync(p2Tasks, { recursive: true })
    mkdirSync(e2Out, { recursive: true })
    mkdirSync(e3Out, { recursive: true })

    // Main plan (run-002): 4 tasks across R1 & R2
    writeFileSync(join(p1Out, 'waves.json'), JSON.stringify({
      waves: [
        { id: 'W1', order: 1, name: 'R1 Core', phase: 'R1', task_ids: ['TASK-001'], depends_on_waves: [] },
        { id: 'W2', order: 2, name: 'R1 Verify', phase: 'R1', task_ids: ['TASK-002'], depends_on_waves: ['W1'] },
        { id: 'W5', order: 5, name: 'R2 Core', phase: 'R2', task_ids: ['TASK-007'], depends_on_waves: [] },
        { id: 'W6', order: 6, name: 'R2 Verify', phase: 'R2', task_ids: ['TASK-008'], depends_on_waves: ['W5'] },
      ],
    }), 'utf8')
    for (const [id, phase, wave] of [['TASK-001', 'R1', 'W1'], ['TASK-002', 'R1', 'W2'], ['TASK-007', 'R2', 'W5'], ['TASK-008', 'R2', 'W6']]) {
      writeFileSync(join(p1Tasks, `${id}.json`), JSON.stringify({ id, title: `${phase} ${id}`, depends_on: [], files: [`src/${id}.java`], meta: { wave, phase } }), 'utf8')
    }
    writeFileSync(join(e1Out, 'execution.json'), JSON.stringify({
      status: 'partial',
      completed_tasks: ['TASK-001', 'TASK-002'],
    }), 'utf8')
    writeFileSync(join(e1Sum, 'TASK-001.md'), '# TASK-001\n', 'utf8')
    writeFileSync(join(e1Sum, 'TASK-002.md'), '# TASK-002\n', 'utf8')

    // Patch --gaps plan (run-006): 3 tasks FIX-001..FIX-003
    writeFileSync(join(p2Out, 'waves.json'), JSON.stringify({
      waves: [
        { id: 'W1', order: 1, name: 'Patch Fixes', task_ids: ['FIX-001', 'FIX-002', 'FIX-003'], depends_on_waves: [] },
      ],
    }), 'utf8')
    for (const id of ['FIX-001', 'FIX-002', 'FIX-003']) {
      writeFileSync(join(p2Tasks, `${id}.json`), JSON.stringify({ id, title: `Patch ${id}`, depends_on: [], files: [`src/${id}.java`], meta: { wave: 'W1' } }), 'utf8')
    }

    const gitRunner = async (_cwd: string, args: string[]) => {
      if (args.includes('worktree')) {
        return { ok: true, stdout: `worktree ${root.replace(/\\/g, '/')}\nHEAD 1111111\nbranch refs/heads/main\n` }
      }
      return { ok: true, stdout: '' }
    }

    const multiProg = await workerMod.inspectWorkflowExecutionProgress(
      root,
      {
        sessionId: 'ew-supplement-grill',
        planRunId: 'run-006',
        planRunIds: ['run-002', 'run-006'],
        executeRunId: 'run-007',
        executeRunIds: ['run-003', 'run-007'],
        executeRuns: [
          { runId: 'run-003', stepId: 'ew-execute-r1', planRunId: 'run-002', status: 'sealed' },
          { runId: 'run-007', stepId: 'ew-execute-r1-gaps', planRunId: 'run-006', status: 'running' },
        ],
        executeRunStatus: 'running',
      },
      { gitRunner },
    )

    assert.equal(multiProg.available, true)
    assert.equal(multiProg.groups?.length, 2, 'must isolate main plan and --gaps patch plan into separate groups')
    const mainGroup = multiProg.groups!.find((g) => g.planRunId === 'run-002')
    const gapsGroup = multiProg.groups!.find((g) => g.planRunId === 'run-006')
    assert.ok(mainGroup && gapsGroup)
    assert.equal(mainGroup!.completedTasks, 2)
    assert.equal(mainGroup!.totalTasks, 4)
    assert.equal(mainGroup!.executionStatus, 'partial')
    assert.equal(mainGroup!.waves.length, 4)
    assert.equal(gapsGroup!.completedTasks, 0)
    assert.equal(gapsGroup!.totalTasks, 3)
    assert.equal(gapsGroup!.executionStatus, 'running')
    assert.equal(gapsGroup!.activeWaveId, 'W1')

    // Frontend rendering: Step 3 preserves full 2/4 R1/R2 wave panel; Step 7 shows 0/3 FIX tasks without crosstalk
    const makeStubEl = () => ({
      innerHTML: '',
      textContent: '',
      hidden: false,
      style: {},
      dataset: {},
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      addEventListener() {},
      querySelector: () => null,
      querySelectorAll: () => [],
    })
    const files = [
      'src/panel/core/i18n.js',
      'src/panel/core/state.js',
      'src/panel/core/capabilities.js',
      'src/panel/core/api.js',
      'src/panel/core/navigation.js',
      'src/panel/core/agent-launch.js',
      'src/panel/tabs/sessions.js',
    ]
    const combined = files.map((f) => readFileSync(resolve(repoRoot, f), 'utf8')).join('\n;\n')
    const wfData = {
      id: 'ew-supplement-grill',
      status: 'open',
      steps: [
        { id: 'ew-plan-1', command: 'ew-plan', status: 'completed' },
        { id: 'ew-execute-r1', command: 'ew-execute', status: 'completed' },
        { id: 'ew-plan-r1-gaps', command: 'ew-plan', status: 'completed' },
        { id: 'ew-execute-r1-gaps', command: 'ew-execute', status: 'running' },
      ],
      runs: [
        { id: 'run-002', step_id: 'ew-plan-1', status: 'sealed', verdict: 'done' },
        { id: 'run-003', step_id: 'ew-execute-r1', status: 'sealed', verdict: 'done' },
        { id: 'run-006', step_id: 'ew-plan-r1-gaps', status: 'sealed', verdict: 'done' },
        { id: 'run-007', step_id: 'ew-execute-r1-gaps', status: 'running' },
      ],
      artifacts: {},
    }
    const evalPanel = (selectedStepId: string) => {
      const ctx: Record<string, unknown> = {
        window: { orca: { locale: 'zh-CN' }, addEventListener() {} },
        document: { documentElement: { lang: 'zh-CN' }, getElementById: () => makeStubEl(), addEventListener() {} },
        requestAnimationFrame: (fn: () => void) => fn(),
        setTimeout,
        clearTimeout,
        Date,
        Math,
        JSON,
        Map,
        Set,
        Array,
        Object,
        String,
        Number,
        Boolean,
        RegExp,
        Error,
        Promise,
        console,
      }
      return vm.runInNewContext(
        `(function(data, prog, stepId) {
          ${combined}
          function renderBody() {}
          const resolved = resolveWorkflowProgressRuns(data);
          state.wfSelectedStepId = stepId;
          state.wfExecProgress = { sessionId: data.id, runId: prog.executeRunId || '', loading: false, error: null, data: prog };
          return {
            resolved,
            html: renderSessionWfDetailInner({ loading: false, error: null, id: data.id, data }, null),
          };
        })`,
        ctx,
      )(wfData, multiProg, selectedStepId) as { resolved: { planRunIds: string[]; executeRuns: Array<{ runId: string; planRunId?: string }> }; html: string }
    }

    const step3Out = evalPanel('ew-execute-r1')
    assert.deepEqual(Array.from(step3Out.resolved.planRunIds), ['run-002', 'run-006'])
    assert.equal(step3Out.resolved.executeRuns.find((r) => r.runId === 'run-003')?.planRunId, 'run-002')
    assert.equal(step3Out.resolved.executeRuns.find((r) => r.runId === 'run-007')?.planRunId, 'run-006')
    assert.ok(step3Out.html.includes('2/4') && step3Out.html.includes('部分完成') && step3Out.html.includes('部分交付'), 'step 3 must keep 2/4 partial status')
    assert.ok(step3Out.html.includes('wf-phase-bar') && step3Out.html.includes('TASK-001') && step3Out.html.includes('TASK-007'), 'step 3 must keep full R1/R2 wave table')
    assert.ok(!step3Out.html.includes('截至本轮累计 0/3'), 'step 3 must never cross-match against --gaps plan')
    assert.ok(step3Out.html.includes('0/3 · W1'), 'step 7 header must independently show 0/3 · W1')

    const step7Out = evalPanel('ew-execute-r1-gaps')
    assert.ok(step7Out.html.includes('FIX-001') && step7Out.html.includes('FIX-002') && step7Out.html.includes('FIX-003'), 'step 7 must show its own --gaps patch tasks')
    assert.ok(!step7Out.html.includes('TASK-007'), 'step 7 expanded body must not leak main plan tasks')

    // After run-007 finishes FIX-001..003 (3/3), a new Phase 2 run-009 (even with timeline hint=run-006 and 0 artifacts yet) re-binds to incomplete run-002!
    writeFileSync(join(e2Out, 'execution.json'), JSON.stringify({
      status: 'completed',
      completed_tasks: ['FIX-001', 'FIX-002', 'FIX-003'],
    }), 'utf8')
    const phase2Prog = await workerMod.inspectWorkflowExecutionProgress(
      root,
      {
        sessionId: 'ew-supplement-grill',
        planRunId: 'run-006',
        planRunIds: ['run-002', 'run-006'],
        executeRunId: 'run-009',
        executeRuns: [
          { runId: 'run-003', stepId: 'ew-execute-r1', planRunId: 'run-002', status: 'sealed' },
          { runId: 'run-007', stepId: 'ew-execute-r1-gaps', planRunId: 'run-006', status: 'sealed' },
          { runId: 'run-009', stepId: 'ew-execute-r2', planRunId: 'run-006', status: 'running' },
        ],
        executeRunStatus: 'running',
      },
      { gitRunner },
    )
    const p1Resumed = phase2Prog.groups!.find((g) => g.planRunId === 'run-002')
    const p2Finished = phase2Prog.groups!.find((g) => g.planRunId === 'run-006')
    assert.equal(p2Finished?.completedTasks, 3)
    assert.equal(p2Finished?.executionStatus, 'completed')
    assert.equal(p1Resumed?.executeRunId, 'run-009', 'Phase 2 resume run should bind back to incomplete main plan run-002')
    assert.deepEqual(p1Resumed?.runs?.map((r) => r.runId), ['run-003', 'run-009'])
  } finally {
    rmSync(baseTmp, { recursive: true, force: true })
  }
})

test('workspace switch preserves expanded workflow session detail, step, wave progress, and avoids reqWs race', async () => {
  const vm = await import('node:vm')
  const makeStubEl = () => ({
    innerHTML: '',
    textContent: '',
    hidden: false,
    disabled: false,
    className: '',
    style: {},
    dataset: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    addEventListener() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    setAttribute() {},
    removeAttribute() {},
    getAttribute: () => null,
    focus() {},
    closest: () => null,
  })
  const elements = new Map<string, ReturnType<typeof makeStubEl>>()
  const getEl = (id: string) => {
    let el = elements.get(id)
    if (!el) {
      el = makeStubEl()
      if (id === 'ws-progress' || id === 'floating-tooltip') el.hidden = true
      elements.set(id, el)
    }
    return el
  }
  const files = [
    'src/panel/core/i18n.js',
    'src/panel/core/state.js',
    'src/panel/core/capabilities.js',
    'src/panel/core/api.js',
    'src/panel/core/navigation.js',
    'src/panel/core/agent-launch.js',
    'src/panel/core/terminal-reading.js',
    'src/panel/tabs/terminals.js',
    'src/panel/tabs/sessions.js',
    'src/panel/main.js',
  ]
  const combined = files.map((f) => readFileSync(resolve(repoRoot, f), 'utf8')).join('\n;\n')
  const ctx: Record<string, unknown> = {
    window: {
      orca: {
        locale: 'zh-CN',
        on() {},
        storage: { get: async () => null, set: async () => {} },
        settings: { get: async () => null, set: async () => {} },
        plugin: {
          on() {},
          request: async () => ({}),
        },
      },
      addEventListener() {},
      innerWidth: 480,
      innerHeight: 800,
    },
    document: {
      documentElement: { lang: 'zh-CN' },
      getElementById: (id: string) => getEl(id),
      addEventListener() {},
      querySelector: () => null,
      querySelectorAll: () => [],
    },
    requestAnimationFrame: (fn: () => void) => fn(),
    setTimeout: () => 1,
    clearTimeout() {},
    Date,
    Math,
    JSON,
    Map,
    Set,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    Promise,
    console,
  }

  const out = vm.runInNewContext(
    `(function() {
      ${combined}
      // Prepare Workspace A with an expanded workflow session, selected step, wave progress, and artifacts fold state
      activeWsId = 'ws-a';
      activeWsPath = '/repo-a';
      state.tab = 'sessions';
      state.status = { state: 'connected', version: '0.12.0', apiVersion: 1, capabilities: ['sessions'], workspace: { workspaceId: 'ws-a', path: '/repo-a', name: 'zjjg-zbgs', branch: 'feat/12月迭代' } };
      state.data.sessions = { workflow: { sessions: [{ id: 'ew-supplement-grill', status: 'active' }] }, host: { sessions: [] } };
      state.wfDetail = { loading: false, error: null, id: 'ew-supplement-grill', data: { id: 'ew-supplement-grill', status: 'active', steps: [{ id: 'ew-execute-r1', command: 'ew-execute', status: 'running' }], runs: [{ id: 'run-003', step_id: 'ew-execute-r1', status: 'running' }] } };
      state.wfDetailCache = { 'ew-supplement-grill': state.wfDetail.data };
      state.wfSelectedStepId = 'ew-execute-r1';
      state.wfArtifactsExpanded = { 'ew-supplement-grill': true };
      state.wfExecProgress = { sessionId: 'ew-supplement-grill', runId: 'run-003', loading: false, error: null, data: { available: true, totalTasks: 12, completedTasks: 4, activeWaveId: 'W3', waves: [], worktrees: [] } };

      // Switch A -> B: A's expanded state must be saved and B must start clean
      beginWorkspaceSwitch({ workspaceId: 'ws-b', path: '/repo-b', name: 'other-repo', branch: 'main' }, { fromHostEvent: false });
      const onB = {
        wfDetail: state.wfDetail,
        wfSelectedStepId: state.wfSelectedStepId,
        wfExecProgress: state.wfExecProgress,
      };

      // Switch B -> A: A's expanded session, selected step, wave progress, and artifacts fold must restore immediately!
      beginWorkspaceSwitch({ workspaceId: 'ws-a', path: '/repo-a', name: 'zjjg-zbgs', branch: 'feat/12月迭代' }, { fromHostEvent: false });
      const backOnA = {
        wfDetailId: state.wfDetail && state.wfDetail.id,
        wfDetailLoading: state.wfDetail && state.wfDetail.loading,
        wfSelectedStepId: state.wfSelectedStepId,
        wfArtifactsOpen: Boolean(state.wfArtifactsExpanded && state.wfArtifactsExpanded['ew-supplement-grill']),
        wfProgressActiveWave: state.wfExecProgress && state.wfExecProgress.data && state.wfExecProgress.data.activeWaveId,
        switchingFromCache: state.switchingFromCache,
      };

      // Verify isSameWorkspaceRef tolerates empty initial path resolving to real path for the same workspaceId,
      // while rejecting a switch to another workspaceId
      const sameWsAfterPathFill = isSameWorkspaceRef('', 'ws-a');
      const diffWsRejected = isSameWorkspaceRef('', 'ws-b');

      return { onB, backOnA, sameWsAfterPathFill, diffWsRejected };
    })()`,
    ctx,
  )

  assert.equal(out.onB.wfDetail, null)
  assert.equal(out.onB.wfSelectedStepId, null)
  assert.equal(out.onB.wfExecProgress, null)
  assert.equal(out.backOnA.wfDetailId, 'ew-supplement-grill')
  assert.equal(out.backOnA.wfDetailLoading, false)
  assert.equal(out.backOnA.wfSelectedStepId, 'ew-execute-r1')
  assert.equal(out.backOnA.wfArtifactsOpen, true)
  assert.equal(out.backOnA.wfProgressActiveWave, 'W3')
  assert.equal(out.backOnA.switchingFromCache, true)
  assert.equal(out.sameWsAfterPathFill, true)
  assert.equal(out.diffWsRejected, false)
})

test('extractRemoteEnvIdFromContext extracts environment hints from hostId, workspaceId, and remote terminal IDs', () => {
  assert.equal(
    main.extractRemoteEnvIdFromContext({ hostId: 'runtime:11111111-2222-3333-4444-555555555555' }),
    '11111111-2222-3333-4444-555555555555',
  )
  assert.equal(
    main.extractRemoteEnvIdFromContext({ workspaceId: 'identity:runtime:22222222-3333-4444-5555-666666666666:wt' }),
    '22222222-3333-4444-5555-666666666666',
  )
  assert.equal(
    main.extractRemoteEnvIdFromContext({
      workspaceId: 'repo-id::/srv/demo-repo',
      terminals: [{ id: 'remote:33333333-4444-5555-6666-777777777777@@term_abc123', title: 'bash' }],
    }),
    '33333333-4444-5555-6666-777777777777',
  )
  assert.equal(
    main.extractRemoteEnvIdFromContext({
      hostId: 'local',
      workspaceId: 'identity:wt2:local:44444444-5555-6666-7777-888888888888',
      terminals: [{ id: 'term_local_1' }],
    }),
    null,
  )
})

test('persisted remoteWorkspaceIndexV1 resolves known remote workspaces immediately and backend pool keeps backends warm across host switches', async () => {
  const tmp = mkdtempSync(resolve(tmpdir(), 'evolve-pool-test-'))
  const spawnCountPath = resolve(tmp, 'spawns.log')
  const mockCliPath = resolve(tmp, 'mock-evolve.cjs')
  writeFileSync(
    mockCliPath,
    `
      const fs = require('node:fs');
      const http = require('node:http');
      fs.appendFileSync(${JSON.stringify(spawnCountPath)}, '1\\n');
      const token = process.env.EVOLVE_PANEL_TOKEN || '';
      const srv = http.createServer((req, res) => {
        if (req.headers['x-evolve-token'] !== token) { res.writeHead(401); res.end(); return; }
        if (req.url === '/api/v1/health') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ version: '0.12.0-pool', apiVersion: 1, capabilities: ['kb'] }));
          return;
        }
        if (req.url === '/api/v1/workspaces/select') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
          return;
        }
        if (req.url === '/api/v1/overview') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ counts: { pending: 0 } }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{}');
      });
      srv.listen(0, '127.0.0.1', () => {
        process.stdout.write(JSON.stringify({ url: 'http://127.0.0.1:' + srv.address().port, root: process.cwd(), apiVersion: 1 }) + '\\n');
      });
    `,
    'utf8',
  )

  let activeCtx: { workspaceId: string; branch: string; displayName: string; terminals: Array<{ id: string }> } = {
    workspaceId: 'ws-local-a',
    branch: 'main',
    displayName: 'local-a',
    terminals: [],
  }
  const host = mockHost({
    storage: {
      remoteWorkspaceIndexV1: {
        'ws-remote-cached': {
          workspaceId: 'ws-remote-cached',
          wsPath: '/srv/cached-remote-repo',
          hostId: 'runtime:11111111-2222-3333-4444-555555555555',
          hostKind: 'environment',
          hostName: 'remote-linux',
          environmentId: '11111111-2222-3333-4444-555555555555',
          remoteEndpointHost: null,
          projectId: 'github:demo/cached-remote-repo',
          wsName: 'old-name',
          wsBranch: 'old-branch',
          wsKind: 'worktree',
          updatedAt: Date.now(),
        },
      },
      remoteTransportPrefsV1: {
        'env:11111111-2222-3333-4444-555555555555': {
          transport: 'lan-relay',
          sshTarget: null,
          updatedAt: Date.now(),
        },
      },
    },
    settings: {
      evolveBin: `"${process.execPath}" "${mockCliPath}"`,
      autoFollowWorkspace: true,
      remoteTransport: 'ssh', // force fast error on cached remote workspace without spawning real orca/ssh CLI
    },
    results: {
      'workspace.readContext': () => activeCtx,
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-local-a',
            kind: 'worktree',
            name: 'local-a',
            path: tmp,
            branch: 'main',
            hostId: 'local',
          },
          {
            id: 'ws-ssh-unconfigured',
            kind: 'worktree',
            name: 'unconfigured-ssh',
            path: '/srv/unconfigured',
            branch: 'main',
            hostId: 'ssh:unknown-box',
          },
        ],
        truncated: false,
      },
    },
  })

  const worker = await mountWorker(main, { host })

  try {
    // 1. Connect local workspace -> spawns 1 local backend
    const st1 = await worker.request('panel.status')
    assert.equal(st1.state, 'connected')
    assert.equal(st1.version, '0.12.0-pool')
    assert.equal(readFileSync(spawnCountPath, 'utf8').trim().split('\n').length, 1)

    // 2. Switch to an unconfigured SSH workspace -> local backend is parked in pool, NOT killed
    activeCtx = { workspaceId: 'ws-ssh-unconfigured', branch: 'main', displayName: 'unconfigured-ssh', terminals: [] }
    await worker.emit('workspace.changed', { context: activeCtx })
    const stSsh = await worker.request('panel.status')
    assert.equal(stSsh.state, 'disconnected')

    // 3. Switch back to local workspace -> instant pool reuse, spawn count MUST remain 1!
    activeCtx = { workspaceId: 'ws-local-a', branch: 'main', displayName: 'local-a', terminals: [] }
    await worker.emit('workspace.changed', { context: activeCtx })
    const stBack = await worker.request('panel.status')
    assert.equal(stBack.state, 'connected')
    assert.equal(readFileSync(spawnCountPath, 'utf8').trim().split('\n').length, 1)

    // 4. Switch to cached remote workspace -> hits remoteWorkspaceIndexV1 immediately (no CLI discovery)
    activeCtx = { workspaceId: 'ws-remote-cached', branch: 'feat/fresh-branch', displayName: 'feat/fresh-branch', terminals: [] }
    await worker.emit('workspace.changed', { context: activeCtx })
    const stRem = await worker.request('panel.status')
    assert.equal(stRem.workspace.path, '/srv/cached-remote-repo')
    assert.equal(stRem.workspace.hostKind, 'environment')
    assert.equal(stRem.workspace.hostName, 'remote-linux')
    assert.equal(stRem.workspace.branch, 'feat/fresh-branch')
  } finally {
    await worker.deactivate()
    try {
      rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 })
    } catch {
      // ignore transient Windows cleanup lock
    }
  }
})

test('host failure cache short-circuits repeated probes, persists evolve_missing across restart, invalidates on setting change, and clears on panel.reconnect', async () => {
  const tmp = mkdtempSync(resolve(tmpdir(), 'evolve-fail-cache-'))
  const spawnCountPath = resolve(tmp, 'spawns.log')
  const failingMockCli = resolve(tmp, 'mock-missing-cli.cjs')
  const workingMockCli = resolve(tmp, 'mock-ok-cli.cjs')
  writeFileSync(
    failingMockCli,
    `
      const fs = require('node:fs');
      fs.appendFileSync(${JSON.stringify(spawnCountPath)}, 'fail\\n');
      process.stderr.write('EVOLVE_ERR_CODE:evolve_missing:evolve not found\\n');
      process.exit(127);
    `,
    'utf8',
  )
  writeFileSync(
    workingMockCli,
    `
      const fs = require('node:fs');
      const http = require('node:http');
      fs.appendFileSync(${JSON.stringify(spawnCountPath)}, 'ok\\n');
      const token = process.env.EVOLVE_PANEL_TOKEN || '';
      const srv = http.createServer((req, res) => {
        if (req.headers['x-evolve-token'] !== token) { res.writeHead(401); res.end('no'); return; }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ version: '0.12.2-ok', apiVersion: 1, capabilities: ['kb'] }));
      });
      srv.listen(0, '127.0.0.1', () => {
        process.stdout.write(JSON.stringify({ url: 'http://127.0.0.1:' + srv.address().port, root: process.cwd(), apiVersion: 1 }) + '\\n');
      });
    `,
    'utf8',
  )

  const sharedStorage: Record<string, unknown> = {}
  const makeHost = (binValue: string) =>
    mockHost({
      storage: sharedStorage,
      settings: {
        evolveBin: binValue,
        autoFollowWorkspace: true,
      },
      results: {
        'workspace.readContext': {
          workspaceId: 'ws-local-fail',
          branch: 'main',
          displayName: 'local-fail',
          terminals: [],
        },
        'workspace.list': {
          workspaces: [
            {
              id: 'ws-local-fail',
              kind: 'worktree',
              name: 'local-fail',
              path: tmp,
              branch: 'main',
              hostId: 'local',
            },
          ],
          truncated: false,
        },
      },
    })

  const failBin = `"${process.execPath}" "${failingMockCli}"`
  const okBin = `"${process.execPath}" "${workingMockCli}"`

  const host1 = makeHost(failBin)
  const worker1 = await mountWorker(main, { host: host1 })
  try {
    // 1. First probe fails -> spawns once, records evolve_missing, persists to storage
    const boot1 = await worker1.request('panel.bootstrap')
    assert.equal(boot1.status.state, 'error')
    assert.equal(boot1.status.errorCode, 'evolve_missing')
    assert.equal(Boolean(boot1.status.errorCached), false)
    assert.equal(readFileSync(spawnCountPath, 'utf8').trim().split('\n').length, 1)

    // 2. Subsequent panel.bootstrap & panel.status hit cache in 0ms without re-spawning!
    const boot2 = await worker1.request('panel.bootstrap')
    assert.equal(boot2.status.state, 'error')
    assert.equal(boot2.status.errorCode, 'evolve_missing')
    assert.equal(boot2.status.errorCached, true)
    const st2 = await worker1.request('panel.status')
    assert.equal(st2.errorCode, 'evolve_missing')
    assert.equal(st2.errorCached, true)
    assert.equal(readFileSync(spawnCountPath, 'utf8').trim().split('\n').length, 1)

    // 3. Manual panel.reconnect explicitly clears failure cache and re-probes once
    const rec1 = await worker1.request('panel.reconnect', {})
    assert.equal(rec1.state, 'error')
    assert.equal(rec1.errorCode, 'evolve_missing')
    assert.equal(readFileSync(spawnCountPath, 'utf8').trim().split('\n').length, 2)
  } finally {
    await worker1.deactivate()
  }

  // Copy persisted hostFailuresV1 from host1 storage into sharedStorage for restart simulation
  const persistedMap = host1.data().storage.hostFailuresV1
  assert.ok(persistedMap && typeof persistedMap === 'object', 'evolve_missing must persist to hostFailuresV1')
  sharedStorage.hostFailuresV1 = persistedMap

  // 4. Fresh worker restart with same settings -> still short-circuits via persisted failure cache!
  const worker2 = await mountWorker(main, { host: makeHost(failBin) })
  try {
    const bootAfterRestart = await worker2.request('panel.bootstrap')
    assert.equal(bootAfterRestart.status.state, 'error')
    assert.equal(bootAfterRestart.status.errorCode, 'evolve_missing')
    assert.equal(bootAfterRestart.status.errorCached, true)
    assert.equal(readFileSync(spawnCountPath, 'utf8').trim().split('\n').length, 2)
  } finally {
    await worker2.deactivate()
  }

  // 5. Updating evolveBin setting changes configFingerprint -> auto-invalidates failure cache and connects!
  const worker3 = await mountWorker(main, { host: makeHost(okBin) })
  try {
    const bootFixed = await worker3.request('panel.bootstrap')
    assert.equal(bootFixed.status.state, 'connected')
    assert.equal(bootFixed.status.version, '0.12.2-ok')
    assert.equal(readFileSync(spawnCountPath, 'utf8').trim().split('\n').length, 3)
  } finally {
    await worker3.deactivate()
  }

  // 6. Transient Orca host consent/reload errors must NOT be cached into hostFailureCache
  const transientFlag = resolve(tmp, 'transient-once.flag')
  const transientCli = resolve(tmp, 'mock-transient-cli.cjs')
  writeFileSync(
    transientCli,
    `
      const fs = require('node:fs');
      const http = require('node:http');
      if (!fs.existsSync(${JSON.stringify(transientFlag)})) {
        fs.writeFileSync(${JSON.stringify(transientFlag)}, '1');
        process.stderr.write('plugin is not enabled with current consent\\n');
        process.exit(1);
      }
      const token = process.env.EVOLVE_PANEL_TOKEN || '';
      const srv = http.createServer((req, res) => {
        if (req.headers['x-evolve-token'] !== token) { res.writeHead(401); res.end('no'); return; }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ version: '0.12.2-recovered', apiVersion: 1, capabilities: ['kb'] }));
      });
      srv.listen(0, '127.0.0.1', () => {
        process.stdout.write(JSON.stringify({ url: 'http://127.0.0.1:' + srv.address().port, root: process.cwd(), apiVersion: 1 }) + '\\n');
      });
    `,
    'utf8',
  )
  const transientHost = mockHost({
    settings: {
      evolveBin: `"${process.execPath}" "${transientCli}"`,
      autoFollowWorkspace: true,
    },
    results: {
      'workspace.readContext': {
        workspaceId: 'ws-local-fail',
        branch: 'main',
        displayName: 'local-fail',
        terminals: [],
      },
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-local-fail',
            kind: 'worktree',
            name: 'local-fail',
            path: tmp,
            branch: 'main',
            hostId: 'local',
          },
        ],
        truncated: false,
      },
    },
  })
  const worker4 = await mountWorker(main, { host: transientHost })
  try {
    const bootTransient = await worker4.request('panel.bootstrap')
    assert.equal(bootTransient.status.state, 'error')
    assert.equal(Boolean(bootTransient.status.errorCached), false)
    // Next panel.bootstrap immediately retries (NOT cached!) and recovers cleanly
    const bootRecovered = await worker4.request('panel.bootstrap')
    assert.equal(bootRecovered.status.state, 'connected')
    assert.equal(bootRecovered.status.version, '0.12.2-recovered')
  } finally {
    await worker4.deactivate()
    try {
      rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 })
    } catch {
      // ignore transient Windows cleanup lock
    }
  }
})

test('renderDisconnected displays guided remote evolve_missing steps, cache notice, collapsible raw details, and Re-check button', () => {
  const mainJs = readFileSync(resolve(repoRoot, 'src', 'panel', 'main.js'), 'utf8')
  const html = readFileSync(resolve(repoRoot, 'panel.html'), 'utf8')
  assert.ok(mainJs.includes("errCode === 'evolve_missing'"))
  assert.ok(mainJs.includes("errCode === 'node_missing'"))
  assert.ok(mainJs.includes("errCode === 'cli_outdated'"))
  assert.ok(mainJs.includes('disconnect-cache-note'))
  assert.ok(mainJs.includes('btn-copy-check-cmd'))
  assert.ok(html.includes('disconnect-steps'))
  assert.ok(html.includes('重新检测'))
})

test('remote project tools accept Windows bridge separators but refuse a different project', () => {
  const windows = { platform: 'win32', root: String.raw`C:\Projects\demo` }
  assert.equal(main.matchesRemoteProjectRoot(windows, 'C:/Projects/demo'), true)
  assert.equal(main.matchesRemoteProjectRoot(windows, 'c:/Projects/demo/'), true)
  assert.equal(main.matchesRemoteProjectRoot({ root: windows.root }, 'C:/Projects/demo'), true)
  assert.equal(main.matchesRemoteProjectRoot(windows, 'C:/Projects/demo-other'), false)
  assert.equal(main.matchesRemoteProjectRoot(windows, 'D:/Projects/demo'), false)
  const linux = { platform: 'linux', root: '/srv/Demo' }
  assert.equal(main.matchesRemoteProjectRoot(linux, '/srv/Demo'), true)
  assert.equal(main.matchesRemoteProjectRoot(linux, '/srv/demo'), false)
})

test('local GET transient fetch failure never triggers unhandledRejection, retries once, and auto-restarts dead local backend', async () => {
  assert.equal(main.sameWorkspaceRoot('C:\\Users\\Demo\\Repo\\', 'c:/users/demo/repo'), true)
  assert.equal(main.sameWorkspaceRoot('/srv/repo-a/', '/srv/repo-a'), true)
  assert.equal(main.sameWorkspaceRoot('/srv/repo-a', '/srv/repo-b'), false)
  assert.equal(main.isTransientFetchNetworkError(new TypeError('fetch failed')), true)
  assert.equal(main.isTransientFetchNetworkError(Object.assign(new Error('timeout'), { name: 'TimeoutError' })), false)

  const tmp = mkdtempSync(resolve(tmpdir(), 'evolve-fetch-resilience-'))
  const spawnLog = resolve(tmp, 'spawns.log')
  const dropOnceFlag = resolve(tmp, 'drop-once.flag')
  const crashOnceFlag = resolve(tmp, 'crash-once.flag')
  const mockCliPath = resolve(tmp, 'mock-resilience-cli.cjs')
  writeFileSync(
    mockCliPath,
    `
      const fs = require('node:fs');
      const http = require('node:http');
      fs.appendFileSync(${JSON.stringify(spawnLog)}, 'spawn\\n');
      const token = process.env.EVOLVE_PANEL_TOKEN || '';
      const srv = http.createServer((req, res) => {
        if (req.headers['x-evolve-token'] !== token) { res.writeHead(401); res.end('no'); return; }
        const url = new URL(req.url || '/', 'http://127.0.0.1');
        if (url.pathname === '/api/v1/health') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ version: '0.12.2-resilient', apiVersion: 1, capabilities: ['sessions'] }));
          return;
        }
        if (url.pathname === '/api/v1/events') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write('event: connected\\ndata: {}\\n\\n');
          return;
        }
        if (url.pathname === '/api/v1/sessions/workflow' && url.searchParams.get('id') === 'wf-drop-once') {
          if (!fs.existsSync(${JSON.stringify(dropOnceFlag)})) {
            fs.writeFileSync(${JSON.stringify(dropOnceFlag)}, '1');
            req.socket.destroy();
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ id: 'wf-drop-once', status: 'active', connectionHeader: req.headers.connection || '' }));
          return;
        }
        if (url.pathname === '/api/v1/sessions/workflow' && url.searchParams.get('id') === 'wf-crash-once') {
          if (!fs.existsSync(${JSON.stringify(crashOnceFlag)})) {
            fs.writeFileSync(${JSON.stringify(crashOnceFlag)}, '1');
            req.socket.destroy();
            srv.close();
            setTimeout(() => process.exit(1), 5);
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ id: 'wf-crash-once', status: 'active', recovered: true }));
          return;
        }
        if (url.pathname === '/api/v1/sessions/workflow' && url.searchParams.get('id') === 'wf-always-drop') {
          req.socket.destroy();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      });
      srv.listen(0, '127.0.0.1', () => {
        process.stdout.write(JSON.stringify({ url: 'http://127.0.0.1:' + srv.address().port, root: process.cwd(), apiVersion: 1 }) + '\\n');
      });
    `,
    'utf8',
  )

  const unhandled: unknown[] = []
  const onUnhandled = (reason: unknown) => {
    unhandled.push(reason)
  }
  process.on('unhandledRejection', onUnhandled)

  const host = mockHost({
    settings: {
      evolveBin: `"${process.execPath}" "${mockCliPath}"`,
      autoFollowWorkspace: true,
    },
    results: {
      'workspace.readContext': {
        workspaceId: 'ws-resilience',
        branch: 'main',
        displayName: 'resilience',
        terminals: [],
      },
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-resilience',
            kind: 'worktree',
            name: 'resilience',
            path: tmp,
            branch: 'main',
            hostId: 'local',
          },
        ],
        truncated: false,
      },
    },
  })

  const worker = await mountWorker(main, { host })
  try {
    const st = await worker.request('panel.status')
    assert.equal(st.state, 'connected')
    assert.equal(readFileSync(spawnLog, 'utf8').trim().split('\n').length, 1)

    // 1. Transient socket drop (keep-alive race) -> retries with Connection: close on same backend
    const r1 = await worker.request('panel.request', {
      method: 'GET',
      path: '/api/v1/sessions/workflow',
      query: { id: 'wf-drop-once' },
    })
    assert.equal(r1.status, 200)
    assert.equal((r1.data as { id?: string }).id, 'wf-drop-once')
    assert.equal(readFileSync(spawnLog, 'utf8').trim().split('\n').length, 1)

    // 2. Backend dies mid-request -> automatically recycles backend, respawns once, and replays GET cleanly
    const r2 = await worker.request('panel.request', {
      method: 'GET',
      path: '/api/v1/sessions/workflow',
      query: { id: 'wf-crash-once' },
    })
    assert.equal(r2.status, 200)
    assert.equal((r2.data as { recovered?: boolean }).recovered, true)
    assert.equal(readFileSync(spawnLog, 'utf8').trim().split('\n').length, 2)

    // 3. Even when a GET persistently fails, inFlightHttpGets cleanup must NEVER emit unhandledRejection
    await assert.rejects(
      () =>
        worker.request('panel.request', {
          method: 'GET',
          path: '/api/v1/sessions/workflow',
          query: { id: 'wf-always-drop' },
        }),
      /fetch failed/i,
    )
    await new Promise((r) => setTimeout(r, 30))
    assert.equal(unhandled.length, 0, `expected 0 unhandledRejection events, got ${unhandled.length}`)
  } finally {
    process.off('unhandledRejection', onUnhandled)
    await worker.deactivate()
    try {
      rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 })
    } catch {
      // ignore transient Windows cleanup lock
    }
  }
})

test('panel api sets default timeoutMs, normalizes Windows paths, avoids silent loadWorkflowDetail race, and renders retry button on error', async () => {
  const vm = await import('node:vm')
  const readPart = (rel: string) => readFileSync(resolve(repoRoot, 'src', 'panel', rel), 'utf8')
  const combined = [
    readPart('core/i18n.js'),
    readPart('core/state.js'),
    readPart('core/capabilities.js'),
    readPart('core/api.js'),
    readPart('core/navigation.js'),
    readPart('core/agent-launch.js'),
    readPart('core/terminal-reading.js'),
    readPart('tabs/terminals.js'),
    readPart('tabs/sessions.js'),
    readPart('main.js'),
  ].join('\n;\n')

  const elements = new Map<string, Record<string, unknown>>()
  const getEl = (id: string) => {
    let el = elements.get(id)
    if (!el) {
      el = {
        id,
        innerHTML: '',
        textContent: '',
        value: '',
        className: '',
        hidden: false,
        disabled: false,
        dataset: {},
        style: {},
        setAttribute() {},
        removeAttribute() {},
        addEventListener() {},
        querySelector: () => null,
        querySelectorAll: () => [],
      }
      elements.set(id, el)
    }
    return el
  }

  const capturedOpts: Array<{ path: string; opts: unknown }> = []
  let resolveFirstWf: ((val: unknown) => void) | null = null
  let wfCallCount = 0

  const ctx = {
    window: {
      orca: {
        locale: 'zh-CN',
        on() {},
        storage: { get: async () => null, set: async () => {} },
        settings: { get: async () => null },
        plugin: {
          on() {},
          request: async (method: string, payload?: Record<string, unknown>, opts?: unknown) => {
            if (method === 'panel.request') {
              const p = String(payload?.path || '')
              capturedOpts.push({ path: p, opts })
              if (p === '/api/v1/sessions/workflow') {
                wfCallCount += 1
                const q = (payload?.query || {}) as { id?: string }
                if (q.id === 'ew-race') {
                  return new Promise((res) => {
                    resolveFirstWf = res
                  })
                }
                if (q.id === 'ew-fail') {
                  return { status: 500, data: { error: 'Temporary backend error' } }
                }
              }
              return { status: 200, data: {} }
            }
            return {}
          },
        },
      },
      addEventListener() {},
      innerWidth: 480,
      innerHeight: 800,
    },
    document: {
      documentElement: { lang: 'zh-CN' },
      getElementById: (id: string) => getEl(id),
      addEventListener() {},
      querySelector: () => null,
      querySelectorAll: () => [],
    },
    requestAnimationFrame: (fn: () => void) => fn(),
    setTimeout: () => 1,
    clearTimeout() {},
    Date,
    Math,
    JSON,
    Map,
    Set,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    Promise,
    console,
  }

  const apiChecks = await vm.runInNewContext(
    `(async function() {
      ${combined}
      activeWsId = 'ws-win';
      activeWsPath = 'C:\\\\Users\\\\Demo\\\\zjjg-zbgs';
      state.tab = 'sessions';
      state.status = { state: 'connected', version: '0.12.0', apiVersion: 1, capabilities: ['sessions'], workspace: { workspaceId: 'ws-win', path: 'C:\\\\Users\\\\Demo\\\\zjjg-zbgs', name: 'zjjg-zbgs' } };

      const slashMatch = isSameWorkspaceRef('c:/users/demo/zjjg-zbgs/', 'ws-win');

      await api('GET', '/api/v1/overview');
      await api('POST', '/api/v1/code/rebuild', { body: {} });

      // Start initial detail load; concurrent silent reload must NOT cancel it
      const firstPromise = loadWorkflowDetail('ew-race');
      const loadingBeforeSilent = Boolean(state.wfDetail && state.wfDetail.loading);
      await loadWorkflowDetail('ew-race', { silent: true });
      return { slashMatch, loadingBeforeSilent, finishFirst: () => firstPromise, getDetail: () => state.wfDetail, runFail: async () => {
        await loadWorkflowDetail('ew-fail');
        return { detail: state.wfDetail, html: renderSessionWfDetailInner(state.wfDetail, null) };
      } };
    })()`,
    ctx,
  )

  assert.equal(apiChecks.slashMatch, true)
  assert.equal(apiChecks.loadingBeforeSilent, true)
  assert.equal(wfCallCount, 1, 'concurrent silent reload while loading must not issue duplicate request or invalidate seq')

  const ovCall = capturedOpts.find((c) => c.path === '/api/v1/overview')
  const rebuildCall = capturedOpts.find((c) => c.path === '/api/v1/code/rebuild')
  assert.equal((ovCall?.opts as { timeoutMs?: number } | undefined)?.timeoutMs, 35000)
  assert.equal((rebuildCall?.opts as { timeoutMs?: number } | undefined)?.timeoutMs, 115000)

  // Resolve the first workflow detail request and verify state settles to loading=false
  resolveFirstWf?.({ status: 200, data: { id: 'ew-race', status: 'active', steps: [], runs: [] } })
  await apiChecks.finishFirst()
  const settled = apiChecks.getDetail()
  assert.equal(settled.loading, false)
  assert.equal(settled.data.id, 'ew-race')

  // Failure renders error + inline retry button instead of stuck loading
  const failRes = await apiChecks.runFail()
  assert.equal(failRes.detail.loading, false)
  assert.match(failRes.detail.error, /Temporary backend error/)
  assert.match(failRes.html, /data-wf-retry="ew-fail"/)
})

test('panel time formatting renders human-readable local timestamps without raw ISO T separators across sessions, triage, and kb', async () => {
  const vm = await import('node:vm')
  const files = [
    'src/panel/core/i18n.js',
    'src/panel/core/state.js',
    'src/panel/core/capabilities.js',
    'src/panel/core/navigation.js',
    'src/panel/core/markdown.js',
    'src/panel/core/agent-launch.js',
    'src/panel/tabs/triage.js',
    'src/panel/tabs/kb.js',
    'src/panel/tabs/sessions.js',
  ]
  const combined = files.map((f) => readFileSync(resolve(process.cwd(), f), 'utf8')).join('\n')
  const makeStubEl = () => ({
    innerHTML: '',
    textContent: '',
    hidden: false,
    dataset: {},
    style: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    addEventListener() {},
    removeAttribute() {},
    getAttribute: () => null,
    setAttribute() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    closest: () => null,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }),
  })
  const elements: Record<string, ReturnType<typeof makeStubEl>> = {
    'floating-tooltip': makeStubEl(),
  }
  const ctx = {
    window: {
      orca: { locale: 'zh-CN' },
      addEventListener() {},
      innerWidth: 800,
      innerHeight: 600,
    },
    navigator: { language: 'zh-CN' },
    document: {
      documentElement: { lang: 'zh-CN' },
      getElementById: (id: string) => elements[id] || makeStubEl(),
      addEventListener() {},
      querySelector: () => null,
      querySelectorAll: () => [],
    },
    requestAnimationFrame: (fn: () => void) => fn(),
    setTimeout,
    clearTimeout,
    Date,
    Math,
    JSON,
    Map,
    Set,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    Promise,
    console,
  }

  const pad2 = (n: number) => (n < 10 ? `0${n}` : String(n))
  const expectedLocal = (iso: string) => {
    const d = new Date(iso)
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
  }

  const startIso = '2026-12-09T07:10:02.123Z'
  const sameDayEndIso = '2026-12-09T07:18:45.678Z'
  const nextDayEndIso = '2026-12-10T09:05:00.000Z'

  const result = vm.runInNewContext(
    `(function() {
      ${combined}
      state.lang = 'zh-CN';
      state.wfSelectedStepId = 'ew-plan-1';

      const singleFmt = formatDisplayTime(${JSON.stringify(startIso)});
      const noTzFmt = formatDisplayTime('2026-12-09T15:10:02.987');
      const pureDateFmt = formatDisplayTime('2026-12-09');
      const invalidFmt = formatDisplayTime('custom-label');
      const emptyFmt = formatDisplayTime('');
      const sameDayRange = formatDisplayTimeRange(${JSON.stringify(startIso)}, ${JSON.stringify(sameDayEndIso)});
      const crossDayRange = formatDisplayTimeRange(${JSON.stringify(startIso)}, ${JSON.stringify(nextDayEndIso)});

      const wfHtml = renderSessionWfDetailInner({
        loading: false,
        error: null,
        id: 'ew-time-test',
        data: {
          id: 'ew-time-test',
          status: 'active',
          steps: [{ id: 'ew-plan-1', command: 'ew-plan', status: 'completed' }],
          runs: [{
            id: 'run-001',
            step_id: 'ew-plan-1',
            status: 'sealed',
            started_at: ${JSON.stringify(startIso)},
            finished_at: ${JSON.stringify(sameDayEndIso)},
          }],
          artifacts: {},
        },
      }, null);

      const hostHtml = renderSessionHostDetailInner({
        loading: false,
        error: null,
        session: 'host-1',
        host: 'agy',
        page: 1,
        data: {
          total: 1,
          entries: [{ role: 'user', timestamp: ${JSON.stringify(startIso)}, content: 'hello' }],
        },
      });

      const sections = [];
      const addSection = (id, title, actions, bodyHtml, badgeHtml) => {
        sections.push({ id, bodyHtml });
      };
      buildTriageCloseoutSections(addSection, {
        showOps: true,
        showCloseoutsSection: false,
        unharvested: [{ id: 'ew-unh', evolve_signals: [], completed_at: ${JSON.stringify(startIso)} }],
        closeoutJobs: [],
        pendingCloseoutJobs: [],
        doneCloseoutJobs: [],
        queuedSessionIds: new Set(),
        tipJumpWorkflow: 'jump',
      });
      buildTriageOpsSections(addSection, {
        showOps: false,
        showHookJobsSection: true,
        reminders: [],
        hookJobs: [{ id: 'hj-1', host: 'agy', session: 's-1', state: 'failed', attempts: 2, updated_at: ${JSON.stringify(sameDayEndIso)} }],
        pendingHookJobs: [{ id: 'hj-1', host: 'agy', session: 's-1', state: 'failed', attempts: 2, updated_at: ${JSON.stringify(sameDayEndIso)} }],
        doneHookJobs: [],
        failedHookJobs: [{ id: 'hj-1', host: 'agy', session: 's-1', state: 'failed', attempts: 2, updated_at: ${JSON.stringify(sameDayEndIso)} }],
        tipJumpWorkflow: 'jump',
        tipJumpHost: 'jump',
      });
      const kbHtml = renderKbDetailInner({
        loading: false,
        error: null,
        id: 'mem-1',
        data: {
          record: { id: 'mem-1', kind: 'episodic', scope: 'project', status: 'active', content: 'lesson' },
          history: [{ version: 2, reason: 'update', archivedAt: ${JSON.stringify(startIso)}, content: 'old' }],
        },
      }, { inline: true });

      return {
        singleFmt,
        noTzFmt,
        pureDateFmt,
        invalidFmt,
        emptyFmt,
        sameDayRange,
        crossDayRange,
        wfHtml,
        hostHtml,
        triageHtml: sections.map((s) => s.bodyHtml).join('\\n'),
        kbHtml,
      };
    })()`,
    ctx,
  ) as {
    singleFmt: string
    noTzFmt: string
    pureDateFmt: string
    invalidFmt: string
    emptyFmt: string
    sameDayRange: string
    crossDayRange: string
    wfHtml: string
    hostHtml: string
    triageHtml: string
    kbHtml: string
  }

  const expStart = expectedLocal(startIso)
  const expSameEnd = expectedLocal(sameDayEndIso)
  const expNextEnd = expectedLocal(nextDayEndIso)

  assert.equal(result.singleFmt, expStart)
  assert.equal(result.noTzFmt, '2026-12-09 15:10:02')
  assert.equal(result.pureDateFmt, '2026-12-09')
  assert.equal(result.invalidFmt, 'custom-label')
  assert.equal(result.emptyFmt, '')
  assert.equal(
    result.sameDayRange,
    expStart.slice(0, 10) === expSameEnd.slice(0, 10)
      ? `${expStart} → ${expSameEnd.slice(11)}`
      : `${expStart} → ${expSameEnd}`,
  )
  assert.equal(result.crossDayRange, `${expStart} → ${expNextEnd}`)

  for (const [label, html] of [
    ['sessions wf', result.wfHtml],
    ['sessions host', result.hostHtml],
    ['triage', result.triageHtml],
    ['kb', result.kbHtml],
  ]) {
    assert.doesNotMatch(html, /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/, `${label} should not render raw ISO T timestamp`)
  }
  assert.ok(result.wfHtml.includes(result.sameDayRange))
  assert.ok(result.hostHtml.includes(expStart))
  assert.ok(result.triageHtml.includes(expStart))
  assert.ok(result.triageHtml.includes(expSameEnd))
  assert.ok(result.kbHtml.includes(expStart))
})

test('vendored beautiful-mermaid SVG renderer covers 6 diagram types, offline theming, ID scoping, extensibility, and graceful fallback', async () => {
  const vm = await import('node:vm')
  const panelHtml = readFileSync(resolve(repoRoot, 'panel.html'), 'utf8')
  const readerHtml = readFileSync(resolve(repoRoot, 'reader.html'), 'utf8')
  assert.match(panelHtml, /function renderDiagramBlock\(/, 'panel.html must include renderDiagramBlock')
  assert.match(readerHtml, /function renderDiagramBlock\(/, 'reader.html must include renderDiagramBlock')
  assert.match(panelHtml, /__evolveMermaidEngine/, 'panel.html must inline beautiful-mermaid engine')
  assert.match(readerHtml, /__evolveMermaidEngine/, 'reader.html must inline beautiful-mermaid engine')

  const vendorJs = readFileSync(resolve(repoRoot, 'src/panel/vendor/beautiful-mermaid.min.js'), 'utf8')
  const files = [
    'src/panel/core/i18n.js',
    'src/panel/core/state.js',
    'src/panel/core/mermaid.js',
    'src/panel/core/markdown.js',
  ]
  const combined = files.map((f) => readFileSync(resolve(repoRoot, f), 'utf8')).join('\n;\n')

  const ctx = vm.createContext({
    document: { getElementById: () => null, addEventListener() {}, documentElement: { lang: 'zh-CN' } },
    navigator: { language: 'zh-CN' },
    setTimeout,
    clearTimeout,
    atob,
    btoa,
    TextEncoder,
    TextDecoder,
    console,
  })
  vm.runInContext('this.window = this; this.self = this; this.orca = { locale: "zh-CN" }; this.addEventListener = function() {};', ctx)
  vm.runInContext(vendorJs, ctx)

  const res = vm.runInContext(
    `(function() {
      ${combined}

      const screenshotFlow = [
        '### 跨模块架构影响图',
        '',
        '\`\`\`mermaid',
        'flowchart LR',
        '  H5["quality-h5 (H5QualityInspectionReportResultsComponentServiceImpl)"] -->|"onSpecialInspectionPassed (缺segmentNo: STD-002)\\\\nreportVerifyUnqualified (误刷任务态: SPEC-004)\\\\ngetSpecialReportInfo/DetailData (漏过滤: SPEC-003/STD-010)"| Common["quality-common (Callback & MapperXML)"]',
        '  Common -->|"单JVM注入"| Ship["quality-cms (ShippingServiceImpl)"]',
        '  Ship -->|"多批次State2重复SPECIAL_INS: SPEC-001/STD-001\\\\nloadExisting缺report_result=1: STD-006\\\\n未切SHIPPING_PENDING: SPEC-002"| DB["MySQL (quality_inspection_report_results_component / supplement_item)"]',
        '  Core["quality-cms (CoreServiceImpl / ServiceImpl / SnapshotServiceImpl)"] -->|"parentUnitId漂移unique_key: STD-003\\\\n快照与幂等冗余SQL: STD-004\\\\nVO口径与兜底: SPEC-005/006 & STD-005/007"| DB',
        '\`\`\`',
      ].join('\\n');

      const multiDiagMd = [
        '\`\`\`mermaid',
        'flowchart TD',
        '  subgraph Backend ["Core Services"]',
        '    A([Start])-->B{Valid?}',
        '    B -->|Yes| C[(Database)]',
        '    B -.->|No| D((Retry))',
        '    D --> B',
        '  end',
        '\`\`\`',
        '',
        '\`\`\`mermaid',
        'erDiagram',
        '  ORDER ||--o{ LINE-ITEM : contains',
        '\`\`\`',
      ].join('\\n');

      const seqMd = [
        '\`\`\`mermaid',
        'sequenceDiagram',
        '  autonumber',
        '  actor User as 用户',
        '  participant API as Gateway',
        '  participant DB as Storage',
        '  User->>API: 提交请求',
        '  loop 重试检查',
        '    API->>DB: 查询状态',
        '    DB-->>API: 返回结果',
        '  end',
        '  Note over API,DB: 支持中文与换行<br/>第二行说明',
        '  API->>API: 本地缓存刷新',
        '\`\`\`',
      ].join('\\n');

      const stateMd = [
        '\`\`\`mermaid',
        'stateDiagram-v2',
        '  [*] --> Draft',
        '  Draft --> Active : approve',
        '  Active --> Archived : retire',
        '  Archived --> [*]',
        '\`\`\`',
      ].join('\\n');

      const classMd = [
        '\`\`\`mermaid',
        'classDiagram',
        '  class Service {',
        '    +execute()',
        '  }',
        '  class Impl {',
        '    +run()',
        '  }',
        '  Service <|-- Impl : implements',
        '\`\`\`',
      ].join('\\n');

      const xyMd = [
        '\`\`\`mermaid',
        'xychart-beta',
        '  x-axis [Q1, Q2, Q3]',
        '  bar [10, 25, 18]',
        '\`\`\`',
      ].join('\\n');

      const fallbackMd = [
        '\`\`\`mermaid',
        'gantt',
        '  title Unsupported Diagram',
        '  section A',
        '  Task1 :a1, 2026-01-01, 3d',
        '\`\`\`',
      ].join('\\n');

      registerDiagramRenderer('demo-diag', (code) => ({
        badge: 'demo-diag',
        svg: '<svg class="mmd-svg" viewBox="0 0 100 40"><text x="10" y="20">' + escapeHtml(code.trim()) + '</text></svg>',
        width: 100,
        height: 40,
      }));
      const customMd = '\`\`\`demo-diag\\nhello-ext\\n\`\`\`';

      return {
        screenshotHtml: renderArtifactMarkdown(screenshotFlow),
        multiHtml: renderArtifactMarkdown(multiDiagMd),
        seqHtml: renderArtifactMarkdown(seqMd),
        stateHtml: renderArtifactMarkdown(stateMd),
        classHtml: renderArtifactMarkdown(classMd),
        xyHtml: renderArtifactMarkdown(xyMd),
        fallbackHtml: renderArtifactMarkdown(fallbackMd),
        customHtml: renderArtifactMarkdown(customMd),
      };
    })()`,
    ctx,
  ) as Record<string, string>

  // 1. Screenshot flowchart LR (long Java names, multiline Chinese labels, offline Orca theme tokens)
  assert.match(res.screenshotHtml, /class="md-mermaid-block"/, 'flowchart LR should render mermaid block')
  assert.match(res.screenshotHtml, /mermaid · flowchart LR/, 'badge should report flowchart LR')
  assert.match(res.screenshotHtml, /<svg\b[^>]*class="mmd-svg"/, 'should emit inline SVG with mmd-svg class')
  assert.match(res.screenshotHtml, /--orca-background/, 'should bind Orca CSS theme variables without cyclic --bg')
  assert.doesNotMatch(res.screenshotHtml, /@import\s+url\(/i, 'must strip external Google Fonts @import for offline frames')
  assert.match(res.screenshotHtml, /quality-h5/, 'should include H5 node label')
  assert.match(res.screenshotHtml, /ShippingServiceImpl/, 'should include Ship node label')
  assert.match(res.screenshotHtml, /SPEC-001\/STD-001/, 'should preserve multiline edge label content')
  assert.match(res.screenshotHtml, /data-mmd-action="toggle-view"/, 'should include diagram/source toggle')
  assert.match(res.screenshotHtml, /data-mmd-action="expand"/, 'should include lightbox expand button')

  // 2. Multiple diagrams in one doc get scoped SVG marker IDs & ER diagram works
  assert.match(res.multiHtml, /Core Services/, 'should render subgraph title')
  assert.match(res.multiHtml, /mermaid · erDiagram/, 'should render ER diagram')
  assert.match(res.multiHtml, /-mmd-\d+/, 'should scope SVG internal marker IDs per diagram')

  // 3. Sequence, State, Class, XY Chart
  assert.match(res.seqHtml, /mermaid · sequenceDiagram/, 'should render sequenceDiagram badge')
  assert.match(res.seqHtml, /提交请求/, 'should render Chinese sequence message')
  assert.match(res.stateHtml, /mermaid · stateDiagram-v2/, 'should render stateDiagram-v2 badge')
  assert.match(res.stateHtml, /Draft/, 'should render Draft state')
  assert.match(res.classHtml, /mermaid · classDiagram/, 'should render classDiagram badge')
  assert.match(res.classHtml, /implements/, 'should render class relationship')
  assert.match(res.xyHtml, /mermaid · xychart-beta/, 'should render xychart-beta badge')

  // 4. Extensible diagram renderer registry works for future non-mermaid languages
  assert.match(res.customHtml, /data-diagram-lang="demo-diag"/, 'registered custom language should render in shared shell')
  assert.match(res.customHtml, /hello-ext/, 'custom renderer output should appear')

  // 5. Unsupported Mermaid diagram type gracefully falls back to plain code block
  assert.match(res.fallbackHtml, /class="md-code-block"/, 'unsupported gantt should fall back to md-code-block')
  assert.doesNotMatch(res.fallbackHtml, /class="md-mermaid-block"/, 'unsupported diagram must not render broken mermaid block')
})

async function renderRunReportForTest(runId: string, found: boolean) {
  const vm = await import('node:vm')
  const makeStubEl = () => ({
    innerHTML: '',
    textContent: '',
    value: '',
    hidden: false,
    disabled: false,
    dataset: {} as Record<string, string>,
    style: {} as Record<string, string>,
    className: '',
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false } },
    setAttribute() {},
    removeAttribute() {},
    addEventListener() {},
    querySelector() { return null },
    querySelectorAll() { return [] },
  })
  const calls: Array<{ name: string; input: any }> = []
  const apiCalls: string[] = []
  const modalBody = makeStubEl()
  const ctx = {
    document: {
      getElementById: (id: string) => id === 'artifact-modal-body' ? modalBody : makeStubEl(),
      addEventListener() {},
      documentElement: { lang: 'zh-CN' },
    },
    apiCalls,
    runId,
    window: {
      addEventListener() {},
      orca: {
        locale: 'zh-CN',
        plugin: {
          async request(name: string, input: any) {
            calls.push({ name, input: { ...input } })
            if (found && name === 'panel.readRunFile' && input.runId === 'run-010' && input.relativePath === 'report.md') {
              return { found: true, content: '# Run 010 Report', path: 'report.md' }
            }
            return { found: false, error: 'Run file not found: report.md' }
          },
        },
      },
    },
    navigator: { language: 'zh-CN' },
    setTimeout,
    clearTimeout,
    Map,
    Set,
    Array,
    Object,
    Number,
    String,
    Boolean,
    Math,
    JSON,
    RegExp,
    Error,
    Promise,
    console,
  }
  const files = [
    'src/panel/core/i18n.js',
    'src/panel/core/state.js',
    'src/panel/core/api.js',
    'src/panel/core/mermaid.js',
    'src/panel/core/markdown.js',
    'src/panel/tabs/sessions.js',
  ]
  const combined = files.map((f) => readFileSync(resolve(repoRoot, f), 'utf8')).join('\n;\n')
  await vm.runInNewContext(
    `(async function() {
      ${combined}
      state.lang = 'zh-CN';
      state.readerMode = ${JSON.stringify(found ? 'modal' : 'editor')};
      state.wfDetail = { id: 'session-1', data: { artifacts: [
        { id: 'run-009-report', run_id: 'run-009', path: 'report.md' },
      ] } };
      function getCurrentWsPath() { return '/repo'; }
      async function api(_method, _path, { query }) {
        apiCalls.push(query.artifactId);
        return { content: '# Run 009 Report', path: 'report.md' };
      }
      await openArtifactModal('session-1', 'report.md', runId + ' / report.md', runId);
    })()`,
    ctx,
  )

  return { calls, apiCalls, html: modalBody.innerHTML }
}

test('openArtifactModal loads the exact Run report', async () => {
  const { calls, apiCalls, html } = await renderRunReportForTest('run-010', true)
  assert.deepEqual(calls, [{
    name: 'panel.readRunFile',
    input: { sessionId: 'session-1', runId: 'run-010', relativePath: 'report.md' },
  }])
  assert.deepEqual(apiCalls, [])
  assert.match(html, /<h1>Run 010 Report<\/h1>/)
})

test('openArtifactModal reports a missing Run report without showing the previous one', async () => {
  const { apiCalls, html } = await renderRunReportForTest('run-010', false)
  assert.match(html, /本轮报告尚未生成/)
  assert.doesNotMatch(html, /Run 009 Report/)
  assert.deepEqual(apiCalls, [])
})

test('openArtifactModal uses the sealed artifact ID for a report belonging to the selected Run', async () => {
  const { apiCalls, html } = await renderRunReportForTest('run-009', true)
  assert.deepEqual(apiCalls, ['run-009-report'])
  assert.match(html, /<h1>Run 009 Report<\/h1>/)
})

test('triage hook jobs support dismiss-all, per-row dismiss, dismissed filter tab, and restore with capability gating', async () => {
  const vm = await import('node:vm')
  const { readFileSync } = await import('node:fs')
  const repoRoot = resolve(import.meta.dirname, '..')
  const apiCalls: Array<{ method: string; path: string; body?: unknown }> = []

  const makeEl = (id = '') => {
    const listeners = new Map<string, Array<(e?: unknown) => unknown>>()
    return {
      id,
      innerHTML: '',
      textContent: '',
      disabled: false,
      dataset: {} as Record<string, string>,
      style: {} as Record<string, string>,
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      addEventListener(ev: string, fn: (e?: unknown) => unknown) {
        const list = listeners.get(ev) || []
        list.push(fn)
        listeners.set(ev, list)
      },
      async click() {
        for (const fn of [...(listeners.get('click') || [])]) {
          await fn({ preventDefault() {}, stopPropagation() {} })
        }
      },
      setAttribute() {},
      removeAttribute() {},
      querySelector: () => null,
      querySelectorAll: () => [],
      closest: () => null,
    }
  }

  const byId = new Map<string, ReturnType<typeof makeEl>>()
  const getEl = (id: string) => {
    let el = byId.get(id)
    if (!el) {
      el = makeEl(id)
      byId.set(id, el)
    }
    return el
  }

  const ctx: Record<string, unknown> = {
    document: {
      getElementById: getEl,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
      body: makeEl('body'),
      documentElement: makeEl('html'),
    },
    window: {
      orca: { locale: 'zh-CN', plugin: { request: async () => ({}) } },
      localStorage: { getItem: () => null, setItem() {} },
      addEventListener() {},
    },
    navigator: { language: 'zh-CN' },
    localStorage: { getItem: () => null, setItem() {} },
    setTimeout,
    clearTimeout,
    Map,
    Set,
    Array,
    Object,
    Number,
    String,
    Boolean,
    Math,
    JSON,
    RegExp,
    Error,
    Promise,
    console,
    apiCalls,
    byId,
  }

  const files = [
    'src/panel/core/i18n.js',
    'src/panel/core/state.js',
    'src/panel/core/capabilities.js',
    'src/panel/tabs/triage.js',
  ]
  const combined = files.map((f) => readFileSync(resolve(repoRoot, f), 'utf8')).join('\n;\n')

  const out = await vm.runInNewContext(
    `(async function() {
      ${combined}
      state.lang = 'zh-CN';
      function renderNoticeBanner() { return ''; }
      function bindNoticeClose() {}
      function bindReorderableModules() {}
      function bindSkillActionButtons() {}
      function bindSkillActionMenus() {}
      function renderSkillActionButton() { return ''; }
      function renderReorderableModules(modDefs) {
        const ids = Object.keys(modDefs);
        return {
          visibleIds: ids,
          html: ids.map((k) => modDefs[k].controlsHtml + '\\n' + modDefs[k].badgeHtml + '\\n' + modDefs[k].bodyHtml).join('\\n'),
        };
      }
      async function api(method, path, opts) {
        apiCalls.push({ method, path, body: opts && opts.body });
        if (path === '/api/v1/hook-jobs/dismiss') return { dismissed: opts && opts.body && opts.body.id ? 1 : 2 };
        if (path === '/api/v1/hook-jobs/restore') return { restored: 1 };
        return {};
      }
      let refreshCount = 0;
      async function refreshAll() { refreshCount += 1; }
      function renderBody() {}

      const pendingId = 'a'.repeat(64);
      const dismissedId = 'b'.repeat(64);
      const doneId = 'c'.repeat(64);
      const triageData = {
        pendingChanges: [],
        conflicts: [],
        reminders: [],
        unharvested: [],
        closeoutJobs: [],
        harvests: [],
        hookJobs: [
          { id: pendingId, host: 'agy', session: 'sess-pending', state: 'pending', attempts: 4, last_error: 'Missing baseUrl', updated_at: '2026-12-11T01:52:00Z' },
          { id: dismissedId, host: 'claude', session: 'sess-dismissed', state: 'dismissed', attempts: 2, dismissed_at: '2026-12-11T01:55:00Z', updated_at: '2026-12-11T01:55:00Z' },
          { id: doneId, host: 'codex', session: 'sess-done', state: 'done', attempts: 1, updated_at: '2026-12-11T01:50:00Z' },
        ],
      };

      // 1. Unsupported CLI hides dismiss/restore buttons and dismissed filter chip (when no dismissed jobs)
      state.status = { capabilities: ['triage', 'kb'] };
      state.triageFilter = 'ops';
      state.hookJobFilter = 'pending';
      const bodyUnsupported = document.getElementById('triage-body-unsupported');
      renderTriageTab(bodyUnsupported, { ...triageData, hookJobs: [triageData.hookJobs[0], triageData.hookJobs[2]] }, null);
      const unsupportedHtml = bodyUnsupported.innerHTML;

      // 2. Supported CLI enables dismiss-all & per-row dismiss on pending jobs
      byId.clear();
      state.status = { capabilities: ['triage', 'hook-jobs-dismiss'] };
      const bodyPending = document.getElementById('triage-body-pending');
      const dismissRowBtn = { disabled: false, dataset: { dismissHookId: pendingId }, _fn: null, addEventListener(_e, fn) { this._fn = fn; } };
      const restoreRowBtn = { disabled: false, dataset: { restoreHookId: dismissedId }, _fn: null, addEventListener(_e, fn) { this._fn = fn; } };
      bodyPending.querySelectorAll = (sel) => {
        if (sel === '[data-dismiss-hook-id]') return [dismissRowBtn];
        if (sel === '[data-restore-hook-id]') return [restoreRowBtn];
        return [];
      };
      renderTriageTab(bodyPending, triageData, null);
      const pendingHtml = bodyPending.innerHTML;

      await document.getElementById('btn-dismiss-hooks').click();
      await dismissRowBtn._fn();
      await document.getElementById('btn-restore-hooks').click();
      await restoreRowBtn._fn();

      // 3. Switching to dismissed filter renders dismissed row + restore button
      state.hookJobFilter = 'dismissed';
      const bodyDismissed = document.getElementById('triage-body-dismissed');
      renderTriageTab(bodyDismissed, triageData, null);
      const dismissedHtml = bodyDismissed.innerHTML;

      // 4. Only dismissed jobs remaining still keeps card visible under ops tab
      const onlyDismissedData = { ...triageData, hookJobs: [triageData.hookJobs[1]] };
      const bodyOnlyDismissed = document.getElementById('triage-body-only-dismissed');
      renderTriageTab(bodyOnlyDismissed, onlyDismissedData, null);
      const onlyDismissedHtml = bodyOnlyDismissed.innerHTML;

      return {
        unsupportedHtml,
        pendingHtml,
        dismissedHtml,
        onlyDismissedHtml,
        refreshCount,
        isPendingDone: isJobDone(triageData.hookJobs[0]),
        isDismissedDone: isJobDone(triageData.hookJobs[1]),
        isDismissedFlag: isJobDismissed(triageData.hookJobs[1]),
      };
    })()`,
    ctx,
  ) as {
    unsupportedHtml: string
    pendingHtml: string
    dismissedHtml: string
    onlyDismissedHtml: string
    refreshCount: number
    isPendingDone: boolean
    isDismissedDone: boolean
    isDismissedFlag: boolean
  }

  assert.equal(out.isPendingDone, false)
  assert.equal(out.isDismissedDone, true, 'dismissed hook job must be excluded from pending counts')
  assert.equal(out.isDismissedFlag, true)
  assert.equal(out.unsupportedHtml.includes('id="btn-dismiss-hooks"'), false, 'dismiss-all must be hidden when CLI lacks hook-jobs-dismiss capability')
  assert.equal(out.unsupportedHtml.includes('data-dismiss-hook-id='), false, 'per-row dismiss must be hidden when CLI lacks hook-jobs-dismiss capability')
  assert.equal(out.unsupportedHtml.includes('id="btn-restore-hooks"'), false, 'restore-all must be hidden when CLI lacks hook-jobs-dismiss capability')
  assert.equal(out.unsupportedHtml.includes('data-hook-job-filter="dismissed"'), false, 'dismissed filter chip must be hidden when unsupported and no dismissed jobs exist')
  assert.match(out.pendingHtml, /id="btn-dismiss-hooks"\s+data-tip=/, 'dismiss-all must be enabled for pending hook jobs when capability is present')
  assert.match(out.pendingHtml, /id="btn-restore-hooks"/, 'restore-all button should render when dismissed hook jobs exist')
  assert.match(out.pendingHtml, /已忽略 \(1\)/, 'dismissed filter chip should display count')
  assert.match(out.pendingHtml, /data-dismiss-hook-id="/, 'pending hook job row should show per-row dismiss button')
  assert.match(out.dismissedHtml, /sess-dismissed/, 'dismissed filter should display dismissed hook job')
  assert.match(out.dismissedHtml, /data-restore-hook-id="/, 'dismissed hook job row should show restore button')
  assert.match(out.onlyDismissedHtml, /sess-dismissed/, 'ops view must still display hook jobs card when only dismissed jobs exist')
  assert.equal(out.refreshCount, 4)
  assert.deepEqual(
    JSON.parse(JSON.stringify(apiCalls)),
    [
      { method: 'POST', path: '/api/v1/hook-jobs/dismiss', body: {} },
      { method: 'POST', path: '/api/v1/hook-jobs/dismiss', body: { id: 'a'.repeat(64) } },
      { method: 'POST', path: '/api/v1/hook-jobs/restore', body: {} },
      { method: 'POST', path: '/api/v1/hook-jobs/restore', body: { id: 'b'.repeat(64) } },
    ],
  )
})

test('triage harvest candidates support capability-gated dismiss/restore, reason display, and dismissed filter', async () => {
  const vm = await import('node:vm')
  const apiCalls: Array<{ method: string; path: string; body: unknown }> = []

  const makeEl = (id = '') => {
    const listeners = new Map<string, Array<(e?: unknown) => unknown>>()
    return {
      id,
      innerHTML: '',
      textContent: '',
      disabled: false,
      dataset: {} as Record<string, string>,
      style: {} as Record<string, string>,
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      addEventListener(ev: string, fn: (e?: unknown) => unknown) {
        const list = listeners.get(ev) || []
        list.push(fn)
        listeners.set(ev, list)
      },
      async click() {
        for (const fn of [...(listeners.get('click') || [])]) {
          await fn({ preventDefault() {}, stopPropagation() {} })
        }
      },
      setAttribute() {},
      removeAttribute() {},
      querySelector: () => null,
      querySelectorAll: () => [],
      closest: () => null,
    }
  }

  const byId = new Map<string, ReturnType<typeof makeEl>>()
  const getEl = (id: string) => {
    let el = byId.get(id)
    if (!el) {
      el = makeEl(id)
      byId.set(id, el)
    }
    return el
  }

  const ctx: Record<string, unknown> = {
    document: {
      getElementById: getEl,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
      body: makeEl('body'),
      documentElement: makeEl('html'),
    },
    window: {
      orca: { locale: 'zh-CN', plugin: { request: async () => ({}) } },
      localStorage: { getItem: () => null, setItem() {} },
      addEventListener() {},
    },
    navigator: { language: 'zh-CN' },
    localStorage: { getItem: () => null, setItem() {} },
    setTimeout,
    clearTimeout,
    Map,
    Set,
    Array,
    Object,
    Number,
    String,
    Boolean,
    Math,
    JSON,
    RegExp,
    Error,
    Promise,
    console,
    apiCalls,
    byId,
  }

  const files = [
    'src/panel/core/i18n.js',
    'src/panel/core/state.js',
    'src/panel/core/capabilities.js',
    'src/panel/tabs/triage.js',
  ]
  const combined = files.map((f) => readFileSync(resolve(repoRoot, f), 'utf8')).join('\n;\n')

  const out = await vm.runInNewContext(
    `(async function() {
      ${combined}
      state.lang = 'zh-CN';
      function renderNoticeBanner() { return ''; }
      function bindNoticeClose() {}
      function bindReorderableModules() {}
      function bindSkillActionButtons() {}
      function bindSkillActionMenus() {}
      function renderSkillActionButton() { return ''; }
      function renderReorderableModules(modDefs) {
        const ids = Object.keys(modDefs);
        return {
          visibleIds: ids,
          html: ids.map((k) => modDefs[k].controlsHtml + '\\n' + modDefs[k].badgeHtml + '\\n' + modDefs[k].bodyHtml).join('\\n'),
        };
      }
      async function api(method, path, opts) {
        apiCalls.push({ method, path, body: opts && opts.body });
        if (path === '/api/v1/candidates/dismiss') return { dismissed: 1 };
        if (path === '/api/v1/candidates/restore') return { restored: 1 };
        return {};
      }
      let refreshCount = 0;
      async function refreshAll() { refreshCount += 1; }
      function renderBody() {}

      const closeoutId = '1'.repeat(64);
      const pendingCandId = 'a'.repeat(64);
      const dismissedCandId = 'b'.repeat(64);
      const routedCandId = 'c'.repeat(64);
      const triageData = {
        pendingChanges: [],
        conflicts: [],
        reminders: [],
        unharvested: [],
        closeoutJobs: [],
        hookJobs: [],
        harvests: [{
          closeoutId,
          sessionId: 'sess-cand-1',
          candidates: [
            { id: pendingCandId, title: 'Pending candidate', content: 'Needs triage' },
            { id: dismissedCandId, title: 'Dismissed candidate', content: 'Duplicate detail', route_state: { route: 'dismissed', status: 'dismissed', reason: 'covered by existing wiki' } },
            { id: routedCandId, title: 'Routed candidate', content: 'Already handled', route_state: { route: 'wiki', status: 'applied' } },
          ],
        }],
      };

      // 1. Unsupported CLI hides dismiss/restore buttons and dismissed filter chip (when no dismissed candidates)
      state.status = { capabilities: ['triage', 'kb'] };
      state.triageFilter = 'harvests';
      state.candidateFilter = 'pending';
      const bodyUnsupported = document.getElementById('cand-body-unsupported');
      renderTriageTab(bodyUnsupported, {
        ...triageData,
        harvests: [{ ...triageData.harvests[0], candidates: [triageData.harvests[0].candidates[0], triageData.harvests[0].candidates[2]] }],
      }, null);
      const unsupportedHtml = bodyUnsupported.innerHTML;

      // 2. Supported CLI renders per-row dismiss button and dismissed filter chip
      byId.clear();
      state.status = { capabilities: ['triage', 'candidates-dismiss'] };
      state.candidateFilter = 'pending';
      const bodyPending = document.getElementById('cand-body-pending');
      const dismissBtn = { disabled: false, dataset: { dismissCandidateId: pendingCandId, dismissCandidateCloseout: closeoutId }, _fn: null, addEventListener(_e, fn) { this._fn = fn; } };
      const restoreBtn = { disabled: false, dataset: { restoreCandidateId: dismissedCandId, restoreCandidateCloseout: closeoutId }, _fn: null, addEventListener(_e, fn) { this._fn = fn; } };
      bodyPending.querySelectorAll = (sel) => {
        if (sel === '[data-dismiss-candidate-id]') return [dismissBtn];
        if (sel === '[data-restore-candidate-id]') return [restoreBtn];
        return [];
      };
      renderTriageTab(bodyPending, triageData, null);
      const pendingHtml = bodyPending.innerHTML;

      await dismissBtn._fn();
      await restoreBtn._fn();

      // 3. Switching to dismissed filter renders dismissed candidate + reason + restore button
      state.candidateFilter = 'dismissed';
      const bodyDismissed = document.getElementById('cand-body-dismissed');
      renderTriageTab(bodyDismissed, triageData, null);
      const dismissedHtml = bodyDismissed.innerHTML;

      // 3b. Switching to handled (done) filter hides per-row dismiss button on already routed/applied rows
      state.candidateFilter = 'done';
      const bodyDone = document.getElementById('cand-body-done');
      renderTriageTab(bodyDone, triageData, null);
      const doneHtml = bodyDone.innerHTML;

      // 4. Only dismissed candidates remaining still keeps card visible under harvests tab
      state.candidateFilter = 'dismissed';
      const onlyDismissedData = {
        ...triageData,
        harvests: [{ ...triageData.harvests[0], candidates: [triageData.harvests[0].candidates[1]] }],
      };
      const bodyOnlyDismissed = document.getElementById('cand-body-only-dismissed');
      renderTriageTab(bodyOnlyDismissed, onlyDismissedData, null);
      const onlyDismissedHtml = bodyOnlyDismissed.innerHTML;

      return {
        unsupportedHtml,
        pendingHtml,
        dismissedHtml,
        doneHtml,
        onlyDismissedHtml,
        refreshCount,
        isPending: isHarvestCandidatePending(triageData.harvests[0].candidates[0]),
        isDismissedPending: isHarvestCandidatePending(triageData.harvests[0].candidates[1]),
        isDismissedFlag: isHarvestCandidateDismissed(triageData.harvests[0].candidates[1]),
        routeLabel: tRoute('dismissed'),
      };
    })()`,
    ctx,
  ) as {
    unsupportedHtml: string
    pendingHtml: string
    dismissedHtml: string
    doneHtml: string
    onlyDismissedHtml: string
    refreshCount: number
    isPending: boolean
    isDismissedPending: boolean
    isDismissedFlag: boolean
    routeLabel: string
  }

  assert.equal(out.isPending, true)
  assert.equal(out.isDismissedPending, false, 'dismissed candidate must be excluded from pending counts')
  assert.equal(out.isDismissedFlag, true)
  assert.equal(out.routeLabel, '已忽略')
  assert.equal(out.unsupportedHtml.includes('data-dismiss-candidate-id='), false, 'per-row dismiss must be hidden when CLI lacks candidates-dismiss capability')
  assert.equal(out.unsupportedHtml.includes('data-candidate-filter="dismissed"'), false, 'dismissed filter chip must be hidden when unsupported and no dismissed candidates exist')
  assert.match(out.pendingHtml, /已忽略 \(1\)/, 'dismissed filter chip should display count')
  assert.match(out.pendingHtml, /data-dismiss-candidate-id="/, 'pending candidate row should show per-row dismiss button')
  assert.match(out.dismissedHtml, /Dismissed candidate/, 'dismissed filter should display dismissed candidate')
  assert.match(out.dismissedHtml, /covered by existing wiki/, 'dismissed candidate row should display dismiss reason')
  assert.match(out.dismissedHtml, /data-restore-candidate-id="/, 'dismissed candidate row should show restore button')
  assert.match(out.doneHtml, /Routed candidate/, 'handled filter should display applied/routed candidate')
  assert.equal(out.doneHtml.includes('data-dismiss-candidate-id='), false, 'already applied/routed candidates must not expose per-row dismiss button')
  assert.match(out.onlyDismissedHtml, /Dismissed candidate/, 'harvests view must keep candidates card visible when only dismissed candidates exist')
  assert.equal(out.refreshCount, 2)
  assert.deepEqual(
    JSON.parse(JSON.stringify(apiCalls)),
    [
      { method: 'POST', path: '/api/v1/candidates/dismiss', body: { closeoutId: '1'.repeat(64), candidateId: 'a'.repeat(64) } },
      { method: 'POST', path: '/api/v1/candidates/restore', body: { closeoutId: '1'.repeat(64), candidateId: 'b'.repeat(64) } },
    ],
  )
})

test('Orca Bot and non-Evolve workspaces never leak previous backend data, preserve pool reuse, and reconnect once initialized', async () => {
  const tmpRoot = mkdtempSync(resolve(tmpdir(), 'evolve-bot-isolation-'))
  const projRoot = resolve(tmpRoot, 'proj-a')
  const plainDir = resolve(tmpRoot, 'plain-folder')
  const botDir = resolve(tmpRoot, '.orca', 'bots', 'bot')
  mkdirSync(resolve(projRoot, '.evolve'), { recursive: true })
  mkdirSync(plainDir, { recursive: true })
  mkdirSync(botDir, { recursive: true })

  const spawnLog = resolve(tmpRoot, 'spawns.log')
  const mockCliPath = resolve(tmpRoot, 'mock-isolation-cli.cjs')
  writeFileSync(
    mockCliPath,
    `
      const fs = require('node:fs');
      const path = require('node:path');
      const http = require('node:http');
      fs.appendFileSync(${JSON.stringify(spawnLog)}, 'spawn\\n');
      const token = process.env.EVOLVE_PANEL_TOKEN || '';
      const rootIdx = process.argv.indexOf('--root');
      let currentRoot = rootIdx !== -1 ? process.argv[rootIdx + 1] : process.cwd();
      const looksLikeWorkspace = (dir) => ['.evolve', '.agent-memory', 'wiki', '.workflow', '.git']
        .some((m) => fs.existsSync(path.join(dir, m)));
      const srv = http.createServer((req, res) => {
        if (req.headers['x-evolve-token'] !== token) { res.writeHead(401); res.end('no'); return; }
        const url = new URL(req.url || '/', 'http://127.0.0.1');
        if (url.pathname === '/api/v1/health') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ version: '0.14.1-test', apiVersion: 1, capabilities: ['triage', 'kb'] }));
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
            const next = String(parsed.root || '');
            if (!looksLikeWorkspace(next)) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: 'Directory is not an Evolve/Git workspace: ' + next }));
              return;
            }
            currentRoot = next;
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ current: currentRoot }));
          });
          return;
        }
        if (url.pathname === '/api/v1/overview') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ root: currentRoot, counts: { pendingChanges: 7, constraints: 3 } }));
          return;
        }
        if (url.pathname === '/api/v1/triage') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ root: currentRoot, pendingChanges: [{ id: 'leak-1' }] }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{}');
      });
      srv.listen(0, '127.0.0.1', () => {
        process.stdout.write(JSON.stringify({ url: 'http://127.0.0.1:' + srv.address().port, root: currentRoot, apiVersion: 1 }) + '\\n');
      });
    `,
    'utf8',
  )

  const workspaces = [
    { id: 'ws-proj-a', kind: 'worktree' as const, name: 'proj-a', project: 'proj-a', path: projRoot, branch: 'main', hostId: 'local' },
    { id: 'folder:plain-1', kind: 'folder' as const, name: 'plain-folder', project: null, path: plainDir, branch: '', hostId: 'local' },
    { id: 'folder:bot-share', kind: 'folder' as const, name: '个人分享会', project: null, path: botDir, branch: '', hostId: 'local' },
  ]
  let activeCtx = { workspaceId: 'ws-proj-a', branch: 'main', displayName: 'proj-a', terminals: [] as Array<{ id: string }> }
  const statusBarUpdates: Array<{ text?: string; tone?: string }> = []
  const host = mockHost({
    settings: { evolveBin: `"${process.execPath}" "${mockCliPath}"`, autoFollowWorkspace: true },
    results: {
      'workspace.readContext': () => activeCtx,
      'workspace.list': { workspaces, truncated: false },
      'statusBar.update': (p: { text?: string; tone?: string }) => {
        statusBarUpdates.push(p)
        return { ok: true }
      },
    },
  })

  try {
    main.resetWorkerCachesForTest()
    main.resetTrackedTasksForTest()
    const worker = await mountWorker(main, { host })
    try {
      // 1. Connect valid project A
      const stA = await worker.request('panel.status')
      assert.equal(stA.state, 'connected')
      assert.equal(stA.workspace.path, projRoot)
      const ovA = await worker.request('panel.request', { method: 'GET', path: '/api/v1/overview' })
      assert.equal((ovA.data as { root: string }).root, projRoot)
      assert.equal(readFileSync(spawnLog, 'utf8').trim().split('\n').length, 1)

      // 2. Switch to non-Evolve plain folder -> workspaces/select returns 400 -> must NOT stay connected to projA
      activeCtx = { workspaceId: 'folder:plain-1', branch: '', displayName: 'plain-folder', terminals: [] }
      await worker.emit('workspace.changed', { context: activeCtx })
      const bootPlain = await worker.request('panel.bootstrap', { tab: 'triage' })
      assert.equal(bootPlain.status.state, 'disconnected')
      assert.equal(bootPlain.status.errorCode, 'workspace_uninitialized')
      assert.deepEqual(bootPlain.snapshot, {})
      await assert.rejects(
        worker.request('panel.request', { method: 'GET', path: '/api/v1/overview' }),
        /not an Evolve\/Git workspace/i,
      )

      // 3. Switch to Orca Bot dir without markers -> disconnected immediately without spawning or leaking projA
      activeCtx = { workspaceId: 'folder:bot-share', branch: '', displayName: '个人分享会', terminals: [] }
      await worker.emit('workspace.changed', { context: activeCtx })
      const stBot = await worker.request('panel.status')
      assert.equal(stBot.state, 'disconnected')
      assert.equal(stBot.errorCode, 'workspace_uninitialized')
      assert.equal(stBot.workspace.name, '个人分享会')
      await assert.rejects(
        worker.request('panel.request', { method: 'GET', path: '/api/v1/overview' }),
        /Orca Bot directory has not initialized Evolve or Git/i,
      )
      assert.equal(readFileSync(spawnLog, 'utf8').trim().split('\n').length, 1)

      // 4. Switch to unmatched Bot without path (folder:...) -> disconnected cleanly
      activeCtx = { workspaceId: 'folder:unmatched-bot', branch: '', displayName: 'qmx压力测试指挥官', terminals: [] }
      await worker.emit('workspace.changed', { context: activeCtx })
      const stUnmatched = await worker.request('panel.status')
      assert.equal(stUnmatched.state, 'disconnected')
      assert.equal(stUnmatched.workspace.path, null)

      // 5. Switch back to project A -> pooled backend reuses cleanly (not blocked by hostFailureCache!)
      activeCtx = { workspaceId: 'ws-proj-a', branch: 'main', displayName: 'proj-a', terminals: [] }
      await worker.emit('workspace.changed', { context: activeCtx })
      const stBack = await worker.request('panel.status')
      assert.equal(stBack.state, 'connected')
      const ovBack = await worker.request('panel.request', { method: 'GET', path: '/api/v1/overview' })
      assert.equal((ovBack.data as { root: string }).root, projRoot)
      assert.equal(readFileSync(spawnLog, 'utf8').trim().split('\n').length, 1)

      // 6. Initialize .evolve inside Bot dir -> panel.reconnect connects cleanly to botDir
      activeCtx = { workspaceId: 'folder:bot-share', branch: '', displayName: '个人分享会', terminals: [] }
      await worker.emit('workspace.changed', { context: activeCtx })
      mkdirSync(resolve(botDir, '.evolve'), { recursive: true })
      const stRec = await worker.request('panel.reconnect')
      assert.equal(stRec.state, 'connected')
      assert.equal(stRec.workspace.path, botDir)
      const ovBot = await worker.request('panel.request', { method: 'GET', path: '/api/v1/overview' })
      assert.equal((ovBot.data as { root: string }).root, botDir)
      assert.ok(statusBarUpdates.some((u) => u.tone === 'neutral'))
    } finally {
      await worker.deactivate()
    }
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

test('renderDisconnected displays enabling steps for Orca Bot / uninitialized workspaces and evicts poisoned snapshots', async () => {
  const vm = await import('node:vm')
  const makeStubEl = () => {
    const el: Record<string, any> = {
      textContent: '',
      innerHTML: '',
      value: '',
      className: '',
      disabled: false,
      hidden: false,
      style: {} as Record<string, string>,
      dataset: {} as Record<string, string>,
      attributes: {} as Record<string, string>,
      classList: { add() {}, remove() {}, toggle() {}, contains() { return false } },
      setAttribute(k: string, v: string) { el.attributes[k] = v },
      removeAttribute(k: string) { delete el.attributes[k] },
      getAttribute(k: string) { return el.attributes[k] ?? null },
      addEventListener() {},
      removeEventListener() {},
      querySelector() { return null },
      querySelectorAll() { return [] },
      getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 20, bottom: 20 } },
      closest() { return null },
      matches() { return false },
    }
    return el
  }
  const elements = new Map<string, ReturnType<typeof makeStubEl>>()
  const getEl = (id: string) => {
    let el = elements.get(id)
    if (!el) {
      el = makeStubEl()
      if (id === 'ws-progress' || id === 'floating-tooltip') el.hidden = true
      elements.set(id, el)
    }
    return el
  }
  const botPath = 'C:\\Users\\demo\\.orca\\bots\\bot'
  const poisonedStorage: Record<string, unknown> = {
    panelSnapshotsV1: {
      [botPath]: {
        workspaceId: 'folder:bot-share',
        hostId: 'local',
        backendRoot: 'E:\\other\\project',
        overview: { root: 'E:\\other\\project', counts: { constraints: 308 } },
        data: { triage: { pendingChanges: [{ id: 'leaked-change' }] } },
        savedAt: Date.now(),
      },
    },
  }
  let storedSnapshotWrites = 0
  const ctx: Record<string, any> = {
    console,
    Date,
    Math,
    JSON,
    Promise,
    Set,
    Map,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    TextEncoder,
    URLSearchParams,
    encodeURIComponent,
    decodeURIComponent,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    requestAnimationFrame: (cb: () => void) => cb(),
    navigator: { language: 'zh-CN', clipboard: { writeText: async () => {} } },
    document: {
      documentElement: { lang: 'zh-CN' },
      title: '',
      activeElement: null,
      getElementById: getEl,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: () => makeStubEl(),
      addEventListener() {},
      removeEventListener() {},
    },
    window: {
      orca: {
        locale: 'zh-CN',
        on() {},
        settings: { get: async () => null, onDidChange() {} },
        storage: {
          get: async (k: string) => poisonedStorage[k] ?? null,
          set: async (k: string, v: unknown) => {
            poisonedStorage[k] = v
            if (k === 'panelSnapshotsV1') storedSnapshotWrites += 1
          },
        },
        plugin: {
          on() {},
          request: async (method: string) => {
            if (method === 'panel.bootstrap') {
              return {
                status: {
                  state: 'disconnected',
                  errorCode: 'workspace_uninitialized',
                  error: 'Orca Bot directory has not initialized Evolve or Git',
                  workspace: { workspaceId: 'folder:bot-share', kind: 'folder', name: '个人分享会', path: botPath, hostId: 'local' },
                },
                snapshot: {},
                fresh: {},
              }
            }
            if (method === 'panel.tasks') return { tasks: [], externalLocks: [], modelContext: null }
            return {}
          },
        },
      },
      addEventListener() {},
      innerWidth: 800,
      innerHeight: 600,
      location: { search: '' },
    },
  }
  const files = [
    'src/panel/core/i18n.js',
    'src/panel/core/state.js',
    'src/panel/core/controls.js',
    'src/panel/core/capabilities.js',
    'src/panel/core/api.js',
    'src/panel/core/navigation.js',
    'src/panel/core/markdown.js',
    'src/panel/core/charts.js',
    'src/panel/core/command-bar.js',
    'src/panel/core/activity.js',
    'src/panel/core/agent-launch.js',
    'src/panel/tabs/triage.js',
    'src/panel/tabs/kb.js',
    'src/panel/tabs/telemetry.js',
    'src/panel/core/terminal-reading.js',
    'src/panel/tabs/terminals.js',
    'src/panel/tabs/sessions.js',
    'src/panel/tabs/codegraph.js',
    'src/panel/tabs/doctor.js',
    'src/panel/main.js',
  ]
  const src = files.map((f) => readFileSync(resolve(repoRoot, f), 'utf8')).join('\n;\n')
  vm.createContext(ctx)
  vm.runInContext(src, ctx)
  await new Promise((r) => setTimeout(r, 40))

  const out = vm.runInContext(
    `(() => {
      const botHtml = document.getElementById('body').innerHTML;
      const hydratedPoison = hydrateWorkspaceSnapshot(${JSON.stringify(botPath)}, 'folder:bot-share');
      state.status = {
        state: 'disconnected',
        workspace: { workspaceId: 'folder:unmatched-bot', kind: 'folder', name: 'qmx压力测试指挥官', path: null, hostId: 'local' },
        error: null,
      };
      renderDisconnected();
      const unmatchedHtml = document.getElementById('body').innerHTML;
      return { botHtml, unmatchedHtml, hydratedPoison, persistedKeys: Object.keys(persistedSnapshots || {}) };
    })()`,
    ctx,
  ) as { botHtml: string; unmatchedHtml: string; hydratedPoison: boolean; persistedKeys: string[] }

  assert.match(out.botHtml, /Orca Bot 未启用 Evolve Studio/)
  assert.match(out.botHtml, /evolve kb init/)
  assert.match(out.botHtml, /git init/)
  assert.match(out.botHtml, /evolve skill install --scope project --yes/)
  assert.match(out.botHtml, /重新检测/)
  assert.match(out.botHtml, /btn-copy-check-cmd/)
  assert.equal(out.hydratedPoison, false, 'poisoned snapshot from another project root must be evicted')
  assert.equal(out.persistedKeys.includes(botPath), false, 'poisoned snapshot key should be removed')
  assert.ok(storedSnapshotWrites >= 1)
  assert.match(out.unmatchedHtml, /未连接到本地工作区/)
  assert.match(out.unmatchedHtml, /evolve kb init/)
  assert.match(out.unmatchedHtml, /autoFollowWorkspace/)
})

test('panel SSE mutation handling preserves external events, bypasses cache for workflow details, and flushes pending refresh on focusout', async () => {
  const vm = await import('node:vm')
  const wsPath = 'C:\\Users\\demo\\project-live'
  const listeners = new Map<string, Array<(payload: unknown) => void>>()
  const docListeners = new Map<string, Array<(ev: unknown) => void>>()
  const requests: Array<{ method: string; path: string; bypassCache: boolean }> = []
  const elements = new Map<string, Record<string, unknown>>()
  const makeEl = (id: string) => {
    const el: Record<string, unknown> = {
      id,
      innerHTML: '',
      textContent: '',
      className: '',
      hidden: false,
      disabled: false,
      dataset: {},
      style: {},
      classList: { add() {}, remove() {}, toggle() {}, contains() { return false } },
      addEventListener() {},
      removeEventListener() {},
      setAttribute() {},
      removeAttribute() {},
      querySelector() { return null },
      querySelectorAll() { return [] },
      closest() { return null },
      focus() {},
      select() {},
    }
    elements.set(id, el)
    return el
  }
  const docObj: Record<string, unknown> = {
    activeElement: null,
    documentElement: { lang: 'zh-CN', setAttribute() {}, dataset: {} },
    body: makeEl('doc-body'),
    getElementById(id: string) {
      return elements.get(id) ?? makeEl(id)
    },
    querySelector() { return null },
    querySelectorAll() { return [] },
    createElement(tag: string) { return makeEl(`el-${tag}`) },
    addEventListener(type: string, fn: (ev: unknown) => void) {
      const list = docListeners.get(type) ?? []
      list.push(fn)
      docListeners.set(type, list)
    },
    removeEventListener() {},
  }
  const connectedStatus = {
    state: 'connected',
    version: '0.14.1',
    apiVersion: 1,
    capabilities: [],
    transport: 'local',
    workspace: { workspaceId: 'ws-live', kind: 'worktree', name: 'project-live', path: wsPath, hostId: 'local' },
    error: null,
  }
  const ctx: Record<string, unknown> = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    URL,
    URLSearchParams,
    Date,
    Math,
    JSON,
    Map,
    Set,
    WeakMap,
    WeakSet,
    Promise,
    Error,
    RegExp,
    Array,
    Object,
    String,
    Number,
    Boolean,
    document: docObj,
    navigator: { clipboard: { writeText: async () => {} } },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0),
    window: {
      orca: {
        settings: { get: async () => null, onDidChange: () => () => {} },
        storage: { get: async () => null, set: async () => {} },
        plugin: {
          on(ev: string, fn: (payload: unknown) => void) {
            const list = listeners.get(ev) ?? []
            list.push(fn)
            listeners.set(ev, list)
            return () => {}
          },
          async request(method: string, payload?: Record<string, unknown>) {
            if (method === 'panel.bootstrap') {
              return { status: connectedStatus, snapshot: {}, fresh: {} }
            }
            if (method === 'panel.status') return connectedStatus
            if (method === 'panel.tasks') return { tasks: [], externalLocks: [], modelContext: null }
            if (method === 'panel.getWorkflowExecutionProgress') {
              return { available: false, sessionId: 's-1', waves: [], worktrees: [], totalTasks: 0, completedTasks: 0, scannedAt: Date.now() }
            }
            if (method === 'panel.request') {
              const reqMethod = String(payload?.method ?? 'GET')
              const reqPath = String(payload?.path ?? '')
              requests.push({ method: reqMethod, path: reqPath, bypassCache: Boolean(payload?.bypassCache) })
              if (reqPath === '/api/v1/overview') return { status: 200, data: { root: wsPath, counts: {} } }
              if (reqPath === '/api/v1/sessions') return { status: 200, data: { workflow: { sessions: [{ id: 's-1', status: 'running' }] }, host: { sessions: [] } } }
              if (reqPath === '/api/v1/sessions/workflow') return { status: 200, data: { id: 's-1', status: 'running', steps: [] } }
              if (reqPath === '/api/v1/triage') return { status: 200, data: {} }
              if (reqPath === '/api/v1/wiki/changes') return { status: 200, data: [] }
              return { status: 200, data: { ok: true } }
            }
            return {}
          },
        },
      },
      addEventListener() {},
      innerWidth: 800,
      innerHeight: 600,
      location: { search: '' },
    },
  }
  const files = [
    'src/panel/core/i18n.js',
    'src/panel/core/state.js',
    'src/panel/core/controls.js',
    'src/panel/core/capabilities.js',
    'src/panel/core/api.js',
    'src/panel/core/navigation.js',
    'src/panel/core/markdown.js',
    'src/panel/core/charts.js',
    'src/panel/core/command-bar.js',
    'src/panel/core/activity.js',
    'src/panel/core/agent-launch.js',
    'src/panel/tabs/triage.js',
    'src/panel/tabs/kb.js',
    'src/panel/tabs/telemetry.js',
    'src/panel/core/terminal-reading.js',
    'src/panel/tabs/terminals.js',
    'src/panel/tabs/sessions.js',
    'src/panel/tabs/codegraph.js',
    'src/panel/tabs/doctor.js',
    'src/panel/main.js',
  ]
  const src = files.map((f) => readFileSync(resolve(repoRoot, f), 'utf8')).join('\n;\n')
  vm.createContext(ctx)
  vm.runInContext(src, ctx)
  await new Promise((r) => setTimeout(r, 60))

  // Switch to sessions tab with an open workflow detail and simulate a recent local POST on another path
  vm.runInContext(
    `(() => {
      cancelIdlePrefetch();
      state.tab = 'sessions';
      state.data.sessions = { workflow: { sessions: [{ id: 's-1', status: 'running' }] }, host: { sessions: [] } };
      state.wfDetail = { loading: false, error: null, id: 's-1', data: { id: 's-1', status: 'running', steps: [] } };
      state.lastLocalMutationAt = Date.now();
      state.lastLocalMutationPath = '/api/v1/reminders/ack';
      state.lastRefreshFinishedAt = state.lastLocalMutationAt + 5;
    })()`,
    ctx,
  )
  requests.length = 0

  const emitPanelEvent = (payload: unknown) => {
    for (const fn of listeners.get('panel.event') ?? []) fn(payload)
  }

  // 1. Same-path local echo within 1200ms should be suppressed
  emitPanelEvent({ event: 'mutation', data: { path: '/api/v1/reminders/ack' } })
  await new Promise((r) => setTimeout(r, 420))
  assert.equal(requests.length, 0, 'duplicate echo for same local POST path should be suppressed')

  // 2. External fs-watch mutation within 1200ms must NOT be suppressed and must bypass cache on sessions & workflow detail
  vm.runInContext(
    `(() => {
      state.lastLocalMutationAt = Date.now();
      state.lastLocalMutationPath = '/api/v1/reminders/ack';
      state.lastRefreshFinishedAt = state.lastLocalMutationAt + 5;
    })()`,
    ctx,
  )
  emitPanelEvent({ event: 'mutation', data: { path: '/api/v1/sessions/external', source: 'fs-watch' } })
  await new Promise((r) => setTimeout(r, 450))
  const sessionsReq = requests.find((r) => r.path === '/api/v1/sessions')
  const detailReq = requests.find((r) => r.path === '/api/v1/sessions/workflow')
  assert.ok(sessionsReq && sessionsReq.bypassCache, 'external mutation should refresh /api/v1/sessions with bypassCache')
  assert.ok(detailReq && detailReq.bypassCache, 'external mutation should silently refresh open workflow detail with bypassCache')

  // 3. External mutation while an input is focused should queue sseRefreshPending and flush after focusout
  requests.length = 0
  docObj.activeElement = { tagName: 'INPUT' }
  emitPanelEvent({ event: 'mutation', data: { path: '/api/v1/sessions/external', source: 'fs-watch' } })
  await new Promise((r) => setTimeout(r, 60))
  assert.equal(vm.runInContext('state.sseRefreshPending', ctx), true)
  assert.equal(requests.length, 0, 'must not refresh while user is typing in an input')

  // Simulate focusout: activeElement changes to null right after the event dispatches
  for (const fn of docListeners.get('focusout') ?? []) fn({})
  docObj.activeElement = null
  await new Promise((r) => setTimeout(r, 80))
  assert.equal(vm.runInContext('state.sseRefreshPending', ctx), false, 'pending SSE refresh should flush after focusout')
  assert.ok(requests.some((r) => r.path === '/api/v1/sessions' && r.bypassCache), 'flushed refresh should fetch /api/v1/sessions with bypassCache')

  // 4. Capability gating for external-mutation-events
  assert.equal(vm.runInContext("isFeatureSupported('externalMutationEvents')", ctx), false)
  vm.runInContext("state.status.capabilities = ['events', 'external-mutation-events']", ctx)
  assert.equal(vm.runInContext("isFeatureSupported('externalMutationEvents')", ctx), true)
})
