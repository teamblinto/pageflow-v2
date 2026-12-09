import { useBlocker } from '@tanstack/react-router'
import { useConfirm } from '@/ui/Dialog'

/** Asks before leaving a screen with changes that would be lost. */
export function useUnsavedGuard(dirty: boolean): void {
  const confirm = useConfirm()
  useBlocker({
    disabled: !dirty,
    enableBeforeUnload: dirty,
    shouldBlockFn: async () => !(await confirm({ title: 'Leave without saving?', body: 'Your changes on this screen will be lost.', confirmLabel: 'Leave', danger: true })),
  })
}
