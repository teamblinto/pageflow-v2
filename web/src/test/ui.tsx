import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render } from '@testing-library/react'
import type { ReactNode } from 'react'
import { api } from '@/api'
import { ConfirmProvider } from '@/ui/Dialog'
import { ToastProvider } from '@/ui/Toast'

/** Adds what jsdom doesn't have. Tests only need to know what is open. */
const stub = (target: object, methods: Record<string, unknown>) => {
  for (const [name, value] of Object.entries(methods)) Object.defineProperty(target, name, { value, configurable: true, writable: true })
}
/** Opens and closes a popover at once. The browser also does it on Escape and on a click outside. */
const toggle = (newState: 'open' | 'closed') =>
  function (this: HTMLElement) {
    // jsdom hides popovers but doesn't know an open one.
    this.style.display = newState === 'open' ? 'block' : ''
    this.dispatchEvent(Object.assign(new Event('toggle'), { newState }))
  }
const open = (value: boolean) =>
  function (this: HTMLDialogElement) {
    this.open = value
  }
stub(HTMLDialogElement.prototype, { showModal: open(true), close: open(false) })
stub(HTMLElement.prototype, { showPopover: toggle('open'), hidePopover: toggle('closed') })
stub(Element.prototype, { scrollIntoView: () => undefined })
stub(window, { scrollTo: () => undefined, matchMedia: (media: string) => Object.assign(new EventTarget(), { media, matches: false }) })

/** Does something and lets what it started settle. */
export const settle = (action: () => void) =>
  act(async () => {
    action()
    await Promise.resolve()
  })

/** Renders part of the app with what `App` puts around every screen. */
export function renderApp(ui: ReactNode, client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <ToastProvider>
        <ConfirmProvider>{children}</ConfirmProvider>
      </ToastProvider>
    </QueryClientProvider>
  )
  return render(ui, { wrapper })
}

export const signIn = () => api.auth.signIn({ email: 'maya@fieldnote.example', password: 'pageflow' })
