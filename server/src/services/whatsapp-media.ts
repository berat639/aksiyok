/**
 * Gelen WhatsApp görsellerini yalnızca bellekte indirir.
 * Görsel içeriği diske, veritabanına veya dosya alanına ASLA yazılmaz; çağıran
 * taraf işi bitince referansı bırakır ve çöp toplayıcı belleği temizler.
 */
import {
  evolutionRequest,
  type IncomingWhatsAppMedia,
  type WhatsAppCredentials,
} from '../integrations/whatsapp'

export const MAX_INBOUND_IMAGE_BYTES = 8 * 1024 * 1024
export const ALLOWED_IMAGE_MIME_TYPES: ReadonlySet<string> = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
])
const META_GRAPH_VERSION = 'v21.0'
const DOWNLOAD_TIMEOUT_MS = 15_000

export interface InMemoryImage {
  data: Buffer
  mimeType: string
}

export type ImageDownloadFailure =
  | 'unsupported_type'
  | 'too_large'
  | 'not_configured'
  | 'download_failed'

export type ImageDownloadResult =
  | { ok: true; image: InMemoryImage }
  | { ok: false; reason: ImageDownloadFailure }

export function normalizeImageMime(raw: unknown): string {
  return typeof raw === 'string' ? raw.split(';')[0]!.trim().toLowerCase() : ''
}

function validateImage(data: Buffer, mimeType: string): ImageDownloadResult {
  if (!ALLOWED_IMAGE_MIME_TYPES.has(mimeType)) return { ok: false, reason: 'unsupported_type' }
  if (data.length === 0) return { ok: false, reason: 'download_failed' }
  if (data.length > MAX_INBOUND_IMAGE_BYTES) return { ok: false, reason: 'too_large' }
  return { ok: true, image: { data, mimeType } }
}

function preflight(media: IncomingWhatsAppMedia): ImageDownloadFailure | null {
  if (media.kind !== 'image') return 'unsupported_type'
  const declared = normalizeImageMime(media.mimeType)
  if (declared && !ALLOWED_IMAGE_MIME_TYPES.has(declared)) return 'unsupported_type'
  if (typeof media.sizeBytes === 'number' && media.sizeBytes > MAX_INBOUND_IMAGE_BYTES) return 'too_large'
  return null
}

interface EvolutionBase64Response {
  base64?: unknown
  mimetype?: unknown
  mimeType?: unknown
}

/** Evolution API v2: POST /chat/getBase64FromMediaMessage/{instance} */
export async function downloadEvolutionImage(
  creds: WhatsAppCredentials,
  media: IncomingWhatsAppMedia,
): Promise<ImageDownloadResult> {
  const early = preflight(media)
  if (early) return { ok: false, reason: early }
  if (!media.ref.keyId) return { ok: false, reason: 'download_failed' }
  try {
    const response = await evolutionRequest<EvolutionBase64Response>(
      creds,
      `/chat/getBase64FromMediaMessage/${encodeURIComponent(creds.instanceName)}`,
      {
        message: {
          key: {
            id: media.ref.keyId,
            ...(media.ref.remoteJid ? { remoteJid: media.ref.remoteJid } : {}),
            fromMe: media.ref.fromMe === true,
          },
        },
        convertToMp4: false,
      },
    )
    const rawBase64 = typeof response?.base64 === 'string' ? response.base64 : ''
    const encoded = rawBase64.replace(/^data:[^;,]+;base64,/, '').replace(/\s+/g, '')
    if (!encoded) return { ok: false, reason: 'download_failed' }
    // Base64 boyut ön kontrolü: çözmeden önce aşırı büyük yükü reddet.
    if (Math.floor((encoded.length * 3) / 4) > MAX_INBOUND_IMAGE_BYTES + 4) return { ok: false, reason: 'too_large' }
    const mimeType = normalizeImageMime(response?.mimetype ?? response?.mimeType) || normalizeImageMime(media.mimeType)
    return validateImage(Buffer.from(encoded, 'base64'), mimeType)
  } catch {
    return { ok: false, reason: 'download_failed' }
  }
}

async function readBoundedBody(response: Response): Promise<Buffer | null> {
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > MAX_INBOUND_IMAGE_BYTES) return null
  if (!response.body) {
    const buf = Buffer.from(await response.arrayBuffer())
    return buf.length > MAX_INBOUND_IMAGE_BYTES ? null : buf
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (!value) continue
    total += value.byteLength
    if (total > MAX_INBOUND_IMAGE_BYTES) {
      await reader.cancel().catch(() => {})
      return null
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks.map(chunk => Buffer.from(chunk)))
}

/** Meta WhatsApp Cloud API: GET /{media-id} → url → yetkili indirme. */
export async function downloadMetaImage(
  accessToken: string | null | undefined,
  media: IncomingWhatsAppMedia,
  fetchImpl: typeof fetch = fetch,
): Promise<ImageDownloadResult> {
  const early = preflight(media)
  if (early) return { ok: false, reason: early }
  const token = (accessToken || '').trim()
  if (!token) return { ok: false, reason: 'not_configured' }
  const mediaId = (media.ref.mediaId || '').trim()
  if (!mediaId || !/^[\w.-]{1,200}$/.test(mediaId)) return { ok: false, reason: 'download_failed' }
  const headers = { Authorization: `Bearer ${token}` }
  try {
    const metaRes = await fetchImpl(`https://graph.facebook.com/${META_GRAPH_VERSION}/${encodeURIComponent(mediaId)}`, {
      headers,
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      redirect: 'error',
    })
    if (!metaRes.ok) return { ok: false, reason: 'download_failed' }
    const meta = (await metaRes.json().catch(() => null)) as { url?: unknown; mime_type?: unknown; file_size?: unknown } | null
    const url = typeof meta?.url === 'string' ? meta.url : ''
    let parsed: URL
    try { parsed = new URL(url) } catch { return { ok: false, reason: 'download_failed' } }
    if (parsed.protocol !== 'https:') return { ok: false, reason: 'download_failed' }
    const declaredSize = Number(meta?.file_size)
    if (Number.isFinite(declaredSize) && declaredSize > MAX_INBOUND_IMAGE_BYTES) return { ok: false, reason: 'too_large' }

    const fileRes = await fetchImpl(parsed.toString(), {
      headers,
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    })
    if (!fileRes.ok) return { ok: false, reason: 'download_failed' }
    const body = await readBoundedBody(fileRes)
    if (!body) return { ok: false, reason: 'too_large' }
    const mimeType = normalizeImageMime(meta?.mime_type)
      || normalizeImageMime(fileRes.headers.get('content-type'))
      || normalizeImageMime(media.mimeType)
    return validateImage(body, mimeType)
  } catch {
    return { ok: false, reason: 'download_failed' }
  }
}
