import { fetchAmllCandidates } from '../../amll.ts'
import type { LyricsProvider } from '../types.ts'

export function createAmllProvider(timeoutMs = 5000): LyricsProvider {
  return {
    id: 'amll',
    name: 'AMLL',
    priority: 20,
    tier: 1,
    supportsSynced: true,
    supportsWordSync: true,
    requiresConfig: false,
    timeoutMs,
    async search(query, signal) {
      return fetchAmllCandidates(query, signal)
    }
  }
}
