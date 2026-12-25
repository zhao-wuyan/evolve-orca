import { execFileSync } from 'node:child_process'
import { agyHooks, listAgySessions } from './agy'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { ensureProjectPluginGitignore } from './project-ignore.mjs'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { runInNewContext } from 'node:vm'
import { Worker } from 'node:worker_threads'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'
import { inspectOmpBridgeInstall, installOmpBridge, listOmpBridgeSessions, queueOmpBridgeMessage, readOmpBridgeReceipt } from './omp/host'
import type { OmpBridgeSession } from './protocol'

const root = fileURLToPath(new URL('..', import.meta.url))
const pngData = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGMwbPr2HwAFOgKpyNxwqgAAAABJRU5ErkJggg=='
test('project integration ignore rules preserve existing content and add only generated files', () => isolated(async (_dir, project) => {
  const file = join(project, '.gitignore')
  const original = '# existing rules\nnode_modules/'
  writeFileSync(file, original)
  ensureProjectPluginGitignore(project, 'omp')
  const once = readFileSync(file, 'utf8')
  assert.ok(once.startsWith(original + '\n'))
  ensureProjectPluginGitignore(project, 'omp')
  ensureProjectPluginGitignore(project, 'pi')
  ensureProjectPluginGitignore(project, 'agy')
  const lines = readFileSync(file, 'utf8').split(/\r?\n/)
  assert.equal(lines.filter(line => line === '.omp/extensions/evolve-studio-bridge.js').length, 1)
  assert.equal(lines.filter(line => line === '.pi/extensions/evolve-studio-bridge.js').length, 1)
  assert.equal(lines.filter(line => line === '.agents/evolve-studio-agy.cjs').length, 1)
  assert.ok(!lines.includes('.agents/hooks.json'))
}))

async function isolated(run: (dir: string, project: string) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'evolve-workspace-'))
  const project = join(dir, 'test project')
  const keys = ['HOME', 'USERPROFILE', 'ORCA_TERMINAL_HANDLE', 'ORCA_CLI_COMMAND']
  const previous = keys.map(key => process.env[key])
  try {
    mkdirSync(project)
    process.env.HOME = process.env.USERPROFILE = dir
    process.env.ORCA_TERMINAL_HANDLE = 'term_fixture'
    assert.equal(homedir(), dir)
    await run(dir, project)
  } finally {
    keys.forEach((key, i) => {
      if (previous[i] === undefined) delete process.env[key]
      else process.env[key] = previous[i]
    })
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
}

test('terminal agent reads use the listed workspace identity and ignore older provider status', () => isolated(async (dir, project) => {
  const cli = join(dir, 'orca-fixture.mjs')
  writeFileSync(cli, `
    const [cmd, op, id] = process.argv.slice(2)
    let result
    if (cmd === 'terminal' && op === 'list') {
      const { appendFileSync } = await import('node:fs')
      appendFileSync(new URL('./terminal-calls', import.meta.url), '1')
      result = { terminals: [{ handle: 'term_fixture', tabId: 't', leafId: 'p' }] }
    }
    else if (cmd === 'agent' && op === 'list') result = { agents: [{ paneKey: 't:p', state: 'working', updatedAt: 1, kind: 'terminal', orcaSessionId: 'orca-123', lastAssistantMessage: 'Last' }] }
    else if (cmd === 'agent' && op === 'read' && process.env.ORCA_FIXTURE_EMPTY) {
      console.error(JSON.stringify({ ok:false, error:{ code:'agent_no_transcript', message:'private detail' } }))
      process.exitCode = 1
    } else if (cmd === 'agent' && op === 'read' && id === 'orca_session_id:orca-123') result = {
      orcaSessionId: 'orca-123', entries: [
        ...Array.from({ length: 7 }, (_, i) => ({ kind: 'message', role: 'assistant', text: 'Response ' + i })),
        {kind:'message',role:'user',text:'private prompt'}, {kind:'tool',text:'output'}, {kind:'message',role:'assistant',text:'  '}
      ].map(entry => entry.text === 'Response 6' ? {
        ...entry, text: 'Response 6\\n\\n' + ['\`\`\`mermaid', 'graph TD', ...Array(600).fill('A-->B'), '\`\`\`'].join('\\n'),
        images: [{ src: 'data:image/png;base64,${pngData}', mime: 'image/png' }, 'misleading.png', { src:'https://example.test/image.png', mime:'image/png' }]
      } : entry)
    }
    if (result) console.log(JSON.stringify({ok:true, result}))
  `)
  process.env.ORCA_CLI_COMMAND = `"${process.execPath}" "${cli}"`
  const scope = { workspaceId: 'fixture', path: project }
  // Even if the warmup fires during a slow CLI launch, never start the user's Evolve backend.
  const host = mockHost({ settings: { evolveBin: process.env.ORCA_CLI_COMMAND }, results: {
    'workspace.readContext': { workspaceId: scope.workspaceId, branch: 'main', displayName: 'test', terminals: [] },
    'workspace.list': { workspaces: [{ id: scope.workspaceId, kind: 'worktree', name: 'test', path: project, branch: 'main', hostId: 'local' }], truncated: false },
  } })
  const worker = await mountWorker(main, { host })
  try {
    const events = { workspaceId: scope.workspaceId, paneKey: 't:p', receivedAt: Date.now(), sessionId: 'provider-123' }
    await worker.emit('agent.status.changed', { ...events, state: 'waiting' })
    await worker.emit('agent.status.changed', { ...events, receivedAt: events.receivedAt - 1, state: 'done' })
    const [list, otherList] = await Promise.all([
      worker.request('panel.listWorkspaceTerminals', { scope, force: true }),
      worker.request('panel.listWorkspaceTerminals', { scope, force: true }),
    ])
    assert.ok(!('transfer' in list))
    assert.deepEqual(otherList, list)
    assert.equal(readFileSync(join(dir, 'terminal-calls'), 'utf8'), '1')
    assert.equal(list.terminals[0]?.state, 'waiting', list.reason)
    assert.equal(list.terminals[0]?.orcaSessionId, 'orca-123')
    assert.equal(list.terminals[0]?.lastAssistantMessage, 'Last')
    const history = await worker.request('panel.readAgentConversation', { scope, sessionId: 'orca-123' })
    assert.deepEqual(history.entries.map(item => item.text.split('\n')[0]), [2,3,4,5,6].map(i => `Response ${i}`))
    assert.match(history.entries.at(-1)?.text || '', /```mermaid[\s\S]*```$/)
    assert.deepEqual(history.entries.at(-1)?.images, [{ src: `data:image/png;base64,${pngData}`, mime: 'image/png' }])
    process.env.ORCA_FIXTURE_EMPTY = '1'
    try {
      const missing = await worker.request('panel.readAgentConversation', { scope, sessionId: 'orca-123' })
      assert.deepEqual(missing, { available: false, sessionId: 'orca-123', entries: [], reason: 'agent_no_transcript' })
    } finally { delete process.env.ORCA_FIXTURE_EMPTY }
    const other = { ...scope, workspaceId: 'other' }
    const mismatch = await worker.request('panel.listWorkspaceTerminals', { scope: other })
    assert.ok(!('transfer' in mismatch))
    assert.equal(mismatch.reason, 'workspace_changed')
    assert.deepEqual(mismatch.terminals, [])
    const bridge = await worker.request('panel.listOmpSessions', { scope: other })
    assert.ok(!('transfer' in bridge))
    assert.equal(bridge.reason, 'workspace')
    assert.equal(bridge.install, undefined)
    assert.equal((await worker.request('panel.readAgentConversation', { scope: other, sessionId: 'orca-123' })).available, false)
    assert.equal((await worker.request('panel.readAgentConversation', { scope, sessionId: 'provider-123' })).available, false)
    assert.equal((await worker.request('panel.installOmpBridge', { scope: other })).installed, false)
    assert.equal((await worker.request('panel.configureAgyHooks', { scope: other, enable: true })).error, 'workspace')
    assert.equal(existsSync(join(project, '.agents')), false)
    assert.equal((await worker.request('panel.configureAgyHooks', { scope, enable: true })).installed, true)
    const agy = await worker.request('panel.listAgySessions', { scope })
    const outside = await worker.request('panel.listAgySessions', { scope: other })
    assert.ok(!('transfer' in agy) && !('transfer' in outside))
    assert.equal(agy.install?.installed, true)
    assert.equal(outside.install, undefined)
    assert.equal((await worker.request('panel.configureAgyHooks', { scope, enable: false })).installed, false)
    assert.equal(existsSync(join(project, '.omp')), false)
    assert.equal((await worker.request('panel.installOmpBridge', { scope })).installed, true)
    const extension = join(project, '.omp', 'extensions', 'evolve-studio-bridge.js')
    const sibling = join(project, '.omp', 'extensions', 'user.js')
    writeFileSync(sibling, 'user extension')
    assert.ok((await worker.request('panel.uninstallOmpBridge', { scope: other })).error)
    assert.equal(existsSync(extension), true)
    assert.deepEqual(await worker.request('panel.uninstallOmpBridge', { scope }), { installed: false })
    assert.equal(existsSync(extension), false)
    assert.equal(readFileSync(sibling, 'utf8'), 'user extension')
    writeFileSync(extension, 'custom extension')
    assert.ok((await worker.request('panel.uninstallOmpBridge', { scope })).error)
    assert.equal(readFileSync(extension, 'utf8'), 'custom extension')
    const pi = { scope, provider: 'pi' as const }
    assert.equal((await worker.request('panel.installOmpBridge', { ...pi, scope: other })).installed, false)
    assert.equal(existsSync(join(project, '.pi')), false)
    assert.equal((await worker.request('panel.installOmpBridge', pi)).installed, true)
    const both = await worker.request('panel.listOmpSessions', { scope })
    assert.ok(!('transfer' in both))
    assert.equal(both.piInstall?.installed, true)
    assert.ok(both.install?.error)
    assert.equal((await worker.request('panel.uninstallOmpBridge', pi)).installed, false)
    assert.equal(readFileSync(extension, 'utf8'), 'custom extension')
    await worker.emit('agent.status.changed', { ...events, state: 'done', receivedAt: events.receivedAt + 1 })
    const payload = worker.posts.filter(p => p.event === 'workspace.agent').at(-1)?.payload
    assert.ok(payload && typeof payload === 'object' && 'state' in payload)
    assert.equal(payload.state, 'done')
  } finally { await worker.deactivate() }
}))

test('a late focus read cannot replace a confirmed workspace or mislabel local tools as remote', () => isolated(async (_dir, project) => {
  const local = { workspaceId: 'local-project', path: project }
  const remote = { workspaceId: 'remote-project', path: '\\\\wsl.localhost\\Ubuntu\\repo' }
  const context = (workspaceId: string) => ({ workspaceId, branch: 'main', displayName: 'test', terminals: [] })
  const slow = Promise.withResolvers<ReturnType<typeof context>>()
  let delayFocus = false
  const host = mockHost({ settings: { autoFollowWorkspace: true }, results: {
    'workspace.readContext': null,
    'workspace.list': { workspaces: [local, remote].map(ws => ({ id: ws.workspaceId, kind: 'worktree' as const, name: 'test', path: ws.path, branch: 'main', hostId: 'local' })), truncated: false },
  } })
  const worker = await mountWorker({
    default(orca) {
      // Hold the async host call itself. Mock results are JSON values, not a scheduling primitive.
      const call = new Proxy(orca.host.call, {
        apply(target, _receiver, args) {
          if (delayFocus && args[0] === 'workspace.readContext') {
            delayFocus = false
            return slow.promise
          }
          return Reflect.apply(target, orca.host, args)
        },
      })
      main.default({ ...orca, host: { ...orca.host, call } })
    },
    deactivate: main.deactivate,
  }, { host })
  try {
    const missing = await worker.request('panel.listWorkspaceTerminals', { scope: local })
    assert.ok(!('transfer' in missing))
    assert.equal(missing.reason, 'workspace_unavailable')
    delayFocus = true
    const pending = worker.request('panel.listOmpSessions', { scope: remote })
    await delay(0)
    assert.equal(delayFocus, false, 'the pending terminal read must have reached the host')
    host.respond('workspace.readContext', context(local.workspaceId))
    await worker.emit('workspace.changed', { context: context(local.workspaceId) })
    slow.resolve(context(remote.workspaceId))
    const stale = await pending
    assert.ok(!('transfer' in stale))
    assert.equal(stale.reason, 'workspace')
    const current = await worker.request('panel.listOmpSessions', { scope: local })
    assert.ok(!('transfer' in current) && current.supported && current.install)
  } finally {
    slow.resolve(context(remote.workspaceId))
    await worker.deactivate()
  }
}))

test('AGY observes only this CLI project and preserves other hook groups', () => isolated(async (dir, project) => {
  const agents = join(project, '.agents')
  const file = join(agents, 'hooks.json')
  const script = join(agents, 'evolve-studio-agy.cjs')
  const original = { custom: { Stop: [{ command: 'custom' }] } }
  mkdirSync(agents)
  writeFileSync(file, JSON.stringify(original))
  assert.deepEqual(agyHooks(project, true), { installed: true })
  assert.match(readFileSync(join(project, '.gitignore'), 'utf8'), /^\.agents\/evolve-studio-agy\.cjs$/m)
  const installed = readFileSync(file, 'utf8')
  assert.deepEqual(JSON.parse(installed).custom, original.custom)
  const group = JSON.parse(installed)['evolve-studio-agy']
  assert.deepEqual(group.PreToolUse, [{ matcher: '*', hooks: group.SessionStart }])
  const oldHandler = { type: 'command', command: `node "${script}"`, timeout: 5 }
  const oldGroup = { enabled: true, SessionStart: [oldHandler], Stop: [oldHandler], PreInvocation: [oldHandler], PreToolUse: [oldHandler] }
  writeFileSync(file, JSON.stringify({ ...original, 'evolve-studio-agy': oldGroup }))
  assert.deepEqual(agyHooks(project), { installed: true, needsUpdate: true })
  assert.equal(agyHooks(project, true).installed, true)
  assert.equal(readFileSync(file, 'utf8'), installed)
  const id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
  const child = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'
  const log = join(dir, '.gemini', 'antigravity-cli', 'brain', id, '.system_generated', 'logs')
  mkdirSync(log, { recursive: true })
  const transcriptPath = join(log, 'transcript.jsonl')
  writeFileSync(transcriptPath, [
    { type: 'USER_INPUT', source: 'USER_EXPLICIT', content: '<USER_REQUEST>hello</USER_REQUEST>excluded' },
    { type: 'GENERIC', source: 'MODEL', content: 'excluded' },
    { type: 'PLANNER_RESPONSE', source: 'MODEL', thinking: 'excluded', content: 'reply'.repeat(100) },
  ].map((step, step_index) => JSON.stringify({ ...step, step_index, status: 'DONE' })).join('\n') + '\n{')
  function emit(data: object) {
    const input = JSON.stringify({ conversationId: id, rootConversationId: id, workspacePaths: [project], transcriptPath,
      hookEventName: 'PreToolUse', toolCall: { name: 'ask_permission', args: { text: 'excluded' } }, ...data })
    return JSON.parse(execFileSync(process.execPath, [script], { input, encoding: 'utf8', cwd: dir }))
  }
  const full = join(log, 'transcript_full.jsonl')
  emit({ workspacePaths: [dir] })
  emit({ conversationId: child })
  emit({ conversationId: child, transcriptPath: full })
  emit({ transcriptPath: join(log, 'other.jsonl') })
  assert.deepEqual(listAgySessions(project), [])
  emit({ hookEventName: 'SessionStart', transcriptPath: full })
  const started = listAgySessions(project)[0]
  assert.equal(started.state, 'running')
  assert.equal(started.terminalHandle, 'term_fixture')
  assert.deepEqual(started.messages, [])
  writeFileSync(full, readFileSync(transcriptPath))
  emit({ hookEventName: 'PreInvocation', transcriptPath: full })
  assert.equal(listAgySessions(project)[0].messages[0].text, 'hello')
  assert.deepEqual(emit({}), { decision: 'allow' })
  const row = listAgySessions(project)[0]
  assert.equal(row.state, 'waiting')
  assert.equal(row.messages[0].text, 'hello')
  assert.equal(row.messages[1].truncated, true)
  assert.doesNotMatch(JSON.stringify(row), /excluded/)
  assert.equal(listAgySessions(project, row.sessionId)[0].messages[1].text, 'reply'.repeat(100))
  assert.deepEqual(listAgySessions(dir), [])
  assert.deepEqual(emit({ hookEventName: 'Stop', fullyIdle: false }), { decision: 'stop' })
  assert.equal(listAgySessions(project)[0].state, 'running')
  emit({ hookEventName: 'Stop', fullyIdle: true })
  assert.equal(listAgySessions(project)[0].state, 'idle')
  writeFileSync(transcriptPath, '{')
  emit({ hookEventName: 'PreInvocation' })
  assert.deepEqual(listAgySessions(project)[0].messages, row.messages)
  const childLog = full.replace(id, child)
  mkdirSync(log.replace(id, child), { recursive: true })
  emit({ hookEventName: 'SessionStart', conversationId: child, transcriptPath: '' })
  writeFileSync(childLog, JSON.stringify({ type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE', content: 'child only', step_index: 0 }))
  emit({ hookEventName: 'Stop', conversationId: child, transcriptPath: childLog, rootConversationId: undefined })
  const next = JSON.stringify({ type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE', content: 'main summary', step_index: 5 })
  writeFileSync(transcriptPath, 'x'.repeat(270000) + '\n' + next + '\n{')
  emit({ hookEventName: 'Stop' })
  const sessions = listAgySessions(project, row.sessionId)
  assert.deepEqual(sessions.find(s => s.kind === 'main')?.messages.map(msg => msg.text), ['hello', 'reply'.repeat(100), 'main summary'])
  assert.deepEqual(sessions.find(s => s.kind === 'sub')?.messages.map(msg => msg.text), ['child only'])
  assert.equal(sessions.find(s => s.kind === 'sub')?.parentSessionId, row.sessionId)
  const result = runInNewContext(`(() => {
    ${terminalPanelSource()}
    const state = { workspaceTerminals: [{ terminalHandle: 'term_fixture', agent: 'agy' }] };
    terminalMonitor.agy = { sessions };
    const rows = terminalRows(terminalMonitor);
    const sub = [...rows.values()].find(row => row.agy?.kind === 'sub');
    return [rows.size, sub.depth, sub.parent.term.terminalHandle, terminalComposer(sub), terminalReadingSessionId(sub)];
  })()`, { sessions })
  assert.deepEqual(Array.from(result), [2, 1, 'term_fixture', '', `agy:${child}`])
  writeFileSync(transcriptPath, Array.from({ length: 10 }, (_, i) => JSON.stringify({ type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE', content: String(i), step_index: i + 6 })).join('\n'))
  emit({ hookEventName: 'Stop' })
  assert.deepEqual(listAgySessions(project).find(s => s.kind === 'main')?.messages.map(msg => msg.text), ['2','3','4','5','6','7','8','9'])
  assert.deepEqual(agyHooks(project, false), { installed: false })
  assert.equal(existsSync(script), false)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), original)
  for (const invalid of ['{', '[]', '{"evolve-studio-agy":{"enabled":true}}']) {
    writeFileSync(file, invalid)
    assert.ok(agyHooks(project, true).error)
    assert.ok(agyHooks(project, false).error)
    assert.equal(readFileSync(file, 'utf8'), invalid)
  }
  writeFileSync(file, '{}')
  writeFileSync(script, 'custom')
  assert.equal(agyHooks(project, true).error, 'conflict')
  assert.equal(agyHooks(project, false).error, 'conflict')
  assert.equal(readFileSync(script, 'utf8'), 'custom')
}))

test('rich file reads stay in the focused workspace and fence chunk revisions', () => isolated(async (dir, project) => {
  const scope = { workspaceId: 'fixture', path: project }
  let focused = scope.workspaceId
  const host = mockHost({ settings: { evolveBin: 'unused' }, results: {
    'workspace.readContext': () => ({ workspaceId: focused, branch: 'main', displayName: 'test', terminals: [] }),
    'workspace.list': { workspaces: [{ id: scope.workspaceId, kind: 'worktree', name: 'test', path: project, branch: 'main', hostId: 'local' }], truncated: false },
    'editor.open': { opened: true },
  } })
  mkdirSync(join(project, 'docs'))
  const png = Buffer.from(pngData, 'base64')
  const asset = join(project, 'docs', 'diagram one.png')
  writeFileSync(asset, png)
  writeFileSync(join(project, 'docs', 'page.md'), '# Page')
  writeFileSync(join(project, 'docs', 'binary.md'), Buffer.from([0xff, 0, 0x27]))
  writeFileSync(join(project, 'docs', 'fake.png'), '<svg/>')
  writeFileSync(join(project, 'docs', 'oversized.svg'), `<svg>${' '.repeat(256 * 1024)}</svg>`)
  writeFileSync(join(project, 'docs', 'diagram.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0L2 3"/></svg>')
  writeFileSync(join(dir, 'outside.png'), png)
  symlinkSync(dir, join(project, 'escaped'), process.platform === 'win32' ? 'junction' : 'dir')
  const worker = await mountWorker(main, { host })
  try {
    const read = (path: string, options: { basePath?: string; offset?: number; revision?: string; preview?: boolean } = {}) => {
      const { basePath, ...rest } = options
      return worker.request('panel.readRichAsset', { scope, source: { kind: 'file', path, basePath }, ...rest })
    }
    const preview = await worker.request('panel.openMarkdownPreview', {
      title: 'Scoped document', id: 'scoped', text: '![diagram](./diagram%20one.png)', sourcePath: 'docs/page.md',
      ...{ mediaScope: { workspaceId: 'forged', path: dir } },
    })
    assert.ok(preview.opened && preview.path)
    const metaLine = readFileSync(join(project, preview.path), 'utf8').split('\n')[0]
    assert.deepEqual(JSON.parse(metaLine.slice('<!-- EVOLVE_READER_META:'.length, -4)).mediaScope, scope)
    const small = await read('diagram%20one.png', { basePath: 'docs/page.md', preview: true })
    assert.ok(small.ok)
    assert.equal(small.data, pngData)
    assert.deepEqual(await read(pathToFileURL(asset).href), small)
    assert.deepEqual(await read('diagram%20one.png', { basePath: join(project, 'docs', 'page.md') }), small)
    for (const path of ['../outside.png', '%2e%2e/outside.png', 'escaped/outside.png', pathToFileURL(join(dir, 'outside.png')).href,
      '//share/outside.png', '%2f%2fshare/outside.png', 'file://host/outside.png', 'https://host/outside.png']) {
      assert.deepEqual(await read(path), { ok: false, reason: 'unavailable' }, path)
    }
    for (const path of ['docs/binary.md', 'docs/fake.png', 'docs/oversized.svg', 'docs/not-a-type.exe']) {
      assert.deepEqual(await read(path), { ok: false, reason: 'unsupported' }, path)
    }
    assert.ok((await read('docs/diagram.svg', { preview: true })).ok)
    const largeFile = join(project, 'large.png')
    const bytes = Buffer.alloc(384 * 1024 + 113)
    png.copy(bytes)
    writeFileSync(largeFile, bytes)
    assert.deepEqual(await read('large.png', { preview: true }), { ok: false, reason: 'large' })
    const head = await read('large.png', { preview: false })
    assert.ok(head.ok)
    const offset = Buffer.from(head.data, 'base64').length
    assert.equal(offset, 384 * 1024)
    assert.equal(head.total, bytes.length)
    assert.deepEqual(await read('large.png', { offset }), { ok: false, reason: 'changed' })
    const tail = await read('large.png', { offset, revision: head.revision })
    assert.ok(tail.ok)
    assert.equal(tail.revision, head.revision)
    assert.equal(Buffer.from(head.data + tail.data, 'base64').compare(bytes), 0)
    writeFileSync(largeFile, bytes.subarray(0, -1))
    assert.deepEqual(await read('large.png', { offset, revision: head.revision }), { ok: false, reason: 'changed' })
    writeFileSync(largeFile, Buffer.alloc(5 * 1024 * 1024 + 1))
    assert.deepEqual(await read('large.png', { preview: false }), { ok: false, reason: 'unsupported' })
    assert.deepEqual(await read('large.png', { preview: true }), { ok: false, reason: 'unsupported' })
    focused = 'another-workspace'
    assert.deepEqual(await read('docs/diagram%20one.png'), { ok: false, reason: 'unavailable' })
  } finally { await worker.deactivate() }
}))

test('OMP extension installs only in the chosen project, preserves existing files and rejects redirected paths', () => isolated(async (dir, project) => {
  const dest = join(project, '.omp', 'extensions', 'evolve-studio-bridge.js')
  mkdirSync(join(project, '.omp', 'extensions'), { recursive: true })
  writeFileSync(dest, 'custom extension')
  assert.equal(installOmpBridge(project).installed, false)
  assert.equal(readFileSync(dest, 'utf8'), 'custom extension')
  const other = join(dir, 'other')
  const outside = join(dir, 'outside')
  mkdirSync(other)
  mkdirSync(outside)
  symlinkSync(outside, join(other, '.omp'), process.platform === 'win32' ? 'junction' : 'dir')
  assert.equal(installOmpBridge(other).installed, false)
  assert.deepEqual(readdirSync(outside), [])
}))

test('installed OMP extension targets one of two same-name agents, handles refusal and fences old bindings', () => isolated(async (dir, project) => {
  assert.equal(inspectOmpBridgeInstall(project).installed, false)
  const installed = installOmpBridge(project)
  assert.equal(installed.installed, true, installed.error)
  assert.match(readFileSync(join(project, '.gitignore'), 'utf8'), /^\.omp\/extensions\/evolve-studio-bridge\.js$/m)
  writeFileSync(join(project, '.gitignore'), '# restored')
  assert.equal(installOmpBridge(project).alreadyInstalled, true)
  assert.equal(readFileSync(join(project, '.gitignore'), 'utf8'), '# restored\n.omp/extensions/evolve-studio-bridge.js\n')
  writeFileSync(join(project, 'package.json'), '{"type":"module"}')
  const entry = join(project, '.omp', 'extensions', 'evolve-studio-bridge.js')
  writeFileSync(entry, '// Evolve Studio local OMP bridge v1\n// previous project extension')
  assert.equal(inspectOmpBridgeInstall(project).needsUpdate, true)
  assert.equal(installOmpBridge(project).updated, true)
  assert.equal(inspectOmpBridgeInstall(project).needsUpdate, false)
  // Exercise the installed extension. Its path exists only after this test unpacks it.
  const extension = (await import(pathToFileURL(entry).href)).default
  const received: string[] = []
  function bind(sessionId: string, id: string, parentId?: string) {
    const events = new Map<string, Function>()
    const timers = new Set<Function>()
    const ctx = {
      cwd: project, agent: { kind: parentId ? 'sub' : 'main', id, name: parentId ? 'reviewer' : 'OMP', parentId },
      sessionManager: { getSessionId: () => sessionId, getBranch: () => [] },
      setInterval(fn: Function) { timers.add(fn); return fn }, clearTimer(fn: Function) { timers.delete(fn) },
    }
    extension({
      on: (name: string, fn: Function) => events.set(name, fn), registerCommand() {},
      sendUserMessage(text: string, options: { deliverAs: string }) {
        if (text === 'refuse') throw new Error('not accepting')
        received.push(`${sessionId}:${options.deliverAs}:${text}`)
      },
    })
    const emit = (name: string, data = {}) => events.get(name)!(data, ctx)
    emit('session_start')
    return { emit, async tick() { for (const timer of timers) await timer() }, timers }
  }
  const parent = bind('root', 'main')
  const left = bind('left', 'review-A', 'main')
  const right = bind('right', 'review-B', 'main')
  const nested = bind('nested', 'reader', 'review-B')
  const find = (id: string, selected?: OmpBridgeSession) => listOmpBridgeSessions(project, selected).find(row => row.sessionId === id && row.state !== 'parked')!
  const target = find('right')
  assert.equal(target.parentBridgeId, find('root').bridgeId)
  assert.equal(find('nested').parentBridgeId, target.bridgeId)
  assert.equal(target.terminalHandle, 'term_fixture')
  right.emit('agent_start')
  for (let i = 0; i < 12; i++) right.emit('message_end', { message: { role: 'assistant', content: [{type: 'thinking', thinking: 'private'}, {type: 'text', text: `${i}-` + '中'.repeat(1800)}] } })
  right.emit('message_end', { message: { role: 'toolResult', content: 'tool text' } })
  right.emit('tool_execution_start', { toolName: 'read' })
  await right.tick()
  const summary = find('right')
  assert.equal(summary.messages.length, 1)
  assert.equal(summary.messages[0].text.length, 240)
  assert.equal(summary.currentTool, 'read')
  const expanded = find('right', target)
  assert.equal(expanded.messages.length, 8)
  assert.match(expanded.messages[0].text, /^4-/)
  assert.equal(expanded.messages[7].text.length, 1200)
  const store = join(dir, '.evolve', 'orca-omp-bridge')
  const bridgeDir = join(store, readdirSync(store)[0])
  const snapshotPath = join(bridgeDir, 'sessions', createHash('sha256').update(JSON.stringify([target.bridgeId, target.sessionId])).digest('hex').slice(0, 40) + '.json')
  const getScope = () => ({ workspaceId: 'fixture', path: project })
  const host = mockHost({ settings: { evolveBin: 'unused' }, results: {
    'workspace.readContext': { workspaceId: 'fixture', branch: 'main', displayName: 'test', terminals: [] },
    'workspace.list': { workspaces: [{ id: 'fixture', kind: 'worktree', name: 'test', path: project, branch: 'main', hostId: 'local' }], truncated: false },
  } })
  const reader = await mountWorker(main, { host })
  try {
    const native = { type: 'image', mimeType: 'image/png', data: pngData }
    const long = 'Long result\n\n```svg\n<svg xmlns="http://www.w3.org/2000/svg">' + ' '.repeat(1400) + '</svg>\n```\n\n![file](./sample.png)'
    const message = (role: string, content: unknown) => right.emit('message_end', { message: { role, content } })
    message('user', [native, { type: 'thinking', thinking: 'leak-user' }])
    message('assistant', [native]); message('assistant', long)
    message('toolResult', [{ type: 'text', text: 'private tool output' }, { type: 'thinking', thinking: 'leak-tool' }, native])
    message('system', [native])
    await right.tick()
    const collapsed = find('right')
    assert.deepEqual(collapsed.messages.map(m => m.role), ['assistant', 'toolResult'])
    assert.match(collapsed.messages[0].text, /^Long result/)
    assert.equal(collapsed.messages[0].richId, undefined)
    const thumb = collapsed.messages[0].images?.[0]
    assert.equal(thumb?.mime, 'image/svg+xml')
    assert.equal(collapsed.messages[1].text, '')
    const session = find('right', target)
    const last = session.messages.slice(-4)
    assert.deepEqual(last.map(m => m.role), ['user', 'assistant', 'assistant', 'toolResult'])
    assert.equal(last[0].text, '')
    assert.equal(last[1].text, '')
    assert.equal(last[2].truncated, true)
    assert.equal(last[2].images, undefined, 'the expanded Markdown already contains the diagram')
    for (const entry of last) {
      assert.equal('thinking' in entry, false)
      assert.equal('thinkingTruncated' in entry, false)
    }
    const richId = last[2].richId!
    const imageId = collapsed.messages[1].images?.[0].id!
    assert.ok(richId && imageId)
    const read = (id: string, scope = getScope(), selected = target) => reader.request('panel.readRichAsset', {
      scope, source: { kind: 'omp', target: selected, id },
    })
    assert.deepEqual(await read(imageId, { ...getScope(), path: dir }), { ok: false, reason: 'unavailable' })
    assert.deepEqual(await read(imageId, getScope(), find('left')), { ok: false, reason: 'unavailable' })
    assert.deepEqual(await read('0'.repeat(32)), { ok: false, reason: 'unavailable' })
    const beforeRead = readFileSync(snapshotPath, 'utf8')
    assert.doesNotMatch(beforeRead, /iVBORw0KGgo|private tool output|sample\.png|leak-(?:user|tool)/)
    const got = await read(imageId)
    assert.ok(got.ok)
    assert.equal(got.mime, 'image/png')
    assert.equal(got.data, pngData)
    assert.deepEqual(await read(imageId), got)
    const svg = await read(thumb!.id)
    assert.ok(svg.ok)
    assert.equal(Buffer.from(svg.data, 'base64').toString(), long.split('\n')[3])
    const rich = await read(richId)
    assert.ok(rich.ok)
    assert.equal(rich.mime, 'text/markdown')
    assert.equal(Buffer.from(rich.data, 'base64').toString(), long)
    assert.equal(readFileSync(snapshotPath, 'utf8'), beforeRead)
    const blob = createHash('sha256').update(JSON.stringify([target.bridgeId, target.sessionId, imageId])).digest('hex').slice(0, 40) + '.bin'
    const changed = Buffer.from(pngData, 'base64')
    changed[changed.length - 1] ^= 1
    writeFileSync(join(bridgeDir, 'media', blob), changed)
    assert.deepEqual(await read(imageId), { ok: false, reason: 'changed' })
    message('assistant', `![figure](data:image/png;base64,${pngData})`)
    right.emit('tool_execution_start', { toolName: 'ask', toolCallId: 'prompt' })
    await right.tick()
    assert.ok(find('right').messages.at(-1)?.images?.[0])
    assert.equal(find('right').state, 'waiting')
    assert.equal(find('right').canSend, false)
    assert.equal(queueOmpBridgeMessage(project, target, 'Do not interrupt the ask').queued, false)
    right.emit('tool_execution_end', { toolName: 'ask', toolCallId: 'prompt' })
    right.emit('message_end', { message: { role: 'assistant', stopReason: 'error', errorMessage: 'private error detail' } })
    right.emit('agent_end')
    await right.tick()
    assert.equal(find('right').state, 'blocked')
    assert.doesNotMatch(readFileSync(snapshotPath, 'utf8'), /private error/)
    right.emit('agent_start')
    for (let i = 0; i < 8; i++) message('assistant', `New message ${i}`)
    await right.tick()
    assert.deepEqual(await read(richId), { ok: false, reason: 'unavailable' })

    message('assistant', [
      { type: 'thinking', thinking: 'First visible thought', thinkingSignature: 'leak-signature' },
      { type: 'redacted_thinking', thinking: 'leak-redacted-type', data: 'leak-redacted-data' },
      { type: 'thinking', thinking: 'leak-redacted', redacted: true },
      { type: 'thinking', thinking: 'leak-hidden', hidden: true },
      { type: 'thinking', thinking: 'leak-invisible', visible: false },
      { type: 'thinking', thinkingSignature: 'leak-signature-only' },
      { type: 'thinking', thinking: 'Second visible thought' },
      { type: 'text', text: 'Answer with image' }, native,
    ])
    await right.tick()
    const mixed = find('right', target).messages.at(-1)!
    assert.equal(mixed.text, 'Answer with image')
    assert.equal(mixed.images?.[0]?.mime, 'image/png')
    assert.deepEqual(mixed.thinking, ['First visible thought', 'Second visible thought'])
    assert.equal('thinkingTruncated' in mixed, false)
    const unselected = find('right', find('left')).messages
    assert.equal(unselected.at(-1)?.text, mixed.text)
    assert.equal('thinking' in unselected.at(-1)!, false)
    assert.equal('thinkingTruncated' in unselected.at(-1)!, false)
    assert.doesNotMatch(readFileSync(snapshotPath, 'utf8'), /leak-/)

    message('assistant', [{ type: 'thinking', thinking: 'Go 🧭' + '🧭'.repeat(5000) + 'unreachable-tail' }])
    await right.tick()
    const thoughtOnly = find('right', target).messages.at(-1)!
    assert.equal(thoughtOnly.text, '')
    assert.equal(thoughtOnly.thinkingTruncated, true)
    const capped = thoughtOnly.thinking?.join('') ?? ''
    assert.ok(capped.startsWith('Go 🧭') && capped.length <= 1200)
    assert.doesNotMatch(capped, /unreachable-tail|[\ud800-\udfff]/u, 'truncation preserves complete characters')
    for (let i = 0; i < 8; i++) message('assistant', [{ type: 'thinking', thinking: `Thought-only ${i}` }])
    await right.tick()
    assert.deepEqual(find('right').messages, unselected, 'thinking-only updates do not replace or evict the collapsed preview')
  } finally { await reader.deactivate() }
  assert.equal(queueOmpBridgeMessage(project, { ...target, agentId: 'review-A' }, 'wrong').queued, false)
  assert.equal(queueOmpBridgeMessage(project, target, 'x'.repeat(4001)).queued, false)
  const text = '请'.repeat(4000)
  const queued = queueOmpBridgeMessage(project, target, text)
  assert.ok(queued.requestId, queued.error)
  assert.equal(queueOmpBridgeMessage(project, target, 'duplicate').queued, false)
  await parent.tick(); await left.tick(); await nested.tick()
  assert.deepEqual(received, [])
  await right.tick(); await right.tick()
  assert.deepEqual(received, [`right:steer:${text}`])
  assert.equal(readOmpBridgeReceipt(project, find('left'), queued.requestId).found, false)
  assert.deepEqual(readOmpBridgeReceipt(project, target, queued.requestId), { found: true, accepted: true })
  const refused = queueOmpBridgeMessage(project, target, 'refuse')
  await right.tick()
  assert.deepEqual(readOmpBridgeReceipt(project, target, refused.requestId!), { found: true, accepted: false })
  const inbox = join(bridgeDir, 'requests')
  assert.ok(queueOmpBridgeMessage(project, target, 'original').queued)
  const pending = join(inbox, readdirSync(inbox)[0])
  writeFileSync(pending, readFileSync(pending, 'utf8').replace('original', 'modified'))
  await right.tick()
  assert.ok(queueOmpBridgeMessage(project, target, 'old binding').queued)
  right.emit('session_clear')
  await right.tick()
  assert.equal(queueOmpBridgeMessage(project, target, 'after clear').queued, false)
  assert.notEqual(find('right').bridgeId, target.bridgeId)
  assert.deepEqual(find('right').messages, [])
  assert.deepEqual(received, [`right:steer:${text}`])
  for (const agent of [nested, right, left, parent]) {
    agent.emit('session_shutdown')
    assert.equal(agent.timers.size, 0)
  }
  assert.ok(listOmpBridgeSessions(project).every(s => !s.canSend))
}))

test('installed OMP extension links a worker child even when Windows temporarily locks its snapshot', () => isolated(async (_dir, project) => {
  const installed = installOmpBridge(project)
  assert.equal(installed.installed, true, installed.error)
  writeFileSync(join(project, 'package.json'), '{"type":"module"}')
  const entry = pathToFileURL(join(project, '.omp', 'extensions', 'evolve-studio-bridge.js')).href
  const extension = (await import(entry)).default
  const events = new Map<string, Function>()
  const ctx = {
    cwd: project, agent: { id: 'Main', kind: 'main' },
    sessionManager: { getSessionId: () => 'root', getBranch: () => [] },
    setInterval, clearTimer: clearInterval,
  }
  extension({ on: (name: string, handler: Function) => events.set(name, handler), registerCommand() {} })
  events.get('session_start')!({}, ctx)
  const original = listOmpBridgeSessions(project).find(row => row.sessionId === 'root')!
  const child = new Worker(`
    const { workerData } = require('node:worker_threads');
    if (process.platform === 'win32') {
      const fs = require('node:fs');
      const rename = fs.renameSync;
      let locked = true;
      fs.renameSync = (from, to) => {
        if (locked && fs.existsSync(to)) {
          locked = false;
          throw Object.assign(new Error('Snapshot open in another process'), {code: 'EPERM'});
        }
        return rename(from, to);
      };
      require('node:module').syncBuiltinESMExports();
    }
    import(workerData.entry).then(({ default: extension }) => {
      const hooks = new Map();
      extension({ on: (name, handler) => hooks.set(name, handler), registerCommand() {} });
      hooks.get('session_start')({}, {
        cwd: workerData.project, agent: { id: 'test_child', kind: 'sub', parentId: 'Main' },
        sessionManager: { getSessionId: () => 'child', getBranch: () => [] },
        setInterval, clearTimer: clearInterval,
      });
    });
  `, { eval: true, workerData: { entry, project }, execArgv: [] })
  let workerError: Error | undefined
  child.once('error', (error) => { workerError = error })
  try {
    const deadline = Date.now() + 4500
    let linked: OmpBridgeSession | undefined
    while (Date.now() < deadline) {
      if (workerError) throw workerError
      linked = listOmpBridgeSessions(project).find(row => row.sessionId === 'child' && Boolean(row.parentBridgeId))
      if (linked) break
      await delay(40)
    }
    assert.ok(linked, 'Worker child did not publish its parent binding')
    assert.equal(linked.parentSessionId, original.sessionId)
    assert.equal(linked.parentBridgeId, original.bridgeId)
    events.get('session_clear')!({}, ctx)
    const afterClear = listOmpBridgeSessions(project)
    assert.notEqual(afterClear.find(row => row.sessionId === 'root' && row.state !== 'parked')?.bridgeId, original.bridgeId)
    assert.equal(afterClear.find(row => row.sessionId === 'child')?.parentBridgeId, original.bridgeId)
  } finally {
    await child.terminate()
    events.get('session_shutdown')!()
  }
}))

test('Pi targets only the active TUI branch and never routes a child reply to its parent', () => isolated(async (_dir, project) => {
  writeFileSync(join(project, 'package.json'), '{"type":"module"}')
  const installed = installOmpBridge(project, 'pi')
  assert.ok(installed.installed, installed.error)
  assert.match(readFileSync(join(project, '.gitignore'), 'utf8'), /^\.pi\/extensions\/evolve-studio-bridge\.js$/m)
  assert.equal(inspectOmpBridgeInstall(project).installed, false)
  // The installed Pi extension exists only in this test's temporary workspace.
  const extension = (await import(pathToFileURL(join(project, '.pi/extensions/evolve-studio-bridge.js')).href)).default
  const events = new Map<string, Function>()
  const bus = new Map<string, Function>()
  const received: string[] = []
  extension({
    on(name: string, handler: Function) { events.set(name, handler) }, registerCommand() {},
    events: {
      on(name: string, handler: Function) { bus.set(name, handler); return () => bus.delete(name) },
      emit(_channel: string, request: { method: string; requestId: string; params: { id: string; message: string } }) {
        const { method, requestId, params } = request
        if (method === 'steer') received.push(params.id + ':' + params.message)
        const data = method === 'ping' ? { capabilities: { steer: true, nonRecoveringSteer: true } }
          : { details: { steering: { state: 'scheduled', deliveryStatus: 'queued', sourceRunId: params.id, targets: [{ index: 0 }] } } }
        bus.get('subagents:rpc:v1:reply:' + requestId)!({ version: 1, requestId, success: true, data })
      },
    },
    sendUserMessage(text: string, options: { deliverAs: string }) { received.push(options.deliverAs + ':' + text) },
  })
  let answer = 'first branch'
  const ctx = { cwd: project, mode: 'tui', sessionManager: {
    getSessionId: () => 'same-id', getBranch: () => [{ type: 'message', message: { role: 'assistant', content: answer } }],
  } }
  const list = (selected?: OmpBridgeSession) => listOmpBridgeSessions(project, selected, 'pi')
  events.get('session_start')!({}, { ...ctx, mode: 'rpc' })
  assert.deepEqual(list(), [])
  events.get('session_start')!({}, ctx)
  try {
    const main = list()[0]
    assert.equal(main.messages[0].text, answer)
    assert.equal(main.provider, 'pi')
    assert.equal(queueOmpBridgeMessage(project, { ...main, provider: 'omp' }, 'wrong provider').queued, false)
    const request = queueOmpBridgeMessage(project, main, 'hello')
    assert.ok(request.queued)
    bus.get('subagent:async-started')!({ id: 'a', sessionId: 'same-id', agent: 'review' })
    bus.get('subagent:async-started')!({ id: 'b', sessionId: 'same-id', mode: 'single', agent: 'review' })
    bus.get('subagent:async-started')!({ id: 'other', sessionId: 'different', agent: 'review' })
    events.get('message_end')!({ message: { role: 'toolResult', toolName: 'subagent', details: {
      results: [{ runId: 'a', agent: 'review', exitCode: 0, finalOutput: 'child output' }],
    } } })
    await delay(1000)
    assert.deepEqual(received, ['steer:hello'])
    assert.equal(readOmpBridgeReceipt(project, main, request.requestId!).accepted, true)
    const rows = list()
    const child = rows.find(row => row.agentId === 'a')!
    assert.equal(child.parentBridgeId, main.bridgeId)
    assert.equal(child.messages[0].text, 'child output')
    assert.equal(rows.find(row => row.kind === 'main')?.messages[0].text, answer)
    const running = rows.find(row => row.agentId === 'b')!
    assert.equal(running.state, 'running')
    const acpRun = 'del_acp_fixture'
    events.get('message_end')!({ message: { role: 'toolResult', toolName: 'acp_delegate', content: [{ type: 'text', text: 'Full result: C:\\private\\delegate.out' }], details: {
      kind: 'delegate', runId: acpRun, agent: 'worker', status: 'completed', exitLabel: 'exit 0',
      preview: 'worker result preview', file: 'C:\\private\\delegate.out',
    } } })
    await delay(800)
    const withAcp = list()
    const acpChild = withAcp.find(row => row.agentId === acpRun)!
    assert.ok(acpChild, 'ACP delegate result should create a Pi child snapshot')
    assert.equal(acpChild.parentBridgeId, main.bridgeId)
    assert.equal(acpChild.parentSessionId, main.sessionId)
    assert.equal(acpChild.agentName, 'worker')
    assert.equal(acpChild.state, 'idle')
    assert.equal(acpChild.canSend, false)
    assert.equal(acpChild.messages[0].text, 'worker result preview')
    assert.doesNotMatch(JSON.stringify(acpChild), /private|delegate\.out/)
    const tree = runInNewContext(`(() => {
      ${terminalPanelSource()}
      const tr = (_, en) => en, escapeHtml = String, SESSIONS_CHEVRON_SVG = '';
      const state = { workspaceTerminals: [{ terminalHandle: 'term_fixture', agent: 'pi', state: 'working' }] };
      terminalMonitor.bridge = { sessions };
      const rows = terminalRows(terminalMonitor);
      const mainRow = [...rows.values()].find(row => row.omp?.kind === 'main');
      const childRow = [...rows.values()].find(row => row.omp?.agentId === runId);
      const branch = terminalBranch(mainRow);
      const collapsed = visibleTerminalRows(terminalMonitor).map(row => row.key);
      terminalMonitor.expandedBranches.add(mainRow.key);
      const expanded = visibleTerminalRows(terminalMonitor).map(row => row.key);
      return { mainKey: mainRow.key, childKey: childRow.key, branch, collapsed, expanded };
    })()`, { sessions: withAcp, runId: acpRun })
    assert.match(tree.branch, /3 subagents/)
    assert.ok(!Array.from(tree.collapsed).includes(tree.childKey), 'children stay hidden by default')
    assert.ok(Array.from(tree.expanded).includes(tree.childKey), 'expanding the branch reveals its child row')
    const steer = queueOmpBridgeMessage(project, running, 'check again')
    assert.ok(steer.queued)
    await delay(1000)
    assert.deepEqual(received, ['steer:hello', 'b:check again'])
    assert.deepEqual(readOmpBridgeReceipt(project, running, steer.requestId!), { found: true, accepted: true, pending: true })
    assert.ok(!rows.some(row => row.agentId === 'other'))
    assert.equal(queueOmpBridgeMessage(project, child, 'do not redirect').queued, false)
    answer = 'next branch'
    events.get('session_tree')!({}, ctx)
    assert.equal(queueOmpBridgeMessage(project, main, 'stale').queued, false)
    assert.deepEqual(list().map(row => row.messages[0].text), [answer])
  } finally { events.get('session_shutdown')!() }
  assert.equal(bus.size, 0)
  assert.deepEqual(list(), [])
}))

test('Pi indicator reflects its own heartbeat, update, failure and disabled states', () => {
  const setup = runInNewContext(`(() => {
    ${terminalPanelSource()}
    const tr = (_, en) => en, escapeHtml = String, state = { workspacePending: false };
    return (piInstall, sessions) => terminalSetup({ bridge: { install: { installed: true }, piInstall, sessions } }).split('data-tool="pi"')[1];
  })()`)
  const pi = { kind: 'main', provider: 'pi', state: 'idle' }
  assert.match(setup({ installed: true }, [pi]), /data-connection="connected"/)
  assert.match(setup({ installed: true }, [{ ...pi, provider: 'omp' }]), /data-connection="waiting"/)
  assert.match(setup({ installed: true, needsUpdate: true }, [pi]), /data-connection="waiting"/)
  assert.match(setup({ installed: false }, [pi]), /data-connection="off"/)
  assert.match(setup({ error: 'conflict' }, [pi]), /data-connection="error"/)
})

function terminalPanelSource() {
  return ['core/api', 'core/terminal-reading', 'tabs/terminals'].map(file => readFileSync(join(root, `src/panel/${file}.js`), 'utf8')).join('\n')
}

test('terminal timeout preserves rows, backs off automatic requests and permits immediate manual recovery', async () => {
  let now = 100000
  let calls = 0
  const state = { tab: 'sessions', sessionTier: 'terminals', workspaceTerminals: [{ terminalHandle: 'previous' }], workspaceTerminalsError: '' }
  const load = runInNewContext(`(() => {
    ${terminalPanelSource()}
    const tr = (_, en) => en, getCurrentWsId = () => 'ws', getCurrentWsPath = () => '/project';
    updateTerminalCard = () => {};
    return loadWorkspaceTerminals;
  })()`, {
    state, document: { hidden: false }, Date: { now: () => now },
    window: { orca: { plugin: { async request() {
      if (++calls === 1) throw new Error('Timed out running orca terminal list (10s)')
      if (calls === 2) return { available: false, terminals: [], reason: 'timeout' }
      return { available: true, terminals: [{ terminalHandle: 'new' }] }
    } } } },
  })
  await load()
  assert.match(state.workspaceTerminalsError, /previous results/)
  assert.equal(state.workspaceTerminals[0].terminalHandle, 'previous')
  now += 8000
  await load()
  now += 8000
  await load()
  assert.equal(calls, 2)
  await load(true)
  assert.equal(state.workspaceTerminals[0].terminalHandle, 'new')
  assert.equal(state.workspaceTerminalsError, null)
})

test('AGY keeps observed replies through an empty turn and switches from Orca to the correct family', async () => {
  const term = { terminalHandle: 'one', orcaSessionId: 'orca-a', agent: 'antigravity', lastAssistantMessage: 'first reply', state: 'done' }
  const history: string[] = []
  const api = runInNewContext(`(() => {
    ${terminalPanelSource()}
    const tr = (_, en) => en, getCurrentWsId = () => 'ws', getCurrentWsPath = () => '/project', escapeHtml = String;
    const m = terminalMonitor;
    updateTerminalCard = () => terminalRows(m);
    return { m, refresh: updateTerminalCard, read: readTerminalReplies, family: terminalFamily, setup: terminalSetup };
  })()`, {
    state: { tab: 'sessions', sessionTier: 'terminals', status: { state: 'connected' }, workspaceTerminals: [term] },
    document: { hidden: false },
    window: { orca: { plugin: { async request() {
      return history.length ? { available: true, sessionId: term.orcaSessionId, entries: history.map(text => ({ role: 'assistant', text })) }
        : { available: false, reason: 'agent_no_transcript' }
    } } } },
  })
  const m = api.m
  const [initial] = api.refresh().values()
  m.selected = initial.key
  term.state = 'working'
  term.lastAssistantMessage = ''
  await api.read(initial)
  assert.equal(m.rows.get(initial.key).reply, 'first reply')
  term.state = 'done'
  term.lastAssistantMessage = 'main reports child result'
  api.refresh()
  api.refresh()
  const messages: { text: string }[] = m.rows.get(initial.key).observed
  assert.deepEqual(Array.from(messages, msg => msg.text), ['first reply', 'main reports child result'])
  history.push('first reply', 'main reports child result')
  await api.read(m.rows.get(initial.key))
  history.push('next reply')
  await api.read(m.rows.get(initial.key))
  api.refresh()
  const combined: { text: string }[] = m.rows.get(initial.key).observed
  assert.deepEqual(Array.from(combined, msg => msg.text), history)
  term.orcaSessionId = 'orca-b'
  term.lastAssistantMessage = ''
  assert.equal(api.refresh().values().next().value.observed, undefined)
  term.orcaSessionId = 'orca-a'
  api.refresh()
  m.selected = initial.key
  const child = { sessionId: 'agy:child', parentSessionId: 'agy:root', kind: 'sub', state: 'idle', messages: [{ role: 'assistant', text: 'child reply' }] }
  m.agy = { install: { installed: true, needsUpdate: true }, sessions: [child] }
  assert.match(api.setup(m), /data-tool-action="update" aria-label="Update AGY/)
  assert.equal(api.refresh().get(child.sessionId).parent, null)
  m.agy.sessions.push({ sessionId: 'agy:root', terminalHandle: 'one', kind: 'main', state: 'running', messages: [{ role: 'assistant', text: 'main reply' }] })
  api.refresh()
  assert.equal(m.selected, 'agy:root')
  const parent = m.rows.get(m.selected)
  assert.equal(parent.reply, 'main reply')
  assert.equal(parent.children[0].reply, 'child reply')
  assert.match(api.family(parent), /Subagent child/)
  assert.match(api.family(parent.children[0]), /Main · Working/)
})

test('AGY setup recovers from a failed initial read alongside OMP and sends only JSON values', async () => {
  const requests: Array<{ selected?: string }> = []
  const sessions: Array<{ sessionId: string; kind: string; messages: never[] }> = []
  const api = runInNewContext(`(() => {
    ${terminalPanelSource()}
    const tr = (_, en) => en, getCurrentWsId = () => 'ws', getCurrentWsPath = () => '/project';
    const escapeHtml = String, formatDisplayTime = () => '', SESSIONS_CHEVRON_SVG = '';
    const m = terminalMonitor;
    m.bridge = { supported: true, install: { installed: false }, sessions: [] };
    const frames = [];
    updateTerminalCard = () => frames.push(renderTerminalCard());
    return { m, frames, load: loadAgySessions, setup: terminalSetup, initial: renderTerminalCard() };
  })()`, {
    state: { tab: 'sessions', sessionTier: 'terminals', status: { state: 'connected' }, workspaceTerminals: [] },
    document: { hidden: false },
    window: { orca: { plugin: { async request(name: string, input: { selected?: string }) {
      assert.equal(name, 'panel.listAgySessions')
      requests.push(input)
      if (requests.length === 1) throw Object.assign(new Error('timeout'), { code: 'timeout' })
      return { install: { installed: sessions.length > 0 }, sessions }
    } } } },
  })
  assert.match(api.initial, /data-tool="agy"[^]*?role="switch" aria-checked="false" aria-disabled="true"/)
  await api.load()
  assert.equal(Object.hasOwn(requests[0], 'selected'), false)
  assert.match(api.frames[0], /data-tool="agy"[^]*?aria-busy="true"/)
  const failure = api.frames.at(-1)
  assert.match(failure, /Reading AGY settings timed out/)
  assert.match(failure, /Retry check/)
  assert.match(failure, /data-tool="omp"[^]*?role="switch" aria-checked="false" aria-disabled="false"/)
  assert.match(failure, /data-tool="agy"[^]*?role="switch" aria-checked="false" aria-disabled="true"/)
  await api.load()
  assert.match(api.frames.at(-1), /data-tool="agy"[^]*?role="switch" aria-checked="false" aria-disabled="false"/)
  assert.doesNotMatch(api.frames.at(-1), /data-tool-action=/)
  sessions.push({ sessionId: 'agy:one', kind: 'main', messages: [] })
  api.m.selected = 'agy:one'
  api.m.rows.set('agy:one', { agy: sessions[0] })
  await api.load()
  assert.equal(requests.at(-1)?.selected, 'agy:one')
  assert.match(api.frames.at(-1), /data-tool="agy"[^]*?role="switch" aria-checked="true" aria-disabled="false"/)
  assert.match(api.setup({ agy: { install: { error: 'conflict' } } }), /Nothing was overwritten/)
  assert.match(api.setup({ agy: { install: { error: 'config' } } }), /project permissions/)
  assert.match(api.setup({ bridge: { supported: false, reason: 'workspace' } }), /Checking workspace/)
  const setup = api.setup({ bridge: { supported: true, install: { installed: false }, piInstall: { installed: true }, sessions: [] }, agy: { install: { installed: true } } })
  for (const provider of ['omp', 'pi', 'agy']) {
    const button = setup.split(`data-tool="${provider}"`)[1]?.split('</button>')[0]
    assert.match(button, /role="switch"/)
    assert.match(button, /aria-disabled="false"/)
    assert.ok(button.includes(`aria-checked="${provider !== 'omp'}"`))
  }
})

test('terminal reading drops superseded translations, separates sessions and never translates inline media', async () => {
  const calls: Array<{
    input: { targetLang: string; terminal: { sessionId: string; items: { part: string; text: string }[] } }
    signal: AbortSignal
    reply: (result: object) => void
  }> = []
  const state = { lang: 'zh-CN' }
  const scope = { workspaceId: 'project', path: '/project' }
  const api = runInNewContext(`(() => {
    ${terminalPanelSource()}
    const getCurrentWsId = () => scope.workspaceId, getCurrentWsPath = () => scope.path;
    const log = {};
    function show(row, body, thinking) {
      const view = beginTerminalReading(log, row, () => true, () => {});
      const result = body && requestTerminalTranslation(view, 'body', terminalTranslationText(body));
      if (thinking) requestTerminalTranslation(view, 'thinking', thinking);
      finishTerminalReadingUpdate(view);
      return result;
    }
    return { show, prefs: terminalReadingPrefs, stop: stopTerminalReading, clean: terminalTranslationText };
  })()`, {
    state, scope, AbortController,
    window: { orca: { plugin: { request(name: string, input: typeof calls[number]['input'], options: { signal: AbortSignal }) {
      assert.equal(name, 'panel.translateText')
      return new Promise<object>(reply => calls.push({ input, signal: options.signal, reply }))
    } } } },
  })
  const a = { key: 'omp:a', omp: { sessionId: 'parent', agentId: 'main' } }
  const b = { key: 'omp:b', omp: { sessionId: 'child', agentId: 'reviewer' } }
  const other = { key: 'shell', term: { orcaSessionId: 'other' } }
  const body = `Ready\n![preview](data:image/png;base64,${pngData})\n<svg><text>label</text></svg>`
  assert.equal(api.clean('```svg\n<svg><rect/></svg>\n```\n[Inline image]'), '')
  api.prefs(a).autoTranslate = true
  api.prefs(a).showThinking = false
  assert.equal(api.prefs(b).autoTranslate, false)
  assert.equal(api.prefs(b).showThinking, true)
  assert.equal(api.prefs(other).autoTranslate, false)
  for (let i = 0; i < 6; i++) api.show(a, body)
  assert.deepEqual(calls.map(c => c.input.terminal.items[0].text), ['Ready'])
  api.show(a, '')
  assert.equal(calls[0].signal.aborted, true)
  api.show(a, body)
  calls[1].reply({ translated: true, items: [{ id: 0, text: '完成' }] })
  await delay(0)
  calls[0].reply({ translated: true, items: [{ id: 0, text: '过期' }] })
  await delay(0)
  assert.equal(api.show(a, body, 'Check layout').text, '完成')
  assert.equal(calls[2].input.terminal.items[0].part, 'thinking')
  api.show(a, body)
  assert.equal(calls[2].signal.aborted, true)
  api.show(b, body)
  assert.equal(calls[3].input.terminal.sessionId, 'child')
  api.stop()
  assert.equal(calls[3].signal.aborted, true)
  calls[2].reply({ translated: true, items: [{ id: 0, text: '不显示' }] })
  calls[3].reply({ translated: true, items: [{ id: 0, text: '迟到' }] })
  await delay(0)
  assert.equal(api.show(b, body).status, 'pending')
  calls[4].reply({ translated: false, error: 'External LLM model is not configured.' })
  await delay(0)
  assert.equal(api.show(b, body).status, 'not-configured')
  assert.equal(api.show(a, body, 'Check layout').status, 'pending')
  assert.equal(calls[5].input.terminal.items.length, 2)
  calls[5].reply({ translated: true, items: [{ id: 1, text: '检查布局' }, { id: 0, text: '完成' }] })
  await delay(0)
  assert.equal(api.show(a, body).text, '完成')
  state.lang = 'en'
  api.show(a, body)
  assert.equal(calls[6].input.targetLang, 'en')
  scope.path = '/second'
  assert.equal(api.prefs(a).autoTranslate, false)
  api.show(other, body)
  assert.equal(calls[6].signal.aborted, true)
  assert.equal(calls[7].input.terminal.sessionId, 'other')
  calls[6].reply({ translated: true, items: [{ id: 0, text: 'Wrong workspace' }] })
  calls[7].reply({ translated: false, error: 'Unavailable' })
  await delay(0)
  assert.equal(api.show(other, body).status, 'failed')
  assert.equal(calls.length, 8)
  api.stop()
})

test('OMP draft and delivery updates keep the translation warning visible', () => {
  const refresh = runInNewContext(`(() => {
    ${terminalPanelSource()}
    const tr = (_, en) => en;
    const row = { key: 'child', omp: { state: 'running', canSend: true } };
    terminalMonitor.bridge = { install: { installed: true } };
    const status = () => ({ textContent: '', classList: { toggle() {} } });
    const reading = status(), delivery = status();
    const field = { value: 'draft', closest: () => ({}) };
    const composer = { querySelector: sel => sel === 'textarea' ? field : sel === '[role="status"]' ? delivery : {} };
    const entry = { querySelector: sel => sel === '.term-composer' ? composer :
      sel === '[role="status"]' ? reading : composer.querySelector(sel) };
    const toolbar = { classList: { contains: () => true }, getAttribute: () => 'Session reading options',
      querySelector: sel => sel === '[data-term-reading-status]' ? reading : null };
    updateTerminalReadingBar({ previousElementSibling: toolbar }, { autoTranslate: true }, { notConfigured: true });
    return message => {
      terminalMonitor.deliveries.set(row.key, { message });
      updateTerminalComposer(entry, row);
      return { reading: reading.textContent, delivery: delivery.textContent };
    };
  })()`)
  const draft = refresh('')
  assert.match(draft.reading, /Model not configured/)
  const queued = refresh('Queued')
  assert.equal(queued.reading, draft.reading)
  assert.equal(queued.delivery, 'Queued')
})

test('terminal translation waits for a complete reply and discards an obsolete rich read', async () => {
  const reads: Array<{ signal: AbortSignal; finish: (text: string) => void }> = []
  const texts: string[] = []
  const show = runInNewContext(`(() => {
    ${terminalPanelSource()}
    const getCurrentWsId = () => 'ws', getCurrentWsPath = () => '/project';
    const tr = (_, en) => en, renderRichMessage = ({text}) => text;
    const row = { key: 'a', omp: { sessionId: 'current', agentId: 'main' } };
    const log = {}, fields = new Map();
    const NodeFilter = { SHOW_TEXT: 4 };
    const document = { createTreeWalker(root) {
      let node = root.node = { data: root.innerHTML, parentElement: { closest() { return null } } };
      return { nextNode() { const next = node; node = null; return next; } };
    } };
    const item = { firstElementChild: { _lang: state.lang }, querySelector(selector) {
      if (!fields.has(selector)) fields.set(selector, { hasAttribute: () => false });
      return fields.get(selector);
    } };
    return (message, transcript = true) => {
      const view = beginTerminalReading(log, row, () => true, () => {});
      item._transcript = transcript;
      item._message = message;
      updateTerminalMessage(item, { target: ompTarget(row.omp), scope: terminalScope() },
        { autoTranslate: true, showThinking: false }, view, {});
      finishTerminalReadingUpdate(view);
      return item.querySelector('.term-original').node?.data;
    };
  })()`, {
    state: { lang: 'zh-CN' }, AbortController, TextDecoder, atob,
    readRichAsset(_asset: unknown, _scope: unknown, _compact: boolean, signal: AbortSignal) {
      return new Promise(resolve => reads.push({ signal, finish: text => resolve({
        mime: 'text/markdown', data: Buffer.from(text).toString('base64'),
      }) }))
    },
    window: { orca: { plugin: { async request(_name: string, input: { terminal: { items: { text: string }[] } }) {
      texts.push(input.terminal.items[0].text)
      return { translated: true, items: [{ id: 0, text: '完整回复' }] }
    } } } },
  })
  const reply = { role: 'assistant', text: 'Preview', truncated: true, richId: 'asset' }
  show({ role: 'user', text: 'My prompt' })
  show({ role: 'toolResult', text: 'Output' })
  show({ role: 'assistant', text: 'Title' }, false)
  show({ ...reply, richTruncated: true })
  show({ ...reply, richId: undefined })
  assert.equal(reads.length, 0)
  for (let i = 0; i < 5; i++) show(reply)
  assert.equal(reads.length, 1)
  assert.deepEqual(texts, [])
  show({ ...reply, richId: 'new' })
  assert.equal(reads[0].signal.aborted, true)
  reads[1].finish('Complete reply ✓')
  reads[0].finish('Obsolete reply')
  await delay(0)
  show({ ...reply, richId: 'new' })
  await delay(0)
  assert.equal(show({ ...reply, richId: 'new' }), '完整回复')
  assert.deepEqual(texts, ['Complete reply ✓'])
})

test('adjacent visible thoughts share one disclosure without merging past replies, images, users or tools', () => {
  const group = runInNewContext(`(() => { ${terminalPanelSource()}\nreturn groupTerminalThoughts })()`)
  const thought = (text: string) => ({ role: 'assistant', text: '', thinking: [text] })
  const first = thought('**First**')
  const combined = group([first, thought('**Second**'), { ...thought('Third'), thinkingTruncated: true },
    { ...thought('Fourth'), text: 'Reply' }, thought('Next'), { role: 'user', text: 'Question' },
    thought('After user'), { role: 'toolResult', text: 'Result' }, thought('After tool'),
    { role: 'assistant', images: [{ id: 'image' }] }, thought('After image')])
  assert.deepEqual(Array.from(combined[0].thinking), ['**First**', '**Second**', 'Third', 'Fourth'])
  assert.equal(combined[0].text, 'Reply')
  assert.deepEqual(Array.from(combined[0].truncatedThoughts), [2])
  assert.deepEqual(Array.from(combined.slice(1), (msg: any) => msg.thinking?.[0] || msg.text || 'image'),
    ['Next', 'Question', 'After user', 'Result', 'After tool', 'image', 'After image'])
  assert.deepEqual(first.thinking, ['**First**'])
})

test('terminal panel keeps sibling order, unread state and drafts independent across visibility and workspace changes', async () => {
  const js = terminalPanelSource()
  const calls: string[] = []
  let clock = 100000
  let accepted = false
  const pending = new Set<Function>()
  const sessions = ['a', 'b'].map(id => ({
    kind: 'sub', agentName: 'scout', agentId: id, sessionId: id, bridgeId: id, state: 'running',
    parentAgentId: 'main', parentBridgeId: 'p', parentSessionId: 'root', canSend: true, messages: [{ role: 'assistant', text: id }],
  }))
  const rows = [{kind:'main', agentId:'main', sessionId:'root', bridgeId:'p', terminalHandle:'term', messages:[]}, ...sessions]
  const api = runInNewContext(`(() => {
    ${js}
    const getCurrentWsId = () => 'ws', getCurrentWsPath = () => 'project';
    const $ = id => id === 'terminal-monitor' && !document.hidden ? {} : null;
    const tr = (_, en) => en, escapeHtml = String, SESSIONS_CHEVRON_SVG = '';
    updateTerminalCard = () => terminalRows(terminalMonitor);
    const check = checkTerminalReceipt;
    let receipt;
    checkTerminalReceipt = (...args) => receipt = check(...args);
    const m = terminalMonitor;
    m.listAt = Date.now();
    return { m, visible: () => visibleTerminalRows(m).map(row => row.key), get: () => terminalMonitor, receipt: () => receipt, startTerminalMonitor, stopTerminalMonitor, loadOmpSessions,
      resetTerminalMonitor, selectTerminal, sendTerminalMessage, document, family: terminalFamily, branch: terminalBranch };
  })()`, {
    state: { tab:'sessions', sessionTier:'terminals', status:{state:'connected'}, workspaceTerminals:[{terminalHandle:'term'}] },
    document: { hidden:false }, Date: { now: () => clock },
    setTimeout(fn: Function) { pending.add(fn); return fn }, clearTimeout(fn: Function) { pending.delete(fn) },
    window: { orca: { plugin: { async request(name: string, input: Record<string, unknown>) {
      calls.push(name)
      if (name === 'panel.listOmpSessions') return { supported:true, install:{installed:true}, sessions: structuredClone(rows) }
      if (name === 'panel.queueOmpMessage') return {queued:true,requestId:input.sessionId}
      if (name === 'panel.getOmpMessageReceipt') return {found:accepted,accepted}
      if (name === 'panel.listWorkspaceTerminals') return {available:true,terminals:[{terminalHandle:'term'}]}
      throw new Error(name)
    } } } },
  })
  await api.loadOmpSessions()
  rows.reverse()
  sessions[1].messages[0].text = 'changed'
  await api.loadOmpSessions()
  const m = api.m
  assert.deepEqual(Array.from(m.rows.keys()), ['omp:p', 'omp:a', 'omp:b'])
  assert.equal(m.rows.get('omp:b').depth, 1)
  assert.match(api.family(m.rows.get('omp:b')), /Main ·/)
  const family = api.family(m.rows.get('omp:p'))
  assert.match(family, /data-term-target="omp:a"[^>]*>.*?scout #1/)
  assert.match(family, /data-term-target="omp:b"[^>]*>.*?scout #2/)
  assert.equal(m.unread.has('omp:b'), true)
  assert.deepEqual(Array.from(api.visible()), ['omp:p'])
  const collapsed = api.branch(m.rows.get('omp:p'))
  assert.match(collapsed, /aria-expanded="false"/)
  assert.match(collapsed, /2 subagents · 1 new/)
  m.expandedBranches.add('omp:p')
  await api.loadOmpSessions()
  assert.match(api.branch(m.rows.get('omp:p')), /aria-expanded="true"/)
  assert.deepEqual(Array.from(api.visible()), ['omp:p', 'omp:a', 'omp:b'])
  const row = m.rows.get('omp:b')
  api.selectTerminal(row)
  assert.equal(m.unread.has('omp:b'), false)
  m.drafts.set(row.key, 'please check')
  m.drafts.set('omp:a', 'other')
  await api.sendTerminalMessage(row)
  await api.sendTerminalMessage(row)
  assert.equal(calls.filter(n => n === 'panel.queueOmpMessage').length, 1)
  api.document.hidden = true
  api.startTerminalMonitor()
  assert.equal(pending.size, 0)
  assert.equal(calls.includes('panel.getOmpMessageReceipt'), false)
  clock += 22000
  api.document.hidden = false
  api.startTerminalMonitor()
  await api.receipt()
  assert.equal(m.deliveries.get(row.key).warning, true)
  assert.equal(m.drafts.get(row.key), 'please check')
  api.stopTerminalMonitor()
  assert.equal(pending.size, 0)
  await api.sendTerminalMessage(row)
  api.selectTerminal(m.rows.get('omp:a'))
  accepted = true
  api.startTerminalMonitor()
  await api.receipt()
  assert.equal(m.drafts.has(row.key), false)
  assert.equal(m.drafts.get('omp:a'), 'other')
  api.resetTerminalMonitor()
  assert.equal(api.get().drafts.size, 0)
  assert.equal(pending.size, 0)
})

test('Orca chat sessions appear in workspace terminal list, read history, and accept panel.sendAgentMessage with strict scope and kind validation', () => isolated(async (dir, project) => {
  const sentLog = join(dir, 'sent.json')
  const cli = join(dir, 'orca-chat.cjs')
  writeFileSync(cli, `
    const fs = require('node:fs');
    const args = process.argv.slice(2);
    const [cmd, op] = args;
    const readFlag = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : ''; };
    let result;
    if (cmd === 'terminal' && op === 'list') {
      result = { terminals: [{ handle: 'term_1', tabId: 'tab-t', leafId: 'leaf-t', title: 'codex', connected: true }] };
    } else if (cmd === 'agent' && op === 'list') {
      result = {
        agents: [
          { orcaSessionId: 'term-sess-1', kind: 'terminal', agent: 'codex', state: 'done', paneKey: 'tab-t:leaf-t', title: 'CLI Terminal', updatedAt: 1000 },
          { orcaSessionId: 'sleeping-term-1', kind: 'terminal', agent: 'claude', state: 'done', paneKey: 'tab-sleep:leaf-sleep', title: 'Sleeping Terminal', updatedAt: 1100 },
          { orcaSessionId: 'chat-sess-1', kind: 'chat', agent: 'antigravity', state: 'done', paneKey: 'structured-agent-session-chat-sess-1:leaf-c', title: 'Chat Session', lastAssistantMessage: 'Latest chat reply', updatedAt: 1200 },
        ],
      };
    } else if (cmd === 'agent' && op === 'read') {
      const id = args.find((a) => a.startsWith('orca_session_id:')) || '';
      if (id === 'orca_session_id:chat-sess-1') {
        result = {
          orcaSessionId: 'chat-sess-1',
          kind: 'chat',
          entries: [
            { kind: 'message', role: 'user', text: 'hidden user prompt' },
            { kind: 'message', role: 'assistant', text: 'Chat reply one' },
            ...Array.from({ length: 25 }, () => ({ kind: 'tool', name: 'read_file', state: 'completed' })),
            { kind: 'message', role: 'assistant', text: 'Chat reply two' },
          ],
        };
      }
    } else if (cmd === 'agent' && op === 'send') {
      const id = readFlag('--id');
      const text = readFlag('--text');
      const now = args.includes('--now');
      fs.writeFileSync(${JSON.stringify(sentLog)}, JSON.stringify({ id, text, now }));
      result = { accepted: true, requestId: 'req-chat-42' };
    }
    if (result) console.log(JSON.stringify({ ok: true, result }));
    else { console.log(JSON.stringify({ ok: false, error: { code: 'not_found', message: 'not found' } })); process.exit(1); }
  `)
  process.env.ORCA_CLI_COMMAND = `"${process.execPath}" "${cli}"`
  const scope = { workspaceId: 'ws-chat', path: project }
  const host = mockHost({
    settings: { evolveBin: process.env.ORCA_CLI_COMMAND },
    results: {
      'workspace.readContext': { workspaceId: scope.workspaceId, branch: 'main', displayName: 'chat-proj', terminals: [] },
      'workspace.list': {
        workspaces: [{ id: scope.workspaceId, kind: 'worktree', name: 'chat-proj', path: project, branch: 'main', hostId: 'local' }],
        truncated: false,
      },
    },
  })
  const worker = await mountWorker(main, { host })
  try {
    await worker.emit('agent.status.changed', {
      workspaceId: scope.workspaceId,
      paneKey: 'structured-agent-session-chat-sess-1:leaf-c',
      state: 'working',
      receivedAt: Date.now(),
    })
    const list = await worker.request('panel.listWorkspaceTerminals', { scope, force: true })
    assert.ok(!('transfer' in list))
    assert.equal(list.available, true)
    assert.deepEqual(
      list.terminals.map((t) => ({ handle: t.terminalHandle, kind: t.agentKind, id: t.orcaSessionId, state: t.state })),
      [
        { handle: '', kind: 'chat', id: 'chat-sess-1', state: 'working' },
        { handle: 'term_1', kind: 'terminal', id: 'term-sess-1', state: 'done' },
      ],
      'chat sessions should be included with live status while sleeping terminals stay excluded',
    )

    const history = await worker.request('panel.readAgentConversation', { scope, sessionId: 'chat-sess-1' })
    assert.equal(history.available, true)
    assert.deepEqual(history.entries.map((e) => e.text), ['Chat reply one', 'Chat reply two'])

    // Valid chat send
    const ok = await worker.request('panel.sendAgentMessage', { scope, sessionId: 'chat-sess-1', text: '--hello chat' })
    assert.deepEqual(ok, { accepted: true, requestId: 'req-chat-42' })
    assert.deepEqual(JSON.parse(readFileSync(sentLog, 'utf8')), {
      id: 'orca_session_id:chat-sess-1',
      text: '--hello chat',
      now: false,
    })

    // Refuses terminal session, wrong workspace, and empty text
    assert.equal((await worker.request('panel.sendAgentMessage', { scope, sessionId: 'term-sess-1', text: 'hi' })).accepted, false)
    assert.equal((await worker.request('panel.sendAgentMessage', { scope: { ...scope, workspaceId: 'other' }, sessionId: 'chat-sess-1', text: 'hi' })).accepted, false)
    assert.equal((await worker.request('panel.sendAgentMessage', { scope, sessionId: 'chat-sess-1', text: '   ' })).accepted, false)
  } finally {
    await worker.deactivate()
  }
}))

test('terminal panel renders Orca chat rows without terminal focus button, avoids AGY hook fallback, and sends replies via panel.sendAgentMessage', async () => {
  const js = terminalPanelSource()
  const sentCalls: Array<Record<string, unknown>> = []
  const chatTerm = {
    terminalHandle: '',
    paneKey: 'structured-agent-session-chat-1:leaf-1',
    title: 'Orca Antigravity Chat',
    agent: 'antigravity',
    agentKind: 'chat',
    state: 'done',
    orcaSessionId: 'chat-1',
    lastAssistantMessage: 'Hello from chat',
    updatedAt: 100000,
    connected: true,
  }
  const api = runInNewContext(`(() => {
    ${js}
    const getCurrentWsId = () => 'ws', getCurrentWsPath = () => 'project';
    const $ = id => id === 'terminal-monitor' ? {} : id === 'term-draft' ? draftEl : null;
    const tr = (_, en) => en, escapeHtml = String, shortLabel = (s) => s, SESSIONS_CHEVRON_SVG = '';
    updateTerminalCard = () => terminalRows(terminalMonitor);
    const m = terminalMonitor;
    m.listAt = Date.now();
    terminalRows(m);
    const row = Array.from(m.rows.values())[0];
    return {
      m,
      row,
      actions: terminalActions(row),
      meta: terminalMetadata(row),
      composer: terminalComposer(row),
      selectTerminal,
      sendTerminalMessage,
    };
  })()`, {
    draftEl: { value: 'follow up' },
    state: {
      tab: 'sessions',
      sessionTier: 'terminals',
      status: { state: 'connected' },
      workspacePending: false,
      workspaceTerminalsAvailable: true,
      workspaceTerminals: [chatTerm],
    },
    document: { hidden: false },
    Date,
    setTimeout: () => 0,
    clearTimeout: () => {},
    window: {
      orca: {
        plugin: {
          async request(name: string, input: Record<string, unknown>) {
            if (name === 'panel.sendAgentMessage') {
              sentCalls.push(input)
              return { accepted: true, requestId: 'req-1' }
            }
            if (name === 'panel.readAgentConversation') {
              return { available: true, sessionId: 'chat-1', entries: [{ role: 'assistant', text: 'Hello from chat' }] }
            }
            return { available: true, terminals: [chatTerm] }
          },
        },
      },
    },
  })

  assert.equal(api.row.agyFallback, false, 'chat antigravity session must not trigger CLI AGY hook fallback')
  assert.equal(api.row.piFallback, false)
  assert.match(api.meta, /Chat/)
  assert.equal(api.actions.includes('data-focus-terminal'), false, 'chat row must not render focus-terminal button')
  assert.equal(api.actions.includes('data-term-reply'), true, 'chat row should expose reply button')
  assert.match(api.composer, /data-term-send/)

  api.selectTerminal(api.row)
  api.m.drafts.set(api.row.key, 'follow up')
  await api.sendTerminalMessage(api.row)
  assert.equal(sentCalls.length, 1)
  assert.deepEqual(JSON.parse(JSON.stringify(sentCalls[0])), { scope: { workspaceId: 'ws', path: 'project' }, sessionId: 'chat-1', text: 'follow up' })
  assert.equal(api.m.drafts.has(api.row.key), false, 'draft should clear after accepted chat send')
  assert.match(api.m.deliveries.get(api.row.key).message, /Sent to Orca chat/)
})
