import '@fontsource-variable/schibsted-grotesk/wght.css'
import './ui/style.css'
import { render } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { native } from './native'
import { store, useStore } from './store'
import { Coach } from './ui/coach'
import { History } from './ui/history'
import { More, Ringing } from './ui/more'
import { SleepPage } from './ui/sleep'
import { Today } from './ui/today'

const PAGES = { heute: ['Heute', Today], schlaf: ['Schlaf', SleepPage], verlauf: ['Verlauf', History], coach: ['Coach', Coach], mehr: ['Mehr', More] } as const
type Page = keyof typeof PAGES
const current = () => { const h = location.hash.slice(1); return (h in PAGES ? h : 'heute') as Page }

function App() {
  const s = useStore()
  const [page, setPage] = useState<Page>(current())
  useEffect(() => {
    const f = () => { setPage(current()); scrollTo(0, 0) }
    addEventListener('hashchange', f)
    return () => removeEventListener('hashchange', f)
  }, [])
  if (!s.ready) return null
  const View = PAGES[page][1]
  return (
    <div class="shell">
      <nav class="tabs" aria-label="Bereiche">
        <span class="brand">Eigenpuls</span>
        {(Object.keys(PAGES) as Page[]).map((k) => <a key={k} href={`#${k}`} aria-current={k === page ? 'page' : undefined}>{PAGES[k][0]}</a>)}
      </nav>
      <main>
        {s.demo && <p class="demo"><span>Das sind künstliche Demodaten.</span><button onClick={s.leaveDemo}>Demo beenden</button></p>}
        <View />
      </main>
      {(s.busy || s.notice) && <div class={`notice ${s.notice?.bad && !s.busy ? 'bad' : ''}`} role="status">{s.busy ? `${s.busy}...` : s.notice!.text}</div>}
      <Ringing />
    </div>
  )
}

store.start().then(
  () => render(<App />, document.getElementById('app')!),
  (e) => { document.getElementById('app')!.textContent = `Der Speicher des Browsers lässt sich nicht öffnen: ${e?.message ?? e}. Im privaten Modus geht das nicht immer.` },
)

// Auf einer Webadresse lässt sich die App installieren und startet ohne Internet. Als Datei ist das unnötig.
if (!native && location.protocol === 'https:' && 'serviceWorker' in navigator) {
  const link = Object.assign(document.createElement('link'), { rel: 'manifest', href: './manifest.webmanifest' })
  document.head.append(link)
  navigator.serviceWorker.register('./sw.js').catch(() => {})
}
