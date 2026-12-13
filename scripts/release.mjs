#!/usr/bin/env node
/**
 * Zero-dependency release helper & pre-flight verifier for Evolve Studio (Orca plugin).
 *
 * Usage:
 *   node scripts/release.mjs --check [--tag v0.1.0]    # verify manifest, panel, changelog, git symlinks, and optional tag match
 *   node scripts/release.mjs --bump <patch|minor|major|X.Y.Z>
 *   node scripts/release.mjs --notes [v0.1.0|0.1.0]    # print CHANGELOG.md release notes for the given/current version
 */

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildOmpAsset, buildPanelHtml, buildReaderHtml } from './build-panel.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const DEFAULT_ROOT = resolve(__dirname, '..')

const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/

export function normalizeVersion(raw) {
  return String(raw || '').trim().replace(/^v/, '')
}

export function parseSemver(raw) {
  const cleaned = normalizeVersion(raw)
  const match = SEMVER_RE.exec(cleaned)
  if (!match) return null
  return {
    raw: cleaned,
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] || '',
    build: match[5] || '',
  }
}

export function bumpSemver(currentRaw, spec) {
  const current = parseSemver(currentRaw)
  if (!current) {
    throw new Error(`Invalid current version: ${currentRaw}`)
  }
  if (spec === 'patch') return `${current.major}.${current.minor}.${current.patch + 1}`
  if (spec === 'minor') return `${current.major}.${current.minor + 1}.0`
  if (spec === 'major') return `${current.major + 1}.0.0`
  const explicit = parseSemver(spec)
  if (!explicit) {
    throw new Error(`Unsupported bump target "${spec}". Expected patch, minor, major, or SemVer X.Y.Z.`)
  }
  return explicit.raw
}

export function extractChangelogNotes(changelogText, versionRaw) {
  const version = normalizeVersion(versionRaw)
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const normalized = String(changelogText || '').replace(/\r\n/g, '\n')
  const headingRe = new RegExp(`^## \\[${escaped}\\](?:\\s+-\\s+.*)?$`, 'm')
  const match = headingRe.exec(normalized)
  if (!match) return null
  const afterHeading = normalized.slice(match.index + match[0].length).replace(/^\n+/, '')
  const nextHeadingIdx = afterHeading.search(/^## \[/m)
  const body = (nextHeadingIdx === -1 ? afterHeading : afterHeading.slice(0, nextHeadingIdx)).trim()
  return body
}

export function insertChangelogSection(changelogText, nextVersion, dateStr) {
  const normalized = String(changelogText || '').replace(/\r\n/g, '\n')
  if (extractChangelogNotes(normalized, nextVersion) !== null) {
    return normalized
  }
  const section = [
    `## [${nextVersion}] - ${dateStr}`,
    '',
    '### 简体中文',
    '',
    '#### 优化',
    `- 请补充 ${nextVersion} 的中文更新说明。`,
    '',
    '---',
    '',
    '### English',
    '',
    '#### Changed',
    `- Describe changes for ${nextVersion}.`,
    '',
  ].join('\n')
  const unreleasedRe = /^## \[Unreleased\]\s*\n?/m
  const match = unreleasedRe.exec(normalized)
  if (match) {
    const insertAt = match.index + match[0].length
    const before = normalized.slice(0, insertAt).replace(/\n*$/, '\n\n')
    const after = normalized.slice(insertAt).replace(/^\n*/, '')
    return `${before}${section}\n${after}`
  }
  return `${section}\n${normalized}`
}

function findTrackedSymlinks(repoRoot) {
  try {
    const out = execFileSync('git', ['ls-files', '-s'], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const symlinks = []
    for (const line of out.split(/\r?\n/)) {
      if (line.startsWith('120000 ')) {
        const tabIdx = line.indexOf('\t')
        symlinks.push(tabIdx === -1 ? line : line.slice(tabIdx + 1))
      }
    }
    return symlinks
  } catch {
    return []
  }
}

export function validateReleaseState(repoRoot = DEFAULT_ROOT, options = {}) {
  const errors = []
  const manifestPath = resolve(repoRoot, 'orca-plugin.json')
  if (!existsSync(manifestPath)) {
    return { ok: false, version: null, errors: ['Missing orca-plugin.json'] }
  }

  let manifest
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  } catch (err) {
    return { ok: false, version: null, errors: [`Invalid JSON in orca-plugin.json: ${err.message}`] }
  }

  if (manifest.manifestVersion !== 2) errors.push('orca-plugin.json: manifestVersion must be 2')
  if (!manifest.id || typeof manifest.id !== 'string') errors.push('orca-plugin.json: id is required')
  if (!manifest.name || typeof manifest.name !== 'string') errors.push('orca-plugin.json: name is required')
  if (!manifest.main || typeof manifest.main !== 'string') errors.push('orca-plugin.json: main is required')
  if (!manifest.repository || typeof manifest.repository !== 'string') {
    errors.push('orca-plugin.json: repository URL should be set for release publishing')
  }

  const parsedVersion = parseSemver(manifest.version)
  if (!parsedVersion) {
    errors.push(`orca-plugin.json: invalid SemVer version "${manifest.version}"`)
  }

  const tagRaw = options.tag ? String(options.tag).trim() : ''
  if (tagRaw) {
    if (!tagRaw.startsWith('v')) {
      errors.push(`Release tag "${tagRaw}" must start with "v" (expected v${manifest.version})`)
    } else if (parsedVersion && normalizeVersion(tagRaw) !== parsedVersion.raw) {
      errors.push(
        `Release tag "${tagRaw}" does not match orca-plugin.json version "${parsedVersion.raw}"`,
      )
    }
  }

  try { buildOmpAsset(repoRoot, true) } catch (err) { errors.push(`Invalid OMP asset: ${err.message}`) }
  const panelPath = resolve(repoRoot, 'panel.html')
  if (!existsSync(panelPath)) {
    errors.push('Missing panel.html')
  } else {
    try {
      const { html } = buildPanelHtml(repoRoot)
      const current = readFileSync(panelPath, 'utf8').replace(/\r\n/g, '\n')
      if (current !== html) {
        errors.push('panel.html is out of sync with src/panel/ sources (run `node scripts/build-panel.mjs`)')
      }
      if (/<script\b[^>]*\bsrc\s*=/i.test(current)) {
        errors.push('panel.html must not load external scripts')
      }
      if (/<link\b[^>]*rel\s*=\s*["']stylesheet["']/i.test(current)) {
        errors.push('panel.html must not load external stylesheets')
      }
      if (/\bfetch\s*\(/.test(current)) {
        errors.push('panel.html must not call fetch() directly')
      }
    } catch (err) {
      errors.push(`Failed to validate panel.html: ${err.message}`)
    }
  }

  const readerPath = resolve(repoRoot, 'reader.html')
  if (existsSync(readerPath)) {
    try {
      const { html } = buildReaderHtml(repoRoot)
      const current = readFileSync(readerPath, 'utf8').replace(/\r\n/g, '\n')
      if (current !== html) {
        errors.push('reader.html is out of sync with src/panel/ sources (run `node scripts/build-panel.mjs`)')
      }
      if (/<script\b[^>]*\bsrc\s*=/i.test(current)) {
        errors.push('reader.html must not load external scripts')
      }
      if (/<link\b[^>]*rel\s*=\s*["']stylesheet["']/i.test(current)) {
        errors.push('reader.html must not load external stylesheets')
      }
      if (/\bfetch\s*\(/.test(current)) {
        errors.push('reader.html must not call fetch() directly')
      }
    } catch (err) {
      errors.push(`Failed to validate reader.html: ${err.message}`)
    }
  } else if (Array.isArray(manifest.contributes?.customEditors) && manifest.contributes.customEditors.some((e) => e.entry === 'reader.html')) {
    errors.push('Missing reader.html')
  }

  const changelogPath = resolve(repoRoot, 'CHANGELOG.md')
  if (!existsSync(changelogPath)) {
    errors.push('Missing CHANGELOG.md')
  } else if (parsedVersion) {
    const notes = extractChangelogNotes(readFileSync(changelogPath, 'utf8'), parsedVersion.raw)
    if (notes === null) {
      errors.push(`CHANGELOG.md is missing a "## [${parsedVersion.raw}]" section`)
    } else if (!notes) {
      errors.push(`CHANGELOG.md section "## [${parsedVersion.raw}]" is empty`)
    }
  }

  const trackedSymlinks = findTrackedSymlinks(repoRoot)
  if (trackedSymlinks.length > 0) {
    errors.push(
      `Git tracks symlinks that Orca rejects in plugin content: ${trackedSymlinks.join(', ')}`,
    )
  }

  return {
    ok: errors.length === 0,
    version: parsedVersion ? parsedVersion.raw : null,
    errors,
  }
}

function getArgValue(args, flag) {
  const idx = args.indexOf(flag)
  if (idx === -1) return null
  return args[idx + 1] && !args[idx + 1].startsWith('--') ? args[idx + 1] : null
}

const isCli =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))

if (isCli) {
  const args = process.argv.slice(2)
  const checkMode = args.includes('--check')
  const bumpSpec = getArgValue(args, '--bump')
  const notesMode = args.includes('--notes')

  if (!checkMode && !bumpSpec && !notesMode) {
    console.error(
      'Usage:\n  node scripts/release.mjs --check [--tag vX.Y.Z]\n  node scripts/release.mjs --bump <patch|minor|major|X.Y.Z>\n  node scripts/release.mjs --notes [vX.Y.Z]',
    )
    process.exit(1)
  }

  if (bumpSpec) {
    const manifestPath = resolve(DEFAULT_ROOT, 'orca-plugin.json')
    const manifestRaw = readFileSync(manifestPath, 'utf8')
    const manifest = JSON.parse(manifestRaw)
    const nextVersion = bumpSemver(manifest.version, bumpSpec)
    const updatedManifest = manifestRaw.replace(
      /("version"\s*:\s*")[^"]+(")/,
      `$1${nextVersion}$2`,
    )
    writeFileSync(manifestPath, updatedManifest, 'utf8')

    const changelogPath = resolve(DEFAULT_ROOT, 'CHANGELOG.md')
    if (existsSync(changelogPath)) {
      const today = new Date().toISOString().slice(0, 10)
      const nextChangelog = insertChangelogSection(
        readFileSync(changelogPath, 'utf8'),
        nextVersion,
        today,
      )
      writeFileSync(changelogPath, nextChangelog, 'utf8')
    }
    console.log(`Bumped version: ${manifest.version} -> ${nextVersion}`)
    console.log('Next steps:')
    console.log(`  1. Edit CHANGELOG.md under ## [${nextVersion}]`)
    console.log(`  2. Run: node scripts/release.mjs --check --tag v${nextVersion} && orca plugin validate . && orca plugin test .`)
    console.log(`  3. Commit changes, then tag & push:`)
    console.log(`     git tag v${nextVersion}`)
    console.log(`     git push origin main v${nextVersion}`)
    process.exit(0)
  }

  if (notesMode) {
    const manifest = JSON.parse(readFileSync(resolve(DEFAULT_ROOT, 'orca-plugin.json'), 'utf8'))
    const requested = getArgValue(args, '--notes') || manifest.version
    const notes = extractChangelogNotes(
      readFileSync(resolve(DEFAULT_ROOT, 'CHANGELOG.md'), 'utf8'),
      requested,
    )
    if (!notes) {
      console.error(`No CHANGELOG.md notes found for version ${normalizeVersion(requested)}`)
      process.exit(1)
    }
    process.stdout.write(`${notes}\n`)
    process.exit(0)
  }

  const tagArg = getArgValue(args, '--tag') || ''
  const result = validateReleaseState(DEFAULT_ROOT, { tag: tagArg })
  if (!result.ok) {
    console.error('Release pre-flight check failed:')
    for (const err of result.errors) {
      console.error(`  - ${err}`)
    }
    process.exit(1)
  }
  console.log(
    `Release check OK (version ${result.version}${tagArg ? `, tag ${tagArg}` : ''}, panel.html synced, CHANGELOG verified, no tracked symlinks).`,
  )
}
