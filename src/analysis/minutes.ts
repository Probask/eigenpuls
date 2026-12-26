import type { Sample } from '../types'
import { mean } from './stats'

export interface Minute { t: number; hr: number; hrMax: number; hrSpread: number; motion: number | null; state: number | null; walk: number; run: number }

export function toMinutes(samples: Sample[]): Minute[] {
  const map = new Map<number, Sample[]>()
  for (const s of samples) {
    if (s.hr < 25 || s.hr > 240) continue
    const k = Math.floor(s.t / 60) * 60
    const m = map.get(k)
    if (m) m.push(s)
    else map.set(k, [s])
  }
  return [...map].sort((a, b) => a[0] - b[0]).map(([t, ss]) => {
    const hrs = ss.map((s) => s.hr)
    const motions = ss.flatMap((s) => (s.motion === undefined ? [] : [s.motion]))
    const states = ss.flatMap((s) => (s.state === undefined ? [] : [s.state]))
    return {
      t,
      hr: mean(hrs),
      hrMax: Math.max(...hrs),
      hrSpread: Math.max(...hrs) - Math.min(...hrs),
      // Anteil der Minute, in der das Armband Gehen oder Rennen meldet
      walk: ss.filter((s) => s.activity === 1).length / ss.length,
      run: ss.filter((s) => s.activity === 2).length / ss.length,
      motion: motions.length ? mean(motions) : null,
      state: states.length ? states.sort((a, b) => states.filter((x) => x === b).length - states.filter((x) => x === a).length)[0] : null,
    }
  })
}
