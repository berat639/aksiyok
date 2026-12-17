// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KpiBuilderModal } from './KpiBuilderModal'
import { KpiCard } from './KpiCard'
import { KpiChartView } from './KpiCharts'
import IsletmeOzetSection from './IsletmeOzetSection'
import { getKpiHeadline } from './kpi-utils'
import { emptyBusinessProfile } from '@/lib/business-profile'
import { toast } from 'react-hot-toast'
import type { KpiBreakdownMetric, KpiCardConfig, KpiChartType, KpiSourceDescriptor, KpiTimeMetric } from './kpi-types'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const source: KpiSourceDescriptor = {
  id: 'builtin:appointments',
  kind: 'builtin',
  name: 'Randevular',
  group: 'İşletme Modülleri',
  rowCount: 0,
  columns: [],
}
const cards: KpiCardConfig[] = ['Randevu Sayısı', 'Randevu Durumları'].map((title, index) => ({
  id: `preset-${index}`,
  title,
  sourceId: source.id,
  kind: 'time',
  aggregation: 'count',
  dateRange: '30d',
  chart: 'number',
}))

let container: HTMLDivElement
let anchor: HTMLButtonElement
let root: Root
let onQuickAddPreset: ReturnType<typeof vi.fn<(presets: KpiCardConfig[]) => Promise<boolean>>>
let onChangeChart: ReturnType<typeof vi.fn<(id: string, chart: KpiChartType) => Promise<boolean>>>

beforeEach(async () => {
  container = document.createElement('div')
  anchor = document.createElement('button')
  document.body.append(container, anchor)
  root = createRoot(container)
  onQuickAddPreset = vi.fn().mockResolvedValue(true)
  onChangeChart = vi.fn().mockResolvedValue(true)
  await act(async () => {
    root.render(
      <KpiBuilderModal
        open
        anchorEl={anchor}
        sources={[source]}
        presets={cards}
        editing={null}
        existingCards={[]}
        onClose={() => {}}
        onSave={() => {}}
        onQuickAddPreset={onQuickAddPreset}
        onChangeChart={onChangeChart}
      />
    )
  })
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  anchor.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function press(element: Element, key: string, shiftKey = false) {
  const event = new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true })
  act(() => element.dispatchEvent(event))
  return event.defaultPrevented
}

describe('KPI öneri sohbeti', () => {
  it('önerileri girişte sırayla doldurur ve sonunda klavye gezinmesine izin verir', () => {
    const input = document.querySelector<HTMLTextAreaElement>('[aria-label="Kart önerisi isteği"]')!
    expect(document.body.textContent).not.toContain('Öneri sayısı')
    expect(document.body.textContent).not.toContain('Kendin Oluştur')
    expect(document.body.textContent).not.toContain('Hızlı Ekle')
    expect(document.querySelector('label select')).toBeNull()
    expect(document.querySelector('button[type="submit"]')).toBeNull()
    expect(document.body.textContent).not.toContain('Ne tür bir analiz kartı aradığınızı yazın')
    expect(document.body.textContent).not.toContain('Tab tuşuna basın')
    expect(document.querySelector('[aria-label="Hazır kart önerileri"]')?.textContent).toContain('Randevu Durumları')
    expect(input.placeholder).toContain('Randevu Sayısı')
    expect(press(input, 'Tab')).toBe(true)
    expect(input.value).toBe('Randevu Sayısı için analiz kartı öner')
    expect(press(input, 'Tab', true)).toBe(false)
    expect(press(input, 'Tab')).toBe(true)
    expect(input.value).toBe('Randevu Durumları için analiz kartı öner')
    expect(press(input, 'Tab')).toBe(false)
  })

  it('anlık kartta yapay zekânın uygunsuz grafik seçimini sunmaz', async () => {
    const live = { ...cards[0], sourceId: 'builtin:assistant_live', title: 'Aktif Görüşme' }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({
      reply: 'Kart hazır.', suggestions: [{ preset: live, sourceName: 'Canlı', reason: '', charts: ['line', 'bar'] }],
    })))
    const input = document.querySelector<HTMLTextAreaElement>('textarea')!
    press(input, 'Tab')
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
    const group = document.querySelector('[aria-label="Aktif Görüşme grafik türleri"]')!
    expect(group.textContent).toBe('Sade sayı')
    expect(group.querySelectorAll('button')).toHaveLength(0)
    expect(document.body.textContent).not.toContain('Öneriler')
    expect(onQuickAddPreset).toHaveBeenCalledWith([live])
    expect(document.body.textContent).toContain('Kart eklendi.')
  })

  it('sohbetteki öneri başlığına tıklayınca metni doldurur', () => {
    const input = document.querySelector<HTMLTextAreaElement>('[aria-label="Kart önerisi isteği"]')!
    const button = Array.from(document.querySelectorAll('button')).find((item) => item.textContent === 'Randevu Durumları')
    expect(button).toBeTruthy()
    act(() => button!.click())
    expect(input.value).toBe('Randevu Durumları için analiz kartı öner')
  })

  it('yeni tablo seçenekleri geldiğinde sohbet listesini günceller', async () => {
    const addedSource: KpiSourceDescriptor = { ...source, id: 'dynamic:new', kind: 'dynamic_table',
      name: 'Siparişler', group: 'Veri Tablolarım' }
    const addedCard: KpiCardConfig = { ...cards[0], id: 'dynamic-card', title: 'Siparişler kayıt sayısı', sourceId: addedSource.id }
    await act(async () => root.render(
      <KpiBuilderModal open anchorEl={anchor} sources={[source, addedSource]} presets={[...cards, addedCard]}
        editing={null} existingCards={[]} onClose={() => {}} onSave={() => {}}
        onQuickAddPreset={onQuickAddPreset} onChangeChart={onChangeChart} />
    ))
    const grid = document.querySelector('[aria-label="Hazır kart önerileri"]')!
    const option = Array.from(grid.querySelectorAll('button')).find(button => button.textContent === addedCard.title)
    expect(option).toBeTruthy()
    act(() => option!.click())
    expect(document.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe(`${addedCard.title} için analiz kartı öner`)
  })

  it('eklenmiş olsa bile tablo seçeneğini gösterir ve kartı çoğaltmaz', async () => {
    const dynamicSource: KpiSourceDescriptor = { ...source, id: 'dynamic:new', kind: 'dynamic_table',
      name: 'Siparişler', group: 'Veri Tablolarım' }
    const dynamicCard: KpiCardConfig = { ...cards[0], id: 'dynamic-card', title: 'Siparişler', sourceId: dynamicSource.id }
    await act(async () => root.render(
      <KpiBuilderModal open anchorEl={anchor} sources={[dynamicSource]} presets={[dynamicCard]}
        editing={null} existingCards={[dynamicCard]} onClose={() => {}} onSave={() => {}}
        onQuickAddPreset={onQuickAddPreset} onChangeChart={onChangeChart} />
    ))
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({
      reply: 'Kart hazır.', suggestions: [{ preset: dynamicCard, sourceName: 'Siparişler', reason: '', charts: ['number'] }],
    })))
    const input = document.querySelector<HTMLTextAreaElement>('textarea')!
    expect(document.querySelector('[aria-label="Hazır kart önerileri"]')?.textContent).toContain('Siparişler')
    press(input, 'Tab')
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
    expect(onQuickAddPreset).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('Bu kart zaten ekli.')
  })

  it('seçilen kartı otomatik ve tek kez kaydeder', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        reply: 'Uygun kartı buldum.',
        suggestions: [{ preset: cards[0], sourceName: 'Randevular', reason: 'Randevuları gösterir.' }],
      }),
    })
    vi.stubGlobal('fetch', fetchMock)
    const input = document.querySelector<HTMLTextAreaElement>('[aria-label="Kart önerisi isteği"]')!
    press(input, 'Tab')
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).prompt).toBe('Randevu Sayısı için analiz kartı öner')
    expect(onQuickAddPreset).toHaveBeenCalledWith([cards[0]])
    expect(onQuickAddPreset).toHaveBeenCalledTimes(1)
    expect(document.body.textContent).toContain('Kart eklendi.')
  })

  it('uygun grafiklerden yalnızca biri seçilir ve aynı kart güncellenir', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({
      reply: 'Uygun kart:',
      suggestions: [{ preset: cards[0], sourceName: 'Randevular', reason: 'Sonuçlar', charts: ['line', 'bar'] }],
    })))
    const input = document.querySelector<HTMLTextAreaElement>('textarea')!
    press(input, 'Tab')
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
    const group = document.querySelector('[aria-label="Randevu Sayısı grafik türleri"]')!
    const choices = Array.from(group.querySelectorAll<HTMLButtonElement>('[role="radio"]'))
    const line = choices.find(button => button.textContent === 'Çizgi')!
    const bar = choices.find(button => button.textContent === 'Sütun')!
    expect(line.getAttribute('aria-checked')).toBe('true')
    expect(bar.getAttribute('aria-checked')).toBe('false')
    expect(choices.some(button => button.textContent === 'Pasta')).toBe(false)
    expect(onQuickAddPreset).toHaveBeenCalledWith([{ ...cards[0], chart: 'line' }])
    expect(onQuickAddPreset).toHaveBeenCalledTimes(1)
    await act(async () => { bar.click() })
    expect(onChangeChart).toHaveBeenCalledWith(cards[0].id, 'bar')
    expect(onQuickAddPreset).toHaveBeenCalledTimes(1)
    expect(line.getAttribute('aria-checked')).toBe('false')
    expect(bar.getAttribute('aria-checked')).toBe('true')
    expect(choices.filter(button => button.getAttribute('aria-checked') === 'true')).toHaveLength(1)
  })

  it('grafik kaydı başarısızsa önceki seçimi korur', async () => {
    onChangeChart.mockResolvedValueOnce(false)
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({
      reply: 'Kart hazır.', suggestions: [{ preset: cards[0], sourceName: 'Randevular', reason: '', charts: ['line'] }],
    })))
    const input = document.querySelector<HTMLTextAreaElement>('textarea')!
    press(input, 'Tab')
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
    const choices = Array.from(document.querySelectorAll<HTMLButtonElement>('[aria-label="Randevu Sayısı grafik türleri"] [role="radio"]'))
    await act(async () => { choices.find(button => button.textContent === 'Sütun')!.click() })
    expect(choices.find(button => button.textContent === 'Çizgi')?.getAttribute('aria-checked')).toBe('true')
    expect(document.body.textContent).toContain('Grafik görünümü kaydedilemedi')
  })

  it('çoklu seçim dağılımında yalnızca karşılaştırmaya uygun grafikler gösterir', async () => {
    const groupedSource: KpiSourceDescriptor = { ...source, columns: [
      { id: 'status', name: 'Durum', fieldType: 'multiselect', values: ['A', 'B'] },
      { id: 'amount', name: 'Tutar', fieldType: 'currency' },
    ] }
    const grouped: KpiCardConfig = { ...cards[0], kind: 'breakdown', aggregation: 'sum',
      valueColumnId: 'amount', groupByColumnId: 'status', chart: 'hbar' }
    await act(async () => root.render(
      <KpiBuilderModal open anchorEl={anchor} sources={[groupedSource]} presets={[grouped]} editing={null}
        existingCards={[]} onClose={() => {}} onSave={() => {}}
        onQuickAddPreset={onQuickAddPreset} onChangeChart={onChangeChart} />
    ))
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({
      reply: 'Kart hazır.', suggestions: [{ preset: grouped, sourceName: 'Randevular', reason: '', charts: ['pie'] }],
    })))
    const input = document.querySelector<HTMLTextAreaElement>('textarea')!
    press(input, 'Tab')
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
    const group = document.querySelector('[aria-label="Randevu Sayısı grafik türleri"]')!
    expect(group.textContent).toContain('Yatay çubuk')
    expect(group.textContent).toContain('Tablo')
    expect(group.textContent).not.toContain('Pasta')
    expect(group.textContent).not.toContain('Çizgi')
    expect(onQuickAddPreset).toHaveBeenCalledWith([{ ...grouped, chart: 'hbar' }])
  })

  it('gruplu ortalamada gerçek toplam ölçümü gösterir, yanıltıcı pay sütunu göstermez', () => {
    const metric: KpiBreakdownMetric = {
      id: 'avg', title: 'Ortalama', sourceName: 'Tablo', tooltip: '', unit: { decimals: 0 },
      chip: 'brand', icon: 'sales', goodDirection: 'up', previous: null, compareLabel: '',
      upWord: '', downWord: '', defaultChart: 'table', supports: ['table'], kind: 'breakdown',
      headlineValue: 25, showShares: false, items: [{ name: 'A', value: 10 }, { name: 'B', value: 40 }],
    }
    expect(getKpiHeadline(metric)).toBe(25)
    act(() => root.render(<KpiChartView metric={metric} type="table" />))
    expect(container.textContent).toContain('Değer')
    expect(container.textContent).not.toContain('Pay')
  })

  it('mevcut kartı tekrar kaydetmez', async () => {
    await act(async () => root.render(
      <KpiBuilderModal open anchorEl={anchor} sources={[source]} presets={cards} editing={null}
        existingCards={[{ ...cards[0], chart: 'bar' }]} onClose={() => {}} onSave={() => {}}
        onQuickAddPreset={onQuickAddPreset} onChangeChart={onChangeChart} />
    ))
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({
      reply: 'Uygun kart:', suggestions: [{ preset: cards[0], sourceName: 'Randevular', reason: '', charts: ['number'] }],
    })))
    const input = document.querySelector<HTMLTextAreaElement>('textarea')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Randevu grafiği')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
    expect(onQuickAddPreset).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('Bu kart zaten ekli.')
    const selected = document.querySelector('[aria-label="Randevu Sayısı grafik türleri"] [aria-checked="true"]')
    expect(selected?.textContent).toBe('Sütun')
  })

  it('eski ortalama kartını sessizce başka bir göstergeye dönüştürmez', async () => {
    const dynamicSource: KpiSourceDescriptor = { ...source, columns: [
      { id: 'amount', name: 'Tutar', fieldType: 'currency' },
      { id: 'category', name: 'Tür', fieldType: 'select', values: ['A'] },
      { id: 'created', name: 'Oluşturulma', fieldType: 'date' },
      { id: 'paid', name: 'Ödeme', fieldType: 'date' },
    ] }
    const editing: KpiCardConfig = { ...cards[0], kind: 'breakdown', aggregation: 'avg',
      valueColumnId: 'amount', groupByColumnId: 'category', dateColumnId: 'paid', chart: 'donut' }
    const onSave = vi.fn()
    await act(async () => root.render(
      <KpiBuilderModal open anchorEl={anchor} sources={[dynamicSource]} presets={cards} editing={editing}
        existingCards={[]} onClose={() => {}} onSave={onSave} onQuickAddPreset={onQuickAddPreset} onChangeChart={onChangeChart} />
    ))
    const measure = Array.from(document.querySelectorAll('label')).find(label => label.textContent?.startsWith('Gösterge'))!.querySelector('select')!
    expect(measure.selectedOptions[0].textContent).toContain('Gösterge bulunamadı')
    expect(measure.textContent).not.toContain('Ortalama')
    const chartGroup = document.querySelector('[role="radiogroup"][aria-label="Grafik görünümü"]')!
    expect(Array.from(chartGroup.querySelectorAll('button')).find(button => button.textContent === 'Pasta')).toBeUndefined()
    expect(document.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true)
    expect(onSave).not.toHaveBeenCalled()
    act(() => { measure.value = JSON.stringify([dynamicSource.id, 'brk:category:sum:amount']); measure.dispatchEvent(new Event('change', { bubbles: true })) })
    await act(async () => { document.querySelector<HTMLButtonElement>('button[type="submit"]')!.click() })
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      aggregation: 'sum', valueColumnId: 'amount', groupByColumnId: 'category', dateColumnId: 'paid',
    }))
  })

  it('hedef kartını sade sayı veya tablo seçilse de hedefiyle kaydeder', async () => {
    const editing: KpiCardConfig = { ...cards[0], kind: 'goal', targetValue: 100, chart: 'gauge' }
    const onSave = vi.fn()
    await act(async () => root.render(
      <KpiBuilderModal open anchorEl={anchor} sources={[source]} presets={cards} editing={editing}
        existingCards={[editing]} onClose={() => {}} onSave={onSave} onQuickAddPreset={onQuickAddPreset} onChangeChart={onChangeChart} />
    ))
    const group = document.querySelector('[role="radiogroup"][aria-label="Grafik görünümü"]')!
    expect(group.textContent).not.toContain('Çizgi')
    const number = Array.from(group.querySelectorAll('button')).find(button => button.textContent === 'Sade sayı')!
    act(() => number.click())
    expect(number.getAttribute('aria-checked')).toBe('true')
    expect(group.querySelectorAll('[aria-checked="true"]')).toHaveLength(1)
    const target = document.querySelector<HTMLInputElement>('input[type="number"]')!
    const setTarget = (value: string) => act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(target, value)
      target.dispatchEvent(new Event('input', { bubbles: true }))
    })
    setTarget('0')
    expect(document.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true)
    expect(document.body.textContent).toContain('Hedef değer sıfırdan büyük olmalıdır.')
    setTarget('100')
    await act(async () => { document.querySelector<HTMLButtonElement>('button[type="submit"]')!.click() })
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ kind: 'goal', targetValue: 100, chart: 'number' }))
  })

  it('ölçüm ve dönem değişince yalnızca yeni veriye uygun grafiği seçer', async () => {
    const dynamicSource: KpiSourceDescriptor = { ...source, columns: [
      { id: 'tags', name: 'Etiketler', fieldType: 'multiselect' },
      { id: 'amount', name: 'Tutar', fieldType: 'currency' },
    ] }
    const editing: KpiCardConfig = { ...cards[0], chart: 'line' }
    const onSave = vi.fn()
    await act(async () => root.render(
      <KpiBuilderModal open anchorEl={anchor} sources={[dynamicSource]} presets={cards} editing={editing}
        existingCards={[editing]} onClose={() => {}} onSave={onSave} onQuickAddPreset={onQuickAddPreset} onChangeChart={onChangeChart} />
    ))
    const group = document.querySelector('[role="radiogroup"][aria-label="Grafik görünümü"]')!
    expect(group.textContent).not.toContain('Gösterge')
    const measure = Array.from(document.querySelectorAll('label')).find(label => label.textContent?.startsWith('Gösterge'))!.querySelector('select')!
    act(() => { measure.value = JSON.stringify([dynamicSource.id, 'brk:tags']); measure.dispatchEvent(new Event('change', { bubbles: true })) })
    expect(group.textContent).not.toContain('Pasta')
    expect(group.textContent).not.toContain('Çizgi')
    expect(group.querySelector('[aria-checked="true"]')?.textContent).toBe('Yatay çubuk')
    await act(async () => { document.querySelector<HTMLButtonElement>('button[type="submit"]')!.click() })
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'breakdown', aggregation: 'count', groupByColumnId: 'tags', chart: 'hbar',
    }))
  })

  it('tek günlük dönem seçildiğinde çizgi yerine sayı görünümünü kaydeder', async () => {
    const editing: KpiCardConfig = { ...cards[0], chart: 'line' }
    const onSave = vi.fn()
    await act(async () => root.render(
      <KpiBuilderModal open anchorEl={anchor} sources={[source]} presets={cards} editing={editing}
        existingCards={[editing]} onClose={() => {}} onSave={onSave} onQuickAddPreset={onQuickAddPreset} onChangeChart={onChangeChart} />
    ))
    const range = Array.from(document.querySelectorAll<HTMLLabelElement>('label'))
      .find(label => label.textContent?.startsWith('Dönem'))!.querySelector('select')!
    act(() => { range.value = 'today'; range.dispatchEvent(new Event('change', { bubbles: true })) })
    const group = document.querySelector('[role="radiogroup"][aria-label="Grafik görünümü"]')!
    expect(group.querySelector('[aria-checked="true"]')?.textContent).toBe('Sade sayı')
    expect(group.textContent).not.toContain('Çizgi')
    await act(async () => { document.querySelector<HTMLButtonElement>('button[type="submit"]')!.click() })
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ kind: 'time', dateRange: 'today', chart: 'number' }))
  })

  it('kaynağı veya ölçümü silinen kartı başka veriye dönüştürerek kaydetmez', async () => {
    const editing: KpiCardConfig = { ...cards[0], aggregation: 'sum', valueColumnId: 'removed' }
    const onSave = vi.fn()
    await act(async () => root.render(
      <KpiBuilderModal open anchorEl={anchor} sources={[source]} presets={cards} editing={editing}
        existingCards={[editing]} onClose={() => {}} onSave={onSave} onQuickAddPreset={onQuickAddPreset} onChangeChart={onChangeChart} />
    ))
    expect(document.body.textContent).toContain('Gösterge bulunamadı')
    expect(document.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true)
    expect(onSave).not.toHaveBeenCalled()
  })

  it('yerel ürün ve hizmet kartını sunucuya danışmadan ekler', async () => {
    const localCard: KpiCardConfig = { ...cards[0], id: 'local', sourceId: 'local:offerings', title: 'Ürün Dağılımı' }
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await act(async () => root.render(
      <KpiBuilderModal
        open
        anchorEl={anchor}
        sources={[source]}
        presets={[localCard]}
        editing={null}
        existingCards={[]}
        onClose={() => {}}
        onSave={() => {}}
        onQuickAddPreset={onQuickAddPreset}
        onChangeChart={onChangeChart}
      />
    ))
    const input = document.querySelector<HTMLTextAreaElement>('[aria-label="Kart önerisi isteği"]')!
    press(input, 'Tab')
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(onQuickAddPreset).toHaveBeenCalledWith([localCard])
  })

  it('kayıt başarısızsa başarı göstermez ve yeniden denemeye izin verir', async () => {
    onQuickAddPreset.mockResolvedValueOnce(false)
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({
      reply: 'Kart hazır.', suggestions: [{ preset: cards[0], sourceName: 'Randevular', reason: '', charts: ['number'] }],
    })))
    const input = document.querySelector<HTMLTextAreaElement>('textarea')!
    press(input, 'Tab')
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
    expect(document.body.textContent).toContain('Kart kaydedilemedi')
    expect(document.body.textContent).not.toContain('Kart eklendi.')
    await act(async () => { document.querySelector<HTMLButtonElement>('[aria-label="Randevu Sayısı ekle"]')!.click() })
    expect(document.body.textContent).toContain('Kart eklendi.')
    expect(onQuickAddPreset).toHaveBeenCalledTimes(2)
  })

  it('belirsiz istekte soru sorar ve yanıtı sohbet bağlamıyla gönderir', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ reply: 'Hangi dönem?', suggestions: [] }))
      .mockResolvedValueOnce(Response.json({ reply: 'Kart hazır.', suggestions: [
        { preset: cards[0], sourceName: 'Randevular', reason: '', charts: ['number'] },
      ] }))
    vi.stubGlobal('fetch', fetchMock)
    const input = document.querySelector<HTMLTextAreaElement>('textarea')!
    const write = (value: string) => act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    write('Randevuları göster')
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
    expect(onQuickAddPreset).not.toHaveBeenCalled()
    write('Bu ay')
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).history).toEqual([
      { role: 'user', text: 'Randevuları göster' }, { role: 'assistant', text: 'Hangi dönem?' },
    ])
    expect(onQuickAddPreset).toHaveBeenCalledTimes(1)
  })

  it('koşulu yalnızca sohbette onaylandıktan sonra kaydeder', async () => {
    const preset = { ...cards[0], alert: { operator: 'gt', threshold: 50 } }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({
      reply: 'Uyarıyı onaylıyor musunuz?',
      suggestions: [{ preset, sourceName: 'Randevular', reason: 'Uyarı' }],
    })))
    const input = document.querySelector<HTMLTextAreaElement>('textarea')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Randevu sayısı 50 geçerse uyar')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const send = input.parentElement?.querySelector('button')
    expect(send?.textContent).toBe('Ekle')
    await act(async () => { send!.click() })
    expect(onQuickAddPreset).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('Gösterge: Randevular — Kayıt sayısı')
    expect(document.body.textContent).toContain('Dönem: Son 30 gün')
    expect(document.body.textContent).toContain('Uyarı koşulu:')
    expect(document.body.textContent).toContain('Uyarı koşulu: 50 üzerinde')
    const approve = document.querySelector<HTMLButtonElement>('[role="log"] article button')!
    expect(approve.textContent).toBe('Onayla')
    await act(async () => { approve.click() })
    expect(onQuickAddPreset).toHaveBeenCalledWith([preset])
  })

  it('uyarı eklemeyi doğrular, iptalde girdiyi korur ve yalnızca onayla kaydeder', async () => {
    const editing = { ...cards[0], chart: 'line' as const }
    const onSave = vi.fn()
    const onClose = vi.fn()
    await act(async () => root.render(
      <KpiBuilderModal open anchorEl={anchor} sources={[source]} presets={cards} editing={editing}
        existingCards={[editing]} onClose={onClose} onSave={onSave} onQuickAddPreset={onQuickAddPreset} onChangeChart={onChangeChart} />
    ))
    const select = Array.from(document.querySelectorAll('label')).find(label => label.textContent?.startsWith('Uyarı koşulu'))!.querySelector('select')!
    act(() => { select.value = 'enabled'; select.dispatchEvent(new Event('change', { bubbles: true })) })
    const threshold = Array.from(document.querySelectorAll('label')).find(label => label.textContent?.startsWith('Uyarı sınırı'))!.querySelector('input')!
    const setValue = (value: string) => act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(threshold, value)
      threshold.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const submit = document.querySelector<HTMLButtonElement>('button[type="submit"]')!
    setValue('1.5')
    expect(submit.disabled).toBe(true)
    expect(document.body.textContent).toContain('tam sayı')
    setValue('50')
    expect(document.querySelector('[aria-label="Grafik görünümü"] [aria-checked="true"]')?.textContent).toBe('Sade sayı')
    act(() => submit.click())
    expect(onSave).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('Randevular · Kayıt sayısı')
    const dialog = document.querySelector('[aria-modal="true"]')!
    act(() => dialog.dispatchEvent(new Event('pointerdown', { bubbles: true })))
    expect(onClose).not.toHaveBeenCalled()
    press(dialog, 'Escape')
    expect(document.querySelector('[aria-modal="true"]')).toBeNull()
    expect(threshold.value).toBe('50')
    expect(onClose).not.toHaveBeenCalled()
    act(() => submit.click())
    const confirm = Array.from(document.querySelectorAll('[aria-modal="true"] button')).find(button => button.textContent === 'Kaydet') as HTMLButtonElement
    act(() => confirm.click())
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ chart: 'number', alert: { operator: 'gt', threshold: 50 } }))
  })

  it('uyarı koşulunun değiştirilmesi, kaldırılması ve dönem değişikliği için onay ister', async () => {
    const editing: KpiCardConfig = { ...cards[0], alert: { operator: 'gt', threshold: 50 } }
    const onSave = vi.fn()
    await act(async () => root.render(
      <KpiBuilderModal open anchorEl={anchor} sources={[source]} presets={cards} editing={editing}
        existingCards={[editing]} onClose={() => {}} onSave={onSave} onQuickAddPreset={onQuickAddPreset} onChangeChart={onChangeChart} />
    ))
    const submit = document.querySelector<HTMLButtonElement>('button[type="submit"]')!
    const range = Array.from(document.querySelectorAll('label')).find(label => label.textContent?.startsWith('Dönem'))!.querySelector('select')!
    act(() => { range.value = 'today'; range.dispatchEvent(new Event('change', { bubbles: true })) })
    act(() => submit.click())
    expect(onSave).not.toHaveBeenCalled()
    expect(document.querySelector('[aria-modal="true"]')?.textContent).toContain('Bugün')
    act(() => (Array.from(document.querySelectorAll('[aria-modal="true"] button')).find(b => b.textContent === 'Vazgeç') as HTMLButtonElement).click())
    const threshold = Array.from(document.querySelectorAll('label')).find(label => label.textContent?.startsWith('Uyarı sınırı'))!.querySelector('input')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(threshold, '100')
      threshold.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => submit.click())
    act(() => (Array.from(document.querySelectorAll('[aria-modal="true"] button')).find(b => b.textContent === 'Kaydet') as HTMLButtonElement).click())
    expect(onSave).toHaveBeenLastCalledWith(expect.objectContaining({ dateRange: 'today', alert: { operator: 'gt', threshold: 100 } }))
    const select = Array.from(document.querySelectorAll('label')).find(label => label.textContent?.startsWith('Uyarı koşulu'))!.querySelector('select')!
    act(() => { select.value = 'none'; select.dispatchEvent(new Event('change', { bubbles: true })) })
    act(() => submit.click())
    expect(document.querySelector('[aria-modal="true"]')?.textContent).toContain('Uyarı koşulu kaldırılacak')
    act(() => (Array.from(document.querySelectorAll('[aria-modal="true"] button')).find(b => b.textContent === 'Kaydet') as HTMLButtonElement).click())
    expect(onSave).toHaveBeenLastCalledWith(expect.objectContaining({ alert: undefined }))
  })

  it('uyarı açıkken dağılım ölçümünü sessizce uyarıya dönüştürmez', async () => {
    const withGroups: KpiSourceDescriptor = { ...source, columns: [{ id: 'status', name: 'Durum', fieldType: 'select' }] }
    const editing: KpiCardConfig = { ...cards[0], alert: { operator: 'gt', threshold: 50 } }
    await act(async () => root.render(
      <KpiBuilderModal open anchorEl={anchor} sources={[withGroups]} presets={cards} editing={editing}
        existingCards={[editing]} onClose={() => {}} onSave={() => {}} onQuickAddPreset={onQuickAddPreset} onChangeChart={onChangeChart} />
    ))
    const measure = Array.from(document.querySelectorAll('label')).find(label => label.textContent?.startsWith('Gösterge'))!.querySelector('select')!
    act(() => { measure.value = JSON.stringify([withGroups.id, 'brk:status']); measure.dispatchEvent(new Event('change', { bubbles: true })) })
    expect(document.body.textContent).toContain('Uyarı için tek bir ölçüm seçin')
    expect(document.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true)
  })

  it('kaynak, sayısal ölçüm ve filtre değişikliğini koşuldan ayrı gösterip onaylatır', async () => {
    const expenses: KpiSourceDescriptor = { ...source, id: 'dynamic:expenses', name: 'Giderler', group: 'Veri Tablolarım', columns: [
      { id: 'amount', name: 'Tutar', fieldType: 'currency', currencySymbol: '₺' },
      { id: 'category', name: 'Tür', fieldType: 'select', values: ['Yazılım', 'Diğer'] },
    ] }
    const editing: KpiCardConfig = { ...cards[0], alert: { operator: 'gt', threshold: 50 } }
    const onSave = vi.fn()
    await act(async () => root.render(
      <KpiBuilderModal open anchorEl={anchor} sources={[source, expenses]} presets={cards} editing={editing}
        existingCards={[editing]} onClose={() => {}} onSave={onSave} onQuickAddPreset={onQuickAddPreset} onChangeChart={onChangeChart} />
    ))
    const choose = (label: string, value: string) => {
      const field = Array.from(document.querySelectorAll('label')).find(item => item.textContent?.startsWith(label))!.querySelector('select')!
      act(() => { field.value = value; field.dispatchEvent(new Event('change', { bubbles: true })) })
    }
    choose('Gösterge', JSON.stringify([expenses.id, 'sum:amount']))
    choose('Filtre', 'category')
    const threshold = Array.from(document.querySelectorAll('label')).find(label => label.textContent?.startsWith('Uyarı sınırı'))!.querySelector('input')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(threshold, '5000.5')
      threshold.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => document.querySelector<HTMLButtonElement>('button[type="submit"]')!.click())
    const confirm = document.querySelector('[aria-modal="true"]')!
    expect(confirm.textContent).toContain('Giderler · Toplam Tutar · Tür: Yazılım')
    expect(confirm.textContent).toContain('5.000,5 TL üzerinde')
    expect(onSave).not.toHaveBeenCalled()
    act(() => (Array.from(confirm.querySelectorAll('button')).find(b => b.textContent === 'Kaydet') as HTMLButtonElement).click())
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      sourceId: expenses.id, aggregation: 'sum', valueColumnId: 'amount',
      filterColumnId: 'category', filterValue: 'Yazılım', alert: { operator: 'gt', threshold: 5000.5 },
    }))
  })

  it('5.000 TL aşılınca bir kez bildirir, normale dönünce yeniden kurulur', () => {
    const notify = vi.spyOn(toast, 'error').mockReturnValue('test')
    let card: KpiCardConfig = { ...cards[0], dateRange: 'this_month', alert: { operator: 'gt', threshold: 5000 } }
    const render = (headlineValue: number) => {
      const metric: KpiTimeMetric = {
        id: card.id, title: 'Yapay Zeka Harcaması', sourceName: 'Asistan', tooltip: 'Harcama',
        unit: { prefix: '₺', decimals: 2 }, chip: 'brand', icon: 'credit', goodDirection: 'down',
        previous: null, compareLabel: '', upWord: '', downWord: '', defaultChart: 'number', supports: ['number'],
        kind: 'time', headline: 'sum', headlineValue, points: [],
      }
      act(() => root.render(<KpiCard alertCard={card} metric={metric} chart="number" onEdit={vi.fn()} onRemove={vi.fn()} />))
    }
    render(5000)
    expect(notify).not.toHaveBeenCalled()
    render(5000.01)
    expect(container.textContent).toContain('Uyarı · Bu ay · 5.000 TL üzerinde')
    render(5500)
    expect(notify).toHaveBeenCalledTimes(1)
    render(4000)
    render(5100)
    expect(notify).toHaveBeenCalledTimes(2)
    card = { ...card, alert: { operator: 'gt', threshold: 4500 } }
    render(5100)
    expect(notify).toHaveBeenCalledTimes(3)
    expect(container.querySelector('[aria-label="Yapay Zeka Harcaması düzenle"]')).toBeTruthy()
  })

  it('başarısız kayıtta formu korur ve eski değerlendirmeyle yeni uyarıyı tetiklemez', async () => {
    const notify = vi.spyOn(toast, 'error').mockReturnValue('test')
    const timer = vi.spyOn(window, 'setInterval')
    const card: KpiCardConfig = { ...cards[0], alert: { operator: 'gt', threshold: 100 } }
    const metric: KpiTimeMetric = {
      id: card.id, title: card.title, sourceName: source.name, tooltip: '', unit: { decimals: 0 },
      chip: 'brand', icon: 'sales', goodDirection: 'up', previous: null, compareLabel: '',
      upWord: '', downWord: '', defaultChart: 'number', supports: ['number'], kind: 'time',
      headline: 'sum', headlineValue: 50, points: [],
    }
    const pending: Array<(response: Response) => void> = []
    let saves = 0
    vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
      if (url.includes('/bootstrap')) return Promise.resolve(Response.json({ sources: [source], cards: [card], presets: [], metrics: { [card.id]: metric } }))
      if (url.endsWith('/kpi/cards') && init?.method === 'PUT') {
        saves += 1
        return Promise.resolve(saves === 1 ? new Response(null, { status: 500 }) : Response.json({}))
      }
      if (url.endsWith('/kpi/evaluate')) return new Promise<Response>(resolve => pending.push(resolve))
      return Promise.resolve(Response.json({}))
    }))
    await act(async () => root.render(<IsletmeOzetSection profile={emptyBusinessProfile()} scope="kpi-alert-race" />))
    const poll = timer.mock.calls.find(([, delay]) => delay === 5000)?.[0]
    expect(typeof poll).toBe('function')
    act(() => { if (typeof poll === 'function') poll() })
    expect(pending).toHaveLength(1)
    act(() => container.querySelector<HTMLButtonElement>(`[aria-label="${card.title} düzenle"]`)!.click())
    const threshold = Array.from(document.querySelectorAll('label')).find(label => label.textContent?.startsWith('Uyarı sınırı'))!.querySelector('input')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(threshold, '5')
      threshold.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const save = async () => {
      act(() => document.querySelector<HTMLButtonElement>('button[type="submit"]')!.click())
      await act(async () => (Array.from(document.querySelectorAll('[aria-modal="true"] button')).find(b => b.textContent === 'Kaydet') as HTMLButtonElement).click())
    }
    await save()
    expect(document.querySelector('[aria-label="Kartı Düzenle"]')).toBeTruthy()
    expect(threshold.value).toBe('5')
    expect(notify).toHaveBeenCalledWith('Kartlar kaydedilemedi.')
    notify.mockClear()
    await save()
    expect(pending).toHaveLength(2)
    expect(container.querySelector(`[aria-label="${card.title}"]`)).toBeNull()
    await act(async () => pending[0](Response.json({ metrics: { [card.id]: metric } })))
    expect(container.querySelector(`[aria-label="${card.title}"]`)).toBeNull()
    expect(notify).not.toHaveBeenCalled()
    await act(async () => pending[1](Response.json({ metrics: { [card.id]: { ...metric, headlineValue: 0 } } })))
    expect(container.textContent).toContain('İzleniyor')
    expect(notify).not.toHaveBeenCalled()
  })
})
