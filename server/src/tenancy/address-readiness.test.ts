import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test'
import { Resolver } from 'node:dns/promises'
import { isBusinessAddressReady } from './address-readiness'

afterEach(() => mock.restore())

describe('business address readiness', () => {
  test('does not query the public hostname before authoritative DNS has a record', async () => {
    spyOn(Resolver.prototype, 'resolveNs').mockResolvedValue(['ns.example'])
    spyOn(Resolver.prototype, 'setServers').mockImplementation(() => {})
    spyOn(Resolver.prototype, 'resolve4')
      .mockResolvedValueOnce(['192.0.2.1'])
      .mockRejectedValueOnce(Object.assign(new Error('not found'), { code: 'ENOTFOUND' }))
    const fetchSpy = spyOn(globalThis, 'fetch')
    expect(await isBusinessAddressReady('pending-test.aksatmaz.com', 'clinic-1')).toBe(false)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  test('requires an HTTPS response identifying the expected business', async () => {
    spyOn(Resolver.prototype, 'resolveNs').mockResolvedValue(['ns.example'])
    spyOn(Resolver.prototype, 'setServers').mockImplementation(() => {})
    spyOn(Resolver.prototype, 'resolve4').mockResolvedValue(['192.0.2.1'])
    const body = JSON.stringify({ hostname: 'ready-test.aksatmaz.com', clinicId: 'clinic-2' })
    const fetchSpy = spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(body))
      .mockResolvedValueOnce(new Response(body))
    expect(await isBusinessAddressReady('ready-test.aksatmaz.com', 'clinic-2')).toBe(true)
    expect(await isBusinessAddressReady('ready-test.aksatmaz.com', 'different-clinic')).toBe(false)
    expect(fetchSpy).toHaveBeenCalledTimes(2)
  })
})
