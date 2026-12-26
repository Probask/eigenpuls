import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** Nachbau der Android-Seite: beantwortet Aufrufe und kann Ereignisse melden. */
class FakeAndroid {
  calls: any[] = []
  answer: (m: any) => any = () => null
  send(json: string) {
    const m = JSON.parse(json)
    this.calls.push(m)
    queueMicrotask(() => {
      try { this.emit({ id: m.id, value: this.answer(m) ?? null }) } catch (e) { this.emit({ id: m.id, error: (e as Error).message }) }
    })
  }
  emit(...batch: any[]) { (globalThis as any).__eigenpuls(batch) }
  count(op: string) { return this.calls.filter((c) => c.op === op).length }
}

let android: FakeAndroid
beforeEach(() => { vi.useFakeTimers(); vi.resetModules(); android = new FakeAndroid(); (globalThis as any).EigenpulsNative = android })
afterEach(() => { vi.useRealTimers(); delete (globalThis as any).EigenpulsNative; delete (globalThis as any).__eigenpuls })

async function strap() {
  const { WebStrap } = await import('../src/ble/web')
  const seen = { status: [] as string[], hr: [] as number[], battery: 0 }
  const s = new WebStrap({ status: (x) => seen.status.push(x), sample: (x) => seen.hr.push(x.hr), battery: (p) => { seen.battery = p }, save: async () => {}, progress: () => {}, log: () => {} })
  return { s, seen }
}
const known = (m: any) => {
  if (m.op === 'known') return { address: 'AA', name: 'WHOOP Test' }
  if (m.op === 'read') return btoa(String.fromCharCode(83))
}

describe('Android-Brücke', () => {
  it('verbindet das gemerkte Armband geduldig und liefert Puls und Akku', async () => {
    android.answer = (m) => { if (m.op === 'write') throw new Error('Kopplung nötig'); return known(m) }
    const { s, seen } = await strap()
    await s.resume()
    expect(android.calls.find((c) => c.op === 'connect')).toMatchObject({ address: 'AA', auto: true })
    expect(android.calls.find((c) => c.op === 'subscribe').c).toBe('00002a37-0000-1000-8000-00805f9b34fb')
    android.emit({ ev: 'data', c: '00002a37-0000-1000-8000-00805f9b34fb', v: btoa(String.fromCharCode(0, 72)) })
    expect(seen).toMatchObject({ hr: [72], battery: 83 })
    expect(s.status).toBe('live')
  })

  it('verbindet nach jedem Abbruch neu, bedrängt das Armband aber nur dreimal mit der Kopplung', async () => {
    // Manche Armbänder trennen, sobald sie die Kopplung ablehnen.
    android.answer = (m) => { if (m.op === 'write') { android.emit({ ev: 'gone' }); throw new Error('Kopplung abgelehnt') } return known(m) }
    const { s } = await strap()
    await s.resume()
    await vi.advanceTimersByTimeAsync(600_000)
    expect(android.count('write')).toBe(3)
    expect(android.count('connect')).toBe(4)
    expect(s.status).toBe('live')
    android.emit({ ev: 'gone' })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(android.count('connect')).toBe(5)
    expect(android.count('write')).toBe(3)
  })

  it('meldet eine abgebrochene Auswahl wie der Browser und vergisst ein unerreichbares Armband', async () => {
    const { s } = await strap()
    await expect(s.connect()).rejects.toMatchObject({ name: 'NotFoundError' })
    android.answer = (m) => { if (m.op === 'connect') throw new Error('antwortet nicht'); return m.op === 'scan' ? { address: 'AA', name: 'W' } : null }
    await expect(s.connect()).rejects.toThrow('antwortet nicht')
    expect(s.status).toBe('getrennt')
    expect(android.calls.at(-1).op).toBe('disconnect')
  })
})
