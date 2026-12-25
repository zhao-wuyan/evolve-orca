import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { assert, test } from 'orca/testing'
import {
  BridgeFrameAssembler,
  buildRemoteWatchdogScript,
  buildTerminalBridgeBootstrapCommand,
  classifyBackendError,
  encodeBridgeFrames,
  encodeTerminalBridgeBootstrapChunks,
  extractEndpointHost,
  getTerminalBridgeScriptArtifact,
  inferUnixUserFromPaths,
  isPrivateOrTailscaleHost,
  matchRemoteWorktree,
  parseRemoteSshTargetMap,
  parseSshConfig,
  parseWslUncPath,
  posixShellQuote,
  REMOTE_BRIDGE_DIR_NAME,
  REMOTE_BRIDGE_FILE_NAME,
  REMOTE_BRIDGE_META_FILE_NAME,
  REMOTE_BRIDGE_SCRIPT_VERSION,
  RemoteBackendError,
  resolveLocalClientIdentity,
  resolveSshTargetCandidates,
  spawnOrcaTerminalBridgeBackend,
  startHttpSseLoop,
} from './remote-transport'

test('parses SSH config, target map, private/virtual-LAN hosts, WSL UNC paths, and resolves SSH candidates in priority order', () => {
  const sshCfg = parseSshConfig(`
    # comment
    Host dev-linux
      HostName 10.0.0.2
      User devuser
      Port 2222
    Host *
      ServerAliveInterval 60
  `)
  assert.equal(sshCfg.length, 1)
  assert.equal(sshCfg[0]?.alias, 'dev-linux')
  assert.equal(sshCfg[0]?.hostName, '10.0.0.2')
  assert.equal(sshCfg[0]?.user, 'devuser')
  assert.equal(sshCfg[0]?.port, 2222)

  const targetMap = parseRemoteSshTargetMap(`
    # mapping
    remote-linux = ops@10.0.0.2
    10.0.0.3=admin@10.0.0.3
  `)
  assert.equal(targetMap.get('remote-linux'), 'ops@10.0.0.2')
  assert.equal(targetMap.get('10.0.0.3'), 'admin@10.0.0.3')

  const jsonMap = parseRemoteSshTargetMap('{"remote-linux":"devuser@10.0.0.2"}')
  assert.equal(jsonMap.get('remote-linux'), 'devuser@10.0.0.2')

  const candidates = resolveSshTargetCandidates({
    hostId: 'runtime:11111111-2222-3333-4444-555555555555',
    environmentId: '11111111-2222-3333-4444-555555555555',
    hostName: 'remote-linux',
    endpointHost: '10.0.0.2',
    sshTargetMap: targetMap,
    sshConfigEntries: sshCfg,
    inferredUser: 'devuser',
  })
  assert.deepEqual(candidates, [
    'ops@10.0.0.2',
    'dev-linux',
    'devuser@10.0.0.2',
    '10.0.0.2',
  ])

  assert.equal(extractEndpointHost([{ endpoint: 'ws://10.0.0.2:6768' }]), '10.0.0.2')
  assert.equal(isPrivateOrTailscaleHost('10.0.0.2'), true)
  assert.equal(isPrivateOrTailscaleHost('100.64.1.20'), true)
  assert.equal(isPrivateOrTailscaleHost('192.168.1.10'), true)
  assert.equal(isPrivateOrTailscaleHost('172.16.0.5'), true)
  assert.equal(isPrivateOrTailscaleHost('8.8.8.8'), false)
  assert.equal(isPrivateOrTailscaleHost('example.com'), false)

  assert.deepEqual(parseWslUncPath('\\\\wsl.localhost\\Ubuntu\\home\\dev\\proj'), {
    distro: 'Ubuntu',
    linuxPath: '/home/dev/proj',
  })
  assert.deepEqual(parseWslUncPath('\\\\wsl$\\Debian\\srv\\app'), {
    distro: 'Debian',
    linuxPath: '/srv/app',
  })
  assert.equal(parseWslUncPath('C:\\Users\\dev\\proj'), null)

  assert.equal(
    inferUnixUserFromPaths(['/srv/demo-repo', '/home/devuser/projects/test', '/home/devuser/.config']),
    'devuser',
  )
  assert.equal(posixShellQuote("a'b c"), `'a'\\''b c'`)
})

test('matchRemoteWorktree matches by exact ID, instance UUID, or displayName+branch with recency tie-break', () => {
  const rows = [
    {
      id: 'repo-001::/srv/demo-repo',
      instanceId: '11111111-2222-3333-4444-555555555556',
      identityKey: 'wt2:local:11111111-2222-3333-4444-555555555556',
      path: '/srv/demo-repo',
      branch: 'refs/heads/feat/sample-feature',
      displayName: 'feat/sample-feature',
      lastActivityAt: 200,
    },
    {
      id: 'old::/srv/old-repo',
      instanceId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      identityKey: 'wt2:local:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      path: '/srv/old-repo',
      branch: 'refs/heads/main',
      displayName: 'main',
      lastActivityAt: 100,
    },
  ]

  assert.equal(
    matchRemoteWorktree({ workspaceId: 'identity:wt2:local:11111111-2222-3333-4444-555555555556' }, rows)?.path,
    '/srv/demo-repo',
  )
  assert.equal(
    matchRemoteWorktree(
      { workspaceId: 'runtime:99999999-8888-7777-6666-555555555555|identity:wt2:local:11111111-2222-3333-4444-555555555556' },
      rows,
    )?.path,
    '/srv/demo-repo',
  )
  assert.equal(
    matchRemoteWorktree({ workspaceId: 'other-repo::/srv/demo-repo' }, rows)?.path,
    '/srv/demo-repo',
  )
  assert.equal(
    matchRemoteWorktree(
      { workspaceId: 'unmatched-id', displayName: 'feat/sample-feature', branch: 'feat/sample-feature' },
      rows,
    )?.path,
    '/srv/demo-repo',
  )
  assert.equal(
    matchRemoteWorktree(
      { workspaceId: 'folder:3f151152-a90e-4d5b-8734-0c9403ab2f5f', displayName: 'main', branch: '' },
      rows,
    ),
    null,
  )
})

test('BridgeFrameAssembler encodes short PTY-safe lines (<80 cols) and reassembles cleanly amid noisy output', () => {
  const payload = { ok: true, text: '你好世界 '.repeat(40), items: [1, 2, 3, 4] }
  const frames = encodeBridgeFrames('EVR', 'req_1', payload)
  assert.ok(frames.length > 3)
  for (const line of frames) {
    assert.ok(line.length <= 78, `frame line too long for 80-col PTY: ${line.length}`)
  }

  const assembler = new BridgeFrameAssembler()
  assert.deepEqual(assembler.feedLine('user@fedora:~$ noise prompt'), [])
  const collected: unknown[] = []
  for (const frame of frames) {
    const out = assembler.feedLine(`prefix-noise ${frame} suffix`)
    for (const item of out) collected.push(item)
  }
  assert.equal(collected.length, 1)
  assert.deepEqual((collected[0] as { payload: unknown }).payload, payload)
})

test('terminal bridge executes end-to-end: LAN handshake, token/IP hardening, loopback proxy, and Tier 3 frame RPC', async () => {
  const tmp = mkdtempSync(resolve(tmpdir(), 'evolve-bridge-test-'))
  const mockEvolveJs = resolve(tmp, 'mock-evolve.cjs')
  writeFileSync(
    mockEvolveJs,
    `
      const http = require('node:http');
      const args = process.argv.slice(2);
      if (args[0] === 'kb' && args[1] === 'ui') {
        const token = process.env.EVOLVE_PANEL_TOKEN || '';
        let selectedRoot = process.cwd();
        const srv = http.createServer((req, res) => {
          const host = String(req.headers.host || '');
          if (!/^127\\.0\\.0\\.1(?::\\d+)?$/i.test(host)) {
            res.writeHead(403); res.end('bad host'); return;
          }
          if (req.headers['x-evolve-token'] !== token) {
            res.writeHead(401); res.end('bad token'); return;
          }
          if (req.url === '/api/v1/health') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ version: '0.12.0-test', apiVersion: 1, capabilities: ['kb', 'triage'] }));
            return;
          }
          if (req.url === '/api/v1/workspaces/select' && req.method === 'POST') {
            let data = '';
            req.on('data', chunk => { data += chunk; });
            req.on('end', () => {
              const { root } = JSON.parse(data);
              if (!require('node:fs').existsSync(root)) { res.writeHead(404); res.end('{}'); return; }
              selectedRoot = root;
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ ok: true }));
            });
            return;
          }
          if (req.url === '/api/v1/overview') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ counts: { pending: 3 }, root: selectedRoot }));
            return;
          }
          res.writeHead(404); res.end('{}');
        });
        srv.listen(0, '127.0.0.1', () => {
          const port = srv.address().port;
          process.stdout.write(JSON.stringify({ url: 'http://127.0.0.1:' + port, root: process.cwd(), apiVersion: 1 }) + '\\n');
        });
      } else {
        process.stdout.write(JSON.stringify({ ok: true, args }) + '\\n');
      }
    `,
    'utf8',
  )
  writeFileSync(resolve(tmp, 'sample.txt'), 'hello remote file', 'utf8')
  const fakeRemoteHome = resolve(tmp, 'fake-home')
  const clientA = resolveLocalClientIdentity({
    clientId: 'laptop-alpha-11112222',
    hostname: 'laptop-alpha',
    platform: 'win32',
    arch: 'x64',
    pluginVersion: '0.6.1',
  })

  const bootstrapCmd = buildTerminalBridgeBootstrapCommand({
    root: tmp,
    remoteBin: `"${process.execPath}" "${mockEvolveJs}"`,
    enableLanRelay: true,
    bindHost: '127.0.0.1',
    client: clientA,
    idleTimeoutMs: 3000,
  })
  assert.ok(bootstrapCmd.length < 3200, `bootstrap command too long for PTY MAX_CANON: ${bootstrapCmd.length}`)
  const innerMatch = /^node -e "([^"]+)"$/.exec(bootstrapCmd)
  assert.ok(innerMatch, 'bootstrap command must be node -e "..." with no inner double quotes')
  assert.equal(/[!$`%\\]/.test(innerMatch![1]!), false, 'bootstrap command must avoid shell metacharacters')
  // Echoing the command line in a PTY must NOT trigger a premature EVB:BOOT frame match
  const echoCheck = new BridgeFrameAssembler()
  assert.deepEqual(echoCheck.feedLine(bootstrapCmd), [])

  // A PTY newline inside the end marker leaves the launcher waiting forever.
  const upload = 'EVBOOT_BEGIN:' + getTerminalBridgeScriptArtifact().compressedBase64
  const boundary = upload.length + 1
  const split = encodeTerminalBridgeBootstrapChunks(undefined, boundary)
  assert.ok(split.every(line => line.length <= boundary))
  assert.ok(split.join('\n').endsWith(':EVBOOT_END'))
  assert.equal(split.join(''), upload + ':EVBOOT_END')
  const chunks = encodeTerminalBridgeBootstrapChunks()
  assert.ok(chunks.length >= 2 && chunks.length <= 32, 'cold bootstrap must fit the bounded upload budget')
  for (const ch of chunks) {
    assert.ok(ch.length <= 2048, `bootstrap chunk too long: ${ch.length}`)
  }

  const child = spawn(process.execPath, ['-e', innerMatch![1]!], {
    cwd: tmp,
    env: { ...process.env, HOME: fakeRemoteHome, USERPROFILE: fakeRemoteHome },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  })

  try {
    const assembler = new BridgeFrameAssembler()
    const framesById = new Map<string, unknown>()
    const waiters = new Map<string, (val: unknown) => void>()
    let stdoutBuf = ''
    child.stdout?.on('data', (c: Buffer) => {
      stdoutBuf += c.toString('utf8')
      let idx = stdoutBuf.indexOf('\n')
      while (idx !== -1) {
        const line = stdoutBuf.slice(0, idx)
        stdoutBuf = stdoutBuf.slice(idx + 1)
        for (const f of assembler.feedLine(line)) {
          const key = `${f.prefix}:${f.id}`
          framesById.set(key, f.payload)
          const w = waiters.get(key)
          if (w) {
            waiters.delete(key)
            w(f.payload)
          }
        }
        idx = stdoutBuf.indexOf('\n')
      }
    })

    const waitForFrame = (key: string, timeoutMs = 8000): Promise<unknown> => {
      if (framesById.has(key)) return Promise.resolve(framesById.get(key))
      return new Promise((res, rej) => {
        const t = setTimeout(() => {
          waiters.delete(key)
          rej(new Error(`Timed out waiting for frame ${key}`))
        }, timeoutMs)
        waiters.set(key, (val) => {
          clearTimeout(t)
          res(val)
        })
      })
    }

    const bootFrame = (await waitForFrame('EVB:BOOT')) as { needScript?: number; clientId?: string }
    assert.equal(bootFrame.needScript, 1)
    assert.equal(bootFrame.clientId, clientA.clientId)
    for (const ch of chunks) {
      child.stdin?.write(`${ch}\n`)
    }

    const ready = (await waitForFrame('EVB:READY')) as {
      ok: boolean
      relayPort: number
      relayToken: string
      version: string
      bridgeCached?: boolean
      clientId?: string
    }
    assert.equal(ready.ok, true)
    assert.equal(ready.version, '0.12.0-test')
    assert.equal(ready.bridgeCached, false)
    assert.equal(ready.clientId, clientA.clientId)
    assert.ok(ready.relayPort > 0)
    assert.equal(ready.relayToken.length, 64)

    // Verify per-device persisted bridge script and client.json metadata under fakeRemoteHome
    const clientDir = resolve(fakeRemoteHome, '.evolve', REMOTE_BRIDGE_DIR_NAME, clientA.clientId)
    const persistedBridge = resolve(clientDir, REMOTE_BRIDGE_FILE_NAME)
    const persistedMeta = resolve(clientDir, REMOTE_BRIDGE_META_FILE_NAME)
    assert.equal(existsSync(persistedBridge), true)
    assert.equal(existsSync(persistedMeta), true)
    const artifact = getTerminalBridgeScriptArtifact()
    assert.ok(
      readFileSync(persistedBridge, 'utf8').startsWith(`// EVOLVE_BRIDGE_META:${REMOTE_BRIDGE_SCRIPT_VERSION}:${artifact.hash}\n`),
    )
    const metaJson = JSON.parse(readFileSync(persistedMeta, 'utf8')) as Record<string, unknown>
    assert.equal(metaJson.clientId, clientA.clientId)
    assert.equal(metaJson.hostname, 'laptop-alpha')
    assert.equal(metaJson.pluginVersion, '0.6.1')
    assert.equal(metaJson.scriptVersion, REMOTE_BRIDGE_SCRIPT_VERSION)
    assert.equal(metaJson.scriptHash, artifact.hash)

    const baseUrl = `http://127.0.0.1:${ready.relayPort}`
    // 1. Unauthorized client is rejected with 401
    const unauth = await fetch(`${baseUrl}/_bridge/ping`)
    assert.equal(unauth.status, 401)

    // 2. Authorized handshake succeeds
    const ping = await fetch(`${baseUrl}/_bridge/ping`, {
      headers: { 'X-Evolve-Relay-Token': ready.relayToken },
    })
    assert.equal(ping.status, 200)

    // 3. Reverse proxy rewrites Host & injects EVOLVE_PANEL_TOKEN to reach loopback evolve kb ui
    const ovRes = await fetch(`${baseUrl}/api/v1/overview`, {
      headers: { 'X-Evolve-Relay-Token': ready.relayToken },
    })
    assert.equal(ovRes.status, 200)
    const ovData = (await ovRes.json()) as { counts?: { pending?: number } }
    assert.equal(ovData.counts?.pending, 3)

    // 4. Sensitive config/apiKey routes are NOT exposed on LAN HTTP
    const noWriteKey = await fetch(`${baseUrl}/_bridge/write-api-key`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Evolve-Relay-Token': ready.relayToken },
      body: JSON.stringify({ scope: 'project', apiKey: 'sk-test' }),
    })
    assert.equal(noWriteKey.status, 404)

    const noReadCfg = await fetch(`${baseUrl}/_bridge/read-config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Evolve-Relay-Token': ready.relayToken },
      body: JSON.stringify({ root: tmp }),
    })
    assert.equal(noReadCfg.status, 404)

    // 5. Disallowed CLI subcommands are rejected on remote bridge
    const badCli = await fetch(`${baseUrl}/_bridge/cli`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Evolve-Relay-Token': ready.relayToken },
      body: JSON.stringify({ args: ['rm', '-rf', '/'] }),
    })
    const badCliJson = (await badCli.json()) as { exitCode: number; stderr: string }
    assert.equal(badCliJson.exitCode, 1)
    assert.match(badCliJson.stderr, /Disallowed/i)

    // 6. Tier 3 Frame RPC works for HTTP, writeApiKey (E2EE only), readFile, and shutdown
    const sendFrameRpc = async (id: string, payload: unknown) => {
      for (const f of encodeBridgeFrames('EVQ', id, payload)) {
        child.stdin?.write(`${f}\n`)
      }
      return waitForFrame(`EVR:${id}`)
    }
    const project = async (id: string, action: string, target: string) => {
      const reply = await sendFrameRpc(id, { type: 'integration', root: tmp, request: { action, target } }) as {
        ok: boolean; result: { installed?: boolean; install?: { installed: boolean }; piInstall?: { installed: boolean } }
      }
      assert.equal(reply.ok, true)
      return reply.result
    }
    const ignore = resolve(tmp, '.gitignore')
    writeFileSync(ignore, '# keep\r\nexisting/')
    for (const target of ['omp', 'pi', 'agy']) {
      assert.equal((await project('install' + target, 'install', target)).installed, true)
      assert.equal((await project('repeat' + target, 'install', target)).installed, true)
    }
    assert.equal(readFileSync(ignore, 'utf8'), '# keep\r\nexisting/\r\n.omp/extensions/evolve-studio-bridge.js\r\n.pi/extensions/evolve-studio-bridge.js\r\n.agents/evolve-studio-agy.cjs\r\n')
    const tools = await project('tools', 'sessions', 'omp')
    assert.equal(tools.install?.installed, true)
    assert.equal(tools.piInstall?.installed, true)
    assert.equal((await project('hooks', 'sessions', 'agy')).install?.installed, true)
    for (const target of ['omp', 'pi', 'agy']) assert.equal((await project('off' + target, 'uninstall', target)).installed, false)
    assert.equal((await project('offpi2', 'sessions', 'omp')).piInstall?.installed, false)
    assert.equal((await project('offagy2', 'sessions', 'agy')).install?.installed, false)

    const rpcOv = (await sendFrameRpc('t1', {
      type: 'http',
      method: 'GET',
      path: '/api/v1/overview',
      qs: '',
    })) as { ok: boolean; result: { status: number; data: { counts: { pending: number } } } }
    assert.equal(rpcOv.ok, true)
    assert.equal(rpcOv.result.status, 200)
    assert.equal(rpcOv.result.data.counts.pending, 3)

    const rpcWriteKey = (await sendFrameRpc('t2', {
      type: 'writeApiKey',
      root: tmp,
      scope: 'project',
      apiKey: 'sk-e2ee-secret',
    })) as { ok: boolean }
    assert.equal(rpcWriteKey.ok, true)
    const writtenCfg = JSON.parse(readFileSync(resolve(tmp, '.evolve', 'config.json'), 'utf8')) as { apiKey?: string }
    assert.equal(writtenCfg.apiKey, 'sk-e2ee-secret')

    const rpcReadFile = (await sendFrameRpc('t3', {
      type: 'readFile',
      root: tmp,
      relPath: 'sample.txt',
    })) as { ok: boolean; result: { found: boolean; content: string } }
    assert.equal(rpcReadFile.ok, true)
    assert.equal(rpcReadFile.result.found, true)
    assert.equal(rpcReadFile.result.content, 'hello remote file')

    // Path traversal is blocked
    const rpcTraversal = (await sendFrameRpc('t4', {
      type: 'readFile',
      root: tmp,
      relPath: '../outside.txt',
    })) as { ok: boolean; result: { found: boolean } }
    assert.equal(rpcTraversal.result.found, false)

    // Drive the real LAN client against this bridge. No terminal reads or
    // writes should be needed after the initial handshake, including on errors.
    const terminalOps: string[] = []
    let delivered = false
    let launches = 0
    let closed = 0
    const connect = (root = tmp) => spawnOrcaTerminalBridgeBackend({
      environmentId: 'env-lan', hostKey: 'env:env-lan', root, remoteEndpointHost: '127.0.0.1',
      runOrcaCli: async args => {
        const op = args[1]
        if (op === 'create') launches++
        if (op === 'close') {
          assert.equal(args[args.indexOf('--terminal') + 1], 'lan_test')
          assert.ok(args.includes('--tab'))
          closed++
          // Wait for the actual launcher to exit before allowing the second lease check.
          if (child.exitCode === null && !child.signalCode) await new Promise<void>((done, reject) => {
            const timer = setTimeout(() => reject(new Error('launcher remained alive')), 3000)
            child.once('exit', () => { clearTimeout(timer); done() })
          })
        }
        if (op === 'read' && !delivered) {
          delivered = true
          const tail = encodeBridgeFrames('EVB', 'READY', ready)
          return { exitCode: 0, stdout: JSON.stringify({ ok: true, result: { terminal: { status: 'running', tail } } }), stderr: '' }
        }
        if (op !== 'create' && op !== 'close') {
          terminalOps.push(op)
          throw new Error('Unexpected terminal traffic')
        }
        return { exitCode: 0, stdout: JSON.stringify({ ok: true, result: { terminal: { handle: 'lan_test' } } }), stderr: '' }
      },
    })
    const lan = await connect()
    try {
      assert.equal(closed, 1)
      assert.equal(child.exitCode, 0)
      assert.equal(await lan.checkAlive(), true)
      const config = await lan.readConfig(tmp)
      assert.equal(config.project.apiKey, writtenCfg.apiKey)
      assert.equal(lan.transport, 'lan-relay')
      const on = await lan.remoteIntegration({ action: 'install', target: 'pi' })
      assert.ok('installed' in on && on.installed)
      const [tools, hooks] = await Promise.all([
        lan.remoteIntegration({ action: 'sessions', target: 'omp' }),
        lan.remoteIntegration({ action: 'sessions', target: 'agy' }),
      ])
      assert.ok('supported' in tools && tools.piInstall?.installed && !tools.install?.installed)
      assert.ok('install' in hooks && hooks.install?.installed === false)
      const off = await lan.remoteIntegration({ action: 'uninstall', target: 'pi' })
      assert.ok('installed' in off && !off.installed && !off.error)
      assert.deepEqual(terminalOps, [])
    } finally { await lan.stop() }
    const other = mkdtempSync(resolve(tmp, 'second-'))
    const missing = resolve(tmp, 'missing-project')
    const overviewRoot = async (client: typeof lan) => {
      const response = await client.request({
        method: 'GET', path: '/api/v1/overview', queryString: '', signal: AbortSignal.timeout(3000), timeoutMs: 3000,
      })
      assert.equal(response.status, 200)
      return (response.data as { root: string }).root
    }
    const second = await connect(other)
    try {
      assert.equal(second.url, lan.url)
      assert.equal(second.root, other)
      assert.equal(await overviewRoot(second), other)
      const installed = await second.remoteIntegration({ action: 'install', target: 'pi' })
      assert.ok('installed' in installed && installed.installed)
      await assert.rejects(second.selectWorkspace(missing), /workspace selection failed/i)
      assert.equal(second.root, other)
      assert.equal(await overviewRoot(second), other)
    } finally { await second.stop() }
    await assert.rejects(connect(missing), /workspace selection failed/i)
    const resumed = await connect()
    try {
      assert.equal(await overviewRoot(resumed), tmp)
      assert.equal(await resumed.checkAlive(), true)
      assert.equal(resumed.url, lan.url)
      assert.equal(launches, 1)
      assert.equal(closed, 1)
      const tools = await resumed.remoteIntegration({ action: 'sessions', target: 'omp' })
      assert.ok('supported' in tools && tools.piInstall?.installed === false)
      assert.deepEqual(terminalOps, [])
    } finally { await resumed.stop() }

    // An idle TCP connection must not keep the relay alive without lease renewals.
    await new Promise<void>((done, reject) => {
      const socket = createConnection(ready.relayPort, '127.0.0.1')
      const deadline = setTimeout(() => {
        reject(new Error('Background relay did not expire'))
        socket.destroy()
      }, 8000)
      socket.once('error', (err: NodeJS.ErrnoException) => {
        if (err.code !== 'ECONNRESET') reject(err)
      })
      socket.once('close', () => { clearTimeout(deadline); done() })
    })
    await new Promise<void>((done, reject) => {
      const probe = createConnection(ready.relayPort, '127.0.0.1')
      probe.once('connect', () => {
        probe.destroy()
        reject(new Error('Expired relay still accepts connections'))
      })
      probe.once('error', (err: NodeJS.ErrnoException) => {
        if (err.code === 'ECONNREFUSED') done()
        else reject(err)
      })
    })
  } finally {
    try {
      child.kill()
    } catch {
      // ignore
    }
    try {
      if (existsSync(tmp)) {
        rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 })
      }
    } catch {
      // ignore transient Windows directory lock on temp cleanup
    }
  }
})

test('remote watchdog passes EVOLVE_PANEL_TOKEN via stdin (never argv) and exits cleanly on stdin EOF', async () => {
  const tmp = mkdtempSync(resolve(tmpdir(), 'evolve-watchdog-test-'))
  const mockCli = resolve(tmp, 'mock-evolve.cjs')
  writeFileSync(
    mockCli,
    `
      process.stdout.write(JSON.stringify({ url: 'http://127.0.0.1:12345', tokenLen: (process.env.EVOLVE_PANEL_TOKEN || '').length }) + '\\n');
      setInterval(() => {}, 10000);
    `,
    'utf8',
  )
  const script = buildRemoteWatchdogScript(tmp, `"${process.execPath}" "${mockCli}"`)
  assert.ok(!script.includes('secret-tok-123'))
  const child = spawn(process.execPath, ['-e', script], {
    cwd: tmp,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  })
  try {
    child.stdin?.write('a'.repeat(48) + '\n')
    const line = await new Promise<string>((res, rej) => {
      let buf = ''
      const t = setTimeout(() => rej(new Error('Watchdog stdout timeout')), 5000)
      child.stdout?.on('data', (c: Buffer) => {
        buf += c.toString('utf8')
        const idx = buf.indexOf('\n')
        if (idx !== -1) {
          clearTimeout(t)
          res(buf.slice(0, idx))
        }
      })
    })
    const parsed = JSON.parse(line) as { tokenLen: number }
    assert.equal(parsed.tokenLen, 48)

    // Closing stdin triggers EOF watchdog -> child exits cleanly without orphan
    const exitCode = await new Promise<number | null>((res, rej) => {
      const t = setTimeout(() => rej(new Error('Watchdog did not exit on stdin EOF')), 4000)
      child.once('exit', (code) => {
        clearTimeout(t)
        res(code)
      })
      child.stdin?.end()
    })
    assert.ok(exitCode !== undefined)
  } finally {
    try {
      child.kill()
    } catch {
      // ignore
    }
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('a closed Orca terminal fails pending requests and a new connection can use the cached bridge', async () => {
  let creates = 0
  let closed = false
  let response: string[] = []
  const connect = () => spawnOrcaTerminalBridgeBackend({
    environmentId: '11111111-2222-3333-4444-555555555555', hostKey: 'env:test', root: '/srv/project',
    runOrcaCli: async args => {
      const ok = (terminal = {}) => ({ exitCode: 0, stderr: '', stdout: JSON.stringify({ ok: true, result: { terminal } }) })
      if (args[1] === 'create') {
        creates++
        response = encodeBridgeFrames('EVB', 'READY', { ok: true, root: '/srv/project', relayPort: 0, bridgeCached: true })
        return ok({ handle: 'bridge_' + creates })
      }
      if (args[1] === 'read') {
        if (closed) return { exitCode: 1, stdout: JSON.stringify({ ok: false, error: { code: 'terminal_not_found' } }), stderr: '' }
        return ok({ status: 'running', tail: response.splice(0), limited: false })
      }
      if (args[1] === 'send') {
        const id = args[args.indexOf('--text') + 1].split(':')[1]
        response = encodeBridgeFrames('EVR', id, { ok: true, result: { alive: true } })
      }
      return ok()
    },
  })
  const first = await connect()
  const exits: string[] = []
  first.onUnexpectedExit(reason => exits.push(reason))
  closed = true
  assert.equal(await first.checkAlive(), false)
  assert.equal(exits.length, 1)
  assert.equal(creates, 1)
  closed = false
  const second = await connect()
  try {
    assert.equal(await second.checkAlive(), true)
    assert.equal(creates, 2)
  } finally { await second.stop() }
})

test('spawnOrcaTerminalBridgeBackend handles string cursors from orca terminal read and cleans up tab on stop', async () => {
  const sentTexts: string[] = []
  const seenCursors: Array<string | null> = []
  let closedWithTab = false
  let readCall = 0
  let deliveredBoot = false
  let deliveredReady = false

  const client = await spawnOrcaTerminalBridgeBackend({
    environmentId: '11111111-2222-3333-4444-555555555555',
    hostKey: 'env:11111111-2222-3333-4444-555555555555',
    root: '/srv/demo-repo',
    remoteEndpointHost: null,
    runOrcaCli: async (cliArgs) => {
      if (cliArgs[0] === 'terminal' && cliArgs[1] === 'create') {
        const cmdIdx = cliArgs.indexOf('--command')
        const cmd = cmdIdx >= 0 ? cliArgs[cmdIdx + 1] ?? '' : ''
        assert.ok(cmd.length < 3200, `terminal create --command must be PTY-safe bootstrap, got ${cmd.length}`)
        return {
          exitCode: 0,
          stdout: JSON.stringify({ ok: true, result: { terminal: { handle: 'term_mock_1' } } }),
          stderr: '',
        }
      }
      if (cliArgs[0] === 'terminal' && cliArgs[1] === 'send') {
        const txtIdx = cliArgs.indexOf('--text')
        const txt = txtIdx >= 0 ? cliArgs[txtIdx + 1] ?? '' : ''
        sentTexts.push(txt)
        return { exitCode: 0, stdout: JSON.stringify({ ok: true }), stderr: '' }
      }
      if (cliArgs[0] === 'terminal' && cliArgs[1] === 'read') {
        readCall += 1
        const curIdx = cliArgs.indexOf('--cursor')
        const reqCursor = curIdx >= 0 ? (cliArgs[curIdx + 1] ?? null) : null
        seenCursors.push(reqCursor)
        const lines: string[] = []
        if (!deliveredBoot) {
          deliveredBoot = true
          lines.push('EVB:BOOT:1:1:e30=')
        } else if (!deliveredReady && sentTexts.some((t) => t.includes(':EVBOOT_END'))) {
          deliveredReady = true
          lines.push(
            ...encodeBridgeFrames('EVB', 'READY', {
              ok: true,
              relayPort: 0,
              relayToken: '',
              version: '0.12.0-mock',
              apiVersion: 1,
              capabilities: ['kb'],
              root: '/srv/demo-repo',
              platform: 'linux',
            }),
          )
        }
        const nextCur = String(100 + readCall * 10)
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            ok: true,
            result: {
              terminal: {
                handle: 'term_mock_1',
                status: 'running',
                tail: lines,
                limited: false,
                nextCursor: nextCur,
                latestCursor: nextCur,
              },
            },
          }),
          stderr: '',
        }
      }
      if (cliArgs[0] === 'terminal' && cliArgs[1] === 'close') {
        closedWithTab = cliArgs.includes('--tab')
        return { exitCode: 0, stdout: JSON.stringify({ ok: true }), stderr: '' }
      }
      return { exitCode: 1, stdout: '', stderr: 'unexpected cli call' }
    },
  })

  assert.equal(client.transport, 'terminal-relay')
  assert.equal(client.version, '0.12.0-mock')
  assert.ok(seenCursors.includes('110'), `string nextCursor should advance on subsequent reads, saw: ${JSON.stringify(seenCursors)}`)
  assert.ok(sentTexts.some((t) => t.startsWith('EVBOOT_BEGIN:')))
  assert.ok(sentTexts.some((t) => t.endsWith(':EVBOOT_END')))
  await client.stop()
  assert.equal(closedWithTab, true)
})

test('remote bridge persists per client device, reuses matching version without upload, updates outdated version, and classifies missing evolve CLI', async () => {
  const tmp = mkdtempSync(resolve(tmpdir(), 'evolve-bridge-persist-'))
  const fakeHome = resolve(tmp, 'remote-home')
  const mockEvolveJs = resolve(tmp, 'mock-evolve.cjs')
  writeFileSync(
    mockEvolveJs,
    `
      const http = require('node:http');
      const token = process.env.EVOLVE_PANEL_TOKEN || '';
      const srv = http.createServer((req, res) => {
        if (req.headers['x-evolve-token'] !== token) { res.writeHead(401); res.end('no'); return; }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ version: '0.12.1-test', apiVersion: 1, capabilities: ['kb'] }));
      });
      srv.listen(0, '127.0.0.1', () => {
        process.stdout.write(JSON.stringify({ url: 'http://127.0.0.1:' + srv.address().port, root: process.cwd(), apiVersion: 1 }) + '\\n');
      });
    `,
    'utf8',
  )

  const runBootstrap = async (opts: {
    clientId: string
    hostname: string
    pluginVersion: string
    remoteBin: string
    expectUpload: boolean
    expectErr?: boolean
  }) => {
    const cmd = buildTerminalBridgeBootstrapCommand({
      root: tmp,
      remoteBin: opts.remoteBin,
      enableLanRelay: false,
      client: {
        clientId: opts.clientId,
        hostname: opts.hostname,
        platform: 'linux',
        arch: 'x64',
        pluginVersion: opts.pluginVersion,
      },
    })
    const code = /^node -e "([^"]+)"$/.exec(cmd)![1]!
    const child = spawn(process.execPath, ['-e', code], {
      cwd: tmp,
      env: { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    try {
      const assembler = new BridgeFrameAssembler()
      const frames = new Map<string, unknown>()
      const waiters = new Map<string, (v: unknown) => void>()
      let buf = ''
      child.stdout?.on('data', (c: Buffer) => {
        buf += c.toString('utf8')
        let i = buf.indexOf('\n')
        while (i !== -1) {
          const line = buf.slice(0, i)
          buf = buf.slice(i + 1)
          for (const f of assembler.feedLine(line)) {
            const k = `${f.prefix}:${f.id}`
            frames.set(k, f.payload)
            const w = waiters.get(k)
            if (w) {
              waiters.delete(k)
              w(f.payload)
            }
          }
          i = buf.indexOf('\n')
        }
      })
      const waitFrame = (k: string) =>
        frames.has(k)
          ? Promise.resolve(frames.get(k))
          : new Promise((res, rej) => {
              const t = setTimeout(() => rej(new Error(`Timeout waiting for ${k}`)), 8000)
              waiters.set(k, (v) => {
                clearTimeout(t)
                res(v)
              })
            })

      const boot = (await waitFrame('EVB:BOOT')) as { needScript: number; cur: string; clientId: string }
      assert.equal(boot.clientId, opts.clientId)
      assert.equal(boot.needScript, opts.expectUpload ? 1 : 0)
      if (opts.expectUpload) {
        for (const ch of encodeTerminalBridgeBootstrapChunks()) {
          child.stdin?.write(`${ch}\n`)
        }
      }
      if (opts.expectErr) {
        const errFrame = (await waitFrame('EVB:ERR')) as { code?: string; error?: string; bin?: string }
        return { boot, err: errFrame }
      }
      const ready = (await waitFrame('EVB:READY')) as { ok: boolean; bridgeCached: boolean; clientId: string }
      for (const f of encodeBridgeFrames('EVQ', 's1', { type: 'shutdown' })) {
        child.stdin?.write(`${f}\n`)
      }
      await new Promise<void>((r) => {
        if (child.exitCode !== null) return r()
        const t = setTimeout(r, 1200)
        child.once('exit', () => {
          clearTimeout(t)
          r()
        })
      })
      return { boot, ready }
    } finally {
      try {
        child.kill()
      } catch {
        // ignore
      }
    }
  }

  try {
    const validBin = `"${process.execPath}" "${mockEvolveJs}"`
    // 1. Device A cold start -> uploads & persists under client-a
    const r1 = await runBootstrap({
      clientId: 'dev-a-11111111',
      hostname: 'dev-a',
      pluginVersion: '0.6.1',
      remoteBin: validBin,
      expectUpload: true,
    })
    assert.equal(r1.ready?.bridgeCached, false)

    // 2. Device A reconnect -> cache HIT (needScript === 0, zero upload)
    const r2 = await runBootstrap({
      clientId: 'dev-a-11111111',
      hostname: 'dev-a',
      pluginVersion: '0.6.1',
      remoteBin: validBin,
      expectUpload: false,
    })
    assert.equal(r2.ready?.bridgeCached, true)

    // 3. Device B connects to same remote host -> isolated partition, does not clobber Device A
    const r3 = await runBootstrap({
      clientId: 'dev-b-22222222',
      hostname: 'dev-b',
      pluginVersion: '0.6.2',
      remoteBin: validBin,
      expectUpload: true,
    })
    assert.equal(r3.ready?.bridgeCached, false)
    const metaA = JSON.parse(
      readFileSync(resolve(fakeHome, '.evolve', REMOTE_BRIDGE_DIR_NAME, 'dev-a-11111111', REMOTE_BRIDGE_META_FILE_NAME), 'utf8'),
    ) as { hostname: string; pluginVersion: string }
    const metaB = JSON.parse(
      readFileSync(resolve(fakeHome, '.evolve', REMOTE_BRIDGE_DIR_NAME, 'dev-b-22222222', REMOTE_BRIDGE_META_FILE_NAME), 'utf8'),
    ) as { hostname: string; pluginVersion: string }
    assert.equal(metaA.hostname, 'dev-a')
    assert.equal(metaA.pluginVersion, '0.6.1')
    assert.equal(metaB.hostname, 'dev-b')
    assert.equal(metaB.pluginVersion, '0.6.2')

    // 4. Outdated bridge script on Device A triggers automatic re-upload & overwrite
    const bridgePathA = resolve(fakeHome, '.evolve', REMOTE_BRIDGE_DIR_NAME, 'dev-a-11111111', REMOTE_BRIDGE_FILE_NAME)
    writeFileSync(bridgePathA, '// EVOLVE_BRIDGE_META:0:deadbeef0000\nmodule.exports=()=>{};\n', 'utf8')
    const r4 = await runBootstrap({
      clientId: 'dev-a-11111111',
      hostname: 'dev-a',
      pluginVersion: '0.6.1',
      remoteBin: validBin,
      expectUpload: true,
    })
    assert.equal(r4.boot.cur, '0:deadbeef0000')
    assert.equal(r4.ready?.bridgeCached, false)
    assert.ok(readFileSync(bridgePathA, 'utf8').startsWith(`// EVOLVE_BRIDGE_META:${REMOTE_BRIDGE_SCRIPT_VERSION}:`))

    // 5. Missing evolve CLI on remote host emits structured evolve_missing error
    const r5 = await runBootstrap({
      clientId: 'dev-a-11111111',
      hostname: 'dev-a',
      pluginVersion: '0.6.1',
      remoteBin: 'definitely-nonexistent-evolve-bin-xyz',
      expectUpload: false,
      expectErr: true,
    })
    assert.equal(r5.err?.code, 'evolve_missing')
    assert.equal(r5.err?.bin, 'definitely-nonexistent-evolve-bin-xyz')
  } finally {
    try {
      rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 })
    } catch {
      // ignore
    }
  }
})

test('cached Windows bridge can report BOOT and READY together before the first project read', async () => {
  const root = 'C:/Projects/demo'
  const nativeRoot = String.raw`C:\Projects\demo`
  const boot = encodeBridgeFrames('EVB', 'BOOT', { needScript: 0 })
  const ready = encodeBridgeFrames('EVB', 'READY', { ok: true, root: nativeRoot, platform: 'win32', bridgeCached: true })
  let pending = [...boot, ...ready]
  const client = await spawnOrcaTerminalBridgeBackend({
    environmentId: 'env-batch', hostKey: 'env:env-batch', root,
    runOrcaCli: async args => {
      const terminal = { handle: 'term_batch', status: 'running', tail: [] as string[] }
      if (args[1] === 'send') {
        const frame = new BridgeFrameAssembler().feedLine(args[args.indexOf('--text') + 1]!)[0]!
        const body = frame.payload as { type: string; root: string; request: { target: string } }
        assert.equal(body.type, 'integration')
        assert.equal(body.root, nativeRoot)
        const result = body.request.target === 'agy'
          ? { install: { installed: true }, sessions: [] }
          : { supported: true, install: { installed: false }, piInstall: { installed: true }, sessions: [] }
        pending.push(...encodeBridgeFrames('EVR', frame.id, { ok: true, result }))
      }
      if (args[1] === 'read') {
        assert.ok(pending.length, 'terminal cursor already passed the startup frames')
        terminal.tail = pending
        pending = []
      }
      return { exitCode: 0, stdout: JSON.stringify({ ok: true, result: { terminal } }), stderr: '' }
    },
  })
  try {
    const [tools, agy] = await Promise.all([
      client.remoteIntegration({ action: 'sessions', target: 'omp' }),
      client.remoteIntegration({ action: 'sessions', target: 'agy' }),
    ])
    assert.ok('supported' in tools && tools.supported && tools.install?.installed === false && tools.piInstall?.installed)
    assert.ok('install' in agy && agy.install?.installed)
  } finally { await client.stop() }
})

test('spawnOrcaTerminalBridgeBackend skips upload on cache HIT and throws typed RemoteBackendError on evolve_missing', async () => {
  const sendCalls: string[] = []
  let readIdx = 0
  const client = await spawnOrcaTerminalBridgeBackend({
    environmentId: 'env-cache-hit',
    hostKey: 'env:env-cache-hit',
    root: '/srv/demo',
    remoteEndpointHost: null,
    runOrcaCli: async (cliArgs) => {
      if (cliArgs[0] === 'terminal' && cliArgs[1] === 'create') {
        return { exitCode: 0, stdout: JSON.stringify({ ok: true, result: { terminal: { handle: 'term_hit' } } }), stderr: '' }
      }
      if (cliArgs[0] === 'terminal' && cliArgs[1] === 'send') {
        sendCalls.push(cliArgs.join(' '))
        return { exitCode: 0, stdout: JSON.stringify({ ok: true }), stderr: '' }
      }
      if (cliArgs[0] === 'terminal' && cliArgs[1] === 'read') {
        readIdx += 1
        const lines = readIdx === 1
          ? encodeBridgeFrames('EVB', 'BOOT', { needScript: 0, cur: '1:abcdef012345', clientId: 'test-client' })
          : encodeBridgeFrames('EVB', 'READY', {
              ok: true,
              relayPort: 0,
              relayToken: '',
              version: '0.12.0',
              apiVersion: 1,
              capabilities: ['kb'],
              root: '/srv/demo',
              platform: 'linux',
              bridgeCached: true,
            })
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            ok: true,
            result: { terminal: { handle: 'term_hit', status: 'running', tail: lines, limited: false, nextCursor: String(readIdx), latestCursor: String(readIdx) } },
          }),
          stderr: '',
        }
      }
      if (cliArgs[0] === 'terminal' && cliArgs[1] === 'close') {
        return { exitCode: 0, stdout: JSON.stringify({ ok: true }), stderr: '' }
      }
      return { exitCode: 1, stdout: '', stderr: 'unexpected' }
    },
  })
  assert.equal(sendCalls.length, 0, 'cache HIT must not issue any terminal send upload calls')
  assert.equal(client.bridgeCached, true)
  await client.stop()

  // Missing evolve error frame propagates as typed RemoteBackendError('evolve_missing')
  let caught: unknown = null
  try {
    await spawnOrcaTerminalBridgeBackend({
      environmentId: 'env-missing-cli',
      hostKey: 'env:env-missing-cli',
      root: '/srv/demo',
      remoteEndpointHost: null,
      runOrcaCli: async (cliArgs) => {
        if (cliArgs[0] === 'terminal' && cliArgs[1] === 'create') {
          return { exitCode: 0, stdout: JSON.stringify({ ok: true, result: { terminal: { handle: 'term_err' } } }), stderr: '' }
        }
        if (cliArgs[0] === 'terminal' && cliArgs[1] === 'read') {
          assert.ok(!cliArgs.includes('--cursor'), 'startup error must be handled in the first read')
          const lines = [
            ...encodeBridgeFrames('EVB', 'BOOT', { needScript: 0, cur: '1:abcdef012345', clientId: 'test-client' }),
            ...encodeBridgeFrames('EVB', 'ERR', { code: 'evolve_missing', bin: 'evolve', error: 'Command "evolve" not found (ENOENT)' }),
          ]
          return {
            exitCode: 0,
            stdout: JSON.stringify({
              ok: true,
              result: { terminal: { handle: 'term_err', status: 'running', tail: lines, limited: false, nextCursor: '1', latestCursor: '1' } },
            }),
            stderr: '',
          }
        }
        return { exitCode: 0, stdout: JSON.stringify({ ok: true }), stderr: '' }
      },
    })
  } catch (err) {
    caught = err
  }
  assert.ok(caught instanceof RemoteBackendError)
  assert.equal((caught as RemoteBackendError).code, 'evolve_missing')
  assert.equal((caught as RemoteBackendError).bin, 'evolve')

  // Error classifier smoke checks
  assert.equal(classifyBackendError(new Error('sh: node: command not found')).code, 'node_missing')
  assert.equal(classifyBackendError(new Error('EVOLVE_ERR_CODE:evolve_missing:spawn evolve ENOENT')).code, 'evolve_missing')
  assert.equal(classifyBackendError(new Error('Health check returned HTTP 401')).code, 'cli_outdated')
  assert.equal(classifyBackendError(new Error('Permission denied (publickey)')).code, 'ssh_failed')
  assert.equal(classifyBackendError(new Error('Failed to create remote bridge terminal')).code, 'host_unreachable')
  assert.equal(classifyBackendError(new Error('Remote workspace selection failed (400): Directory is not an Evolve/Git workspace: /tmp/bot')).code, 'workspace_uninitialized')
})

test('startHttpSseLoop reconnects with backoff after transient drop, emits sse-reconnect mutation, and stops on 401', async () => {
  const received: Array<{ event: string; data: unknown }> = []
  let calls = 0
  const makeStream = (chunks: string[]) =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        const enc = new TextEncoder()
        for (const chunk of chunks) controller.enqueue(enc.encode(chunk))
        controller.close()
      },
    })

  let releaseFinalStream: (() => void) | null = null
  const stop = startHttpSseLoop(
    'http://127.0.0.1:1/api/v1/events?token=test',
    {},
    (event, data) => {
      received.push({ event, data })
    },
    {
      baseReconnectMs: 15,
      maxReconnectMs: 40,
      fetchImpl: (async (_input: unknown, init?: RequestInit) => {
        calls += 1
        if (calls === 1) {
          return new Response(makeStream(['event: mutation\ndata: {"path":"/api/v1/sessions/external"}\n\n']), { status: 200 })
        }
        if (calls === 2) {
          throw new Error('ECONNRESET')
        }
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            const enc = new TextEncoder()
            controller.enqueue(enc.encode('event: mutation\ndata: {"path":"/api/v1/kb/external"}\n\n'))
            releaseFinalStream = () => {
              try {
                controller.close()
              } catch {
                // ignore
              }
            }
            init?.signal?.addEventListener('abort', () => {
              try {
                controller.close()
              } catch {
                // ignore
              }
            })
          },
        })
        return new Response(stream, { status: 200 })
      }) as typeof fetch,
    },
  )

  const deadline = Date.now() + 2000
  while (received.length < 3 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 15))
  }
  stop()
  releaseFinalStream?.()

  assert.equal(calls, 3, 'should retry after initial stream close and transient network error')
  assert.deepEqual(received, [
    { event: 'mutation', data: { path: '/api/v1/sessions/external' } },
    { event: 'mutation', data: { source: 'sse-reconnect' } },
    { event: 'mutation', data: { path: '/api/v1/kb/external' } },
  ])

  // 401 auth rejection must stop retrying immediately
  let authCalls = 0
  const stopAuth = startHttpSseLoop(
    'http://127.0.0.1:1/api/v1/events?token=bad',
    {},
    () => {},
    {
      baseReconnectMs: 15,
      maxReconnectMs: 30,
      fetchImpl: (async () => {
        authCalls += 1
        return new Response('Unauthorized', { status: 401 })
      }) as typeof fetch,
    },
  )
  await new Promise((r) => setTimeout(r, 80))
  stopAuth()
  assert.equal(authCalls, 1, '401 response must not trigger reconnect loop')
})
