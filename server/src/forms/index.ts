import type { Services } from '../services'
import { unbuilt } from '../unbuilt'

export const createForms = (_s: Services): Pick<Services, 'forms' | 'publicForms'> => ({ forms: unbuilt('forms'), publicForms: unbuilt('publicForms') })
