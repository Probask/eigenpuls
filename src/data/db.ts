import type { Day, JournalEntry, Sample, Workout } from '../types'

/** Messpunkte liegen in 10-Minuten-Blöcken, sonst wären es 86400 Einträge pro Tag. */
const BLOCK = 600

/** Spaltenweise gepackt, sonst belegt ein Jahr mehrere Gigabyte. NaN und -1 stehen für "kein Wert". */
interface Block {
  t: number
  off: Uint16Array; hr: Uint8Array; live: Uint8Array
  /** Anzahl Schlagabstände je Punkt, die Abstände selbst liegen fortlaufend in rr */
  n: Uint8Array; rr: Uint16Array
  motion: Float32Array; temp: Float32Array; steps: Int32Array; state: Int8Array
  /** Fehlt in Blöcken aus Version 0.1 */
  activity?: Int8Array
}

export function pack(t: number, s: Sample[]): Block {
  return {
    t,
    off: Uint16Array.from(s, (x) => x.t - t),
    hr: Uint8Array.from(s, (x) => x.hr),
    live: Uint8Array.from(s, (x) => (x.src === 'live' ? 1 : 0)),
    n: Uint8Array.from(s, (x) => x.rr.length),
    rr: Uint16Array.from(s.flatMap((x) => x.rr)),
    motion: Float32Array.from(s, (x) => x.motion ?? NaN),
    temp: Float32Array.from(s, (x) => x.temp ?? NaN),
    steps: Int32Array.from(s, (x) => x.steps ?? -1),
    state: Int8Array.from(s, (x) => x.state ?? -1),
    activity: Int8Array.from(s, (x) => x.activity ?? -1),
  }
}

export function unpack(b: Block): Sample[] {
  let r = 0
  return Array.from(b.off, (off, i) => {
    const s: Sample = { t: b.t + off, hr: b.hr[i], rr: Array.from(b.rr.subarray(r, r += b.n[i])), src: b.live[i] ? 'live' : 'band' }
    if (!Number.isNaN(b.motion[i])) s.motion = b.motion[i]
    if (!Number.isNaN(b.temp[i])) s.temp = b.temp[i]
    if (b.steps[i] >= 0) s.steps = b.steps[i]
    if (b.state[i] >= 0) s.state = b.state[i]
    if (b.activity && b.activity[i] >= 0) s.activity = b.activity[i]
    return s
  })
}

const STORES = {
  blocks: 't', days: ['date', 'origin'], workouts: 'id', journal: 'id', kv: 'key', raw: undefined,
} as const
type StoreName = keyof typeof STORES

const promise = <T>(r: IDBRequest<T>) =>
  new Promise<T>((ok, err) => { r.onsuccess = () => ok(r.result); r.onerror = () => err(r.error) })

export interface Backup {
  format: 'eigenpuls'
  version: 1
  days: Day[]
  workouts: Workout[]
  journal: JournalEntry[]
  profile: unknown
}

export class Db {
  private constructor(private idb: IDBDatabase) {}

  static async open(name: string): Promise<Db> {
    const req = indexedDB.open(name, 1)
    req.onupgradeneeded = () => {
      for (const [store, keyPath] of Object.entries(STORES)) {
        req.result.createObjectStore(store, keyPath ? { keyPath: keyPath as string | string[] } : { autoIncrement: true })
      }
    }
    return new Db(await promise(req))
  }

  /** Kehrt erst zurück, wenn die Transaktion abgeschlossen ist. */
  private write(stores: StoreName[], work: (tx: IDBTransaction) => void | Promise<void>): Promise<void> {
    return new Promise((ok, err) => {
      // strict: erst fertig, wenn es auf der Platte liegt. Danach darf das Armband löschen.
      const tx = this.idb.transaction(stores, 'readwrite', { durability: 'strict' })
      tx.oncomplete = () => ok()
      tx.onerror = tx.onabort = () => err(tx.error ?? new Error('Speichern abgebrochen'))
      Promise.resolve(work(tx)).catch((e) => { err(e); try { tx.abort() } catch { /* schon beendet */ } })
    })
  }

  private all<T>(store: StoreName, range?: IDBKeyRange): Promise<T[]> {
    return promise(this.idb.transaction(store).objectStore(store).getAll(range))
  }

  addSamples(samples: Sample[], raw: Uint8Array[] = []): Promise<void> {
    const groups = new Map<number, Sample[]>()
    for (const s of samples) {
      const t = Math.floor(s.t / BLOCK) * BLOCK
      const g = groups.get(t)
      if (g) g.push(s)
      else groups.set(t, [s])
    }
    return this.write(['blocks', 'raw'], async (tx) => {
      const store = tx.objectStore('blocks')
      for (const f of raw) tx.objectStore('raw').add(f)
      for (const [t, added] of groups) {
        const old = (await promise(store.get(t))) as Block | undefined
        store.put(pack(t, mergeSamples(old ? unpack(old) : [], added)))
      }
    })
  }

  async samples(from: number, to: number): Promise<Sample[]> {
    const blocks = await this.all<Block>('blocks', IDBKeyRange.bound(Math.floor(from / BLOCK) * BLOCK, to, false, true))
    return blocks.flatMap(unpack).filter((s) => s.t >= from && s.t < to)
  }

  blockTimes(): Promise<number[]> {
    return promise(this.idb.transaction('blocks').objectStore('blocks').getAllKeys()) as Promise<number[]>
  }

  days = () => this.all<Day>('days')
  workouts = () => this.all<Workout>('workouts')
  journal = () => this.all<JournalEntry>('journal')
  putDays = (d: Day[]) => this.put('days', d)
  putWorkouts = (w: Workout[]) => this.put('workouts', w)
  putJournal = (j: JournalEntry[]) => this.put('journal', j)
  deleteWorkout = (id: string) => this.write(['workouts'], (tx) => { tx.objectStore('workouts').delete(id) })

  private put(store: StoreName, items: unknown[]): Promise<void> {
    return this.write([store], (tx) => { for (const x of items) tx.objectStore(store).put(x) })
  }

  /** Ersetzt die erkannten Trainings eines Zeitraums, von Hand erfasste bleiben. */
  replaceDetected(from: number, to: number, found: Workout[]): Promise<void> {
    return this.write(['workouts'], async (tx) => {
      const store = tx.objectStore('workouts')
      const all = (await promise(store.getAll())) as Workout[]
      const kept = all.filter((w) => w.origin !== 'erkannt' && w.end > from && w.start < to)
      for (const w of all) if (w.origin === 'erkannt' && w.start >= from && w.start < to) store.delete(w.id)
      for (const w of found) if (!kept.some((k) => k.start < w.end && k.end > w.start)) store.put(w)
    })
  }

  async get<T>(key: string, fallback: T): Promise<T> {
    const r = (await promise(this.idb.transaction('kv').objectStore('kv').get(key))) as { value: T } | undefined
    return r ? r.value : fallback
  }
  set = (key: string, value: unknown) => this.put('kv', [{ key, value }])

  /** Tageswerte bleiben für immer, Sekundendaten nur so lange. */
  prune(before: number): Promise<void> {
    return this.write(['blocks'], (tx) => { tx.objectStore('blocks').delete(IDBKeyRange.upperBound(before, true)) })
  }

  /** Alle Ergebnisse, ohne Sekundendaten. Der API-Schlüssel des Coachs ist absichtlich nicht dabei. */
  async backup(): Promise<Backup> {
    return {
      format: 'eigenpuls', version: 1, days: await this.days(), workouts: await this.workouts(),
      journal: await this.journal(), profile: await this.get('profile', null),
    }
  }

  async restore(b: Backup): Promise<void> {
    if (b?.format !== 'eigenpuls' || b.version !== 1) throw new Error('Das ist keine Eigenpuls-Sicherung')
    await this.putDays(b.days)
    await this.putWorkouts(b.workouts)
    await this.putJournal(b.journal)
    if (b.profile) await this.set('profile', b.profile)
  }

  clear(): Promise<void> {
    const names = Object.keys(STORES) as StoreName[]
    return this.write(names, (tx) => { for (const s of names) tx.objectStore(s).clear() })
  }

  close() { this.idb.close() }
}

/** Pro Minute gilt nur eine Quelle, sonst würden Herzschläge doppelt zählen. Der Armbandspeicher gewinnt. */
export function mergeSamples(a: Sample[], b: Sample[]): Sample[] {
  const bySecond = new Map<number, Sample>()
  const all = [...a, ...b]
  const bandMinutes = new Set(all.filter((s) => s.src === 'band').map((s) => Math.floor(s.t / 60)))
  for (const s of all) {
    if (s.src === 'live' && bandMinutes.has(Math.floor(s.t / 60))) continue
    const old = bySecond.get(s.t)
    // Zwei Live-Meldungen in derselben Sekunde gehören zusammen, ausser sie sind identisch.
    if (old && s.src === 'live' && JSON.stringify(old.rr) !== JSON.stringify(s.rr)) {
      bySecond.set(s.t, { ...s, rr: [...old.rr, ...s.rr] })
    } else bySecond.set(s.t, s)
  }
  return [...bySecond.values()].sort((x, y) => x.t - y.t)
}
