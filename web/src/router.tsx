import type { SetupStep } from '@pageflow/shared'
import { createRootRoute, createRoute, createRouter, lazyRouteComponent, Outlet, redirect, type ErrorComponentProps } from '@tanstack/react-router'
import { lazy, Suspense } from 'react'
import { useLiveUpdates } from './api/queries'
import { AppShell, RequireUser } from './app/AppShell'
import { CommandMenuProvider } from './app/CommandMenu'
import { NotFound } from './app/NotFound'
import { Button } from './ui/Button'
import { EmptyState, Spinner } from './ui/Feedback'

const DevTools = import.meta.env.DEV ? lazy(() => import('./app/DevTools')) : null

/**
 * Routes turn URL parts into props. Screens in `features/` never read route ids,
 * so they can move without edits. Screens with props use `lazy`; `lazyRouteComponent`
 * only suspends correctly when the router renders it directly.
 */
const STEPS: SetupStep[] = ['brief', 'template', 'review']
const text = (value: unknown) => (typeof value === 'string' && value !== '' ? value : undefined)

function Root() {
  useLiveUpdates()
  return (
    <CommandMenuProvider>
      <Outlet />
      {DevTools && (
        <Suspense>
          <DevTools />
        </Suspense>
      )}
    </CommandMenuProvider>
  )
}
const Pending = () => (
  <div style={{ display: 'grid', placeItems: 'center', minHeight: '60dvh' }}>
    <Spinner label="Loading" />
  </div>
)
const Broken = ({ error }: ErrorComponentProps) => (
  <div role="alert" style={{ display: 'grid', placeItems: 'center', minHeight: '60dvh' }}>
    <EmptyState title="This screen stopped working" action={<Button onClick={() => location.reload()}>Reload</Button>}>
      {import.meta.env.DEV && error instanceof Error ? error.message : 'Your work is saved. Reload to continue.'}
    </EmptyState>
  </div>
)

const root = createRootRoute({ component: Root, notFoundComponent: () => <NotFound /> })

// ── Without sign-in ───────────────────────────────────────────────────────
const SignIn = lazy(() => import('./features/auth/SignInPage'))
const signIn = createRoute({
  getParentRoute: () => root,
  path: '/sign-in',
  // Only paths inside the app: `//host` and `/\host` would leave it.
  validateSearch: (s: Record<string, unknown>): { next?: string } => {
    const next = text(s['next'])
    return next && /^\/(?![/\\])/.test(next) ? { next } : {}
  },
  component: () => <SignIn next={signIn.useSearch().next ?? '/'} />,
})
const forgotPassword = createRoute({ getParentRoute: () => root, path: '/forgot-password', component: lazyRouteComponent(() => import('./features/auth/ForgotPasswordPage')) })
const ResetPassword = lazy(() => import('./features/auth/ResetPasswordPage'))
const resetPassword = createRoute({ getParentRoute: () => root, path: '/reset-password/$token', component: () => <ResetPassword token={resetPassword.useParams().token} /> })
const AcceptInvite = lazy(() => import('./features/auth/AcceptInvitePage'))
const invite = createRoute({ getParentRoute: () => root, path: '/invite/$token', component: () => <AcceptInvite token={invite.useParams().token} /> })
const PublicForm = lazy(() => import('./features/forms/PublicFormPage'))
const publicForm = createRoute({ getParentRoute: () => root, path: '/f/$publicId', component: () => <PublicForm publicId={publicForm.useParams().publicId} /> })
// The real pages live on their own hosts. Here each host is a path.
const PublishedPage = lazy(() => import('./features/publishing/PublishedPage'))
const publicPage = createRoute({ getParentRoute: () => root, path: '/p/$slug', component: () => <PublishedPage slug={publicPage.useParams().slug} host="public" share={undefined} /> })
const privatePage = createRoute({
  getParentRoute: () => root,
  path: '/private/$slug',
  validateSearch: (s: Record<string, unknown>): { share?: string } => {
    const share = text(s['share'])
    return share ? { share } : {}
  },
  component: () => <PublishedPage slug={privatePage.useParams().slug} host="private" share={privatePage.useSearch().share} />,
})

// ── Signed in ─────────────────────────────────────────────────────────────
const member = createRoute({ getParentRoute: () => root, id: 'member', component: () => <RequireUser><Outlet /></RequireUser> })

// Full screen, without the sidebar.
const Setup = lazy(() => import('./features/setup/SetupPage'))
const setup = createRoute({ getParentRoute: () => member, 
  path: '/projects/$projectId/setup',
  /** The step is part of the address, so Back returns to the previous one. */
  validateSearch: (s: Record<string, unknown>): { step?: SetupStep } => {
    const step = STEPS.find((known) => known === s['step'])
    return step ? { step } : {}
  },
  component: () => { const { projectId } = setup.useParams(); return <Setup key={projectId} projectId={projectId} step={setup.useSearch().step ?? null} /> },
})
const Builder = lazy(() => import('./features/builder/BuilderPage'))
const builder = createRoute({ getParentRoute: () => member, path: '/projects/$projectId', component: () => { const { projectId } = builder.useParams(); return <Builder key={projectId} projectId={projectId} /> } })
const TemplateEditor = lazy(() => import('./features/templates/TemplateEditorPage'))
const templateEditor = createRoute({
  getParentRoute: () => member,
  path: '/templates/$templateId/edit',
  /** With a project, saving creates a version only that project uses. */
  validateSearch: (s: Record<string, unknown>): { project?: string } => {
    const project = text(s['project'])
    return project ? { project } : {}
  },
  component: () => { const { templateId } = templateEditor.useParams(); const { project } = templateEditor.useSearch(); return <TemplateEditor key={`${templateId}-${project}`} templateId={templateId} projectId={project ?? null} /> },
})

// Inside the shell.
const shell = createRoute({ getParentRoute: () => member, id: 'shell', component: AppShell, notFoundComponent: () => <NotFound as="div" /> })
const home = createRoute({ getParentRoute: () => shell, path: '/', component: lazyRouteComponent(() => import('./features/dashboard/DashboardPage')) })
const forms = createRoute({ getParentRoute: () => shell, path: '/forms', component: lazyRouteComponent(() => import('./features/forms/FormsPage')) })
const FormEditor = lazy(() => import('./features/forms/FormEditorPage'))
const formEditor = createRoute({ getParentRoute: () => shell, path: '/forms/$formId', component: () => { const { formId } = formEditor.useParams(); return <FormEditor key={formId} formId={formId} /> } })
const Responses = lazy(() => import('./features/forms/ResponsesPage'))
const responses = createRoute({ getParentRoute: () => shell, path: '/forms/$formId/responses', component: () => { const { formId } = responses.useParams(); return <Responses key={formId} formId={formId} /> } })
const Response = lazy(() => import('./features/forms/ResponsePage'))
const response = createRoute({ getParentRoute: () => shell, path: '/responses/$submissionId', component: () => { const { submissionId } = response.useParams(); return <Response key={submissionId} submissionId={submissionId} /> } })
const templates = createRoute({ getParentRoute: () => shell, path: '/templates', component: lazyRouteComponent(() => import('./features/templates/TemplatesPage')) })
const Template = lazy(() => import('./features/templates/TemplatePage'))
const template = createRoute({ getParentRoute: () => shell, path: '/templates/$templateId', component: () => { const { templateId } = template.useParams(); return <Template key={templateId} templateId={templateId} /> } })
const Chat = lazy(() => import('./features/chat/ChatPage'))
const chat = createRoute({ getParentRoute: () => shell, path: '/chat', component: () => <Chat key="new" threadId={null} /> })
const chatThread = createRoute({ getParentRoute: () => shell, path: '/chat/$threadId', component: () => { const { threadId } = chatThread.useParams(); return <Chat key={threadId} threadId={threadId} /> } })
const settings = createRoute({ getParentRoute: () => shell, path: '/settings', component: lazyRouteComponent(() => import('./features/settings/SettingsLayout')) })
const settingsIndex = createRoute({ getParentRoute: () => settings, path: '/', beforeLoad: () => { throw redirect({ to: '/settings/profile', replace: true }) } })
const profile = createRoute({ getParentRoute: () => settings, path: '/profile', component: lazyRouteComponent(() => import('./features/settings/ProfilePage')) })
const members = createRoute({ getParentRoute: () => settings, path: '/members', component: lazyRouteComponent(() => import('./features/settings/MembersPage')) })
const ai = createRoute({ getParentRoute: () => settings, path: '/ai', component: lazyRouteComponent(() => import('./features/settings/AiPage')) })
const workspace = createRoute({ getParentRoute: () => settings, path: '/workspace', component: lazyRouteComponent(() => import('./features/settings/WorkspacePage')) })

export const router = createRouter({
  routeTree: root.addChildren([
    signIn,
    forgotPassword,
    resetPassword,
    invite,
    publicForm,
    publicPage,
    privatePage,
    member.addChildren([
      setup,
      builder,
      templateEditor,
      shell.addChildren([home, forms, formEditor, responses, response, templates, template, chat, chatThread, settings.addChildren([settingsIndex, profile, members, ai, workspace])]),
    ]),
  ]),
  defaultPreload: 'intent',
  defaultPendingComponent: Pending,
  defaultErrorComponent: Broken,
  defaultNotFoundComponent: () => <NotFound />,
})

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}
