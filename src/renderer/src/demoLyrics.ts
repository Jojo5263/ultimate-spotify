import type { LyricLine, LyricsResult } from '@shared/types'

/** Lokale, zeitgetaktete Beispieltexte für den Demo-Modus (keine Netzwerkabhängigkeit). */

function makeLine(startSec: number, text: string, wordStepMs = 560): LyricLine {
  const timeMs = Math.round(startSec * 1000)
  const words = text.split(/\s+/)
  return {
    timeMs,
    text,
    words: words.map((word, index) => ({ timeMs: timeMs + index * wordStepMs, text: word }))
  }
}

function trackLyrics(lines: Array<[number, string]>, wordStepMs = 560): LyricsResult {
  return {
    status: 'found',
    synced: true,
    source: 'demo',
    hasWordSync: true,
    lines: lines.map(([sec, text]) => makeLine(sec, text, wordStepMs))
  }
}

const DEMO_LYRICS: Record<string, LyricsResult> = {
  'demo:track:1': trackLyrics(
    [
      [8, 'Die Stadt schläft ein, doch wir sind wach'],
      [15, 'Neonlicht tanzt auf dem Dach'],
      [22, 'Dein Herz schlägt im Takt der Nacht'],
      [29, 'Wir haben uns den Morgen einfach ausgedacht'],
      [36, 'Die Straßen flüstern deinen Namen'],
      [45, 'Midnight neon, wir leuchten hell'],
      [52, 'Jeder Schatten wird zu einem Stern'],
      [59, 'Midnight neon, bleib noch hier'],
      [66, 'Bis der Himmel seine Farben verliert'],
      [74, 'Wir ziehen Kreise durch die Straßenbahn'],
      [82, 'Kein Morgen kann uns heute halten'],
      [90, 'Wir lassen alle Uhren einfach stehn'],
      [98, 'Und die Lichter ziehen vorbei'],
      [106, 'Midnight neon, wir leuchten hell'],
      [113, 'Jeder Schatten wird zu einem Stern'],
      [120, 'Midnight neon, bleib noch hier'],
      [127, 'Bis der Himmel seine Farben verliert'],
      [136, 'Und wenn die Sonne kommt, dann sind wir längst zu Haus'],
      [145, 'Wir nehmen dieses Gefühl mit in jeden neuen Tag hinaus'],
      [153, 'Midnight neon, wir leuchten hell'],
      [160, 'Jeder Schatten wird zu einem Stern'],
      [167, 'Midnight neon, bleib noch hier'],
      [174, 'Bis der Himmel seine Farben verliert'],
      [181, 'Midnight neon'],
      [187, 'Midnight neon'],
      [193, 'Wir leuchten hell'],
      [200, 'Bis der Himmel seine Farben verliert']
    ],
    540
  ),
  'demo:track:2': trackLyrics(
    [
      [6, 'Der Boden bebt, die Boxen glühn'],
      [13, 'Wir lassen alles hinter uns ziehn'],
      [20, 'Bassline Fever in der Brust'],
      [27, 'Heute Nacht gibt es keine Ruh'],
      [34, 'Jeder Takt ein neuer Sprung'],
      [41, 'Bassline Fever, wir sind jung'],
      [48, 'Halt mich fest und lass dich los'],
      [55, 'Die Nacht ist groß, die Nacht ist groß'],
      [63, 'Lichter drehen sich im Kreis'],
      [71, 'Alle Stimmen werden eins'],
      [79, 'Bassline Fever in der Brust'],
      [87, 'Heute Nacht gibt es keine Ruh'],
      [95, 'Jeder Takt ein neuer Sprung'],
      [103, 'Bassline Fever, wir sind jung'],
      [112, 'Und wenn der Morgen ruft, sind wir schon weit'],
      [121, 'Wir tragen diesen Puls noch durch die nächste Zeit'],
      [130, 'Bassline Fever in der Brust'],
      [138, 'Heute Nacht gibt es keine Ruh'],
      [146, 'Jeder Takt ein neuer Sprung'],
      [154, 'Bassline Fever, wir sind jung'],
      [162, 'Bassline Fever'],
      [170, 'Bassline Fever']
    ],
    500
  ),
  'demo:track:3': trackLyrics(
    [
      [7, 'Spiegelkugel dreht sich über uns'],
      [15, 'Silber tanzt im Disco Licht'],
      [23, 'Deine Hand liegt auf der meinen'],
      [31, 'Und die Welt da draußen sieht uns nicht'],
      [40, 'Disco Fieber, zieh mich mit'],
      [48, 'Jeder Schritt ein neues Lied'],
      [56, 'Disco Fieber, bleib heut Nacht'],
      [64, 'Bis die letzte Kerze glüht'],
      [74, 'Die Stunden fliegen wie Papier'],
      [83, 'Wir schreiben unsere Namen in die Luft'],
      [92, 'Ein leiser Bass trägt uns nach Haus'],
      [101, 'Und der Glitzer bleibt noch lange in der Haut'],
      [111, 'Disco Fieber, zieh mich mit'],
      [119, 'Jeder Schritt ein neues Lied'],
      [127, 'Disco Fieber, bleib heut Nacht'],
      [135, 'Bis die letzte Kerze glüht'],
      [146, 'Dreh dich noch einmal im Kreis'],
      [155, 'Bis der Morgen leise heißt'],
      [164, 'Disco Fieber'],
      [173, 'Disco Fieber'],
      [183, 'Spiegelkugel dreht sich über uns'],
      [192, 'Silber tanzt im Disco Licht'],
      [201, 'Und wir bleiben noch ein Lied'],
      [210, 'Bis der Himmel wieder weiß wird'],
      [219, 'Disco Fieber, bleib heut Nacht']
    ],
    520
  ),
  'demo:track:4': trackLyrics(
    [
      [6, 'Der erste Strahl über den Dächern'],
      [14, 'Goldene Stille liegt auf der Stadt'],
      [22, 'Wir sitzen oben, Füße baumeln'],
      [30, 'Und keiner weiß, wie spät es schon war'],
      [40, 'Rooftop Sunrise'],
      [48, 'Fang den Morgen, wie er fällt'],
      [56, 'Rooftop Sunrise'],
      [64, 'Wir halten fest, was uns gefällt'],
      [74, 'Die Wolken brennen langsam aus'],
      [82, 'Ein neuer Tag zieht durch das Land'],
      [90, 'Wir nehmen ihn mit in unser Haus'],
      [98, 'Und lassen los, was uns nicht hält'],
      [108, 'Rooftop Sunrise'],
      [116, 'Fang den Morgen, wie er fällt'],
      [124, 'Rooftop Sunrise'],
      [132, 'Wir halten fest, was uns gefällt'],
      [142, 'Noch ein Atemzug aus Licht'],
      [151, 'Noch ein letzter Blick aufs Meer'],
      [160, 'Rooftop Sunrise'],
      [169, 'Rooftop Sunrise'],
      [178, 'Ganz langsam wird es hell'],
      [188, 'Und wir sind noch immer hier']
    ],
    560
  ),
  'demo:track:5': trackLyrics(
    [
      [5, 'Die Wände wackeln, der Boden summt'],
      [12, 'Alle Nachbarn klopfen im Takt'],
      [19, 'Lauter als der Bass, sagst du'],
      [26, 'Doch die Nacht ist noch nicht satt'],
      [34, 'Lauter als der Bass, lauter als der Bass'],
      [42, 'Heute schläft hier keiner ein'],
      [50, 'Lauter als der Bass, lauter als der Bass'],
      [58, 'Alle dürfen laut sein'],
      [67, 'Die Deckenlampe dreht sich rund'],
      [75, 'Der Kühlschrank wackelt an der Wand'],
      [83, 'Egal, wir drehen einfach auf'],
      [91, 'Bis der Morgen an die Scheiben klopft'],
      [100, 'Lauter als der Bass, lauter als der Bass'],
      [108, 'Heute schläft hier keiner ein'],
      [116, 'Lauter als der Bass, lauter als der Bass'],
      [124, 'Alle dürfen laut sein'],
      [134, 'Ein letzter Refrain für die Straße'],
      [144, 'Ein letzter Sprung durch das Wohnzimmer'],
      [154, 'Lauter als der Bass'],
      [163, 'Lauter als der Bass'],
      [172, 'Und dann ganz leise nach Haus']
    ],
    520
  ),
  'demo:track:6': trackLyrics(
    [
      [6, 'Die Lichter werfen lange Schatten'],
      [14, 'Wir drehen uns im selben Takt'],
      [22, 'Die Tanzfläche ist unser Zuhause'],
      [30, 'Bis die letzte Uhr sich dreht'],
      [39, 'Tanzfläche, Tanzfläche'],
      [47, 'Zieh mich noch einmal zu dir'],
      [55, 'Tanzfläche, Tanzfläche'],
      [63, 'Bis wir beide müde sind'],
      [73, 'Die Musik wechselt ihre Farben'],
      [82, 'Und die Menge singt uns zu'],
      [91, 'Jeder Ton trägt uns nach oben'],
      [100, 'Jeder Schritt trägt uns nach Haus'],
      [110, 'Tanzfläche, Tanzfläche'],
      [118, 'Zieh mich noch einmal zu dir'],
      [126, 'Tanzfläche, Tanzfläche'],
      [134, 'Bis wir beide müde sind'],
      [145, 'Noch ein Lied, noch eine Runde'],
      [155, 'Noch ein Händedruck zum Schluss'],
      [165, 'Tanzfläche, Tanzfläche'],
      [174, 'Bis der Morgen kommen muss'],
      [185, 'Tanzfläche'],
      [194, 'Zieh mich noch einmal zu dir'],
      [203, 'Tanzfläche, Tanzfläche'],
      [212, 'Bis wir beide müde sind']
    ],
    540
  )
}

export function getDemoLyrics(uri?: string): LyricsResult | null {
  return (uri && DEMO_LYRICS[uri]) || null
}
