import { Outlet, useLocation, type LinkProps } from '@tanstack/react-router'
import { Page, TabNav } from '@/app/Page'

const tabs = [
  { label: 'Profile', link: { to: '/settings/profile' } },
  { label: 'Connections', link: { to: '/settings/connections' } },
  { label: 'Members', link: { to: '/settings/members' } },
  { label: 'AI', link: { to: '/settings/ai' } },
  { label: 'Workspace', link: { to: '/settings/workspace' } },
] satisfies { label: string; link: LinkProps }[]

export default function SettingsLayout() {
  const { pathname } = useLocation()
  const current = tabs.find((tab) => pathname.startsWith(tab.link.to))
  return (
    <Page title={current ? `${current.label} settings` : 'Settings'} heading={<h1>Settings</h1>} width="narrow" tabs={<TabNav label="Settings" items={tabs} />}>
      <Outlet />
    </Page>
  )
}
