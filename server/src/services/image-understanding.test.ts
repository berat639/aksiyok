import { describe, expect, mock, test } from 'bun:test'
import {
  buildImageInsightInstruction,
  extractImageInsights,
  hasSearchableInsights,
  isSensitiveIdentifier,
  sanitizeImageInsights,
} from './image-understanding'

const image = { data: Buffer.from([0xff, 0xd8, 0xff]), mimeType: 'image/jpeg' }

describe('sanitizeImageInsights', () => {
  test('boşlukları temizler, tekrarları ayıklar ve liste sınırını uygular', () => {
    const result = sanitizeImageInsights({
      okunan_metin: '  BOSCH   GSB 13 RE\nSTK-4821 ',
      kodlar: ['STK-4821', 'stk-4821', 'X', ...Array.from({ length: 20 }, (_, i) => `KOD-${i}`)],
      anahtar_kelimeler: ['Bosch', 'Matkap', 'bosch'],
      gorsel_aciklamasi: 'Ürün etiketi',
      muhtemel_niyet: 'ürün/stok sorgusu',
    })
    expect(result.okunanMetin).toBe('BOSCH GSB 13 RE STK-4821')
    expect(result.kodlar[0]).toBe('STK-4821')
    expect(result.kodlar).not.toContain('X')
    expect(result.kodlar.length).toBe(10)
    expect(result.anahtarKelimeler).toEqual(['Bosch', 'Matkap'])
  })

  test('kart numarası, T.C. kimlik ve IBAN gibi hassas değerleri kodlardan çıkarır', () => {
    expect(isSensitiveIdentifier('4539 1488 0343 6467')).toBe(true)
    expect(isSensitiveIdentifier('10000000146')).toBe(true)
    expect(isSensitiveIdentifier('12345678901')).toBe(false)
    expect(isSensitiveIdentifier('TR33 0006 1005 1978 6457 8413 26')).toBe(true)
    expect(isSensitiveIdentifier('STK-4821')).toBe(false)
    expect(isSensitiveIdentifier('8690000123456')).toBe(false)
    const result = sanitizeImageInsights({ kodlar: ['4539148803436467', 'STK-1'] })
    expect(result.kodlar).toEqual(['STK-1'])
  })

  test('bozuk girdide güvenli boş sonuç döner', () => {
    const empty = sanitizeImageInsights(null)
    expect(empty.kodlar).toEqual([])
    expect(hasSearchableInsights(empty)).toBe(false)
  })
})

describe('buildImageInsightInstruction', () => {
  test('işletmenin kendi tablo ve sütun adlarını istem içine koyar', () => {
    const instruction = buildImageInsightInstruction('- Stok (Stok Kodu, Ürün Adı, Fiyat)\n- Araçlar (Plaka, Model)')
    expect(instruction).toContain('Stok (Stok Kodu, Ürün Adı, Fiyat)')
    expect(instruction).toContain('Araçlar (Plaka, Model)')
    expect(instruction).toContain('uydurma')
  })
})

describe('extractImageInsights', () => {
  test('görseli inlineData olarak gönderir ve JSON yanıtı ayrıştırır', async () => {
    const generateContent = mock(async (_req: unknown) => ({
      text: JSON.stringify({ okunan_metin: 'STK-4821', kodlar: ['STK-4821'], anahtar_kelimeler: ['Matkap'], gorsel_aciklamasi: 'Etiket', muhtemel_niyet: 'stok sorgusu' }),
    }))
    const result = await extractImageInsights(
      { image, tablesSummary: '- Stok (Stok Kodu)' },
      { ai: { models: { generateContent } } as never, models: ['model-a'] },
    )
    expect(result.kodlar).toEqual(['STK-4821'])
    const request = generateContent.mock.calls[0]![0] as { model: string; contents: Array<{ parts: Array<Record<string, any>> }>; config: Record<string, unknown> }
    expect(request.model).toBe('model-a')
    expect(request.contents[0]!.parts[0]!.inlineData).toEqual({ mimeType: 'image/jpeg', data: image.data.toString('base64') })
    expect(request.config.responseMimeType).toBe('application/json')
  })

  test('ilk model başarısız olursa yedek modele geçer', async () => {
    let call = 0
    const generateContent = mock(async () => {
      call++
      if (call === 1) throw new Error('503 unavailable')
      return { text: '```json\n{"okunan_metin":"","kodlar":["A-1"],"anahtar_kelimeler":[],"gorsel_aciklamasi":"","muhtemel_niyet":""}\n```' }
    })
    const result = await extractImageInsights(
      { image, tablesSummary: '' },
      { ai: { models: { generateContent } } as never, models: ['model-a', 'model-b'] },
    )
    expect(result.kodlar).toEqual(['A-1'])
    expect(generateContent).toHaveBeenCalledTimes(2)
  })

  test('tüm modeller başarısızsa hata fırlatır', async () => {
    const generateContent = mock(async () => ({ text: 'json değil' }))
    await expect(extractImageInsights(
      { image, tablesSummary: '' },
      { ai: { models: { generateContent } } as never, models: ['model-a'] },
    )).rejects.toThrow()
  })
})
