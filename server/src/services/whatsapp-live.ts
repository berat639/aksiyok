import { GoogleGenAI, Modality, Type, type FunctionDeclaration } from '@google/genai'
import { getGeminiClient } from './gemini-client'
import { recordAiTokenUsage } from '../db/repositories/ai-usage'
import { currentClinicId } from '../tenancy/context'
import { getPromptTemplate, renderPromptTemplate } from '../prompts/registry'

export interface WhatsAppLiveInput {
  model: string
  textModel?: string
  useLiveAudio?: boolean
  clinicId?: string
  systemPrompt: string
  history?: Array<{ role: string; text: string }>
  text: string
  tools: FunctionDeclaration[]
  executeTool: (name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>
  onUsage?: (usage: { promptTokens: number; responseTokens: number; totalTokens: number; model: string }) => void
}

function buildWhatsAppContents(
  history: Array<{ role: string; text: string }> | undefined,
  currentText: string,
): Array<Record<string, unknown>> {
  const turns: Array<{ role: 'user' | 'model'; text: string }> = []
  for (const item of (history ?? []).slice(-16)) {
    const text = typeof item?.text === 'string' ? item.text.trim() : ''
    if (!text) continue
    const role: 'user' | 'model' = item.role === 'model' || item.role === 'assistant' ? 'model' : 'user'
    const last = turns[turns.length - 1]
    if (last && last.role === role) {
      last.text = `${last.text}\n${text}`
    } else {
      turns.push({ role, text })
    }
  }
  const trimmedCurrent = currentText.trim()
  const last = turns[turns.length - 1]
  if (last && last.role === 'user' && last.text === trimmedCurrent) {
    turns.pop()
  }
  const contents: Array<Record<string, unknown>> = turns.map(t => ({
    role: t.role,
    parts: [{ text: t.text }],
  }))
  const finalLast = turns[turns.length - 1]
  if (finalLast && finalLast.role === 'user') {
    const prevParts = contents[contents.length - 1].parts as Array<{ text: string }>
    prevParts.push({ text: currentText })
  } else {
    contents.push({ role: 'user', parts: [{ text: currentText }] })
  }
  return contents
}

export const DEFAULT_WHATSAPP_TEXT_MODEL = 'gemini-3.5-flash-lite'
export const WHATSAPP_TEXT_MODEL_FALLBACKS = [
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3.8-flash',
] as const

const RETIRED_TEXT_MODELS = new Set(['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash'])

export function resolveWhatsAppTextModelCandidates(preferred?: string): string[] {
  const rawPreferred = (preferred || process.env.GEMINI_TEXT_MODEL || '').trim()
  const candidates: string[] = []
  if (rawPreferred && !RETIRED_TEXT_MODELS.has(rawPreferred)) {
    candidates.push(rawPreferred)
  }
  for (const fallback of WHATSAPP_TEXT_MODEL_FALLBACKS) {
    if (!candidates.includes(fallback)) candidates.push(fallback)
  }
  return candidates
}

function getWhatsAppAiRequestTimeoutMs(): number {
  const parsed = Number(process.env.WHATSAPP_AI_TIMEOUT_MS)
  if (Number.isFinite(parsed) && parsed >= 2_000 && parsed <= 120_000) return Math.round(parsed)
  return 25_000
}

function isRetryableModelFailure(err: unknown): boolean {
  const status = typeof (err as any)?.status === 'number' ? (err as any).status : undefined
  if (status && [404, 408, 429, 500, 502, 503, 504].includes(status)) return true
  const code = String((err as any)?.code || '').toUpperCase()
  const name = String((err as any)?.name || '')
  if (code === 'ETIMEDOUT' || name === 'AbortError' || name === 'TimeoutError') return true
  const msg = String((err as any)?.message || err || '').toLowerCase()
  return (
    msg.includes('503') ||
    msg.includes('429') ||
    msg.includes('404') ||
    msg.includes('unavailable') ||
    msg.includes('overloaded') ||
    msg.includes('high demand') ||
    msg.includes('resource_exhausted') ||
    msg.includes('not_found') ||
    msg.includes('no longer available') ||
    msg.includes('aborted') ||
    msg.includes('timeout') ||
    msg.includes('timed out') ||
    msg.includes('yanıt süresi aşıldı') ||
    msg.includes('zaman aşımı')
  )
}

async function generateContentBounded(
  ai: GoogleGenAI,
  params: {
    model: string
    contents: unknown
    systemInstruction: string
    tools?: FunctionDeclaration[]
  },
  timeoutMs: number,
) {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort()
      const err = new Error(`AI yanıt süresi aşıldı (${params.model}, ${timeoutMs}ms)`) as Error & { code?: string }
      err.code = 'ETIMEDOUT'
      reject(err)
    }, timeoutMs)
  })
  try {
    return await Promise.race([
      ai.models.generateContent({
        model: params.model,
        contents: params.contents as any,
        config: {
          systemInstruction: params.systemInstruction,
          tools: params.tools && params.tools.length > 0 ? [{ functionDeclarations: params.tools }] : undefined,
          abortSignal: controller.signal,
        },
      }),
      timeoutPromise,
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

const DEFAULT_WHATSAPP_LIVE_RULES =
  'Kısa Türkçe yanıtlar ver. Randevu işleminden önce kullanıcıdan tarih/saat ve isim için açık onay al. Araç başarı sonucunu almadan işlem yapıldı deme. Her kullanıcı mesajında en fazla bir randevu oluştur. Başka numaralara ait kişisel bilgi sorgulama. Personel istendiğinde insanaAktar kullan.'

async function resolveWhatsAppSystemInstruction(basePrompt: string, clinicId?: string): Promise<string> {
  const effectiveClinicId = clinicId ?? (currentClinicId() || undefined)
  const rawTpl = await getPromptTemplate('prompt.whatsapp_live_rules', effectiveClinicId).catch(() => '')
  const rules = renderPromptTemplate(rawTpl.trim() || DEFAULT_WHATSAPP_LIVE_RULES, {}).trim() || DEFAULT_WHATSAPP_LIVE_RULES
  if (basePrompt.includes(DEFAULT_WHATSAPP_LIVE_RULES)) {
    return basePrompt.replace(DEFAULT_WHATSAPP_LIVE_RULES, rules)
  }
  if (basePrompt.includes(rules)) {
    return basePrompt
  }
  return basePrompt ? `${basePrompt}\n\n${rules}` : rules
}

/**
 * Generates a WhatsApp text reply using the fast text/chat model (generateContent + function calling)
 * by default, with an optional fallback to Gemini Live audio transcription if `useLiveAudio` is enabled.
 */
export async function generateWhatsAppReply(
  input: WhatsAppLiveInput,
  ai?: GoogleGenAI,
): Promise<string> {
  const client = ai ?? await getGeminiClient()
  const canUseTextModel = !input.useLiveAudio && typeof client?.models?.generateContent === 'function'
  if (canUseTextModel) {
    return generateWhatsAppReplyText(input, client)
  }
  return generateWhatsAppReplyLive(input, client)
}

async function generateWhatsAppReplyText(
  input: WhatsAppLiveInput,
  ai: GoogleGenAI,
): Promise<string> {
  const candidateModels = resolveWhatsAppTextModelCandidates(input.textModel)
  const systemInstruction = await resolveWhatsAppSystemInstruction(input.systemPrompt, input.clinicId)
  const contents = buildWhatsAppContents(input.history, input.text)
  const timeoutMs = getWhatsAppAiRequestTimeoutMs()
  let activeModelIndex = 0
  let toolCount = 0

  for (let round = 0; round < 8; round++) {
    let response: Awaited<ReturnType<typeof ai.models.generateContent>> | undefined
    let usedModel = candidateModels[activeModelIndex] || DEFAULT_WHATSAPP_TEXT_MODEL
    let lastError: unknown

    for (let i = activeModelIndex; i < candidateModels.length; i++) {
      const model = candidateModels[i]!
      try {
        response = await generateContentBounded(
          ai,
          {
            model,
            contents,
            systemInstruction,
            tools: input.tools,
          },
          timeoutMs,
        )
        usedModel = model
        activeModelIndex = i
        break
      } catch (err) {
        lastError = err
        const hasNext = i + 1 < candidateModels.length
        if (!hasNext || !isRetryableModelFailure(err)) {
          throw err
        }
        console.warn(
          `[WhatsApp:AI] ${model} başarısız (${err instanceof Error ? err.message.slice(0, 140) : 'bilinmeyen hata'}), ${candidateModels[i + 1]} deneniyor`,
        )
      }
    }

    if (!response) {
      throw lastError instanceof Error ? lastError : new Error('AI metin yanıtı üretilemedi.')
    }

    const meta = (response as any).usageMetadata
    if (meta) {
      const promptTokens = Number(meta.promptTokenCount ?? 0)
      const responseTokens = Number(meta.candidatesTokenCount ?? 0)
      const totalTokens = Number(meta.totalTokenCount ?? promptTokens + responseTokens)
      if (totalTokens > 0) {
        void recordAiTokenUsage({ source: 'whatsapp', promptTokens, responseTokens, totalTokens, callCount: round === 0 ? 1 : 0 })
        input.onUsage?.({ promptTokens, responseTokens, totalTokens, model: usedModel })
      }
    }

    const candidateParts = (response.candidates?.[0]?.content?.parts ?? []) as Array<Record<string, unknown>>
    const functionCalls = response.functionCalls ?? []
    if (functionCalls.length === 0) {
      const answer = response.text?.trim()
      if (!answer) throw new Error('AI metin yanıtı üretmedi.')
      return answer
    }

    // Preserve raw candidate.content.parts so thought: true and
    // thoughtSignature / thought_signature on functionCall parts are retained.
    contents.push({
      role: 'model',
      parts: candidateParts.length > 0
        ? candidateParts.map(part => ({ ...part }))
        : functionCalls.map(call => ({
            functionCall: { name: call.name, args: call.args ?? {} },
          })),
    })

    const functionResponses: Array<Record<string, unknown>> = []
    for (const call of functionCalls) {
      if (++toolCount > 8) throw new Error('AI işlem sınırı aşıldı.')
      const result = await input.executeTool(call.name || '', (call.args as Record<string, unknown>) || {})
      functionResponses.push({
        functionResponse: {
          ...(call.id ? { id: call.id } : {}),
          name: call.name || '',
          response: result,
        },
      })
    }

    contents.push({
      role: 'user',
      parts: functionResponses,
    })
  }

  throw new Error('AI işlem sınırı aşıldı.')
}

/** One bounded Live session per message. Durable conversation state belongs to PostgreSQL. */
export async function generateWhatsAppReplyLive(
  input: WhatsAppLiveInput,
  ai?: GoogleGenAI,
): Promise<string> {
  const client = ai ?? await getGeminiClient()
  let session: Awaited<ReturnType<typeof client.live.connect>> | undefined
  let settled = false
  let transcript = ''
  let toolCount = 0
  let chain = Promise.resolve()
  let readyResolve!: () => void
  let rejectReply!: (e: Error) => void
  let resolveReply!: (text: string) => void
  const ready = new Promise<void>(resolve => { readyResolve = resolve })
  const reply = new Promise<string>((resolve, reject) => { resolveReply = resolve; rejectReply = reject })
  void reply.catch(() => {})
  const fail = (error: Error) => {
    if (settled) return
    settled = true; rejectReply(error); readyResolve()
    try { session?.close() } catch {}
  }
  const timeout = setTimeout(() => fail(new Error('AI yanıt süresi aşıldı.')), 60_000)
  try {
    const systemInstruction = await resolveWhatsAppSystemInstruction(input.systemPrompt, input.clinicId)
    const connecting = client.live.connect({
      model: input.model,
      config: {
        responseModalities: [Modality.AUDIO],
        outputAudioTranscription: {},
        systemInstruction,
        tools: [{ functionDeclarations: input.tools }],
      },
      callbacks: {
        onmessage: message => {
          if (message.setupComplete) readyResolve()
          const meta = (message as any).usageMetadata
          if (meta) {
            const promptTokens = Number(meta.promptTokenCount ?? 0)
            const responseTokens = Number(meta.responseTokenCount ?? meta.candidatesTokenCount ?? 0)
            const totalTokens = Number(meta.totalTokenCount ?? promptTokens + responseTokens)
            if (totalTokens > 0) {
              void recordAiTokenUsage({ source: 'whatsapp', promptTokens, responseTokens, totalTokens })
              input.onUsage?.({ promptTokens, responseTokens, totalTokens, model: input.model })
            }
          }
          chain = chain.then(async () => {
            if (settled) return
            for (const call of message.toolCall?.functionCalls || []) {
              if (++toolCount > 8) { fail(new Error('AI işlem sınırı aşıldı.')); return }
              const response = await input.executeTool(call.name || '', call.args as Record<string, unknown> || {})
              if (!settled) session?.sendToolResponse({ functionResponses: [{ id: call.id, name: call.name, response }] })
            }
            const content = message.serverContent
            if (content?.outputTranscription?.text) transcript += content.outputTranscription.text
            if (content?.interrupted) { fail(new Error('AI yanıtı kesildi.')); return }
            if (content?.turnComplete) {
              if (!transcript.trim()) { fail(new Error('AI metin yanıtı üretmedi.')); return }
              settled = true; resolveReply(transcript.trim())
            }
          }).catch(() => fail(new Error('AI işlem hatası.')))
        },
        onerror: () => fail(new Error('Canlı AI bağlantısı kurulamadı.')),
        onclose: () => { if (!settled) fail(new Error('Canlı AI bağlantısı kapandı.')) },
      },
    })
    void connecting.then(s => { if (settled) s.close() }).catch(() => {})
    session = await Promise.race([connecting, reply.then(() => { throw new Error('Bağlantı süresi aşıldı.') })])
    await Promise.race([ready, reply])
    const recentTranscript = (input.history ?? [])
      .slice(-12)
      .map(h => `${h.role === 'model' || h.role === 'assistant' ? 'Asistan' : 'Kullanıcı'}: ${(h.text || '').trim()}`)
      .filter(line => !line.endsWith(':'))
      .join('\n')
      .slice(-4000)
    const liveTurnText = recentTranscript ? `Önceki konuşma:\n${recentTranscript}\n\nSon mesaj:\n${input.text}` : input.text
    if (!settled) session.sendRealtimeInput({ text: liveTurnText })
    return await reply
  } finally {
    settled = true; clearTimeout(timeout)
    try { session?.close() } catch {}
  }
}

export const handoffDeclaration: FunctionDeclaration = {
  name: 'insanaAktar',
  description: 'Kullanıcı personel istediğinde sohbeti personele devreder ve otomatik yanıtları durdurur.',
  parameters: { type: Type.OBJECT, properties: {} },
}

export const pauseOffTopicDeclaration: FunctionDeclaration = {
  name: 'konuDisiSohbetDuraklat',
  description: 'İşletme veya randevu dışı ısrarlı mesaj sınırı aşıldığında bu sohbet için yapay zekanın otomatik yanıtlamasını duraklatır.',
  parameters: { type: Type.OBJECT, properties: {} },
}
