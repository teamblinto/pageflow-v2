import type { SetupStep } from '@pageflow/shared'
import { createRootRoute, createRoute, createRouter, Outlet, redirect } from '@tanstack/react-router'
import { useLiveUpdates } from './api/queries'
import { AppShell, RequireUser } from './app/AppShell'
import { CommandMenuProvider } from './app/CommandMenu'
import { NotFound } from './app/NotFound'
import { Broken, screen } from './app/screen'
import { safeNext } from './features/auth/next'
import { Spinner } from './ui/Feedback'

/**
 * Routes turn URL parts into props. Screens in `features/` never read route ids,
 * so they can move without edits.
 */
const STEPS: SetupStep[] = ['brief', 'template', 'review']
const text = (value: unknown) => (typeof value === 'string' && value !== '' ? value : undefined)

function Root() {
  useLiveUpdates()
  return (
    <CommandMenuProvider>
      <Outlet />
    </CommandMenuProvider>
  )
}
const Pending = () => (
  <div style={{ display: 'grid', placeItems: 'center', minHeight: '60dvh' }}>
    <Spinner label="Loading" />
  </div>
)

const root = createRootRoute({ component: Root, notFoundComponent: () => <NotFound /> })

// ── Without sign-in ───────────────────────────────────────────────────────
const SignIn = screen(() => import('./features/auth/SignInPage'))
const signIn = createRoute({
  getParentRoute: () => root,
  path: '/sign-in',
  validateSearch: (s: Record<string, unknown>): { next?: string; error?: string } => {
    const next = safeNext(text(s['next']))
    const error = text(s['error'])
    return { ...(next ? { next } : {}), ...(error ? { error } : {}) }
  },
  component: () => { const { next, error } = signIn.useSearch(); return <SignIn next={next ?? '/'} problem={error ?? null} /> },
})
const forgotPassword = createRoute({ getParentRoute: () => root, path: '/forgot-password', component: screen(() => import('./features/auth/ForgotPasswordPage')) })
const ResetPassword = screen(() => import('./features/auth/ResetPasswordPage'))
const resetPassword = createRoute({ getParentRoute: () => root, path: '/reset-password/$token', component: () => <ResetPassword token={resetPassword.useParams().token} /> })
const AcceptInvite = screen(() => import('./features/auth/AcceptInvitePage'))
const invite = createRoute({
  getParentRoute: () => root,
  path: '/invite/$token',
  validateSearch: (s: Record<string, unknown>): { error?: string } => {
    const error = text(s['error'])
    return error ? { error } : {}
  },
  component: () => <AcceptInvite token={invite.useParams().token} problem={invite.useSearch().error ?? null} />,
})
const OwnerSetup = screen(() => import('./features/auth/OwnerSetupPage'))
const ownerSetup = createRoute({ getParentRoute: () => root, path: '/setup/$token', component: () => <OwnerSetup token={ownerSetup.useParams().token} /> })
const PublicForm = screen(() => import('./features/forms/PublicFormPage'))
const publicForm = createRoute({ getParentRoute: () => root, path: '/f/$publicId', component: () => <PublicForm publicId={publicForm.useParams().publicId} /> })

// ── Signed in ─────────────────────────────────────────────────────────────
const member = createRoute({ getParentRoute: () => root, id: 'member', component: () => <RequireUser><Outlet /></RequireUser> })

// Full screen, without the sidebar.
const Setup = screen(() => import('./features/setup/SetupPage'))
const setup = createRoute({ getParentRoute: () => member, 
  path: '/projects/$projectId/setup',
  /** The step is part of the address, so Back returns to the previous one. */
  validateSearch: (s: Record<string, unknown>): { step?: SetupStep } => {
    const step = STEPS.find((known) => known === s['step'])
    return step ? { step } : {}
  },
  component: () => { const { projectId } = setup.useParams(); return <Setup key={projectId} projectId={projectId} step={setup.useSearch().step ?? null} /> },
})
const Builder = screen(() => import('./features/builder/BuilderPage'))
const builder = createRoute({ getParentRoute: () => member, path: '/projects/$projectId', component: () => { const { projectId } = builder.useParams(); return <Builder key={projectId} projectId={projectId} /> } })
const TemplateEditor = screen(() => import('./features/templates/TemplateEditorPage'))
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
const home = createRoute({ getParentRoute: () => shell, path: '/', component: screen(() => import('./features/dashboard/DashboardPage')) })
const forms = createRoute({ getParentRoute: () => shell, path: '/forms', component: screen(() => import('./features/forms/FormsPage')) })
const FormEditor = screen(() => import('./features/forms/FormEditorPage'))
const formEditor = createRoute({ getParentRoute: () => shell, path: '/forms/$formId', component: () => { const { formId } = formEditor.useParams(); return <FormEditor key={formId} formId={formId} /> } })
const Responses = screen(() => import('./features/forms/ResponsesPage'))
const responses = createRoute({ getParentRoute: () => shell, path: '/forms/$formId/responses', component: () => { const { formId } = responses.useParams(); return <Responses key={formId} formId={formId} /> } })
const Response = screen(() => import('./features/forms/ResponsePage'))
const response = createRoute({ getParentRoute: () => shell, path: '/responses/$submissionId', component: () => { const { submissionId } = response.useParams(); return <Response key={submissionId} submissionId={submissionId} /> } })
const templates = createRoute({ getParentRoute: () => shell, path: '/templates', component: screen(() => import('./features/templates/TemplatesPage')) })
const Template = screen(() => import('./features/templates/TemplatePage'))
const template = createRoute({ getParentRoute: () => shell, path: '/templates/$templateId', component: () => { const { templateId } = template.useParams(); return <Template key={templateId} templateId={templateId} /> } })
const Chat = screen(() => import('./features/chat/ChatPage'))
const chat = createRoute({ getParentRoute: () => shell, path: '/chat', component: () => <Chat key="new" threadId={null} /> })
const chatThread = createRoute({ getParentRoute: () => shell, path: '/chat/$threadId', component: () => { const { threadId } = chatThread.useParams(); return <Chat key={threadId} threadId={threadId} /> } })
const settings = createRoute({ getParentRoute: () => shell, path: '/settings', component: screen(() => import('./features/settings/SettingsLayout')) })
const settingsIndex = createRoute({ getParentRoute: () => settings, path: '/', beforeLoad: () => { throw redirect({ to: '/settings/profile', replace: true }) } })
const profile = createRoute({ getParentRoute: () => settings, path: '/profile', component: screen(() => import('./features/settings/ProfilePage')) })
const connections = createRoute({ getParentRoute: () => settings, path: '/connections', component: screen(() => import('./features/settings/ConnectionsPage')) })
const members = createRoute({ getParentRoute: () => settings, path: '/members', component: screen(() => import('./features/settings/MembersPage')) })
const ai = createRoute({ getParentRoute: () => settings, path: '/ai', component: screen(() => import('./features/settings/AiPage')) })
const Roadmap = screen(() => import('./features/settings/roadmap/RoadmapPage'))
const roadmap = createRoute({
  getParentRoute: () => settings,
  path: '/roadmap',
  /** The list is the default, so it isn't in the address. */
  validateSearch: (s: Record<string, unknown>): { view?: 'board' } => (s['view'] === 'board' ? { view: 'board' } : {}),
  component: () => <Roadmap view={roadmap.useSearch().view ?? 'list'} />,
})
const workspace = createRoute({ getParentRoute: () => settings, path: '/workspace', component: screen(() => import('./features/settings/WorkspacePage')) })

export const router = createRouter({
  routeTree: root.addChildren([
    signIn,
    forgotPassword,
    resetPassword,
    invite,
    ownerSetup,
    publicForm,
    member.addChildren([
      setup,
      builder,
      templateEditor,
      shell.addChildren([home, forms, formEditor, responses, response, templates, template, chat, chatThread, settings.addChildren([settingsIndex, profile, connections, members, ai, workspace, roadmap])]),
    ]),
  ]),
  // Only what a route has checked reaches its screen. Otherwise a value that `validateSearch` drops comes back unchecked.
  search: { strict: true },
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
