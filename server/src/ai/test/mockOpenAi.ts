import * as http from 'node:http'
import type { AddressInfo } from 'node:net'

type Step = { text: string } | { call: string; args: unknown } | { custom: string; input: string } | 'hang'
interface Tool {
  type: string
  name?: string
  tools?: Tool[]
}
interface Body {
  model: string
  instructions?: string
  input: { type: string; output?: unknown; tools?: Tool[] }[]
  tools?: Tool[]
}

const names = (tools: Tool[], prefix = ''): string[] => tools.flatMap((t) => (t.type === 'namespace' ? names(t.tools ?? [], t.name === 'functions' ? prefix : `${prefix}${t.name}.`) : [`${prefix}${t.name ?? `<${t.type}>`}`]))

/** OpenAI's Responses API on this machine, so the real Codex can run without a login or the internet. Ported from bitz. */
export async function mockOpenAi(script: Step[][]) {
  const seen: { raw: string; model: string; tools: string[]; outputs: string[] }[] = []
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (d: Buffer) => (raw += d.toString()))
    req.on('end', () => {
      if (!req.url?.includes('/responses')) return void res.writeHead(404).end()
      const body = JSON.parse(raw) as Body
      const n = seen.length
      const more = body.input.flatMap((i) => (i.type === 'additional_tools' ? (i.tools ?? []) : []))
      seen.push({ raw, model: body.model, tools: names([...(body.tools ?? []), ...more]), outputs: body.input.filter((i) => i.type.endsWith('_output')).map((i) => (typeof i.output === 'string' ? i.output : JSON.stringify(i.output))) })
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
      send('response.created', { response: { id: `resp_${n}` } })
      const steps = script[n] ?? [{ text: 'Done.' }]
      if (steps.includes('hang')) return
      steps.forEach((s, i) => {
        if (s === 'hang') return
        const id = `item_${n}_${i}`
        if ('text' in s) {
          send('response.output_item.added', { output_index: i, item: { type: 'message', role: 'assistant', id, content: [] } })
          for (const delta of s.text.split(/(?<= )/)) send('response.output_text.delta', { item_id: id, output_index: i, content_index: 0, delta })
          send('response.output_item.done', { output_index: i, item: { type: 'message', role: 'assistant', id, content: [{ type: 'output_text', text: s.text }] } })
        } else send('response.output_item.done', { output_index: i, item: 'call' in s ? { type: 'function_call', id, call_id: `call_${n}_${i}`, name: s.call, arguments: JSON.stringify(s.args) } : { type: 'custom_tool_call', id, call_id: `call_${n}_${i}`, name: s.custom, input: s.input } })
      })
      send('response.completed', { response: { id: `resp_${n}`, usage: { input_tokens: 11, input_tokens_details: null, output_tokens: 7, output_tokens_details: null, total_tokens: 18 } } })
      res.end()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    seen,
    config: ['model_provider="mock"', `model_providers.mock={ name="mock", base_url="http://127.0.0.1:${(server.address() as AddressInfo).port}/v1", wire_api="responses" }`],
    close: () => {
      server.closeAllConnections()
      server.close()
    },
  }
}
