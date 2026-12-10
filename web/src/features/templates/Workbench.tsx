import type { PreviewSource, TemplateFileName, TemplateFiles, TemplateIssue } from '@pageflow/shared'
import type { LinkProps } from '@tanstack/react-router'
import { ChevronLeft } from 'lucide-react'
import { useId, useMemo, useState, type ReactNode } from 'react'
import { plural } from '@/lib/format'
import { useIsMobile } from '@/lib/useMedia'
import { useSettled } from '@/lib/useSettled'
import { useTitle } from '@/lib/useTitle'
import { Button, LinkButton } from '@/ui/Button'
import { Segmented } from '@/ui/Field'
import { CodeEditor } from './CodeEditor'
import css from './editor.module.css'
import { FILE_LABELS, FILE_NAMES } from './files'
import { IssueList } from './IssueList'
import { SizedPreview, SizeSwitch, type PreviewSize } from './SizedPreview'
import type { TemplateCheck } from './useTemplateCheck'

type Pane = 'code' | 'page' | 'problems'

interface WorkbenchProps {
  title: string
  subtitle: ReactNode
  back: { link: LinkProps; label: string }
  actions: ReactNode
  notice?: ReactNode
  initial: TemplateFiles
  files: TemplateFiles
  onChange: (update: (files: TemplateFiles) => TemplateFiles) => void
  check: TemplateCheck
  /** Set by a dialog that sends people to a problem. */
  opened: TemplateIssue | null
}
/** Code on one side, the page on the other. Small screens show one at a time. */
export function Workbench({ title, subtitle, back, actions, notice, initial, files, onChange, check, opened }: WorkbenchProps) {
  useTitle(`Edit ${title}`)
  const hintId = useId()
  const [pane, setPane] = useState<Pane>('code')
  const [file, setFile] = useState<TemplateFileName>('index.html')
  const [size, setSize] = useState<PreviewSize>(useIsMobile() ? 'mobile' : 'desktop')
  const [jump, setJump] = useState<{ file: TemplateFileName; line: number } | null>(null)
  const [handled, setHandled] = useState(opened)
  const settled = useSettled(files, 500)
  const source = useMemo((): PreviewSource => ({ kind: 'files', files: settled }), [settled])

  const open = (issue: TemplateIssue) => {
    setPane('code')
    setFile(issue.file)
    setJump({ file: issue.file, line: issue.line ?? 1 })
  }
  if (opened !== handled) {
    setHandled(opened)
    if (opened) open(opened)
  }
  const byFile = useMemo(() => new Map(FILE_NAMES.map((name) => [name, check.issues.filter((i) => i.file === name)])), [check.issues])
  const count = check.issues.length

  return (
    <main className={css.screen}>
      <header className={css.bar}>
        <LinkButton {...back.link} variant="ghost" className={css.back} aria-label={back.label} data-tip={back.label}>
          <ChevronLeft size={18} aria-hidden />
        </LinkButton>
        <div className={css.title}>
          <h1 className="truncate">{title}</h1>
          <div className={css.subtitle}>{subtitle}</div>
        </div>
        <div className={css.actions}>{actions}</div>
      </header>
      {notice && <div className={css.notice}>{notice}</div>}
      <div className={css.panes}>
        <Segmented
          label="View"
          fill
          value={pane}
          onChange={setPane}
          options={[
            { value: 'code', label: 'Code' },
            { value: 'page', label: 'Page' },
            { value: 'problems', label: count ? `Problems (${count})` : 'Problems' },
          ]}
        />
      </div>
      <div className={css.body} data-pane={pane}>
        <section aria-label="Code" className={css.code}>
          <div className={css.tools}>
            <Segmented label="File" value={file} onChange={setFile} options={FILE_NAMES.map((name) => ({ value: name, label: FILE_LABELS[name] }))} />
            <p id={hintId}>Esc, then Tab to leave</p>
          </div>
          {FILE_NAMES.map((name) => (
            <CodeEditor
              key={name}
              file={name}
              label={`${FILE_LABELS[name]} code`}
              hintId={hintId}
              initial={initial[name]}
              onChange={(text) => onChange((all) => ({ ...all, [name]: text }))}
              issues={byFile.get(name) ?? NONE}
              jump={jump?.file === name ? jump : null}
              className={css.editor}
              hidden={name !== file}
            />
          ))}
        </section>
        <section aria-labelledby={`${hintId}-problems`} className={css.problems}>
          <h2 id={`${hintId}-problems`}>
            {/* Announces results, not every pause in typing. */}
            <span role="status">{check.failed ? 'Couldn’t check the code' : count ? plural(count, 'problem') : 'No problems'}</span>
          </h2>
          {check.failed ? (
            <div className={css.retry}>
              <Button size="sm" onClick={check.retry}>
                Try again
              </Button>
            </div>
          ) : (
            count > 0 && <IssueList issues={check.issues} onOpen={open} />
          )}
        </section>
        <section aria-label="Page" className={css.page}>
          <div className={css.tools}>
            <p>Preview with sample content</p>
            <SizeSwitch value={size} onChange={setSize} />
          </div>
          <SizedPreview source={source} title={`${title} preview`} size={size} className={css.stage} />
        </section>
      </div>
    </main>
  )
}
const NONE: TemplateIssue[] = []
