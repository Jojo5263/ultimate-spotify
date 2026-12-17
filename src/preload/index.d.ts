import type { PartyfyApi } from '../shared/types'

declare global {
  interface Window {
    partyfy: PartyfyApi
  }
}

export {}
