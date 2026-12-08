import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { assert, test } from 'orca/testing'
import {
  BridgeFrameAssembler,
  buildRemoteWatchdogScript,
  buildTerminalBridgeBootstrapCommand,
  buildTerminalBridgeLaunchCommand,
  encodeBridgeFrames,
  encodeTerminalBridgeBootstrapChunks,
  extractEndpointHost,
  inferUnixUserFromPaths,
  isPrivateOrTailscaleHost,
  matchRemoteWorktree,
  parseRemoteSshTargetMap,
  parseSshConfig,
  parseWslUncPath,
  posixShellQuote,
  resolveSshTargetCandidates,
  spawnOrcaTerminalBridgeBackend,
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
          if (req.url === '/api/v1/overview') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ counts: { pending: 3 }, root: process.cwd() }));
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

  const bootstrapCmd = buildTerminalBridgeBootstrapCommand()
  assert.ok(bootstrapCmd.length < 700, `bootstrap command too long for PTY: ${bootstrapCmd.length}`)
  const innerMatch = /^node -e "([^"]+)"$/.exec(bootstrapCmd)
  assert.ok(innerMatch, 'bootstrap command must be node -e "..." with no inner double quotes')
  assert.equal(/[!$`%\\]/.test(innerMatch![1]!), false, 'bootstrap command must avoid shell metacharacters')
  // Echoing the command line in a PTY must NOT trigger a premature EVB:BOOT frame match
  const echoCheck = new BridgeFrameAssembler()
  assert.deepEqual(echoCheck.feedLine(bootstrapCmd), [])

  const launchCmd = buildTerminalBridgeLaunchCommand({
    root: tmp,
    remoteBin: `"${process.execPath}" "${mockEvolveJs}"`,
    enableLanRelay: true,
    bindHost: '127.0.0.1',
  })
  assert.ok(launchCmd.length < 8192, `compressed launch command should stay compact: ${launchCmd.length}`)

  const chunks = encodeTerminalBridgeBootstrapChunks({
    root: tmp,
    remoteBin: `"${process.execPath}" "${mockEvolveJs}"`,
    enableLanRelay: true,
    bindHost: '127.0.0.1',
  })
  assert.ok(chunks.length >= 2 && chunks.length <= 6)
  for (const ch of chunks) {
    assert.ok(ch.length <= 2048, `bootstrap chunk too long: ${ch.length}`)
  }

  const child = spawn(process.execPath, ['-e', innerMatch![1]!], {
    cwd: tmp,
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

    await waitForFrame('EVB:BOOT')
    for (const ch of chunks) {
      child.stdin?.write(`${ch}\n`)
    }

    const ready = (await waitForFrame('EVB:READY')) as {
      ok: boolean
      relayPort: number
      relayToken: string
      version: string
    }
    assert.equal(ready.ok, true)
    assert.equal(ready.version, '0.12.0-test')
    assert.ok(ready.relayPort > 0)
    assert.equal(ready.relayToken.length, 64)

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

    await sendFrameRpc('t5', { type: 'shutdown' })
    await new Promise<void>((res) => {
      if (child.exitCode !== null) {
        res()
        return
      }
      const t = setTimeout(res, 1500)
      child.once('exit', () => {
        clearTimeout(t)
        res()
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
        assert.ok(cmd.length < 700, 'terminal create --command must be short PTY-safe bootstrap')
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
