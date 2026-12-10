import { createContext } from 'react'

/** Set around the message that replaces something deleted while it was open. */
export const Deleted = createContext<{ /** Brings back what was on screen, so its text can be copied. */ showAnyway: () => void } | null>(null)
/** True inside content that is hidden because it was deleted. An open dialog there would block the whole page. */
export const InHidden = createContext(false)
