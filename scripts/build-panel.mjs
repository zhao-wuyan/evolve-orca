#!/usr/bin/env node
/**
 * Zero-dependency builder that assembles modular sources under `src/panel/`
 * into the single self-contained `panel.html` required by Orca's srcdoc sandbox.
 *
 * Usage:
 *   node scripts/build-panel.mjs          # build panel.html
 *   node scripts/build-panel.mjs --check  # verify panel.html is up to date
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { stripTypeScriptTypes } from 'node:module'
import { createHash } from 'node:crypto'
import { gunzipSync, gzipSync } from 'node:zlib'

const __dirname = dirname(fileURLToPath(import.meta.url))
const DEFAULT_ROOT = resolve(__dirname, '..')

export const STYLE_FILES = [
  'src/panel/styles/base.css',
  'src/panel/styles/components.css',
  'src/panel/styles/widgets.css',
  'src/panel/styles/media.css',
  'src/panel/styles/terminals.css',
]

export const VENDOR_SCRIPT_FILES = [
  'src/panel/vendor/beautiful-mermaid.min.js',
]

export const READER_STYLE_FILES = [
  'src/panel/styles/base.css',
  'src/panel/styles/components.css',
  'src/panel/styles/widgets.css',
  'src/panel/styles/media.css',
  'src/panel/reader/reader.css',
]

export const READER_SCRIPT_FILES = [
  'src/panel/core/i18n.js',
  'src/panel/core/api.js',
  'src/panel/core/mermaid.js',
  'src/panel/core/media.js',
  'src/panel/core/markdown.js',
  'src/panel/reader/reader.js',
]

export const SCRIPT_FILES = [
  'src/panel/core/i18n.js',
  'src/panel/core/state.js',
  'src/panel/core/controls.js',
  'src/panel/core/capabilities.js',
  'src/panel/core/api.js',
  'src/panel/core/navigation.js',
  'src/panel/core/mermaid.js',
  'src/panel/core/media.js',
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

const MAX_BYTES = 10 * 1024 * 1024

function readNormalized(filePath) {
  return readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n').trimEnd()
}

export function compactCss(css) {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join('\n')
}

export function compactJs(js) {
  const lines = js.split('\n')
  const out = []
  let inTemplateText = false
  let inBlockComment = false
  const templateBraceStack = []

  for (const rawLine of lines) {
    const insideMultilineTemplate = inTemplateText || templateBraceStack.length > 0
    if (insideMultilineTemplate) {
      out.push(rawLine)
    } else {
      let trimmed = rawLine.trim()
      if (inBlockComment) {
        const endIdx = trimmed.indexOf('*/')
        if (endIdx === -1) continue
        trimmed = trimmed.slice(endIdx + 2).trim()
        inBlockComment = false
      }
      if (!trimmed) continue
      if (trimmed.startsWith('//')) continue
      if (trimmed.startsWith('/*')) {
        const endIdx = trimmed.indexOf('*/', 2)
        if (endIdx === -1) {
          inBlockComment = true
          continue
        }
        trimmed = trimmed.slice(endIdx + 2).trim()
        if (!trimmed) continue
      }
      out.push(trimmed)
    }

    // Track nested template literals (${...}) safely across lines
    let inSingle = false
    let inDouble = false
    let escaped = false
    for (let i = 0; i < rawLine.length; i += 1) {
      const ch = rawLine[i]
      const next = rawLine[i + 1]
      if (escaped) {
        escaped = false
        continue
      }
      if (ch === '\\') {
        escaped = true
        continue
      }
      if (inTemplateText) {
        if (ch === '`') {
          inTemplateText = false
        } else if (ch === '$' && next === '{') {
          templateBraceStack.push(0)
          inTemplateText = false
          i += 1
        }
        continue
      }
      if (inSingle) {
        if (ch === "'") inSingle = false
        continue
      }
      if (inDouble) {
        if (ch === '"') inDouble = false
        continue
      }
      if (ch === '/' && next === '/') break
      if (ch === '/' && next === '*') {
        const endIdx = rawLine.indexOf('*/', i + 2)
        if (endIdx === -1) {
          inBlockComment = true
          break
        }
        i = endIdx + 1
        continue
      }
      if (ch === "'") {
        inSingle = true
      } else if (ch === '"') {
        inDouble = true
      } else if (ch === '`') {
        inTemplateText = true
      } else if (ch === '{' && templateBraceStack.length > 0) {
        templateBraceStack[templateBraceStack.length - 1] += 1
      } else if (ch === '}' && templateBraceStack.length > 0) {
        if (templateBraceStack[templateBraceStack.length - 1] === 0) {
          templateBraceStack.pop()
          inTemplateText = true
        } else {
          templateBraceStack[templateBraceStack.length - 1] -= 1
        }
      }
    }
  }
  return out.join('\n')
}

export function buildPanelHtml(repoRoot = DEFAULT_ROOT) {
  const templatePath = resolve(repoRoot, 'src/panel/template.html')
  const template = readNormalized(templatePath)

  if (!template.includes('/* @STYLES */') || !template.includes('/* @SCRIPTS */')) {
    throw new Error('src/panel/template.html must contain /* @STYLES */ and /* @SCRIPTS */ markers')
  }

  const styles = STYLE_FILES.map((rel) => compactCss(readNormalized(resolve(repoRoot, rel)))).join('\n')

  const vendorScripts = VENDOR_SCRIPT_FILES.map((rel) => readNormalized(resolve(repoRoot, rel))).join('\n')
  const innerScripts = SCRIPT_FILES.map((rel) => compactJs(readNormalized(resolve(repoRoot, rel)))).join('\n')

  const wrappedScript = `${vendorScripts}\n(() => {\n'use strict';\n${innerScripts}\n})();`

  // Validate compiled JS syntax before emitting panel.html
  new vm.Script(wrappedScript, { filename: 'panel.html' })

  const banner = '<!-- GENERATED FILE: edit sources under src/panel/ and run `node scripts/build-panel.mjs` -->'
  const withBanner = template.replace(/^<!DOCTYPE html>\n/, `<!DOCTYPE html>\n${banner}\n`)
  const html =
    withBanner.replace('/* @STYLES */', () => styles).replace('/* @SCRIPTS */', () => wrappedScript) + '\n'

  const bytes = Buffer.byteLength(html, 'utf8')
  if (bytes >= MAX_BYTES) {
    throw new Error(`Generated panel.html exceeds Orca 10 MiB limit (${bytes} bytes)`)
  }
  return { html, bytes }
}

export function buildReaderHtml(repoRoot = DEFAULT_ROOT) {
  const templatePath = resolve(repoRoot, 'src/panel/reader/template.html')
  const template = readNormalized(templatePath)

  if (!template.includes('/* @STYLES */') || !template.includes('/* @SCRIPTS */')) {
    throw new Error('src/panel/reader/template.html must contain /* @STYLES */ and /* @SCRIPTS */ markers')
  }

  const styles = READER_STYLE_FILES.map((rel) => compactCss(readNormalized(resolve(repoRoot, rel)))).join('\n')
  const vendorScripts = VENDOR_SCRIPT_FILES.map((rel) => readNormalized(resolve(repoRoot, rel))).join('\n')
  const innerScripts = READER_SCRIPT_FILES.map((rel) => compactJs(readNormalized(resolve(repoRoot, rel)))).join('\n')
  const wrappedScript = `${vendorScripts}\n(() => {\n'use strict';\n${innerScripts}\n})();`

  new vm.Script(wrappedScript, { filename: 'reader.html' })

  const banner = '<!-- GENERATED FILE: edit sources under src/panel/ and run `node scripts/build-panel.mjs` -->'
  const withBanner = template.replace(/^<!DOCTYPE html>\n/, `<!DOCTYPE html>\n${banner}\n`)
  const html =
    withBanner.replace('/* @STYLES */', () => styles).replace('/* @SCRIPTS */', () => wrappedScript) + '\n'

  const bytes = Buffer.byteLength(html, 'utf8')
  if (bytes >= MAX_BYTES) {
    throw new Error(`Generated reader.html exceeds Orca 10 MiB limit (${bytes} bytes)`)
  }
  return { html, bytes }
}

// Shipped as a relative Worker import. Neither HTML frame ever loads this asset.
export function buildOmpAsset(root, checkOnly) {
  const shared = readNormalized(resolve(root, 'src/omp/shared.mjs'))
  for (const name of ['bridge', 'pi']) {
    const entry = readNormalized(resolve(root, 'src/omp/' + name + '.mjs'))
    const source = entry.replace('// @include shared.mjs', () => shared) + '\n'
    buildBridgeAsset(root, checkOnly, source, name)
  }
  buildProjectRuntime(root, checkOnly)
}

// Assemble the same small, static module graph for remote Node hosts without
// requiring a TS loader there. Only Node builtins stay external.
function buildProjectRuntime(root, checkOnly) {
  const modules = [
    ['ignore', 'project-ignore.mjs'], ['media', 'media.ts'], ['agy', 'agy.ts'],
    ['ompAsset', 'omp/asset.ts'], ['piAsset', 'omp/pi-asset.ts'],
    ['host', 'omp/host.ts'], ['entry', 'project-integration.ts'],
  ]
  const aliases = { 'project-ignore.mjs': 'ignore', media: 'media', agy: 'agy', host: 'host', asset: 'ompAsset', 'pi-asset': 'piAsset' }
  const body = modules.map(([id, file]) => {
    const text = readNormalized(resolve(root, 'src', file))
    const exports = []
    const code = (file.endsWith('.ts') ? stripTypeScriptTypes(text) : text)
      .replace(/^import (\{[^}]*\}|\* as \w+) from '([^']+)'/gm, (_, spec, path) => {
        const dep = path.startsWith('node:') ? `require('${path}')` : aliases[path.split('/').pop()]
        if (!dep) throw new Error(`Unknown dependency in ${file}: ${path}`)
        if (spec === `* as ${dep}`) return ''
        return `const ${spec.replace(/^\* as /, '')} = ${dep}`
      })
      .replace(/^export (const|function) (\w+)/gm, (_, kind, name) => {
        exports.push(name)
        return `${kind} ${name}`
      })
    return `const ${id} = (() => {\n${code}\nreturn {${exports.join(',')}}\n})();`
  }).join('\n')
  const source = `(() => {\n${body}\nreturn entry.projectIntegration\n})()`
  new vm.Script(source)
  const file = resolve(root, 'src/project-runtime.ts')
  const render = data => `// Generated by scripts/build-panel.mjs from project-integration.ts and dependencies\nexport const projectRuntimeGzip = '${data}'\n`
  if (checkOnly) {
    const current = readFileSync(file, 'utf8').replace(/\r\n/g, '\n')
    const data = /projectRuntimeGzip = '([A-Za-z0-9+/=]+)'/.exec(current)?.[1]
    if (!data || current !== render(data) || gunzipSync(Buffer.from(data, 'base64')).toString() !== source) {
      throw new Error('Stale project integration runtime. Run node scripts/build-panel.mjs')
    }
  } else writeFileSync(file, render(gzipSync(source, { level: 9 }).toString('base64')))
}

function buildBridgeAsset(root, checkOnly, source, name) {
  const file = resolve(root, 'src/omp/', name === 'bridge' ? 'asset.ts' : 'pi-asset.ts')
  const hash = createHash('sha256').update(source).digest('hex')
  const render = data => `// Generated from ${name}.mjs + shared.mjs by scripts/build-panel.mjs\nexport const bridgeHash = '${hash}'\nexport const bridgeGzip = '${data}'\n`
  // zlib versions need not generate byte-identical streams. Compare decoded bytes.
  if (checkOnly) {
    const current = readFileSync(file, 'utf8').replace(/\r\n/g, '\n')
    const data = /bridgeGzip = '([A-Za-z0-9+/=]+)'/.exec(current)?.[1]
    if (!data || current !== render(data) || gunzipSync(Buffer.from(data, 'base64'), { maxOutputLength: 65536 }).toString() !== source) {
      throw new Error('Stale ' + name + ' asset. Run node scripts/build-panel.mjs')
    }
  } else {
    writeFileSync(file, render(gzipSync(source, { level: 9 }).toString('base64')))
  }
}

const isCli =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))

if (isCli) {
  const checkOnly = process.argv.includes('--check')
  buildOmpAsset(DEFAULT_ROOT, checkOnly)
  const outPath = resolve(DEFAULT_ROOT, 'panel.html')
  const readerOutPath = resolve(DEFAULT_ROOT, 'reader.html')
  const { html, bytes } = buildPanelHtml(DEFAULT_ROOT)
  const { html: readerHtml, bytes: readerBytes } = buildReaderHtml(DEFAULT_ROOT)

  if (checkOnly) {
    const current = readFileSync(outPath, 'utf8').replace(/\r\n/g, '\n')
    if (current !== html) {
      console.error('panel.html is out of date with src/panel/ sources. Run: node scripts/build-panel.mjs')
      process.exit(1)
    }
    const currentReader = readFileSync(readerOutPath, 'utf8').replace(/\r\n/g, '\n')
    if (currentReader !== readerHtml) {
      console.error('reader.html is out of date with src/panel/ sources. Run: node scripts/build-panel.mjs')
      process.exit(1)
    }
    console.log(
      `panel.html is up to date (${(bytes / 1024).toFixed(1)} KB, ${STYLE_FILES.length} CSS + ${SCRIPT_FILES.length} JS modules); reader.html is up to date (${(readerBytes / 1024).toFixed(1)} KB).`,
    )
  } else {
    writeFileSync(outPath, html, 'utf8')
    writeFileSync(readerOutPath, readerHtml, 'utf8')
    console.log(
      `Built panel.html (${(bytes / 1024).toFixed(1)} KB from ${STYLE_FILES.length} CSS + ${SCRIPT_FILES.length} JS modules) and reader.html (${(readerBytes / 1024).toFixed(1)} KB).`,
    )
  }
}
