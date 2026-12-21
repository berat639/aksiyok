import { NextRequest, NextResponse } from 'next/server'
import { handleApiProxy } from '@/lib/api-proxy'
import { requestEphemeralLiveToken } from '@/lib/direct-session'
import { fallbackBusinessHost } from '@/lib/fallback-business'

type Params = { params: Promise<{ slug: string; proxy: string[] }> }

async function handle(req: NextRequest, { params }: Params) {
  const { slug, proxy } = await params
  const host = fallbackBusinessHost(slug)
  if (!host) return NextResponse.json({ error: 'İşletme bulunamadı.' }, { status: 404 })
  if (process.env.NODE_ENV === 'production' && !process.env.INTERNAL_PROXY_SECRET?.trim()) {
    console.error('[Business fallback] Internal proxy secret is not configured')
    return NextResponse.json({ error: 'İşletme servisine ulaşılamıyor.' }, { status: 503 })
  }
  const path = proxy.join('/')
  const legacyLogo = /^branding\/legacy\/([a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)*)$/.exec(path)
  const allowed = path === 'public/address' || path === 'direct-session-config'
    || path === 'direct-session' || path === 'web-assistant/chat'
    || /^branding\/logo\/[a-zA-Z0-9._-]+$/.test(path) || Boolean(legacyLogo)
    || /^flow-sessions(?:\/[a-zA-Z0-9-]+(?:\/(?:events|actions))?)?$/.test(path)
    || /^tools\/[a-z0-9-]+$/.test(path)
  if (!allowed) return NextResponse.json({ error: 'Sayfa bulunamadı.' }, { status: 404 })
  if (path === 'direct-session') return requestEphemeralLiveToken(req, host)
  if (legacyLogo) {
    if (req.method !== 'GET' || legacyLogo[1]!.split('/').some(part => part === '.' || part === '..')) {
      return NextResponse.json({ error: 'Sayfa bulunamadı.' }, { status: 404 })
    }
    return handleApiProxy(req, proxy, host, `/uploads/${legacyLogo[1]}`)
  }
  return handleApiProxy(req, proxy, host)
}

export const GET = handle
export const POST = handle
export const DELETE = handle
