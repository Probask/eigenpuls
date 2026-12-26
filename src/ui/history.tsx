import { useState } from 'preact/hooks'
import { alerts, baseline } from '../analysis/recovery'
import { mean } from '../analysis/stats'
import { dateKey, duration, shiftDate } from '../analysis/time'
import { native } from '../native'
import { useStore } from '../store'
import type { Day } from '../types'
import { Trend } from './charts'
import { longDate, num, Section, shortDate, VITALS } from './parts'

const RANGES = [[14, '2 Wochen'], [30, '30 Tage'], [90, '3 Monate'], [365, '1 Jahr']] as const

function span(days: Day[], today: string, n: number, skip = 0): Day[] {
  const from = shiftDate(today, -n - skip + 1), to = shiftDate(today, -skip)
  return days.filter((d) => d.date >= from && d.date <= to)
}
const avg = (days: Day[], f: (d: Day) => number | null | undefined) => {
  const v = days.flatMap((d) => { const x = f(d); return x === null || x === undefined ? [] : [x] })
  return v.length ? mean(v) : null
}

export function History() {
  const s = useStore()
  const [n, setN] = useState(30)
  const days = span(s.days, s.lastDay, n)
  const map = new Map(days.map((d) => [d.date, d]))
  // Lücken bleiben sichtbar. Über 90 Tage wird wochenweise gemittelt.
  const dates = Array.from({ length: n }, (_, i) => shiftDate(s.lastDay, i - n + 1))
  const series = (f: (d: Day) => number | null | undefined) => {
    if (n <= 90) return dates.map((d) => ({ label: shortDate(d), value: (map.get(d) && f(map.get(d)!)) ?? null }))
    return Array.from({ length: Math.floor(n / 7) }, (_, w) => {
      const week = dates.slice(n - (Math.floor(n / 7) - w) * 7).slice(0, 7)
      return { label: shortDate(week[0]), value: avg(week.flatMap((d) => map.get(d) ?? []), f) }
    })
  }
  const band = (k: 'hrv' | 'rhr'): [number, number] | undefined => {
    const b = baseline(s.days, shiftDate(s.lastDay, 1), k)
    return b ? (k === 'hrv' ? [Math.exp(b.mean - b.sd), Math.exp(b.mean + b.sd)] : [b.mean - b.sd, b.mean + b.sd]) : undefined
  }
  const table = [...days].reverse()
  return (
    <>
      <h1>Verlauf</h1>
      {s.lastDay !== s.today && <p class="stale">Deine Daten enden am {longDate(s.lastDay)}. Alle Zeiträume zählen von diesem Tag zurück.</p>}
      <Week />
      <div class="segments" role="group" aria-label="Zeitraum">{RANGES.map(([k, name]) => <button key={k} aria-pressed={k === n} onClick={() => setN(k)}>{name}</button>)}</div>
      <div class="cols">
        <Section title="Erholung"><Trend label="Erholung in Prozent" points={series((d) => d.recovery)} max={100} zero format={(v) => `${num(v)} %`} color="var(--accent)" /></Section>
        <Section title="Belastung"><Trend bars label="Belastung von 0 bis 21" points={series((d) => d.strain)} max={21} format={(v) => num(v, 1)} color="var(--pulse)" /></Section>
        <Section title="HRV in ms" aside={<span class="hint">Fläche: dein Normalbereich</span>}><Trend label="Herzratenvariabilität in Millisekunden" points={series((d) => d.hrv)} band={band('hrv')} format={(v) => `${num(v)} ms`} /></Section>
        <Section title="Ruhepuls" aside={<span class="hint">Fläche: dein Normalbereich</span>}><Trend label="Ruhepuls in Schlägen pro Minute" points={series((d) => d.rhr)} band={band('rhr')} format={(v) => `${num(v)} Schläge/min`} /></Section>
        <Section title="Schlaf in Stunden"><Trend bars label="Schlafdauer in Stunden" points={series((d) => d.sleep && d.sleep.asleepMin / 60)} format={(v) => duration(v * 60)} color="var(--night-ink)" /></Section>
        <Section title="Schritte"><Trend bars label="Schritte pro Tag" points={series((d) => d.steps && d.steps / 1000)} format={(v) => `${Math.round(v * 1000).toLocaleString('de-CH')} Schritte`} /><p class="hint">In Tausend</p></Section>
        <Effects />
      </div>
      <details class="section">
        <summary>Alle Werte als Tabelle</summary>
        <div class="scroll"><table class="data">
          <thead><tr><th>Tag</th><th>Erholung</th><th>HRV</th><th>Ruhepuls</th><th>Schlaf</th><th>Belastung</th><th>Schritte</th><th>Quelle</th></tr></thead>
          <tbody>{table.map((d) => <tr key={d.date}><th>{shortDate(d.date)}</th><td>{num(d.recovery)}</td><td>{num(d.hrv)}</td><td>{num(d.rhr)}</td><td>{d.sleep ? duration(d.sleep.asleepMin) : 'fehlt'}</td><td>{num(d.strain, 1)}</td><td>{num(d.steps)}</td><td>{d.origin}</td></tr>)}</tbody>
        </table></div>
      </details>
    </>
  )
}

function Week() {
  const s = useStore()
  const now = span(s.days, s.lastDay, 7), before = span(s.days, s.lastDay, 7, 7)
  const rows: [string, (d: Day) => number | null | undefined, (v: number) => string][] = [
    ['Erholung', (d) => d.recovery, (v) => `${num(v)} %`], ['Schlaf', (d) => d.sleep?.asleepMin, duration],
    ['Belastung', (d) => d.strain, (v) => num(v, 1)], ['HRV', (d) => d.hrv, (v) => `${num(v)} ms`], ['Ruhepuls', (d) => d.rhr, (v) => num(v)],
  ]
  if (!now.length) return null
  const trainings = s.workouts.filter((w) => dateKey(w.start) > shiftDate(s.lastDay, -7))
  return (
    <Section title={s.lastDay === s.today ? 'Diese Woche im Vergleich' : 'Letzte Woche mit Daten'}>
      <div class="scroll"><table class="data">
        <thead><tr><th>Schnitt pro Tag</th><th>Letzte 7 Tage</th><th>7 Tage davor</th></tr></thead>
        <tbody>{rows.map(([name, f, fmt]) => { const [a, b] = [avg(now, f), avg(before, f)]; return <tr key={name}><th>{name}</th><td><b>{a === null ? 'fehlt' : fmt(a)}</b></td><td>{b === null ? 'fehlt' : fmt(b)}</td></tr> })}</tbody>
      </table></div>
      <p>{trainings.length} {trainings.length === 1 ? 'Training' : 'Trainings'} mit zusammen {duration(trainings.reduce((x, w) => x + (w.end - w.start) / 60, 0))}.</p>
    </Section>
  )
}

function Effects() {
  const s = useStore()
  const list = s.effects
  return (
    <Section title="Was deine Erholung beeinflusst">
      {list.length === 0 && <p>Beantworte das Tagebuch. Sobald eine Frage je 4 Tage Ja und Nein hat, siehst du hier den Unterschied.</p>}
      <ul class="list">{list.map((e) => <li key={e.question}><span class="grow">{e.question}<small>{e.yes} Tage ja, {e.no} Tage nein</small></span><b>{e.diff > 0 ? '+' : ''}{e.diff} Punkte</b></li>)}</ul>
      {list.length > 0 && <p class="hint">Das zeigt einen Zusammenhang, keine Ursache.</p>}
    </Section>
  )
}

/** Eine Seite für die Praxis, zum Drucken oder als PDF. */
export function Report({ onBack }: { onBack: () => void }) {
  const s = useStore()
  const [n, setN] = useState(30)
  const days = span(s.days, s.lastDay, n)
  const odd = days.flatMap((d) => alerts(d, s.days).map((a) => ({ ...a, date: d.date })))
  const stat = (f: (d: Day) => number | null | undefined, digits: number) => {
    const v = days.flatMap((d) => { const x = f(d); return x === null || x === undefined ? [] : [x] })
    return v.length ? [num(mean(v), digits), num(Math.min(...v), digits), num(Math.max(...v), digits), String(v.length)] : null
  }
  const rows: [string, string[] | null][] = [
    ...VITALS.map((v) => [`${v.name} (${v.unit})`, stat((d) => d[v.key], v.digits)] as [string, string[] | null]),
    ['Schlafdauer (h)', stat((d) => d.sleep && d.sleep.asleepMin / 60, 1)], ['Schritte pro Tag', stat((d) => d.steps, 0)],
  ]
  const series = (f: (d: Day) => number | null) => days.map((d) => ({ label: shortDate(d.date), value: f(d) }))
  const sources = [...new Set(days.map((d) => d.origin))]
  return (
    <div class="report">
      <div class="row noprint">
        <button onClick={onBack}>Zurück</button>
        <div class="segments" role="group" aria-label="Zeitraum">{[30, 90].map((k) => <button key={k} aria-pressed={k === n} onClick={() => setN(k)}>{k} Tage</button>)}</div>
        <button class="primary" onClick={() => (native ? void native.call('print') : print())}>Drucken oder als PDF sichern</button>
      </div>
      <h1>Bericht für die Arztpraxis</h1>
      <p>{days.length ? `${longDate(days[0].date)} bis ${longDate(days.at(-1)!.date)}` : 'Keine Daten in diesem Zeitraum'}. {sources.includes('demo') && <b>Künstliche Demodaten.</b>}</p>
      <table class="data">
        <thead><tr><th>Wert</th><th>Schnitt</th><th>Tiefster</th><th>Höchster</th><th>Tage</th></tr></thead>
        <tbody>{rows.filter(([, r]) => r).map(([name, r]) => <tr key={name}><th>{name}</th>{r!.map((x, i) => <td key={i}>{x}</td>)}</tr>)}</tbody>
      </table>
      <div class="cols">
        <Section title="Ruhepuls"><Trend height={120} label="Ruhepuls" points={series((d) => d.rhr)} format={(v) => num(v)} /></Section>
        <Section title="HRV (RMSSD) in ms"><Trend height={120} label="HRV" points={series((d) => d.hrv)} format={(v) => num(v)} /></Section>
      </div>
      <h2>Auffällige Tage</h2>
      {odd.length === 0 ? <p>Keine Abweichung von mehr als 2 Standardabweichungen vom eigenen Normalbereich.</p>
        : <table class="data"><thead><tr><th>Tag</th><th>Wert</th><th>Gemessen</th><th>Üblich</th></tr></thead>
          <tbody>{odd.slice(-20).map((a) => { const v = VITALS.find((x) => x.key === a.vital)!; return <tr key={a.date + a.vital}><th>{shortDate(a.date)}</th><td>{v.name}</td><td>{num(a.value, v.digits)}</td><td>{num(a.usual, v.digits)}</td></tr> })}</tbody></table>}
      <p class="hint">Gemessen mit einem Armband für Sport und Alltag, nicht mit einem Medizinprodukt. HRV ist der Median der 5-Minuten-RMSSD im Schlaf, Ruhepuls der tiefste 10-Minuten-Schnitt, die Atemfrequenz stammt aus der Pulsschwankung. Werte aus dem Whoop-Export folgen der Berechnung von Whoop. Dieser Bericht ist keine Diagnose.</p>
    </div>
  )
}
