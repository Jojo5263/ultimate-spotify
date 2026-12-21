import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHubController, HUB_UNSUPPORTED_REASON } from '../controller.js'

function makeHub(platform) {
  const dir = mkdtempSync(join(tmpdir(), 'partyfy-hub-'))
  const configPath = join(dir, 'hub.config.json')
  const statePath = join(dir, '.hub-state.json')
  return {
    dir,
    configPath,
    statePath,
    hub: createHubController({ configPath, statePath, platform })
  }
}

for (const platform of ['win32', 'darwin']) {
  describe(`hub on ${platform} (no PipeWire)`, () => {
    test('getStatus reports supported:false without calling pactl', async () => {
      const { hub } = makeHub(platform)
      const status = await hub.getStatus()
      assert.equal(status.supported, false)
      assert.equal(status.running, false)
      assert.equal(status.masterPresent, false)
      assert.equal(status.defaultSink, null)
      assert.deepEqual(status.outputs, [])
      assert.equal(status.unsupportedReason, HUB_UNSUPPORTED_REASON)
      assert.match(status.unsupportedReason, /nur unter Linux/)
    })

    test('doctor reports supported:false with empty inventory', async () => {
      const { hub } = makeHub(platform)
      const info = await hub.doctor()
      assert.equal(info.supported, false)
      assert.deepEqual(info.sinks, [])
      assert.deepEqual(info.sources, [])
      assert.equal(info.defaultSink, null)
    })

    test('start/stop/setEnabled/setDelay/setDefault are harmless no-ops', async () => {
      const { hub, statePath } = makeHub(platform)
      assert.deepEqual(await hub.start(), { loopbacks: [] })
      await hub.stop()
      assert.equal((await hub.setEnabled('some-sink', true)).supported, false)
      assert.equal((await hub.setDelay('some-sink', 100)).supported, false)
      const def = await hub.setDefault(true)
      assert.equal(def.supported, false)
      assert.equal(def.defaultSink, null)
      // Kein State wurde angelegt – es lief kein pw-loopback/pactl.
      assert.equal(existsSync(statePath), false)
    })
  })
}

test('HUB_UNSUPPORTED_REASON mentions the Windows driver alternative', () => {
  assert.match(HUB_UNSUPPORTED_REASON, /Windows/)
  assert.match(HUB_UNSUPPORTED_REASON, /Drittanbieter-Treiber/)
})

// Linux ohne PipeWire (z. B. ChromeOS/Crostini): Probe muss fehlschlagen
// und ehrlich „nicht verfügbar“ melden, statt pactl-Fehler zu werfen.
describe('hub on linux without PipeWire (ChromeOS/Crostini-like)', () => {
  test('getStatus/doctor report unsupported with ChromeOS hint', async () => {
    const { hub } = makeHub('linux')
    const previousPath = process.env.PATH
    process.env.PATH = ''
    try {
      const status = await hub.getStatus()
      assert.equal(status.supported, false)
      assert.equal(status.running, false)
      assert.deepEqual(status.outputs, [])
      assert.match(status.unsupportedReason, /PipeWire/)
      assert.match(status.unsupportedReason, /ChromeOS/)
      const info = await hub.doctor()
      assert.equal(info.supported, false)
      assert.match(info.pipewire, /not available/)
    } finally {
      process.env.PATH = previousPath
    }
  })
})
