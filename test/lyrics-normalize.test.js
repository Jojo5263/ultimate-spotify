import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  analyzeTitle,
  artistSimilarity,
  buildSearchWaterfall,
  expandUmlauts,
  normalizeQuery,
  normalizeText,
  splitCandidateArtists,
  titleSimilarity,
  trackIdForQuery
} from '../src/main/lyrics/normalize.ts'

describe('analyzeTitle', () => {
  test('extracts featured artists and cleans decorations', () => {
    const a = analyzeTitle('Song (feat. Jane Doe & Max Mustermann) [prod. by Someone]')
    assert.equal(a.clean, 'Song')
    assert.deepEqual(a.featuredArtists.sort(), ['Jane Doe', 'Max Mustermann'])

    const b = analyzeTitle('Anderer Song feat. Gastinterpret')
    assert.equal(b.clean, 'Anderer Song')
    assert.ok(b.featuredArtists.includes('Gastinterpret'))
  })

  test('remaster / radio edit / deluxe suffixes are stripped', () => {
    assert.equal(analyzeTitle('Titel - Remastered 2011').clean, 'Titel')
    assert.equal(analyzeTitle('Titel - Remastered 2011').flags.isRemaster, true)
    assert.equal(analyzeTitle('Titel (Radio Edit)').clean, 'Titel')
    assert.equal(analyzeTitle('Titel (Deluxe Edition)').clean, 'Titel')
    assert.equal(analyzeTitle('Titel (Explicit)').clean, 'Titel')
  })

  test('version flags: live / remix / acoustic / instrumental / sped-up', () => {
    assert.equal(analyzeTitle('Song (Live)').flags.isLive, true)
    assert.equal(analyzeTitle('Song - Live at Wembley').flags.isLive, true)
    assert.equal(analyzeTitle('Live Forever').flags.isLive, false)
    assert.equal(analyzeTitle('Song (Extended Remix)').flags.isRemix, true)
    assert.equal(analyzeTitle('Song (Acoustic Version)').flags.isAcoustic, true)
    assert.equal(analyzeTitle('Song (Instrumental)').flags.isInstrumental, true)
    assert.equal(analyzeTitle('Song (Sped Up)').flags.isSpedUp, true)
    assert.equal(analyzeTitle('Song (Slowed + Reverb)').flags.isSlowed, true)
  })
})

describe('normalizeText / umlauts', () => {
  test('diacritics, ampersand and punctuation normalized', () => {
    assert.equal(normalizeText('Beyoncé & Jay-Z'), 'beyonce and jay z')
    assert.equal(normalizeText('Song   (feat. X)'), 'song x')
    assert.equal(normalizeText('Straße'), 'strasse')
  })

  test('umlaut expansion variants match', () => {
    assert.equal(expandUmlauts('Mädchen Müller'), 'Maedchen Mueller')
    assert.ok(titleSimilarity('Maedchen', 'Mädchen') >= 0.9)
    assert.ok(titleSimilarity('Mädchen', 'Maedchen') >= 0.9)
    assert.ok(artistSimilarity(['Müller'], 'Mueller') >= 0.88)
  })
})

describe('artist splitting / track id', () => {
  test('multi-artist strings split', () => {
    const parts = splitCandidateArtists('A & B feat. C, D')
    assert.ok(parts.includes('A') && parts.includes('B') && parts.includes('C') && parts.includes('D'))
    assert.equal(artistSimilarity(['Adele'], 'Adele'), 1)
    assert.ok(artistSimilarity(['Adele'], 'Someone Else') < 0.45)
  })

  test('spotify uri becomes stable track id', () => {
    assert.equal(
      trackIdForQuery({ uri: 'spotify:track:4uLU6hMCjMI75M1A2tKUQC', trackName: 'X', artists: ['Y'] }),
      'spotify:4uLU6hMCjMI75M1A2tKUQC'
    )
    const a = trackIdForQuery({ trackName: 'X', artists: ['Y'], durationMs: 200000 })
    const b = trackIdForQuery({ trackName: 'x', artists: ['y'], durationMs: 200499 })
    assert.equal(a, b)
  })
})

describe('query waterfall', () => {
  test('exact first, broad.search last, variants present', () => {
    const q = normalizeQuery({
      trackName: 'Mädchen (feat. Gast) - Remastered',
      artists: ['Künstler', 'Gast'],
      albumName: 'Album',
      durationMs: 200000
    })
    const steps = buildSearchWaterfall(q)
    assert.equal(steps[0].label, 'exact')
    assert.equal(steps[0].albumName, 'Album')
    assert.ok(steps.some((s) => s.trackName.includes('Maedchen')))
    assert.ok(steps.some((s) => s.artistName === 'Künstler, Gast'))
    assert.ok(steps.at(-1).trackName.length > 0)
    // no duplicates
    const keys = steps.map((s) => `${s.trackName}|${s.artistName ?? ''}|${s.albumName ?? ''}`)
    assert.equal(new Set(keys).size, keys.length)
  })
})
