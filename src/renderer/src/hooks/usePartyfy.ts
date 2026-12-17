import { useEffect, useState } from 'react'
import type { BridgeState, Settings } from '@shared/types'

export function usePartyfy(): {
  state: BridgeState | null
  settings: Settings | null
} {
  const [state, setState] = useState<BridgeState | null>(null)
  const [settings, setSettings] = useState<Settings | null>(null)

  useEffect(() => {
    let alive = true
    void window.partyfy.getState().then((s) => {
      if (alive) setState(s)
    })
    void window.partyfy.getSettings().then((s) => {
      if (alive) setSettings(s)
    })
    const offState = window.partyfy.onState((s) => setState(s))
    const offSettings = window.partyfy.onSettings((s) => setSettings(s))
    return () => {
      alive = false
      offState()
      offSettings()
    }
  }, [])

  return { state, settings }
}
