/** Zustand der App. Verbindet Armband, Speicher und Auswertung, kennt keine Oberfläche. */
import { useEffect, useState } from 'preact/hooks'
import { cleanBeats, rmssd } from './analysis/hrv'
import { maxHeartRate, workoutFrom } from './analysis/load'
import { toMinutes } from './analysis/minutes'
import { findSleep } from './analysis/sleep'
import { at, clock, dateKey, shiftDate } from './analysis/time'
import { WebStrap, type LinkStatus } from './ble/web'
import { native, type AppInfo } from './native'
import { DEFAULT_COACH, type CoachSettings } from './data/coach'
import { journalEffects, mergeDays, recompute } from './data/compute'
import { Db, type Backup } from './data/db'
import { demoDays, demoJournal } from './data/demo'
import { importWhoopFiles } from './data/whoop'
import { DEFAULT_PROFILE, type Day, type JournalEntry, type Profile, type Sample, type Workout } from './types'

const KEEP_RAW_DAYS = 90
const DEMO_DAYS = 21
/** So oft holt die App bei bestehender Verbindung neue Daten aus dem Armband. */
const SYNC_EVERY = 1800

export interface Alarm { on: boolean; time: string; windowMin: number }
export const DEFAULT_QUESTIONS = ['Alkohol getrunken', 'Koffein nach 14 Uhr', 'Spät gegessen', 'Bildschirm im Bett', 'Krank gefühlt']

const text = (e: unknown) => (e instanceof Error ? e.message : String(e))

class Store {
  ready = false
  demo = false
  busy: string | null = null
  /** Kurze Rückmeldung unten im Bild */
  notice: { text: string; bad: boolean } | null = null
  days: Day[] = []
  workouts: Workout[] = []
  journal: JournalEntry[] = []
  questions = DEFAULT_QUESTIONS
  profile: Profile = DEFAULT_PROFILE
  coach: CoachSettings = DEFAULT_COACH
  alarm: Alarm = { on: false, time: '06:45', windowMin: 30 }
  ringing = false
  link: LinkStatus = 'getrennt'
  linkName: string | null = null
  battery: number | null = null
  syncing: { samples: number; newest: number | null } | null = null
  lastSync: number | null = null
  /** Von selbst nachholen, erst nach der ausdrücklichen Zustimmung beim ersten Holen */
  autoSync = false
  live: Sample[] = []
  training: { start: number; name: string } | null = null
  logLines: string[] = []
  /** Nur in der Android-App */
  app: AppInfo | null = null

  db!: Db
  private real!: Db
  private buffer: Sample[] = []
  private listeners = new Set<() => void>()
  private noticeTimer = 0
  private oldestSynced = Infinity
  private syncDue = false
  private lastTry = 0
  private hidden = false

  strap = new WebStrap({
    status: (s, name) => { this.link = s; this.linkName = name; if (s === 'getrennt') this.battery = null; this.emit()
      if (s === 'gekoppelt') { this.syncDue = true; setTimeout(() => { this.catchUp(); this.savePower() }, 1500) }
      this.tellNative()
    },
    sample: (s) => {
      this.live = [...this.live.filter((x) => x.t > s.t - 300), s]
      this.buffer.push(s)
      this.emit()
    },
    battery: (p) => { this.battery = p; this.emit(); this.tellNative() },
    save: async (samples, raw) => {
      await this.real.addSamples(samples, raw)
      for (const s of samples) this.oldestSynced = Math.min(this.oldestSynced, s.t)
    },
    progress: (samples, newest) => { this.syncing = { samples, newest }; this.emit() },
    log: (line) => { this.logLines = [...this.logLines.slice(-199), `${clock(Date.now() / 1000)} ${line}`]; this.emit() },
  })

  subscribe(f: () => void) { this.listeners.add(f); return () => { this.listeners.delete(f) } }
  private emit() { for (const f of this.listeners) f() }
  set(patch: Partial<Pick<Store, 'ringing'>>) { Object.assign(this, patch); this.emit() }

  say(message: string, bad = false) {
    this.notice = { text: message, bad }
    clearTimeout(this.noticeTimer)
    this.noticeTimer = window.setTimeout(() => { this.notice = null; this.emit() }, bad ? 9000 : 4500)
    this.emit()
  }

  /** Führt etwas Längeres aus, zeigt es an und meldet Fehler verständlich. */
  async run(label: string, work: () => Promise<string | void>) {
    if (this.busy) return
    this.busy = label
    this.emit()
    try {
      const done = await work()
      if (done) this.say(done)
    } catch (e) {
      // NotFoundError: Geräteauswahl ohne Auswahl geschlossen, das ist kein Fehler.
      if (!(e instanceof DOMException && e.name === 'NotFoundError')) this.say(text(e), true)
    } finally {
      this.busy = null
      this.emit()
    }
  }

  async start() {
    this.real = this.db = await Db.open('eigenpuls')
    await navigator.storage?.persist?.().catch(() => false)
    await this.db.prune(Date.now() / 1000 - KEEP_RAW_DAYS * 86400)
    await this.load()
    this.ready = true
    this.emit()
    setInterval(() => this.flush().catch((e) => this.say(`Speichern gescheitert: ${text(e)}`, true)), 20_000)
    setInterval(() => { if (this.link !== 'getrennt' && !this.demo && !this.busy) this.update(Date.now() / 1000).catch((e) => this.say(text(e), true)) }, 300_000)
    setInterval(() => this.catchUp(), 15_000)
    if (native) this.startNative()
    if (this.autoSync || native) void this.strap.resume().catch(() => {})
    setInterval(() => this.checkAlarm(), 15_000)
    addEventListener('visibilitychange', () => { if (document.hidden) void this.flush().catch(() => {}) })
  }

  // Android-App

  private startNative() {
    const app = native!
    app.on('show', () => { this.hidden = false; this.savePower(); void this.loadInfo() })
    app.on('hide', () => { this.hidden = true; this.savePower(); void this.flush().catch(() => {}) })
    app.on('pairing', () => {
      const ask = 'Android fragt nach der Kopplung. Wische oben herunter und bestätige sie'
      if (this.busy) { this.busy = ask; this.emit() } else this.say(ask)
    })
    app.on('tick', () => {
      void this.flush().catch(() => {})
      // Der Takt kommt ungenau. Etwas Spielraum, damit nicht jedes zweite Mal ausfällt.
      if (Date.now() / 1000 - this.lastTry > SYNC_EVERY / 2) this.syncDue = true
      this.catchUp()
    })
    app.on('ring', () => { this.set({ ringing: true }); if (this.strap.canSync) this.strap.buzz(4).catch(() => {}) })
    app.on('silence', () => this.set({ ringing: false }))
    void app.call('ready')
    void app.call('alarm', { on: this.alarm.on, time: this.alarm.time })
    this.tellNative()
    void this.loadInfo()
  }
  private async loadInfo() { this.app = await native!.call<AppInfo>('info'); this.emit() }

  /** Ohne Fenster reicht, was das Armband selbst speichert. Training und Wecker brauchen den Puls sofort. */
  private savePower() {
    if (!native || this.link !== 'gekoppelt') return
    void this.strap.setPulse(!this.hidden || !!this.training || this.alarm.on).catch(() => {})
  }

  private tellNative() {
    if (!native) return
    const text = this.link === 'getrennt' ? 'Kein Armband verbunden' : this.link === 'verbinde' ? 'Wartet auf das Armband'
      : [this.link === 'gekoppelt' ? 'Armband verbunden' : 'Nur Live-Puls', this.battery !== null && `Akku ${this.battery} %`, this.lastSync && `Daten bis ${clock(this.lastSync)}`].filter(Boolean).join(', ')
    void native.call('status', { text })
  }

  checkUpdate = () => this.run('Suche nach Updates', async () => {
    const r = await native!.call<string>('update')
    await this.loadInfo()
    if (r === 'neu') { await this.flush(); await native!.call('reload'); return 'Neue Version geladen' }
    return this.app?.apk ? `Version ${this.app.apk} ist bereit` : 'Alles aktuell'
  })
  installUpdate = () => this.run('Lade die neue Version', async () => { await native!.call('install') })

  private async load() {
    this.days = mergeDays(await this.db.days())
    this.workouts = (await this.db.workouts()).filter((w) => !w.hidden).sort((a, b) => a.start - b.start)
    this.journal = await this.db.journal()
    this.questions = await this.db.get('questions', DEFAULT_QUESTIONS)
    this.profile = await this.db.get('profile', DEFAULT_PROFILE)
    this.coach = await this.real.get('coach', DEFAULT_COACH)
    this.alarm = await this.real.get('alarm', this.alarm)
    this.lastSync = await this.real.get('lastSync', null)
    this.autoSync = await this.real.get('autoSync', false)
    this.training = await this.real.get('training', null)
    this.emit()
  }

  private async flush() {
    const s = this.buffer
    if (!s.length) return
    this.buffer = []
    try {
      await this.real.addSamples(s)
    } catch (e) {
      this.buffer = [...s, ...this.buffer]
      throw e
    }
  }

  async update(since: number) {
    await this.flush()
    await recompute(this.db, this.profile, since, this.demo ? 'demo' : 'eigen')
    await this.load()
  }

  // Armband

  connect = () => this.run('Verbinde', async () => {
    if (this.demo) await this.leaveDemo()
    await this.strap.connect()
    return this.link === 'gekoppelt' ? 'Armband gekoppelt' : 'Live-Puls verbunden, ohne Zugriff auf den Speicher'
  })
  disconnect = () => this.strap.disconnect()

  /** Holt nach jedem Verbinden und danach halbstündlich, was das Armband inzwischen gespeichert hat. */
  private catchUp() {
    const now = Date.now() / 1000
    if (!this.autoSync || this.demo || this.busy || this.link !== 'gekoppelt') return
    if (!this.syncDue && now - this.lastTry < SYNC_EVERY) return
    void this.sync()
  }
  setAutoSync = async (on: boolean) => { await this.real.set('autoSync', on); this.autoSync = on; this.syncDue = on; this.emit(); this.catchUp() }

  sync = () => this.run('Hole Daten vom Armband', async () => {
    this.syncDue = false
    this.lastTry = Date.now() / 1000
    this.oldestSynced = Infinity
    this.syncing = { samples: 0, newest: null }
    try {
      const r = await this.strap.sync()
      if (!r.complete && !r.samples) throw new Error('Das Armband hat keine Daten geschickt. Die App versucht es später wieder')
      this.lastSync = Date.now() / 1000
      await this.real.set('lastSync', this.lastSync)
      this.tellNative()
      return `${r.samples.toLocaleString('de-CH')} Messpunkte geholt${r.complete ? '' : ', das Armband hat vorzeitig aufgehört'}`
    } finally {
      this.syncing = null
      if (this.oldestSynced < Infinity) await this.update(this.oldestSynced)
    }
  })

  // Training

  startTraining = async (name: string) => {
    this.training = { start: Math.floor(Date.now() / 1000), name }
    await this.real.set('training', this.training)
    this.emit()
  }
  stopTraining = () => this.run('Speichere Training', async () => {
    const t = this.training!
    await this.flush()
    const minutes = toMinutes(await this.real.samples(t.start, Date.now() / 1000))
    this.training = null
    await this.real.set('training', null)
    if (minutes.length < 2) throw new Error('Zu wenig Pulsdaten, das Training wurde nicht gespeichert')
    await this.real.putWorkouts([workoutFrom(minutes, this.restingHr, this.profile, t.name, 'manuell')])
    await this.update(t.start)
    return 'Training gespeichert'
  })
  renameWorkout = async (w: Workout, name: string) => {
    if (!name.trim() || name === w.name) return
    // Ein erkanntes Training wird damit zu einem eigenen und bei der nächsten Auswertung nicht ersetzt.
    if (w.origin === 'erkannt') await this.db.deleteWorkout(w.id)
    await this.db.putWorkouts([w.origin === 'erkannt' ? { ...w, id: `manuell-${w.start}`, origin: 'manuell', name: name.trim() } : { ...w, name: name.trim() }])
    await this.load()
  }
  removeWorkout = async (w: Workout) => {
    await this.db.deleteWorkout(w.id)
    if (w.origin !== 'whoop') await this.db.putWorkouts([{ ...w, id: `manuell-${w.start}`, origin: 'manuell', hidden: true }])
    await this.load()
  }

  // Tagebuch

  answer = async (date: string, question: string, yes: boolean) => {
    await this.db.putJournal([{ id: `${date}|${question}`, date, question, yes }])
    this.journal = await this.db.journal()
    this.emit()
  }
  setQuestions = async (q: string[]) => { await this.db.set('questions', q); this.questions = q; this.emit() }

  // Einstellungen

  saveProfile = (p: Profile) => this.run('Rechne neu', async () => {
    await this.db.set('profile', p)
    this.profile = p
    await this.update(Date.now() / 1000 - 30 * 86400)
    return 'Profil gespeichert'
  })
  saveCoach = async (c: CoachSettings) => { await this.real.set('coach', c); this.coach = c; this.emit() }
  saveAlarm = async (a: Alarm) => { await this.real.set('alarm', a); this.alarm = a; this.emit(); void native?.call('alarm', { on: a.on, time: a.time }); this.savePower() }

  // Daten

  importWhoop = (files: File[]) => this.run('Lese Whoop-Export', async () => {
    if (this.demo) await this.leaveDemo()
    const r = importWhoopFiles(await Promise.all(files.map(async (f) => ({ name: f.name, data: new Uint8Array(await f.arrayBuffer()) }))))
    await this.db.putDays(r.days)
    await this.db.putWorkouts(r.workouts)
    await this.db.putJournal(r.journal)
    // Die gewohnten Fragen weiterführen, damit frühere Antworten bei der Auswirkung mitzählen.
    const asked = [...new Set(r.journal.map((j) => j.question))]
    if (asked.length && this.questions === DEFAULT_QUESTIONS) await this.db.set('questions', asked)
    await this.load()
    return `${r.days.length} Tage, ${r.workouts.length} Trainings und ${r.journal.length} Tagebucheinträge übernommen`
  })
  restore = (file: File) => this.run('Spiele Sicherung ein', async () => {
    if (this.demo) await this.leaveDemo()
    let data: Backup
    try { data = JSON.parse(await file.text()) } catch { throw new Error('Die Datei ist keine lesbare Sicherung') }
    await this.db.restore(data)
    await this.load()
    return 'Sicherung eingespielt'
  })
  clearAll = () => this.run('Lösche', async () => {
    this.strap.disconnect()
    this.buffer = []
    await this.real.clear()
    await this.load()
    return 'Alles gelöscht'
  })

  enterDemo = () => this.run('Erzeuge Demodaten', async () => {
    const db = await Db.open('eigenpuls-demo')
    await db.clear()
    const now = Date.now() / 1000
    for (const s of demoDays(DEMO_DAYS, now)) await db.addSamples(s)
    await db.putJournal(demoJournal(DEMO_DAYS, now))
    await db.set('questions', ['Alkohol getrunken', 'Vor dem Schlafen gelesen'])
    await db.set('profile', { ...DEFAULT_PROFILE, birthYear: 1995, sex: 'm', weightKg: 75 })
    await recompute(db, await db.get('profile', DEFAULT_PROFILE), 0, 'demo')
    this.db = db
    this.demo = true
    await this.load()
  })
  leaveDemo = async () => {
    await this.db.clear()
    this.db.close()
    this.db = this.real
    this.demo = false
    await this.load()
  }

  stopRinging = () => { this.set({ ringing: false }); void native?.call('silence') }

  // Abgeleitete Werte

  get today() { return dateKey(Date.now() / 1000) }
  /** Letzter Tag mit Daten. Nach einer Pause beziehen sich Verlauf und Bericht darauf. */
  get lastDay() { const d = this.days.at(-1)?.date; return d && d < shiftDate(this.today, -7) ? d : this.today }
  day(date: string) { return this.days.find((d) => d.date === date) }
  get restingHr() { return this.days.findLast((d) => d.rhr !== null)?.rhr ?? 60 }
  get maxHr() { return maxHeartRate(this.profile) }
  get effects() { return journalEffects(this.journal, this.days) }
  get liveHr() { const s = this.live.at(-1); return s && s.t > Date.now() / 1000 - 10 ? s.hr : null }
  get liveHrv() { return rmssd(cleanBeats(this.live), 40) }

  // Wecker

  private rangOn = ''
  private async checkAlarm() {
    const a = this.alarm
    if (!a.on || this.ringing) return
    const now = Date.now() / 1000
    const [h, m] = a.time.split(':').map(Number)
    // Kurz nach Mitternacht kann das Weckfenster von heute schon am Vorabend begonnen haben.
    for (const date of [this.today, shiftDate(this.today, 1)]) {
      const target = at(date, h) + m * 60
      if (this.rangOn === date || now < target - a.windowMin * 60 || now > target + 600) continue
      if (now < target && !(await this.sleepingLightly(now))) continue
      this.rangOn = date
      // Die App klingelt zur spätesten Zeit selbst, hier geht es nur um den früheren Moment.
      if (native) { if (now < target) void native.call('ring'); return }
      this.ringing = true
      this.emit()
      if (this.strap.canSync) this.strap.buzz(4).catch(() => {})
    }
  }
  private async sleepingLightly(now: number): Promise<boolean> {
    await this.flush()
    const s = findSleep(toMinutes(await this.real.samples(now - 10 * 3600, now))).at(-1)
    if (!s) return false
    if (now - s.end > 180) return now - s.end < 1800
    return s.stages!.slice(-4).every((x) => x === 'leicht' || x === 'wach')
  }
}

export const store = new Store()

export function useStore(): Store {
  const [, tick] = useState(0)
  useEffect(() => store.subscribe(() => tick((n) => n + 1)), [])
  return store
}
