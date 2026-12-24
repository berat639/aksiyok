import { describe, expect, mock, test } from 'bun:test'
import {
  buildImageSearchCandidates,
  matchImageInsightsToTables,
  MAX_IMAGE_TABLE_MATCHES,
  MAX_IMAGE_TABLE_QUERIES,
  recordHasExactCodeMatch,
  type DynamicTableQueryFn,
} from './image-table-matcher'
import type { ImageInsights } from './image-understanding'

const insights = (patch: Partial<ImageInsights> = {}): ImageInsights => ({
  okunanMetin: '',
  kodlar: [],
  anahtarKelimeler: [],
  gorselAciklamasi: '',
  muhtemelNiyet: '',
  ...patch,
})

describe('buildImageSearchCandidates', () => {
  test('önce kodları (tire/boşluksuz varyasyonuyla), sonra en fazla 3 anlamlı anahtar kelimeyi seçer', () => {
    const list = buildImageSearchCandidates(
      insights({
        kodlar: ['STK-4821'],
        anahtarKelimeler: ['ab', 'Bosch', 'Matkap', 'Darbeli', 'Fazladan'],
      }),
    )
    expect(list).toEqual([
      { value: 'STK-4821', kind: 'code' },
      { value: 'STK4821', kind: 'code' },
      { value: 'Bosch', kind: 'keyword' },
      { value: 'Matkap', kind: 'keyword' },
      { value: 'Darbeli', kind: 'keyword' },
    ])
  })

  test('en fazla 6 sorgu adayı üretir', () => {
    const list = buildImageSearchCandidates(
      insights({
        kodlar: ['A-100', 'B-200', 'C-300', 'D-400'],
        anahtarKelimeler: ['Bosch', 'Makita'],
      }),
    )
    expect(list.length).toBe(MAX_IMAGE_TABLE_QUERIES)
  })
})

describe('recordHasExactCodeMatch', () => {
  test('tire, boşluk ve büyük/küçük harf farkında bile tam kod eşleşmesini tanır', () => {
    expect(recordHasExactCodeMatch({ 'Stok Kodu': 'stk 4821', Fiyat: '2450' }, 'STK-4821')).toBe(true)
    expect(recordHasExactCodeMatch({ 'Stok Kodu': 'STK-48219' }, 'STK-4821')).toBe(false)
  })
})

describe('matchImageInsightsToTables', () => {
  test('tam kod eşleşmesi bulunca erken durur ve akış alanlarını (fieldPatch) aktarır', async () => {
    const query = mock<DynamicTableQueryFn>(async ({ searchValue }) => {
      if (searchValue === 'STK-4821') {
        return {
          found: true,
          tableName: 'Ürün & Demirbaş Stoku',
          record: { 'Stok Kodu': 'STK-4821', 'Ürün Adı': 'Bosch Matkap', Miktar: 12, Fiyat: '2.450 ₺' },
          records: [{ 'Stok Kodu': 'STK-4821', 'Ürün Adı': 'Bosch Matkap', Miktar: 12, Fiyat: '2.450 ₺' }],
          fieldPatch: { stok__stok_kodu: 'STK-4821', _tbl_exists__stok: 'true' },
          message: 'Kayıt bulundu',
        }
      }
      return { found: false, fieldPatch: {}, message: 'Yok' }
    })

    const result = await matchImageInsightsToTables({
      clinicId: 'clinic-1',
      insights: insights({ kodlar: ['STK-4821', 'YEDEK-99'], anahtarKelimeler: ['Bosch', 'Matkap'] }),
      query,
    })

    expect(result.queriesRun).toBe(1)
    expect(query).toHaveBeenCalledTimes(1)
    expect(query.mock.calls[0]![0]).toEqual({ clinicId: 'clinic-1', searchValue: 'STK-4821' })
    expect(result.matches).toHaveLength(1)
    expect(result.matches[0]!.tamEslesme).toBe(true)
    expect(result.matches[0]!.tablo).toBe('Ürün & Demirbaş Stoku')
    expect(result.fieldPatch).toEqual({ stok__stok_kodu: 'STK-4821', _tbl_exists__stok: 'true' })
  })

  test('tireli kod bulunamazsa boşluksuz varyasyonla ikinci denemede eşleşir', async () => {
    const query = mock<DynamicTableQueryFn>(async ({ searchValue }) => {
      if (searchValue === '34ABC123') {
        return {
          found: true,
          tableName: 'Araçlar',
          record: { Plaka: '34ABC123', Sahip: 'Ali Yılmaz' },
          records: [{ Plaka: '34ABC123', Sahip: 'Ali Yılmaz' }],
          fieldPatch: { araclar__plaka: '34ABC123' },
          message: 'Bulundu',
        }
      }
      return { found: false, fieldPatch: {}, message: 'Yok' }
    })

    const result = await matchImageInsightsToTables({
      clinicId: 'clinic-1',
      insights: insights({ kodlar: ['34 ABC 123'] }),
      query,
    })

    expect(result.queriesRun).toBe(2)
    expect(result.matches[0]!.tablo).toBe('Araçlar')
    expect(result.matches[0]!.tamEslesme).toBe(true)
  })

  test('aynı satırı tekrarlamaz ve en fazla 5 eşleşme döndürür', async () => {
    const query = mock<DynamicTableQueryFn>(async ({ searchValue }) => ({
      found: true,
      tableName: 'Ürünler',
      records: [
        { Kod: 'A1', Ad: 'Ortak Satır' },
        { Kod: `${searchValue}-1`, Ad: 'Ürün 1' },
        { Kod: `${searchValue}-2`, Ad: 'Ürün 2' },
        { Kod: `${searchValue}-3`, Ad: 'Ürün 3' },
      ],
      fieldPatch: {},
      message: 'Bulundu',
    }))

    const result = await matchImageInsightsToTables({
      clinicId: 'clinic-1',
      insights: insights({ anahtarKelimeler: ['Bosch', 'Matkap', 'Set'] }),
      query,
    })

    expect(result.matches.length).toBe(MAX_IMAGE_TABLE_MATCHES)
    const ortakCount = result.matches.filter(m => m.kayit.Kod === 'A1').length
    expect(ortakCount).toBe(1)
  })

  test('boş insights için hiç sorgu atmaz', async () => {
    const query = mock<DynamicTableQueryFn>(async () => ({ found: false, fieldPatch: {}, message: '' }))
    const result = await matchImageInsightsToTables({ clinicId: 'c1', insights: insights(), query })
    expect(result).toEqual({ matches: [], fieldPatch: {}, queriesRun: 0 })
    expect(query).not.toHaveBeenCalled()
  })
})
