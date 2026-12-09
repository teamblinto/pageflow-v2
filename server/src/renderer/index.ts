import type { Renderer, Services } from '../services'
import { unbuilt } from '../unbuilt'

/** Where a rendered document finds its media. The name never resolves; the renderer answers it itself. */
export const RENDER_MEDIA = 'http://page.invalid/media/'
export const createRenderer = (_s: Services): Renderer => unbuilt('renderer')
