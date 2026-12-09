import { PanelLeft } from 'lucide-react'
import { useState } from 'react'
import { useMedia } from '@/lib/useMedia'
import { Button } from '@/ui/Button'
import { Dialog } from '@/ui/Dialog'
import css from './chatPage.module.css'
import { Conversation } from './Conversation'
import { History } from './History'
import { NewChat } from './NewChat'

/** General chat. Null starts a new one. */
export default function ChatPage({ threadId }: { threadId: string | null }) {
  const wide = useMedia('(min-width: 72rem)')
  const [drawer, setDrawer] = useState(false)
  const leading = wide ? null : <Button variant="ghost" size="sm" icon={<PanelLeft size={16} aria-hidden />} aria-haspopup="dialog" onClick={() => setDrawer(true)}>Chats</Button>
  return (
    <div className={css.page}>
      {wide && <History currentId={threadId} />}
      {threadId ? <Conversation threadId={threadId} leading={leading} /> : <NewChat leading={leading} />}
      <Dialog open={drawer && !wide} onClose={() => setDrawer(false)} title="Chats" placement="left" className={css.drawer}>
        <History currentId={threadId} onNavigate={() => setDrawer(false)} />
      </Dialog>
    </div>
  )
}
