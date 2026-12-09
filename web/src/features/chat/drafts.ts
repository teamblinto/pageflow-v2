import { useEffect, useState } from 'react'
import { EMPTY_DRAFT, type Draft } from './mentions'

// Kept per member, because a browser tab can outlive a sign-in.
const keyFor = (userId: string, threadId: string | null) => `pf-chat-draft:${userId}:${threadId ?? 'new'}`

function load(key: string): Draft {
  try {
    const stored = JSON.parse(sessionStorage.getItem(key) ?? 'null') as Draft | null
    return stored && typeof stored.text === 'string' && Array.isArray(stored.refs) ? stored : EMPTY_DRAFT
  } catch {
    return EMPTY_DRAFT
  }
}
function save(key: string, draft: Draft): void {
  try {
    if (draft.text) sessionStorage.setItem(key, JSON.stringify(draft))
    else sessionStorage.removeItem(key)
  } catch {
    // Storage is full or blocked. The draft still lives in the page.
  }
}

/** Unsent text that survives leaving the chat and reloading the tab. */
export function useDraft(userId: string, threadId: string | null) {
  const key = keyFor(userId, threadId)
  const [draft, setDraft] = useState(() => load(key))
  useEffect(() => save(key, draft), [key, draft])
  return {
    draft,
    setDraft,
    /** Also works after leaving the screen. Keeps anything typed since. */
    clearSent: (text: string) => {
      if (load(key).text === text) save(key, EMPTY_DRAFT)
      setDraft((now) => (now.text === text ? EMPTY_DRAFT : now))
    },
  }
}
