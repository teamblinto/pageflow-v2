import { Fragment, type ReactNode } from 'react'

const INLINE = /\*\*(.+?)\*\*|`([^`]+)`|(https?:\/\/[^\s)]+[^\s).,])/g

function inline(text: string): ReactNode[] {
  const out: ReactNode[] = []
  let last = 0
  for (const match of text.matchAll(INLINE)) {
    out.push(text.slice(last, match.index))
    const [whole, bold, code, url] = match
    if (bold) out.push(<strong key={match.index}>{bold}</strong>)
    else if (code) out.push(<code key={match.index}>{code}</code>)
    else if (url)
      out.push(
        <a key={match.index} href={url} target="_blank" rel="noreferrer" className="text-link">
          {url}
        </a>,
      )
    last = match.index + whole.length
  }
  out.push(text.slice(last))
  return out
}

/** The small part of Markdown a reply needs: paragraphs, lists, bold, code and links. */
export function RichText({ text }: { text: string }) {
  return text.split(/\n{2,}/).map((block, i) => {
    const lines = block.split('\n').filter(Boolean)
    if (lines.length > 0 && lines.every((l) => /^[-*] /.test(l)))
      return (
        <ul key={i}>
          {lines.map((l, j) => (
            <li key={j}>{inline(l.slice(2))}</li>
          ))}
        </ul>
      )
    if (lines.length > 0 && lines.every((l) => /^\d+\. /.test(l)))
      return (
        <ol key={i}>
          {lines.map((l, j) => (
            <li key={j}>{inline(l.replace(/^\d+\. /, ''))}</li>
          ))}
        </ol>
      )
    return (
      <p key={i}>
        {lines.map((l, j) => (
          <Fragment key={j}>
            {j > 0 && <br />}
            {inline(l)}
          </Fragment>
        ))}
      </p>
    )
  })
}
