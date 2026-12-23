import type { Sample } from '../types'
import { cleanBeats, rmssd } from './hrv'
import { toMinutes } from './minutes'
import { clamp, mean } from './stats'

export interface StressPoint { t: number; value: number }

/**
 * Anspannung 0 bis 3 je 15 Minuten: Puls über Ruhe und HRV unter dem eigenen Nachtwert.
 * Abschnitte mit Bewegung oder Trainingspuls zählen nicht, dort steigt der Puls aus anderem Grund.
 */
export function stress(samples: Sample[], rest: number, hrvBase: number | null, max: number): StressPoint[] {
  const groups = new Map<number, Sample[]>()
  for (const s of samples) {
    const k = Math.floor(s.t / 900) * 900
    const g = groups.get(k)
    if (g) g.push(s)
    else groups.set(k, [s])
  }
  const out: StressPoint[] = []
  for (const [t, g] of [...groups].sort((a, b) => a[0] - b[0])) {
    const mins = toMinutes(g)
    if (mins.length < 5) continue
    const reserve = (mean(mins.map((m) => m.hr)) - rest) / (max - rest)
    const moving = mins.filter((m) => m.motion !== null && m.motion > 0.12).length > mins.length / 2
    if (moving || reserve > 0.45) continue
    const byHr = clamp(reserve / 0.35, 0, 1)
    const v = hrvBase ? rmssd(cleanBeats(g)) : null
    const byHrv = v === null ? null : clamp((Math.log(hrvBase!) - Math.log(v)) / 1.2, 0, 1)
    out.push({ t, value: 3 * (byHrv === null ? byHr : 0.6 * byHr + 0.4 * byHrv) })
  }
  return out
}
