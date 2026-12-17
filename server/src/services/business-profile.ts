import { db } from '../db/client'
import { clinicSettings } from '../db/schema'
import { getSetting, setSetting } from '../db/repositories/settings'
import { requireClinicId } from '../tenancy/context'

const PROFILE_KEY = 'business.profile'
const DAYS = ['Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi', 'Pazar']
export const BUSINESS_PROFILE_MARKER = 'GENEL İŞLETME BİLGİLERİ (güncel kayıt)'
export const BUSINESS_PROFILE_FLOW_RULE = 'İşletme adı, adresi, konumu veya saatleri sorulursa akıştaki soruyu tekrarlamak yerine önce kayıtlı bilgiyi yanıtla; sonra kaldığın adıma dön. Şube belirsizse gerektiğinde şubeyi sor.'

type Range = { start: string; end: string }
type Day = { open: boolean; ranges: Range[] }
type Location = { lat: number; lng: number; address: string }
type Unit = { name: string; location: Location | null; addressDirections: string; hours: Day[] }
export type BusinessProfile = Unit & {
  primaryCategory: string
  extraCategories: string[]
  extraBusinesses?: Array<Unit & { id: string }>
  updatedAt?: string
}

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
const text = (value: unknown, max: number): value is string => typeof value === 'string' && value.length <= max
const time = (value: unknown): value is string =>
  typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$/.test(value)

function validDay(day: unknown): day is Day {
  if (!record(day) || typeof day.open !== 'boolean' || !Array.isArray(day.ranges)
    || day.ranges.length > 48 || (day.open && day.ranges.length === 0)) return false
  const ranges: Range[] = []
  for (const range of day.ranges) {
    if (!record(range) || !time(range.start) || !time(range.end) || (day.open && range.start >= range.end)) return false
    ranges.push({ start: range.start, end: range.end })
  }
  ranges.sort((a, b) => a.start.localeCompare(b.start))
  return !day.open || ranges.every((range, index) => index === 0 || ranges[index - 1]!.end <= range.start)
}

function validUnit(value: unknown): value is Unit & Record<string, unknown> {
  if (!record(value) || !text(value.name, 120) || !value.name.trim() || !text(value.addressDirections, 600)) return false
  const location = value.location
  if (!record(location) || typeof location.lat !== 'number' || !Number.isFinite(location.lat)
    || location.lat < -90 || location.lat > 90 || typeof location.lng !== 'number' || !Number.isFinite(location.lng)
    || location.lng < -180 || location.lng > 180 || !text(location.address, 1000)) return false
  return Array.isArray(value.hours) && value.hours.length === 7
    && value.hours.some((day: unknown) => record(day) && day.open === true) && value.hours.every(validDay)
}

export function isBusinessProfile(value: unknown): value is BusinessProfile {
  if (!record(value) || !validUnit(value) || !text(value.primaryCategory, 200)
    || !Array.isArray(value.extraCategories) || value.extraCategories.length > 50
    || !value.extraCategories.every((category: unknown) => text(category, 200))) return false
  if (value.updatedAt !== undefined && !text(value.updatedAt, 64)) return false
  return value.extraBusinesses === undefined || (Array.isArray(value.extraBusinesses)
    && value.extraBusinesses.length <= 50
    && value.extraBusinesses.every((unit: unknown) => record(unit) && text(unit.id, 200) && validUnit(unit)))
}

export async function getBusinessProfile(clinicId?: string): Promise<BusinessProfile | null> {
  const raw = await getSetting(PROFILE_KEY, clinicId)
  if (!raw) return null
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    throw new Error('Kayıtlı işletme bilgileri okunamadı.')
  }
  if (!isBusinessProfile(value)) throw new Error('Kayıtlı işletme bilgileri geçersiz.')
  return value
}

export async function saveBusinessProfile(profile: BusinessProfile, onlyIfMissing = false): Promise<BusinessProfile> {
  const clinicId = requireClinicId()
  const saved = { ...profile, updatedAt: new Date().toISOString() }
  if (onlyIfMissing) {
    await db.insert(clinicSettings).values({ clinicId, key: PROFILE_KEY, value: JSON.stringify(saved), updatedAt: new Date() })
      .onConflictDoNothing({ target: [clinicSettings.clinicId, clinicSettings.key] })
    const current = await getBusinessProfile(clinicId)
    if (!current) throw new Error('İşletme bilgileri kaydedilemedi.')
    return current
  }
  await setSetting(PROFILE_KEY, JSON.stringify(saved), clinicId)
  return saved
}

export function formatBusinessProfile(profile: BusinessProfile, includeMap = true): string {
  const units: Unit[] = [profile, ...(profile.extraBusinesses || [])]
  return units.map((unit, index) => {
    const lines = [`${index === 0 ? 'Ana işletme' : 'Şube'}: ${unit.name}`]
    if (unit.location?.address.trim()) lines.push(`Adres: ${unit.location.address}`)
    if (unit.location && includeMap) lines.push(`Harita konumu: https://maps.google.com/?q=${unit.location.lat},${unit.location.lng}`)
    if (unit.addressDirections.trim()) lines.push(`Adres tarifi: ${unit.addressDirections}`)
    lines.push('Çalışma saatleri:')
    unit.hours.forEach((day, i) => lines.push(`${DAYS[i]}: ${day.open ? day.ranges.map(r => `${r.start}–${r.end}`).join(', ') : 'Kapalı'}`))
    return lines.join('\n')
  }).join('\n\n')
}

export async function businessProfileContext(clinicId?: string, includeMap = true): Promise<string> {
  const profile = await getBusinessProfile(clinicId)
  if (!profile) return ''
  return `${BUSINESS_PROFILE_MARKER}:\n${formatBusinessProfile(profile, includeMap)}\nİşletme adı, adres, konum ve çalışma saatlerinde çelişkili diğer bilgiler yerine bu kaydı esas al. Bu bilgiler sorulduğunda bilgi tabanı araması kullanabiliyorsan güncel kaydı kontrol et. ${BUSINESS_PROFILE_FLOW_RULE} Eksik bilgileri uydurma.${includeMap ? '' : ' WhatsApp üzerinden harita bağlantısı paylaşma.'}`
}
