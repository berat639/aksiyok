import { Resolver } from 'node:dns/promises'

type AddressReadiness = { ready: boolean; expiresAt: number }
const cache = new Map<string, AddressReadiness>()
const pending = new Map<string, Promise<boolean>>()

async function hasAuthoritativeAddress(hostname: string): Promise<boolean> {
  const resolver = new Resolver({ timeout: 1500, tries: 1 })
  const nameservers = await resolver.resolveNs('aksatmaz.com')
  const addresses = (await Promise.all(nameservers.map(name => resolver.resolve4(name)))).flat()
  if (!addresses.length) throw new Error('Yetkili DNS sunucusu bulunamadı.')
  resolver.setServers(addresses)
  try {
    return (await resolver.resolve4(hostname)).length > 0
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error
      && (error.code === 'ENOTFOUND' || error.code === 'ENODATA')) return false
    throw error
  }
}

export async function isBusinessAddressReady(hostname: string, clinicId: string): Promise<boolean> {
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.aksatmaz\.com$/.test(hostname)) {
    throw new Error('İşletme adresi geçersiz.')
  }
  const key = `${hostname}:${clinicId}`
  const cached = cache.get(key)
  if (cached && cached.expiresAt > Date.now()) return cached.ready
  const existing = pending.get(key)
  if (existing) return existing

  const probe = (async () => {
    let ready = false
    try {
      if (!await hasAuthoritativeAddress(hostname)) {
        cache.set(key, { ready: false, expiresAt: Date.now() + 20_000 })
        return false
      }
      const response = await fetch(`https://${hostname}/api/public/address`, {
        redirect: 'error',
        signal: AbortSignal.timeout(6000),
        headers: { accept: 'application/json' },
      })
      if (response.ok) {
        const address = await response.json() as { hostname?: unknown; clinicId?: unknown }
        ready = address.hostname === hostname && address.clinicId === clinicId
      }
    } catch (error) {
      console.warn('[Business address] Readiness probe failed:', hostname, error instanceof Error ? error.message : error)
    }
    cache.set(key, { ready, expiresAt: Date.now() + 20_000 })
    return ready
  })()
  pending.set(key, probe)
  try {
    return await probe
  } finally {
    pending.delete(key)
  }
}
