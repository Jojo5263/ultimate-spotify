import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(join(root, rel), 'utf8')

const welcomeContent = read('src/renderer/src/components/WelcomeContent.tsx')
const howToModal = read('src/renderer/src/components/HowToModal.tsx')
const app = read('src/renderer/src/App.tsx')
const types = read('src/shared/types.ts')

describe('welcome / how-to text', () => {
  test('single shared content component feeds both welcome and how-to', () => {
    assert.match(howToModal, /import \{ WelcomeContent \} from '\.\/WelcomeContent'/)
    assert.match(howToModal, /<WelcomeContent \/>/)
    // The old technical how-to cards are gone (content now lives in WelcomeContent only).
    assert.doesNotMatch(howToModal, /Soloist einrichten/)
  })

  test('covers all steps plus troubleshooting in plain language', () => {
    for (const phrase of [
      'Schritt 1: Musik verbinden',
      'Party Screen',
      'Schritt 2: Gäste einladen',
      'Schritt 3: Karaoke',
      'Schritt 4: Musik überall hören',
      'Wenn etwas nicht geht',
      'Sonos-Lautsprecher werden nicht gefunden'
    ]) {
      assert.ok(welcomeContent.includes(phrase), `WelcomeContent mentions: ${phrase}`)
    }
  })

  test('avoids IT jargon the old how-to used', () => {
    assert.doesNotMatch(welcomeContent, /ws:\/\//)
    assert.doesNotMatch(welcomeContent, /PipeWire/i)
    assert.doesNotMatch(welcomeContent, /pw-loopback/)
    assert.doesNotMatch(welcomeContent, /Soloist/)
    assert.doesNotMatch(welcomeContent, /Read-only/)
  })

  test('welcome shows until confirmed and is persisted in settings', () => {
    assert.match(types, /welcomeSeen\?: boolean/)
    assert.match(app, /welcomeSeen: true/)
    assert.match(app, /setShowHowTo\(true\)/)
    // Auto-open is suppressed in demo/preview mode.
    assert.match(app, /settings\.welcomeSeen \|\| settings\.demo \|\| preview/)
    // Esc closes without confirming.
    assert.match(app, /closeHowTo\(false\)/)
  })
})
