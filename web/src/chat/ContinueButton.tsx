import type { Run } from '@pageflow/shared'
import { api } from '@/api'
import { useAction } from '@/api/queries'
import { Button } from '@/ui/Button'
import { isModel } from './models'
import type { Choice } from './useModelChoice'

/** Goes on with a reply that stopped, using the model chosen in the composer. Says which when that is another one. */
export function ContinueButton({ run, choice }: { run: Run; choice: Choice }) {
  const resume = useAction(async () => api.threads.continueRun(run.id, await choice.resolve()))
  const other = choice.model && !isModel(run.modelId)(choice.model) ? ` with ${choice.model.label}` : ''
  return <Button size="sm" loading={resume.isPending} onClick={() => resume.mutate()}>{run.status === 'failed' ? 'Try again' : 'Continue'}{other}</Button>
}
