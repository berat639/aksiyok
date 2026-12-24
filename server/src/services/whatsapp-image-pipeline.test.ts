import { beforeEach, describe, expect, mock, test } from 'bun:test'
import { WHATSAPP_IMAGE_PLACEHOLDER_TEXT } from '../integrations/whatsapp'
import {
  checkConversationImageRateLimit,
  findWhatsAppImageLookupActionConfig,
  formatWhatsAppMessageForHistory,
  processInboundWhatsAppImage,
  resetConversationImageRateLimitsForTest,
  type StoredImageAnalysis,
  type StoredWhatsAppMedia,
} from './whatsapp-image-pipeline'

const baseMedia: StoredWhatsAppMedia = {
  kind: 'image',
  mimeType: 'image/jpeg',
  caption: null,
  provider: 'evolution',
  ref: { keyId: 'MSG-1', remoteJid: '905551112233@s.whatsapp.net', fromMe: false },
  sizeBytes: 2048,
}
const sampleBuf = Buffer.from([0xff, 0xd8, 0xff, 0xe0])

beforeEach(() => {
  resetConversationImageRateLimitsForTest()
})

describe('processInboundWhatsAppImage', () => {
  test('açıklamasız stok görselini okur, tabloda eşleştirir ve yalnızca metin özetini saklar', async () => {
    const persisted: StoredImageAnalysis[] = []
    const res = await processInboundWhatsAppImage(
      {
        clinicId: 'clinic-1',
        conversationId: 'conv-1',
        messageId: 'msg-1',
        rawText: WHATSAPP_IMAGE_PLACEHOLDER_TEXT,
        media: baseMedia,
      },
      {
        isEnabled: async () => true,
        downloadImage: async () => ({ ok: true, image: { data: sampleBuf, mimeType: 'image/jpeg' } }),
        getTablesSummary: async () => '- Stok (Stok Kodu, Ürün Adı, Miktar, Fiyat)',
        extractInsights: async () => ({
          okunanMetin: 'BOSCH GSB 13 RE STK-4821',
          kodlar: ['STK-4821'],
          anahtarKelimeler: ['Bosch', 'Matkap'],
          gorselAciklamasi: 'Ürün etiketi',
          muhtemelNiyet: 'stok sorgusu',
        }),
        queryTables: async ({ searchValue }) =>
          searchValue === 'STK-4821'
            ? {
                found: true,
                tableName: 'Stok',
                record: { 'Stok Kodu': 'STK-4821', 'Ürün Adı': 'Bosch Matkap', Miktar: 12, Fiyat: '2.450 ₺' },
                records: [{ 'Stok Kodu': 'STK-4821', 'Ürün Adı': 'Bosch Matkap', Miktar: 12, Fiyat: '2.450 ₺' }],
                fieldPatch: { stok__stok_kodu: 'STK-4821', _tbl_exists__stok: 'true' },
                message: 'Bulundu',
              }
            : { found: false, fieldPatch: {}, message: 'Yok' },
        persistAnalysis: async a => { persisted.push(a) },
      },
    )

    expect(res.analysis.durum).toBe('matched')
    expect(res.analysis.kodlar).toEqual(['STK-4821'])
    expect(res.analysis.eslesmeSayisi).toBe(1)
    expect(res.analysis.eslesenTablolar).toEqual(['Stok'])
    expect(res.fieldPatch).toEqual({
      'image.hasImage': 'true',
      'image.readable': 'true',
      'image.matched': 'true',
      'image.readText': 'BOSCH GSB 13 RE STK-4821',
      'image.codes': 'STK-4821',
      'image.matchedTable': 'Stok',
      stok__stok_kodu: 'STK-4821',
      _tbl_exists__stok: 'true',
    })
    expect(res.userText).toContain('STK-4821')
    expect(res.userText).toContain('Bosch Matkap')
    expect(res.promptContext).toContain('CANLI VERİTABANI')
    expect(persisted).toHaveLength(1)
    expect(JSON.stringify(persisted[0])).not.toContain(sampleBuf.toString('base64'))
  })

  test('tabloda eşleşme yoksa uydurma yapılmaması için açık kural üretir', async () => {
    const res = await processInboundWhatsAppImage(
      { clinicId: 'c1', conversationId: 'conv-2', messageId: 'm2', rawText: WHATSAPP_IMAGE_PLACEHOLDER_TEXT, media: baseMedia },
      {
        isEnabled: async () => true,
        downloadImage: async () => ({ ok: true, image: { data: sampleBuf, mimeType: 'image/jpeg' } }),
        getTablesSummary: async () => '- Stok (Stok Kodu)',
        extractInsights: async () => ({
          okunanMetin: 'XYZ-999',
          kodlar: ['XYZ-999'],
          anahtarKelimeler: [],
          gorselAciklamasi: 'Etiket',
          muhtemelNiyet: 'sorgu',
        }),
        queryTables: async () => ({ found: false, fieldPatch: {}, message: 'Yok' }),
        persistAnalysis: async () => {},
      },
    )

    expect(res.analysis.durum).toBe('no_match')
    expect(res.promptContext).toContain('EŞLEŞME BULUNAMADI')
    expect(res.promptContext).toContain('XYZ-999')
    expect(res.fieldPatch).toEqual({
      'image.hasImage': 'true',
      'image.readable': 'true',
      'image.matched': 'false',
      'image.readText': 'XYZ-999',
      'image.codes': 'XYZ-999',
      'image.matchedTable': '',
    })
  })

  test('akış işlem yapılandırmasını (hedef tablo, çoklu sütun ve yanıt talimatı) aramaya uygular', async () => {
    const queryCalls: Array<{ tableIdOrName?: string; columnIds?: string[]; searchValue?: string }> = []
    let seenSummary = ''
    const res = await processInboundWhatsAppImage(
      {
        clinicId: 'c1',
        conversationId: 'conv-cfg',
        messageId: 'm-cfg',
        rawText: WHATSAPP_IMAGE_PLACEHOLDER_TEXT,
        media: baseMedia,
        actionConfig: {
          nodeId: 'act_img',
          targetTableId: 'tbl_stok',
          targetTableName: 'Stok',
          targetColumnIds: ['col_code', 'col_barcode'],
          targetColumnNames: ['Stok Kodu', 'Barkod'],
          imageReadHint: 'Etiket üzerindeki SK ile başlayan koda odaklan',
          imageFoundReply: 'Ürünün güncel stok adedini ve satış fiyatını paylaş.',
          imageNotFoundReply: 'Stok kodunu yazarak iletmesini iste.',
          hasOutgoingBranch: false,
        },
      },
      {
        isEnabled: async () => true,
        downloadImage: async () => ({ ok: true, image: { data: sampleBuf, mimeType: 'image/jpeg' } }),
        getTablesSummary: async () => '- Stok (Stok Kodu, Barkod, Miktar)',
        extractInsights: async ({ tablesSummary }) => {
          seenSummary = tablesSummary
          return {
            okunanMetin: 'SK-2040',
            kodlar: ['SK-2040'],
            anahtarKelimeler: [],
            gorselAciklamasi: 'Barkod etiketi',
            muhtemelNiyet: 'stok sorgusu',
          }
        },
        queryTables: async params => {
          queryCalls.push({
            tableIdOrName: params.tableIdOrName,
            columnIds: params.columnIds,
            searchValue: params.searchValue,
          })
          return {
            found: true,
            tableName: 'Stok',
            record: { 'Stok Kodu': 'SK-2040', Miktar: 7 },
            records: [{ 'Stok Kodu': 'SK-2040', Miktar: 7 }],
            fieldPatch: { stok__stok_kodu: 'SK-2040', stok__miktar: '7' },
            message: 'Bulundu',
          }
        },
        persistAnalysis: async () => {},
      },
    )

    expect(seenSummary).toContain('Stok')
    expect(seenSummary).toContain('Stok Kodu, Barkod')
    expect(seenSummary).toContain('SK ile başlayan koda odaklan')
    expect(queryCalls).toHaveLength(1)
    expect(queryCalls[0]).toEqual({
      tableIdOrName: 'tbl_stok',
      columnIds: ['col_code', 'col_barcode'],
      searchValue: 'SK-2040',
    })
    expect(res.fieldPatch['image.matched']).toBe('true')
    expect(res.fieldPatch['image.matchedTable']).toBe('Stok')
    expect(res.promptContext).toContain('Ürünün güncel stok adedini ve satış fiyatını paylaş.')
  })

  test('findWhatsAppImageLookupActionConfig akıştaki görsel okuma aksiyonunu ve çıkış bağlantısını okur', () => {
    const cfg = findWhatsAppImageLookupActionConfig(
      [
        { id: 'start', type: 'START', data: {} },
        {
          id: 'img_act',
          type: 'ACTION',
          data: {
            action: 'lookup_whatsapp_image',
            eventTrigger: 'on_whatsapp_image',
            targetTableId: 'tbl_stok',
            targetTableName: 'Stok',
            targetColumnIds: ['col_1', 'col_2'],
            targetColumnNames: ['Stok Kodu', 'Barkod'],
            imageFoundReply: 'Stok bilgisini ver',
            imageNotFoundReply: 'Kayıt yok de',
          },
        },
        { id: 'cond_1', type: 'CONDITION', data: {} },
      ],
      [{ source: 'img_act' }],
    )

    expect(cfg).toEqual({
      nodeId: 'img_act',
      targetTableId: 'tbl_stok',
      targetTableName: 'Stok',
      targetColumnIds: ['col_1', 'col_2'],
      targetColumnNames: ['Stok Kodu', 'Barkod'],
      imageReadHint: undefined,
      imageFoundReply: 'Stok bilgisini ver',
      imageNotFoundReply: 'Kayıt yok de',
      hasOutgoingBranch: true,
    })
  })

  test('ayar kapalıysa görseli hiç indirmez ve nazik yönlendirme döner', async () => {
    const download = mock(async () => ({ ok: true as const, image: { data: sampleBuf, mimeType: 'image/jpeg' } }))
    const res = await processInboundWhatsAppImage(
      { clinicId: 'c1', conversationId: 'conv-3', messageId: 'm3', rawText: WHATSAPP_IMAGE_PLACEHOLDER_TEXT, media: baseMedia },
      {
        isEnabled: async () => false,
        downloadImage: download,
        persistAnalysis: async () => {},
      },
    )

    expect(download).not.toHaveBeenCalled()
    expect(res.analysis.durum).toBe('disabled')
    expect(res.userText).toContain('kapalı')
  })

  test('saatlik görsel sınırı (15) aşılınca indirme yapmadan sınır bildirir', async () => {
    for (let i = 0; i < 15; i++) {
      expect(checkConversationImageRateLimit('c1:conv-limit', 1_000_000 + i)).toBe(true)
    }
    expect(checkConversationImageRateLimit('c1:conv-limit', 1_000_100)).toBe(false)

    const download = mock(async () => ({ ok: true as const, image: { data: sampleBuf, mimeType: 'image/jpeg' } }))
    const res = await processInboundWhatsAppImage(
      { clinicId: 'c1', conversationId: 'conv-limit', messageId: 'm4', rawText: WHATSAPP_IMAGE_PLACEHOLDER_TEXT, media: baseMedia },
      {
        isEnabled: async () => true,
        checkRateLimit: () => false,
        downloadImage: download,
        persistAnalysis: async () => {},
      },
    )
    expect(download).not.toHaveBeenCalled()
    expect(res.analysis.durum).toBe('rate_limited')
  })

  test('indirme hatası veya boyut aşımında kuyruğu kırmadan nazik yanıt bağlamı üretir', async () => {
    const res = await processInboundWhatsAppImage(
      { clinicId: 'c1', conversationId: 'conv-5', messageId: 'm5', rawText: WHATSAPP_IMAGE_PLACEHOLDER_TEXT, media: baseMedia },
      {
        isEnabled: async () => true,
        downloadImage: async () => ({ ok: false, reason: 'too_large' }),
        persistAnalysis: async () => {},
      },
    )
    expect(res.analysis.durum).toBe('too_large')
    expect(res.userText).toContain('boyutu çok büyük')
  })
})

describe('formatWhatsAppMessageForHistory', () => {
  test('sonraki mesajlar için görsel özetini geçmişe metin olarak ekler', () => {
    const mediaWithAnalysis: StoredWhatsAppMedia = {
      ...baseMedia,
      analysis: { durum: 'matched', kodlar: ['STK-4821'], okunanMetin: 'Bosch Matkap STK-4821' },
    }
    expect(formatWhatsAppMessageForHistory(WHATSAPP_IMAGE_PLACEHOLDER_TEXT, mediaWithAnalysis)).toBe(
      '📷 Görsel · Kodlar: STK-4821 · Okunan: Bosch Matkap STK-4821',
    )
    expect(formatWhatsAppMessageForHistory('Bu ürün var mı?', mediaWithAnalysis)).toBe(
      'Bu ürün var mı? [Görsel · Kodlar: STK-4821 · Okunan: Bosch Matkap STK-4821]',
    )
    expect(formatWhatsAppMessageForHistory('Normal mesaj', null)).toBe('Normal mesaj')
  })
})
