import { renderPage, type ProjectDetail, type ThreadDetail } from '@pageflow/shared'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useBlocker, useNavigate } from '@tanstack/react-router'
import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '@/api'
import { keys, useAction, useModels, useRevisions, useThread } from '@/api/queries'
import { useAiProblem } from '@/chat/aiProblem'
import { usableModel } from '@/chat/Composer'
import { useIsMobile } from '@/lib/useMedia'
import { Button } from '@/ui/Button'
import { useConfirm } from '@/ui/Dialog'
import { Time } from '@/ui/Feedback'
import { Segmented } from '@/ui/Field'
import { openLink } from '../publishing/openLink'
import { PublishPanel } from '../publishing/PublishPanel'
import css from './builder.module.css'
import { ChatPanel } from './ChatPanel'
import { ChecksList } from './ChecksList'
import { ContentPanel, groupOf, SaveState, type FieldTarget } from './ContentPanel'
import { HistoryPanel } from './HistoryPanel'
import { PageStage, type PageSize } from './PageStage'
import { TopBar } from './TopBar'
import { useContentDraft } from './useContentDraft'
import { useSettled } from './useSettled'

type Panel = 'chat' | 'content' | 'history'

export function Builder({ project }: { project: ProjectDetail }) {
  const { id } = project
  const client = useQueryClient()
  const navigate = useNavigate()
  const confirm = useConfirm()
  const isMobile = useIsMobile()
  const thread = useThread(project.buildThreadId)
  const revisions = useRevisions(id)
  const block = useAiProblem('message')
  const models = useModels().data

  const [panel, setPanel] = useState<Panel>('chat')
  /** Phones show the panel or the page. */
  const [onPage, setOnPage] = useState(false)
  const [chosenSize, setSize] = useState<PageSize | null>(null)
  const [viewing, setViewing] = useState<number | null>(null)
  const [groups, setGroups] = useState<ReadonlySet<string>>(() => new Set(project.templateVersion?.manifest.sections.slice(0, 1).map((s) => s.key)))
  const [target, setTarget] = useState<FieldTarget | null>(null)
  const [focused, setFocused] = useState<string | null>(null)
  const [checksChoice, setChecksOpen] = useState<boolean | null>(null)
  const [publishing, setPublishing] = useState(false)
  const historyButton = useRef<HTMLButtonElement>(null)
  const viewSwitch = useRef<HTMLElement>(null)

  const run = thread.data?.activeRun ?? null
  const building = project.status === 'building'
  const busy = building || run !== null
  const draft = useContentDraft(project, busy)
  const setProject = (next: ProjectDetail) => client.setQueryData(keys.project(id), next)

  // Work started in a tab that has since closed sends no events, so ask.
  useEffect(() => {
    if (!busy) return
    const timer = setInterval(() => {
      void client.invalidateQueries({ queryKey: keys.project(id) })
      if (project.buildThreadId) void client.invalidateQueries({ queryKey: keys.thread(project.buildThreadId) })
    }, 4000)
    return () => clearInterval(timer)
  }, [busy, client, id, project.buildThreadId])

  useBlocker({
    disabled: draft.status === 'saved',
    enableBeforeUnload: true,
    shouldBlockFn: async () => {
      if (await draft.flush()) return false
      return !(await confirm({ title: 'Leave without saving?', body: 'Some of your edits to this page aren’t saved yet.', confirmLabel: 'Leave', danger: true }))
    },
  })

  // ── The page on the stage ──────────────────────────────────────────────
  const revision = viewing === null ? undefined : revisions.data?.find((r) => r.rev === viewing)
  const otherVersion = revision && revision.templateVersionId !== project.templateVersion?.id ? revision.templateVersionId : null
  const oldTemplate = useQuery({ queryKey: keys.templateVersion(otherVersion ?? ''), queryFn: () => api.templates.version(otherVersion ?? ''), enabled: otherVersion !== null })
  const version = otherVersion ? oldTemplate.data : project.templateVersion
  const content = revision?.content ?? draft.content
  const source = useSettled(useMemo(() => (version && content ? { files: version.files, content } : null), [version, content]), 200)
  const html = useMemo(() => source && renderPage(source.files, source.content), [source])
  const manifest = project.templateVersion?.manifest
  const reveal = viewing !== null ? null : (run?.progress?.section ?? focused)
  // A finished build is read from the top, not from where the writing ended.
  const [wasBuilding, setWasBuilding] = useState(building)
  const [builds, setBuilds] = useState(0)
  if (wasBuilding !== building) {
    setWasBuilding(building)
    if (!building) setBuilds(builds + 1)
  }

  /** Phones open History from a menu, so focus goes to the view switch. */
  const focusHistory = () => requestAnimationFrame(() => (historyButton.current ?? viewSwitch.current?.querySelector<HTMLElement>('input:checked'))?.focus())

  // ── Actions ────────────────────────────────────────────────────────────
  const send = useAction(async ({ text, modelId, fix = false }: { text: string; modelId: string; fix?: boolean }) => {
    // The AI starts from the saved page, so it has to include what was just typed.
    await draft.flush()
    return api.threads.send(project.buildThreadId ?? '', { text, refs: [], modelId, fix })
  }, {
    onSuccess: (next) => {
      setViewing(null)
      // Streaming may already be ahead of this answer.
      client.setQueryData<ThreadDetail>(keys.thread(next.id), (now) => (now && now.messages.length > next.messages.length ? now : next))
    },
  })
  const restore = useAction(async (rev: number) => {
    await draft.flush()
    return api.projects.restoreRevision(id, rev)
  }, {
    success: 'Restored. The version you had is still in History.',
    onSuccess: (next) => {
      setProject(next)
      setViewing(null)
      // The button that was pressed is gone now.
      focusHistory()
    },
  })
  const rename = useAction((name: string) => api.projects.rename(id, name), {
    onSuccess: setProject,
    onError: () => void client.invalidateQueries({ queryKey: keys.project(id) }),
  })

  const show = (next: Panel) => {
    if (next === 'content') setViewing(null)
    setPanel(next)
    setOnPage(false)
  }
  const jump = (slot: string) => {
    if (!manifest) return
    setGroups((now) => new Set(now).add(groupOf(manifest, slot)))
    setTarget((now) => ({ slot, at: (now?.at ?? 0) + 1 }))
    setChecksOpen(false)
    show('content')
  }
  const view = (rev: number | null) => {
    setViewing(rev === project.rev ? null : rev)
    setOnPage(true)
  }
  const closeHistory = () => {
    setPanel('chat')
    setViewing(null)
    focusHistory()
  }
  const sendMessage = async (text: string, modelId: string, fix = false) => {
    try {
      await send.mutateAsync({ text, modelId, fix })
      return true
    } catch {
      return false
    }
  }
  const askToFix = () => {
    const missing = project.checks.filter((c) => c.severity === 'error' && c.slot).map((c) => `- ${c.message}`)
    show('chat')
    setChecksOpen(false)
    void sendMessage(`Fix these, using only what’s in the brief:\n${missing.join('\n')}`, usableModel(models, thread.data?.lastRun?.modelId ?? '')?.id ?? '', true)
  }

  const size = chosenSize ?? (isMobile ? 'mobile' : 'desktop')
  const paused = busy ? 'The AI is writing. You can edit again when it finishes.' : null
  const checks = !busy && panel !== 'history' && (
    <ChecksList checks={project.checks} open={checksChoice ?? (project.status === 'needs_attention' && thread.data?.lastRun?.status !== 'interrupted' && thread.data?.lastRun?.status !== 'stopped')} onOpen={setChecksOpen} onJump={jump} onAskAi={block ? null : askToFix} />
  )
  return (
    <div className={css.builder}>
      <TopBar
        project={project}
        run={run}
        size={size}
        onSize={setSize}
        historyOpen={panel === 'history'}
        historyButton={historyButton}
        onHistory={() => (panel === 'history' ? closeHistory() : show('history'))}
        onRename={(name) => {
          setProject({ ...project, name })
          rename.mutate(name)
        }}
        onEditTemplate={() => {
          const templateId = project.templateVersion?.templateId
          if (templateId) void navigate({ to: '/templates/$templateId/edit', params: { templateId }, search: { project: id } })
        }}
        onPublish={() => {
          void draft.flush()
          setPublishing(true)
        }}
      />
      <main className={css.body} data-view={onPage ? 'page' : 'panel'}>
        <div className={css.side}>
          {!isMobile && panel !== 'history' && (
            <div className={css.sideHead}>
              <Segmented fill label="Panel" value={panel} onChange={show} options={[{ value: 'chat', label: 'Chat' }, { value: 'content', label: 'Content' }]} />
            </div>
          )}
          {checks}
          <div className={css.chat} hidden={panel !== 'chat'}>
            <ChatPanel project={project} thread={thread} revisions={revisions.data ?? []} block={block} busy={busy} sending={send.isPending} viewing={viewing} onSend={sendMessage} onView={view} onUndo={(rev) => restore.mutate(rev)} undoing={restore.isPending} />
          </div>
          <div className={css.content} hidden={panel !== 'content'}>
            {manifest && draft.content && (
              <div className={css.scroll}>
                <ContentPanel
                  manifest={manifest}
                  content={draft.content}
                  draft={draft}
                  paused={paused}
                  open={groups}
                  onOpen={(key, open) => setGroups((now) => new Set(open ? [...now, key] : [...now].filter((k) => k !== key)))}
                  target={target}
                  onReveal={setFocused}
                />
              </div>
            )}
            <SaveState draft={draft} />
          </div>
          {panel === 'history' && <HistoryPanel projectId={id} query={revisions} currentRev={project.rev} viewing={viewing} onView={view} onClose={closeHistory} />}
        </div>
        <section className={css.stageArea} aria-label="Page">
          {viewing !== null && (
            <div className={css.viewing} role="status">
              <p>
                <strong>You’re viewing an earlier version</strong>
                {revision && <span>Saved <Time iso={revision.createdAt} /></span>}
              </p>
              <Button size="sm" onClick={() => setViewing(null)}>Back to current</Button>
              <Button size="sm" disabled={busy || !revision} loading={restore.isPending} onClick={() => restore.mutate(viewing)}>{busy ? 'Restore when the AI finishes' : 'Restore'}</Button>
            </div>
          )}
          {html && <PageStage className={css.stage} size={size} html={html} title={`${project.name}, page preview`} reveal={reveal} toTop={builds} onLink={openLink} />}
        </section>
      </main>
      {isMobile && (
        <nav ref={viewSwitch} className={css.switch} aria-label="Builder views">
          <Segmented<Panel | 'page'>
            fill
            label="View"
            value={onPage ? 'page' : panel}
            onChange={(next) => (next === 'page' ? setOnPage(true) : show(next))}
            options={[{ value: 'chat', label: 'Chat' }, { value: 'page', label: 'Page' }, { value: 'content', label: 'Content' }]}
          />
        </nav>
      )}
      <PublishPanel
        project={project}
        open={publishing}
        unsaved={draft.status !== 'saved'}
        onClose={() => setPublishing(false)}
        onReview={() => {
          setPublishing(false)
          show('content')
          setChecksOpen(true)
        }}
      />
    </div>
  )
}
