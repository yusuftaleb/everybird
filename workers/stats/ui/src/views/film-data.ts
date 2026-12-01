import { addDays } from '@/lib/pure'
import type { DayPoint } from '@/components/DayChart'

export interface Activity { day: string; event: string; total: number }
export interface FilmData {
  segments?: { segment: string; total: number }[]
  start: string; end: string; today: string; generatedAt: string
  current: Activity[]; previous: Activity[]
  events: Record<string, string>; metrics: [string, string[]][]
  /** daily unique visitors (a code from IP and browser with a salt replaced each day; counts only) */
  visitors?: { current: Omit<Activity, 'event'>[]; previous: Omit<Activity, 'event'>[]; byCountry: { segment: string; total: number }[] }
  /** the engine's aggregate read metrics for the range (BMO's operator 'metrics'); null until it reports */
  engine?: Engine | null
}

type Stat = { count?: number; mean?: number; median?: number; p90?: number; p99?: number }
export interface Engine {
  profiles?: { all_time?: number; new_in_range?: number; by_day?: { day: string; new?: number; active?: number }[] }
  reads?: { started?: number; ready?: number; failed?: number; failed_by_reason?: Record<string, number>; from_upload?: number; rereads?: number;
    by_language?: Record<string, number>; by_day?: { day: string; started?: number; ready?: number; failed?: number }[] }
  duration_s?: { overall?: Stat; by_films?: ({ bucket: string } & Stat)[] | Record<string, Stat> }  // the engine sends an object keyed by bucket
  queue_wait_s?: Stat; films_per_read?: { median?: number; mean?: number; max?: number }
  watchlist?: { median_size?: number; complete_rate?: number }
  types?: { type: string; count: number }[]
  quotes?: { mean?: number; median?: number; verified_total?: number; excluded_by_reason?: Record<string, number> }
  compares?: { pairs_made?: number; rooms_made?: number }; removals?: { requested?: number; confirmed?: number }
  letterboxd?: { http_403?: number; http_429?: number; challenge_pages?: number }
  llm?: { calls?: number; mean_latency_s?: number; failures?: number }
}

export function series(data: FilmData, keys: string[], compare: boolean): DayPoint[] {
  const totals = new Map<string, number>()
  for (const row of [...data.previous, ...data.current]) {
    if (keys.includes(row.event)) totals.set(row.day, (totals.get(row.day) ?? 0) + row.total)
  }
  const days = Math.round((Date.parse(data.end) - Date.parse(data.start)) / 86400000) + 1
  return Array.from({ length: days }, (_, i) => {
    const day = addDays(data.start, i), prevDay = addDays(day, -days)
    return { day, value: totals.get(day) ?? 0, ...(compare && { prevDay, prev: totals.get(prevDay) ?? 0 }) }
  })
}

/** Daily unique visitors as chart points, with the previous period beside them when comparing. */
export function visitorSeries(data: FilmData, compare: boolean): DayPoint[] {
  const totals = new Map<string, number>()
  for (const row of [...(data.visitors?.previous ?? []), ...(data.visitors?.current ?? [])]) totals.set(row.day, (totals.get(row.day) ?? 0) + row.total)
  const days = Math.round((Date.parse(data.end) - Date.parse(data.start)) / 86400000) + 1
  return Array.from({ length: days }, (_, i) => {
    const day = addDays(data.start, i), prevDay = addDays(day, -days)
    return { day, value: totals.get(day) ?? 0, ...(compare && { prevDay, prev: totals.get(prevDay) ?? 0 }) }
  })
}
