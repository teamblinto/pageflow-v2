import type { Services, Templates } from '../services'
import { unbuilt } from '../unbuilt'

export const createTemplates = (_s: Services): Templates => unbuilt('templates')
