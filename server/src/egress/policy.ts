import * as net from 'node:net'
import * as os from 'node:os'
import { ApiError } from '@pageflow/shared'
import type { Config } from '../config'

/**
 * Which addresses the AI may reach from here: public ones on the web's ports, never this
 * machine, its network or our own sites. Ported from bitz, which took the ranges from
 * T3 Code's publicProxy.ts (MIT License, Copyright (c) T3 Tools Inc.).
 */
export interface EgressPolicy {
  /** Each returns why not, or null. */
  host: (host: string) => string | null
  address: (address: string) => string | null
  port: (port: number) => string | null
}

export type EgressReason = 'bad_url' | 'blocked' | 'dns_failed' | 'connect_failed' | 'too_many_redirects' | 'too_large' | 'timeout' | 'not_a_page'
/** A refused or failed request. The message is safe to show to a member and to the AI. */
export class EgressError extends ApiError {
  constructor(
    readonly reason: EgressReason,
    message: string,
  ) {
    super('invalid', message)
  }
}

function blockList(family: 'ipv4' | 'ipv6', ...subnets: [string, number][]): net.BlockList {
  const list = new net.BlockList()
  for (const [network, prefix] of subnets) list.addSubnet(network, prefix, family)
  return list
}
const PRIVATE_V4 = blockList(
  'ipv4',
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  // Link-local, with the metadata service of every cloud.
  ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
)
const PUBLIC_V6 = blockList('ipv6', ['2000::', 3])
const SPECIAL_V6 = blockList('ipv6', ['2001::', 23], ['2001:db8::', 32], ['3fff::', 20])
/** These carry an IPv4 address, which decides. */
const MAPPED = blockList('ipv6', ['::ffff:0:0', 96])
const NAT64 = blockList('ipv6', ['64:ff9b::', 96])
const SIX_TO_FOUR = blockList('ipv6', ['2002::', 16])

/** The eight groups of an IPv6 address, with `::` and a dotted end written out. */
function groups(address: string): number[] {
  const dotted = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(address)
  const pair = (a: string | undefined, b: string | undefined) => ((Number(a) << 8) | Number(b)).toString(16)
  const text = dotted ? `${address.slice(0, dotted.index)}${pair(dotted[1], dotted[2])}:${pair(dotted[3], dotted[4])}` : address
  const [head = '', tail] = text.split('::')
  const left = head ? head.split(':') : []
  const right = tail ? tail.split(':') : []
  const zeros = tail === undefined ? 0 : 8 - left.length - right.length
  return [...left, ...Array<string>(zeros).fill('0'), ...right].map((g) => Number.parseInt(g, 16))
}
function embeddedV4(address: string): string | null {
  const at = MAPPED.check(address, 'ipv6') || NAT64.check(address, 'ipv6') ? 6 : SIX_TO_FOUR.check(address, 'ipv6') ? 1 : null
  if (at === null) return null
  const [high = 0, low = 0] = groups(address).slice(at)
  return [high >> 8, high & 0xff, low >> 8, low & 0xff].join('.')
}

let own: { at: number; list: net.BlockList } | null = null
/** Public addresses of this machine count as its own too. */
function isOwn(address: string, family: 'ipv4' | 'ipv6'): boolean {
  if (!own || Date.now() - own.at > 30_000) {
    own = { at: Date.now(), list: new net.BlockList() }
    for (const entry of Object.values(os.networkInterfaces()).flat()) if (entry) own.list.addAddress(entry.address.split('%', 1)[0] ?? '', entry.family === 'IPv6' ? 'ipv6' : 'ipv4')
  }
  return own.list.check(address, family)
}

export function addressProblem(input: string): string | null {
  const address = input.split('%', 1)[0] ?? ''
  const refused = 'it isn’t a public address'
  if (net.isIPv4(address)) return PRIVATE_V4.check(address, 'ipv4') || isOwn(address, 'ipv4') ? refused : null
  if (!net.isIPv6(address) || isOwn(address, 'ipv6')) return refused
  const v4 = embeddedV4(address)
  if (v4 !== null) return addressProblem(v4)
  return PUBLIC_V6.check(address, 'ipv6') && !SPECIAL_V6.check(address, 'ipv6') ? null : refused
}

export const normalizeHost = (host: string): string => host.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')

/** Our own three sites are refused by name, because behind a proxy they can have any public address. */
export function createPolicy(config: Pick<Config, 'app' | 'public' | 'private'>): EgressPolicy {
  const sites = [config.app, config.public, config.private].map((site) => new URL(site.origin).hostname)
  return {
    host: (host) => {
      if (sites.includes(host)) return 'it is one of this workspace’s own sites'
      return net.isIP(host) || (host.includes('.') && !host.endsWith('.localhost')) ? null : 'it isn’t a public name'
    },
    address: addressProblem,
    port: (port) => (port === 80 || port === 443 ? null : 'only ports 80 and 443 are allowed'),
  }
}
