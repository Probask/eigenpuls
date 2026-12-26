import type { ComponentChildren } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { baseline, zScore, type Vital } from '../analysis/recovery'
import { round } from '../analysis/stats'
import { at } from '../analysis/time'
import { native } from '../native'
import { store } from '../store'
import type { Day } from '../types'

export const VITALS: { key: Vital; name: string; unit: string; digits: number }[] = [
  { key: 'hrv', name: 'HRV', unit: 'ms', digits: 0 },
  { key: 'rhr', name: 'Ruhepuls', unit: 'Schläge/min', digits: 0 },
  { key: 'resp', name: 'Atemfrequenz', unit: 'pro min', digits: 1 },
  { key: 'temp', name: 'Hauttemperatur', unit: '°C', digits: 1 },
  { key: 'spo2', name: 'Sauerstoffsättigung', unit: '%', digits: 0 },
]

export const num = (v: number | null | undefined, digits = 0) => (v === null || v === undefined ? 'fehlt' : round(v, digits).toFixed(digits))

const dayNames = new Intl.DateTimeFormat('de-CH', { weekday: 'long', day: 'numeric', month: 'long' })
export const longDate = (date: string) => dayNames.format(at(date, 12) * 1000)
export const shortDate = (date: string) => `${Number(date.slice(8))}.${Number(date.slice(5, 7))}.`

export function level(recovery: number): { key: 'good' | 'mid' | 'low'; name: string } {
  return recovery >= 67 ? { key: 'good', name: 'Gut erholt' } : recovery >= 34 ? { key: 'mid', name: 'Mittel erholt' } : { key: 'low', name: 'Wenig erholt' }
}

export function Section(p: { title: string; aside?: ComponentChildren; class?: string; children: ComponentChildren }) {
  return (
    <section class={`section ${p.class ?? ''}`}>
      <header><h2>{p.title}</h2>{p.aside}</header>
      {p.children}
    </section>
  )
}

/** Wo der heutige Wert im eigenen Normalbereich liegt. Die Mitte des Streifens ist der übliche Wert. */
export function VitalRow({ v, day, days }: { v: (typeof VITALS)[number]; day: Day; days: Day[] }) {
  const b = baseline(days, day.date, v.key)
  const z = zScore(day, b, v.key)
  const back = (x: number) => (v.key === 'hrv' ? Math.exp(x) : x)
  const value = day[v.key]
  const word = z === null ? 'Vergleich ab 4 Nächten' : Math.abs(z) < 1 ? 'wie üblich' : `${Math.abs(z) >= 2 ? 'deutlich ' : 'etwas '}${z > 0 ? 'höher' : 'tiefer'}`
  return (
    <div class="vital">
      <span class="name">{v.name}</span>
      <span class="value"><b>{num(value, v.digits)}</b>{value !== null && <small> {v.unit}</small>}</span>
      <span class="range" aria-hidden="true">
        {b && <i class="normal" />}
        {z !== null && <i class={`dot ${Math.abs(z) >= 2 ? 'off' : ''}`} style={{ left: `${50 + Math.max(-3, Math.min(3, z)) * 15}%` }} />}
      </span>
      <span class="word">{word}{b && <small>üblich {num(back(b.mean - b.sd), v.digits)} bis {num(back(b.mean + b.sd), v.digits)}</small>}</span>
    </div>
  )
}

export function Meter(p: { value: number; max: number; target?: [number, number]; label: string }) {
  const pc = (x: number) => `${Math.min(100, (100 * x) / p.max)}%`
  return (
    <div class="meter" role="img" aria-label={p.label}>
      <i class="fill" style={{ width: pc(p.value) }} />
      {p.target && <i class="target" style={{ left: pc(p.target[0]), width: `${(100 * (p.target[1] - p.target[0])) / p.max}%` }} />}
    </div>
  )
}

/** Gefährliches zuerst bestätigen, im Text selbst und nicht in einem Dialogfenster des Browsers. */
export function Confirm(p: { label: string; question: ComponentChildren; yes: string; class?: string; disabled?: boolean; onYes: () => void }) {
  const [open, setOpen] = useState(false)
  if (!open) return <button class={p.class} disabled={p.disabled} onClick={() => setOpen(true)}>{p.label}</button>
  return (
    <div class="confirm">
      <div>{p.question}</div>
      <div class="row">
        <button class="primary" onClick={() => { setOpen(false); p.onYes() }}>{p.yes}</button>
        <button onClick={() => setOpen(false)}>Abbrechen</button>
      </div>
    </div>
  )
}

/** Lädt etwas nach, sobald sich der Schlüssel ändert. */
export function useLoad<T>(load: () => Promise<T>, key: string): T | null {
  const [v, set] = useState<T | null>(null)
  useEffect(() => {
    let current = true
    load().then((x) => { if (current) set(x) }, () => {})
    return () => { current = false }
  }, [key])
  return v
}

export function download(name: string, content: string, type: string) {
  if (native) {
    native.call<boolean>('save', { name, type, text: content }).then((ok) => { if (ok) store.say('Gespeichert') }, (e) => store.say(e.message, true))
    return
  }
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([content], { type }))
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
}
