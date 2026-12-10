import type { ErrorComponentProps } from '@tanstack/react-router'
import { createElement, use, useCallback, useEffect, useRef, useState, type ComponentType } from 'react'
import { api } from '@/api'
import { onReconnect } from '@/lib/reconnect'
import { Button } from '@/ui/Button'
import { EmptyState, Spinner } from '@/ui/Feedback'

/** The code of a screen couldn't be downloaded. */
class ScreenError extends Error {
  constructor(
    cause: unknown,
    /** Downloads it again. Rejects when that fails too. */
    readonly again: () => Promise<unknown>,
  ) {
    super('This screen couldn’t be loaded.', { cause })
  }
}

/** A screen whose code is downloaded when it's first opened. Unlike React's `lazy`, a failed download can be tried again. */
export function screen<P extends object>(load: () => Promise<{ default: ComponentType<P> }>) {
  let code: Promise<ComponentType<P>> | null = null
  const start = () =>
    (code ??= load().then(
      (module) => module.default,
      (cause: unknown) => {
        throw new ScreenError(cause, () => {
          code = null
          return start()
        })
      },
    ))
  const Screen = (props: P) => {
    return createElement(use(start()), props)
  }
  /** Called by the router, for example when the pointer is on a link. Opening the screen starts over if this fails. */
  const preload = async () => {
    const mine = start()
    await mine.catch(() => {
      if (code === mine) code = null
    })
  }
  return Object.assign(Screen, { preload })
}

const RETRY_MS = 5000

/** Shown instead of a screen that failed. */
export function Broken({ error, reset }: Pick<ErrorComponentProps, 'error' | 'reset'>) {
  return (
    <div role="alert" style={{ display: 'grid', placeItems: 'center', minHeight: '60dvh' }}>
      {error instanceof ScreenError ? (
        <NotDownloaded error={error} onLoaded={reset} />
      ) : (
        <EmptyState title="This screen stopped working" action={<Button onClick={() => location.reload()}>Reload</Button>}>
          {import.meta.env.DEV && error instanceof Error ? error.message : 'Reload to continue. Everything that was already saved is safe.'}
        </EmptyState>
      )}
    </div>
  )
}

function NotDownloaded({ error, onLoaded }: { error: ScreenError; onLoaded: () => void }) {
  const [state, setState] = useState<'checking' | 'unreachable' | 'outdated'>('checking')
  const [trying, setTrying] = useState(false)
  const running = useRef(false)
  const attempt = useCallback(async () => {
    if (running.current) return
    running.current = true
    try {
      await api.auth.methods()
      // The server answers. If it still doesn't have this file, it runs a newer version with other files.
      await error.again().then(onLoaded, () => setState('outdated'))
    } catch {
      setState('unreachable')
    } finally {
      running.current = false
      setTrying(false)
    }
  }, [error, onLoaded])
  useEffect(() => {
    const timer = setTimeout(() => void attempt())
    return () => clearTimeout(timer)
  }, [attempt])
  useEffect(() => {
    if (state !== 'unreachable') return
    const timer = setInterval(() => void attempt(), RETRY_MS)
    const stop = onReconnect(() => void attempt())
    return () => {
      clearInterval(timer)
      stop()
    }
  }, [state, attempt])
  if (state === 'checking') return <Spinner label="Loading" />
  if (state === 'outdated')
    return (
      <EmptyState title="Reload to open this screen" action={<Button onClick={() => location.reload()}>Reload</Button>}>
        Pageflow was probably updated while you had it open.
      </EmptyState>
    )
  return (
    <EmptyState title="Couldn’t reach the server" action={<Button loading={trying} onClick={() => { setTrying(true); void attempt() }}>Try again</Button>}>
      This screen opens by itself when the server is back.
    </EmptyState>
  )
}
