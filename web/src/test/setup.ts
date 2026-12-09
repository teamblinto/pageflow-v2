import { beforeEach } from 'vitest'
import { resetStore } from '@/api/mock/store'

// No simulated network delay in tests.
beforeEach(async () => {
  localStorage.setItem('pf-dev', JSON.stringify({ latency: 'instant', failures: 'off' }))
  localStorage.removeItem('pf-mock-session')
  await resetStore()
})
