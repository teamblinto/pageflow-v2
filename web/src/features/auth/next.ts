/**
 * Where to go after signing in: a path on this site, or undefined. Browsers read `//host`,
 * `/\host` and a path with a tab or line break in front of a slash as another site.
 */
export function safeNext(next: string | undefined): string | undefined {
  if (!next || !/^\/(?![/\\])/.test(next) || /[\\\p{Cc}]/u.test(next)) return undefined
  const url = URL.parse(next, location.origin)
  const path = url && `${url.pathname}${url.search}${url.hash}`
  // `/.//host` becomes `//host` only now.
  return url?.origin === location.origin && path && !path.startsWith('//') ? path : undefined
}

/** Addresses that the server answers itself, so the router can't open them. */
export const isServerPath = (path: string) => /^\/(open|media)\//.test(path)
