import { api } from '@/api'
import { keys, queryClient, useAction, useAiUsage, useConnections, useWorkspace } from '@/api/queries'
import { useUser } from '@/app/AppShell'
import { Loaded, Skeleton, Time } from '@/ui/Feedback'
import { Switch } from '@/ui/Field'
import { Connection } from './Connection'
import { RowsSkeleton } from './RowsSkeleton'
import { Section } from './Section'
import css from './settings.module.css'
import { useReauth } from './useReauth'

export default function AiPage() {
  const isOwner = useUser().role === 'owner'
  const connections = useConnections()
  const { guard, dialog } = useReauth()
  return (
    <div className={css.sections}>
      <Section title="Connections" text={isOwner ? 'All AI work, including your members’, uses up these subscriptions.' : <MemberNote />}>
        <Loaded query={connections} loading={<RowsSkeleton count={2} />}>
          {(all) => (
            <ul className={css.rows}>
              {all.map((connection) => (
                <Connection key={connection.provider} connection={connection} guard={isOwner ? guard : null} />
              ))}
            </ul>
          )}
        </Loaded>
      </Section>
      {isOwner && <MemberAccess />}
      {isOwner && <Usage />}
      {dialog}
    </div>
  )
}

function MemberNote() {
  const workspace = useWorkspace().data
  return (
    <>
      {workspace?.membersCanUseAi === false && 'The owner has turned AI off for members. '}
      All AI work counts against the owner’s subscriptions. Only the owner can change these connections.
    </>
  )
}

function MemberAccess() {
  const workspace = useWorkspace()
  const update = useAction((membersCanUseAi: boolean) => api.workspace.update({ membersCanUseAi }), {
    onSuccess: (saved) => queryClient.setQueryData(keys.workspace, saved),
  })
  return (
    <Section title="Access">
      <Loaded query={workspace} loading={<Skeleton height="2.625rem" />}>
        {({ membersCanUseAi }) => (
          <Switch
            label="Members can use AI"
            hint="When this is off, only you can build pages and chat with AI. Members can still edit pages by hand."
            checked={update.isPending ? update.variables : membersCanUseAi}
            onChange={(checked) => !update.isPending && update.mutate(checked)}
          />
        )}
      </Loaded>
    </Section>
  )
}

function Usage() {
  const usage = useAiUsage()
  return (
    <Section title="Usage" text="Each build, edit or chat message counts as one request.">
      <Loaded query={usage} loading={<RowsSkeleton count={4} />}>
        {(rows) => (
          <table className={css.table}>
            <caption className="sr-only">AI requests per person</caption>
            <thead>
              <tr>
                <th scope="col">Person</th>
                <th scope="col">Last used</th>
                <th scope="col">Requests</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.userId}>
                  <th scope="row">{row.name}</th>
                  <td>{row.lastRunAt ? <Time iso={row.lastRunAt} /> : 'Never'}</td>
                  <td>{row.runs.toLocaleString('en')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Loaded>
    </Section>
  )
}
