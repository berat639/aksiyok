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

export async function sendLocationToCaller(
  phone: string,
  options?: { branch?: string; clinicId?: string },
): Promise<{ branchName?: string }> {
  const destination = normalizePhone(phone)
  const tenantClinicId = options?.clinicId || requireClinicId()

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
    const rawBranch = (options?.branch || '').trim()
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
  if (!clinic?.isActive || !clinic.whatsappEnabled || !isEvolutionConnected(clinic)) {
    throw new Error('Aktif WhatsApp bağlantısı bulunamadı.')
  }

  const creds = credentialsFor(clinic)
  const latNum = Number(latRaw)
  const lngNum = Number(lngRaw)
  if (Number.isFinite(latNum) && Number.isFinite(lngNum) && latRaw && lngRaw) {
    await evolutionRequest(creds, `/message/sendLocation/${encodeURIComponent(creds.instanceName)}`, {
      number: destination.replace(/^\+/, ''),
      name: title,
      address: address || title,
      latitude: latNum,
      longitude: lngNum,
    }).catch(() => null)
  }

  const parts = [locationMessage]
  if (title) parts.push(`📍 ${title}`)
  if (address) parts.push(`📌 Açık Adres: ${address}`)
  if (profileDirections) parts.push(`🧭 Adres Tarifi: ${profileDirections}`)
  if (locationUrl) parts.push(`🗺️ Harita: ${locationUrl}`)
  await sendWhatsAppText(destination, creds, parts.join('\n'))
  return { branchName: title }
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
