import { defineConfig } from 'vitest/config'

// Half the cores: the web tests run at the same time, and these start real browsers and CLIs that have deadlines of their own.
export default defineConfig({ test: { include: ['src/**/*.test.ts', 'test/**/*.test.ts'], testTimeout: 20_000, hookTimeout: 30_000, pool: 'forks', maxWorkers: '50%' } })
