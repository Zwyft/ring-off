import { Suspense, lazy, useEffect, useState } from 'react'
import { api } from '@/lib/api'
import LazyBoundary from '@/components/LazyBoundary'
import type { AppStatus, SetupState } from '@/types'

// Each screen is a separate chunk, so a phone only downloads the screen it
// needs. The setup wizard and the dashboard (and its 3D light preview) are not
// part of the first download.
const AppLogin = lazy(() => import('@/components/AppLogin'))
const SetupWizard = lazy(() => import('@/components/SetupWizard'))
const Dashboard = lazy(() => import('@/components/Dashboard'))

export default function App() {
  const [appStatus, setAppStatus] = useState<AppStatus | null>(null)
  const [setup, setSetup] = useState<SetupState | null>(null)

  useEffect(() => {
    api.get<AppStatus>('/api/app/status')
      .then(setAppStatus)
      .catch(() => setAppStatus({ auth_required: false, authenticated: true }))
  }, [])

  useEffect(() => {
    if (!appStatus?.authenticated) return
    api.get<SetupState>('/api/setup/state').then(setSetup).catch(console.error)
  }, [appStatus?.authenticated])

  // Waiting for initial auth check
  if (!appStatus) return null

  let view

  if (appStatus.auth_required && !appStatus.authenticated) {
    // App password required but not authenticated
    view = (
      <AppLogin
        onSuccess={() => setAppStatus({ ...appStatus, authenticated: true })}
      />
    )
  } else if (!setup) {
    // Waiting for setup status
    view = null
  } else if (!setup.complete) {
    // First run, or the user asked to run setup again. Installs that were already
    // working before the wizard existed are adopted on startup, so they land
    // straight on the dashboard.
    view = (
      <SetupWizard
        ringAlreadyAuthenticated={setup.ring_authenticated}
        onFinished={() => setSetup({ ...setup, complete: true })}
      />
    )
  } else {
    view = <Dashboard />
  }

  return (
    <LazyBoundary>
      <Suspense fallback={null}>{view}</Suspense>
    </LazyBoundary>
  )
}
