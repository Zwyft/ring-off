import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Activity, KeyRound, RefreshCw, ShieldAlert, ShieldCheck, type LucideIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { api } from '@/lib/api'
import { RING_STATUS, type StatusTone } from '@/lib/ringStatus'
import type { HealthStatus } from '@/types'

interface View {
  icon: LucideIcon
  badge: string
  tone: StatusTone
  detail: string
  action?: ReactNode
}

interface Props {
  onOpenSettings: () => void
}

const ICON_CLASS: Record<StatusTone, string> = {
  success: 'bg-emerald-500/10 text-emerald-400',
  warning: 'bg-amber-500/10 text-amber-400',
  destructive: 'bg-destructive/10 text-destructive',
  muted: 'bg-muted/50 text-muted-foreground',
}

function view(icon: LucideIcon, tone: StatusTone, badge: string, detail: string, action?: ReactNode): View {
  return { icon, tone, badge, detail, action }
}

function unavailable(icon: LucideIcon, detail = 'Could not read the health status.'): View {
  return view(icon, 'warning', 'Unavailable', detail)
}

function httpsView(https: HealthStatus['https']): View {
  if (https.status === 'off') {
    return view(ShieldAlert, 'muted', 'Off', 'HTTPS is not active. Two-way talk needs HTTPS.')
  }
  if (https.status === 'error') {
    return view(ShieldAlert, 'warning', 'Unavailable', https.error || 'Could not read the certificate expiry date.')
  }
  if (https.status === 'expired') {
    return view(ShieldAlert, 'destructive', 'Expired',
      `Expired on ${formatDate(https.expires_at)} UTC. Renew it, then restart Caddy.`)
  }
  const days = https.days_left ?? 0
  const expiry = `Expires ${formatDate(https.expires_at)} UTC · ${days === 1 ? '1 day' : `${days} days`} left`
  if (https.status === 'expiring') {
    return view(ShieldAlert, 'warning', 'Expires soon', `${expiry}. Renew it soon.`)
  }
  return view(ShieldCheck, 'success', 'Valid', expiry)
}

function ringView(signedIn: boolean, onOpenSettings: () => void): View {
  const status = RING_STATUS[signedIn ? 'signed_in' : 'not_signed_in']
  return view(KeyRound, status.tone, status.label, status.detail, signedIn ? undefined : (
    <Button size="sm" variant="outline" className="mt-2 h-7 text-xs" onClick={onOpenSettings}>
      Open settings
    </Button>
  ))
}

export default function HealthCard({ onOpenSettings }: Props) {
  const [health, setHealth] = useState<HealthStatus | null>(null)
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      setHealth(await api.get<HealthStatus>('/api/health'))
    } catch {
      setHealth(null)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
    const timer = setInterval(load, 5 * 60 * 1000)
    return () => clearInterval(timer)
  }, [load])

  const https = health ? httpsView(health.https) : unavailable(ShieldAlert)
  const ring = health
    ? ringView(health.ring.signed_in, onOpenSettings)
    : unavailable(KeyRound, RING_STATUS.unavailable.detail)
  const initialLoading = loading && !health

  return (
    <section className="mb-4 overflow-hidden rounded-xl border border-border bg-card" aria-label="System health">
      <div className="flex items-center justify-between border-b border-border px-4 py-2.5">
        <div className="flex items-center gap-2">
          <Activity className="h-3.5 w-3.5 text-muted-foreground" />
          <h2 className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">System health</h2>
        </div>
        <Button
          size="icon"
          variant="ghost"
          className="h-7 w-7"
          onClick={load}
          disabled={loading}
          title="Refresh health"
          aria-label="Refresh health"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
        </Button>
      </div>

      <div className="grid sm:grid-cols-2">
        <HealthItem label="HTTPS certificate" view={https} loading={initialLoading} />
        <HealthItem
          label="Ring sign-in"
          view={ring}
          loading={initialLoading}
          className="border-t border-border sm:border-l sm:border-t-0"
        />
      </div>
    </section>
  )
}

function HealthItem({ label, view, loading, className = '' }: {
  label: string
  view: View
  loading: boolean
  className?: string
}) {
  const Icon = view.icon
  return (
    <div className={`flex items-start gap-3 p-4 ${className}`}>
      <div className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${ICON_CLASS[view.tone]}`}>
        <Icon className="h-4 w-4" />
      </div>
      <div className="min-w-0 flex-1">
        {loading ? (
          <div className="space-y-1.5">
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-3 w-48 max-w-full" />
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm font-medium">{label}</p>
              <Badge variant={view.tone}>{view.badge}</Badge>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">{view.detail}</p>
            {view.action}
          </>
        )}
      </div>
    </div>
  )
}

function formatDate(iso: string | null): string {
  if (!iso) return 'unknown date'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return 'unknown date'
  return date.toLocaleDateString(undefined, {
    day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
  })
}
