'use client'
// @ts-nocheck — xyflow generics conflict with strict mode, pre-existing
import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import {
  ReactFlow,
  Background,
  BaseEdge,
  Controls,
  EdgeLabelRenderer,
  addEdge,
  getBezierPath,
  useNodesState,
  useEdgesState,
  type Node,
  type Edge,
  type EdgeProps,
  type EdgeTypes,
  type Connection,
  type NodeTypes,
  type ReactFlowInstance,
  Handle,
  Position,
  MarkerType,
} from '@xyflow/react'
import { Check, MessageCircle, Target, X } from 'lucide-react'
import '@xyflow/react/dist/style.css'
import dagre from '@dagrejs/dagre'
import { PhoneMaskedInput } from '@/lib/phone-mask'
import NodeInfoBadge from './flow/NodeInfoBadge'
import FlowAiChatBox from './flow/FlowAiChatBox'
import SimulatorVoicePanel from './flow/SimulatorVoicePanel'
import ConfirmModal from './ConfirmModal'
import InfoTooltip from './ui/InfoTooltip'
import AddressDirectionsCard from './knowledge/AddressDirectionsCard'
import ClinicalDatePicker from './dynamic-tables/ui/ClinicalDatePicker'
import {
  FIELD_TYPE_META,
  type DynamicAppointmentConfigDef,
  type DynamicFieldType,
  type DynamicTableDef,
} from './dynamic-tables/types'
import {
  DYNAMIC_TABLE_ROW_EXISTS_COL_ID,
  VIRTUAL_APPOINTMENT_TABLE,
  VIRTUAL_APPOINTMENT_TABLE_ID,
  VIRTUAL_WHATSAPP_IMAGE_TABLE,
  VIRTUAL_WHATSAPP_IMAGE_TABLE_ID,
  buildBooleanFieldSet,
  buildDynamicSampleFlow,
  buildDynamicTableExistsKey,
  buildFieldLabelMap,
  clearDynamicSourceMeta,
  evaluateLocalConditionNode,
  findSelectableFlowTable,
  formatDynamicColumnDisplayLabel,
  formatDynamicTableExistsLabel,
  formatDynamicTableIcon,
  getDefaultOperatorForFieldKind,
  getDynamicTemplateOptions,
  getOperatorsForFieldKind,
  getSelectableFlowTables,
  inferClinicDynamicProfile,
  inferConditionFieldKind,
  isDynamicTableExistsField,
  isVirtualAppointmentTable,
  isVirtualWhatsAppImageTable,
  mapDynamicColumnToFlowField,
  rebindLegacyNodesToDynamicTables,
  resolveDynamicColumnMeta,
  sanitizeFlowSlug,
  type FlowFieldType,
  type FlowModuleConfigHint,
} from '@/lib/flow-dynamic-fields'
import {
  summarizeFlow,
  flowGraphHash,
  describeCondition,
  type NodeSummary,
} from '@/lib/flow-path-summary'
import {
  FIELD_LABELS,
  LOGIC_LABELS,
  operatorOptions,
  actionLabel,
} from '@/lib/ui-glossary'

// ── Types ─────────────────────────────────────────────────────────────────────
export interface FlowIssue {
  nodeId?: string
  level: 'error' | 'warning'
  message: string
}

interface BaseNodeTransient {
  _issue?: FlowIssue
  _simStatus?: 'active' | 'visited'
  _onDuplicate?: (id: string) => void
  _onDelete?: (id: string) => void
  _canDelete?: boolean
  _summary?: NodeSummary
  _explain?: (nodeId: string) => Promise<string | null>
  _fieldLabels?: Record<string, string>
}

interface FieldData extends BaseNodeTransient {
  [key: string]: unknown
  label: string
  fieldName: string
  description: string
  required: boolean
  fieldType: FlowFieldType
  enumValues?: string[]
  sourceTableId?: string
  sourceTableSlug?: string
  sourceTableName?: string
  sourceColumnId?: string
  sourceColumnSlug?: string
  sourceColumnName?: string
  sourceColumnType?: DynamicFieldType
  stockQuery?: boolean
  stockResponses?: {
    available: string
    empty: string
    unknown: string
    notFound: string
  }
}

interface ConditionRuleItem {
  field: string
  operator: string
  value?: string
  valueTo?: string
  fieldLabel?: string
  sourceTableId?: string
  sourceTableSlug?: string
  sourceTableName?: string
  sourceColumnId?: string
  sourceColumnSlug?: string
  sourceColumnName?: string
  sourceColumnType?: DynamicFieldType
}

interface ConditionData extends BaseNodeTransient {
  [key: string]: unknown
  label: string
  conditionField: string
  conditionFieldLabel?: string
  operator:
    | 'equals'
    | 'notEquals'
    | 'contains'
    | 'notContains'
    | 'startsWith'
    | 'endsWith'
    | 'regex'
    | 'gt'
    | 'gte'
    | 'lt'
    | 'lte'
    | 'between'
    | 'existsInTable'
    | 'notExistsInTable'
    | 'in'
    | 'isEmpty'
    | 'notEmpty'
    | 'intent'
  conditionValue: string
  conditionValueTo?: string
  dynamicLookup?: { searchColumnIds: string[]; resultColumnIds: string[] }
  conditionLogic?: 'AND' | 'OR'
  rules?: ConditionRuleItem[]
  sourceTableId?: string
  sourceTableSlug?: string
  sourceTableName?: string
  sourceColumnId?: string
  sourceColumnSlug?: string
  sourceColumnName?: string
  sourceColumnType?: DynamicFieldType
}

interface ActionData extends BaseNodeTransient {
  [key: string]: unknown
  label: string
  action: string
  targetTableId?: string
  targetTableSlug?: string
  targetTableName?: string
  targetColumnIds?: string[]
  targetColumnNames?: string[]
  imageReadHint?: string
  imageFoundReply?: string
  imageNotFoundReply?: string
  message?: string
  variableName?: string
  variableValue?: string
  promptInstruction?: string
  eventTrigger?: string
  transferNumber?: string
  triggerKeywords?: string
  requireConfirmation?: boolean
  confirmationQuestion?: string
}

interface StartData extends BaseNodeTransient {
  [key: string]: unknown
  label: string
}

interface EndData extends BaseNodeTransient {
  [key: string]: unknown
  label: string
  message?: string
  stockResponses?: {
    available: string
    empty: string
    unknown: string
    notFound: string
  }
}

// ── Fallback Labels for Legacy / Unbound Field Keys ──────────────────────────
const LEGACY_FIELD_LABELS: Record<string, { label: string; samples?: string[] }> = {
  musteri_adi: { label: 'Ad Soyad', samples: ['Ahmet Yılmaz', 'Zeynep Kaya'] },
  ad_soyad: { label: 'Ad Soyad', samples: ['Ahmet Yılmaz', 'Zeynep Kaya'] },
  telefon: { label: 'Telefon Numarası', samples: ['05321234567', '05449876543'] },
  sikayet: { label: 'Talep / Konu', samples: ['Detaylı bilgi ve randevu', 'Kontrol talebi'] },
  tarih: { label: 'Randevu Tarihi', samples: ['2026-11-05', '2026-11-10'] },
  saat: { label: 'Randevu Saati', samples: ['10:30', '14:00', '16:30'] },
  memnuniyet: { label: 'Memnuniyet Durumu' },
  hastaNotu: { label: 'Kişi Notu / Talebi' },
}

const ACTION_LABELS: Record<string, string> = {
  save_appointment_pending: '📝 Randevu Talebi Oluştur (Onay Bekler)',
  randevuOlustur: '📝 Randevu Oluştur',
  save_patient_note: '🗒️ Müşteriden Not Al (Yetkiliye İlet)',
  notBirak: '🗒️ Anket / Müşteri Notu Kaydet',
  set_variable: `🔧 ${actionLabel('set_variable')}`,
  send_sms: `💬 ${actionLabel('send_sms')}`,
  wait_reprompt: `⏳ ${actionLabel('wait_reprompt')}`,
  wait: `⏳ ${actionLabel('wait_reprompt')}`,
  switch_prompt: `🔄 ${actionLabel('switch_prompt')}`,
  end_call: '📴 Bilgi Ver ve Telefon Hattını Kapat',
  transfer_call: '📞 Santrale / Dahiliye Aktar',
  transfer: '📞 Canlı Desteğe Aktar',
  send_web_location: '📍 Konum Bilgisi Gönder (Onaylı WhatsApp)',
  send_whatsapp_location: '📍 Konum Bilgisi Gönder (Harita Pimi)',
  send_wa_location: '📍 Arayan Numaraya WhatsApp Konum Gönder',
  send_wa_message: '📱 WhatsApp Mesajı Gönder',
  lookup_whatsapp_image: '📷 Görselden Oku ve Tabloda Ara',
  save_record: '💾 Veri Tablosuna Kaydet',
}

/** Eski akışlardan kalan, artık desteklenmeyen dış bağlantı adımı. */
const LEGACY_WEBHOOK_MESSAGE = 'Bu adım artık desteklenmiyor, silin.'

// ── Client-Side Validation & Prompt Builder ───────────────────────────────────
const EXECUTABLE_ACTIONS = new Set([
  'save_appointment_pending', 'randevuOlustur', 'save_patient_note', 'notBirak',
  'transfer_call', 'transfer', 'end_call', 'send_wa_message', 'send_wa_location', 'send_whatsapp_location', 'send_web_location', 'lookup_whatsapp_image', 'save_record',
  'set_variable', 'send_sms', 'wait_reprompt', 'wait', 'switch_prompt',
])

const STANDALONE_LOCATION_ACTIONS = new Set(['send_web_location', 'send_whatsapp_location'])
const isStandaloneLocationAction = (action: unknown): boolean => typeof action === 'string' && STANDALONE_LOCATION_ACTIONS.has(action)

function validateFlowClient(nodes: Node[], edges: Edge[]): FlowIssue[] {
  const issues: FlowIssue[] = []
  const ids = new Set<string>()
  const nodeMap = new Map<string, Node>()

  for (const node of nodes) {
    if (!node.id || ids.has(node.id)) {
      issues.push({ nodeId: node.id, level: 'error', message: 'Her adımın farklı bir kimliği olmalıdır.' })
    }
    ids.add(node.id)
    nodeMap.set(node.id, node)
  }

  const starts = nodes.filter(n => n.type === 'startNode')
  if (starts.length !== 1) {
    issues.push({ level: 'error', message: starts.length === 0 ? 'Görüşmenin başlayacağı bir karşılama adımı seçin.' : 'Yalnızca bir karşılama adımı kullanın.' })
  }

  const outgoing = new Map<string, Edge[]>()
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
    const d = (node.data || {}) as Record<string, any>

    if (node.type === 'fieldNode') {
      if (!d.fieldName || !String(d.fieldName).trim()) {
        issues.push({ nodeId: node.id, level: 'error', message: 'Bu adımda istenecek bilgi alanını seçin.' })
      }
      if (next.length === 0) {
        issues.push({ nodeId: node.id, level: 'warning', message: 'Bu bilgi adımından sonra gidilecek bir adım bağlanmadı.' })
      }
    }

    if (node.type === 'conditionNode') {
      const hasRules = Array.isArray(d.rules) && d.rules.length > 0
      if (hasRules) {
        const missingRuleField = d.rules.some((r: any) => !r?.field || !String(r.field).trim() || !r?.operator)
        if (missingRuleField) {
          issues.push({ nodeId: node.id, level: 'error', message: 'Eklenen tüm koşul satırlarında kontrol edilecek bilgiyi seçin.' })
        }
      } else if (!d.conditionField || !d.operator) {
        issues.push({ nodeId: node.id, level: 'error', message: 'Yönlendirme için kontrol edilecek bilgiyi seçin.' })
      } else if ((d.conditionField === 'user_intent' || d.operator === 'intent') && !String(d.conditionValue || '').trim()) {
        issues.push({ nodeId: node.id, level: 'error', message: 'Yapay zekanın algılayacağı niyeti veya isteği açıklayın.' })
      }
      if (next.filter(e => e.sourceHandle === 'true').length !== 1 || next.filter(e => e.sourceHandle === 'false').length !== 1) {
        issues.push({ nodeId: node.id, level: 'error', message: 'Koşul sağlanırsa (Evet) ve sağlanmazsa (Hayır) gidilecek birer adım bağlayın.' })
      }
    } else if (node.type !== 'endNode' && next.length > 1) {
      issues.push({ nodeId: node.id, level: 'error', message: 'Bu adımdan sonra yalnızca bir devam yolu bağlayın.' })
    }

    if (node.type === 'actionNode') {
      if (d.action === 'webhook') {
        issues.push({ nodeId: node.id, level: 'error', message: LEGACY_WEBHOOK_MESSAGE })
      } else if (!d.action || !EXECUTABLE_ACTIONS.has(String(d.action))) {
        issues.push({ nodeId: node.id, level: 'error', message: 'Bu işlem için geçerli bir işlem tipi seçin.' })
      } else if (d.action === 'save_appointment_pending' || d.action === 'randevuOlustur') {
        const fieldNodes = nodes.filter(n => n.type === 'fieldNode')
        const hasDate = fieldNodes.some(n => {
          const fd = (n.data || {}) as Record<string, any>
          const fn = String(fd.fieldName || '').trim().toLowerCase()
          return fn === 'tarih' || fd.fieldType === 'date' || fd.sourceColumnId === '__appt_date__'
        })
        const hasTime = fieldNodes.some(n => {
          const fd = (n.data || {}) as Record<string, any>
          const fn = String(fd.fieldName || '').trim().toLowerCase()
          return fn === 'saat' || fd.fieldType === 'time' || fd.sourceColumnId === '__appt_time__'
        })
        if (!hasDate && !hasTime) {
          issues.push({
            nodeId: node.id,
            level: 'warning',
            message: 'Randevu oluşturmadan önce Tarih ve Saat soran bir Bilgi Al adımı eklemeniz önerilir.',
          })
        } else if (!hasDate) {
          issues.push({
            nodeId: node.id,
            level: 'warning',
            message: 'Randevu oluşturmadan önce Tarih soran bir Bilgi Al adımı eklemeniz önerilir.',
          })
        } else if (!hasTime) {
          issues.push({
            nodeId: node.id,
            level: 'warning',
            message: 'Randevu oluşturmadan önce Saat soran bir Bilgi Al adımı eklemeniz önerilir.',
          })
        }
      }
    }
  }

  if (starts.length === 1) {
    const isGlobalTriggerNode = (node: Node) => {
      const d = (node.data || {}) as Record<string, any>
      return (
        node.type === 'actionNode' &&
        Boolean(
          isStandaloneLocationAction(d.action) ||
            d.action === 'lookup_whatsapp_image' ||
            d.triggerKeywords ||
            d.eventTrigger,
        )
      )
    }
    const reached = new Set<string>()
    const stack = [starts[0].id, ...nodes.filter(isGlobalTriggerNode).map(n => n.id)]
    while (stack.length) {
      const id = stack.pop()!
      if (reached.has(id)) continue
      reached.add(id)
      for (const edge of outgoing.get(id) || []) stack.push(edge.target)
    }
    for (const node of nodes) {
      if (!isGlobalTriggerNode(node) && !reached.has(node.id)) {
        issues.push({ nodeId: node.id, level: 'warning', message: 'Bu adım karşılama adımından sonra hiçbir yola bağlı değil.' })
      }
    }
  }

  return issues
}

// ── Edge Enricher & Custom Transition Edge (Serbest / Sıkı) ──────────────────
type FlowEdgeMode = 'free' | 'strict'

function readEdgeFlowMode(edge: Edge): FlowEdgeMode {
  const raw = (edge.data as any)?.flowMode ?? (edge as any).flowMode
  return raw === 'strict' ? 'strict' : 'free'
}

function readEdgeStrictMessage(edge: Edge): string {
  return String((edge.data as any)?.strictMessage ?? (edge as any).strictMessage ?? '')
}

function serializeEdgesForServer(edges: Edge[]) {
  return edges.map(e => {
    const mode = readEdgeFlowMode(e)
    const strictMsg = readEdgeStrictMessage(e).trim()
    const condLabel = e.sourceHandle === 'true' ? 'Evet' : e.sourceHandle === 'false' ? 'Hayır' : undefined
    return {
      id: e.id,
      source: e.source,
      target: e.target,
      ...(e.sourceHandle ? { sourceHandle: e.sourceHandle } : {}),
      ...(condLabel ? { label: condLabel } : typeof e.label === 'string' && e.label ? { label: e.label } : {}),
      ...(mode === 'strict' ? { flowMode: 'strict' as const } : {}),
      ...(mode === 'strict' && strictMsg ? { strictMessage: strictMsg } : {}),
    }
  })
}

function FlowTransitionEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  markerEnd,
  selected,
  data,
}: EdgeProps) {
  const [edgePath, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
  })

  const d = (data || {}) as {
    flowMode?: FlowEdgeMode
    isCondition?: boolean
    branch?: 'true' | 'false'
    isSimActive?: boolean
    onSelectEdge?: (edgeId: string) => void
  }

  const isStrict = d.flowMode === 'strict'
  const isCondition = Boolean(d.isCondition)
  const isTrue = isCondition && d.branch === 'true'
  const isFalse = isCondition && d.branch === 'false'
  const isSimActive = Boolean(d.isSimActive)

  const strokeColor = isSimActive || selected
    ? '#2563eb'
    : isTrue
    ? '#16a34a'
    : isFalse
    ? '#dc2626'
    : isStrict
    ? '#2563eb'
    : '#64748b'

  const edgeStyle: React.CSSProperties = {
    stroke: strokeColor,
    strokeWidth: isStrict ? (selected || isSimActive ? 4.2 : 3.4) : (selected || isSimActive ? 2.8 : 2),
    ...(isStrict ? {} : { strokeDasharray: '6 5' }),
  }

  // Rozet renkleri: 100% opak, çift tema uyumlu, koyu renkli rozetlerde saf #ffffff metin/ikon
  let badgeBg = 'var(--card-bg)'
  let badgeBorder = selected ? '1.5px solid #2563eb' : '1px solid var(--input-border)'
  let badgeColor = 'var(--foreground-2)'
  let badgeShadow = selected ? '0 0 0 3px rgba(37,99,235,0.22), var(--pc-clay-btn)' : 'var(--pc-clay-btn)'
  let isSolidColored = false

  if (isTrue) {
    if (isStrict) {
      badgeBg = '#16a34a'
      badgeBorder = selected ? '1.5px solid #2563eb' : '1.5px solid #15803d'
      badgeColor = '#ffffff'
      badgeShadow = selected ? '0 0 0 3px rgba(37,99,235,0.26), var(--pc-clay-primary)' : 'var(--pc-clay-primary)'
      isSolidColored = true
    } else {
      badgeBg = 'var(--flow-success-bg)'
      badgeBorder = selected ? '1.5px solid #2563eb' : '1px solid #16a34a'
      badgeColor = '#15803d'
    }
  } else if (isFalse) {
    if (isStrict) {
      badgeBg = '#dc2626'
      badgeBorder = selected ? '1.5px solid #2563eb' : '1.5px solid #b91c1c'
      badgeColor = '#ffffff'
      badgeShadow = selected ? '0 0 0 3px rgba(37,99,235,0.26), var(--pc-clay-primary)' : 'var(--pc-clay-primary)'
      isSolidColored = true
    } else {
      badgeBg = 'var(--flow-danger-bg)'
      badgeBorder = selected ? '1.5px solid #2563eb' : '1px solid #dc2626'
      badgeColor = '#dc2626'
    }
  } else if (isStrict) {
    badgeBg = 'linear-gradient(180deg, #2563eb 0%, #1d4ed8 100%)'
    badgeBorder = '1.5px solid #1d4ed8'
    badgeColor = '#ffffff'
    badgeShadow = selected ? '0 0 0 3px rgba(37,99,235,0.28), var(--pc-clay-primary)' : 'var(--pc-clay-primary)'
    isSolidColored = true
  }

  return (
    <>
      <BaseEdge id={id} path={edgePath} markerEnd={markerEnd} style={edgeStyle} interactionWidth={22} />
      <EdgeLabelRenderer>
        <div
          style={{
            position: 'absolute',
            transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
            pointerEvents: 'all',
            zIndex: selected ? 25 : 15,
          }}
          className="nodrag nopan"
        >
          <button
            type="button"
            title={isStrict ? 'Sıkı Konuşma Modu (düzenlemek için tıklayın)' : 'Serbest Konuşma Modu (düzenlemek için tıklayın)'}
            onClick={e => {
              e.stopPropagation()
              d.onSelectEdge?.(id)
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '3px 8px',
              borderRadius: 999,
              background: badgeBg,
              border: badgeBorder,
              color: badgeColor,
              boxShadow: badgeShadow,
              fontSize: 10,
              fontWeight: 700,
              lineHeight: 1.1,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
            }}
          >
            {isTrue && (
              <>
                <Check size={11} strokeWidth={2.6} style={{ color: isSolidColored ? '#ffffff' : badgeColor }} />
                <span style={{ color: isSolidColored ? '#ffffff' : badgeColor }}>Evet</span>
                <span style={{ color: isSolidColored ? '#ffffff' : badgeColor, opacity: 0.6 }}>·</span>
              </>
            )}
            {isFalse && (
              <>
                <X size={11} strokeWidth={2.6} style={{ color: isSolidColored ? '#ffffff' : badgeColor }} />
                <span style={{ color: isSolidColored ? '#ffffff' : badgeColor }}>Hayır</span>
                <span style={{ color: isSolidColored ? '#ffffff' : badgeColor, opacity: 0.6 }}>·</span>
              </>
            )}
            {isStrict ? (
              <>
                <Target size={11} strokeWidth={2.4} style={{ color: '#ffffff' }} />
                <span style={{ color: '#ffffff' }}>Sıkı</span>
              </>
            ) : (
              <>
                <MessageCircle size={11} strokeWidth={2.2} style={{ color: badgeColor }} />
                <span style={{ color: badgeColor }}>Serbest</span>
              </>
            )}
          </button>
        </div>
      </EdgeLabelRenderer>
    </>
  )
}

const edgeTypes: EdgeTypes = {
  flowEdge: FlowTransitionEdge,
}

function decorateEdges(
  rawEdges: Edge[],
  nodes: Node[],
  activeSimEdgeIds?: Set<string>,
  onSelectEdge?: (edgeId: string) => void,
  selectedEdgeId?: string | null,
): Edge[] {
  const nodeMap = new Map(nodes.map(n => [n.id, n]))
  return rawEdges.map(edge => {
    const sourceNode = nodeMap.get(edge.source)
    const isSimActive = Boolean(activeSimEdgeIds?.has(edge.id))
    const isSelected = Boolean(selectedEdgeId && selectedEdgeId === edge.id)
    const flowMode = readEdgeFlowMode(edge)
    const strictMessage = readEdgeStrictMessage(edge)
    const isCondition = sourceNode?.type === 'conditionNode'
    const isTrue = isCondition && edge.sourceHandle === 'true'
    const isFalse = isCondition && edge.sourceHandle === 'false'
    const strokeColor = isSimActive || isSelected
      ? '#2563eb'
      : isTrue
      ? '#16a34a'
      : isFalse
      ? '#dc2626'
      : flowMode === 'strict'
      ? '#2563eb'
      : '#64748b'

    return {
      ...edge,
      type: 'flowEdge',
      label: undefined,
      selected: isSelected,
      animated: isSimActive,
      data: {
        ...(edge.data || {}),
        flowMode,
        strictMessage,
        isCondition,
        branch: isTrue ? 'true' : isFalse ? 'false' : undefined,
        isSimActive,
        ...(onSelectEdge ? { onSelectEdge } : { onSelectEdge: undefined }),
      },
      markerEnd: { type: MarkerType.ArrowClosed, color: strokeColor },
    }
  })
}

// ── Auto Layout (Dagre + Global Trigger Side Column) ──────────────────────────
function layoutNodes(nodes: Node[], edges: Edge[]): Node[] {
  const connectedIds = new Set<string>()
  for (const e of edges) {
    connectedIds.add(e.source)
    connectedIds.add(e.target)
  }

  // Global trigger action nodes without incoming/outgoing edges go into a clean right column
  const standaloneTriggers = nodes.filter(
    n => n.type === 'actionNode' && (isStandaloneLocationAction(n.data.action) || n.data.triggerKeywords) && !connectedIds.has(n.id)
  )
  const standaloneSet = new Set(standaloneTriggers.map(n => n.id))
  const mainNodes = nodes.filter(n => !standaloneSet.has(n.id))

  const g = new dagre.graphlib.Graph()
  g.setDefaultEdgeLabel(() => ({}))
  g.setGraph({ rankdir: 'TB', nodesep: 75, ranksep: 95, marginx: 30, marginy: 30 })

  for (const n of mainNodes) {
    const height = n.type === 'startNode' || n.type === 'endNode' ? 54 : n.type === 'conditionNode' ? 104 : 96
    const width = n.type === 'startNode' || n.type === 'endNode' ? 200 : 264
    g.setNode(n.id, { width, height })
  }
  for (const e of edges) {
    if (!standaloneSet.has(e.source) && !standaloneSet.has(e.target)) {
      g.setEdge(e.source, e.target)
    }
  }
  dagre.layout(g)

  let maxRight = 400
  const positionedMain = mainNodes.map(n => {
    const pos = g.node(n.id)
    const width = n.type === 'startNode' || n.type === 'endNode' ? 200 : 264
    const height = n.type === 'startNode' || n.type === 'endNode' ? 54 : n.type === 'conditionNode' ? 104 : 96
    const x = Math.round((pos?.x ?? 200) - width / 2)
    const y = Math.round((pos?.y ?? 100) - height / 2)
    if (x + width > maxRight) maxRight = x + width
    return { ...n, position: { x, y } }
  })

  const positionedStandalone = standaloneTriggers.map((n, idx) => ({
    ...n,
    position: { x: maxRight + 80, y: 40 + idx * 120 },
  }))

  return [...positionedMain, ...positionedStandalone]
}

// ── Shared Node Wrapper Helper ────────────────────────────────────────────────
function NodeQuickActions({
  id,
  selected,
  issue,
  simStatus,
  canDuplicate,
  canDelete,
  onDuplicate,
  onDelete,
}: {
  id: string
  selected?: boolean
  issue?: FlowIssue
  simStatus?: 'active' | 'visited'
  canDuplicate?: boolean
  canDelete?: boolean
  onDuplicate?: (id: string) => void
  onDelete?: (id: string) => void
}) {
  return (
    <>
      {/* Validation Issue Badge */}
      {issue && (
        <div
          title={issue.message}
          style={{
            position: 'absolute',
            top: -10,
            left: 10,
            zIndex: 5,
            padding: '2px 7px',
            borderRadius: 10,
            fontSize: 9,
            fontWeight: 800,
            background: issue.level === 'error' ? '#dc2626' : '#d97706',
            color: '#ffffff',
            boxShadow: '0 2px 6px rgba(0,0,0,0.25)',
            display: 'flex',
            alignItems: 'center',
            gap: 3,
          }}
        >
          <span style={{ color: '#ffffff' }}>{issue.level === 'error' ? '✕ Hata' : '⚠ Uyarı'}</span>
        </div>
      )}

      {/* Simulation Active Badge */}
      {simStatus === 'active' && (
        <div
          style={{
            position: 'absolute',
            top: -11,
            right: 10,
            zIndex: 6,
            padding: '2px 8px',
            borderRadius: 10,
            fontSize: 9,
            fontWeight: 800,
            background: '#16a34a',
            color: '#ffffff',
            boxShadow: '0 2px 8px rgba(22,163,74,0.45)',
          }}
        >
          <span style={{ color: '#ffffff' }}>● Aktif Adım</span>
        </div>
      )}

      {/* Floating Quick Toolbar when selected */}
      {selected && (canDuplicate || canDelete) && (
        <div
          onClick={e => e.stopPropagation()}
          style={{
            position: 'absolute',
            top: -32,
            right: 0,
            zIndex: 10,
            display: 'flex',
            gap: 4,
            background: 'var(--card-bg)',
            border: '1px solid var(--input-border)',
            borderRadius: 8,
            padding: '3px 5px',
            boxShadow: 'var(--pc-neo-card)',
          }}
        >
          {canDuplicate && onDuplicate && (
            <button
              type="button"
              onClick={() => onDuplicate(id)}
              title="Düğümü Kopyala"
              style={{
                padding: '2px 7px',
                borderRadius: 5,
                border: '1px solid var(--input-border)',
                background: 'var(--card-inner)',
                color: 'var(--foreground)',
                fontSize: 10,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              ⧉ Kopyala
            </button>
          )}
          {canDelete && onDelete && (
            <button
              type="button"
              onClick={() => onDelete(id)}
              title="Düğümü Sil"
              style={{
                padding: '2px 7px',
                borderRadius: 5,
                border: '1px solid #dc2626',
                background: 'var(--flow-danger-bg)',
                color: '#dc2626',
                fontSize: 10,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              🗑️ Sil
            </button>
          )}
        </div>
      )}
    </>
  )
}

const HANDLE_BASE_STYLE: React.CSSProperties = {
  width: 12,
  height: 12,
  border: '2px solid var(--card-bg)',
}

// ── Custom Nodes ──────────────────────────────────────────────────────────────
function StartNode({ id, data, selected }: { id: string; data: StartData; selected?: boolean }) {
  const isSim = data._simStatus === 'active'
  return (
    <div
      style={{
        position: 'relative',
        padding: '11px 22px',
        borderRadius: 24,
        background: '#16a34a',
        color: '#ffffff',
        fontSize: 12,
        fontWeight: 700,
        textAlign: 'center',
        minWidth: 190,
        border: selected ? '2.5px solid #2563eb' : isSim ? '2.5px solid #ffffff' : '2px solid #15803d',
        boxShadow: selected
          ? '0 0 0 4px rgba(37,99,235,0.32), var(--pc-neo-card)'
          : isSim
          ? '0 0 0 5px rgba(22,163,74,0.45)'
          : 'var(--pc-neo-card)',
        transition: 'box-shadow 0.15s ease, border-color 0.15s ease',
      }}
    >
      <NodeQuickActions id={id} selected={selected} issue={data._issue} simStatus={data._simStatus} />
      <NodeInfoBadge nodeId={id} summary={data._summary} />
      <span style={{ color: '#ffffff' }}>▶ {data.label || 'Karşılama Mesajı'}</span>
      <Handle
        type="source"
        position={Position.Bottom}
        style={{ ...HANDLE_BASE_STYLE, background: '#16a34a', bottom: -7 }}
      />
    </div>
  )
}

const FIELD_TYPE_BADGE_LABELS: Record<string, string> = {
  date: 'Tarih',
  time: 'Saat',
  enum: 'Seçenek',
  user: 'Hekim',
  number: 'Sayı',
  boolean: 'Evet/Hayır',
  phone: 'Telefon',
  email: 'E-posta',
}

function FieldNode({ id, data, selected }: { id: string; data: FieldData; selected?: boolean }) {
  const isDynamicTableField = Boolean(data.sourceTableName && data.sourceColumnName)
  const legacyLabel = LEGACY_FIELD_LABELS[data.fieldName]?.label
  const displayLabel = isDynamicTableField
    ? formatDynamicColumnDisplayLabel(String(data.sourceTableName), String(data.sourceColumnName))
    : data._fieldLabels?.[data.fieldName]
    ? data._fieldLabels[data.fieldName]
    : data.label && data.label !== data.fieldName
    ? data.label
    : legacyLabel
    ? legacyLabel
    : data.fieldName
    ? `${data.fieldName} (Özel)`
    : 'Alan Seçilmedi'
  const isSim = data._simStatus === 'active'
  const isVisited = data._simStatus === 'visited'

  return (
    <div
      style={{
        position: 'relative',
        padding: '12px 14px',
        borderRadius: 12,
        background: 'var(--flow-node-field)',
        border: selected
          ? '2px solid #2563eb'
          : isSim
          ? '2px solid #16a34a'
          : data._issue?.level === 'error'
          ? '2px solid #dc2626'
          : '1.5px solid var(--flow-node-field-border)',
        minWidth: 244,
        maxWidth: 270,
        boxShadow: selected
          ? '0 0 0 4px rgba(37,99,235,0.25), var(--pc-neo-card)'
          : isSim
          ? '0 0 0 4px rgba(22,163,74,0.35), var(--pc-neo-card)'
          : 'var(--pc-neo-card)',
        opacity: isVisited && !isSim ? 0.92 : 1,
        transition: 'box-shadow 0.15s ease, border-color 0.15s ease',
      }}
    >
      <NodeQuickActions
        id={id}
        selected={selected}
        issue={data._issue}
        simStatus={data._simStatus}
        canDuplicate
        canDelete
        onDuplicate={data._onDuplicate}
        onDelete={data._onDelete}
      />
      <NodeInfoBadge nodeId={id} summary={data._summary} />
      <Handle
        type="target"
        position={Position.Top}
        style={{ ...HANDLE_BASE_STYLE, background: 'var(--flow-node-field-border)', top: -7 }}
      />
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, marginBottom: 6, flexWrap: 'wrap' }}>
        <span
          style={{
            fontSize: 11,
            fontWeight: 700,
            color: 'var(--flow-node-field-text)',
            background: 'var(--card-bg)',
            border: '1px solid var(--flow-node-field-border)',
            padding: '2px 8px',
            borderRadius: 6,
            maxWidth: '100%',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
          title={displayLabel}
        >
          {isDynamicTableField ? '📊' : '📥'} {displayLabel}
        </span>
        <div style={{ display: 'flex', gap: 4 }}>
          {data.required && (
            <span style={{ fontSize: 9, padding: '2px 6px', background: '#ea580c', borderRadius: 8, color: '#ffffff', fontWeight: 700 }}>
              <span style={{ color: '#ffffff' }}>zorunlu</span>
            </span>
          )}
          {data.fieldType && data.fieldType !== 'text' && (
            <span style={{ fontSize: 9, padding: '2px 6px', background: '#2563eb', borderRadius: 8, color: '#ffffff', fontWeight: 700 }}>
              <span style={{ color: '#ffffff' }}>{FIELD_TYPE_BADGE_LABELS[data.fieldType] || 'Özel'}</span>
            </span>
          )}
        </div>
      </div>
      <div
        style={{
          fontSize: 11,
          color: 'var(--foreground)',
          lineHeight: 1.4,
          background: 'var(--card-bg)',
          padding: '6px 8px',
          borderRadius: 6,
          border: '1px solid var(--input-border)',
          display: '-webkit-box',
          WebkitLineClamp: 2,
          WebkitBoxOrient: 'vertical',
          overflow: 'hidden',
        }}
      >
        {data.description || 'Soru metni girilmedi...'}
      </div>
      <Handle
        type="source"
        position={Position.Bottom}
        style={{ ...HANDLE_BASE_STYLE, background: 'var(--flow-node-field-border)', bottom: -7 }}
      />
    </div>
  )
}

// ── Koşul Kuralları Editörü (ve / veya bağlaç çipli + Dinamik Veri Tabloları) ──
const BOOLEAN_CONDITION_FIELDS = new Set([
  'kayitli',
  'caller.isKnownPatient',
  'caller.isVip',
  'caller.hasUpcomingAppointment',
  'clinic.isOpen',
  'image.matched',
  'image.readable',
])
const EXTRA_OPERATORS: Array<{ value: string; label: string }> = [
  { value: 'contains', label: 'şu ifadeyi içeriyorsa' },
  { value: 'notContains', label: 'şu ifadeyi içermiyorsa' },
]
type ConditionRule = ConditionRuleItem

interface CanvasFieldNodeRef {
  fieldName: string
  label: string
  fieldType?: string
  enumValues?: string[]
  sourceTableId?: string
  sourceTableSlug?: string
  sourceTableName?: string
  sourceColumnId?: string
  sourceColumnSlug?: string
  sourceColumnName?: string
  sourceColumnType?: DynamicFieldType
}

function ChipListInput({
  value,
  onChange,
  style,
  presetOptions = [],
}: {
  value: string
  onChange: (v: string) => void
  style: React.CSSProperties
  presetOptions?: string[]
}) {
  const [draft, setDraft] = useState('')
  const items = String(value || '').split(',').map(s => s.trim()).filter(Boolean)
  const commit = (raw: string) => {
    const t = raw.trim()
    if (!t || items.includes(t)) { setDraft(''); return }
    onChange([...items, t].join(','))
    setDraft('')
  }
  const togglePreset = (opt: string) => {
    if (items.includes(opt)) {
      onChange(items.filter(x => x !== opt).join(','))
    } else {
      onChange([...items, opt].join(','))
    }
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      {presetOptions.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
          {presetOptions.map(opt => {
            const active = items.includes(opt)
            return (
              <button
                key={opt}
                type="button"
                onClick={() => togglePreset(opt)}
                style={{
                  padding: '3px 9px',
                  borderRadius: 999,
                  fontSize: 11,
                  fontWeight: 700,
                  cursor: 'pointer',
                  border: active ? '1.5px solid #1d4ed8' : '1px solid var(--input-border)',
                  background: active ? 'linear-gradient(180deg, #2563eb 0%, #1d4ed8 100%)' : 'var(--pc-surface)',
                  boxShadow: active ? 'var(--pc-clay-primary)' : 'var(--pc-clay-btn)',
                  color: active ? '#ffffff' : 'var(--foreground)',
                }}
              >
                <span style={{ color: active ? '#ffffff' : 'var(--foreground)' }}>{active ? `✓ ${opt}` : opt}</span>
              </button>
            )
          })}
        </div>
      )}
      {items.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {items.map(it => (
            <span key={it} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 8px', borderRadius: 999, background: 'var(--pc-tint)', border: '1px solid var(--pc-border)', boxShadow: 'var(--pc-clay-pale)', fontSize: 11, fontWeight: 700, color: 'var(--pc-tint-fg)' }}>
              {it}
              <button type="button" aria-label={`${it} değerini sil`} onClick={() => onChange(items.filter(x => x !== it).join(','))} style={{ border: 'none', background: 'var(--pc-tint)', color: 'var(--pc-tint-fg)', cursor: 'pointer', fontWeight: 800, padding: 0 }}>×</button>
            </span>
          ))}
        </div>
      )}
      <input
        value={draft}
        onChange={e => setDraft(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); commit(draft) } }}
        onBlur={() => commit(draft)}
        placeholder="Değer yazıp Enter tuşuna basın…"
        style={style}
      />
    </div>
  )
}

function ConditionRulesEditor({
  data,
  update,
  inputStyle,
  customFieldNames,
  canvasFieldNodes = [],
  dynamicTables = [],
  relationTitlesByTableId = {},
  fieldLabelMap = {},
  booleanFieldSet = BOOLEAN_CONDITION_FIELDS,
  direction,
}: {
  data: ConditionData
  update: (u: Record<string, any>) => void
  inputStyle: React.CSSProperties
  customFieldNames: string[]
  canvasFieldNodes?: CanvasFieldNodeRef[]
  dynamicTables?: DynamicTableDef[]
  relationTitlesByTableId?: Record<string, string[]>
  fieldLabelMap?: Record<string, string>
  booleanFieldSet?: Set<string>
  direction?: 'inbound' | 'outbound' | 'web' | 'whatsapp'
}) {
  const [tableDraftByRule, setTableDraftByRule] = useState<Record<number, string>>({})

  const logic: 'AND' | 'OR' = data.conditionLogic === 'OR' ? 'OR' : 'AND'
  const rules: ConditionRule[] = Array.isArray(data.rules) && data.rules.length > 0
    ? (data.rules as ConditionRule[])
    : [{
        field: data.conditionField || '',
        operator: data.operator || 'equals',
        value: data.conditionValue,
        valueTo: data.conditionValueTo,
        fieldLabel: data.conditionFieldLabel,
        sourceTableId: data.sourceTableId,
        sourceTableSlug: data.sourceTableSlug,
        sourceTableName: data.sourceTableName,
        sourceColumnId: data.sourceColumnId,
        sourceColumnSlug: data.sourceColumnSlug,
        sourceColumnName: data.sourceColumnName,
        sourceColumnType: data.sourceColumnType,
      }]
  const isIntent = rules.length === 1 && (rules[0].field === 'user_intent' || rules[0].operator === 'intent')

  const TURKISH_WEEKDAY_OPTIONS: ReadonlyArray<readonly [string, string]> = [
    ['1', 'Pazartesi'],
    ['2', 'Salı'],
    ['3', 'Çarşamba'],
    ['4', 'Perşembe'],
    ['5', 'Cuma'],
    ['6', 'Cumartesi'],
    ['7', 'Pazar'],
  ]

  const inferPrevRuleKind = (prevRule: ConditionRule) => {
    const prevResolved = resolveDynamicColumnMeta(prevRule.field, dynamicTables, prevRule, relationTitlesByTableId)
    const prevCanvas = canvasFieldNodes.find(fn => fn.fieldName === prevRule.field)
    return inferConditionFieldKind({
      field: prevRule.field,
      sourceColumnId: prevRule.sourceColumnId,
      dynamicColumnType: prevResolved?.column.fieldType || prevRule.sourceColumnType,
      dynamicColumnAllowMultiple: Boolean(prevResolved?.column.config?.allowMultiple),
      canvasFieldNode: prevCanvas,
      booleanFields: booleanFieldSet,
    })
  }

  const buildRuleFromDynamicTableExists = (table: DynamicTableDef): ConditionRule => ({
    field: buildDynamicTableExistsKey(table.slug || table.name),
    operator: 'equals',
    value: 'true',
    valueTo: undefined,
    fieldLabel: formatDynamicTableExistsLabel(table.name),
    sourceTableId: table.id,
    sourceTableSlug: table.slug,
    sourceTableName: table.name,
    sourceColumnId: DYNAMIC_TABLE_ROW_EXISTS_COL_ID,
    sourceColumnSlug: '__row_exists__',
    sourceColumnName: isVirtualAppointmentTable(table.id)
      ? 'Yaklaşan randevusu var mı?'
      : 'Bu tabloda kayıtlı mı?',
    sourceColumnType: 'boolean',
  })

  const buildRuleFromDynamicColumn = (
    table: DynamicTableDef,
    colId: string,
    prevRule: ConditionRule,
  ): ConditionRule | null => {
    if (colId === DYNAMIC_TABLE_ROW_EXISTS_COL_ID) {
      return buildRuleFromDynamicTableExists(table)
    }
    const col = (table.columns || []).find(c => c.id === colId)
    if (!col) return null
    const mapped = mapDynamicColumnToFlowField(table, col, relationTitlesByTableId)
    const optionList = mapped.enumValues || []
    const prevKind = inferPrevRuleKind(prevRule)
    const nextKind = inferConditionFieldKind({
      field: mapped.fieldName,
      dynamicColumnType: col.fieldType,
      dynamicColumnAllowMultiple: Boolean(col.config?.allowMultiple),
      booleanFields: booleanFieldSet,
    })
    const allowedOps = getOperatorsForFieldKind(nextKind, allOperators, undefined, {
      hasTableContext: !isVirtualWhatsAppImageTable(table.id),
    }).map(o => o.value)
    let nextOp = prevRule.operator === 'intent' ? getDefaultOperatorForFieldKind(nextKind) : (prevRule.operator || getDefaultOperatorForFieldKind(nextKind))
    if (!allowedOps.includes(nextOp)) {
      nextOp = getDefaultOperatorForFieldKind(nextKind)
    }

    const hadIntentOrKindMismatch =
      prevRule.field === 'user_intent' || prevRule.operator === 'intent' || prevKind !== nextKind
    let nextVal = hadIntentOrKindMismatch ? '' : (prevRule.value ?? '')
    const lowNextVal = nextVal.trim().toLowerCase()
    if (nextKind !== 'boolean' && nextKind !== 'table_exists' && (lowNextVal === 'true' || lowNextVal === 'false')) {
      nextVal = ''
    }

    if (nextKind === 'boolean') {
      if (nextVal !== 'true' && nextVal !== 'false') nextVal = 'true'
    } else if (nextKind === 'select' || nextKind === 'multiselect') {
      if (nextOp !== 'in' && optionList.length > 0 && nextVal && !optionList.includes(nextVal)) {
        nextVal = ''
      }
      if (!nextVal && optionList.length > 0 && nextOp !== 'in') {
        nextVal = optionList[0]
      }
    }
    if (nextOp === 'isEmpty' || nextOp === 'notEmpty' || nextOp === 'existsInTable' || nextOp === 'notExistsInTable') {
      nextVal = ''
    }

    return {
      field: mapped.fieldName,
      operator: nextOp,
      value: nextVal,
      valueTo: nextOp === 'between' && prevKind === nextKind ? prevRule.valueTo : undefined,
      fieldLabel: mapped.label,
      sourceTableId: mapped.sourceTableId,
      sourceTableSlug: mapped.sourceTableSlug,
      sourceTableName: mapped.sourceTableName,
      sourceColumnId: mapped.sourceColumnId,
      sourceColumnSlug: mapped.sourceColumnSlug,
      sourceColumnName: mapped.sourceColumnName,
      sourceColumnType: mapped.sourceColumnType,
    }
  }

  const resolveRuleTitle = (r: ConditionRule): string => {
    if (r.field === 'user_intent') return 'Müşterinin isteği'
    if (isDynamicTableExistsField(r.field, r.sourceColumnId) && r.sourceTableName) {
      return formatDynamicTableExistsLabel(r.sourceTableName)
    }
    if (r.sourceTableName && r.sourceColumnName) {
      return formatDynamicColumnDisplayLabel(r.sourceTableName, r.sourceColumnName)
    }
    if (r.fieldLabel) return r.fieldLabel
    const glossaryKey = r.field === 'kayitli' ? 'caller.isKnownPatient' : r.field
    if ((FIELD_LABELS as Record<string, string>)[glossaryKey]) {
      return (FIELD_LABELS as Record<string, string>)[glossaryKey]
    }
    if (fieldLabelMap[r.field]) return fieldLabelMap[r.field]
    return r.field || 'Koşul'
  }

  const commit = (next: ConditionRule[], nextLogic: 'AND' | 'OR' = logic) => {
    const first = next[0] || { field: '', operator: 'equals' }
    const computedLabel =
      next.length > 1
        ? `${next.length} Koşullu Yönlendirme`
        : first.field
        ? resolveRuleTitle(first)
        : data.label || 'Koşul'
    update({
      label: computedLabel,
      rules: next.length > 1 ? next : undefined,
      conditionLogic: next.length > 1 ? nextLogic : undefined,
      conditionField: first.field,
      conditionFieldLabel: first.fieldLabel,
      operator: first.operator,
      conditionValue: first.value ?? '',
      conditionValueTo: first.valueTo,
      sourceTableId: first.sourceTableId,
      sourceTableSlug: first.sourceTableSlug,
      sourceTableName: first.sourceTableName,
      sourceColumnId: first.sourceColumnId,
      sourceColumnSlug: first.sourceColumnSlug,
      sourceColumnName: first.sourceColumnName,
      sourceColumnType: first.sourceColumnType,
    })
  }
  const patch = (i: number, p: Partial<ConditionRule>) => commit(rules.map((r, idx) => (idx === i ? { ...r, ...p } : r)))

  const allOperators = useMemo(
    () => [...operatorOptions(), ...EXTRA_OPERATORS],
    [],
  )

  const renderField = (r: ConditionRule, i: number) => {
    const includeImgTable =
      direction === 'whatsapp' ||
      r.sourceTableId === VIRTUAL_WHATSAPP_IMAGE_TABLE_ID ||
      String(r.field || '').startsWith('image.')
    const selectableTables = getSelectableFlowTables(dynamicTables, true, includeImgTable)
    const isTableExistsRule = isDynamicTableExistsField(r.field, r.sourceColumnId)
    const resolvedMeta = isTableExistsRule
      ? null
      : resolveDynamicColumnMeta(r.field, selectableTables, r, relationTitlesByTableId)
    const tableByExistsKey = isTableExistsRule
      ? selectableTables.find(t => t.id === r.sourceTableId || buildDynamicTableExistsKey(t.slug || t.name) === r.field)
      : null
    const activeTableId =
      tableDraftByRule[i] ||
      resolvedMeta?.table.id ||
      tableByExistsKey?.id ||
      r.sourceTableId ||
      selectableTables[0]?.id ||
      ''
    const activeTable = findSelectableFlowTable(activeTableId, dynamicTables) || selectableTables[0]
    const activeColumnId =
      isTableExistsRule &&
      (tableByExistsKey?.id === activeTable?.id ||
        r.sourceTableId === activeTable?.id ||
        (isVirtualAppointmentTable(activeTable?.id) && r.field === 'caller.hasUpcomingAppointment'))
        ? DYNAMIC_TABLE_ROW_EXISTS_COL_ID
        : resolvedMeta?.table.id === activeTable?.id
        ? resolvedMeta?.column.id || ''
        : r.sourceTableId === activeTable?.id
        ? r.sourceColumnId || ''
        : ''
    const isVirtualApptTable = isVirtualAppointmentTable(activeTable?.id)
    const isVirtualImgTable = isVirtualWhatsAppImageTable(activeTable?.id)
    const activeColumnDef =
      activeColumnId && activeColumnId !== DYNAMIC_TABLE_ROW_EXISTS_COL_ID
        ? activeTable?.columns?.find(c => c.id === activeColumnId)
        : undefined
    const canColumnLookupChip = Boolean(
      !isVirtualApptTable &&
        !isVirtualImgTable &&
        activeColumnDef &&
        ['text', 'phone', 'email', 'select', 'relation', 'status', 'user'].includes(activeColumnDef.fieldType) &&
        !(activeColumnDef.fieldType === 'relation' && activeColumnDef.config?.allowMultiple),
    )

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {dynamicTables.length === 0 && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              padding: '7px 10px',
              borderRadius: 9,
              background: 'var(--card-bg)',
              border: '1px solid var(--input-border)',
              fontSize: 11,
              color: 'var(--foreground-2)',
            }}
          >
            <span>Özel veri tablosu henüz yok — Randevu Takvimi koşulu seçebilirsiniz.</span>
            <InfoTooltip title="Veri Tablosu Koşulu">
              <strong>Veri Tabloları</strong> sekmesinden tablo ve sütun oluşturduğunuzda burada o tablo ve sütunlara göre dinamik koşullar tanımlayabilirsiniz.
            </InfoTooltip>
          </div>
        )}

        <div>
          <label style={{ fontSize: 10, fontWeight: 700, color: 'var(--foreground-2)', display: 'block', marginBottom: 3 }}>
            Veri Tablosu
          </label>
          <select
            aria-label="Koşul veri tablosu"
            value={activeTable?.id || ''}
            onChange={e => {
              const nextTableId = e.target.value
              setTableDraftByRule(prev => ({ ...prev, [i]: nextTableId }))
              const nextTable = findSelectableFlowTable(nextTableId, dynamicTables)
              if (!nextTable) return
              if (isVirtualWhatsAppImageTable(nextTable.id)) {
                const firstCol = nextTable.columns?.[0]
                if (firstCol) {
                  const built = buildRuleFromDynamicColumn(nextTable, firstCol.id, r)
                  if (built) patch(i, built)
                }
                return
              }
              const hasColumns = (nextTable.columns?.length || 0) > 0
              if (
                !hasColumns ||
                isDynamicTableExistsField(r.field, r.sourceColumnId) ||
                isVirtualAppointmentTable(nextTable.id)
              ) {
                patch(i, buildRuleFromDynamicTableExists(nextTable))
                return
              }
              const firstCol = nextTable.columns?.[0]
              if (firstCol) {
                const built = buildRuleFromDynamicColumn(nextTable, firstCol.id, r)
                if (built) patch(i, built)
              }
            }}
            style={inputStyle}
          >
            {dynamicTables.length > 0 && (
              <optgroup label="Veri Tabloları">
                {dynamicTables.map(t => (
                  <option key={t.id} value={t.id}>
                    {formatDynamicTableIcon(t.icon)} {t.name}
                  </option>
                ))}
              </optgroup>
            )}
            {(includeImgTable || isVirtualImgTable) && (
              <optgroup label="Görsel Okuma">
                <option value={VIRTUAL_WHATSAPP_IMAGE_TABLE_ID}>📷 Görsel Okuma Sonucu</option>
              </optgroup>
            )}
            <optgroup label="Randevu Takvimi">
              <option value={VIRTUAL_APPOINTMENT_TABLE_ID}>📅 Randevu Takvimi</option>
            </optgroup>
          </select>
        </div>

        <div>
          <label style={{ fontSize: 10, fontWeight: 700, color: 'var(--foreground-2)', display: 'block', marginBottom: 3 }}>
            {isVirtualImgTable ? 'Görsel Okuma Çıktısı (Kontrol Edilecek Alan)' : 'Tablo Sütunu (Kontrol Edilecek Alan)'}
          </label>
          {(activeTable?.columns?.length || 0) === 0 && !isVirtualApptTable && !isVirtualImgTable ? (
            <div style={{ padding: '7px 10px', borderRadius: 8, background: 'var(--card-bg)', border: '1px solid var(--input-border)', fontSize: 11, color: 'var(--foreground-3)' }}>
              Bu tabloda henüz sütun tanımlanmamış.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <select
                aria-label="Koşul tablo sütunu"
                value={activeColumnId}
                onChange={e => {
                  if (!activeTable) return
                  const built = buildRuleFromDynamicColumn(activeTable, e.target.value, r)
                  if (built) patch(i, built)
                }}
                style={inputStyle}
              >
                <option value="">{isVirtualImgTable ? 'Görsel sonucu seçin…' : 'Sütun seçin…'}</option>
                {!isVirtualImgTable && (
                  <optgroup label="Tablo Varlık Kontrolü">
                    <option value={DYNAMIC_TABLE_ROW_EXISTS_COL_ID}>
                      {isVirtualApptTable
                        ? '📅 Yaklaşan randevusu var mı? (Evet / Hayır)'
                        : '👤 Bu tabloda kayıtlı mı? (Evet / Hayır)'}
                    </option>
                  </optgroup>
                )}
                <optgroup label={isVirtualImgTable ? 'Görsel Okuma Sonuçları' : 'Tablo Sütunları'}>
                  {(activeTable?.columns || []).map(col => (
                    <option key={col.id} value={col.id}>
                      {col.name} ({FIELD_TYPE_META[col.fieldType]?.label || 'Alan'})
                    </option>
                  ))}
                </optgroup>
              </select>
              {activeTable && !isVirtualImgTable && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                  <button
                    type="button"
                    onClick={() => patch(i, buildRuleFromDynamicTableExists(activeTable))}
                    style={{
                      padding: '4px 9px',
                      borderRadius: 999,
                      fontSize: 10.5,
                      fontWeight: 700,
                      cursor: 'pointer',
                      border: activeColumnId === DYNAMIC_TABLE_ROW_EXISTS_COL_ID ? '1.5px solid #1d4ed8' : '1px solid var(--pc-border)',
                      background: activeColumnId === DYNAMIC_TABLE_ROW_EXISTS_COL_ID
                        ? 'linear-gradient(180deg, #2563eb 0%, #1d4ed8 100%)'
                        : 'var(--pc-tint)',
                      boxShadow: activeColumnId === DYNAMIC_TABLE_ROW_EXISTS_COL_ID ? 'var(--pc-clay-primary)' : 'var(--pc-clay-pale)',
                    }}
                  >
                    <span style={{ color: activeColumnId === DYNAMIC_TABLE_ROW_EXISTS_COL_ID ? '#ffffff' : 'var(--pc-tint-fg)' }}>
                      {isVirtualApptTable ? '📅 Yaklaşan randevusu var mı?' : '👤 Bu tabloda kayıtlı mı?'}
                    </span>
                  </button>
                  {canColumnLookupChip && (
                    <button
                      type="button"
                      onClick={() => patch(i, { operator: 'existsInTable', value: '', valueTo: undefined })}
                      style={{
                        padding: '4px 9px',
                        borderRadius: 999,
                        fontSize: 10.5,
                        fontWeight: 700,
                        cursor: 'pointer',
                        border: r.operator === 'existsInTable' ? '1.5px solid #1d4ed8' : '1px solid var(--pc-border)',
                        background: r.operator === 'existsInTable'
                          ? 'linear-gradient(180deg, #2563eb 0%, #1d4ed8 100%)'
                          : 'var(--pc-surface)',
                        boxShadow: r.operator === 'existsInTable' ? 'var(--pc-clay-primary)' : 'var(--pc-clay-btn)',
                      }}
                    >
                      <span style={{ color: r.operator === 'existsInTable' ? '#ffffff' : 'var(--foreground)' }}>
                        🔎 Bu sütunda kayıtlıysa
                      </span>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    )
  }

  const getRuleResolvedKindAndOps = (r: ConditionRule, _i: number) => {
    const includeImg =
      direction === 'whatsapp' ||
      r.sourceTableId === VIRTUAL_WHATSAPP_IMAGE_TABLE_ID ||
      String(r.field || '').startsWith('image.')
    const selectableTables = getSelectableFlowTables(dynamicTables, true, includeImg)
    const isTableExists = isDynamicTableExistsField(r.field, r.sourceColumnId)
    const resolvedMeta = isTableExists
      ? null
      : resolveDynamicColumnMeta(r.field, selectableTables, r, relationTitlesByTableId)
    const canvasNode = canvasFieldNodes.find(fn => fn.fieldName === r.field)
    const kind = inferConditionFieldKind({
      field: r.field,
      sourceColumnId: r.sourceColumnId,
      dynamicColumnType: resolvedMeta?.column.fieldType || r.sourceColumnType,
      dynamicColumnAllowMultiple: Boolean(resolvedMeta?.column.config?.allowMultiple),
      canvasFieldNode: canvasNode,
      booleanFields: booleanFieldSet,
    })
    const isVirtualImg =
      isVirtualWhatsAppImageTable(resolvedMeta?.table.id || r.sourceTableId) ||
      String(r.field || '').startsWith('image.')
    const ruleOperators = getOperatorsForFieldKind(kind, allOperators, r.operator, { hasTableContext: !isVirtualImg })
    const effectiveOp =
      ruleOperators.some(o => o.value === r.operator) || r.operator === 'regex'
        ? r.operator
        : ruleOperators[0]?.value || 'equals'
    return { kind, resolvedMeta, canvasNode, ruleOperators, effectiveOp }
  }

  const renderValue = (r: ConditionRule, i: number) => {
    const { kind, resolvedMeta, canvasNode, effectiveOp } = getRuleResolvedKindAndOps(r, i)
    if (effectiveOp === 'isEmpty' || effectiveOp === 'notEmpty') return null

    if (effectiveOp === 'existsInTable' || effectiveOp === 'notExistsInTable') {
      const colName = resolvedMeta?.column.name || r.sourceColumnName || r.fieldLabel || 'seçili sütun'
      const tblName = resolvedMeta?.table.name || r.sourceTableName || 'veri tablosu'
      return (
        <div
          style={{
            padding: '8px 10px',
            borderRadius: 9,
            background: 'var(--pc-tint)',
            border: '1px solid var(--pc-border)',
            boxShadow: 'var(--pc-clay-pale)',
            fontSize: 11,
            fontWeight: 600,
            color: 'var(--pc-tint-fg)',
            lineHeight: 1.45,
          }}
        >
          {effectiveOp === 'existsInTable'
            ? `Görüşmedeki "${colName}" bilgisi "${tblName}" tablosundaki kayıtlarla eşleşirse Evet yoluna gider.`
            : `Görüşmedeki "${colName}" bilgisi "${tblName}" tablosunda bulunamazsa Evet yoluna gider.`}
        </div>
      )
    }

    const optionLabels = resolvedMeta?.options?.length
      ? resolvedMeta.options
      : canvasNode?.enumValues?.length
      ? canvasNode.enumValues
      : []

    if ((kind === 'table_exists' || kind === 'boolean') && (effectiveOp === 'equals' || effectiveOp === 'notEquals')) {
      return (
        <select
          aria-label="Evet veya Hayır değeri"
          value={r.value === 'false' ? 'false' : 'true'}
          onChange={e => patch(i, { value: e.target.value })}
          style={inputStyle}
        >
          <option value="true">{kind === 'table_exists' ? 'Evet (Tabloda Kayıtlı)' : 'Evet'}</option>
          <option value="false">{kind === 'table_exists' ? 'Hayır (Kayıtlı Değil)' : 'Hayır'}</option>
        </select>
      )
    }

    const canonicalFieldKey = r.field === 'saat' ? 'time.hour' : r.field === 'kayitli' ? 'caller.isKnownPatient' : r.field

    if (canonicalFieldKey === 'time.weekday') {
      if (effectiveOp === 'in') {
        const selectedDays = String(r.value || '').split(',').map(s => s.trim()).filter(Boolean)
        const toggleDay = (dayVal: string) => {
          const next = selectedDays.includes(dayVal)
            ? selectedDays.filter(d => d !== dayVal)
            : [...selectedDays, dayVal].sort((a, b) => Number(a) - Number(b))
          patch(i, { value: next.join(',') })
        }
        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
              {TURKISH_WEEKDAY_OPTIONS.map(([val, lbl]) => {
                const active = selectedDays.includes(val)
                return (
                  <button
                    key={val}
                    type="button"
                    onClick={() => toggleDay(val)}
                    style={{
                      padding: '4px 8px',
                      borderRadius: 999,
                      fontSize: 11,
                      fontWeight: 700,
                      cursor: 'pointer',
                      border: active ? '1.5px solid #1d4ed8' : '1px solid var(--input-border)',
                      background: active ? 'linear-gradient(180deg, #2563eb 0%, #1d4ed8 100%)' : 'var(--pc-surface)',
                      boxShadow: active ? 'var(--pc-clay-primary)' : 'var(--pc-clay-btn)',
                    }}
                  >
                    <span style={{ color: active ? '#ffffff' : 'var(--foreground)' }}>{lbl}</span>
                  </button>
                )
              })}
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={() => patch(i, { value: '1,2,3,4,5' })}
                style={{ padding: '3px 8px', borderRadius: 8, fontSize: 10, fontWeight: 700, cursor: 'pointer', border: '1px solid var(--pc-border)', background: 'var(--pc-tint)', color: 'var(--pc-tint-fg)' }}
              >
                Hafta İçi (Pzt–Cum)
              </button>
              <button
                type="button"
                onClick={() => patch(i, { value: '6,7' })}
                style={{ padding: '3px 8px', borderRadius: 8, fontSize: 10, fontWeight: 700, cursor: 'pointer', border: '1px solid var(--pc-border)', background: 'var(--pc-tint)', color: 'var(--pc-tint-fg)' }}
              >
                Hafta Sonu (Cmt–Paz)
              </button>
            </div>
          </div>
        )
      }
      return (
        <select value={r.value || '1'} onChange={e => patch(i, { value: e.target.value })} style={inputStyle}>
          {TURKISH_WEEKDAY_OPTIONS.map(([val, lbl]) => (
            <option key={val} value={val}>{lbl}</option>
          ))}
        </select>
      )
    }

    if (canonicalFieldKey === 'call.direction') {
      if (effectiveOp === 'in') {
        const parts = String(r.value || '').split(',').map(s => s.trim()).filter(Boolean)
        return (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {([['inbound', 'Gelen arama'], ['outbound', 'Giden arama']] as const).map(([val, lbl]) => {
              const active = parts.includes(val)
              return (
                <button
                  key={val}
                  type="button"
                  onClick={() => patch(i, { value: (active ? parts.filter(p => p !== val) : [...parts, val]).join(',') })}
                  style={{
                    padding: '4px 10px',
                    borderRadius: 999,
                    fontSize: 11,
                    fontWeight: 700,
                    cursor: 'pointer',
                    border: active ? '1.5px solid #1d4ed8' : '1px solid var(--input-border)',
                    background: active ? 'linear-gradient(180deg, #2563eb 0%, #1d4ed8 100%)' : 'var(--pc-surface)',
                    boxShadow: active ? 'var(--pc-clay-primary)' : 'var(--pc-clay-btn)',
                  }}
                >
                  <span style={{ color: active ? '#ffffff' : 'var(--foreground)' }}>{lbl}</span>
                </button>
              )
            })}
          </div>
        )
      }
      return (
        <select value={r.value || 'inbound'} onChange={e => patch(i, { value: e.target.value })} style={inputStyle}>
          <option value="inbound">Gelen arama</option>
          <option value="outbound">Giden arama</option>
        </select>
      )
    }

    if (canonicalFieldKey === 'call.channel') {
      if (effectiveOp === 'in') {
        const parts = String(r.value || '').split(',').map(s => s.trim()).filter(Boolean)
        return (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {([['phone', 'Sesli arama'], ['whatsapp', 'WhatsApp']] as const).map(([val, lbl]) => {
              const active = parts.includes(val)
              return (
                <button
                  key={val}
                  type="button"
                  onClick={() => patch(i, { value: (active ? parts.filter(p => p !== val) : [...parts, val]).join(',') })}
                  style={{
                    padding: '4px 10px',
                    borderRadius: 999,
                    fontSize: 11,
                    fontWeight: 700,
                    cursor: 'pointer',
                    border: active ? '1.5px solid #1d4ed8' : '1px solid var(--input-border)',
                    background: active ? 'linear-gradient(180deg, #2563eb 0%, #1d4ed8 100%)' : 'var(--pc-surface)',
                    boxShadow: active ? 'var(--pc-clay-primary)' : 'var(--pc-clay-btn)',
                  }}
                >
                  <span style={{ color: active ? '#ffffff' : 'var(--foreground)' }}>{lbl}</span>
                </button>
              )
            })}
          </div>
        )
      }
      return (
        <select value={r.value || 'phone'} onChange={e => patch(i, { value: e.target.value })} style={inputStyle}>
          <option value="phone">Sesli arama</option>
          <option value="whatsapp">WhatsApp</option>
        </select>
      )
    }

    if (kind === 'time') {
      if (effectiveOp === 'between') {
        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input
                type="text"
                value={r.value ?? ''}
                onChange={e => patch(i, { value: e.target.value })}
                placeholder="09:00"
                style={inputStyle}
              />
              <span style={{ color: 'var(--foreground-2)', fontWeight: 700 }}>ile</span>
              <input
                type="text"
                value={r.valueTo ?? ''}
                onChange={e => patch(i, { valueTo: e.target.value })}
                placeholder="18:00"
                style={inputStyle}
              />
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
              <button
                type="button"
                onClick={() => patch(i, { value: '09:00', valueTo: '18:00' })}
                style={{ padding: '3px 8px', borderRadius: 8, fontSize: 10, fontWeight: 700, cursor: 'pointer', border: '1px solid var(--pc-border)', background: 'var(--pc-tint)', color: 'var(--pc-tint-fg)' }}
              >
                Mesai Saatleri (09:00–18:00)
              </button>
              <button
                type="button"
                onClick={() => patch(i, { value: '09:00', valueTo: '12:30' })}
                style={{ padding: '3px 8px', borderRadius: 8, fontSize: 10, fontWeight: 700, cursor: 'pointer', border: '1px solid var(--pc-border)', background: 'var(--pc-tint)', color: 'var(--pc-tint-fg)' }}
              >
                Sabah (09:00–12:30)
              </button>
              <button
                type="button"
                onClick={() => patch(i, { value: '13:30', valueTo: '18:30' })}
                style={{ padding: '3px 8px', borderRadius: 8, fontSize: 10, fontWeight: 700, cursor: 'pointer', border: '1px solid var(--pc-border)', background: 'var(--pc-tint)', color: 'var(--pc-tint-fg)' }}
              >
                Öğleden Sonra (13:30–18:30)
              </button>
            </div>
          </div>
        )
      }
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <input
            type="text"
            value={r.value ?? ''}
            onChange={e => patch(i, { value: e.target.value })}
            placeholder="Örn: 18:00"
            style={inputStyle}
          />
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {['09:00', '12:30', '18:00', '19:00'].map(slot => (
              <button
                key={slot}
                type="button"
                onClick={() => patch(i, { value: slot })}
                style={{ padding: '3px 8px', borderRadius: 8, fontSize: 10, fontWeight: 700, cursor: 'pointer', border: '1px solid var(--pc-border)', background: 'var(--pc-tint)', color: 'var(--pc-tint-fg)' }}
              >
                {slot}
              </button>
            ))}
          </div>
        </div>
      )
    }

    if (kind === 'date') {
      if (effectiveOp === 'between') {
        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <ClinicalDatePicker
              value={r.value || null}
              onChange={iso => patch(i, { value: iso || '' })}
              placeholder="Başlangıç tarihi seçin"
              compact
            />
            <span style={{ fontSize: 11, color: 'var(--foreground-2)', fontWeight: 700, textAlign: 'center' }}>ile</span>
            <ClinicalDatePicker
              value={r.valueTo || null}
              onChange={iso => patch(i, { valueTo: iso || '' })}
              placeholder="Bitiş tarihi seçin"
              compact
            />
          </div>
        )
      }
      return (
        <ClinicalDatePicker
          value={r.value || null}
          onChange={iso => patch(i, { value: iso || '' })}
          placeholder="Karşılaştırılacak tarihi seçin"
          compact
        />
      )
    }

    if (effectiveOp === 'between') {
      return (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input type="number" step="any" value={r.value ?? ''} onChange={e => patch(i, { value: e.target.value })} placeholder="En az" style={inputStyle} />
          <span style={{ color: 'var(--foreground-2)', fontWeight: 700 }}>ile</span>
          <input type="number" step="any" value={r.valueTo ?? ''} onChange={e => patch(i, { valueTo: e.target.value })} placeholder="En çok" style={inputStyle} />
        </div>
      )
    }

    if (r.field === 'image.matchedTable' && dynamicTables.length > 0) {
      const tableNames = dynamicTables.map(t => t.name)
      if (effectiveOp === 'in') {
        return (
          <ChipListInput
            value={r.value || ''}
            onChange={v => patch(i, { value: v })}
            style={inputStyle}
            presetOptions={tableNames}
          />
        )
      }
      if (effectiveOp === 'equals' || effectiveOp === 'notEquals') {
        const currentVal = String(r.value ?? '')
        const hasCustomVal = currentVal.length > 0 && !tableNames.includes(currentVal)
        return (
          <select
            aria-label="Eşleşen veri tablosu"
            value={currentVal}
            onChange={e => patch(i, { value: e.target.value })}
            style={inputStyle}
          >
            <option value="">Veri tablosu seçin…</option>
            {tableNames.map(name => (
              <option key={name} value={name}>{name}</option>
            ))}
            {hasCustomVal && <option value={currentVal}>{currentVal}</option>}
          </select>
        )
      }
    }

    if (effectiveOp === 'in') {
      return (
        <ChipListInput
          value={r.value || ''}
          onChange={v => patch(i, { value: v })}
          style={inputStyle}
          presetOptions={optionLabels}
        />
      )
    }

    if ((kind === 'select' || kind === 'multiselect') && optionLabels.length > 0) {
      const currentVal = String(r.value ?? '')
      const hasCustomVal = currentVal.length > 0 && !optionLabels.includes(currentVal)
      return (
        <select
          value={currentVal}
          onChange={e => patch(i, { value: e.target.value })}
          style={inputStyle}
        >
          <option value="">Seçenek belirleyin…</option>
          {optionLabels.map(opt => (
            <option key={opt} value={opt}>{opt}</option>
          ))}
          {hasCustomVal && <option value={currentVal}>{currentVal}</option>}
        </select>
      )
    }

    const numeric = kind === 'number'
    const isCurrency = (resolvedMeta?.column.fieldType || r.sourceColumnType) === 'currency'
    const inputType = numeric ? 'number' : kind === 'phone' ? 'tel' : kind === 'email' ? 'email' : 'text'
    const sampleHint = resolvedMeta?.samples?.[0] ? `Örn: ${resolvedMeta.samples[0]}` : 'Aranacak metni girin'
    const placeholder = isCurrency
      ? 'Tutar girin (₺)'
      : numeric
      ? 'Sayısal değer girin'
      : kind === 'phone'
      ? 'Örn: 0532 123 45 67'
      : kind === 'email'
      ? 'Örn: musteri@ornek.com'
      : sampleHint
    return (
      <input
        type={inputType}
        step={numeric ? 'any' : undefined}
        value={r.value ?? ''}
        onChange={e => patch(i, { value: e.target.value })}
        placeholder={placeholder}
        style={inputStyle}
      />
    )
  }

  if (isIntent) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            padding: '8px 10px',
            borderRadius: 10,
            background: 'var(--card-inner)',
            border: '1px solid var(--input-border)',
            boxShadow: 'var(--pc-neo-subcard)',
          }}
        >
          <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--foreground-2)' }}>
            Eski niyet algılama adımı
          </span>
          <button
            type="button"
            onClick={() => {
              const targetTable =
                dynamicTables.find(t => (t.columns?.length || 0) > 0) ||
                dynamicTables[0] ||
                VIRTUAL_APPOINTMENT_TABLE
              setTableDraftByRule({ 0: targetTable.id })
              commit([buildRuleFromDynamicTableExists(targetTable)], 'AND')
            }}
            style={{
              padding: '5px 10px',
              borderRadius: 8,
              border: '1.5px solid #93c5fd',
              background: 'var(--pc-surface)',
              boxShadow: 'var(--pc-clay-btn)',
              color: 'var(--pc-tint-fg)',
              fontSize: 11,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            📊 Veri Tablosu Koşuluna Dönüştür
          </button>
        </div>
        <div style={{ padding: 12, borderRadius: 10, background: 'var(--flow-info-bg)', border: '1px solid var(--flow-info-border)' }}>
          <label style={{ fontSize: 11, color: 'var(--flow-info-text)', display: 'block', marginBottom: 6, fontWeight: 700 }}>
            🧠 Yapay zeka hangi isteği algılasın?
          </label>
          <textarea
            value={rules[0].value || ''}
            onChange={e => commit([{ field: 'user_intent', operator: 'intent', value: e.target.value }])}
            placeholder="Örn: Arayan kişi fiyat bilgisi soruyor veya yetkili biriyle görüşmek istediğini söylüyor."
            rows={3}
            style={{ ...inputStyle, resize: 'vertical' }}
          />
          <div style={{ fontSize: 10, color: 'var(--flow-info-text)', marginTop: 8, lineHeight: 1.4 }}>
            İstek algılanırsa <strong>✓ Evet</strong>, algılanmazsa <strong>✕ Hayır</strong> yoluna gidilir.
          </div>
        </div>
      </div>
    )
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {rules.map((r, i) => {
        const { ruleOperators, effectiveOp } = getRuleResolvedKindAndOps(r, i)

        return (
          <div key={i}>
            {i > 0 && (
              <div style={{ display: 'flex', justifyContent: 'center', margin: '2px 0 8px' }}>
                <button
                  type="button"
                  title="Tıklayarak ve / veya arasında değiştirin"
                  onClick={() => commit(rules, logic === 'AND' ? 'OR' : 'AND')}
                  style={{
                    padding: '3px 16px', borderRadius: 999, border: '1.5px solid #1d4ed8', cursor: 'pointer',
                    background: 'linear-gradient(180deg, #2563eb 0%, #1d4ed8 100%)', boxShadow: 'var(--pc-clay-primary)',
                    fontSize: 11, fontWeight: 800,
                  }}
                >
                  <span style={{ color: '#ffffff' }}>{LOGIC_LABELS[logic]}</span>
                </button>
              </div>
            )}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 12, borderRadius: 12, background: 'var(--card-inner)', border: '1px solid var(--input-border)', boxShadow: 'var(--pc-neo-subcard)' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--foreground-2)' }}>{i === 0 ? 'Eğer' : 'Koşul ' + (i + 1)}</span>
                {rules.length > 1 && (
                  <button
                    type="button"
                    onClick={() => {
                      setTableDraftByRule(prev => {
                        const nextMap: Record<number, string> = {}
                        Object.entries(prev).forEach(([k, v]) => {
                          const idx = Number(k)
                          if (idx < i) nextMap[idx] = v
                          else if (idx > i) nextMap[idx - 1] = v
                        })
                        return nextMap
                      })
                      commit(rules.filter((_, idx) => idx !== i))
                    }}
                    aria-label="Bu koşulu sil"
                    style={{ border: '1px solid var(--input-border)', background: 'var(--pc-surface)', boxShadow: 'var(--pc-clay-btn)', color: 'var(--danger)', borderRadius: 8, cursor: 'pointer', fontSize: 11, fontWeight: 700, padding: '2px 8px' }}
                  >
                    Sil
                  </button>
                )}
              </div>
              {renderField(r, i)}
              <div>
                <label style={{ fontSize: 10, fontWeight: 700, color: 'var(--foreground-2)', display: 'block', marginBottom: 3 }}>
                  Karşılaştırma Koşulu
                </label>
                <select
                  aria-label="Karşılaştırma Koşulu"
                  value={effectiveOp}
                  onChange={e => {
                    const nextOp = e.target.value
                    const clearValOps = ['isEmpty', 'notEmpty', 'existsInTable', 'notExistsInTable']
                    patch(i, {
                      operator: nextOp,
                      valueTo: nextOp === 'between' ? r.valueTo : undefined,
                      ...(clearValOps.includes(nextOp) ? { value: '' } : {}),
                    })
                  }}
                  style={inputStyle}
                >
                  {ruleOperators.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                  {effectiveOp === 'regex' && <option value="regex">desene uyuyorsa (eski)</option>}
                </select>
              </div>
              {renderValue(r, i)}
            </div>
          </div>
        )
      })}
      <button
        type="button"
        onClick={() => {
          const newIndex = rules.length
          const selectableTables = getSelectableFlowTables(dynamicTables, true, direction === 'whatsapp')
          const prevRule = rules[rules.length - 1]
          const targetTable =
            findSelectableFlowTable(prevRule?.sourceTableId || tableDraftByRule[rules.length - 1], dynamicTables) ||
            dynamicTables.find(t => (t.columns?.length || 0) > 0) ||
            selectableTables[0] ||
            VIRTUAL_APPOINTMENT_TABLE
          setTableDraftByRule(prev => ({ ...prev, [newIndex]: targetTable.id }))
          const usedCols = new Set(rules.map(x => x.sourceColumnId).filter(Boolean))
          const nextCol =
            targetTable.columns?.find(c => !usedCols.has(c.id)) ||
            (isVirtualWhatsAppImageTable(targetTable.id) ? targetTable.columns?.[0] : undefined)
          if (nextCol) {
            const built = buildRuleFromDynamicColumn(targetTable, nextCol.id, { field: '', operator: 'equals', value: '' })
            if (built) {
              commit([...rules, built])
              return
            }
          }
          commit([...rules, buildRuleFromDynamicTableExists(targetTable)])
        }}
        style={{ alignSelf: 'flex-start', padding: '6px 12px', borderRadius: 10, border: '1.5px solid #93c5fd', background: 'var(--pc-surface)', boxShadow: 'var(--pc-clay-btn)', color: 'var(--pc-tint-fg)', fontWeight: 700, fontSize: 12, cursor: 'pointer' }}
      >
        + Koşul ekle ({LOGIC_LABELS[logic]})
      </button>
      <div style={{ fontSize: 11, color: 'var(--foreground-2)', lineHeight: 1.5 }}>
        <strong>Yönlendirme:</strong> {describeCondition(data, fieldLabelMap)} <span style={{ color: '#15803d', fontWeight: 700 }}>✓ Evet</span> yoluna, aksi halde <span style={{ color: '#dc2626', fontWeight: 700 }}>✕ Hayır</span> yoluna gidilir.
      </div>
    </div>
  )
}

interface GeocodeSuggestion {
  title: string
  address: string
  lat: string
  lng: string
  locationUrl: string
}

function WhatsAppLocationAddressPicker({
  nodeData,
  updateSelectedNode,
  inputStyle,
}: {
  nodeData: Record<string, any>
  updateSelectedNode: (patch: Record<string, any>) => void
  inputStyle: Record<string, any>
}) {
  const [searchQuery, setSearchQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [suggestions, setSuggestions] = useState<GeocodeSuggestion[]>([])
  const [searchError, setSearchError] = useState('')
  const [savingClinicLoc, setSavingClinicLoc] = useState(false)
  const [saveNotice, setSaveNotice] = useState('')
  const loadedClinicLocRef = useRef(false)

  useEffect(() => {
    if (loadedClinicLocRef.current) return
    loadedClinicLocRef.current = true
    fetch('/api/admin/settings/whatsapp-location')
      .then(r => (r.ok ? r.json() : null))
      .then(saved => {
        if (!saved) return
        const patch: Record<string, any> = {}
        if (!nodeData.locationAddress && saved.address) patch.locationAddress = saved.address
        if (!nodeData.locationTitle && saved.title) patch.locationTitle = saved.title
        if (!nodeData.locationLat && saved.lat) patch.locationLat = saved.lat
        if (!nodeData.locationLng && saved.lng) patch.locationLng = saved.lng
        if (!nodeData.locationUrl && saved.locationUrl) patch.locationUrl = saved.locationUrl
        if (!nodeData.locationMessage && saved.locationMessage) patch.locationMessage = saved.locationMessage
        if (Object.keys(patch).length > 0) {
          updateSelectedNode(patch)
        }
      })
      .catch(() => {})
  }, [nodeData, updateSelectedNode])

  const persistClinicLocation = async (payload: {
    address: string
    title: string
    lat: string
    lng: string
    locationUrl: string
    locationMessage: string
  }) => {
    setSavingClinicLoc(true)
    setSaveNotice('')
    try {
      const res = await fetch('/api/admin/settings/whatsapp-location', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = await res.json().catch(() => null)
      if (res.ok && data) {
        if (data.locationUrl && data.locationUrl !== payload.locationUrl) {
          updateSelectedNode({ locationUrl: data.locationUrl })
        }
        setSaveNotice('İşletme konumu kaydedildi.')
        setTimeout(() => setSaveNotice(''), 3500)
      }
    } catch {
      // ignore
    } finally {
      setSavingClinicLoc(false)
    }
  }

  const handleAddressSearch = async () => {
    const q = searchQuery.trim()
    if (q.length < 2) {
      setSearchError('Lütfen aranacak mahalle, cadde, ilçe veya işletme adresini yazın.')
      return
    }
    setSearching(true)
    setSearchError('')
    setSuggestions([])
    try {
      const res = await fetch(`/api/admin/geocode?q=${encodeURIComponent(q)}`)
      const data = await res.json().catch(() => ({ results: [] }))
      let list: GeocodeSuggestion[] = Array.isArray(data?.results) ? data.results : []

      if (list.length === 0) {
        const fallbackRes = await fetch(
          `https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&limit=6&accept-language=tr&q=${encodeURIComponent(q)}`,
        )
        const raw = await fallbackRes.json().catch(() => [])
        if (Array.isArray(raw)) {
          list = raw.map((item: any) => {
            const lat = String(item.lat ?? '')
            const lng = String(item.lon ?? '')
            const displayName = String(item.display_name ?? '')
            const shortTitle = String(item.name || displayName.split(',')[0] || 'İşletme Konumu').trim()
            return {
              title: shortTitle,
              address: displayName,
              lat,
              lng,
              locationUrl:
                lat && lng
                  ? `https://www.google.com/maps?q=${encodeURIComponent(`${lat},${lng}`)}`
                  : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(displayName)}`,
            }
          })
        }
      }

      if (list.length === 0) {
        setSearchError('Eşleşen adres bulunamadı. İlçe veya cadde adını daha açık yazarak tekrar deneyin.')
      } else {
        setSuggestions(list)
      }
    } catch {
      setSearchError('Adres araması sırasında bağlantı hatası oluştu.')
    } finally {
      setSearching(false)
    }
  }

  const selectSuggestion = (item: GeocodeSuggestion) => {
    const nextTitle = (nodeData.locationTitle as string) || item.title || 'İşletme Konumu'
    const nextMsg =
      (nodeData.locationMessage as string) || '📍 İşletmemizin konumu ve açık adres bilgileri:'
    const patch = {
      locationTitle: nextTitle,
      locationAddress: item.address,
      locationLat: item.lat,
      locationLng: item.lng,
      locationUrl: item.locationUrl,
      locationMessage: nextMsg,
    }
    updateSelectedNode(patch)
    setSuggestions([])
    void persistClinicLocation({
      title: nextTitle,
      address: item.address,
      lat: item.lat,
      lng: item.lng,
      locationUrl: item.locationUrl,
      locationMessage: nextMsg,
    })
  }

  const latNum = Number(nodeData.locationLat)
  const lngNum = Number(nodeData.locationLng)
  const hasValidCoords =
    Boolean(nodeData.locationLat && nodeData.locationLng) &&
    Number.isFinite(latNum) &&
    Number.isFinite(lngNum)

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        padding: 12,
        background: 'var(--card-inner)',
        border: '1.5px solid var(--input-border)',
        borderRadius: 12,
        boxShadow: 'var(--pc-neo-subcard)',
      }}
    >
      <div
        style={{
          padding: '8px 10px',
          background: 'var(--flow-success-bg)',
          border: '1px solid #16a34a',
          borderRadius: 8,
          fontSize: 11,
          color: '#15803d',
          fontWeight: 700,
          lineHeight: 1.45,
        }}
      >
        📍 Arayan numaraya kayıtlı işletme konumu WhatsApp mesajı ve harita pini olarak gönderilir.
      </div>

      {/* Adresten Konum Arama */}
      <div>
        <label style={{ fontSize: 11, fontWeight: 800, color: 'var(--foreground)', display: 'block', marginBottom: 5 }}>
          🔍 Adresten Konum Ara ve Seç
        </label>
        <div style={{ display: 'flex', gap: 6 }}>
          <input
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') {
                e.preventDefault()
                void handleAddressSearch()
              }
            }}
            placeholder="Mahalle, cadde, bina no, ilçe / il yazın..."
            style={{ ...inputStyle, flex: 1 }}
          />
          <button
            type="button"
            disabled={searching}
            onClick={() => void handleAddressSearch()}
            style={{
              padding: '8px 12px',
              borderRadius: 8,
              border: '1.5px solid #1d4ed8',
              background: 'linear-gradient(180deg, #2563eb 0%, #1d4ed8 100%)',
              color: '#ffffff',
              fontWeight: 800,
              fontSize: 11,
              cursor: searching ? 'wait' : 'pointer',
              boxShadow: 'var(--pc-clay-primary)',
              whiteSpace: 'nowrap',
            }}
          >
            <span style={{ color: '#ffffff' }}>{searching ? 'Aranıyor...' : 'Adres Ara'}</span>
          </button>
        </div>
        {searchError && (
          <div style={{ fontSize: 11, color: '#dc2626', marginTop: 5, fontWeight: 600 }}>
            {searchError}
          </div>
        )}
      </div>

      {/* Arama Sonuçları Listesi */}
      {suggestions.length > 0 && (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            maxHeight: 210,
            overflowY: 'auto',
            padding: 8,
            background: 'var(--card-bg)',
            border: '1.5px solid var(--input-border)',
            borderRadius: 10,
          }}
        >
          <div style={{ fontSize: 10, fontWeight: 800, color: 'var(--foreground-2)' }}>
            Bulunan Adresler (Seçmek için tıklayın):
          </div>
          {suggestions.map((item, idx) => (
            <button
              key={`${item.lat}-${item.lng}-${idx}`}
              type="button"
              onClick={() => selectSuggestion(item)}
              style={{
                textAlign: 'left',
                padding: '8px 10px',
                borderRadius: 8,
                border: '1px solid var(--input-border)',
                background: 'var(--card-inner)',
                color: 'var(--foreground)',
                cursor: 'pointer',
                display: 'flex',
                flexDirection: 'column',
                gap: 3,
                boxShadow: 'var(--pc-clay-btn)',
              }}
            >
              <span style={{ fontSize: 11, fontWeight: 800, color: 'var(--foreground)' }}>
                📍 {item.title}
              </span>
              <span style={{ fontSize: 10, color: 'var(--foreground-2)', lineHeight: 1.35 }}>
                {item.address}
              </span>
            </button>
          ))}
        </div>
      )}

      {/* Seçilen Konum Detayları */}
      <div>
        <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--foreground-2)', display: 'block', marginBottom: 4 }}>
          Konum Başlığı / İşletme Adı
        </label>
        <input
          value={(nodeData.locationTitle as string) || ''}
          onChange={e => updateSelectedNode({ locationTitle: e.target.value })}
          placeholder="Örn: Aksatmaz İşletme Merkezi"
          style={inputStyle}
        />
      </div>

      <div>
        <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--foreground-2)', display: 'block', marginBottom: 4 }}>
          Açık Adres
        </label>
        <textarea
          rows={2}
          value={(nodeData.locationAddress as string) || ''}
          onChange={e => {
            const addr = e.target.value
            const nextPatch: Record<string, any> = { locationAddress: addr }
            if (!nodeData.locationLat && !nodeData.locationLng && addr.trim()) {
              nextPatch.locationUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(addr.trim())}`
            }
            updateSelectedNode(nextPatch)
          }}
          placeholder="Yukarıdan adres arayarak seçin veya açık adresi buraya yazın"
          style={{ ...inputStyle, resize: 'vertical' }}
        />
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
        <div>
          <label style={{ fontSize: 10, fontWeight: 700, color: 'var(--foreground-2)', display: 'block', marginBottom: 4 }}>
            Enlem (Koordinat)
          </label>
          <input
            value={(nodeData.locationLat as string) || ''}
            onChange={e => {
              const lat = e.target.value
              const lng = (nodeData.locationLng as string) || ''
              updateSelectedNode({
                locationLat: lat,
                ...(lat && lng ? { locationUrl: `https://www.google.com/maps?q=${encodeURIComponent(`${lat},${lng}`)}` } : {}),
              })
            }}
            placeholder="41.0082"
            style={inputStyle}
          />
        </div>
        <div>
          <label style={{ fontSize: 10, fontWeight: 700, color: 'var(--foreground-2)', display: 'block', marginBottom: 4 }}>
            Boylam (Koordinat)
          </label>
          <input
            value={(nodeData.locationLng as string) || ''}
            onChange={e => {
              const lng = e.target.value
              const lat = (nodeData.locationLat as string) || ''
              updateSelectedNode({
                locationLng: lng,
                ...(lat && lng ? { locationUrl: `https://www.google.com/maps?q=${encodeURIComponent(`${lat},${lng}`)}` } : {}),
              })
            }}
            placeholder="28.9784"
            style={inputStyle}
          />
        </div>
      </div>

      {hasValidCoords && (
        <div
          style={{
            borderRadius: 8,
            overflow: 'hidden',
            border: '1px solid var(--input-border)',
            background: 'var(--card-bg)',
          }}
        >
          <iframe
            title="Seçilen İşletme Konumu Harita Önizlemesi"
            width="100%"
            height="140"
            style={{ border: 0, display: 'block' }}
            loading="lazy"
            src={`https://www.openstreetmap.org/export/embed.html?bbox=${lngNum - 0.004}%2C${latNum - 0.0025}%2C${lngNum + 0.004}%2C${latNum + 0.0025}&layer=mapnik&marker=${latNum}%2C${lngNum}`}
          />
        </div>
      )}

      <div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
          <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--foreground-2)' }}>
            Harita Bağlantısı
          </label>
          {nodeData.locationUrl && (
            <a
              href={String(nodeData.locationUrl)}
              target="_blank"
              rel="noreferrer"
              style={{ fontSize: 10, fontWeight: 800, color: '#2563eb', textDecoration: 'none' }}
            >
              Haritada Aç ↗
            </a>
          )}
        </div>
        <input
          value={(nodeData.locationUrl as string) || ''}
          onChange={e => updateSelectedNode({ locationUrl: e.target.value })}
          placeholder="https://www.google.com/maps?q=..."
          style={inputStyle}
        />
      </div>

      <div>
        <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--foreground-2)', display: 'block', marginBottom: 4 }}>
          WhatsApp Konum Mesajı
        </label>
        <input
          value={(nodeData.locationMessage as string) || ''}
          onChange={e => updateSelectedNode({ locationMessage: e.target.value })}
          placeholder="📍 İşletmemizin konumu ve açık adres bilgileri:"
          style={inputStyle}
        />
      </div>

      <div>
        <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--foreground-2)', display: 'block', marginBottom: 4 }}>
          Global Tetikleyici İfadeler
        </label>
        <input
          value={(nodeData.triggerKeywords as string) || ''}
          onChange={e => updateSelectedNode({ triggerKeywords: e.target.value })}
          placeholder="konum, adres, yol tarifi, nasıl gelebilirim"
          style={inputStyle}
        />
      </div>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 2 }}>
        {saveNotice ? (
          <span style={{ fontSize: 11, fontWeight: 700, color: '#15803d' }}>✓ {saveNotice}</span>
        ) : (
          <span style={{ fontSize: 10, color: 'var(--foreground-2)' }}>
            Seçilen adres işletme konumu olarak kaydedilir.
          </span>
        )}
        <button
          type="button"
          disabled={savingClinicLoc}
          onClick={() =>
            void persistClinicLocation({
              title: String(nodeData.locationTitle || ''),
              address: String(nodeData.locationAddress || ''),
              lat: String(nodeData.locationLat || ''),
              lng: String(nodeData.locationLng || ''),
              locationUrl: String(nodeData.locationUrl || ''),
              locationMessage: String(
                nodeData.locationMessage || '📍 İşletmemizin konumu ve açık adres bilgileri:',
              ),
            })
          }
          style={{
            padding: '7px 12px',
            borderRadius: 8,
            border: '1.5px solid #1d4ed8',
            background: 'linear-gradient(180deg, #2563eb 0%, #1d4ed8 100%)',
            color: '#ffffff',
            fontWeight: 800,
            fontSize: 11,
            cursor: savingClinicLoc ? 'wait' : 'pointer',
            boxShadow: 'var(--pc-clay-primary)',
            whiteSpace: 'nowrap',
          }}
        >
          <span style={{ color: '#ffffff' }}>
            {savingClinicLoc ? 'Kaydediliyor...' : 'Konumu Kaydet'}
          </span>
        </button>
      </div>
    </div>
  )
}

function ConditionNode({ id, data, selected }: { id: string; data: ConditionData; selected?: boolean }) {
  const isSim = data._simStatus === 'active'
  const ruleCount = Array.isArray(data.rules) && data.rules.length > 1 ? data.rules.length : 1
  const legacyLabel = LEGACY_FIELD_LABELS[data.conditionField]?.label
  const glossaryField = (FIELD_LABELS as Record<string, string>)[data.conditionField]
  const isTableExists = isDynamicTableExistsField(data.conditionField, data.sourceColumnId)
  const dynamicTitle =
    isTableExists && data.sourceTableName
      ? formatDynamicTableExistsLabel(String(data.sourceTableName))
      : data.sourceTableName && data.sourceColumnName
      ? formatDynamicColumnDisplayLabel(String(data.sourceTableName), String(data.sourceColumnName))
      : ''
  const humanLabel = data.dynamicLookup
    ? data.label || 'Kayıt bulundu mu?'
    : ruleCount > 1
    ? `${ruleCount} koşul birlikte`
    : data.conditionField === 'user_intent'
    ? 'Arayan kişinin isteği'
    : dynamicTitle || data.conditionFieldLabel || data._fieldLabels?.[data.conditionField] || glossaryField || legacyLabel || data.conditionField || 'Koşul seçilmedi'
  const summaryText = useMemo(() => {
    if (data.dynamicLookup) return 'Aranan bilgi tabloda kayıtlıysa'
    if (!data.conditionField && !(Array.isArray(data.rules) && data.rules.length)) return 'Koşul seçilmedi'
    return `Eğer ${describeCondition(data, data._fieldLabels || {})}`
  }, [data])

  return (
    <div
      style={{
        position: 'relative',
        padding: '12px 14px 20px',
        borderRadius: 12,
        background: 'var(--flow-node-cond)',
        border: selected
          ? '2px solid #2563eb'
          : isSim
          ? '2px solid #16a34a'
          : data._issue?.level === 'error'
          ? '2px solid #dc2626'
          : '1.5px solid var(--flow-node-cond-border)',
        minWidth: 250,
        maxWidth: 274,
        boxShadow: selected
          ? '0 0 0 4px rgba(37,99,235,0.25), var(--pc-neo-card)'
          : isSim
          ? '0 0 0 4px rgba(22,163,74,0.35), var(--pc-neo-card)'
          : 'var(--pc-neo-card)',
        transition: 'box-shadow 0.15s ease, border-color 0.15s ease',
      }}
    >
      <NodeQuickActions
        id={id}
        selected={selected}
        issue={data._issue}
        simStatus={data._simStatus}
        canDuplicate
        canDelete
        onDuplicate={data._onDuplicate}
        onDelete={data._onDelete}
      />
      <NodeInfoBadge nodeId={id} summary={data._summary} />
      <Handle
        type="target"
        position={Position.Top}
        style={{ ...HANDLE_BASE_STYLE, background: 'var(--flow-node-cond-border)', top: -7 }}
      />
      <div style={{ fontSize: 11, fontWeight: 800, color: 'var(--flow-node-cond-text)', textAlign: 'center', marginBottom: 5 }}>
        🔀 {humanLabel}
      </div>
      <div
        style={{
          fontSize: 10,
          color: 'var(--foreground)',
          background: 'var(--card-bg)',
          border: '1px solid var(--input-border)',
          borderRadius: 6,
          padding: '4px 8px',
          textAlign: 'center',
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        }}
      >
        {summaryText}
      </div>

      {/* Aligned Branch Labels directly above 30% and 70% handles */}
      <div style={{ position: 'relative', height: 18, marginTop: 6 }}>
        <span
          style={{
            position: 'absolute',
            left: '30%',
            transform: 'translateX(-50%)',
            fontSize: 9,
            fontWeight: 800,
            padding: '1px 7px',
            borderRadius: 8,
            background: '#16a34a',
            color: '#ffffff',
          }}
        >
          <span style={{ color: '#ffffff' }}>✓ Evet</span>
        </span>
        <span
          style={{
            position: 'absolute',
            left: '70%',
            transform: 'translateX(-50%)',
            fontSize: 9,
            fontWeight: 800,
            padding: '1px 7px',
            borderRadius: 8,
            background: '#dc2626',
            color: '#ffffff',
          }}
        >
          <span style={{ color: '#ffffff' }}>✕ Hayır</span>
        </span>
      </div>

      <Handle
        type="source"
        position={Position.Bottom}
        id="true"
        style={{ ...HANDLE_BASE_STYLE, background: '#16a34a', left: '30%', bottom: -7 }}
      />
      <Handle
        type="source"
        position={Position.Bottom}
        id="false"
        style={{ ...HANDLE_BASE_STYLE, background: '#dc2626', left: '70%', bottom: -7 }}
      />
    </div>
  )
}

function ActionNode({ id, data, selected }: { id: string; data: ActionData; selected?: boolean }) {
  const displayLabel = data.action === 'webhook' ? '⛔ Desteklenmeyen adım' : (ACTION_LABELS[data.action] || data.label || '⚡ İşlem Seçilmedi')
  const isSim = data._simStatus === 'active'

  return (
    <div
      style={{
        position: 'relative',
        padding: '12px 16px',
        borderRadius: 12,
        background: 'var(--flow-node-action)',
        border: selected
          ? '2px solid #2563eb'
          : isSim
          ? '2px solid #16a34a'
          : data._issue?.level === 'error'
          ? '2px solid #dc2626'
          : '1.5px solid var(--flow-node-action-border)',
        minWidth: 230,
        maxWidth: 270,
        textAlign: 'center',
        boxShadow: selected
          ? '0 0 0 4px rgba(37,99,235,0.25), var(--pc-neo-card)'
          : isSim
          ? '0 0 0 4px rgba(22,163,74,0.35), var(--pc-neo-card)'
          : 'var(--pc-neo-card)',
        transition: 'box-shadow 0.15s ease, border-color 0.15s ease',
      }}
    >
      <NodeQuickActions
        id={id}
        selected={selected}
        issue={data._issue}
        simStatus={data._simStatus}
        canDuplicate={!isStandaloneLocationAction(data.action)}
        canDelete
        onDuplicate={data._onDuplicate}
        onDelete={data._onDelete}
      />
      <NodeInfoBadge nodeId={id} summary={data._summary} />
      {!isStandaloneLocationAction(data.action) && <Handle
        type="target"
        position={Position.Top}
        style={{ ...HANDLE_BASE_STYLE, background: 'var(--flow-node-action-border)', top: -7 }}
      />}
      <div style={{ fontSize: 11, fontWeight: 800, color: 'var(--flow-node-action-text)' }}>{displayLabel}</div>

      {isStandaloneLocationAction(data.action) && (
        <div
          style={{
            marginTop: 5,
            fontSize: 10,
            fontWeight: 700,
            color: 'var(--pc-tint-fg)',
            background: 'var(--pc-tint)',
            padding: '2px 8px',
            borderRadius: 999,
            border: '1px solid var(--pc-border)',
            boxShadow: 'var(--pc-clay-pale)',
          }}
        >
          {data.action === 'send_whatsapp_location'
            ? '📍 Bağımsız işlem · Harita konumu'
            : '📍 Bağımsız işlem · Onaylı WhatsApp'}
        </div>
      )}

      {data.action === 'save_record' && data.targetTableName && (
        <div style={{ marginTop: 5, fontSize: 10, color: 'var(--foreground)', background: 'var(--card-bg)', padding: '3px 8px', borderRadius: 6, border: '1px solid var(--input-border)' }}>
          📊 Tablo: <strong>{data.targetTableName}</strong>
        </div>
      )}
      {data.action === 'lookup_whatsapp_image' && (
        <div style={{ marginTop: 5, display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div style={{ fontSize: 10, color: 'var(--foreground)', background: 'var(--card-bg)', padding: '3px 8px', borderRadius: 6, border: '1px solid var(--input-border)' }}>
            📊 {data.targetTableName ? (
              <>Tablo: <strong>{data.targetTableName}</strong></>
            ) : (
              <strong>Tüm veri tabloları (Otomatik)</strong>
            )}
          </div>
          {Array.isArray(data.targetColumnNames) && data.targetColumnNames.length > 0 && (
            <div
              style={{
                fontSize: 9.5,
                fontWeight: 700,
                color: 'var(--pc-tint-fg)',
                background: 'var(--pc-tint)',
                padding: '2px 8px',
                borderRadius: 999,
                border: '1px solid var(--pc-border)',
                boxShadow: 'var(--pc-clay-pale)',
              }}
            >
              🔎 {data.targetColumnNames.join(', ')}
            </div>
          )}
        </div>
      )}
      {data.action === 'transfer_call' && (
        <div style={{ marginTop: 5, fontSize: 10, color: 'var(--foreground)', background: 'var(--card-bg)', padding: '3px 8px', borderRadius: 6, border: '1px solid var(--input-border)' }}>
          Hedef: <strong>{data.transferNumber || 'Belirtilmedi'}</strong> ({data.requireConfirmation !== false ? 'Onaylı' : 'Doğrudan'})
        </div>
      )}
      {data.action === 'webhook' && (
        <div style={{ marginTop: 6, fontSize: 10, fontWeight: 800, color: '#ffffff', background: '#dc2626', padding: '3px 8px', borderRadius: 6, border: '1px solid #b91c1c' }}>
          <span style={{ color: '#ffffff' }}>⛔ {LEGACY_WEBHOOK_MESSAGE}</span>
        </div>
      )}
      {data.triggerKeywords && (
        <div style={{ marginTop: 5, fontSize: 9, fontWeight: 700, color: '#15803d', background: 'var(--flow-success-bg)', padding: '2px 7px', borderRadius: 6, border: '1px solid #16a34a' }}>
          ⚡ Tetikleyici: {data.triggerKeywords}
        </div>
      )}

      {!isStandaloneLocationAction(data.action) && <Handle
        type="source"
        position={Position.Bottom}
        style={{ ...HANDLE_BASE_STYLE, background: 'var(--flow-node-action-border)', bottom: -7 }}
      />}
    </div>
  )
}

function EndNode({ id, data, selected }: { id: string; data: EndData; selected?: boolean }) {
  const isSim = data._simStatus === 'active'
  return (
    <div
      style={{
        position: 'relative',
        padding: '10px 20px',
        borderRadius: 24,
        background: 'var(--card-bg)',
        color: 'var(--foreground)',
        fontSize: 11,
        fontWeight: 700,
        textAlign: 'center',
        minWidth: 160,
        border: selected ? '2.5px solid #2563eb' : isSim ? '2.5px solid #16a34a' : '1.5px solid var(--input-border)',
        boxShadow: selected
          ? '0 0 0 4px rgba(37,99,235,0.25), var(--pc-neo-card)'
          : isSim
          ? '0 0 0 4px rgba(22,163,74,0.35), var(--pc-neo-card)'
          : 'var(--pc-neo-card)',
      }}
    >
      <NodeQuickActions
        id={id}
        selected={selected}
        issue={data._issue}
        simStatus={data._simStatus}
        canDelete={data._canDelete}
        onDelete={data._onDelete}
      />
      <NodeInfoBadge nodeId={id} summary={data._summary} />
      <Handle
        type="target"
        position={Position.Top}
        style={{ ...HANDLE_BASE_STYLE, background: '#64748b', top: -7 }}
      />
      <div>⏹️ {data.label || 'Görüşmeyi Bitir'}</div>
      {data.message && (
        <div style={{ fontSize: 9, color: 'var(--foreground-3)', marginTop: 2, maxWidth: 180, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          &ldquo;{data.message}&rdquo;
        </div>
      )}
    </div>
  )
}

const nodeTypes: NodeTypes = {
  startNode: StartNode,
  fieldNode: FieldNode,
  conditionNode: ConditionNode,
  actionNode: ActionNode,
  endNode: EndNode,
}

const FLOW_DIRECTION_LABELS: Record<'inbound' | 'outbound' | 'web' | 'whatsapp', string> = {
  inbound: 'Gelen Arama',
  outbound: 'Giden Arama',
  web: 'Web Asistanı',
  whatsapp: 'WhatsApp',
}

// ── Main Component ────────────────────────────────────────────────────────────
export default function FlowBuilder({
  direction = 'inbound',
  onDirtyChange,
}: {
  direction?: 'inbound' | 'outbound' | 'web' | 'whatsapp'
  onDirtyChange?: (dirty: boolean) => void
}) {
  const [nodes, setNodes, onNodesChange] = useNodesState([] as any)
  const [edges, setEdges, onEdgesChange] = useEdgesState([] as any)
  const [rfInstance, setRfInstance] = useState<ReactFlowInstance | null>(null)

  const [saving, setSaving] = useState(false)
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [isDirty, setIsDirty] = useState(false)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [toast, setToast] = useState<{ msg: string; type: 'success' | 'error' } | null>(null)

  const [phonebook, setPhonebook] = useState<Array<{ label: string; number: string }>>([])
  const [dynamicTables, setDynamicTables] = useState<DynamicTableDef[]>([])
  const [appointmentConfigs, setAppointmentConfigs] = useState<DynamicAppointmentConfigDef[]>([])
  const [moduleConfigs, setModuleConfigs] = useState<FlowModuleConfigHint[]>([])
  const [stockConfigs, setStockConfigs] = useState<FlowModuleConfigHint[]>([])
  const [relationTitlesByTableId, setRelationTitlesByTableId] = useState<Record<string, string[]>>({})
  const [dynamicTablesLoading, setDynamicTablesLoading] = useState(true)
  const [serverIssues, setServerIssues] = useState<FlowIssue[]>([])

  // Right Inspector Tabs: 'props' | 'simulator'
  const [rightTab, setRightTab] = useState<'props' | 'simulator'>('props')
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null)
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null)
  const [fieldTableDraftByNode, setFieldTableDraftByNode] = useState<Record<string, string>>({})
  const lastReboundSignatureRef = useRef<string>('')

  useEffect(() => {
    onDirtyChange?.(isDirty)
  }, [isDirty, onDirtyChange])

  // Undo / Redo History
  const historyRef = useRef<Array<{ nodes: Node[]; edges: Edge[] }>>([])
  const [historyIndex, setHistoryIndex] = useState(-1)
  const skipHistoryRef = useRef(false)

  // Interactive Flow Simulator State
  const [simActive, setSimActive] = useState(false)
  const [simLoading, setSimLoading] = useState(false)
  const [simAiPowered, setSimAiPowered] = useState(false)
  const [simCurrentNodeId, setSimCurrentNodeId] = useState<string | null>(null)
  const [simVisitedNodeIds, setSimVisitedNodeIds] = useState<string[]>([])
  const [simVisitedEdgeIds, setSimVisitedEdgeIds] = useState<string[]>([])
  const [simFields, setSimFields] = useState<Record<string, string>>({ kayitli: 'false' })
  const [simInput, setSimInput] = useState('')
  const [simImageInput, setSimImageInput] = useState('')
  const [simMode, setSimMode] = useState<'text' | 'voice'>('text')
  const [simGlobalPhrase, setSimGlobalPhrase] = useState('')
  const [simLog, setSimLog] = useState<Array<{ role: 'system' | 'ai' | 'user' | 'action'; text: string }>>([])

  const showToast = useCallback((msg: string, type: 'success' | 'error' = 'success') => {
    setToast({ msg, type })
    setTimeout(() => setToast(null), 3500)
  }, [])

  const pushHistory = useCallback((nextNodes: Node[], nextEdges: Edge[], markDirty = true) => {
    if (skipHistoryRef.current) return
    const cleanNodes = nextNodes.map(n => {
      const { _issue, _simStatus, _onDuplicate, _onDelete, _canDelete, _summary, _explain, _fieldLabels, ...restData } = (n.data || {}) as any
      return { ...n, data: restData }
    })
    const cleanEdges = nextEdges.map(e => {
      const { onSelectEdge: _fn, ...restData } = ((e.data || {}) as any)
      return { ...e, data: restData }
    })
    const snapshot = { nodes: structuredClone(cleanNodes), edges: structuredClone(cleanEdges) }
    const sliced = historyRef.current.slice(0, historyIndex + 1)
    sliced.push(snapshot)
    if (sliced.length > 30) sliced.shift()
    historyRef.current = sliced
    setHistoryIndex(sliced.length - 1)
    if (markDirty) setIsDirty(true)
  }, [historyIndex])

  const handleUndo = useCallback(() => {
    if (historyIndex <= 0) return
    skipHistoryRef.current = true
    const target = historyRef.current[historyIndex - 1]
    setNodes(structuredClone(target.nodes))
    setEdges(decorateEdges(structuredClone(target.edges), target.nodes))
    setHistoryIndex(historyIndex - 1)
    setIsDirty(true)
    setTimeout(() => { skipHistoryRef.current = false }, 50)
  }, [historyIndex, setNodes, setEdges])

  const handleRedo = useCallback(() => {
    if (historyIndex >= historyRef.current.length - 1) return
    skipHistoryRef.current = true
    const target = historyRef.current[historyIndex + 1]
    setNodes(structuredClone(target.nodes))
    setEdges(decorateEdges(structuredClone(target.edges), target.nodes))
    setHistoryIndex(historyIndex + 1)
    setIsDirty(true)
    setTimeout(() => { skipHistoryRef.current = false }, 50)
  }, [historyIndex, setNodes, setEdges])

  const loadDynamicTables = useCallback(() => {
    setDynamicTablesLoading(true)
    fetch('/api/dynamic-tables/schema', { credentials: 'include' })
      .then(r => (r.ok ? r.json() : null))
      .then(async data => {
        if (!Array.isArray(data?.tables)) return
        const fetchedTables: DynamicTableDef[] = data.tables
        setAppointmentConfigs(Array.isArray(data.appointmentConfigs) ? data.appointmentConfigs : [])
        setModuleConfigs(Array.isArray(data.moduleConfigs) ? data.moduleConfigs : [])
        setStockConfigs(Array.isArray(data.effectiveStockTables) ? data.effectiveStockTables : Array.isArray(data.moduleConfigs) ? data.moduleConfigs : [])

        const targetTableIds = Array.from(
          new Set(
            fetchedTables
              .flatMap(t => t.columns || [])
              .filter(c => c.fieldType === 'relation' && c.config?.targetTableId)
              .map(c => String(c.config!.targetTableId)),
          ),
        )
        if (targetTableIds.length === 0) {
          setRelationTitlesByTableId({})
          setDynamicTables(fetchedTables)
          return
        }

        const entries = await Promise.all(
          targetTableIds.map(async tblId => {
            try {
              const r = await fetch(`/api/dynamic-tables/tables/${encodeURIComponent(tblId)}/rows`, {
                credentials: 'include',
              })
              if (!r.ok) return [tblId, [] as string[]] as const
              const rows = await r.json()
              const titles = Array.isArray(rows)
                ? Array.from(
                    new Set(
                      rows
                        .map((row: any) => String(row?.displayTitle || '').trim())
                        .filter((title: string) => Boolean(title) && title !== 'İsimsiz Kayıt'),
                    ),
                  )
                : []
              return [tblId, titles] as const
            } catch {
              return [tblId, [] as string[]] as const
            }
          }),
        )
        setRelationTitlesByTableId(Object.fromEntries(entries))
        setDynamicTables(fetchedTables)
      })
      .catch(() => {})
      .finally(() => setDynamicTablesLoading(false))
  }, [])

  // Load phonebook & clinic dynamic tables
  useEffect(() => {
    loadDynamicTables()

    fetch('/api/admin/settings/transfer-phonebook')
      .then(r => r.json())
      .then(data => { if (Array.isArray(data)) setPhonebook(data) })
      .catch(() => {})
  }, [loadDynamicTables])

  // Load flow for current direction
  useEffect(() => {
    setLoaded(false)
    lastReboundSignatureRef.current = ''
    fetch(`/api/admin/flow?direction=${direction}`)
      .then(r => {
        if (!r.ok) {
          if (direction === 'whatsapp' && [409, 503].includes(r.status)) {
            window.dispatchEvent(new Event('clinic:whatsapp-status-changed'))
          }
          throw new Error('Akış yüklenemedi.')
        }
        return r.json()
      })
      .then(data => {
        let initialNodes: Node[] = []
        let initialEdges: Edge[] = []
        if (data.nodes?.length > 0) {
          const TYPE_MAP: Record<string, string> = {
            START: 'startNode',
            FIELD: 'fieldNode',
            CONDITION: 'conditionNode',
            ACTION: 'actionNode',
            END: 'endNode',
          }
          initialNodes = data.nodes.map((n: any) => ({
            ...n,
            type: TYPE_MAP[n.type] || n.type,
            data: {
              ...n.data,
              label: n.data.label || n.data.fieldName || n.data.action || n.type,
            },
          }))
          initialEdges = decorateEdges(data.edges || [], initialNodes)
        } else {
          initialNodes = [
            { id: 'start', type: 'startNode', position: { x: 240, y: 30 }, data: { label: 'Karşılama Mesajı' } },
            { id: 'end', type: 'endNode', position: { x: 260, y: 200 }, data: { label: 'Görüşmeyi Bitir' } },
          ]
          initialEdges = decorateEdges(
            [{ id: 'start-end', source: 'start', target: 'end' }],
            initialNodes
          )
        }
        setNodes(initialNodes)
        setEdges(initialEdges)
        historyRef.current = [{ nodes: structuredClone(initialNodes), edges: structuredClone(initialEdges) }]
        setHistoryIndex(0)
        setIsDirty(false)
        setLoaded(true)
      })
      .catch(() => setLoaded(true))
  }, [setNodes, setEdges, direction])

  // Live validation issues
  const liveIssues = useMemo(() => {
    const clientIssues = validateFlowClient(nodes, edges)
    return clientIssues.length > 0 ? clientIssues : serverIssues
  }, [nodes, edges, serverIssues])

  // Delete & Duplicate node callbacks
  const deleteNode = useCallback((nodeId: string) => {
    setNodes(nds => {
      const target = nds.find(n => n.id === nodeId)
      if (!target || target.type === 'startNode') return nds
      if (target.type === 'endNode' && nds.filter(n => n.type === 'endNode').length <= 1) return nds
      const nextNodes = nds.filter(n => n.id !== nodeId)
      setEdges(eds => {
        const nextEdges = eds.filter(e => e.source !== nodeId && e.target !== nodeId)
        pushHistory(nextNodes, nextEdges)
        return nextEdges
      })
      return nextNodes
    })
    if (selectedNodeId === nodeId) setSelectedNodeId(null)
  }, [setNodes, setEdges, selectedNodeId, pushHistory])

  const duplicateNode = useCallback((nodeId: string) => {
    setNodes(nds => {
      const orig = nds.find(n => n.id === nodeId)
      if (!orig || orig.type === 'startNode') return nds
      const { _issue, _simStatus, _onDuplicate, _onDelete, _canDelete, _summary, _explain, _fieldLabels, ...cleanData } = (orig.data || {}) as any
      const newId = `node_${Date.now()}`
      const copy: Node = {
        id: newId,
        type: orig.type,
        position: { x: orig.position.x + 40, y: orig.position.y + 50 },
        data: structuredClone(cleanData),
      }
      const nextNodes = [...nds, copy]
      pushHistory(nextNodes, edges)
      setSelectedNodeId(newId)
      setRightTab('props')
      return nextNodes
    })
  }, [setNodes, edges, pushHistory])

  // Enrich nodes with transient UI props (issues, simulation status, quick action handlers)
  const endNodeCount = useMemo(() => nodes.filter(n => n.type === 'endNode').length, [nodes])
  const simVisitedNodeSet = useMemo(() => new Set(simVisitedNodeIds), [simVisitedNodeIds])
  const simVisitedEdgeSet = useMemo(() => new Set(simVisitedEdgeIds), [simVisitedEdgeIds])

  const clinicProfile = useMemo(
    () => inferClinicDynamicProfile(dynamicTables, appointmentConfigs, moduleConfigs),
    [dynamicTables, appointmentConfigs, moduleConfigs],
  )
  const templateOptions = useMemo(
    () => getDynamicTemplateOptions(clinicProfile, dynamicTables, direction, stockConfigs),
    [clinicProfile, dynamicTables, direction, stockConfigs],
  )

  useEffect(() => {
    if (!loaded || dynamicTablesLoading || dynamicTables.length === 0 || nodes.length === 0) return
    const sig = `${direction}:${dynamicTables.map(t => `${t.id}:${t.columns?.length || 0}`).join(',')}`
    if (lastReboundSignatureRef.current === sig) return
    lastReboundSignatureRef.current = sig
    const rebound = rebindLegacyNodesToDynamicTables(nodes, dynamicTables, clinicProfile, relationTitlesByTableId)
    if (!rebound.changed) return
    skipHistoryRef.current = true
    const reboundEdges = decorateEdges(edges, rebound.nodes)
    setNodes(rebound.nodes)
    setEdges(reboundEdges)
    if (!isDirty) {
      historyRef.current = [{ nodes: structuredClone(rebound.nodes), edges: structuredClone(reboundEdges) }]
      setHistoryIndex(0)
      setIsDirty(false)
    }
    setTimeout(() => { skipHistoryRef.current = false }, 50)
  }, [loaded, dynamicTablesLoading, dynamicTables, direction, nodes, edges, clinicProfile, relationTitlesByTableId, isDirty, setNodes, setEdges])

  const fieldLabelMap = useMemo(
    () => buildFieldLabelMap(
      nodes,
      dynamicTables,
      Object.entries(LEGACY_FIELD_LABELS).map(([value, info]) => ({ value, label: info.label })),
    ),
    [nodes, dynamicTables],
  )
  const booleanFieldSet = useMemo(
    () => buildBooleanFieldSet(nodes, dynamicTables),
    [nodes, dynamicTables],
  )

  // Yol özetleri: yalnızca akışın yapısı veya tablo etiketleri değişince yeniden hesaplanır (tamamen yerel).
  const graphHash = useMemo(() => flowGraphHash(nodes, edges), [nodes, edges])
  const nodeSummaries = useMemo(
    () => summarizeFlow(nodes, edges, fieldLabelMap),
    [graphHash, fieldLabelMap], // eslint-disable-line react-hooks/exhaustive-deps
  )

  const displayNodes = useMemo(() => {
    return nodes.map(n => {
      const nodeIssue = liveIssues.find(i => i.nodeId === n.id && i.level === 'error') || liveIssues.find(i => i.nodeId === n.id)
      const simStatus = simActive
        ? simCurrentNodeId === n.id
          ? 'active'
          : simVisitedNodeSet.has(n.id)
          ? 'visited'
          : undefined
        : undefined
      return {
        ...n,
        selected: n.id === selectedNodeId,
        data: {
          ...n.data,
          _issue: nodeIssue,
          _simStatus: simStatus,
          _onDuplicate: duplicateNode,
          _onDelete: deleteNode,
          _canDelete: n.type !== 'startNode' && (n.type !== 'endNode' || endNodeCount > 1),
          _summary: nodeSummaries[n.id],
          _fieldLabels: fieldLabelMap,
        },
      }
    })
  }, [nodes, liveIssues, simActive, simCurrentNodeId, simVisitedNodeSet, selectedNodeId, duplicateNode, deleteNode, endNodeCount, nodeSummaries, fieldLabelMap])

  const handleSelectEdge = useCallback((edgeId: string) => {
    setSelectedEdgeId(edgeId)
    setSelectedNodeId(null)
    setRightTab('props')
  }, [])

  const updateSelectedEdge = useCallback(
    (patch: { flowMode?: FlowEdgeMode; strictMessage?: string; sourceHandle?: string; label?: string }) => {
      if (!selectedEdgeId) return
      setEdges(eds => {
        const updated = decorateEdges(
          eds.map(e => {
            if (e.id !== selectedEdgeId) return e
            const nextFlowMode = patch.flowMode ?? readEdgeFlowMode(e)
            const nextStrictMessage =
              patch.strictMessage !== undefined ? patch.strictMessage : readEdgeStrictMessage(e)
            return {
              ...e,
              ...(patch.sourceHandle !== undefined ? { sourceHandle: patch.sourceHandle } : {}),
              ...(patch.label !== undefined ? { label: patch.label } : {}),
              data: {
                ...(e.data || {}),
                flowMode: nextFlowMode,
                strictMessage: nextFlowMode === 'strict' ? nextStrictMessage : '',
              },
            }
          }),
          nodes,
        )
        pushHistory(nodes, updated)
        return updated
      })
    },
    [selectedEdgeId, setEdges, nodes, pushHistory],
  )

  const displayEdges = useMemo(() => {
    return decorateEdges(edges, nodes, simActive ? simVisitedEdgeSet : undefined, handleSelectEdge, selectedEdgeId)
  }, [edges, nodes, simActive, simVisitedEdgeSet, handleSelectEdge, selectedEdgeId])

  // Connect edges with automatic Evet/Hayır labels for ConditionNode
  const onConnect = useCallback((params: Connection) => {
    if (nodes.some(node => (node.id === params.source || node.id === params.target) && isStandaloneLocationAction(node.data.action))) return
    setEdges(eds => {
      // Replace existing outgoing edge on the same handle (or non-condition node) to prevent invalid multi-edges
      const filtered = eds.filter(e => {
        if (e.source !== params.source) return true
        return (e.sourceHandle || null) !== (params.sourceHandle || null)
      })
      const added = addEdge({ ...params, id: `e_${params.source}_${params.sourceHandle || 'out'}_${params.target}_${Date.now()}` }, filtered)
      const decorated = decorateEdges(added, nodes)
      pushHistory(nodes, decorated)
      return decorated
    })
  }, [setEdges, nodes, pushHistory])

  // Keyboard Delete / Backspace support (safe when not typing in inputs)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Delete' && e.key !== 'Backspace') return
      const activeEl = document.activeElement
      if (activeEl && (['INPUT', 'TEXTAREA', 'SELECT'].includes(activeEl.tagName) || (activeEl as HTMLElement).isContentEditable)) {
        return
      }
      if (selectedNodeId) {
        e.preventDefault()
        deleteNode(selectedNodeId)
      } else if (selectedEdgeId) {
        e.preventDefault()
        setEdges(eds => {
          const next = eds.filter(edge => edge.id !== selectedEdgeId)
          pushHistory(nodes, next)
          return next
        })
        setSelectedEdgeId(null)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [selectedNodeId, selectedEdgeId, deleteNode, setEdges, nodes, pushHistory])

  const autoLayout = useCallback(() => {
    setNodes(nds => {
      const layouted = layoutNodes(nds, edges)
      pushHistory(layouted, edges)
      return layouted
    })
    setTimeout(() => {
      rfInstance?.fitView({ padding: 0.18, duration: 350 })
    }, 60)
  }, [edges, setNodes, rfInstance, pushHistory])

  // Sample flows dynamically generated from clinic tables, appointments & modules
  const loadSampleFlow = (presetKey?: string) => {
    const selectedPreset = presetKey || direction
    const matchingOpt = templateOptions.find(o => o.id === selectedPreset)
    const labelText = matchingOpt?.label || `${clinicProfile.primaryTable?.name || clinicProfile.entitySingular} Dinamik Akış Şablonu`
    if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm(`${labelText} şablonunu yüklemek mevcut akışınızı değiştirecektir. Onaylıyor musunuz?`)) return

    let built: ReturnType<typeof buildDynamicSampleFlow>
    try {
      built = buildDynamicSampleFlow(selectedPreset, dynamicTables, clinicProfile, relationTitlesByTableId, stockConfigs)
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Şablon yüklenemedi.')
      return
    }
    const sampleNodes = built.nodes as Node[]
    const sampleEdges = decorateEdges(built.edges as Edge[], sampleNodes)

    const layouted = layoutNodes(sampleNodes, sampleEdges)
    setNodes(layouted)
    setEdges(sampleEdges)
    pushHistory(layouted, sampleEdges)
    setTimeout(() => rfInstance?.fitView({ padding: 0.18, duration: 350 }), 60)
    showToast(`✅ ${labelText} yüklendi`)
  }

  const saveFlow = async () => {
    if (saving) return
    setSaving(true)
    try {
      const serverNodes = nodes.map(n => {
        const { _issue, _simStatus, _onDuplicate, _onDelete, _canDelete, _summary, _explain, _fieldLabels, ...cleanData } = (n.data || {}) as any
        return {
          id: n.id,
          type: n.type === 'startNode' ? 'START' : n.type === 'fieldNode' ? 'FIELD' : n.type === 'conditionNode' ? 'CONDITION' : n.type === 'actionNode' ? 'ACTION' : 'END',
          position: n.position,
          data: cleanData,
        }
      })
      const cleanEdges = serializeEdgesForServer(edges)
      const response = await fetch(`/api/admin/flow?direction=${direction}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nodes: serverNodes, edges: cleanEdges }),
      })
      if (!response.ok) throw new Error('Kayıt başarısız')
      const result = await response.json()
      const issues: FlowIssue[] = Array.isArray(result.issues) ? result.issues : []
      setServerIssues(issues)
      setIsDirty(false)
      const errCount = issues.filter(i => i.level === 'error').length
      if (errCount > 0) {
        showToast(`⚠️ Akış kaydedildi ancak ${errCount} düzeltilmesi gereken adım var`, 'error')
      } else {
        showToast('✅ Konuşma akışı başarıyla kaydedildi')
      }
    } catch {
      showToast('❌ Akış kaydedilirken bir hata oluştu', 'error')
    }
    setSaving(false)
  }

  const handleClearFlow = async () => {
    if (saving) return
    const freshNodes: Node[] = [
      { id: 'start', type: 'startNode', position: { x: 240, y: 30 }, data: { label: 'Karşılama Mesajı' } },
      { id: 'end', type: 'endNode', position: { x: 260, y: 200 }, data: { label: 'Görüşmeyi Bitir' } },
    ]
    const freshEdges: Edge[] = decorateEdges(
      [{ id: 'start-end', source: 'start', target: 'end' }],
      freshNodes,
    )
    setNodes(freshNodes)
    setEdges(freshEdges)
    setSelectedNodeId(null)
    setSelectedEdgeId(null)
    setServerIssues([])
    setSimActive(false)
    setSimCurrentNodeId(null)
    setSimVisitedNodeIds([])
    setSimVisitedEdgeIds([])
    setSimLog([])

    setSaving(true)
    try {
      const serverNodes = [
        { id: 'start', type: 'START', position: { x: 240, y: 30 }, data: { label: 'Karşılama Mesajı' } },
        { id: 'end', type: 'END', position: { x: 260, y: 200 }, data: { label: 'Görüşmeyi Bitir' } },
      ]
      const cleanEdges = [{ id: 'start-end', source: 'start', target: 'end' }]
      const response = await fetch(`/api/admin/flow?direction=${direction}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nodes: serverNodes, edges: cleanEdges }),
      })
      if (!response.ok) throw new Error('Temizleme kaydedilemedi')
      const result = await response.json().catch(() => ({}))
      setServerIssues(Array.isArray(result.issues) ? result.issues : [])
      pushHistory(freshNodes, freshEdges, false)
      setIsDirty(false)
      setTimeout(() => rfInstance?.fitView({ padding: 0.18, duration: 350 }), 60)
      showToast('✅ Konuşma akışı temizlendi ve kaydedildi')
    } catch {
      pushHistory(freshNodes, freshEdges, true)
      showToast('⚠️ Akış tuvalde temizlendi ancak sunucuya kaydedilemedi', 'error')
    } finally {
      setSaving(false)
    }
  }

  const getCurrentGraphForAi = useCallback(() => {
    const serverNodes = nodes.map(n => {
      const { _issue, _simStatus, _onDuplicate, _onDelete, _canDelete, _summary, _explain, _fieldLabels, ...cleanData } = (n.data || {}) as any
      return {
        id: n.id,
        type:
          n.type === 'startNode'
            ? 'START'
            : n.type === 'fieldNode'
              ? 'FIELD'
              : n.type === 'conditionNode'
                ? 'CONDITION'
                : n.type === 'actionNode'
                  ? 'ACTION'
                  : 'END',
        position: n.position,
        data: cleanData,
      }
    })
    const cleanEdges = serializeEdgesForServer(edges)
    return { nodes: serverNodes, edges: cleanEdges }
  }, [nodes, edges])

  const applyAiGeneratedFlow = useCallback(
    (
      flowData: { nodes: any[]; edges: any[] },
      meta: { summary: string | null; issues?: FlowIssue[]; direction: 'inbound' | 'outbound' | 'web' | 'whatsapp' },
    ) => {
      if (meta.direction !== direction) return
      const TYPE_MAP: Record<string, string> = {
        START: 'startNode',
        FIELD: 'fieldNode',
        CONDITION: 'conditionNode',
        ACTION: 'actionNode',
        END: 'endNode',
      }
      const mappedNodes: Node[] = (flowData.nodes || []).map((n: any) => ({
        ...n,
        type: TYPE_MAP[n.type] || n.type,
        data: {
          ...n.data,
          label: n.data?.label || n.data?.fieldName || n.data?.action || n.type,
        },
      }))
      const mappedEdges: Edge[] = Array.isArray(flowData.edges) ? flowData.edges : []
      const layouted = layoutNodes(mappedNodes, mappedEdges)
      const decorated = decorateEdges(mappedEdges, layouted)
      setNodes(layouted)
      setEdges(decorated)
      setServerIssues(Array.isArray(meta.issues) ? meta.issues : [])
      setSelectedNodeId(null)
      setSelectedEdgeId(null)
      pushHistory(layouted, decorated, false)
      setIsDirty(false)
      setTimeout(() => rfInstance?.fitView({ padding: 0.18, duration: 350 }), 60)
    },
    [direction, setNodes, setEdges, pushHistory, rfInstance],
  )

  const addNode = (type: 'field' | 'condition' | 'action' | 'webLocation' | 'whatsappLocation' | 'end') => {
    const id = `node_${Date.now()}`
    const anchorNode = nodes.find(n => n.id === selectedNodeId) || nodes[nodes.length - 1]
    const baseX = anchorNode ? anchorNode.position.x : 220
    const baseY = anchorNode ? anchorNode.position.y + 135 : nodes.length * 95 + 40

    let newNode: Node
    if (type === 'field') {
      const usedFields = new Set(nodes.filter(n => n.type === 'fieldNode').map(n => (n.data as FieldData).fieldName))
      const tablesWithCols = getSelectableFlowTables(dynamicTables, true).filter(t => (t.columns?.length || 0) > 0)
      const orderedTables = clinicProfile.primaryTable
        ? [
            clinicProfile.primaryTable,
            ...tablesWithCols.filter(t => t.id !== clinicProfile.primaryTable?.id),
          ]
        : tablesWithCols
      let dynamicPatch: ReturnType<typeof mapDynamicColumnToFlowField> | null = null
      for (const tbl of orderedTables) {
        for (const col of tbl.columns || []) {
          const candidatePatch = mapDynamicColumnToFlowField(tbl, col, relationTitlesByTableId)
          if (!usedFields.has(candidatePatch.fieldName)) {
            dynamicPatch = candidatePatch
            break
          }
        }
        if (dynamicPatch) break
      }
      if (!dynamicPatch && orderedTables.length > 0 && orderedTables[0].columns?.[0]) {
        dynamicPatch = mapDynamicColumnToFlowField(orderedTables[0], orderedTables[0].columns[0], relationTitlesByTableId)
      }

      if (dynamicPatch) {
        newNode = {
          id,
          type: 'fieldNode',
          position: { x: baseX, y: baseY },
          data: {
            ...dynamicPatch,
            description: '',
            required: true,
          } as FieldData,
        }
      } else {
        newNode = {
          id,
          type: 'fieldNode',
          position: { x: baseX, y: baseY },
          data: {
            label: 'Yeni Bilgi Alanı',
            fieldName: '',
            description: '',
            required: true,
            fieldType: 'text',
          } as FieldData,
        }
      }
    } else if (type === 'condition') {
      const anchorFieldData = anchorNode?.type === 'fieldNode' ? (anchorNode.data as FieldData) : null
      if (anchorFieldData?.fieldName) {
        const anchorMeta = resolveDynamicColumnMeta(anchorFieldData.fieldName, dynamicTables, anchorFieldData, relationTitlesByTableId)
        const isBool = anchorFieldData.fieldType === 'boolean' || anchorFieldData.sourceColumnType === 'boolean'
        const isMulti =
          anchorFieldData.sourceColumnType === 'multiselect' ||
          (anchorFieldData.sourceColumnType === 'relation' && Boolean(anchorMeta?.column.config?.allowMultiple))
        const isEnum =
          anchorFieldData.fieldType === 'enum' ||
          anchorFieldData.sourceColumnType === 'select' ||
          anchorFieldData.sourceColumnType === 'relation'
        const isNum =
          anchorFieldData.fieldType === 'number' ||
          anchorFieldData.sourceColumnType === 'number' ||
          anchorFieldData.sourceColumnType === 'currency'
        const defaultOp = isBool
          ? 'equals'
          : isMulti
          ? 'contains'
          : isEnum
          ? 'equals'
          : isNum
          ? 'gte'
          : 'notEmpty'
        const candidateOpts = anchorMeta?.options?.length ? anchorMeta.options : (anchorFieldData.enumValues || [])
        const defaultVal = isBool
          ? 'true'
          : (isMulti || isEnum) && candidateOpts.length
          ? candidateOpts[0]
          : ''

        newNode = {
          id,
          type: 'conditionNode',
          position: { x: baseX, y: baseY },
          data: {
            label: anchorFieldData.label || 'Koşul',
            conditionField: anchorFieldData.fieldName,
            conditionFieldLabel: anchorFieldData.label,
            operator: defaultOp,
            conditionValue: defaultVal,
            sourceTableId: anchorFieldData.sourceTableId,
            sourceTableSlug: anchorFieldData.sourceTableSlug,
            sourceTableName: anchorFieldData.sourceTableName,
            sourceColumnId: anchorFieldData.sourceColumnId,
            sourceColumnSlug: anchorFieldData.sourceColumnSlug,
            sourceColumnName: anchorFieldData.sourceColumnName,
            sourceColumnType: anchorFieldData.sourceColumnType,
          } as ConditionData,
        }
      } else {
        const defaultTable = clinicProfile.primaryTable || dynamicTables[0] || VIRTUAL_APPOINTMENT_TABLE
        const condField = buildDynamicTableExistsKey(defaultTable.slug || defaultTable.name)
        const condFieldLabel = formatDynamicTableExistsLabel(defaultTable.name)
        const condColName = isVirtualAppointmentTable(defaultTable.id)
          ? 'Yaklaşan randevusu var mı?'
          : 'Bu tabloda kayıtlı mı?'
        newNode = {
          id,
          type: 'conditionNode',
          position: { x: baseX, y: baseY },
          data: {
            label: isVirtualAppointmentTable(defaultTable.id)
              ? 'Yaklaşan Randevusu Var mı?'
              : `${clinicProfile.entitySingular} Kayıtlı mı?`,
            conditionField: condField,
            conditionFieldLabel: condFieldLabel,
            operator: 'equals',
            conditionValue: 'true',
            sourceTableId: defaultTable.id,
            sourceTableSlug: defaultTable.slug,
            sourceTableName: defaultTable.name,
            sourceColumnId: DYNAMIC_TABLE_ROW_EXISTS_COL_ID,
            sourceColumnSlug: '__row_exists__',
            sourceColumnName: condColName,
            sourceColumnType: 'boolean',
          } as ConditionData,
        }
      }
    } else if (type === 'action' || type === 'webLocation' || type === 'whatsappLocation') {
      const defaultAction =
        type === 'webLocation'
          ? 'send_web_location'
          : type === 'whatsappLocation'
            ? 'send_whatsapp_location'
            : direction === 'outbound'
              ? 'save_patient_note'
              : direction === 'whatsapp'
                ? 'send_wa_message'
                : 'save_appointment_pending'
      newNode = {
        id,
        type: 'actionNode',
        position: { x: baseX, y: baseY },
        data: {
          label: ACTION_LABELS[defaultAction],
          action: defaultAction,
        } as ActionData,
      }
    } else {
      newNode = {
        id,
        type: 'endNode',
        position: { x: baseX, y: baseY },
        data: {
          label: 'Görüşmeyi Bitir',
        } as EndData,
      }
    }

    const nextNodes = [...nodes, newNode]
    let nextEdges = edges

    // Smart auto-connect if the selected node is a single-output node with no outgoing edge yet
    if (
      type !== 'webLocation' &&
      type !== 'whatsappLocation' &&
      selectedNodeId &&
      anchorNode && !isStandaloneLocationAction(anchorNode.data.action) &&
      ['startNode', 'fieldNode', 'actionNode'].includes(anchorNode.type || '') &&
      !edges.some(e => e.source === selectedNodeId)
    ) {
      nextEdges = decorateEdges(
        [...edges, { id: `e_${selectedNodeId}_${id}`, source: selectedNodeId, target: id }],
        nextNodes
      )
      setEdges(nextEdges)
    }

    setNodes(nextNodes)
    pushHistory(nextNodes, nextEdges)
    setSelectedNodeId(id)
    setSelectedEdgeId(null)
    setRightTab('props')
  }

  const updateSelectedNode = (updates: Record<string, any>) => {
    if (!selectedNodeId) return
    setNodes(nds => {
      const next = nds.map(n => {
        if (n.id !== selectedNodeId) return n
        const newData = { ...n.data, ...updates }
        if (n.type === 'fieldNode' && updates.fieldName !== undefined) {
          const safeName = String(updates.fieldName)
            .replace(/[ğĞ]/g, 'g')
            .replace(/[üÜ]/g, 'u')
            .replace(/[şŞ]/g, 's')
            .replace(/[ıİ]/g, 'i')
            .replace(/[öÖ]/g, 'o')
            .replace(/[çÇ]/g, 'c')
            .normalize('NFKD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase()
            .replace(/[^a-z0-9_]/g, '_')
          newData.fieldName = safeName
          if (updates.label === undefined) {
            newData.label = LEGACY_FIELD_LABELS[safeName]?.label || safeName || 'Bilgi Al'
          }
        }
        return { ...n, data: newData }
      })
      setIsDirty(true)
      return next
    })
  }

  // Canvas FieldNodes for ConditionNode selector (includes dynamic table metadata & options)
  const canvasFieldNodes = useMemo<CanvasFieldNodeRef[]>(() => {
    const seen = new Set<string>()
    const result: CanvasFieldNodeRef[] = []
    for (const n of nodes) {
      if (n.type !== 'fieldNode') continue
      const fd = (n.data || {}) as FieldData
      const fn = String(fd.fieldName || '').trim()
      if (!fn || seen.has(fn)) continue
      seen.add(fn)
      result.push({
        fieldName: fn,
        label: fd.label || fieldLabelMap[fn] || fn,
        fieldType: fd.fieldType,
        enumValues: fd.enumValues,
        sourceTableId: fd.sourceTableId,
        sourceTableSlug: fd.sourceTableSlug,
        sourceTableName: fd.sourceTableName,
        sourceColumnId: fd.sourceColumnId,
        sourceColumnSlug: fd.sourceColumnSlug,
        sourceColumnName: fd.sourceColumnName,
        sourceColumnType: fd.sourceColumnType,
      })
    }
    return result
  }, [nodes, fieldLabelMap])

  // Custom field names present in the canvas (excluding dynamic table columns)
  const customCanvasFieldNames = useMemo(() => {
    const names = nodes
      .filter(n => n.type === 'fieldNode')
      .map(n => (n.data || {}) as FieldData)
      .filter(fd => {
        const name = String(fd.fieldName || '').trim()
        if (!name) return false
        if (fd.sourceTableId || resolveDynamicColumnMeta(name, getSelectableFlowTables(dynamicTables, true), fd)) return false
        return true
      })
      .map(fd => String(fd.fieldName).trim())
    return [...new Set(names)]
  }, [nodes, dynamicTables])

  // ── Interactive Flow Simulator Logic ────────────────────────────────────────
  const stepSimulationFrom = useCallback((nodeId: string, currentFields: Record<string, string>, visitedNodes: string[], visitedEdges: string[]) => {
    const nodeMap = new Map(nodes.map(n => [n.id, n]))
    let currId: string | undefined = nodeId
    const nextVisitedNodes = [...visitedNodes]
    const nextVisitedEdges = [...visitedEdges]
    const newLogs: Array<{ role: 'system' | 'ai' | 'user' | 'action'; text: string }> = []

    for (let guard = 0; guard < nodes.length + 3; guard++) {
      if (!currId) break
      const node = nodeMap.get(currId)
      if (!node) break
      if (!nextVisitedNodes.includes(node.id)) nextVisitedNodes.push(node.id)
      const d = (node.data || {}) as Record<string, any>

      if (node.type === 'startNode') {
        newLogs.push({ role: 'ai', text: `▶ [${d.label || 'Karşılama'}]: Merhaba, hoş geldiniz. Size nasıl yardımcı olabilirim?` })
        const outEdge = edges.find(e => e.source === node.id)
        if (!outEdge) {
          newLogs.push({ role: 'system', text: '⚠️ Karşılama adımından sonra bağlı bir adım yok.' })
          break
        }
        nextVisitedEdges.push(outEdge.id)
        currId = outEdge.target
        continue
      }

      if (node.type === 'fieldNode') {
        const fieldName = String(d.fieldName || '')
        const readableLabel = fieldLabelMap[fieldName] || String(d.label || fieldName || 'Bilgi')
        const existingVal = currentFields[fieldName]
        if (!existingVal) {
          newLogs.push({ role: 'ai', text: `🤖 AI Sorusu (${readableLabel}): "${d.description || `${readableLabel} bilgisini paylaşır mısınız?`}"` })
          setSimCurrentNodeId(node.id)
          setSimVisitedNodeIds(nextVisitedNodes)
          setSimVisitedEdgeIds(nextVisitedEdges)
          setSimLog(prev => [...prev, ...newLogs])
          return
        }
        const outEdge = edges.find(e => e.source === node.id)
        if (!outEdge) {
          setSimCurrentNodeId(node.id)
          break
        }
        nextVisitedEdges.push(outEdge.id)
        currId = outEdge.target
        continue
      }

      if (node.type === 'conditionNode') {
        const field = String(d.conditionField || '')
        const expected = String(d.conditionValue || '').trim()
        if (d.stockLookup || d.dynamicLookup) {
          newLogs.push({ role: 'system', text: 'Stok sorgulaması test edilemiyor. Sunucu bağlantısını kontrol edin.' })
          setSimCurrentNodeId(node.id)
          setSimVisitedNodeIds(nextVisitedNodes)
          setSimVisitedEdgeIds(nextVisitedEdges)
          setSimLog(prev => [...prev, ...newLogs])
          return
        }

        // If user_intent and not yet answered, pause at condition node so user can pick Evet/Hayır or type phrase
        if ((field === 'user_intent' || d.operator === 'intent') && currentFields['user_intent'] === undefined) {
          newLogs.push({ role: 'system', text: `🔀 Niyet Kontrolü: "${expected}" — Aşağıdan Evet veya Hayır dalını seçerek test edin.` })
          setSimCurrentNodeId(node.id)
          setSimVisitedNodeIds(nextVisitedNodes)
          setSimVisitedEdgeIds(nextVisitedEdges)
          setSimLog(prev => [...prev, ...newLogs])
          return
        }

        const matched = evaluateLocalConditionNode(d, currentFields)
        const condSummary = describeCondition(d, fieldLabelMap)
        const branchHandle = matched ? 'true' : 'false'
        newLogs.push({
          role: 'system',
          text: `🔀 Koşul (${condSummary}) → ${matched ? '✅ EVET (Yeşil Yol)' : '❌ HAYIR (Kırmızı Yol)'} seçildi.`,
        })
        const outEdge = edges.find(e => e.source === node.id && e.sourceHandle === branchHandle)
        if (!outEdge) {
          newLogs.push({ role: 'system', text: `⚠️ Koşulun "${matched ? 'Evet' : 'Hayır'}" çıkışı hiçbir adıma bağlı değil!` })
          setSimCurrentNodeId(node.id)
          break
        }
        nextVisitedEdges.push(outEdge.id)
        currId = outEdge.target
        continue
      }

      if (node.type === 'actionNode') {
        const actionTitle = ACTION_LABELS[d.action] || d.label || d.action
        newLogs.push({
          role: 'action',
          text: `⚡ İŞLEM ÇALIŞTIRILDI: ${actionTitle}`,
        })
        const outEdge = edges.find(e => e.source === node.id)
        if (!outEdge) {
          setSimCurrentNodeId(node.id)
          break
        }
        nextVisitedEdges.push(outEdge.id)
        currId = outEdge.target
        continue
      }

      if (node.type === 'endNode') {
        newLogs.push({
          role: 'ai',
          text: `⏹️ [${d.label || 'Görüşme Tamamlandı'}]: ${d.message || 'Görüşme nazikçe sonlandırıldı.'}`,
        })
        setSimCurrentNodeId(node.id)
        break
      }
    }

    setSimVisitedNodeIds(nextVisitedNodes)
    setSimVisitedEdgeIds(nextVisitedEdges)
    setSimLog(prev => [...prev, ...newLogs])
  }, [nodes, edges, fieldLabelMap])

  const callBackendAiSimulation = useCallback(async (params: {
    targetNodeId: string | null
    currentFields: Record<string, string>
    visitedNodes: string[]
    visitedEdges: string[]
    userMessage?: string
    simulatedImageText?: string
    manualBranch?: 'true' | 'false'
    priorLogs?: Array<{ role: 'system' | 'ai' | 'user' | 'action'; text: string }>
  }) => {
    setSimLoading(true)
    try {
      const serverNodes = nodes.map(n => {
        const { _issue, _simStatus, _onDuplicate, _onDelete, _canDelete, _summary, _explain, _fieldLabels, ...cleanData } = (n.data || {}) as any
        return {
          id: n.id,
          type: n.type === 'startNode' ? 'START' : n.type === 'fieldNode' ? 'FIELD' : n.type === 'conditionNode' ? 'CONDITION' : n.type === 'actionNode' ? 'ACTION' : 'END',
          position: n.position,
          data: cleanData,
        }
      })
      const cleanEdges = serializeEdgesForServer(edges)
      const historyForAi = (params.priorLogs || simLog)
        .filter(item => item.role === 'ai' || item.role === 'user')
        .map(item => ({
          role: item.role === 'ai' ? ('model' as const) : ('user' as const),
          text: item.text.replace(/^(🤖 AI[^:]*:|👤 (?:Hasta|Müşteri)[^:]*:|▶[^:]*:)\s*/i, ''),
        }))

      const res = await fetch('/api/admin/flow/simulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          direction,
          nodes: serverNodes,
          edges: cleanEdges,
          currentNodeId: params.targetNodeId,
          fields: params.currentFields,
          visitedNodeIds: params.visitedNodes,
          visitedEdgeIds: params.visitedEdges,
          history: historyForAi,
          userMessage: params.userMessage,
          ...(params.simulatedImageText ? { simulatedImageText: params.simulatedImageText } : {}),
          manualBranch: params.manualBranch,
        }),
      })
      if (!res.ok) throw new Error('Simülasyon yanıtı alınamadı')
      const data = await res.json()
      setSimAiPowered(Boolean(data.aiPowered))
      if (data.fields) setSimFields(data.fields)
      setSimCurrentNodeId(data.currentNodeId ?? null)
      if (Array.isArray(data.visitedNodeIds)) setSimVisitedNodeIds(data.visitedNodeIds)
      if (Array.isArray(data.visitedEdgeIds)) setSimVisitedEdgeIds(data.visitedEdgeIds)

      const extraLogs: Array<{ role: 'system' | 'ai' | 'user' | 'action'; text: string }> = []
      if (data.extractedFields && Object.keys(data.extractedFields).length > 0) {
        const pairs = Object.entries(data.extractedFields)
          .filter(([k]) => !k.startsWith('_'))
          .map(([k, v]) => `${fieldLabelMap[k] || k}="${v}"`)
          .join(', ')
        if (pairs) {
          extraLogs.push({ role: 'system', text: `🧠 AI Alan Çıkarımı: ${pairs}` })
        }
      }
      if (Array.isArray(data.usedKnowledgeTitles) && data.usedKnowledgeTitles.length > 0) {
        extraLogs.push({ role: 'system', text: `📚 Bilgi Bankası (RAG) Kullanıldı: ${data.usedKnowledgeTitles.join(', ')}` })
      }
      if (Array.isArray(data.logs)) {
        extraLogs.push(...data.logs)
      }
      setSimLog(prev => [...prev, ...extraLogs])
    } catch {
      // Offline / local fallback
      if (params.targetNodeId) {
        stepSimulationFrom(params.targetNodeId, params.currentFields, params.visitedNodes, params.visitedEdges)
      }
    } finally {
      setSimLoading(false)
    }
  }, [nodes, edges, direction, simLog, stepSimulationFrom, fieldLabelMap])

  const primaryExistsKey = clinicProfile.primaryTable
    ? buildDynamicTableExistsKey(clinicProfile.primaryTable.slug || clinicProfile.primaryTable.name)
    : ''

  const startSimulation = useCallback((initialRegistered?: string) => {
    const start = nodes.find(n => n.type === 'startNode')
    if (!start) {
      showToast('Başlangıç (Karşılama) düğümü bulunamadı', 'error')
      return
    }
    const regVal = initialRegistered ?? simFields.kayitli ?? 'false'
    const initFields: Record<string, string> = {
      kayitli: regVal,
      ...(primaryExistsKey ? { [primaryExistsKey]: regVal } : {}),
    }
    const initLog = [{ role: 'system' as const, text: `🧪 Test başlatıldı (Kayıtlı ${clinicProfile.entityLower} mı: ${regVal === 'true' ? 'Evet' : 'Hayır'})` }]
    setSimActive(true)
    setSimFields(initFields)
    setSimInput('')
    setSimVisitedNodeIds([start.id])
    setSimVisitedEdgeIds([])
    setSimLog(initLog)
    setRightTab('simulator')
    void callBackendAiSimulation({
      targetNodeId: start.id,
      currentFields: initFields,
      visitedNodes: [start.id],
      visitedEdges: [],
      priorLogs: initLog,
    })
  }, [nodes, simFields.kayitli, primaryExistsKey, clinicProfile.entityLower, showToast, callBackendAiSimulation])

  const submitSimulationField = (valueToSubmit?: string) => {
    const val = (valueToSubmit ?? simInput).trim()
    if (!val || simLoading) return
    setSimInput('')
    const userLogItem = { role: 'user' as const, text: `👤 ${clinicProfile.entitySingular}: "${val}"` }
    const nextLogs = [...simLog, userLogItem]
    setSimLog(nextLogs)
    void callBackendAiSimulation({
      targetNodeId: simCurrentNodeId,
      currentFields: simFields,
      visitedNodes: simVisitedNodeIds,
      visitedEdges: simVisitedEdgeIds,
      userMessage: val,
      priorLogs: nextLogs,
    })
  }

  const submitSimulatedImage = () => {
    const val = simImageInput.trim()
    if (!val || simLoading) return
    setSimImageInput('')
    const userLogItem = { role: 'user' as const, text: `📷 Görsel Gönderildi (Simülasyon): "${val}"` }
    const nextLogs = [...simLog, userLogItem]
    setSimLog(nextLogs)
    void callBackendAiSimulation({
      targetNodeId: simCurrentNodeId,
      currentFields: simFields,
      visitedNodes: simVisitedNodeIds,
      visitedEdges: simVisitedEdgeIds,
      userMessage: '📷 Görsel',
      simulatedImageText: val,
      priorLogs: nextLogs,
    })
  }

  const chooseConditionBranchInSim = (branch: 'true' | 'false') => {
    if (simLoading) return
    const currentNode = nodes.find(n => n.id === simCurrentNodeId)
    if (!currentNode || currentNode.type !== 'conditionNode') return
    const nextLogs = [
      ...simLog,
      { role: 'user' as const, text: `👤 Test Seçimi: ${branch === 'true' ? '✅ Evet (Niyet Eşleşti)' : '❌ Hayır (Eşleşmedi)'}` },
    ]
    setSimLog(nextLogs)
    void callBackendAiSimulation({
      targetNodeId: currentNode.id,
      currentFields: simFields,
      visitedNodes: simVisitedNodeIds,
      visitedEdges: simVisitedEdgeIds,
      manualBranch: branch,
      priorLogs: nextLogs,
    })
  }

  const triggerGlobalKeywordInSim = () => {
    const phrase = simGlobalPhrase.trim()
    if (!phrase || simLoading) return
    setSimGlobalPhrase('')
    setSimActive(true)
    const nextLogs = [...simLog, { role: 'user' as const, text: `👤 ${clinicProfile.entitySingular} (Ara Söz): "${phrase}"` }]
    setSimLog(nextLogs)
    void callBackendAiSimulation({
      targetNodeId: simCurrentNodeId || nodes.find(n => n.type === 'startNode')?.id || null,
      currentFields: simFields,
      visitedNodes: simVisitedNodeIds,
      visitedEdges: simVisitedEdgeIds,
      userMessage: phrase,
      priorLogs: nextLogs,
    })
  }

  if (!loaded) {
    return <div style={{ padding: 28, color: 'var(--foreground-3)', textAlign: 'center', fontWeight: 600 }}>⏳ Akış diyagramı yükleniyor...</div>
  }

  const inputStyle: React.CSSProperties = {
    width: '100%',
    boxSizing: 'border-box',
    padding: '8px 11px',
    background: 'var(--input-bg)',
    border: '1px solid var(--input-border)',
    borderRadius: 8,
    color: 'var(--foreground)',
    fontSize: 12,
    outline: 'none',
    boxShadow: 'var(--pc-neo-inset)',
  }

  const selectedNode = nodes.find(n => n.id === selectedNodeId)
  const selectedSimNode = nodes.find(n => n.id === simCurrentNodeId)
  const errorCount = liveIssues.filter(i => i.level === 'error').length
  const warningCount = liveIssues.filter(i => i.level === 'warning').length

  const containerStyle: React.CSSProperties = isFullscreen
    ? {
        position: 'fixed',
        inset: 0,
        zIndex: 1500,
        background: 'var(--card-bg)',
        padding: 16,
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
        overflow: 'hidden',
      }
    : {
        display: 'flex',
        flexDirection: 'column',
        gap: 14,
      }

  return (
    <div style={containerStyle}>
      {/* Toast Notification */}
      {toast && (
        <div
          style={{
            position: 'fixed',
            top: 24,
            right: 24,
            zIndex: 2200,
            background: 'var(--card-bg)',
            border: `1.5px solid ${toast.type === 'success' ? '#16a34a' : '#dc2626'}`,
            color: toast.type === 'success' ? '#15803d' : '#dc2626',
            borderRadius: 10,
            padding: '10px 16px',
            fontSize: '0.84rem',
            fontWeight: 700,
            boxShadow: 'var(--pc-modal-shadow)',
          }}
        >
          {toast.msg}
        </div>
      )}

      {/* Top Toolbar */}
      <div
        style={{
          position: 'relative',
          zIndex: 25,
          background: 'var(--card-inner)',
          border: '1px solid var(--input-border)',
          borderRadius: 12,
          padding: '10px 14px',
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          flexWrap: 'wrap',
          boxShadow: 'var(--pc-neo-subcard)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontSize: 13, fontWeight: 800, color: 'var(--foreground)' }}>🔀 Akış Tasarımcısı</span>
          <span
            style={{
              fontSize: 11,
              fontWeight: 700,
              padding: '3px 9px',
              borderRadius: 12,
              background: 'var(--pc-tint)',
              border: '1px solid var(--pc-border)',
              color: 'var(--pc-tint-fg)',
              boxShadow: 'var(--pc-clay-pale)',
            }}
          >
            {direction === 'inbound'
              ? '📞 Santral (Gelen Arama)'
              : direction === 'outbound'
              ? '📤 Santral (Giden Arama)'
              : direction === 'web'
              ? '🌐 Web Tarayıcı (Paralel)'
              : '💬 WhatsApp Kanalı'}
          </span>
          {/* Validation Status Pill */}
          <span
            style={{
              fontSize: 11,
              fontWeight: 700,
              padding: '3px 9px',
              borderRadius: 12,
              background: errorCount > 0 ? 'var(--flow-danger-bg)' : 'var(--flow-success-bg)',
              border: `1px solid ${errorCount > 0 ? '#dc2626' : '#16a34a'}`,
              color: errorCount > 0 ? '#dc2626' : '#15803d',
            }}
          >
            {errorCount > 0 ? `✕ ${errorCount} Hata` : warningCount > 0 ? `⚠ ${warningCount} Uyarı` : '✓ Akış Geçerli'}
          </span>
          {isDirty && (
            <span
              style={{
                fontSize: 10,
                fontWeight: 700,
                padding: '2px 8px',
                borderRadius: 10,
                background: 'var(--flow-info-bg)',
                border: '1px solid var(--flow-info-border)',
                color: 'var(--flow-info-text)',
              }}
            >
              ● Kaydedilmemiş değişiklik
            </span>
          )}
        </div>

        <div style={{ flex: 1 }} />

        {/* Undo / Redo */}
        <div style={{ display: 'flex', gap: 4 }}>
          <button
            type="button"
            onClick={handleUndo}
            disabled={historyIndex <= 0}
            title="Geri Al"
            style={{
              padding: '6px 10px',
              borderRadius: 8,
              background: 'var(--card-bg)',
              border: '1px solid var(--input-border)',
              color: 'var(--foreground)',
              fontSize: 11,
              fontWeight: 700,
              cursor: historyIndex <= 0 ? 'not-allowed' : 'pointer',
              opacity: historyIndex <= 0 ? 0.45 : 1,
              boxShadow: 'var(--pc-clay-btn)',
            }}
          >
            ↩ Geri
          </button>
          <button
            type="button"
            onClick={handleRedo}
            disabled={historyIndex >= historyRef.current.length - 1}
            title="İleri Al"
            style={{
              padding: '6px 10px',
              borderRadius: 8,
              background: 'var(--card-bg)',
              border: '1px solid var(--input-border)',
              color: 'var(--foreground)',
              fontSize: 11,
              fontWeight: 700,
              cursor: historyIndex >= historyRef.current.length - 1 ? 'not-allowed' : 'pointer',
              opacity: historyIndex >= historyRef.current.length - 1 ? 0.45 : 1,
              boxShadow: 'var(--pc-clay-btn)',
            }}
          >
            ↪ İleri
          </button>
        </div>

        <button
          type="button"
          onClick={autoLayout}
          style={{
            padding: '6px 12px',
            borderRadius: 8,
            background: 'var(--card-bg)',
            border: '1px solid var(--flow-node-field-border)',
            color: 'var(--flow-node-field-text)',
            fontSize: 11,
            fontWeight: 700,
            cursor: 'pointer',
            boxShadow: 'var(--pc-clay-btn)',
          }}
        >
          📐 Otomatik Hizala
        </button>

        <select
          aria-label="Hazır şablon yükle"
          value=""
          onChange={e => {
            if (e.target.value) loadSampleFlow(e.target.value)
          }}
          style={{
            ...inputStyle,
            width: 'auto',
            padding: '6px 11px',
            fontSize: 11,
            fontWeight: 700,
            cursor: 'pointer',
            background: 'var(--card-bg)',
            boxShadow: 'var(--pc-clay-btn)',
          }}
        >
          <option value="">🌟 Hazır Şablon Yükle…</option>
          {templateOptions.map(opt => (
            <option key={opt.id} value={opt.id}>
              {opt.label}
            </option>
          ))}
        </select>

        <button
          type="button"
          onClick={() => setClearConfirmOpen(true)}
          disabled={saving}
          title="Bu kanaldaki akışı başlangıç durumuna temizle"
          className="keep-danger"
          style={{
            padding: '6px 11px',
            borderRadius: 8,
            background: 'var(--flow-danger-bg)',
            border: '1px solid var(--danger)',
            color: 'var(--danger)',
            fontSize: 11,
            fontWeight: 700,
            cursor: saving ? 'wait' : 'pointer',
            boxShadow: 'var(--pc-clay-btn)',
            opacity: saving ? 0.65 : 1,
          }}
        >
          🗑️ Temizle
        </button>

        <button
          type="button"
          onClick={() => setIsFullscreen(f => !f)}
          style={{
            padding: '6px 11px',
            borderRadius: 8,
            background: 'var(--card-bg)',
            border: '1px solid var(--input-border)',
            color: 'var(--foreground)',
            fontSize: 11,
            fontWeight: 700,
            cursor: 'pointer',
            boxShadow: 'var(--pc-clay-btn)',
          }}
        >
          {isFullscreen ? '✕ Küçült' : '⛶ Tam Ekran'}
        </button>

        <button
          type="button"
          onClick={saveFlow}
          disabled={saving}
          style={{
            padding: '7px 16px',
            borderRadius: 8,
            background: '#2563eb',
            border: '1px solid #1d4ed8',
            color: '#ffffff',
            fontSize: 11,
            fontWeight: 700,
            cursor: saving ? 'wait' : 'pointer',
            boxShadow: 'var(--pc-clay-primary)',
            opacity: saving ? 0.65 : 1,
          }}
        >
          <span style={{ color: '#ffffff' }}>{saving ? '⏳ Kaydediliyor...' : '💾 Değişiklikleri Kaydet'}</span>
        </button>

        <FlowAiChatBox
          direction={direction}
          getCurrentGraph={getCurrentGraphForAi}
          dynamicTables={dynamicTables}
          onApplyGeneratedFlow={applyAiGeneratedFlow}
          onToast={showToast}
        />
      </div>

      {/* Clickable Validation Issues Bar */}
      {liveIssues.length > 0 && (
        <div
          style={{
            background: 'var(--card-inner)',
            border: '1px solid var(--input-border)',
            padding: '8px 12px',
            borderRadius: 10,
            display: 'flex',
            gap: 8,
            flexWrap: 'wrap',
            alignItems: 'center',
          }}
        >
          <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--foreground-2)' }}>Kontrol Listesi:</span>
          {liveIssues.map((issue, idx) => (
            <button
              key={`${issue.nodeId || 'flow'}-${idx}`}
              type="button"
              onClick={() => {
                if (issue.nodeId) {
                  setSelectedNodeId(issue.nodeId)
                  setSelectedEdgeId(null)
                  setRightTab('props')
                  const targetNode = nodes.find(n => n.id === issue.nodeId)
                  if (targetNode && rfInstance) {
                    rfInstance.setCenter(targetNode.position.x + 120, targetNode.position.y + 40, { zoom: 1.05, duration: 300 })
                  }
                }
              }}
              style={{
                padding: '4px 10px',
                borderRadius: 8,
                fontSize: 11,
                fontWeight: 600,
                cursor: issue.nodeId ? 'pointer' : 'default',
                background: issue.level === 'error' ? 'var(--flow-danger-bg)' : 'var(--card-bg)',
                border: `1px solid ${issue.level === 'error' ? '#dc2626' : '#d97706'}`,
                color: issue.level === 'error' ? '#dc2626' : '#d97706',
              }}
            >
              {issue.level === 'error' ? '✕ ' : '⚠ '}
              {issue.message}
              {issue.nodeId ? ' (Git →)' : ''}
            </button>
          ))}
        </div>
      )}

      {/* Main Split Workspace: Canvas (Left, Flex 1) + Inspector/Simulator (Right, 380px) */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 14,
          flex: 1,
          minHeight: isFullscreen ? 'calc(100vh - 160px)' : 650,
        }}
      >
        {/* ReactFlow Canvas Container */}
        <div
          style={{
            background: 'var(--flow-panel-bg)',
            border: '1.5px solid var(--flow-panel-border)',
            flex: '1 1 580px',
            height: isFullscreen ? 'calc(100vh - 160px)' : 650,
            borderRadius: 12,
            position: 'relative',
            overflow: 'hidden',
            boxShadow: 'var(--pc-neo-card)',
          }}
        >
          {/* Floating Node Add Palette */}
          <div
            style={{
              position: 'absolute',
              top: 12,
              left: 12,
              zIndex: 10,
              display: 'flex',
              gap: 6,
              background: 'var(--card-bg)',
              padding: '7px 9px',
              borderRadius: 10,
              border: '1px solid var(--input-border)',
              flexWrap: 'wrap',
              boxShadow: 'var(--pc-neo-card)',
            }}
          >
            <button
              type="button"
              onClick={() => addNode('field')}
              style={{
                padding: '6px 11px',
                background: 'var(--flow-node-field)',
                color: 'var(--flow-node-field-text)',
                borderRadius: 7,
                fontSize: 11,
                fontWeight: 700,
                border: '1px solid var(--flow-node-field-border)',
                cursor: 'pointer',
              }}
            >
              + Bilgi Al (Soru)
            </button>
            <button
              type="button"
              onClick={() => addNode('condition')}
              style={{
                padding: '6px 11px',
                background: 'var(--flow-node-cond)',
                color: 'var(--flow-node-cond-text)',
                borderRadius: 7,
                fontSize: 11,
                fontWeight: 700,
                border: '1px solid var(--flow-node-cond-border)',
                cursor: 'pointer',
              }}
            >
              + Koşul (Evet/Hayır)
            </button>
            <button
              type="button"
              onClick={() => addNode('action')}
              style={{
                padding: '6px 11px',
                background: 'var(--flow-node-action)',
                color: 'var(--flow-node-action-text)',
                borderRadius: 7,
                fontSize: 11,
                fontWeight: 700,
                border: '1px solid var(--flow-node-action-border)',
                cursor: 'pointer',
              }}
            >
              + İşlem Yap
            </button>
            <button
              type="button"
              onClick={() => addNode('end')}
              style={{
                padding: '6px 11px',
                background: 'var(--card-inner)',
                color: 'var(--foreground)',
                borderRadius: 7,
                fontSize: 11,
                fontWeight: 700,
                border: '1px solid var(--input-border)',
                cursor: 'pointer',
              }}
            >
              + Bitiş Adımı
            </button>
          </div>

          <ReactFlow
            nodes={displayNodes}
            edges={displayEdges}
            onInit={setRfInstance}
            onNodesChange={changes => {
              onNodesChange(changes)
              if (changes.some(c => c.type === 'position' && (c as any).dragging === false)) {
                setIsDirty(true)
              }
            }}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            onNodeClick={(_e, node) => {
              setSelectedNodeId(node.id)
              setSelectedEdgeId(null)
              setRightTab('props')
            }}
            onNodeDoubleClick={(_e, node) => {
              setSelectedNodeId(node.id)
              setSelectedEdgeId(null)
              setRightTab('props')
            }}
            onEdgeClick={(_e, edge) => {
              setSelectedEdgeId(edge.id)
              setSelectedNodeId(null)
              setRightTab('props')
            }}
            onPaneClick={() => {
              setSelectedNodeId(null)
              setSelectedEdgeId(null)
            }}
            fitView
            fitViewOptions={{ padding: 0.18 }}
            deleteKeyCode={null}
            style={{ width: '100%', height: '100%', background: 'var(--flow-bg)' }}
          >
            <Background color="var(--flow-grid)" gap={20} />
            <Controls style={{ background: 'var(--card-bg)', borderRadius: 8, border: '1px solid var(--input-border)' }} />
          </ReactFlow>
        </div>

        {/* Right Multi-Tab Inspector / Simulator / Prompt Panel */}
        <div
          style={{
            background: 'var(--card-bg)',
            border: '1.5px solid var(--input-border)',
            borderRadius: 12,
            flex: '0 0 380px',
            maxWidth: '100%',
            height: isFullscreen ? 'calc(100vh - 160px)' : 650,
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
            boxShadow: 'var(--pc-neo-card)',
          }}
        >
          {/* Segmented Tab Bar */}
          <div
            style={{
              display: 'flex',
              gap: 4,
              padding: 6,
              background: 'var(--card-inner)',
              borderBottom: '1px solid var(--input-border)',
            }}
          >
            <button
              type="button"
              onClick={() => setRightTab('props')}
              style={{
                flex: 1,
                padding: '7px 8px',
                borderRadius: 8,
                border: '1px solid',
                fontSize: 11,
                fontWeight: 700,
                cursor: 'pointer',
                background: rightTab === 'props' ? '#2563eb' : 'var(--card-bg)',
                borderColor: rightTab === 'props' ? '#1d4ed8' : 'var(--input-border)',
                color: rightTab === 'props' ? '#ffffff' : 'var(--foreground)',
                boxShadow: rightTab === 'props' ? 'var(--pc-clay-primary)' : 'var(--pc-clay-btn)',
              }}
            >
              <span style={{ color: rightTab === 'props' ? '#ffffff' : 'inherit' }}>⚙️ Özellikler</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setRightTab('simulator')
                if (!simActive) startSimulation()
              }}
              style={{
                flex: 1,
                padding: '7px 8px',
                borderRadius: 8,
                border: '1px solid',
                fontSize: 11,
                fontWeight: 700,
                cursor: 'pointer',
                background: rightTab === 'simulator' ? '#2563eb' : 'var(--card-bg)',
                borderColor: rightTab === 'simulator' ? '#1d4ed8' : 'var(--input-border)',
                color: rightTab === 'simulator' ? '#ffffff' : 'var(--foreground)',
                boxShadow: rightTab === 'simulator' ? 'var(--pc-clay-primary)' : 'var(--pc-clay-btn)',
              }}
            >
              <span style={{ color: rightTab === 'simulator' ? '#ffffff' : 'inherit' }}>
                🧪 {simActive ? 'Canlı Test (Açık)' : 'Canlı Test'}
              </span>
            </button>
          </div>

          {/* Tab Body */}
          <div style={{ padding: 16, flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 14 }}>
            {/* ── TAB 1: NODE & EDGE PROPERTIES ── */}
            {rightTab === 'props' && (
              <>
                {!selectedNode && !selectedEdgeId && (
                  <div style={{ color: 'var(--foreground-3)', fontSize: 12, textAlign: 'center', marginTop: 32, lineHeight: 1.6, padding: 16, background: 'var(--card-inner)', borderRadius: 10, border: '1px solid var(--input-border)' }}>
                    <div style={{ fontSize: 26, marginBottom: 8 }}>🖱️</div>
                    <div style={{ fontWeight: 700, color: 'var(--foreground)', marginBottom: 4 }}>Bir Düğüm veya Bağlantı Seçin</div>
                    Tuval üzerindeki herhangi bir adıma tıklayarak soruları, koşulları ve aksiyonları buradan düzenleyebilirsiniz.
                  </div>
                )}

                {/* Edge Inspector */}
                {selectedEdgeId && (() => {
                  const edge = edges.find(e => e.id === selectedEdgeId)
                  if (!edge) return null
                  const srcNode = nodes.find(n => n.id === edge.source)
                  const tgtNode = nodes.find(n => n.id === edge.target)
                  const isCondEdge = srcNode?.type === 'conditionNode'
                  const edgeMode = readEdgeFlowMode(edge)
                  const strictMsg = readEdgeStrictMessage(edge)

                  return (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                      <div style={{ padding: 12, background: 'var(--card-inner)', border: '1px solid var(--input-border)', borderRadius: 12, boxShadow: 'var(--pc-neo-subcard)' }}>
                        <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--foreground)', marginBottom: 6 }}>🔗 Bağlantı Çizgisi Özellikleri</div>
                        <div style={{ fontSize: 11, color: 'var(--foreground-2)', lineHeight: 1.5 }}>
                          Başlangıç: <strong>{(srcNode?.data as any)?.label || edge.source}</strong>
                          <br />
                          Hedef: <strong>{(tgtNode?.data as any)?.label || edge.target}</strong>
                        </div>
                      </div>

                      {isCondEdge && (
                        <div>
                          <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--foreground-2)', display: 'block', marginBottom: 6 }}>
                            Koşul Çıkış Yönü (Evet / Hayır)
                          </label>
                          <div style={{ display: 'flex', gap: 8 }}>
                            <button
                              type="button"
                              onClick={() => updateSelectedEdge({ sourceHandle: 'true', label: 'Evet' })}
                              style={{
                                flex: 1,
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                gap: 5,
                                padding: '8px',
                                borderRadius: 9,
                                border: '1px solid #16a34a',
                                background: edge.sourceHandle === 'true' ? '#16a34a' : 'var(--pc-surface)',
                                boxShadow: edge.sourceHandle === 'true' ? 'var(--pc-clay-primary)' : 'var(--pc-clay-btn)',
                                color: edge.sourceHandle === 'true' ? '#ffffff' : '#15803d',
                                fontWeight: 700,
                                fontSize: 11,
                                cursor: 'pointer',
                              }}
                            >
                              <Check size={13} strokeWidth={2.5} style={{ color: edge.sourceHandle === 'true' ? '#ffffff' : '#15803d' }} />
                              <span style={{ color: edge.sourceHandle === 'true' ? '#ffffff' : '#15803d' }}>Evet (Yeşil Dal)</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => updateSelectedEdge({ sourceHandle: 'false', label: 'Hayır' })}
                              style={{
                                flex: 1,
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                gap: 5,
                                padding: '8px',
                                borderRadius: 9,
                                border: '1px solid #dc2626',
                                background: edge.sourceHandle === 'false' ? '#dc2626' : 'var(--pc-surface)',
                                boxShadow: edge.sourceHandle === 'false' ? 'var(--pc-clay-primary)' : 'var(--pc-clay-btn)',
                                color: edge.sourceHandle === 'false' ? '#ffffff' : '#dc2626',
                                fontWeight: 700,
                                fontSize: 11,
                                cursor: 'pointer',
                              }}
                            >
                              <X size={13} strokeWidth={2.5} style={{ color: edge.sourceHandle === 'false' ? '#ffffff' : '#dc2626' }} />
                              <span style={{ color: edge.sourceHandle === 'false' ? '#ffffff' : '#dc2626' }}>Hayır (Kırmızı Dal)</span>
                            </button>
                          </div>
                        </div>
                      )}

                      <div
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 10,
                          padding: 12,
                          borderRadius: 12,
                          background: 'var(--card-inner)',
                          border: '1px solid var(--input-border)',
                          boxShadow: 'var(--pc-neo-subcard)',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                          <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--foreground-2)' }}>
                            Akış Modu
                          </label>
                          <InfoTooltip title="Çizgi Bazlı Akış Modu">
                            <strong>Serbest (Rahat Konuşma):</strong> Noktalı çizgi ile gösterilir; müşteri bilgi tabanı ve yüklenen belgelerden rahatça soru sorabilir.<br />
                            <strong>Sıkı (Odaklı Konuşma):</strong> Kalın düz çizgi ile gösterilir; hedef adım tamamlanana kadar asistan müşterinin başka konuya geçmesini engeller ve adımda tutar.
                          </InfoTooltip>
                        </div>

                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                          <button
                            type="button"
                            aria-pressed={edgeMode === 'free'}
                            onClick={() => updateSelectedEdge({ flowMode: 'free' })}
                            style={{
                              display: 'flex',
                              flexDirection: 'column',
                              alignItems: 'flex-start',
                              gap: 4,
                              padding: '9px 10px',
                              borderRadius: 10,
                              cursor: 'pointer',
                              textAlign: 'left',
                              border: edgeMode === 'free' ? '1.5px solid #1d4ed8' : '1px solid var(--input-border)',
                              background: edgeMode === 'free'
                                ? 'linear-gradient(180deg, #2563eb 0%, #1d4ed8 100%)'
                                : 'var(--pc-surface)',
                              boxShadow: edgeMode === 'free' ? 'var(--pc-clay-primary)' : 'var(--pc-clay-btn)',
                            }}
                          >
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, fontWeight: 800, color: edgeMode === 'free' ? '#ffffff' : 'var(--foreground)' }}>
                              <MessageCircle size={13} strokeWidth={2.3} style={{ color: edgeMode === 'free' ? '#ffffff' : 'var(--accent)' }} />
                              <span style={{ color: edgeMode === 'free' ? '#ffffff' : 'var(--foreground)' }}>Serbest</span>
                            </span>
                            <span style={{ fontSize: 10, lineHeight: 1.35, color: edgeMode === 'free' ? '#ffffff' : 'var(--foreground-2)', opacity: edgeMode === 'free' ? 0.92 : 1 }}>
                              Rahat konuşma, bilgi tabanı açık
                            </span>
                          </button>

                          <button
                            type="button"
                            aria-pressed={edgeMode === 'strict'}
                            onClick={() => updateSelectedEdge({ flowMode: 'strict' })}
                            style={{
                              display: 'flex',
                              flexDirection: 'column',
                              alignItems: 'flex-start',
                              gap: 4,
                              padding: '9px 10px',
                              borderRadius: 10,
                              cursor: 'pointer',
                              textAlign: 'left',
                              border: edgeMode === 'strict' ? '1.5px solid #1d4ed8' : '1px solid var(--input-border)',
                              background: edgeMode === 'strict'
                                ? 'linear-gradient(180deg, #2563eb 0%, #1d4ed8 100%)'
                                : 'var(--pc-surface)',
                              boxShadow: edgeMode === 'strict' ? 'var(--pc-clay-primary)' : 'var(--pc-clay-btn)',
                            }}
                          >
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, fontWeight: 800, color: edgeMode === 'strict' ? '#ffffff' : 'var(--foreground)' }}>
                              <Target size={13} strokeWidth={2.4} style={{ color: edgeMode === 'strict' ? '#ffffff' : 'var(--accent)' }} />
                              <span style={{ color: edgeMode === 'strict' ? '#ffffff' : 'var(--foreground)' }}>Sıkı</span>
                            </span>
                            <span style={{ fontSize: 10, lineHeight: 1.35, color: edgeMode === 'strict' ? '#ffffff' : 'var(--foreground-2)', opacity: edgeMode === 'strict' ? 0.92 : 1 }}>
                              İşlem bitene kadar odakta tutar
                            </span>
                          </button>
                        </div>

                        {edgeMode === 'strict' && (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginTop: 2 }}>
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                              <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--foreground-2)' }}>
                                Kullanıcıyı Adımda Tutma Mesajı
                              </label>
                              <InfoTooltip title="Sıkı Akış Yönlendirmesi">
                                Müşteri hedef adım bitmeden başka bir konuya geçmek isterse asistan bu cümleyle nazikçe adıma geri yönlendirir. Boş bırakırsanız varsayılan nazik yönlendirme kullanılır; müşteri işlemden açıkça vazgeçerse kilitlenmez.
                              </InfoTooltip>
                            </div>
                            <textarea
                              aria-label="Kullanıcıyı adımda tutma mesajı"
                              value={strictMsg}
                              onChange={e => updateSelectedEdge({ flowMode: 'strict', strictMessage: e.target.value })}
                              placeholder="Örn: Önce bu adımı tamamlayalım, ardından diğer sorularınızı memnuniyetle yanıtlayayım."
                              rows={3}
                              style={{ ...inputStyle, resize: 'vertical' }}
                            />
                          </div>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => {
                          setEdges(eds => {
                            const next = eds.filter(e => e.id !== edge.id)
                            pushHistory(nodes, next)
                            return next
                          })
                          setSelectedEdgeId(null)
                        }}
                        style={{
                          width: '100%',
                          padding: '9px',
                          background: 'var(--flow-danger-bg)',
                          color: '#dc2626',
                          border: '1px solid #dc2626',
                          borderRadius: 9,
                          fontSize: 12,
                          fontWeight: 700,
                          cursor: 'pointer',
                          boxShadow: 'var(--pc-clay-btn)',
                        }}
                      >
                        🗑️ Bağlantıyı Sil
                      </button>
                    </div>
                  )
                })()}

                {/* StartNode Inspector */}
                {selectedNode?.type === 'startNode' && (() => {
                  const d = selectedNode.data as StartData
                  return (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                      <div style={{ padding: 12, background: 'var(--flow-success-bg)', border: '1px solid #16a34a', borderRadius: 10, fontSize: 11, color: '#15803d', lineHeight: 1.5, fontWeight: 600 }}>
                        ▶ Bu düğüm görüşmenin başlangıç noktasıdır. Yapay zeka görüşmeyi açarken Bilgi Tabanı &gt; Karşılama Mesajları kartında tanımladığınız açılış cümlesini okur ve ardından bu düğüme bağlı ilk adıma geçer.
                      </div>
                      <div>
                        <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--foreground-2)', display: 'block', marginBottom: 6 }}>Başlangıç Etiketi</label>
                        <input
                          value={d.label || ''}
                          onChange={e => updateSelectedNode({ label: e.target.value })}
                          placeholder="Karşılama Mesajı"
                          style={inputStyle}
                        />
                      </div>
                    </div>
                  )
                })()}

                {/* EndNode Inspector */}
                {selectedNode?.type === 'endNode' && (() => {
                  const d = selectedNode.data as EndData
                  return (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                      <div>
                        <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--foreground-2)', display: 'block', marginBottom: 6 }}>Bitiş Adımı Başlığı</label>
                        <input
                          value={d.label || ''}
                          onChange={e => updateSelectedNode({ label: e.target.value })}
                          placeholder="Görüşmeyi Bitir"
                          style={inputStyle}
                        />
                      </div>
                      {d.stockResponses ? ([
                        ['available', 'Stok mevcutsa'],
                        ['empty', 'Stok tükenmişse'],
                        ['unknown', 'Miktar bilinmiyorsa'],
                        ['notFound', 'Ürün doğrulanamıyorsa'],
                      ] as const).map(([key, title]) => (
                        <div key={key}>
                          <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--foreground-2)', display: 'block', marginBottom: 6 }}>{title}</label>
                          <textarea value={d.stockResponses?.[key] || ''} onChange={e => updateSelectedNode({ stockResponses: { ...d.stockResponses, [key]: e.target.value } })} rows={3} style={{ ...inputStyle, resize: 'vertical' }} />
                        </div>
                      )) : <div>
                        <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--foreground-2)', display: 'block', marginBottom: 6 }}>
                          Özel Kapanış Cümlesi (Opsiyonel)
                        </label>
                        <textarea
                          value={d.message || ''}
                          onChange={e => updateSelectedNode({ message: e.target.value })}
                          placeholder="Örn: Sağlıklı günler dileriz, hoşça kalın."
                          rows={3}
                          style={{ ...inputStyle, resize: 'vertical' }}
                        />
                      </div>}
                    </div>
                  )
                })()}

                {/* FieldNode Inspector */}
                {selectedNode?.type === 'fieldNode' && (() => {
                  const d = selectedNode.data as FieldData
                  if (d.stockQuery) {
                    return (
                      <div>
                        <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--foreground-2)', display: 'block', marginBottom: 6 }}>Sorulacak soru</label>
                        <textarea value={d.description || ''} onChange={e => updateSelectedNode({ description: e.target.value })} rows={3} style={{ ...inputStyle, resize: 'vertical' }} />
                      </div>
                    )
                  }
                  if (d.stockResponses) {
                    return (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                        <div>
                          <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--foreground-2)', display: 'block', marginBottom: 6 }}>Başka ürün sorusu</label>
                          <textarea value={d.description || ''} onChange={e => updateSelectedNode({ description: e.target.value })} rows={2} style={{ ...inputStyle, resize: 'vertical' }} />
                        </div>
                        {([
                          ['available', 'Stok mevcutsa'],
                          ['empty', 'Stok tükenmişse'],
                          ['unknown', 'Miktar bilinmiyorsa'],
                          ['notFound', 'Ürün doğrulanamıyorsa'],
                        ] as const).map(([key, title]) => (
                          <div key={key}>
                            <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--foreground-2)', display: 'block', marginBottom: 6 }}>{title}</label>
                            <textarea value={d.stockResponses?.[key] || ''} onChange={e => updateSelectedNode({ stockResponses: { ...d.stockResponses, [key]: e.target.value } })} rows={3} style={{ ...inputStyle, resize: 'vertical' }} />
                          </div>
                        ))}
                      </div>
                    )
                  }
                  const selectableFieldTables = getSelectableFlowTables(dynamicTables, true)
                  const resolvedDyn = resolveDynamicColumnMeta(d.fieldName, selectableFieldTables, d, relationTitlesByTableId)
                  const isLegacyCustomField = Boolean(!d.sourceTableId && !resolvedDyn && d.fieldName)

                  const activeTableId =
                    fieldTableDraftByNode[selectedNode.id] ||
                    resolvedDyn?.table.id ||
                    d.sourceTableId ||
                    selectableFieldTables[0]?.id ||
                    ''
                  const activeTable = findSelectableFlowTable(activeTableId, dynamicTables) || selectableFieldTables[0]
                  const activeColumnId =
                    resolvedDyn?.table.id === activeTable?.id
                      ? resolvedDyn?.column.id || ''
                      : d.sourceTableId === activeTable?.id
                      ? d.sourceColumnId || ''
                      : ''
                  const selectedColumn = activeTable?.columns?.find(c => c.id === activeColumnId)

                  return (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                      <div
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 10,
                          padding: 12,
                          borderRadius: 12,
                          background: 'var(--card-inner)',
                          border: '1px solid var(--input-border)',
                          boxShadow: 'var(--pc-neo-subcard)',
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                          <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--foreground-2)' }}>
                            İstenecek Bilgi (Veri Tablosu Sütunu)
                          </label>
                          <button
                            type="button"
                            onClick={loadDynamicTables}
                            disabled={dynamicTablesLoading}
                            style={{
                              padding: '3px 8px',
                              borderRadius: 7,
                              border: '1px solid var(--input-border)',
                              background: 'var(--pc-surface)',
                              boxShadow: 'var(--pc-clay-btn)',
                              color: 'var(--pc-tint-fg)',
                              fontSize: 10,
                              fontWeight: 700,
                              cursor: dynamicTablesLoading ? 'wait' : 'pointer',
                            }}
                          >
                            {dynamicTablesLoading ? 'Yenileniyor…' : '↻ Tabloları Yenile'}
                          </button>
                        </div>

                        {isLegacyCustomField && (
                          <div
                            style={{
                              padding: '7px 10px',
                              borderRadius: 8,
                              background: 'var(--card-bg)',
                              border: '1px solid #d97706',
                              fontSize: 11,
                              color: 'var(--foreground-2)',
                              lineHeight: 1.4,
                            }}
                          >
                            Bu adım eski bir özel alana bağlı (<strong>{d.label || d.fieldName}</strong>). Aşağıdan bir veri tablosu sütunu seçerek güncelleyebilirsiniz.
                          </div>
                        )}

                        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                          {dynamicTables.length === 0 && (
                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: 8,
                                padding: '8px 10px',
                                borderRadius: 9,
                                background: 'var(--card-bg)',
                                border: '1px solid var(--input-border)',
                                fontSize: 11,
                                color: 'var(--foreground-2)',
                              }}
                            >
                              <span>Henüz oluşturulmuş özel veri tablosu yok.</span>
                              <InfoTooltip title="Veri Tablosu Sütunu Seçimi">
                                <strong>Veri Tabloları</strong> sekmesinden tablo ve sütun oluşturup <strong>↻ Tabloları Yenile</strong> düğmesine tıklayarak sütun seçebilir veya alttan Randevu Takvimi tarih/saat alanlarını kullanabilirsiniz.
                              </InfoTooltip>
                            </div>
                          )}
                          <div>
                            <label style={{ fontSize: 10, fontWeight: 700, color: 'var(--foreground-2)', display: 'block', marginBottom: 4 }}>
                              Veri Tablosu
                            </label>
                            <select
                              aria-label="Veri Tablosu"
                              value={activeTable?.id || ''}
                              onChange={e => {
                                const nextTableId = e.target.value
                                setFieldTableDraftByNode(prev => ({ ...prev, [selectedNode.id]: nextTableId }))
                                const nextTable = findSelectableFlowTable(nextTableId, dynamicTables)
                                if (!nextTable) return
                                const firstCol = nextTable.columns?.[0]
                                if (firstCol) {
                                  // AI Sorusu (d.description) KESİNLİKLE dokunulmadan korunur
                                  const patch = mapDynamicColumnToFlowField(nextTable, firstCol, relationTitlesByTableId)
                                  updateSelectedNode({ ...patch })
                                } else {
                                  updateSelectedNode({
                                    fieldName: '',
                                    label: `${nextTable.name} · Sütun Seçin`,
                                    sourceTableId: nextTable.id,
                                    sourceTableSlug: nextTable.slug,
                                    sourceTableName: nextTable.name,
                                    sourceColumnId: undefined,
                                    sourceColumnSlug: undefined,
                                    sourceColumnName: undefined,
                                    sourceColumnType: undefined,
                                  })
                                }
                              }}
                              style={inputStyle}
                            >
                              {dynamicTables.length > 0 && (
                                <optgroup label="Veri Tabloları">
                                  {dynamicTables.map(t => (
                                    <option key={t.id} value={t.id}>
                                      {formatDynamicTableIcon(t.icon)} {t.name}
                                    </option>
                                  ))}
                                </optgroup>
                              )}
                              <optgroup label="Randevu Takvimi">
                                <option value={VIRTUAL_APPOINTMENT_TABLE_ID}>📅 Randevu Takvimi</option>
                              </optgroup>
                            </select>
                          </div>

                          <div>
                            <label style={{ fontSize: 10, fontWeight: 700, color: 'var(--foreground-2)', display: 'block', marginBottom: 4 }}>
                              Tablo Sütunu (Alan Adı)
                            </label>
                            {(activeTable?.columns?.length || 0) === 0 ? (
                              <div
                                style={{
                                  padding: '8px 10px',
                                  borderRadius: 8,
                                  background: 'var(--card-bg)',
                                  border: '1px solid var(--input-border)',
                                  fontSize: 11,
                                  color: 'var(--foreground-3)',
                                }}
                              >
                                Bu tabloda henüz sütun tanımlanmamış.
                              </div>
                            ) : (
                              <select
                                aria-label="Tablo Sütunu"
                                value={activeColumnId}
                                onChange={e => {
                                  if (!activeTable) return
                                  const col = activeTable.columns?.find(c => c.id === e.target.value)
                                  if (!col) return
                                  // AI Sorusu (d.description) KESİNLİKLE dokunulmadan korunur
                                  const patch = mapDynamicColumnToFlowField(activeTable, col, relationTitlesByTableId)
                                  updateSelectedNode({ ...patch })
                                }}
                                style={inputStyle}
                              >
                                <option value="">Sütun seçin…</option>
                                {(activeTable?.columns || []).map(col => (
                                  <option key={col.id} value={col.id}>
                                    {col.name} ({FIELD_TYPE_META[col.fieldType]?.label || 'Alan'})
                                  </option>
                                ))}
                              </select>
                            )}
                          </div>

                          {activeTable && selectedColumn && (
                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: 6,
                                flexWrap: 'wrap',
                                padding: '6px 10px',
                                borderRadius: 8,
                                background: 'var(--pc-tint)',
                                color: 'var(--pc-tint-fg)',
                                border: '1px solid #93c5fd',
                                boxShadow: 'var(--pc-clay-pale)',
                                fontSize: 10,
                                fontWeight: 700,
                              }}
                            >
                              <span>
                                📊 {formatDynamicColumnDisplayLabel(activeTable.name, selectedColumn.name)}
                              </span>
                              <span>
                                {FIELD_TYPE_META[selectedColumn.fieldType]?.label || 'Metin'}
                                {selectedColumn.fieldType === 'relation' && resolvedDyn?.options?.length
                                  ? ` (${resolvedDyn.options.length} kayıt)`
                                  : ''}
                              </span>
                            </div>
                          )}
                        </div>
                      </div>

                      <div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                          <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--foreground-2)' }}>AI Sorusu (Sorulacak Cümle)</label>
                        </div>
                        <textarea
                          value={d.description || ''}
                          onChange={e => updateSelectedNode({ description: e.target.value })}
                          placeholder="Sorulacak cümleyi kendi ifadenizle yazın..."
                          rows={3}
                          style={{ ...inputStyle, resize: 'vertical' }}
                        />
                      </div>

                      <label
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 8,
                          padding: '10px 12px',
                          background: 'var(--card-inner)',
                          border: '1px solid var(--input-border)',
                          borderRadius: 8,
                          fontSize: 12,
                          fontWeight: 600,
                          color: 'var(--foreground)',
                          cursor: 'pointer',
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={Boolean(d.required)}
                          onChange={e => updateSelectedNode({ required: e.target.checked })}
                          style={{ accentColor: '#2563eb', width: 16, height: 16 }}
                        />
                        Bu bilginin alınması zorunlu olsun
                      </label>
                    </div>
                  )
                })()}

                {/* ConditionNode Inspector */}
                {selectedNode?.type === 'conditionNode' && (() => {
                  const d = selectedNode.data as ConditionData
                  return (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                      <ConditionRulesEditor
                        key={selectedNode.id}
                        data={d}
                        update={updateSelectedNode}
                        inputStyle={inputStyle}
                        customFieldNames={customCanvasFieldNames}
                        canvasFieldNodes={canvasFieldNodes}
                        dynamicTables={dynamicTables}
                        relationTitlesByTableId={relationTitlesByTableId}
                        fieldLabelMap={fieldLabelMap}
                        booleanFieldSet={booleanFieldSet}
                        direction={direction}
                      />
                    </div>
                  )
                })()}

                {/* ActionNode Inspector */}
                {selectedNode?.type === 'actionNode' && (() => {
                  const d = selectedNode.data as ActionData
                  const hasOtherStandaloneLocation = (targetAction: 'send_web_location' | 'send_whatsapp_location') =>
                    nodes.some(n => n.id !== selectedNode.id && n.type === 'actionNode' && n.data?.action === targetAction)
                  const isLegacyAction = ['set_variable', 'send_sms', 'wait_reprompt', 'wait', 'switch_prompt', 'randevuOlustur', 'notBirak'].includes(
                    String(d.action || ''),
                  )
                  const isLegacyTrigger = ['on_silence', 'on_no_match', 'on_call_end'].includes(String(d.eventTrigger || ''))
                  const showEventTriggerSelect =
                    !isStandaloneLocationAction(d.action) && (direction !== 'web' || Boolean(d.eventTrigger))
                  return (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                      <div>
                        <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--foreground-2)', display: 'block', marginBottom: 6 }}>Yapılacak İşlem Tipi</label>
                        <select
                          value={d.action || ''}
                          onChange={e => {
                            const action = e.target.value
                            if (isStandaloneLocationAction(action)) {
                              setEdges(eds => {
                                const filtered = eds.filter(edge => edge.source !== selectedNode.id && edge.target !== selectedNode.id)
                                return filtered.length === eds.length ? eds : filtered
                              })
                            }
                            updateSelectedNode({
                              action,
                              label: ACTION_LABELS[action] || e.target.options[e.target.selectedIndex].text,
                              ...(isStandaloneLocationAction(action) ? { eventTrigger: undefined, triggerKeywords: undefined } : {}),
                              ...(action === 'send_wa_location' && !d.triggerKeywords ? { triggerKeywords: 'konum, adres, yol tarifi, nasıl gelebilirim' } : {}),
                              ...(action === 'transfer_call' && d.requireConfirmation === undefined ? { requireConfirmation: true } : {}),
                              ...(action === 'lookup_whatsapp_image' && !d.eventTrigger ? { eventTrigger: 'on_whatsapp_image' } : {}),
                            })
                          }}
                          style={inputStyle}
                        >
                          <option value="">Bir işlem seçin...</option>
                          <option value="save_appointment_pending">📝 Randevu Talebi Oluştur (Onay Bekler)</option>
                          <option value="save_patient_note">🗒️ Müşteriden Not Al (Yetkiliye İlet)</option>
                          <option value="save_record">💾 Veri Tablosuna Kaydet</option>
                          {direction === 'whatsapp' ? (
                            <>
                              <option value="lookup_whatsapp_image">📷 Görselden Oku ve Tabloda Ara</option>
                              <option value="send_wa_message">📱 WhatsApp Mesajı Gönder</option>
                              <option value="send_whatsapp_location" disabled={hasOtherStandaloneLocation('send_whatsapp_location')}>
                                📍 Konum Bilgisi Gönder (Harita Pimi)
                              </option>
                            </>
                          ) : direction === 'web' ? (
                            <>
                              <option value="send_web_location" disabled={hasOtherStandaloneLocation('send_web_location')}>
                                📍 Konum Bilgisi Gönder (Onaylı WhatsApp)
                              </option>
                              {d.action === 'end_call' && <option value="end_call">👋 Bilgi Ver ve Görüşmeyi Tamamla (eski)</option>}
                            </>
                          ) : (
                            <>
                              <option value="transfer_call">📞 Santrale / Dahiliye Aktar</option>
                              <option value="send_wa_location">📍 Arayan Numaraya WhatsApp Konum Gönder</option>
                              <option value="end_call">📴 Bilgi Ver ve Telefon Hattını Kapat</option>
                            </>
                          )}
                          {direction !== 'whatsapp' && d.action === 'lookup_whatsapp_image' && (
                            <option value="lookup_whatsapp_image">📷 Görselden Oku ve Tabloda Ara</option>
                          )}
                          {isLegacyAction && (
                            <option value={d.action}>{ACTION_LABELS[d.action] || d.action} (eski)</option>
                          )}
                        </select>
                      </div>

                      {isStandaloneLocationAction(d.action) && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                          <div
                            style={{
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 8,
                              padding: 12,
                              borderRadius: 12,
                              background: 'var(--card-inner)',
                              border: '1px solid var(--input-border)',
                              boxShadow: 'var(--pc-neo-subcard)',
                            }}
                          >
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                              <strong style={{ fontSize: 12.5, color: 'var(--foreground)' }}>📍 Konum bilgisi gönder</strong>
                              <InfoTooltip title={d.action === 'send_whatsapp_location' ? 'WhatsApp sohbetinde konum paylaşımı' : 'WhatsApp ile konum paylaşımı'}>
                                {d.action === 'send_whatsapp_location'
                                  ? 'Müşteri WhatsApp sohbetinde konum veya yol tarifi istediğinde asistan kayıtlı konum pimini ve Tam Adres Tarifi bilgisini doğrudan sohbete gönderir. Birden fazla şube varsa müşterinin seçtiği şubenin kayıtlı konumunu kullanır. Bu adım ekli olmasa bile asistan kayıtlı adres ve adres tarifini metin olarak paylaşır.'
                                  : 'Müşteri konumun WhatsApp ile gönderilmesini isterse asistan telefon numarasını ve onayını alır. Birden fazla şube varsa müşterinin seçtiği şubenin kayıtlı konumunu kullanır. Bu adım ekli olmasa bile asistan kayıtlı Tam Adres Tarifi metnini doğrudan paylaşır.'}
                              </InfoTooltip>
                            </div>
                            <p style={{ margin: 0, fontSize: 11.5, color: 'var(--foreground-2)', lineHeight: 1.5 }}>
                              Bağımsız işlemdir; ok bağlamadan görüşmenin her aşamasında çalışır.
                            </p>
                          </div>
                          <AddressDirectionsCard compact onToast={showToast} />
                        </div>
                      )}

                      {d.action === 'lookup_whatsapp_image' && (() => {
                        const selectedLookupTable = d.targetTableId
                          ? dynamicTables.find(t => t.id === d.targetTableId)
                          : undefined
                        const selectedColIds = Array.isArray(d.targetColumnIds) ? d.targetColumnIds : []
                        const toggleLookupColumn = (colId: string) => {
                          if (!selectedLookupTable) return
                          const nextIds = selectedColIds.includes(colId)
                            ? selectedColIds.filter(id => id !== colId)
                            : [...selectedColIds, colId]
                          const nextNames = selectedLookupTable.columns
                            .filter(c => nextIds.includes(c.id))
                            .map(c => c.name)
                          updateSelectedNode({
                            targetColumnIds: nextIds.length > 0 ? nextIds : undefined,
                            targetColumnNames: nextNames.length > 0 ? nextNames : undefined,
                          })
                        }
                        return (
                          <div
                            style={{
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 12,
                              padding: 12,
                              borderRadius: 12,
                              background: 'var(--card-inner)',
                              border: '1px solid var(--input-border)',
                              boxShadow: 'var(--pc-neo-subcard)',
                            }}
                          >
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                                <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--foreground-2)' }}>
                                  Hedef Veri Tablosu
                                </label>
                                <InfoTooltip title="Görselden Oku ve Tabloda Ara">
                                  Müşteri WhatsApp’tan görsel gönderdiğinde görseldeki yazılar ve kodlar bellek içinde okunur (görsel saklanmaz), ardından seçtiğiniz tablo ve sütunlarda aranır. Sonuçları doğrudan yanıtlayabilir veya bu adımdan sonra bir Koşul düğümü bağlayarak dallandırabilirsiniz.
                                </InfoTooltip>
                              </div>
                              <select
                                aria-label="Görsel araması için hedef veri tablosu"
                                value={d.targetTableId || ''}
                                onChange={e => {
                                  const tblId = e.target.value
                                  const tbl = dynamicTables.find(t => t.id === tblId)
                                  updateSelectedNode({
                                    targetTableId: tblId || undefined,
                                    targetTableSlug: tbl?.slug || undefined,
                                    targetTableName: tbl?.name || undefined,
                                    targetColumnIds: undefined,
                                    targetColumnNames: undefined,
                                    label: tbl ? `📷 Görselden Oku · ${tbl.name}` : ACTION_LABELS.lookup_whatsapp_image,
                                  })
                                }}
                                style={inputStyle}
                              >
                                <option value="">Tüm veri tablolarında ara (Otomatik)</option>
                                {dynamicTables.map(t => (
                                  <option key={t.id} value={t.id}>
                                    {formatDynamicTableIcon(t.icon)} {t.name}
                                  </option>
                                ))}
                              </select>
                              {dynamicTables.length === 0 && (
                                <div style={{ fontSize: 11, color: 'var(--foreground-3)', lineHeight: 1.4 }}>
                                  Henüz veri tablonuz yok. Veri Tabloları sekmesinden tablo eklediğinizde burada seçebilirsiniz.
                                </div>
                              )}
                            </div>

                            {selectedLookupTable && (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                                  <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--foreground-2)' }}>
                                    Aranacak Sütunlar (Çoklu Seçim)
                                  </label>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                    {selectedColIds.length > 0 && (
                                      <button
                                        type="button"
                                        onClick={() => updateSelectedNode({ targetColumnIds: undefined, targetColumnNames: undefined })}
                                        style={{
                                          padding: '2px 7px',
                                          borderRadius: 8,
                                          border: '1px solid var(--input-border)',
                                          background: 'var(--pc-surface)',
                                          boxShadow: 'var(--pc-clay-btn)',
                                          color: 'var(--foreground-2)',
                                          fontSize: 10,
                                          fontWeight: 700,
                                          cursor: 'pointer',
                                        }}
                                      >
                                        Temizle
                                      </button>
                                    )}
                                    <InfoTooltip title="Aranacak Sütunlar">
                                      Birden fazla sütun seçebilirsiniz (ör. Stok Kodu ve Barkod). Hiçbir sütun seçmezseniz seçili tablonun tüm sütunlarında arama yapılır.
                                    </InfoTooltip>
                                  </div>
                                </div>

                                {(selectedLookupTable.columns || []).length === 0 ? (
                                  <div style={{ fontSize: 11, color: 'var(--foreground-3)' }}>
                                    Bu tabloda henüz sütun tanımlanmamış.
                                  </div>
                                ) : (
                                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                                    {selectedLookupTable.columns.map(col => {
                                      const active = selectedColIds.includes(col.id)
                                      return (
                                        <button
                                          key={col.id}
                                          type="button"
                                          onClick={() => toggleLookupColumn(col.id)}
                                          style={{
                                            padding: '5px 10px',
                                            borderRadius: 999,
                                            fontSize: 11,
                                            fontWeight: 700,
                                            cursor: 'pointer',
                                            border: active ? '1.5px solid #1d4ed8' : '1px solid var(--input-border)',
                                            background: active
                                              ? 'linear-gradient(180deg, #2563eb 0%, #1d4ed8 100%)'
                                              : 'var(--pc-surface)',
                                            boxShadow: active ? 'var(--pc-clay-primary)' : 'var(--pc-clay-btn)',
                                          }}
                                        >
                                          <span style={{ color: active ? '#ffffff' : 'var(--foreground)' }}>
                                            {active ? `✓ ${col.name}` : col.name}
                                          </span>
                                        </button>
                                      )
                                    })}
                                  </div>
                                )}
                                <div style={{ fontSize: 10.5, color: 'var(--foreground-3)', lineHeight: 1.4 }}>
                                  {selectedColIds.length === 0
                                    ? 'Sütun seçilmediği için bu tablonun tüm sütunlarında aranır.'
                                    : `Seçili sütunlar: ${(d.targetColumnNames || []).join(', ')}`}
                                </div>
                              </div>
                            )}

                            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                                <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--foreground-2)' }}>
                                  Kayıt Bulunursa Yanıt Talimatı (Opsiyonel)
                                </label>
                                <InfoTooltip title="Kayıt Bulunursa Yanıt">
                                  Bu adımdan sonra ayrıca Koşul düğümü bağlamazsanız asistan eşleşen kayıt için bu talimata göre doğrudan yanıt verir. Koşul düğümü bağlarsanız dallanma kurallarınız çalışır.
                                </InfoTooltip>
                              </div>
                              <textarea
                                value={(d.imageFoundReply as string) || ''}
                                onChange={e => updateSelectedNode({ imageFoundReply: e.target.value || undefined })}
                                placeholder="Örn: Eşleşen ürünün adını, güncel stok durumunu ve fiyat bilgisini kısa ve net şekilde paylaş."
                                rows={2}
                                style={{ ...inputStyle, resize: 'vertical' }}
                              />
                            </div>

                            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                                <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--foreground-2)' }}>
                                  Kayıt Bulunamazsa Yanıt Talimatı (Opsiyonel)
                                </label>
                                <InfoTooltip title="Kayıt Bulunamazsa Yanıt">
                                  Görseldeki yazı veya kod seçili tabloda bulunamazsa ya da görsel okunamazsa asistanın müşteriye vereceği yanıtı yönlendirir.
                                </InfoTooltip>
                              </div>
                              <textarea
                                value={(d.imageNotFoundReply as string) || ''}
                                onChange={e => updateSelectedNode({ imageNotFoundReply: e.target.value || undefined })}
                                placeholder="Örn: Görseldeki ürün kodunun sistemde bulunamadığını belirt ve stok kodunu yazarak paylaşmasını rica et."
                                rows={2}
                                style={{ ...inputStyle, resize: 'vertical' }}
                              />
                            </div>

                            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                                <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--foreground-2)' }}>
                                  Görsel Okuma İpucu (Opsiyonel)
                                </label>
                                <InfoTooltip title="Görsel Okuma İpucu">
                                  Görselde özellikle dikkat edilmesini istediğiniz kod biçimini veya alanı belirtebilirsiniz (ör. etiket üzerindeki barkod veya SK ile başlayan kod).
                                </InfoTooltip>
                              </div>
                              <input
                                value={(d.imageReadHint as string) || ''}
                                onChange={e => updateSelectedNode({ imageReadHint: e.target.value || undefined })}
                                placeholder="Örn: Etiket üzerindeki SK ile başlayan stok koduna veya barkoda odaklan"
                                style={inputStyle}
                              />
                            </div>
                          </div>
                        )
                      })()}

                      {d.action === 'save_record' && (
                        <div
                          style={{
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 6,
                            padding: 12,
                            borderRadius: 12,
                            background: 'var(--card-inner)',
                            border: '1px solid var(--input-border)',
                            boxShadow: 'var(--pc-neo-subcard)',
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                            <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--foreground-2)' }}>
                              Hedef Veri Tablosu
                            </label>
                            <InfoTooltip title="Veri Tablosuna Kayıt">
                              Görüşme boyunca toplanan tablo sütunları seçilen (veya sorulan sütunların ait olduğu) veri tablosuna kaydedilir; benzersiz telefon sütunu eşleşirse mevcut kayıt güncellenir.
                            </InfoTooltip>
                          </div>
                          <select
                            value={d.targetTableId || ''}
                            onChange={e => {
                              const tblId = e.target.value
                              const tbl = dynamicTables.find(t => t.id === tblId)
                              updateSelectedNode({
                                targetTableId: tblId || undefined,
                                targetTableSlug: tbl?.slug || undefined,
                                targetTableName: tbl?.name || undefined,
                                label: tbl ? `💾 ${tbl.name} Tablosuna Kaydet` : ACTION_LABELS.save_record,
                              })
                            }}
                            style={inputStyle}
                          >
                            <option value="">Otomatik (Sorulan Sütunların Tablosuna Kaydet)</option>
                            {dynamicTables.map(t => (
                              <option key={t.id} value={t.id}>
                                {formatDynamicTableIcon(t.icon)} {t.name}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}

                      {showEventTriggerSelect && (
                        <div>
                          <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--foreground-2)', display: 'block', marginBottom: 6 }}>
                            ⚡ Olay Tetikleyici (Opsiyonel)
                          </label>
                          <select
                            value={(d.eventTrigger as string) || ''}
                            onChange={e => updateSelectedNode({ eventTrigger: e.target.value || undefined })}
                            style={inputStyle}
                          >
                            <option value="">Normal Akış Adımı (Olay Yok)</option>
                            {(direction === 'inbound' || direction === 'outbound') && (
                              <option value="on_transfer_fail">📵 Santral Aktarımı Başarısız Olduğunda</option>
                            )}
                            {direction === 'whatsapp' && (
                              <>
                                <option value="on_whatsapp_message">💬 WhatsApp Mesajı Geldiğinde</option>
                                <option value="on_whatsapp_image">📷 Görsel Gönderildiğinde</option>
                              </>
                            )}
                            {isLegacyTrigger && (
                              <option value={d.eventTrigger}>
                                {d.eventTrigger === 'on_silence'
                                  ? '🤫 Sessiz Kalındığında (eski)'
                                  : d.eventTrigger === 'on_no_match'
                                  ? '❓ Cevap Anlaşılamadığında (eski)'
                                  : '📴 Görüşme Kapandığında (eski)'}
                              </option>
                            )}
                          </select>
                        </div>
                      )}

                      {d.action === 'webhook' && (
                        <div style={{ padding: 12, borderRadius: 10, background: '#dc2626', border: '1px solid #b91c1c', fontSize: 12, fontWeight: 700 }}>
                          <span style={{ color: '#ffffff' }}>⛔ {LEGACY_WEBHOOK_MESSAGE} Görüşme sırasında bu adım atlanır; üstteki çöp kutusuyla silebilirsiniz.</span>
                        </div>
                      )}

                      {d.action === 'set_variable' && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                          <div>
                            <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--foreground-2)', display: 'block', marginBottom: 6 }}>Değişken Adı</label>
                            <input
                              value={(d.variableName as string) || ''}
                              onChange={e => updateSelectedNode({ variableName: e.target.value })}
                              placeholder="Örn: oncelik, etiket, islem_turu"
                              style={inputStyle}
                            />
                          </div>
                          <div>
                            <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--foreground-2)', display: 'block', marginBottom: 6 }}>Atanacak Değer</label>
                            <input
                              value={(d.variableValue as string) || ''}
                              onChange={e => updateSelectedNode({ variableValue: e.target.value })}
                              placeholder="Örn: acil_talep"
                              style={inputStyle}
                            />
                          </div>
                        </div>
                      )}

                      {(d.action === 'send_sms' || d.action === 'wait_reprompt' || d.action === 'wait' || d.action === 'switch_prompt') && (
                        <div>
                          <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--foreground-2)', display: 'block', marginBottom: 6 }}>
                            {d.action === 'send_sms' ? 'SMS Mesaj Metni' : d.action === 'switch_prompt' ? 'Yeni Konuşma Talimatı' : 'Yeniden Sorulacak Mesaj'}
                          </label>
                          <textarea
                            value={(d.promptInstruction as string) || (d.message as string) || ''}
                            onChange={e => updateSelectedNode({ message: e.target.value, promptInstruction: e.target.value })}
                            placeholder="Mesaj veya talimat metnini girin..."
                            rows={3}
                            style={{ ...inputStyle, resize: 'vertical' }}
                          />
                        </div>
                      )}

                      {d.action === 'send_wa_message' && (
                        <div>
                          <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--foreground-2)', display: 'block', marginBottom: 6 }}>Gönderilecek WhatsApp Yanıtı</label>
                          <textarea
                            value={(d.message as string) || ''}
                            onChange={e => updateSelectedNode({ message: e.target.value })}
                            placeholder="Talebiniz alınmıştır, en kısa sürede dönüş yapacağız."
                            rows={3}
                            style={{ ...inputStyle, resize: 'vertical' }}
                          />
                        </div>
                      )}

                      {d.action === 'end_call' && (
                        <div>
                          <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--foreground-2)', display: 'block', marginBottom: 6 }}>Kapanış Mesajı (Yapay Zeka Okur)</label>
                          <textarea
                            value={d.message || ''}
                            onChange={e => updateSelectedNode({ message: e.target.value })}
                            placeholder="Bilgileriniz alındı, sağlıklı günler dileriz."
                            rows={3}
                            style={{ ...inputStyle, resize: 'vertical' }}
                          />
                        </div>
                      )}

                      {d.action === 'send_wa_location' && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                          <WhatsAppLocationAddressPicker
                            nodeData={d}
                            updateSelectedNode={updateSelectedNode}
                            inputStyle={inputStyle}
                          />
                          <AddressDirectionsCard compact onToast={showToast} />
                        </div>
                      )}

                      {d.action === 'transfer_call' && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                          <div>
                            <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--foreground-2)', display: 'block', marginBottom: 6 }}>Aktarılacak Hedef (Rehber veya Numara)</label>
                            <PhoneMaskedInput
                              mode="phoneOrLabel"
                              list="phonebook-options"
                              value={d.transferNumber || ''}
                              onValueChange={transferNumber => updateSelectedNode({ transferNumber })}
                              placeholder="Örn: resepsiyon, banko veya 0 (532) 000 00 00"
                              style={inputStyle}
                            />
                            <datalist id="phonebook-options">
                              {phonebook.map(p => (
                                <option key={p.label} value={p.number || p.label}>{p.label}</option>
                              ))}
                              {phonebook.length === 0 && (
                                <>
                                  <option value="resepsiyon">Resepsiyon</option>
                                  <option value="banko">Banko</option>
                                  <option value="acil">Acil Hat</option>
                                </>
                              )}
                            </datalist>
                          </div>

                          <div>
                            <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--foreground-2)', display: 'block', marginBottom: 6 }}>Global Tetikleyici Anahtar Kelimeler (Opsiyonel)</label>
                            <input
                              value={(d.triggerKeywords as string) || ''}
                              onChange={e => updateSelectedNode({ triggerKeywords: e.target.value })}
                              placeholder="Örn: yetkili, yönetici, operatör, bağla"
                              style={inputStyle}
                            />
                          </div>

                          <label style={{ display: 'flex', alignItems: 'center', gap: 8, padding: 10, background: 'var(--card-inner)', border: '1px solid var(--input-border)', borderRadius: 8, color: 'var(--foreground)', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
                            <input
                              type="checkbox"
                              checked={d.requireConfirmation !== false}
                              onChange={e => updateSelectedNode({ requireConfirmation: e.target.checked })}
                              style={{ width: 16, height: 16, accentColor: '#2563eb' }}
                            />
                            Aktarmadan önce kullanıcıdan sesli onay iste
                          </label>

                          {d.requireConfirmation !== false && (
                            <div>
                              <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--foreground-2)', display: 'block', marginBottom: 6 }}>Onay Sorusu (Opsiyonel)</label>
                              <input
                                value={d.confirmationQuestion || ''}
                                onChange={e => updateSelectedNode({ confirmationQuestion: e.target.value })}
                                placeholder="Örn: Sizi müşteri temsilcimize aktarmamı ister misiniz?"
                                style={inputStyle}
                              />
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )
                })()}

                {/* Delete & Duplicate Footer Buttons */}
                {selectedNode && selectedNode.type !== 'startNode' && (
                  <div style={{ marginTop: 'auto', paddingTop: 14, borderTop: '1px solid var(--input-border)', display: 'flex', gap: 8 }}>
                    {selectedNode.type !== 'endNode' && (
                      <button
                        type="button"
                        onClick={() => duplicateNode(selectedNode.id)}
                        style={{
                          flex: 1,
                          padding: '9px',
                          background: 'var(--card-inner)',
                          color: 'var(--foreground)',
                          border: '1px solid var(--input-border)',
                          borderRadius: 8,
                          cursor: 'pointer',
                          fontWeight: 700,
                          fontSize: 11,
                          boxShadow: 'var(--pc-clay-btn)',
                        }}
                      >
                        ⧉ Düğümü Kopyala
                      </button>
                    )}
                    {(selectedNode.type !== 'endNode' || endNodeCount > 1) && (
                      <button
                        type="button"
                        onClick={() => deleteNode(selectedNode.id)}
                        style={{
                          flex: 1,
                          padding: '9px',
                          background: 'var(--flow-danger-bg)',
                          color: '#dc2626',
                          border: '1px solid #dc2626',
                          borderRadius: 8,
                          cursor: 'pointer',
                          fontWeight: 700,
                          fontSize: 11,
                        }}
                      >
                        🗑️ Düğümü Sil
                      </button>
                    )}
                  </div>
                )}
              </>
            )}

            {/* ── TAB 2: LIVE INTERACTIVE SIMULATOR ── */}
            {rightTab === 'simulator' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12, flex: 1 }}>
                {/* Simulator Header & Caller State Toggle */}
                <div style={{ padding: 12, background: 'var(--card-inner)', border: '1px solid var(--input-border)', borderRadius: 10, display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ fontSize: 12, fontWeight: 800, color: 'var(--foreground)' }}>🧪 Canlı Test</span>
                      <span
                        style={{
                          fontSize: 9,
                          fontWeight: 800,
                          padding: '2px 7px',
                          borderRadius: 10,
                          background: simAiPowered ? '#16a34a' : '#2563eb',
                          color: '#ffffff',
                        }}
                      >
                        <span style={{ color: '#ffffff' }}>{simAiPowered ? '🤖 Yapay zeka ve bilgi bankası etkin' : '🤖 Yapay zeka bağlantılı'}</span>
                      </span>
                    </div>
                    <button
                      type="button"
                      disabled={simLoading}
                      onClick={() => startSimulation(simFields.kayitli)}
                      style={{
                        padding: '4px 10px',
                        borderRadius: 6,
                        background: '#2563eb',
                        border: 'none',
                        color: '#ffffff',
                        fontSize: 10,
                        fontWeight: 700,
                        cursor: simLoading ? 'wait' : 'pointer',
                      }}
                    >
                      <span style={{ color: '#ffffff' }}>{simLoading ? '⏳ İşleniyor...' : '🔄 Baştan Başlat'}</span>
                    </button>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 11 }}>
                    <span style={{ color: 'var(--foreground-2)', fontWeight: 600 }}>Arayan {clinicProfile.entitySingular} Durumu:</span>
                    <div style={{ display: 'flex', gap: 4 }}>
                      <button
                        type="button"
                        onClick={() => startSimulation('true')}
                        style={{
                          padding: '4px 9px',
                          borderRadius: 6,
                          border: '1px solid',
                          fontSize: 10,
                          fontWeight: 700,
                          cursor: 'pointer',
                          background: simFields.kayitli === 'true' ? '#16a34a' : 'var(--card-bg)',
                          borderColor: simFields.kayitli === 'true' ? '#15803d' : 'var(--input-border)',
                          color: simFields.kayitli === 'true' ? '#ffffff' : 'var(--foreground)',
                        }}
                      >
                        <span style={{ color: simFields.kayitli === 'true' ? '#ffffff' : 'inherit' }}>✓ Kayıtlı {clinicProfile.entitySingular}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => startSimulation('false')}
                        style={{
                          padding: '4px 9px',
                          borderRadius: 6,
                          border: '1px solid',
                          fontSize: 10,
                          fontWeight: 700,
                          cursor: 'pointer',
                          background: simFields.kayitli === 'false' ? '#2563eb' : 'var(--card-bg)',
                          borderColor: simFields.kayitli === 'false' ? '#1d4ed8' : 'var(--input-border)',
                          color: simFields.kayitli === 'false' ? '#ffffff' : 'var(--foreground)',
                        }}
                      >
                        <span style={{ color: simFields.kayitli === 'false' ? '#ffffff' : 'inherit' }}>👤 Yeni {clinicProfile.entitySingular}</span>
                      </button>
                    </div>
                  </div>
                </div>

                {/* Yazılı / Sesli anahtarı (WhatsApp yalnızca yazılı kanaldır) */}
                {direction !== 'whatsapp' && (
                  <div role="tablist" aria-label="Test şekli" style={{ display: 'flex', gap: 4, padding: 4, borderRadius: 12, background: 'var(--input-bg)', border: '1.5px solid var(--input-border)', boxShadow: 'var(--pc-neo-inset)' }}>
                    {([['text', '⌨️ Yazılı'], ['voice', '🎙️ Sesli']] as const).map(([mode, label]) => {
                      const active = simMode === mode
                      return (
                        <button
                          key={mode}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          onClick={() => setSimMode(mode)}
                          style={{
                            flex: 1, padding: '7px 10px', borderRadius: 9, cursor: 'pointer', fontSize: 12, fontWeight: 700,
                            border: active ? '1.5px solid #1d4ed8' : '1.5px solid var(--input-border)',
                            background: active ? 'linear-gradient(180deg, #2563eb 0%, #1d4ed8 100%)' : 'var(--pc-surface)',
                            boxShadow: active ? 'var(--pc-clay-primary)' : 'var(--pc-clay-btn)',
                          }}
                        >
                          <span style={{ color: active ? '#ffffff' : 'var(--foreground)' }}>{label}</span>
                        </button>
                      )
                    })}
                  </div>
                )}

                {direction !== 'whatsapp' && simMode === 'voice' && (
                  <SimulatorVoicePanel
                    direction={direction}
                    nodes={nodes}
                    edges={edges}
                    callerProfile={{
                      kayitli: simFields.kayitli === 'true' ? 'true' : 'false',
                      ...(primaryExistsKey
                        ? { [primaryExistsKey]: simFields.kayitli === 'true' ? 'true' : 'false' }
                        : {}),
                    }}
                    onTranscript={e => setSimLog(prev => [...prev, { role: e.role === 'assistant' ? 'ai' : 'user', text: e.text }])}
                    onNodeVisited={id => {
                      setSimActive(true)
                      setSimCurrentNodeId(id)
                      setSimVisitedNodeIds(prev => (prev.includes(id) ? prev : [...prev, id]))
                    }}
                    onFieldsChanged={f => setSimFields(prev => ({ ...prev, ...f }))}
                  />
                )}

                {/* Conversation Log */}
                <div
                  style={{
                    flex: 1,
                    minHeight: 180,
                    maxHeight: 260,
                    overflowY: 'auto',
                    background: 'var(--input-bg)',
                    border: '1px solid var(--input-border)',
                    borderRadius: 10,
                    padding: 10,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                    boxShadow: 'var(--pc-neo-inset)',
                  }}
                >
                  {simLog.map((item, idx) => (
                    <div
                      key={idx}
                      style={{
                        padding: '7px 10px',
                        borderRadius: 8,
                        fontSize: 11,
                        lineHeight: 1.45,
                        whiteSpace: 'pre-wrap',
                        background:
                          item.role === 'ai'
                            ? 'var(--flow-info-bg)'
                            : item.role === 'user'
                            ? 'var(--card-inner)'
                            : item.role === 'action'
                            ? 'var(--flow-success-bg)'
                            : 'var(--card-bg)',
                        border: `1px solid ${
                          item.role === 'ai'
                            ? 'var(--flow-info-border)'
                            : item.role === 'action'
                            ? '#16a34a'
                            : 'var(--input-border)'
                        }`,
                        color: item.role === 'action' ? '#15803d' : 'var(--foreground)',
                        fontWeight: item.role === 'action' ? 700 : 500,
                      }}
                    >
                      {item.text}
                    </div>
                  ))}
                </div>

                {/* Yazılı mod: seçili adım için mesaj girişi */}
                {(direction === 'whatsapp' || simMode === 'text') && (() => {
                  const d = (selectedSimNode?.data || {}) as FieldData
                  const legacySamples = LEGACY_FIELD_LABELS[d.fieldName]?.samples
                  const dynSamples = resolveDynamicColumnMeta(d.fieldName, getSelectableFlowTables(dynamicTables, true), d, relationTitlesByTableId)?.samples
                  const samples =
                    selectedSimNode?.type === 'fieldNode'
                      ? d.fieldType === 'enum' && d.enumValues?.length
                        ? d.enumValues
                        : dynSamples?.length
                        ? dynSamples
                        : d.fieldType === 'boolean'
                        ? ['Evet', 'Hayır']
                        : d.fieldType === 'number'
                        ? ['10', '8', '5']
                        : legacySamples || ['Örnek Yanıt']
                      : [clinicProfile.sampleCallerPhrase, 'Ücret ve koşullar hakkında bilgi alabilir miyim?', 'Konum gönderebilir misiniz?']

                  return (
                    <div style={{ padding: 12, background: 'var(--card-inner)', border: '1.5px solid #2563eb', borderRadius: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--foreground)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <span>✍️ Yapay zeka asistana mesaj yazın:</span>
                        {simLoading && <span style={{ fontSize: 10, color: '#2563eb' }}>🤖 Yanıt hazırlanıyor…</span>}
                      </div>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <input
                          value={simInput}
                          disabled={simLoading}
                          onChange={e => setSimInput(e.target.value)}
                          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); submitSimulationField() } }}
                          placeholder="Doğal bir cümle yazın; bilgiler otomatik ayıklanır…"
                          style={{ ...inputStyle, flex: 1 }}
                        />
                        <button
                          type="button"
                          disabled={simLoading || !simInput.trim()}
                          onClick={() => submitSimulationField()}
                          style={{
                            padding: '8px 14px',
                            borderRadius: 8,
                            background: '#2563eb',
                            border: 'none',
                            color: '#ffffff',
                            fontSize: 11,
                            fontWeight: 700,
                            cursor: simLoading || !simInput.trim() ? 'not-allowed' : 'pointer',
                            opacity: simLoading || !simInput.trim() ? 0.6 : 1,
                          }}
                        >
                          <span style={{ color: '#ffffff' }}>{simLoading ? '...' : 'Gönder →'}</span>
                        </button>
                      </div>
                      <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                        {samples.map(sample => (
                          <button
                            key={sample}
                            type="button"
                            disabled={simLoading}
                            onClick={() => submitSimulationField(sample)}
                            style={{
                              padding: '3px 8px',
                              borderRadius: 6,
                              background: 'var(--card-bg)',
                              border: '1px solid var(--input-border)',
                              color: 'var(--foreground-2)',
                              fontSize: 10,
                              fontWeight: 600,
                              cursor: simLoading ? 'not-allowed' : 'pointer',
                            }}
                          >
                            ⚡ {sample}
                          </button>
                        ))}
                      </div>
                    </div>
                  )
                })()}

                {/* Condition Branch Manual Selector for user_intent */}
                {selectedSimNode?.type === 'conditionNode' && (
                  <div style={{ padding: 12, background: 'var(--card-inner)', border: '1.5px solid #d97706', borderRadius: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--foreground)' }}>
                      🔀 Koşul Dalını Test Edin:
                    </div>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button
                        type="button"
                        onClick={() => chooseConditionBranchInSim('true')}
                        style={{ flex: 1, padding: '8px', borderRadius: 8, background: '#16a34a', border: 'none', color: '#ffffff', fontSize: 11, fontWeight: 700, cursor: 'pointer' }}
                      >
                        <span style={{ color: '#ffffff' }}>✓ Evet Dalına Git</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => chooseConditionBranchInSim('false')}
                        style={{ flex: 1, padding: '8px', borderRadius: 8, background: '#dc2626', border: 'none', color: '#ffffff', fontSize: 11, fontWeight: 700, cursor: 'pointer' }}
                      >
                        <span style={{ color: '#ffffff' }}>✕ Hayır Dalına Git</span>
                      </button>
                    </div>
                  </div>
                )}

                {/* WhatsApp Görsel Gönderme Testi */}
                {direction === 'whatsapp' && (
                  <div style={{ padding: 10, background: 'var(--card-inner)', border: '1px solid var(--input-border)', borderRadius: 10, boxShadow: 'var(--pc-neo-subcard)', display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                      <span style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--foreground-2)' }}>
                        📷 Görsel Gönderme Testi (Örnek Kod / Yazı)
                      </span>
                      <InfoTooltip title="WhatsApp Görsel Testi">
                        Müşterinin fotoğraf attığı senaryoyu deneyin: görselde okunduğunu varsaydığınız stok kodunu veya yazıyı girin, sistem işletmenizin gerçek veri tablolarında salt-okunur arama yapıp akış ve koşul dallarını test eder.
                      </InfoTooltip>
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input
                        value={simImageInput}
                        disabled={simLoading}
                        onChange={e => setSimImageInput(e.target.value)}
                        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); submitSimulatedImage() } }}
                        placeholder="Örn: STK-4821 veya Bosch Matkap"
                        style={{ ...inputStyle, padding: '6px 9px', fontSize: 11, flex: 1 }}
                      />
                      <button
                        type="button"
                        disabled={simLoading || !simImageInput.trim()}
                        onClick={submitSimulatedImage}
                        style={{
                          padding: '6px 11px',
                          borderRadius: 8,
                          background: 'linear-gradient(180deg, #2563eb 0%, #1d4ed8 100%)',
                          border: '1px solid #1d4ed8',
                          boxShadow: 'var(--pc-clay-primary)',
                          fontSize: 10.5,
                          fontWeight: 700,
                          cursor: simLoading || !simImageInput.trim() ? 'not-allowed' : 'pointer',
                          opacity: simLoading || !simImageInput.trim() ? 0.6 : 1,
                          whiteSpace: 'nowrap',
                        }}
                      >
                        <span style={{ color: '#ffffff' }}>📷 Test Et</span>
                      </button>
                    </div>
                  </div>
                )}

                {/* Global Keyword Trigger Test Box (yalnızca telefon kanalında tetikleyici kelimeli adım varsa) */}
                {(direction === 'inbound' || direction === 'outbound') &&
                  nodes.some(n => n.type === 'actionNode' && Boolean(String((n.data as any)?.triggerKeywords || '').trim())) && (
                  <div style={{ padding: 10, background: 'var(--card-inner)', border: '1px solid var(--input-border)', borderRadius: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--foreground-2)' }}>
                      ⚡ Global Anahtar Kelime Tetikleyici Testi (Örn: konum, yetkili):
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input
                        value={simGlobalPhrase}
                        onChange={e => setSimGlobalPhrase(e.target.value)}
                        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); triggerGlobalKeywordInSim() } }}
                        placeholder="Örn: konum atar mısınız, yetkiliye bağla"
                        style={{ ...inputStyle, padding: '6px 9px', fontSize: 11 }}
                      />
                      <button
                        type="button"
                        onClick={triggerGlobalKeywordInSim}
                        style={{
                          padding: '6px 11px',
                          borderRadius: 7,
                          background: 'var(--card-bg)',
                          border: '1px solid var(--input-border)',
                          color: 'var(--foreground)',
                          fontSize: 10,
                          fontWeight: 700,
                          cursor: 'pointer',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        Tetikle
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Bottom Interactive Guide Bar */}
      <div
        style={{
          padding: '10px 14px',
          borderRadius: 10,
          background: 'var(--flow-info-bg)',
          border: '1px solid var(--flow-info-border)',
          fontSize: 11,
          color: 'var(--flow-info-text)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 8,
        }}
      >
        <div>
          <strong>💡 Kısa İpuçları:</strong> Düğümleri sürükleyerek taşıyın • Yuvarlak bağlantı noktalarından (●) sürükleyerek ok çizin • Seçili düğümü veya oku <strong>Silme</strong> tuşuyla kaldırabilirsiniz.
        </div>
        {simActive && (
          <button
            type="button"
            onClick={() => {
              setSimActive(false)
              setSimCurrentNodeId(null)
              setSimVisitedNodeIds([])
              setSimVisitedEdgeIds([])
            }}
            style={{
              padding: '4px 10px',
              borderRadius: 6,
              background: 'var(--card-bg)',
              border: '1px solid var(--flow-info-border)',
              color: 'var(--foreground)',
              fontSize: 10,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            ✕ Simülasyon Vurgusunu Kapat
          </button>
        )}
      </div>

      <ConfirmModal
        isOpen={clearConfirmOpen}
        title="Akışı Temizle"
        message={`${FLOW_DIRECTION_LABELS[direction]} kanalındaki tüm soru, koşul ve işlem adımları temizlenerek yalnızca başlangıç ve bitiş adımı bırakılacaktır. İsterseniz işlem sonrasında 'Geri' butonuyla önceki akışı geri getirebilirsiniz.`}
        confirmText="Akışı Temizle"
        cancelText="Vazgeç"
        variant="danger"
        onConfirm={() => void handleClearFlow()}
        onClose={() => setClearConfirmOpen(false)}
      />
    </div>
  )
}
