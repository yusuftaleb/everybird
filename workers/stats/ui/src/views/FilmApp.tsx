import { ArrowClockwiseIcon, DownloadSimpleIcon } from '@phosphor-icons/react'
import { useEffect, useState } from 'react'
import { ActionsContext } from '@/app/context'
import { useTheme } from '@/app/hooks'
import { MobileBar, Sidebar } from '@/components/Shell'
import { AccessExpired, ErrorState, OverviewSkeleton } from '@/components/States'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { CommandDialog, CommandEmpty, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { TooltipProvider } from '@/components/ui/tooltip'
import { addDays, pacificDay } from '@/lib/pure'
import { countryName, fmt, formatRange, languageName } from '@/lib/format'
import { VIEWS, type View } from '@/lib/workspace'
import { FilmOverview } from './FilmOverview'
import { FilmReads } from './FilmReads'
import type { FilmData } from './film-data'

const titles = { overview: 'Overview', explore: 'Explore', definitions: 'Definitions' }
const groups = { day: 'Date and event', country: 'Country', device: 'Device', browser: 'Browser', hour: 'Hour (Pacific)', page: 'Page type', language: 'Site language', viewport: 'Screen width', orientation: 'Orientation', source: 'Referral source', region: 'Region', blang: 'Browser language' } as const
type Group = keyof typeof groups
const dimensions = ['country', 'device', 'browser', 'hour', 'page', 'language', 'viewport', 'orientation', 'source', 'region', 'blang'] as const
function segmentLabel(group: Group, value: string) {
  if (group === 'hour' && /^\d{2}$/.test(value)) return value + ':00'
  if (group === 'region' && /^[A-Z]{2}-[A-Z0-9]{1,3}$/.test(value)) return countryName(value.slice(0, 2)) + ' · ' + value.slice(3)
  if (group === 'blang' && /^[a-z]{2,3}$/.test(value)) return languageName(value)
  return group === 'country' && /^[A-Z]{2}$/.test(value) ? countryName(value) : value
}
const address = '/everyfilm/data'
function navigate(patch: Record<string, string>) {
  const url = new URL(location.href)
  for (const [key, value] of Object.entries(patch)) {
    if (value) url.searchParams.set(key, value)
    else url.searchParams.delete(key)
  }
  history.pushState(null, '', url)
  dispatchEvent(new Event('popstate'))
}

function DataTable({ heads, rows }: { heads: string[]; rows: string[][] }) {
  return <Table><TableHeader><TableRow>{heads.map(h => <TableHead key={h}>{h}</TableHead>)}</TableRow></TableHeader>
    <TableBody>{rows.map(([key, ...cells]) => <TableRow key={[key, ...cells].join('|')}><TableCell>{key}</TableCell>{cells.map((cell, i) => <TableCell key={i}>{cell}</TableCell>)}</TableRow>)}</TableBody></Table>
}

function FilmRange({ start, end, today }: { start: string; end: string; today: string }) {
  const [from, setFrom] = useState(start), [to, setTo] = useState(end)
  const preset = [1, 7, 14, 30, 90].find(n => end === today && start === addDays(today, 1 - n))
  return <form className="flex flex-wrap items-center gap-2" onSubmit={e => { e.preventDefault(); navigate({ start: from, end: to }) }}>
    <Select value={preset ? String(preset) : 'custom'} onValueChange={s => navigate({ start: addDays(today, 1 - Number(s)), end: today })}>
      <SelectTrigger aria-label="Date range"><SelectValue /></SelectTrigger><SelectContent>
        {!preset && <SelectItem value="custom" disabled>Custom range</SelectItem>}
        {[1, 7, 14, 30, 90].map(n => <SelectItem value={String(n)} key={n}>{n === 1 ? 'Today' : 'Last ' + n + ' days'}</SelectItem>)}
      </SelectContent></Select>
    <Input className="w-auto" type="date" aria-label="From" required value={from} max={to || today} onChange={e => setFrom(e.target.value)} />
    <Input className="w-auto" type="date" aria-label="Through" required value={to} min={from} max={today} onChange={e => setTo(e.target.value)} />
    <Button variant="outline" size="sm">Apply</Button>
  </form>
}

export function FilmApp() {
  const [query, setQuery] = useState(location.search)
  const [dark, toggleTheme] = useTheme()
  const [open, setOpen] = useState(false)
  const [revision, setRevision] = useState(0)
  const [compare, setCompare] = useState(true)
  const [sort, setSort] = useState<'date' | 'count'>('date')
  const [reply, setReply] = useState<{ key: string; data: FilmData }>()
  const [error, setError] = useState('')
  const params = new URLSearchParams(query)
  const candidate = (params.get('view') || '').toLowerCase() as View
  const view = VIEWS.includes(candidate) ? candidate : 'overview'
  const today = pacificDay(Date.now())
  const dateParam = (name: string, fallback: string) => {
    const value = params.get(name) ?? ''
    return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) ? value : fallback
  }
  const start = dateParam('start', addDays(today, -6)), end = dateParam('end', today)
  const action = view === 'explore' ? params.get('action') || '' : ''
  const requested = params.get('group') || 'day'
  const group: Group = view === 'explore' && Object.hasOwn(groups, requested) ? requested as Group : 'day'
  const filters = Object.fromEntries(dimensions.map(d => [d, params.get(d) || '']))
  const key = new URLSearchParams({ start, end, action, group, ...filters }).toString()
  const data = reply?.key === key ? reply.data : null
  const refresh = () => setRevision(n => n + 1)
  useEffect(() => {
    const restore = () => setQuery(location.search)
    const shortcuts = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setOpen(v => !v) }
    }
    const timer = setInterval(() => { if (!document.hidden) refresh() }, 60000)
    addEventListener('popstate', restore); addEventListener('keydown', shortcuts)
    return () => { clearInterval(timer); removeEventListener('popstate', restore); removeEventListener('keydown', shortcuts) }
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    setError('')
    async function load() {
      try {
        const response = await fetch(address + '?' + key, { cache: 'no-store', signal: controller.signal })
        if ([401, 403, 404].includes(response.status) || response.redirected) throw new Error('expired')
        if (!response.ok) throw new Error(response.status === 400 ? 'Choose a valid date range of up to one year and a listed event.' : 'Activity could not be loaded.')
        if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('expired')
        const result: FilmData = await response.json()
        if (!controller.signal.aborted) setReply({ key, data: result })
      } catch (e) { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Activity could not be loaded.') }
    }
    void load()
    return () => controller.abort()
  }, [key, revision])
  const selectedTotal = data?.segments?.reduce((sum, row) => sum + row.total, 0) || 1
  const events = Object.entries(data?.events ?? {})
  const go = (v: View) => navigate({ view: v })
  const shell = { view, snap: { data }, autoRefresh: 'Auto-refresh every 60 s' }
  return <ActionsContext.Provider value={{
    go: patch => { if (patch.view) go(patch.view) }, explore: () => go('explore'),
    refresh, dark, toggleTheme, openPalette: () => setOpen(true),
  }}><TooltipProvider delayDuration={200}>
    <a href="#main" className="sr-only focus:not-sr-only">Skip to analytics</a>
    <div className="flex min-h-dvh"><Sidebar {...shell} /><div className="flex min-w-0 flex-1 flex-col"><MobileBar {...shell} />
      <main id="main" className="relative mx-auto w-full max-w-[1440px] flex-1 px-4 pb-12 sm:px-6">
        <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 pt-6 pb-4">
          <div><h1 id="heading" tabIndex={-1} className="text-2xl leading-[1.1] font-medium tracking-[-0.025em]">{titles[view]}</h1>
            <p className="mt-1.5 text-sm text-muted-foreground">{view === 'definitions' ? 'What is counted, what is missing and how to read it.' : formatRange(start, end) + ' · Pacific time'}</p></div>
          <Button variant="outline" size="sm" onClick={refresh}><ArrowClockwiseIcon />Refresh</Button></header>
        {view !== 'definitions' && <div className="mb-4 flex flex-wrap items-center gap-3">
          <FilmRange key={start + end} {...{ start, end, today }} />
          {view === 'overview' && <label className="flex items-center gap-2 text-sm"><Switch checked={compare} onCheckedChange={setCompare} />Compare periods</label>}
          {view === 'explore' && <Select value={group} onValueChange={v => navigate({ group: v })}>
            <SelectTrigger aria-label="Group by"><SelectValue /></SelectTrigger><SelectContent>
              {Object.entries(groups).map(([k,v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}
            </SelectContent></Select>}
          {dimensions.filter(d => filters[d]).map(d => <Button key={d} variant="outline" size="sm"
            aria-label={'Clear ' + groups[d] + ' filter'} onClick={() => navigate({ [d]: '' })}>
            {groups[d]} · {segmentLabel(d, filters[d])} ×</Button>)}
          {view === 'explore' && <Select value={action || 'all'} onValueChange={v => navigate({ action: v === 'all' ? '' : v })}>
            <SelectTrigger aria-label="Event"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">All events</SelectItem>{events.map(([k,v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}</SelectContent></Select>}
        </div>}
        {error === 'expired' ? <AccessExpired /> : error ? <ErrorState message={error} /> : !data ? <OverviewSkeleton /> :
          view === 'definitions' ? <Card className="gap-3 p-4"><h2 className="text-sm font-medium">How Everyfilm counts activity</h2>
            <p className="text-sm text-muted-foreground">Each recorded view or action adds one to its daily total. One person can contribute several times. Ready reads include new and saved results. Downloads count when saving starts. Shares count when the device accepts the files.</p>
            <p className="text-sm text-muted-foreground">Country comes from the request’s network location. Device and browser are estimated from the browser identifier. VPNs and desktop-mode tablets can affect these categories. Unrecorded means the activity predates these breakdowns. Unknown means the detail was unavailable. Screen width measures the browser viewport. Referral source groups the referring site at page load; direct visits and hidden referrers share a category. Region is the area Cloudflare reports with the country, and browser language is the first language the browser asks for. All times use Pacific time.</p>
            <p className="text-sm text-muted-foreground">Unique visitors counts different visitors per Pacific day, from a one-way code of the IP address and browser with a key replaced each day, so a visitor can’t be followed across days. Summed over a range it counts visitor-days: someone who comes on three days counts three times. Shared networks can merge visitors and changing networks can split one.</p>
            <p className="text-sm text-muted-foreground">Reads come from the engine. Profiles are distinct Letterboxd usernames it has read; the profiles count for a range includes returning ones until the engine stores a first-read date. Read time runs from start to ready, grouped by how many films the profile holds; the slowest 10% line marks the 90th percentile.</p>
            <DataTable heads={['Counter', 'Event']} rows={events.map(([k,v]) => [v,k])} /></Card> :
          view === 'overview' ? <div className="flex flex-col gap-4"><FilmOverview data={data} compare={compare} pickDay={day => navigate({ view: 'explore', start: day, end: day })} />
            <FilmReads engine={data.engine} /></div> :
          <Card className="gap-3 p-4"><div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-sm font-medium">{group === 'day' ? 'Daily breakdown' : 'Activity by ' + groups[group].toLowerCase()}</h2>
            <div className="flex gap-2">{group === 'day' && <Button size="sm" variant="outline" onClick={() => setSort(sort === 'date' ? 'count' : 'date')}>Sort by {sort === 'date' ? 'count' : 'date'}</Button>}
            <Button size="sm" variant="outline" asChild><a href={address + '?' + key + '&format=csv'}><DownloadSimpleIcon />Download CSV</a></Button></div></div>
            {group !== 'day' && data.segments?.length ? <Table><TableHeader><TableRow><TableHead>{groups[group]}</TableHead><TableHead>Actions</TableHead><TableHead>Share of actions</TableHead>{group === 'country' && <TableHead>Unique visitors</TableHead>}</TableRow></TableHeader>
              <TableBody>{data.segments.map(r => <TableRow key={r.segment}><TableCell><button className="underline underline-offset-2" onClick={() => navigate({ [group]: r.segment, group: 'day' })}>{segmentLabel(group, r.segment)}</button></TableCell><TableCell>{fmt(r.total)}</TableCell><TableCell>{(100 * r.total / selectedTotal).toFixed(1)}%</TableCell>{group === 'country' && <TableCell>{fmt(data.visitors?.byCountry.find(v => v.segment === r.segment)?.total)}</TableCell>}</TableRow>)}</TableBody></Table> :
              group === 'day' && data.current.length ? <DataTable heads={['Date', 'Event', 'Count']} rows={[...data.current].sort((a,b) => sort === 'count' ? b.total-a.total : b.day.localeCompare(a.day)).map(r => [r.day, data.events[r.event], fmt(r.total)])} /> : <p className="text-sm text-muted-foreground">No recorded events in this range.</p>}</Card>}
        <p className="mt-10 text-xs text-muted-foreground">Pacific time · daily aggregate activity · blockers and privacy preferences reduce coverage.</p>
      </main></div></div>
    <CommandDialog open={open} onOpenChange={setOpen} title="Search Everyfilm stats" description="Find a view or counter"><CommandInput placeholder="Find a view or counter" /><CommandList><CommandEmpty>Nothing matches.</CommandEmpty>
      {VIEWS.map(v => <CommandItem key={v} onSelect={() => { go(v); setOpen(false) }}>{titles[v]}</CommandItem>)}
      {events.map(([k,v]) => <CommandItem key={k} onSelect={() => { navigate({ view: 'explore', action: k }); setOpen(false) }}>{v}</CommandItem>)}
    </CommandList></CommandDialog>
  </TooltipProvider></ActionsContext.Provider>
}
