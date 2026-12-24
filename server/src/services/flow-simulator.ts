import { Type } from '@google/genai'
import { evaluateConditionNode, flowEndMessage, flowHasStrictEdges, formatEdgeModeDirective, lookupFollowup, renderFlowTemplate, resetStockRepeatFields, resolveEdgeFlowMode, stockQuestionMessage, type FlowEdge, type FlowNode, flowToPromptText } from '../db/repositories/flows'
import { getGreeting, getSetting } from '../db/repositories/settings'
import { retrieveTopK, buildRagPrompt } from '../rag'
import { getGeminiClient } from './gemini-client'
import { recordAiTokenUsage } from '../db/repositories/ai-usage'
import { currentBusinessTemplate, currentClinicId } from '../tenancy/context'
import { getPromptTemplate, renderPromptTemplate } from '../prompts/registry'
import { getDefaultPromptValue, PROMPT_SECTION_KEYS } from '../data/default-prompts'
import { resolveClinicGeminiKey } from './gemini-client'
import { DEFAULT_LIVE_MODEL, isLiveModel } from './live-model-profile'
import { getAiModel } from '../db/repositories/settings'
import { wrapWithTurkishLanguageLock } from './turn-detector'
import { businessProfileContext } from './business-profile'
import { searchKnowledge } from './knowledge'

/**
 * GÜVENLİK SINIRI: Bu modül yalnızca bellekteki TASLAK akış üzerinde çalışır.
 * Yayındaki akışa (flow-engine, flow_sessions), telefon hattına, randevu/not
 * kayıtlarına ve ayarlara YAZMAZ. Tek yan etki, kullanım sayacına
 * `source: 'simulator'` kaydı eklemektir.
 */

export interface SimulationMessage {
  role: 'ai' | 'user' | 'system' | 'action'
  text: string
}

export interface FlowSimulationRequest {
  direction?: 'inbound' | 'outbound' | 'whatsapp' | 'web'
  nodes: FlowNode[]
  edges: FlowEdge[]
  currentNodeId?: string | null
  fields?: Record<string, string>
  visitedNodeIds?: string[]
  visitedEdgeIds?: string[]
  history?: Array<{ role: 'user' | 'model'; text: string }>
  userMessage?: string
  /** WhatsApp Canlı Test: örnek görsel metni/kodu ile salt-okunur tablo araması simüle eder. */
  simulatedImageText?: string
  manualBranch?: 'true' | 'false'
  /** 'adim' (varsayılan) | 'sesli_ayar' (sesli oturum ayarı) | 'sesli_bilgi' (sesli bilgi bankası araması) */
  kind?: 'adim' | 'sesli_ayar' | 'sesli_bilgi'
  /** Yapay zeka yanıtı üretmeden yalnızca akışı ilerletir (sesli mod aracı için). */
  skipReply?: boolean
}

export interface SimulatorVoiceConfig {
  available: boolean
  message?: string
  apiKey?: string
  model?: string
  voiceName?: string
  thinkingLevel?: 'LOW' | 'MEDIUM' | 'HIGH'
  turnDetectionMode?: 'semantic' | 'standard'
  noiseFilterMode?: 'rnnoise' | 'off'
  callMaxDuration?: number
  offTopicMaxStrikes?: number
  offTopicCloseMessage?: string
  systemPrompt?: string
  greeting?: string
}

export interface FlowSimulationResponse {
  currentNodeId: string | null
  visitedNodeIds: string[]
  visitedEdgeIds: string[]
  fields: Record<string, string>
  extractedFields: Record<string, string>
  logs: SimulationMessage[]
  completed: boolean
  aiPowered: boolean
  usedKnowledgeTitles: string[]
  /** Sıradaki zorunlu görev (sesli moda araç yanıtı olarak verilir). */
  nextInstruction?: string
  voiceConfig?: SimulatorVoiceConfig
  toolResult?: Record<string, unknown>
}

const ACTION_LABELS: Record<string, string> = {
  save_appointment_pending: '📝 Randevu Talebi Oluştur (Onay Bekler)',
  randevuOlustur: '📝 Randevu Oluştur',
  save_patient_note: '🗒️ Müşteriden Not Al (Yetkiliye İlet)',
  notBirak: '🗒️ Anket / Müşteri Notu Kaydet',
  set_variable: '🔧 Değişken Ata',
  send_sms: '💬 SMS Gönder',
  wait_reprompt: '⏳ Bekle / Yeniden Sor',
  wait: '⏳ Bekle / Yeniden Sor',
  switch_prompt: '🔄 Prompt / Mod Değiştir',
  end_call: '👋 Bilgi Ver ve Görüşmeyi Bitir',
  transfer_call: '📞 Aramayı Yetkiliye Aktar',
  transfer: '📞 Canlı Desteğe Aktar',
  send_web_location: '📍 Konum bilgisi gönder',
  send_whatsapp_location: '📍 Konum bilgisi gönder',
  send_wa_location: '📍 WhatsApp’tan Konum Gönder',
  send_wa_message: '📱 WhatsApp Mesajı Gönder',
  lookup_whatsapp_image: '📷 Görselden Oku ve Tabloda Ara',
  save_record: '💾 Veritabanına Kaydet',
}

function getTodayIso(): string {
  return new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' })
}

function evaluateDeterministicCondition(
  node: FlowNode,
  fields: Record<string, string>,
  intentMatchedByAi?: boolean,
  direction?: string,
): boolean {
  return evaluateConditionNode(node, fields, intentMatchedByAi, {
    direction: direction || 'inbound',
    channel: direction === 'whatsapp' ? 'whatsapp' : direction === 'web' ? 'web_direct' : 'phone',
  })
}

function readableNodeFieldLabel(node: FlowNode): string {
  if (node.data.sourceTableName && node.data.sourceColumnName) {
    return `${node.data.sourceTableName} · ${node.data.sourceColumnName}`
  }
  return String(node.data.label || node.data.fieldName || 'Bilgi')
}

function isFieldSatisfied(node: FlowNode, fields: Record<string, unknown>): boolean {
  const name = String(node.data.fieldName || '').trim()
  if (!name) return true
  const rawCandidate = fields[name] ?? (node.data.sourceColumnId ? fields[`_col__${node.data.sourceColumnId}`] : undefined)
  if (Array.isArray(rawCandidate)) return rawCandidate.length > 0
  const val = String(rawCandidate ?? '').trim()
  if (!val) return false
  if (val === '(boş)' && !node.data.required) return true
  if (node.data.fieldType === 'date' || name === 'tarih') return /^\d{4}-\d{2}-\d{2}$/.test(val)
  if (node.data.fieldType === 'time' || name === 'saat') return /^([01]\d|2[0-3]):[0-5]\d$/.test(val)
  if (node.data.fieldType === 'phone' || name === 'telefon') return val.replace(/\D/g, '').length >= 10
  if (node.data.fieldType === 'number') {
    const cleaned = val.replace(/[₺$€£%\s]/g, '')
    return Number.isFinite(Number(cleaned.replace(/\./g, '').replace(',', '.'))) || Number.isFinite(Number(cleaned.replace(',', '.')))
  }
  if (node.data.fieldType === 'boolean') {
    return ['true', 'false', 'evet', 'hayır', 'hayir', '1', '0', 'var', 'yok'].includes(val.toLocaleLowerCase('tr-TR'))
  }
  return true
}

const NO_AI_MESSAGE = 'Bu işletme için yapay zeka bağlantısı tanımlı değil.'

function emptyState(req: FlowSimulationRequest): FlowSimulationResponse {
  return {
    currentNodeId: req.currentNodeId ?? null,
    visitedNodeIds: req.visitedNodeIds || [],
    visitedEdgeIds: req.visitedEdgeIds || [],
    fields: { ...(req.fields || {}) },
    extractedFields: {},
    logs: [],
    completed: false,
    aiPowered: false,
    usedKnowledgeTitles: [],
  }
}

async function resolveGreeting(direction: string): Promise<string> {
  try {
    if (direction === 'outbound') {
      return (await getGreeting('outbound')) || 'Merhaba, işletmemizden memnuniyet görüşmesi için arıyorum.'
    }
    if (direction === 'web') {
      return (await getGreeting('web')) || (await getGreeting('inbound')) || 'Merhaba, hoş geldiniz. Size nasıl yardımcı olabilirim?'
    }
    if (direction === 'whatsapp') {
      return (await getGreeting('whatsapp')) || 'Merhaba, hoş geldiniz. Size nasıl yardımcı olabilirim?'
    }
    return (await getGreeting('inbound')) || 'Merhaba, hoş geldiniz. Size nasıl yardımcı olabilirim?'
  } catch {
    return 'Merhaba, hoş geldiniz. Size nasıl yardımcı olabilirim?'
  }
}

const DEFAULT_SIMULATOR_SYSTEM_RULES =
  'Sen işletmenin yapay zeka sesli/yazılı asistanısın. Yalnızca Türkçe, doğal, nazik ve kısa (1-3 cümle) yanıt ver.'
const DEFAULT_SIMULATOR_VOICE_FLOW_RULES =
  'AKIŞ YÖNETİMİ: Karşılama mesajını söyledikten sonra DUR ve karşı tarafın konuşmasını bekle. Karşı taraf konuştuğunda veya her soruya yanıt verdiğinde önce akisBilgisiGuncelle aracını çağır, araçtan gelen sıradaki TEK görevi/soruyu uygula ve tekrar karşı tarafın konuşmasını bekle. Karşı taraf yanıt vermeden asla bir sonraki soruya geçme. Bilgi bankasında aranacak sorular için bilgiBankasindaAra aracını kullan.'

const SIM_WHATSAPP_SKIP_KEYS = new Set(['prompt.scope', 'prompt.service_flow', 'prompt.general_rules'])

async function simulatorBusinessContext(clinicId: string | undefined, direction: string): Promise<string> {
  const includeMap = direction !== 'whatsapp' || (await getSetting('ai.whatsapp.allow_location_sharing', clinicId)) !== 'false'
  return businessProfileContext(clinicId, includeMap)
}

/** Kliniğin (yoksa platformun) sistem talimatlarını sırayla birleştirir. Salt okunur. */
async function buildClinicInstructions(clinicId: string | undefined, direction: string, greeting: string): Promise<string> {
  const parts: string[] = []
  const template = currentBusinessTemplate()
  const isWhatsApp = direction === 'whatsapp'
  for (const key of PROMPT_SECTION_KEYS) {
    if (key === 'prompt.appointment_rules') continue
    if (isWhatsApp && SIM_WHATSAPP_SKIP_KEYS.has(key)) continue
    let value = ''
    try { value = await getPromptTemplate(key, clinicId) } catch { value = '' }
    if (!value) continue
    if (key === 'prompt.rag_template' && value.trim() === (getDefaultPromptValue(key, template) || '').trim()) continue
    if (key === 'prompt.greeting_flow') {
      if (direction === 'outbound') {
        value = (await getPromptTemplate('prompt.outbound_greeting_flow', clinicId).catch(() => '')) || value
      } else if (direction === 'whatsapp') {
        value = (await getPromptTemplate('prompt.whatsapp_greeting_flow', clinicId).catch(() => '')) || value
      }
      value = renderPromptTemplate(value, { greeting })
    }
    parts.push(value)
  }
  return parts.join('\n\n')
}

/** Taslak FIELD düğümlerinin dinamik tablo seçeneklerini/ilişki başlıklarını AI Sorusuna dokunmadan canlı yükler. */
async function hydrateDraftSimulatorNodes(rawNodes: FlowNode[], clinicId: string | undefined): Promise<FlowNode[]> {
  if (!clinicId || rawNodes.length === 0) return rawNodes
  try {
    const { hydrateFlowFieldDynamicOptions } = await import('../db/repositories/dynamic-tables')
    const hydratedMap = await hydrateFlowFieldDynamicOptions(rawNodes, clinicId)
    if (hydratedMap.size === 0) return rawNodes
    return rawNodes.map(node => {
      const meta = hydratedMap.get(node.id)
      if (!meta || node.type !== 'FIELD') return node
      const nextData = { ...node.data, allowMultipleSelection: meta.allowMultiple }
      if (meta.options.length > 0) {
        nextData.enumValues = meta.options
        nextData.fieldType = 'enum'
      } else if (meta.columnType === 'relation' && (!Array.isArray(node.data.enumValues) || node.data.enumValues.length === 0)) {
        nextData.fieldType = 'text'
      }
      return { ...node, data: nextData }
    })
  } catch {
    return rawNodes
  }
}

function nodeHasUserIntentRule(node: FlowNode): boolean {
  if (node.data.conditionField === 'user_intent' || node.data.operator === 'intent') return true
  const rules = Array.isArray(node.data.rules) ? node.data.rules : []
  return rules.some((r: any) => r?.field === 'user_intent' || r?.operator === 'intent')
}

/** Taslak akış için sesli oturum ayarı. Kliniğin anahtarı, yoksa ortak yedek anahtar kullanılır. */
async function buildVoiceConfig(req: FlowSimulationRequest, clinicId: string | undefined): Promise<SimulatorVoiceConfig> {
  let apiKey = ''
  try {
    apiKey = (await resolveClinicGeminiKey(clinicId)).apiKey
  } catch {
    return { available: false, message: NO_AI_MESSAGE }
  }
  const direction = req.direction || 'inbound'
  const greeting = await resolveGreeting(direction)
  const saved = await getAiModel().catch(() => null)
  const envLiveModel = process.env.GEMINI_LIVE_MODEL || ''
  const model = isLiveModel(saved) ? saved : isLiveModel(envLiveModel) ? envLiveModel : DEFAULT_LIVE_MODEL
  const hydratedNodes = await hydrateDraftSimulatorNodes(Array.isArray(req.nodes) ? req.nodes : [], clinicId)
  const flowPrompt = flowToPromptText({
    id: 'sim', name: 'simulation', nodes: hydratedNodes, edges: Array.isArray(req.edges) ? req.edges : [],
    isActive: true, createdAt: '', updatedAt: '',
  })
  const [instructions, rawVoiceFlowRules, voiceSettings] = await Promise.all([
    buildClinicInstructions(clinicId, direction, greeting),
    getPromptTemplate('prompt.simulator_voice_flow_rules', clinicId).catch(() => ''),
    import('./voice-settings').then(m => m.resolveVoiceSettings(clinicId)).catch(() => null),
  ])
  const voiceFlowRules = renderPromptTemplate(rawVoiceFlowRules.trim() || DEFAULT_SIMULATOR_VOICE_FLOW_RULES, {}).trim() || DEFAULT_SIMULATOR_VOICE_FLOW_RULES
  let ragContext = ''
  try {
    const docs = await retrieveTopK('kliniğin genel bilgileri, çalışma saatleri, hizmetler', 5, direction)
    if (docs.length > 0) ragContext = await buildRagPrompt(docs)
  } catch { /* bilgi bankası isteğe bağlı */ }
  const offTopicRule = voiceSettings
    ? (await import('./voice-settings')).buildOffTopicPromptRule(voiceSettings.offTopicMaxStrikes, voiceSettings.offTopicCloseMessage)
    : ''
  let profileContext = ''
  try {
    profileContext = await simulatorBusinessContext(clinicId, direction)
  } catch (error) {
    console.error('[FlowSimulator] İşletme bilgileri okunamadı:', error)
  }
  const systemPrompt = wrapWithTurkishLanguageLock(`BUGÜNÜN TARİHİ: ${getTodayIso()}. Bu bir SİMÜLASYONDUR; hiçbir kayıt gerçekten oluşturulmaz.

${instructions}

${flowPrompt}

${voiceFlowRules}${offTopicRule ? `\n\n${offTopicRule}` : ''}${ragContext}${profileContext ? `\n\n${profileContext}` : ''}`)
  return {
    available: true,
    apiKey,
    model,
    voiceName: voiceSettings?.voiceName || 'Aoede',
    thinkingLevel: voiceSettings?.thinkingLevel || 'LOW',
    turnDetectionMode: voiceSettings?.turnDetectionMode || 'semantic',
    noiseFilterMode: voiceSettings?.noiseFilterMode || 'rnnoise',
    callMaxDuration: voiceSettings?.callMaxDuration || 600,
    offTopicMaxStrikes: voiceSettings?.offTopicMaxStrikes || 2,
    offTopicCloseMessage: voiceSettings?.offTopicCloseMessage,
    systemPrompt,
    greeting,
  }
}

export async function runFlowSimulationStep(req: FlowSimulationRequest): Promise<FlowSimulationResponse> {
  const clinicId = currentClinicId() || undefined
  if (req.kind === 'sesli_ayar') {
    return { ...emptyState(req), voiceConfig: await buildVoiceConfig(req, clinicId) }
  }
  if (req.kind === 'sesli_bilgi') {
    const query = (req.userMessage || '').trim()
    let titles: string[] = []
    let text = ''
    try {
      const docs = query ? await searchKnowledge(query, { limit: 3, direction: req.direction || 'inbound' }) : []
      titles = docs.map(d => d.documentName)
      text = docs.map(d => `${d.documentName}:\n${d.chunkText}`).join('\n\n')
    } catch (error) {
      console.error('[FlowSimulator] Bilgi bankası okunamadı:', error)
    }
    return { ...emptyState(req), usedKnowledgeTitles: titles, toolResult: { sonuc: text || 'Bilgi bankasında ilgili kayıt bulunamadı.' } }
  }
  return runStep(req, clinicId)
}

async function runStep(req: FlowSimulationRequest, clinicId: string | undefined): Promise<FlowSimulationResponse> {
  const direction = req.direction || 'inbound'
  const nodes = await hydrateDraftSimulatorNodes(Array.isArray(req.nodes) ? req.nodes : [], clinicId)
  const edges = Array.isArray(req.edges) ? req.edges : []
  const nodeMap = new Map(nodes.map(n => [n.id, n]))
  const fields: Record<string, string> = { ...(req.fields || {}) }
  const extractedFields: Record<string, string> = {}
  const visitedNodeIds = [...(req.visitedNodeIds || [])]
  const visitedEdgeIds = [...(req.visitedEdgeIds || [])]
  const logs: SimulationMessage[] = []
  const usedKnowledgeTitles: string[] = []

  const ai = await getGeminiClient(clinicId).catch(() => null)
  const modelName = process.env.GEMINI_SIMULATION_MODEL || process.env.GEMINI_TEXT_MODEL || 'gemini-3.5-flash-lite'

  const userMessage = (req.userMessage || '').trim()
  let followupPrompt: string | undefined
  let currId: string | null = req.currentNodeId ?? nodes.find(n => n.type === 'START')?.id ?? null

  // 1. Check Global Keyword Triggers first if user sent a message
  let matchedGlobalFound = false
  if (userMessage) {
    const lowMsg = userMessage.toLocaleLowerCase('tr-TR')
    const matchedGlobal = nodes.find(n => {
      if (n.type !== 'ACTION') return false
      const kwRaw = String(n.data.triggerKeywords || '')
      const kwList = kwRaw.split(/[,;|\n]+/).map(k => k.trim().toLocaleLowerCase('tr-TR')).filter(Boolean)
      return kwList.some(k => lowMsg.includes(k))
    })

    if (matchedGlobal) {
      matchedGlobalFound = true
      currId = matchedGlobal.id
      if (!visitedNodeIds.includes(matchedGlobal.id)) visitedNodeIds.push(matchedGlobal.id)
      const actLabel = ACTION_LABELS[String(matchedGlobal.data.action || '')] || matchedGlobal.data.label || 'İşlem'
      logs.push({
        role: 'action',
        text: `⚡ GLOBAL TETİKLEYİCİ EŞLEŞTİ: ${actLabel}`,
      })
    }
  }

  // 2. If user sent a message, run AI extraction (fields + user_intent) & RAG lookup
  let ragContext = ''
  let aiIntentMatched: boolean | undefined = undefined

  if (userMessage && !matchedGlobalFound) {
    try {
      const docs = await searchKnowledge(userMessage, { limit: 3, direction })
      if (docs.length > 0) {
        usedKnowledgeTitles.push(...docs.map(d => d.documentName))
        ragContext = docs.map(d => `${d.documentName}:\n${d.chunkText}`).join('\n\n')
      }
    } catch (error) {
      console.error('[FlowSimulator] Bilgi bankası okunamadı:', error)
    }

    const fieldNodes = nodes.filter(n => n.type === 'FIELD' && n.data.fieldName)
    const activeNode = currId ? nodeMap.get(currId) : undefined

    if (ai) {
      try {
        const fieldSchemaProps: Record<string, any> = {}
        for (const fn of fieldNodes) {
          const fName = String(fn.data.fieldName!)
          const readable =
            fn.data.sourceTableName && fn.data.sourceColumnName
              ? `${fn.data.sourceTableName} · ${fn.data.sourceColumnName}`
              : fn.data.label || fName
          const typeGuide =
            fn.data.fieldType === 'date' || fName === 'tarih'
              ? `Bugün ${getTodayIso()}. YYYY-MM-DD formatına çevir.`
              : fn.data.fieldType === 'time' || fName === 'saat'
              ? 'HH:MM (24 saat) formatına çevir.'
              : fn.data.fieldType === 'boolean'
              ? 'Olumlu/evet ise "true", olumsuz/hayır ise "false" yaz.'
              : fn.data.fieldType === 'number'
              ? 'Sadece sayısal değer yaz.'
              : fn.data.fieldType === 'enum' && fn.data.enumValues?.length
              ? fn.data.allowMultipleSelection || fn.data.sourceColumnType === 'multiselect'
                ? `Seçeneklerden uygun olanları seç (birden fazlaysa virgülle ayır): ${fn.data.enumValues.join(', ')}.`
                : `Seçeneklerden en uygun olanı seç: ${fn.data.enumValues.join(', ')}.`
              : ''
          fieldSchemaProps[fName] = {
            type: Type.STRING,
            description: `${readable}${fn.data.description ? ` — Soru: ${fn.data.description}` : ''}. ${typeGuide}`.trim(),
          }
        }

        const intentCondNodes = nodes.filter(
          n => n.type === 'CONDITION' && nodeHasUserIntentRule(n)
        )

        const extractionResult = await ai.models.generateContent({
          model: modelName,
          contents: [
            {
              role: 'user',
              parts: [
                {
                  text: `Bugünün tarihi: ${getTodayIso()}.
Şu anki aktif adım: ${activeNode ? JSON.stringify({ id: activeNode.id, type: activeNode.type, data: activeNode.data }) : 'Yok'}.
Mevcut toplanmış alanlar: ${JSON.stringify(fields)}.
${intentCondNodes.length > 0 ? `Kontrol edilecek özel niyet koşulu: "${intentCondNodes.map(n => n.data.conditionValue).join(' | ')}"` : ''}
Kullanıcının son mesajı: "${userMessage}"

Görev:
1. Yalnızca kullanıcının son mesajında AÇIKÇA söylediği alanları (fields) JSON içinde doldur; kullanıcının henüz söylemediği alanları KESİNLİKLE tahmin etme veya doldurma. Eğer şu anki aktif adım bir FIELD ise ve kullanıcı kısa bir yanıt verdiyse (ör. sadece isim, sadece saat, sadece puan), o yanıtı yalnızca aktif adımın fieldName alanına ata.
2. Eğer özel niyet koşulu varsa, kullanıcının mesajının bu niyeti taşıyıp taşımadığını intentMatched (true/false) olarak belirt.`,
                },
              ],
            },
          ],
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                fields: {
                  type: Type.OBJECT,
                  properties: fieldSchemaProps,
                },
                intentMatched: {
                  type: Type.BOOLEAN,
                  description: 'Kullanıcı mesajı özel niyet koşulunu karşılıyor mu?',
                },
              },
            },
          },
        })

        const extractionMeta = (extractionResult as any).usageMetadata
        if (extractionMeta) {
          void recordAiTokenUsage({
            clinicId,
            source: 'simulator',
            promptTokens: Number(extractionMeta.promptTokenCount ?? 0),
            responseTokens: Number(extractionMeta.candidatesTokenCount ?? 0),
            totalTokens: Number(extractionMeta.totalTokenCount ?? 0),
            callCount: 1,
          })
        }
        const parsed = JSON.parse(extractionResult.text || '{}')
        if (parsed.fields && typeof parsed.fields === 'object') {
          for (const [k, v] of Object.entries(parsed.fields)) {
            if (typeof v === 'string' && v.trim()) {
              fields[k] = v.trim()
              extractedFields[k] = v.trim()
            }
          }
        }
        if (typeof parsed.intentMatched === 'boolean') {
          aiIntentMatched = parsed.intentMatched
          fields.user_intent = String(parsed.intentMatched)
        }
      } catch (err) {
        console.warn('[FlowSimulator] AI alan çıkarımı yedek moda geçti:', err)
      }
    }

    // Fallback direct assignment if active node is FIELD and AI didn't extract it
    if (activeNode?.type === 'FIELD' && activeNode.data.fieldName) {
      const fName = String(activeNode.data.fieldName)
      if (!extractedFields[fName] && !fields[fName]) {
        fields[fName] = userMessage
        extractedFields[fName] = userMessage
      }
    }
  }

  // 3. If manualBranch was clicked on a CONDITION node
  if (req.manualBranch && currId) {
    const condNode = nodeMap.get(currId)
    if (condNode?.type === 'CONDITION') {
      const outEdge = edges.find(e => e.source === condNode.id && e.sourceHandle === req.manualBranch)
      logs.push({
        role: 'system',
        text: `🔀 Koşul Dalı Seçildi: ${req.manualBranch === 'true' ? '✅ EVET (Yeşil Yol)' : '❌ HAYIR (Kırmızı Yol)'}`,
      })
      if (outEdge) {
        if (req.manualBranch === 'true' && condNode.data.stockRepeat) resetStockRepeatFields(condNode, fields)
        if (!visitedEdgeIds.includes(outEdge.id)) visitedEdgeIds.push(outEdge.id)
        currId = outEdge.target
      }
    }
  }

  // 3.5. Simülasyonda telefon numarası girildiyse veri tablolarından salt okunur (DB'yi değiştirmeden) alanları doldur
  const simClinicId = currentClinicId()
  if (simClinicId) {
    const phoneSource =
      fields.telefon ||
      Object.entries(fields).find(([k]) => /__(telefon|tel|gsm|cep)/i.test(k))?.[1] ||
      ''
    const phoneDigits = String(phoneSource || '').replace(/\D/g, '').slice(-10)
    if (phoneDigits.length === 10 && fields._simHydratedPhone !== phoneDigits) {
      try {
        const { lookupDynamicFieldsByPhone } = await import('../db/repositories/dynamic-tables')
        const hydrated = await lookupDynamicFieldsByPhone(phoneDigits, simClinicId)
        fields._simHydratedPhone = phoneDigits
        if (hydrated._dynamicKnownCaller === 'true' && !fields.kayitli) {
          fields.kayitli = 'true'
        }
        if (typeof hydrated._dynamicCallerName === 'string' && hydrated._dynamicCallerName && !fields.musteri_adi) {
          fields.musteri_adi = hydrated._dynamicCallerName
        }
        if (typeof hydrated._dynamicSummary === 'string' && hydrated._dynamicSummary) {
          fields._dynamicSummary = hydrated._dynamicSummary
        }
        for (const [hk, hv] of Object.entries(hydrated)) {
          if (hk === '_dynamicKnownCaller' || hk === '_dynamicCallerName' || hk === '_dynamicSummary') continue
          if (fields[hk] === undefined || fields[hk] === '') {
            fields[hk] = Array.isArray(hv) ? hv.join(', ') : String(hv ?? '')
          }
        }
      } catch {}
    }
  }

  // 3.6. WhatsApp Canlı Test görsel simülasyonu (salt okunur — DB'ye yazmaz, Vision çağrısı yapmaz)
  let simulatedImageContext = ''
  const simImageRaw = String(req.simulatedImageText || '').trim()
  if (simImageRaw) {
    const { findWhatsAppImageLookupActionConfig } = await import('./whatsapp-image-pipeline')
    const { matchImageInsightsToTables } = await import('./image-table-matcher')
    const imgCfg = findWhatsAppImageLookupActionConfig(nodes, edges)
    const tokens = simImageRaw
      .split(/[\s,;|\n]+/)
      .map(t => t.trim())
      .filter(Boolean)
    const codes = tokens.filter(t => /\d/.test(t) && t.length >= 2).slice(0, 6)
    const keywords = tokens.filter(t => t.length >= 2 && !codes.includes(t)).slice(0, 6)
    const insights = {
      okunanMetin: simImageRaw,
      kodlar: codes.length > 0 ? codes : [simImageRaw],
      anahtarKelimeler: keywords,
      gorselAciklamasi: 'Canlı test görsel simülasyonu',
      muhtemelNiyet: 'görsel sorgusu',
    }

    let matchedSummary: {
      matches: Array<{ tablo: string; kayit: Record<string, unknown> }>
      fieldPatch: Record<string, unknown>
    } = { matches: [], fieldPatch: {} }

    if (simClinicId) {
      try {
        matchedSummary = await matchImageInsightsToTables({
          clinicId: simClinicId,
          insights,
          tableIdOrName: imgCfg?.targetTableId,
          columnIds: imgCfg?.targetColumnIds,
        })
      } catch {}
    }

    const matchedTables = Array.from(new Set(matchedSummary.matches.map(m => m.tablo)))
    fields['image.hasImage'] = 'true'
    fields['image.readable'] = 'true'
    fields['image.matched'] = matchedSummary.matches.length > 0 ? 'true' : 'false'
    fields['image.readText'] = simImageRaw
    fields['image.codes'] = insights.kodlar.join(', ')
    fields['image.matchedTable'] = matchedTables[0] || ''
    extractedFields['image.readText'] = simImageRaw
    extractedFields['image.matched'] = fields['image.matched']

    for (const [pk, pv] of Object.entries(matchedSummary.fieldPatch)) {
      if (pv !== undefined && pv !== null) {
        fields[pk] = Array.isArray(pv) ? pv.join(', ') : String(pv)
      }
    }

    const scopeLabel = imgCfg?.targetTableName
      ? `"${imgCfg.targetTableName}"${imgCfg.targetColumnNames?.length ? ` (${imgCfg.targetColumnNames.join(', ')})` : ''} tablosunda`
      : 'tüm veri tablolarında'
    if (matchedSummary.matches.length > 0) {
      const matchLines = matchedSummary.matches
        .map(m => {
          const cols = Object.entries(m.kayit)
            .filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== '')
            .slice(0, 6)
            .map(([k, v]) => `${k}: ${String(v)}`)
            .join(', ')
          return `- [${m.tablo}] ${cols}`
        })
        .join('\n')
      logs.push({
        role: 'system',
        text: `📷 Görsel Simülasyonu (${scopeLabel}): ✅ ${matchedSummary.matches.length} kayıt eşleşti (${matchedTables.join(', ')})\n${matchLines}`,
      })
      simulatedImageContext = `GÖRSEL SİMÜLASYONU EŞLEŞEN KAYITLAR (CANLI VERİTABANI — Yalnızca bu değerlerle yanıt ver):\n${matchLines}${imgCfg?.imageFoundReply ? `\nYanıt talimatı: ${imgCfg.imageFoundReply}` : ''}`
    } else {
      logs.push({
        role: 'system',
        text: `📷 Görsel Simülasyonu (${scopeLabel}): ❌ "${simImageRaw}" için eşleşen kayıt bulunamadı.`,
      })
      simulatedImageContext = `GÖRSEL SİMÜLASYONU: "${simImageRaw}" ${scopeLabel} bulunamadı. Uydurma bilgi verme.${imgCfg?.imageNotFoundReply ? `\nYanıt talimatı: ${imgCfg.imageNotFoundReply}` : ''}`
    }

    const imgActionNode =
      nodes.find(n => n.type === 'ACTION' && n.data?.eventTrigger === 'on_whatsapp_image') ??
      nodes.find(n => n.type === 'ACTION' && n.data?.action === 'lookup_whatsapp_image')
    if (imgActionNode) {
      currId = imgActionNode.id
    }
  }

  // 4. Advance through the flow graph
  let completed = false
  let stoppedNode: FlowNode | undefined = undefined
  let activeIncomingEdge: FlowEdge | undefined = currId
    ? edges.find(e => e.target === currId && visitedEdgeIds.includes(e.id))
    : undefined
  const triggeredActions: FlowNode[] = []
  const prevVisitedSet = new Set(req.visitedNodeIds || [])
  const greetingText = await resolveGreeting(direction)

  let startedFromStartNode = false
  let addressInfoOnly = false
  const hasWebLocationNode = direction === 'web' && nodes.some(n => n.type === 'ACTION' && n.data?.action === 'send_web_location')
  const hasWhatsAppLocationNode = direction === 'whatsapp' && nodes.some(n => n.type === 'ACTION' && n.data?.action === 'send_whatsapp_location')
  if ((direction === 'web' || direction === 'whatsapp') && userMessage && !req.manualBranch && !req.skipReply) {
    const activeStart = currId ? nodeMap.get(currId) : undefined
    const isStartOrIdle = !activeStart || activeStart.type === 'START'
    const isPureLocationInquiry =
      /(neredesiniz|nerde(siniz)?|adres(iniz)?|yol\s*tarif|konum(unuz)?|nas[ıi]l\s*gel|harita)/i.test(userMessage) &&
      !/randevu/i.test(userMessage)
    if (isStartOrIdle && isPureLocationInquiry) {
      addressInfoOnly = true
      stoppedNode = activeStart
      logs.push({
        role: 'system',
        text: hasWebLocationNode
          ? '📍 Adres/konum sorusu algılandı: Kayıtlı adres tarifi doğrudan paylaşılır; müşteri WhatsApp gönderimi isterse telefon ve onay alınır (randevu akışı başlatılmaz).'
          : hasWhatsAppLocationNode
            ? '📍 Adres/konum sorusu algılandı: Kayıtlı konum pimi ve adres tarifi WhatsApp sohbetine doğrudan gönderilir (randevu akışı başlatılmaz).'
            : '📍 Adres/konum sorusu algılandı: Kayıtlı adres tarifi doğrudan paylaşılır (randevu akışı başlatılmaz).',
      })
    }
  }

  for (let guard = 0; !addressInfoOnly && guard < nodes.length + 4; guard++) {
    if (!currId) break
    const node = nodeMap.get(currId)
    if (!node) break
    if (!visitedNodeIds.includes(node.id)) visitedNodeIds.push(node.id)

    if (node.type === 'START') {
      startedFromStartNode = true
      const outEdge = edges.find(e => e.source === node.id)
      if (!outEdge) {
        stoppedNode = node
        logs.push({ role: 'system', text: '⚠️ Karşılama adımından sonra bağlı bir adım bulunmuyor.' })
        break
      }
      if (!userMessage && !req.manualBranch && !req.skipReply) {
        stoppedNode = node
        logs.push({
          role: 'system',
          text: '⏳ Karşılama mesajı söylendi — müşterinin konuşması bekleniyor (müşteri yanıt verdikten sonra sıradaki adıma geçilir).',
        })
        break
      }
      if (!visitedEdgeIds.includes(outEdge.id)) visitedEdgeIds.push(outEdge.id)
      activeIncomingEdge = outEdge
      if (resolveEdgeFlowMode(outEdge) === 'strict') {
        logs.push({ role: 'system', text: '🎯 Sıkı Konuşma Geçişi: Hedef adım tamamlanana kadar konudan sapma engellenir.' })
      }
      currId = outEdge.target
      continue
    }

    if (node.type === 'FIELD') {
      if (node.data.lookupResult) {
        followupPrompt = lookupFollowup(node, fields, req.currentNodeId === node.id)
        if (followupPrompt) {
          if (node.data.fieldName) delete fields[node.data.fieldName]
          stoppedNode = node
          break
        }
      } else if (!isFieldSatisfied(node, fields)) {
        stoppedNode = node
        break
      }
      const outEdge = edges.find(e => e.source === node.id)
      if (!outEdge) {
        stoppedNode = node
        break
      }
      if (!visitedEdgeIds.includes(outEdge.id)) visitedEdgeIds.push(outEdge.id)
      activeIncomingEdge = outEdge
      if (resolveEdgeFlowMode(outEdge) === 'strict') {
        logs.push({ role: 'system', text: '🎯 Sıkı Konuşma Geçişi: Hedef adım tamamlanana kadar konudan sapma engellenir.' })
      }
      currId = outEdge.target
      continue
    }

    if (node.type === 'CONDITION') {
      const condField = String(node.data.conditionField || '')
      // If user_intent and no userMessage yet, pause at the condition node
      if (nodeHasUserIntentRule(node) && !userMessage && !req.manualBranch) {
        stoppedNode = node
        logs.push({
          role: 'system',
          text: `🔀 Özel Niyet Koşulu: "${node.data.conditionValue || ''}" — Bir müşteri mesajı yazarak yapay zekanın hangi dala yönlendirdiğini test edin.`,
        })
        break
      }

      if (simClinicId) {
        try {
          const { hydrateDynamicConditionLookups } = await import('../db/repositories/dynamic-tables')
          const condPatch = await hydrateDynamicConditionLookups({
            clinicId: simClinicId,
            node,
            fields,
          })
          for (const [ck, cv] of Object.entries(condPatch)) {
            if (cv !== undefined && cv !== null && (node.data.stockLookup || node.data.dynamicLookup || fields[ck] === undefined)) {
              fields[ck] = Array.isArray(cv) ? cv.join(', ') : String(cv)
            }
          }
        } catch {}
      }

      const matched = evaluateDeterministicCondition(node, fields, aiIntentMatched, direction)
      if (matched && node.data.stockRepeat) resetStockRepeatFields(node, fields)
      const branch = matched ? 'true' : 'false'
      const condDisplay =
        node.data.label ||
        (node.data.sourceColumnId === '__row_exists__' && node.data.sourceTableName
          ? `${node.data.sourceTableName} · Bu tabloda kayıtlı mı?`
          : node.data.sourceTableName && node.data.sourceColumnName
          ? `${node.data.sourceTableName} · ${node.data.sourceColumnName}`
          : condField || 'koşul')
      logs.push({
        role: 'system',
        text: `🔀 Koşul Değerlendirildi (${condDisplay}): ${matched ? '✅ EVET (Yeşil Yol)' : '❌ HAYIR (Kırmızı Yol)'}`,
      })
      const outEdge = edges.find(e => e.source === node.id && e.sourceHandle === branch)
      if (!outEdge) {
        stoppedNode = node
        logs.push({ role: 'system', text: `⚠️ Koşulun "${matched ? 'Evet' : 'Hayır'}" çıkışı hiçbir adıma bağlı değil!` })
        break
      }
      if (!visitedEdgeIds.includes(outEdge.id)) visitedEdgeIds.push(outEdge.id)
      activeIncomingEdge = outEdge
      if (resolveEdgeFlowMode(outEdge) === 'strict') {
        logs.push({ role: 'system', text: '🎯 Sıkı Konuşma Geçişi: Hedef adım tamamlanana kadar konudan sapma engellenir.' })
      }
      currId = outEdge.target
      continue
    }

    if (node.type === 'ACTION') {
      const act = String(node.data.action || '')
      if (act === 'set_variable' && node.data.variableName) {
        const varVal = renderFlowTemplate(String(node.data.variableValue ?? ''), fields)
        fields[node.data.variableName] = varVal
        extractedFields[node.data.variableName] = varVal
      }
      if (act === 'switch_prompt') {
        const instr = renderFlowTemplate(String(node.data.promptInstruction || node.data.message || ''), fields)
        if (instr) fields.activePromptOverride = instr
      }
      if ((act === 'wait_reprompt' || act === 'wait') && !prevVisitedSet.has(node.id)) {
        stoppedNode = node
        break
      }
      if ((act === 'transfer_call' || act === 'transfer') && node.data.requireConfirmation !== false && String(node.data.confirmationQuestion || '').trim()) {
        const confirmKey = `_transferConfirm_${node.id}`
        if (fields[confirmKey] !== 'confirmed' && fields[confirmKey] !== 'declined') {
          if (fields[confirmKey] === 'asked' && userMessage) {
            const lowerMsg = userMessage.toLocaleLowerCase('tr-TR')
            const isNegative = /\b(hayır|hayir|değil|degil|istemiyorum|vazgeçtim|vazgectim|gerek yok|aktarma)\b/i.test(lowerMsg)
            if (isNegative) {
              fields[confirmKey] = 'declined'
              logs.push({
                role: 'system',
                text: `❌ Kullanıcı aktarımı reddetti — aktarım iptal edildi.`,
              })
              const outEdge = edges.find(e => e.source === node.id)
              if (!outEdge) {
                stoppedNode = node
                completed = true
                break
              }
              if (!visitedEdgeIds.includes(outEdge.id)) visitedEdgeIds.push(outEdge.id)
              currId = outEdge.target
              continue
            }
            fields[confirmKey] = 'confirmed'
            logs.push({
              role: 'system',
              text: `✅ Kullanıcı aktarımı onayladı.`,
            })
          } else {
            fields[confirmKey] = 'asked'
            stoppedNode = node
            logs.push({
              role: 'system',
              text: `❓ Aktarım Onay Sorusu Soruluyor: "${String(node.data.confirmationQuestion).trim()}" — Kullanıcının onayı bekleniyor.`,
            })
            break
          }
        }
      }
      triggeredActions.push(node)
      const actTitle = ACTION_LABELS[act] || node.data.label || act
      const visibleFields = Object.fromEntries(
        Object.entries(fields).filter(([k]) => !k.startsWith('_')),
      )
      logs.push({
        role: 'action',
        text: `⚡ İŞLEM TETİKLENDİ: ${actTitle}\nToplanan Veriler: ${JSON.stringify(visibleFields)}`,
      })
      const outEdge = edges.find(e => e.source === node.id)
      if (!outEdge) {
        stoppedNode = node
        completed = true
        break
      }
      if (!visitedEdgeIds.includes(outEdge.id)) visitedEdgeIds.push(outEdge.id)
      currId = outEdge.target
      continue
    }

    if (node.type === 'END') {
      stoppedNode = node
      completed = true
      break
    }
  }

  // 5. Generate Natural AI Response for the current state
  const flowPrompt = flowToPromptText({
    id: 'sim',
    name: 'simulation',
    nodes,
    edges,
    isActive: true,
    createdAt: '',
    updatedAt: '',
  })

  const buildActionOutcomeText = (actionNode: FlowNode): string => {
    const act = String(actionNode.data.action || '')
    const target = String(actionNode.data.transferNumber || 'Resepsiyon')
    const msg = renderFlowTemplate(String(actionNode.data.message || ''), fields)
    if (act === 'transfer_call' || act === 'transfer') {
      return `Aramanızı ${target} yetkili hattına aktarıyorum, lütfen hattan ayrılmayın.`
    }
    if (act === 'save_appointment_pending' || act === 'randevuOlustur') {
      return `Randevu talebiniz (${fields.tarih || 'belirtilen tarih'} ${fields.saat || ''}) başarıyla oluşturuldu.`
    }
    if (act === 'save_patient_note' || act === 'notBirak') {
      return 'Notunuz kaydedildi ve yetkililere iletildi.'
    }
    if (act === 'send_wa_location' || act === 'send_web_location' || act === 'send_whatsapp_location') {
      return 'İşletme konumumuz WhatsApp üzerinden telefonunuza gönderildi.'
    }
    if (act === 'send_wa_message' || act === 'send_sms') {
      return msg || 'Bilgilendirme mesajınız gönderildi.'
    }
    if (act === 'end_call') {
      return msg || 'Görüşmemizi sonlandırıyorum, iyi günler dileriz.'
    }
    if (act === 'save_record') {
      return `${actionNode.data.targetTableName ? `${actionNode.data.targetTableName} veri tablosuna` : 'Veri tablosuna'} kayıt simülasyonu tamamlandı (gerçek veritabanına yazılmadı).`
    }
    if (act === 'lookup_whatsapp_image') {
      const tbl = actionNode.data.targetTableName ? `“${actionNode.data.targetTableName}” tablosunda` : 'veri tablolarında'
      return `Gönderilen görseldeki yazı ve kodlar okunup ${tbl} arandı.`
    }
    return `${ACTION_LABELS[act] || act} işlemi tamamlandı.`
  }

  const triggeredActionSummary = triggeredActions.map(buildActionOutcomeText).filter(Boolean).join(' ')

  let stepInstruction = ''
  if (addressInfoOnly) {
    stepInstruction = hasWebLocationNode
      ? 'Müşteri işletmenin adresini, konumunu veya yol tarifini sordu. Kayıtlı Tam Adres Tarifi veya adresi doğrudan söyle ve bekle. Randevu için ad, telefon veya tarih isteme. Eğer müşteri konumu WhatsApp üzerinden göndermeni açıkça istediyse alıcı telefon numarasını, birden fazla şube varsa şube seçimini ve gönderim onayını sor.'
      : hasWhatsAppLocationNode
        ? 'Müşteri WhatsApp sohbetinde işletmenin adresini, konumunu veya haritasını sordu. Birden fazla şube varsa hangi şubeyi istediğini sor; tek şube varsa kayıtlı konum pimini gönderdiğini belirterek Tam Adres Tarifi ve harita bilgisini paylaş, bekle. Randevu akışını başlatma.'
        : 'Müşteri yalnızca işletmenin adresini, konumunu veya yol tarifini sordu. Kayıtlı Tam Adres Tarifi veya adresi doğrudan söyle ve bekle. Randevu akışını başlatma; ad, telefon veya tarih isteme.'
  } else if (stoppedNode?.type === 'START') {
    stepInstruction = `Yalnızca şu karşılama mesajını söyle: "${greetingText}". Karşılamayı söyledikten sonra DUR ve müşterinin konuşmasını bekle; başka soru sorma.`
  } else if (followupPrompt) {
    stepInstruction = followupPrompt
  } else if (stoppedNode?.type === 'FIELD') {
    const readableField = readableNodeFieldLabel(stoppedNode)
    stepInstruction = stoppedNode.data.stockResponses
      ? `Müşteriye şu yanıtı ve soruyu ilet: "${stockQuestionMessage(stoppedNode, fields)}" Ardından cevabını bekle.`
      : `${triggeredActionSummary ? `Önce şu işlemin gerçekleştiğini belirt: "${triggeredActionSummary}". Ardından ` : ''}Şu anki akış adımında müşteriden YALNIZCA "${readableField}" (${stoppedNode.data.fieldName}) bilgisini istemelisin. Sorulacak soru: "${stoppedNode.data.description || `${readableField} bilgisini paylaşır mısınız?`}". Bu tek soruyu sorduktan sonra DUR ve müşterinin konuşmasını/cevabını bekle; başka adımın sorusunu peşine ekleme.`
  } else if (stoppedNode?.type === 'CONDITION') {
    stepInstruction = `Şu anki adımda müşterinin niyetini ("${stoppedNode.data.conditionValue}") anlamak için nasıl yardımcı olabileceğini sor ve müşterinin konuşmasını bekle.`
  } else if (stoppedNode?.type === 'ACTION' && (stoppedNode.data.action === 'wait_reprompt' || stoppedNode.data.action === 'wait')) {
    const waitMsg = stoppedNode.data.lookupResult
      ? flowEndMessage(stoppedNode, fields)
      : renderFlowTemplate(String(stoppedNode.data.message || 'Sizi dinliyorum, nasıl yardımcı olabilirim?'), fields)
    stepInstruction = `Müşteriye "${waitMsg}" cümlesini söyle ve konuşmasını bekle.`
  } else if (stoppedNode?.type === 'ACTION' && (stoppedNode.data.action === 'transfer_call' || stoppedNode.data.action === 'transfer') && fields[`_transferConfirm_${stoppedNode.id}`] === 'asked') {
    const confirmQ = renderFlowTemplate(String(stoppedNode.data.confirmationQuestion || 'Sizi yetkili birime aktarmamı ister misiniz?'), fields)
    stepInstruction = `Müşteriye yalnızca şu aktarım onay sorusunu sor: "${confirmQ}" ve cevabını bekle.`
  } else if (stoppedNode?.type === 'END' || completed) {
    const closeMsg = stoppedNode ? flowEndMessage(stoppedNode, fields) : 'Görüşmeyi nazikçe tamamla ve iyi günler dile.'
    stepInstruction = `${triggeredActionSummary ? `Gerçekleşen işlem bilgisini müşteriye söyle: "${triggeredActionSummary}". ` : ''}Akış tamamlandı. Kapanış mesajı: "${closeMsg}".`
  }

  const edgeModeNote = activeIncomingEdge
    ? formatEdgeModeDirective(activeIncomingEdge, flowHasStrictEdges(edges))
    : ''
  if (edgeModeNote && stepInstruction && stoppedNode?.type !== 'END' && !completed) {
    stepInstruction = `${stepInstruction}\n${edgeModeNote}`
  }
  if (simulatedImageContext) {
    stepInstruction = stepInstruction ? `${simulatedImageContext}\n\n${stepInstruction}` : simulatedImageContext
  }

  if (req.skipReply) {
    return {
      currentNodeId: stoppedNode?.id ?? currId,
      visitedNodeIds,
      visitedEdgeIds,
      fields,
      extractedFields,
      logs,
      completed,
      aiPowered: Boolean(ai),
      usedKnowledgeTitles,
      nextInstruction: stepInstruction || 'Akışta sıradaki adıma göre müşteriyle doğal biçimde devam et.',
    }
  }

  if (ai) {
    try {
      const historyContents = (req.history || []).slice(-10).map(h => ({
        role: h.role,
        parts: [{ text: h.text }],
      }))

      const [clinicInstructions, rawSimRules] = await Promise.all([
        buildClinicInstructions(clinicId, direction, greetingText),
        getPromptTemplate('prompt.simulator_system_rules', clinicId).catch(() => ''),
      ])
      const simSystemRules = renderPromptTemplate(rawSimRules.trim() || DEFAULT_SIMULATOR_SYSTEM_RULES, {}).trim() || DEFAULT_SIMULATOR_SYSTEM_RULES
      const sysInstruction = `${simSystemRules}
Bugünün tarihi: ${getTodayIso()}.
${!addressInfoOnly && stoppedNode?.type === 'START' ? `Görüşme yeni başladı. Yalnızca şu karşılama mesajını söyle: "${greetingText}" ve müşterinin konuşmasını bekle; ek soru sorma.` : ''}
${ragContext ? `\nİŞLETME BİLGİ BANKASI (Eğer kullanıcı bir soru sorduysa bu bilgilerle yanıtla):\n${ragContext}\n` : ''}
${clinicInstructions ? `\nİŞLETME TALİMATLARI:\n${clinicInstructions}\n` : ''}
${flowPrompt}

MEVCUT TOPLANAN BİLGİLER: ${JSON.stringify(fields)}
SIRADAKİ ZORUNLU GÖREVİN: ${stepInstruction}`

      const promptTurn = userMessage
        ? `Müşteri şöyle dedi: "${userMessage}". Eğer müşterinin mesajında bir soru varsa önce Bilgi Bankası ile kısaca yanıtla, ardından sıradaki görevi (${stepInstruction}) doğal bir cümleyle uygula.`
        : `Görüşmeyi başlat ve sıradaki görevi (${stepInstruction}) uygula.`

      const gen = await ai.models.generateContent({
        model: modelName,
        contents: [...historyContents, { role: 'user', parts: [{ text: promptTurn }] }],
        config: {
          systemInstruction: wrapWithTurkishLanguageLock(sysInstruction),
          temperature: 0.35,
        },
      })

      const genMeta = (gen as any).usageMetadata
      if (genMeta) {
        void recordAiTokenUsage({
          clinicId,
          source: 'simulator',
          promptTokens: Number(genMeta.promptTokenCount ?? 0),
          responseTokens: Number(genMeta.candidatesTokenCount ?? 0),
          totalTokens: Number(genMeta.totalTokenCount ?? 0),
        })
      }
      const aiText = (gen.text || '').trim()
      if (aiText) {
        logs.push({ role: 'ai', text: `🤖 AI Asistan: ${aiText}` })
        return {
          currentNodeId: stoppedNode?.id ?? currId,
          visitedNodeIds,
          visitedEdgeIds,
          fields,
          extractedFields,
          logs,
          completed,
          aiPowered: true,
          usedKnowledgeTitles,
        }
      }
    } catch (err) {
      console.warn('[FlowSimulator] AI yanıt üretimi yedek moda geçti:', err)
    }
  }

  // Fallback deterministic message if GEMINI_API_KEY is not active
  if (addressInfoOnly) {
    const profileNote = await simulatorBusinessContext(clinicId, direction).catch(() => '')
    logs.push({
      role: 'ai',
      text: profileNote
        ? `🤖 AI Asistan: Kayıtlı adres ve konum bilgilerimiz paylaşıldı. Başka bir konuda yardımcı olabilir miyim?`
        : `🤖 AI Asistan: Adres ve yol tarifi bilgisi kayıtlı değil; lütfen işletme ayarlarından adres veya tam adres tarifi ekleyin.`,
    })
  } else if (startedFromStartNode && !userMessage) {
    logs.push({ role: 'ai', text: `▶ Karşılama: "${greetingText}"` })
  }
  if (triggeredActionSummary) {
    logs.push({
      role: 'ai',
      text: `🤖 AI Asistan: ${triggeredActionSummary}`,
    })
  }
  if (followupPrompt) {
    logs.push({ role: 'ai', text: req.currentNodeId === stoppedNode?.id ? 'Hangi konuda yardımcı olabilirim?' : followupPrompt })
  } else if (stoppedNode?.type === 'FIELD') {
    const readableField = readableNodeFieldLabel(stoppedNode)
    logs.push({
      role: 'ai',
      text: `🤖 AI Sorusu (${readableField}): "${stoppedNode.data.stockResponses ? stockQuestionMessage(stoppedNode, fields) : stoppedNode.data.description || `${readableField} bilgisini paylaşır mısınız?`}"`,
    })
  } else if (stoppedNode?.type === 'ACTION' && (stoppedNode.data.action === 'wait_reprompt' || stoppedNode.data.action === 'wait')) {
    const waitMsg = renderFlowTemplate(String(stoppedNode.data.message || 'Sizi dinliyorum, nasıl yardımcı olabilirim?'), fields)
    logs.push({
      role: 'ai',
      text: `🤖 AI Asistan: "${waitMsg}"`,
    })
  } else if (stoppedNode?.type === 'ACTION' && (stoppedNode.data.action === 'transfer_call' || stoppedNode.data.action === 'transfer') && fields[`_transferConfirm_${stoppedNode.id}`] === 'asked') {
    const confirmQ = renderFlowTemplate(String(stoppedNode.data.confirmationQuestion || 'Sizi yetkili birime aktarmamı ister misiniz?'), fields)
    logs.push({
      role: 'ai',
      text: `🤖 AI Asistan: "${confirmQ}"`,
    })
  } else if (stoppedNode?.type === 'END') {
    logs.push({
      role: 'ai',
      text: `⏹️ [${stoppedNode.data.label || 'Görüşme Tamamlandı'}]: ${flowEndMessage(stoppedNode, fields)}`,
    })
  }

  return {
    currentNodeId: stoppedNode?.id ?? currId,
    visitedNodeIds,
    visitedEdgeIds,
    fields,
    extractedFields,
    logs,
    completed,
    aiPowered: false,
    usedKnowledgeTitles,
  }
}
