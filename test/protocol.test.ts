import { describe, expect, it } from 'vitest'
import {
  CLIENT_HELLO, CMD, Reassembler, buildCommand, crc32, clockFromResponse, decodeHistory, fromHex, parseHeartRate, parseMeta,
} from '../src/ble/protocol'

import { OFF_WRIST, WORN } from './frames'

const NOW = 1_800_000_000

describe('Paketformat', () => {
  it('liest einen echten gespeicherten Datensatz', () => {
    const s = decodeHistory(WORN, NOW)!
    expect(s).toMatchObject({ t: 1780916150, hr: 102, rr: [588, 599], steps: 50, state: 0, activity: 0 })
    expect(s.temp).toBeCloseTo(30.57)
    expect(60000 / ((s.rr[0] + s.rr[1]) / 2)).toBeCloseTo(102, -1)
  })

  it('erkennt ein abgelegtes Armband an Puls 0', () => {
    expect(decodeHistory(OFF_WRIST, NOW)!.hr).toBe(0)
  })

  it('verwirft Datensätze ohne gestellte Uhr', () => {
    const f = WORN.slice()
    f.set([0, 0, 0, 0], 15)
    expect(decodeHistory(f, NOW)).toBeNull()
  })

  it('setzt Bruchstücke zusammen, übergeht Müll und verwirft beschädigte Rahmen', () => {
    const broken = WORN.slice()
    broken[22] ^= 1
    const stream = new Uint8Array([1, 0xaa, 3, ...WORN, ...broken, ...OFF_WRIST])
    const r = new Reassembler()
    const out: Uint8Array[] = []
    for (let i = 0; i < stream.length; i += 20) out.push(...r.feed(stream.slice(i, i + 20)))
    expect(out).toEqual([WORN, OFF_WRIST])
    expect(r.rejected).toBe(1)
  })

  it('baut Befehle bytegenau wie echte Mitschnitte', () => {
    expect(buildCommand(CMD.sendHistory, 0x12, [0])).toEqual(fromHex('aa0108000001e67123121600' + tail('23121600')))
    expect(new Reassembler().feed(CLIENT_HELLO)).toHaveLength(1)
  })

  it('weigert sich, gefährliche Befehle zu bauen', () => {
    for (const cmd of [25, 29, 36, 37, 38, 45, 142, 143, 144, 159]) {
      expect(() => buildCommand(cmd as never, 1)).toThrow()
    }
  })

  it('liest den Standard-Puls mit und ohne Zusatzfelder', () => {
    expect(parseHeartRate(new Uint8Array([0x10, 60, 0x00, 0x04]))).toEqual({ hr: 60, rr: [1000] })
    expect(parseHeartRate(new Uint8Array([0x19, 60, 0, 9, 9, 0x00, 0x04, 0x00, 0x02]))).toEqual({ hr: 60, rr: [1000, 500] })
    expect(parseHeartRate(new Uint8Array([0]))).toBeNull()
  })

  it('findet das Quittungs-Token in einem echten Blockende', () => {
    const f = fromHex('aa011c00010023d1316a0284a3266a0a373d00000041b601001000000000000044d21e3d')
    expect(new Reassembler().feed(f)).toHaveLength(1)
    const m = parseMeta(f)!
    expect(m.kind).toBe(2)
    expect([...m.token!]).toEqual([0x41, 0xb6, 1, 0, 0x10, 0, 0, 0])
  })

  it('traut einer Uhr um 1970 nicht', () => {
    const body = new Uint8Array(7)
    expect(clockFromResponse({ cmd: CMD.getClock, result: 1, body })).toBeNull()
  })
})

function tail(innerHex: string) {
  const c = crc32(fromHex(innerHex))
  return [0, 8, 16, 24].map((s) => ((c >>> s) & 0xff).toString(16).padStart(2, '0')).join('')
}
