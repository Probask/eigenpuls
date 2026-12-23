import type { Day, Workout } from '../types'
import { alerts, sleepNeed, strainTarget } from '../analysis/recovery'
import { round } from '../analysis/stats'
import { clock, dateKey, duration, shiftDate } from '../analysis/time'
import type { Effect } from './compute'

export type Provider = 'gemini' | 'claude'
export interface CoachSettings { provider: Provider; key: string; model: string; consent: boolean; journal?: boolean }
export interface ChatMessage { role: 'user' | 'assistant'; text: string }

export const MODELS: Record<Provider, string> = { gemini: 'gemini-flash-latest', claude: 'claude-haiku-5-5' }
export const DEFAULT_COACH: CoachSettings = { provider: 'gemini', key: '', model: MODELS.gemini, consent: false }

const VITAL = { hrv: 'HRV', rhr: 'Ruhepuls', resp: 'Atemfrequenz', temp: 'Hauttemperatur', spo2: 'Sauerstoffsättigung' }

/** Genau dieser Text geht an den KI-Anbieter, und die App zeigt ihn vorher an. Kein Name, keine Rohdaten. */
export function coachContext(days: Day[], workouts: Workout[], effects: Effect[]): string {
  const n = (x: number | null | undefined, d = 0) => (x === null || x === undefined ? '-' : String(round(x, d)))
  const recent = days.slice(-14)
  const lines = recent.map((d) =>
    [d.date, n(d.recovery), n(d.hrv), n(d.rhr), n(d.sleep && d.sleep.asleepMin / 60, 1), n(d.strain, 1), n(d.resp, 1), n(d.temp, 1)].join(' | '))
  const from = recent[0]?.date ?? ''
  const sport = workouts.filter((w) => dateKey(w.start) >= from).slice(-14)
    .map((w) => `${dateKey(w.start)} ${w.name}, ${Math.round((w.end - w.start) / 60)} min, Belastung ${n(w.strain, 1)}`)
  return [
    `Heute ist der ${dateKey(Date.now() / 1000)}.`,
    'Datum | Erholung % | HRV ms | Ruhepuls | Schlaf h | Belastung 0-21 | Atemzüge/min | Hauttemperatur C',
    ...lines,
    ...(sport.length ? ['', 'Trainings:', ...sport] : []),
    ...(effects.length ? ['', 'Tagebuch, Unterschied der Erholung in Punkten:', ...effects.slice(0, 6).map((e) => `${e.question}: ${e.diff} (${e.yes} Tage ja, ${e.no} nein)`)] : []),
  ].join('\n')
}

const SYSTEM = `Du bist ein ruhiger, ehrlicher Coach für Schlaf, Erholung und Training. Antworte auf Deutsch mit Schweizer Rechtschreibung (ss statt Eszett), ohne Gedankenstriche, in höchstens 150 Wörtern.
Stütze dich nur auf die gelieferten Werte und nenne die Zahl, auf die du dich beziehst. Fehlt ein Wert, sag es.
Die Werte sind Schätzungen eines Armbands. Stelle keine Diagnosen. Bei Brustschmerz, Atemnot, Ohnmacht oder anhaltend auffälligen Werten rate zu ärztlicher Hilfe, im Notfall zur Nummer 144.`

export function buildRequest(s: CoachSettings, context: string, chat: ChatMessage[]): { url: string; init: RequestInit } {
  const system = `${SYSTEM}\n\nWerte der letzten Tage:\n${context}`
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (s.provider === 'gemini') {
    headers['x-goog-api-key'] = s.key
    return {
      url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(s.model)}:generateContent`,
      init: {
        method: 'POST', headers,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: chat.map((m) => ({ role: m.role === 'user' ? 'user' : 'model', parts: [{ text: m.text }] })),
        }),
      },
    }
  }
  Object.assign(headers, {
    'x-api-key': s.key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true',
  })
  return {
    url: 'https://api.anthropic.com/v1/messages',
    init: {
      method: 'POST', headers,
      body: JSON.stringify({ model: s.model, max_tokens: 2000, system, messages: chat.map((m) => ({ role: m.role, content: m.text })) }),
    },
  }
}

export function readReply(provider: Provider, json: any): string {
  const parts: any[] = provider === 'gemini' ? json?.candidates?.[0]?.content?.parts : json?.content
  const text = (parts ?? []).filter((p) => typeof p.text === 'string' && !p.thought).map((p) => p.text).join('')
  if (!text) throw new Error('Der Anbieter hat keine Antwort geliefert')
  return text.trim()
}

export async function askCoach(s: CoachSettings, context: string, chat: ChatMessage[]): Promise<string> {
  if (!s.consent) throw new Error('Bitte zuerst der Übermittlung zustimmen')
  const { url, init } = buildRequest(s, context, chat)
  const res = await fetch(url, init)
  const json = await res.json().catch(() => null)
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) throw new Error('Der API-Schlüssel wird nicht akzeptiert')
    if (res.status === 429) throw new Error('Das Kontingent beim Anbieter ist aufgebraucht, bitte später nochmals')
    throw new Error(json?.error?.message ?? `Fehler ${res.status}`)
  }
  return readReply(s.provider, json)
}

/** Tipps nach festen Regeln. Funktionieren ohne Internet und ohne Schlüssel. */
export function localTips(day: Day | undefined, days: Day[], sleepNeedMin: number): string[] {
  if (!day) return []
  const tips: string[] = []
  // Empfehlungen gelten nur für heute, bei früheren Tagen bleiben die Auffälligkeiten.
  const isToday = day.date === dateKey(Date.now() / 1000)
  if (isToday && day.recovery !== null) {
    const [lo, hi] = strainTarget(day.recovery)
    const word = day.recovery >= 67 ? 'gut erholt, heute verträgst du Belastung' : day.recovery >= 34 ? 'mittel erholt, moderat trainieren passt' : 'wenig erholt, heute lieber locker'
    tips.push(`Du bist ${word}. Sinnvoller Belastungsbereich: ${lo} bis ${hi}.`)
  }
  for (const a of alerts(day, days)) {
    const digits = a.vital === 'hrv' || a.vital === 'rhr' ? 0 : 1
    tips.push(`${VITAL[a.vital]} ${round(a.value, digits)} liegt deutlich ${a.z > 0 ? 'über' : 'unter'} deinem üblichen Wert von ${round(a.usual, digits)}. Häufige Gründe sind Infekt, Alkohol, Hitze oder hartes Training.`)
  }
  if (!isToday) return tips
  const { need, debt } = sleepNeed(day.date, days, sleepNeedMin)
  const wake = days.filter((d) => d.sleep && d.date > shiftDate(day.date, -14)).slice(-7).map((d) => (d.sleep!.end - at0(d.sleep!.end)) / 60).sort((a, b) => a - b)
  if (wake.length >= 3) {
    const usual = wake[Math.floor(wake.length / 2)]
    const bed = at0(Date.now() / 1000) + (usual - need / 0.92) * 60
    tips.push(`Für ${duration(need)} Schlaf heute um ${clock(bed)} ins Bett.${debt > 60 ? ` Dir fehlen aus den letzten Nächten ${duration(debt)}.` : ''}`)
  }
  return tips
}

function at0(sec: number): number {
  const d = new Date(sec * 1000)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() / 1000
}
