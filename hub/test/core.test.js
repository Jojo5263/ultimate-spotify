import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { computeDelays, defaultConfig, defaultLatencyForSink } from '../config.js'
import { loopbackArgs, parseSinksShort } from '../pipewire.js'

describe('computeDelays', () => {
  test('no outputs -> empty', () => {
    assert.deepEqual(computeDelays({}), {})
    assert.deepEqual(computeDelays(undefined), {})
  })

  test('single wired output -> no compensation', () => {
    assert.deepEqual(computeDelays({ 'sink-a': { enabled: true, latencyMs: 0 } }), { 'sink-a': 0 })
  })

  test('bluetooth sets the pace, wired outputs are delayed by the difference', () => {
    const delays = computeDelays({
      'bluez_sink.aa': { enabled: true, latencyMs: 220 },
      'alsa_output.usb': { enabled: true, latencyMs: 0 },
      'alsa_output.hdmi': { enabled: true, latencyMs: 10 }
    })
    assert.equal(delays['bluez_sink.aa'], 0)
    assert.equal(delays['alsa_output.usb'], 220)
    assert.equal(delays['alsa_output.hdmi'], 210)
  })

  test('disabled outputs are excluded from pace and result', () => {
    const delays = computeDelays({
      'bluez_sink.aa': { enabled: false, latencyMs: 300 },
      'alsa_output.usb': { enabled: true, latencyMs: 0 }
    })
    assert.deepEqual(delays, { 'alsa_output.usb': 0 })
  })

  test('negative latencies clamp to zero', () => {
    const delays = computeDelays({ a: { enabled: true, latencyMs: -50 } })
    assert.deepEqual(delays, { a: 0 })
  })
})

describe('defaultLatencyForSink', () => {
  test('bluetooth sinks guess 220ms, others 0', () => {
    assert.equal(defaultLatencyForSink('bluez_sink.11_22'), 220)
    assert.equal(defaultLatencyForSink('alsa_output.pci.hdmi-stereo'), 0)
  })
})

describe('parseSinksShort', () => {
  test('parses pactl short output', () => {
    const text = [
      '64\talsa_output.pci.hdmi-stereo\tPipeWire\ts32le 2ch 48000Hz\tSUSPENDED',
      '65\tala_output.usb-DEV.analog-stereo\tPipeWire\ts16le 2ch 48000Hz\tRUNNING',
      ''
    ].join('\n')
    const sinks = parseSinksShort(text)
    assert.equal(sinks.length, 2)
    assert.equal(sinks[0].name, 'alsa_output.pci.hdmi-stereo')
    assert.equal(sinks[1].index, 65)
    assert.equal(sinks[1].state, 'RUNNING')
  })

  test('ignores garbage lines', () => {
    assert.deepEqual(parseSinksShort('not a sink line\n\n'), [])
  })
})

describe('loopbackArgs', () => {
  test('capture strips the Pulse monitor suffix and captures the sink monitor', () => {
    const args = loopbackArgs({ capture: 'UltimateMaster.monitor', playback: 'bluez_output.x', name: 'lb' })
    assert.equal(args[args.indexOf('--capture') + 1], 'UltimateMaster')
    assert.equal(args[args.indexOf('--capture-props') + 1], '{"stream.capture.sink":true}')
    assert.equal(args[args.indexOf('--playback') + 1], 'bluez_output.x')
    assert.ok(!args.includes('--delay'))
  })

  test('delay only when positive', () => {
    const args = loopbackArgs({ capture: 'UltimateMaster', playback: 'sink-a', delaySec: 0.22, name: 'lb' })
    assert.equal(args[args.indexOf('--delay') + 1], '0.220')
  })
})

describe('defaultConfig', () => {
  test('has master sink and no outputs', () => {
    const cfg = defaultConfig()
    assert.equal(cfg.masterSink, 'UltimateMaster')
    assert.deepEqual(cfg.outputs, {})
  })
})
