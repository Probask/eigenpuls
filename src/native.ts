/**
 * Brücke zur Android-App. Im Browser ist `native` null und alles läuft über die Web-Schnittstellen.
 * `bluetooth` sieht für den Rest aus wie Web Bluetooth, damit es nur einen Verbindungsablauf gibt.
 */
interface Port { send(json: string): void }
interface Incoming { id?: number; value?: any; error?: string; ev?: string; c?: string; v?: string }
export interface AppInfo { app: string; apk: string | null }
export type NativeEvent = 'show' | 'hide' | 'pairing' | 'tick' | 'ring' | 'silence'

const toBase64 = (b: Uint8Array) => btoa(String.fromCharCode(...b))
const fromBase64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
const fullUuid = (u: string | number) => (typeof u === 'number' ? `0000${u.toString(16).padStart(4, '0')}-0000-1000-8000-00805f9b34fb` : u)

export class Native {
  private next = 1
  private waiting = new Map<number, { resolve(v: any): void; reject(e: Error): void }>()
  private handlers = new Map<NativeEvent, () => void>()
  private device: NativeDevice | null = null

  constructor(private port: Port) {}

  call<T = void>(op: string, args: object = {}): Promise<T> {
    const id = this.next++
    return new Promise<T>((resolve, reject) => {
      this.waiting.set(id, { resolve, reject })
      this.port.send(JSON.stringify({ id, op, ...args }))
    })
  }
  on(event: NativeEvent, f: () => void) { this.handlers.set(event, f) }

  receive = (batch: Incoming[]) => {
    for (const m of batch) {
      if (m.id) {
        const w = this.waiting.get(m.id)
        this.waiting.delete(m.id)
        if (m.error !== undefined) w?.reject(new Error(m.error))
        else w?.resolve(m.value)
      } else if (m.ev === 'data') this.device?.data(m.c!, fromBase64(m.v!))
      else if (m.ev === 'gone') this.device?.gone()
      else this.handlers.get(m.ev as NativeEvent)?.()
    }
  }

  private use(d: { address: string; name: string }, fresh: boolean) { return (this.device = new NativeDevice(this, d.address, d.name, fresh)) }

  bluetooth = {
    requestDevice: async () => {
      const d = await this.call<{ address: string; name: string } | null>('scan')
      if (!d) throw new DOMException('Keine Auswahl', 'NotFoundError')
      return this.use(d, true)
    },
    getDevices: async () => {
      const d = await this.call<{ address: string; name: string } | null>('known')
      return d ? [this.use(d, false)] : []
    },
  }
}

class NativeDevice extends EventTarget {
  private chars = new Map<string, any>()

  /** @param fresh gerade ausgewählt, also in Reichweite. Sonst wartet Android geduldig auf das Armband. */
  constructor(private native: Native, private address: string, readonly name: string, private fresh: boolean) { super() }

  data(uuid: string, value: Uint8Array) { this.chars.get(uuid)?.oncharacteristicvaluechanged?.({ target: { value: new DataView(value.buffer) } }) }
  gone() { this.dispatchEvent(new Event('gattserverdisconnected')) }

  gatt = {
    connect: async () => {
      this.chars.clear()
      const auto = !this.fresh
      this.fresh = false
      await this.native.call('connect', { address: this.address, name: this.name, auto })
      return this.gatt
    },
    disconnect: () => { void this.native.call('disconnect') },
    getPrimaryService: async (service: string | number) => ({
      getCharacteristic: async (characteristic: string | number) => {
        const s = fullUuid(service), c = fullUuid(characteristic)
        let ch = this.chars.get(c)
        if (!ch) {
          ch = {
            oncharacteristicvaluechanged: null,
            startNotifications: () => this.native.call('subscribe', { s, c }),
            stopNotifications: () => this.native.call('unsubscribe', { s, c }),
            readValue: async () => new DataView(fromBase64(await this.native.call<string>('read', { s, c })).buffer),
            writeValueWithResponse: (d: Uint8Array) => this.native.call('write', { s, c, v: toBase64(d) }),
          }
          this.chars.set(c, ch)
        }
        return ch
      },
    }),
  }
}

const port = (globalThis as any).EigenpulsNative as Port | undefined
export const native = port ? new Native(port) : null
if (native) (globalThis as any).__eigenpuls = native.receive

export const bluetooth: any = native?.bluetooth ?? (typeof navigator === 'undefined' ? undefined : (navigator as any).bluetooth)
