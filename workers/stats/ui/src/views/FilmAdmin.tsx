import { useEffect, useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { useTheme } from '@/app/hooks'

type Settings = { revision: number; paused: boolean; per_ip_per_utc_hour: number; maintenance: string; effective_paused: boolean }
const base = '/everyfilm/admin/'
const messages: Record<string,string> = {
  invalid: 'Check the values and try again.', not_found: 'Access or case unavailable.',
  not_in_bio: 'The owner’s bio must contain the issued code before confirmation.',
  expired: 'The code expired. Ask the owner to start a new request.',
  letterboxd_busy: 'Letterboxd is busy. Keep the current code and try again later.'
}
export function FilmAdmin() {
  useTheme()
  const [settings, setSettings] = useState<Settings>()
  const [csrf, setCsrf] = useState('')
  const [limit, setLimit] = useState('')
  const [paused, setPaused] = useState(false)
  const [action, setAction] = useState('read-status')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  function apply(s: Settings) {
    setSettings(s); setLimit(String(s.per_ip_per_utc_hour)); setPaused(s.paused)
  }
  async function reload() {
    setCsrf('')
    const res = await fetch(base + 'settings', {cache:'no-store', redirect:'error'})
    if (!res.ok || !res.headers.get('x-ef-csrf')) throw Error()
    apply(await res.json()); setCsrf(res.headers.get('x-ef-csrf')!)
  }
  useEffect(() => { document.title = 'Everyfilm administration'; void reload().catch(() => setMessage('Settings unavailable. Reload the page to sign in again.')) }, [])
  async function submit(e: FormEvent<HTMLFormElement>, target: string) {
    e.preventDefault()
    if (!settings || !csrf || busy) return
    const form = e.currentTarget
    const values = target === 'settings' ? {revision:settings.revision, paused, per_ip_per_utc_hour:Number(limit)} : Object.fromEntries(new FormData(form))
    setBusy(true); setMessage('')
    try {
      const res = await fetch(base + target, {method:target === 'settings' ? 'PATCH' : 'POST', headers:{'content-type':'application/json','x-ef-csrf':csrf}, body:JSON.stringify(values), redirect:'error', cache:'no-store'})
      if (res.status === 204) { form.reset(); setMessage(target === 'removal' ? 'Removal confirmed.' : 'Opt-in confirmed.'); return }
      const data = await res.json()
      if (target === 'settings' && res.status === 409) {
        await reload(); setMessage('Settings changed since you opened the page. Review the current values before saving again.'); return
      }
      if (!res.ok) {
        setMessage(res.status === 429 ? 'Too many attempts. Wait before trying again.' : messages[data.error] || 'Result unconfirmed. Check the current status before retrying.')
        return
      }
      if (target === 'settings') { apply(data); setMessage('Settings saved.') }
      else if (target === 'read-status') setMessage('Read status · ' + data.status.replace('_',' '))
      else setMessage(data.recorded ? 'A record exists for this case.' : 'No record exists for this case.')
    } catch { setMessage('Result unconfirmed. Reload to check current settings or look up the case before retrying.') }
    finally { setBusy(false) }
  }
  const selectStyle = 'h-9 rounded-md border border-input bg-background px-3 text-sm'
  const frozen = !csrf || busy
  return <main className="mx-auto grid max-w-3xl gap-5 p-5 md:p-8">
    <a href="/everyfilm" className="text-sm text-muted-foreground underline">Everyfilm statistics</a>
    <h1 className="text-2xl font-semibold">Site administration</h1>
    <Card><CardHeader><CardTitle>New reads</CardTitle></CardHeader><CardContent>
      {settings && <p className="mb-4 text-sm">New reads are {settings.effective_paused ? 'paused' : 'open'}. Maintenance switch is {settings.maintenance}.</p>}
      <form onSubmit={e => submit(e,'settings')}><fieldset disabled={frozen} className="grid gap-4">
        <label className="flex items-center gap-2"><input type="checkbox" checked={paused} onChange={e => setPaused(e.target.checked)}/>Pause new reads</label>
        <label>Reads per IP per UTC hour<Input type="number" min={1} max={Number.MAX_SAFE_INTEGER} step={1} value={limit} required onChange={e => setLimit(e.target.value)}/></label>
        <Button type="submit" className="w-fit">Save settings</Button>
      </fieldset></form>
    </CardContent></Card>
    <Card><CardHeader><CardTitle>Reads and privacy requests</CardTitle></CardHeader><CardContent>
      <form autoComplete="off" onSubmit={e => submit(e,action)}><fieldset disabled={frozen} className="grid gap-4">
        <label className="grid gap-1">Action<select className={selectStyle} value={action} onChange={e => {setAction(e.target.value); setMessage('')}}>
          <option value="read-status">Look up a read</option><option value="case-status">Check a verified case</option>
          <option value="removal">Confirm data removal</option><option value="opt-in">Confirm opt-in</option></select></label>
        <div key={action} className="grid gap-4">{action === 'case-status' ? <>
          <label>Case reference<Input required name="reference" maxLength={43}/></label>
          <label className="grid gap-1">Case scope<select className={selectStyle} name="scope"><option value="archive_status">Archived read</option><option value="opt_out_status">Opt-out</option></select></label>
        </> : <label>Letterboxd username<Input required name="username" maxLength={30} autoCapitalize="none" spellCheck={false}/></label>}
        {(action === 'removal' || action === 'opt-in') && <label>Code from the owner’s Letterboxd bio<Input required type="password" name="code" maxLength={18}/></label>}</div>
        <Button type="submit" className="w-fit" variant={action === 'removal' ? 'destructive' : 'default'}>{action === 'removal' ? 'Confirm removal' : action === 'opt-in' ? 'Confirm opt-in' : 'Check status'}</Button>
      </fieldset></form>
    </CardContent></Card>
    <p role="status" aria-live="polite">{busy ? 'Working…' : message}</p>
  </main>
}
