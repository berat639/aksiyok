import { randomBytes } from 'node:crypto'
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm'
import { db } from '../client'
import { getClinicEntitlements } from '../../services/subscriptions'
import { clinics, dynamicColumns, dynamicRows, dynamicTables, patients, whatsappContacts, whatsappConversations, whatsappMessages } from '../schema'
import { openSecret, sealSecret } from '../../services/integration-secrets'
import {
  detectOptOut,
  evolutionRequest,
  EvolutionError,
  EvolutionTransport,
  fetchEvolutionContacts,
  last10Digits,
  N8nMetaTransport,
  normalizePhone,
  phonesMatch,
  validateEvolutionUrl,
  validateN8nWebhookUrl,
  type EvolutionContactEntry,
  type IncomingWhatsAppMessage,
  type WhatsAppCredentials,
  type WhatsAppProviderType,
  type WhatsAppTemplateDefinition,
  type WhatsAppTransport,
} from '../../integrations/whatsapp'

export type Clinic = typeof clinics.$inferSelect
export type DbTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0]

export async function getWhatsAppClinic(id: string): Promise<Clinic> {
  const [clinic] = await db.select().from(clinics).where(eq(clinics.id, id))
  if (!clinic) throw new Error('İşletme bulunamadı.')
  return clinic
}
function automaticEvolutionConfig(clinic: Clinic): WhatsAppCredentials | null {
  const baseUrl = process.env.EVOLUTION_API_URL?.trim()
  const apiKey = process.env.EVOLUTION_API_KEY?.trim()
  if (!baseUrl || !apiKey) return null
  return { baseUrl: validateEvolutionUrl(baseUrl), apiKey, instanceName: clinic.evolutionInstanceName || `voiceai-${clinic.id}` }
}
export function credentialsFor(clinic: Clinic): WhatsAppCredentials {
  if (clinic.evolutionBaseUrl && clinic.evolutionApiKey) {
    return {
      baseUrl: clinic.evolutionBaseUrl,
      apiKey: openSecret(clinic.evolutionApiKey),
      instanceName: clinic.evolutionInstanceName || `voiceai-${clinic.id}`,
    }
  }
  const automatic = automaticEvolutionConfig(clinic)
  if (automatic) return automatic
  throw new Error('WhatsApp bağlantı hizmeti şu anda hazır değil. Lütfen işletme yöneticinizden destek isteyin.')
}
export function normalizeWhatsAppTemplates(raw: unknown): WhatsAppTemplateDefinition[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((item: any): WhatsAppTemplateDefinition[] => {
    const name = typeof item?.name === 'string' ? item.name.trim() : ''
    const language = typeof item?.language === 'string' && item.language.trim() ? item.language.trim() : 'tr'
    if (!name || !/^[a-z0-9_]{1,120}$/i.test(name)) return []
    const category = typeof item?.category === 'string' ? item.category.trim() : 'general'
    const bodyPreview = typeof item?.bodyPreview === 'string' ? item.bodyPreview.slice(0, 1000) : undefined
    const paramKeys = Array.isArray(item?.paramKeys)
      ? item.paramKeys.filter((k: unknown): k is string => typeof k === 'string' && Boolean(k.trim())).map((k: string) => k.trim())
      : undefined
    return [{ name, language, category, bodyPreview, paramKeys }]
  })
}

export function resolveActiveWhatsAppInstanceName(clinic: Clinic, providerOverride?: WhatsAppProviderType): string | null {
  const provider = providerOverride ?? (clinic.whatsappProvider === 'n8n_meta' ? 'n8n_meta' : 'evolution')
  if (provider === 'n8n_meta') return 'n8n_meta'
  return clinic.evolutionInstanceName
}

export const DEFAULT_N8N_SEND_WEBHOOK_URL =
  process.env.N8N_SEND_WEBHOOK_URL?.trim() || 'http://voiceai-n8n:5678/webhook/voiceai-whatsapp-send'

export function transportForClinic(clinic: Clinic): WhatsAppTransport {
  if (clinic.whatsappProvider === 'n8n_meta') {
    const sendWebhookUrl = clinic.n8nSendWebhookUrl || DEFAULT_N8N_SEND_WEBHOOK_URL
    const secret = clinic.n8nInboundSecret ? openSecret(clinic.n8nInboundSecret) : 'voiceai-default-secret'
    let accessToken: string | null = null
    if (clinic.metaAccessToken) {
      try { accessToken = openSecret(clinic.metaAccessToken) } catch {}
    }
    return new N8nMetaTransport({
      clinicId: clinic.id,
      sendWebhookUrl,
      secret,
      phoneNumberId: clinic.metaPhoneNumberId,
      wabaId: clinic.metaWabaId,
      accessToken,
    })
  }
  return new EvolutionTransport(credentialsFor(clinic))
}

export function isEvolutionConnected(clinic: Clinic): boolean {
  return clinic.whatsappProvider !== 'n8n_meta' && clinic.evolutionConnectionState === 'open'
    && Boolean(clinic.whatsappLinkedPhone && clinic.whatsappNumberVerifiedAt)
    && clinic.whatsappSetupStatus !== 'phone_mismatch'
}

export async function getWhatsAppFlowAvailability(id: string): Promise<{ connected: boolean }> {
  const plan = await getClinicEntitlements(id)
  if (!plan.features.whatsapp) return { connected: false }
  const clinic = await getWhatsAppClinic(id)
  if (clinic.whatsappProvider === 'n8n_meta' || !clinic.evolutionInstanceName) return { connected: false }
  const state = await refreshWhatsAppConnection(id)
  return { connected: state.connected }
}

export function publicWhatsAppConfig(clinic: Clinic) {
  const provider: WhatsAppProviderType = clinic.whatsappProvider === 'n8n_meta' ? 'n8n_meta' : 'evolution'
  const automatic = automaticEvolutionConfig(clinic)
  const configured = Boolean((clinic.evolutionBaseUrl && clinic.evolutionApiKey) || automatic)
  return {
    clinicId: clinic.id, clinicName: clinic.name,
    provider,
    configured,
    connected: isEvolutionConnected(clinic),
    enabled: clinic.whatsappEnabled, aiEnabled: clinic.whatsappAiEnabled,
    connectionState: provider === 'n8n_meta'
      ? ((clinic.n8nSendWebhookUrl || DEFAULT_N8N_SEND_WEBHOOK_URL) && clinic.n8nInboundSecret ? 'open' : 'unconfigured')
      : clinic.evolutionConnectionState,
    setupStatus: clinic.whatsappSetupStatus,
    expectedPhone: clinic.whatsappExpectedPhone,
    linkedPhone: clinic.whatsappLinkedPhone,
    numberVerifiedAt: clinic.whatsappNumberVerifiedAt?.toISOString() || null,
    testPhone: clinic.whatsappTestPhone,
    testVerifiedAt: clinic.whatsappTestVerifiedAt?.toISOString() || null,
    activatedAt: clinic.whatsappActivatedAt?.toISOString() || null,
    n8nConfigured: Boolean((clinic.n8nSendWebhookUrl || DEFAULT_N8N_SEND_WEBHOOK_URL) && clinic.n8nInboundSecret),
    metaPhoneNumberId: clinic.metaPhoneNumberId || null,
    metaWabaId: clinic.metaWabaId || null,
  }
}

export function publicN8nWhatsAppConfig(clinic: Clinic, revealedInboundSecret?: string | null) {
  let inboundSecretPreview: string | null = null
  let plainSecret: string | null = revealedInboundSecret || null
  if (clinic.n8nInboundSecret) {
    try {
      const plain = openSecret(clinic.n8nInboundSecret)
      inboundSecretPreview = `${plain.slice(0, 6)}...${plain.slice(-4)}`
      if (!plainSecret) plainSecret = plain
    } catch {
      inboundSecretPreview = '••••'
    }
  }
  let metaAccessTokenPreview: string | null = null
  if (clinic.metaAccessToken) {
    try {
      const plainToken = openSecret(clinic.metaAccessToken)
      metaAccessTokenPreview = plainToken.length > 10
        ? `${plainToken.slice(0, 4)}••••${plainToken.slice(-4)}`
        : '••••'
    } catch {
      metaAccessTokenPreview = '••••'
    }
  }
  const verifyToken = clinic.metaVerifyToken || `pine_verify_${clinic.id.replace(/-/g, '').slice(0, 12)}`
  return {
    clinicId: clinic.id,
    clinicName: clinic.name,
    provider: (clinic.whatsappProvider === 'n8n_meta' ? 'n8n_meta' : 'evolution') as WhatsAppProviderType,
    enabled: clinic.whatsappEnabled,
    aiEnabled: clinic.whatsappAiEnabled,
    n8nSendWebhookUrl: clinic.n8nSendWebhookUrl || DEFAULT_N8N_SEND_WEBHOOK_URL,
    metaPhoneNumberId: clinic.metaPhoneNumberId || '',
    metaWabaId: clinic.metaWabaId || '',
    hasMetaAccessToken: Boolean(clinic.metaAccessToken),
    metaAccessTokenPreview,
    metaVerifyToken: verifyToken,
    businessPhone: clinic.whatsappExpectedPhone || '',
    n8nWebhookPath: `/api/whatsapp/n8n-webhook/${clinic.id}`,
    inboundWebhookPath: `/api/whatsapp/n8n/${clinic.id}/inbound`,
    statusWebhookPath: `/api/whatsapp/n8n/${clinic.id}/status`,
    hasInboundSecret: Boolean(clinic.n8nInboundSecret),
    inboundSecretPreview,
    revealedInboundSecret: plainSecret,
    templates: normalizeWhatsAppTemplates(clinic.whatsappTemplates),
  }
}

export async function getOrInitN8nWhatsAppConfig(id: string) {
  await ensureWhatsAppSetupSchema()
  const clinic = await getWhatsAppClinic(id)
  const defaultVerifyToken = `pine_verify_${id.replace(/-/g, '').slice(0, 12)}`
  if (!clinic.n8nInboundSecret || !clinic.metaVerifyToken || !clinic.n8nSendWebhookUrl) {
    const plain = clinic.n8nInboundSecret ? null : randomBytes(32).toString('hex')
    const [updated] = await db.update(clinics).set({
      ...(plain ? { n8nInboundSecret: sealSecret(plain) } : {}),
      ...(!clinic.metaVerifyToken ? { metaVerifyToken: defaultVerifyToken } : {}),
      ...(!clinic.n8nSendWebhookUrl ? { n8nSendWebhookUrl: DEFAULT_N8N_SEND_WEBHOOK_URL } : {}),
    }).where(eq(clinics.id, id)).returning()
    return publicN8nWhatsAppConfig(updated, plain)
  }
  return publicN8nWhatsAppConfig(clinic, null)
}

export async function saveN8nWhatsAppConfig(
  id: string,
  input: {
    provider?: WhatsAppProviderType
    n8nSendWebhookUrl?: string
    metaPhoneNumberId?: string
    metaWabaId?: string
    metaAccessToken?: string
    clearMetaAccessToken?: boolean
    metaVerifyToken?: string
    businessPhone?: string
    enabled?: boolean
    aiEnabled?: boolean
    rotateSecret?: boolean
    templates?: WhatsAppTemplateDefinition[]
  },
) {
  await ensureWhatsAppSetupSchema()
  const clinic = await getWhatsAppClinic(id)
  const provider: WhatsAppProviderType = input.provider ?? (clinic.whatsappProvider === 'n8n_meta' ? 'n8n_meta' : 'evolution')
  const sendUrlRaw = input.n8nSendWebhookUrl !== undefined
    ? (input.n8nSendWebhookUrl.trim() || DEFAULT_N8N_SEND_WEBHOOK_URL)
    : (clinic.n8nSendWebhookUrl || DEFAULT_N8N_SEND_WEBHOOK_URL)
  const sendWebhookUrl = sendUrlRaw ? validateN8nWebhookUrl(sendUrlRaw) : DEFAULT_N8N_SEND_WEBHOOK_URL
  const metaPhoneNumberId = input.metaPhoneNumberId !== undefined
    ? (input.metaPhoneNumberId.trim() || null)
    : clinic.metaPhoneNumberId
  const metaWabaId = input.metaWabaId !== undefined
    ? (input.metaWabaId.trim() || null)
    : clinic.metaWabaId
  const metaVerifyToken = input.metaVerifyToken !== undefined
    ? (input.metaVerifyToken.trim() || `pine_verify_${id.replace(/-/g, '').slice(0, 12)}`)
    : (clinic.metaVerifyToken || `pine_verify_${id.replace(/-/g, '').slice(0, 12)}`)

  let metaAccessTokenCipher = clinic.metaAccessToken
  if (input.clearMetaAccessToken) {
    metaAccessTokenCipher = null
  } else if (input.metaAccessToken !== undefined && input.metaAccessToken.trim()) {
    metaAccessTokenCipher = sealSecret(input.metaAccessToken.trim())
  }

  let expectedPhone = clinic.whatsappExpectedPhone
  if (input.businessPhone !== undefined) {
    expectedPhone = input.businessPhone.trim() ? normalizePhone(input.businessPhone.trim()) : null
  }

  let revealedSecret: string | null = null
  let secretCipher = clinic.n8nInboundSecret
  if (!secretCipher || input.rotateSecret) {
    revealedSecret = randomBytes(32).toString('hex')
    secretCipher = sealSecret(revealedSecret)
  }

  const nextEnabled = input.enabled !== undefined ? input.enabled : clinic.whatsappEnabled
  const nextAiEnabled = input.aiEnabled !== undefined ? input.aiEnabled : clinic.whatsappAiEnabled

  if (provider === 'n8n_meta' && (nextEnabled || nextAiEnabled) && !sendWebhookUrl) {
    throw new Error('n8n Meta WhatsApp gönderimlerini açmak için n8n gönderim webhook adresini girin.')
  }

  const templates = input.templates !== undefined
    ? normalizeWhatsAppTemplates(input.templates)
    : normalizeWhatsAppTemplates(clinic.whatsappTemplates)

  const [updated] = await db.update(clinics).set({
    whatsappProvider: provider,
    n8nSendWebhookUrl: sendWebhookUrl,
    metaPhoneNumberId,
    metaWabaId,
    metaAccessToken: metaAccessTokenCipher,
    metaVerifyToken,
    whatsappExpectedPhone: expectedPhone,
    n8nInboundSecret: secretCipher,
    whatsappTemplates: templates,
    whatsappEnabled: nextEnabled,
    whatsappAiEnabled: nextEnabled && nextAiEnabled,
  }).where(eq(clinics.id, id)).returning()

  return publicN8nWhatsAppConfig(updated, revealedSecret)
}
/** Reserve one stable provider identity per tenant. Platform keys stay in the server environment. */
export async function ensureAutomaticEvolutionConfig(id: string): Promise<Clinic> {
  return db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`evolution:${id}`}, 0))`)
    const [clinic] = await tx.select().from(clinics).where(eq(clinics.id, id))
    if (!clinic) throw new Error('İşletme bulunamadı.')
    const nextBaseUrl = clinic.evolutionBaseUrl || automaticEvolutionConfig(clinic)?.baseUrl || null
    if (clinic.evolutionBaseUrl === nextBaseUrl && clinic.evolutionInstanceName && clinic.evolutionWebhookSecret) return clinic
    const nextInstanceName = clinic.evolutionInstanceName || `voiceai-${clinic.id}`
    const nextWebhookSecret = clinic.evolutionWebhookSecret || sealSecret(randomBytes(32).toString('hex'))

    const [updated] = await tx.update(clinics).set({
      evolutionBaseUrl: nextBaseUrl,
      evolutionInstanceName: nextInstanceName,
      evolutionWebhookSecret: nextWebhookSecret,
    }).where(eq(clinics.id, id)).returning()
    return updated
  })
}

/** Saves operator-supplied numbers; provider credentials remain platform-owned. */
export async function configureWhatsAppSetup(id: string, input: { expectedPhone: string }) {
  const expectedPhone = normalizePhone(input.expectedPhone)
  const [clinic] = await db.update(clinics).set({
    whatsappExpectedPhone: expectedPhone,
    whatsappLinkedPhone: null,
    whatsappNumberVerifiedAt: null,
    whatsappTestPhone: null,
    whatsappSetupStatus: 'ready',
    whatsappEnabled: false,
    whatsappAiEnabled: false,
    whatsappTestCodeHash: null,
    whatsappTestExpiresAt: null,
    whatsappTestVerifiedAt: null,
    whatsappActivatedAt: null,
    whatsappActivatedBy: null,
  }).where(eq(clinics.id, id)).returning()
  if (!clinic) throw new Error('İşletme bulunamadı.')
  return publicWhatsAppConfig(clinic)
}

type EvolutionInstanceInfo = {
  name?: string
  instanceName?: string
  number?: string | number | null
  ownerJid?: string | null
  owner?: string | null
  wuid?: string | null
  instance?: {
    name?: string
    instanceName?: string
    number?: string | number | null
    ownerJid?: string | null
    owner?: string | null
    wuid?: string | null
  }
}

function linkedWhatsAppPhone(entry: EvolutionInstanceInfo | undefined): string | null {
  if (!entry) return null
  const inst = entry.instance ?? entry
  const rawCandidate =
    inst.number ??
    entry.number ??
    inst.ownerJid ??
    entry.ownerJid ??
    inst.owner ??
    entry.owner ??
    inst.wuid ??
    entry.wuid
  if (rawCandidate === undefined || rawCandidate === null) return null
  const cleaned = String(rawCandidate).split('@')[0].split(':')[0].trim()
  if (!cleaned) return null
  try { return normalizePhone(cleaned) } catch { return null }
}

async function resolveLinkedWhatsAppPhone(creds: WhatsAppCredentials): Promise<string | null> {
  try {
    const data = await evolutionRequest<unknown>(creds,
      `/instance/fetchInstances?instanceName=${encodeURIComponent(creds.instanceName)}`)
    const list: EvolutionInstanceInfo[] = Array.isArray(data)
      ? (data as EvolutionInstanceInfo[])
      : Array.isArray((data as any)?.instances)
        ? ((data as any).instances as EvolutionInstanceInfo[])
        : data && typeof data === 'object'
          ? [data as EvolutionInstanceInfo]
          : []
    const matched = list.find(item => {
      const inst = item?.instance ?? item
      return (inst?.name || inst?.instanceName || item?.name || item?.instanceName) === creds.instanceName
    })
    return linkedWhatsAppPhone(matched)
  } catch {
    return null
  }
}

/** Reads provider state only. It never creates an instance or rewrites its webhook. */
export async function refreshWhatsAppConnection(id: string) {
  const clinic = await getWhatsAppClinic(id)
  if (clinic.whatsappProvider === 'n8n_meta') return publicWhatsAppConfig(clinic)
  if (!clinic.evolutionInstanceName || !((clinic.evolutionBaseUrl && clinic.evolutionApiKey) || automaticEvolutionConfig(clinic))) {
    return publicWhatsAppConfig({ ...clinic, evolutionConnectionState: 'unconfigured' })
  }
  const creds = credentialsFor(clinic)
  let connectionState = 'unconfigured'
  try {
    const state = await evolutionRequest<{ instance?: { state?: string; status?: string }; state?: string }>(creds,
      `/instance/connectionState/${encodeURIComponent(creds.instanceName)}`)
    connectionState = state.instance?.state || state.instance?.status || state.state || 'unknown'
  } catch (error) {
    if (!(error instanceof EvolutionError) || ![400, 404].includes(error.status)) throw error
  }
  const linkedPhone = connectionState === 'open' ? await resolveLinkedWhatsAppPhone(creds) : null
  const mismatch = Boolean(linkedPhone && clinic.whatsappExpectedPhone && !phonesMatch(linkedPhone, clinic.whatsappExpectedPhone))
  const verified = connectionState === 'open' && Boolean(linkedPhone) && !mismatch
  // Evolution can report open before it publishes the owner of the paired device.
  if (connectionState === 'open' && !verified) connectionState = mismatch ? 'close' : 'connecting'
  const activate = verified && clinic.whatsappSetupStatus === 'qr_pending'
  if (!activate && clinic.evolutionConnectionState === connectionState && clinic.whatsappLinkedPhone === linkedPhone
    && Boolean(clinic.whatsappNumberVerifiedAt) === verified && (!mismatch || clinic.whatsappSetupStatus === 'phone_mismatch')) {
    return publicWhatsAppConfig(clinic)
  }
  const [updated] = await db.update(clinics).set({
    evolutionConnectionState: connectionState,
    whatsappLinkedPhone: linkedPhone,
    whatsappNumberVerifiedAt: verified ? clinic.whatsappNumberVerifiedAt || new Date() : null,
    ...(mismatch ? { whatsappSetupStatus: 'phone_mismatch' } : {}),
    ...(activate ? {
      whatsappSetupStatus: 'active',
      whatsappEnabled: clinic.whatsappActivatedAt ? clinics.whatsappEnabled : true,
      whatsappAiEnabled: clinic.whatsappActivatedAt ? clinics.whatsappAiEnabled : true,
      whatsappActivatedAt: sql`coalesce(${clinics.whatsappActivatedAt}, now())`,
    } : {}),
  }).where(and(eq(clinics.id, id), eq(clinics.whatsappSetupStatus, clinic.whatsappSetupStatus),
    eq(clinics.evolutionConnectionState, clinic.evolutionConnectionState))).returning()
  return publicWhatsAppConfig(updated || await getWhatsAppClinic(id))
}

export async function activateWhatsApp(id: string, userId: string) {
  const state = await refreshWhatsAppConnection(id)
  if (!state.connected) throw new Error('WhatsApp bağlantısı henüz doğrulanmadı.')
  const clinic = await getWhatsAppClinic(id)
  if (clinic.evolutionConnectionState !== 'open') throw new Error('WhatsApp bağlantısı açık değil.')
  if (clinic.whatsappExpectedPhone && clinic.whatsappLinkedPhone && !phonesMatch(clinic.whatsappLinkedPhone, clinic.whatsappExpectedPhone)) {
    throw new Error('Gönderimleri açmak için QR ile bağlanan işletme telefonunu doğrulayın.')
  }
  const verifiedPhone = clinic.whatsappLinkedPhone || clinic.whatsappExpectedPhone
  const [updated] = await db.update(clinics).set({
    whatsappSetupStatus: 'active',
    whatsappEnabled: true,
    whatsappAiEnabled: clinic.whatsappAiEnabled,
    whatsappExpectedPhone: clinic.whatsappExpectedPhone || verifiedPhone,
    whatsappLinkedPhone: verifiedPhone,
    whatsappNumberVerifiedAt: clinic.whatsappNumberVerifiedAt || new Date(),
    whatsappActivatedAt: new Date(),
    whatsappActivatedBy: userId,
  }).where(eq(clinics.id, id)).returning()
  return publicWhatsAppConfig(updated)
}

/** Updates clinic-controlled delivery preferences without exposing provider credentials. */
export async function updateWhatsAppPreferences(id: string, input: { enabled: boolean; aiEnabled: boolean }) {
  const state = await refreshWhatsAppConnection(id)
  const clinic = await getWhatsAppClinic(id)
  if ((input.enabled || input.aiEnabled) && (state.provider === 'n8n_meta' ? state.connectionState !== 'open' : !state.connected)) {
    throw new Error('Bu ayarları açmak için aktif bir WhatsApp bağlantısı gerekli.')
  }
  if (
    (input.enabled || input.aiEnabled) &&
    clinic.whatsappExpectedPhone &&
    clinic.whatsappLinkedPhone &&
    !phonesMatch(clinic.whatsappLinkedPhone, clinic.whatsappExpectedPhone)
  ) {
    throw new Error('Bağlı WhatsApp numarası işletme için tanımlanan numarayla eşleşmiyor.')
  }
  const nextEnabled = Boolean(input.enabled || input.aiEnabled)
  const nextAiEnabled = Boolean(nextEnabled && input.aiEnabled)

  if (nextAiEnabled) {
    // Ensure any previously auto-paused conversations are unpaused when AI auto-replies are enabled.
    await db.update(whatsappConversations)
      .set({ aiPaused: false, updatedAt: new Date() })
      .where(eq(whatsappConversations.clinicId, id))
      .catch(() => {})
  }

  const verifiedPhone = clinic.whatsappLinkedPhone || clinic.whatsappExpectedPhone
  const [updated] = await db.update(clinics).set({
    whatsappEnabled: nextEnabled,
    whatsappAiEnabled: nextAiEnabled,
    whatsappSetupStatus: nextEnabled ? 'active' : clinic.whatsappSetupStatus,
    whatsappActivatedAt: clinic.whatsappActivatedAt || new Date(),
    whatsappNumberVerifiedAt: clinic.whatsappNumberVerifiedAt || (state.connectionState === 'open' ? new Date() : null),
    whatsappExpectedPhone: clinic.whatsappExpectedPhone || verifiedPhone,
    whatsappLinkedPhone: verifiedPhone,
  }).where(eq(clinics.id, id)).returning()
  return publicWhatsAppConfig(updated)
}

/** Logs out the linked device but retains the clinic instance for a later QR reconnect. */
export async function disconnectWhatsApp(id: string) {
  const clinic = await ensureAutomaticEvolutionConfig(id)
  const creds = credentialsFor(clinic)
  try { await evolutionRequest(creds, `/instance/logout/${encodeURIComponent(creds.instanceName)}`, undefined, 'DELETE') }
  catch (error) { if (!(error instanceof EvolutionError) || error.status !== 404) throw error }
  const [updated] = await db.update(clinics).set({
    evolutionConnectionState: 'close', whatsappSetupStatus: 'ready', whatsappLinkedPhone: null,
    whatsappNumberVerifiedAt: null, whatsappEnabled: false, whatsappAiEnabled: false, whatsappActivatedAt: null,
    whatsappExpectedPhone: null,
  }).where(eq(clinics.id, id)).returning()
  return publicWhatsAppConfig(updated)
}

/** Clears the clinic's WhatsApp phone number and disconnects any active Evolution session. */
export async function clearWhatsAppSetup(id: string) {
  try {
    const clinic = await ensureAutomaticEvolutionConfig(id)
    const creds = credentialsFor(clinic)
    await evolutionRequest(creds, `/instance/logout/${encodeURIComponent(creds.instanceName)}`, undefined, 'DELETE')
  } catch {}
  const [updated] = await db.update(clinics).set({
    evolutionConnectionState: 'close',
    whatsappSetupStatus: 'not_started',
    whatsappExpectedPhone: null,
    whatsappLinkedPhone: null,
    whatsappNumberVerifiedAt: null,
    whatsappTestPhone: null,
    whatsappTestCodeHash: null,
    whatsappTestExpiresAt: null,
    whatsappTestVerifiedAt: null,
    whatsappEnabled: false,
    whatsappAiEnabled: false,
    whatsappActivatedAt: null,
    whatsappActivatedBy: null,
  }).where(eq(clinics.id, id)).returning()
  if (!updated) throw new Error('İşletme bulunamadı.')
  return publicWhatsAppConfig(updated)
}

/** Keeps a delayed migration from turning a WhatsApp setup request into a 500. */
export async function ensureWhatsAppSetupSchema() {
  await db.execute(sql`ALTER TABLE clinics ADD COLUMN IF NOT EXISTS whatsapp_setup_status text NOT NULL DEFAULT 'not_started'`)
  await db.execute(sql`ALTER TABLE clinics ADD COLUMN IF NOT EXISTS whatsapp_expected_phone text`)
  await db.execute(sql`ALTER TABLE clinics ADD COLUMN IF NOT EXISTS whatsapp_linked_phone text`)
  await db.execute(sql`ALTER TABLE clinics ADD COLUMN IF NOT EXISTS whatsapp_number_verified_at timestamptz`)
  await db.execute(sql`ALTER TABLE clinics ADD COLUMN IF NOT EXISTS whatsapp_test_phone text`)
  await db.execute(sql`ALTER TABLE clinics ADD COLUMN IF NOT EXISTS whatsapp_test_code_hash text`)
  await db.execute(sql`ALTER TABLE clinics ADD COLUMN IF NOT EXISTS whatsapp_test_expires_at timestamptz`)
  await db.execute(sql`ALTER TABLE clinics ADD COLUMN IF NOT EXISTS whatsapp_test_verified_at timestamptz`)
  await db.execute(sql`ALTER TABLE clinics ADD COLUMN IF NOT EXISTS whatsapp_activated_at timestamptz`)
  await db.execute(sql`ALTER TABLE clinics ADD COLUMN IF NOT EXISTS whatsapp_activated_by uuid REFERENCES users(id)`)
  await db.execute(sql`ALTER TABLE clinics ADD COLUMN IF NOT EXISTS whatsapp_provider text NOT NULL DEFAULT 'evolution'`)
  await db.execute(sql`ALTER TABLE clinics ADD COLUMN IF NOT EXISTS n8n_inbound_secret text`)
  await db.execute(sql`ALTER TABLE clinics ADD COLUMN IF NOT EXISTS n8n_send_webhook_url text`)
  await db.execute(sql`ALTER TABLE clinics ADD COLUMN IF NOT EXISTS meta_phone_number_id text`)
  await db.execute(sql`ALTER TABLE clinics ADD COLUMN IF NOT EXISTS meta_waba_id text`)
  await db.execute(sql`ALTER TABLE clinics ADD COLUMN IF NOT EXISTS meta_access_token text`)
  await db.execute(sql`ALTER TABLE clinics ADD COLUMN IF NOT EXISTS meta_verify_token text`)
  await db.execute(sql`ALTER TABLE clinics ADD COLUMN IF NOT EXISTS whatsapp_templates jsonb NOT NULL DEFAULT '[]'::jsonb`)
  await db.execute(sql`ALTER TABLE whatsapp_conversations ADD COLUMN IF NOT EXISTS last_inbound_at timestamptz`)
  await db.execute(sql`ALTER TABLE whatsapp_conversations ADD COLUMN IF NOT EXISTS sender_push_name text`)
  await db.execute(sql`ALTER TABLE whatsapp_conversations ADD COLUMN IF NOT EXISTS active_dynamic_context jsonb`)
  await db.execute(sql`ALTER TABLE whatsapp_messages ADD COLUMN IF NOT EXISTS media jsonb`)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS whatsapp_contacts (
      id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id    uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      phone        text NOT NULL,
      phone_last10 text NOT NULL,
      remote_jid   text,
      contact_name text NOT NULL,
      updated_at   timestamptz NOT NULL DEFAULT now()
    )
  `)
  await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS wa_contacts_clinic_phone10_idx ON whatsapp_contacts (clinic_id, phone_last10)`)
  await db.execute(sql`CREATE INDEX IF NOT EXISTS wa_contacts_clinic_jid_idx ON whatsapp_contacts (clinic_id, remote_jid)`)
}

/** An explicit QR retry replaces a previously mismatched linked device first. */
export async function prepareWhatsAppQr(id: string): Promise<Clinic> {
  await ensureWhatsAppSetupSchema()
  const clinic = await ensureAutomaticEvolutionConfig(id)
  if (clinic.whatsappProvider === 'n8n_meta') throw new Error('Bu işletme farklı bir WhatsApp bağlantısı kullanıyor.')
  if (clinic.whatsappSetupStatus === 'phone_mismatch') {
    const creds = credentialsFor(clinic)
    await evolutionRequest(creds, `/instance/logout/${encodeURIComponent(creds.instanceName)}`, undefined, 'DELETE').catch(() => {})
  }
  await ensureEvolutionInstance(clinic.id)
  if (isEvolutionConnected(clinic)) return clinic
  const [pending] = await db.update(clinics).set({ whatsappSetupStatus: 'qr_pending' })
    .where(eq(clinics.id, id)).returning()
  return pending
}

/** Idempotently create the clinic instance and keep its webhook up to date. */
export async function ensureEvolutionInstance(id: string): Promise<Clinic> {
  await ensureWhatsAppSetupSchema()
  const clinic = await ensureAutomaticEvolutionConfig(id)
  const creds = credentialsFor(clinic)
  const secretCipher = clinic.evolutionWebhookSecret || sealSecret(randomBytes(32).toString('hex'))
  if (!clinic.evolutionWebhookSecret) {
    await db.update(clinics).set({ evolutionWebhookSecret: secretCipher }).where(eq(clinics.id, clinic.id))
    clinic.evolutionWebhookSecret = secretCipher
  }
  const base = (process.env.EVOLUTION_WEBHOOK_BASE_URL || process.env.APP_URL || `http://localhost:${Number(process.env.PORT) || 3001}`).trim()
  const webhook = {
    enabled: true, url: `${base.replace(/\/$/, '')}/api/whatsapp/evolution/${clinic.id}`,
    byEvents: false, base64: false,
    headers: { 'x-voiceai-webhook-secret': openSecret(secretCipher) },
    events: ['MESSAGES_UPSERT', 'MESSAGES_UPDATE', 'CONNECTION_UPDATE', 'CONTACTS_SET', 'CONTACTS_UPSERT'],
  }

  let exists = false
  try {
    await evolutionRequest(creds, `/instance/connectionState/${encodeURIComponent(creds.instanceName)}`)
    exists = true
  } catch (error) {
    if (!(error instanceof EvolutionError) || ![400, 404].includes(error.status)) throw error
  }

  if (!exists) {
    try {
      await evolutionRequest(creds, '/instance/create', {
        instanceName: creds.instanceName,
        integration: 'WHATSAPP-BAILEYS',
        qrcode: true,
        groupsIgnore: true,
        readMessages: false,
        readStatus: false,
        syncFullHistory: false,
      })
    } catch (createError) {
      if (!(createError instanceof EvolutionError) || ![400, 403, 409].includes(createError.status)) throw createError
      if (createError.status === 400) {
        try {
          await evolutionRequest(creds, '/instance/create', {
            instanceName: creds.instanceName,
            qrcode: true,
            integration: 'WHATSAPP-BAILEYS',
          })
        } catch (retryErr) {
          if (!(retryErr instanceof EvolutionError) || ![403, 409].includes(retryErr.status)) throw retryErr
        }
      }
    }
  }

  try {
    await evolutionRequest(creds, `/webhook/set/${encodeURIComponent(creds.instanceName)}`, { webhook })
  } catch {
    try {
      await evolutionRequest(creds, `/webhook/set/${encodeURIComponent(creds.instanceName)}`, {
        enabled: true,
        url: webhook.url,
        webhookByEvents: false,
        webhookBase64: false,
        headers: webhook.headers,
        events: webhook.events,
      })
    } catch {
      try {
        await evolutionRequest(creds, `/event/webhook/set/${encodeURIComponent(creds.instanceName)}`, { webhook })
      } catch {
        try {
          await evolutionRequest(creds, '/webhook/instance', { instanceName: creds.instanceName, ...webhook })
        } catch {
          throw new Error('WhatsApp mesaj bağlantısı kurulamadı. Lütfen tekrar deneyin.')
        }
      }
    }
  }
  return clinic
}

export function patientPhoneMatches(phone: string) {
  const normalized = normalizePhone(phone).slice(1)
  // Existing Turkish records may use +90, 90, 0 or a ten-digit mobile number.
  const variants = normalized.startsWith('90') && normalized.length === 12
    ? [normalized, `0${normalized.slice(2)}`, normalized.slice(2)] : [normalized]
  return sql`regexp_replace(${patients.phone}, '[^0-9]', '', 'g') IN (${sql.join(variants.map(v => sql`${v}`), sql`, `)})`
}

export async function ensureConversation(
  tx: DbTransaction,
  clinic: Clinic,
  remoteJid: string,
  phone: string | null,
  providerOverride?: WhatsAppProviderType,
) {
  const instanceName = resolveActiveWhatsAppInstanceName(clinic, providerOverride)
  const identity = `${clinic.id}:${instanceName}:${remoteJid}`
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${identity}, 0))`)
  let [conversation] = await tx.select().from(whatsappConversations).where(and(
    eq(whatsappConversations.clinicId, clinic.id), eq(whatsappConversations.instanceName, instanceName!), eq(whatsappConversations.remoteJid, remoteJid),
  )).limit(1)
  if (conversation) return conversation
  if (phone) {
    const [legacy] = await tx.select().from(whatsappConversations).where(and(
      eq(whatsappConversations.clinicId, clinic.id), isNull(whatsappConversations.instanceName),
      sql`regexp_replace(${whatsappConversations.patientPhone}, '[^0-9]', '', 'g') = ${phone.slice(1)}`,
    )).orderBy(desc(whatsappConversations.updatedAt)).limit(1)
    if (legacy) {
      [conversation] = await tx.update(whatsappConversations).set({ instanceName, remoteJid, patientPhone: phone })
        .where(eq(whatsappConversations.id, legacy.id)).returning()
      return conversation
    }
  }
  const [patient] = phone ? await tx.select({ id: patients.id }).from(patients).where(and(eq(patients.clinicId, clinic.id), patientPhoneMatches(phone))).limit(1) : []
  ;[conversation] = await tx.insert(whatsappConversations).values({
    clinicId: clinic.id, instanceName, remoteJid, patientPhone: phone, patientId: patient?.id,
  }).returning()
  return conversation
}

export async function recordIncomingMessage(
  clinic: Clinic,
  message: IncomingWhatsAppMessage,
  providerOverride?: WhatsAppProviderType,
): Promise<string | null> {
  return db.transaction(async tx => {
    const conversation = await ensureConversation(tx, clinic, message.remoteJid, message.phone, providerOverride)
    if (message.fromMe) {
      const [own] = await tx.select({ id: whatsappMessages.id }).from(whatsappMessages).where(and(
        eq(whatsappMessages.conversationId, conversation.id),
        sql`(${whatsappMessages.providerMessageId} = ${message.externalId} OR (${whatsappMessages.status} IN ('sending','uncertain','sent','reply_ready') AND ${whatsappMessages.replyText} = ${message.text}))`,
      )).limit(1)
      if (own) return null
    }
    const [inserted] = await tx.insert(whatsappMessages).values({
      conversationId: conversation.id, externalId: message.externalId, text: message.text,
      direction: message.fromMe ? 'outbound' : 'inbound',
      status: message.fromMe ? 'received' : detectOptOut(message.text) || (clinic.whatsappAiEnabled && !conversation.aiPaused) ? 'pending' : 'held',
      ...(message.media ? { media: message.media } : {}),
    }).onConflictDoNothing().returning()
    if (!inserted) return null
    const msgDate = new Date(message.timestamp)
    await tx.update(whatsappConversations).set({
      lastMessageAt: msgDate,
      ...(message.fromMe ? {} : {
        lastInboundAt: msgDate,
        ...(message.pushName ? { senderPushName: message.pushName } : {}),
      }),
      updatedAt: new Date(),
    }).where(eq(whatsappConversations.id, conversation.id))
    return conversation.id
  })
}

const autoContactSyncCooldown = new Map<string, number>()

export async function upsertEvolutionContacts(
  clinicId: string,
  entries: EvolutionContactEntry[],
  options?: { filterInboundStrangers?: boolean },
): Promise<number> {
  if (!entries.length) return 0
  await ensureWhatsAppSetupSchema()

  let filtered = entries
  if (options?.filterInboundStrangers) {
    const [existingContacts, existingConvs] = await Promise.all([
      db.select({ phoneLast10: whatsappContacts.phoneLast10 }).from(whatsappContacts).where(eq(whatsappContacts.clinicId, clinicId)),
      db.select({
        patientPhone: whatsappConversations.patientPhone,
        senderPushName: whatsappConversations.senderPushName,
      }).from(whatsappConversations).where(eq(whatsappConversations.clinicId, clinicId)),
    ])
    const knownContactPhone10 = new Set(existingContacts.map(c => c.phoneLast10))
    const inboundPushByPhone10 = new Map<string, string>()
    for (const conv of existingConvs) {
      const p10 = last10Digits(conv.patientPhone)
      if (p10 && conv.senderPushName && !knownContactPhone10.has(p10)) {
        inboundPushByPhone10.set(p10, conv.senderPushName.trim())
      }
    }
    filtered = entries.filter(entry => {
      if (entry.explicitAddressBook || knownContactPhone10.has(entry.phoneLast10)) return true
      const strangerPush = inboundPushByPhone10.get(entry.phoneLast10)
      if (strangerPush && strangerPush.toLocaleLowerCase('tr-TR') === entry.contactName.toLocaleLowerCase('tr-TR')) {
        return false
      }
      return true
    })
  }

  let saved = 0
  for (const entry of filtered) {
    await db.insert(whatsappContacts).values({
      clinicId,
      phone: entry.phone,
      phoneLast10: entry.phoneLast10,
      remoteJid: entry.remoteJid,
      contactName: entry.contactName,
      updatedAt: new Date(),
    }).onConflictDoUpdate({
      target: [whatsappContacts.clinicId, whatsappContacts.phoneLast10],
      set: {
        phone: entry.phone,
        remoteJid: entry.remoteJid,
        contactName: entry.contactName,
        updatedAt: new Date(),
      },
    })
    saved++
  }
  return saved
}

export async function syncEvolutionContacts(clinicId: string): Promise<{ syncedCount: number }> {
  await ensureWhatsAppSetupSchema()
  const clinic = await ensureAutomaticEvolutionConfig(clinicId)
  if (clinic.whatsappProvider === 'n8n_meta') {
    throw new Error('Telefon rehberi eşitleme yalnızca karekod bağlantısında kullanılabilir.')
  }
  const creds = credentialsFor(clinic)
  const excludedPhone = clinic.whatsappLinkedPhone || clinic.whatsappExpectedPhone || null
  const contacts = await fetchEvolutionContacts(creds, excludedPhone)
  const syncedCount = await upsertEvolutionContacts(clinic.id, contacts, { filterInboundStrangers: true })
  autoContactSyncCooldown.set(clinic.id, Date.now())
  return { syncedCount }
}

export async function maybeAutoSyncEvolutionContacts(clinicId: string): Promise<void> {
  const lastAttempt = autoContactSyncCooldown.get(clinicId) || 0
  if (Date.now() - lastAttempt < 5 * 60_000) return
  autoContactSyncCooldown.set(clinicId, Date.now())
  try {
    await ensureWhatsAppSetupSchema()
    const [clinic] = await db.select().from(clinics).where(eq(clinics.id, clinicId)).limit(1)
    if (!clinic || clinic.whatsappProvider === 'n8n_meta' || clinic.evolutionConnectionState !== 'open') return
    const [existing] = await db.select({ id: whatsappContacts.id }).from(whatsappContacts).where(eq(whatsappContacts.clinicId, clinicId)).limit(1)
    if (existing) return
    await syncEvolutionContacts(clinicId)
  } catch {
    // Sessizce geç; sohbet listesi hiçbir zaman rehber eşitleme hatası yüzünden bloklanmamalı.
  }
}

export async function listWhatsAppConversationsWithContacts(clinicId: string) {
  await ensureWhatsAppSetupSchema()
  await maybeAutoSyncEvolutionContacts(clinicId)

  const [convs, clinicPatients, clinicContacts, phoneDynamicCols] = await Promise.all([
    db.select({
      id: whatsappConversations.id,
      phone: whatsappConversations.patientPhone,
      patientId: whatsappConversations.patientId,
      remoteJid: whatsappConversations.remoteJid,
      aiPaused: whatsappConversations.aiPaused,
      lastMessageAt: whatsappConversations.lastMessageAt,
    })
      .from(whatsappConversations)
      .where(eq(whatsappConversations.clinicId, clinicId))
      .orderBy(desc(whatsappConversations.lastMessageAt))
      .limit(100),
    db.select({
      id: patients.id,
      phone: patients.phone,
    })
      .from(patients)
      .where(and(eq(patients.clinicId, clinicId), eq(patients.isArchived, false))),
    db.select({
      phoneLast10: whatsappContacts.phoneLast10,
      remoteJid: whatsappContacts.remoteJid,
      contactName: whatsappContacts.contactName,
    })
      .from(whatsappContacts)
      .where(eq(whatsappContacts.clinicId, clinicId)),
    db.select({
      id: dynamicColumns.id,
      tableId: dynamicColumns.tableId,
      fieldType: dynamicColumns.fieldType,
      slug: dynamicColumns.slug,
    })
      .from(dynamicColumns)
      .innerJoin(dynamicTables, eq(dynamicColumns.tableId, dynamicTables.id))
      .where(eq(dynamicTables.clinicId, clinicId)),
  ])

  const patientIds = new Set<string>()
  const patientPhone10s = new Set<string>()
  for (const p of clinicPatients) {
    patientIds.add(p.id)
    const p10 = last10Digits(p.phone)
    if (p10) patientPhone10s.add(p10)
  }

  const phoneColIdsByTable = new Map<string, string[]>()
  for (const col of phoneDynamicCols) {
    if (col.fieldType === 'phone' || /telefon|phone|gsm|cep|tel_no/i.test(col.slug)) {
      const list = phoneColIdsByTable.get(col.tableId) || []
      list.push(col.id)
      phoneColIdsByTable.set(col.tableId, list)
    }
  }
  const activeDynamicTableIds = Array.from(phoneColIdsByTable.keys())
  if (activeDynamicTableIds.length > 0) {
    const dynRows = await db
      .select({ tableId: dynamicRows.tableId, values: dynamicRows.values })
      .from(dynamicRows)
      .where(and(
        eq(dynamicRows.clinicId, clinicId),
        eq(dynamicRows.isArchived, false),
        inArray(dynamicRows.tableId, activeDynamicTableIds),
      ))
      .limit(1000)
    for (const r of dynRows) {
      const vals = (r.values || {}) as Record<string, unknown>
      for (const colId of phoneColIdsByTable.get(r.tableId) || []) {
        const p10 = last10Digits(String(vals[colId] ?? ''))
        if (p10) patientPhone10s.add(p10)
      }
    }
  }

  const contactByPhone10 = new Map<string, string>()
  const contactByJid = new Map<string, string>()
  for (const c of clinicContacts) {
    if (c.phoneLast10 && c.contactName) contactByPhone10.set(c.phoneLast10, c.contactName)
    if (c.remoteJid && c.contactName) contactByJid.set(c.remoteJid, c.contactName)
  }

  return convs.map(conv => {
    const p10 = last10Digits(conv.phone)
    const isRegisteredPatient = Boolean(
      (conv.patientId && patientIds.has(conv.patientId)) ||
      (p10 && patientPhone10s.has(p10)),
    )
    const matchedContactName = !isRegisteredPatient
      ? ((p10 && contactByPhone10.get(p10)) || (conv.remoteJid && contactByJid.get(conv.remoteJid)) || null)
      : null

    return {
      id: conv.id,
      phone: conv.phone,
      remoteJid: conv.remoteJid,
      aiPaused: conv.aiPaused,
      lastMessageAt: conv.lastMessageAt,
      contactName: matchedContactName,
      isPhonebookContact: Boolean(matchedContactName),
    }
  })
}

export async function enqueueWhatsAppNotification(clinic: Clinic, phone: string, text: string, deduplicationKey: string, patientId?: string | null): Promise<void> {
  const normalized = normalizePhone(phone)
  await db.transaction(async tx => {
    if (patientId) {
      const matchingPatients = await tx.select({ id: patients.id }).from(patients)
        .where(and(eq(patients.clinicId, clinic.id), patientPhoneMatches(normalized))).limit(2)
      if (matchingPatients.length !== 1 || matchingPatients[0].id !== patientId) throw new Error('Telefon kişiye tekil olarak eşleşmiyor.')
    }
    const conversation = await ensureConversation(tx, clinic, `${normalized.slice(1)}@s.whatsapp.net`, normalized)
    if (patientId && conversation.patientId && conversation.patientId !== patientId) throw new Error('Konuşma farklı bir kişiye bağlı.')
    if (patientId && !conversation.patientId) await tx.update(whatsappConversations).set({ patientId }).where(eq(whatsappConversations.id, conversation.id))
    await tx.insert(whatsappMessages).values({ conversationId: conversation.id, externalId: deduplicationKey,
      direction: 'notification', text, replyText: text, status: 'reply_ready' }).onConflictDoUpdate({
      target: [whatsappMessages.conversationId, whatsappMessages.externalId],
      set: { status: 'reply_ready', error: null, availableAt: new Date(), updatedAt: new Date() },
      setWhere: sql`${whatsappMessages.status} IN ('skipped', 'held')`,
    })
  })
}
