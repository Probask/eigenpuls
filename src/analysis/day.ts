import { emptyDay, type Day, type Profile, type Sample, type Workout } from '../types'
import { nightHrv, respiratoryRate } from './hrv'
import { calories, countSteps, findWorkouts, maxHeartRate, strain } from './load'
import { toMinutes, type Minute } from './minutes'
import { findSleep } from './sleep'
import { mean, median } from './stats'
import { at } from './time'

/** Tiefster 10-Minuten-Schnitt, das übliche Mass für den Ruhepuls in der Nacht */
export function restingHr(minutes: Minute[]): number | null {
  let best = Infinity
  for (let i = 0; i + 10 <= minutes.length; i++) {
    const w = minutes.slice(i, i + 10)
    if (w[9].t - w[0].t <= 12 * 60) best = Math.min(best, mean(w.map((m) => m.hr)))
  }
  return best === Infinity ? null : Math.round(best)
}

/** Welche Rohdaten analyzeDay braucht: vom Vorabend 18 Uhr bis zum Ende des Tages */
export const dayRange = (date: string): [number, number] => [at(date, 18, -1), at(date, 0, 1)]

export function analyzeDay(
  date: string, samples: Sample[], profile: Profile, usualRest: number | null, origin: Day['origin'] = 'eigen',
): { day: Day; workouts: Workout[] } | null {
  const [from, to] = dayRange(date)
  const midnight = at(date, 0)
  const worn = samples.filter((s) => s.t >= from && s.t < to && s.hr > 0)
  const minutes = toMinutes(worn)
  const today = minutes.filter((m) => m.t >= midnight)
  if (!today.length) return null

  const day = emptyDay(date, origin)
  day.coverageMin = today.length

  // Der Hauptschlaf ist der längste Abschnitt, der heute vor 15 Uhr endet. Was am Abend beginnt, gehört zu morgen.
  const blocks = findSleep(minutes).filter((s) => s.end > midnight)
  const main = blocks
    .filter((s) => s.end <= at(date, 15) && s.asleepMin >= 120)
    .sort((a, b) => b.asleepMin - a.asleepMin)[0]
  if (main) {
    const night = worn.filter((s) => s.t >= main.start && s.t < main.end)
    day.sleep = main
    day.hrv = nightHrv(night)
    day.rhr = restingHr(toMinutes(night))
    day.resp = respiratoryRate(night)
    const temps = night.flatMap((s) => (s.temp === undefined || s.temp < 28 ? [] : [s.temp]))
    day.temp = temps.length > 600 ? median(temps) : null
  }
  day.naps = blocks.filter((s) => s !== main && s.start >= at(date, 6) && s.end <= at(date, 21) && s.asleepMin <= 180)

  const rest = day.rhr ?? usualRest ?? 60
  const max = maxHeartRate(profile)
  day.strain = strain(today, rest, max, profile.sex)
  day.kcal = calories(today, profile, max)
  day.steps = countSteps(samples.filter((s) => s.t >= midnight && s.t < to))
  day.avgHr = Math.round(mean(today.map((m) => m.hr)))
  day.maxHr = Math.max(...today.map((m) => m.hrMax))
  const awake = today.filter((m) => !blocks.some((b) => m.t >= b.start && m.t < b.end))
  const workouts = findWorkouts(awake, rest, profile)
  for (const w of workouts) w.steps = countSteps(samples.filter((s) => s.t >= w.start && s.t < w.end))
  return { day, workouts }
}
