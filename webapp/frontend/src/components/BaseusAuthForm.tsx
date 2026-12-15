import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { api } from '@/lib/api'

interface Props {
  onSuccess: (cameras: string[], bridge: string) => void
  onSkip?: () => void
}

// Must match AUTH_HOSTS in baseus_cloud.py — the server rejects anything else.
const REGIONS = [
  { value: 'US', label: 'United States' },
  { value: 'EU', label: 'Europe' },
  { value: 'AU', label: 'Australia' },
]

/** Baseus account sign-in, used by the setup wizard. */
export default function BaseusAuthForm({ onSuccess, onSkip }: Props) {
  const [account, setAccount] = useState('')
  const [password, setPassword] = useState('')
  const [region, setRegion] = useState('US')
  const [accepted, setAccepted] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setLoading(true)
    setError('')
    try {
      const res = await api.post<{ success: boolean; cameras: string[]; bridge: string }>(
        '/api/baseus/login',
        { account, password, region, accept_terms: accepted },
      )
      onSuccess(res.cameras ?? [], res.bridge ?? '')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Login failed')
    } finally {
      setLoading(false)
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="baseus-account">Email</Label>
        <Input id="baseus-account" type="email" placeholder="you@example.com" value={account}
          onChange={e => setAccount(e.target.value)} required autoFocus />
      </div>

      <div className="space-y-2">
        <Label htmlFor="baseus-password">Password</Label>
        <Input id="baseus-password" type="password" placeholder="••••••••" value={password}
          onChange={e => setPassword(e.target.value)} required />
      </div>

      <div className="space-y-2">
        <Label htmlFor="baseus-region">Region</Label>
        <select
          id="baseus-region"
          value={region}
          onChange={e => setRegion(e.target.value)}
          className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
        >
          {REGIONS.map(r => (
            <option key={r.value} value={r.value}>{r.label}</option>
          ))}
        </select>
        <p className="text-xs text-muted-foreground">
          The region you chose in the Baseus Security app.
        </p>
      </div>

      <label className="flex items-start gap-3 rounded-lg border border-input p-3 text-sm">
        <input
          type="checkbox"
          checked={accepted}
          onChange={e => setAccepted(e.target.checked)}
          className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
        />
        <span>
          I accept the terms of use. The email and password are kept on this
          server so the camera bridge can sign in.
        </span>
      </label>

      {error && (
        <p className="text-sm text-destructive bg-destructive/10 rounded-md px-3 py-2">{error}</p>
      )}

      <Button type="submit" className="w-full" disabled={loading || !accepted || !account || !password}>
        {loading && <Loader2 className="h-4 w-4 animate-spin" />}
        {loading ? 'Signing in…' : 'Sign In'}
      </Button>

      {onSkip && (
        <Button type="button" variant="ghost" className="w-full text-muted-foreground" onClick={onSkip}>
          Skip for now
        </Button>
      )}
    </form>
  )
}
