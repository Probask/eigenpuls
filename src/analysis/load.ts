import type { Profile, Sample, Workout } from '../types'
import type { Minute } from './minutes'
import { clamp, mean } from './stats'

/** Tanaka et al. 2001: 208 - 0.7 x Alter */
export function maxHeartRate(p: Profile, year = new Date().getFullYear()): number {
  if (p.maxHr) return p.maxHr
  return p.birthYear ? Math.round(208 - 0.7 * (year - p.birthYear)) : 190
}

/**
 * Trainingsimpuls nach Banister 1991, auf 0 bis 21 gestaucht. Die Stauchung ist unsere eigene Wahl:
 * ein ruhiger Tag liegt unter 5, eine Stunde hartes Training bei etwa 14. Nicht die Formel von Whoop.
 */
export function strain(minutes: Minute[], rest: number, max: number, sex: Profile['sex']): number {
  const [a, b] = sex === 'w' ? [0.86, 1.67] : sex === 'm' ? [0.64, 1.92] : [0.75, 1.8]
  let trimp = 0
  for (const m of minutes) {
    const x = clamp((m.hr - rest) / (max - rest), 0, 1)
    // Unter 20 Prozent der Reserve ist es Ruhe, nicht Belastung.
    if (x >= 0.2) trimp += x * a * Math.exp(b * x)
  }
  return 21 * (1 - Math.exp(-trimp / 110))
}

export const ZONES = [
  { name: 'Erholung', from: 0.5 }, { name: 'Leicht', from: 0.6 }, { name: 'Aerob', from: 0.7 },
  { name: 'Schwelle', from: 0.8 }, { name: 'Maximal', from: 0.9 },
]

export function zoneMinutes(minutes: Minute[], max: number): number[] {
  const out = ZONES.map(() => 0)
  for (const m of minutes) {
    for (let i = ZONES.length - 1; i >= 0; i--) if (m.hr >= ZONES[i].from * max) { out[i]++; break }
  }
  return out
}

/**
 * Energieverbrauch: Grundumsatz pro Minute, bei erhöhtem Puls nach Keytel et al. 2005.
 * Nur mit vollständigem Profil, sonst wäre die Zahl geraten.
 */
export function calories(minutes: Minute[], p: Profile, max: number, year = new Date().getFullYear()): number | null {
  if (!p.birthYear || !p.sex || !p.weightKg) return null
  const age = year - p.birthYear
  const basal = p.weightKg * (p.sex === 'm' ? 1 : 0.9) / 60
  let sum = 0
  for (const m of minutes) {
    const active = p.sex === 'm'
      ? (-55.0969 + 0.6309 * m.hr + 0.1988 * p.weightKg + 0.2017 * age) / 4.184
      : (-20.4022 + 0.4472 * m.hr - 0.1263 * p.weightKg + 0.074 * age) / 4.184
    sum += m.hr >= 0.5 * max ? Math.max(basal, active) : basal * 1.2
  }
  return Math.round(sum)
}

/** Summiert den überlaufenden 16-Bit-Zähler. Sprünge über 10 Schritte pro Sekunde sind ein Neustart, kein Gehen. */
export function countSteps(samples: Sample[]): number | null {
  let total = 0, last: Sample | null = null, seen = false
  for (const s of samples) {
    if (s.steps === undefined) continue
    seen = true
    if (last) {
      const d = (s.steps - last.steps! + 65536) % 65536
      if (d <= Math.max(1, s.t - last.t) * 10 && d < 20000) total += d
    }
    last = s
  }
  return seen ? total : null
}

/** Erkennt Training: mindestens 12 Minuten über 40 Prozent der Pulsreserve, kurze Pausen erlaubt. */
export function findWorkouts(minutes: Minute[], rest: number, p: Profile): Workout[] {
  const max = maxHeartRate(p)
  const limit = rest + 0.4 * (max - rest)
  const out: Workout[] = []
  let block: Minute[] = []
  const flush = () => {
    while (block.length && block.at(-1)!.hr < limit) block.pop()
    if (block.length >= 12) out.push(workoutFrom(block, rest, p, 'Training', 'erkannt'))
    block = []
  }
  for (const m of minutes) {
    const lastHigh = block.findLast((x) => x.hr >= limit)
    if (lastHigh && m.t - lastHigh.t > 4 * 60) flush()
    if (m.hr >= limit || block.length) block.push(m)
  }
  flush()
  return out
}

export function workoutFrom(minutes: Minute[], rest: number, p: Profile, name: string, origin: Workout['origin']): Workout {
  const max = maxHeartRate(p)
  const start = minutes[0].t
  return {
    id: `${origin}-${start}`, start, end: minutes.at(-1)!.t + 60, name, origin,
    avgHr: Math.round(mean(minutes.map((m) => m.hr))),
    maxHr: Math.max(...minutes.map((m) => m.hrMax)),
    strain: strain(minutes, rest, max, p.sex),
    kcal: calories(minutes, p, max),
  }
}
