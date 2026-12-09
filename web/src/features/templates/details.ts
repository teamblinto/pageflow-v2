export interface Details {
  name: string
  description: string
  category: string
}

export const cleanDetails = (d: Details): Details => ({ name: d.name.trim(), description: d.description.trim(), category: d.category.trim() || 'Other' })
