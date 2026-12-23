import type { Sleep, Stage } from '../types'
import type { Minute } from './minutes'
import { mean, median, quantile } from './stats'

/** Ruhiger als das gilt als still, in g */
const STILL = 0.04

/**
 * Findet Schlafabschnitte in einem Fenster von etwa einem Tag. Nutzt, was da ist, in dieser Reihenfolge:
 * Schlafzustand des Armbands, Bewegung, und als Rückfall allein der Puls.
 */
export function findSleep(all: Minute[]): Sleep[] {
  if (all.length < 60) return []
  const low = quantile(all.map((m) => m.hr), 0.05)
  const high = quantile(all.map((m) => m.hr), 0.8)
  // Ohne deutlichen Unterschied zwischen Ruhe und Alltag lässt sich aus dem Puls nichts ableiten.
  const range = Math.max(high - low, 12)
  const bandWorks = all.some((m) => m.state === 2)

  const asleep = all.map((m, i) => {
    const around = median(all.slice(Math.max(0, i - 5), i + 6).map((x) => x.hr))
    const calm = around <= low + 0.45 * range
    if (bandWorks && m.state !== null) return m.state === 2
    return calm && (m.motion === null || m.motion < STILL)
  })

  // Abschnitte bilden. Bis 25 Minuten Wachsein unterbrechen den Schlaf nicht, Datenlücken auch nicht.
  const blocks: { from: number; to: number }[] = []
  let cur: { from: number; to: number } | null = null
  all.forEach((m, i) => {
    if (!asleep[i]) return
    if (cur && m.t - all[cur.to].t <= 25 * 60) cur.to = i
    else blocks.push((cur = { from: i, to: i }))
  })

  return blocks
    .map(({ from, to }) => summarize(all.slice(from, to + 1), asleep.slice(from, to + 1)))
    .filter((s) => s.asleepMin >= 20 && s.efficiency! >= 50)
}

function summarize(minutes: Minute[], asleep: boolean[]): Sleep {
  const start = minutes[0].t
  const end = minutes.at(-1)!.t + 60
  const stages = stage(minutes, asleep)
  const count = (s: Stage) => stages.filter((x) => x === s).length
  const inBed = (end - start) / 60
  // Fehlende Minuten zählen anteilig, damit eine kurze Funklücke die Nacht nicht verkürzt.
  const scale = inBed / minutes.length
  const awake = count('wach') * scale
  return {
    start, end, stages,
    lightMin: count('leicht') * scale,
    deepMin: count('tief') * scale,
    remMin: count('rem') * scale,
    awakeMin: awake,
    asleepMin: inBed - awake,
    efficiency: (100 * (inBed - awake)) / inBed,
  }
}

/**
 * Grobe Schätzung der Phasen aus Pulshöhe, Pulsunruhe und Zeit seit dem Einschlafen.
 * Tief: ruhiger, tiefer Puls, eher früh. REM: unruhiger Puls bei stillem Körper, eher spät.
 * Kein Ersatz für ein Schlaflabor, die Oberfläche kennzeichnet das als Schätzung.
 */
function stage(minutes: Minute[], asleep: boolean[]): Stage[] {
  const sleeping = minutes.filter((_, i) => asleep[i])
  if (!sleeping.length) return minutes.map(() => 'wach')
  const smooth = (f: (m: Minute) => number) =>
    minutes.map((_, i) => mean(minutes.slice(Math.max(0, i - 3), i + 4).map(f)))
  const hr = smooth((m) => m.hr)
  const spread = smooth((m) => m.hrSpread)
  const pick = (a: number[]) => a.filter((_, i) => asleep[i])
  const hrLow = quantile(pick(hr), 0.4)
  const calm = quantile(pick(spread), 0.5)
  const restless = quantile(pick(spread), 0.75)
  const hrMid = quantile(pick(hr), 0.5)
  const total = minutes.at(-1)!.t - minutes[0].t || 1

  return minutes.map((m, i) => {
    if (!asleep[i]) return 'wach'
    const progress = (m.t - minutes[0].t) / total
    if (hr[i] <= hrLow && spread[i] <= calm && progress < 0.65) return 'tief'
    if (spread[i] > restless && hr[i] > hrMid && m.t - minutes[0].t > 60 * 60) return 'rem'
    return 'leicht'
  })
}
