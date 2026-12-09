import type { KeyboardEvent } from 'react'

/** Enter without Shift, and not the Enter that confirms an IME suggestion. */
export const isSubmitKey = (e: KeyboardEvent) =>
  e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229

export const isMac = typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.userAgent)
export const modKey = isMac ? '⌘' : 'Ctrl'
