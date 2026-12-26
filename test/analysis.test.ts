import { describe, expect, it } from 'vitest'
import { analyzeDay } from '../src/analysis/day'
import { cleanBeats, coherence, nightHrv, respiratoryRate, rmssd } from '../src/analysis/hrv'
import { countSteps, findWorkouts, strain } from '../src/analysis/load'
import { alerts, baseline, recovery, sleepNeed } from '../src/analysis/recovery'
import type { Minute } from '../src/analysis/minutes'
import { at } from '../src/analysis/time'
import { random, simulate, type Night } from '../src/data/demo'
import { DEFAULT_PROFILE, emptyDay, type Day, type Sample } from '../src/types'

const DATE = '2026-12-20'
const night = (o: Partial<Night> = {}): Night => ({
  bed: at(DATE, 23, -1), wake: at(DATE, 7), rest: 52, swing: 40, breaths: 14.4, temp: 34, band: true, ...o,
})
const full = (n: Night, training: [number, number] | null = null) =>
  simulate(at(DATE, 18, -1), at(DATE, 0, 1), n, training, random(1))
const beats = (rr: number[]): Sample[] => rr.map((ms, i) => ({ t: 1000 + i, hr: 60, rr: [ms], src: 'live' }))

describe('HRV', () => {
  it('rechnet RMSSD wie von Hand', () => {
    const rr = Array.from({ length: 100 }, (_, i) => (i % 2 ? 1000 : 1040))
    expect(rmssd(cleanBeats(beats(rr)))).toBeCloseTo(40)
  })
  it('lässt sich von einem Extraschlag nicht täuschen', () => {
    const rr: number[] = Array.from({ length: 200 }, (_, i) => (i % 2 ? 1000 : 1020))
    rr[100] = 500
    rr[101] = 1500
    expect(rmssd(cleanBeats(beats(rr)))).toBeCloseTo(20)
  })
  it('bildet keine Differenz über Lücken', () => {
    const s = [...beats([1000, 1000, 1000]), ...beats([1100, 1100, 1100]).map((x) => ({ ...x, t: x.t + 100 }))]
    expect(rmssd(cleanBeats(s), 1)).toBe(0)
  })
  it('gibt bei zu wenig Daten nichts aus', () => {
    expect(rmssd(cleanBeats(beats([1000, 1000])))).toBeNull()
    expect(nightHrv([])).toBeNull()
  })
  it('erkennt Atmung im Takt', () => {
    const wave = (f: number) => cleanBeats(beats(Array.from({ length: 60 }, (_, i) => Math.round(1000 + 60 * Math.sin((2 * Math.PI * f * i) / 60)))))
    expect(coherence(wave(6), 6)!).toBeGreaterThan(80)
    expect(coherence(wave(15), 6)!).toBeLessThan(20)
  })
})

describe('Tagesauswertung an simulierten Daten mit bekannter Wahrheit', () => {
  for (const band of [true, false]) it(`findet die Nacht ${band ? 'mit Bewegung' : 'allein aus dem Puls'}`, () => {
    const n = night({ band })
    const { day } = analyzeDay(DATE, full(n), DEFAULT_PROFILE, null)!
    // Allein aus dem Puls ist ruhiges Liegen nicht von Schlaf zu trennen, deshalb gröber.
    const tolerance = (band ? 20 : 60) * 60
    expect(Math.abs(day.sleep!.start - n.bed)).toBeLessThan(tolerance)
    expect(Math.abs(day.sleep!.end - n.wake)).toBeLessThan(tolerance)
    expect(day.rhr!).toBeGreaterThan(52)
    expect(day.rhr!).toBeLessThan(59)
    expect(day.temp).toEqual(band ? 34 : null)
    const s = day.sleep!
    expect(s.lightMin! + s.deepMin! + s.remMin!).toBeCloseTo(s.asleepMin)
  })

  it('trifft die Atemfrequenz', () => {
    for (const breaths of [12, 14.4, 17]) {
      const n = night({ breaths })
      const s = full(n).filter((x) => x.t > n.bed && x.t < n.wake)
      expect(Math.abs(respiratoryRate(s)! - breaths)).toBeLessThan(0.6)
    }
  })

  it('misst stärkeres Schwingen als höhere HRV', () => {
    const h = (swing: number) => analyzeDay(DATE, full(night({ swing })), DEFAULT_PROFILE, null)!.day.hrv!
    expect(h(50)).toBeGreaterThan(h(25) * 1.5)
  })

  it('erkennt ein Training genau einmal', () => {
    const t: [number, number] = [at(DATE, 17), at(DATE, 18)]
    const { day, workouts } = analyzeDay(DATE, full(night(), t), DEFAULT_PROFILE, null)!
    expect(workouts).toHaveLength(1)
    // Der simulierte Puls steigt 10 Minuten lang an, erkannt wird ab 40 Prozent der Reserve.
    expect(Math.abs(workouts[0].start - t[0])).toBeLessThan(10 * 60)
    expect(day.strain!).toBeGreaterThan(analyzeDay(DATE, full(night()), DEFAULT_PROFILE, null)!.day.strain! + 4)
  })

  it('erfindet keinen Schlaf an einem wachen Tag', () => {
    const { day } = analyzeDay(DATE, full(night({ bed: 0, wake: 0 })), DEFAULT_PROFILE, null)!
    expect(day.sleep).toBeNull()
    expect(day.hrv).toBeNull()
  })

  it('kommt mit abgelegtem Armband zurecht', () => {
    const s = full(night()).map((x) => ({ ...x, hr: 0, rr: [] }))
    expect(analyzeDay(DATE, s, DEFAULT_PROFILE, null)).toBeNull()
  })
})

describe('Belastung und Schritte', () => {
  const hour = (hr: number, n = 60) => Array.from({ length: n }, (_, i) => ({ t: i * 60, hr, hrMax: hr, hrSpread: 0, motion: null, state: null, walk: 0, run: 0 }))
  it('bleibt zwischen 0 und 21 und wächst mit der Anstrengung', () => {
    expect(strain(hour(60), 55, 190, null)).toBe(0)
    const hard = strain(hour(165), 55, 190, null)
    expect(hard).toBeGreaterThan(12)
    expect(hard).toBeLessThan(18)
    expect(strain(hour(185, 600), 55, 190, null)).toBeLessThanOrEqual(21)
  })
  it('zählt über den Zählerüberlauf und ignoriert einen Neustart', () => {
    const s = (t: number, steps: number): Sample => ({ t, hr: 60, rr: [], src: 'band', steps })
    expect(countSteps([s(0, 65530), s(10, 4), s(20, 14)])).toBe(20)
    expect(countSteps([s(0, 5000), s(10, 3), s(20, 5)])).toBe(2)
    expect(countSteps([{ t: 0, hr: 60, rr: [], src: 'live' }])).toBeNull()
  })
})

describe('Aktivitäten', () => {
  const part = (min: number, hr: number, o: Partial<Minute> = {}) => Array.from({ length: min }, () => ({ hr, hrMax: hr, hrSpread: 2, motion: 0.02, state: 0, walk: 0, run: 0, ...o }))
  const find = (...parts: ReturnType<typeof part>[]) =>
    findWorkouts(parts.flat().map((m, i) => ({ ...m, t: i * 60 })), 60, { ...DEFAULT_PROFILE, maxHr: 190 }).map((w) => [w.name, (w.end - w.start) / 60])
  const walk = { walk: 0.9, motion: 0.3 }, run = { run: 0.9, motion: 0.8 }, busy = { motion: 0.3 }

  it('erkennt einen Spaziergang auch bei tiefem Puls und mit Halt an der Ampel', () => {
    expect(find(part(30, 70), part(12, 85, walk), part(3, 80), part(12, 85, walk), part(30, 70))).toEqual([['Spazieren', 27]])
  })
  it('trennt Weg, Krafttraining und Lauf', () => {
    expect(find(part(15, 95, walk), part(40, 115, busy), part(20, 150, run))).toEqual([['Spazieren', 15], ['Aktivität', 40], ['Laufen', 20]])
  })
  it('meldet weder Haushalt noch Aufregung im Sitzen', () => {
    expect(find(...Array.from({ length: 10 }, () => [...part(2, 85, walk), ...part(6, 75)]), part(30, 108))).toEqual([])
  })
  it('findet Anstrengung auch ohne Bewegungsdaten', () => {
    expect(find(part(20, 70, { motion: null }), part(25, 140, { motion: null }))).toEqual([['Aktivität', 25]])
  })
})

describe('Erholung', () => {
  const day = (i: number, o: Partial<Day> = {}): Day => ({
    ...emptyDay(`2026-12-${String(i).padStart(2, '0')}`, 'eigen'), hrv: 60 + (i % 3), rhr: 54 + (i % 2), resp: 14.5, ...o,
  })
  const past = Array.from({ length: 14 }, (_, i) => day(i + 1))
  it('wartet, bis genug Nächte da sind', () => {
    expect(recovery(day(4), past.slice(0, 3), 480)).toBeNull()
  })
  it('liegt an einem üblichen Tag bei etwa 60 und folgt der HRV', () => {
    const usual = recovery(day(15), past, 480)!
    expect(usual).toBeGreaterThan(45)
    expect(usual).toBeLessThan(75)
    expect(recovery(day(15, { hrv: 80, rhr: 50 }), past, 480)!).toBeGreaterThan(usual + 15)
    expect(recovery(day(15, { hrv: 40, rhr: 62 }), past, 480)!).toBeLessThan(25)
  })
  it('mischt Whoop-Werte nicht in den eigenen Normalbereich, sobald genug eigene da sind', () => {
    const whoop = past.slice(0, 8).map((d) => ({ ...d, origin: 'whoop' as const, hrv: 120 }))
    expect(Math.exp(baseline([...whoop, ...past.slice(8)], '2026-12-15', 'hrv')!.mean)).toBeLessThan(120)
    expect(Math.exp(baseline([...whoop, ...past.slice(8), day(15)], '2026-12-15', 'hrv')!.mean)).toBeLessThan(65)
  })
  it('meldet nur deutliche Abweichungen', () => {
    expect(alerts(day(15), past)).toEqual([])
    expect(alerts(day(15, { rhr: 64 }), past).map((a) => a.vital)).toEqual(['rhr'])
  })
  it('erhöht den Schlafbedarf nach kurzen Nächten', () => {
    const short = past.map((d) => ({ ...d, sleep: { start: 0, end: 1, asleepMin: 420, lightMin: 0, deepMin: 0, remMin: 0, awakeMin: 0, efficiency: 90 } }))
    expect(sleepNeed('2026-12-14', short, 480)).toEqual({ need: 585, debt: 420 })
  })
})
