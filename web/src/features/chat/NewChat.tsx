import { useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import { api } from '@/api'
import { keys } from '@/api/queries'
import { useModelChoice } from '@/chat/useModelChoice'
import { useTitle } from '@/lib/useTitle'
import { ChatComposer } from './ChatComposer'
import css from './chatPage.module.css'

const SUGGESTIONS = [
  { label: 'What’s waiting', text: 'What’s waiting for someone right now?' },
  { label: 'Unused responses', text: 'Which responses don’t have a project yet?' },
  { label: 'Create a form', text: 'Create a form for a photography studio' },
  { label: 'Publish a page', text: 'Publish @' },
]

export function NewChat({ leading }: { leading: ReactNode }) {
  useTitle('New chat')
  const navigate = useNavigate()
  const client = useQueryClient()
  const choice = useModelChoice(null)
  return (
    <section className={css.chat} aria-labelledby="new-chat">
      {leading && <div className={css.bar}>{leading}</div>}
      <div className={css.welcome}>
        <div className={css.welcomeInner}>
          <h1 id="new-chat">What would you like to do?</h1>
          <ChatComposer
            choice={choice}
            large
            placeholder="Ask a question or describe a change"
            suggestions={SUGGESTIONS}
            send={api.threads.create}
            onSent={(thread) => {
              // Shows the message at once. The old timestamp makes the next screen fetch the latest anyway.
              client.setQueryData(keys.thread(thread.id), thread, { updatedAt: 1 })
              void navigate({ to: '/chat/$threadId', params: { threadId: thread.id } })
            }}
          />
          <p className={css.privacy}>Only you can see your chats. Changes you make from them are shared with the workspace.</p>
        </div>
      </div>
    </section>
  )
}
