import type { ChildProcess } from 'node:child_process'

export declare class SonosStreamService {
  constructor(options?: {
    masterSink?: string
    host?: string
    port?: number
    ffmpegPath?: string
    bitrate?: string
    token?: string
    spawnFn?: (command: string, args: string[]) => ChildProcess
  })
  readonly running: boolean
  readonly port: number
  readonly path: string
  hostIp: string | null
  lastError: string | null
  urlFor(hostIp: string): string
  start(): Promise<number>
  stop(): Promise<void>
}
