import { useEffect, useRef, useState } from 'preact/hooks'
import { cleanBeats, coherence } from '../analysis/hrv'
import { clock } from '../analysis/time'
import { bluetoothAvailable } from '../ble/web'
import { native } from '../native'
import { daysToCsv } from '../data/compute'
import { store, useStore } from '../store'
import type { Profile } from '../types'
import { Report } from './history'
import { Confirm, download, Section } from './parts'
import { FilePick, NoBluetooth, PairingHelp, SyncButton } from './today'

const STATUS = { getrennt: 'Nicht verbunden', verbinde: 'Verbinde', live: 'Live-Puls', gekoppelt: 'Gekoppelt' }

export function More() {
  const s = useStore()
  const [report, setReport] = useState(false)
  if (report) return <Report onBack={() => setReport(false)} />
  return (
    <>
      <h1>Mehr</h1>
      <div class="cols">
        <div>
          <Section title="Armband" aside={<span>{STATUS[s.link]}{s.battery !== null && `, Akku ${s.battery} %`}</span>}>
            {!bluetoothAvailable() ? <NoBluetooth /> : s.link === 'getrennt'
              ? <><PairingHelp /><button class="primary" disabled={!!s.busy} onClick={s.connect}>Armband verbinden</button></>
              : <>
                {s.link === 'live' && <p>Der Live-Puls läuft, aber das Armband hat die Kopplung abgelehnt. Trenne es, mach es in der Whoop-App und in den Bluetooth-Einstellungen vergessen und versuche es nochmals, während die LEDs blau blinken. Ohne Kopplung zählt nur, was bei offener App aufgezeichnet wird.</p>}
                {s.strap.clockOk === false && <p class="warn">Die Uhr im Armband stimmt nicht. So speichert es keine Nächte.</p>}
                <div class="row wrap"><SyncButton /><button onClick={s.disconnect}>Trennen</button></div>
              </>}
            {s.autoSync && <label class="check"><input type="checkbox" checked onChange={() => s.setAutoSync(false)} />Daten bei jeder Verbindung automatisch holen</label>}
            {s.lastSync && <p class="hint">Zuletzt geholt am {new Date(s.lastSync * 1000).toLocaleString('de-CH')}</p>}
            <details><summary>Verbindungsprotokoll</summary><pre>{s.logLines.join('\n') || 'Noch leer'}</pre></details>
          </Section>
          <Breathing />
          <AlarmSettings />
        </div>
        <div>
          <Section title="Arzt-Report"><p>Eine Seite mit deinen Werten der letzten 30 oder 90 Tage, zum Drucken oder als PDF.</p><button onClick={() => setReport(true)}>Bericht ansehen</button></Section>
          <ProfileForm />
          <Section title="Daten">
            <div class="row wrap">
              <FilePick label="Whoop-Export laden" accept=".zip,.csv" multiple onFiles={s.importWhoop} />
              <button onClick={async () => download(`eigenpuls-sicherung-${s.today}.json`, JSON.stringify(await s.db.backup()), 'application/json')}>Sicherung speichern</button>
              <FilePick label="Sicherung einspielen" accept=".json" onFiles={(f) => s.restore(f[0])} />
              <button onClick={() => download(`eigenpuls-${s.today}.csv`, `\uFEFF${daysToCsv(s.days)}`, 'text/csv')}>Tabelle speichern (CSV)</button>
            </div>
            <p class="hint">Alles liegt nur {native ? 'in dieser App. Löschst du die App' : 'in diesem Browser. Löschst du dessen Daten'}, sind sie weg. Speichere darum ab und zu eine Sicherung. Tageswerte bleiben unbegrenzt, Sekundenwerte 90 Tage und nicht in der Sicherung.</p>
            {!s.demo && <Confirm label="Alles löschen" yes="Endgültig löschen" onYes={s.clearAll} question={<p>Alle Messwerte, Einträge und der API-Schlüssel werden auf diesem Gerät gelöscht.</p>} />}
          </Section>
          <AppSection />
          <Section title="Über Eigenpuls">
            <p>Unabhängiges, privates Projekt ohne Verbindung zu WHOOP, Inc. Kein Medizinprodukt. Erholung, Belastung und Schlafphasen sind eigene Schätzungen und weichen von Whoop ab.</p>
            <p>Das Wissen über das Funkprotokoll stammt aus dem Projekt NOOP (github.com/ryanbr/noop) und seinen Vorarbeiten.</p>
          </Section>
        </div>
      </div>
    </>
  )
}

declare const __VERSION__: string

function AppSection() {
  const s = useStore()
  if (!native) {
    if (!/Android/.test(navigator.userAgent)) return null
    return (
      <Section title="App für Android">
        <p>Die App verbindet sich auch im Hintergrund und nach einem Neustart von selbst mit dem Armband und holt die Daten ohne dein Zutun.</p>
        <p><a class="button" href="./eigenpuls.apk">App herunterladen</a></p>
        <p class="hint">Deine Daten ziehen nicht von selbst um. Speichere hier eine Sicherung und spiele sie in der App ein. Verbinde das Armband danach nur noch mit der App.</p>
      </Section>
    )
  }
  return (
    <Section title="App" aside={s.app && <span>Version {s.app.app}</span>}>
      <p>Neue Versionen der Oberfläche und Auswertung lädt die App von selbst. Gerade läuft {__VERSION__}.</p>
      <div class="row wrap">
        {s.app?.apk && <button class="primary" disabled={!!s.busy} onClick={s.installUpdate}>Version {s.app.apk} installieren</button>}
        <button disabled={!!s.busy} onClick={s.checkUpdate}>Jetzt nach Updates suchen</button>
      </div>
    </Section>
  )
}

function ProfileForm() {
  const s = useStore()
  const p = s.profile
  const read = (f: FormData): Profile => {
    const n = (k: string) => Number(f.get(k)) || null
    return { birthYear: n('birthYear'), sex: (f.get('sex') || null) as Profile['sex'], weightKg: n('weightKg'), maxHr: n('maxHr'), sleepNeedMin: Math.round((n('sleep') ?? 8) * 60) }
  }
  return (
    <Section title="Profil">
      <form class="form two" key={JSON.stringify(p)} onSubmit={(e) => { e.preventDefault(); s.saveProfile(read(new FormData(e.currentTarget))) }}>
        <label class="field">Geburtsjahr<input name="birthYear" type="number" min="1920" max="2020" defaultValue={p.birthYear ?? ''} /></label>
        <label class="field">Körperliches Geschlecht<select name="sex"><option value="">Keine Angabe</option><option value="w" selected={p.sex === 'w'}>Weiblich</option><option value="m" selected={p.sex === 'm'}>Männlich</option></select></label>
        <label class="field">Gewicht in kg<input name="weightKg" type="number" min="30" max="250" step="0.1" defaultValue={p.weightKg ?? ''} /></label>
        <label class="field">Maximalpuls, falls gemessen<input name="maxHr" type="number" min="120" max="230" defaultValue={p.maxHr ?? ''} /></label>
        <label class="field">Schlafbedarf in Stunden<input name="sleep" type="number" min="5" max="11" step="0.25" defaultValue={p.sleepNeedMin / 60} /></label>
        <button class="primary" disabled={!!s.busy}>Profil speichern</button>
      </form>
      <p class="hint">Für Pulszonen, Belastung und Kalorien. Ohne Alter rechnet die App mit einem Maximalpuls von 190.</p>
    </Section>
  )
}

function AlarmSettings() {
  const s = useStore()
  const a = s.alarm
  useEffect(() => {
    if (!a.on || native) return
    // Hält den Bildschirm wach, sonst schläft der Browser und mit ihm der Wecker.
    let lock: WakeLockSentinel | null = null
    const take = async () => { if (!document.hidden) lock = await navigator.wakeLock?.request('screen').catch(() => null) ?? null }
    void take()
    document.addEventListener('visibilitychange', take)
    return () => { document.removeEventListener('visibilitychange', take); void lock?.release() }
  }, [a.on])
  return (
    <Section title="Wecker im leichten Schlaf">
      <div class="form two">
        <label class="field">Spätestens um<input type="time" value={a.time} onChange={(e) => e.currentTarget.value && s.saveAlarm({ ...a, time: e.currentTarget.value })} /></label>
        <label class="field">Fenster<select value={a.windowMin} onChange={(e) => s.saveAlarm({ ...a, windowMin: Number(e.currentTarget.value) })}>{[15, 30, 45].map((x) => <option key={x} value={x}>{x} Minuten davor</option>)}</select></label>
      </div>
      <button aria-pressed={a.on} onClick={() => s.saveAlarm({ ...a, on: !a.on })}>{a.on ? 'Wecker ausschalten' : 'Wecker einschalten'}</button>
      <p class="hint">{native
        ? 'Das Handy klingelt spätestens zur eingestellten Zeit, bei leichtem Schlaf schon vorher. Früher wecken geht nur mit verbundenem Armband.'
        : 'Funktioniert nur, solange diese Seite offen, das Gerät wach und das Armband verbunden ist. Stell für Wichtiges einen zweiten Wecker.'}</p>
    </Section>
  )
}

export function Ringing() {
  const s = useStore()
  useEffect(() => {
    if (!s.ringing || native) return
    const audio = new AudioContext()
    const beep = () => {
      const o = audio.createOscillator(), g = audio.createGain()
      o.frequency.value = 660
      g.gain.setValueAtTime(0.0001, audio.currentTime)
      g.gain.exponentialRampToValueAtTime(0.4, audio.currentTime + 0.05)
      g.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + 0.5)
      o.connect(g).connect(audio.destination)
      o.start()
      o.stop(audio.currentTime + 0.5)
    }
    beep()
    const t = setInterval(beep, 1000)
    return () => { clearInterval(t); void audio.close() }
  }, [s.ringing])
  if (!s.ringing) return null
  return <div class="ringing" role="alertdialog" aria-label="Wecker"><p>{clock(Date.now() / 1000)}</p><button class="primary" autofocus onClick={store.stopRinging}>Ich bin wach</button></div>
}

const PACE = 6

function Breathing() {
  const s = useStore()
  const [start, setStart] = useState<number | null>(null)
  const [now, setNow] = useState(0)
  const vibrate = useRef(false)
  useEffect(() => {
    if (start === null) return
    const t = setInterval(() => setNow(Date.now()), 250)
    return () => clearInterval(t)
  }, [start])
  const phase = start === null ? 0 : ((now - start) / 1000) % (60 / PACE)
  const inhale = phase < 60 / PACE / 2
  useEffect(() => { if (start !== null && vibrate.current && s.strap.canSync) s.strap.buzz(1).catch(() => {}) }, [inhale, start])
  const beats = start === null ? [] : cleanBeats(s.live.filter((x) => x.t > now / 1000 - 60))
  const match = beats.length ? coherence(beats, PACE) : null
  return (
    <Section title="Ruhig atmen">
      <p>Sechs Atemzüge pro Minute beruhigen Puls und Kopf. Fünf Sekunden ein, fünf aus.</p>
      {start !== null && (
        <div class="breath">
          <i class={inhale ? 'in' : 'out'} />
          <p aria-live="off"><b>{inhale ? 'Einatmen' : 'Ausatmen'}</b><small>{Math.floor((now - start) / 60000)}:{String(Math.floor(((now - start) / 1000) % 60)).padStart(2, '0')}</small></p>
          <p>{match === null ? <small>{s.link === 'getrennt' ? 'Mit verbundenem Armband siehst du, wie gut dein Puls mitschwingt.' : 'Messe, wie dein Puls mitschwingt'}</small> : <><b>{match} %</b><small>Puls im Takt</small></>}</p>
        </div>
      )}
      <div class="row wrap">
        <button class={start === null ? 'primary' : ''} onClick={() => { setNow(Date.now()); setStart(start === null ? Date.now() : null) }}>{start === null ? 'Atemübung starten' : 'Beenden'}</button>
        {s.strap.canSync && <label class="check"><input type="checkbox" onChange={(e) => { vibrate.current = e.currentTarget.checked }} />Armband vibriert im Takt</label>}
      </div>
    </Section>
  )
}
