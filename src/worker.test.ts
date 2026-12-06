import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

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
