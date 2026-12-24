import { afterEach, describe, expect, mock, test } from 'bun:test'
import type { IncomingWhatsAppMedia } from '../integrations/whatsapp'
import { downloadEvolutionImage, downloadMetaImage, MAX_INBOUND_IMAGE_BYTES } from './whatsapp-media'

const originalFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = originalFetch
})

const creds = { baseUrl: 'https://evo.example.com', apiKey: 'evo-key', instanceName: 'voiceai-1' }
const evolutionMedia: IncomingWhatsAppMedia = {
  kind: 'image',
  mimeType: 'image/jpeg',
  caption: null,
  provider: 'evolution',
  ref: { keyId: 'KEY1', remoteJid: '905551112233@s.whatsapp.net', fromMe: false },
  sizeBytes: 1000,
}
const metaMedia: IncomingWhatsAppMedia = {
  kind: 'image', mimeType: 'image/png', caption: null, provider: 'meta', ref: { mediaId: 'MEDIA-1' }, sizeBytes: null,
}
const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x01, 0x02, 0x03])

describe('Evolution görsel indirme (yalnızca bellek)', () => {
  test('getBase64FromMediaMessage uç noktasını mesaj anahtarıyla çağırır ve Buffer döndürür', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = []
    globalThis.fetch = mock(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init || {} })
      return new Response(JSON.stringify({ base64: `data:image/jpeg;base64,${jpegBytes.toString('base64')}`, mimetype: 'image/jpeg' }), { status: 200 })
    }) as unknown as typeof fetch

    const result = await downloadEvolutionImage(creds, evolutionMedia)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.image.mimeType).toBe('image/jpeg')
    expect(result.image.data.equals(jpegBytes)).toBe(true)
    expect(calls[0]!.url).toBe('https://evo.example.com/chat/getBase64FromMediaMessage/voiceai-1')
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({
      message: { key: { id: 'KEY1', remoteJid: '905551112233@s.whatsapp.net', fromMe: false } },
      convertToMp4: false,
    })
  })

  test('bildirilen boyut sınırı aşarsa indirme denemez', async () => {
    const fetchMock = mock(async () => new Response('{}'))
    globalThis.fetch = fetchMock as unknown as typeof fetch
    const result = await downloadEvolutionImage(creds, { ...evolutionMedia, sizeBytes: MAX_INBOUND_IMAGE_BYTES + 1 })
    expect(result).toEqual({ ok: false, reason: 'too_large' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test('desteklenmeyen tür ve sunucu hatası güvenli şekilde reddedilir', async () => {
    expect(await downloadEvolutionImage(creds, { ...evolutionMedia, mimeType: 'image/gif' })).toEqual({ ok: false, reason: 'unsupported_type' })
    globalThis.fetch = mock(async () => new Response('err', { status: 500 })) as unknown as typeof fetch
    expect(await downloadEvolutionImage(creds, evolutionMedia)).toEqual({ ok: false, reason: 'download_failed' })
  })
})

describe('Meta görsel indirme (yalnızca bellek)', () => {
  test('medya kimliğinden URL alır ve yetkili isteğiyle indirir', async () => {
    const urls: string[] = []
    const fetchImpl = mock(async (url: string | URL | Request, init?: RequestInit) => {
      urls.push(String(url))
      expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer meta-token')
      if (String(url).startsWith('https://graph.facebook.com/')) {
        return new Response(JSON.stringify({ url: 'https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1', mime_type: 'image/png', file_size: 7 }))
      }
      return new Response(jpegBytes, { status: 200, headers: { 'content-type': 'image/png' } })
    }) as unknown as typeof fetch

    const result = await downloadMetaImage('meta-token', metaMedia, fetchImpl)
    expect(result.ok).toBe(true)
    expect(urls[0]).toBe('https://graph.facebook.com/v21.0/MEDIA-1')
    expect(urls[1]).toContain('lookaside.fbsbx.com')
  })

  test('erişim anahtarı yoksa yapılandırılmamış döner, http adresini reddeder', async () => {
    expect(await downloadMetaImage('', metaMedia)).toEqual({ ok: false, reason: 'not_configured' })
    const fetchImpl = mock(async () => new Response(JSON.stringify({ url: 'http://insecure.example.com/x', mime_type: 'image/png' }))) as unknown as typeof fetch
    expect(await downloadMetaImage('meta-token', metaMedia, fetchImpl)).toEqual({ ok: false, reason: 'download_failed' })
  })
})
