import type { Topic } from '@pageflow/shared'
import type { RpcMethod } from '@pageflow/shared/rpc'

/**
 * What a successful call changes. The server announces the same topics over the socket. This table
 * makes a member's own changes show up when the socket is down. Methods that only read aren't in it.
 */
export const CHANGES: { [M in RpcMethod]?: readonly Topic[] } = {
  'auth.updateProfile': ['session', 'members'],
  'auth.changePassword': ['session'],

  'members.remove': ['members'],
  'members.invite': ['members'],
  'members.resendInvite': ['members'],
  'members.revokeInvite': ['members'],
  'workspace.update': ['workspace', 'ai'],
  'roadmap.addPhase': ['roadmap'],
  'roadmap.renamePhase': ['roadmap'],
  'roadmap.movePhase': ['roadmap'],
  'roadmap.removePhase': ['roadmap'],
  'roadmap.addItem': ['roadmap'],
  'roadmap.updateItem': ['roadmap'],
  'roadmap.moveItem': ['roadmap'],
  'roadmap.removeItem': ['roadmap'],
  'roadmap.setStepDone': ['roadmap'],

  'ai.completeClaudeSignIn': ['ai'],
  'ai.saveClaudeToken': ['ai'],
  'ai.pollCodexSignIn': ['ai'],
  'ai.disconnect': ['ai'],
  'figma.complete': ['figma'],
  'figma.disconnect': ['figma'],

  'forms.create': ['forms'],
  'forms.saveDraft': ['forms'],
  'forms.publish': ['forms'],
  'forms.setOpen': ['forms'],
  'forms.duplicate': ['forms'],
  'forms.remove': ['forms', 'trash'],
  'forms.purgeSubmission': ['submissions', 'forms', 'projects'],

  'templates.create': ['templates'],
  'templates.updateDetails': ['templates', 'projects'],
  'templates.saveDraft': ['templates'],
  'templates.discardDraft': ['templates'],
  'templates.publishVersion': ['templates'],
  'templates.duplicate': ['templates'],
  'templates.remove': ['templates', 'trash'],
  'templates.createProjectVersion': ['templates', 'projects'],

  'projects.create': ['projects'],
  'projects.updateDraft': ['projects'],
  'projects.confirmBuild': ['projects', 'threads'],
  'projects.rename': ['projects'],
  'projects.duplicate': ['projects', 'submissions', 'templates'],
  'projects.remove': ['projects', 'submissions', 'templates', 'publishing', 'trash'],
  'projects.updateContent': ['projects', 'publishing'],
  'projects.restoreRevision': ['projects', 'publishing'],

  'publishing.publish': ['publishing', 'projects'],
  'publishing.updateLink': ['publishing', 'projects'],
  'publishing.unpublish': ['publishing', 'projects'],
  'publishing.rollback': ['publishing', 'projects'],
  'publishing.createShareLink': ['publishing'],
  'publishing.revokeShareLink': ['publishing'],

  'threads.create': ['threads'],
  'threads.send': ['threads', 'projects'],
  'threads.rename': ['threads'],
  'threads.remove': ['threads'],
  'threads.stop': ['threads', 'projects'],
  'threads.continueRun': ['threads', 'projects'],
  'threads.decide': ['threads'],

  'trash.restore': ['trash', 'projects', 'forms', 'templates', 'submissions'],
  'trash.purge': ['trash', 'projects', 'forms', 'templates', 'submissions'],
}

export const TOPICS: readonly Topic[] = ['session', 'members', 'workspace', 'roadmap', 'ai', 'figma', 'forms', 'submissions', 'templates', 'projects', 'publishing', 'threads', 'trash']
