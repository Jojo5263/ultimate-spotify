import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { join } from 'node:path'
import {
  WindowsSoloistService,
  isLocalSoloistUrl,
  soloistBuildExpiry,
  soloistWsAddrFromUrl
} from '../src/main/soloistWindows.ts'
import { soloistPathsFor } from '../src/main/platform.ts'

describe('soloistWsAddrFromUrl', () => {
  test('ws URL -> host:port for --ws', () => {
    assert.equal(soloistWsAddrFromUrl('ws://127.0.0.1:9090'), '127.0.0.1:9090')
    assert.equal(soloistWsAddrFromUrl('ws://localhost:9091'), 'localhost:9091')
    assert.equal(soloistWsAddrFromUrl('ws://192.168.1.20:9090'), '192.168.1.20:9090')
  })

  test('defaults: port 9090, host 127.0.0.1, 0.0.0.0 -> loopback', () => {
    assert.equal(soloistWsAddrFromUrl('ws://127.0.0.1'), '127.0.0.1:9090')
    assert.equal(soloistWsAddrFromUrl('ws://0.0.0.0:9090'), '127.0.0.1:9090')
    assert.equal(soloistWsAddrFromUrl(''), '127.0.0.1:9090')
    assert.equal(soloistWsAddrFromUrl('keine-url'), '127.0.0.1:9090')
  })
})

describe('isLocalSoloistUrl', () => {
  test('loopback hosts are local, network hosts are remote', () => {
    assert.equal(isLocalSoloistUrl('ws://127.0.0.1:9090'), true)
    assert.equal(isLocalSoloistUrl('ws://localhost:9090'), true)
    assert.equal(isLocalSoloistUrl('ws://[::1]:9090'), true)
    assert.equal(isLocalSoloistUrl('ws://192.168.1.20:9090'), false)
    assert.equal(isLocalSoloistUrl('ws://soloist.local:9090'), false)
    assert.equal(isLocalSoloistUrl('unsinn'), false)
  })
})

describe('soloistBuildExpiry (90 Tage)', () => {
  test('expires exactly 90 days after build timestamp', () => {
    const build = 1797811283 // soloist 2.0.0.41 (windows/x86_64)
    const exp = soloistBuildExpiry(build, build)
    assert.equal(exp.expired, false)
    assert.equal(exp.daysLeft, 90)
    assert.equal(exp.expiresAt.getTime(), (build + 90 * 86400) * 1000)
  })

  test('expired after the lifetime', () => {
    const build = 1000000000
    const exp = soloistBuildExpiry(build, build + 91 * 86400)
    assert.equal(exp.expired, true)
    assert.ok(exp.daysLeft < 0)
  })
})

describe('WindowsSoloistService paths', () => {
  test('uses %LOCALAPPDATA%\\soloist layout from platform paths', () => {
    const home = join('fakehome')
    const paths = soloistPathsFor('win32', { LOCALAPPDATA: join(home, 'AppData', 'Local') }, home)
    const svc = new WindowsSoloistService({ paths })
    assert.equal(svc.paths.exePath, join(home, 'AppData', 'Local', 'soloist', 'soloist.exe'))
    assert.equal(svc.installed, false)
    assert.equal(svc.running, false)
    svc.stop() // no-op, kein Wurf ohne laufenden Prozess
  })
})
