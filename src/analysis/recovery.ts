import type { Day } from '../types'
import { clamp, mean, sd } from './stats'
import { shiftDate } from './time'

export type Vital = 'hrv' | 'rhr' | 'resp' | 'temp' | 'spo2'

export interface Baseline { mean: number; sd: number; n: number }

/** Kleinste angenommene Streuung, damit zufällig gleiche Nächte keine Fehlalarme auslösen */
const MIN_SD: Record<Vital, number> = { hrv: 0.08, rhr: 1.5, resp: 0.4, temp: 0.25, spo2: 0.7 }

export const NIGHTS_NEEDED = 4

/** Eigener Normalbereich aus den letzten 30 Tagen vor dem Datum. HRV logarithmisch, weil schief verteilt. */
export function baseline(days: Day[], date: string, v: Vital): Baseline | null {
  const target = days.find((d) => d.date === date)
  // Nach einer langen Pause beschreibt der alte Bereich den Körper von heute nicht mehr.
  const oldest = shiftDate(date, -60)
  const vals = days
    // Whoop rechnet anders als wir. Gemischt wird erst, wenn es noch keine eigenen Nächte gibt.
    .filter((d) => d.date < date && d.date >= oldest && d[v] !== null)
    .sort((a, b) => (a.date < b.date ? 1 : -1))
    .slice(0, 30)
  const same = vals.filter((d) => !target || d.origin === target.origin)
  const use = (same.length >= NIGHTS_NEEDED ? same : vals).map((d) => (v === 'hrv' ? Math.log(d.hrv!) : d[v]!))
  if (use.length < NIGHTS_NEEDED) return null
  return { mean: mean(use), sd: Math.max(sd(use), MIN_SD[v]), n: use.length }
}

export function zScore(day: Day, b: Baseline | null, v: Vital): number | null {
  if (!b || day[v] === null) return null
  return ((v === 'hrv' ? Math.log(day.hrv!) : day[v]!) - b.mean) / b.sd
}

/**
 * Erholung 0 bis 100. HRV zählt am meisten, dann Ruhepuls, Schlaf und Atmung. 60 bedeutet "wie üblich".
 * Eigene, offengelegte Formel, nicht die von Whoop.
 */
export function recovery(day: Day, days: Day[], sleepNeedMin: number): number | null {
  const z = (v: Vital) => zScore(day, baseline(days, day.date, v), v)
  const hrv = z('hrv')
  const rhr = z('rhr')
  if (rhr === null && hrv === null) return null
  const parts: [number, number][] = []
  if (hrv !== null) parts.push([0.55, clamp(hrv, -3, 3)])
  if (rhr !== null) parts.push([0.25, clamp(-rhr, -3, 3)])
  const resp = z('resp')
  if (resp !== null) parts.push([0.05, -Math.abs(clamp(resp, -3, 3))])
  if (day.sleep) parts.push([0.15, clamp((day.sleep.asleepMin / sleepNeedMin - 0.9) * 8, -3, 1.5)])
  const weight = parts.reduce((s, [w]) => s + w, 0)
  const score = parts.reduce((s, [w, x]) => s + w * x, 0) / weight
  return Math.round(clamp(100 / (1 + Math.exp(-(score * 1.3 + 0.405))), 1, 99))
}

export interface Alert { vital: Vital; z: number; value: number; usual: number }

/** Werte, die deutlich vom eigenen Normalbereich abweichen. Ein Hinweis, keine Diagnose. */
export function alerts(day: Day, days: Day[]): Alert[] {
  const out: Alert[] = []
  for (const v of ['hrv', 'rhr', 'resp', 'temp', 'spo2'] as Vital[]) {
    const b = baseline(days, day.date, v)
    const z = zScore(day, b, v)
    if (z !== null && Math.abs(z) >= 2) out.push({ vital: v, z, value: day[v]!, usual: v === 'hrv' ? Math.exp(b!.mean) : b!.mean })
  }
  return out
}

/** Schlafbedarf heute: Grundbedarf, ein Viertel des Defizits der letzten 7 Nächte, Zuschlag für Belastung. */
export function sleepNeed(date: string, days: Day[], base: number): { need: number; debt: number } {
  const recent = days.filter((d) => d.date <= date && d.date > shiftDate(date, -7) && d.sleep).sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 7)
  const slept = (d: Day) => d.sleep!.asleepMin + d.naps.reduce((s, n) => s + n.asleepMin, 0)
  const debt = Math.max(0, recent.reduce((s, d) => s + base - slept(d), 0))
  const strainToday = days.find((d) => d.date === date)?.strain ?? 0
  return { need: Math.min(base + debt / 4 + Math.max(0, strainToday - 10) * 4, base + 120), debt }
}

/** Empfohlener Belastungsbereich für heute */
export function strainTarget(rec: number): [number, number] {
  const mid = 7 + (rec / 100) * 10
  return [Math.round(mid - 2), Math.round(mid + 2)]
}
