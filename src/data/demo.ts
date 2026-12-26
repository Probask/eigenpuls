/**
 * Künstliche Daten zum Ausprobieren ohne Armband. Leben in einer eigenen Datenbank und vermischen
 * sich nie mit echten Werten. Die Tests benutzen sie als Vorlage mit bekannter Wahrheit.
 */
import { at, dateKey, shiftDate } from '../analysis/time'
import type { JournalEntry, Sample } from '../types'

export function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export interface Night { bed: number; wake: number; rest: number; swing: number; breaths: number; temp: number; band: boolean }

/** Eine Sekunde pro Punkt. swing ist der Atemausschlag der Schlagabstände in ms und bestimmt die HRV. */
export function simulate(from: number, to: number, n: Night, training: [number, number] | null, rnd: () => number): Sample[] {
  const out: Sample[] = []
  let beat = from, steps = 1000
  const drift = rnd() * 100
  for (let t = from; t < to; t++) {
    const asleep = t >= n.bed && t < n.wake
    const inTraining = training && t >= training[0] && t < training[1]
    const phase = ((t - n.bed) / 5400) % 1
    let hr: number, swing: number, motion: number
    if (asleep) {
      const rem = phase > 0.75 && t - n.bed > 3600
      hr = n.rest + 3 + (rem ? 5 + 3 * Math.sin(t / 25) : 0) + 3 * Math.max(0, 1 - (t - n.bed) / 7200)
      swing = rem ? n.swing * 0.6 : n.swing
      motion = rnd() < 0.004 ? 0.1 : 0.008
    } else if (inTraining) {
      const x = (t - training[0]) / (training[1] - training[0])
      hr = n.rest + 90 * Math.min(1, x * 6) + 10 * Math.sin(t / 60)
      swing = 2
      motion = 0.6
    } else {
      hr = n.rest + 18 + 7 * Math.sin(t / 1900 + drift) + 4 * Math.sin(t / 310)
      swing = n.swing * 0.4
      motion = 0.06 + 0.08 * (0.5 + 0.5 * Math.sin(t / 700 + drift))
    }
    const rr: number[] = []
    while (beat < t + 1) {
      const ms = Math.round(60000 / hr + swing * Math.sin((2 * Math.PI * n.breaths * beat) / 60) + (rnd() - 0.5) * 6)
      rr.push(ms)
      beat += ms / 1000
    }
    if (!asleep) steps += inTraining ? (rnd() < 0.6 ? 3 : 2) : rnd() < 0.09 ? 1 : 0
    const s: Sample = { t, hr: Math.round(hr), rr, src: n.band ? 'band' : 'live' }
    if (n.band) Object.assign(s, { motion, temp: asleep ? n.temp : n.temp - 1.5, steps: steps & 0xffff, state: 0, activity: inTraining ? 2 : 0 })
    out.push(s)
  }
  return out
}

/** Die letzten Tage bis jetzt, je ein Paket pro Tag */
export function* demoDays(count: number, now: number): Generator<Sample[]> {
  const rnd = random(7)
  const today = dateKey(now)
  for (let i = count - 1; i >= 0; i--) {
    const date = shiftDate(today, -i)
    const bad = i % 6 === 2
    const night: Night = {
      bed: at(date, 23, -1) + Math.round((bad ? 5400 : 0) + (rnd() - 0.5) * 3600),
      wake: at(date, 6) + Math.round(2400 + (rnd() - 0.5) * 2400),
      rest: 52 + (bad ? 5 : 0) + rnd() * 3,
      swing: (bad ? 24 : 40) + rnd() * 10,
      breaths: 14.4 + (rnd() - 0.5) * 0.6,
      temp: 34 + (rnd() - 0.5) * 0.4,
      band: true,
    }
    const start = at(date, 17) + Math.round(rnd() * 5400)
    const training: [number, number] | null = i % 2 ? [start, start + 2400 + Math.round(rnd() * 1800)] : null
    yield simulate(at(date, 21, -1), Math.min(at(date, 21), now), night, training, rnd)
  }
}

export function demoJournal(count: number, now: number): JournalEntry[] {
  const today = dateKey(now)
  return Array.from({ length: count }, (_, i) => {
    const date = shiftDate(today, -i)
    return [
      { id: `${date}|Alkohol getrunken`, date, question: 'Alkohol getrunken', yes: i % 6 === 2 },
      { id: `${date}|Vor dem Schlafen gelesen`, date, question: 'Vor dem Schlafen gelesen', yes: i % 3 === 0 },
    ]
  }).flat()
}
