import { and, eq, inArray, sql } from 'drizzle-orm'
import { db } from '../db/client'
import { clinicSettings } from '../db/schema'
import { getSetting } from '../db/repositories/settings'
import { requireClinicId } from '../tenancy/context'

const PROFILE_KEY = 'business.profile'
const DIRECTIONS_KEY = 'business.primary_address_directions'
type ProfileTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0]
const DAYS = ['Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi', 'Pazar']
export const BUSINESS_PROFILE_MARKER = 'GENEL İŞLETME BİLGİLERİ (güncel kayıt)'
export const BUSINESS_PROFILE_FLOW_RULE = 'Adres, konum, yol tarifi ve çalışma saatleri işletme hakkında bilgi talepleridir. İlk soruda kayıtlı bilgiyi doğrudan yanıtla. Yol tarifi sorulursa ilgili şubenin Tam Adres Tarifi metnini kullan. Şube belirsizse yalnızca hangi şube olduğunu sor. Yalnızca bilgi isteyen kişiye yanıt verdikten sonra bekle. Randevu için ad, telefon veya tarih istemeye ancak müşteri randevu talebinde bulunduğunda başla. Daha önce başlattığı bir randevu işlemi varsa o işleme dönebilirsin.'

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
  return parseProfile(raw)
}

function parseProfile(raw?: string | null): BusinessProfile | null {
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

async function readProfileData(clinicId: string, reader: ProfileTransaction | typeof db = db) {
  const rows = await reader.select({ key: clinicSettings.key, value: clinicSettings.value }).from(clinicSettings)
    .where(and(eq(clinicSettings.clinicId, clinicId), inArray(clinicSettings.key, [PROFILE_KEY, DIRECTIONS_KEY])))
  const values = new Map(rows.map(row => [row.key, row.value]))
  return { profile: parseProfile(values.get(PROFILE_KEY)), standalone: values.get(DIRECTIONS_KEY) }
}

async function writeProfileSetting(tx: ProfileTransaction, clinicId: string, key: string, value: string) {
  const updatedAt = new Date()
  await tx.insert(clinicSettings).values({ clinicId, key, value, updatedAt })
    .onConflictDoUpdate({ target: [clinicSettings.clinicId, clinicSettings.key], set: { value, updatedAt } })
}

async function lockProfile(tx: ProfileTransaction, clinicId: string) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'business.profile:' + clinicId}, 0))`)
}

export async function saveBusinessProfile(profile: BusinessProfile, onlyIfMissing = false): Promise<BusinessProfile> {
  const clinicId = requireClinicId()
  return db.transaction(async tx => {
    await lockProfile(tx, clinicId)
    const { profile: current, standalone } = await readProfileData(clinicId, tx)
    if (onlyIfMissing && current) return current

    const existing = new Map(current?.extraBusinesses?.map(unit => [unit.id, unit.addressDirections]))
    const saved = {
      ...profile,
      addressDirections: current?.addressDirections ?? standalone ?? profile.addressDirections,
      extraBusinesses: profile.extraBusinesses?.map(unit => ({
        ...unit, addressDirections: existing.get(unit.id) ?? unit.addressDirections,
      })),
      updatedAt: new Date().toISOString(),
    }
    await writeProfileSetting(tx, clinicId, PROFILE_KEY, JSON.stringify(saved))
    if (standalone !== undefined) {
      await tx.delete(clinicSettings).where(and(eq(clinicSettings.clinicId, clinicId), eq(clinicSettings.key, DIRECTIONS_KEY)))
    }
    return saved
  })
}

export async function listAddressDirections() {
  const { profile, standalone } = await readProfileData(requireClinicId())
  return [
    { branchId: null, name: profile?.name || 'Ana işletme', directions: profile?.addressDirections ?? standalone ?? '' },
    ...(profile?.extraBusinesses || []).map(unit => ({ branchId: unit.id, name: unit.name, directions: unit.addressDirections })),
  ]
}

export async function updateAddressDirections(branchId: string | null, previous: string, directions: string) {
  const clinicId = requireClinicId()
  return db.transaction(async tx => {
    await lockProfile(tx, clinicId)
    const { profile, standalone } = await readProfileData(clinicId, tx)
    const unit = branchId === null ? profile : profile?.extraBusinesses?.find(branch => branch.id === branchId)
    if (branchId !== null && !unit) return 'missing'
    const current = unit?.addressDirections ?? standalone ?? ''
    if (current === directions) return 'saved'
    if (current !== previous) return 'conflict'
    if (profile && unit) {
      unit.addressDirections = directions
      profile.updatedAt = new Date().toISOString()
      await writeProfileSetting(tx, clinicId, PROFILE_KEY, JSON.stringify(profile))
    } else {
      await writeProfileSetting(tx, clinicId, DIRECTIONS_KEY, directions)
    }
    return 'saved'
  })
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
  const { profile, standalone } = await readProfileData(clinicId ?? requireClinicId())
  const details = profile ? formatBusinessProfile(profile, includeMap) : standalone ? `Ana işletme\nAdres tarifi: ${standalone}` : ''
  if (!details) return ''
  return `${BUSINESS_PROFILE_MARKER}:\n${details}\nİşletme adı, adres, konum ve çalışma saatlerinde çelişkili diğer bilgiler yerine bu kaydı esas al. ${BUSINESS_PROFILE_FLOW_RULE} Eksik bilgileri uydurma.${includeMap ? '' : ' WhatsApp üzerinden harita bağlantısı paylaşma.'}`
}
