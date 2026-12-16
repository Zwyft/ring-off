import { useId, type ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'

export const INPUT_CLASS = 'h-10 rounded-lg border-border bg-background/60 px-3 text-sm shadow-none placeholder:text-foreground/35 focus-visible:bg-background'
export const SELECT_CLASS = 'flex h-10 w-full rounded-lg border border-border bg-background/60 px-3 py-1 text-sm shadow-none transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
export const OUTLINE_BUTTON_CLASS = 'h-9 border-border bg-background/40 hover:bg-accent/60 hover:text-foreground'

export type IconTone = 'primary' | 'success' | 'warning' | 'destructive' | 'muted'
export type NoticeTone = 'success' | 'error' | 'warning' | 'muted'

const ICON_TONE_CLASSES: Record<IconTone, string> = {
  primary: 'border-primary/25 bg-primary/10 text-primary',
  success: 'border-emerald-500/25 bg-emerald-500/10 text-emerald-400',
  warning: 'border-amber-500/25 bg-amber-500/10 text-amber-400',
  destructive: 'border-destructive/25 bg-destructive/10 text-destructive',
  muted: 'border-border/80 bg-accent/40 text-foreground/65',
}

const NOTICE_TONE_CLASSES: Record<NoticeTone, string> = {
  success: 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300',
  error: 'border-destructive/25 bg-destructive/10 text-destructive',
  warning: 'border-amber-500/25 bg-amber-500/10 text-amber-300',
  muted: 'border-border/80 bg-background/50 text-foreground/65',
}

export function IconTile({ icon: Icon, tone = 'muted', className }: {
  icon: LucideIcon
  tone?: IconTone
  className?: string
}) {
  return (
    <span className={cn(
      'flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border',
      ICON_TONE_CLASSES[tone],
      className,
    )}>
      <Icon className="h-4 w-4" />
    </span>
  )
}

export function Notice({ tone, children, className }: {
  tone: NoticeTone
  children: ReactNode
  className?: string
}) {
  return (
    <div
      role={tone === 'error' ? 'alert' : undefined}
      className={cn(
        'rounded-lg border px-3 py-2.5 text-xs leading-relaxed',
        NOTICE_TONE_CLASSES[tone],
        className,
      )}
    >
      {children}
    </div>
  )
}

export function Section({ icon: Icon, title, description, children }: {
  icon: LucideIcon
  title: string
  description?: string
  children: ReactNode
}) {
  return (
    <section className="space-y-3">
      <div className="flex items-start gap-3">
        <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border/80 bg-background/50 text-foreground/65">
          <Icon className="h-4 w-4" />
        </div>
        <div className="min-w-0">
          <h3 className="text-sm font-semibold tracking-tight text-foreground">{title}</h3>
          {description && (
            <p className="mt-1 text-xs leading-relaxed text-foreground/65">{description}</p>
          )}
        </div>
      </div>
      <div>{children}</div>
    </section>
  )
}

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn('rounded-xl border border-border/90 bg-background/45 shadow-sm', className)}>
      {children}
    </div>
  )
}

export function Field({ label, htmlFor, hint, children }: {
  label: ReactNode
  htmlFor: string
  hint?: ReactNode
  children: ReactNode
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={htmlFor} className="text-xs font-medium leading-snug text-foreground/85">
        {label}
      </Label>
      {children}
      {hint && <div className="text-xs leading-relaxed text-foreground/65">{hint}</div>}
    </div>
  )
}

export function ToggleRow({ title, description, checked, onCheckedChange }: {
  title: string
  description: string
  checked: boolean
  onCheckedChange: (value: boolean) => void
}) {
  const id = useId()
  const descriptionId = `${id}-description`
  return (
    <div className="flex items-start justify-between gap-4 px-4 py-3.5">
      <div className="min-w-0 flex-1">
        <Label htmlFor={id} className="block text-sm font-medium leading-snug text-foreground">
          {title}
        </Label>
        <p id={descriptionId} className="mt-1 text-xs leading-relaxed text-foreground/65">
          {description}
        </p>
      </div>
      <Switch
        id={id}
        aria-describedby={descriptionId}
        checked={checked}
        onCheckedChange={onCheckedChange}
        className="mt-0.5"
      />
    </div>
  )
}
