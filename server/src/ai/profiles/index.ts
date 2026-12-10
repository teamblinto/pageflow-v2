import { createPageReader } from '../../egress'
import type { Services } from '../../services'
import type { RunProfiles } from '../contract'
import { createBuildProfile } from './build'
import { createChatProfile } from './chat'
import type { PageReader } from './chat/web'

/** What the AI may do in a project and in a chat. Tests bring their own web. */
export const createProfiles = (s: Services, o: { readPage?: PageReader } = {}): RunProfiles => ({
  build: createBuildProfile(s),
  chat: createChatProfile(s, o.readPage ?? createPageReader(s.config)),
})
