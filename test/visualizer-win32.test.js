import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { VisualizerService, DEFAULT_SAMPLE_RATE } from '../src/main/visualizer.ts'
import {
  MonoResampler,
  systemAudioCaptureNeeded
} from '../src/renderer/src/visuals/systemAudioCapture.ts'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function sineBytes(freqHz, seconds) {
  const n = Math.round(seconds * DEFAULT_SAMPLE_RATE)
  const f32 = new Float32Array(n)
  for (let i = 0; i < n; i += 1) f32[i] = 0.8 * Math.sin((2 * Math.PI * freqHz * i) / DEFAULT_SAMPLE_RATE)
  return new Uint8Array(f32.buffer, f32.byteOffset, f32.byteLength)
}

describe('VisualizerService on win32 (IPC WASAPI loopback)', () => {
  test('ingestPcm produces frames with source wasapi-loopback', async () => {
    const frames = []
    const svc = new VisualizerService((f) => frames.push(f), 'win32')
    await svc.start()
    // 0.4 s tonale Samples in zwei Chunks (wie ScriptProcessor-Blöcke)
    svc.ingestPcm(sineBytes(440, 0.2))
    svc.ingestPcm(sineBytes(440, 0.2))
    await sleep(120)
    svc.stop()
    assert.ok(frames.length > 0, 'expected frames from ingestPcm')
    const frame = frames[frames.length - 1]
    assert.equal(frame.source, 'wasapi-loopback')
    assert.equal(frame.bands.length, 24)
    assert.equal(frame.sampleRate, DEFAULT_SAMPLE_RATE)
    assert.ok(frame.rms > 0.05, `expected audible rms, got ${frame.rms}`)
    assert.equal(svc.running, false)
  })

  test('ingestPcm before start() is ignored (no frames, not running)', async () => {
    const frames = []
    const svc = new VisualizerService((f) => frames.push(f), 'win32')
    svc.ingestPcm(sineBytes(440, 0.5))
    await sleep(60)
    assert.equal(frames.length, 0)
    assert.equal(svc.running, false)
    svc.stop()
  })

  test('oversized/garbage chunks are dropped without throwing', async () => {
    const svc = new VisualizerService(() => {}, 'win32')
    await svc.start()
    svc.ingestPcm(new Uint8Array(0))
    svc.ingestPcm(new Uint8Array(2 * 1024 * 1024))
    svc.stop()
  })

  test('darwin start() stays a no-op (ambient fallback)', async () => {
    const frames = []
    const svc = new VisualizerService((f) => frames.push(f), 'darwin')
    await svc.start()
    svc.ingestPcm(sineBytes(440, 0.2))
    await sleep(40)
    assert.equal(frames.length, 0)
    assert.equal(svc.running, false)
    svc.stop()
  })
})

describe('systemAudioCaptureNeeded (renderer mirror)', () => {
  test('matches captureNeeded settings logic', () => {
    assert.equal(systemAudioCaptureNeeded(null), false)
    assert.equal(systemAudioCaptureNeeded(undefined), false)
    assert.equal(systemAudioCaptureNeeded({ visualizerEnabled: true }), true)
    assert.equal(systemAudioCaptureNeeded({ visualizerEnabled: false, karaokeVisualsEnabled: false, visualMode: 'auto' }), false)
    assert.equal(systemAudioCaptureNeeded({ visualizerEnabled: false, karaokeVisualsEnabled: true, visualMode: 'off' }), false)
    assert.equal(systemAudioCaptureNeeded({ visualizerEnabled: false, karaokeVisualsEnabled: true, visualMode: 'figures' }), true)
  })
})

describe('MonoResampler', () => {
  test('identity for equal rates', () => {
    const r = new MonoResampler(22050, 22050)
    const input = Float32Array.from([0.1, -0.2, 0.3])
    assert.equal(r.process(input), input)
  })

  test('48000 -> 22050 keeps length ratio and continuity across chunks', () => {
    const r = new MonoResampler(48000, 22050)
    const total = 48000
    const chunk = 4096
    let produced = 0
    let joined = []
    for (let sent = 0; sent < total; sent += chunk) {
      const n = Math.min(chunk, total - sent)
      const input = new Float32Array(n)
      for (let i = 0; i < n; i += 1) input[i] = Math.sin((2 * Math.PI * 440 * (sent + i)) / 48000)
      const out = r.process(input)
      produced += out.length
      joined = joined.concat(Array.from(out))
    }
    // 1 s @48k -> ~22050 Samples (± ein paar durch Chunk-Reste)
    assert.ok(Math.abs(produced - 22050) <= 4, `expected ~22050 samples, got ${produced}`)
    // Keine Sprünge an Chunk-Grenzen (max. Sample-Sprung eines 440Hz-Sinuses)
    let maxJump = 0
    for (let i = 1; i < joined.length; i += 1) maxJump = Math.max(maxJump, Math.abs(joined[i] - joined[i - 1]))
    assert.ok(maxJump < 0.3, `unexpected discontinuity ${maxJump}`)
  })
})
