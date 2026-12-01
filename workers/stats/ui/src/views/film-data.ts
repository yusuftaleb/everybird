import { addDays } from '@/lib/pure'
import type { DayPoint } from '@/components/DayChart'

export interface Activity { day: string; event: string; total: number }
export interface FilmData {
  segments?: { segment: string; total: number }[]
  start: string; end: string; today: string; generatedAt: string
  current: Activity[]; previous: Activity[]
  events: Record<string, string>; metrics: [string, string[]][]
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
