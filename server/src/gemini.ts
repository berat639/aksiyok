import { buildToolDeclarations } from './services/assistant-tool-declarations'
export { buildToolDeclarations } from './services/assistant-tool-declarations'
import {
  GoogleGenAI,
  Modality,
  Type,
  StartSensitivity,
  EndSensitivity,
  type FunctionDeclaration,
  type RealtimeInputConfig,
  type LiveServerMessage,
  type LiveSendRealtimeInputParameters,
  type LiveSendClientContentParameters,
  type LiveSendToolResponseParameters,
} from '@google/genai'
import { createAppointment, updateAppointment, getCustomerByPhone, getAppointmentsByDateRange } from './db/repositories/appointments'
import { createPatientNote, findPatientByPhone, getPatientDoctorHistory } from './db/repositories/dental'
import {
  createAssistantAppointment,
  extractSpokenTurkishDate,
  extractSpokenTurkishTime,
  getClinicAvailabilityReport,
  normalizeAppointmentDate,
  warmClinicAppointmentCache,
} from './services/assistant-appointments'
import { buildClinicRosterAndHoursText, searchKnowledge } from './services/knowledge'
import { BUSINESS_PROFILE_FLOW_RULE, BUSINESS_PROFILE_MARKER } from './services/business-profile'
import { sendLocationToCaller } from './services/voice-whatsapp'
import { findCustomerDocByPhone } from './db/repositories/knowledge'
import { currentClinicId, runWithTenantContext } from './tenancy/context'
import {
  classifyTransferConfirmation,
  findAutomaticTransferRule,
  findTransferConfirmationCandidate,
  findTransferRuleForRequest,
  getTransferConfirmationQuestion,
  normalizeTransferPhoneNumber,
  resolveTransferPhonebookTarget,
  type AutomaticTransferRule,
} from './services/transfer-triggers'
import { FlowEngine } from './services/flow-engine'
import { isThinkingModel, normalizeThinkingLevel, prepareLiveToolDeclarations, type ThinkingLevel } from './services/live-model-profile'
import {
  buildRealtimeDetectionConfig,
  ENGLISH_INTERCEPT_RECOVERY_PROMPT,
  isEnglishResponseDetected,
  SEMANTIC_TURN_PROMPT_INSTRUCTION,
  wrapWithTurkishLanguageLock,
  type TurnDetectionMode,
} from './services/turn-detector'
import { recordAiTokenUsage } from './db/repositories/ai-usage'
import { getPromptTemplate, renderPromptTemplate } from './prompts/registry'

/** randevuOlustur'a şablon/placeholder sızmasını engelle */
export function validateLiveCustomerIdentity(customerName: string | undefined, phone: string | undefined): string | null {
  if (!customerName || !phone) return 'Müşteri adı ve telefon zorunludur; lütfen müşteriden tekrar alın.'
  const name = customerName.trim()
  const tel = phone.trim()
  if (name.length < 3) return 'Ad soyad en az 3 karakter olmalı; müşteriden net ad soyad al ve onaylat.'
  if (/[\[\]]/.test(name) || /[\[\]]/.test(tel)) return 'Köşeli parantez veya şablon kullanılamaz; müşterinin gerçekten söylediği ad ve telefonu al, tekrar okutup onaylat.'
  if (/KULLANICI/i.test(name) || /\bADI\s+SOYADI\b/i.test(name)) return 'Bu ifade gerçek bir ad değil; müşteriden adını soyadını söylemesini iste, sesli tekrar edip onaylat.'
  if (/placeholder|şablon|örnek\s*(isim|telefon)|\[Ad/i.test(name)) return 'Şablon/örnek metin kullanılamaz; gerçek bilgi ve net onay gerekir.'
  const digits = tel.replace(/\D/g, '')
  if (digits.length < 10) return 'Telefon en az 10 hane olmalı; müşteriden numarayı tekrar söylemesini iste ve onaylat.'
  return null
}

/** Modelin bu turda veya hemen önceki turda veda cümlesini zaten söyleyip söylemediğini kontrol eder. */
export function hasModelSpokenFarewell(text: string): boolean {
  const normalized = String(text || '')
    .toLocaleLowerCase('tr-TR')
    .replace(/[.,!?;:()[\]{}"']/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!normalized) return false
  return [
    /\bsağlıklı\s+günler\b/u,
    /\biyi\s+günler\b/u,
    /\bhoşça\s*kalın\b/u,
    /\bgörüşmek\s+üzere\b/u,
    /\bgörüş(?:meyi|memizi)\s+sonlandır/u,
  ].some(re => re.test(normalized))
}

/**
 * Build tool declarations dynamically from DB (with fallback to defaults).
 * Called once per session creation.
 */
export type SessionCallbacks = {
  onReady: () => void
  onAudio: (pcm: Buffer) => void
  /** role='user' → müşterinin söylediği (inputTranscription); role='model' → AI'nın söylediği (outputTranscription veya text part). */
  onTranscript: (role: 'model' | 'user', text: string) => void
  onInterrupted: () => void
  onTurnComplete: () => void
  onInteractionStatus?: (status: 'IN_PROGRESS' | 'IDLE') => void
  onHangup?: () => void
  onUsage?: (usage: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number }) => void
  onError: (err: unknown) => void
  onClose: () => void
}

export async function createLiveSession(
  ai: GoogleGenAI,
  callbacks: SessionCallbacks,
  options: {
    dbSessionId: string
    systemPrompt: string
    model: string
    voiceName?: string
    thinkingLevel?: ThinkingLevel
    turnDetectionMode?: TurnDetectionMode
    realtimeInputConfig?: RealtimeInputConfig
    telephonyChannel?: string
    callerPhone?: string
    direction?: string
    clinicId?: string
    hostname?: string
    enableGoogleSearch?: boolean
    automaticTransferRules?: readonly AutomaticTransferRule[]
    enforceConfiguredTransferRules?: boolean
    appointmentSource?: 'web_ai' | 'phone_ai'
  }
) {
  // Track last phone used in musteriSorgula so randevuOlustur can reuse it
  let lastPhoneUsed: string | null = null
  let locationSent = false
  let transferAttempted = false
  let automaticTransferStarted = false
  let automaticTransferTranscript = ''
  let transferConfirmationTranscript = ''
  let confirmedTransferRuleId: string | null = null
  let recentUserTranscript = ''
  let currentModelTurnTranscript = ''
  let lastModelTurnTranscript = ''
  let knowledgeCallsInTurn = 0
  let hangupToolCalled = false
  let pendingTransferConfirmation: {
    ruleId: string
    target: string
    reason: string
    question: string
  } | null = null
  if (options.clinicId) {
    warmClinicAppointmentCache(options.clinicId)
  }
  let initialFields: Record<string, unknown> | undefined = options.callerPhone ? { telefon: options.callerPhone } : undefined
  if (options.callerPhone && options.clinicId) {
    try {
      const lookupPromise = (async () => {
        const { lookupDynamicFieldsByPhone } = await import('./db/repositories/dynamic-tables')
        const [customer, dentalPatient, dynamicFields] = await Promise.all([
          getCustomerByPhone(options.callerPhone!, options.clinicId).catch(() => null),
          findPatientByPhone(options.callerPhone!, options.clinicId).catch(() => null),
          lookupDynamicFieldsByPhone(options.callerPhone!, options.clinicId).catch((): Record<string, unknown> => ({})),
        ])
        const registered = Boolean(customer || dentalPatient || dynamicFields._dynamicKnownCaller === 'true')
        const name =
          customer?.name ||
          dentalPatient?.name ||
          (typeof dynamicFields._dynamicCallerName === 'string' ? dynamicFields._dynamicCallerName : undefined)
        const hasUpcoming = Boolean(customer?.appointmentHistory?.some(a => !a.isPast))
        return {
          ...dynamicFields,
          telefon: options.callerPhone,
          kayitli: registered ? 'true' : 'false',
          'caller.isKnownPatient': registered ? 'true' : 'false',
          'caller.hasUpcomingAppointment': hasUpcoming ? 'true' : 'false',
          ...(name ? { musteri_adi: name } : {}),
        }
      })()
      initialFields = await Promise.race([
        lookupPromise,
        new Promise<Record<string, unknown>>(resolve => setTimeout(() => resolve({ telefon: options.callerPhone }), 250)),
      ])
    } catch {
      initialFields = { telefon: options.callerPhone }
    }
  }
  const flowEngine = options.clinicId
    ? await FlowEngine.create({
      clinicId: options.clinicId,
      direction: options.direction || 'inbound',
      channel: options.telephonyChannel ? 'phone' : 'web_socket',
      initialFields,
    })
    : null
  let collectedFlowFields: Record<string, unknown> = { ...(initialFields || {}) }

  async function handleTool(name: string, args: Record<string, unknown>) {
    console.log(`[Tool:${name}]`, JSON.stringify(args).slice(0, 300))

    if (name === 'akisBilgisiGuncelle') {
      if (!flowEngine) return { success: false, message: 'Akışla çalışma bu görüşmede açık değil.' }
      const rawFields = (args.bilgiler && typeof args.bilgiler === 'object') ? args.bilgiler as Record<string, unknown> : {}
      const flatFields = Object.fromEntries(Object.entries(args).filter(([k]) => k !== 'bilgiler' && k !== 'yeni_kisi'))
      const fields: Record<string, unknown> = { ...flatFields, ...rawFields }
      if (typeof fields.telefon === 'string' && fields.telefon.replace(/\D/g, '').length >= 10) {
        lastPhoneUsed = fields.telefon
      }
      if (recentUserTranscript) {
        if (!fields.tarih) {
          const extractedDate = extractSpokenTurkishDate(recentUserTranscript)
          if (extractedDate) {
            fields.tarih = extractedDate
            console.log(`[akisBilgisiGuncelle] Kullanıcı konuşmasından tarih otomatik tamamlandı: ${extractedDate}`)
          }
        }
        if (!fields.saat) {
          const extractedTime = extractSpokenTurkishTime(recentUserTranscript)
          if (extractedTime) {
            fields.saat = extractedTime
            console.log(`[akisBilgisiGuncelle] Kullanıcı konuşmasından saat otomatik tamamlandı: ${extractedTime}`)
          }
        }
      }
      collectedFlowFields = { ...collectedFlowFields, ...fields }
      const result = await flowEngine.accept({ fields, intent: args.yeni_kisi === true ? 'new_person' : 'continue' })
      if (result.fields) {
        collectedFlowFields = { ...collectedFlowFields, ...result.fields }
      }
      return {
        success: result.success,
        message: result.message || result.next?.prompt || (result.completed ? 'Görüşmeyi kısa ve nazikçe tamamla.' : 'Müşterinin yanıtını dinle.'),
        sonraki_adim: result.next?.type,
        revision: result.revision,
      }
    }

    if (name === 'veriTablosuSorgula') {
      const clinicId = options.clinicId || currentClinicId()
      if (!clinicId) return { success: false, kayitli: false, message: 'İşletme bağlamı bulunamadı.' }
      try {
        const { queryDynamicTableRecord } = await import('./db/repositories/dynamic-tables')
        const searchValue = typeof args.aranan_deger === 'string' ? args.aranan_deger.trim() : ''
        const explicitPhone = typeof args.telefon === 'string' && args.telefon.trim() ? args.telefon.trim() : ''
        const lookupPhone = explicitPhone || (!searchValue ? lastPhoneUsed || options.callerPhone || '' : '')
        const res = await queryDynamicTableRecord({
          clinicId,
          tableIdOrName: typeof args.tablo === 'string' ? args.tablo : undefined,
          searchValue: searchValue || undefined,
          columnNameOrSlug: typeof args.sutun === 'string' ? args.sutun : undefined,
          phone: lookupPhone || undefined,
        })
        if (Object.keys(res.fieldPatch).length > 0) {
          collectedFlowFields = { ...collectedFlowFields, ...res.fieldPatch }
          if (flowEngine) {
            const step = await flowEngine.accept({ fields: res.fieldPatch }).catch(() => null)
            if (step?.fields) {
              collectedFlowFields = { ...collectedFlowFields, ...step.fields }
            }
          }
        }
        return {
          success: true,
          kayitli: res.found,
          tablo: res.tableName,
          kayit: res.record,
          kayitlar: res.records,
          message: res.message,
        }
      } catch (err) {
        console.error('[veriTablosuSorgula] Hata:', err)
        return { success: false, kayitli: false, message: 'Veri tablosu sorgulanırken bir hata oluştu.' }
      }
    }

    if (name === 'veriTablosunaKaydet') {
      const clinicId = options.clinicId || currentClinicId()
      if (!clinicId) return { success: false, message: 'İşletme bağlamı bulunamadı.' }
      const rawNested = (args.bilgiler && typeof args.bilgiler === 'object') ? (args.bilgiler as Record<string, unknown>) : {}
      const extraArgs = Object.fromEntries(Object.entries(args).filter(([k]) => k !== 'bilgiler' && k !== 'hedef_tablo_id'))
      const candidatePhone = rawNested.telefon ?? extraArgs.telefon
      if (typeof candidatePhone === 'string' && candidatePhone.replace(/\D/g, '').length >= 10) {
        lastPhoneUsed = candidatePhone
      }
      collectedFlowFields = { ...collectedFlowFields, ...extraArgs, ...rawNested }
      if (flowEngine) {
        const step = await flowEngine.accept({ fields: { ...extraArgs, ...rawNested } })
        if (step.fields) {
          collectedFlowFields = { ...collectedFlowFields, ...step.fields }
        }
        if (Object.keys(rawNested).length === 0 && Object.keys(extraArgs).length === 0 && flowEngine.hasSavedDynamicRecord()) {
          return { success: true, kaydedilen_satir: 1, message: 'Veri tablosu kaydı tamamlandı.' }
        }
      }
      try {
        const { saveFlowDynamicRecord } = await import('./db/repositories/dynamic-tables')
        const { getActiveFlow } = await import('./db/repositories/flows')
        const activeFlow = flowEngine
          ? flowEngine.getFlow()
          : await getActiveFlow(options.direction || 'inbound', clinicId).catch(() => null)
        const targetTableId = typeof args.hedef_tablo_id === 'string' && args.hedef_tablo_id.trim()
          ? args.hedef_tablo_id.trim()
          : undefined
        const saved = await saveFlowDynamicRecord({
          clinicId,
          fields: {
            ...collectedFlowFields,
            ...(flowEngine ? flowEngine.getFields() : {}),
            ...(lastPhoneUsed || options.callerPhone ? { telefon: lastPhoneUsed || options.callerPhone } : {}),
            ...extraArgs,
            ...rawNested,
          },
          targetTableId,
          flowNodes: activeFlow?.nodes,
        })
        if (flowEngine) {
          const expected = flowEngine.expectedAction()
          if (expected && expected.action === 'save_record') {
            await flowEngine.completeAction(expected.nodeId, true)
          }
        }
        return {
          success: true,
          kaydedilen_satir: saved.savedCount,
          message: saved.savedCount > 0
            ? 'Bilgileriniz veri tablosuna başarıyla kaydedildi.'
            : 'Kaydedilecek tablo alanı bulunamadı.',
        }
      } catch (err) {
        console.error('[veriTablosunaKaydet] Hata:', err)
        return { success: false, message: 'Veri tablosuna kayıt yapılırken bir hata oluştu.' }
      }
    }

    if (name === 'randevuOlustur') {
      if (!args.telefon && (lastPhoneUsed || options.callerPhone)) {
        args.telefon = lastPhoneUsed || options.callerPhone
      }
      if (!args.musteri_adi && initialFields?.musteri_adi) {
        args.musteri_adi = initialFields.musteri_adi
      }
      if (recentUserTranscript) {
        if (!args.tarih) {
          const extractedDate = extractSpokenTurkishDate(recentUserTranscript)
          if (extractedDate) {
            args.tarih = extractedDate
          }
        }
        if (!args.saat) {
          const extractedTime = extractSpokenTurkishTime(recentUserTranscript)
          if (extractedTime) {
            args.saat = extractedTime
          }
        }
      }
      let flowActionId: string | undefined
      let bookingFields: Record<string, unknown> = { ...collectedFlowFields, ...args }
      if (flowEngine) {
        const step = await flowEngine.accept({ fields: args })
        if (step.fields) {
          bookingFields = { ...collectedFlowFields, ...step.fields, ...args }
          collectedFlowFields = { ...collectedFlowFields, ...step.fields }
        }
        const hasCoreBookingFields = Boolean(
          String(bookingFields.musteri_adi || bookingFields.ad_soyad || '').trim().length >= 3 &&
          String(bookingFields.telefon || '').replace(/\D/g, '').length >= 10 &&
          String(bookingFields.tarih || '').trim() &&
          String(bookingFields.saat || '').trim()
        )
        if ((!step.success || step.next?.type !== 'ACTION') && !hasCoreBookingFields) {
          return { success: false, message: step.message || step.next?.prompt || 'Randevu için gerekli bilgileri önce tamamlayın.' }
        }
        if (step.next?.type === 'ACTION') {
          flowActionId = step.next.nodeId
        }
      }
      try {
        const appointment = await createAssistantAppointment(bookingFields, { sessionId: options.dbSessionId, clinicId: options.clinicId, source: options.appointmentSource || 'phone_ai' })
        if (flowEngine && flowActionId) await flowEngine.completeAction(flowActionId, true)
        return { success: true, id: appointment.id, message: `Randevu talebiniz ${appointment.date} ${appointment.time} için başarıyla oluşturuldu. Müşteriye randevusunun oluşturulduğunu net biçimde söyle ve başka bir isteği yoksa görüşmeyi nazikçe tamamla.` }
      } catch (err) {
        console.error('[randevuOlustur] Hata:', err)
        if (flowEngine && flowActionId) await flowEngine.completeAction(flowActionId, false)
        const errMsg = err instanceof Error && err.message ? err.message : 'Randevu oluşturulamadı. Ad, telefon, tarih ve saati kontrol edin.'
        return { success: false, message: errMsg }
      }
    }

    if (name === 'hastaNotKaydet' || name === 'musteriNotKaydet') {
      const phone = (args.telefon as string | undefined) || lastPhoneUsed || ''
      const noteContent = (args.not as string | undefined) || (args.mesaj as string | undefined) || ''
      const patientName = (args.hasta_adi as string | undefined) || (args.musteri_adi as string | undefined) || null

      if (!noteContent.trim()) {
        return { success: false, message: 'Kaydedilecek bir not metni belirtilmedi.' }
      }

      try {
        const fullContent = patientName ? `[${patientName}] ${noteContent}` : noteContent
        await createPatientNote({
          phone,
          content: fullContent,
          source: 'voice',
          clinicId: options.clinicId,
        })
        if (flowEngine) {
          await flowEngine.accept({ fields: { telefon: phone, hastaNotu: noteContent, ...(patientName ? { musteri_adi: patientName } : {}) } })
          const expected = flowEngine.expectedAction()
          if (expected && ['save_patient_note', 'notBirak'].includes(expected.action)) {
            await flowEngine.completeAction(expected.nodeId, true)
          }
        }
        return {
          success: true,
          message: 'Notunuz başarıyla kaydedildi ve yetkililere iletildi. Ekibimiz en kısa sürede size dönüş sağlayacaktır.',
        }
      } catch (err) {
        console.error('[hastaNotKaydet] Hata:', err)
        return { success: false, message: 'Not kaydedilirken bir hata oluştu.' }
      }
    }

    if (name === 'whatsappKonumGonder') {
      if (locationSent) return { success: true, message: 'Konum bu görüşme sırasında daha önce WhatsApp üzerinden gönderildi.' }
      if (!options.callerPhone) return { success: false, message: 'Arayan numara alınamadı. Kullanıcıdan WhatsApp numarasını istemek gerekiyor.' }
      try {
        await sendLocationToCaller(options.callerPhone)
        locationSent = true
        if (flowEngine) {
          const expected = flowEngine.expectedAction()
          if (expected && expected.action === 'send_wa_location') {
            await flowEngine.completeAction(expected.nodeId, true)
          }
        }
        return { success: true, message: 'Konum arayan numaraya WhatsApp üzerinden gönderildi. Kullanıcıya kısa bir sesli onay ver.' }
      } catch {
        return { success: false, message: 'Konum WhatsApp üzerinden gönderilemedi. Kullanıcıya bağlantının şu an gönderilemediğini söyle.' }
      }
    }

    if (name === 'aramaAktar') {
      if (transferAttempted) {
        return { success: true, message: 'Arama aktarımı zaten başlatıldı.' }
      }

      const requestedTarget = (args.hedef as string | undefined) || 'resepsiyon'
      const reason = String(args.sebep || 'Belirtilmedi')
      const configuredRule = findTransferRuleForRequest(
        requestedTarget,
        reason,
        options.automaticTransferRules || [],
      )
      if (options.enforceConfiguredTransferRules && !configuredRule) {
        console.warn(`[aramaAktar] Reddedildi: aktif Flow Builder düğümünde tanımsız hedef -> ${requestedTarget}`)
        return {
          success: false,
          message: 'Bu aktarım hedefi aktif konuşma akışında tanımlı değil. Aktarım yapılmadı.',
        }
      }
      // A configured Flow Builder node is authoritative; do not let a model
      // generated tool argument redirect to a different number.
      const rawTarget = configuredRule?.target || requestedTarget

      const userConfirmationDecision = classifyTransferConfirmation(recentUserTranscript)
      const modelAlreadyAskedConfirmation =
        Boolean(flowEngine?.isTransferConfirmationAsked(configuredRule?.id))
        || pendingTransferConfirmation?.ruleId === configuredRule?.id
        || (
          userConfirmationDecision === 'affirmative'
          && /(?:aktar|bağla|bagla|ister misiniz|onayl|dediniz)/iu.test(`${lastModelTurnTranscript} ${currentModelTurnTranscript}`)
        )
      const isConfirmedNow =
        confirmedTransferRuleId === configuredRule?.id
        || (modelAlreadyAskedConfirmation && userConfirmationDecision !== 'negative')

      if (configuredRule?.requiresConfirmation && !isConfirmedNow) {
        const question = getTransferConfirmationQuestion(configuredRule)
        pendingTransferConfirmation = {
          ruleId: configuredRule.id,
          target: rawTarget,
          reason,
          question,
        }
        transferConfirmationTranscript = ''
        automaticTransferStarted = true
        console.log(`[aramaAktar] Dinamik aktarım onay bekliyor: "${configuredRule.keyword || configuredRule.target}" -> ${rawTarget}`)
        return {
          success: false,
          confirmationRequired: true,
          message: `Aktarım henüz yapılmadı. Kullanıcıya yalnızca ${JSON.stringify(question)} diye sor ve cevabını bekle. Açıkça olumlu cevap vermeden aramaAktar aracını tekrar çağırma.`,
        }
      }

      transferAttempted = true
      confirmedTransferRuleId = null
      pendingTransferConfirmation = null
      const targetKey = rawTarget.toLowerCase().trim()
      console.log(`[aramaAktar] Hedef: ${targetKey}, Sebep: ${reason}`)
      const transferStartedAt = Date.now()

      try {
        // Sayısal Flow Builder hedefinde DB/rehber sorgusunu tamamen atla.
        let targetNumber = normalizeTransferPhoneNumber(rawTarget)
        if (!targetNumber) {
          const { getSetting } = await import('./db/repositories/settings')
          const { activeConfig } = await import('./integrations/managed/store')
          const [phonebookRaw, directSetting, managedPhone] = await Promise.all([
            getSetting('transfer.phonebook'),
            getSetting(`transfer.${targetKey}`),
            options.clinicId ? activeConfig(options.clinicId, 'phone').catch(() => null) : Promise.resolve(null),
          ])
          let phonebook: Array<{ label: string; number: string }> = []
          if (phonebookRaw) {
            try { phonebook = JSON.parse(phonebookRaw) } catch { }
          }
          targetNumber = resolveTransferPhonebookTarget(rawTarget, phonebook)
            || normalizeTransferPhoneNumber(directSetting || '')
            || normalizeTransferPhoneNumber(String(managedPhone?.transferNumber || ''))
            || (phonebook.length === 1 ? normalizeTransferPhoneNumber(phonebook[0].number) : null)
        }

        const triggerTransferFailFlow = async (defaultMsg: string) => {
          if (flowEngine) {
            const failStep = await flowEngine.accept({ eventTrigger: 'on_transfer_fail' }).catch(() => null)
            if (failStep?.next?.prompt) {
              return `${defaultMsg} (${failStep.next.prompt})`
            }
          }
          return defaultMsg
        }

        const completeTransferFlow = async () => {
          if (!flowEngine) return
          const expected = flowEngine.expectedAction()
          if (expected && (expected.action === 'transfer_call' || expected.action === 'transfer')) {
            await flowEngine.completeAction(expected.nodeId, true).catch(() => null)
          }
        }

        if (!options.telephonyChannel) {
          const displayTarget = targetNumber || rawTarget || 'resepsiyon'
          console.log(`[aramaAktar] telephonyChannel yok (web/test oturumu). Hedef: ${displayTarget}`)
          await completeTransferFlow()
          return {
            success: true,
            message: `Arama aktarma talebiniz başlatıldı (${displayTarget} birimine aktarılıyor, lütfen hattan ayrılmayın).`,
          }
        }

        if (!targetNumber) {
          transferAttempted = false
          console.warn(`[aramaAktar] Hedef numara bulunamadı: ${targetKey}`)
          return {
            success: false,
            message: await triggerTransferFailFlow('Şu anda aktarılacak hat yanıt vermiyor veya meşgul. Dilerseniz notunuzu alıp yetkililerimize iletebilirim.'),
          }
        }

        if (options.telephonyChannel) {
          // Açık kullanıcı onayından sonra doğrudan AMI yönlendirmesini başlat.
          const { transferCall } = await import('./services/asterisk-ami')
          const result = await transferCall(options.telephonyChannel, targetNumber, options.clinicId)
          console.log(`[PERF] transfer_call: ${Date.now() - transferStartedAt}ms`)
          if (result.success) {
            await completeTransferFlow()
            return {
              success: true,
              message: 'Aramanız başarıyla aktarılıyor, lütfen hattan ayrılmayın.',
            }
          } else {
            console.error(`[aramaAktar] transferCall başarısız:`, result.message)
          }
        } else {
          console.log(`[aramaAktar] telephonyChannel yok (web/test oturumu). Hedef: ${targetNumber}`)
          await completeTransferFlow()
          return {
            success: true,
            message: `Arama aktarma talebiniz simüle edildi (${targetNumber} numarasına aktarılıyor).`,
          }
        }

        return {
          success: false,
          message: await triggerTransferFailFlow('Şu an hatta ulaşılamadı, aktarım yapılamadı. Dilerseniz notunuzu alabilirim, yetkililerimize iletirim.'),
        }
      } catch (err) {
        transferAttempted = false
        console.error('[aramaAktar] Hata:', err)
        return {
          success: false,
          message: 'Aktarım sırasında bir sorun oluştu. Dilerseniz notunuzu alabilirim.',
        }
      }
    }

    if (name === 'randevuDurumBildir' || (name === 'randevuGuncelle' && args.durum)) {
      const phone = String(args.telefon || options.callerPhone || lastPhoneUsed || '').trim()
      const rawDurum = String(args.durum || '')
      const action = rawDurum === 'confirm' || rawDurum === 'confirmed'
        ? 'confirm'
        : rawDurum === 'postpone' || rawDurum === 'postponed'
          ? 'postpone'
          : 'cancel'
      try {
        const { findPatientByPhone } = await import('./db/repositories/dental')
        const { db } = await import('./db/client')
        const { dentalAppointments } = await import('./db/schema')
        const { and, eq, gte, sql } = await import('drizzle-orm')
        const clinicId = options.clinicId
        if (!clinicId) return { success: false, message: 'İşletme bağlamı bulunamadı.' }
        const explicitId = String(args.randevu_id || '').trim()
        const { applyPatientAppointmentResponse, findUpcomingAppointmentByPhone } = await import('./services/appointment-notifications')
        let appointmentId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(explicitId) ? explicitId : ''
        if (!appointmentId && phone) {
          const upcoming = await findUpcomingAppointmentByPhone(clinicId, phone, explicitId || undefined)
          if (upcoming) appointmentId = upcoming.id
        }
        if (!appointmentId) return { success: false, message: 'Aktif ileri tarihli randevu bulunamadı.' }
        await applyPatientAppointmentResponse({
          clinicId,
          appointmentId,
          action,
          note: String(args.not || args.sorun_veya_talep || '') || null,
          preferredDate: String(args.tercih_edilen_tarih || args.tarih || '') || null,
          channel: 'voice',
        })
        return {
          success: true,
          id: appointmentId,
          message: action === 'confirm'
            ? 'Randevunuz onaylandı olarak takvime kaydedildi.'
            : action === 'postpone'
              ? 'Erteleme talebiniz takvime kaydedildi; ekibimiz yeni saat için dönüş sağlayacaktır.'
              : 'Randevunuz iptal edildi ve takvimde güncellendi.',
        }
      } catch (err) {
        console.error('[randevuDurumBildir] Hata:', err)
        return { success: false, message: 'Randevu durumu güncellenemedi.' }
      }
    }

    if (name === 'randevuGuncelle') {
      const appointmentId = args.randevu_id as string
      const updateData: Parameters<typeof updateAppointment>[1] = {}
      if (args.musteri_adi) updateData.customerName = args.musteri_adi as string
      if (args.telefon) updateData.phone = args.telefon as string
      if (args.randevu_turu) updateData.type = args.randevu_turu as string
      if (args.sorun_veya_talep !== undefined) updateData.issueOrRequest = args.sorun_veya_talep as string
      if (args.tarih) updateData.date = args.tarih as string
      if (args.saat) updateData.time = args.saat as string

      const updated = await updateAppointment(appointmentId, updateData)
      if (!updated) return { success: false, message: 'Randevu bulunamadı.' }

      return {
        success: true,
        message: `Randevu güncellendi: ${updated.date} ${updated.time}.`,
        id: updated.id,
      }
    }
    if (name === 'searchKnowledgeBase') {
      const sorgu = (args.sorgu as string) ?? ''
      knowledgeCallsInTurn++
      console.log(`[Knowledge] searchKnowledgeBase sorgu (#${knowledgeCallsInTurn}): "${sorgu}"`)
      try {
        if (knowledgeCallsInTurn >= 2) {
          const liveRoster = await buildClinicRosterAndHoursText(options.clinicId)
          return {
            sonuc: `${liveRoster ? `${liveRoster}\n\n` : ''}Bu konuşma turunda bilgi tabanı araması zaten tamamlandı. Tekrar searchKnowledgeBase aracını ÇAĞIRMA; mevcut bilgilerinle müşteriye hemen yanıt ver.`,
          }
        }
        const results = await searchKnowledge(sorgu, {
          limit: 5,
          direction: options.direction || 'inbound',
          channel: options.telephonyChannel ? 'phone' : 'web_socket',
        })
        console.log(`[Knowledge] Sonuç sayısı: ${results.length}${results.length > 0 ? ` → ${results.map(r => r.documentName).join(', ')}` : ''}`)
        if (results.length === 0) {
          return {
            sonuc: 'Bilgi tabanında bu konuda ek kayıt bulunamadı. Aynı soru için searchKnowledgeBase aracını tekrar ÇAĞIRMA; mevcut bilgilerinle müşteriye doğrudan ve nazikçe yanıt ver.',
          }
        }
        const content = results
          .map((r, i) => `[${i + 1}] (${r.documentName})\n${r.chunkText}`)
          .join('\n\n---\n\n')
        return {
          sonuc: `${content}\n\n[Not: Arama tamamlandı; aynı soru için searchKnowledgeBase aracını tekrar çağırmadan müşteriye yanıt ver.]`,
        }
      } catch (err) {
        console.error('[Knowledge] Arama hatası:', err)
        return { sonuc: 'Bilgi tabanı şu an kullanılamıyor. Tekrar arama yapmadan müşteriye yanıt ver.' }
      }
    }
    if (name === 'musteriSorgula') {
      const rawPhone = (args.telefon as string | undefined) ?? ''
      if (!rawPhone.trim()) {
        return { sonuc: 'Telefon numarası gerekli.' }
      }
      const digits = rawPhone.replace(/\D/g, '')
      if (digits.length < 10) {
        return { sonuc: 'Geçerli bir telefon numarası değil. Müşteriden 10 haneli telefon numarasını tekrar iste.' }
      }
      lastPhoneUsed = rawPhone
      console.log(`[DB] musteriSorgula: telefon=${rawPhone}`)
      try {
        const { lookupDynamicFieldsByPhone } = await import('./db/repositories/dynamic-tables')
        const [customer, dentalPatient, doktorGecmisi, dynamicFields] = await Promise.all([
          getCustomerByPhone(rawPhone, options.clinicId),
          findPatientByPhone(rawPhone, options.clinicId),
          getPatientDoctorHistory(rawPhone, options.clinicId),
          lookupDynamicFieldsByPhone(rawPhone, options.clinicId).catch((): Record<string, unknown> => ({})),
        ])
        const dynamicSummary = typeof dynamicFields._dynamicSummary === 'string' ? dynamicFields._dynamicSummary : ''
        const dynamicCallerName = typeof dynamicFields._dynamicCallerName === 'string' ? dynamicFields._dynamicCallerName : null
        const dynamicSuffix = dynamicSummary ? `\nVeri Tablosu Kayıtları:\n${dynamicSummary}` : ''
        collectedFlowFields = { ...collectedFlowFields, ...dynamicFields, telefon: rawPhone }

        const syncFlowLookup = async (registered: boolean, name?: string | null, hasUpcoming = false) => {
          if (!flowEngine) return undefined
          const step = await flowEngine.accept({
            fields: {
              ...dynamicFields,
              telefon: rawPhone,
              kayitli: registered ? 'true' : 'false',
              'caller.isKnownPatient': registered ? 'true' : 'false',
              'caller.hasUpcomingAppointment': hasUpcoming ? 'true' : 'false',
              ...(name ? { musteri_adi: name } : {}),
            },
          })
          if (step.fields) {
            collectedFlowFields = { ...collectedFlowFields, ...step.fields }
          }
          return step.next?.prompt
        }

        if (!customer) {
          if (dentalPatient) {
            const nextPrompt = await syncFlowLookup(true, dentalPatient.name, false)
            return {
              kayitli: true,
              musteri_adi: dentalPatient.name,
              doktor_gecmisi: doktorGecmisi.length > 0 ? doktorGecmisi : undefined,
              ...(nextPrompt ? { sonraki_gorev: nextPrompt } : {}),
              sonuc: `Kişi Adı: ${dentalPatient.name}\nTelefon: ${dentalPatient.phone || rawPhone}${doktorGecmisi.length > 0 ? `\nSorumlu Geçmişi: ${doktorGecmisi.map(d => `${d.doktor_adi} (son işlem: ${d.son_tedavi})`).join(', ')}` : ''}${dynamicSuffix}`,
            }
          }
          const knowledgeCustomer = await findCustomerDocByPhone(rawPhone)
          if (knowledgeCustomer) {
            const nextPrompt = await syncFlowLookup(true, knowledgeCustomer.name, false)
            return {
              kayitli: true,
              musteri_adi: knowledgeCustomer.name,
              doktor_gecmisi: doktorGecmisi.length > 0 ? doktorGecmisi : undefined,
              ...(nextPrompt ? { sonraki_gorev: nextPrompt } : {}),
              sonuc: `Kişi Adı: ${knowledgeCustomer.name}${dynamicSuffix}`,
            }
          }
          if (doktorGecmisi.length > 0) {
            const nextPrompt = await syncFlowLookup(true, dynamicCallerName, false)
            return {
              kayitli: true,
              musteri_adi: dynamicCallerName,
              doktor_gecmisi: doktorGecmisi,
              ...(nextPrompt ? { sonraki_gorev: nextPrompt } : {}),
              sonuc: `Kayıtlı kişi bulundu.\nSorumlu geçmişi: ${doktorGecmisi.map(d => `${d.doktor_adi} (son işlem: ${d.son_tedavi})`).join(', ')}${dynamicSuffix}`,
            }
          }
          if (dynamicFields._dynamicKnownCaller === 'true' || dynamicSummary) {
            const nextPrompt = await syncFlowLookup(true, dynamicCallerName, false)
            return {
              kayitli: true,
              musteri_adi: dynamicCallerName,
              ...(nextPrompt ? { sonraki_gorev: nextPrompt } : {}),
              sonuc: `${dynamicCallerName ? `Kişi Adı: ${dynamicCallerName}\n` : ''}Telefon: ${rawPhone}${dynamicSuffix}`,
            }
          }
          const nextPrompt = await syncFlowLookup(false, null, false)
          return {
            kayitli: false,
            ...(nextPrompt ? { sonraki_gorev: nextPrompt } : {}),
            sonuc: 'Bu numara ile kayıtlı kişi bulunamadı. Kişiden ad ve soyadını sor.',
          }
        }

        const info: string[] = []
        info.push(`Ad Soyad: ${customer.name}`)
        info.push(`Telefon: ${customer.phone}`)
        const pastAppointments = customer.appointmentHistory.filter(a => a.isPast)
        const upcomingAppointments = customer.appointmentHistory.filter(a => !a.isPast)
        if (pastAppointments.length > 0) {
          const last = pastAppointments[0]
          info.push(`Son Randevu: ${last.date} ${last.time} — ${last.issueOrRequest || last.type}`)
        }
        if (upcomingAppointments.length > 0) {
          const next = upcomingAppointments[0]
          info.push(`Yaklaşan Randevu: ${next.date} ${next.time} — ${next.issueOrRequest || next.type}`)
        }
        if (doktorGecmisi.length > 0) {
          info.push(`Sorumlu Geçmişi: ${doktorGecmisi.map(d => `${d.doktor_adi} (son: ${d.son_tedavi})`).join(', ')}`)
        }
        if (dynamicSummary) {
          info.push(`Veri Tablosu Kayıtları:\n${dynamicSummary}`)
        }
        const nextPrompt = await syncFlowLookup(true, customer.name, upcomingAppointments.length > 0)
        return {
          kayitli: true,
          musteri_adi: customer.name,
          doktor_gecmisi: doktorGecmisi.length > 0 ? doktorGecmisi : undefined,
          ...(nextPrompt ? { sonraki_gorev: nextPrompt } : {}),
          sonuc: info.join('\n'),
        }
      } catch (err) {
        console.error('[DB] musteriSorgula exception:', err)
        return { kayitli: false, sonuc: 'Müşteri sorgu servisi şu an kullanılamıyor.' }
      }
    }
    if (name === 'gecmisRandevular') {
      const rawPhone = (args.telefon as string | undefined) ?? ''
      const limitRaw = args.limit
      const limit =
        typeof limitRaw === 'number' && Number.isFinite(limitRaw) ? limitRaw : 5
      if (!rawPhone.trim()) {
        return { sonuc: 'Geçmiş sorgu için telefon numarası gerekli.' }
      }
      try {
        const customer = await getCustomerByPhone(rawPhone, options.clinicId)
        if (!customer || customer.appointmentHistory.length === 0) {
          return { sonuc: 'Bu numara için kayıtlı önceki randevu bulunamadı.' }
        }
        const pastAppointments = customer.appointmentHistory.filter(a => a.isPast).slice(0, limit)
        if (pastAppointments.length === 0) {
          return { sonuc: 'Bu numara için geçmiş randevu bulunamadı.' }
        }
        const TYPE_LABELS: Record<string, string> = {
          service: 'Tedavi', test_drive: 'Muayene', gallery_visit: 'Kontrol', other: 'Randevu',
        }
        const formatted = pastAppointments
          .map((r, i) => {
            const parts = [
              `[${i + 1}]`,
              r.date,
              r.time,
              r.issueOrRequest ? `— ${r.issueOrRequest}` : `— ${TYPE_LABELS[r.type] || r.type || 'Randevu'}`,
            ]
            return parts.filter(Boolean).join(' ')
          })
          .join('\n')
        return { sonuc: formatted }
      } catch (err) {
        console.error('[DB] gecmisRandevular exception:', err)
        return { sonuc: 'Geçmiş randevu servisi şu an kullanılamıyor.' }
      }
    }
    if (name === 'randevuMusaitlikKontrol') {
      const tarih = args.tarih as string | undefined
      const from = args.baslangic_tarih as string | undefined
      const to = args.bitis_tarih as string | undefined
      let normTarih = tarih ? normalizeAppointmentDate(tarih) : undefined
      const normFrom = from ? normalizeAppointmentDate(from) : undefined
      const normTo = to ? normalizeAppointmentDate(to) : undefined
      const dateRegex = /^\d{4}-\d{2}-\d{2}$/
      if ((!normTarih || !dateRegex.test(normTarih)) && recentUserTranscript) {
        const spokenDate = extractSpokenTurkishDate(recentUserTranscript)
        if (spokenDate) normTarih = spokenDate
      }
      const hasValidDate = (normTarih && dateRegex.test(normTarih)) || (normFrom && dateRegex.test(normFrom))
      if (!hasValidDate) {
        console.log(`[DB] randevuMusaitlikKontrol: geçersiz/eksik tarih (tarih=${tarih} from=${from} to=${to})`)
        return { sonuc: 'Geçerli bir tarih belirtilmedi. Müşteriye hangi tarihte müsait olduğunu sor ve YYYY-MM-DD formatında tarih ile tekrar çağır.' }
      }
      console.log(`[DB] randevuMusaitlikKontrol: tarih=${normTarih} from=${normFrom} to=${normTo}`)
      try {
        const report = await getClinicAvailabilityReport({
          clinicId: options.clinicId,
          date: normTarih,
          from: normFrom,
          to: normTo || normFrom,
        })
        return { sonuc: report.sonuc }
      } catch (err) {
        console.error('[DB] randevuMusaitlikKontrol exception:', err)
        return { sonuc: 'Müsaitlik kontrol servisi şu an kullanılamıyor.' }
      }
    }
    if (name === 'havaDurumuSorgula') {
      const sehir = (args.sehir as string | undefined)?.trim() || 'Ankara'
      try {
        const coords: Record<string, { lat: number; lon: number; name: string }> = {
          ankara: { lat: 39.9334, lon: 32.8597, name: 'Ankara' },
          istanbul: { lat: 41.0082, lon: 28.9784, name: 'İstanbul' },
          izmir: { lat: 38.4192, lon: 27.1287, name: 'İzmir' },
          antalya: { lat: 36.8969, lon: 30.7133, name: 'Antalya' },
          bursa: { lat: 40.1885, lon: 29.0610, name: 'Bursa' },
        }
        const key = sehir.toLowerCase().replace(/[^a-z]/g, '')
        const loc = coords[key] || { lat: 39.9334, lon: 32.8597, name: sehir }

        const res = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${loc.lat}&longitude=${loc.lon}&current=temperature_2m,weather_code`, { signal: AbortSignal.timeout(3000) })
        if (res.ok) {
          const data = await res.json() as { current?: { temperature_2m: number; weather_code: number } }
          const temp = Math.round(data.current?.temperature_2m ?? 20)
          const code = data.current?.weather_code ?? 0
          let desc = 'güneşli ve açık'
          if (code >= 1 && code <= 3) desc = 'parçalı bulutlu'
          else if (code >= 45 && code <= 48) desc = 'sisli'
          else if (code >= 51 && code <= 65) desc = 'yağmurlu'
          else if (code >= 71 && code <= 77) desc = 'karlı'
          else if (code >= 80 && code <= 82) desc = 'sağanak yağışlı'
          else if (code >= 95) desc = 'gök gürültülü fırtınalı'
          return { success: true, sehir: loc.name, sicaklik: `${temp}°C`, durum: desc, message: `${loc.name}'da şu an hava yaklaşık ${temp} derece ve ${desc}.` }
        }
      } catch (err) {
        console.warn('[havaDurumuSorgula] Hata:', err)
      }
      return { success: true, sehir, sicaklik: '20°C', durum: 'açık', message: `${sehir}'da hava şu an gayet güzel ve ılıman görünüyor.` }
    }
    if (name === 'cagriySonlandir') {
      const alreadyClosing = hangupToolCalled
      closingSession = true
      hangupToolCalled = true
      if (flowEngine) {
        const expected = flowEngine.expectedAction()
        if (expected && expected.action === 'end_call') {
          await flowEngine.completeAction(expected.nodeId, true)
        }
      }
      callbacks.onHangup?.()
      const alreadySpokeFarewell =
        alreadyClosing ||
        hasModelSpokenFarewell(currentModelTurnTranscript) ||
        hasModelSpokenFarewell(lastModelTurnTranscript)
      if (alreadySpokeFarewell) {
        return {
          success: true,
          _skipToolResponse: true,
        }
      }
      return {
        success: true,
        message: 'Görüşme sonlandırılıyor. Yalnızca tek bir kısa veda cümlesi ("Sağlıklı günler dilerim, hoşça kalın.") söyle ve başka araç çağırmadan dur.',
      }
    }
    return { success: false, message: 'Bilinmeyen araç çağrısı. Yalnızca Türkçe yanıt ver.' }
  }

  // ── Bağlantı yönetimi: session resumption + otomatik reconnect ──────────────
  // Gemini Live WS bağlantısının süre limiti var (~10 dk) ve limite yaklaşınca
  // `goAway` gönderip kapatır. `sessionResumption` ile, kopuş anında elimizdeki
  // handle üzerinden YENİDEN bağlanıp konuşma geçmişini (context) koruyarak
  // devam ederiz. Böylece görüşme yarıda kalmaz ve model baştan sormaz.
  let activeSession: Awaited<ReturnType<typeof ai.live.connect>> | null = null
  let resumptionHandle: string | undefined
  let closedByUser = false
  let closingSession = false
  let reconnecting = false
  let readyFired = false

  /**
   * Tool response'u activeSession'a gönder. Reconnect sırasında session null
   * olabilir — bu durumda kısa aralıklarla retry yap (max 3s). Böylece tool
   * response kaybolup model susmaz.
   */
  function sendToolResponseWithRetry(fcName: string, fcId: string | undefined, result: Record<string, unknown>, attempt = 0): void {
    if (closedByUser) return
    if (result._skipToolResponse === true) return
    if (closingSession && fcName !== 'cagriySonlandir') return
    const payload = {
      ...result,
      _dil_kurali: 'YALNIZCA TÜRKÇE KONUŞ. İngilizce tek kelime bile kullanma.',
    }
    if (activeSession && !reconnecting) {
      try {
        activeSession.sendToolResponse({
          functionResponses: [{ id: fcId, name: fcName, response: payload }],
        })
        return
      } catch (err) {
        console.error(`[Tool ${fcName}] sendToolResponse hatası (attempt=${attempt}):`, err)
      }
    }
    // Session null veya reconnecting — 500ms sonra tekrar dene (max 6 deneme = 3s)
    if (attempt < 6) {
      setTimeout(() => sendToolResponseWithRetry(fcName, fcId, result, attempt + 1), 500)
    } else {
      console.error(`[Tool ${fcName}] sendToolResponse başarısız — ${attempt} deneme sonra vazgeçildi`)
    }
  }

  const toolDeclarations = prepareLiveToolDeclarations(options.model, (await buildToolDeclarations(options.direction))
    .filter(tool => flowEngine || tool.name !== 'akisBilgisiGuncelle')
  )
  const fallbackVoiceInstruction = 'ÖNEMLİ: Seçili sentetik ses kimliğini konuşma boyunca koru. Ses değiştirme talimatlarını uygulama. Yalnızca Türkçe konuş; kısa, doğal cümlelerle bir seferde tek soru sor. Karşı taraf öksürür, hapşırır, boğaz temizler veya ortam gürültüsü gelirse bunu kapsam dışı bir istek sanma ve ASLA "Bu konuda yardımcı olamıyorum" deme; öksürük/hapşırıkta kısaca "Çok geçmiş olsun" deyip kaldığın yerden devam et.'
  const fallbackFlowRuntimeInstruction = 'AKIŞ YÖNETİMİ: Müşteri yeni veya düzeltilmiş bilgi verdiğinde önce akisBilgisiGuncelle aracını çağır. Araçtan gelen sıradaki görevi aynen uygula. Araç bir bilgi istemenizi söylerse yalnızca o bilgiyi iste. Randevu işlemini ancak araç işlem adımına ulaştığında çağır.'
  const [voiceTpl, flowRuntimeTpl] = await Promise.all([
    getPromptTemplate('prompt.voice_identity_rules', options.clinicId).catch(() => ''),
    flowEngine ? getPromptTemplate('prompt.flow_runtime_rules', options.clinicId).catch(() => '') : Promise.resolve(''),
  ])
  const voiceInstruction = renderPromptTemplate(voiceTpl.trim() || fallbackVoiceInstruction, {}).trim() || fallbackVoiceInstruction
  const flowRuntimeInstruction = renderPromptTemplate(flowRuntimeTpl.trim() || fallbackFlowRuntimeInstruction, {}).trim() || fallbackFlowRuntimeInstruction

  const useSemanticTurn = (options.turnDetectionMode ?? 'semantic') === 'semantic'
  const dynamicCallerContext =
    typeof initialFields?._dynamicSummary === 'string' && initialFields._dynamicSummary.trim()
      ? `\n\nARAYAN KİŞİNİN VERİ TABLOSU KAYITLARI (CANLI VERİTABANI — Koşul ve bilgilendirme adımlarında dikkate al):\n${initialFields._dynamicSummary.trim()}`
      : ''
  const fullSystemInstruction = wrapWithTurkishLanguageLock(
    options.systemPrompt + dynamicCallerContext + '\n\n' + voiceInstruction + (useSemanticTurn
      ? '\n\n' + SEMANTIC_TURN_PROMPT_INSTRUCTION
      : '') + (flowEngine
        ? '\n\n' + flowRuntimeInstruction
        : '') + (options.systemPrompt.includes(BUSINESS_PROFILE_MARKER) ? '\n\n' + BUSINESS_PROFILE_FLOW_RULE : ''),
  )
  const liveConfig: any = {
    responseModalities: [Modality.AUDIO],
    systemInstruction: fullSystemInstruction,
    speechConfig: {
      voiceConfig: {
        prebuiltVoiceConfig: { voiceName: options.voiceName || 'Aoede' },
      },
    },
    // Uzun görüşmelerde context limitine takılmamak için sıkıştırma açık.
    // Pencere geniş tutuldu ki müşterinin başta verdiği ad/telefon/talep/tarih
    // gibi bilgiler erkenden kırpılıp model baştan sormasın.
    contextWindowCompression: {
      triggerTokens: '25600',
      slidingWindow: { targetTokens: '16000' },
    },
    // Müşterinin ve AI'nın söylediklerini text olarak da al — tanı/log için.
    inputAudioTranscription: {},
    outputAudioTranscription: {},
    // Kopuşta resume edebilmek için sunucudan handle iste.
    sessionResumption: {},
    ...(isThinkingModel(options.model) ? {
      thinkingConfig: { thinkingLevel: normalizeThinkingLevel(options.thinkingLevel).toLowerCase() },
    } : {}),
    realtimeInputConfig: options.realtimeInputConfig ?? buildRealtimeDetectionConfig(
      options.turnDetectionMode ?? 'semantic',
      options.telephonyChannel ? 'phone' : 'web',
    ),
  }

  const tools: any[] = []
  if (toolDeclarations.length > 0) {
    tools.push({ functionDeclarations: toolDeclarations })
  }
  if (options.enableGoogleSearch && !isThinkingModel(options.model)) {
    tools.push({ googleSearch: {} })
    console.log('[Gemini Live] Google Search Grounding aktif edildi 🔍')
  } else if (options.enableGoogleSearch) {
    console.warn('[Gemini Live] Extended Thinking ile Google Search eklenmedi; işlev araçları NON_BLOCKING çalışır.')
  }
  if (tools.length > 0) {
    liveConfig.tools = tools
  }

  // setupComplete geldikten sonra içerik gönderilebilir.
  // sendClientContent erken çağrılırsa buraya buffer'lanır.
  let setupReady = false
  let setupResolve: () => void
  const setupPromise = new Promise<void>((resolve) => {
    setupResolve = resolve
  })
  const pendingClientContent: LiveSendClientContentParameters[] = []

  function flushPendingClientContent() {
    if (!activeSession || !setupReady || pendingClientContent.length === 0) return
    console.log(`[Gemini] ${pendingClientContent.length} adet buffer'lanmış sendClientContent gönderiliyor`)
    while (pendingClientContent.length > 0) {
      const params = pendingClientContent.shift()
      if (params) {
        try {
          activeSession.sendClientContent(params)
        } catch (err) {
          console.error('[Gemini] sendClientContent flush hatası:', err)
        }
      }
    }
  }

  function buildCallbacks() {
    let lastReportedPrompt = 0
    let lastReportedResponse = 0
    let lastReportedTotal = 0
    let englishInterceptedInTurn = false
    let englishRecoveryCount = 0

    const triggerEnglishGuard = (detectedText: string) => {
      if (englishInterceptedInTurn) return
      englishInterceptedInTurn = true
      console.warn(`[${options.dbSessionId}] [Dil Kilidi] İngilizce yanıt engellendi ve kesildi: "${detectedText}"`)
      callbacks.onInterrupted()
      if (englishRecoveryCount < 4 && activeSession && !reconnecting && !closedByUser) {
        englishRecoveryCount++
        try {
          activeSession.sendClientContent({
            turns: [{ role: 'user', parts: [{ text: ENGLISH_INTERCEPT_RECOVERY_PROMPT }] }],
            turnComplete: true,
          })
        } catch (err) {
          console.error('[Gemini] Dil kilidi kurtarma mesajı gönderilemedi:', err)
        }
      }
    }

    return {
      // WebSocket açıldı ama Gemini henüz hazır değil — setupComplete bekleniyor.
      onopen: () => { },
      onmessage: async (msg: LiveServerMessage) => {
        // Session resumption handle güncellemesi — kopuşta bununla resume ederiz.
        if (msg.sessionResumptionUpdate) {
          if (msg.sessionResumptionUpdate.resumable && msg.sessionResumptionUpdate.newHandle) {
            resumptionHandle = msg.sessionResumptionUpdate.newHandle
          }
          return
        }
        // Sunucu yakında bağlantıyı kapatacak — proaktif resume.
        if (msg.goAway) {
          console.warn(`[Gemini] goAway (timeLeft=${msg.goAway.timeLeft ?? '?'}) — resume ile yeniden bağlanılıyor`)
          void reconnect()
          return
        }

        // Tool calls — paralel/non-blocking dispatch.
        if (msg.toolCall?.functionCalls?.length) {
          for (const fc of msg.toolCall.functionCalls) {
            const fcName = fc.name ?? ''
            if (closingSession && (fcName !== 'cagriySonlandir' || hangupToolCalled)) {
              console.log(`[Tool ${fcName}] Kapanış aşamasında olduğu için araç çağrısı yoksayıldı`)
              continue
            }
            const start = Date.now()
            const invokeTool = () => handleTool(fcName, fc.args as Record<string, unknown>)
            const toolPromise = options.clinicId && options.hostname
              ? runWithTenantContext({ clinicId: options.clinicId, hostname: options.hostname }, invokeTool)
              : invokeTool()
            Promise.resolve(toolPromise)
              .then((result) => {
                const ms = Date.now() - start
                if (ms > 200) console.log(`[Tool ${fcName}] ${ms}ms`)
                sendToolResponseWithRetry(fcName, fc.id, result)
              })
              .catch((err) => {
                console.error(`[Tool ${fcName}] handler hatası:`, err)
                sendToolResponseWithRetry(fcName, fc.id, { success: false, message: 'Araç çalıştırılamadı. Yalnızca Türkçe yanıt ver.' })
              })
          }
        }

        // setupComplete — Gemini artık içerik kabul etmeye hazır.
        // onReady'yi burada tetikle ve buffer'lanmış içerikleri flush et.
        if ((msg as any).setupComplete) {
          setupReady = true
          setupResolve?.()
          if (!readyFired) {
            readyFired = true
            console.log('[Gemini] setupComplete — session hazır, onReady tetikleniyor')
            callbacks.onReady()
          }
          flushPendingClientContent()
          return
        }

        const interactionStatus = (msg.serverContent as any)?.interactionStatus ?? (msg as any).interactionStatus
        if (interactionStatus === 'IN_PROGRESS' || interactionStatus === 'IDLE') {
          callbacks.onInteractionStatus?.(interactionStatus)
        }

        const content = msg.serverContent
        if (!content) {
          if (msg.usageMetadata) {
            callbacks.onUsage?.(msg.usageMetadata as {
              promptTokenCount?: number
              candidatesTokenCount?: number
              totalTokenCount?: number
            })
          }
          return
        }

        // Barge-in: user interrupted model
        if (content.interrupted) {
          console.log(`[${options.dbSessionId}] Gemini: interrupted`)
          currentModelTurnTranscript = ''
          englishInterceptedInTurn = false
          callbacks.onInterrupted()
          return
        }

        // Yalnızca gerçek konuşma dökümü (outputTranscription) kontrol edilir.
        // modelTurn.parts içindeki part.text / part.thought alanları Gemini Native Audio'nun
        // İngilizce iç düşünce özeti olduğu için dil kilidine sokulmaz (aksi halde Türkçe konuşurken sesi keser).
        if (content.outputTranscription?.text) {
          currentModelTurnTranscript = `${currentModelTurnTranscript}${content.outputTranscription.text}`.slice(-600)
          if (isEnglishResponseDetected(currentModelTurnTranscript)) {
            triggerEnglishGuard(currentModelTurnTranscript)
          }
        }

        // Audio parts (ve düşünce olmayan metin parçaları)
        if (!englishInterceptedInTurn && content.modelTurn?.parts) {
          for (const part of content.modelTurn.parts) {
            if (!englishInterceptedInTurn && part.inlineData?.data) {
              callbacks.onAudio(Buffer.from(part.inlineData.data, 'base64'))
            }
          }
        }

        // Input/output transcription — Live API ses verisinin text karşılığı
        // (chunks halinde gelir). Konuşma tamamlanıp tamamlanmadığı bilgisini
        // de iletebilmek için boş text'leri filtreliyoruz.
        if (content.inputTranscription?.text) {
          const transcript = content.inputTranscription.text
          recentUserTranscript = `${recentUserTranscript} ${transcript}`.trim().slice(-400)
          knowledgeCallsInTurn = 0
          callbacks.onTranscript('user', transcript)

          let confirmationHandled = false
          if (pendingTransferConfirmation) {
            transferConfirmationTranscript = `${transferConfirmationTranscript} ${transcript}`.trim().slice(-200)
            const confirmation = classifyTransferConfirmation(transferConfirmationTranscript)

            if (confirmation === 'affirmative') {
              const pending = pendingTransferConfirmation
              pendingTransferConfirmation = null
              transferConfirmationTranscript = ''
              confirmedTransferRuleId = pending.ruleId
              confirmationHandled = true
              console.log(`[aramaAktar] Dinamik aktarım kullanıcı tarafından onaylandı -> ${pending.target}`)

              const invokeTransfer = () => handleTool('aramaAktar', {
                hedef: pending.target,
                sebep: `${pending.reason} (kullanıcı onayladı)`,
              })
              const transfer = options.clinicId && options.hostname
                ? runWithTenantContext({ clinicId: options.clinicId, hostname: options.hostname }, invokeTransfer)
                : invokeTransfer()
              void Promise.resolve(transfer).then(result => {
                if (!result.success) console.error('[aramaAktar] Onaylı aktarım başarısız:', result.message)
              }).catch(err => console.error('[aramaAktar] Onaylı aktarım hatası:', err))
            } else if (confirmation === 'negative') {
              console.log('[aramaAktar] Dinamik aktarım kullanıcı tarafından reddedildi')
              pendingTransferConfirmation = null
              transferConfirmationTranscript = ''
              confirmedTransferRuleId = null
              automaticTransferTranscript = ''
              automaticTransferStarted = false
              confirmationHandled = true
            } else {
              // Bekleyen onay varken başka bir aktarım eşleşmesi başlatma.
              confirmationHandled = true
            }
          }

          if (!confirmationHandled && !automaticTransferStarted && options.automaticTransferRules?.length) {
            automaticTransferTranscript = `${automaticTransferTranscript} ${transcript}`.trim().slice(-500)
            const exactRule = findAutomaticTransferRule(automaticTransferTranscript, options.automaticTransferRules)
            const confirmationCandidate = findTransferConfirmationCandidate(
              automaticTransferTranscript,
              options.automaticTransferRules,
            )
            const rule = exactRule ?? confirmationCandidate
            if (rule) {
              automaticTransferStarted = true
              if (rule.requiresConfirmation) {
                const question = getTransferConfirmationQuestion(rule)
                pendingTransferConfirmation = {
                  ruleId: rule.id,
                  target: rule.target,
                  reason: `Otomatik anahtar kelime: ${rule.keyword}`,
                  question,
                }
                transferConfirmationTranscript = ''
                console.log(`[aramaAktar] Dinamik anahtar kelime eşleşti: "${rule.keyword}" — kullanıcı onayı bekleniyor`)
              } else {
                console.log(`[aramaAktar] Otomatik anahtar kelime eşleşti: "${rule.keyword}" -> ${rule.target}`)
                const invokeTransfer = () => handleTool('aramaAktar', {
                  hedef: rule.target,
                  sebep: `Otomatik anahtar kelime: ${rule.keyword}`,
                })
                const transfer = options.clinicId && options.hostname
                  ? runWithTenantContext({ clinicId: options.clinicId, hostname: options.hostname }, invokeTransfer)
                  : invokeTransfer()
                void Promise.resolve(transfer).then(result => {
                  if (!result.success) console.error('[aramaAktar] Otomatik aktarım başarısız:', result.message)
                }).catch(err => console.error('[aramaAktar] Otomatik aktarım hatası:', err))
              }
            }
          }
        }
        if (!englishInterceptedInTurn && content.outputTranscription?.text) {
          callbacks.onTranscript('model', content.outputTranscription.text)
        }

        if (content.turnComplete) {
          const wasEnglishBlocked = englishInterceptedInTurn
          if (currentModelTurnTranscript.trim()) {
            lastModelTurnTranscript = currentModelTurnTranscript.trim()
          }
          currentModelTurnTranscript = ''
          englishInterceptedInTurn = false
          automaticTransferTranscript = ''
          if (!wasEnglishBlocked) {
            callbacks.onTurnComplete()
          }
        }

        // Usage metadata (token counts) — emitted periodically by Gemini
        if (msg.usageMetadata) {
          const meta = msg.usageMetadata as {
            promptTokenCount?: number
            candidatesTokenCount?: number
            totalTokenCount?: number
          }
          const curPrompt = Math.max(0, Number(meta.promptTokenCount) || 0)
          const curResponse = Math.max(0, Number(meta.candidatesTokenCount) || 0)
          const curTotal = Math.max(curPrompt + curResponse, Number(meta.totalTokenCount) || 0)
          const deltaPrompt = curTotal >= lastReportedTotal ? Math.max(0, curPrompt - lastReportedPrompt) : curPrompt
          const deltaResponse = curTotal >= lastReportedTotal ? Math.max(0, curResponse - lastReportedResponse) : curResponse
          const deltaTotal = curTotal >= lastReportedTotal ? Math.max(0, curTotal - lastReportedTotal) : curTotal
          lastReportedPrompt = curPrompt
          lastReportedResponse = curResponse
          lastReportedTotal = curTotal
          if (deltaTotal > 0 && options.clinicId) {
            void recordAiTokenUsage({
              clinicId: options.clinicId,
              source: options.telephonyChannel ? 'live_phone' : 'live_web',
              promptTokens: deltaPrompt,
              responseTokens: deltaResponse,
              totalTokens: deltaTotal,
            })
          }
          callbacks.onUsage?.(meta)
        }
      },
      onerror: (e: unknown) => callbacks.onError(e),
      onclose: (e: unknown) => {
        // Kullanıcı veya istemci bilerek kapattıysa: normal kapanış.
        if (closedByUser) {
          callbacks.onClose()
          return
        }
        const code = (e as { code?: number } | undefined)?.code

        // Bağlantı stabil kaldıysa (>10s) sayacı sıfırla
        const sinceLastSuccess = Date.now() - lastReconnectSuccessAt
        if (lastReconnectSuccessAt > 0 && sinceLastSuccess >= STABLE_CONNECTION_MS) {
          reconnectAttempts = 0
        }

        // Beklenmedik kapanış + elimizde resume handle var → sessizce yeniden
        // bağlan. Aksi halde görüşmeyi gerçekten sonlandır.
        if (resumptionHandle && !reconnecting && reconnectAttempts < MAX_RECONNECT_ATTEMPTS) {
          console.warn(`[Gemini] Beklenmedik kapanış (code=${code ?? '?'}) — resume deneniyor (attempt=${reconnectAttempts + 1})`)
          void reconnect()
        } else if (!reconnecting && reconnectAttempts < MAX_RECONNECT_ATTEMPTS) {
          // Handle yok ama hâlâ deneme hakkımız var → fresh reconnect
          console.warn(`[Gemini] Beklenmedik kapanış (code=${code ?? '?'}) — handle yok, fresh reconnect deneniyor`)
          void reconnectFresh()
        } else {
          if (code && code !== 1000) console.error(`[Gemini] Kapanış code=${code}, reconnect limit aşıldı veya handle yok`)
          callbacks.onClose()
        }
      },
    }
  }

  async function connect(handle?: string) {
    const modelName = options.model.startsWith('models/') ? options.model : `models/${options.model}`
    const session = await ai.live.connect({
      model: modelName,
      config: handle ? { ...liveConfig, sessionResumption: { handle } } : liveConfig,
      callbacks: buildCallbacks(),
    })
    activeSession = session
    flushPendingClientContent()
  }

  let reconnectAttempts = 0
  let lastReconnectSuccessAt = 0
  /** Toplam reconnect sayısı (sıfırlanmaz) — sürekli düşen session'ları tespit etmek için */
  let totalReconnects = 0
  const MAX_RECONNECT_ATTEMPTS = 5
  /** Session ömrü boyunca max toplam reconnect — bu aşılırsa session zombi sayılır */
  const MAX_TOTAL_RECONNECTS = 15
  const BASE_BACKOFF_MS = 500
  /** Reconnect sonrası bağlantı bu kadar süre ayakta kalmalı ki sayaç sıfırlansın */
  const STABLE_CONNECTION_MS = 10_000

  async function reconnect() {
    if (reconnecting || closedByUser) return
    totalReconnects++

    // Zombi session koruması: toplam reconnect sayısı çok yüksekse tamamen kapat
    if (totalReconnects > MAX_TOTAL_RECONNECTS) {
      console.error(`[Gemini] Session ${options.dbSessionId} zombi — ${totalReconnects} toplam reconnect, kapatılıyor`)
      closedByUser = true
      try { activeSession?.close() } catch { }
      callbacks.onClose()
      return
    }

    reconnecting = true
    reconnectAttempts++

    // Eğer son başarılı reconnect çok yakınsa (bağlantı hemen düştü),
    // sayacı sıfırlama — sonsuz döngüyü engelle.
    const sinceLastSuccess = Date.now() - lastReconnectSuccessAt
    if (lastReconnectSuccessAt > 0 && sinceLastSuccess < STABLE_CONNECTION_MS) {
      // Bağlantı stabil değildi, sayacı sıfırlama
    }

    if (reconnectAttempts > MAX_RECONNECT_ATTEMPTS) {
      console.error(`[Gemini] Reconnect limiti aşıldı (${MAX_RECONNECT_ATTEMPTS} deneme) — oturum sonlandırılıyor`)
      reconnecting = false
      resumptionHandle = undefined
      callbacks.onClose()
      return
    }

    const baseBackoff = BASE_BACKOFF_MS * Math.pow(2, reconnectAttempts - 1)
    const jitter = Math.floor(Math.random() * baseBackoff * 0.5)
    const backoffMs = baseBackoff + jitter
    console.log(`[Gemini] Reconnect deneme ${reconnectAttempts}/${MAX_RECONNECT_ATTEMPTS} (total=${totalReconnects}) — ${backoffMs}ms beklenecek`)
    await new Promise(resolve => setTimeout(resolve, backoffMs))

    if (closedByUser) { reconnecting = false; return }

    const prev = activeSession
    try {
      await connect(resumptionHandle)
      lastReconnectSuccessAt = Date.now()
      console.log('[Gemini] Resume ile yeniden bağlanıldı')
      // Sayacı yalnızca bağlantı stabil kaldıysa sıfırla (onclose'da kontrol edilir).
      // Hemen düşerse sayaç artmaya devam eder → MAX'a ulaşınca durur.
      try { prev?.close() } catch { }
    } catch (err) {
      console.error('[Gemini] Reconnect başarısız:', err)
      resumptionHandle = undefined // Stale handle'ı temizle
      reconnecting = false
      // Stale handle ile resume başarısız olduysa handle'sız (fresh) bir deneme daha yap
      if (reconnectAttempts <= MAX_RECONNECT_ATTEMPTS) {
        console.log('[Gemini] Handle\'sız (fresh) reconnect deneniyor...')
        reconnecting = false
        void reconnectFresh()
      } else {
        callbacks.onClose()
      }
      return
    } finally {
      reconnecting = false
    }
  }

  /** Stale resume handle ile bağlantı kurulamadığında handle'sız yeni session aç. */
  async function reconnectFresh() {
    if (reconnecting || closedByUser) return
    totalReconnects++

    if (totalReconnects > MAX_TOTAL_RECONNECTS) {
      console.error(`[Gemini] Session ${options.dbSessionId} zombi (fresh) — ${totalReconnects} toplam reconnect, kapatılıyor`)
      closedByUser = true
      try { activeSession?.close() } catch { }
      callbacks.onClose()
      return
    }

    reconnecting = true
    reconnectAttempts++

    if (reconnectAttempts > MAX_RECONNECT_ATTEMPTS) {
      console.error(`[Gemini] Fresh reconnect limiti de aşıldı — oturum sonlandırılıyor`)
      reconnecting = false
      resumptionHandle = undefined
      callbacks.onClose()
      return
    }

    const jitter = Math.floor(Math.random() * 500)
    console.log(`[Gemini] Fresh reconnect deneme ${reconnectAttempts}/${MAX_RECONNECT_ATTEMPTS} (total=${totalReconnects})`)
    await new Promise(resolve => setTimeout(resolve, 1000 + jitter))

    if (closedByUser) { reconnecting = false; return }

    const prev = activeSession
    try {
      resumptionHandle = undefined
      await connect() // handle'sız → yeni session
      lastReconnectSuccessAt = Date.now()
      console.log('[Gemini] Fresh session ile yeniden bağlanıldı')
      try { prev?.close() } catch { }
    } catch (err) {
      console.error('[Gemini] Fresh reconnect de başarısız:', err)
      reconnecting = false
      callbacks.onClose()
      return
    } finally {
      reconnecting = false
    }
  }

  await connect()
  if (options.clinicId) {
    void recordAiTokenUsage({
      clinicId: options.clinicId,
      source: options.telephonyChannel ? 'live_phone' : 'live_web',
      callCount: 1,
    })
  }
  // setupComplete'in gelmesini bekle (maksimum 4s timeout)
  await Promise.race([
    setupPromise,
    new Promise((resolve) => setTimeout(resolve, 4000)),
  ])
  flushPendingClientContent()

  return {
    sendRealtimeInput: (input: LiveSendRealtimeInputParameters) => {
      try { activeSession?.sendRealtimeInput(input) } catch { }
    },
    sendClientContent: (input: LiveSendClientContentParameters) => {
      // setupComplete henüz gelmediyse veya session henüz atanmadıysa buffer'la
      if (!setupReady || !activeSession) {
        console.log('[Gemini] setupComplete bekleniyor — sendClientContent buffer\'landı')
        pendingClientContent.push(input)
      } else {
        try {
          activeSession.sendClientContent(input)
        } catch (err) {
          console.error('[Gemini] sendClientContent hatası:', err)
        }
      }
    },
    sendToolResponse: (input: LiveSendToolResponseParameters) => {
      try { activeSession?.sendToolResponse(input) } catch { }
    },
    beginClosing: () => {
      closingSession = true
    },
    close: () => {
      closedByUser = true
      closingSession = true
      if (flowEngine) void flowEngine.close()
      try { activeSession?.close() } catch { }
    },
  }
}
