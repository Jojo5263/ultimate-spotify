import { AudioReactiveEngine } from './audioEngine.ts'
import {
  RECOMMENDED_VISUAL_SETTINGS,
  TECHNO_VISUAL_SETTINGS,
  CALM_VISUAL_SETTINGS,
  clampVisualSensitivity,
  clampVisualReactionsPerBeat,
  clampFixedBpm,
  clampBpmGridStrength,
  clampNumber
} from './config.ts'
import type { Settings, VisualStyleProfile } from '@shared/types'

type PresetName = 'party' | 'techno' | 'calm'

function applyPreset(engine: AudioReactiveEngine, preset: PresetName): void {
  const p = preset === 'party' ? RECOMMENDED_VISUAL_SETTINGS : preset === 'techno' ? TECHNO_VISUAL_SETTINGS : CALM_VISUAL_SETTINGS
  engine.setBassGain(clampNumber(p.visualBassGain, 0, 2, 1))
  engine.setMidGain(clampNumber(p.visualMidGain, 0, 2, 1))
  engine.setHighGain(clampNumber(p.visualHighGain, 0, 2, 1))
  engine.setPunch(clampNumber(p.visualPunch, 0, 4, 1))
  engine.setSpeed(clampNumber(p.visualSpeed, 0.1, 2, 1))
  engine.setBeamScale(clampNumber(p.visualBeamScale, 0, 2, 1))
  engine.setJumpScale(clampNumber(p.visualJumpScale, 0, 2, 1))
  engine.setHoldScale(clampNumber(p.visualHoldScale, 0, 1, 1))
  engine.setGentle(p.visualGentle ?? false)
  engine.setStyle((p.visualStyle as VisualStyleProfile) ?? 'balanced')
  engine.setReducedMotion(p.visualReducedMotion ?? false)
}

export function createAudioEngine(settings: Settings, preset?: PresetName): AudioReactiveEngine {
  const engine = new AudioReactiveEngine()
  engine.setSensitivity(clampVisualSensitivity(settings.visualSensitivity))
  engine.setReactionsPerBeat(clampVisualReactionsPerBeat(settings.visualReactionsPerBeat))
  engine.setFixedBpm(clampFixedBpm(settings.visualFixedBpm))
  engine.setBpmGridStrength(clampBpmGridStrength(settings.bpmGridStrength))
  engine.setBassGain(clampNumber(settings.visualBassGain, 0, 2, 1))
  engine.setMidGain(clampNumber(settings.visualMidGain, 0, 2, 1))
  engine.setHighGain(clampNumber(settings.visualHighGain, 0, 2, 1))
  engine.setPunch(clampNumber(settings.visualPunch, 0, 4, 1))
  engine.setSpeed(clampNumber(settings.visualSpeed, 0.1, 2, 1))
  engine.setBeamScale(clampNumber(settings.visualBeamScale, 0, 2, 1))
  engine.setJumpScale(clampNumber(settings.visualJumpScale, 0, 2, 1))
  engine.setHoldScale(clampNumber(settings.visualHoldScale, 0, 1, 1))
  engine.setGentle(settings.visualGentle ?? false)
  engine.setStyle((settings.visualStyle as VisualStyleProfile) ?? 'balanced')
  engine.setReducedMotion(settings.visualReducedMotion ?? false)
  engine.setDbBpmEnabled(settings.visualDbBpmEnabled ?? false)
  if (preset) applyPreset(engine, preset)
  return engine
}
