import type { Day, JournalEntry, Profile } from '../types'
import { analyzeDay, dayRange } from '../analysis/day'
import { recovery } from '../analysis/recovery'
import { mean, median } from '../analysis/stats'
import { at, dateKey } from '../analysis/time'
import type { Db } from './db'

/**
 * Ein Tag kann doppelt vorliegen, solange Whoop noch läuft. Hat die eigene Messung eine Nacht, gilt sie.
 * Sonst gilt Whoop. Werte beider Quellen werden nicht gemischt, weil sie verschieden berechnet sind.
 */
export function mergeDays(days: Day[]): Day[] {
  const map = new Map<string, Day>()
  for (const d of days) {
    const old = map.get(d.date)
    if (!old) { map.set(d.date, d); continue }
    const [whoop, own] = d.origin === 'whoop' ? [d, old] : [old, d]
    map.set(d.date, own.sleep || !whoop.sleep ? own : whoop)
  }
  return [...map.values()].sort((a, b) => (a.date < b.date ? -1 : 1))
}

/** Wertet Rohdaten ab einem Zeitpunkt neu aus. Reihenfolge zählt, weil Erholung auf früheren Tagen beruht. */
export async function recompute(db: Db, profile: Profile, since: number, origin: Day['origin'] = 'eigen'): Promise<void> {
  const dates = new Set<string>()
  for (const t of await db.blockTimes()) {
    if (t < since - 600) continue
    dates.add(dateKey(t))
    // Daten vom Abend gehören auch zur Nacht des nächsten Tages.
    dates.add(dateKey(t + 6 * 3600))
  }
  const stored = await db.days()
  for (const date of [...dates].sort()) {
    const known = mergeDays(stored)
    const rests = known.filter((d) => d.date < date && d.rhr !== null).slice(-14).map((d) => d.rhr!)
    const [from, to] = dayRange(date)
    const result = analyzeDay(date, await db.samples(from, to), profile, rests.length ? median(rests) : null, origin)
    if (!result) continue
    const { day, workouts } = result
    // Nach einer Rücksicherung fehlen Sekundendaten. Dann bleibt der vollständigere Tag stehen.
    const old = stored.find((d) => d.date === date && d.origin === origin)
    if (old && old.coverageMin > day.coverageMin) continue
    day.recovery = day.sleep ? recovery(day, [...known.filter((d) => d.date !== date), day], profile.sleepNeedMin) : null
    await db.putDays([day])
    await db.replaceDetected(at(date, 0), at(date, 0, 1), workouts)
    const i = stored.findIndex((d) => d.date === date && d.origin === origin)
    if (i >= 0) stored[i] = day
    else stored.push(day)
  }
}

export interface Effect { question: string; diff: number; yes: number; no: number }

/** Erholung an Tagen mit und ohne Gewohnheit. Erst ab 4 Tagen auf jeder Seite, sonst ist es Zufall. */
export function journalEffects(journal: JournalEntry[], days: Day[]): Effect[] {
  const rec = new Map(days.flatMap((d) => (d.recovery === null ? [] : [[d.date, d.recovery] as const])))
  const groups = new Map<string, { yes: number[]; no: number[] }>()
  for (const j of journal) {
    const r = rec.get(j.date)
    if (r === undefined) continue
    const g = groups.get(j.question) ?? { yes: [], no: [] }
    ;(j.yes ? g.yes : g.no).push(r)
    groups.set(j.question, g)
  }
  return [...groups]
    .filter(([, g]) => g.yes.length >= 4 && g.no.length >= 4)
    .map(([question, g]) => ({ question, diff: Math.round(mean(g.yes) - mean(g.no)), yes: g.yes.length, no: g.no.length }))
    .sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff))
}

const CSV_FIELDS: [string, (d: Day) => unknown][] = [
  ['Datum', (d) => d.date], ['Quelle', (d) => d.origin], ['Erholung %', (d) => d.recovery], ['HRV ms', (d) => d.hrv],
  ['Ruhepuls', (d) => d.rhr], ['Atemfrequenz', (d) => d.resp], ['Hauttemperatur C', (d) => d.temp], ['SpO2 %', (d) => d.spo2],
  ['Belastung', (d) => d.strain], ['Kalorien', (d) => d.kcal], ['Schritte', (d) => d.steps], ['Puls Schnitt', (d) => d.avgHr],
  ['Puls max', (d) => d.maxHr], ['Schlaf min', (d) => d.sleep?.asleepMin], ['Leicht min', (d) => d.sleep?.lightMin],
  ['Tief min', (d) => d.sleep?.deepMin], ['REM min', (d) => d.sleep?.remMin], ['Wach min', (d) => d.sleep?.awakeMin],
]

export function daysToCsv(days: Day[]): string {
  const cell = (x: unknown) => (typeof x === 'number' ? String(Math.round(x * 100) / 100) : (x ?? ''))
  return [CSV_FIELDS.map(([h]) => h), ...days.map((d) => CSV_FIELDS.map(([, f]) => cell(f(d))))].map((r) => r.join(',')).join('\r\n')
}
