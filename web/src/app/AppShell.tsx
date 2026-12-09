import type { User } from '@pageflow/shared'
import { Link, Outlet, useLocation, useNavigate, useRouter } from '@tanstack/react-router'
import { ChevronsUpDown, FileText, FlaskConical, Home, LayoutTemplate, LogOut, Menu as MenuIcon, MessageSquare, Search, Settings, X } from 'lucide-react'
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { api } from '@/api'
import { queryClient, useAction, useMe, useWorkspace } from '@/api/queries'
import { modKey } from '@/lib/keys'
import { IconButton } from '@/ui/Button'
import { Dialog } from '@/ui/Dialog'
import { Avatar, ErrorState, Kbd, Spinner } from '@/ui/Feedback'
import { Menu } from '@/ui/Popover'
import { useCommandMenu } from './CommandMenu'
import { openDevTools } from './devToolsStore'
import { Logo } from './Logo'
import css from './shell.module.css'

const UserContext = createContext<User | null>(null)
/** The signed-in member. Only valid inside signed-in screens. */
export function useUser(): User {
  const user = useContext(UserContext)
  if (!user) throw new Error('useUser needs a signed-in screen')
  return user
}

/** Everything behind sign-in. */
export function RequireUser({ children }: { children: ReactNode }) {
  const me = useMe()
  const router = useRouter()
  const signedOut = me.data === null
  // Once, not on every render: the address already changes while the sign-in screen loads.
  useEffect(() => {
    if (!signedOut) return
    const { href, pathname } = router.latestLocation
    if (pathname !== '/sign-in') void router.navigate({ to: '/sign-in', search: href === '/' ? {} : { next: href }, replace: true })
  }, [router, signedOut])
  if (me.data) return <UserContext key={me.data.id} value={me.data}>{children}</UserContext>
  return <div className={css.boot}>{me.error ? <ErrorState error={me.error} onRetry={() => void me.refetch()} /> : <Spinner label="Loading Pageflow" />}</div>
}

export function useSignOut() {
  const navigate = useNavigate()
  return useAction(api.auth.signOut, {
    onSuccess: () => {
      queryClient.clear()
      void navigate({ to: '/sign-in' })
    },
  })
}

function Sidebar({ as: Wrapper = 'div', onNavigate }: { as?: 'div' | 'header'; onNavigate?: () => void }) {
  const user = useUser()
  const workspace = useWorkspace().data
  const navigate = useNavigate()
  const commands = useCommandMenu()
  const signOut = useSignOut()
  return (
    <Wrapper className={css.sidebar}>
      <Link to="/" className={css.brand} onClick={onNavigate}>
        <Logo />
        <span className="truncate">{workspace?.name ?? 'Pageflow'}</span>
      </Link>
      <nav aria-label="Main" className={css.nav}>
        <button type="button" className={css.navButton} onClick={() => { onNavigate?.(); commands.open() }}>
          <Search size={17} aria-hidden /> Search <Kbd>{modKey} K</Kbd>
        </button>
        <Link to="/" activeOptions={{ exact: true }} onClick={onNavigate}><Home size={17} aria-hidden /> Home</Link>
        <Link to="/chat" onClick={onNavigate}><MessageSquare size={17} aria-hidden /> Chat</Link>
        <Link to="/forms" onClick={onNavigate}><FileText size={17} aria-hidden /> Forms</Link>
        <Link to="/templates" onClick={onNavigate}><LayoutTemplate size={17} aria-hidden /> Templates</Link>
      </nav>
      <div className={css.sidebarFoot}>
        <Menu
          label="Account"
          align="start"
          trigger={(props) => (
            <button type="button" {...props} className={css.navButton} style={{ minHeight: '2.75rem' }}>
              <Avatar name={user.name} />
              <span className={css.userName}><span className="truncate" style={{ display: 'block' }}>{user.name}</span><small>{user.role === 'owner' ? 'Owner' : 'Member'}</small></span>
              <ChevronsUpDown size={15} aria-hidden style={{ marginLeft: 'auto' }} />
            </button>
          )}
          items={[
            { label: 'Settings', icon: <Settings size={16} aria-hidden />, onSelect: () => { onNavigate?.(); void navigate({ to: '/settings/profile' }) } },
            ...(import.meta.env.DEV ? [{ label: 'Review tools', hint: 'Development only', icon: <FlaskConical size={16} aria-hidden />, onSelect: openDevTools }] : []),
            'separator' as const,
            { label: 'Sign out', icon: <LogOut size={16} aria-hidden />, onSelect: () => signOut.mutate() },
          ]}
        />
      </div>
    </Wrapper>
  )
}

export function AppShell() {
  const [drawer, setDrawer] = useState(false)
  const main = useRef<HTMLElement>(null)
  const { pathname } = useLocation()
  useEffect(() => {
    void main.current?.scrollTo(0, 0)
  }, [pathname])
  return (
    <div className={css.shell}>
      <a href="#main" className={css.skip}>Skip to content</a>
      <Sidebar as="header" />
      <header className={css.topbar}>
        <IconButton label="Menu" onClick={() => setDrawer(true)}><MenuIcon size={20} aria-hidden /></IconButton>
        <Link to="/" aria-label="Home"><Logo /></Link>
        <SearchButton />
      </header>
      <main id="main" ref={main} tabIndex={-1} className={css.main}>
        <Outlet />
      </main>
      <Dialog open={drawer} onClose={() => setDrawer(false)} title="Menu" hideTitle placement="left" className={css.drawer}>
        <div className={css.drawerHead}>
          <span />
          <IconButton label="Close menu" onClick={() => setDrawer(false)}><X size={20} aria-hidden /></IconButton>
        </div>
        <Sidebar onNavigate={() => setDrawer(false)} />
      </Dialog>
    </div>
  )
}

function SearchButton() {
  const commands = useCommandMenu()
  return <IconButton label="Search" onClick={commands.open}><Search size={19} aria-hidden /></IconButton>
}
