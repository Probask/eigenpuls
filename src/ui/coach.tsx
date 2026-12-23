import { useState } from 'preact/hooks'
import { askCoach, coachContext, localTips, MODELS, type ChatMessage, type CoachSettings, type Provider } from '../data/coach'
import { useStore } from '../store'
import { Section } from './parts'

const NAMES: Record<Provider, string> = { gemini: 'Gemini von Google', claude: 'Claude von Anthropic' }
const IDEAS = ['Wie soll ich heute trainieren?', 'Warum ist meine Erholung so?', 'Was hat meinen Schlaf diese Woche beeinflusst?']

export function Coach() {
  const s = useStore()
  const [chat, setChat] = useState<ChatMessage[]>([])
  const [waiting, setWaiting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [setup, setSetup] = useState(false)
  const context = coachContext(s.days, s.workouts, s.coach.journal ? s.effects : [])
  const ready = s.coach.key && s.coach.consent

  const ask = async (question: string) => {
    const next: ChatMessage[] = [...chat, { role: 'user', text: question }]
    setChat(next)
    setError(null)
    setWaiting(true)
    try {
      setChat([...next, { role: 'assistant', text: await askCoach(s.coach, context, next) }])
    } catch (e) {
      // Die Frage zurücknehmen, sonst folgen beim nächsten Versuch zwei Fragen aufeinander.
      setChat(chat)
      setError(e instanceof TypeError ? 'Keine Verbindung zum Anbieter' : e instanceof Error ? e.message : String(e))
    } finally {
      setWaiting(false)
    }
  }

  return (
    <>
      <h1>Coach</h1>
      <div class="cols">
        <Section title="Tipps für heute" aside={<span class="hint">ohne Internet</span>}>
          {s.day(s.today) ? <ul class="tips">{localTips(s.day(s.today), s.days, s.profile.sleepNeedMin).map((t) => <li key={t}>{t}</li>)}</ul> : <p>Sobald es Daten von heute gibt, stehen hier Tipps.</p>}
        </Section>
        <Section title="KI-Coach fragen" aside={ready && <button class="plain" onClick={() => setSetup(!setup)}>{setup ? 'Schliessen' : 'Einstellungen'}</button>}>
          {!ready || setup ? <Setup onDone={() => setSetup(false)} /> : (
            <>
              <div class="chat" aria-live="polite">
                {chat.map((m, i) => <p key={i} class={m.role}>{m.text}</p>)}
                {waiting && <p class="assistant">Schreibt...</p>}
                {error && <p class="warn">{error}</p>}
              </div>
              {!chat.length && <div class="row wrap">{IDEAS.map((q) => <button key={q} onClick={() => ask(q)}>{q}</button>)}</div>}
              <form class="row" onSubmit={(e) => { e.preventDefault(); const q = String(new FormData(e.currentTarget).get('q')).trim(); if (q) { ask(q); e.currentTarget.reset() } }}>
                <input name="q" placeholder="Deine Frage" aria-label="Deine Frage" autocomplete="off" /><button class="primary" disabled={waiting}>Fragen</button>
              </form>
              <details><summary>Das wird mit jeder Frage an {NAMES[s.coach.provider]} gesendet</summary><pre>{context}</pre></details>
            </>
          )}
        </Section>
      </div>
    </>
  )
}

function Setup({ onDone }: { onDone: () => void }) {
  const s = useStore()
  const [c, set] = useState<CoachSettings>(s.coach)
  const context = coachContext(s.days, s.workouts, c.journal ? s.effects : [])
  return (
    <form class="form" onSubmit={(e) => { e.preventDefault(); s.saveCoach({ ...c, key: c.key.trim(), model: c.model.trim() || MODELS[c.provider] }); onDone() }}>
      <div class="segments" role="group" aria-label="Anbieter">
        {(['gemini', 'claude'] as const).map((p) => <button type="button" key={p} aria-pressed={c.provider === p} onClick={() => set({ ...c, provider: p, model: MODELS[p], key: '', consent: false })}>{NAMES[p]}</button>)}
      </div>
      <p>{c.provider === 'gemini'
        ? 'Einen kostenlosen Schlüssel gibt es auf aistudio.google.com. Im kostenlosen Tarif darf Google die Eingaben zur Verbesserung seiner Produkte verwenden, auch durch Menschen gelesen.'
        : 'Einen Schlüssel gibt es auf platform.claude.com. Die Nutzung wird dort nach Verbrauch bezahlt, ein Claude-Abo ist darin nicht enthalten.'}</p>
      <label class="field">API-Schlüssel<input type="password" autocomplete="off" value={c.key} onInput={(e) => set({ ...c, key: e.currentTarget.value })} required /></label>
      <label class="field">Modell<input value={c.model} onInput={(e) => set({ ...c, model: e.currentTarget.value })} /></label>
      <label class="check"><input type="checkbox" checked={!!c.journal} onChange={(e) => set({ ...c, journal: e.currentTarget.checked })} />Auch die Auswertung meines Tagebuchs mitsenden</label>
      <details><summary>Genau das wird mit jeder Frage gesendet</summary><pre>{context}</pre></details>
      <label class="check"><input type="checkbox" checked={c.consent} onChange={(e) => set({ ...c, consent: e.currentTarget.checked })} required />Ich bin einverstanden, dass diese Gesundheitswerte und meine Fragen an {NAMES[c.provider]} gehen.</label>
      <div class="row"><button class="primary">Coach einrichten</button>{s.coach.key && <button type="button" onClick={() => { s.saveCoach({ ...s.coach, key: '', consent: false }); set({ ...c, key: '', consent: false }) }}>Schlüssel löschen</button>}</div>
      <p class="hint">Der Schlüssel bleibt in diesem Browser und kommt nicht in die Sicherung.</p>
    </form>
  )
}
