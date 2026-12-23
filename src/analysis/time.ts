const pad = (n: number) => String(n).padStart(2, '0')

export function dateKey(sec: number): string {
  const d = new Date(sec * 1000)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** Lokale Uhrzeit an einem Tag als Unix-Sekunden. Rechnet über den Kalender, damit Sommerzeit stimmt. */
export function at(date: string, hour: number, dayOffset = 0): number {
  const [y, m, d] = date.split('-').map(Number)
  return new Date(y, m - 1, d + dayOffset, hour).getTime() / 1000
}

export function shiftDate(date: string, days: number): string {
  return dateKey(at(date, 12, days))
}

export function clock(sec: number): string {
  const d = new Date(sec * 1000)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function duration(min: number): string {
  const m = Math.round(min)
  return `${Math.floor(m / 60)} h ${pad(m % 60)}`
}
