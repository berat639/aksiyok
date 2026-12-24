import { and, asc, desc, eq, sql } from 'drizzle-orm'
import { db } from '../db/client'
import { clinics, patients, whatsappConversations, whatsappMessages } from '../db/schema'
import {
  credentialsFor,
  getWhatsAppClinic,
  isEvolutionConnected,
  normalizeWhatsAppTemplates,
  patientPhoneMatches,
  resolveActiveWhatsAppInstanceName,
  transportForClinic,
} from '../db/repositories/whatsapp'
import { getGreeting, getSetting } from '../db/repositories/settings'
import { detectLocationRequest, detectOptOut, EvolutionError, sendWhatsAppText } from '../integrations/whatsapp'
import { buildSystemPrompt, isNonSubstantiveWhatsAppOpening, resolveLiveModel } from './assistant-config'
import { buildToolDeclarations } from './assistant-tool-declarations'
import { executeWhatsAppTool, WHATSAPP_TOOL_NAMES } from './whatsapp-tools'
import { generateWhatsAppReply, handoffDeclaration, pauseOffTopicDeclaration } from './whatsapp-live'
import { normalizeBusinessTemplate } from '../platform/roles'
import { runWithTenantContext } from '../tenancy/context'
import { hasContactConsent, hasPatientConsent, revokeContactConsent } from './patient-consent'
import { ensureTreatmentPlanningSchema } from '../db/treatment-planning-schema'
import {
  extractStoredWhatsAppMedia,
  findWhatsAppImageLookupActionConfig,
  formatWhatsAppMessageForHistory,
  processInboundWhatsAppImage,
} from './whatsapp-image-pipeline'
import { getActiveFlow } from '../db/repositories/flows'

export type StoredWhatsAppMessage = typeof whatsappMessages.$inferSelect
const actionable = sql`${whatsappMessages.status} IN ('pending', 'processing', 'reply_ready', 'sending')`

async function updateMessage(id: string, patch: Partial<typeof whatsappMessages.$inferInsert>) {
  await db.update(whatsappMessages).set({ ...patch, updatedAt: new Date() }).where(eq(whatsappMessages.id, id))
}
async function pauseConversation(id: string) {
  await db.update(whatsappConversations).set({ aiPaused: true, updatedAt: new Date() }).where(eq(whatsappConversations.id, id))
}

async function notificationAllowed(clinicId: string, patientId: string | null, phone: string | null): Promise<boolean> {
  if (!phone) return false
  try {
    const matching = await db.select({ id: patients.id }).from(patients)
      .where(and(eq(patients.clinicId, clinicId), patientPhoneMatches(phone))).limit(2)
    if (matching.length > 1) return false
    if (matching.length === 1) {
      if (patientId && matching[0].id !== patientId) return false
      return hasPatientConsent(clinicId, matching[0].id, 'whatsapp')
    }
    if (patientId) return false
    return hasContactConsent(clinicId, phone, 'whatsapp')
  } catch { return false }
}

async function recordDelivery(clinicId: string, externalId: string | null, status: string) {
  if (!externalId?.startsWith('reminder:')) return
  await ensureTreatmentPlanningSchema()
  await db.execute(sql`UPDATE patient_notification_deliveries SET status = ${status}, updated_at = NOW()
    WHERE clinic_id = ${clinicId} AND external_key = ${externalId} AND status IN ('processing', 'queued')`)
}

/** Caller owns the PostgreSQL session advisory lock for this conversation. */
export async function processWhatsAppConversation(conversationId: string) {
  const [conversation] = await db.select({ clinicId: whatsappConversations.clinicId })
    .from(whatsappConversations).where(eq(whatsappConversations.id, conversationId)).limit(1)
  if (!conversation) return
  const [clinicRow] = await db
    .select({ businessTemplate: clinics.businessTemplate })
    .from(clinics)
    .where(eq(clinics.id, conversation.clinicId))
    .limit(1)
  return runWithTenantContext(
    {
      clinicId: conversation.clinicId,
      hostname: `whatsapp:${conversation.clinicId}`,
      businessTemplate: normalizeBusinessTemplate(clinicRow?.businessTemplate),
    },
    () => processWhatsAppConversationInTenant(conversationId),
  )
}

async function processWhatsAppConversationInTenant(conversationId: string) {
  for (let processed = 0; processed < 20; processed++) {
    const [conversation] = await db.select().from(whatsappConversations).where(eq(whatsappConversations.id, conversationId))
    if (!conversation) return
    const [message] = await db.select().from(whatsappMessages)
      .where(and(eq(whatsappMessages.conversationId, conversationId), actionable)).orderBy(asc(whatsappMessages.sequence)).limit(1)
    if (!message || message.availableAt > new Date()) return
    const clinic = await getWhatsAppClinic(conversation.clinicId)
    if (message.status === 'sending') {
      await updateMessage(message.id, { status: 'uncertain', error: 'Gönderim sırasında işlem kesildi. WhatsApp üzerinden sonucu kontrol edin.' })
      if (message.direction === 'notification') await recordDelivery(clinic.id, message.externalId, 'uncertain')
      await pauseConversation(conversationId)
      continue
    }
    const optOut = message.direction === 'inbound' && detectOptOut(message.text)
    if (optOut && conversation.patientPhone) {
      const affected = await db.update(patients).set({ whatsappOptOut: true })
        .where(and(eq(patients.clinicId, clinic.id), patientPhoneMatches(conversation.patientPhone))).returning({ id: patients.id })
      const { revokePatientConsent } = await import('./patient-consent')
      for (const patient of affected) await revokePatientConsent(clinic.id, patient.id, ['whatsapp'])
      await revokeContactConsent(clinic.id, conversation.patientPhone, ['whatsapp'])
    }
    const activeInstanceName = resolveActiveWhatsAppInstanceName(clinic)
    if (!clinic.whatsappEnabled || (clinic.whatsappProvider !== 'n8n_meta' && !isEvolutionConnected(clinic)) || activeInstanceName !== conversation.instanceName ||
      (!optOut && (conversation.aiPaused || (message.direction === 'inbound' && !clinic.whatsappAiEnabled)))) {
      await updateMessage(message.id, { status: 'held' })
      if (message.direction === 'notification') await recordDelivery(clinic.id, message.externalId, 'blocked')
      continue
    }
    if (message.direction === 'notification') {
      if (!await notificationAllowed(clinic.id, conversation.patientId, conversation.patientPhone)) {
        await updateMessage(message.id, { status: 'skipped' }); await recordDelivery(clinic.id, message.externalId, 'blocked'); continue
      }
    }
    let replyText = message.replyText
    let sending = false
    try {
      if (!replyText) {
        await updateMessage(message.id, { status: 'processing', attempts: message.attempts + 1, error: null })
        if (optOut) {
          replyText = 'WhatsApp bildirim tercihiniz kapatıldı. Dilerseniz destek almak için buradan yazabilirsiniz.'
        } else {
          const allowLocationSharing = (await getSetting('ai.whatsapp.allow_location_sharing', clinic.id)) !== 'false'
          let locationUrl: string | null = null
          if (allowLocationSharing && detectLocationRequest(message.text)) {
            const [{ getBusinessProfile }, { hasWhatsAppLocationAction }] = await Promise.all([
              import('./business-profile'),
              import('./voice-whatsapp'),
            ])
            if (!(await hasWhatsAppLocationAction(clinic.id)) && !(await getBusinessProfile(clinic.id))) {
              locationUrl = await getSetting('whatsapp.location_url', clinic.id)
            }
          }
          if (locationUrl) {
            const locationMessage = await getSetting('whatsapp.location_message', clinic.id)
            const defaultLocText = 'İşletmemizin konumuna aşağıdaki bağlantıdan ulaşabilirsiniz:'
            replyText = `${locationMessage || defaultLocText}\n${locationUrl}`
          }
        }
        if (!replyText) {
          const previous = await db.select().from(whatsappMessages).where(and(eq(whatsappMessages.conversationId, conversationId), sql`${whatsappMessages.sequence} < ${message.sequence}`))
            .orderBy(desc(whatsappMessages.sequence)).limit(25)
          const messageHistory = previous.reverse().flatMap(m => [
            { role: m.direction === 'inbound' ? 'user' : 'model', text: formatWhatsAppMessageForHistory(m.text, m.media) },
            ...(m.direction === 'inbound' && m.status === 'sent' && m.replyText ? [{ role: 'model', text: m.replyText }] : []),
          ])
          const history = messageHistory.length > 0
            ? messageHistory
            : (Array.isArray(conversation.history) ? conversation.history.slice(-20) : [])
          const incomingMedia = message.direction === 'inbound' ? extractStoredWhatsAppMedia(message.media) : null
          const activeWaFlow = incomingMedia ? await getActiveFlow('whatsapp', clinic.id).catch(() => null) : null
          const imageActionConfig = activeWaFlow
            ? findWhatsAppImageLookupActionConfig(activeWaFlow.nodes, activeWaFlow.edges)
            : null
          const imageResult = incomingMedia
            ? await processInboundWhatsAppImage({
                clinicId: clinic.id,
                conversationId,
                messageId: message.id,
                rawText: message.text,
                media: incomingMedia,
                actionConfig: imageActionConfig,
                clinic,
              })
            : null
          const effectiveUserText = imageResult ? imageResult.userText : message.text
          const isFirstTurn = history.length === 0
          const isVagueOpening = !imageResult && isFirstTurn && isNonSubstantiveWhatsAppOpening(message.text)
          const prompt = await buildSystemPrompt('', 'whatsapp')
          const { BUSINESS_PROFILE_FLOW_RULE, BUSINESS_PROFILE_MARKER } = await import('./business-profile')
          let flowStepInstruction = ''
          let dynamicProfileContext = ''
          let waEngine: import('./flow-engine').FlowEngine | null = null
          try {
            const { prepareWhatsAppTurnContext } = await import('./whatsapp-dynamic-links')
            const turnCtx = await prepareWhatsAppTurnContext({
              clinicId: clinic.id,
              conversationId,
              incomingText: effectiveUserText,
              phone: conversation.patientPhone,
              patientId: conversation.patientId,
              isVagueOpening,
              existingActiveContext: conversation.activeDynamicContext ?? null,
              extraFieldPatch: imageResult?.fieldPatch,
              extraPromptContext: imageResult?.promptContext,
              extraStepGuardNote: imageResult?.stepGuardNote,
              eventTrigger: imageResult ? 'on_whatsapp_image' : 'on_whatsapp_message',
            })
            waEngine = turnCtx.waEngine
            flowStepInstruction = turnCtx.flowStepInstruction
            dynamicProfileContext = turnCtx.dynamicProfileContext
          } catch {}
          const tools = (await buildToolDeclarations('whatsapp')).filter(t => {
            if (!WHATSAPP_TOOL_NAMES.has(t.name || '')) return false
            if (!waEngine && t.name === 'akisBilgisiGuncelle') return false
            return true
          })
          const [liveModel, textModelSetting, useLiveSetting, waOffTopicAction] = await Promise.all([
            resolveLiveModel(),
            getSetting('ai.text_model'),
            getSetting('whatsapp.use_live_api'),
            getSetting('ai.whatsapp.off_topic_action', clinic.id),
          ])
          const extraWaTools = waOffTopicAction === 'pause_ai'
            ? [handoffDeclaration, pauseOffTopicDeclaration]
            : [handoffDeclaration]
          replyText = await generateWhatsAppReply({
            model: liveModel,
            textModel: textModelSetting || process.env.GEMINI_TEXT_MODEL || undefined,
            useLiveAudio: useLiveSetting === 'true',
            text: effectiveUserText,
            history,
            systemPrompt: `${prompt}${dynamicProfileContext}${flowStepInstruction}

Kanal: WhatsApp. İşletme: ${clinic.name}. Tarih/saat: ${new Date().toLocaleString('tr-TR', { timeZone: 'Europe/Istanbul' })}.
Doğrulanmış telefon: ${conversation.patientPhone || 'bilinmiyor'}.${prompt.includes(BUSINESS_PROFILE_MARKER) ? `\n${BUSINESS_PROFILE_FLOW_RULE}` : ''}`,
            tools: [...tools, ...extraWaTools],
            executeTool: (name, args) => executeWhatsAppTool(name, args, { clinicId: clinic.id, conversationId, messageId: message.id, phone: conversation.patientPhone, remoteJid: conversation.remoteJid, flowEngine: waEngine }),
          })
        }
        await updateMessage(message.id, { status: 'reply_ready', replyText })
      }
      // Re-read global controls immediately before the externally visible action.
      const currentClinic = await getWhatsAppClinic(clinic.id)
      const currentInstanceName = resolveActiveWhatsAppInstanceName(currentClinic)
      if (!currentClinic.whatsappEnabled || (currentClinic.whatsappProvider !== 'n8n_meta' && !isEvolutionConnected(currentClinic)) || currentInstanceName !== conversation.instanceName) {
        await updateMessage(message.id, { status: 'held' })
        if (message.direction === 'notification') await recordDelivery(clinic.id, message.externalId, 'blocked')
        continue
      }
      if (message.direction === 'notification' && !await notificationAllowed(clinic.id, conversation.patientId, conversation.patientPhone)) {
        await updateMessage(message.id, { status: 'skipped' }); await recordDelivery(clinic.id, message.externalId, 'blocked'); continue
      }

      if (currentClinic.whatsappProvider === 'n8n_meta') {
        const lastInboundMs = conversation.lastInboundAt ? new Date(conversation.lastInboundAt).getTime() : 0
        const within24hWindow = lastInboundMs > 0 && Date.now() - lastInboundMs < 24 * 60 * 60_000
        const transport = transportForClinic(currentClinic)
        if (!within24hWindow) {
          const templates = normalizeWhatsAppTemplates(currentClinic.whatsappTemplates)
          const selectedTemplate = (message.direction === 'notification'
            ? templates.find(t => t.category === 'appointment_reminder')
            : undefined) || templates[0]
          if (!selectedTemplate) {
            await updateMessage(message.id, {
              status: 'held',
              replyText,
              error: '24 saatlik Meta penceresi dışında ve onaylı şablon tanımlı değil.',
            })
            if (message.direction === 'notification') await recordDelivery(clinic.id, message.externalId, 'blocked')
            continue
          }
          await updateMessage(message.id, { status: 'sending', replyText, attempts: message.attempts + 1 })
          sending = true
          const sent = await transport.sendTemplate(conversation.remoteJid!, {
            name: selectedTemplate.name,
            language: selectedTemplate.language || 'tr',
            components: [
              {
                type: 'body',
                parameters: [{ type: 'text', text: replyText }],
              },
            ],
          })
          await updateMessage(message.id, { status: 'sent', providerMessageId: sent.messageId, error: null })
          if (message.direction === 'notification') await recordDelivery(clinic.id, message.externalId, 'sent')
          continue
        }
        await updateMessage(message.id, { status: 'sending', replyText, attempts: message.attempts + 1 })
        sending = true
        const sent = await transport.sendText(conversation.remoteJid!, replyText)
        await updateMessage(message.id, { status: 'sent', providerMessageId: sent.messageId, error: null })
        if (message.direction === 'notification') await recordDelivery(clinic.id, message.externalId, 'sent')
        continue
      }

      const credentials = credentialsFor(currentClinic)
      await updateMessage(message.id, { status: 'sending', replyText, attempts: message.attempts + 1 })
      sending = true
      const sent = await sendWhatsAppText(conversation.remoteJid!, credentials, replyText)
      await updateMessage(message.id, { status: 'sent', providerMessageId: sent.messageId, error: null })
      if (message.direction === 'notification') await recordDelivery(clinic.id, message.externalId, 'sent')
    } catch (error) {
      const uncertain = sending && (!(error instanceof EvolutionError) || error.uncertain)
      const attempts = message.attempts + 1
      const retryable = !uncertain && attempts < 3 && (!(error instanceof EvolutionError) || error.status === 429)
      const status = uncertain ? 'uncertain' : retryable ? replyText ? 'reply_ready' : 'pending' : 'failed'
      console.error('[WhatsApp] Mesaj işleme hatası:', {
        conversationId,
        messageId: message.id,
        status,
        attempts,
        error: error instanceof Error ? error.message.slice(0, 300) : String(error),
      })
      await updateMessage(message.id, { status, attempts, replyText,
        availableAt: new Date(Date.now() + 10_000 * 2 ** attempts),
        error: uncertain ? 'Gönderim sonucu belirsiz. WhatsApp üzerinden kontrol edin.' : error instanceof EvolutionError ? error.message : 'AI veya işlem servisi yanıt veremedi.',
      })
      if (!retryable && message.direction === 'notification') await recordDelivery(clinic.id, message.externalId, uncertain ? 'uncertain' : 'failed')
      if (!retryable) await pauseConversation(conversationId)
      return
    }
  }
}
