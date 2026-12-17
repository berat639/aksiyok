import { describe, expect, test } from 'bun:test'
import { buildKpiCandidates, buildSmartPresets, type KpiCardConfig, type KpiSourceDescriptor } from './dynamic-kpi'
import { normalizeKpiSuggestionResponse, simpleAlertRequest } from './dynamic-kpi-ai'
import { kpiChartOptions } from '../../../client/lib/kpi-chart-options'

function card(id: string, title: string): KpiCardConfig {
  return {
    id,
    title,
    sourceId: 'builtin:appointments',
    kind: 'time',
    aggregation: 'count',
    dateRange: '30d',
    chart: 'number',
  }
}

describe('dynamic KPI AI önerileri', () => {
  test('tüm veri tabloları ve uygun alanları için dinamik seçenekler üretir', () => {
    const sources: KpiSourceDescriptor[] = Array.from({ length: 6 }, (_, index) => ({
      id: `dynamic:${index}`, name: `Tablo ${index}`, kind: 'dynamic_table', group: 'Veri Tablolarım', rowCount: 0,
      columns: [
        { id: 'price', name: 'Fiyat', fieldType: 'currency' },
        { id: 'quantity', name: 'Miktar', fieldType: 'number' },
        { id: 'status', name: 'Durum', fieldType: 'select' },
        { id: 'note', name: 'Not', fieldType: 'text' },
      ],
    }))
    const presets = buildSmartPresets(sources)
    for (const source of sources) {
      const options = presets.filter(card => card.sourceId === source.id)
      expect(options.some(card => card.aggregation === 'count' && card.kind === 'time')).toBe(true)
      expect(options.some(card => card.aggregation === 'sum' && card.valueColumnId === 'quantity')).toBe(true)
      expect(options.some(card => card.aggregation === 'avg')).toBe(false)
      expect(options.some(card => card.kind === 'breakdown' && card.groupByColumnId === 'status')).toBe(true)
      expect(options.some(card => card.valueColumnId === 'note' || card.groupByColumnId === 'note')).toBe(false)
      expect(options.filter(card => card.aggregation === 'sum' && card.valueColumnId === 'price')).toHaveLength(1)
    }
    expect(presets[4].id).toBe('preset-dynamic:0-sum')
    expect(presets.some(card => card.sourceId === 'dynamic:5')).toBe(true)
  })

  test('anlık ve tek dönemli kartlarda sahte zaman grafiği önermez', () => {
    const snapshot = { ...card('live', 'Aktif Görüşme'), sourceId: 'builtin:assistant_live', chart: 'line' as const }
    const result = normalizeKpiSuggestionResponse({
      suggestions: [{ presetId: 'live', reason: 'Canlı', charts: ['line', 'bar'] }],
    }, [snapshot], new Map(), 1)
    expect(result.suggestions[0].charts).toEqual(['number'])
    expect(kpiChartOptions({ ...snapshot, sourceId: 'builtin:appointments', dateRange: 'today' })).toEqual(['number'])
    expect(kpiChartOptions({ ...snapshot, sourceId: 'builtin:stock' })).toEqual(['number'])
  })

  test('dağılım ve hedef grafiklerini yalnızca uygun veriler için sunar', () => {
    const base = card('appointments', 'Randevular')
    const source: KpiSourceDescriptor = {
      id: base.sourceId, name: 'Randevular', kind: 'builtin', group: 'İşletme Modülleri', rowCount: 0,
      columns: [{ id: 'status', name: 'Durum', fieldType: 'select' }, { id: 'tags', name: 'Etiket', fieldType: 'multiselect' }],
    }
    const breakdown = { ...base, kind: 'breakdown' as const, groupByColumnId: 'status' }
    expect(kpiChartOptions(breakdown, source)).toContain('pie')
    expect(kpiChartOptions({ ...breakdown, aggregation: 'avg' }, source)).toEqual(['hbar', 'bar', 'number', 'table'])
    expect(kpiChartOptions({ ...breakdown, groupByColumnId: 'tags' }, source)).not.toContain('pie')
    expect(kpiChartOptions(breakdown, source)).not.toContain('line')
    expect(kpiChartOptions({ ...base, kind: 'breakdown' })).toEqual(['number'])
    expect(kpiChartOptions({ ...base, kind: 'goal', targetValue: 100 })).toContain('gauge')
    expect(kpiChartOptions({ ...base, kind: 'goal' })).toEqual(['number'])
    expect(kpiChartOptions({ ...base, alert: { operator: 'gt', threshold: 1 } })).toEqual(['number'])
  })

  test('modelin seçtiği ilk uyumlu grafik türünü döndürür', () => {
    const preset = card('appointments', 'Randevular')
    const result = normalizeKpiSuggestionResponse({
      reply: 'Öneriler', suggestions: [{ presetId: preset.id, reason: 'Görünüm', charts: ['line', 'pie', 'bar', 'line'] }],
    }, [preset], new Map(), 3, false, new Set([preset.id]))
    expect(result.suggestions[0].charts).toEqual(['line'])
  })

  test('dinamik alanlardan türlerine uygun ölçümler oluşturur ve filtreleri doğrular', () => {
    const source: KpiSourceDescriptor = {
      id: 'dynamic:table', name: 'Siparişler', kind: 'dynamic_table', group: 'Veri Tablolarım', rowCount: 0,
      columns: [
        { id: 'amount', name: 'Tutar', fieldType: 'currency' },
        { id: 'category', name: 'Tür', fieldType: 'multiselect', values: ['Normal', 'Özel'] },
        { id: 'date', name: 'Tarih', fieldType: 'date' },
        { id: 'note', name: 'Not', fieldType: 'text' },
      ],
    }
    const candidates = buildKpiCandidates([source])
    const grouped = candidates.find(c => c.kind === 'breakdown' && c.valueColumnId === 'amount' && c.aggregation === 'sum')!
    expect(grouped).toMatchObject({ groupByColumnId: 'category', dateColumnId: 'date' })
    expect(candidates.some(c => c.aggregation === 'avg')).toBe(false)
    expect(candidates.some(c => c.valueColumnId === 'note' || c.groupByColumnId === 'note')).toBe(false)
    const normalize = (item: Record<string, unknown>) => normalizeKpiSuggestionResponse(
      { suggestions: [{ presetId: grouped.id, reason: 'Analiz', ...item }] },
      candidates, new Map(), 1, false, new Set(), [source],
    )
    expect(normalize({ filterColumnId: 'category', filterValue: 'özel', charts: ['pie', 'line'] }).suggestions[0])
      .toMatchObject({ preset: { filterColumnId: 'category', filterValue: 'Özel' }, charts: ['hbar'] })
    expect(normalize({ filterColumnId: 'note', filterValue: 'gizli' }).suggestions).toHaveLength(0)
    expect(normalize({ filterColumnId: 'category', filterValue: 'yok' }).suggestions).toHaveLength(0)
    expect(normalize({ dateColumnId: 'note' }).suggestions).toHaveLength(0)
    expect(normalize({ operator: 'gt', threshold: 10 }).suggestions).toHaveLength(0)
    const count = candidates.find(c => c.kind === 'time' && c.aggregation === 'count')!
    const goal = normalizeKpiSuggestionResponse(
      { suggestions: [{ presetId: count.id, reason: 'Hedef', targetValue: 100, charts: ['gauge'] }] },
      candidates, new Map(), 1, false, new Set(), [source],
    )
    expect(goal.suggestions[0]).toMatchObject({ preset: { kind: 'goal', targetValue: 100 }, charts: ['gauge'] })
    expect(normalizeKpiSuggestionResponse(
      { reply: 'Hangi dönem?', suggestions: [] }, candidates, new Map(), 1, true,
    ).reply).toBe('Hangi dönem?')
  })

  test('eski ortalama kartları yeni öneri olarak döndürmez', () => {
    const legacy = { ...card('legacy', 'Eski kart'), aggregation: 'avg' as const, valueColumnId: 'amount' }
    const result = normalizeKpiSuggestionResponse(
      { suggestions: [{ presetId: legacy.id, reason: 'Analiz' }] }, [legacy], new Map(), 1,
    )
    expect(result.suggestions).toEqual([])
  })

  test('koşullu uyarıyı tek kart olarak tutar', () => {
    const preset = card('appointments', 'Randevular')
    const result = normalizeKpiSuggestionResponse({
      suggestions: [{ presetId: preset.id, reason: 'Uyarı', operator: 'gt', threshold: 10, charts: ['line', 'bar'] }],
    }, [preset], new Map(), 1, true)
    expect(result.suggestions[0].charts).toEqual(['number'])
  })

  test('mevcut harcama kartını değiştirmeden aylık TL uyarısı önerir', () => {
    const spend = { ...card('preset-ai-spend', 'Yapay Zeka Harcaması'), valueColumnId: 'costTry',
      sourceId: 'builtin:ai_usage', aggregation: 'sum' as const, dateRange: 'today' as const }
    for (const amount of ['5000', '5.000']) {
      const item = simpleAlertRequest(`Yapay Zeka harcaması ${amount} tl geçerse uyarı oluştur`, [spend])
      const result = normalizeKpiSuggestionResponse({ suggestions: [item] }, [spend], new Map(), 1, true, new Set([spend.id]))
      expect(result.suggestions[0].preset).toMatchObject({
        dateRange: 'this_month', alert: { operator: 'gt', threshold: 5000 },
      })
      expect(result.suggestions[0].preset.id).not.toBe(spend.id)
    }
  })

  test('anlık kartlarda dönem kullanmaz, eksik veya geçersiz koşulu düz karta dönüştürmez', () => {
    const live = { ...card('live', 'Aktif Görüşme'), sourceId: 'builtin:assistant_live' }
    const item = simpleAlertRequest('Aktif görüşme 3 altına düşerse bildir', [live])
    const { suggestions } = normalizeKpiSuggestionResponse({
      suggestions: [{ ...item, threshold: -1 }, { ...item, period: 'today' }, { presetId: 'live', reason: 'x' }, item],
    }, [live], new Map(), 3, true)
    expect(suggestions).toHaveLength(1)
    expect(suggestions[0].preset).toMatchObject({ dateRange: 'all', alert: { operator: 'lt', threshold: 3 } })
  })

  test('yalnızca mevcut kartları döndürür, tekrarları kaldırır ve istenen sayıyla sınırlar', () => {
    const first = card('appointments-count', 'Randevu Sayısı')
    const second = card('appointment-status', 'Randevu Durumları')
    const result = normalizeKpiSuggestionResponse(
      {
        reply: 'İki kart önerdim.',
        suggestions: [
          { presetId: 'unknown', reason: 'Bilinmeyen kart' },
          { presetId: first.id, reason: 'Toplamı gösterir.' },
          { presetId: first.id, reason: 'Yinelenen kart.' },
          { presetId: second.id, reason: 'Durumları karşılaştırır.' },
        ],
      },
      [first, second],
      new Map([['builtin:appointments', 'Randevular']]),
      2,
    )

    expect(result.suggestions.map((item) => item.preset.id)).toEqual([first.id, second.id])
    expect(result.suggestions[0].sourceName).toBe('Randevular')
  })

  test('geçersiz model yanıtını açıkça reddeder', () => {
    expect(() => normalizeKpiSuggestionResponse(
      { reply: 'Yanıt', suggestions: {} },
      [card('appointments-count', 'Randevu Sayısı')],
      new Map(),
      3,
    )).toThrow('Yanıt biçimi geçersiz')
  })
})
