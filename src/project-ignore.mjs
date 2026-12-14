import { randomBytes } from 'node:crypto'
import { linkSync, lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const RULES = {
  omp: '.omp/extensions/evolve-studio-bridge.js',
  pi: '.pi/extensions/evolve-studio-bridge.js',
  agy: '.agents/evolve-studio-agy.cjs',
}

/**
 * Add only the generated integration file to the project's existing ignore file.
 * @param {string} root
 * @param {'omp'|'pi'|'agy'} provider
 */
export function ensureProjectPluginGitignore(root, provider) {
  const rule = RULES[provider]
  if (!rule) throw new Error('Unknown project integration')
  const file = resolve(root, '.gitignore')
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (stat && (!stat.isFile() || stat.isSymbolicLink())) throw new Error('Project .gitignore must be a regular file')
  const original = stat ? readFileSync(file, 'utf8') : ''
  const lines = new Set(original.split(/\r?\n/).map(line => line.trim()))
  if (lines.has(rule)) return
  const newline = original.includes('\r\n') ? '\r\n' : '\n'
  const separator = original && !/\r?\n$/.test(original) ? newline : ''
  const next = `${original}${separator}${rule}${newline}`
  const tmp = `${file}.evolve-${randomBytes(8).toString('hex')}.tmp`
  try {
    writeFileSync(tmp, next, { flag: 'wx', mode: stat ? stat.mode & 0o777 : 0o666 })
    const current = stat ? readFileSync(file, 'utf8') : ''
    if (current !== original) throw new Error('Project .gitignore changed during update')
    if (stat) renameSync(tmp, file)
    else linkSync(tmp, file)
  } finally {
    try { unlinkSync(tmp) } catch { /* Already renamed. */ }
  }
}
