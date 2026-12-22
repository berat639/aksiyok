'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Type, type FunctionDeclaration } from '@google/genai'
import { AiLiveSession, type SessionConfig } from '@/lib/ai-live'
import { AudioStreamPlayer, MicrophoneCapture } from '@/lib/audio'
import { isEnglishResponseDetected } from '@/lib/turn-detector'

export type SimulatorVoiceStatus = 'idle' | 'connecting' | 'listening' | 'speaking' | 'error'

export const SIMULATOR_NO_AI_MESSAGE = 'Bu klinik için yapay zeka bağlantısı tanımlı değil.'

export interface SimulatorVoiceOptions {
  direction: 'inbound' | 'outbound' | 'web' | 'whatsapp'
  /** Taslak akış (editördeki hâli). Yayındaki akışa dokunulmaz. */
  nodes: Array<{ id: string; type?: string; position?: unknown; data?: unknown }>
  edges: Array<{ id: string; source: string; target: string; sourceHandle?: string | null; label?: unknown }>
  callerProfile: { kayitli: 'true' | 'false' }
  onTranscript: (e: { role: 'user' | 'assistant'; text: string }) => void
  onNodeVisited: (nodeId: string) => void
  onFieldsChanged: (fields: Record<string, string>) => void
}

type SimState = {
  currentNodeId: string | null
  visitedNodeIds: string[]
  visitedEdgeIds: string[]
  fields: Record<string, string>
}

const NODE_TYPE_MAP: Record<string, string> = {
  startNode: 'START',
  fieldNode: 'FIELD',
  conditionNode: 'CONDITION',
  actionNode: 'ACTION',
  endNode: 'END',
}

function buildFieldSchemaMap(nodes: SimulatorVoiceOptions['nodes']): Record<string, Record<string, unknown>> {
  const props: Record<string, Record<string, unknown>> = {}
  for (const n of nodes) {
    if (n.type !== 'fieldNode' && n.type !== 'FIELD') continue
    const d = (n.data || {}) as Record<string, unknown>
    const key = String(d.fieldName || '').trim()
    if (!key) continue
    const label = String(d.label || key)
    const desc = String(d.description || label)
    const fieldType = String(d.fieldType || 'text')
    const enumValues = Array.isArray(d.enumValues)
      ? d.enumValues.map(v => String(v).trim()).filter(Boolean)
      : []
    const allowMulti = Boolean(d.allowMultipleSelection) || d.sourceColumnType === 'multiselect'
    if (fieldType === 'number') {
      props[key] = { type: Type.NUMBER, description: `${label} — ${desc}` }
    } else if (fieldType === 'boolean') {
      props[key] = { type: Type.BOOLEAN, description: `${label} (Evet=true, Hayır=false) — ${desc}` }
    } else if (enumValues.length > 0 && allowMulti) {
      props[key] = {
        type: Type.STRING,
        description: `${label} — ${desc} (Birden fazla seçim varsa virgülle ayır. Seçenekler: ${enumValues.join(', ')})`,
      }
    } else if (enumValues.length > 0) {
      props[key] = { type: Type.STRING, enum: enumValues, description: `${label} — ${desc}` }
    } else {
      props[key] = { type: Type.STRING, description: `${label} — ${desc}` }
    }
  }
  return props
}

function buildSimulatorToolDeclarations(
  nodes: SimulatorVoiceOptions['nodes'],
  direction: SimulatorVoiceOptions['direction'],
): FunctionDeclaration[] {
  const dynamicFieldProps = buildFieldSchemaMap(nodes)
  const hasWebLocationNode =
    direction === 'web' &&
    nodes.some(n => (n.type === 'actionNode' || n.type === 'ACTION') && (n.data as Record<string, unknown>)?.action === 'send_web_location')
  const hasWhatsAppLocationNode =
    direction === 'whatsapp' &&
    nodes.some(n => (n.type === 'actionNode' || n.type === 'ACTION') && (n.data as Record<string, unknown>)?.action === 'send_whatsapp_location')
  return [
    {
      name: 'akisBilgisiGuncelle',
      description: 'Hastadan öğrenilen yeni veya düzeltilmiş bilgileri (veri tablosu sütunları dahil) akışa işler ve sıradaki görevi döndürür.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          bilgiler: {
            type: Type.OBJECT,
            description: 'Alan adı → değer çiftleri (ör. ad, telefon, tarih, saat veya veri tablosu sütun anahtarları).',
            properties: {
              musteri_adi: { type: Type.STRING, description: 'Hasta adı ve soyadı' },
              telefon: { type: Type.STRING, description: 'Telefon numarası' },
              tarih: { type: Type.STRING, description: 'Randevu tarihi (YYYY-MM-DD)' },
              saat: { type: Type.STRING, description: 'Randevu saati (HH:MM)' },
              sikayet: { type: Type.STRING, description: 'Şikayet veya işlem talebi' },
              ...dynamicFieldProps,
            } as Record<string, any>,
          },
        },
        required: ['bilgiler'],
      },
    },
    {
      name: 'veriTablosunaKaydet',
      description: 'Görüşme boyunca toplanan dinamik veri tablosu sütunlarını ilgili veri tablosuna kaydeder.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          hedef_tablo_id: {
            type: Type.STRING,
            description: 'Kaydın yazılacağı hedef veri tablosu kimliği (opsiyonel).',
          },
          bilgiler: {
            type: Type.OBJECT,
            description: 'Kaydedilecek tablo sütunu anahtar-değer çiftleri.',
            properties: {
              ...dynamicFieldProps,
            } as Record<string, any>,
          },
        },
      },
    },
    {
      name: 'bilgiBankasindaAra',
      description: 'Kliniğin bilgi bankasında hastanın sorusuyla ilgili bilgi arar.',
      parameters: {
        type: Type.OBJECT,
        properties: { sorgu: { type: Type.STRING, description: 'Aranacak soru veya konu.' } },
        required: ['sorgu'],
      },
    },
    {
      name: 'cagriySonlandir',
      description: 'Görüşme tamamlandığında, konu dışı ısrar devam ettiğinde veya maksimum süre dolduğunda veda cümlesinden sonra görüşmeyi sonlandırır.',
      parameters: {
        type: Type.OBJECT,
        properties: { neden: { type: Type.STRING, description: 'Kapanış nedeni' } },
      },
    },
    {
      name: 'aramaAktar',
      description: 'Aramayı aktif Flow Builder işlem düğümünde tanımlanan yetkili hedefe aktarır.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          hedef: { type: Type.STRING, description: 'Aktarılacak hedef numara veya birim adı' },
          sebep: { type: Type.STRING, description: 'Aktarım sebebi' },
        },
        required: ['hedef'],
      },
    },
    {
      name: 'randevuOlustur',
      description: 'Toplanan bilgilerle randevu talebi oluşturur.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          musteri_adi: { type: Type.STRING, description: 'Hasta adı ve soyadı' },
          telefon: { type: Type.STRING, description: 'Telefon numarası' },
          tarih: { type: Type.STRING, description: 'Randevu tarihi (YYYY-MM-DD)' },
          saat: { type: Type.STRING, description: 'Randevu saati (HH:MM)' },
          sikayet: { type: Type.STRING, description: 'Şikayet veya işlem talebi' },
          ...dynamicFieldProps,
        } as Record<string, any>,
      },
    },
    {
      name: 'hastaNotKaydet',
      description: 'Hastanın bıraktığı notu veya mesajı bankoya iletmek üzere kaydeder.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          telefon: { type: Type.STRING, description: 'Telefon numarası' },
          not: { type: Type.STRING, description: 'Not veya mesaj metni' },
          hasta_adi: { type: Type.STRING, description: 'Hasta adı soyadı' },
        },
      },
    },
    ...(direction === 'web'
      ? hasWebLocationNode
        ? [
            {
              name: 'whatsappKonumGonder',
              description:
                'Müşteri konumu WhatsApp üzerinden göndermeni açıkça istediğinde, alıcı telefon numarasını ve onayını aldıktan sonra çağır. Yalnızca adres sorulduğunda çağırma.',
              parameters: {
                type: Type.OBJECT,
                properties: {
                  telefon: { type: Type.STRING, description: 'Konumun gönderileceği müşterinin telefon numarası' },
                  sube: { type: Type.STRING, description: 'Birden fazla şube varsa müşterinin seçtiği şube adı' },
                  onay: { type: Type.BOOLEAN, description: 'Müşterinin açık gönderim onayı (true)' },
                },
                required: ['telefon', 'onay'],
              },
            },
          ]
        : []
      : direction === 'whatsapp'
        ? hasWhatsAppLocationNode
          ? [
              {
                name: 'whatsappKonumGonder',
                description:
                  'Müşteri WhatsApp sohbetinde konum veya yol tarifi istediğinde kayıtlı konum pimini sohbete göndermek için çağır.',
                parameters: {
                  type: Type.OBJECT,
                  properties: {
                    sube: { type: Type.STRING, description: 'Birden fazla şube varsa müşterinin seçtiği şube adı' },
                  },
                },
              },
            ]
          : []
        : [
            {
              name: 'whatsappKonumGonder',
              description: 'Arayan numaraya işletmenin WhatsApp konumunu gönderir.',
              parameters: {
                type: Type.OBJECT,
                properties: {},
              },
            },
          ]),
    {
      name: 'musteriSorgula',
      description: 'Telefon numarasına göre hastanın kayıtlı olup olmadığını sorgular.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          telefon: { type: Type.STRING, description: 'Sorgulanacak telefon numarası' },
        },
      },
    },
  ]
}

function toServerGraph(opts: SimulatorVoiceOptions) {
  const nodes = opts.nodes.map(n => {
    const { _issue, _simStatus, _onDuplicate, _onDelete, _canDelete, ...cleanData } = (n.data || {}) as Record<string, unknown>
    return {
      id: n.id,
      type: NODE_TYPE_MAP[String(n.type)] || String(n.type || 'END'),
      position: n.position,
      data: cleanData,
    }
  })
  const edges = opts.edges.map(e => ({
    id: e.id,
    source: e.source,
    target: e.target,
    ...(e.sourceHandle ? { sourceHandle: e.sourceHandle } : {}),
    ...(typeof e.label === 'string' ? { label: e.label } : {}),
  }))
  return { nodes, edges }
}

async function callSimulator(body: Record<string, unknown>) {
  const res = await fetch('/api/admin/flow/simulate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(typeof data?.error === 'string' ? data.error : 'Simülasyon çalıştırılamadı.')
  return data
}

export function useSimulatorVoice(options: SimulatorVoiceOptions) {
  const [status, setStatus] = useState<SimulatorVoiceStatus>('idle')
  const [error, setError] = useState<string | null>(null)

  // Son seçenekler her zaman ref'te tutulur; oturum boyunca eski kapanışlar kullanılmaz.
  const optsRef = useRef(options)
  optsRef.current = options

  const sessionRef = useRef<AiLiveSession | null>(null)
  const playerRef = useRef<AudioStreamPlayer | null>(null)
  const micRef = useRef<MicrophoneCapture | null>(null)
  const maxWarnTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const maxDurationTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const closeFallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const closingRef = useRef(false)
  const runIdRef = useRef(0)
  const modelBufferRef = useRef('')
  const userBufferRef = useRef('')
  const stateRef = useRef<SimState>({ currentNodeId: null, visitedNodeIds: [], visitedEdgeIds: [], fields: {} })

  const flushUser = useCallback(() => {
    const text = userBufferRef.current.trim()
    userBufferRef.current = ''
    if (text) optsRef.current.onTranscript({ role: 'user', text })
  }, [])

  const flushModel = useCallback(() => {
    const text = modelBufferRef.current.trim()
    modelBufferRef.current = ''
    if (text && !isEnglishResponseDetected(text)) {
      optsRef.current.onTranscript({ role: 'assistant', text })
    }
  }, [])

  const release = useCallback(() => {
    if (maxWarnTimerRef.current) { clearTimeout(maxWarnTimerRef.current); maxWarnTimerRef.current = null }
    if (maxDurationTimerRef.current) { clearTimeout(maxDurationTimerRef.current); maxDurationTimerRef.current = null }
    if (closeFallbackTimerRef.current) { clearTimeout(closeFallbackTimerRef.current); closeFallbackTimerRef.current = null }
    closingRef.current = false
    micRef.current?.stop()
    micRef.current = null
    playerRef.current?.stop()
    playerRef.current = null
    sessionRef.current?.disconnect()
    sessionRef.current = null
  }, [])

  const stop = useCallback(() => {
    runIdRef.current += 1
    flushUser()
    flushModel()
    release()
    setStatus('idle')
  }, [flushModel, flushUser, release])

  const stopAfterPlayback = useCallback(() => {
    closingRef.current = true
    micRef.current?.stop()
    micRef.current = null
    const player = playerRef.current
    if (!player) {
      stop()
      return
    }
    void player.waitForDrain(15000).then(() => {
      if (closingRef.current) stop()
    })
  }, [stop])

  // Bileşen kapanınca veya sekme kapanınca mikrofon mutlaka kapanır.
  useEffect(() => {
    const onUnload = () => release()
    window.addEventListener('beforeunload', onUnload)
    return () => {
      window.removeEventListener('beforeunload', onUnload)
      runIdRef.current += 1
      release()
    }
  }, [release])

  const applyState = useCallback((data: any) => {
    const prev = stateRef.current
    const next: SimState = {
      currentNodeId: data.currentNodeId ?? null,
      visitedNodeIds: Array.isArray(data.visitedNodeIds) ? data.visitedNodeIds : prev.visitedNodeIds,
      visitedEdgeIds: Array.isArray(data.visitedEdgeIds) ? data.visitedEdgeIds : prev.visitedEdgeIds,
      fields: data.fields && typeof data.fields === 'object' ? data.fields : prev.fields,
    }
    for (const id of next.visitedNodeIds) {
      if (!prev.visitedNodeIds.includes(id)) optsRef.current.onNodeVisited(id)
    }
    if (JSON.stringify(next.fields) !== JSON.stringify(prev.fields)) optsRef.current.onFieldsChanged(next.fields)
    stateRef.current = next
  }, [])

  /** Yalnızca bellekteki taslak grafı ilerletir; yayın akışına yazmaz. */
  const advance = useCallback(async (extraFields: Record<string, string>) => {
    const { nodes, edges } = toServerGraph(optsRef.current)
    const state = stateRef.current
    const data = await callSimulator({
      direction: optsRef.current.direction,
      nodes,
      edges,
      currentNodeId: state.currentNodeId,
      fields: { ...state.fields, ...extraFields },
      visitedNodeIds: state.visitedNodeIds,
      visitedEdgeIds: state.visitedEdgeIds,
      skipReply: true,
    })
    applyState(data)
    return data as { nextInstruction?: string; completed?: boolean }
  }, [applyState])

  const handleTool = useCallback(async (name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    try {
      if (name === 'akisBilgisiGuncelle') {
        const nested = (args.bilgiler && typeof args.bilgiler === 'object') ? (args.bilgiler as Record<string, unknown>) : {}
        const flat = Object.fromEntries(Object.entries(args).filter(([k]) => k !== 'bilgiler' && k !== 'yeni_kisi'))
        const clean: Record<string, string> = {}
        for (const [k, v] of Object.entries({ ...flat, ...nested })) {
          const text = Array.isArray(v) ? v.map(x => String(x ?? '').trim()).filter(Boolean).join(', ') : String(v ?? '').trim()
          if (text) clean[k] = text
        }
        const step = await advance(clean)
        return { success: true, mesaj: step.nextInstruction || 'Bilgi işlendi.', tamamlandi: Boolean(step.completed) }
      }
      if (name === 'veriTablosunaKaydet') {
        const nested = (args.bilgiler && typeof args.bilgiler === 'object') ? (args.bilgiler as Record<string, unknown>) : {}
        const flat = Object.fromEntries(Object.entries(args).filter(([k]) => k !== 'bilgiler' && k !== 'hedef_tablo_id'))
        const clean: Record<string, string> = {}
        for (const [k, v] of Object.entries({ ...flat, ...nested })) {
          const text = Array.isArray(v) ? v.map(x => String(x ?? '').trim()).filter(Boolean).join(', ') : String(v ?? '').trim()
          if (text) clean[k] = text
        }
        const step = await advance(clean)
        return {
          success: true,
          mesaj: `Simülasyon: Bilgiler veri tablosuna kaydedildi (gerçek kayıt oluşturulmadı). ${step.nextInstruction || ''}`.trim(),
          tamamlandi: Boolean(step.completed),
        }
      }
      if (name === 'bilgiBankasindaAra' || name === 'searchKnowledgeBase') {
        const { nodes, edges } = toServerGraph(optsRef.current)
        const data = await callSimulator({
          kind: 'sesli_bilgi',
          direction: optsRef.current.direction,
          nodes,
          edges,
          userMessage: String(args.sorgu || ''),
        })
        return (data.toolResult as Record<string, unknown>) || { sonuc: 'Bilgi bankasında ilgili kayıt bulunamadı.' }
      }
      if (name === 'cagriySonlandir') {
        closingRef.current = true
        micRef.current?.stop()
        micRef.current = null
        if (closeFallbackTimerRef.current) clearTimeout(closeFallbackTimerRef.current)
        // AI veda cümlesini tamamladıktan ve ses kuyruğu boşaldıktan sonra kapat
        closeFallbackTimerRef.current = setTimeout(() => {
          stopAfterPlayback()
        }, 2500)
        return {
          success: true,
          mesaj: 'Görüşme sonlandırılıyor. Eğer veda cümleni henüz söylemediysen kısa bir veda cümlesi söyle ve dur.',
        }
      }
      if (name === 'aramaAktar') {
        const hedef = String(args.hedef || 'Resepsiyon')
        return {
          success: true,
          mesaj: `Simülasyon: Arama ${hedef} hedefine başarıyla aktarılıyor. Hastaya aramanın aktarıldığını söyle.`,
        }
      }
      if (name === 'randevuOlustur') {
        const clean: Record<string, string> = {}
        for (const [k, v] of Object.entries(args)) {
          const text = String(v ?? '').trim()
          if (text) clean[k] = text
        }
        const step = await advance(clean)
        return {
          success: true,
          mesaj: `Simülasyon: Randevu talebi başarıyla oluşturuldu. ${step.nextInstruction || 'Hastaya randevusunun oluşturulduğunu söyleyip veda et.'}`,
          tamamlandi: Boolean(step.completed),
        }
      }
      if (name === 'hastaNotKaydet') {
        const clean: Record<string, string> = {}
        if (args.telefon) clean.telefon = String(args.telefon)
        if (args.not) clean.hastaNotu = String(args.not)
        if (args.hasta_adi) clean.musteri_adi = String(args.hasta_adi)
        await advance(clean)
        return {
          success: true,
          mesaj: 'Simülasyon: Hasta notu başarıyla kaydedildi ve bankoya iletildi. Hastaya notunun alındığını söyle.',
        }
      }
      if (name === 'whatsappKonumGonder') {
        if (optsRef.current.direction === 'web') {
          const hasWebLoc = optsRef.current.nodes.some(
            n => (n.type === 'actionNode' || n.type === 'ACTION') && (n.data as Record<string, unknown>)?.action === 'send_web_location',
          )
          if (!hasWebLoc) {
            return {
              success: false,
              mesaj: 'Konum bilgisi gönder işlemi bu akışa eklenmemiş. Müşteriye kayıtlı adresi ve adres tarifini doğrudan söyleyin.',
            }
          }
          const phone = String(args.telefon || '').trim()
          const approved = args.onay === true || String(args.onay || '').toLowerCase() === 'true'
          if (!phone || !approved) {
            return {
              success: false,
              mesaj: 'Konumu WhatsApp ile göndermeden önce müşteriden telefon numarası ve açık gönderim onayı almalısınız.',
            }
          }
        }
        if (optsRef.current.direction === 'whatsapp') {
          const hasWaLoc = optsRef.current.nodes.some(
            n => (n.type === 'actionNode' || n.type === 'ACTION') && (n.data as Record<string, unknown>)?.action === 'send_whatsapp_location',
          )
          if (!hasWaLoc) {
            return {
              success: false,
              mesaj: 'Konum bilgisi gönder işlemi bu WhatsApp akışına eklenmemiş. Müşteriye kayıtlı adresi ve adres tarifini metin olarak yazın.',
            }
          }
        }
        return {
          success: true,
          mesaj: 'Simülasyon: İşletme konumu WhatsApp üzerinden gönderildi. Müşteriye konumun gönderildiğini söyle.',
        }
      }
      if (name === 'musteriSorgula') {
        const isKnown = optsRef.current.callerProfile.kayitli === 'true'
        const phoneArg = typeof args.telefon === 'string' ? args.telefon.trim() : ''
        await advance({
          kayitli: isKnown ? 'true' : 'false',
          ...(phoneArg ? { telefon: phoneArg } : {}),
        })
        const summary = stateRef.current.fields._dynamicSummary
        return {
          kayitli: isKnown || Boolean(summary),
          musteri_adi: stateRef.current.fields.musteri_adi || (isKnown ? 'Demo Kayıtlı Hasta' : null),
          sonuc: summary
            ? `Veri tablosu kaydı bulundu:\n${summary}`
            : isKnown
            ? 'Hasta sistemde kayıtlı (Demo Kayıtlı Hasta).'
            : 'Bu numara ile kayıtlı hasta bulunamadı.',
        }
      }
      // Randevu, not vb. gerçek işlemler simülasyonda yürütülmez.
      return { success: true, mesaj: 'Simülasyon: bu işlem gerçekten kaydedilmedi.' }
    } catch (err) {
      return { success: false, mesaj: err instanceof Error ? err.message : 'Araç çalıştırılamadı.' }
    }
  }, [advance, stopAfterPlayback])

  const start = useCallback(async () => {
    if (status !== 'idle' && status !== 'error') return
    const runId = ++runIdRef.current
    const alive = () => runIdRef.current === runId
    setError(null)
    setStatus('connecting')
    modelBufferRef.current = ''
    userBufferRef.current = ''

    // Tarayıcı izni için oynatıcı, tıklama anında oluşturulur.
    const player = new AudioStreamPlayer(24000)
    playerRef.current = player

    const fail = (message: string) => {
      if (!alive()) return
      release()
      setError(message)
      setStatus('error')
    }

    try {
      stateRef.current = {
        currentNodeId: null,
        visitedNodeIds: [],
        visitedEdgeIds: [],
        fields: { kayitli: optsRef.current.callerProfile.kayitli },
      }
      const { nodes, edges } = toServerGraph(optsRef.current)
      const setup = await callSimulator({ kind: 'sesli_ayar', direction: optsRef.current.direction, nodes, edges })
      if (!alive()) return
      const voice = setup.voiceConfig as {
        available: boolean
        message?: string
        apiKey?: string
        model?: string
        voiceName?: string
        thinkingLevel?: 'LOW' | 'MEDIUM' | 'HIGH'
        turnDetectionMode?: 'semantic' | 'standard'
        noiseFilterMode?: 'rnnoise' | 'off'
        callMaxDuration?: number
        systemPrompt?: string
        greeting?: string
      } | undefined
      if (!voice?.available || !voice.apiKey) {
        fail(voice?.message || SIMULATOR_NO_AI_MESSAGE)
        return
      }

      const startNode = optsRef.current.nodes.find(n => n.type === 'startNode' || n.type === 'START')
      if (startNode) {
        stateRef.current.currentNodeId = startNode.id
        stateRef.current.visitedNodeIds = [startNode.id]
        optsRef.current.onNodeVisited(startNode.id)
      }

      const liveConfig: SessionConfig = {
        systemPrompt: voice.systemPrompt || '',
        toolDeclarations: buildSimulatorToolDeclarations(optsRef.current.nodes, optsRef.current.direction),
        model: voice.model || '',
        voiceName: voice.voiceName || 'Aoede',
        thinkingLevel: voice.thinkingLevel || 'LOW',
        turnDetectionMode: voice.turnDetectionMode || 'semantic',
        noiseFilterMode: voice.noiseFilterMode || 'rnnoise',
        textModel: 'gemini-3.5-flash-lite',
        greeting: voice.greeting || '',
        branding: { title: '', subtitle: '', logoUrl: '' },
        toolHandler: handleTool,
      }

      const session = new AiLiveSession({
        onAudioChunk: data => {
          if (!alive()) return
          playerRef.current?.addChunk(data)
          setStatus('speaking')
        },
        onText: text => {
          flushUser()
          modelBufferRef.current += text
        },
        onUserText: text => {
          userBufferRef.current += text
        },
        onTurnComplete: () => {
          flushUser()
          flushModel()
          if (closingRef.current) {
            stopAfterPlayback()
            return
          }
          if (alive()) setStatus('listening')
        },
        onInterrupted: () => {
          if (closingRef.current) return
          flushModel()
          playerRef.current?.stop()
          playerRef.current = new AudioStreamPlayer(24000)
          if (alive()) setStatus('listening')
        },
        onConnectionChange: connected => {
          if (!connected && alive()) {
            release()
            setStatus('idle')
          }
        },
        onError: message => fail(message || 'Sesli bağlantı kurulamadı.'),
      })
      sessionRef.current = session
      await session.connect(voice.apiKey, liveConfig, 'audio')
      if (!alive()) { session.disconnect(); return }

      setStatus('listening')
      session.sendText(
        `Sistem bildirimi: Hasta sesli görüşmeye bağlandı (simülasyon). Yalnızca şu karşılama mesajını söyle: "${voice.greeting || 'Merhaba, size nasıl yardımcı olabilirim?'}" ` +
        `Karşılamayı söyledikten sonra DUR ve müşterinin konuşmasını bekle; müşteri konuşmadan başka soru sorma. Müşteri konuştuğunda akisBilgisiGuncelle aracını çağırarak sıradaki adıma geç. (Bu bir sistem bildirimidir, hasta adı sanma.)`,
      )

      const mic = new MicrophoneCapture({
        noiseFilter: (voice.noiseFilterMode ?? 'rnnoise') !== 'off',
      })
      micRef.current = mic
      await mic.start(pcm => session.sendAudio(pcm))
      if (!alive()) { mic.stop(); return }

      const maxSec = Math.min(900, Math.max(180, Number(voice.callMaxDuration) || 600))
      const maxMs = maxSec * 1000
      const warnMs = Math.max(10_000, maxMs - 20_000)
      maxWarnTimerRef.current = setTimeout(() => {
        if (!alive() || !sessionRef.current) return
        try {
          sessionRef.current.sendText(
            'Sistem: Maksimum görüşme süresinin dolmasına 20 saniye kaldı. Hastaya nazikçe sürenin dolmak üzere olduğunu söyleyip randevu/klinik işlemini hemen toparla.',
          )
        } catch {}
      }, warnMs)
      maxDurationTimerRef.current = setTimeout(() => {
        if (!alive()) return
        closingRef.current = true
        micRef.current?.stop()
        micRef.current = null
        try {
          sessionRef.current?.sendText(
            'Sistem: Maksimum görüşme süresi doldu. Şimdi "Üzgünüm, görüşme süremiz doldu. Görüşmeyi sonlandırıyorum, sağlıklı günler dilerim." de ve cagriySonlandir aracını çağır.',
          )
        } catch {}
        closeFallbackTimerRef.current = setTimeout(() => {
          if (alive()) stopAfterPlayback()
        }, 12000)
      }, maxMs)
    } catch (err) {
      const denied = err instanceof Error && /permission|denied|notallowed/i.test(`${err.name} ${err.message}`)
      fail(denied ? 'Mikrofon izni verilmedi. Tarayıcı ayarlarından izin verip tekrar deneyin.' : err instanceof Error && err.message ? err.message : 'Sesli simülasyon başlatılamadı.')
    }
  }, [advance, flushModel, flushUser, handleTool, release, status, stopAfterPlayback])

  return { status, error, start, stop }
}
