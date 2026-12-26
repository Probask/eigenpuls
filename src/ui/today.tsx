import { useState } from 'preact/hooks'
import { dayRange } from '../analysis/day'
import { zoneMinutes, ZONES } from '../analysis/load'
import { toMinutes } from '../analysis/minutes'
import { NIGHTS_NEEDED, strainTarget } from '../analysis/recovery'
import { stress } from '../analysis/stress'
import { clock, duration, shiftDate } from '../analysis/time'
import { native } from '../native'
import { bluetoothAvailable } from '../ble/web'
import { localTips } from '../data/coach'
import { useStore } from '../store'
import type { Day, Workout } from '../types'
import { DayTrace, Trend } from './charts'
import { Confirm, level, longDate, Meter, num, Section, useLoad, VITALS, VitalRow } from './parts'
import { SleepSummary } from './sleep'

const SPORTS = ['Laufen', 'Spazieren', 'Radfahren', 'Gewichtheben', 'Schwimmen', 'Tanzen', 'Wandern', 'Ballsport', 'Yoga', 'Aktivität']

export function Today() {
  const s = useStore()
  const [picked, setDate] = useState<string | null>(null)
  const date = picked ?? s.today
  const day = s.day(date)
  const isToday = date === s.today
  const [from, end] = dayRange(date)
  const to = isToday ? Math.min(end, Math.ceil(Date.now() / 3600_000) * 3600) : end
  const raw = useLoad(async () => {
    const samples = await s.db.samples(from, to)
    const minutes = toMinutes(samples)
    const midnight = from + 6 * 3600
    const awake = samples.filter((x) => x.t >= (day?.sleep?.end ?? midnight))
    const base = s.days.filter((d) => d.date <= date && d.hrv !== null && d.origin !== 'whoop').at(-1)?.hrv ?? null
    return { minutes, zones: zoneMinutes(minutes.filter((m) => m.t >= midnight), s.maxHr), stress: stress(awake, day?.rhr ?? s.restingHr, base, s.maxHr) }
  }, `${s.demo}${date}${day?.coverageMin}${day?.origin}${s.maxHr}`)
  const workouts = s.workouts.filter((w) => w.end > from && w.start < end)

  const tips = localTips(day, s.days, s.profile.sleepNeedMin)

  if (!s.days.length) return <Welcome />
  return (
    <>
      <nav class="daynav" aria-label="Tag wählen">
        <button onClick={() => setDate(shiftDate(date, -1))} aria-label="Tag davor">‹</button>
        <h1>{isToday ? 'Heute' : longDate(date)}{isToday && <small>{longDate(date)}</small>}</h1>
        <button disabled={isToday} onClick={() => { const n = shiftDate(date, 1); setDate(n === s.today ? null : n) }} aria-label="Tag danach">›</button>
      </nav>

      {!!raw?.minutes.length && <div class="trace"><DayTrace minutes={raw.minutes} from={from} to={to} sleep={day?.sleep ?? null} workouts={workouts} /></div>}
      <LiveBar />
      {s.link === 'gekoppelt' && !s.autoSync && <SyncButton />}

      {!day && <Section title="Kein Eintrag"><p>Für diesen Tag liegen keine Daten vor. Verbinde das Armband und hole unter Mehr die gespeicherten Daten.</p>{s.lastDay !== date && s.days.at(-1)!.date !== date && <button onClick={() => setDate(s.days.at(-1)!.date)}>Letzten Tag mit Daten ansehen</button>}</Section>}
      {day && (
        <div class="cols">
          <div>
            <Recovery day={day} days={s.days} />
            <Section title="Messwerte der Nacht">
              {VITALS.filter((v) => v.key !== 'spo2' || day.spo2 !== null).map((v) => <VitalRow key={v.key} v={v} day={day} days={s.days} />)}
            </Section>
            {tips.length > 0 && <Section title="Was das heisst"><ul class="tips">{tips.map((t) => <li key={t}>{t}</li>)}</ul></Section>}
          </div>
          <div>
            <Section title="Belastung" aside={<b class="big">{num(day.strain, 1)}{day.strain !== null && <small> von 21</small>}</b>}>
              <Meter value={day.strain ?? 0} max={21} target={day.recovery === null ? undefined : strainTarget(day.recovery)} label={`Belastung ${num(day.strain, 1)} von 21`} />
              <p class="facts">
                {day.steps !== null && <span><b>{day.steps.toLocaleString('de-CH')}</b> Schritte</span>}
                {day.kcal !== null && <span><b>{day.kcal.toLocaleString('de-CH')}</b> kcal</span>}
                {day.avgHr !== null && <span><b>{day.avgHr}</b> Puls im Schnitt</span>}
                {day.maxHr !== null && <span><b>{day.maxHr}</b> höchster Puls</span>}
              </p>
              {raw && raw.zones.some((z) => z > 0) && (
                <table class="zones">
                  <caption>Zeit in Pulszonen</caption>
                  <tbody>{ZONES.map((z, i) => (
                    <tr key={z.name}><th>{z.name}<small> ab {Math.round(z.from * s.maxHr)}</small></th>
                      <td class="barcell"><i style={{ width: `${(100 * raw.zones[i]) / Math.max(...raw.zones)}%` }} /></td><td>{raw.zones[i]} min</td></tr>
                  ))}</tbody>
                </table>
              )}
            </Section>
            <Section title="Schlaf" aside={day.sleep && <b class="big">{duration(day.sleep.asleepMin)}</b>}>
              {day.sleep ? <SleepSummary day={day} /> : <p>Keine Nacht erkannt.</p>}
            </Section>
            <Workouts list={workouts} />
            {!!raw?.stress.length && (
              <Section title="Anspannung" aside={<span class="hint">0 ruhig, 3 hoch</span>}>
                <Trend label="Anspannung über den Tag" points={raw.stress.map((x) => ({ label: clock(x.t), value: x.value }))} max={3} zero height={120} format={(v) => num(v, 1)} />
                <p class="hint">Geschätzt aus Puls und HRV im Sitzen und Stehen, Bewegung ist ausgenommen.</p>
              </Section>
            )}
            <Journal date={date} />
          </div>
        </div>
      )}
    </>
  )
}

function Recovery({ day, days }: { day: Day; days: Day[] }) {
  if (day.recovery === null) {
    const own = days.filter((d) => d.date < day.date && d.hrv !== null).length
    return (
      <Section title="Erholung">
        <p>{day.sleep ? `Noch ${Math.max(1, NIGHTS_NEEDED - own)} Nächte, dann kennt die App deinen Normalbereich.` : 'Ohne erkannte Nacht gibt es keinen Wert.'}</p>
      </Section>
    )
  }
  const l = level(day.recovery)
  return (
    <section class={`recovery ${l.key}`}>
      <h2>Erholung</h2>
      <p class="figure">{day.recovery}<small>%</small></p>
      <p class="verdict">{l.name}</p>
    </section>
  )
}

function LiveBar() {
  const s = useStore()
  const [sport, setSport] = useState(SPORTS[0])
  if (s.link === 'getrennt' && !s.training) {
    if (s.demo || !bluetoothAvailable()) return null
    return (
      <div class="live">
        <span class="grow">Armband nicht verbunden{s.autoSync && <small>Es zeichnet weiter auf. Beim Verbinden holt die App alles nach.</small>}</span>
        <button class="primary" disabled={!!s.busy} onClick={s.connect}>Verbinden</button>
      </div>
    )
  }
  const hr = s.liveHr
  return (
    <div class="live">
      <span class="beat" style={hr ? { animationDuration: `${60 / hr}s` } : { animation: 'none' }} aria-hidden="true" />
      <b class="now">{hr ?? '...'}</b>
      <span>{hr ? 'Schläge/min' : s.link === 'verbinde' ? 'Verbinde neu' : 'Warte auf Puls'}{s.liveHrv !== null && <small>HRV jetzt {num(s.liveHrv)} ms</small>}</span>
      <span class="grow" />
      {s.training
        ? <><span>{s.training.name}<small>{duration((Date.now() / 1000 - s.training.start) / 60)}</small></span><button class="primary" disabled={!!s.busy} onClick={s.stopTraining}>Training beenden</button></>
        : <><label class="sr" for="sport">Sportart</label>
          <select id="sport" value={sport} onChange={(e) => setSport(e.currentTarget.value)}>{SPORTS.map((x) => <option key={x}>{x}</option>)}</select>
          <button onClick={() => s.startTraining(sport)}>Training starten</button></>}
    </div>
  )
}

function Workouts({ list }: { list: Workout[] }) {
  const s = useStore()
  const [edit, setEdit] = useState<string | null>(null)
  if (!list.length) return null
  return (
    <Section title="Aktivitäten">
      <ul class="list">
        {list.map((w) => (
          <li key={w.id}>
            {edit === w.id
              ? <form class="row" onSubmit={(e) => { e.preventDefault(); s.renameWorkout(w, String(new FormData(e.currentTarget).get('name'))); setEdit(null) }}>
                <input name="name" defaultValue={w.name} list="sports" aria-label="Name des Trainings" />
                <datalist id="sports">{SPORTS.map((x) => <option key={x} value={x} />)}</datalist>
                <button class="primary">Speichern</button>
                <button type="button" onClick={() => { s.removeWorkout(w); setEdit(null) }}>Löschen</button>
              </form>
              : <><button class="plain" onClick={() => setEdit(w.id)}><b>{w.name}</b><small>{clock(w.start)} bis {clock(w.end)}{w.steps ? `, ${w.steps.toLocaleString('de-CH')} Schritte` : ''}{w.origin === 'erkannt' ? ', automatisch erkannt' : ''}</small></button>
                <span class="right"><b>{num(w.strain, 1)}</b><small>Belastung</small></span>
                <span class="right"><b>{w.avgHr ?? 'fehlt'}</b><small>Puls</small></span></>}
          </li>
        ))}
      </ul>
    </Section>
  )
}

function Journal({ date }: { date: string }) {
  const s = useStore()
  const [adding, setAdding] = useState(false)
  // Fragen aus dem Whoop-Export erscheinen an ihren Tagen mit, auch wenn sie nicht mehr gestellt werden.
  const entries = s.journal.filter((j) => j.date === date)
  const questions = [...new Set([...s.questions, ...entries.map((j) => j.question)])]
  return (
    <Section title="Tagebuch" aside={<button class="plain" onClick={() => setAdding(!adding)}>{adding ? 'Fertig' : 'Fragen anpassen'}</button>}>
      <p class="hint">Beziehe die Antworten auf den Tag und Abend vor dieser Nacht.</p>
      <ul class="list">
        {questions.map((q) => {
          const e = entries.find((x) => x.question === q)
          return (
            <li key={q}>
              <span class="grow">{q}</span>
              {adding
                ? s.questions.includes(q) && <button onClick={() => s.setQuestions(s.questions.filter((x) => x !== q))} aria-label={`${q} entfernen`}>Entfernen</button>
                : <span class="yesno" role="group" aria-label={q}>
                  <button aria-pressed={e?.yes === true} onClick={() => s.answer(date, q, true)}>Ja</button>
                  <button aria-pressed={e?.yes === false} onClick={() => s.answer(date, q, false)}>Nein</button>
                </span>}
            </li>
          )
        })}
      </ul>
      {adding && (
        <form class="row" onSubmit={(e) => {
          e.preventDefault()
          const q = String(new FormData(e.currentTarget).get('q')).trim()
          if (q && !s.questions.includes(q)) s.setQuestions([...s.questions, q])
          e.currentTarget.reset()
        }}>
          <input name="q" placeholder="Neue Frage" aria-label="Neue Frage" /><button>Hinzufügen</button>
        </form>
      )}
    </Section>
  )
}

export function FilePick(p: { label: string; accept: string; multiple?: boolean; onFiles: (f: File[]) => void }) {
  return (
    <label class="button">{p.label}
      <input type="file" class="sr" accept={p.accept} multiple={p.multiple} onChange={(e) => { const f = [...(e.currentTarget.files ?? [])]; e.currentTarget.value = ''; if (f.length) p.onFiles(f) }} />
    </label>
  )
}

function Welcome() {
  const s = useStore()
  return (
    <div class="welcome">
      <h1>Dein Puls gehört dir.</h1>
      <p>Eigenpuls liest dein Armband direkt aus und rechnet Schlaf, Erholung und Belastung auf diesem Gerät. Ohne Konto und ohne Abo.</p>
      <ol>
        <li>
          <h2>Frühere Werte mitnehmen</h2>
          <p>Fordere in den Einstellungen der Whoop-App den Datenexport an und lade die ZIP-Datei hier. Mach das, solange dein Abo läuft.</p>
          <FilePick label="Whoop-Export laden" accept=".zip,.csv" multiple onFiles={s.importWhoop} />
        </li>
        <li>
          <h2>Armband verbinden</h2>
          {bluetoothAvailable()
            ? <><PairingHelp /><button class="primary" disabled={!!s.busy} onClick={s.connect}>Armband verbinden</button></>
            : <NoBluetooth />}
        </li>
      </ol>
      <p>Noch kein Armband zur Hand? <button class="plain" disabled={!!s.busy} onClick={s.enterDemo}>Mit Demodaten umsehen</button></p>
      <p><FilePick label="Sicherung einspielen" accept=".json" onFiles={(f) => s.restore(f[0])} /></p>
    </div>
  )
}

export const NoBluetooth = () => (
  <p class="warn">Dieser Browser kann kein Bluetooth. Öffne die App in Chrome oder Edge auf Windows, Mac oder Android. Safari und Firefox können es nicht.</p>
)

export const PairingHelp = () => (
  <ul class="steps">
    <li>Whoop-App ganz schliessen oder Bluetooth am Handy ausschalten. Das Armband hält nur eine Kopplung.</li>
    <li>Mehrmals auf das Armband tippen, bis die LEDs blau blinken.</li>
    <li>Unten verbinden und das Armband in der Liste wählen.</li>
    {native && <li>Android fragt danach, ob du koppeln willst. Kommt kein Fenster, wische von oben herunter und tippe auf die Anfrage.</li>}
  </ul>
)

export function SyncButton() {
  const s = useStore()
  if (s.link !== 'gekoppelt' || s.demo) return null
  if (s.autoSync) return <button disabled={!!s.busy} onClick={s.sync}>{s.syncing ? `${s.syncing.samples.toLocaleString('de-CH')} Messpunkte geholt` : 'Jetzt holen'}</button>
  return (
    <Confirm label={s.syncing ? `${s.syncing.samples.toLocaleString('de-CH')} Messpunkte geholt` : 'Daten vom Armband holen'} class="primary" disabled={!!s.busy} onYes={() => s.setAutoSync(true)} yes="Ja, ab jetzt automatisch holen"
      question={<p>Was die App geholt hat, darf das Armband löschen. Die Whoop-App bekommt sie danach nicht mehr. Hast du den Whoop-Export schon gesichert? Danach holt Eigenpuls neue Daten bei jeder Verbindung von selbst.</p>} />
  )
}
