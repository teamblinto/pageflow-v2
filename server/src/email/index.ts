import type { Mailer, Services } from '../services'
import { unbuilt } from '../unbuilt'

export const createMailer = (_s: Services): Mailer => unbuilt('mailer')
