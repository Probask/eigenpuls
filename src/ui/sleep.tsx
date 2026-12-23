import { useState } from 'preact/hooks'
import { sleepNeed } from '../analysis/recovery'
import { mean } from '../analysis/stats'
import { clock, duration } from '../analysis/time'
import { useStore } from '../store'
import type { Day } from '../types'
import { Hypnogram, Trend } from './charts'
import { longDate, Meter, Section, shortDate } from './parts'

export function SleepSummary({ day }: { day: Day }) {
  const s = useStore()
  const sl = day.sleep!
  // Bedarf für diese Nacht, also aus den Tagen davor.
  const { need } = sleepNeed(day.date, s.days.filter((d) => d.date < day.date), s.profile.sleepNeedMin)
  return (
    <>
      <Meter value={sl.asleepMin} max={need} label={`${duration(sl.asleepMin)} von ${duration(need)} Bedarf`} />
      <p class="facts">
        <span><b>{Math.min(100, Math.round((100 * sl.asleepMin) / need))} %</b> von {duration(need)} Bedarf</span>
        <span><b>{clock(sl.start)}</b> bis <b>{clock(sl.end)}</b></span>
        {sl.efficiency !== null && <span><b>{Math.round(sl.efficiency)} %</b> der Zeit im Bett geschlafen</span>}
      </p>
    </>
  )
}

export function SleepPage() {
  const s = useStore()
  const nights = s.days.filter((d) => d.sleep)
  const [picked, pick] = useState<string | null>(null)
  const day = nights.find((d) => d.date === picked) ?? nights.at(-1)
  if (!day) return <><h1>Schlaf</h1><p>Sobald eine Nacht aufgezeichnet oder importiert ist, erscheint sie hier.</p></>
  const sl = day.sleep!
  const need = sleepNeed(s.days.at(-1)!.date, s.days, s.profile.sleepNeedMin)
  const recent = nights.slice(-14)
  const phases = [['Tief', sl.deepMin, 'tief'], ['REM', sl.remMin, 'rem'], ['Leicht', sl.lightMin, 'leicht'], ['Wach', sl.awakeMin, 'wach']] as const
  const minutesOf = (t: number) => { const d = new Date(t * 1000); return ((d.getHours() + 12) % 24) * 60 + d.getMinutes() }
  const spread = recent.length >= 5 ? (() => { const v = recent.map((d) => minutesOf(d.sleep!.start)); const m = mean(v); return mean(v.map((x) => Math.abs(x - m))) })() : null
  return (
    <>
      <h1>Schlaf</h1>
      <div class="cols">
        <div>
          <Section title={`Nacht auf ${longDate(day.date)}`} aside={<b class="big">{duration(sl.asleepMin)}</b>}>
            <SleepSummary day={day} />
            {sl.stages && <Hypnogram sleep={sl} />}
            {sl.deepMin !== null && (
              <table class="phases"><tbody>{phases.map(([name, min, key]) => (
                <tr key={key}><th><i style={{ background: `var(--${key})` }} />{name}</th><td>{duration(min!)}</td><td>{Math.round((100 * min!) / (sl.asleepMin + sl.awakeMin))} %</td></tr>
              ))}</tbody></table>
            )}
            <p class="hint">{day.origin === 'whoop' ? 'Phasen aus dem Whoop-Export.' : 'Die Phasen sind aus Puls und Bewegung geschätzt. Verlässlich sind Dauer und Zeiten, nicht einzelne Minuten.'}</p>
          </Section>
          {day.naps.length > 0 && <Section title="Nickerchen"><ul class="list">{day.naps.map((n) => <li key={n.start}><span class="grow">{clock(n.start)} bis {clock(n.end)}</span><b>{duration(n.asleepMin)}</b></li>)}</ul></Section>}
        </div>
        <div>
          <Section title="Bedarf heute Nacht" aside={<b class="big">{duration(need.need)}</b>}>
            <p>{need.debt >= 30 ? `Dir fehlen aus den letzten 7 Nächten ${duration(need.debt)}. Ein Viertel davon ist eingerechnet.` : 'Kein nennenswertes Defizit aus den letzten 7 Nächten.'}</p>
          </Section>
          <Section title="Letzte 14 Nächte">
            <Trend bars label="Schlafdauer der letzten Nächte in Stunden" color="var(--night-ink)" points={recent.map((d) => ({ label: shortDate(d.date), value: d.sleep!.asleepMin / 60 }))} format={(v) => duration(v * 60)} />
            {spread !== null && <p>Deine Einschlafzeit schwankt im Schnitt um {Math.round(spread)} Minuten.</p>}
            <label class="field">Nacht ansehen
              <select value={day.date} onChange={(e) => pick(e.currentTarget.value)}>{[...nights].reverse().slice(0, 60).map((d) => <option key={d.date} value={d.date}>{longDate(d.date)}</option>)}</select>
            </label>
          </Section>
        </div>
      </div>
    </>
  )
}
