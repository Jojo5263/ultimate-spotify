/**
 * Deterministische, framerate-unabhängige Second-Order-Federphysik.
 *
 * Integration mit festen 1/240-s-Substeps: 60 Hz (4 Substeps) und 120 Hz
 * (2 Substeps) liefern exakt denselben Kurvenverlauf über eine Sekunde.
 * Pure Funktionen/Klasse (testbar, ohne DOM).
 */

export type SpringState = { value: number; vel: number }

export type SpringParams = {
  stiffness: number
  damping: number
}

/** Semitt-Implizites Euler über einen Schritt h. */
function integrateSpring(
  state: SpringState,
  target: number,
  h: number,
  stiffness: number,
  damping: number
): void {
  state.vel += (stiffness * (target - state.value) - damping * state.vel) * h
  state.value += state.vel * h
}

/**
 * Ein Feder-Schritt für beliebiges dt. Teilt dt in gleich große Substeps
 * (max. 1/240 s), damit 60/120 Hz identisch laufen. Mutiert `state` NICHT,
 * gibt den neuen Zustand zurück.
 */
export function springStep(
  state: SpringState,
  target: number,
  dtSec: number,
  stiffness: number,
  damping: number
): SpringState {
  const next: SpringState = { value: state.value, vel: state.vel }
  const dt = Math.max(0, Math.min(0.05, dtSec))
  if (dt <= 0) return next
  const steps = Math.max(1, Math.ceil(dt / (1 / 240) - 1e-9))
  const h = dt / steps
  for (let i = 0; i < steps; i += 1) integrateSpring(next, target, h, stiffness, damping)
  return next
}

/**
 * Federparameter, deren Rückkehrzeit an ein Viertel-Beat-Intervall
 * gekoppelt ist (z. B. 0.65 * quarterMs). Liefert kritisch-nahe Dämpfung.
 */
export function beatSpringParams(quarterMs: number, durationFraction = 0.65, dampingRatio = 0.78): SpringParams {
  const quarterSec = Math.max(0.12, Math.min(1.2, quarterMs / 1000))
  const settleSec = Math.max(0.08, quarterSec * durationFraction)
  const omega = (2 * Math.PI) / (settleSec * 2)
  return { stiffness: omega * omega, damping: 2 * dampingRatio * omega }
}

/** Zustandsbehaftete Feder für Szenen (mutiert intern über springStep). */
export class Spring {
  value: number
  vel = 0

  constructor(initial = 0) {
    this.value = initial
  }

  step(target: number, dtSec: number, params: SpringParams): number {
    const next = springStep({ value: this.value, vel: this.vel }, target, dtSec, params.stiffness, params.damping)
    this.value = next.value
    this.vel = next.vel
    return this.value
  }

  reset(value = 0): void {
    this.value = value
    this.vel = 0
  }
}

/**
 * Exponentielle Annäherung (framerate-unabhängig): exakte Lösung von
 * dv/dt = (target - v) / tau unabhängig von der Schrittweite.
 */
export function expApproach(current: number, target: number, dtSec: number, tauSec: number): number {
  if (tauSec <= 0) return target
  const k = 1 - Math.exp(-Math.max(0, dtSec) / tauSec)
  return current + (target - current) * k
}
