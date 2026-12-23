import type { Sample } from '../types'
import { clamp, mean, median } from './stats'

/** Ein Abstand und ob er direkt an den vorigen gültigen anschliesst */
export interface Beat { t: number; ms: number; joined: boolean }

/**
 * Entfernt Messfehler und Extraschläge: nur 300 bis 2000 ms und höchstens 20 Prozent Abweichung vom
 * örtlichen Median. Über eine Lücke hinweg wird keine Differenz gebildet, sonst wäre die HRV zu hoch.
 */
export function cleanBeats(samples: Sample[]): Beat[] {
  const raw: { t: number; ms: number }[] = []
  for (const s of samples) for (const ms of s.rr) raw.push({ t: s.t, ms })
  const out: Beat[] = []
  let joined = false
  raw.forEach((b, i) => {
    const near = raw.slice(Math.max(0, i - 2), i + 3).map((x) => x.ms)
    const ok = b.ms >= 300 && b.ms <= 2000 && Math.abs(b.ms - median(near)) <= 0.2 * median(near)
    if (i > 0 && b.t - raw[i - 1].t > 3) joined = false
    if (ok) out.push({ ...b, joined })
    joined = ok
  })
  return out
}

/** RMSSD in ms. null, wenn zu wenige zusammenhängende Schläge vorliegen. */
export function rmssd(beats: Beat[], minPairs = 60): number | null {
  let sum = 0, n = 0
  for (let i = 1; i < beats.length; i++) if (beats[i].joined) {
    sum += (beats[i].ms - beats[i - 1].ms) ** 2
    n++
  }
  return n >= minPairs ? Math.sqrt(sum / n) : null
}

function windows<T extends { t: number }>(items: T[], len: number): T[][] {
  const map = new Map<number, T[]>()
  for (const x of items) {
    const k = Math.floor(x.t / len)
    const w = map.get(k)
    if (w) w.push(x)
    else map.set(k, [x])
  }
  return [...map.values()]
}

/** HRV einer Nacht: Median der 5-Minuten-Werte. Robust gegen einzelne gestörte Abschnitte. */
export function nightHrv(samples: Sample[]): number | null {
  const vals = windows(cleanBeats(samples), 300).map((w) => rmssd(w)).filter((x) => x !== null)
  return vals.length >= 6 ? median(vals) : null
}

/**
 * Atemfrequenz aus der atemabhängigen Schwankung des Pulses (respiratorische Sinusarrhythmie):
 * stärkste Frequenz zwischen 0.13 und 0.4 Hz je 2-Minuten-Fenster, dann Median über die Nacht.
 */
export function respiratoryRate(samples: Sample[]): number | null {
  const rates: number[] = []
  for (const w of windows(cleanBeats(samples), 120)) {
    if (w.length < 80 || w.filter((b) => b.joined).length < w.length * 0.95) continue
    const xs: number[] = []
    let t = 0
    for (const b of w) { t += b.ms / 1000; xs.push(t) }
    const m = mean(w.map((b) => b.ms))
    let best = 0, bestF = 0, total = 0, n = 0
    for (let f = 0.13; f <= 0.4; f += 0.005) {
      let re = 0, im = 0
      for (let i = 0; i < w.length; i++) {
        const a = 2 * Math.PI * f * xs[i]
        re += (w[i].ms - m) * Math.cos(a)
        im += (w[i].ms - m) * Math.sin(a)
      }
      const p = re * re + im * im
      total += p
      n++
      if (p > best) { best = p; bestF = f }
    }
    // Nur Fenster mit klarer Spitze zählen, sonst ist es Rauschen.
    if (best > 4 * (total / n)) rates.push(bestF * 60)
  }
  return rates.length >= 10 ? median(rates) : null
}

/** 0 bis 100 für das Atemtraining: wie stark Puls und Atem im Takt schwingen, bezogen auf 60 s. */
export function coherence(beats: Beat[], breathsPerMin: number): number | null {
  if (beats.length < 40) return null
  const m = mean(beats.map((b) => b.ms))
  const f = breathsPerMin / 60
  let t = 0, re = 0, im = 0, power = 0
  for (const b of beats) {
    t += b.ms / 1000
    const x = b.ms - m
    re += x * Math.cos(2 * Math.PI * f * t)
    im += x * Math.sin(2 * Math.PI * f * t)
    power += x * x
  }
  return power ? Math.round(clamp((200 * (re * re + im * im)) / (beats.length * power), 0, 100)) : null
}
