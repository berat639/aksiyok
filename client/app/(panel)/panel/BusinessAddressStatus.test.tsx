// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BusinessAddressCard, useBusinessAddressStatus } from './BusinessAddressStatus'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

describe('business address status', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.useFakeTimers()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('only probes the device after the server reports readiness, and retries until the business matches', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ hostname: 'alpha.aksatmaz.com', ready: false }))
      .mockResolvedValueOnce(Response.json({ hostname: 'alpha.aksatmaz.com', ready: true }))
      .mockRejectedValueOnce(new Error('DNS unavailable'))
      .mockResolvedValueOnce(Response.json({ hostname: 'alpha.aksatmaz.com', ready: true }))
      .mockResolvedValueOnce(Response.json({ hostname: 'alpha.aksatmaz.com', clinicId: 'other' }))
      .mockResolvedValueOnce(Response.json({ hostname: 'alpha.aksatmaz.com', ready: true }))
      .mockResolvedValueOnce(Response.json({ hostname: 'alpha.aksatmaz.com', clinicId: 'clinic-1' }))
    vi.stubGlobal('fetch', fetchMock)
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    function Status() {
      return <BusinessAddressCard status={useBusinessAddressStatus('clinic-1')} />
    }

    await act(async () => { root.render(<Status />) })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(container.textContent).toContain('hazırlanıyor')
    expect(container.querySelector('a')?.getAttribute('href')).toContain('/isletme/alpha')

    await act(async () => { await vi.advanceTimersByTimeAsync(20_000) })
    expect(container.textContent).toContain('bu cihazda açılması bekleniyor')
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000) })
    expect(container.textContent).toContain('bu cihazda açılması bekleniyor')
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000) })
    const link = container.querySelector('a')
    expect(link?.getAttribute('href')).toBe('https://alpha.aksatmaz.com/')
    expect(link?.getAttribute('target')).toBe('_blank')
    warning.mockRestore()
  })
})
