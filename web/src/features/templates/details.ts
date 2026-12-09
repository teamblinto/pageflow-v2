import { MAX } from '@pageflow/shared'
import { tooLong } from '../auth/validate'

export interface Details {
  name: string
  description: string
  category: string
}

/** The server asks for a name itself. */
export const detailProblems = (d: Details) => ({ description: tooLong(d.description, MAX.templateDescription) })
export const cleanDetails = (d: Details): Details => ({ name: d.name.trim(), description: d.description.trim(), category: d.category.trim() || 'Other' })
