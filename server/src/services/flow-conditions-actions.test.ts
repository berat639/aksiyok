import { describe, expect, test } from 'bun:test'
import {
  evaluateConditionGroup,
  evaluateConditionNode,
  evaluateConditionRule,
  flowToPromptText,
  flowToToolFields,
  type ConversationFlow,
  type FlowEdge,
  type FlowNode,
} from '../db/repositories/flows'
import { validateConversationFlow } from './flow-validation'
import { buildFlowNodePrompt, FlowEngine } from './flow-engine'
import { runFlowSimulationStep } from './flow-simulator'
import { normalizeAppointmentDate, normalizeAppointmentTime } from './assistant-appointments'

describe('Diagram Conditions & Actions — Full End-to-End Verification', () => {
  test('evaluates all 15 condition operators accurately in Turkish', () => {
    const fields = {
      kayitli: 'true',
      sikayet: 'Yirmilik diş çekimi ve kanal tedavisi',
      puan: '8',
      sehir: 'Ankara',
      not: '',
      user_intent: 'operatöre bağlanmak ve fiyat öğrenmek istiyor',
    }

    expect(evaluateConditionRule({ field: 'kayitli', operator: 'equals', value: 'true' }, fields)).toBe(true)
    expect(evaluateConditionRule({ field: 'caller.isKnownPatient', operator: 'equals', value: 'evet' }, fields)).toBe(true)
    expect(evaluateConditionRule({ field: 'kayitli', operator: 'notEquals', value: 'false' }, fields)).toBe(true)
    expect(evaluateConditionRule({ field: 'sikayet', operator: 'contains', value: 'kanal' }, fields)).toBe(true)
    expect(evaluateConditionRule({ field: 'sikayet', operator: 'notContains', value: 'implant' }, fields)).toBe(true)
    expect(evaluateConditionRule({ field: 'sikayet', operator: 'startsWith', value: 'yirmilik' }, fields)).toBe(true)
    expect(evaluateConditionRule({ field: 'sikayet', operator: 'regex', value: 'çekim.*kanal' }, fields)).toBe(true)
    expect(evaluateConditionRule({ field: 'puan', operator: 'gt', value: '5' }, fields)).toBe(true)
    expect(evaluateConditionRule({ field: 'puan', operator: 'gte', value: '8' }, fields)).toBe(true)
    expect(evaluateConditionRule({ field: 'puan', operator: 'lt', value: '10' }, fields)).toBe(true)
    expect(evaluateConditionRule({ field: 'puan', operator: 'lte', value: '8' }, fields)).toBe(true)
    expect(evaluateConditionRule({ field: 'puan', operator: 'between', value: '7', valueTo: '9' }, fields)).toBe(true)
    expect(evaluateConditionRule({ field: 'sehir', operator: 'in', value: 'İstanbul, Ankara, İzmir' }, fields)).toBe(true)
    expect(evaluateConditionRule({ field: 'not', operator: 'isEmpty' }, fields)).toBe(true)
    expect(evaluateConditionRule({ field: 'sikayet', operator: 'notEmpty' }, fields)).toBe(true)
    expect(evaluateConditionRule({ field: 'user_intent', operator: 'intent', value: 'fiyat öğrenmek' }, fields)).toBe(true)
  })

  describe('Stok sorgulama akışı', () => {
    const nodes: FlowNode[] = [
      { id: 'start', type: 'START', position: { x: 0, y: 0 }, data: {} },
      { id: 'product', type: 'FIELD', position: { x: 0, y: 0 }, data: { fieldName: 'stok__urun', fieldType: 'text', required: true } },
      { id: 'lookup', type: 'CONDITION', position: { x: 0, y: 0 }, data: { conditionField: 'stok__urun', operator: 'existsInTable', sourceColumnId: 'product' } },
      { id: 'ask_again', type: 'FIELD', position: { x: 0, y: 0 }, data: {
        fieldName: 'stok_baska_urun', fieldType: 'boolean', required: true, description: 'Başka bir ürün sorgulamak ister misiniz?',
        stockProductColumnId: 'product',
        stockQuantityColumnId: 'quantity',
        stockResponses: { available: 'Ürün stokta mevcut.', empty: 'Stokta yok.', unknown: 'Miktar bilinmiyor.', notFound: 'Ürün doğrulanamadı.' },
      } },
      { id: 'repeat', type: 'CONDITION', position: { x: 0, y: 0 }, data: {
        conditionField: 'stok_baska_urun', operator: 'equals', conditionValue: 'true', stockRepeat: true,
        stockProductField: 'stok__urun', stockProductColumnId: 'product', stockQuantityField: 'stok__miktar', stockQuantityColumnId: 'quantity',
      } },
      { id: 'end', type: 'END', position: { x: 0, y: 0 }, data: { message: 'İyi günler.' } },
    ]
    const edges = [
      { id: '1', source: 'start', target: 'product' },
      { id: '2', source: 'product', target: 'lookup' },
      { id: '3', source: 'lookup', target: 'ask_again', sourceHandle: 'true' },
      { id: '4', source: 'lookup', target: 'ask_again', sourceHandle: 'false' },
      { id: '5', source: 'ask_again', target: 'repeat' },
      { id: '6', source: 'repeat', target: 'product', sourceHandle: 'true' },
      { id: '7', source: 'repeat', target: 'end', sourceHandle: 'false' },
    ]
    const flow: ConversationFlow = { id: 'stock', name: 'Stok', nodes, edges, isActive: true, createdAt: '', updatedAt: '' }

    test('motor ve simülatör miktarı ve bulunamayan bilgiyi tutarlı aktarır', async () => {
      const cases: Array<{ fields: Record<string, string>; text: string }> = [
        { fields: { _col_exists__product: 'true', _col__quantity: '4' }, text: 'Güncel stok miktarı: 4' },
        { fields: { _col_exists__product: 'true', _col__quantity: '0' }, text: 'Stokta yok' },
        { fields: { _col_exists__product: 'true' }, text: 'Miktar bilinmiyor' },
        { fields: { _col_exists__product: 'true', _col__quantity: '-1' }, text: 'Miktar bilinmiyor' },
        { fields: { _col_exists__product: 'false' }, text: 'Ürün doğrulanamadı' },
      ]
      for (const item of cases) {
        const fields = { stok__urun: 'Ürün', ...item.fields }
        const engine = FlowEngine.fromMemory(flow, { initialFields: fields })
        const result = await engine.accept({})
        expect(result.next?.nodeId).toBe('ask_again')
        expect(result.next?.prompt).toContain(item.text)
        expect(result.next?.prompt).toContain('Başka bir ürün')
        const simulation = await runFlowSimulationStep({ nodes, edges, fields, skipReply: true })
        expect(simulation.currentNodeId).toBe('ask_again')
        expect(simulation.nextInstruction).toContain(item.text)
        expect((await engine.accept({ fields: { stok_baska_urun: 'hayır' } })).next?.nodeId).toBe('end')
      }
      expect(buildFlowNodePrompt(flow, nodes[3], {})).toContain('doğrulanamadı')
      const customizedEnd: FlowNode = { ...nodes[3], data: { ...nodes[3].data, stockResponses: {
        available: 'Özel stok mesajı.', empty: 'Tükendi.', unknown: 'Bilinmiyor.', notFound: 'Bulunamadı.',
      } } }
      expect(buildFlowNodePrompt(flow, customizedEnd, { _col_exists__product: 'true', _col__quantity: '4' })).toContain('Özel stok mesajı. Güncel stok miktarı: 4')
      const legacyEnd: FlowNode = { id: 'old', type: 'END', position: { x: 0, y: 0 }, data: { message: 'Stok mevcut.', stockQuantityColumnId: 'quantity' } }
      expect(buildFlowNodePrompt(flow, legacyEnd, { _col__quantity: '4' })).toContain('Güncel stok miktarı: 4')
    })

    test('evet yeni ürün sorar ve önceki sonuçları temizler', async () => {
      const fields = { stok__urun: 'İlk ürün', stok__miktar: '4', _col__product: 'İlk ürün', _col_exists__product: 'true', _col__quantity: '4' }
      const engine = FlowEngine.fromMemory(flow, { initialFields: fields })
      expect((await engine.accept({})).next?.nodeId).toBe('ask_again')
      const again = await engine.accept({ fields: { stok_baska_urun: 'evet' } })
      expect(again.next?.nodeId).toBe('product')
      expect(again.fields.stok__urun).toBeUndefined()
      expect(again.fields._col__quantity).toBeUndefined()
      const second = await engine.accept({ fields: { stok__urun: 'İkinci ürün', _col_exists__product: 'true', _col__quantity: '2' } })
      expect(second.next?.nodeId).toBe('ask_again')
      expect(second.next?.prompt).toContain('Güncel stok miktarı: 2')
      const simulation = await runFlowSimulationStep({ nodes, edges, currentNodeId: 'ask_again', fields: { ...fields, stok_baska_urun: 'evet' }, skipReply: true })
      expect(simulation.currentNodeId).toBe('product')
      expect(simulation.fields.stok__urun).toBeUndefined()
      expect(simulation.fields._col__quantity).toBeUndefined()
      const unsure = await runFlowSimulationStep({ nodes, edges, currentNodeId: 'ask_again', fields: { ...fields, stok_baska_urun: 'belki' }, skipReply: true })
      expect(unsure.currentNodeId).toBe('ask_again')
      const finish = await runFlowSimulationStep({ nodes, edges, currentNodeId: 'ask_again', fields: { ...fields, stok_baska_urun: 'hayır' }, skipReply: true })
      expect(finish.currentNodeId).toBe('end')
      expect(finish.completed).toBe(true)
    })

    test('tek sorgu sonucu ürün adı ve miktarıyla akışı tamamlar', async () => {
      const simpleNodes: FlowNode[] = [
        { id: 'start', type: 'START', position: { x: 0, y: 0 }, data: {} },
        { id: 'query', type: 'FIELD', position: { x: 0, y: 0 }, data: { fieldName: 'stok__urun', required: true } },
        { id: 'lookup', type: 'CONDITION', position: { x: 0, y: 0 }, data: { conditionField: 'stok__urun', sourceColumnId: 'product', operator: 'existsInTable' } },
        { id: 'end', type: 'END', position: { x: 0, y: 0 }, data: {
          message: 'İyi günler.',
          lookupResult: { matchColumnId: 'product', displayColumnId: 'product', fallbackColumnId: 'code', valueColumnId: 'quantity', displayLabel: 'Ürün', valueLabel: 'Mevcut stok' },
        } },
      ]
      const simpleEdges = [
        { id: '1', source: 'start', target: 'query' },
        { id: '2', source: 'query', target: 'lookup' },
        { id: '3', source: 'lookup', sourceHandle: 'true', target: 'end' },
        { id: '4', source: 'lookup', sourceHandle: 'false', target: 'end' },
      ]
      const simpleFlow: ConversationFlow = { ...flow, nodes: simpleNodes, edges: simpleEdges }
      for (const [quantity, message] of [['4', 'Mevcut stok: 4'], ['0', 'Mevcut stok: 0'], ['', 'Mevcut stok bilgisi bulunamadı']] as const) {
        const fields = { stok__urun: 'STK-1', _col_exists__product: 'true', _col__product: 'Kalem', _col__quantity: quantity }
        const result = await FlowEngine.fromMemory(simpleFlow, { initialFields: fields }).accept({})
        expect(result.completed).toBe(true)
        expect(result.next?.nodeId).toBe('end')
        expect(result.next?.prompt).toContain(message)
        const simulation = await runFlowSimulationStep({ nodes: simpleNodes, edges: simpleEdges, fields, skipReply: true })
        expect(simulation.nextInstruction).toContain(message)
        expect(simulation.completed).toBe(true)
      }
      const prompt = buildFlowNodePrompt(simpleFlow, simpleNodes[3], { _col_exists__product: 'true', _col__product: 'Kalem', _col__quantity: '4' })
      expect(prompt).toContain('Ürün: Kalem.')
      expect(prompt).not.toContain('Başka')
      expect(buildFlowNodePrompt(simpleFlow, simpleNodes[3], { _col__code: 'STK-1', _col_exists__product: 'true', _col__quantity: '4' })).toContain('Ürün: STK-1.')
      const missing = await FlowEngine.fromMemory(simpleFlow, { initialFields: { stok__urun: 'Bilinmeyen', _col_exists__product: 'false' } }).accept({})
      expect(missing.completed).toBe(true)
      expect(missing.next?.prompt).toContain('Ürün bulunamadı')
    })

    test('stok sonucu ve devam sorusunu ürün bulunsa da bulunmasa da bildirir', async () => {
      const stockResult: FlowNode = {
        id: 'stock_result',
        type: 'FIELD',
        position: { x: 0, y: 0 },
        data: {
          fieldName: 'baska_konu_var',
          fieldType: 'boolean',
          description: 'Başka bir konuda yardımcı olabilir miyim?',
          lookupResult: {
            matchColumnId: 'product',
            displayColumnId: 'product',
            fallbackColumnId: 'code',
            valueColumnId: 'quantity',
            displayLabel: 'Ürün',
            valueLabel: 'Mevcut stok miktarı',
          },
        },
      }
      const resultFlow: ConversationFlow = {
        ...flow,
        nodes: [nodes[0], stockResult, nodes[5]],
        edges: [{ id: 'start_result', source: 'start', target: 'stock_result' }, { id: 'result_end', source: 'stock_result', target: 'end' }],
      }
      const cases: Array<{ fields: Record<string, string>; expected: string }> = [
        {
          fields: { _col_exists__product: 'true', _col__product: 'Kalem', _col__quantity: '4' },
          expected: 'Ürün: Kalem. Mevcut stok miktarı: 4. Başka bir konuda yardımcı olabilir miyim?',
        },
        {
          fields: { _col_exists__product: 'false' },
          expected: 'Ürün bulunamadı. Başka bir konuda yardımcı olabilir miyim?',
        },
      ]

      for (const { fields, expected } of cases) {
        const engine = FlowEngine.fromMemory(resultFlow, { initialFields: fields })
        const engineResult = await engine.accept({})
        expect(engineResult.next?.nodeId).toBe('stock_result')
        expect(engineResult.next?.prompt).toBe(expected)
        expect((await engine.accept({ fields: { baska_konu_var: 'evet' } })).next?.nodeId).toBe('stock_result')
        expect((await engine.accept({ fields: { baska_konu_var: 'hayır' } })).completed).toBe(true)

        const simulation = await runFlowSimulationStep({
          nodes: resultFlow.nodes,
          edges: resultFlow.edges,
          fields,
          skipReply: true,
        })
        expect(simulation.nextInstruction).toContain(expected)
        const next = { nodes: resultFlow.nodes, edges: resultFlow.edges, currentNodeId: 'stock_result', skipReply: true }
        expect((await runFlowSimulationStep({ ...next, fields: { baska_konu_var: 'evet' } })).completed).toBe(false)
        expect((await runFlowSimulationStep({ ...next, fields: { baska_konu_var: 'hayır' } })).completed).toBe(true)
      }
    })
  })

  test('evaluates compound AND / OR condition groups and system variables', () => {
    const condNode: FlowNode = {
      id: 'cond_vip_or_urgent',
      type: 'CONDITION',
      position: { x: 0, y: 0 },
      data: {
        conditionLogic: 'OR',
        rules: [
          { field: 'caller.isVip', operator: 'equals', value: 'true' },
          { field: 'sikayet', operator: 'contains', value: 'acil' },
        ],
      },
    }

    expect(evaluateConditionNode(condNode, { 'caller.isVip': 'false', sikayet: 'Çok acil diş ağrım var' })).toBe(true)
    expect(evaluateConditionNode(condNode, { 'caller.isVip': 'true', sikayet: 'Kontrol' })).toBe(true)
    expect(evaluateConditionNode(condNode, { 'caller.isVip': 'false', sikayet: 'Kontrol' })).toBe(false)

    const nestedGroup = evaluateConditionGroup(
      {
        logic: 'AND',
        rules: [
          { field: 'kayitli', operator: 'equals', value: 'true' },
          {
            logic: 'OR',
            rules: [
              { field: 'caller.hasUpcomingAppointment', operator: 'equals', value: 'true' },
              { field: 'puan', operator: 'gte', value: '9' },
            ],
          },
        ],
      },
      { kayitli: 'true', 'caller.hasUpcomingAppointment': 'false', puan: '9' },
    )
    expect(nestedGroup).toBe(true)
  })

  test('FlowEngine executes CONDITION branches, transfer_call, on_transfer_fail, save_patient_note, send_wa_location, set_variable, and save_appointment_pending', async () => {
    const flow: ConversationFlow = {
      id: 'full-asterisk-flow',
      name: 'Kapsamlı Santral Akışı',
      isActive: true,
      createdAt: '',
      updatedAt: '',
      nodes: [
        { id: 'start', type: 'START', position: { x: 0, y: 0 }, data: { label: 'Karşılama' } },
        {
          id: 'cond_kayitli',
          type: 'CONDITION',
          position: { x: 0, y: 100 },
          data: { conditionField: 'kayitli', operator: 'equals', conditionValue: 'true' },
        },
        {
          id: 'field_sikayet',
          type: 'FIELD',
          position: { x: 0, y: 200 },
          data: { fieldName: 'sikayet', description: 'Şikayetiniz veya talebiniz nedir?', required: true },
        },
        {
          id: 'cond_acil',
          type: 'CONDITION',
          position: { x: 0, y: 300 },
          data: { conditionField: 'sikayet', operator: 'contains', conditionValue: 'operatör' },
        },
        {
          id: 'act_transfer',
          type: 'ACTION',
          position: { x: -150, y: 400 },
          data: {
            action: 'transfer_call',
            transferNumber: '08503096119',
            requireConfirmation: false,
          },
        },
        {
          id: 'act_transfer_fail',
          type: 'ACTION',
          position: { x: -300, y: 400 },
          data: {
            action: 'save_patient_note',
            eventTrigger: 'on_transfer_fail',
            message: 'Hat meşgul, notunuzu alıyorum.',
          },
        },
        {
          id: 'field_tarih',
          type: 'FIELD',
          position: { x: 150, y: 400 },
          data: { fieldName: 'tarih', fieldType: 'date', description: 'Hangi gün randevu istersiniz?', required: true },
        },
        {
          id: 'field_saat',
          type: 'FIELD',
          position: { x: 150, y: 500 },
          data: { fieldName: 'saat', fieldType: 'time', description: 'Saat kaç olsun?', required: true },
        },
        {
          id: 'act_randevu',
          type: 'ACTION',
          position: { x: 150, y: 600 },
          data: { action: 'save_appointment_pending' },
        },
        {
          id: 'end',
          type: 'END',
          position: { x: 0, y: 700 },
          data: { label: 'Bitiş', message: 'Sağlıklı günler dileriz.' },
        },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'cond_kayitli' },
        { id: 'e2', source: 'cond_kayitli', sourceHandle: 'true', target: 'field_sikayet' },
        { id: 'e3', source: 'cond_kayitli', sourceHandle: 'false', target: 'field_sikayet' },
        { id: 'e4', source: 'field_sikayet', target: 'cond_acil' },
        { id: 'e5', source: 'cond_acil', sourceHandle: 'true', target: 'act_transfer' },
        { id: 'e6', source: 'cond_acil', sourceHandle: 'false', target: 'field_tarih' },
        { id: 'e7', source: 'act_transfer', target: 'end' },
        { id: 'e8', source: 'act_transfer_fail', target: 'end' },
        { id: 'e9', source: 'field_tarih', target: 'field_saat' },
        { id: 'e10', source: 'field_saat', target: 'act_randevu' },
        { id: 'e11', source: 'act_randevu', target: 'end' },
      ],
    }

    // 1. Senaryo: Müşteri operatöre bağlanmak istiyor -> CONDITION (sikayet contains 'operatör') -> ACTION (transfer_call)
    const engineTransfer = FlowEngine.fromMemory(flow, {
      direction: 'inbound',
      channel: 'phone',
      initialFields: { kayitli: 'true', musteri_adi: 'Ayşe Demir', telefon: '05551112233' },
    })

    const step1 = await engineTransfer.accept({ fields: {} })
    expect(step1.next?.nodeId).toBe('field_sikayet')
    expect(step1.next?.prompt).toContain('Şikayetiniz veya talebiniz nedir?')

    const step2 = await engineTransfer.accept({ fields: { sikayet: 'Operatör ile görüşmek istiyorum' } })
    expect(step2.next?.nodeId).toBe('act_transfer')
    expect(step2.next?.type).toBe('ACTION')
    expect(step2.next?.prompt).toContain('aramaAktar')
    expect(step2.next?.prompt).toContain('08503096119')

    // Eğer aktarım başarısız olursa on_transfer_fail tetiklenir ve hastaNotKaydet talimatı döner:
    const failStep = await engineTransfer.accept({ eventTrigger: 'on_transfer_fail' })
    expect(failStep.next?.nodeId).toBe('act_transfer_fail')
    expect(failStep.next?.prompt).toContain('hastaNotKaydet')

    // Not kaydedildiğinde akış END düğümüne ulaşır:
    const afterNote = await engineTransfer.completeAction('act_transfer_fail', true)
    expect(afterNote.completed).toBe(true)
    expect(afterNote.next?.prompt).toContain('Sağlıklı günler dileriz.')

    // 2. Senaryo: Müşteri normal randevu istiyor -> CONDITION false -> tarih+saat (birleşik soru) -> randevuOlustur -> END
    const engineAppt = FlowEngine.fromMemory(flow, {
      direction: 'inbound',
      channel: 'phone',
      initialFields: { kayitli: 'true', musteri_adi: 'Mehmet Kaya', telefon: '05559998877' },
    })

    const apptStep1 = await engineAppt.accept({ fields: { sikayet: 'Diş taşı temizliği' } })
    expect(apptStep1.next?.nodeId).toBe('field_tarih')
    expect(apptStep1.next?.prompt).toContain('Hangi gün ve saat için randevu oluşturmamı istersiniz?')

    const apptStep2 = await engineAppt.accept({ fields: { tarih: '2026-11-05', saat: '14:30' } })
    expect(apptStep2.next?.nodeId).toBe('act_randevu')
    expect(apptStep2.next?.prompt).toContain('randevuOlustur')

    const apptDone = await engineAppt.completeAction('act_randevu', true)
    expect(apptDone.completed).toBe(true)
  })

  test('buildFlowNodePrompt produces explicit Turkish instructions for all ACTION types', () => {
    const dummyFlow: ConversationFlow = {
      id: 'f1',
      name: 'test',
      isActive: true,
      createdAt: '',
      updatedAt: '',
      nodes: [],
      edges: [],
    }

    const transferConfirmPrompt = buildFlowNodePrompt(
      dummyFlow,
      { id: 'a1', type: 'ACTION', position: { x: 0, y: 0 }, data: { action: 'transfer_call', transferNumber: '08503096119', requireConfirmation: true } },
      {},
    )
    expect(transferConfirmPrompt).toContain('aramaAktar')
    expect(transferConfirmPrompt).toContain('08503096119')

    const waLocPrompt = buildFlowNodePrompt(
      dummyFlow,
      { id: 'a2', type: 'ACTION', position: { x: 0, y: 0 }, data: { action: 'send_wa_location' } },
      {},
    )
    expect(waLocPrompt).toContain('whatsappKonumGonder')

    const endCallPrompt = buildFlowNodePrompt(
      dummyFlow,
      { id: 'a3', type: 'ACTION', position: { x: 0, y: 0 }, data: { action: 'end_call', message: 'İyi günler dilerim.' } },
      {},
    )
    expect(endCallPrompt).toContain('cagriySonlandir')
    expect(endCallPrompt).toContain('İyi günler dilerim.')
  })

  test('FlowSimulator evaluates CONDITION branches, global keyword triggers, and ACTION outcomes', async () => {
    const nodes: FlowNode[] = [
      { id: 'start', type: 'START', position: { x: 0, y: 0 }, data: { label: 'Karşılama' } },
      { id: 'cond_kayitli', type: 'CONDITION', position: { x: 0, y: 100 }, data: { conditionField: 'kayitli', operator: 'equals', conditionValue: 'true' } },
      { id: 'field_sikayet', type: 'FIELD', position: { x: -100, y: 200 }, data: { fieldName: 'sikayet', description: 'Şikayetiniz nedir?', required: true } },
      { id: 'field_ad', type: 'FIELD', position: { x: 100, y: 200 }, data: { fieldName: 'musteri_adi', description: 'Adınız soyadınız nedir?', required: true } },
      { id: 'act_transfer', type: 'ACTION', position: { x: 200, y: 300 }, data: { action: 'transfer_call', transferNumber: '08503096119', triggerKeywords: 'operatör, canlı destek' } },
      { id: 'end', type: 'END', position: { x: 0, y: 400 }, data: { label: 'Bitiş', message: 'Görüşmek üzere.' } },
    ]
    const edges = [
      { id: 'e1', source: 'start', target: 'cond_kayitli' },
      { id: 'e2', source: 'cond_kayitli', sourceHandle: 'true', target: 'field_sikayet' },
      { id: 'e3', source: 'cond_kayitli', sourceHandle: 'false', target: 'field_ad' },
      { id: 'e4', source: 'field_sikayet', target: 'end' },
      { id: 'e5', source: 'field_ad', target: 'end' },
      { id: 'e6', source: 'act_transfer', target: 'end' },
    ]

    // Global keyword trigger "operatör" -> act_transfer -> end
    const simTransfer = await runFlowSimulationStep({
      direction: 'inbound',
      nodes,
      edges,
      currentNodeId: 'field_sikayet',
      fields: { kayitli: 'true' },
      userMessage: 'Beni hemen operatöre bağlayın lütfen',
      skipReply: true,
    })

    expect(simTransfer.completed).toBe(true)
    expect(simTransfer.visitedNodeIds).toContain('act_transfer')
    expect(simTransfer.nextInstruction).toContain('08503096119')

    const promptText = flowToPromptText({
      id: 'sim',
      name: 'sim',
      isActive: true,
      createdAt: '',
      updatedAt: '',
      nodes,
      edges,
    })
    expect(promptText).toContain('GLOBAL TETİKLEYİCİLER')
    expect(promptText).toContain('operatör, canlı destek')
    expect(promptText).toContain('aramaAktar')
  })

  test('FlowEngine skips optional FIELD nodes when downstream booking fields are already collected and normalizes Turkish dates/times', async () => {
    expect(normalizeAppointmentDate('2026-11-04')).toBe('2026-11-04')
    expect(normalizeAppointmentDate('04.11.2026')).toBe('2026-11-04')
    expect(normalizeAppointmentDate('4 Kasım 2026')).toBe('2026-11-04')
    expect(normalizeAppointmentTime('14:00')).toBe('14:00')
    expect(normalizeAppointmentTime('14.00')).toBe('14:00')
    expect(normalizeAppointmentTime('9:30')).toBe('09:30')

    const dentalBranchingFlow: ConversationFlow = {
      id: 'dental-branching',
      name: 'dental-branching',
      isActive: true,
      createdAt: '',
      updatedAt: '',
      nodes: [
        { id: 'start', type: 'START', position: { x: 0, y: 0 }, data: { label: 'Karşılama' } },
        { id: 'field_telefon', type: 'FIELD', position: { x: 0, y: 100 }, data: { fieldName: 'telefon', required: true } },
        { id: 'cond_kayitli', type: 'CONDITION', position: { x: 0, y: 200 }, data: { conditionField: 'kayitli', operator: 'equals', conditionValue: 'true' } },
        { id: 'field_doktor_id', type: 'FIELD', position: { x: -100, y: 300 }, data: { fieldName: 'doktor_id', required: false } },
        { id: 'field_islem_turu', type: 'FIELD', position: { x: -100, y: 400 }, data: { fieldName: 'islem_turu', required: false } },
        { id: 'field_tarih_existing', type: 'FIELD', position: { x: -100, y: 500 }, data: { fieldName: 'tarih', fieldType: 'date', required: true } },
        { id: 'field_saat_existing', type: 'FIELD', position: { x: -100, y: 600 }, data: { fieldName: 'saat', fieldType: 'time', required: true } },
        { id: 'action_existing', type: 'ACTION', position: { x: -100, y: 700 }, data: { action: 'randevuOlustur' } },
        { id: 'end_existing', type: 'END', position: { x: -100, y: 800 }, data: { label: 'Son' } },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'field_telefon' },
        { id: 'e2', source: 'field_telefon', target: 'cond_kayitli' },
        { id: 'e3', source: 'cond_kayitli', sourceHandle: 'true', target: 'field_doktor_id' },
        { id: 'e4', source: 'field_doktor_id', target: 'field_islem_turu' },
        { id: 'e5', source: 'field_islem_turu', target: 'field_tarih_existing' },
        { id: 'e6', source: 'field_tarih_existing', target: 'field_saat_existing' },
        { id: 'e7', source: 'field_saat_existing', target: 'action_existing' },
        { id: 'e8', source: 'action_existing', target: 'end_existing' },
      ],
    }

    const engine = FlowEngine.fromMemory(dentalBranchingFlow, {
      direction: 'inbound',
      channel: 'phone',
      initialFields: { telefon: '5076652367', kayitli: 'true', musteri_adi: 'Berat İnceçam' },
    })

    const step = await engine.accept({
      fields: {
        telefon: '5076652367',
        tarih: '4 Kasım 2026',
        saat: '14.00',
        sikayet: 'Diş kontrolü',
        musteri_adi: 'Berat İnceçam',
      },
    })

    expect(step.success).toBe(true)
    expect(step.next?.nodeId).toBe('action_existing')
    expect(step.next?.type).toBe('ACTION')
    expect(step.fields.tarih).toBe('2026-11-04')
    expect(step.fields.saat).toBe('14:00')
    expect(step.fields.islem_turu).toBe('Diş kontrolü')
  })

  test('Dynamic Table columns work across all assistants (inbound, outbound, web, whatsapp), preserve custom AI question, and evaluate compound conditions + save_record', async () => {
    const customQuestion = 'Tedavimizden memnuniyetinizi 1 ile 10 arasında kendi cümlenizle paylaşır mısınız?'
    const dynamicFlow: ConversationFlow = {
      id: 'dynamic-table-flow',
      name: 'Dinamik Müşteri ve Anket Akışı',
      isActive: true,
      createdAt: '',
      updatedAt: '',
      nodes: [
        { id: 'start', type: 'START', position: { x: 0, y: 0 }, data: { label: 'Karşılama' } },
        {
          id: 'field_survey_score',
          type: 'FIELD',
          position: { x: 0, y: 120 },
          data: {
            label: 'Anket · Memnuniyet Puanı',
            fieldName: 'anket__memnuniyet_puani',
            fieldType: 'number',
            description: customQuestion,
            required: true,
            sourceTableId: 'tbl_anket',
            sourceTableSlug: 'anket',
            sourceTableName: 'Anket',
            sourceColumnId: 'col_puan',
            sourceColumnSlug: 'memnuniyet_puani',
            sourceColumnName: 'Memnuniyet Puanı',
            sourceColumnType: 'number',
          },
        },
        {
          id: 'cond_dynamic_compound',
          type: 'CONDITION',
          position: { x: 0, y: 240 },
          data: {
            label: '2 Koşullu Yönlendirme',
            conditionField: 'musteriler__ozel_uye',
            operator: 'equals',
            conditionValue: 'true',
            conditionLogic: 'AND',
            rules: [
              {
                field: 'musteriler__ozel_uye',
                operator: 'equals',
                value: 'true',
                sourceTableName: 'Müşteriler',
                sourceColumnName: 'Özel Üye',
              },
              {
                field: 'anket__memnuniyet_puani',
                operator: 'gte',
                value: '8',
                sourceTableName: 'Anket',
                sourceColumnName: 'Memnuniyet Puanı',
              },
              {
                field: 'musteriler__ilgilenilen_islemler',
                operator: 'contains',
                value: 'İmplant',
                sourceTableName: 'Müşteriler',
                sourceColumnName: 'İlgilenilen İşlemler',
              },
              {
                field: 'musteriler__toplam_harcama',
                operator: 'gt',
                value: '2000',
                sourceTableName: 'Müşteriler',
                sourceColumnName: 'Toplam Harcama',
              },
            ],
          },
        },
        {
          id: 'act_save_dyn',
          type: 'ACTION',
          position: { x: -120, y: 360 },
          data: {
            action: 'save_record',
            targetTableId: 'tbl_anket',
            targetTableName: 'Anket',
            label: '💾 Anket Tablosuna Kaydet',
          },
        },
        {
          id: 'act_low_score_note',
          type: 'ACTION',
          position: { x: 120, y: 360 },
          data: {
            action: 'save_patient_note',
            label: '🗒️ Hastadan Not Al',
          },
        },
        {
          id: 'end_ok',
          type: 'END',
          position: { x: 0, y: 480 },
          data: { label: 'Bitiş', message: 'Geri bildiriminiz için çok teşekkür ederiz.' },
        },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'field_survey_score' },
        { id: 'e2', source: 'field_survey_score', target: 'cond_dynamic_compound' },
        { id: 'e3', source: 'cond_dynamic_compound', sourceHandle: 'true', target: 'act_save_dyn' },
        { id: 'e4', source: 'cond_dynamic_compound', sourceHandle: 'false', target: 'act_low_score_note' },
        { id: 'e5', source: 'act_save_dyn', target: 'end_ok' },
        { id: 'e6', source: 'act_low_score_note', target: 'end_ok' },
      ],
    }

    // Prompt ve araç şemasında kullanıcının kendi yazdığı AI Sorusu birebir korunmalı
    const toolSchema = flowToToolFields(dynamicFlow)
    expect(toolSchema.properties['anket__memnuniyet_puani']?.description).toContain(customQuestion)
    const prompt = flowToPromptText(dynamicFlow)
    expect(prompt).toContain(customQuestion)
    expect(prompt).toContain('Anket · Memnuniyet Puanı')
    expect(prompt).toContain('VERİ TABLOSUNA KAYDET (Anket)')

    // Her 4 asistan yönünde (inbound, outbound, web, whatsapp) aynı dinamik akış çalışmalı
    for (const [direction, channel] of [
      ['inbound', 'phone'],
      ['outbound', 'phone'],
      ['web', 'web_socket'],
      ['whatsapp', 'whatsapp'],
    ] as const) {
      const engine = FlowEngine.fromMemory(dynamicFlow, {
        direction,
        channel,
        initialFields: {
          musteriler__ad_soyad: 'Zeynep Aydın',
          musteriler__telefon: '05321112233',
          musteriler__ozel_uye: 'true',
          musteriler__ilgilenilen_islemler: ['İmplant', 'Beyazlatma'],
          musteriler__toplam_harcama: '3.450,00 ₺',
        },
      })

      // 1) İlk adımda kullanıcının dokunulmamış özel AI Sorusu döner ve ad/telefon köprülenir
      const askStep = await engine.accept({ fields: {} })
      expect(askStep.next?.nodeId).toBe('field_survey_score')
      expect(askStep.next?.prompt).toContain(customQuestion)
      expect(askStep.fields.musteri_adi).toBe('Zeynep Aydın')
      expect(askStep.fields.telefon).toBe('05321112233')

      // 2) Kullanıcı 9 puan verdiğinde 4'lü dinamik koşul (boolean + number + multiselect + currency) EVET dalından save_record -> END'e ilerler
      const highStep = await engine.accept({ fields: { anket__memnuniyet_puani: '9' } })
      expect(highStep.completed).toBe(true)
      expect(highStep.next?.nodeId).toBe('end_ok')
      expect(highStep.next?.prompt).toContain('Geri bildiriminiz için çok teşekkür ederiz.')
    }

    // Düşük puan verildiğinde HAYIR dalına (act_low_score_note) yönlenir
    const lowEngine = FlowEngine.fromMemory(dynamicFlow, {
      direction: 'outbound',
      channel: 'phone',
      initialFields: {
        musteriler__ozel_uye: 'true',
        musteriler__ilgilenilen_islemler: ['İmplant'],
        musteriler__toplam_harcama: '3500',
      },
    })
    const lowStep = await lowEngine.accept({ fields: { anket__memnuniyet_puani: '4' } })
    expect(lowStep.completed).toBeUndefined()
    expect(lowStep.next?.nodeId).toBe('act_low_score_note')
  })

  test('send_web_location bağımsız işlem olarak bağlantısız geçerlidir ve randevu adımına düşmeden derlenir', () => {
    const nodes: FlowNode[] = [
      { id: 'start', type: 'START', position: { x: 0, y: 0 }, data: { label: 'Karşılama' } },
      { id: 'f1', type: 'FIELD', position: { x: 0, y: 120 }, data: { label: 'Ad Soyad', fieldName: 'musteri_adi', required: true } },
      { id: 'end', type: 'END', position: { x: 0, y: 240 }, data: { label: 'Bitiş' } },
      { id: 'web_loc', type: 'ACTION', position: { x: 280, y: 0 }, data: { label: 'Konum bilgisi gönder', action: 'send_web_location' } },
    ]
    const edges: FlowEdge[] = [
      { id: 'e1', source: 'start', target: 'f1' },
      { id: 'e2', source: 'f1', target: 'end' },
    ]

    const issues = validateConversationFlow(nodes, edges)
    expect(issues).toEqual([])

    const compiled = flowToPromptText({
      id: 'web-loc-flow',
      name: 'Web Akışı',
      nodes,
      edges,
      isActive: true,
      createdAt: '',
      updatedAt: '',
    })
    expect(compiled).toContain('BAĞIMSIZ İŞLEM — KONUM BİLGİSİ GÖNDER')
    expect(compiled).toContain('whatsappKonumGonder')
    expect(compiled).toContain('randevu akışını başlatma')
    expect(compiled).not.toContain('RANDEVU OLUŞTUR')
  })

  test('send_whatsapp_location WhatsApp akışında bağlantısız bağımsız işlem olarak geçerlidir ve derlenir', () => {
    const nodes: FlowNode[] = [
      { id: 'start', type: 'START', position: { x: 0, y: 0 }, data: { label: 'Karşılama' } },
      { id: 'f1', type: 'FIELD', position: { x: 0, y: 120 }, data: { label: 'Ad Soyad', fieldName: 'musteri_adi', required: true } },
      { id: 'end', type: 'END', position: { x: 0, y: 240 }, data: { label: 'Bitiş' } },
      { id: 'wa_loc', type: 'ACTION', position: { x: 280, y: 0 }, data: { label: 'Konum bilgisi gönder', action: 'send_whatsapp_location' } },
    ]
    const edges: FlowEdge[] = [
      { id: 'e1', source: 'start', target: 'f1' },
      { id: 'e2', source: 'f1', target: 'end' },
    ]

    const issues = validateConversationFlow(nodes, edges)
    expect(issues).toEqual([])

    const compiled = flowToPromptText({
      id: 'wa-loc-flow',
      name: 'WhatsApp Akışı',
      nodes,
      edges,
      isActive: true,
      createdAt: '',
      updatedAt: '',
    })
    expect(compiled).toContain('BAĞIMSIZ İŞLEM — WHATSAPP KONUM BİLGİSİ GÖNDER')
    expect(compiled).toContain('whatsappKonumGonder')
    expect(compiled).toContain('randevu akışını başlatma')
    expect(compiled).not.toContain('RANDEVU OLUŞTUR')
  })

  test('lookup_whatsapp_image hem doğrudan yanıt (yaprak) hem Koşul dallanması ile çalışır', async () => {
    // 1. Yaprak (hızlı mod): Koşul bağlanmadan doğrudan yanıt talimatları kullanılır
    const leafNodes: FlowNode[] = [
      { id: 'start', type: 'START', position: { x: 0, y: 0 }, data: { label: 'Karşılama' } },
      { id: 'end', type: 'END', position: { x: 0, y: 160 }, data: { label: 'Bitiş' } },
      {
        id: 'img_leaf',
        type: 'ACTION',
        position: { x: 260, y: 0 },
        data: {
          label: 'Görselden Oku · Stok',
          action: 'lookup_whatsapp_image',
          eventTrigger: 'on_whatsapp_image',
          targetTableId: 'tbl_stok',
          targetTableName: 'Stok',
          targetColumnIds: ['col_kod', 'col_barkod'],
          targetColumnNames: ['Stok Kodu', 'Barkod'],
          imageFoundReply: 'Ürünün güncel stok adedini ve fiyatını paylaş.',
          imageNotFoundReply: 'Ürün sistemde bulunamadı, stok kodunu yazarak paylaşmasını iste.',
        },
      },
    ]
    const leafEdges: FlowEdge[] = [{ id: 'e0', source: 'start', target: 'end' }]
    expect(validateConversationFlow(leafNodes, leafEdges)).toEqual([])

    const leafFlow: ConversationFlow = {
      id: 'wa-img-leaf',
      name: 'WhatsApp Görsel Hızlı Akış',
      nodes: leafNodes,
      edges: leafEdges,
      isActive: true,
      createdAt: '',
      updatedAt: '',
    }
    const leafEngine = FlowEngine.fromMemory(leafFlow)
    const foundTurn = await leafEngine.accept({
      eventTrigger: 'on_whatsapp_image',
      fields: { 'image.hasImage': 'true', 'image.matched': 'true', 'image.matchedTable': 'Stok' },
    })
    expect(foundTurn.next?.nodeId).toBe('img_leaf')
    expect(foundTurn.next?.prompt).toContain('Ürünün güncel stok adedini ve fiyatını paylaş.')

    // Aynı sohbette ikinci görsel geldiğinde de tekrar çalışır
    const missTurn = await leafEngine.accept({
      eventTrigger: 'on_whatsapp_image',
      fields: { 'image.hasImage': 'true', 'image.matched': 'false', 'image.matchedTable': '' },
    })
    expect(missTurn.next?.nodeId).toBe('img_leaf')
    expect(missTurn.next?.prompt).toContain('Ürün sistemde bulunamadı')

    // 2. Dallanmalı mod: Görselden Oku -> Koşul (image.matched = true VE stok__miktar > 0) -> Evet / Hayır
    const branchNodes: FlowNode[] = [
      { id: 'start', type: 'START', position: { x: 0, y: 0 }, data: { label: 'Karşılama' } },
      { id: 'end_main', type: 'END', position: { x: 0, y: 160 }, data: { label: 'Ana Bitiş' } },
      {
        id: 'img_act',
        type: 'ACTION',
        position: { x: 260, y: 0 },
        data: {
          label: 'Görselden Oku · Stok',
          action: 'lookup_whatsapp_image',
          eventTrigger: 'on_whatsapp_image',
          targetTableId: 'tbl_stok',
          targetTableName: 'Stok',
        },
      },
      {
        id: 'cond_img',
        type: 'CONDITION',
        position: { x: 260, y: 140 },
        data: {
          label: 'Eşleşti ve Stok Var mı?',
          conditionLogic: 'AND',
          rules: [
            { field: 'image.matched', operator: 'equals', value: 'true' },
            { field: 'stok__miktar', operator: 'gt', value: '0' },
          ],
        },
      },
      {
        id: 'reply_ok',
        type: 'ACTION',
        position: { x: 160, y: 280 },
        data: { action: 'send_wa_message', message: 'Ürün stoklarımızda mevcuttur.' },
      },
      {
        id: 'reply_no',
        type: 'ACTION',
        position: { x: 380, y: 280 },
        data: { action: 'send_wa_message', message: 'Ürün şu an stokta bulunmuyor.' },
      },
    ]
    const branchEdges: FlowEdge[] = [
      { id: 'e_main', source: 'start', target: 'end_main' },
      { id: 'e_img_cond', source: 'img_act', target: 'cond_img' },
      { id: 'e_yes', source: 'cond_img', target: 'reply_ok', sourceHandle: 'true' },
      { id: 'e_no', source: 'cond_img', target: 'reply_no', sourceHandle: 'false' },
    ]
    // Bağımsız görsel dalındaki Koşul ve alt adımlar sahte "kullanılmıyor" uyarısı üretmemeli
    expect(validateConversationFlow(branchNodes, branchEdges)).toEqual([])

    const branchFlow: ConversationFlow = {
      id: 'wa-img-branch',
      name: 'WhatsApp Görsel Dallanmalı Akış',
      nodes: branchNodes,
      edges: branchEdges,
      isActive: true,
      createdAt: '',
      updatedAt: '',
    }

    const okEngine = FlowEngine.fromMemory(branchFlow)
    const okRes = await okEngine.accept({
      eventTrigger: 'on_whatsapp_image',
      fields: { 'image.hasImage': 'true', 'image.matched': 'true', stok__miktar: '5' },
    })
    expect(okRes.next?.nodeId).toBe('reply_ok')

    const zeroStockEngine = FlowEngine.fromMemory(branchFlow)
    const zeroRes = await zeroStockEngine.accept({
      eventTrigger: 'on_whatsapp_image',
      fields: { 'image.hasImage': 'true', 'image.matched': 'true', stok__miktar: '0' },
    })
    expect(zeroRes.next?.nodeId).toBe('reply_no')

    const notFoundEngine = FlowEngine.fromMemory(branchFlow)
    const notFoundRes = await notFoundEngine.accept({
      eventTrigger: 'on_whatsapp_image',
      fields: { 'image.hasImage': 'true', 'image.matched': 'false' },
    })
    expect(notFoundRes.next?.nodeId).toBe('reply_no')
  })

  test('çizgi bazlı Serbest ve Sıkı konuşma modu hem motor hem prompt derleyici hem simülatörde çalışır', async () => {
    const nodes: FlowNode[] = [
      { id: 'start', type: 'START', position: { x: 0, y: 0 }, data: { label: 'Karşılama' } },
      { id: 'f_topic', type: 'FIELD', position: { x: 0, y: 120 }, data: { label: 'Konu', fieldName: 'talep_konusu', description: 'Hangi konuda yardımcı olabilirim?', required: true } },
      { id: 'f_date', type: 'FIELD', position: { x: 0, y: 240 }, data: { label: 'Tarih', fieldName: 'tarih', fieldType: 'date', description: 'Hangi gün için randevu istersiniz?', required: true } },
      { id: 'end', type: 'END', position: { x: 0, y: 360 }, data: { label: 'Bitiş', message: 'Görüşmek üzere.' } },
    ]
    const edges: FlowEdge[] = [
      { id: 'e_free', source: 'start', target: 'f_topic', flowMode: 'free' },
      {
        id: 'e_strict',
        source: 'f_topic',
        target: 'f_date',
        flowMode: 'strict',
        strictMessage: 'Önce randevu gününüzü netleştirelim, sonra diğer sorularınızı yanıtlayayım.',
      },
      { id: 'e_end', source: 'f_date', target: 'end', flowMode: 'free' },
    ]
    const flow: ConversationFlow = {
      id: 'edge-modes-flow',
      name: 'Çizgi Modu Akışı',
      nodes,
      edges,
      isActive: true,
      createdAt: '',
      updatedAt: '',
    }

    // 1. Prompt derleyici: serbest geçişte bilgi tabanı serbest, sıkı geçişte özel tutma mesajı eklenir
    const compiled = flowToPromptText(flow)
    expect(compiled).toContain('[SERBEST KONUŞMA MODU]')
    expect(compiled).toContain('[SIKI KONUŞMA MODU]')
    expect(compiled).toContain('Önce randevu gününüzü netleştirelim, sonra diğer sorularınızı yanıtlayayım.')

    // 2. FlowEngine: ilk adım serbest, ikinci adım sıkı talimatı taşır
    const engine = FlowEngine.fromMemory(flow)
    const step1 = await engine.accept({})
    expect(step1.next?.nodeId).toBe('f_topic')
    expect(step1.next?.prompt).toContain('[SERBEST KONUŞMA MODU]')
    expect(step1.next?.prompt).not.toContain('[SIKI KONUŞMA MODU]')

    const step2 = await engine.accept({ fields: { talep_konusu: 'Randevu' } })
    expect(step2.next?.nodeId).toBe('f_date')
    expect(step2.next?.prompt).toContain('[SIKI KONUŞMA MODU]')
    expect(step2.next?.prompt).toContain('Önce randevu gününüzü netleştirelim')

    // 3. FlowSimulator: sıkı geçişte log ve talimat eklenir
    const sim = await runFlowSimulationStep({
      nodes,
      edges,
      fields: { talep_konusu: 'Randevu' },
      skipReply: true,
    })
    expect(sim.currentNodeId).toBe('f_date')
    expect(sim.nextInstruction).toContain('[SIKI KONUŞMA MODU]')
    expect(sim.logs.some(l => l.text.includes('Sıkı Konuşma Geçişi'))).toBe(true)
  })
})
