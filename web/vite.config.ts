import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url))
/** Host and Origin go through as they are: the server decides by them which site is asked for. */
const server = { target: 'http://127.0.0.1:4310', changeOrigin: false }

export default defineConfig(({ mode }) => ({
  plugins: [react()],
  resolve: {
    alias: [
      // `mock` runs the app without a server, for tests. In any other mode nothing imports the mock.
      ...(mode === 'mock' || mode === 'test' ? [{ find: /^@\/api$/, replacement: path('./src/api/mock/index.ts') }] : []),
      { find: /^@\//, replacement: `${path('./src')}/` },
    ],
  },
  // Open http://pageflow.localhost:4300. Browsers send every .localhost name to this machine.
  server: { host: '127.0.0.1', port: 4300, strictPort: true, proxy: { '/api': { ...server, ws: true }, '/media': server, '/open': server } },
  build: {
    outDir: mode === 'mock' ? 'node_modules/.mock' : 'dist',
    emptyOutDir: true,
    // Without this, the HTML parser behind a few member screens would load with every public form.
    rolldownOptions: { treeshake: { moduleSideEffects: [{ test: /[\\/](shared[\\/]src|parse5|entities)[\\/]/, sideEffects: false }] } },
  },
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
    setupFiles: ['./src/test/setup.ts'],
  },
}))
