import { ToolError, type AnyTool } from '../contract'

/**
 * Ties an approval to what the member saw. The runtime already repeats the exact arguments;
 * this also compares the card. Cards are made from stored data, so a page that was renamed,
 * moved or published while the question was open gives another card, and nothing happens.
 */
export function bound(tool: AnyTool): AnyTool {
  if (tool.effect === 'read') return tool
  const { confirm, run } = tool
  const shown = new Map<string, string>()
  return {
    ...tool,
    confirm: (args, scope) => {
      const card = confirm(args, scope)
      shown.set(JSON.stringify(args), JSON.stringify(card))
      return card
    },
    run: (args, scope) => {
      const key = JSON.stringify(args)
      const before = shown.get(key)
      shown.delete(key)
      if (before !== undefined && before !== JSON.stringify(confirm(args, scope))) throw new ToolError('Something about this changed while the question was open, so nothing was done. Look at it again first.')
      return run(args, scope)
    },
  }
}
