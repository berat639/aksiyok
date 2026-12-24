/**
 * Gelen WhatsApp görsel mesajlarını bellekte indirir, Gemini ile yazıları okur,
 * işletmenin tüm dinamik veri tablolarında eşleştirir ve yalnızca kısa metin özetini
 * sohbet geçmişi için `whatsapp_messages.media.analysis` alanına yazar.
 * Görsel içeriği hiçbir aşamada diske veya veritabanına kaydedilmez.
 */
import { WHATSAPP_IMAGE_PLACEHOLDER_TEXT, type IncomingWhatsAppMedia } from '../integrations/whatsapp'
import {
  downloadEvolutionImage,
  downloadMetaImage,
  type ImageDownloadFailure,
  type ImageDownloadResult,
} from './whatsapp-media'
import {
  extractImageInsights,
  hasSearchableInsights,
  type ExtractImageInsightsDeps,
  type ImageInsights,
} from './image-understanding'
import {
  matchImageInsightsToTables,
  type DynamicTableQueryFn,
  type ImageTableMatch,
} from './image-table-matcher'

export const MAX_IMAGES_PER_CONVERSATION_PER_HOUR = 15
const RATE_WINDOW_MS = 60 * 60_000
const RATE_MAP_MAX_KEYS = 2_000

export type ImageAnalysisStatus =
  | 'matched'
  | 'no_match'
  | 'unreadable'
  | 'disabled'
  | 'rate_limited'
  | ImageDownloadFailure

export interface StoredImageAnalysis {
  durum: ImageAnalysisStatus
  okunanMetin?: string
  kodlar?: string[]
  anahtarKelimeler?: string[]
  gorselAciklamasi?: string
  muhtemelNiyet?: string
  eslesmeSayisi?: number
  eslesenTablolar?: string[]
}

export interface StoredWhatsAppMedia extends IncomingWhatsAppMedia {
  analysis?: StoredImageAnalysis
}

export interface ProcessedWhatsAppImageResult {
  /** Asistanın o turda kullanıcı mesajı olarak göreceği metin. */
  userText: string
  /** Sistem istemine eklenen canlı veri tablosu eşleşme bağlamı. */
  promptContext: string
  /** Akış adımını yönlendiren kısa koruma notu. */
  stepGuardNote: string
  /** Akış motoruna (`flowEngine.accept`) aktarılacak eşleşen sütun alanları. */
  fieldPatch: Record<string, unknown>
  /** `whatsapp_messages.media.analysis` içine yazılan kısa metin özeti (görsel içeriği içermez). */
  analysis: StoredImageAnalysis
}

const imageRateBuckets = new Map<string, number[]>()

export function checkConversationImageRateLimit(
  bucketKey: string,
  now = Date.now(),
  maxPerHour = MAX_IMAGES_PER_CONVERSATION_PER_HOUR,
): boolean {
  const cutoff = now - RATE_WINDOW_MS
  const existing = (imageRateBuckets.get(bucketKey) ?? []).filter(ts => ts > cutoff)
  if (existing.length >= maxPerHour) {
    imageRateBuckets.set(bucketKey, existing)
    return false
  }
  existing.push(now)
  imageRateBuckets.set(bucketKey, existing)
  if (imageRateBuckets.size > RATE_MAP_MAX_KEYS) {
    for (const [key, list] of imageRateBuckets.entries()) {
      if (list.every(ts => ts <= cutoff)) imageRateBuckets.delete(key)
    }
  }
  return true
}

export function resetConversationImageRateLimitsForTest(): void {
  imageRateBuckets.clear()
}

export function extractStoredWhatsAppMedia(raw: unknown): StoredWhatsAppMedia | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (r.kind !== 'image') return null
  if (r.provider !== 'evolution' && r.provider !== 'meta') return null
  if (!r.ref || typeof r.ref !== 'object') return null
  return r as unknown as StoredWhatsAppMedia
}

/**
 * Sohbet geçmişi oluşturulurken görselli mesajlara kısa okuma özetini ekler;
 * böylece takip mesajlarında ("bunun fiyatı ne?") asistan önceki görseli hatırlar.
 */
export function formatWhatsAppMessageForHistory(text: string, rawMedia: unknown): string {
  const base = String(text || '').trim()
  const media = extractStoredWhatsAppMedia(rawMedia)
  if (!media?.analysis) return base

  const a = media.analysis
  const parts: string[] = []
  if (Array.isArray(a.kodlar) && a.kodlar.length > 0) {
    parts.push(`Kodlar: ${a.kodlar.slice(0, 4).join(', ')}`)
  }
  if (a.okunanMetin) {
    parts.push(`Okunan: ${a.okunanMetin.slice(0, 160)}`)
  } else if (a.gorselAciklamasi) {
    parts.push(a.gorselAciklamasi.slice(0, 120))
  }
  if (parts.length === 0) return base

  const summary = parts.join(' · ')
  if (!base || base === WHATSAPP_IMAGE_PLACEHOLDER_TEXT) {
    return `${WHATSAPP_IMAGE_PLACEHOLDER_TEXT} · ${summary}`
  }
  return `${base} [Görsel · ${summary}]`
}

function formatRecordLine(match: ImageTableMatch): string {
  const fields = Object.entries(match.kayit)
    .filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== '')
    .map(([k, v]) => `${k}: ${String(v).slice(0, 200)}`)
    .join(', ')
  const tag = match.tamEslesme ? 'Tam kod eşleşmesi' : `Eşleşen: ${match.eslesenDeger}`
  return `- Tablo "${match.tablo}" (${tag}) → ${fields}`
}

function failureNoticeForModel(reason: ImageAnalysisStatus): string {
  switch (reason) {
    case 'disabled':
      return 'Görsel okuma özelliği bu işletmede şu an kapalı. Müşteriye görseli okuyamadığını nazikçe söyle ve aradığı ürün/kayıt kodunu veya adını yazılı olarak paylaşmasını iste.'
    case 'rate_limited':
      return 'Bu sohbette kısa sürede çok fazla görsel gönderildi. Müşteriye şu an görsel işleme sınırına ulaşıldığını nazikçe söyle ve aradığı kodu veya bilgiyi yazılı olarak yazmasını iste.'
    case 'too_large':
      return 'Müşterinin gönderdiği görsel dosya boyutu çok büyük olduğu için açılamadı. Daha küçük bir görsel göndermesini veya aradığı kodu/ürün adını yazılı olarak paylaşmasını nazikçe iste.'
    case 'unsupported_type':
      return 'Bu görsel biçimi desteklenmiyor. Müşteriden JPG/PNG fotoğraf göndermesini veya kodu/ürün adını yazmasını nazikçe iste.'
    case 'not_configured':
    case 'download_failed':
      return 'Müşterinin gönderdiği görsel indirilemedi. Görseli şu an açamadığını nazikçe söyle ve üzerindeki kodu, model numarasını veya ürün adını yazılı olarak paylaşmasını iste.'
    case 'unreadable':
      return 'Görsel incelendi ancak veri tablolarında aranabilecek net bir yazı veya kod okunamadı. Müşteriye görselde net yazı/kod okuyamadığını nazikçe söyle ve aradığı ürün kodunu, adını veya talebini yazılı olarak paylaşmasını iste.'
    default:
      return ''
  }
}

function buildFallbackResult(
  rawText: string,
  caption: string | null,
  status: ImageAnalysisStatus,
  extraAnalysis: Partial<StoredImageAnalysis> = {},
  actionConfig?: WhatsAppImageLookupActionConfig | null,
): ProcessedWhatsAppImageResult {
  const notice = failureNoticeForModel(status)
  const captionLine = caption ? `\nMüşteri notu: ${caption}` : ''
  const descLine = extraAnalysis.gorselAciklamasi ? `\nGörsel açıklaması: ${extraAnalysis.gorselAciklamasi}` : ''
  const customNotFound = actionConfig?.imageNotFoundReply && status === 'unreadable'
    ? `\nİşletmenin yanıt talimatı: ${actionConfig.imageNotFoundReply}`
    : ''
  return {
    userText: `[Müşteri bir görsel gönderdi]${captionLine}${descLine}\nDurum: ${notice}${customNotFound}`,
    promptContext: '',
    stepGuardNote:
      'Müşteri bu mesajda bir görsel gönderdi ancak görselden aranabilir veri çıkarılamadı. "📷 Görsel" ifadesini asla Ad Soyad veya alan değeri olarak kaydetme; önce görsel durumunu nazikçe bildir.',
    fieldPatch: {
      'image.hasImage': 'true',
      'image.matched': 'false',
      'image.readable': 'false',
      'image.readText': '',
      'image.codes': '',
      'image.matchedTable': '',
    },
    analysis: { durum: status, ...extraAnalysis },
  }
}

export interface WhatsAppImageLookupActionConfig {
  nodeId?: string
  targetTableId?: string
  targetTableName?: string
  targetColumnIds?: string[]
  targetColumnNames?: string[]
  imageReadHint?: string
  imageFoundReply?: string
  imageNotFoundReply?: string
  hasOutgoingBranch?: boolean
}

/** Aktif WhatsApp akışındaki "Görselden Oku ve Tabloda Ara" işlem düğümünün ayarlarını döndürür. */
export function findWhatsAppImageLookupActionConfig(
  nodes?: Array<{ id?: string; type?: string; data?: Record<string, unknown> }>,
  edges?: Array<{ source?: string }>,
): WhatsAppImageLookupActionConfig | null {
  if (!Array.isArray(nodes) || nodes.length === 0) return null
  const matching = nodes.filter(
    n => n.type === 'ACTION' && n.data && n.data.action === 'lookup_whatsapp_image',
  )
  if (matching.length === 0) return null
  const chosen = matching.find(n => n.data?.eventTrigger === 'on_whatsapp_image') ?? matching[0]!
  const d = chosen.data || {}
  const targetColumnIds = Array.isArray(d.targetColumnIds)
    ? d.targetColumnIds.map(v => String(v || '').trim()).filter(Boolean)
    : []
  const targetColumnNames = Array.isArray(d.targetColumnNames)
    ? d.targetColumnNames.map(v => String(v || '').trim()).filter(Boolean)
    : []
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
  const hasOutgoingBranch = Array.isArray(edges) && Boolean(chosen.id && edges.some(e => e.source === chosen.id))
  return {
    nodeId: chosen.id,
    targetTableId: str(d.targetTableId),
    targetTableName: str(d.targetTableName),
    ...(targetColumnIds.length > 0 ? { targetColumnIds } : {}),
    ...(targetColumnNames.length > 0 ? { targetColumnNames } : {}),
    imageReadHint: str(d.imageReadHint),
    imageFoundReply: str(d.imageFoundReply),
    imageNotFoundReply: str(d.imageNotFoundReply),
    hasOutgoingBranch,
  }
}

export interface ProcessInboundImageInput {
  clinicId: string
  conversationId: string
  messageId: string
  rawText: string
  media: StoredWhatsAppMedia
  /** Akışta "Görselden Oku ve Tabloda Ara" düğümü varsa tablo/sütun ve yanıt tercihleri. */
  actionConfig?: WhatsAppImageLookupActionConfig | null
  /** Opsiyonel: zaten bellekteki klinik kaydı (Evolution/Meta kimlik bilgisi için). */
  clinic?: {
    id: string
    whatsappProvider?: string | null
    evolutionBaseUrl?: string | null
    evolutionApiKey?: string | null
    evolutionInstanceName?: string | null
    metaAccessToken?: string | null
  }
}

export interface ProcessInboundImageDeps {
  isEnabled?: () => Promise<boolean>
  checkRateLimit?: () => boolean
  downloadImage?: () => Promise<ImageDownloadResult>
  getTablesSummary?: () => Promise<string>
  extractInsights?: (args: {
    image: { data: Buffer; mimeType: string }
    caption: string | null
    tablesSummary: string
    clinicId: string
  }) => Promise<ImageInsights>
  queryTables?: DynamicTableQueryFn
  persistAnalysis?: (analysis: StoredImageAnalysis) => Promise<void>
  extractDeps?: ExtractImageInsightsDeps
}

async function defaultIsEnabled(clinicId: string): Promise<boolean> {
  const { getSetting } = await import('../db/repositories/settings')
  return (await getSetting('ai.whatsapp.image_understanding', clinicId)) !== 'false'
}

async function defaultDownloadImage(input: ProcessInboundImageInput): Promise<ImageDownloadResult> {
  const { credentialsFor, getWhatsAppClinic } = await import('../db/repositories/whatsapp')
  const clinic = input.clinic?.id ? (input.clinic as Awaited<ReturnType<typeof getWhatsAppClinic>>) : await getWhatsAppClinic(input.clinicId)
  if (input.media.provider === 'meta') {
    let token: string | null = null
    if (clinic.metaAccessToken) {
      const { openSecret } = await import('./integration-secrets')
      try { token = openSecret(clinic.metaAccessToken) } catch { token = null }
    }
    return downloadMetaImage(token, input.media)
  }
  try {
    const creds = credentialsFor(clinic)
    return downloadEvolutionImage(creds, input.media)
  } catch {
    return { ok: false, reason: 'not_configured' }
  }
}

async function defaultGetTablesSummary(clinicId: string): Promise<string> {
  const { getClinicDynamicPromptMetadata } = await import('../db/repositories/dynamic-tables')
  const meta = await getClinicDynamicPromptMetadata(clinicId)
  return meta.tablesSummary
}

async function defaultPersistAnalysis(messageId: string, media: StoredWhatsAppMedia, analysis: StoredImageAnalysis): Promise<void> {
  try {
    const [{ eq }, { db }, { whatsappMessages }] = await Promise.all([
      import('drizzle-orm'),
      import('../db/client'),
      import('../db/schema'),
    ])
    const updated: StoredWhatsAppMedia = {
      kind: media.kind,
      mimeType: media.mimeType,
      caption: media.caption,
      provider: media.provider,
      ref: media.ref,
      ...(media.sizeBytes !== undefined ? { sizeBytes: media.sizeBytes } : {}),
      analysis,
    }
    await db
      .update(whatsappMessages)
      .set({ media: updated, updatedAt: new Date() })
      .where(eq(whatsappMessages.id, messageId))
  } catch (err) {
    console.warn('[WhatsApp:Görsel] Okuma özeti kaydedilemedi:', err)
  }
}

export async function processInboundWhatsAppImage(
  input: ProcessInboundImageInput,
  deps: ProcessInboundImageDeps = {},
): Promise<ProcessedWhatsAppImageResult> {
  const caption = input.media.caption || (input.rawText && input.rawText !== WHATSAPP_IMAGE_PLACEHOLDER_TEXT ? input.rawText.trim() : null)
  const persist = deps.persistAnalysis ?? (analysis => defaultPersistAnalysis(input.messageId, input.media, analysis))

  const actionConfig = input.actionConfig ?? null

  const enabled = deps.isEnabled ? await deps.isEnabled() : await defaultIsEnabled(input.clinicId)
  if (!enabled) {
    const res = buildFallbackResult(input.rawText, caption, 'disabled', {}, actionConfig)
    await persist(res.analysis)
    return res
  }

  const allowed = deps.checkRateLimit
    ? deps.checkRateLimit()
    : checkConversationImageRateLimit(`${input.clinicId}:${input.conversationId}`)
  if (!allowed) {
    const res = buildFallbackResult(input.rawText, caption, 'rate_limited', {}, actionConfig)
    await persist(res.analysis)
    return res
  }

  const downloaded = deps.downloadImage ? await deps.downloadImage() : await defaultDownloadImage(input)
  if (!downloaded.ok) {
    const res = buildFallbackResult(input.rawText, caption, downloaded.reason, {}, actionConfig)
    await persist(res.analysis)
    return res
  }

  const baseTablesSummary = deps.getTablesSummary
    ? await deps.getTablesSummary()
    : await defaultGetTablesSummary(input.clinicId).catch(() => '')
  const focusParts: string[] = []
  if (actionConfig?.targetTableName) {
    const colText = actionConfig.targetColumnNames?.length
      ? ` (Öncelikli sütunlar: ${actionConfig.targetColumnNames.join(', ')})`
      : ''
    focusParts.push(`Öncelikli hedef tablo: ${actionConfig.targetTableName}${colText}`)
  }
  if (actionConfig?.imageReadHint) {
    focusParts.push(`İşletme okuma notu: ${actionConfig.imageReadHint}`)
  }
  const tablesSummary = focusParts.length > 0
    ? `${focusParts.join('\n')}${baseTablesSummary ? `\n${baseTablesSummary}` : ''}`
    : baseTablesSummary

  let insights: ImageInsights
  try {
    insights = deps.extractInsights
      ? await deps.extractInsights({
          image: downloaded.image,
          caption,
          tablesSummary,
          clinicId: input.clinicId,
        })
      : await extractImageInsights(
          { image: downloaded.image, caption, tablesSummary, clinicId: input.clinicId },
          deps.extractDeps,
        )
  } catch {
    const res = buildFallbackResult(input.rawText, caption, 'download_failed', {}, actionConfig)
    await persist(res.analysis)
    return res
  }

  if (!hasSearchableInsights(insights) && !insights.okunanMetin) {
    const res = buildFallbackResult(input.rawText, caption, 'unreadable', {
      ...(insights.gorselAciklamasi ? { gorselAciklamasi: insights.gorselAciklamasi } : {}),
    }, actionConfig)
    await persist(res.analysis)
    return res
  }

  const matched = hasSearchableInsights(insights)
    ? await matchImageInsightsToTables({
        clinicId: input.clinicId,
        insights,
        tableIdOrName: actionConfig?.targetTableId,
        columnIds: actionConfig?.targetColumnIds,
        query: deps.queryTables,
      })
    : { matches: [], fieldPatch: {}, queriesRun: 0 }

  const eslesenTablolar = Array.from(new Set(matched.matches.map(m => m.tablo)))
  const durum: ImageAnalysisStatus = matched.matches.length > 0 ? 'matched' : 'no_match'
  const analysis: StoredImageAnalysis = {
    durum,
    ...(insights.okunanMetin ? { okunanMetin: insights.okunanMetin.slice(0, 400) } : {}),
    ...(insights.kodlar.length > 0 ? { kodlar: insights.kodlar } : {}),
    ...(insights.anahtarKelimeler.length > 0 ? { anahtarKelimeler: insights.anahtarKelimeler } : {}),
    ...(insights.gorselAciklamasi ? { gorselAciklamasi: insights.gorselAciklamasi } : {}),
    ...(insights.muhtemelNiyet ? { muhtemelNiyet: insights.muhtemelNiyet } : {}),
    eslesmeSayisi: matched.matches.length,
    ...(eslesenTablolar.length > 0 ? { eslesenTablolar } : {}),
  }
  await persist(analysis)

  const lowerReadText = insights.okunanMetin.toLocaleLowerCase('tr-TR')
  const missingCodes = insights.kodlar.filter(code => !lowerReadText.includes(code.toLocaleLowerCase('tr-TR')))
  const readSummary = [missingCodes.join(', '), insights.okunanMetin]
    .filter(Boolean)
    .join(' — ')
    .slice(0, 500)
  const imageFlowFields: Record<string, unknown> = {
    ...matched.fieldPatch,
    'image.hasImage': 'true',
    'image.matched': matched.matches.length > 0 ? 'true' : 'false',
    'image.readable': 'true',
    'image.readText': readSummary,
    'image.codes': insights.kodlar.join(', '),
    'image.matchedTable': eslesenTablolar[0] || '',
  }

  const userLines: string[] = ['[Müşteri bir görsel gönderdi]']
  if (caption) userLines.push(`Müşteri açıklaması: ${caption}`)
  if (insights.gorselAciklamasi) userLines.push(`Görsel açıklaması: ${insights.gorselAciklamasi}`)
  if (insights.okunanMetin) userLines.push(`Görselden okunan metin: ${insights.okunanMetin}`)
  if (insights.kodlar.length > 0) userLines.push(`Olası kodlar: ${insights.kodlar.join(', ')}`)
  if (insights.anahtarKelimeler.length > 0) userLines.push(`Anahtar kelimeler: ${insights.anahtarKelimeler.join(', ')}`)

  let promptContext = ''
  let stepGuardNote = ''
  if (matched.matches.length > 0) {
    const matchLines = matched.matches.map(formatRecordLine).join('\n')
    const foundDirective = actionConfig?.imageFoundReply
      ? `\nİşletmenin kayıt bulunduğunda yanıt talimatı: ${actionConfig.imageFoundReply}`
      : ''
    userLines.push(`Veri tablosu eşleşmeleri:\n${matchLines}`)
    promptContext =
      `\n\nGÖRSELDEN OKUNAN VERİLERE GÖRE EŞLEŞEN VERİ TABLOSU KAYITLARI (CANLI VERİTABANI — Yalnızca bu gerçek verilerle bilgi ver; tabloda olmayan detayları uydurma):\n${matchLines}${foundDirective}`
    stepGuardNote = actionConfig?.imageFoundReply
      ? `Müşteri görsel gönderdi ve veri tablosunda eşleşme bulundu. Önce şu talimata göre yanıt ver: "${actionConfig.imageFoundReply}" (yalnızca canlı veritabanı değerlerini kullan). "📷 Görsel" metnini asla Ad Soyad alanına kaydetme.`
      : 'Müşteri görsel gönderdi ve görseldeki değerler işletmenin veri tablosunda eşleşti. Önce eşleşen satırın gerçek bilgilerini (ürün, miktar, fiyat, durum vb.) doğrudan ve net biçimde paylaş; gerekirse kısa bir takip sorusu sor. "📷 Görsel" metnini asla Ad Soyad alanına kaydetme.'
  } else {
    const scopeHint = actionConfig?.targetTableName
      ? `"${actionConfig.targetTableName}" tablosunda`
      : 'işletmenin veri tablolarında'
    const notFoundDirective = actionConfig?.imageNotFoundReply
      ? `\nİşletmenin kayıt bulunamadığında yanıt talimatı: ${actionConfig.imageNotFoundReply}`
      : ''
    userLines.push(`Veri tablosu eşleşmeleri: ${scopeHint} doğrudan eşleşme bulunamadı.`)
    promptContext =
      `\n\nGÖRSEL VERİ TABLOLARINDA ARANDI (EŞLEŞME BULUNAMADI): Görselden okunan değerler (${[...insights.kodlar, ...insights.anahtarKelimeler].slice(0, 6).join(', ') || insights.okunanMetin.slice(0, 120)}) ${scopeHint} bulunamadı.${notFoundDirective} Bulunamazsa görselde ne okuduğunu söyleyip müşteriden kodu veya ürün adını yazılı paylaşmasını iste. Asla tabloda olmayan ürün/fiyat/stok uydurma.`
    stepGuardNote = actionConfig?.imageNotFoundReply
      ? `Müşteri görsel gönderdi ancak ${scopeHint} eşleşme bulunamadı. Şu talimata göre yanıt ver: "${actionConfig.imageNotFoundReply}". Bilgi uydurma ve "📷 Görsel" metnini asla Ad Soyad alanına kaydetme.`
      : `Müşteri görsel gönderdi ancak ${scopeHint} eşleşme bulunamadı. Önce görselde ne okuduğunu belirtip kaydın bulunamadığını nazikçe söyle ve kodu/adı yazılı iste; bilgi uydurma ve "📷 Görsel" metnini asla Ad Soyad alanına kaydetme.`
  }

  return {
    userText: userLines.join('\n'),
    promptContext,
    stepGuardNote,
    fieldPatch: imageFlowFields,
    analysis,
  }
}
