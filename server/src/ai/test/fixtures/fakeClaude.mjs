// The parts of `claude auth` that sign-in uses. It keeps its login where the real one does.
/* global process, console */
import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const { CLAUDE_CONFIG_DIR, CLAUDE_CODE_OAUTH_TOKEN } = process.env
const file = join(CLAUDE_CONFIG_DIR, '.credentials.json')
const command = process.argv.slice(2).join(' ')
writeFileSync(join(CLAUDE_CONFIG_DIR, 'last-env.json'), JSON.stringify(process.env))

if (command === 'auth status --json') {
  const status = CLAUDE_CODE_OAUTH_TOKEN ? { loggedIn: true, authMethod: 'oauth_token', apiProvider: 'firstParty' } : existsSync(file) ? { loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', email: 'owner@example.com', subscriptionType: 'max' } : { loggedIn: false, authMethod: 'none', apiProvider: 'firstParty' }
  console.log(JSON.stringify(status))
  process.exitCode = status.loggedIn ? 0 : 1
} else if (command === 'auth login --claudeai') {
  console.log('Opening browser to sign in…\nIf it didn’t open, visit: https://claude.com/cai/oauth/authorize?code=true&state=abc\n')
  createInterface({ input: process.stdin }).once('line', (code) => {
    if (code === 'good-code#state') writeFileSync(file, '{}')
    process.exit(code === 'good-code#state' ? 0 : 1)
  })
} else if (command === 'auth logout') rmSync(file, { force: true })
else {
  // It can't answer a turn. What it says about that is longer than what is kept, and begins inside a token.
  process.stderr.write(`sk-ant-oat01-${'a'.repeat(3990)} token sk-ant-oat01-abcdefghijkl`)
  process.exitCode = 2
}
