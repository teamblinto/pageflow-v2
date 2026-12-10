import { Hono, type Context } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { FIGMA_CALLBACK, FLOW_MS, type FigmaOutcome } from '.'
import type { AppEnv } from '../http/context'
import type { Services } from '../services'

const PURPOSE = 'figma-connect'

/** The way to Figma and back. `figma.connect` comes first and decides with which app. */
export function figmaRoutes(s: Services): Hono<AppEnv> {
  const { origin } = s.config.app
  const cookieName = s.config.secureCookies ? '__Host-pageflow-figma' : 'pageflow-figma'
  // Lax, because the way back starts on Figma's site.
  const cookie = { path: '/', secure: s.config.secureCookies, httpOnly: true, sameSite: 'Lax' } as const
  const back = (c: Context<AppEnv>, outcome: FigmaOutcome) => c.redirect(`${origin}/settings/connections?figma=${outcome}`)

  return new Hono<AppEnv>()
    .get('/api/figma/start', (c) => {
      const { maybeActor, session } = c.get('rc')
      const flow = maybeActor && session && s.figma.begin(maybeActor.userId, session.idHash)
      if (!flow) return back(c, 'expired')
      setCookie(c, cookieName, s.signer.sign(PURPOSE, { state: flow.state }, FLOW_MS).token, { ...cookie, maxAge: FLOW_MS / 1000 })
      return c.redirect(flow.url)
    })
    .get(FIGMA_CALLBACK, async (c) => {
      const { maybeActor, session } = c.get('rc')
      const started = s.signer.verify<{ state: string }>(PURPOSE, getCookie(c, cookieName) ?? '')
      deleteCookie(c, cookieName, cookie)
      // Only the member and the browser that started can finish, or someone could put their own Figma account behind another person's login.
      if (!maybeActor || !session || !started) return back(c, 'expired')
      return back(c, await s.figma.finish(maybeActor.userId, session.idHash, started.state, c.req.query()))
    })
}
