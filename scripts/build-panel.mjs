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

const __dirname = dirname(fileURLToPath(import.meta.url))
const DEFAULT_ROOT = resolve(__dirname, '..')

export const STYLE_FILES = [
  'src/panel/styles/base.css',
  'src/panel/styles/components.css',
  'src/panel/styles/widgets.css',
]

export const SCRIPT_FILES = [
  'src/panel/core/i18n.js',
  'src/panel/core/state.js',
  'src/panel/core/api.js',
  'src/panel/core/navigation.js',
  'src/panel/core/charts.js',
  'src/panel/core/command-bar.js',
  'src/panel/core/activity.js',
  'src/panel/tabs/triage.js',
  'src/panel/tabs/kb.js',
  'src/panel/tabs/telemetry.js',
  'src/panel/tabs/sessions.js',
  'src/panel/tabs/codegraph.js',
  'src/panel/tabs/doctor.js',
  'src/panel/main.js',
]

const MAX_BYTES = 10 * 1024 * 1024

function readNormalized(filePath) {
  return readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n').trimEnd()
}

function indentBlock(text, spaces) {
  const pad = ' '.repeat(spaces)
  return text
    .split('\n')
    .map((line) => (line.length ? pad + line : ''))
    .join('\n')
}

export function buildPanelHtml(repoRoot = DEFAULT_ROOT) {
  const templatePath = resolve(repoRoot, 'src/panel/template.html')
  const template = readNormalized(templatePath)

  if (!template.includes('/* @STYLES */') || !template.includes('/* @SCRIPTS */')) {
    throw new Error('src/panel/template.html must contain /* @STYLES */ and /* @SCRIPTS */ markers')
  }

  const styles = STYLE_FILES.map((rel) => {
    const css = readNormalized(resolve(repoRoot, rel))
    return `    /* === ${rel} === */\n${indentBlock(css, 4)}`
  }).join('\n\n')

  const innerScripts = SCRIPT_FILES.map((rel) => {
    const js = readNormalized(resolve(repoRoot, rel))
    return `      // === ${rel} ===\n${indentBlock(js, 6)}`
  }).join('\n\n')

  const wrappedScript = `    (() => {\n      'use strict';\n\n${innerScripts}\n    })();`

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

const isCli =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))

if (isCli) {
  const checkOnly = process.argv.includes('--check')
  const outPath = resolve(DEFAULT_ROOT, 'panel.html')
  const { html, bytes } = buildPanelHtml(DEFAULT_ROOT)

  if (checkOnly) {
    const current = readFileSync(outPath, 'utf8').replace(/\r\n/g, '\n')
    if (current !== html) {
      console.error('panel.html is out of date with src/panel/ sources. Run: node scripts/build-panel.mjs')
      process.exit(1)
    }
    console.log(`panel.html is up to date (${(bytes / 1024).toFixed(1)} KB, ${STYLE_FILES.length} CSS + ${SCRIPT_FILES.length} JS modules).`)
  } else {
    writeFileSync(outPath, html, 'utf8')
    console.log(`Built panel.html (${(bytes / 1024).toFixed(1)} KB from ${STYLE_FILES.length} CSS + ${SCRIPT_FILES.length} JS modules).`)
  }
}
