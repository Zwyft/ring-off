import { Component, type ErrorInfo, type ReactNode } from 'react'

interface Props {
  children: ReactNode
  fallback?: ReactNode
}

interface State {
  failed: boolean
}

/**
 * Stops a failed on-demand chunk (weak mobile link, or an old tab after a
 * deploy) from blanking the whole app. React caches the failed import, so a
 * full reload is the only safe retry.
 */
export default class LazyBoundary extends Component<Props, State> {
  state: State = { failed: false }

  static getDerivedStateFromError(): State {
    return { failed: true }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('A frontend part could not load:', error, info.componentStack)
  }

  render() {
    if (!this.state.failed) return this.props.children
    return this.props.fallback ?? (
      <div className="flex w-full items-center justify-center gap-2 p-4 text-xs text-muted-foreground">
        <span>Could not load this part.</span>
        <button
          type="button"
          className="underline hover:text-foreground"
          onClick={() => location.reload()}
        >
          Reload
        </button>
      </div>
    )
  }
}
