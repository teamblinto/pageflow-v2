import { Fragment, type ReactNode } from 'react'
import css from './chat.module.css'

/*
 * Replies can repeat text from strangers, so nothing here makes HTML from it, and every pattern stops
 * at the next character that could start it again. That keeps the work in proportion to the length.
 */
const CODE = '`([^`]+)`'
const NAMED = String.raw`\[([^[\]]+)\]\(((?:https?:\/\/|mailto:)[^\s()]*(?:\([^\s()]*\)[^\s()]*)?)\)`
const BOLD = String.raw`\*\*(.+?)\*\*`
const ADDRESS = String.raw`(https?:\/\/[^\s)]+[^\s).,])`
const INLINE = new RegExp([CODE, NAMED, BOLD, ADDRESS].join('|'), 'g')

/** Where a named link really leads, unless its name is the address. */
function site(name: string, href: string): string | null {
  if (name === href || `mailto:${name}` === href) return null
  if (!URL.canParse(href)) return href
  const url = new URL(href)
  const to = url.protocol === 'mailto:' ? url.pathname : url.host
  return name === to ? null : to
}
function NamedLink({ name, href }: { name: string; href: string }) {
  const to = site(name, href)
  return (
    <>
      <a href={href} title={href} target="_blank" rel="noreferrer" className="text-link">{name}</a>
      {to && <span className={css.linkSite}> ({to})</span>}
    </>
  )
}

function inline(text: string, inBold = false): ReactNode[] {
  const out: ReactNode[] = []
  let last = 0
  for (const match of text.matchAll(INLINE)) {
    const [whole, code, name, href, bold, url] = match
    out.push(text.slice(last, match.index))
    if (code) out.push(<code key={match.index}>{code}</code>)
    else if (name && href) out.push(<NamedLink key={match.index} name={name} href={href} />)
    else if (bold) out.push(inBold ? <Fragment key={match.index}>{bold}</Fragment> : <strong key={match.index}>{inline(bold, true)}</strong>)
    else if (url) out.push(<a key={match.index} href={url} target="_blank" rel="noreferrer" className="text-link">{url}</a>)
    last = match.index + whole.length
  }
  out.push(text.slice(last))
  return out
}

const HEADING = /^ {0,3}#{1,6} +(?=\S)/
const BULLET = /^\s*[-*+] /
const NUMBER = /^\s*(\d{1,9})[.)] /
const FENCE = /^ {0,3}```/
/** The line under the column names: only dashes, colons and bars. */
const isRule = (line: string | undefined) => line !== undefined && /^[\s|:-]+$/.test(line) && line.includes('-') && line.includes('|')

function cells(line: string): string[] {
  const all = line.trim().split(/(?<!\\)\|/).map((cell) => cell.replaceAll('\\|', '|').trim())
  if (all[0] === '') all.shift()
  if (all.at(-1) === '') all.pop()
  return all
}
const Table = ({ head, rows }: { head: string; rows: string[] }) => (
  // Focusable so it can be scrolled from the keyboard.
  // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
  <div className={css.tableBox} role="region" aria-label="Table" tabIndex={0}>
    <table>
      <thead>
        <tr>{cells(head).map((cell, i) => <th key={i} scope="col">{inline(cell)}</th>)}</tr>
      </thead>
      <tbody>
        {rows.map((row, i) => <tr key={i}>{cells(row).map((cell, j) => <td key={j}>{inline(cell)}</td>)}</tr>)}
      </tbody>
    </table>
  </div>
)

/** The small part of Markdown a reply needs: paragraphs, headings as bold lines, lists, tables, bold, code and links. */
export function RichText({ text }: { text: string }) {
  const lines = text.split('\n')
  const blocks: ReactNode[] = []
  let at = 0
  /** Takes lines from here for as long as they fit. */
  const take = (fits: (line: string) => boolean): string[] => {
    const start = at
    while (at < lines.length && fits(lines[at] ?? '')) at++
    return lines.slice(start, at)
  }
  const isTable = () => lines[at]?.includes('|') && isRule(lines[at + 1])
  while (at < lines.length) {
    const key = at
    const line = lines[at] ?? ''
    const number = NUMBER.exec(line)
    if (!line.trim()) at++
    else if (FENCE.test(line)) {
      at++
      const code = take((l) => !FENCE.test(l))
      at++
      blocks.push(<pre key={key}><code>{code.join('\n')}</code></pre>)
    } else if (HEADING.test(line)) {
      at++
      blocks.push(<p key={key}><strong>{inline(line.replace(HEADING, ''), true)}</strong></p>)
    } else if (isTable()) {
      at += 2
      blocks.push(<Table key={key} head={line} rows={take((l) => l.includes('|'))} />)
    } else if (BULLET.test(line)) blocks.push(<ul key={key}>{take((l) => BULLET.test(l)).map((l, i) => <li key={i}>{inline(l.replace(BULLET, ''))}</li>)}</ul>)
    else if (number) blocks.push(<ol key={key} start={Number(number[1])}>{take((l) => NUMBER.test(l)).map((l, i) => <li key={i}>{inline(l.replace(NUMBER, ''))}</li>)}</ol>)
    else {
      const paragraph = take((l) => Boolean(l.trim()) && !FENCE.test(l) && !HEADING.test(l) && !BULLET.test(l) && !NUMBER.test(l) && !isTable())
      blocks.push(
        <p key={key}>
          {paragraph.map((l, i) => (
            <Fragment key={i}>
              {i > 0 && <br />}
              {inline(l)}
            </Fragment>
          ))}
        </p>,
      )
    }
  }
  return blocks
}
