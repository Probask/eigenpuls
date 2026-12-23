import { describe, expect, it } from 'vitest'
import { CLIENT_HELLO, CMD, crc16, crc32, fromHex } from '../src/ble/protocol'
import { StrapSession, type Sink } from '../src/ble/session'
import type { Sample } from '../src/types'
import { WORN } from './frames'

const END = fromHex('aa011c00010023d1316a0284a3266a0a373d00000041b601001000000000000044d21e3d')

function frame(inner: number[]) {
  while (inner.length % 4) inner.push(0)
  const f = new Uint8Array(inner.length + 12)
  const v = new DataView(f.buffer)
  f.set([0xaa, 1])
  v.setUint16(2, inner.length + 4, true)
  f.set([1, 0], 4)
  v.setUint16(6, crc16(f.subarray(0, 6)), true)
  f.set(inner, 8)
  v.setUint32(8 + inner.length, crc32(f.subarray(8, 8 + inner.length)), true)
  return f
}

/** Nachgebautes Armband: antwortet auf Befehle und liefert einen Block mit zwei Datensätzen. */
function strap(opts: { refuse?: boolean; failSave?: boolean; clock?: number; silent?: boolean } = {}) {
  const events: string[] = []
  const saved: Sample[] = []
  let emit: (c: string, d: Uint8Array) => void = () => {}
  const reply = (cmd: number, seq: number, result: number, body: number[] = []) =>
    emit('a', frame([36, 0, cmd, seq, result, ...body]))
  const sink: Sink = {
    async save(s) {
      await new Promise((r) => setTimeout(r, 5))
      if (opts.failSave) throw new Error('Speicher voll')
      saved.push(...s)
      events.push('gespeichert')
    },
    log() {},
    progress() {},
  }
  const session = new StrapSession(
    {
      async write(d) {
        if (d === CLIENT_HELLO) {
          if (opts.refuse) throw new Error('GATT Server: Not authorized')
          return
        }
        const [seq, cmd] = [d[9], d[10]]
        if (cmd === CMD.getClock) {
          const t = opts.clock ?? Math.floor(Date.now() / 1000)
          reply(cmd, seq, 1, [1, t & 255, (t >> 8) & 255, (t >> 16) & 255, (t >>> 24) & 255, 0, 0])
        } else if (cmd === CMD.dataRange) {
          reply(cmd, seq, 2)
          reply(cmd, seq, 1)
        } else if (cmd === CMD.sendHistory) {
          if (opts.silent) return
          const stream = new Uint8Array([...WORN, ...frame([47, 99, 0, 0, 1, 2, 3, 4]), ...WORN, ...END])
          for (let i = 0; i < stream.length; i += 50) emit('b', stream.slice(i, i + 50))
        } else if (cmd === CMD.ackHistory) {
          events.push('quittiert ' + [...d.slice(11, 20)].join(','))
          emit('b', frame([49, 0, 3]))
        } else reply(cmd, seq, 1)
      },
      async subscribe(cb) { emit = cb },
    },
    sink, 60, 20,
  )
  return { session, events, saved }
}

describe('Ablauf mit dem Armband', () => {
  it('stellt die Uhr, speichert zuerst und quittiert danach mit unverändertem Token', async () => {
    const s = strap()
    await s.session.open()
    expect(s.session.clockOk).toBe(true)
    expect(await s.session.syncHistory()).toEqual({ samples: 2, unknown: 1, complete: true })
    expect(s.saved).toHaveLength(2)
    expect(s.events).toEqual(['gespeichert', 'quittiert 1,65,182,1,0,16,0,0,0'])
  })

  it('quittiert nichts, wenn das Speichern scheitert', async () => {
    const s = strap({ failSave: true })
    await s.session.open()
    await expect(s.session.syncHistory()).rejects.toThrow('Speicher voll')
    expect(s.events).toEqual([])
  })

  it('meldet eine abgelehnte Kopplung', async () => {
    await expect(strap({ refuse: true }).session.open()).rejects.toThrow('Not authorized')
  })

  it('erkennt eine nicht gestellte Uhr', async () => {
    const s = strap({ clock: 1000 })
    await s.session.open()
    expect(s.session.clockOk).toBe(false)
  })

  it('bricht bei Verbindungsverlust ab', async () => {
    const s = strap({ silent: true })
    await s.session.open()
    setTimeout(() => s.session.close(), 10)
    await expect(s.session.syncHistory()).rejects.toThrow('Verbindung getrennt')
  })

  it('hört auf zu warten, wenn das Armband schweigt', async () => {
    const s = strap({ silent: true })
    await s.session.open()
    expect(await s.session.syncHistory()).toEqual({ samples: 0, unknown: 0, complete: false })
  })
})
