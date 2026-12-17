import type { QueueEntry, TrackInfo } from '@shared/types'

function svgCover(id: string, h1: number, h2: number, label: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="640" viewBox="0 0 640 640">
  <defs>
    <linearGradient id="g-${id}" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="hsl(${h1} 95% 56%)"/>
      <stop offset="0.55" stop-color="hsl(${(h1 + h2) / 2} 92% 46%)"/>
      <stop offset="1" stop-color="hsl(${h2} 90% 34%)"/>
    </linearGradient>
    <radialGradient id="r-${id}" cx="0.28" cy="0.22" r="0.85">
      <stop offset="0" stop-color="#ffffff" stop-opacity="0.55"/>
      <stop offset="1" stop-color="#ffffff" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="640" height="640" fill="url(#g-${id})"/>
  <g fill="none" stroke="#ffffff" stroke-opacity="0.28">
    <circle cx="320" cy="300" r="210" stroke-width="2"/>
    <circle cx="320" cy="300" r="164" stroke-width="10" stroke-opacity="0.16"/>
    <circle cx="320" cy="300" r="118" stroke-width="2"/>
    <circle cx="320" cy="300" r="72" stroke-width="16" stroke-opacity="0.2"/>
  </g>
  <circle cx="320" cy="300" r="46" fill="hsl(${h2} 95% 64%)"/>
  <circle cx="320" cy="300" r="10" fill="#0a0412"/>
  <path d="M0 470 C 160 410, 300 540, 640 430 L640 640 L0 640 Z" fill="hsl(${h2} 90% 22%)" fill-opacity="0.55"/>
  <text x="320" y="592" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="900" font-size="40" letter-spacing="8" fill="#ffffff">${label}</text>
  <rect width="640" height="640" fill="url(#r-${id})"/>
</svg>`
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

export const DEMO_TRACKS: TrackInfo[] = [
  {
    uri: 'demo:track:1',
    name: 'Midnight Neon',
    artists: ['Aurora Drive'],
    album: 'Afterhours',
    cover: svgCover('1', 292, 196, 'AFTERHOURS'),
    durationMs: 214000,
    explicit: false
  },
  {
    uri: 'demo:track:2',
    name: 'Bassline Fever',
    artists: ['Klangwerk', 'Mira Sol'],
    album: 'Club Kollaps',
    cover: svgCover('2', 168, 318, 'CLUB KOLLAPS'),
    durationMs: 188000,
    explicit: true
  },
  {
    uri: 'demo:track:3',
    name: 'Disco Fieber',
    artists: ['Nova & Schmidt'],
    album: 'Spiegelkugel',
    cover: svgCover('3', 38, 322, 'SPIEGELKUGEL'),
    durationMs: 236000,
    explicit: false
  },
  {
    uri: 'demo:track:4',
    name: 'Rooftop Sunrise',
    artists: ['Elektra'],
    album: 'Goldene Stunde',
    cover: svgCover('4', 18, 46, 'GOLDENE STUNDE'),
    durationMs: 201000,
    explicit: false
  },
  {
    uri: 'demo:track:5',
    name: 'Lauter Als Der Bass',
    artists: ['Die Nachbarn'],
    album: 'Zimmerlautstärke',
    cover: svgCover('5', 262, 20, 'ZIMMERLAUTSTAERKE'),
    durationMs: 195000,
    explicit: false
  },
  {
    uri: 'demo:track:6',
    name: 'Tanzfläche',
    artists: ['Synthese', 'Lio'],
    album: 'Bis Morgen Früh',
    cover: svgCover('6', 142, 268, 'BIS MORGEN FRUEH'),
    durationMs: 226000,
    explicit: false
  }
]

function entryFor(index: number, source: QueueEntry['source']): QueueEntry {
  const track = DEMO_TRACKS[((index % DEMO_TRACKS.length) + DEMO_TRACKS.length) % DEMO_TRACKS.length]
  return { uid: `demo:uid:${index}`, source, track }
}

export function buildDemoQueue(currentIndex: number): { previous: QueueEntry[]; upcoming: QueueEntry[] } {
  const previous: QueueEntry[] = [
    entryFor(currentIndex - 1, 'context'),
    entryFor(currentIndex - 2, 'queue'),
    entryFor(currentIndex - 3, 'context')
  ]
  const upcoming: QueueEntry[] = [
    entryFor(currentIndex + 1, 'queue'),
    entryFor(currentIndex + 2, 'queue'),
    entryFor(currentIndex + 3, 'context'),
    entryFor(currentIndex + 4, 'queue'),
    entryFor(currentIndex + 5, 'context'),
    entryFor(currentIndex + 6, 'autoplay')
  ]
  return { previous, upcoming }
}

export const DEMO_CONTEXT = 'Demo Session · Wohnzimmer'
