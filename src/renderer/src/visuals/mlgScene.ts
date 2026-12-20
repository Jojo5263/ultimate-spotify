import { TriangleEyeScene } from './illuminatiScene.ts'

/**
 * MLG-Szene (eigenständig, getrennt von Illuminati): hypersaturiertes
 * Neon, volle RGB-Splits, Glitch-Slices auf Snare-Akzente, Blasen,
 * Neon-Funkeln und Sonnenbrille auf dem Auge beim Drop – der
 * MLG-Montage-Look als Audio-Visual. Im Auto-Modus die energische
 * Szene für Drops (Konzert-Profil), als Einzelscreen „MLG“ wählbar.
 */
export class MlgScene extends TriangleEyeScene {
  constructor() {
    super({
      id: 'mlg',
      name: 'MLG · Illuminati',
      category: 'mlg',
      splitStrength: 1.6,
      glitchSlices: true,
      shades: true,
      particles: 'bubbles',
      sparkleCount: 12,
      sparkleNeon: true,
      goldMix: 0.25,
      rayAlpha: 0.08,
      ringSpeed: 1.5,
      glyphNeon: true,
      label: {
        text: 'MLG',
        sub: 'ILLUMINATI CONFIRMED',
        weight: 'italic 900',
        family: 'system-ui, sans-serif',
        sizeFactor: 2.4,
        rgbCopies: true
      }
    })
  }
}
