import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { EventEmitter } from 'node:events'
import { SonosStreamService } from '../sonosStream.js'

function fakeChild() {
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.kill = () => child.emit('exit', 0, null)
  return child
}

describe('SonosStreamService', () => {
  test('serves ffmpeg chunks only on the token path, 404 elsewhere', async () => {
    const child = fakeChild()
    let spawned = null
    const service = new SonosStreamService({
      token: 'test-token',
      spawnFn: (command, args) => {
        spawned = { command, args }
        return child
      }
    })
    await service.start()
    try {
      assert.equal(service.running, true)
      assert.ok(service.port > 0)
      assert.match(spawned.command, /ffmpeg/)
      assert.ok(spawned.args.includes('UltimateMaster.monitor'))
      assert.ok(spawned.args.includes('libmp3lame'))

      const url = service.urlFor('127.0.0.1')
      assert.match(url, /\/stream\/test-token\.mp3$/)

      const controller = new AbortController()
      const res = await fetch(url, { signal: controller.signal })
      assert.equal(res.status, 200)
      assert.match(res.headers.get('content-type') || '', /audio\/mpeg/)
      const reader = res.body.getReader()
      const pending = reader.read()
      child.stdout.emit('data', Buffer.from('FAKE-MP3-FRAME'))
      const { value } = await pending
      assert.equal(Buffer.from(value).toString(), 'FAKE-MP3-FRAME')
      controller.abort()

      const wrong = await fetch(`http://127.0.0.1:${service.port}/nope`, { method: 'GET' })
      assert.equal(wrong.status, 404)
    } finally {
      await service.stop()
    }
    assert.equal(service.running, false)
  })

  test('unexpected ffmpeg exit marks the service not running with an error', async () => {
    const child = fakeChild()
    const service = new SonosStreamService({ spawnFn: () => child })
    await service.start()
    child.stderr.emit('data', Buffer.from('Connection refused\n'))
    child.emit('exit', 1, null)
    assert.equal(service.running, false)
    assert.match(service.lastError || '', /ffmpeg beendet \(Code 1\)/)
    await service.stop()
  })
})
