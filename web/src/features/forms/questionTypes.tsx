import type { FieldType } from '@pageflow/shared'
import { AlignLeft, Calendar, CircleDot, Hash, Heading, Link2, Mail, Paperclip, Phone, SquareCheck, SquareChevronDown, TextCursorInput, type LucideIcon } from 'lucide-react'
import type { MenuItem } from '@/ui/Popover'

export const QUESTION_TYPES: Record<FieldType, { label: string; icon: LucideIcon }> = {
  short_text: { label: 'Short answer', icon: TextCursorInput },
  long_text: { label: 'Long answer', icon: AlignLeft },
  choice: { label: 'One choice', icon: CircleDot },
  checkboxes: { label: 'Several choices', icon: SquareCheck },
  dropdown: { label: 'Dropdown', icon: SquareChevronDown },
  email: { label: 'Email', icon: Mail },
  phone: { label: 'Phone', icon: Phone },
  url: { label: 'Link', icon: Link2 },
  number: { label: 'Number', icon: Hash },
  date: { label: 'Date', icon: Calendar },
  file: { label: 'File upload', icon: Paperclip },
  section: { label: 'Section heading', icon: Heading },
}
export const TYPE_ORDER = Object.keys(QUESTION_TYPES) as FieldType[]

export const typeMenu = (onSelect: (type: FieldType) => void): MenuItem[] =>
  TYPE_ORDER.flatMap((type): MenuItem[] => {
    const { label, icon: Icon } = QUESTION_TYPES[type]
    const item = { label, icon: <Icon size={16} aria-hidden />, onSelect: () => onSelect(type) }
    return type === 'section' ? ['separator', item] : [item]
  })
