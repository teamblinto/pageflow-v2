import { css } from '@codemirror/lang-css'
import { html } from '@codemirror/lang-html'
import { javascript } from '@codemirror/lang-javascript'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { EditorSelection, StateField, type EditorState, type Extension } from '@codemirror/state'
import { Decoration, EditorView, keymap, MatchDecorator, ViewPlugin, WidgetType, type Command, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import { tags as t } from '@lezer/highlight'
import type { TemplateFileName } from '@pageflow/shared'
import { formatBytes } from '@/lib/format'

export const languageFor = (file: TemplateFileName): Extension => (file === 'index.html' ? html() : file === 'styles.css' ? css() : javascript())

/** Colours come from the app's tokens, so light and dark need no second theme. */
const theme = EditorView.theme({
  '&': { height: '100%', backgroundColor: 'var(--surface)', color: 'var(--ink)', fontSize: 'var(--code-size)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--mono)', lineHeight: '1.6' },
  '.cm-content': { padding: 'var(--s3) 0', caretColor: 'var(--ink)' },
  '.cm-cursor': { borderLeftColor: 'var(--ink)', borderLeftWidth: '2px' },
  '.cm-gutters': { backgroundColor: 'var(--surface)', color: 'var(--ink-3)', border: 'none' },
  '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'transparent' },
  '&.cm-focused .cm-activeLine, &.cm-focused .cm-activeLineGutter': { backgroundColor: 'var(--hover)' },
  '&.cm-focused .cm-activeLineGutter': { color: 'var(--ink)' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground': { backgroundColor: 'color-mix(in oklab, var(--accent-fill) 26%, transparent)' },
  '.cm-selectionMatch, .cm-searchMatch': { backgroundColor: 'var(--warning-soft)' },
  '&.cm-focused .cm-matchingBracket': { backgroundColor: 'var(--pressed)' },
  '.cm-foldPlaceholder, .cm-data': { padding: '0 0.375em', border: '1px solid var(--line)', borderRadius: 'var(--r-sm)', backgroundColor: 'var(--sunken)', color: 'var(--ink-3)' },
  '.cm-marker, .cm-marker *': { color: 'var(--accent)', fontWeight: '600' },
  '.cm-panels': { backgroundColor: 'var(--sunken)', color: 'var(--ink)', borderColor: 'var(--line)', fontFamily: 'var(--font)' },
  '.cm-textfield': { border: '1px solid var(--line-control)', borderRadius: 'var(--r-sm)', backgroundColor: 'var(--surface)', fontSize: 'var(--text-sm)' },
  '.cm-button': { border: '1px solid var(--line-control)', borderRadius: 'var(--r-sm)', background: 'var(--raised)', fontSize: 'var(--text-sm)' },
  '.cm-tooltip': { border: '0', borderRadius: 'var(--r-md)', backgroundColor: 'var(--raised)', boxShadow: 'var(--shadow-float)', overflow: 'hidden' },
  '.cm-tooltip-autocomplete ul li[aria-selected]': { backgroundColor: 'var(--accent-soft)', color: 'var(--ink)' },
  '.cm-diagnostic': { padding: 'var(--s2) var(--s3)', fontFamily: 'var(--font)', fontSize: 'var(--text-sm)' },
  '.cm-diagnostic-error': { borderLeftColor: 'var(--danger-fill)' },
  '.cm-diagnostic-warning': { borderLeftColor: 'var(--warning)' },
  '.cm-lintRange-error': { backgroundImage: 'none', textDecoration: 'underline wavy var(--danger)', textUnderlineOffset: '0.25em' },
  '.cm-lintRange-warning': { backgroundImage: 'none', textDecoration: 'underline wavy var(--warning)', textUnderlineOffset: '0.25em' },
})

const highlight = HighlightStyle.define([
  { tag: [t.tagName, t.keyword, t.definitionKeyword, t.controlKeyword, t.operatorKeyword], color: 'var(--ink)', fontWeight: '600' },
  { tag: [t.angleBracket, t.punctuation, t.operator, t.comment, t.meta], color: 'var(--ink-3)' },
  { tag: [t.attributeName, t.propertyName], color: 'var(--ink-2)' },
  { tag: [t.string, t.attributeValue, t.special(t.string)], color: 'var(--success)' },
  { tag: [t.number, t.unit, t.bool, t.null, t.atom, t.color, t.regexp], color: 'var(--warning)' },
  { tag: [t.className, t.labelName, t.function(t.variableName), t.definition(t.variableName)], color: 'var(--ink)' },
  { tag: t.invalid, color: 'var(--danger)' },
])

/** Makes the places a project can edit stand out from ordinary attributes. */
const markerMatcher = new MatchDecorator({ regexp: /data-pf-[\w-]+/g, decoration: Decoration.mark({ class: 'cm-marker' }) })
const markers = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    constructor(view: EditorView) {
      this.decorations = markerMatcher.createDeco(view)
    }
    update(update: ViewUpdate) {
      this.decorations = markerMatcher.updateDeco(update, this.decorations)
    }
  },
  { decorations: (plugin) => plugin.decorations },
)

class DataWidget extends WidgetType {
  constructor(readonly label: string) {
    super()
  }
  override eq(other: DataWidget) {
    return other.label === this.label
  }
  toDOM() {
    const el = document.createElement('span')
    el.className = 'cm-data'
    el.textContent = this.label
    return el
  }
}
const findData = (state: EditorState) =>
  Decoration.set(
    [...state.doc.toString().matchAll(/data:([\w/+.-]+)[;,][^"\s]{200,}/g)].map((m) =>
      Decoration.replace({ widget: new DataWidget(`${m[1]}, ${formatBytes(m[0].length)}`) }).range(m.index, m.index + m[0].length),
    ),
  )
/** An embedded picture is thousands of characters nobody reads: show its type and size instead. */
const embeddedData = StateField.define<DecorationSet>({
  create: findData,
  update: (value, tr) => (tr.docChanged ? findData(tr.state) : value),
  provide: (field) => [EditorView.decorations.from(field), EditorView.atomicRanges.of((view) => view.state.field(field))],
})

const UNIT = '  '
const indent: Command = (view) => {
  const { state } = view
  view.dispatch(
    state.update(
      state.selection.ranges.every((r) => r.empty)
        ? state.replaceSelection(UNIT)
        : state.changeByRange((range) => {
            const changes = linesIn(state, range.from, range.to).map((from) => ({ from, insert: UNIT }))
            return { changes, range: EditorSelection.range(range.from + UNIT.length, range.to + changes.length * UNIT.length) }
          }),
      { scrollIntoView: true, userEvent: 'input.indent' },
    ),
  )
  return true
}
const outdent: Command = (view) => {
  const { state } = view
  const starts = new Set(state.selection.ranges.flatMap((r) => linesIn(state, r.from, r.to)))
  const changes = [...starts].flatMap((from) => {
    const width = /^ {1,2}|^\t/.exec(state.doc.lineAt(from).text)?.[0].length
    return width ? [{ from, to: from + width }] : []
  })
  view.dispatch({ changes, userEvent: 'delete.dedent' })
  return true
}
function linesIn(state: EditorState, from: number, to: number): number[] {
  const starts: number[] = []
  for (let n = state.doc.lineAt(from).number; n <= state.doc.lineAt(to).number; n++) starts.push(state.doc.line(n).from)
  return starts
}

export const appearance: Extension = [theme, syntaxHighlighting(highlight), markers, embeddedData]
/** CodeMirror itself lets Tab through after Escape. */
export const tabKeys = keymap.of([{ key: 'Tab', run: indent, shift: outdent }])
