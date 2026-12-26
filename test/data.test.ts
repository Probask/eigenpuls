import 'fake-indexeddb/auto'
import { strToU8, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { buildRequest, coachContext, askCoach, DEFAULT_COACH, readReply } from '../src/data/coach'
import { daysToCsv, journalEffects, mergeDays, recompute } from '../src/data/compute'
import { Db, mergeSamples, pack, unpack } from '../src/data/db'
import { demoDays, demoJournal } from '../src/data/demo'
import { importWhoopFiles, parseCsv, whoopTime } from '../src/data/whoop'
import { DEFAULT_PROFILE, emptyDay, type Sample } from '../src/types'

const live = (t: number, rr = [1000]): Sample => ({ t, hr: 60, rr, src: 'live' })
const band = (t: number): Sample => ({ t, hr: 61, rr: [990], src: 'band' })

const CYCLES = `\uFEFFCycle start time,Cycle end time,Cycle timezone,Recovery score %,Resting heart rate (bpm),Heart rate variability (ms),Skin temp (celsius),Blood oxygen %,Day Strain,Energy burned (cal),Max HR (bpm),Average HR (bpm),Sleep onset,Wake onset,Sleep performance %,Respiratory rate (rpm),Asleep duration (min),In bed duration (min),Light sleep duration (min),Deep (SWS) duration (min),REM duration (min),Awake duration (min),Sleep efficiency %
2026-01-01 23:15:00,2026-01-02 23:10:00,UTC+01:00,72,52,68.4,33.1,96.0,12.5,2450,165,68,2026-01-01 23:15:00,2026-01-02 06:30:00,85,14.2,420,455,210,95,115,35,92.3
2026-01-02 23:10:00,,UTC+01:00,,,,,,3.1,,,,,,,,,,,,,,`
const JOURNAL = `Cycle start time,Cycle timezone,Question text,Answered yes/no,Notes
2026-01-01 23:15:00,UTC+01:00,"Alkohol, auch wenig?",true,"ein ""Glas"""`
const WORKOUTS = `Cycle start time,Workout start time,Workout end time,Cycle timezone,Activity name,Activity Strain,Energy burned (cal),Max HR (bpm),Average HR (bpm)
2026-01-01 23:15:00,2026-01-02 17:00:00,2026-01-02 17:45:00,UTC+01:00,Running,11.2,540,182,158`

describe('Whoop-Export', () => {
  it('liest eine ZIP-Datei mit deutschen Dateinamen', () => {
    const zip = zipSync({
      'logbuch_eintraege.csv': strToU8(JOURNAL), 'physiologische_zyklen.csv': strToU8(CYCLES),
      'Trainings.csv': strToU8(WORKOUTS), 'liesmich.txt': strToU8('x'),
    })
    const r = importWhoopFiles([{ name: 'export.zip', data: zip }])
    expect(r.days).toHaveLength(2)
    expect(r.days[0]).toMatchObject({ date: '2026-01-02', recovery: 72, hrv: 68.4, spo2: 96, origin: 'whoop' })
    expect(r.days[0].sleep).toMatchObject({ asleepMin: 420, deepMin: 95 })
    expect(r.days[0].sleep!.start).toBe(Date.UTC(2026, 0, 1, 22, 15) / 1000)
    expect(r.workouts[0]).toMatchObject({ name: 'Running', strain: 11.2 })
    expect(r.journal[0]).toMatchObject({ date: '2026-01-02', question: 'Alkohol, auch wenig?', yes: true, note: 'ein "Glas"' })
  })
  it('liest deutsche Spaltennamen, Tage ohne Schlaf und zwei Zyklen am selben Tag', () => {
    const zyklen = `Startzeit des Zyklus,Endzeit des Zyklus,Zeitzone des Zyklus,Erholungswert %,Ruheherzfrequenz (Schläge pro Minute),Herzfrequenzvariabilität (ms),Hauttemperatur (Celsius),Blutsauerstoff %,Tagesbelastung,Beginn des Schlafs,Beginn des Aufwachens,Atemfrequenz (Atemzüge/Min.),Schlafdauer (Min.),Dauer des Tiefschlafs (Min.)
2026-03-04 20:50:00,2026-03-05 23:00:00,UTC+02:00,6,60,30,33.5,95,14.8,2026-03-04 20:50:00,2026-03-04 22:24:42,15,80,10
2026-03-03 21:48:03,2026-03-04 20:50:00,UTC+02:00,32,58,40,33.6,96,15.7,2026-03-03 21:48:03,2026-03-04 05:43:55,15.1,436,90
2026-03-02 00:00:00,2026-03-03 00:00:00,UTCZ,,,,,,4.4,,,,,
2026-03-01 00:00:00,2026-03-02 00:00:00,UTCZ,,,,,,,,,,,`
    const schlaf = `Startzeit des Zyklus,Zeitzone des Zyklus,Beginn des Schlafs,Beginn des Aufwachens,Schlafdauer (Min.),Nickerchen
2026-03-03 21:48:03,UTC+02:00,2026-03-04 13:00:00,2026-03-04 13:40:00,30,true`
    const training = `Startzeit des Zyklus,Zeitzone des Zyklus,Startzeit des Trainings,Endzeit des Trainings,Name der Aktivität,Aktivitätsbelastung,Max HF (Schläge pro Minute)
2026-03-03 21:48:03,UTC+02:00,2026-03-04 17:00:00,2026-03-04 17:45:00,Laufen,11.2,180`
    const logbuch = `Startzeit des Zyklus,Zeitzone des Zyklus,Fragetext,Beantwortet mit Ja,Anmerkungen
2026-03-03 21:48:03,UTC+02:00,Koffein konsumiert?,true,`
    const r = importWhoopFiles([logbuch, zyklen, schlaf, training].map((x, i) => ({ name: `${i}.csv`, data: strToU8(x) })))
    expect(r.days.map((d) => d.date).sort()).toEqual(['2026-03-02', '2026-03-04'])
    expect(r.days.find((d) => d.date === '2026-03-04')).toMatchObject({ recovery: 32, rhr: 58, hrv: 40, temp: 33.6, spo2: 96, strain: 15.7, resp: 15.1, sleep: { asleepMin: 436, deepMin: 90 }, naps: [{ asleepMin: 80 }, { asleepMin: 30 }] })
    expect(r.workouts[0]).toMatchObject({ name: 'Laufen', strain: 11.2, maxHr: 180 })
    expect(r.journal[0]).toMatchObject({ date: '2026-03-04', question: 'Koffein konsumiert?', yes: true })
  })
  it('sagt klar, wenn es kein Export ist', () => {
    expect(() => importWhoopFiles([{ name: 'a.csv', data: strToU8('a,b\n1,2') }])).toThrow('keine Whoop-Daten')
  })
  it('versteht Zeitzonen und leere Felder', () => {
    expect(whoopTime('2026-01-01 00:00:00', 'UTC-05:00')).toBe(Date.UTC(2026, 0, 1, 5) / 1000)
    expect(whoopTime('2026-01-01 00:00:00', 'UTCZ')).toBe(Date.UTC(2026, 0, 1) / 1000)
    expect(whoopTime('', 'UTCZ')).toBeNull()
    expect(parseCsv('A,B\r\n"x\ny",2\r\n')).toEqual([{ a: 'x\ny', b: '2' }])
  })
})

describe('Speicher', () => {
  it('lässt pro Minute nur eine Quelle gelten', () => {
    expect(mergeSamples([live(60), live(61), live(120)], [band(65)])).toEqual([band(65), live(120)])
    expect(mergeSamples([band(65)], [live(66)])).toEqual([band(65)])
    expect(mergeSamples([band(65)], [band(65)])).toHaveLength(1)
    expect(mergeSamples([live(60, [900])], [live(60, [950])])[0].rr).toEqual([900, 950])
  })

  it('packt verlustfrei und löscht nur alte Sekundendaten', async () => {
    const s: Sample[] = [{ ...band(600), motion: 0.5, temp: 34.25, steps: 65535, state: 2, activity: 1 }, live(605, []), live(606, [900, 950])]
    expect(unpack(pack(600, s))).toEqual(s)
    const db = await Db.open('c')
    await db.addSamples([live(60), live(1300)])
    await db.prune(1200)
    expect(await db.samples(0, 9999)).toEqual([live(1300)])
  })

  it('wertet Demodaten aus, sichert und stellt wieder her, ohne den Schlüssel mitzunehmen', async () => {
    const now = new Date(2026, 11, 20, 20).getTime() / 1000
    const db = await Db.open('a')
    for (const s of demoDays(8, now)) await db.addSamples(s)
    await db.set('coach', { key: 'geheim' })
    await recompute(db, DEFAULT_PROFILE, 0)
    const days = mergeDays(await db.days())
    expect(days).toHaveLength(8 + 1)
    const nights = days.filter((d) => d.sleep)
    expect(nights).toHaveLength(8)
    expect(nights.slice(0, 4).every((d) => d.recovery === null)).toBe(true)
    expect(nights.slice(4).every((d) => d.recovery !== null)).toBe(true)
    // Die schlechte Nacht (zu spät, hoher Puls, tiefe HRV) muss am tiefsten liegen.
    const rec = nights.slice(4).map((d) => d.recovery!)
    expect(Math.min(...rec)).toBe(nights.at(-3)!.recovery)

    const count = (await db.workouts()).length
    expect(count).toBe(4)
    await recompute(db, DEFAULT_PROFILE, 0)
    expect((await db.workouts()).length).toBe(count)

    const copy = JSON.parse(JSON.stringify(await db.backup()))
    expect(JSON.stringify(copy)).not.toContain('geheim')
    const other = await Db.open('b')
    await other.restore(copy)
    expect(await other.days()).toEqual(await db.days())
    await expect(other.restore({} as never)).rejects.toThrow('keine Eigenpuls-Sicherung')
    expect(daysToCsv(days).split('\r\n')).toHaveLength(days.length + 1)
  }, 60_000)

  it('zieht die eigene Nacht vor, sonst Whoop', () => {
    const sleep = { start: 0, end: 1, asleepMin: 1, lightMin: 0, deepMin: 0, remMin: 0, awakeMin: 0, efficiency: 1 }
    const w = { ...emptyDay('2026-01-01', 'whoop'), sleep }
    const e = emptyDay('2026-01-01', 'eigen')
    expect(mergeDays([w, e])[0].origin).toBe('whoop')
    expect(mergeDays([{ ...e, sleep }, w])[0].origin).toBe('eigen')
  })

  it('zeigt Tagebuch-Effekte erst mit genug Tagen', () => {
    const now = new Date(2026, 11, 20, 20).getTime() / 1000
    const j = demoJournal(30, now)
    const days = j.filter((x) => x.question.startsWith('Alk')).map((x) => ({ ...emptyDay(x.date, 'eigen'), recovery: x.yes ? 30 : 70 }))
    expect(journalEffects(j, days)[0]).toEqual({ question: 'Alkohol getrunken', diff: -40, yes: 5, no: 25 })
    expect(journalEffects(j.slice(0, 8), days)).toEqual([])
  })
})

describe('Coach', () => {
  it('baut Anfragen für beide Anbieter, der Schlüssel steht nie in der Adresse', () => {
    for (const provider of ['gemini', 'claude'] as const) {
      const r = buildRequest({ ...DEFAULT_COACH, provider, key: 'geheim' }, 'x', [{ role: 'user', text: 'Hallo' }])
      expect(r.url).not.toContain('geheim')
      expect(Object.values(r.init.headers as object)).toContain('geheim')
    }
  })
  it('sendet ohne Zustimmung nichts', async () => {
    await expect(askCoach({ ...DEFAULT_COACH, key: 'x' }, '', [])).rejects.toThrow('zustimmen')
  })
  it('liest Antworten beider Anbieter', () => {
    expect(readReply('gemini', { candidates: [{ content: { parts: [{ text: 'denk', thought: true }, { text: 'Hoi' }] } }] })).toBe('Hoi')
    expect(readReply('claude', { content: [{ type: 'text', text: 'Hoi' }] })).toBe('Hoi')
    expect(() => readReply('claude', {})).toThrow()
  })
  it('gibt nur Tageswerte weiter, keine Tagebuchnotizen', () => {
    const text = coachContext([{ ...emptyDay('2026-01-01', 'eigen'), hrv: 55.123 }], [], [])
    expect(text).toContain('2026-01-01 | - | 55 |')
  })
})
