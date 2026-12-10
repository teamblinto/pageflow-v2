import type { Workspace } from '@pageflow/shared'
import type { Db } from '../db'

/** What the owner can change. `pageHosts` comes from the deployment. */
export type WorkspaceSettings = Omit<Workspace, 'pageHosts'>

const KEY = 'workspace'
const DEFAULTS: WorkspaceSettings = {
  name: 'Pageflow',
  logo: null,
  defaultPrompt: 'Create a landing page from this client brief using the selected template.',
  membersCanUseAi: true,
  shareLinkDays: 7,
}

/** For code without an actor too, such as the invite page and public forms. */
export const workspaceSettings = (db: Db): WorkspaceSettings => ({ ...DEFAULTS, ...db.setting<Partial<WorkspaceSettings>>(KEY) })

export function saveWorkspaceSettings(db: Db, patch: Partial<WorkspaceSettings>): void {
  db.tx(() => db.setSetting(KEY, { ...workspaceSettings(db), ...patch }))
}
