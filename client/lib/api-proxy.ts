import { NextRequest, NextResponse } from 'next/server'
import { forwardingHeaders, getExternalProtocol, getTenantForwardingHeaders } from '@/lib/forwarded-request'
import { fetchBackend } from '@/lib/backend-request'

export async function handleApiProxy(req: NextRequest, proxyPath: string[], tenantHost?: string, backendPath?: string) {
  const targetPath = `${backendPath || `/api/${(proxyPath || []).join('/')}`}${req.nextUrl.search || ''}`
  const headers = new Headers(req.headers)
  const forwarded = tenantHost
    ? forwardingHeaders(tenantHost, getExternalProtocol(req))
    : getTenantForwardingHeaders(req)
  for (const [name, value] of Object.entries(forwarded)) headers.set(name, value)
  const connectionHeaders = headers.get('connection')?.split(',') ?? []
  for (const name of [...connectionHeaders, 'host', 'connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'te', 'trailer', 'upgrade', 'content-length']) {
    if (name.trim()) headers.delete(name.trim())
  }

  try {
    const options: RequestInit = { method: req.method, headers, redirect: 'manual' }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const body = await req.arrayBuffer()
      if (body.byteLength > 0) options.body = body
    }

    const response = await fetchBackend(targetPath, options)
    const responseHeaders = new Headers()
    response.headers.forEach((value, key) => {
      const lower = key.toLowerCase()
      if (lower !== 'content-encoding' && lower !== 'transfer-encoding' && lower !== 'set-cookie') {
        responseHeaders.set(key, value)
      }
    })
    const setCookies = typeof response.headers.getSetCookie === 'function'
      ? response.headers.getSetCookie()
      : []
    if (setCookies.length > 0) {
      for (const cookie of setCookies) responseHeaders.append('set-cookie', cookie)
    } else {
      const singleCookie = response.headers.get('set-cookie')
      if (singleCookie) responseHeaders.append('set-cookie', singleCookie)
    }
    const isNoBodyStatus = response.status === 204 || response.status === 205 || response.status === 304
    return new NextResponse(isNoBodyStatus ? null : response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: responseHeaders,
    })
  } catch (error) {
    console.error(`[Proxy Error] ${req.method} ${targetPath}`, error)
    return NextResponse.json({ error: 'Proxy failed', details: error instanceof Error ? error.message : 'Unknown error' }, { status: 500 })
  }
}
