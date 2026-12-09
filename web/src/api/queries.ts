import type { ApiError, Run, ThreadDetail, User } from '@pageflow/shared'
import { QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { useToast } from '@/ui/Toast'
import { api } from './index'

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 30_000, retry: false, refetchOnWindowFocus: false, networkMode: 'always' },
    mutations: { networkMode: 'always' },
  },
})

declare module '@tanstack/react-query' {
  interface Register {
    defaultError: ApiError
  }
}

/** The first part of every key is the topic, so change events can refetch exactly what moved. */
export const keys = {
  me: ['session'],
  members: ['members', 'list'],
  invites: ['members', 'invites'],
  workspace: ['workspace'],
  connections: ['ai', 'connections'],
  models: ['ai', 'models'],
  usage: ['ai', 'usage'],
  forms: ['forms', 'list'],
  form: (id: string) => ['forms', 'detail', id],
  submissions: (formId: string) => ['submissions', 'list', formId],
  submission: (id: string) => ['submissions', 'detail', id],
  templates: ['templates', 'list'],
  template: (id: string) => ['templates', 'detail', id],
  templateVersion: (id: string) => ['templates', 'version', id],
  projects: ['projects', 'list'],
  project: (id: string) => ['projects', 'detail', id],
  revisions: (id: string) => ['projects', 'revisions', id],
  pageLink: (projectId: string) => ['publishing', projectId],
  threads: ['threads', 'list'],
  thread: (id: string) => ['threads', 'detail', id],
  trash: ['trash'],
  search: (text: string) => ['search', text],
} as const

/** One person's data never outlives their session, also when the account changes in another tab. */
let account: string | null | undefined
const isSession = (query: { queryHash: string }) => query.queryHash === JSON.stringify(keys.me)
queryClient.getQueryCache().subscribe(({ type, query }) => {
  if (type !== 'updated' || !isSession(query) || query.state.data === undefined) return
  const before = account
  account = (query.state.data as User | null)?.id ?? null
  if (before !== undefined && before !== account) void queryClient.resetQueries({ predicate: (q) => !isSession(q) })
})

/** Mounted once. Refetches visible data when something changes anywhere. */
export function useLiveUpdates(): void {
  const client = useQueryClient()
  useEffect(
    () =>
      api.subscribe(({ topic }) => {
        void client.invalidateQueries({ queryKey: [topic] })
        void client.invalidateQueries({ queryKey: ['search'] })
      }),
    [client],
  )
}

export const useMe = () => useQuery({ queryKey: keys.me, queryFn: api.auth.me })
export const useMembers = () => useQuery({ queryKey: keys.members, queryFn: api.members.list })
export const useInvites = () => useQuery({ queryKey: keys.invites, queryFn: api.members.invites })
export const useWorkspace = () => useQuery({ queryKey: keys.workspace, queryFn: api.workspace.get })
export const useConnections = () => useQuery({ queryKey: keys.connections, queryFn: api.ai.connections })
export const useModels = () => useQuery({ queryKey: keys.models, queryFn: api.ai.models })
export const useAiUsage = (enabled = true) => useQuery({ queryKey: keys.usage, queryFn: api.ai.usage, enabled })
export const useForms = () => useQuery({ queryKey: keys.forms, queryFn: api.forms.list })
export const useForm = (id: string) => useQuery({ queryKey: keys.form(id), queryFn: () => api.forms.get(id) })
export const useSubmissions = (formId: string | null) =>
  useQuery({ queryKey: keys.submissions(formId ?? ''), queryFn: () => api.forms.submissions(formId ?? ''), enabled: formId !== null })
export const useSubmission = (id: string) => useQuery({ queryKey: keys.submission(id), queryFn: () => api.forms.submission(id) })
export const useTemplates = () => useQuery({ queryKey: keys.templates, queryFn: api.templates.list })
export const useTemplate = (id: string) => useQuery({ queryKey: keys.template(id), queryFn: () => api.templates.get(id) })
export const useProjects = () => useQuery({ queryKey: keys.projects, queryFn: api.projects.list })
/** Work that is cut off ends without an event, so ask now and then while some is in progress. */
const CHECK_MS = 4000
const isWorking = (run: Run | null | undefined) => run?.status === 'queued' || run?.status === 'running'

export const useProject = (id: string) =>
  useQuery({ queryKey: keys.project(id), queryFn: () => api.projects.get(id), refetchInterval: (q) => q.state.data?.status === 'building' && CHECK_MS })
export const useRevisions = (id: string, enabled = true) =>
  useQuery({ queryKey: keys.revisions(id), queryFn: () => api.projects.revisions(id), enabled })
export const usePageLink = (projectId: string) => useQuery({ queryKey: keys.pageLink(projectId), queryFn: () => api.publishing.get(projectId) })
export const useThreads = () => useQuery({ queryKey: keys.threads, queryFn: api.threads.list, refetchInterval: (q) => q.state.data?.some((t) => isWorking(t.activeRun)) && CHECK_MS })
export const useTrash = () => useQuery({ queryKey: keys.trash, queryFn: api.trash.list })
export const useSearch = (text: string, enabled = true) =>
  useQuery({ queryKey: keys.search(text), queryFn: () => api.search.query(text), enabled, placeholderData: (previous) => previous })

/** A thread that keeps itself current while a run streams. */
export function useThread(id: string | null) {
  const client = useQueryClient()
  useEffect(() => {
    if (!id) return
    return api.threads.watch(id, (thread) => {
      // A refetch already in flight would bring back an older snapshot.
      void client.cancelQueries({ queryKey: keys.thread(id) })
      client.setQueryData<ThreadDetail>(keys.thread(id), thread)
    })
  }, [client, id])
  return useQuery({ queryKey: keys.thread(id ?? ''), queryFn: () => api.threads.get(id ?? ''), enabled: id !== null, refetchInterval: (q) => isWorking(q.state.data?.activeRun) && CHECK_MS })
}

interface ActionOptions<I, O> {
  /** Shown when it worked. */
  success?: string | ((result: O, input: I) => string)
  onSuccess?: (result: O, input: I) => void
  /** Return true when the error is already shown next to the control. */
  onError?: (error: ApiError, input: I) => boolean | void
}
/** A write. Failures show a toast unless `onError` handles them. */
export function useAction<I = void, O = void>(fn: (input: I) => Promise<O>, options: ActionOptions<I, O> = {}) {
  const toast = useToast()
  return useMutation<O, ApiError, I>({
    mutationFn: fn,
    onSuccess: (result, input) => {
      options.onSuccess?.(result, input)
      const { success } = options
      if (success) toast({ message: typeof success === 'function' ? success(result, input) : success })
    },
    onError: (error, input) => {
      if (!options.onError?.(error, input)) toast({ message: error.message, tone: 'error' })
    },
  })
}
