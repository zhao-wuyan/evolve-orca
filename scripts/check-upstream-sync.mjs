#!/usr/bin/env node
/**
 * Deterministic upstream contract drift detector for `evolve-orca` vs `self-evolving-workflow`.
 *
 * Compares:
 *   1. Upstream git commits since `scripts/upstream-baseline.json` touching plugin-relevant files
 *   2. HTTP `/api/v1/*` routes registered in upstream `src/panel/http-server.ts` vs used in `evolve-orca`
 *   3. Key backend enum unions (`ReminderKind`, `candidate_kind`) vs `src/panel/core/i18n.js`
 *   4. Allowlisted CLI actions in `src/worker.ts` vs upstream `src/cli/`
 *
 * Usage:
 *   node scripts/check-upstream-sync.mjs [--upstream <dir>] [--json] [--strict] [--update-baseline]
 */

import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(__dirname, '..')
const BASELINE_PATH = resolve(REPO_ROOT, 'scripts/upstream-baseline.json')

function parseArgs(argv) {
  const opts = { upstream: null, json: false, strict: false, updateBaseline: false }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--json') opts.json = true
    else if (a === '--strict') opts.strict = true
    else if (a === '--update-baseline') opts.updateBaseline = true
    else if (a === '--upstream' && argv[i + 1]) {
      opts.upstream = argv[++i]
    } else if (a.startsWith('--upstream=')) {
      opts.upstream = a.slice('--upstream='.length)
    }
  }
  return opts
}

function resolveUpstreamDir(explicitDir) {
  const candidates = [
    explicitDir,
    process.env.EVOLVE_UPSTREAM_DIR,
    resolve(REPO_ROOT, '../workspaces/self-evolving-workflow/feat-orca-plugin'),
    resolve(REPO_ROOT, '../self-evolving-workflow'),
  ].filter(Boolean)

  for (const dir of candidates) {
    if (existsSync(resolve(dir, 'src/panel/http-server.ts'))) {
      return resolve(dir)
    }
  }
  throw new Error(
    `Could not locate upstream self-evolving-workflow checkout (missing src/panel/http-server.ts). Pass --upstream <dir> or set EVOLVE_UPSTREAM_DIR.`,
  )
}

function collectFiles(dir, exts) {
  const out = []
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory()) out.push(...collectFiles(full, exts))
    else if (exts.some((ext) => entry.endsWith(ext))) out.push(full)
  }
  return out
}

function extractUpstreamRoutes(httpServerSrc) {
  const routes = new Set()
  const getBlock = httpServerSrc.match(/const\s+getRoutes[\s\S]*?new\s+Map[\s\S]*?\(\[([\s\S]*?)\]\);/)
  const postBlock = httpServerSrc.match(/const\s+postRoutes[\s\S]*?new\s+Map[\s\S]*?\(\[([\s\S]*?)\]\);/)
  const scanBlock = (method, text) => {
    if (!text) return
    for (const m of text.matchAll(/\[\s*['"`](\/api\/v1\/[^'"`]+)['"`]\s*,/g)) {
      routes.add(`${method} ${m[1]}`)
    }
  }
  if (getBlock || postBlock) {
    scanBlock('GET', getBlock?.[1])
    scanBlock('POST', postBlock?.[1])
  } else {
    // Fallback if upstream refactored Map names: scan all /api/v1/* string literals
    for (const m of httpServerSrc.matchAll(/['"`](\/api\/v1\/[a-zA-Z0-9/_-]+)['"`]/g)) {
      routes.add(`ANY ${m[1]}`)
    }
  }
  if (/url\.pathname\s*===\s*['"]\/api\/v1\/events['"]/.test(httpServerSrc)) {
    routes.add('GET /api/v1/events')
  }
  return Array.from(routes).sort()
}

function extractPluginRoutes(repoRoot) {
  const used = new Set()
  const panelFiles = collectFiles(resolve(repoRoot, 'src/panel'), ['.js'])
  for (const file of panelFiles) {
    const src = readFileSync(file, 'utf8')
    for (const m of src.matchAll(/\bapi\(\s*['"](GET|POST)['"]\s*,\s*['"](\/api\/v1\/[^'"]+)['"]/g)) {
      used.add(`${m[1]} ${m[2]}`)
    }
  }
  const workerSrc = readFileSync(resolve(repoRoot, 'src/worker.ts'), 'utf8')
  if (workerSrc.includes('/api/v1/health')) used.add('GET /api/v1/health')
  if (workerSrc.includes('/api/v1/events')) used.add('GET /api/v1/events')
  if (workerSrc.includes('/api/v1/overview')) used.add('GET /api/v1/overview')
  return Array.from(used).sort()
}

function extractUnionLiterals(src, regex) {
  const match = src.match(regex)
  if (!match) return []
  return Array.from(match[1].matchAll(/['"]([a-zA-Z0-9_-]+)['"]/g)).map((m) => m[1])
}

function extractI18nEnumKeys(i18nSrc, groupName) {
  const re = new RegExp(`\\b${groupName}\\s*:\\s*\\{([\\s\\S]*?)\\n\\s*\\},`)
  const m = i18nSrc.match(re)
  if (!m) return new Set()
  const keys = new Set()
  for (const row of m[1].matchAll(/(?:^|\n)\s*['"]?([a-zA-Z0-9_-]+)['"]?\s*:/g)) {
    keys.add(row[1])
  }
  return keys
}

function checkCliCommands(upstreamDir, workerSrc) {
  const cliFiles = collectFiles(resolve(upstreamDir, 'src/cli'), ['.ts'])
  const cliCorpus = cliFiles.map((f) => readFileSync(f, 'utf8')).join('\n')
  const expectedProbes = [
    { action: 'harvest-pending', token: "'pending'", desc: 'evolve kb harvest pending' },
    { action: 'harvest-session', token: "'session'", desc: 'evolve kb harvest session' },
    { action: 'kb-config', token: "'config'", desc: 'evolve kb config' },
    { action: 'kb-doctor-llm', token: 'llm', desc: 'evolve kb doctor --llm' },
    { action: 'kb-consolidate', token: "'consolidate'", desc: 'evolve kb consolidate' },
    { action: 'kb-topics', token: "'topics'", desc: 'evolve kb topics' },
    { action: 'skill-status', token: "'status'", desc: 'evolve skill status' },
    { action: 'skill-link-status', token: "'link'", desc: 'evolve skill link --status' },
    { action: 'skill-validate', token: "'validate'", desc: 'evolve skill validate --all' },
    { action: 'skill-learnings', token: "'learnings'", desc: 'evolve skill learnings' },
  ]
  const missing = []
  for (const probe of expectedProbes) {
    if (!workerSrc.includes(`'${probe.action}'`)) continue
    if (!cliCorpus.includes(probe.token)) {
      missing.push(probe)
    }
  }
  return missing
}

function runGit(cwd, args) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  } catch {
    return null
  }
}

export function runUpstreamSyncCheck({ repoRoot = REPO_ROOT, upstreamDir, updateBaseline = false } = {}) {
  const resolvedUpstream = resolveUpstreamDir(upstreamDir)
  const baseline = JSON.parse(readFileSync(resolve(repoRoot, 'scripts/upstream-baseline.json'), 'utf8'))

  const upstreamHead = runGit(resolvedUpstream, ['rev-parse', 'HEAD'])
  const upstreamBranch = runGit(resolvedUpstream, ['branch', '--show-current'])
  const upstreamPkg = JSON.parse(readFileSync(resolve(resolvedUpstream, 'package.json'), 'utf8'))
  const upstreamVersion = String(upstreamPkg.version || 'unknown')

  const watchedPaths = Array.isArray(baseline.watchedPaths) ? baseline.watchedPaths : ['src/panel/', 'src/cli/']
  let commitsSinceBaseline = []
  let dirtyWatchedFiles = []
  if (upstreamHead && baseline.commit && upstreamHead !== baseline.commit) {
    const logOut = runGit(resolvedUpstream, ['log', `${baseline.commit}..HEAD`, '--oneline', '--', ...watchedPaths])
    if (logOut) commitsSinceBaseline = logOut.split('\n').filter(Boolean)
  }
  const statusOut = runGit(resolvedUpstream, ['status', '--porcelain', '--', ...watchedPaths])
  if (statusOut) dirtyWatchedFiles = statusOut.split('\n').filter(Boolean)

  // 1. Route diff
  const httpServerSrc = readFileSync(resolve(resolvedUpstream, 'src/panel/http-server.ts'), 'utf8')
  const upstreamRoutes = extractUpstreamRoutes(httpServerSrc)
  const pluginRoutes = extractPluginRoutes(repoRoot)
  const upstreamSet = new Set(upstreamRoutes)
  const pluginSet = new Set(pluginRoutes)
  const excludedMap = baseline.excludedRoutes || {}
  const optionalMap = baseline.optionalPluginRoutes || {}
  const excludedPrefixes = Array.isArray(baseline.excludedRoutePrefixes) ? baseline.excludedRoutePrefixes : []
  const isExcludedRoute = (route) => {
    if (route in excludedMap) return true
    const pathPart = route.split(' ')[1] || route
    return excludedPrefixes.some((p) => pathPart.startsWith(p))
  }
  const isOptionalRoute = (route) => route in optionalMap

  const brokenPluginRoutes = pluginRoutes.filter((r) => !upstreamSet.has(r) && !upstreamSet.has(`ANY ${r.split(' ')[1]}`) && !isOptionalRoute(r))
  const unintegratedUpstreamRoutes = upstreamRoutes.filter((r) => !pluginSet.has(r) && !isExcludedRoute(r))

  // 2. Enum coverage diff
  const i18nSrc = readFileSync(resolve(repoRoot, 'src/panel/core/i18n.js'), 'utf8')
  const kindKeys = extractI18nEnumKeys(i18nSrc, 'kind')
  const relKeys = extractI18nEnumKeys(i18nSrc, 'rel')
  const tierKeys = extractI18nEnumKeys(i18nSrc, 'tier')
  const lintCatKeys = extractI18nEnumKeys(i18nSrc, 'lintCat')
  const missingEnums = []
  const remindersPath = resolve(resolvedUpstream, 'src/memory-reminders.ts')
  if (existsSync(remindersPath)) {
    const remSrc = readFileSync(remindersPath, 'utf8')
    const remKinds = extractUnionLiterals(remSrc, /type\s+ReminderKind\s*=\s*([^;\n]+)/)
    for (const k of remKinds) {
      if (!kindKeys.has(k)) missingEnums.push({ source: 'ReminderKind', value: k, target: 'ENUM_MAP.kind' })
    }
  }
  const closeoutPath = resolve(resolvedUpstream, 'src/closeout.ts')
  if (existsSync(closeoutPath)) {
    const clSrc = readFileSync(closeoutPath, 'utf8')
    const candKinds = extractUnionLiterals(clSrc, /candidate_kind\??\s*:\s*([^;\n]+)/)
    for (const k of candKinds) {
      if (!kindKeys.has(k)) missingEnums.push({ source: 'candidate_kind', value: k, target: 'ENUM_MAP.kind' })
    }
  }
  const telemetryPath = resolve(resolvedUpstream, 'src/knowledge-telemetry.ts')
  if (existsSync(telemetryPath)) {
    const telSrc = readFileSync(telemetryPath, 'utf8')
    const relKinds = extractUnionLiterals(telSrc, /type\s+LineageRelation\s*=\s*([^;\n]+)/)
    for (const k of relKinds) {
      if (!relKeys.has(k)) missingEnums.push({ source: 'LineageRelation', value: k, target: 'ENUM_MAP.rel' })
    }
  }
  const decayPath = resolve(resolvedUpstream, 'src/knowledge-decay.ts')
  if (existsSync(decayPath)) {
    const decSrc = readFileSync(decayPath, 'utf8')
    const memTiers = extractUnionLiterals(decSrc, /type\s+MemoryTier\s*=\s*([^;\n]+)/)
    for (const k of memTiers) {
      if (!tierKeys.has(k)) missingEnums.push({ source: 'MemoryTier', value: k, target: 'ENUM_MAP.tier' })
    }
  }
  const lintPath = resolve(resolvedUpstream, 'src/knowledge-lint.ts')
  if (existsSync(lintPath)) {
    const lintSrc = readFileSync(lintPath, 'utf8')
    const lintMatch = lintSrc.match(/interface\s+KnowledgeLintFinding[\s\S]*?category\s*:([\s\S]*?);/)
    if (lintMatch) {
      const lintCats = Array.from(lintMatch[1].matchAll(/['"]([a-zA-Z0-9_-]+)['"]/g)).map((m) => m[1])
      for (const k of lintCats) {
        if (!lintCatKeys.has(k)) missingEnums.push({ source: 'KnowledgeLintFinding.category', value: k, target: 'ENUM_MAP.lintCat' })
      }
    }
  }

  // 3. CLI command probes
  const workerSrc = readFileSync(resolve(repoRoot, 'src/worker.ts'), 'utf8')
  const missingCliProbes = checkCliCommands(resolvedUpstream, workerSrc)

  const hasBreakingDrift = brokenPluginRoutes.length > 0 || missingCliProbes.length > 0
  const hasAdditiveDrift = unintegratedUpstreamRoutes.length > 0 || missingEnums.length > 0 || commitsSinceBaseline.length > 0

  if (updateBaseline && upstreamHead) {
    const nextBaseline = {
      ...baseline,
      branch: upstreamBranch || baseline.branch,
      version: upstreamVersion,
      commit: upstreamHead,
      auditedAt: new Date().toISOString().slice(0, 10),
    }
    writeFileSync(resolve(repoRoot, 'scripts/upstream-baseline.json'), JSON.stringify(nextBaseline, null, 2) + '\n', 'utf8')
  }

  return {
    upstreamDir: resolvedUpstream,
    upstreamBranch,
    upstreamVersion,
    upstreamHead,
    baselineCommit: baseline.commit,
    baselineVersion: baseline.version,
    commitsSinceBaseline,
    dirtyWatchedFiles,
    routeCounts: {
      upstream: upstreamRoutes.length,
      plugin: pluginRoutes.length,
      excluded: Object.keys(excludedMap).length,
    },
    brokenPluginRoutes,
    unintegratedUpstreamRoutes,
    missingEnums,
    missingCliProbes,
    hasBreakingDrift,
    hasAdditiveDrift,
    status: hasBreakingDrift ? 'BREAKING_DRIFT' : hasAdditiveDrift ? 'ADDITIVE_DRIFT' : 'SYNCED',
  }
}

const isCli = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))

if (isCli) {
  const opts = parseArgs(process.argv.slice(2))
  const report = runUpstreamSyncCheck({
    repoRoot: REPO_ROOT,
    upstreamDir: opts.upstream,
    updateBaseline: opts.updateBaseline,
  })

  if (opts.json) {
    console.log(JSON.stringify(report, null, 2))
  } else {
    console.log(`Upstream Sync Status: ${report.status}`)
    console.log(`  Upstream : ${report.upstreamDir} (${report.upstreamBranch || 'detached'} @ ${(report.upstreamHead || '?').slice(0, 12)}, v${report.upstreamVersion})`)
    console.log(`  Baseline : ${(report.baselineCommit || '?').slice(0, 12)} (v${report.baselineVersion})`)
    console.log(`  Routes   : ${report.routeCounts.plugin} used / ${report.routeCounts.upstream} upstream (${report.routeCounts.excluded} intentionally excluded)`)
    if (report.commitsSinceBaseline.length) {
      console.log(`\nCommits touching plugin-relevant paths (${report.commitsSinceBaseline.length}):`)
      for (const c of report.commitsSinceBaseline) console.log(`  - ${c}`)
    }
    if (report.dirtyWatchedFiles.length) {
      console.log(`\nUncommitted upstream changes in watched paths (${report.dirtyWatchedFiles.length}):`)
      for (const d of report.dirtyWatchedFiles) console.log(`  - ${d}`)
    }
    if (report.brokenPluginRoutes.length) {
      console.log(`\n[BREAKING] Plugin routes missing in upstream (${report.brokenPluginRoutes.length}):`)
      for (const r of report.brokenPluginRoutes) console.log(`  ! ${r}`)
    }
    if (report.missingCliProbes.length) {
      console.log(`\n[BREAKING] Plugin CLI actions missing in upstream (${report.missingCliProbes.length}):`)
      for (const p of report.missingCliProbes) console.log(`  ! ${p.action} (${p.desc})`)
    }
    if (report.unintegratedUpstreamRoutes.length) {
      console.log(`\n[NEW] Unintegrated upstream routes (${report.unintegratedUpstreamRoutes.length}):`)
      for (const r of report.unintegratedUpstreamRoutes) console.log(`  + ${r}`)
    }
    if (report.missingEnums.length) {
      console.log(`\n[I18N] Upstream enums missing in src/panel/core/i18n.js (${report.missingEnums.length}):`)
      for (const e of report.missingEnums) console.log(`  + ${e.source}.${e.value} -> ${e.target}`)
    }
    if (opts.updateBaseline) {
      console.log(`\nUpdated scripts/upstream-baseline.json -> ${report.upstreamHead}`)
    }
  }

  if (opts.strict && (report.hasBreakingDrift || report.unintegratedUpstreamRoutes.length > 0 || report.missingEnums.length > 0)) {
    process.exit(1)
  }
}
