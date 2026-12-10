import type { Services } from '../../../services'
import { nowIso } from '../../../util'
import type { RunProfile } from '../../contract'
import { bound } from '../bound'
import { figmaTools } from '../figma'
import { day } from '../text'
import { formTools } from './forms'
import { libraryTools } from './library'
import { projectTools } from './projects'
import { chatPrompt, CHAT_SYSTEM } from './prompt'
import { publishingTools } from './publishing'
import { templateTools } from './templates'
import { webTools, type PageReader } from './web'

/** Members, settings and AI sign-in have no tools here on purpose. */
export function createChatProfile(s: Services, readPage: PageReader): RunProfile {
  return {
    setup: (scope, input) => {
      const figma = figmaTools(s, scope)
      return {
        system: CHAT_SYSTEM + figma.rules,
        prompt: chatPrompt({ ...input, name: scope.actor.name, today: day(nowIso()) }),
        // Made for each run, because `bound` remembers what its member was shown.
        tools: [...libraryTools(s), ...formTools(s), ...templateTools(s), ...projectTools(s), ...publishingTools(s), ...webTools(s, readPage), ...figma.tools].map(bound),
        webSearch: true,
      }
    },
  }
}
