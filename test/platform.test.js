import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { mkdtempSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  fadeSupported,
  isLinuxPlatform,
  isWindowsPlatform,
  preloadPathFor,
  soloistApiKeyPathFor,
  soloistPathsFor,
  soloistRestartSupported,
  unsupportedHubStatus,
  writeSecretFile
} from '../src/main/platform.ts'

describe('platform predicates', () => {
  test('linux / win32 / darwin classification', () => {
    assert.equal(isLinuxPlatform('linux'), true)
    assert.equal(isLinuxPlatform('win32'), false)
    assert.equal(isWindowsPlatform('win32'), true)
    assert.equal(isWindowsPlatform('linux'), false)
  })

  test('fade + soloist systemd restart are Linux-only', () => {
    assert.equal(fadeSupported('linux'), true)
    assert.equal(fadeSupported('win32'), false)
    assert.equal(fadeSupported('darwin'), false)
    assert.equal(soloistRestartSupported('linux'), true)
    assert.equal(soloistRestartSupported('win32'), false)
  })
})

describe('soloist paths', () => {
  const fakeHome = join('fakehome')

  test('windows: %LOCALAPPDATA%\\soloist with data/cache split (official defaults)', () => {
    const env = { LOCALAPPDATA: join(fakeHome, 'AppData', 'Local') }
    const p = soloistPathsFor('win32', env, fakeHome)
    assert.equal(p.home, join(fakeHome, 'AppData', 'Local', 'soloist'))
    assert.equal(p.dataDir, join(fakeHome, 'AppData', 'Local', 'soloist', 'data'))
    assert.equal(p.cacheDir, join(fakeHome, 'AppData', 'Local', 'soloist', 'cache'))
    assert.ok(p.exePath.endsWith('soloist.exe'))
    assert.equal(p.credentialsPath, join(p.dataDir, 'credentials', 'api_key'))
    assert.equal(soloistApiKeyPathFor('win32', env, fakeHome), p.credentialsPath)
  })

  test('windows: fallback to ~/AppData/Local without LOCALAPPDATA', () => {
    const p = soloistPathsFor('win32', {}, fakeHome)
    assert.equal(p.dataDir, join(fakeHome, 'AppData', 'Local', 'soloist', 'data'))
  })

  test('linux: XDG data home unchanged (setup-soloist.sh compatibility)', () => {
    const env = { XDG_DATA_HOME: join(fakeHome, '.local', 'share') }
    const p = soloistPathsFor('linux', env, fakeHome)
    assert.equal(p.dataDir, join(fakeHome, '.local', 'share', 'soloist'))
    assert.equal(p.credentialsPath, join(p.dataDir, 'credentials', 'api_key'))
    assert.equal(soloistApiKeyPathFor('linux', env, fakeHome), p.credentialsPath)
  })

  test('linux: default ~/.local/share when XDG_DATA_HOME unset', () => {
    const p = soloistPathsFor('linux', {}, fakeHome)
    assert.equal(p.credentialsPath, join(fakeHome, '.local', 'share', 'soloist', 'credentials', 'api_key'))
  })
})

describe('unsupportedHubStatus', () => {
  test('shape matches HubStatus with supported:false + reason', () => {
    const s = unsupportedHubStatus()
    assert.equal(s.running, false)
    assert.equal(s.supported, false)
    assert.equal(s.masterPresent, false)
    assert.equal(s.defaultSink, null)
    assert.deepEqual(s.outputs, [])
    assert.match(s.unsupportedReason, /PipeWire/)
  })
})

describe('writeSecretFile', () => {
  test('writes content; mode 0600 only off Windows', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'partyfy-secrets-'))
    const linuxPath = join(dir, 'a', 'key')
    writeSecretFile(linuxPath, 'secret\n', 'linux')
    assert.equal(readFileSync(linuxPath, 'utf8'), 'secret\n')
    if (process.platform !== 'win32') {
      assert.equal(statSync(linuxPath).mode & 0o777, 0o600)
    }
    // win32-Pfad: darf auf POSIX/Wine nicht wegen mode scheitern
    const winPath = join(dir, 'b', 'key')
    writeSecretFile(winPath, 'secret\n', 'win32')
    assert.equal(readFileSync(winPath, 'utf8'), 'secret\n')
    t.diagnostic(`test dir ${dir}`)
  })
})

describe('preloadPathFor', () => {
  const mainDir = join('app', 'out', 'main')
  const preloadDir = join(mainDir, '..', 'preload')

  test('findet die von electron-vite emittierte index.mjs (type: module)', () => {
    const exists = (p) => p === join(preloadDir, 'index.mjs')
    assert.equal(preloadPathFor(mainDir, exists), join(preloadDir, 'index.mjs'))
  })

  test('fällt auf index.js zurück, wenn kein index.mjs existiert', () => {
    const exists = (p) => p === join(preloadDir, 'index.js')
    assert.equal(preloadPathFor(mainDir, exists), join(preloadDir, 'index.js'))
  })

  test('fällt auf index.cjs zurück, wenn weder .mjs noch .js existiert', () => {
    const exists = (p) => p === join(preloadDir, 'index.cjs')
    assert.equal(preloadPathFor(mainDir, exists), join(preloadDir, 'index.cjs'))
  })

  test('ohne vorhandenes Preload: Default auf index.mjs (aktueller Build-Output)', () => {
    assert.equal(preloadPathFor(mainDir, () => false), join(preloadDir, 'index.mjs'))
  })

  test('bevorzugt index.mjs vor index.js', () => {
    assert.equal(preloadPathFor(mainDir, () => true), join(preloadDir, 'index.mjs'))
  })
})
