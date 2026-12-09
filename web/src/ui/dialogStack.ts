import { useSyncExternalStore } from 'react'

/**
 * Everything outside the top modal dialog is inert, so messages have to be
 * rendered inside it to be seen, heard and pressed.
 */
let stack: HTMLDialogElement[] = []
const listeners = new Set<() => void>()
const set = (next: HTMLDialogElement[]) => {
  stack = next
  listeners.forEach((fn) => fn())
}

/** Returns a function that takes the dialog off again. */
export function pushDialog(dialog: HTMLDialogElement): () => void {
  set([...stack, dialog])
  return () => set(stack.filter((d) => d !== dialog))
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
export const useTopDialog = () => useSyncExternalStore(subscribe, () => stack.at(-1) ?? null)
