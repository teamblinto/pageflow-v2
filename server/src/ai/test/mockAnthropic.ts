import * as http from 'node:http'
import type { AddressInfo } from 'node:net'

export interface SeenRequest {
  system: string
  /** The text of the last user message, tool results included. */
  user: string
  tools: string[]
  model: string
  headers: http.IncomingHttpHeaders
}
type Block = { type: 'text'; text: string } | { type: 'tool_use'; name: string; input: unknown }
type Answer = Block[] | { status: number; error: string; headers?: Record<string, string> }

const text = (content: unknown): string => (typeof content === 'string' ? content : Array.isArray(content) ? content.map((b: { text?: string; content?: unknown }) => b.text ?? text(b.content ?? '')).join('\n') : '')

/** Anthropic's Messages API on this machine, so the real CLI can run without a login or the internet. */
export async function mockAnthropic(answer: (request: SeenRequest, n: number) => Answer) {
  const seen: SeenRequest[] = []
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (d: Buffer) => (raw += d.toString()))
    req.on('end', () => {
      if (!req.url?.startsWith('/v1/messages') || req.url.includes('count_tokens')) return void res.writeHead(404, { 'content-type': 'application/json' }).end('{}')
      const body = JSON.parse(raw) as { system?: unknown; messages: { role: string; content: unknown }[]; tools?: { name: string }[]; model: string }
      const request: SeenRequest = { system: text(body.system), user: text(body.messages.findLast((m) => m.role === 'user')?.content), tools: (body.tools ?? []).map((t) => t.name), model: body.model, headers: req.headers }
      seen.push(request)
      const reply = answer(request, seen.length)
      if (!Array.isArray(reply)) return void res.writeHead(reply.status, { 'content-type': 'application/json', ...reply.headers }).end(JSON.stringify({ type: 'error', error: { type: reply.error, message: reply.error } }))
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
      send('message_start', { message: { id: `msg_${seen.length}`, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } })
      reply.forEach((block, index) => {
        const tool = block.type === 'tool_use'
        send('content_block_start', { index, content_block: tool ? { type: 'tool_use', id: `toolu_${seen.length}_${index}`, name: block.name, input: {} } : { type: 'text', text: '' } })
        for (const part of tool ? [JSON.stringify(block.input)] : (block.text.match(/\S+\s*/g) ?? [])) send('content_block_delta', { index, delta: tool ? { type: 'input_json_delta', partial_json: part } : { type: 'text_delta', text: part } })
        send('content_block_stop', { index })
      })
      send('message_delta', { delta: { stop_reason: reply.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 7 } })
      send('message_stop', {})
      res.end()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    seen,
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => {
      server.closeAllConnections()
      server.close()
    },
  }
}
