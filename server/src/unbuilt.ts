/** Placeholder for a module that is still being written. Deleted when the last one is done. */
export const unbuilt = <T extends object>(name: string): T =>
  new Proxy({} as T, {
    get: (_target, method) => () => {
      throw new Error(`${name}.${String(method)} isn’t built yet.`)
    },
  })
