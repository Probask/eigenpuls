/**
 * Ablauf nach dem Verbinden: begrüssen (koppelt), Uhr stellen, gespeicherte Nächte holen.
 * Kennt kein Web Bluetooth, damit er sich mit einem nachgebauten Armband testen lässt.
 */
import type { Sample } from '../types'
import {
  CLIENT_HELLO, CMD, META, PACKET, Reassembler, buildCommand, clockBodies, clockFromResponse, decodeHistory,
  hapticBody, parseMeta, parseResponse, type Command, type Response,
} from './protocol'

export interface Link {
  write(data: Uint8Array<ArrayBuffer>): Promise<void>
  /** Ruft das Betriebssystem, die Whoop-Kanäle zu abonnieren. Schlägt ohne Kopplung fehl. */
  subscribe(onData: (channel: string, data: Uint8Array) => void): Promise<void>
}

export interface Sink {
  /** Muss erst zurückkehren, wenn die Daten dauerhaft gespeichert sind. */
  save(samples: Sample[], raw: Uint8Array[]): Promise<void>
  log(line: string): void
  progress(samples: number, newest: number | null): void
}

export interface SyncResult { samples: number; unknown: number; complete: boolean }

const RESULT_NAMES = ['abgelehnt', 'ok', 'in Arbeit', 'nicht unterstützt']

export class StrapSession {
  private seq = 0
  private channels = new Map<string, Reassembler>()
  private waiting = new Map<number, (r: Response) => void>()
  private sync: {
    samples: Sample[]; raw: Uint8Array[]; total: number; unknown: number
    finish: (complete: boolean) => void; fail: (e: unknown) => void; touch: () => void
  } | null = null
  private queue: Promise<void> = Promise.resolve()
  /** null = unbekannt */
  clockOk: boolean | null = null

  constructor(private link: Link, private sink: Sink, private idleMs = 20_000, private replyMs = 4_000) {}

  /** Wirft, wenn das Armband die Kopplung ablehnt. Der Live-Puls läuft davon unabhängig weiter. */
  async open(): Promise<void> {
    await this.link.write(CLIENT_HELLO)
    await this.link.subscribe((channel, data) => this.receive(channel, data))
    this.sink.log('Gekoppelt, Datenkanäle offen')
    await this.setClock()
  }

  private async setClock(): Promise<void> {
    // Ohne gültige Uhr speichert die Whoop 5 keine Sensordaten. Je nach Firmware gilt der alte
    // oder der neue Befehl, der jeweils andere wird vom Armband als nicht unterstützt beantwortet.
    const { old, current } = clockBodies(Date.now())
    await this.ask(CMD.setClockOld, old)
    await this.ask(CMD.setClock, current)
    const reply = await this.ask(CMD.getClock, [1])
    const t = reply ? clockFromResponse(reply) : null
    this.clockOk = t === null ? (reply?.result === 1 ? false : null) : Math.abs(t - Date.now() / 1000) < 120
    this.sink.log(
      this.clockOk ? 'Uhr im Armband stimmt'
        : this.clockOk === false ? 'Uhr im Armband ist falsch, es speichert so keine Nächte'
          : 'Uhr gestellt, Armband bestätigt sie aber nicht',
    )
  }

  async buzz(pulses: number): Promise<void> {
    await this.send(CMD.haptic, hapticBody(pulses))
  }

  /**
   * Holt den Speicher des Armbands. Jeder Block wird erst quittiert, wenn er gespeichert ist,
   * denn nach der Quittung darf das Armband ihn löschen.
   */
  async syncHistory(): Promise<SyncResult> {
    if (this.sync) throw new Error('Synchronisation läuft bereits')
    await this.ask(CMD.dataRange, [0])
    let timer: ReturnType<typeof setTimeout>
    let abort: (e: unknown) => void = () => {}
    const done = new Promise<SyncResult>((resolve, reject) => {
      const settle = () => { clearTimeout(timer); this.sync = null }
      const state = {
        samples: [] as Sample[], raw: [] as Uint8Array[], total: 0, unknown: 0,
        finish: (complete: boolean) => { settle(); resolve({ samples: state.total, unknown: state.unknown, complete }) },
        fail: (e: unknown) => { settle(); reject(e) },
        touch: () => { clearTimeout(timer); timer = setTimeout(() => state.finish(false), this.idleMs) },
      }
      this.sync = state
      abort = state.fail
      state.touch()
    })
    // Verhindert eine unbehandelte Ablehnung, falls schon das Senden scheitert.
    done.catch(() => {})
    try {
      await this.send(CMD.sendHistory, [0])
    } catch (e) {
      abort(e)
    }
    return done
  }

  /** Nach einem Verbindungsabbruch: nicht gespeicherte Blöcke bleiben unquittiert im Armband. */
  close(): void {
    this.sync?.fail(new Error('Verbindung getrennt'))
    this.waiting.clear()
  }

  private async send(cmd: Command, body: ArrayLike<number>): Promise<void> {
    this.seq = (this.seq + 1) & 0xff
    await this.link.write(buildCommand(cmd, this.seq, body))
  }

  /** Sendet und wartet auf die endgültige Antwort. null bei ausbleibender Antwort. */
  private async ask(cmd: Command, body: ArrayLike<number>): Promise<Response | null> {
    const reply = new Promise<Response | null>((resolve) => {
      const timer = setTimeout(() => { this.waiting.delete(cmd); resolve(null) }, this.replyMs)
      this.waiting.set(cmd, (r) => { clearTimeout(timer); this.waiting.delete(cmd); resolve(r) })
    })
    await this.send(cmd, body)
    const r = await reply
    this.sink.log(`Befehl ${cmd}: ${r ? RESULT_NAMES[r.result] ?? `Code ${r.result}` : 'keine Antwort'}`)
    return r
  }

  receive(channel: string, data: Uint8Array): void {
    let re = this.channels.get(channel)
    if (!re) this.channels.set(channel, (re = new Reassembler()))
    // Strikt nacheinander, damit kein Block quittiert wird, bevor der vorige gespeichert ist.
    for (const frame of re.feed(data)) {
      this.queue = this.queue.then(() => this.handle(frame)).catch((e) => {
        this.sink.log(`Fehler: ${e instanceof Error ? e.message : String(e)}`)
        this.sync?.fail(e)
      })
    }
  }

  private async handle(f: Uint8Array): Promise<void> {
    if (f[8] === PACKET.response) {
      const r = parseResponse(f)!
      if (r.result !== 2) this.waiting.get(r.cmd)?.(r)
      return
    }
    const s = this.sync
    if (!s) return
    if (f[8] === PACKET.history) {
      s.touch()
      const sample = decodeHistory(f)
      if (sample) s.samples.push(sample)
      else { s.raw.push(f); s.unknown++ }
      return
    }
    const meta = parseMeta(f)
    if (!meta) return
    s.touch()
    if (meta.kind === META.end) {
      if (!meta.token) return
      const { samples, raw } = s
      s.samples = []
      s.raw = []
      if (samples.length || raw.length) await this.sink.save(samples, raw)
      s.total += samples.length
      this.sink.progress(s.total, samples.at(-1)?.t ?? null)
      await this.send(CMD.ackHistory, [1, ...meta.token])
    } else if (meta.kind === META.complete) {
      s.finish(true)
    }
  }
}
