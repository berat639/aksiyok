import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const backend = vi.hoisted(() => vi.fn())
vi.mock('@/lib/backend-request', () => ({ fetchBackend: backend }))

import { GET, POST } from './route'

describe('shared-domain assistant proxy', () => {
  afterEach(() => vi.unstubAllEnvs())
  beforeEach(() => {
    backend.mockReset()
    backend.mockResolvedValue(new Response(JSON.stringify({ ok: true }), {
      status: 200, headers: { 'content-type': 'application/json' },
    }))
    vi.stubEnv('INTERNAL_PROXY_SECRET', 'test-proxy-secret')
  })

  it('forwards the selected hostname rather than caller-supplied tenant headers', async () => {
    const req = new NextRequest('https://aksatmaz.com/isletme/alpha/api/direct-session-config', {
      headers: { 'x-voiceai-public-host': 'beta.aksatmaz.com', 'x-voiceai-public-host-signature': 'forged' },
    })
    const response = await GET(req, { params: Promise.resolve({ slug: 'alpha', proxy: ['direct-session-config'] }) })
    expect(response.status).toBe(200)
    const [path, options] = backend.mock.calls[0]!
    expect(path).toBe('/api/direct-session-config')
    expect(options.headers.get('x-voiceai-public-host')).toBe('alpha.aksatmaz.com')
    expect(options.headers.get('x-voiceai-public-host-signature')).not.toBe('forged')
  })

  it('rejects protected APIs and invalid hostnames', async () => {
    const req = new NextRequest('https://aksatmaz.com/isletme/alpha/api/admin/users', { method: 'POST' })
    expect((await POST(req, { params: Promise.resolve({ slug: 'alpha', proxy: ['admin', 'users'] }) })).status).toBe(404)
    expect((await GET(req, { params: Promise.resolve({ slug: 'evil.example', proxy: ['public', 'address'] }) })).status).toBe(404)
    expect(backend).not.toHaveBeenCalled()
  })
})
