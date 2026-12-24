/**
 * Görseldeki yazıları ayırıp anlamlandırır (OCR + anlam çıkarımı).
 * Görsel yalnızca bu çağrı boyunca bellekte bulunur; hiçbir yere kaydedilmez.
 * Tek senaryoya bağlı değildir: işletmenin kendi tablo/sütun adları istemle verilir,
 * hangi tanımlayıcıların önemli olduğuna model bu bağlama göre karar verir.
 */
import { Type, type GoogleGenAI } from '@google/genai'
import type { InMemoryImage } from './whatsapp-media'

export interface ImageInsights {
  /** Görselde okunabilen yazının kısaltılmış hali. */
  okunanMetin: string
  /** Stok/ürün kodu, barkod, seri/model no, plaka, ilan/poliçe/sipariş no vb. */
  kodlar: string[]
  /** Marka, ürün adı, kategori gibi aramaya uygun kelimeler. */
  anahtarKelimeler: string[]
  /** Görselin tek cümlelik açıklaması. */
  gorselAciklamasi: string
  /** Müşterinin olası amacı (ör. "ürün/stok sorgusu"). */
  muhtemelNiyet: string
}

export const EMPTY_IMAGE_INSIGHTS: ImageInsights = {
  okunanMetin: '',
  kodlar: [],
  anahtarKelimeler: [],
  gorselAciklamasi: '',
  muhtemelNiyet: '',
}

const MAX_LIST_ITEMS = 10
const MAX_READ_TEXT = 1_500
const DEFAULT_TIMEOUT_MS = 20_000

const RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    okunan_metin: { type: Type.STRING },
    kodlar: { type: Type.ARRAY, items: { type: Type.STRING } },
    anahtar_kelimeler: { type: Type.ARRAY, items: { type: Type.STRING } },
    gorsel_aciklamasi: { type: Type.STRING },
    muhtemel_niyet: { type: Type.STRING },
  },
  required: ['okunan_metin', 'kodlar', 'anahtar_kelimeler', 'gorsel_aciklamasi', 'muhtemel_niyet'],
}

export function buildImageInsightInstruction(tablesSummary: string): string {
  const tables = tablesSummary.trim()
  return [
    'Sen bir işletmenin WhatsApp asistanı için görsel okuma yardımcısısın.',
    'Görevin: müşterinin gönderdiği görseldeki tüm okunabilir yazıları ayırmak ve işletmenin veri tablolarında aranabilecek değerleri çıkarmak.',
    tables
      ? `Bu işletmenin veri tabloları ve sütunları:\n${tables}\nBu sütunlarda karşılığı olabilecek değerlere (kod, numara, ad, plaka vb.) öncelik ver.`
      : 'İşletmenin tablo yapısı bilinmiyor; genel tanımlayıcılara (ürün/stok kodu, barkod, seri/model no, plaka, sipariş/ilan/poliçe no, marka, ürün adı) odaklan.',
    'Kurallar:',
    '- Yalnızca görselde gerçekten yazan değerleri yaz; tahmin etme, tamamlama veya uydurma.',
    '- Okunamayan veya emin olmadığın karakterleri ekleme; emin değilsen o değeri hiç yazma.',
    '- "kodlar": harf/rakam karışık tanımlayıcılar ve numaralar (ör. STK-4821, 8690000123456, 34ABC123). Görseldeki yazımı koru.',
    '- "anahtar_kelimeler": marka, ürün/hizmet adı, model, kategori. Genel kelimeler (ör. "fiyat", "adet") ekleme.',
    `- Her listede en fazla ${MAX_LIST_ITEMS} öğe olsun.`,
    '- Görselde yazı yoksa okunan_metin boş, listeler boş olsun; yalnızca gorsel_aciklamasi doldur.',
    '- Kişisel veri (T.C. kimlik no, kart numarası, IBAN) görürsen kodlara EKLEME.',
    '- Tüm açıklamalar Türkçe olsun.',
  ].join('\n')
}

function cleanList(raw: unknown, minLen: number, maxLen: number): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const value = item.replace(/\s+/g, ' ').trim()
    if (value.length < minLen || value.length > maxLen) continue
    const key = value.toLocaleLowerCase('tr-TR')
    if (seen.has(key)) continue
    seen.add(key)
    out.push(value)
    if (out.length >= MAX_LIST_ITEMS) break
  }
  return out
}

function isValidTckn(digits: string): boolean {
  if (!/^[1-9]\d{10}$/.test(digits)) return false
  const d = digits.split('').map(Number)
  const odd = d[0]! + d[2]! + d[4]! + d[6]! + d[8]!
  const even = d[1]! + d[3]! + d[5]! + d[7]!
  const tenth = ((odd * 7 - even) % 10 + 10) % 10
  const eleventh = d.slice(0, 10).reduce((sum, n) => sum + n, 0) % 10
  return d[9] === tenth && d[10] === eleventh
}

function passesLuhn(digits: string): boolean {
  let sum = 0
  for (let i = 0; i < digits.length; i++) {
    let n = Number(digits[digits.length - 1 - i])
    if (i % 2 === 1) {
      n *= 2
      if (n > 9) n -= 9
    }
    sum += n
  }
  return sum % 10 === 0
}

/** Kart numarası / T.C. kimlik / IBAN gibi hassas kalıpları kod listesinden çıkarır. */
export function isSensitiveIdentifier(value: string): boolean {
  const compact = value.replace(/[\s-]/g, '')
  if (/^TR\d{24}$/i.test(compact)) return true
  if (/^\d{15,16}$/.test(compact) && passesLuhn(compact)) return true
  if (isValidTckn(compact)) return true
  return false
}

export function sanitizeImageInsights(raw: unknown): ImageInsights {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const text = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '')
  return {
    okunanMetin: text(r.okunan_metin ?? r.okunanMetin, MAX_READ_TEXT),
    kodlar: cleanList(r.kodlar, 2, 64).filter(code => !isSensitiveIdentifier(code)),
    anahtarKelimeler: cleanList(r.anahtar_kelimeler ?? r.anahtarKelimeler, 2, 60),
    gorselAciklamasi: text(r.gorsel_aciklamasi ?? r.gorselAciklamasi, 300),
    muhtemelNiyet: text(r.muhtemel_niyet ?? r.muhtemelNiyet, 120),
  }
}

function parseJsonText(raw: string | undefined): unknown {
  if (!raw) return null
  const trimmed = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/, '').trim()
  try { return JSON.parse(trimmed) } catch { return null }
}

async function withTimeout<T>(promise: Promise<T>, ms: number, controller: AbortController): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort()
          reject(new Error(`Görsel okuma süresi aşıldı (${ms}ms)`))
        }, ms)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export interface ExtractImageInsightsInput {
  image: InMemoryImage
  caption?: string | null
  tablesSummary: string
  clinicId?: string
}

export interface ExtractImageInsightsDeps {
  ai?: Pick<GoogleGenAI, 'models'>
  models?: string[]
  timeoutMs?: number
  /** Testlerde veritabanına yazmamak için değiştirilebilir. */
  recordUsage?: (usage: { clinicId?: string; promptTokens: number; responseTokens: number; totalTokens: number }) => Promise<void>
}

async function defaultRecordUsage(usage: { clinicId?: string; promptTokens: number; responseTokens: number; totalTokens: number }) {
  const { recordAiTokenUsage } = await import('../db/repositories/ai-usage')
  await recordAiTokenUsage({ ...usage, source: 'whatsapp', callCount: 1 })
}

export async function extractImageInsights(
  input: ExtractImageInsightsInput,
  deps: ExtractImageInsightsDeps = {},
): Promise<ImageInsights> {
  const ai = deps.ai ?? await (await import('./gemini-client')).getGeminiClient(input.clinicId)
  const models = deps.models && deps.models.length > 0
    ? deps.models
    : (await import('./whatsapp-live')).resolveWhatsAppTextModelCandidates()
  const recordUsage = deps.recordUsage ?? defaultRecordUsage
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const caption = (input.caption || '').trim()
  const userText = caption
    ? `Müşteri görselle birlikte şu notu yazdı: "${caption.slice(0, 500)}". Görseli oku ve JSON döndür.`
    : 'Müşteri yalnızca bu görseli gönderdi. Görseli oku ve JSON döndür.'

  let lastError: unknown
  for (const model of models) {
    const controller = new AbortController()
    try {
      const response = await withTimeout(
        ai.models.generateContent({
          model,
          contents: [{
            role: 'user',
            parts: [
              { inlineData: { mimeType: input.image.mimeType, data: input.image.data.toString('base64') } },
              { text: userText },
            ],
          }],
          config: {
            systemInstruction: buildImageInsightInstruction(input.tablesSummary),
            responseMimeType: 'application/json',
            responseSchema: RESPONSE_SCHEMA,
            temperature: 0,
            abortSignal: controller.signal,
          },
        }),
        timeoutMs,
        controller,
      )
      const meta = (response as { usageMetadata?: Record<string, unknown> }).usageMetadata
      if (meta) {
        const promptTokens = Number(meta.promptTokenCount ?? 0)
        const responseTokens = Number(meta.candidatesTokenCount ?? 0)
        const totalTokens = Number(meta.totalTokenCount ?? promptTokens + responseTokens)
        if (totalTokens > 0) {
          void recordUsage({ clinicId: input.clinicId, promptTokens, responseTokens, totalTokens }).catch(() => {})
        }
      }
      const parsed = parseJsonText((response as { text?: string }).text)
      if (!parsed) throw new Error('Görsel okuma yanıtı JSON değil.')
      return sanitizeImageInsights(parsed)
    } catch (err) {
      lastError = err
      console.warn(`[WhatsApp:Görsel] ${model} görsel okuyamadı: ${err instanceof Error ? err.message.slice(0, 140) : 'bilinmeyen hata'}`)
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Görsel okunamadı.')
}

export function hasSearchableInsights(insights: ImageInsights): boolean {
  return insights.kodlar.length > 0 || insights.anahtarKelimeler.length > 0
}
