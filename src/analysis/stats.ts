export const mean = (a: number[]) => a.reduce((s, x) => s + x, 0) / a.length

export function quantile(a: number[], q: number): number {
  const s = [...a].sort((x, y) => x - y)
  const p = (s.length - 1) * q
  const i = Math.floor(p)
  return s[i] + (s[Math.min(i + 1, s.length - 1)] - s[i]) * (p - i)
}
export const median = (a: number[]) => quantile(a, 0.5)

export function sd(a: number[]): number {
  const m = mean(a)
  return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / Math.max(1, a.length - 1))
}

export const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x))
export const round = (x: number, digits = 0) => Math.round(x * 10 ** digits) / 10 ** digits

export function correlation(a: number[], b: number[]): number | null {
  const [ma, mb] = [mean(a), mean(b)]
  let ab = 0, aa = 0, bb = 0
  a.forEach((x, i) => { ab += (x - ma) * (b[i] - mb); aa += (x - ma) ** 2; bb += (b[i] - mb) ** 2 })
  return aa && bb ? ab / Math.sqrt(aa * bb) : null
}
