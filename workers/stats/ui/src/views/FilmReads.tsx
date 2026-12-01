import type { ReactNode } from 'react'
import { Card } from '@/components/ui/card'
import { fmt, fmt1 } from '@/lib/format'
import type { Engine } from './film-data'

/** Seconds as "42 s" or "3 min 5 s". */
const secs = (n?: number) => n == null ? '–' : n < 90 ? fmt1(n) + ' s' : Math.floor(n / 60) + ' min ' + Math.round(n % 60) + ' s'
const pct = (n?: number) => n == null ? '–' : fmt1(100 * n) + '%'
const label = (k: string) => k.replace(/[_-]/g, ' ').replace(/^./, c => c.toUpperCase())

function Tile({ name, value, note }: { name: string; value: ReactNode; note?: string }) {
  return <div className="flex min-w-0 flex-col gap-1.5 bg-card px-4 pt-4 pb-3.5">
    <span className="text-[13px] leading-none font-medium text-muted-foreground">{name}</span>
    <span className="text-[26px] leading-[1.1] font-medium tracking-[-0.025em]">{value}</span>
    {note && <span className="text-xs text-tertiary">{note}</span>}
  </div>
}

/** A ranked list with bars sized against its largest value. */
function Bars({ title, rows, format = fmt }: { title: string; rows: [string, number][]; format?: (n: number) => string }) {
  if (!rows.length) return null
  const top = Math.max(...rows.map(r => r[1]), 1)
  return <section className="flex flex-col gap-2"><h3 className="text-sm font-medium">{title}</h3>
    <ul className="flex flex-col gap-1.5">{rows.map(([name, n]) => <li key={name} className="grid grid-cols-[minmax(0,10rem)_1fr_auto] items-center gap-3 text-sm">
      <span className="truncate text-muted-foreground">{name}</span>
      <span className="h-2 rounded-full bg-muted"><span className="block h-2 rounded-full bg-signal" style={{ width: (100 * n / top) + '%' }} /></span>
      <span className="tabular-nums">{format(n)}</span></li>)}</ul></section>
}

const entries = (o?: Record<string, number>) => Object.entries(o ?? {}).filter(([, n]) => typeof n === 'number').sort((a, b) => b[1] - a[1])

/**
 * The engine's side of the dashboard (BMO's operator metrics): unique profiles, the read funnel, how long reads take by
 * how many films they hold, and what fails. Every field is optional; a missing one is left out.
 */
export function FilmReads({ engine }: { engine: Engine | null | undefined }) {
  if (!engine) return <Card className="gap-2 p-4"><h2 className="text-sm font-medium">Reads</h2>
    <p className="text-sm text-muted-foreground">Read metrics from the engine (unique profiles, read times by film count, failures, types) appear here once it reports them.</p></Card>
  const { profiles: p, reads: r, duration_s: d, queue_wait_s: q, films_per_read: f, watchlist: w, quotes: qu, letterboxd: lb, llm, compares, removals } = engine
  const failRate = r?.started ? (r.failed ?? 0) / r.started : undefined
  const raw = d?.by_films ?? []
  const buckets = Array.isArray(raw) ? raw : Object.entries(raw).map(([bucket, st]) => ({ bucket, ...st }))   // keys arrive smallest first
  const slowest = Math.max(...buckets.map(b => b.p90 ?? b.median ?? 0), 1)
  return <Card className="gap-0 overflow-hidden p-0">
    <div className="border-b px-4 pt-4 pb-3"><h2 className="text-sm font-medium">Reads</h2>
      <p className="text-xs text-muted-foreground">From the engine, for reads in this range. Profiles are distinct Letterboxd usernames read.</p></div>
    <div className="grid grid-cols-2 gap-px border-b bg-hairline sm:grid-cols-3 xl:grid-cols-4">
      <Tile name="Profiles read, all time" value={fmt(p?.all_time)} />
      <Tile name="Profiles read in range" value={fmt(p?.new_in_range)} note="New and returning (the engine keeps no first-read date yet)" />
      <Tile name="Reads started" value={fmt(r?.started)} note={r?.rereads != null ? fmt(r.rereads) + ' rereads' : undefined} />
      <Tile name="Reads ready" value={fmt(r?.ready)} note={failRate != null ? pct(failRate) + ' failed' : undefined} />
      <Tile name="Median read time" value={secs(d?.overall?.median)} note={d?.overall?.mean != null ? 'Average ' + secs(d.overall.mean) : undefined} />
      <Tile name="Slowest 10% take over" value={secs(d?.overall?.p90)} note={d?.overall?.p99 != null ? '1% over ' + secs(d.overall.p99) : undefined} />
      <Tile name="Median queue wait" value={secs(q?.median)} note={q?.p90 != null ? '10% over ' + secs(q.p90) : undefined} />
      <Tile name="Films per read" value={fmt(f?.median)} note={f?.max != null ? 'Median · most ' + fmt(f.max) : 'Median'} />
    </div>
    <div className="grid gap-6 p-4 lg:grid-cols-2">
      {buckets.length > 0 && <section className="flex flex-col gap-2 lg:col-span-2"><h3 className="text-sm font-medium">Read time by films in the profile</h3>
        <div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="text-left text-muted-foreground">
          <th className="py-1.5 pr-3 font-medium">Films</th><th className="py-1.5 pr-3 font-medium">Reads</th><th className="py-1.5 pr-3 font-medium">Median</th>
          <th className="py-1.5 pr-3 font-medium">Average</th><th className="py-1.5 pr-3 font-medium">Slowest 10% over</th><th className="w-1/3 py-1.5 font-medium" aria-label="Median and slowest 10%" /></tr></thead>
          <tbody>{buckets.map(b => <tr key={b.bucket} className="border-t">
            <td className="py-1.5 pr-3">{b.bucket}</td><td className="py-1.5 pr-3 tabular-nums">{fmt(b.count)}</td>
            <td className="py-1.5 pr-3 tabular-nums">{secs(b.median)}</td><td className="py-1.5 pr-3 tabular-nums">{secs(b.mean)}</td><td className="py-1.5 pr-3 tabular-nums">{secs(b.p90)}</td>
            <td className="py-1.5"><span className="relative block h-2 rounded-full bg-muted">
              <span className="absolute inset-y-0 left-0 rounded-full bg-signal/35" style={{ width: (100 * (b.p90 ?? 0) / slowest) + '%' }} />
              <span className="absolute inset-y-0 left-0 rounded-full bg-signal" style={{ width: (100 * (b.median ?? 0) / slowest) + '%' }} /></span></td></tr>)}</tbody></table></div></section>}
      <Bars title="Types assigned" rows={(engine.types ?? []).map(t => ['The ' + t.type.replace(/(^|-)(.)/g, (_, d, c) => (d && ' ') + c.toUpperCase()), t.count] as [string, number])} />
      <Bars title="Why reads failed" rows={entries(r?.failed_by_reason).map(([k, n]) => [label(k), n])} />
      <Bars title="Read language" rows={entries(r?.by_language).map(([k, n]) => [k === 'es' ? 'Spanish' : k === 'en' ? 'English' : k, n])} />
      <Bars title="Quotes left out" rows={entries(qu?.excluded_by_reason).map(([k, n]) => [label(k), n])} />
      <Bars title="More" rows={([
        ['Reads from an upload', r?.from_upload], ['Quotes verified', qu?.verified_total], ['Comparisons made', compares?.pairs_made],
        ['Invite rooms made', compares?.rooms_made], ['Removals requested', removals?.requested], ['Removals confirmed', removals?.confirmed],
        ['Letterboxd 403s', lb?.http_403], ['Letterboxd 429s', lb?.http_429], ['Challenge pages', lb?.challenge_pages],
        ['AI calls', llm?.calls], ['AI failures', llm?.failures],
      ] as [string, number | undefined][]).filter((x): x is [string, number] => typeof x[1] === 'number')} />
      <section className="flex flex-col gap-1 text-sm text-muted-foreground">
        {qu?.median != null && <p>Quotes per ready read: median {fmt1(qu.median)}{qu.mean != null && <>, average {fmt1(qu.mean)}</>}.</p>}
        {w?.median_size != null && <p>Watchlist: median {fmt(w.median_size)} films{w.complete_rate != null && <>, {pct(w.complete_rate)} read in full</>}.</p>}
        {llm?.mean_latency_s != null && <p>AI calls take {secs(llm.mean_latency_s)} on average.</p>}
      </section>
    </div>
  </Card>
}
