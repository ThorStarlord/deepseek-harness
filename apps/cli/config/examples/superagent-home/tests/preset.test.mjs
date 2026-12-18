import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const bundleDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const patch = readFileSync(resolve(bundleDir, 'cordis.patch.yml'), 'utf8')
const manifest = JSON.parse(readFileSync(resolve(bundleDir, 'package.json'), 'utf8'))

test('the bundle declares the Superagent Home preset and its package exports', () => {
  assert.equal(manifest.name, '@local/dsh-superagent-home')
  assert.equal(manifest.private, true)
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(manifest.exports['./memory'], './memory.js')
  assert.equal(manifest.exports['./activity-recall'], './activity-recall.js')
})

test('the generated preset keeps the isolated query and Activity recall surface', () => {
  assert.match(patch, /id: preset-superagent-home/)
  assert.match(patch, /id: superagent-home/)
  assert.match(patch, /name: Superagent Home/)
  assert.match(patch, /@local\/dsh-superagent-home\/memory/)
  assert.match(patch, /@local\/dsh-superagent-home\/activity-recall/)
  assert.match(patch, /@deepseek-ai\/dsh-session-query-sqlite/)
  assert.match(patch, /@deepseek-ai\/dsh-tool-session-query/)
  assert.match(patch, /openAt: first-search/)
  assert.match(patch, /isolate:\n              sessionQuery: true/)
  assert.match(patch, /maxChars: 4000/)
  assert.match(patch, /memoryShare: 0\.65/)
  assert.match(patch, /maxResults: 20/)
})

test('the preset does not use checkout-local file URLs', () => {
  assert.doesNotMatch(patch, /file:\/\//)
  assert.doesNotMatch(patch, /\.worktrees/)
})
