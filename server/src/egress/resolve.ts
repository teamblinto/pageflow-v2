import { lookup } from 'node:dns/promises'
import * as net from 'node:net'
import { EgressError, normalizeHost, type EgressPolicy } from './policy'

/** Every address of a name. Tests replace it. */
export type Resolver = (host: string) => Promise<string[]>
const DNS_TIMEOUT_MS = 5000

const system: Resolver = async (host) => (await lookup(host, { all: true, verbatim: true })).map((a) => a.address)

export interface Target {
  host: string
  port: number
  /** Connect to this and nothing else. Asking DNS again could give another answer. */
  address: string
}

/**
 * Checks a host once and pins the address. One refused address refuses the name: mixing
 * public and private answers is how DNS rebinding works, and no real site does it.
 */
export async function resolveTarget(input: string, port: number, o: { policy: EgressPolicy; resolver?: Resolver | undefined }): Promise<Target> {
  const { policy, resolver = system } = o
  const host = normalizeHost(input)
  const refuse = (why: string | null) => {
    if (why !== null) throw new EgressError('blocked', `${host || 'This address'} can’t be opened: ${why}.`)
  }
  refuse(host ? policy.host(host) : 'it has no host')
  refuse(policy.port(port))
  if (net.isIP(host)) {
    refuse(policy.address(host))
    return { host, port, address: host }
  }
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<string[]>((resolve) => {
    timer = setTimeout(() => resolve([]), DNS_TIMEOUT_MS)
  })
  const addresses = await Promise.race([resolver(host).catch((): string[] => []), late]).finally(() => clearTimeout(timer))
  for (const address of addresses) refuse(policy.address(address))
  // The container has no IPv6.
  const address = addresses.find((a) => net.isIPv4(a)) ?? addresses[0]
  if (!address) throw new EgressError('dns_failed', `${host} wasn’t found.`)
  return { host, port, address }
}
