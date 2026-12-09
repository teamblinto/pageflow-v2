import type { Services } from '../services'
import { unbuilt } from '../unbuilt'

export const createLibrary = (_s: Services): Pick<Services, 'search' | 'trash'> => ({ search: unbuilt('search'), trash: unbuilt('trash') })
