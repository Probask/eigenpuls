/** Liest den offiziellen Datenexport von Whoop (ZIP oder einzelne CSV-Dateien, auch aus der deutschen App). */
import { strFromU8, unzipSync } from 'fflate'
import { emptyDay, type Day, type JournalEntry, type Sleep, type Workout } from '../types'
import { dateKey, shiftDate } from '../analysis/time'

export interface WhoopImport { days: Day[]; workouts: Workout[]; journal: JournalEntry[] }

const MAX_UNPACKED = 200 * 1024 * 1024

export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [[]]
  let cell = '', quoted = false
  const src = text.replace(/^\uFEFF/, '')
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (quoted) {
      if (c !== '"') cell += c
      else if (src[i + 1] === '"') { cell += '"'; i++ }
      else quoted = false
    } else if (c === '"') quoted = true
    else if (c === ',') { rows.at(-1)!.push(cell); cell = '' }
    else if (c === '\n') { rows.at(-1)!.push(cell); cell = ''; rows.push([]) }
    else if (c !== '\r') cell += c
  }
  rows.at(-1)!.push(cell)
  const head = rows.shift()!.map((h) => h.trim().toLowerCase())
  return rows.filter((r) => r.length > 1).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]?.trim() ?? ''])))
}

const num = (s: string | undefined) => (s ? (Number.isFinite(Number(s)) ? Number(s) : null) : null)

/** Whoop schreibt Ortszeit und die Zeitzone in eine eigene Spalte, z. B. "UTC+01:00" oder "UTCZ". */
export function whoopTime(s: string | undefined, zone: string | undefined): number | null {
  if (!s) return null
  const off = zone?.match(/([+-])(\d{2}):?(\d{2})/)
  const ms = Date.parse(`${s.replace(' ', 'T')}${off ? `${off[1]}${off[2]}:${off[3]}` : 'Z'}`)
  return Number.isNaN(ms) ? null : ms / 1000
}

function sleepFrom(r: Record<string, string>): Sleep | null {
  const zone = r['cycle timezone']
  const start = whoopTime(r['sleep onset'], zone)
  const end = whoopTime(r['wake onset'], zone)
  const asleep = num(r['asleep duration (min)'])
  if (start === null || end === null || asleep === null) return null
  return {
    start, end, asleepMin: asleep,
    lightMin: num(r['light sleep duration (min)']),
    deepMin: num(r['deep (sws) duration (min)']),
    remMin: num(r['rem duration (min)']),
    awakeMin: num(r['awake duration (min)']) ?? 0,
    efficiency: num(r['sleep efficiency %']),
  }
}

/** Datum in der Zeitzone, in der gemessen wurde: der Tag des Aufwachens. */
function dayOf(r: Record<string, string>): string | null {
  const s = r['wake onset'] || r['cycle end time']
  if (/^\d{4}-\d{2}-\d{2}/.test(s ?? '')) return s.slice(0, 10)
  // Der laufende Zyklus hat noch kein Ende. Beginnt er am Abend, gehört er zum nächsten Tag.
  const start = r['cycle start time'] ?? ''
  if (!/^\d{4}-\d{2}-\d{2} \d{2}/.test(start)) return null
  return shiftDate(start.slice(0, 10), Number(start.slice(11, 13)) >= 15 ? 1 : 0)
}

export function readWhoop(tables: Record<string, string>[][]): WhoopImport {
  const days = new Map<string, Day>()
  const workouts: Workout[] = []
  const journal: JournalEntry[] = []
  const cycleDate = new Map<string, string>()

  // Zyklen zuerst, weil Tagebuch und Nickerchen nur über den Zyklusbeginn auf einen Tag verweisen.
  for (const rows of tables) {
    if (!rows.length || !('recovery score %' in rows[0])) continue
    for (const r of rows) {
      const date = dayOf(r)
      if (!date) continue
      cycleDate.set(r['cycle start time'], date)
      const f = num(r['skin temp (fahrenheit)']) ?? num(r['skin temp (f)'])
      days.set(date, {
        ...emptyDay(date, 'whoop'),
        recovery: num(r['recovery score %']),
        rhr: num(r['resting heart rate (bpm)']),
        hrv: num(r['heart rate variability (ms)']),
        temp: num(r['skin temp (celsius)']) ?? (f === null ? null : ((f - 32) * 5) / 9),
        spo2: num(r['blood oxygen %']),
        strain: num(r['day strain']),
        kcal: num(r['energy burned (cal)']),
        maxHr: num(r['max hr (bpm)']),
        avgHr: num(r['average hr (bpm)']),
        resp: num(r['respiratory rate (rpm)']),
        sleep: sleepFrom(r),
      })
    }
  }
  for (const rows of tables) {
    if (!rows.length) continue
    if ('nap' in rows[0]) {
      for (const r of rows) {
        const day = days.get(cycleDate.get(r['cycle start time']) ?? '')
        const s = sleepFrom(r)
        if (r['nap'] === 'true' && s) day?.naps.push(s)
      }
    } else if ('workout start time' in rows[0]) {
      for (const r of rows) {
        const start = whoopTime(r['workout start time'], r['cycle timezone'])
        const end = whoopTime(r['workout end time'], r['cycle timezone'])
        if (start === null || end === null) continue
        workouts.push({
          id: `whoop-${start}`, start, end, name: r['activity name'] || 'Training', origin: 'whoop',
          strain: num(r['activity strain']), kcal: num(r['energy burned (cal)']),
          maxHr: num(r['max hr (bpm)']), avgHr: num(r['average hr (bpm)']),
        })
      }
    } else if ('question text' in rows[0]) {
      for (const r of rows) {
        const start = whoopTime(r['cycle start time'], r['cycle timezone'])
        const date = cycleDate.get(r['cycle start time']) ?? (start === null ? null : dateKey(start))
        const question = r['question text']
        if (!date || !question) continue
        journal.push({ id: `${date}|${question}`, date, question, yes: r['answered yes/no'] === 'true', note: r['notes'] || undefined })
      }
    }
  }
  if (!days.size && !workouts.length && !journal.length) throw new Error('In dieser Datei sind keine Whoop-Daten')
  return { days: [...days.values()], workouts, journal }
}

export function importWhoopFiles(files: { name: string; data: Uint8Array }[]): WhoopImport {
  const texts: string[] = []
  let budget = MAX_UNPACKED
  for (const f of files) {
    if (/\.zip$/i.test(f.name)) {
      const inner = unzipSync(f.data, {
        filter: (e) => {
          if (!/\.csv$/i.test(e.name)) return false
          budget -= e.originalSize
          if (budget < 0) throw new Error('Die ZIP-Datei ist entpackt zu gross')
          return true
        },
      })
      texts.push(...Object.values(inner).map((b) => strFromU8(b)))
    } else texts.push(strFromU8(f.data))
  }
  return readWhoop(texts.map(parseCsv))
}
