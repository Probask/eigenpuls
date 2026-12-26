/** Ein Messpunkt, höchstens einer pro Sekunde. */
export interface Sample {
  /** Unix-Sekunden */
  t: number
  hr: number
  /** Abstände zwischen Herzschlägen in ms */
  rr: number[]
  /** live = Standard-Pulsprofil, band = aus dem Speicher des Armbands */
  src: 'live' | 'band'
  /** Bewegung in g, ohne Schwerkraft */
  motion?: number
  /** Hauttemperatur in Grad Celsius */
  temp?: number
  /** Fortlaufender Schrittzähler des Armbands (16 Bit, läuft über) */
  steps?: number
  /** Zustand laut Armband: 0 wach, 1 ruhig, 2 schläft, 3 auf */
  state?: number
  /** Bewegungsart laut Armband: 0 steht, 1 geht, 2 rennt */
  activity?: number
}

export type Stage = 'wach' | 'leicht' | 'tief' | 'rem'

export interface Sleep {
  start: number
  end: number
  asleepMin: number
  lightMin: number | null
  deepMin: number | null
  remMin: number | null
  awakeMin: number
  /** Schlafanteil an der Zeit im Bett, 0 bis 100 */
  efficiency: number | null
  /** Phase pro Minute, nur bei eigener Auswertung */
  stages?: Stage[]
}

export interface Workout {
  id: string
  start: number
  end: number
  name: string
  avgHr: number | null
  maxHr: number | null
  strain: number | null
  kcal: number | null
  steps?: number | null
  origin: 'whoop' | 'manuell' | 'erkannt'
  /** Von Hand gelöscht. Bleibt gespeichert, damit es nicht erneut erkannt wird. */
  hidden?: boolean
}

export interface Day {
  /** Lokales Datum JJJJ-MM-TT, bei Schlaf der Tag des Aufwachens */
  date: string
  origin: 'whoop' | 'eigen' | 'demo'
  recovery: number | null
  hrv: number | null
  rhr: number | null
  resp: number | null
  temp: number | null
  /** Kommt nur aus dem Whoop-Export, das Armband liefert keinen gesicherten Wert */
  spo2: number | null
  /** 0 bis 21 */
  strain: number | null
  kcal: number | null
  steps: number | null
  avgHr: number | null
  maxHr: number | null
  sleep: Sleep | null
  naps: Sleep[]
  /** Minuten mit Pulsdaten, zeigt wie vollständig der Tag ist */
  coverageMin: number
}

export interface JournalEntry {
  /** date|frage */
  id: string
  date: string
  question: string
  yes: boolean
  note?: string
}

export interface Profile {
  birthYear: number | null
  sex: 'm' | 'w' | null
  weightKg: number | null
  maxHr: number | null
  sleepNeedMin: number
}

export const DEFAULT_PROFILE: Profile = {
  birthYear: null,
  sex: null,
  weightKg: null,
  maxHr: null,
  sleepNeedMin: 480,
}

export function emptyDay(date: string, origin: Day['origin']): Day {
  return {
    date, origin, recovery: null, hrv: null, rhr: null, resp: null, temp: null, spo2: null, strain: null,
    kcal: null, steps: null, avgHr: null, maxHr: null, sleep: null, naps: [], coverageMin: 0,
  }
}
