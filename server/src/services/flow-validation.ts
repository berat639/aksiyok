import type { FlowEdge, FlowNode } from '../db/repositories/flows'

/** Kaldırılmış eski 'webhook' ACTION node'u mu? Çalışma anında pas geçilir. */
export function isRemovedWebhookAction(node: { type: string; data?: { action?: string } }): boolean {
  return node.type === 'ACTION' && node.data?.action === 'webhook'
}

export type FlowValidationIssue = { nodeId?: string; level: 'error' | 'warning'; message: string }

export const EXECUTABLE_ACTIONS = new Set([
  'save_appointment_pending',
  'randevuOlustur',
  'save_patient_note',
  'notBirak',
  'transfer_call',
  'transfer',
  'end_call',
  'send_wa_message',
  'send_wa_location',
  'send_whatsapp_location',
  'send_web_location',
  'lookup_whatsapp_image',
  'save_record',
  'webhook',
  'set_variable',
  'send_sms',
  'wait_reprompt',
  'wait',
  'switch_prompt',
])

export const FLOW_EVENT_TRIGGERS = new Set([
  'on_silence',
  'on_no_match',
  'on_transfer_fail',
  'on_call_end',
  'on_whatsapp_message',
  'on_whatsapp_image',
])

function hasIncompleteConditionRule(items: unknown[]): boolean {
  for (const item of items) {
    if (!item || typeof item !== 'object') return true
    const rec = item as Record<string, unknown>
    if ('logic' in rec && Array.isArray(rec.rules)) {
      if (rec.rules.length === 0 || hasIncompleteConditionRule(rec.rules)) return true
      continue
    }
    if (!String(rec.field || '').trim() || !String(rec.operator || '').trim()) {
      return true
    }
  }
  return false
}

/**
 * İşlem Yap adımlarının ön-koşul kontrollerini yürütür (sarı uyarı üretir; akışı engellemez).
 * İleride diğer aksiyonlar için kayıt/log ön-kontrolleri buradan genişletilebilir.
 */
export function validateActionPrerequisites(
  node: FlowNode,
  nodes: FlowNode[],
  _edges: FlowEdge[],
): FlowValidationIssue[] {
  const warnings: FlowValidationIssue[] = []
  const act = String(node.data?.action || '')
  if (act === 'save_appointment_pending' || act === 'randevuOlustur') {
    const fieldNodes = nodes.filter(n => n.type === 'FIELD')
    const hasDate = fieldNodes.some(n => {
      const fn = String(n.data?.fieldName || '').trim().toLowerCase()
      return fn === 'tarih' || n.data?.fieldType === 'date' || n.data?.sourceColumnId === '__appt_date__'
    })
    const hasTime = fieldNodes.some(n => {
      const fn = String(n.data?.fieldName || '').trim().toLowerCase()
      return fn === 'saat' || n.data?.fieldType === 'time' || n.data?.sourceColumnId === '__appt_time__'
    })
    if (!hasDate && !hasTime) {
      warnings.push({
        nodeId: node.id,
        level: 'warning',
        message: 'Randevu oluşturmadan önce Tarih ve Saat soran bir Bilgi Al adımı eklemeniz önerilir.',
      })
    } else if (!hasDate) {
      warnings.push({
        nodeId: node.id,
        level: 'warning',
        message: 'Randevu oluşturmadan önce Tarih soran bir Bilgi Al adımı eklemeniz önerilir.',
      })
    } else if (!hasTime) {
      warnings.push({
        nodeId: node.id,
        level: 'warning',
        message: 'Randevu oluşturmadan önce Saat soran bir Bilgi Al adımı eklemeniz önerilir.',
      })
    }
  }
  return warnings
}

/** Pure graph validation. It reports issues and never mutates a saved flow. */
export function validateConversationFlow(nodes: FlowNode[], edges: FlowEdge[]): FlowValidationIssue[] {
  const issues: FlowValidationIssue[] = []
  const ids = new Set<string>()
  const nodeMap = new Map<string, FlowNode>()
  for (const node of nodes) {
    if (!node.id || ids.has(node.id)) {
      issues.push({ nodeId: node.id, level: 'error', message: 'Her adımın farklı bir kimliği olmalıdır.' })
    }
    ids.add(node.id)
    nodeMap.set(node.id, node)
  }
  const starts = nodes.filter(node => node.type === 'START')
  if (starts.length !== 1) {
    issues.push({
      level: 'error',
      message: starts.length === 0 ? 'Görüşmenin başlayacağı bir karşılama adımı seçin.' : 'Yalnızca bir karşılama adımı kullanın.',
    })
  }
  const outgoing = new Map<string, FlowEdge[]>()
  for (const edge of edges) {
    if (!nodeMap.has(edge.source) || !nodeMap.has(edge.target)) {
      issues.push({ nodeId: edge.source, level: 'error', message: 'Bu bağlantının bağlı olduğu adım bulunamadı.' })
      continue
    }
    const list = outgoing.get(edge.source) || []
    list.push(edge)
    outgoing.set(edge.source, list)
  }
  for (const node of nodes) {
    const next = outgoing.get(node.id) || []
    if (node.type === 'FIELD') {
      if (!node.data.fieldName || !String(node.data.fieldName).trim()) {
        issues.push({ nodeId: node.id, level: 'error', message: 'Bu adımda istenecek bilgi alanını seçin.' })
      }
    }
    if (node.type === 'CONDITION') {
      const hasRules = Array.isArray(node.data.rules) && node.data.rules.length > 0
      const hasGroup = node.data.conditionGroup && Array.isArray(node.data.conditionGroup.rules) && node.data.conditionGroup.rules.length > 0
      const invalidCompound =
        (hasRules && hasIncompleteConditionRule(node.data.rules as unknown[])) ||
        (hasGroup && hasIncompleteConditionRule(node.data.conditionGroup!.rules as unknown[]))
      if (invalidCompound || (!hasRules && !hasGroup && (!node.data.conditionField || !node.data.operator))) {
        issues.push({ nodeId: node.id, level: 'error', message: 'Yönlendirme için kontrol edilecek bilgiyi seçin.' })
      } else if (
        !hasRules &&
        !hasGroup &&
        (node.data.conditionField === 'user_intent' || node.data.operator === 'intent') &&
        !String(node.data.conditionValue || '').trim()
      ) {
        issues.push({ nodeId: node.id, level: 'error', message: 'Yapay zekanın algılayacağı niyeti veya isteği açıklayın.' })
      }
      if (next.filter(edge => edge.sourceHandle === 'true').length !== 1 || next.filter(edge => edge.sourceHandle === 'false').length !== 1) {
        issues.push({ nodeId: node.id, level: 'error', message: 'Koşul sağlanırsa ve sağlanmazsa gidilecek birer adım bağlayın.' })
      }
    } else if (node.type !== 'END' && next.length > 1) {
      issues.push({ nodeId: node.id, level: 'error', message: 'Bu adımdan sonra yalnızca bir devam yolu bağlayın.' })
    }
    if (node.type === 'ACTION') {
      if (!node.data.action || !EXECUTABLE_ACTIONS.has(node.data.action)) {
        issues.push({ nodeId: node.id, level: 'error', message: 'Bu işlem için gerekli bağlantı henüz hazır değil.' })
      } else if (node.data.action === 'webhook') {
        issues.push({ nodeId: node.id, level: 'warning', message: 'Dış sistem (webhook) işlemi artık desteklenmiyor; çalışma sırasında atlanır.' })
      } else if (node.data.action === 'set_variable') {
        if (!String(node.data.variableName || '').trim()) {
          issues.push({ nodeId: node.id, level: 'error', message: 'Değişken atama işlemi için değişken adı girin.' })
        }
      }
      issues.push(...validateActionPrerequisites(node, nodes, edges))
    }
  }
  if (starts.length === 1) {
    const isGlobalTriggerNode = (node: FlowNode) =>
      node.type === 'ACTION' &&
      Boolean(
        node.data.action === 'send_web_location' ||
          node.data.action === 'send_whatsapp_location' ||
          node.data.action === 'lookup_whatsapp_image' ||
          node.data.triggerKeywords ||
          (node.data.eventTrigger && FLOW_EVENT_TRIGGERS.has(node.data.eventTrigger)),
      )
    const reached = new Set<string>()
    const stack = [
      starts[0].id,
      ...nodes.filter(isGlobalTriggerNode).map(node => node.id),
    ]
    while (stack.length) {
      const id = stack.pop()!
      if (reached.has(id)) continue
      reached.add(id)
      for (const edge of outgoing.get(id) || []) stack.push(edge.target)
    }
    for (const node of nodes) {
      if (!isGlobalTriggerNode(node) && !reached.has(node.id)) {
        issues.push({ nodeId: node.id, level: 'warning', message: 'Bu adım karşılama adımından sonra kullanılmıyor.' })
      }
    }
  }
  return issues
}
