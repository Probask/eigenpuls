/** Verbindungsablauf über Web Bluetooth oder, in der Android-App, über deren gleich aufgebaute Brücke. */
import { bluetooth, native } from '../native'
import type { Sample } from '../types'
import { UUID, parseHeartRate } from './protocol'
import { StrapSession, type SyncResult } from './session'

export type LinkStatus = 'getrennt' | 'verbinde' | 'live' | 'gekoppelt'

export interface StrapEvents {
  status(s: LinkStatus, name: string | null): void
  sample(s: Sample): void
  battery(percent: number): void
  save(samples: Sample[], raw: Uint8Array[]): Promise<void>
  progress(samples: number, newest: number | null): void
  log(line: string): void
}

export const bluetoothAvailable = () => !!bluetooth

const bytes = (v: DataView) => new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength))
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
const MAX_REFUSED = 3
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

export class WebStrap {
  // Web Bluetooth hat keine Typen in der TypeScript-Standardbibliothek.
  private device: any = null
  private session: StrapSession | null = null
  private wanted = false
  private pulse: any = null
  private pulseOn = true
  /** Hintereinander abgelehnte Kopplungen. Danach nicht weiter bedrängen, bis die Person neu verbindet. */
  private refused = 0
  status: LinkStatus = 'getrennt'

  constructor(private on: StrapEvents) {}

  /** Muss direkt aus einem Klick kommen, sonst verweigert der Browser die Geräteauswahl. */
  async connect(): Promise<void> {
    const device = await bluetooth.requestDevice({
      filters: [{ services: [UUID.heartRateService] }, { services: [UUID.whoopService] }, { namePrefix: 'WHOOP' }],
      optionalServices: [UUID.heartRateService, UUID.batteryService, UUID.whoopService],
    })
    this.use(device)
    try {
      await this.link()
    } catch (e) {
      this.disconnect()
      throw e
    }
  }

  /** Verbindet ein früher erlaubtes Armband ohne Rückfrage. Nicht jeder Browser merkt sich Geräte. */
  async resume(): Promise<void> {
    const known: any[] = (await bluetooth?.getDevices?.().catch(() => [])) ?? []
    if (!known.length || this.wanted) return
    this.use(known[0])
    await this.link().catch(() => this.lost())
  }

  private use(device: any) {
    this.disconnect()
    this.device = device
    this.wanted = true
    this.refused = 0
    device.addEventListener('gattserverdisconnected', this.lost)
  }

  disconnect(): void {
    this.wanted = false
    this.device?.removeEventListener('gattserverdisconnected', this.lost)
    this.session?.close()
    this.session = null
    this.device?.gatt?.disconnect()
    this.set('getrennt')
  }

  get canSync() { return this.status === 'gekoppelt' }
  get clockOk() { return this.session?.clockOk ?? null }

  sync(): Promise<SyncResult> {
    if (!this.session) throw new Error('Das Armband ist nicht gekoppelt')
    void native?.call('fast', { on: true })
    return this.session.syncHistory().finally(() => { void native?.call('fast', { on: false }) })
  }

  buzz(pulses: number): Promise<void> {
    if (!this.session) throw new Error('Das Armband ist nicht gekoppelt')
    return this.session.buzz(pulses)
  }

  /** Im Hintergrund spart die App den Live-Puls, solange das Armband selbst aufzeichnet. */
  async setPulse(on: boolean): Promise<void> {
    if (!this.pulse || on === this.pulseOn) return
    this.pulseOn = on
    await (on ? this.pulse.startNotifications() : this.pulse.stopNotifications())
  }

  private set(s: LinkStatus) {
    this.status = s
    this.on.status(s, this.device?.name ?? null)
  }

  /** Bricht die Verbindung mitten im Aufbau wieder ab, darf keine zweite Schleife anlaufen. */
  private relinking = false
  private drops = 0

  private lost = async () => {
    this.drops++
    if (this.relinking) return
    this.relinking = true
    try { await this.relink() } finally { this.relinking = false }
  }

  private async relink() {
    this.session?.close()
    this.session = null
    this.on.log('Keine Verbindung')
    this.set('verbinde')
    for (let delay = 2_000; this.wanted; delay = Math.min(delay * 2, 60_000)) {
      await wait(delay)
      if (!this.wanted) return
      try {
        const before = this.drops
        await this.link()
        if (this.drops === before) return
        this.set('verbinde')
      } catch (e) {
        this.on.log(`Neuer Versuch gescheitert: ${message(e)}`)
        if (this.wanted) this.set('verbinde')
      }
    }
  }

  private async link(): Promise<void> {
    this.set('verbinde')
    const gatt = await this.device.gatt.connect()

    const hrService = await gatt.getPrimaryService(UUID.heartRateService)
    const hr = await hrService.getCharacteristic(UUID.heartRate)
    hr.oncharacteristicvaluechanged = (e: any) => {
      const m = parseHeartRate(bytes(e.target.value))
      if (m && m.hr > 0) this.on.sample({ t: Math.floor(Date.now() / 1000), hr: m.hr, rr: m.rr, src: 'live' })
    }
    await hr.startNotifications()
    this.pulse = hr
    this.pulseOn = true
    this.set('live')
    this.on.log('Live-Puls läuft')

    try {
      const battery = await (await gatt.getPrimaryService(UUID.batteryService)).getCharacteristic(UUID.battery)
      this.on.battery((await battery.readValue()).getUint8(0))
    } catch (e) {
      this.on.log(`Akkustand nicht lesbar: ${message(e)}`)
    }

    let service: any
    try {
      service = await gatt.getPrimaryService(UUID.whoopService)
    } catch {
      this.on.log('Kein Whoop-5-Dienst gefunden, es bleibt beim Live-Puls')
      return
    }
    if (this.refused >= MAX_REFUSED) {
      this.on.log('Kopplung mehrmals abgelehnt, es bleibt beim Live-Puls bis zum nächsten Verbinden von Hand')
      return
    }
    const session = new StrapSession(
      {
        write: async (d) => (await service.getCharacteristic(UUID.whoopCommand)).writeValueWithResponse(d),
        subscribe: async (onData) => {
          for (const uuid of UUID.whoopNotify) {
            const c = await service.getCharacteristic(uuid)
            c.oncharacteristicvaluechanged = (e: any) => onData(uuid, bytes(e.target.value))
            await c.startNotifications()
          }
        },
      },
      { save: this.on.save, log: this.on.log, progress: this.on.progress },
    )
    try {
      await session.open()
      this.session = session
      this.refused = 0
      this.set('gekoppelt')
    } catch (e) {
      session.close()
      this.refused++
      this.on.log(`Kopplung abgelehnt: ${message(e)}`)
    }
  }
}
