import type { Preview, Services } from '../services'
import { unbuilt } from '../unbuilt'

export const createPreview = (_s: Services): Preview => unbuilt('previews')
