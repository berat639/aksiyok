import { describe, expect, it } from 'vitest'
import {
  MAX_PATHS,
  describeCondition,
  flowGraphHash,
  simplifyPaths,
  summarizeFlow,
  type FlowEdgeLike,
  type FlowNodeLike,
} from './flow-path-summary'

const cond = (id: string, data: Record<string, any>): FlowNodeLike => ({ id, type: 'conditionNode', data })
const act = (id: string, data: Record<string, any> = { action: 'end_call' }): FlowNodeLike => ({ id, type: 'actionNode', data })
const edge = (source: string, target: string, sourceHandle?: string): FlowEdgeLike => ({ source, target, sourceHandle })
const start: FlowNodeLike = { id: 's', type: 'startNode', data: { label: 'Başla' } }

describe('flow-path-summary', () => {
  it('kayıtlı / kayıtsız dalını Türkçe anlatır', () => {
    const nodes = [start, cond('c', { conditionField: 'kayitli', operator: 'equals', conditionValue: 'true' }), act('a1'), act('a2', { action: 'transfer_call' })]
    const edges = [edge('s', 'c'), edge('c', 'a1', 'true'), edge('c', 'a2', 'false')]
    const sum = summarizeFlow(nodes, edges)
    expect(sum.a1.when[0]).toContain('Kayıtlı kişi / müşteri mi? Evet')
    expect(sum.a2.when[0]).toContain('Kayıtlı kişi / müşteri mi? Hayır')
    expect(sum.c.next).toHaveLength(2)
    expect(JSON.stringify(sum)).not.toMatch(/==|!=|AND|OR\b|caller\./)
  })

  it('saat aralığını anlatır', () => {
    const text = describeCondition({ conditionField: 'time.hour', operator: 'between', conditionValue: '9', conditionValueTo: '18' })
    expect(text).toBe('Saat 09–18 arasındaysa')
  })

  it('ulaşılamayan adımı uyarıyla işaretler', () => {
    const nodes = [start, act('a1'), act('orphan')]
    const sum = summarizeFlow(nodes, [edge('s', 'a1')])
    expect(sum.orphan.reachable).toBe(false)
    expect(sum.orphan.warnings.join(' ')).toContain('hiçbir yoldan gelinmiyor')
    expect(sum.a1.reachable).toBe(true)
  })

  it('döngüde sonsuza gitmez ve uyarı verir', () => {
    const nodes = [start, { id: 'f', type: 'fieldNode', data: { label: 'Ad', fieldName: 'musteri_adi' } }, cond('c', { conditionField: 'musteri_adi', operator: 'notEmpty' })]
    const edges = [edge('s', 'f'), edge('f', 'c'), edge('c', 'f', 'false')]
    const sum = summarizeFlow(nodes, edges)
    expect(sum.f.warnings.join(' ')).toContain('döngü')
    expect(sum.c.warnings.join(' ')).toContain('döngü')
  })

  it('tamamlayıcı yolları sadeleştirir (A ve B + A ve B değil → A)', () => {
    const nodes = [
      start,
      cond('c1', { conditionField: 'caller.isVip', operator: 'equals', conditionValue: 'true' }),
      cond('c2', { conditionField: 'clinic.isOpen', operator: 'equals', conditionValue: 'true' }),
      act('x'),
    ]
    const edges = [edge('s', 'c1'), edge('c1', 'c2', 'true'), edge('c2', 'x', 'true'), edge('c2', 'x', 'false')]
    const sum = summarizeFlow(nodes, edges)
    expect(sum.x.when).toHaveLength(1)
    expect(sum.x.when[0]).toContain('Özel hattan mı arıyor? Evet')
    expect(sum.x.when[0]).not.toContain('Klinik')
  })

  it('her koşulda gelinen adım için "Her durumda" yazar', () => {
    const nodes = [start, cond('c', { conditionField: 'caller.isVip', operator: 'equals', conditionValue: 'true' }), act('x')]
    const edges = [edge('s', 'c'), edge('c', 'x', 'true'), edge('c', 'x', 'false')]
    expect(summarizeFlow(nodes, edges).x.when).toEqual(['Her durumda'])
  })

  it('ve / veya bağlacını Türkçe yazar', () => {
    const data = {
      conditionLogic: 'OR',
      rules: [
        { field: 'caller.isVip', operator: 'equals', value: 'true' },
        { field: 'time.hour', operator: 'gte', value: '18' },
      ],
    }
    const text = describeCondition(data)
    expect(text).toContain(' veya ')
    expect(describeCondition({ ...data, conditionLogic: 'AND' })).toContain(' ve ')
  })

  it('olayla tetiklenen aksiyonu ulaşılabilir sayar', () => {
    const nodes = [start, act('ev', { action: 'send_sms', eventTrigger: 'on_silence' })]
    const sum = summarizeFlow(nodes, [])
    expect(sum.ev.reachable).toBe(true)
    expect(sum.ev.when[0]).toContain('Sessiz kalındığında')
  })

  it('eski webhook adımını desteklenmiyor diye işaretler', () => {
    const nodes = [start, act('w', { action: 'webhook', webhookUrl: 'x' })]
    const sum = summarizeFlow(nodes, [edge('s', 'w')])
    expect(sum.w.warnings.join(' ')).toContain('artık desteklenmiyor')
    expect(sum.w.does).not.toMatch(/webhook/i)
  })

  it('200 yol sınırını uygular', () => {
    // 9 ardışık koşul, iki dal da bir sonrakine → 2^9 yol; sınır devreye girmeli.
    const nodes: FlowNodeLike[] = [start]
    const edges: FlowEdgeLike[] = [edge('s', 'c0')]
    for (let i = 0; i < 10; i++) {
      nodes.push(cond(`c${i}`, { conditionField: 'time.hour', operator: 'gt', conditionValue: String(i) }))
      edges.push(edge(`c${i}`, `c${i + 1}`, 'true'), edge(`c${i}`, `c${i + 1}`, 'false'))
    }
    nodes.push(act('c10'))
    const sum = summarizeFlow(nodes, edges)
    expect(sum.c10.truncated).toBe(true)
    expect(sum.c10.warnings.join(' ')).toContain(String(MAX_PATHS))
  })

  it('çelişkili yolları atar ve yinelenenleri tekilleştirir', () => {
    const a = { id: 'k#0', positive: true, text: 'A' }
    const notA = { ...a, positive: false, text: 'A değil' }
    expect(simplifyPaths([[a, notA], [a], [a]])).toHaveLength(1)
  })

  it('yapı aynı kaldıkça parmak izi değişmez, konum ve geçici alanlar sayılmaz', () => {
    const n1 = [{ id: 'a', type: 'actionNode', data: { action: 'end_call', _issue: 1 } }]
    const n2 = [{ id: 'a', type: 'actionNode', data: { action: 'end_call' } }]
    expect(flowGraphHash(n1, [])).toBe(flowGraphHash(n2, []))
    expect(flowGraphHash(n1, [])).not.toBe(flowGraphHash([{ id: 'a', type: 'actionNode', data: { action: 'transfer_call' } }], []))
  })

  it('dinamik tablo sütunlarını ve çoklu koşulları ham değişken kodu sızdırmadan Türkçe özetler', () => {
    const nodes: FlowNodeLike[] = [
      start,
      {
        id: 'f_survey',
        type: 'fieldNode',
        data: {
          label: 'Memnuniyet Anketi · Puan',
          fieldName: 'memnuniyet_anketi__puan',
          description: 'Hizmetimize 1 ile 10 arasında kaç puan verirsiniz?',
          sourceTableName: 'Memnuniyet Anketi',
          sourceColumnName: 'Puan',
        },
      },
      cond('c_dyn', {
        conditionLogic: 'AND',
        rules: [
          {
            field: 'musteriler__ozel_uye_mi',
            operator: 'equals',
            value: 'true',
            sourceTableName: 'Müşteriler',
            sourceColumnName: 'Özel Üye mi?',
          },
          {
            field: 'memnuniyet_anketi__puan',
            operator: 'gte',
            value: '8',
            sourceTableName: 'Memnuniyet Anketi',
            sourceColumnName: 'Puan',
          },
        ],
      }),
      act('a_save', { action: 'save_record', targetTableName: 'Memnuniyet Anketi' }),
      act('a_transfer', { action: 'transfer_call' }),
    ]
    const edges = [
      edge('s', 'f_survey'),
      edge('f_survey', 'c_dyn'),
      edge('c_dyn', 'a_save', 'true'),
      edge('c_dyn', 'a_transfer', 'false'),
    ]
    const sum = summarizeFlow(nodes, edges, {
      musteriler__ozel_uye_mi: 'Müşteriler · Özel Üye mi?',
      memnuniyet_anketi__puan: 'Memnuniyet Anketi · Puan',
    })

    expect(sum.f_survey.does).toContain('Memnuniyet Anketi · Puan')
    expect(sum.a_save.when[0]).toContain('Müşteriler · Özel Üye mi?')
    expect(sum.a_save.when[0]).toContain('Memnuniyet Anketi · Puan')
    expect(JSON.stringify(sum)).not.toContain('musteriler__ozel_uye_mi')
    expect(JSON.stringify(sum)).not.toContain('memnuniyet_anketi__puan')
    expect(JSON.stringify(sum)).not.toMatch(/==|!=|\bAND\b|\bOR\b/)
  })

  it('özel tablo kayıt durumu (__row_exists__) ve sütun varlık kontrolünü (existsInTable) temiz Türkçe özetler', () => {
    const nodes: FlowNodeLike[] = [
      start,
      cond('c_exists', {
        conditionLogic: 'AND',
        rules: [
          {
            field: 'musteriler____kayitli',
            operator: 'equals',
            value: 'true',
            sourceTableName: 'Müşteriler',
            sourceColumnId: '__row_exists__',
          },
        ],
      }),
      cond('c_col', {
        conditionLogic: 'AND',
        rules: [
          {
            field: 'urun_stoku__kalem',
            operator: 'existsInTable',
            value: '',
            sourceTableName: 'Ürün & Demirbaş Stoku',
            sourceColumnName: 'Kalem / Ürün Adı',
          },
        ],
      }),
      act('a_ok', { action: 'end_call' }),
      act('a_miss_tbl', { action: 'transfer_call' }),
      act('a_miss_col', { action: 'transfer_call' }),
    ]
    const edges = [
      edge('s', 'c_exists'),
      edge('c_exists', 'c_col', 'true'),
      edge('c_exists', 'a_miss_tbl', 'false'),
      edge('c_col', 'a_ok', 'true'),
      edge('c_col', 'a_miss_col', 'false'),
    ]
    const sum = summarizeFlow(nodes, edges)

    expect(sum.a_ok.when[0]).toContain('Müşteriler · Bu tabloda kayıtlı mı? Evet')
    expect(sum.a_ok.when[0]).toContain('Ürün & Demirbaş Stoku · Kalem / Ürün Adı tabloda kayıtlıysa')
    expect(sum.a_miss_tbl.when[0]).toContain('Müşteriler · Bu tabloda kayıtlı mı? Hayır')
    expect(sum.a_miss_col.when[0]).toContain('Ürün & Demirbaş Stoku · Kalem / Ürün Adı tabloda kayıtlı değilse')
    expect(JSON.stringify(sum)).not.toContain('____kayitli')
    expect(JSON.stringify(sum)).not.toContain('existsInTable')
  })

  it('görselden oku ve tabloda ara adımını ve bağlı koşul dallarını Türkçe özetler', () => {
    const nodes: FlowNodeLike[] = [
      start,
      act('main_end', { action: 'end_call' }),
      act('img_lookup', {
        action: 'lookup_whatsapp_image',
        eventTrigger: 'on_whatsapp_image',
        targetTableName: 'Stok',
        targetColumnNames: ['Stok Kodu', 'Barkod'],
      }),
      cond('c_img', {
        conditionField: 'image.matched',
        operator: 'equals',
        conditionValue: 'true',
      }),
      act('a_found', { action: 'send_wa_message', message: 'Ürün mevcut.' }),
      act('a_miss', { action: 'send_wa_message', message: 'Ürün bulunamadı.' }),
    ]
    const edges = [
      edge('s', 'main_end'),
      edge('img_lookup', 'c_img'),
      edge('c_img', 'a_found', 'true'),
      edge('c_img', 'a_miss', 'false'),
    ]

    const sum = summarizeFlow(nodes, edges)
    expect(sum.img_lookup.reachable).toBe(true)
    expect(sum.img_lookup.does).toContain('Stok')
    expect(sum.img_lookup.does).toContain('Stok Kodu, Barkod')
    expect(sum.img_lookup.when[0]).toContain('WhatsApp üzerinden görsel gönderildiğinde')
    expect(sum.c_img.reachable).toBe(true)
    expect(sum.a_found.reachable).toBe(true)
    expect(sum.a_found.when[0]).toContain('Görsel · Eşleşen kayıt bulundu mu? Evet')
    expect(sum.a_miss.when[0]).toContain('Görsel · Eşleşen kayıt bulundu mu? Hayır')
    expect(JSON.stringify(sum)).not.toContain('image.matched')
    expect(JSON.stringify(sum)).not.toContain('lookup_whatsapp_image')

    // Yaprak (çıkışsız) görsel okuma adımında gereksiz uyarı çıkmamalı
    const leafSum = summarizeFlow([start, act('img_only', { action: 'lookup_whatsapp_image', targetTableName: 'Stok' })], [])
    expect(leafSum.img_only.reachable).toBe(true)
    expect(leafSum.img_only.warnings).toEqual([])
  })

  it('çizgi akış modu (Serbest / Sıkı) değişince grafik parmak izi güncellenir', () => {
    const nodes: FlowNodeLike[] = [start, act('a1')]
    const freeHash = flowGraphHash(nodes, [{ source: 's', target: 'a1', data: { flowMode: 'free' } }])
    const strictHash = flowGraphHash(nodes, [{ source: 's', target: 'a1', data: { flowMode: 'strict', strictMessage: 'Önce bunu tamamlayalım' } }])
    expect(freeHash).not.toBe(strictHash)
  })
})
