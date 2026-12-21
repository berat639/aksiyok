import { afterEach, describe, expect, it, vi } from 'vitest'
import { assistantApiPath, assistantLogoPath } from './assistant-api-path'
import { fallbackBusinessHost } from './fallback-business'

afterEach(() => vi.unstubAllGlobals())

describe('shared-domain assistant paths', () => {
  it('scopes assistant requests and logos to the selected business', () => {
    vi.stubGlobal('window', { location: { pathname: '/isletme/ornek-klinik' } })
    expect(assistantApiPath('/api/direct-session-config')).toBe('/isletme/ornek-klinik/api/direct-session-config')
    expect(assistantLogoPath('/api/branding/logo/logo.png')).toBe('/isletme/ornek-klinik/api/branding/logo/logo.png')
    expect(assistantLogoPath('/uploads/logo.png')).toBe('/isletme/ornek-klinik/api/branding/legacy/logo.png')
  })

  it('does not alter requests outside the assistant page', () => {
    vi.stubGlobal('window', { location: { pathname: '/panel' } })
    expect(assistantApiPath('/api/direct-session')).toBe('/api/direct-session')
    expect(assistantLogoPath('/uploads/logo.png')).toBe('/uploads/logo.png')
  })

  it('rejects invalid and reserved fallback labels', () => {
    expect(fallbackBusinessHost('ornek-klinik')).toBe('ornek-klinik.aksatmaz.com')
    expect(fallbackBusinessHost('admin')).toBeNull()
    expect(fallbackBusinessHost('other.example')).toBeNull()
    expect(fallbackBusinessHost('-invalid')).toBeNull()
  })
})
