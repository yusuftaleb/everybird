import { ChartBarIcon, ChartLineIcon } from '@phosphor-icons/react'
import { useState } from 'react'
import { Card } from '@/components/ui/card'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { DayChart } from '@/components/DayChart'
import { DeltaBadge } from '@/components/DeltaBadge'
import { Tween } from '@/components/Tween'
import { fmt } from '@/lib/format'
import { deltaInfo } from '@/lib/pure'
import { series, type FilmData } from './film-data'

export function FilmOverview({ data, compare, pickDay }: { data: FilmData; compare: boolean; pickDay: (day: string) => void }) {
  const [selected, setSelected] = useState('Page views')
  const [mode, setMode] = useState<'line' | 'bar'>('line')
  const metric = data.metrics.find(([label]) => label === selected) ?? data.metrics[0]
  const rows = series(data, metric[1], compare)
  return <Card className="gap-0 overflow-hidden p-0">
    <div role="group" aria-label="Metrics" className="grid grid-cols-2 gap-px border-b bg-hairline sm:grid-cols-3 xl:grid-cols-4">
      {data.metrics.map(([label, keys]) => {
        const sum = (items: FilmData['current']) => items.reduce((n, r) => keys.includes(r.event) ? n + r.total : n, 0)
        const value = sum(data.current)
        return <button key={label} aria-pressed={metric[0] === label} onClick={() => setSelected(label)}
          className="relative flex min-w-0 flex-col items-start gap-2 bg-card px-4 pt-4 pb-3.5 text-left transition-colors hover:bg-muted">
          {metric[0] === label && <span aria-hidden className="absolute inset-x-0 bottom-0 h-0.5 bg-signal" />}
          <span className="text-[13px] leading-none font-medium text-muted-foreground">{label}</span>
          <span className="flex flex-wrap items-center gap-2"><span className="text-[28px] leading-[1.1] font-medium tracking-[-0.025em]"><Tween value={value} format={n => fmt(Math.round(n))} /></span>
            {compare && <DeltaBadge delta={deltaInfo(value, sum(data.previous))} period="previous period" />}</span>
          <span className="text-xs text-tertiary">Events in {rows.length} {rows.length === 1 ? 'day' : 'days'}</span>
        </button>
      })}
    </div>
    <div className="flex flex-col gap-3 p-4">
      <div className="flex items-start justify-between gap-3"><div><h2 className="text-sm font-medium">{metric[0]} per day</h2>
        <p className="text-xs text-muted-foreground">Events per Pacific day.</p></div>
        <ToggleGroup type="single" variant="outline" size="sm" value={mode} onValueChange={v => { if (v === 'line' || v === 'bar') setMode(v) }} aria-label="Chart type">
          <ToggleGroupItem value="line" aria-label="Line chart"><ChartLineIcon /></ToggleGroupItem>
          <ToggleGroupItem value="bar" aria-label="Bar chart"><ChartBarIcon /></ToggleGroupItem>
        </ToggleGroup></div>
      <DayChart rows={rows} mode={mode} unit="events" today={data.today} onPick={pickDay} label={metric[0] + ' per day'} />
    </div>
  </Card>
}
