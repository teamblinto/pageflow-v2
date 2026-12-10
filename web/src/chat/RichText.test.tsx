import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { RichText } from './RichText'

afterEach(cleanup)
const show = (text: string) => render(<RichText text={text} />).container

it('shows headings as bold lines, also right above a list', () => {
  const box = show('Intro\n## **The** plan\n- One\n- Two **b**\n\n3. Three\n4. Four\n\n#hashtag')
  expect([...box.children].map((el) => [el.tagName, el.textContent])).toEqual([['P', 'Intro'], ['P', 'The plan'], ['UL', 'OneTwo b'], ['OL', 'ThreeFour'], ['P', '#hashtag']])
  expect(box.children[1]?.innerHTML).toBe('<strong>The plan</strong>')
  expect(box.querySelector('ol')?.start).toBe(3)
})

it('shows where a named link leads', () => {
  const box = show('See [your bank](https://bank.example@evil.example/login), [https://good.example](https://evil.example) and **[mail](mailto:hi@example.com)**. [example.com](https://example.com)')
  expect(box.textContent).toBe('See your bank (evil.example), https://good.example (evil.example) and mail (hi@example.com). example.com')
  const link = screen.getByRole<HTMLAnchorElement>('link', { name: 'your bank' })
  expect([link.getAttribute('href'), link.target, link.rel]).toEqual(['https://bank.example@evil.example/login', '_blank', 'noreferrer'])
})

it('leaves unsafe links and HTML as text', () => {
  const text = '[a](javascript:alert(1)) [b](data:text/html,x) [c](//evil.example) <img src=x onerror=alert(1)>'
  const box = show(text)
  expect(box.textContent).toBe(text)
  expect(box.querySelector('a, img')).toBeNull()
})

it('shows tables as tables that scroll from the keyboard', () => {
  show('Prices:\n| Plan | Price |\n|---|:--:|\n| **Basic** | a \\| b |\n| Pro | [site](https://example.com) |\nAfter')
  expect(screen.getAllByRole('columnheader').map((el) => el.textContent)).toEqual(['Plan', 'Price'])
  expect(screen.getAllByRole('cell').map((el) => el.textContent)).toEqual(['Basic', 'a | b', 'Pro', 'site (example.com)'])
  expect(screen.getByRole('region', { name: 'Table' }).tabIndex).toBe(0)
  expect(screen.getByText('After').tagName).toBe('P')
})

it('keeps code as it is', () => {
  const box = show('```css\n# no heading\n| a | b |\n|---|---|\n```\nDone `**x**`')
  expect(box.querySelector('pre')?.textContent).toBe('# no heading\n| a | b |\n|---|---|')
  expect([...box.querySelectorAll('code')].at(-1)?.textContent).toBe('**x**')
})

it.each(['[', '[a](', '[a](https://x', '[a](https://x(', '**', '*', '`', '# ', ' ', '|', '|-', '\\|', 'http://', 'http://.', '- ', '1. ', '**[`'])('takes hostile text made of “%s” in its stride', (piece) => {
  // Work that grows with the square of the length would take minutes here.
  const started = performance.now()
  show(piece.repeat(200_000 / piece.length))
  expect(performance.now() - started).toBeLessThan(4000)
  cleanup()
})
