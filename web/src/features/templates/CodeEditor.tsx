import { lintGutter, setDiagnostics, type Diagnostic } from '@codemirror/lint'
import type { TemplateFileName, TemplateIssue } from '@pageflow/shared'
import { basicSetup, EditorView } from 'codemirror'
import { useEffect, useRef } from 'react'
import { appearance, languageFor, tabKeys } from './codeSetup'

interface CodeEditorProps {
  file: TemplateFileName
  label: string
  /** Id of the text that explains how to leave with the keyboard. */
  hintId: string
  /** Read once. The editor owns the text after that. */
  initial: string
  onChange: (text: string) => void
  issues: TemplateIssue[]
  /** A new object moves the cursor to that line. */
  jump: { line: number } | null
  className?: string
  hidden?: boolean
}
export function CodeEditor({ file, label, hintId, initial, onChange, issues, jump, className, hidden }: CodeEditorProps) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView>(null)
  const change = useRef(onChange)
  const first = useRef(initial)
  useEffect(() => {
    change.current = onChange
  })

  useEffect(() => {
    if (!host.current) return
    const editor = new EditorView({
      parent: host.current,
      doc: first.current,
      extensions: [
        tabKeys,
        basicSetup,
        lintGutter(),
        languageFor(file),
        appearance,
        EditorView.contentAttributes.of({ tabindex: '0', 'aria-label': label, 'aria-describedby': hintId }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) change.current(update.state.doc.toString())
        }),
      ],
    })
    view.current = editor
    return () => {
      first.current = editor.state.doc.toString()
      editor.destroy()
    }
  }, [file, label, hintId])

  useEffect(() => {
    const state = view.current?.state
    if (!state) return
    const diagnostics = issues.map((issue): Diagnostic => {
      // Results can be a moment older than the text.
      const line = state.doc.line(Math.min(issue.line ?? 1, state.doc.lines))
      return { from: line.from + (line.text.length - line.text.trimStart().length), to: line.to, severity: issue.severity, message: issue.message }
    })
    view.current?.dispatch(setDiagnostics(state, diagnostics))
  }, [issues])

  useEffect(() => {
    const editor = view.current
    if (!jump || !editor) return
    const { from } = editor.state.doc.line(Math.min(jump.line, editor.state.doc.lines))
    editor.dispatch({ selection: { anchor: from }, effects: EditorView.scrollIntoView(from, { y: 'center' }) })
    editor.focus()
  }, [jump])

  return <div ref={host} className={className} hidden={hidden} />
}
