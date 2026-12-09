import { useTitle } from '@/lib/useTitle'
import { LinkButton } from '@/ui/Button'
import css from './shell.module.css'

export function NotFound({ as: Wrapper = 'main' }: { as?: 'main' | 'div' }) {
  useTitle('Not found')
  return (
    <Wrapper className={css.notFound}>
      <h1>There’s nothing here</h1>
      <p>The link may be old, or the item may have been deleted.</p>
      <LinkButton to="/" variant="primary">Go home</LinkButton>
    </Wrapper>
  )
}
