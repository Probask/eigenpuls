/**
 * Paketformat der Whoop 5.0/MG und des Bluetooth-Standards für Pulsgurte.
 *
 * Die Protokollfakten (UUIDs, Offsets, Prüfsummen, Befehlsnummern) stammen aus der öffentlichen
 * Dokumentation der Community, siehe ATTRIBUTION.md. Der Code ist eigenständig geschrieben.
 */
import type { Sample } from '../types'

export const UUID = {
  heartRateService: 0x180d,
  heartRate: 0x2a37,
  batteryService: 0x180f,
  battery: 0x2a19,
  whoopService: 'fd4b0001-cce1-4033-93ce-002d5875f58a',
  whoopCommand: 'fd4b0002-cce1-4033-93ce-002d5875f58a',
  whoopNotify: ['fd4b0003', 'fd4b0004', 'fd4b0005', 'fd4b0007'].map((p) => `${p}-cce1-4033-93ce-002d5875f58a`),
} as const

/**
 * Alle Befehle, die diese App senden kann. Befehle für Firmware, Neustart, Löschen oder Sperren
 * fehlen absichtlich, damit sie auch durch einen Fehler nie gesendet werden.
 */
export const CMD = {
  setClockOld: 10,
  haptic: 19,
  abortHistory: 20,
  sendHistory: 22,
  ackHistory: 23,
  dataRange: 34,
  setClock: 146,
  getClock: 147,
} as const
export type Command = (typeof CMD)[keyof typeof CMD]
const ALLOWED = new Set<number>(Object.values(CMD))

export const PACKET = { response: 36, live: 40, history: 47, event: 48, meta: 49, metaAlt: 56 } as const
export const META = { start: 1, end: 2, complete: 3 } as const

/** Fester Begrüssungsrahmen. Das Schreiben mit Antwort löst die Kopplung im Betriebssystem aus. */
export const CLIENT_HELLO = fromHex('aa0108000001e67123019101363e5c8d')

export function fromHex(hex: string): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return out
}

export function crc16(b: Uint8Array): number {
  let crc = 0xffff
  for (const x of b) {
    crc ^= x
    for (let i = 0; i < 8; i++) crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1
  }
  return crc
}

const CRC32_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let i = 0; i < 8; i++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1
  return c >>> 0
})

export function crc32(b: Uint8Array): number {
  let crc = 0xffffffff
  for (const x of b) crc = CRC32_TABLE[(crc ^ x) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength)

export function buildCommand(cmd: Command, seq: number, body: ArrayLike<number> = []): Uint8Array<ArrayBuffer> {
  if (!ALLOWED.has(cmd)) throw new Error(`Befehl ${cmd} ist nicht erlaubt`)
  const inner = Math.ceil((3 + body.length) / 4) * 4
  const f = new Uint8Array(inner + 12)
  const v = view(f)
  f.set([0xaa, 0x01])
  v.setUint16(2, inner + 4, true)
  f.set([0x00, 0x01], 4)
  v.setUint16(6, crc16(f.subarray(0, 6)), true)
  f.set([35, seq & 0xff, cmd], 8)
  f.set(body, 11)
  v.setUint32(8 + inner, crc32(f.subarray(8, 8 + inner)), true)
  return f
}

/** Setzt Bluetooth-Bruchstücke zu ganzen, geprüften Rahmen zusammen. */
export class Reassembler {
  private buf = new Uint8Array(0)
  /** Rahmen mit falscher Prüfsumme, nur zur Diagnose */
  rejected = 0

  feed(part: Uint8Array): Uint8Array[] {
    const joined = new Uint8Array(this.buf.length + part.length)
    joined.set(this.buf)
    joined.set(part, this.buf.length)
    const out: Uint8Array[] = []
    let p = 0
    while (true) {
      p = joined.indexOf(0xaa, p)
      if (p < 0) { p = joined.length; break }
      if (joined.length - p < 8) break
      const v = view(joined)
      const total = v.getUint16(p + 2, true) + 8
      // Ein 0xAA kann auch mitten in Nutzdaten stehen. Erst die Kopf-Prüfsumme macht es zum Anfang.
      if (total < 16 || total > 8192 || crc16(joined.subarray(p, p + 6)) !== v.getUint16(p + 6, true)) { p++; continue }
      if (joined.length - p < total) break
      const frame = joined.slice(p, p + total)
      if (crc32(frame.subarray(8, total - 4)) === view(frame).getUint32(total - 4, true)) out.push(frame)
      else this.rejected++
      p += total
    }
    this.buf = joined.slice(p)
    return out
  }
}

/** Herzschlag-Abstände kommen in 1/1024 Sekunde. */
const ticksToMs = (ticks: number) => Math.floor((ticks * 1000 + 512) / 1024)

/** Bluetooth-Standard "Heart Rate Measurement" (0x2A37) */
export function parseHeartRate(b: Uint8Array): { hr: number; rr: number[] } | null {
  if (b.length < 2) return null
  const v = view(b)
  const flags = b[0]
  const wide = (flags & 1) !== 0
  if (wide && b.length < 3) return null
  const hr = wide ? v.getUint16(1, true) : b[1]
  let p = wide ? 3 : 2
  if (flags & 0x08) p += 2
  const rr: number[] = []
  if (flags & 0x10) for (; p + 2 <= b.length; p += 2) {
    const ms = ticksToMs(v.getUint16(p, true))
    if (ms > 0) rr.push(ms)
  }
  return { hr, rr }
}

const within = (x: number, lo: number, hi: number) => (Number.isFinite(x) && x >= lo && x <= hi ? x : undefined)

/** Früheste glaubhafte Zeit. Ein Armband ohne gestellte Uhr meldet Daten um 1970. */
const MIN_TIME = 1_600_000_000

/** Gespeicherter Sekunden-Datensatz, Layout 18. Andere Layouts ergeben null und werden roh aufbewahrt. */
export function decodeHistory(f: Uint8Array, now = Date.now() / 1000): Sample | null {
  if (f[8] !== PACKET.history || f[9] !== 18 || f.length < 124) return null
  const v = view(f)
  const t = v.getUint32(15, true)
  if (t < MIN_TIME || t > now + 86400) return null
  const rr: number[] = []
  for (let i = 0; i < Math.min(f[23], 4); i++) {
    const ms = ticksToMs(v.getUint16(24 + i * 2, true))
    if (ms > 0) rr.push(ms)
  }
  return {
    t,
    hr: f[22],
    rr,
    src: 'band',
    motion: within(v.getFloat32(41, true), 0, 8),
    temp: within(v.getUint16(73, true) / 100, 5, 45),
    steps: v.getUint16(57, true),
    state: (f[81] >> 4) & 3,
    // Andere Werte heissen "unbekannt".
    ...(f[63] <= 2 && { activity: f[63] }),
  }
}

export interface Response { cmd: number; result: number; body: Uint8Array }

export function parseResponse(f: Uint8Array): Response | null {
  if (f[8] !== PACKET.response) return null
  return { cmd: f[10], result: f[12], body: f.slice(13, f.length - 4) }
}

/** Unix-Sekunden aus der Antwort auf getClock, null wenn die Uhr nicht glaubhaft gestellt ist. */
export function clockFromResponse(r: Response): number | null {
  if (r.cmd !== CMD.getClock || r.result !== 1 || r.body.length < 7) return null
  const t = view(r.body).getUint32(1, true)
  return t >= MIN_TIME ? t : null
}

export function parseMeta(f: Uint8Array): { kind: number; token: Uint8Array | null } | null {
  if (f[8] !== PACKET.meta && f[8] !== PACKET.metaAlt) return null
  return { kind: f[10], token: f.length >= 33 ? f.slice(21, 29) : null }
}

export function clockBodies(nowMs: number): { old: Uint8Array; current: Uint8Array } {
  const sec = Math.floor(nowMs / 1000)
  const old = new Uint8Array(8)
  view(old).setUint32(0, sec, true)
  const current = new Uint8Array(7)
  current[0] = 1
  view(current).setUint32(1, sec, true)
  view(current).setUint16(5, Math.floor(((nowMs % 1000) / 1000) * 32768), true)
  return { old, current }
}

/** Kurzes Vibrationsmuster, 1 bis 8 Wiederholungen */
export function hapticBody(pulses: number): number[] {
  const n = Math.max(1, Math.min(8, Math.round(pulses)))
  return [1, 47, 152, 0, 0, 0, 0, 0, 0, 0, 0, n - 1]
}
