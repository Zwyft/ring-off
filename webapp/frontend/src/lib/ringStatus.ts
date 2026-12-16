export type StatusTone = 'success' | 'warning' | 'destructive' | 'muted'

export type RingState = 'checking' | 'signed_in' | 'not_signed_in' | 'unavailable'

export const RING_STATUS: Record<RingState, {
  label: string
  tone: StatusTone
  detail: string
}> = {
  checking: { label: 'Checking…', tone: 'muted', detail: 'Checking Ring sign-in.' },
  signed_in: { label: 'Signed in', tone: 'success', detail: 'Ring token is saved for ring-mqtt.' },
  not_signed_in: { label: 'Not signed in', tone: 'destructive', detail: 'No Ring token found. Sign in to Ring again.' },
  unavailable: { label: 'Unavailable', tone: 'warning', detail: 'Could not check Ring sign-in.' },
}
