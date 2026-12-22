import { Elysia } from 'elysia'
import { GoogleGenAI } from '@google/genai'
import { eq } from 'drizzle-orm'
import { db } from '../db/client'
import { clinics } from '../db/schema'
import { recordAiTokenUsage } from '../db/repositories/ai-usage'
import { getGreeting } from '../db/repositories/settings'
import { getPreWarmedRagContext } from '../rag'
import { buildSystemPrompt } from '../services/assistant-config'
import { getGeminiClient, resolveClinicGeminiKey } from '../services/gemini-client'
import { getClinicEntitlements } from '../services/subscriptions'
import { resolveWhatsAppTextModelCandidates } from '../services/whatsapp-live'
import { currentClinicId, isLocalHostname, hostnameFromRequest, resolveTenantFromRequest } from '../tenancy/context'

async function resolveAssistantClinicId(request: Request): Promise<string | null> {
  const fromContext = currentClinicId()
  if (fromContext) return fromContext

  const fromReq = await resolveTenantFromRequest(request)
  if (fromReq?.clinicId) return fromReq.clinicId

  if (process.env.NODE_ENV !== 'production' && isLocalHostname(hostnameFromRequest(request))) {
    const [active] = await db
      .select({ id: clinics.id })
      .from(clinics)
      .where(eq(clinics.isActive, true))
      .limit(1)
    if (active?.id) return active.id
  }

  return null
}

async function checkAssistantAccess(
  clinicId: string,
  set: { status?: number | string },
): Promise<{ error: string; upgradeRequired?: boolean } | null> {
  const entitlements = await getClinicEntitlements(clinicId)
  if (entitlements.isTrialExpired || entitlements.isReadOnly) {
    set.status = 403
    return {
      error: entitlements.isTrialExpired
        ? '7 günlük ücretsiz deneme süreniz sona erdi. Devam etmek için aboneliğinizi aktifleştirin.'
        : 'Aboneliğiniz aktif değil. Devam etmek için aboneliğinizi yenileyin.',
      upgradeRequired: true,
    }
  }

  return null
}

export const webAssistantPlugin = new Elysia({ prefix: '/api/web-assistant' })
  .post('/live-token', async ({ request, set }) => {
    const clinicId = await resolveAssistantClinicId(request)
    if (!clinicId) {
      set.status = 404
      return { error: 'Bu alan adı için aktif işletme bulunamadı.' }
    }

    const blocked = await checkAssistantAccess(clinicId, set)
    if (blocked) return blocked

    let apiKey: string
    try {
      const resolved = await resolveClinicGeminiKey(clinicId)
      apiKey = resolved.apiKey
    } catch {
      set.status = 503
      return { error: 'Yapay zekâ servisi şu anda yapılandırılmamış.' }
    }

    const expiresAt = new Date(Date.now() + 30 * 60_000).toISOString()
    const newSessionExpireTime = new Date(Date.now() + 2 * 60_000).toISOString()

    try {
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: { apiVersion: 'v1alpha' },
      })
      const token = await ai.authTokens.create({
        config: {
          uses: 1,
          expireTime: expiresAt,
          newSessionExpireTime,
        },
      })

      if (!token?.name) {
        set.status = 502
        return { error: 'Geçici oturum anahtarı oluşturulamadı.' }
      }

      await recordAiTokenUsage({
        clinicId,
        source: 'web_live',
        callCount: 1,
      })

      return {
        token: token.name,
        expiresAt,
      }
    } catch (err) {
      console.error('[WebAssistant] Ephemeral token oluşturulamadı:', err instanceof Error ? err.message : 'unknown')
      set.status = 502
      return { error: 'Sesli asistan oturumu başlatılamadı.' }
    }
  })

  .post('/chat', async ({ body, request, set }) => {
    const clinicId = await resolveAssistantClinicId(request)
    if (!clinicId) {
      set.status = 404
      return { error: 'Bu alan adı için aktif işletme bulunamadı.' }
    }

    const blocked = await checkAssistantAccess(clinicId, set)
    if (blocked) return blocked

    const b = (body || {}) as {
      message?: string
      history?: Array<{ role?: string; text?: string }>
      systemPrompt?: string
    }

    const message = String(b.message || '').trim()
    if (!message) {
      set.status = 400
      return { error: 'Mesaj metni boş olamaz.' }
    }
    if (message.length > 4000) {
      set.status = 400
      return { error: 'Mesaj metni çok uzun.' }
    }

    let systemInstruction = typeof b.systemPrompt === 'string' ? b.systemPrompt.trim().slice(0, 12_000) : ''
    if (!systemInstruction) {
      try {
        const [greetingRaw, ragContext] = await Promise.all([
          getGreeting('web', clinicId).then((g) => g || getGreeting('inbound', clinicId)),
          getPreWarmedRagContext(clinicId, 'web', 250),
        ])
        const basePrompt = await buildSystemPrompt(
          greetingRaw || 'Merhaba, size nasıl yardımcı olabilirim?',
          'web',
        )
        systemInstruction = `${basePrompt}${ragContext}`
      } catch {
        systemInstruction = 'Sen profesyonel ve nazik bir Türkçe işletme asistanısın. Kısa ve net yanıt ver.'
      }
    }
    try {
      const { BUSINESS_PROFILE_MARKER, businessProfileContext } = await import('../services/business-profile')
      if (!systemInstruction.includes(BUSINESS_PROFILE_MARKER)) {
        const profileContext = await businessProfileContext(clinicId)
        if (profileContext) systemInstruction += `\n\n${profileContext}`
      }
    } catch (err) {
      console.error('[WebAssistant] Genel işletme bilgileri okunamadı:', err)
      set.status = 503
      return { error: 'İşletme bilgileri şu anda okunamıyor.' }
    }

    const safeHistory = Array.isArray(b.history)
      ? b.history
          .slice(-30)
          .filter((turn) => turn && typeof turn.text === 'string' && turn.text.trim().length > 0)
          .map((turn) => ({
            role: turn.role === 'model' ? ('model' as const) : ('user' as const),
            parts: [{ text: String(turn.text).trim().slice(0, 4000) }],
          }))
      : []

    const contents: Array<Record<string, unknown>> = [
      ...safeHistory,
      {
        role: 'user',
        parts: [{ text: message }],
      },
    ]

    try {
      const [ai, webTools] = await Promise.all([
        getGeminiClient(clinicId),
        (async () => {
          const { hasWebLocationAction } = await import('../services/voice-whatsapp')
          if (!(await hasWebLocationAction(clinicId))) return []
          const { buildToolDeclarations } = await import('../services/assistant-tool-declarations')
          const allTools = await buildToolDeclarations('web')
          return allTools.filter(tool => tool.name === 'whatsappKonumGonder')
        })().catch(() => []),
      ])
      const models = resolveWhatsAppTextModelCandidates(process.env.GEMINI_TEXT_MODEL)
      let activeModelIdx = 0
      let finalReply = ''
      let promptTokensTotal = 0
      let responseTokensTotal = 0
      let totalTokensTotal = 0

      for (let round = 0; round < 4; round++) {
        let response: Awaited<ReturnType<typeof ai.models.generateContent>> | undefined
        let lastErr: unknown
        for (let i = activeModelIdx; i < models.length; i++) {
          const model = models[i]!
          const controller = new AbortController()
          const timer = setTimeout(() => controller.abort(), 25_000)
          try {
            response = await ai.models.generateContent({
              model,
              contents: contents as any,
              config: {
                systemInstruction,
                tools: webTools.length > 0 ? [{ functionDeclarations: webTools }] : undefined,
                abortSignal: controller.signal,
              },
            })
            activeModelIdx = i
            break
          } catch (err) {
            lastErr = err
          } finally {
            clearTimeout(timer)
          }
        }
        if (!response) throw lastErr instanceof Error ? lastErr : new Error('Yanıt alınamadı')

        const usage = response.usageMetadata
        promptTokensTotal += usage?.promptTokenCount ?? 0
        responseTokensTotal += usage?.candidatesTokenCount ?? 0
        totalTokensTotal += usage?.totalTokenCount ?? 0

        const functionCalls = response.functionCalls ?? []
        if (functionCalls.length === 0) {
          finalReply = (response.text || '').trim()
          break
        }

        const candidateParts = (response.candidates?.[0]?.content?.parts ?? []) as Array<Record<string, unknown>>
        contents.push({
          role: 'model',
          parts:
            candidateParts.length > 0
              ? candidateParts.map(part => ({ ...part }))
              : functionCalls.map(call => ({ functionCall: { name: call.name, args: call.args ?? {} } })),
        })

        const functionResponses: Array<Record<string, unknown>> = []
        const { executeWebLocationSend } = await import('../services/voice-whatsapp')
        for (const call of functionCalls) {
          const result =
            call.name === 'whatsappKonumGonder'
              ? await executeWebLocationSend((call.args as Record<string, unknown>) || {}, clinicId)
              : { success: false, message: 'Bu işlem desteklenmiyor.' }
          functionResponses.push({
            functionResponse: {
              ...(call.id ? { id: call.id } : {}),
              name: call.name || '',
              response: result,
            },
          })
        }
        contents.push({ role: 'user', parts: functionResponses })
      }

      await recordAiTokenUsage({
        clinicId,
        source: 'web_text',
        promptTokens: promptTokensTotal,
        responseTokens: responseTokensTotal,
        totalTokens: totalTokensTotal,
        callCount: 1,
      })

      return { reply: finalReply }
    } catch (err) {
      console.error('[WebAssistant] Metin yanıtı üretilemedi:', err instanceof Error ? err.message : 'unknown')
      set.status = 502
      return { error: 'Yapay zekâ asistanından yanıt alınamadı.' }
    }
  })
