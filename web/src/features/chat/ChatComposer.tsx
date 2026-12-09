import type { AssetRef, Run, ThreadDetail } from '@pageflow/shared'
import { AtSign } from 'lucide-react'
import { useRef, useState } from 'react'
import { api } from '@/api'
import { useAction, useModels } from '@/api/queries'
import { useUser } from '@/app/AppShell'
import { AiNotice, useAiProblem } from '@/chat/aiProblem'
import { Composer, ModelMenu, usableModel } from '@/chat/Composer'
import { useMedia } from '@/lib/useMedia'
import { IconButton } from '@/ui/Button'
import css from './chatPage.module.css'
import { useDraft } from './drafts'
import { MentionList } from './MentionList'
import { activeRefs } from './mentions'
import { typeInto, useMentions } from './useMentions'

interface Outgoing {
  text: string
  refs: AssetRef[]
  modelId: string
}
interface ChatComposerProps {
  threadId: string | null
  send: (message: Outgoing) => Promise<ThreadDetail>
  /** Only runs while the composer is still on screen. */
  onSent?: (thread: ThreadDetail) => void
  activeRun?: Run | null
  /** The model this chat used last. */
  lastModelId?: string | undefined
  placeholder: string
  large?: boolean
  /** Example requests that fill the empty text box. */
  suggestions?: { label: string; text: string }[]
}
/** The composer with mentions, a saved draft and the reason when AI can't be used. */
export function ChatComposer({ threadId, send, onSent, activeRun, lastModelId, placeholder, large = false, suggestions }: ChatComposerProps) {
  const input = useRef<HTMLTextAreaElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const { draft, setDraft, clearSent } = useDraft(useUser().id, threadId)
  const { id, options, current, note, setActive, pick, toggle, onChange, onKeyDown, close, inputProps } = useMentions(input, draft, setDraft)
  const problem = useAiProblem('message')
  const models = useModels()
  const [chosen, setChosen] = useState<string | null>(null)
  const modelId = chosen ?? lastModelId ?? ''
  // On touch screens focus would open the keyboard over the conversation.
  const touch = useMedia('(pointer: coarse)')
  const focusInput = () => {
    if (!touch) input.current?.focus()
  }

  const sending = useAction(
    async (message: Omit<Outgoing, 'modelId'>) => {
      const list = models.data ?? (await models.refetch({ throwOnError: true })).data
      return send({ ...message, modelId: usableModel(list, modelId)?.id ?? modelId })
    },
    { onSuccess: (_, message) => clearSent(message.text) },
  )
  const stop = useAction(api.threads.stop, { onSuccess: focusInput })
  const submit = () => {
    close()
    sending.mutate({ text: draft.text, refs: activeRefs(draft) }, {
      onSuccess: (thread) => {
        focusInput()
        onSent?.(thread)
      },
    })
  }

  return (
    <div className={css.composer}>
      {problem && <AiNotice problem={problem} />}
      <div ref={box} onBlur={close}>
        <Composer
          label="Message"
          value={draft.text}
          onChange={onChange}
          onKeyDown={onKeyDown}
          inputProps={inputProps}
          inputRef={input}
          onSubmit={submit}
          sending={sending.isPending}
          onStop={activeRun ? () => { if (!stop.isPending) stop.mutate(activeRun.id) } : undefined}
          disabled={problem !== null}
          large={large}
          rows={large ? 2 : 1}
          // Typing is what this screen is for.
          // eslint-disable-next-line jsx-a11y/no-autofocus
          autoFocus={!touch}
          placeholder={placeholder}
          hint={activeRun?.status === 'waiting' && 'Waiting for your answer'}
        >
          {/* Keeping focus in the text box keeps the caret, so the @ lands where the user was typing. */}
          <IconButton label="Mention" size="sm" disabled={problem !== null} onMouseDown={(e) => e.preventDefault()} onClick={toggle}>
            <AtSign size={16} aria-hidden />
          </IconButton>
          <ModelMenu value={modelId} onChange={setChosen} />
        </Composer>
      </div>
      {(options.length > 0 || note) && <MentionList id={id} anchor={box} options={options} current={current} note={note} onActive={setActive} onPick={pick} />}
      {suggestions && !problem && (
        <ul className={css.suggestions} data-hidden={draft.text !== ''}>
          {suggestions.map((s) => (
            <li key={s.label}>
              <button type="button" onClick={() => { if (input.current) typeInto(input.current, 0, input.current.value.length, s.text) }}>{s.label}</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
