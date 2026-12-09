import { Button } from '@/ui/Button'
import { signInAs } from './devSession'

/** Development only. Render it as `{import.meta.env.DEV && <DevSignIn next={next} />}`. */
export const DevSignIn = ({ next }: { next: string }) => (
  <div style={{ display: 'grid', gap: 'var(--s2)', justifyItems: 'center', color: 'var(--ink-3)', fontSize: 'var(--text-sm)' }}>
    <p>For review, skip sign-in:</p>
    <div style={{ display: 'flex', gap: 'var(--s2)' }}>
      <Button size="sm" variant="ghost" onClick={() => signInAs('u_maya', next)}>Owner</Button>
      <Button size="sm" variant="ghost" onClick={() => signInAs('u_theo', next)}>Member</Button>
    </div>
  </div>
)
