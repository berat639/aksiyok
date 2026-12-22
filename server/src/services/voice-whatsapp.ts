import { eq } from 'drizzle-orm'
import { db } from '../db/client'
import { clinics } from '../db/schema'
import { credentialsFor, isEvolutionConnected } from '../db/repositories/whatsapp'
import { getSetting } from '../db/repositories/settings'
import { getActiveFlow } from '../db/repositories/flows'
import { evolutionRequest, normalizePhone, sendWhatsAppText } from '../integrations/whatsapp'
import { getBusinessProfile } from './business-profile'
import { requireClinicId } from '../tenancy/context'

function normalizeMatchText(raw: string): string {
  return raw.trim().toLocaleLowerCase('tr-TR').replace(/\s+/g, ' ')
}

export async function hasWebLocationAction(clinicId?: string): Promise<boolean> {
  const flow = await getActiveFlow('web', clinicId).catch(() => null)
  return Boolean(
    flow?.nodes?.some(n => n.type === 'ACTION' && (n.data as Record<string, unknown>)?.action === 'send_web_location'),
  )
}

export async function hasWhatsAppLocationAction(clinicId?: string): Promise<boolean> {
  const flow = await getActiveFlow('whatsapp', clinicId).catch(() => null)
  return Boolean(
    flow?.nodes?.some(n => n.type === 'ACTION' && (n.data as Record<string, unknown>)?.action === 'send_whatsapp_location'),
  )
}

interface ResolvedLocationPayload {
  clinic: typeof clinics.$inferSelect | undefined
  title: string
  address: string
  directions: string
  latRaw: string
  lngRaw: string
  locationMessage: string
  locationUrl: string
}

async function resolveClinicLocationPayload(
  tenantClinicId: string,
  branch?: string,
): Promise<ResolvedLocationPayload> {
  const [
    profile,
    standaloneDirections,
    settingUrl,
    settingMsg,
    settingAddress,
    settingTitle,
    settingLat,
    settingLng,
    activeFlow,
    clinic,
  ] = await Promise.all([
    getBusinessProfile(tenantClinicId).catch(() => null),
    getSetting('business.primary_address_directions', tenantClinicId).catch(() => null),
    getSetting('whatsapp.location_url', tenantClinicId),
    getSetting('whatsapp.location_message', tenantClinicId),
    getSetting('whatsapp.location_address', tenantClinicId),
    getSetting('whatsapp.location_title', tenantClinicId),
    getSetting('whatsapp.location_lat', tenantClinicId),
    getSetting('whatsapp.location_lng', tenantClinicId),
    getActiveFlow('inbound', tenantClinicId).catch(() => null),
    db.select().from(clinics).where(eq(clinics.id, tenantClinicId)).limit(1).then(rows => rows[0]),
  ])

  const locNode = activeFlow?.nodes?.find(n => n.type === 'ACTION' && n.data?.action === 'send_wa_location')
  const nodeData = (locNode?.data ?? {}) as Record<string, unknown>

  let branchName = ''
  let profileAddress = ''
  let profileDirections = String(standaloneDirections || '').trim()
  let profileLat = ''
  let profileLng = ''

  if (profile) {
    const branches = [
      {
        id: 'primary',
        name: profile.name,
        location: profile.location,
        addressDirections: profile.addressDirections,
        isPrimary: true,
      },
      ...(profile.extraBusinesses || []).map(unit => ({
        id: unit.id,
        name: unit.name,
        location: unit.location,
        addressDirections: unit.addressDirections,
        isPrimary: false,
      })),
    ]
    let selected = branches[0]
    const rawBranch = (branch || '').trim()
    if (branches.length > 1) {
      if (!rawBranch) {
        throw new Error(
          `Birden fazla şube kayıtlı (${branches.map(b => b.name).join(', ')}). Lütfen müşteriye hangi şubenin konumunu istediğini sorun.`,
        )
      }
      const q = normalizeMatchText(rawBranch)
      const exact = branches.find(b => normalizeMatchText(b.name) === q || normalizeMatchText(b.id) === q)
      const partial = exact || branches.find(b => {
        const n = normalizeMatchText(b.name)
        return n.includes(q) || q.includes(n) || (b.isPrimary && (q === 'ana' || q === 'merkez' || q.includes('ana işletme')))
      })
      if (!partial) {
        throw new Error(
          `Belirtilen şube bulunamadı. Kayıtlı şubeler: ${branches.map(b => b.name).join(', ')}.`,
        )
      }
      selected = partial
    }
    if (selected) {
      branchName = selected.name
      profileAddress = String(selected.location?.address || '').trim()
      profileDirections = String(selected.addressDirections || '').trim()
      if (selected.location && Number.isFinite(selected.location.lat) && Number.isFinite(selected.location.lng)) {
        profileLat = String(selected.location.lat)
        profileLng = String(selected.location.lng)
      }
    }
  }

  const address = String(profileAddress || nodeData.locationAddress || settingAddress || '').trim()
  const title = String(branchName || nodeData.locationTitle || settingTitle || clinic?.name || 'İşletme Konumu').trim()
  const latRaw = String(profileLat || nodeData.locationLat || settingLat || '').trim()
  const lngRaw = String(profileLng || nodeData.locationLng || settingLng || '').trim()
  const locationMessage = String(nodeData.locationMessage || settingMsg || '📍 İşletmemizin konumu ve açık adres bilgileri:').trim()

  let locationUrl = profileLat && profileLng
    ? `https://www.google.com/maps?q=${encodeURIComponent(`${profileLat},${profileLng}`)}`
    : String(nodeData.locationUrl || settingUrl || '').trim()
  if (!locationUrl && latRaw && lngRaw) {
    locationUrl = `https://www.google.com/maps?q=${encodeURIComponent(`${latRaw},${lngRaw}`)}`
  } else if (!locationUrl && address) {
    locationUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`
  }

  if (!locationUrl && !address && !profileDirections) throw new Error('İşletme konumu tanımlı değil.')

  return {
    clinic,
    title,
    address,
    directions: profileDirections,
    latRaw,
    lngRaw,
    locationMessage,
    locationUrl,
  }
}

export async function sendLocationToCaller(
  phone: string,
  options?: { branch?: string; clinicId?: string },
): Promise<{ branchName?: string }> {
  const destination = normalizePhone(phone)
  const tenantClinicId = options?.clinicId || requireClinicId()
  const resolved = await resolveClinicLocationPayload(tenantClinicId, options?.branch)

  if (!resolved.clinic?.isActive || !resolved.clinic.whatsappEnabled || !isEvolutionConnected(resolved.clinic)) {
    throw new Error('Aktif WhatsApp bağlantısı bulunamadı.')
  }

  const creds = credentialsFor(resolved.clinic)
  const latNum = Number(resolved.latRaw)
  const lngNum = Number(resolved.lngRaw)
  if (Number.isFinite(latNum) && Number.isFinite(lngNum) && resolved.latRaw && resolved.lngRaw) {
    await evolutionRequest(creds, `/message/sendLocation/${encodeURIComponent(creds.instanceName)}`, {
      number: destination.replace(/^\+/, ''),
      name: resolved.title,
      address: resolved.address || resolved.title,
      latitude: latNum,
      longitude: lngNum,
    }).catch(() => null)
  }

  const parts = [resolved.locationMessage]
  if (resolved.title) parts.push(`📍 ${resolved.title}`)
  if (resolved.address) parts.push(`📌 Açık Adres: ${resolved.address}`)
  if (resolved.directions) parts.push(`🧭 Adres Tarifi: ${resolved.directions}`)
  if (resolved.locationUrl) parts.push(`🗺️ Harita: ${resolved.locationUrl}`)
  await sendWhatsAppText(destination, creds, parts.join('\n'))
  return { branchName: resolved.title }
}

export async function executeWhatsAppLocationSend(
  args: Record<string, unknown>,
  context: { clinicId: string; phone: string | null; remoteJid?: string | null },
): Promise<{
  success: boolean
  pin_gonderildi?: boolean
  sube?: string
  adres?: string
  adres_tarifi?: string
  harita_linki?: string
  message: string
}> {
  const enabled = await hasWhatsAppLocationAction(context.clinicId)
  if (!enabled) {
    return {
      success: false,
      message: 'Bu WhatsApp akışında konum gönderme işlemi aktif değil. Müşteriye kayıtlı adresi ve adres tarifini metin olarak paylaşın.',
    }
  }
  const branch = typeof args.sube === 'string' && args.sube.trim() ? args.sube.trim() : undefined
  try {
    const resolved = await resolveClinicLocationPayload(context.clinicId, branch)
    const rawTarget = (context.remoteJid || context.phone || '').trim()
    const targetNumber = rawTarget.includes('@')
      ? rawTarget.split('@')[0]!.replace(/\D/g, '')
      : rawTarget ? normalizePhone(rawTarget).replace(/^\+/, '') : ''

    let pinSent = false
    const latNum = Number(resolved.latRaw)
    const lngNum = Number(resolved.lngRaw)
    if (
      targetNumber &&
      resolved.clinic?.isActive &&
      resolved.clinic.whatsappEnabled &&
      resolved.clinic.whatsappProvider !== 'n8n_meta' &&
      isEvolutionConnected(resolved.clinic) &&
      Number.isFinite(latNum) &&
      Number.isFinite(lngNum) &&
      resolved.latRaw &&
      resolved.lngRaw
    ) {
      const creds = credentialsFor(resolved.clinic)
      const pinRes = await evolutionRequest(creds, `/message/sendLocation/${encodeURIComponent(creds.instanceName)}`, {
        number: targetNumber,
        name: resolved.title,
        address: resolved.address || resolved.title,
        latitude: latNum,
        longitude: lngNum,
      }).catch(() => null)
      pinSent = Boolean(pinRes)
    }

    return {
      success: true,
      pin_gonderildi: pinSent,
      sube: resolved.title,
      adres: resolved.address || undefined,
      adres_tarifi: resolved.directions || undefined,
      harita_linki: resolved.locationUrl || undefined,
      message: pinSent
        ? `${resolved.title} konum pimi WhatsApp sohbetine gönderildi.${resolved.directions ? ` Adres tarifi: ${resolved.directions}` : ''}`
        : `${resolved.title} konum bilgileri hazırlandı.${resolved.address ? ` Adres: ${resolved.address}.` : ''}${resolved.directions ? ` Adres tarifi: ${resolved.directions}.` : ''}${resolved.locationUrl ? ` Harita: ${resolved.locationUrl}` : ''}`,
    }
  } catch (err) {
    return {
      success: false,
      message: err instanceof Error ? err.message : 'Konum bilgisi gönderilemedi.',
    }
  }
}

export async function executeWebLocationSend(
  args: Record<string, unknown>,
  clinicId?: string,
): Promise<{ success: boolean; message: string }> {
  const effectiveClinicId = clinicId || requireClinicId()
  const enabled = await hasWebLocationAction(effectiveClinicId)
  if (!enabled) {
    return {
      success: false,
      message: 'Bu web asistanında WhatsApp ile konum gönderme işlemi aktif değil. Müşteriye kayıtlı adresi ve adres tarifini doğrudan paylaşın.',
    }
  }
  const phone = String(args.telefon || '').trim()
  const approved = args.onay === true || String(args.onay || '').toLowerCase() === 'true'
  if (!phone) {
    return {
      success: false,
      message: 'Konumu WhatsApp ile gönderebilmek için müşterinin telefon numarasını almalısınız.',
    }
  }
  if (!approved) {
    return {
      success: false,
      message: 'Konumu WhatsApp üzerinden göndermeden önce müşterinin açık gönderim onayını almalısınız.',
    }
  }
  const branch = typeof args.sube === 'string' && args.sube.trim() ? args.sube.trim() : undefined
  try {
    const { branchName } = await sendLocationToCaller(phone, { branch, clinicId: effectiveClinicId })
    return {
      success: true,
      message: branchName
        ? `${branchName} konumu WhatsApp üzerinden gönderildi.`
        : 'İşletme konumu WhatsApp üzerinden gönderildi.',
    }
  } catch (err) {
    return {
      success: false,
      message: err instanceof Error ? err.message : 'Konum WhatsApp üzerinden gönderilemedi.',
    }
  }
}
