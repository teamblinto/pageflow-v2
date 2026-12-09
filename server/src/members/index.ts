import type { Services } from '../services'
import { unbuilt } from '../unbuilt'

export const createMembers = (_s: Services): Pick<Services, 'members' | 'workspace'> => ({ members: unbuilt('members'), workspace: unbuilt('workspace') })
