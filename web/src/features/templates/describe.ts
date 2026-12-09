import type { SlotDef, SlotManifest } from '@pageflow/shared'

/** What one editable place accepts, in plain words. */
export function describeLimit(def: SlotDef): string {
  switch (def.type) {
    case 'text':
      return `Up to ${def.maxLength} characters`
    case 'rich':
      return `Up to ${def.maxLength} characters, with bold, italic and links`
    case 'image':
      return 'Picture with a description'
    case 'link':
      return 'Web, email or phone link'
    case 'list': {
      const { minItems = 1, maxItems = minItems, fields = [] } = def
      const count = minItems === maxItems ? `${maxItems}` : `${minItems} to ${maxItems}`
      const parts = fields.map((f) => `${f.label.toLowerCase()}${f.maxLength ? ` (up to ${f.maxLength} characters)` : ''}`)
      return `${count} items${parts.length ? `, each with ${new Intl.ListFormat('en-GB').format(parts)}` : ''}`
    }
  }
}

export interface ContentGroup {
  key: string
  label: string
  optional: boolean
  slots: SlotDef[]
}
/** Editable places in page order, with everything outside a section under one heading. */
export function groupContent({ sections, slots }: SlotManifest): ContentGroup[] {
  return [...sections, { key: '', label: 'Whole page', optional: false }]
    .map((s) => ({ ...s, slots: slots.filter((d) => (d.section ?? '') === s.key) }))
    .filter((g) => g.slots.length > 0)
}
