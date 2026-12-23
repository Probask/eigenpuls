import type { ComponentChildren } from 'preact'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { Sleep, Stage, Workout } from '../types'
import type { Minute } from '../analysis/minutes'
import { clock } from '../analysis/time'

/** Breite des Rahmens, damit Schrift in den Diagrammen nie mitskaliert. */
function useWidth() {
  const ref = useRef<HTMLDivElement>(null)
  const [w, setW] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current!
    const o = new ResizeObserver(() => setW(el.clientWidth))
    o.observe(el)
    setW(el.clientWidth)
    return () => o.disconnect()
  }, [])
  return [ref, w] as const
}

function path(points: ([number, number] | null)[]): string {
  let d = '', pen = false
  for (const p of points) {
    if (!p) { pen = false; continue }
    d += `${pen ? 'L' : 'M'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`
    pen = true
  }
  return d
}

function ticks(lo: number, hi: number, n = 4): number[] {
  const raw = (hi - lo) / n
  const mag = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 2.5, 5, 10].map((x) => x * mag).find((x) => x >= raw)!
  const out: number[] = []
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(Math.round(v * 1000) / 1000)
  return out
}

/** Zeigt Werte unter dem Finger, der Maus oder per Pfeiltasten. */
function Frame(p: {
  width: number; height: number; label: string; count: number
  at: (x: number) => number; x: (i: number) => number; tip: (i: number) => string | null; children: ComponentChildren
}) {
  const [i, setI] = useState<number | null>(null)
  const tip = i === null ? null : p.tip(i)
  const x = i === null ? 0 : p.x(i)
  const move = (e: PointerEvent) => {
    const box = (e.currentTarget as Element).getBoundingClientRect()
    setI(Math.max(0, Math.min(p.count - 1, p.at(e.clientX - box.left))))
  }
  const key = (e: KeyboardEvent) => {
    const d = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0
    if (!d) return
    e.preventDefault()
    setI((v) => Math.max(0, Math.min(p.count - 1, (v ?? p.count - 1) + d)))
  }
  return (
    <div class="plot" onPointerMove={move} onPointerDown={move} onPointerLeave={() => setI(null)}>
      <svg width={p.width} height={p.height} role="img" aria-label={p.label} tabIndex={0} onKeyDown={key} onBlur={() => setI(null)}>
        {p.children}
        {tip && <line x1={x} x2={x} y1={0} y2={p.height - 18} class="cross" />}
      </svg>
      {tip && <div class="tip" role="status" style={{ left: Math.max(64, Math.min(p.width - 64, x)) }}>{tip}</div>}
    </div>
  )
}

export interface Point { label: string; value: number | null }

export function Trend(p: {
  points: Point[]; label: string; format: (v: number) => string; bars?: boolean; zero?: boolean; max?: number
  band?: [number, number]; color?: string; height?: number
}) {
  const [ref, w] = useWidth()
  const h = p.height ?? 150
  const vals = p.points.flatMap((x) => (x.value === null ? [] : [x.value]))
  const has = vals.length > 0
  const all = [...vals, ...(p.band ?? [])]
  let lo = p.bars || p.zero ? 0 : Math.min(...all)
  let hi = p.max ?? Math.max(...all)
  if (!p.bars && !p.zero) { const pad = (hi - lo) * 0.12 || 1; lo -= pad; hi += pad }
  if (hi <= lo) hi = lo + 1
  const left = 34, right = 10, top = 8, bottom = 20
  const slot = Math.max(1, w - left - right) / p.points.length
  const x = (i: number) => left + slot * (i + 0.5)
  const y = (v: number) => top + (h - top - bottom) * (1 - (v - lo) / (hi - lo))
  const color = p.color ?? 'var(--accent)'
  const step = Math.max(1, Math.ceil(p.points.length / Math.max(2, Math.floor((w - left) / 64))))
  const bw = Math.min(24, Math.max(2, slot - 2))
  return (
    <div ref={ref} class="chart" style={{ height: h }}>
      {w > 0 && !has && <p class="empty">Noch keine Werte in diesem Zeitraum</p>}
      {w > 0 && has && (
        <Frame width={w} height={h} label={p.label} count={p.points.length} x={x}
          at={(px) => Math.floor((px - left) / slot)}
          tip={(i) => { const q = p.points[i]; return `${q.label}: ${q.value === null ? 'kein Wert' : p.format(q.value)}` }}>
          {ticks(lo, hi).map((t) => (
            <g key={t}><line x1={left} x2={w - right} y1={y(t)} y2={y(t)} class="grid" /><text x={left - 6} y={y(t) + 4} class="axis end">{t}</text></g>
          ))}
          {p.band && <rect x={left} width={w - left - right} y={y(p.band[1])} height={Math.max(1, y(p.band[0]) - y(p.band[1]))} class="usual" />}
          {p.points.map((q, i) => ((p.points.length - 1 - i) % step === 0 ? <text key={i} x={x(i)} y={h - 4} class="axis mid">{q.label}</text> : null))}
          {p.bars
            ? p.points.map((q, i) => q.value !== null && q.value > 0 && (
              <path key={i} fill={color} d={column(x(i) - bw / 2, y(q.value), bw, y(0) - y(q.value))} />))
            : <>
              <path d={path(p.points.map((q, i) => (q.value === null ? null : [x(i), y(q.value)])))} fill="none" stroke={color} stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />
              {p.points.map((q, i) => q.value !== null && (i === p.points.length - 1 || (p.points[i - 1]?.value == null && p.points[i + 1]?.value == null)) && (
                <circle key={i} cx={x(i)} cy={y(q.value)} r="4" fill={color} class="ring" />))}
            </>}
        </Frame>
      )}
    </div>
  )
}

function column(x: number, y: number, w: number, h: number): string {
  const r = Math.min(4, w / 2, h)
  return `M${x} ${y + h}V${y + r}Q${x} ${y} ${x + r} ${y}H${x + w - r}Q${x + w} ${y} ${x + w} ${y + r}V${y + h}Z`
}

export const STAGES: { key: Stage; name: string }[] = [
  { key: 'wach', name: 'Wach' }, { key: 'rem', name: 'REM' }, { key: 'leicht', name: 'Leicht' }, { key: 'tief', name: 'Tief' },
]

export function Hypnogram({ sleep }: { sleep: Sleep }) {
  const [ref, w] = useWidth()
  const stages = sleep.stages!
  const left = 48, row = 26, h = row * 4 + 20
  const x = (i: number) => left + ((w - left) * i) / stages.length
  const runs: { from: number; to: number; stage: Stage }[] = []
  stages.forEach((s, i) => { const r = runs.at(-1); if (r?.stage === s) r.to = i + 1; else runs.push({ from: i, to: i + 1, stage: s }) })
  const time = (i: number) => sleep.start + ((sleep.end - sleep.start) * i) / stages.length
  return (
    <div ref={ref} class="chart" style={{ height: h }}>
      {w > 0 && (
        <Frame width={w} height={h} label="Geschätzte Schlafphasen im Verlauf der Nacht" count={stages.length} x={x}
          at={(px) => Math.floor(((px - left) / (w - left)) * stages.length)}
          tip={(i) => `${clock(time(i))}: ${STAGES.find((s) => s.key === stages[i])!.name}`}>
          {STAGES.map((s, r) => <text key={s.key} x={0} y={r * row + 17} class="axis">{s.name}</text>)}
          {runs.map((r) => {
            const k = STAGES.findIndex((s) => s.key === r.stage)
            return <rect key={r.from} x={x(r.from)} width={Math.max(1, x(r.to) - x(r.from) - 0.5)} y={k * row + 4} height={row - 8} rx="2" fill={`var(--${r.stage})`} />
          })}
          <text x={left} y={h - 4} class="axis">{clock(sleep.start)}</text>
          <text x={w} y={h - 4} class="axis end">{clock(sleep.end)}</text>
        </Frame>
      )}
    </div>
  )
}

/** Der Puls vom Vorabend bis jetzt. Schlaf und Training sind als Flächen hinterlegt. */
export function DayTrace(p: { minutes: Minute[]; from: number; to: number; sleep: Sleep | null; workouts: Workout[] }) {
  const [ref, w] = useWidth()
  const h = w > 640 ? 190 : 150
  const step = 300
  const n = Math.round((p.to - p.from) / step)
  const sums = Array.from({ length: n }, () => [0, 0])
  for (const m of p.minutes) { const s = sums[Math.floor((m.t - p.from) / step)]; if (s) { s[0] += m.hr; s[1]++ } }
  const vals = sums.map(([s, c]) => (c ? s / c : null))
  const known = vals.filter((v) => v !== null)
  const lo = Math.min(...known, 50) - 6, hi = Math.max(...known, 110) + 8
  const x = (t: number) => ((t - p.from) / (p.to - p.from)) * w
  const y = (v: number) => 22 + (h - 44) * (1 - (v - lo) / (hi - lo))
  const area = (a: number, b: number, cls: string, name: string) => {
    const [xa, xb] = [Math.max(0, x(a)), Math.min(w, x(b))]
    return (
      <g key={cls + a}>
        <rect x={xa} width={Math.max(2, xb - xa)} y={0} height={h - 18} class={cls} />
        {xb - xa > name.length * 8 && <text x={xa + 8} y={15} class="axis">{name}</text>}
      </g>
    )
  }
  const hours: number[] = []
  for (let t = Math.ceil(p.from / 3600) * 3600; t < p.to; t += 3600) if (new Date(t * 1000).getHours() % (w > 640 ? 3 : 6) === 0) hours.push(t)
  return (
    <div ref={ref} class="chart" style={{ height: h }}>
      {w > 0 && (
        <Frame width={w} height={h} label="Puls vom Vorabend bis jetzt" count={n} x={(i) => x(p.from + (i + 0.5) * step)}
          at={(px) => Math.floor((px / w) * n)}
          tip={(i) => { const v = vals[i]; return `${clock(p.from + i * step)}: ${v === null ? 'keine Daten' : `${Math.round(v)} Schläge/min`}` }}>
          {p.sleep && area(p.sleep.start, p.sleep.end, 'night', 'Schlaf')}
          {p.workouts.map((o) => area(o.start, o.end, 'sport', o.name))}
          {hours.map((t) => x(t) > 16 && x(t) < w - 16 && <text key={t} x={x(t)} y={h - 3} class="axis mid">{clock(t)}</text>)}
          <path d={path(vals.map((v, i) => (v === null ? null : [x(p.from + (i + 0.5) * step), y(v)])))} fill="none" stroke="var(--pulse)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />
        </Frame>
      )}
    </div>
  )
}
