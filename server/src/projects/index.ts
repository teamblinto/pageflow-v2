import type { Projects, Services } from '../services'
import { unbuilt } from '../unbuilt'

export const createProjects = (_s: Services): Projects => unbuilt('projects')
